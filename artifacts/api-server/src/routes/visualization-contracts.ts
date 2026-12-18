// Backend-only Phase 42 visualization contracts. These routes expose static
// contract metadata and owner-scoped synchronization snapshots for Unreal,
// Builder particle and future Spline visual adapters without creating another
// intelligence or performing any visual redesign.
import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { MORPH_COMMANDS, VISUAL_FORMS } from "../lib/ash-live/protocol";
import { getVisualizationContract, getVisualizationSnapshot, syncVisualizationClient, visualizationServiceError, VISUALIZATION_PROFILES } from "../lib/visualization-contracts";

const router: IRouter = Router();

const syncSchema = z.object({
  clientInstanceId: z.string().trim().regex(/^[A-Za-z0-9][\w.-]{0,119}$/),
  lastRenderedEventSeq: z.number().int().min(0).max(1_000_000_000),
  profile: z.enum(VISUALIZATION_PROFILES).optional(),
  currentForm: z.enum(VISUAL_FORMS).optional(),
  morphCommand: z.enum(MORPH_COMMANDS).optional(),
  audioPlayback: z.object({
    turnId: z.string().trim().regex(/^[\w-]{1,64}$/).optional(),
    seq: z.number().int().min(0).max(1_000_000).optional(),
    positionMs: z.number().int().min(0).max(3_600_000).optional(),
    alignmentSource: z.enum(["provider", "client_derived"]).optional(),
  }).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
});

router.get("/visualization/contract", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(getVisualizationContract()));
});

router.get("/visualization/sessions/:sessionId/state", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    res.json(serialize(await getVisualizationSnapshot(userId, req.params.sessionId)));
  } catch (error) {
    const known = visualizationServiceError(error);
    if (!known) throw error;
    res.status(known.status).json({ error: known.error });
  }
});

router.post("/visualization/sessions/:sessionId/sync", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = syncSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
    return;
  }
  try {
    const result = await syncVisualizationClient(userId, req.params.sessionId, parsed.data);
    res.status(result.duplicate ? 200 : 201).json(serialize(result));
  } catch (error) {
    const known = visualizationServiceError(error);
    if (!known) throw error;
    res.status(known.status).json({ error: known.error });
  }
});

export default router;
