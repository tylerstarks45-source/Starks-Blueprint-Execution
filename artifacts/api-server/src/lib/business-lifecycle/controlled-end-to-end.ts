import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { businessesTable, db, pool } from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";
import { createEmpireBusiness } from "../empire/actions";
import { importExistingBusiness } from "../business-import";
import {
  createOperationsCustomer,
  updateOperationsConsent,
  createOperationsDeal,
  advanceOperationsDeal,
  createOperationsContract,
  transitionOperationsContract,
  createOperationsInvoice,
  transitionOperationsInvoice,
  createOperationsServicePlan,
  claimOperationsServiceRun,
  completeOperationsServiceRun,
  createOperationsSupportTicket,
  transitionOperationsSupportTicket,
  getOperationsWorkflowDetail,
} from "../operations-lifecycle";
import {
  BUSINESS_LIFECYCLE_MODELS,
  BUSINESS_LIFECYCLE_STAGE_KEYS,
  createBusinessLifecycle,
  runBusinessLifecycle,
} from "./index";

// ASCENSION Phase 18 controlled business lifecycle composition. This module
// intentionally composes the existing Empire/intake, business-import,
// lifecycle, operations, commerce, monitoring and optimization subsystems; it
// does not create a parallel business database or lifecycle engine.

export const CONTROLLED_BUSINESS_LIFECYCLE_CONTRACT_VERSION = "ascension.business-lifecycle.v1";

const positiveId = z.number().int().positive();
const idempotencyKeySchema = z.string().trim().min(8).max(160);

export const controlledBusinessLifecycleInputSchema = z.object({
  userId: positiveId,
  businessId: positiveId.optional(),
  newBusiness: z.object({
    name: z.string().trim().min(3).max(160),
    typeKey: z.string().trim().min(2).max(80),
    websiteUrl: z.string().trim().url().max(1_000).optional(),
    notes: z.string().trim().max(1_000).optional(),
  }).strict().optional(),
  objective: z.string().trim().min(10).max(2_000),
  businessModel: z.enum(BUSINESS_LIFECYCLE_MODELS).default("digital_products"),
  confirmSandboxOperations: z.literal(true),
  idempotencyKey: idempotencyKeySchema,
}).strict().refine((input) => (input.businessId != null) !== (input.newBusiness != null), {
  message: "Provide exactly one of businessId or newBusiness",
  path: ["businessId"],
});

export const controlledBusinessLifecycleClientInputSchema = z.object({
  businessId: positiveId.optional(),
  newBusiness: z.object({
    name: z.string().trim().min(3).max(160),
    typeKey: z.string().trim().min(2).max(80),
    websiteUrl: z.string().trim().url().max(1_000).optional(),
    notes: z.string().trim().max(1_000).optional(),
  }).strict().optional(),
  objective: z.string().trim().min(10).max(2_000),
  businessModel: z.enum(BUSINESS_LIFECYCLE_MODELS).default("digital_products"),
  confirmSandboxOperations: z.literal(true),
  idempotencyKey: idempotencyKeySchema,
}).strict();

export type ControlledBusinessLifecycleInput = z.output<typeof controlledBusinessLifecycleInputSchema>;

type Metadata = Record<string, unknown>;

function objectRecord(value: unknown): Metadata {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Metadata : {};
}

function unwrapService<T>(value: T, operation: string): T {
  if (typeof value === "object" && value !== null) {
    const row = value as { error?: unknown; status?: unknown };
    if (typeof row.error === "string") {
      throw new Error(`${operation} failed${typeof row.status === "number" ? ` (${row.status})` : ""}: ${row.error}`);
    }
  }
  if (value == null) throw new Error(`${operation} returned no result`);
  return value;
}

function stableHash(...parts: unknown[]): string {
  return createHash("sha256").update(parts.map((part) => String(part)).join(":")).digest("hex").slice(0, 32);
}

function asRows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.map((row) => objectRecord(row)) : [];
}

function artifactValue(stage: Record<string, unknown> | undefined, key: string): unknown {
  return objectRecord(stage?.artifactRefs)[key];
}

async function withControlledBusinessLock<T>(userId: number, key: string, work: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const lockKey = `ascension-controlled-business:${userId}:${key}`;
  try {
    await client.query("select pg_advisory_lock(hashtext($1))", [lockKey]);
    return await work();
  } finally {
    const unlock = await client.query("select pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => null);
    client.release(unlock ? undefined : new Error("Controlled business advisory lock release failed"));
  }
}

async function resolveControlledBusiness(input: ControlledBusinessLifecycleInput): Promise<{
  business: typeof businessesTable.$inferSelect;
  created: boolean;
  idempotencyMarker: string | null;
}> {
  if (input.businessId != null) {
    if (!(await userOwnsBusiness(input.userId, input.businessId))) {
      throw new Error("Controlled business lifecycle business scope is not owned by the trusted user");
    }
    const [business] = await db.select().from(businessesTable).where(eq(businessesTable.id, input.businessId)).limit(1);
    if (!business) throw new Error("Controlled business lifecycle business was not found");
    return { business, created: false, idempotencyMarker: null };
  }

  const spec = input.newBusiness!;
  const markerHash = stableHash(input.userId, input.idempotencyKey, spec.name, spec.typeKey, spec.websiteUrl ?? "", spec.notes ?? "");
  const marker = `ascension-controlled-business:${markerHash}`;
  return withControlledBusinessLock(input.userId, markerHash, async () => {
    const notes = [spec.notes?.trim(), marker].filter(Boolean).join("\n");
    const [existing] = await db.select().from(businessesTable).where(and(
      eq(businessesTable.ownerId, input.userId),
      eq(businessesTable.name, spec.name),
      eq(businessesTable.typeKey, spec.typeKey),
      eq(businessesTable.notes, notes),
    )).limit(1);
    if (existing) return { business: existing, created: false, idempotencyMarker: marker };
    const created = await createEmpireBusiness(input.userId, {
      name: spec.name,
      typeKey: spec.typeKey,
      websiteUrl: spec.websiteUrl,
      notes,
      createDefaultStreams: true,
    });
    if ("error" in created) throw new Error(`controlled business creation failed: ${created.error}`);
    return { business: created.business, created: true, idempotencyMarker: marker };
  });
}

export async function prepareControlledBusinessScope(input: ControlledBusinessLifecycleInput): Promise<{
  business: typeof businessesTable.$inferSelect;
  created: boolean;
  idempotencyMarker: string | null;
}> {
  return resolveControlledBusiness(controlledBusinessLifecycleInputSchema.parse(input));
}

export async function executeControlledOperationsWorkflow(input: {
  userId: number;
  businessId: number;
  workflowId: string;
  operationKey: string;
}): Promise<Record<string, unknown>> {
  if (!(await userOwnsBusiness(input.userId, input.businessId))) {
    throw new Error("Controlled operations workflow business scope is not owned by the trusted user");
  }
  const initialDetail = unwrapService(await getOperationsWorkflowDetail(input.userId, input.workflowId), "controlled operations workflow lookup") as any;
  if (initialDetail.workflow.businessId !== input.businessId) throw new Error("Controlled operations workflow does not belong to the requested business");
  const hash = stableHash(input.userId, input.businessId, input.workflowId, input.operationKey);
  const workflowCreatedAt = initialDetail.workflow.createdAt instanceof Date ? initialDetail.workflow.createdAt : new Date(initialDetail.workflow.createdAt);
  const startAt = new Date(workflowCreatedAt.getTime() - 1_000);
  const workerId = `controlled-ops-${hash.slice(0, 20)}`;
  const sandboxMetadata = {
    controlledBy: CONTROLLED_BUSINESS_LIFECYCLE_CONTRACT_VERSION,
    operationKey: input.operationKey,
    sandboxOnly: true,
    externalCustomerOrProviderMutation: false,
  };

  const customerResult = unwrapService(await createOperationsCustomer(input.userId, {
    businessId: input.businessId,
    workflowId: input.workflowId,
    email: `sandbox+${hash.slice(0, 20)}@example.invalid`,
    name: "Controlled Sandbox Customer",
    metadata: sandboxMetadata,
  }), "controlled operations customer creation") as any;
  const customer = customerResult.customer;

  const consentResult = unwrapService(await updateOperationsConsent(input.userId, customer.customerId, {
    action: "grant",
    permissions: ["service_delivery", "contracts", "invoices", "support", "operations_updates"],
    note: "Controlled sandbox operational evidence only; no external customer contact or provider mutation.",
  }), "controlled operations consent") as any;

  const dealResult = unwrapService(await createOperationsDeal(input.userId, {
    businessId: input.businessId,
    customerId: customer.customerId,
    workflowId: input.workflowId,
    idempotencyKey: `opctl-deal-${hash.slice(0, 20)}`,
    title: "Controlled sandbox service engagement",
    valueCents: 1_800,
    currency: "USD",
    metadata: sandboxMetadata,
  }), "controlled operations deal creation") as any;
  let deal = dealResult.deal;
  if (deal.status === "lost") throw new Error("Controlled operations deal replay resolved to a lost deal");
  const dealStages = ["lead", "qualified", "proposal", "negotiation"] as const;
  while (deal.status === "open" && deal.stage !== "negotiation") {
    const currentIndex = dealStages.indexOf(deal.stage);
    const targetStage = currentIndex >= 0 ? dealStages[currentIndex + 1] : null;
    if (!targetStage) throw new Error(`Controlled operations deal has unsupported stage ${deal.stage}`);
    const advanced = unwrapService(await advanceOperationsDeal(input.userId, deal.dealId, { targetStage }), "controlled operations deal advancement") as any;
    deal = advanced.deal;
  }

  const contractResult = unwrapService(await createOperationsContract(input.userId, {
    businessId: input.businessId,
    customerId: customer.customerId,
    dealId: deal.dealId,
    workflowId: input.workflowId,
    idempotencyKey: `opctl-contract-${hash.slice(0, 20)}`,
    title: "Controlled sandbox operating contract",
    totalCents: 1_800,
    currency: "USD",
    terms: { sandboxOnly: true, externalSignatureRequired: false, controlledOperationalEvidence: true },
  }), "controlled operations contract creation") as any;
  let contract = contractResult.contract;
  if (contract.status === "cancelled") throw new Error("Controlled operations contract replay resolved to a cancelled contract");
  if (contract.status === "draft") {
    contract = (unwrapService(await transitionOperationsContract(input.userId, contract.contractId, "send"), "controlled operations contract send") as any).contract;
  }
  if (contract.status === "sent") {
    contract = (unwrapService(await transitionOperationsContract(input.userId, contract.contractId, "accept"), "controlled operations contract acceptance") as any).contract;
  }

  const invoiceNumber = `SBX-${hash.slice(0, 12).toUpperCase()}`;
  const dueAt = new Date(workflowCreatedAt.getTime() + 7 * 24 * 60 * 60 * 1_000);
  const invoiceResult = unwrapService(await createOperationsInvoice(input.userId, {
    businessId: input.businessId,
    contractId: contract.contractId,
    invoiceNumber,
    amountCents: 1_800,
    currency: "USD",
    dueAt,
    metadata: sandboxMetadata,
  }), "controlled operations invoice creation") as any;
  let invoice = invoiceResult.invoice;
  if (invoice.status === "draft") {
    invoice = (unwrapService(await transitionOperationsInvoice(input.userId, invoice.invoiceId, "send"), "controlled operations invoice send") as any).invoice;
  }
  if (["sent", "paid"].includes(invoice.status)) {
    invoice = (unwrapService(await transitionOperationsInvoice(input.userId, invoice.invoiceId, "record-payment", {
      amountCents: 1_800,
      currency: "USD",
      paymentReference: `sandbox-controlled-${hash.slice(0, 16)}`,
    }), "controlled operations invoice settlement") as any).invoice;
  }

  const servicePlanResult = unwrapService(await createOperationsServicePlan(input.userId, {
    businessId: input.businessId,
    contractId: contract.contractId,
    idempotencyKey: `opctl-plan-${hash.slice(0, 20)}`,
    deliverable: "Controlled sandbox operating deliverable",
    cadence: "one_time",
    employeeRole: "operations",
    startAt,
    metadata: sandboxMetadata,
  }), "controlled operations service plan creation") as any;
  const firstRun = servicePlanResult.firstRun;
  if (!firstRun?.runId) throw new Error("Controlled operations service plan did not expose its first service run");
  if (firstRun.status === "scheduled") {
    unwrapService(await claimOperationsServiceRun(input.userId, firstRun.runId, { workerId, leaseSeconds: 120 }), "controlled operations service run claim");
  }
  const completedRun = unwrapService(await completeOperationsServiceRun(input.userId, firstRun.runId, {
    workerId,
    deliverableSummary: "Controlled sandbox operating deliverable completed through the existing operations runtime.",
    result: { sandboxOnly: true, externalServiceProviderMutation: false },
  }), "controlled operations service run completion") as any;

  const ticketResult = unwrapService(await createOperationsSupportTicket(input.userId, {
    businessId: input.businessId,
    customerId: customer.customerId,
    workflowId: input.workflowId,
    serviceRunId: firstRun.runId,
    idempotencyKey: `opctl-ticket-${hash.slice(0, 20)}`,
    subject: "Controlled sandbox support verification",
    description: "Verify that operational support can be opened and resolved without contacting an external customer.",
    priority: "normal",
  }), "controlled operations support ticket creation") as any;
  let ticket = ticketResult.ticket;
  if (!["resolved", "closed"].includes(ticket.status)) {
    ticket = (unwrapService(await transitionOperationsSupportTicket(input.userId, ticket.ticketId, { status: "in_progress" }), "controlled operations support start") as any).ticket;
    ticket = (unwrapService(await transitionOperationsSupportTicket(input.userId, ticket.ticketId, {
      status: "resolved",
      resolution: "Controlled sandbox support workflow verified; no external customer contact occurred.",
    }), "controlled operations support resolution") as any).ticket;
  }

  const detail = unwrapService(await getOperationsWorkflowDetail(input.userId, input.workflowId), "controlled operations workflow verification") as any;
  const steps = Array.isArray(detail.steps) ? detail.steps : [];
  const completedSteps = steps.filter((step: any) => step.status === "completed").length;
  if (detail.workflow.status !== "completed" || steps.length === 0 || completedSteps !== steps.length) {
    throw new Error(`Controlled operations workflow did not complete: status=${detail.workflow.status}, completedSteps=${completedSteps}/${steps.length}`);
  }
  const sideEffect = Array.isArray(detail.sideEffects)
    ? detail.sideEffects.find((effect: any) => effect.runDbId != null && detail.serviceRuns.some((run: any) => run.id === effect.runDbId && run.runId === firstRun.runId))
    : null;

  return {
    contractVersion: CONTROLLED_BUSINESS_LIFECYCLE_CONTRACT_VERSION,
    workflowId: input.workflowId,
    workflowStatus: detail.workflow.status,
    missionDbId: detail.workflow.missionDbId ?? null,
    stepCount: steps.length,
    completedSteps,
    allStepsCompleted: true,
    customerId: customer.customerId,
    consentStatus: consentResult.customer?.consentStatus ?? customer.consentStatus,
    consentVersion: consentResult.customer?.consentVersion ?? customer.consentVersion,
    dealId: deal.dealId,
    dealStage: deal.stage,
    dealStatus: deal.status,
    contractId: contract.contractId,
    contractStatus: contract.status,
    invoiceId: invoice.invoiceId,
    invoiceStatus: invoice.status,
    invoiceAmountCents: invoice.amountCents,
    paymentReference: invoice.paymentReference ?? null,
    servicePlanId: servicePlanResult.plan.planId,
    serviceRunId: firstRun.runId,
    serviceRunStatus: completedRun.run?.status ?? firstRun.status,
    serviceSideEffectStatus: completedRun.sideEffect?.status ?? sideEffect?.status ?? null,
    supportTicketId: ticket.ticketId,
    supportTicketStatus: ticket.status,
    operationsEventCount: Array.isArray(detail.events) ? detail.events.length : 0,
    durableTeamCount: Array.isArray(detail.team) ? detail.team.length : 0,
    realMoney: false,
    externalPaymentProviderUsed: false,
    externalCustomerContact: false,
    sandboxOnly: true,
  };
}

export async function runControlledBusinessLifecycle(rawInput: ControlledBusinessLifecycleInput): Promise<Record<string, unknown>> {
  const input = controlledBusinessLifecycleInputSchema.parse(rawInput);
  const resolved = await resolveControlledBusiness(input);
  const businessId = resolved.business.id;

  const onboardingResult = unwrapService(await importExistingBusiness(input.userId, {
    businessId,
  }), "controlled business onboarding") as any;
  const onboardingImport = objectRecord(onboardingResult.import);

  const lifecycleCreation = unwrapService(await createBusinessLifecycle(input.userId, {
    businessId,
    objective: input.objective,
    businessModel: input.businessModel,
    idempotencyKey: input.idempotencyKey,
    sandbox: true,
  }), "controlled business lifecycle creation") as any;
  const lifecycleRow = objectRecord(lifecycleCreation.lifecycle);
  const lifecycleId = typeof lifecycleRow.lifecycleId === "string" ? lifecycleRow.lifecycleId : "";
  if (!lifecycleId) throw new Error("Controlled business lifecycle creation did not return a lifecycle id");
  if (
    Number(lifecycleRow.businessId) !== businessId ||
    String(lifecycleRow.objective ?? "") !== input.objective ||
    String(lifecycleRow.businessModel ?? "") !== input.businessModel
  ) {
    throw new Error("Controlled business lifecycle idempotency key conflicts with a different business, objective or model");
  }

  const lifecycleRun = unwrapService(await runBusinessLifecycle(input.userId, lifecycleId, { retry: true }), "controlled business lifecycle execution") as any;
  const runLifecycleRow = objectRecord(lifecycleRun.lifecycle);
  const stages = asRows(lifecycleRun.currentCycleStages);
  const stageByKey = new Map(stages.map((stage) => [String(stage.stageKey), stage]));
  const operateStage = stageByKey.get("operate");
  const operationsWorkflowId = artifactValue(operateStage, "operationsWorkflowId");
  if (typeof operationsWorkflowId !== "string" || operationsWorkflowId.length === 0) {
    throw new Error("Controlled business lifecycle did not produce an operations workflow artifact");
  }

  const operations = await executeControlledOperationsWorkflow({
    userId: input.userId,
    businessId,
    workflowId: operationsWorkflowId,
    operationKey: `${input.idempotencyKey}:controlled-operations`,
  });

  const createStage = stageByKey.get("create");
  const buildStage = stageByKey.get("build");
  const testStage = stageByKey.get("test");
  const marketStage = stageByKey.get("market");
  const revenueStage = stageByKey.get("generate_revenue");
  const monitorStage = stageByKey.get("monitor");
  const optimizeStage = stageByKey.get("optimize");
  const generatedAssets = {
    builderProjectId: artifactValue(createStage, "builderProjectId") ?? null,
    factoryBuildId: artifactValue(buildStage, "factoryBuildId") ?? null,
    canonicalAssetId: artifactValue(buildStage, "canonicalAssetId") ?? null,
    testReportArtifactId: artifactValue(testStage, "testReportArtifactId") ?? null,
    acquisitionCampaignId: artifactValue(marketStage, "acquisitionCampaignId") ?? null,
    acquisitionCreativeId: artifactValue(marketStage, "acquisitionCreativeId") ?? null,
    landingPageId: artifactValue(marketStage, "landingPageId") ?? null,
    emailCampaignId: artifactValue(marketStage, "emailCampaignId") ?? null,
    commerceProductId: artifactValue(revenueStage, "commerceProductId") ?? null,
    customerProfileId: artifactValue(revenueStage, "customerProfileId") ?? null,
    checkoutId: artifactValue(revenueStage, "checkoutId") ?? null,
    commerceOrderId: artifactValue(revenueStage, "commerceOrderId") ?? null,
    revenueLedgerEntryId: artifactValue(revenueStage, "revenueLedgerEntryId") ?? null,
    monitoringReportId: artifactValue(monitorStage, "monitoringReportId") ?? null,
    growthExperimentId: artifactValue(stageByKey.get("plan"), "growthExperimentId") ?? null,
    operationsWorkflowId,
  };
  const missingAssets = Object.entries(generatedAssets)
    .filter(([key, value]) => key !== "canonicalAssetId" && key !== "growthExperimentId" && (value == null || value === ""))
    .map(([key]) => key);
  if (runLifecycleRow.status !== "completed") missingAssets.push("completedLifecycle");
  if (Number(runLifecycleRow.completedStages ?? 0) !== BUSINESS_LIFECYCLE_STAGE_KEYS.length) missingAssets.push("allLifecycleStages");
  if (operations.workflowStatus !== "completed" || operations.allStepsCompleted !== true) missingAssets.push("completedOperationsWorkflow");
  if (missingAssets.length > 0) {
    throw new Error(`Controlled business lifecycle verification incomplete: ${missingAssets.join(", ")}`);
  }

  return {
    contractVersion: CONTROLLED_BUSINESS_LIFECYCLE_CONTRACT_VERSION,
    userId: input.userId,
    businessId,
    businessCreated: resolved.created,
    business: {
      id: resolved.business.id,
      name: resolved.business.name,
      businessType: resolved.business.businessType,
      typeKey: resolved.business.typeKey,
      status: resolved.business.status,
    },
    onboarding: {
      importId: typeof onboardingImport.importId === "string" ? onboardingImport.importId : null,
      alreadyConnected: onboardingResult.alreadyConnected === true,
      mode: onboardingImport.mode ?? "read_only",
      lifecycleStage: onboardingImport.lifecycleStage ?? null,
      ownershipStatus: onboardingImport.ownershipStatus ?? null,
      readOnlyPreservation: true,
      externalOperationAuthorized: false,
    },
    lifecycle: {
      lifecycleId,
      status: runLifecycleRow.status ?? null,
      businessModel: runLifecycleRow.businessModel ?? input.businessModel,
      cycleNumber: runLifecycleRow.cycleNumber ?? null,
      stageCount: BUSINESS_LIFECYCLE_STAGE_KEYS.length,
      completedStages: Number(runLifecycleRow.completedStages ?? 0),
      duplicateCreation: lifecycleCreation.duplicate === true,
      duplicateRun: lifecycleRun.duplicate === true,
      evidenceSummary: objectRecord(runLifecycleRow.evidenceSummary),
    },
    generatedAssets,
    operations,
    verification: {
      controlledEndToEndWorkflow: true,
      actualGeneratedArtifactsPresent: true,
      executableOperationsCompleted: true,
      monitoringSetupPresent: generatedAssets.monitoringReportId != null,
      optimizationEvidencePresent: objectRecord(optimizeStage?.evidence).verdict === "pass",
      allMasterLifecycleStagesCompleted: Number(runLifecycleRow.completedStages ?? 0) === BUSINESS_LIFECYCLE_STAGE_KEYS.length,
      sandboxOnly: true,
      realMoney: false,
      externalPublishing: false,
      paidAdvertising: false,
      productionDeployment: false,
      revenueNotGuaranteed: true,
      externalLiveDependencyVerification: false,
    },
  };
}
