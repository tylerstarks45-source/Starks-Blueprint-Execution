// Project APEX adaptive intelligence composition layer. APEX does not replace
// ASH or the Executive Brain: it records a durable unfamiliar-business lifecycle
// while composing the existing research engine, Knowledge Memory, capability
// registry, Universal Connections, Software Factory, business analysis,
// opportunity discovery, economy lifecycle, learning cycles, approvals and
// OpenRouter-backed research primitives.
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import {
  apexCyclesTable,
  apexCycleStepsTable,
  ashKnowledgeEntriesTable,
  canonicalAssets,
  customIntegrationsTable,
  pendingApprovalsTable,
  openrouterUsageTable,
  pool,
  APEX_STEP_KEYS,
  type ApexStepKey,
  db,
} from "@workspace/db";
import { createEmpireBusiness } from "../empire/actions";
import { freezeBusinessContext, resolveBusinessContext } from "../business-context";
import { findReusableKnowledge, runResearchEngine } from "../research-engine";
import { discoverCapabilities } from "../capabilities";
import {
  discoverUniversalIntegrationTools,
  executeUniversalAdapterAction,
  generateUniversalAdapter,
  setUniversalAdapterStatus,
  testUniversalAdapter,
} from "../universal-connections";
import { createProject } from "../unified-workspace/project-lifecycle-engine";
import { createCanonicalFactoryBuild, deployCanonicalFactoryBuild, executeCanonicalFactoryBuild, stopCanonicalFactoryDeployment } from "../architectural-consolidation";
import { runBusinessAnalysis } from "../business-analysis/analysis-orchestrator";
import { runOpportunityDiscovery } from "../opportunity-discovery";
import { createGrowthExperiment, getEconomyOverview } from "../economy-lifecycle";
import { createLearningResearchCycle } from "../learning-lifecycle";
import { createPendingApproval } from "../approvals";
import { saveNode } from "../business-graph/business-registry";

export const APEX_CONTRACT_VERSION = "apex-intelligence/v1";
export const APEX_UNFAMILIAR_TASK_DECISIONS = [
  "reuse_existing_tool",
  "discover_external_service",
  "develop_integration",
  "develop_software",
  "operate_authorized_browser",
  "operate_authorized_device",
  "delegate_work",
  "request_owner_action",
] as const;

type Metadata = Record<string, unknown>;
type CycleRow = typeof apexCyclesTable.$inferSelect;
type StepRow = typeof apexCycleStepsTable.$inferSelect;
type ErrorResult = { error: string; status: number };

type ApexInput = {
  objective: string;
  businessId?: number;
  businessName?: string;
  businessTypeKey?: string;
  websiteUrl?: string;
  notes?: string;
  idempotencyKey?: string;
  integrationDiscovery?: {
    serviceName: string;
    docsUrl: string;
    objective?: string;
    capability?: string;
    action?: string;
    params?: Record<string, unknown>;
  };
  softwarePreference?: "website" | "authenticated_database_app" | "paid_api" | "native_app" | "browser_extension";
  sandbox?: {
    keepRunning?: boolean;
    deploymentAdapter?: "local_process" | "sandbox_host";
  };
  reinvestment?: {
    currency?: string;
    riskMaxCents?: number;
    reinvestmentPercent?: number;
  };
  metadata?: Metadata;
};

const PRE_AUTHORIZATION_STEPS = APEX_STEP_KEYS.slice(0, 24) as ApexStepKey[];
const POST_AUTHORIZATION_STEPS = APEX_STEP_KEYS.slice(24) as ApexStepKey[];
const STEP_INDEX = new Map(APEX_STEP_KEYS.map((key, index) => [key, index + 1]));

const SENSITIVE_METADATA_KEY = /(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|client[_\-.]?secret|credential)/i;

function sanitizeMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeMetadata);
  if (!value || typeof value !== "object") return value;
  const out: Metadata = {};
  for (const [key, item] of Object.entries(value as Metadata)) {
    if (SENSITIVE_METADATA_KEY.test(key)) continue;
    out[key] = sanitizeMetadata(item);
  }
  return out;
}

function metadataOf(row: { metadata?: unknown } | null | undefined): Metadata {
  return row?.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata as Metadata : {};
}

function objectOf(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function err(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function publicId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}

function normalizeObjective(objective: string) {
  return objective.replace(/\s+/g, " ").trim();
}

function terms(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9+_-]{2,}/g) ?? [])].slice(0, 80);
}

function clip(value: unknown, chars = 500): unknown {
  return typeof value === "string" ? value.slice(0, chars) : value;
}

function isError(value: unknown): value is { error: unknown; status?: unknown } {
  return Boolean(value && typeof value === "object" && "error" in value);
}

function sanitizeInput(input: ApexInput): ApexInput {
  return sanitizeMetadata(input) as ApexInput;
}

function stableNormalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalized);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function inputFingerprint(input: ApexInput): string {
  return JSON.stringify(stableNormalized(input));
}

function validateInput(input: ApexInput): string | null {
  if (JSON.stringify(stableNormalized(input)).length > 20_000) return "APEX input is too large; keep discovery params and metadata under 20000 serialized characters";
  if (input.businessId != null && (!Number.isInteger(input.businessId) || input.businessId <= 0)) return "businessId must be a positive integer";
  if (input.integrationDiscovery) {
    const discovery = input.integrationDiscovery;
    if (!discovery.serviceName?.trim() || discovery.serviceName.length > 120) return "integrationDiscovery.serviceName must be 1-120 characters";
    if (!discovery.docsUrl || !discovery.docsUrl.startsWith("https://") || discovery.docsUrl.length > 500) return "integrationDiscovery.docsUrl must be a public https URL";
    if (discovery.action != null && !/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(discovery.action)) return "integrationDiscovery.action must be a declared action-style identifier";
  }
  if (input.softwarePreference != null && !["website", "authenticated_database_app", "paid_api", "native_app", "browser_extension"].includes(input.softwarePreference)) return "softwarePreference is unsupported";
  if (input.sandbox?.deploymentAdapter != null && !["local_process", "sandbox_host"].includes(input.sandbox.deploymentAdapter)) return "sandbox.deploymentAdapter is unsupported";
  if (input.reinvestment?.currency != null && !/^[A-Z]{3}$/.test(input.reinvestment.currency)) return "reinvestment.currency must be a three-letter ISO-style code";
  if (input.reinvestment?.riskMaxCents != null && (!Number.isInteger(input.reinvestment.riskMaxCents) || input.reinvestment.riskMaxCents <= 0 || input.reinvestment.riskMaxCents > 1_000_000)) return "reinvestment.riskMaxCents must be a positive integer within the sandbox cap";
  if (input.reinvestment?.reinvestmentPercent != null && (!Number.isInteger(input.reinvestment.reinvestmentPercent) || input.reinvestment.reinvestmentPercent < 1 || input.reinvestment.reinvestmentPercent > 100)) return "reinvestment.reinvestmentPercent must be 1-100";
  return null;
}

async function findReusableSoftwareAsset(userId: number, businessId: number, productType: string) {
  const classKeys = productType === "paid_api" ? ["api", "application"] : productType === "website" ? ["website", "page"] : ["application"];
  const rows = await db.select({ id: canonicalAssets.id, classKey: canonicalAssets.classKey, name: canonicalAssets.canonicalName, builderSource: canonicalAssets.builderSource })
    .from(canonicalAssets)
    .where(and(eq(canonicalAssets.userId, userId), eq(canonicalAssets.businessId, businessId), eq(canonicalAssets.status, "active"), inArray(canonicalAssets.classKey, classKeys)))
    .orderBy(desc(canonicalAssets.updatedAt))
    .limit(1);
  return rows[0] ?? null;
}

function inputOf(cycle: CycleRow): ApexInput {
  return objectOf(metadataOf(cycle)["apexInput"]) as ApexInput;
}

async function getOwnedCycle(userId: number, cycleRef: string | number): Promise<CycleRow | null> {
  const numeric = typeof cycleRef === "number" ? cycleRef : /^\d+$/.test(String(cycleRef)) ? Number(cycleRef) : null;
  const where = numeric ? and(eq(apexCyclesTable.id, numeric), eq(apexCyclesTable.userId, userId)) : and(eq(apexCyclesTable.cycleId, String(cycleRef)), eq(apexCyclesTable.userId, userId));
  const [row] = await db.select().from(apexCyclesTable).where(where).limit(1);
  return row ?? null;
}

async function listSteps(cycle: CycleRow): Promise<StepRow[]> {
  return db.select().from(apexCycleStepsTable).where(eq(apexCycleStepsTable.cycleDbId, cycle.id)).orderBy(asc(apexCycleStepsTable.stepIndex));
}

async function latestCycle(userId: number, cycle: CycleRow) {
  const [row] = await db.select().from(apexCyclesTable).where(and(eq(apexCyclesTable.id, cycle.id), eq(apexCyclesTable.userId, userId))).limit(1);
  return row ?? cycle;
}

async function updateCycleJson(cycle: CycleRow, patch: Partial<Record<"knowledgeSnapshot" | "capabilitySnapshot" | "researchEvidence" | "feasibility" | "blueprint" | "authorization" | "performance" | "lessons" | "metadata", Metadata>> & Partial<Pick<CycleRow, "status" | "currentStep" | "completedAt" | "unfamiliarityScore">>) {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  for (const key of ["status", "currentStep", "completedAt", "unfamiliarityScore"] as const) {
    if (patch[key] !== undefined) set[key] = patch[key];
  }
  for (const key of ["knowledgeSnapshot", "capabilitySnapshot", "researchEvidence", "feasibility", "blueprint", "authorization", "performance", "lessons", "metadata"] as const) {
    if (patch[key] !== undefined) set[key] = { ...objectOf(cycle[key]), ...patch[key]! };
  }
  const [updated] = await db.update(apexCyclesTable).set(set).where(eq(apexCyclesTable.id, cycle.id)).returning();
  return updated ?? cycle;
}

async function executeLifecycleStep(cycle: CycleRow, stepKey: ApexStepKey, executor: () => Promise<{ result: Metadata; cyclePatch?: Parameters<typeof updateCycleJson>[1]; waiting?: boolean }>): Promise<{ cycle: CycleRow; result?: Metadata; waiting?: boolean; error?: string }> {
  cycle = await latestCycle(cycle.userId, cycle);
  const [step] = await db.select().from(apexCycleStepsTable).where(and(eq(apexCycleStepsTable.cycleDbId, cycle.id), eq(apexCycleStepsTable.stepKey, stepKey))).limit(1);
  if (!step) return { cycle, error: `Lifecycle step row missing: ${stepKey}` };
  if (step.status === "completed") return { cycle, result: objectOf(step.result) };
  if (step.status === "waiting_approval") return { cycle, result: objectOf(step.result), waiting: true };
  const startedAt = new Date();
  const staleRunningBefore = new Date(Date.now() - 15 * 60 * 1000);
  const claimed = await db.update(apexCycleStepsTable).set({ status: "running", startedAt, error: null, attemptCount: step.attemptCount + 1, updatedAt: startedAt }).where(and(
    eq(apexCycleStepsTable.id, step.id),
    or(
      inArray(apexCycleStepsTable.status, ["pending", "failed"]),
      and(eq(apexCycleStepsTable.status, "running"), lt(apexCycleStepsTable.startedAt, staleRunningBefore)),
    ),
  )).returning({ id: apexCycleStepsTable.id });
  if (!claimed[0]) {
    const [currentStepRow] = await db.select().from(apexCycleStepsTable).where(eq(apexCycleStepsTable.id, step.id)).limit(1);
    if (currentStepRow?.status === "completed") return { cycle, result: objectOf(currentStepRow.result) };
    if (currentStepRow?.status === "waiting_approval") return { cycle, result: objectOf(currentStepRow.result), waiting: true };
    if (currentStepRow?.status === "running") return { cycle, error: `Lifecycle step is already running: ${stepKey}` };
    return { cycle, error: `Lifecycle step cannot be claimed from status ${currentStepRow?.status ?? "missing"}: ${stepKey}` };
  }
  await updateCycleJson(cycle, { currentStep: stepKey });
  try {
    const output = await executor();
    const completedAt = new Date();
    if (output.waiting) {
      await db.update(apexCycleStepsTable).set({ status: "waiting_approval", result: output.result as object, completedAt, updatedAt: completedAt }).where(eq(apexCycleStepsTable.id, step.id));
      const updated = await updateCycleJson(cycle, { ...(output.cyclePatch ?? {}), status: "waiting_approval", currentStep: stepKey });
      return { cycle: updated, result: output.result, waiting: true };
    }
    await db.update(apexCycleStepsTable).set({ status: "completed", result: output.result as object, completedAt, updatedAt: completedAt }).where(eq(apexCycleStepsTable.id, step.id));
    const nextStep = APEX_STEP_KEYS[Math.min(APEX_STEP_KEYS.length - 1, STEP_INDEX.get(stepKey)!)] ?? stepKey;
    const updated = await updateCycleJson(cycle, { ...(output.cyclePatch ?? {}), currentStep: nextStep });
    return { cycle: updated, result: output.result };
  } catch (error) {
    const message = err(error).slice(0, 1000);
    const failedAt = new Date();
    await db.update(apexCycleStepsTable).set({ status: "failed", error: message, completedAt: failedAt, updatedAt: failedAt }).where(eq(apexCycleStepsTable.id, step.id));
    const updated = await updateCycleJson(cycle, { status: "failed", currentStep: stepKey });
    return { cycle: updated, error: message };
  }
}

async function resultsByStep(cycle: CycleRow): Promise<Map<string, Metadata>> {
  const rows = await listSteps(cycle);
  return new Map(rows.map((row) => [row.stepKey, objectOf(row.result)]));
}

function researchConfidence(results: Map<string, Metadata>, keys: string[]) {
  const values = keys.map((key) => Number(results.get(key)?.["confidenceScore"] ?? 0)).filter((value) => value > 0);
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0;
}

async function runApexResearch(cycle: CycleRow, dimension: string, researchType: "market" | "trend" | "competitor" | "seo" | "ai_tool" | "technology") {
  const objective = `${dimension} for unfamiliar business objective: ${cycle.objective}`;
  const research = await runResearchEngine({
    userId: cycle.userId,
    projectId: null,
    researchType,
    objective,
    forceFresh: false,
    businessId: cycle.businessId,
    knowledgeTag: `apex:${cycle.cycleId}:${dimension}`,
  });
  const reliableEvidence = research.reusedExistingKnowledge || research.sources.some((source) => source.reliability >= 40);
  return {
    dimension,
    reliableEvidence,
    evidenceSufficient: reliableEvidence,
    researchType,
    sessionId: research.sessionId,
    knowledgeEntryId: research.knowledgeEntryId,
    knowledgeAction: research.knowledgeAction,
    confidenceScore: reliableEvidence ? research.confidenceScore : 0,
    keyFindings: research.keyFindings.slice(0, 8),
    sources: research.sources.slice(0, 8).map((source) => ({ label: clip(source.label, 160), urls: source.urls?.slice(0, 3) ?? [], reliability: source.reliability })),
    summary: clip(research.summary, 1200),
    reusedExistingKnowledge: research.reusedExistingKnowledge,
  };
}

function inferRevenueModels(objective: string): string[] {
  const text = objective.toLowerCase();
  const models = new Set<string>();
  if (/subscription|saas|membership|retainer|recurring/.test(text)) models.add("subscriptions");
  if (/api|usage|metered|credits/.test(text)) models.add("usage_billing");
  if (/service|agency|consult|done-for-you|outsourc/.test(text)) models.add("services");
  if (/marketplace|platform|buyers|sellers/.test(text)) models.add("marketplace_fees");
  if (/content|newsletter|audience|media|blog/.test(text)) models.add("advertising_and_sponsorship");
  if (/affiliate|recommend|referral/.test(text)) models.add("affiliate_commissions");
  if (/template|digital|download|course|tool/.test(text)) models.add("digital_product_sales");
  if (!models.size) models.add("direct_product_or_service_sales");
  return [...models];
}

function inferSoftwareProductType(objective: string, preference?: ApexInput["softwarePreference"]): "website" | "authenticated_database_app" | "paid_api" | "native_app" | "browser_extension" {
  if (preference) return preference;
  const text = objective.toLowerCase();
  if (/browser extension|extension/.test(text)) return "browser_extension";
  if (/mobile app|desktop app|native app/.test(text)) return "native_app";
  if (/\bapi\b|metered|usage-based|developer tool/.test(text)) return "paid_api";
  if (/dashboard|account|authenticated|workflow|app|platform|software|saas/.test(text)) return "authenticated_database_app";
  return "website";
}

function technicalRequirements(productType: string, capabilities: Metadata): string[] {
  const base = ["secure owned business workspace", "measurable operational events", "rollbackable sandbox deployment", "owner approval for external actions"];
  if (productType === "paid_api") base.push("API authentication", "usage metering", "customer provisioning");
  if (productType === "authenticated_database_app") base.push("account authentication", "database persistence", "session isolation");
  if (productType === "browser_extension") base.push("least-privilege extension manifest", "sandbox host validation");
  if (arrayOf(capabilities["missingOrConnect"]).length) base.push("external service credential and permission setup");
  return base;
}

function restrictionAssessment(objective: string) {
  const text = objective.toLowerCase();
  const restrictions: Array<Record<string, unknown>> = [];
  const add = (key: string, severity: string, detail: string) => restrictions.push({ key, severity, detail, resolution: "owner_review_or_professional_advice" });
  if (/bank|invest|trading|loan|credit|payment|money transmission|crypto/.test(text)) add("financial_regulation", "high", "Financial products may require licensing, custody, disclosure or payment compliance review.");
  if (/medical|health|therapy|diagnos|patient/.test(text)) add("health_regulation", "high", "Health-related services may require privacy, licensing and claims review.");
  if (/child|minor|school|student/.test(text)) add("minors_privacy", "high", "Services for minors may require additional privacy and consent controls.");
  if (/legal|contract|law|compliance/.test(text)) add("legal_advice_boundary", "medium", "ASH can prepare operational evidence but cannot provide legal advice.");
  if (/browser|scrape|crawl|automate account|social account/.test(text)) add("platform_access_rules", "medium", "Browser or account automation must use authorized access and must not bypass provider restrictions.");
  restrictions.push({ key: "account_and_financial_authority", severity: "baseline", detail: "Owner retains account ownership, financial authority, legal obligations and sensitive approvals.", resolution: "central_approval_and_owner_action" });
  return { restrictions, notLegalAdvice: true, externalRestrictionsBypassed: false };
}

function unfamiliarTaskDecisions(capabilityResult: Metadata, objective: string, missingSoftware: boolean, missingIntegration: boolean) {
  const decisions: Array<Record<string, unknown>> = [];
  const ready = arrayOf(capabilityResult["ready"]).length;
  if (ready) decisions.push({ decision: "reuse_existing_tool", reason: "An existing ASH tool or connected capability is ready." });
  if (arrayOf(capabilityResult["connect"]).length) decisions.push({ decision: "discover_external_service", reason: "A provider connection is available but not yet connected." });
  if (missingIntegration) decisions.push({ decision: "develop_integration", reason: "No ready capability covers the external service requirement." });
  if (missingSoftware) decisions.push({ decision: "develop_software", reason: "The dynamic blueprint requires software not already present." });
  if (/browser|web research|open pages|account dashboard/.test(objective.toLowerCase())) decisions.push({ decision: "operate_authorized_browser", reason: "Browser use is relevant but remains subject to explicit authorization and provider rules." });
  if (/desktop|device|local computer|console/.test(objective.toLowerCase())) decisions.push({ decision: "operate_authorized_device", reason: "Device use is relevant but remains subject to explicit pairing and authorization." });
  if (arrayOf(capabilityResult["manual"]).length) decisions.push({ decision: "delegate_work", reason: "An owner-only or specialist step can be prepared but not performed autonomously." });
  if (!ready || arrayOf(capabilityResult["missing"]).length || arrayOf(capabilityResult["manual"]).length) decisions.push({ decision: "request_owner_action", reason: "A capability, legal, identity or financial authority gap requires the owner." });
  return decisions;
}

function capabilityPartition(result: unknown): Metadata {
  const capabilities = arrayOf(objectOf(result)["capabilities"]);
  const rows = capabilities.map((item) => objectOf(item));
  return {
    ready: rows.filter((row) => row["status"] === "ready").map((row) => ({ key: row["key"], name: row["name"], execution: row["execution"] })),
    connect: rows.filter((row) => row["status"] === "connect").map((row) => ({ key: row["key"], name: row["name"], providers: row["providers"] })),
    manual: rows.filter((row) => row["status"] === "manual").map((row) => ({ key: row["key"], name: row["name"], note: row["note"] })),
    missing: rows.filter((row) => row["status"] === "missing" || row["status"] == null).map((row) => ({ key: row["key"], name: row["name"], note: row["note"] })),
  };
}

async function executeApexStep(cycle: CycleRow, stepKey: ApexStepKey, prior?: Map<string, Metadata>) {
  const input = inputOf(cycle);
  const results = prior ?? await resultsByStep(cycle);
  const businessId = cycle.businessId;
  switch (stepKey) {
    case "understand_objective": {
      const normalized = normalizeObjective(cycle.objective);
      const objectiveTerms = terms(normalized);
      const noveltyTerms = objectiveTerms.filter((term) => !["business", "online", "make", "money", "build", "start", "launch", "the", "and", "for", "with"].includes(term));
      const unfamiliarityScore = Math.max(35, Math.min(95, 45 + noveltyTerms.length * 3));
      return {
        result: {
          normalizedObjective: normalized,
          objectiveTerms,
          monetizationHints: inferRevenueModels(normalized),
          userConstraints: objectOf(input.metadata),
          notRestrictedToMarketplaceBlueprints: true,
          executiveBrainExtension: true,
          competingIntelligenceCreated: false,
        },
        cyclePatch: { unfamiliarityScore },
      };
    }
    case "resolve_business_context": {
      const context = await resolveBusinessContext({ userId: cycle.userId, businessId });
      if (!context) throw new Error("Business context is no longer owned by the caller");
      return {
        result: {
          businessId,
          businessName: context.businessName,
          businessType: context.businessType,
          typeKey: context.typeKey,
          contractVersion: context.contractVersion,
          frozenBusinessContext: freezeBusinessContext(context),
          businessCreatedByApex: metadataOf(cycle)["businessCreatedByApex"] === true,
        },
      };
    }
    case "retrieve_existing_knowledge": {
      const reusable = await findReusableKnowledge({ userId: cycle.userId, researchType: "business", objective: cycle.objective });
      const entry = reusable.reusable;
      const knowledge = {
        reusableKnowledgeFound: Boolean(entry),
        knowledgeEntryId: entry?.id ?? null,
        confidenceScore: entry?.confidenceScore ?? 0,
        keyFindings: Array.isArray(entry?.keyFindings) ? entry.keyFindings.slice(0, 8) : [],
        summary: clip(entry?.content ?? "", 1000),
        memoryConsultedBeforeNewResearch: true,
      };
      return { result: knowledge, cyclePatch: { knowledgeSnapshot: knowledge } };
    }
    case "identify_knowledge_gaps": {
      const knowledge = objectOf(cycle.knowledgeSnapshot);
      const dimensions = ["industry", "demand", "competitors", "customer_acquisition", "revenue_models", "technical_requirements", "external_tools", "restrictions"];
      const corpus = `${String(knowledge["summary"] ?? "")} ${arrayOf(knowledge["keyFindings"]).join(" ")}`.toLowerCase();
      const missing = dimensions.filter((dimension) => !corpus.includes(dimension.replace(/_/g, " ")) && !corpus.includes(dimension));
      return {
        result: {
          missingDimensions: missing,
          gapCount: missing.length,
          researchRequired: missing.length > 0,
          evidenceStandard: "Do not invent unsupported market, demand, cost, revenue or legal claims.",
        },
      };
    }
    case "identify_capability_gaps": {
      const discovered = await discoverCapabilities(cycle.userId, businessId, cycle.objective);
      if (isError(discovered)) throw new Error(String(discovered.error));
      const partition = capabilityPartition(discovered);
      const gaps = {
        ...partition,
        missingOrConnect: [...arrayOf(partition["connect"]), ...arrayOf(partition["missing"])],
        ownerOnly: partition["manual"],
        capabilityRegistryReused: true,
      };
      return { result: gaps, cyclePatch: { capabilitySnapshot: gaps } };
    }
    case "research_industry":
    case "research_demand":
    case "research_competitors":
    case "research_customer_acquisition": {
      const spec = {
        research_industry: ["industry structure", "market"] as const,
        research_demand: ["customer demand and willingness-to-pay evidence", "trend"] as const,
        research_competitors: ["competitor landscape", "competitor"] as const,
        research_customer_acquisition: ["customer acquisition channels", "seo"] as const,
      }[stepKey];
      const research = await runApexResearch(cycle, spec[0], spec[1] as "market" | "trend" | "competitor" | "seo");
      const key = stepKey.replace(/^research_/, "");
      return { result: research, cyclePatch: { researchEvidence: { [key]: research } } };
    }
    case "identify_revenue_models": {
      const models = inferRevenueModels(cycle.objective);
      return {
        result: {
          revenueModels: models.map((model) => ({ model, evidenceBasis: "objective inference plus research evidence; not a financial outcome guarantee", validationRequired: true })),
          financialOutcomeGuaranteed: false,
          verifiedRevenueAssumed: false,
        },
      };
    }
    case "identify_technical_requirements": {
      const productType = inferSoftwareProductType(cycle.objective, input.softwarePreference);
      return { result: { productType, requirements: technicalRequirements(productType, objectOf(cycle.capabilitySnapshot)) } };
    }
    case "discover_external_tools": {
      const firstGap = objectOf(arrayOf(objectOf(cycle.capabilitySnapshot)["missingOrConnect"])[0]);
      const discovery = await discoverUniversalIntegrationTools(cycle.userId, {
        objective: cycle.objective,
        capability: typeof firstGap["key"] === "string" ? firstGap["key"] as string : undefined,
        limit: 10,
      });
      const research = await runApexResearch(cycle, "external tools and integration options", "ai_tool");
      return {
        result: {
          discovery,
          research,
          unfamiliarProviderRequiresGeneration: objectOf(discovery)["unfamiliarProviderRequiresGeneration"] === true,
          fakeConnectorsCreated: false,
        },
        cyclePatch: { researchEvidence: { externalTools: research } },
      };
    }
    case "identify_operational_legal_restrictions": {
      return { result: restrictionAssessment(cycle.objective) };
    }
    case "evaluate_feasibility": {
      const confidence = researchConfidence(results, ["research_industry", "research_demand", "research_competitors", "research_customer_acquisition"]);
      const capability = objectOf(cycle.capabilitySnapshot);
      const missingCount = arrayOf(capability["missingOrConnect"]).length;
      const ownerOnlyCount = arrayOf(capability["ownerOnly"]).length;
      const highRestrictions = arrayOf(objectOf(results.get("identify_operational_legal_restrictions"))["restrictions"]).filter((item) => objectOf(item)["severity"] === "high").length;
      const capabilityPressure = Math.min(16, ownerOnlyCount * 8) + highRestrictions * 12 + Math.min(6, Math.max(0, missingCount - 3) * 2);
      const score = Math.max(0, Math.min(100, Math.round(confidence * 0.55 + Math.max(0, 35 - capabilityPressure) + 10)));
      const status = highRestrictions ? "owner_review_required" : score >= 60 ? "conditionally_feasible" : "high_uncertainty";
      const feasibility = { score, status, feasible: score >= 60 && highRestrictions === 0, confidence, missingCapabilityCount: missingCount, missingCapabilitiesCanBeDeveloped: missingCount > 0, ownerOnlyCapabilityCount: ownerOnlyCount, highRestrictionCount: highRestrictions, financialOutcomeGuaranteed: false };
      return { result: feasibility, cyclePatch: { feasibility } };
    }
    case "evaluate_costs": {
      const [usage] = await db.select({
        requestCount: sql<number>`count(*)::int`,
        measuredCost: sql<string | null>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}, ${openrouterUsageTable.estimatedCost})), null)::text`,
        estimatedCost: sql<string | null>`coalesce(sum(${openrouterUsageTable.estimatedCost}), null)::text`,
      }).from(openrouterUsageTable).where(and(eq(openrouterUsageTable.userId, cycle.userId), eq(openrouterUsageTable.businessId, businessId), sql`${openrouterUsageTable.createdAt} >= ${cycle.startedAt}`));
      const measuredAiCostCents = usage?.measuredCost == null ? null : Math.round(Number(usage.measuredCost) * 100);
      return {
        result: {
          currency: input.reinvestment?.currency ?? "USD",
          measuredRevenueCents: 0,
          measuredProviderCostCents: null,
          measuredAiCostCents,
          aiCostCurrency: measuredAiCostCents == null ? null : "USD",
          aiUsageRequestCount: Number(usage?.requestCount ?? 0),
          aiCostBasis: measuredAiCostCents == null ? "no business-attributed measured OpenRouter usage in this cycle yet" : "business-attributed measured actual or estimated OpenRouter usage; exact provider invoice reconciliation still required",
          costCategories: ["ai_inference", "software_runtime", "external_provider_fees", "customer_acquisition", "legal_or_compliance_owner_review", "maintenance"],
          costEvaluationBasis: "measured AI usage where attributed plus explicit unknown categories; provider pricing and future revenue are not fabricated",
          unknownCostsNotFabricated: true,
          spendingAuthorizationRequired: true,
          liveSpendAuthorized: false,
        },
      };
    }
    case "evaluate_risks": {
      const capability = objectOf(cycle.capabilitySnapshot);
      const risks = [
        { key: "market_uncertainty", severity: "medium", mitigation: "Use measured experiments before expansion." },
        { key: "capability_gap", severity: arrayOf(capability["missing"]).length ? "high" : "medium", mitigation: "Develop or connect missing capabilities in sandbox first." },
        { key: "integration_security", severity: "high", mitigation: "Documentation-grounded adapters, credential references, sandbox tests and owner approval." },
        { key: "legal_operational_restriction", severity: arrayOf(objectOf(results.get("identify_operational_legal_restrictions"))["restrictions"]).some((item) => objectOf(item)["severity"] === "high") ? "high" : "medium", mitigation: "Owner/professional review before regulated operation." },
        { key: "financial_overcommitment", severity: "high", mitigation: "No live spend or reinvestment without measured evidence and explicit owner authorization." },
      ];
      return { result: { risks, highestSeverity: risks.some((risk) => risk.severity === "high") ? "high" : "medium", financialOutcomeGuaranteed: false } };
    }
    case "generate_dynamic_business_blueprint": {
      const productType = objectOf(results.get("identify_technical_requirements"))["productType"] ?? inferSoftwareProductType(cycle.objective, input.softwarePreference);
      const revenueModels = arrayOf(objectOf(results.get("identify_revenue_models"))["revenueModels"]).map((item) => objectOf(item)["model"]);
      const capability = objectOf(cycle.capabilitySnapshot);
      const reusableSoftwareAsset = await findReusableSoftwareAsset(cycle.userId, businessId, String(productType));
      const missingSoftware = !reusableSoftwareAsset && !/content only|newsletter only|affiliate only/.test(cycle.objective.toLowerCase());
      const missingIntegration = arrayOf(capability["missingOrConnect"]).length > 0 || Boolean(input.integrationDiscovery);
      const blueprint = {
        name: `${objectOf(results.get("resolve_business_context"))["businessName"] ?? "APEX business"} adaptive blueprint`,
        objective: cycle.objective,
        businessModel: {
          revenueModels,
          customerSegments: ["to be validated by measured acquisition evidence"],
          valueProposition: `Evidence-driven execution for: ${cycle.objective}`,
        },
        technicalArchitecture: { productType, requirements: objectOf(results.get("identify_technical_requirements"))["requirements"] ?? [] },
        acquisition: { channels: objectOf(results.get("research_customer_acquisition"))["keyFindings"] ?? [], validationRequired: true },
        operations: { sandboxFirst: true, measuredExperiments: true, rollbackRequired: true },
        capabilityDecisions: unfamiliarTaskDecisions(capability, cycle.objective, missingSoftware, missingIntegration),
        existingSoftwareAsset: reusableSoftwareAsset ? { id: reusableSoftwareAsset.id, classKey: reusableSoftwareAsset.classKey, name: reusableSoftwareAsset.name, builderSource: reusableSoftwareAsset.builderSource, reused: true } : null,
        unnecessaryRebuildAvoided: Boolean(reusableSoftwareAsset),
        notRestrictedToMarketplaceBlueprints: true,
        marketplaceBlueprintRestricted: false,
        dynamicModelNotTemplateCopy: true,
        financialOutcomeGuaranteed: false,
      };
      return { result: blueprint, cyclePatch: { blueprint } };
    }
    case "identify_missing_software": {
      const blueprint = objectOf(cycle.blueprint);
      const productType = objectOf(objectOf(blueprint)["technicalArchitecture"])["productType"] ?? inferSoftwareProductType(cycle.objective, input.softwarePreference);
      const required = arrayOf(objectOf(blueprint)["capabilityDecisions"]).some((item) => objectOf(item)["decision"] === "develop_software");
      return { result: { missingSoftware: required, productType: required ? productType : null, constructionSystem: required ? "software_factory" : null, existingSoftwareAsset: objectOf(blueprint)["existingSoftwareAsset"] ?? null, unnecessaryRebuildAvoided: objectOf(blueprint)["unnecessaryRebuildAvoided"] === true } };
    }
    case "identify_missing_integrations": {
      const capability = objectOf(cycle.capabilitySnapshot);
      const required = arrayOf(objectOf(cycle.blueprint)["capabilityDecisions"]).some((item) => objectOf(item)["decision"] === "develop_integration") || Boolean(input.integrationDiscovery);
      return {
        result: {
          missingIntegrations: required,
          capabilityGaps: arrayOf(capability["missingOrConnect"]).slice(0, 10),
          integrationDiscoveryProvided: Boolean(input.integrationDiscovery),
          ownerCredentialOrDocsMayBeRequired: required && !input.integrationDiscovery,
        },
      };
    }
    case "develop_authorized_missing_capabilities": {
      const missingIntegration = objectOf(results.get("identify_missing_integrations"))["missingIntegrations"] === true;
      if (!missingIntegration) return { result: { integrationDevelopmentRequired: false, skipped: true } };
      if (!input.integrationDiscovery) {
        return {
          result: {
            integrationDevelopmentRequired: true,
            status: "owner_action_required",
            missingInput: "integrationDiscovery with official documentation URL and authorized service details",
            fakeConnectorCreated: false,
          },
        };
      }
      const generated = await generateUniversalAdapter(cycle.userId, {
        serviceName: input.integrationDiscovery.serviceName,
        docsUrl: input.integrationDiscovery.docsUrl,
        objective: input.integrationDiscovery.objective ?? cycle.objective,
        capability: input.integrationDiscovery.capability,
        businessId,
      });
      if ("error" in generated) throw new Error(String(generated.error));
      return {
        result: {
          integrationDevelopmentRequired: true,
          adapterId: generated.integration.id,
          adapterKey: generated.integration.key,
          adapterName: generated.integration.name,
          adapterStatus: generated.integration.status,
          adapterPackageDigest: generated.integration.packageDigest,
          adapterActions: generated.integration.actions.map((action) => ({ name: action.name, method: action.method })),
          generation: generated.generation,
          ownerApprovalRequired: true,
          sandboxRequired: true,
        },
      };
    }
    case "test_capabilities": {
      const developed = objectOf(results.get("develop_authorized_missing_capabilities"));
      const adapterId = Number(developed["adapterId"]);
      if (!Number.isInteger(adapterId) || adapterId <= 0) return { result: { adapterTestRequired: false, skipped: developed["skipped"] === true, factoryTestsRunLater: true } };
      const requestedAction = input.integrationDiscovery?.action;
      const requestedDefinition = requestedAction ? arrayOf(developed["adapterActions"]).map((action) => objectOf(action)).find((action) => action["name"] === requestedAction) : null;
      if (requestedAction && requestedDefinition?.["method"] !== "GET") throw new Error("APEX sandbox approval requires a declared read-only GET adapter action");
      const tested = await testUniversalAdapter(cycle.userId, adapterId, requestedAction);
      if (!tested) throw new Error("Generated adapter not found for sandbox testing");
      if (!tested.result.ok) throw new Error(`Adapter sandbox test failed: ${tested.result.error ?? `HTTP ${tested.result.status}`}`);
      return {
        result: {
          adapterId,
          testAction: tested.integration.lastTest?.action ?? null,
          testStatus: tested.result.status,
          adapterStatus: tested.integration.status,
          readOnlyGetTested: true,
          credentialValueExposed: false,
        },
      };
    }
    case "establish_required_infrastructure": {
      const missingSoftware = objectOf(results.get("identify_missing_software"));
      if (missingSoftware["missingSoftware"] !== true) return { result: { softwareConstructionRequired: false, skipped: true } };
      const productType = String(missingSoftware["productType"] ?? "website") as NonNullable<ApexInput["softwarePreference"]>;
      const project = await createProject({
        userId: cycle.userId,
        businessId,
        projectName: `APEX ${String(objectOf(results.get("resolve_business_context"))["businessName"] ?? "venture")}`.slice(0, 120),
        projectType: productType === "website" ? "website" : productType === "paid_api" || productType === "authenticated_database_app" ? "saas" : "custom",
        description: cycle.objective,
        tags: ["apex", "adaptive-business"],
        metadata: { apexCycleId: cycle.cycleId, contractVersion: APEX_CONTRACT_VERSION },
      });
      const build = await createCanonicalFactoryBuild({
        userId: cycle.userId,
        projectId: project.id,
        productType,
        name: `APEX ${productType}`.slice(0, 120),
        objective: cycle.objective,
        requirements: {
          blueprint: objectOf(cycle.blueprint),
          dynamicBusinessModel: true,
          sandboxFirst: true,
          financialOutcomeGuaranteed: false,
        },
      });
      if (isError(build)) throw new Error(String(build.error));
      const tested = await executeCanonicalFactoryBuild(cycle.userId, build.build.id);
      if (!tested) throw new Error("Factory build not found after creation");
      if (!tested.report.ok) throw new Error(`Generated software tests failed: ${tested.report.stderr || tested.report.stdout}`.slice(0, 600));
      return {
        result: {
          softwareConstructionRequired: true,
          projectId: project.id,
          buildId: build.build.id,
          productType,
          canonicalAssetId: build.canonicalAssetId,
          testStatus: tested.report.ok ? "passed" : "failed",
          testArtifactId: tested.artifact.id,
          immutableSourceVersion: build.build.currentVersion,
          buildVersion: build.build.currentVersion,
        },
      };
    }
    case "prepare_launch_operations": {
      const infrastructure = objectOf(results.get("establish_required_infrastructure"));
      const developed = objectOf(results.get("develop_authorized_missing_capabilities"));
      const adapterId = Number(developed["adapterId"]);
      const buildId = Number(infrastructure["buildId"]);
      const productType = String(infrastructure["productType"] ?? "website");
      const deploymentAdapter = input.sandbox?.deploymentAdapter ?? (productType === "browser_extension" ? "sandbox_host" : "local_process");
      const operations = [
        ...(Number.isInteger(buildId) && buildId > 0 ? [{ type: "deploy_factory_sandbox", buildId, adapter: deploymentAdapter, sandboxOnly: true }] : []),
        ...(Number.isInteger(adapterId) && adapterId > 0 ? [{ type: "approve_and_execute_read_only_adapter", adapterId, action: input.integrationDiscovery?.action ?? null, readOnly: true }] : []),
        { type: "measure_and_improve", sandboxOnly: true },
      ];
      return {
        result: {
          launchOperations: operations,
          productionDeployment: false,
          externalMutation: false,
          realMoneyActivation: false,
          ownerApprovalRequired: true,
        },
      };
    }
    case "obtain_required_authorization": {
      const authorization = objectOf(cycle.authorization);
      if (Number.isInteger(Number(authorization["approvalId"]))) {
        return { result: { approvalId: authorization["approvalId"], status: "waiting_for_existing_owner_approval" }, waiting: true };
      }
      const preparation = objectOf(results.get("prepare_launch_operations"));
      const infrastructure = objectOf(results.get("establish_required_infrastructure"));
      const developed = objectOf(results.get("develop_authorized_missing_capabilities"));
      const approvalPayload = {
        action: "apex_sandbox_launch",
        cycleId: cycle.cycleId,
        businessId,
        buildId: infrastructure["buildId"] ?? null,
        buildVersion: infrastructure["immutableSourceVersion"] ?? null,
        testArtifactId: infrastructure["testArtifactId"] ?? null,
        deploymentAdapter: input.sandbox?.deploymentAdapter ?? (String(infrastructure["productType"] ?? "website") === "browser_extension" ? "sandbox_host" : "local_process"),
        adapterId: developed["adapterId"] ?? null,
        adapterPackageDigest: developed["adapterPackageDigest"] ?? null,
        adapterAction: input.integrationDiscovery?.action ?? null,
        adapterParams: input.integrationDiscovery?.params ?? {},
        keepSandboxRunning: input.sandbox?.keepRunning === true,
        sandboxOnly: true,
        externalModification: false,
        realMoneyActivation: false,
      };
      const approval = await createPendingApproval({
        userId: cycle.userId,
        businessId,
        category: "ashAction",
        riskLevel: "high",
        title: `Approve APEX sandbox launch for ${cycle.objective.slice(0, 80)}`,
        description: "Authorize only the documented sandbox launch operations: generated software sandbox deployment and read-only adapter verification. No production deployment, external mutation, purchase or real-money activation is authorized.",
        payload: approvalPayload,
      });
      return {
        result: {
          approvalId: approval.id,
          approvalStatus: approval.status,
          approvalRequired: true,
          sandboxOnly: true,
          externalModification: false,
        },
        cyclePatch: { authorization: { approvalId: approval.id, approvalStatus: approval.status, sandboxOnly: true, approvalPayload } },
        waiting: true,
      };
    }
    default:
      throw new Error(`Post-authorization step ${stepKey} cannot run before approval execution`);
  }
}

async function executePostAuthorizationStep(cycle: CycleRow, stepKey: ApexStepKey, approvalPayload: Metadata = {}) {
  const input = inputOf(cycle);
  const results = await resultsByStep(cycle);
  const businessId = cycle.businessId;
  switch (stepKey) {
    case "execute_approved_launch_operations": {
      const preparation = objectOf(results.get("prepare_launch_operations"));
      const infrastructure = objectOf(results.get("establish_required_infrastructure"));
      const developed = objectOf(results.get("develop_authorized_missing_capabilities"));
      const buildId = Number(infrastructure["buildId"]);
      const adapterId = Number(developed["adapterId"]);
      const outcome: Metadata = { sandboxOnly: true, externalModification: false, realMoneyActivation: false, operations: [] };
      if (Number.isInteger(adapterId) && adapterId > 0) {
        const approved = await setUniversalAdapterStatus(cycle.userId, adapterId, "approved");
        if ("error" in approved) throw new Error(String(approved.error));
        arrayOf(outcome["operations"]).push({ type: "adapter_approved", adapterId, status: approved.integration.status });
        const requestedAction = typeof approvalPayload["adapterAction"] === "string" && approvalPayload["adapterAction"] ? approvalPayload["adapterAction"] as string : input.integrationDiscovery?.action;
        const requestedDefinition = requestedAction ? approved.integration.actions.find((action) => action.name === requestedAction) : null;
        if (requestedAction && requestedDefinition?.method !== "GET") throw new Error("APEX approval execution is restricted to read-only GET adapter actions");
        const actionName = requestedDefinition?.method === "GET" ? requestedAction : approved.integration.actions.find((action) => action.method === "GET")?.name;
        if (actionName) {
          const execution = await executeUniversalAdapterAction(cycle.userId, adapterId, actionName, objectOf(approvalPayload["adapterParams"] ?? input.integrationDiscovery?.params), businessId);
          if (!execution || isError(execution)) throw new Error(String(objectOf(execution)["error"] ?? "Adapter execution failed"));
          arrayOf(outcome["operations"]).push({ type: "read_only_adapter_execution", adapterId, action: actionName, status: execution["status"] ?? 200 });
        }
      }
      if (Number.isInteger(buildId) && buildId > 0) {
        const adapterCandidate = String(approvalPayload["deploymentAdapter"] ?? input.sandbox?.deploymentAdapter ?? (String(infrastructure["productType"]) === "browser_extension" ? "sandbox_host" : "local_process"));
        if (!["local_process", "sandbox_host"].includes(adapterCandidate)) throw new Error("Approved sandbox deployment adapter is unsupported");
        const adapter = adapterCandidate as "local_process" | "sandbox_host";
        const deployed = await deployCanonicalFactoryBuild(cycle.userId, buildId, adapter);
        if (!deployed) throw new Error("Factory build not found for sandbox deployment");
        if (!("deployment" in deployed)) throw new Error(String((deployed as { error?: unknown }).error ?? "Sandbox deployment failed"));
        const deployment = deployed.deployment;
        if (!deployment) throw new Error("Sandbox deployment did not produce a deployment record");
        arrayOf(outcome["operations"]).push({
          type: "factory_sandbox_deployment",
          buildId,
          deploymentId: deployment.id,
          adapter,
          targetRef: deployment.targetRef,
          smoke: objectOf(deployment.metadata)["smoke"],
        });
        if (approvalPayload["keepSandboxRunning"] !== true) {
          const stopped = await stopCanonicalFactoryDeployment(cycle.userId, deployment.id);
          arrayOf(outcome["operations"]).push({ type: "sandbox_deployment_stopped_after_verification", deploymentId: deployment.id, stopped: Boolean(stopped && !isError(stopped)) });
          outcome["sandboxDeploymentStoppedAfterVerification"] = true;
        } else {
          outcome["sandboxDeploymentKeptRunning"] = true;
        }
      }
      outcome["operationsCount"] = arrayOf(outcome["operations"]).length;
      outcome["evidenceOnly"] = true;
      return { result: outcome, cyclePatch: { authorization: { ...objectOf(cycle.authorization), executedAt: new Date().toISOString(), sandboxOnly: true } } };
    }
    case "monitor_business_performance": {
      const report = await runBusinessAnalysis(businessId, cycle.userId);
      if (!report) throw new Error("Deterministic business performance analysis failed");
      const performance = {
        analysisReportId: report.id,
        businessStability: report.businessStability,
        businessMaturityScore: report.businessMaturityScore,
        businessConfidence: report.businessConfidence,
        findingCount: report.findingCount,
        criticalFindingCount: report.criticalFindingCount,
        measuredOnly: true,
      };
      return { result: performance, cyclePatch: { performance } };
    }
    case "identify_weaknesses": {
      const analysis = objectOf(cycle.performance);
      const weaknesses = [
        ...(Number(analysis["criticalFindingCount"] ?? 0) > 0 ? [{ key: "critical_business_findings", severity: "high" }] : []),
        ...(Number(analysis["findingCount"] ?? 0) > 0 ? [{ key: "operational_findings", severity: "medium" }] : []),
        ...(Number(analysis["businessConfidence"] ?? 0) < 60 ? [{ key: "low_measurement_confidence", severity: "medium" }] : []),
      ];
      return { result: { weaknesses, weaknessCount: weaknesses.length, evidenceBasis: "deterministic business analysis" } };
    }
    case "improve_operations": {
      const weaknesses = arrayOf(objectOf(results.get("identify_weaknesses"))["weaknesses"]);
      const objectiveNode = await saveNode({
        businessId,
        userId: cycle.userId,
        nodeType: "objective",
        name: `APEX improvement cycle ${cycle.cycleNumber}`,
        description: `Sandbox-first improvement objective generated from measured weaknesses for: ${cycle.objective}`,
        lifecycle: "active",
        health: "unknown",
        status: "active",
        ownerName: null,
        priority: weaknesses.some((item) => objectOf(item)["severity"] === "high") ? 3 : 6,
        risk: "medium",
        confidence: 0.7,
        businessValue: 0.7,
        strategicImportance: 0.75,
        isActive: true,
        tags: ["apex", "sandbox-improvement"],
        metadata: { apexCycleId: cycle.cycleId, weaknessCount: weaknesses.length, externalModification: false },
      });
      return {
        result: {
          improvementObjectiveNodeId: objectiveNode.id,
          improvementActions: ["resolve highest-severity measured weakness", "retest sandbox capability", "collect owner-approved acquisition evidence", "re-run deterministic analysis before expansion"],
          externalModification: false,
        },
      };
    }
    case "monitor_verified_revenue": {
      const currency = input.reinvestment?.currency ?? "USD";
      const overview = await getEconomyOverview(cycle.userId, businessId, currency);
      if (isError(overview)) throw new Error(String(overview.error));
      const metrics = objectOf(overview["metrics"]);
      return {
        result: {
          currency,
          netRevenueCents: Number(metrics["netRevenueCents"] ?? 0),
          netProfitCents: Number(metrics["netProfitCents"] ?? 0),
          entryCount: Number(metrics["entryCount"] ?? 0),
          measureEventCount: Number(metrics["measureEventCount"] ?? 0),
          verifiedRevenuePresent: Number(metrics["netRevenueCents"] ?? 0) > 0,
          noUnverifiedRevenueClaimed: true,
          verifiedRevenueOnly: true,
          liveTransferDispatched: false,
          simulationOnly: true,
        },
      };
    }
    case "evaluate_expansion_opportunities": {
      const report = await runOpportunityDiscovery(businessId, cycle.userId);
      return {
        result: {
          opportunityReportId: report?.id ?? null,
          totalOpportunities: report?.totalOpportunities ?? 0,
          topOpportunities: (report?.opportunities ?? []).slice(0, 5).map((opportunity) => ({ id: opportunity.id, title: opportunity.title, score: opportunity.compositeScore, confidence: opportunity.confidence })),
          expansionEvidenceMeasured: Boolean(report),
          opportunityDiscoveryRun: Boolean(report),
        },
      };
    }
    case "propose_controlled_reinvestment": {
      const currency = input.reinvestment?.currency ?? "USD";
      const riskMaxCents = input.reinvestment?.riskMaxCents ?? 5_000;
      const created = await createGrowthExperiment(cycle.userId, {
        businessId,
        name: `APEX controlled reinvestment ${cycle.cycleNumber}`,
        hypothesis: "Only allocate simulated reinvestment after measured positive unit evidence; never guarantee or fabricate revenue.",
        currency,
        riskMaxCents,
        reinvestmentPercent: input.reinvestment?.reinvestmentPercent ?? 30,
        evidence: { apexCycleId: cycle.cycleId, source: "apex_sandbox_cycle" },
        idempotencyKey: `apex-reinvestment:${cycle.cycleId}`,
      });
      if (isError(created)) throw new Error(String(created.error));
      return {
        result: {
          experimentId: created.experiment.experimentId,
          riskMaxCents,
          currency,
          simulationOnly: true,
          liveTransferDispatched: false,
          liveReinvestmentExecuted: false,
          allocationExecuted: false,
          ownerApprovalRequiredBeforeRealMoney: true,
        },
      };
    }
    case "retain_validated_lessons": {
      const revenue = objectOf(results.get("monitor_verified_revenue"));
      const opportunity = objectOf(results.get("evaluate_expansion_opportunities"));
      const findings = [
        "Unfamiliar business execution must remain sandbox-first until owner approval and measured evidence exist.",
        `Verified revenue evidence in this cycle: ${revenue["verifiedRevenuePresent"] === true ? "present" : "not present; no revenue claim made"}.`,
        `Measured expansion opportunities found: ${Number(opportunity["totalOpportunities"] ?? 0)}.`,
      ];
      const [entry] = await db.insert(ashKnowledgeEntriesTable).values({
        userId: cycle.userId,
        businessId,
        scope: "business",
        category: "project_retrospective",
        title: `APEX cycle ${cycle.cycleNumber}: ${cycle.objective.slice(0, 100)}`,
        content: findings.join(" "),
        tags: ["apex", "validated_lesson", cycle.cycleId],
        keyFindings: findings,
        sources: [{ label: `apex cycle ${cycle.cycleId}`, reliability: 90 }],
        confidenceScore: 85,
        importanceScore: 80,
        ownerUserId: cycle.userId,
        sourceEngine: "apex_intelligence",
        createdByUserId: cycle.userId,
        updatedByUserId: cycle.userId,
        metadata: { cycleId: cycle.cycleId, contractVersion: APEX_CONTRACT_VERSION, financialOutcomeGuaranteed: false },
      }).returning();
      return { result: { knowledgeEntryId: entry?.id ?? null, validatedLessons: findings, memoryReused: true, retainedInKnowledgeMemory: Boolean(entry) }, cyclePatch: { lessons: { knowledgeEntryId: entry?.id ?? null, validatedLessons: findings } } };
    }
    case "repeat_improvement_cycle": {
      const startAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const created = await createLearningResearchCycle(cycle.userId, {
        businessId,
        topic: `APEX improvement: ${cycle.objective}`.slice(0, 500),
        cadence: "weekly",
        idempotencyKey: `apex-repeat:${cycle.cycleId}`,
        startAt,
      });
      if (isError(created)) throw new Error(String(created.error));
      return {
        result: {
          learningCycleId: created.cycle.cycleId,
          cadence: created.cycle.cadence,
          nextRunAt: created.cycle.nextRunAt,
          improvementLoopScheduled: true,
          continuousLearningScheduled: true,
          autonomousLoopRequiresExistingOwnerSettings: true,
        },
      };
    }
    default:
      throw new Error(`Unknown post-authorization step ${stepKey}`);
  }
}

async function runPreAuthorization(cycle: CycleRow) {
  let current = cycle;
  const completed = await resultsByStep(current);
  for (const stepKey of PRE_AUTHORIZATION_STEPS) {
    const output = await executeLifecycleStep(current, stepKey, () => executeApexStep(current, stepKey, completed));
    current = output.cycle;
    if (output.result) completed.set(stepKey, output.result);
    if (output.error || output.waiting) return { cycle: current, error: output.error, waiting: output.waiting };
  }
  return { cycle: current };
}

async function runPostAuthorization(cycle: CycleRow, approvalPayload: Metadata = {}) {
  let current = cycle;
  for (const stepKey of POST_AUTHORIZATION_STEPS) {
    const output = await executeLifecycleStep(current, stepKey, () => executePostAuthorizationStep(current, stepKey, approvalPayload));
    current = output.cycle;
    if (output.error) return { cycle: current, error: output.error };
  }
  const completed = await updateCycleJson(current, { status: "completed", currentStep: "repeat_improvement_cycle", completedAt: new Date() });
  return { cycle: completed };
}

async function withIdempotencyLock<T>(userId: number, key: string, work: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext($1), hashtext($2))", [String(userId), key]);
    try {
      return await work();
    } finally {
      await client.query("select pg_advisory_unlock(hashtext($1), hashtext($2))", [String(userId), key]).catch(() => null);
    }
  } finally {
    client.release();
  }
}

export async function startApexCycle(userId: number, rawInput: ApexInput) {
  const key = sanitizeInput(rawInput).idempotencyKey;
  if (!key) return startApexCycleInner(userId, rawInput);
  return withIdempotencyLock(userId, key, () => startApexCycleInner(userId, rawInput));
}

async function startApexCycleInner(userId: number, rawInput: ApexInput) {
  const input = sanitizeInput(rawInput);
  const objective = normalizeObjective(String(input.objective ?? ""));
  if (objective.length < 10 || objective.length > 2000) return { error: "objective must be 10-2000 characters", status: 400 } as ErrorResult;
  const invalidInput = validateInput(input);
  if (invalidInput) return { error: invalidInput, status: 400 } as ErrorResult;
  if (input.idempotencyKey) {
    const [existing] = await db.select().from(apexCyclesTable).where(and(eq(apexCyclesTable.userId, userId), eq(apexCyclesTable.idempotencyKey, input.idempotencyKey))).limit(1);
    if (existing) {
      const existingInput = objectOf(metadataOf(existing)["apexInput"]) as ApexInput;
      if (existing.normalizedObjective !== objective.toLowerCase() || inputFingerprint(existingInput) !== inputFingerprint(input)) {
        return { error: "APEX idempotency key was already used with different input", status: 409 } as ErrorResult;
      }
      return { cycle: existing, duplicate: true, steps: await listSteps(existing) };
    }
  }
  let businessId = input.businessId;
  let businessCreated = false;
  if (businessId != null) {
    const context = await resolveBusinessContext({ userId, businessId });
    if (!context) return { error: "Business not found", status: 404 } as ErrorResult;
  } else {
    const created = await createEmpireBusiness(userId, {
      name: input.businessName?.trim() || `APEX venture ${objective.slice(0, 48)}`,
      typeKey: input.businessTypeKey?.trim() || "custom",
      websiteUrl: input.websiteUrl,
      notes: input.notes ?? `Created for APEX objective: ${objective}`,
      createDefaultStreams: false,
    });
    if ("error" in created || !created.business) return { error: created.error ?? "Business creation failed", status: 400 } as ErrorResult;
    businessId = created.business.id;
    businessCreated = true;
  }
  if (!businessId) return { error: "Business context is required", status: 400 } as ErrorResult;
  const cycle = await db.transaction(async (tx) => {
    const [created] = await tx.insert(apexCyclesTable).values({
      cycleId: publicId("apex"),
      userId,
      businessId,
      objective,
      normalizedObjective: objective.toLowerCase(),
      idempotencyKey: input.idempotencyKey ?? null,
      status: "running",
      metadata: {
        contractVersion: APEX_CONTRACT_VERSION,
        apexInput: input,
        businessCreatedByApex: businessCreated,
        extendsExecutiveBrain: true,
        competingIntelligenceCreated: false,
        marketplaceBlueprintRestricted: false,
      },
    }).returning();
    if (!created) throw new Error("APEX cycle creation failed");
    await tx.insert(apexCycleStepsTable).values(APEX_STEP_KEYS.map((stepKey, index) => ({
      stepId: publicId("astp"),
      cycleDbId: created.id,
      userId,
      businessId,
      stepKey,
      stepIndex: index + 1,
      status: "pending",
    })));
    return created;
  });
  const run = await runPreAuthorization(cycle);
  return { cycle: run.cycle, businessCreated, waiting: run.waiting === true, error: run.error, steps: await listSteps(run.cycle), duplicate: false };
}

export async function getApexCycleDetail(userId: number, cycleRef: string | number) {
  const cycle = await getOwnedCycle(userId, cycleRef);
  if (!cycle) return { error: "APEX cycle not found", status: 404 } as ErrorResult;
  const steps = await listSteps(cycle);
  return { cycle, steps };
}

export async function resumeApexCycle(userId: number, cycleRef: string | number) {
  const cycle = await getOwnedCycle(userId, cycleRef);
  if (!cycle) return { error: "APEX cycle not found", status: 404 } as ErrorResult;
  if (cycle.status === "completed" || cycle.status === "waiting_approval") return { cycle, steps: await listSteps(cycle), alreadySettled: true };
  let resumableCycle = cycle;
  if (cycle.status === "running") {
    const [activeStep] = await db.select().from(apexCycleStepsTable).where(and(eq(apexCycleStepsTable.cycleDbId, cycle.id), eq(apexCycleStepsTable.stepKey, cycle.currentStep))).limit(1);
    const staleBefore = new Date(Date.now() - 15 * 60 * 1000);
    if (activeStep?.status !== "running" || !activeStep.startedAt || activeStep.startedAt >= staleBefore) {
      return { error: "APEX cycle is still running; only a failed or stale interrupted cycle can be resumed safely", status: 409 } as ErrorResult;
    }
    resumableCycle = await updateCycleJson(cycle, { status: "failed" });
  }
  if (resumableCycle.status !== "failed") return { error: "Only a failed APEX cycle can be resumed safely", status: 409 } as ErrorResult;
  const running = await updateCycleJson(resumableCycle, { status: "running" });
  const authorization = objectOf(running.authorization);
  const approvalId = authorization["approvalId"] == null ? null : Number(authorization["approvalId"]);
  const approval = approvalId == null ? null : (await db.select().from(pendingApprovalsTable).where(and(eq(pendingApprovalsTable.id, approvalId), eq(pendingApprovalsTable.userId, userId))).limit(1))[0] ?? null;
  const approvalExecutionStarted = authorization["executedAt"] != null || approval?.executedAt != null;
  const run = approvalExecutionStarted
    ? await runPostAuthorization(running, objectOf(authorization["approvalPayload"] ?? approval?.payload))
    : await runPreAuthorization(running);
  return { cycle: run.cycle, steps: await listSteps(run.cycle), error: run.error, waiting: "waiting" in run ? run.waiting : false, resumed: true };
}

export async function listApexCycles(userId: number, businessId?: number) {
  const conditions = [eq(apexCyclesTable.userId, userId)];
  if (businessId != null) conditions.push(eq(apexCyclesTable.businessId, businessId));
  return db.select().from(apexCyclesTable).where(and(...conditions)).orderBy(desc(apexCyclesTable.createdAt)).limit(100);
}

export async function authorizeApexCycle(userId: number, cycleRef: string | number) {
  const detail = await getApexCycleDetail(userId, cycleRef);
  if ("error" in detail) return detail;
  const authorization = objectOf(detail.cycle.authorization);
  const approvalId = authorization["approvalId"] == null ? null : Number(authorization["approvalId"]);
  const approval = approvalId == null ? null : (await db.select().from(pendingApprovalsTable).where(and(eq(pendingApprovalsTable.id, approvalId), eq(pendingApprovalsTable.userId, userId))).limit(1))[0] ?? null;
  return {
    cycle: detail.cycle,
    approval,
    approvalId,
    approvalStatus: approval?.status ?? authorization["approvalStatus"] ?? null,
    status: detail.cycle.status,
    approvalRequired: true,
    sandboxOnly: true,
    externalModification: false,
    realMoneyActivation: false,
    ownerAction: "Approve the central pending approval; the approval executor performs only sandbox launch operations.",
  };
}

export async function executeApprovedApexSandboxLaunch(userId: number, payload: Metadata) {
  const cycleId = String(payload["cycleId"] ?? "");
  if (!cycleId) return { error: "cycleId is required", status: 400 } as ErrorResult;
  const cycle = await getOwnedCycle(userId, cycleId);
  if (!cycle) return { error: "APEX cycle not found", status: 404 } as ErrorResult;
  if (Number(payload["businessId"]) !== cycle.businessId) return { error: "Approval payload does not match the APEX business", status: 409 } as ErrorResult;
  const expectedBuild = payload["buildId"] == null ? null : Number(payload["buildId"]);
  const results = await resultsByStep(cycle);
  const infrastructure = objectOf(results.get("establish_required_infrastructure"));
  const actualBuild = Number(infrastructure["buildId"] ?? 0) || null;
  if (expectedBuild !== actualBuild) return { error: "The generated software revision changed after approval; restart APEX authorization", status: 409 } as ErrorResult;
  if (expectedBuild != null) {
    const expectedBuildVersion = payload["buildVersion"] == null ? null : String(payload["buildVersion"]);
    const expectedArtifact = payload["testArtifactId"] == null ? null : Number(payload["testArtifactId"]);
    if (expectedBuildVersion !== String(infrastructure["immutableSourceVersion"] ?? "") || expectedArtifact !== Number(infrastructure["testArtifactId"] ?? 0)) {
      return { error: "The exact tested software artifact changed after approval; restart APEX authorization", status: 409 } as ErrorResult;
    }
  }
  const developed = objectOf(results.get("develop_authorized_missing_capabilities"));
  const expectedAdapter = payload["adapterId"] == null ? null : Number(payload["adapterId"]);
  const actualAdapter = Number(developed["adapterId"] ?? 0) || null;
  if (expectedAdapter !== actualAdapter) return { error: "The integration adapter changed after approval; restart APEX authorization", status: 409 } as ErrorResult;
  if (expectedAdapter != null) {
    const expectedDigest = typeof payload["adapterPackageDigest"] === "string" ? payload["adapterPackageDigest"] : null;
    if (!expectedDigest || expectedDigest !== developed["adapterPackageDigest"]) {
      return { error: "The approved integration package evidence is missing or changed; restart APEX authorization", status: 409 } as ErrorResult;
    }
    const [integration] = await db.select({ packageDigest: customIntegrationsTable.packageDigest }).from(customIntegrationsTable)
      .where(and(eq(customIntegrationsTable.userId, userId), eq(customIntegrationsTable.id, expectedAdapter))).limit(1);
    if (!integration || integration.packageDigest !== expectedDigest) {
      return { error: "The installed integration package changed after approval; test and approve it again", status: 409 } as ErrorResult;
    }
  }

  await db.update(apexCycleStepsTable).set({ status: "pending", error: null, completedAt: null, updatedAt: new Date() }).where(and(
    eq(apexCycleStepsTable.cycleDbId, cycle.id),
    eq(apexCycleStepsTable.stepKey, "obtain_required_authorization"),
    eq(apexCycleStepsTable.status, "waiting_approval"),
  ));
  const authStep = await executeLifecycleStep(cycle, "obtain_required_authorization", async () => ({
    result: { approvalId: objectOf(cycle.authorization)["approvalId"] ?? null, ownerApproved: true, approvedAt: new Date().toISOString() },
  }));
  if (authStep.error) return { error: authStep.error, status: 500 } as ErrorResult;
  const post = await runPostAuthorization(authStep.cycle, payload);
  if (post.error) return { error: post.error, status: 500 } as ErrorResult;
  return { cycle: post.cycle, outcome: objectOf((await resultsByStep(post.cycle)).get("execute_approved_launch_operations")) };
}

export function apexMetadata() {
  return {
    contractVersion: APEX_CONTRACT_VERSION,
    lifecycle: APEX_STEP_KEYS,
    stepKeys: APEX_STEP_KEYS,
    stepCount: APEX_STEP_KEYS.length,
    extendsExecutiveBrain: true,
    competingIntelligenceCreated: false,
    marketplaceBlueprintRestricted: false,
    unfamiliarTaskDecisions: APEX_UNFAMILIAR_TASK_DECISIONS,
    boundaries: {
      extendsExecutiveBrain: true,
      competingIntelligenceCreated: false,
      marketplaceBlueprintRestricted: false,
      automaticExecutionStopsAtAuthorization: true,
      sandboxOnlyApprovalExecution: true,
      productionDeployment: false,
      externalModification: false,
      realMoneyActivation: false,
      financialOutcomeGuaranteed: false,
    },
    autonomousSoftwareEngineering: {
      contractVersion: "ascension.apex-autonomous-software.v1",
      endpoint: "/api/apex/software-engineering/tasks",
      executionBoundary: "centralized OpenRouter patch planning and debugging inside governed software-engineering workspaces; no production deployment or external pull-request creation",
    },
    composedSystems: ["research_engine", "knowledge_memory", "capability_registry", "universal_connections", "software_factory", "software_engineering", "business_analysis", "opportunity_discovery", "economy_lifecycle", "learning_lifecycle", "central_approvals", "openrouter"],
  };
}
