import { promises as dns } from "node:dns";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import {
  adaptDomainAssets,
  adaptDomainEvaluations,
  adaptDomainTransactions,
  db,
  type AdaptDomainAsset,
  type AdaptDomainTransaction,
  type AdaptOperation,
} from "@workspace/db";
import { complete } from "../openrouter";
import { runResearchEngine } from "../research-engine";
import { createBusinessLifecycle, runBusinessLifecycle } from "../business-lifecycle";
import {
  arrayOf,
  assertAdaptOperationReference,
  boundedText,
  exactNonNegativeMicros,
  exactPositiveMicros,
  fail,
  objectOf,
  optionalPositiveInteger,
  parseJsonObjectFromModel,
  publicId,
  recordAdaptLearningEvent,
  sanitizeMetadata,
  sha256Text,
  validateAdaptBusinessScope,
  type Metadata,
} from "./shared";
import { authorizeAdaptOperationSpendWithHumanApproval, adaptFinancialSummary, recordAdaptAuthorizationReversal } from "./finance";
import {
  completeAdaptOperation,
  createAdaptOperation,
  failAdaptOperation,
  updateAdaptOperation,
  upsertAdaptOperationStep,
} from "./operations";

async function observableDomainSignals(domainName: string) {
  const timeout = new Promise<{ status: string; addresses: string[] }>((resolve) => {
    setTimeout(() => resolve({ status: "lookup_timeout", addresses: [] }), 2_000);
  });
  const lookup = dns.resolve(domainName).then(
    (addresses) => ({ status: "resolves", addresses: addresses.slice(0, 5) }),
    (error) => ({ status: (error as NodeJS.ErrnoException).code === "ENOTFOUND" || (error as NodeJS.ErrnoException).code === "ENODATA" ? "not_resolving" : "lookup_error", addresses: [] }),
  );
  const result = await Promise.race([lookup, timeout]);
  return {
    dnsResolutionStatus: result.status,
    observedAddresses: result.addresses,
    dnsObservationIsNotAvailabilityProof: true,
    registrarAvailabilityNotVerified: true,
    expirationDataNotVerified: true,
  };
}

function validateDomainName(value: string): string {
  const domain = value.trim().toLowerCase().replace(/\.$/, "");
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    fail(400, "invalid_domain", "domainName must be a valid fully qualified domain name");
  }
  return domain;
}

function whereAsset(userId: number, ref: string | number) {
  const numeric = typeof ref === "number" ? ref : /^\d+$/.test(String(ref)) ? Number(ref) : null;
  return numeric
    ? and(eq(adaptDomainAssets.id, numeric), eq(adaptDomainAssets.userId, userId))
    : and(
      or(eq(adaptDomainAssets.domainAssetId, String(ref)), eq(adaptDomainAssets.domainName, String(ref).trim().toLowerCase())),
      eq(adaptDomainAssets.userId, userId),
    );
}

export async function upsertAdaptDomainAsset(userId: number, input: {
  domainName: string;
  businessId?: number | null;
  registrarProviderRef?: string;
  marketplaceProviderRef?: string;
  portfolioMetadata?: Metadata;
}) {
  const domainName = validateDomainName(input.domainName);
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_domain_asset'), hashtext(${`${userId}:${businessId ?? "account"}:${domainName}`}))`);
    const [existing] = await tx.select().from(adaptDomainAssets).where(and(
      eq(adaptDomainAssets.userId, userId),
      eq(adaptDomainAssets.domainName, domainName),
      businessId == null ? isNull(adaptDomainAssets.businessId) : eq(adaptDomainAssets.businessId, businessId),
    )).limit(1);
    if (existing) return { asset: existing, duplicate: true };
    const [asset] = await tx.insert(adaptDomainAssets).values({
      domainAssetId: publicId("ada"),
      userId,
      businessId,
      domainName,
      status: "researching",
      registrarProviderRef: boundedText(input.registrarProviderRef ?? "", "registrarProviderRef", 200, false),
      marketplaceProviderRef: boundedText(input.marketplaceProviderRef ?? "", "marketplaceProviderRef", 200, false),
      portfolioMetadata: sanitizeMetadata(input.portfolioMetadata ?? {}),
    }).returning();
    if (!asset) fail(500, "domain_asset_insert_failed", "Domain asset could not be recorded");
    return { asset, duplicate: false };
  });
}

export async function listAdaptDomainAssets(userId: number, filters: { businessId?: number | null; status?: string; limit?: number } = {}) {
  const clauses = [eq(adaptDomainAssets.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptDomainAssets.businessId, filters.businessId));
  if (filters.status) clauses.push(eq(adaptDomainAssets.status, filters.status));
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  return db.select().from(adaptDomainAssets).where(and(...clauses)).orderBy(desc(adaptDomainAssets.updatedAt)).limit(limit);
}

export async function getAdaptDomainAsset(userId: number, ref: string | number): Promise<AdaptDomainAsset | null> {
  const [asset] = await db.select().from(adaptDomainAssets).where(whereAsset(userId, ref)).limit(1);
  return asset ?? null;
}

export async function requireAdaptDomainAsset(userId: number, ref: string | number): Promise<AdaptDomainAsset> {
  const asset = await getAdaptDomainAsset(userId, ref);
  if (!asset) fail(404, "domain_asset_not_found", "Domain asset not found");
  return asset;
}

function exactOptionalMicros(value: unknown): number | null {
  if (value == null || value === "") return null;
  return exactNonNegativeMicros(value, "micros");
}

function optionalCommissionBasisPoints(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10_000) fail(400, "invalid_input", "commissionBasisPoints must be an integer from 0 through 10000");
  return parsed;
}

export async function evaluateAdaptDomainAsset(userId: number, input: {
  domainName: string;
  businessId?: number | null;
  objective?: string;
  registrationCostMicros?: number;
  renewalCostMicros?: number;
  commissionBasisPoints?: number;
  idempotencyKey?: string;
}, existingOperation?: AdaptOperation) {
  const domainName = validateDomainName(input.domainName);
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  const objective = boundedText(input.objective ?? `Evaluate ${domainName} for a sandboxed domain-flipping pilot`, "objective", 2000);
  const registrationCostInput = input.registrationCostMicros == null ? null : exactNonNegativeMicros(input.registrationCostMicros, "registrationCostMicros");
  const renewalCostInput = input.renewalCostMicros == null ? null : exactNonNegativeMicros(input.renewalCostMicros, "renewalCostMicros");
  const commissionBasisPoints = optionalCommissionBasisPoints(input.commissionBasisPoints);
  const evaluationInput = {
    domainName,
    registrationCostMicros: registrationCostInput,
    renewalCostMicros: renewalCostInput,
    ...(commissionBasisPoints == null ? {} : { commissionBasisPoints }),
  };
  const operation = existingOperation ?? (await createAdaptOperation(userId, {
    operationType: "domain_pilot",
    objective,
    businessId,
    input: evaluationInput,
    idempotencyKey: input.idempotencyKey ?? `adapt-domain-eval:${businessId ?? "account"}:${sha256Text(JSON.stringify(evaluationInput)).slice(0, 48)}`,
  })).operation;
  const { asset } = await upsertAdaptDomainAsset(userId, { domainName, businessId });
  if (operation.status === "completed") {
    const completedEvaluationId = objectOf(operation.result)["evaluationId"];
    if (typeof completedEvaluationId !== "string" || !completedEvaluationId) {
      fail(409, "domain_evaluation_evidence_missing", "Completed domain operation has no evaluation evidence reference; explicit owner review is required before retrying");
    }
    const [evaluation] = await db.select().from(adaptDomainEvaluations)
      .where(and(
        eq(adaptDomainEvaluations.domainAssetDbId, asset.id),
        eq(adaptDomainEvaluations.userId, userId),
        eq(adaptDomainEvaluations.evaluationId, completedEvaluationId),
      ))
      .limit(1);
    if (!evaluation) fail(409, "domain_evaluation_evidence_missing", "Completed domain operation has no exact evaluation evidence; explicit owner review is required before retrying");
    return { operation, asset, evaluation };
  }
  let op = await updateAdaptOperation(operation, { status: "running", currentStage: "domain_market_research", markStarted: true });
  try {
    const research = await runResearchEngine({
      userId,
      projectId: null,
      researchType: "market",
      objective: `Research observable domain-market demand, comparable-sales evidence types, resale demand, trademark risk and history risk for the domain ${domainName}. Do not claim a guaranteed sale or fabricate a valuation.`,
      businessId,
    });
    await upsertAdaptOperationStep(op, {
      stepKey: "domain_market_research",
      stepIndex: 1,
      status: "completed",
      output: { confidenceScore: research.confidenceScore, keyFindings: research.keyFindings.slice(0, 10), sourceCount: research.sources.length },
      markCompleted: true,
    });

    const observableSignals = await observableDomainSignals(domainName);
    await upsertAdaptOperationStep(op, {
      stepKey: "domain_observable_signals",
      stepIndex: 2,
      status: "completed",
      output: observableSignals,
      evidence: { dnsEvidenceIsObservableNotRegistrarProof: true },
      markCompleted: true,
    });

    op = await updateAdaptOperation(op, { currentStage: "domain_valuation_synthesis" });
    const completion = await complete({
      userId,
      businessId: businessId ?? undefined,
      capability: "financial_analysis",
      temperature: 0,
      maxTokens: 1400,
      prompt: [
        "You are evaluating a domain for a sandboxed domain-flipping pilot.",
        "Return ONLY JSON with keys: marketSummary, trademarkRisk, historyRisk, resaleDemand, renewalRisk, expenseMicros, estimatedValueMicrosMin, estimatedValueMicrosMax, confidence, limitations.",
        "Use exact integer USD micros (1 USD = 1000000 micros) or null. Never guarantee resale or profitability. If evidence is insufficient, use null values and confidence below 0.5.",
        `Domain: ${domainName}`,
        `Research summary: ${research.summary.slice(0, 5000)}`,
        `Key findings: ${research.keyFindings.slice(0, 15).join("\n")}`,
      ].join("\n"),
    });
    const extraction = parseJsonObjectFromModel(completion.content);
    const estimatedMin = exactOptionalMicros(extraction["estimatedValueMicrosMin"]);
    const estimatedMax = exactOptionalMicros(extraction["estimatedValueMicrosMax"]);
    if (estimatedMin != null && estimatedMax != null && estimatedMax < estimatedMin) {
      fail(502, "valuation_invalid", "Domain valuation model returned inconsistent min/max estimates");
    }
    const registrationCost = registrationCostInput ?? asset.acquisitionCostMicros ?? 0;
    const renewalCost = renewalCostInput ?? asset.renewalCostMicros ?? 0;
    const registrationCostKnown = registrationCostInput != null || asset.acquisitionCostMicros != null;
    const confidenceBasisPoints = Math.max(0, Math.min(10_000, Math.round(Number(extraction["confidence"] ?? 0) <= 1 ? Number(extraction["confidence"] ?? 0) * 10_000 : Number(extraction["confidence"] ?? 0) * 100)));

    const [evaluation] = await db.insert(adaptDomainEvaluations).values({
      evaluationId: publicId("ade"),
      domainAssetDbId: asset.id,
      userId,
      evaluationType: "market_research_valuation",
      scoreBasisPoints: confidenceBasisPoints,
      estimatedValueMicrosMin: estimatedMin,
      estimatedValueMicrosMax: estimatedMax,
      expenseMicros: registrationCost,
      confidenceBasisPoints,
      valuationIsEstimateNotGuarantee: true,
      evidence: sanitizeMetadata({
        domainName,
        marketSummary: extraction["marketSummary"] ?? "",
        trademarkRisk: extraction["trademarkRisk"] ?? "unknown",
        historyRisk: extraction["historyRisk"] ?? "unknown",
        resaleDemand: extraction["resaleDemand"] ?? "unknown",
        renewalRisk: extraction["renewalRisk"] ?? "unknown",
        renewalCostMicros: renewalCost,
        modelSuggestedExpenseMicrosNotUsedAsExactCost: exactOptionalMicros(extraction["expenseMicros"]),
        exactRegistrationCostKnown: registrationCostKnown,
        exactRegistrarPricingRequiresProviderEvidence: !registrationCostKnown,
        observableSignals,
        commissionBasisPoints,
        limitations: arrayOf(extraction["limitations"]),
        researchSessionId: research.sessionId,
        keyFindings: research.keyFindings.slice(0, 15),
        valuationIsEstimateNotGuarantee: true,
        liveAcquisitionOrSaleNotExecuted: true,
      }),
    }).returning();
    if (!evaluation) fail(500, "evaluation_insert_failed", "Domain evaluation could not be recorded");

    await db.update(adaptDomainAssets).set({
      status: "evaluation_pending",
      acquisitionCostMicros: registrationCostInput ?? asset.acquisitionCostMicros ?? null,
      renewalCostMicros: renewalCostInput ?? asset.renewalCostMicros ?? null,
      updatedAt: new Date(),
    }).where(eq(adaptDomainAssets.id, asset.id));
    await upsertAdaptOperationStep(op, {
      stepKey: "domain_valuation_synthesis",
      stepIndex: 3,
      status: "completed",
      output: {
        evaluationId: evaluation.evaluationId,
        estimatedValueMicrosMin: estimatedMin,
        estimatedValueMicrosMax: estimatedMax,
        registrationCostMicros: registrationCost,
        confidenceBasisPoints,
        valuationIsEstimateNotGuarantee: true,
      },
      markCompleted: true,
    });
    op = await completeAdaptOperation(op, {
      domainAssetId: asset.domainAssetId,
      evaluationId: evaluation.evaluationId,
      acquisitionAuthorizationRequired: true,
      saleAuthorizationRequired: true,
      liveTransactionsExecuted: false,
    }, { sandboxPilotOnly: true, profitabilityNotGuaranteed: true });
    return { operation: op, asset, evaluation };
  } catch (error) {
    await failAdaptOperation(op, error);
    throw error;
  }
}

export async function listAdaptDomainEvaluations(userId: number, assetRef: string | number) {
  const asset = await requireAdaptDomainAsset(userId, assetRef);
  return db.select().from(adaptDomainEvaluations).where(and(eq(adaptDomainEvaluations.domainAssetDbId, asset.id), eq(adaptDomainEvaluations.userId, userId))).orderBy(desc(adaptDomainEvaluations.createdAt)).limit(100);
}

function validateDomainTransactionType(value: string): string {
  const allowed = ["registration_expense", "renewal_expense", "acquisition_expense", "listing", "offer", "counteroffer", "sale_revenue", "commission_expense", "transfer", "adjustment"];
  if (!allowed.includes(value)) fail(400, "invalid_transaction_type", `transactionType must be one of ${allowed.join(", ")}`);
  return value;
}

export async function proposeAdaptDomainTransaction(userId: number, assetRef: string | number, input: {
  transactionType: string;
  amountMicros?: number | null;
  providerRef?: string;
  externalReference?: string;
  operationDbId?: number | null;
  idempotencyKey?: string;
  evidence?: Metadata;
}) {
  const asset = await requireAdaptDomainAsset(userId, assetRef);
  const operationDbId = await assertAdaptOperationReference(userId, input.operationDbId);
  const transactionType = validateDomainTransactionType(input.transactionType);
  const amountMicros = input.amountMicros == null ? null : exactPositiveMicros(input.amountMicros, "amountMicros");
  const direction = transactionType === "sale_revenue" ? "credit" : transactionType === "listing" || transactionType === "offer" || transactionType === "counteroffer" || transactionType === "transfer" ? "none" : "debit";
  const idempotencyKey = boundedText(input.idempotencyKey ?? `adapt-domain-tx:${asset.domainAssetId}:${transactionType}:${amountMicros ?? "na"}`, "idempotencyKey", 160);
  const [existing] = await db.select().from(adaptDomainTransactions).where(and(eq(adaptDomainTransactions.userId, userId), eq(adaptDomainTransactions.idempotencyKey, idempotencyKey))).limit(1);
  if (existing) return { transaction: existing, duplicate: true };
  const [transaction] = await db.insert(adaptDomainTransactions).values({
    domainTransactionId: publicId("adt"),
    domainAssetDbId: asset.id,
    userId,
    operationDbId: operationDbId ?? asset.operationDbId,
    transactionType,
    status: "proposed",
    direction,
    amountMicros,
    providerRef: boundedText(input.providerRef ?? asset.registrarProviderRef ?? asset.marketplaceProviderRef, "providerRef", 200, false),
    externalReference: boundedText(input.externalReference ?? "", "externalReference", 200, false),
    idempotencyKey,
    evidence: sanitizeMetadata({
      ...(input.evidence ?? {}),
      proposalOnly: true,
      liveFinancialTransactionNotExecuted: true,
    }),
  }).returning();
  if (!transaction) fail(500, "domain_transaction_insert_failed", "Domain transaction could not be recorded");
  return { transaction, duplicate: false };
}

export async function authorizeAdaptDomainTransaction(userId: number, transactionRef: string | number, input: {
  authorizationReference: string;
  estimatedCostMicros?: number;
  idempotencyKey?: string;
}) {
  const numeric = typeof transactionRef === "number" ? transactionRef : /^\d+$/.test(String(transactionRef)) ? Number(transactionRef) : null;
  const where = numeric
    ? and(eq(adaptDomainTransactions.id, numeric), eq(adaptDomainTransactions.userId, userId))
    : and(eq(adaptDomainTransactions.domainTransactionId, String(transactionRef)), eq(adaptDomainTransactions.userId, userId));
  const [transaction] = await db.select().from(adaptDomainTransactions).where(where).limit(1);
  if (!transaction) fail(404, "domain_transaction_not_found", "Domain transaction not found");
  if (!["proposed", "authorization_required"].includes(transaction.status)) fail(409, "transaction_not_authorizable", `Domain transaction is ${transaction.status}`);
  const authorizationReference = boundedText(input.authorizationReference, "authorizationReference", 200);
  const [asset] = await db.select().from(adaptDomainAssets).where(eq(adaptDomainAssets.id, transaction.domainAssetDbId)).limit(1);
  const cost = exactNonNegativeMicros(input.estimatedCostMicros ?? (transaction.direction === "debit" ? transaction.amountMicros ?? 0 : 0), "estimatedCostMicros");
  const authorizationIdempotencyKey = input.idempotencyKey ?? `${transaction.idempotencyKey}:authorization`;
  if (transaction.direction === "debit" || input.estimatedCostMicros != null) {
    const decision = await authorizeAdaptOperationSpendWithHumanApproval({
      userId,
      businessId: asset?.businessId ?? null,
      operationDbId: transaction.operationDbId,
      estimatedCostMicros: Math.max(1, cost),
      authorizationReference,
      idempotencyKey: authorizationIdempotencyKey,
      evidence: { domainTransactionId: transaction.domainTransactionId, transactionType: transaction.transactionType },
    });
    if (!decision.decision.allowed) {
      await db.update(adaptDomainTransactions).set({ status: "authorization_required", authorizationReference, error: decision.decision.reason, updatedAt: new Date() }).where(eq(adaptDomainTransactions.id, transaction.id));
      fail(403, "financial_authorization_denied", decision.decision.reason);
    }
  }
  const [updated] = await db.update(adaptDomainTransactions).set({
    status: "authorized",
    authorizationReference,
    error: null,
    evidence: sanitizeMetadata({ ...objectOf(transaction.evidence), authorizedButNotExecuted: true, liveFinancialTransactionNotExecuted: true, financialAuthorizationIdempotencyKey: authorizationIdempotencyKey, financialAuthorizationEstimatedCostMicros: cost }),
    updatedAt: new Date(),
  }).where(eq(adaptDomainTransactions.id, transaction.id)).returning();
  await recordAdaptLearningEvent({
    userId,
    operationDbId: transaction.operationDbId,
    eventType: "authorization_required",
    summary: "Domain transaction received explicit authorization but was not executed",
    details: { domainTransactionId: transaction.domainTransactionId, transactionType: transaction.transactionType },
  });
  return { transaction: updated ?? transaction };
}

export async function recordAdaptDomainTransactionOutcome(userId: number, transactionRef: string | number, input: {
  outcome: "completed" | "failed" | "cancelled";
  externalReference: string;
  actualAmountMicros?: number;
  evidence?: Metadata;
}) {
  const numeric = typeof transactionRef === "number" ? transactionRef : /^\d+$/.test(String(transactionRef)) ? Number(transactionRef) : null;
  const where = numeric
    ? and(eq(adaptDomainTransactions.id, numeric), eq(adaptDomainTransactions.userId, userId))
    : and(eq(adaptDomainTransactions.domainTransactionId, String(transactionRef)), eq(adaptDomainTransactions.userId, userId));
  const [transaction] = await db.select().from(adaptDomainTransactions).where(where).limit(1);
  if (!transaction) fail(404, "domain_transaction_not_found", "Domain transaction not found");
  if (transaction.status !== "authorized") fail(409, "transaction_not_authorized", "Only explicitly authorized transactions can have externally referenced outcomes recorded");
  const externalReference = boundedText(input.externalReference, "externalReference", 200);
  const actualAmountMicros = input.actualAmountMicros == null ? transaction.amountMicros : exactPositiveMicros(input.actualAmountMicros, "actualAmountMicros");
  const [updated] = await db.update(adaptDomainTransactions).set({
    status: input.outcome,
    externalReference,
    amountMicros: actualAmountMicros,
    error: input.outcome === "failed" ? "Externally reported transaction failure" : null,
    completedAt: input.outcome === "completed" ? new Date() : null,
    evidence: sanitizeMetadata({ ...objectOf(transaction.evidence), ...(input.evidence ?? {}), externallyReferencedOutcomeRecordedNotExecutedByAdapt: true }),
    updatedAt: new Date(),
  }).where(eq(adaptDomainTransactions.id, transaction.id)).returning();
  const [asset] = await db.select().from(adaptDomainAssets).where(eq(adaptDomainAssets.id, transaction.domainAssetDbId)).limit(1);
  if (input.outcome === "completed" && actualAmountMicros && ["debit", "credit"].includes(transaction.direction)) {
    const { recordAdaptFinancialEntry } = await import("./finance");
    await recordAdaptFinancialEntry({
      userId,
      businessId: asset?.businessId ?? null,
      operationDbId: transaction.operationDbId,
      entryType: transaction.transactionType,
      direction: transaction.direction === "credit" ? "credit" : "debit",
      amountMicros: actualAmountMicros,
      authorizationReference: transaction.authorizationReference,
      externalReference,
      idempotencyKey: `${transaction.idempotencyKey}:verified-outcome`,
      evidence: { domainTransactionId: transaction.domainTransactionId, externallyReferencedOutcomeNotProviderVerified: true },
    });
  }
  const evidence = objectOf(transaction.evidence);
  const authorizationKey = typeof evidence["financialAuthorizationIdempotencyKey"] === "string" ? evidence["financialAuthorizationIdempotencyKey"] as string : "";
  const authorizedCost = Math.trunc(Number(evidence["financialAuthorizationEstimatedCostMicros"] ?? 0) || 0);
  if (transaction.direction === "debit" && authorizationKey && authorizedCost > 0) {
    await recordAdaptAuthorizationReversal({
      userId,
      businessId: asset?.businessId ?? null,
      operationDbId: transaction.operationDbId,
      amountMicros: authorizedCost,
      authorizationIdempotencyKey: authorizationKey,
      evidence: { domainTransactionId: transaction.domainTransactionId, outcome: input.outcome },
    });
  }
  return { transaction: updated ?? transaction };
}

export async function adaptDomainPortfolioSummary(userId: number, businessId?: number | null) {
  const assets = await listAdaptDomainAssets(userId, { businessId: businessId ?? null, limit: 200 });
  const financial = await adaptFinancialSummary(userId, businessId ?? null);
  const byStatus: Record<string, number> = {};
  for (const asset of assets) byStatus[asset.status] = (byStatus[asset.status] ?? 0) + 1;
  return {
    assetCount: assets.length,
    byStatus,
    financial,
    profitabilityNotGuaranteed: true,
    valuationEstimatesAreNotGuarantees: true,
    liveTransactionsRequireExternalProviderEvidenceAndAuthorization: true,
  };
}

export async function runAdaptEcommercePilot(userId: number, input: {
  businessId: number;
  objective: string;
  businessModel?: string;
  idempotencyKey?: string;
}, existingOperation?: AdaptOperation) {
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  if (!businessId) fail(400, "business_required", "businessId is required");
  const objective = boundedText(input.objective, "objective", 2000);
  const operation = existingOperation ?? (await createAdaptOperation(userId, {
    operationType: "ecommerce_pilot",
    objective,
    businessId,
    input: { businessModel: input.businessModel ?? "ecommerce" },
    idempotencyKey: input.idempotencyKey ?? `adapt-ecommerce-pilot:${businessId}:${objective.slice(0, 60)}`,
  })).operation;
  let op = await updateAdaptOperation(operation, { status: "running", currentStage: "business_lifecycle", markStarted: true });
  try {
    const created = await createBusinessLifecycle(userId, {
      businessId,
      objective,
      businessModel: input.businessModel ?? "ecommerce",
      sandbox: true,
      idempotencyKey: `${operation.operationId}:lifecycle`,
    });
    if ("error" in created) fail(created.status ?? 500, "lifecycle_create_failed", created.error);
    const lifecycleRef = String(created.lifecycle?.lifecycleId ?? "");
    if (!lifecycleRef) fail(500, "lifecycle_reference_missing", "Business lifecycle reference missing");
    const ran = await runBusinessLifecycle(userId, lifecycleRef, { sandbox: true, adaptOperationId: operation.operationId });
    if (ran && typeof ran === "object" && "error" in ran) fail(Number((ran as { status?: number }).status ?? 500), "lifecycle_run_failed", String((ran as { error?: unknown }).error ?? "Business lifecycle failed"));
    await upsertAdaptOperationStep(op, {
      stepKey: "business_lifecycle",
      stepIndex: 1,
      status: "completed",
      output: sanitizeMetadata({ lifecycleRef, lifecycleResult: ran }),
      markCompleted: true,
    });
    op = await completeAdaptOperation(op, {
      lifecycleRef,
      sandboxOnly: true,
      productionDeployment: false,
      realMoneyActivation: false,
      profitabilityNotGuaranteed: true,
    }, { composedExistingUnifiedBusinessLifecycle: true });
    return { operation: op, lifecycle: ran };
  } catch (error) {
    await failAdaptOperation(op, error);
    throw error;
  }
}
