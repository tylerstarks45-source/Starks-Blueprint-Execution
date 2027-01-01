import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { decide } from "../lib/ash-control/policy";
import { serialize } from "../lib/serialize";
import {
  COMPUTER_BROWSER_CONTRACT_VERSION,
  ComputerBrowserOperationError,
  computerBrowserMetadata,
  createComputerBrowserSession,
  executeComputerBrowserTask,
  getComputerBrowserSessionState,
  listComputerBrowserSessions,
  resolveComputerBrowserSessionDbId,
  subscribeComputerBrowserEvents,
  transitionComputerBrowserSession,
} from "../lib/computer-browser-operation";

const router: IRouter = Router();
const jsonObject = z.record(z.string(), z.unknown());
const idempotencySchema = z.string().trim().min(4).max(200).regex(/^[\w:.-]+$/);

const createSchema = z.object({
  executionPlane: z.enum(["server_browser", "device_agent"]),
  startUrl: z.string().url().max(2048).optional(),
  deviceControlSessionId: z.string().trim().min(4).max(200).optional(),
  businessId: z.number().int().positive().optional(),
  expiresInMinutes: z.number().int().min(5).max(120).optional(),
  idempotencyKey: idempotencySchema,
});

const taskSchema = z.object({
  objective: z.string().trim().min(3).max(1000),
  steps: z.array(jsonObject).min(1).max(20).optional(),
  actionType: z.string().trim().min(1).max(100).optional(),
  payload: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const transitionSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  humanReviewed: z.boolean().optional(),
  idempotencyKey: idempotencySchema,
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof ComputerBrowserOperationError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
}

async function controlAllows(userId: number, businessId: number | null | undefined, res: Response): Promise<boolean> {
  const control = await decide({ userId, businessId: businessId ?? null, kind: "publish", interactive: true, clientTool: true });
  if (control.decision !== "allow") {
    res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
    return false;
  }
  return true;
}

router.get("/computer-browser/metadata", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(computerBrowserMetadata()));
});

router.get("/computer-browser/sessions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const limit = req.query.limit == null ? 50 : Number(req.query.limit);
  res.json(serialize(await listComputerBrowserSessions(userId, limit)));
});

router.post("/computer-browser/sessions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  if (!(await controlAllows(userId, parsed.data.businessId, res))) return;
  try {
    const result = await createComputerBrowserSession(userId, parsed.data);
    res.status(result.duplicate === true ? 200 : 201).json(serialize(result));
  } catch (error) { sendError(res, error); }
});

router.get("/computer-browser/sessions/:sessionId", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try { res.json(serialize(await getComputerBrowserSessionState(userId, req.params.sessionId))); }
  catch (error) { sendError(res, error); }
});

router.post("/computer-browser/sessions/:sessionId/tasks", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = taskSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  try {
    const state = await getComputerBrowserSessionState(userId, req.params.sessionId);
    const session = state.session as { businessId?: number | null };
    if (!(await controlAllows(userId, session.businessId, res))) return;
    const result = await executeComputerBrowserTask(userId, req.params.sessionId, {
      ...parsed.data,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    res.status(result.status === "failed" ? 422 : 200).json(serialize(result));
  } catch (error) { sendError(res, error); }
});

for (const transition of ["pause", "resume", "terminate", "resolve-intervention"] as const) {
  router.post(`/computer-browser/sessions/:sessionId/${transition}`, async (req, res): Promise<void> => {
    const userId = await requireAuthActive(req, res);
    if (userId === null) return;
    const parsed = transitionSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
    try {
      const result = await transitionComputerBrowserSession(userId, req.params.sessionId, transition.replace(/-/g, "_"), parsed.data);
      res.json(serialize(result));
    } catch (error) { sendError(res, error); }
  });
}

router.get("/computer-browser/sessions/:sessionId/events", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    const state = await getComputerBrowserSessionState(userId, req.params.sessionId);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ type: "snapshot", contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION, session: state.session, events: state.events })}\n\n`);
    const sessionDbId = await resolveComputerBrowserSessionDbId(userId, req.params.sessionId);
    const unsubscribe = subscribeComputerBrowserEvents(sessionDbId, (event) => {
      res.write(`data: ${JSON.stringify({ type: "event", event })}\n\n`);
    });
    const keepAlive = setInterval(() => res.write(": keepalive\n\n"), 15_000);
    req.on("close", () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  } catch (error) { sendError(res, error); }
});

export default router;
