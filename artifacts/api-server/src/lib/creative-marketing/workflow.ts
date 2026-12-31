import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  BrainAuthorityError,
  invokeBrain,
  type BrainImplementation,
} from "../cognitive-foundation/brain-invocation";
import type { BrainResultEnvelope } from "../cognitive-foundation/contracts";
import {
  marketingSalesBrainImplementation,
  type MarketingSalesOutput,
} from "../cognitive-foundation/business-brain-implementations";
import {
  creativeMediaBrainImplementation,
  type CreativeMediaOutput,
} from "../cognitive-foundation/creative-strategic-brain-implementations";
import { syntheticPerformanceSchema } from "./integration";

const positiveId = z.number().int().positive();
const objectiveSchema = z.string().trim().min(10).max(2_000);
const idempotencyKeySchema = z.string().trim().min(8).max(120);

const controlledCreativeMarketingObjectSchema = z.object({
  userId: positiveId,
  businessId: positiveId,
  objective: objectiveSchema,
  audience: z.string().trim().min(3).max(300),
  tone: z.string().trim().min(3).max(160).optional(),
  projectName: z.string().trim().min(3).max(120).optional(),
  campaignName: z.string().trim().min(3).max(160),
  requestedModel: z.string().trim().min(3).max(200).optional(),
  maxInferenceCostMicros: z.number().int().positive().max(500_000).default(500_000),
  syntheticPerformance: syntheticPerformanceSchema,
  idempotencyKey: idempotencyKeySchema,
}).strict();

export const controlledCreativeMarketingInputSchema = controlledCreativeMarketingObjectSchema;
export const controlledCreativeMarketingClientInputSchema = controlledCreativeMarketingObjectSchema.omit({ userId: true });

export type ControlledCreativeMarketingInput = z.output<typeof controlledCreativeMarketingInputSchema>;
export type ControlledCreativeMarketingClientInput = z.input<typeof controlledCreativeMarketingClientInputSchema>;

export function controlledCreativeMarketingMetadata() {
  return {
    contractVersion: "ascension.creative-marketing.v1",
    workflow: "Builder verified creative assets → Studio media gallery → landing-page draft → email/social draft surfaces → organic acquisition campaign → controlled internal measurement",
    connectedSystems: [
      "creative-media-brain",
      "marketing-sales-brain",
      "Builder",
      "Media Studio generated-file gallery",
      "landing pages",
      "email marketing drafts",
      "acquisition lifecycle",
      "unified canonical asset registry",
    ],
    inputRequirements: {
      authenticatedBusinessScope: true,
      syntheticPerformanceRequired: true,
      exactIntegerCentsForRevenueEvidence: true,
    },
    boundaries: {
      sandboxOnly: true,
      externalPublishing: false,
      paidMediaExecuted: false,
      productionDeployment: false,
      externalAnalyticsProviderMutation: false,
      rasterImageGenerationClaimed: false,
      generatedVideoOrAudioClaimed: false,
      revenueNotGuaranteed: true,
    },
  };
}

export interface ControlledCreativeMarketingSecurityContext {
  trustedUserId: string | number;
  trustedTenantId?: string | number;
}

export interface ControlledCreativeMarketingOutput {
  workflowExecutionId: string;
  completed: boolean;
  creative: CreativeMediaOutput;
  marketing: MarketingSalesOutput;
  invocations: BrainResultEnvelope[];
  centralizedGatewayUsed: true;
  builderFilesVerified: true;
  studioAssetConnected: true;
  landingPageConnected: true;
  audienceConfigured: true;
  conversionTrackingConfigured: true;
  performanceAnalysisPresent: true;
  sandboxOnly: true;
  externalPublishing: false;
  paidMediaExecuted: false;
  productionDeployment: false;
  rasterImageGenerationClaimed: false;
  generatedVideoOrAudioClaimed: false;
  revenueNotGuaranteed: true;
}

function invocationTask(params: {
  brainId: string;
  classification: string;
  objective: string;
  userId: number;
  businessId: number;
  missionId: string;
  maxCostMicros: number;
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
      maxCostMicros: params.maxCostMicros,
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
    maxCostMicros: number;
    trustedUserId: string | number;
    trustedTenantId?: string | number;
  },
): Promise<BrainResultEnvelope> {
  return invokeBrain(brain, input, {
    task: invocationTask({ ...params, brainId: brain.definition.name }),
    trustedUserId: params.trustedUserId,
    trustedTenantId: params.trustedTenantId,
  });
}

function requireCompleted(result: BrainResultEnvelope, label: string): Record<string, unknown> {
  if (result.status !== "completed") {
    throw new Error(`${label} did not complete: ${result.error?.message ?? "validation did not pass"}`);
  }
  return result.output as Record<string, unknown>;
}

export async function runControlledCreativeMarketingWorkflow(
  rawInput: unknown,
  securityContext: ControlledCreativeMarketingSecurityContext,
): Promise<ControlledCreativeMarketingOutput> {
  const input = controlledCreativeMarketingInputSchema.parse(rawInput);
  if (securityContext.trustedUserId == null || String(securityContext.trustedUserId) !== String(input.userId)) {
    throw new BrainAuthorityError("Controlled creative-marketing input user scope does not match the trusted execution context");
  }
  if (securityContext.trustedTenantId != null && String(securityContext.trustedTenantId) !== String(input.userId)) {
    throw new BrainAuthorityError("Controlled creative-marketing input tenant scope does not match the trusted execution context");
  }

  const workflowExecutionId = randomUUID();
  const projectName = input.projectName ?? `ASH Creative ${createHash("sha256").update(`${input.userId}:${input.idempotencyKey}`).digest("hex").slice(0, 12)}`;
  const invocationParams = {
    objective: input.objective,
    userId: input.userId,
    businessId: input.businessId,
    missionId: workflowExecutionId,
    trustedUserId: securityContext.trustedUserId,
    trustedTenantId: securityContext.trustedTenantId,
  };
  const invocations: BrainResultEnvelope[] = [];

  const creativeInvocation = await invokeWorkflowBrain(creativeMediaBrainImplementation(), {
    operation: "generate_business_brand_assets",
    userId: input.userId,
    businessId: input.businessId,
    objective: input.objective,
    audience: input.audience,
    tone: input.tone,
    projectName,
    requestedModel: input.requestedModel,
    maxInferenceCostMicros: input.maxInferenceCostMicros,
    idempotencyKey: `${input.idempotencyKey}:creative`,
  }, {
    ...invocationParams,
    classification: "creative_generation",
    maxCostMicros: input.maxInferenceCostMicros,
  });
  invocations.push(creativeInvocation);
  const creative = requireCompleted(creativeInvocation, "Creative media brain") as unknown as CreativeMediaOutput;

  const marketingInvocation = await invokeWorkflowBrain(marketingSalesBrainImplementation(), {
    operation: "prepare_controlled_campaign",
    userId: input.userId,
    businessId: input.businessId,
    name: input.campaignName,
    objective: input.objective,
    creativeName: `${creative.brandName} controlled launch creative`.slice(0, 160),
    creativeContent: `${creative.brandName}: ${creative.tagline}`,
    builderCreativeIntegration: {
      builderProjectId: creative.projectId,
      builderSessionId: creative.builderSessionId,
    },
    syntheticPerformance: input.syntheticPerformance,
    idempotencyKey: `${input.idempotencyKey}:campaign`,
  }, {
    ...invocationParams,
    classification: "controlled-marketing-workflow-preparation",
    maxCostMicros: 0,
  });
  invocations.push(marketingInvocation);
  const marketing = requireCompleted(marketingInvocation, "Marketing and sales brain") as unknown as MarketingSalesOutput;

  if (
    !creative.centralizedGatewayUsed
    || creative.assetFiles.length < 5
    || marketing.builderIntegrated !== true
    || marketing.studioFileId == null
    || marketing.landingPageId == null
    || marketing.audienceConfigured !== true
    || marketing.conversionTrackingConfigured !== true
    || marketing.performanceAnalysis == null
    || marketing.externalPublishing !== false
    || marketing.paidMediaExecuted !== false
  ) {
    throw new Error("Controlled creative-marketing verification did not produce the required integrated execution evidence");
  }

  return {
    workflowExecutionId,
    completed: true,
    creative,
    marketing,
    invocations,
    centralizedGatewayUsed: true,
    builderFilesVerified: true,
    studioAssetConnected: true,
    landingPageConnected: true,
    audienceConfigured: true,
    conversionTrackingConfigured: true,
    performanceAnalysisPresent: true,
    sandboxOnly: true,
    externalPublishing: false,
    paidMediaExecuted: false,
    productionDeployment: false,
    rasterImageGenerationClaimed: false,
    generatedVideoOrAudioClaimed: false,
    revenueNotGuaranteed: true,
  };
}
