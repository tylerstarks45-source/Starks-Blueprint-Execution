import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  authorizeAcquisitionBudget,
  completeAcquisitionMediaJob,
  createAcquisitionCampaign,
  createAcquisitionCreative,
  createAcquisitionMediaJob,
  evaluateAcquisitionCampaign,
  executeAcquisitionTest,
  getAcquisitionCampaignDetail,
  importAcquisitionResults,
  pauseAcquisitionCampaign,
  prepareAcquisitionCampaign,
  publishAcquisitionPost,
  reconcileAcquisitionAction,
  revokeAcquisitionBudgetAuthorization,
  scheduleAcquisitionPost,
} from "../lib/acquisition-lifecycle";

const router: IRouter = Router();
const currencySchema = z.string().trim().regex(/^[A-Za-z]{3}$/, "currency must be a three-letter ISO code");
const dateSchema = z.coerce.date();

const campaignSchema = z.object({
  businessId: z.number().int().positive(),
  name: z.string().trim().min(2).max(200),
  channelType: z.enum(["paid", "organic"]),
  objective: z.string().trim().min(2).max(500),
  idempotencyKey: z.string().trim().min(4).max(200),
  currency: currencySchema.optional(),
  budgetCapCents: z.number().int().positive().max(1_000_000_000).optional(),
  testBudgetCents: z.number().int().positive().max(1_000_000_000).optional(),
  abTestId: z.number().int().positive().optional(),
  attribution: z.record(z.string(), z.unknown()).default({}),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const mediaJobSchema = z.object({
  businessId: z.number().int().positive(),
  campaignId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  mediaType: z.enum(["image", "video", "copy"]),
  prompt: z.string().trim().min(2).max(8000),
});

const creativeSchema = z.object({
  businessId: z.number().int().positive(),
  campaignId: z.string().trim().min(1).max(200),
  mediaJobId: z.string().trim().min(1).max(200).optional(),
  variantKey: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(20000),
  assetUrl: z.string().trim().max(2000).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const authorizationSchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(200),
  maxAmountCents: z.number().int().positive().max(1_000_000_000),
  scope: z.enum(["test", "campaign"]).optional(),
  ownerNote: z.string().trim().max(500).optional(),
});

const executeSchema = z.object({
  executionKey: z.string().trim().min(4).max(200),
  plannedSpendCents: z.number().int().positive().max(1_000_000_000),
});

const importSchema = z.object({
  businessId: z.number().int().positive(),
  campaignId: z.string().trim().min(1).max(200),
  importKey: z.string().trim().min(4).max(200),
  creativeId: z.string().trim().min(1).max(200).optional(),
  postId: z.string().trim().min(1).max(200).optional(),
  occurredAt: dateSchema.optional(),
  impressions: z.number().int().min(0).max(1_000_000_000).optional(),
  clicks: z.number().int().min(0).max(1_000_000_000).optional(),
  conversions: z.number().int().min(0).max(1_000_000_000).optional(),
  revenueCents: z.number().int().min(0).max(1_000_000_000).optional(),
  spendCents: z.number().int().min(0).max(1_000_000_000).optional(),
  currency: currencySchema.optional(),
  attribution: z.record(z.string(), z.unknown()).default({}),
});

const postSchema = z.object({
  businessId: z.number().int().positive(),
  campaignId: z.string().trim().min(1).max(200),
  creativeId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  platform: z.enum(["twitter", "linkedin", "instagram", "tiktok", "facebook"]),
  content: z.string().trim().min(1).max(10000).optional(),
  scheduledAt: dateSchema,
  linkUrl: z.string().url().max(2000).nullable().optional(),
});

const publishSchema = z.object({
  platformPostId: z.string().trim().min(1).max(240),
  publishedUrl: z.string().url().max(2000).optional(),
  occurredAt: dateSchema.optional(),
});

const evaluateSchema = z.object({
  minVisits: z.number().int().min(1).max(1_000_000).optional(),
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, res: import("express").Response): T | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return null;
  }
  return parsed.data;
}

function sendServiceError(res: import("express").Response, result: unknown): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? 400).json({ error: row.error });
    return true;
  }
  return false;
}

router.post("/acquisition/campaigns", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(campaignSchema, req.body, res);
  if (!input) return;
  const result = await createAcquisitionCampaign(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/acquisition/media-jobs", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(mediaJobSchema, req.body, res);
  if (!input) return;
  const result = await createAcquisitionMediaJob(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/acquisition/media-jobs/:mediaJobId/complete", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await completeAcquisitionMediaJob(userId, req.params.mediaJobId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/creatives", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(creativeSchema, req.body, res);
  if (!input) return;
  const result = await createAcquisitionCreative(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/acquisition/campaigns/:campaignId/prepare", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await prepareAcquisitionCampaign(userId, req.params.campaignId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/campaigns/:campaignId/budget-authorizations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(authorizationSchema, req.body, res);
  if (!input) return;
  const result = await authorizeAcquisitionBudget(userId, req.params.campaignId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/acquisition/budget-authorizations/:authorizationId/revoke", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await revokeAcquisitionBudgetAuthorization(userId, req.params.authorizationId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/campaigns/:campaignId/execute-test", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(executeSchema, req.body, res);
  if (!input) return;
  const result = await executeAcquisitionTest(userId, req.params.campaignId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/campaigns/:campaignId/pause", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await pauseAcquisitionCampaign(userId, req.params.campaignId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/results/import", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(importSchema, req.body, res);
  if (!input) return;
  const result = await importAcquisitionResults(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/acquisition/posts", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(postSchema, req.body, res);
  if (!input) return;
  const result = await scheduleAcquisitionPost(userId, input);
  if (sendServiceError(res, result)) return;
  res.status(result && typeof result === "object" && "duplicate" in result && result.duplicate ? 200 : 201).json(serialize(result));
});

router.post("/acquisition/posts/:postId/publish", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(publishSchema, req.body, res);
  if (!input) return;
  const result = await publishAcquisitionPost(userId, req.params.postId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.get("/acquisition/campaigns/:campaignId", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await getAcquisitionCampaignDetail(userId, req.params.campaignId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/campaigns/:campaignId/evaluate", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(evaluateSchema, req.body, res);
  if (!input) return;
  const result = await evaluateAcquisitionCampaign(userId, req.params.campaignId, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/acquisition/actions/:actionId/reconcile", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await reconcileAcquisitionAction(userId, req.params.actionId);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

export default router;
