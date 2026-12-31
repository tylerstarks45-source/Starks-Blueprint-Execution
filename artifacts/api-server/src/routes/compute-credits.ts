/** NEXUS Phases 8-10 authenticated compute-credit backend contracts. */
import { Router, type Response } from "express";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import {
  computeCreditReservationsTable,
  computeProviderRateCardsTable,
  computeSpendingLimitsTable,
  computeUsageRecordsTable,
  db,
  usersTable,
} from "@workspace/db";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { getUncachableStripeClient } from "../lib/stripe";
import {
  COMPUTE_CREDITS_VERSION,
  ComputeCreditError,
  computeCreditOwnerReport,
  configureComputeCreditProtection,
  configureComputeReplenishment,
  createComputeCreditCheckout,
  getComputeCreditAccount,
  getComputeCreditReceipt,
  listComputeCreditLedger,
  listComputeCreditPurchases,
  recordComputeCreditCorrection,
  setComputeEmergencySpendBlocked,
  setGlobalComputeEmergencySpendBlocked,
  upsertComputeSpendingLimit,
} from "../lib/compute/credits";

export const computeCreditsRouter = Router();

function sendServiceError(res: Response, error: unknown) {
  if (error instanceof ComputeCreditError) {
    res.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  res.status(500).json({ error: "compute credit operation failed", code: "internal_error" });
}

async function isAdmin(userId: number): Promise<boolean> {
  const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  return user?.role === "SUPER_ADMIN" || user?.role === "ADMIN";
}

const ProtectionSchema = z.object({
  monthlySpendLimitMicros: z.number().int().positive().nullable().optional(),
  lowBalanceThresholdMicros: z.number().int().positive().nullable().optional(),
});

const ReplenishmentSchema = z.object({
  enabled: z.boolean(),
  thresholdMicros: z.number().int().positive().optional(),
  amountMicros: z.number().int().positive().optional(),
  monthlyCapMicros: z.number().int().positive().optional(),
  stripeCustomerId: z.string().trim().min(4).max(160).nullable().optional(),
  paymentMethodId: z.string().trim().min(4).max(160).nullable().optional(),
  customerAuthorized: z.boolean().optional(),
});

const SpendingLimitSchema = z.object({
  scopeType: z.enum(["customer", "business", "task", "session", "global_provider"]),
  scopeKey: z.string().trim().min(1).max(300),
  window: z.enum(["monthly", "total"]).optional(),
  limitMicros: z.number().int().positive(),
  active: z.boolean().optional(),
});

const CheckoutSchema = z.object({
  amountMicros: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(8).max(200),
});

computeCreditsRouter.get("/credits/account", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const account = await getComputeCreditAccount(userId);
  res.json({
    version: COMPUTE_CREDITS_VERSION,
    account: serialize(account),
    denomination: "1 compute credit = 1 USD prepaid compute purchasing power",
    microsPerDollar: 1_000_000,
    zeroMarkup: true,
    transferable: false,
    withdrawable: false,
    commercialPurchasesEnabled: process.env.COMPUTE_CREDIT_PURCHASES_ENABLED === "true",
  });
});

computeCreditsRouter.get("/credits/ledger", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const limit = Number(req.query.limit ?? 100);
  res.json({ entries: serialize(await listComputeCreditLedger(userId, limit)) });
});

computeCreditsRouter.get("/credits/purchases", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const limit = Number(req.query.limit ?? 100);
  res.json({ purchases: serialize(await listComputeCreditPurchases(userId, limit)) });
});

computeCreditsRouter.get("/credits/purchases/:purchaseId/receipt", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const receipt = await getComputeCreditReceipt(userId, req.params.purchaseId);
  if (!receipt) { res.status(404).json({ error: "compute credit purchase not found", code: "not_found" }); return; }
  res.json({ receipt: serialize(receipt) });
});

computeCreditsRouter.get("/credits/reservations", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const rows = await db.select().from(computeCreditReservationsTable)
    .where(eq(computeCreditReservationsTable.userId, userId))
    .orderBy(desc(computeCreditReservationsTable.createdAt))
    .limit(100);
  res.json({ reservations: serialize(rows) });
});

computeCreditsRouter.get("/credits/usage", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const rows = await db.select().from(computeUsageRecordsTable)
    .where(eq(computeUsageRecordsTable.userId, userId))
    .orderBy(desc(computeUsageRecordsTable.createdAt))
    .limit(100);
  res.json({ usageRecords: serialize(rows), exactMicroAccounting: true, zeroMarkup: true });
});

computeCreditsRouter.get("/credits/rate-cards", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const rows = await db.select().from(computeProviderRateCardsTable)
    .where(eq(computeProviderRateCardsTable.status, "verified"))
    .orderBy(desc(computeProviderRateCardsTable.effectiveFrom))
    .limit(100);
  res.json({ rateCards: serialize(rows), zeroMarkup: true });
});

computeCreditsRouter.put("/credits/protection", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = ProtectionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const account = await configureComputeCreditProtection(userId, parsed.data);
    res.json({ success: true, account: serialize(account) });
  } catch (error) { sendServiceError(res, error); }
});

computeCreditsRouter.put("/credits/replenishment", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = ReplenishmentSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const account = await configureComputeReplenishment(userId, parsed.data);
    res.json({ success: true, account: serialize(account), automaticChargingImplemented: true, automaticChargingCommerciallyOperational: process.env.COMPUTE_CREDIT_PURCHASES_ENABLED === "true", explicitPaymentMethodSelectionRequired: true, paymentMethodAttachmentVerifiedBeforeCharge: true, externalReviewRequired: true });
  } catch (error) { sendServiceError(res, error); }
});

computeCreditsRouter.post("/credits/emergency-spend-block", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = z.object({ blocked: z.boolean() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const account = await setComputeEmergencySpendBlocked(userId, parsed.data.blocked);
    res.json({ success: true, account: serialize(account) });
  } catch (error) { sendServiceError(res, error); }
});


computeCreditsRouter.post("/credits/global-emergency-spend-block", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  if (!(await isAdmin(userId))) {
    res.status(403).json({ error: "global emergency compute spending controls require administrator control", code: "forbidden" });
    return;
  }
  const parsed = z.object({ blocked: z.boolean() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  res.json({ success: true, ...(await setGlobalComputeEmergencySpendBlocked(parsed.data.blocked, userId)) });
});

computeCreditsRouter.post("/credits/spending-limits", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = SpendingLimitSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  if (parsed.data.scopeType === "global_provider" && !(await isAdmin(userId))) {
    res.status(403).json({ error: "global provider spending limits require administrator control", code: "forbidden" });
    return;
  }
  try {
    const limit = await upsertComputeSpendingLimit(userId, {
      ...parsed.data,
      ownerUserId: parsed.data.scopeType === "global_provider" ? null : userId,
    });
    res.json({ success: true, limit: serialize(limit) });
  } catch (error) { sendServiceError(res, error); }
});

computeCreditsRouter.get("/credits/spending-limits", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const rows = await db.select().from(computeSpendingLimitsTable)
    .where(eq(computeSpendingLimitsTable.userId, userId))
    .orderBy(desc(computeSpendingLimitsTable.createdAt))
    .limit(100);
  res.json({ limits: serialize(rows) });
});

computeCreditsRouter.post("/credits/checkout", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = CheckoutSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const [user] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    const domain = process.env.APP_URL ?? process.env.REPLIT_DOMAINS?.split(",")[0];
    const baseUrl = domain ? (domain.startsWith("http") ? domain : `https://${domain}`) : "http://localhost";
    const stripe = process.env.COMPUTE_CREDIT_PURCHASES_ENABLED === "true" ? await getUncachableStripeClient() : undefined;
    const result = await createComputeCreditCheckout(userId, {
      amountMicros: parsed.data.amountMicros,
      idempotencyKey: parsed.data.idempotencyKey,
      successUrl: `${baseUrl}/compute/credits?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${baseUrl}/compute/credits?checkout=cancelled`,
      customerEmail: user?.email ?? null,
      stripe: stripe as never,
    });
    res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      purchase: serialize(result.purchase),
      checkoutSessionId: result.checkoutSessionId,
      checkoutUrl: result.checkoutUrl,
      deduplicated: result.deduplicated,
      creditsIssuedOnlyAfterVerifiedWebhook: true,
    });
  } catch (error) { sendServiceError(res, error); }
});


computeCreditsRouter.post("/credits/corrections", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  if (!(await isAdmin(userId))) {
    res.status(403).json({ error: "compute credit corrections require administrator control", code: "forbidden" });
    return;
  }
  const parsed = z.object({
    customerUserId: z.number().int().positive(),
    correctionOfEntryId: z.string().min(1),
    amountMicros: z.number().int().positive(),
    direction: z.enum(["credit", "debit"]),
    reason: z.string().trim().min(5).max(1000),
    idempotencyKey: z.string().trim().min(8).max(200),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  try {
    const result = await recordComputeCreditCorrection({
      userId: parsed.data.customerUserId,
      correctionOfEntryId: parsed.data.correctionOfEntryId,
      amountMicros: parsed.data.amountMicros,
      direction: parsed.data.direction,
      reason: parsed.data.reason,
      idempotencyKey: parsed.data.idempotencyKey,
      actorUserId: userId,
    });
    res.status(result.deduplicated ? 200 : 201).json({ success: true, entry: serialize(result.entry), deduplicated: result.deduplicated });
  } catch (error) { sendServiceError(res, error); }
});

computeCreditsRouter.get("/credits/owner-report", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  if (!(await isAdmin(userId))) {
    res.status(403).json({ error: "owner compute credit reports require administrator control", code: "forbidden" });
    return;
  }
  res.json(await computeCreditOwnerReport());
});
