import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { inArray } from "drizzle-orm";
import { computerBrowserSessions, db, deviceControlSessions, runtimeJobsTable } from "@workspace/db";
import { claimNextJob, getJobById } from "../runtime/jobs";
import { enqueueCanonicalRuntimeJob } from "../architectural-consolidation";
import { registerRuntimeWorker, stopRuntimeWorker, type RuntimeWorkerRegistration } from "../runtime/workers";
import { executeClaimedRuntimeJob } from "../runtime/worker";
import { BUSINESS_LIFECYCLE_MODELS } from "./index";
import { prepareControlledBusinessScope } from "./controlled-end-to-end";

// ASCENSION Phase 19 multi-business operations composition. This uses the
// existing durable runtime queue, tenant/type resource caps, worker settlement
// and controlled business lifecycle implementation; it does not create a second
// scheduler, worker pool, portfolio database or business isolation model.

export const MULTI_BUSINESS_OPERATIONS_CONTRACT_VERSION = "ascension.multi-business-operations.v1";

const positiveId = z.number().int().positive();
const idempotencyKeySchema = z.string().trim().min(8).max(100);
const businessModelSchema = z.enum(BUSINESS_LIFECYCLE_MODELS);

const newBusinessSchema = z.object({
  name: z.string().trim().min(3).max(160),
  typeKey: z.string().trim().min(2).max(80),
  websiteUrl: z.string().trim().url().max(1_000).optional(),
  notes: z.string().trim().max(1_000).optional(),
}).strict();

export const multiBusinessWorkloadSchema = z.object({
  businessId: positiveId.optional(),
  newBusiness: newBusinessSchema.optional(),
  objective: z.string().trim().min(10).max(1_600).optional(),
}).strict().refine((input) => (input.businessId != null) !== (input.newBusiness != null), {
  message: "Provide exactly one of businessId or newBusiness for each workload",
  path: ["businessId"],
});

const sharedShape = {
  objective: z.string().trim().min(10).max(1_600),
  workloads: z.array(multiBusinessWorkloadSchema).min(2).max(20),
  businessModel: businessModelSchema.default("digital_products"),
  confirmSandboxOperations: z.literal(true),
  maxConcurrency: z.number().int().min(2).max(20).default(4),
  idempotencyKey: idempotencyKeySchema,
};

export const multiBusinessOperationsInputSchema = z.object({
  userId: positiveId,
  ...sharedShape,
}).strict();

export const multiBusinessOperationsClientInputSchema = z.object(sharedShape).strict();

export type MultiBusinessOperationsInput = z.output<typeof multiBusinessOperationsInputSchema>;

type JsonObject = Record<string, unknown>;

function objectRecord(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonObject : {};
}

function nestedRecord(value: unknown, key: string): JsonObject {
  return objectRecord(objectRecord(value)[key]);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value as JsonObject)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalize(item)]));
  }
  return value;
}

function payloadFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

function stableShortHash(...parts: unknown[]): string {
  return createHash("sha256").update(parts.map((part) => String(part)).join(":")).digest("hex").slice(0, 16);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dateMs(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function maxOverlap(intervals: Array<{ startMs: number; endMs: number }>): number {
  const events = intervals.flatMap((interval) => [
    { at: interval.startMs, delta: 1, order: 0 },
    { at: interval.endMs, delta: -1, order: -1 },
  ]).sort((left, right) => (left.at - right.at) || (left.order - right.order));
  let active = 0;
  let maximum = 0;
  for (const event of events) {
    active += event.delta;
    maximum = Math.max(maximum, active);
  }
  return maximum;
}

function terminalStatus(status: unknown): boolean {
  return ["completed", "failed", "cancelled"].includes(String(status));
}

async function targetJobsTerminal(jobIds: string[]): Promise<boolean> {
  const rows = await db.select({ status: runtimeJobsTable.status }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
  return rows.length === jobIds.length && rows.every((row) => terminalStatus(row.status));
}

async function executeControlledJobBatch(input: {
  batchKey: string;
  jobIds: string[];
  maxConcurrency: number;
}): Promise<{ workerIds: string[]; elapsedMs: number }> {
  const startedMs = Date.now();
  const workers = await Promise.all(Array.from({ length: input.maxConcurrency }, async (_, index) => registerRuntimeWorker({
    workerKind: "controlled-multibusiness",
    capacity: 1,
    workerId: `mbo-${input.batchKey}-${index + 1}-${randomUUID()}`,
    metadata: {
      contractVersion: MULTI_BUSINESS_OPERATIONS_CONTRACT_VERSION,
      batchKey: input.batchKey,
      controlledAcceptanceWorker: true,
    },
  })));
  try {
    await Promise.all(workers.map(async (worker) => {
      for (;;) {
        if (await targetJobsTerminal(input.jobIds)) return;
        const job = await claimNextJob({
          workerId: worker.workerId,
          workerDbId: worker.id,
          jobIds: input.jobIds,
          leaseMs: 60_000,
          maxActivePerType: input.maxConcurrency,
          maxActivePerTenant: input.maxConcurrency,
        });
        if (!job) {
          await delay(25);
          continue;
        }
        await executeClaimedRuntimeJob(job, worker);
      }
    }));
  } finally {
    await Promise.allSettled(workers.map((worker: RuntimeWorkerRegistration) => stopRuntimeWorker(worker.workerId)));
  }
  return { workerIds: workers.map((worker) => worker.workerId), elapsedMs: Date.now() - startedMs };
}

export async function runMultiBusinessOperations(rawInput: MultiBusinessOperationsInput): Promise<Record<string, unknown>> {
  const input = multiBusinessOperationsInputSchema.parse(rawInput);
  const batchHash = stableShortHash(input.userId, input.idempotencyKey, input.objective, input.businessModel, JSON.stringify(canonicalize(input.workloads)));
  const batchKey = `mbatch-${batchHash}`;
  const startedAt = new Date();

  const prepared = [] as Array<{
    index: number;
    businessId: number;
    businessCreated: boolean;
    controlled: JsonObject;
    runtimeIdempotencyKey: string;
    fingerprint: string;
  }>;

  for (const [zeroIndex, workload] of input.workloads.entries()) {
    const index = zeroIndex + 1;
    const childIdempotencyKey = `${input.idempotencyKey}:workload:${index}`;
    const objective = workload.objective ?? `${input.objective} — controlled business workload ${index}`;
    const preparationInput = {
      userId: input.userId,
      businessId: workload.businessId,
      newBusiness: workload.newBusiness,
      objective,
      businessModel: input.businessModel,
      confirmSandboxOperations: true as const,
      idempotencyKey: childIdempotencyKey,
    };
    const resolved = await prepareControlledBusinessScope(preparationInput);
    const controlled = {
      userId: input.userId,
      businessId: resolved.business.id,
      objective,
      businessModel: input.businessModel,
      confirmSandboxOperations: true as const,
      idempotencyKey: childIdempotencyKey,
    };
    prepared.push({
      index,
      businessId: resolved.business.id,
      businessCreated: resolved.created,
      controlled,
      runtimeIdempotencyKey: `${childIdempotencyKey}:runtime`,
      fingerprint: payloadFingerprint(controlled),
    });
  }

  const distinctBusinesses = new Set(prepared.map((item) => item.businessId));
  if (distinctBusinesses.size !== prepared.length) {
    throw new Error("Multi-business workloads must target distinct businesses; duplicate concurrent business scopes are not isolated workloads");
  }

  const jobIds: string[] = [];
  for (const item of prepared) {
    const payload = {
      controlled: item.controlled,
      multiBusiness: {
        contractVersion: MULTI_BUSINESS_OPERATIONS_CONTRACT_VERSION,
        batchKey,
        workloadIndex: item.index,
        workloadCount: prepared.length,
        payloadFingerprint: item.fingerprint,
        sandboxOnly: true,
      },
    };
    const jobId = await enqueueCanonicalRuntimeJob("business_lifecycle_controlled", payload, {
      userId: input.userId,
      businessId: item.businessId,
      idempotencyKey: item.runtimeIdempotencyKey,
      priority: 10,
      maxAttempts: 2,
      timeoutMs: 180_000,
    });
    const row = await getJobById(jobId);
    const existingFingerprint = nestedRecord(row?.payload, "multiBusiness").payloadFingerprint;
    if (existingFingerprint !== item.fingerprint) {
      throw new Error(`Multi-business runtime idempotency key conflicts with different workload input at position ${item.index}`);
    }
    jobIds.push(jobId);
  }

  const beforeExecutionRows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
  const duplicateBeforeExecution = beforeExecutionRows.length === jobIds.length && beforeExecutionRows.every((row) => row.status === "completed");
  const execution = duplicateBeforeExecution
    ? { workerIds: [] as string[], elapsedMs: 0 }
    : await executeControlledJobBatch({ batchKey: batchHash, jobIds, maxConcurrency: input.maxConcurrency });

  const rows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
  const rowsByJobId = new Map(rows.map((row) => [row.jobId, row]));
  const orderedRows = jobIds.map((jobId) => rowsByJobId.get(jobId)).filter((row): row is NonNullable<typeof row> => row != null);
  const results = orderedRows.map((row, zeroIndex) => {
    const payloadControlled = nestedRecord(row.payload, "controlled");
    const result = objectRecord(row.result);
    const lifecycle = nestedRecord(result, "lifecycle");
    const operations = nestedRecord(result, "operations");
    const verification = nestedRecord(result, "verification");
    const generatedAssets = objectRecord(result.generatedAssets);
    const startMs = dateMs(row.startedAt);
    const endMs = dateMs(row.completedAt);
    return {
      workloadIndex: zeroIndex + 1,
      jobId: row.jobId,
      jobStatus: row.status,
      userId: row.userId,
      businessId: row.businessId,
      expectedBusinessId: Number(payloadControlled.businessId ?? 0),
      resultBusinessId: Number(result.businessId ?? 0),
      lifecycleId: typeof lifecycle.lifecycleId === "string" ? lifecycle.lifecycleId : null,
      lifecycleStatus: typeof lifecycle.status === "string" ? lifecycle.status : null,
      lifecycleCompletedStages: Number(lifecycle.completedStages ?? 0),
      operationsWorkflowId: typeof operations.workflowId === "string" ? operations.workflowId : null,
      operationsCompleted: operations.workflowStatus === "completed" && operations.allStepsCompleted === true,
      generatedAssetCount: Object.values(generatedAssets).filter((value) => value != null && value !== "").length,
      verificationPassed: verification.controlledEndToEndWorkflow === true && verification.executableOperationsCompleted === true,
      startedAt: row.startedAt?.toISOString?.() ?? null,
      completedAt: row.completedAt?.toISOString?.() ?? null,
      durationMs: startMs != null && endMs != null ? Math.max(0, endMs - startMs) : null,
      runtimeContext: {
        userIdMatches: row.userId === input.userId,
        businessIdMatches: row.businessId === Number(payloadControlled.businessId ?? 0),
        resultBusinessIdMatches: Number(result.businessId ?? 0) === row.businessId,
      },
    };
  });

  const intervals = orderedRows.flatMap((row) => {
    const startMs = dateMs(row.startedAt);
    const endMs = dateMs(row.completedAt);
    return startMs != null && endMs != null && endMs >= startMs ? [{ startMs, endMs }] : [];
  });
  const firstStartMs = intervals.length ? Math.min(...intervals.map((interval) => interval.startMs)) : null;
  const lastEndMs = intervals.length ? Math.max(...intervals.map((interval) => interval.endMs)) : null;
  const executionWindowMs = firstStartMs != null && lastEndMs != null ? Math.max(1, lastEndMs - firstStartMs) : execution.elapsedMs;
  const completedWorkloads = results.filter((row) => row.jobStatus === "completed").length;
  const failedWorkloads = results.filter((row) => row.jobStatus === "failed").length;
  const maxObservedConcurrency = maxOverlap(intervals);
  const throughputPerMinute = executionWindowMs > 0 ? Number(((completedWorkloads * 60_000) / executionWindowMs).toFixed(3)) : 0;
  const scopeCorrect = results.every((row) =>
    row.userId === input.userId &&
    row.businessId === row.expectedBusinessId &&
    row.resultBusinessId === row.businessId &&
    row.runtimeContext.userIdMatches &&
    row.runtimeContext.businessIdMatches &&
    row.runtimeContext.resultBusinessIdMatches
  );
  const uniqueResultBusinesses = new Set(results.map((row) => row.resultBusinessId));
  const lifecycleIdentityUnique = new Set(results.map((row) => row.lifecycleId)).size === results.length;
  const operationsIdentityUnique = new Set(results.map((row) => row.operationsWorkflowId)).size === results.length;
  const businessIdSet = new Set(prepared.map((item) => item.businessId));
  const [browserSessionRows, deviceSessionRows] = await Promise.all([
    db.select().from(computerBrowserSessions).where(inArray(computerBrowserSessions.businessId, prepared.map((item) => item.businessId))),
    db.select().from(deviceControlSessions).where(inArray(deviceControlSessions.businessId, prepared.map((item) => item.businessId))),
  ]);
  const browserSessionScopesCorrect = browserSessionRows.every((row) => row.userId === input.userId && row.businessId != null && businessIdSet.has(row.businessId));
  const deviceSessionScopesCorrect = deviceSessionRows.every((row) => row.userId === input.userId && row.businessId != null && businessIdSet.has(row.businessId));
  const allVerified = completedWorkloads === prepared.length &&
    failedWorkloads === 0 &&
    results.every((row) =>
      row.lifecycleCompletedStages === 23 &&
      row.operationsCompleted &&
      row.generatedAssetCount >= 12 &&
      row.verificationPassed
    );
  const isolationVerificationPassed = scopeCorrect &&
    uniqueResultBusinesses.size === prepared.length &&
    lifecycleIdentityUnique &&
    operationsIdentityUnique &&
    browserSessionScopesCorrect &&
    deviceSessionScopesCorrect;

  if (!allVerified || !isolationVerificationPassed) {
    throw new Error(`Multi-business controlled execution incomplete: completed=${completedWorkloads}/${prepared.length}, failed=${failedWorkloads}, scopeCorrect=${scopeCorrect}, isolation=${isolationVerificationPassed}`);
  }

  return {
    contractVersion: MULTI_BUSINESS_OPERATIONS_CONTRACT_VERSION,
    userId: input.userId,
    batchId: batchKey,
    duplicate: duplicateBeforeExecution,
    simulationOnly: true,
    workloadCount: prepared.length,
    requestedMaxConcurrency: input.maxConcurrency,
    workerIds: execution.workerIds,
    jobIds,
    businessIds: prepared.map((item) => item.businessId),
    businessesCreated: prepared.filter((item) => item.businessCreated).length,
    completedWorkloads,
    failedWorkloads,
    maxObservedConcurrency,
    measuredConcurrentExecution: maxObservedConcurrency >= Math.min(2, input.maxConcurrency, prepared.length),
    throughputPerMinute,
    executionWindowMs,
    queueElapsedMs: execution.elapsedMs,
    scheduler: {
      type: "existing_durable_runtime_jobs",
      jobType: "business_lifecycle_controlled",
      typeConcurrencyCap: input.maxConcurrency,
      tenantConcurrencyCap: input.maxConcurrency,
      maxAttemptsPerJob: 2,
      noSecondSchedulerCreated: true,
    },
    workloads: results,
    isolationVerification: {
      passed: isolationVerificationPassed,
      distinctBusinessCount: uniqueResultBusinesses.size,
      runtimeJobUserBusinessScopesCorrect: scopeCorrect,
      lifecycleIdentitiesUnique: lifecycleIdentityUnique,
      operationsWorkflowIdentitiesUnique: operationsIdentityUnique,
      credentialAccessPathUsedByControlledLifecycle: false,
      browserSessionsCreated: browserSessionRows.length,
      browserSessionScopesCorrect,
      computerSessionsCreated: deviceSessionRows.length,
      computerSessionScopesCorrect: deviceSessionScopesCorrect,
      externalIntegrationMutationPathUsedByControlledLifecycle: false,
      externalCustomerContact: false,
      externalPaymentProviderUsed: false,
      realMoney: false,
      sandboxOnly: true,
    },
    timing: {
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
    },
    boundaries: {
      productionDeployment: false,
      publicPublishing: false,
      paidAdvertising: false,
      liveExternalInference: false,
      revenueNotGuaranteed: true,
      exactlyOnceExternalProviderExecution: false,
    },
  };
}
