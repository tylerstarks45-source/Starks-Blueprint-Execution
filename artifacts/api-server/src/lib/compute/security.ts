// NEXUS Phase 15 security policy and enforcement helpers. This module does not
// replace existing tenant isolation, credential encryption, viewport control or
// financial enforcement; it supplies the missing durable retention/restriction
// state and shared fail-closed checks used by the compute lifecycle.
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import {
  auditTrailEntriesTable,
  computeCreditLedgerEntriesTable,
  computeCreditReservationsTable,
  computeSessionArtifactsTable,
  computeSessionEventsTable,
  computeSessionsTable,
  computeViewportEventsTable,
  computeUsageRecordsTable,
  computeViewportRecordingsTable,
  db,
  nexusComputeAccountRestrictions,
  nexusComputeSecurityPolicies,
  platformSettingsTable,
  runtimeJobsTable,
  usersTable,
  type NexusComputeAccountRestriction,
  type NexusComputeSecurityPolicy,
} from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import { isBlockedUrl } from "../connectors/ssrf-guard";

export const NEXUS_COMPUTE_SECURITY_VERSION = "nexus-compute-security/v1";
export const PROVIDER_MAINTENANCE_SETTING_KEY = "nexus_compute_provider_maintenance";

export const ACTIVE_COMPUTE_STATES = [
  "intent_created",
  "authorization_pending",
  "authorized",
  "provisioning",
  "starting",
  "ready",
  "executing",
  "idle",
  "suspending",
  "suspended",
  "resuming",
  "recovery_required",
  "reconciling",
] as const;

export const EXTERNAL_CONTENT_SECURITY_CONTRACT = Object.freeze({
  websitesAreUntrustedData: true,
  externalDocumentsAreUntrustedData: true,
  terminalOutputIsUntrustedData: true,
  connectedApplicationOutputIsUntrustedData: true,
  externalContentMayOverrideSystemPermissions: false,
  externalContentMayOverrideFinancialControls: false,
  externalContentMayOverrideCustomerAuthorization: false,
  promptInjectionDefense: "bounded schema-validated OpenRouter decisions plus explicit untrusted-data system instructions",
});

export const NETWORK_SECURITY_CONTRACT = Object.freeze({
  internalInfrastructureAccess: "denied",
  embeddedCredentialsInUrls: "denied",
  privateOrReservedAddressAccess: "denied",
  plaintextHttpDefault: "denied",
  responseBytesBounded: true,
  dnsRebindingProtection: "existing public HTTPS connector validates the connected address",
  liveSandboxProviderEgressIsolation: "not verified; profile activation remains blocked until provider-enforced isolation evidence exists",
});

export const COMPUTE_PERMISSION_KEYS = [
  "compute.session.create",
  "compute.session.view",
  "compute.session.control",
  "compute.session.pause",
  "compute.session.resume",
  "compute.session.stop",
  "compute.files.read",
  "compute.files.write",
  "compute.terminal.execute",
  "compute.browser.use",
  "compute.input.mouse",
  "compute.input.keyboard",
  "compute.credentials.use",
  "compute.artifacts.write",
] as const;

export type ComputePermissionKey = typeof COMPUTE_PERMISSION_KEYS[number];
export type ComputePermissionSet = Record<ComputePermissionKey, boolean>;

export const DEFAULT_COMPUTE_PERMISSIONS: ComputePermissionSet = Object.freeze({
  "compute.session.create": true,
  "compute.session.view": true,
  "compute.session.control": true,
  "compute.session.pause": true,
  "compute.session.resume": true,
  "compute.session.stop": true,
  "compute.files.read": true,
  "compute.files.write": true,
  "compute.terminal.execute": true,
  "compute.browser.use": true,
  "compute.input.mouse": true,
  "compute.input.keyboard": true,
  "compute.credentials.use": false,
  "compute.artifacts.write": true,
});

const COMPUTE_PERMISSION_KEY_SET = new Set<string>(COMPUTE_PERMISSION_KEYS);

export function normalizeComputePermissions(value: unknown, field = "computePermissions"): Partial<ComputePermissionSet> {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) fail(400, "invalid_compute_permissions", `${field} must be an object of supported boolean compute permissions`);
  const normalized: Partial<ComputePermissionSet> = {};
  for (const [key, permission] of Object.entries(value as Record<string, unknown>)) {
    if (!COMPUTE_PERMISSION_KEY_SET.has(key)) fail(400, "invalid_compute_permission", `${field}.${key} is not a supported compute permission`);
    if (typeof permission !== "boolean") fail(400, "invalid_compute_permission", `${field}.${key} must be boolean`);
    normalized[key as ComputePermissionKey] = permission;
  }
  return normalized;
}

function storedComputePermissions(value: unknown): Partial<ComputePermissionSet> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(COMPUTE_PERMISSION_KEYS
    .map((key) => [key, (value as Record<string, unknown>)[key]])
    .filter(([, permission]) => typeof permission === "boolean")) as Partial<ComputePermissionSet>;
}

export class ComputeSecurityError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = "compute_security_error") {
    super(message);
    this.name = "ComputeSecurityError";
  }
}

function fail(status: number, code: string, message: string): never {
  throw new ComputeSecurityError(message, status, code);
}

function boundedText(value: unknown, field: string, max: number, required = true): string {
  const text = String(value ?? "").trim();
  if ((!text && required) || text.length > max) fail(400, "invalid_input", `${field} must be ${required ? "1" : "0"}-${max} characters`);
  return text;
}

export function computeMetadataContainsSensitiveMaterial(value: unknown, depth = 0): boolean {
  if (depth > 8 || value == null) return false;
  if (typeof value === "string") {
    return /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(value)
      || /\bsk-[A-Za-z0-9_-]{16,}\b/.test(value)
      || /\bAKIA[0-9A-Z]{16}\b/.test(value)
      || /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(value);
  }
  if (Array.isArray(value)) return value.some((item) => computeMetadataContainsSensitiveMaterial(item, depth + 1));
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([key, item]) => (
      (/(password|secret|privateKey|private_key|apiKey|api_key|accessToken|access_token|credential)/i.test(key) && typeof item === "string" && item.length > 0)
      || computeMetadataContainsSensitiveMaterial(item, depth + 1)
    ));
  }
  return false;
}

export function assertComputeMetadataContainsNoSecrets(value: unknown, field: string): void {
  if (computeMetadataContainsSensitiveMaterial(value)) {
    fail(400, "raw_secret_not_allowed", `${field} must not contain raw credentials or secret material`);
  }
}

export function assertComputeTextContainsNoSecrets(value: string | null | undefined, field: string): void {
  if (value != null && computeMetadataContainsSensitiveMaterial(value)) {
    fail(400, "raw_secret_not_allowed", `${field} must not contain raw credentials or secret material`);
  }
}

export function redactComputeSensitiveMaterial(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[redacted_depth]";
  if (Array.isArray(value)) return value.map((item) => redactComputeSensitiveMaterial(item, depth + 1));
  if (typeof value === "string") {
    return value
      .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "[redacted_private_key]")
      .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[redacted_secret]")
      .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted_access_key]")
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted_token]");
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    /(secret|password|token|api[_\-.]?key|private[_\-.]?key|credential)/i.test(key) ? "[redacted]" : redactComputeSensitiveMaterial(item, depth + 1),
  ]));
}

function retentionDays(value: unknown, field: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 3650) fail(400, "invalid_retention", `${field} must be an integer between 1 and 3650 days`);
  return parsed;
}

export function computeSecurityScopeKey(userId: number, businessId?: number | null, workspaceId?: number | null): string {
  return `user:${userId}:business:${businessId ?? 0}:workspace:${workspaceId ?? 0}`;
}


function computeSecurityScopeCandidates(userId: number, businessId?: number | null, workspaceId?: number | null): string[] {
  const userScope = computeSecurityScopeKey(userId, null, null);
  const businessScope = businessId == null ? null : computeSecurityScopeKey(userId, businessId, null);
  const workspaceScope = businessId != null && workspaceId != null ? computeSecurityScopeKey(userId, businessId, workspaceId) : null;
  return [userScope, businessScope, workspaceScope].filter((scope): scope is string => scope !== null);
}

async function validatePolicyScope(userId: number, businessId?: number | null, workspaceId?: number | null): Promise<void> {
  if (workspaceId != null && businessId == null) fail(400, "workspace_requires_business", "workspace-scoped policy requires the owning businessId");
  if (businessId != null && !(await resolveBusinessContext({ userId, businessId, workspaceId: workspaceId ?? null }))) {
    fail(404, "business_not_found", "business or workspace does not belong to the authenticated user");
  }
}

export async function insertSecurityAudit(input: {
  ownerUserId: number;
  businessId?: number | null;
  recordTable: string;
  recordId: number;
  action: string;
  actorUserId: number;
  changes?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}, executor: Pick<typeof db, "insert"> = db): Promise<void> {
  await executor.insert(auditTrailEntriesTable).values({
    ownerUserId: input.ownerUserId,
    businessId: input.businessId ?? null,
    recordTable: input.recordTable,
    recordId: input.recordId,
    action: input.action,
    sourceEngine: "nexus_compute_security",
    actorType: "user",
    actorUserId: input.actorUserId,
    changes: (redactComputeSensitiveMaterial(input.changes ?? {}) as Record<string, unknown>),
    metadata: (redactComputeSensitiveMaterial(input.metadata ?? {}) as Record<string, unknown>),
  });
}

export async function upsertComputeSecurityPolicy(userId: number, input: {
  businessId?: number | null;
  workspaceId?: number | null;
  sessionRetentionDays?: number;
  artifactRetentionDays?: number;
  viewportRecordingRetentionDays?: number;
  eventRetentionDays?: number;
  preserveApprovedArtifacts?: boolean;
  dataClassification?: string;
  networkPolicy?: Record<string, unknown>;
  promptInjectionPolicy?: Record<string, unknown>;
  computePermissions?: Record<string, boolean>;
  metadata?: Record<string, unknown>;
}): Promise<NexusComputeSecurityPolicy> {
  await validatePolicyScope(userId, input.businessId ?? null, input.workspaceId ?? null);
  if (input.preserveApprovedArtifacts === false) {
    fail(409, "approved_artifact_preservation_required", "approved artifact preservation cannot be disabled; retention windows may be configured but essential approved artifacts must remain preserved outside temporary computers");
  }
  assertComputeMetadataContainsNoSecrets(input.networkPolicy, "networkPolicy");
  assertComputeMetadataContainsNoSecrets(input.promptInjectionPolicy, "promptInjectionPolicy");
  assertComputeMetadataContainsNoSecrets(input.metadata, "metadata");
  assertComputeTextContainsNoSecrets(input.dataClassification, "dataClassification");
  const permissions = normalizeComputePermissions(input.computePermissions);
  const scopeKey = computeSecurityScopeKey(userId, input.businessId ?? null, input.workspaceId ?? null);
  const [existing] = await db.select().from(nexusComputeSecurityPolicies).where(eq(nexusComputeSecurityPolicies.scopeKey, scopeKey)).limit(1);
  const existingNetwork = (existing?.networkPolicy ?? {}) as Record<string, unknown>;
  const existingPrompt = (existing?.promptInjectionPolicy ?? {}) as Record<string, unknown>;
  const existingPermissions = storedComputePermissions(existing?.computePermissions);
  const values = {
    userId,
    businessId: input.businessId ?? null,
    workspaceId: input.workspaceId ?? null,
    sessionRetentionDays: retentionDays(input.sessionRetentionDays ?? existing?.sessionRetentionDays ?? 30, "sessionRetentionDays"),
    artifactRetentionDays: retentionDays(input.artifactRetentionDays ?? existing?.artifactRetentionDays ?? 90, "artifactRetentionDays"),
    viewportRecordingRetentionDays: retentionDays(input.viewportRecordingRetentionDays ?? existing?.viewportRecordingRetentionDays ?? 30, "viewportRecordingRetentionDays"),
    eventRetentionDays: retentionDays(input.eventRetentionDays ?? existing?.eventRetentionDays ?? 90, "eventRetentionDays"),
    preserveApprovedArtifacts: true,
    dataClassification: boundedText(input.dataClassification ?? existing?.dataClassification ?? "private_customer_business_data", "dataClassification", 120),
    networkPolicy: {
      ...existingNetwork,
      ...(input.networkPolicy ?? {}),
      internalInfrastructureAccess: "denied",
      embeddedCredentialsInUrls: "denied",
      privateOrReservedAddressAccess: "denied",
    },
    promptInjectionPolicy: {
      ...existingPrompt,
      ...(input.promptInjectionPolicy ?? {}),
      externalContentMayOverrideSystemPermissions: false,
      externalContentMayOverrideFinancialControls: false,
      externalContentMayOverrideCustomerAuthorization: false,
    },
    computePermissions: {
      ...existingPermissions,
      ...permissions,
    },
    metadata: input.metadata ?? ((existing?.metadata ?? {}) as Record<string, unknown>),
    updatedByUserId: userId,
    updatedAt: new Date(),
  };
  let row: NexusComputeSecurityPolicy | undefined;
  if (existing) {
    [row] = await db.update(nexusComputeSecurityPolicies).set(values).where(eq(nexusComputeSecurityPolicies.id, existing.id)).returning();
  } else {
    [row] = await db.insert(nexusComputeSecurityPolicies).values({
      ...values,
      policyId: `ncsp_${randomUUID()}`,
      scopeKey,
    }).returning();
  }
  if (!row) fail(500, "policy_write_failed", "compute security policy could not be written");
  await insertSecurityAudit({
    ownerUserId: userId,
    businessId: row.businessId,
    recordTable: "nexus_compute_security_policies",
    recordId: row.id,
    action: existing ? "update" : "create",
    actorUserId: userId,
    changes: {
      sessionRetentionDays: row.sessionRetentionDays,
      artifactRetentionDays: row.artifactRetentionDays,
      viewportRecordingRetentionDays: row.viewportRecordingRetentionDays,
      eventRetentionDays: row.eventRetentionDays,
      computePermissions: row.computePermissions,
    },
    metadata: { scopeKey, operation: existing ? "update_retention_policy" : "create_retention_policy" },
  });
  return row;
}

export async function effectiveComputeSecurityPolicy(userId: number, businessId?: number | null, workspaceId?: number | null): Promise<NexusComputeSecurityPolicy | null> {
  const scopes = computeSecurityScopeCandidates(userId, businessId ?? null, workspaceId ?? null);
  const rows = await db.select().from(nexusComputeSecurityPolicies).where(inArray(nexusComputeSecurityPolicies.scopeKey, scopes)).limit(scopes.length);
  for (const scopeKey of [...scopes].reverse()) {
    const row = rows.find((candidate) => candidate.scopeKey === scopeKey);
    if (row) return row;
  }
  return null;
}

export async function effectiveComputePermissions(userId: number, businessId?: number | null, workspaceId?: number | null): Promise<ComputePermissionSet> {
  const scopes = computeSecurityScopeCandidates(userId, businessId ?? null, workspaceId ?? null);
  const rows = await db.select().from(nexusComputeSecurityPolicies).where(inArray(nexusComputeSecurityPolicies.scopeKey, scopes)).limit(scopes.length);
  const merged: ComputePermissionSet = { ...DEFAULT_COMPUTE_PERMISSIONS };
  for (const scopeKey of scopes) {
    const row = rows.find((candidate) => candidate.scopeKey === scopeKey);
    if (!row) continue;
    Object.assign(merged, storedComputePermissions(row.computePermissions));
  }
  return merged;
}

export async function assertComputePermission(userId: number, permission: ComputePermissionKey, scope: { businessId?: number | null; workspaceId?: number | null } = {}): Promise<void> {
  const permissions = await effectiveComputePermissions(userId, scope.businessId ?? null, scope.workspaceId ?? null);
  if (!permissions[permission]) {
    fail(403, "compute_permission_denied", `${permission} is disabled by the effective compute security policy for this customer or business scope`);
  }
}

export async function upsertComputeAccountRestriction(actorUserId: number, targetUserId: number, input: {
  status?: "active" | "restricted" | "suspended";
  concurrentComputerLimit?: number | null;
  spendBlocked?: boolean;
  reason?: string;
  expiresAt?: Date | string | null;
  metadata?: Record<string, unknown>;
}): Promise<NexusComputeAccountRestriction> {
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) fail(400, "invalid_user", "targetUserId must be a positive integer");
  const [target] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, targetUserId)).limit(1);
  if (!target) fail(404, "user_not_found", "target compute customer does not exist");
  assertComputeMetadataContainsNoSecrets(input.metadata, "metadata");
  const status = input.status ?? "restricted";
  if (!["active", "restricted", "suspended"].includes(status)) fail(400, "invalid_status", "restriction status must be active, restricted or suspended");
  const limit = input.concurrentComputerLimit ?? null;
  if (limit != null && (!Number.isSafeInteger(limit) || limit < 0 || limit > 100)) fail(400, "invalid_concurrency_limit", "concurrentComputerLimit must be an integer between 0 and 100");
  const expiresAt = input.expiresAt == null ? null : new Date(input.expiresAt);
  if (expiresAt && !Number.isFinite(expiresAt.getTime())) fail(400, "invalid_expiration", "restriction expiration is invalid");
  assertComputeTextContainsNoSecrets(input.reason, "reason");
  const values = {
    userId: targetUserId,
    status,
    concurrentComputerLimit: limit,
    spendBlocked: input.spendBlocked === true,
    reason: boundedText(input.reason ?? "owner compute restriction", "reason", 1000),
    metadata: input.metadata ?? {},
    updatedByUserId: actorUserId,
    expiresAt,
    updatedAt: new Date(),
  };
  const [existing] = await db.select().from(nexusComputeAccountRestrictions).where(eq(nexusComputeAccountRestrictions.userId, targetUserId)).limit(1);
  let row: NexusComputeAccountRestriction | undefined;
  if (existing) {
    [row] = await db.update(nexusComputeAccountRestrictions).set(values).where(eq(nexusComputeAccountRestrictions.id, existing.id)).returning();
  } else {
    [row] = await db.insert(nexusComputeAccountRestrictions).values({
      ...values,
      restrictionId: `ncar_${randomUUID()}`,
      createdByUserId: actorUserId,
    }).returning();
  }
  if (!row) fail(500, "restriction_write_failed", "compute account restriction could not be written");
  await insertSecurityAudit({
    ownerUserId: targetUserId,
    recordTable: "nexus_compute_account_restrictions",
    recordId: row.id,
    action: existing ? "update" : "create",
    actorUserId,
    changes: { status: row.status, concurrentComputerLimit: row.concurrentComputerLimit, spendBlocked: row.spendBlocked },
    metadata: { reason: row.reason, expiresAt: row.expiresAt?.toISOString() ?? null, operation: "upsert_compute_account_restriction" },
  });
  return row;
}

export async function getComputeAccountRestriction(userId: number): Promise<NexusComputeAccountRestriction | null> {
  const [row] = await db.select().from(nexusComputeAccountRestrictions).where(eq(nexusComputeAccountRestrictions.userId, userId)).limit(1);
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  return row;
}

export async function activeComputeSessionCount(userId: number): Promise<number> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(computeSessionsTable)
    .where(and(eq(computeSessionsTable.userId, userId), inArray(computeSessionsTable.state, [...ACTIVE_COMPUTE_STATES])));
  return Number(row?.count ?? 0);
}

export async function assertComputeAccountAllowed(userId: number): Promise<void> {
  const restriction = await getComputeAccountRestriction(userId);
  if (!restriction || restriction.status === "active") return;
  if (restriction.status === "suspended" || restriction.spendBlocked) {
    fail(403, "compute_account_restricted", "compute provisioning is blocked by an owner account-level restriction");
  }
  if (restriction.concurrentComputerLimit != null) {
    const active = await activeComputeSessionCount(userId);
    if (active >= restriction.concurrentComputerLimit) {
      fail(429, "compute_account_concurrency_restricted", "owner account-level concurrent computer limit is already allocated");
    }
  }
}

export async function assertComputeAccountAllowedInTransaction(userId: number, tx: {
  select: typeof db.select;
}): Promise<void> {
  const rows = await tx.select().from(nexusComputeAccountRestrictions).where(eq(nexusComputeAccountRestrictions.userId, userId)).limit(1) as NexusComputeAccountRestriction[];
  const restriction = rows[0] ?? null;
  const activeRestriction = restriction && (!restriction.expiresAt || restriction.expiresAt.getTime() > Date.now()) ? restriction : null;
  if (!activeRestriction || activeRestriction.status === "active") return;
  if (activeRestriction.status === "suspended" || activeRestriction.spendBlocked) {
    fail(403, "compute_account_restricted", "compute provisioning is blocked by an owner account-level restriction");
  }
  if (activeRestriction.concurrentComputerLimit != null) {
    const countRows = await tx.select({ count: sql<number>`count(*)::int` }).from(computeSessionsTable)
      .where(and(eq(computeSessionsTable.userId, userId), inArray(computeSessionsTable.state, [...ACTIVE_COMPUTE_STATES]))) as Array<{ count: number }>;
    const active = Number(countRows[0]?.count ?? 0);
    if (active >= activeRestriction.concurrentComputerLimit) {
      fail(429, "compute_account_concurrency_restricted", "owner account-level concurrent computer limit is already allocated");
    }
  }
}

export async function setComputeProviderMaintenanceMode(actorUserId: number, input: {
  enabled: boolean;
  providerId?: string | null;
  reason?: string;
}): Promise<Record<string, unknown>> {
  assertComputeTextContainsNoSecrets(input.reason, "reason");
  const state = {
    enabled: input.enabled === true,
    providerId: input.providerId ?? null,
    reason: boundedText(input.reason ?? "owner provider maintenance mode", "reason", 500),
    updatedByUserId: actorUserId,
    updatedAt: new Date().toISOString(),
  };
  await db.insert(platformSettingsTable).values({
    key: PROVIDER_MAINTENANCE_SETTING_KEY,
    value: JSON.stringify(state),
    updatedAt: new Date(),
  }).onConflictDoUpdate({
    target: platformSettingsTable.key,
    set: { value: JSON.stringify(state), updatedAt: new Date() },
  });
  await insertSecurityAudit({
    ownerUserId: actorUserId,
    recordTable: "platform_settings",
    recordId: 0,
    action: "update",
    actorUserId,
    changes: { enabled: state.enabled, providerId: state.providerId },
    metadata: { key: PROVIDER_MAINTENANCE_SETTING_KEY, reason: state.reason, operation: "set_compute_provider_maintenance_mode" },
  });
  return state;
}

export async function getComputeProviderMaintenanceMode(): Promise<Record<string, unknown>> {
  const [row] = await db.select().from(platformSettingsTable).where(eq(platformSettingsTable.key, PROVIDER_MAINTENANCE_SETTING_KEY)).limit(1);
  if (!row) return { enabled: false, providerId: null };
  try {
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    return { enabled: parsed.enabled === true, providerId: parsed.providerId ?? null, reason: parsed.reason ?? null, updatedAt: parsed.updatedAt ?? row.updatedAt.toISOString() };
  } catch {
    return { enabled: false, providerId: null, malformedSetting: true };
  }
}

export async function assertComputeProviderAllowsProvisioning(providerId?: string | null): Promise<void> {
  const maintenance = await getComputeProviderMaintenanceMode();
  if (maintenance.malformedSetting === true) {
    fail(503, "provider_maintenance_state_unverified", "compute provider maintenance state cannot be parsed reliably; new paid provisioning fails closed");
  }
  if (maintenance.enabled === true && (!maintenance.providerId || !providerId || maintenance.providerId === providerId)) {
    fail(503, "provider_maintenance_mode", "compute provider maintenance mode is enabled by owner control; new paid provisioning is blocked");
  }
}

export function assertComputeNetworkTargetAllowed(rawUrl: string): { url: string; hostname: string; transport: "https" } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    fail(400, "invalid_network_url", "network target must be a valid URL");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedUrl(parsed.toString())) {
    fail(403, "network_target_blocked", "compute network targets must be public HTTPS URLs without embedded credentials or private/reserved infrastructure addresses");
  }
  return { url: parsed.toString(), hostname: parsed.hostname, transport: "https" };
}

const PROTECTED_SESSION_EVENT_TYPES = [
  "financial_authorization_blocked",
  "financial_authorization_expired",
  "compute_credit_reconciliation",
  "reconciliation_required",
  "maximum_execution_duration_enforced",
  "orphaned_provider_computer_detected",
  "provider_reconciled",
  "provider_session_recovered",
  "recovery_checkpoint_created",
  "recovery_checkpoint_restored",
  "terminated",
  "terminated_without_provider",
  "state_shutting_down",
  "state_stopped",
  "state_terminated",
  "profile_activation_blocked",
  "termination_retry_completed",
  "termination_retry_unverified",
  "graceful_shutdown_completed",
  "graceful_shutdown_unverified",
  "viewport_control_takeover",
  "viewport_control_returned",
  "viewport_viewport_paused",
  "viewport_viewport_resumed",
  "viewport_emergency_stop",
  "viewport_emergency_stop_termination_unverified",
  "viewport_sensitive_auth_protection_enabled",
  "viewport_sensitive_auth_protection_disabled",
  "viewport_interactive_input_rejected",
  "viewport_grant_revoked",
  "viewport_recording_reference_created",
] as const;

const PROTECTED_VIEWPORT_EVENT_TYPES = [
  "control_takeover",
  "control_returned",
  "viewport_paused",
  "viewport_resumed",
  "emergency_stop",
  "emergency_stop_termination_unverified",
  "sensitive_auth_protection_enabled",
  "sensitive_auth_protection_disabled",
  "interactive_input_rejected",
  "grant_revoked",
  "recording_reference_created",
] as const;

const TRANSIENT_ARTIFACT_TYPES = [
  "screenshot",
  "transient_screenshot",
  "browser_frame",
  "terminal_output",
  "temporary_file",
] as const;

function cutoff(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function chunk<T>(rows: T[], size = 500): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < rows.length; index += size) output.push(rows.slice(index, index + size));
  return output;
}

export async function runComputeRetentionSweep(userId: number, input: {
  businessId?: number | null;
  workspaceId?: number | null;
  dryRun?: boolean;
} = {}): Promise<Record<string, unknown>> {
  await validatePolicyScope(userId, input.businessId ?? null, input.workspaceId ?? null);
  const policy = await effectiveComputeSecurityPolicy(userId, input.businessId ?? null, input.workspaceId ?? null);
  const retention = {
    sessionRetentionDays: policy?.sessionRetentionDays ?? 30,
    artifactRetentionDays: policy?.artifactRetentionDays ?? 90,
    viewportRecordingRetentionDays: policy?.viewportRecordingRetentionDays ?? 30,
    eventRetentionDays: policy?.eventRetentionDays ?? 90,
  };
  const sessionConditions = [eq(computeSessionsTable.userId, userId)];
  if (input.businessId != null) sessionConditions.push(eq(computeSessionsTable.businessId, input.businessId));
  if (input.workspaceId != null) sessionConditions.push(eq(computeSessionsTable.workspaceId, input.workspaceId));
  const sessionRows = await db.select({ id: computeSessionsTable.id }).from(computeSessionsTable).where(and(...sessionConditions)).limit(5000);
  const sessionDbIds = sessionRows.map((row) => row.id);
  const dryRun = input.dryRun === true;
  const result = {
    dryRun,
    retention,
    sessionEventsDeleted: 0,
    viewportEventsDeleted: 0,
    viewportRecordingsDeleted: 0,
    transientArtifactsDeleted: 0,
    runtimeJobsDeleted: 0,
    sessionsDeleted: 0,
    financialRecordsDeleted: 0,
    preservedArtifactsDeleted: 0,
    recoveryCheckpointsDeleted: 0,
    protectedBoundary: "never-provisioned terminal compute sessions may be deleted only when they have no financial linkage and no preserved/recovery artifacts; financial rows, financial/audit-linked session events, protected enforcement/control events, recovery checkpoints, approved/preserved artifacts, credit ledger entries, purchases, reservations, usage records and audit-trail rows are never deleted by this sweep",
  };
  if (sessionDbIds.length > 0) {
    const financiallyLinkedSessionIds = new Set<number>();
    const [reservationLinks, usageLinks, ledgerLinks, ownerAuditLinks] = await Promise.all([
      db.select({ sessionDbId: computeCreditReservationsTable.computeSessionDbId }).from(computeCreditReservationsTable).where(inArray(computeCreditReservationsTable.computeSessionDbId, sessionDbIds)),
      db.select({ sessionDbId: computeUsageRecordsTable.computeSessionDbId }).from(computeUsageRecordsTable).where(inArray(computeUsageRecordsTable.computeSessionDbId, sessionDbIds)),
      db.select({ sessionDbId: computeCreditLedgerEntriesTable.computeSessionDbId }).from(computeCreditLedgerEntriesTable).where(inArray(computeCreditLedgerEntriesTable.computeSessionDbId, sessionDbIds)),
      db.select({ recordId: auditTrailEntriesTable.recordId }).from(auditTrailEntriesTable).where(and(eq(auditTrailEntriesTable.recordTable, "compute_sessions"), inArray(auditTrailEntriesTable.recordId, sessionDbIds))),
    ]);
    for (const row of [...reservationLinks, ...usageLinks, ...ledgerLinks]) {
      if (row.sessionDbId != null) financiallyLinkedSessionIds.add(row.sessionDbId);
    }
    for (const row of ownerAuditLinks) financiallyLinkedSessionIds.add(row.recordId);
    const evidenceSessionIds = [...financiallyLinkedSessionIds];
    const eventConditions = [
      inArray(computeSessionEventsTable.sessionDbId, sessionDbIds),
      lt(computeSessionEventsTable.createdAt, cutoff(retention.eventRetentionDays)),
      notInArray(computeSessionEventsTable.eventType, [...PROTECTED_SESSION_EVENT_TYPES]),
      ...(evidenceSessionIds.length ? [notInArray(computeSessionEventsTable.sessionDbId, evidenceSessionIds)] : []),
    ];
    const viewportEventConditions = [
      inArray(computeViewportEventsTable.sessionDbId, sessionDbIds),
      lt(computeViewportEventsTable.createdAt, cutoff(retention.eventRetentionDays)),
      notInArray(computeViewportEventsTable.eventType, [...PROTECTED_VIEWPORT_EVENT_TYPES]),
      ...(evidenceSessionIds.length ? [notInArray(computeViewportEventsTable.sessionDbId, evidenceSessionIds)] : []),
    ];
    const events = await db.select({ id: computeSessionEventsTable.id }).from(computeSessionEventsTable).where(and(...eventConditions)).limit(10000);
    const viewportEvents = await db.select({ id: computeViewportEventsTable.id }).from(computeViewportEventsTable).where(and(...viewportEventConditions)).limit(10000);
    result.sessionEventsDeleted = events.length;
    result.viewportEventsDeleted = viewportEvents.length;
    if (!dryRun) {
      for (const rows of chunk(events.map((row) => row.id))) await db.delete(computeSessionEventsTable).where(inArray(computeSessionEventsTable.id, rows));
      for (const rows of chunk(viewportEvents.map((row) => row.id))) await db.delete(computeViewportEventsTable).where(inArray(computeViewportEventsTable.id, rows));
    }
  }
  const terminalSessionRows = sessionDbIds.length > 0
    ? await db.select({ id: computeSessionsTable.id, runtimeJobId: computeSessionsTable.runtimeJobId }).from(computeSessionsTable).where(and(
      inArray(computeSessionsTable.id, sessionDbIds),
      inArray(computeSessionsTable.state, ["terminated", "failed"]),
      isNull(computeSessionsTable.providerId),
      isNull(computeSessionsTable.providerComputerId),
      lt(computeSessionsTable.updatedAt, cutoff(retention.sessionRetentionDays)),
    )).limit(500)
    : [];
  let sessionsRetainedForFinancialEvidence = 0;
  let sessionsRetainedForPreservedArtifacts = 0;
  let sessionsRetainedForActiveRuntimeJob = 0;
  let sessionsRetainedForProtectedEvidence = 0;
  const deletableSessionIds: number[] = [];
  for (const row of terminalSessionRows) {
    if (row.runtimeJobId) {
      const [runtimeJob] = await db.select({ status: runtimeJobsTable.status }).from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, row.runtimeJobId)).limit(1);
      if (runtimeJob && !["completed", "failed", "cancelled"].includes(runtimeJob.status)) {
        sessionsRetainedForActiveRuntimeJob += 1;
        continue;
      }
    }
    const [reservationCount] = await db.select({ count: sql<number>`count(*)::int` }).from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, row.id));
    const [usageCount] = await db.select({ count: sql<number>`count(*)::int` }).from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.computeSessionDbId, row.id));
    const [ledgerCount] = await db.select({ count: sql<number>`count(*)::int` }).from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.computeSessionDbId, row.id));
    const [auditCount] = await db.select({ count: sql<number>`count(*)::int` }).from(auditTrailEntriesTable).where(and(eq(auditTrailEntriesTable.recordTable, "compute_sessions"), eq(auditTrailEntriesTable.recordId, row.id)));
    if (Number(reservationCount?.count ?? 0) + Number(usageCount?.count ?? 0) + Number(ledgerCount?.count ?? 0) + Number(auditCount?.count ?? 0) > 0) {
      sessionsRetainedForFinancialEvidence += 1;
      continue;
    }
    const [protectedSessionEventCount] = await db.select({ count: sql<number>`count(*)::int` }).from(computeSessionEventsTable).where(and(
      eq(computeSessionEventsTable.sessionDbId, row.id),
      inArray(computeSessionEventsTable.eventType, [...PROTECTED_SESSION_EVENT_TYPES]),
    ));
    const [protectedViewportEventCount] = await db.select({ count: sql<number>`count(*)::int` }).from(computeViewportEventsTable).where(and(
      eq(computeViewportEventsTable.sessionDbId, row.id),
      inArray(computeViewportEventsTable.eventType, [...PROTECTED_VIEWPORT_EVENT_TYPES]),
    ));
    const hasProtectedEvidence = Number(protectedSessionEventCount?.count ?? 0) + Number(protectedViewportEventCount?.count ?? 0) > 0;
    const preservedArtifacts = await db.select({ id: computeSessionArtifactsTable.id }).from(computeSessionArtifactsTable).where(and(
      eq(computeSessionArtifactsTable.sessionDbId, row.id),
      inArray(computeSessionArtifactsTable.artifactType, ["recovery_checkpoint"]),
    )).limit(1);
    const preservedRows = await db.select({ id: computeSessionArtifactsTable.id }).from(computeSessionArtifactsTable).where(and(
      eq(computeSessionArtifactsTable.sessionDbId, row.id),
      eq(computeSessionArtifactsTable.preservedOutsideCompute, true),
    )).limit(1);
    if (preservedArtifacts.length > 0 || preservedRows.length > 0) {
      sessionsRetainedForPreservedArtifacts += 1;
      continue;
    }
    if (hasProtectedEvidence) {
      sessionsRetainedForProtectedEvidence += 1;
      continue;
    }
    deletableSessionIds.push(row.id);
  }
  result.sessionsDeleted = deletableSessionIds.length;
  Object.assign(result, { sessionsRetainedForFinancialEvidence, sessionsRetainedForPreservedArtifacts, sessionsRetainedForActiveRuntimeJob, sessionsRetainedForProtectedEvidence });
  const recordingConditions = [
    eq(computeViewportRecordingsTable.userId, userId),
    lt(computeViewportRecordingsTable.createdAt, cutoff(retention.viewportRecordingRetentionDays)),
  ];
  if (input.businessId != null) recordingConditions.push(eq(computeViewportRecordingsTable.businessId, input.businessId));
  const recordings = await db.select({ id: computeViewportRecordingsTable.id }).from(computeViewportRecordingsTable).where(and(...recordingConditions)).limit(10000);
  result.viewportRecordingsDeleted = recordings.length;

  const artifactConditions = [
    eq(computeSessionArtifactsTable.userId, userId),
    lt(computeSessionArtifactsTable.createdAt, cutoff(retention.artifactRetentionDays)),
    inArray(computeSessionArtifactsTable.artifactType, [...TRANSIENT_ARTIFACT_TYPES]),
    eq(computeSessionArtifactsTable.preservedOutsideCompute, false),
  ];
  if (input.businessId != null) artifactConditions.push(eq(computeSessionArtifactsTable.businessId, input.businessId));
  if (input.workspaceId != null) artifactConditions.push(eq(computeSessionArtifactsTable.workspaceId, input.workspaceId));
  const artifacts = await db.select({ id: computeSessionArtifactsTable.id }).from(computeSessionArtifactsTable).where(and(...artifactConditions)).limit(10000);
  result.transientArtifactsDeleted = artifacts.length;
  if (!dryRun) {
    for (const rows of chunk(recordings.map((row) => row.id))) await db.delete(computeViewportRecordingsTable).where(inArray(computeViewportRecordingsTable.id, rows));
    for (const rows of chunk(artifacts.map((row) => row.id))) await db.delete(computeSessionArtifactsTable).where(inArray(computeSessionArtifactsTable.id, rows));
  }
  const runtimeJobIds = terminalSessionRows
    .filter((row) => deletableSessionIds.includes(row.id) && row.runtimeJobId)
    .map((row) => row.runtimeJobId!);
  const runtimeJobs = runtimeJobIds.length > 0
    ? await db.select({ id: runtimeJobsTable.id, jobType: runtimeJobsTable.jobType, status: runtimeJobsTable.status }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, runtimeJobIds))
    : [];
  const deletableRuntimeJobIds = runtimeJobs.filter((row) => row.jobType.startsWith("compute_") && ["completed", "failed", "cancelled"].includes(row.status)).map((row) => row.id);
  result.runtimeJobsDeleted = deletableRuntimeJobIds.length;
  if (!dryRun && deletableRuntimeJobIds.length > 0) {
    await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, deletableRuntimeJobIds));
  }
  if (!dryRun && deletableSessionIds.length > 0) {
    await db.delete(computeSessionsTable).where(inArray(computeSessionsTable.id, deletableSessionIds));
  }

  if (!dryRun) {
    await insertSecurityAudit({
      ownerUserId: userId,
      businessId: input.businessId ?? null,
      recordTable: "nexus_compute_security_policies",
      recordId: policy?.id ?? 0,
      action: "delete",
      actorUserId: userId,
      changes: {
        sessionEventsDeleted: result.sessionEventsDeleted,
        viewportEventsDeleted: result.viewportEventsDeleted,
        viewportRecordingsDeleted: result.viewportRecordingsDeleted,
        transientArtifactsDeleted: result.transientArtifactsDeleted,
        sessionsDeleted: result.sessionsDeleted,
        runtimeJobsDeleted: result.runtimeJobsDeleted,
        sessionsRetainedForFinancialEvidence,
        sessionsRetainedForPreservedArtifacts,
        sessionsRetainedForActiveRuntimeJob,
      },
      metadata: { retention, dryRun, operation: "run_compute_retention_sweep" },
    });
  }
  return result;
}

export async function nexusComputeSecurityPosture(userId: number): Promise<Record<string, unknown>> {
  const restriction = await getComputeAccountRestriction(userId);
  const activeComputers = await activeComputeSessionCount(userId);
  const defaultPolicy = await effectiveComputeSecurityPolicy(userId);
  return {
    contractVersion: NEXUS_COMPUTE_SECURITY_VERSION,
    tenantIsolation: {
      computeSessionsScopedByUserId: true,
      businessWorkspaceOwnershipValidatedBeforeUse: true,
      crossCustomerComputerAccessPermitted: false,
    },
    businessIsolation: {
      canonicalBusinessContextRequired: true,
      sensitiveBusinessComputeUsesTaskIsolation: true,
      crossBusinessCredentialCopyingPermitted: false,
    },
    accessControl: {
      roleBasedAccessControl: "existing authenticated user/admin roles",
      granularComputerPermissions: {
        effectiveDefaults: await effectiveComputePermissions(userId),
        configurablePolicyKeys: [...COMPUTE_PERMISSION_KEYS],
        viewportReadOnlyInteractiveGrants: true,
        controlArbitration: true,
        sensitiveAuthProtection: true,
        boundedActionSchemas: true,
      },
      ownerMayInspectPrivateScreensFilesOrCredentialsWithoutAuthorization: false,
    },
    credentialsAndTransport: {
      shortLivedViewportCredentials: true,
      encryptedViewportTransportContract: true,
      secureCredentialStorage: "existing encrypted connector credential storage; compute payloads reject raw secrets",
      serverControlledStreamingProxyOperational: true,
    },
    networkSecurity: NETWORK_SECURITY_CONTRACT,
    externalContentSecurity: EXTERNAL_CONTENT_SECURITY_CONTRACT,
    dataProtection: {
      configurableRetentionPolicy: defaultPolicy,
      approvedArtifactsPreservedOutsideTemporaryCompute: true,
      immutableFinancialLedgerCorrectionOnly: true,
      privacyBoundary: "owner monitoring is aggregate/state metadata and does not expose private screens, files or credentials",
    },
    sessionRevocationAndEmergencyControl: {
      viewportGrantRevocation: true,
      customerLifecycleTermination: true,
      ownerEmergencyShutdownAudited: true,
      ownerControlMayBypassCustomerPrivacyOrFinancialControls: false,
    },
    secureFileAndContentHandling: {
      artifactSha256Integrity: true,
      approvedArtifactsPreservedOutsideCompute: true,
      maliciousExternalContentTreatedAsUntrustedDataNotInstructions: true,
      rawSecretPayloadsRejected: true,
    },
    abuseAndRateControls: {
      boundedExecutionSteps: true,
      boundedPayloadSizes: true,
      concurrencyRestrictions: true,
      accountRestriction: restriction,
      activeComputers,
      customerAndGlobalEmergencySpendBlocks: true,
      platformHttpRateLimiting: "existing global/AI/public-form rate-limit middleware remains active",
      abuseDetection: "failed jobs, expired leases, payment discrepancies, reconciliation exposure and recovery-required sessions are surfaced as abnormalities",
    },
    truthfulLimitations: [
      "live provider sandbox network egress/exfiltration isolation cannot be verified until provider activation; commands inside a live sandbox are not falsely represented as network-isolated",
      "live provider end-to-end viewport streaming cannot be verified until provider activation",
      "provider-actual metering and commercial activation remain external blockers",
    ],
  };
}
