// Project NEXUS compute optimization and lifecycle scheduling.
//
// This module plans and records optimization decisions only. It does not make
// provider usage operational, does not treat forecasts as reconciled charges,
// and never bypasses the compute-credit authorization path before provisioning.
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  computeDependencyCacheEntriesTable,
  computeOptimizationDecisionsTable,
  computePerformanceMetricsTable,
  computeProviderRateCardsTable,
  computeSessionActionsTable,
  computeSessionsTable,
  computeUsageRecordsTable,
  computeWorkloadBatchesTable,
  computeWorkloadRequestsTable,
  businessesTable,
  businessWorkspaces,
  db,
  type ComputeDependencyCacheEntry,
  type ComputeOptimizationDecision,
  type ComputePerformanceMetric,
  type ComputeProviderRateCard,
  type ComputeSession,
  type ComputeWorkloadBatch,
  type ComputeWorkloadRequest,
} from "@workspace/db";
import type { DbExecutor } from "../credits";
import { COMPUTE_RESERVATION_SHUTDOWN_GRACE_SECONDS, reconcileComputeSessionCredits } from "./credits";
import type { ComputeProfileKey, ComputeProviderGateway, ComputeResourceSpec } from "./contracts";
import { DEFAULT_COMPUTE_PROFILES, getComputeProfile } from "./profiles";
import { createComputeSessionIntent, recordComputeEvent, transitionComputeSession } from "./sessions";
import { assertComputePermission } from "./security";

export const COMPUTE_OPTIMIZATION_VERSION = "nexus-compute-optimization/v1";
export const COMPUTE_WORKLOAD_TYPES = [
  "research",
  "browser_research",
  "business_operations",
  "file_processing",
  "software_testing",
  "software_engineering",
  "advanced_engineering",
  "performance_analysis",
  "terminal_task",
  "custom",
] as const;
export const COMPUTE_ISOLATION_CLASSES = ["business_isolated", "task_isolated", "workspace_isolated"] as const;
export const COMPUTE_MEASUREMENT_SOURCES = ["provider_actual", "system_observed", "workload_reported", "estimated"] as const;
export const COMPUTE_SENSITIVITY_CLASSES = ["standard", "sensitive", "credentialled", "regulated"] as const;

type Metadata = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type ProfileKey = ComputeProfileKey;

export class ComputeOptimizationError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ComputeOptimizationError";
    this.status = status;
    this.code = code;
  }
}

function fail(status: number, code: string, message: string): never {
  throw new ComputeOptimizationError(status, code, message);
}

function id(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function micros(value: unknown, field: string): number {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : typeof value === "number" ? value : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0) fail(400, "invalid_micros", `${field} must be a non-negative safe integer micro-dollar value`);
  return parsed;
}

function exactMicroSum(values: number[], field: string): number {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(total)) fail(409, "financial_arithmetic_unsafe", `${field} exceeds exact integer arithmetic bounds`);
  return total;
}

function exactRateCost(microsPerHour: number, seconds: number, field: string): number {
  const product = microsPerHour * seconds;
  if (!Number.isSafeInteger(product)) fail(409, "rate_calculation_unsafe", `${field} exceeds exact integer arithmetic bounds`);
  return Number((BigInt(product) + 3_599n) / 3_600n);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Metadata).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Metadata)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function containsSensitiveMaterial(value: unknown, depth = 0): boolean {
  if (depth > 8 || value == null) return false;
  if (typeof value === "string") {
    return /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(value)
      || /\bsk-[A-Za-z0-9_-]{16,}\b/.test(value)
      || /\bAKIA[0-9A-Z]{16}\b/.test(value)
      || /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(value);
  }
  if (Array.isArray(value)) return value.some((item) => containsSensitiveMaterial(item, depth + 1));
  if (typeof value === "object") {
    return Object.entries(value as Metadata).some(([key, item]) => (
      (/(password|secret|privateKey|private_key|apiKey|api_key|accessToken|access_token)/i.test(key) && typeof item === "string" && item.length > 0)
      || containsSensitiveMaterial(item, depth + 1)
    ));
  }
  return false;
}

function payloadHash(input: unknown): string {
  return createHash("sha256").update(stableJson(input)).digest("hex");
}

function metadata(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function positiveRuntime(value: unknown): number {
  const parsed = typeof value === "number" ? value : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 24 * 3600) fail(400, "invalid_runtime_estimate", "estimatedRuntimeSeconds must be a positive integer no greater than 24 hours");
  return parsed;
}

function sameNullable(left: unknown, right: unknown): boolean {
  return (left ?? null) === (right ?? null);
}

async function lockOptimizationUser(tx: Tx, userId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`compute-optimization-user:${userId}`}, 0))`);
}

const PROFILE_ORDER = DEFAULT_COMPUTE_PROFILES.map((entry) => entry.profileKey);

function profileRank(profileKey: string | null | undefined): number {
  const index = PROFILE_ORDER.indexOf(profileKey as ProfileKey);
  return index < 0 ? -1 : index;
}

function workloadFloor(workloadType: string): ProfileKey {
  if (["software_testing", "software_engineering"].includes(workloadType)) return "software_engineering";
  if (["advanced_engineering", "performance_analysis"].includes(workloadType)) return "advanced_development";
  if (["business_operations", "terminal_task"].includes(workloadType)) return "standard_business_operations";
  return "lightweight_research";
}

function specFits(supported: ComputeResourceSpec, required: ComputeResourceSpec): boolean {
  if (required.cpuCount !== undefined && (supported.cpuCount ?? 0) < required.cpuCount) return false;
  if (required.memoryMb !== undefined && (supported.memoryMb ?? 0) < required.memoryMb) return false;
  if (required.storageMb !== undefined && (supported.storageMb ?? 0) < required.storageMb) return false;
  if (required.gpu === true && supported.gpu !== true) return false;
  if (required.osFamily && required.osFamily !== "unknown" && supported.osFamily !== required.osFamily) return false;
  if (required.architecture && supported.architecture !== required.architecture) return false;
  for (const [key, value] of Object.entries(required.custom ?? {})) {
    if (supported.custom?.[key] !== value) return false;
  }
  return true;
}

function validateRequiredResources(spec: ComputeResourceSpec | undefined): void {
  if (!spec) return;
  for (const [field, value] of [["cpuCount", spec.cpuCount], ["memoryMb", spec.memoryMb], ["storageMb", spec.storageMb]] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) fail(400, "invalid_required_resources", `${field} must be a positive integer when specified`);
  }
  if (spec.osFamily !== undefined && !["linux", "windows", "unknown"].includes(spec.osFamily)) fail(400, "invalid_required_resources", "osFamily must be linux, windows or unknown");
  if (spec.architecture !== undefined && !spec.architecture.trim()) fail(400, "invalid_required_resources", "architecture cannot be empty");
}

function chooseProfile(input: {
  workloadType: string;
  requestedProfileKey?: string | null;
  minimumProfileKey?: string | null;
  requiredResources?: ComputeResourceSpec;
  measuredPerformanceNeed?: boolean;
}): { recommended: ProfileKey | null; baseline: ProfileKey | null; rationale: string[] } {
  const rationale: string[] = [];
  const floorKeys = [workloadFloor(input.workloadType), input.minimumProfileKey as ProfileKey | undefined]
    .filter((key): key is ProfileKey => Boolean(key && profileRank(key) >= 0));
  const floor = floorKeys.sort((a, b) => profileRank(b) - profileRank(a))[0] ?? "lightweight_research";
  const requested = input.requestedProfileKey && profileRank(input.requestedProfileKey) >= 0 ? input.requestedProfileKey as ProfileKey : null;
  let target = floor;
  if (requested && profileRank(requested) > profileRank(floor) && input.measuredPerformanceNeed === true) {
    target = requested;
    rationale.push("requested higher-performance profile retained because measured performance need was explicitly supplied");
  } else if (requested && profileRank(requested) > profileRank(floor)) {
    rationale.push(`requested ${requested} was rejected as unnecessary for ${input.workloadType}; minimum capable profile selected instead`);
  }
  const required = input.requiredResources ?? {};
  const startRank = profileRank(target);
  for (const entry of DEFAULT_COMPUTE_PROFILES.slice(startRank)) {
    if (specFits(entry.supportedResources, required)) {
      return { recommended: entry.profileKey, baseline: requested && requested !== entry.profileKey ? requested : entry.profileKey, rationale };
    }
  }
  return { recommended: null, baseline: requested, rationale: [...rationale, "no approved inactive profile template can satisfy the required resource specification"] };
}

async function verifiedRateTx(tx: Tx, providerId: string, profileKey: string, now: Date): Promise<ComputeProviderRateCard | null> {
  const rows = await tx.select().from(computeProviderRateCardsTable)
    .where(and(
      eq(computeProviderRateCardsTable.providerId, providerId),
      eq(computeProviderRateCardsTable.profileKey, profileKey),
      eq(computeProviderRateCardsTable.status, "verified"),
    ))
    .orderBy(desc(computeProviderRateCardsTable.effectiveFrom))
    .limit(8);
  return rows.find((row) => row.effectiveFrom <= now && (!row.effectiveTo || row.effectiveTo > now) && row.microsPerHour > 0) ?? null;
}

async function costForProfileTx(tx: Tx, providerId: string, profileKey: ProfileKey | null, runtimeSeconds: number, now: Date): Promise<{ costMicros: number | null; rateCard: ComputeProviderRateCard | null }> {
  if (!profileKey) return { costMicros: null, rateCard: null };
  const rateCard = await verifiedRateTx(tx, providerId, profileKey, now);
  if (!rateCard) return { costMicros: null, rateCard: null };
  const runtimeCost = exactRateCost(rateCard.microsPerHour, runtimeSeconds, "forecast runtime cost");
  const shutdownCost = exactRateCost(rateCard.microsPerHour, COMPUTE_RESERVATION_SHUTDOWN_GRACE_SECONDS, "forecast shutdown allowance");
  return { costMicros: exactMicroSum([runtimeCost, shutdownCost], "forecast compute cost"), rateCard };
}

async function leastCostCapableProfileTx(tx: Tx, input: {
  providerId: string;
  minimumProfileKey: ProfileKey;
  requiredResources?: ComputeResourceSpec;
  runtimeSeconds: number;
  now: Date;
}): Promise<{ profileKey: ProfileKey; rationale: string[]; rateCoverageIncomplete: boolean }> {
  const startRank = profileRank(input.minimumProfileKey);
  const required = input.requiredResources ?? {};
  const candidates = DEFAULT_COMPUTE_PROFILES.slice(startRank).filter((entry) => specFits(entry.supportedResources, required));
  const priced: Array<{ profileKey: ProfileKey; costMicros: number }> = [];
  for (const entry of candidates) {
    const cost = await costForProfileTx(tx, input.providerId, entry.profileKey, input.runtimeSeconds, input.now);
    if (cost.costMicros != null) priced.push({ profileKey: entry.profileKey, costMicros: cost.costMicros });
  }
  if (!priced.length) return { profileKey: input.minimumProfileKey, rationale: [], rateCoverageIncomplete: candidates.length > 0 };
  let cheapest = priced[0]!;
  for (const candidate of priced.slice(1)) {
    const currentRank = profileRank(candidate.profileKey);
    const cheapestRank = profileRank(cheapest.profileKey);
    if (candidate.costMicros < cheapest.costMicros || (candidate.costMicros === cheapest.costMicros && currentRank < cheapestRank)) cheapest = candidate;
  }
  const rationale = cheapest.profileKey === input.minimumProfileKey
    ? []
    : [`${cheapest.profileKey} selected because its verified rate card is less expensive than the minimum-resource ${input.minimumProfileKey} configuration for this runtime`];
  return { profileKey: cheapest.profileKey, rationale, rateCoverageIncomplete: priced.length < candidates.length };
}

function cacheScopeKey(input: {
  businessId?: number | null;
  workspaceId?: number | null;
  taskKey?: string | null;
  isolationClass: string;
}): string {
  return [
    `business:${input.businessId ?? "general"}`,
    `workspace:${input.workspaceId ?? "none"}`,
    `isolation:${input.isolationClass}`,
    `task:${input.isolationClass === "task_isolated" ? input.taskKey ?? "unscoped" : "shared"}`,
  ].join("|");
}

async function validateComputeScopeOwnership(tx: Tx, userId: number, input: { businessId?: number | null; workspaceId?: number | null }): Promise<void> {
  if (input.businessId != null) {
    const [business] = await tx.select({ id: businessesTable.id }).from(businessesTable)
      .where(and(eq(businessesTable.id, input.businessId), eq(businessesTable.ownerId, userId)))
      .limit(1);
    if (!business) fail(404, "business_not_found", "business does not belong to the authenticated user");
  }
  if (input.workspaceId != null) {
    const [workspace] = await tx.select({ id: businessWorkspaces.id, businessId: businessWorkspaces.businessId }).from(businessWorkspaces)
      .where(and(eq(businessWorkspaces.id, input.workspaceId), eq(businessWorkspaces.userId, userId)))
      .limit(1);
    if (!workspace) fail(404, "workspace_not_found", "workspace does not belong to the authenticated user");
    if (input.businessId != null && workspace.businessId !== input.businessId) {
      fail(409, "workspace_business_mismatch", "workspace is not bound to the requested business");
    }
  }
}

export interface QueueComputeWorkloadInput {
  businessId?: number | null;
  workspaceId?: number | null;
  lifecycleDbId?: number | null;
  lifecycleStage?: string | null;
  taskKey?: string | null;
  workloadType: string;
  objective: string;
  requiresBrowser?: boolean;
  requiresFilesystem?: boolean;
  requiresTerminal?: boolean;
  requiresDesktop?: boolean;
  isolationClass?: string;
  sensitivity?: string;
  reuseAuthorized?: boolean;
  batchEligible?: boolean;
  deferToBatch?: boolean;
  maxBatchSize?: number;
  requestedProfileKey?: string | null;
  minimumProfileKey?: string | null;
  requiredResources?: ComputeResourceSpec;
  measuredPerformanceNeed?: boolean;
  estimatedRuntimeSeconds: number;
  providerId?: string;
  dependencyCacheKey?: string | null;
  payload?: Metadata;
  metadata?: Metadata;
  idempotencyKey: string;
  now?: Date;
}

export async function queueComputeWorkload(userId: number, input: QueueComputeWorkloadInput): Promise<{
  request: ComputeWorkloadRequest;
  decision: ComputeOptimizationDecision;
  batch: ComputeWorkloadBatch | null;
  cacheHit: ComputeDependencyCacheEntry | null;
  deduplicated: boolean;
}> {
  if (!COMPUTE_WORKLOAD_TYPES.includes(input.workloadType as never)) fail(400, "invalid_workload_type", "workloadType is not supported by the compute optimization contract");
  if (!input.objective.trim()) fail(400, "objective_required", "a bounded objective is required before compute necessity can be evaluated");
  if (containsSensitiveMaterial(input.objective) || containsSensitiveMaterial(input.payload) || containsSensitiveMaterial(input.metadata)) fail(400, "raw_secret_not_allowed", "compute workload objective/payload/metadata must not contain raw credentials or secret material");
  const runtimeSeconds = positiveRuntime(input.estimatedRuntimeSeconds);
  validateRequiredResources(input.requiredResources);
  const isolationClass = input.isolationClass ?? "business_isolated";
  if (!COMPUTE_ISOLATION_CLASSES.includes(isolationClass as never)) fail(400, "invalid_isolation_class", "unsupported compute workload isolation class");
  const sensitivity = input.sensitivity ?? "standard";
  if (!COMPUTE_SENSITIVITY_CLASSES.includes(sensitivity as never)) fail(400, "invalid_sensitivity_class", "unsupported compute workload sensitivity class");
  const providerId = input.providerId ?? "e2b";
  const permissionScope = { businessId: input.businessId ?? null, workspaceId: input.workspaceId ?? null };
  if (input.requiresBrowser) await assertComputePermission(userId, "compute.browser.use", permissionScope);
  if (input.requiresFilesystem) await assertComputePermission(userId, "compute.files.read", permissionScope);
  if (input.requiresTerminal) await assertComputePermission(userId, "compute.terminal.execute", permissionScope);
  if (input.requiresDesktop) await assertComputePermission(userId, "compute.session.control", permissionScope);
  const now = input.now ?? new Date();
  const hash = payloadHash({
    workloadType: input.workloadType,
    objective: input.objective,
    executionSurfaces: [input.requiresBrowser, input.requiresFilesystem, input.requiresTerminal, input.requiresDesktop],
    isolationClass,
    sensitivity,
    requiredResources: input.requiredResources ?? {},
    payload: input.payload ?? {},
  });

  return db.transaction(async (tx) => {
    await lockOptimizationUser(tx, userId);
    if (input.workspaceId != null && input.businessId == null) fail(400, "workspace_requires_business", "compute workspace binding requires the owning business context");
    await validateComputeScopeOwnership(tx, userId, input);
    const [existingRequest] = await tx.select().from(computeWorkloadRequestsTable)
      .where(and(eq(computeWorkloadRequestsTable.userId, userId), eq(computeWorkloadRequestsTable.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (existingRequest) {
      if (existingRequest.payloadHash !== hash) fail(409, "idempotency_conflict", "compute workload idempotency key was already used with different workload parameters");
      const [existingDecision] = await tx.select().from(computeOptimizationDecisionsTable).where(eq(computeOptimizationDecisionsTable.id, existingRequest.decisionDbId ?? -1)).limit(1);
      const [existingBatch] = existingRequest.batchDbId
        ? await tx.select().from(computeWorkloadBatchesTable).where(eq(computeWorkloadBatchesTable.id, existingRequest.batchDbId)).limit(1)
        : [];
      return { request: existingRequest, decision: existingDecision!, batch: existingBatch ?? null, cacheHit: null, deduplicated: true };
    }

    const requiresExecutionSurface = Boolean(input.requiresBrowser || input.requiresFilesystem || input.requiresTerminal || input.requiresDesktop);
    const selection = chooseProfile({
      workloadType: input.workloadType,
      requestedProfileKey: input.requestedProfileKey,
      minimumProfileKey: input.minimumProfileKey,
      requiredResources: input.requiredResources,
      measuredPerformanceNeed: input.measuredPerformanceNeed,
    });
    const baselineCost = selection.baseline ? (await costForProfileTx(tx, providerId, selection.baseline, runtimeSeconds, now)).costMicros : null;
    let recommendedProfile = selection.recommended;
    let decision = "provision_dedicated";
    let rationale = selection.rationale;
    let reuseSession: ComputeSession | null = null;
    let batch: ComputeWorkloadBatch | null = null;
    let estimatedCost: number | null = null;
    let rateCard: ComputeProviderRateCard | null = null;
    let rateCoverageIncomplete = false;
    let status = "planned";
    let batchingKey: string | null = null;

    if (!requiresExecutionSurface) {
      decision = "no_compute_required";
      recommendedProfile = null;
      estimatedCost = 0;
      status = "completed_no_compute";
      rationale = [...rationale, "the workload has no browser, filesystem, terminal or desktop execution surface, so existing non-computer platform execution should be used"];
    } else if (!recommendedProfile) {
      decision = "unsupported_requirements";
      status = "blocked";
      rationale = [...rationale, "no approved compute profile can satisfy the stated requirements; provisioning is blocked rather than oversized or fabricated"];
    } else {
      const costOptimized = await leastCostCapableProfileTx(tx, {
        providerId,
        minimumProfileKey: recommendedProfile,
        requiredResources: input.requiredResources,
        runtimeSeconds,
        now,
      });
      recommendedProfile = costOptimized.profileKey;
      rateCoverageIncomplete = costOptimized.rateCoverageIncomplete;
      rationale = [...rationale, ...costOptimized.rationale];
      if (costOptimized.rateCoverageIncomplete) {
        rationale = [...rationale, "one or more capable higher-profile alternatives lacks a verified effective rate card, so least-cost comparison is limited to verified prices"];
      }
      const cost = await costForProfileTx(tx, providerId, recommendedProfile, runtimeSeconds, now);
      estimatedCost = cost.costMicros;
      rateCard = cost.rateCard;
      if (!rateCard) status = "planned_estimate_unverified";

      if (input.reuseAuthorized === true) {
        const candidates = await tx.select().from(computeSessionsTable)
          .where(and(eq(computeSessionsTable.userId, userId), inArray(computeSessionsTable.state, ["ready", "idle"])))
          .orderBy(desc(computeSessionsTable.updatedAt))
          .limit(20);
        reuseSession = candidates.find((session) => session.profileKey === recommendedProfile
          && sameNullable(session.businessId, input.businessId ?? null)
          && sameNullable(session.workspaceId, input.workspaceId ?? null)
          && (isolationClass !== "task_isolated" || sameNullable(session.taskKey, input.taskKey ?? null))
          && (sensitivity === "standard" || sameNullable(session.taskKey, input.taskKey ?? null))) ?? null;
      }

      if (reuseSession) {
        decision = "reuse_authorized_session";
        estimatedCost = 0;
        rationale = [...rationale, "an explicitly authorized compatible active session can absorb the workload without creating a duplicate computer; marginal cost remains subject to provider-actual reconciliation"];
      } else if (input.batchEligible === true && sensitivity === "standard") {
        const resourceAffinity = createHash("sha256").update(stableJson(input.requiredResources ?? {})).digest("hex").slice(0, 16);
        batchingKey = input.taskKey && isolationClass === "task_isolated"
          ? `task:${input.taskKey}:${input.workloadType}:${resourceAffinity}`
          : `scope:${input.businessId ?? "general"}:${input.workspaceId ?? "none"}:${input.workloadType}:${resourceAffinity}`;
        const candidates = await tx.select().from(computeWorkloadBatchesTable)
          .where(and(
            eq(computeWorkloadBatchesTable.userId, userId),
            eq(computeWorkloadBatchesTable.profileKey, recommendedProfile),
            eq(computeWorkloadBatchesTable.isolationClass, isolationClass),
            eq(computeWorkloadBatchesTable.batchingKey, batchingKey),
            eq(computeWorkloadBatchesTable.state, "open"),
          ))
          .orderBy(asc(computeWorkloadBatchesTable.createdAt))
          .limit(10);
        batch = candidates.find((row) => row.taskCount < row.maxTasks
          && sameNullable(row.businessId, input.businessId ?? null)
          && sameNullable(row.workspaceId, input.workspaceId ?? null)) ?? null;
        if (batch) {
          const [updated] = await tx.update(computeWorkloadBatchesTable).set({
            taskCount: batch.taskCount + 1,
            estimatedCostMicros: Math.max(batch.estimatedCostMicros, estimatedCost ?? 0),
            updatedAt: now,
          }).where(eq(computeWorkloadBatchesTable.id, batch.id)).returning();
          batch = updated ?? { ...batch, taskCount: batch.taskCount + 1 };
          decision = "batch_existing";
          estimatedCost = 0;
          rationale = [...rationale, "workload joined an open same-scope batch; incremental forecast is zero because parallel batch capacity was already reserved in the estimate"];
        } else if (input.deferToBatch !== false) {
          const maxTasks = Math.max(1, Math.min(8, input.maxBatchSize ?? 4));
          const [created] = await tx.insert(computeWorkloadBatchesTable).values({
            batchId: id("cwb"),
            userId,
            businessId: input.businessId ?? null,
            workspaceId: input.workspaceId ?? null,
            profileKey: recommendedProfile,
            isolationClass,
            batchingKey,
            state: "open",
            maxTasks,
            taskCount: 1,
            estimatedCostMicros: estimatedCost ?? 0,
            idempotencyKey: `batch:${input.idempotencyKey}`,
            metadata: {
              costEstimateIsForecastNotActual: true,
              parallelExecutionManaged: true,
              rateCardMicrosPerHour: rateCard?.microsPerHour ?? null,
              rateCardVersion: rateCard?.rateCardVersion ?? null,
              providerId,
            },
          }).returning();
          batch = created ?? null;
          decision = "batch_new";
          rationale = [...rationale, "workload opened a same-scope batch so compatible tasks can share one authorized computer instead of one computer per task"];
        }
      }
    }

    let cacheHit: ComputeDependencyCacheEntry | null = null;
    if (input.dependencyCacheKey && recommendedProfile) {
      const scopeKey = cacheScopeKey({ businessId: input.businessId ?? null, workspaceId: input.workspaceId ?? null, taskKey: input.taskKey ?? null, isolationClass });
      const [cache] = await tx.select().from(computeDependencyCacheEntriesTable)
        .where(and(
          eq(computeDependencyCacheEntriesTable.userId, userId),
          eq(computeDependencyCacheEntriesTable.cacheKey, input.dependencyCacheKey),
          eq(computeDependencyCacheEntriesTable.scopeKey, scopeKey),
          eq(computeDependencyCacheEntriesTable.profileKey, recommendedProfile),
          eq(computeDependencyCacheEntriesTable.status, "active"),
        ))
        .limit(1);
      if (cache && (!cache.expiresAt || cache.expiresAt > now)) {
        cacheHit = cache;
        await tx.update(computeDependencyCacheEntriesTable).set({ lastUsedAt: now, updatedAt: now }).where(eq(computeDependencyCacheEntriesTable.id, cache.id));
      }
    }

    const baseline = baselineCost ?? null;
    const optimized = estimatedCost ?? null;
    const estimatedSavings = baseline !== null && optimized !== null ? Math.max(0, baseline - optimized) : null;
    const [decisionRow] = await tx.insert(computeOptimizationDecisionsTable).values({
      decisionId: id("cod"),
      userId,
      businessId: input.businessId ?? null,
      workspaceId: input.workspaceId ?? null,
      lifecycleDbId: input.lifecycleDbId ?? null,
      lifecycleStage: input.lifecycleStage ?? null,
      taskKey: input.taskKey ?? null,
      batchingKey,
      workloadType: input.workloadType,
      objective: input.objective.trim(),
      decision,
      requestedProfileKey: input.requestedProfileKey ?? null,
      recommendedProfileKey: recommendedProfile,
      baselineProfileKey: selection.baseline,
      reuseSessionDbId: reuseSession?.id ?? null,
      batchDbId: batch?.id ?? null,
      estimatedRuntimeSeconds: runtimeSeconds,
      estimatedCostMicros: optimized,
      baselineCostMicros: baseline,
      estimatedSavingsMicros: estimatedSavings,
      costEstimateSource: rateCard ? "verified_rate_card" : decision === "no_compute_required" ? "not_applicable" : "unverified",
      rateCardVersion: rateCard?.rateCardVersion ?? null,
      resourceSpec: recommendedProfile ? getComputeProfile(recommendedProfile)?.supportedResources ?? {} : {},
      requirements: {
        requiresBrowser: Boolean(input.requiresBrowser),
        requiresFilesystem: Boolean(input.requiresFilesystem),
        requiresTerminal: Boolean(input.requiresTerminal),
        requiresDesktop: Boolean(input.requiresDesktop),
        requiredResources: input.requiredResources ?? {},
        isolationClass,
        sensitivity,
      },
      rationale: rationale.join("; "),
      status,
      idempotencyKey: `decision:${input.idempotencyKey}`,
      metadata: {
        ...(input.metadata ?? {}),
        costEstimateIsForecastNotActualCharge: true,
        actualChargesRequireProviderActualReconciliation: true,
        leastExpensiveCapableConfigurationSelected: Boolean(recommendedProfile) && !rateCoverageIncomplete,
        highPerformanceAvoidedWithoutMeasuredNeed: selection.baseline !== recommendedProfile,
        verifiedRateCoverageIncomplete: rateCoverageIncomplete,
        dependencyCacheHit: Boolean(cacheHit),
        dependencyCacheArtifactReference: cacheHit?.artifactReference ?? null,
      },
    }).returning();
    if (!decisionRow) fail(500, "decision_insert_failed", "compute optimization decision could not be recorded");

    const [request] = await tx.insert(computeWorkloadRequestsTable).values({
      workloadId: id("cwr"),
      userId,
      businessId: input.businessId ?? null,
      workspaceId: input.workspaceId ?? null,
      lifecycleDbId: input.lifecycleDbId ?? null,
      lifecycleStage: input.lifecycleStage ?? null,
      decisionDbId: decisionRow.id,
      batchDbId: batch?.id ?? null,
      computeSessionDbId: reuseSession?.id ?? null,
      taskKey: input.taskKey ?? null,
      workloadType: input.workloadType,
      objective: input.objective.trim(),
      requiresBrowser: Boolean(input.requiresBrowser),
      requiresFilesystem: Boolean(input.requiresFilesystem),
      requiresTerminal: Boolean(input.requiresTerminal),
      requiresDesktop: Boolean(input.requiresDesktop),
      isolationClass,
      sensitivity,
      reuseAuthorized: input.reuseAuthorized === true,
      batchEligible: input.batchEligible === true,
      requestedProfileKey: input.requestedProfileKey ?? null,
      assignedProfileKey: recommendedProfile,
      estimatedRuntimeSeconds: runtimeSeconds,
      estimatedCostMicros: optimized,
      status,
      payloadHash: hash,
      idempotencyKey: input.idempotencyKey,
      metadata: {
        ...(input.metadata ?? {}),
        payload: input.payload ?? {},
        dependencyCacheKey: input.dependencyCacheKey ?? null,
        optimizationContract: COMPUTE_OPTIMIZATION_VERSION,
      },
    }).returning();
    if (!request) fail(500, "workload_insert_failed", "compute workload request could not be recorded");
    return { request, decision: decisionRow, batch, cacheHit, deduplicated: false };
  });
}

export async function scheduleComputeWorkloadBatch(userId: number, batchRef: string, input: {
  parallelLimit?: number;
  authorizationExpiresAt?: string;
  idempotencyKey?: string;
  now?: Date;
} = {}): Promise<{ status: string; batch?: ComputeWorkloadBatch; session?: ComputeSession; reason?: string }> {
  const now = input.now ?? new Date();
  const parallelLimit = Math.max(1, Math.min(10, input.parallelLimit ?? 2));
  const [batch] = await db.select().from(computeWorkloadBatchesTable)
    .where(and(eq(computeWorkloadBatchesTable.userId, userId), eq(computeWorkloadBatchesTable.batchId, batchRef)))
    .limit(1);
  if (!batch) fail(404, "batch_not_found", "compute workload batch not found");
  if (batch.computeSessionDbId) {
    const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, batch.computeSessionDbId)).limit(1);
    return { status: "deduplicated", batch, session };
  }
  if (!["open", "deferred"].includes(batch.state)) return { status: "not_schedulable", batch, reason: `batch is ${batch.state}` };
  const activeSessions = await db.select({ id: computeSessionsTable.id }).from(computeSessionsTable)
    .where(and(eq(computeSessionsTable.userId, userId), inArray(computeSessionsTable.state, ["intent_created", "authorization_pending", "authorized", "provisioning", "starting", "ready", "executing", "idle", "resuming"])))
    .limit(parallelLimit + 1);
  if (activeSessions.length >= parallelLimit) {
    await db.update(computeWorkloadBatchesTable).set({ state: "deferred", updatedAt: now }).where(eq(computeWorkloadBatchesTable.id, batch.id));
    return { status: "deferred_parallel_limit", batch, reason: "customer parallel compute execution limit is already allocated" };
  }
  const batchMetadata = metadata(batch.metadata);
  const rateMicrosPerHour = typeof batchMetadata.rateCardMicrosPerHour === "number" ? batchMetadata.rateCardMicrosPerHour : 0;
  const profile = getComputeProfile(batch.profileKey as ProfileKey);
  if (!profile || !rateMicrosPerHour) return { status: "cost_estimate_unverified", batch, reason: "batch cannot be scheduled for paid provisioning until a verified rate-card forecast exists" };
  const maximumRuntimeCost = exactRateCost(rateMicrosPerHour, profile.maxRuntimeSeconds, "batch maximum runtime authorization");
  const shutdownAllowance = exactRateCost(rateMicrosPerHour, COMPUTE_RESERVATION_SHUTDOWN_GRACE_SECONDS, "batch shutdown authorization");
  const maximumAuthorized = exactMicroSum([maximumRuntimeCost, shutdownAllowance], "batch maximum authorization");
  const expires = input.authorizationExpiresAt ?? new Date(now.getTime() + (profile.maxRuntimeSeconds + COMPUTE_RESERVATION_SHUTDOWN_GRACE_SECONDS) * 1000).toISOString();
  const created = await createComputeSessionIntent(userId, {
    businessId: batch.businessId,
    workspaceId: batch.workspaceId,
    taskKey: `compute-batch:${batch.batchId}`,
    profileKey: batch.profileKey as ProfileKey,
    idempotencyKey: `schedule-batch:${batch.batchId}`,
    maximumAuthorizedCostMicros: String(maximumAuthorized),
    shutdownAllowanceMicros: String(shutdownAllowance),
    authorizationExpiresAt: expires,
  });
  if (!["intent_created", "authorization_pending", "authorized", "provisioning", "starting", "ready", "idle"].includes(created.session.state)) {
    return { status: "not_schedulable", batch, session: created.session, reason: `deduplicated batch session is ${created.session.state}` };
  }
  await db.update(computeWorkloadBatchesTable).set({
    state: "scheduled",
    computeSessionDbId: created.session.id,
    updatedAt: now,
  }).where(eq(computeWorkloadBatchesTable.id, batch.id));
  await db.update(computeWorkloadRequestsTable).set({
    computeSessionDbId: created.session.id,
    status: "assigned",
    updatedAt: now,
  }).where(eq(computeWorkloadRequestsTable.batchDbId, batch.id));
  await recordComputeEvent(created.session.id, "optimized_batch_assigned", "Compute workload batch assigned to a single governed session intent; provisioning still requires compute credit authorization", {
    batchId: batch.batchId,
    taskCount: batch.taskCount,
    estimatedCostMicros: batch.estimatedCostMicros,
    costEstimateIsForecastNotActual: true,
  }, "system");
  const [updatedBatch] = await db.select().from(computeWorkloadBatchesTable).where(eq(computeWorkloadBatchesTable.id, batch.id)).limit(1);
  return { status: "scheduled", batch: updatedBatch ?? batch, session: created.session };
}

export async function registerComputeDependencyCache(userId: number, input: {
  businessId?: number | null;
  workspaceId?: number | null;
  taskKey?: string | null;
  isolationClass?: string;
  profileKey: ProfileKey;
  cacheKey: string;
  artifactReference: string;
  sha256?: string | null;
  sizeBytes?: number | null;
  expiresAt?: Date | null;
  metadata?: Metadata;
}): Promise<ComputeDependencyCacheEntry> {
  const isolationClass = input.isolationClass ?? "business_isolated";
  if (!getComputeProfile(input.profileKey)) fail(400, "unknown_profile", "compute dependency-cache profile is not an approved inactive compute template");
  if (!COMPUTE_ISOLATION_CLASSES.includes(isolationClass as never)) fail(400, "invalid_isolation_class", "unsupported compute dependency-cache isolation class");
  if (!input.cacheKey.trim() || !input.artifactReference.trim()) fail(400, "invalid_cache_entry", "cacheKey and artifactReference are required");
  if (containsSensitiveMaterial(input.metadata) || containsSensitiveMaterial(input.artifactReference)) fail(400, "raw_secret_not_allowed", "compute dependency-cache entries must not contain raw credentials or secret material");
  try {
    const artifactUrl = new URL(input.artifactReference);
    if (artifactUrl.username || artifactUrl.password) fail(400, "raw_secret_not_allowed", "compute dependency-cache artifact references must not embed credentials");
  } catch (error) {
    if (error instanceof ComputeOptimizationError) throw error;
  }
  if (input.sha256 != null && !/^[a-fA-F0-9]{64}$/.test(input.sha256)) fail(400, "invalid_cache_digest", "sha256 must be a 64-character hexadecimal digest when supplied");
  if (input.sizeBytes != null && (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 0)) fail(400, "invalid_cache_size", "sizeBytes must be a non-negative integer when supplied");
  await db.transaction(async (tx) => validateComputeScopeOwnership(tx, userId, input));
  const scopeKey = cacheScopeKey({ businessId: input.businessId ?? null, workspaceId: input.workspaceId ?? null, taskKey: input.taskKey ?? null, isolationClass });
  const values = {
    userId,
    businessId: input.businessId ?? null,
    workspaceId: input.workspaceId ?? null,
    profileKey: input.profileKey,
    cacheKey: input.cacheKey,
    scopeKey,
    isolationClass,
    artifactReference: input.artifactReference,
    sha256: input.sha256 ?? null,
    sizeBytes: input.sizeBytes ?? null,
    status: "active",
    metadata: { ...(input.metadata ?? {}), cacheArtifactMustBePreservedOutsideCompute: true },
    expiresAt: input.expiresAt ?? null,
    updatedAt: new Date(),
  };
  const [existing] = await db.select().from(computeDependencyCacheEntriesTable)
    .where(and(eq(computeDependencyCacheEntriesTable.userId, userId), eq(computeDependencyCacheEntriesTable.cacheKey, input.cacheKey), eq(computeDependencyCacheEntriesTable.scopeKey, scopeKey)))
    .limit(1);
  if (existing) {
    const [updated] = await db.update(computeDependencyCacheEntriesTable).set(values).where(eq(computeDependencyCacheEntriesTable.id, existing.id)).returning();
    return updated!;
  }
  const [created] = await db.insert(computeDependencyCacheEntriesTable).values({ ...values, cacheId: id("cdc") }).returning();
  return created!;
}

export async function recordComputePerformanceMetric(userId: number, input: {
  sessionDbId: number;
  cpuPercent?: number | null;
  memoryPercent?: number | null;
  activeSeconds?: number;
  idleSeconds?: number;
  measurementSource?: string;
  evidence?: Metadata;
  measuredAt?: Date;
}): Promise<ComputePerformanceMetric> {
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, input.sessionDbId)).limit(1);
  if (!session || session.userId !== userId) fail(404, "session_not_found", "compute session not found");
  for (const [field, value] of [["cpuPercent", input.cpuPercent], ["memoryPercent", input.memoryPercent]] as const) {
    if (value != null && (!Number.isInteger(value) || value < 0 || value > 100)) fail(400, "invalid_performance_metric", `${field} must be an integer from 0 through 100`);
  }
  const source = input.measurementSource ?? "system_observed";
  if (!COMPUTE_MEASUREMENT_SOURCES.includes(source as never)) fail(400, "invalid_measurement_source", "unsupported performance measurement source");
  const [created] = await db.insert(computePerformanceMetricsTable).values({
    metricId: id("cpm"),
    sessionDbId: session.id,
    userId,
    businessId: session.businessId,
    providerId: session.providerId,
    providerComputerId: session.providerComputerId,
    cpuPercent: input.cpuPercent ?? null,
    memoryPercent: input.memoryPercent ?? null,
    activeSeconds: Math.max(0, input.activeSeconds ?? 0),
    idleSeconds: Math.max(0, input.idleSeconds ?? 0),
    measurementSource: source,
    evidence: { ...(input.evidence ?? {}), providerActualMeansProviderBillingEvidenceNotUtilization: source === "provider_actual" },
    measuredAt: input.measuredAt ?? new Date(),
  }).returning();
  return created!;
}

async function lastSessionActivity(session: ComputeSession): Promise<Date> {
  const [action] = await db.select().from(computeSessionActionsTable)
    .where(eq(computeSessionActionsTable.sessionDbId, session.id))
    .orderBy(desc(computeSessionActionsTable.createdAt))
    .limit(1);
  const [metric] = await db.select().from(computePerformanceMetricsTable)
    .where(eq(computePerformanceMetricsTable.sessionDbId, session.id))
    .orderBy(desc(computePerformanceMetricsTable.measuredAt))
    .limit(1);
  const times = [session.createdAt, session.updatedAt, action?.completedAt ?? action?.createdAt, metric?.measuredAt]
    .filter((value): value is Date => value instanceof Date)
    .map((value) => value.getTime());
  return new Date(Math.max(...times));
}

export async function runComputeLifecycleOptimizationSweep(options: {
  now?: Date;
  limit?: number;
  userId?: number;
  idleSuspendSeconds?: number;
  idleTerminateSeconds?: number;
  terminateIdle?: boolean;
  providerFactory?: (providerId: string) => ComputeProviderGateway;
} = {}): Promise<{ scanned: number; suspended: number; terminated: number; recommendations: number; failures: number }> {
  const now = options.now ?? new Date();
  const suspendAfter = Math.max(60, options.idleSuspendSeconds ?? 15 * 60);
  const terminateAfter = Math.max(suspendAfter, options.idleTerminateSeconds ?? 60 * 60);
  const stateFilter = inArray(computeSessionsTable.state, ["ready", "idle"]);
  const sessions = await db.select().from(computeSessionsTable)
    .where(options.userId == null ? stateFilter : and(eq(computeSessionsTable.userId, options.userId), stateFilter))
    .orderBy(asc(computeSessionsTable.updatedAt))
    .limit(options.limit ?? 100);
  let suspended = 0;
  let terminated = 0;
  let recommendations = 0;
  let failures = 0;
  for (const session of sessions) {
    try {
      const lastActivity = await lastSessionActivity(session);
      const idleSeconds = Math.max(0, Math.floor((now.getTime() - lastActivity.getTime()) / 1000));
      const providerId = session.providerId;
      const provider = providerId && options.providerFactory ? options.providerFactory(providerId) : null;
      const reference = session.providerComputerId && providerId ? {
        providerId,
        providerComputerId: session.providerComputerId,
        providerState: session.providerState ?? "unknown",
        metadata: (session.providerReference ?? {}) as Metadata,
      } : null;
      if (idleSeconds >= terminateAfter && options.terminateIdle !== false) {
        if (!provider || !reference) {
          await recordComputeEvent(session.id, "idle_termination_recommended", "Idle compute environment exceeded the termination threshold, but provider termination evidence is unavailable", { idleSeconds }, "system");
          recommendations += 1;
          continue;
        }
        await transitionComputeSession(session.id, ["ready", "idle"], "terminating", {}, "system", "Idle compute termination started");
        const report = await provider.terminateComputer(reference);
        await transitionComputeSession(session.id, "terminating", "terminated", {
          providerState: report.reference.providerState,
          providerReference: { ...report.reference },
          terminatedAt: now,
          lastProviderObservedAt: new Date(report.providerObservedAt),
        }, "system", "Idle compute environment terminated to stop unnecessary compute consumption");
        const reconciliation = await reconcileComputeSessionCredits({
          userId: session.userId,
          sessionDbId: session.id,
          provider,
          providerComputerId: reference.providerComputerId,
          startedAt: session.createdAt,
          endedAt: now,
        }).catch((error) => ({ status: "unverifiable" as const, error: error instanceof Error ? error.message : String(error) }));
        if (reconciliation.status !== "no_reservation") {
          await recordComputeEvent(session.id, "compute_credit_reconciliation", `Idle termination compute credit reconciliation ${reconciliation.status}`, { ...reconciliation }, "system");
        }
        terminated += 1;
      } else if (idleSeconds >= suspendAfter && session.state !== "idle") {
        if (!provider || !reference) {
          await recordComputeEvent(session.id, "idle_suspension_recommended", "Idle compute environment exceeded the suspension threshold, but provider suspension evidence is unavailable", { idleSeconds }, "system");
          recommendations += 1;
          continue;
        }
        await transitionComputeSession(session.id, ["ready", "idle"], "suspending", {}, "system", "Idle compute suspension started");
        const report = await provider.suspendComputer(reference);
        await transitionComputeSession(session.id, "suspending", "suspended", {
          providerState: report.reference.providerState,
          providerReference: { ...report.reference },
          lastProviderObservedAt: new Date(report.providerObservedAt),
        }, "system", "Idle compute environment suspended to reduce unnecessary compute consumption");
        suspended += 1;
      } else if (idleSeconds >= suspendAfter && session.state === "idle") {
        if (!provider || !reference) {
          await recordComputeEvent(session.id, "idle_suspension_recommended", "Idle compute environment exceeded the suspension threshold, but provider suspension evidence is unavailable", { idleSeconds }, "system");
          recommendations += 1;
          continue;
        }
        await transitionComputeSession(session.id, "idle", "suspending", {}, "system", "Idle compute suspension started");
        const report = await provider.suspendComputer(reference);
        await transitionComputeSession(session.id, "suspending", "suspended", {
          providerState: report.reference.providerState,
          providerReference: { ...report.reference },
          lastProviderObservedAt: new Date(report.providerObservedAt),
        }, "system", "Idle compute environment suspended to reduce unnecessary compute consumption");
        suspended += 1;
      }
    } catch (error) {
      failures += 1;
      await recordComputeEvent(session.id, "optimization_lifecycle_action_failed", "Automated compute lifecycle optimization could not verify the requested provider action", {
        error: error instanceof Error ? error.message.slice(0, 500) : String(error),
      }, "system").catch(() => undefined);
    }
  }
  return { scanned: sessions.length, suspended, terminated, recommendations, failures };
}

export async function computeOptimizationAnalytics(userId: number, input: { businessId?: number | null } = {}): Promise<Metadata> {
  const decisionRows = await db.select().from(computeOptimizationDecisionsTable)
    .where(input.businessId == null
      ? eq(computeOptimizationDecisionsTable.userId, userId)
      : and(eq(computeOptimizationDecisionsTable.userId, userId), eq(computeOptimizationDecisionsTable.businessId, input.businessId)))
    .orderBy(desc(computeOptimizationDecisionsTable.createdAt))
    .limit(1000);
  const requestRows = await db.select().from(computeWorkloadRequestsTable)
    .where(input.businessId == null
      ? eq(computeWorkloadRequestsTable.userId, userId)
      : and(eq(computeWorkloadRequestsTable.userId, userId), eq(computeWorkloadRequestsTable.businessId, input.businessId)))
    .orderBy(desc(computeWorkloadRequestsTable.createdAt))
    .limit(1000);
  const usageRows = await db.select().from(computeUsageRecordsTable)
    .where(input.businessId == null
      ? eq(computeUsageRecordsTable.userId, userId)
      : and(eq(computeUsageRecordsTable.userId, userId), eq(computeUsageRecordsTable.businessId, input.businessId)))
    .orderBy(desc(computeUsageRecordsTable.usageEndedAt))
    .limit(1000);
  const batchRows = await db.select().from(computeWorkloadBatchesTable)
    .where(input.businessId == null
      ? eq(computeWorkloadBatchesTable.userId, userId)
      : and(eq(computeWorkloadBatchesTable.userId, userId), eq(computeWorkloadBatchesTable.businessId, input.businessId)))
    .limit(1000);
  const estimated = exactMicroSum(decisionRows.map((row) => row.estimatedCostMicros ?? 0), "estimated optimized compute cost total");
  const baseline = exactMicroSum(decisionRows.map((row) => row.baselineCostMicros ?? 0), "baseline compute cost total");
  const savings = exactMicroSum(decisionRows.map((row) => row.estimatedSavingsMicros ?? 0), "estimated compute savings total");
  const providerActualRows = usageRows.filter((row) => ["reconciled", "final"].includes(row.status) && metadata(row.evidence).usageSource === "provider_actual");
  const actual = exactMicroSum(providerActualRows.map((row) => row.amountMicros), "provider actual compute cost total");
  return {
    contract: COMPUTE_OPTIMIZATION_VERSION,
    decisionCount: decisionRows.length,
    workloadCount: requestRows.length,
    batchCount: batchRows.length,
    batchedWorkloadCount: requestRows.filter((row) => row.batchDbId != null).length,
    noComputeAvoidedCount: decisionRows.filter((row) => row.decision === "no_compute_required").length,
    reuseAvoidedProvisioningCount: decisionRows.filter((row) => row.decision === "reuse_authorized_session").length,
    rightSizedDecisionCount: decisionRows.filter((row) => row.baselineProfileKey && row.recommendedProfileKey && row.baselineProfileKey !== row.recommendedProfileKey).length,
    estimatedCostMicros: estimated,
    baselineCostMicros: baseline,
    estimatedSavingsMicros: savings,
    actualReconciledCostMicros: actual,
    providerActualUsageRecordCount: providerActualRows.length,
    excludedNonProviderActualUsageRecordCount: usageRows.length - providerActualRows.length,
    estimatedSavingsPercent: baseline > 0 ? Number((BigInt(savings) * 10_000n) / BigInt(baseline)) / 100 : 0,
    dependencyCacheHitCount: decisionRows.filter((row) => metadata(row.metadata).dependencyCacheHit === true).length,
    estimatesAreForecastsNotActualCharges: true,
    actualCostsUseProviderActualUsageOnly: true,
    representativeEfficiencyEvidence: {
      measuredFromRecordedDecisions: true,
      correctnessSecurityIsolationNotWaived: true,
      noLiveProviderSpendOccurred: true,
    },
  };
}

export async function listComputeOptimizationWorkloads(userId: number, input: { businessId?: number | null; limit?: number } = {}): Promise<ComputeWorkloadRequest[]> {
  return db.select().from(computeWorkloadRequestsTable)
    .where(input.businessId == null
      ? eq(computeWorkloadRequestsTable.userId, userId)
      : and(eq(computeWorkloadRequestsTable.userId, userId), eq(computeWorkloadRequestsTable.businessId, input.businessId)))
    .orderBy(desc(computeWorkloadRequestsTable.createdAt))
    .limit(Math.max(1, Math.min(200, input.limit ?? 100)));
}

export async function listComputeOptimizationDecisions(userId: number, input: { businessId?: number | null; limit?: number } = {}): Promise<ComputeOptimizationDecision[]> {
  return db.select().from(computeOptimizationDecisionsTable)
    .where(input.businessId == null
      ? eq(computeOptimizationDecisionsTable.userId, userId)
      : and(eq(computeOptimizationDecisionsTable.userId, userId), eq(computeOptimizationDecisionsTable.businessId, input.businessId)))
    .orderBy(desc(computeOptimizationDecisionsTable.createdAt))
    .limit(Math.max(1, Math.min(200, input.limit ?? 100)));
}

export async function listComputeDependencyCaches(userId: number, input: { businessId?: number | null; limit?: number } = {}): Promise<ComputeDependencyCacheEntry[]> {
  return db.select().from(computeDependencyCacheEntriesTable)
    .where(input.businessId == null
      ? eq(computeDependencyCacheEntriesTable.userId, userId)
      : and(eq(computeDependencyCacheEntriesTable.userId, userId), eq(computeDependencyCacheEntriesTable.businessId, input.businessId)))
    .orderBy(desc(computeDependencyCacheEntriesTable.updatedAt))
    .limit(Math.max(1, Math.min(200, input.limit ?? 100)));
}
