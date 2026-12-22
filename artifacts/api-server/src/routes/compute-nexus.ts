// Backend-only NEXUS Phase 15-17 security, recovery, owner command-center and
// frontend integration preparation routes. These routes expose no private
// screens, workspace file contents or external account credentials.
import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAdmin, requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { ComputeSecurityError, assertComputeNetworkTargetAllowed, nexusComputeSecurityPosture, runComputeRetentionSweep, upsertComputeSecurityPolicy } from "../lib/compute/security";
import { createComputeRecoveryCheckpoint, listComputeRecoveryCheckpoints, nexusComputeRecoveryMetadata, restoreComputeRecoveryCheckpoint, verifyComputeRecoveryCheckpoint } from "../lib/compute/resilience";
import {
  listOwnerComputeSessions,
  ownerActivateComputeProfile,
  ownerAuditReview,
  ownerAuthorizeOmegaComputeBudget,
  ownerComputeOverview,
  ownerComputeProfileCatalog,
  ownerConfigureComputeProfile,
  ownerConfigureGlobalComputeSpendingLimit,
  ownerConfigureProviderRateCard,
  ownerEmergencyShutdownComputeSession,
  ownerSuspendComputeSession,
  setComputeProviderMaintenanceMode,
  upsertComputeAccountRestriction,
} from "../lib/compute/owner-center";
import { nexusFrontendIntegrationSpec } from "../lib/nexus/frontend-integration";
import {
  COMPUTE_ISOLATION_CLASSES,
  COMPUTE_SENSITIVITY_CLASSES,
  COMPUTE_WORKLOAD_TYPES,
  ComputeOptimizationError,
  computeOptimizationAnalytics,
  queueComputeWorkload,
  registerComputeDependencyCache,
  scheduleComputeWorkloadBatch,
} from "../lib/compute/optimization";
import { ComputeSessionError } from "../lib/compute/sessions";
import { ComputeCreditError, resolveComputeReservationManually } from "../lib/compute/credits";
import { ComputeProviderError, sanitizeComputeProviderError } from "../lib/compute/errors";
import { lifecycleComputeSession, startComputeWorkflow } from "../lib/compute/orchestrator";
import { createComputeCredentialGrant, executeComputeCommandWithCredential, listComputeCredentialGrants, revokeComputeCredentialGrant, sanitizeComputeCredentialGrant } from "../lib/compute/credentials";

const router: IRouter = Router();

const computePermissionsSchema = z.object({
  "compute.session.create": z.boolean().optional(),
  "compute.session.view": z.boolean().optional(),
  "compute.session.control": z.boolean().optional(),
  "compute.session.pause": z.boolean().optional(),
  "compute.session.resume": z.boolean().optional(),
  "compute.session.stop": z.boolean().optional(),
  "compute.files.read": z.boolean().optional(),
  "compute.files.write": z.boolean().optional(),
  "compute.terminal.execute": z.boolean().optional(),
  "compute.browser.use": z.boolean().optional(),
  "compute.input.mouse": z.boolean().optional(),
  "compute.input.keyboard": z.boolean().optional(),
  "compute.credentials.use": z.boolean().optional(),
  "compute.artifacts.write": z.boolean().optional(),
}).strict();

const retentionSchema = z.object({
  businessId: z.number().int().positive().nullable().optional(),
  workspaceId: z.number().int().positive().nullable().optional(),
  sessionRetentionDays: z.number().int().min(1).max(3650).optional(),
  artifactRetentionDays: z.number().int().min(1).max(3650).optional(),
  viewportRecordingRetentionDays: z.number().int().min(1).max(3650).optional(),
  eventRetentionDays: z.number().int().min(1).max(3650).optional(),
  preserveApprovedArtifacts: z.boolean().optional(),
  dataClassification: z.string().trim().min(1).max(120).optional(),
  networkPolicy: z.record(z.string(), z.unknown()).optional(),
  promptInjectionPolicy: z.record(z.string(), z.unknown()).optional(),
  computePermissions: computePermissionsSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const checkpointSchema = z.object({
  sessionId: z.string().trim().min(4).max(120),
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
});

const restoreSchema = z.object({
  recoverProvider: z.boolean().optional(),
  requeueFailedJobApproved: z.boolean().optional(),
});

const spendingLimitSchema = z.object({
  scopeKey: z.string().trim().min(1).max(120),
  limitMicros: z.number().int().positive(),
  window: z.enum(["monthly", "total"]).optional(),
  active: z.boolean().optional(),
});

const maintenanceSchema = z.object({
  enabled: z.boolean(),
  providerId: z.string().trim().min(1).max(80).nullable().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});


const omegaComputeBudgetSchema = z.object({
  targetUserId: z.number().int().positive().optional(),
  budgetMicros: z.number().int().positive(),
  reason: z.string().trim().min(1).max(500).optional(),
});

const credentialGrantCreateSchema = z.object({
  credentialKey: z.string().trim().regex(/^\S{1,160}$/, "credential key must be non-empty bounded text without whitespace"),
  expiresInSeconds: z.number().int().min(60).max(3600).optional(),
  idempotencyKey: z.string().trim().min(4).max(160),
});

const credentialCommandSchema = z.object({
  command: z.string().trim().min(1).max(10_000),
  args: z.array(z.string().max(4_000)).max(100).optional(),
  cwd: z.string().trim().min(1).max(2_000).optional(),
  timeoutMs: z.number().int().min(1).max(600_000),
  captureOutput: z.boolean().optional(),
  actionId: z.string().trim().min(4).max(180).optional(),
});

const manualReconciliationResolutionSchema = z.object({
  providerActualAmountMicros: z.string().regex(/^\d{1,16}$/),
  usageStartedAt: z.string().datetime(),
  usageEndedAt: z.string().datetime(),
  ownerAbsorbExcess: z.boolean().optional(),
  evidenceReference: z.string().trim().min(4).max(1000),
  reason: z.string().trim().min(4).max(1000),
  idempotencyKey: z.string().trim().min(8).max(200),
  evidence: z.record(z.string(), z.unknown()).optional(),
}).strict();

const restrictionSchema = z.object({
  targetUserId: z.number().int().positive(),
  status: z.enum(["active", "restricted", "suspended"]).optional(),
  concurrentComputerLimit: z.number().int().min(0).max(100).nullable().optional(),
  spendBlocked: z.boolean().optional(),
  reason: z.string().trim().min(1).max(1000).optional(),
  expiresAt: z.coerce.date().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const rateCardSchema = z.object({
  providerId: z.string().trim().min(1).max(80),
  profileKey: z.string().trim().min(1).max(80),
  rateCardVersion: z.string().trim().min(1).max(120),
  microsPerHour: z.number().int().positive(),
  resourceSpec: z.record(z.string(), z.unknown()).optional(),
  effectiveFrom: z.coerce.date(),
  effectiveTo: z.coerce.date().nullable().optional(),
  source: z.string().trim().max(300).optional(),
  verificationEvidence: z.record(z.string(), z.unknown()).optional(),
});

const profileConfigSchema = z.object({
  profileKey: z.enum(["lightweight_research", "standard_business_operations", "software_engineering", "advanced_development", "high_performance", "enterprise"]),
  resourceOverrides: z.object({
    cpuCount: z.number().int().positive().optional(),
    memoryMb: z.number().int().positive().optional(),
    storageMb: z.number().int().positive().optional(),
    gpu: z.boolean().optional(),
  }).strict().optional(),
  maxRuntimeSeconds: z.number().int().positive().max(86400).optional(),
  notes: z.string().trim().max(1000).optional(),
  enabled: z.boolean().optional(),
});

const networkTargetSchema = z.object({ url: z.string().trim().min(1).max(2048) });

const computeSessionCreateSchema = z.object({
  businessId: z.number().int().positive().nullable().optional(),
  workspaceId: z.number().int().positive().nullable().optional(),
  missionId: z.number().int().positive().nullable().optional(),
  taskKey: z.string().trim().min(1).max(160).nullable().optional(),
  profileKey: z.enum(["lightweight_research", "standard_business_operations", "software_engineering", "advanced_development", "high_performance", "enterprise"]),
  objective: z.string().trim().min(4).max(2000),
  idempotencyKey: z.string().trim().min(4).max(200).optional(),
  maximumAuthorizedCostMicros: z.string().regex(/^\d{1,16}$/),
  shutdownAllowanceMicros: z.string().regex(/^\d{1,16}$/).optional(),
  authorizationExpiresAt: z.string().datetime().optional(),
  resourceOverrides: z.object({
    cpuCount: z.number().int().min(1).max(32).optional(),
    memoryMb: z.number().int().min(256).max(32768).optional(),
    storageMb: z.number().int().min(512).max(102400).optional(),
    gpu: z.boolean().optional(),
  }).partial().optional(),
  maxSteps: z.number().int().min(1).max(20).optional(),
  runInBackground: z.boolean().optional(),
  releaseOnComplete: z.boolean().optional(),
});

const computeResourceSpecSchema = z.object({
  cpuCount: z.number().positive().optional(),
  memoryMb: z.number().positive().optional(),
  storageMb: z.number().positive().optional(),
  gpu: z.boolean().optional(),
  osFamily: z.enum(["linux", "windows", "unknown"]).optional(),
  architecture: z.string().max(80).optional(),
  custom: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
}).strict().optional();

const optimizationWorkloadSchema = z.object({
  businessId: z.number().int().positive().nullable().optional(),
  workspaceId: z.number().int().positive().nullable().optional(),
  lifecycleDbId: z.number().int().positive().nullable().optional(),
  lifecycleStage: z.string().max(80).nullable().optional(),
  taskKey: z.string().min(1).max(160).nullable().optional(),
  workloadType: z.enum(COMPUTE_WORKLOAD_TYPES),
  objective: z.string().min(1).max(8000),
  requiresBrowser: z.boolean().optional(),
  requiresFilesystem: z.boolean().optional(),
  requiresTerminal: z.boolean().optional(),
  requiresDesktop: z.boolean().optional(),
  isolationClass: z.enum(COMPUTE_ISOLATION_CLASSES).optional(),
  sensitivity: z.enum(COMPUTE_SENSITIVITY_CLASSES).optional(),
  reuseAuthorized: z.boolean().optional(),
  batchEligible: z.boolean().optional(),
  deferToBatch: z.boolean().optional(),
  maxBatchSize: z.number().int().min(1).max(100).optional(),
  requestedProfileKey: z.string().max(80).nullable().optional(),
  minimumProfileKey: z.string().max(80).nullable().optional(),
  requiredResources: computeResourceSpecSchema,
  measuredPerformanceNeed: z.boolean().optional(),
  estimatedRuntimeSeconds: z.number().positive().max(604800),
  providerId: z.string().min(1).max(80).optional(),
  dependencyCacheKey: z.string().max(240).nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  idempotencyKey: z.string().min(8).max(200),
});

const optimizationScheduleSchema = z.object({
  parallelLimit: z.number().int().min(1).max(10).optional(),
  authorizationExpiresAt: z.string().datetime().optional(),
  idempotencyKey: z.string().min(8).max(200).optional(),
});

const dependencyCacheSchema = z.object({
  businessId: z.number().int().positive().nullable().optional(),
  workspaceId: z.number().int().positive().nullable().optional(),
  taskKey: z.string().min(1).max(160).nullable().optional(),
  isolationClass: z.enum(COMPUTE_ISOLATION_CLASSES).optional(),
  profileKey: z.enum(["lightweight_research", "standard_business_operations", "software_engineering", "advanced_development", "high_performance", "enterprise"]),
  cacheKey: z.string().min(1).max(240),
  artifactReference: z.string().min(1).max(2000),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).nullable().optional(),
  sizeBytes: z.number().int().min(0).nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const lifecycleSchema = z.object({ operation: z.enum(["suspend", "resume", "terminate", "reconcile", "recover"]) });

function validationError(res: Response, parsed: { error: z.ZodError }): void {
  res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
}

function serviceError(error: unknown): { status: number; error: string; code: string } | null {
  if (error instanceof ComputeSecurityError || error instanceof ComputeSessionError || error instanceof ComputeCreditError) return { status: error.statusCode, error: error.message, code: error.code };
  if (error instanceof ComputeOptimizationError) return { status: error.status, error: error.message, code: error.code };
  if (error instanceof ComputeProviderError) {
    const status = error.code === "provider_activation_required" ? 503 : error.code === "provider_operation_unsupported" ? 409 : 400;
    return { status, error: sanitizeComputeProviderError(error), code: error.code };
  }
  return null;
}

function sendKnown(error: unknown, res: Response): boolean {
  const known = serviceError(error);
  if (!known) return false;
  res.status(known.status).json({ error: known.error, code: known.code });
  return true;
}

router.post("/sessions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = computeSessionCreateSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    const result = await startComputeWorkflow(userId, parsed.data);
    res.status(result.deduplicated ? 200 : 201).json(serialize(result));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/sessions/:sessionId/lifecycle", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = lifecycleSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await lifecycleComputeSession(userId, req.params.sessionId, parsed.data.operation)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/security/posture", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(await nexusComputeSecurityPosture(userId)));
});

router.put("/nexus/security/retention-policy", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = retentionSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await upsertComputeSecurityPolicy(userId, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/sessions/:sessionId/credential-grants", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = credentialGrantCreateSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    const result = await createComputeCredentialGrant(userId, req.params.sessionId, parsed.data);
    res.status(result.deduplicated ? 200 : 201).json(serialize({
      deduplicated: result.deduplicated,
      grant: sanitizeComputeCredentialGrant(result.grant, result.sessionId),
    }));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/sessions/:sessionId/credential-grants", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    res.json(serialize({ grants: await listComputeCredentialGrants(userId, req.params.sessionId) }));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/credential-grants/:grantId/revoke", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    res.json(serialize({ grant: await revokeComputeCredentialGrant(userId, req.params.grantId) }));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/credential-grants/:grantId/execute-command", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = credentialCommandSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize({ result: await executeComputeCommandWithCredential(userId, req.params.grantId, parsed.data) }));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/security/retention-sweep", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = z.object({
    businessId: z.number().int().positive().nullable().optional(),
    workspaceId: z.number().int().positive().nullable().optional(),
    dryRun: z.boolean().optional(),
  }).safeParse(req.body ?? {});
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await runComputeRetentionSweep(userId, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/security/network-target-check", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = networkTargetSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize({ allowed: true, target: assertComputeNetworkTargetAllowed(parsed.data.url) }));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/optimization/workloads", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = optimizationWorkloadSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    const result = await queueComputeWorkload(userId, parsed.data);
    res.status(result.deduplicated ? 200 : 201).json(serialize(result));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/optimization/batches/:batchId/schedule", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = optimizationScheduleSchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await scheduleComputeWorkloadBatch(userId, req.params.batchId, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/optimization/analytics", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const businessId = req.query.businessId == null ? undefined : Number(req.query.businessId);
  if (businessId != null && (!Number.isInteger(businessId) || businessId <= 0)) {
    res.status(400).json({ error: "invalid_business_id", message: "businessId query parameter must be a positive integer" });
    return;
  }
  try {
    res.json(serialize(await computeOptimizationAnalytics(userId, { businessId })));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/optimization/cache", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = dependencyCacheSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.status(201).json(serialize({ cache: await registerComputeDependencyCache(userId, parsed.data) }));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/recovery/checkpoints", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = checkpointSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    const result = await createComputeRecoveryCheckpoint(userId, parsed.data);
    res.status(result.duplicate ? 200 : 201).json(serialize(result));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/recovery/metadata", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(nexusComputeRecoveryMetadata()));
});

router.get("/nexus/recovery/sessions/:sessionId/checkpoints", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    res.json(serialize(await listComputeRecoveryCheckpoints(userId, req.params.sessionId)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/recovery/checkpoints/:artifactId/verify", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    res.json(serialize(await verifyComputeRecoveryCheckpoint(userId, req.params.artifactId)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/recovery/checkpoints/:artifactId/restore", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = restoreSchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await restoreComputeRecoveryCheckpoint(userId, req.params.artifactId, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/frontend-integration", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(nexusFrontendIntegrationSpec()));
});

router.get("/nexus/frontend-integration/pages/:pageKey", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const pages = nexusFrontendIntegrationSpec().pages as Record<string, unknown>;
  const page = pages[req.params.pageKey];
  if (!page) {
    res.status(404).json({ error: "NEXUS frontend integration page not found" });
    return;
  }
  res.json(serialize({ pageKey: req.params.pageKey, page }));
});

router.get("/nexus/owner/overview", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.json(serialize(await ownerComputeOverview()));
});

router.get("/nexus/owner/computers", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const limit = Number(req.query.limit ?? 100);
  res.json(serialize(await listOwnerComputeSessions(Number.isSafeInteger(limit) ? limit : 100)));
});

router.post("/nexus/owner/computers/:sessionId/suspend", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    res.json(serialize(await ownerSuspendComputeSession(admin.id, req.params.sessionId)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/owner/computers/:sessionId/emergency-shutdown", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const reason = z.object({ reason: z.string().trim().min(1).max(500) }).safeParse(req.body ?? {});
  if (!reason.success) return validationError(res, reason);
  try {
    res.json(serialize(await ownerEmergencyShutdownComputeSession(admin.id, req.params.sessionId, reason.data.reason)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.put("/nexus/owner/global-spending-limit", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = spendingLimitSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await ownerConfigureGlobalComputeSpendingLimit(admin.id, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.put("/nexus/owner/provider-maintenance", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = maintenanceSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await setComputeProviderMaintenanceMode(admin.id, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.put("/nexus/owner/account-restriction", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = restrictionSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  const { targetUserId, ...input } = parsed.data;
  try {
    res.json(serialize(await upsertComputeAccountRestriction(admin.id, targetUserId, input)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/owner/provider-rate-cards", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = rateCardSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.status(201).json(serialize(await ownerConfigureProviderRateCard(admin.id, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/owner/profile-catalog", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  res.json(serialize(await ownerComputeProfileCatalog()));
});


router.post("/nexus/owner/omega-compute-budget", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = omegaComputeBudgetSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    const result = await ownerAuthorizeOmegaComputeBudget(admin.id, parsed.data);
    res.status(200).json(serialize(result));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.put("/nexus/owner/profile-config", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = profileConfigSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    res.json(serialize(await ownerConfigureComputeProfile(admin.id, parsed.data)));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/owner/profile-activation", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = z.object({ profileKey: z.string().trim().min(1).max(80) }).safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    ownerActivateComputeProfile(parsed.data.profileKey);
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.post("/nexus/owner/reconciliation/:reservationId/resolve", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const parsed = manualReconciliationResolutionSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  try {
    const result = await resolveComputeReservationManually(admin.id, {
      ...parsed.data,
      reservationId: req.params.reservationId,
    });
    res.status(result.deduplicated ? 200 : 201).json(serialize(result));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
});

router.get("/nexus/owner/audit-review", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const limit = Number(req.query.limit ?? 100);
  res.json(serialize(await ownerAuditReview(Number.isSafeInteger(limit) ? limit : 100)));
});

export default router;
