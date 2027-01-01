import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { commerceCheckoutSessions, commerceProducts, customerProfiles, db } from "@workspace/db";
import { createBusinessLifecycle } from "../business-lifecycle";
import { runControlledBusinessLifecycle } from "../business-lifecycle/controlled-end-to-end";
import { multiBusinessWorkloadSchema, runMultiBusinessOperations } from "../business-lifecycle/multi-business-operations";
import { createOperationsWorkflow } from "../operations-lifecycle";
import { createFinancialGrowthMission } from "../financial-growth";
import { analyzeControlledFinancialLedger, controlledFinancialAnalysisRequestSchema, controlledFinancialAnalysisResultSchema } from "../financial-intelligence/deterministic-analysis";
import { getEconomyProfitability } from "../economy-lifecycle";
import { completeCheckoutSession, createCheckoutSession } from "../commerce-lifecycle";
import { createCustomerProfile } from "../unified-customer-intelligence/identity-engine";
import {
  completeAcquisitionMediaJob,
  createAcquisitionCampaign,
  createAcquisitionCreative,
  createAcquisitionMediaJob,
  getAcquisitionCampaignDetail,
  importAcquisitionResults,
  prepareAcquisitionCampaign,
  scheduleAcquisitionPost,
} from "../acquisition-lifecycle";
import {
  builderCreativeIntegrationInputSchema,
  prepareIntegratedCreativeAssets,
  registerControlledCampaignAsset,
  syntheticPerformanceSchema,
  type IntegratedCreativeAssets,
} from "../creative-marketing/integration";
import { runBusinessAnalysis } from "../business-analysis/analysis-orchestrator";
import { runOpportunityDiscovery } from "../opportunity-discovery";
import { runFutureSimulation } from "../future-simulation/simulation-orchestrator";
import { runDecisionIntelligence } from "../decision-intelligence/decision-orchestrator";
import { runStrategyEngine } from "../executive-strategy/strategy-orchestrator";
import { runStrategicPlanning } from "../strategic-planning";
import { userOwnsBusiness } from "../tenant-access";
import { getBrain } from "./brain-registry";
import { registerBusinessBrains } from "./register-business-brains";
import { BrainAuthorityError, type BrainImplementation } from "./brain-invocation";

// ─── ASCENSION Phase 05 business-brain implementations ──────────────────────
// These adapters bind existing operational systems into governed brain
// invocations. They intentionally return compact evidence objects rather than
// raw database rows, and they classify sandbox-only execution truthfully.

const positiveId = z.number().int().positive();
const currencySchema = z.string().trim().regex(/^[A-Za-z]{3}$/, "currency must be a three-letter ISO-style code").transform((value) => value.toUpperCase());
const cents = z.number().int().nonnegative().max(1_000_000_000);
const positiveCents = z.number().int().positive().max(1_000_000_000);
// Commerce product basePrice is inherited single-precision storage. Keep
// brain-created sandbox prices in the range where cent rounding remains exact.
const sandboxPriceCents = z.number().int().positive().max(3_000_000);
const objectiveSchema = z.string().trim().min(10).max(2_000);
const idempotencyKeySchema = z.string().trim().min(8).max(160);

function requireBusinessBrainDefinition(name: string) {
  if (!getBrain(name)) registerBusinessBrains();
  const definition = getBrain(name);
  if (!definition) throw new Error(`${name} is not registered in the cognitive foundation`);
  return definition;
}

function stableSandboxId(prefix: string, key: string): string {
  return `${prefix}_${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;
}

function requireMatchingTrustedUser(userId: number, context: { trustedUserId?: string | number; trustedTenantId?: string | number }): void {
  if (context.trustedUserId == null || String(context.trustedUserId) !== String(userId)) {
    throw new BrainAuthorityError("Business brain input user scope does not match the trusted execution context");
  }
  if (context.trustedTenantId != null && String(context.trustedTenantId) !== String(userId)) {
    throw new BrainAuthorityError("Business brain input tenant scope does not match the trusted execution context");
  }
}

async function requireOwnedBusiness(userId: number, businessId: number): Promise<void> {
  if (!(await userOwnsBusiness(userId, businessId))) {
    throw new BrainAuthorityError("Business brain scope is not owned by the trusted user context");
  }
}

function serviceError(value: unknown): { error: string; status: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as { error?: unknown; status?: unknown };
  return typeof row.error === "string" && typeof row.status === "number" ? { error: row.error, status: row.status } : null;
}

function unwrapService<T>(value: T, operation: string): T {
  const failure = serviceError(value);
  if (failure) throw new Error(`${operation} failed (${failure.status}): ${failure.error}`);
  return value;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function nestedRecord(value: unknown, key: string): Record<string, unknown> {
  return objectRecord(objectRecord(value)[key]);
}

// ─── Business Operations Brain ──────────────────────────────────────────────

const businessOperationsInputSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("create_lifecycle"),
    userId: positiveId,
    businessId: positiveId,
    objective: objectiveSchema,
    businessModel: z.enum(["ecommerce", "saas", "affiliate_marketing", "digital_products", "professional_services", "unfamiliar"]).optional(),
    idempotencyKey: idempotencyKeySchema.optional(),
  }).strict(),
  z.object({
    operation: z.literal("create_operations_workflow"),
    userId: positiveId,
    businessId: positiveId,
    objective: objectiveSchema,
    idempotencyKey: idempotencyKeySchema,
    missionId: positiveId.optional(),
    incomePlanId: positiveId.optional(),
  }).strict(),
  z.object({
    operation: z.literal("execute_controlled_business_lifecycle"),
    userId: positiveId,
    businessId: positiveId.optional(),
    newBusiness: z.object({
      name: z.string().trim().min(3).max(160),
      typeKey: z.string().trim().min(2).max(80),
      websiteUrl: z.string().trim().url().max(1_000).optional(),
      notes: z.string().trim().max(1_000).optional(),
    }).strict().optional(),
    objective: objectiveSchema,
    businessModel: z.enum(["ecommerce", "saas", "affiliate_marketing", "digital_products", "professional_services", "unfamiliar"]).default("digital_products"),
    confirmSandboxOperations: z.literal(true),
    idempotencyKey: idempotencyKeySchema,
  }).strict(),
  z.object({
    operation: z.literal("execute_multi_business_operations"),
    userId: positiveId,
    objective: z.string().trim().min(10).max(1_600),
    workloads: z.array(multiBusinessWorkloadSchema).min(2).max(20),
    businessModel: z.enum(["ecommerce", "saas", "affiliate_marketing", "digital_products", "professional_services", "unfamiliar"]).default("digital_products"),
    confirmSandboxOperations: z.literal(true),
    maxConcurrency: z.number().int().min(2).max(20).default(4),
    idempotencyKey: idempotencyKeySchema,
  }).strict(),
]);

const businessOperationsOutputSchema = z.object({
  operation: z.enum(["create_lifecycle", "create_operations_workflow", "execute_controlled_business_lifecycle", "execute_multi_business_operations"]),
  businessId: positiveId,
  duplicate: z.boolean(),
  simulationOnly: z.boolean(),
  lifecycleId: z.string().nullable().optional(),
  lifecycleStatus: z.string().optional(),
  stageCount: z.number().int().nonnegative().optional(),
  workflowId: z.string().optional(),
  workflowStatus: z.string().optional(),
  stepCount: z.number().int().nonnegative().optional(),
  missionDbId: positiveId.nullable().optional(),
  controlledLifecycleContractVersion: z.string().optional(),
  controlledBusinessId: positiveId.optional(),
  businessCreated: z.boolean().optional(),
  onboardingImportId: z.string().nullable().optional(),
  lifecycleCompletedStages: z.number().int().nonnegative().optional(),
  operationsWorkflowId: z.string().nullable().optional(),
  operationsCompleted: z.boolean().optional(),
  generatedAssetCount: z.number().int().nonnegative().optional(),
  monitoringSetupPresent: z.boolean().optional(),
  optimizationEvidencePresent: z.boolean().optional(),
  verificationPassed: z.boolean().optional(),
  generatedAssets: z.record(z.string(), z.unknown()).optional(),
  multiBusinessContractVersion: z.string().optional(),
  multiBusinessBatchId: z.string().optional(),
  businessIds: z.array(positiveId).optional(),
  workloadCount: z.number().int().nonnegative().optional(),
  requestedMaxConcurrency: z.number().int().positive().optional(),
  maxObservedConcurrency: z.number().int().nonnegative().optional(),
  completedWorkloads: z.number().int().nonnegative().optional(),
  failedWorkloads: z.number().int().nonnegative().optional(),
  throughputPerMinute: z.number().nonnegative().optional(),
  executionWindowMs: z.number().nonnegative().optional(),
  measuredConcurrentExecution: z.boolean().optional(),
  isolationVerificationPassed: z.boolean().optional(),
  noCrossBusinessLeakage: z.boolean().optional(),
  businessesCreated: z.number().int().nonnegative().optional(),
  workloads: z.array(z.record(z.string(), z.unknown())).optional(),
  scheduler: z.record(z.string(), z.unknown()).optional(),
  isolationVerification: z.record(z.string(), z.unknown()).optional(),
}).strict();

export type BusinessOperationsInput = z.infer<typeof businessOperationsInputSchema>;
export type BusinessOperationsOutput = z.infer<typeof businessOperationsOutputSchema>;

export function businessOperationsBrainImplementation(): BrainImplementation<BusinessOperationsInput, BusinessOperationsOutput> {
  return {
    definition: requireBusinessBrainDefinition("business-operations-brain"),
    inputSchema: businessOperationsInputSchema,
    outputSchema: businessOperationsOutputSchema,
    memoryPolicy: { readScopes: ["business"], writeScopes: ["business-lifecycle", "operations"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["business-lifecycle/controlled-end-to-end", "operations-lifecycle/workflows", "business-lifecycle/multi-business-operations"],
    authorityRequirements: { permission: "brain:business-operations-brain" },
    supportedTaskClassifications: ["business-lifecycle-creation", "operations-workflow-creation", "controlled-business-lifecycle-execution", "multi-business-operations-execution"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 240_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase05-business-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      if (input.operation === "execute_multi_business_operations") {
        const result = objectRecord(await runMultiBusinessOperations({
          userId: input.userId,
          objective: input.objective,
          workloads: input.workloads,
          businessModel: input.businessModel,
          confirmSandboxOperations: input.confirmSandboxOperations,
          maxConcurrency: input.maxConcurrency,
          idempotencyKey: input.idempotencyKey,
        }));
        const isolation = nestedRecord(result, "isolationVerification");
        const businessIds = Array.isArray(result.businessIds) ? result.businessIds.map((value) => Number(value)) : [];
        return {
          operation: input.operation,
          businessId: Number(businessIds[0] ?? 0),
          duplicate: result.duplicate === true,
          simulationOnly: true,
          multiBusinessContractVersion: typeof result.contractVersion === "string" ? result.contractVersion : undefined,
          multiBusinessBatchId: typeof result.batchId === "string" ? result.batchId : undefined,
          businessIds,
          workloadCount: Number(result.workloadCount ?? 0),
          requestedMaxConcurrency: Number(result.requestedMaxConcurrency ?? 0),
          maxObservedConcurrency: Number(result.maxObservedConcurrency ?? 0),
          completedWorkloads: Number(result.completedWorkloads ?? 0),
          failedWorkloads: Number(result.failedWorkloads ?? 0),
          throughputPerMinute: Number(result.throughputPerMinute ?? 0),
          executionWindowMs: Number(result.executionWindowMs ?? 0),
          measuredConcurrentExecution: result.measuredConcurrentExecution === true,
          isolationVerificationPassed: isolation.passed === true,
          noCrossBusinessLeakage: isolation.passed === true && Number(result.failedWorkloads ?? 1) === 0,
          businessesCreated: Number(result.businessesCreated ?? 0),
          workloads: Array.isArray(result.workloads) ? result.workloads.map((value) => objectRecord(value)) : [],
          scheduler: objectRecord(result.scheduler),
          isolationVerification: isolation,
        };
      }
      if (input.operation === "execute_controlled_business_lifecycle") {
        const result = objectRecord(await runControlledBusinessLifecycle({
          userId: input.userId,
          businessId: input.businessId,
          newBusiness: input.newBusiness,
          objective: input.objective,
          businessModel: input.businessModel,
          confirmSandboxOperations: input.confirmSandboxOperations,
          idempotencyKey: input.idempotencyKey,
        }));
        const lifecycle = nestedRecord(result, "lifecycle");
        const operations = nestedRecord(result, "operations");
        const verification = nestedRecord(result, "verification");
        const onboarding = nestedRecord(result, "onboarding");
        const generatedAssets = objectRecord(result.generatedAssets);
        const generatedAssetCount = Object.values(generatedAssets).filter((value) => value != null && value !== "").length;
        return {
          operation: input.operation,
          businessId: Number(result.businessId),
          duplicate: lifecycle.duplicateRun === true || lifecycle.duplicateCreation === true,
          simulationOnly: true,
          lifecycleId: typeof lifecycle.lifecycleId === "string" ? lifecycle.lifecycleId : null,
          lifecycleStatus: typeof lifecycle.status === "string" ? lifecycle.status : "unknown",
          stageCount: Number(lifecycle.completedStages ?? 0),
          controlledLifecycleContractVersion: typeof result.contractVersion === "string" ? result.contractVersion : undefined,
          controlledBusinessId: Number(result.businessId),
          businessCreated: result.businessCreated === true,
          onboardingImportId: typeof onboarding.importId === "string" ? onboarding.importId : null,
          lifecycleCompletedStages: Number(lifecycle.completedStages ?? 0),
          operationsWorkflowId: typeof operations.workflowId === "string" ? operations.workflowId : null,
          operationsCompleted: operations.workflowStatus === "completed" && operations.allStepsCompleted === true,
          generatedAssetCount,
          monitoringSetupPresent: verification.monitoringSetupPresent === true,
          optimizationEvidencePresent: verification.optimizationEvidencePresent === true,
          verificationPassed: verification.controlledEndToEndWorkflow === true && verification.executableOperationsCompleted === true,
          generatedAssets,
        };
      }
      await requireOwnedBusiness(input.userId, input.businessId);
      if (input.operation === "create_lifecycle") {
        const result = unwrapService(await createBusinessLifecycle(input.userId, {
          businessId: input.businessId,
          objective: input.objective,
          businessModel: input.businessModel,
          idempotencyKey: input.idempotencyKey,
        }), "business lifecycle creation");
        const lifecycle = nestedRecord(result, "lifecycle");
        const stages = Array.isArray(objectRecord(result).stages) ? objectRecord(result).stages as unknown[] : [];
        return {
          operation: input.operation,
          businessId: input.businessId,
          duplicate: objectRecord(result).duplicate === true,
          simulationOnly: objectRecord(result).simulationOnly !== false,
          lifecycleId: typeof lifecycle.lifecycleId === "string" ? lifecycle.lifecycleId : null,
          lifecycleStatus: typeof lifecycle.status === "string" ? lifecycle.status : "unknown",
          stageCount: stages.length,
        };
      }
      const result = unwrapService(await createOperationsWorkflow(input.userId, {
        businessId: input.businessId,
        objective: input.objective,
        idempotencyKey: input.idempotencyKey,
        missionId: input.missionId,
        incomePlanId: input.incomePlanId,
      }), "operations workflow creation");
      const workflow = nestedRecord(result, "workflow");
      const steps = Array.isArray(objectRecord(result).steps) ? objectRecord(result).steps as unknown[] : [];
      return {
        operation: input.operation,
        businessId: input.businessId,
        duplicate: objectRecord(result).duplicate === true,
        simulationOnly: true,
        workflowId: String(workflow.workflowId ?? ""),
        workflowStatus: typeof workflow.status === "string" ? workflow.status : "pending",
        stepCount: steps.length,
        missionDbId: typeof workflow.missionDbId === "number" ? workflow.missionDbId : null,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.operation === "create_lifecycle"
        ? typeof output.lifecycleId === "string" && (output.stageCount ?? 0) > 0
        : output.operation === "create_operations_workflow"
          ? typeof output.workflowId === "string" && output.workflowId.length > 0 && (output.stepCount ?? 0) > 0
          : output.operation === "execute_multi_business_operations"
            ? output.measuredConcurrentExecution === true &&
              output.completedWorkloads === output.workloadCount &&
              output.failedWorkloads === 0 &&
              output.isolationVerificationPassed === true &&
              output.noCrossBusinessLeakage === true
            : output.verificationPassed === true && output.operationsCompleted === true && (output.generatedAssetCount ?? 0) >= 10,
      summary: output.operation === "create_lifecycle"
        ? `Lifecycle ${output.lifecycleId ?? "missing"} with ${output.stageCount ?? 0} stage(s)`
        : output.operation === "create_operations_workflow"
          ? `Workflow ${output.workflowId ?? "missing"} with ${output.stepCount ?? 0} step(s)`
          : output.operation === "execute_multi_business_operations"
            ? `Multi-business batch ${output.multiBusinessBatchId ?? "missing"} completed ${output.completedWorkloads ?? 0}/${output.workloadCount ?? 0} workloads with peak concurrency ${output.maxObservedConcurrency ?? 0}`
            : `Controlled lifecycle ${output.lifecycleId ?? "missing"} completed ${output.lifecycleCompletedStages ?? 0} stages, operations ${output.operationsCompleted === true ? "completed" : "incomplete"}, ${output.generatedAssetCount ?? 0} generated asset reference(s)`,
    }),
  };
}

// ─── Financial Intelligence Brain ───────────────────────────────────────────

const financialInputSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("analyze_profitability"),
    userId: positiveId,
    businessId: positiveId,
    currency: currencySchema.optional(),
  }).strict(),
  z.object({
    operation: z.literal("create_growth_mission"),
    userId: positiveId,
    businessId: positiveId,
    objective: objectiveSchema,
    name: z.string().trim().min(1).max(160).optional(),
    currency: currencySchema.default("USD"),
    budgetCents: positiveCents,
    operatingReserveCents: cents.default(0),
    spendingCapCents: positiveCents,
    lossLimitCents: positiveCents.optional(),
    approvalThresholdCents: cents.default(0),
    monthlyCostLimitCents: positiveCents.optional(),
    targetMonthlyCents: positiveCents.optional(),
    plannedStartupCostCents: cents.optional(),
    plannedMonthlyCostCents: cents.optional(),
    idempotencyKey: idempotencyKeySchema.optional(),
  }).strict(),
  z.object({
    operation: z.literal("analyze_controlled_ledger"),
    userId: positiveId,
    ...controlledFinancialAnalysisRequestSchema.shape,
  }).strict(),
]);

const financialOutputSchema = z.object({
  operation: z.enum(["analyze_profitability", "create_growth_mission", "analyze_controlled_ledger"]),
  businessId: positiveId,
  simulationOnly: z.boolean(),
  liveMoneyActivated: z.boolean(),
  netRevenueCents: z.number().int().optional(),
  netProfitCents: z.number().int().optional(),
  profitMarginPercent: z.number().nullable().optional(),
  costCents: z.number().int().optional(),
  missionId: z.string().optional(),
  missionStatus: z.string().optional(),
  walletId: z.string().nullable().optional(),
  reservationId: z.string().nullable().optional(),
  duplicate: z.boolean().optional(),
  analysis: controlledFinancialAnalysisResultSchema.optional(),
}).strict();

export type FinancialIntelligenceInput = z.infer<typeof financialInputSchema>;
export type FinancialIntelligenceOutput = z.infer<typeof financialOutputSchema>;

export function financialIntelligenceBrainImplementation(): BrainImplementation<FinancialIntelligenceInput, FinancialIntelligenceOutput> {
  return {
    definition: requireBusinessBrainDefinition("financial-intelligence-brain"),
    inputSchema: financialInputSchema,
    outputSchema: financialOutputSchema,
    memoryPolicy: { readScopes: ["business", "finance"], writeScopes: ["finance"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["financial-intelligence/deterministic-analysis", "financial-growth/missions", "economy-lifecycle/profitability"],
    authorityRequirements: { permission: "brain:financial-intelligence-brain" },
    supportedTaskClassifications: ["financial-analysis", "financial-growth-mission-provisioning", "controlled-financial-ledger-analysis"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase05-business-brains.test.ts; src/__tests__/ascension-phase21-financial-intelligence.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusiness(input.userId, input.businessId);
      if (input.operation === "analyze_controlled_ledger") {
        const { operation: _operation, userId: _inputUserId, ...analysisInput } = input;
        const analysis = await analyzeControlledFinancialLedger(input.userId, analysisInput);
        return {
          operation: input.operation,
          businessId: input.businessId,
          simulationOnly: true,
          liveMoneyActivated: false,
          analysis,
        };
      }
      if (input.operation === "analyze_profitability") {
        const result = unwrapService(await getEconomyProfitability(input.userId, input.businessId, input.currency), "profitability analysis");
        const metrics = nestedRecord(result, "metrics");
        return {
          operation: input.operation,
          businessId: input.businessId,
          simulationOnly: objectRecord(result).simulationOnly !== false,
          liveMoneyActivated: false,
          netRevenueCents: Number(metrics.netRevenueCents ?? 0),
          netProfitCents: Number(metrics.netProfitCents ?? 0),
          profitMarginPercent: typeof metrics.profitMarginPercent === "number" ? metrics.profitMarginPercent : null,
          costCents: Number(metrics.costCents ?? 0),
        };
      }
      const result = unwrapService(await createFinancialGrowthMission(input.userId, {
        businessId: input.businessId,
        objective: input.objective,
        name: input.name,
        currency: input.currency,
        budgetCents: input.budgetCents,
        operatingReserveCents: input.operatingReserveCents,
        spendingCapCents: input.spendingCapCents,
        lossLimitCents: input.lossLimitCents,
        approvalThresholdCents: input.approvalThresholdCents,
        monthlyCostLimitCents: input.monthlyCostLimitCents,
        targetMonthlyCents: input.targetMonthlyCents,
        plannedStartupCostCents: input.plannedStartupCostCents,
        plannedMonthlyCostCents: input.plannedMonthlyCostCents,
        idempotencyKey: input.idempotencyKey,
      }), "financial growth mission creation");
      const mission = nestedRecord(result, "mission");
      const wallet = nestedRecord(result, "wallet");
      const reservation = nestedRecord(result, "reservation");
      return {
        operation: input.operation,
        businessId: input.businessId,
        simulationOnly: objectRecord(result).simulationOnly !== false,
        liveMoneyActivated: objectRecord(result).liveMoneyActivated === true,
        missionId: String(mission.missionId ?? ""),
        missionStatus: typeof mission.status === "string" ? mission.status : "unknown",
        walletId: typeof wallet.walletId === "string" ? wallet.walletId : null,
        reservationId: typeof reservation.reservationId === "string" ? reservation.reservationId : null,
        duplicate: objectRecord(result).duplicate === true,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.operation === "analyze_controlled_ledger"
        ? output.analysis?.dataQuality.authoritativeLedgerReplayed === true &&
          output.analysis.dataQuality.duplicateTransactionsRejected === true &&
          output.analysis.externalActionsExecuted === false &&
          output.analysis.scenarioAnalysis.guarantee === false
        : output.operation === "analyze_profitability"
          ? typeof output.netRevenueCents === "number" && typeof output.costCents === "number"
          : typeof output.missionId === "string" && output.missionId.length > 0 && output.liveMoneyActivated === false,
      summary: output.operation === "analyze_controlled_ledger"
        ? `Controlled ledger net revenue ${output.analysis?.metrics.netRevenueCents ?? 0} cents, net profit ${output.analysis?.metrics.netProfitCents ?? 0} cents, approval ${output.analysis?.approval.status ?? "missing"}`
        : output.operation === "analyze_profitability"
          ? `Profitability net revenue ${output.netRevenueCents ?? 0} cents, cost ${output.costCents ?? 0} cents`
          : `Financial mission ${output.missionId ?? "missing"} status ${output.missionStatus ?? "unknown"}; live money ${output.liveMoneyActivated}`,
    }),
  };
}

// ─── E-commerce Brain ───────────────────────────────────────────────────────

const ecommerceInputSchema = z.object({
  operation: z.literal("execute_sandbox_digital_sale"),
  userId: positiveId,
  businessId: positiveId,
  productId: z.string().min(1).optional(),
  productTitle: z.string().trim().min(3).max(200),
  productDescription: z.string().trim().max(2_000).optional(),
  priceCents: sandboxPriceCents,
  currency: currencySchema.default("USD"),
  customerId: z.string().min(1).optional(),
  customerEmail: z.string().email().optional(),
  quantity: z.number().int().positive().max(10).default(1),
  idempotencyKey: idempotencyKeySchema,
  paymentKey: z.string().trim().min(12).max(160).regex(/^sandbox:/, "sandbox payment keys must start with sandbox:"),
}).strict();

const ecommerceOutputSchema = z.object({
  operation: z.literal("execute_sandbox_digital_sale"),
  businessId: positiveId,
  productId: z.string(),
  customerId: z.string(),
  checkoutId: z.string(),
  checkoutStatus: z.string(),
  orderId: z.string().nullable(),
  orderStatus: z.string().nullable(),
  totalCents: z.number().int().nonnegative(),
  netCents: z.number().int().nonnegative().nullable(),
  duplicateCheckout: z.boolean(),
  duplicateOrder: z.boolean(),
  sandboxExecution: z.literal(true),
  realMoney: z.literal(false),
}).strict();

export type EcommerceInput = z.infer<typeof ecommerceInputSchema>;
export type EcommerceOutput = z.infer<typeof ecommerceOutputSchema>;

export function ecommerceBrainImplementation(): BrainImplementation<EcommerceInput, EcommerceOutput> {
  return {
    definition: requireBusinessBrainDefinition("ecommerce-brain"),
    inputSchema: ecommerceInputSchema,
    outputSchema: ecommerceOutputSchema,
    memoryPolicy: { readScopes: ["business", "commerce"], writeScopes: ["commerce", "customers"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["commerce-lifecycle/checkout", "commerce-lifecycle/products", "unified-customer-intelligence/profiles"],
    authorityRequirements: { permission: "brain:ecommerce-brain" },
    supportedTaskClassifications: ["sandbox-commerce-execution"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase05-business-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusiness(input.userId, input.businessId);
      let productId = input.productId;
      if (productId) {
        const [product] = await db.select().from(commerceProducts).where(and(
          eq(commerceProducts.userId, input.userId),
          eq(commerceProducts.businessId, input.businessId),
          eq(commerceProducts.productId, productId),
        )).limit(1);
        if (!product) throw new BrainAuthorityError("Commerce product is not owned by the trusted user/business context");
        if (product.status !== "active") throw new Error(`Commerce product is ${product.status}, not active`);
        const metadata = objectRecord(product.metadata);
        const storedPriceCents = typeof metadata.priceCents === "number" ? metadata.priceCents : product.basePrice == null ? null : Math.round(product.basePrice * 100);
        if (product.title !== input.productTitle || storedPriceCents !== input.priceCents || product.currency !== input.currency) {
          throw new Error("Explicit commerce product does not match the requested title, price and currency");
        }
      } else {
        const sandboxProductId = stableSandboxId("prod", `${input.userId}:${input.businessId}:${input.idempotencyKey}:product`);
        productId = sandboxProductId;
        await db.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sandboxProductId}))`);
          const [existingProduct] = await tx.select().from(commerceProducts).where(eq(commerceProducts.productId, sandboxProductId)).limit(1);
          if (existingProduct) {
            const metadata = objectRecord(existingProduct.metadata);
            const sameProduct = existingProduct.userId === input.userId
              && existingProduct.businessId === input.businessId
              && existingProduct.title === input.productTitle
              && Number(metadata.priceCents) === input.priceCents
              && existingProduct.currency === input.currency;
            if (!sameProduct) throw new Error("Sandbox product idempotency key collides with a different product");
            return;
          }
          await tx.insert(commerceProducts).values({
            productId: sandboxProductId,
            userId: input.userId,
            businessId: input.businessId,
            title: input.productTitle,
            description: input.productDescription ?? null,
            productType: "digital",
            status: "active",
            basePrice: input.priceCents / 100,
            currency: input.currency,
            isDigital: true,
            inventoryPolicy: "unlimited",
            tags: ["ascension-phase05", "sandbox-commerce"],
            metadata: { sandboxOnly: true, createdByBrain: "ecommerce-brain", priceCents: input.priceCents },
          });
        });
      }


      let customerId = input.customerId;
      if (customerId) {
        const [customer] = await db.select().from(customerProfiles).where(and(
          eq(customerProfiles.userId, input.userId),
          eq(customerProfiles.businessId, input.businessId),
          eq(customerProfiles.customerId, customerId),
          eq(customerProfiles.isActive, true),
        )).limit(1);
        if (!customer) throw new BrainAuthorityError("Commerce customer is not owned by the trusted user/business context");
      } else {
        customerId = stableSandboxId("cust", `${input.userId}:${input.businessId}:${input.idempotencyKey}:customer`);
        const [existingCustomer] = await db.select().from(customerProfiles).where(eq(customerProfiles.customerId, customerId)).limit(1);
        if (existingCustomer) {
          const sameCustomer = existingCustomer.userId === input.userId
            && existingCustomer.businessId === input.businessId
            && existingCustomer.isActive === true
            && (existingCustomer.email ?? null) === (input.customerEmail ?? null);
          if (!sameCustomer) throw new Error("Sandbox customer idempotency key collides with a different customer");
        } else {
          const customer = await createCustomerProfile({
            customerId,
            userId: input.userId,
            businessId: input.businessId,
            entityType: "customer",
            email: input.customerEmail,
            source: "ecommerce-brain-sandbox",
            tags: ["ascension-phase05", "sandbox-commerce"],
            customFields: { sandboxOnly: true, idempotencyKey: input.idempotencyKey },
          });
          customerId = customer.customerId;
        }
      }

      if (!input.customerId) {
        const [provisionedCustomer] = await db.select().from(customerProfiles).where(eq(customerProfiles.customerId, customerId ?? "")).limit(1);
        const sameCustomer = provisionedCustomer
          && provisionedCustomer.userId === input.userId
          && provisionedCustomer.businessId === input.businessId
          && provisionedCustomer.isActive === true
          && (provisionedCustomer.email ?? null) === (input.customerEmail ?? null);
        if (!sameCustomer) throw new Error("Sandbox customer provisioning did not return the requested customer scope");
      }

      const resolvedCustomerId = customerId;
      if (!resolvedCustomerId) throw new Error("Customer profile creation did not produce a customer id");

      const checkoutResult = unwrapService(await createCheckoutSession(input.userId, {
        businessId: input.businessId,
        customerId: resolvedCustomerId,
        idempotencyKey: input.idempotencyKey,
        currency: input.currency,
        items: [{ productId, itemType: "digital", quantity: input.quantity }],
        attribution: { simulationOnly: true, notRealMoney: true, channel: "sandbox", source: "ecommerce-brain" },
      }), "sandbox checkout creation");
      const checkout = nestedRecord(checkoutResult, "checkout");
      const checkoutId = String(checkout.checkoutId ?? "");
      const duplicateCheckout = objectRecord(checkoutResult).duplicate === true;
      const completion = unwrapService(await completeCheckoutSession(input.userId, checkoutId, {
        paymentKey: input.paymentKey,
        feeCents: 0,
      }), "sandbox checkout completion");
      const order = nestedRecord(completion, "order");
      const [finalCheckout] = await db.select().from(commerceCheckoutSessions).where(and(
        eq(commerceCheckoutSessions.userId, input.userId),
        eq(commerceCheckoutSessions.businessId, input.businessId),
        eq(commerceCheckoutSessions.checkoutId, checkoutId),
      )).limit(1);
      return {
        operation: input.operation,
        businessId: input.businessId,
        productId,
        customerId: resolvedCustomerId,
        checkoutId,
        checkoutStatus: finalCheckout?.status ?? "unknown",
        orderId: typeof order.orderId === "string" ? order.orderId : null,
        orderStatus: typeof order.status === "string" ? order.status : null,
        totalCents: Number(checkout.totalCents ?? input.priceCents * input.quantity),
        netCents: typeof order.netCents === "number" ? order.netCents : null,
        duplicateCheckout,
        duplicateOrder: objectRecord(completion).duplicate === true,
        sandboxExecution: true,
        realMoney: false,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.checkoutId.length > 0
        && output.checkoutStatus === "completed"
        && output.orderId != null
        && output.orderStatus === "paid"
        && output.totalCents > 0
        && output.netCents === output.totalCents
        && output.realMoney === false
        && output.sandboxExecution === true,
      summary: `Sandbox digital sale checkout ${output.checkoutId}, order ${output.orderId ?? "missing"}, real money ${output.realMoney}`,
    }),
  };
}

// ─── Marketing and Sales Brain ──────────────────────────────────────────────

const marketingInputSchema = z.object({
  operation: z.literal("prepare_controlled_campaign"),
  userId: positiveId,
  businessId: positiveId,
  name: z.string().trim().min(3).max(160),
  objective: objectiveSchema,
  creativeName: z.string().trim().min(3).max(160),
  creativeContent: z.string().trim().min(10).max(5_000),
  builderCreativeIntegration: builderCreativeIntegrationInputSchema.optional(),
  syntheticPerformance: syntheticPerformanceSchema.optional(),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const marketingOutputSchema = z.object({
  operation: z.literal("prepare_controlled_campaign"),
  businessId: positiveId,
  campaignId: z.string(),
  campaignStatus: z.string(),
  mediaJobId: z.string(),
  creativeId: z.string(),
  ready: z.boolean(),
  creativeCount: z.number().int().positive(),
  sandboxOnly: z.literal(true),
  externalPublishing: z.literal(false),
  paidMediaExecuted: z.literal(false),
  builderIntegrated: z.boolean().optional(),
  studioFileId: positiveId.optional(),
  landingPageId: positiveId.optional(),
  emailCampaignId: positiveId.optional(),
  canonicalAssetIds: z.object({
    logo: positiveId,
    landingPage: positiveId,
    campaign: positiveId,
  }).strict().optional(),
  audienceConfigured: z.boolean().optional(),
  conversionTrackingConfigured: z.boolean().optional(),
  socialPostDraftId: z.string().optional(),
  performanceAnalysis: z.object({
    impressions: z.number().int().nonnegative(),
    clicks: z.number().int().nonnegative(),
    conversions: z.number().int().nonnegative(),
    revenueCents: z.number().int().nonnegative(),
    spendCents: z.number().int().nonnegative(),
    ctr: z.number().nonnegative(),
    conversionRate: z.number().nonnegative(),
    syntheticMeasurementOnly: z.literal(true),
  }).strict().optional(),
}).strict();

export type MarketingSalesInput = z.infer<typeof marketingInputSchema>;
export type MarketingSalesOutput = z.infer<typeof marketingOutputSchema>;

export function marketingSalesBrainImplementation(): BrainImplementation<MarketingSalesInput, MarketingSalesOutput> {
  return {
    definition: requireBusinessBrainDefinition("marketing-sales-brain"),
    inputSchema: marketingInputSchema,
    outputSchema: marketingOutputSchema,
    memoryPolicy: { readScopes: ["business", "marketing"], writeScopes: ["marketing"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["acquisition-lifecycle/campaigns", "acquisition-lifecycle/creative-media", "creative-marketing/integration"],
    authorityRequirements: { permission: "brain:marketing-sales-brain" },
    supportedTaskClassifications: ["controlled-marketing-workflow-preparation"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase05-business-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusiness(input.userId, input.businessId);
      if (input.syntheticPerformance && !input.builderCreativeIntegration) {
        throw new Error("Synthetic performance analysis requires the integrated Builder creative workflow");
      }

      let integrated: IntegratedCreativeAssets | null = null;
      if (input.builderCreativeIntegration) {
        integrated = await prepareIntegratedCreativeAssets(input.userId, input.businessId, {
          ...input.builderCreativeIntegration,
          idempotencyKey: input.idempotencyKey,
        });
      }
      const creativeContent = integrated?.creativeContent ?? input.creativeContent;
      const integrationMetadata = integrated ? {
        builderProjectId: integrated.builderProjectId,
        builderSessionId: integrated.builderSessionId,
        studioFileId: integrated.studioFileId,
        landingPageId: integrated.landingPageId,
        landingPageSlug: integrated.landingPageSlug,
        emailCampaignId: integrated.emailCampaignId,
        audienceConfiguration: integrated.audienceConfiguration,
        conversionTracking: integrated.conversionTracking,
        truthfulClaimsValidated: integrated.truthfulClaimsValidated,
      } : {};
      const campaignResult = unwrapService(await createAcquisitionCampaign(input.userId, {
        businessId: input.businessId,
        name: input.name,
        channelType: "organic",
        objective: input.objective,
        idempotencyKey: input.idempotencyKey,
        attribution: integrated ? {
          landingPageId: integrated.landingPageId,
          audience: integrated.audience,
          conversionTrackingMode: "controlled_internal_measurement",
          syntheticMeasurementOnly: input.syntheticPerformance != null,
        } : {},
        metadata: { sandboxOnly: true, createdByBrain: "marketing-sales-brain", ...integrationMetadata },
      }), "acquisition campaign creation");
      const campaign = nestedRecord(campaignResult, "campaign");
      const campaignId = String(campaign.campaignId ?? "");
      const mediaResult = unwrapService(await createAcquisitionMediaJob(input.userId, {
        businessId: input.businessId,
        campaignId,
        idempotencyKey: `${input.idempotencyKey}:media`,
        mediaType: "copy",
        prompt: creativeContent,
      }), "acquisition media job creation");
      const mediaJobId = String(nestedRecord(mediaResult, "mediaJob").mediaJobId ?? "");
      unwrapService(await completeAcquisitionMediaJob(input.userId, mediaJobId), "acquisition media job completion");
      const creativeResult = unwrapService(await createAcquisitionCreative(input.userId, {
        businessId: input.businessId,
        campaignId,
        mediaJobId,
        variantKey: "primary",
        name: input.creativeName,
        content: creativeContent,
        ...(integrated ? { assetUrl: integrated.studioAssetUrl } : {}),
        metadata: integrated ? {
          builderProjectId: integrated.builderProjectId,
          builderSessionId: integrated.builderSessionId,
          studioFileId: integrated.studioFileId,
          truthfulClaimsValidated: true,
          generatedRasterImageClaimed: false,
        } : {},
      }), "acquisition creative creation");
      const creativeId = String(nestedRecord(creativeResult, "creative").creativeId ?? "");
      const prepared = unwrapService(await prepareAcquisitionCampaign(input.userId, campaignId), "acquisition campaign preparation");
      const campaignCreatedAt = campaign.createdAt instanceof Date ? campaign.createdAt : new Date(String(campaign.createdAt ?? Date.now()));

      let socialPostDraftId: string | undefined;
      if (integrated) {
        const scheduled = unwrapService(await scheduleAcquisitionPost(input.userId, {
          businessId: input.businessId,
          campaignId,
          creativeId,
          idempotencyKey: `${input.idempotencyKey}:post`,
          platform: "twitter",
          scheduledAt: new Date(campaignCreatedAt.getTime() + 24 * 60 * 60 * 1_000),
          linkUrl: null,
          draftOnly: true,
        }), "acquisition draft social post scheduling");
        socialPostDraftId = String(nestedRecord(scheduled, "post").postId ?? "");
      }

      let performanceAnalysis: MarketingSalesOutput["performanceAnalysis"];
      if (integrated && input.syntheticPerformance) {
        unwrapService(await importAcquisitionResults(input.userId, {
          businessId: input.businessId,
          campaignId,
          creativeId,
          importKey: `${input.idempotencyKey}:performance`,
          impressions: input.syntheticPerformance.impressions,
          clicks: input.syntheticPerformance.clicks,
          conversions: input.syntheticPerformance.conversions,
          revenueCents: input.syntheticPerformance.revenueCents,
          spendCents: 0,
          currency: input.syntheticPerformance.currency,
          occurredAt: campaignCreatedAt,
          attribution: {
            landingPageId: integrated.landingPageId,
            controlledSyntheticMeasurement: true,
            externalAnalyticsProviderMutation: false,
          },
        }), "controlled acquisition performance import");
        const detail = unwrapService(await getAcquisitionCampaignDetail(input.userId, campaignId), "controlled acquisition performance detail");
        const metrics = objectRecord(objectRecord(detail).metrics);
        const impressions = Number(metrics.impressions ?? 0);
        const clicks = Number(metrics.clicks ?? 0);
        const conversions = Number(metrics.conversions ?? 0);
        performanceAnalysis = {
          impressions,
          clicks,
          conversions,
          revenueCents: Number(metrics.revenueCents ?? 0),
          spendCents: Number(metrics.spendCents ?? 0),
          ctr: impressions > 0 ? clicks / impressions : 0,
          conversionRate: clicks > 0 ? conversions / clicks : 0,
          syntheticMeasurementOnly: true,
        };
      }

      const campaignCanonicalAssetId = integrated
        ? await registerControlledCampaignAsset(input.userId, input.businessId, {
          campaignId,
          campaignName: input.name,
          builderProjectId: integrated.builderProjectId,
          landingPageId: integrated.landingPageId,
        })
        : null;

      return {
        operation: input.operation,
        businessId: input.businessId,
        campaignId,
        campaignStatus: String(nestedRecord(prepared, "campaign").status ?? "ready"),
        mediaJobId,
        creativeId,
        ready: objectRecord(prepared).ready === true,
        creativeCount: Number(objectRecord(prepared).creativeCount ?? 0),
        sandboxOnly: true,
        externalPublishing: false,
        paidMediaExecuted: false,
        ...(integrated ? {
          builderIntegrated: true,
          studioFileId: integrated.studioFileId,
          landingPageId: integrated.landingPageId,
          emailCampaignId: integrated.emailCampaignId,
          canonicalAssetIds: {
            logo: integrated.canonicalAssetIds.logo,
            landingPage: integrated.canonicalAssetIds.landingPage,
            campaign: campaignCanonicalAssetId!,
          },
          audienceConfigured: true,
          conversionTrackingConfigured: true,
          ...(socialPostDraftId ? { socialPostDraftId } : {}),
          ...(performanceAnalysis ? { performanceAnalysis } : {}),
        } : {}),
      };
    },
    validateOutcome: async (output) => ({
      passed: output.ready && output.campaignStatus === "ready" && output.externalPublishing === false && output.paidMediaExecuted === false,
      summary: `Campaign ${output.campaignId} ready with ${output.creativeCount} creative(s); external publishing ${output.externalPublishing}`,
    }),
  };
}

// ─── Market and Opportunity Brain ───────────────────────────────────────────

const marketInputSchema = z.object({
  operation: z.literal("discover_opportunities"),
  userId: positiveId,
  businessId: positiveId,
}).strict();

const marketOutputSchema = z.object({
  operation: z.literal("discover_opportunities"),
  businessId: positiveId,
  analysisReportId: z.string(),
  opportunityReportId: z.string(),
  findingCount: z.number().int().nonnegative(),
  totalOpportunities: z.number().int().nonnegative(),
  criticalOpportunities: z.number().int().nonnegative(),
  highPriorityOpportunities: z.number().int().nonnegative(),
  highestScore: z.number().nullable(),
}).strict();

export type MarketOpportunityInput = z.infer<typeof marketInputSchema>;
export type MarketOpportunityOutput = z.infer<typeof marketOutputSchema>;

export function marketOpportunityBrainImplementation(): BrainImplementation<MarketOpportunityInput, MarketOpportunityOutput> {
  return {
    definition: requireBusinessBrainDefinition("market-opportunity-brain"),
    inputSchema: marketInputSchema,
    outputSchema: marketOutputSchema,
    memoryPolicy: { readScopes: ["business", "analysis", "opportunities"], writeScopes: ["analysis", "opportunities"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["business-analysis/orchestrator", "opportunity-discovery/scanner"],
    authorityRequirements: { permission: "brain:market-opportunity-brain" },
    supportedTaskClassifications: ["market-opportunity-discovery"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 60_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase05-business-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusiness(input.userId, input.businessId);
      const analysis = await runBusinessAnalysis(input.businessId, input.userId);
      if (!analysis) throw new Error("Business analysis did not produce a report");
      const report = await runOpportunityDiscovery(input.businessId, input.userId);
      if (!report) throw new Error("Opportunity discovery did not produce a report");
      return {
        operation: input.operation,
        businessId: input.businessId,
        analysisReportId: analysis.id,
        opportunityReportId: report.id,
        findingCount: analysis.findingCount,
        totalOpportunities: report.totalOpportunities,
        criticalOpportunities: report.criticalOpportunities,
        highPriorityOpportunities: report.highPriorityOpportunities,
        highestScore: report.highestScore,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.analysisReportId.length > 0 && output.opportunityReportId.length > 0,
      summary: `Analysis ${output.analysisReportId}; opportunity report ${output.opportunityReportId} with ${output.totalOpportunities} opportunity(ies)`,
    }),
  };
}

// ─── Growth and Strategy Brain ──────────────────────────────────────────────

const growthInputSchema = z.object({
  operation: z.literal("build_growth_strategy"),
  userId: positiveId,
  businessId: positiveId,
}).strict();

const growthOutputSchema = z.object({
  operation: z.literal("build_growth_strategy"),
  businessId: positiveId,
  analysisReportId: z.string(),
  opportunityReportId: z.string(),
  simulationReportId: z.string(),
  decisionReportId: z.string(),
  strategyReportId: z.string(),
  planningReportId: z.string().nullable(),
  scenarioCount: z.number().int().nonnegative(),
  programCount: z.number().int().nonnegative().nullable(),
  initiativeCount: z.number().int().nonnegative().nullable(),
  overallConfidence: z.number(),
}).strict();

export type GrowthStrategyInput = z.infer<typeof growthInputSchema>;
export type GrowthStrategyOutput = z.infer<typeof growthOutputSchema>;

export function growthStrategyBrainImplementation(): BrainImplementation<GrowthStrategyInput, GrowthStrategyOutput> {
  return {
    definition: requireBusinessBrainDefinition("growth-strategy-brain"),
    inputSchema: growthInputSchema,
    outputSchema: growthOutputSchema,
    memoryPolicy: { readScopes: ["business", "analysis", "opportunities", "strategy"], writeScopes: ["analysis", "opportunities", "simulations", "decisions", "strategy", "planning"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["future-simulation/orchestrator", "decision-intelligence/orchestrator", "executive-strategy/strategy-orchestrator", "strategic-planning/planner"],
    authorityRequirements: { permission: "brain:growth-strategy-brain" },
    supportedTaskClassifications: ["growth-strategy-chain"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 90_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase05-business-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusiness(input.userId, input.businessId);
      const analysis = await runBusinessAnalysis(input.businessId, input.userId);
      if (!analysis) throw new Error("Growth strategy chain stopped: business analysis did not produce a report");
      const opportunities = await runOpportunityDiscovery(input.businessId, input.userId);
      if (!opportunities) throw new Error("Growth strategy chain stopped: opportunity discovery did not produce a report");
      const simulation = await runFutureSimulation(input.businessId, input.userId);
      if (!simulation) throw new Error("Growth strategy chain stopped: future simulation did not produce a report");
      const decision = await runDecisionIntelligence(input.businessId, input.userId);
      const strategy = await runStrategyEngine(input.businessId, input.userId);
      const planning = await runStrategicPlanning({ userId: input.userId, businessId: input.businessId });
      return {
        operation: input.operation,
        businessId: input.businessId,
        analysisReportId: analysis.id,
        opportunityReportId: opportunities.id,
        simulationReportId: simulation.id,
        decisionReportId: decision.id,
        strategyReportId: strategy.id,
        planningReportId: planning?.reportId ?? null,
        scenarioCount: simulation.scenarioCount,
        programCount: planning?.programCount ?? null,
        initiativeCount: planning?.initiativeCount ?? null,
        overallConfidence: strategy.overallConfidence,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.simulationReportId.length > 0
        && output.decisionReportId.length > 0
        && output.strategyReportId.length > 0
        && output.planningReportId != null
        && (output.programCount ?? 0) > 0,
      summary: `Growth chain produced ${output.scenarioCount} scenario(s), decision ${output.decisionReportId}, strategy ${output.strategyReportId}`,
    }),
  };
}
