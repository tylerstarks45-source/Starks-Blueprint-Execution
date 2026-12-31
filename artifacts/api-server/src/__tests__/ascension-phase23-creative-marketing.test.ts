import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

vi.mock("../lib/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/openrouter")>();
  return { ...actual, completeStructured: vi.fn() };
});

import {
  acquisitionCampaigns,
  acquisitionCreatives,
  acquisitionEvents,
  acquisitionPosts,
  assetCapabilities,
  assetLifecycle,
  assetManifests,
  assetRegistry,
  assetRelationshipsV2,
  assetTranslation,
  businessesTable,
  canonicalAssets,
  db,
  emailCampaignsTable,
  generatedFilesTable,
  landingPagesTable,
  usersTable,
} from "@workspace/db";
import app from "../app";
import { completeStructured as _completeStructured } from "../lib/openrouter";
import { executeBuilderOperation } from "../lib/builder-backend";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { marketingSalesBrainImplementation, type MarketingSalesOutput } from "../lib/cognitive-foundation/business-brain-implementations";

const mockCompleteStructured = vi.mocked(_completeStructured);

const creativePlan = {
  brandName: "Northstar Ledger",
  tagline: "Clear automated finance operations",
  audience: "Independent online-business operators",
  voice: "Precise, transparent and practical",
  colors: ["#123456", "#224466", "#33aacc"],
  landingHeadline: "Operate business finances with clearer evidence",
  landingSubheadline: "A synthetic brand asset bundle generated for controlled platform validation.",
  callToAction: "Review the operating model",
  marketingPosts: [
    { channel: "LinkedIn", content: "Northstar Ledger turns operational evidence into clearer business decisions." },
    { channel: "X", content: "Evidence-first finance operations for online businesses." },
  ],
  emailSubject: "A clearer operating rhythm",
  emailBody: "Use verified operating evidence before changing spend, offers or automation. No financial outcome is guaranteed.",
};

async function makeUserAndBusiness() {
  const stamp = randomUUID();
  const [user] = await db.insert(usersTable).values({
    email: `phase23-${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
    tokenVersion: 1,
  }).returning({ id: usersTable.id });
  const [business] = await db.insert(businessesTable).values({
    ownerId: user!.id,
    name: `Phase 23 Creative Marketing ${stamp}`,
    businessType: "saas",
    revenueModel: "controlled business services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return { userId: user!.id, businessId: business!.id };
}

function authHeader(userId: number) {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` };
}

async function cleanupUser(userId: number) {
  if (!userId) return;
  await db.delete(assetTranslation).where(eq(assetTranslation.userId, userId));
  await db.delete(assetManifests).where(eq(assetManifests.userId, userId));
  await db.delete(assetCapabilities).where(eq(assetCapabilities.userId, userId));
  await db.delete(assetRelationshipsV2).where(eq(assetRelationshipsV2.userId, userId));
  await db.delete(assetLifecycle).where(eq(assetLifecycle.userId, userId));
  await db.delete(assetRegistry).where(eq(assetRegistry.userId, userId));
  await db.delete(canonicalAssets).where(eq(canonicalAssets.userId, userId));
  await db.delete(usersTable).where(eq(usersTable.id, userId));
}

async function invokeMarketing(input: unknown, userId: number, businessId: number) {
  const brain = marketingSalesBrainImplementation();
  return invokeBrain(brain, input as any, {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      businessId,
      assignedBrainId: brain.definition.name,
      taskClassification: "controlled-marketing-workflow-preparation",
      objective: "Phase 23 controlled marketing validation",
      authority: {
        permissions: [`brain:${brain.definition.name}`],
        approvalIds: [],
        maxCostMicros: 0,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  });
}

describe("ASCENSION Phase 23 creative media and controlled marketing integration", () => {
  let userId = 0;
  let businessId = 0;

  afterEach(async () => {
    await cleanupUser(userId);
    userId = 0;
    businessId = 0;
  });

  beforeEach(async () => {
    initializeCognitiveFoundation();
    mockCompleteStructured.mockReset();
    mockCompleteStructured.mockResolvedValue({
      content: "{}",
      model: "test/creative",
      promptTokens: 10,
      completionTokens: 80,
      totalTokens: 90,
      estimatedCost: "0",
      requestId: "phase23-creative-request",
      value: creativePlan,
    } as Awaited<ReturnType<typeof _completeStructured>>);
    const created = await makeUserAndBusiness();
    userId = created.userId;
    businessId = created.businessId;
  });

  it("executes Builder→Studio→creative→marketing workflow with usable assets, audience configuration, landing integration, conversion tracking and exact performance analysis", async () => {
    const idempotencyKey = `phase23-workflow-${randomUUID()}`;
    const response = await request(app)
      .post("/api/executive-brain/controlled-creative-marketing")
      .set(authHeader(userId))
      .send({
        businessId,
        objective: "Create and validate a controlled evidence-led finance operations brand and launch campaign.",
        audience: "Independent online business operators",
        tone: "precise and practical",
        campaignName: "Phase 23 controlled organic launch",
        requestedModel: "test/creative",
        maxInferenceCostMicros: 500_000,
        syntheticPerformance: { impressions: 1_000, clicks: 120, conversions: 12, revenueCents: 36_000, currency: "USD" },
        idempotencyKey,
      });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const body = response.body;
    expect(body).toMatchObject({
      completed: true,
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
    });
    expect(body.invocations.map((row: { brainId: string; status: string }) => `${row.brainId}:${row.status}`)).toEqual([
      "creative-media-brain:completed",
      "marketing-sales-brain:completed",
    ]);
    expect(body.creative.builderSessionId).toBeGreaterThan(0);
    expect(body.marketing).toMatchObject({
      builderIntegrated: true,
      audienceConfigured: true,
      conversionTrackingConfigured: true,
      externalPublishing: false,
      paidMediaExecuted: false,
      performanceAnalysis: {
        impressions: 1_000,
        clicks: 120,
        conversions: 12,
        revenueCents: 36_000,
        spendCents: 0,
        ctr: 0.12,
        conversionRate: 0.1,
        syntheticMeasurementOnly: true,
      },
    });

    const [studioFile] = await db.select().from(generatedFilesTable).where(eq(generatedFilesTable.id, body.marketing.studioFileId)).limit(1);
    expect(studioFile).toMatchObject({ userId, fileType: "image" });
    expect(studioFile!.content.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(studioFile!.description).toContain("no raster image generation is claimed");

    const [landingPage] = await db.select().from(landingPagesTable).where(eq(landingPagesTable.id, body.marketing.landingPageId)).limit(1);
    expect(landingPage).toMatchObject({ userId, isPublished: false });
    expect(landingPage!.htmlContent).toContain("Operate business finances with clearer evidence");
    expect(landingPage!.htmlContent).toContain(`name="sgg-builder-project" content="${body.creative.projectId}"`);

    const [emailDraft] = await db.select().from(emailCampaignsTable).where(eq(emailCampaignsTable.id, body.marketing.emailCampaignId)).limit(1);
    expect(emailDraft).toMatchObject({ userId, status: "draft", subject: creativePlan.emailSubject });
    expect(emailDraft!.body).toContain("No financial outcome is guaranteed");

    const [campaign] = await db.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.campaignId, body.marketing.campaignId)).limit(1);
    expect(campaign).toMatchObject({ userId, businessId, channelType: "organic", status: "ready" });
    expect(campaign!.attribution).toMatchObject({
      landingPageId: body.marketing.landingPageId,
      audience: creativePlan.audience,
      conversionTrackingMode: "controlled_internal_measurement",
      syntheticMeasurementOnly: true,
    });
    expect(campaign!.metadata).toMatchObject({
      sandboxOnly: true,
      builderProjectId: body.creative.projectId,
      studioFileId: body.marketing.studioFileId,
      landingPageId: body.marketing.landingPageId,
      emailCampaignId: body.marketing.emailCampaignId,
      truthfulClaimsValidated: true,
    });

    const [creative] = await db.select().from(acquisitionCreatives).where(eq(acquisitionCreatives.creativeId, body.marketing.creativeId)).limit(1);
    expect(creative!.content).toContain("Northstar Ledger turns operational evidence");
    expect(creative!.assetUrl).toBe(studioFile!.content);
    const [post] = await db.select().from(acquisitionPosts).where(eq(acquisitionPosts.postId, body.marketing.socialPostDraftId)).limit(1);
    expect(post).toMatchObject({ status: "draft", creativeDbId: creative!.id });

    const events = await db.select().from(acquisitionEvents).where(eq(acquisitionEvents.campaignDbId, campaign!.id));
    const quantity = (type: string) => events.filter((event) => event.eventType === type).reduce((sum, event) => sum + event.quantity, 0);
    expect(quantity("impression")).toBe(1_000);
    expect(quantity("click")).toBe(120);
    expect(quantity("conversion")).toBe(12);
    expect(events.filter((event) => event.eventType === "conversion").reduce((sum, event) => sum + (event.valueCents ?? 0), 0)).toBe(36_000);

    const canonicalRows = await db.select().from(canonicalAssets).where(inArray(canonicalAssets.id, [
      body.marketing.canonicalAssetIds.logo,
      body.marketing.canonicalAssetIds.landingPage,
      body.marketing.canonicalAssetIds.campaign,
    ]));
    expect(Object.fromEntries(canonicalRows.map((row) => [row.id, row.classKey]))).toEqual({
      [body.marketing.canonicalAssetIds.logo]: "brand_asset",
      [body.marketing.canonicalAssetIds.landingPage]: "page",
      [body.marketing.canonicalAssetIds.campaign]: "campaign",
    });
    expect(canonicalRows.every((row) => row.userId === userId && row.businessId === businessId)).toBe(true);
    expect(mockCompleteStructured).toHaveBeenCalledTimes(1);
  }, 240_000);

  it("replays integrated marketing preparation idempotently without duplicate assets, posts or measurement events", async () => {
    const creativeResponse = await request(app)
      .post("/api/executive-brain/controlled-creative-marketing")
      .set(authHeader(userId))
      .send({
        businessId,
        objective: "Create and validate a controlled evidence-led finance operations brand and launch campaign.",
        audience: "Independent online business operators",
        campaignName: "Phase 23 replay baseline",
        requestedModel: "test/creative",
        syntheticPerformance: { impressions: 100, clicks: 10, conversions: 2, revenueCents: 4_000, currency: "USD" },
        idempotencyKey: `phase23-replay-source-${randomUUID()}`,
      });
    expect(creativeResponse.status).toBe(200);
    const creative = creativeResponse.body.creative;
    const input = {
      operation: "prepare_controlled_campaign",
      userId,
      businessId,
      name: "Phase 23 idempotent integrated campaign",
      objective: "Prepare the integrated controlled campaign once and replay it safely.",
      creativeName: "Northstar controlled creative",
      creativeContent: "Fallback copy replaced by verified Builder creative assets.",
      builderCreativeIntegration: {
        builderProjectId: creative.projectId,
        builderSessionId: creative.builderSessionId,
      },
      syntheticPerformance: { impressions: 500, clicks: 50, conversions: 5, revenueCents: 10_000, currency: "USD" },
      idempotencyKey: `phase23-marketing-${randomUUID()}`,
    };
    const first = await invokeMarketing(input, userId, businessId);
    expect(first.status, first.error?.message).toBe("completed");
    const second = await invokeMarketing(input, userId, businessId);
    expect(second.status, second.error?.message).toBe("completed");
    const firstOutput = first.output as MarketingSalesOutput;
    const secondOutput = second.output as MarketingSalesOutput;
    expect(secondOutput.campaignId).toBe(firstOutput.campaignId);
    expect(secondOutput.creativeId).toBe(firstOutput.creativeId);
    expect(secondOutput.studioFileId).toBe(firstOutput.studioFileId);
    expect(secondOutput.landingPageId).toBe(firstOutput.landingPageId);
    expect(secondOutput.emailCampaignId).toBe(firstOutput.emailCampaignId);
    expect(secondOutput.socialPostDraftId).toBe(firstOutput.socialPostDraftId);
    expect(secondOutput.performanceAnalysis).toEqual(firstOutput.performanceAnalysis);

    const [campaign] = await db.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.campaignId, firstOutput.campaignId)).limit(1);
    const events = await db.select().from(acquisitionEvents).where(eq(acquisitionEvents.campaignDbId, campaign!.id));
    expect(events.filter((event) => event.eventType === "impression").reduce((sum, event) => sum + event.quantity, 0)).toBe(500);
    expect(events.filter((event) => event.eventType === "click").reduce((sum, event) => sum + event.quantity, 0)).toBe(50);
    expect(events.filter((event) => event.eventType === "conversion").reduce((sum, event) => sum + event.quantity, 0)).toBe(5);
  }, 240_000);

  it("rejects deceptive generated marketing copy and rejects performance analysis without Builder integration", async () => {
    const source = await request(app)
      .post("/api/executive-brain/controlled-creative-marketing")
      .set(authHeader(userId))
      .send({
        businessId,
        objective: "Create and validate a controlled evidence-led finance operations brand and launch campaign.",
        audience: "Independent online business operators",
        campaignName: "Phase 23 deceptive-copy source",
        requestedModel: "test/creative",
        syntheticPerformance: { impressions: 100, clicks: 10, conversions: 1, revenueCents: 1_000, currency: "USD" },
        idempotencyKey: `phase23-deceptive-source-${randomUUID()}`,
      });
    expect(source.status).toBe(200);
    const creative = source.body.creative;
    const write = await executeBuilderOperation(userId, creative.builderSessionId, "apply_changes", {
      files: [{ path: "assets/marketing/social-posts.md", content: "Guaranteed profit and risk-free income for everyone." }],
    }, `phase23-deceptive-write-${randomUUID()}`);
    expect("error" in (write as object)).toBe(false);

    const rejected = await invokeMarketing({
      operation: "prepare_controlled_campaign",
      userId,
      businessId,
      name: "Phase 23 deceptive copy rejection",
      objective: "Reject deceptive marketing claims before controlled campaign preparation.",
      creativeName: "Deceptive creative",
      creativeContent: "Fallback copy",
      builderCreativeIntegration: {
        builderProjectId: creative.projectId,
        builderSessionId: creative.builderSessionId,
      },
      syntheticPerformance: { impressions: 100, clicks: 10, conversions: 1, revenueCents: 1_000, currency: "USD" },
      idempotencyKey: `phase23-deceptive-${randomUUID()}`,
    }, userId, businessId);
    expect(rejected.status).toBe("failed");
    expect(rejected.error?.message).toContain("prohibited unverifiable or deceptive marketing claims");

    const missingIntegration = await invokeMarketing({
      operation: "prepare_controlled_campaign",
      userId,
      businessId,
      name: "Phase 23 invalid performance scope",
      objective: "Reject performance analysis without verified Builder integration.",
      creativeName: "Invalid creative",
      creativeContent: "Fallback copy",
      syntheticPerformance: { impressions: 100, clicks: 10, conversions: 1, revenueCents: 1_000, currency: "USD" },
      idempotencyKey: `phase23-invalid-performance-${randomUUID()}`,
    }, userId, businessId);
    expect(missingIntegration.status).toBe("failed");
    expect(missingIntegration.error?.message).toContain("requires the integrated Builder creative workflow");
  }, 240_000);
});
