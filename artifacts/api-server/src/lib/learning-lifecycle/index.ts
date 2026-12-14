import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import {
  db,
  ashKnowledgeEntriesTable,
  learningDecisions,
  learningEvaluations,
  learningEvents,
  learningPackageVersions,
  learningPackages,
  learningResearchCycles,
  learningResearchRuns,
  operationsEvents,
  operationsWorkflowSteps,
  operationsWorkflows,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";
import { createOperationsTask } from "../operations-lifecycle";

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
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function requireBusinessAccess(userId: number, businessId: number): Promise<void> {
  if (!(await userOwnsBusiness(userId, businessId))) fail(403, "Business not found or not owned by caller");
}

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const SECRET_PATTERNS = [
  /\b(?:sk|xox[baprs]|ghp|AKIA|github_pat)[-_][A-Za-z0-9_-]{10,}\b/i,
  /\b(?:api[_-]?key|secret|password|private[_-]?key|access[_-]?token|refresh[_-]?token)\b\s*["'=:\s]+\s*["']?[A-Za-z0-9_./+-]{8,}/i,
];

function assertNoLeakage(value: unknown, label: string): void {
  const serialized = JSON.stringify(stableNormalized(value)) ?? "";
  if (EMAIL_PATTERN.test(serialized)) fail(422, `${label} contains customer-identifying email data and cannot enter a reusable learning package`);
  if (SECRET_PATTERNS.some((pattern) => pattern.test(serialized))) fail(422, `${label} contains secret-like material and cannot enter a reusable learning package`);
}

async function recordEvent(tx: any, input: {
  userId: number;
  businessId: number;
  packageDbId?: number | null;
  entityType: string;
  entityDbId?: number | null;
  eventType: string;
  payload?: Record<string, unknown>;
}) {
  await tx.insert(learningEvents).values({
    userId: input.userId,
    businessId: input.businessId,
    packageDbId: input.packageDbId ?? null,
    entityType: input.entityType,
    entityDbId: input.entityDbId ?? null,
    eventType: input.eventType,
    payload: input.payload ?? {},
  });
}

const STEP_CAPABILITIES: Record<string, string> = {
  consented_customer: "crm_consent_management",
  accepted_contract: "pipeline_contract_management",
  settled_invoice: "invoice_settlement_control",
  delivered_service: "recurring_service_delivery",
  resolved_support: "support_resolution",
};

const DEFAULT_REQUIRED_STEP_KEYS = [
  "consented_customer",
  "accepted_contract",
  "settled_invoice",
  "delivered_service",
  "resolved_support",
];

const BASELINE_VERIFIED_STEPS = new Set(["consented_customer", "accepted_contract"]);
const BASELINE_UNVERIFIED_STEPS = new Set(["settled_invoice"]);

function stepKey(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizedStep(raw: any): Record<string, unknown> {
  const key = stepKey(raw?.key);
  if (!/^[a-z][a-z0-9_]{1,80}$/.test(key)) fail(400, "Learning step keys must be lowercase snake_case");
  const title = typeof raw?.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 240) : key.replaceAll("_", " ");
  const step = {
    key,
    title,
    required: raw?.required !== false,
    capability: typeof raw?.capability === "string" && raw.capability.trim() ? raw.capability.trim().slice(0, 160) : STEP_CAPABILITIES[key] ?? `capability_${key}`,
    evidenceRefs: arrayValue(raw?.evidenceRefs).filter((item) => typeof item === "string").slice(0, 30),
    verificationStatus: arrayValue(raw?.evidenceRefs).length || raw?.verificationStatus === "verified" ? "verified" : "unverified",
  };
  assertNoLeakage(step, "Learning procedure step");
  return step;
}

function capabilityManifestFor(steps: Array<Record<string, unknown>>) {
  return {
    capabilities: steps.map((step) => ({
      key: step.key,
      capability: step.capability,
      required: step.required !== false,
      verified: step.verificationStatus === "verified",
    })),
  };
}

async function getOwnedPackage(tx: any, userId: number, packageId: string) {
  const rows = await tx.select().from(learningPackages)
    .where(and(eq(learningPackages.packageId, packageId), eq(learningPackages.userId, userId)))
    .for("update");
  return rows[0] ?? null;
}

async function getVersion(tx: any, userId: number, versionId: string) {
  const rows = await tx.select().from(learningPackageVersions)
    .where(and(eq(learningPackageVersions.versionId, versionId), eq(learningPackageVersions.userId, userId)))
    .for("update");
  return rows[0] ?? null;
}

async function latestEvaluation(tx: any, versionDbId: number, verdict?: string) {
  const rows = await tx.select().from(learningEvaluations)
    .where(verdict
      ? and(eq(learningEvaluations.versionDbId, versionDbId), eq(learningEvaluations.verdict, verdict))
      : eq(learningEvaluations.versionDbId, versionDbId))
    .orderBy(desc(learningEvaluations.id));
  return rows[0] ?? null;
}

function reductionPercent(before: number, after: number): number {
  if (before <= 0) return after === 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.round(((before - after) / before) * 100)));
}

function measureCoverage(requiredKeys: string[], stepStates: Map<string, string>) {
  const missing = requiredKeys.filter((key) => !stepStates.has(key));
  const failed = requiredKeys.filter((key) => stepStates.get(key) === "unverified");
  const verified = requiredKeys.filter((key) => stepStates.get(key) === "verified");
  return {
    requiredCount: requiredKeys.length,
    verifiedCount: verified.length,
    missingCount: missing.length,
    failedCount: failed.length,
    missingStepKeys: missing,
    failedStepKeys: failed,
    verifiedStepKeys: verified,
  };
}

function evaluateSteps(requiredKeys: string[], steps: Array<Record<string, unknown>>) {
  const baselineStates = new Map<string, string>();
  for (const key of BASELINE_VERIFIED_STEPS) baselineStates.set(key, "verified");
  for (const key of BASELINE_UNVERIFIED_STEPS) baselineStates.set(key, "unverified");
  const reuseStates = new Map<string, string>();
  for (const step of steps) {
    if (step.required !== false) reuseStates.set(String(step.key), step.verificationStatus === "verified" ? "verified" : "unverified");
  }
  const baseline = measureCoverage(requiredKeys, baselineStates);
  const reuse = measureCoverage(requiredKeys, reuseStates);
  return { baseline, reuse };
}

function nextCycleOccurrence(cadence: string, from: Date): Date {
  const next = new Date(from.getTime());
  if (cadence === "daily") next.setUTCDate(next.getUTCDate() + 1);
  else if (cadence === "weekly") next.setUTCDate(next.getUTCDate() + 7);
  else if (cadence === "monthly") {
    const day = next.getUTCDate();
    next.setUTCMonth(next.getUTCMonth() + 1);
    if (next.getUTCDate() !== day) next.setUTCDate(0);
  } else fail(400, "cadence must be daily, weekly or monthly");
  return next;
}

export async function compileLearningPackage(userId: number, input: {
  businessId: number;
  workflowId: string;
  name: string;
  packageType?: string;
  idempotencyKey: string;
}) {
  await requireBusinessAccess(userId, input.businessId);
  const packageType = input.packageType ?? "procedural";
  if (!["procedural", "capability"].includes(packageType)) fail(400, "packageType must be procedural or capability");
  assertNoLeakage({ name: input.name }, "Learning package name");
  const requestFingerprint = fingerprint({ businessId: input.businessId, workflowId: input.workflowId, name: input.name, packageType });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(learningPackages)
      .where(and(eq(learningPackages.businessId, input.businessId), eq(learningPackages.idempotencyKey, input.idempotencyKey)))
      .for("update");
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Learning package idempotency key was already used with different parameters");
      const versions = await tx.select().from(learningPackageVersions).where(eq(learningPackageVersions.packageDbId, existing.id)).orderBy(asc(learningPackageVersions.version));
      return { duplicate: true, package: existing, version: versions[0] ?? null };
    }

    const workflows = await tx.select().from(operationsWorkflows)
      .where(and(eq(operationsWorkflows.workflowId, input.workflowId), eq(operationsWorkflows.userId, userId), eq(operationsWorkflows.businessId, input.businessId)));
    const workflow = workflows[0];
    if (!workflow) fail(404, "Operations workflow not found for this business");
    if (workflow.status !== "completed") fail(409, "Only a completed verified operations workflow can be compiled");
    assertNoLeakage({ objective: workflow.objective, metadata: workflow.metadata }, "Workflow source");

    const steps = await tx.select().from(operationsWorkflowSteps)
      .where(eq(operationsWorkflowSteps.workflowDbId, workflow.id))
      .orderBy(asc(operationsWorkflowSteps.stepOrder));
    if (!steps.length || steps.some((step: any) => step.status !== "completed")) fail(409, "Workflow steps must all be completed before learning compilation");
    assertNoLeakage(steps.map((step: any) => ({ key: step.stepKey, title: step.title, evidence: step.evidence })), "Workflow step evidence");

    const events = await tx.select().from(operationsEvents)
      .where(eq(operationsEvents.workflowDbId, workflow.id))
      .orderBy(asc(operationsEvents.id));
    assertNoLeakage(events.map((event: any) => ({ eventType: event.eventType, payload: event.payload })), "Workflow event evidence");

    const procedureSteps = steps.map((step: any) => normalizedStep({
      key: step.stepKey,
      title: step.title,
      required: true,
      capability: STEP_CAPABILITIES[step.stepKey],
      evidenceRefs: [`operations_workflow_step:${step.stepId}`],
    }));
    const evidenceRefs = [
      `operations_workflow:${workflow.workflowId}`,
      ...steps.map((step: any) => `operations_workflow_step:${step.stepId}`),
      ...events.slice(0, 30).map((event: any) => `operations_event:${event.id}`),
    ];
    const compileHash = fingerprint({ procedureSteps, evidenceRefs, workflowId: workflow.workflowId });
    const packageInsert = await tx.insert(learningPackages).values({
      packageId: publicId("lpkg"),
      userId,
      businessId: input.businessId,
      sourceWorkflowDbId: workflow.id,
      name: input.name,
      packageType,
      status: "draft",
      latestVersion: 1,
      activeVersion: 0,
      idempotencyKey: input.idempotencyKey,
      metadata: { requestFingerprint },
    }).returning();
    const pkg = packageInsert[0]!;
    const versionInsert = await tx.insert(learningPackageVersions).values({
      versionId: publicId("lver"),
      packageDbId: pkg.id,
      userId,
      businessId: input.businessId,
      version: 1,
      status: "draft",
      procedureSteps,
      capabilityManifest: capabilityManifestFor(procedureSteps),
      evidenceRefs,
      compileHash,
      idempotencyKey: `compile:${input.idempotencyKey}`,
      sourceSnapshot: {
        requestFingerprint,
        workflowId: workflow.workflowId,
        workflowStatus: workflow.status,
        completedStepCount: steps.length,
        operationsEventCount: events.length,
      },
      changeSummary: "Compiled from verified operations workflow",
    }).returning();
    const version = versionInsert[0]!;
    const knowledgeInsert = await tx.insert(ashKnowledgeEntriesTable).values({
      userId,
      businessId: input.businessId,
      scope: "business",
      category: "playbook",
      title: `Compiled workflow: ${input.name}`,
      content: `Verified procedural package v1 with ${procedureSteps.length} measured workflow steps: ${procedureSteps.map((step) => step.key).join(", ")}.`,
      tags: ["learning_package", pkg.packageId, "business_workflow"],
      keyFindings: procedureSteps.map((step) => `${String(step.key)} is required for the verified workflow`),
      sources: [{ label: `operations workflow ${workflow.workflowId}`, reliability: 95 }],
      confidenceScore: 90,
      importanceScore: 80,
      ownerUserId: userId,
      sourceEngine: "learning_lifecycle",
      createdByUserId: userId,
      updatedByUserId: userId,
      metadata: { packageId: pkg.packageId, versionId: version.versionId, compileHash },
    }).returning();
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      packageDbId: pkg.id,
      entityType: "package_version",
      entityDbId: version.id,
      eventType: "learning_package_compiled",
      payload: { compileHash, stepCount: procedureSteps.length, knowledgeEntryId: knowledgeInsert[0]!.id },
    });
    return { package: pkg, version, knowledgeEntry: knowledgeInsert[0] };
  }));
}

export async function createLearningPackageVersion(userId: number, packageId: string, input: {
  idempotencyKey: string;
  changeSummary?: string;
  addSteps?: Array<Record<string, unknown>>;
  removeStepKeys?: string[];
  breakStepKeys?: string[];
}) {
  return capture(async () => db.transaction(async (tx) => {
    const pkg = await getOwnedPackage(tx, userId, packageId);
    if (!pkg) fail(404, "Learning package not found");
    await requireBusinessAccess(userId, pkg.businessId);
    const changeInput = {
      addSteps: input.addSteps ?? [],
      removeStepKeys: input.removeStepKeys ?? [],
      breakStepKeys: input.breakStepKeys ?? [],
      changeSummary: input.changeSummary ?? null,
    };
    const requestFingerprint = fingerprint({ packageDbId: pkg.id, ...changeInput });
    const existingRows = await tx.select().from(learningPackageVersions)
      .where(and(eq(learningPackageVersions.businessId, pkg.businessId), eq(learningPackageVersions.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (existing.packageDbId !== pkg.id || objectValue(existing.sourceSnapshot).requestFingerprint !== requestFingerprint) fail(409, "Learning package version idempotency key was already used with different parameters");
      return { duplicate: true, package: pkg, version: existing };
    }
    const baseVersionNumber = pkg.activeVersion || pkg.latestVersion;
    const baseRows = await tx.select().from(learningPackageVersions)
      .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.version, baseVersionNumber)));
    const base = baseRows[0];
    if (!base) fail(409, "Learning package has no base version");
    let steps = arrayValue(base.procedureSteps).map((step) => normalizedStep(step));
    const removals = new Set(input.removeStepKeys ?? []);
    steps = steps.filter((step) => !removals.has(String(step.key)));
    const breaks = new Set(input.breakStepKeys ?? []);
    steps = steps.map((step) => breaks.has(String(step.key))
      ? { ...step, evidenceRefs: [], verificationStatus: "unverified" }
      : step);
    for (const raw of input.addSteps ?? []) {
      const step = normalizedStep(raw);
      if (steps.some((existingStep) => existingStep.key === step.key)) fail(409, `Learning step ${String(step.key)} already exists`);
      steps.push(step);
    }
    if (!steps.length) fail(400, "A learning package version must contain at least one procedure step");
    assertNoLeakage({ steps, changeSummary: input.changeSummary }, "Learning package upgrade");
    const versionNumber = pkg.latestVersion + 1;
    const evidenceRefs = [...new Set([...arrayValue(base.evidenceRefs), ...steps.flatMap((step) => arrayValue(step.evidenceRefs))])] as string[];
    const compileHash = fingerprint({ packageDbId: pkg.id, version: versionNumber, steps, evidenceRefs });
    const inserted = await tx.insert(learningPackageVersions).values({
      versionId: publicId("lver"),
      packageDbId: pkg.id,
      userId,
      businessId: pkg.businessId,
      version: versionNumber,
      status: "draft",
      procedureSteps: steps,
      capabilityManifest: capabilityManifestFor(steps),
      evidenceRefs,
      compileHash,
      idempotencyKey: input.idempotencyKey,
      sourceSnapshot: { requestFingerprint, baseVersion: base.version, baseCompileHash: base.compileHash },
      changeSummary: input.changeSummary ?? `Created package version ${versionNumber}`,
    }).returning();
    await tx.update(learningPackages).set({ latestVersion: versionNumber, updatedAt: new Date() }).where(eq(learningPackages.id, pkg.id));
    await recordEvent(tx, {
      userId,
      businessId: pkg.businessId,
      packageDbId: pkg.id,
      entityType: "package_version",
      entityDbId: inserted[0]!.id,
      eventType: "learning_package_version_created",
      payload: { version: versionNumber, compileHash },
    });
    return { package: { ...pkg, latestVersion: versionNumber }, version: inserted[0] };
  }));
}

export async function evaluateLearningPackageVersion(userId: number, versionId: string, input: {
  scenarioKey: string;
  requiredStepKeys?: string[];
  idempotencyKey: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const version = await getVersion(tx, userId, versionId);
    if (!version) fail(404, "Learning package version not found");
    await requireBusinessAccess(userId, version.businessId);
    const requiredStepKeys = [...new Set(input.requiredStepKeys?.length ? input.requiredStepKeys : DEFAULT_REQUIRED_STEP_KEYS)];
    for (const key of requiredStepKeys) {
      if (!/^[a-z][a-z0-9_]{1,80}$/.test(key)) fail(400, "requiredStepKeys must use lowercase snake_case");
    }
    const requestFingerprint = fingerprint({ versionDbId: version.id, scenarioKey: input.scenarioKey, requiredStepKeys });
    const existingRows = await tx.select().from(learningEvaluations)
      .where(and(eq(learningEvaluations.businessId, version.businessId), eq(learningEvaluations.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (existing.versionDbId !== version.id || objectValue(existing.details).requestFingerprint !== requestFingerprint) fail(409, "Learning evaluation idempotency key was already used with different parameters");
      return { duplicate: true, evaluation: existing, version };
    }
    const steps = arrayValue(version.procedureSteps).map((step) => normalizedStep(step));
    const measured = evaluateSteps(requiredStepKeys, steps);
    const missingReduction = reductionPercent(measured.baseline.missingCount, measured.reuse.missingCount);
    const failedReduction = reductionPercent(measured.baseline.failedCount, measured.reuse.failedCount);
    const verdict = measured.reuse.missingCount === 0 && measured.reuse.failedCount === 0 && missingReduction >= 50 && failedReduction >= 50 ? "pass" : "fail";
    const citations = [
      `learning_package_version:${version.versionId}`,
      ...arrayValue(version.evidenceRefs).filter((item): item is string => typeof item === "string"),
    ];
    const inserted = await tx.insert(learningEvaluations).values({
      evaluationId: publicId("leval"),
      packageDbId: version.packageDbId,
      versionDbId: version.id,
      userId,
      businessId: version.businessId,
      scenarioKey: input.scenarioKey,
      idempotencyKey: input.idempotencyKey,
      baselineMetrics: measured.baseline,
      reuseMetrics: measured.reuse,
      missingStepReductionPercent: missingReduction,
      failedStepReductionPercent: failedReduction,
      verdict,
      citations,
      details: { requestFingerprint, compileHash: version.compileHash, measuredAt: new Date().toISOString() },
    }).returning();
    const evaluation = inserted[0]!;
    const nextStatus = version.status === "active" ? "active" : verdict === "pass" ? "evaluated" : "failed";
    await tx.update(learningPackageVersions).set({
      status: nextStatus,
      evaluationSummary: {
        latestEvaluationId: evaluation.evaluationId,
        verdict,
        missingStepReductionPercent: missingReduction,
        failedStepReductionPercent: failedReduction,
        scenarioKey: input.scenarioKey,
      },
      updatedAt: new Date(),
    }).where(eq(learningPackageVersions.id, version.id));
    await recordEvent(tx, {
      userId,
      businessId: version.businessId,
      packageDbId: version.packageDbId,
      entityType: "evaluation",
      entityDbId: evaluation.id,
      eventType: verdict === "pass" ? "learning_evaluation_passed" : "learning_evaluation_failed",
      payload: { scenarioKey: input.scenarioKey, missingReduction, failedReduction },
    });
    return { evaluation, version: { ...version, status: nextStatus } };
  }));
}

export async function activateLearningPackageVersion(userId: number, versionId: string) {
  return capture(async () => db.transaction(async (tx) => {
    const version = await getVersion(tx, userId, versionId);
    if (!version) fail(404, "Learning package version not found");
    await requireBusinessAccess(userId, version.businessId);
    const packages = await tx.select().from(learningPackages).where(eq(learningPackages.id, version.packageDbId)).for("update");
    const pkg = packages[0];
    if (!pkg) fail(404, "Learning package not found");
    if (pkg.activeVersion === version.version && version.status === "active") return { duplicate: true, package: pkg, version };
    const passing = await latestEvaluation(tx, version.id);
    if (!passing || passing.verdict !== "pass") fail(409, "A learning package version cannot be activated while its latest measured evaluation is not passing");
    await tx.update(learningPackageVersions).set({ status: "deprecated", updatedAt: new Date() })
      .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.status, "active")));
    const updated = await tx.update(learningPackageVersions).set({ status: "active", updatedAt: new Date() })
      .where(eq(learningPackageVersions.id, version.id)).returning();
    const packageUpdate = await tx.update(learningPackages).set({ status: "active", activeVersion: version.version, updatedAt: new Date() })
      .where(eq(learningPackages.id, pkg.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: version.businessId,
      packageDbId: pkg.id,
      entityType: "package_version",
      entityDbId: version.id,
      eventType: "learning_package_version_activated",
      payload: { version: version.version, evaluationId: passing.evaluationId },
    });
    return { package: packageUpdate[0], version: updated[0] };
  }));
}

export async function rollbackLearningPackage(userId: number, packageId: string, input: {
  reason: string;
  targetVersion?: number;
  idempotencyKey: string;
}) {
  if (!input.reason.trim()) fail(400, "A rollback reason is required");
  if (!input.idempotencyKey.trim()) fail(400, "A rollback idempotency key is required");
  return capture(async () => db.transaction(async (tx) => {
    const pkg = await getOwnedPackage(tx, userId, packageId);
    if (!pkg) fail(404, "Learning package not found");
    await requireBusinessAccess(userId, pkg.businessId);
    if (!pkg.activeVersion) fail(409, "Learning package has no active version to roll back");
    const activeRows = await tx.select().from(learningPackageVersions)
      .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.version, pkg.activeVersion)))
      .for("update");
    const active = activeRows[0];
    if (!active) fail(409, "Active learning package version is missing");
    const rollbackFingerprint = fingerprint({ idempotencyKey: input.idempotencyKey, targetVersion: input.targetVersion ?? null, reason: input.reason });
    const existingMetadata = objectValue(pkg.metadata);
    const rollbackRequests = objectValue(existingMetadata.rollbackRequests);
    const existingRollback = objectValue(rollbackRequests[input.idempotencyKey]);
    if (Object.keys(existingRollback).length) {
      if (existingRollback.requestFingerprint !== rollbackFingerprint) fail(409, "Learning rollback idempotency key was already used with different parameters");
      const fromRows = await tx.select().from(learningPackageVersions)
        .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.version, Number(existingRollback.fromVersion))));
      const toRows = await tx.select().from(learningPackageVersions)
        .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.version, Number(existingRollback.toVersion))));
      return { duplicate: true, package: pkg, rolledBackVersion: fromRows[0] ?? null, restoredVersion: toRows[0] ?? null };
    }
    const failing = await latestEvaluation(tx, active.id);
    if (!failing || failing.verdict !== "fail") fail(409, "Rollback requires measured failing evidence for the active package version");

    let target: any = null;
    if (input.targetVersion) {
      const rows = await tx.select().from(learningPackageVersions)
        .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.version, input.targetVersion)));
      target = rows[0] ?? null;
      if (!target) fail(404, "Rollback target version not found");
      const targetLatest = await latestEvaluation(tx, target.id);
      if (!targetLatest || targetLatest.verdict !== "pass") fail(409, "Rollback target latest measured evaluation is not passing");
    } else {
      const versions = await tx.select().from(learningPackageVersions)
        .where(eq(learningPackageVersions.packageDbId, pkg.id))
        .orderBy(desc(learningPackageVersions.version));
      for (const candidate of versions) {
        if (candidate.version === active.version) continue;
        const candidateLatest = await latestEvaluation(tx, candidate.id);
        if (candidateLatest?.verdict === "pass") {
          target = candidate;
          break;
        }
      }
    }
    if (!target) fail(409, "No prior passing learning package version is available as a rollback target");
    if (target.version === active.version) fail(409, "Rollback target must differ from the failing active version");

    await tx.update(learningPackageVersions).set({ status: "rolled_back", updatedAt: new Date() }).where(eq(learningPackageVersions.id, active.id));
    await tx.update(learningPackageVersions).set({ status: "active", updatedAt: new Date() }).where(eq(learningPackageVersions.id, target.id));
    const metadata = {
      ...existingMetadata,
      rollbackRequests: {
        ...rollbackRequests,
        [input.idempotencyKey]: {
          requestFingerprint: rollbackFingerprint,
          fromVersion: active.version,
          toVersion: target.version,
          failingEvaluationId: failing.evaluationId,
          rolledBackAt: new Date().toISOString(),
        },
      },
    };
    const packageUpdate = await tx.update(learningPackages).set({ activeVersion: target.version, metadata, updatedAt: new Date() })
      .where(eq(learningPackages.id, pkg.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: pkg.businessId,
      packageDbId: pkg.id,
      entityType: "package",
      entityDbId: pkg.id,
      eventType: "learning_package_rolled_back",
      payload: { fromVersion: active.version, toVersion: target.version, failingEvaluationId: failing.evaluationId, reason: input.reason.slice(0, 500) },
    });
    return { package: packageUpdate[0], rolledBackVersion: active, restoredVersion: target, failingEvaluation: failing };
  }));
}

export async function createLearningDecision(userId: number, packageId: string, input: {
  decisionType: string;
  subject: string;
  context?: Record<string, unknown>;
  idempotencyKey: string;
}) {
  assertNoLeakage({ subject: input.subject, context: input.context ?? {} }, "Learning decision input");
  return capture(async () => db.transaction(async (tx) => {
    const pkg = await getOwnedPackage(tx, userId, packageId);
    if (!pkg) fail(404, "Learning package not found");
    await requireBusinessAccess(userId, pkg.businessId);
    const requestFingerprint = fingerprint({ packageDbId: pkg.id, decisionType: input.decisionType, subject: input.subject, context: input.context ?? {} });
    const existingRows = await tx.select().from(learningDecisions)
      .where(and(eq(learningDecisions.businessId, pkg.businessId), eq(learningDecisions.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (existing.packageDbId !== pkg.id || objectValue(existing.output).requestFingerprint !== requestFingerprint) fail(409, "Learning decision idempotency key was already used with different parameters");
      return { duplicate: true, decision: existing };
    }
    if (!pkg.activeVersion) fail(409, "Learning package has no active measured version");
    const versionRows = await tx.select().from(learningPackageVersions)
      .where(and(eq(learningPackageVersions.packageDbId, pkg.id), eq(learningPackageVersions.version, pkg.activeVersion)));
    const version = versionRows[0];
    if (!version || version.status !== "active") fail(409, "Learning package active version is not usable");
    const passing = await latestEvaluation(tx, version.id);
    if (!passing || passing.verdict !== "pass") fail(409, "Learning package active version does not have latest passing measured evidence");
    const steps = arrayValue(version.procedureSteps).map((step) => normalizedStep(step));
    const citations = [
      `learning_package:${pkg.packageId}`,
      `learning_package_version:${version.versionId}`,
      `learning_evaluation:${passing.evaluationId}`,
      ...arrayValue(version.evidenceRefs).filter((item): item is string => typeof item === "string"),
    ];
    const output = {
      requestFingerprint,
      decision: `Reuse verified package ${pkg.name} v${version.version}`,
      recommendedStepKeys: steps.filter((step) => step.required !== false).map((step) => step.key),
      evidenceSummary: {
        compileHash: version.compileHash,
        missingStepReductionPercent: passing.missingStepReductionPercent,
        failedStepReductionPercent: passing.failedStepReductionPercent,
      },
    };
    const inserted = await tx.insert(learningDecisions).values({
      decisionId: publicId("ldec"),
      packageDbId: pkg.id,
      versionDbId: version.id,
      evaluationDbId: passing.id,
      userId,
      businessId: pkg.businessId,
      decisionType: input.decisionType,
      subject: input.subject,
      idempotencyKey: input.idempotencyKey,
      input: input.context ?? {},
      output,
      citations,
    }).returning();
    await recordEvent(tx, {
      userId,
      businessId: pkg.businessId,
      packageDbId: pkg.id,
      entityType: "decision",
      entityDbId: inserted[0]!.id,
      eventType: "learning_decision_recorded",
      payload: { decisionType: input.decisionType, citationCount: citations.length },
    });
    return { decision: inserted[0] };
  }));
}

export async function executeLearningPackage(userId: number, packageId: string, input: {
  workflowId?: string;
  role?: string;
  title: string;
  instructions: string;
  context?: Record<string, unknown>;
  ownerApprovalRequired?: boolean;
  idempotencyKey: string;
}) {
  const decisionResult = await createLearningDecision(userId, packageId, {
    decisionType: "operations_task_execution",
    subject: input.title,
    context: input.context ?? {},
    idempotencyKey: `execute-decision:${input.idempotencyKey}`,
  });
  if ("error" in decisionResult) return decisionResult;
  const decision = decisionResult.decision;
  const output = objectValue(decision.output);
  const steps = arrayValue(output.recommendedStepKeys).filter((item): item is string => typeof item === "string");
  const instructions = `${input.instructions}\n\nVerified learned procedure steps to preserve: ${steps.join(", ")}.`;
  const taskResult = await createOperationsTask(userId, {
    businessId: decision.businessId,
    workflowId: input.workflowId,
    role: input.role ?? "operations",
    title: input.title,
    instructions,
    idempotencyKey: `learning-exec:${input.idempotencyKey}`,
    ownerApprovalRequired: input.ownerApprovalRequired,
    payload: {
      learningPackageId: packageId,
      learningDecisionId: decision.decisionId,
      learningVersionDbId: decision.versionDbId,
      recommendedStepKeys: steps,
      citations: decision.citations,
      evidenceSummary: output.evidenceSummary ?? {},
    },
  });
  if ("error" in taskResult) return taskResult;
  const nextOutput = { ...output, operationsTaskId: taskResult.task.taskId, operationsTaskDbId: taskResult.task.id };
  const updated = await db.update(learningDecisions).set({ output: nextOutput }).where(eq(learningDecisions.id, decision.id)).returning();
  return {
    duplicate: decisionResult.duplicate === true && taskResult.duplicate === true,
    decision: updated[0] ?? { ...decision, output: nextOutput },
    task: taskResult.task,
    approval: taskResult.approval ?? null,
  };
}

export async function createLearningResearchCycle(userId: number, input: {
  businessId: number;
  topic: string;
  cadence: string;
  idempotencyKey: string;
  startAt?: Date;
}) {
  await requireBusinessAccess(userId, input.businessId);
  assertNoLeakage({ topic: input.topic }, "Learning research topic");
  const requestFingerprint = fingerprint({ businessId: input.businessId, topic: input.topic, cadence: input.cadence, startAt: input.startAt?.toISOString() ?? null });
  return capture(async () => db.transaction(async (tx) => {
    const existingRows = await tx.select().from(learningResearchCycles)
      .where(and(eq(learningResearchCycles.businessId, input.businessId), eq(learningResearchCycles.idempotencyKey, input.idempotencyKey)));
    const existing = existingRows[0];
    if (existing) {
      if (objectValue(existing.metadata).requestFingerprint !== requestFingerprint) fail(409, "Learning research cycle idempotency key was already used with different parameters");
      return { duplicate: true, cycle: existing };
    }
    const inserted = await tx.insert(learningResearchCycles).values({
      cycleId: publicId("lcycle"),
      userId,
      businessId: input.businessId,
      topic: input.topic,
      cadence: input.cadence,
      status: "active",
      idempotencyKey: input.idempotencyKey,
      nextRunAt: input.startAt ?? new Date(),
      metadata: { requestFingerprint },
    }).returning();
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      entityType: "research_cycle",
      entityDbId: inserted[0]!.id,
      eventType: "learning_research_cycle_created",
      payload: { topic: input.topic, cadence: input.cadence },
    });
    return { cycle: inserted[0] };
  }));
}

export async function listLearningResearchCycles(userId: number, businessId: number) {
  await requireBusinessAccess(userId, businessId);
  return capture(async () => {
    const [cycles, runs] = await Promise.all([
      db.select().from(learningResearchCycles)
        .where(and(eq(learningResearchCycles.userId, userId), eq(learningResearchCycles.businessId, businessId)))
        .orderBy(asc(learningResearchCycles.nextRunAt)),
      db.select().from(learningResearchRuns)
        .where(and(eq(learningResearchRuns.userId, userId), eq(learningResearchRuns.businessId, businessId)))
        .orderBy(desc(learningResearchRuns.id))
        .limit(30),
    ]);
    return { cycles, runs };
  });
}

export async function runDueLearningResearchCycles(userId: number, input: { businessId: number; now?: Date }) {
  await requireBusinessAccess(userId, input.businessId);
  const now = input.now ?? new Date();
  return capture(async () => db.transaction(async (tx) => {
    const cycles = await tx.select().from(learningResearchCycles)
      .where(and(eq(learningResearchCycles.userId, userId), eq(learningResearchCycles.businessId, input.businessId), eq(learningResearchCycles.status, "active")))
      .orderBy(asc(learningResearchCycles.nextRunAt))
      .for("update");
    const due = cycles.filter((cycle: any) => cycle.nextRunAt.getTime() <= now.getTime());
    const runs = [];
    for (const cycle of due) {
      const running = await tx.insert(learningResearchRuns).values({
        runId: publicId("lrun"),
        cycleDbId: cycle.id,
        userId,
        businessId: input.businessId,
        status: "running",
      }).returning();
      const run = running[0]!;
      const operationsRows = await tx.select().from(operationsEvents)
        .where(eq(operationsEvents.businessId, input.businessId))
        .orderBy(desc(operationsEvents.id));
      const failureEvents = operationsRows.filter((event: any) => /fail|crash|reconciliation|uncertain/i.test(String(event.eventType))).slice(0, 30);
      const failedEvaluations = await tx.select().from(learningEvaluations)
        .where(and(eq(learningEvaluations.businessId, input.businessId), eq(learningEvaluations.verdict, "fail")))
        .orderBy(desc(learningEvaluations.id));
      const failureCounts: Record<string, number> = {};
      for (const event of failureEvents) failureCounts[event.eventType] = (failureCounts[event.eventType] ?? 0) + 1;
      const failureAnalysis = {
        operationsFailureEventCount: failureEvents.length,
        failedEvaluationCount: failedEvaluations.length,
        eventTypeCounts: failureCounts,
        latestFailureEvidence: [
          ...failureEvents.slice(0, 8).map((event: any) => `operations_event:${event.id}:${event.eventType}`),
          ...failedEvaluations.slice(0, 8).map((evaluation: any) => `learning_evaluation:${evaluation.evaluationId}`),
        ],
      };
      const findings = [
        `Measured operations failure signals: ${failureEvents.length}`,
        `Measured failing learning evaluations: ${failedEvaluations.length}`,
        failureEvents.length || failedEvaluations.length
          ? "Prioritize rollback, evidence repair, or owner review before expanding automation."
          : "No new measured failure signals; continue verified learning reuse.",
      ];
      const knowledgeInsert = await tx.insert(ashKnowledgeEntriesTable).values({
        userId,
        businessId: input.businessId,
        scope: "business",
        category: "framework",
        title: `Learning cycle: ${cycle.topic}`,
        content: findings.join(" "),
        tags: ["learning_cycle", cycle.cycleId],
        keyFindings: findings,
        sources: [
          { label: "operations lifecycle measured events", reliability: 90 },
          { label: "learning package evaluations", reliability: 95 },
        ],
        confidenceScore: 85,
        importanceScore: 70,
        ownerUserId: userId,
        sourceEngine: "learning_lifecycle",
        createdByUserId: userId,
        updatedByUserId: userId,
        metadata: { cycleId: cycle.cycleId, runId: run.runId, recurringLearning: true },
      }).returning();
      const knowledgeEntry = knowledgeInsert[0]!;
      const completed = await tx.update(learningResearchRuns).set({
        status: "completed",
        findings,
        failureAnalysis,
        knowledgeEntryDbId: knowledgeEntry.id,
        completedAt: now,
      }).where(eq(learningResearchRuns.id, run.id)).returning();
      const nextRunAt = nextCycleOccurrence(cycle.cadence, now);
      await tx.update(learningResearchCycles).set({ lastRunAt: now, nextRunAt, updatedAt: new Date() }).where(eq(learningResearchCycles.id, cycle.id));
      await recordEvent(tx, {
        userId,
        businessId: input.businessId,
        entityType: "research_run",
        entityDbId: run.id,
        eventType: "learning_research_cycle_completed",
        payload: { cycleId: cycle.cycleId, knowledgeEntryId: knowledgeEntry.id, nextRunAt: nextRunAt.toISOString() },
      });
      runs.push({ run: completed[0], cycle: { ...cycle, lastRunAt: now, nextRunAt }, knowledgeEntry });
    }
    return { runs };
  }));
}

export async function getLearningPackageDetail(userId: number, packageId: string) {
  return capture(async () => {
    const rows = await db.select().from(learningPackages)
      .where(and(eq(learningPackages.packageId, packageId), eq(learningPackages.userId, userId)));
    const pkg = rows[0];
    if (!pkg) fail(404, "Learning package not found");
    await requireBusinessAccess(userId, pkg.businessId);
    const versions = await db.select().from(learningPackageVersions).where(eq(learningPackageVersions.packageDbId, pkg.id)).orderBy(asc(learningPackageVersions.version));
    const evaluations = await db.select().from(learningEvaluations).where(eq(learningEvaluations.packageDbId, pkg.id)).orderBy(desc(learningEvaluations.id));
    const decisions = await db.select().from(learningDecisions).where(eq(learningDecisions.packageDbId, pkg.id)).orderBy(desc(learningDecisions.id));
    const events = await db.select().from(learningEvents).where(eq(learningEvents.packageDbId, pkg.id)).orderBy(desc(learningEvents.id));
    return { package: pkg, versions, evaluations, decisions, events };
  });
}
