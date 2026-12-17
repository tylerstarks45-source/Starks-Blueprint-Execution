import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  db,
  deviceControlAgents,
  deviceControlAuditEvents,
  deviceControlJobs,
  deviceControlPairingCodes,
  deviceControlStates,
  deviceIdentities,
  usersTable,
} from "@workspace/db";
import { freezeBusinessContext, resolveBusinessContext } from "../business-context";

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

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function jsonSizeBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function boundedObject(value: unknown, label: string, maxBytes = MAX_STORED_OBJECT_BYTES): Record<string, unknown> {
  const object = objectValue(value);
  if (jsonSizeBytes(object) > maxBytes) fail(400, `${label} is too large`);
  return object;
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
  return sha256(JSON.stringify(stableNormalized(value)));
}

export const DEVICE_CONTROL_ACTIONS = ["system_info", "open_url", "show_notification"] as const;
export type DeviceControlActionType = (typeof DEVICE_CONTROL_ACTIONS)[number];
const TERMINAL_JOB_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
const RUNNING_JOB_STATUSES = ["claimed", "running"];
const LEASE_MS = 2 * 60 * 1000;
const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const QUEUED_JOB_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ACTIVE_JOBS_PER_USER = 100;
const MAX_STORED_OBJECT_BYTES = 16_000;

function loopbackHostname(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname.toLowerCase());
}

function normalizeActionPayload(actionType: string, value: unknown): Record<string, unknown> {
  const payload = objectValue(value);
  if (jsonSizeBytes(payload) > 4_000) fail(400, "Control job payload is too large");
  if (actionType === "system_info") {
    const sections = arrayValue(payload.sections).map((row) => String(row));
    const invalid = sections.filter((section) => !["os", "runtime", "agent"].includes(section));
    if (invalid.length) fail(400, `Unsupported system_info section: ${invalid[0]}`);
    return { sections: sections.length ? [...new Set(sections)] : ["os", "runtime", "agent"] };
  }
  if (actionType === "open_url") {
    const raw = typeof payload.url === "string" ? payload.url.trim() : "";
    if (!raw) fail(400, "open_url requires a URL up to 2048 characters");
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      fail(400, "open_url requires a valid URL");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
      fail(400, "open_url permits only credential-free http/https URLs");
    }
    if (url.protocol === "http:" && !loopbackHostname(url.hostname)) {
      fail(400, "open_url permits plaintext http only for loopback URLs; use https for remote URLs");
    }
    const normalized = url.toString();
    if (normalized.length > 2048) fail(400, "open_url requires a URL up to 2048 characters after normalization");
    return { url: normalized };
  }
  if (actionType === "show_notification") {
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    const body = typeof payload.body === "string" ? payload.body.trim() : "";
    if (!title || title.length > 120) fail(400, "show_notification requires a title between 1 and 120 characters");
    if (!body || body.length > 500) fail(400, "show_notification requires a body between 1 and 500 characters");
    return { title, body };
  }
  fail(400, "Unsupported control action type");
}

function requireControlDevice(device: any): void {
  if (!device) fail(404, "Device not found");
  if (device.status !== "active") fail(409, "Device has been revoked");
  if (device.surface !== "desktop") fail(400, "Control jobs currently require a desktop device");
  const scopes = arrayValue(device.scopes).map((scope) => String(scope));
  if (!scopes.includes("desktop.control")) fail(403, "Device is missing required scope desktop.control");
}

async function getStateTx(tx: any, userId: number): Promise<any> {
  await tx.insert(deviceControlStates).values({ userId }).onConflictDoNothing();
  const rows = await tx.select().from(deviceControlStates).where(eq(deviceControlStates.userId, userId)).for("update");
  return rows[0];
}

async function auditTx(tx: any, input: {
  userId: number;
  jobDbId?: number | null;
  agentDbId?: number | null;
  eventType: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  await tx.insert(deviceControlAuditEvents).values({
    userId: input.userId,
    jobDbId: input.jobDbId ?? null,
    agentDbId: input.agentDbId ?? null,
    eventType: input.eventType,
    payload: objectValue(input.payload),
  });
}

async function getDeviceTx(tx: any, userId: number, deviceId: string): Promise<any> {
  const rows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, deviceId), eq(deviceIdentities.userId, userId))).for("update");
  return rows[0] ?? null;
}

async function getAgentDeviceTx(tx: any, agent: any): Promise<any> {
  const rows = await tx.select().from(deviceIdentities).where(eq(deviceIdentities.id, agent.deviceDbId)).for("update");
  return rows[0] ?? null;
}

async function requireActiveUserTx(tx: any, userId: number): Promise<void> {
  // NO KEY UPDATE serializes with account suspension without blocking the
  // key-share check PostgreSQL performs when audit rows reference users.
  const rows = await tx.select({ active: usersTable.active }).from(usersTable).where(eq(usersTable.id, userId)).for("no key update");
  if (!rows[0] || rows[0].active === false) fail(403, "Account suspended");
}

function jobFingerprint(job: any): string {
  return fingerprint({ deviceDbId: job.deviceDbId, actionType: job.actionType, payload: objectValue(job.payload), businessId: job.businessId ?? null });
}

function redactAgent(agent: any): Record<string, unknown> {
  const { secretHash: _secretHash, ...safe } = agent ?? {};
  return safe;
}

export async function createDeviceControlPairingCode(userId: number, input: { deviceId: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const device = await getDeviceTx(tx, userId, input.deviceId);
    requireControlDevice(device);
    const code = `dcp_${randomBytes(24).toString("hex")}`;
    const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);
    const inserted = await tx.insert(deviceControlPairingCodes).values({
      codeHash: sha256(code),
      userId,
      deviceDbId: device.id,
      expiresAt,
    }).returning();
    await auditTx(tx, {
      userId,
      eventType: "pairing_code.created",
      payload: { deviceId: device.deviceId, expiresAt: expiresAt.toISOString() },
    });
    return {
      pairingCode: {
        code,
        deviceId: device.deviceId,
        expiresAt,
        createdAt: inserted[0]?.createdAt,
      },
    };
  }));
}

export async function pairDeviceControlAgent(input: {
  code: string;
  deviceId: string;
  name: string;
  metadata?: Record<string, unknown>;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const codeHash = sha256(input.code.trim());
    const rows = await tx.select().from(deviceControlPairingCodes).where(eq(deviceControlPairingCodes.codeHash, codeHash));
    const pairing = rows[0];
    if (!pairing || pairing.usedAt || pairing.expiresAt.getTime() <= Date.now()) fail(401, "Pairing code is invalid, expired or already used");
    const deviceRows = await tx.select().from(deviceIdentities).where(eq(deviceIdentities.id, pairing.deviceDbId)).for("update");
    const device = deviceRows[0];
    if (!device || device.deviceId !== input.deviceId) fail(401, "Pairing code does not match this device");
    requireControlDevice(device);
    await requireActiveUserTx(tx, pairing.userId);

    const claimed = await tx.update(deviceControlPairingCodes)
      .set({ usedAt: new Date() })
      .where(and(eq(deviceControlPairingCodes.id, pairing.id), isNull(deviceControlPairingCodes.usedAt)))
      .returning();
    if (!claimed[0]) fail(409, "Pairing code was already used");

    const token = `dca_${randomBytes(32).toString("hex")}`;
    const inserted = await tx.insert(deviceControlAgents).values({
      agentId: publicId("dca"),
      userId: pairing.userId,
      deviceDbId: pairing.deviceDbId,
      name: input.name,
      status: "active",
      secretHash: sha256(token),
      metadata: boundedObject(input.metadata, "Control agent metadata", 4_000),
      lastSeenAt: new Date(),
    }).returning();
    const agent = inserted[0];
    if (!agent) fail(500, "Control agent could not be created");
    await auditTx(tx, {
      userId: pairing.userId,
      agentDbId: agent.id,
      eventType: "agent.paired",
      payload: { deviceId: device.deviceId, agentId: agent.agentId, name: agent.name },
    });
    return { agent: { ...redactAgent(agent), token } };
  }));
}

export async function authenticateDeviceControlAgent(token: string): Promise<any | null> {
  const normalized = token.trim();
  if (!normalized.startsWith("dca_")) return null;
  const rows = await db.select().from(deviceControlAgents).where(eq(deviceControlAgents.secretHash, sha256(normalized)));
  const agent = rows[0];
  if (!agent || agent.status !== "active") return null;
  return agent;
}

export async function createDeviceControlJob(userId: number, input: {
  deviceId: string;
  actionType: string;
  payload?: unknown;
  businessId?: number;
  idempotencyKey: string;
}) {
  return capture(async () => {
    // Resolve outside the job transaction: the resolver uses the shared pool,
    // so awaiting it while holding a transaction connection can starve the pool
    // during a burst of scoped control jobs.
    const businessContext = input.businessId == null ? null : await resolveBusinessContext({ userId, businessId: input.businessId });
    if (input.businessId != null && !businessContext) fail(404, "Business not found");
    return db.transaction(async (tx) => {
    const device = await getDeviceTx(tx, userId, input.deviceId);
    if (!device) fail(404, "Device not found");
    const payload = normalizeActionPayload(input.actionType, input.payload);
    const existingRows = await tx.select().from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, userId),
      eq(deviceControlJobs.idempotencyKey, input.idempotencyKey),
    ));
    const existing = existingRows[0];
    const expectedFingerprint = fingerprint({ deviceDbId: device.id, actionType: input.actionType, payload, businessId: businessContext?.businessId ?? null });
    if (existing) {
      if (jobFingerprint(existing) !== expectedFingerprint) fail(409, "Control job idempotency key was already used with different parameters");
      return { duplicate: true, job: existing };
    }
    requireControlDevice(device);
    const state = await getStateTx(tx, userId);
    if (state?.halted) fail(409, "Desktop control is stopped; resume control before creating jobs");
    await expireStaleJobsTx(tx, userId, {});
    const activeCounts = await tx.select({ count: sql<number>`count(*)::int` }).from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, userId),
      inArray(deviceControlJobs.status, ["queued", ...RUNNING_JOB_STATUSES]),
    ));
    if (Number(activeCounts[0]?.count ?? 0) >= MAX_ACTIVE_JOBS_PER_USER) fail(429, "Too many unfinished desktop-control jobs; wait for completion or cancel jobs first");
    const inserted = await tx.insert(deviceControlJobs).values({
      jobId: publicId("dcj"),
      userId,
      businessId: businessContext?.businessId ?? null,
      deviceDbId: device.id,
      actionType: input.actionType,
      payload,
      businessContext: businessContext ? freezeBusinessContext(businessContext) : null,
      status: "queued",
      createdBy: "user",
      riskLevel: "low",
      idempotencyKey: input.idempotencyKey,
    }).returning();
    const job = inserted[0];
    if (!job) fail(500, "Control job could not be created");
    await auditTx(tx, {
      userId,
      jobDbId: job.id,
      eventType: "job.created",
      payload: { jobId: job.jobId, actionType: job.actionType, deviceId: device.deviceId, ...(job.businessContext ? { businessContext: job.businessContext } : {}) },
    });
    return { duplicate: false, job };
    });
  });
}

export async function listDeviceControlJobs(userId: number, input: { deviceId?: string; status?: string; businessId?: number; limit?: number }) {
  return capture(async () => {
    await db.transaction(async (tx) => { await expireStaleJobsTx(tx, userId); });
    let deviceDbId: number | null = null;
    if (input.deviceId) {
      const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, input.deviceId), eq(deviceIdentities.userId, userId)));
      if (!deviceRows[0]) fail(404, "Device not found");
      deviceDbId = deviceRows[0].id;
    }
    const predicates = [eq(deviceControlJobs.userId, userId)];
    if (input.businessId != null) {
      if (!(await resolveBusinessContext({ userId, businessId: input.businessId }))) fail(404, "Business not found");
      predicates.push(eq(deviceControlJobs.businessId, input.businessId));
    }
    if (deviceDbId !== null) predicates.push(eq(deviceControlJobs.deviceDbId, deviceDbId));
    if (input.status) predicates.push(eq(deviceControlJobs.status, input.status));
    const jobs = await db.select().from(deviceControlJobs)
      .where(and(...predicates))
      .orderBy(desc(deviceControlJobs.createdAt))
      .limit(Math.min(Math.max(input.limit ?? 50, 1), 200));
    return { jobs };
  });
}

export async function getDeviceControlJob(userId: number, jobId: string) {
  return capture(async () => {
    await db.transaction(async (tx) => { await expireStaleJobsTx(tx, userId); });
    const rows = await db.select().from(deviceControlJobs).where(and(eq(deviceControlJobs.jobId, jobId), eq(deviceControlJobs.userId, userId)));
    const job = rows[0];
    if (!job) fail(404, "Control job not found");
    const audit = await db.select().from(deviceControlAuditEvents)
      .where(and(eq(deviceControlAuditEvents.userId, userId), eq(deviceControlAuditEvents.jobDbId, job.id)))
      .orderBy(asc(deviceControlAuditEvents.createdAt))
      .limit(200);
    return { job, audit };
  });
}

export async function cancelDeviceControlJob(userId: number, jobId: string, input: { reason?: string; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(deviceControlJobs).where(and(eq(deviceControlJobs.jobId, jobId), eq(deviceControlJobs.userId, userId))).for("update");
    const job = rows[0];
    if (!job) fail(404, "Control job not found");
    const cancellationAuditRows = await tx.select().from(deviceControlAuditEvents).where(and(
      eq(deviceControlAuditEvents.userId, userId),
      eq(deviceControlAuditEvents.jobDbId, job.id),
      eq(deviceControlAuditEvents.eventType, "job.cancel_requested"),
    )).orderBy(desc(deviceControlAuditEvents.createdAt)).limit(1);
    const cancellationAudit = cancellationAuditRows[0];
    if (cancellationAudit) {
      const payload = objectValue(cancellationAudit.payload);
      if (payload.idempotencyKey === input.idempotencyKey && (payload.reason ?? null) === (input.reason ?? null)) return { duplicate: true, job };
      fail(409, "Control job cancellation was already requested with different parameters");
    }
    if (TERMINAL_JOB_STATUSES.has(job.status)) fail(409, `Control job is already ${job.status}`);
    if (job.cancelRequested) fail(409, "Control job cancellation was already requested");
    let next = job;
    const now = new Date();
    if (job.status === "queued") {
      const updated = await tx.update(deviceControlJobs).set({
        status: "cancelled",
        error: input.reason ?? "Cancelled by user",
        completedAt: now,
        updatedAt: now,
      }).where(eq(deviceControlJobs.id, job.id)).returning();
      next = updated[0] ?? job;
    } else {
      const updated = await tx.update(deviceControlJobs).set({
        cancelRequested: true,
        updatedAt: now,
      }).where(eq(deviceControlJobs.id, job.id)).returning();
      next = updated[0] ?? job;
    }
    await auditTx(tx, {
      userId,
      jobDbId: job.id,
      agentDbId: job.agentDbId,
      eventType: "job.cancel_requested",
      payload: { jobId: job.jobId, reason: input.reason ?? null, idempotencyKey: input.idempotencyKey, immediate: job.status === "queued" },
    });
    return { duplicate: false, job: next };
  }));
}

export async function emergencyStopDeviceControl(userId: number, input: { reason?: string }) {
  return capture(async () => db.transaction(async (tx) => {
    await getStateTx(tx, userId);
    const now = new Date();
    await tx.update(deviceControlStates).set({
      halted: true,
      haltReason: input.reason ?? "Emergency stop",
      haltedAt: now,
      updatedAt: now,
    }).where(eq(deviceControlStates.userId, userId));
    const queued = await tx.update(deviceControlJobs).set({
      status: "cancelled",
      error: input.reason ?? "Emergency stop",
      completedAt: now,
      updatedAt: now,
    }).where(and(eq(deviceControlJobs.userId, userId), eq(deviceControlJobs.status, "queued"))).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
    const running = await tx.update(deviceControlJobs).set({
      cancelRequested: true,
      updatedAt: now,
    }).where(and(eq(deviceControlJobs.userId, userId), inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES))).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
    for (const job of [...queued, ...running]) {
      await auditTx(tx, {
        userId,
        jobDbId: job.id,
        agentDbId: job.agentDbId,
        eventType: "job.emergency_stop",
        payload: { jobId: job.jobId, reason: input.reason ?? "Emergency stop", immediate: queued.some((queuedJob: any) => queuedJob.id === job.id) },
      });
    }
    await auditTx(tx, {
      userId,
      eventType: "control.emergency_stop",
      payload: { reason: input.reason ?? "Emergency stop", cancelledQueuedJobs: queued.length, cancellationRequestedRunningJobs: running.length },
    });
    return { halted: true, cancelledQueuedJobs: queued.length, cancellationRequestedRunningJobs: running.length };
  }));
}

export async function resumeDeviceControl(userId: number) {
  return capture(async () => db.transaction(async (tx) => {
    await getStateTx(tx, userId);
    const now = new Date();
    await tx.update(deviceControlStates).set({
      halted: false,
      haltReason: null,
      haltedAt: null,
      updatedAt: now,
    }).where(eq(deviceControlStates.userId, userId));
    await auditTx(tx, { userId, eventType: "control.resumed", payload: {} });
    return { halted: false };
  }));
}

export async function getDeviceControlStatus(userId: number) {
  return capture(async () => db.transaction(async (tx) => {
    const state = await getStateTx(tx, userId);
    await expireStaleJobsTx(tx, userId);
    const agents = await tx.select().from(deviceControlAgents).where(eq(deviceControlAgents.userId, userId)).orderBy(desc(deviceControlAgents.pairedAt)).limit(100);
    const jobs = await tx.select().from(deviceControlJobs).where(eq(deviceControlJobs.userId, userId)).orderBy(desc(deviceControlJobs.createdAt)).limit(100);
    const audit = await tx.select().from(deviceControlAuditEvents).where(eq(deviceControlAuditEvents.userId, userId)).orderBy(desc(deviceControlAuditEvents.createdAt)).limit(100);
    return {
      state,
      agents: agents.map(redactAgent),
      jobs: jobs.map((job: any) => ({
        jobId: job.jobId,
        deviceDbId: job.deviceDbId,
        actionType: job.actionType,
        status: job.status,
        riskLevel: job.riskLevel,
        error: job.error,
        cancelRequested: job.cancelRequested,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
      })),
      audit: audit.map((event: any) => ({
        id: event.id,
        jobDbId: event.jobDbId,
        agentDbId: event.agentDbId,
        eventType: event.eventType,
        createdAt: event.createdAt,
      })),
    };
  }));
}

export async function revokeDeviceControlAgent(userId: number, agentId: string, input: { reason?: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(deviceControlAgents).where(and(eq(deviceControlAgents.agentId, agentId), eq(deviceControlAgents.userId, userId))).for("update");
    const agent = rows[0];
    if (!agent) fail(404, "Control agent not found");
    if (agent.status !== "active") return { duplicate: true, agent: redactAgent(agent) };
    const now = new Date();
    const updated = await tx.update(deviceControlAgents).set({
      status: "revoked",
      revokedAt: now,
      updatedAt: now,
    }).where(eq(deviceControlAgents.id, agent.id)).returning();
    const interrupted = await tx.update(deviceControlJobs).set({
      status: "cancelled",
      error: "Agent revoked before completion",
      cancelRequested: false,
      leaseExpiresAt: null,
      completedAt: now,
      updatedAt: now,
    }).where(and(
      eq(deviceControlJobs.userId, userId),
      eq(deviceControlJobs.agentDbId, agent.id),
      inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES),
    )).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
    for (const job of interrupted) {
      await auditTx(tx, {
        userId,
        jobDbId: job.id,
        agentDbId: agent.id,
        eventType: "job.agent_revoked",
        payload: { jobId: job.jobId, agentId: agent.agentId, reason: input.reason ?? null },
      });
    }
    await auditTx(tx, {
      userId,
      agentDbId: agent.id,
      eventType: "agent.revoked",
      payload: { agentId: agent.agentId, reason: input.reason ?? null, interruptedRunningJobs: interrupted.length },
    });
    return { duplicate: false, agent: redactAgent(updated[0] ?? agent) };
  }));
}

export async function revokeControlArtifactsForDeviceTx(tx: any, userId: number, deviceDbId: number, reason?: string): Promise<{ revokedAgents: number; cancelledJobs: number }> {
  const now = new Date();
  const agents = await tx.update(deviceControlAgents).set({
    status: "revoked",
    revokedAt: now,
    updatedAt: now,
  }).where(and(
    eq(deviceControlAgents.userId, userId),
    eq(deviceControlAgents.deviceDbId, deviceDbId),
    eq(deviceControlAgents.status, "active"),
  )).returning({ id: deviceControlAgents.id, agentId: deviceControlAgents.agentId });
  const jobs = await tx.update(deviceControlJobs).set({
    status: "cancelled",
    error: reason ? `Device revoked before completion: ${reason}` : "Device revoked before completion",
    cancelRequested: false,
    leaseExpiresAt: null,
    completedAt: now,
    updatedAt: now,
  }).where(and(
    eq(deviceControlJobs.userId, userId),
    eq(deviceControlJobs.deviceDbId, deviceDbId),
    inArray(deviceControlJobs.status, ["queued", ...RUNNING_JOB_STATUSES]),
  )).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
  for (const job of jobs) {
    await auditTx(tx, {
      userId,
      jobDbId: job.id,
      agentDbId: job.agentDbId,
      eventType: "job.device_revoked",
      payload: { jobId: job.jobId, reason: reason ?? null },
    });
  }
  for (const agent of agents) {
    await auditTx(tx, {
      userId,
      agentDbId: agent.id,
      eventType: "agent.device_revoked",
      payload: { agentId: agent.agentId, reason: reason ?? null },
    });
  }
  await auditTx(tx, {
    userId,
    eventType: "control.device_revoked",
    payload: { reason: reason ?? null, revokedAgents: agents.length, cancelledJobs: jobs.length, agentIds: agents.map((agent: any) => agent.agentId), jobIds: jobs.map((job: any) => job.jobId) },
  });
  return { revokedAgents: agents.length, cancelledJobs: jobs.length };
}

async function expireStaleJobsTx(tx: any, userId: number, input: { deviceDbId?: number; agentDbId?: number } = {}): Promise<any[]> {
  const now = new Date();
  const predicates = [
    eq(deviceControlJobs.userId, userId),
    inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES),
    lt(deviceControlJobs.leaseExpiresAt, now),
  ];
  if (input.deviceDbId) predicates.push(eq(deviceControlJobs.deviceDbId, input.deviceDbId));
  if (input.agentDbId) predicates.push(eq(deviceControlJobs.agentDbId, input.agentDbId));
  const expired = await tx.update(deviceControlJobs).set({
    status: "failed",
    error: "Agent lease expired before completion",
    cancelRequested: false,
    leaseExpiresAt: null,
    completedAt: now,
    updatedAt: now,
  }).where(and(...predicates)).returning();
  for (const stale of expired) {
    await auditTx(tx, {
      userId,
      jobDbId: stale.id,
      agentDbId: stale.agentDbId,
      eventType: "job.lease_expired",
      payload: { jobId: stale.jobId },
    });
  }
  const queuedPredicates = [
    eq(deviceControlJobs.userId, userId),
    eq(deviceControlJobs.status, "queued"),
    lt(deviceControlJobs.createdAt, new Date(now.getTime() - QUEUED_JOB_TTL_MS)),
  ];
  if (input.deviceDbId) queuedPredicates.push(eq(deviceControlJobs.deviceDbId, input.deviceDbId));
  const expiredQueued = await tx.update(deviceControlJobs).set({
    status: "cancelled",
    error: "Queued control job expired before an agent picked it up",
    cancelRequested: false,
    leaseExpiresAt: null,
    completedAt: now,
    updatedAt: now,
  }).where(and(...queuedPredicates)).returning();
  for (const stale of expiredQueued) {
    await auditTx(tx, {
      userId,
      jobDbId: stale.id,
      agentDbId: stale.agentDbId,
      eventType: "job.queued_expired",
      payload: { jobId: stale.jobId, queuedTtlMs: QUEUED_JOB_TTL_MS },
    });
  }
  return expired;
}

async function validateAgentForControlTx(tx: any, agent: any): Promise<any> {
  if (!agent) fail(401, "Control agent is revoked or unknown");
  const device = await getAgentDeviceTx(tx, agent);
  requireControlDevice(device);
  if (device.userId !== agent.userId) fail(403, "Control agent/device ownership mismatch");
  await requireActiveUserTx(tx, agent.userId);
  const agentRows = await tx.select().from(deviceControlAgents).where(eq(deviceControlAgents.id, agent.id)).for("no key update");
  const currentAgent = agentRows[0];
  if (!currentAgent || currentAgent.status !== "active") fail(401, "Control agent is revoked or unknown");
  return device;
}

export async function heartbeatDeviceControlAgent(agent: any) {
  return capture(async () => db.transaction(async (tx) => {
    await validateAgentForControlTx(tx, agent);
    const now = new Date();
    await tx.update(deviceControlAgents).set({ lastSeenAt: now, updatedAt: now }).where(eq(deviceControlAgents.id, agent.id));
    const state = await getStateTx(tx, agent.userId);
    const cancellationRows = await tx.select({ jobId: deviceControlJobs.jobId }).from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, agent.userId),
      eq(deviceControlJobs.deviceDbId, agent.deviceDbId),
      eq(deviceControlJobs.cancelRequested, true),
      inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES),
    ));
    return { ok: true, halted: Boolean(state?.halted), at: now, cancellations: cancellationRows.map((job: any) => job.jobId) };
  }));
}

export async function pollDeviceControlJobs(agent: any) {
  return capture(async () => db.transaction(async (tx) => {
    await validateAgentForControlTx(tx, agent);
    const now = new Date();
    await tx.update(deviceControlAgents).set({ lastSeenAt: now, updatedAt: now }).where(eq(deviceControlAgents.id, agent.id));
    const state = await getStateTx(tx, agent.userId);

    await expireStaleJobsTx(tx, agent.userId, { deviceDbId: agent.deviceDbId });

    const cancellationRows = await tx.select().from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, agent.userId),
      eq(deviceControlJobs.deviceDbId, agent.deviceDbId),
      eq(deviceControlJobs.cancelRequested, true),
      inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES),
    ));
    const cancellations = cancellationRows.map((job: any) => job.jobId);
    if (state?.halted) return { halted: true, job: null, cancellations };

    const candidates = await tx.select().from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, agent.userId),
      eq(deviceControlJobs.deviceDbId, agent.deviceDbId),
      eq(deviceControlJobs.status, "queued"),
    )).orderBy(asc(deviceControlJobs.createdAt)).limit(1);
    const candidate = candidates[0];
    if (!candidate) return { halted: false, job: null, cancellations };

    const leaseExpiresAt = new Date(Date.now() + LEASE_MS);
    const claimed = await tx.update(deviceControlJobs).set({
      status: "running",
      agentDbId: agent.id,
      leaseExpiresAt,
      startedAt: now,
      updatedAt: now,
    }).where(and(eq(deviceControlJobs.id, candidate.id), eq(deviceControlJobs.status, "queued"))).returning();
    const job = claimed[0];
    if (!job) return { halted: false, job: null, cancellations };
    await auditTx(tx, {
      userId: agent.userId,
      jobDbId: job.id,
      agentDbId: agent.id,
      eventType: "job.claimed",
      payload: { jobId: job.jobId, actionType: job.actionType, leaseExpiresAt: leaseExpiresAt.toISOString() },
    });
    return {
      halted: false,
      job: {
        jobId: job.jobId,
        actionType: job.actionType,
        payload: job.payload,
        status: job.status,
        startedAt: job.startedAt,
        leaseExpiresAt: job.leaseExpiresAt,
      },
      cancellations,
    };
  }));
}

export async function completeDeviceControlJob(agent: any, jobId: string, input: {
  status: "succeeded" | "failed" | "cancelled";
  result?: unknown;
  error?: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    await validateAgentForControlTx(tx, agent);
    await expireStaleJobsTx(tx, agent.userId, { deviceDbId: agent.deviceDbId });
    const rows = await tx.select().from(deviceControlJobs).where(and(
      eq(deviceControlJobs.jobId, jobId),
      eq(deviceControlJobs.userId, agent.userId),
      eq(deviceControlJobs.deviceDbId, agent.deviceDbId),
    )).for("update");
    const job = rows[0];
    if (!job) fail(404, "Control job not found for this agent");
    if (job.agentDbId !== agent.id) fail(403, "Control job is claimed by a different agent");
    const resultObject = objectValue(input.result);
    if (jsonSizeBytes(resultObject) > MAX_STORED_OBJECT_BYTES) fail(400, "Control job result is too large");
    const error = typeof input.error === "string" && input.error.trim() ? input.error.trim().slice(0, 1000) : null;
    if (input.status === "failed" && !error) fail(400, "A failed control job requires an error");
    if (TERMINAL_JOB_STATUSES.has(job.status)) {
      const expectedResult = input.status === "succeeded" ? resultObject : null;
      const sameTerminalResult = job.status === input.status
        && fingerprint(job.result ?? null) === fingerprint(expectedResult)
        && (job.error ?? null) === error;
      if (sameTerminalResult) return { duplicate: true, job };
      fail(409, "Control job was already completed with a different result");
    }
    if (!RUNNING_JOB_STATUSES.includes(job.status)) fail(409, `Control job is ${job.status}`);
    const now = new Date();
    const updated = await tx.update(deviceControlJobs).set({
      status: input.status,
      result: input.status === "succeeded" ? resultObject : null,
      error,
      cancelRequested: false,
      leaseExpiresAt: null,
      completedAt: now,
      updatedAt: now,
    }).where(eq(deviceControlJobs.id, job.id)).returning();
    const next = updated[0] ?? job;
    await auditTx(tx, {
      userId: agent.userId,
      jobDbId: job.id,
      agentDbId: agent.id,
      eventType: `job.${input.status}`,
      payload: { jobId: job.jobId, actionType: job.actionType, error },
    });
    return { duplicate: false, job: next };
  }));
}
