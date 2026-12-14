import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  appendDeviceSessionEvent,
  connectDeviceSession,
  createSharedConversation,
  disconnectDeviceSession,
  getDeviceEventReplay,
  getSharedConversation,
  interruptDeviceSession,
  listDevices,
  listSharedConversations,
  registerDevice,
  revokeDevice,
  unrealAdapterHandshake,
} from "../lib/device-lifecycle";
import { DEVICE_SCOPES, DEVICE_SURFACES } from "../lib/device-lifecycle";
import { LIVE_VOICES } from "../lib/ash-live/protocol";

const router: IRouter = Router();
const jsonObject = z.record(z.string(), z.unknown());
const idempotencySchema = z.string().trim().min(4).max(200);
const publicIdSchema = z.string().trim().min(4).max(240);
const pageSchema = z.string().trim().max(200).regex(/^\/[\w\-/]*$/).optional();

const deviceSchema = z.object({
  name: z.string().trim().min(2).max(200),
  surface: z.enum(DEVICE_SURFACES),
  scopes: z.array(z.enum(DEVICE_SCOPES)).min(1).max(DEVICE_SCOPES.length).optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const conversationSchema = z.object({
  title: z.string().trim().min(2).max(240),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const connectSchema = z.object({
  deviceId: publicIdSchema,
  conversationId: publicIdSchema,
  sessionId: publicIdSchema.optional(),
  surface: z.enum(DEVICE_SURFACES).optional(),
  page: pageSchema,
  speak: z.boolean().optional(),
  voice: z.enum(LIVE_VOICES).optional(),
  clientLastEventSeq: z.number().int().min(0).optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const appendEventSchema = z.object({
  eventType: z.enum(["user.text", "user.audio", "user.speech_start", "user.interrupt", "page.change", "desktop.control", "mobile.control", "unreal.cue", "session.clear"]),
  payload: jsonObject.optional(),
  turnId: z.string().trim().regex(/^[\w-]{1,64}$/).optional(),
  idempotencyKey: idempotencySchema,
});

const disconnectSchema = z.object({
  note: z.string().trim().max(1000).optional(),
  expectedReconnectCount: z.number().int().min(0).optional(),
  idempotencyKey: idempotencySchema,
});

const interruptSchema = z.object({
  turnId: z.string().trim().regex(/^[\w-]{1,64}$/).optional(),
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencySchema,
});

const revokeSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencySchema,
});

const unrealSchema = z.object({
  deviceId: publicIdSchema,
  conversationId: publicIdSchema,
  clientLastEventSeq: z.number().int().min(0).optional(),
  capabilities: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return null;
  }
  return parsed.data;
}

function sendServiceError(res: Response, result: unknown): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? 400).json({ error: row.error });
    return true;
  }
  return false;
}

function sendCreated(res: Response, result: unknown): void {
  const duplicate = result && typeof result === "object" && "duplicate" in result && result.duplicate === true;
  res.status(duplicate ? 200 : 201).json(serialize(result));
}

async function handle(req: import("express").Request, res: Response, work: (userId: number) => Promise<unknown>, created = false): Promise<void> {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await work(userId);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

async function handleBody<T>(req: import("express").Request, res: Response, schema: z.ZodType<T>, work: (userId: number, input: T) => Promise<unknown>, created = false): Promise<void> {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(schema, req.body, res);
  if (!input) return;
  const result = await work(userId, input);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

function queryString(req: import("express").Request, name: string): string | undefined {
  const value = req.query[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

router.post("/devices/register", async (req, res): Promise<void> => {
  await handleBody(req, res, deviceSchema, (userId, input) => registerDevice(userId, input), true);
});

router.get("/devices", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => listDevices(userId));
});

router.post("/devices/:deviceId/revoke", async (req, res): Promise<void> => {
  await handleBody(req, res, revokeSchema, (userId, input) => revokeDevice(userId, req.params.deviceId, input));
});

router.post("/devices/conversations", async (req, res): Promise<void> => {
  await handleBody(req, res, conversationSchema, (userId, input) => createSharedConversation(userId, input), true);
});

router.get("/devices/conversations", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => listSharedConversations(userId));
});

router.get("/devices/conversations/:conversationId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getSharedConversation(userId, req.params.conversationId, queryString(req, "deviceId")));
});

router.get("/devices/conversations/:conversationId/events", async (req, res): Promise<void> => {
  const afterSeq = typeof req.query.afterSeq === "string" ? Number(req.query.afterSeq) : 0;
  await handle(req, res, (userId) => getDeviceEventReplay(userId, req.params.conversationId, afterSeq, queryString(req, "deviceId")));
});

router.post("/devices/sessions", async (req, res): Promise<void> => {
  await handleBody(req, res, connectSchema, (userId, input) => connectDeviceSession(userId, input), true);
});

router.post("/devices/sessions/:sessionId/events", async (req, res): Promise<void> => {
  await handleBody(req, res, appendEventSchema, (userId, input) => appendDeviceSessionEvent(userId, req.params.sessionId, input), true);
});

router.post("/devices/sessions/:sessionId/disconnect", async (req, res): Promise<void> => {
  await handleBody(req, res, disconnectSchema, (userId, input) => disconnectDeviceSession(userId, req.params.sessionId, input));
});

router.post("/devices/sessions/:sessionId/interrupt", async (req, res): Promise<void> => {
  await handleBody(req, res, interruptSchema, (userId, input) => interruptDeviceSession(userId, req.params.sessionId, input));
});

router.post("/devices/unreal/adapter", async (req, res): Promise<void> => {
  await handleBody(req, res, unrealSchema, (userId, input) => unrealAdapterHandshake(userId, input), true);
});

export default router;
