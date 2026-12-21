// Project NEXUS Phase 7 viewport backend contracts and control arbitration.
// This module never fabricates desktop frames. It records authenticated grant,
// connection, control, protection and recording-reference state only; provider
// streaming auth material remains encrypted server-side and is used only by
// the server-controlled streaming proxy.
import { createHash, randomUUID, timingSafeEqual } from "crypto";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { z } from "zod/v4";
import {
  computeSessionEventsTable,
  computeSessionsTable,
  computeViewportEventsTable,
  computeViewportGrantsTable,
  computeViewportRecordingsTable,
  db,
  type ComputeSession,
  type ComputeViewportEvent,
  type ComputeViewportGrant,
  type ComputeViewportRecording,
} from "@workspace/db";
import { encrypt } from "../crypto";
import type { ComputeKeyboardAction, ComputeMouseAction, ComputeProviderGateway, ComputeProviderReference } from "./contracts";
import { createComputeProvider } from "./provider-gateway";
import { ComputeProviderError, sanitizeComputeProviderError } from "./errors";
import { executeComputeAction, listComputeSessionActions, redactSecretPatterns } from "./control";
import { lifecycleComputeSession } from "./orchestrator";
import { ComputeSessionError, getComputeSessionForUser, listComputeSessionsForUser, recordComputeEvent } from "./sessions";
import { assertComputePermission, effectiveComputePermissions } from "./security";
import { COMPUTE_VIEWPORT_PROXY_PATH_PREFIX, COMPUTE_VIEWPORT_PROXY_PROTOCOL, COMPUTE_VIEWPORT_PROXY_TRANSPORT } from "./viewport-proxy-contract";

export const COMPUTE_VIEWPORT_VERSION = "nexus-compute-viewport/v1";
const DEFAULT_GRANT_SECONDS = 300;
const MAX_GRANT_SECONDS = 900;
const CONNECTION_TICKET_SECONDS = 60;

export class ComputeViewportError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = "compute_viewport_error") {
    super(message);
    this.name = "ComputeViewportError";
  }
}

const mouseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), x: z.number().int().nonnegative(), y: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("click"), x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), button: z.enum(["left", "right", "middle"]), clickCount: z.union([z.literal(1), z.literal(2)]) }),
  z.object({ kind: z.literal("drag"), fromX: z.number().int().nonnegative(), fromY: z.number().int().nonnegative(), toX: z.number().int().nonnegative(), toY: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("scroll"), deltaX: z.number().int(), deltaY: z.number().int() }),
]);
const keyboardSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("type"), text: z.string().min(1).max(10_000) }),
  z.object({ kind: z.literal("key"), key: z.string().min(1).max(100), modifiers: z.array(z.enum(["ctrl", "alt", "shift", "meta"])).max(4).optional() }),
]);
const viewportInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("mouse"), action: mouseSchema }),
  z.object({ type: z.literal("keyboard"), action: keyboardSchema }),
]);

export interface ComputeViewportDeps {
  provider?: ComputeProviderGateway & { getDesktopStreamAuthMaterial?: (streamId: string) => string | null };
  now?: () => Date;
}

export interface CreateComputeViewportGrantInput {
  mode: "read_only" | "interactive";
  clientInstanceId: string;
  expiresInSeconds?: number;
  idempotencyKey: string;
}

function now(deps: ComputeViewportDeps): Date {
  return deps.now?.() ?? new Date();
}

function defaultProvider(): ComputeViewportDeps["provider"] & ComputeProviderGateway {
  return createComputeProvider() as ComputeViewportDeps["provider"] & ComputeProviderGateway;
}

function providerReference(session: ComputeSession): ComputeProviderReference {
  if (!session.providerId || !session.providerComputerId) {
    throw new ComputeViewportError("compute session is not provisioned; no authentic desktop stream exists", 409, "not_provisioned");
  }
  return {
    providerId: session.providerId,
    providerComputerId: session.providerComputerId,
    providerState: session.providerState ?? "unknown",
    metadata: (session.providerReference ?? {}) as Record<string, unknown>,
  };
}

function validateGrantInput(input: CreateComputeViewportGrantInput): void {
  if (!["read_only", "interactive"].includes(input.mode)) throw new ComputeViewportError("viewport mode must be read_only or interactive", 400, "invalid_mode");
  if (!/^[A-Za-z0-9][\w.-]{0,119}$/.test(input.clientInstanceId)) throw new ComputeViewportError("clientInstanceId is invalid", 400, "invalid_client_instance");
  if (!/^[\w:.-]{4,200}$/.test(input.idempotencyKey)) throw new ComputeViewportError("idempotencyKey is required and must be bounded", 400, "invalid_idempotency_key");
  const seconds = input.expiresInSeconds ?? DEFAULT_GRANT_SECONDS;
  if (!Number.isInteger(seconds) || seconds < 30 || seconds > MAX_GRANT_SECONDS) throw new ComputeViewportError("viewport grant expiry must be between 30 and 900 seconds", 400, "invalid_expiry");
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sanitizeComputeViewportGrant(grant: ComputeViewportGrant): Record<string, unknown> {
  return {
    grantId: grant.grantId,
    sessionDbId: grant.sessionDbId,
    businessId: grant.businessId,
    mode: grant.mode,
    status: grant.status,
    connectionState: grant.connectionState,
    clientInstanceId: grant.clientInstanceId,
    stream: grant.streamId ? {
      streamId: grant.streamId,
      protocol: grant.streamProtocol,
      urlExposedToClient: false,
      expiresAt: grant.streamExpiresAt?.toISOString() ?? null,
      transport: COMPUTE_VIEWPORT_PROXY_TRANSPORT,
      providerStreamUrlAndAuthMaterialServerHeld: true,
      providerAuthMaterialExposed: false,
      controlArbitrationRequired: true,
    } : null,
    grantExpiresAt: grant.grantExpiresAt.toISOString(),
    reconnectCount: grant.reconnectCount,
    lastConnectedAt: grant.lastConnectedAt?.toISOString() ?? null,
    lastDisconnectedAt: grant.lastDisconnectedAt?.toISOString() ?? null,
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    createdAt: grant.createdAt.toISOString(),
    updatedAt: grant.updatedAt.toISOString(),
  };
}

function sanitizeEvidenceValue(key: string, value: unknown): unknown {
  if (/key|token|secret|password|credential/i.test(key)) return "[redacted]";
  if (typeof value === "string") return redactSecretPatterns(value).slice(0, 1000);
  if (Array.isArray(value)) return value.map((entry) => sanitizeEvidenceValue("", entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, entry]) => [childKey, sanitizeEvidenceValue(childKey, entry)]));
  }
  return value;
}

function sanitizeViewportEvent(event: ComputeViewportEvent): Record<string, unknown> {
  return {
    eventType: event.eventType,
    actor: event.actor,
    message: redactSecretPatterns(event.message).slice(0, 1000),
    payload: sanitizeEvidenceValue("", event.payload),
    createdAt: event.createdAt.toISOString(),
  };
}

function sanitizeRecording(recording: ComputeViewportRecording): Record<string, unknown> {
  return {
    recordingId: recording.recordingId,
    status: recording.status,
    artifactReference: recording.artifactReference,
    failureReason: recording.failureReason,
    replayAvailable: Boolean(recording.artifactReference),
    startedAt: recording.startedAt?.toISOString() ?? null,
    endedAt: recording.endedAt?.toISOString() ?? null,
    createdAt: recording.createdAt.toISOString(),
  };
}

async function recordViewportEvent(sessionDbId: number, grantDbId: number | null, eventType: string, message: string, payload: Record<string, unknown> = {}, actor = "system", alsoComputeEvent = true): Promise<void> {
  await db.insert(computeViewportEventsTable).values({ sessionDbId, grantDbId, eventType, actor, message: message.slice(0, 1000), payload });
  if (alsoComputeEvent) await recordComputeEvent(sessionDbId, `viewport_${eventType}`, message, payload, actor);
}

async function expireGrantIfNeeded(grant: ComputeViewportGrant, deps: ComputeViewportDeps): Promise<ComputeViewportGrant> {
  if (grant.status !== "active" || grant.grantExpiresAt.getTime() > now(deps).getTime()) return grant;
  const [updated] = await db.update(computeViewportGrantsTable).set({
    status: "expired",
    connectionTicketHash: null,
    connectionTicketExpiresAt: null,
    encryptedStreamAuthMaterial: null,
    updatedAt: now(deps),
  }).where(and(eq(computeViewportGrantsTable.id, grant.id), eq(computeViewportGrantsTable.status, "active"))).returning();
  if (updated) await recordViewportEvent(updated.sessionDbId, updated.id, "grant_expired", "Viewport grant expired", {}, "system");
  return updated ?? { ...grant, status: "expired" };
}

async function getGrantForUser(userId: number, grantId: string, deps: ComputeViewportDeps): Promise<ComputeViewportGrant> {
  const [grant] = await db.select().from(computeViewportGrantsTable)
    .where(and(eq(computeViewportGrantsTable.grantId, grantId), eq(computeViewportGrantsTable.userId, userId)))
    .limit(1);
  if (!grant) throw new ComputeViewportError("Viewport grant not found", 404, "not_found");
  return expireGrantIfNeeded(grant, deps);
}

async function requireActiveGrant(userId: number, grantId: string, deps: ComputeViewportDeps): Promise<ComputeViewportGrant> {
  const grant = await getGrantForUser(userId, grantId, deps);
  if (grant.status !== "active") throw new ComputeViewportError(`viewport grant is ${grant.status}`, 403, "grant_inactive");
  return grant;
}

export async function createComputeViewportGrant(userId: number, sessionId: string, input: CreateComputeViewportGrantInput, deps: ComputeViewportDeps = {}): Promise<{ grant: ComputeViewportGrant; deduplicated: boolean }> {
  validateGrantInput(input);
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) throw new ComputeViewportError("Compute session not found", 404, "not_found");
  await assertComputePermission(userId, input.mode === "interactive" ? "compute.session.control" : "compute.session.view", { businessId: session.businessId, workspaceId: session.workspaceId });
  const [existing] = await db.select().from(computeViewportGrantsTable)
    .where(and(
      eq(computeViewportGrantsTable.sessionDbId, session.id),
      eq(computeViewportGrantsTable.userId, userId),
      eq(computeViewportGrantsTable.idempotencyKey, input.idempotencyKey),
    )).limit(1);
  if (existing) return { grant: existing, deduplicated: true };
  if (!["ready", "idle", "executing"].includes(session.state)) {
    throw new ComputeViewportError(`compute session must be ready, idle or executing before viewport streaming; current state is ${session.state}`, 409, "not_ready");
  }
  if (session.viewportState === "emergency_stopped") throw new ComputeViewportError("compute viewport is emergency stopped", 409, "emergency_stopped");
  if (session.sensitiveAuthProtected) throw new ComputeViewportError("sensitive authentication protection is active; viewport capture is suspended", 403, "sensitive_auth_protected");

  const provider = deps.provider ?? defaultProvider();
  const capabilities = await provider.capabilities();
  if (capabilities.operations.desktop_stream !== "supported") {
    throw new ComputeViewportError(`provider desktop streaming is ${capabilities.operations.desktop_stream ?? "not reported"}; no stream was fabricated`, 409, "stream_unsupported");
  }
  const seconds = input.expiresInSeconds ?? DEFAULT_GRANT_SECONDS;
  const descriptor = await provider.createDesktopStream(providerReference(session), {
    readOnly: input.mode === "read_only",
    expiresInSeconds: seconds,
  });
  const authMaterial = provider.getDesktopStreamAuthMaterial?.(descriptor.streamId) ?? null;
  const streamExpiry = new Date(descriptor.expiresAt);
  const grantExpiry = new Date(Math.min(now(deps).getTime() + seconds * 1000, streamExpiry.getTime()));
  let grant: ComputeViewportGrant | undefined;
  try {
    const inserted = await db.insert(computeViewportGrantsTable).values({
      grantId: `cvpgr-${randomUUID()}`,
      sessionDbId: session.id,
      userId,
      businessId: session.businessId,
      mode: input.mode,
      status: "active",
      clientInstanceId: input.clientInstanceId,
      idempotencyKey: input.idempotencyKey,
      streamId: descriptor.streamId,
      streamProtocol: descriptor.protocol,
      streamUrl: descriptor.url,
      encryptedStreamAuthMaterial: authMaterial ? encrypt(authMaterial) : null,
      streamExpiresAt: streamExpiry,
      grantExpiresAt: grantExpiry,
    }).returning();
    grant = inserted[0];
  } catch (error) {
    const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
    if (code !== "23505") throw error;
  }
  if (!grant) {
    const [raced] = await db.select().from(computeViewportGrantsTable)
      .where(and(
        eq(computeViewportGrantsTable.sessionDbId, session.id),
        eq(computeViewportGrantsTable.userId, userId),
        eq(computeViewportGrantsTable.idempotencyKey, input.idempotencyKey),
      )).limit(1);
    if (!raced) throw new ComputeViewportError("failed to persist viewport grant", 500, "persist_failed");
    return { grant: raced, deduplicated: true };
  }
  await recordViewportEvent(session.id, grant.id, "grant_created", `${input.mode} viewport grant created`, {
    mode: input.mode,
    streamProtocol: descriptor.protocol,
    providerAuthMaterialExposed: false,
  }, "user");
  return { grant, deduplicated: false };
}

export async function connectComputeViewportGrant(userId: number, grantId: string, deps: ComputeViewportDeps = {}): Promise<{ grant: ComputeViewportGrant; connectionTicket: string; connectionTicketExpiresAt: string; transport: { operational: true; kind: string; protocol: string; path: string; ticketTransport: "websocket_subprotocol"; providerStreamUrlExposed: false; providerAuthMaterialExposed: false } }> {
  const grant = await requireActiveGrant(userId, grantId, deps);
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, grant.sessionDbId)).limit(1);
  if (!session) throw new ComputeViewportError("Compute session not found for viewport grant", 404, "not_found");
  await assertComputePermission(userId, grant.mode === "interactive" ? "compute.session.control" : "compute.session.view", { businessId: session.businessId, workspaceId: session.workspaceId });
  if (session.sensitiveAuthProtected) throw new ComputeViewportError("sensitive authentication protection is active; viewport streaming connection is suspended", 403, "sensitive_auth_protected");
  const current = now(deps);
  const ticket = `cvpt-${randomUUID()}${randomUUID().replace(/-/g, "")}`;
  const expiry = new Date(Math.min(current.getTime() + CONNECTION_TICKET_SECONDS * 1000, grant.grantExpiresAt.getTime()));
  const reconnecting = grant.connectionState !== "never_connected";
  const ticketUnchanged = grant.connectionTicketHash
    ? eq(computeViewportGrantsTable.connectionTicketHash, grant.connectionTicketHash)
    : isNull(computeViewportGrantsTable.connectionTicketHash);
  const [updated] = await db.update(computeViewportGrantsTable).set({
    connectionState: "connected",
    connectionTicketHash: sha256(ticket),
    connectionTicketExpiresAt: expiry,
    reconnectCount: reconnecting ? grant.reconnectCount + 1 : grant.reconnectCount,
    lastConnectedAt: current,
    updatedAt: current,
  }).where(and(eq(computeViewportGrantsTable.id, grant.id), eq(computeViewportGrantsTable.status, "active"), ticketUnchanged)).returning();
  if (!updated) throw new ComputeViewportError("viewport grant changed while connecting", 409, "grant_conflict");
  await recordViewportEvent(updated.sessionDbId, updated.id, reconnecting ? "connection_reconnected" : "connection_opened", reconnecting ? "Viewport connection recovered" : "Viewport connection opened", {
    reconnectCount: updated.reconnectCount,
    ticketExpiresAt: expiry.toISOString(),
  }, "user");
  return {
    grant: updated,
    connectionTicket: ticket,
    connectionTicketExpiresAt: expiry.toISOString(),
    transport: {
      operational: true,
      kind: COMPUTE_VIEWPORT_PROXY_TRANSPORT,
      protocol: COMPUTE_VIEWPORT_PROXY_PROTOCOL,
      path: `${COMPUTE_VIEWPORT_PROXY_PATH_PREFIX}${encodeURIComponent(grantId)}`,
      ticketTransport: "websocket_subprotocol",
      providerStreamUrlExposed: false,
      providerAuthMaterialExposed: false,
    },
  };
}

export async function validateComputeViewportConnectionTicket(grantId: string, ticket: string, deps: ComputeViewportDeps = {}): Promise<boolean> {
  const [grant] = await db.select().from(computeViewportGrantsTable).where(eq(computeViewportGrantsTable.grantId, grantId)).limit(1);
  if (!grant || grant.status !== "active" || !grant.connectionTicketHash || !grant.connectionTicketExpiresAt) return false;
  if (grant.connectionTicketExpiresAt.getTime() <= now(deps).getTime()) return false;
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, grant.sessionDbId)).limit(1);
  if (session?.sensitiveAuthProtected) return false;
  const left = Buffer.from(grant.connectionTicketHash, "hex");
  const right = Buffer.from(sha256(ticket), "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function consumeComputeViewportConnectionTicket(grantId: string, ticket: string, deps: ComputeViewportDeps = {}): Promise<boolean> {
  const current = now(deps);
  const [grant] = await db.select().from(computeViewportGrantsTable).where(eq(computeViewportGrantsTable.grantId, grantId)).limit(1);
  if (!grant || grant.status !== "active" || !grant.connectionTicketHash || !grant.connectionTicketExpiresAt) return false;
  if (grant.connectionTicketExpiresAt.getTime() <= current.getTime()) return false;
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, grant.sessionDbId)).limit(1);
  if (session?.sensitiveAuthProtected) return false;
  const [consumed] = await db.update(computeViewportGrantsTable).set({
    connectionTicketHash: null,
    connectionTicketExpiresAt: null,
    updatedAt: current,
  }).where(and(
    eq(computeViewportGrantsTable.id, grant.id),
    eq(computeViewportGrantsTable.status, "active"),
    eq(computeViewportGrantsTable.connectionTicketHash, sha256(ticket)),
    gt(computeViewportGrantsTable.connectionTicketExpiresAt, current),
  )).returning({ id: computeViewportGrantsTable.id });
  return Boolean(consumed);
}

export async function disconnectComputeViewportGrant(userId: number, grantId: string, deps: ComputeViewportDeps = {}): Promise<ComputeViewportGrant> {
  const grant = await requireActiveGrant(userId, grantId, deps);
  const current = now(deps);
  const [updated] = await db.update(computeViewportGrantsTable).set({
    connectionState: "disconnected",
    connectionTicketHash: null,
    connectionTicketExpiresAt: null,
    lastDisconnectedAt: current,
    updatedAt: current,
  }).where(and(eq(computeViewportGrantsTable.id, grant.id), eq(computeViewportGrantsTable.status, "active"))).returning();
  if (!updated) throw new ComputeViewportError("viewport grant changed while disconnecting", 409, "grant_conflict");
  await recordViewportEvent(grant.sessionDbId, grant.id, "connection_disconnected", "Viewport disconnected; background compute execution was not terminated", {}, "user");
  return updated;
}

export async function revokeComputeViewportGrant(userId: number, grantId: string, deps: ComputeViewportDeps = {}, actor = "user"): Promise<ComputeViewportGrant> {
  const grant = await getGrantForUser(userId, grantId, deps);
  if (grant.status === "revoked") return grant;
  const current = now(deps);
  const [updated] = await db.update(computeViewportGrantsTable).set({
    status: "revoked",
    connectionTicketHash: null,
    connectionTicketExpiresAt: null,
    encryptedStreamAuthMaterial: null,
    revokedAt: current,
    updatedAt: current,
  }).where(eq(computeViewportGrantsTable.id, grant.id)).returning();
  await recordViewportEvent(grant.sessionDbId, grant.id, "grant_revoked", "Viewport grant revoked and server-side stream credential reference destroyed", {}, actor);
  return updated!;
}

export async function arbitrateComputeViewportControl(userId: number, sessionId: string, grantId: string, operation: "takeover" | "return_control" | "pause" | "resume" | "emergency_stop", deps: ComputeViewportDeps = {}): Promise<ComputeSession> {
  const grant = await requireActiveGrant(userId, grantId, deps);
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session || session.id !== grant.sessionDbId) throw new ComputeViewportError("Compute session not found for viewport grant", 404, "not_found");
  if (["takeover", "pause", "resume"].includes(operation)) {
    await assertComputePermission(userId, "compute.session.control", { businessId: session.businessId, workspaceId: session.workspaceId });
  }
  const current = now(deps);

  if (operation === "takeover") {
    if (grant.mode !== "interactive") throw new ComputeViewportError("read-only viewport grants cannot take control", 403, "interactive_required");
    const [updated] = await db.update(computeSessionsTable).set({ controlOwner: "user", updatedAt: current })
      .where(and(
        eq(computeSessionsTable.id, session.id),
        inArray(computeSessionsTable.controlOwner, ["ash", "shared"]),
        inArray(computeSessionsTable.state, ["ready", "idle"]),
        eq(computeSessionsTable.viewportState, "active"),
      )).returning();
    if (!updated) throw new ComputeViewportError("compute control cannot be taken while ASH is executing or control is paused", 409, "control_conflict");
    await recordViewportEvent(session.id, grant.id, "control_takeover", "Customer took interactive compute control", {}, "user");
    return updated;
  }

  if (operation === "return_control") {
    const [updated] = await db.update(computeSessionsTable).set({ controlOwner: "ash", updatedAt: current })
      .where(and(eq(computeSessionsTable.id, session.id), eq(computeSessionsTable.controlOwner, "user"))).returning();
    const result = updated ?? session;
    if (updated) await recordViewportEvent(session.id, grant.id, "control_returned", "Customer returned compute control to ASH", {}, "user");
    return result;
  }

  if (operation === "pause" || operation === "resume") {
    if (grant.mode !== "interactive") throw new ComputeViewportError("read-only viewport grants cannot pause or resume compute control", 403, "interactive_required");
    const expected = operation === "pause" ? "active" : "paused";
    const next = operation === "pause" ? "paused" : "active";
    const [updated] = await db.update(computeSessionsTable).set({ viewportState: next, updatedAt: current })
      .where(and(eq(computeSessionsTable.id, session.id), eq(computeSessionsTable.viewportState, expected))).returning();
    if (!updated) throw new ComputeViewportError(`compute viewport control is not ${expected}`, 409, "viewport_state_conflict");
    await recordViewportEvent(session.id, grant.id, operation === "pause" ? "viewport_paused" : "viewport_resumed", operation === "pause" ? "Compute control paused; the current action may finish but new control input is blocked" : "Compute control resumed", {}, "user");
    return updated;
  }

  const [stopped] = await db.update(computeSessionsTable).set({ viewportState: "emergency_stopped", updatedAt: current })
    .where(eq(computeSessionsTable.id, session.id)).returning();
  await db.update(computeViewportGrantsTable).set({
    status: "revoked",
    encryptedStreamAuthMaterial: null,
    connectionTicketHash: null,
    connectionTicketExpiresAt: null,
    revokedAt: current,
    updatedAt: current,
  }).where(and(eq(computeViewportGrantsTable.sessionDbId, session.id), eq(computeViewportGrantsTable.status, "active")));
  await recordViewportEvent(session.id, grant.id, "emergency_stop", "Emergency stop revoked viewport access and requested provider termination", {}, "user");
  const provider = deps.provider ?? defaultProvider();
  return lifecycleComputeSession(userId, sessionId, "terminate", { provider, skipPermissionEnforcement: true }).catch(async (error) => {
    await recordViewportEvent(session.id, grant.id, "emergency_stop_termination_unverified", `Emergency stop termination could not be verified: ${sanitizeComputeProviderError(error)}`, {}, "system");
    return stopped!;
  });
}

export async function setComputeViewportSensitiveAuthProtection(userId: number, sessionId: string, grantId: string, enabled: boolean, deps: ComputeViewportDeps = {}): Promise<ComputeSession> {
  const grant = await requireActiveGrant(userId, grantId, deps);
  if (grant.mode !== "interactive") throw new ComputeViewportError("sensitive authentication protection requires an interactive grant", 403, "interactive_required");
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session || session.id !== grant.sessionDbId) throw new ComputeViewportError("Compute session not found for viewport grant", 404, "not_found");
  await assertComputePermission(userId, "compute.session.control", { businessId: session.businessId, workspaceId: session.workspaceId });
  if (!enabled && session.controlOwner !== "user") throw new ComputeViewportError("only the controlling customer may end sensitive authentication protection", 403, "customer_control_required");
  const current = now(deps);
  const conditions = [eq(computeSessionsTable.id, session.id)];
  if (!enabled) conditions.push(eq(computeSessionsTable.controlOwner, "user"));
  const [updated] = await db.update(computeSessionsTable).set({ sensitiveAuthProtected: enabled, updatedAt: current })
    .where(and(...conditions)).returning();
  if (!updated) throw new ComputeViewportError("sensitive authentication protection state changed during handoff", 409, "control_conflict");
  if (enabled) {
    await db.update(computeViewportGrantsTable).set({ connectionTicketHash: null, connectionTicketExpiresAt: null, updatedAt: current })
      .where(and(eq(computeViewportGrantsTable.sessionDbId, session.id), eq(computeViewportGrantsTable.status, "active")));
  }
  await recordViewportEvent(session.id, grant.id, enabled ? "sensitive_auth_protection_enabled" : "sensitive_auth_protection_disabled", enabled
    ? "Sensitive authentication protection enabled; ASH observation/control is blocked and streaming must be treated as restricted"
    : "Sensitive authentication protection disabled after customer-controlled handoff", {}, "user");
  return updated;
}

export async function performComputeViewportInput(userId: number, grantId: string, input: unknown, deps: ComputeViewportDeps = {}): Promise<unknown> {
  const grant = await requireActiveGrant(userId, grantId, deps);
  if (grant.mode !== "interactive") throw new ComputeViewportError("read-only viewport grants cannot submit input", 403, "interactive_required");
  if (grant.connectionState !== "connected") throw new ComputeViewportError("viewport must be connected before interactive input", 409, "not_connected");
  const parsed = viewportInputSchema.safeParse(input);
  if (!parsed.success) throw new ComputeViewportError("invalid viewport input", 400, "invalid_input");
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, grant.sessionDbId)).limit(1);
  if (!session) throw new ComputeViewportError("Compute session not found", 404, "not_found");
  const provider = deps.provider ?? defaultProvider();
  try {
    const result = parsed.data.type === "mouse"
      ? await executeComputeAction(userId, session.sessionId, { kind: "mouse_control", input: parsed.data.action as ComputeMouseAction }, { provider, actor: "user" })
      : await executeComputeAction(userId, session.sessionId, { kind: "keyboard_control", input: parsed.data.action as ComputeKeyboardAction }, { provider, actor: "user" });
    await recordViewportEvent(session.id, grant.id, "interactive_input_performed", `${parsed.data.type} input performed under customer control`, {
      inputType: parsed.data.type,
      inputKind: parsed.data.action.kind,
      textRedacted: parsed.data.type === "keyboard" && parsed.data.action.kind === "type" ? true : undefined,
    }, "user");
    return result;
  } catch (error) {
    await recordViewportEvent(session.id, grant.id, "interactive_input_rejected", sanitizeComputeProviderError(error), { inputType: parsed.data.type, inputKind: parsed.data.action.kind }, "system");
    throw error;
  }
}

export async function requestComputeViewportRecording(userId: number, sessionId: string, grantId: string, input: { consentConfirmed: boolean; reason?: string }, deps: ComputeViewportDeps = {}): Promise<ComputeViewportRecording> {
  const grant = await requireActiveGrant(userId, grantId, deps);
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session || session.id !== grant.sessionDbId) throw new ComputeViewportError("Compute session not found for viewport grant", 404, "not_found");
  await assertComputePermission(userId, "compute.session.view", { businessId: session.businessId, workspaceId: session.workspaceId });
  if (!input.consentConfirmed) throw new ComputeViewportError("recording requires explicit owner consent", 403, "consent_required");
  const [recording] = await db.insert(computeViewportRecordingsTable).values({
    recordingId: `cvrec-${randomUUID()}`,
    sessionDbId: session.id,
    grantDbId: grant.id,
    userId,
    businessId: session.businessId,
    status: "provider_unsupported",
    failureReason: "verified provider session recording/replay capability is not available in the current compute provider contract; no recording was started or fabricated",
    consentMetadata: { consentConfirmed: true, reason: input.reason?.slice(0, 500) ?? null },
  }).returning();
  await recordViewportEvent(session.id, grant.id, "recording_reference_created", "Authorized recording reference created; provider recording is unsupported/unverified and no recording started", { recordingId: recording!.recordingId }, "user");
  return recording!;
}

export async function listComputeViewportSessions(userId: number, businessId?: number): Promise<Array<Record<string, unknown>>> {
  const sessions = await listComputeSessionsForUser(userId, businessId);
  const visibleSessions = (await Promise.all(sessions.map(async (session) => (
    (await effectiveComputePermissions(userId, session.businessId, session.workspaceId))["compute.session.view"] ? session : null
  )))).filter((session): session is ComputeSession => session !== null);
  return visibleSessions.map((session) => ({
    sessionId: session.sessionId,
    state: session.state,
    businessId: session.businessId,
    workspaceId: session.workspaceId,
    missionId: session.missionId,
    runtimeJobId: session.runtimeJobId,
    profileKey: session.profileKey,
    controlOwner: session.controlOwner,
    viewportState: session.viewportState,
    sensitiveAuthProtected: session.sensitiveAuthProtected,
    providerId: session.providerId,
    providerComputerId: session.providerComputerId,
    viewportSelectable: ["ready", "idle", "executing"].includes(session.state) && session.viewportState !== "emergency_stopped",
    activeComputerCandidate: ["ready", "idle", "executing"].includes(session.state),
    authorizationExpiresAt: session.authorizationExpiresAt?.toISOString() ?? null,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  }));
}

export async function getComputeViewportSessionState(userId: number, sessionId: string): Promise<Record<string, unknown>> {
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) throw new ComputeViewportError("Compute session not found", 404, "not_found");
  await assertComputePermission(userId, "compute.session.view", { businessId: session.businessId, workspaceId: session.workspaceId });
  const grants = await db.select().from(computeViewportGrantsTable).where(eq(computeViewportGrantsTable.sessionDbId, session.id)).orderBy(desc(computeViewportGrantsTable.createdAt)).limit(100);
  const events = await db.select().from(computeViewportEventsTable).where(eq(computeViewportEventsTable.sessionDbId, session.id)).orderBy(desc(computeViewportEventsTable.createdAt)).limit(200);
  const recordings = await db.select().from(computeViewportRecordingsTable).where(eq(computeViewportRecordingsTable.sessionDbId, session.id)).orderBy(desc(computeViewportRecordingsTable.createdAt)).limit(100);
  const computeEvents = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, session.id)).orderBy(desc(computeSessionEventsTable.createdAt)).limit(200);
  const computeActions = await listComputeSessionActions(userId, sessionId);
  return {
    contract: COMPUTE_VIEWPORT_VERSION,
    liveDesktopStreamingOperational: false,
    serverControlledStreamingProxyOperational: true,
    liveProviderEndToEndActivationVerified: false,
    authenticStreamingPolicy: "provider frames relayed only through the server-controlled proxy; no simulated/prerecorded/fabricated viewport content",
    session: {
      sessionId: session.sessionId,
      state: session.state,
      businessId: session.businessId,
      workspaceId: session.workspaceId,
      missionId: session.missionId,
      runtimeJobId: session.runtimeJobId,
      providerId: session.providerId,
      providerComputerId: session.providerComputerId,
    },
    control: {
      controlOwner: session.controlOwner,
      viewportState: session.viewportState,
      sensitiveAuthProtected: session.sensitiveAuthProtected,
      simultaneousAshAndCustomerInputPrevented: true,
      viewportCloseDoesNotTerminateBackgroundTask: true,
    },
    grants: grants.map(sanitizeComputeViewportGrant),
    activity: events.map(sanitizeViewportEvent),
    computeActivity: {
      events: computeEvents.map((event) => ({
        eventType: event.eventType,
        actor: event.actor,
        message: redactSecretPatterns(event.message).slice(0, 1000),
        payload: sanitizeEvidenceValue("", event.payload),
        createdAt: event.createdAt.toISOString(),
      })),
      actions: computeActions.map((action) => ({
        actionId: action.actionId,
        kind: action.kind,
        status: action.status,
        input: sanitizeEvidenceValue("", action.input),
        result: sanitizeEvidenceValue("", action.result),
        error: action.error ? redactSecretPatterns(action.error).slice(0, 1000) : null,
        startedAt: action.startedAt?.toISOString() ?? null,
        completedAt: action.completedAt?.toISOString() ?? null,
      })),
      genuineTerminalFileInputEvidenceOnly: true,
      fabricatedBrowserApplicationDevelopmentTelemetryForbidden: true,
    },
    recordings: recordings.map(sanitizeRecording),
    ashLiveIntegration: {
      consumesOnlyGenuineState: true,
      stateSources: ["compute_sessions", "compute_session_events", "compute_viewport_events", "runtime_jobs"],
      currentTaskInformationSource: "missionId/runtimeJobId linkage when present",
      fabricatedProgressForbidden: true,
    },
    streamingTransport: {
      publicStreamsAllowed: false,
      providerAuthMaterialExposedToClients: false,
      serverControlledProxyRequired: true,
      liveProxyImplemented: true,
      proxyTransport: COMPUTE_VIEWPORT_PROXY_TRANSPORT,
      proxyProtocol: COMPUTE_VIEWPORT_PROXY_PROTOCOL,
      proxyPathTemplate: `${COMPUTE_VIEWPORT_PROXY_PATH_PREFIX}:grantId`,
      liveProviderActivationPending: true,
    },
  };
}

export function computeViewportServiceError(error: unknown): { status: number; error: string; code?: string } | null {
  if (error instanceof ComputeViewportError) return { status: error.statusCode, error: error.message, code: error.code };
  if (error instanceof ComputeSessionError) return { status: error.statusCode, error: error.message, code: error.code };
  if (error instanceof ComputeProviderError) {
    const status = error.code === "provider_activation_required" ? 503 : error.code === "provider_operation_unsupported" ? 409 : 400;
    return { status, error: sanitizeComputeProviderError(error), code: error.code };
  }
  return null;
}
