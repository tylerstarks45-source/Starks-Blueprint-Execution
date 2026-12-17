import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  createFinancialGrowthMission,
  emergencyStopFinancialGrowthMission,
  financialGrowthMetadata,
  generateFinancialGrowthReport,
  getFinancialGrowthMissionDetail,
  listFinancialGrowthMissions,
  proposeFinancialGrowthSpending,
  setFinancialGrowthMissionStatus,
  settleFinancialGrowthSpending,
} from "../lib/financial-growth";

const router: IRouter = Router();
const zerr = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
const cents = z.number().int().min(0).max(2_000_000_000);
const createSchema = z.object({
  businessId: z.number().int().positive(),
  name: z.string().trim().min(2).max(160).optional(),
  objective: z.string().trim().min(10).max(2000),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).optional(),
  targetMetric: z.enum(["revenue", "net_profit"]).optional(),
  targetMonthlyCents: cents.positive().optional(),
  budgetCents: cents.positive(),
  expenseObjectiveCents: cents.positive().optional(),
  monthlyCostLimitCents: cents.positive().optional(),
  operatingReserveCents: cents.optional(),
  spendingCapCents: cents.positive(),
  lossLimitCents: cents.positive().optional(),
  approvalThresholdCents: cents.optional(),
  plannedStartupCostCents: cents.optional(),
  plannedMonthlyCostCents: cents.optional(),
  incomePlanId: z.number().int().positive().optional(),
  riskFactors: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  opportunities: z.array(z.record(z.string(), z.unknown())).max(8).optional(),
  forecastAssumptions: z.record(z.string(), z.unknown()).optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const spendingSchema = z.object({
  amountCents: cents.positive(),
  purpose: z.string().trim().min(2).max(400),
  category: z.enum(["fee", "expense", "acquisition_spend", "ai_cost", "infrastructure_cost", "sustainability_cost", "simulated_allocation"]).optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
  dispatchLive: z.boolean().optional(),
  realMoney: z.boolean().optional(),
  reinvestment: z.boolean().optional(),
  controlledReinvestment: z.boolean().optional(),
});
const settleSchema = z.object({ idempotencyKey: z.string().trim().min(4).max(160).optional(), note: z.string().trim().max(300).optional() });
const reportSchema = z.object({
  periodStart: z.string().datetime().optional(),
  periodEnd: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
});
const emergencySchema = z.object({ reason: z.string().trim().min(2).max(500).optional() });
const statusSchema = z.object({ status: z.enum(["active", "paused", "completed"]) });

async function userIdOrNull(req: import("express").Request, res: import("express").Response): Promise<number | null> {
  return requireAuthActive(req, res);
}

function sendResult(res: import("express").Response, result: unknown, successStatus = 200): void {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: unknown; status?: unknown };
    res.status(typeof row.status === "number" ? row.status : 500).json({ error: String(row.error) });
    return;
  }
  res.status(successStatus).json(serialize(result));
}

router.get("/financial-growth/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize(financialGrowthMetadata()));
});

router.get("/financial-growth/missions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = typeof req.query["businessId"] === "string" && /^\d+$/.test(req.query["businessId"]) ? Number(req.query["businessId"]) : undefined;
  sendResult(res, { missions: await listFinancialGrowthMissions(userId, businessId) });
});

router.post("/financial-growth/missions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await createFinancialGrowthMission(userId, parsed.data), 201);
});

router.get("/financial-growth/missions/:missionRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getFinancialGrowthMissionDetail(userId, req.params["missionRef"]!));
});

router.post("/financial-growth/missions/:missionRef/spending", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = spendingSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await proposeFinancialGrowthSpending(userId, req.params["missionRef"]!, parsed.data));
});

router.post("/financial-growth/missions/:missionRef/report", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = reportSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await generateFinancialGrowthReport(userId, req.params["missionRef"]!, parsed.data), 201);
});

router.post("/financial-growth/missions/:missionRef/emergency-stop", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = emergencySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await emergencyStopFinancialGrowthMission(userId, req.params["missionRef"]!, parsed.data));
});

router.post("/financial-growth/missions/:missionRef/status", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = statusSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await setFinancialGrowthMissionStatus(userId, req.params["missionRef"]!, parsed.data.status));
});

router.post("/financial-growth/spending/:decisionRef/settle", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = settleSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await settleFinancialGrowthSpending(userId, req.params["decisionRef"]!, parsed.data));
});

export default router;
