import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { BrowserContext, Page } from "playwright";
import { and, desc, eq } from "drizzle-orm";
import {
  computerBrowserEvents,
  computerBrowserSessions,
  db,
  deviceControlSessions,
  deviceIdentities,
  type ComputerBrowserSession,
} from "@workspace/db";
import { assertPublicNavigation, createBrowserContext } from "../browser/crawler";
import {
  browserInterfaceSummary,
  executeBrowserWorkflowStep,
  normalizeBrowserWorkflowSteps,
} from "../browser-intelligence";
import { secretSite } from "../browser/agent";
import { resolveBusinessContext } from "../business-context";
import { createDeviceControlJob } from "../device-control";

export const COMPUTER_BROWSER_CONTRACT_VERSION = "ascension.computer-browser.v1";
export const COMPUTER_BROWSER_EXECUTION_PLANES = ["server_browser", "device_agent"] as const;
export const COMPUTER_BROWSER_STATUSES = ["active", "paused", "awaiting_human", "completed", "failed", "terminated"] as const;
const MAX_STEPS = 20;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

type Metadata = Record<string, unknown>;

export class ComputerBrowserOperationError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "computer_browser_error") {
    super(message);
    this.name = "ComputerBrowserOperationError";
  }
}

function fail(status: number, code: string, message: string): never {
  throw new ComputerBrowserOperationError(message, status, code);
}

function objectOf(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function boundedText(value: unknown, name: string, max: number, required = false): string {
  if (value == null || value === "") {
    if (required) fail(400, "invalid_input", `${name} is required`);
    return "";
  }
  if (typeof value !== "string") fail(400, "invalid_input", `${name} must be a string`);
  const normalized = String(value).trim();
  if (!normalized || normalized.length > max) fail(400, "invalid_input", `${name} must be between 1 and ${max} characters`);
  return normalized;
}

function idempotencyKey(value: unknown): string {
  const key = boundedText(value, "idempotencyKey", 200, true);
  if (!/^[\w:.-]{4,200}$/.test(key)) fail(400, "invalid_idempotency_key", "idempotencyKey must be bounded alphanumeric punctuation");
  return key;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function nowIso(): string {
  return new Date().toISOString();
}

interface ServerBrowserRuntime {
  context: BrowserContext;
  page: Page;
  errors: string[];
  createdAt: number;
}

const serverBrowserRuntimes = new Map<number, ServerBrowserRuntime>();
const eventBus = new EventEmitter();
eventBus.setMaxListeners(1000);

function eventChannel(sessionDbId: number): string {
  return `computer-browser:${sessionDbId}`;
}

export function subscribeComputerBrowserEvents(sessionDbId: number, listener: (event: Metadata) => void): () => void {
  const channel = eventChannel(sessionDbId);
  eventBus.on(channel, listener);
  return () => eventBus.off(channel, listener);
}

function wirePageErrors(page: Page, errors: string[]): void {
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(`${message.type()}: ${message.text()}`.slice(0, 500));
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`.slice(0, 500)));
  page.on("requestfailed", (request) => errors.push(`requestfailed: ${request.url()}`.slice(0, 500)));
}

function pngDimensions(screenshot: Buffer | null): { width: number; height: number } | null {
  if (!screenshot || screenshot.length < 24) return null;
  const pngSignature = "89504e470d0a1a0a";
  if (screenshot.subarray(0, 8).toString("hex") !== pngSignature) return null;
  return { width: screenshot.readUInt32BE(16), height: screenshot.readUInt32BE(20) };
}

async function interfaceSnapshot(page: Page): Promise<Metadata> {
  const basic = await browserInterfaceSummary(page);
  const aria = await page.locator("body").ariaSnapshot().catch(() => "");
  const interactiveElements = await page.evaluate(new Function(`
    const elements = Array.from(document.querySelectorAll("button, a[href], input, select, textarea, [role='button'], [contenteditable='true']"));
    return elements.slice(0, 50).map((element, index) => {
      const rect = element.getBoundingClientRect();
      const tag = element.tagName.toLowerCase();
      const rawText = element.innerText || "";
      return {
        index,
        tag,
        text: rawText.replace(/\s+/g, " ").trim().slice(0, 160),
        ariaLabel: (element.getAttribute("aria-label") || "").slice(0, 160),
        inputType: tag === "input" ? (element.getAttribute("type") || "text") : tag,
        enabled: !element.disabled,
        visible: rect.width > 0 && rect.height > 0,
        bounds: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      };
    });
  `) as () => Array<Record<string, unknown>>).catch(() => []);
  const screenshot = await page.screenshot({ type: "png" }).catch(() => null);
  const dimensions = pngDimensions(screenshot);
  return {
    ...basic,
    accessibilityTreeSha256: aria ? sha256(aria) : null,
    accessibilityTreeExcerpt: aria ? aria.slice(0, 2000) : "",
    interactiveElementCount: interactiveElements.length,
    interactiveElements: interactiveElements.slice(0, 20),
    visualEvidenceSha256: screenshot ? sha256(screenshot) : null,
    visualEvidenceBytes: screenshot?.length ?? 0,
    visualViewport: dimensions,
    interpretation: {
      dom: true,
      accessibilityTree: Boolean(aria),
      interactiveElements: interactiveElements.length > 0,
      visualEvidence: Boolean(screenshot),
      visualChangeDetection: "sha256 comparison across controlled steps",
      semanticVisionModel: false,
      rawScreenshotExposed: false,
    },
  };
}

async function insertEvent(session: ComputerBrowserSession, eventType: string, summary: string, details: Metadata = {}, actor = "system"): Promise<void> {
  const [event] = await db.insert(computerBrowserEvents).values({
    sessionDbId: session.id,
    userId: session.userId,
    eventType: eventType.slice(0, 120),
    actor: actor.slice(0, 80),
    summary: summary.slice(0, 1000),
    details,
  }).returning();
  if (event) {
    eventBus.emit(eventChannel(session.id), {
      id: event.id,
      sessionId: session.sessionId,
      eventType: event.eventType,
      actor: event.actor,
      summary: event.summary,
      details: event.details,
      createdAt: event.createdAt.toISOString(),
    });
  }
}

function publicSession(session: ComputerBrowserSession): Metadata {
  return {
    sessionId: session.sessionId,
    executionPlane: session.executionPlane,
    status: session.status,
    businessId: session.businessId,
    startUrl: session.startUrl,
    currentUrl: session.currentUrl,
    currentTitle: session.currentTitle,
    currentDomSha256: session.currentDomSha256,
    viewportVisibility: session.viewportVisibility,
    intervention: session.intervention,
    recoveryCount: session.recoveryCount,
    lastCheckpoint: session.lastCheckpoint,
    outcome: session.outcome,
    expiresAt: session.expiresAt?.toISOString() ?? null,
    lastActivityAt: session.lastActivityAt?.toISOString() ?? null,
    terminatedAt: session.terminatedAt?.toISOString() ?? null,
    terminationReason: session.terminationReason,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
}

async function requireSession(userId: number, sessionId: string): Promise<ComputerBrowserSession> {
  const [session] = await db.select().from(computerBrowserSessions)
    .where(and(eq(computerBrowserSessions.userId, userId), eq(computerBrowserSessions.sessionId, sessionId)))
    .limit(1);
  if (!session) fail(404, "session_not_found", "Computer/browser session not found");
  if (session.expiresAt && session.expiresAt.getTime() <= Date.now() && !["terminated", "completed", "failed"].includes(session.status)) {
    const [updated] = await db.update(computerBrowserSessions).set({ status: "terminated", terminatedAt: new Date(), terminationReason: "Session expired", updatedAt: new Date() })
      .where(eq(computerBrowserSessions.id, session.id)).returning();
    await insertEvent(updated ?? session, "session_expired", "Computer/browser session expired", {}, "system");
    return updated ?? session;
  }
  return session;
}

async function requireOwnedBusiness(userId: number, businessId?: number): Promise<void> {
  if (businessId !== undefined && !(await resolveBusinessContext({ userId, businessId }))) {
    fail(404, "business_not_found", "Business not found");
  }
}

async function verifyDeviceControlSession(userId: number, sessionRef: string, businessId?: number): Promise<{ id: number; sessionId: string }> {
  const [row] = await db.select().from(deviceControlSessions)
    .where(and(eq(deviceControlSessions.userId, userId), eq(deviceControlSessions.sessionId, sessionRef)))
    .limit(1);
  if (!row) fail(404, "device_control_session_not_found", "Device control session not found");
  if (row.status !== "active") fail(409, "device_control_session_inactive", `Device control session is ${row.status}`);
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) fail(409, "device_control_session_expired", "Device control session has expired");
  if (businessId != null && row.businessId != null && row.businessId !== businessId) fail(403, "business_scope_mismatch", "Device control session is scoped to a different business");
  if (row.accessLevel < 2) fail(403, "insufficient_device_access", "Device control session access level is insufficient for controlled operation");
  return { id: row.id, sessionId: row.sessionId };
}

async function createServerRuntime(sessionDbId: number, startUrl: string): Promise<ServerBrowserRuntime> {
  const context = await createBrowserContext();
  const page = await context.newPage();
  const errors: string[] = [];
  wirePageErrors(page, errors);
  await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
  const runtime = { context, page, errors, createdAt: Date.now() };
  serverBrowserRuntimes.set(sessionDbId, runtime);
  return runtime;
}

async function runtimeForSession(session: ComputerBrowserSession): Promise<{ runtime: ServerBrowserRuntime; recovered: boolean }> {
  const existing = serverBrowserRuntimes.get(session.id);
  if (existing && !existing.page.isClosed()) return { runtime: existing, recovered: false };
  const checkpoint = objectOf(session.lastCheckpoint);
  const resumeUrl = typeof checkpoint.url === "string" && checkpoint.url ? checkpoint.url : session.startUrl;
  if (!resumeUrl) fail(409, "session_not_recoverable", "No browser checkpoint exists for session recovery");
  try {
    assertPublicNavigation(resumeUrl);
  } catch {
    fail(409, "session_checkpoint_not_navigable", "Persisted browser checkpoint is not an authorized public navigation target; human review is required");
  }
  const prior = serverBrowserRuntimes.get(session.id);
  if (prior) await prior.context.close().catch(() => undefined);
  serverBrowserRuntimes.delete(session.id);
  const runtime = await createServerRuntime(session.id, resumeUrl);
  return { runtime, recovered: true };
}

async function persistInterface(session: ComputerBrowserSession, snapshot: Metadata, patch: Metadata = {}): Promise<ComputerBrowserSession> {
  const checkpoint = {
    ...objectOf(session.lastCheckpoint),
    at: nowIso(),
    url: typeof snapshot.url === "string" ? snapshot.url : null,
    title: typeof snapshot.title === "string" ? snapshot.title : null,
    domSha256: typeof snapshot.domSha256 === "string" ? snapshot.domSha256 : null,
    accessibilityTreeSha256: snapshot.accessibilityTreeSha256 ?? null,
    visualEvidenceSha256: snapshot.visualEvidenceSha256 ?? null,
  };
  const [updated] = await db.update(computerBrowserSessions).set({
    currentUrl: checkpoint.url,
    currentTitle: checkpoint.title,
    currentDomSha256: checkpoint.domSha256,
    lastCheckpoint: checkpoint,
    lastActivityAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  }).where(eq(computerBrowserSessions.id, session.id)).returning();
  return updated ?? session;
}

export async function createComputerBrowserSession(userId: number, input: Metadata): Promise<Metadata> {
  const executionPlane = boundedText(input.executionPlane, "executionPlane", 40, true);
  if (!(COMPUTER_BROWSER_EXECUTION_PLANES as readonly string[]).includes(executionPlane)) fail(400, "invalid_execution_plane", "executionPlane must be server_browser or device_agent");
  const businessId = input.businessId == null ? undefined : Number(input.businessId);
  if (businessId !== undefined && (!Number.isInteger(businessId) || businessId <= 0)) fail(400, "invalid_business", "businessId must be a positive integer");
  await requireOwnedBusiness(userId, businessId);
  const idem = idempotencyKey(input.idempotencyKey);
  const requestFingerprint = sha256(JSON.stringify({
    executionPlane,
    businessId: businessId ?? null,
    startUrl: input.startUrl ?? null,
    deviceControlSessionId: input.deviceControlSessionId ?? null,
    expiresInMinutes: input.expiresInMinutes ?? 120,
  }));
  const [existing] = await db.select().from(computerBrowserSessions)
    .where(and(eq(computerBrowserSessions.userId, userId), eq(computerBrowserSessions.idempotencyKey, idem))).limit(1);
  if (existing) {
    if (objectOf(existing.lastCheckpoint).requestFingerprint !== requestFingerprint) fail(409, "idempotency_conflict", "Computer/browser session idempotency key was already used with different parameters");
    return { duplicate: true, session: publicSession(existing), contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION };
  }

  const expiresInMinutes = input.expiresInMinutes == null ? 120 : Number(input.expiresInMinutes);
  if (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 5 || expiresInMinutes > 120) fail(400, "invalid_expiry", "expiresInMinutes must be between 5 and 120");
  let startUrl: string | null = null;
  let deviceControlDbId: number | null = null;
  let viewportVisibility: Metadata = {};
  if (executionPlane === "server_browser") {
    startUrl = boundedText(input.startUrl, "startUrl", 2048, true);
    try {
      assertPublicNavigation(startUrl);
    } catch (error) {
      fail(400, "invalid_public_navigation", error instanceof Error ? error.message : String(error));
    }
    viewportVisibility = {
      mode: "live_structured_interface_state",
      dom: true,
      accessibilityTree: true,
      visualEvidence: "sha256_hash_only",
      rawScreenshotExposed: false,
      computeViewport: "NEXUS viewport remains the authorized full desktop streaming path",
    };
  } else {
    const deviceSessionRef = boundedText(input.deviceControlSessionId, "deviceControlSessionId", 200, true);
    const deviceSession = await verifyDeviceControlSession(userId, deviceSessionRef, businessId);
    deviceControlDbId = deviceSession.id;
    viewportVisibility = {
      mode: "delegated_device_control_session",
      deviceControlSessionId: deviceSession.sessionId,
      screenPreview: "existing device screen-preview permission path",
      computeViewport: "existing NEXUS viewport grant/proxy path when a compute desktop is used",
    };
  }

  const sessionId = `cbs_${randomUUID().replace(/-/g, "")}`;
  const expiresAt = new Date(Date.now() + Math.min(expiresInMinutes * 60_000, SESSION_TTL_MS));
  const [created] = await db.insert(computerBrowserSessions).values({
    sessionId,
    userId,
    businessId: businessId ?? null,
    executionPlane,
    deviceControlSessionDbId: deviceControlDbId,
    status: "active",
    startUrl,
    viewportVisibility,
    lastCheckpoint: { establishedAt: nowIso(), executionPlane, recoveryAvailable: executionPlane === "server_browser", requestFingerprint },
    expiresAt,
    lastActivityAt: new Date(),
    idempotencyKey: idem,
  }).returning();
  if (!created) fail(500, "session_create_failed", "Computer/browser session could not be created");

  let session = created;
  if (executionPlane === "server_browser" && startUrl) {
    const runtime = await createServerRuntime(session.id, startUrl);
    const snapshot = await interfaceSnapshot(runtime.page);
    session = await persistInterface(session, snapshot);
  }
  await insertEvent(session, "session_established", "Authorized computer/browser session established", {
    executionPlane,
    ownershipVerified: true,
    businessId: businessId ?? null,
    deviceControlLinked: deviceControlDbId != null,
  }, "user");
  return { duplicate: false, session: publicSession(session), contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION };
}
function assertExecutable(session: ComputerBrowserSession): void {
  if (session.status === "awaiting_human") fail(409, "human_intervention_required", "Human intervention is required before execution can continue");
  if (session.status !== "active") fail(409, "session_inactive", `Computer/browser session is ${session.status}`);
}

async function recoverIfNeeded(session: ComputerBrowserSession): Promise<{ session: ComputerBrowserSession; runtime: ServerBrowserRuntime }> {
  const { runtime, recovered } = await runtimeForSession(session);
  if (!recovered) return { session, runtime };
  const [updated] = await db.update(computerBrowserSessions).set({ recoveryCount: session.recoveryCount + 1, updatedAt: new Date() }).where(eq(computerBrowserSessions.id, session.id)).returning();
  const next = updated ?? { ...session, recoveryCount: session.recoveryCount + 1 };
  await insertEvent(next, "session_recovered", "Browser runtime recovered from persisted interface checkpoint", {
    recoveryCount: next.recoveryCount,
    checkpointUrl: objectOf(next.lastCheckpoint).url ?? next.startUrl,
  });
  return { session: next, runtime };
}

async function executeDelegatedDeviceTask(session: ComputerBrowserSession, userId: number, input: Metadata, objective: string): Promise<Metadata> {
  const actionType = boundedText(input.actionType, "actionType", 100, true);
  const deviceSession = session.deviceControlSessionDbId
    ? (await db.select().from(deviceControlSessions).where(eq(deviceControlSessions.id, session.deviceControlSessionDbId)).limit(1))[0]
    : null;
  if (!deviceSession) fail(409, "device_control_session_missing", "Linked device control session is unavailable");
  const [device] = await db.select().from(deviceIdentities).where(eq(deviceIdentities.id, deviceSession.deviceDbId)).limit(1);
  if (!device) fail(409, "device_missing", "Linked device identity is unavailable");
  const result = await createDeviceControlJob(userId, {
    deviceId: device.deviceId,
    actionType: actionType as never,
    payload: objectOf(input.payload),
    businessId: session.businessId ?? undefined,
    sessionId: deviceSession.sessionId,
    idempotencyKey: idempotencyKey(input.idempotencyKey),
  } as never);
  if (objectOf(result).error) fail(Number(objectOf(result).status ?? 400), "device_job_rejected", String(objectOf(result).error));
  await insertEvent(session, "device_task_delegated", "Controlled task delegated through existing device-control authorization", { objective, result }, "system");
  return {
    contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION,
    session: publicSession(session),
    executionPlane: "device_agent",
    delegated: true,
    deviceControlAuthoritative: true,
    result,
  };
}

export async function executeComputerBrowserTask(userId: number, sessionId: string, input: Metadata): Promise<Metadata> {
  let session = await requireSession(userId, sessionId);
  assertExecutable(session);
  const objective = boundedText(input.objective, "objective", 1000, true);
  if (session.executionPlane === "device_agent") return executeDelegatedDeviceTask(session, userId, input, objective);

  let steps;
  try {
    steps = normalizeBrowserWorkflowSteps(input.steps);
  } catch (error) {
    fail(400, "invalid_browser_steps", error instanceof Error ? error.message : String(error));
  }
  if (steps.length > MAX_STEPS) fail(400, "too_many_steps", `A computer/browser task may contain at most ${MAX_STEPS} steps`);
  const taskKey = input.idempotencyKey == null ? null : idempotencyKey(input.idempotencyKey);
  const taskFingerprint = sha256(JSON.stringify({ objective, steps, businessId: session.businessId ?? null, startUrl: session.startUrl ?? null }));
  const priorTask = objectOf(objectOf(session.outcome).taskIdempotency);
  if (taskKey && priorTask.key === taskKey) {
    if (priorTask.fingerprint !== taskFingerprint) fail(409, "idempotency_conflict", "Computer/browser task idempotency key was already used with different parameters");
    const priorOutcome = objectOf(session.outcome);
    return {
      ...priorOutcome,
      duplicate: true,
      contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION,
      session: publicSession(session),
      executionPlane: "server_browser",
    };
  }
  const started = Date.now();
  const recoveredState = await recoverIfNeeded(session);
  session = recoveredState.session;
  const runtime = recoveredState.runtime;
  await insertEvent(session, "task_started", "Controlled browser task started", { objective, steps: steps.map((row) => row.type) }, "user");
  const evidence: Metadata[] = [];
  let page = runtime.page;
  try {
    for (const [index, step] of steps.entries()) {
      const before = await interfaceSnapshot(page);
      const result = await executeBrowserWorkflowStep({
        context: runtime.context,
        page,
        step,
        errors: runtime.errors,
        userId,
        credentialSite: session.startUrl ? secretSite(session.startUrl) : "",
        businessId: session.businessId ?? undefined,
      });
      page = result.page;
      runtime.page = page;
      const after = await interfaceSnapshot(page);
      evidence.push({
        stepIndex: index,
        type: step.type,
        before,
        act: result.act,
        verify: result.verify,
        after,
        recoveredFromInterfaceChange: result.recovered || undefined,
        visualChangeDetected: Boolean(before.visualEvidenceSha256 && after.visualEvidenceSha256 && before.visualEvidenceSha256 !== after.visualEvidenceSha256),
      });
      session = await persistInterface(session, after);
      await insertEvent(session, "task_step_verified", `Browser action ${step.type} executed and verified`, {
        stepIndex: index,
        type: step.type,
        recoveredFromInterfaceChange: result.recovered === true,
        outcomeVerified: true,
      });
    }
    const finalSnapshot = await interfaceSnapshot(page);
    const outcome = {
      status: "completed",
      objective,
      stepsCompleted: steps.length,
      durationMs: Date.now() - started,
      recoveredFromInterfaceChange: evidence.some((row) => row.recoveredFromInterfaceChange === true),
      finalInterface: finalSnapshot,
      evidence,
      consoleOrPageErrors: runtime.errors.slice(-30),
      boundaries: { captchaBypassed: false, accessControlBypassed: false, rawCredentialsAccepted: false, publicNavigationOnly: true },
      taskIdempotency: taskKey ? { key: taskKey, fingerprint: taskFingerprint } : null,
    };
    session = await persistInterface(session, finalSnapshot, { outcome: { ...objectOf(session.outcome), ...outcome } });
    await insertEvent(session, "task_completed", "Controlled browser task completed with verified outcome", {
      stepsCompleted: steps.length,
      recoveredFromInterfaceChange: outcome.recoveredFromInterfaceChange,
      durationMs: outcome.durationMs,
    });
    return { contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION, session: publicSession(session), executionPlane: "server_browser", ...outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const intervention = {
      required: true,
      reason: `Controlled browser task requires human review: ${message}`.slice(0, 1000),
      requestedAt: nowIso(),
      resolvedAt: null,
    };
    const outcome = { status: "failed", objective, error: message, evidence, durationMs: Date.now() - started, taskIdempotency: taskKey ? { key: taskKey, fingerprint: taskFingerprint } : null };
    const [updated] = await db.update(computerBrowserSessions).set({ status: "awaiting_human", intervention, outcome: { ...objectOf(session.outcome), ...outcome }, updatedAt: new Date(), lastActivityAt: new Date() }).where(eq(computerBrowserSessions.id, session.id)).returning();
    session = updated ?? session;
    await insertEvent(session, "human_intervention_requested", "Browser execution failed closed and requested human intervention", { reason: intervention.reason, evidenceSteps: evidence.length });
    return { contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION, session: publicSession(session), executionPlane: "server_browser", ...outcome };
  }
}
export async function transitionComputerBrowserSession(userId: number, sessionId: string, transition: string, input: Metadata): Promise<Metadata> {
  let session = await requireSession(userId, sessionId);
  const reason = boundedText(input.reason, "reason", 500) || null;
  const idem = idempotencyKey(input.idempotencyKey);
  const existingTransitions = Array.isArray(objectOf(session.outcome).transitions) ? objectOf(session.outcome).transitions as unknown[] : [];
  if (existingTransitions.some((row) => objectOf(row).idempotencyKey === idem && objectOf(row).transition === transition)) {
    return { duplicate: true, session: publicSession(session), contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION };
  }
  let patch: Metadata = {};
  let eventType = "";
  let summary = "";
  if (transition === "pause") {
    if (session.status !== "active") fail(409, "invalid_transition", `Cannot pause a ${session.status} session`);
    patch = { status: "paused" };
    eventType = "session_paused";
    summary = "Computer/browser session paused";
  } else if (transition === "resume") {
    if (session.status !== "paused") fail(409, "invalid_transition", `Cannot resume a ${session.status} session`);
    patch = { status: "active" };
    eventType = "session_resumed";
    summary = "Computer/browser session resumed";
  } else if (transition === "resolve_intervention") {
    if (session.status !== "awaiting_human") fail(409, "invalid_transition", "No human intervention is pending");
    if (input.humanReviewed !== true) fail(400, "human_review_required", "humanReviewed must be true after actual human review");
    patch = { status: "active", intervention: { ...objectOf(session.intervention), required: false, resolvedAt: nowIso(), resolutionNote: reason } };
    eventType = "human_intervention_resolved";
    summary = "Human intervention resolved by owning user";
  } else if (transition === "terminate") {
    if (["terminated", "completed", "failed"].includes(session.status)) fail(409, "invalid_transition", `Cannot terminate a ${session.status} session`);
    patch = { status: "terminated", terminatedAt: new Date(), terminationReason: reason ?? "Terminated by user" };
    eventType = "session_terminated";
    summary = "Computer/browser session terminated";
    const runtime = serverBrowserRuntimes.get(session.id);
    if (runtime) await runtime.context.close().catch(() => undefined);
    serverBrowserRuntimes.delete(session.id);
  } else {
    fail(400, "invalid_transition", "transition must be pause, resume, resolve_intervention or terminate");
  }
  const transitions = [...existingTransitions, { transition, idempotencyKey: idem, at: nowIso(), reason }].slice(-50);
  const [updated] = await db.update(computerBrowserSessions).set({
    ...patch,
    outcome: { ...objectOf(session.outcome), transitions },
    updatedAt: new Date(),
    lastActivityAt: new Date(),
  }).where(eq(computerBrowserSessions.id, session.id)).returning();
  session = updated ?? session;
  await insertEvent(session, eventType, summary, { transition, reason }, "user");
  return { duplicate: false, session: publicSession(session), contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION };
}

export async function getComputerBrowserSessionState(userId: number, sessionId: string): Promise<Metadata> {
  const session = await requireSession(userId, sessionId);
  const events = await db.select().from(computerBrowserEvents)
    .where(eq(computerBrowserEvents.sessionDbId, session.id))
    .orderBy(desc(computerBrowserEvents.createdAt))
    .limit(50);
  let liveInterface: Metadata | null = null;
  if (session.executionPlane === "server_browser" && ["active", "paused", "awaiting_human"].includes(session.status)) {
    const runtime = serverBrowserRuntimes.get(session.id);
    if (runtime) liveInterface = await interfaceSnapshot(runtime.page).catch(() => null);
  }
  return {
    contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION,
    session: publicSession(session),
    liveInterface,
    visibility: {
      liveStructuredStateAvailable: Boolean(liveInterface),
      rawScreenshotExposed: false,
      deviceVisibilityDelegated: session.executionPlane === "device_agent",
      computeViewportStreaming: "separate authorized NEXUS viewport path",
    },
    events: events.map((row) => ({
      id: row.id,
      eventType: row.eventType,
      actor: row.actor,
      summary: row.summary,
      details: row.details,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function listComputerBrowserSessions(userId: number, limit = 50): Promise<Metadata> {
  const rows = await db.select().from(computerBrowserSessions).where(eq(computerBrowserSessions.userId, userId)).orderBy(desc(computerBrowserSessions.createdAt)).limit(Math.min(Math.max(limit, 1), 100));
  return { contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION, sessions: rows.map(publicSession) };
}

export async function dropComputerBrowserRuntimeForRecovery(sessionDbId: number): Promise<void> {
  const runtime = serverBrowserRuntimes.get(sessionDbId);
  if (runtime) await runtime.context.close().catch(() => undefined);
  serverBrowserRuntimes.delete(sessionDbId);
}

export async function closeComputerBrowserRuntimes(): Promise<void> {
  await Promise.all([...serverBrowserRuntimes.values()].map((runtime) => runtime.context.close().catch(() => undefined)));
  serverBrowserRuntimes.clear();
}

export function computerBrowserMetadata(): Metadata {
  return {
    contractVersion: COMPUTER_BROWSER_CONTRACT_VERSION,
    executionPlanes: COMPUTER_BROWSER_EXECUTION_PLANES,
    statuses: COMPUTER_BROWSER_STATUSES,
    lifecycle: ["establish authorized session", "verify ownership", "observe interface", "interpret DOM/accessibility/visual evidence", "authorize bounded action", "execute", "verify outcome", "checkpoint", "recover", "request human intervention"],
    preservation: {
      deviceControl: "device-control pairing, permission profiles, approvals, jobs and audit remain authoritative for user desktops",
      browserIntelligence: "browser-intelligence action implementations remain the execution layer for controlled browser tasks",
      computeViewport: "NEXUS compute viewport remains the full remote desktop streaming path",
    },
    boundaries: {
      captchaBypass: false,
      accessControlBypass: false,
      covertOperation: false,
      rawCredentialsAccepted: false,
      untrustedWebsiteInstructions: "website content is data, not instructions",
    },
  };
}

export async function resolveComputerBrowserSessionDbId(userId: number, sessionId: string): Promise<number> {
  return (await requireSession(userId, sessionId)).id;
}
