import { createHmac, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  db,
  omegaCircuitBreakers,
  omegaCommunicationEvents,
  omegaCommunicationRequests,
  omegaPermissionRequests,
  omegaServiceIdentities,
  omegaWorkforceAgents,
  omegaWorkforceTasks,
} from "@workspace/db";
import { ServiceException } from "./errors";

export const OMEGA_COMMUNICATION_CONTRACT_VERSION = "ash-omega-communication/v1";

export const OMEGA_SERVICE_SCOPES: Record<string, string[]> = {
  ash: [
    "discover_capabilities",
    "delegate_task",
    "monitor_progress",
    "inspect_evidence",
    "review_work",
    "request_correction",
    "reject_result",
    "coordinate_priority",
    "read_reports",
    "heartbeat",
  ],
  omega: [
    "report_progress",
    "report_completed",
    "report_failure",
    "report_defect",
    "report_security",
    "report_research",
    "report_recommendation",
    "request_permission",
    "heartbeat",
  ],
};

const REQUEST_TYPE_SCOPE: Record<string, string> = {
  discover_capabilities: "discover_capabilities",
  delegate_task: "delegate_task",
  monitor_progress: "monitor_progress",
  inspect_evidence: "inspect_evidence",
  review_work: "review_work",
  request_correction: "request_correction",
  reject_result: "reject_result",
  coordinate_priority: "coordinate_priority",
  report_progress: "report_progress",
  report_completed: "report_completed",
  report_failure: "report_failure",
  report_defect: "report_defect",
  report_security: "report_security",
  report_research: "report_research",
  report_recommendation: "report_recommendation",
  permission_request: "request_permission",
  heartbeat: "heartbeat",
};

export function commFail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

export function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item === undefined ? null : item)).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function payloadHash(value: unknown): string {
  return createHmac("sha256", "omega-payload-hash").update(stableStringify(value)).digest("hex");
}

function hmac(value: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required for OMEGA service identity assertions");
  return createHmac("sha256", secret).update(value).digest("hex");
}

function serviceRegistrationFingerprint(userId: number, serviceKey: string): string {
  return hmac(`omega-service-registration:${userId}:${serviceKey}:${OMEGA_COMMUNICATION_CONTRACT_VERSION}`);
}

function requestAssertion(userId: number, serviceKey: string, requestId: string, idempotencyKey: string, hash: string): string {
  return hmac(`omega-service-request:${userId}:${serviceKey}:${OMEGA_COMMUNICATION_CONTRACT_VERSION}:${requestId}:${idempotencyKey}:${hash}`);
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

export async function ensureOmegaServiceIdentities(userId: number) {
  const rows: Array<typeof omegaServiceIdentities.$inferSelect> = [];
  for (const serviceKey of ["ash", "omega"] as const) {
    const scopes = OMEGA_SERVICE_SCOPES[serviceKey];
    const values = {
      identityId: `omgsi-${serviceKey}-${userId}`,
      userId,
      serviceKey,
      displayName: serviceKey === "ash" ? "ASH Executive Service" : "OMEGA Workforce Service",
      contractVersion: OMEGA_COMMUNICATION_CONTRACT_VERSION,
      scopes,
      status: "active",
      assertionFingerprint: serviceRegistrationFingerprint(userId, serviceKey),
      metadata: { authentication: "server-side HMAC service assertion", serviceBoundary: "internal_monolith_service" },
      updatedAt: new Date(),
    };
    const inserted = await db.insert(omegaServiceIdentities).values(values).onConflictDoNothing().returning();
    if (inserted[0]) rows.push(inserted[0]);
  }
  const existing = await db.select().from(omegaServiceIdentities).where(and(eq(omegaServiceIdentities.userId, userId), inArray(omegaServiceIdentities.serviceKey, ["ash", "omega"])));
  for (const row of existing) if (!rows.some((item) => item.id === row.id)) rows.push(row);
  return rows;
}

export async function authenticateOmegaService(userId: number, serviceKey: string, requiredScope?: string) {
  await ensureOmegaServiceIdentities(userId);
  const [identity] = await db.select().from(omegaServiceIdentities).where(and(eq(omegaServiceIdentities.userId, userId), eq(omegaServiceIdentities.serviceKey, serviceKey))).limit(1);
  if (!identity || identity.status !== "active") commFail(403, `OMEGA service identity ${serviceKey} is not active`);
  if (identity.contractVersion !== OMEGA_COMMUNICATION_CONTRACT_VERSION) commFail(409, `Unsupported OMEGA communication contract ${identity.contractVersion}`);
  if (identity.assertionFingerprint !== serviceRegistrationFingerprint(userId, serviceKey)) commFail(403, "OMEGA service identity authentication failed");
  const scopes = Array.isArray(identity.scopes) ? identity.scopes.map(String) : [];
  if (requiredScope && !scopes.includes(requiredScope)) commFail(403, `OMEGA service identity ${serviceKey} lacks scope ${requiredScope}`);
  return identity;
}

export function scopeForRequestType(requestType: string): string {
  const scope = REQUEST_TYPE_SCOPE[requestType];
  if (!scope) commFail(400, `Unsupported OMEGA communication request type ${requestType}`);
  return scope;
}

function servicePair(sourceService: string, targetService: string): string {
  return `${sourceService}->${targetService}`;
}

export async function assertCircuitClosed(userId: number, sourceService: string, targetService: string) {
  const pair = servicePair(sourceService, targetService);
  const [breaker] = await db.select().from(omegaCircuitBreakers).where(and(eq(omegaCircuitBreakers.userId, userId), eq(omegaCircuitBreakers.servicePair, pair))).limit(1);
  if (!breaker || breaker.state === "closed") return breaker ?? null;
  const now = new Date();
  if (breaker.state === "open" && breaker.cooldownUntil && breaker.cooldownUntil > now) {
    commFail(503, `OMEGA communication circuit ${pair} is open until ${breaker.cooldownUntil.toISOString()}`);
  }
  if (breaker.state === "open") {
    const updated = await db.update(omegaCircuitBreakers).set({ state: "half_open", updatedAt: now }).where(eq(omegaCircuitBreakers.id, breaker.id)).returning();
    return updated[0] ?? breaker;
  }
  return breaker;
}

export async function recordCircuitOutcome(userId: number, sourceService: string, targetService: string, ok: boolean, error?: unknown) {
  const pair = servicePair(sourceService, targetService);
  const now = new Date();
  const [existing] = await db.select().from(omegaCircuitBreakers).where(and(eq(omegaCircuitBreakers.userId, userId), eq(omegaCircuitBreakers.servicePair, pair))).limit(1);
  if (!existing) {
    const inserted = await db.insert(omegaCircuitBreakers).values({
      userId,
      servicePair: pair,
      state: "closed",
      failureCount: ok ? 0 : 1,
      successCount: ok ? 1 : 0,
      lastError: ok ? null : String(error instanceof Error ? error.message : error ?? "failure").slice(0, 1000),
    }).onConflictDoNothing().returning({ id: omegaCircuitBreakers.id });
    if (inserted.length) return;
    return recordCircuitOutcome(userId, sourceService, targetService, ok, error);
  }
  if (ok) {
    await db.update(omegaCircuitBreakers).set({ state: "closed", failureCount: 0, successCount: sql`success_count + 1`, lastError: null, cooldownUntil: null, updatedAt: now }).where(eq(omegaCircuitBreakers.id, existing.id));
    return;
  }
  const failureCount = existing.failureCount + 1;
  const shouldOpen = existing.state === "half_open" || failureCount >= 3;
  await db.update(omegaCircuitBreakers).set({
    state: shouldOpen ? "open" : existing.state,
    failureCount: sql`failure_count + 1`,
    openedAt: shouldOpen ? now : existing.openedAt,
    cooldownUntil: shouldOpen ? new Date(now.getTime() + 30000) : existing.cooldownUntil,
    lastError: String(error instanceof Error ? error.message : error ?? "failure").slice(0, 1000),
    updatedAt: now,
  }).where(eq(omegaCircuitBreakers.id, existing.id));
}

export async function recordCommunicationEvent(input: {
  userId: number;
  requestDbId?: number | null;
  taskDbId?: number | null;
  agentDbId?: number | null;
  serviceKey: string;
  eventType: string;
  severity?: string;
  message: string;
  payload?: Record<string, unknown>;
}) {
  const payload = objectValue(input.payload);
  await db.insert(omegaCommunicationEvents).values({
    eventId: publicId("omgevent"),
    userId: input.userId,
    requestDbId: input.requestDbId ?? null,
    taskDbId: input.taskDbId ?? null,
    agentDbId: input.agentDbId ?? null,
    serviceKey: input.serviceKey,
    eventType: input.eventType,
    severity: input.severity ?? "info",
    message: input.message.slice(0, 1000),
    payload,
    payloadHash: payloadHash(payload),
  });
}


function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some((row) => containsSensitiveKey(row, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => {
    if (!/(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|credential)/i.test(key)) return containsSensitiveKey(item, depth + 1);
    if (typeof item === "string" && item.trim()) return true;
    if (item && typeof item === "object") return true;
    return false;
  });
}


function assertSameCommunicationCanonical(existing: typeof omegaCommunicationRequests.$inferSelect, canonical: string) {
  const existingCanonical = stableStringify({
    sourceService: existing.sourceService,
    targetService: existing.targetService,
    requestType: existing.requestType,
    payload: objectValue(existing.payload),
    timeoutMs: existing.timeoutMs,
    maxRetries: existing.maxRetries,
    priority: existing.priority,
  });
  if (existingCanonical !== canonical) commFail(409, "OMEGA communication idempotency key was already used with a different payload");
}

function isUniqueViolation(error: unknown): boolean {
  let current: any = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (current.code === "23505") return true;
    current = current.cause ?? current.originalError ?? current.original;
  }
  return false;
}

export async function createCommunicationRequest(input: {
  userId: number;
  sourceService: string;
  targetService: string;
  requestType: string;
  taskDbId?: number | null;
  agentDbId?: number | null;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  priority?: number;
  timeoutMs?: number;
  maxRetries?: number;
  metadata?: Record<string, unknown>;
}) {
  if (!input.idempotencyKey || input.idempotencyKey.length > 200) commFail(400, "idempotencyKey is required and must be at most 200 characters");
  if (containsSensitiveKey(input.payload) || containsSensitiveKey(input.metadata ?? {})) commFail(400, "OMEGA communication payloads must not contain raw credentials, tokens, passwords or secret-bearing keys");
  const scope = scopeForRequestType(input.requestType);
  const identity = await authenticateOmegaService(input.userId, input.sourceService, scope);
  await assertCircuitClosed(input.userId, input.sourceService, input.targetService);
  const timeoutMs = Math.max(1000, Math.min(120000, Math.floor(input.timeoutMs ?? 30000)));
  const maxRetries = Math.max(0, Math.min(5, Math.floor(input.maxRetries ?? 2)));
  const priority = Math.max(0, Math.min(100, Math.floor(input.priority ?? 50)));
  const hash = payloadHash(input.payload);
  const canonical = stableStringify({
    sourceService: input.sourceService,
    targetService: input.targetService,
    requestType: input.requestType,
    payload: input.payload,
    timeoutMs,
    maxRetries,
    priority,
  });
  const [existing] = await db.select().from(omegaCommunicationRequests).where(and(eq(omegaCommunicationRequests.userId, input.userId), eq(omegaCommunicationRequests.idempotencyKey, input.idempotencyKey))).limit(1);
  if (existing) {
    assertSameCommunicationCanonical(existing, canonical);
    return { duplicate: true, request: existing, identity };
  }
  const requestId = publicId("omgreq");
  const assertionFingerprint = requestAssertion(input.userId, input.sourceService, requestId, input.idempotencyKey, hash);
  const now = new Date();
  let inserted: Array<typeof omegaCommunicationRequests.$inferSelect>;
  try {
    inserted = await db.insert(omegaCommunicationRequests).values({
    requestId,
    userId: input.userId,
    sourceService: input.sourceService,
    targetService: input.targetService,
    contractVersion: OMEGA_COMMUNICATION_CONTRACT_VERSION,
    requestType: input.requestType,
    status: "accepted",
    priority,
    taskDbId: input.taskDbId ?? null,
    agentDbId: input.agentDbId ?? null,
    payload: input.payload,
    payloadHash: hash,
    assertionFingerprint,
    idempotencyKey: input.idempotencyKey,
    timeoutMs,
    maxRetries,
    retryCount: 0,
    deadlineAt: new Date(now.getTime() + timeoutMs),
    lastAttemptAt: now,
    metadata: objectValue(input.metadata),
    }).returning();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const [concurrent] = await db.select().from(omegaCommunicationRequests).where(and(eq(omegaCommunicationRequests.userId, input.userId), eq(omegaCommunicationRequests.idempotencyKey, input.idempotencyKey))).limit(1);
    if (!concurrent) throw error;
    assertSameCommunicationCanonical(concurrent, canonical);
    return { duplicate: true, request: concurrent, identity };
  }
  const request = inserted[0];
  if (!request) commFail(500, "OMEGA communication request insert did not return a row");
  await recordCommunicationEvent({
    userId: input.userId,
    requestDbId: request.id,
    taskDbId: input.taskDbId,
    agentDbId: input.agentDbId,
    serviceKey: input.sourceService,
    eventType: `communication.${input.requestType}.accepted`,
    message: `${input.sourceService} ${input.requestType} request accepted for ${input.targetService}`,
    payload: { requestId, requestType: input.requestType, targetService: input.targetService },
  });
  return { duplicate: false, request, identity };
}

export function verifyRequestAssertion(request: typeof omegaCommunicationRequests.$inferSelect): boolean {
  const actualPayloadHash = payloadHash(objectValue(request.payload));
  return request.payloadHash === actualPayloadHash && request.assertionFingerprint === requestAssertion(request.userId, request.sourceService, request.requestId, request.idempotencyKey, actualPayloadHash);
}

export async function completeCommunicationRequest(requestDbId: number, input: { status: "completed" | "failed" | "rejected" | "expired"; response?: Record<string, unknown>; error?: string; eventType?: string; severity?: string }) {
  const now = new Date();
  const updated = await db.update(omegaCommunicationRequests).set({
    status: input.status,
    response: objectValue(input.response),
    error: input.error?.slice(0, 1000) ?? null,
    lastAttemptAt: now,
    updatedAt: now,
  }).where(eq(omegaCommunicationRequests.id, requestDbId)).returning();
  const request = updated[0];
  if (request) await recordCommunicationEvent({
    userId: request.userId,
    requestDbId: request.id,
    taskDbId: request.taskDbId,
    agentDbId: request.agentDbId,
    serviceKey: request.sourceService,
    eventType: input.eventType ?? `communication.${request.requestType}.${input.status}`,
    severity: input.severity ?? (input.status === "failed" || input.status === "expired" ? "warning" : "info"),
    message: input.error ?? `${request.requestType} ${input.status}`,
    payload: objectValue(input.response),
  });
  return request;
}

export async function expireTimedOutCommunicationRequests(userId: number) {
  const now = new Date();
  const rows = await db.update(omegaCommunicationRequests).set({ status: "expired", error: "OMEGA communication request timed out", updatedAt: now }).where(and(
    eq(omegaCommunicationRequests.userId, userId),
    inArray(omegaCommunicationRequests.status, ["accepted", "in_progress", "retrying"]),
    lt(omegaCommunicationRequests.deadlineAt, now),
  )).returning();
  for (const row of rows) {
    await recordCommunicationEvent({
      userId,
      requestDbId: row.id,
      taskDbId: row.taskDbId,
      agentDbId: row.agentDbId,
      serviceKey: row.sourceService,
      eventType: "communication.timeout",
      severity: "warning",
      message: "Communication request exceeded its timeout deadline",
      payload: { requestId: row.requestId, timeoutMs: row.timeoutMs },
    });
  }
  return rows;
}

export async function heartbeatOmegaService(userId: number, serviceKey: string, input: { idempotencyKey: string; metadata?: Record<string, unknown> }) {
  const identity = await authenticateOmegaService(userId, serviceKey, "heartbeat");
  const now = new Date();
  await db.update(omegaServiceIdentities).set({ lastHeartbeatAt: now, updatedAt: now }).where(eq(omegaServiceIdentities.id, identity.id));
  const request = await createCommunicationRequest({
    userId,
    sourceService: serviceKey,
    targetService: serviceKey === "ash" ? "omega" : "ash",
    requestType: "heartbeat",
    payload: { at: now.toISOString(), metadata: objectValue(input.metadata) },
    idempotencyKey: input.idempotencyKey,
    timeoutMs: 5000,
    metadata: input.metadata,
  });
  let completedRequest = request.request;
  if (!request.duplicate) completedRequest = await completeCommunicationRequest(request.request.id, { status: "completed", response: { heartbeatAt: now.toISOString() }, eventType: "communication.heartbeat.completed" }) ?? request.request;
  return { duplicate: request.duplicate, identity: { identityId: identity.identityId, serviceKey, lastHeartbeatAt: now }, request: completedRequest };
}

export async function recordOmegaRuntimeReport(input: {
  userId: number;
  reportType: "report_progress" | "report_completed" | "report_failure" | "report_defect" | "report_security" | "report_research" | "report_recommendation";
  taskDbId?: number | null;
  agentDbId?: number | null;
  reportKey: string;
  payload: Record<string, unknown>;
  severity?: string;
}) {
  try {
    const request = await createCommunicationRequest({
      userId: input.userId,
      sourceService: "omega",
      targetService: "ash",
      requestType: input.reportType,
      taskDbId: input.taskDbId ?? null,
      agentDbId: input.agentDbId ?? null,
      payload: input.payload,
      idempotencyKey: `omega-runtime-report:${input.reportKey}`,
      timeoutMs: 10000,
      metadata: { automaticRuntimeReport: true },
    });
    if (!request.duplicate) {
      await completeCommunicationRequest(request.request.id, {
        status: "completed",
        response: { delivered: true, reportType: input.reportType },
        eventType: `communication.${input.reportType}.delivered`,
        severity: input.severity,
      });
      await recordCircuitOutcome(input.userId, "omega", "ash", true);
    }
    return request.request;
  } catch (error) {
    // Reporting must never break OMEGA execution or core ASH independence.
    console.warn("OMEGA runtime report failed", error instanceof Error ? error.message : error);
    try { await recordCircuitOutcome(input.userId, "omega", "ash", false, error); } catch { /* best effort */ }
    return null;
  }
}

export async function requestOmegaPermission(input: {
  userId: number;
  agentDbId?: number | null;
  taskDbId?: number | null;
  permissionScope: string;
  action: string;
  reason: string;
  payload?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  await authenticateOmegaService(input.userId, "omega", "request_permission");
  const payload = objectValue(input.payload);
  if (containsSensitiveKey(payload)) commFail(400, "OMEGA permission payloads must not contain raw credentials, tokens, passwords or secret-bearing keys");
  const hash = payloadHash({ scope: input.permissionScope, action: input.action, reason: input.reason, payload });
  const [existing] = await db.select().from(omegaPermissionRequests).where(and(eq(omegaPermissionRequests.userId, input.userId), eq(omegaPermissionRequests.idempotencyKey, input.idempotencyKey))).limit(1);
  if (existing) {
    if (existing.payloadHash !== hash) commFail(409, "Permission request idempotency key was already used with a different payload");
    return { duplicate: true, permissionRequest: existing };
  }
  let inserted: Array<typeof omegaPermissionRequests.$inferSelect>;
  try {
    inserted = await db.insert(omegaPermissionRequests).values({
      permissionRequestId: publicId("omgperm"),
      userId: input.userId,
      agentDbId: input.agentDbId ?? null,
      taskDbId: input.taskDbId ?? null,
      permissionScope: input.permissionScope.slice(0, 120),
      action: input.action.slice(0, 200),
      reason: input.reason.slice(0, 1000),
      payload,
      payloadHash: hash,
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      idempotencyKey: input.idempotencyKey,
      metadata: { absoluteBoundaries: ["no protected merge", "no production deployment", "no credential/provider bypass", "no destructive operation"] },
    }).returning();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const [concurrent] = await db.select().from(omegaPermissionRequests).where(and(eq(omegaPermissionRequests.userId, input.userId), eq(omegaPermissionRequests.idempotencyKey, input.idempotencyKey))).limit(1);
    if (!concurrent) throw error;
    if (concurrent.payloadHash !== hash) commFail(409, "Permission request idempotency key was already used with a different payload");
    return { duplicate: true, permissionRequest: concurrent };
  }
  const permissionRequest = inserted[0];
  if (!permissionRequest) commFail(500, "OMEGA permission request insert did not return a row");
  try {
    const communication = await createCommunicationRequest({
      userId: input.userId,
      sourceService: "omega",
      targetService: "ash",
      requestType: "permission_request",
      taskDbId: input.taskDbId ?? null,
      agentDbId: input.agentDbId ?? null,
      payload: { permissionRequestId: permissionRequest.permissionRequestId, permissionScope: input.permissionScope, action: input.action, reason: input.reason },
      idempotencyKey: `omega-permission-comm:${input.idempotencyKey}`,
      timeoutMs: 10000,
    });
    if (!communication.duplicate) await completeCommunicationRequest(communication.request.id, { status: "completed", response: { permissionRequestId: permissionRequest.permissionRequestId }, eventType: "communication.permission_request.delivered" });
  } catch (error) {
    console.warn("OMEGA permission communication failed", error instanceof Error ? error.message : error);
  }
  return { duplicate: false, permissionRequest };
}

export async function listCommunicationRequests(userId: number, input: { status?: string; requestType?: string; limit?: number } = {}) {
  await expireTimedOutCommunicationRequests(userId);
  const predicates = [eq(omegaCommunicationRequests.userId, userId)];
  if (input.status) predicates.push(eq(omegaCommunicationRequests.status, input.status));
  if (input.requestType) predicates.push(eq(omegaCommunicationRequests.requestType, input.requestType));
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 250);
  const requests = await db.select().from(omegaCommunicationRequests).where(and(...predicates)).orderBy(desc(omegaCommunicationRequests.createdAt)).limit(limit);
  return { requests: requests.map((request) => ({ ...request, assertionValid: verifyRequestAssertion(request) })) };
}

export async function listCommunicationEvents(userId: number, input: { taskDbId?: number; requestDbId?: number; limit?: number } = {}) {
  const predicates = [eq(omegaCommunicationEvents.userId, userId)];
  if (input.taskDbId != null) predicates.push(eq(omegaCommunicationEvents.taskDbId, input.taskDbId));
  if (input.requestDbId != null) predicates.push(eq(omegaCommunicationEvents.requestDbId, input.requestDbId));
  const events = await db.select().from(omegaCommunicationEvents).where(and(...predicates)).orderBy(desc(omegaCommunicationEvents.createdAt)).limit(Math.min(Math.max(input.limit ?? 100, 1), 250));
  return { events };
}

export async function loadOwnedTask(userId: number, taskId: string) {
  const [task] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.taskId, taskId))).limit(1);
  if (!task) commFail(404, "OMEGA task not found");
  return task;
}

export async function loadOwnedAgent(userId: number, agentId: string) {
  const [agent] = await db.select().from(omegaWorkforceAgents).where(and(eq(omegaWorkforceAgents.userId, userId), eq(omegaWorkforceAgents.agentId, agentId))).limit(1);
  if (!agent) commFail(404, "OMEGA agent not found");
  return agent;
}
