import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  economyEvents,
  economyLedgerEntries,
  pendingApprovalsTable,
  pool,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";
import { createPendingApproval } from "../approvals";

export const FINANCIAL_INTELLIGENCE_CONTRACT_VERSION = "ascension.financial-intelligence.v1";

const MAX_CENTS = 2_000_000_000;
const centsSchema = z.number().int().nonnegative().max(MAX_CENTS);
const positiveCentsSchema = z.number().int().positive().max(MAX_CENTS);
const currencySchema = z.string().trim().regex(/^[A-Za-z]{3}$/, "currency must be a three-letter ISO-style code").transform((value) => value.toUpperCase());
const identifierSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9:_\-.]{2,119}$/, "identifier must be 3-120 safe identifier characters");

export const financialTransactionSchema = z.object({
  transactionId: identifierSchema,
  type: z.enum(["sale", "refund", "advertising_expense", "fulfillment_cost", "platform_fee", "payment_fee", "operating_expense", "accrued_expense", "liability_payment"]),
  amountCents: positiveCentsSchema,
  quantity: z.number().int().positive().max(1_000_000).default(1),
  currency: currencySchema.optional(),
  occurredAt: z.string().datetime().optional(),
  externalReference: z.string().trim().min(1).max(160).optional(),
}).strict();
export type FinancialTransactionInput = z.infer<typeof financialTransactionSchema>;

const growthBpsSchema = z.object({
  conservative: z.number().int().min(-10_000).max(5_000).default(0),
  base: z.number().int().min(-10_000).max(5_000).default(250),
  optimistic: z.number().int().min(-10_000).max(5_000).default(500),
}).strict().default({ conservative: 0, base: 250, optimistic: 500 });

export const controlledFinancialAnalysisRequestSchema = z.object({
  businessId: z.number().int().positive(),
  analysisKey: identifierSchema.max(80),
  currency: currencySchema,
  periodDays: z.number().int().min(1).max(366).default(30),
  transactions: z.array(financialTransactionSchema).min(1).max(200),
  customersAcquired: z.number().int().nonnegative().max(1_000_000).optional(),
  cashOnHandCents: centsSchema.optional(),
  scenarioAssumptions: z.object({
    months: z.number().int().min(1).max(24).default(6),
    startingMonthlyRevenueCents: centsSchema.optional(),
    monthlyCostCents: centsSchema.optional(),
    growthBps: growthBpsSchema,
  }).strict().optional(),
  requestedExternalAction: z.object({
    actionType: z.enum(["change_ad_budget", "change_price", "external_transfer", "provider_payout"]),
    description: z.string().trim().min(10).max(1_000),
    amountCents: positiveCentsSchema.optional(),
  }).strict().optional(),
  confirmControlledLedger: z.literal(true),
}).strict();
export type ControlledFinancialAnalysisRequest = z.infer<typeof controlledFinancialAnalysisRequestSchema>;

const nullableCentsSchema = z.number().int().nullable();
const nullableBpsSchema = z.number().int().nullable();

const anomalySchema = z.object({
  code: z.string().min(1),
  severity: z.enum(["info", "warning", "critical"]),
  summary: z.string().min(1),
  evidence: z.array(z.string().min(1)),
}).strict();

const recommendationSchema = z.object({
  code: z.string().min(1),
  priority: z.enum(["high", "medium", "low"]),
  summary: z.string().min(1),
  evidence: z.array(z.string().min(1)),
  approvalRequired: z.boolean(),
  externalActionType: z.string().min(1).nullable(),
}).strict();

const scenarioMonthSchema = z.object({
  month: z.number().int().positive(),
  revenueCents: z.number().int().nonnegative(),
  expenseCents: z.number().int().nonnegative(),
  netCashFlowCents: z.number().int(),
  cumulativeNetCashFlowCents: z.number().int(),
}).strict();

const scenarioSchema = z.object({
  growthBps: z.number().int(),
  months: z.array(scenarioMonthSchema),
  endingCumulativeNetCashFlowCents: z.number().int(),
  endingCashCents: z.number().int().nullable(),
}).strict();

export const controlledFinancialAnalysisResultSchema = z.object({
  contractVersion: z.literal(FINANCIAL_INTELLIGENCE_CONTRACT_VERSION),
  analysisKey: z.string().min(1),
  businessId: z.number().int().positive(),
  currency: z.string().length(3),
  simulationOnly: z.literal(true),
  controlledLedger: z.literal(true),
  liveMoneyActivated: z.literal(false),
  externalActionsExecuted: z.literal(false),
  authoritativeLedgerSource: z.literal("economy_ledger_entries"),
  ingestion: z.object({
    transactionCount: z.number().int().positive(),
    insertedEntryCount: z.number().int().nonnegative(),
    reusedEntryCount: z.number().int().nonnegative(),
    ledgerEntryIds: z.array(z.string().min(1)),
    transactionIds: z.array(z.string().min(1)),
  }).strict(),
  metrics: z.object({
    grossRevenueCents: z.number().int().nonnegative(),
    refundCents: z.number().int().nonnegative(),
    netRevenueCents: z.number().int(),
    fulfillmentCostCents: z.number().int().nonnegative(),
    platformFeeCents: z.number().int().nonnegative(),
    paymentFeeCents: z.number().int().nonnegative(),
    platformAndPaymentFeesCents: z.number().int().nonnegative(),
    variableCostCents: z.number().int().nonnegative(),
    grossProfitCents: z.number().int(),
    contributionMarginCents: z.number().int(),
    contributionMarginBps: nullableBpsSchema,
    contributionMarginPerUnitCents: nullableCentsSchema,
    advertisingSpendCents: z.number().int().nonnegative(),
    operatingExpenseCents: z.number().int().nonnegative(),
    cashOperatingExpenseCents: z.number().int().nonnegative(),
    accruedExpenseCents: z.number().int().nonnegative(),
    liabilityPaymentCents: z.number().int().nonnegative(),
    cashCostCents: z.number().int().nonnegative(),
    totalCostCents: z.number().int().nonnegative(),
    netProfitCents: z.number().int(),
    netProfitMarginBps: nullableBpsSchema,
    unitsSold: z.number().int().nonnegative(),
    unitsRefunded: z.number().int().nonnegative(),
    netUnits: z.number().int(),
    customerAcquisitionCostCents: nullableCentsSchema,
    breakEvenFixedCostCents: z.number().int().nonnegative(),
    breakEvenVolumeUnits: z.number().int().nonnegative().nullable(),
    returnOnAdSpendBps: nullableBpsSchema,
    refundImpactCents: z.number().int().nonnegative(),
    refundRateBps: nullableBpsSchema,
    cashOnHandCents: z.number().int().nonnegative().nullable(),
    periodNetCashFlowCents: z.number().int(),
    accountingCashFlowDifferenceCents: z.number().int(),
    periodNetBurnCents: z.number().int().nonnegative(),
    cashRunwayDays: z.number().int().nonnegative().nullable(),
    cashRunwayStatus: z.enum(["positive_cash_flow", "break_even", "limited_runway", "cash_on_hand_not_supplied"]),
  }).strict(),
  pricingAnalysis: z.object({
    averageGrossSalePriceCents: nullableCentsSchema,
    refundAdjustedRealizedPriceCents: nullableCentsSchema,
    variableCostPerUnitCents: nullableCentsSchema,
    contributionMarginPerUnitCents: nullableCentsSchema,
    requiredAdditionalNetRevenuePerUnitCents: z.number().int().nonnegative().nullable(),
    pricingStatus: z.enum(["positive_contribution", "nonpositive_contribution", "units_unavailable"]),
  }).strict(),
  budgetAnalysis: z.object({
    totalCostCents: z.number().int().nonnegative(),
    variableCostShareBps: nullableBpsSchema,
    advertisingCostShareBps: nullableBpsSchema,
    operatingCostShareBps: nullableBpsSchema,
    largestCostCategory: z.enum(["fulfillment_and_fees", "advertising", "operating", "none"]),
    costReductionRequiredForBreakEvenCents: z.number().int().nonnegative(),
    breakEvenStatus: z.enum(["profitable", "break_even", "loss"]),
  }).strict(),
  anomalies: z.array(anomalySchema),
  scenarioAnalysis: z.object({
    classification: z.literal("deterministic_projection_from_controlled_ledger_assumptions"),
    startingMonthlyRevenueCents: z.number().int().nonnegative(),
    monthlyCashCostCents: z.number().int().nonnegative(),
    costBasis: z.literal("cash_cost"),
    months: z.number().int().positive(),
    scenarios: z.object({
      conservative: scenarioSchema,
      base: scenarioSchema,
      optimistic: scenarioSchema,
    }).strict(),
    guarantee: z.literal(false),
  }).strict(),
  recommendations: z.array(recommendationSchema),
  approval: z.object({
    required: z.boolean(),
    status: z.enum(["not_requested", "pending", "approved", "rejected"]),
    approvalId: z.number().int().nullable(),
    externalActionType: z.string().min(1).nullable(),
    execution: z.literal("not_executed"),
  }).strict(),
  dataQuality: z.object({
    currenciesValidated: z.literal(true),
    transactionIdentifiersValidated: z.literal(true),
    duplicateTransactionsRejected: z.literal(true),
    authoritativeLedgerReplayed: z.literal(true),
    missingDataCodes: z.array(z.string().min(1)),
    inconsistentDataCodes: z.array(z.string().min(1)),
  }).strict(),
  calculationAssumptions: z.object({
    grossProfitFormula: z.literal("net_revenue_minus_fulfillment_cost"),
    contributionMarginFormula: z.literal("net_revenue_minus_fulfillment_platform_payment_costs"),
    breakEvenFormula: z.literal("ceiling_fixed_period_costs_divided_by_exact_unit_contribution"),
    roasFormula: z.literal("net_revenue_divided_by_advertising_spend"),
    scenarioCostBasis: z.literal("cash_cost"),
    ratiosRoundedToBasisPointsHalfUp: z.literal(true),
  }).strict(),
}).strict();
export type ControlledFinancialAnalysisResult = z.infer<typeof controlledFinancialAnalysisResultSchema>;

export class FinancialIntelligenceError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "FinancialIntelligenceError";
    this.status = status;
    this.code = code;
  }
}

function fail(status: number, code: string, message: string): never {
  throw new FinancialIntelligenceError(status, code, message);
}

function stableNormalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalized);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, stableNormalized(item)]));
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function signedRoundedRatioBps(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  const n = BigInt(numerator) * 10_000n;
  const d = BigInt(denominator);
  const sign = n < 0n ? -1n : 1n;
  const absolute = n < 0n ? -n : n;
  return Number(sign * ((absolute + d / 2n) / d));
}

function roundedUnitCents(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  const sign = n < 0n ? -1n : 1n;
  const absolute = n < 0n ? -n : n;
  return Number(sign * ((absolute + d / 2n) / d));
}

function ceilDivPositive(numerator: bigint, denominator: bigint): number {
  if (numerator <= 0n || denominator <= 0n) return 0;
  return Number((numerator + denominator - 1n) / denominator);
}

function applyGrowthBps(amountCents: number, growthBps: number): number {
  const amount = BigInt(Math.max(0, amountCents));
  const multiplier = BigInt(10_000 + growthBps);
  const product = amount * multiplier;
  const rounded = (product + 5_000n) / 10_000n;
  if (rounded > BigInt(MAX_CENTS * 100)) fail(409, "scenario_overflow", "Scenario projection exceeds supported exact-cent range");
  return Number(rounded);
}

function transactionFingerprint(transaction: FinancialTransactionInput, businessId: number, currency: string): string {
  return fingerprint({
    businessId,
    transactionId: transaction.transactionId,
    type: transaction.type,
    amountCents: transaction.amountCents,
    quantity: transaction.quantity,
    currency,
    occurredAt: transaction.occurredAt ?? null,
    externalReference: transaction.externalReference ?? null,
  });
}

function ledgerMapping(type: FinancialTransactionInput["type"], amountCents: number): { category: string; cashImpactCents: number; liabilityImpactCents: number } {
  switch (type) {
    case "sale": return { category: "receipt", cashImpactCents: amountCents, liabilityImpactCents: 0 };
    case "refund": return { category: "refund", cashImpactCents: -amountCents, liabilityImpactCents: 0 };
    case "advertising_expense": return { category: "acquisition_spend", cashImpactCents: -amountCents, liabilityImpactCents: 0 };
    case "platform_fee":
    case "payment_fee": return { category: "fee", cashImpactCents: -amountCents, liabilityImpactCents: 0 };
    case "fulfillment_cost":
    case "operating_expense": return { category: "expense", cashImpactCents: -amountCents, liabilityImpactCents: 0 };
    case "accrued_expense": return { category: "liability", cashImpactCents: 0, liabilityImpactCents: amountCents };
    case "liability_payment": return { category: "liability_payment", cashImpactCents: -amountCents, liabilityImpactCents: -amountCents };
  }
}

async function ensureFinancialActionApproval(input: {
  userId: number;
  businessId: number;
  analysisKey: string;
  currency: string;
  action: NonNullable<ControlledFinancialAnalysisRequest["requestedExternalAction"]>;
}) {
  const actionFingerprint = fingerprint({
    actionType: input.action.actionType,
    description: input.action.description,
    amountCents: input.action.amountCents ?? null,
    currency: input.currency,
  }).slice(0, 20);
  const key = `financial-intelligence-action:${input.businessId}:${input.analysisKey}:${input.action.actionType}:${actionFingerprint}`;
  const lockKey = `financial-intelligence-approval:${input.businessId}:${input.analysisKey}`;
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext($1))", [lockKey]);
    const existing = (await db.select().from(pendingApprovalsTable).where(and(
      eq(pendingApprovalsTable.userId, input.userId),
      sql`${pendingApprovalsTable.payload}->>'financialIntelligenceActionKey' = ${key}`,
    )).limit(1))[0] ?? null;
    if (existing) return { approval: existing, duplicate: true };
    const approval = await createPendingApproval({
      businessId: input.businessId,
      userId: input.userId,
      category: "ashAction",
      riskLevel: "high",
      title: `Approve financial action: ${input.action.actionType}`,
      description: `${input.action.description} No external financial action has been executed; this is an approval request only.`,
      payload: {
        action: "financial_intelligence_external_action",
        financialIntelligenceActionKey: key,
        analysisKey: input.analysisKey,
        businessId: input.businessId,
        actionType: input.action.actionType,
        amountCents: input.action.amountCents ?? null,
        currency: input.currency,
        externalActionExecuted: false,
        simulationOnly: true,
      },
    });
    return { approval, duplicate: false };
  } finally {
    await client.query("select pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => undefined);
    client.release();
  }
}

export async function analyzeControlledFinancialLedger(userId: number, rawInput: unknown): Promise<ControlledFinancialAnalysisResult> {
  const parsedInput = controlledFinancialAnalysisRequestSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    fail(400, "invalid_financial_analysis_input", "Controlled financial analysis input failed schema validation");
  }
  const input = parsedInput.data;
  if (!(await userOwnsBusiness(userId, input.businessId))) {
    fail(404, "business_not_found", "Business not found or not owned by caller");
  }
  const transactionIds = new Set<string>();
  for (const transaction of input.transactions) {
    if (transactionIds.has(transaction.transactionId)) {
      fail(409, "duplicate_financial_transaction", `Duplicate transaction identifier ${transaction.transactionId} in the submitted ledger`);
    }
    transactionIds.add(transaction.transactionId);
    if (transaction.currency != null && transaction.currency !== input.currency) {
      fail(422, "mixed_currency_transaction", `Transaction ${transaction.transactionId} currency does not match the authorized analysis currency`);
    }
  }

  const normalizedTransactions = input.transactions.map((transaction) => ({
    ...transaction,
    currency: input.currency,
  }));
  const ingested = await db.transaction(async (tx) => {
    const lockKey = `financial-intelligence-ingest:${input.businessId}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
    const existingRows = await tx.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, input.businessId));
    const financialRows = existingRows.filter((row) => objectValue(row.metadata).financialIntelligenceTransaction === true);
    const byTransactionId = new Map<string, typeof financialRows[number]>();
    for (const row of financialRows) {
      const transactionId = objectValue(row.metadata).transactionId;
      if (typeof transactionId === "string") byTransactionId.set(transactionId, row);
    }
    const rows: Array<typeof financialRows[number]> = [];
    let insertedEntryCount = 0;
    let reusedEntryCount = 0;
    for (const transaction of normalizedTransactions) {
      const expectedFingerprint = transactionFingerprint(transaction, input.businessId, input.currency);
      const existing = byTransactionId.get(transaction.transactionId) ?? null;
      if (existing) {
        const metadata = objectValue(existing.metadata);
        const sameAnalysis = metadata.analysisKey === input.analysisKey;
        const sameTransaction = metadata.transactionFingerprint === expectedFingerprint;
        if (!sameAnalysis || !sameTransaction) {
          fail(409, "duplicate_financial_transaction", `Transaction identifier ${transaction.transactionId} already exists in the authorized financial ledger`);
        }
        rows.push(existing);
        reusedEntryCount += 1;
        continue;
      }
      const mapping = ledgerMapping(transaction.type, transaction.amountCents);
      const metadata = {
        financialIntelligenceTransaction: true,
        analysisKey: input.analysisKey,
        transactionId: transaction.transactionId,
        transactionType: transaction.type,
        quantity: transaction.quantity,
        transactionFingerprint: expectedFingerprint,
        controlledImport: true,
        exactCentAccounting: true,
        externalReference: transaction.externalReference ?? null,
      };
      const inserted = await tx.insert(economyLedgerEntries).values({
        entryId: `fient-${randomUUID()}`,
        userId,
        businessId: input.businessId,
        walletDbId: null,
        category: mapping.category,
        amountCents: transaction.amountCents,
        cashImpactCents: mapping.cashImpactCents,
        liabilityImpactCents: mapping.liabilityImpactCents,
        currency: input.currency,
        attribution: {
          financialIntelligenceAnalysisKey: input.analysisKey,
          transactionId: transaction.transactionId,
          transactionType: transaction.type,
        },
        occurredAt: transaction.occurredAt ? new Date(transaction.occurredAt) : new Date(),
        idempotencyKey: `fi:${input.businessId}:${input.analysisKey}:${transaction.transactionId}`,
        metadata,
      }).onConflictDoNothing().returning();
      if (!inserted[0]) fail(409, "financial_transaction_insert_conflict", `Transaction ${transaction.transactionId} conflicted during controlled ingestion`);
      rows.push(inserted[0]);
      insertedEntryCount += 1;
    }
    await tx.insert(economyEvents).values({
      userId,
      businessId: input.businessId,
      walletDbId: null,
      entityType: "financial_intelligence_analysis",
      entityDbId: null,
      eventType: "financial_intelligence_controlled_ledger_ingested",
      payload: {
        analysisKey: input.analysisKey,
        transactionCount: normalizedTransactions.length,
        insertedEntryCount,
        reusedEntryCount,
        exactCentAccounting: true,
      },
    });
    return { rows, insertedEntryCount, reusedEntryCount };
  });

  let grossRevenueCents = 0;
  let refundCents = 0;
  let fulfillmentCostCents = 0;
  let platformFeeCents = 0;
  let paymentFeeCents = 0;
  let advertisingSpendCents = 0;
  let operatingExpenseCents = 0;
  let cashOperatingExpenseCents = 0;
  let accruedExpenseCents = 0;
  let liabilityPaymentCents = 0;
  let unitsSold = 0;
  let unitsRefunded = 0;
  for (const row of ingested.rows) {
    const metadata = objectValue(row.metadata);
    const type = String(metadata.transactionType ?? "");
    const quantity = typeof metadata.quantity === "number" && Number.isInteger(metadata.quantity) ? metadata.quantity : 1;
    if (type === "sale") { grossRevenueCents += row.amountCents; unitsSold += quantity; }
    if (type === "refund") { refundCents += row.amountCents; unitsRefunded += quantity; }
    if (type === "fulfillment_cost") fulfillmentCostCents += row.amountCents;
    if (type === "platform_fee") platformFeeCents += row.amountCents;
    if (type === "payment_fee") paymentFeeCents += row.amountCents;
    if (type === "advertising_expense") advertisingSpendCents += row.amountCents;
    if (type === "operating_expense") { operatingExpenseCents += row.amountCents; cashOperatingExpenseCents += row.amountCents; }
    if (type === "accrued_expense") { operatingExpenseCents += row.amountCents; accruedExpenseCents += row.amountCents; }
    if (type === "liability_payment") liabilityPaymentCents += row.amountCents;
  }

  const netRevenueCents = grossRevenueCents - refundCents;
  const platformAndPaymentFeesCents = platformFeeCents + paymentFeeCents;
  const variableCostCents = fulfillmentCostCents + platformAndPaymentFeesCents;
  const grossProfitCents = netRevenueCents - fulfillmentCostCents;
  const contributionMarginCents = netRevenueCents - variableCostCents;
  const netUnits = unitsSold - unitsRefunded;
  const cashCostCents = variableCostCents + advertisingSpendCents + cashOperatingExpenseCents + liabilityPaymentCents;
  const totalCostCents = variableCostCents + advertisingSpendCents + operatingExpenseCents;
  const netProfitCents = netRevenueCents - totalCostCents;
  const periodNetCashFlowCents = netRevenueCents - cashCostCents;
  const accountingCashFlowDifferenceCents = periodNetCashFlowCents - netProfitCents;
  const breakEvenFixedCostCents = advertisingSpendCents + operatingExpenseCents;
  const breakEvenVolumeUnits = contributionMarginCents > 0 && netUnits > 0
    ? ceilDivPositive(BigInt(breakEvenFixedCostCents) * BigInt(netUnits), BigInt(contributionMarginCents))
    : null;
  const periodNetBurnCents = Math.max(0, -periodNetCashFlowCents);
  const cashRunwayDays = input.cashOnHandCents == null || periodNetBurnCents <= 0
    ? null
    : Number((BigInt(input.cashOnHandCents) * BigInt(input.periodDays)) / BigInt(periodNetBurnCents));
  const cashRunwayStatus = input.cashOnHandCents == null
    ? "cash_on_hand_not_supplied"
    : periodNetCashFlowCents > 0 ? "positive_cash_flow" : periodNetCashFlowCents === 0 ? "break_even" : "limited_runway";

  const missingDataCodes: string[] = [];
  const inconsistentDataCodes: string[] = [];
  const anomalies: Array<z.infer<typeof anomalySchema>> = [];
  const addAnomaly = (code: string, severity: "info" | "warning" | "critical", summary: string, evidence: string[]) => {
    anomalies.push({ code, severity, summary, evidence });
  };
  if (grossRevenueCents === 0) {
    missingDataCodes.push("sale_transactions_missing");
    addAnomaly("sale_transactions_missing", "warning", "No sale transactions were present in the controlled ledger.", ["grossRevenueCents=0"]);
  }
  if (advertisingSpendCents > 0 && (input.customersAcquired ?? 0) === 0) {
    missingDataCodes.push("customer_acquisition_count_missing");
    addAnomaly("customer_acquisition_count_missing", "warning", "Advertising spend exists but no acquired-customer count was supplied, so CAC cannot be calculated.", [`advertisingSpendCents=${advertisingSpendCents}`]);
  }
  if (input.cashOnHandCents == null) {
    missingDataCodes.push("cash_on_hand_missing");
    addAnomaly("cash_on_hand_missing", "info", "Cash-on-hand was not supplied, so cash runway is reported as unavailable rather than fabricated.", ["cashOnHandCents=null"]);
  }
  if (refundCents > grossRevenueCents) {
    inconsistentDataCodes.push("refunds_exceed_gross_revenue");
    addAnomaly("refunds_exceed_gross_revenue", "critical", "Refunds exceed gross sales; source records require reconciliation before financial action.", [`refundCents=${refundCents}`, `grossRevenueCents=${grossRevenueCents}`]);
  }
  if (unitsRefunded > unitsSold) {
    inconsistentDataCodes.push("refund_units_exceed_sale_units");
    addAnomaly("refund_units_exceed_sale_units", "critical", "Refund units exceed sale units; unit economics are inconsistent.", [`unitsRefunded=${unitsRefunded}`, `unitsSold=${unitsSold}`]);
  }
  if (contributionMarginCents < 0) {
    inconsistentDataCodes.push("negative_contribution_margin");
    addAnomaly("negative_contribution_margin", "critical", "Variable fulfillment and fee costs exceed net revenue.", [`contributionMarginCents=${contributionMarginCents}`]);
  }

  const assumptions = input.scenarioAssumptions;
  const startingMonthlyRevenueCents = assumptions?.startingMonthlyRevenueCents ?? Math.max(0, netRevenueCents);
  const monthlyCashCostCents = assumptions?.monthlyCostCents ?? cashCostCents;
  const months = assumptions?.months ?? 6;
  const growthBps = assumptions?.growthBps ?? { conservative: 0, base: 250, optimistic: 500 };
  const buildScenario = (bps: number): z.infer<typeof scenarioSchema> => {
    const rows: Array<z.infer<typeof scenarioMonthSchema>> = [];
    let revenue = startingMonthlyRevenueCents;
    let cumulativeNet = 0;
    for (let month = 1; month <= months; month += 1) {
      if (month > 1) revenue = applyGrowthBps(revenue, bps);
      const netCashFlow = revenue - monthlyCashCostCents;
      cumulativeNet += netCashFlow;
      rows.push({ month, revenueCents: revenue, expenseCents: monthlyCashCostCents, netCashFlowCents: netCashFlow, cumulativeNetCashFlowCents: cumulativeNet });
    }
    return {
      growthBps: bps,
      months: rows,
      endingCumulativeNetCashFlowCents: cumulativeNet,
      endingCashCents: input.cashOnHandCents == null ? null : input.cashOnHandCents + cumulativeNet,
    };
  };

  const requiredAdditionalNetRevenuePerUnitCents = contributionMarginCents <= 0 && netUnits > 0
    ? ceilDivPositive(BigInt(variableCostCents - netRevenueCents + 1), BigInt(netUnits))
    : contributionMarginCents <= 0 ? null : 0;
  const largestCostCategory = variableCostCents === 0 && advertisingSpendCents === 0 && operatingExpenseCents === 0
    ? "none"
    : variableCostCents >= advertisingSpendCents && variableCostCents >= operatingExpenseCents
      ? "fulfillment_and_fees"
      : advertisingSpendCents >= operatingExpenseCents ? "advertising" : "operating";
  const pricingAnalysis = {
    averageGrossSalePriceCents: roundedUnitCents(grossRevenueCents, unitsSold),
    refundAdjustedRealizedPriceCents: roundedUnitCents(netRevenueCents, netUnits),
    variableCostPerUnitCents: roundedUnitCents(variableCostCents, netUnits),
    contributionMarginPerUnitCents: roundedUnitCents(contributionMarginCents, netUnits),
    requiredAdditionalNetRevenuePerUnitCents,
    pricingStatus: netUnits <= 0 ? "units_unavailable" : contributionMarginCents > 0 ? "positive_contribution" : "nonpositive_contribution",
  } as const;
  const budgetAnalysis = {
    totalCostCents,
    variableCostShareBps: signedRoundedRatioBps(variableCostCents, totalCostCents),
    advertisingCostShareBps: signedRoundedRatioBps(advertisingSpendCents, totalCostCents),
    operatingCostShareBps: signedRoundedRatioBps(operatingExpenseCents, totalCostCents),
    largestCostCategory,
    costReductionRequiredForBreakEvenCents: Math.max(0, totalCostCents - netRevenueCents),
    breakEvenStatus: netProfitCents > 0 ? "profitable" : netProfitCents === 0 ? "break_even" : "loss",
  } as const;
  const returnOnAdSpendBps = signedRoundedRatioBps(netRevenueCents, advertisingSpendCents);
  const refundRateBps = signedRoundedRatioBps(refundCents, grossRevenueCents);
  const recommendations: Array<z.infer<typeof recommendationSchema>> = [];
  if (contributionMarginCents <= 0) {
    recommendations.push({
      code: "restore_positive_unit_economics",
      priority: "high",
      summary: "Do not scale sales or advertising until pricing, fulfillment cost, platform fees or payment fees restore positive contribution margin.",
      evidence: [`contributionMarginCents=${contributionMarginCents}`, `variableCostCents=${variableCostCents}`],
      approvalRequired: true,
      externalActionType: "change_price",
    });
  }
  if (advertisingSpendCents > 0 && returnOnAdSpendBps != null && returnOnAdSpendBps < 10_000) {
    recommendations.push({
      code: "hold_ad_budget_increase",
      priority: "high",
      summary: "Do not increase advertising budget because measured net-revenue ROAS is below 100 percent; any budget change requires owner approval.",
      evidence: [`returnOnAdSpendBps=${returnOnAdSpendBps}`, `advertisingSpendCents=${advertisingSpendCents}`],
      approvalRequired: true,
      externalActionType: "change_ad_budget",
    });
  }
  if ((refundRateBps ?? 0) >= 1_000) {
    recommendations.push({
      code: "investigate_refund_drivers",
      priority: "medium",
      summary: "Investigate refund causes before expansion because refunds are at least 10 percent of gross revenue.",
      evidence: [`refundRateBps=${refundRateBps ?? 0}`, `refundImpactCents=${refundCents}`],
      approvalRequired: false,
      externalActionType: null,
    });
  }
  if (breakEvenVolumeUnits != null && contributionMarginCents > 0 && netProfitCents > 0) {
    recommendations.push({
      code: "bounded_reinvestment_review",
      priority: "low",
      summary: "Unit economics are positive; consider only bounded reinvestment inside existing mission caps and owner approval controls, without treating projections as guaranteed income.",
      evidence: [`breakEvenVolumeUnits=${breakEvenVolumeUnits}`, `netProfitCents=${netProfitCents}`],
      approvalRequired: true,
      externalActionType: "change_ad_budget",
    });
  }
  if (recommendations.length === 0) {
    recommendations.push({
      code: "continue_measurement",
      priority: "low",
      summary: "Continue bounded measurement; current controlled evidence does not cross a deterministic intervention threshold.",
      evidence: [`netProfitCents=${netProfitCents}`],
      approvalRequired: false,
      externalActionType: null,
    });
  }

  let approvalResult: ControlledFinancialAnalysisResult["approval"] = {
    required: false,
    status: "not_requested",
    approvalId: null,
    externalActionType: null,
    execution: "not_executed",
  };
  if (input.requestedExternalAction) {
    const approval = await ensureFinancialActionApproval({
      userId,
      businessId: input.businessId,
      analysisKey: input.analysisKey,
      currency: input.currency,
      action: input.requestedExternalAction,
    });
    approvalResult = {
      required: true,
      status: approval.approval.status as "pending" | "approved" | "rejected",
      approvalId: approval.approval.id,
      externalActionType: input.requestedExternalAction.actionType,
      execution: "not_executed",
    };
  }

  return controlledFinancialAnalysisResultSchema.parse({
    contractVersion: FINANCIAL_INTELLIGENCE_CONTRACT_VERSION,
    analysisKey: input.analysisKey,
    businessId: input.businessId,
    currency: input.currency,
    simulationOnly: true,
    controlledLedger: true,
    liveMoneyActivated: false,
    externalActionsExecuted: false,
    authoritativeLedgerSource: "economy_ledger_entries",
    ingestion: {
      transactionCount: input.transactions.length,
      insertedEntryCount: ingested.insertedEntryCount,
      reusedEntryCount: ingested.reusedEntryCount,
      ledgerEntryIds: ingested.rows.map((row) => row.entryId),
      transactionIds: input.transactions.map((transaction) => transaction.transactionId),
    },
    metrics: {
      grossRevenueCents,
      refundCents,
      netRevenueCents,
      fulfillmentCostCents,
      platformFeeCents,
      paymentFeeCents,
      platformAndPaymentFeesCents,
      variableCostCents,
      grossProfitCents,
      contributionMarginCents,
      contributionMarginBps: signedRoundedRatioBps(contributionMarginCents, netRevenueCents),
      contributionMarginPerUnitCents: roundedUnitCents(contributionMarginCents, netUnits),
      advertisingSpendCents,
      operatingExpenseCents,
      cashOperatingExpenseCents,
      accruedExpenseCents,
      liabilityPaymentCents,
      cashCostCents,
      totalCostCents,
      netProfitCents,
      netProfitMarginBps: signedRoundedRatioBps(netProfitCents, netRevenueCents),
      unitsSold,
      unitsRefunded,
      netUnits,
      customerAcquisitionCostCents: roundedUnitCents(advertisingSpendCents, input.customersAcquired ?? 0),
      breakEvenFixedCostCents,
      breakEvenVolumeUnits,
      returnOnAdSpendBps,
      refundImpactCents: refundCents,
      refundRateBps,
      cashOnHandCents: input.cashOnHandCents ?? null,
      periodNetCashFlowCents,
      accountingCashFlowDifferenceCents,
      periodNetBurnCents,
      cashRunwayDays,
      cashRunwayStatus,
    },
    pricingAnalysis,
    budgetAnalysis,
    anomalies,
    scenarioAnalysis: {
      classification: "deterministic_projection_from_controlled_ledger_assumptions",
      startingMonthlyRevenueCents,
      monthlyCashCostCents,
      costBasis: "cash_cost",
      months,
      scenarios: {
        conservative: buildScenario(growthBps.conservative),
        base: buildScenario(growthBps.base),
        optimistic: buildScenario(growthBps.optimistic),
      },
      guarantee: false,
    },
    recommendations,
    approval: approvalResult,
    dataQuality: {
      currenciesValidated: true,
      transactionIdentifiersValidated: true,
      duplicateTransactionsRejected: true,
      authoritativeLedgerReplayed: true,
      missingDataCodes,
      inconsistentDataCodes,
    },
    calculationAssumptions: {
      grossProfitFormula: "net_revenue_minus_fulfillment_cost",
      contributionMarginFormula: "net_revenue_minus_fulfillment_platform_payment_costs",
      breakEvenFormula: "ceiling_fixed_period_costs_divided_by_exact_unit_contribution",
      roasFormula: "net_revenue_divided_by_advertising_spend",
      scenarioCostBasis: "cash_cost",
      ratiosRoundedToBasisPointsHalfUp: true,
    },
  });
}
