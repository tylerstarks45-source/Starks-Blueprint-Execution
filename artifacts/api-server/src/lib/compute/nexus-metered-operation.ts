import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import {
  computeCreditLedgerEntriesTable,
  computeCreditReservationsTable,
  computeSpendingLimitsTable,
  computeUsageRecordsTable,
  db,
  runtimeJobsTable,
} from "@workspace/db";
import {
  beginComputeOperationExecution,
  ComputeCreditError,
  finalizeComputeOperationReservation,
  getComputeCreditAccount,
  reserveComputeCreditsForOperation,
} from "./credits";
import { claimNextJob, getJobById } from "../runtime/jobs";
import { enqueueCanonicalRuntimeJob } from "../architectural-consolidation";
import { executeClaimedRuntimeJob, type JobExecutionContext } from "../runtime/worker";
import { registerRuntimeWorker, stopRuntimeWorker, type RuntimeWorkerRegistration } from "../runtime/workers";

// ASCENSION Phase 20 controlled NEXUS operation accounting. This module uses
// the existing durable runtime queue and immutable compute-credit ledger; it
// does not create a second scheduler, wallet, credit database or payment path.

export const NEXUS_METERED_OPERATION_CONTRACT_VERSION = "ascension.nexus-metered-operation.v1";

const positiveId = z.number().int().positive();
const microsSchema = z.number().int().positive().max(1_000_000_000);
const idempotencyKeySchema = z.string().trim().min(8).max(120);
const resourceKindSchema = z.enum(["worker_execution", "model_inference", "computer_operation", "media_generation"]);
const syntheticOutcomeSchema = z.enum(["metered_success", "provider_rejected", "uncertain_billing", "usage_above_reservation"]);

export const nexusMeteredOperationSpecSchema = z.object({
  operationKey: z.string().trim().min(3).max(80),
  resourceKind: resourceKindSchema.default("worker_execution"),
  providerId: z.string().trim().min(2).max(80).default("runtime-worker"),
  maximumCostMicros: microsSchema,
  syntheticOutcome: syntheticOutcomeSchema,
  actualCostMicros: z.number().int().nonnegative().max(1_000_000_000).optional(),
  durationMs: z.number().int().min(1).max(250).default(5),
}).strict().superRefine((value, ctx) => {
  if (["metered_success", "usage_above_reservation"].includes(value.syntheticOutcome) && value.actualCostMicros == null) {
    ctx.addIssue({ code: "custom", path: ["actualCostMicros"], message: "metered synthetic outcomes require exact actualCostMicros" });
  }
  if (value.syntheticOutcome === "metered_success" && value.actualCostMicros != null && value.actualCostMicros > value.maximumCostMicros) {
    ctx.addIssue({ code: "custom", path: ["actualCostMicros"], message: "metered_success actual cost must not exceed the operation reservation" });
  }
  if (value.syntheticOutcome === "usage_above_reservation" && value.actualCostMicros != null && value.actualCostMicros <= value.maximumCostMicros) {
    ctx.addIssue({ code: "custom", path: ["actualCostMicros"], message: "usage_above_reservation actual cost must exceed the operation reservation" });
  }
});

export type NexusMeteredOperationSpec = z.output<typeof nexusMeteredOperationSpecSchema>;

export const controlledNexusMissionInputSchema = z.object({
  userId: positiveId,
  businessId: positiveId.optional(),
  missionKey: z.string().trim().min(3).max(100).optional(),
  missionBudgetMicros: microsSchema,
  maxConcurrency: z.number().int().min(2).max(8).default(4),
  operations: z.array(nexusMeteredOperationSpecSchema).min(2).max(12),
  confirmSandboxOperations: z.literal(true),
  idempotencyKey: idempotencyKeySchema,
}).strict().superRefine((value, ctx) => {
  const keys = new Set(value.operations.map((operation) => operation.operationKey));
  if (keys.size !== value.operations.length) ctx.addIssue({ code: "custom", path: ["operations"], message: "operationKey values must be unique within a mission" });
});

export type ControlledNexusMissionInput = z.output<typeof controlledNexusMissionInputSchema>;

const jobPayloadSchema = z.object({
  nexusMeteredOperation: z.object({
    contractVersion: z.literal(NEXUS_METERED_OPERATION_CONTRACT_VERSION),
    userId: positiveId,
    businessId: positiveId.optional(),
    missionKey: z.string().trim().min(3).max(100),
    operationKey: z.string().trim().min(3).max(80),
    resourceKind: resourceKindSchema,
    providerId: z.string().trim().min(2).max(80),
    maximumCostMicros: microsSchema,
    syntheticOutcome: syntheticOutcomeSchema,
    actualCostMicros: z.number().int().nonnegative().max(1_000_000_000).optional(),
    durationMs: z.number().int().min(1).max(250),
    reservationIdempotencyKey: idempotencyKeySchema,
    finalizationIdempotencyKey: idempotencyKeySchema,
    confirmedSandboxOperation: z.literal(true),
    payloadFingerprint: z.string().trim().length(20),
  }).strict(),
}).strict();

type JsonObject = Record<string, unknown>;

function objectRecord(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonObject : {};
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

function stableHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 20);
}

function terminalStatus(status: unknown): boolean {
  return ["completed", "failed", "cancelled"].includes(String(status));
}

async function targetJobsTerminal(jobIds: string[]): Promise<boolean> {
  const rows = await db.select({ status: runtimeJobsTable.status }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
  return rows.length === jobIds.length && rows.every((row) => terminalStatus(row.status));
}

async function executeControlledNexusJobBatch(input: { batchKey: string; jobIds: string[]; maxConcurrency: number }): Promise<{ workerIds: string[]; elapsedMs: number }> {
  const startedMs = Date.now();
  const workers = await Promise.all(Array.from({ length: input.maxConcurrency }, async (_, index) => registerRuntimeWorker({
    workerKind: "controlled-nexus-accounting",
    capacity: 1,
    workerId: `nexus-${input.batchKey}-${index + 1}-${randomUUID()}`,
    metadata: { contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION, batchKey: input.batchKey, controlledAcceptanceWorker: true },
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
          await delay(20);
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

export async function ensureNexusMissionBudget(input: {
  userId: number;
  missionKey: string;
  budgetMicros: number;
  actorUserId?: number | null;
}): Promise<{ created: boolean; limitId: number; reused: boolean }> {
  if (!Number.isSafeInteger(input.budgetMicros) || input.budgetMicros <= 0) throw new ComputeCreditError(400, "invalid_mission_budget", "mission budget must be a positive exact integer number of micro-dollars");
  const existing = await db.select().from(computeSpendingLimitsTable).where(and(
    eq(computeSpendingLimitsTable.userId, input.userId),
    eq(computeSpendingLimitsTable.scopeType, "task"),
    eq(computeSpendingLimitsTable.scopeKey, input.missionKey),
    eq(computeSpendingLimitsTable.window, "total"),
    eq(computeSpendingLimitsTable.active, true),
  )).limit(1);
  if (existing[0]) {
    if (existing[0].limitMicros !== input.budgetMicros) {
      throw new ComputeCreditError(409, "mission_budget_conflict", "mission key already has a different active total compute budget");
    }
    return { created: false, limitId: existing[0].id, reused: true };
  }
  const [inserted] = await db.insert(computeSpendingLimitsTable).values({
    userId: input.userId,
    scopeType: "task",
    scopeKey: input.missionKey,
    window: "total",
    limitMicros: input.budgetMicros,
    active: true,
    createdByUserId: input.actorUserId ?? input.userId,
  }).returning();
  if (!inserted) throw new ComputeCreditError(500, "mission_budget_insert_failed", "mission compute budget insert failed");
  return { created: true, limitId: inserted.id, reused: false };
}

export async function handleNexusMeteredOperationJob(payload: unknown, context?: JobExecutionContext): Promise<Record<string, unknown>> {
  if (!context) throw new Error("NEXUS metered operation requires durable runtime execution context");
  const parsed = jobPayloadSchema.parse(payload);
  const operation = parsed.nexusMeteredOperation;
  if (context.userId !== operation.userId || (operation.businessId != null && context.businessId !== operation.businessId)) {
    throw new Error("NEXUS metered operation runtime ownership does not match the authorized payload scope");
  }
  const startedAt = new Date();
  const reservation = await reserveComputeCreditsForOperation({
    userId: operation.userId,
    businessId: operation.businessId ?? null,
    providerId: operation.providerId,
    resourceKind: operation.resourceKind,
    operationKey: operation.operationKey,
    taskKey: operation.missionKey,
    amountMicros: operation.maximumCostMicros,
    maximumAuthorizedCostMicros: operation.maximumCostMicros,
    idempotencyKey: operation.reservationIdempotencyKey,
    ttlMs: 120_000,
    metadata: {
      runtimeJobId: context.jobId,
      workerId: context.workerId,
      missionKey: operation.missionKey,
      controlledSyntheticMetering: true,
    },
  });
  if (!reservation.authorized) {
    return {
      contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION,
      operationKey: operation.operationKey,
      missionKey: operation.missionKey,
      authorized: false,
      rejectionCode: reservation.code,
      rejectionReason: reservation.reason,
      billedMicros: 0,
      releasedMicros: 0,
      reconciliationRequired: false,
      duplicateExecutionPrevented: true,
      syntheticMetering: true,
      paidExternalExecutionPerformed: false,
    };
  }

  const metadata = objectRecord(reservation.reservation.metadata);
  if (reservation.deduplicated) {
    const finalization = objectRecord(metadata.finalization);
    if (Object.keys(finalization).length > 0) {
      return {
        contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION,
        operationKey: operation.operationKey,
        missionKey: operation.missionKey,
        authorized: true,
        reservationId: reservation.reservation.reservationId,
        deduplicated: true,
        duplicateExecutionPrevented: true,
        reservationStatus: reservation.reservation.status,
        executionStatus: metadata.executionStatus ?? null,
        billedMicros: Number(finalization.billedMicros ?? 0),
        releasedMicros: Number(finalization.releasedMicros ?? 0),
        reconciliationRequired: reservation.reservation.status === "reconciliation_required",
        syntheticMetering: true,
        paidExternalExecutionPerformed: false,
      };
    }
    if (metadata.executionStatus === "started") {
      throw new ComputeCreditError(409, "uncertain_repeat_blocked", "metered operation started before a prior interrupted attempt finalized; refusing to report success or repeat potentially billable execution");
    }
  }

  try {
    await beginComputeOperationExecution({
      userId: operation.userId,
      reservationId: reservation.reservation.reservationId,
      executionReference: context.jobId,
    });
  } catch (error) {
    if (error instanceof ComputeCreditError && ["uncertain_repeat_blocked", "operation_already_finalized"].includes(error.code)) {
      return {
        contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION,
        operationKey: operation.operationKey,
        missionKey: operation.missionKey,
        authorized: true,
        reservationId: reservation.reservation.reservationId,
        deduplicated: true,
        duplicateExecutionPrevented: true,
        repeatBlockedCode: error.code,
        reconciliationRequired: error.code === "uncertain_repeat_blocked",
        syntheticMetering: true,
        paidExternalExecutionPerformed: false,
      };
    }
    throw error;
  }

  await delay(operation.durationMs);
  const endedAt = new Date();
  const outcome = operation.syntheticOutcome === "metered_success" || operation.syntheticOutcome === "usage_above_reservation"
    ? {
      kind: "metered" as const,
      actualCostMicros: operation.actualCostMicros!,
      evidence: {
        controlledSyntheticMetering: true,
        runtimeJobId: context.jobId,
        workerId: context.workerId,
        syntheticOutcome: operation.syntheticOutcome,
      },
      usageStatus: "metered" as const,
    }
    : operation.syntheticOutcome === "provider_rejected"
      ? {
        kind: "nonbillable_rejected" as const,
        reason: "controlled provider rejection occurred before billable execution",
        evidence: { controlledSyntheticMetering: true, runtimeJobId: context.jobId, workerId: context.workerId, syntheticOutcome: operation.syntheticOutcome },
      }
      : {
        kind: "uncertain" as const,
        reason: "controlled interrupted operation makes final provider billing uncertain",
        evidence: { controlledSyntheticMetering: true, runtimeJobId: context.jobId, workerId: context.workerId, syntheticOutcome: operation.syntheticOutcome },
      };
  const settlement = await finalizeComputeOperationReservation({
    userId: operation.userId,
    reservationId: reservation.reservation.reservationId,
    idempotencyKey: operation.finalizationIdempotencyKey,
    outcome,
    usageStartedAt: startedAt,
    usageEndedAt: endedAt,
    actorType: "system",
  });
  const account = await getComputeCreditAccount(operation.userId);
  return {
    contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION,
    operationKey: operation.operationKey,
    missionKey: operation.missionKey,
    authorized: true,
    reservationId: reservation.reservation.reservationId,
    usageRecordId: settlement.usageRecord?.usageRecordId ?? null,
    deduplicated: settlement.deduplicated,
    duplicateExecutionPrevented: true,
    reservationStatus: settlement.reservation.status,
    billedMicros: settlement.billedMicros,
    releasedMicros: settlement.releasedMicros,
    reconciliationRequired: settlement.reconciliationRequired,
    exactIntegerAccounting: true,
    syntheticMetering: true,
    paidExternalExecutionPerformed: false,
    account: {
      availableMicros: account.availableMicros,
      reservedMicros: account.reservedMicros,
      consumedMicros: account.consumedMicros,
    },
  };
}

export async function runControlledNexusMission(rawInput: ControlledNexusMissionInput): Promise<Record<string, unknown>> {
  const input = controlledNexusMissionInputSchema.parse(rawInput);
  const missionKey = input.missionKey ?? `nexus-mission-${stableHash([input.userId, input.idempotencyKey])}`;
  const batchKey = `nexus-batch-${stableHash([input.userId, input.idempotencyKey, missionKey])}`;
  const budget = await ensureNexusMissionBudget({ userId: input.userId, missionKey, budgetMicros: input.missionBudgetMicros, actorUserId: input.userId });
  const jobIds: string[] = [];
  const startedAt = new Date();

  for (const operation of input.operations) {
    const reservationIdempotencyKey = `${input.idempotencyKey}:op:${operation.operationKey}:reserve`;
    const finalizationIdempotencyKey = `${input.idempotencyKey}:op:${operation.operationKey}:final`;
    const payload = {
      nexusMeteredOperation: {
        contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION,
        userId: input.userId,
        businessId: input.businessId,
        missionKey,
        operationKey: operation.operationKey,
        resourceKind: operation.resourceKind,
        providerId: operation.providerId,
        maximumCostMicros: operation.maximumCostMicros,
        syntheticOutcome: operation.syntheticOutcome,
        actualCostMicros: operation.actualCostMicros,
        durationMs: operation.durationMs,
        reservationIdempotencyKey,
        finalizationIdempotencyKey,
        confirmedSandboxOperation: true as const,
        payloadFingerprint: "",
      },
    };
    const fingerprint = stableHash(payload);
    payload.nexusMeteredOperation.payloadFingerprint = fingerprint;
    const jobId = await enqueueCanonicalRuntimeJob("nexus_metered_operation", payload, {
      userId: input.userId,
      businessId: input.businessId ?? null,
      idempotencyKey: `${input.idempotencyKey}:op:${operation.operationKey}:job`,
      priority: 10,
      maxAttempts: 2,
      timeoutMs: 60_000,
    });
    const row = await getJobById(jobId);
    const existingFingerprint = objectRecord(objectRecord(row?.payload).nexusMeteredOperation).payloadFingerprint;
    if (existingFingerprint != null && existingFingerprint !== fingerprint) {
      throw new Error(`NEXUS runtime idempotency key conflicts with different operation input for ${operation.operationKey}`);
    }
    jobIds.push(jobId);
  }

  const beforeRows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
  const duplicateBeforeExecution = beforeRows.length === jobIds.length && beforeRows.every((row) => row.status === "completed");
  const execution = duplicateBeforeExecution
    ? { workerIds: [] as string[], elapsedMs: 0 }
    : await executeControlledNexusJobBatch({ batchKey, jobIds, maxConcurrency: input.maxConcurrency });
  const rows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
  const rowsByJobId = new Map(rows.map((row) => [row.jobId, row]));

  const reservations = await db.select().from(computeCreditReservationsTable).where(and(
    eq(computeCreditReservationsTable.userId, input.userId),
    eq(computeCreditReservationsTable.taskKey, missionKey),
  ));
  const reservationIds = reservations.map((row) => row.id);
  const usageRecords = reservationIds.length ? await db.select().from(computeUsageRecordsTable).where(inArray(computeUsageRecordsTable.reservationDbId, reservationIds)) : [];
  const ledgerEntries = reservationIds.length ? await db.select().from(computeCreditLedgerEntriesTable).where(inArray(computeCreditLedgerEntriesTable.reservationDbId, reservationIds)) : [];
  const account = await getComputeCreditAccount(input.userId);

  const operations = input.operations.map((operation, index) => {
    const jobId = jobIds[index]!;
    const row = rowsByJobId.get(jobId);
    const result = objectRecord(row?.result);
    return {
      operationKey: operation.operationKey,
      jobId,
      jobStatus: row?.status ?? "missing",
      authorized: result.authorized === true,
      rejectionCode: typeof result.rejectionCode === "string" ? result.rejectionCode : null,
      reservationId: typeof result.reservationId === "string" ? result.reservationId : null,
      reservationStatus: typeof result.reservationStatus === "string" ? result.reservationStatus : null,
      usageRecordId: typeof result.usageRecordId === "string" ? result.usageRecordId : null,
      billedMicros: Number(result.billedMicros ?? 0),
      releasedMicros: Number(result.releasedMicros ?? 0),
      reconciliationRequired: result.reconciliationRequired === true,
      deduplicated: result.deduplicated === true,
      duplicateExecutionPrevented: result.duplicateExecutionPrevented === true,
      syntheticOutcome: operation.syntheticOutcome,
      startedAt: row?.startedAt?.toISOString?.() ?? null,
      completedAt: row?.completedAt?.toISOString?.() ?? null,
    };
  });

  const intervals = rows.flatMap((row) => {
    const startMs = dateMs(row.startedAt);
    const endMs = dateMs(row.completedAt);
    return startMs != null && endMs != null && endMs >= startMs ? [{ startMs, endMs }] : [];
  });
  const plannedMeteredSuccessMicros = input.operations.reduce((sum, operation) => sum + (operation.syntheticOutcome === "metered_success" ? operation.actualCostMicros ?? 0 : 0), 0);
  const usageTotal = usageRecords.reduce((sum, row) => sum + row.amountMicros, 0);
  const usageLedgerTotal = ledgerEntries.filter((row) => row.entryType === "usage").reduce((sum, row) => sum + row.amountMicros, 0);
  const consumedTotal = reservations.reduce((sum, row) => sum + row.consumedMicros, 0);
  const releaseLedgerTotal = ledgerEntries.filter((row) => row.entryType === "reservation_release").reduce((sum, row) => sum + row.amountMicros, 0);
  const releasedTotal = reservations.reduce((sum, row) => sum + row.releasedMicros, 0);
  const reconciliationRequiredCount = reservations.filter((row) => row.status === "reconciliation_required").length;
  const exactInvariant = usageTotal === usageLedgerTotal && usageTotal === consumedTotal && releaseLedgerTotal === releasedTotal;
  const completedOperations = operations.filter((operation) => operation.jobStatus === "completed").length;
  const authorizedOperations = operations.filter((operation) => operation.authorized).length;
  const unauthorizedOperations = operations.filter((operation) => !operation.authorized).length;
  const exposureRejected = operations.some((operation) => operation.rejectionCode === "task_spending_limit_exceeded" || operation.rejectionCode === "insufficient_compute_credits");

  return {
    contractVersion: NEXUS_METERED_OPERATION_CONTRACT_VERSION,
    userId: input.userId,
    businessId: input.businessId ?? null,
    missionKey,
    missionBudget: {
      limitId: budget.limitId,
      budgetMicros: input.missionBudgetMicros,
      created: budget.created,
      reused: budget.reused,
      scopeType: "task",
      window: "total",
    },
    duplicate: duplicateBeforeExecution,
    simulationOnly: true,
    operationCount: input.operations.length,
    requestedMaxConcurrency: input.maxConcurrency,
    workerIds: execution.workerIds,
    jobIds,
    completedOperations,
    authorizedOperations,
    unauthorizedOperations,
    maxObservedConcurrency: maxOverlap(intervals),
    measuredConcurrentExecution: maxOverlap(intervals) >= Math.min(2, input.maxConcurrency, input.operations.length),
    exactInvariant,
    accounting: {
      plannedMeteredSuccessMicros,
      actualBilledMicros: usageTotal,
      usageRecordsCount: usageRecords.length,
      usageTotalMicros: usageTotal,
      usageLedgerTotalMicros: usageLedgerTotal,
      consumedReservationMicros: consumedTotal,
      releaseLedgerTotalMicros: releaseLedgerTotal,
      releasedReservationMicros: releasedTotal,
      reconciliationRequiredCount,
      ledgerEntryCount: ledgerEntries.length,
      reservationCount: reservations.length,
      finalAccount: {
        availableMicros: account.availableMicros,
        reservedMicros: account.reservedMicros,
        consumedMicros: account.consumedMicros,
      },
      exposureRejectionObserved: exposureRejected,
      zeroMarkup: true,
      noAutomaticRechargeActivated: account.autoReplenishEnabled !== true,
    },
    operations,
    scheduler: {
      type: "existing_durable_runtime_jobs",
      jobType: "nexus_metered_operation",
      noSecondSchedulerCreated: true,
    },
    timing: {
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      queueElapsedMs: execution.elapsedMs,
    },
    boundaries: {
      controlledSyntheticMetering: true,
      liveExternalProviderExecution: false,
      paidExternalExecutionPerformed: false,
      realPaymentsActivated: false,
      automaticRechargeActivated: false,
      exactlyOnceExternalProviderExecution: false,
    },
  };
}
