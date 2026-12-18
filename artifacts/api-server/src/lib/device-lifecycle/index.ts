import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gt } from "drizzle-orm";
import {
  db,
  deviceConversations,
  deviceEvents,
  deviceIdentities,
  deviceSessions,
} from "@workspace/db";
import { AVATAR_STATES, EMOTIONS, FACIAL_EXPRESSIONS, GESTURES, LIVE_VOICES, MORPH_COMMANDS, SUPPORTED_VISEMES, VISUAL_FORMS, VISUAL_STATES, ASH_LIVE_PROTOCOL, DEFAULT_VOICE } from "../ash-live/protocol";
import { revokeControlArtifactsForDeviceTx } from "../device-control";
import { storedBusinessId, type FrozenBusinessContext } from "../business-context";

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

function serviceError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function hasUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; cause?: unknown };
  if (row.code === "23505") return true;
  return hasUniqueViolation(row.cause);
}

async function capture<T>(work: () => Promise<T>): Promise<T | { error: string; status: number }> {
  try {
    return await work();
  } catch (error) {
    const known = serviceError(error);
    if (known) return known;
    if (hasUniqueViolation(error)) return { error: "The operation conflicts with an existing record; retry with the same idempotency key or use a different key", status: 409 };
    return Promise.reject(error);
  }
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => stableNormalized(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export const DEVICE_SURFACES = ["live", "unreal", "desktop", "mobile", "web"] as const;
export const DEVICE_SCOPES = [
  "conversation.read",
  "conversation.write",
  "ash.live",
  "voice.input",
  "voice.output",
  "desktop.control",
  "mobile.control",
  "unreal.animation",
] as const;
const DEFAULT_DEVICE_SCOPES = ["conversation.read", "conversation.write", "ash.live"];
const CONTROL_EVENTS = new Set(["desktop.control", "mobile.control"]);
const WRITE_EVENTS = new Set([
  "user.text", "user.audio", "user.speech_start", "user.interrupt", "page.change", "desktop.control", "mobile.control", "unreal.cue", "session.clear",
]);
const MESSAGE_EVENTS = new Set(["user.text", "assistant.text"]);

type DeviceSurface = (typeof DEVICE_SURFACES)[number];

function normalizeSurface(value: string): DeviceSurface {
  const surface = value.trim().toLowerCase();
  if (!(DEVICE_SURFACES as readonly string[]).includes(surface)) fail(400, "surface must be live, unreal, desktop, mobile or web");
  return surface as DeviceSurface;
}

function normalizeScopes(value: unknown): string[] {
  const raw = value === undefined ? DEFAULT_DEVICE_SCOPES : arrayValue(value);
  const scopes = [...new Set(raw.map((scope) => String(scope).trim()).filter(Boolean))];
  if (!scopes.length) fail(400, "At least one device scope is required");
  const invalid = scopes.filter((scope) => !(DEVICE_SCOPES as readonly string[]).includes(scope));
  if (invalid.length) fail(400, `Unsupported device scope: ${invalid[0]}`);
  return scopes;
}

function scopesOf(device: any): string[] {
  return arrayValue(device?.scopes).map((scope) => String(scope));
}

function requireScope(device: any, scope: string): void {
  if (!scopesOf(device).includes(scope)) fail(403, `Device is missing required scope ${scope}`);
}

function normalizePage(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const page = String(value).trim();
  if (page.length > 200 || !/^\/[\w\-/]*$/.test(page)) fail(400, "page must be an application-relative path");
  return page;
}

function normalizeVoice(value: unknown): string {
  if (value === undefined || value === null || value === "") return DEFAULT_VOICE;
  const voice = String(value).trim();
  if (!(LIVE_VOICES as readonly string[]).includes(voice)) fail(400, "Unsupported live voice");
  return voice;
}

function normalizeSequence(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0;
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000_000) fail(400, "clientLastEventSeq must be a non-negative integer");
  return parsed;
}

function normalizeEventPayload(eventType: string, payload: unknown): Record<string, unknown> {
  const row = objectValue(payload);
  const payloadLimit = eventType === "assistant.text" ? 1_000_000 : 16_000;
  if (JSON.stringify(row).length > payloadLimit) fail(400, "Device event payload is too large");
  if (eventType === "user.text" || eventType === "assistant.text") {
    const text = typeof row.text === "string" ? row.text.trim() : "";
    const textLimit = eventType === "assistant.text" ? 500_000 : 8_000;
    if (!text || text.length > textLimit) fail(400, `${eventType} requires text between 1 and ${textLimit} characters`);
    return { ...row, text };
  }
  if (eventType === "user.audio") {
    const mimeType = typeof row.mimeType === "string" ? row.mimeType : "audio/webm";
    if (mimeType.length > 100) fail(400, "audio mimeType is too long");
    return { ...row, mimeType };
  }
  if (eventType === "page.change") {
    const page = normalizePage(row.page);
    if (!page) fail(400, "page.change requires an application-relative page");
    return { ...row, page };
  }
  if (CONTROL_EVENTS.has(eventType)) {
    const action = typeof row.action === "string" ? row.action.trim() : "";
    if (!action || action.length > 240) fail(400, `${eventType} requires an action up to 240 characters`);
    return { ...row, action };
  }
  if (eventType === "unreal.cue") {
    const emotion = typeof row.emotion === "string" ? row.emotion : "neutral";
    const gesture = typeof row.gesture === "string" ? row.gesture : "none";
    const state = typeof row.state === "string" ? row.state : "idle";
    const facialExpression = typeof row.facialExpression === "string" ? row.facialExpression : "neutral";
    if (!(EMOTIONS as readonly string[]).includes(emotion)) fail(400, "Unsupported Unreal emotion cue");
    if (!(GESTURES as readonly string[]).includes(gesture)) fail(400, "Unsupported Unreal gesture cue");
    if (!(VISUAL_STATES as readonly string[]).includes(state)) fail(400, "Unsupported Unreal visual state");
    if (!(FACIAL_EXPRESSIONS as readonly string[]).includes(facialExpression)) fail(400, "Unsupported Unreal facial expression cue");
    if (row.currentForm !== undefined && !(VISUAL_FORMS as readonly string[]).includes(String(row.currentForm))) fail(400, "Unsupported Unreal visual form cue");
    if (row.targetForm !== undefined && !(VISUAL_FORMS as readonly string[]).includes(String(row.targetForm))) fail(400, "Unsupported Unreal target visual form cue");
    if (row.morphCommand !== undefined && !(MORPH_COMMANDS as readonly string[]).includes(String(row.morphCommand))) fail(400, "Unsupported Unreal morph command cue");
    return { ...row, emotion, gesture, state, facialExpression };
  }
  return row;
}

function actorFor(eventType: string): string {
  if (eventType.startsWith("user.")) return "user";
  if (eventType.startsWith("assistant.") || eventType.startsWith("ash.")) return "assistant";
  if (eventType.startsWith("device.") || eventType.startsWith("desktop.") || eventType.startsWith("mobile.") || eventType.startsWith("unreal.")) return "device";
  return "system";
}

async function getDevice(userId: number, deviceId: string): Promise<any> {
  const rows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, deviceId), eq(deviceIdentities.userId, userId)));
  return rows[0] ?? null;
}

async function getConversation(userId: number, conversationId: string): Promise<any> {
  const rows = await db.select().from(deviceConversations).where(and(eq(deviceConversations.conversationId, conversationId), eq(deviceConversations.userId, userId)));
  return rows[0] ?? null;
}

async function getSession(userId: number, sessionId: string): Promise<any> {
  const rows = await db.select().from(deviceSessions).where(and(eq(deviceSessions.sessionId, sessionId), eq(deviceSessions.userId, userId)));
  return rows[0] ?? null;
}

function assertActiveDevice(device: any): void {
  if (!device) fail(404, "Device not found");
  if (device.status !== "active") fail(409, "Device has been revoked");
}

function assertActiveSession(session: any): void {
  if (!session) fail(404, "Device session not found");
  if (session.status !== "active") fail(409, `Device session is ${session.status}`);
}

export async function validateDeviceSessionWriteAccess(userId: number, sessionId: string) {
  return capture(async () => {
    const session = await getSession(userId, sessionId);
    assertActiveSession(session);
    const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.id, session.deviceDbId), eq(deviceIdentities.userId, userId)));
    const device = deviceRows[0];
    assertActiveDevice(device);
    requireScope(device, "conversation.write");
    return { session, device };
  });
}

export async function getDeviceSessionEventByIdempotencyKey(userId: number, sessionId: string, idempotencyKey: string) {
  return capture(async () => {
    const session = await getSession(userId, sessionId);
    if (!session) fail(404, "Device session not found");
    const rows = await db.select().from(deviceEvents).where(and(
      eq(deviceEvents.conversationDbId, session.conversationDbId),
      eq(deviceEvents.idempotencyKey, idempotencyKey),
    ));
    return { session, event: rows[0] ?? null };
  });
}

function eventFingerprint(eventType: string, actorRole: string, payload: unknown, turnId: string | null | undefined): string {
  return fingerprint({ eventType, actorRole, payload: objectValue(payload), turnId: turnId ?? null });
}

function messageHistory(stateJson: unknown): Array<Record<string, unknown>> {
  return arrayValue(objectValue(stateJson).messages).map((row) => objectValue(row)).filter((row) => typeof row.role === "string" && typeof row.content === "string");
}

async function appendEventTx(tx: any, input: {
  userId: number;
  conversationDbId: number;
  sessionDbId?: number | null;
  deviceDbId?: number | null;
  eventType: string;
  payload: Record<string, unknown>;
  turnId?: string | null;
  idempotencyKey: string;
}) {
  const conversationRows = await tx.select().from(deviceConversations).where(eq(deviceConversations.id, input.conversationDbId)).for("update");
  const conversation = conversationRows[0];
  if (!conversation) fail(404, "Shared conversation not found");
  const actorRole = actorFor(input.eventType);
  const payload = normalizeEventPayload(input.eventType, input.payload);
  const expectedFingerprint = eventFingerprint(input.eventType, actorRole, payload, input.turnId);
  const existingRows = await tx.select().from(deviceEvents).where(and(
    eq(deviceEvents.conversationDbId, input.conversationDbId),
    eq(deviceEvents.idempotencyKey, input.idempotencyKey),
  ));
  const existing = existingRows[0];
  if (existing) {
    const actualFingerprint = eventFingerprint(existing.eventType, existing.actorRole, existing.payload, existing.turnId);
    if (actualFingerprint !== expectedFingerprint) fail(409, "Device event idempotency key was already used with different event parameters");
    return { duplicate: true, event: existing, conversation };
  }

  const sequence = conversation.latestSequence + 1;
  const inserted = await tx.insert(deviceEvents).values({
    eventId: publicId("devt"),
    userId: input.userId,
    conversationDbId: input.conversationDbId,
    sessionDbId: input.sessionDbId ?? null,
    deviceDbId: input.deviceDbId ?? null,
    sequence,
    eventType: input.eventType,
    actorRole,
    payload,
    turnId: input.turnId ?? null,
    idempotencyKey: input.idempotencyKey,
  }).returning();
  if (!inserted[0]) fail(409, "Device event conflicts with an existing record");

  const state = objectValue(conversation.stateJson);
  let messages = messageHistory(state);
  if (MESSAGE_EVENTS.has(input.eventType)) {
    messages = [...messages, {
      role: input.eventType === "user.text" ? "user" : "assistant",
      content: String(payload.text),
      sequence,
      turnId: input.turnId ?? null,
      at: new Date().toISOString(),
    }].slice(-100);
  }
  if (input.eventType === "session.clear") messages = [];
  await tx.update(deviceConversations).set({
    latestSequence: sequence,
    stateJson: { ...state, messages },
    updatedAt: new Date(),
  }).where(eq(deviceConversations.id, conversation.id));
  if (input.sessionDbId) {
    await tx.update(deviceSessions).set({ lastEventSeq: sequence, updatedAt: new Date() }).where(eq(deviceSessions.id, input.sessionDbId));
  }
  return { duplicate: false, event: inserted[0], conversation: { ...conversation, latestSequence: sequence, stateJson: { ...state, messages } } };
}

async function replayEventsWith(executor: any, conversationDbId: number, afterSeq: number, limit = 200): Promise<any[]> {
  return executor.select().from(deviceEvents)
    .where(and(eq(deviceEvents.conversationDbId, conversationDbId), gt(deviceEvents.sequence, afterSeq)))
    .orderBy(asc(deviceEvents.sequence))
    .limit(limit);
}

async function replayEvents(conversationDbId: number, afterSeq: number, limit = 200): Promise<any[]> {
  return replayEventsWith(db, conversationDbId, afterSeq, limit);
}

export async function registerDevice(userId: number, input: {
  name: string;
  surface: string;
  scopes?: unknown;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const surface = normalizeSurface(input.surface);
    const scopes = normalizeScopes(input.scopes);
    const metadata = objectValue(input.metadata);
    const requestFingerprint = fingerprint({ name: input.name, surface, scopes, metadata });
    const values = {
      deviceId: publicId("dev"),
      userId,
      name: input.name,
      surface,
      status: "active",
      scopes,
      metadata: { ...metadata, requestFingerprint },
      idempotencyKey: input.idempotencyKey,
    };
    const inserted = await tx.insert(deviceIdentities).values(values).onConflictDoNothing().returning();
    if (inserted[0]) return { device: inserted[0], duplicate: false };
    const rows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.userId, userId), eq(deviceIdentities.idempotencyKey, input.idempotencyKey)));
    const existing = rows[0];
    if (!existing) fail(409, "Device registration conflicts with an existing record");
    if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Device registration idempotency key was already used with different parameters");
    return { device: existing, duplicate: true };
  }));
}

export async function listDevices(userId: number) {
  return capture(async () => {
    const devices = await db.select().from(deviceIdentities).where(eq(deviceIdentities.userId, userId));
    return { devices };
  });
}

export async function createSharedConversation(userId: number, input: {
  title: string;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const metadata = objectValue(input.metadata);
    const requestFingerprint = fingerprint({ title: input.title, metadata });
    const inserted = await tx.insert(deviceConversations).values({
      conversationId: publicId("dconv"),
      userId,
      title: input.title,
      status: "active",
      stateJson: { messages: [], settings: {} },
      latestSequence: 0,
      metadata: { ...metadata, requestFingerprint },
      idempotencyKey: input.idempotencyKey,
    }).onConflictDoNothing().returning();
    if (inserted[0]) return { conversation: inserted[0], duplicate: false };
    const rows = await tx.select().from(deviceConversations).where(and(eq(deviceConversations.userId, userId), eq(deviceConversations.idempotencyKey, input.idempotencyKey)));
    const existing = rows[0];
    if (!existing) fail(409, "Shared conversation conflicts with an existing record");
    if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Shared conversation idempotency key was already used with different parameters");
    return { conversation: existing, duplicate: true };
  }));
}

export async function listSharedConversations(userId: number) {
  return capture(async () => {
    const conversations = await db.select().from(deviceConversations).where(eq(deviceConversations.userId, userId));
    return { conversations };
  });
}

export async function getSharedConversation(userId: number, conversationId: string, deviceId?: string) {
  return capture(async () => {
    const conversation = await getConversation(userId, conversationId);
    if (!conversation) fail(404, "Shared conversation not found");
    if (deviceId) {
      const device = await getDevice(userId, deviceId);
      assertActiveDevice(device);
      requireScope(device, "conversation.read");
    }
    return { conversation, messages: messageHistory(conversation.stateJson), latestSequence: conversation.latestSequence };
  });
}

export async function getDeviceEventReplay(userId: number, conversationId: string, afterSeqInput: unknown, deviceId?: string) {
  return capture(async () => {
    const conversation = await getConversation(userId, conversationId);
    if (!conversation) fail(404, "Shared conversation not found");
    if (deviceId) {
      const device = await getDevice(userId, deviceId);
      assertActiveDevice(device);
      requireScope(device, "conversation.read");
    }
    const afterSeq = normalizeSequence(afterSeqInput ?? 0);
    const events = await replayEvents(conversation.id, afterSeq);
    return { conversation, events, latestSequence: conversation.latestSequence, replayComplete: events.length < 200 };
  });
}

function connectFingerprint(input: {
  deviceId: string;
  conversationId: string;
  sessionId?: string;
  surface: DeviceSurface;
  page: string | null;
  speak: boolean;
  voice: string;
  metadata: Record<string, unknown>;
}): string {
  return fingerprint(input);
}

async function connectDeviceSessionTx(tx: any, userId: number, input: {
  deviceId: string;
  conversationId: string;
  sessionId?: string;
  surface?: string;
  page?: string | null;
  speak?: boolean;
  voice?: string;
  clientLastEventSeq?: number;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  const deviceRows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, input.deviceId), eq(deviceIdentities.userId, userId))).for("update");
  const device = deviceRows[0];
  assertActiveDevice(device);
  requireScope(device, "conversation.write");
  requireScope(device, "conversation.read");
  requireScope(device, "ash.live");
  const conversationRows = await tx.select().from(deviceConversations).where(and(eq(deviceConversations.conversationId, input.conversationId), eq(deviceConversations.userId, userId))).for("update");
  const conversation = conversationRows[0];
  if (!conversation) fail(404, "Shared conversation not found");
  if (conversation.status !== "active") fail(409, `Shared conversation is ${conversation.status}`);
  const surface = input.surface ? normalizeSurface(input.surface) : device.surface;
  if (surface !== device.surface) fail(400, "Session surface must match the registered device surface");
  const page = normalizePage(input.page);
  const speak = input.speak ?? false;
  const voice = normalizeVoice(input.voice);
  if (speak) requireScope(device, "voice.output");
  const metadata = objectValue(input.metadata);
  const requestFingerprint = connectFingerprint({
    deviceId: input.deviceId,
    conversationId: input.conversationId,
    sessionId: input.sessionId,
    surface,
    page,
    speak,
    voice,
    metadata,
  });
  const afterSeq = normalizeSequence(input.clientLastEventSeq ?? 0);

  let session: any = null;
  let duplicate = false;
  let reconnected = false;
  if (input.sessionId) {
    const rows = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.sessionId, input.sessionId), eq(deviceSessions.userId, userId))).for("update");
    session = rows[0];
    if (!session) fail(404, "Device session not found");
    if (session.deviceDbId !== device.id || session.conversationDbId !== conversation.id) fail(409, "Device session does not belong to the supplied device and conversation");
    if (session.status === "revoked") fail(409, "Device session has been revoked");
    if (!objectValue(session.metadata).requestFingerprint) fail(409, "Device session is missing its original request fingerprint");
    const existingReconnect = objectValue(objectValue(objectValue(session.metadata).reconnects)[input.idempotencyKey]);
    if (Object.keys(existingReconnect).length) {
      if (existingReconnect.requestFingerprint !== requestFingerprint) fail(409, "Device reconnect idempotency key was already used with different parameters");
      duplicate = true;
    }
    reconnected = true;
  } else {
    const existingRows = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.userId, userId), eq(deviceSessions.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Device session idempotency key was already used with different parameters");
      session = existing;
      duplicate = true;
    } else {
      const inserted = await tx.insert(deviceSessions).values({
        sessionId: publicId("dses"),
        userId,
        deviceDbId: device.id,
        conversationDbId: conversation.id,
        surface,
        page,
        speak,
        voice,
        status: "active",
        idempotencyKey: input.idempotencyKey,
        metadata: { ...metadata, requestFingerprint },
      }).onConflictDoNothing().returning();
      session = inserted[0];
      if (!session) {
        const conflictRows = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.userId, userId), eq(deviceSessions.idempotencyKey, input.idempotencyKey)));
        session = conflictRows[0];
        if (!session) fail(409, "Device session conflicts with an existing record");
        if (objectValue(session.metadata).requestFingerprint !== requestFingerprint) fail(409, "Device session idempotency key was already used with different parameters");
        duplicate = true;
      }
    }
  }

  if (!duplicate) {
    const eventType = reconnected ? "session.reconnect" : "session.start";
    const eventResult = await appendEventTx(tx, {
      userId,
      conversationDbId: conversation.id,
      sessionDbId: session.id,
      deviceDbId: device.id,
      eventType,
      payload: { surface, page, speak, voice, reconnectCount: reconnected ? session.reconnectCount + 1 : session.reconnectCount },
      idempotencyKey: `${input.idempotencyKey}:${eventType}:${session.sessionId}`,
    });
    const updates: Record<string, unknown> = {
      status: "active",
      disconnectedAt: null,
      updatedAt: new Date(),
    };
    const nextMetadata: Record<string, unknown> = {
      ...objectValue(session.metadata),
      lastConnectEventId: eventResult.event.eventId,
    };
    if (reconnected) {
      updates.reconnectCount = session.reconnectCount + 1;
      updates.page = page;
      updates.speak = speak;
      updates.voice = voice;
      nextMetadata.reconnects = {
        ...objectValue(objectValue(session.metadata).reconnects),
        [input.idempotencyKey]: { requestFingerprint, completedAt: new Date().toISOString() },
      };
    }
    updates.metadata = nextMetadata;
    const updated = await tx.update(deviceSessions).set(updates).where(eq(deviceSessions.id, session.id)).returning();
    session = updated[0] ?? session;
    return {
      session,
      device,
      conversation,
      duplicate: false,
      reconnected,
      event: eventResult.event,
      events: await replayEventsWith(tx, conversation.id, afterSeq),
      latestSequence: objectValue(eventResult.conversation).latestSequence ?? conversation.latestSequence,
    };
  }

  const connectEventRows = objectValue(session.metadata).lastConnectEventId
    ? await tx.select().from(deviceEvents).where(eq(deviceEvents.eventId, String(objectValue(session.metadata).lastConnectEventId)))
    : [];
  return {
    session,
    device,
    conversation,
    duplicate: true,
    reconnected,
    event: connectEventRows[0] ?? undefined,
    events: await replayEventsWith(tx, conversation.id, afterSeq),
    latestSequence: conversation.latestSequence,
  };
}

export async function connectDeviceSession(userId: number, input: Parameters<typeof connectDeviceSessionTx>[2]) {
  return capture(async () => db.transaction(async (tx) => connectDeviceSessionTx(tx, userId, input)));
}

function enforceEventScope(device: any, eventType: string): void {
  if (!WRITE_EVENTS.has(eventType) && eventType !== "assistant.text") fail(400, "Unsupported device event type");
  if (eventType === "user.audio" || eventType === "user.speech_start") requireScope(device, "voice.input");
  if (eventType === "desktop.control") requireScope(device, "desktop.control");
  if (eventType === "mobile.control") requireScope(device, "mobile.control");
  if (eventType === "unreal.cue") requireScope(device, "unreal.animation");
  requireScope(device, "conversation.write");
}

async function lockSessionGraph(tx: any, userId: number, sessionId: string): Promise<{ session: any; device: any; conversation: any }> {
  const initialRows = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.sessionId, sessionId), eq(deviceSessions.userId, userId)));
  const initial = initialRows[0];
  if (!initial) fail(404, "Device session not found");
  const deviceRows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.id, initial.deviceDbId), eq(deviceIdentities.userId, userId))).for("update");
  const device = deviceRows[0];
  if (!device) fail(409, "Device session device is missing");
  const conversationRows = await tx.select().from(deviceConversations).where(and(eq(deviceConversations.id, initial.conversationDbId), eq(deviceConversations.userId, userId))).for("update");
  const conversation = conversationRows[0];
  if (!conversation) fail(409, "Device session conversation is missing");
  const sessionRows = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.sessionId, sessionId), eq(deviceSessions.userId, userId))).for("update");
  const session = sessionRows[0];
  if (!session) fail(404, "Device session not found");
  if (session.deviceDbId !== initial.deviceDbId || session.conversationDbId !== initial.conversationDbId) fail(409, "Device session linkage changed while locking");
  return { session, device, conversation };
}

async function appendSessionEventTx(tx: any, userId: number, sessionId: string, input: {
  eventType: string;
  payload?: Record<string, unknown>;
  turnId?: string;
  idempotencyKey: string;
}) {
  const { session, device } = await lockSessionGraph(tx, userId, sessionId);
  assertActiveSession(session);
  assertActiveDevice(device);
  enforceEventScope(device, input.eventType);
  const result = await appendEventTx(tx, {
    userId,
    conversationDbId: session.conversationDbId,
    sessionDbId: session.id,
    deviceDbId: device.id,
    eventType: input.eventType,
    payload: objectValue(input.payload),
    turnId: input.turnId ?? null,
    idempotencyKey: input.idempotencyKey,
  });
  return { ...result, session, device };
}

export async function appendDeviceSessionEvent(userId: number, sessionId: string, input: Parameters<typeof appendSessionEventTx>[3]) {
  return capture(async () => db.transaction(async (tx) => appendSessionEventTx(tx, userId, sessionId, input)));
}

function actionMap(row: any, name: string, idempotencyKey?: string): Record<string, unknown> {
  const action = objectValue(objectValue(objectValue(row.metadata).actions)[name]);
  if (idempotencyKey !== undefined) return objectValue(action[idempotencyKey]);
  return action;
}

async function sessionActionTx(tx: any, userId: number, sessionId: string, action: "disconnect" | "interrupt", input: {
  note?: string;
  turnId?: string;
  reason?: string;
  expectedReconnectCount?: number;
  idempotencyKey: string;
}) {
  const { session, device } = await lockSessionGraph(tx, userId, sessionId);
  const requestFingerprint = fingerprint({
    note: input.note ?? null,
    turnId: input.turnId ?? null,
    reason: input.reason ?? null,
    ...(input.expectedReconnectCount === undefined ? {} : { expectedReconnectCount: input.expectedReconnectCount }),
  });
  const existing = actionMap(session, action, input.idempotencyKey);
  if (Object.keys(existing).length) {
    if (existing.requestFingerprint !== requestFingerprint) fail(409, `Device session ${action} idempotency key was already used with different parameters`);
    return { duplicate: true, session, device };
  }
  if (action === "disconnect") {
    if (!["active", "revoked"].includes(session.status)) fail(409, `Cannot disconnect a ${session.status} device session`);
    if (input.expectedReconnectCount !== undefined && session.reconnectCount !== input.expectedReconnectCount) fail(409, "Device session changed after disconnect was requested");
  } else {
    assertActiveSession(session);
    assertActiveDevice(device);
    requireScope(device, "conversation.write");
  }
  const existingActions = objectValue(objectValue(session.metadata).actions);
  const actionEntries = objectValue(existingActions[action]);
  const actions = {
    ...existingActions,
    [action]: {
      ...actionEntries,
      [input.idempotencyKey]: { requestFingerprint, idempotencyKey: input.idempotencyKey, completedAt: new Date().toISOString() },
    },
  };
  const metadata = { ...objectValue(session.metadata), actions };
  let event = null;
  if (device.status === "active") {
    const eventResult = await appendEventTx(tx, {
      userId,
      conversationDbId: session.conversationDbId,
      sessionDbId: session.id,
      deviceDbId: device.id,
      eventType: action === "disconnect" ? "session.disconnect" : "user.interrupt",
      payload: action === "disconnect" ? { note: input.note ?? null } : { turnId: input.turnId ?? null, reason: input.reason ?? null },
      turnId: input.turnId ?? null,
      idempotencyKey: `${input.idempotencyKey}:${action}:${session.sessionId}`,
    });
    event = eventResult.event;
  }
  const updates: Record<string, unknown> = { metadata, updatedAt: new Date() };
  if (action === "disconnect" && session.status !== "revoked") {
    updates.status = "disconnected";
    updates.disconnectedAt = new Date();
  }
  const updated = await tx.update(deviceSessions).set(updates).where(eq(deviceSessions.id, session.id)).returning();
  return { duplicate: false, session: updated[0] ?? session, device, event };
}

export async function disconnectDeviceSession(userId: number, sessionId: string, input: { note?: string; expectedReconnectCount?: number; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => sessionActionTx(tx, userId, sessionId, "disconnect", input)));
}

export async function interruptDeviceSession(userId: number, sessionId: string, input: { turnId?: string; reason?: string; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => sessionActionTx(tx, userId, sessionId, "interrupt", input)));
}

export async function revokeDevice(userId: number, deviceId: string, input: { reason?: string; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, deviceId), eq(deviceIdentities.userId, userId))).for("update");
    const device = rows[0];
    if (!device) fail(404, "Device not found");
    const requestFingerprint = fingerprint({ reason: input.reason ?? null });
    const existing = actionMap(device, "revoke");
    if (Object.keys(existing).length) {
      if (existing.requestFingerprint !== requestFingerprint) fail(409, "Device revocation idempotency key was already used with different parameters");
      return { duplicate: true, device };
    }
    const actions = { ...objectValue(objectValue(device.metadata).actions), revoke: { requestFingerprint, idempotencyKey: input.idempotencyKey, completedAt: new Date().toISOString() } };
    const activeSessions = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.deviceDbId, device.id), eq(deviceSessions.status, "active")));
    for (const session of activeSessions) {
      await appendEventTx(tx, {
        userId,
        conversationDbId: session.conversationDbId,
        sessionDbId: session.id,
        deviceDbId: device.id,
        eventType: "device.revoked",
        payload: { deviceId: device.deviceId, reason: input.reason ?? null },
        idempotencyKey: `${input.idempotencyKey}:device.revoked:${session.sessionId}`,
      });
    }
    const updated = await tx.update(deviceIdentities).set({
      status: "revoked",
      revokedAt: new Date(),
      metadata: { ...objectValue(device.metadata), actions },
      updatedAt: new Date(),
    }).where(eq(deviceIdentities.id, device.id)).returning();
    await revokeControlArtifactsForDeviceTx(tx, userId, device.id, input.reason);
    await tx.update(deviceSessions).set({ status: "revoked", disconnectedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(deviceSessions.deviceDbId, device.id), eq(deviceSessions.status, "active")));
    return { duplicate: false, device: updated[0] ?? device };
  }));
}

export async function unrealAdapterHandshake(userId: number, input: {
  deviceId: string;
  conversationId: string;
  clientLastEventSeq?: number;
  capabilities?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const deviceRows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, input.deviceId), eq(deviceIdentities.userId, userId)));
    const device = deviceRows[0];
    assertActiveDevice(device);
    if (device.surface !== "unreal") fail(400, "Unreal adapter requires a device registered with surface unreal");
    requireScope(device, "unreal.animation");
    const connected = await connectDeviceSessionTx(tx, userId, {
      deviceId: input.deviceId,
      conversationId: input.conversationId,
      surface: "unreal",
      speak: false,
      clientLastEventSeq: input.clientLastEventSeq,
      metadata: { adapter: "unreal", capabilities: objectValue(input.capabilities) },
      idempotencyKey: `unreal-adapter:${input.idempotencyKey}`,
    });
    return {
      ...connected,
      adapter: {
        protocol: ASH_LIVE_PROTOCOL,
        surface: "unreal",
        transport: "ash-live.v1",
        cueVocabulary: {
          states: AVATAR_STATES,
          visualStates: VISUAL_STATES,
          emotions: EMOTIONS,
          facialExpressions: FACIAL_EXPRESSIONS,
          gestures: GESTURES,
          voices: LIVE_VOICES,
          visemes: SUPPORTED_VISEMES,
          visualForms: VISUAL_FORMS,
          morphCommands: MORPH_COMMANDS,
        },
        capabilities: objectValue(input.capabilities),
        signedNativeReleaseAvailable: false,
        realUnrealAssetsVerified: false,
      },
    };
  }));
}


/** Atomically binds an active live device session's shared conversation to a verified business context. */
export async function bindLiveDeviceConversationBusiness(
  userId: number,
  sessionId: string,
  businessContext: FrozenBusinessContext,
): Promise<"bound" | "same" | "conflict" | "invalid"> {
  return db.transaction(async (tx) => {
    const { session, device, conversation } = await lockSessionGraph(tx, userId, sessionId);
    if (session.status !== "active" || device.status !== "active" || conversation.status !== "active") return "invalid";
    const metadata = objectValue(conversation.metadata);
    const existing = storedBusinessId(metadata["businessContext"]);
    if (existing != null) return existing === businessContext.businessId ? "same" : "conflict";
    await tx.update(deviceConversations)
      .set({ metadata: { ...metadata, businessContext }, updatedAt: new Date() })
      .where(eq(deviceConversations.id, conversation.id));
    return "bound";
  });
}

export async function validateLiveDeviceSession(userId: number, sessionId: string): Promise<{
  session: any;
  device: any;
  conversation: any;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
} | null> {
  const session = await getSession(userId, sessionId);
  if (!session || session.status !== "active") return null;
  const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.id, session.deviceDbId), eq(deviceIdentities.userId, userId)));
  const device = deviceRows[0];
  if (!device || device.status !== "active" || !scopesOf(device).includes("ash.live") || !scopesOf(device).includes("conversation.write") || !scopesOf(device).includes("conversation.read")) return null;
  if (session.speak && !scopesOf(device).includes("voice.output")) return null;
  const conversationRows = await db.select().from(deviceConversations).where(and(eq(deviceConversations.id, session.conversationDbId), eq(deviceConversations.userId, userId)));
  const conversation = conversationRows[0];
  if (!conversation || conversation.status !== "active") return null;
  const messages = messageHistory(conversation.stateJson).slice(-20).map((row) => ({
    role: row.role === "assistant" ? "assistant" as const : "user" as const,
    content: String(row.content),
  }));
  return { session, device, conversation, messages };
}

export async function recordLiveDeviceEvent(userId: number, sessionId: string, input: {
  eventType: "user.text" | "assistant.text" | "user.audio" | "user.interrupt" | "user.speech_start" | "page.change" | "session.clear";
  payload: Record<string, unknown>;
  turnId?: string;
  idempotencyKey: string;
}) {
  return appendDeviceSessionEvent(userId, sessionId, input);
}
