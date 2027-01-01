import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { db, omegaWorkforceEvents, omegaWorkforceTasks } from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import { cancelClaimedJob, claimNextJob, completeJob, failJob, getJobById, heartbeatJob } from "../runtime/jobs";
import { registerRuntimeWorker, stopRuntimeWorker } from "../runtime/workers";
import { cancelOmegaTask, createOmegaTask, executeOmegaRuntimeTask, failOmegaRuntimeTaskExecution, initializeOmegaWorkforce, OmegaTaskDeadlineExceededError, OmegaTaskOwnershipLostError } from "./index";

export const OMEGA_PROJECT_CONTRACT_VERSION = "ascension.omega-project.v1";

const keySchema = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "task keys must be lowercase alphanumeric slugs");
const projectKeySchema = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,94}$/, "projectKey must be a lowercase alphanumeric slug");
const jsonObject = z.record(z.string(), z.unknown());

const omegaProjectTaskSchema = z.object({
  key: keySchema,
  departmentKey: z.string().trim().min(1).max(120),
  roleKey: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(240),
  instructions: z.string().trim().min(1).max(4_000),
  input: jsonObject.default({}),
  dependsOn: z.array(keySchema).max(8).default([]),
  capabilityRequirements: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  priority: z.number().int().min(0).max(100).optional(),
  costBudgetCents: z.number().int().min(1).max(500).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  requiresReview: z.boolean().default(true),
}).strict();

export const omegaSpecialistProjectSchema = z.object({
  projectKey: projectKeySchema,
  userId: z.number().int().positive(),
  businessId: z.number().int().positive().optional(),
  objective: z.string().trim().min(10).max(2_000),
  tasks: z.array(omegaProjectTaskSchema).min(2).max(8),
  maxParallel: z.number().int().min(1).max(4).default(2),
}).strict();

export type OmegaSpecialistProjectInput = z.infer<typeof omegaSpecialistProjectSchema>;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, canonicalize((value as Record<string, unknown>)[key])]));
}

function stableJson(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("OMEGA project plans must be JSON serializable");
  return JSON.stringify(canonicalize(JSON.parse(serialized)));
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function boundedEvidence(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.slice(0, 1_000);
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 12).map((row) => boundedEvidence(row, depth + 1));
  if (typeof value === "object" && depth < 5) {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).slice(0, 40)) {
      if (/credential|password|secret|token|api[-_]?key|private[-_]?key/i.test(key)) continue;
      out[key] = boundedEvidence(nested, depth + 1);
    }
    return out;
  }
  return null;
}

function topologicalLevels(tasks: OmegaSpecialistProjectInput["tasks"]): string[][] {
  const keys = new Set(tasks.map((task) => task.key));
  if (keys.size !== tasks.length) throw new Error("OMEGA project task keys must be unique");
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    if (new Set(task.dependsOn).size !== task.dependsOn.length) throw new Error(`OMEGA project task ${task.key} has duplicate dependencies`);
    if (task.dependsOn.includes(task.key)) throw new Error(`OMEGA project task ${task.key} cannot depend on itself`);
    indegree.set(task.key, task.dependsOn.length);
    for (const dependency of task.dependsOn) {
      if (!keys.has(dependency)) throw new Error(`OMEGA project task ${task.key} depends on missing task ${dependency}`);
      dependents.set(dependency, [...(dependents.get(dependency) ?? []), task.key]);
    }
  }
  let ready = tasks.filter((task) => (indegree.get(task.key) ?? 0) === 0).map((task) => task.key).sort();
  const levels: string[][] = [];
  let visited = 0;
  while (ready.length) {
    const level = [...ready];
    levels.push(level);
    visited += level.length;
    const next: string[] = [];
    for (const key of level) {
      for (const dependent of dependents.get(key) ?? []) {
        const remaining = (indegree.get(dependent) ?? 0) - 1;
        indegree.set(dependent, remaining);
        if (remaining === 0) next.push(dependent);
      }
    }
    ready = next.sort();
  }
  if (visited !== tasks.length) throw new Error("OMEGA project task dependencies must not contain cycles");
  return levels;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type ProjectWorker = Awaited<ReturnType<typeof registerRuntimeWorker>>;

async function mapWithConcurrency<T, TResult>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<TResult>): Promise<TResult[]> {
  const results = new Array<TResult>(items.length);
  let nextIndex = 0;
  let firstError: unknown = null;
  let hasError = false;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    for (;;) {
      if (hasError) return;
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]!, index);
      } catch (error) {
        if (!hasError) firstError = error;
        hasError = true;
        return;
      }
    }
  }));
  if (hasError) throw firstError;
  return results;
}




async function executeOmegaTaskWithTimeout(taskId: string, timeoutMs: number, ownership?: { workerId?: string | null; claimToken?: string | null }, signal?: AbortSignal) {
  // Cancellation and the deadline are propagated into the task executor rather
  // than racing a detached promise. This lets the executor abort provider work,
  // settle uncertainty, and release its advisory lease before returning.
  return executeOmegaRuntimeTask({ omegaTaskId: taskId }, { timeoutMs, ownership, signal });
}

async function executeTaskThroughSharedRuntime(input: {
  taskId: string;
  runtimeJobId: string;
  worker: ProjectWorker;
  timeoutMs?: number;
}) {
  const timeoutMs = input.timeoutMs ?? 150_000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const existing = await getJobById(input.runtimeJobId);
    if (!existing) throw new Error(`OMEGA runtime job ${input.runtimeJobId} was not found`);
    if (existing.status === "completed") {
      const terminal = await executeOmegaRuntimeTask({ omegaTaskId: input.taskId });
      return { ...terminal, runtimeJobId: input.runtimeJobId, runtimeJobStatus: "completed", runtimeReplayedExisting: true };
    }
    if (["failed", "cancelled"].includes(existing.status)) {
      throw new Error(`OMEGA runtime job ${input.runtimeJobId} is ${existing.status}`);
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for shared runtime execution of OMEGA task ${input.taskId}`);

    if (["queued", "retrying"].includes(existing.status) && existing.runAfter.getTime() <= Date.now()) {
      const claimed = await claimNextJob({
        workerId: input.worker.workerId,
        workerDbId: input.worker.id,
        jobIds: [input.runtimeJobId],
        leaseMs: 60_000,
      });
      if (claimed) {
        const ownershipAbort = new AbortController();
        const heartbeatTimer = setInterval(() => {
          heartbeatJob(input.runtimeJobId, input.worker.workerId, claimed.claimToken!, 60_000)
            .then((ok) => {
              if (!ok) ownershipAbort.abort(new OmegaTaskOwnershipLostError(input.taskId));
            })
            .catch(() => false);
        }, 10_000);
        heartbeatTimer.unref();
        try {
          const execution = await executeOmegaTaskWithTimeout(input.taskId, Number(existing.timeoutMs ?? 120_000), { workerId: input.worker.workerId, claimToken: claimed.claimToken }, ownershipAbort.signal);
          const completed = await completeJob(input.runtimeJobId, {
            omegaProjectExecution: true,
            omegaTaskId: input.taskId,
            taskStatus: execution.status,
            reviewDecision: execution.reviewDecision ?? null,
            costCents: execution.costCents,
          }, {
            workerId: input.worker.workerId,
            claimToken: claimed.claimToken!,
            workerDbId: input.worker.id,
          });
          if (!completed) throw new Error("Shared runtime did not accept OMEGA task completion");
          return { ...execution, runtimeJobId: input.runtimeJobId, runtimeJobStatus: "completed", runtimeReplayedExisting: false };
        } catch (error) {
          if (error instanceof OmegaTaskDeadlineExceededError) {
            const settlement = await failOmegaRuntimeTaskExecution(input.taskId, {
              attempt: claimed.attempt,
              maxAttempts: claimed.maxAttempts,
              message: error.message,
              runtimeJobId: input.runtimeJobId,
            }).catch(() => ({ status: "unknown", transitioned: false }));
            if (settlement.status === "completed") {
              const terminal = await executeOmegaRuntimeTask({ omegaTaskId: input.taskId });
              const completed = await completeJob(input.runtimeJobId, terminal, {
                workerId: input.worker.workerId,
                claimToken: claimed.claimToken!,
                workerDbId: input.worker.id,
              });
              if (completed) return { ...terminal, runtimeJobId: input.runtimeJobId, runtimeJobStatus: "completed", runtimeReplayedExisting: false };
            }
            if (settlement.transitioned || ["escalated", "failed"].includes(settlement.status)) {
              await failJob(input.runtimeJobId, error.message.slice(0, 500), claimed.maxAttempts, claimed.maxAttempts, {
                workerId: input.worker.workerId,
                claimToken: claimed.claimToken!,
                workerDbId: input.worker.id,
              }).catch(() => false);
            }
            throw error;
          }
          if (error instanceof OmegaTaskOwnershipLostError) throw error;
          const [terminalOmegaTask] = await db.select({ status: omegaWorkforceTasks.status }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.taskId, input.taskId)).limit(1).catch(() => []);
          const claim = { workerId: input.worker.workerId, claimToken: claimed.claimToken!, workerDbId: input.worker.id };
          if (terminalOmegaTask?.status === "cancelled") {
            await cancelClaimedJob(input.runtimeJobId, claim).catch(() => false);
            throw error;
          }
          if (terminalOmegaTask?.status === "failed" || terminalOmegaTask?.status === "escalated") {
            // The OMEGA executor has already made the task terminal. Force the
            // shared runtime job terminal as well so project retry machinery
            // cannot start another generation over unresolved provider effects.
            await failJob(input.runtimeJobId, error instanceof Error ? error.message.slice(0, 500) : "OMEGA project execution failed", claimed.maxAttempts, claimed.maxAttempts, claim).catch(() => false);
            throw error;
          }
          await failJob(
            input.runtimeJobId,
            error instanceof Error ? error.message.slice(0, 500) : "OMEGA project execution failed",
            claimed.attempt,
            claimed.maxAttempts,
            claim,
          ).catch(() => false);
          if (claimed.attempt < claimed.maxAttempts) continue;
          throw error;
        } finally {
          clearInterval(heartbeatTimer);
        }
      }
    }
    await sleep(200);
  }
}

async function recordProjectHandoffOnce(input: {
  userId: number;
  taskDbId: number;
  agentDbId: number | null;
  projectId: string;
  projectKey: string;
  taskKey: string;
  upstream: Array<{ key: string; taskId: string; evidenceHash: unknown }>;
}) {
  if (!input.upstream.length) return;
  const existing = await db.select({ id: omegaWorkforceEvents.id }).from(omegaWorkforceEvents).where(and(
    eq(omegaWorkforceEvents.userId, input.userId),
    eq(omegaWorkforceEvents.taskDbId, input.taskDbId),
    eq(omegaWorkforceEvents.eventType, "project.handoff"),
  )).limit(1);
  if (existing.length) return;
  await db.insert(omegaWorkforceEvents).values({
    userId: input.userId,
    taskDbId: input.taskDbId,
    agentDbId: input.agentDbId,
    eventType: "project.handoff",
    payload: {
      contractVersion: OMEGA_PROJECT_CONTRACT_VERSION,
      projectId: input.projectId,
      projectKey: input.projectKey,
      taskKey: input.taskKey,
      upstream: input.upstream,
      structuredResultsExchanged: true,
    },
  });
}

export async function executeOmegaTaskWithRuntimeLease(input: {
  taskId: string;
  runtimeJobId: string;
  workerKey: string;
  timeoutMs?: number;
}) {
  const worker = await registerRuntimeWorker({
    workerKind: "runtime",
    workerId: `omega-task-${sha256(input.workerKey).slice(0, 8)}-${randomUUID()}`,
    capacity: 1,
    metadata: { omegaTaskRuntimeLease: true, contractVersion: OMEGA_PROJECT_CONTRACT_VERSION },
  });
  try {
    return await executeTaskThroughSharedRuntime({ ...input, worker });
  } finally {
    await stopRuntimeWorker(worker.workerId).catch(() => undefined);
  }
}

export async function coordinateOmegaSpecialistProject(rawInput: unknown) {
  const input = omegaSpecialistProjectSchema.parse(rawInput);
  if (input.businessId != null && !(await resolveBusinessContext({ userId: input.userId, businessId: input.businessId }))) {
    throw new Error("OMEGA project business was not found for the owner");
  }
  await initializeOmegaWorkforce(input.userId);
  const normalizedTasks = input.tasks
    .map((task) => ({ ...task, dependsOn: [...task.dependsOn].sort() }))
    .sort((left, right) => left.key.localeCompare(right.key));
  const projectFingerprint = sha256(stableJson({ ...input, tasks: normalizedTasks }));
  const projectId = `omgp-${sha256(`${input.projectKey}:${projectFingerprint}`).slice(0, 20)}`;
  const levels = topologicalLevels(normalizedTasks);
  const byKey = new Map(normalizedTasks.map((task) => [task.key, task]));
  const worker = await registerRuntimeWorker({
    workerKind: "runtime",
    workerId: `omega-project-${projectFingerprint.slice(0, 8)}-${randomUUID()}`,
    capacity: input.maxParallel,
    metadata: { omegaProject: true, contractVersion: OMEGA_PROJECT_CONTRACT_VERSION },
  });
  const evidenceByKey = new Map<string, Record<string, unknown>>();
  const taskResults: Array<Record<string, unknown>> = [];
  const handoffs: Array<Record<string, unknown>> = [];
  let duplicateTasksReused = false;
  let runtimeJobsNewlySettled = 0;

  try {
    for (const level of levels) {
      const creationResults = await Promise.allSettled(level.map(async (key) => {
        const spec = byKey.get(key)!;
        const upstreamEvidence = Object.fromEntries(spec.dependsOn.map((dependency) => [dependency, boundedEvidence(evidenceByKey.get(dependency) ?? {})]));
        const createdTask = await createOmegaTask(input.userId, {
          businessId: input.businessId,
          departmentKey: spec.departmentKey,
          roleKey: spec.roleKey,
          title: spec.title,
          instructions: spec.instructions,
          input: {
            ...spec.input,
            objective: input.objective,
            omegaProject: { contractVersion: OMEGA_PROJECT_CONTRACT_VERSION, projectId, projectKey: input.projectKey, taskKey: spec.key },
            ...(spec.dependsOn.length ? { upstreamEvidence } : {}),
          },
          priority: spec.priority,
          dependsOn: [],
          capabilityRequirements: spec.capabilityRequirements,
          costBudgetCents: spec.costBudgetCents,
          maxRetries: spec.maxRetries,
          requiresReview: spec.requiresReview,
          metadata: { omegaProject: { projectId, projectKey: input.projectKey, taskKey: spec.key, dependsOn: spec.dependsOn } },
          idempotencyKey: `${input.projectKey}:${spec.key}`,
        });
        return { spec, createdTask };
      }));
      const creationFailure = creationResults.find((result) => result.status === "rejected") as PromiseRejectedResult | undefined;
      if (creationFailure) {
        await Promise.allSettled(creationResults.flatMap((result, index) => {
          if (result.status !== "fulfilled") return [];
          return [cancelOmegaTask(input.userId, result.value.createdTask.task.taskId, {
            reason: "OMEGA project creation failed before coordinated execution",
            idempotencyKey: `${input.projectKey}:creation-cleanup:${level[index]}`,
          })];
        }));
        throw creationFailure.reason;
      }
      const created = creationResults.map((result) => (result as PromiseFulfilledResult<{ spec: OmegaSpecialistProjectInput["tasks"][number]; createdTask: Awaited<ReturnType<typeof createOmegaTask>> }>).value);

      for (const row of created) {
        duplicateTasksReused ||= row.createdTask.duplicate;
        const upstream = row.spec.dependsOn.map((dependency) => ({
          key: dependency,
          taskId: String((taskResults.find((task) => task["key"] === dependency) ?? {})["taskId"] ?? ""),
          evidenceHash: (evidenceByKey.get(dependency) ?? {})["evidenceHash"],
        }));
        await recordProjectHandoffOnce({
          userId: input.userId,
          taskDbId: row.createdTask.task.id,
          agentDbId: row.createdTask.task.agentDbId,
          projectId,
          projectKey: input.projectKey,
          taskKey: row.spec.key,
          upstream,
        });
        if (upstream.length) handoffs.push({ to: row.spec.key, from: row.spec.dependsOn, evidenceHashes: upstream.map((item) => item.evidenceHash).filter(Boolean) });
      }

      const executions = await mapWithConcurrency(created, input.maxParallel, async (row) => {
        const runtimeJobId = row.createdTask.task.runtimeJobId;
        if (!runtimeJobId) throw new Error(`OMEGA project task ${row.spec.key} did not receive a runtime job`);
        const execution = await executeTaskThroughSharedRuntime({
          taskId: row.createdTask.task.taskId,
          runtimeJobId,
          worker,
        });
        if (!execution.runtimeReplayedExisting) runtimeJobsNewlySettled += 1;
        const result = (execution.result ?? {}) as Record<string, unknown>;
        evidenceByKey.set(row.spec.key, result);
        return {
          key: row.spec.key,
          taskDbId: row.createdTask.task.id,
          departmentKey: row.spec.departmentKey,
          taskId: row.createdTask.task.taskId,
          runtimeJobId,
          runtimeJobStatus: execution.runtimeJobStatus,
          roleKey: row.createdTask.task.roleKey,
          status: execution.status,
          reviewDecision: execution.reviewDecision ?? null,
          qualityScore: execution.qualityScore ?? null,
          costCents: Number(execution.costCents ?? 0),
          tokensUsed: Number(execution.tokensUsed ?? 0),
          resultKeys: Object.keys(result).slice(0, 12),
          evidenceHash: result["evidenceHash"] ?? null,
          upstreamKeys: row.spec.dependsOn,
        };
      });
      taskResults.push(...executions);
    }

    const failed = taskResults.filter((task) => task["status"] !== "completed");
    const status = failed.length ? "failed" : "completed";
    const totalCostCents = taskResults.reduce((sum, task) => sum + Number(task["costCents"] ?? 0), 0);
    const totalTokensUsed = taskResults.reduce((sum, task) => sum + Number(task["tokensUsed"] ?? 0), 0);
    return {
      contractVersion: OMEGA_PROJECT_CONTRACT_VERSION,
      projectId,
      projectKey: input.projectKey,
      projectFingerprint,
      status,
      objective: input.objective,
      departmentsUsed: Array.from(new Set(taskResults.map((task) => String(task["departmentKey"])))).sort(),
      tasks: taskResults,
      parallelGroups: levels,
      parallelExecutionVerified: levels.some((level) => level.length > 1),
      handoffs,
      handoffCount: handoffs.length,
      structuredResultsExchanged: handoffs.length > 0,
      reviewedDeliverables: taskResults.every((task) => task["reviewDecision"] != null),
      totalCostCents,
      totalTokensUsed,
      runtimeJobsCompleted: taskResults.filter((task) => task["runtimeJobStatus"] === "completed").length,
      runtimeJobsNewlySettled,
      duplicateTasksReused,
      continuous150AgentsRunning: false,
    };
  } finally {
    await stopRuntimeWorker(worker.workerId).catch(() => undefined);
  }
}

export async function listOmegaProjectEvidence(userId: number, projectKey: string) {
  const tasks = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.userId, userId));
  const projectTasks = tasks.filter((task) => {
    const metadata = task.metadata && typeof task.metadata === "object" ? task.metadata as Record<string, unknown> : {};
    const project = metadata["omegaProject"] && typeof metadata["omegaProject"] === "object" ? metadata["omegaProject"] as Record<string, unknown> : {};
    return project["projectKey"] === projectKey;
  });
  const ids = projectTasks.map((task) => task.id);
  const events = ids.length ? await db.select().from(omegaWorkforceEvents).where(inArray(omegaWorkforceEvents.taskDbId, ids)) : [];
  return { tasks: projectTasks, events };
}
