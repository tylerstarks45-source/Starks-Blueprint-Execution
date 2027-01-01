/**
 * Phase 9 / ACQUIRE: bounded paid acquisition, receipts, media/creative readiness,
 * organic scheduling/publishing, attribution, conversion analytics and A/B-driven
 * owner-authorized optimization.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import {
  db,
  abTestsTable,
  abVariantsTable,
  acquisitionActions,
  acquisitionBudgetAuthorizations,
  acquisitionCampaigns,
  acquisitionCreatives,
  acquisitionEvents,
  acquisitionMediaJobs,
  acquisitionPosts,
  acquisitionReceipts,
  landingPagesTable,
  pendingApprovalsTable,
  scheduledPostsTable,
  systemInstancesTable,
  usersTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

let ownerId: number;
let otherId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!) }` });

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p9_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p9_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  // Remove Phase 9 rows in dependency order before the broad user cascade. The
  // full suite runs files in parallel against one PostgreSQL database; relying
  // only on nested cascades can deadlock against concurrent tenant cleanup.
  await db.delete(acquisitionEvents).where(inArray(acquisitionEvents.userId, userIds));
  await db.delete(acquisitionReceipts).where(inArray(acquisitionReceipts.userId, userIds));
  await db.delete(acquisitionActions).where(inArray(acquisitionActions.userId, userIds));
  await db.delete(acquisitionPosts).where(inArray(acquisitionPosts.userId, userIds));
  await db.delete(acquisitionCreatives).where(inArray(acquisitionCreatives.userId, userIds));
  await db.delete(acquisitionMediaJobs).where(inArray(acquisitionMediaJobs.userId, userIds));
  await db.delete(acquisitionBudgetAuthorizations).where(inArray(acquisitionBudgetAuthorizations.userId, userIds));
  await db.delete(acquisitionCampaigns).where(inArray(acquisitionCampaigns.userId, userIds));
  await db.delete(pendingApprovalsTable).where(inArray(pendingApprovalsTable.userId, userIds));
  await db.delete(abVariantsTable).where(inArray(abVariantsTable.testId, (await db.select({ id: abTestsTable.id }).from(abTestsTable).where(inArray(abTestsTable.userId, userIds))).map((row) => row.id)));
  await db.delete(abTestsTable).where(inArray(abTestsTable.userId, userIds));
  await db.delete(landingPagesTable).where(inArray(landingPagesTable.userId, userIds));
  await db.delete(scheduledPostsTable).where(inArray(scheduledPostsTable.userId, userIds));
  await db.delete(systemInstancesTable).where(inArray(systemInstancesTable.userId, userIds));
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
      return;
    } catch (error) {
      if (!String(error).includes("deadlock detected") || attempt === 11) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000, 250 * (attempt + 1))));
    }
  }
}, 120_000);

function at(minute: number, second = 0): string {
  return new Date(Date.UTC(2026, 1, 10, 12, minute, second)).toISOString();
}

async function createBusiness(name: string) {
  const response = await request(app).post("/api/empire/businesses").set(as(ownerId)).send({ name, typeKey: "agency" });
  expect(response.status).toBe(201);
  return response.body.business.id as number;
}

async function createCampaign(businessId: number, input: Record<string, unknown>) {
  const response = await request(app).post("/api/acquisition/campaigns").set(as(ownerId)).send({
    businessId,
    name: "Launch acquisition",
    channelType: "paid",
    objective: "Measure profitable signups",
    idempotencyKey: `cmp-${Date.now()}-${Math.random()}`,
    currency: "EUR",
    budgetCapCents: 10000,
    testBudgetCents: 2500,
    attribution: { streamId: "stream-launch", channel: "paid-social" },
    ...input,
  });
  return response;
}

describe("Phase 9 acquisition lifecycle", () => {
  it("prepares paid media, executes a bounded sandbox test, imports exact results, and enforces the authorized cap", async () => {
    const businessId = await createBusiness("Paid Acquisition Co");
    const created = await createCampaign(businessId, { idempotencyKey: "paid-campaign-main" });
    expect(created.status).toBe(201);
    const campaignId = created.body.campaign.campaignId as string;
    expect(created.body.campaign).toMatchObject({ channelType: "paid", status: "draft", spentCents: 0 });

    const duplicateCampaign = await createCampaign(businessId, { idempotencyKey: "paid-campaign-main" });
    expect(duplicateCampaign.status).toBe(200);
    expect(duplicateCampaign.body.duplicate).toBe(true);
    const mismatchedCampaign = await createCampaign(businessId, { idempotencyKey: "paid-campaign-main", name: "Different campaign" });
    expect(mismatchedCampaign.status).toBe(409);

    const mediaJob = await request(app).post("/api/acquisition/media-jobs").set(as(ownerId)).send({
      businessId,
      campaignId,
      idempotencyKey: "media-main",
      mediaType: "image",
      prompt: "A trustworthy acquisition creative for a business operating system",
    });
    expect(mediaJob.status).toBe(201);
    const mediaJobId = mediaJob.body.mediaJob.mediaJobId as string;

    const prematureCreative = await request(app).post("/api/acquisition/creatives").set(as(ownerId)).send({
      businessId,
      campaignId,
      mediaJobId,
      variantKey: "control",
      name: "Control creative",
      content: "Build and scale your online business with ASH.",
    });
    expect(prematureCreative.status).toBe(409);

    const completeMedia = await request(app).post(`/api/acquisition/media-jobs/${mediaJobId}/complete`).set(as(ownerId)).send({});
    expect(completeMedia.status).toBe(200);
    expect(completeMedia.body.mediaJob.result).toMatchObject({ provider: "typed_sandbox", sandboxOnly: true });
    const assetUrl = completeMedia.body.mediaJob.result.assetUrl as string;

    const creative = await request(app).post("/api/acquisition/creatives").set(as(ownerId)).send({
      businessId,
      campaignId,
      mediaJobId,
      variantKey: "control",
      name: "Control creative",
      content: "Build and scale your online business with ASH.",
      assetUrl,
    });
    expect(creative.status).toBe(201);
    const creativeId = creative.body.creative.creativeId as string;

    const duplicateCreative = await request(app).post("/api/acquisition/creatives").set(as(ownerId)).send({
      businessId,
      campaignId,
      mediaJobId,
      variantKey: "control",
      name: "Control creative",
      content: "Build and scale your online business with ASH.",
      assetUrl,
    });
    expect(duplicateCreative.status).toBe(200);
    expect(duplicateCreative.body.duplicate).toBe(true);
    const mismatchedCreative = await request(app).post("/api/acquisition/creatives").set(as(ownerId)).send({
      businessId,
      campaignId,
      mediaJobId,
      variantKey: "control",
      name: "Control creative",
      content: "Different content",
      assetUrl,
    });
    expect(mismatchedCreative.status).toBe(409);

    const prepare = await request(app).post(`/api/acquisition/campaigns/${campaignId}/prepare`).set(as(ownerId)).send({});
    expect(prepare.status).toBe(200);
    expect(prepare.body).toMatchObject({ ready: true, creativeCount: 1 });

    const overAuthorization = await request(app).post(`/api/acquisition/campaigns/${campaignId}/budget-authorizations`).set(as(ownerId)).send({
      idempotencyKey: "auth-over",
      maxAmountCents: 2501,
      scope: "test",
    });
    expect(overAuthorization.status).toBe(409);

    const authorization = await request(app).post(`/api/acquisition/campaigns/${campaignId}/budget-authorizations`).set(as(ownerId)).send({
      idempotencyKey: "auth-main",
      maxAmountCents: 2000,
      scope: "test",
      ownerNote: "Bounded owner-approved test only",
    });
    expect(authorization.status).toBe(201);
    expect(authorization.body.authorization).toMatchObject({ maxAmountCents: 2000, consumedCents: 0, status: "active" });

    const duplicateAuthorization = await request(app).post(`/api/acquisition/campaigns/${campaignId}/budget-authorizations`).set(as(ownerId)).send({
      idempotencyKey: "auth-main",
      maxAmountCents: 2000,
      scope: "test",
      ownerNote: "Bounded owner-approved test only",
    });
    expect(duplicateAuthorization.status).toBe(200);
    expect(duplicateAuthorization.body.duplicate).toBe(true);

    const overExecution = await request(app).post(`/api/acquisition/campaigns/${campaignId}/execute-test`).set(as(ownerId)).send({
      executionKey: "exec-over",
      plannedSpendCents: 2001,
    });
    expect(overExecution.status).toBe(409);

    const execution = await request(app).post(`/api/acquisition/campaigns/${campaignId}/execute-test`).set(as(ownerId)).send({
      executionKey: "exec-main",
      plannedSpendCents: 2000,
    });
    expect(execution.status).toBe(200);
    expect(execution.body.provider).toMatchObject({ mode: "typed_sandbox", sandboxOnly: true });
    expect(execution.body.campaign.status).toBe("active");

    const duplicateExecution = await request(app).post(`/api/acquisition/campaigns/${campaignId}/execute-test`).set(as(ownerId)).send({
      executionKey: "exec-main",
      plannedSpendCents: 2000,
    });
    expect(duplicateExecution.status).toBe(200);
    expect(duplicateExecution.body.duplicate).toBe(true);

    const firstImport = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      creativeId,
      importKey: "import-1",
      occurredAt: at(1),
      impressions: 100,
      clicks: 20,
      conversions: 4,
      revenueCents: 4000,
      spendCents: 1000,
      attribution: { source: "sandbox-import" },
    });
    expect(firstImport.status).toBe(201);
    expect(firstImport.body.metrics).toMatchObject({ impressions: 100, clicks: 20, conversions: 4, revenueCents: 4000, spendCents: 1000, receiptCount: 1 });
    expect(firstImport.body.receipt).toMatchObject({ amountCents: 1000, currency: "EUR", receiptType: "spend" });

    const duplicateImport = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      creativeId,
      importKey: "import-1",
      occurredAt: at(1),
      impressions: 100,
      clicks: 20,
      conversions: 4,
      revenueCents: 4000,
      spendCents: 1000,
      attribution: { source: "sandbox-import" },
    });
    expect(duplicateImport.status).toBe(200);
    expect(duplicateImport.body.duplicate).toBe(true);
    const receiptsAfterDuplicate = await db.select().from(acquisitionReceipts).where(eq(acquisitionReceipts.campaignDbId, firstImport.body.campaign.id));
    expect(receiptsAfterDuplicate).toHaveLength(1);

    const mismatchImport = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      creativeId,
      importKey: "import-1",
      occurredAt: at(1),
      impressions: 101,
      clicks: 20,
      conversions: 4,
      revenueCents: 4000,
      spendCents: 1000,
      attribution: { source: "sandbox-import" },
    });
    expect(mismatchImport.status).toBe(409);

    const exceedingImport = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      importKey: "import-over",
      occurredAt: at(2),
      spendCents: 1001,
    });
    expect(exceedingImport.status).toBe(409);

    const finalImport = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      importKey: "import-final",
      occurredAt: at(3),
      impressions: 20,
      clicks: 5,
      conversions: 1,
      revenueCents: 1000,
      spendCents: 1000,
    });
    expect(finalImport.status).toBe(201);
    expect(finalImport.body.campaign.status).toBe("paused");
    expect(finalImport.body.metrics).toMatchObject({ impressions: 120, clicks: 25, conversions: 5, revenueCents: 5000, spendCents: 2000, receiptCount: 2 });

    const detail = await request(app).get(`/api/acquisition/campaigns/${campaignId}`).set(as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.authorizations[0]).toMatchObject({ consumedCents: 2000, status: "exhausted" });
    expect(detail.body.campaign).toMatchObject({ status: "paused", spentCents: 2000 });
    expect(detail.body.metrics.roas).toBeCloseTo(2.5);

    const postPauseExecution = await request(app).post(`/api/acquisition/campaigns/${campaignId}/execute-test`).set(as(ownerId)).send({
      executionKey: "exec-after-cap",
      plannedSpendCents: 1,
    });
    expect(postPauseExecution.status).toBe(409);
  }, 120_000);

  it("keeps paid ads separate from organic publishing while scheduling, publishing, and attributing organic results", async () => {
    const businessId = await createBusiness("Organic Acquisition Co");
    const organic = await createCampaign(businessId, {
      idempotencyKey: "organic-main",
      name: "Organic audience growth",
      channelType: "organic",
      budgetCapCents: undefined,
      testBudgetCents: undefined,
      attribution: { streamId: "stream-organic", channel: "organic-social" },
    });
    expect(organic.status).toBe(201);
    const campaignId = organic.body.campaign.campaignId as string;

    const creative = await request(app).post("/api/acquisition/creatives").set(as(ownerId)).send({
      businessId,
      campaignId,
      variantKey: "organic-control",
      name: "Organic post",
      content: "ASH can research, build, operate, and improve online income streams.",
    });
    expect(creative.status).toBe(201);
    const creativeId = creative.body.creative.creativeId as string;

    await request(app).post(`/api/acquisition/campaigns/${campaignId}/prepare`).set(as(ownerId)).send({}).expect(200);

    const paidOnlyAuthorization = await request(app).post(`/api/acquisition/campaigns/${campaignId}/budget-authorizations`).set(as(ownerId)).send({
      idempotencyKey: "organic-auth",
      maxAmountCents: 100,
    });
    expect(paidOnlyAuthorization.status).toBe(409);
    const paidOnlyExecution = await request(app).post(`/api/acquisition/campaigns/${campaignId}/execute-test`).set(as(ownerId)).send({ executionKey: "organic-exec", plannedSpendCents: 1 });
    expect(paidOnlyExecution.status).toBe(409);

    const post = await request(app).post("/api/acquisition/posts").set(as(ownerId)).send({
      businessId,
      campaignId,
      creativeId,
      idempotencyKey: "post-main",
      platform: "linkedin",
      scheduledAt: at(10),
      linkUrl: "https://example.test/ash",
    });
    expect(post.status).toBe(201);
    expect(post.body.post.status).toBe("scheduled");
    expect(post.body.scheduledPost.status).toBe("scheduled");
    const postId = post.body.post.postId as string;

    const duplicatePost = await request(app).post("/api/acquisition/posts").set(as(ownerId)).send({
      businessId,
      campaignId,
      creativeId,
      idempotencyKey: "post-main",
      platform: "linkedin",
      scheduledAt: at(10),
      linkUrl: "https://example.test/ash",
    });
    expect(duplicatePost.status).toBe(200);
    expect(duplicatePost.body.duplicate).toBe(true);

    const earlyPublish = await request(app).post(`/api/acquisition/posts/${postId}/publish`).set(as(ownerId)).send({
      platformPostId: "li-123",
      publishedUrl: "https://linkedin.example/post/li-123",
      occurredAt: at(9),
    });
    expect(earlyPublish.status).toBe(409);

    const publish = await request(app).post(`/api/acquisition/posts/${postId}/publish`).set(as(ownerId)).send({
      platformPostId: "li-123",
      publishedUrl: "https://linkedin.example/post/li-123",
      occurredAt: at(10),
    });
    expect(publish.status).toBe(200);
    expect(publish.body.post).toMatchObject({ status: "published", platformPostId: "li-123" });
    const [socialRow] = await db.select().from(scheduledPostsTable).where(eq(scheduledPostsTable.id, post.body.post.scheduledPostDbId));
    expect(socialRow).toMatchObject({ status: "published", platformPostId: "li-123" });

    const duplicatePublish = await request(app).post(`/api/acquisition/posts/${postId}/publish`).set(as(ownerId)).send({
      platformPostId: "li-123",
      publishedUrl: "https://linkedin.example/post/li-123",
      occurredAt: at(10),
    });
    expect(duplicatePublish.status).toBe(200);
    expect(duplicatePublish.body.duplicate).toBe(true);

    const organicResults = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      creativeId,
      postId,
      importKey: "organic-import-1",
      occurredAt: at(11),
      impressions: 50,
      clicks: 8,
      conversions: 2,
      revenueCents: 1200,
      spendCents: 0,
    });
    expect(organicResults.status).toBe(201);
    expect(organicResults.body.metrics).toMatchObject({ impressions: 50, clicks: 8, conversions: 2, revenueCents: 1200, spendCents: 0 });

    const organicSpend = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      importKey: "organic-spend-invalid",
      occurredAt: at(12),
      spendCents: 1,
    });
    expect(organicSpend.status).toBe(409);

    const paid = await createCampaign(businessId, { idempotencyKey: "paid-separation", name: "Paid separation" });
    expect(paid.status).toBe(201);
    const paidCreative = await request(app).post("/api/acquisition/creatives").set(as(ownerId)).send({
      businessId,
      campaignId: paid.body.campaign.campaignId,
      variantKey: "paid-control",
      name: "Paid creative",
      content: "Paid creative",
    });
    expect(paidCreative.status).toBe(201);
    const paidCampaignId = paid.body.campaign.campaignId as string;
    await request(app).post(`/api/acquisition/campaigns/${paidCampaignId}/prepare`).set(as(ownerId)).send({}).expect(200);
    const revocableAuthorization = await request(app).post(`/api/acquisition/campaigns/${paidCampaignId}/budget-authorizations`).set(as(ownerId)).send({
      idempotencyKey: "paid-revocable-auth",
      maxAmountCents: 100,
      scope: "test",
    });
    expect(revocableAuthorization.status).toBe(201);
    const revoke = await request(app).post(`/api/acquisition/budget-authorizations/${revocableAuthorization.body.authorization.authorizationId}/revoke`).set(as(ownerId)).send({});
    expect(revoke.status).toBe(200);
    expect(revoke.body.authorization.status).toBe("revoked");
    const revokedExecution = await request(app).post(`/api/acquisition/campaigns/${paidCampaignId}/execute-test`).set(as(ownerId)).send({ executionKey: "paid-revoked-exec", plannedSpendCents: 1 });
    expect(revokedExecution.status).toBe(409);

    const paidPost = await request(app).post("/api/acquisition/posts").set(as(ownerId)).send({
      businessId,
      campaignId: paidCampaignId,
      creativeId: paidCreative.body.creative.creativeId,
      idempotencyKey: "paid-post-invalid",
      platform: "twitter",
      scheduledAt: at(13),
    });
    expect(paidPost.status).toBe(409);

    const revenueWithoutConversion = await request(app).post("/api/acquisition/results/import").set(as(ownerId)).send({
      businessId,
      campaignId,
      importKey: "organic-revenue-invalid",
      occurredAt: at(14),
      revenueCents: 1,
    });
    expect(revenueWithoutConversion.status).toBe(400);
  }, 120_000);

  it("uses measured A/B results to create an owner-authorized promotion action and reconciles execution", async () => {
    const businessId = await createBusiness("AB Acquisition Co");
    const stamp = Date.now();
    const [instance] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: `p9-instance-${stamp}` }).returning();
    const originalHtml = "<html><body><h1>Control</h1></body></html>";
    const winnerHtml = "<html><body><h1>Winner</h1><button>Start</button></body></html>";
    const [landingPage] = await db.insert(landingPagesTable).values({
      userId: ownerId,
      systemInstanceId: instance!.id,
      title: "Acquisition landing",
      slug: `p9-landing-${stamp}`,
      htmlContent: originalHtml,
      isPublished: true,
    }).returning();
    const [test] = await db.insert(abTestsTable).values({
      userId: ownerId,
      systemInstanceId: instance!.id,
      name: "Landing conversion test",
      type: "landing_page",
      status: "running",
      config: { landingPageId: landingPage!.id },
      token: `p9-token-${stamp}`,
    }).returning();
    await db.insert(abVariantsTable).values([
      { testId: test!.id, name: "Control", contentRef: originalHtml, visits: 10, conversions: 1 },
      { testId: test!.id, name: "Variant B", contentRef: winnerHtml, visits: 10, conversions: 4 },
    ]);

    const campaign = await createCampaign(businessId, {
      idempotencyKey: "ab-campaign",
      name: "AB acquisition campaign",
      abTestId: test!.id,
    });
    expect(campaign.status).toBe(201);
    const campaignId = campaign.body.campaign.campaignId as string;

    const evaluation = await request(app).post(`/api/acquisition/campaigns/${campaignId}/evaluate`).set(as(ownerId)).send({ minVisits: 5 });
    expect(evaluation.status).toBe(200);
    expect(evaluation.body).toMatchObject({ actionable: true });
    expect(evaluation.body.winner).toMatchObject({ name: "Variant B", visits: 10, conversions: 4 });
    expect(evaluation.body.action).toMatchObject({ actionType: "promote_ab_winner", status: "waiting_owner" });
    expect(evaluation.body.approval.payload).toMatchObject({ action: "promote_ab_variant", landingPageId: landingPage!.id, winnerHtml });
    const actionId = evaluation.body.action.actionId as string;
    const approvalId = evaluation.body.approval.id as number;

    const duplicateEvaluation = await request(app).post(`/api/acquisition/campaigns/${campaignId}/evaluate`).set(as(ownerId)).send({ minVisits: 5 });
    expect(duplicateEvaluation.status).toBe(200);
    expect(duplicateEvaluation.body.duplicate).toBe(true);

    const approve = await request(app).post(`/api/approvals/${approvalId}/approve`).set(as(ownerId)).send({});
    expect(approve.status).toBe(200);
    const [updatedPage] = await db.select().from(landingPagesTable).where(eq(landingPagesTable.id, landingPage!.id));
    expect(updatedPage!.htmlContent).toBe(winnerHtml);

    const reconcile = await request(app).post(`/api/acquisition/actions/${actionId}/reconcile`).set(as(ownerId)).send({});
    expect(reconcile.status).toBe(200);
    expect(reconcile.body.action.status).toBe("executed");
    expect(reconcile.body.approval.executedAt).toBeTruthy();
  }, 120_000);

  it("keeps acquisition campaigns tenant-isolated", async () => {
    const businessId = await createBusiness("Tenant Acquisition Co");
    const campaign = await createCampaign(businessId, { idempotencyKey: "tenant-campaign" });
    expect(campaign.status).toBe(201);
    const campaignId = campaign.body.campaign.campaignId as string;

    const detail = await request(app).get(`/api/acquisition/campaigns/${campaignId}`).set(as(otherId));
    expect(detail.status).toBe(404);
    const pause = await request(app).post(`/api/acquisition/campaigns/${campaignId}/pause`).set(as(otherId)).send({});
    expect(pause.status).toBe(404);
    const evaluate = await request(app).post(`/api/acquisition/campaigns/${campaignId}/evaluate`).set(as(otherId)).send({});
    expect(evaluate.status).toBe(404);
  }, 120_000);
});
