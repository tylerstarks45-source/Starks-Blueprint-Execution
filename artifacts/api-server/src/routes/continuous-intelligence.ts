import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { searchProviderCapabilities } from "../lib/search-providers";
import {
  continuousIntelligenceMetadata,
  createContinuousResearchMission,
  getContinuousResearchMissionDetail,
  getContinuousResearchRunDetail,
  listContinuousResearchMissions,
  runContinuousResearchMission,
  setContinuousResearchMissionStatus,
  triggerContinuousResearchEvent,
} from "../lib/continuous-intelligence";

const router: IRouter = Router();
const zerr = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
const createSchema = z.object({
  topicKey: z.string().trim().min(2).max(80),
  topic: z.string().trim().min(2).max(200).optional(),
  objective: z.string().trim().min(10).max(2000).optional(),
  businessId: z.number().int().positive().nullable().optional(),
  cadence: z.enum(["hourly", "daily", "weekly", "manual"]).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  triggerEvents: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  maxQueriesPerRun: z.number().int().min(1).max(4).optional(),
  maxProvidersPerQuery: z.number().int().min(1).max(6).optional(),
  maxResultsPerProvider: z.number().int().min(1).max(10).optional(),
  maxRunsPerDay: z.number().int().min(1).max(12).optional(),
  firstRunAt: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const runSchema = z.object({ triggerType: z.enum(["manual", "comparable_test", "event"]).optional() });
const statusSchema = z.object({ status: z.enum(["active", "paused"]) });
const eventSchema = z.object({
  eventType: z.string().trim().min(1).max(120),
  businessId: z.number().int().positive().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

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

router.get("/continuous-intelligence/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize(continuousIntelligenceMetadata()));
});

router.get("/continuous-intelligence/providers", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize({ providers: searchProviderCapabilities() }));
});

router.get("/continuous-intelligence/missions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = typeof req.query["businessId"] === "string" && /^\d+$/.test(req.query["businessId"]) ? Number(req.query["businessId"]) : undefined;
  sendResult(res, { missions: await listContinuousResearchMissions(userId, businessId) });
});

router.post("/continuous-intelligence/missions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await createContinuousResearchMission(userId, parsed.data), 201);
});

router.get("/continuous-intelligence/missions/:missionRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getContinuousResearchMissionDetail(userId, req.params["missionRef"]!));
});

router.post("/continuous-intelligence/missions/:missionRef/run", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = runSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await runContinuousResearchMission(userId, req.params["missionRef"]!, parsed.data));
});

router.post("/continuous-intelligence/missions/:missionRef/status", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = statusSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await setContinuousResearchMissionStatus(userId, req.params["missionRef"]!, parsed.data.status));
});

router.get("/continuous-intelligence/runs/:runRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getContinuousResearchRunDetail(userId, req.params["runRef"]!));
});

router.post("/continuous-intelligence/events", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = eventSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await triggerContinuousResearchEvent(userId, parsed.data));
});

export default router;
