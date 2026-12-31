import { createHash } from "crypto";
import { z } from "zod";
import { enqueue, getJobById, requestJobCancellation, JOB_TYPES, type JobPayload, type JobType } from "./jobs";

export const DURABLE_WORKFLOW_CONTRACT_VERSION = "ascension.durable-workflow.v1";

export const DURABLE_WORKFLOW_STATES = [
  "created",
  "validating",
  "queued",
  "running",
  "waiting_for_approval",
  "waiting_for_external_dependency",
  "retrying",
  "paused",
  "cancelling",
  "cancelled",
  "completed",
  "failed",
  "partially_completed",
  "recovery_required",
] as const;

export type DurableWorkflowState = (typeof DURABLE_WORKFLOW_STATES)[number];

const positiveId = z.number().int().positive();
const taskKeySchema = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Task keys must be lowercase alphanumeric slugs");
const workflowKeySchema = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,94}$/, "Workflow keys must be lowercase alphanumeric slugs");
const jobTypeSchema = z.enum(JOB_TYPES);

const durableWorkflowTaskSchema = z.object({
  key: taskKeySchema,
  jobType: jobTypeSchema,
  payload: z.record(z.string(), z.unknown()).default({}),
  dependsOn: z.array(taskKeySchema).max(20).default([]),
  priority: z.number().int().min(0).max(100).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
  timeoutMs: z.number().int().min(5_000).max(15 * 60_000).optional(),
  runAfterMs: z.number().int().min(0).max(24 * 60 * 60_000).optional(),
}).strict();

export const durableWorkflowPlanSchema = z.object({
  workflowKey: workflowKeySchema,
  userId: positiveId,
  businessId: positiveId.optional(),
  systemInstanceId: positiveId.optional(),
  tasks: z.array(durableWorkflowTaskSchema).min(1).max(20),
}).strict();

export type DurableWorkflowPlanInput = z.input<typeof durableWorkflowPlanSchema>;
export type DurableWorkflowPlan = z.output<typeof durableWorkflowPlanSchema>;

export interface CompiledDurableWorkflowTask {
  key: string;
  jobType: JobType;
  jobId: string;
  idempotencyKey: string;
  dependsOn: string[];
}

export interface CompiledDurableWorkflow {
  contractVersion: typeof DURABLE_WORKFLOW_CONTRACT_VERSION;
  workflowKey: string;
  userId: number;
  businessId: number | null;
  systemInstanceId: number | null;
  compileFingerprint: string;
  tasks: CompiledDurableWorkflowTask[];
  rootJobIds: string[];
  terminalJobIds: string[];
  replaySafe: true;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, nested]) => nested !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  return value;
}

function stableJson(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("Durable workflow plans must be JSON serializable");
  // Round-trip first so Dates, numeric edge cases and undefined array entries fingerprint
  // exactly as they will be persisted in the runtime job payload.
  return JSON.stringify(canonicalize(JSON.parse(serialized)));
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function topologicalOrder(plan: DurableWorkflowPlan): DurableWorkflowPlan["tasks"] {
  const keys = new Set<string>();
  for (const task of plan.tasks) {
    if (keys.has(task.key)) throw new Error(`Duplicate durable workflow task key: ${task.key}`);
    keys.add(task.key);
  }
  for (const task of plan.tasks) {
    for (const dependency of task.dependsOn) {
      if (!keys.has(dependency)) throw new Error(`Durable workflow task ${task.key} depends on missing task ${dependency}`);
      if (dependency === task.key) throw new Error(`Durable workflow task ${task.key} cannot depend on itself`);
    }
  }

  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const byKey = new Map(plan.tasks.map((task) => [task.key, task]));
  for (const task of plan.tasks) indegree.set(task.key, task.dependsOn.length);
  for (const task of plan.tasks) {
    for (const dependency of task.dependsOn) dependents.set(dependency, [...dependents.get(dependency) ?? [], task.key]);
  }
  const ready = plan.tasks.filter((task) => task.dependsOn.length === 0).map((task) => task.key);
  const ordered: DurableWorkflowPlan["tasks"] = [];
  while (ready.length) {
    const key = ready.shift()!;
    const task = byKey.get(key)!;
    ordered.push(task);
    for (const dependent of dependents.get(key) ?? []) {
      const remaining = indegree.get(dependent)! - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }
  if (ordered.length !== plan.tasks.length) throw new Error("Durable workflow dependency graph contains a cycle");
  return ordered;
}

function taskFingerprint(plan: DurableWorkflowPlan, task: DurableWorkflowPlan["tasks"][number], planFingerprint: string): string {
  return sha256(stableJson({
    contractVersion: DURABLE_WORKFLOW_CONTRACT_VERSION,
    workflowKey: plan.workflowKey,
    compileFingerprint: planFingerprint,
    key: task.key,
    jobType: task.jobType,
    payload: task.payload,
    dependsOn: [...task.dependsOn].sort(),
    priority: task.priority ?? null,
    maxAttempts: task.maxAttempts ?? null,
    timeoutMs: task.timeoutMs ?? null,
    runAfterMs: task.runAfterMs ?? null,
  })).slice(0, 24);
}

function compileFingerprint(plan: DurableWorkflowPlan): string {
  return sha256(stableJson({
    contractVersion: DURABLE_WORKFLOW_CONTRACT_VERSION,
    workflowKey: plan.workflowKey,
    tasks: plan.tasks.map((task) => ({
      key: task.key,
      jobType: task.jobType,
      payload: task.payload,
      dependsOn: [...task.dependsOn].sort(),
      priority: task.priority ?? null,
      maxAttempts: task.maxAttempts ?? null,
      timeoutMs: task.timeoutMs ?? null,
      runAfterMs: task.runAfterMs ?? null,
    })),
  })).slice(0, 32);
}

/** Compile a validated execution plan into the existing durable runtime job DAG.
 * Recompiling the exact plan is an idempotent recovery operation: scoped keys return
 * the original jobs instead of enqueueing duplicates, so callers can reconstruct the
 * workflow mapping after a process interruption without another control-plane store.
 */
export async function compileDurableWorkflow(rawInput: DurableWorkflowPlanInput): Promise<CompiledDurableWorkflow> {
  const parsed = durableWorkflowPlanSchema.parse(rawInput);
  const plan: z.infer<typeof durableWorkflowPlanSchema> = {
    ...parsed,
    tasks: parsed.tasks
      .map((task) => ({ ...task, dependsOn: [...task.dependsOn].sort() }))
      .sort((left, right) => left.key.localeCompare(right.key)),
  };
  const ordered = topologicalOrder(plan);
  const planFingerprint = compileFingerprint(plan);
  const compiledByKey = new Map<string, CompiledDurableWorkflowTask>();

  for (const task of ordered) {
    const fingerprint = taskFingerprint(plan, task, planFingerprint);
    const idempotencyKey = `dwf:${plan.workflowKey}:${task.key}:${fingerprint}`;
    const dependencies = task.dependsOn.map((key) => {
      const dependency = compiledByKey.get(key);
      if (!dependency) throw new Error(`Durable workflow dependency ${key} was not compiled before ${task.key}`);
      return dependency.jobId;
    });
    const payload: JobPayload = {
      ...task.payload,
      durableWorkflowContractVersion: DURABLE_WORKFLOW_CONTRACT_VERSION,
      workflowKey: plan.workflowKey,
      workflowTaskKey: task.key,
    };
    const jobId = await enqueue(task.jobType, payload, {
      userId: plan.userId,
      businessId: plan.businessId ?? null,
      systemInstanceId: plan.systemInstanceId ?? null,
      priority: task.priority,
      maxAttempts: task.maxAttempts,
      timeoutMs: task.timeoutMs ?? null,
      runAfterMs: task.runAfterMs,
      dependsOn: dependencies,
      idempotencyKey,
    });
    compiledByKey.set(task.key, {
      key: task.key,
      jobType: task.jobType,
      jobId,
      idempotencyKey,
      dependsOn: [...task.dependsOn],
    });
  }

  const tasks = ordered.map((task) => compiledByKey.get(task.key)!);
  const dependedOn = new Set(tasks.flatMap((task) => task.dependsOn));
  return {
    contractVersion: DURABLE_WORKFLOW_CONTRACT_VERSION,
    workflowKey: plan.workflowKey,
    userId: plan.userId,
    businessId: plan.businessId ?? null,
    systemInstanceId: plan.systemInstanceId ?? null,
    compileFingerprint: planFingerprint,
    tasks,
    rootJobIds: tasks.filter((task) => task.dependsOn.length === 0).map((task) => task.jobId),
    terminalJobIds: tasks.filter((task) => !dependedOn.has(task.key)).map((task) => task.jobId),
    replaySafe: true,
  };
}

type StoredRuntimeJob = NonNullable<Awaited<ReturnType<typeof getJobById>>>;
type WorkflowJobStateRow = Pick<StoredRuntimeJob, "status" | "deadLetteredAt" | "cancellationRequested">;


/** Map the existing mission runner's durable statuses onto the ASCENSION execution-state vocabulary.
 * Approval and external waits are authoritative mission states; runtime-job DAG derivation
 * intentionally never fabricates them because jobs themselves do not model owner decisions.
 */
export function missionStatusToDurableWorkflowState(status: string): DurableWorkflowState {
  switch (status) {
    case "planning": return "validating";
    case "running": return "running";
    case "waiting_approval": return "waiting_for_approval";
    case "waiting_connection":
    case "waiting_owner": return "waiting_for_external_dependency";
    case "paused": return "paused";
    case "cancelled": return "cancelled";
    case "completed": return "completed";
    case "failed": return "failed";
    default: return "recovery_required";
  }
}

function isTerminal(job: WorkflowJobStateRow): boolean {
  return job.status === "completed" || job.status === "failed" || job.status === "cancelled" || job.deadLetteredAt != null;
}

export function deriveDurableWorkflowState(jobs: WorkflowJobStateRow[]): DurableWorkflowState {
  if (jobs.length === 0) return "recovery_required";
  const active = jobs.filter((job) => job.status === "active");
  const queued = jobs.filter((job) => job.status === "queued");
  const retrying = jobs.filter((job) => job.status === "retrying");
  const paused = jobs.filter((job) => job.status === "paused");
  const completed = jobs.filter((job) => job.status === "completed");
  const failed = jobs.filter((job) => job.status === "failed" || job.deadLetteredAt != null);
  const cancelled = jobs.filter((job) => job.status === "cancelled");

  if (active.some((job) => job.cancellationRequested)) return "cancelling";
  if (cancelled.length === jobs.length) return "cancelled";
  if (jobs.every(isTerminal) && cancelled.length > 0) return completed.length > 0 ? "partially_completed" : "cancelled";
  if (active.length > 0) return "running";
  if (retrying.length > 0) return "retrying";
  if (paused.length > 0 && queued.length === 0) return "paused";
  if (failed.length > 0) return completed.length > 0 ? "partially_completed" : "failed";
  if (completed.length === jobs.length) return "completed";
  if (queued.length > 0) return "queued";
  return "recovery_required";
}

export interface DurableWorkflowInspection {
  workflowKey: string;
  state: DurableWorkflowState;
  jobs: Array<{
    key: string;
    jobId: string;
    jobType: string;
    status: string;
    attempt: number;
    maxAttempts: number;
    progress: number;
    checkpointStage: string | null;
    cancellationRequested: boolean;
    deadLettered: boolean;
  }>;
  counts: Record<string, number>;
  exactlyOnceExternalExecution: false;
  uncertainExternalOutcomePolicy: "reconcile_before_repetition";
}

async function loadOwnedWorkflowJobs(compiled: CompiledDurableWorkflow, userId: number): Promise<Array<{ compiledTask: CompiledDurableWorkflowTask; job: StoredRuntimeJob }>> {
  if (compiled.userId !== userId) throw new Error("Durable workflow does not belong to the requested user");
  const rows: Array<{ compiledTask: CompiledDurableWorkflowTask; job: StoredRuntimeJob }> = [];
  for (const compiledTask of compiled.tasks) {
    const job = await getJobById(compiledTask.jobId);
    if (!job) throw new Error(`Durable workflow job ${compiledTask.jobId} is missing; recovery reconciliation is required`);
    if (job.userId !== userId) throw new Error("Durable workflow job ownership mismatch");
    rows.push({ compiledTask, job });
  }
  return rows;
}

export async function inspectDurableWorkflow(compiled: CompiledDurableWorkflow, userId: number): Promise<DurableWorkflowInspection> {
  const rows = await loadOwnedWorkflowJobs(compiled, userId);
  const jobs = rows.map((row) => row.job);
  const counts: Record<string, number> = {};
  for (const job of jobs) counts[job.status] = (counts[job.status] ?? 0) + 1;
  return {
    workflowKey: compiled.workflowKey,
    state: deriveDurableWorkflowState(jobs),
    jobs: rows.map(({ compiledTask, job }) => ({
      key: compiledTask.key,
      jobId: job.jobId,
      jobType: job.jobType,
      status: job.status,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
      progress: job.progress,
      checkpointStage: typeof job.checkpoint === "object" && job.checkpoint !== null && typeof (job.checkpoint as Record<string, unknown>)["stage"] === "string" ? (job.checkpoint as Record<string, unknown>)["stage"] as string : null,
      cancellationRequested: job.cancellationRequested,
      deadLettered: job.deadLetteredAt != null,
    })),
    counts,
    exactlyOnceExternalExecution: false,
    uncertainExternalOutcomePolicy: "reconcile_before_repetition",
  };
}

export async function cancelDurableWorkflow(compiled: CompiledDurableWorkflow, userId: number, reason = "Workflow cancellation requested"): Promise<{
  workflowKey: string;
  outcomes: Record<string, number>;
  inspection: DurableWorkflowInspection;
}> {
  await loadOwnedWorkflowJobs(compiled, userId);
  const outcomes: Record<string, number> = {};
  for (const task of compiled.tasks) {
    const outcome = await requestJobCancellation(task.jobId, reason);
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  return {
    workflowKey: compiled.workflowKey,
    outcomes,
    inspection: await inspectDurableWorkflow(compiled, userId),
  };
}
