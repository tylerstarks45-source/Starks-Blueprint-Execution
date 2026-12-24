import { and, desc, eq, or, sql } from "drizzle-orm";
import { adaptProcedureMemory, db, type AdaptProcedureMemory } from "@workspace/db";
import {
  assertAdaptCapabilityReference,
  assertAdaptOperationReference,
  assertPayloadBounded,
  boundedText,
  fail,
  objectOf,
  optionalPositiveInteger,
  publicId,
  recordAdaptLearningEvent,
  sanitizeMetadata,
  slugifyKey,
  validateAdaptBusinessScope,
  type Metadata,
} from "./shared";

export interface ProcedureInput {
  procedureKey: string;
  name: string;
  businessId?: number | null;
  scope?: "global_generic" | "user" | "business";
  objectivePattern?: string;
  steps?: unknown[];
  requiredCapabilities?: unknown[];
  alternativeStrategies?: unknown[];
  tenantSensitivity?: "public_generic" | "user_private" | "business_private";
  sourceOperationDbId?: number | null;
  metadata?: Metadata;
}

export async function upsertAdaptProcedure(userId: number, raw: ProcedureInput): Promise<AdaptProcedureMemory> {
  const procedureKey = slugifyKey(boundedText(raw.procedureKey, "procedureKey", 120));
  if (!procedureKey) fail(400, "invalid_input", "procedureKey must contain letters or numbers");
  const businessId = optionalPositiveInteger(raw.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  const sourceOperationDbId = await assertAdaptOperationReference(userId, raw.sourceOperationDbId, "sourceOperationDbId");
  let scope = raw.scope ?? (businessId ? "business" : "user");
  if (raw.tenantSensitivity === "public_generic") scope = "global_generic";
  if (scope === "global_generic" && businessId != null) fail(400, "invalid_input", "global generic procedure memory cannot be business-scoped");
  if (scope === "business" && businessId == null) fail(400, "invalid_input", "business-scoped procedure requires businessId");
  const steps = Array.isArray(raw.steps) ? raw.steps.slice(0, 100) : [];
  if (!steps.length) fail(400, "invalid_input", "steps must contain at least one reusable procedure step");
  const values = {
    userId,
    businessId,
    scope,
    procedureKey,
    title: boundedText(raw.name, "name", 160),
    objectivePattern: boundedText(raw.objectivePattern ?? "", "objectivePattern", 1000, false),
    steps,
    requiredCapabilities: Array.isArray(raw.requiredCapabilities) ? raw.requiredCapabilities.slice(0, 100) : [],
    alternativeMethods: Array.isArray(raw.alternativeStrategies) ? raw.alternativeStrategies.slice(0, 100) : [],
    tenantSensitivity: scope === "global_generic" ? "public_generic" : raw.tenantSensitivity ?? (businessId ? "business_private" : "user_private"),
    sourceOperationDbId,
    metadata: sanitizeMetadata(raw.metadata ?? {}),
    updatedAt: new Date(),
  };
  assertPayloadBounded(values, "procedure memory", 64_000);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_procedure'), hashtext(${`${userId}:${procedureKey}`}))`);
    const clauses = [eq(adaptProcedureMemory.userId, userId), eq(adaptProcedureMemory.procedureKey, procedureKey), eq(adaptProcedureMemory.scope, scope)];
    if (businessId == null) clauses.push(sql`${adaptProcedureMemory.businessId} is null` as never);
    else clauses.push(eq(adaptProcedureMemory.businessId, businessId));
    const [existing] = await tx.select().from(adaptProcedureMemory).where(and(...clauses)).limit(1);
    if (existing) {
      const [updated] = await tx.update(adaptProcedureMemory).set(values).where(eq(adaptProcedureMemory.id, existing.id)).returning();
      return updated ?? existing;
    }
    const [created] = await tx.insert(adaptProcedureMemory).values({ ...values, procedureMemoryId: publicId("apm") }).returning();
    if (!created) fail(500, "procedure_insert_failed", "Project ADAPT procedure memory could not be recorded");
    return created;
  });
}

export async function listAdaptProcedures(userId: number, filters: { businessId?: number | null; status?: string; limit?: number } = {}) {
  const clauses = [or(
    eq(adaptProcedureMemory.userId, userId),
    and(eq(adaptProcedureMemory.scope, "global_generic"), eq(adaptProcedureMemory.tenantSensitivity, "public_generic")),
  )!];
  if (filters.businessId != null) clauses.push(sql`(${adaptProcedureMemory.businessId} = ${filters.businessId} or ${adaptProcedureMemory.scope} = 'global_generic')` as never);
  if (filters.status) clauses.push(eq(adaptProcedureMemory.status, filters.status));
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  return db.select().from(adaptProcedureMemory).where(and(...clauses)).orderBy(desc(adaptProcedureMemory.effectivenessBasisPoints), desc(adaptProcedureMemory.updatedAt)).limit(limit);
}

export async function getAdaptProcedure(userId: number, procedureRef: string | number): Promise<AdaptProcedureMemory | null> {
  const numeric = typeof procedureRef === "number" ? procedureRef : /^\d+$/.test(String(procedureRef)) ? Number(procedureRef) : null;
  const visible = or(
    eq(adaptProcedureMemory.userId, userId),
    and(eq(adaptProcedureMemory.scope, "global_generic"), eq(adaptProcedureMemory.tenantSensitivity, "public_generic")),
  )!;
  const where = numeric
    ? and(eq(adaptProcedureMemory.id, numeric), visible)
    : and(eq(adaptProcedureMemory.procedureMemoryId, String(procedureRef)), visible);
  const [row] = await db.select().from(adaptProcedureMemory).where(where).limit(1);
  return row ?? null;
}

export async function recordAdaptProcedureOutcome(userId: number, procedureRef: string | number, input: {
  success: boolean;
  recovered?: boolean;
  operationDbId?: number | null;
  capabilityDbId?: number | null;
  summary?: string;
  details?: Metadata;
}) {
  const procedure = await getAdaptProcedure(userId, procedureRef);
  if (!procedure || procedure.userId !== userId) fail(404, "procedure_not_found", "Project ADAPT procedure memory not found");
  const operationDbId = await assertAdaptOperationReference(userId, input.operationDbId);
  const capabilityDbId = await assertAdaptCapabilityReference(userId, input.capabilityDbId);
  const successCount = procedure.successCount + (input.success ? 1 : 0);
  const failureCount = procedure.failureCount + (input.success ? 0 : 1);
  const recoveryCount = procedure.recoveryCount + (input.recovered ? 1 : 0);
  const totalOutcomes = Math.max(1, successCount + failureCount);
  const effectivenessBasisPoints = Math.round((successCount / totalOutcomes) * 10_000);
  const [updated] = await db.update(adaptProcedureMemory).set({
    successCount,
    failureCount,
    recoveryCount,
    effectivenessBasisPoints,
    lastValidatedAt: input.success ? new Date() : procedure.lastValidatedAt,
    status: input.success ? "active" : effectivenessBasisPoints < 5_000 ? "needs_review" : procedure.status,
    updatedAt: new Date(),
  }).where(eq(adaptProcedureMemory.id, procedure.id)).returning();
  await recordAdaptLearningEvent({
    userId,
    businessId: procedure.businessId,
    operationDbId: operationDbId ?? procedure.sourceOperationDbId,
    capabilityDbId,
    procedureDbId: procedure.id,
    eventType: input.recovered ? "recovery" : input.success ? "success" : "failure",
    severity: input.success || input.recovered ? "info" : "warning",
    summary: boundedText(input.summary ?? (input.success ? "Reusable procedure succeeded" : "Reusable procedure failed"), "summary", 500),
    details: sanitizeMetadata(input.details ?? {}),
  });
  return { procedure: updated ?? procedure };
}

export async function revalidateAdaptProcedure(userId: number, procedureRef: string | number, input: { success: boolean; details?: Metadata }) {
  const procedure = await getAdaptProcedure(userId, procedureRef);
  if (!procedure || procedure.userId !== userId) fail(404, "procedure_not_found", "Project ADAPT procedure memory not found");
  const [updated] = await db.update(adaptProcedureMemory).set({
    revalidationDueAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    status: input.success ? "active" : "needs_revalidation",
    updatedAt: new Date(),
  }).where(eq(adaptProcedureMemory.id, procedure.id)).returning();
  await recordAdaptLearningEvent({
    userId,
    businessId: procedure.businessId,
    operationDbId: procedure.sourceOperationDbId,
    procedureDbId: procedure.id,
    eventType: "revalidation",
    severity: input.success ? "info" : "warning",
    summary: input.success ? "Reusable procedure revalidated" : "Reusable procedure failed revalidation",
    details: sanitizeMetadata(input.details ?? {}),
  });
  return { procedure: updated ?? procedure };
}

export async function captureSuccessfulOperationProcedure(input: {
  userId: number;
  businessId?: number | null;
  sourceOperationDbId: number;
  procedureKey: string;
  name: string;
  objectivePattern: string;
  steps: unknown[];
  requiredCapabilities?: unknown[];
  details?: Metadata;
}) {
  const procedure = await upsertAdaptProcedure(input.userId, {
    procedureKey: input.procedureKey,
    name: input.name,
    businessId: input.businessId ?? null,
    objectivePattern: input.objectivePattern,
    steps: input.steps,
    requiredCapabilities: input.requiredCapabilities ?? [],
    sourceOperationDbId: input.sourceOperationDbId,
    metadata: input.details ?? {},
  });
  return recordAdaptProcedureOutcome(input.userId, procedure.id, {
    success: true,
    operationDbId: input.sourceOperationDbId,
    summary: "Successful operation captured as reusable procedure memory",
    details: input.details ?? {},
  });
}

export async function listAdaptLearningEvents(userId: number, filters: { businessId?: number | null; eventType?: string; operationDbId?: number | null; limit?: number } = {}) {
  const { adaptLearningEvents } = await import("@workspace/db");
  const clauses = [eq(adaptLearningEvents.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptLearningEvents.businessId, filters.businessId));
  if (filters.eventType) clauses.push(eq(adaptLearningEvents.eventType, filters.eventType));
  if (filters.operationDbId != null) clauses.push(eq(adaptLearningEvents.operationDbId, filters.operationDbId));
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  return db.select().from(adaptLearningEvents).where(and(...clauses)).orderBy(desc(adaptLearningEvents.occurredAt)).limit(limit);
}
