/** Project ADAPT domain-flipping and e-commerce pilot lifecycle coverage. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../lib/openrouter", () => ({ complete: vi.fn() }));
vi.mock("../lib/research-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/research-engine")>();
  return { ...actual, runResearchEngine: vi.fn() };
});

import { adaptDomainAssets, adaptDomainEvaluations, adaptFinancialEntries, businessesTable, db, systemInstancesTable, usersTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { complete } from "../lib/openrouter";
import { runResearchEngine } from "../lib/research-engine";
import {
  adaptDomainPortfolioSummary,
  adaptFinancialSummary,
  adaptOperationRuntimeHandler,
  createAdaptOperation,
  enqueueAdaptOperation,
  authorizeAdaptDomainTransaction,
  evaluateAdaptDomainAsset,
  proposeAdaptDomainTransaction,
  recordAdaptDomainTransactionOutcome,
  runAdaptEcommercePilot,
  upsertAdaptFinancialPolicy,
} from "../lib/adapt";

let ownerId = 0;
let businessId = 0;
const completeMock = vi.mocked(complete);
const researchMock = vi.mocked(runResearchEngine);
const meta = (value: unknown) => value as Record<string, any>;

beforeAll(async () => {
  const stamp = Date.now();
  const [owner] = await db.insert(usersTable).values({ email: `adapt_pilot_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  ownerId = owner!.id;
  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "ADAPT pilot system" }).returning({ id: systemInstancesTable.id });
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "ADAPT pilot business", systemInstanceId: system!.id, businessType: "ecommerce" }).returning({ id: businessesTable.id });
  businessId = business!.id;
});

afterEach(() => {
  completeMock.mockReset();
  researchMock.mockReset();
});

afterAll(() => {
  // Immutable financial and learning entries deliberately restrict user deletion.
});

function mockResearchAndValuation() {
  researchMock.mockResolvedValue({
    sessionId: 991,
    summary: "Sandbox research found weak but observable niche demand and no verified sale evidence.",
    keyFindings: ["No guaranteed resale", "Trademark risk requires human review"],
    sources: [{ title: "fixture", url: "https://research.example.test" }],
    confidenceScore: 0.42,
  } as never);
  completeMock.mockResolvedValue({
    content: JSON.stringify({
      marketSummary: "Small niche demand only",
      trademarkRisk: "medium",
      historyRisk: "unknown",
      resaleDemand: "low",
      renewalRisk: "recurring cost",
      expenseMicros: 12_000_000,
      estimatedValueMicrosMin: 10_000_000,
      estimatedValueMicrosMax: 30_000_000,
      confidence: 0.41,
      limitations: ["no live marketplace data", "estimate is not a guarantee"],
    }),
    model: "test/model",
    promptTokens: 1,
    completionTokens: 1,
    totalTokens: 2,
    estimatedCost: null,
    requestId: "or-test",
    costSource: "estimated",
  } as never);
}

describe("Project ADAPT domain pilot", () => {
  it("evaluates a domain as a non-guaranteed sandbox estimate and never executes acquisition or sale", async () => {
    mockResearchAndValuation();
    const result = await evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptpilotexample.com",
      businessId,
      idempotencyKey: `adapt-domain-eval-test-${Date.now()}`,
    });
    expect(result.operation.status).toBe("completed");
    expect(result.evaluation.valuationIsEstimateNotGuarantee).toBe(true);
    expect(result.evaluation.estimatedValueMicrosMin).toBe(10_000_000);
    expect(result.evaluation.estimatedValueMicrosMax).toBe(30_000_000);
    expect(meta(result.evaluation.evidence).liveAcquisitionOrSaleNotExecuted).toBe(true);
    expect(meta(result.operation.result).liveTransactionsExecuted).toBe(false);
    expect(meta(result.operation.evidence).profitabilityNotGuaranteed).toBe(true);
    expect(researchMock).toHaveBeenCalledWith(expect.objectContaining({ researchType: "market", businessId }));
  });

  it("returns completed domain evaluation evidence for idempotent retries without repeating research", async () => {
    mockResearchAndValuation();
    const key = `adapt-domain-eval-retry-${Date.now()}`;
    const first = await evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptpilotretry.com",
      businessId,
      idempotencyKey: key,
    });
    expect(first.operation.status).toBe("completed");
    expect(meta(first.operation.input)).not.toHaveProperty("commissionBasisPoints");
    const second = await evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptpilotretry.com",
      businessId,
      idempotencyKey: key,
    });
    expect(second.operation.id).toBe(first.operation.id);
    expect(second.evaluation.id).toBe(first.evaluation.id);
    expect(researchMock).toHaveBeenCalledTimes(1);
    expect(completeMock).toHaveBeenCalledTimes(1);
    const evaluations = await db.select().from(adaptDomainEvaluations).where(eq(adaptDomainEvaluations.domainAssetDbId, first.asset.id));
    expect(evaluations).toHaveLength(1);

    const stamp = Date.now();
    await db.insert(adaptDomainEvaluations).values(Array.from({ length: 11 }, (_, index) => ({
      evaluationId: `ade_newer_unrelated_${stamp}_${index}`,
      domainAssetDbId: first.asset.id,
      userId: ownerId,
      evaluationType: "comparable_sales",
      evidence: { unrelatedNewerEvaluation: index },
      createdAt: new Date(Date.now() + index + 1),
    })));
    const afterNewerEvaluations = await evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptpilotretry.com",
      businessId,
      idempotencyKey: key,
    });
    expect(afterNewerEvaluations.operation.id).toBe(first.operation.id);
    expect(afterNewerEvaluations.evaluation.id).toBe(first.evaluation.id);
    expect(researchMock).toHaveBeenCalledTimes(1);
    expect(completeMock).toHaveBeenCalledTimes(1);
  });

  it("treats commission and cost inputs as part of domain evaluation idempotency", async () => {
    mockResearchAndValuation();
    const key = `adapt-domain-commission-${Date.now()}`;
    const first = await evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptcommissionexample.com",
      businessId,
      commissionBasisPoints: 500,
      idempotencyKey: key,
    });
    expect(first.operation.status).toBe("completed");
    expect(meta(first.evaluation.evidence).commissionBasisPoints).toBe(500);
    await expect(evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptcommissionexample.com",
      businessId,
      commissionBasisPoints: 800,
      idempotencyKey: key,
    })).rejects.toMatchObject({ code: "idempotency_conflict" });

    const differentCommission = await evaluateAdaptDomainAsset(ownerId, {
      domainName: "adaptcommissionexample.com",
      businessId,
      commissionBasisPoints: 800,
    });
    expect(differentCommission.operation.id).not.toBe(first.operation.id);
    expect(meta(differentCommission.evaluation.evidence).commissionBasisPoints).toBe(800);
    expect(researchMock).toHaveBeenCalledTimes(2);
    expect(completeMock).toHaveBeenCalledTimes(2);
  });

  it("preserves saved exact domain costs when a later evaluation omits them", async () => {
    mockResearchAndValuation();
    const domainName = "adaptcostpreservation.com";
    const first = await evaluateAdaptDomainAsset(ownerId, {
      domainName,
      businessId,
      registrationCostMicros: 12_000_000,
      renewalCostMicros: 1_500_000,
    });
    expect(first.evaluation.expenseMicros).toBe(12_000_000);

    const commissionUpdate = await evaluateAdaptDomainAsset(ownerId, {
      domainName,
      businessId,
      commissionBasisPoints: 700,
    });
    expect(commissionUpdate.operation.id).not.toBe(first.operation.id);
    expect(commissionUpdate.evaluation.expenseMicros).toBe(12_000_000);
    expect(meta(commissionUpdate.evaluation.evidence).renewalCostMicros).toBe(1_500_000);
    expect(meta(commissionUpdate.evaluation.evidence).exactRegistrationCostKnown).toBe(true);
    const [asset] = await db.select().from(adaptDomainAssets).where(eq(adaptDomainAssets.id, first.asset.id)).limit(1);
    expect(asset?.acquisitionCostMicros).toBe(12_000_000);
    expect(asset?.renewalCostMicros).toBe(1_500_000);
  });

  it("keeps domain assets and financial authorization scoped to the requesting business", async () => {
    mockResearchAndValuation();
    const stamp = Date.now();
    const [secondBusiness] = await db.insert(businessesTable).values({ ownerId, name: `ADAPT domain second business ${stamp}`, businessType: "ecommerce" }).returning({ id: businessesTable.id });
    const domainName = "adaptbusinessscope.com";
    const first = await evaluateAdaptDomainAsset(ownerId, {
      domainName,
      businessId,
      registrationCostMicros: 12_000_000,
    });
    const second = await evaluateAdaptDomainAsset(ownerId, {
      domainName,
      businessId: secondBusiness!.id,
      registrationCostMicros: 12_000_000,
    });
    expect(second.operation.id).not.toBe(first.operation.id);
    expect(second.asset.id).not.toBe(first.asset.id);
    expect(first.asset.businessId).toBe(businessId);
    expect(second.asset.businessId).toBe(secondBusiness!.id);
    expect(second.evaluation.expenseMicros).toBe(12_000_000);

    await upsertAdaptFinancialPolicy(ownerId, { businessId, dailySpendLimitMicros: 1, maximumBudgetMicros: 1, monthlySpendLimitMicros: 1 });
    await upsertAdaptFinancialPolicy(ownerId, { businessId: secondBusiness!.id, dailySpendLimitMicros: 30_000_000, maximumBudgetMicros: 30_000_000, monthlySpendLimitMicros: 30_000_000 });
    const { transaction } = await proposeAdaptDomainTransaction(ownerId, second.asset.id, {
      transactionType: "acquisition_expense",
      amountMicros: 100,
      providerRef: "sandbox-registrar",
      idempotencyKey: `adapt-business-scope-tx-${stamp}`,
    });
    const authorized = await authorizeAdaptDomainTransaction(ownerId, transaction.id, {
      authorizationReference: "owner-test-approval",
      idempotencyKey: `adapt-business-scope-auth-${stamp}`,
    });
    expect(authorized.transaction.status).toBe("authorized");
  });

  it("requires exact financial authorization and records only externally referenced transaction outcomes", async () => {
    const { transaction } = await proposeAdaptDomainTransaction(ownerId, "adaptpilotexample.com", {
      transactionType: "acquisition_expense",
      amountMicros: 12_000_000,
      providerRef: "sandbox-registrar",
      idempotencyKey: `adapt-domain-acquire-${Date.now()}`,
    });
    expect(transaction.status).toBe("proposed");
    expect(meta(transaction.evidence).liveFinancialTransactionNotExecuted).toBe(true);

    await expect(authorizeAdaptDomainTransaction(ownerId, transaction.id, {
      authorizationReference: "owner-test-authorization",
      idempotencyKey: `${transaction.idempotencyKey}:denied`,
    })).rejects.toMatchObject({ code: "financial_authorization_denied" });

    await upsertAdaptFinancialPolicy(ownerId, {
      businessId,
      maximumBudgetMicros: 20_000_000,
      dailySpendLimitMicros: 40_000_000,
      monthlySpendLimitMicros: 50_000_000,
      authorizationRequiredAboveMicros: 1,
    });
    const authorized = await authorizeAdaptDomainTransaction(ownerId, transaction.id, {
      authorizationReference: "owner-test-authorization",
      estimatedCostMicros: 12_000_000,
      idempotencyKey: `${transaction.idempotencyKey}:authorized`,
    });
    expect(authorized.transaction.status).toBe("authorized");
    expect(meta(authorized.transaction.evidence).authorizedButNotExecuted).toBe(true);

    const completed = await recordAdaptDomainTransactionOutcome(ownerId, transaction.id, {
      outcome: "completed",
      externalReference: "sandbox-registrar-receipt-001",
      actualAmountMicros: 12_000_000,
      evidence: { providerEvidenceType: "test_receipt" },
    });
    expect(completed.transaction.status).toBe("completed");
    const entries = await db.select().from(adaptFinancialEntries).where(and(eq(adaptFinancialEntries.userId, ownerId), eq(adaptFinancialEntries.externalReference, "sandbox-registrar-receipt-001")));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.direction).toBe("debit");
    expect(entries[0]!.amountMicros).toBe(12_000_000);

    const sale = await proposeAdaptDomainTransaction(ownerId, "adaptpilotexample.com", {
      transactionType: "sale_revenue",
      amountMicros: 18_000_000,
      providerRef: "sandbox-marketplace",
      idempotencyKey: `adapt-domain-sale-${Date.now()}`,
    });
    const saleAuthorized = await authorizeAdaptDomainTransaction(ownerId, sale.transaction.id, {
      authorizationReference: "owner-test-sale-authorization",
      idempotencyKey: `${sale.transaction.idempotencyKey}:authorized`,
    });
    expect(saleAuthorized.transaction.status).toBe("authorized");
    const saleCompleted = await recordAdaptDomainTransactionOutcome(ownerId, sale.transaction.id, {
      outcome: "completed",
      externalReference: "sandbox-marketplace-settlement-001",
      actualAmountMicros: 18_000_000,
    });
    expect(saleCompleted.transaction.status).toBe("completed");
    const saleEntries = await db.select().from(adaptFinancialEntries).where(and(eq(adaptFinancialEntries.userId, ownerId), eq(adaptFinancialEntries.externalReference, "sandbox-marketplace-settlement-001")));
    expect(saleEntries).toHaveLength(1);
    expect(saleEntries[0]!.direction).toBe("credit");

    const financial = await adaptFinancialSummary(ownerId, businessId);
    expect(financial.debitMicros).toBe(12_000_000);
    expect(financial.creditMicros).toBe(18_000_000);
    expect(financial.authorizationReversalMicros).toBe(12_000_000);
    expect(financial.netProfitMicros).toBe(6_000_000);
    const summary = await adaptDomainPortfolioSummary(ownerId, businessId);
    expect(summary.assetCount).toBeGreaterThanOrEqual(1);
    expect(summary.profitabilityNotGuaranteed).toBe(true);
    expect(summary.valuationEstimatesAreNotGuarantees).toBe(true);
  });


  it("recovers domain-pilot evaluation through the durable runtime processor", async () => {
    mockResearchAndValuation();
    const key = `adapt-domain-runtime-${Date.now()}`;
    const { operation } = await createAdaptOperation(ownerId, {
      operationType: "domain_pilot",
      objective: "Recover a sandbox domain evaluation",
      businessId,
      input: { domainName: "adaptedrecoverable.com", registrationCostMicros: 11_000_000 },
      idempotencyKey: key,
    });
    const enqueued = await enqueueAdaptOperation(ownerId, operation.id);
    expect(enqueued.jobId).toBeTruthy();
    const result = await adaptOperationRuntimeHandler({ userId: ownerId, operationDbId: operation.id });
    expect(result.status).toBe("completed");
    expect(researchMock).toHaveBeenCalled();
    expect(completeMock).toHaveBeenCalled();
  });

  it("rejects malformed domains before research or inference", async () => {
    await expect(evaluateAdaptDomainAsset(ownerId, { domainName: "not a domain", businessId })).rejects.toMatchObject({ code: "invalid_domain" });
    expect(researchMock).not.toHaveBeenCalled();
    expect(completeMock).not.toHaveBeenCalled();
  });
});

describe("Project ADAPT e-commerce pilot", () => {
  it("composes the existing unified business lifecycle only in sandbox mode", async () => {
    const result = await runAdaptEcommercePilot(ownerId, {
      businessId,
      objective: "Evaluate a sandbox e-commerce operating model",
      businessModel: "ecommerce",
      idempotencyKey: `adapt-ecommerce-test-${Date.now()}`,
    });
    expect(result.operation.status).toBe("completed");
    expect(meta(result.operation.result).sandboxOnly).toBe(true);
    expect(meta(result.operation.result).productionDeployment).toBe(false);
    expect(meta(result.operation.result).realMoneyActivation).toBe(false);
    expect(meta(result.operation.result).lifecycleRef).toBeTruthy();
    expect(meta(result.operation.evidence).composedExistingUnifiedBusinessLifecycle).toBe(true);
  });
});
