import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  analyzeControlledFinancialLedger,
  FinancialIntelligenceError,
} from "../lib/financial-intelligence/deterministic-analysis";
import {
  allocateGrowthExperiment,
  createEconomyReservation,
  createEconomyWallet,
  createGrowthExperiment,
  evaluateGrowthExperiment,
  getCostSustainability,
  getEconomyOverview,
  getEconomyPortfolio,
  getEconomyProfitability,
  reconcileEconomy,
  recordEconomyLedgerEntry,
  recordEconomyMeasureEvent,
  releaseEconomyReservation,
  reverseEconomyReservation,
  settleEconomyReservation,
} from "../lib/economy-lifecycle";

const router: IRouter = Router();
const jsonObject = z.record(z.string(), z.unknown());
const currencySchema = z.string().trim().regex(/^[A-Za-z]{3}$/);
const idempotencySchema = z.string().trim().min(4).max(200);

const walletSchema = z.object({
  businessId: z.number().int().positive(),
  name: z.string().trim().min(2).max(200),
  currency: currencySchema,
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const ledgerEntrySchema = z.object({
  businessId: z.number().int().positive(),
  walletId: z.string().trim().min(1).max(240).optional(),
  category: z.string().trim().min(2).max(80),
  amountCents: z.number().int().positive(),
  cashImpactCents: z.number().int(),
  liabilityImpactCents: z.number().int().optional(),
  currency: currencySchema,
  attribution: jsonObject.optional(),
  occurredAt: z.coerce.date().optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const measureEventSchema = z.object({
  businessId: z.number().int().positive(),
  eventType: z.enum(["click", "conversion", "customer_acquired", "customer_retained"]),
  quantity: z.number().int().positive(),
  currency: currencySchema,
  attribution: jsonObject.optional(),
  occurredAt: z.coerce.date().optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const reservationSchema = z.object({
  walletId: z.string().trim().min(1).max(240),
  amountCents: z.number().int().positive(),
  purpose: z.string().trim().min(2).max(240),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const transitionSchema = z.object({
  note: z.string().trim().max(1000).optional(),
  category: z.string().trim().min(2).max(80).optional(),
  idempotencyKey: idempotencySchema,
});

// Shallow Phase 43 contract surface for controlled financial analysis. Nested
// transaction/scenario validation remains authoritative in the service schema.
const controlledFinancialAnalysisContractSchema = z.object({
  businessId: z.number().int().positive(),
  analysisKey: z.string().trim().min(3).max(80),
  currency: currencySchema,
  periodDays: z.number().int().positive().optional(),
  transactions: z.array(jsonObject).min(1).max(200),
  customersAcquired: z.number().int().nonnegative().optional(),
  cashOnHandCents: z.number().int().nonnegative().optional(),
  scenarioAssumptions: jsonObject.optional(),
  requestedExternalAction: jsonObject.optional(),
  confirmControlledLedger: z.literal(true),
}).strict();

const reconcileSchema = z.object({
  businessId: z.number().int().positive(),
  currency: currencySchema.optional(),
  idempotencyKey: idempotencySchema,
});

const growthSchema = z.object({
  businessId: z.number().int().positive(),
  name: z.string().trim().min(2).max(240),
  hypothesis: z.string().trim().min(2).max(2000),
  currency: currencySchema,
  riskMaxCents: z.number().int().positive(),
  reinvestmentPercent: z.number().int().positive().max(100).optional(),
  evidence: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const evaluateGrowthSchema = z.object({
  evidence: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const allocateGrowthSchema = z.object({
  walletId: z.string().trim().min(1).max(240),
  dispatchLive: z.boolean().optional(),
  idempotencyKey: idempotencySchema,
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

function queryCurrency(req: import("express").Request): string | undefined {
  return typeof req.query.currency === "string" && req.query.currency.trim() ? req.query.currency : undefined;
}

router.post("/economy/wallets", async (req, res): Promise<void> => {
  await handleBody(req, res, walletSchema, (userId, input) => createEconomyWallet(userId, input), true);
});

router.post("/economy/ledger-entries", async (req, res): Promise<void> => {
  await handleBody(req, res, ledgerEntrySchema, (userId, input) => recordEconomyLedgerEntry(userId, input), true);
});

router.post("/economy/financial-intelligence/controlled-analysis", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(controlledFinancialAnalysisContractSchema, req.body, res);
  if (!input) return;
  try {
    const result = await analyzeControlledFinancialLedger(userId, input);
    res.status(201).json(serialize(result));
  } catch (error) {
    if (error instanceof FinancialIntelligenceError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
});

router.post("/economy/measure-events", async (req, res): Promise<void> => {
  await handleBody(req, res, measureEventSchema, (userId, input) => recordEconomyMeasureEvent(userId, input), true);
});

router.post("/economy/reservations", async (req, res): Promise<void> => {
  await handleBody(req, res, reservationSchema, (userId, input) => createEconomyReservation(userId, input), true);
});

router.post("/economy/reservations/:reservationId/settle", async (req, res): Promise<void> => {
  await handleBody(req, res, transitionSchema, (userId, input) => settleEconomyReservation(userId, req.params.reservationId, input));
});

router.post("/economy/reservations/:reservationId/release", async (req, res): Promise<void> => {
  await handleBody(req, res, transitionSchema, (userId, input) => releaseEconomyReservation(userId, req.params.reservationId, input));
});

router.post("/economy/reservations/:reservationId/reverse", async (req, res): Promise<void> => {
  await handleBody(req, res, transitionSchema, (userId, input) => reverseEconomyReservation(userId, req.params.reservationId, input));
});

router.post("/economy/reconcile", async (req, res): Promise<void> => {
  await handleBody(req, res, reconcileSchema, (userId, input) => reconcileEconomy(userId, input), true);
});

router.get("/economy/businesses/:businessId/overview", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getEconomyOverview(userId, Number(req.params.businessId), queryCurrency(req)));
});

router.get("/economy/businesses/:businessId/profitability", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getEconomyProfitability(userId, Number(req.params.businessId), queryCurrency(req)));
});

router.get("/economy/businesses/:businessId/cost-sustainability", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getCostSustainability(userId, Number(req.params.businessId), queryCurrency(req)));
});

router.get("/economy/portfolio", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getEconomyPortfolio(userId, queryCurrency(req)));
});

router.post("/economy/growth-experiments", async (req, res): Promise<void> => {
  await handleBody(req, res, growthSchema, (userId, input) => createGrowthExperiment(userId, input), true);
});

router.post("/economy/growth-experiments/:experimentId/evaluate", async (req, res): Promise<void> => {
  await handleBody(req, res, evaluateGrowthSchema, (userId, input) => evaluateGrowthExperiment(userId, req.params.experimentId, input));
});

router.post("/economy/growth-experiments/:experimentId/allocate", async (req, res): Promise<void> => {
  await handleBody(req, res, allocateGrowthSchema, (userId, input) => allocateGrowthExperiment(userId, req.params.experimentId, input));
});

export default router;
