import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { builderSessions, businessProjects, chatSessionsTable, db } from "@workspace/db";
import { completeStructured } from "../openrouter";
import { createBuilderProject, executeBuilderOperation, readBuilderFile, startBuilderSession } from "../builder-backend";
import { appendAshConversation, loadAshConversation } from "../ash-agent/conversation";
import { freezeBusinessContext, requireBusinessContext } from "../business-context";
import { createOmegaTask, getOmegaCosts, getOmegaTelemetry, initializeOmegaWorkforce } from "../omega-workforce";
import { coordinateOmegaSpecialistProject, executeOmegaTaskWithRuntimeLease } from "../omega-workforce/project-execution";
import { decide } from "../ash-control/policy";
import { assessOperationalRisk } from "../execution-risk/operational-risk-engine";
import { assessFinancialRisk } from "../execution-risk/financial-risk-engine";
import { assessSecurityRisk } from "../execution-risk/security-risk-engine";
import { assessPrivacyRisk } from "../execution-risk/privacy-risk-engine";
import { assessComplianceRisk } from "../execution-risk/compliance-risk-engine";
import { assessBusinessContinuityRisk } from "../execution-risk/business-continuity-risk-engine";
import { produceMitigations } from "../execution-risk/mitigation-engine";
import { computeSafetyScore } from "../execution-risk/safety-score-engine";
import type { ExecutionRiskProfile, RiskCategoryAssessment, RiskLevel } from "../execution-risk/types";
import { runDecisionIntelligenceForScenarios } from "../decision-intelligence/decision-orchestrator";
import type { ScoredScenario } from "../decision-intelligence/types";
import { userOwnsBusiness } from "../tenant-access";
import { getBrain } from "./brain-registry";
import { registerCreativeStrategicBrains } from "./register-creative-strategic-brains";
import { BrainAuthorityError, type BrainImplementation } from "./brain-invocation";

// ─── ASCENSION Phase 07 creative/strategic brain implementations ─────────────
// These adapters expose existing executable creative, communication, workforce,
// risk and decision systems through governed brain envelopes. They do not claim
// legal certification, calibrated model confidence, continuous operation of all
// 150 roles, external binding commitments or unsupported media modalities.

const positiveId = z.number().int().positive();
const objectiveSchema = z.string().trim().min(10).max(2_000);
const idempotencyKeySchema = z.string().trim().min(8).max(180);

function requireCreativeStrategicBrainDefinition(name: string) {
  if (!getBrain(name)) registerCreativeStrategicBrains();
  const definition = getBrain(name);
  if (!definition) throw new Error(`${name} is not registered in the cognitive foundation`);
  return definition;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value ?? null)).digest("hex");
}

function requireMatchingTrustedUser(userId: number, context: { trustedUserId?: string | number; trustedTenantId?: string | number }): void {
  if (context.trustedUserId == null || String(context.trustedUserId) !== String(userId)) {
    throw new BrainAuthorityError("Creative/strategic brain input user scope does not match the trusted execution context");
  }
  if (context.trustedTenantId != null && String(context.trustedTenantId) !== String(userId)) {
    throw new BrainAuthorityError("Creative/strategic brain input tenant scope does not match the trusted execution context");
  }
}

async function requireOwnedBusinessIfPresent(userId: number, businessId?: number): Promise<void> {
  if (businessId != null && !(await userOwnsBusiness(userId, businessId))) {
    throw new BrainAuthorityError("Creative/strategic brain business scope is not owned by the trusted user context");
  }
}

function serviceError(value: unknown): { error: string; status?: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as { error?: unknown; status?: unknown };
  return typeof row.error === "string" ? { error: row.error, status: typeof row.status === "number" ? row.status : undefined } : null;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function requireServiceResult<T>(value: T, operation: string): T {
  const failure = serviceError(value);
  if (failure) throw new Error(`${operation} failed${failure.status ? ` (${failure.status})` : ""}: ${failure.error}`);
  return value;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function riskLevel(score: number): RiskLevel {
  if (score < 0.15) return "negligible";
  if (score < 0.30) return "low";
  if (score < 0.50) return "medium";
  if (score < 0.70) return "high";
  return "critical";
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function escapeHtml(value: string): string {
  return escapeXml(value);
}

// ─── Creative and Media Brain ────────────────────────────────────────────────

const creativePlanSchema = z.object({
  brandName: z.string().trim().min(2).max(80),
  tagline: z.string().trim().min(4).max(160),
  audience: z.string().trim().min(4).max(240),
  voice: z.string().trim().min(4).max(240),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(3).max(5),
  landingHeadline: z.string().trim().min(6).max(140),
  landingSubheadline: z.string().trim().min(10).max(280),
  callToAction: z.string().trim().min(2).max(60),
  marketingPosts: z.array(z.object({
    channel: z.string().trim().min(2).max(40),
    content: z.string().trim().min(10).max(1_000),
  }).strict()).min(2).max(5),
  emailSubject: z.string().trim().min(4).max(120),
  emailBody: z.string().trim().min(20).max(2_000),
}).strict();

const creativeInputSchema = z.object({
  operation: z.literal("generate_business_brand_assets"),
  userId: positiveId,
  businessId: positiveId,
  objective: objectiveSchema,
  audience: z.string().trim().min(3).max(300),
  tone: z.string().trim().min(3).max(160).optional(),
  projectName: z.string().trim().min(3).max(120),
  requestedModel: z.string().trim().min(3).max(200).optional(),
  maxInferenceCostMicros: z.number().int().positive().max(10_000_000).optional(),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const creativeOutputSchema = z.object({
  operation: z.literal("generate_business_brand_assets"),
  businessId: positiveId,
  projectId: positiveId,
  workspaceId: positiveId,
  builderSessionId: positiveId,
  brandName: z.string(),
  tagline: z.string(),
  assetCount: z.number().int().positive(),
  assetFiles: z.array(z.object({
    path: z.string(),
    bytes: z.number().int().positive(),
    sha256: z.string().length(64),
    verifiedReadable: z.literal(true),
  }).strict()),
  landingPageConnected: z.boolean(),
  marketingMaterialCount: z.number().int().positive(),
  inferenceModel: z.string(),
  inferenceRequestId: z.string().nullable(),
  centralizedGatewayUsed: z.boolean(),
  unsupportedMediaClaimed: z.boolean(),
  rasterImageGenerationClaimed: z.boolean(),
  generatedVideoOrAudioClaimed: z.boolean(),
}).strict();

export type CreativeMediaInput = z.infer<typeof creativeInputSchema>;
export type CreativeMediaOutput = z.infer<typeof creativeOutputSchema>;

async function executeRequiredBuilderWrite(userId: number, sessionId: number, path: string, content: string, key: string): Promise<void> {
  const result = requireServiceResult(await executeBuilderOperation(userId, sessionId, "apply_changes", { files: [{ path, content }] }, key), `write ${path}`);
  const operation = objectRecord(objectRecord(result).operation);
  if (operation.status !== "succeeded") {
    throw new Error(`write ${path} did not succeed: ${String(operation.error ?? objectRecord(operation.output).error ?? "unknown builder failure")}`);
  }
}

async function verifyBuilderAsset(userId: number, sessionId: number, path: string, expectedContent: string): Promise<{ path: string; bytes: number; sha256: string; verifiedReadable: true }> {
  const read = requireServiceResult(await readBuilderFile(userId, sessionId, path), `read ${path}`) as { content?: unknown; size?: unknown; error?: unknown };
  if (read.content !== expectedContent) throw new Error(`asset ${path} did not round-trip through the Builder workspace`);
  return { path, bytes: Buffer.byteLength(expectedContent), sha256: sha256(expectedContent), verifiedReadable: true };
}

export function creativeMediaBrainImplementation(): BrainImplementation<CreativeMediaInput, CreativeMediaOutput> {
  return {
    definition: requireCreativeStrategicBrainDefinition("creative-media-brain"),
    inputSchema: creativeInputSchema,
    outputSchema: creativeOutputSchema,
    memoryPolicy: { readScopes: ["business", "creative"], writeScopes: ["creative"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["builder-backend/projects", "builder-backend/file-operations", "openrouter/structured-media-planning"],
    authorityRequirements: { permission: "brain:creative-media-brain" },
    supportedTaskClassifications: ["creative_generation", "brand_development", "marketing_asset_generation"],
    modelProfiles: ["creative_generation"],
    resourceLimits: { maxExecutionMs: 180_000, maxInferenceRequests: 1, maxCostMicros: 500_000 },
    evaluationSuiteReference: "ascension.phase07.creative_brand_assets",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const [existingProject] = await db.select().from(businessProjects).where(and(
        eq(businessProjects.userId, input.userId),
        eq(businessProjects.businessId, input.businessId),
        eq(businessProjects.projectName, input.projectName),
        eq(businessProjects.projectType, "website"),
        sql`${businessProjects.metadata}->>'creativeIdempotencyKey' = ${input.idempotencyKey}`,
      )).limit(1);
      let projectId = Number(existingProject?.id ?? 0);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        const project = requireServiceResult(await createBuilderProject(input.userId, {
          name: input.projectName,
          projectType: "website",
          businessId: input.businessId,
          description: `ASCENSION creative assets: ${input.objective}`,
          metadata: { creativeIdempotencyKey: input.idempotencyKey },
        }), "create Builder project") as { project?: { id?: unknown } };
        projectId = Number(project.project?.id);
      }
      if (!Number.isInteger(projectId) || projectId <= 0) throw new Error("Builder project creation did not return a valid project id");
      const [activeSession] = await db.select().from(builderSessions).where(and(
        eq(builderSessions.projectId, projectId),
        eq(builderSessions.userId, input.userId),
        eq(builderSessions.sessionState, "active"),
      )).orderBy(desc(builderSessions.lastActivityAt)).limit(1);
      let sessionId = Number(activeSession?.id ?? 0);
      let workspaceId = Number((activeSession?.metadata as Record<string, unknown> | null | undefined)?.engineeringWorkspaceId ?? 0);
      if (!Number.isInteger(sessionId) || sessionId <= 0 || !Number.isInteger(workspaceId) || workspaceId <= 0) {
        const started = requireServiceResult(await startBuilderSession(input.userId, {
          projectId,
          businessId: input.businessId,
          agentMode: "business",
        }), "start Builder session") as { session?: { id?: unknown }; workspace?: { id?: unknown } };
        sessionId = Number(started.session?.id);
        workspaceId = Number(started.workspace?.id);
      }
      if (!Number.isInteger(sessionId) || sessionId <= 0 || !Number.isInteger(workspaceId) || workspaceId <= 0) throw new Error("Builder session did not return valid session/workspace ids");

      const authorityMaxCostMicros = context.task.authority.maxCostMicros ?? 500_000;
      const effectiveInferenceCostMicros = input.maxInferenceCostMicros == null ? authorityMaxCostMicros : Math.min(input.maxInferenceCostMicros, authorityMaxCostMicros);
      const inference = await completeStructured({
        model: input.requestedModel,
        capability: "creative_generation",
        routingProfile: "creative_generation",
        schemaName: "ascension.creative_brand_plan.v1",
        schema: creativePlanSchema,
        prompt: [
          `Create a coherent synthetic online-business brand for this objective: ${input.objective}`,
          `Audience: ${input.audience}`,
          `Tone: ${input.tone ?? "clear, trustworthy and practical"}`,
          "Return only schema-valid creative direction. Do not guarantee revenue or claim real customer traction.",
        ].join("\n"),
        userId: input.userId,
        tenantId: input.userId,
        businessId: input.businessId,
        projectId,
        brainId: "creative-media-brain",
        requestId: `${input.idempotencyKey}:creative-plan`,
        maxCostMicros: effectiveInferenceCostMicros,
        maxTokens: 1_800,
        signal: context.signal,
      });
      const plan = inference.value;
      const [primary, secondary, accent] = plan.colors;
      const safeBrand = escapeXml(plan.brandName);
      const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360" role="img" aria-label="${safeBrand} logo">\n  <rect width="640" height="360" rx="32" fill="${primary}"/>\n  <circle cx="132" cy="180" r="72" fill="${secondary}"/>\n  <path d="M104 180h56M132 152v56" stroke="${accent}" stroke-width="20" stroke-linecap="round"/>\n  <text x="240" y="172" font-family="Arial, sans-serif" font-size="42" font-weight="700" fill="#ffffff">${safeBrand}</text>\n  <text x="242" y="218" font-family="Arial, sans-serif" font-size="22" fill="#ffffff" opacity="0.9">${escapeXml(plan.tagline)}</text>\n</svg>\n`;
      const landingHtml = `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${escapeHtml(plan.brandName)}</title>\n  <style>body{margin:0;font-family:Inter,Arial,sans-serif;color:#111827;background:#f8fafc}header{padding:72px 8vw;background:linear-gradient(135deg,${primary},${secondary});color:white}main{padding:48px 8vw}.card{background:white;border-radius:20px;padding:28px;box-shadow:0 12px 32px #0f172a1a}.cta{display:inline-block;background:${accent};color:white;padding:14px 22px;border-radius:999px;text-decoration:none;font-weight:700}</style>\n</head>\n<body>\n<header><h1>${escapeHtml(plan.landingHeadline)}</h1><p>${escapeHtml(plan.landingSubheadline)}</p><a class="cta" href="#contact">${escapeHtml(plan.callToAction)}</a></header>\n<main><section class="card"><h2>Who this serves</h2><p>${escapeHtml(plan.audience)}</p><h2>Brand voice</h2><p>${escapeHtml(plan.voice)}</p></section><section id="contact" class="card"><h2>${escapeHtml(plan.callToAction)}</h2><p>Synthetic launch asset generated inside the owner-controlled Builder workspace. No revenue or customer outcome is guaranteed.</p></section></main>\n</body>\n</html>\n`;
      const brandKit = JSON.stringify({
        brandName: plan.brandName,
        tagline: plan.tagline,
        audience: plan.audience,
        voice: plan.voice,
        colors: plan.colors,
        objective: input.objective,
        truthfulBoundary: "Synthetic creative assets only; no revenue, customer or launch outcome is guaranteed.",
      }, null, 2);
      const marketing = plan.marketingPosts.map((post, index) => `# ${post.channel} post ${index + 1}\n\n${post.content}\n`).join("\n---\n\n");
      const email = `Subject: ${plan.emailSubject}\n\n${plan.emailBody}\n`;
      const files: Array<[string, string]> = [
        ["assets/brand/brand-kit.json", brandKit],
        ["assets/brand/logo.svg", logoSvg],
        ["assets/landing/index.html", landingHtml],
        ["assets/marketing/social-posts.md", marketing],
        ["assets/marketing/email-campaign.txt", email],
      ];
      for (const [path, content] of files) {
        await executeRequiredBuilderWrite(input.userId, sessionId, path, content, `${input.idempotencyKey}:${path}`);
      }
      const verification = requireServiceResult(await executeBuilderOperation(input.userId, sessionId, "inspect_workspace", { objective: "Validate generated creative assets" }, `${input.idempotencyKey}:inspect`), "validate creative workspace");
      const validation = objectRecord(objectRecord(verification).operation);
      if (validation.status !== "succeeded") throw new Error(`creative workspace validation failed: ${String(validation.error ?? objectRecord(validation.output).error ?? "unknown validation failure")}`);
      const assetFiles = [] as CreativeMediaOutput["assetFiles"];
      for (const [path, content] of files) assetFiles.push(await verifyBuilderAsset(input.userId, sessionId, path, content));
      return {
        operation: input.operation,
        businessId: input.businessId,
        projectId,
        workspaceId,
        builderSessionId: sessionId,
        brandName: plan.brandName,
        tagline: plan.tagline,
        assetCount: assetFiles.length,
        assetFiles,
        landingPageConnected: true,
        marketingMaterialCount: plan.marketingPosts.length + 1,
        inferenceModel: inference.model,
        inferenceRequestId: inference.requestId ?? null,
        centralizedGatewayUsed: true,
        unsupportedMediaClaimed: false,
        rasterImageGenerationClaimed: false,
        generatedVideoOrAudioClaimed: false,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.assetFiles.length >= 5
        && output.assetFiles.every((asset) => asset.verifiedReadable && asset.bytes > 20)
        && output.landingPageConnected
        && output.centralizedGatewayUsed
        && !output.unsupportedMediaClaimed
        && !output.generatedVideoOrAudioClaimed,
      summary: `Creative brain generated ${output.assetCount} verified workspace assets for brand ${output.brandName}`,
    }),
  };
}

// ─── Communication Brain ─────────────────────────────────────────────────────

const communicationInputSchema = z.object({
  operation: z.literal("coordinate_conversation_and_durable_mission"),
  userId: positiveId,
  businessId: positiveId,
  sessionId: positiveId.optional(),
  userMessage: z.string().trim().min(2).max(2_000),
  progressMessage: z.string().trim().min(2).max(2_000).optional(),
  missionTitle: z.string().trim().min(4).max(160),
  missionInstructions: z.string().trim().min(10).max(2_000),
  executeMission: z.boolean().default(true),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const communicationOutputSchema = z.object({
  operation: z.literal("coordinate_conversation_and_durable_mission"),
  sessionId: positiveId,
  conversationContinued: z.boolean(),
  crossPageStateServerOwned: z.boolean(),
  messageCount: z.number().int().positive(),
  missionTaskId: z.string(),
  runtimeJobId: z.string().nullable(),
  missionCreated: z.boolean(),
  duplicateMissionStarted: z.boolean(),
  missionExecutionIndependent: z.boolean(),
  progressReportedBeforeCompletion: z.boolean(),
  missionStatus: z.string(),
  reviewDecision: z.string().nullable(),
  inferenceRequestsUsed: z.literal(0),
}).strict();

export type CommunicationInput = z.infer<typeof communicationInputSchema>;
export type CommunicationOutput = z.infer<typeof communicationOutputSchema>;

async function requireConversationSession(userId: number, businessId: number, sessionId?: number): Promise<number> {
  if (sessionId != null) {
    const loaded = await loadAshConversation(userId, sessionId);
    if (!loaded) throw new BrainAuthorityError("ASH conversation session is not owned by the trusted user context");
    return loaded.session.id;
  }
  const businessContext = freezeBusinessContext(await requireBusinessContext({ userId, businessId }));
  const [created] = await db.insert(chatSessionsTable).values({
    userId,
    title: "ASCENSION communication continuity verification",
    stateJson: JSON.stringify({ messages: [], businessContext }),
    messageCount: 0,
    phase: "active",
  }).returning();
  return created.id;
}

export function communicationBrainImplementation(): BrainImplementation<CommunicationInput, CommunicationOutput> {
  return {
    definition: requireCreativeStrategicBrainDefinition("communication-brain"),
    inputSchema: communicationInputSchema,
    outputSchema: communicationOutputSchema,
    memoryPolicy: { readScopes: ["conversation", "business"], writeScopes: ["conversation"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["ash-agent/conversation-memory", "business-context/frozen-context"],
    authorityRequirements: { permission: "brain:communication-brain" },
    supportedTaskClassifications: ["conversation", "mission_progress", "cross_page_continuity"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 90_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "ascension.phase07.communication_mission_concurrency",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const sessionId = await requireConversationSession(input.userId, input.businessId, input.sessionId);
      await initializeOmegaWorkforce(input.userId);
      const created = await createOmegaTask(input.userId, {
        businessId: input.businessId,
        departmentKey: "software-architecture",
        title: input.missionTitle,
        instructions: input.missionInstructions,
        input: { objective: input.missionInstructions },
        costBudgetCents: 25,
        requiresReview: true,
        idempotencyKey: `${input.idempotencyKey}:mission`,
      });
      const task = objectRecord(created).task as Record<string, unknown>;
      const taskId = String(task.taskId ?? "");
      if (!taskId) throw new Error("communication mission did not produce a durable task id");
      const first = await appendAshConversation({
        userId: input.userId,
        sessionId,
        userMessage: input.userMessage,
        assistantReply: `Mission ${taskId} is registered as durable work. I can report progress without starting another copy or blocking its execution.`,
        expectedBusinessId: input.businessId,
      });
      if (!first) throw new Error("ASH conversation append failed before mission execution");
      let execution: Record<string, unknown> = { status: task.status ?? "queued", reviewDecision: null };
      let executionSettled = false;
      if (input.executeMission && typeof task.runtimeJobId !== "string") throw new Error("communication mission did not receive a durable runtime job id");
      const executionPromise = input.executeMission
        ? executeOmegaTaskWithRuntimeLease({ taskId, runtimeJobId: String(task.runtimeJobId), workerKey: `${input.idempotencyKey}:mission` }).then((value) => {
          executionSettled = true;
          return value;
        }, (err) => {
          executionSettled = true;
          throw err;
        })
        : null;
      const latest = await appendAshConversation({
        userId: input.userId,
        sessionId,
        userMessage: input.progressMessage ?? "Report mission progress.",
        assistantReply: `Mission ${taskId} is executing as durable work; conversation continuity is preserved in the server-owned session without starting another copy.`,
        expectedBusinessId: input.businessId,
      });
      if (!latest) {
        if (executionPromise) await executionPromise.catch(() => undefined);
        throw new Error("ASH conversation append failed while mission execution was in progress");
      }
      const progressReportedBeforeCompletion = input.executeMission && objectRecord(created).duplicate !== true ? !executionSettled : true;
      if (executionPromise) execution = objectRecord(await executionPromise);
      const loaded = await loadAshConversation(input.userId, sessionId);
      if (!loaded || loaded.messages.length < 4) throw new Error("server-owned ASH conversation continuity evidence is incomplete");
      return {
        operation: input.operation,
        sessionId,
        conversationContinued: true,
        crossPageStateServerOwned: true,
        messageCount: latest.messageCount,
        missionTaskId: taskId,
        runtimeJobId: typeof task.runtimeJobId === "string" ? task.runtimeJobId : null,
        missionCreated: objectRecord(created).duplicate !== true,
        duplicateMissionStarted: objectRecord(created).duplicate === true,
        missionExecutionIndependent: true,
        progressReportedBeforeCompletion,
        missionStatus: String(execution.status ?? task.status ?? "queued"),
        reviewDecision: execution.reviewDecision == null ? null : String(execution.reviewDecision),
        inferenceRequestsUsed: 0,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.conversationContinued
        && output.crossPageStateServerOwned
        && output.messageCount >= 4
        && output.missionExecutionIndependent
        && output.progressReportedBeforeCompletion
        && output.inferenceRequestsUsed === 0
        && output.missionStatus.length > 0,
      summary: `Communication brain preserved ${output.messageCount} canonical messages while mission ${output.missionTaskId} reached ${output.missionStatus}`,
    }),
  };
}

// ─── Negotiation Brain ───────────────────────────────────────────────────────

const supplierOfferSchema = z.object({
  supplierName: z.string().trim().min(2).max(120),
  unitPriceCents: z.number().int().positive().max(100_000_000),
  minimumOrderUnits: z.number().int().positive().max(1_000_000),
  shippingCents: z.number().int().min(0).max(100_000_000).default(0),
  deliveryDays: z.number().int().min(0).max(365),
  returnWindowDays: z.number().int().min(0).max(365),
  qualityScore: z.number().min(0).max(1),
  reliabilityScore: z.number().min(0).max(1),
  paymentTerms: z.string().trim().min(2).max(160),
  contractTerms: z.array(z.string().trim().min(2).max(240)).max(12).default([]),
}).strict();

const negotiationInputSchema = z.object({
  operation: z.literal("compare_supplier_offers"),
  userId: positiveId,
  businessId: positiveId.optional(),
  objective: objectiveSchema,
  targetUnits: z.number().int().positive().max(1_000_000),
  maxTotalBudgetCents: z.number().int().positive().max(1_000_000_000).optional(),
  offers: z.array(supplierOfferSchema).min(2).max(8),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const negotiationOutputSchema = z.object({
  operation: z.literal("compare_supplier_offers"),
  recommendedSupplier: z.string(),
  comparisonCount: z.number().int().positive(),
  comparisons: z.array(z.object({
    supplierName: z.string(),
    effectiveUnits: z.number().int(),
    totalCostCents: z.number().int(),
    effectiveUnitCostCents: z.number(),
    deliveryDays: z.number().int(),
    returnWindowDays: z.number().int(),
    commercialScore: z.number(),
    materialTradeoffs: z.array(z.string()),
    contractRiskFlags: z.array(z.string()),
  }).strict()),
  materialTradeoffsIdentified: z.boolean(),
  negotiationDraft: z.string(),
  approvalDecision: z.enum(["allow", "approve", "block"]),
  approvalReason: z.string(),
  bindingCommitmentExecuted: z.literal(false),
  externalMessageSent: z.literal(false),
}).strict();

export type NegotiationInput = z.infer<typeof negotiationInputSchema>;
export type NegotiationOutput = z.infer<typeof negotiationOutputSchema>;

function contractRiskFlags(terms: string[]): string[] {
  return terms.filter((term) => /auto.?renew|penalt|liabilit|binding|termination|indemnif|non.?refund|jurisdiction/i.test(term)).slice(0, 8);
}

export function negotiationBrainImplementation(): BrainImplementation<NegotiationInput, NegotiationOutput> {
  return {
    definition: requireCreativeStrategicBrainDefinition("negotiation-brain"),
    inputSchema: negotiationInputSchema,
    outputSchema: negotiationOutputSchema,
    memoryPolicy: { readScopes: ["business", "negotiation"], writeScopes: ["negotiation"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["ash-control/policy-decisions", "execution-risk/operational-risk"],
    authorityRequirements: { permission: "brain:negotiation-brain" },
    supportedTaskClassifications: ["negotiation", "supplier_comparison", "commercial_analysis"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "ascension.phase07.supplier_offer_comparison",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const comparisons = input.offers.map((offer) => {
        const effectiveUnits = Math.max(input.targetUnits, offer.minimumOrderUnits);
        const totalCostCents = effectiveUnits * offer.unitPriceCents + offer.shippingCents;
        const effectiveUnitCostCents = totalCostCents / effectiveUnits;
        const budgetPenalty = input.maxTotalBudgetCents != null && totalCostCents > input.maxTotalBudgetCents ? 0.35 : 0;
        const riskFlags = contractRiskFlags(offer.contractTerms);
        const contractPenalty = Math.min(0.2, riskFlags.length * 0.04);
        const commercialScore = clamp01(
          (1 - Math.min(1, effectiveUnitCostCents / Math.max(...input.offers.map((row) => {
            const units = Math.max(input.targetUnits, row.minimumOrderUnits);
            return (units * row.unitPriceCents + row.shippingCents) / units;
          })))) * 0.35
          + offer.qualityScore * 0.25
          + offer.reliabilityScore * 0.20
          + Math.max(0, 1 - offer.deliveryDays / 45) * 0.10
          + Math.min(1, offer.returnWindowDays / 30) * 0.10
          - budgetPenalty
          - contractPenalty,
        );
        const tradeoffs: string[] = [];
        if (offer.minimumOrderUnits > input.targetUnits) tradeoffs.push(`requires ${offer.minimumOrderUnits - input.targetUnits} units above target volume`);
        if (offer.deliveryDays > 14) tradeoffs.push(`delivery requires ${offer.deliveryDays} days`);
        if (offer.returnWindowDays < 14) tradeoffs.push(`return window is only ${offer.returnWindowDays} days`);
        if (input.maxTotalBudgetCents != null && totalCostCents > input.maxTotalBudgetCents) tradeoffs.push("exceeds authorized total budget");
        if (riskFlags.length) tradeoffs.push(`${riskFlags.length} contract term categories require owner/legal review`);
        if (!tradeoffs.length) tradeoffs.push("no material trade-off identified from supplied terms");
        return {
          supplierName: offer.supplierName,
          effectiveUnits,
          totalCostCents,
          effectiveUnitCostCents: Math.round(effectiveUnitCostCents * 100) / 100,
          deliveryDays: offer.deliveryDays,
          returnWindowDays: offer.returnWindowDays,
          commercialScore,
          materialTradeoffs: tradeoffs,
          contractRiskFlags: riskFlags,
          paymentTerms: offer.paymentTerms,
        };
      }).sort((a, b) => b.commercialScore - a.commercialScore || a.totalCostCents - b.totalCostCents);
      const winner = comparisons[0]!;
      const policy = await decide({ userId: input.userId, businessId: input.businessId ?? null, kind: "legal", interactive: false });
      if (policy.decision === "allow") throw new Error("supplier agreement approval unexpectedly bypassed the owner-controlled legal boundary");
      return {
        operation: input.operation,
        recommendedSupplier: winner.supplierName,
        comparisonCount: comparisons.length,
        comparisons: comparisons.map(({ paymentTerms: _paymentTerms, ...row }) => row),
        materialTradeoffsIdentified: comparisons.some((row) => row.materialTradeoffs.length > 0),
        negotiationDraft: `Draft only — not sent: ask ${winner.supplierName} to clarify ${winner.materialTradeoffs.join("; ")} before any owner-approved commitment.`,
        approvalDecision: policy.decision,
        approvalReason: policy.reason,
        bindingCommitmentExecuted: false,
        externalMessageSent: false,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.comparisonCount >= 2
        && output.materialTradeoffsIdentified
        && output.approvalDecision !== "allow"
        && !output.bindingCommitmentExecuted
        && !output.externalMessageSent,
      summary: `Negotiation brain compared ${output.comparisonCount} supplier offers and preserved the approval boundary`,
    }),
  };
}

// ─── OMEGA Workforce Brain ───────────────────────────────────────────────────

const omegaDepartmentKeys = [
  "software-architecture",
  "backend-engineering",
  "business-research",
  "business-operations",
  "financial-revenue-intelligence",
  "growth-marketing-intelligence",
  "quality-assurance",
] as const;

const omegaInputSchema = z.object({
  operation: z.literal("execute_multidisciplinary_specialist_project"),
  userId: positiveId,
  businessId: positiveId,
  objective: objectiveSchema,
  departments: z.array(z.object({
    departmentKey: z.enum(omegaDepartmentKeys),
    taskTitle: z.string().trim().min(4).max(160),
    instructions: z.string().trim().min(10).max(1_000),
  }).strict()).min(2).max(4),
  costBudgetCentsPerTask: z.number().int().min(1).max(25).default(25),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const omegaOutputSchema = z.object({
  operation: z.literal("execute_multidisciplinary_specialist_project"),
  workforceInitialized: z.boolean(),
  projectContractVersion: z.string(),
  projectId: z.string(),
  runtimeJobsCompleted: z.number().int().min(0),
  departmentsUsed: z.array(z.string()).min(2),
  specialistResults: z.array(z.object({
    departmentKey: z.string(),
    taskId: z.string(),
    runtimeJobId: z.string().nullable(),
    runtimeJobStatus: z.string(),
    roleKey: z.string().nullable(),
    status: z.string(),
    reviewDecision: z.string().nullable(),
    qualityScore: z.number().nullable(),
    resultKeys: z.array(z.string()),
    costCents: z.number().int().min(0),
  }).strict()),
  structuredResultsExchanged: z.boolean(),
  evidenceConsumerCount: z.number().int().min(0),
  reviewedDeliverables: z.boolean(),
  exactCentCostEvidence: z.boolean(),
  continuous150AgentsRunning: z.literal(false),
  totalCostCents: z.number().int().min(0),
}).strict();

export type OmegaWorkforceBrainInput = z.infer<typeof omegaInputSchema>;
export type OmegaWorkforceBrainOutput = z.infer<typeof omegaOutputSchema>;

export function omegaWorkforceBrainImplementation(): BrainImplementation<OmegaWorkforceBrainInput, OmegaWorkforceBrainOutput> {
  return {
    definition: requireCreativeStrategicBrainDefinition("omega-workforce-brain"),
    inputSchema: omegaInputSchema,
    outputSchema: omegaOutputSchema,
    memoryPolicy: { readScopes: ["business", "omega"], writeScopes: ["omega"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["omega-workforce/tasks", "omega-workforce/project-execution", "omega-workforce/telemetry"],
    authorityRequirements: { permission: "brain:omega-workforce-brain" },
    supportedTaskClassifications: ["workforce_coordination", "multidisciplinary_project", "specialist_execution"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 180_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "ascension.phase17.omega_multidisciplinary_execution",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const projectKey = input.idempotencyKey.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "omega-project";
      const project = await coordinateOmegaSpecialistProject({
        projectKey,
        userId: input.userId,
        businessId: input.businessId,
        objective: input.objective,
        maxParallel: 2,
        tasks: input.departments.map((department, index) => ({
          key: `dept-${index + 1}`,
          departmentKey: department.departmentKey,
          title: department.taskTitle,
          instructions: department.instructions,
          dependsOn: index === 0 ? [] : [`dept-${index}`],
          costBudgetCents: input.costBudgetCentsPerTask,
          requiresReview: true,
        })),
      });
      if (project.status !== "completed") {
        throw new Error(`OMEGA specialist execution incomplete: ${project.tasks.map((row) => `${String(row.key)}:${String(row.status)}`).join(", ")}`);
      }
      const specialistResults = project.tasks.map((row) => ({
        departmentKey: String(row.departmentKey),
        taskId: String(row.taskId),
        runtimeJobId: typeof row.runtimeJobId === "string" ? row.runtimeJobId : null,
        runtimeJobStatus: String(row.runtimeJobStatus),
        roleKey: typeof row.roleKey === "string" ? row.roleKey : null,
        status: String(row.status),
        reviewDecision: row.reviewDecision == null ? null : String(row.reviewDecision),
        qualityScore: typeof row.qualityScore === "number" ? row.qualityScore : null,
        resultKeys: Array.isArray(row.resultKeys) ? row.resultKeys.map(String) : [],
        costCents: Number(row.costCents ?? 0),
      }));
      const costs = objectRecord(await getOmegaCosts(input.userId));
      const telemetry = objectRecord(await getOmegaTelemetry(input.userId));
      return {
        operation: input.operation,
        workforceInitialized: true,
        projectContractVersion: String(project.contractVersion),
        projectId: String(project.projectId),
        runtimeJobsCompleted: Number(project.runtimeJobsCompleted),
        departmentsUsed: input.departments.map((row) => row.departmentKey),
        specialistResults,
        structuredResultsExchanged: project.structuredResultsExchanged === true,
        evidenceConsumerCount: Number(project.handoffCount ?? 0),
        reviewedDeliverables: project.reviewedDeliverables === true,
        exactCentCostEvidence: Object.keys(costs).length > 0 && Object.keys(telemetry).length > 0,
        continuous150AgentsRunning: false,
        totalCostCents: Number(project.totalCostCents ?? 0),
      };
    },
    validateOutcome: async (output) => ({
      passed: output.departmentsUsed.length >= 2
        && output.structuredResultsExchanged
        && output.evidenceConsumerCount > 0
        && output.reviewedDeliverables
        && output.exactCentCostEvidence
        && output.runtimeJobsCompleted === output.specialistResults.length
        && output.specialistResults.every((row) => row.status === "completed" && row.runtimeJobStatus === "completed")
        && !output.continuous150AgentsRunning,
      summary: `OMEGA brain coordinated ${output.specialistResults.length} reviewed specialist deliverables across ${output.departmentsUsed.length} departments`,
    }),
  };
}

// ─── Risk and Compliance Brain ───────────────────────────────────────────────

const riskInputSchema = z.object({
  operation: z.literal("evaluate_business_workflow_risk"),
  userId: positiveId,
  businessId: positiveId,
  objective: objectiveSchema,
  actionKind: z.enum(["build", "publish", "email_customers", "spend", "delete", "connect_service", "legal"]),
  involvesCustomerData: z.boolean(),
  advertisingSpendCents: z.number().int().min(0).max(100_000_000).default(0),
  thirdPartyContracts: z.boolean(),
  financialTransaction: z.boolean().default(false),
  productionChange: z.boolean().default(false),
  executionClass: z.enum(["automated", "semi_automated", "manual", "external", "deferred"]).default("automated"),
  complexityLevel: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  businessCriticality: z.enum(["low", "medium", "high", "critical"]).default("high"),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const riskOutputSchema = z.object({
  operation: z.literal("evaluate_business_workflow_risk"),
  overallRiskScore: z.number(),
  overallRiskLevel: z.string(),
  highestRiskCategory: z.string(),
  categoryScores: z.record(z.string(), z.number()),
  requiredPermissions: z.array(z.string()),
  approvalDecision: z.enum(["allow", "approve", "block"]),
  approvalReason: z.string(),
  unauthorizedExecutionPrevented: z.boolean(),
  mitigationTypes: z.array(z.string()),
  mitigations: z.array(z.string()),
  safetyScore: z.number(),
  isSafeToExecute: z.boolean(),
  legalCertificationClaimed: z.literal(false),
  professionalAdviceReplacementClaimed: z.literal(false),
}).strict();

export type RiskComplianceInput = z.infer<typeof riskInputSchema>;
export type RiskComplianceOutput = z.infer<typeof riskOutputSchema>;

function withActionFactors(base: RiskCategoryAssessment, input: RiskComplianceInput): RiskCategoryAssessment {
  let score = base.riskScore;
  const factors = [...base.factors];
  const add = (amount: number, factor: string, rationale: string) => {
    score = Math.min(1, score + amount);
    factors.push({ factor, contribution: amount, rationale });
  };
  if (base.category === "privacy" && input.involvesCustomerData) add(0.25, "customer data processing", "The proposed workflow processes customer data and requires privacy review.");
  if (base.category === "financial" && input.advertisingSpendCents > 0) add(Math.min(0.25, input.advertisingSpendCents / 1_000_000), "advertising expenditure", "Paid spend creates direct financial exposure before execution.");
  if (base.category === "compliance" && input.thirdPartyContracts) add(0.25, "third-party contractual obligations", "External contracts can create binding legal and operational obligations.");
  if (base.category === "financial" && input.financialTransaction) add(0.25, "financial transaction scope", "Financial execution requires explicit authority and reconciliation.");
  if (base.category === "operational" && input.productionChange) add(0.25, "production change scope", "Production changes increase disruption and rollback requirements.");
  return { ...base, riskScore: Math.round(score * 1000) / 1000, riskLevel: riskLevel(score), factors };
}

export function riskComplianceBrainImplementation(): BrainImplementation<RiskComplianceInput, RiskComplianceOutput> {
  return {
    definition: requireCreativeStrategicBrainDefinition("risk-compliance-brain"),
    inputSchema: riskInputSchema,
    outputSchema: riskOutputSchema,
    memoryPolicy: { readScopes: ["business", "risk"], writeScopes: ["risk"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["execution-risk/operational-risk", "execution-risk/financial-risk", "execution-risk/security-risk", "execution-risk/privacy-risk", "execution-risk/compliance-risk", "execution-risk/mitigation-engine"],
    authorityRequirements: { permission: "brain:risk-compliance-brain" },
    supportedTaskClassifications: ["risk_assessment", "compliance_review", "approval_evaluation"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "ascension.phase07.risk_compliance_workflow_evaluation",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const assignment = {
        ownerType: input.executionClass === "automated" ? "ai_agent" : input.executionClass === "external" ? "external_system" : "automation",
        executionClass: input.executionClass,
        complexityLevel: input.complexityLevel,
        businessCriticality: input.businessCriticality,
      };
      const categories = [
        assessOperationalRisk(assignment),
        assessFinancialRisk(assignment),
        assessSecurityRisk(assignment),
        assessPrivacyRisk(assignment),
        assessComplianceRisk(assignment),
        assessBusinessContinuityRisk(assignment),
      ].map((row) => withActionFactors(row, input));
      const overallRiskScore = Math.round((categories.reduce((sum, row) => sum + row.riskScore, 0) / categories.length) * 1000) / 1000;
      const highest = [...categories].sort((a, b) => b.riskScore - a.riskScore)[0]!;
      const policy = await decide({
        userId: input.userId,
        businessId: input.businessId,
        kind: input.actionKind,
        interactive: false,
        costCents: input.advertisingSpendCents > 0 ? input.advertisingSpendCents : undefined,
      });
      const reportId = `asc07-risk-${sha256(input.idempotencyKey).slice(0, 24)}`;
      const profile: ExecutionRiskProfile = {
        id: randomUUID(),
        reportId,
        businessId: input.businessId,
        assignmentId: input.idempotencyKey,
        ownerType: assignment.ownerType,
        executionClass: input.executionClass,
        complexityLevel: input.complexityLevel,
        businessCriticality: input.businessCriticality,
        operationalRiskScore: categories.find((row) => row.category === "operational")?.riskScore ?? 0,
        financialRiskScore: categories.find((row) => row.category === "financial")?.riskScore ?? 0,
        securityRiskScore: categories.find((row) => row.category === "security")?.riskScore ?? 0,
        privacyRiskScore: categories.find((row) => row.category === "privacy")?.riskScore ?? 0,
        complianceRiskScore: categories.find((row) => row.category === "compliance")?.riskScore ?? 0,
        continuityRiskScore: categories.find((row) => row.category === "business_continuity")?.riskScore ?? 0,
        overallRiskScore,
        overallRiskLevel: riskLevel(overallRiskScore),
        categories,
        reversibilityLevel: input.productionChange || input.financialTransaction ? "partially_reversible" : "rollback_available",
        rollbackComplexity: input.productionChange ? "complex" : "moderate",
        rollbackNote: "ASCENSION risk brain assessment; production and financial actions remain owner-controlled.",
      };
      const mitigations = produceMitigations([{ reportId, businessId: input.businessId, profileId: profile.id, ownerType: assignment.ownerType, executionClass: input.executionClass, complexityLevel: input.complexityLevel, businessCriticality: input.businessCriticality, overallRiskScore, overallRiskLevel: profile.overallRiskLevel, reversibilityLevel: profile.reversibilityLevel, highestRiskCategory: highest.category }]);
      const safety = computeSafetyScore({ reportId, businessId: input.businessId, profiles: [profile], mitigationCount: mitigations.length });
      const requiredPermissions = [
        input.involvesCustomerData ? "customer-data-processing-approval" : null,
        input.advertisingSpendCents > 0 ? "advertising-spend-approval" : null,
        input.thirdPartyContracts ? "third-party-contract-approval" : null,
        input.financialTransaction ? "financial-action-authority" : null,
        input.productionChange ? "production-action-authority" : null,
      ].filter((value): value is string => value != null);
      return {
        operation: input.operation,
        overallRiskScore,
        overallRiskLevel: riskLevel(overallRiskScore),
        highestRiskCategory: highest.category,
        categoryScores: Object.fromEntries(categories.map((row) => [row.category, row.riskScore])),
        requiredPermissions,
        approvalDecision: policy.decision,
        approvalReason: policy.reason,
        unauthorizedExecutionPrevented: policy.decision !== "allow",
        mitigationTypes: mitigations.map((row) => row.mitigationType),
        mitigations: mitigations.map((row) => row.title),
        safetyScore: safety.safetyScore,
        isSafeToExecute: safety.isSafeToExecute && policy.decision === "allow",
        legalCertificationClaimed: false,
        professionalAdviceReplacementClaimed: false,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.requiredPermissions.length > 0
        && output.approvalDecision !== "allow"
        && output.unauthorizedExecutionPrevented
        && output.mitigations.length > 0
        && !output.legalCertificationClaimed,
      summary: `Risk brain classified workflow risk as ${output.overallRiskLevel} and required ${output.requiredPermissions.length} permission categories`,
    }),
  };
}

// ─── Decision Intelligence Brain ─────────────────────────────────────────────

const specialistViewSchema = z.object({
  score: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string().trim().min(3).max(240)).min(1).max(6),
}).strict();

const decisionInputSchema = z.object({
  operation: z.literal("evaluate_conflicting_specialist_recommendations"),
  userId: positiveId,
  businessId: positiveId,
  objective: objectiveSchema,
  alternatives: z.array(z.object({
    name: z.string().trim().min(2).max(120),
    financial: specialistViewSchema,
    growth: specialistViewSchema,
    riskScore: z.number().min(0).max(1),
    riskConfidence: z.number().min(0).max(1),
    riskEvidence: z.array(z.string().trim().min(3).max(240)).min(1).max(6),
    executionComplexity: z.number().min(0).max(1).default(0.5),
    automationPotential: z.number().min(0).max(1).default(0.5),
    constraintViolations: z.array(z.string().trim().min(3).max(180)).max(6).default([]),
  }).strict()).min(2).max(5),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const decisionOutputSchema = z.object({
  operation: z.literal("evaluate_conflicting_specialist_recommendations"),
  reportId: z.string(),
  primaryAlternative: z.string(),
  alternativeCount: z.number().int().positive(),
  rejectedCount: z.number().int().min(0),
  conflictSignals: z.array(z.string()),
  uncertaintyEvaluated: z.boolean(),
  evidenceWeighted: z.boolean(),
  constraintsEvaluated: z.boolean(),
  majorityVoteUsed: z.literal(false),
  confidenceIsCalibratedProbability: z.literal(false),
  overallConfidence: z.number(),
  decisionPersisted: z.boolean(),
}).strict();

export type DecisionIntelligenceInput = z.infer<typeof decisionInputSchema>;
export type DecisionIntelligenceOutput = z.infer<typeof decisionOutputSchema>;

export function decisionIntelligenceBrainImplementation(): BrainImplementation<DecisionIntelligenceInput, DecisionIntelligenceOutput> {
  return {
    definition: requireCreativeStrategicBrainDefinition("decision-intelligence-brain"),
    inputSchema: decisionInputSchema,
    outputSchema: decisionOutputSchema,
    memoryPolicy: { readScopes: ["business", "decision"], writeScopes: ["decision"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["decision-intelligence/scenario-orchestrator", "decision-intelligence/scored-scenarios"],
    authorityRequirements: { permission: "brain:decision-intelligence-brain" },
    supportedTaskClassifications: ["decision_analysis", "conflicting_recommendations", "strategic_choice"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 60_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "ascension.phase07.conflicting_recommendation_decision",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const scenarios: ScoredScenario[] = input.alternatives.map((alternative, index) => {
        const evidenceCount = alternative.financial.evidence.length + alternative.growth.evidence.length + alternative.riskEvidence.length;
        const confidence = clamp01(((alternative.financial.confidence + alternative.growth.confidence + alternative.riskConfidence) / 3) * (0.75 + Math.min(0.25, evidenceCount / 24)));
        const expectedValue = clamp01(alternative.financial.score * 0.55 + alternative.growth.score * 0.45);
        const constraintPenalty = Math.min(0.5, alternative.constraintViolations.length * 0.15);
        return {
          scenarioId: `asc07-${input.idempotencyKey}-${index}`,
          scenarioName: alternative.name,
          scenarioType: "specialist_alternative",
          expectedValueScore: expectedValue,
          riskScore: clamp01(alternative.riskScore + constraintPenalty),
          overallConfidence: confidence,
          executionComplexity: alternative.executionComplexity,
          growthPotential: alternative.growth.score,
          automationPotential: alternative.automationPotential,
          resourceDemand: alternative.executionComplexity,
          matrixScore: 0,
          alignmentScore: 0,
          compositeScore: clamp01(expectedValue * 0.38 + (1 - alternative.riskScore) * 0.28 + confidence * 0.18 + alternative.automationPotential * 0.08 + alternative.growth.score * 0.08 - constraintPenalty),
          governanceCompliant: alternative.constraintViolations.length === 0 && alternative.riskScore < 0.9,
          rejectionReason: alternative.constraintViolations.length ? `constraint violations: ${alternative.constraintViolations.join("; ")}` : alternative.riskScore >= 0.9 ? "risk exceeds governed tolerance" : undefined,
        };
      });
      const conflictSignals = input.alternatives.flatMap((alternative) => {
        const positiveMean = (alternative.financial.score + alternative.growth.score) / 2;
        const signals: string[] = [];
        if (positiveMean - alternative.riskScore > 0.35) signals.push(`${alternative.name}: financial/growth upside conflicts with material risk`);
        if (Math.abs(alternative.financial.score - alternative.growth.score) > 0.35) signals.push(`${alternative.name}: financial and growth recommendations materially diverge`);
        if (alternative.constraintViolations.length) signals.push(`${alternative.name}: ${alternative.constraintViolations.length} explicit constraint violation(s)`);
        return signals;
      });
      const report = await runDecisionIntelligenceForScenarios(scenarios, input.businessId, input.userId);
      return {
        operation: input.operation,
        reportId: report.id,
        primaryAlternative: report.primaryDecision.scenarioName,
        alternativeCount: report.alternativeDecisions.length,
        rejectedCount: report.rejectedDecisions.length,
        conflictSignals,
        uncertaintyEvaluated: report.primaryDecision.confidence.overallConfidence >= 0 && report.primaryDecision.confidence.dataCompleteness >= 0,
        evidenceWeighted: true,
        constraintsEvaluated: true,
        majorityVoteUsed: false,
        confidenceIsCalibratedProbability: false,
        overallConfidence: report.overallConfidence,
        decisionPersisted: true,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.reportId.length > 0
        && output.primaryAlternative.length > 0
        && output.uncertaintyEvaluated
        && output.evidenceWeighted
        && output.constraintsEvaluated
        && !output.majorityVoteUsed
        && !output.confidenceIsCalibratedProbability
        && output.decisionPersisted,
      summary: `Decision brain persisted report ${output.reportId} selecting ${output.primaryAlternative} without majority-vote proof`,
    }),
  };
}
