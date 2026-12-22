/** NEXUS Phases 8-10 fixed-precision compute credits, Stripe lifecycle and spending-protection coverage. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, desc, eq, inArray } from "drizzle-orm";

const stripeMock = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  sessionsList: vi.fn(),
  disputesRetrieve: vi.fn(),
  balanceTransactionRetrieve: vi.fn(),
}));
vi.mock("../lib/stripe", () => ({
  getUncachableStripeClient: async () => ({
    webhooks: { constructEvent: stripeMock.constructEvent },
    checkout: { sessions: { list: stripeMock.sessionsList } },
    disputes: { retrieve: stripeMock.disputesRetrieve },
    balanceTransactions: { retrieve: stripeMock.balanceTransactionRetrieve },
  }),
}));

import app from "../app";
import {
  computeCreditAccountsTable,
  computeCreditLedgerEntriesTable,
  computeCreditPurchasesTable,
  computeCreditReservationsTable,
  computeProviderRateCardsTable,
  computeSessionsTable,
  computeSpendingLimitsTable,
  computeUsageRecordsTable,
  db,
  businessesTable,
  notificationsTable,
  usersTable,
} from "@workspace/db";
import {
  computeCreditsFinancialAuthorizer,
  configureComputeCreditProtection,
  configureComputeReplenishment,
  createComputeCreditCheckout,
  ensureComputeCreditAccount,
  evaluateComputeAutoReplenishment,
  getComputeCreditAccount,
  markComputeReservationReconciliationRequired,
  prepareComputeChargeEvidence,
  processComputeCheckoutSessionTx,
  recordComputeUsage,
  releaseComputeReservation,
  reserveComputeCreditsForSession,
  runComputeCreditProtectionSweep,
  runComputeUsageReconciliationSweep,
  setComputeEmergencySpendBlocked,
  upsertComputeSpendingLimit,
} from "../lib/compute/credits";
import { createComputeSessionIntent, provisionComputeSession } from "../lib/compute/sessions";
import type { ComputeProviderGateway, ComputeProviderReference } from "../lib/compute/contracts";

const tag = `ncc${Date.now()}`;
const createdUserIds: number[] = [];
const providerIds: string[] = [];
let sequence = 0;

function nextId(prefix: string): string {
  sequence += 1;
  return `${tag}-${prefix}-${sequence}`;
}

async function makeUser(role = "USER"): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `${nextId("user")}@test.internal`,
    role,
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  createdUserIds.push(user!.id);
  return user!.id;
}

function auth(userId: number, role = "USER"): { Authorization: string } {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role, tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
}

async function issueCredits(userId: number, amountMicros: number): Promise<{ purchaseId: string; checkoutSessionId: string; paymentIntentId: string }> {
  const purchaseId = nextId("purchase");
  const checkoutSessionId = `cs_${purchaseId}`;
  const paymentIntentId = `pi_${purchaseId}`;
  await db.insert(computeCreditPurchasesTable).values({
    purchaseId,
    userId,
    amountMicros,
    status: "checkout_created",
    stripeCheckoutSessionId: checkoutSessionId,
    idempotencyKey: purchaseId,
  });
  await db.transaction(async (tx) => {
    await processComputeCheckoutSessionTx(tx, { id: `evt_direct_${purchaseId}`, type: "checkout.session.completed" }, {
      id: checkoutSessionId,
      amount_total: amountMicros / 10_000,
      currency: "usd",
      payment_status: "paid",
      payment_intent: paymentIntentId,
      metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
    });
  });
  return { purchaseId, checkoutSessionId, paymentIntentId };
}

async function seedRateAndGlobalLimit(providerId: string, microsPerHour = 500_000, globalLimitMicros = 1_000_000_000): Promise<void> {
  providerIds.push(providerId);
  await db.insert(computeProviderRateCardsTable).values({
    providerId,
    profileKey: "standard_business_operations",
    rateCardVersion: `${providerId}-v1`,
    microsPerHour,
    status: "verified",
    effectiveFrom: new Date(Date.now() - 60_000),
    verifiedAt: new Date(),
    source: "offline contract-test rate card",
    metadata: { offlineTest: true, zeroMarkupCustomerRate: true },
  });
  await upsertComputeSpendingLimit(createdUserIds[0] ?? 1, {
    scopeType: "global_provider",
    scopeKey: providerId,
    limitMicros: globalLimitMicros,
    ownerUserId: null,
  });
}

async function fundedUser(amountMicros = 2_000_000): Promise<number> {
  const userId = await makeUser();
  await issueCredits(userId, amountMicros);
  return userId;
}

async function bindVerifiedStripeCustomer(userId: number, stripeCustomerId: string): Promise<void> {
  await db.insert(computeCreditPurchasesTable).values({
    purchaseId: nextId("binding-purchase"),
    userId,
    amountMicros: 5_000_000,
    status: "issued",
    stripeCustomerId,
    idempotencyKey: nextId("binding-purchase"),
  });
}

async function createSession(userId: number, key: string, maximumAuthorizedCostMicros = "1200000", shutdownAllowanceMicros = "100000") {
  return createComputeSessionIntent(userId, {
    profileKey: "standard_business_operations",
    idempotencyKey: `${tag}-${key}`,
    taskKey: `${tag}-task-${key}`,
    maximumAuthorizedCostMicros,
    shutdownAllowanceMicros,
  });
}

function tinyProvider(providerId: string) {
  const calls = { createComputer: 0 };
  const reference: ComputeProviderReference = {
    providerId,
    providerComputerId: `${providerId}-computer`,
    providerState: "created",
  };
  const report = (state: string) => ({
    reference: { ...reference, providerState: state },
    state: state === "ready" ? "ready" as const : "terminated" as const,
    reachable: state !== "terminated",
    providerObservedAt: new Date().toISOString(),
  });
  const provider: ComputeProviderGateway = {
    providerId,
    capabilities: async () => ({ providerId, operations: {} as never, resourceProfiles: [] as never, desktopStreaming: "unsupported", commercialActivationVerified: false, evidence: { test: true } }),
    createComputer: vi.fn(async () => { calls.createComputer += 1; return reference; }),
    startComputer: async () => report("ready"),
    shutdownComputer: async () => { throw new Error("unsupported"); },
    terminateComputer: async () => report("terminated"),
    suspendComputer: async () => report("ready"),
    resumeComputer: async () => report("ready"),
    inspectComputer: async () => report("ready"),
    configureResources: async () => report("ready"),
    executeCommand: async () => { throw new Error("unsupported"); },
    performFileOperation: async () => { throw new Error("unsupported"); },
    captureScreenshot: async () => { throw new Error("unsupported"); },
    performMouseAction: async () => { throw new Error("unsupported"); },
    performKeyboardAction: async () => { throw new Error("unsupported"); },
    createDesktopStream: async () => { throw new Error("unsupported"); },
    retrieveUsage: async () => { throw new Error("usage retrieval unavailable in test provider"); },
    recoverSession: async () => report("ready"),
    preserveState: async () => ({ preservationId: "p", providerState: "paused", artifactReferences: [], createdAt: new Date().toISOString() }),
  };
  return { provider, calls };
}

async function sendWebhook(type: string, object: unknown, forcedId?: string) {
  const id = forcedId ?? `evt_${nextId("stripe")}`;
  stripeMock.constructEvent.mockReturnValueOnce({ id, type, data: { object } });
  return request(app).post("/api/stripe/webhook").set("stripe-signature", "t=1,v1=x")
    .set("Content-Type", "application/json").send("{}");
}

beforeAll(async () => {
  process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_compute_test";
  stripeMock.disputesRetrieve.mockResolvedValue({ status: "needs_response" });
  await makeUser();
}, 120_000);

afterAll(async () => {
  delete process.env["STRIPE_WEBHOOK_SECRET"];
  if (providerIds.length) {
    await db.delete(computeProviderRateCardsTable).where(inArray(computeProviderRateCardsTable.providerId, providerIds));
    await db.delete(computeSpendingLimitsTable).where(and(eq(computeSpendingLimitsTable.scopeType, "global_provider"), inArray(computeSpendingLimitsTable.scopeKey, providerIds)));
  }
  // Compute purchases/reservations/usage/ledger rows are restrictive financial evidence;
  // disposable validation-database users referenced by them are intentionally preserved.
});

describe.sequential("NEXUS compute credits and deterministic spending protection", () => {
  it("creates separate zero-balance compute accounts with replenishment disabled and explicit-authorization enforcement", async () => {
    const userId = await makeUser();
    const account = await ensureComputeCreditAccount(userId);
    expect(account).toMatchObject({
      availableMicros: 0,
      reservedMicros: 0,
      consumedMicros: 0,
      autoReplenishEnabled: false,
      emergencySpendBlocked: false,
    });
    await expect(configureComputeReplenishment(userId, {
      enabled: true,
      thresholdMicros: 1_000_000,
      amountMicros: 5_000_000,
      monthlyCapMicros: 10_000_000,
    })).rejects.toMatchObject({ code: "explicit_customer_authorization_required" });
    await expect(configureComputeReplenishment(userId, {
      enabled: true,
      thresholdMicros: 1_000_000,
      amountMicros: 5_000_000,
      monthlyCapMicros: 10_000_000,
      customerAuthorized: true,
    })).rejects.toMatchObject({ code: "explicit_payment_method_required" });
    await expect(configureComputeReplenishment(userId, {
      enabled: true,
      thresholdMicros: 1_000_000,
      amountMicros: 5_000_000,
      monthlyCapMicros: 10_000_000,
      stripeCustomerId: "cus_not_bound_to_user",
      paymentMethodId: "pm_compute_configured",
      customerAuthorized: true,
    })).rejects.toMatchObject({ code: "stripe_customer_binding_unverified" });
    await bindVerifiedStripeCustomer(userId, "cus_compute_configured");
    const configured = await configureComputeReplenishment(userId, {
      enabled: true,
      thresholdMicros: 1_000_000,
      amountMicros: 5_000_000,
      monthlyCapMicros: 10_000_000,
      stripeCustomerId: "cus_compute_configured",
      paymentMethodId: "pm_compute_configured",
      customerAuthorized: true,
    });
    expect(configured.autoReplenishEnabled).toBe(true);
    expect(configured.autoReplenishMonthlyCapMicros).toBe(10_000_000);
    expect(configured.autoReplenishStripeCustomerId).toBe("cus_compute_configured");
    expect(configured.autoReplenishPaymentMethodId).toBe("pm_compute_configured");
  });

  it("exposes authenticated account state, keeps checkout commercially inactive by default, and rejects unauthenticated access", async () => {
    const userId = await makeUser();
    expect((await request(app).get("/api/compute/credits/account")).status).toBe(401);
    const account = await request(app).get("/api/compute/credits/account").set(auth(userId));
    expect(account.status).toBe(200);
    expect(account.body).toMatchObject({ zeroMarkup: true, transferable: false, withdrawable: false, commercialPurchasesEnabled: false });
    const checkout = await request(app).post("/api/compute/credits/checkout").set(auth(userId)).send({ amountMicros: 10_000_000, idempotencyKey: nextId("checkout") });
    expect(checkout.status).toBe(503);
    expect(checkout.body.code).toBe("commercial_review_required");
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
  });

  it("creates exact zero-markup Stripe checkout metadata without issuing credits before verified payment", async () => {
    const userId = await makeUser();
    const create = vi.fn(async () => ({ id: `cs_${nextId("exact")}`, url: "https://checkout.stripe.test/session" }));
    const result = await createComputeCreditCheckout(userId, {
      amountMicros: 10_000_000,
      idempotencyKey: nextId("checkout-exact"),
      successUrl: "https://example.test/success",
      cancelUrl: "https://example.test/cancel",
      allowInactiveTest: true,
      stripe: { checkout: { sessions: { create } } },
    });
    expect(result.purchase.amountMicros).toBe(10_000_000);
    const stripeInput = (create.mock.calls[0] as any)[0] as any;
    expect(stripeInput.mode).toBe("payment");
    expect(stripeInput.line_items[0].price_data.unit_amount).toBe(1000);
    expect(stripeInput.metadata).toMatchObject({ kind: "compute_credit_purchase", amountMicros: "10000000", zeroMarkup: "true" });
    expect((create.mock.calls[0] as any)[1]).toEqual({ idempotencyKey: result.purchase.idempotencyKey });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    const duplicate = await createComputeCreditCheckout(userId, {
      amountMicros: 10_000_000,
      idempotencyKey: result.purchase.idempotencyKey,
      successUrl: "https://example.test/success",
      cancelUrl: "https://example.test/cancel",
      allowInactiveTest: true,
      stripe: { checkout: { sessions: { create } } },
    });
    expect(duplicate.deduplicated).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });


  it("preserves verified issuance if payment confirmation arrives before checkout persistence finishes", async () => {
    const userId = await makeUser();
    const paymentIntentId = nextId("pi_race");
    const eventId = nextId("evt_race");
    const create = vi.fn().mockImplementation(async (input: Record<string, any>) => {
      const checkoutSessionId = `cs_${nextId("race")}`;
      await db.transaction(async (tx) => {
        await processComputeCheckoutSessionTx(tx, { id: eventId, type: "checkout.session.completed" }, {
          id: checkoutSessionId,
          amount_total: 1000,
          currency: "usd",
          payment_status: "paid",
          payment_intent: paymentIntentId,
          metadata: input.metadata,
        });
      });
      return { id: checkoutSessionId, url: "https://checkout.stripe.test/race", customer: "cus_race" };
    });
    const checkout = await createComputeCreditCheckout(userId, {
      amountMicros: 10_000_000,
      idempotencyKey: nextId("checkout-race"),
      successUrl: "https://example.test/success",
      cancelUrl: "https://example.test/cancel",
      allowInactiveTest: true,
      stripe: { checkout: { sessions: { create } } },
    });
    expect(checkout.purchase).toMatchObject({ status: "issued", issuedMicros: 10_000_000, stripeCustomerId: "cus_race" });
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 10_000_000 });
    const issueEntries = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.entryType, "purchase_issue")));
    expect(issueEntries).toHaveLength(1);
  });

  it("issues credits only after verified checkout payment, prevents duplicate webhook issuance, and returns receipt detail", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("stripe-purchase");
    const checkoutSessionId = `cs_${purchaseId}`;
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 10_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: checkoutSessionId,
      idempotencyKey: purchaseId,
    });
    const object = {
      id: checkoutSessionId,
      amount_total: 1000,
      currency: "usd",
      payment_status: "paid",
      payment_intent: `pi_${purchaseId}`,
      total_details: { amount_tax: 0 },
      metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
    };
    const eventId = `evt_${purchaseId}`;
    expect((await sendWebhook("checkout.session.completed", object, eventId)).status).toBe(200);
    expect((await sendWebhook("checkout.session.completed", object, eventId)).status).toBe(200);
    const account = await getComputeCreditAccount(userId);
    expect(account.availableMicros).toBe(10_000_000);
    expect(account.lifetimePurchasedMicros).toBe(10_000_000);
    const entries = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.userId, userId));
    expect(entries.filter((entry) => entry.entryType === "purchase_issue")).toHaveLength(1);
    const receipt = await request(app).get(`/api/compute/credits/purchases/${purchaseId}/receipt`).set(auth(userId));
    expect(receipt.status).toBe(200);
    expect(receipt.body.receipt.purchase.status).toBe("issued");
    expect(receipt.body.receipt.ledgerEntries[0]).toMatchObject({ entryType: "purchase_issue", amountMicros: 10_000_000 });
    expect(receipt.body.receipt.purchase.taxMicros).toBe(0);
  });



  it("marks checkout completion a verification discrepancy when net paid value differs exactly", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("checkout-amount-mismatch");
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 5_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: `cs_${purchaseId}`,
      idempotencyKey: purchaseId,
    });
    await sendWebhook("checkout.session.completed", {
      id: `cs_${purchaseId}`,
      amount_total: 501,
      amount_subtotal: 501,
      currency: "usd",
      payment_status: "paid",
      payment_intent: `pi_${purchaseId}`,
      total_details: { amount_tax: 0 },
      metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
    });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(purchase).toMatchObject({ status: "verification_discrepancy", issuedMicros: 0 });
    expect(purchase!.failureReason).toContain("amount or currency mismatch");
  });

  it("verifies checkout credit value net of transparently recorded tax", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("taxed-purchase");
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 10_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: `cs_${purchaseId}`,
      idempotencyKey: purchaseId,
    });
    const response = await sendWebhook("checkout.session.completed", {
      id: `cs_${purchaseId}`,
      amount_total: 1080,
      amount_subtotal: 1000,
      currency: "usd",
      payment_status: "paid",
      payment_intent: `pi_${purchaseId}`,
      total_details: { amount_tax: 80 },
      metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
    });
    expect(response.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(purchase).toMatchObject({ status: "issued", issuedMicros: 10_000_000, taxMicros: 800_000 });
  });

  it("does not issue credits for pending or failed payments", async () => {
    const userId = await makeUser();
    for (const [status, type] of [["unpaid", "checkout.session.completed"], ["unpaid", "checkout.session.async_payment_failed"]] as const) {
      const purchaseId = nextId(`payment-${status}`);
      await db.insert(computeCreditPurchasesTable).values({ purchaseId, userId, amountMicros: 5_000_000, status: "checkout_created", stripeCheckoutSessionId: `cs_${purchaseId}`, idempotencyKey: purchaseId });
      await sendWebhook(type, {
        id: `cs_${purchaseId}`,
        amount_total: 500,
        currency: "usd",
        payment_status: status,
        payment_intent: `pi_${purchaseId}`,
        metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
      });
    }
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    const purchases = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId));
    expect(purchases.map((row) => row.status).sort()).toEqual(["failed", "payment_pending"]);
  });



  it("does not issue credits for payment intents whose ownership metadata does not verify", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("unverified-payment-intent");
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 5_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: `cs_${purchaseId}`,
      idempotencyKey: purchaseId,
    });
    const response = await sendWebhook("payment_intent.succeeded", {
      id: `pi_${purchaseId}`,
      amount: 500,
      currency: "usd",
      metadata: { kind: "other_platform_purchase", purchaseId, userId: String(userId) },
    });
    expect(response.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(purchase).toMatchObject({ status: "payment_review_required", issuedMicros: 0 });
    expect(purchase!.failureReason).toContain("did not verify");
  });


  it("rejects conflicting Stripe checkout-session and payment-intent linkage", async () => {
    const userId = await makeUser();
    const checkoutPurchaseId = nextId("checkout-link-conflict");
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId: checkoutPurchaseId,
      userId,
      amountMicros: 5_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: `cs_original_${checkoutPurchaseId}`,
      idempotencyKey: checkoutPurchaseId,
    });
    await sendWebhook("checkout.session.completed", {
      id: `cs_conflicting_${checkoutPurchaseId}`,
      amount_total: 500,
      currency: "usd",
      payment_status: "paid",
      payment_intent: `pi_${checkoutPurchaseId}`,
      metadata: { kind: "compute_credit_purchase", purchaseId: checkoutPurchaseId, userId: String(userId) },
    });
    let [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, checkoutPurchaseId));
    expect(purchase).toMatchObject({ status: "verification_discrepancy", issuedMicros: 0 });

    const intentPurchaseId = nextId("intent-link-conflict");
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId: intentPurchaseId,
      userId,
      amountMicros: 5_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: `cs_${intentPurchaseId}`,
      stripePaymentIntentId: `pi_original_${intentPurchaseId}`,
      idempotencyKey: intentPurchaseId,
    });
    await sendWebhook("payment_intent.succeeded", {
      id: `pi_conflicting_${intentPurchaseId}`,
      amount: 500,
      currency: "usd",
      metadata: { kind: "compute_credit_purchase", purchaseId: intentPurchaseId, userId: String(userId) },
    });
    [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, intentPurchaseId));
    expect(purchase).toMatchObject({ status: "payment_review_required", issuedMicros: 0, stripePaymentIntentId: `pi_original_${intentPurchaseId}` });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
  });


  it("does not issue credits when verified payment amount or currency differs exactly", async () => {
    for (const mismatch of [{ amount: 501, currency: "usd" }, { amount: 500, currency: "eur" }]) {
      const userId = await makeUser();
      const purchaseId = nextId("payment-mismatch");
      await db.insert(computeCreditPurchasesTable).values({
        purchaseId,
        userId,
        amountMicros: 5_000_000,
        status: "checkout_created",
        stripeCheckoutSessionId: `cs_${purchaseId}`,
        idempotencyKey: purchaseId,
      });
      await sendWebhook("payment_intent.succeeded", {
        id: `pi_${purchaseId}`,
        amount: mismatch.amount,
        currency: mismatch.currency,
        metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
      });
      expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
      const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
      if (mismatch.currency === "usd") {
        expect(purchase).toMatchObject({ status: "checkout_created", issuedMicros: 0 });
      } else {
        expect(purchase).toMatchObject({ status: "payment_review_required", issuedMicros: 0 });
      }
    }
  });

  it("records Stripe processing cost and receipt references transparently", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    stripeMock.sessionsList.mockResolvedValue({ data: [{ id: purchase!.stripeCheckoutSessionId, metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) } }] });
    stripeMock.balanceTransactionRetrieve.mockResolvedValueOnce({ fee: 33 });
    const response = await sendWebhook("charge.succeeded", {
      id: nextId("charge"),
      amount: 1000,
      payment_intent: purchase!.stripePaymentIntentId,
      receipt_url: "https://pay.stripe.test/receipt",
      balance_transaction: "txn_test_fee",
    });
    expect(response.status).toBe(200);
    const [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase!.id));
    expect(updated).toMatchObject({ processorFeeMicros: 330_000, receiptUrl: "https://pay.stripe.test/receipt" });
    expect(stripeMock.balanceTransactionRetrieve).toHaveBeenCalledWith("txn_test_fee");
  });

  it("applies partial compute refunds exactly once through the immutable ledger", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    stripeMock.sessionsList.mockResolvedValue({ data: [{ id: purchase!.stripeCheckoutSessionId, metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) } }] });
    const charge = { id: nextId("charge"), amount: 1000, amount_refunded: 400, payment_intent: purchase!.stripePaymentIntentId };
    const eventId = nextId("refund-event");
    expect((await sendWebhook("charge.refunded", charge, eventId)).status).toBe(200);
    expect((await sendWebhook("charge.refunded", charge, eventId)).status).toBe(200);
    const account = await getComputeCreditAccount(userId);
    expect(account.availableMicros).toBe(6_000_000);
    expect(account.lifetimeRefundedMicros).toBe(4_000_000);
    const [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase!.id));
    expect(updated).toMatchObject({ status: "partially_refunded", reversedMicros: 4_000_000, debitedMicros: 4_000_000 });
    const refunds = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.entryType, "refund_reversal")));
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ availableDeltaMicros: -4_000_000, amountMicros: 4_000_000 });
  });

  it("does not write imprecise partial reversals for taxed compute refunds but reverses a full gross refund exactly", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("taxed-purchase");
    const checkoutSessionId = `cs_${purchaseId}`;
    const paymentIntentId = `pi_${purchaseId}`;
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 10_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: checkoutSessionId,
      idempotencyKey: purchaseId,
    });
    await db.transaction(async (tx) => {
      await processComputeCheckoutSessionTx(tx, { id: `evt_taxed_checkout_${purchaseId}`, type: "checkout.session.completed" }, {
        id: checkoutSessionId,
        amount_total: 1080,
        total_details: { amount_tax: 80 },
        currency: "usd",
        payment_status: "paid",
        payment_intent: paymentIntentId,
        metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
      });
    });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(purchase).toMatchObject({ amountMicros: 10_000_000, taxMicros: 800_000, issuedMicros: 10_000_000 });

    const partial = await sendWebhook("charge.refunded", {
      id: nextId("taxed-charge"),
      amount: 1080,
      amount_refunded: 400,
      payment_intent: paymentIntentId,
    });
    expect(partial.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(10_000_000);
    let [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(updated).toMatchObject({ status: "payment_review_required", reversedMicros: 0, debitedMicros: 0 });
    expect(String(updated.failureReason)).toContain("manual accounting review");

    const full = await sendWebhook("charge.refunded", {
      id: nextId("taxed-charge"),
      amount: 1080,
      amount_refunded: 1080,
      payment_intent: paymentIntentId,
    });
    expect(full.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(updated).toMatchObject({ status: "refunded", reversedMicros: 10_000_000, debitedMicros: 10_000_000 });
    const refunds = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.entryType, "refund_reversal")));
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ availableDeltaMicros: -10_000_000, amountMicros: 10_000_000 });
  });

  it("holds disputed compute credits without pausing membership and releases them exactly when the dispute is won", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    stripeMock.sessionsList.mockResolvedValue({ data: [{ id: purchase!.stripeCheckoutSessionId, metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) } }] });
    const charge = { id: nextId("charge"), amount: 1000, payment_intent: purchase!.stripePaymentIntentId };
    const disputeId = nextId("dispute");
    await sendWebhook("charge.dispute.created", { id: disputeId, charge, amount: 1000, status: "needs_response" });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    const [userDuringDispute] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    expect(userDuringDispute).toMatchObject({ membershipStatus: "active", membershipTier: "starter" });
    await sendWebhook("charge.dispute.closed", { id: disputeId, charge, amount: 1000, status: "won" });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(10_000_000);
    const entries = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.userId, userId));
    expect(entries.some((entry) => entry.entryType === "dispute_hold" && entry.availableDeltaMicros === -10_000_000)).toBe(true);
    expect(entries.some((entry) => entry.entryType === "dispute_release" && entry.availableDeltaMicros === 10_000_000)).toBe(true);
  });

  it("does not double-debit a lost chargeback after an already-open dispute hold", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    stripeMock.sessionsList.mockResolvedValue({ data: [{ id: purchase!.stripeCheckoutSessionId, metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) } }] });
    const charge = { id: nextId("charge"), amount: 1000, payment_intent: purchase!.stripePaymentIntentId };
    const disputeId = nextId("dispute");
    await sendWebhook("charge.dispute.created", { id: disputeId, charge, amount: 1000, status: "needs_response" });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    await sendWebhook("charge.dispute.closed", { id: disputeId, charge, amount: 1000, status: "lost" });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(0);
    const [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase!.id));
    expect(updated).toMatchObject({ heldMicros: 0, reversedMicros: 10_000_000, debitedMicros: 10_000_000, status: "charged_back" });
  });

  it("fails closed without a verified provider rate or global provider spending limit", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    const missingRate = await createSession(userId, "missing-rate");
    expect(await reserveComputeCreditsForSession(missingRate.session, { providerId })).toMatchObject({ authorized: false, code: "provider_rate_unverified" });
    providerIds.push(providerId);
    await db.insert(computeProviderRateCardsTable).values({
      providerId,
      profileKey: "standard_business_operations",
      rateCardVersion: `${providerId}-v1`,
      microsPerHour: 500_000,
      status: "verified",
      effectiveFrom: new Date(Date.now() - 60_000),
    });
    const missingGlobal = await createSession(userId, "missing-global");
    expect(await reserveComputeCreditsForSession(missingGlobal.session, { providerId })).toMatchObject({ authorized: false, code: "global_provider_limit_missing" });
  });

  it("atomically reserves exact maximum cost before provisioning and records the provider identifier only afterward", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "provision-success");
    const { provider, calls } = tinyProvider(providerId);
    const provisioned = await provisionComputeSession(userId, session.sessionId, {
      provider,
      financialAuthorizer: computeCreditsFinancialAuthorizer(providerId),
    });
    expect(provisioned.state).toBe("ready");
    expect(provisioned.providerComputerId).toBe(`${providerId}-computer`);
    expect(calls.createComputer).toBe(1);
    const account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: 900_000, reservedMicros: 1_100_000, consumedMicros: 0 });
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation).toMatchObject({ amountMicros: 1_100_000, status: "active", providerId });
    expect((reservation!.metadata as any).zeroMarkup).toBe(true);
  });

  it("blocks exhausted credits before any provider computer is created", async () => {
    const userId = await fundedUser(500_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "insufficient");
    const { provider, calls } = tinyProvider(providerId);
    const result = await provisionComputeSession(userId, session.sessionId, {
      provider,
      financialAuthorizer: computeCreditsFinancialAuthorizer(providerId),
    });
    expect(result.state).toBe("authorization_pending");
    expect(calls.createComputer).toBe(0);
    expect((await getComputeCreditAccount(userId)).reservedMicros).toBe(0);
  });

  it("enforces customer monthly spending limits", async () => {
    const userId = await fundedUser(5_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    await configureComputeCreditProtection(userId, { monthlySpendLimitMicros: 1_000_000 });
    const blocked = await createSession(userId, "monthly-limit");
    expect(await reserveComputeCreditsForSession(blocked.session, { providerId })).toMatchObject({ authorized: false, code: "customer_spending_limit_exceeded" });
    await configureComputeCreditProtection(userId, { monthlySpendLimitMicros: 1_200_000 });
    const allowed = await createSession(userId, "monthly-limit-allowed");
    expect((await reserveComputeCreditsForSession(allowed.session, { providerId })).authorized).toBe(true);

    const totalLimitedUser = await fundedUser(5_000_000);
    const totalProviderId = nextId("provider");
    await seedRateAndGlobalLimit(totalProviderId);
    await upsertComputeSpendingLimit(totalLimitedUser, {
      scopeType: "customer",
      scopeKey: String(totalLimitedUser),
      window: "total",
      limitMicros: 1_000_000,
      ownerUserId: totalLimitedUser,
    });
    const totalBlocked = await createSession(totalLimitedUser, "total-limit");
    expect(await reserveComputeCreditsForSession(totalBlocked.session, { providerId: totalProviderId })).toMatchObject({ authorized: false, code: "customer_spending_limit_exceeded" });
  });


  it("rejects financial idempotency-key reuse with conflicting parameters", async () => {
    const userId = await fundedUser(10_000_000);
    const checkoutKey = `checkout-conflict-${nextId("idem")}`;
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId: nextId("purchase-conflict"),
      userId,
      amountMicros: 5_000_000,
      status: "pending",
      idempotencyKey: checkoutKey,
    });
    await expect(createComputeCreditCheckout(userId, {
      amountMicros: 6_000_000,
      idempotencyKey: checkoutKey,
      successUrl: "https://example.test/success",
      cancelUrl: "https://example.test/cancel",
      allowInactiveTest: true,
      stripe: {} as never,
    })).rejects.toMatchObject({ code: "idempotency_conflict" });

    const providerId = nextId("provider");
    const conflictingProviderId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    await seedRateAndGlobalLimit(conflictingProviderId);
    const first = await createSession(userId, "idem-first");
    expect((await reserveComputeCreditsForSession(first.session, { providerId })).authorized).toBe(true);
    await expect(reserveComputeCreditsForSession(first.session, { providerId: conflictingProviderId })).rejects.toMatchObject({ code: "idempotency_conflict" });

    const startedAt = new Date(Date.now() - 60_000).toISOString();
    const endedAt = new Date().toISOString();
    const usageKey = `usage-conflict-${nextId("idem")}`;
    await recordComputeUsage({
      userId,
      sessionDbId: first.session.id,
      amountMicros: 100_000,
      usageStartedAt: startedAt,
      usageEndedAt: endedAt,
      idempotencyKey: usageKey,
    });
    await expect(recordComputeUsage({
      userId,
      sessionDbId: first.session.id,
      amountMicros: 100_001,
      usageStartedAt: startedAt,
      usageEndedAt: endedAt,
      idempotencyKey: usageKey,
    })).rejects.toMatchObject({ code: "idempotency_conflict" });
    const usageRows = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.idempotencyKey, usageKey));
    expect(usageRows).toHaveLength(1);
  });

  it("serializes simultaneous resource requests so concurrent sessions cannot overspend", async () => {
    const userId = await fundedUser(1_200_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const first = await createSession(userId, "race-a");
    const second = await createSession(userId, "race-b");
    const results = await Promise.all([
      reserveComputeCreditsForSession(first.session, { providerId }),
      reserveComputeCreditsForSession(second.session, { providerId }),
    ]);
    expect(results.filter((result) => result.authorized)).toHaveLength(1);
    expect(results.filter((result) => !result.authorized)).toHaveLength(1);
    const account = await getComputeCreditAccount(userId);
    expect(account.availableMicros).toBeGreaterThanOrEqual(0);
    expect(account.availableMicros + account.reservedMicros + account.consumedMicros).toBeLessThanOrEqual(1_200_000);
  });

  it("deduplicates concurrent duplicate provisioning requests for the same session", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "duplicate-race");
    const results = await Promise.all([
      reserveComputeCreditsForSession(session, { providerId }),
      reserveComputeCreditsForSession(session, { providerId }),
    ]);
    expect(results.every((result) => result.authorized)).toBe(true);
    const ids = results.map((result) => result.authorized ? result.reservation.reservationId : "");
    expect(new Set(ids).size).toBe(1);
    expect((await getComputeCreditAccount(userId)).reservedMicros).toBe(1_100_000);
  });



  it("blocks provider creation if a supposedly authorized session has no active reservation", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "missing-active-reservation");
    await db.update(computeSessionsTable).set({ state: "authorized", authorizationExpiresAt: new Date(Date.now() + 10 * 60_000) }).where(eq(computeSessionsTable.id, session.id));
    const { provider, calls } = tinyProvider(providerId);
    await expect(provisionComputeSession(userId, session.sessionId, { provider })).rejects.toMatchObject({ code: "active_credit_reservation_required" });
    expect(calls.createComputer).toBe(0);
  });

  it("prevents simultaneous provisioning calls from creating duplicate provider computers", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "provider-create-race");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ state: "authorized", authorizationExpiresAt: new Date(Date.now() + 10 * 60_000) }).where(eq(computeSessionsTable.id, session.id));
    const { provider, calls } = tinyProvider(providerId);
    const originalCreate = provider.createComputer.bind(provider);
    provider.createComputer = vi.fn(async (intent, resources) => {
      await new Promise((resolve) => setTimeout(resolve, 75));
      return originalCreate(intent, resources);
    });
    const results = await Promise.allSettled([
      provisionComputeSession(userId, session.sessionId, { provider }),
      provisionComputeSession(userId, session.sessionId, { provider }),
    ]);
    expect(calls.createComputer).toBeLessThanOrEqual(1);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    const rejection = results.find((result) => result.status === "rejected");
    if (rejection && "reason" in rejection) {
      expect(String((rejection.reason as Error).message)).toMatch(/provisioning|expected state|already in progress/i);
    }
    const [stored] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(stored!.providerComputerId).toBeTruthy();
  });

  it("settles delayed metered usage exactly once and releases unused reservation remainder", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "usage");
    const reserved = await reserveComputeCreditsForSession(session, { providerId });
    expect(reserved.authorized).toBe(true);
    const started = new Date(Date.now() - 30 * 60_000);
    const ended = new Date(Date.now() - 5 * 60_000);
    const usageInput = {
      userId,
      sessionDbId: session.id,
      amountMicros: 600_000,
      usageStartedAt: started,
      usageEndedAt: ended,
      status: "reconciled" as const,
      idempotencyKey: nextId("delayed-usage"),
      evidence: { delayedMetering: true },
    };
    const firstUsage = await recordComputeUsage(usageInput);
    const duplicateUsage = await recordComputeUsage(usageInput);
    expect(duplicateUsage.deduplicated).toBe(true);
    expect(duplicateUsage.usageRecord.usageRecordId).toBe(firstUsage.usageRecord.usageRecordId);
    let account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: 900_000, reservedMicros: 500_000, consumedMicros: 600_000 });
    const release = await releaseComputeReservation({ userId, sessionDbId: session.id, idempotencyKey: nextId("release") });
    expect(release.releasedMicros).toBe(500_000);
    account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: 1_400_000, reservedMicros: 0, consumedMicros: 600_000 });
    expect(account.availableMicros + account.consumedMicros).toBe(2_000_000);

    const reauthorized = await reserveComputeCreditsForSession(session, { providerId });
    expect(reauthorized.authorized).toBe(true);
    if (reauthorized.authorized) {
      expect(reauthorized.reservation.reservationId).not.toBe(reserved.authorized ? reserved.reservation.reservationId : null);
      expect(reauthorized.deduplicated).toBe(false);
    }
  });

  it("rejects metered usage above the authorized reservation without mutating balances", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "usage-exceeds");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const before = await getComputeCreditAccount(userId);
    await expect(recordComputeUsage({
      userId,
      sessionDbId: session.id,
      amountMicros: 1_200_000,
      usageStartedAt: new Date(Date.now() - 10_000),
      usageEndedAt: new Date(),
      idempotencyKey: nextId("too-much"),
    })).rejects.toMatchObject({ code: "usage_exceeds_reservation" });
    expect(await getComputeCreditAccount(userId)).toMatchObject({
      availableMicros: before.availableMicros,
      reservedMicros: before.reservedMicros,
      consumedMicros: before.consumedMicros,
    });
  });

  it("manually resolves reconciliation-required reservations with exact evidence, immutable entries and idempotent replay", async () => {
    const userId = await fundedUser(2_000_000);
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "manual-reconciliation");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation).toBeTruthy();
    await markComputeReservationReconciliationRequired({
      userId,
      sessionDbId: session.id,
      reason: "offline test provider usage API unavailable",
    });
    const actualMicros = reservation!.amountMicros - 200_000;
    const payload = {
      providerActualAmountMicros: String(actualMicros),
      usageStartedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
      usageEndedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      evidenceReference: `provider-console-evidence-${tag}`,
      reason: "owner verified final provider console usage after API retrieval failure",
      idempotencyKey: nextId("manual-resolution"),
      evidence: { offlineTest: true, providerComputerTerminated: true, providerComputerState: "terminated" },
    };
    const path = `/api/compute/nexus/owner/reconciliation/${reservation!.reservationId}/resolve`;
    const denied = await request(app).post(path).set(auth(userId)).send(payload);
    expect(denied.status).not.toBe(201);
    const resolved = await request(app).post(path).set(auth(adminId, "SUPER_ADMIN")).send(payload);
    expect(resolved.status).toBe(201);
    expect(resolved.body.billedMicros).toBe(actualMicros);
    expect(resolved.body.releasedMicros).toBe(200_000);
    expect(resolved.body.ownerAbsorbedUnbilledMicros).toBe(0);
    expect(resolved.body.usageRecord.status).toBe("final");
    expect(resolved.body.usageRecord.evidence.usageSource).toBe("owner_verified_manual_provider_evidence");
    const account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: 2_000_000 - actualMicros, reservedMicros: 0, consumedMicros: actualMicros });
    const [updatedReservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.id, reservation!.id));
    expect(updatedReservation!.status).toBe("settled");
    expect(updatedReservation!.consumedMicros + updatedReservation!.releasedMicros).toBe(updatedReservation!.amountMicros);
    const ledgerEntries = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.reservationDbId, reservation!.id)));
    expect(ledgerEntries.map((entry) => entry.entryType)).toEqual(expect.arrayContaining(["usage", "reservation_release"]));
    const replay = await request(app).post(path).set(auth(adminId, "SUPER_ADMIN")).send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.deduplicated).toBe(true);
    const replayLedgerEntries = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.reservationDbId, reservation!.id)));
    expect(replayLedgerEntries).toHaveLength(ledgerEntries.length);
    const conflicting = await request(app).post(path).set(auth(adminId, "SUPER_ADMIN")).send({ ...payload, providerActualAmountMicros: String(actualMicros - 1) });
    expect(conflicting.status).toBe(409);
  });

  it("requires explicit owner absorption before manual resolution of provider usage above the reservation", async () => {
    const userId = await fundedUser(2_000_000);
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "manual-overage");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    await markComputeReservationReconciliationRequired({
      userId,
      sessionDbId: session.id,
      reason: "offline overage test",
    });
    const actualMicros = reservation!.amountMicros + 200_000;
    const payload = {
      providerActualAmountMicros: String(actualMicros),
      usageStartedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
      usageEndedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      evidenceReference: `provider-console-overage-${tag}`,
      reason: "owner verified provider overage caused by enforcement failure",
      idempotencyKey: nextId("manual-overage-resolution"),
      evidence: { providerComputerTerminated: true, providerComputerState: "terminated" },
    };
    const path = `/api/compute/nexus/owner/reconciliation/${reservation!.reservationId}/resolve`;
    const before = await getComputeCreditAccount(userId);
    const rejected = await request(app).post(path).set(auth(adminId, "SUPER_ADMIN")).send(payload);
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe("owner_absorption_required");
    expect(await getComputeCreditAccount(userId)).toMatchObject({
      availableMicros: before.availableMicros,
      reservedMicros: before.reservedMicros,
      consumedMicros: before.consumedMicros,
    });
    const resolved = await request(app).post(path).set(auth(adminId, "SUPER_ADMIN")).send({ ...payload, ownerAbsorbExcess: true });
    expect(resolved.status).toBe(201);
    expect(resolved.body.billedMicros).toBe(reservation!.amountMicros);
    expect(resolved.body.releasedMicros).toBe(0);
    expect(resolved.body.ownerAbsorbedUnbilledMicros).toBe(200_000);
    expect(await getComputeCreditAccount(userId)).toMatchObject({
      availableMicros: 2_000_000 - reservation!.amountMicros,
      reservedMicros: 0,
      consumedMicros: reservation!.amountMicros,
    });
    const exposure = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.entryType, "manual_resolution_owner_absorbed_exposure")));
    expect(exposure.some((entry) => entry.amountMicros === 200_000 && entry.availableDeltaMicros === 0 && entry.reservedDeltaMicros === 0 && entry.consumedDeltaMicros === 0)).toBe(true);
  });


  it("manual reconciliation bills only the unbilled remainder after partial automated settlement", async () => {
    const userId = await fundedUser(2_000_000);
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "manual-partial-settlement");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    await recordComputeUsage({
      userId,
      sessionDbId: session.id,
      amountMicros: 400_000,
      usageStartedAt: new Date(Date.now() - 40 * 60_000),
      usageEndedAt: new Date(Date.now() - 30 * 60_000),
      idempotencyKey: nextId("partial-usage"),
    });
    await markComputeReservationReconciliationRequired({ userId, sessionDbId: session.id, reason: "offline partial reconciliation test" });
    const actualTotalMicros = 900_000;
    const response = await request(app)
      .post(`/api/compute/nexus/owner/reconciliation/${reservation!.reservationId}/resolve`)
      .set(auth(adminId, "SUPER_ADMIN"))
      .send({
        providerActualAmountMicros: String(actualTotalMicros),
        usageStartedAt: new Date(Date.now() - 40 * 60_000).toISOString(),
        usageEndedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        evidenceReference: `provider-console-partial-${tag}`,
        reason: "owner verified final cumulative provider usage",
        idempotencyKey: nextId("manual-partial-resolution"),
        evidence: { providerComputerTerminated: true, providerComputerState: "terminated" },
      });
    expect(response.status).toBe(201);
    expect(response.body.billedMicros).toBe(500_000);
    expect(response.body.releasedMicros).toBe(reservation!.amountMicros - actualTotalMicros);
    expect(response.body.ownerAbsorbedUnbilledMicros).toBe(0);
    expect(await getComputeCreditAccount(userId)).toMatchObject({ consumedMicros: actualTotalMicros, reservedMicros: 0 });
  });

  it("manual reconciliation settles reserved usage even when dispute debt made available credits negative", async () => {
    const userId = await fundedUser(2_000_000);
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "manual-negative-available");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    await markComputeReservationReconciliationRequired({ userId, sessionDbId: session.id, reason: "offline negative-balance reconciliation test" });
    await db.update(computeCreditAccountsTable).set({ availableMicros: -2_000_000 }).where(eq(computeCreditAccountsTable.userId, userId));
    const actualTotalMicros = reservation!.amountMicros - 200_000;
    const response = await request(app)
      .post(`/api/compute/nexus/owner/reconciliation/${reservation!.reservationId}/resolve`)
      .set(auth(adminId, "SUPER_ADMIN"))
      .send({
        providerActualAmountMicros: String(actualTotalMicros),
        usageStartedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        usageEndedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        evidenceReference: `provider-console-negative-${tag}`,
        reason: "owner verified usage while dispute debt remained outstanding",
        idempotencyKey: nextId("manual-negative-resolution"),
        evidence: { providerComputerTerminated: true, providerComputerState: "terminated" },
      });
    expect(response.status).toBe(201);
    expect(response.body.billedMicros).toBe(actualTotalMicros);
    const account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: -1_800_000, reservedMicros: 0, consumedMicros: actualTotalMicros });
  });

  it("manual reconciliation requires explicit terminal evidence when the provider computer reference is missing", async () => {
    const userId = await fundedUser(2_000_000);
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "manual-missing-provider-ref");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    await markComputeReservationReconciliationRequired({ userId, sessionDbId: session.id, reason: "offline missing provider reference test" });
    const response = await request(app)
      .post(`/api/compute/nexus/owner/reconciliation/${reservation!.reservationId}/resolve`)
      .set(auth(adminId, "SUPER_ADMIN"))
      .send({
        providerActualAmountMicros: "100000",
        usageStartedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        usageEndedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        evidenceReference: `provider-console-missing-ref-${tag}`,
        reason: "owner verified usage but did not evidence computer termination",
        idempotencyKey: nextId("manual-missing-ref-resolution"),
        evidence: { offlineTest: true },
      });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("provider_termination_evidence_required");
    const [unchanged] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.id, reservation!.id));
    expect(unchanged!.status).toBe("reconciliation_required");

    const zeroBilling = await request(app)
      .post(`/api/compute/nexus/owner/reconciliation/${reservation!.reservationId}/resolve`)
      .set(auth(adminId, "SUPER_ADMIN"))
      .send({
        providerActualAmountMicros: "0",
        usageStartedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        usageEndedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        evidenceReference: `provider-console-zero-${tag}`,
        reason: "owner verified no billable usage and terminal computer state",
        idempotencyKey: nextId("manual-zero-resolution"),
        evidence: { providerComputerTerminated: true, providerComputerState: "terminated" },
      });
    expect(zeroBilling.status).toBe(201);
    expect(zeroBilling.body.billedMicros).toBe(0);
    const [resolved] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.id, reservation!.id));
    expect((resolved!.metadata as Record<string, unknown>).manualResolution).toMatchObject({
      terminationEvidence: { providerComputerTerminated: true, providerComputerState: "terminated" },
    });
  });

  it("releases expired unprovisioned reservations independently after worker interruption", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "expired-release");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeCreditReservationsTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const sweep = await runComputeCreditProtectionSweep({ now: new Date() });
    expect(sweep.expiredReleased).toBeGreaterThanOrEqual(1);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(2_000_000);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation!.status).toBe("released");
  });

  it("marks orphaned provider computers as reconciliation-required and blocks additional paid creation", async () => {
    const userId = await fundedUser(5_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const orphan = await createSession(userId, "orphan");
    expect((await reserveComputeCreditsForSession(orphan.session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ providerId, providerComputerId: "orphaned-provider-computer" }).where(eq(computeSessionsTable.id, orphan.session.id));
    await db.update(computeCreditReservationsTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(computeCreditReservationsTable.computeSessionDbId, orphan.session.id));
    const sweep = await runComputeCreditProtectionSweep({ now: new Date() });
    expect(sweep.reconciliationRequired).toBeGreaterThanOrEqual(1);
    const next = await createSession(userId, "after-orphan");
    expect(await reserveComputeCreditsForSession(next.session, { providerId })).toMatchObject({ authorized: false, code: "usage_reconciliation_required" });
  });





  it("fails closed when interrupted provisioning cannot verify whether an orphan exists", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "unverifiable-provisioning-crash");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ state: "provisioning" }).where(eq(computeSessionsTable.id, session.id));
    await db.update(computeCreditReservationsTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const sweep = await runComputeCreditProtectionSweep({ now: new Date() });
    expect(sweep.reconciliationRequired).toBeGreaterThanOrEqual(1);
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 900_000, reservedMicros: 1_100_000 });
    const blocked = await createSession(userId, "unverifiable-crash-blocked");
    expect(await reserveComputeCreditsForSession(blocked.session, { providerId })).toMatchObject({ authorized: false, code: "usage_reconciliation_required" });
  });

  it("recovers provider computers orphaned before identifier persistence and terminates them", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "orphan-before-id-persistence");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ state: "provisioning" }).where(eq(computeSessionsTable.id, session.id));
    await db.update(computeCreditReservationsTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const base = tinyProvider(providerId).provider;
    const recoveredReference = { providerId, providerComputerId: `${providerId}-orphaned-computer`, providerState: "running" };
    const recoverSession = vi.fn(async () => ({
      reference: recoveredReference,
      state: "ready" as const,
      reachable: true,
      providerObservedAt: new Date().toISOString(),
    }));
    const provider: ComputeProviderGateway = {
      ...base,
      recoverSession,
      retrieveUsage: async () => ({
        currency: "USD",
        amountMicros: "600000",
        startedAt: session.createdAt.toISOString(),
        endedAt: new Date().toISOString(),
        usageSource: "provider_actual",
        providerEvidence: { orphanRecovery: true },
      }),
    };
    const sweep = await runComputeCreditProtectionSweep({ now: new Date(), providerFactory: (id) => id === providerId ? provider : tinyProvider(id).provider });
    expect(sweep.expiredTerminated).toBeGreaterThanOrEqual(1);
    expect(recoverSession).toHaveBeenCalled();
    const [updatedSession] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(updatedSession).toMatchObject({ state: "terminated", providerComputerId: recoveredReference.providerComputerId });
    expect(await getComputeCreditAccount(userId)).toMatchObject({ availableMicros: 1_400_000, reservedMicros: 0, consumedMicros: 600_000 });
  });

  it("independently terminates expired provider computers and reconciles actual usage", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "expired-provider-termination");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ providerId, providerComputerId: `${providerId}-computer`, state: "executing" }).where(eq(computeSessionsTable.id, session.id));
    await db.update(computeCreditReservationsTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const base = tinyProvider(providerId).provider;
    const terminateComputer = vi.fn(base.terminateComputer);
    const provider: ComputeProviderGateway = {
      ...base,
      terminateComputer,
      retrieveUsage: async () => ({
        currency: "USD",
        amountMicros: "600000",
        startedAt: session.createdAt.toISOString(),
        endedAt: new Date().toISOString(),
        usageSource: "provider_actual",
        providerEvidence: { expirationSweep: true },
      }),
    };
    const sweep = await runComputeCreditProtectionSweep({ now: new Date(), providerFactory: (id) => id === providerId ? provider : tinyProvider(id).provider });
    expect(sweep.expiredTerminated).toBeGreaterThanOrEqual(1);
    expect(terminateComputer).toHaveBeenCalled();
    const [updatedSession] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(updatedSession!.state).toBe("terminated");
    expect(await getComputeCreditAccount(userId)).toMatchObject({ availableMicros: 1_400_000, reservedMicros: 0, consumedMicros: 600_000 });
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation!.status).toBe("settled");
  });

  it("enforces business, task, session, and global-provider spending scopes", async () => {
    for (const scopeType of ["business", "task", "session"] as const) {
      const userId = await fundedUser(5_000_000);
      const providerId = nextId(`provider-${scopeType}`);
      await seedRateAndGlobalLimit(providerId);
      let businessId: number | undefined;
      if (scopeType === "business") {
        const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: `${tag}-${scopeType}`, businessType: "saas" }).returning({ id: businessesTable.id });
        businessId = business!.id;
      }
      const created = await createComputeSessionIntent(userId, {
        businessId,
        profileKey: "standard_business_operations",
        idempotencyKey: nextId(`scope-${scopeType}`),
        taskKey: nextId(`task-${scopeType}`),
        maximumAuthorizedCostMicros: "1200000",
        shutdownAllowanceMicros: "100000",
      });
      const scopeKey = scopeType === "business" ? String(businessId) : scopeType === "task" ? created.session.taskKey! : created.session.sessionId;
      await upsertComputeSpendingLimit(userId, { scopeType, scopeKey, limitMicros: 1_000_000, ownerUserId: userId });
      expect(await reserveComputeCreditsForSession(created.session, { providerId })).toMatchObject({ authorized: false, code: `${scopeType}_spending_limit_exceeded` });
    }
    const userId = await fundedUser(5_000_000);
    const providerId = nextId("provider-global-cap");
    await seedRateAndGlobalLimit(providerId, 500_000, 1_000_000);
    const session = await createSession(userId, "global-cap");
    expect(await reserveComputeCreditsForSession(session.session, { providerId })).toMatchObject({ authorized: false, code: "global_provider_spending_limit_exceeded" });
  });

  it("creates a low-compute-credit notification when a reservation crosses the customer threshold", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    await configureComputeCreditProtection(userId, { lowBalanceThresholdMicros: 1_000_000 });
    const { session } = await createSession(userId, "low-balance");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    const notifications = await db.select().from(notificationsTable)
      .where(and(eq(notificationsTable.userId, userId), eq(notificationsTable.dedupeKey, "compute_credit_low_balance")));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.message).toContain("$0.90");
  });

  it("reconciles delayed provider metering during the independent recovery sweep", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "delayed-provider-reconciliation");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ providerId, providerComputerId: `${providerId}-computer` }).where(eq(computeSessionsTable.id, session.id));
    await db.update(computeCreditReservationsTable).set({ status: "reconciliation_required" }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const base = tinyProvider(providerId).provider;
    const provider: ComputeProviderGateway = {
      ...base,
      retrieveUsage: async () => ({
        currency: "USD",
        amountMicros: "600000",
        startedAt: session.createdAt.toISOString(),
        endedAt: new Date().toISOString(),
        usageSource: "provider_actual",
        providerEvidence: { delayed: true },
      }),
    };
    const sweep = await runComputeUsageReconciliationSweep({ computeSessionDbId: session.id, providerFactory: (id) => id === providerId ? provider : tinyProvider(id).provider });
    expect(sweep).toMatchObject({ scanned: expect.any(Number), reconciled: expect.any(Number) });
    expect(sweep.reconciled).toBeGreaterThanOrEqual(1);
    const account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: 1_400_000, reservedMicros: 0, consumedMicros: 600_000 });
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation!.status).toBe("settled");
    const usage = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.computeSessionDbId, session.id));
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ amountMicros: 600_000, status: "reconciled" });
  });


  it("retries independent provider termination before unverifiable usage reconciliation", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "termination-retry");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({
      state: "recovery_required",
      providerId,
      providerComputerId: `${providerId}-computer`,
      providerState: "unknown",
    }).where(eq(computeSessionsTable.id, session.id));
    await db.update(computeCreditReservationsTable).set({ status: "reconciliation_required" }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const base = tinyProvider(providerId).provider;
    const terminateComputer = vi.fn(base.terminateComputer);
    const provider: ComputeProviderGateway = { ...base, terminateComputer };
    const sweep = await runComputeUsageReconciliationSweep({ computeSessionDbId: session.id, providerFactory: (id) => id === providerId ? provider : tinyProvider(id).provider });
    expect(sweep.terminationRetries).toBeGreaterThanOrEqual(1);
    expect(terminateComputer).toHaveBeenCalled();
    const [updated] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(updated).toMatchObject({ state: "terminated", providerState: "terminated" });
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation!.status).toBe("reconciliation_required");
  });

  it("does not call Stripe charge-evidence lookup for unrelated noncompute charges", async () => {
    const before = stripeMock.sessionsList.mock.calls.length;
    const evidence = await prepareComputeChargeEvidence({
      payment_intent: nextId("pi-unrelated"),
      customer: nextId("cus-unrelated"),
      amount: 987_654,
      balance_transaction: null,
    }, {
      checkout: { sessions: { list: stripeMock.sessionsList } },
      balanceTransactions: { retrieve: stripeMock.balanceTransactionRetrieve },
    });
    expect(evidence).toBeNull();
    expect(stripeMock.sessionsList.mock.calls.length).toBe(before);
  });

  it("does not settle or release reservations from estimated provider usage", async () => {
    const userId = await fundedUser(2_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    const { session } = await createSession(userId, "estimated-provider-usage");
    expect((await reserveComputeCreditsForSession(session, { providerId })).authorized).toBe(true);
    await db.update(computeSessionsTable).set({ providerId, providerComputerId: `${providerId}-computer` }).where(eq(computeSessionsTable.id, session.id));
    await db.update(computeCreditReservationsTable).set({ status: "reconciliation_required" }).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    const base = tinyProvider(providerId).provider;
    const provider: ComputeProviderGateway = {
      ...base,
      retrieveUsage: async () => ({
        currency: "USD",
        amountMicros: "600000",
        startedAt: session.createdAt.toISOString(),
        endedAt: new Date().toISOString(),
        usageSource: "provider_estimate",
        providerEvidence: { estimateOnly: true },
      }),
    };
    const sweep = await runComputeUsageReconciliationSweep({ computeSessionDbId: session.id, providerFactory: (id) => id === providerId ? provider : tinyProvider(id).provider });
    expect(sweep.stillUnverifiable).toBeGreaterThanOrEqual(1);
    const [reservation] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.computeSessionDbId, session.id));
    expect(reservation!.status).toBe("reconciliation_required");
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 900_000, reservedMicros: 1_100_000, consumedMicros: 0 });
    const blocked = await createSession(userId, "estimated-usage-blocked");
    expect(await reserveComputeCreditsForSession(blocked.session, { providerId })).toMatchObject({ authorized: false, code: "usage_reconciliation_required" });
  });

  it("enforces customer compute concurrency restrictions", async () => {
    const userId = await fundedUser(10_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    for (let index = 0; index < 3; index += 1) {
      const created = await createSession(userId, `concurrency-${index}`);
      expect((await reserveComputeCreditsForSession(created.session, { providerId })).authorized).toBe(true);
    }
    const fourth = await createSession(userId, "concurrency-4");
    expect(await reserveComputeCreditsForSession(fourth.session, { providerId })).toMatchObject({ authorized: false, code: "customer_concurrency_limit" });
  });



  it("executes explicitly authorized automatic replenishment off-session within customer limits", async () => {
    const userId = await fundedUser(5_000_000);
    const [sourcePurchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    await db.update(computeCreditPurchasesTable).set({ stripeCustomerId: "cus_compute_auto" }).where(eq(computeCreditPurchasesTable.id, sourcePurchase!.id));
    await configureComputeReplenishment(userId, { enabled: true, customerAuthorized: true, thresholdMicros: 6_000_000, amountMicros: 5_000_000, monthlyCapMicros: 10_000_000, stripeCustomerId: "cus_compute_auto", paymentMethodId: "pm_compute_auto" });
    const paymentMethodsList = vi.fn().mockResolvedValue({ data: [{ id: "pm_unselected_first" }, { id: "pm_compute_auto" }] });
    const paymentIntentsCreate = vi.fn().mockResolvedValue({ id: nextId("pi_auto"), status: "succeeded", amount: 500 });
    const result = await evaluateComputeAutoReplenishment(userId, {
      allowInactiveTest: true,
      now: new Date("2026-01-15T12:00:00Z"),
      stripe: { paymentMethods: { list: paymentMethodsList }, paymentIntents: { create: paymentIntentsCreate } },
    });
    expect(result.status).toBe("issued");
    expect(paymentMethodsList).toHaveBeenCalledWith({ customer: "cus_compute_auto", type: "card", limit: 100 });
    expect(paymentIntentsCreate).toHaveBeenCalledWith(expect.objectContaining({
      amount: 500,
      currency: "usd",
      customer: "cus_compute_auto",
      payment_method: "pm_compute_auto",
      off_session: true,
      confirm: true,
      metadata: expect.objectContaining({ kind: "compute_credit_purchase", automaticReplenishment: "true" }),
    }), { idempotencyKey: `auto-replenish:${userId}:2026-01-15` });
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 10_000_000 });
    const automaticPurchases = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId));
    expect(automaticPurchases.some((row) => (row.metadata as any)?.automaticReplenishment === true && row.status === "issued")).toBe(true);

    const second = await evaluateComputeAutoReplenishment(userId, {
      allowInactiveTest: true,
      now: new Date("2026-01-15T13:00:00Z"),
      stripe: { paymentMethods: { list: paymentMethodsList }, paymentIntents: { create: paymentIntentsCreate } },
    });
    expect(second.status).toBe("not_needed");
    expect(paymentIntentsCreate).toHaveBeenCalledTimes(1);
  });

  it("fails closed without charging when the explicitly selected replenishment payment method is not attached", async () => {
    const userId = await fundedUser(5_000_000);
    const [bindingSource] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    await db.update(computeCreditPurchasesTable).set({ stripeCustomerId: "cus_compute_detached" }).where(eq(computeCreditPurchasesTable.id, bindingSource!.id));
    await configureComputeReplenishment(userId, {
      enabled: true,
      customerAuthorized: true,
      thresholdMicros: 6_000_000,
      amountMicros: 5_000_000,
      monthlyCapMicros: 10_000_000,
      stripeCustomerId: "cus_compute_detached",
      paymentMethodId: "pm_selected_but_detached",
    });
    const paymentIntentsCreate = vi.fn();
    const result = await evaluateComputeAutoReplenishment(userId, {
      allowInactiveTest: true,
      stripe: {
        paymentMethods: { list: vi.fn().mockResolvedValue({ data: [{ id: "pm_different_card" }] }) },
        paymentIntents: { create: paymentIntentsCreate },
      },
    });
    expect(result.status).toBe("payment_method_unverified");
    expect(paymentIntentsCreate).not.toHaveBeenCalled();
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(5_000_000);
    const failedPurchases = await db.select().from(computeCreditPurchasesTable).where(and(eq(computeCreditPurchasesTable.userId, userId), eq(computeCreditPurchasesTable.status, "payment_failed")));
    expect(failedPurchases.some((row) => String(row.failureReason).includes("explicitly selected payment method"))).toBe(true);
  });

  it("never creates unauthorized or over-cap automatic replenishment charges", async () => {
    const unauthorizedUser = await fundedUser(5_000_000);
    const paymentIntentsCreate = vi.fn();
    const unauthorized = await evaluateComputeAutoReplenishment(unauthorizedUser, {
      allowInactiveTest: true,
      stripe: { paymentMethods: { list: vi.fn() }, paymentIntents: { create: paymentIntentsCreate } },
    });
    expect(unauthorized.status).toBe("not_authorized");
    expect(paymentIntentsCreate).not.toHaveBeenCalled();

    const cappedUser = await fundedUser(5_000_000);
    const [sourcePurchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, cappedUser)).limit(1);
    await db.update(computeCreditPurchasesTable).set({ stripeCustomerId: "cus_compute_cap" }).where(eq(computeCreditPurchasesTable.id, sourcePurchase!.id));
    await configureComputeReplenishment(cappedUser, { enabled: true, customerAuthorized: true, thresholdMicros: 6_000_000, amountMicros: 5_000_000, monthlyCapMicros: 5_000_000, stripeCustomerId: "cus_compute_cap", paymentMethodId: "pm_cap" });
    const firstCreate = vi.fn().mockResolvedValue({ id: nextId("pi_cap_first"), status: "succeeded", amount: 500 });
    const first = await evaluateComputeAutoReplenishment(cappedUser, {
      allowInactiveTest: true,
      stripe: { paymentMethods: { list: vi.fn().mockResolvedValue({ data: [{ id: "pm_cap" }] }) }, paymentIntents: { create: firstCreate } },
    });
    expect(first.status).toBe("issued");
    const reversal = await sendWebhook("charge.refunded", {
      id: nextId("charge"),
      amount: 500,
      amount_refunded: 500,
      payment_intent: sourcePurchase!.stripePaymentIntentId,
    });
    expect(reversal.status).toBe(200);
    expect((await getComputeCreditAccount(cappedUser))).toMatchObject({ availableMicros: 5_000_000 });

    const cappedCreate = vi.fn();
    const capped = await evaluateComputeAutoReplenishment(cappedUser, {
      allowInactiveTest: true,
      stripe: { paymentMethods: { list: vi.fn().mockResolvedValue({ data: [{ id: "pm_cap" }] }) }, paymentIntents: { create: cappedCreate } },
    });
    expect(capped.status).toBe("monthly_cap_reached");
    expect(cappedCreate).not.toHaveBeenCalled();
    expect((await getComputeCreditAccount(cappedUser))).toMatchObject({ availableMicros: 5_000_000 });

    const emergencyUser = await fundedUser(5_000_000);
    const [emergencySource] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, emergencyUser)).limit(1);
    await db.update(computeCreditPurchasesTable).set({ stripeCustomerId: "cus_compute_emergency" }).where(eq(computeCreditPurchasesTable.id, emergencySource!.id));
    await configureComputeReplenishment(emergencyUser, { enabled: true, customerAuthorized: true, thresholdMicros: 6_000_000, amountMicros: 5_000_000, monthlyCapMicros: 10_000_000, stripeCustomerId: "cus_compute_emergency", paymentMethodId: "pm_emergency" });
    await setComputeEmergencySpendBlocked(emergencyUser, true);
    const emergencyCreate = vi.fn();
    const emergency = await evaluateComputeAutoReplenishment(emergencyUser, {
      allowInactiveTest: true,
      stripe: { paymentMethods: { list: vi.fn().mockResolvedValue({ data: [{ id: "pm_emergency" }] }) }, paymentIntents: { create: emergencyCreate } },
    });
    expect(emergency.status).toBe("emergency_blocked");
    expect(emergencyCreate).not.toHaveBeenCalled();
  });

  it("issues delayed automatic replenishment only after verified payment confirmation", async () => {
    const userId = await fundedUser(5_000_000);
    const [sourcePurchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    await db.update(computeCreditPurchasesTable).set({ stripeCustomerId: "cus_compute_delayed" }).where(eq(computeCreditPurchasesTable.id, sourcePurchase!.id));
    await configureComputeReplenishment(userId, { enabled: true, customerAuthorized: true, thresholdMicros: 6_000_000, amountMicros: 5_000_000, monthlyCapMicros: 10_000_000, stripeCustomerId: "cus_compute_delayed", paymentMethodId: "pm_delayed" });
    const paymentIntentId = nextId("pi_delayed");
    const paymentIntentsCreate = vi.fn().mockResolvedValue({ id: paymentIntentId, status: "processing", amount: 500 });
    const result = await evaluateComputeAutoReplenishment(userId, {
      allowInactiveTest: true,
      stripe: { paymentMethods: { list: vi.fn().mockResolvedValue({ data: [{ id: "pm_delayed" }] }) }, paymentIntents: { create: paymentIntentsCreate } },
    });
    expect(result.status).toBe("payment_pending");
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 5_000_000 });
    const [autoPurchase] = await db.select().from(computeCreditPurchasesTable).where(and(eq(computeCreditPurchasesTable.userId, userId), eq(computeCreditPurchasesTable.status, "payment_pending"))).limit(1);
    const confirmed = await sendWebhook("payment_intent.succeeded", {
      id: paymentIntentId,
      amount: 500,
      currency: "usd",
      metadata: { kind: "compute_credit_purchase", purchaseId: autoPurchase!.purchaseId, userId: String(userId), automaticReplenishment: "true" },
    });
    expect(confirmed.status).toBe(200);
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 10_000_000 });
    await sendWebhook("payment_intent.succeeded", {
      id: paymentIntentId,
      amount: 500,
      currency: "usd",
      metadata: { kind: "compute_credit_purchase", purchaseId: autoPurchase!.purchaseId, userId: String(userId), automaticReplenishment: "true" },
    });
    expect((await getComputeCreditAccount(userId))).toMatchObject({ availableMicros: 10_000_000 });
  });

  it("enforces customer and global emergency spending controls", async () => {
    const userId = await fundedUser(5_000_000);
    const providerId = nextId("provider");
    await seedRateAndGlobalLimit(providerId);
    await setComputeEmergencySpendBlocked(userId, true);
    const customerBlocked = await createSession(userId, "customer-emergency");
    expect(await reserveComputeCreditsForSession(customerBlocked.session, { providerId })).toMatchObject({ authorized: false, code: "emergency_spend_blocked" });
    await setComputeEmergencySpendBlocked(userId, false);

    const adminId = await makeUser("SUPER_ADMIN");
    try {
      const enable = await request(app).post("/api/compute/credits/global-emergency-spend-block").set(auth(adminId)).send({ blocked: true });
      expect(enable.status).toBe(200);
      const globallyBlocked = await createSession(userId, "global-emergency");
      expect(await reserveComputeCreditsForSession(globallyBlocked.session, { providerId })).toMatchObject({ authorized: false, code: "global_emergency_spend_blocked" });
    } finally {
      await request(app).post("/api/compute/credits/global-emergency-spend-block").set(auth(adminId)).send({ blocked: false });
    }
  });

  it("rejects resource overrides above the maximum permitted machine specification", async () => {
    const userId = await makeUser();
    await expect(createComputeSessionIntent(userId, {
      profileKey: "standard_business_operations",
      idempotencyKey: nextId("too-large"),
      maximumAuthorizedCostMicros: "1200000",
      shutdownAllowanceMicros: "100000",
      resourceOverrides: { cpuCount: 3 },
    })).rejects.toMatchObject({ code: "resource_limit_exceeded" });
    await expect(createComputeSessionIntent(userId, {
      profileKey: "standard_business_operations",
      idempotencyKey: nextId("gpu"),
      maximumAuthorizedCostMicros: "1200000",
      shutdownAllowanceMicros: "100000",
      resourceOverrides: { gpu: true },
    })).rejects.toMatchObject({ code: "resource_limit_exceeded" });
  });




  it("reverses a linked off-session compute charge even without checkout-session metadata", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    stripeMock.sessionsList.mockResolvedValue({ data: [] });
    const response = await sendWebhook("charge.refunded", {
      id: nextId("offsession-charge"),
      amount: 1000,
      amount_refunded: 400,
      payment_intent: purchase!.stripePaymentIntentId,
    });
    expect(response.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(6_000_000);
    const [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase!.id));
    expect(updated).toMatchObject({ status: "partially_refunded", reversedMicros: 4_000_000, debitedMicros: 4_000_000 });
  });

  it("reverses only the exact disputed amount when a partial dispute is lost", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    stripeMock.sessionsList.mockResolvedValue({ data: [{ id: purchase!.stripeCheckoutSessionId, metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) } }] });
    const charge = { id: nextId("charge"), amount: 1000, payment_intent: purchase!.stripePaymentIntentId };
    const disputeId = nextId("partial-dispute");
    await sendWebhook("charge.dispute.created", { id: disputeId, charge, amount: 400, status: "needs_response" });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(6_000_000);
    await sendWebhook("charge.dispute.closed", { id: disputeId, charge, amount: 400, status: "lost" });
    const account = await getComputeCreditAccount(userId);
    expect(account).toMatchObject({ availableMicros: 6_000_000, lifetimeDisputedMicros: 4_000_000 });
    const [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase!.id));
    expect(updated).toMatchObject({ status: "partially_refunded", reversedMicros: 4_000_000, heldMicros: 0, debitedMicros: 4_000_000 });
    const chargebacks = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.entryType, "chargeback_reversal")));
    expect(chargebacks.filter((entry) => entry.availableDeltaMicros !== 0)).toHaveLength(0);
  });


  it("ignores late payment failure events after credits were already issued", async () => {
    const userId = await fundedUser(10_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)).limit(1);
    await sendWebhook("payment_intent.payment_failed", {
      id: purchase!.stripePaymentIntentId,
      metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) },
      last_payment_error: { message: "late conflicting failure" },
    });
    await sendWebhook("checkout.session.expired", {
      id: purchase!.stripeCheckoutSessionId,
      metadata: { kind: "compute_credit_purchase", purchaseId: purchase!.purchaseId, userId: String(userId) },
      payment_intent: purchase!.stripePaymentIntentId,
    });
    const [updated] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.id, purchase!.id));
    expect(updated).toMatchObject({ status: "issued", issuedMicros: 10_000_000 });
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(10_000_000);
  });

  it("handles an out-of-order partial refund before delayed checkout completion without fabricating balances", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("out-of-order");
    const checkoutSessionId = `cs_${purchaseId}`;
    const paymentIntentId = `pi_${purchaseId}`;
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 10_000_000,
      status: "checkout_created",
      stripeCheckoutSessionId: checkoutSessionId,
      stripeCustomerId: `cus_${purchaseId}`,
      idempotencyKey: purchaseId,
    });
    const metadata = { kind: "compute_credit_purchase", purchaseId, userId: String(userId) };
    stripeMock.sessionsList.mockResolvedValue({ data: [{ id: checkoutSessionId, metadata }] });
    const sessionListCallsBefore = stripeMock.sessionsList.mock.calls.length;
    const refund = await sendWebhook("charge.refunded", {
      id: nextId("charge"),
      amount: 1000,
      amount_refunded: 400,
      payment_intent: paymentIntentId,
      customer: `cus_${purchaseId}`,
    });
    expect(refund.status).toBe(200);
    // One pre-transaction metadata lookup is expected; reverse handling must not repeat Stripe API calls inside the webhook transaction.
    expect(stripeMock.sessionsList.mock.calls.length).toBe(sessionListCallsBefore + 1);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(-4_000_000);
    const completion = await sendWebhook("checkout.session.completed", {
      id: checkoutSessionId,
      amount_total: 1000,
      currency: "usd",
      payment_status: "paid",
      payment_intent: paymentIntentId,
      metadata,
    });
    expect(completion.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(6_000_000);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(purchase).toMatchObject({ status: "partially_refunded", issuedMicros: 10_000_000, reversedMicros: 4_000_000, debitedMicros: 4_000_000 });
  });

  it("represents corrections only as traceable compensating ledger entries", async () => {
    const userId = await fundedUser(5_000_000);
    const adminId = await makeUser("SUPER_ADMIN");
    const [issue] = await db.select().from(computeCreditLedgerEntriesTable)
      .where(and(eq(computeCreditLedgerEntriesTable.userId, userId), eq(computeCreditLedgerEntriesTable.entryType, "purchase_issue")))
      .limit(1);
    const key = nextId("correction");
    const correction = await request(app).post("/api/compute/credits/corrections").set(auth(adminId)).send({
      customerUserId: userId,
      correctionOfEntryId: issue!.entryId,
      amountMicros: 1_000_000,
      direction: "credit",
      reason: "offline accounting review correction",
      idempotencyKey: key,
    });
    expect(correction.status).toBe(201);
    expect(correction.body.entry).toMatchObject({
      entryType: "adjustment_correction",
      correctionOfEntryId: issue!.entryId,
      availableDeltaMicros: 1_000_000,
      actorType: "admin",
      actorUserId: adminId,
    });
    const duplicate = await request(app).post("/api/compute/credits/corrections").set(auth(adminId)).send({
      customerUserId: userId,
      correctionOfEntryId: issue!.entryId,
      amountMicros: 1_000_000,
      direction: "credit",
      reason: "offline accounting review correction",
      idempotencyKey: key,
    });
    expect(duplicate.status).toBe(200);
    expect((await getComputeCreditAccount(userId)).availableMicros).toBe(6_000_000);
    const [original] = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.entryId, issue!.entryId));
    expect(original).toMatchObject({ entryType: "purchase_issue", availableDeltaMicros: 5_000_000 });
  });


  it("enforces immutable ledger entries at the database layer", async () => {
    const userId = await fundedUser(5_000_000);
    const [entry] = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.userId, userId)).limit(1);
    expect(entry).toBeTruthy();
    let updateError: unknown;
    try {
      await db.update(computeCreditLedgerEntriesTable).set({ amountMicros: 1 }).where(eq(computeCreditLedgerEntriesTable.id, entry!.id));
    } catch (error) { updateError = error; }
    expect(String((updateError as any)?.cause?.message ?? updateError)).toContain("immutable");
    let deleteError: unknown;
    try {
      await db.delete(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.id, entry!.id));
    } catch (error) { deleteError = error; }
    expect(String((deleteError as any)?.cause?.message ?? deleteError)).toContain("immutable");
  });

  it("keeps owner accounting separate and auditable", async () => {
    const adminId = createdUserIds[0]!;
    await db.update(usersTable).set({ role: "SUPER_ADMIN" }).where(eq(usersTable.id, adminId));
    const response = await request(app).get("/api/compute/credits/owner-report").set(auth(adminId));
    expect(response.status).toBe(200);
    expect(response.body.separation.aiCredits).toContain("separate");
    expect(response.body.totals).toHaveProperty("reservedMicros");
    expect(response.body.totals).toHaveProperty("lifetimePurchasedMicros");
    expect(response.body.totals).toHaveProperty("negativeAvailableLiabilityMicros");
    expect(response.body.totals).toHaveProperty("activeReservationExposureMicros");
    expect(response.body.totals).toHaveProperty("unreconciledReservationExposureMicros");
    const userId = await makeUser();
    const denied = await request(app).get("/api/compute/credits/owner-report").set(auth(userId));
    expect(denied.status).toBe(403);
  });
});
