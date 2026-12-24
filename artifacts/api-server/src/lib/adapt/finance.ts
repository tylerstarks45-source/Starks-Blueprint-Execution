import { and, desc, eq, sql } from "drizzle-orm";
import {
  adaptFinancialEntries,
  adaptFinancialPolicies,
  db,
  type AdaptFinancialEntry,
  type AdaptFinancialPolicy,
} from "@workspace/db";
import {
  assertAdaptFinancialPolicyReference,
  assertAdaptOperationReference,
  assertPayloadBounded,
  boundedText,
  exactNonNegativeMicros,
  exactPositiveMicros,
  fail,
  objectOf,
  optionalPositiveInteger,
  publicId,
  sanitizeMetadata,
  validateAdaptBusinessScope,
  type Metadata,
} from "./shared";

export interface AdaptFinancialPolicyInput {
  businessId?: number | null;
  maximumBudgetMicros?: number;
  dailySpendLimitMicros?: number;
  monthlySpendLimitMicros?: number;
  authorizationRequiredAboveMicros?: number;
  emergencyStop?: boolean;
  reinvestmentAllowed?: boolean;
  status?: "active" | "suspended";
  metadata?: Metadata;
}

function scopeKeyFor(userId: number, businessId: number | null): string {
  return businessId == null ? `user:${userId}` : `user:${userId}:business:${businessId}`;
}

export async function upsertAdaptFinancialPolicy(userId: number, raw: AdaptFinancialPolicyInput): Promise<AdaptFinancialPolicy> {
  const businessId = optionalPositiveInteger(raw.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  const values = {
    userId,
    businessId,
    scopeKey: scopeKeyFor(userId, businessId),
    maximumBudgetMicros: exactNonNegativeMicros(raw.maximumBudgetMicros ?? 0, "maximumBudgetMicros"),
    dailySpendLimitMicros: exactNonNegativeMicros(raw.dailySpendLimitMicros ?? 0, "dailySpendLimitMicros"),
    monthlySpendLimitMicros: exactNonNegativeMicros(raw.monthlySpendLimitMicros ?? 0, "monthlySpendLimitMicros"),
    authorizationRequiredAboveMicros: exactNonNegativeMicros(raw.authorizationRequiredAboveMicros ?? 0, "authorizationRequiredAboveMicros"),
    emergencyStop: raw.emergencyStop === true,
    reinvestmentAllowed: raw.reinvestmentAllowed === true,
    status: raw.status === "suspended" ? "suspended" : "active",
    metadata: sanitizeMetadata(raw.metadata ?? {}),
    updatedAt: new Date(),
  };
  assertPayloadBounded(values, "financial policy", 16_000);
  const [existing] = await db.select().from(adaptFinancialPolicies).where(eq(adaptFinancialPolicies.scopeKey, values.scopeKey)).limit(1);
  if (existing) {
    if (existing.userId !== userId) fail(404, "financial_policy_not_found", "Project ADAPT financial policy not found");
    const [updated] = await db.update(adaptFinancialPolicies).set(values).where(eq(adaptFinancialPolicies.id, existing.id)).returning();
    return updated ?? existing;
  }
  const [created] = await db.insert(adaptFinancialPolicies).values({
    ...values,
    financialPolicyId: publicId("afp"),
  }).returning();
  if (!created) fail(500, "financial_policy_insert_failed", "Project ADAPT financial policy could not be recorded");
  return created;
}

export async function getAdaptFinancialPolicy(userId: number, businessId?: number | null): Promise<AdaptFinancialPolicy | null> {
  const scopeKey = scopeKeyFor(userId, businessId ?? null);
  const [row] = await db.select().from(adaptFinancialPolicies).where(and(eq(adaptFinancialPolicies.scopeKey, scopeKey), eq(adaptFinancialPolicies.userId, userId))).limit(1);
  return row ?? null;
}

export async function listAdaptFinancialPolicies(userId: number) {
  return db.select().from(adaptFinancialPolicies).where(eq(adaptFinancialPolicies.userId, userId)).orderBy(desc(adaptFinancialPolicies.updatedAt)).limit(100);
}

async function sumDebitEntriesTx(tx: { select: typeof db.select }, userId: number, businessId: number | null, since: Date | null): Promise<number> {
  const clauses = [
    eq(adaptFinancialEntries.userId, userId),
  ];
  if (businessId == null) clauses.push(sql`${adaptFinancialEntries.businessId} is null` as never);
  else clauses.push(eq(adaptFinancialEntries.businessId, businessId));
  const rows = await tx.select({
    amountMicros: adaptFinancialEntries.amountMicros,
    direction: adaptFinancialEntries.direction,
    entryType: adaptFinancialEntries.entryType,
    idempotencyKey: adaptFinancialEntries.idempotencyKey,
    evidence: adaptFinancialEntries.evidence,
    createdAt: adaptFinancialEntries.createdAt,
  }).from(adaptFinancialEntries).where(and(...clauses)).limit(10_000);
  const inWindow = (createdAt: Date) => since == null || createdAt >= since;
  const debitKeysInWindow = new Set<string>();
  let net = 0;
  for (const row of rows) {
    if (row.direction !== "debit" || !inWindow(row.createdAt)) continue;
    net += Math.trunc(Number(row.amountMicros) || 0);
    debitKeysInWindow.add(row.idempotencyKey);
  }
  for (const row of rows) {
    if (row.direction !== "credit" || row.entryType !== "authorization_reversal") continue;
    const reversalKey = objectOf(row.evidence)["reconciliationOfAuthorizationIdempotencyKey"];
    const matchedDebitIsInWindow = typeof reversalKey === "string" && debitKeysInWindow.has(reversalKey);
    if (since == null || matchedDebitIsInWindow) net -= Math.trunc(Number(row.amountMicros) || 0);
  }
  return Math.max(0, net);
}

async function getAdaptFinancialPolicyTx(tx: { select: typeof db.select }, userId: number, businessId?: number | null): Promise<AdaptFinancialPolicy | null> {
  const scopeKey = scopeKeyFor(userId, businessId ?? null);
  const [row] = await tx.select().from(adaptFinancialPolicies).where(and(eq(adaptFinancialPolicies.scopeKey, scopeKey), eq(adaptFinancialPolicies.userId, userId))).limit(1);
  return row ?? null;
}

export interface FinancialAuthorizationDecision {
  allowed: boolean;
  requiresHumanAuthorization: boolean;
  reason: string;
  policy: AdaptFinancialPolicy | null;
  projectedTotalMicros: number;
  dailySpentMicros: number;
  monthlySpentMicros: number;
}

async function evaluateAdaptFinancialAuthorizationTx(tx: { select: typeof db.select }, input: {
  userId: number;
  businessId?: number | null;
  estimatedCostMicros: number;
}): Promise<FinancialAuthorizationDecision> {
  const userId = input.userId;
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  const estimatedCostMicros = exactNonNegativeMicros(input.estimatedCostMicros, "estimatedCostMicros");
  const policy = await getAdaptFinancialPolicyTx(tx, userId, businessId);
  const now = Date.now();
  const dayStart = new Date(now - 24 * 60 * 60_000);
  const monthStart = new Date(now - 31 * 24 * 60 * 60_000);
  const dailySpentMicros = await sumDebitEntriesTx(tx, userId, businessId ?? null, dayStart);
  const monthlySpentMicros = await sumDebitEntriesTx(tx, userId, businessId ?? null, monthStart);
  const totalSpentMicros = await sumDebitEntriesTx(tx, userId, businessId ?? null, null);
  const projectedTotalMicros = totalSpentMicros + estimatedCostMicros;

  if (estimatedCostMicros === 0) {
    return { allowed: policy?.emergencyStop !== true && policy?.status !== "suspended", requiresHumanAuthorization: false, reason: "zero_estimated_cost", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  if (!policy) {
    return { allowed: false, requiresHumanAuthorization: true, reason: "no_financial_policy_for_nonzero_cost", policy: null, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  if (policy.emergencyStop || policy.status !== "active") {
    return { allowed: false, requiresHumanAuthorization: true, reason: "financial_policy_stopped_or_suspended", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  if (policy.maximumBudgetMicros > 0 && totalSpentMicros + estimatedCostMicros > policy.maximumBudgetMicros) {
    return { allowed: false, requiresHumanAuthorization: true, reason: "estimated_cost_exceeds_operation_budget", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  if (policy.dailySpendLimitMicros > 0 && dailySpentMicros + estimatedCostMicros > policy.dailySpendLimitMicros) {
    return { allowed: false, requiresHumanAuthorization: true, reason: "estimated_cost_exceeds_daily_spend_limit", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  if (policy.monthlySpendLimitMicros > 0 && monthlySpentMicros + estimatedCostMicros > policy.monthlySpendLimitMicros) {
    return { allowed: false, requiresHumanAuthorization: true, reason: "estimated_cost_exceeds_monthly_spend_limit", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  if (policy.authorizationRequiredAboveMicros > 0 && estimatedCostMicros > policy.authorizationRequiredAboveMicros) {
    return { allowed: false, requiresHumanAuthorization: true, reason: "estimated_cost_requires_human_authorization", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
  }
  return { allowed: true, requiresHumanAuthorization: false, reason: "within_financial_policy", policy, projectedTotalMicros, dailySpentMicros, monthlySpentMicros };
}

export async function evaluateAdaptFinancialAuthorization(input: {
  userId: number;
  businessId?: number | null;
  estimatedCostMicros: number;
}): Promise<FinancialAuthorizationDecision> {
  return evaluateAdaptFinancialAuthorizationTx(db, input);
}

export async function recordAdaptFinancialEntry(input: {
  userId: number;
  businessId?: number | null;
  policyDbId?: number | null;
  operationDbId?: number | null;
  entryType: string;
  direction: "debit" | "credit";
  amountMicros: number;
  authorizationReference?: string;
  externalReference?: string;
  idempotencyKey: string;
  evidence?: Metadata;
}): Promise<{ entry: AdaptFinancialEntry; duplicate: boolean }> {
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  await validateAdaptBusinessScope(input.userId, businessId);
  const operationDbId = await assertAdaptOperationReference(input.userId, input.operationDbId);
  const policyDbId = await assertAdaptFinancialPolicyReference(input.userId, input.policyDbId);
  const amountMicros = exactPositiveMicros(input.amountMicros, "amountMicros");
  const idempotencyKey = boundedText(input.idempotencyKey, "idempotencyKey", 160);
  if (idempotencyKey.length < 8) fail(400, "invalid_input", "idempotencyKey must be at least 8 characters");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_financial_entry'), hashtext(${`${input.userId}:${idempotencyKey}`}))`);
    const [existing] = await tx.select().from(adaptFinancialEntries).where(and(eq(adaptFinancialEntries.userId, input.userId), eq(adaptFinancialEntries.idempotencyKey, idempotencyKey))).limit(1);
    if (existing) {
      const sameFinancialEvidence = existing.direction === input.direction
        && existing.entryType === boundedText(input.entryType, "entryType", 80)
        && Math.trunc(Number(existing.amountMicros) || 0) === amountMicros
        && (existing.businessId ?? null) === businessId
        && (existing.operationDbId ?? null) === operationDbId;
      if (!sameFinancialEvidence) fail(409, "idempotency_conflict", "idempotencyKey was already used with different financial evidence");
      return { entry: existing, duplicate: true };
    }
    const [entry] = await tx.insert(adaptFinancialEntries).values({
      financialEntryId: publicId("afe"),
      policyDbId,
      userId: input.userId,
      businessId,
      operationDbId,
      entryType: boundedText(input.entryType, "entryType", 80),
      direction: input.direction,
      amountMicros,
      currency: "USD",
      authorizationReference: boundedText(input.authorizationReference ?? "", "authorizationReference", 200, false),
      externalReference: boundedText(input.externalReference ?? "", "externalReference", 200, false),
      idempotencyKey,
      evidence: sanitizeMetadata(input.evidence ?? {}),
    }).returning();
    if (!entry) fail(500, "financial_entry_insert_failed", "Project ADAPT financial entry could not be recorded");
    return { entry, duplicate: false };
  });
}

export async function recordAdaptAuthorizationReversal(input: {
  userId: number;
  businessId?: number | null;
  operationDbId?: number | null;
  amountMicros: number;
  authorizationIdempotencyKey: string;
  evidence?: Metadata;
}) {
  const authorizationIdempotencyKey = boundedText(input.authorizationIdempotencyKey, "authorizationIdempotencyKey", 160);
  const amountMicros = exactPositiveMicros(input.amountMicros, "amountMicros");
  const [authorization] = await db.select().from(adaptFinancialEntries)
    .where(and(eq(adaptFinancialEntries.userId, input.userId), eq(adaptFinancialEntries.idempotencyKey, authorizationIdempotencyKey)))
    .limit(1);
  if (!authorization
    || authorization.direction !== "debit"
    || !["estimated_cost", "authorized_budget"].includes(authorization.entryType)
    || Math.trunc(Number(authorization.amountMicros) || 0) !== amountMicros) {
    fail(409, "authorization_reversal_invalid", "Authorization reversal must exactly match an existing estimated or authorized debit entry");
  }
  if ((input.businessId ?? null) != null && (authorization.businessId ?? null) !== (input.businessId ?? null)
    || (input.operationDbId ?? null) != null && (authorization.operationDbId ?? null) !== (input.operationDbId ?? null)) {
    fail(409, "authorization_reversal_invalid", "Authorization reversal must preserve the exact business and operation scope of the original debit entry");
  }
  return recordAdaptFinancialEntry({
    userId: input.userId,
    businessId: authorization.businessId ?? null,
    operationDbId: authorization.operationDbId ?? null,
    entryType: "authorization_reversal",
    direction: "credit",
    amountMicros: input.amountMicros,
    idempotencyKey: `${authorizationIdempotencyKey}:reversal`,
    evidence: {
      reconciliationOfAuthorizationIdempotencyKey: authorizationIdempotencyKey,
      notRevenue: true,
      ...(input.evidence ?? {}),
    },
  });
}

export async function authorizeAdaptOperationSpend(input: {
  userId: number;
  businessId?: number | null;
  operationDbId?: number | null;
  estimatedCostMicros: number;
  authorizationReference?: string;
  idempotencyKey: string;
  evidence?: Metadata;
}): Promise<{ decision: FinancialAuthorizationDecision; entry: AdaptFinancialEntry | null; duplicate: boolean }> {
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  await validateAdaptBusinessScope(input.userId, businessId);
  const operationDbId = await assertAdaptOperationReference(input.userId, input.operationDbId);
  const estimatedCostMicros = exactNonNegativeMicros(input.estimatedCostMicros, "estimatedCostMicros");
  const idempotencyKey = boundedText(input.idempotencyKey, "idempotencyKey", 160);
  if (idempotencyKey.length < 8) fail(400, "invalid_input", "idempotencyKey must be at least 8 characters");

  return db.transaction(async (tx) => {
    // Serialize every authorization and ledger insertion for the exact customer/business
    // scope. Budget evaluation and insertion therefore cannot race with one another.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_financial_scope'), hashtext(${`${input.userId}:${businessId ?? "user"}`}))`);
    const [existing] = await tx.select().from(adaptFinancialEntries).where(and(eq(adaptFinancialEntries.userId, input.userId), eq(adaptFinancialEntries.idempotencyKey, idempotencyKey))).limit(1);
    const policy = await getAdaptFinancialPolicyTx(tx, input.userId, businessId);
    if (existing) {
      const sameAuthorization = existing.direction === "debit"
        && ["estimated_cost", "authorized_budget"].includes(existing.entryType)
        && Math.trunc(Number(existing.amountMicros) || 0) === estimatedCostMicros
        && (existing.businessId ?? null) === businessId
        && (existing.operationDbId ?? null) === operationDbId;
      if (!sameAuthorization) fail(409, "idempotency_conflict", "idempotencyKey was already used with different spend-authorization evidence");
      const now = Date.now();
      const dailySpentMicros = await sumDebitEntriesTx(tx, input.userId, businessId, new Date(now - 24 * 60 * 60_000));
      const monthlySpentMicros = await sumDebitEntriesTx(tx, input.userId, businessId, new Date(now - 31 * 24 * 60 * 60_000));
      const totalSpentMicros = await sumDebitEntriesTx(tx, input.userId, businessId, null);
      const stopped = policy?.emergencyStop === true || (policy != null && policy.status !== "active");
      return {
        decision: {
          allowed: !stopped,
          requiresHumanAuthorization: stopped,
          reason: stopped ? "financial_policy_stopped_or_suspended" : "duplicate_idempotent_authorization",
          policy,
          projectedTotalMicros: totalSpentMicros,
          dailySpentMicros,
          monthlySpentMicros,
        },
        entry: existing,
        duplicate: true,
      };
    }

    let decision = await evaluateAdaptFinancialAuthorizationTx(tx, { userId: input.userId, businessId, estimatedCostMicros });
    if (!decision.allowed && input.authorizationReference && decision.reason === "estimated_cost_requires_human_authorization") {
      // A human authorization reference can satisfy the policy's explicit approval
      // threshold only. Hard caps, daily/monthly limits, suspension, emergency stop,
      // and the no-policy fail-closed default were evaluated first and cannot be bypassed.
      decision = { ...decision, allowed: true, reason: "human_authorization_reference_accepted_within_policy" };
    }
    if (!decision.allowed || estimatedCostMicros === 0) return { decision, entry: null, duplicate: false };

    const [entry] = await tx.insert(adaptFinancialEntries).values({
      financialEntryId: publicId("afe"),
      policyDbId: decision.policy?.id ?? null,
      userId: input.userId,
      businessId,
      operationDbId,
      entryType: input.authorizationReference ? "authorized_budget" : "estimated_cost",
      direction: "debit",
      amountMicros: estimatedCostMicros,
      currency: "USD",
      authorizationReference: boundedText(input.authorizationReference ?? "", "authorizationReference", 200, false),
      externalReference: "",
      idempotencyKey,
      evidence: sanitizeMetadata({
        decision: {
          reason: decision.reason,
          projectedTotalMicros: decision.projectedTotalMicros,
          dailySpentMicros: decision.dailySpentMicros,
          monthlySpentMicros: decision.monthlySpentMicros,
        },
        ...(input.evidence ?? {}),
      }),
    }).returning();
    if (!entry) fail(500, "financial_entry_insert_failed", "Project ADAPT financial entry could not be recorded");
    return { decision, entry, duplicate: false };
  });
}

export async function authorizeAdaptOperationSpendWithHumanApproval(input: Parameters<typeof authorizeAdaptOperationSpend>[0]) {
  return authorizeAdaptOperationSpend(input);
}

export async function listAdaptFinancialEntries(userId: number, filters: { businessId?: number | null; operationDbId?: number | null; limit?: number } = {}) {
  const clauses = [eq(adaptFinancialEntries.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptFinancialEntries.businessId, filters.businessId));
  if (filters.operationDbId != null) clauses.push(eq(adaptFinancialEntries.operationDbId, filters.operationDbId));
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  return db.select().from(adaptFinancialEntries).where(and(...clauses)).orderBy(desc(adaptFinancialEntries.createdAt)).limit(limit);
}

export async function adaptFinancialSummary(userId: number, businessId?: number | null) {
  const entries = await listAdaptFinancialEntries(userId, { businessId: businessId ?? null, limit: 200 });
  const totals = {
    debitMicros: 0,
    creditMicros: 0,
    authorizedOrEstimatedDebitMicros: 0,
    externallyEvidencedDebitMicros: 0,
    externallyEvidencedCreditMicros: 0,
    authorizationReversalMicros: 0,
    netProfitMicros: 0,
    exactIntegerMicros: true,
  };
  for (const entry of entries) {
    const amount = Math.trunc(Number(entry.amountMicros) || 0);
    const externallyEvidenced = Boolean(entry.externalReference);
    if (entry.direction === "debit") {
      totals.debitMicros += amount;
      if (["estimated_cost", "authorized_budget"].includes(entry.entryType)) totals.authorizedOrEstimatedDebitMicros += amount;
      if (externallyEvidenced) totals.externallyEvidencedDebitMicros += amount;
    }
    if (entry.direction === "credit") {
      if (entry.entryType === "authorization_reversal") {
        totals.authorizationReversalMicros += amount;
      } else {
        totals.creditMicros += amount;
        if (externallyEvidenced) totals.externallyEvidencedCreditMicros += amount;
      }
    }
  }
  totals.debitMicros = Math.max(0, totals.debitMicros - totals.authorizationReversalMicros);
  totals.netProfitMicros = totals.externallyEvidencedCreditMicros - totals.externallyEvidencedDebitMicros;
  return {
    ...totals,
    entryCount: entries.length,
    externallyEvidencedEntryCount: entries.filter((entry) => Boolean(entry.externalReference)).length,
    netProfitUsesOnlyExternallyReferencedOutcomes: true,
    authorizationEntriesAreExposureEvidenceNotSettledCosts: true,
    profitabilityNotGuaranteed: true,
    entriesAreGovernanceEvidenceNotPaymentProviderSettlement: true,
  };
}
