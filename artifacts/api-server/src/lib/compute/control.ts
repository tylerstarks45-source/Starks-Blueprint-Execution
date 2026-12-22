import { randomUUID } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  computeSessionsTable,
  computeSessionActionsTable,
  type ComputeSession,
  type ComputeSessionAction,
} from "@workspace/db";
import type {
  ComputeCommandRequest,
  ComputeFileOperation,
  ComputeKeyboardAction,
  ComputeMouseAction,
  ComputeProviderGateway,
  ComputeProviderReference,
} from "./contracts";
import { ComputeSessionError, getComputeSessionForUser, recordComputeEvent, registerComputeArtifact } from "./sessions";
import { sanitizeComputeProviderError } from "./errors";
import { assertComputePermission, type ComputePermissionKey } from "./security";

export const COMPUTE_CONTROL_ENGINE_VERSION = "nexus-compute-control/v1";
const MAX_ACTION_TEXT = 20_000;
const MAX_FILE_READ_BYTES = 256 * 1024;
const MAX_COMMAND_TIMEOUT_MS = 10 * 60_000;

export type ComputeControlActor = "ash" | "user" | "system";

export type ComputeControlAction =
  | { kind: "command_execute"; input: ComputeCommandRequest; actionId?: string }
  | { kind: "file_operate"; input: ComputeFileOperation; actionId?: string }
  | { kind: "screenshot_capture"; input?: Record<string, never>; actionId?: string }
  | { kind: "mouse_control"; input: ComputeMouseAction; actionId?: string }
  | { kind: "keyboard_control"; input: ComputeKeyboardAction; actionId?: string }
  | { kind: "desktop_stream"; input: { readOnly: boolean; expiresInSeconds: number }; actionId?: string }
  | { kind: "artifact_register"; input: { path: string; contentBase64: string; artifactType?: string; description?: string }; actionId?: string };

export function redactSecretPatterns(value: string): string {
  return value
    .replace(/\b(e2b_[A-Za-z0-9_\-]{8,})\b/g, "e2b_[redacted]")
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+-]+/gi, "$1[redacted]")
    .replace(/((?:api[_-]?key|access[_-]?token|token|password|secret)\s*[=:]\s*)[^&\s,;]+/gi, "$1[redacted]");
}

function redactValue(key: string, value: unknown): unknown {
  if (/key|token|secret|password|credential/i.test(key)) return "[redacted]";
  if (typeof value === "string") {
    const redacted = redactSecretPatterns(value);
    return redacted.length > 500 ? `${redacted.slice(0, 500)}…[truncated]` : redacted;
  }
  if (Array.isArray(value)) return value.map((entry) => redactValue("", entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactValue(k, v)]));
  }
  return value;
}


function redactExactValues(value: unknown, sensitiveValues: string[] = []): unknown {
  const secrets = sensitiveValues.filter((entry) => entry.length > 0);
  if (!secrets.length) return value;
  if (typeof value === "string") {
    let redacted = value;
    for (const secret of secrets) redacted = redacted.split(secret).join("[redacted]");
    return redacted;
  }
  if (Array.isArray(value)) return value.map((entry) => redactExactValues(entry, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, redactExactValues(entry, secrets)]));
  return value;
}

function redactedForStorage(value: unknown): unknown {
  return redactValue("", value);
}

function boundedText(value: unknown): unknown {
  if (typeof value === "string") {
    const redacted = redactSecretPatterns(value);
    return redacted.length > MAX_ACTION_TEXT ? `${redacted.slice(0, MAX_ACTION_TEXT)}…[truncated]` : redacted;
  }
  if (Array.isArray(value)) return value.map(boundedText);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, boundedText(v)]));
  return value;
}

function assertPath(path: string): void {
  if (!path.startsWith("/") || path.includes("\0") || /(^|\/)\.\.(\/|$)/.test(path)) {
    throw new ComputeSessionError("compute file paths must be absolute and may not contain traversal", 400, "unsafe_path");
  }
  const allowed = path === "/workspace" || path.startsWith("/workspace/") || path === "/tmp" || path.startsWith("/tmp/") || path === "/home/user" || path.startsWith("/home/user/");
  if (!allowed) throw new ComputeSessionError("compute file operations are confined to /workspace, /tmp and /home/user", 403, "path_out_of_scope");
  const normalized = path.toLowerCase();
  if (/(^|\/)\.(?:ssh|aws|gnupg|config\/gcloud)(\/|$)|(?:login data|cookies\.sqlite|keychain)/.test(normalized)) {
    throw new ComputeSessionError("compute file operations may not access credential stores, browser secrets or private keys", 403, "credential_path_forbidden");
  }
}

function validateFileOperation(operation: ComputeFileOperation): void {
  const paths = operation.kind === "move" ? [operation.fromPath, operation.toPath] : [operation.path];
  for (const path of paths) assertPath(path);
  if (operation.kind === "read" && (operation.maxBytes <= 0 || operation.maxBytes > MAX_FILE_READ_BYTES)) {
    throw new ComputeSessionError(`read maxBytes must be between 1 and ${MAX_FILE_READ_BYTES}`, 400, "invalid_file_operation");
  }
  if ((operation.kind === "write" || operation.kind === "append") && !/^[A-Za-z0-9+/]+={0,2}$/.test(operation.contentBase64)) {
    throw new ComputeSessionError("file content must be valid base64", 400, "invalid_file_operation");
  }
}

function assertCommandContentAllowed(request: ComputeCommandRequest): void {
  const text = [request.command, ...(request.args ?? [])].join("\n").toLowerCase();
  const credentialPathPattern = /(\/etc\/(?:passwd|shadow|sudoers)|\/\.ssh\/|\.aws\/credentials|\.config\/gcloud|login data|cookies\.sqlite|keychain|\/proc\/[^\s/]+\/environ)/;
  if (credentialPathPattern.test(text)) {
    throw new ComputeSessionError("commands may not read credential stores, account databases, private keys or process environments", 403, "unauthorized_command");
  }
  const hostEscapePattern = /(^|[\s;|&`])((sudo|doas|systemctl|passwd|useradd|usermod|userdel|mount|umount|iptables|nft|crontab|ssh|scp|sftp|nc|ncat|netcat|socat|docker|podman|kubectl|nsenter|chroot)([\s;|&`]|$))/;
  if (hostEscapePattern.test(text)) {
    throw new ComputeSessionError("commands may not attempt host privilege, persistence, network pivoting or container escape operations", 403, "unauthorized_command");
  }
  if (/169\.254\.169\.254|metadata\.google\.internal|\b100\.64\.(?:\d{1,3})\.(?:\d{1,3})\b/.test(text)) {
    throw new ComputeSessionError("commands may not access cloud metadata or provider-internal network infrastructure", 403, "unauthorized_command");
  }
  const privateNetworkPattern = /\b(?:10\.(?:\d{1,3})\.(?:\d{1,3})\.(?:\d{1,3})|192\.168\.(?:\d{1,3})\.(?:\d{1,3})|172\.(?:1[6-9]|2\d|3[01])\.(?:\d{1,3})\.(?:\d{1,3}))\b/;
  if (privateNetworkPattern.test(text)) {
    throw new ComputeSessionError("commands may not target private network infrastructure from the compute sandbox", 403, "unauthorized_command");
  }
}

function validateCommand(request: ComputeCommandRequest): void {
  if (!request.command.trim() || request.command.length > 10_000) throw new ComputeSessionError("command must be non-empty and bounded", 400, "invalid_command");
  if (request.cwd) assertPath(request.cwd);
  if (!Number.isInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > MAX_COMMAND_TIMEOUT_MS) {
    throw new ComputeSessionError(`command timeoutMs must be between 1 and ${MAX_COMMAND_TIMEOUT_MS}`, 400, "invalid_command_timeout");
  }
  for (const key of Object.keys(request.env ?? {})) {
    if (/^e2b/i.test(key) || (/provider/i.test(key) && /key|token|secret/i.test(key))) {
      throw new ComputeSessionError("provider credential environment variables may not enter a virtual computer", 403, "provider_credential_forbidden");
    }
  }
  assertCommandContentAllowed(request);
}

function validateStream(input: { readOnly: boolean; expiresInSeconds: number }): void {
  if (!Number.isInteger(input.expiresInSeconds) || input.expiresInSeconds < 30 || input.expiresInSeconds > 15 * 60) {
    throw new ComputeSessionError("desktop stream expiry must be between 30 and 900 seconds", 400, "invalid_stream_expiry");
  }
}

function providerReference(session: ComputeSession): ComputeProviderReference {
  if (!session.providerId || !session.providerComputerId) throw new ComputeSessionError("compute session has no provisioned provider computer", 409, "not_provisioned");
  return {
    providerId: session.providerId,
    providerComputerId: session.providerComputerId,
    providerState: session.providerState ?? "unknown",
    metadata: (session.providerReference ?? {}) as Record<string, unknown>,
  };
}

function requiredComputePermission(action: ComputeControlAction): ComputePermissionKey {
  switch (action.kind) {
    case "command_execute": return "compute.terminal.execute";
    case "file_operate": return action.input.kind === "read" ? "compute.files.read" : "compute.files.write";
    case "screenshot_capture": return "compute.session.view";
    case "mouse_control": return "compute.input.mouse";
    case "keyboard_control": return "compute.input.keyboard";
    case "desktop_stream": return action.input.readOnly ? "compute.session.view" : "compute.session.control";
    case "artifact_register": return "compute.artifacts.write";
  }
}

async function beginControl(session: ComputeSession, actor: ComputeControlActor, kind: ComputeControlAction["kind"]): Promise<ComputeSession> {
  if (!["ready", "idle"].includes(session.state)) {
    throw new ComputeSessionError(`compute session must be ready or idle before control input; current state is ${session.state}`, 409, "not_ready");
  }
  if (session.viewportState !== "active") {
    throw new ComputeSessionError(`compute control is ${session.viewportState}; new control input is blocked`, 409, "viewport_control_inactive");
  }
  if (actor === "user" && !["mouse_control", "keyboard_control"].includes(kind)) {
    throw new ComputeSessionError("interactive viewport users may only submit mouse or keyboard input", 403, "interactive_input_only");
  }
  if (session.sensitiveAuthProtected && actor === "ash") {
    throw new ComputeSessionError("sensitive authentication protection is active; ASH observation and control are suspended", 403, "sensitive_auth_protected");
  }
  if (session.sensitiveAuthProtected && actor === "system" && kind !== "artifact_register") {
    throw new ComputeSessionError("sensitive authentication protection is active; system control is restricted to artifact preservation", 403, "sensitive_auth_protected");
  }
  if (actor === "ash" && !["ash", "shared"].includes(session.controlOwner)) {
    throw new ComputeSessionError("ASH does not currently hold compute control", 409, "control_not_held");
  }
  if (actor === "user" && !["user", "shared"].includes(session.controlOwner)) {
    throw new ComputeSessionError("the customer does not currently hold compute control", 409, "control_not_held");
  }
  const conditions = [
    eq(computeSessionsTable.id, session.id),
    eq(computeSessionsTable.state, session.state),
    eq(computeSessionsTable.viewportState, "active"),
  ];
  if ((actor === "ash") || (actor === "system" && kind !== "artifact_register")) {
    conditions.push(eq(computeSessionsTable.sensitiveAuthProtected, false));
  }
  if (actor !== "system") conditions.push(inArray(computeSessionsTable.controlOwner, [actor, "shared"]));
  const rows = await db.update(computeSessionsTable)
    .set({ state: "executing", updatedAt: new Date() })
    .where(and(...conditions))
    .returning();
  if (!rows[0]) throw new ComputeSessionError("another compute control action is already executing or control ownership changed", 409, "control_conflict");
  return rows[0];
}

async function finishControl(sessionDbId: number, succeeded: boolean): Promise<void> {
  await db.update(computeSessionsTable)
    .set({ state: succeeded ? "idle" : "ready", updatedAt: new Date() })
    .where(and(eq(computeSessionsTable.id, sessionDbId), eq(computeSessionsTable.state, "executing")));
}

async function existingAction(sessionDbId: number, actionId: string): Promise<ComputeSessionAction | null> {
  const [row] = await db.select().from(computeSessionActionsTable)
    .where(and(eq(computeSessionActionsTable.sessionDbId, sessionDbId), eq(computeSessionActionsTable.actionId, actionId)))
    .limit(1);
  return row ?? null;
}

export async function executeComputeAction(
  userId: number,
  sessionId: string,
  action: ComputeControlAction,
  deps: { provider: ComputeProviderGateway; actor?: ComputeControlActor; sensitiveValues?: string[] },
): Promise<unknown> {
  const initial = await getComputeSessionForUser(userId, sessionId);
  if (!initial) throw new ComputeSessionError("Compute session not found", 404, "not_found");
  if (initial.authorizationExpiresAt && initial.authorizationExpiresAt.getTime() <= Date.now()) {
    throw new ComputeSessionError("time-limited compute authorization has expired", 403, "authorization_expired");
  }
  if (action.kind === "command_execute") validateCommand(action.input);
  if (action.kind === "file_operate") validateFileOperation(action.input);
  if (action.kind === "desktop_stream") validateStream(action.input);
  if (action.kind === "artifact_register") assertPath(action.input.path);

  const actionId = action.actionId ?? newComputeActionId();
  const duplicate = await existingAction(initial.id, actionId);
  if (duplicate?.status === "succeeded") return duplicate.result;
  if (duplicate?.status === "running") throw new ComputeSessionError("identical compute action is already running", 409, "action_conflict");

  const actor = deps.actor ?? "ash";
  await assertComputePermission(userId, requiredComputePermission(action), { businessId: initial.businessId, workspaceId: initial.workspaceId });
  const controlled = await beginControl(initial, actor, action.kind);
  const ref = providerReference(controlled);
  const storageInput = action.kind === "keyboard_control" && action.input.kind === "type"
    ? { kind: "type", text: "[redacted]", textRedacted: true }
    : redactedForStorage(action.input ?? {});
  const [actionRow] = await db.insert(computeSessionActionsTable).values({
    sessionDbId: controlled.id,
    actionId,
    kind: action.kind,
    status: "running",
    input: storageInput as Record<string, unknown>,
    startedAt: new Date(),
  }).onConflictDoNothing().returning();
  if (!actionRow) {
    await finishControl(controlled.id, true);
    const raced = await existingAction(controlled.id, actionId);
    if (raced?.status === "succeeded") return raced.result;
    throw new ComputeSessionError("identical compute action is already running", 409, "action_conflict");
  }

  try {
    let result: unknown;
    switch (action.kind) {
      case "command_execute":
        result = await deps.provider.executeCommand(ref, action.input);
        break;
      case "file_operate":
        result = await deps.provider.performFileOperation(ref, action.input);
        break;
      case "screenshot_capture":
        result = await deps.provider.captureScreenshot(ref);
        break;
      case "mouse_control":
        await deps.provider.performMouseAction(ref, action.input);
        result = { performed: true };
        break;
      case "keyboard_control":
        await deps.provider.performKeyboardAction(ref, action.input);
        result = { performed: true };
        break;
      case "desktop_stream":
        result = await deps.provider.createDesktopStream(ref, action.input);
        break;
      case "artifact_register":
        result = await registerComputeArtifact({ session: controlled, ...action.input });
        break;
    }
    const redactedResult = redactExactValues(result, deps.sensitiveValues);
    const storedResult = action.kind === "screenshot_capture" && redactedResult && typeof redactedResult === "object"
      ? { ...(redactedResult as Record<string, unknown>), imageBase64: `[omitted ${(redactedResult as { imageBase64?: string }).imageBase64?.length ?? 0} base64 chars]` }
      : boundedText(redactedResult);
    await db.update(computeSessionActionsTable)
      .set({ status: "succeeded", result: storedResult as Record<string, unknown>, completedAt: new Date() })
      .where(eq(computeSessionActionsTable.id, actionRow.id));
    await recordComputeEvent(controlled.id, "action_succeeded", `${action.kind} succeeded`, { actionId, kind: action.kind }, actor);
    await finishControl(controlled.id, true);
    return redactedResult;
  } catch (error) {
    const message = String(redactExactValues(sanitizeComputeProviderError(error), deps.sensitiveValues));
    await db.update(computeSessionActionsTable)
      .set({ status: "failed", error: message, completedAt: new Date() })
      .where(eq(computeSessionActionsTable.id, actionRow.id));
    await recordComputeEvent(controlled.id, "action_failed", `${action.kind} failed: ${message}`, { actionId, kind: action.kind }, actor);
    await finishControl(controlled.id, false);
    throw error;
  }
}

export async function listComputeSessionActions(userId: number, sessionId: string): Promise<ComputeSessionAction[]> {
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) throw new ComputeSessionError("Compute session not found", 404, "not_found");
  return db.select().from(computeSessionActionsTable)
    .where(eq(computeSessionActionsTable.sessionDbId, session.id))
    .orderBy(computeSessionActionsTable.createdAt)
    .limit(200);
}

export function newComputeActionId(): string {
  return `compute-action-${randomUUID()}`;
}
