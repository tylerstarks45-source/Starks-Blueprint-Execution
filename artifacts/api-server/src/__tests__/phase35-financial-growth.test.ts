import { afterAll, beforeAll, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import { businessesTable, db, pendingApprovalsTable, usersTable } from "@workspace/db";
import { executeApprovedAction } from "../lib/approval-executor";
import { recordEconomyLedgerEntry } from "../lib/economy-lifecycle";
import { ALL_TOOL_DEFS, ASH_TOOLS, getTool } from "../lib/ash-agent/tools";

let ownerId: number;
let otherId: number;
let businessId: number;
let otherBusinessId: number;

const as = (userId: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p35_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 10000, tokenVersion: 1 },
    { email: `p35_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", tokenVersion: 1 },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values([
    { ownerId, name: "Phase 35 Growth Co", businessType: "saas" },
    { ownerId: otherId, name: "Phase 35 Foreign Co", businessType: "agency" },
  ]).returning({ id: businessesTable.id });
  businessId = businesses[0]!.id;
  otherBusinessId = businesses[1]!.id;
}, 120000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
}, 120000);

function missionInput(idempotencyKey: string) {
  return {
    businessId,
    name: "Controlled SaaS growth mission",
    objective: "Research and operate a controlled software business growth mission without live money movement.",
    targetMetric: "revenue",
    targetMonthlyCents: 500000,
    budgetCents: 50000,
    expenseObjectiveCents: 20000,
    monthlyCostLimitCents: 15000,
    operatingReserveCents: 5000,
    spendingCapCents: 45000,
    lossLimitCents: 12000,
    approvalThresholdCents: 10000,
    plannedStartupCostCents: 10000,
    plannedMonthlyCostCents: 8000,
    riskFactors: ["unproven acquisition channel", "single operator dependency"],
    opportunities: [
      { name: "Template subscription", startupCostCents: 10000, monthlyCostCents: 8000, projectedMonthlyRevenueCents: 16000, riskScore: 45 },
      { name: "Paid automation service", startupCostCents: 26000, monthlyCostCents: 12000, projectedMonthlyRevenueCents: 22000, riskScore: 62 },
    ],
    forecastAssumptions: { startingMonthlyRevenueCents: 2000, monthlyGrowthRatePct: 10, targetMonth: 10, conversionRatePct: 2, priceCents: 5000 },
    idempotencyKey,
  };
}

describe("Phase 35 financial growth metadata and access control", () => {
  it("exposes simulation-only financial-growth boundaries and owner isolation", async () => {
    const metadata = await request(app).get("/api/financial-growth/metadata").set(as(ownerId));
    expect(metadata.status).toBe(200);
    expect(metadata.body.contractVersion).toBe("financial-growth/v1");
    expect(metadata.body.safety).toMatchObject({ simulationOnly: true, guaranteesReturns: false, unlicensedCustodyCreated: false, realMoneyActivation: "blocked" });
    expect(metadata.body.controls).toEqual(expect.arrayContaining(["mission_budgets", "spending_caps", "loss_limits", "approval_thresholds", "budget_reservations", "exact_cent_accounting", "emergency_stop"]));
    expect(ASH_TOOLS.length).toBe(63);
    expect(ALL_TOOL_DEFS.length).toBe(64);
    expect(getTool("financial_growth")?.actionKind?.({ operation: "propose_spending" })).toBe("build");

    const foreign = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send({ ...missionInput(`p35-foreign-${Date.now()}`), businessId: otherBusinessId });
    expect(foreign.status).toBe(404);
  });
});

describe("Phase 35 simulated growth mission creation", () => {
  it("creates an idempotent simulated mission with feasibility, comparison, forecast, risk and exact-cent treasury controls", async () => {
    const input = missionInput(`p35-main-${Date.now()}`);
    const created = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send(input);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const mission = created.body.mission;
    expect(mission.status).toBe("active");
    expect(mission.realMoneyActivation.enabled).toBe(false);
    expect(mission.realMoneyActivation.requiredApprovals).toEqual(expect.arrayContaining(["legal", "compliance", "provider", "accounting", "fraud_control", "owner"]));
    expect(mission.feasibility).toMatchObject({ classification: "deterministic_feasibility_screen", budgetFeasible: true, monthlyCostFeasible: true });
    expect(mission.financialForecast.classification).toBe("projection_not_verified");
    expect(mission.financialForecast.guarantee).toBe(false);
    expect(mission.opportunityComparison.comparisonCount).toBe(2);
    expect(mission.opportunityComparison.opportunities[0].projectionClassification).toBe("assumption_not_verified");
    expect(mission.riskEvaluation.drivers).toEqual(expect.arrayContaining(["unproven acquisition channel"]));
    expect(created.body.wallet.cashCents).toBe(50000);
    expect(created.body.wallet.reservedCents).toBe(5000);
    expect(created.body.operatingReserveReservation.status).toBe("held");

    const duplicate = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send(input);
    expect(duplicate.status).toBe(201);
    expect(duplicate.body.duplicate).toBe(true);
    expect(duplicate.body.mission.missionId).toBe(mission.missionId);

    const detail = await request(app).get(`/api/financial-growth/missions/${mission.missionId}`).set(as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.mission.status).toBe("active");
    expect(detail.body.auditEvents.length).toBeGreaterThanOrEqual(1);
    expect(detail.body.auditEvents[0].eventType).toBe("financial_growth_mission_created");
    expect(detail.body.wallet.cashCents).toBe(50000);
    expect(detail.body.wallet.reservedCents).toBe(5000);
  }, 120000);
});

describe("Phase 35 deterministic spending enforcement, approval gates, reporting and emergency stop", () => {
  it("enforces caps, reserve floors, loss limits and real-money rejection before any reservation", async () => {
    const created = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send(missionInput(`p35-controls-${Date.now()}`));
    expect(created.status).toBe(201);
    const missionId = created.body.mission.missionId;

    const realMoney = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 100, purpose: "attempt live transfer", realMoney: true });
    expect(realMoney.status).toBe(403);

    const first = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 4000, purpose: "test acquisition experiment", category: "acquisition_spend" });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.decision.status).toBe("reserved");
    expect(first.body.decision.requiresApproval).toBe(false);

    const cap = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 42000, purpose: "overspend" });
    expect(cap.status).toBe(429);
    expect(cap.body.error).toContain("spending cap");

    const loss = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 12001, purpose: "loss limit probe" });
    expect(loss.status).toBe(429);
    expect(loss.body.error).toContain("loss limit");

    const smallCreated = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send({
      ...missionInput(`p35-reserve-${Date.now()}`),
      budgetCents: 10000,
      operatingReserveCents: 5000,
      spendingCapCents: 5000,
      lossLimitCents: 5000,
      approvalThresholdCents: 10000,
      monthlyCostLimitCents: 2000,
      plannedStartupCostCents: 1000,
      plannedMonthlyCostCents: 1000,
    });
    expect(smallCreated.status, JSON.stringify(smallCreated.body)).toBe(201);
    const reserve = await request(app).post(`/api/financial-growth/missions/${smallCreated.body.mission.missionId}/spending`).set(as(ownerId)).send({ amountCents: 5000, purpose: "reserve floor probe" });
    expect(reserve.status).toBe(200);
    expect(reserve.body.decision.enforcement.walletCashAfterSettlementCents).toBe(5000);
  }, 120000);

  it("serializes concurrent spending decisions so simultaneous requests cannot exceed the cap", async () => {
    const created = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send({
      ...missionInput(`p35-concurrent-${Date.now()}`),
      spendingCapCents: 10000,
      lossLimitCents: 10000,
      approvalThresholdCents: 20000,
    });
    expect(created.status).toBe(201);
    const missionId = created.body.mission.missionId;
    const results = await Promise.all(Array.from({ length: 5 }, (_, index) => request(app)
      .post(`/api/financial-growth/missions/${missionId}/spending`)
      .set(as(ownerId))
      .send({ amountCents: 4000, purpose: `concurrent controlled spend ${index}`, idempotencyKey: `p35-concurrent-spend-${Date.now()}-${index}` })));
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual([200, 200, 429, 429, 429]);
    const detail = await request(app).get(`/api/financial-growth/missions/${missionId}`).set(as(ownerId));
    const committed = detail.body.spendingDecisions.filter((row: { status: string }) => ["reserved", "settled", "approved"].includes(row.status)).reduce((sum: number, row: { amountCents: number }) => sum + row.amountCents, 0);
    expect(committed).toBe(8000);
  }, 120000);

  it("requires central owner approval above threshold, settles exact cents, separates verified results from projections and emergency-stops deterministically", async () => {
    const created = await request(app).post("/api/financial-growth/missions").set(as(ownerId)).send(missionInput(`p35-report-${Date.now()}`));
    expect(created.status).toBe(201);
    const missionId = created.body.mission.missionId;
    const walletId = created.body.wallet.walletId;

    const pendingSpend = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 12000, purpose: "controlled automation buildout", category: "infrastructure_cost" });
    expect(pendingSpend.status, JSON.stringify(pendingSpend.body)).toBe(200);
    expect(pendingSpend.body.decision.status).toBe("approval_required");
    expect(pendingSpend.body.decision.requiresApproval).toBe(true);
    expect(pendingSpend.body.decision.reservationDbId).toBeNull();
    expect(pendingSpend.body.approval.id).toBeGreaterThan(0);

    const [approval] = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, pendingSpend.body.approval.id));
    expect(approval).toBeTruthy();
    const execution = await executeApprovedAction(approval!);
    expect(execution.executed).toBe(true);
    const afterApproval = await request(app).get(`/api/financial-growth/missions/${missionId}`).set(as(ownerId));
    const approvedDecision = afterApproval.body.spendingDecisions.find((row: { decisionId: string }) => row.decisionId === pendingSpend.body.decision.decisionId);
    expect(approvedDecision.status).toBe("reserved");
    expect(approvedDecision.reservationDbId).toBeGreaterThan(0);

    const settled = await request(app).post(`/api/financial-growth/spending/${approvedDecision.decisionId}/settle`).set(as(ownerId)).send({ note: "sandbox infrastructure expense completed" });
    expect(settled.status, JSON.stringify(settled.body)).toBe(200);
    expect(settled.body.decision.status).toBe("settled");
    expect(settled.body.ledgerEntry.category).toBe("infrastructure_cost");
    expect(settled.body.ledgerEntry.attribution.financialGrowthMissionId).toBe(missionId);

    const revenue = await recordEconomyLedgerEntry(ownerId, {
      businessId,
      walletId,
      category: "receipt",
      amountCents: 9000,
      cashImpactCents: 9000,
      liabilityImpactCents: 0,
      currency: "USD",
      attribution: { financialGrowthMissionId: missionId, source: "provider_verified_test_evidence" },
      metadata: { verifiedProviderEvidence: true },
      idempotencyKey: `p35-revenue-${Date.now()}`,
    });
    expect("error" in revenue).toBe(false);

    const report = await request(app).post(`/api/financial-growth/missions/${missionId}/report`).set(as(ownerId)).send({});
    expect(report.status, JSON.stringify(report.body)).toBe(201);
    expect(report.body.report.verified).toMatchObject({ revenueCents: 9000, expenseCents: 12000, netProfitCents: -3000, progressBasis: "recorded_attributed_exact_cent_evidence_only" });
    expect(report.body.report.projected.classification).toBe("projection_not_verified");
    expect(report.body.report.projected.guarantee).toBe(false);
    expect(report.body.report.variance.monthlyRevenueGapCents).toBe(491000);
    expect(report.body.report.cashFlow.netCashFlowCents).toBe(-3000);
    expect(report.body.report.reconciliation.status).toBe("pass");
    expect(report.body.reconciliation.summary.entryCount).toBeGreaterThanOrEqual(4);

    const additionalRevenue = await recordEconomyLedgerEntry(ownerId, {
      businessId,
      walletId,
      category: "receipt",
      amountCents: 14000,
      cashImpactCents: 14000,
      liabilityImpactCents: 0,
      currency: "USD",
      attribution: { financialGrowthMissionId: missionId, source: "provider_verified_test_evidence" },
      metadata: { verifiedProviderEvidence: true },
      idempotencyKey: `p35-revenue-extra-${Date.now()}`,
    });
    expect("error" in additionalRevenue).toBe(false);
    const excessiveReinvestment = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 12000, purpose: "excessive reinvestment probe", reinvestment: true });
    expect(excessiveReinvestment.status).toBe(429);
    expect(excessiveReinvestment.body.error).toContain("reinvestment");
    const reinvestment = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 2000, purpose: "controlled reinvestment of verified profit", category: "acquisition_spend", reinvestment: true });
    expect(reinvestment.status, JSON.stringify(reinvestment.body)).toBe(200);
    expect(reinvestment.body.decision.status).toBe("reserved");
    expect(reinvestment.body.decision.enforcement.controlledReinvestment).toBe(true);
    expect(reinvestment.body.decision.enforcement.lifetimeNetProfitCentsBefore).toBe(11000);

    const stopped = await request(app).post(`/api/financial-growth/missions/${missionId}/emergency-stop`).set(as(ownerId)).send({ reason: "owner acceptance emergency stop" });
    expect(stopped.status).toBe(200);
    expect(stopped.body.mission.status).toBe("emergency_stopped");
    expect(stopped.body.releasedReservations).toBe(1);
    const blocked = await request(app).post(`/api/financial-growth/missions/${missionId}/spending`).set(as(ownerId)).send({ amountCents: 100, purpose: "post-stop spend" });
    expect(blocked.status).toBe(409);
    const finalDetail = await request(app).get(`/api/financial-growth/missions/${missionId}`).set(as(ownerId));
    expect(finalDetail.body.auditEvents.map((row: { eventType: string }) => row.eventType)).toEqual(expect.arrayContaining(["financial_growth_mission_created", "financial_growth_budget_reserved", "financial_growth_spending_settled", "financial_growth_report_generated", "financial_growth_emergency_stop"]));
  }, 120000);
});
