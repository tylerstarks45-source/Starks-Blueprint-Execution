import { and, desc, eq, sql } from "drizzle-orm";
import {
  adaptCapabilities,
  adaptIntegrationRuns,
  customIntegrationsTable,
  db,
  type AdaptIntegrationRun,
} from "@workspace/db";
import {
  generateIntegrationFromDocumentation,
  generateIntegrationFromOpenApi,
  integrationExecutionFingerprint,
  runIntegrationAction,
  setIntegrationStatus,
  testIntegration,
  rollbackIntegration,
} from "../custom-integrations";
import {
  ADAPT_INTEGRATION_TYPES,
  arrayOf,
  assertAdaptPlatformProfileReference,
  assertNoSecrets,
  boundedText,
  exactNonNegativeMicros,
  fail,
  objectOf,
  optionalPositiveInteger,
  publicId,
  recordAdaptLearningEvent,
  sanitizeMetadata,
  type Metadata,
} from "./shared";
import {
  createAdaptOperation,
  completeAdaptOperation,
  failAdaptOperation,
  updateAdaptOperation,
  upsertAdaptOperationStep,
} from "./operations";
import { upsertAdaptCapability, recordAdaptCapabilityOutcome } from "./capabilities";
import { authorizeAdaptOperationSpendWithHumanApproval, recordAdaptAuthorizationReversal } from "./finance";

export interface IntegrationAcquisitionInput {
  serviceName: string;
  objective: string;
  integrationType: string;
  docsUrl?: string;
  businessId?: number | null;
  workspaceId?: number | null;
  platformProfileDbId?: number | null;
  idempotencyKey?: string;
}

const HTTP_DECLARATIVE_TYPES = new Set(["rest", "openapi"]);
const IMPLEMENTED_TYPES = new Set([...HTTP_DECLARATIVE_TYPES, "browser"]);

function validateIntegrationType(value: string): string {
  if (!(ADAPT_INTEGRATION_TYPES as readonly string[]).includes(value)) {
    fail(400, "invalid_integration_type", `integrationType must be one of ${ADAPT_INTEGRATION_TYPES.join(", ")}`);
  }
  return value;
}

function whereRun(userId: number, runRef: string | number) {
  const numeric = typeof runRef === "number" ? runRef : /^\d+$/.test(String(runRef)) ? Number(runRef) : null;
  return numeric
    ? and(eq(adaptIntegrationRuns.id, numeric), eq(adaptIntegrationRuns.userId, userId))
    : and(eq(adaptIntegrationRuns.integrationRunId, String(runRef)), eq(adaptIntegrationRuns.userId, userId));
}

export async function getAdaptIntegrationRun(userId: number, runRef: string | number): Promise<AdaptIntegrationRun | null> {
  const [row] = await db.select().from(adaptIntegrationRuns).where(whereRun(userId, runRef)).limit(1);
  return row ?? null;
}

export async function requireAdaptIntegrationRun(userId: number, runRef: string | number): Promise<AdaptIntegrationRun> {
  const row = await getAdaptIntegrationRun(userId, runRef);
  if (!row) fail(404, "integration_run_not_found", "Project ADAPT integration run not found");
  return row;
}

export async function listAdaptIntegrationRuns(userId: number, filters: { businessId?: number | null; status?: string; limit?: number } = {}) {
  const clauses = [eq(adaptIntegrationRuns.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptIntegrationRuns.businessId, filters.businessId));
  if (filters.status) clauses.push(eq(adaptIntegrationRuns.status, filters.status));
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  return db.select().from(adaptIntegrationRuns).where(and(...clauses)).orderBy(desc(adaptIntegrationRuns.updatedAt)).limit(limit);
}

async function createIntegrationRun(userId: number, input: IntegrationAcquisitionInput, operationDbId: number | null) {
  const integrationType = validateIntegrationType(input.integrationType);
  const serviceName = boundedText(input.serviceName, "serviceName", 160);
  const objective = boundedText(input.objective, "objective", 2000);
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  const platformProfileDbId = await assertAdaptPlatformProfileReference(userId, input.platformProfileDbId);
  const idempotencyKey = boundedText(input.idempotencyKey ?? `adapt-integration:${integrationType}:${serviceName.toLowerCase()}:${input.docsUrl ?? "no-docs"}`, "idempotencyKey", 160);
  const payload = {
    serviceName,
    objective,
    integrationType,
    docsUrl: input.docsUrl ?? null,
    businessId,
    platformProfileDbId,
  };
  const digest = (await import("./shared")).payloadHash(payload);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_integration_run'), hashtext(${`${userId}:${idempotencyKey}`}))`);
    const [existing] = await tx.select().from(adaptIntegrationRuns).where(and(eq(adaptIntegrationRuns.userId, userId), eq(adaptIntegrationRuns.idempotencyKey, idempotencyKey))).limit(1);
    if (existing) {
      if (existing.payloadHash !== digest) fail(409, "idempotency_conflict", "idempotencyKey was already used with a different integration acquisition payload");
      return { run: existing, duplicate: true };
    }
    const [run] = await tx.insert(adaptIntegrationRuns).values({
      integrationRunId: publicId("air"),
      userId,
      businessId,
      operationDbId,
      platformProfileDbId,
      serviceName,
      docsUrl: input.docsUrl ?? null,
      objective,
      integrationType,
      status: "discovered",
      payloadHash: digest,
      idempotencyKey,
      generationEvidence: { contractVersion: "project-adapt/v1" },
      securityReview: { status: "pending", noArbitraryCodeExecution: true },
    }).returning();
    if (!run) fail(500, "integration_run_insert_failed", "Project ADAPT integration run could not be recorded");
    return { run, duplicate: false };
  });
}

async function updateRun(run: AdaptIntegrationRun, patch: Partial<AdaptIntegrationRun> & { mergeGenerationEvidence?: Metadata; mergeValidationResults?: Metadata; mergeSecurityReview?: Metadata }) {
  const [updated] = await db.update(adaptIntegrationRuns).set({
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.customIntegrationDbId !== undefined ? { customIntegrationDbId: patch.customIntegrationDbId } : {}),
    ...(patch.capabilityDbId !== undefined ? { capabilityDbId: patch.capabilityDbId } : {}),
    ...(patch.quarantineReason !== undefined ? { quarantineReason: patch.quarantineReason } : {}),
    ...(patch.version !== undefined ? { version: patch.version } : {}),
    ...(patch.packageDigest !== undefined ? { packageDigest: patch.packageDigest } : {}),
    ...(patch.approvedByUserId !== undefined ? { approvedByUserId: patch.approvedByUserId } : {}),
    ...(patch.approvedAt !== undefined ? { approvedAt: patch.approvedAt } : {}),
    ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
    ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
    generationEvidence: patch.mergeGenerationEvidence ? { ...objectOf(run.generationEvidence), ...sanitizeMetadata(patch.mergeGenerationEvidence) } : patch.generationEvidence ?? run.generationEvidence,
    validationResults: patch.mergeValidationResults ? { ...objectOf(run.validationResults), ...sanitizeMetadata(patch.mergeValidationResults) } : patch.validationResults ?? run.validationResults,
    securityReview: patch.mergeSecurityReview ? { ...objectOf(run.securityReview), ...sanitizeMetadata(patch.mergeSecurityReview) } : patch.securityReview ?? run.securityReview,
    updatedAt: new Date(),
  }).where(eq(adaptIntegrationRuns.id, run.id)).returning();
  return updated ?? run;
}

function generatedSecurityReview(integration: { actions: Array<{ kind?: string; method: string; path: string }>; baseUrl: string }) {
  const dangerous = integration.actions.filter((action) => ["spend", "delete"].includes(String(action.kind ?? "")));
  const writeActions = integration.actions.filter((action) => action.method !== "GET");
  const findings: string[] = [];
  if (dangerous.length) findings.push("generated package contains spend/delete-class actions and requires explicit owner security review");
  if (writeActions.length) findings.push("generated package contains write actions; testing remains read-only and execution requires approval");
  if (!integration.baseUrl.startsWith("https://")) findings.push("baseUrl is not HTTPS");
  return {
    passed: findings.length === 0 || findings.every((finding) => finding.includes("write actions")),
    quarantineRequired: dangerous.length > 0 || !integration.baseUrl.startsWith("https://"),
    findings,
    dangerousActions: dangerous.map((action) => action.path).slice(0, 20),
    writeActionCount: writeActions.length,
    noArbitraryCodeExecution: true,
    generatedActionsConstrainedToDeclaredHost: true,
  };
}

async function registerGeneratedCapability(userId: number, run: AdaptIntegrationRun, integration: { id: number; key: string; name: string; actions: Array<{ name: string }>; status: string; version: number; packageDigest: string | null }, businessId: number | null) {
  return upsertAdaptCapability(userId, {
    capabilityKey: `custom_integration_${integration.key}`,
    name: integration.name,
    capabilityType: "integration",
    sourceType: "custom_integration",
    sourceRef: String(integration.id),
    businessId,
    supportedActions: integration.actions.map((action) => action.name),
    requiredPermissions: ["external.integration.execute"],
    limitations: ["draft_requires_readonly_test", "owner_approval_required", "declared_host_and_actions_only"],
    verificationStatus: integration.status === "tested" || integration.status === "approved" ? "sandbox_verified" : "unverified",
    active: integration.status !== "revoked" && integration.status !== "disabled",
    metadata: { integrationRunId: run.integrationRunId, version: integration.version, packageDigest: integration.packageDigest },
  });
}

async function registerBrowserCapability(userId: number, run: AdaptIntegrationRun, businessId: number | null) {
  return upsertAdaptCapability(userId, {
    capabilityKey: `browser_integration_${run.serviceName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60)}`,
    name: `${run.serviceName} authorized browser workflow`,
    capabilityType: "browser_execution",
    sourceType: "platform_profile",
    sourceRef: run.platformProfileDbId == null ? run.integrationRunId : String(run.platformProfileDbId),
    businessId,
    supportedActions: ["navigate", "click", "type", "read_page", "complete_form"],
    requiredPermissions: ["browser.use"],
    limitations: [
      "authorized_browser_execution_only",
      "no_captcha_bypass",
      "no_mfa_bypass",
      "no_access_control_bypass",
      "not_preapproved_for_mutating_actions",
    ],
    verificationStatus: "documentation_verified",
    metadata: { integrationRunId: run.integrationRunId, objective: run.objective },
  });
}

export async function startAdaptIntegrationAcquisition(userId: number, input: IntegrationAcquisitionInput) {
  validateIntegrationType(input.integrationType);
  const operationInput = {
    operationType: "integration_acquisition" as const,
    objective: input.objective,
    businessId: input.businessId ?? null,
    workspaceId: input.workspaceId ?? null,
    input: { serviceName: input.serviceName, integrationType: input.integrationType, docsUrl: input.docsUrl ?? null },
    idempotencyKey: `${input.idempotencyKey ?? `adapt-integration:${input.integrationType}:${input.serviceName.toLowerCase()}:${input.docsUrl ?? "no-docs"}`}:operation`,
  };
  const { operation, duplicate: operationDuplicate } = await createAdaptOperation(userId, operationInput);
  const { run, duplicate } = await createIntegrationRun(userId, input, operation.id);
  if (duplicate && !["discovered", "generation_pending", "failed"].includes(run.status)) {
    return { duplicate: true, operationDuplicate, operation, run };
  }
  const linked = await db.update(adaptIntegrationRuns).set({ operationDbId: operation.id, updatedAt: new Date() }).where(eq(adaptIntegrationRuns.id, run.id)).returning();
  return { duplicate, operationDuplicate, operation, run: linked[0] ?? run };
}

export async function processAdaptIntegrationAcquisition(userId: number, runRef: string | number) {
  let run = await requireAdaptIntegrationRun(userId, runRef);
  const operation = run.operationDbId == null ? null : (await import("./operations")).requireAdaptOperation(userId, run.operationDbId);
  const op = operation ? await operation : null;
  if (!IMPLEMENTED_TYPES.has(run.integrationType)) {
    const reason = `Integration type ${run.integrationType} has a governed acquisition contract but no verified protocol executor yet; it was not represented as operational`;
    run = await updateRun(run, {
      status: "unsupported",
      lastError: reason,
      completedAt: new Date(),
      mergeSecurityReview: { unsupportedProtocolExecutor: true, passed: false, failClosed: true },
    });
    if (op) {
      await upsertAdaptOperationStep(op, { stepKey: "integration_type_support", status: "blocked", output: { integrationType: run.integrationType }, error: reason, markCompleted: true });
      await completeAdaptOperation(op, { integrationRunId: run.integrationRunId, unsupported: true, reason }, { truthfulUnsupportedCapability: true });
    }
    return { run, operation: op, unsupported: true, reason };
  }

  if (op) await updateAdaptOperation(op, { status: "running", currentStage: "integration_generation", markStarted: true });
  if (run.integrationType === "browser") {
    const capability = await registerBrowserCapability(userId, run, run.businessId);
    run = await updateRun(run, {
      status: "registered",
      capabilityDbId: capability.id,
      completedAt: new Date(),
      mergeGenerationEvidence: { acquisition: "authorized_browser_capability_registration", noFakeApiConnectorCreated: true },
      mergeSecurityReview: { passed: true, browserExecutionRequiresSeparateAuthorization: true, noCaptchaMfaOrAccessBypass: true },
    });
    if (op) {
      await upsertAdaptOperationStep(op, { stepKey: "integration_generation", status: "completed", output: { browserCapability: true }, markCompleted: true });
      await upsertAdaptOperationStep(op, { stepKey: "capability_registration", status: "completed", output: { capabilityId: capability.capabilityId }, markCompleted: true });
      await completeAdaptOperation(op, { integrationRunId: run.integrationRunId, capabilityId: capability.capabilityId, browserWorkflow: true }, { browserExecutionNotYetPerformed: true });
    }
    return { run, operation: op, capability };
  }

  if (!run.docsUrl) {
    const reason = "docsUrl is required for grounded generation of a declarative HTTP integration";
    run = await updateRun(run, { status: "failed", lastError: reason, completedAt: new Date() });
    if (op) await failAdaptOperation(op, new Error(reason));
    return { run, operation: op, error: reason };
  }

  run = await updateRun(run, { status: "generation_pending", lastError: null });
  const generationInput = {
    serviceName: run.serviceName,
    objective: run.objective,
    docsUrl: run.docsUrl,
    ...(run.businessId != null ? { businessId: run.businessId } : {}),
  };
  const generated = run.integrationType === "openapi"
    ? await generateIntegrationFromOpenApi(userId, generationInput)
    : await generateIntegrationFromDocumentation(userId, generationInput);
  if ("error" in generated) {
    run = await updateRun(run, { status: "failed", lastError: generated.error, completedAt: new Date(), mergeValidationResults: { generationError: generated.error } });
    if (op) await failAdaptOperation(op, new Error(generated.error));
    return { run, operation: op, error: generated.error };
  }

  const integration = generated.integration;
  const securityReview = generatedSecurityReview(integration);
  const capability = await registerGeneratedCapability(userId, run, integration, run.businessId);
  run = await updateRun(run, {
    status: securityReview.quarantineRequired ? "quarantined" : "generated",
    customIntegrationDbId: integration.id,
    capabilityDbId: capability.id,
    version: integration.version,
    packageDigest: integration.packageDigest ?? "",
    quarantineReason: securityReview.quarantineRequired ? securityReview.findings.join("; ") : "",
    mergeGenerationEvidence: generated.generation,
    mergeSecurityReview: securityReview,
  });
  if (op) {
    await upsertAdaptOperationStep(op, { stepKey: "integration_generation", status: "completed", output: { customIntegrationId: integration.id, version: integration.version }, evidence: objectOf(generated.generation), markCompleted: true });
    await upsertAdaptOperationStep(op, { stepKey: "security_review", status: securityReview.quarantineRequired ? "blocked" : "completed", output: securityReview, humanInterventionRequired: securityReview.quarantineRequired, interventionReason: securityReview.quarantineRequired ? "Generated integration requires explicit owner security review" : "", markCompleted: true });
    await upsertAdaptOperationStep(op, { stepKey: "capability_registration", status: "completed", output: { capabilityId: capability.capabilityId }, markCompleted: true });
    await completeAdaptOperation(op, {
      integrationRunId: run.integrationRunId,
      customIntegrationId: integration.id,
      capabilityId: capability.capabilityId,
      status: run.status,
      requiresReadOnlyTest: true,
      requiresOwnerApproval: true,
    }, { generatedIntegrationIsDraftNotOperational: true });
  }
  return { run, operation: op, integration, capability };
}

async function updateGeneratedCapabilityVerification(run: AdaptIntegrationRun, verificationStatus: string, patch: { active?: boolean; metadata?: Metadata } = {}) {
  if (!run.capabilityDbId) return;
  const [existing] = await db.select().from(adaptCapabilities).where(eq(adaptCapabilities.id, run.capabilityDbId)).limit(1);
  if (!existing) return;
  await db.update(adaptCapabilities).set({
    verificationStatus,
    ...(patch.active !== undefined ? { active: patch.active } : {}),
    metadata: sanitizeMetadata({ ...objectOf(existing.metadata), ...(patch.metadata ?? {}) }),
    updatedAt: new Date(),
  }).where(eq(adaptCapabilities.id, run.capabilityDbId));
}

export async function testAdaptIntegrationRun(userId: number, runRef: string | number, input: { actionName?: string; params?: Metadata; confirmSecurityReview?: boolean } = {}, options: { ownerInitiated?: boolean } = {}) {
  let run = await requireAdaptIntegrationRun(userId, runRef);
  if (run.status === "quarantined" && input.confirmSecurityReview !== true) fail(409, "integration_quarantined", "Quarantined integrations cannot be tested until reviewed or repaired");
  if (!run.customIntegrationDbId) fail(409, "integration_not_generated", "Only generated declarative integrations can be sandbox-tested through this endpoint");
  assertNoSecrets(input.params ?? {}, "params");
  const tested = await testIntegration(userId, run.customIntegrationDbId, input.actionName, sanitizeMetadata(input.params ?? {}), options.ownerInitiated !== false);
  if (!tested) fail(404, "integration_not_found", "Generated integration not found");
  const ok = tested.result.ok === true;
  const preservesApproval = run.status === "approved";
  run = await updateRun(run, {
    status: preservesApproval ? "approved" : ok ? "tested" : "failed",
    lastError: ok ? null : tested.result.error ?? `HTTP ${tested.result.status ?? "unknown"}`,
    mergeValidationResults: {
      lastTest: {
        ok,
        action: input.actionName ?? null,
        status: tested.result.status,
        error: tested.result.error ?? null,
        readOnlyGetOnly: true,
        testedAt: new Date().toISOString(),
      },
    },
  });
  if (run.capabilityDbId) await recordAdaptCapabilityOutcome(userId, run.capabilityDbId, ok);
  await updateGeneratedCapabilityVerification(run, ok ? "sandbox_verified" : "degraded", { active: true, metadata: { lastSandboxTestOk: ok } });
  await recordAdaptLearningEvent({
    userId,
    businessId: run.businessId,
    operationDbId: run.operationDbId,
    capabilityDbId: run.capabilityDbId,
    eventType: ok ? "success" : "failure",
    severity: ok ? "info" : "warning",
    summary: ok ? "Generated integration passed read-only sandbox test" : "Generated integration failed read-only sandbox test",
    details: { integrationRunId: run.integrationRunId, status: tested.result.status ?? null },
  });
  return { run, integration: tested.integration, result: tested.result };
}

export async function approveAdaptIntegrationRun(userId: number, runRef: string | number, input: { confirmSecurityReview?: boolean } = {}) {
  let run = await requireAdaptIntegrationRun(userId, runRef);
  const securityReviewRequired = run.status === "quarantined" || objectOf(run.securityReview)["quarantineRequired"] === true || objectOf(run.securityReview)["manuallyQuarantined"] === true;
  if (securityReviewRequired && input.confirmSecurityReview !== true) {
    fail(409, "security_review_required", "Explicit security review confirmation is required before approving a quarantined or dangerous-action integration");
  }
  if (!run.customIntegrationDbId) {
    if (run.integrationType !== "browser" || !run.capabilityDbId) fail(409, "integration_not_ready", "Integration is not ready for approval");
    const capability = run.capabilityDbId
      ? (await db.select().from(adaptCapabilities).where(eq(adaptCapabilities.id, run.capabilityDbId)).limit(1))[0] ?? null
      : null;
    run = await updateRun(run, { status: "approved", approvedByUserId: userId, approvedAt: new Date(), completedAt: new Date() });
    return { run, capability, browserApproval: true, executionNotYetVerified: true };
  }
  const approved = await setIntegrationStatus(userId, run.customIntegrationDbId, "approved");
  if ("error" in approved) fail(approved.status ?? 409, "integration_approval_failed", approved.error ?? "Integration approval failed");
  const executionFingerprint = await integrationExecutionFingerprint(userId, approved.integration.key, run.businessId);
  if (!executionFingerprint) fail(409, "integration_approval_failed", "Approved integration execution fingerprint could not be established");
  run = await updateRun(run, {
    status: "approved",
    approvedByUserId: userId,
    approvedAt: new Date(),
    completedAt: new Date(),
    version: approved.integration.version,
    mergeValidationResults: { executionFingerprint, approvalBoundToIntegrationAndCredentialState: true },
  });
  await updateGeneratedCapabilityVerification(run, "sandbox_verified", { active: true, metadata: { ownerApproved: true, approvedVersion: approved.integration.version } });
  await recordAdaptLearningEvent({
    userId,
    businessId: run.businessId,
    operationDbId: run.operationDbId,
    capabilityDbId: run.capabilityDbId,
    eventType: "success",
    summary: "Generated integration approved after successful test and explicit approval",
    details: { integrationRunId: run.integrationRunId, customIntegrationId: run.customIntegrationDbId },
  });
  return { run, integration: approved.integration };
}

export async function quarantineAdaptIntegrationRun(userId: number, runRef: string | number, reason: string) {
  const run = await requireAdaptIntegrationRun(userId, runRef);
  const boundedReason = boundedText(reason, "reason", 500);
  const updated = await updateRun(run, { status: "quarantined", quarantineReason: boundedReason, mergeSecurityReview: { manuallyQuarantined: true, quarantinedAt: new Date().toISOString() } });
  if (run.capabilityDbId) {
    await db.update(adaptCapabilities).set({ active: false, updatedAt: new Date() }).where(eq(adaptCapabilities.id, run.capabilityDbId));
  }
  await recordAdaptLearningEvent({
    userId,
    businessId: run.businessId,
    operationDbId: run.operationDbId,
    capabilityDbId: run.capabilityDbId,
    eventType: "security_blocked",
    severity: "critical",
    summary: boundedReason,
    details: { integrationRunId: run.integrationRunId },
  });
  return { run: updated };
}

export async function repairAdaptIntegrationRun(userId: number, runRef: string | number) {
  const run = await requireAdaptIntegrationRun(userId, runRef);
  if (run.integrationType === "browser") fail(409, "browser_repair_not_applicable", "Browser capabilities are re-registered rather than repaired through the declarative integration factory");
  if (!HTTP_DECLARATIVE_TYPES.has(run.integrationType)) fail(409, "unsupported_integration_type", `No verified repair executor exists for ${run.integrationType}`);
  await updateRun(run, {
    status: "generation_pending",
    lastError: null,
    quarantineReason: "",
    mergeValidationResults: { repairRequestedAt: new Date().toISOString(), previousVersion: run.version },
  });
  return processAdaptIntegrationAcquisition(userId, run.id);
}

export async function rollbackAdaptIntegrationRun(userId: number, runRef: string | number, targetVersion: number) {
  let run = await requireAdaptIntegrationRun(userId, runRef);
  if (!run.customIntegrationDbId) fail(409, "integration_not_generated", "Only generated integrations can be rolled back");
  const rolled = await rollbackIntegration(userId, run.customIntegrationDbId, targetVersion);
  if ("error" in rolled) fail(rolled.status ?? 409, "integration_rollback_failed", rolled.error ?? "Integration rollback failed");
  const priorSecurityReview = objectOf(run.securityReview);
  const manuallyQuarantined = priorSecurityReview["manuallyQuarantined"] === true;
  const recomputedReview = {
    ...generatedSecurityReview(rolled.integration),
    rollbackRecomputedFromRestoredPackage: true,
    rollbackOfVersion: targetVersion,
    ...(manuallyQuarantined ? { manuallyQuarantined: true, priorManualQuarantineReason: run.quarantineReason || "manual quarantine before rollback" } : {}),
  };
  const rollbackQuarantineRequired = recomputedReview.quarantineRequired === true || manuallyQuarantined;
  await updateGeneratedCapabilityVerification(run, "unverified", { active: true, metadata: { rollbackRequiresNewTestAndApproval: true } });
  run = await updateRun(run, {
    status: rollbackQuarantineRequired ? "quarantined" : "generated",
    version: rolled.integration.version,
    packageDigest: rolled.integration.packageDigest ?? "",
    quarantineReason: rollbackQuarantineRequired ? "Rolled-back package requires explicit owner security review before testing or approval" : "",
    securityReview: sanitizeMetadata(recomputedReview),
    lastError: null,
    mergeValidationResults: { rollbackToVersion: targetVersion, resultingVersion: rolled.integration.version, requiresNewTestAndApproval: true },
  });
  return { run, integration: rolled.integration };
}

function validateActionParams(action: { method: string; path: string; query?: string[] }, params: Metadata): string | null {
  const pathParameters = [...action.path.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]!);
  const allowed = new Set([...pathParameters, ...(action.query ?? [])]);
  if (action.method !== "GET") allowed.add("body");
  const unknown = Object.keys(params).filter((key) => !allowed.has(key));
  if (unknown.length > 0) return `Undeclared parameter${unknown.length === 1 ? "" : "s"}: ${unknown.slice(0, 5).join(", ")}`;
  for (const key of [...allowed].filter((name) => name !== "body")) {
    const value = params[key];
    if (value != null && (typeof value === "object" || typeof value === "function" || typeof value === "symbol")) return `Parameter ${key} must be a scalar value`;
  }
  if (action.method !== "GET" && params["body"] != null && (typeof params["body"] !== "object" || Array.isArray(params["body"]))) return "Parameter body must be a JSON object";
  return null;
}

export async function executeAdaptIntegrationAction(userId: number, runRef: string | number, input: {
  actionName: string;
  params?: Metadata;
  businessId?: number | null;
  estimatedCostMicros?: number;
  authorizationReference?: string;
  idempotencyKey?: string;
}) {
  const run = await requireAdaptIntegrationRun(userId, runRef);
  if (run.status !== "approved") fail(409, "integration_not_approved", "Integration must pass a read-only test and receive explicit approval before execution");
  if (!run.customIntegrationDbId) fail(409, "integration_not_executable", "This integration type does not have a verified declarative executor");
  const [integration] = await db.select().from(customIntegrationsTable).where(and(eq(customIntegrationsTable.id, run.customIntegrationDbId), eq(customIntegrationsTable.userId, userId))).limit(1);
  if (!integration) fail(404, "integration_not_found", "Generated integration not found");
  const actionName = boundedText(input.actionName, "actionName", 120);
  const action = integration.actions.find((row) => row.name === actionName);
  if (!action) fail(404, "integration_action_not_found", "Integration action not found");
  const invalidParams = validateActionParams(action, input.params ?? {});
  if (invalidParams) fail(400, "integration_action_params_invalid", invalidParams);
  assertNoSecrets(input.params ?? {}, "params");

  if (["spend", "delete"].includes(String(action.kind ?? ""))) {
    if (!input.authorizationReference) fail(403, "human_authorization_required", `${action.kind} actions require an explicit authorization reference`);
  }
  const estimatedCostMicros = exactNonNegativeMicros(input.estimatedCostMicros ?? 0, "estimatedCostMicros");
  if (String(action.kind ?? "") === "spend" && estimatedCostMicros <= 0) {
    fail(400, "exact_cost_estimate_required", "Spend-class actions require an explicit positive estimatedCostMicros value; a hidden one-micro authorization is not permitted");
  }
  let financialAuthorizationIdempotencyKey = "";
  if (estimatedCostMicros > 0 || String(action.kind ?? "") === "spend") {
    financialAuthorizationIdempotencyKey = `${input.idempotencyKey ?? `adapt-execute:${run.integrationRunId}:${actionName}:${JSON.stringify(input.params ?? {}).slice(0, 80)}`}:${publicId("fin")}`;
    const decision = await authorizeAdaptOperationSpendWithHumanApproval({
      userId,
      businessId: input.businessId ?? run.businessId,
      operationDbId: run.operationDbId,
      estimatedCostMicros: Math.max(1, estimatedCostMicros),
      authorizationReference: input.authorizationReference,
      idempotencyKey: financialAuthorizationIdempotencyKey,
      evidence: { integrationRunId: run.integrationRunId, actionName, temporaryAuthorizationUntilActionAttemptEvidence: true },
    });
    if (!decision.decision.allowed) fail(403, "financial_authorization_denied", decision.decision.reason);
  }

  const expectedFingerprint = typeof objectOf(run.validationResults)["executionFingerprint"] === "string" ? objectOf(run.validationResults)["executionFingerprint"] as string : undefined;
  let result: Awaited<ReturnType<typeof runIntegrationAction>>;
  try {
    result = await runIntegrationAction(userId, integration.key, actionName, sanitizeMetadata(input.params ?? {}), input.businessId ?? run.businessId, expectedFingerprint);
  } catch (error) {
    if (financialAuthorizationIdempotencyKey) {
      await recordAdaptAuthorizationReversal({
        userId,
        businessId: input.businessId ?? run.businessId,
        operationDbId: run.operationDbId,
        amountMicros: Math.max(1, estimatedCostMicros),
        authorizationIdempotencyKey: financialAuthorizationIdempotencyKey,
        evidence: { integrationRunId: run.integrationRunId, actionName, outcome: "executor_error_before_action_result" },
      });
    }
    throw error;
  }
  const actionAttempted = "actionAttempted" in result ? result.actionAttempted !== false : true;
  const ok = !("error" in result);
  if (!ok && !actionAttempted && financialAuthorizationIdempotencyKey) {
    await recordAdaptAuthorizationReversal({
      userId,
      businessId: input.businessId ?? run.businessId,
      operationDbId: run.operationDbId,
      amountMicros: Math.max(1, estimatedCostMicros),
      authorizationIdempotencyKey: financialAuthorizationIdempotencyKey,
      evidence: { integrationRunId: run.integrationRunId, actionName, outcome: "action_not_attempted" },
    });
  }
  if (run.capabilityDbId) await recordAdaptCapabilityOutcome(userId, run.capabilityDbId, ok);
  await recordAdaptLearningEvent({
    userId,
    businessId: input.businessId ?? run.businessId,
    operationDbId: run.operationDbId,
    capabilityDbId: run.capabilityDbId,
    eventType: ok ? "success" : "failure",
    severity: ok ? "info" : "warning",
    summary: ok ? "Approved integration action executed" : "Approved integration action failed",
    details: { integrationRunId: run.integrationRunId, actionName, actionAttempted },
  });
  if (!ok) fail(502, "integration_execution_failed", String(("error" in result ? result.error : null) ?? "Integration action failed"));
  return { result, actionAttempted, run };
}
