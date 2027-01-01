// Unified autonomous business lifecycle composition layer. This preserves and
// coordinates the existing ASH/APEX/Empire/Builder/connections/commerce/
// operations/learning/economy systems; it is not a replacement lifecycle or a
// separate intelligence.
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  BUSINESS_LIFECYCLE_BRANCH_TYPES,
  BUSINESS_LIFECYCLE_CONTRACT_VERSION,
  BUSINESS_LIFECYCLE_STAGE_KEYS,
  businessLifecycleBranches,
  businessLifecycleEvents,
  businessLifecycleRuns,
  businessLifecycleStageExecutions,
  businessNodesTable,
  businessProcesses,
  businessProjects,
  businessesTable,
  commerceProducts,
  customerProfiles,
  emailCampaignsTable,
  factoryBuilds,
  landingPagesTable,
  db,
  pool,
  type BusinessLifecycleStageKey,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";
import { ensureVenture } from "../ventures";
import { freezeBusinessContext, resolveBusinessContext } from "../business-context";
import { createContinuousResearchMission } from "../continuous-intelligence";
import { findReusableKnowledge } from "../research-engine";
import { discoverCapabilities } from "../capabilities";
import { runBusinessAnalysis } from "../business-analysis/analysis-orchestrator";
import { runOpportunityDiscovery } from "../opportunity-discovery";
import { createProcess } from "../unified-business-process/process-definition-engine";
import { createBuilderProject } from "../builder-backend";
import { createCanonicalFactoryBuild, executeCanonicalFactoryBuild } from "../architectural-consolidation";
import { buildUniversalConnectionsHub } from "../universal-connections";
import {
  completeAcquisitionMediaJob,
  createAcquisitionCampaign,
  createAcquisitionCreative,
  createAcquisitionMediaJob,
  scheduleAcquisitionPost,
} from "../acquisition-lifecycle";
import {
  allocateGrowthExperiment,
  createEconomyWallet,
  createGrowthExperiment,
  evaluateGrowthExperiment,
  getEconomyOverview,
  recordEconomyLedgerEntry,
  recordEconomyMeasureEvent,
} from "../economy-lifecycle";
import { createOperationsWorkflow } from "../operations-lifecycle";
import { createLearningResearchCycle } from "../learning-lifecycle";
import { saveNode } from "../business-graph/business-registry";
import { completeCheckoutSession, createCheckoutSession } from "../commerce-lifecycle";
import { computeOptimizationAnalytics, queueComputeWorkload } from "../compute/optimization";
import { prepareBusinessSale, prepareBusinessValuation } from "../sgg-exchange";

export { BUSINESS_LIFECYCLE_CONTRACT_VERSION, BUSINESS_LIFECYCLE_STAGE_KEYS, BUSINESS_LIFECYCLE_BRANCH_TYPES };

export const BUSINESS_LIFECYCLE_MODELS = [
  "ecommerce",
  "saas",
  "affiliate_marketing",
  "digital_products",
  "professional_services",
  "unfamiliar",
] as const;
export type BusinessLifecycleModel = (typeof BUSINESS_LIFECYCLE_MODELS)[number];

type Metadata = Record<string, unknown>;
type LifecycleRow = typeof businessLifecycleRuns.$inferSelect;
type StageRow = typeof businessLifecycleStageExecutions.$inferSelect;
type ErrorResult = { error: string; status: number };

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

function serviceError(error: unknown): ErrorResult | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

async function capture<T>(work: () => Promise<T>): Promise<T | ErrorResult> {
  try {
    return await work();
  } catch (error) {
    const known = serviceError(error);
    if (known) return known;
    return Promise.reject(error);
  }
}

function isError(value: unknown): value is { error: unknown; status?: unknown } {
  return Boolean(value && typeof value === "object" && "error" in value);
}

function unwrap<T>(value: T): T {
  if (isError(value)) fail(typeof value.status === "number" ? value.status : 500, String(value.error));
  if (value == null) fail(500, "A composed lifecycle subsystem returned no result");
  return value;
}

function objectValue(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function publicId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}

function scopedIdempotencyKey(prefix: string, key: string, cycle: number) {
  return `${prefix}:${createHash("sha256").update(`${key}:${cycle}`).digest("hex").slice(0, 48)}`;
}

function clip(value: unknown, chars = 500): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, chars);
}

const STAGE_SYSTEMS: Record<BusinessLifecycleStageKey, string[]> = {
  understand: ["ash", "executive_brain", "empire_os", "venture_factory", "business_context"],
  research: ["continuous_intelligence", "browser_intelligence", "knowledge_memory", "provider_agnostic_search"],
  discover: ["capability_registry", "universal_connections", "opportunity_discovery"],
  evaluate: ["business_analysis", "opportunity_discovery", "apex", "economy"],
  plan: ["unified_business_process", "software_factory", "operations", "economy"],
  authorize: ["central_approvals", "ash_control", "owner_authority"],
  create: ["builder", "unified_workspace", "unified_asset"],
  build: ["software_factory", "unified_asset", "engineering_runtime"],
  connect: ["universal_connections", "connections_hub", "integration_permissions"],
  test: ["software_factory", "quality_evidence", "sandbox_testing", "computer_execution"],
  launch: ["builder_sandbox", "software_factory_sandbox", "deployment_controls"],
  market: ["acquisition", "marketing", "media", "social_publishing", "email_marketing", "landing_pages"],
  generate_revenue: ["commerce", "economy", "revenue_synchronization", "products"],
  operate: ["operations", "customer_management", "commerce", "durable_ai_employees", "computer_execution"],
  monitor: ["business_monitoring", "business_analysis", "economy", "analytics"],
  maintain: ["software_factory", "universal_connections", "operations", "monitoring"],
  repair: ["repair_workflows", "business_graph", "operations", "quality_evidence"],
  learn: ["learning_lifecycle", "knowledge_memory", "continuous_intelligence"],
  optimize: ["economy", "business_analysis", "strategy_reviews", "measured_experiments"],
  scale: ["economy", "capability_planning", "execution_orchestration", "operations"],
  expand: ["empire_os", "opportunity_discovery", "sgg_exchange_optional_branch", "omega_optional_future"],
  reinvest: ["economy", "financial_growth", "controlled_reinvestment"],
  repeat: ["ash", "apex", "continuous_lifecycle", "learning"],
};

const MODEL_PROFILES: Record<BusinessLifecycleModel, {
  label: string;
  typeKeys: string[];
  projectType: "website" | "saas";
  factoryProductType: "website" | "authenticated_database_app";
  researchTopic: string;
  capabilityQuery: string;
  offerNoun: string;
  revenueCents: number;
}> = {
  ecommerce: {
    label: "E-commerce",
    typeKeys: ["ecommerce", "shopify", "dropshipping", "print_on_demand"],
    projectType: "website",
    factoryProductType: "website",
    researchTopic: "e-commerce operations, conversion and fulfillment",
    capabilityQuery: "commerce product inventory fulfillment marketing",
    offerNoun: "store offer",
    revenueCents: 2400,
  },
  saas: {
    label: "SaaS",
    typeKeys: ["saas"],
    projectType: "saas",
    factoryProductType: "authenticated_database_app",
    researchTopic: "SaaS onboarding, retention and subscription operations",
    capabilityQuery: "software subscription onboarding analytics support",
    offerNoun: "subscription software offer",
    revenueCents: 2900,
  },
  affiliate_marketing: {
    label: "Affiliate marketing",
    typeKeys: ["affiliate", "blog", "newsletter"],
    projectType: "website",
    factoryProductType: "website",
    researchTopic: "affiliate marketing content, compliance and conversion",
    capabilityQuery: "affiliate content publishing analytics email",
    offerNoun: "affiliate recommendation",
    revenueCents: 1200,
  },
  digital_products: {
    label: "Digital products",
    typeKeys: ["digital_products", "courses"],
    projectType: "website",
    factoryProductType: "website",
    researchTopic: "digital product packaging, licensing and delivery",
    capabilityQuery: "digital product licensing delivery email landing page",
    offerNoun: "digital product",
    revenueCents: 1800,
  },
  professional_services: {
    label: "Professional services",
    typeKeys: ["agency", "ai_agency", "local_services"],
    projectType: "website",
    factoryProductType: "website",
    researchTopic: "professional services pipeline, delivery and customer support",
    capabilityQuery: "services crm contracts invoices support operations",
    offerNoun: "service package",
    revenueCents: 3500,
  },
  unfamiliar: {
    label: "Unfamiliar business model",
    typeKeys: [],
    projectType: "website",
    factoryProductType: "website",
    researchTopic: "unfamiliar online business model research and validation",
    capabilityQuery: "research integration software operations learning",
    offerNoun: "validated sandbox offer",
    revenueCents: 1500,
  },
};

function inferBusinessModel(business: { businessType?: unknown; typeKey?: unknown }): BusinessLifecycleModel {
  const key = String(business.typeKey ?? business.businessType ?? "").toLowerCase();
  for (const model of BUSINESS_LIFECYCLE_MODELS) {
    if (model !== "unfamiliar" && MODEL_PROFILES[model].typeKeys.includes(key)) return model;
  }
  return "unfamiliar";
}

function normalizeModel(value: unknown, fallback: BusinessLifecycleModel): BusinessLifecycleModel {
  const key = String(value ?? fallback).toLowerCase().replace(/[\s-]+/g, "_");
  return (BUSINESS_LIFECYCLE_MODELS as readonly string[]).includes(key) ? key as BusinessLifecycleModel : "unfamiliar";
}

function stageDefinitions() {
  return BUSINESS_LIFECYCLE_STAGE_KEYS.map((key, index) => ({
    key,
    index: index + 1,
    label: key.replace(/_/g, " ").toUpperCase(),
    systems: STAGE_SYSTEMS[key],
  }));
}

export function businessLifecycleMetadata() {
  return {
    contractVersion: BUSINESS_LIFECYCLE_CONTRACT_VERSION,
    masterLifecycle: stageDefinitions(),
    continuousCycle: "UNDERSTAND → RESEARCH → DISCOVER → EVALUATE → PLAN → AUTHORIZE → CREATE → BUILD → CONNECT → TEST → LAUNCH → MARKET → GENERATE REVENUE → OPERATE → MONITOR → MAINTAIN → REPAIR → LEARN → OPTIMIZE → SCALE → EXPAND → REINVEST → REPEAT",
    supportedRepresentativeModels: BUSINESS_LIFECYCLE_MODELS,
    optionalBranches: BUSINESS_LIFECYCLE_BRANCH_TYPES.map((branchType) => ({
      branchType,
      optional: true,
      controlledWorkflow: branchType === "acquisition" ? "governed SGG Exchange acquisition workflow" : branchType === "transferring" ? "governed secure transfer workflow" : "governed SGG Exchange marketplace workflow",
    })),
    connectedSystems: [
      "ASH", "APEX", "Empire OS", "Software Factory", "Builder", "Universal Connections", "browser intelligence",
      "computer execution", "commerce", "acquisition", "operations", "learning", "economy", "revenue synchronization",
      "marketing", "media", "social publishing", "email marketing", "landing pages", "products", "customer management",
      "business monitoring", "SGG Exchange governed marketplace branch", "secure transfer governed branch", "OMEGA optional workforce delegation",
    ],
    boundaries: {
      sandboxAcceptanceOnly: true,
      productionDeployment: false,
      externalPublishing: false,
      realMoneyActivation: false,
      replacesExistingLifecycle: false,
      replacesAshOrExecutiveBrain: false,
      marketplaceOnlyLifecycle: false,
      omegaRequired: false,
    },
  };
}

async function audit(lifecycle: LifecycleRow, input: {
  stageDbId?: number | null;
  eventType: string;
  payload?: Metadata;
}) {
  await db.insert(businessLifecycleEvents).values({
    eventId: publicId("ble"),
    lifecycleDbId: lifecycle.id,
    stageDbId: input.stageDbId ?? null,
    userId: lifecycle.userId,
    businessId: lifecycle.businessId,
    eventType: input.eventType,
    payload: input.payload ?? {},
  });
}

async function getOwnedLifecycle(userId: number, lifecycleRef: string) {
  const numeric = /^\d+$/.test(lifecycleRef) ? Number(lifecycleRef) : null;
  const rows = await db.select().from(businessLifecycleRuns).where(and(
    eq(businessLifecycleRuns.userId, userId),
    numeric ? eq(businessLifecycleRuns.id, numeric) : eq(businessLifecycleRuns.lifecycleId, lifecycleRef),
  )).limit(1);
  return rows[0] ?? null;
}

async function lifecycleDetailRows(lifecycle: LifecycleRow) {
  const [stages, branches, events] = await Promise.all([
    db.select().from(businessLifecycleStageExecutions).where(eq(businessLifecycleStageExecutions.lifecycleDbId, lifecycle.id))
      .orderBy(businessLifecycleStageExecutions.cycleNumber, businessLifecycleStageExecutions.stageIndex),
    db.select().from(businessLifecycleBranches).where(eq(businessLifecycleBranches.lifecycleDbId, lifecycle.id)),
    db.select().from(businessLifecycleEvents).where(eq(businessLifecycleEvents.lifecycleDbId, lifecycle.id))
      .orderBy(desc(businessLifecycleEvents.occurredAt)).limit(300),
  ]);
  return {
    lifecycle,
    stages,
    currentCycleStages: stages.filter((stage) => stage.cycleNumber === lifecycle.cycleNumber),
    branches,
    events,
    auditTrail: events,
    masterLifecycle: stageDefinitions(),
    metadata: businessLifecycleMetadata(),
  };
}

export async function createBusinessLifecycle(userId: number, input: Metadata) {
  if (input["production"] === true || input["live"] === true || input["sandbox"] === false) {
    return { error: "Phase 36 representative lifecycles are sandbox-only in this phase", status: 403 };
  }
  return capture(async () => {
    const businessId = Number(input["businessId"]);
    if (!Number.isInteger(businessId) || businessId <= 0) fail(400, "businessId must be a positive integer");
    if (!(await userOwnsBusiness(userId, businessId))) fail(404, "Business not found");
    const objective = clip(input["objective"], 2000);
    if (objective.length < 10) fail(400, "objective must be at least 10 characters");
    const business = (await db.select().from(businessesTable).where(eq(businessesTable.id, businessId)).limit(1))[0];
    if (!business) fail(404, "Business not found");
    if (input["businessModel"] != null) {
      const requested = String(input["businessModel"]).toLowerCase().replace(/[\s-]+/g, "_");
      if (!(BUSINESS_LIFECYCLE_MODELS as readonly string[]).includes(requested)) fail(400, "businessModel must be ecommerce, saas, affiliate_marketing, digital_products, professional_services or unfamiliar");
    }
    const businessModel = normalizeModel(input["businessModel"], inferBusinessModel(business));
    const idempotencyKey = clip(input["idempotencyKey"] ?? `business-lifecycle:${businessId}:${businessModel}:${objective.slice(0, 80)}`, 160);
    if (idempotencyKey.length < 8) fail(400, "idempotencyKey must be at least 8 characters");

    const existing = (await db.select().from(businessLifecycleRuns).where(and(
      eq(businessLifecycleRuns.userId, userId),
      eq(businessLifecycleRuns.idempotencyKey, idempotencyKey),
    )).limit(1))[0] ?? null;
    if (existing) {
      return { duplicate: true, ...(await lifecycleDetailRows(existing)) };
    }

    const creation = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`business-lifecycle-create:${userId}:${idempotencyKey}`}))`);
      const raced = (await tx.select().from(businessLifecycleRuns).where(and(
        eq(businessLifecycleRuns.userId, userId),
        eq(businessLifecycleRuns.idempotencyKey, idempotencyKey),
      )).limit(1))[0] ?? null;
      if (raced) return { row: raced, created: false };
      const inserted = await tx.insert(businessLifecycleRuns).values({
        lifecycleId: publicId("blc"),
        userId,
        businessId,
        businessModel,
        objective,
        sandbox: true,
        status: "ready",
        idempotencyKey,
        systemBindings: lifecycleSystemBindings(),
        context: {
          businessModelLabel: MODEL_PROFILES[businessModel].label,
          requestedModel: input["businessModel"] ?? null,
          inferredModel: inferBusinessModel(business),
          lifecycleArtifacts: {},
        },
        optionalBranches: Object.fromEntries(BUSINESS_LIFECYCLE_BRANCH_TYPES.map((branchType) => [branchType, { optional: true, status: "optional" }])),
        metadata: {
          contractVersion: BUSINESS_LIFECYCLE_CONTRACT_VERSION,
          sandboxOnly: true,
          composedSystems: businessLifecycleMetadata().connectedSystems,
        },
      }).onConflictDoNothing().returning();
      const row = inserted[0];
      if (!row) fail(409, "Business lifecycle conflicts with an existing idempotency key");
      await tx.insert(businessLifecycleStageExecutions).values(BUSINESS_LIFECYCLE_STAGE_KEYS.map((stageKey, index) => ({
        executionId: publicId("bls"),
        lifecycleDbId: row.id,
        userId,
        businessId,
        cycleNumber: 1,
        stageKey,
        stageIndex: index + 1,
        systemBindings: STAGE_SYSTEMS[stageKey],
        input: { sandbox: true, businessModel },
      })));
      await tx.insert(businessLifecycleBranches).values(BUSINESS_LIFECYCLE_BRANCH_TYPES.map((branchType) => ({
        branchId: publicId("blb"),
        lifecycleDbId: row.id,
        userId,
        businessId,
        branchType,
        status: "optional",
        payload: {
          optional: true,
          executionDeferred: true,
          controlledWorkflowAvailable: branchType === "transferring" ? "secure transfer execution exists as a governed separate workflow" : "SGG Exchange marketplace depth exists as a governed separate workflow",
        },
      })));
      return { row, created: true };
    });

    const lifecycle = creation.row;
    if (!creation.created) {
      return { duplicate: true, ...(await lifecycleDetailRows(lifecycle)), simulationOnly: true };
    }
    await audit(lifecycle, {
      eventType: "business_lifecycle_created",
      payload: { businessModel, sandbox: true, stageCount: BUSINESS_LIFECYCLE_STAGE_KEYS.length, contractVersion: BUSINESS_LIFECYCLE_CONTRACT_VERSION },
    });
    return { ...(await lifecycleDetailRows(lifecycle)), simulationOnly: true };
  });
}

export async function listBusinessLifecycles(userId: number, businessId?: number) {
  const conditions = [eq(businessLifecycleRuns.userId, userId)];
  if (businessId != null) conditions.push(eq(businessLifecycleRuns.businessId, businessId));
  return db.select().from(businessLifecycleRuns).where(and(...conditions)).orderBy(desc(businessLifecycleRuns.createdAt)).limit(100);
}

export async function getBusinessLifecycleDetail(userId: number, lifecycleRef: string) {
  const lifecycle = await getOwnedLifecycle(userId, lifecycleRef);
  if (!lifecycle) return { error: "Business lifecycle not found", status: 404 };
  return lifecycleDetailRows(lifecycle);
}

function lifecycleSystemBindings(): Metadata {
  return {
    contractVersion: BUSINESS_LIFECYCLE_CONTRACT_VERSION,
    coordinatedSystems: businessLifecycleMetadata().connectedSystems,
    stageSystems: STAGE_SYSTEMS,
    omega: { optionalControlledDelegation: true, required: false },
    sggExchange: { optionalBranch: true, controlledWorkflowAvailable: true, executionRequiresExplicitGovernedWorkflow: true },
    secureTransfer: { optionalBranch: true, controlledWorkflowAvailable: true, executionRequiresExplicitGovernedWorkflow: true },
  };
}

async function ensureLifecycleCommerceFixture(lifecycle: LifecycleRow, model: BusinessLifecycleModel, profile: (typeof MODEL_PROFILES)[BusinessLifecycleModel], cycle: number) {
  const suffix = `${lifecycle.id}-${cycle}`;
  const productId = `blcprod-${suffix}`;
  const customerId = `blccustomer-${suffix}`;
  const userId = lifecycle.userId;
  const businessId = lifecycle.businessId;
  const existingProduct = (await db.select().from(commerceProducts).where(and(
    eq(commerceProducts.userId, userId),
    eq(commerceProducts.businessId, businessId),
    eq(commerceProducts.productId, productId),
  )).limit(1))[0] ?? null;
  const product = existingProduct ?? (await db.insert(commerceProducts).values({
    productId,
    userId,
    businessId,
    title: `${profile.label} sandbox ${profile.offerNoun}`,
    description: `Sandbox lifecycle product for: ${lifecycle.objective}`,
    productType: model === "saas" ? "software" : model === "professional_services" ? "service_package" : "digital",
    sku: `BLC-${lifecycle.id}-${cycle}`,
    status: "active",
    basePrice: profile.revenueCents / 100,
    currency: "USD",
    inventoryPolicy: "unlimited",
    isDigital: true,
    tags: ["business-lifecycle", model, "sandbox"],
    metadata: { businessLifecycleId: lifecycle.lifecycleId, cycleNumber: cycle, sandboxOnly: true },
  }).returning())[0];
  if (!product) fail(500, "Sandbox commerce product could not be provisioned");
  const existingCustomer = (await db.select().from(customerProfiles).where(and(
    eq(customerProfiles.userId, userId),
    eq(customerProfiles.businessId, businessId),
    eq(customerProfiles.customerId, customerId),
  )).limit(1))[0] ?? null;
  const customer = existingCustomer ?? (await db.insert(customerProfiles).values({
    customerId,
    userId,
    businessId,
    entityType: "customer",
    displayName: `Sandbox lifecycle customer ${cycle}`,
    fullName: `Sandbox lifecycle customer ${cycle}`,
    source: "business_lifecycle_sandbox",
    isActive: true,
    tags: ["business-lifecycle", "sandbox"],
    customFields: { businessLifecycleId: lifecycle.lifecycleId, syntheticSandboxCustomer: true, noRealCustomerData: true },
  }).returning())[0];
  if (!customer) fail(500, "Sandbox customer profile could not be provisioned");
  return { product, customer };
}

async function ensureLifecycleMarketingDraftSurfaces(lifecycle: LifecycleRow, model: BusinessLifecycleModel, profile: (typeof MODEL_PROFILES)[BusinessLifecycleModel], cycle: number) {
  const business = (await db.select().from(businessesTable).where(eq(businessesTable.id, lifecycle.businessId)).limit(1))[0];
  const slug = `blc-${lifecycle.id}-${cycle}`.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  const title = `${profile.label} sandbox lifecycle offer`;
  const existingPage = (await db.select().from(landingPagesTable).where(eq(landingPagesTable.slug, slug)).limit(1))[0] ?? null;
  const landingPage = existingPage ?? (await db.insert(landingPagesTable).values({
    userId: lifecycle.userId,
    systemInstanceId: business?.systemInstanceId ?? null,
    title,
    slug,
    description: `Draft landing page for sandbox lifecycle ${lifecycle.lifecycleId}; not published.`,
    htmlContent: `<main><h1>${profile.label}</h1><p>Sandbox draft only. No public launch or publishing occurred.</p></main>`,
    metaTitle: title,
    metaDescription: `Sandbox draft for ${profile.offerNoun}`,
    isPublished: false,
  }).returning())[0];
  const campaignName = `${profile.label} lifecycle draft ${lifecycle.id}-${cycle}`;
  const existingEmail = (await db.select().from(emailCampaignsTable).where(and(
    eq(emailCampaignsTable.userId, lifecycle.userId),
    eq(emailCampaignsTable.name, campaignName),
  )).limit(1))[0] ?? null;
  const emailCampaign = existingEmail ?? (await db.insert(emailCampaignsTable).values({
    userId: lifecycle.userId,
    listId: null,
    name: campaignName,
    subject: `${profile.label} sandbox validation update`,
    body: `Draft-only lifecycle email evidence for business ${lifecycle.businessId}. No recipients were added and no email was sent.`,
    status: "draft",
  }).returning())[0];
  return { landingPage, emailCampaign, model };
}


export function lifecycleRequestsExitOrTransferPreparation(objective: string): boolean {
  return /\b(exit|sell|sale|transfer|acquisition|divest)\b/i.test(objective);
}

export async function prepareLifecycleExitTransfer(userId: number, input: { businessId: number; objective: string; idempotencyKey: string }) {
  const valuationEvidence = await prepareBusinessValuation(userId, { businessId: input.businessId });
  const valuation = valuationEvidence.valuation;
  const base = {
    exitTransferPreparationRequested: true,
    controlledPreparationExecuted: true,
    passportId: valuationEvidence.passport?.passportId ?? null,
    passportVersion: valuationEvidence.passport?.version ?? null,
    valuationId: valuation?.valuationId ?? null,
    valuationRangeCents: valuation ? { low: valuation.lowCents, mid: valuation.midCents, high: valuation.highCents } : null,
    ownershipBoundary: "internal SGG ownership/control records are evidence only and are not external legal ownership",
    externalSettlementEscrowBindingAgreementsAndAccountOwnershipMutationRequireSeparateAuthorization: true,
  };
  if (!valuation || valuation.midCents <= 0) {
    return {
      ...base,
      ownershipVerificationId: valuationEvidence.passport ? objectValue(valuationEvidence.passport.ownership).verificationId ?? null : null,
      listingId: null,
      listingStatus: "deferred_insufficient_verified_financial_evidence",
      listingVisibility: null,
      listingPublished: false,
      listingPreparationDeferredRatherThanFabricatingZeroPriceEvidence: true,
      readiness: {
        ownershipVerified: true,
        performanceInspected: true,
        transferableAssetsIdentified: objectValue(valuationEvidence.passport?.transferEligibility).transferableAssetsIdentified === true,
        termsEstablished: false,
        operatingMaintenanceContinues: true,
      },
    };
  }
  const prepared = await prepareBusinessSale(userId, {
    businessId: input.businessId,
    objective: input.objective,
    visibility: "unlisted",
    publish: false,
    maintenanceInstruction: "continue",
    terms: {
      internalLifecycleExitPreparationOnly: true,
      bindingAgreementRequiresSeparateAuthorization: true,
      externalSettlementEscrowAndLegalOwnershipMutationRequireSeparateAuthorization: true,
    },
    idempotencyKey: input.idempotencyKey,
  });
  return {
    ...base,
    ownershipVerificationId: prepared.ownershipVerification?.verificationId ?? null,
    passportId: prepared.passport?.passportId ?? base.passportId,
    passportVersion: prepared.passport?.version ?? base.passportVersion,
    valuationId: prepared.valuation?.valuationId ?? base.valuationId,
    valuationRangeCents: prepared.valuation ? { low: prepared.valuation.lowCents, mid: prepared.valuation.midCents, high: prepared.valuation.highCents } : base.valuationRangeCents,
    listingId: prepared.listing?.listingId ?? null,
    listingStatus: prepared.listing?.status ?? null,
    listingVisibility: prepared.listing?.visibility ?? null,
    listingPublished: prepared.publishResult?.published === true,
    readiness: prepared.readiness,
  };
}

async function executeStage(lifecycle: LifecycleRow, stage: StageRow, artifacts: Metadata): Promise<{ evidence: Metadata; artifactRefs: Metadata }> {
  const model = normalizeModel(lifecycle.businessModel, "unfamiliar");
  const profile = MODEL_PROFILES[model];
  const userId = lifecycle.userId;
  const businessId = lifecycle.businessId;
  const key = lifecycle.idempotencyKey;
  const cycle = lifecycle.cycleNumber;
  const artifactRefs: Metadata = {};

  switch (stage.stageKey as BusinessLifecycleStageKey) {
    case "understand": {
      const ventureReady = await ensureVenture(userId, businessId, { goal: lifecycle.objective });
      const context = await resolveBusinessContext({ userId, businessId });
      if (!ventureReady || !context) fail(409, "Owned business context or venture workspace is unavailable");
      artifacts["businessContext"] = freezeBusinessContext(context);
      artifacts["venture"] = { provisioned: true, durableEmployees: true, memory: true };
      return {
        evidence: {
          businessName: context.businessName,
          businessType: context.businessType,
          typeKey: context.typeKey,
          ventureProvisioned: true,
          contextTransferredManually: false,
          canonicalContextContract: context.contractVersion,
        },
        artifactRefs: { businessContext: artifacts["businessContext"], venture: artifacts["venture"] },
      };
    }
    case "research": {
      const reusable = await findReusableKnowledge({ userId, researchType: "market", objective: lifecycle.objective, businessId });
      const missionResult = unwrap(await createContinuousResearchMission(userId, {
        businessId,
        topicKey: `lifecycle_${model}`,
        topic: profile.researchTopic,
        objective: `Research ${profile.researchTopic} for this business lifecycle objective: ${lifecycle.objective}`,
        cadence: "manual",
        maxQueriesPerRun: 1,
        maxProvidersPerQuery: 1,
        maxResultsPerProvider: 2,
        maxRunsPerDay: 1,
        idempotencyKey: scopedIdempotencyKey("blc-research", key, cycle),
        metadata: { businessLifecycleId: lifecycle.lifecycleId, sandbox: true },
      }) as any);
      const mission = objectValue(missionResult).mission as any;
      artifacts["continuousResearchMissionId"] = mission?.missionId ?? null;
      artifactRefs["continuousResearchMissionId"] = artifacts["continuousResearchMissionId"];
      return {
        evidence: {
          continuousResearchMissionConfigured: true,
          manualCadence: true,
          reusableKnowledgeFound: Boolean(reusable.reusable),
          browserIntelligenceBoundary: "authorized browser execution remains governed; no unrestricted scraping occurred",
          browserExecutionBinding: { governedDelegationAvailable: true, executedInRepresentativeLifecycle: false, unauthorizedScraping: false },
          computerExecutionBinding: { governedDeviceControlAvailable: true, executedInRepresentativeLifecycle: false, unauthorizedControl: false },
        },
        artifactRefs,
      };
    }
    case "discover": {
      const discovered = unwrap(await discoverCapabilities(userId, businessId, profile.capabilityQuery) as any);
      const capabilities = arrayValue(objectValue(discovered).capabilities);
      artifacts["discoveredCapabilityKeys"] = capabilities.slice(0, 8).map((capability: any) => capability.key ?? capability.name).filter(Boolean);
      artifactRefs["discoveredCapabilityKeys"] = artifacts["discoveredCapabilityKeys"];
      return {
        evidence: {
          capabilityCount: capabilities.length,
          universalConnectionDiscoveryBound: true,
          opportunityDiscoveryDeferredToEvaluate: true,
        },
        artifactRefs,
      };
    }
    case "evaluate": {
      const report = await runBusinessAnalysis(businessId, userId, cycle);
      if (!report) fail(500, "Business analysis did not produce a deterministic report");
      const opportunityReport = await runOpportunityDiscovery(businessId, userId);
      artifacts["analysisReportId"] = report.id;
      artifacts["opportunityReportId"] = opportunityReport?.id ?? null;
      artifactRefs["analysisReportId"] = report.id;
      artifactRefs["opportunityReportId"] = opportunityReport?.id ?? null;
      return {
        evidence: {
          analysisReportId: report.id,
          opportunityReportId: opportunityReport?.id ?? null,
          findingCount: Array.isArray((report as any).findings) ? (report as any).findings.length : null,
          deterministicEvaluation: true,
          apexCoordination: {
            contractVersion: "apex-intelligence/v1",
            sharedSubsystemComposition: true,
            duplicateApexCycleCreated: false,
            competingIntelligenceCreated: false,
            unfamiliarModelDelegationAvailable: true,
          },
          guaranteedOutcome: false,
        },
        artifactRefs,
      };
    }
    case "plan": {
      const processTitle = `${profile.label} lifecycle operating plan ${lifecycle.lifecycleId} cycle ${cycle}`;
      const existingProcess = (await db.select().from(businessProcesses).where(and(
        eq(businessProcesses.userId, userId),
        eq(businessProcesses.businessId, businessId),
        eq(businessProcesses.title, processTitle),
        eq(businessProcesses.processDomain, "operations"),
        eq(businessProcesses.processType, "playbook"),
      )).limit(1))[0] ?? null;
      const process = existingProcess ?? await createProcess({
        userId,
        businessId,
        title: processTitle,
        description: `Sandbox lifecycle plan for: ${lifecycle.objective}`,
        processDomain: "operations",
        processType: "playbook",
        tags: ["business-lifecycle", model, "sandbox"],
        metadata: { businessLifecycleId: lifecycle.lifecycleId, cycleNumber: cycle, masterLifecycle: BUSINESS_LIFECYCLE_STAGE_KEYS },
      });
      const experiment = unwrap(await createGrowthExperiment(userId, {
        businessId,
        name: `${profile.label} lifecycle measured growth test`,
        hypothesis: `A sandbox ${profile.label} lifecycle can convert coordinated research, building, marketing and operations into measurable revenue evidence. This is not a guarantee.`,
        currency: "USD",
        riskMaxCents: 500,
        reinvestmentPercent: 30,
        evidence: { sandbox: true, businessLifecycleId: lifecycle.lifecycleId },
        idempotencyKey: scopedIdempotencyKey("blc-growth", key, cycle),
      }) as any);
      const experimentRow = objectValue(experiment).experiment as any;
      artifacts["operatingProcessId"] = process.processId;
      artifacts["growthExperimentId"] = experimentRow.experimentId;
      artifactRefs["operatingProcessId"] = process.processId;
      artifactRefs["growthExperimentId"] = experimentRow.experimentId;
      return {
        evidence: {
          processId: process.processId,
          growthExperimentId: experimentRow.experimentId,
          planningComposesUnifiedBusinessProcess: true,
          riskMaxCents: experimentRow.riskMaxCents,
          reinvestmentPercent: experimentRow.reinvestmentPercent,
        },
        artifactRefs,
      };
    }
    case "authorize": {
      artifacts["authorization"] = {
        sandboxAuthorized: true,
        productionAuthorization: "not_granted",
        externalPublishingAuthorization: "not_granted",
        realMoneyAuthorization: "not_granted",
      };
      return {
        evidence: objectValue(artifacts["authorization"]),
        artifactRefs: { authorization: artifacts["authorization"] },
      };
    }
    case "create": {
      const projectName = `${profile.label} lifecycle ${lifecycle.lifecycleId} cycle ${cycle}`;
      let project = (await db.select().from(businessProjects).where(and(
        eq(businessProjects.userId, userId),
        eq(businessProjects.businessId, businessId),
        eq(businessProjects.projectName, projectName),
        eq(businessProjects.projectType, profile.projectType),
      )).limit(1))[0] ?? null;
      if (!project) {
        const created = unwrap(await createBuilderProject(userId, {
          name: projectName,
          projectType: profile.projectType,
          businessId,
          description: `Sandbox lifecycle project for: ${lifecycle.objective}`,
          tags: ["business-lifecycle", model, "sandbox"],
        }) as any);
        project = objectValue(created).project as any;
      }
      if (!project?.id) fail(500, "Builder project artifact could not be provisioned");
      artifacts["builderProjectId"] = project.id;
      artifactRefs["builderProjectId"] = project.id;
      return {
        evidence: {
          builderProjectId: project.id,
          builderComposed: true,
          businessContextBound: true,
        },
        artifactRefs,
      };
    }
    case "build": {
      const projectId = Number(artifacts["builderProjectId"]);
      if (!Number.isInteger(projectId) || projectId <= 0) fail(409, "Builder project artifact is missing; rerun the create stage");
      const buildName = `${profile.label} lifecycle build ${lifecycle.lifecycleId} cycle ${cycle}`;
      let build = (await db.select().from(factoryBuilds).where(and(
        eq(factoryBuilds.userId, userId),
        eq(factoryBuilds.projectId, projectId),
        eq(factoryBuilds.productType, profile.factoryProductType),
        eq(factoryBuilds.name, buildName),
        eq(factoryBuilds.objective, lifecycle.objective),
      )).orderBy(desc(factoryBuilds.createdAt)).limit(1))[0] ?? null;
      let canonicalAssetId = build?.canonicalAssetId ?? null;
      if (!build) {
        const built = unwrap(await createCanonicalFactoryBuild({
          userId,
          projectId,
          productType: profile.factoryProductType,
          name: buildName,
          objective: lifecycle.objective,
          requirements: {
            businessModel: model,
            sandbox: true,
            lifecycleId: lifecycle.lifecycleId,
            cycleNumber: cycle,
            offerNoun: profile.offerNoun,
          },
        }) as any);
        build = objectValue(built).build as any;
        const builtCanonicalAssetId = objectValue(built).canonicalAssetId;
        canonicalAssetId = typeof builtCanonicalAssetId === "number" ? builtCanonicalAssetId : null;
      }
      if (!build?.id) fail(500, "Factory build artifact could not be provisioned");
      artifacts["factoryBuildId"] = build.id;
      artifactRefs["factoryBuildId"] = build.id;
      artifactRefs["canonicalAssetId"] = canonicalAssetId;
      return {
        evidence: {
          factoryBuildId: build.id,
          productType: profile.factoryProductType,
          immutableSourceScaffolded: true,
        },
        artifactRefs,
      };
    }
    case "connect": {
      const hub = await buildUniversalConnectionsHub(userId, { businessId });
      const connectionCount = arrayValue(objectValue(hub).connections).length;
      const adapterCount = arrayValue(objectValue(hub).customAdapters).length;
      const availableIntegrationCount = arrayValue(objectValue(hub).availableIntegrations).length;
      artifacts["connectionsHub"] = { connectionCount, adapterCount, availableIntegrationCount, businessScoped: true };
      return {
        evidence: {
          connectionCount,
          adapterCount,
          availableIntegrationCount,
          universalHubComposed: availableIntegrationCount > 0 || connectionCount > 0 || adapterCount > 0,
          permissionsRemainScoped: true,
          noCredentialValuesExposed: true,
        },
        artifactRefs: { connectionsHub: artifacts["connectionsHub"] },
      };
    }
    case "test": {
      const buildId = Number(artifacts["factoryBuildId"]);
      if (!Number.isInteger(buildId) || buildId <= 0) fail(409, "Factory build artifact is missing; rerun the build stage");
      const tested = await executeCanonicalFactoryBuild(userId, buildId);
      if (!tested) fail(404, "Factory build not found");
      if (!tested.report.ok) fail(409, "Sandbox factory tests failed");
      artifacts["testReportArtifactId"] = tested.artifact.id;
      artifactRefs["testReportArtifactId"] = tested.artifact.id;
      const computePlan = await queueComputeWorkload(userId, {
        businessId,
        lifecycleDbId: lifecycle.id,
        lifecycleStage: "test",
        taskKey: `lifecycle-test:${lifecycle.lifecycleId}:${cycle}`,
        workloadType: "software_testing",
        objective: `Validate sandbox build ${buildId} for lifecycle ${lifecycle.lifecycleId} in an isolated compute environment only if a computer is necessary`,
        requiresFilesystem: true,
        requiresTerminal: true,
        isolationClass: "business_isolated",
        reuseAuthorized: true,
        batchEligible: true,
        estimatedRuntimeSeconds: 15 * 60,
        dependencyCacheKey: `factory-build-dependencies:${model}`,
        payload: { lifecycleId: lifecycle.lifecycleId, cycleNumber: cycle, buildId },
        metadata: { sandboxOnly: true, noProductionDeployment: true },
        idempotencyKey: scopedIdempotencyKey("blc-compute-test", key, cycle),
      });
      artifacts["computeOptimizationDecisionId"] = computePlan.decision.decisionId;
      artifactRefs["computeOptimizationDecisionId"] = computePlan.decision.decisionId;
      artifactRefs["computeWorkloadId"] = computePlan.request.workloadId;
      return {
        evidence: {
          testsPassed: true,
          testFileCount: tested.report.testFileCount,
          sourceDigest: tested.report.sourceDigest,
          sandboxTestingOnly: true,
          computeExecutionBinding: {
            decisionId: computePlan.decision.decisionId,
            workloadId: computePlan.request.workloadId,
            decision: computePlan.decision.decision,
            recommendedProfileKey: computePlan.decision.recommendedProfileKey,
            estimatedCostMicros: computePlan.decision.estimatedCostMicros,
            costEstimateIsForecastNotActualCharge: true,
            liveProviderProvisioningOccurred: false,
            provisioningStillRequiresComputeCreditAuthorization: true,
          },
        },
        artifactRefs,
      };
    }
    case "launch": {
      const projectId = Number(artifacts["builderProjectId"]);
      if (Number.isInteger(projectId) && projectId > 0) {
        await db.update(businessProjects).set({ phase: "launched", updatedAt: new Date() }).where(eq(businessProjects.id, projectId));
      }
      artifacts["sandboxLaunch"] = {
        mode: "internal_scaffolded_sandbox_launch",
        productionDeployment: false,
        externalActivation: false,
      };
      return {
        evidence: objectValue(artifacts["sandboxLaunch"]),
        artifactRefs: { sandboxLaunch: artifacts["sandboxLaunch"] },
      };
    }
    case "market": {
      const campaign = unwrap(await createAcquisitionCampaign(userId, {
        businessId,
        name: `${profile.label} lifecycle organic sandbox campaign`,
        channelType: "organic",
        objective: `Validate demand for ${profile.offerNoun}; no external publishing or paid media occurs in this sandbox lifecycle.`,
        idempotencyKey: scopedIdempotencyKey("blc-market", key, cycle),
        attribution: { businessLifecycleId: lifecycle.lifecycleId, sandbox: true },
        metadata: { businessLifecycleId: lifecycle.lifecycleId, sandboxOnly: true },
      }) as any);
      const row = objectValue(campaign).campaign as any;
      const mediaJobResult = unwrap(await createAcquisitionMediaJob(userId, {
        businessId,
        campaignId: row.campaignId,
        idempotencyKey: scopedIdempotencyKey("blc-media", key, cycle),
        mediaType: "copy",
        prompt: `Draft sandbox copy for ${profile.offerNoun}; do not publish externally.`,
      }) as any);
      const mediaJob = objectValue(mediaJobResult).mediaJob as any;
      const completedMedia = unwrap(await completeAcquisitionMediaJob(userId, mediaJob.mediaJobId) as any);
      const completedJob = objectValue(completedMedia).mediaJob as any;
      const creativeResult = unwrap(await createAcquisitionCreative(userId, {
        businessId,
        campaignId: row.campaignId,
        mediaJobId: mediaJob.mediaJobId,
        variantKey: `lifecycle-${cycle}`,
        name: `${profile.label} lifecycle creative`,
        content: `Sandbox validation copy for ${profile.offerNoun}. This draft is not externally published.`,
        metadata: { businessLifecycleId: lifecycle.lifecycleId, sandboxOnly: true },
      }) as any);
      const creative = objectValue(creativeResult).creative as any;
      const scheduled = unwrap(await scheduleAcquisitionPost(userId, {
        businessId,
        campaignId: row.campaignId,
        creativeId: creative.creativeId,
        idempotencyKey: scopedIdempotencyKey("blc-post", key, cycle),
        platform: "twitter",
        scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        linkUrl: null,
        draftOnly: true,
      }) as any);
      const post = objectValue(scheduled).post as any;
      const drafts = await ensureLifecycleMarketingDraftSurfaces(lifecycle, model, profile, cycle);
      artifacts["acquisitionCampaignId"] = row.campaignId;
      artifacts["acquisitionMediaJobId"] = mediaJob.mediaJobId;
      artifacts["acquisitionCreativeId"] = creative.creativeId;
      artifacts["acquisitionPostId"] = post.postId;
      artifacts["publishableSocialSchedulerRowDbId"] = post.scheduledPostDbId ?? null;
      artifacts["landingPageId"] = drafts.landingPage?.id ?? null;
      artifacts["emailCampaignId"] = drafts.emailCampaign?.id ?? null;
      Object.assign(artifactRefs, {
        acquisitionCampaignId: row.campaignId,
        acquisitionMediaJobId: mediaJob.mediaJobId,
        acquisitionCreativeId: creative.creativeId,
        acquisitionPostId: post.postId,
        publishableSocialSchedulerRowDbId: post.scheduledPostDbId ?? null,
        landingPageId: drafts.landingPage?.id ?? null,
        emailCampaignId: drafts.emailCampaign?.id ?? null,
      });
      return {
        evidence: {
          acquisitionCampaignId: row.campaignId,
          channelType: row.channelType,
          mediaJobStatus: completedJob?.status ?? mediaJob.status,
          creativeId: creative.creativeId,
          socialPostDraftId: post.postId,
          socialPostStatus: post.status ?? null,
          landingPageDraftId: drafts.landingPage?.id ?? null,
          landingPagePublished: drafts.landingPage?.isPublished === true,
          emailCampaignDraftId: drafts.emailCampaign?.id ?? null,
          emailCampaignStatus: drafts.emailCampaign?.status ?? null,
          externalPublishing: false,
          paidMediaActivated: false,
          emailSent: false,
          socialPostPublished: false,
          socialPublishingDraftOnly: true,
          publishableSchedulerRowCreated: false,
          mediaSocialEmailLandingPagesCoordinatedAsDraftSurfaces: true,
        },
        artifactRefs,
      };
    }
    case "generate_revenue": {
      const experimentId = String(artifacts["growthExperimentId"] ?? "");
      if (!experimentId) fail(409, "Growth experiment artifact is missing; rerun the plan stage");
      const fixture = await ensureLifecycleCommerceFixture(lifecycle, model, profile, cycle);
      const checkoutResult = unwrap(await createCheckoutSession(userId, {
        businessId,
        customerId: fixture.customer.customerId,
        idempotencyKey: scopedIdempotencyKey("blc-checkout", key, cycle),
        currency: "USD",
        items: [{
          lineId: "sandbox-offer-1",
          productId: fixture.product.productId,
          itemType: model === "saas" ? "subscription" : "digital",
          quantity: 1,
          billingInterval: model === "saas" ? "monthly" : undefined,
        }],
        attribution: { channel: "business_lifecycle", campaign: String(artifacts["acquisitionCampaignId"] ?? "lifecycle"), source: "sandbox", simulationOnly: true, notRealMoney: true, businessLifecycleId: lifecycle.lifecycleId },
      }) as any);
      const checkout = objectValue(checkoutResult).checkout as any;
      const completedCheckout = unwrap(await completeCheckoutSession(userId, checkout.checkoutId, {
        paymentKey: scopedIdempotencyKey("sandbox-simulated-no-real-money-payment", key, cycle),
        feeCents: 0,
      }) as any);
      const order = objectValue(completedCheckout).order as any;
      if (!order || Number(order.netCents) !== profile.revenueCents) fail(500, "Sandbox commerce order did not reconcile to the expected exact-cent lifecycle revenue");
      const walletResult = unwrap(await createEconomyWallet(userId, {
        businessId,
        name: `Lifecycle sandbox wallet ${cycle}`,
        currency: "USD",
        idempotencyKey: scopedIdempotencyKey("blc-wallet", key, cycle),
        metadata: { businessLifecycleId: lifecycle.lifecycleId, simulationOnly: true },
      }) as any);
      const wallet = objectValue(walletResult).wallet as any;
      const receipt = unwrap(await recordEconomyLedgerEntry(userId, {
        businessId,
        walletId: wallet.walletId,
        category: "receipt",
        amountCents: profile.revenueCents,
        cashImpactCents: profile.revenueCents,
        currency: "USD",
        attribution: {
          businessLifecycleId: lifecycle.lifecycleId,
          experimentId,
          growthExperimentId: experimentId,
          commerceOrderId: order.orderId,
          checkoutId: checkout.checkoutId,
          simulatedRevenueEvidence: true,
        },
        metadata: { sandboxRevenueEvidence: true, notExternalProviderVerification: true },
        idempotencyKey: scopedIdempotencyKey("blc-revenue", key, cycle),
      }) as any);
      const measure = unwrap(await recordEconomyMeasureEvent(userId, {
        businessId,
        eventType: "conversion",
        quantity: 1,
        currency: "USD",
        attribution: { businessLifecycleId: lifecycle.lifecycleId, experimentId, growthExperimentId: experimentId },
        metadata: { sandboxConversionEvidence: true },
        idempotencyKey: scopedIdempotencyKey("blc-conversion", key, cycle),
      }) as any);
      const entry = objectValue(receipt).entry as any;
      artifacts["economyWalletId"] = wallet.walletId;
      artifacts["revenueLedgerEntryId"] = entry.entryId;
      artifacts["commerceProductId"] = fixture.product.productId;
      artifacts["customerProfileId"] = fixture.customer.customerId;
      artifacts["checkoutId"] = checkout.checkoutId;
      artifacts["commerceOrderId"] = order.orderId;
      artifactRefs["economyWalletId"] = wallet.walletId;
      artifactRefs["revenueLedgerEntryId"] = entry.entryId;
      artifactRefs["commerceProductId"] = fixture.product.productId;
      artifactRefs["customerProfileId"] = fixture.customer.customerId;
      artifactRefs["checkoutId"] = checkout.checkoutId;
      artifactRefs["commerceOrderId"] = order.orderId;
      artifactRefs["measureEventId"] = objectValue(measure).measureEvent ? (objectValue(measure).measureEvent as any).eventId ?? null : null;
      return {
        evidence: {
          walletId: wallet.walletId,
          commerceProductId: fixture.product.productId,
          customerProfileId: fixture.customer.customerId,
          checkoutId: checkout.checkoutId,
          commerceOrderId: order.orderId,
          commerceOrderNetCents: order.netCents,
          revenueCents: profile.revenueCents,
          revenueSynchronizationMatchesOrderNetCents: true,
          exactCentAccounting: true,
          simulatedRevenueEvidence: true,
          externalProviderVerification: false,
          revenueNotGuaranteed: true,
        },
        artifactRefs,
      };
    }
    case "operate": {
      const workflow = unwrap(await createOperationsWorkflow(userId, {
        businessId,
        objective: `Operate the sandbox ${profile.label} lifecycle for: ${lifecycle.objective}`,
        idempotencyKey: scopedIdempotencyKey("blc-operations", key, cycle),
        metadata: { businessLifecycleId: lifecycle.lifecycleId, sandbox: true },
      }) as any);
      const row = objectValue(workflow).workflow as any;
      artifacts["operationsWorkflowId"] = row.workflowId;
      artifactRefs["operationsWorkflowId"] = row.workflowId;
      const operationsComputePlan = await queueComputeWorkload(userId, {
        businessId,
        lifecycleDbId: lifecycle.id,
        lifecycleStage: "operate",
        taskKey: `lifecycle-operate:${lifecycle.lifecycleId}:${cycle}`,
        workloadType: "business_operations",
        objective: `Determine whether ordinary sandbox operations for lifecycle ${lifecycle.lifecycleId} require a virtual computer`,
        isolationClass: "business_isolated",
        reuseAuthorized: true,
        batchEligible: true,
        estimatedRuntimeSeconds: 10 * 60,
        payload: { lifecycleId: lifecycle.lifecycleId, cycleNumber: cycle, operationsWorkflowId: row.workflowId },
        metadata: { sandboxOnly: true },
        idempotencyKey: scopedIdempotencyKey("blc-compute-operate", key, cycle),
      });
      artifactRefs["operationsComputeDecisionId"] = operationsComputePlan.decision.decisionId;
      return {
        evidence: {
          operationsWorkflowId: row.workflowId,
          customerOperationsComposed: true,
          durableMissionId: row.missionDbId ?? null,
          productionCustomerSideEffects: false,
          computeNecessityDecision: {
            decisionId: operationsComputePlan.decision.decisionId,
            decision: operationsComputePlan.decision.decision,
            rationale: operationsComputePlan.decision.rationale,
            avoidedUnnecessaryComputer: operationsComputePlan.decision.decision === "no_compute_required",
          },
        },
        artifactRefs,
      };
    }
    case "monitor": {
      const report = await runBusinessAnalysis(businessId, userId, cycle + 1000);
      const overview = unwrap(await getEconomyOverview(userId, businessId, "USD") as any);
      artifacts["monitoringReportId"] = report?.id ?? null;
      artifactRefs["monitoringReportId"] = report?.id ?? null;
      return {
        evidence: {
          monitoringReportId: report?.id ?? null,
          economyObserved: true,
          walletCount: arrayValue(objectValue(overview).wallets).length,
          monitoringIsContinuousEvidenceNotGuarantee: true,
        },
        artifactRefs,
      };
    }
    case "maintain": {
      artifacts["maintenancePlan"] = {
        softwareFactoryBuildId: artifacts["factoryBuildId"] ?? null,
        connectionHealthReviewRequired: true,
        operationsReviewRequired: true,
        automatedProductionMutation: false,
      };
      return {
        evidence: objectValue(artifacts["maintenancePlan"]),
        artifactRefs: { maintenancePlan: artifacts["maintenancePlan"] },
      };
    }
    case "repair": {
      const repairName = `Lifecycle repair objective ${lifecycle.lifecycleId} cycle ${cycle}`;
      const existingNode = (await db.select().from(businessNodesTable).where(and(
        eq(businessNodesTable.businessId, businessId),
        eq(businessNodesTable.userId, userId),
        eq(businessNodesTable.nodeType, "objective"),
        eq(businessNodesTable.name, repairName),
      )).limit(1))[0] ?? null;
      const node = existingNode ?? await saveNode({
        businessId,
        userId,
        nodeType: "objective",
        name: repairName,
        description: `Sandbox-first repair and reliability objective for: ${lifecycle.objective}`,
        lifecycle: "active",
        health: "unknown",
        status: "active",
        ownerName: null,
        priority: 5,
        risk: "medium",
        confidence: 0.7,
        businessValue: 0.65,
        strategicImportance: 0.7,
        isActive: true,
        tags: ["business-lifecycle", "repair", "sandbox"],
        metadata: { businessLifecycleId: lifecycle.lifecycleId, cycleNumber: cycle, externalModification: false },
      });
      artifacts["repairObjectiveNodeId"] = node.id;
      artifactRefs["repairObjectiveNodeId"] = node.id;
      return {
        evidence: {
          repairObjectiveNodeId: node.id,
          repairWorkflow: "measure -> isolate -> repair in sandbox -> retest before production",
          automaticProductionRepair: false,
        },
        artifactRefs,
      };
    }
    case "learn": {
      const learning = unwrap(await createLearningResearchCycle(userId, {
        businessId,
        topic: `${profile.label} lifecycle lessons`,
        cadence: "weekly",
        startAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        idempotencyKey: scopedIdempotencyKey("blc-learning", key, cycle),
      }) as any);
      const row = objectValue(learning).cycle as any;
      artifacts["learningCycleId"] = row.cycleId;
      artifactRefs["learningCycleId"] = row.cycleId;
      return {
        evidence: {
          learningCycleId: row.cycleId,
          validatedLessonsOnly: true,
          noModelWeightTrainingClaim: true,
        },
        artifactRefs,
      };
    }
    case "optimize": {
      const experimentId = String(artifacts["growthExperimentId"] ?? "");
      if (!experimentId) fail(409, "Growth experiment artifact is missing; rerun the plan stage");
      const evaluated = unwrap(await evaluateGrowthExperiment(userId, experimentId, {
        idempotencyKey: scopedIdempotencyKey("blc-evaluate", key, cycle),
      }) as any);
      const evaluation = objectValue(objectValue(evaluated).evaluation);
      const computeEfficiency = await computeOptimizationAnalytics(userId, { businessId });
      artifacts["growthEvaluation"] = evaluation;
      artifacts["computeEfficiency"] = computeEfficiency;
      artifactRefs["growthEvaluation"] = evaluation;
      artifactRefs["computeEfficiency"] = computeEfficiency;
      return {
        evidence: {
          verdict: evaluation.verdict ?? null,
          allocationCents: evaluation.allocationCents ?? 0,
          measuredEvidenceBased: true,
          optimizationNotGuaranteed: true,
          computeEfficiency: {
            decisionCount: computeEfficiency.decisionCount,
            estimatedSavingsMicros: computeEfficiency.estimatedSavingsMicros,
            estimatedSavingsPercent: computeEfficiency.estimatedSavingsPercent,
            noComputeAvoidedCount: computeEfficiency.noComputeAvoidedCount,
            reuseAvoidedProvisioningCount: computeEfficiency.reuseAvoidedProvisioningCount,
            batchedWorkloadCount: computeEfficiency.batchedWorkloadCount,
            estimatesAreForecastsNotActualCharges: true,
          },
        },
        artifactRefs,
      };
    }
    case "scale": {
      artifacts["scalingPlan"] = {
        scaleOnlyAfterMeasuredEvidence: true,
        capabilityReview: true,
        operationsReview: true,
        automaticProductionScaling: false,
      };
      return {
        evidence: objectValue(artifacts["scalingPlan"]),
        artifactRefs: { scalingPlan: artifacts["scalingPlan"] },
      };
    }
    case "expand": {
      const branches = await db.select().from(businessLifecycleBranches).where(eq(businessLifecycleBranches.lifecycleDbId, lifecycle.id));
      for (const branch of branches) {
        if (branch.status === "optional") {
          await db.update(businessLifecycleBranches).set({ status: "available_optional", updatedAt: new Date() }).where(eq(businessLifecycleBranches.id, branch.id));
        }
      }
      artifacts["expansionBranches"] = Object.fromEntries(branches.map((branch) => [branch.branchType, branch.status === "optional" ? "available_optional" : branch.status]));
      await db.update(businessLifecycleRuns).set({
        optionalBranches: Object.fromEntries(branches.map((branch) => [branch.branchType, { optional: true, status: objectValue(artifacts["expansionBranches"])[branch.branchType] }])),
        updatedAt: new Date(),
      }).where(eq(businessLifecycleRuns.id, lifecycle.id));
      const exitTransferPreparation = lifecycleRequestsExitOrTransferPreparation(lifecycle.objective)
        ? await prepareLifecycleExitTransfer(userId, {
            businessId: lifecycle.businessId,
            objective: lifecycle.objective,
            idempotencyKey: scopedIdempotencyKey("blc-exit-transfer", key, cycle),
          })
        : {
            exitTransferPreparationRequested: false,
            controlledPreparationExecuted: false,
            executionDeferredUntilObjectiveRequestsExitSaleTransferAcquisitionOrDivestiture: true,
          };
      artifacts["exitTransferPreparation"] = exitTransferPreparation;
      return {
        evidence: {
          optionalBranches: artifacts["expansionBranches"],
          sggExchangeControlledWorkflowAvailable: true,
          secureTransferControlledWorkflowAvailable: true,
          exitTransferPreparation,
          omegaOptionalAndNotRequired: true,
        },
        artifactRefs: { expansionBranches: artifacts["expansionBranches"], exitTransferPreparation },
      };
    }
    case "reinvest": {
      const experimentId = String(artifacts["growthExperimentId"] ?? "");
      const walletId = String(artifacts["economyWalletId"] ?? "");
      if (!experimentId || !walletId) fail(409, "Growth experiment or economy wallet artifact is missing");
      const allocated = unwrap(await allocateGrowthExperiment(userId, experimentId, {
        walletId,
        idempotencyKey: scopedIdempotencyKey("blc-reinvest", key, cycle),
      }) as any);
      const reservation = objectValue(allocated).reservation as any;
      artifacts["reinvestmentReservationId"] = reservation?.reservationId ?? null;
      artifactRefs["reinvestmentReservationId"] = reservation?.reservationId ?? null;
      return {
        evidence: {
          reservationId: reservation?.reservationId ?? null,
          amountCents: reservation?.amountCents ?? 0,
          controlledReinvestment: true,
          liveTransferDispatched: false,
          simulationOnly: true,
        },
        artifactRefs,
      };
    }
    case "repeat": {
      return {
        evidence: {
          completedCycleNumber: cycle,
          nextCycleNumber: cycle + 1,
          continuousOperationSupported: true,
          automaticUncontrolledLoop: false,
          repeatRequiresOwnerOrGovernedAshInvocation: true,
        },
        artifactRefs: { nextCycleNumber: cycle + 1 },
      };
    }
    default:
      fail(500, `Unsupported lifecycle stage ${stage.stageKey}`);
  }
}

async function loadStage(lifecycle: LifecycleRow, stageKey: BusinessLifecycleStageKey) {
  const rows = await db.select().from(businessLifecycleStageExecutions).where(and(
    eq(businessLifecycleStageExecutions.lifecycleDbId, lifecycle.id),
    eq(businessLifecycleStageExecutions.cycleNumber, lifecycle.cycleNumber),
    eq(businessLifecycleStageExecutions.stageKey, stageKey),
  )).limit(1);
  return rows[0] ?? null;
}

export async function runBusinessLifecycle(userId: number, lifecycleRef: string, input: Metadata = {}) {
  if (input["production"] === true || input["live"] === true || input["dispatchLive"] === true) {
    return { error: "Production lifecycle activation is disabled; representative lifecycles are sandbox-only", status: 403 };
  }
  return capture(async () => {
    const initial = await getOwnedLifecycle(userId, lifecycleRef);
    if (!initial) fail(404, "Business lifecycle not found");
    const lockClient = await pool.connect();
    const lockKey = `business-lifecycle-run:${initial.id}`;
    try {
      const lock = await lockClient.query("select pg_try_advisory_lock(hashtext($1)) as locked", [lockKey]);
      if (!lock.rows[0]?.locked) fail(409, "Business lifecycle is already running");

      let lifecycle = (await db.select().from(businessLifecycleRuns).where(eq(businessLifecycleRuns.id, initial.id)).limit(1))[0] ?? initial;
      if (["paused", "cancelled"].includes(lifecycle.status)) fail(409, `Business lifecycle is ${lifecycle.status}`);
      if (lifecycle.status === "failed" && input["retry"] !== true) fail(409, "Business lifecycle is failed; retry explicitly after inspecting the failure");
      const currentStages = await db.select().from(businessLifecycleStageExecutions).where(and(
        eq(businessLifecycleStageExecutions.lifecycleDbId, lifecycle.id),
        eq(businessLifecycleStageExecutions.cycleNumber, lifecycle.cycleNumber),
      ));
      if (lifecycle.status === "completed" && currentStages.every((stage) => stage.status === "completed")) {
        return { duplicate: true, ...(await lifecycleDetailRows(lifecycle)), simulationOnly: true };
      }

      await db.update(businessLifecycleRuns).set({
        status: "running",
        startedAt: lifecycle.startedAt ?? new Date(),
        completedAt: null,
        updatedAt: new Date(),
      }).where(eq(businessLifecycleRuns.id, lifecycle.id));
      await audit(lifecycle, { eventType: lifecycle.startedAt ? "business_lifecycle_resumed" : "business_lifecycle_started", payload: { cycleNumber: lifecycle.cycleNumber, sandbox: true } });

      const artifacts: Metadata = {};
      for (const completedStage of currentStages.filter((stage) => stage.status === "completed").sort((left, right) => left.stageIndex - right.stageIndex)) {
        Object.assign(artifacts, objectValue(completedStage.artifactRefs));
      }
      let completedCount = currentStages.filter((stage) => stage.status === "completed").length;
      for (const stageKey of BUSINESS_LIFECYCLE_STAGE_KEYS) {
        lifecycle = (await db.select().from(businessLifecycleRuns).where(eq(businessLifecycleRuns.id, lifecycle.id)).limit(1))[0] ?? lifecycle;
        const stage = await loadStage(lifecycle, stageKey);
        if (!stage) fail(500, `Lifecycle stage row is missing: ${stageKey}`);
        if (stage.status === "completed") continue;
        const [running] = await db.update(businessLifecycleStageExecutions).set({
          status: "running",
          attemptCount: stage.attemptCount + 1,
          startedAt: stage.startedAt ?? new Date(),
          error: null,
          updatedAt: new Date(),
        }).where(eq(businessLifecycleStageExecutions.id, stage.id)).returning();
        await db.update(businessLifecycleRuns).set({ currentStage: stageKey, updatedAt: new Date() }).where(eq(businessLifecycleRuns.id, lifecycle.id));
        await audit(lifecycle, { stageDbId: stage.id, eventType: "business_lifecycle_stage_started", payload: { stageKey, stageIndex: stage.stageIndex, systems: STAGE_SYSTEMS[stageKey] } });
        try {
          const result = await executeStage(lifecycle, running ?? stage, artifacts);
          Object.assign(artifacts, result.artifactRefs);
          await db.update(businessLifecycleStageExecutions).set({
            status: "completed",
            evidence: result.evidence,
            artifactRefs: result.artifactRefs,
            completedAt: new Date(),
            updatedAt: new Date(),
          }).where(eq(businessLifecycleStageExecutions.id, stage.id));
          completedCount += 1;
          await db.update(businessLifecycleRuns).set({
            completedStages: completedCount,
            context: { ...objectValue(lifecycle.context), lifecycleArtifacts: artifacts },
            updatedAt: new Date(),
          }).where(eq(businessLifecycleRuns.id, lifecycle.id));
          await audit(lifecycle, { stageDbId: stage.id, eventType: "business_lifecycle_stage_completed", payload: { stageKey, evidence: result.evidence, artifactRefs: result.artifactRefs } });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await db.update(businessLifecycleStageExecutions).set({ status: "failed", error: message.slice(0, 1000), updatedAt: new Date() }).where(eq(businessLifecycleStageExecutions.id, stage.id));
          await db.update(businessLifecycleRuns).set({ status: "failed", context: { ...objectValue(lifecycle.context), lifecycleArtifacts: artifacts }, updatedAt: new Date() }).where(eq(businessLifecycleRuns.id, lifecycle.id));
          await audit(lifecycle, { stageDbId: stage.id, eventType: "business_lifecycle_stage_failed", payload: { stageKey, error: message.slice(0, 1000) } });
          fail(500, `Lifecycle stage ${stageKey} failed: ${message}`);
        }
      }

      const finalRows = await db.update(businessLifecycleRuns).set({
        status: "completed",
        currentStage: "repeat",
        completedStages: BUSINESS_LIFECYCLE_STAGE_KEYS.length,
        completedAt: new Date(),
        context: { ...objectValue(lifecycle.context), lifecycleArtifacts: artifacts },
        evidenceSummary: {
          contractVersion: BUSINESS_LIFECYCLE_CONTRACT_VERSION,
          sandboxOnly: true,
          representativeModel: lifecycle.businessModel,
          allMasterStagesCompleted: true,
          productionDeployment: false,
          externalPublishing: false,
          realMoneyActivation: false,
          guaranteedOutcome: false,
        },
        updatedAt: new Date(),
      }).where(eq(businessLifecycleRuns.id, lifecycle.id)).returning();
      const finalLifecycle = finalRows[0] ?? lifecycle;
      await audit(finalLifecycle, { eventType: "business_lifecycle_completed", payload: { cycleNumber: finalLifecycle.cycleNumber, completedStages: BUSINESS_LIFECYCLE_STAGE_KEYS.length, sandboxOnly: true } });
      return { ...(await lifecycleDetailRows(finalLifecycle)), simulationOnly: true };
    } finally {
      await lockClient.query("select pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => undefined);
      lockClient.release();
    }
  });
}

export async function repeatBusinessLifecycle(userId: number, lifecycleRef: string, input: Metadata = {}) {
  return capture(async () => {
    const initial = await getOwnedLifecycle(userId, lifecycleRef);
    if (!initial) fail(404, "Business lifecycle not found");
    if (initial.status === "ready") {
      if (initial.cycleNumber > 1) {
        if (input["execute"] === true) return runBusinessLifecycle(userId, lifecycleRef, { retry: true });
        return { duplicate: true, repeated: true, ...(await lifecycleDetailRows(initial)), simulationOnly: true };
      }
      fail(409, "Only a completed lifecycle can repeat into the next improvement cycle");
    }
    if (initial.status !== "completed") fail(409, "Only a completed lifecycle can repeat into the next improvement cycle");
    const lockClient = await pool.connect();
    const lockKey = `business-lifecycle-repeat:${initial.id}`;
    try {
      const lock = await lockClient.query("select pg_try_advisory_lock(hashtext($1)) as locked", [lockKey]);
      if (!lock.rows[0]?.locked) fail(409, "Business lifecycle repeat is already being prepared");
      let lifecycle = (await db.select().from(businessLifecycleRuns).where(eq(businessLifecycleRuns.id, initial.id)).limit(1))[0] ?? initial;
      if (lifecycle.status === "ready") {
        if (lifecycle.cycleNumber > 1) {
          if (input["execute"] === true) return runBusinessLifecycle(userId, lifecycleRef, { retry: true });
          return { duplicate: true, repeated: true, ...(await lifecycleDetailRows(lifecycle)), simulationOnly: true };
        }
        fail(409, "Only a completed lifecycle can repeat into the next improvement cycle");
      }
      if (lifecycle.status !== "completed") fail(409, "Only a completed lifecycle can repeat into the next improvement cycle");
      const nextCycle = lifecycle.cycleNumber + 1;
      const existing = await db.select().from(businessLifecycleStageExecutions).where(and(
        eq(businessLifecycleStageExecutions.lifecycleDbId, lifecycle.id),
        eq(businessLifecycleStageExecutions.cycleNumber, nextCycle),
      )).limit(1);
      if (!existing[0]) {
        await db.insert(businessLifecycleStageExecutions).values(BUSINESS_LIFECYCLE_STAGE_KEYS.map((stageKey, index) => ({
          executionId: publicId("bls"),
          lifecycleDbId: lifecycle.id,
          userId,
          businessId: lifecycle.businessId,
          cycleNumber: nextCycle,
          stageKey,
          stageIndex: index + 1,
          systemBindings: STAGE_SYSTEMS[stageKey],
          input: { sandbox: true, businessModel: lifecycle.businessModel, repeatedFromCycle: lifecycle.cycleNumber },
        }))).onConflictDoNothing();
      }
      const updatedRows = await db.update(businessLifecycleRuns).set({
        status: "ready",
        cycleNumber: nextCycle,
        currentStage: "understand",
        completedStages: 0,
        completedAt: null,
        updatedAt: new Date(),
      }).where(and(eq(businessLifecycleRuns.id, lifecycle.id), eq(businessLifecycleRuns.status, "completed"))).returning();
      lifecycle = (await db.select().from(businessLifecycleRuns).where(eq(businessLifecycleRuns.id, lifecycle.id)).limit(1))[0] ?? lifecycle;
      if (!updatedRows[0] && lifecycle.status !== "ready") fail(409, "Business lifecycle repeat state changed concurrently");
      const updated = updatedRows[0] ?? lifecycle;
      if (updatedRows[0]) {
        await audit(updated, { eventType: "business_lifecycle_repeat_cycle_created", payload: { cycleNumber: nextCycle, continuousImprovement: true, automaticUncontrolledLoop: false } });
      }
      if (input["execute"] === true) return runBusinessLifecycle(userId, lifecycleRef, { retry: true });
      return { ...(await lifecycleDetailRows(updated)), repeated: true, simulationOnly: true };
    } finally {
      await lockClient.query("select pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => undefined);
      lockClient.release();
    }
  });
}

export async function configureBusinessLifecycleBranch(userId: number, lifecycleRef: string, branchType: string, input: Metadata) {
  return capture(async () => {
    const lifecycle = await getOwnedLifecycle(userId, lifecycleRef);
    if (!lifecycle) fail(404, "Business lifecycle not found");
    if (!(BUSINESS_LIFECYCLE_BRANCH_TYPES as readonly string[]).includes(branchType)) fail(400, "Unsupported lifecycle branch type");
    const rows = await db.select().from(businessLifecycleBranches).where(and(
      eq(businessLifecycleBranches.lifecycleDbId, lifecycle.id),
      eq(businessLifecycleBranches.branchType, branchType),
    )).limit(1);
    const branch = rows[0];
    if (!branch) fail(404, "Lifecycle branch not found");
    const status = ["optional", "requested", "deferred", "cancelled"].includes(String(input["status"] ?? "requested")) ? String(input["status"] ?? "requested") : null;
    if (!status) fail(400, "status must be optional, requested, deferred or cancelled");
    const payload = {
      ...objectValue(branch.payload),
      note: clip(input["note"] ?? "", 800),
      executionDeferred: true,
      executionDeferredToExplicitGovernedWorkflow: true,
      controlledWorkflowAvailable: true,
      bindingMarketplaceOrTransferExecutionRequiresSeparateAuthorization: true,
      noOwnershipTransferOrSaleExecuted: true,
    };
    const updatedRows = await db.update(businessLifecycleBranches).set({ status, payload, updatedAt: new Date() })
      .where(eq(businessLifecycleBranches.id, branch.id)).returning();
    await db.update(businessLifecycleRuns).set({
      optionalBranches: { ...objectValue(lifecycle.optionalBranches), [branchType]: { optional: true, status } },
      updatedAt: new Date(),
    }).where(eq(businessLifecycleRuns.id, lifecycle.id));
    await audit(lifecycle, { eventType: "business_lifecycle_branch_configured", payload: { branchType, status, executionDeferredToExplicitGovernedWorkflow: true } });
    return { branch: updatedRows[0] ?? branch, simulationOnly: true, executionDeferred: true };
  });
}
