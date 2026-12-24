import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { adaptCapabilities, adaptFinancialPolicies, adaptLearningEvents, adaptOperations, adaptPlatformProfiles, db, usersTable } from "@workspace/db";
import { resolveBusinessContext, type CanonicalBusinessContext } from "../business-context";
import { computeMetadataContainsSensitiveMaterial, redactComputeSensitiveMaterial } from "../compute/security";

export const ADAPT_CONTRACT_VERSION = "project-adapt/v1";
export const ADAPT_OPERATION_TYPES = [
  "platform_discovery",
  "integration_acquisition",
  "browser_execution",
  "computer_execution",
  "software_execution",
  "business_operation",
  "domain_pilot",
  "ecommerce_pilot",
] as const;
export const ADAPT_INTEGRATION_TYPES = [
  "rest", "graphql", "openapi", "mcp", "webhook", "oauth", "sdk", "browser", "file", "database", "cloud", "custom",
] as const;
export const ADAPT_EXECUTION_KINDS = [
  "browser_navigation", "browser_form", "visual_screen_interpretation", "file_transfer",
  "terminal_execution", "software_development", "remote_compute", "local_device",
] as const;

export type Metadata = Record<string, unknown>;
export type ErrorResult = { error: string; status: number; code?: string };

export class AdaptError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AdaptError";
    this.status = status;
    this.code = code;
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new AdaptError(status, code, message);
}

export function errorResult(error: unknown): ErrorResult {
  if (error instanceof AdaptError) return { error: error.message, status: error.status, code: error.code };
  const row = error && typeof error === "object" ? error as { status?: unknown; message?: unknown; code?: unknown } : {};
  const status = Number(row.status);
  if (Number.isInteger(status) && status >= 400 && status < 600 && typeof row.message === "string") {
    return { error: row.message.slice(0, 1000), status, code: typeof row.code === "string" ? row.code : "adapt_error" };
  }
  return { error: error instanceof Error ? error.message.slice(0, 1000) : "Project ADAPT operation failed", status: 500, code: "adapt_internal_error" };
}

export function objectOf(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

export function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function boundedText(value: unknown, field: string, max: number, required = true): string {
  const text = String(value ?? "").trim();
  if ((!text && required) || text.length > max) fail(400, "invalid_input", `${field} must be ${required ? "1" : "0"}-${max} characters`);
  return text;
}

export function optionalPositiveInteger(value: unknown, field: string): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) fail(400, "invalid_input", `${field} must be a positive integer`);
  return parsed;
}

export function exactNonNegativeMicros(value: unknown, field: string, maximum = 1_000_000_000_000): number {
  const parsed = Number(value ?? 0);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maximum) {
    fail(400, "invalid_exact_amount", `${field} must be a non-negative exact integer micro-dollar amount within bounds`);
  }
  return parsed;
}

export function exactPositiveMicros(value: unknown, field: string, maximum = 1_000_000_000_000): number {
  const parsed = exactNonNegativeMicros(value, field, maximum);
  if (parsed <= 0) fail(400, "invalid_exact_amount", `${field} must be a positive exact integer micro-dollar amount`);
  return parsed;
}

export function publicId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

export function slugifyKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
}

export function canonicalUrlKey(value: string): string {
  try {
    const url = new URL(value);
    return slugifyKey(url.hostname + url.pathname.replace(/\/+$/, ""));
  } catch {
    return slugifyKey(value);
  }
}

export function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Metadata)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalize(item)]));
  }
  return value ?? null;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(stableNormalize(value));
}

export function payloadHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sanitizeAdaptValue(value: unknown): unknown {
  return redactComputeSensitiveMaterial(value);
}

export function sanitizeMetadata(value: unknown): Metadata {
  return objectOf(sanitizeAdaptValue(value));
}

export function assertNoSecrets(value: unknown, field: string): void {
  if (computeMetadataContainsSensitiveMaterial(value)) {
    fail(400, "raw_secret_not_allowed", `${field} must not contain raw credentials, tokens, passwords or secret material`);
  }
}

export function assertPayloadBounded(value: unknown, field: string, bytes = 64_000): void {
  assertNoSecrets(value, field);
  if (Buffer.byteLength(JSON.stringify(value ?? {}), "utf8") > bytes) {
    fail(400, "payload_too_large", `${field} must be at most ${bytes} bytes`);
  }
}

export async function validateAdaptBusinessScope(userId: number, businessId?: number | null, workspaceId?: number | null): Promise<CanonicalBusinessContext | null> {
  if (businessId == null) {
    if (workspaceId != null) fail(400, "workspace_requires_business", "workspaceId requires businessId");
    return null;
  }
  const context = await resolveBusinessContext({ userId, businessId, workspaceId: workspaceId ?? null });
  if (!context) fail(404, "business_not_found", "Business not found");
  return context;
}

export function parseJsonObjectFromModel(content: string): Metadata {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) fail(502, "model_output_invalid", "The OpenRouter response did not contain a JSON object");
  try {
    return objectOf(JSON.parse(content.slice(start, end + 1)));
  } catch {
    fail(502, "model_output_invalid", "The OpenRouter response did not contain valid JSON");
  }
}

export function confidenceBasisPoints(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed >= 0 && parsed <= 1) return Math.round(parsed * 10_000);
  if (parsed >= 0 && parsed <= 100) return Math.round(parsed * 100);
  return Math.max(0, Math.min(10_000, Math.round(parsed)));
}

export async function assertAdaptOperationReference(userId: number, operationDbId: number | null | undefined, field = "operationDbId"): Promise<number | null> {
  if (operationDbId == null) return null;
  const parsed = optionalPositiveInteger(operationDbId, field);
  const [row] = await db.select({ userId: adaptOperations.userId }).from(adaptOperations).where(eq(adaptOperations.id, parsed!)).limit(1);
  if (row?.userId !== userId) fail(404, "operation_not_found", "Project ADAPT operation reference not found");
  return parsed;
}

export async function assertAdaptCapabilityReference(userId: number, capabilityDbId: number | null | undefined, field = "capabilityDbId"): Promise<number | null> {
  if (capabilityDbId == null) return null;
  const parsed = optionalPositiveInteger(capabilityDbId, field);
  const [row] = await db.select({ userId: adaptCapabilities.userId }).from(adaptCapabilities).where(eq(adaptCapabilities.id, parsed!)).limit(1);
  if (row?.userId !== userId) fail(404, "capability_not_found", "Project ADAPT capability reference not found");
  return parsed;
}

export async function assertAdaptFinancialPolicyReference(userId: number, policyDbId: number | null | undefined, field = "policyDbId"): Promise<number | null> {
  if (policyDbId == null) return null;
  const parsed = optionalPositiveInteger(policyDbId, field);
  const [row] = await db.select({ userId: adaptFinancialPolicies.userId }).from(adaptFinancialPolicies).where(eq(adaptFinancialPolicies.id, parsed!)).limit(1);
  if (row?.userId !== userId) fail(404, "financial_policy_not_found", "Project ADAPT financial policy reference not found");
  return parsed;
}

export async function assertAdaptPlatformProfileReference(userId: number, platformProfileDbId: number | null | undefined, field = "platformProfileDbId"): Promise<number | null> {
  if (platformProfileDbId == null) return null;
  const parsed = optionalPositiveInteger(platformProfileDbId, field);
  const [row] = await db.select({ userId: adaptPlatformProfiles.userId }).from(adaptPlatformProfiles).where(eq(adaptPlatformProfiles.id, parsed!)).limit(1);
  if (row?.userId !== userId) fail(404, "platform_profile_not_found", "Project ADAPT platform profile reference not found");
  return parsed;
}

export async function recordAdaptLearningEvent(input: {
  userId: number;
  businessId?: number | null;
  operationDbId?: number | null;
  capabilityDbId?: number | null;
  procedureDbId?: number | null;
  eventType: string;
  severity?: "info" | "warning" | "critical";
  summary: string;
  details?: Metadata;
}): Promise<void> {
  await db.insert(adaptLearningEvents).values({
    learningEventId: publicId("ale"),
    userId: input.userId,
    businessId: input.businessId ?? null,
    operationDbId: input.operationDbId ?? null,
    capabilityDbId: input.capabilityDbId ?? null,
    procedureDbId: input.procedureDbId ?? null,
    eventType: boundedText(input.eventType, "eventType", 80),
    severity: input.severity ?? "info",
    summary: boundedText(input.summary, "summary", 500),
    details: sanitizeMetadata(input.details ?? {}),
  });
}

export async function userIsFounderOrSuperAdmin(userId: number): Promise<boolean> {
  const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  return user?.role === "FOUNDER_ADMIN" || user?.role === "SUPER_ADMIN";
}
