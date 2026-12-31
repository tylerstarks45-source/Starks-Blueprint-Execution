import { randomUUID } from "node:crypto";
import { z } from "zod";
import { BrainAuthorityError, invokeBrain, type BrainImplementation } from "./brain-invocation";
import type { BrainResultEnvelope } from "./contracts";
import {
  businessOperationsBrainImplementation,
  ecommerceBrainImplementation,
  financialIntelligenceBrainImplementation,
  growthStrategyBrainImplementation,
  marketingSalesBrainImplementation,
  marketOpportunityBrainImplementation,
  type BusinessOperationsOutput,
  type EcommerceOutput,
  type FinancialIntelligenceOutput,
  type GrowthStrategyOutput,
  type MarketingSalesOutput,
  type MarketOpportunityOutput,
} from "./business-brain-implementations";

// ─── ASCENSION Phase 05 canonical controlled business workflow ─────────────
// Explicit structured business execution through the same governed invocation
// envelope used by the canonical core mission. This is deliberately not
// triggered by free-form chat: business lifecycle, commerce, marketing and
// financial scaffolding require explicit structured intent.

const positiveId = z.number().int().positive();
const positiveCents = z.number().int().positive().max(1_000_000_000);
const cents = z.number().int().nonnegative().max(1_000_000_000);
const sandboxPriceCents = z.number().int().positive().max(3_000_000);

const canonicalBusinessWorkflowObjectSchema = z.object({
  userId: positiveId,
  businessId: positiveId,
  objective: z.string().trim().min(10).max(2_000),
  businessModel: z.enum(["ecommerce", "saas", "affiliate_marketing", "digital_products", "professional_services", "unfamiliar"]).default("digital_products"),
  productTitle: z.string().trim().min(3).max(200),
  productDescription: z.string().trim().max(2_000).optional(),
  priceCents: sandboxPriceCents,
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/, "currency must be a three-letter ISO-style code").transform((value) => value.toUpperCase()).default("USD"),
  budgetCents: positiveCents,
  operatingReserveCents: cents.default(0),
  spendingCapCents: positiveCents,
  approvalThresholdCents: cents.default(0),
  campaignName: z.string().trim().min(3).max(160),
  creativeName: z.string().trim().min(3).max(160),
  creativeContent: z.string().trim().min(10).max(5_000),
  idempotencyKey: z.string().trim().min(8).max(120),
}).strict();

function budgetWithinCap(input: { operatingReserveCents: number; spendingCapCents: number; budgetCents: number }): boolean {
  return input.operatingReserveCents + input.spendingCapCents <= input.budgetCents;
}

const budgetRefinementOptions = {
  message: "operatingReserveCents plus spendingCapCents cannot exceed budgetCents",
  path: ["spendingCapCents"],
};

const budgetRefinement = [budgetWithinCap, budgetRefinementOptions] as const;

export const canonicalBusinessWorkflowInputSchema = canonicalBusinessWorkflowObjectSchema.refine(...budgetRefinement);

// Authenticated HTTP callers never supply userId; the route derives it from
// the active session. Use this schema for frontend/backend request contracts.
export const canonicalBusinessWorkflowClientInputSchema = canonicalBusinessWorkflowObjectSchema
  .omit({ userId: true })
  .refine(...budgetRefinement);

export type CanonicalBusinessWorkflowInput = z.input<typeof canonicalBusinessWorkflowInputSchema>;
export type CanonicalBusinessWorkflowClientInput = z.input<typeof canonicalBusinessWorkflowClientInputSchema>;

export interface CanonicalBusinessWorkflowSecurityContext {
  trustedUserId: string | number;
  trustedTenantId?: string | number;
}

export interface CanonicalBusinessWorkflowOutput {
  workflowExecutionId: string;
  completed: boolean;
  lifecycle: BusinessOperationsOutput | null;
  operationsWorkflow: BusinessOperationsOutput | null;
  financialAnalysis: FinancialIntelligenceOutput | null;
  financialMission: FinancialIntelligenceOutput | null;
  commerceSale: EcommerceOutput | null;
  marketingCampaign: MarketingSalesOutput | null;
  marketOpportunities: MarketOpportunityOutput | null;
  growthStrategy: GrowthStrategyOutput | null;
  invocations: BrainResultEnvelope[];
  failedBrains: string[];
  partialBrains: string[];
  realMoney: false;
  externalPublishing: false;
  paidAdvertising: false;
  productionDeployment: false;
}

function workflowTask(params: {
  brainId: string;
  classification: string;
  objective: string;
  userId: number;
  businessId: number;
  missionId: string;
}) {
  return {
    taskId: randomUUID(),
    missionId: params.missionId,
    tenantId: params.userId,
    userId: params.userId,
    businessId: params.businessId,
    assignedBrainId: params.brainId,
    taskClassification: params.classification,
    objective: params.objective.slice(0, 2_000),
    authority: {
      permissions: [`brain:${params.brainId}`],
      approvalIds: [],
      maxCostMicros: 0,
      externalSideEffectsAllowed: false,
      destructiveActionsAllowed: false,
      financialActionsAllowed: false,
      productionActionsAllowed: false,
    },
    priority: "normal" as const,
    executionMode: "assisted" as const,
  };
}

async function invokeWorkflowBrain<TInput, TOutput>(
  brain: BrainImplementation<TInput, TOutput>,
  input: TInput,
  params: {
    classification: string;
    objective: string;
    userId: number;
    businessId: number;
    missionId: string;
    trustedUserId: string | number;
    trustedTenantId?: string | number;
  },
): Promise<BrainResultEnvelope> {
  return invokeBrain(brain, input, {
    task: workflowTask({
      brainId: brain.definition.name,
      classification: params.classification,
      objective: params.objective,
      userId: params.userId,
      businessId: params.businessId,
      missionId: params.missionId,
    }),
    trustedUserId: params.trustedUserId,
    trustedTenantId: params.trustedTenantId,
  });
}

function usable(result: BrainResultEnvelope): unknown | null {
  return result.status === "completed" || result.status === "partial" ? result.output : null;
}

export async function runCanonicalBusinessWorkflow(
  rawInput: CanonicalBusinessWorkflowInput,
  securityContext: CanonicalBusinessWorkflowSecurityContext,
): Promise<CanonicalBusinessWorkflowOutput> {
  const input = canonicalBusinessWorkflowInputSchema.parse(rawInput);
  if (securityContext.trustedUserId == null || String(securityContext.trustedUserId) !== String(input.userId)) {
    throw new BrainAuthorityError("Canonical business workflow input user scope does not match the trusted execution context");
  }
  if (securityContext.trustedTenantId != null && String(securityContext.trustedTenantId) !== String(input.userId)) {
    throw new BrainAuthorityError("Canonical business workflow input tenant scope does not match the trusted execution context");
  }
  const missionId = randomUUID();
  const invocationParams = {
    objective: input.objective,
    userId: input.userId,
    businessId: input.businessId,
    missionId,
    trustedUserId: securityContext.trustedUserId,
    trustedTenantId: securityContext.trustedTenantId,
  };
  const invocations: BrainResultEnvelope[] = [];
  const failedBrains: string[] = [];
  const partialBrains: string[] = [];
  const outputs: Record<string, unknown> = {};

  async function step<TInput, TOutput>(
    key: string,
    brain: BrainImplementation<TInput, TOutput>,
    inputValue: TInput,
    classification: string,
  ): Promise<boolean> {
    const result = await invokeWorkflowBrain(brain, inputValue, { ...invocationParams, classification });
    invocations.push(result);
    if (result.status === "failed") {
      failedBrains.push(result.brainId);
      return false;
    }
    if (result.status === "partial") partialBrains.push(result.brainId);
    outputs[key] = usable(result);
    return result.status === "completed";
  }

  let stepCompleted = await step("lifecycle", businessOperationsBrainImplementation(), {
    operation: "create_lifecycle",
    userId: input.userId,
    businessId: input.businessId,
    objective: input.objective,
    businessModel: input.businessModel,
    idempotencyKey: `${input.idempotencyKey}:lifecycle`,
  }, "business-lifecycle-creation");
  if (!stepCompleted) return finish();

  stepCompleted = await step("operationsWorkflow", businessOperationsBrainImplementation(), {
    operation: "create_operations_workflow",
    userId: input.userId,
    businessId: input.businessId,
    objective: input.objective,
    idempotencyKey: `${input.idempotencyKey}:operations`,
  }, "operations-workflow-creation");
  if (!stepCompleted) return finish();

  stepCompleted = await step("financialAnalysis", financialIntelligenceBrainImplementation(), {
    operation: "analyze_profitability",
    userId: input.userId,
    businessId: input.businessId,
    currency: input.currency,
  }, "financial-analysis");
  if (!stepCompleted) return finish();

  stepCompleted = await step("financialMission", financialIntelligenceBrainImplementation(), {
    operation: "create_growth_mission",
    userId: input.userId,
    businessId: input.businessId,
    objective: input.objective,
    currency: input.currency,
    budgetCents: input.budgetCents,
    operatingReserveCents: input.operatingReserveCents,
    spendingCapCents: input.spendingCapCents,
    approvalThresholdCents: input.approvalThresholdCents,
    idempotencyKey: `${input.idempotencyKey}:financial`,
  }, "financial-growth-mission-provisioning");
  if (!stepCompleted) return finish();

  stepCompleted = await step("commerceSale", ecommerceBrainImplementation(), {
    operation: "execute_sandbox_digital_sale",
    userId: input.userId,
    businessId: input.businessId,
    productTitle: input.productTitle,
    productDescription: input.productDescription,
    priceCents: input.priceCents,
    currency: input.currency,
    quantity: 1,
    idempotencyKey: `${input.idempotencyKey}:checkout`,
    paymentKey: `sandbox:${missionId}`,
  }, "sandbox-commerce-execution");
  if (!stepCompleted) return finish();

  stepCompleted = await step("marketingCampaign", marketingSalesBrainImplementation(), {
    operation: "prepare_controlled_campaign",
    userId: input.userId,
    businessId: input.businessId,
    name: input.campaignName,
    objective: input.objective,
    creativeName: input.creativeName,
    creativeContent: input.creativeContent,
    idempotencyKey: `${input.idempotencyKey}:campaign`,
  }, "controlled-marketing-workflow-preparation");
  if (!stepCompleted) return finish();

  stepCompleted = await step("marketOpportunities", marketOpportunityBrainImplementation(), {
    operation: "discover_opportunities",
    userId: input.userId,
    businessId: input.businessId,
  }, "market-opportunity-discovery");
  if (!stepCompleted) return finish();

  stepCompleted = await step("growthStrategy", growthStrategyBrainImplementation(), {
    operation: "build_growth_strategy",
    userId: input.userId,
    businessId: input.businessId,
  }, "growth-strategy-chain");

  return finish();

  function finish(): CanonicalBusinessWorkflowOutput {
    return {
      workflowExecutionId: missionId,
      completed: invocations.length === 8 && failedBrains.length === 0 && partialBrains.length === 0,
      lifecycle: (outputs.lifecycle ?? null) as BusinessOperationsOutput | null,
      operationsWorkflow: (outputs.operationsWorkflow ?? null) as BusinessOperationsOutput | null,
      financialAnalysis: (outputs.financialAnalysis ?? null) as FinancialIntelligenceOutput | null,
      financialMission: (outputs.financialMission ?? null) as FinancialIntelligenceOutput | null,
      commerceSale: (outputs.commerceSale ?? null) as EcommerceOutput | null,
      marketingCampaign: (outputs.marketingCampaign ?? null) as MarketingSalesOutput | null,
      marketOpportunities: (outputs.marketOpportunities ?? null) as MarketOpportunityOutput | null,
      growthStrategy: (outputs.growthStrategy ?? null) as GrowthStrategyOutput | null,
      invocations,
      failedBrains,
      partialBrains,
      realMoney: false,
      externalPublishing: false,
      paidAdvertising: false,
      productionDeployment: false,
    };
  }
}
