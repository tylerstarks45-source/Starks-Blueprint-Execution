/** NEXUS Phase 7 authenticated compute viewport backend contracts. */
import { Router, type Response } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  arbitrateComputeViewportControl,
  connectComputeViewportGrant,
  computeViewportServiceError,
  createComputeViewportGrant,
  disconnectComputeViewportGrant,
  getComputeViewportSessionState,
  listComputeViewportSessions,
  performComputeViewportInput,
  requestComputeViewportRecording,
  sanitizeComputeViewportGrant,
  revokeComputeViewportGrant,
  setComputeViewportSensitiveAuthProtection,
} from "../lib/compute/viewport";

export const computeViewportRouter = Router();

function sendServiceError(res: Response, error: unknown) {
  const serviceError = computeViewportServiceError(error);
  if (serviceError) {
    res.status(serviceError.status).json({ error: serviceError.error, code: serviceError.code });
    return;
  }
  res.status(500).json({ error: "compute viewport operation failed", code: "internal_error" });
}

const CreateGrantSchema = z.object({
  mode: z.enum(["read_only", "interactive"]),
  clientInstanceId: z.string().min(1).max(200),
  expiresInSeconds: z.number().int().positive().max(900).optional(),
  idempotencyKey: z.string().min(8).max(200),
});

const ControlSchema = z.object({
  grantId: z.string().min(1),
  operation: z.enum(["takeover", "return_control", "pause", "resume", "emergency_stop"]),
});

const MouseActionSchema = z.union([
  z.object({ kind: z.literal("move"), x: z.number().int().nonnegative(), y: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("click"), x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), button: z.enum(["left", "right", "middle"]), clickCount: z.union([z.literal(1), z.literal(2)]) }),
  z.object({ kind: z.literal("drag"), fromX: z.number().int().nonnegative(), fromY: z.number().int().nonnegative(), toX: z.number().int().nonnegative(), toY: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("scroll"), deltaX: z.number().int(), deltaY: z.number().int() }),
]);

const KeyboardActionSchema = z.union([
  z.object({ kind: z.literal("type"), text: z.string().min(1).max(10_000) }),
  z.object({ kind: z.literal("key"), key: z.string().min(1).max(100), modifiers: z.array(z.enum(["ctrl", "alt", "shift", "meta"])).max(4).optional() }),
]);

const InputSchema = z.union([
  z.object({ type: z.literal("mouse"), action: MouseActionSchema }),
  z.object({ type: z.literal("keyboard"), action: KeyboardActionSchema }),
]);

const RecordingSchema = z.object({
  grantId: z.string().trim().min(1).max(160),
  consentConfirmed: z.literal(true),
  reason: z.string().trim().max(500).optional(),
});

const SensitiveProtectionSchema = z.object({
  grantId: z.string().min(1),
  enabled: z.boolean(),
});

computeViewportRouter.post("/sessions/:sessionId/viewport-grants", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = CreateGrantSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const result = await createComputeViewportGrant(userId, req.params.sessionId, parsed.data);
    res.status(result.deduplicated ? 200 : 201).json(serialize({ success: true, grant: sanitizeComputeViewportGrant(result.grant), deduplicated: result.deduplicated }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/viewport-grants/:grantId/connect", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const result = await connectComputeViewportGrant(userId, req.params.grantId);
    res.json(serialize({
      success: true,
      grant: sanitizeComputeViewportGrant(result.grant),
      connectionTicket: result.connectionTicket,
      connectionTicketExpiresAt: result.connectionTicketExpiresAt,
      transport: result.transport,
    }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/viewport-grants/:grantId/disconnect", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const grant = await disconnectComputeViewportGrant(userId, req.params.grantId);
    res.json(serialize({ success: true, grant: sanitizeComputeViewportGrant(grant), backgroundExecutionTerminated: false }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/viewport-grants/:grantId/revoke", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const grant = await revokeComputeViewportGrant(userId, req.params.grantId);
    res.json(serialize({ success: true, grant: sanitizeComputeViewportGrant(grant) }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.get("/sessions", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const businessId = req.query.businessId == null ? undefined : Number(req.query.businessId);
  if (businessId != null && !Number.isInteger(businessId)) { res.status(400).json({ error: "Invalid businessId" }); return; }
  try {
    const sessions = await listComputeViewportSessions(userId, businessId);
    res.json(serialize({ success: true, sessions, activeComputerSelection: "client selects one owned sessionId; no public streams are exposed" }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.get("/sessions/:sessionId/viewport-state", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const state = await getComputeViewportSessionState(userId, req.params.sessionId);
    res.json(serialize({ success: true, state }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/sessions/:sessionId/viewport-control", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = ControlSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const session = await arbitrateComputeViewportControl(userId, req.params.sessionId, parsed.data.grantId, parsed.data.operation);
    res.json(serialize({ success: true, session }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/sessions/:sessionId/sensitive-auth-protection", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = SensitiveProtectionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const session = await setComputeViewportSensitiveAuthProtection(userId, req.params.sessionId, parsed.data.grantId, parsed.data.enabled);
    res.json(serialize({ success: true, session }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/viewport-grants/:grantId/input", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = InputSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const result = await performComputeViewportInput(userId, req.params.grantId, parsed.data);
    res.json(serialize({ success: true, result }));
  } catch (error) { sendServiceError(res, error); }
});

computeViewportRouter.post("/sessions/:sessionId/viewport-recordings", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = RecordingSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const recording = await requestComputeViewportRecording(userId, req.params.sessionId, parsed.data.grantId, parsed.data);
    res.status(202).json(serialize({ success: true, recording }));
  } catch (error) { sendServiceError(res, error); }
});
