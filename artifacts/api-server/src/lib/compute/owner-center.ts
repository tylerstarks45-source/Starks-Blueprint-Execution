// NEXUS Phase 16 owner command-center backend aggregation and controls.
// Owner visibility is operational metadata only: it never exposes private
// customer screens, workspace file contents or external account credentials.
import { desc, eq, inArray, sql } from "drizzle-orm";
import {
  adminActivityTable,
  auditTrailEntriesTable,
  computeProviderRateCardsTable,
  computeSessionsTable,
  db,
  platformSettingsTable,
  type ComputeProviderRateCard,
  type ComputeSession,
} from "@workspace/db";
import { computeCreditOwnerReport, upsertComputeSpendingLimit } from "./credits";
import { authorizeOmegaComputeBudget } from "./omega";
import { lifecycleComputeSession, type ComputeOrchestratorDeps } from "./orchestrator";
import { DEFAULT_COMPUTE_PROFILES } from "./profiles";
import {
  assertComputeMetadataContainsNoSecrets,
  assertComputeTextContainsNoSecrets,
  ComputeSecurityError,
  getComputeProviderMaintenanceMode,
  insertSecurityAudit,
  setComputeProviderMaintenanceMode,
  upsertComputeAccountRestriction,
} from "./security";

export const NEXUS_OWNER_CENTER_VERSION = "nexus-owner-compute-center/v1";
const COMPUTE_PROFILE_CONFIG_SETTING_PREFIX = "nexus_compute_profile_config:";

type Metadata = Record<string, unknown>;

const OPERATIONAL_COMPUTE_STATES = [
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



function fail(status: number, code: string, message: string): never {
  throw new ComputeSecurityError(message, status, code);
}

async function sqlRows<T extends Record<string, unknown>>(query: ReturnType<typeof sql>): Promise<T[]> {
  const result = await db.execute(query as never) as unknown as { rows?: T[] } | T[];
  return Array.isArray(result) ? result : result.rows ?? [];
}

function safeInteger(value: unknown, field: string): number {
  const parsed = typeof value === "bigint" ? Number(value) : Number(value ?? 0);
  if (!Number.isSafeInteger(parsed)) fail(500, "exact_integer_overflow", `${field} cannot be represented as a safe exact integer`);
  return parsed;
}

function redactSensitiveAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[redacted_depth]";
  if (Array.isArray(value)) return value.map((item) => redactSensitiveAuditValue(item, depth + 1));
  if (typeof value === "string") return redactSensitiveText(value);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Metadata).map(([key, item]) => [
    key,
    /(secret|password|token|api[_\-.]?key|private[_\-.]?key|credential)/i.test(key) ? "[redacted]" : redactSensitiveAuditValue(item, depth + 1),
  ]));
}

function redactSensitiveText(value: string | null): string | null {
  if (value == null) return value;
  return value
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "[redacted_private_key]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[redacted_secret]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted_access_key]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted_token]");
}

function activeState(row: Record<string, unknown>): boolean {
  return (OPERATIONAL_COMPUTE_STATES as readonly string[]).includes(String(row.state));
}

export async function ownerComputeOverview(): Promise<Metadata> {
  const [sessionRows, usageRows, purchaseRows, runtimeRows, omegaRows, performanceRows, optimizationRows, rateRows, spendingRows, restrictionRows] = await Promise.all([
    sqlRows<Record<string, unknown>>(sql`select state, count(*)::int as count, count(distinct user_id)::int as customers, count(distinct workspace_id)::int as workspaces from compute_sessions group by state`),
    sqlRows<Record<string, unknown>>(sql`select status, count(*)::int as count, coalesce(sum(amount_micros),0)::text as amount_micros from compute_usage_records group by status`),
    sqlRows<Record<string, unknown>>(sql`select status, count(*)::int as count, coalesce(sum(amount_micros),0)::text as amount_micros, coalesce(sum(issued_micros),0)::text as issued_micros from compute_credit_purchases group by status`),
    sqlRows<Record<string, unknown>>(sql`select status, count(*)::int as count from runtime_jobs where queued_at > now() - interval '24 hours' group by status`),
    sqlRows<Record<string, unknown>>(sql`select status, count(*)::int as count, coalesce(sum(maximum_cost_micros),0)::text as maximum_micros, coalesce(sum(estimated_cost_micros),0)::text as estimated_micros, coalesce(sum(actual_cost_micros),0)::text as actual_micros from omega_compute_allocations group by status`),
    sqlRows<Record<string, unknown>>(sql`select count(*)::int as samples, coalesce(avg(cpu_percent),0)::float8 as avg_cpu_percent, coalesce(avg(memory_percent),0)::float8 as avg_memory_percent, coalesce(sum(active_seconds),0)::text as active_seconds, coalesce(sum(idle_seconds),0)::text as idle_seconds from compute_performance_metrics where measured_at > now() - interval '24 hours'`),
    sqlRows<Record<string, unknown>>(sql`select count(*)::int as decisions, coalesce(sum(estimated_savings_micros),0)::text as estimated_savings_micros, coalesce(sum(estimated_cost_micros),0)::text as estimated_cost_micros from compute_optimization_decisions`),
    sqlRows<Record<string, unknown>>(sql`select status, count(*)::int as count from compute_provider_rate_cards group by status`),
    sqlRows<Record<string, unknown>>(sql`select scope_type, count(*)::int as count, coalesce(sum(limit_micros),0)::text as limit_micros from compute_spending_limits where active = true group by scope_type`),
    sqlRows<Record<string, unknown>>(sql`select status, count(*)::int as count from nexus_compute_account_restrictions group by status`),
  ]);
  const expiredLeaseRows = await sqlRows<Record<string, unknown>>(sql`select count(*)::int as count from runtime_jobs where status = 'active' and lease_expires_at < now()`);
  const activeIdentityRows = await db.select({ user_id: computeSessionsTable.userId, workspace_id: computeSessionsTable.workspaceId }).from(computeSessionsTable)
    .where(inArray(computeSessionsTable.state, [...OPERATIONAL_COMPUTE_STATES]));
  const creditReport = await computeCreditOwnerReport();
  const activeSessions = sessionRows.filter(activeState);
  const distinctActiveCustomers = new Set(activeIdentityRows.map((row) => safeInteger(row.user_id, "active customer id"))).size;
  const distinctActiveWorkspaces = new Set(activeIdentityRows.map((row) => row.workspace_id == null ? null : safeInteger(row.workspace_id, "active workspace id")).filter((row) => row !== null)).size;
  const usageByStatus = Object.fromEntries(usageRows.map((row) => [String(row.status), {
    count: safeInteger(row.count, "usage count"),
    amountMicros: safeInteger(row.amount_micros, "usage amount"),
  }]));
  const purchaseByStatus = Object.fromEntries(purchaseRows.map((row) => [String(row.status), {
    count: safeInteger(row.count, "purchase count"),
    amountMicros: safeInteger(row.amount_micros, "purchase amount"),
    issuedMicros: safeInteger(row.issued_micros, "purchase issued amount"),
  }]));
  const runtimeByStatus = Object.fromEntries(runtimeRows.map((row) => [String(row.status), safeInteger(row.count, "runtime job count")]));
  const omegaByStatus = Object.fromEntries(omegaRows.map((row) => [String(row.status), {
    count: safeInteger(row.count, "OMEGA allocation count"),
    maximumMicros: safeInteger(row.maximum_micros, "OMEGA maximum micros"),
    estimatedMicros: safeInteger(row.estimated_micros, "OMEGA estimated micros"),
    actualMicros: safeInteger(row.actual_micros, "OMEGA actual micros"),
  }]));
  const performance = performanceRows[0] ?? {};
  const optimization = optimizationRows[0] ?? {};
  const maintenance = await getComputeProviderMaintenanceMode();
  const abnormalities = {
    recoveryRequiredSessions: safeInteger(sessionRows.find((row) => row.state === "recovery_required")?.count ?? 0, "recovery session count"),
    failedJobs24h: safeInteger(runtimeByStatus.failed ?? 0, "failed job count"),
    expiredActiveLeases: safeInteger(expiredLeaseRows[0]?.count ?? 0, "expired lease count"),
    paymentVerificationDiscrepancies: safeInteger(purchaseByStatus.verification_discrepancy?.count ?? 0, "payment discrepancy count"),
    unreconciledReservations: creditReport.totals.unreconciledReservationCount ?? 0,
  };
  return {
    contractVersion: NEXUS_OWNER_CENTER_VERSION,
    generatedAt: new Date().toISOString(),
    activeComputers: {
      total: activeSessions.reduce((sum, row) => sum + safeInteger(row.count, "active computer count"), 0),
      byState: Object.fromEntries(sessionRows.map((row) => [String(row.state), safeInteger(row.count, "session count")])),
    },
    activeComputingCustomers: distinctActiveCustomers,
    activeBusinessWorkspaces: distinctActiveWorkspaces,
    credits: {
      availableMicros: creditReport.totals.availableMicros,
      reservedMicros: creditReport.totals.reservedMicros,
      consumedMicros: creditReport.totals.consumedMicros,
      lifetimePurchasedMicros: creditReport.totals.lifetimePurchasedMicros,
      paymentReconciliation: purchaseByStatus,
      providerBillingDiscrepancies: {
        verificationDiscrepancies: abnormalities.paymentVerificationDiscrepancies,
        unreconciledReservationCount: creditReport.totals.unreconciledReservationCount,
        unreconciledReservationExposureMicros: creditReport.totals.unreconciledReservationExposureMicros,
      },
      zeroMarkupSeparation: creditReport.separation,
    },
    usage: {
      byStatus: usageByStatus,
      actualFinancialEvidenceBoundary: "only reconciled/final provider-actual usage may be treated as actual provider cost; estimates are operational forecasts",
    },
    provider: {
      maintenanceMode: maintenance,
      rateCardsByStatus: Object.fromEntries(rateRows.map((row) => [String(row.status), safeInteger(row.count, "rate card count")])),
      globalSpendingLimits: spendingRows.filter((row) => row.scope_type === "global_provider").map((row) => ({ count: safeInteger(row.count, "provider limit count"), limitMicros: safeInteger(row.limit_micros, "provider limit micros") })),
      liveProviderAccountLimits: "externally unavailable until owner-authorized provider activation",
    },
    omegaCompute: {
      byStatus: omegaByStatus,
      customerBillableMicros: 0,
      fundingSource: "owner_engineering_budget",
    },
    operations: {
      runtimeJobs24h: runtimeByStatus,
      failedJobs: abnormalities.failedJobs24h,
      expiredActiveLeases: abnormalities.expiredActiveLeases,
      idleEnvironments: safeInteger(sessionRows.find((row) => row.state === "idle")?.count ?? 0, "idle environment count"),
      capacityUtilization: {
        samples24h: safeInteger(performance.samples ?? 0, "performance sample count"),
        avgCpuPercent: Number(performance.avg_cpu_percent ?? 0),
        avgMemoryPercent: Number(performance.avg_memory_percent ?? 0),
        activeSeconds: safeInteger(performance.active_seconds ?? 0, "active seconds"),
        idleSeconds: safeInteger(performance.idle_seconds ?? 0, "idle seconds"),
        measurementBoundary: "system-observed operational metrics only; not provider billing evidence",
      },
      computingEfficiency: {
        decisions: safeInteger(optimization.decisions ?? 0, "optimization decision count"),
        estimatedCostMicros: safeInteger(optimization.estimated_cost_micros ?? 0, "estimated compute cost"),
        estimatedSavingsMicros: safeInteger(optimization.estimated_savings_micros ?? 0, "estimated compute savings"),
        forecastNotActualSavings: true,
      },
    },
    restrictions: {
      byStatus: Object.fromEntries(restrictionRows.map((row) => [String(row.status), safeInteger(row.count, "restriction count")])),
    },
    abnormalities,
    health: abnormalities.recoveryRequiredSessions === 0 && abnormalities.expiredActiveLeases === 0 && abnormalities.paymentVerificationDiscrepancies === 0 ? "operational_metadata_normal" : "attention_required",
    privacyBoundary: {
      aggregateOperationalMetadataOnly: true,
      unrestrictedPrivateScreenInspectionAuthorized: false,
      workspaceFileContentsExposed: false,
      externalAccountCredentialsExposed: false,
    },
    externalBlockers: [
      "live provider account limits and provider-actual expenditure require owner-authorized provider activation",
      "commercial credit purchases remain inactive unless separately authorized",
      "live provider end-to-end viewport activation remains externally pending",
    ],
  };
}

export async function listOwnerComputeSessions(limit = 100): Promise<Array<Record<string, unknown>>> {
  const rows = await db.select().from(computeSessionsTable)
    .orderBy(desc(computeSessionsTable.createdAt))
    .limit(Math.max(1, Math.min(500, limit)));
  return rows.map((row) => ({
    sessionId: row.sessionId,
    userId: row.userId,
    businessId: row.businessId,
    workspaceId: row.workspaceId,
    missionId: row.missionId,
    runtimeJobId: row.runtimeJobId,
    profileKey: row.profileKey,
    state: row.state,
    controlOwner: row.controlOwner,
    viewportState: row.viewportState,
    sensitiveAuthProtected: row.sensitiveAuthProtected,
    providerId: row.providerId,
    providerState: row.providerState,
    resourceSpec: redactSensitiveAuditValue(row.resourceSpec),
    maximumAuthorizedCostMicros: row.maximumAuthorizedCostMicros,
    shutdownAllowanceMicros: row.shutdownAllowanceMicros,
    authorizationExpiresAt: row.authorizationExpiresAt,
    lastProviderObservedAt: row.lastProviderObservedAt,
    error: redactSensitiveText(row.error),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    terminatedAt: row.terminatedAt,
    providerComputerIdentifierIncluded: false,
    taskOrIdempotencyKeysIncluded: false,
    privateScreenOrFileContentsIncluded: false,
    externalAccountCredentialsIncluded: false,
  }));
}

async function loadSessionByPublicId(sessionId: string): Promise<ComputeSession> {
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.sessionId, sessionId)).limit(1);
  if (!session) fail(404, "not_found", "compute session not found");
  return session;
}

async function auditOwnerComputeAction(actorUserId: number, operation: string, session: ComputeSession, metadata: Metadata = {}): Promise<void> {
  await insertSecurityAudit({
    ownerUserId: session.userId,
    businessId: session.businessId,
    recordTable: "compute_sessions",
    recordId: session.id,
    action: "update",
    actorUserId,
    changes: { state: session.state },
    metadata: { ...metadata, operation },
  });
}

export async function ownerSuspendComputeSession(actorUserId: number, sessionId: string, deps: ComputeOrchestratorDeps = {}): Promise<ComputeSession> {
  const existing = await loadSessionByPublicId(sessionId);
  try {
    const updated = await lifecycleComputeSession(existing.userId, sessionId, "suspend", { ...deps, skipPermissionEnforcement: true });
    await auditOwnerComputeAction(actorUserId, "owner_suspend_compute_session", updated, { privacyBoundaryPreserved: true });
    return updated;
  } catch (error) {
    await auditOwnerComputeAction(actorUserId, "owner_suspend_compute_session_unverified", existing, {
      error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
    });
    throw error;
  }
}

export async function ownerEmergencyShutdownComputeSession(actorUserId: number, sessionId: string, reason: string, deps: ComputeOrchestratorDeps = {}): Promise<ComputeSession> {
  const existing = await loadSessionByPublicId(sessionId);
  try {
    const updated = await lifecycleComputeSession(existing.userId, sessionId, "terminate", { ...deps, skipPermissionEnforcement: true });
    await auditOwnerComputeAction(actorUserId, "owner_emergency_shutdown_compute_session", updated, { reason: reason.slice(0, 500), privacyBoundaryPreserved: true });
    return updated;
  } catch (error) {
    await auditOwnerComputeAction(actorUserId, "owner_emergency_shutdown_unverified", existing, {
      reason: reason.slice(0, 500),
      error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
    });
    throw error;
  }
}

export async function ownerConfigureGlobalComputeSpendingLimit(actorUserId: number, input: {
  scopeKey: string;
  limitMicros: number;
  window?: "monthly" | "total";
  active?: boolean;
}) {
  assertComputeTextContainsNoSecrets(input.scopeKey, "scopeKey");
  const limit = await upsertComputeSpendingLimit(actorUserId, {
    scopeType: "global_provider",
    scopeKey: input.scopeKey,
    window: input.window,
    limitMicros: input.limitMicros,
    active: input.active,
    ownerUserId: null,
  });
  return limit;
}

function structuredRateEvidenceValid(evidence: Metadata | undefined, actorUserId: number): boolean {
  if (!evidence) return false;
  const evidenceType = String(evidence.evidenceType ?? "");
  if (!["provider_api_response", "provider_pricing_document", "commercial_agreement"].includes(evidenceType)) return false;
  const reference = String(evidence.reference ?? "");
  if (reference.trim().length < 8 || reference.length > 500) return false;
  const capturedAt = new Date(String(evidence.capturedAt ?? ""));
  if (!Number.isFinite(capturedAt.getTime()) || capturedAt.getTime() > Date.now() + 5 * 60_000) return false;
  if (!/^[a-fA-F0-9]{64}$/.test(String(evidence.evidenceSha256 ?? ""))) return false;
  if (Number(evidence.ownerReviewedByUserId) !== actorUserId) return false;
  return true;
}

export async function ownerConfigureProviderRateCard(actorUserId: number, input: {
  providerId: string;
  profileKey: string;
  rateCardVersion: string;
  microsPerHour: number;
  resourceSpec?: Metadata;
  effectiveFrom: Date | string;
  effectiveTo?: Date | string | null;
  source?: string;
  verificationEvidence?: Metadata;
}): Promise<ComputeProviderRateCard> {
  assertComputeTextContainsNoSecrets(input.providerId, "providerId");
  assertComputeTextContainsNoSecrets(input.profileKey, "profileKey");
  assertComputeTextContainsNoSecrets(input.rateCardVersion, "rateCardVersion");
  assertComputeTextContainsNoSecrets(input.source, "source");
  const microsPerHour = Number(input.microsPerHour);
  if (!Number.isSafeInteger(microsPerHour) || microsPerHour <= 0) fail(400, "invalid_rate", "microsPerHour must be a positive exact integer");
  const providerId = String(input.providerId ?? "").trim().slice(0, 80);
  const profileKey = String(input.profileKey ?? "").trim().slice(0, 80);
  const rateCardVersion = String(input.rateCardVersion ?? "").trim().slice(0, 120);
  if (!providerId || !profileKey || !rateCardVersion) fail(400, "invalid_rate_card", "providerId, profileKey and rateCardVersion are required");
  assertComputeMetadataContainsNoSecrets(input.resourceSpec, "resourceSpec");
  assertComputeMetadataContainsNoSecrets(input.verificationEvidence, "verificationEvidence");
  const effectiveFrom = new Date(input.effectiveFrom);
  const effectiveTo = input.effectiveTo == null ? null : new Date(input.effectiveTo);
  if (!Number.isFinite(effectiveFrom.getTime()) || (effectiveTo && !Number.isFinite(effectiveTo.getTime()))) fail(400, "invalid_rate_effective_window", "rate-card effective dates are invalid");
  if (effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) fail(400, "invalid_rate_effective_window", "rate-card effectiveTo must be after effectiveFrom");
  const structuredEvidenceVerified = structuredRateEvidenceValid(input.verificationEvidence, actorUserId);
  const status = structuredEvidenceVerified ? "verified" : "unverified";
  const values = {
    providerId,
    profileKey,
    rateCardVersion,
    microsPerHour,
    resourceSpec: input.resourceSpec ?? {},
    status,
    effectiveFrom,
    effectiveTo,
    verifiedAt: structuredEvidenceVerified ? new Date() : null,
    source: String(input.source ?? "owner_command_center").slice(0, 300),
    metadata: {
      verificationEvidence: input.verificationEvidence ?? null,
      verificationBasis: structuredEvidenceVerified ? "structured_owner_reviewed_provider_evidence" : input.verificationEvidence ? "evidence_supplied_but_not_structurally_valid" : "no_evidence",
      ownerConfiguredByUserId: actorUserId,
      liveProviderCommercialActivationStillRequired: true,
    },
  };
  const [existing] = await db.select().from(computeProviderRateCardsTable)
    .where(sql`${computeProviderRateCardsTable.providerId} = ${providerId} and ${computeProviderRateCardsTable.profileKey} = ${profileKey} and ${computeProviderRateCardsTable.rateCardVersion} = ${rateCardVersion}`)
    .limit(1);
  let row: ComputeProviderRateCard | undefined;
  if (existing) {
    if (existing.status === "verified") {
      fail(409, "verified_rate_card_immutable", "verified provider rate-card versions are immutable; create a new rateCardVersion for corrections");
    }
    [row] = await db.update(computeProviderRateCardsTable).set(values).where(eq(computeProviderRateCardsTable.id, existing.id)).returning();
  } else {
    [row] = await db.insert(computeProviderRateCardsTable).values(values).returning();
  }
  if (!row) fail(500, "rate_card_write_failed", "provider rate card could not be written");
  await insertSecurityAudit({
    ownerUserId: actorUserId,
    recordTable: "compute_provider_rate_cards",
    recordId: row.id,
    action: existing ? "update" : "create",
    actorUserId,
    changes: { providerId, profileKey, rateCardVersion, microsPerHour, status },
    metadata: { verificationEvidenceSupplied: Boolean(input.verificationEvidence), structuredEvidenceVerified, liveActivationStillBlocked: true, operation: "owner_configure_provider_rate_card" },
  });
  return row;
}

export async function ownerConfigureComputeProfile(actorUserId: number, input: {
  profileKey: string;
  resourceOverrides?: Metadata;
  maxRuntimeSeconds?: number;
  notes?: string;
  enabled?: boolean;
}): Promise<Metadata> {
  const profile = DEFAULT_COMPUTE_PROFILES.find((row) => row.profileKey === input.profileKey);
  if (!profile) fail(404, "unknown_profile", "compute profile not found");
  if (input.enabled === true) fail(409, "profile_activation_blocked", "compute profiles cannot be enabled until provider support, verified effective rates, commercial authorization and owner activation approval all exist");
  assertComputeMetadataContainsNoSecrets(input.resourceOverrides, "resourceOverrides");
  assertComputeMetadataContainsNoSecrets(input.notes, "notes");
  const supported = profile.supportedResources;
  const overrides = input.resourceOverrides ?? {};
  for (const key of Object.keys(overrides)) {
    if (!["cpuCount", "memoryMb", "storageMb", "gpu"].includes(key)) fail(400, "invalid_profile_override", `unsupported compute profile override ${key}`);
  }
  for (const key of ["cpuCount", "memoryMb", "storageMb"] as const) {
    const value = overrides[key];
    if (value == null) continue;
    const limit = supported[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || (typeof limit === "number" && value > limit)) {
      fail(400, "invalid_profile_override", `${key} must be a positive integer no greater than the inactive template maximum`);
    }
  }
  if (overrides.gpu === true && supported.gpu !== true) fail(400, "invalid_profile_override", "gpu cannot be enabled on a profile template without verified GPU support");
  const maxRuntimeSeconds = input.maxRuntimeSeconds == null ? profile.maxRuntimeSeconds : Number(input.maxRuntimeSeconds);
  if (!Number.isSafeInteger(maxRuntimeSeconds) || maxRuntimeSeconds <= 0 || maxRuntimeSeconds > profile.maxRuntimeSeconds) {
    fail(400, "invalid_profile_runtime", "maxRuntimeSeconds must be a positive integer no greater than the inactive template maximum");
  }
  const config = {
    profileKey: profile.profileKey,
    enabled: false,
    resourceOverrides: overrides,
    maxRuntimeSeconds,
    notes: String(input.notes ?? "").slice(0, 1000),
    activationBlocked: true,
    activationRequirements: profile.providerVerificationRequired,
    updatedByUserId: actorUserId,
    updatedAt: new Date().toISOString(),
  };
  const key = `${COMPUTE_PROFILE_CONFIG_SETTING_PREFIX}${profile.profileKey}`;
  await db.insert(platformSettingsTable).values({ key, value: JSON.stringify(config), updatedAt: new Date() })
    .onConflictDoUpdate({ target: platformSettingsTable.key, set: { value: JSON.stringify(config), updatedAt: new Date() } });
  await insertSecurityAudit({
    ownerUserId: actorUserId,
    recordTable: "platform_settings",
    recordId: 0,
    action: "update",
    actorUserId,
    changes: { profileKey: profile.profileKey, enabled: false, maxRuntimeSeconds },
    metadata: { key, operation: "owner_configure_compute_profile" },
  });
  return config;
}


export async function ownerAuthorizeOmegaComputeBudget(actorUserId: number, input: {
  targetUserId?: number;
  budgetMicros: number | string;
  reason?: string;
}) {
  const targetUserId = input.targetUserId ?? actorUserId;
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) fail(400, "invalid_user", "targetUserId must be a positive integer");
  const result = await authorizeOmegaComputeBudget(targetUserId, { budgetMicros: input.budgetMicros, reason: input.reason });
  await insertSecurityAudit({
    ownerUserId: targetUserId,
    recordTable: "omega_workforce_policies",
    recordId: result.policy.id,
    action: "update",
    actorUserId,
    changes: { computeBudgetMicros: result.policy.computeBudgetMicros },
    metadata: { operation: "owner_authorize_omega_compute_budget", duplicate: result.duplicate, customerBilling: false, targetUserId },
  });
  return result;
}

export async function ownerComputeProfileCatalog(): Promise<Metadata> {
  const settingRows = await db.select().from(platformSettingsTable);
  const overrides = new Map(settingRows.filter((row) => row.key.startsWith(COMPUTE_PROFILE_CONFIG_SETTING_PREFIX)).map((row) => {
    try {
      const parsed = JSON.parse(row.value) as Metadata;
      return [String(row.key.slice(COMPUTE_PROFILE_CONFIG_SETTING_PREFIX.length)), parsed] as const;
    } catch {
      return [String(row.key.slice(COMPUTE_PROFILE_CONFIG_SETTING_PREFIX.length)), { malformedConfiguration: true, enabled: false }] as const;
    }
  }));
  return {
    profiles: DEFAULT_COMPUTE_PROFILES.map((profile) => ({ ...profile, ownerConfiguration: overrides.get(profile.profileKey) ?? null, enabled: false })),
    controlBoundary: "owner may review and bound inactive profile templates, but activation remains blocked until provider support, verified effective rates, commercial authorization and owner activation approval all exist",
    liveActivationAvailable: false,
  };
}

export function ownerActivateComputeProfile(profileKey: string): never {
  const profile = DEFAULT_COMPUTE_PROFILES.find((row) => row.profileKey === profileKey);
  if (!profile) fail(404, "unknown_profile", "compute profile not found");
  fail(409, "profile_activation_blocked", `profile ${profileKey} cannot be activated because ${profile.providerVerificationRequired.join(", ")} remain externally unverified`);
}

export async function ownerAuditReview(limit = 100): Promise<Metadata> {
  const bounded = Math.max(1, Math.min(500, limit));
  const [securityAudit, adminActivity] = await Promise.all([
    db.select().from(auditTrailEntriesTable)
      .where(sql`${auditTrailEntriesTable.sourceEngine} = 'nexus_compute_security' or ${auditTrailEntriesTable.recordTable} like 'compute_%' or ${auditTrailEntriesTable.recordTable} like 'nexus_compute_%'`)
      .orderBy(desc(auditTrailEntriesTable.occurredAt))
      .limit(bounded),
    db.select().from(adminActivityTable).orderBy(desc(adminActivityTable.createdAt)).limit(bounded),
  ]);
  return {
    securityAudit: securityAudit.map((row) => ({ ...row, changes: redactSensitiveAuditValue(row.changes), metadata: redactSensitiveAuditValue(row.metadata) })),
    adminActivity: adminActivity.map((row) => ({ ...row, details: redactSensitiveAuditValue(row.details) })),
    credentialValuesIncluded: false,
    privateScreenOrFileContentsIncluded: false,
  };
}

export {
  setComputeProviderMaintenanceMode,
  upsertComputeAccountRestriction,
};
