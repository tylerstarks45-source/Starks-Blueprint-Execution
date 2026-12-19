import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  db,
  businessConnectionsTable,
  deviceControlAgents,
  deviceControlApprovalRequests,
  deviceControlAuditEvents,
  deviceControlCapabilityManifests,
  deviceControlJobs,
  deviceControlPermissionProfiles,
  deviceControlSessions,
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

export const DEVICE_CONTROL_CONTRACT_VERSION = "device-browser-control/v1";
export const DEVICE_CONTROL_ACCESS_LEVELS = [0, 1, 2, 3, 4] as const;
export const DEVICE_CONTROL_PERMISSIONS = [
  "screen_viewing", "screen_recording", "mouse_control", "keyboard_control", "application_launch",
  "browser_navigation", "search_engine_access", "website_interaction", "external_account_operation",
  "file_read", "file_create", "file_edit", "file_move", "file_download", "file_upload", "terminal_command",
  "software_installation", "network_access", "background_execution", "scheduled_execution", "business_device_usage",
] as const;
export const DEVICE_CONTROL_ACTIONS = [
  "system_info", "open_url", "show_notification",
  "observe_screen", "capture_screenshot", "interpret_screen", "start_screen_recording", "stop_screen_recording",
  "open_browser", "open_website", "open_search_engine", "create_browser_tab", "switch_browser_tab", "navigate_page",
  "read_page", "inspect_page_structure", "identify_interface_elements", "scroll_page", "click_element", "type_text",
  "complete_form", "select_option", "upload_file_browser", "download_file_browser", "operate_external_account",
  "test_website", "review_errors", "browser_workflow",
  "mouse_move", "mouse_click", "mouse_double_click", "mouse_drag", "mouse_scroll", "keyboard_type", "keyboard_shortcut",
  "launch_application", "switch_application", "manage_window", "browse_files", "read_file", "create_file", "edit_file",
  "move_file", "organize_files", "transfer_file", "file_download", "file_upload", "execute_terminal", "install_software",
  "test_application", "debug_software", "run_background_task", "schedule_task", "desktop_workflow", "protected_credential_entry",
] as const;
export type DeviceControlActionType = (typeof DEVICE_CONTROL_ACTIONS)[number];
export type DeviceControlPermissionKey = (typeof DEVICE_CONTROL_PERMISSIONS)[number];
const TERMINAL_JOB_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
const RUNNING_JOB_STATUSES = ["claimed", "running"];
const LEASE_MS = 2 * 60 * 1000;
const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const QUEUED_JOB_TTL_MS = 24 * 60 * 60 * 1000;
const APPROVAL_TTL_MS = 30 * 60 * 1000;
const MAX_ACTIVE_JOBS_PER_USER = 100;
const MAX_STORED_OBJECT_BYTES = 16_000;
const MOBILE_BASELINE_ACTIONS = new Set(["system_info", "open_url", "show_notification", "open_browser", "open_website", "open_search_engine", "read_page"]);

type Risk = "low" | "medium" | "high";
type ScopeKind = "none" | "domain" | "folder" | "application";
interface ActionDef { permissions: DeviceControlPermissionKey[]; risk: Risk; interactive: boolean; mutating: boolean; minimumLevel: number; scopeKind: ScopeKind; legacy?: boolean }
const d = (permissions: DeviceControlPermissionKey[], risk: Risk, interactive: boolean, mutating: boolean, minimumLevel: number, scopeKind: ScopeKind = "none", legacy = false): ActionDef =>
  ({ permissions, risk, interactive, mutating, minimumLevel, scopeKind, legacy });

export const DEVICE_CONTROL_ACTION_DEFINITIONS: Record<DeviceControlActionType, ActionDef> = {
  system_info: d([], "low", false, false, 1, "none", true),
  open_url: d(["browser_navigation", "network_access"], "low", true, false, 2, "domain", true),
  show_notification: d([], "low", true, false, 2, "none", true),
  observe_screen: d(["screen_viewing"], "low", false, false, 1),
  capture_screenshot: d(["screen_viewing"], "low", false, false, 1),
  interpret_screen: d(["screen_viewing"], "low", false, false, 1),
  start_screen_recording: d(["screen_recording"], "medium", true, true, 2),
  stop_screen_recording: d(["screen_recording"], "medium", true, false, 2),
  open_browser: d(["browser_navigation", "network_access"], "low", true, false, 2),
  open_website: d(["browser_navigation", "network_access"], "low", true, false, 2, "domain"),
  open_search_engine: d(["browser_navigation", "search_engine_access", "network_access"], "low", true, false, 2, "domain"),
  create_browser_tab: d(["browser_navigation", "network_access"], "low", true, false, 2),
  switch_browser_tab: d(["browser_navigation"], "low", true, false, 2),
  navigate_page: d(["browser_navigation", "network_access"], "low", true, false, 2, "domain"),
  read_page: d(["browser_navigation", "network_access"], "low", false, false, 1, "domain"),
  inspect_page_structure: d(["browser_navigation", "network_access"], "low", false, false, 1, "domain"),
  identify_interface_elements: d(["browser_navigation", "network_access"], "low", false, false, 1, "domain"),
  scroll_page: d(["browser_navigation", "website_interaction"], "medium", true, false, 2),
  click_element: d(["browser_navigation", "website_interaction"], "medium", true, true, 2),
  type_text: d(["browser_navigation", "website_interaction"], "medium", true, true, 2),
  complete_form: d(["browser_navigation", "website_interaction"], "medium", true, true, 2, "domain"),
  select_option: d(["browser_navigation", "website_interaction"], "medium", true, true, 2),
  upload_file_browser: d(["browser_navigation", "website_interaction", "file_upload"], "high", true, true, 2, "folder"),
  download_file_browser: d(["browser_navigation", "website_interaction", "file_download"], "medium", true, true, 2, "folder"),
  operate_external_account: d(["external_account_operation", "network_access"], "high", true, true, 3, "domain"),
  test_website: d(["browser_navigation", "website_interaction", "network_access"], "medium", true, false, 2, "domain"),
  review_errors: d(["browser_navigation", "network_access"], "low", false, false, 1),
  browser_workflow: d(["browser_navigation", "website_interaction", "network_access"], "high", true, true, 3, "domain"),
  mouse_move: d(["mouse_control"], "medium", true, true, 2),
  mouse_click: d(["mouse_control"], "medium", true, true, 2),
  mouse_double_click: d(["mouse_control"], "medium", true, true, 2),
  mouse_drag: d(["mouse_control"], "medium", true, true, 2),
  mouse_scroll: d(["mouse_control"], "medium", true, true, 2),
  keyboard_type: d(["keyboard_control"], "medium", true, true, 2),
  keyboard_shortcut: d(["keyboard_control"], "medium", true, true, 2),
  launch_application: d(["application_launch"], "medium", true, true, 2, "application"),
  switch_application: d(["application_launch"], "medium", true, true, 2, "application"),
  manage_window: d(["application_launch"], "medium", true, true, 2, "application"),
  browse_files: d(["file_read"], "low", false, false, 1, "folder"),
  read_file: d(["file_read"], "low", false, false, 1, "folder"),
  create_file: d(["file_create"], "medium", true, true, 2, "folder"),
  edit_file: d(["file_edit"], "medium", true, true, 2, "folder"),
  move_file: d(["file_move"], "high", true, true, 3, "folder"),
  organize_files: d(["file_move"], "high", true, true, 3, "folder"),
  transfer_file: d(["file_upload", "file_download", "network_access"], "high", true, true, 4, "folder"),
  file_download: d(["file_download", "network_access"], "medium", true, true, 2, "folder"),
  file_upload: d(["file_upload"], "high", true, true, 2, "folder"),
  execute_terminal: d(["terminal_command"], "high", true, true, 3),
  install_software: d(["software_installation"], "high", true, true, 4),
  test_application: d(["application_launch"], "medium", true, false, 2, "application"),
  debug_software: d(["application_launch", "terminal_command"], "high", true, true, 3, "application"),
  run_background_task: d(["background_execution"], "high", true, true, 3),
  schedule_task: d(["scheduled_execution"], "high", true, true, 3),
  desktop_workflow: d(["mouse_control", "keyboard_control", "application_launch"], "high", true, true, 3),
  protected_credential_entry: d(["keyboard_control", "external_account_operation"], "high", true, true, 3, "domain"),
};

function loopbackHostname(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname.toLowerCase());
}

function normalizedHttpUrl(rawValue: unknown, field = "url"): string {
  const raw = typeof rawValue === "string" ? rawValue.trim() : "";
  if (!raw) fail(400, `${field} requires a URL up to 2048 characters`);
  let url: URL;
  try { url = new URL(raw); } catch { fail(400, `${field} requires a valid URL`); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) fail(400, `${field} permits only credential-free http/https URLs`);
  if (url.protocol === "http:" && !loopbackHostname(url.hostname)) fail(400, `${field} permits plaintext http only for loopback URLs; use https for remote URLs`);
  const normalized = url.toString();
  if (normalized.length > 2048) fail(400, `${field} requires a URL up to 2048 characters after normalization`);
  return normalized;
}

function str(payload: Record<string, unknown>, name: string, max: number, required = false): string | undefined {
  const raw = payload[name];
  if (raw === undefined || raw === null || raw === "") {
    if (required) fail(400, `${name} is required`);
    return undefined;
  }
  if (typeof raw !== "string") fail(400, `${name} must be a string`);
  const value = raw.trim();
  if (!value || value.length > max) fail(400, `${name} must be between 1 and ${max} characters`);
  return value;
}

function int(payload: Record<string, unknown>, name: string, min: number, max: number, required = false): number | undefined {
  const raw = payload[name];
  if (raw === undefined || raw === null || raw === "") {
    if (required) fail(400, `${name} is required`);
    return undefined;
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) fail(400, `${name} must be an integer between ${min} and ${max}`);
  return value;
}

function sensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (["credentialreference", "secretreference", "credentialid", "secretid"].includes(normalized)) return false;
  return ["password", "secret", "token", "apikey", "privatekey", "credential", "sessioncookie", "bearertoken"].includes(normalized);
}

function sensitiveTarget(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return ["password", "secret", "token", "apikey", "privatekey", "credential", "sessioncookie", "bearertoken"].some((term) => normalized.includes(term));
}

function containsCredentialMaterial(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => containsCredentialMaterial(item));
  if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>).some(([key, item]) => sensitiveKey(key) || containsCredentialMaterial(item));
  return false;
}

function redactSensitiveResult(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redactSensitiveResult(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, 200).map(([key, item]) => {
      if (sensitiveKey(key)) return [key, "[redacted]"];
      if (["screenshotBase64", "previewBase64"].includes(key) && typeof item === "string") return [key, item.length > 500_000 ? `${item.slice(0, 500_000)}…[truncated]` : item];
      return [key, redactSensitiveResult(item, depth + 1)];
    }));
  }
  if (typeof value === "string" && value.length > 8000) return `${value.slice(0, 8000)}…[truncated]`;
  return value;
}

function normalizePath(value: unknown, field = "path"): string {
  if (typeof value !== "string" || !value.trim()) fail(400, `${field} is required`);
  const path = value.trim();
  if (path.length > 1024 || path.includes("\0")) fail(400, `${field} must be a valid path up to 1024 characters`);
  if (!/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path)) fail(400, `${field} must be an absolute path`);
  return path;
}

function selectorPayload(payload: Record<string, unknown>, requireTarget = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ["selector", "text", "label"] as const) {
    const value = str(payload, key, key === "selector" ? 500 : 400);
    if (value) out[key] = value;
  }
  if (requireTarget && !out.selector && !out.text && !out.label) fail(400, "A selector, text or label target is required");
  return out;
}

function normalizeFields(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, "fields must be an object");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 40) fail(400, "fields may contain at most 40 entries");
  const out: Record<string, string> = {};
  for (const [key, raw] of entries) {
    if (!key || key.length > 200 || sensitiveTarget(key) || typeof raw !== "string" || raw.length > 2000) fail(400, "fields contain unsupported names or values");
    out[key] = raw;
  }
  return out;
}

function mousePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { x: int(payload, "x", 0, 20000, true), y: int(payload, "y", 0, 20000, true) };
  const button = str(payload, "button", 20) ?? "left";
  if (!["left", "right", "middle"].includes(button)) fail(400, "button must be left, right or middle");
  out.button = button;
  return out;
}

function workflowSteps(value: unknown, depth: number): Array<Record<string, unknown>> {
  if (!Array.isArray(value) || !value.length || value.length > 30) fail(400, "steps must contain 1-30 entries");
  if (depth > 0) fail(400, "nested workflows are not permitted");
  return value.map((row, index) => {
    const step = objectValue(row);
    const actionType = str(step, "actionType", 100, true)!;
    if (!(DEVICE_CONTROL_ACTIONS as readonly string[]).includes(actionType)) fail(400, `Unsupported workflow step action at index ${index}`);
    if (["browser_workflow", "desktop_workflow"].includes(actionType)) fail(400, "nested workflows are not permitted");
    return { actionType, payload: normalizeActionPayload(actionType, step.payload ?? {}, depth + 1), ...(str(step, "verify", 500) ? { verify: str(step, "verify", 500) } : {}) };
  });
}

function normalizeActionPayload(actionType: string, value: unknown, depth = 0): Record<string, unknown> {
  const payload = objectValue(value);
  if (jsonSizeBytes(payload) > 4_000) fail(400, "Control job payload is too large");
  if (containsCredentialMaterial(payload)) fail(400, `${actionType} must not carry raw credentials; use protected_credential_entry with a credential reference`);
  if (actionType === "system_info") {
    const sections = arrayValue(payload.sections).map((row) => String(row));
    const invalid = sections.filter((section) => !["os", "runtime", "agent", "capabilities", "permissions"].includes(section));
    if (invalid.length) fail(400, `Unsupported system_info section: ${invalid[0]}`);
    return { sections: sections.length ? [...new Set(sections)] : ["os", "runtime", "agent"] };
  }
  if (["open_url", "open_website", "navigate_page", "test_website"].includes(actionType)) return { url: normalizedHttpUrl(payload.url) };
  if (actionType === "open_search_engine") {
    const engine = str(payload, "engine", 40) ?? "duckduckgo";
    if (!["duckduckgo", "google", "bing", "brave"].includes(engine)) fail(400, "Unsupported search engine");
    return { engine, ...(str(payload, "query", 500) ? { query: str(payload, "query", 500) } : {}) };
  }
  if (actionType === "show_notification") return { title: str(payload, "title", 120, true), body: str(payload, "body", 500, true) };
  if (["observe_screen", "capture_screenshot", "interpret_screen", "start_screen_recording", "stop_screen_recording", "open_browser", "review_errors"].includes(actionType)) return { ...(str(payload, "reason", 500) ? { reason: str(payload, "reason", 500) } : {}) };
  if (["create_browser_tab", "read_page", "inspect_page_structure", "identify_interface_elements"].includes(actionType)) {
    const out = selectorPayload(payload);
    if (payload.url !== undefined) out.url = normalizedHttpUrl(payload.url);
    const tabIndex = int(payload, "tabIndex", 0, 100);
    if (tabIndex !== undefined) out.tabIndex = tabIndex;
    return out;
  }
  if (actionType === "switch_browser_tab") return { tabIndex: int(payload, "tabIndex", 0, 100, true) };
  if (actionType === "scroll_page" || actionType === "mouse_scroll") {
    const direction = str(payload, "direction", 10) ?? "down";
    if (!["up", "down", "left", "right"].includes(direction)) fail(400, "direction must be up, down, left or right");
    return { direction, pixels: int(payload, "pixels", 1, 10000) ?? 500 };
  }
  if (actionType === "click_element") return selectorPayload(payload, true);
  if (actionType === "type_text" || actionType === "keyboard_type") {
    const text = str(payload, "value", 2000) ?? str(payload, "text", 2000);
    if (!text) fail(400, "type text requires value up to 2000 characters");
    const out = selectorPayload(payload);
    if (actionType === "type_text" && sensitiveTarget(out.selector)) fail(400, "Sensitive credential fields require protected_credential_entry with a credential reference");
    return { ...out, value: text };
  }
  if (actionType === "complete_form") {
    const out: Record<string, unknown> = { fields: normalizeFields(payload.fields) };
    if (str(payload, "submitSelector", 500)) out.submitSelector = str(payload, "submitSelector", 500);
    if (payload.url !== undefined) out.url = normalizedHttpUrl(payload.url);
    return out;
  }
  if (actionType === "select_option") {
    const option = str(payload, "option", 500) ?? str(payload, "value", 500);
    if (!option) fail(400, "select_option requires option or value");
    return { ...selectorPayload(payload, true), option };
  }
  if (actionType === "upload_file_browser" || actionType === "file_upload") return { ...selectorPayload(payload, actionType === "upload_file_browser"), path: normalizePath(payload.path) };
  if (actionType === "download_file_browser") {
    const out = selectorPayload(payload);
    if (payload.destinationPath !== undefined) out.destinationPath = normalizePath(payload.destinationPath, "destinationPath");
    if (payload.url !== undefined) out.url = normalizedHttpUrl(payload.url);
    return out;
  }
  if (actionType === "file_download") {
    return {
      url: normalizedHttpUrl(payload.url),
      destinationPath: normalizePath(payload.destinationPath, "destinationPath"),
    };
  }
  if (actionType === "operate_external_account") {
    const out: Record<string, unknown> = { provider: str(payload, "provider", 120, true), operation: str(payload, "operation", 240, true) };
    if (payload.url !== undefined) out.url = normalizedHttpUrl(payload.url);
    return out;
  }
  if (["mouse_move", "mouse_click", "mouse_double_click"].includes(actionType)) return mousePayload(payload);
  if (actionType === "mouse_drag") return { ...mousePayload(payload), toX: int(payload, "toX", 0, 20000, true), toY: int(payload, "toY", 0, 20000, true) };
  if (actionType === "keyboard_shortcut") {
    const keys = arrayValue(payload.keys).map((row) => String(row).trim()).filter(Boolean);
    if (!keys.length || keys.length > 6 || keys.some((key) => key.length > 40)) fail(400, "keyboard_shortcut requires 1-6 keys up to 40 characters each");
    return { keys };
  }
  if (["launch_application", "switch_application", "manage_window", "test_application", "debug_software"].includes(actionType)) {
    const args = arrayValue(payload.args).map((row) => String(row));
    if (args.length > 20 || args.some((arg) => arg.length > 500)) fail(400, "application args may contain at most 20 values of 500 characters");
    return { application: str(payload, "application", 240, true), ...(args.length ? { args } : {}) };
  }
  if (actionType === "browse_files") return { path: normalizePath(payload.path) };
  if (actionType === "read_file") return { path: normalizePath(payload.path), maxBytes: int(payload, "maxBytes", 1, 1000000) ?? 64000 };
  if (actionType === "create_file") {
    const content = typeof payload.content === "string" ? payload.content : "";
    if (content.length > 100000) fail(400, "create_file content must be at most 100000 characters");
    return { path: normalizePath(payload.path), content, overwrite: payload.overwrite === true };
  }
  if (actionType === "edit_file") {
    const content = typeof payload.content === "string" ? payload.content : undefined;
    const patch = typeof payload.patch === "string" ? payload.patch : undefined;
    if (!content && !patch) fail(400, "edit_file requires content or patch");
    if ((content?.length ?? 0) > 100000 || (patch?.length ?? 0) > 100000) fail(400, "edit_file content or patch must be at most 100000 characters");
    return { path: normalizePath(payload.path), ...(content !== undefined ? { content } : {}), ...(patch ? { patch } : {}) };
  }
  if (actionType === "move_file") return { sourcePath: normalizePath(payload.sourcePath, "sourcePath"), destinationPath: normalizePath(payload.destinationPath, "destinationPath") };
  if (actionType === "organize_files") return { folderPath: normalizePath(payload.folderPath, "folderPath"), rule: str(payload, "rule", 500, true) };
  if (actionType === "transfer_file") {
    const destination = str(payload, "destination", 1000, true)!;
    const normalizedDestination = /^https?:\/\//i.test(destination) ? normalizedHttpUrl(destination, "destination") : normalizePath(destination, "destination");
    return { sourcePath: normalizePath(payload.sourcePath, "sourcePath"), destination: normalizedDestination };
  }
  if (actionType === "execute_terminal") {
    const command = str(payload, "command", 500, true)!;
    if (/[;&|`<>]/.test(command)) fail(400, "terminal command must be a single executable without shell operators; pass arguments separately");
    const args = arrayValue(payload.args).map((row) => String(row));
    if (args.length > 30 || args.some((arg) => arg.length > 1000)) fail(400, "terminal args may contain at most 30 values of 1000 characters");
    return { command, args, ...(payload.cwd !== undefined ? { cwd: normalizePath(payload.cwd, "cwd") } : {}), timeoutMs: int(payload, "timeoutMs", 1000, 120000) ?? 30000 };
  }
  if (actionType === "install_software") return { packageName: str(payload, "packageName", 200, true), source: str(payload, "source", 500, true), ...(str(payload, "version", 100) ? { version: str(payload, "version", 100) } : {}) };
  if (actionType === "run_background_task" || actionType === "schedule_task") {
    const out: Record<string, unknown> = { task: str(payload, "task", 1000, true) };
    if (payload.runAt !== undefined) {
      const runAt = new Date(String(payload.runAt));
      if (!Number.isFinite(runAt.getTime())) fail(400, "runAt must be a valid date-time");
      out.runAt = runAt.toISOString();
    }
    return out;
  }
  if (actionType === "browser_workflow" || actionType === "desktop_workflow") return { steps: workflowSteps(payload.steps, depth) };
  if (actionType === "protected_credential_entry") return { credentialReference: str(payload, "credentialReference", 240, true), ...selectorPayload(payload, true) };
  fail(400, "Unsupported control action type");
}

function requireControlDevice(device: any): void {
  if (!device) fail(404, "Device not found");
  if (device.status !== "active") fail(409, "Device has been revoked");
  const scopes = arrayValue(device.scopes).map((scope) => String(scope));
  if (device.surface === "desktop") {
    if (!scopes.includes("desktop.control")) fail(403, "Device is missing required scope desktop.control");
    return;
  }
  if (device.surface === "mobile" && scopes.includes("mobile.control")) return;
  if (device.surface !== "desktop") fail(400, "Control jobs require a desktop device or a mobile device with the mobile.control scope");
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

function permissionObject(value: unknown): Record<string, Record<string, unknown>> {
  const source = objectValue(value);
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, raw] of Object.entries(source)) {
    if (!(DEVICE_CONTROL_PERMISSIONS as readonly string[]).includes(key)) continue;
    if (raw === true) out[key] = { enabled: true };
    else if (raw && typeof raw === "object" && !Array.isArray(raw)) out[key] = { ...objectValue(raw), enabled: (raw as Record<string, unknown>).enabled !== false };
  }
  return out;
}

function grantEnabled(profile: any, permission: DeviceControlPermissionKey, now = new Date()): boolean {
  const grants = permissionObject(profile?.permissions);
  const grant = grants[permission];
  if (!grant?.enabled) return false;
  if (typeof grant.expiresAt === "string" && Number.isFinite(new Date(grant.expiresAt).getTime()) && new Date(grant.expiresAt).getTime() <= now.getTime()) return false;
  return true;
}

function isLegacyCompatible(actionType: DeviceControlActionType): boolean {
  return DEVICE_CONTROL_ACTION_DEFINITIONS[actionType].legacy === true;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

function hostAllowed(host: string, entries: string[]): boolean {
  const normalized = normalizeHost(host);
  return entries.some((entry) => {
    const scope = normalizeHost(entry.replace(/^\*\./, ""));
    return normalized === scope || normalized.endsWith(`.${scope}`);
  });
}

function normalizePathForScope(value: string): string {
  const input = value.split(String.fromCharCode(92)).join("/").toLowerCase().replace(/\/+$/, "");
  const drive = input.match(/^[a-z]:/)?.[0] ?? "";
  const unc = input.startsWith("//") ? "//" : input.startsWith("/") ? "/" : "";
  const remainder = drive ? input.slice(2) : input.slice(unc.length);
  const parts: string[] = [];
  for (const segment of remainder.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") { parts.pop(); continue; }
    parts.push(segment);
  }
  const prefix = drive ? `${drive}/` : unc;
  return `${prefix}${parts.join("/")}`;
}

function pathAllowed(path: string, entries: string[]): boolean {
  const normalized = normalizePathForScope(path);
  return entries.some((entry) => {
    const scope = normalizePathForScope(entry);
    return normalized === scope || normalized.startsWith(`${scope}/`);
  });
}

function applicationAllowed(application: string, entries: string[]): boolean {
  const normalized = application.toLowerCase().replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? normalized;
  return entries.some((entry) => {
    const scope = entry.toLowerCase().replace(/\\/g, "/");
    return normalized === scope || base === scope || base === `${scope}.exe`;
  });
}

function stringArray(value: unknown, maxItems = 100, maxLength = 500): string[] {
  return [...new Set(arrayValue(value).map((row) => String(row).trim()).filter((row) => row && row.length <= maxLength))].slice(0, maxItems);
}

function numericArray(value: unknown, maxItems = 100): number[] {
  return [...new Set(arrayValue(value).map((row) => Number(row)).filter((row) => Number.isInteger(row) && row > 0))].slice(0, maxItems);
}

function urlsInPayload(value: unknown): string[] {
  const urls: string[] = [];
  const visit = (row: unknown) => {
    if (Array.isArray(row)) row.forEach(visit);
    else if (row && typeof row === "object") {
      for (const [key, item] of Object.entries(row as Record<string, unknown>)) {
        if ((key === "url" || key === "destination") && typeof item === "string" && /^https?:\/\//i.test(item)) urls.push(item);
        else visit(item);
      }
    }
  };
  visit(value);
  return urls;
}

function pathsInPayload(payload: Record<string, unknown>): string[] {
  return ["path", "destinationPath", "sourcePath", "folderPath", "cwd", "destination"]
    .map((key) => payload[key])
    .filter((row): row is string => typeof row === "string" && row.length > 0 && !/^https?:\/\//i.test(row));
}

function applicationsInPayload(payload: Record<string, unknown>): string[] {
  return ["application", "packageName"].map((key) => payload[key]).filter((row): row is string => typeof row === "string" && row.length > 0);
}

function requireScopeEntries(kind: ScopeKind, payload: Record<string, unknown>, profile: any): void {
  const level = Number(profile?.accessLevel ?? 0);
  if (kind === "domain") {
    const urls = urlsInPayload(payload);
    if (!urls.length) return;
    const domains = stringArray(profile?.allowedDomains).map((row) => row.toLowerCase());
    for (const raw of urls) {
      const host = new URL(raw).hostname;
      if (!domains.length && level < 4) fail(403, `No authorized domain scope permits ${host}`);
      if (domains.length && !hostAllowed(host, domains)) fail(403, `Domain ${host} is outside the authorized device scope`);
    }
  }
  if (kind === "folder") {
    const paths = pathsInPayload(payload);
    if (!paths.length) return;
    const folders = stringArray(profile?.allowedFolders, 100, 1024);
    for (const path of paths) {
      if (!folders.length && level < 4) fail(403, `No authorized folder scope permits ${path}`);
      if (folders.length && !pathAllowed(path, folders)) fail(403, `Path ${path} is outside the authorized filesystem scope`);
    }
  }
  if (kind === "application") {
    const apps = applicationsInPayload(payload);
    if (!apps.length) return;
    const allowed = stringArray(profile?.allowedApplications);
    for (const application of apps) {
      if (!allowed.length && level < 4) fail(403, `No authorized application scope permits ${application}`);
      if (allowed.length && !applicationAllowed(application, allowed)) fail(403, `Application ${application} is outside the authorized application scope`);
    }
  }
}

function actionPolicyChain(actionType: DeviceControlActionType, payload: Record<string, unknown>): Array<{ actionType: DeviceControlActionType; definition: ActionDef; payload: Record<string, unknown> }> {
  const definition = DEVICE_CONTROL_ACTION_DEFINITIONS[actionType];
  if (!definition) fail(400, "Unsupported control action type");
  const chain = [{ actionType, definition, payload }];
  if (actionType === "browser_workflow" || actionType === "desktop_workflow") {
    for (const step of arrayValue(payload.steps)) {
      const row = objectValue(step);
      const nestedType = row.actionType as DeviceControlActionType;
      const nestedDefinition = DEVICE_CONTROL_ACTION_DEFINITIONS[nestedType];
      if (!nestedDefinition) fail(400, "Unsupported workflow step action type");
      chain.push({ actionType: nestedType, definition: nestedDefinition, payload: objectValue(row.payload) });
    }
  }
  return chain;
}

function evaluateControlPolicy(input: {
  device: any;
  profile: any | null;
  actionType: DeviceControlActionType;
  payload: Record<string, unknown>;
  businessId?: number | null;
  capabilityManifest?: any | null;
}): { riskLevel: Risk; requiresApproval: boolean } {
  const chain = actionPolicyChain(input.actionType, input.payload);
  const definition = chain[0]!.definition;
  const profile = input.profile;
  const riskOrder: Risk[] = ["low", "medium", "high"];
  const highestRisk = chain.reduce<Risk>((highest, row) => riskOrder.indexOf(row.definition.risk) > riskOrder.indexOf(highest) ? row.definition.risk : highest, "low");
  const minimumLevel = Math.max(...chain.map((row) => row.definition.minimumLevel));
  const mutating = chain.some((row) => row.definition.mutating);
  const interactive = chain.some((row) => row.definition.interactive);
  const requiredPermissions = [...new Set(chain.flatMap((row) => row.definition.permissions))];
  if (!profile) {
    if (!isLegacyCompatible(input.actionType) || chain.length > 1) fail(403, "This action requires an explicit Device Control permission profile");
    return { riskLevel: highestRisk, requiresApproval: false };
  }
  if (Number(profile.accessLevel ?? 0) <= 0) fail(403, "Device control is disabled for this device");
  if (profile.expiresAt && new Date(profile.expiresAt).getTime() <= Date.now()) fail(403, "Device control permissions have expired");
  if (Number(profile.accessLevel) < minimumLevel) fail(403, `Access level ${profile.accessLevel} does not permit ${input.actionType}; level ${minimumLevel} is required`);
  if (profile.readOnly && mutating) fail(403, "Read-only device permissions do not permit mutating actions");
  for (const permission of requiredPermissions) {
    if (!grantEnabled(profile, permission)) fail(403, `Missing device permission ${permission}`);
  }
  if (input.businessId != null) {
    if (!grantEnabled(profile, "business_device_usage")) fail(403, "Missing device permission business_device_usage");
    const assignments = numericArray(profile.businessAssignments);
    if (!assignments.includes(input.businessId)) fail(403, "Business is outside the authorized device scope");
  }
  for (const row of chain) {
    requireScopeEntries(row.definition.scopeKind, row.payload, profile);
    if (["file_download", "download_file_browser", "transfer_file"].includes(row.actionType)) {
      requireScopeEntries("domain", row.payload, profile);
    }
  }
  const unsupported = stringArray(input.capabilityManifest?.unsupportedActions);
  const supportedManifest = stringArray(input.capabilityManifest?.supportedActions);
  for (const row of chain) {
    if (input.device.surface === "mobile") {
      if (!MOBILE_BASELINE_ACTIONS.has(row.actionType) && !supportedManifest.includes(row.actionType)) fail(400, "Mobile operating-system restrictions do not permit this action without an explicit device capability manifest");
    } else if (!["desktop", "mobile"].includes(input.device.surface)) {
      if (!supportedManifest.includes(row.actionType)) fail(400, `Control action ${row.actionType} is not supported on ${input.device.surface} devices`);
    }
    if (unsupported.includes(row.actionType)) fail(400, `Device capability manifest marks ${row.actionType} unsupported`);
    if (input.capabilityManifest && supportedManifest.length && !supportedManifest.includes(row.actionType)) fail(400, `Device capability manifest does not support ${row.actionType}`);
  }
  const grants = permissionObject(profile.permissions);
  const grantApproval = requiredPermissions.some((permission) => grants[permission]?.approvalRequired === true);
  const interactiveApproval = Number(profile.accessLevel) === 2 && profile.requireInteractiveApproval !== false && interactive;
  return { riskLevel: highestRisk, requiresApproval: highestRisk === "high" || grantApproval || interactiveApproval };
}

async function getPermissionProfileTx(tx: any, userId: number, deviceDbId: number): Promise<any | null> {
  const rows = await tx.select().from(deviceControlPermissionProfiles).where(and(
    eq(deviceControlPermissionProfiles.userId, userId),
    eq(deviceControlPermissionProfiles.deviceDbId, deviceDbId),
  )).for("update");
  return rows[0] ?? null;
}

async function getCapabilityManifestTx(tx: any, deviceDbId: number): Promise<any | null> {
  const rows = await tx.select().from(deviceControlCapabilityManifests).where(eq(deviceControlCapabilityManifests.deviceDbId, deviceDbId)).for("update");
  return rows[0] ?? null;
}

async function getControlSessionTx(tx: any, userId: number, sessionId: string): Promise<any | null> {
  const rows = await tx.select().from(deviceControlSessions).where(and(
    eq(deviceControlSessions.userId, userId),
    eq(deviceControlSessions.sessionId, sessionId),
  )).for("update");
  return rows[0] ?? null;
}

async function revokePendingApprovalsForJobsTx(tx: any, userId: number, jobDbIds: number[], reason: string): Promise<number> {
  if (!jobDbIds.length) return 0;
  const now = new Date();
  const rows = await tx.update(deviceControlApprovalRequests).set({
    status: "revoked",
    decisionReason: reason.slice(0, 500),
    decidedAt: now,
    updatedAt: now,
  }).where(and(
    eq(deviceControlApprovalRequests.userId, userId),
    eq(deviceControlApprovalRequests.status, "pending"),
    inArray(deviceControlApprovalRequests.jobDbId, jobDbIds),
  )).returning({ id: deviceControlApprovalRequests.id });
  return rows.length;
}

async function cancelSessionJobsTx(tx: any, userId: number, sessionDbId: number, reason: string): Promise<{ cancelled: number; running: number }> {
  const now = new Date();
  const queued = await tx.update(deviceControlJobs).set({
    status: "cancelled", error: reason, cancelRequested: false, leaseExpiresAt: null, completedAt: now, updatedAt: now,
  }).where(and(eq(deviceControlJobs.userId, userId), eq(deviceControlJobs.sessionDbId, sessionDbId), inArray(deviceControlJobs.status, ["queued", "awaiting_approval"]))).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
  const running = await tx.update(deviceControlJobs).set({ cancelRequested: true, updatedAt: now }).where(and(
    eq(deviceControlJobs.userId, userId), eq(deviceControlJobs.sessionDbId, sessionDbId), inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES),
  )).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
  for (const job of [...queued, ...running]) {
    await auditTx(tx, { userId, jobDbId: job.id, agentDbId: job.agentDbId, eventType: "job.session_stopped", payload: { jobId: job.jobId, reason } });
  }
  await revokePendingApprovalsForJobsTx(tx, userId, queued.map((job: any) => job.id), reason);
  return { cancelled: queued.length, running: running.length };
}

async function expireControlSessionsTx(tx: any, userId: number): Promise<void> {
  const now = new Date();
  const expired = await tx.update(deviceControlSessions).set({ status: "expired", terminatedAt: now, updatedAt: now }).where(and(
    eq(deviceControlSessions.userId, userId), inArray(deviceControlSessions.status, ["active", "paused", "disconnected"]), lt(deviceControlSessions.expiresAt, now),
  )).returning();
  for (const session of expired) {
    await cancelSessionJobsTx(tx, userId, session.id, "Control session expired");
    await auditTx(tx, { userId, eventType: "session.expired", payload: { sessionId: session.sessionId, deviceDbId: session.deviceDbId } });
  }
}

async function terminateControlSessionsForDeviceTx(tx: any, userId: number, deviceDbId: number, reason: string): Promise<number> {
  const now = new Date();
  const rows = await tx.update(deviceControlSessions).set({ status: "terminated", terminatedAt: now, terminationReason: reason, updatedAt: now }).where(and(
    eq(deviceControlSessions.userId, userId), eq(deviceControlSessions.deviceDbId, deviceDbId), inArray(deviceControlSessions.status, ["active", "paused", "disconnected"]),
  )).returning();
  for (const session of rows) {
    await cancelSessionJobsTx(tx, userId, session.id, reason);
    await auditTx(tx, { userId, eventType: "session.terminated", payload: { sessionId: session.sessionId, reason } });
  }
  return rows.length;
}

async function requireActiveUserTx(tx: any, userId: number): Promise<void> {
  // NO KEY UPDATE serializes with account suspension without blocking the
  // key-share check PostgreSQL performs when audit rows reference users.
  const rows = await tx.select({ active: usersTable.active }).from(usersTable).where(eq(usersTable.id, userId)).for("no key update");
  if (!rows[0] || rows[0].active === false) fail(403, "Account suspended");
}

function jobFingerprint(job: any): string {
  return fingerprint({ deviceDbId: job.deviceDbId, actionType: job.actionType, payload: objectValue(job.payload), businessId: job.businessId ?? null, projectId: objectValue(job.businessContext).projectId ?? null, sessionDbId: job.sessionDbId ?? null });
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
  projectId?: string | number;
  sessionId?: string;
  idempotencyKey: string;
}) {
  return capture(async () => {
    // Resolve outside the job transaction: the resolver uses the shared pool,
    // so awaiting it while holding a transaction connection can starve the pool
    // during a burst of scoped control jobs.
    const businessContext = input.businessId == null ? null : await resolveBusinessContext({ userId, businessId: input.businessId });
    if (input.businessId != null && !businessContext) fail(404, "Business not found");
    const projectId = input.projectId == null ? null : String(input.projectId).trim();
    if (projectId !== null && (!projectId || projectId.length > 200)) fail(400, "projectId must be 1-200 characters");
    return db.transaction(async (tx) => {
    const device = await getDeviceTx(tx, userId, input.deviceId);
    if (!device) fail(404, "Device not found");
    const payload = normalizeActionPayload(input.actionType, input.payload);
    const existingRows = await tx.select().from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, userId),
      eq(deviceControlJobs.idempotencyKey, input.idempotencyKey),
    ));
    const existing = existingRows[0];
    const actionType = input.actionType as DeviceControlActionType;
    if (!(DEVICE_CONTROL_ACTIONS as readonly string[]).includes(input.actionType)) fail(400, "Unsupported control action type");
    const sessionRows = input.sessionId ? await tx.select().from(deviceControlSessions).where(and(eq(deviceControlSessions.userId, userId), eq(deviceControlSessions.sessionId, input.sessionId))).for("update") : [];
    const session = sessionRows[0] ?? null;
    const expectedFingerprint = fingerprint({ deviceDbId: device.id, actionType: input.actionType, payload, businessId: businessContext?.businessId ?? null, projectId, sessionDbId: session?.id ?? null });
    if (existing) {
      if (jobFingerprint(existing) !== expectedFingerprint) fail(409, "Control job idempotency key was already used with different parameters");
      return { duplicate: true, job: existing };
    }
    requireControlDevice(device);
    await expireControlSessionsTx(tx, userId);
    if (input.sessionId && !session) fail(404, "Control session not found");
    if (session) {
      if (session.deviceDbId !== device.id) fail(400, "Control session belongs to a different device");
      if (session.status !== "active") fail(409, `Control session is ${session.status}`);
      if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) fail(409, "Control session has expired");
      if (businessContext?.businessId != null && session.businessId != null && session.businessId !== businessContext.businessId) fail(403, "Control session is scoped to a different business");
      if (Number(session.accessLevel) < Math.max(...actionPolicyChain(actionType, payload).map((row) => row.definition.minimumLevel))) fail(403, "Control session access level is insufficient for this action");
    }
    const profile = await getPermissionProfileTx(tx, userId, device.id);
    const capabilityManifest = await getCapabilityManifestTx(tx, device.id);
    if (profile && projectId) {
      const projectAssignments = stringArray(profile.projectAssignments, 100, 200);
      if (projectAssignments.length && !projectAssignments.includes(projectId)) fail(403, "Project is outside the authorized device scope");
    }
    const policy = evaluateControlPolicy({ device, profile, actionType, payload, businessId: businessContext?.businessId ?? null, capabilityManifest });
    const state = await getStateTx(tx, userId);
    if (state?.halted) fail(409, "Desktop control is stopped; resume control before creating jobs");
    await expireStaleJobsTx(tx, userId, {});
    const activeCounts = await tx.select({ count: sql<number>`count(*)::int` }).from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, userId),
      inArray(deviceControlJobs.status, ["queued", "awaiting_approval", ...RUNNING_JOB_STATUSES]),
    ));
    if (Number(activeCounts[0]?.count ?? 0) >= MAX_ACTIVE_JOBS_PER_USER) fail(429, "Too many unfinished desktop-control jobs; wait for completion or cancel jobs first");
    const inserted = await tx.insert(deviceControlJobs).values({
      jobId: publicId("dcj"),
      userId,
      businessId: businessContext?.businessId ?? null,
      deviceDbId: device.id,
      sessionDbId: session?.id ?? null,
      actionType: input.actionType,
      payload,
      businessContext: businessContext || projectId ? { ...(businessContext ? freezeBusinessContext(businessContext) : {}), ...(projectId ? { projectId } : {}) } : null,
      status: policy.requiresApproval ? "awaiting_approval" : "queued",
      createdBy: "user",
      riskLevel: policy.riskLevel,
      idempotencyKey: input.idempotencyKey,
    }).returning();
    const job = inserted[0];
    if (!job) fail(500, "Control job could not be created");
    await auditTx(tx, {
      userId,
      jobDbId: job.id,
      eventType: "job.created",
      payload: { jobId: job.jobId, actionType: job.actionType, deviceId: device.deviceId, sessionId: session?.sessionId ?? null, riskLevel: policy.riskLevel, userVisible: true, covertOperation: false, ...(job.businessContext ? { businessContext: job.businessContext } : {}) },
    });
    let approval: any = null;
    if (policy.requiresApproval) {
      const approvalRows = await tx.insert(deviceControlApprovalRequests).values({
        approvalId: publicId("dcaap"), userId, deviceDbId: device.id, jobDbId: job.id, actionType: job.actionType, payload,
        payloadHash: fingerprint(payload), riskLevel: policy.riskLevel, status: "pending", requestedBy: "user",
        reason: "Device action requires explicit approval", expiresAt: new Date(Date.now() + APPROVAL_TTL_MS), idempotencyKey: `approval:${input.idempotencyKey}`,
      }).returning();
      approval = approvalRows[0] ?? null;
      await auditTx(tx, { userId, jobDbId: job.id, eventType: "approval.requested", payload: { jobId: job.jobId, approvalId: approval?.approvalId, actionType: job.actionType, riskLevel: policy.riskLevel } });
    }
    return { duplicate: false, job, approval };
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
    }).where(and(eq(deviceControlJobs.userId, userId), inArray(deviceControlJobs.status, ["queued", "awaiting_approval"]))).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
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
    await revokePendingApprovalsForJobsTx(tx, userId, queued.map((job: any) => job.id), input.reason ?? "Emergency stop");
    const terminatedSessions = await tx.update(deviceControlSessions).set({ status: "terminated", terminatedAt: now, terminationReason: input.reason ?? "Emergency stop", updatedAt: now }).where(and(
      eq(deviceControlSessions.userId, userId), inArray(deviceControlSessions.status, ["active", "paused", "disconnected"]),
    )).returning({ id: deviceControlSessions.id });
    await auditTx(tx, {
      userId,
      eventType: "control.emergency_stop",
      payload: { reason: input.reason ?? "Emergency stop", cancelledQueuedJobs: queued.length, cancellationRequestedRunningJobs: running.length, terminatedSessions: terminatedSessions.length },
    });
    return { halted: true, cancelledQueuedJobs: queued.length, cancellationRequestedRunningJobs: running.length, terminatedSessions: terminatedSessions.length };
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
    inArray(deviceControlJobs.status, ["queued", "awaiting_approval", ...RUNNING_JOB_STATUSES]),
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
  await revokePendingApprovalsForJobsTx(tx, userId, jobs.map((job: any) => job.id), reason ?? "Device revoked");
  for (const agent of agents) {
    await auditTx(tx, {
      userId,
      agentDbId: agent.id,
      eventType: "agent.device_revoked",
      payload: { agentId: agent.agentId, reason: reason ?? null },
    });
  }
  await terminateControlSessionsForDeviceTx(tx, userId, deviceDbId, reason ?? "Device revoked");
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
  const expiredApprovals = await tx.update(deviceControlApprovalRequests).set({ status: "expired", updatedAt: now }).where(and(
    eq(deviceControlApprovalRequests.userId, userId), eq(deviceControlApprovalRequests.status, "pending"), lt(deviceControlApprovalRequests.expiresAt, now),
  )).returning();
  for (const approval of expiredApprovals) {
    if (approval.jobDbId != null) {
      await tx.update(deviceControlJobs).set({ status: "cancelled", error: "Approval request expired", completedAt: now, updatedAt: now }).where(and(
        eq(deviceControlJobs.id, approval.jobDbId), eq(deviceControlJobs.status, "awaiting_approval"),
      ));
    }
    await auditTx(tx, { userId, jobDbId: approval.jobDbId, eventType: "approval.expired", payload: { approvalId: approval.approvalId, jobDbId: approval.jobDbId } });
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
    const device = await validateAgentForControlTx(tx, agent);
    const now = new Date();
    await tx.update(deviceControlAgents).set({ lastSeenAt: now, updatedAt: now }).where(eq(deviceControlAgents.id, agent.id));
    const state = await getStateTx(tx, agent.userId);

    await expireStaleJobsTx(tx, agent.userId, { deviceDbId: agent.deviceDbId });
    await expireControlSessionsTx(tx, agent.userId);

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
    )).orderBy(asc(deviceControlJobs.createdAt)).limit(10);
    if (!candidates.length) return { halted: false, job: null, cancellations };
    const profile = await getPermissionProfileTx(tx, agent.userId, agent.deviceDbId);
    const capabilityManifest = await getCapabilityManifestTx(tx, agent.deviceDbId);
    let candidate: any = null;
    for (const row of candidates) {
      if (row.sessionDbId != null) {
        const sessionRows = await tx.select().from(deviceControlSessions).where(eq(deviceControlSessions.id, row.sessionDbId)).for("update");
        const session = sessionRows[0];
        if (!session || session.status !== "active") continue;
      }
      try {
        evaluateControlPolicy({ device, profile, actionType: row.actionType as DeviceControlActionType, payload: objectValue(row.payload), businessId: row.businessId ?? null, capabilityManifest });
        candidate = row;
        break;
      } catch (error) {
        const message = error instanceof ServiceException ? error.message : "Control job is no longer authorized";
        await tx.update(deviceControlJobs).set({ status: "cancelled", error: message, completedAt: now, updatedAt: now }).where(eq(deviceControlJobs.id, row.id));
        await auditTx(tx, { userId: agent.userId, jobDbId: row.id, agentDbId: agent.id, eventType: "job.permission_revoked", payload: { jobId: row.jobId, reason: message } });
      }
    }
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
    if (job.sessionDbId != null) {
      await tx.update(deviceControlSessions).set({
        agentDbId: agent.id,
        currentActivity: { state: "running", jobId: job.jobId, actionType: job.actionType, startedAt: now.toISOString(), userVisible: true },
        lastActivityAt: now,
        updatedAt: now,
      }).where(eq(deviceControlSessions.id, job.sessionDbId));
    }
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
        sessionDbId: job.sessionDbId ?? null,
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
    const resultObject = objectValue(redactSensitiveResult(input.result));
    const maxResultBytes = ["capture_screenshot", "observe_screen"].includes(job.actionType) ? 1_000_000 : MAX_STORED_OBJECT_BYTES;
    if (jsonSizeBytes(resultObject) > maxResultBytes) fail(400, "Control job result is too large");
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
    if (job.sessionDbId) {
      await tx.update(deviceControlSessions).set({
        currentActivity: { state: "idle", lastCompletedJobId: job.jobId, actionType: job.actionType, resultStatus: input.status, completedAt: now.toISOString() },
        lastActivityAt: now,
        updatedAt: now,
      }).where(eq(deviceControlSessions.id, job.sessionDbId));
    }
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

function normalizePermissionGrantsInput(value: unknown): Record<string, Record<string, unknown>> {
  const source = objectValue(value);
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, raw] of Object.entries(source)) {
    if (!(DEVICE_CONTROL_PERMISSIONS as readonly string[]).includes(key)) fail(400, `Unsupported permission ${key}`);
    const grant = raw === true ? { enabled: true } : objectValue(raw);
    if (raw !== true && raw !== false && (!raw || typeof raw !== "object" || Array.isArray(raw))) fail(400, `Permission ${key} must be a boolean or grant object`);
    if (raw === false) {
      out[key] = { enabled: false };
      continue;
    }
    const normalized: Record<string, unknown> = { enabled: grant.enabled !== false };
    if (grant.approvalRequired !== undefined) normalized.approvalRequired = grant.approvalRequired === true;
    if (grant.expiresAt !== undefined && grant.expiresAt !== null) {
      const expiresAt = new Date(String(grant.expiresAt));
      if (!Number.isFinite(expiresAt.getTime())) fail(400, `Permission ${key} expiresAt must be a valid date-time`);
      normalized.expiresAt = expiresAt.toISOString();
    }
    out[key] = normalized;
  }
  return out;
}

function permissionProfileFingerprint(input: Record<string, unknown>): string {
  return fingerprint(stableNormalized(input));
}

function storedPermissionProfileFingerprint(profile: Record<string, unknown>): string {
  return permissionProfileFingerprint({
    accessLevel: profile.accessLevel,
    permissions: profile.permissions,
    allowedApplications: profile.allowedApplications,
    allowedFolders: profile.allowedFolders,
    allowedDomains: profile.allowedDomains,
    businessAssignments: profile.businessAssignments,
    projectAssignments: profile.projectAssignments,
    readOnly: profile.readOnly,
    requireInteractiveApproval: profile.requireInteractiveApproval,
    maxSessionMinutes: profile.maxSessionMinutes,
    expiresAt: profile.expiresAt,
  });
}

async function cancelDeviceJobsForPermissionChangeTx(tx: any, userId: number, deviceDbId: number, reason: string): Promise<{ cancelled: number; running: number }> {
  const now = new Date();
  const queued = await tx.update(deviceControlJobs).set({
    status: "cancelled", error: reason, cancelRequested: false, leaseExpiresAt: null, completedAt: now, updatedAt: now,
  }).where(and(eq(deviceControlJobs.userId, userId), eq(deviceControlJobs.deviceDbId, deviceDbId), inArray(deviceControlJobs.status, ["queued", "awaiting_approval"]))).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
  const running = await tx.update(deviceControlJobs).set({ cancelRequested: true, updatedAt: now }).where(and(
    eq(deviceControlJobs.userId, userId), eq(deviceControlJobs.deviceDbId, deviceDbId), inArray(deviceControlJobs.status, RUNNING_JOB_STATUSES),
  )).returning({ id: deviceControlJobs.id, jobId: deviceControlJobs.jobId, agentDbId: deviceControlJobs.agentDbId });
  for (const job of [...queued, ...running]) {
    await auditTx(tx, { userId, jobDbId: job.id, agentDbId: job.agentDbId, eventType: "job.permission_change_stopped", payload: { jobId: job.jobId, reason } });
  }
  await revokePendingApprovalsForJobsTx(tx, userId, queued.map((job: any) => job.id), reason);
  return { cancelled: queued.length, running: running.length };
}

export async function upsertDeviceControlPermissions(userId: number, deviceId: string, input: {
  accessLevel: number;
  permissions?: unknown;
  allowedApplications?: unknown;
  allowedFolders?: unknown;
  allowedDomains?: unknown;
  businessAssignments?: unknown;
  projectAssignments?: unknown;
  readOnly?: boolean;
  requireInteractiveApproval?: boolean;
  maxSessionMinutes?: number | null;
  expiresAt?: string | null;
  metadata?: unknown;
  idempotencyKey: string;
}) {
  return capture(async () => {
    if (!DEVICE_CONTROL_ACCESS_LEVELS.includes(input.accessLevel as never)) fail(400, "accessLevel must be an integer between 0 and 4");
    const businesses = numericArray(input.businessAssignments);
    for (const businessId of businesses) {
      if (!(await resolveBusinessContext({ userId, businessId }))) fail(404, `Business ${businessId} not found`);
    }
    return db.transaction(async (tx) => {
      const device = await getDeviceTx(tx, userId, deviceId);
      requireControlDevice(device);
      const permissions = normalizePermissionGrantsInput(input.permissions ?? {});
      const normalized = {
        accessLevel: input.accessLevel,
        permissions,
        allowedApplications: stringArray(input.allowedApplications),
        allowedFolders: stringArray(input.allowedFolders, 100, 1024),
        allowedDomains: stringArray(input.allowedDomains).map((row) => row.toLowerCase()),
        businessAssignments: businesses,
        projectAssignments: stringArray(input.projectAssignments, 100, 200),
        readOnly: input.readOnly === true,
        requireInteractiveApproval: input.requireInteractiveApproval !== false,
        maxSessionMinutes: input.maxSessionMinutes ?? null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      };
      if (normalized.maxSessionMinutes != null && (!Number.isInteger(normalized.maxSessionMinutes) || normalized.maxSessionMinutes < 1 || normalized.maxSessionMinutes > 24 * 60)) fail(400, "maxSessionMinutes must be between 1 and 1440");
      if (normalized.expiresAt && !Number.isFinite(normalized.expiresAt.getTime())) fail(400, "expiresAt must be a valid date-time");
      const metadata = { ...boundedObject(input.metadata, "Permission metadata", 4000), requestFingerprint: permissionProfileFingerprint(normalized) };
      const existing = await getPermissionProfileTx(tx, userId, device.id);
      const now = new Date();
      let profile: any;
      let duplicate = false;
      if (!existing) {
        const inserted = await tx.insert(deviceControlPermissionProfiles).values({
          profileId: publicId("dcpp"), userId, deviceDbId: device.id, ...normalized, metadata, idempotencyKey: input.idempotencyKey,
        }).returning();
        profile = inserted[0];
      } else {
        if (existing.idempotencyKey === input.idempotencyKey) {
          if (storedPermissionProfileFingerprint(existing) === metadata.requestFingerprint) return { duplicate: true, profile: existing };
          fail(409, "Permission idempotency key was already used with different parameters");
        }
        const updated = await tx.update(deviceControlPermissionProfiles).set({
          ...normalized, metadata, idempotencyKey: input.idempotencyKey, revision: existing.revision + 1, updatedAt: now,
        }).where(eq(deviceControlPermissionProfiles.id, existing.id)).returning();
        profile = updated[0] ?? existing;
      }
      const stopped = await cancelDeviceJobsForPermissionChangeTx(tx, userId, device.id, "Device permissions changed; jobs require fresh authorization");
      const terminatedSessions = duplicate ? 0 : await terminateControlSessionsForDeviceTx(tx, userId, device.id, "Device permissions changed; sessions require fresh authorization");
      await auditTx(tx, { userId, eventType: "permissions.upserted", payload: { deviceId: device.deviceId, profileId: profile.profileId, accessLevel: normalized.accessLevel, revision: profile.revision, stopped, terminatedSessions } });
      return { duplicate, profile, stopped, terminatedSessions };
    });
  });
}

export async function getDeviceControlPermissions(userId: number, deviceId: string) {
  return capture(async () => {
    const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, deviceId), eq(deviceIdentities.userId, userId)));
    const device = deviceRows[0];
    if (!device) fail(404, "Device not found");
    const rows = await db.select().from(deviceControlPermissionProfiles).where(eq(deviceControlPermissionProfiles.deviceDbId, device.id));
    return { device, profile: rows[0] ?? null, legacyBaselineActive: !rows[0], permissionKeys: DEVICE_CONTROL_PERMISSIONS, accessLevels: DEVICE_CONTROL_ACCESS_LEVELS };
  });
}

export async function revokeDeviceControlPermissions(userId: number, deviceId: string, input: { reason?: string; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const device = await getDeviceTx(tx, userId, deviceId);
    requireControlDevice(device);
    const existing = await getPermissionProfileTx(tx, userId, device.id);
    const now = new Date();
    let profile: any = existing;
    if (!existing) {
      const inserted = await tx.insert(deviceControlPermissionProfiles).values({
        profileId: publicId("dcpp"), userId, deviceDbId: device.id, accessLevel: 0, permissions: {}, metadata: { revokedWithoutPriorProfile: true, lastRevocationKey: input.idempotencyKey }, idempotencyKey: input.idempotencyKey,
      }).returning();
      profile = inserted[0];
    } else {
      if (objectValue(existing.metadata).lastRevocationKey === input.idempotencyKey && existing.accessLevel === 0) return { duplicate: true, profile: existing };
      const updated = await tx.update(deviceControlPermissionProfiles).set({
        accessLevel: 0, permissions: {}, metadata: { ...objectValue(existing.metadata), lastRevocationKey: input.idempotencyKey }, revision: existing.revision + 1, updatedAt: now,
      }).where(eq(deviceControlPermissionProfiles.id, existing.id)).returning();
      profile = updated[0] ?? existing;
    }
    const stopped = await cancelDeviceJobsForPermissionChangeTx(tx, userId, device.id, input.reason ?? "Device permissions revoked");
    const terminatedSessions = await terminateControlSessionsForDeviceTx(tx, userId, device.id, input.reason ?? "Device permissions revoked");
    await auditTx(tx, { userId, eventType: "permissions.revoked", payload: { deviceId: device.deviceId, reason: input.reason ?? null, stopped, terminatedSessions } });
    return { duplicate: false, profile, stopped, terminatedSessions };
  }));
}

function normalizeSessionExpiry(profile: any, requested?: string | null): Date | null {
  let expiry: Date | null = null;
  if (requested) {
    expiry = new Date(requested);
    if (!Number.isFinite(expiry.getTime())) fail(400, "expiresAt must be a valid date-time");
  }
  if (profile?.maxSessionMinutes) {
    const max = new Date(Date.now() + Number(profile.maxSessionMinutes) * 60_000);
    expiry = !expiry || max.getTime() < expiry.getTime() ? max : expiry;
  }
  if (profile?.expiresAt) {
    const permissionExpiry = new Date(profile.expiresAt);
    expiry = !expiry || permissionExpiry.getTime() < expiry.getTime() ? permissionExpiry : expiry;
  }
  return expiry;
}

export async function createDeviceControlSession(userId: number, input: {
  deviceId: string;
  businessId?: number;
  accessLevel?: number;
  expiresAt?: string;
  metadata?: unknown;
  idempotencyKey: string;
}) {
  return capture(async () => {
    const businessContext = input.businessId == null ? null : await resolveBusinessContext({ userId, businessId: input.businessId });
    if (input.businessId != null && !businessContext) fail(404, "Business not found");
    return db.transaction(async (tx) => {
      await expireControlSessionsTx(tx, userId);
      const device = await getDeviceTx(tx, userId, input.deviceId);
      requireControlDevice(device);
      const profile = await getPermissionProfileTx(tx, userId, device.id);
      if (!profile) fail(403, "Control sessions require an explicit Device Control permission profile");
      if (profile.expiresAt && new Date(profile.expiresAt).getTime() <= Date.now()) fail(403, "Device control permissions have expired");
      const maxLevel = Number(profile.accessLevel);
      const requestedLevel = input.accessLevel ?? maxLevel;
      if (!DEVICE_CONTROL_ACCESS_LEVELS.includes(requestedLevel as never)) fail(400, "accessLevel must be an integer between 0 and 4");
      if (requestedLevel <= 0) fail(403, "Device control is disabled for this device");
      if (requestedLevel > maxLevel) fail(403, "Control session access level exceeds the device permission profile");
      if (businessContext && profile) {
        if (!grantEnabled(profile, "business_device_usage")) fail(403, "Missing device permission business_device_usage");
        if (!numericArray(profile.businessAssignments).includes(businessContext.businessId)) fail(403, "Business is outside the authorized device scope");
      }
      const expiresAt = normalizeSessionExpiry(profile, input.expiresAt);
      const metadata = boundedObject(input.metadata, "Control session metadata", 4000);
      const requestFingerprint = fingerprint({ deviceId: device.deviceId, businessId: businessContext?.businessId ?? null, accessLevel: requestedLevel, requestedExpiresAt: input.expiresAt ?? null, metadata });
      const existingRows = await tx.select().from(deviceControlSessions).where(and(eq(deviceControlSessions.userId, userId), eq(deviceControlSessions.idempotencyKey, input.idempotencyKey)));
      const existing = existingRows[0];
      if (existing) {
        if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Control session idempotency key was already used with different parameters");
        return { duplicate: true, session: existing };
      }
      const inserted = await tx.insert(deviceControlSessions).values({
        sessionId: publicId("dcs"), userId, businessId: businessContext?.businessId ?? null, deviceDbId: device.id, accessLevel: requestedLevel,
        status: "active", lastActivityAt: new Date(), expiresAt, metadata: { ...metadata, requestFingerprint }, idempotencyKey: input.idempotencyKey,
      }).returning();
      const session = inserted[0];
      await auditTx(tx, { userId, eventType: "session.created", payload: { sessionId: session.sessionId, deviceId: device.deviceId, accessLevel: requestedLevel, userVisible: true } });
      return { duplicate: false, session };
    });
  });
}

export async function listDeviceControlSessions(userId: number, input: { deviceId?: string; status?: string; businessId?: number; limit?: number }) {
  return capture(async () => {
    await db.transaction(async (tx) => { await expireControlSessionsTx(tx, userId); });
    const predicates = [eq(deviceControlSessions.userId, userId)];
    if (input.deviceId) {
      const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, input.deviceId), eq(deviceIdentities.userId, userId)));
      if (!deviceRows[0]) fail(404, "Device not found");
      predicates.push(eq(deviceControlSessions.deviceDbId, deviceRows[0].id));
    }
    if (input.businessId != null) predicates.push(eq(deviceControlSessions.businessId, input.businessId));
    if (input.status) predicates.push(eq(deviceControlSessions.status, input.status));
    const sessions = await db.select().from(deviceControlSessions).where(and(...predicates)).orderBy(desc(deviceControlSessions.createdAt)).limit(Math.min(Math.max(input.limit ?? 50, 1), 200));
    return { sessions };
  });
}

async function transitionDeviceControlSession(userId: number, sessionId: string, transition: "pause" | "resume" | "terminate" | "disconnect", input: { reason?: string; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const session = await getControlSessionTx(tx, userId, sessionId);
    if (!session) fail(404, "Control session not found");
    const priorTransitions = arrayValue(objectValue(session.metadata).transitions);
    if (priorTransitions.some((row) => objectValue(row).idempotencyKey === input.idempotencyKey && objectValue(row).transition === transition)) return { duplicate: true, session };
    const now = new Date();
    let patch: Record<string, unknown> = { updatedAt: now };
    if (transition === "pause") {
      if (session.status !== "active") fail(409, `Control session is ${session.status}`);
      patch = { ...patch, status: "paused", pausedAt: now };
    } else if (transition === "resume") {
      if (!["paused", "disconnected"].includes(session.status)) fail(409, `Control session is ${session.status}`);
      if (session.expiresAt && new Date(session.expiresAt).getTime() <= now.getTime()) fail(409, "Control session has expired");
      patch = { ...patch, status: "active", lastActivityAt: now, reconnectCount: session.status === "disconnected" ? session.reconnectCount + 1 : session.reconnectCount };
    } else if (transition === "disconnect") {
      if (!["active", "paused"].includes(session.status)) fail(409, `Control session is ${session.status}`);
      patch = { ...patch, status: "disconnected" };
    } else {
      if (["terminated", "expired"].includes(session.status)) fail(409, `Control session is ${session.status}`);
      patch = { ...patch, status: "terminated", terminatedAt: now, terminationReason: input.reason ?? "Terminated by user" };
    }
    const transitions = [...priorTransitions, { transition, idempotencyKey: input.idempotencyKey, at: now.toISOString() }].slice(-50);
    patch.metadata = { ...objectValue(session.metadata), transitions };
    const updated = await tx.update(deviceControlSessions).set(patch).where(eq(deviceControlSessions.id, session.id)).returning();
    const next = updated[0] ?? session;
    if (["pause", "terminate", "disconnect"].includes(transition)) await cancelSessionJobsTx(tx, userId, session.id, input.reason ?? `Control session ${transition}`);
    await auditTx(tx, { userId, eventType: `session.${transition === "pause" ? "paused" : transition === "resume" ? "resumed" : transition === "disconnect" ? "disconnected" : "terminated"}`, payload: { sessionId: session.sessionId, reason: input.reason ?? null, idempotencyKey: input.idempotencyKey } });
    return { duplicate: false, session: next };
  }));
}

export async function pauseDeviceControlSession(userId: number, sessionId: string, input: { reason?: string; idempotencyKey: string }) { return transitionDeviceControlSession(userId, sessionId, "pause", input); }
export async function resumeDeviceControlSession(userId: number, sessionId: string, input: { reason?: string; idempotencyKey: string }) { return transitionDeviceControlSession(userId, sessionId, "resume", input); }
export async function terminateDeviceControlSession(userId: number, sessionId: string, input: { reason?: string; idempotencyKey: string }) { return transitionDeviceControlSession(userId, sessionId, "terminate", input); }
export async function disconnectDeviceControlSession(userId: number, sessionId: string, input: { reason?: string; idempotencyKey: string }) { return transitionDeviceControlSession(userId, sessionId, "disconnect", input); }

export async function listDeviceControlApprovals(userId: number, input: { status?: string; deviceId?: string; limit?: number }) {
  return capture(async () => {
    await db.transaction(async (tx) => { await expireStaleJobsTx(tx, userId); });
    const predicates = [eq(deviceControlApprovalRequests.userId, userId)];
    if (input.deviceId) {
      const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, input.deviceId), eq(deviceIdentities.userId, userId)));
      if (!deviceRows[0]) fail(404, "Device not found");
      predicates.push(eq(deviceControlApprovalRequests.deviceDbId, deviceRows[0].id));
    }
    if (input.status) predicates.push(eq(deviceControlApprovalRequests.status, input.status));
    const approvals = await db.select().from(deviceControlApprovalRequests).where(and(...predicates)).orderBy(desc(deviceControlApprovalRequests.createdAt)).limit(Math.min(Math.max(input.limit ?? 50, 1), 200));
    return { approvals };
  });
}

export async function decideDeviceControlApproval(userId: number, approvalId: string, decision: "approved" | "denied", input: { reason?: string; idempotencyKey: string }) {
  return capture(async () => db.transaction(async (tx) => {
    await expireStaleJobsTx(tx, userId);
    const rows = await tx.select().from(deviceControlApprovalRequests).where(and(eq(deviceControlApprovalRequests.userId, userId), eq(deviceControlApprovalRequests.approvalId, approvalId))).for("update");
    const approval = rows[0];
    if (!approval) fail(404, "Device control approval request not found");
    if (["approved", "denied", "cancelled"].includes(approval.status)) {
      if (approval.status === decision) return { duplicate: true, approval };
      fail(409, `Approval request is already ${approval.status}`);
    }
    if (approval.status !== "pending") fail(409, `Approval request is ${approval.status}`);
    const now = new Date();
    const updated = await tx.update(deviceControlApprovalRequests).set({
      status: decision, decisionReason: input.reason ?? null, decisionIdempotencyKey: input.idempotencyKey, decidedAt: now, updatedAt: now,
    }).where(eq(deviceControlApprovalRequests.id, approval.id)).returning();
    let job: any = null;
    if (approval.jobDbId != null) {
      const jobRows = await tx.select().from(deviceControlJobs).where(eq(deviceControlJobs.id, approval.jobDbId)).for("update");
      job = jobRows[0] ?? null;
      if (job && job.status === "awaiting_approval") {
        const jobPatch = decision === "approved"
          ? { status: "queued", updatedAt: now }
          : { status: "cancelled", error: input.reason ?? "Approval denied", completedAt: now, updatedAt: now };
        const updatedJobs = await tx.update(deviceControlJobs).set(jobPatch).where(eq(deviceControlJobs.id, job.id)).returning();
        job = updatedJobs[0] ?? job;
      }
    }
    await auditTx(tx, { userId, jobDbId: approval.jobDbId, eventType: `approval.${decision}`, payload: { approvalId: approval.approvalId, jobId: job?.jobId ?? null, reason: input.reason ?? null, idempotencyKey: input.idempotencyKey } });
    return { duplicate: false, approval: updated[0] ?? approval, job };
  }));
}

function validateManifestActions(value: unknown, field: string): string[] {
  const rows = stringArray(value, 200, 100);
  const invalid = rows.filter((row) => !(DEVICE_CONTROL_ACTIONS as readonly string[]).includes(row));
  if (invalid.length) fail(400, `${field} contains unsupported action ${invalid[0]}`);
  return rows;
}

export async function reportDeviceControlCapabilityManifest(agent: any, input: {
  osType?: string; osVersion?: string; deviceType?: string; agentVersion?: string; capabilities?: unknown; supportedActions?: unknown; unsupportedActions?: unknown; health?: unknown;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const device = await validateAgentForControlTx(tx, agent);
    const supportedActions = validateManifestActions(input.supportedActions, "supportedActions");
    const unsupportedActions = validateManifestActions(input.unsupportedActions, "unsupportedActions");
    if (supportedActions.some((row) => unsupportedActions.includes(row))) fail(400, "An action cannot be both supported and unsupported");
    const values = {
      userId: agent.userId, deviceDbId: device.id, agentDbId: agent.id,
      osType: input.osType?.slice(0, 100) ?? null, osVersion: input.osVersion?.slice(0, 100) ?? null, deviceType: input.deviceType?.slice(0, 100) ?? device.surface,
      agentVersion: input.agentVersion?.slice(0, 100) ?? null, capabilities: boundedObject(input.capabilities, "Device capabilities", 8000), supportedActions, unsupportedActions,
      health: boundedObject(input.health, "Device health", 4000), reportedAt: new Date(), updatedAt: new Date(),
    };
    const existing = await getCapabilityManifestTx(tx, device.id);
    let manifest: any;
    if (existing) {
      const updated = await tx.update(deviceControlCapabilityManifests).set(values).where(eq(deviceControlCapabilityManifests.id, existing.id)).returning();
      manifest = updated[0] ?? existing;
    } else {
      const inserted = await tx.insert(deviceControlCapabilityManifests).values({ manifestId: publicId("dcm"), ...values }).returning();
      manifest = inserted[0];
    }
    await auditTx(tx, { userId: agent.userId, agentDbId: agent.id, eventType: "capability_manifest.reported", payload: { deviceId: device.deviceId, manifestId: manifest.manifestId, supportedActions: supportedActions.length, unsupportedActions: unsupportedActions.length } });
    return { manifest };
  }));
}

export async function getDeviceControlCapabilities(userId: number, deviceId: string) {
  return capture(async () => {
    const rows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, deviceId), eq(deviceIdentities.userId, userId)));
    const device = rows[0];
    if (!device) fail(404, "Device not found");
    const manifests = await db.select().from(deviceControlCapabilityManifests).where(eq(deviceControlCapabilityManifests.deviceDbId, device.id));
    const manifest = manifests[0] ?? null;
    const supported = stringArray(manifest?.supportedActions);
    const unsupported = stringArray(manifest?.unsupportedActions);
    const mobileBaseline = MOBILE_BASELINE_ACTIONS;
    const actionSupport = Object.fromEntries(DEVICE_CONTROL_ACTIONS.map((action) => {
      if (unsupported.includes(action)) return [action, "unsupported_by_manifest"];
      if (supported.includes(action)) return [action, "supported_by_manifest"];
      if (device.surface === "desktop") return [action, manifest ? "not_reported_by_manifest" : "available_requires_paired_agent"];
      if (device.surface === "mobile") return [action, mobileBaseline.has(action) ? "limited_platform_support" : "unsupported_without_os_permission_manifest"];
      return [action, "unsupported_on_surface"];
    }));
    return {
      device, manifest,
      actionSupport,
      platformBoundaries: {
        mobileControlNotUnrestricted: true,
        operatingSystemPermissionsRequired: true,
        vehicleOrEmbeddedDevicesLimitedToOfficialNonSafetyCriticalOperations: true,
        signedInstallerAvailable: false,
        signedUpdateVerificationAvailable: false,
      },
    };
  });
}

export async function getDeviceControlMetadata() {
  return capture(async () => ({
    contractVersion: DEVICE_CONTROL_CONTRACT_VERSION,
    accessLevels: DEVICE_CONTROL_ACCESS_LEVELS,
    permissionKeys: DEVICE_CONTROL_PERMISSIONS,
    actions: DEVICE_CONTROL_ACTIONS,
    actionDefinitions: DEVICE_CONTROL_ACTION_DEFINITIONS,
    observationLoop: ["observe", "understand", "plan", "authorize", "act", "verify", "continue"],
    securityBoundaries: {
      noSecurityPolicyBypass: true,
      noCredentialMaterialInJobs: true,
      userVisibleControl: true,
      covertOperationForbidden: true,
      approvalRequiredForHighImpactActions: true,
      oauthOrOfficialApiPreferred: true,
      captchaMfaProviderRestrictionBypassForbidden: true,
      signedInstallersExternalBlocker: "No signed production installer/update certificate is available in the isolated backend validation environment",
    },
  }));
}

export async function getDeviceScreenPreview(userId: number, deviceId: string) {
  return capture(async () => {
    const deviceRows = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.deviceId, deviceId), eq(deviceIdentities.userId, userId)));
    const device = deviceRows[0];
    if (!device) fail(404, "Device not found");
    const profiles = await db.select().from(deviceControlPermissionProfiles).where(eq(deviceControlPermissionProfiles.deviceDbId, device.id));
    const profile = profiles[0];
    if (!profile || !grantEnabled(profile, "screen_viewing")) fail(403, "Screen preview requires the screen_viewing permission");
    const jobs = await db.select().from(deviceControlJobs).where(and(
      eq(deviceControlJobs.userId, userId), eq(deviceControlJobs.deviceDbId, device.id), eq(deviceControlJobs.status, "succeeded"), inArray(deviceControlJobs.actionType, ["capture_screenshot", "observe_screen"]),
    )).orderBy(desc(deviceControlJobs.completedAt)).limit(10);
    const job = jobs.find((row) => objectValue(row.result).screenshotBase64 || objectValue(row.result).previewBase64);
    if (!job) return { device, preview: null, available: false };
    const result = objectValue(job.result);
    return { device, available: true, preview: { jobId: job.jobId, capturedAt: job.completedAt, screenshotBase64: result.screenshotBase64 ?? result.previewBase64, sensitiveContentHandling: "Preview is returned only to the owning user after permission verification" } };
  });
}

export async function routeDeviceExecution(userId: number, input: {
  task: string;
  businessId?: number;
  nativeServiceAvailable?: boolean;
  existingApiIntegrationAvailable?: boolean;
  authorizedIntegrationAvailable?: boolean;
  browserAuthorized?: boolean;
  desktopAuthorized?: boolean;
  specializedAgentAvailable?: boolean;
  userActionRequired?: boolean;
}) {
  return capture(async () => {
    if (!input.task?.trim() || input.task.length > 1000) fail(400, "task is required and must be at most 1000 characters");
    if (input.businessId != null && !(await resolveBusinessContext({ userId, businessId: input.businessId }))) fail(404, "Business not found");
    const taskText = input.task.toLowerCase();
    const nativeInferred = /(business|venture|project|software|factory|commerce|product|order|invoice|customer|campaign|marketing|learning|economy|wallet|ledger|mission|builder)/.test(taskText);
    const connections = input.businessId == null ? [] : await db.select({ status: businessConnectionsTable.status, platformName: businessConnectionsTable.platformName }).from(businessConnectionsTable).where(eq(businessConnectionsTable.businessId, input.businessId)).limit(100);
    const existingApiInferred = connections.some((connection) => connection.status === "connected");
    const permissionProfiles = await db.select().from(deviceControlPermissionProfiles).where(eq(deviceControlPermissionProfiles.userId, userId)).limit(100);
    const desktopInferred = permissionProfiles.some((profile) => Number(profile.accessLevel) > 0 && (!input.businessId || numericArray(profile.businessAssignments).includes(input.businessId)));
    const availability = {
      nativeServiceAvailable: input.nativeServiceAvailable ?? nativeInferred,
      existingApiIntegrationAvailable: input.existingApiIntegrationAvailable ?? existingApiInferred,
      authorizedIntegrationAvailable: input.authorizedIntegrationAvailable === true,
      browserAuthorized: input.browserAuthorized === true,
      desktopAuthorized: input.desktopAuthorized ?? desktopInferred,
      specializedAgentAvailable: input.specializedAgentAvailable === true,
    };
    const candidates = [
      { method: "native_sgg_domain_service", available: availability.nativeServiceAvailable, rank: 1 },
      { method: "existing_external_api_integration", available: availability.existingApiIntegrationAvailable, rank: 2 },
      { method: "newly_developed_authorized_integration", available: availability.authorizedIntegrationAvailable, rank: 3 },
      { method: "authorized_browser_execution", available: availability.browserAuthorized, rank: 4 },
      { method: "authorized_desktop_execution", available: availability.desktopAuthorized, rank: 5 },
      { method: "specialized_agent_delegation", available: availability.specializedAgentAvailable, rank: 6 },
      { method: "user_action", available: true, rank: 7 },
    ].filter((row) => row.available).sort((a, b) => a.rank - b.rank);
    const selected = input.userActionRequired ? { method: "user_action", rank: 7 } : candidates[0];
    return {
      selectedMethod: selected.method,
      orderedCandidates: candidates.map(({ method, rank }) => ({ method, rank })),
      apiPreferredOverMouseKeyboard: true,
      availabilityEvidence: { ...availability, connectedBusinessServices: connections.filter((connection) => connection.status === "connected").length, authorizedDesktopPermissionProfiles: permissionProfiles.filter((profile) => Number(profile.accessLevel) > 0).length },
      rationale: input.userActionRequired
        ? "User action is required for authentication, authorization or a security-sensitive decision"
        : "Execution routing selects the first reliable authorized method in the required preference order and does not use mouse/keyboard automation when an authorized API is available",
    };
  });
}
