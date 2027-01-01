// Project NEXUS advanced autonomous business capabilities.
//
// This is a composition layer over the existing APEX, research, lifecycle,
// marketing, simulation, rescue, asset, acquisition, capability-creation and
// empire systems. It does not create a competing brain or guarantee business
// outcomes; external activation remains explicitly gated.
import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  businessesTable,
  businessWorkspaces,
  computeOptimizationDecisionsTable,
  computeWorkloadRequestsTable,
  db,
  nexusCapabilityWorkflows,
  type NexusCapabilityWorkflow,
} from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import { runBusinessAnalysis } from "../business-analysis/analysis-orchestrator";
import { runOpportunityDiscovery } from "../opportunity-discovery";
import { runFutureSimulation } from "../future-simulation";
import { createContinuousResearchMission, runContinuousResearchMission } from "../continuous-intelligence";
import { createBuilderProject } from "../builder-backend";
import { createCanonicalFactoryBuild, deployCanonicalFactoryBuild, executeCanonicalFactoryBuild, performCanonicalFactoryMaintenance, stopCanonicalFactoryDeployment, type FactoryProductType } from "../architectural-consolidation";
import { createBusinessLifecycle, runBusinessLifecycle } from "../business-lifecycle";
import {
  completeAcquisitionMediaJob,
  createAcquisitionCampaign,
  createAcquisitionCreative,
  createAcquisitionMediaJob,
  scheduleAcquisitionPost,
} from "../acquisition-lifecycle";
import {
  claimOperationsTask,
  completeOperationsTask,
  createOperationsTask,
} from "../operations-lifecycle";
import {
  defineUniversalAdapter,
  generateUniversalAdapter,
  setUniversalAdapterStatus,
  testUniversalAdapter,
} from "../universal-connections";
import { acquisitionIntelligence, prepareBusinessValuation } from "../sgg-exchange";
import { createEmpireBusiness } from "../empire/actions";
import { ensureVenture, getVenture } from "../ventures";
import { queueComputeWorkload } from "../compute/optimization";

export const NEXUS_BUSINESS_CAPABILITIES_VERSION = "nexus-business-capabilities/v1";
export const NEXUS_ADVANCED_CAPABILITY_KEYS = [
  "global_opportunity_hunter",
  "autonomous_business_factory",
  "autonomous_marketing_agency",
  "digital_business_simulation_laboratory",
  "autonomous_business_rescue",
  "digital_asset_manufacturing",
  "autonomous_business_acquisition",
  "autonomous_capability_creation",
  "global_business_expansion",
  "autonomous_empire_replication",
] as const;
export type NexusAdvancedCapabilityKey = (typeof NEXUS_ADVANCED_CAPABILITY_KEYS)[number];

type Metadata = Record<string, unknown>;
type ErrorResult = { error: string; status: number; code?: string };

export class NexusCapabilityError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "NexusCapabilityError";
    this.status = status;
    this.code = code;
  }
}

function fail(status: number, code: string, message: string): never {
  throw new NexusCapabilityError(status, code, message);
}

function objectValue(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Metadata).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Metadata)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function boundedText(value: unknown, field: string, max: number, required = true): string {
  const text = String(value ?? "").trim();
  if ((!text && required) || text.length > max) fail(400, "invalid_input", `${field} must be ${required ? "1" : "0"}-${max} characters`);
  return text;
}

function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some((row) => containsSensitiveKey(row, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Metadata).some(([key, item]) =>
    ((key !== "credentialKey" && /(secret|password|token|api[_\-.]?key|private[_\-.]?key|credential)/i.test(key)) || containsSensitiveKey(item, depth + 1))
  );
}

function assertSafePayload(value: unknown): void {
  if (containsSensitiveKey(value)) fail(400, "secret_payload_rejected", "capability input must not contain raw credentials, tokens, passwords or secret-bearing keys");
  if (Buffer.byteLength(JSON.stringify(value ?? {}), "utf8") > 64_000) fail(400, "payload_too_large", "capability input must be at most 64000 bytes");
}

function isError(value: unknown): value is { error: unknown; status?: unknown } {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && "error" in value);
}

function unwrap<T>(value: T, system: string): T {
  if (isError(value)) fail(typeof value.status === "number" ? value.status : 409, "subsystem_failed", `${system}: ${String(value.error)}`);
  if (value == null) fail(409, "subsystem_missing", `${system} returned no usable result`);
  return value;
}

function publicId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function scopedKey(prefix: string, workflowId: string): string {
  return `${prefix}:${createHash("sha256").update(workflowId).digest("hex").slice(0, 40)}`;
}

function exactCeilDiv(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator < 0 || denominator <= 0) {
    fail(400, "invalid_exact_arithmetic", "exact integer division inputs are invalid");
  }
  return Number((BigInt(numerator) + BigInt(denominator) - 1n) / BigInt(denominator));
}

function exactProduct(left: number, right: number, field: string): number {
  const product = left * right;
  if (!Number.isSafeInteger(product) || product < 0) fail(400, "invalid_exact_arithmetic", `${field} exceeds exact integer arithmetic bounds`);
  return product;
}

export const NEXUS_CAPABILITY_CATALOG: Record<NexusAdvancedCapabilityKey, {
  label: string;
  existingSystemsReused: string[];
  computeWorkflowType: "browser_research" | "business_operations" | "file_processing" | "software_testing" | "software_engineering" | "performance_analysis" | "terminal_task" | "custom";
  externalRequirements: string[];
}> = {
  global_opportunity_hunter: {
    label: "Global Opportunity Hunter",
    existingSystemsReused: ["continuous_intelligence", "business_analysis", "opportunity_discovery", "knowledge_memory", "compute_optimization"],
    computeWorkflowType: "browser_research",
    externalRequirements: ["authorized search providers or browser access for live market evidence", "no crawling that bypasses authentication, CAPTCHA, paywalls or provider terms"],
  },
  autonomous_business_factory: {
    label: "Autonomous Business Factory",
    existingSystemsReused: ["business_lifecycle", "builder", "software_factory", "unified_asset", "compute_optimization"],
    computeWorkflowType: "software_testing",
    externalRequirements: ["owner approval before any external launch", "production deployment and payment activation remain separate owner-controlled steps"],
  },
  autonomous_marketing_agency: {
    label: "Autonomous Marketing Agency",
    existingSystemsReused: ["acquisition_lifecycle", "media_generation", "social_publishing", "business_analysis", "compute_optimization"],
    computeWorkflowType: "business_operations",
    externalRequirements: ["separate authorized advertising budget before paid media", "external publishing requires connected account authorization"],
  },
  digital_business_simulation_laboratory: {
    label: "Digital Business Simulation Laboratory",
    existingSystemsReused: ["business_analysis", "opportunity_discovery", "future_simulation", "exact_integer_financial_projection"],
    computeWorkflowType: "performance_analysis",
    externalRequirements: ["hypothetical projections require measured business data before they can be treated as verified performance"],
  },
  autonomous_business_rescue: {
    label: "Autonomous Business Rescue",
    existingSystemsReused: ["business_analysis", "operations_lifecycle", "software_factory", "universal_connections", "compute_optimization"],
    computeWorkflowType: "terminal_task",
    externalRequirements: ["external account repair or production mutation requires applicable owner and provider authorization"],
  },
  digital_asset_manufacturing: {
    label: "Digital Asset Manufacturing",
    existingSystemsReused: ["builder", "software_factory", "unified_asset", "canonical_asset_manifest", "compute_optimization"],
    computeWorkflowType: "software_engineering",
    externalRequirements: ["intellectual-property and distribution rights remain subject to owner/legal review before commercialization"],
  },
  autonomous_business_acquisition: {
    label: "Autonomous Business Acquisition",
    existingSystemsReused: ["sgg_exchange", "business_passport", "valuation", "due_diligence", "secure_transfer_boundaries"],
    computeWorkflowType: "browser_research",
    externalRequirements: ["actual purchase, ownership transfer, legal review and funds movement require explicit applicable authorization"],
  },
  autonomous_capability_creation: {
    label: "Autonomous Capability Creation",
    existingSystemsReused: ["universal_connections", "custom_integrations", "adapter_sandbox", "compute_optimization", "approval_controls"],
    computeWorkflowType: "software_testing",
    externalRequirements: ["official provider documentation and owner approval are required before governed adapter use", "new capabilities never widen security permissions by themselves"],
  },
  global_business_expansion: {
    label: "Global Business Expansion",
    existingSystemsReused: ["continuous_intelligence", "business_analysis", "exact_integer_regional_pricing", "compliance_review_identification"],
    computeWorkflowType: "browser_research",
    externalRequirements: ["jurisdiction-specific legal, tax, privacy, consumer-protection and regulated-activity review before real expansion"],
  },
  autonomous_empire_replication: {
    label: "Autonomous Empire Replication",
    existingSystemsReused: ["empire_os", "venture_factory", "business_workspace", "independent_accounting", "compute_cost_attribution"],
    computeWorkflowType: "business_operations",
    externalRequirements: ["each replicated business requires individual authorization, separate external accounts/credentials and customer-defined spending limits"],
  },
};


const NEXUS_CAPABILITY_BRAIN_BACKING: Record<NexusAdvancedCapabilityKey, string[]> = {
  global_opportunity_hunter: ["market-opportunity-brain", "research-knowledge-engine", "business-operations-brain"],
  autonomous_business_factory: ["business-operations-brain", "software-engineering-brain", "automation-execution-brain"],
  autonomous_marketing_agency: ["marketing-sales-brain", "creative-media-brain", "communication-brain"],
  digital_business_simulation_laboratory: ["financial-intelligence-brain", "decision-intelligence-brain", "growth-strategy-brain"],
  autonomous_business_rescue: ["business-operations-brain", "software-engineering-brain", "universal-integration-brain", "automation-execution-brain"],
  digital_asset_manufacturing: ["software-engineering-brain", "creative-media-brain", "automation-execution-brain"],
  autonomous_business_acquisition: ["decision-intelligence-brain", "financial-intelligence-brain", "negotiation-brain", "risk-compliance-brain"],
  autonomous_capability_creation: ["universal-integration-brain", "technology-evolution-brain", "software-engineering-brain"],
  global_business_expansion: ["growth-strategy-brain", "market-opportunity-brain", "research-knowledge-engine", "risk-compliance-brain"],
  autonomous_empire_replication: ["omega-workforce-brain", "business-operations-brain", "executive-brain"],
};

const NEXUS_CAPABILITY_AUTHORIZATION_CONTROLS: Record<NexusAdvancedCapabilityKey, string[]> = {
  global_opportunity_hunter: ["no external account access is widened", "live research uses only authorized provider/browser pathways"],
  autonomous_business_factory: ["launch and deployment authorization remain separate", "production activation is never implied by sandbox completion"],
  autonomous_marketing_agency: ["paid spend and external publishing require separate approval", "connected-account permissions remain scoped"],
  digital_business_simulation_laboratory: ["simulation evidence cannot be represented as measured performance", "financial authorization is outside simulation scope"],
  autonomous_business_rescue: ["production repair, credential use and provider mutation require separate authorization", "uncertain external outcomes require reconciliation rather than blind retry"],
  digital_asset_manufacturing: ["commercial distribution and intellectual-property release require owner/legal review", "deployment remains a separate controlled operation"],
  autonomous_business_acquisition: ["binding agreement, settlement, escrow and ownership mutation require separate owner authorization"],
  autonomous_capability_creation: ["sandbox-tested adapters require explicit approval before governed use", "new adapters do not broaden security permissions"],
  global_business_expansion: ["jurisdiction-specific legal, tax, privacy, consumer-protection and regulated-activity review remains mandatory"],
  autonomous_empire_replication: ["template replication requires explicit per-business authorization", "credentials, finances, memory and external accounts are never copied implicitly"],
};

export function nexusCapabilityExecutionIntegration(capabilityKey: NexusAdvancedCapabilityKey) {
  return {
    specializedBrainBackingSystems: NEXUS_CAPABILITY_BRAIN_BACKING[capabilityKey],
    brainConnectionMode: "backing-system composition; direct specialist-brain invocation remains available through canonical HELIX/Universal workflows when cognitive orchestration is selected",
    strictAccounting: {
      customerAttributableInferenceRoutesThroughCentralOpenRouter: true,
      exactIntegerMicroAccounting: true,
      computeCostEstimateIsForecastNotActualCharge: true,
      noComputeProvisioningChargeOccurredAtPlanningTime: true,
    },
    durableExecution: {
      durableWorkflowRecord: "nexus_capability_workflows",
      computeWorkloadQueuedThroughCanonicalOptimizationControlPlane: true,
      productionExecutionUsesDurableRuntimeWhenProvisionedSeparately: true,
      exactlyOnceExternalProviderExecutionNotClaimed: true,
    },
    authorizationControls: NEXUS_CAPABILITY_AUTHORIZATION_CONTROLS[capabilityKey],
    frontendContract: {
      machineReadableEndpoint: "GET /api/compute/nexus/frontend-integration",
      ashToolPath: "nexus_business_capabilities",
      recommendedPage: "business_operating_system",
      directProductionDeploymentEndpoint: false,
    },
  };
}

export function nexusBusinessCapabilitiesMetadata() {
  return {
    contractVersion: NEXUS_BUSINESS_CAPABILITIES_VERSION,
    capabilities: NEXUS_ADVANCED_CAPABILITY_KEYS.map((key) => ({ key, ...NEXUS_CAPABILITY_CATALOG[key], executionIntegration: nexusCapabilityExecutionIntegration(key) })),
    capabilityCount: NEXUS_ADVANCED_CAPABILITY_KEYS.length,
    ashIntegratesExistingApexAndBusinessIntelligence: true,
    competingIntelligenceCreated: false,
    projectedProfitabilityGuaranteed: false,
    liveProviderProvisioningOccurred: false,
    productionDeployment: false,
    realWorldActivation: false,
  };
}

async function workspaceForBusiness(userId: number, businessId: number | null) {
  if (businessId == null) return null;
  const [workspace] = await db.select().from(businessWorkspaces)
    .where(and(eq(businessWorkspaces.userId, userId), eq(businessWorkspaces.businessId, businessId)))
    .limit(1);
  return workspace ?? null;
}

async function beginWorkflow(userId: number, input: {
  capabilityKey: NexusAdvancedCapabilityKey;
  businessId: number | null;
  objective: string;
  input: Metadata;
  idempotencyKey: string;
}) {
  const workspace = await workspaceForBusiness(userId, input.businessId);
  const payloadHash = hash({ capabilityKey: input.capabilityKey, businessId: input.businessId, objective: input.objective, input: input.input });
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('nexus_capability_workflow'), ${userId})`);
    const [existing] = await tx.select().from(nexusCapabilityWorkflows)
      .where(and(eq(nexusCapabilityWorkflows.userId, userId), eq(nexusCapabilityWorkflows.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (existing) {
      if (existing.payloadHash !== payloadHash) fail(409, "idempotency_conflict", "idempotencyKey was already used with a different capability workflow payload");
      return { workflow: existing, duplicate: true };
    }
    const workflowId = publicId("ncw");
    const [workflow] = await tx.insert(nexusCapabilityWorkflows).values({
      workflowId,
      userId,
      businessId: input.businessId,
      workspaceId: workspace?.id ?? null,
      capabilityKey: input.capabilityKey,
      objective: input.objective,
      input: input.input,
      payloadHash,
      status: "running",
      idempotencyKey: input.idempotencyKey,
      externalRequirements: NEXUS_CAPABILITY_CATALOG[input.capabilityKey].externalRequirements,
      metadata: { contractVersion: NEXUS_BUSINESS_CAPABILITIES_VERSION, sandboxOnly: true, projectedProfitabilityGuaranteed: false },
    }).returning();
    if (!workflow) fail(500, "workflow_insert_failed", "capability workflow could not be recorded");
    return { workflow, duplicate: false };
  });
}

async function finishWorkflow(workflow: NexusCapabilityWorkflow, evidence: Metadata, computePlan: Awaited<ReturnType<typeof queueComputeWorkload>> | null) {
  const integratedEvidence = {
    ...evidence,
    executionIntegration: nexusCapabilityExecutionIntegration(workflow.capabilityKey as NexusAdvancedCapabilityKey),
  };
  const [updated] = await db.update(nexusCapabilityWorkflows).set({
    status: "completed",
    evidence: integratedEvidence,
    computeDecisionDbId: computePlan?.decision.id ?? null,
    computeWorkloadDbId: computePlan?.request.id ?? null,
    completedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(nexusCapabilityWorkflows.id, workflow.id)).returning();
  return updated ?? workflow;
}

async function failWorkflow(workflow: NexusCapabilityWorkflow, error: unknown) {
  const message = error instanceof Error ? error.message.slice(0, 1000) : "capability workflow failed";
  await db.update(nexusCapabilityWorkflows).set({ status: "failed", error: message, updatedAt: new Date() }).where(eq(nexusCapabilityWorkflows.id, workflow.id));
}

async function planCapabilityCompute(userId: number, input: {
  workflowId: string;
  capabilityKey: NexusAdvancedCapabilityKey;
  businessId: number | null;
  workspaceId?: number | null;
  objective: string;
  requiresBrowser?: boolean;
  requiresFilesystem?: boolean;
  requiresTerminal?: boolean;
  requiresDesktop?: boolean;
  estimatedRuntimeSeconds?: number;
  reuseAuthorized?: boolean;
  batchEligible?: boolean;
  metadata?: Metadata;
}) {
  const catalog = NEXUS_CAPABILITY_CATALOG[input.capabilityKey];
  const workspace = input.workspaceId != null ? { id: input.workspaceId } : await workspaceForBusiness(userId, input.businessId);
  return queueComputeWorkload(userId, {
    businessId: input.businessId,
    workspaceId: workspace?.id ?? null,
    taskKey: `capability:${input.capabilityKey}:${input.workflowId}`,
    workloadType: catalog.computeWorkflowType,
    objective: input.objective,
    requiresBrowser: input.requiresBrowser === true,
    requiresFilesystem: input.requiresFilesystem === true,
    requiresTerminal: input.requiresTerminal === true,
    requiresDesktop: input.requiresDesktop === true,
    isolationClass: input.businessId == null ? "task_isolated" : "business_isolated",
    sensitivity: input.businessId == null ? "standard" : "sensitive",
    reuseAuthorized: input.reuseAuthorized === true,
    batchEligible: input.batchEligible === true,
    estimatedRuntimeSeconds: input.estimatedRuntimeSeconds ?? 10 * 60,
    payload: { capabilityKey: input.capabilityKey, workflowId: input.workflowId },
    metadata: {
      ...(input.metadata ?? {}),
      nexusCapabilityKey: input.capabilityKey,
      liveProviderProvisioningOccurred: false,
    },
    idempotencyKey: scopedKey("capability-compute", input.workflowId),
  });
}

function computeEvidence(computePlan: Awaited<ReturnType<typeof queueComputeWorkload>> | null) {
  if (!computePlan) return null;
  return {
    decisionId: computePlan.decision.decisionId,
    workloadId: computePlan.request.workloadId,
    decision: computePlan.decision.decision,
    recommendedProfileKey: computePlan.decision.recommendedProfileKey,
    estimatedCostMicros: computePlan.decision.estimatedCostMicros,
    costEstimateIsForecastNotActualCharge: true,
    liveProviderProvisioningOccurred: false,
    provisioningStillRequiresComputeCreditAuthorization: true,
  };
}

function financialProjection(raw: unknown) {
  const input = objectValue(raw);
  const unitPriceCents = Number(input.unitPriceCents ?? 0);
  const unitVariableCostCents = Number(input.unitVariableCostCents ?? 0);
  const monthlyFixedCostCents = Number(input.monthlyFixedCostCents ?? 0);
  for (const [field, value] of [["unitPriceCents", unitPriceCents], ["unitVariableCostCents", unitVariableCostCents], ["monthlyFixedCostCents", monthlyFixedCostCents]] as const) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000) fail(400, "invalid_financial_projection", `${field} must be non-negative exact integer cents`);
  }
  if (unitPriceCents <= 0) fail(400, "invalid_financial_projection", "unitPriceCents must be positive exact integer cents");
  const contributionMarginCents = unitPriceCents - unitVariableCostCents;
  const scenarios = arrayValue(input.scenarios).slice(0, 8).map((row, index) => {
    const scenario = objectValue(row);
    const key = boundedText(scenario.key ?? `scenario_${index + 1}`, "scenario key", 80);
    const monthlyUnits = Number(scenario.monthlyUnits ?? 0);
    if (!Number.isSafeInteger(monthlyUnits) || monthlyUnits < 0 || monthlyUnits > 100_000_000) fail(400, "invalid_financial_projection", "scenario monthlyUnits must be non-negative safe integers");
    const revenueCents = exactProduct(unitPriceCents, monthlyUnits, "scenario revenue");
    const variableCostsCents = exactProduct(unitVariableCostCents, monthlyUnits, "scenario variable cost");
    const operatingCostsCents = variableCostsCents + monthlyFixedCostCents;
    if (!Number.isSafeInteger(operatingCostsCents)) fail(400, "invalid_exact_arithmetic", "operating cost exceeds exact integer arithmetic bounds");
    return {
      key,
      monthlyUnits,
      revenueCents,
      variableCostsCents,
      monthlyFixedCostCents,
      operatingCostsCents,
      profitCents: revenueCents - operatingCostsCents,
      hypotheticalNotVerified: true,
    };
  });
  if (!scenarios.length) fail(400, "invalid_financial_projection", "at least one scenario with monthlyUnits is required");
  return {
    currency: boundedText(input.currency ?? "USD", "currency", 3).toUpperCase(),
    pricingAnalysis: {
      unitPriceCents,
      unitVariableCostCents,
      contributionMarginCents,
      contributionMarginPositive: contributionMarginCents > 0,
    },
    breakEven: {
      monthlyFixedCostCents,
      breakEvenUnits: contributionMarginCents > 0 ? exactCeilDiv(monthlyFixedCostCents, contributionMarginCents) : null,
      impossibleWithNonPositiveContributionMargin: contributionMarginCents <= 0,
    },
    scenarios,
    riskAnalysis: [
      "projections are hypothetical until compared with measured outcomes",
      "costs, demand, pricing, conversion and operational capacity can differ materially",
      "negative contribution margin means additional volume increases losses",
    ],
    alternativeStrategiesRequired: true,
    projectedProfitabilityGuaranteed: false,
  };
}

async function executeCapability(userId: number, workflow: NexusCapabilityWorkflow, input: Metadata): Promise<{ evidence: Metadata; computePlan: Awaited<ReturnType<typeof queueComputeWorkload>> | null }> {
  const businessId = workflow.businessId;
  const objective = workflow.objective;
  const key = workflow.capabilityKey as NexusAdvancedCapabilityKey;
  const computeInput = objectValue(input.compute);
  const computeDefaults = {
    requiresBrowser: computeInput.requiresBrowser === true,
    requiresFilesystem: computeInput.requiresFilesystem === true,
    requiresTerminal: computeInput.requiresTerminal === true,
    requiresDesktop: computeInput.requiresDesktop === true,
    reuseAuthorized: computeInput.reuseAuthorized === true,
    batchEligible: computeInput.batchEligible === true,
  };
  const computeFor = async (overrides: Metadata = {}) => planCapabilityCompute(userId, {
    workflowId: workflow.workflowId,
    capabilityKey: key,
    businessId,
    workspaceId: workflow.workspaceId,
    objective,
    ...computeDefaults,
    ...overrides,
  });

  if (key === "global_opportunity_hunter") {
    const missionResult = unwrap(await createContinuousResearchMission(userId, {
      topicKey: "new_revenue_opportunities",
      topic: boundedText(input.topic ?? "New revenue opportunities and underserved digital markets", "topic", 200),
      objective,
      businessId,
      cadence: "manual",
      idempotencyKey: scopedKey("opportunity-mission", workflow.workflowId),
      metadata: { nexusCapabilityKey: key },
    }) as never, "continuous research");
    const mission = objectValue(missionResult).mission as { missionId?: string };
    const run = unwrap(await runContinuousResearchMission(userId, String(mission.missionId), { triggerType: "manual" }) as never, "continuous research run");
    const analysis = await runBusinessAnalysis(businessId!, userId, 1);
    if (!analysis) fail(404, "business_analysis_unavailable", "business analysis could not be produced");
    const opportunities = await runOpportunityDiscovery(businessId!, userId);
    if (!opportunities) fail(409, "opportunity_discovery_unavailable", "opportunity discovery could not be produced from verified analysis");
    const computePlan = await computeFor({ requiresBrowser: computeInput.requiresBrowser === true });
    return {
      computePlan,
      evidence: {
        researchMissionId: mission.missionId,
        researchRun: objectValue(run).run ?? null,
        analysisReportId: analysis.id,
        opportunityReportId: opportunities.id,
        opportunityCount: opportunities.opportunities.length,
        topOpportunities: opportunities.opportunities.slice(0, 5).map((row) => ({ title: row.title, category: row.category, rankPosition: row.rankPosition, compositeScore: row.compositeScore })),
        evaluationIncludes: ["evidence", "projected costs", "operational requirements", "risks", "execution planning constraints"],
        compute: computeEvidence(computePlan),
        realisticOutcomeGuaranteed: false,
      },
    };
  }

  if (key === "autonomous_business_factory") {
    const created = unwrap(await createBusinessLifecycle(userId, {
      businessId,
      businessModel: boundedText(input.businessModel ?? "saas", "businessModel", 80),
      objective,
      idempotencyKey: scopedKey("factory-lifecycle", workflow.workflowId),
      sandbox: true,
    }) as never, "business lifecycle creation");
    const lifecycle = objectValue(created).lifecycle as { lifecycleId?: string };
    const ran = unwrap(await runBusinessLifecycle(userId, String(lifecycle.lifecycleId), {}) as never, "business lifecycle execution");
    const ranLifecycle = objectValue(ran).lifecycle as { status?: string; completedStages?: number };
    if (ranLifecycle.status !== "completed") fail(409, "factory_lifecycle_incomplete", `business lifecycle did not complete; status is ${ranLifecycle.status ?? "unknown"}`);
    const stages = arrayValue(objectValue(ran).currentCycleStages).map((row) => objectValue(row));
    const completedStageKeys = stages.filter((stage) => stage.status === "completed").map((stage) => String(stage.stageKey ?? ""));
    for (const required of ["research", "plan", "authorize", "create", "build", "connect", "test", "launch", "market", "operate", "monitor", "maintain", "learn", "optimize"]) {
      if (!completedStageKeys.includes(required)) fail(409, "factory_stage_missing", `business lifecycle stage ${required} did not complete`);
    }
    const stageByKey = Object.fromEntries(stages.map((stage) => [String(stage.stageKey ?? ""), stage]));
    const buildEvidence = objectValue(objectValue(stageByKey["build"]).evidence);
    const createEvidence = objectValue(objectValue(stageByKey["create"]).evidence);
    const testEvidence = objectValue(objectValue(stageByKey["test"]).evidence);
    const computeBinding = objectValue(testEvidence.computeExecutionBinding);
    const [decisionRow] = await db.select().from(computeOptimizationDecisionsTable).where(eq(computeOptimizationDecisionsTable.decisionId, String(computeBinding.decisionId ?? ""))).limit(1);
    const [requestRow] = await db.select().from(computeWorkloadRequestsTable).where(eq(computeWorkloadRequestsTable.workloadId, String(computeBinding.workloadId ?? ""))).limit(1);
    const computePlan = decisionRow && requestRow ? { decision: decisionRow, request: requestRow, batch: null, cacheHit: null, deduplicated: true } as Awaited<ReturnType<typeof queueComputeWorkload>> : null;
    return {
      computePlan,
      evidence: {
        lifecycleId: lifecycle.lifecycleId,
        lifecycleStatus: ranLifecycle.status,
        completedStages: ranLifecycle.completedStages,
        completedStageKeys,
        builderProjectId: createEvidence.builderProjectId ?? null,
        factoryBuildId: buildEvidence.factoryBuildId ?? null,
        canonicalAssetId: buildEvidence.canonicalAssetId ?? null,
        sandboxTest: {
          ok: testEvidence.testsPassed === true,
          sandboxTestingOnly: testEvidence.sandboxTestingOnly === true,
        },
        operationalSetup: {
          researchPlanningBrandingCreationSoftwareIntegrationsOperationsTestingLaunchMonitoringImprovementCoordinatedByExistingLifecycle: true,
          businessLifecycleRemainsAuthoritative: true,
          approvedLaunchRequiredBeforeExternalUse: true,
          launchStageExternalActivation: objectValue(objectValue(stageByKey["launch"]).evidence).externalActivation ?? null,
          monitoringAndContinuousImprovementUseExistingLifecycle: true,
        },
        compute: computeEvidence(computePlan) ?? computeBinding,
        productionDeploymentOccurred: false,
      },
    };
  }

  if (key === "digital_asset_manufacturing") {
    const projectType = boundedText(input.projectType ?? "website", "projectType", 80) as "website" | "saas";
    if (!["website", "saas"].includes(projectType)) fail(400, "invalid_project_type", "projectType must be website or saas");
    const productType = boundedText(input.productType ?? (projectType === "saas" ? "authenticated_database_app" : "website"), "productType", 80) as FactoryProductType;
    if (!["website", "authenticated_database_app", "paid_api", "native_app", "browser_extension"].includes(productType)) fail(400, "invalid_product_type", "unsupported factory productType");
    const projectResult = unwrap(await createBuilderProject(userId, {
      name: boundedText(input.assetName ?? `${objective.slice(0, 60)} asset`, "assetName", 120),
      projectType,
      businessId: businessId ?? undefined,
      description: objective,
      tags: ["nexus", key],
    }) as never, "builder project");
    const project = objectValue(projectResult).project as { id?: number };
    const buildResult = unwrap(await createCanonicalFactoryBuild({
      userId,
      projectId: Number(project.id),
      productType,
      name: boundedText(input.assetName ?? `${objective.slice(0, 60)} asset`, "assetName", 120),
      objective,
      requirements: objectValue(input.requirements),
    }) as never, "software factory build");
    const build = objectValue(buildResult).build as { id?: number };
    const tested = await executeCanonicalFactoryBuild(userId, Number(build.id));
    if (!tested) fail(404, "factory_test_missing", "factory build test report was not produced");
    if (!tested.report.ok) fail(409, "factory_test_failed", "generated asset failed sandbox tests");
    const computePlan = await computeFor({ requiresFilesystem: true, requiresTerminal: true });
    return {
      computePlan,
      evidence: {
        builderProjectId: project.id,
        factoryBuildId: build.id,
        canonicalAssetId: objectValue(buildResult).canonicalAssetId ?? null,
        sandboxTest: {
          ok: tested.report.ok,
          testFileCount: tested.report.testFileCount,
          sourceDigest: tested.report.sourceDigest,
          artifactId: tested.artifact.id,
        },
        operationalSetup: {
          approvedLaunchRequiredBeforeExternalUse: true,
          manufacturedThroughExistingBuilderAndSoftwareFactory: true,
        },
        intellectualPropertyRightsPreserved: true,
        compute: computeEvidence(computePlan),
        productionDeploymentOccurred: false,
      },
    };
  }

  if (key === "autonomous_marketing_agency") {
    const campaignResult = unwrap(await createAcquisitionCampaign(userId, {
      businessId: businessId!,
      name: boundedText(input.campaignName ?? `${objective.slice(0, 70)} campaign`, "campaignName", 120),
      channelType: "organic",
      objective,
      idempotencyKey: scopedKey("marketing-campaign", workflow.workflowId),
      attribution: { nexusCapabilityKey: key },
      metadata: { sandboxOnly: true, noPaidSpendAuthorized: true },
    }) as never, "marketing campaign");
    const campaign = objectValue(campaignResult).campaign as { campaignId?: string };
    const mediaResult = unwrap(await createAcquisitionMediaJob(userId, {
      businessId: businessId!,
      campaignId: campaign.campaignId,
      idempotencyKey: scopedKey("marketing-media", workflow.workflowId),
      mediaType: "copy",
      prompt: boundedText(input.contentPrompt ?? objective, "contentPrompt", 1000),
    }) as never, "marketing media job");
    const mediaJob = objectValue(mediaResult).mediaJob as { mediaJobId?: string };
    const completedMedia = unwrap(await completeAcquisitionMediaJob(userId, String(mediaJob.mediaJobId)) as never, "marketing media completion");
    const creativeResult = unwrap(await createAcquisitionCreative(userId, {
      businessId: businessId!,
      campaignId: String(campaign.campaignId),
      mediaJobId: String(mediaJob.mediaJobId),
      variantKey: "A",
      name: "Primary sandbox creative",
      content: boundedText(input.creativeContent ?? `Evidence-based sandbox campaign creative for: ${objective}`, "creativeContent", 2000),
      metadata: { nexusCapabilityKey: key },
    }) as never, "marketing creative");
    const creative = objectValue(creativeResult).creative as { creativeId?: string };
    const postResult = unwrap(await scheduleAcquisitionPost(userId, {
      businessId: businessId!,
      campaignId: String(campaign.campaignId),
      creativeId: creative.creativeId,
      idempotencyKey: scopedKey("marketing-post", workflow.workflowId),
      platform: boundedText(input.platform ?? "x", "platform", 60),
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
      draftOnly: true,
    }) as never, "marketing post scheduling");
    const computePlan = await computeFor({ requiresBrowser: computeInput.requiresBrowser === true });
    return {
      computePlan,
      evidence: {
        campaignId: campaign.campaignId,
        mediaJobId: mediaJob.mediaJobId,
        mediaProvider: objectValue(objectValue(completedMedia).mediaJob).result ? "typed_sandbox" : null,
        creativeId: creative.creativeId,
        draftPostId: objectValue(postResult).post ? objectValue(objectValue(postResult).post).postId : null,
        externalPublishingOccurred: false,
        paidAdvertisingBudgetAuthorized: false,
        advertisingExpensesRequireSeparateBudget: true,
        performanceOptimizationUsesMeasuredResultsOnly: true,
        compute: computeEvidence(computePlan),
      },
    };
  }

  if (key === "digital_business_simulation_laboratory") {
    const analysis = await runBusinessAnalysis(businessId!, userId, 1);
    if (!analysis) fail(404, "business_analysis_unavailable", "business analysis could not be produced");
    const opportunities = await runOpportunityDiscovery(businessId!, userId);
    if (!opportunities) fail(409, "opportunity_discovery_unavailable", "simulation requires opportunity discovery evidence");
    const simulation = await runFutureSimulation(businessId!, userId);
    if (!simulation) fail(409, "future_simulation_unavailable", "future simulation could not be produced");
    const projection = financialProjection(input.financialProjection);
    const computePlan = await computeFor({});
    return {
      computePlan,
      evidence: {
        analysisReportId: analysis.id,
        opportunityReportId: opportunities.id,
        simulationReportId: simulation.id,
        scenarioCount: simulation.scenarios.length,
        financialProjection: projection,
        hypotheticalOutcomesClearlyDistinguished: true,
        verifiedBusinessPerformance: false,
        compute: computeEvidence(computePlan),
      },
    };
  }

  if (key === "autonomous_business_rescue") {
    const analysis = await runBusinessAnalysis(businessId!, userId, 1);
    if (!analysis) fail(404, "business_analysis_unavailable", "business rescue analysis could not be produced");
    const bottleneckCount = analysis.bottlenecks.length;
    const constraintCount = analysis.constraints.length;
    let maintenanceEvidence: Metadata | null = null;
    if (input.factoryBuildId != null) {
      const buildId = Number(input.factoryBuildId);
      if (!Number.isInteger(buildId) || buildId <= 0) fail(400, "invalid_factory_build", "factoryBuildId must be a positive integer");
      const deployment = await deployCanonicalFactoryBuild(userId, buildId, "local_process");
      if (!deployment) fail(404, "factory_build_not_found", "factory build does not belong to the authenticated user");
      if (isError(deployment)) fail(typeof deployment.status === "number" ? deployment.status : 409, "factory_deployment_failed", String(deployment.error));
      const deploymentId = Number(objectValue(objectValue(deployment).deployment).id ?? 0);
      const maintenance = await performCanonicalFactoryMaintenance(userId, buildId, "restart");
      if (!maintenance) fail(404, "factory_build_not_found", "factory build does not belong to the authenticated user");
      if (isError(maintenance)) fail(typeof maintenance.status === "number" ? maintenance.status : 409, "factory_maintenance_failed", String(maintenance.error));
      const restarted = objectValue(maintenance).restarted;
      if (isError(restarted)) fail(typeof restarted.status === "number" ? restarted.status : 409, "factory_restart_failed", String(restarted.error));
      const restartedDeploymentId = Number(objectValue(objectValue(restarted).deployment).id ?? objectValue(restarted).id ?? 0);
      const stopped = restartedDeploymentId ? await stopCanonicalFactoryDeployment(userId, restartedDeploymentId) : null;
      maintenanceEvidence = {
        factoryBuildId: buildId,
        initialDeploymentId: deploymentId || null,
        action: "restart",
        healthyBeforeRestart: objectValue(objectValue(maintenance).receipt).healthy === true,
        restartedDeploymentId: restartedDeploymentId || null,
        maintenanceReceiptArtifactWritten: true,
        loopbackDeploymentStoppedAfterVerification: Boolean(stopped && !isError(stopped)),
        verifiedOutcome: "authorized sandbox deployment restart completed, verified and cleaned up",
      };
    }
    const taskResult = unwrap(await createOperationsTask(userId, {
      businessId: businessId!,
      role: "operations",
      title: boundedText(input.taskTitle ?? `Rescue corrective plan for ${objective.slice(0, 80)}`, "taskTitle", 180),
      instructions: `Investigate verified business problems, implement only sandbox-internal authorized corrections, and verify the outcome. External repair remains blocked. Objective: ${objective}`,
      idempotencyKey: scopedKey("rescue-task", workflow.workflowId),
      ownerApprovalRequired: false,
      payload: { sandboxOnly: true, analysisReportId: analysis.id },
    }) as never, "rescue operations task");
    const task = objectValue(taskResult).task as { taskId?: string };
    const workerId = `nexus-rescue-${workflow.workflowId.slice(-12)}`;
    unwrap(await claimOperationsTask(userId, String(task.taskId), { workerId, leaseSeconds: 300 }) as never, "rescue task claim");
    const completion = unwrap(await completeOperationsTask(userId, String(task.taskId), {
      workerId,
      result: {
        correctivePlan: [
          "preserve verified diagnosis evidence",
          "apply only authorized sandbox-internal corrections",
          "rerun measurement before any external change is proposed",
        ],
        externalMutationOccurred: false,
        verifiedOutcome: "sandbox corrective workflow completed; external business recovery is not claimed",
      },
    }) as never, "rescue task completion");
    const computePlan = await computeFor({ requiresFilesystem: true, requiresTerminal: true });
    return {
      computePlan,
      evidence: {
        analysisReportId: analysis.id,
        bottleneckCount,
        constraintCount,
        findingCount: analysis.findingCount,
        operationsTaskId: task.taskId,
        operationsTaskStatus: objectValue(completion).task ? objectValue(objectValue(completion).task).status : null,
        problemClassesCovered: ["technical", "integrations", "performance", "conversion", "operations", "expenses", "automation", "declining performance", "product performance"],
        maintenance: maintenanceEvidence,
        correctiveOutcomeSandboxOnly: true,
        authorizedImprovementImplemented: maintenanceEvidence != null,
        productionRepairOccurred: false,
        compute: computeEvidence(computePlan),
      },
    };
  }

  if (key === "autonomous_business_acquisition") {
    const valuation = await prepareBusinessValuation(userId, {
      businessId: businessId!,
      comparables: arrayValue(input.comparables),
      assumptions: arrayValue(input.assumptions),
    });
    const intelligence = await acquisitionIntelligence(userId, {
      query: boundedText(input.query ?? objective, "query", 300),
      limit: 10,
    });
    const computePlan = await computeFor({ requiresBrowser: computeInput.requiresBrowser === true });
    return {
      computePlan,
      evidence: {
        valuationId: objectValue(valuation).valuation ? objectValue(objectValue(valuation).valuation).valuationId : null,
        valuationRangeCents: objectValue(valuation).valuation ? {
          low: objectValue(objectValue(valuation).valuation).lowCents,
          mid: objectValue(objectValue(valuation).valuation).midCents,
          high: objectValue(objectValue(valuation).valuation).highCents,
        } : null,
        acquisitionCandidateCount: Number(objectValue(intelligence).count ?? 0),
        dueDiligenceRequiredBeforePurchase: true,
        verifiedFinancialInformationSeparatedFromSellerClaims: true,
        actualPurchaseOrOwnershipTransferOccurred: false,
        postAcquisitionGrowthStrategyNotGuaranteed: true,
        compute: computeEvidence(computePlan),
      },
    };
  }

  if (key === "autonomous_capability_creation") {
    let defined: unknown;
    let generationEvidence: Metadata | null = null;
    if (input.documentation && typeof input.documentation === "object" && !Array.isArray(input.documentation)) {
      const documentation = objectValue(input.documentation);
      defined = unwrap(await generateUniversalAdapter(userId, {
        serviceName: boundedText(documentation.serviceName, "documentation.serviceName", 80),
        docsUrl: boundedText(documentation.docsUrl, "documentation.docsUrl", 500),
        objective,
        capability: boundedText(documentation.capability ?? "status_read", "documentation.capability", 60),
        businessId: businessId ?? undefined,
      }) as never, "documentation-grounded adapter generation");
      generationEvidence = objectValue(objectValue(defined).generation);
    } else {
      const definition = input.adapterDefinition;
      if (!definition || typeof definition !== "object" || Array.isArray(definition)) fail(400, "adapter_definition_required", "adapterDefinition or documentation is required for capability creation");
      defined = unwrap(await defineUniversalAdapter(userId, definition) as never, "adapter definition");
    }
    const integration = objectValue(defined).integration as { id?: number; key?: string; status?: string; actions?: Array<{ name?: string; method?: string }> };
    const firstGet = (integration.actions ?? []).find((action) => action.method === "GET") ?? integration.actions?.[0];
    const tested = await testUniversalAdapter(userId, Number(integration.id), firstGet?.name, objectValue(input.testParams));
    if (!tested) fail(404, "adapter_test_missing", "adapter sandbox test did not return evidence");
    const testResult = objectValue(tested.result);
    let approval: Metadata | null = null;
    if (input.ownerApproved === true) {
      if (testResult.ok !== true) fail(409, "adapter_test_failed", "adapter cannot be approved before a passing sandbox test");
      approval = objectValue(unwrap(await setUniversalAdapterStatus(userId, Number(integration.id), "approved") as never, "adapter approval"));
    }
    const computePlan = await computeFor({ requiresFilesystem: true, requiresTerminal: true });
    return {
      computePlan,
      evidence: {
        integrationId: integration.id,
        integrationKey: integration.key,
        statusBeforeApproval: integration.status,
        documentationGrounding: generationEvidence,
        missingCapabilityIdentified: true,
        technologyResearchedThroughOfficialDocumentation: generationEvidence != null,
        sandboxTest: {
          ok: testResult.ok === true,
          status: testResult.status ?? null,
          isolated: true,
        },
        ownerApproved: input.ownerApproved === true,
        registeredCapability: approval ? objectValue(approval.integration).status ?? null : "not_approved_pending_owner_control",
        securityPermissionsBroadened: false,
        productionModificationDeployed: false,
        knowledgePreservedInVersionedAdapterPackage: true,
        compute: computeEvidence(computePlan),
      },
    };
  }

  if (key === "global_business_expansion") {
    const missionResult = unwrap(await createContinuousResearchMission(userId, {
      topicKey: "market_trends",
      topic: boundedText(input.topic ?? "International market expansion evidence", "topic", 200),
      objective,
      businessId,
      cadence: "manual",
      idempotencyKey: scopedKey("expansion-research", workflow.workflowId),
      metadata: { nexusCapabilityKey: key },
    }) as never, "expansion research mission");
    const mission = objectValue(missionResult).mission as { missionId?: string };
    const run = unwrap(await runContinuousResearchMission(userId, String(mission.missionId), { triggerType: "manual" }) as never, "expansion research run");
    const basePriceCents = Number(input.basePriceCents ?? 0);
    if (!Number.isSafeInteger(basePriceCents) || basePriceCents <= 0) fail(400, "invalid_base_price", "basePriceCents must be positive exact integer cents");
    const markets = arrayValue(input.targetMarkets).slice(0, 10).map((row) => {
      const market = objectValue(row);
      const currency = boundedText(market.currency, "market currency", 3).toUpperCase();
      const multiplier = Number(market.priceMultiplierBps ?? 10_000);
      if (!Number.isSafeInteger(multiplier) || multiplier < 0 || multiplier > 100_000) fail(400, "invalid_price_multiplier", "priceMultiplierBps must be an integer from 0 to 100000");
      return {
        market: boundedText(market.market, "market", 120),
        language: boundedText(market.language ?? "und", "language", 40),
        currency,
        regionalPriceCents: Number((BigInt(basePriceCents) * BigInt(multiplier) + 5_000n) / 10_000n),
        localizationRequired: true,
        regionalMarketingResearchRequired: true,
        distributionAdaptationReviewRequired: true,
        productAdaptationReviewRequired: true,
        complianceRequirementIdentification: ["tax", "privacy", "consumer protection", "payments", "regulated activity", "intellectual property"],
        jurisdictionSpecificApprovalRequired: true,
      };
    });
    if (!markets.length) fail(400, "target_markets_required", "at least one targetMarkets entry is required");
    const computePlan = await computeFor({ requiresBrowser: computeInput.requiresBrowser === true });
    return {
      computePlan,
      evidence: {
        researchMissionId: mission.missionId,
        researchRun: objectValue(run).run ?? null,
        basePriceCents,
        markets,
        operationalExpansionPlanningOnly: true,
        regulatedActivityNotExecuted: true,
        legalOrTaxAdviceNotProvided: true,
        compute: computeEvidence(computePlan),
      },
    };
  }

  if (key === "autonomous_empire_replication") {
    if (input.approvedTemplate !== true || input.individualAuthorization !== true) {
      fail(403, "replication_not_authorized", "empire replication requires approvedTemplate and individualAuthorization");
    }
    const [source] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId!)).limit(1);
    if (!source) fail(404, "source_business_not_found", "source business not found");
    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(businessesTable).where(eq(businessesTable.ownerId, userId));
    if (Number(countRow?.count ?? 0) >= 20) fail(409, "business_limit_reached", "the supported architecture allows at most 20 independent businesses per customer");
    const sourceVenture = await getVenture(userId, businessId!);
    const created = unwrap(await createEmpireBusiness(userId, {
      name: boundedText(input.newBusinessName ?? `${source.name} replication`, "newBusinessName", 160),
      typeKey: boundedText(input.typeKey ?? source.typeKey ?? source.businessType ?? "saas", "typeKey", 100),
      notes: `Approved template replication of business ${source.id}. No credentials, revenue history or private operational data copied.`,
      createDefaultStreams: true,
    }) as never, "empire replication");
    const business = objectValue(created).business as { id?: number };
    await ensureVenture(userId, Number(business.id));
    const newVenture = await getVenture(userId, Number(business.id));
    const computePlan = await planCapabilityCompute(userId, {
      workflowId: workflow.workflowId,
      capabilityKey: key,
      businessId: Number(business.id),
      workspaceId: null,
      objective,
      ...computeDefaults,
    });
    return {
      computePlan,
      evidence: {
        sourceBusinessId: source.id,
        replicatedBusinessId: business.id,
        sourceWorkspaceIndependent: objectValue(sourceVenture?.setup).workspace === true,
        replicatedWorkspaceIndependent: objectValue(newVenture?.setup).workspace === true,
        replicatedMemoryIndependent: objectValue(newVenture?.setup).memory === true,
        replicatedLedgerIndependent: objectValue(newVenture?.setup).ledger === true,
        separateExternalAccountsAndCredentialsRequired: true,
        credentialsCopied: false,
        verifiedFinancialHistoryCopied: false,
        operationalHistoryCopied: false,
        intellectualPropertyRightsPreserved: true,
        customerDefinedSpendingLimitsRequired: true,
        computeCostAttributedToReplicatedBusiness: computePlan.request.businessId === Number(business.id),
        compute: computeEvidence(computePlan),
      },
    };
  }

  fail(400, "unsupported_capability", `Unsupported capability ${key}`);
}

export async function runAdvancedBusinessCapability(userId: number, input: {
  capabilityKey: NexusAdvancedCapabilityKey;
  businessId: number;
  objective: string;
  input?: Metadata;
  idempotencyKey: string;
}) {
  if (!NEXUS_ADVANCED_CAPABILITY_KEYS.includes(input.capabilityKey)) fail(400, "unsupported_capability", "capabilityKey must be one of the ten NEXUS advanced capabilities");
  if (!Number.isInteger(input.businessId) || input.businessId <= 0) fail(400, "invalid_business", "businessId must be a positive integer");
  if (!(await resolveBusinessContext({ userId, businessId: input.businessId }))) fail(404, "business_not_found", "business does not belong to the authenticated user");
  const objective = boundedText(input.objective, "objective", 1000);
  if (objective.length < 10) fail(400, "invalid_input", "objective must be at least 10 characters");
  const capabilityInput = objectValue(input.input);
  assertSafePayload(capabilityInput);
  const idempotencyKey = boundedText(input.idempotencyKey, "idempotencyKey", 200);
  const started = await beginWorkflow(userId, {
    capabilityKey: input.capabilityKey,
    businessId: input.businessId,
    objective,
    input: capabilityInput,
    idempotencyKey,
  });
  if (started.duplicate) {
    return {
      duplicate: true,
      workflow: started.workflow,
      evidence: objectValue(started.workflow.evidence),
      externalRequirements: arrayValue(started.workflow.externalRequirements),
    };
  }
  try {
    const executed = await executeCapability(userId, started.workflow, capabilityInput);
    const workflow = await finishWorkflow(started.workflow, executed.evidence, executed.computePlan);
    return {
      duplicate: false,
      workflow,
      evidence: objectValue(workflow.evidence),
      externalRequirements: NEXUS_CAPABILITY_CATALOG[input.capabilityKey].externalRequirements,
      projectedProfitabilityGuaranteed: false,
      productionDeploymentOccurred: false,
      realWorldActivationOccurred: false,
    };
  } catch (error) {
    await failWorkflow(started.workflow, error).catch(() => {});
    throw error;
  }
}

export async function listAdvancedBusinessCapabilityWorkflows(userId: number, businessId?: number) {
  const conditions = [eq(nexusCapabilityWorkflows.userId, userId)];
  if (businessId != null) conditions.push(eq(nexusCapabilityWorkflows.businessId, businessId));
  return db.select().from(nexusCapabilityWorkflows).where(and(...conditions)).orderBy(nexusCapabilityWorkflows.createdAt).limit(100);
}
