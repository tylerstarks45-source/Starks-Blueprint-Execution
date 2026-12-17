import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  db,
  pool,
  economyEvents,
  economyLedgerEntries,
  economyReservations,
  economyWallets,
  financialGrowthAuditEvents,
  financialGrowthMissions,
  financialGrowthReports,
  financialGrowthSpendingDecisions,
  incomePlansTable,
  pendingApprovalsTable,
  FINANCIAL_GROWTH_CONTRACT_VERSION,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";
import {
  createEconomyReservation,
  createEconomyWallet,
  recordEconomyLedgerEntry,
  reconcileEconomy,
  releaseEconomyReservation,
  settleEconomyReservation,
} from "../economy-lifecycle";
import { createPendingApproval } from "../approvals";

export { FINANCIAL_GROWTH_CONTRACT_VERSION };

const MAX_CENTS = 2_000_000_000;
const COST_CATEGORIES = new Set(["fee", "expense", "acquisition_spend", "ai_cost", "infrastructure_cost", "sustainability_cost", "simulated_allocation"]);
const SETTLEMENT_CATEGORIES = new Set([...COST_CATEGORIES]);

class ServiceException extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

function resultError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

async function capture<T>(work: () => Promise<T>): Promise<T | { error: string; status: number }> {
  try {
    return await work();
  } catch (error) {
    const known = resultError(error);
    if (known) return known;
    return Promise.reject(error);
  }
}

function unwrap<T>(result: T | { error: string; status: number }): T {
  if (result && typeof result === "object" && "error" in result) fail(result.status, result.error);
  return result as T;
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(stableNormalized);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, stableNormalized(item)]));
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function cents(value: unknown, label: string, minimum = 0): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > MAX_CENTS) fail(400, `${label} must be an exact integer cent amount`);
  return parsed;
}

function optionalCents(value: unknown, label: string, minimum = 0): number | null {
  return value == null ? null : cents(value, label, minimum);
}

function currencyCode(value: unknown): string {
  const currency = String(value ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) fail(400, "currency must be a three-letter ISO-style code");
  return currency;
}

function clip(value: unknown, length = 500): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, length);
}

async function requireBusiness(userId: number, businessId: number): Promise<void> {
  if (!(await userOwnsBusiness(userId, businessId))) fail(404, "Business not found");
}

async function audit(mission: any, input: {
  entityType: string;
  entityDbId?: number | null;
  eventType: string;
  amountCents?: number | null;
  actorType?: string;
  payload?: Record<string, unknown>;
}) {
  await db.insert(financialGrowthAuditEvents).values({
    eventId: `fga_${randomUUID()}`,
    missionDbId: mission.id,
    userId: mission.userId,
    businessId: mission.businessId,
    entityType: input.entityType,
    entityDbId: input.entityDbId ?? null,
    eventType: input.eventType,
    amountCents: input.amountCents ?? null,
    currency: mission.currency,
    actorType: input.actorType ?? "system",
    payload: input.payload ?? {},
  });
}

export function financialGrowthMetadata() {
  return {
    contractVersion: FINANCIAL_GROWTH_CONTRACT_VERSION,
    controls: [
      "mission_budgets", "revenue_objectives", "expense_objectives", "feasibility_evaluation", "opportunity_comparison",
      "financial_forecasts", "risk_evaluation", "operating_reserves", "spending_caps", "loss_limits", "approval_thresholds",
      "budget_reservations", "exact_cent_accounting", "verified_revenue_tracking", "expense_tracking", "profitability_analysis",
      "cash_flow_analysis", "reconciliation", "financial_reporting", "controlled_reinvestment", "emergency_stop", "financial_audit_trails",
    ],
    safety: {
      simulationOnly: true,
      guaranteesReturns: false,
      unlicensedCustodyCreated: false,
      realMoneyActivation: "blocked",
    },
    truthfulness: {
      financialTargetsGuaranteed: false,
      projectionsAreVerifiedRevenue: false,
      simulatedBalancesSeparateFromVerifiedRecords: true,
      preferredProviderAccounts: "authorized user-owned provider accounts where appropriate",
    },
    realMoneyActivation: {
      enabled: false,
      requiredApprovals: ["legal", "compliance", "provider", "accounting", "fraud_control", "owner"],
      unlicensedCustodyCreated: false,
    },
  };
}

function scenarioSeries(startRevenue: number, monthlyCost: number, growthBps: number, months: number) {
  const rows = [];
  let revenue = startRevenue;
  for (let month = 1; month <= months; month += 1) {
    if (month > 1) revenue = Math.max(0, Math.round((revenue * (10_000 + growthBps)) / 10_000));
    rows.push({ month, revenueCents: revenue, expenseCents: monthlyCost, netCents: revenue - monthlyCost });
  }
  return rows;
}

function buildForecast(input: Record<string, unknown>, monthlyCostCents: number | null, targetMonthlyCents: number | null) {
  const assumptions = objectValue(input["forecastAssumptions"]);
  const start = optionalCents(assumptions["startingMonthlyRevenueCents"], "forecastAssumptions.startingMonthlyRevenueCents");
  const monthsRaw = Number(assumptions["months"] ?? 6);
  const months = Number.isInteger(monthsRaw) ? Math.max(1, Math.min(24, monthsRaw)) : 6;
  const cost = monthlyCostCents ?? 0;
  if (start == null) {
    return {
      classification: "projection_not_verified",
      status: "insufficient_assumptions",
      reason: "No startingMonthlyRevenueCents assumption was supplied; ASH does not fabricate revenue forecasts.",
      targetMonthlyCents,
      monthlyCostCents: cost,
    };
  }
  const rateInput = objectValue(assumptions["revenueGrowthBps"]);
  const monthlyGrowthRatePct = Number(assumptions["monthlyGrowthRatePct"]);
  if (Object.keys(rateInput).length === 0 && Number.isFinite(monthlyGrowthRatePct)) {
    rateInput["base"] = Math.round(monthlyGrowthRatePct * 100);
    rateInput["conservative"] = Math.round(monthlyGrowthRatePct * 50);
    rateInput["optimistic"] = Math.round(monthlyGrowthRatePct * 150);
  }
  const rate = (key: string, fallback: number) => {
    const raw = Number(rateInput[key] ?? fallback);
    return Number.isFinite(raw) ? Math.max(-10_000, Math.min(5_000, Math.round(raw))) : fallback;
  };
  const scenarios = {
    conservative: scenarioSeries(start, cost, rate("conservative", 0), months),
    base: scenarioSeries(start, cost, rate("base", 250), months),
    optimistic: scenarioSeries(start, cost, rate("optimistic", 500), months),
  };
  return {
    classification: "projection_not_verified",
    status: "generated_from_owner_supplied_assumptions",
    assumptions: { startingMonthlyRevenueCents: start, months, monthlyCostCents: cost, revenueGrowthBps: { conservative: rate("conservative", 0), base: rate("base", 250), optimistic: rate("optimistic", 500) } },
    scenarios,
    targetMonthlyCents,
    targetReachedInBaseMonth: targetMonthlyCents == null ? null : scenarios.base.find((row) => row.revenueCents >= targetMonthlyCents)?.month ?? null,
    guarantee: false,
  };
}

function buildOpportunityComparison(input: Record<string, unknown>, incomePlan: any, budgetCents: number, reserveCents: number) {
  const supplied = Array.isArray(input["opportunities"]) ? input["opportunities"] as unknown[] : [];
  const planOptions = supplied.length === 0 && Array.isArray(incomePlan?.options) ? incomePlan.options : [];
  const source: unknown[] = supplied.length > 0 ? supplied : planOptions;
  const rows: any[] = source.slice(0, 8).map((raw: unknown, index: number) => {
    const row = objectValue(raw);
    const startupCostCents = optionalCents(row["startupCostCents"], "opportunity.startupCostCents") ?? 0;
    const monthlyCostCents = optionalCents(row["monthlyCostCents"], "opportunity.monthlyCostCents") ?? 0;
    const projectedMonthlyRevenueCents = optionalCents(row["projectedMonthlyRevenueCents"], "opportunity.projectedMonthlyRevenueCents");
    const riskScore = Math.max(0, Math.min(100, Math.round(Number(row["riskScore"] ?? 50))));
    const firstMonthNeedCents = startupCostCents + monthlyCostCents + reserveCents;
    const affordable = firstMonthNeedCents <= budgetCents;
    const marginCents = projectedMonthlyRevenueCents == null ? null : projectedMonthlyRevenueCents - monthlyCostCents;
    const affordabilityScore = budgetCents > 0 ? Math.max(0, Math.min(50, Math.round(((budgetCents - firstMonthNeedCents) / budgetCents) * 50))) : 0;
    const marginScore = marginCents == null || !projectedMonthlyRevenueCents ? 10 : Math.max(0, Math.min(30, Math.round((marginCents / projectedMonthlyRevenueCents) * 30) + 15));
    const score = Math.max(0, Math.min(100, affordabilityScore + marginScore + Math.round((100 - riskScore) * 0.2)));
    return {
      rankInput: index + 1,
      name: clip(row["name"] ?? row["businessName"] ?? `Opportunity ${index + 1}`, 120),
      startupCostCents,
      monthlyCostCents,
      firstMonthNeedCents,
      projectedMonthlyRevenueCents,
      projectedMonthlyNetCents: marginCents,
      projectionClassification: projectedMonthlyRevenueCents == null ? "not_supplied" : "assumption_not_verified",
      riskScore,
      affordable,
      score,
      evidenceUrls: Array.isArray(objectValue(row["evaluation"])["evidenceUrls"]) ? objectValue(row["evaluation"])["evidenceUrls"] : [],
    };
  }).sort((a: any, b: any) => b.score - a.score);
  rows.forEach((row: any, index: number) => { row.rank = index + 1; });
  return {
    source: supplied.length > 0 ? "mission_input" : planOptions.length > 0 ? "linked_income_plan" : "none",
    comparisonCount: rows.length,
    selectedOpportunity: rows[0] ?? null,
    opportunities: rows,
    note: "Scores compare supplied costs, risk and optional assumptions. They are not income guarantees.",
  };
}

function buildRiskEvaluation(input: {
  budgetCents: number;
  operatingReserveCents: number;
  spendingCapCents: number;
  lossLimitCents: number;
  monthlyCostLimitCents: number | null;
  plannedMonthlyCostCents: number | null;
  feasibility: Record<string, unknown>;
  riskFactors: string[];
}) {
  let score = 20;
  const drivers: string[] = [];
  if (input.feasibility["status"] === "over_budget") { score += 30; drivers.push("estimated required capital exceeds budget"); }
  if (input.plannedMonthlyCostCents != null && input.monthlyCostLimitCents != null && input.plannedMonthlyCostCents > input.monthlyCostLimitCents) { score += 20; drivers.push("planned monthly costs exceed expense objective"); }
  if (input.budgetCents > 0 && input.operatingReserveCents / input.budgetCents < 0.1) { score += 15; drivers.push("operating reserve is below 10 percent of budget"); }
  if (input.lossLimitCents > input.spendingCapCents) { score += 15; drivers.push("loss limit exceeds spending cap"); }
  score += Math.min(20, input.riskFactors.length * 5);
  if (input.riskFactors.length) drivers.push(...input.riskFactors.slice(0, 4));
  score = Math.max(0, Math.min(100, score));
  return {
    score,
    rating: score < 35 ? "low" : score < 65 ? "moderate" : "high",
    drivers,
    controls: {
      spendingCapCents: input.spendingCapCents,
      lossLimitCents: input.lossLimitCents,
      operatingReserveCents: input.operatingReserveCents,
      approvalThresholdCents: "mission-specific",
      emergencyStop: "owner controlled and automatic on loss-limit breach after settlement",
    },
  };
}

async function provisionMissionFinancials(mission: any) {
  return capture(async () => {
    const walletKey = `fgm-wallet:${mission.id}:${mission.idempotencyKey}`;
    const walletResult = unwrap(await createEconomyWallet(mission.userId, {
      businessId: mission.businessId,
      name: `Financial growth mission ${mission.missionId}`,
      currency: mission.currency,
      idempotencyKey: walletKey,
      metadata: { financialGrowthMissionId: mission.missionId, simulatedMissionBudget: true },
    }) as any);
    const wallet = walletResult.wallet;
    unwrap(await recordEconomyLedgerEntry(mission.userId, {
      businessId: mission.businessId,
      walletId: wallet.walletId,
      category: "cash_adjustment",
      amountCents: mission.budgetCents,
      cashImpactCents: mission.budgetCents,
      liabilityImpactCents: 0,
      currency: mission.currency,
      attribution: { financialGrowthMissionId: mission.missionId, simulationFunding: true },
      metadata: { simulatedBudgetCapitalization: true, notVerifiedRevenue: true },
      idempotencyKey: `fgm-funding:${mission.id}:${mission.idempotencyKey}`,
    }) as any);
    let reservation: any = null;
    if (mission.operatingReserveCents > 0) {
      const reserveResult = unwrap(await createEconomyReservation(mission.userId, {
        walletId: wallet.walletId,
        amountCents: mission.operatingReserveCents,
        purpose: "operating_reserve",
        metadata: { financialGrowthMissionId: mission.missionId, operatingReserve: true },
        idempotencyKey: `fgm-reserve:${mission.id}:${mission.idempotencyKey}`,
      }) as any);
      reservation = reserveResult.reservation;
    }
    const [updated] = await db.update(financialGrowthMissions).set({ walletDbId: wallet.id, status: "active" }).where(eq(financialGrowthMissions.id, mission.id)).returning();
    await audit(updated, {
      entityType: "mission", entityDbId: updated!.id, eventType: "financial_growth_mission_created", amountCents: mission.budgetCents, actorType: "owner",
      payload: { budgetCents: mission.budgetCents, operatingReserveCents: mission.operatingReserveCents, spendingCapCents: mission.spendingCapCents, simulationOnly: true },
    });
    const refreshedWallet = (await db.select().from(economyWallets).where(eq(economyWallets.id, wallet.id)).limit(1))[0] ?? wallet;
    return { mission: updated, wallet: refreshedWallet, reservation, simulationOnly: true };
  });
}


async function financialGrowthMissionSnapshot(mission: any, extra: Record<string, unknown> = {}) {
  const wallet = mission.walletDbId == null ? null : (await db.select().from(economyWallets).where(eq(economyWallets.id, mission.walletDbId)).limit(1))[0] ?? null;
  const reservations = wallet ? await db.select().from(economyReservations).where(eq(economyReservations.walletDbId, wallet.id)) : [];
  const operatingReserveReservation = reservations.find((reservation: any) => objectValue(reservation.metadata).financialGrowthMissionId === mission.missionId && objectValue(reservation.metadata).operatingReserve === true) ?? null;
  return {
    mission,
    wallet,
    reservation: operatingReserveReservation,
    operatingReserveReservation,
    simulationOnly: true,
    liveMoneyActivated: false,
    ...extra,
  };
}

export async function createFinancialGrowthMission(userId: number, input: Record<string, unknown>) {
  return capture(async () => createFinancialGrowthMissionInternal(userId, input));
}

async function createFinancialGrowthMissionInternal(userId: number, input: Record<string, unknown>) {
  const businessId = cents(input["businessId"], "businessId", 1);
  await requireBusiness(userId, businessId);
  const currency = currencyCode(input["currency"] ?? "USD");
  const budgetCents = cents(input["budgetCents"], "budgetCents", 1);
  const operatingReserveCents = cents(input["operatingReserveCents"] ?? 0, "operatingReserveCents");
  const spendingCapCents = cents(input["spendingCapCents"], "spendingCapCents", 1);
  const lossLimitCents = optionalCents(input["lossLimitCents"], "lossLimitCents", 1) ?? spendingCapCents;
  const approvalThresholdCents = cents(input["approvalThresholdCents"] ?? 0, "approvalThresholdCents");
  const monthlyCostLimitCents = optionalCents(input["monthlyCostLimitCents"], "monthlyCostLimitCents", 1);
  const expenseObjectiveCents = optionalCents(input["expenseObjectiveCents"], "expenseObjectiveCents", 1);
  const targetMonthlyCents = optionalCents(input["targetMonthlyCents"], "targetMonthlyCents", 1);
  const targetMetricValue = String(input["targetMetric"] ?? "revenue");
  if (!["revenue", "net_profit"].includes(targetMetricValue)) return { error: "targetMetric must be revenue or net_profit", status: 400 };
  const plannedStartupCostCents = optionalCents(input["plannedStartupCostCents"], "plannedStartupCostCents") ?? 0;
  const plannedMonthlyCostCents = optionalCents(input["plannedMonthlyCostCents"], "plannedMonthlyCostCents");
  if (operatingReserveCents + spendingCapCents > budgetCents) return { error: "operatingReserveCents plus spendingCapCents cannot exceed budgetCents", status: 400 };
  if (lossLimitCents > spendingCapCents) return { error: "lossLimitCents cannot exceed spendingCapCents", status: 400 };
  const objective = clip(input["objective"], 2000);
  const name = clip(input["name"] ?? "Financial growth mission", 160) || "Financial growth mission";
  if (objective.length < 10) return { error: "objective must be at least 10 characters", status: 400 };
  const incomePlanDbId = input["incomePlanId"] == null ? null : cents(input["incomePlanId"], "incomePlanId", 1);
  let incomePlan: any = null;
  if (incomePlanDbId != null) {
    incomePlan = (await db.select().from(incomePlansTable).where(and(eq(incomePlansTable.id, incomePlanDbId), eq(incomePlansTable.userId, userId))).limit(1))[0] ?? null;
    if (!incomePlan) return { error: "Income plan not found", status: 404 };
    if (incomePlan.businessId != null && incomePlan.businessId !== businessId) return { error: "Income plan belongs to a different business", status: 409 };
  }
  const requiredCapitalCents = plannedStartupCostCents + (plannedMonthlyCostCents ?? 0) + operatingReserveCents;
  const feasibility = {
    classification: "deterministic_feasibility_screen",
    budgetFeasible: requiredCapitalCents <= budgetCents,
    monthlyCostFeasible: monthlyCostLimitCents == null || plannedMonthlyCostCents == null ? null : plannedMonthlyCostCents <= monthlyCostLimitCents,
    status: requiredCapitalCents > budgetCents ? "over_budget" : "within_budget",
    plannedStartupCostCents,
    plannedMonthlyCostCents,
    requiredCapitalCents,
    remainingBudgetCents: budgetCents - requiredCapitalCents,
    monthlyCostWithinObjective: monthlyCostLimitCents == null || plannedMonthlyCostCents == null ? null : plannedMonthlyCostCents <= monthlyCostLimitCents,
    issues: [
      requiredCapitalCents > budgetCents ? "Estimated startup, first-month and reserve requirements exceed the mission budget." : null,
      monthlyCostLimitCents != null && plannedMonthlyCostCents != null && plannedMonthlyCostCents > monthlyCostLimitCents ? "Planned monthly costs exceed the expense objective." : null,
    ].filter(Boolean),
  };
  const riskFactors = Array.isArray(input["riskFactors"]) ? (input["riskFactors"] as unknown[]).map((item) => clip(item, 200)).filter(Boolean).slice(0, 8) : [];
  const opportunityComparison = buildOpportunityComparison(input, incomePlan, budgetCents, operatingReserveCents);
  const financialForecast = buildForecast(input, plannedMonthlyCostCents, targetMonthlyCents);
  const riskEvaluation = buildRiskEvaluation({ budgetCents, operatingReserveCents, spendingCapCents, lossLimitCents, monthlyCostLimitCents, plannedMonthlyCostCents, feasibility, riskFactors });
  const idempotencyKey = clip(input["idempotencyKey"] ?? `fgm-${fingerprint({ userId, businessId, objective, budgetCents }).slice(0, 20)}`, 160);
  const requestFingerprint = fingerprint({ userId, businessId, name, objective, currency, targetMetric: targetMetricValue, targetMonthlyCents, budgetCents, expenseObjectiveCents, monthlyCostLimitCents, operatingReserveCents, spendingCapCents, lossLimitCents, approvalThresholdCents, input });
  const existing = (await db.select().from(financialGrowthMissions).where(and(eq(financialGrowthMissions.businessId, businessId), eq(financialGrowthMissions.idempotencyKey, idempotencyKey))).limit(1))[0] ?? null;
  if (existing) {
    if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) return { error: "Financial growth mission idempotency key was already used with different parameters", status: 409 };
    if (existing.status === "provisioning") {
      const provisioned = await provisionMissionFinancials(existing);
      return "error" in provisioned ? provisioned : { duplicate: true, recovered: true, ...provisioned, liveMoneyActivated: false };
    }
    return financialGrowthMissionSnapshot(existing, { duplicate: true });
  }

  return capture(async () => {
    const inserted = await db.insert(financialGrowthMissions).values({
      missionId: `fgm_${randomUUID()}`,
      userId,
      businessId,
      name,
      objective,
      currency,
      targetMetric: targetMetricValue,
      targetMonthlyCents,
      budgetCents,
      expenseObjectiveCents,
      monthlyCostLimitCents,
      operatingReserveCents,
      spendingCapCents,
      lossLimitCents,
      approvalThresholdCents,
      status: "provisioning",
      incomePlanDbId,
      ashMissionDbId: incomePlan?.missionId ?? null,
      feasibility,
      financialForecast,
      riskEvaluation,
      opportunityComparison,
      realMoneyActivation: financialGrowthMetadata().realMoneyActivation,
      idempotencyKey,
      metadata: { requestFingerprint, contractVersion: FINANCIAL_GROWTH_CONTRACT_VERSION, simulationOnly: true },
    }).onConflictDoNothing().returning();
    let mission = inserted[0];
    if (!mission) {
      const raced = (await db.select().from(financialGrowthMissions).where(and(eq(financialGrowthMissions.businessId, businessId), eq(financialGrowthMissions.idempotencyKey, idempotencyKey))).limit(1))[0] ?? null;
      if (!raced) return { error: "Financial growth mission insert conflicted without a readable row", status: 409 };
      if (objectValue(raced.metadata).requestFingerprint !== requestFingerprint) return { error: "Financial growth mission idempotency key was already used with different parameters", status: 409 };
      if (raced.status === "provisioning") {
        const recovered = await provisionMissionFinancials(raced);
        return "error" in recovered ? recovered : { duplicate: true, recovered: true, ...recovered, liveMoneyActivated: false };
      }
      return financialGrowthMissionSnapshot(raced, { duplicate: true });
    }
    const provisioned = await provisionMissionFinancials(mission);
    if ("error" in provisioned) return provisioned;
    return { mission: provisioned.mission, wallet: provisioned.wallet, reservation: provisioned.reservation, operatingReserveReservation: provisioned.reservation, simulationOnly: true, liveMoneyActivated: false };
  });
}

async function getOwnedMission(userId: number, missionRef: string) {
  const id = /^\d+$/.test(missionRef) ? Number(missionRef) : null;
  return (await db.select().from(financialGrowthMissions).where(and(
    eq(financialGrowthMissions.userId, userId),
    id ? eq(financialGrowthMissions.id, id) : eq(financialGrowthMissions.missionId, missionRef),
  )).limit(1))[0] ?? null;
}

function missionAttributed(value: unknown, missionId: string): boolean {
  return objectValue(value)["financialGrowthMissionId"] === missionId;
}

async function missionFinancialEvidence(mission: any) {
  const entries = (await db.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, mission.businessId)))
    .filter((entry: any) => entry.currency === mission.currency && missionAttributed(entry.attribution, mission.missionId));
  return { entries, ...calculateMissionEvidence(entries) };
}

function calculateMissionEvidence(entries: any[]) {
  const receipts = entries.filter((entry: any) => entry.category === "receipt").reduce((sum, entry: any) => sum + entry.amountCents, 0);
  const refunds = entries.filter((entry: any) => entry.category === "refund").reduce((sum, entry: any) => sum + entry.amountCents, 0);
  const costs = entries.filter((entry: any) => COST_CATEGORIES.has(entry.category)).reduce((sum, entry: any) => sum + entry.amountCents, 0)
    - entries.filter((entry: any) => entry.category === "reversal").reduce((sum, entry: any) => sum + entry.amountCents, 0);
  const netRevenueCents = receipts - refunds;
  const lossCents = Math.max(0, costs - netRevenueCents);
  return { receiptsCents: receipts, refundCents: refunds, costCents: costs, netRevenueCents, netProfitCents: netRevenueCents - costs, lossCents };
}

async function spendingTotals(missionDbId: number) {
  const rows = await db.select().from(financialGrowthSpendingDecisions).where(eq(financialGrowthSpendingDecisions.missionDbId, missionDbId));
  return {
    rows,
    heldCents: rows.filter((row: any) => ["approved", "reserved"].includes(row.status)).reduce((sum: number, row: any) => sum + row.amountCents, 0),
    settledCents: rows.filter((row: any) => row.status === "settled").reduce((sum: number, row: any) => sum + row.amountCents, 0),
    approvalRequiredCents: rows.filter((row: any) => row.status === "approval_required").reduce((sum: number, row: any) => sum + row.amountCents, 0),
  };
}

async function ensureSpendingApproval(mission: any, decision: any) {
  const key = `fgm-spend:${mission.id}:${decision.idempotencyKey}`;
  const lockClient = await pool.connect();
  try {
    // Reuse the mission-scoped advisory key so approval recovery cannot create
    // duplicate central approvals concurrently with spending decision repair.
    await lockClient.query("select pg_advisory_lock($1)", [mission.id]);
    const existing = (await db.select().from(pendingApprovalsTable).where(and(
      eq(pendingApprovalsTable.userId, mission.userId),
      sql`${pendingApprovalsTable.payload}->>'financialGrowthSpendingKey' = ${key}`,
    )).limit(1))[0] ?? null;
    if (existing) return existing;
    return await createPendingApproval({
      businessId: mission.businessId,
      userId: mission.userId,
      category: "ashAction",
      riskLevel: "high",
      title: `Approve simulated growth spending of ${decision.amountCents} cents`,
      description: `Mission ${mission.name}: ${decision.purpose}. This is simulated treasury authorization only; no live money movement occurs.`,
      payload: {
        action: "financial_growth_mission_spending",
        financialGrowthSpendingKey: key,
        businessId: mission.businessId,
        missionId: mission.missionId,
        missionDbId: mission.id,
        decisionId: decision.decisionId,
        amountCents: decision.amountCents,
        currency: decision.currency,
        purpose: decision.purpose,
        simulationOnly: true,
      },
    });
  } finally {
    await lockClient.query("select pg_advisory_unlock($1)", [mission.id]).catch(() => undefined);
    lockClient.release();
  }
}

async function reserveSpendingDecision(mission: any, decision: any) {
  return capture(async () => {
    const reservationKey = `fgm-spend-reserve:${decision.id}`;
    const existingReservation = (await db.select().from(economyReservations).where(and(eq(economyReservations.businessId, mission.businessId), eq(economyReservations.idempotencyKey, reservationKey))).limit(1))[0] ?? null;
    let reservation = existingReservation;
    if (!reservation) {
      const wallet = (await db.select().from(economyWallets).where(eq(economyWallets.id, mission.walletDbId)).limit(1))[0] ?? null;
      if (!wallet) fail(409, "Financial growth mission wallet is missing");
      const created = unwrap(await createEconomyReservation(mission.userId, {
        walletId: wallet.walletId,
        amountCents: decision.amountCents,
        purpose: decision.purpose,
        metadata: { financialGrowthMissionId: mission.missionId, spendingDecisionId: decision.decisionId },
        idempotencyKey: reservationKey,
      }) as any);
      reservation = created.reservation;
    }
    const [updated] = await db.update(financialGrowthSpendingDecisions).set({ status: "reserved", reservationDbId: reservation.id }).where(eq(financialGrowthSpendingDecisions.id, decision.id)).returning();
    await audit(mission, { entityType: "spending_decision", entityDbId: decision.id, eventType: "financial_growth_budget_reserved", amountCents: decision.amountCents, actorType: "system", payload: { reservationId: reservation.reservationId, simulationOnly: true } });
    return { decision: updated, reservation, simulationOnly: true, liveMoneyActivated: false };
  });
}

export async function proposeFinancialGrowthSpending(userId: number, missionRef: string, input: Record<string, unknown>) {
  if (input["dispatchLive"] === true || input["realMoney"] === true) return { error: "Real-money activation is disabled for financial growth missions", status: 403 };
  return capture(async () => {
    const mission = await getOwnedMission(userId, missionRef);
    if (!mission) fail(404, "Financial growth mission not found");
    if (mission.status === "emergency_stopped") fail(409, "Financial growth mission is emergency stopped");
    if (mission.status !== "active") fail(409, `Financial growth mission is ${mission.status}`);
    const amountCents = cents(input["amountCents"], "amountCents", 1);
    const purpose = clip(input["purpose"], 400);
    if (!purpose) fail(400, "purpose is required");
    const category = String(input["category"] ?? "simulated_allocation");
    if (!SETTLEMENT_CATEGORIES.has(category)) fail(400, "category must be a cost or simulated allocation category");
    const controlledReinvestment = input["reinvestment"] === true || input["controlledReinvestment"] === true;
    const idempotencyKey = clip(input["idempotencyKey"] ?? `spend-${fingerprint({ missionId: mission.id, amountCents, purpose }).slice(0, 20)}`, 160);
    const requestFingerprint = fingerprint({ missionDbId: mission.id, amountCents, purpose, category, controlledReinvestment, input });

    const duplicateResult = async (existing: any) => {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) return { error: "Spending idempotency key was already used with different parameters", status: 409 };
      if (existing.status === "approved") {
        const completed = await reserveSpendingDecision(mission, existing);
        if ("error" in completed) return completed;
        return { duplicate: true, recovered: true, ...completed };
      }
      if (existing.status === "approval_required") {
        const approval = await ensureSpendingApproval(mission, existing);
        if (approval.status === "rejected") {
          const [rejected] = await db.update(financialGrowthSpendingDecisions).set({ status: "rejected", approvalDbId: approval.id }).where(and(eq(financialGrowthSpendingDecisions.id, existing.id), eq(financialGrowthSpendingDecisions.status, "approval_required"))).returning();
          if (rejected) await audit(mission, { entityType: "spending_decision", entityDbId: existing.id, eventType: "financial_growth_spending_owner_rejected", amountCents: existing.amountCents, actorType: "owner", payload: { approvalId: approval.id, simulationOnly: true } });
          return { error: "Owner rejected this financial growth spending decision", status: 409 };
        }
        if (existing.approvalDbId == null) await db.update(financialGrowthSpendingDecisions).set({ approvalDbId: approval.id }).where(eq(financialGrowthSpendingDecisions.id, existing.id));
        return { duplicate: true, recovered: existing.approvalDbId == null, decision: { ...existing, approvalDbId: approval.id }, approval, approvalRequired: true, simulationOnly: true, liveMoneyActivated: false };
      }
      return { duplicate: true, decision: existing, approvalRequired: false };
    };
    const existing = (await db.select().from(financialGrowthSpendingDecisions).where(and(eq(financialGrowthSpendingDecisions.missionDbId, mission.id), eq(financialGrowthSpendingDecisions.idempotencyKey, idempotencyKey))).limit(1))[0] ?? null;
    if (existing) return duplicateResult(existing);

    const prepared = await db.transaction(async (tx) => {
      // Serialize the check-and-insert decision boundary per mission. Reservation
      // creation happens after commit, but approved decisions already count as
      // committed spend, so concurrent requests cannot jointly overshoot caps.
      await tx.execute(sql`select pg_advisory_xact_lock(${mission.id})`);
      const raced = (await tx.select().from(financialGrowthSpendingDecisions).where(and(eq(financialGrowthSpendingDecisions.missionDbId, mission.id), eq(financialGrowthSpendingDecisions.idempotencyKey, idempotencyKey))).limit(1))[0] ?? null;
      if (raced) return { raced };
      const rows = await tx.select().from(financialGrowthSpendingDecisions).where(eq(financialGrowthSpendingDecisions.missionDbId, mission.id));
      const heldCents = rows.filter((row: any) => ["approved", "reserved"].includes(row.status)).reduce((sum: number, row: any) => sum + row.amountCents, 0);
      const settledCents = rows.filter((row: any) => row.status === "settled").reduce((sum: number, row: any) => sum + row.amountCents, 0);
      const entries = (await tx.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, mission.businessId)))
        .filter((entry: any) => entry.currency === mission.currency && missionAttributed(entry.attribution, mission.missionId));
      const evidence = calculateMissionEvidence(entries);
      const committedReinvestmentCents = rows.filter((row: any) => ["approved", "reserved"].includes(row.status) && objectValue(row.metadata).controlledReinvestment === true).reduce((sum: number, row: any) => sum + row.amountCents, 0);
      const reinvestmentAvailableCents = Math.max(0, evidence.netProfitCents - committedReinvestmentCents);
      const wallet = mission.walletDbId == null ? null : (await tx.select().from(economyWallets).where(eq(economyWallets.id, mission.walletDbId)).limit(1))[0] ?? null;
      if (!wallet) fail(409, "Financial growth mission wallet is not provisioned");
      const enforcement = {
        spendingCapCents: mission.spendingCapCents,
        committedCentsBefore: heldCents + settledCents,
        committedCentsAfter: heldCents + settledCents + amountCents,
        lossLimitCents: mission.lossLimitCents,
        lossCentsBefore: evidence.lossCents,
        lossCentsAfterIfUnrecovered: evidence.lossCents + amountCents,
        operatingReserveCents: mission.operatingReserveCents,
        walletCashAfterSettlementCents: wallet.cashCents - amountCents,
        controlledReinvestment,
        lifetimeNetProfitCentsBefore: evidence.netProfitCents,
        committedReinvestmentCents,
        reinvestmentAvailableCents,
        exactCentEnforcement: true,
      };
      if (enforcement.committedCentsAfter > mission.spendingCapCents) fail(429, "Mission spending cap would be exceeded");
      if (mission.lossLimitCents != null && enforcement.lossCentsAfterIfUnrecovered > mission.lossLimitCents) fail(429, "Mission loss limit would be exceeded");
      if (wallet.cashCents - amountCents < mission.operatingReserveCents) fail(409, "Spending would breach the operating reserve floor");
      if (controlledReinvestment && amountCents > reinvestmentAvailableCents) fail(429, "Controlled reinvestment exceeds verified mission net profit");
      const requiresApproval = amountCents > mission.approvalThresholdCents;
      const inserted = await tx.insert(financialGrowthSpendingDecisions).values({
        decisionId: `fgs_${randomUUID()}`,
        missionDbId: mission.id,
        userId,
        businessId: mission.businessId,
        amountCents,
        currency: mission.currency,
        purpose,
        category,
        status: requiresApproval ? "approval_required" : "approved",
        requiresApproval,
        enforcement,
        approvedAt: requiresApproval ? null : new Date(),
        idempotencyKey,
        metadata: { requestFingerprint, simulationOnly: true, approvalThresholdCents: mission.approvalThresholdCents, controlledReinvestment },
      }).onConflictDoNothing().returning();
      return { decision: inserted[0] ?? null, insertConflict: inserted.length === 0 };
    });

    if (prepared.raced) return duplicateResult(prepared.raced);
    if (prepared.insertConflict || !prepared.decision) {
      const raced = (await db.select().from(financialGrowthSpendingDecisions).where(and(eq(financialGrowthSpendingDecisions.missionDbId, mission.id), eq(financialGrowthSpendingDecisions.idempotencyKey, idempotencyKey))).limit(1))[0] ?? null;
      if (!raced) return { error: "Spending insert conflicted without a readable row", status: 409 };
      return duplicateResult(raced);
    }

    const decision = prepared.decision;
    const enforcement = objectValue(decision.enforcement);
    await audit(mission, { entityType: "spending_decision", entityDbId: decision.id, eventType: decision.requiresApproval ? "financial_growth_spending_approval_required" : "financial_growth_spending_auto_approved", amountCents, actorType: "ash", payload: { purpose, category, enforcement } });
    if (decision.requiresApproval) {
      const approval = await ensureSpendingApproval(mission, decision);
      await db.update(financialGrowthSpendingDecisions).set({ approvalDbId: approval.id }).where(eq(financialGrowthSpendingDecisions.id, decision.id));
      return { decision: { ...decision, approvalDbId: approval.id }, approval, approvalRequired: true, simulationOnly: true, liveMoneyActivated: false };
    }
    const completed = await reserveSpendingDecision(mission, decision);
    if ("error" in completed) return completed;
    return { ...completed, approvalRequired: false };
  });
}

export async function executeApprovedFinancialGrowthSpending(userId: number, payload: Record<string, unknown>) {
  return capture(async () => {
    if (payload["simulationOnly"] !== true) fail(422, "Financial growth approval payload is not marked simulation-only");
    const decisionRef = clip(payload["decisionId"], 120);
    if (!decisionRef) fail(400, "decisionId is required");
    const decision = (await db.select().from(financialGrowthSpendingDecisions).where(and(
      eq(financialGrowthSpendingDecisions.userId, userId),
      eq(financialGrowthSpendingDecisions.decisionId, decisionRef),
    )).limit(1))[0] ?? null;
    if (!decision) fail(404, "Financial growth spending decision not found");
    const mission = (await db.select().from(financialGrowthMissions).where(and(eq(financialGrowthMissions.id, decision.missionDbId), eq(financialGrowthMissions.userId, userId))).limit(1))[0] ?? null;
    if (!mission) fail(404, "Financial growth mission not found");
    if (payload["missionId"] != null && payload["missionId"] !== mission.missionId) fail(409, "Approval payload does not match the spending mission");
    if (payload["missionDbId"] != null && Number(payload["missionDbId"]) !== mission.id) fail(409, "Approval payload does not match the spending mission row");
    if (payload["businessId"] != null && Number(payload["businessId"]) !== mission.businessId) fail(409, "Approval payload does not match the spending business");
    if (payload["amountCents"] != null && Number(payload["amountCents"]) !== decision.amountCents) fail(409, "Approved amount no longer matches the spending decision");
    if (payload["currency"] != null && String(payload["currency"]) !== decision.currency) fail(409, "Approved currency no longer matches the spending decision");
    if (decision.status === "reserved") return { duplicate: true, decision, simulationOnly: true, liveMoneyActivated: false };
    if (decision.status === "approved") {
      const recovered = await reserveSpendingDecision(mission, decision);
      if ("error" in recovered) return recovered;
      return { ...recovered, duplicate: true, recovered: true, approved: true, simulationOnly: true, liveMoneyActivated: false };
    }
    if (decision.status !== "approval_required") fail(409, `Spending decision is ${decision.status}, not awaiting approval`);
    if (mission.status !== "active") fail(409, `Financial growth mission is ${mission.status}`);

    const approved = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${mission.id})`);
      const rows = await tx.select().from(financialGrowthSpendingDecisions).where(eq(financialGrowthSpendingDecisions.missionDbId, mission.id));
      const heldCents = rows.filter((row: any) => ["approved", "reserved"].includes(row.status)).reduce((sum: number, row: any) => sum + row.amountCents, 0);
      const settledCents = rows.filter((row: any) => row.status === "settled").reduce((sum: number, row: any) => sum + row.amountCents, 0);
      const entries = (await tx.select().from(economyLedgerEntries).where(eq(economyLedgerEntries.businessId, mission.businessId)))
        .filter((entry: any) => entry.currency === mission.currency && missionAttributed(entry.attribution, mission.missionId));
      const evidence = calculateMissionEvidence(entries);
      const committedReinvestmentCents = rows.filter((row: any) => ["approved", "reserved"].includes(row.status) && objectValue(row.metadata).controlledReinvestment === true).reduce((sum: number, row: any) => sum + row.amountCents, 0);
      const reinvestmentAvailableCents = Math.max(0, evidence.netProfitCents - committedReinvestmentCents);
      const wallet = mission.walletDbId == null ? null : (await tx.select().from(economyWallets).where(eq(economyWallets.id, mission.walletDbId)).limit(1))[0] ?? null;
      if (!wallet) fail(409, "Financial growth mission wallet is not provisioned");
      const committedCentsAfter = heldCents + settledCents + decision.amountCents;
      if (committedCentsAfter > mission.spendingCapCents) fail(429, "Mission spending cap would be exceeded");
      if (mission.lossLimitCents != null && evidence.lossCents + decision.amountCents > mission.lossLimitCents) fail(429, "Mission loss limit would be exceeded");
      if (wallet.cashCents - decision.amountCents < mission.operatingReserveCents) fail(409, "Spending would breach the operating reserve floor");
      if (objectValue(decision.metadata).controlledReinvestment === true && decision.amountCents > reinvestmentAvailableCents) fail(429, "Controlled reinvestment exceeds verified mission net profit");
      const [updated] = await tx.update(financialGrowthSpendingDecisions).set({ status: "approved", approvedAt: new Date() }).where(and(eq(financialGrowthSpendingDecisions.id, decision.id), eq(financialGrowthSpendingDecisions.status, "approval_required"))).returning();
      if (!updated) fail(409, "Spending decision approval state changed before execution");
      return updated;
    });
    await audit(mission, { entityType: "spending_decision", entityDbId: decision.id, eventType: "financial_growth_spending_owner_approved", amountCents: decision.amountCents, actorType: "owner", payload: { approvalPayloadDecisionId: decisionRef, simulationOnly: true } });
    const completed = await reserveSpendingDecision(mission, approved);
    if ("error" in completed) return completed;
    return { ...completed, approved: true, simulationOnly: true, liveMoneyActivated: false };
  });
}

export async function settleFinancialGrowthSpending(userId: number, decisionRef: string, input: Record<string, unknown>) {
  return capture(async () => {
    const decision = (await db.select().from(financialGrowthSpendingDecisions).where(and(
      eq(financialGrowthSpendingDecisions.userId, userId),
      /^\d+$/.test(decisionRef) ? eq(financialGrowthSpendingDecisions.id, Number(decisionRef)) : eq(financialGrowthSpendingDecisions.decisionId, decisionRef),
    )).limit(1))[0] ?? null;
    if (!decision) fail(404, "Financial growth spending decision not found");
    const mission = (await db.select().from(financialGrowthMissions).where(eq(financialGrowthMissions.id, decision.missionDbId)).limit(1))[0] ?? null;
    if (!mission) fail(404, "Financial growth mission not found");
    if (mission.status !== "active") fail(409, `Financial growth mission is ${mission.status}`);
    if (decision.status === "settled") return { duplicate: true, decision, simulationOnly: true };
    if (decision.status !== "reserved" || decision.reservationDbId == null) fail(409, "Spending decision is not reserved");
    const reservation = (await db.select().from(economyReservations).where(eq(economyReservations.id, decision.reservationDbId)).limit(1))[0] ?? null;
    if (!reservation) fail(409, "Spending reservation is missing");
    const idempotencyKey = clip(input["idempotencyKey"] ?? `settle-${decision.id}`, 160);
    const settled = unwrap(await settleEconomyReservation(userId, reservation.reservationId, { idempotencyKey, category: decision.category, note: clip(input["note"] ?? "financial growth mission simulated spend", 300) }) as any);
    const [updated] = await db.update(financialGrowthSpendingDecisions).set({ status: "settled", executedAt: new Date() }).where(eq(financialGrowthSpendingDecisions.id, decision.id)).returning();
    await audit(mission, { entityType: "spending_decision", entityDbId: decision.id, eventType: "financial_growth_spending_settled", amountCents: decision.amountCents, actorType: "system", payload: { ledgerEntryId: settled.entry?.entryId ?? null, simulationOnly: true } });
    const evidence = await missionFinancialEvidence(mission);
    let emergencyStopped = false;
    if (mission.lossLimitCents != null && evidence.lossCents > mission.lossLimitCents) {
      emergencyStopped = true;
      await emergencyStopFinancialGrowthMission(userId, mission.missionId, { reason: `Loss limit breached: measured loss ${evidence.lossCents} cents exceeds ${mission.lossLimitCents} cents`, automatic: true });
    }
    return { decision: updated, settlement: settled, ledgerEntry: settled.entry ?? null, lossCents: evidence.lossCents, emergencyStopped, simulationOnly: true, liveMoneyActivated: false };
  });
}

export async function emergencyStopFinancialGrowthMission(userId: number, missionRef: string, input: Record<string, unknown>) {
  return capture(async () => {
    const mission = await getOwnedMission(userId, missionRef);
    if (!mission) fail(404, "Financial growth mission not found");
    if (mission.status === "emergency_stopped") return { duplicate: true, mission, simulationOnly: true };
    const reason = clip(input["reason"] ?? "Owner emergency stop", 500);
    const [updated] = await db.update(financialGrowthMissions).set({
      status: "emergency_stopped",
      emergencyStop: { reason, automatic: input["automatic"] === true, stoppedAt: new Date().toISOString(), releaseHeldReservations: true },
    }).where(eq(financialGrowthMissions.id, mission.id)).returning();
    const held = await db.select().from(financialGrowthSpendingDecisions).where(and(eq(financialGrowthSpendingDecisions.missionDbId, mission.id), eq(financialGrowthSpendingDecisions.status, "reserved")));
    const releaseErrors: string[] = [];
    for (const decision of held) {
      if (decision.reservationDbId == null) continue;
      const reservation = (await db.select().from(economyReservations).where(eq(economyReservations.id, decision.reservationDbId)).limit(1))[0] ?? null;
      if (!reservation || reservation.status !== "held") continue;
      const released = await releaseEconomyReservation(userId, reservation.reservationId, { idempotencyKey: `fgm-emergency-release:${decision.id}`, note: "financial growth emergency stop" });
      if (released && typeof released === "object" && "error" in released) releaseErrors.push(String(released.error));
      else await db.update(financialGrowthSpendingDecisions).set({ status: "released" }).where(eq(financialGrowthSpendingDecisions.id, decision.id));
    }
    await audit(updated, { entityType: "mission", entityDbId: mission.id, eventType: "financial_growth_emergency_stop", actorType: input["automatic"] === true ? "system" : "owner", payload: { reason, releasedCount: held.length - releaseErrors.length, releaseErrors } });
    return { mission: updated, releasedReservations: held.length - releaseErrors.length, releaseErrors, simulationOnly: true, liveMoneyActivated: false };
  });
}

export async function setFinancialGrowthMissionStatus(userId: number, missionRef: string, status: string) {
  return capture(async () => {
    if (!["active", "paused", "completed"].includes(status)) fail(400, "status must be active, paused or completed");
    const mission = await getOwnedMission(userId, missionRef);
    if (!mission) fail(404, "Financial growth mission not found");
    if (mission.status === "emergency_stopped") fail(409, "Emergency-stopped missions cannot be reactivated in this phase");
    const [updated] = await db.update(financialGrowthMissions).set({ status }).where(eq(financialGrowthMissions.id, mission.id)).returning();
    await audit(updated, { entityType: "mission", entityDbId: mission.id, eventType: `financial_growth_status_${status}`, actorType: "owner", payload: { priorStatus: mission.status } });
    return { mission: updated };
  });
}

function periodFilter(entry: any, start: Date, end: Date): boolean {
  return entry.occurredAt >= start && entry.occurredAt <= end;
}

export async function generateFinancialGrowthReport(userId: number, missionRef: string, input: Record<string, unknown>) {
  return capture(async () => {
    const mission = await getOwnedMission(userId, missionRef);
    if (!mission) fail(404, "Financial growth mission not found");
    const idempotencyKey = clip(input["idempotencyKey"] ?? `report-${randomUUID()}`, 160);
    const existing = (await db.select().from(financialGrowthReports).where(and(eq(financialGrowthReports.missionDbId, mission.id), eq(financialGrowthReports.idempotencyKey, idempotencyKey))).limit(1))[0] ?? null;
    if (existing) return { duplicate: true, report: existing };
    const end = input["periodEnd"] ? new Date(String(input["periodEnd"])) : new Date();
    const start = input["periodStart"] ? new Date(String(input["periodStart"])) : new Date(end.getTime() - 30 * 86_400_000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) fail(400, "periodStart must be before periodEnd");
    const evidence = await missionFinancialEvidence(mission);
    const entries = evidence.entries.filter((entry: any) => periodFilter(entry, start, end));
    const sumCategory = (category: string) => entries.filter((entry: any) => entry.category === category).reduce((sum, entry: any) => sum + entry.amountCents, 0);
    const verifiedRevenueCents = sumCategory("receipt") - sumCategory("refund");
    const verifiedExpenseCents = entries.filter((entry: any) => COST_CATEGORIES.has(entry.category)).reduce((sum, entry: any) => sum + entry.amountCents, 0) - sumCategory("reversal");
    const cashInflowCents = entries.filter((entry: any) => entry.cashImpactCents > 0 && entry.category !== "cash_adjustment").reduce((sum, entry: any) => sum + entry.cashImpactCents, 0);
    const cashOutflowCents = Math.abs(entries.filter((entry: any) => entry.cashImpactCents < 0).reduce((sum, entry: any) => sum + entry.cashImpactCents, 0));
    const forecast = objectValue(mission.financialForecast);
    const scenarios = objectValue(forecast["scenarios"]);
    const baseRows = Array.isArray(scenarios["base"]) ? scenarios["base"] as any[] : [];
    const baseMonth = baseRows[0] ?? null;
    const projectedRevenueCents = baseMonth?.revenueCents ?? null;
    const projectedExpenseCents = baseMonth?.expenseCents ?? null;
    const totals = await spendingTotals(mission.id);
    const reconciliationResult = await reconcileEconomy(userId, { businessId: mission.businessId, currency: mission.currency, idempotencyKey: `fgm-report-reconcile:${mission.id}:${idempotencyKey}` });
    const reconciliation = reconciliationResult && typeof reconciliationResult === "object" && "error" in reconciliationResult
      ? { status: "error", error: reconciliationResult.error }
      : objectValue((reconciliationResult as any)?.reconciliation);
    const verified = {
      revenueCents: verifiedRevenueCents,
      expenseCents: verifiedExpenseCents,
      netProfitCents: verifiedRevenueCents - verifiedExpenseCents,
      lifetimeNetRevenueCents: evidence.netRevenueCents,
      lifetimeCostCents: evidence.costCents,
      lifetimeNetProfitCents: evidence.netProfitCents,
      targetMetric: mission.targetMetric,
      targetMonthlyCents: mission.targetMonthlyCents,
      progressBasis: "recorded_attributed_exact_cent_evidence_only",
    };
    const projectedNetCents = projectedRevenueCents == null || projectedExpenseCents == null ? null : projectedRevenueCents - projectedExpenseCents;
    const projected = {
      revenueCents: projectedRevenueCents,
      expenseCents: projectedExpenseCents,
      netCents: projectedNetCents,
      classification: String(forecast["classification"] ?? "projection_not_verified"),
      forecastStatus: forecast["status"] ?? "unknown",
      guarantee: false,
    };
    const variance = {
      revenueCents: projectedRevenueCents == null ? null : verifiedRevenueCents - projectedRevenueCents,
      expenseCents: projectedExpenseCents == null ? null : verifiedExpenseCents - projectedExpenseCents,
      netCents: projectedNetCents == null ? null : verified.netProfitCents - projectedNetCents,
      expenseObjectiveCents: mission.expenseObjectiveCents,
      expenseObjectiveVarianceCents: mission.expenseObjectiveCents == null ? null : verifiedExpenseCents - mission.expenseObjectiveCents,
      withinExpenseObjective: mission.expenseObjectiveCents == null ? null : verifiedExpenseCents <= mission.expenseObjectiveCents,
      monthlyRevenueGapCents: mission.targetMetric === "revenue" && mission.targetMonthlyCents != null ? mission.targetMonthlyCents - verifiedRevenueCents : null,
      monthlyNetProfitGapCents: mission.targetMetric === "net_profit" && mission.targetMonthlyCents != null ? mission.targetMonthlyCents - verified.netProfitCents : null,
      committedSpendCents: totals.heldCents + totals.settledCents,
      remainingSpendingCapCents: mission.spendingCapCents - totals.heldCents - totals.settledCents,
    };
    const [report] = await db.insert(financialGrowthReports).values({
      reportId: `fgr_${randomUUID()}`,
      missionDbId: mission.id,
      userId,
      businessId: mission.businessId,
      currency: mission.currency,
      periodStart: start,
      periodEnd: end,
      verified,
      projected,
      variance,
      cashFlow: { cashInflowCents, cashOutflowCents, netCashFlowCents: cashInflowCents - cashOutflowCents, simulatedWalletFundingExcludedFromOperatingInflow: true },
      reconciliation,
      status: reconciliation["status"] === "mismatch" ? "reconciliation_mismatch" : "generated",
      idempotencyKey,
      metadata: { simulationOnly: true, verifiedVersusProjected: true, financialTargetsGuaranteed: false },
    }).returning();
    await audit(mission, { entityType: "report", entityDbId: report!.id, eventType: "financial_growth_report_generated", actorType: "system", payload: { verified, projected, variance, reconciliationStatus: reconciliation["status"] ?? null } });
    return { report, reconciliation, simulationOnly: true, liveMoneyActivated: false };
  });
}

export async function listFinancialGrowthMissions(userId: number, businessId?: number) {
  const conditions = [eq(financialGrowthMissions.userId, userId)];
  if (businessId != null) conditions.push(eq(financialGrowthMissions.businessId, businessId));
  return db.select().from(financialGrowthMissions).where(and(...conditions)).orderBy(desc(financialGrowthMissions.createdAt)).limit(100);
}

export async function getFinancialGrowthMissionDetail(userId: number, missionRef: string) {
  const mission = await getOwnedMission(userId, missionRef);
  if (!mission) return { error: "Financial growth mission not found", status: 404 };
  const [wallet, spending, reports, auditRows] = await Promise.all([
    mission.walletDbId == null ? Promise.resolve(null) : db.select().from(economyWallets).where(eq(economyWallets.id, mission.walletDbId)).limit(1).then((rows) => rows[0] ?? null),
    db.select().from(financialGrowthSpendingDecisions).where(eq(financialGrowthSpendingDecisions.missionDbId, mission.id)).orderBy(desc(financialGrowthSpendingDecisions.createdAt)).limit(100),
    db.select().from(financialGrowthReports).where(eq(financialGrowthReports.missionDbId, mission.id)).orderBy(desc(financialGrowthReports.createdAt)).limit(20),
    db.select().from(financialGrowthAuditEvents).where(eq(financialGrowthAuditEvents.missionDbId, mission.id)).orderBy(desc(financialGrowthAuditEvents.occurredAt)).limit(200),
  ]);
  for (const decision of spending) {
    if (decision.status !== "approval_required" || decision.approvalDbId == null) continue;
    const approval = (await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, decision.approvalDbId)).limit(1))[0] ?? null;
    if (approval?.status !== "rejected") continue;
    const [rejected] = await db.update(financialGrowthSpendingDecisions).set({ status: "rejected" }).where(and(eq(financialGrowthSpendingDecisions.id, decision.id), eq(financialGrowthSpendingDecisions.status, "approval_required"))).returning();
    if (rejected) {
      Object.assign(decision, rejected);
      await audit(mission, { entityType: "spending_decision", entityDbId: decision.id, eventType: "financial_growth_spending_owner_rejected", amountCents: decision.amountCents, actorType: "owner", payload: { approvalId: approval.id, simulationOnly: true } });
    }
  }
  const economyAudit = (await db.select().from(economyEvents).where(eq(economyEvents.businessId, mission.businessId)).orderBy(desc(economyEvents.occurredAt)).limit(200))
    .filter((event: any) => event.walletDbId === mission.walletDbId || spending.some((decision: any) => decision.reservationDbId === event.entityDbId));
  return {
    mission,
    wallet: wallet ? { walletId: wallet.walletId, currency: wallet.currency, cashCents: wallet.cashCents, reservedCents: wallet.reservedCents, availableCents: wallet.cashCents - wallet.reservedCents, simulationOnly: true } : null,
    spendingDecisions: spending,
    reports,
    auditTrail: auditRows,
    auditEvents: auditRows,
    economyAuditTrail: economyAudit,
    realMoneyActivation: objectValue(mission.realMoneyActivation),
  };
}
