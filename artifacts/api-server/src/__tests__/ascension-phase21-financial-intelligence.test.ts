import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq } from "drizzle-orm";
import {
  businessesTable,
  db,
  economyLedgerEntries,
  pendingApprovalsTable,
  usersTable,
} from "@workspace/db";
import app from "../app";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import {
  financialIntelligenceBrainImplementation,
  type FinancialIntelligenceOutput,
} from "../lib/cognitive-foundation/business-brain-implementations";

let userId = 0;
let businessId = 0;

beforeEach(async () => {
  initializeCognitiveFoundation();
  const stamp = randomUUID();
  const [user] = await db.insert(usersTable).values({
    email: `phase21-${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  userId = user!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId: userId,
    name: `Phase 21 Financial Test ${stamp}`,
    businessType: "digital_products",
    revenueModel: "digital product sales",
    status: "active",
  }).returning({ id: businessesTable.id });
  businessId = business!.id;
});

afterEach(async () => {
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
  userId = 0;
  businessId = 0;
});

async function invokeFinancialBrain(input: Record<string, unknown>, financialActionsAllowed = false) {
  const implementation = financialIntelligenceBrainImplementation();
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      businessId,
      assignedBrainId: implementation.definition.name,
      taskClassification: "controlled-financial-ledger-analysis",
      objective: "Phase 21 deterministic controlled financial ledger analysis",
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros: 0,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  });
}

function outputAs<T>(value: unknown): T {
  return value as T;
}

function transaction(transactionId: string, type: string, amountCents: number, quantity = 1) {
  return {
    transactionId,
    type,
    amountCents,
    quantity,
    currency: "USD",
    occurredAt: "2026-01-15T12:00:00.000Z",
    externalReference: `ext-${transactionId}`,
  };
}

function controlledInput(analysisKey: string, transactions: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  return {
    operation: "analyze_controlled_ledger",
    userId,
    businessId,
    analysisKey,
    currency: "USD",
    periodDays: 30,
    transactions,
    customersAcquired: 5,
    cashOnHandCents: 20_000,
    scenarioAssumptions: {
      months: 3,
      startingMonthlyRevenueCents: 13_000,
      monthlyCostCents: 7_540,
      growthBps: { conservative: 0, base: 250, optimistic: 500 },
    },
    confirmControlledLedger: true,
    ...extra,
  };
}

function acceptanceTransactions(prefix: string) {
  return [
    transaction(`${prefix}-sale-1`, "sale", 10_000, 4),
    transaction(`${prefix}-sale-2`, "sale", 5_000, 2),
    transaction(`${prefix}-refund-1`, "refund", 2_000, 1),
    transaction(`${prefix}-ad-1`, "advertising_expense", 3_000),
    transaction(`${prefix}-fulfillment-1`, "fulfillment_cost", 2_500),
    transaction(`${prefix}-platform-1`, "platform_fee", 450),
    transaction(`${prefix}-payment-1`, "payment_fee", 390),
    transaction(`${prefix}-operating-1`, "operating_expense", 1_200),
  ];
}

describe("ASCENSION Phase 21 deterministic financial intelligence", () => {
  it("analyzes the synthetic business ledger with exact deterministic financial calculations", async () => {
    const key = `fi-acc-${randomUUID().slice(0, 8)}`;
    const result = await invokeFinancialBrain(controlledInput(key, acceptanceTransactions(key)));

    expect(result.status).toBe("completed");
    expect(result.validationResults[0]?.status).toBe("passed");
    const output = outputAs<FinancialIntelligenceOutput>(result.output);
    expect(output).toMatchObject({
      operation: "analyze_controlled_ledger",
      simulationOnly: true,
      liveMoneyActivated: false,
    });
    const analysis = output.analysis!;
    expect(analysis.authoritativeLedgerSource).toBe("economy_ledger_entries");
    expect(analysis.ingestion).toMatchObject({ transactionCount: 8, insertedEntryCount: 8, reusedEntryCount: 0 });
    expect(analysis.metrics).toMatchObject({
      grossRevenueCents: 15_000,
      refundCents: 2_000,
      netRevenueCents: 13_000,
      fulfillmentCostCents: 2_500,
      platformFeeCents: 450,
      paymentFeeCents: 390,
      platformAndPaymentFeesCents: 840,
      variableCostCents: 3_340,
      grossProfitCents: 10_500,
      contributionMarginCents: 9_660,
      contributionMarginBps: 7_431,
      contributionMarginPerUnitCents: 1_932,
      advertisingSpendCents: 3_000,
      operatingExpenseCents: 1_200,
      totalCostCents: 7_540,
      netProfitCents: 5_460,
      netProfitMarginBps: 4_200,
      unitsSold: 6,
      unitsRefunded: 1,
      netUnits: 5,
      customerAcquisitionCostCents: 600,
      breakEvenFixedCostCents: 4_200,
      breakEvenVolumeUnits: 3,
      returnOnAdSpendBps: 43_333,
      refundImpactCents: 2_000,
      refundRateBps: 1_333,
      cashOnHandCents: 20_000,
      periodNetCashFlowCents: 5_460,
      periodNetBurnCents: 0,
      cashRunwayDays: null,
      cashRunwayStatus: "positive_cash_flow",
    });
    expect(analysis.pricingAnalysis).toMatchObject({
      averageGrossSalePriceCents: 2_500,
      refundAdjustedRealizedPriceCents: 2_600,
      variableCostPerUnitCents: 668,
      contributionMarginPerUnitCents: 1_932,
      requiredAdditionalNetRevenuePerUnitCents: 0,
      pricingStatus: "positive_contribution",
    });
    expect(analysis.budgetAnalysis).toMatchObject({
      totalCostCents: 7_540,
      variableCostShareBps: 4_430,
      advertisingCostShareBps: 3_979,
      operatingCostShareBps: 1_592,
      largestCostCategory: "fulfillment_and_fees",
      costReductionRequiredForBreakEvenCents: 0,
      breakEvenStatus: "profitable",
    });
    expect(analysis.scenarioAnalysis.guarantee).toBe(false);
    expect(analysis.scenarioAnalysis.scenarios.base.months).toEqual([
      { month: 1, revenueCents: 13_000, expenseCents: 7_540, netCashFlowCents: 5_460, cumulativeNetCashFlowCents: 5_460 },
      { month: 2, revenueCents: 13_325, expenseCents: 7_540, netCashFlowCents: 5_785, cumulativeNetCashFlowCents: 11_245 },
      { month: 3, revenueCents: 13_658, expenseCents: 7_540, netCashFlowCents: 6_118, cumulativeNetCashFlowCents: 17_363 },
    ]);
    expect(analysis.scenarioAnalysis.scenarios.base.endingCashCents).toBe(37_363);
    expect(analysis.recommendations.some((row) => row.code === "bounded_reinvestment_review" && row.approvalRequired)).toBe(true);

    const ledgerRows = await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId));
    expect(ledgerRows.filter((row) => (row.metadata as Record<string, unknown>).financialIntelligenceTransaction === true)).toHaveLength(8);
  });

  it("replays an unchanged controlled analysis idempotently without duplicate ledger entries", async () => {
    const key = `fi-rep-${randomUUID().slice(0, 8)}`;
    const input = controlledInput(key, acceptanceTransactions(key));
    const first = await invokeFinancialBrain(input);
    const second = await invokeFinancialBrain(input);

    expect(first.status).toBe("completed");
    expect(second.status).toBe("completed");
    const firstOutput = outputAs<FinancialIntelligenceOutput>(first.output).analysis!;
    const secondOutput = outputAs<FinancialIntelligenceOutput>(second.output).analysis!;
    expect(firstOutput.ingestion.insertedEntryCount).toBe(8);
    expect(secondOutput.ingestion).toMatchObject({ insertedEntryCount: 0, reusedEntryCount: 8 });
    expect(secondOutput.metrics).toMatchObject({
      grossRevenueCents: 15_000,
      netRevenueCents: 13_000,
      totalCostCents: 7_540,
      netProfitCents: 5_460,
    });
    const ledgerRows = await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId));
    expect(ledgerRows.filter((row) => (row.metadata as Record<string, unknown>).financialIntelligenceTransaction === true)).toHaveLength(8);
  });

  it("rejects duplicate and mixed-currency financial transactions before ingestion", async () => {
    const duplicateKey = `fi-dup-${randomUUID().slice(0, 8)}`;
    const duplicateTx = transaction(`${duplicateKey}-sale-1`, "sale", 1_000);
    const duplicate = await invokeFinancialBrain(controlledInput(duplicateKey, [duplicateTx, { ...duplicateTx, amountCents: 1_001 }]));
    expect(duplicate.status).toBe("failed");
    expect(duplicate.error?.message).toContain("Duplicate transaction identifier");

    const mixedKey = `fi-mix-${randomUUID().slice(0, 8)}`;
    const mixed = await invokeFinancialBrain(controlledInput(mixedKey, [
      transaction(`${mixedKey}-sale-1`, "sale", 1_000),
      { ...transaction(`${mixedKey}-sale-2`, "sale", 2_000), currency: "EUR" },
    ]));
    expect(mixed.status).toBe("failed");
    expect(mixed.error?.message).toContain("currency does not match");

    const ledgerRows = await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId));
    expect(ledgerRows.filter((row) => (row.metadata as Record<string, unknown>).financialIntelligenceTransaction === true)).toHaveLength(0);
  });

  it("rejects reuse of an authoritative transaction identifier across conflicting analyses", async () => {
    const firstKey = `fi-one-${randomUUID().slice(0, 8)}`;
    const secondKey = `fi-two-${randomUUID().slice(0, 8)}`;
    const sharedId = `shared-${randomUUID().slice(0, 8)}`;
    const first = await invokeFinancialBrain(controlledInput(firstKey, [transaction(sharedId, "sale", 1_000)]));
    expect(first.status).toBe("completed");
    const second = await invokeFinancialBrain(controlledInput(secondKey, [transaction(sharedId, "sale", 1_001)]));

    expect(second.status).toBe("failed");
    expect(second.error?.message).toContain("already exists in the authorized financial ledger");
    const ledgerRows = await db.select().from(economyLedgerEntries).where(and(
      eq(economyLedgerEntries.businessId, businessId),
      eq(economyLedgerEntries.category, "receipt"),
    ));
    expect(ledgerRows.filter((row) => (row.metadata as Record<string, unknown>).transactionId === sharedId)).toHaveLength(1);
  });

  it("creates governed approval evidence for external financial actions without executing them", async () => {
    const key = `fi-appr-${randomUUID().slice(0, 8)}`;
    const result = await invokeFinancialBrain(controlledInput(key, acceptanceTransactions(key), {
      requestedExternalAction: {
        actionType: "change_ad_budget",
        description: "Evaluate whether to increase the controlled advertising budget after positive unit economics.",
        amountCents: 1_000,
      },
    }));

    expect(result.status).toBe("completed");
    const analysis = outputAs<FinancialIntelligenceOutput>(result.output).analysis!;
    expect(analysis.approval).toMatchObject({
      required: true,
      status: "pending",
      externalActionType: "change_ad_budget",
      execution: "not_executed",
    });
    expect(analysis.externalActionsExecuted).toBe(false);
    expect(analysis.liveMoneyActivated).toBe(false);
    expect(analysis.approval.approvalId).toEqual(expect.any(Number));
    const approvals = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, userId));
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ status: "pending", category: "ashAction", riskLevel: "high" });
    expect((approvals[0]!.payload as Record<string, unknown>).externalActionExecuted).toBe(false);

    const replay = await invokeFinancialBrain(controlledInput(key, acceptanceTransactions(key), {
      requestedExternalAction: {
        actionType: "change_ad_budget",
        description: "Evaluate whether to increase the controlled advertising budget after positive unit economics.",
        amountCents: 1_000,
      },
    }));
    expect(replay.status).toBe("completed");
    expect(outputAs<FinancialIntelligenceOutput>(replay.output).analysis!.approval.status).toBe("pending");
    expect(await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, userId))).toHaveLength(1);
  });

  it("distinguishes accounting profit from cash flow for accrued expenses and liability payments", async () => {
    const key = `fi-cash-${randomUUID().slice(0, 8)}`;
    const result = await invokeFinancialBrain(controlledInput(key, [
      transaction(`${key}-sale-1`, "sale", 10_000, 1),
      transaction(`${key}-accrued-1`, "accrued_expense", 9_000),
      transaction(`${key}-liability-payment-1`, "liability_payment", 15_000),
    ], { cashOnHandCents: 12_000 }));

    expect(result.status).toBe("completed");
    const analysis = outputAs<FinancialIntelligenceOutput>(result.output).analysis!;
    expect(analysis.metrics).toMatchObject({
      netRevenueCents: 10_000,
      operatingExpenseCents: 9_000,
      cashOperatingExpenseCents: 0,
      accruedExpenseCents: 9_000,
      liabilityPaymentCents: 15_000,
      cashCostCents: 15_000,
      totalCostCents: 9_000,
      netProfitCents: 1_000,
      periodNetCashFlowCents: -5_000,
      accountingCashFlowDifferenceCents: -6_000,
      periodNetBurnCents: 5_000,
      cashRunwayDays: 72,
      cashRunwayStatus: "limited_runway",
    });
    const rows = await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId));
    const accrued = rows.find((row) => (row.metadata as Record<string, unknown>).transactionType === "accrued_expense");
    const payment = rows.find((row) => (row.metadata as Record<string, unknown>).transactionType === "liability_payment");
    expect(accrued).toMatchObject({ category: "liability", cashImpactCents: 0, liabilityImpactCents: 9_000 });
    expect(payment).toMatchObject({ category: "liability_payment", cashImpactCents: -15_000, liabilityImpactCents: -15_000 });
  });

  it("scopes transaction and approval idempotency by business", async () => {
    const key = `fi-scope-${randomUUID().slice(0, 8)}`;
    const action = {
      actionType: "change_ad_budget",
      description: "Review a bounded advertising budget change before any external action.",
      amountCents: 500,
    };
    const first = await invokeFinancialBrain(controlledInput(key, acceptanceTransactions(key), { requestedExternalAction: action }));
    expect(first.status).toBe("completed");
    const firstBusinessId = businessId;

    const stamp = randomUUID();
    const [secondBusiness] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: `Phase 21 Financial Isolation ${stamp}`,
      businessType: "digital_products",
      revenueModel: "digital product sales",
      status: "active",
    }).returning({ id: businessesTable.id });
    businessId = secondBusiness!.id;

    const second = await invokeFinancialBrain(controlledInput(key, acceptanceTransactions(key), { requestedExternalAction: action }));
    expect(second.status).toBe("completed");
    const rows = await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, businessId));
    expect(rows.length).toBeGreaterThan(0);
    const approvals = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, userId));
    expect(approvals).toHaveLength(2);
    expect(new Set(approvals.map((approval) => approval.id)).size).toBe(2);
    expect(new Set(approvals.map((approval) => approval.businessId))).toEqual(new Set([firstBusinessId, businessId]));
  });

  it("exposes the deterministic analysis through the authenticated backend contract", async () => {
    const key = `fi-api-${randomUUID().slice(0, 8)}`;
    const { operation: _operation, userId: _userId, ...body } = controlledInput(key, acceptanceTransactions(key));
    const token = jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
    const response = await request(app)
      .post("/api/economy/financial-intelligence/controlled-analysis")
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    expect(response.status).toBe(201);
    expect(response.body.metrics).toMatchObject({
      grossRevenueCents: 15_000,
      netRevenueCents: 13_000,
      breakEvenVolumeUnits: 3,
      returnOnAdSpendBps: 43_333,
    });
    expect(response.body.externalActionsExecuted).toBe(false);
    expect(response.body.scenarioAnalysis.guarantee).toBe(false);

    const invalid = await request(app)
      .post("/api/economy/financial-intelligence/controlled-analysis")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...body, analysisKey: `bad-${randomUUID().slice(0, 8)}`, transactions: [{ transactionId: "bad-transaction" }] });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("invalid_financial_analysis_input");
  });
});
