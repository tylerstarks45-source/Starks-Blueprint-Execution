import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  adaptOperationSteps,
  adaptOperations,
  db,
  type AdaptOperation,
  type AdaptOperationStep,
} from "@workspace/db";
import {
  ADAPT_OPERATION_TYPES,
  assertPayloadBounded,
  boundedText,
  fail,
  objectOf,
  optionalPositiveInteger,
  payloadHash,
  publicId,
  recordAdaptLearningEvent,
  sanitizeMetadata,
  validateAdaptBusinessScope,
  type Metadata,
} from "./shared";

export interface AdaptOperationInput {
  operationType: string;
  objective: string;
  businessId?: number | null;
  workspaceId?: number | null;
  input?: Metadata;
  idempotencyKey?: string;
  autonomyClass?: "bounded_autonomous" | "human_authorized" | "human_required";
  metadata?: Metadata;
}

function whereOperation(userId: number, operationRef: string | number) {
  const numeric = typeof operationRef === "number" ? operationRef : /^\d+$/.test(String(operationRef)) ? Number(operationRef) : null;
  return numeric
    ? and(eq(adaptOperations.id, numeric), eq(adaptOperations.userId, userId))
    : and(eq(adaptOperations.operationId, String(operationRef)), eq(adaptOperations.userId, userId));
}

function validateOperationType(value: string): string {
  if (!(ADAPT_OPERATION_TYPES as readonly string[]).includes(value)) {
    fail(400, "invalid_operation_type", `operationType must be one of ${ADAPT_OPERATION_TYPES.join(", ")}`);
  }
  return value;
}

export async function createAdaptOperation(userId: number, raw: AdaptOperationInput): Promise<{ operation: AdaptOperation; duplicate: boolean }> {
  const operationType = validateOperationType(boundedText(raw.operationType, "operationType", 80));
  const objective = boundedText(raw.objective, "objective", 2000);
  if (objective.length < 5) fail(400, "invalid_input", "objective must be at least 5 characters");
  const businessId = optionalPositiveInteger(raw.businessId, "businessId");
  const workspaceId = optionalPositiveInteger(raw.workspaceId, "workspaceId");
  const context = await validateAdaptBusinessScope(userId, businessId, workspaceId);
  const input = sanitizeMetadata(raw.input ?? {});
  assertPayloadBounded(input, "input");
  const idempotencyKey = boundedText(raw.idempotencyKey ?? `adapt:${operationType}:${objective.slice(0, 80)}`, "idempotencyKey", 160);
  if (idempotencyKey.length < 8) fail(400, "invalid_input", "idempotencyKey must be at least 8 characters");
  const hash = payloadHash({ operationType, objective, businessId, workspaceId, input });

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_operation'), ${userId})`);
    const [existing] = await tx.select().from(adaptOperations)
      .where(and(eq(adaptOperations.userId, userId), eq(adaptOperations.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (existing) {
      if (existing.payloadHash !== hash) fail(409, "idempotency_conflict", "idempotencyKey was already used with a different Project ADAPT operation payload");
      return { operation: existing, duplicate: true };
    }
    const [operation] = await tx.insert(adaptOperations).values({
      operationId: publicId("ado"),
      userId,
      businessId: context?.businessId ?? null,
      workspaceId: context?.workspaceId ?? null,
      operationType,
      objective,
      input,
      payloadHash: hash,
      idempotencyKey,
      status: "queued",
      autonomyClass: raw.autonomyClass ?? "bounded_autonomous",
      evidence: {
        contractVersion: "project-adapt/v1",
        sandboxFirst: true,
        productionDeployment: false,
        livePaidExternalActivation: false,
      },
    }).returning();
    if (!operation) fail(500, "operation_insert_failed", "Project ADAPT operation could not be recorded");
    await tx.insert(adaptOperationSteps).values({
      operationDbId: operation.id,
      userId,
      businessId: operation.businessId,
      stepIndex: 0,
      stepKey: "operation_created",
      status: "completed",
      output: { operationType, objective: objective.slice(0, 200) },
      completedAt: new Date(),
    });
    return { operation, duplicate: false };
  });
}

export async function getAdaptOperation(userId: number, operationRef: string | number): Promise<AdaptOperation | null> {
  const [operation] = await db.select().from(adaptOperations).where(whereOperation(userId, operationRef)).limit(1);
  return operation ?? null;
}

export async function requireAdaptOperation(userId: number, operationRef: string | number): Promise<AdaptOperation> {
  const operation = await getAdaptOperation(userId, operationRef);
  if (!operation) fail(404, "operation_not_found", "Project ADAPT operation not found");
  return operation;
}

export async function listAdaptOperations(userId: number, filters: { businessId?: number | null; operationType?: string; status?: string; limit?: number } = {}): Promise<AdaptOperation[]> {
  const limit = Math.max(1, Math.min(100, Math.trunc(filters.limit ?? 50) || 50));
  const clauses = [eq(adaptOperations.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptOperations.businessId, filters.businessId));
  if (filters.operationType) clauses.push(eq(adaptOperations.operationType, filters.operationType));
  if (filters.status) clauses.push(eq(adaptOperations.status, filters.status));
  return db.select().from(adaptOperations).where(and(...clauses)).orderBy(desc(adaptOperations.createdAt)).limit(limit);
}

export async function listAdaptOperationSteps(userId: number, operation: AdaptOperation): Promise<AdaptOperationStep[]> {
  return db.select().from(adaptOperationSteps)
    .where(and(eq(adaptOperationSteps.operationDbId, operation.id), eq(adaptOperationSteps.userId, userId)))
    .orderBy(asc(adaptOperationSteps.stepIndex));
}

export async function getAdaptOperationDetail(userId: number, operationRef: string | number) {
  const operation = await getAdaptOperation(userId, operationRef);
  if (!operation) return { error: "Project ADAPT operation not found", status: 404 };
  const steps = await listAdaptOperationSteps(userId, operation);
  return { operation, steps };
}

export async function upsertAdaptOperationStep(operation: AdaptOperation, input: {
  stepKey: string;
  stepIndex?: number;
  status?: string;
  input?: Metadata;
  output?: Metadata;
  evidence?: Metadata;
  humanInterventionRequired?: boolean;
  interventionReason?: string;
  error?: string | null;
  markStarted?: boolean;
  markCompleted?: boolean;
}): Promise<AdaptOperationStep> {
  const stepKey = boundedText(input.stepKey, "stepKey", 120);
  const status = boundedText(input.status ?? "running", "status", 40);
  const now = new Date();
  const values = {
    userId: operation.userId,
    businessId: operation.businessId,
    stepIndex: input.stepIndex ?? 1,
    stepKey,
    status,
    input: sanitizeMetadata(input.input ?? {}),
    output: sanitizeMetadata(input.output ?? {}),
    evidence: sanitizeMetadata(input.evidence ?? {}),
    humanInterventionRequired: input.humanInterventionRequired === true,
    interventionReason: boundedText(input.interventionReason ?? "", "interventionReason", 500, false),
    error: input.error == null ? null : boundedText(input.error, "error", 1000, false),
    ...(input.markStarted === true || status === "running" ? { startedAt: now } : {}),
    ...(input.markCompleted === true || ["completed", "failed", "skipped", "blocked"].includes(status) ? { completedAt: now } : {}),
    updatedAt: now,
  };
  const [existing] = await db.select().from(adaptOperationSteps)
    .where(and(eq(adaptOperationSteps.operationDbId, operation.id), eq(adaptOperationSteps.stepKey, stepKey)))
    .limit(1);
  if (!existing) {
    const [step] = await db.insert(adaptOperationSteps).values({ operationDbId: operation.id, ...values }).returning();
    if (!step) fail(500, "operation_step_insert_failed", "Project ADAPT operation step could not be recorded");
    return step;
  }
  const [step] = await db.update(adaptOperationSteps).set({
    ...values,
    input: { ...objectOf(existing.input), ...values.input },
    output: { ...objectOf(existing.output), ...values.output },
    evidence: { ...objectOf(existing.evidence), ...values.evidence },
    startedAt: existing.startedAt ?? values.startedAt ?? null,
    completedAt: values.completedAt ?? existing.completedAt ?? null,
  }).where(eq(adaptOperationSteps.id, existing.id)).returning();
  return step ?? existing;
}

export async function updateAdaptOperation(operation: AdaptOperation, patch: Partial<Pick<AdaptOperation, "status" | "currentStage" | "result" | "evidence" | "error" | "runtimeJobDbId" | "computeWorkloadDbId" | "apexCycleDbId" | "humanInterventionRequired" | "interventionReason">> & { mergeResult?: Metadata; mergeEvidence?: Metadata; markStarted?: boolean; markCompleted?: boolean }): Promise<AdaptOperation> {
  const now = new Date();
  const result = patch.mergeResult ? { ...objectOf(operation.result), ...sanitizeMetadata(patch.mergeResult) } : patch.result;
  const evidence = patch.mergeEvidence ? { ...objectOf(operation.evidence), ...sanitizeMetadata(patch.mergeEvidence) } : patch.evidence;
  const [updated] = await db.update(adaptOperations).set({
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.currentStage !== undefined ? { currentStage: patch.currentStage } : {}),
    ...(result !== undefined ? { result } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
    ...(patch.error !== undefined ? { error: patch.error } : {}),
    ...(patch.runtimeJobDbId !== undefined ? { runtimeJobDbId: patch.runtimeJobDbId } : {}),
    ...(patch.computeWorkloadDbId !== undefined ? { computeWorkloadDbId: patch.computeWorkloadDbId } : {}),
    ...(patch.apexCycleDbId !== undefined ? { apexCycleDbId: patch.apexCycleDbId } : {}),
    ...(patch.humanInterventionRequired !== undefined ? { humanInterventionRequired: patch.humanInterventionRequired } : {}),
    ...(patch.interventionReason !== undefined ? { interventionReason: patch.interventionReason } : {}),
    ...(patch.markStarted === true ? { startedAt: operation.startedAt ?? now } : {}),
    ...(patch.markCompleted === true ? { completedAt: now } : {}),
    updatedAt: now,
  }).where(eq(adaptOperations.id, operation.id)).returning();
  return updated ?? operation;
}

export async function completeAdaptOperation(operation: AdaptOperation, result: Metadata, evidence: Metadata = {}): Promise<AdaptOperation> {
  const updated = await updateAdaptOperation(operation, {
    status: "completed",
    currentStage: "completed",
    mergeResult: result,
    mergeEvidence: evidence,
    error: null,
    humanInterventionRequired: false,
    interventionReason: "",
    markStarted: true,
    markCompleted: true,
  });
  await recordAdaptLearningEvent({
    userId: operation.userId,
    businessId: operation.businessId,
    operationDbId: operation.id,
    eventType: "success",
    summary: `Project ADAPT ${operation.operationType} operation completed`,
    details: { operationId: operation.operationId, resultKeys: Object.keys(result).slice(0, 20) },
  });
  return updated;
}

export async function failAdaptOperation(operation: AdaptOperation, error: unknown, details: Metadata = {}): Promise<AdaptOperation> {
  const message = error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000);
  const updated = await updateAdaptOperation(operation, {
    status: "failed",
    currentStage: "failed",
    error: message,
    mergeEvidence: { failure: sanitizeMetadata(details) },
    markStarted: true,
    markCompleted: true,
  });
  await recordAdaptLearningEvent({
    userId: operation.userId,
    businessId: operation.businessId,
    operationDbId: operation.id,
    eventType: "failure",
    severity: "warning",
    summary: `Project ADAPT ${operation.operationType} operation failed`,
    details: { operationId: operation.operationId, error: message, ...sanitizeMetadata(details) },
  });
  return updated;
}

export async function blockAdaptOperationForIntervention(operation: AdaptOperation, reason: string, details: Metadata = {}): Promise<AdaptOperation> {
  const updated = await updateAdaptOperation(operation, {
    status: "waiting_authorization",
    currentStage: "waiting_authorization",
    humanInterventionRequired: true,
    interventionReason: boundedText(reason, "reason", 500),
    mergeEvidence: { intervention: sanitizeMetadata(details) },
    markStarted: true,
  });
  await recordAdaptLearningEvent({
    userId: operation.userId,
    businessId: operation.businessId,
    operationDbId: operation.id,
    eventType: "intervention_required",
    severity: "warning",
    summary: reason,
    details: { operationId: operation.operationId, ...sanitizeMetadata(details) },
  });
  return updated;
}
