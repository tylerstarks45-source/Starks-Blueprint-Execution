import { Router, type IRouter } from "express";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { decide } from "../lib/ash-control/policy";
import {
  getUniversalCapabilityMissionDetail,
  listUniversalCapabilityMissions,
  startUniversalCapabilityMission,
  universalIntelligenceMetadata,
  type UniversalMissionInput,
} from "../lib/universal-intelligence";
import { createUniversalMissionSchema, zodErrorMessage } from "../lib/universal-intelligence/contract";

const router: IRouter = Router();
const zerr = zodErrorMessage;

async function userIdOrNull(req: import("express").Request, res: import("express").Response): Promise<number | null> {
  return requireAuthActive(req, res);
}

function sendResult(res: import("express").Response, result: unknown, successStatus = 200): void {
  if (result && typeof result === "object" && "error" in result && !("mission" in result)) {
    const row = result as { error: unknown; status?: unknown };
    res.status(typeof row.status === "number" ? row.status : 500).json({ error: String(row.error) });
    return;
  }
  res.status(successStatus).json(serialize(result));
}

router.get("/universal-intelligence/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize(universalIntelligenceMetadata()));
});

router.post("/universal-intelligence/missions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = createUniversalMissionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  const control = await decide({ userId, businessId: parsed.data.businessId ?? null, kind: "build", interactive: true, clientTool: true });
  if (control.decision !== "allow") {
    res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
    return;
  }
  try {
    const result = await startUniversalCapabilityMission(userId, { ...parsed.data, objectiveOrigin: "api" } as UniversalMissionInput);
    sendResult(res, result, 201);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message.slice(0, 1000) : String(error) });
  }
});

router.get("/universal-intelligence/missions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = typeof req.query["businessId"] === "string" && /^\d+$/.test(req.query["businessId"]) ? Number(req.query["businessId"]) : undefined;
  sendResult(res, { missions: await listUniversalCapabilityMissions(userId, businessId) });
});

router.get("/universal-intelligence/missions/:missionRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getUniversalCapabilityMissionDetail(userId, req.params["missionRef"]!));
});

export default router;
