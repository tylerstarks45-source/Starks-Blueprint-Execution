/**
 * Income missions: goal parsing, researched plan drafts, owner approval creating the
 * business + mission (including a business type not in the registry), and the dashboard.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
vi.mock("../lib/search-providers", () => ({
  searchWeb: vi.fn().mockResolvedValue({
    content: "Demand research from official sources.",
    provider: "sandbox",
    results: [{ title: "Market source", url: "https://example.com/market" }],
  }),
}));

const { queued } = vi.hoisted(() => ({ queued: vi.fn() }));
vi.mock("../lib/openrouter", () => ({
  complete: (opts: { systemPrompt?: string }) => (String(opts?.systemPrompt ?? "").startsWith("You infer likely business facts")
    ? Promise.resolve({ content: "{}", model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null })
    : queued(opts)),
  streamCompletion: vi.fn(),
}));

import app from "../app";
import { db, usersTable, businessesTable, customBusinessTypesTable, ashMissionsTable, incomePlansTable, systemInstancesTable, systemActivityEventsTable, businessExpensesTable, ashSpendEventsTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { parseIncomeGoal } from "../lib/income-missions";
import { assessIncomePlan, resolveObjective } from "../lib/income-missions/objectives";
import { getTool } from "../lib/ash-agent/tools";

let ownerId: number;
let otherId: number;
let financeId: number;
const token = (id: number) => jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
const as = (id: number) => ({ Authorization: `Bearer ${token(id)}` });
const reply = (obj: unknown) => ({ content: "Here is the plan:\n" + JSON.stringify(obj), model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null });
const opt = (name: string, typeKey: string, score: number) => ({ name, typeKey, newType: false, summary: name, startupCostCents: 50000, monthlyCostCents: 10000, monthsToTarget: 6, score, why: "evidence" });
const planBody = (selectedTypeKey: string, newType: unknown = null) => ({
  options: [opt("Voice receptionist agency", selectedTypeKey, 82), opt("Template shop", "digital_products", 70), opt("Niche newsletter", "newsletter", 61)],
  selectedIndex: 0,
  plan: {
    businessName: "Ring Ready AI", newType, market: "Local clinics miss calls.", strategy: "Sell AI phone answering on monthly retainers.",
    timeline: "Month 1 build, month 2 first clients.", risks: ["Slow sales cycle"], permissions: ["Connect Stripe"],
    milestones: ["Research 50 target clinics", "Build the offer page", "Prepare outreach sequence"],
  },
});

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other, finance] = await db.insert(usersTable).values([
    { email: `inc_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `inc_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `inc_finance_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  financeId = finance!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, [ownerId, otherId, financeId]));
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId, financeId]));
});

beforeEach(() => queued.mockReset());

describe("parseIncomeGoal", () => {
  it("reads the Infinity example and distinguishes profit from revenue", () => {
    expect(parseIncomeGoal("Ash, I have a starting budget of $500. My objective is to build online revenue streams that can eventually generate $5,000 per month.")).toMatchObject({ budgetCents: 50000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I have $500 available. Pursue $5,000 in monthly net profit.")).toMatchObject({ budgetCents: 50000, targetMetric: "net_profit", targetMonthlyRevenueCents: null, targetMonthlyNetProfitCents: 500000 });
    expect(parseIncomeGoal("Aim for $5k per month in net profit").targetMonthlyNetProfitCents).toBe(500000);
    expect(parseIncomeGoal("Profit target of $5k a month").targetMonthlyNetProfitCents).toBe(500000);
    expect(parseIncomeGoal("Revenue target of $5k a month, reinvest profit").targetMonthlyRevenueCents).toBe(500000);
    expect(parseIncomeGoal("I have $500. Keep $100 in reserve. Monthly running cost limit of $50. Aim for $5k per month in net profit with low risk.")).toMatchObject({ budgetCents: 50000, reserveCents: 10000, monthlyCostLimitCents: 5000, targetMonthlyNetProfitCents: 500000, riskTolerance: "low" });
    expect(parseIncomeGoal("I have $500. Spend up to $50 per month on operating costs. Aim for $5k per month.")).toMatchObject({ budgetCents: 50000, monthlyCostLimitCents: 5000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I can spend $50, monthly.")).toMatchObject({ budgetCents: null, monthlyCostLimitCents: 5000 });
    expect(parseIncomeGoal("I can spend $50 USD, monthly. I have $500 to start.")).toMatchObject({ budgetCents: 50000, monthlyCostLimitCents: 5000 });
    expect(parseIncomeGoal("I have $500, monthly budget: $50.")).toMatchObject({ budgetCents: 50000, monthlyCostLimitCents: 5000 });
    expect(parseIncomeGoal("I have $500 kept in a separate account. Spend $300 up front and spend $50 per month. Aim for $5k per month.")).toMatchObject({ budgetCents: 50000, monthlyCostLimitCents: 5000, targetMonthlyRevenueCents: 500000 });
    expect(resolveObjective("Make $5k a month with $500", { targetMetric: "net_profit", budgetCents: 70000, reserveCents: 10000 })).toMatchObject({ targetMonthlyRevenueCents: null, targetMonthlyNetProfitCents: 500000, budgetCents: 70000, reserveCents: 10000 });
  });

  it("checks the first month and reserve without treating estimates as available cash", () => {
    const objective = resolveObjective("Build a legitimate online business", { budgetCents: 50000, reserveCents: 10000, monthlyCostLimitCents: 5000 });
    expect(assessIncomePlan(objective, { startupCostCents: 35000, monthlyCostCents: 5000 })).toMatchObject({ status: "within_budget", requiredCapitalCents: 50000, remainingBudgetCents: 0 });
    expect(assessIncomePlan(objective, { startupCostCents: 35001, monthlyCostCents: 5000 }).status).toBe("over_budget");
    expect(assessIncomePlan(objective, { startupCostCents: 0, monthlyCostCents: 5001 }).issues).toHaveLength(1);
    expect(assessIncomePlan(parseIncomeGoal("Build a business"), { startupCostCents: 0, monthlyCostCents: 0 }).status).toBe("budget_unknown");
  });

  it("separates startup capital from earlier reserves and recurring spending caps", () => {
    const objective = parseIncomeGoal("I have $100 in reserve. Monthly budget of $50. I can start with $500. Aim for $5,000 per month.");
    expect(objective).toMatchObject({ budgetCents: 50000, reserveCents: 10000, monthlyCostLimitCents: 5000, targetMonthlyRevenueCents: 500000 });
    expect(assessIncomePlan(objective, { startupCostCents: 30000, monthlyCostCents: 5000 }).status).toBe("within_budget");
    for (const limit of ["no more than", "at most", "up to"]) {
      const capped = parseIncomeGoal(`Spend ${limit} $50 per month. I have $500 available to start.`);
      expect(capped).toMatchObject({ budgetCents: 50000, monthlyCostLimitCents: 5000, targetMonthlyRevenueCents: null });
      expect(assessIncomePlan(capped, { startupCostCents: 30000, monthlyCostCents: 5001 }).status).toBe("over_budget");
    }
    for (const reserve of ["keep $200 in reserves", "keep $200 as a cash reserve", "cash reserves of $200"]) {
      const buffered = parseIncomeGoal(`I have $500 available. Please ${reserve}.`);
      expect(buffered).toMatchObject({ budgetCents: 50000, reserveCents: 20000 });
      expect(assessIncomePlan(buffered, { startupCostCents: 30000, monthlyCostCents: 5000 }).status).toBe("over_budget");
    }
  });

  it("keeps reserve labels on their line and separates funding drawn from reserves", () => {
    expect(parseIncomeGoal("I have $500\nReserve\n$5,000 monthly net profit")).toMatchObject({
      budgetCents: 50000, targetMonthlyNetProfitCents: 500000,
    });
    expect(parseIncomeGoal("I have $500\nReserve: $100\n$5,000 monthly net profit")).toMatchObject({
      budgetCents: 50000, reserveCents: 10000, targetMonthlyNetProfitCents: 500000,
    });
    for (const wording of ["Start with $500 in cash reserves", "Starting capital is $500 in reserves"]) {
      const objective = parseIncomeGoal(`${wording}. Keep $100 in reserve. Aim for $5,000 per month.`);
      expect(objective).toMatchObject({ budgetCents: 50000, reserveCents: 10000, targetMonthlyRevenueCents: 500000 });
      expect(assessIncomePlan(objective, { startupCostCents: 40000, monthlyCostCents: 5000 }).status).toEqual("over_budget");
    }
  });

  it("keeps future investments out of today's starting capital", () => {
    expect(parseIncomeGoal("I have $500 available now. I plan to invest $5,000 next year.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I could invest $5,000 next year. I have $500 today.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I could invest $5,000 next year.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500.").budgetCents).toBe(50000);
  });

  it("caps starting capital at the amount the owner is willing to invest", () => {
    for (const limit of ["only invest", "invest no more than", "invest at most", "invest up to"]) {
      const objective = parseIncomeGoal(`I have $5,000 in savings, but I can ${limit} $500.`);
      expect(objective.budgetCents).toBe(50000);
      expect(assessIncomePlan(objective, { startupCostCents: 50001, monthlyCostCents: 0 }).status).toBe("over_budget");
    }
    expect(parseIncomeGoal("I have $500 and can invest up to $5,000.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I have $5,000 in savings and can invest up to $500 in total.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I can invest up to $500 in total.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I can invest up to $500 in all.").budgetCents).toBe(50000);
    const buffered = parseIncomeGoal("I have $1,000 in savings. Keep $200 in reserve. I can invest up to $500.");
    expect(buffered).toMatchObject({ budgetCents: 70000, reserveCents: 20000 });
    expect(assessIncomePlan(buffered, { startupCostCents: 45000, monthlyCostCents: 5000 }).status).toBe("within_budget");
    expect(assessIncomePlan(buffered, { startupCostCents: 45001, monthlyCostCents: 5000 }).status).toBe("over_budget");
  });

  it("keeps an investment budget when the next line starts with the income goal's timeline", () => {
    expect(parseIncomeGoal("I can invest $500.\nIn 6 months, aim for $5,000 per month.")).toMatchObject({
      budgetCents: 50000, targetMonthlyRevenueCents: 500000, timelineMonths: 6,
    });
    expect(parseIncomeGoal("I can invest $500\nIn 6 months, aim for $5,000 per month.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I can invest $500\nin 6 months").budgetCents).toBeNull();
    expect(parseIncomeGoal("I have $2,000 today. I can invest $500\nnext year.").budgetCents).toBe(200000);
  });

  it("uses the confirmed reserve when combining cash with an investment cap", () => {
    const goal = "I have $1,000 in savings. Keep $200 in reserve. I can invest up to $500.";
    for (const reserveCents of [0, 10000, 40000]) {
      const objective = resolveObjective(goal, { reserveCents });
      expect(objective).toMatchObject({ budgetCents: 50000 + reserveCents, reserveCents });
      expect(assessIncomePlan(objective, { startupCostCents: 45000, monthlyCostCents: 5000 }).status).toBe("within_budget");
      expect(assessIncomePlan(objective, { startupCostCents: 45001, monthlyCostCents: 5000 }).status).toBe("over_budget");
    }
  });

  it("keeps optional line-item investments out of total startup capital", () => {
    expect(parseIncomeGoal("My starting budget is $1,000. I don't want to invest $50 in ads.").budgetCents).toBe(100000);
    expect(parseIncomeGoal("I have $1,000 available. I could invest up to $50 in advertising.").budgetCents).toBe(100000);
    expect(parseIncomeGoal("Starting budget is $1,000. I can invest up to $50 in total on ads.").budgetCents).toBe(100000);
    expect(parseIncomeGoal("Starting budget is $1,000. I can invest up to $50 in all our marketing channels.").budgetCents).toBe(100000);
  });

  it("checks timing after a phrase describing the entire investment", () => {
    expect(parseIncomeGoal("I have $1,000 available. I can invest up to $50 in total next year.").budgetCents).toBe(100000);
    expect(parseIncomeGoal("I can invest up to $500 in total next year.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest up to $500 in total\nnext year.").budgetCents).toBeNull();
  });

  it("recognizes investment caps for the whole startup and keeps their timing", () => {
    for (const purpose of ["in all to get started", "in total on this business", "into the venture"]) {
      const goal = `I have $2,000 saved. I can invest up to $500 ${purpose}`;
      expect(parseIncomeGoal(`${goal}.`).budgetCents).toBe(50000);
      expect(parseIncomeGoal(`${goal} next year.`).budgetCents).toBe(200000);
      expect(parseIncomeGoal(`${goal}, but not until next year.`).budgetCents).toBe(200000);
      for (const timing of ["now", "today", "up front"]) {
        expect(parseIncomeGoal(`${goal} ${timing}.`).budgetCents).toBe(50000);
      }
    }
    expect(parseIncomeGoal("I can invest $500 on this business, but not until next year.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500 in all today.").budgetCents).toBe(50000);
    expect(parseIncomeGoal("I have $2,000 saved. I can invest up to $500 to launch ads.").budgetCents).toBe(200000);
  });

  it("distinguishes investment timing and scope from the revenue goal", () => {
    expect(parseIncomeGoal("I can invest $500 in this business, but next year I want to earn $5,000 per month."))
      .toMatchObject({ budgetCents: 50000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I can invest $500 in this business, but next year.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500 to get started, not today but next month.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500 in this business, but next month after payday.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500 in this business, but next month after payday I want to earn $5,000 per month."))
      .toMatchObject({ budgetCents: 50000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I can invest $500\nNot until next year, aim for $5,000 per month."))
      .toMatchObject({ budgetCents: 50000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I can invest $500\nNot until next year.").budgetCents).toBeNull();
    for (const timing of ["Not today.", "Not today but next month.", "Not until January."]) {
      expect(parseIncomeGoal(`I can invest $500\n${timing}`).budgetCents).toBeNull();
    }
    expect(parseIncomeGoal("I can invest $500, not\u00a0until January.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500\nNot\u00a0until January.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I can invest $500\nNot until January, aim for $5,000 per month."))
      .toMatchObject({ budgetCents: 50000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I can invest $1,500, after payday I want to earn $5,000 per month."))
      .toMatchObject({ budgetCents: 150000, targetMonthlyRevenueCents: 500000 });
    expect(parseIncomeGoal("I can invest $500, after payday.").budgetCents).toBeNull();
    expect(parseIncomeGoal("I have $2,000 available. I can invest $500 in this business today on advertising alone.")
      .budgetCents).toBe(200000);
  });

  it("reads an amount under an operating costs heading as a monthly cost", () => {
    const objective = parseIncomeGoal("I have $500.\nOperating costs:\n$50 per month\nAim for $5,000 monthly net profit.");
    expect(objective).toMatchObject({
      budgetCents: 50000, monthlyCostLimitCents: 5000, targetMonthlyNetProfitCents: 500000,
    });
    expect(assessIncomePlan(objective, { startupCostCents: 0, monthlyCostCents: 5001 }).status).toBe("over_budget");
    expect(parseIncomeGoal("Operating costs\n$5,000 per month net profit")).toMatchObject({
      targetMonthlyNetProfitCents: 500000,
    });
  });
  it("reads target, budget, timeline and constraints", () => {
    expect(parseIncomeGoal("ASH, I want to make $5,000 per month. I don't care what kind of business it is.")).toEqual({
      targetMonthlyRevenueCents: 500000, budgetCents: null, timelineMonths: null, constraints: ["Any legitimate business model"],
    });
    const o = parseIncomeGoal("Get me to $10k a month within 6 months, starting with $500, no inventory");
    expect(o).toMatchObject({ targetMonthlyRevenueCents: 1000000, budgetCents: 50000, timelineMonths: 6 });
    expect(o.constraints).toContain("No physical inventory");
    expect(parseIncomeGoal("build me something").targetMonthlyRevenueCents).toBeNull();
    expect(parseIncomeGoal("Make $3,000 a month, I can spend $500 a month").budgetCents).toBeNull();
    expect(parseIncomeGoal("Make $3,000 a month starting with $2k").budgetCents).toBe(200000);
  });
});

describe("Income plans", () => {
  it("persists owner resources and rejects an unaffordable plan at approval", async () => {
    queued.mockResolvedValueOnce(reply(planBody("digital_products")));
    const d = await request(app).post("/api/income-plans").set(as(otherId)).send({
      goal: "I have $500. Build toward $5,000 per month.",
      preferences: { targetMetric: "net_profit", reserveCents: 5000, monthlyCostLimitCents: 9000, riskTolerance: "low", resources: ["Existing website"] },
    });
    expect(d.status).toBe(201);
    expect(d.body.objective).toMatchObject({ targetMetric: "net_profit", targetMonthlyNetProfitCents: 500000, budgetCents: 50000, resources: ["Existing website"] });
    expect(d.body.planningAssessment).toMatchObject({ status: "over_budget", requiredCapitalCents: 65000, remainingBudgetCents: -15000 });
    expect(d.body.options[0].planningAssessment.status).toBe("over_budget");
    const approve = await request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(otherId));
    expect(approve.status).toBe(409);
    expect(approve.body.error).toContain("monthly planning limit");
    expect((await db.select().from(incomePlansTable).where(eq(incomePlansTable.id, d.body.id)))[0]!.status).toBe("draft");
    expect(await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.planId, d.body.id))).toHaveLength(0);
    const listed = await request(app).get("/api/income-plans").set(as(otherId));
    expect(listed.body.find((p: { id: number }) => p.id === d.body.id).planningAssessment.status).toBe("over_budget");
    await request(app).post(`/api/income-plans/${d.body.id}/reject`).set(as(otherId));
  });

  it("validates planning inputs before running research", async () => {
    for (const preferences of [{ budgetCents: -1 }, { reserveCents: 0.5 }, { targetMonthlyCents: 0 }, { riskTolerance: "unlimited" }, { level: "autopilot" }]) {
      const r = await request(app).post("/api/income-plans").set(as(ownerId)).send({ goal: "Build an income stream", preferences });
      expect(r.status).toBe(400);
    }
    expect(queued).not.toHaveBeenCalled();
    expect(await getTool("plan_income_mission")!.run!(ownerId, { goal: "Build an income stream", preferences: { reserveCents: -1 } })).toHaveProperty("error");
    expect(queued).not.toHaveBeenCalled();
  });

  it("retains researched evaluations and measures net-profit targets after recorded fees and costs", async () => {
    const body = planBody("digital_products");
    const evaluation = { demand: "Early demand signal", competition: "Research needed", feasibility: "Uncertain margins", risksAndRegulation: "Tax review", growthAndAutomation: "Test first", evidenceUrls: ["https://example.com/market", "https://invented.example/claim"] };
    queued.mockResolvedValueOnce(reply({ ...body, options: body.options.map(o => ({ ...o, startupCostCents: 30000, evaluation })) }));
    const d = await request(app).post("/api/income-plans").set(as(financeId)).send({
      goal: "Ash, I have a starting budget of $500. My objective is to build online revenue streams that can eventually generate $5,000 per month. Research the opportunities, decide what to build, and manage the operations within my authorized budget.",
      preferences: { targetMetric: "net_profit", reserveCents: 10000 },
    });
    expect(d.status).toBe(201);
    expect(d.body.planningAssessment).toMatchObject({ status: "within_budget", requiredCapitalCents: 50000, remainingBudgetCents: 0 });
    expect(d.body.options[0].evaluation.evidenceUrls).toEqual(["https://example.com/market"]);
    const a = await request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(financeId));
    expect(a.status).toBe(200);
    const [system] = await db.insert(systemInstancesTable).values({ userId: financeId, name: "Infinity finance fixture" }).returning();
    await db.update(businessesTable).set({ systemInstanceId: system!.id }).where(eq(businessesTable.id, a.body.businessId));
    await db.insert(systemActivityEventsTable).values({ systemInstanceId: system!.id, eventType: "revenue", amountCents: 500000, providerFeeCents: 25000, revenueProvider: "stripe", externalTxId: `infinity_${d.body.id}`, description: "Test fixture" });
    await db.insert(businessExpensesTable).values({ userId: financeId, businessId: a.body.businessId, amountCents: 10000, description: "Simulated hosting cost" });
    await db.insert(ashSpendEventsTable).values({ userId: financeId, businessId: a.body.businessId, missionId: a.body.missionId, amountCents: 5000, description: "Simulated action cost" });
    const dash = await request(app).get(`/api/missions/${a.body.missionId}/dashboard`).set(as(financeId));
    expect(dash.body.revenue).toMatchObject({ targetMetric: "net_profit", targetMonthlyCents: 500000, targetMonthlyRevenueCents: null, netLast30Cents: 460000, progressPct: 92 });
    queued.mockResolvedValueOnce(reply({ verdict: "behind", summary: "Recorded net is below the target.", adjustments: [] }));
    const review = await request(app).post(`/api/missions/${a.body.missionId}/strategy-reviews`).set(as(financeId));
    expect(review.status).toBe(201);
    expect(review.body.review.metrics).toMatchObject({ targetMetric: "net_profit", targetMonthlyCents: 500000, netLast30Cents: 460000, progressPct: 92 });
    expect(queued.mock.calls.at(-1)![0].prompt).toContain("Target metric: net_profit");
    const [mission] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, a.body.missionId));
    expect(mission!.goal).toContain('"reserveCents":10000');
  });

  it("uses the same planning preferences through ASH's income-mission tool", async () => {
    queued.mockResolvedValueOnce(reply(planBody("digital_products")));
    const result = await getTool("plan_income_mission")!.run!(financeId, {
      goal: "Build toward $5,000 per month with $500",
      preferences: { targetMetric: "net_profit", budgetCents: 70000, reserveCents: 10000, resources: ["Existing domain"] },
    }) as { planId: number; objective: Record<string, unknown>; planningAssessment: { status: string } };
    expect(result.objective).toMatchObject({ targetMetric: "net_profit", targetMonthlyNetProfitCents: 500000, budgetCents: 70000, resources: ["Existing domain"] });
    expect(result.planningAssessment.status).toBe("within_budget");
    await request(app).post(`/api/income-plans/${result.planId}/reject`).set(as(financeId));
  });

  it("rejects unknown model cost estimates instead of treating them as free", async () => {
    for (const cost of [null, "  ", false]) {
      const body = planBody("digital_products");
      queued.mockResolvedValue(reply({ ...body, options: body.options.map(option => ({ ...option, startupCostCents: cost })) }));
      const response = await request(app).post("/api/income-plans").set(as(financeId)).send({ goal: "Build a business with $500" });
      expect(response.status).toBe(502);
    }
  });
  it("drafts a plan for an unregistered business type and builds it only after approval", async () => {
    queued.mockResolvedValueOnce(reply(planBody("ai_voice_receptionist", { name: "AI voice receptionist", category: "services", description: "AI answers calls for local businesses", streamTypes: ["retainers", "bogus"] })));
    const d = await request(app).post("/api/income-plans").set(as(ownerId))
      .send({ goal: "ASH, I want to make $5,000 a month. Find a business opportunity, build it, and run it for me." });
    expect(d.status).toBe(201);
    expect(d.body.status).toBe("draft");
    expect(d.body.plan.research).toMatchObject({
      provider: "sandbox", sources: [{ url: "https://example.com/market" }],
    });
    expect(queued.mock.calls[0]![0].prompt).toContain("Demand research from official sources.");
    expect(d.body.objective.targetMonthlyRevenueCents).toBe(500000);
    expect(d.body.options).toHaveLength(3);
    expect(d.body.options[0].newType).toBe(true);
    expect(d.body.plan.newType.streamTypes).toEqual(["retainers"]);
    expect((await db.select().from(businessesTable).where(eq(businessesTable.ownerId, ownerId)))).toHaveLength(0);

    expect((await request(app).get(`/api/income-plans/${d.body.id}`).set(as(otherId))).status).toBe(404);
    expect((await request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(otherId))).status).toBe(404);

    const [a1, a2] = await Promise.all([
      request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(ownerId)),
      request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(ownerId)),
    ]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);
    const ok = a1.status === 200 ? a1 : a2;
    expect(ok.body.status).toBe("approved");

    const [type] = await db.select().from(customBusinessTypesTable).where(eq(customBusinessTypesTable.ownerId, ownerId));
    expect(type?.key).toBe("ai_voice_receptionist");
    const biz = await db.select().from(businessesTable).where(eq(businessesTable.ownerId, ownerId));
    expect(biz).toHaveLength(1);
    expect(biz[0]!.typeKey).toBe("ai_voice_receptionist");
    const [m] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, ok.body.missionId));
    expect(m).toMatchObject({ status: "running", planId: d.body.id, businessId: biz[0]!.id });
    expect(m!.steps.map((s) => s.title)).toEqual(planBody("x").plan.milestones);

    const dash = await request(app).get(`/api/missions/${m!.id}/dashboard`).set(as(ownerId));
    expect(dash.status).toBe(200);
    expect(dash.body.revenue).toMatchObject({ verifiedLast30Cents: null, revenueTracked: false, netLast30Cents: null, progressPct: null, targetMonthlyRevenueCents: 500000 });
    expect(dash.body.milestones).toEqual({ done: 0, total: 3 });
    expect(dash.body.nextActions[0]).toBe("Research 50 target clinics");
    expect((await request(app).get(`/api/missions/${m!.id}/dashboard`).set(as(otherId))).status).toBe(404);
  });

  it("uses a registered type as is, and a rejected plan builds nothing", async () => {
    queued.mockResolvedValueOnce(reply(planBody("digital_products")));
    const d = await request(app).post("/api/income-plans").set(as(otherId)).send({ goal: "Make $2,000 a month with templates" });
    expect(d.status).toBe(201);
    expect(d.body.plan.newType).toBeNull();
    expect((await request(app).post(`/api/income-plans/${d.body.id}/reject`).set(as(otherId))).body.status).toBe("rejected");
    expect((await request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(otherId))).status).toBe(409);
    expect(await db.select().from(businessesTable).where(eq(businessesTable.ownerId, otherId))).toHaveLength(0);
  });

  it("retakes an approval cut off mid-way and reuses the business it already created", async () => {
    queued.mockResolvedValueOnce(reply(planBody("digital_products")));
    const d = await request(app).post("/api/income-plans").set(as(otherId)).send({ goal: "Make $1,500 a month selling templates" });
    const b = await request(app).post("/api/empire/businesses").set(as(otherId)).send({ name: "Half-built", typeKey: "digital_products" });
    await db.update(incomePlansTable).set({ status: "approving", decidedAt: new Date(Date.now() - 60_000), businessId: b.body.business.id }).where(eq(incomePlansTable.id, d.body.id));
    expect((await request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(otherId))).status).toBe(409);
    await db.insert(incomePlansTable).values(Array.from({ length: 20 }, (_, index) => ({
      userId: otherId,
      status: "approved",
      goal: `newer plan ${index}`,
      objective: d.body.objective,
      options: d.body.options,
      plan: d.body.plan,
      createdAt: new Date(Date.now() + (index + 1) * 1000),
    })));
    const list = await request(app).get("/api/income-plans").set(as(otherId));
    expect(list.status).toBe(200);
    expect(list.body.some((row: any) => row.id === d.body.id && row.status === "approving")).toBe(true);
    await db.update(incomePlansTable).set({ decidedAt: new Date(Date.now() - 11 * 60_000) }).where(eq(incomePlansTable.id, d.body.id));
    const a = await request(app).post(`/api/income-plans/${d.body.id}/approve`).set(as(otherId));
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ status: "approved", businessId: b.body.business.id });
    expect(await db.select().from(businessesTable).where(eq(businessesTable.ownerId, otherId))).toHaveLength(1);
  });

  it("accepts a research reply that strays from the requested shape", async () => {
    const body = planBody("digital_products");
    const loose = { ...body, options: body.options.map((o) => ({ ...o, why: "x".repeat(900), monthsToTarget: 4.5, newType: null })),
      plan: { ...body.plan, strategy: "Sell retainers [2][4].", timeline: ["Month 1: build", "Month 2: first clients"], risks: "Slow sales cycle",
        milestones: [{ title: "Research 50 clinics", description: "List and score them" }, "2. Build the offer page", { step: "Prepare outreach" }] } };
    queued.mockResolvedValueOnce({ ...reply(loose), content: JSON.stringify(loose).replace('"Local clinics miss calls."', '"Local clinics miss calls."[3][2]"').replace('"Slow sales cycle"', '"Slow sales cycle"[1]') });
    const d = await request(app).post("/api/income-plans").set(as(ownerId)).send({ goal: "Make $3,000 a month" });
    expect(d.status).toBe(201);
    expect(d.body.plan).toMatchObject({ market: "Local clinics miss calls.", strategy: "Sell retainers.", timeline: "Month 1: build\nMonth 2: first clients", risks: ["Slow sales cycle"],
      milestones: ["Research 50 clinics: List and score them", "Build the offer page", "Prepare outreach"] });
    expect(d.body.options[0].why).toHaveLength(600);
    await request(app).post(`/api/income-plans/${d.body.id}/reject`).set(as(ownerId));
  });

  it("keeps the selected option when the reply has more than 6", async () => {
    const body = planBody("digital_products");
    const many = { ...body, options: [...Array.from({ length: 6 }, (_, i) => opt(`Filler ${i}`, "newsletter", 50)), opt("Chosen shop", "digital_products", 90)], selectedIndex: 6 };
    queued.mockResolvedValueOnce(reply(many));
    const d = await request(app).post("/api/income-plans").set(as(ownerId)).send({ goal: "Make $2,500 a month" });
    expect(d.status).toBe(201);
    expect(d.body.options).toHaveLength(6);
    expect(d.body.options[5].name).toBe("Chosen shop");
    expect(d.body.plan.typeKey).toBe("digital_products");
    await request(app).post(`/api/income-plans/${d.body.id}/reject`).set(as(ownerId));
  });

  it("has a broken research reply reformatted instead of failing", async () => {
    queued.mockResolvedValueOnce({ ...reply({}), content: '{"options":[{"name":"Agency" "oops"}]}' });
    queued.mockResolvedValueOnce(reply(planBody("digital_products")));
    const d = await request(app).post("/api/income-plans").set(as(ownerId)).send({ goal: "Make $4,000 a month" });
    expect(d.status).toBe(201);
    expect(d.body.plan.businessName).toBe("Ring Ready AI");
    await request(app).post(`/api/income-plans/${d.body.id}/reject`).set(as(ownerId));
  });

  it("returns an error instead of saving when the model reply isn't a usable plan", async () => {
    queued.mockResolvedValueOnce({ content: "I think you should start a blog!", model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null });
    const d = await request(app).post("/api/income-plans").set(as(ownerId)).send({ goal: "Make $1,000 a month" });
    expect(d.status).toBe(502);
    expect((await request(app).get("/api/income-plans").set(as(ownerId))).body).toHaveLength(4);
  });
});
