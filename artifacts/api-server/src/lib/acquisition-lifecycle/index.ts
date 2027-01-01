import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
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
  pendingApprovalsTable,
  scheduledPostsTable,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";

export const ACQUISITION_CHANNEL_TYPES = ["paid", "organic"] as const;
export const ACQUISITION_EVENT_TYPES = ["import", "impression", "click", "conversion"] as const;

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

function serviceError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => stableNormalized(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(stableNormalized(value));
}

function fingerprint(value: unknown): string {
  return sha256(stableJson(value));
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function normalizeCurrency(currency: string): string {
  return currency.trim().toUpperCase();
}

function occurredDate(value: Date | string | undefined): Date {
  if (!value) return new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) fail(400, "occurredAt must be a valid date");
  return date;
}

async function requireBusinessAccess(userId: number, businessId: number): Promise<void> {
  if (!(await userOwnsBusiness(userId, businessId))) fail(403, "Business not found or not owned by caller");
}

async function lockCampaign(tx: any, userId: number, campaignId: string) {
  const rows = await tx.select().from(acquisitionCampaigns)
    .where(and(eq(acquisitionCampaigns.campaignId, campaignId), eq(acquisitionCampaigns.userId, userId)))
    .for("update");
  const campaign = rows[0];
  if (!campaign) fail(404, "Acquisition campaign not found");
  return campaign;
}

async function campaignMetrics(campaignDbId: number, client: any = db) {
  const rows = await client.select().from(acquisitionEvents).where(eq(acquisitionEvents.campaignDbId, campaignDbId));
  const receipts = await client.select().from(acquisitionReceipts).where(eq(acquisitionReceipts.campaignDbId, campaignDbId));
  const totals = {
    impressions: 0,
    clicks: 0,
    conversions: 0,
    revenueCents: 0,
    spendCents: 0,
    receiptCount: receipts.length,
  };
  for (const row of rows) {
    if (row.eventType === "impression") totals.impressions += row.quantity;
    if (row.eventType === "click") totals.clicks += row.quantity;
    if (row.eventType === "conversion") {
      totals.conversions += row.quantity;
      totals.revenueCents += row.valueCents ?? 0;
    }
  }
  for (const row of receipts) totals.spendCents += row.amountCents;
  return {
    ...totals,
    ctr: totals.impressions > 0 ? totals.clicks / totals.impressions : 0,
    conversionRate: totals.clicks > 0 ? totals.conversions / totals.clicks : 0,
    roas: totals.spendCents > 0 ? totals.revenueCents / totals.spendCents : null,
  };
}

function sameFingerprint(existing: { payload?: unknown; metadata?: unknown }, expected: string): boolean {
  const payload = objectValue(existing.payload);
  const metadata = objectValue(existing.metadata);
  return payload.requestFingerprint === expected || metadata.requestFingerprint === expected;
}

export async function createAcquisitionCampaign(userId: number, input: {
  businessId: number;
  name: string;
  channelType: "paid" | "organic";
  objective: string;
  idempotencyKey: string;
  currency?: string;
  budgetCapCents?: number;
  testBudgetCents?: number;
  abTestId?: number;
  attribution?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}) {
  try {
    await requireBusinessAccess(userId, input.businessId);
    const currency = normalizeCurrency(input.currency ?? "USD");
    if (input.channelType === "paid") {
      if (!input.budgetCapCents || !input.testBudgetCents) fail(400, "Paid campaigns require exact budgetCapCents and testBudgetCents");
      if (input.testBudgetCents > input.budgetCapCents) fail(400, "testBudgetCents cannot exceed budgetCapCents");
    } else if (input.budgetCapCents || input.testBudgetCents) {
      fail(400, "Organic campaigns cannot carry paid-media budgets");
    }

    let abTestDbId: number | null = null;
    if (input.abTestId != null) {
      const [test] = await db.select().from(abTestsTable)
        .where(and(eq(abTestsTable.id, input.abTestId), eq(abTestsTable.userId, userId)));
      if (!test) fail(403, "A/B test not found or not owned by caller");
      abTestDbId = test.id;
    }

    const expectedFingerprint = fingerprint({
      name: input.name,
      channelType: input.channelType,
      objective: input.objective,
      currency,
      budgetCapCents: input.budgetCapCents ?? null,
      testBudgetCents: input.testBudgetCents ?? null,
      abTestId: abTestDbId,
      attribution: input.attribution ?? {},
      metadata: input.metadata ?? {},
    });
    const [existing] = await db.select().from(acquisitionCampaigns)
      .where(and(eq(acquisitionCampaigns.businessId, input.businessId), eq(acquisitionCampaigns.idempotencyKey, input.idempotencyKey)));
    if (existing) {
      if (!sameFingerprint(existing, expectedFingerprint)) fail(409, "Campaign idempotency key was already used with different parameters");
      return { duplicate: true, campaign: existing };
    }

    const metadata = { ...(input.metadata ?? {}), requestFingerprint: expectedFingerprint };
    const inserted = await db.insert(acquisitionCampaigns).values({
      campaignId: publicId("acqcmp"),
      userId,
      businessId: input.businessId,
      name: input.name,
      channelType: input.channelType,
      objective: input.objective,
      idempotencyKey: input.idempotencyKey,
      currency,
      budgetCapCents: input.budgetCapCents ?? null,
      testBudgetCents: input.testBudgetCents ?? null,
      abTestDbId,
      attribution: input.attribution ?? {},
      metadata,
    }).onConflictDoNothing().returning();
    let campaign = inserted[0];
    if (!campaign) {
      const [raced] = await db.select().from(acquisitionCampaigns)
        .where(and(eq(acquisitionCampaigns.businessId, input.businessId), eq(acquisitionCampaigns.idempotencyKey, input.idempotencyKey)));
      if (!raced) fail(409, "Campaign insert conflicted without a readable row");
      if (!sameFingerprint(raced, expectedFingerprint)) fail(409, "Campaign idempotency key was already used with different parameters");
      campaign = raced;
      return { duplicate: true, campaign };
    }
    return { duplicate: false, campaign };
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function createAcquisitionMediaJob(userId: number, input: {
  businessId: number;
  campaignId?: string;
  idempotencyKey: string;
  mediaType: "image" | "video" | "copy";
  prompt: string;
}) {
  try {
    await requireBusinessAccess(userId, input.businessId);
    let campaignDbId: number | null = null;
    if (input.campaignId) {
      const [campaign] = await db.select().from(acquisitionCampaigns)
        .where(and(eq(acquisitionCampaigns.campaignId, input.campaignId), eq(acquisitionCampaigns.userId, userId)));
      if (!campaign || campaign.businessId !== input.businessId) fail(404, "Acquisition campaign not found");
      campaignDbId = campaign.id;
    }
    const expectedFingerprint = fingerprint({ campaignDbId, mediaType: input.mediaType, prompt: input.prompt });
    const [existing] = await db.select().from(acquisitionMediaJobs)
      .where(and(eq(acquisitionMediaJobs.businessId, input.businessId), eq(acquisitionMediaJobs.idempotencyKey, input.idempotencyKey)));
    if (existing) {
      if (!sameFingerprint({ payload: existing.result }, expectedFingerprint)) fail(409, "Media job idempotency key was already used with different parameters");
      return { duplicate: true, mediaJob: existing };
    }
    const inserted = await db.insert(acquisitionMediaJobs).values({
      mediaJobId: publicId("acqmed"),
      userId,
      businessId: input.businessId,
      campaignDbId,
      idempotencyKey: input.idempotencyKey,
      mediaType: input.mediaType,
      prompt: input.prompt,
      result: { requestFingerprint: expectedFingerprint },
    }).onConflictDoNothing().returning();
    let mediaJob = inserted[0];
    if (!mediaJob) {
      const [raced] = await db.select().from(acquisitionMediaJobs)
        .where(and(eq(acquisitionMediaJobs.businessId, input.businessId), eq(acquisitionMediaJobs.idempotencyKey, input.idempotencyKey)));
      if (!raced) fail(409, "Media job insert conflicted without a readable row");
      if (!sameFingerprint({ payload: raced.result }, expectedFingerprint)) fail(409, "Media job idempotency key was already used with different parameters");
      mediaJob = raced;
      return { duplicate: true, mediaJob };
    }
    return { duplicate: false, mediaJob };
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function completeAcquisitionMediaJob(userId: number, mediaJobId: string) {
  try {
    return await db.transaction(async (tx) => {
      const rows = await tx.select().from(acquisitionMediaJobs)
        .where(and(eq(acquisitionMediaJobs.mediaJobId, mediaJobId), eq(acquisitionMediaJobs.userId, userId)))
        .for("update");
      const job = rows[0];
      if (!job) fail(404, "Media job not found");
      await requireBusinessAccess(userId, job.businessId);
      if (job.status === "completed") return { duplicate: true, mediaJob: job };
      if (job.status !== "queued") fail(409, `Media job is ${job.status}`);
      const promptHash = sha256(job.prompt).slice(0, 16);
      const result = {
        ...objectValue(job.result),
        provider: "typed_sandbox",
        providerReference: `sandbox-media-${promptHash}`,
        assetUrl: `sandbox://media/${job.mediaJobId}/${promptHash}`,
        renderingHash: promptHash,
        sandboxOnly: true,
      };
      const [updated] = await tx.update(acquisitionMediaJobs).set({
        status: "completed",
        result,
        completedAt: new Date(),
        updatedAt: new Date(),
      }).where(eq(acquisitionMediaJobs.id, job.id)).returning();
      return { duplicate: false, mediaJob: updated };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function createAcquisitionCreative(userId: number, input: {
  businessId: number;
  campaignId: string;
  mediaJobId?: string;
  variantKey: string;
  name: string;
  content: string;
  assetUrl?: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await requireBusinessAccess(userId, input.businessId);
    const [campaign] = await db.select().from(acquisitionCampaigns)
      .where(and(eq(acquisitionCampaigns.campaignId, input.campaignId), eq(acquisitionCampaigns.userId, userId)));
    if (!campaign || campaign.businessId !== input.businessId) fail(404, "Acquisition campaign not found");
    let mediaJobDbId: number | null = null;
    let mediaJob: typeof acquisitionMediaJobs.$inferSelect | null = null;
    if (input.mediaJobId) {
      const [job] = await db.select().from(acquisitionMediaJobs)
        .where(and(eq(acquisitionMediaJobs.mediaJobId, input.mediaJobId), eq(acquisitionMediaJobs.userId, userId)));
      if (!job || job.businessId !== input.businessId) fail(404, "Media job not found");
      if (job.status !== "completed") fail(409, "Media job must be completed before its asset can be attached to a creative");
      if (job.campaignDbId != null && job.campaignDbId !== campaign.id) fail(409, "Media job belongs to a different campaign");
      mediaJobDbId = job.id;
      mediaJob = job;
    }
    const generatedAssetUrl = mediaJob ? String(objectValue(mediaJob.result).assetUrl ?? "") : "";
    const assetUrl = input.assetUrl ?? (generatedAssetUrl || null);
    if (mediaJob && mediaJob.mediaType !== "copy" && input.assetUrl && generatedAssetUrl && input.assetUrl !== generatedAssetUrl) {
      fail(409, "Creative asset URL does not match the completed media job asset");
    }
    const [existing] = await db.select().from(acquisitionCreatives)
      .where(and(eq(acquisitionCreatives.campaignDbId, campaign.id), eq(acquisitionCreatives.variantKey, input.variantKey)));
    if (existing) {
      const sameCreative = existing.mediaJobDbId === mediaJobDbId
        && existing.name === input.name
        && existing.content === input.content
        && (existing.assetUrl ?? null) === (assetUrl ?? null);
      if (!sameCreative) fail(409, "Creative variant key already exists for this campaign");
      return { duplicate: true, creative: existing };
    }
    const inserted = await db.insert(acquisitionCreatives).values({
      creativeId: publicId("acqcrt"),
      userId,
      businessId: input.businessId,
      campaignDbId: campaign.id,
      mediaJobDbId,
      variantKey: input.variantKey,
      name: input.name,
      content: input.content,
      assetUrl: assetUrl ?? null,
      metadata: input.metadata ?? {},
    }).onConflictDoNothing().returning();
    let creative = inserted[0];
    if (!creative) {
      const [raced] = await db.select().from(acquisitionCreatives)
        .where(and(eq(acquisitionCreatives.campaignDbId, campaign.id), eq(acquisitionCreatives.variantKey, input.variantKey)));
      if (!raced) fail(409, "Creative insert conflicted without a readable row");
      const sameCreative = raced.mediaJobDbId === mediaJobDbId
        && raced.name === input.name
        && raced.content === input.content
        && (raced.assetUrl ?? null) === (assetUrl ?? null);
      if (!sameCreative) fail(409, "Creative variant key already exists for this campaign");
      creative = raced;
      return { duplicate: true, creative };
    }
    return { duplicate: false, creative };
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function prepareAcquisitionCampaign(userId: number, campaignId: string) {
  try {
    return await db.transaction(async (tx) => {
      const campaign = await lockCampaign(tx, userId, campaignId);
      await requireBusinessAccess(userId, campaign.businessId);
      if (!["draft", "ready"].includes(campaign.status)) fail(409, `Campaign cannot be prepared from ${campaign.status}`);
      const creatives = await tx.select().from(acquisitionCreatives).where(eq(acquisitionCreatives.campaignDbId, campaign.id));
      const readyCreatives = creatives.filter((creative: any) => creative.status === "ready");
      if (!readyCreatives.length) fail(409, "Campaign requires at least one ready creative");
      if (campaign.channelType === "paid" && (!campaign.budgetCapCents || !campaign.testBudgetCents)) {
        fail(409, "Paid campaign is missing exact budget caps");
      }
      const [updated] = await tx.update(acquisitionCampaigns).set({ status: "ready", updatedAt: new Date() })
        .where(eq(acquisitionCampaigns.id, campaign.id)).returning();
      return { campaign: updated, creativeCount: readyCreatives.length, ready: true };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function authorizeAcquisitionBudget(userId: number, campaignId: string, input: {
  idempotencyKey: string;
  maxAmountCents: number;
  scope?: "test" | "campaign";
  ownerNote?: string;
}) {
  try {
    return await db.transaction(async (tx) => {
      const campaign = await lockCampaign(tx, userId, campaignId);
      await requireBusinessAccess(userId, campaign.businessId);
      if (campaign.channelType !== "paid") fail(409, "Organic campaigns cannot receive paid-media budget authorization");
      const scope = input.scope ?? "test";
      const cap = scope === "test" ? campaign.testBudgetCents : campaign.budgetCapCents;
      if (!cap || input.maxAmountCents > cap) fail(409, `Authorization exceeds the ${scope} budget cap`);
      const expectedFingerprint = fingerprint({ campaignId: campaign.campaignId, scope, maxAmountCents: input.maxAmountCents, ownerNote: input.ownerNote ?? null });
      const [existing] = await tx.select().from(acquisitionBudgetAuthorizations)
        .where(and(eq(acquisitionBudgetAuthorizations.businessId, campaign.businessId), eq(acquisitionBudgetAuthorizations.idempotencyKey, input.idempotencyKey)));
      if (existing) {
        if (existing.campaignDbId !== campaign.id || fingerprint({ campaignId: campaign.campaignId, scope: existing.scope, maxAmountCents: existing.maxAmountCents, ownerNote: existing.ownerNote ?? null }) !== expectedFingerprint) {
          fail(409, "Budget authorization idempotency key was already used with different parameters");
        }
        return { duplicate: true, authorization: existing };
      }
      const active = await tx.select().from(acquisitionBudgetAuthorizations)
        .where(and(eq(acquisitionBudgetAuthorizations.campaignDbId, campaign.id), eq(acquisitionBudgetAuthorizations.status, "active")));
      if (active.length) fail(409, "Campaign already has an active budget authorization");
      const [authorization] = await tx.insert(acquisitionBudgetAuthorizations).values({
        authorizationId: publicId("acqauth"),
        userId,
        businessId: campaign.businessId,
        campaignDbId: campaign.id,
        idempotencyKey: input.idempotencyKey,
        scope,
        maxAmountCents: input.maxAmountCents,
        currency: campaign.currency,
        ownerNote: input.ownerNote ?? null,
      }).returning();
      return { duplicate: false, authorization };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function revokeAcquisitionBudgetAuthorization(userId: number, authorizationId: string) {
  try {
    return await db.transaction(async (tx) => {
      const rows = await tx.select().from(acquisitionBudgetAuthorizations)
        .where(and(eq(acquisitionBudgetAuthorizations.authorizationId, authorizationId), eq(acquisitionBudgetAuthorizations.userId, userId)))
        .for("update");
      const authorization = rows[0];
      if (!authorization) fail(404, "Budget authorization not found");
      await requireBusinessAccess(userId, authorization.businessId);
      if (authorization.status === "revoked") return { duplicate: true, authorization };
      if (authorization.status !== "active") fail(409, `Budget authorization is already ${authorization.status}`);
      const [updated] = await tx.update(acquisitionBudgetAuthorizations).set({
        status: "revoked",
        revokedAt: new Date(),
        updatedAt: new Date(),
      }).where(eq(acquisitionBudgetAuthorizations.id, authorization.id)).returning();
      const campaignRows = await tx.select().from(acquisitionCampaigns)
        .where(eq(acquisitionCampaigns.id, authorization.campaignDbId))
        .for("update");
      let campaign = campaignRows[0];
      if (campaign?.status === "active") {
        const paused = await tx.update(acquisitionCampaigns).set({ status: "paused", pausedAt: new Date(), updatedAt: new Date() })
          .where(eq(acquisitionCampaigns.id, campaign.id)).returning();
        campaign = paused[0] ?? campaign;
      }
      return { duplicate: false, authorization: updated, campaign };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function executeAcquisitionTest(userId: number, campaignId: string, input: {
  executionKey: string;
  plannedSpendCents: number;
}) {
  try {
    return await db.transaction(async (tx) => {
      const campaign = await lockCampaign(tx, userId, campaignId);
      await requireBusinessAccess(userId, campaign.businessId);
      if (campaign.channelType !== "paid") fail(409, "Organic campaigns cannot execute paid advertising");
      const metadata = objectValue(campaign.metadata);
      if (metadata.executionKey === input.executionKey) {
        const expectedFingerprint = fingerprint({ executionKey: input.executionKey, plannedSpendCents: input.plannedSpendCents });
        if (metadata.executionFingerprint !== expectedFingerprint) fail(409, "Execution key was already used with different parameters");
        return { duplicate: true, campaign, provider: { mode: "typed_sandbox", campaignRef: campaign.providerCampaignRef }, sandboxOnly: true };
      }
      if (campaign.status !== "ready") fail(409, `Campaign cannot execute from ${campaign.status}`);
      const creatives = await tx.select().from(acquisitionCreatives)
        .where(and(eq(acquisitionCreatives.campaignDbId, campaign.id), eq(acquisitionCreatives.status, "ready")));
      if (!creatives.length) fail(409, "Campaign requires at least one ready creative before execution");
      const authRows = await tx.select().from(acquisitionBudgetAuthorizations)
        .where(and(eq(acquisitionBudgetAuthorizations.campaignDbId, campaign.id), eq(acquisitionBudgetAuthorizations.status, "active")))
        .for("update");
      const authorization = authRows[0];
      if (!authorization) fail(409, "Paid execution requires an active owner-scoped budget authorization");
      if (authorization.consumedCents + input.plannedSpendCents > authorization.maxAmountCents) {
        fail(409, "Planned spend exceeds the remaining authorized budget");
      }
      const executionCapCents = authorization.scope === "test" ? campaign.testBudgetCents : campaign.budgetCapCents;
      if (campaign.spentCents + input.plannedSpendCents > (executionCapCents ?? 0)) {
        fail(409, `Planned spend exceeds the campaign ${authorization.scope} budget cap`);
      }
      const providerCampaignRef = `sandbox-campaign-${sha256(`${campaign.campaignId}:${input.executionKey}`).slice(0, 20)}`;
      const nextMetadata = {
        ...metadata,
        executionKey: input.executionKey,
        executionFingerprint: fingerprint({ executionKey: input.executionKey, plannedSpendCents: input.plannedSpendCents }),
        plannedSpendCents: input.plannedSpendCents,
      };
      const [updated] = await tx.update(acquisitionCampaigns).set({
        status: "active",
        providerCampaignRef,
        metadata: nextMetadata,
        startedAt: campaign.startedAt ?? new Date(),
        pausedAt: null,
        updatedAt: new Date(),
      }).where(eq(acquisitionCampaigns.id, campaign.id)).returning();
      return {
        duplicate: false,
        campaign: updated,
        authorization,
        creatives: creatives.length,
        provider: { mode: "typed_sandbox", campaignRef: providerCampaignRef, sandboxOnly: true },
        budget: {
          authorizedCents: authorization.maxAmountCents,
          consumedCents: authorization.consumedCents,
          plannedSpendCents: input.plannedSpendCents,
          remainingBeforeImportCents: authorization.maxAmountCents - authorization.consumedCents,
        },
      };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function pauseAcquisitionCampaign(userId: number, campaignId: string) {
  try {
    return await db.transaction(async (tx) => {
      const campaign = await lockCampaign(tx, userId, campaignId);
      await requireBusinessAccess(userId, campaign.businessId);
      if (campaign.status === "paused") return { duplicate: true, campaign };
      if (!["ready", "active"].includes(campaign.status)) fail(409, `Campaign cannot pause from ${campaign.status}`);
      const [updated] = await tx.update(acquisitionCampaigns).set({ status: "paused", pausedAt: new Date(), updatedAt: new Date() })
        .where(eq(acquisitionCampaigns.id, campaign.id)).returning();
      return { duplicate: false, campaign: updated };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function importAcquisitionResults(userId: number, input: {
  businessId: number;
  campaignId: string;
  importKey: string;
  creativeId?: string;
  postId?: string;
  occurredAt?: Date | string;
  impressions?: number;
  clicks?: number;
  conversions?: number;
  revenueCents?: number;
  spendCents?: number;
  currency?: string;
  attribution?: Record<string, unknown>;
}) {
  try {
    const occurredAt = occurredDate(input.occurredAt);
    return await db.transaction(async (tx) => {
      const campaign = await lockCampaign(tx, userId, input.campaignId);
      if (campaign.businessId !== input.businessId) fail(404, "Acquisition campaign not found");
      await requireBusinessAccess(userId, campaign.businessId);
      if (!["active", "paused", "ready"].includes(campaign.status)) fail(409, `Campaign cannot import results from ${campaign.status}`);
      if (campaign.channelType === "paid" && !["active", "paused"].includes(campaign.status)) fail(409, "Paid campaign results require prior bounded execution");
      const currency = normalizeCurrency(input.currency ?? campaign.currency);
      if (currency !== campaign.currency) fail(409, "Result currency does not match the campaign currency");
      const counts = {
        impressions: input.impressions ?? 0,
        clicks: input.clicks ?? 0,
        conversions: input.conversions ?? 0,
        revenueCents: input.revenueCents ?? 0,
        spendCents: input.spendCents ?? 0,
      };
      if (campaign.channelType === "organic" && counts.spendCents !== 0) fail(409, "Organic publishing cannot import paid-media spend");
      if (counts.conversions === 0 && counts.revenueCents > 0) fail(400, "Conversion revenue requires at least one conversion");
      let creativeDbId: number | null = null;
      if (input.creativeId) {
        const [creative] = await tx.select().from(acquisitionCreatives)
          .where(and(eq(acquisitionCreatives.creativeId, input.creativeId), eq(acquisitionCreatives.userId, userId)));
        if (!creative || creative.campaignDbId !== campaign.id) fail(404, "Creative not found for this campaign");
        creativeDbId = creative.id;
      }
      let postDbId: number | null = null;
      if (input.postId) {
        const [post] = await tx.select().from(acquisitionPosts)
          .where(and(eq(acquisitionPosts.postId, input.postId), eq(acquisitionPosts.userId, userId)));
        if (!post || post.campaignDbId !== campaign.id) fail(404, "Acquisition post not found for this campaign");
        postDbId = post.id;
      }

      const importFingerprint = fingerprint({ ...counts, campaignId: campaign.campaignId, creativeDbId, postDbId, occurredAt: occurredAt.toISOString(), attribution: input.attribution ?? {} });
      const [existingImport] = await tx.select().from(acquisitionEvents)
        .where(and(eq(acquisitionEvents.businessId, campaign.businessId), eq(acquisitionEvents.eventKey, input.importKey)));
      if (existingImport) {
        const payload = objectValue(existingImport.payload);
        if (payload.requestFingerprint !== importFingerprint) fail(409, "Result import key was already used with different results");
        return { duplicate: true, campaign, metrics: await campaignMetrics(campaign.id, tx) };
      }

      let receipt: any = null;
      let authorization: any = null;
      if (counts.spendCents > 0) {
        const authRows = await tx.select().from(acquisitionBudgetAuthorizations)
          .where(and(eq(acquisitionBudgetAuthorizations.campaignDbId, campaign.id), eq(acquisitionBudgetAuthorizations.status, "active")))
          .for("update");
        authorization = authRows[0];
        if (!authorization) fail(409, "Spend cannot be imported without an active scoped budget authorization");
        if (authorization.consumedCents + counts.spendCents > authorization.maxAmountCents) {
          fail(409, "Spend import would exceed the scoped authorized budget");
        }
        const spendCapCents = authorization.scope === "test" ? campaign.testBudgetCents : campaign.budgetCapCents;
        if (campaign.spentCents + counts.spendCents > (spendCapCents ?? 0)) {
          fail(409, `Spend import would exceed the campaign ${authorization.scope} budget cap`);
        }
        const providerReference = `sandbox-spend-${sha256(input.importKey).slice(0, 24)}`;
        const receiptRows = await tx.insert(acquisitionReceipts).values({
          receiptId: publicId("acqrcp"),
          userId,
          businessId: campaign.businessId,
          campaignDbId: campaign.id,
          authorizationDbId: authorization.id,
          receiptKey: `${input.importKey}:spend`,
          receiptType: "spend",
          amountCents: counts.spendCents,
          currency,
          providerReference,
          occurredAt,
          metadata: { importKey: input.importKey, sandboxOnly: true },
        }).returning();
        receipt = receiptRows[0];
        const consumed = authorization.consumedCents + counts.spendCents;
        const spent = campaign.spentCents + counts.spendCents;
        const exhausted = consumed >= authorization.maxAmountCents;
        await tx.update(acquisitionBudgetAuthorizations).set({
          consumedCents: consumed,
          status: exhausted ? "exhausted" : "active",
          updatedAt: new Date(),
        }).where(eq(acquisitionBudgetAuthorizations.id, authorization.id));
        await tx.update(acquisitionCampaigns).set({
          spentCents: spent,
          status: exhausted ? "paused" : campaign.status,
          pausedAt: exhausted ? new Date() : campaign.pausedAt,
          updatedAt: new Date(),
        }).where(eq(acquisitionCampaigns.id, campaign.id));
      }

      await tx.insert(acquisitionEvents).values({
        userId,
        businessId: campaign.businessId,
        campaignDbId: campaign.id,
        creativeDbId,
        postDbId,
        eventKey: input.importKey,
        eventType: "import",
        quantity: 1,
        occurredAt,
        attribution: { ...objectValue(campaign.attribution), ...(input.attribution ?? {}) },
        payload: { requestFingerprint: importFingerprint, ...counts, sandboxOnly: true },
      });
      const metricRows = [
        { suffix: "impressions", type: "impression", quantity: counts.impressions, valueCents: null },
        { suffix: "clicks", type: "click", quantity: counts.clicks, valueCents: null },
        { suffix: "conversions", type: "conversion", quantity: counts.conversions, valueCents: counts.revenueCents },
      ].filter((row) => row.quantity > 0);
      for (const metric of metricRows) {
        await tx.insert(acquisitionEvents).values({
          userId,
          businessId: campaign.businessId,
          campaignDbId: campaign.id,
          creativeDbId,
          postDbId,
          eventKey: `${input.importKey}:${metric.suffix}`,
          eventType: metric.type,
          quantity: metric.quantity,
          valueCents: metric.valueCents,
          currency,
          occurredAt,
          attribution: { ...objectValue(campaign.attribution), ...(input.attribution ?? {}) },
          payload: { importKey: input.importKey },
        });
      }
      return {
        duplicate: false,
        campaign: (await tx.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, campaign.id)))[0],
        receipt,
        metrics: await campaignMetrics(campaign.id, tx),
      };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function scheduleAcquisitionPost(userId: number, input: {
  businessId: number;
  campaignId: string;
  creativeId?: string;
  idempotencyKey: string;
  platform: string;
  content?: string;
  scheduledAt: Date | string;
  linkUrl?: string | null;
  draftOnly?: boolean;
}) {
  try {
    const scheduledAt = occurredDate(input.scheduledAt);
    return await db.transaction(async (tx) => {
      const campaign = await lockCampaign(tx, userId, input.campaignId);
      if (campaign.businessId !== input.businessId) fail(404, "Acquisition campaign not found");
      await requireBusinessAccess(userId, campaign.businessId);
      if (campaign.channelType !== "organic") fail(409, "Paid advertising campaigns cannot create organic publishing posts");
      let creative: any = null;
      if (input.creativeId) {
        const rows = await tx.select().from(acquisitionCreatives)
          .where(and(eq(acquisitionCreatives.creativeId, input.creativeId), eq(acquisitionCreatives.userId, userId)));
        creative = rows[0];
        if (!creative || creative.campaignDbId !== campaign.id) fail(404, "Creative not found for this campaign");
      }
      const content = input.content ?? creative?.content;
      if (!content) fail(400, "Post content or a creative is required");
      const expectedFingerprint = fingerprint({ campaignId: campaign.campaignId, creativeId: input.creativeId ?? null, platform: input.platform, content, scheduledAt: scheduledAt.toISOString(), linkUrl: input.linkUrl ?? null, ...(input.draftOnly === true ? { draftOnly: true } : {}) });
      const [existing] = await tx.select().from(acquisitionPosts)
        .where(and(eq(acquisitionPosts.businessId, campaign.businessId), eq(acquisitionPosts.idempotencyKey, input.idempotencyKey)));
      if (existing) {
        if (!sameFingerprint(existing, expectedFingerprint)) fail(409, "Post idempotency key was already used with different parameters");
        return { duplicate: true, post: existing };
      }
      let social: any = null;
      if (input.draftOnly !== true) {
        const socialRows = await tx.insert(scheduledPostsTable).values({
          userId,
          systemInstanceId: null,
          platform: input.platform,
          content,
          mediaUrls: creative?.assetUrl ? [creative.assetUrl] : [],
          linkUrl: input.linkUrl ?? null,
          scheduledAt,
          ownerScheduled: false,
          status: "scheduled",
        }).returning();
        social = socialRows[0] ?? null;
      }
      const postRows = await tx.insert(acquisitionPosts).values({
        postId: publicId("acqpost"),
        userId,
        businessId: campaign.businessId,
        campaignDbId: campaign.id,
        creativeDbId: creative?.id ?? null,
        scheduledPostDbId: social?.id ?? null,
        idempotencyKey: input.idempotencyKey,
        platform: input.platform,
        content,
        status: input.draftOnly === true ? "draft" : "scheduled",
        scheduledAt,
        metadata: {
          requestFingerprint: expectedFingerprint,
          draftOnly: input.draftOnly === true,
          publishableSchedulerRowCreated: input.draftOnly !== true,
        },
      }).returning();
      return { duplicate: false, post: postRows[0], scheduledPost: social };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function publishAcquisitionPost(userId: number, postId: string, input: {
  platformPostId: string;
  publishedUrl?: string;
  occurredAt?: Date | string;
}) {
  try {
    const occurredAt = occurredDate(input.occurredAt);
    return await db.transaction(async (tx) => {
      const rows = await tx.select().from(acquisitionPosts)
        .where(and(eq(acquisitionPosts.postId, postId), eq(acquisitionPosts.userId, userId)))
        .for("update");
      const post = rows[0];
      if (!post) fail(404, "Acquisition post not found");
      await requireBusinessAccess(userId, post.businessId);
      const campaignRows = await tx.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, post.campaignDbId));
      if (campaignRows[0]?.channelType !== "organic") fail(409, "Only organic acquisition posts can be published through social publishing");
      if (post.status === "published") {
        if (post.platformPostId !== input.platformPostId) fail(409, "Post is already published with a different platform post id");
        if ((post.publishedUrl ?? null) !== (input.publishedUrl ?? null) || post.publishedAt?.getTime() !== occurredAt.getTime()) {
          fail(409, "Post is already published with different publish result parameters");
        }
        return { duplicate: true, post };
      }
      if (post.status !== "scheduled") fail(409, `Post cannot publish from ${post.status}`);
      if (post.scheduledAt.getTime() > occurredAt.getTime()) fail(409, "Post cannot be published before its scheduled time");
      const [updated] = await tx.update(acquisitionPosts).set({
        status: "published",
        platformPostId: input.platformPostId,
        publishedUrl: input.publishedUrl ?? null,
        publishedAt: occurredAt,
        updatedAt: new Date(),
      }).where(eq(acquisitionPosts.id, post.id)).returning();
      if (post.scheduledPostDbId) {
        await tx.update(scheduledPostsTable).set({
          status: "published",
          platformPostId: input.platformPostId,
          publishedUrl: input.publishedUrl ?? null,
          publishedAt: occurredAt,
          updatedAt: new Date(),
        }).where(eq(scheduledPostsTable.id, post.scheduledPostDbId));
      }
      return { duplicate: false, post: updated };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function getAcquisitionCampaignDetail(userId: number, campaignId: string) {
  try {
    const [campaign] = await db.select().from(acquisitionCampaigns)
      .where(and(eq(acquisitionCampaigns.campaignId, campaignId), eq(acquisitionCampaigns.userId, userId)));
    if (!campaign) fail(404, "Acquisition campaign not found");
    await requireBusinessAccess(userId, campaign.businessId);
    const [creatives, mediaJobs, authorizations, receipts, posts, actions] = await Promise.all([
      db.select().from(acquisitionCreatives).where(eq(acquisitionCreatives.campaignDbId, campaign.id)),
      db.select().from(acquisitionMediaJobs).where(eq(acquisitionMediaJobs.campaignDbId, campaign.id)),
      db.select().from(acquisitionBudgetAuthorizations).where(eq(acquisitionBudgetAuthorizations.campaignDbId, campaign.id)),
      db.select().from(acquisitionReceipts).where(eq(acquisitionReceipts.campaignDbId, campaign.id)),
      db.select().from(acquisitionPosts).where(eq(acquisitionPosts.campaignDbId, campaign.id)),
      db.select().from(acquisitionActions).where(eq(acquisitionActions.campaignDbId, campaign.id)),
    ]);
    return { campaign, creatives, mediaJobs, authorizations, receipts, posts, actions, metrics: await campaignMetrics(campaign.id) };
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function evaluateAcquisitionCampaign(userId: number, campaignId: string, input: { minVisits?: number }) {
  try {
    const [campaign] = await db.select().from(acquisitionCampaigns)
      .where(and(eq(acquisitionCampaigns.campaignId, campaignId), eq(acquisitionCampaigns.userId, userId)));
    if (!campaign) fail(404, "Acquisition campaign not found");
    await requireBusinessAccess(userId, campaign.businessId);
    if (!campaign.abTestDbId) fail(409, "Campaign is not linked to an A/B test");
    const [test] = await db.select().from(abTestsTable)
      .where(and(eq(abTestsTable.id, campaign.abTestDbId), eq(abTestsTable.userId, userId)));
    if (!test) fail(404, "Linked A/B test not found");
    const variants = await db.select().from(abVariantsTable).where(eq(abVariantsTable.testId, test.id)).orderBy(abVariantsTable.id);
    const minVisits = input.minVisits ?? 1;
    const ranked = variants
      .map((variant) => ({ ...variant, rate: variant.visits > 0 ? variant.conversions / variant.visits : 0 }))
      .filter((variant) => variant.visits >= minVisits)
      .sort((a, b) => b.rate - a.rate || a.id - b.id);
    if (!ranked.length) {
      return { actionable: false, reason: `No variant has at least ${minVisits} visits`, campaign, evidence: { variants } };
    }
    const winner = ranked[0]!;
    const tied = ranked[1] && ranked[1].rate === winner.rate;
    if (tied) {
      return { actionable: false, reason: "Top variants are tied", campaign, evidence: { variants: ranked.map(({ id, name, visits, conversions, rate }) => ({ id, name, visits, conversions, rate })) } };
    }

    const deterministicActionId = `acqact-${sha256(`${campaign.campaignId}:${test.id}:${winner.id}`).slice(0, 32)}`;
    const [existingAction] = await db.select().from(acquisitionActions).where(eq(acquisitionActions.actionId, deterministicActionId));
    if (existingAction) return { duplicate: true, actionable: true, action: existingAction, winner, evidence: objectValue(existingAction.evidence) };

    const config = objectValue(test.config);
    const landingPageId = Number(config.landingPageId);
    const promotableLandingPage = test.type === "landing_page" && Number.isInteger(landingPageId);

    return await db.transaction(async (tx) => {
      // Serialize concurrent evaluations for one campaign so the deterministic
      // action/approval pair is created exactly once.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('acquisition_evaluate'), ${campaign.id})`);
      const [lockedExistingAction] = await tx.select().from(acquisitionActions).where(eq(acquisitionActions.actionId, deterministicActionId));
      if (lockedExistingAction) {
        return { duplicate: true, actionable: true, action: lockedExistingAction, winner, evidence: objectValue(lockedExistingAction.evidence) };
      }

      if (!promotableLandingPage) {
        const actionRows = await tx.insert(acquisitionActions).values({
          actionId: deterministicActionId,
          userId,
          businessId: campaign.businessId,
          campaignDbId: campaign.id,
          abTestDbId: test.id,
          actionType: "review_ab_winner",
          status: "proposed",
          evidence: { winnerVariantId: winner.id, winnerName: winner.name, rate: winner.rate, visits: winner.visits, conversions: winner.conversions },
        }).returning();
        return { actionable: true, action: actionRows[0], winner, approval: null, evidence: objectValue(actionRows[0]!.evidence) };
      }

      const approvalRows = await tx.insert(pendingApprovalsTable).values({
        businessId: campaign.businessId,
        userId,
        category: "autoFixHighRisk",
        riskLevel: "high",
        title: `Promote A/B winner for ${campaign.name}`,
        description: `Variant "${winner.name}" has the strongest measured conversion rate and is ready for owner-authorized promotion.`,
        payload: {
          action: "promote_ab_variant",
          landingPageId,
          winnerHtml: winner.contentRef,
          systemInstanceId: test.systemInstanceId,
          winnerName: winner.name,
          acquisitionCampaignId: campaign.campaignId,
          abTestId: test.id,
          winnerVariantId: winner.id,
        },
      }).returning();
      const approval = approvalRows[0]!;
      const actionRows = await tx.insert(acquisitionActions).values({
        actionId: deterministicActionId,
        userId,
        businessId: campaign.businessId,
        campaignDbId: campaign.id,
        abTestDbId: test.id,
        approvalDbId: approval.id,
        actionType: "promote_ab_winner",
        status: "waiting_owner",
        evidence: {
          winnerVariantId: winner.id,
          winnerName: winner.name,
          rate: winner.rate,
          visits: winner.visits,
          conversions: winner.conversions,
          variants: ranked.map(({ id, name, visits, conversions, rate }) => ({ id, name, visits, conversions, rate })),
        },
      }).returning();
      return { actionable: true, action: actionRows[0], approval, winner, evidence: objectValue(actionRows[0]!.evidence) };
    });
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}

export async function reconcileAcquisitionAction(userId: number, actionId: string) {
  try {
    const [action] = await db.select().from(acquisitionActions)
      .where(and(eq(acquisitionActions.actionId, actionId), eq(acquisitionActions.userId, userId)));
    if (!action) fail(404, "Acquisition action not found");
    await requireBusinessAccess(userId, action.businessId);
    if (!action.approvalDbId) return { action, approval: null };
    const [approval] = await db.select().from(pendingApprovalsTable)
      .where(and(eq(pendingApprovalsTable.id, action.approvalDbId), eq(pendingApprovalsTable.userId, userId)));
    if (!approval) fail(404, "Linked approval not found");
    let status = action.status;
    if (approval.status === "rejected") status = "rejected";
    else if (approval.status === "approved" && approval.executedAt) status = "executed";
    else if (approval.status === "approved") status = "approved";
    else status = "waiting_owner";
    const [updated] = await db.update(acquisitionActions).set({
      status,
      executedAt: approval.executedAt ?? action.executedAt,
      updatedAt: new Date(),
    }).where(eq(acquisitionActions.id, action.id)).returning();
    return { action: updated, approval };
  } catch (error) {
    return serviceError(error) ?? Promise.reject(error);
  }
}
