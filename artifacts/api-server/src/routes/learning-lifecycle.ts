import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  activateLearningPackageVersion,
  compileLearningPackage,
  createLearningDecision,
  createLearningPackageVersion,
  createLearningResearchCycle,
  evaluateLearningPackageVersion,
  executeLearningPackage,
  getLearningPackageDetail,
  listLearningResearchCycles,
  rollbackLearningPackage,
  runDueLearningResearchCycles,
} from "../lib/learning-lifecycle";

const router: IRouter = Router();
const jsonObject = z.record(z.string(), z.unknown());
const stepSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,80}$/),
  title: z.string().trim().min(2).max(240).optional(),
  required: z.boolean().optional(),
  capability: z.string().trim().min(2).max(160).optional(),
  evidenceRefs: z.array(z.string().trim().min(2).max(240)).max(30).optional(),
  verificationStatus: z.enum(["verified", "unverified"]).optional(),
});

const compileSchema = z.object({
  businessId: z.number().int().positive(),
  workflowId: z.string().trim().min(1).max(240),
  name: z.string().trim().min(2).max(240),
  packageType: z.enum(["procedural", "capability"]).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
});

const versionSchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(200),
  changeSummary: z.string().trim().max(1000).optional(),
  addSteps: z.array(stepSchema).max(30).optional(),
  removeStepKeys: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]{1,80}$/)).max(30).optional(),
  breakStepKeys: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]{1,80}$/)).max(30).optional(),
});

const evaluationSchema = z.object({
  scenarioKey: z.string().trim().min(2).max(160),
  requiredStepKeys: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]{1,80}$/)).min(1).max(40).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
});

const rollbackSchema = z.object({
  reason: z.string().trim().min(2).max(1000),
  targetVersion: z.number().int().positive().optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
});

const decisionSchema = z.object({
  decisionType: z.string().trim().min(2).max(120),
  subject: z.string().trim().min(2).max(500),
  context: jsonObject.default({}),
  idempotencyKey: z.string().trim().min(4).max(200),
});

const executeSchema = z.object({
  workflowId: z.string().trim().min(1).max(240).optional(),
  role: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(2).max(240),
  instructions: z.string().trim().min(2).max(4000),
  context: jsonObject.default({}),
  ownerApprovalRequired: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
});

const researchCycleSchema = z.object({
  businessId: z.number().int().positive(),
  topic: z.string().trim().min(2).max(500),
  cadence: z.enum(["daily", "weekly", "monthly"]),
  idempotencyKey: z.string().trim().min(4).max(200),
  startAt: z.coerce.date().optional(),
});

const runDueSchema = z.object({
  businessId: z.number().int().positive(),
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return null;
  }
  return parsed.data;
}

function sendServiceError(res: Response, result: unknown): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? 400).json({ error: row.error });
    return true;
  }
  return false;
}

function sendCreated(res: Response, result: unknown): void {
  const duplicate = result && typeof result === "object" && "duplicate" in result && result.duplicate === true;
  res.status(duplicate ? 200 : 201).json(serialize(result));
}

async function handle(req: import("express").Request, res: Response, work: (userId: number) => Promise<unknown>, created = false): Promise<void> {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await work(userId);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

async function handleBody<T>(req: import("express").Request, res: Response, schema: z.ZodType<T>, work: (userId: number, input: T) => Promise<unknown>, created = false): Promise<void> {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(schema, req.body, res);
  if (!input) return;
  const result = await work(userId, input);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

router.post("/learning/packages/compile", async (req, res): Promise<void> => {
  await handleBody(req, res, compileSchema, (userId, input) => compileLearningPackage(userId, input), true);
});

router.get("/learning/packages/:packageId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getLearningPackageDetail(userId, req.params.packageId));
});

router.post("/learning/packages/:packageId/versions", async (req, res): Promise<void> => {
  await handleBody(req, res, versionSchema, (userId, input) => createLearningPackageVersion(userId, req.params.packageId, input), true);
});

router.post("/learning/packages/:packageId/rollback", async (req, res): Promise<void> => {
  await handleBody(req, res, rollbackSchema, (userId, input) => rollbackLearningPackage(userId, req.params.packageId, input));
});

router.post("/learning/packages/:packageId/decide", async (req, res): Promise<void> => {
  await handleBody(req, res, decisionSchema, (userId, input) => createLearningDecision(userId, req.params.packageId, input), true);
});

router.post("/learning/packages/:packageId/execute", async (req, res): Promise<void> => {
  await handleBody(req, res, executeSchema, (userId, input) => executeLearningPackage(userId, req.params.packageId, input), true);
});

router.post("/learning/package-versions/:versionId/evaluate", async (req, res): Promise<void> => {
  await handleBody(req, res, evaluationSchema, (userId, input) => evaluateLearningPackageVersion(userId, req.params.versionId, input), true);
});

router.post("/learning/package-versions/:versionId/activate", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => activateLearningPackageVersion(userId, req.params.versionId));
});

router.post("/learning/research-cycles", async (req, res): Promise<void> => {
  await handleBody(req, res, researchCycleSchema, (userId, input) => createLearningResearchCycle(userId, input), true);
});

router.get("/learning/research-cycles", async (req, res): Promise<void> => {
  const businessId = Number(req.query.businessId);
  if (!Number.isInteger(businessId) || businessId <= 0) {
    res.status(400).json({ error: "businessId query parameter must be a positive integer" });
    return;
  }
  await handle(req, res, (userId) => listLearningResearchCycles(userId, businessId));
});

router.post("/learning/research-cycles/run-due", async (req, res): Promise<void> => {
  await handleBody(req, res, runDueSchema, (userId, input) => runDueLearningResearchCycles(userId, input));
});

export default router;
