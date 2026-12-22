import { Router, type IRouter } from "express";
import { serialize } from "../lib/serialize";
import { eq, and, inArray, sql } from "drizzle-orm";
import { db, subscriptionsTable, usersTable, processedStripeEventsTable, blueprintsTable, blueprintPurchasesTable, notificationsTable, referralEventsTable, referralCodesTable } from "@workspace/db";
import { z } from "zod";
import { getUncachableStripeClient } from "../lib/stripe";
import type Stripe from "stripe";
import { adjustCredits, adjustWalletCredits, tierAllotment, type DbExecutor } from "../lib/credits";
import { notifyAdmins } from "../lib/admin-alerts";
import { recordCardSaleEarning, reverseCardSaleEarning, holdCardSaleEarning, syncAccountStatus } from "../lib/creator-payouts";
import { requireAuthActive } from "../lib/auth";
import { requireCheckoutOpen } from "../lib/rollout";
import { notifyUser } from "../lib/notify";
import { hasOperationsModeAccess } from "../lib/operations-gate";
import {
  applyComputeDisputeTx,
  computePurchaseExistsForPaymentRefTx,
  computePurchaseLinkedToPaymentIntentTx,
  prepareComputeChargeEvidence,
  processComputeChargeSucceededTx,
  processComputeCheckoutFailureTx,
  processComputeCheckoutSessionTx,
  processComputePaymentIntentFailureTx,
  processComputePaymentIntentSucceededTx,
  reverseComputePurchaseChargeTx,
} from "../lib/compute/credits";

const router: IRouter = Router();

// Tier config — 3 paid tiers matching the Stripe product catalogue.
// Price IDs are loaded from env vars at runtime (set STRIPE_PRICE_BUILDER,
// STRIPE_PRICE_OPERATOR, STRIPE_PRICE_EMPIRE in Replit Secrets).
const TIER_CONFIG: Record<string, { tier: string; name: string; amount: number }> = {
  builder:  { tier: "builder",  name: "Builder",  amount: 2900  }, // $29/mo
  operator: { tier: "operator", name: "Operator", amount: 9900  }, // $99/mo
  empire:   { tier: "empire",   name: "Empire",   amount: 49900 }, // $499/mo
  // Legacy aliases — kept so any existing Stripe webhook events continue to resolve
  pro:      { tier: "builder",  name: "Builder",  amount: 2900  },
  starter:  { tier: "builder",  name: "Builder",  amount: 2900  },
};

// What appears on the Stripe-hosted checkout page — must stay in sync with PricingPage.jsx.
const TIER_DISPLAY: Record<string, { productName: string; description: string }> = {
  builder:  {
    productName: "Starks Global Group — Builder Plan",
    description: "1,000 monthly AI credits · Build up to 5 systems · Full ASH AI Agent access · Revenue dashboard · System health monitoring · Email support",
  },
  operator: {
    productName: "Starks Global Group — Operator Plan",
    description: "5,000 monthly AI credits · Build up to 25 systems · Priority build queue · Advanced revenue intelligence · Team management · Email & chat support",
  },
  empire:   {
    productName: "Starks Global Group — Empire Plan",
    description: "25,000 monthly AI credits · Unlimited system builds & hosting · Unlimited integrations · Priority AI processing · White label ready · API access · Custom onboarding · Priority support",
  },
};

function getPriceId(tier: string): string | null {
  // Normalise legacy aliases to canonical tier name
  const canonical =
    tier === "starter" || tier === "pro" ? "builder" :
    tier;
  const envMap: Record<string, string | undefined> = {
    builder:  process.env.STRIPE_PRICE_BUILDER  ?? process.env.STRIPE_PRICE_PRO ?? process.env.STRIPE_PRICE_STARTER,
    operator: process.env.STRIPE_PRICE_OPERATOR,
    empire:   process.env.STRIPE_PRICE_EMPIRE   ?? process.env.STRIPE_PRICE_OPERATOR,
  };
  return envMap[canonical] || null;
}

// Reverse-map a Stripe price ID back to an internal tier name.
function getTierFromPriceId(priceId: string): string | null {
  const reverseMap: Record<string, string> = {};
  const builder  = process.env.STRIPE_PRICE_BUILDER  ?? process.env.STRIPE_PRICE_PRO ?? process.env.STRIPE_PRICE_STARTER;
  const operator = process.env.STRIPE_PRICE_OPERATOR;
  const empire   = process.env.STRIPE_PRICE_EMPIRE   ?? process.env.STRIPE_PRICE_OPERATOR;
  if (builder)  reverseMap[builder]  = "builder";
  if (operator) reverseMap[operator] = "operator";
  if (empire)   reverseMap[empire]   = "empire";
  return reverseMap[priceId] ?? null;
}

// GET /api/subscriptions/me
router.get("/subscriptions/me", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const [sub] = await db.select().from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
  res.json({ subscription: sub ? serialize(sub) : null });
});

// POST /api/subscriptions/checkout
router.post("/subscriptions/checkout", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  if (!(await requireCheckoutOpen(userId, res))) return;

  const schema = z.object({ tier: z.enum(["pro", "empire", "starter", "operator", "builder"]) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid tier" }); return; }

  const priceId = getPriceId(parsed.data.tier);
  if (!priceId) {
    res.status(503).json({
      error: "Stripe price IDs not yet configured. Create products in your Stripe dashboard and set the STRIPE_PRICE_* environment variables.",
      code: "stripe_prices_not_configured",
    });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) { res.status(404).json({ error: "User not found" }); return; }

  const plan = TIER_CONFIG[parsed.data.tier];

  try {
    const stripe = await getUncachableStripeClient();

    // Sync the Stripe product name + description to match what PricingPage shows.
    // Do this before creating the session so the checkout page is always consistent.
    const display = TIER_DISPLAY[plan.tier];
    if (display) {
      try {
        const price = await stripe.prices.retrieve(priceId, { expand: ["product"] });
        const product = price.product;
        if (product && typeof product !== "string" && !("deleted" in product)) {
          await stripe.products.update(product.id, {
            name: display.productName,
            description: display.description,
          });
        }
      } catch (syncErr) {
        // Non-fatal: log and continue — checkout can still proceed with whatever name is in Stripe
        req.log.warn({ syncErr }, "Could not sync Stripe product metadata; continuing with checkout");
      }
    }

    // Get or create Stripe customer
    let customerId: string;
    const [existingSub] = await db.select().from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
    if (existingSub?.stripeCustomerId) {
      customerId = existingSub.stripeCustomerId;
    } else {
      const customer = await stripe.customers.create({
        email: user.email,
        name: user.name || user.email,
        metadata: { userId: String(userId) },
      });
      customerId = customer.id;
    }

    const domain = process.env.REPLIT_DOMAINS?.split(",")[0];
    const baseUrl = domain ? `https://${domain}` : "http://localhost:80";

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "subscription",
      payment_method_types: ["card"],
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${baseUrl}/subscribe/success?session_id={CHECKOUT_SESSION_ID}&tier=${plan.tier}`,
      cancel_url: `${baseUrl}/subscribe/cancel`,
      metadata: { userId: String(userId), tier: plan.tier },
      subscription_data: { metadata: { userId: String(userId), tier: plan.tier } },
    });

    res.json({ url: session.url, sessionId: session.id });
  } catch (err: any) {
    req.log.error({ err }, "Stripe checkout error");
    const msg = err?.message?.includes("not found")
      ? "Stripe connection unavailable. Contact support to upgrade manually."
      : "Failed to create checkout session. Please try again.";
    res.status(500).json({ error: msg });
  }
});

// POST /api/stripe/webhook — raw body captured in app.ts before JSON parser
type StripeClient = Awaited<ReturnType<typeof getUncachableStripeClient>>;
type AfterCommit = Array<() => Promise<unknown>>;
type StripeWebhookTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const usd = (cents: number) => `$${((cents ?? 0) / 100).toFixed(2)}`;

/** Take back up to `credits` without driving the balance negative. Returns what was taken. */
async function takeBackCredits(
  tx: DbExecutor, userId: number, credits: number, pool: "monthly" | "wallet", reason: string,
): Promise<number> {
  if (credits <= 0) return 0;
  const col = pool === "wallet" ? usersTable.walletBalance : usersTable.creditsBalance;
  const [u] = await tx.select({ b: col }).from(usersTable).where(eq(usersTable.id, userId)).for("update");
  const amount = Math.min(credits, Math.max(0, u?.b ?? 0));
  if (amount > 0) {
    if (pool === "wallet") await adjustWalletCredits(userId, -amount, { reason }, tx);
    else await adjustCredits(userId, -amount, "admin_adjust", { reason }, tx);
  }
  return amount;
}

/** Who paid, and for what: the Checkout Session behind a one-off charge, else the subscription customer. */
async function chargeOwner(tx: DbExecutor, stripe: StripeClient, charge: any, prefetchedSession?: any): Promise<{ userId: number; session: any }> {
  let session: any = prefetchedSession ?? null;
  if (!prefetchedSession && charge.payment_intent) {
    const list = await stripe.checkout.sessions.list({ payment_intent: String(charge.payment_intent), limit: 1 });
    session = list.data?.[0] ?? null;
  }
  let userId = Number(session?.metadata?.userId) || 0;
  if (!userId && charge.customer) {
    const [sub] = await tx.select({ userId: subscriptionsTable.userId }).from(subscriptionsTable)
      .where(eq(subscriptionsTable.stripeCustomerId, String(charge.customer)));
    userId = sub?.userId ?? 0;
  }
  return { userId, session };
}

/** The Stripe subscription a charge paid for (via its invoice), or null for one-off payments. */
async function chargeSubscriptionId(stripe: StripeClient, charge: any, session: any): Promise<string | null> {
  if (session?.subscription) return String(session.subscription);
  try {
    let invoiceId: string | null = typeof charge.invoice === "string" ? charge.invoice : charge.invoice?.id ?? null;
    if (!invoiceId && charge.payment_intent) {
      const paid = await stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: String(charge.payment_intent) }, limit: 1,
      });
      const inv = paid.data?.[0]?.invoice;
      invoiceId = typeof inv === "string" ? inv : inv?.id ?? null;
    }
    if (!invoiceId) return null;
    const invoice: any = await stripe.invoices.retrieve(invoiceId);
    const sub = invoice.parent?.subscription_details?.subscription ?? invoice.subscription;
    return sub ? (typeof sub === "string" ? sub : sub.id) : null;
  } catch (err: any) {
    // Unknown means "can't tell which plan this paid for": fail so Stripe retries, rather than cancel the current plan.
    if (err?.code === "resource_missing") return null;
    throw err;
  }
}


/** Re-derive a user's paid access from their current subscription row. */
async function restoreMembership(tx: DbExecutor, userId: number): Promise<void> {
  const [sub] = await tx.select({ tier: subscriptionsTable.tier, status: subscriptionsTable.status })
    .from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
  const tier = sub && ["active", "past_due", "trialing"].includes(sub.status ?? "") ? sub.tier : "free";
  await tx.update(usersTable).set({ membershipTier: tier ?? "free", membershipStatus: "active" }).where(eq(usersTable.id, userId));
}

async function fulfillBlueprintCheckout(
  tx: DbExecutor, stripe: StripeClient, session: Stripe.Checkout.Session, userId: number,
  afterCommit: AfterCommit, wonChargeId?: string,
): Promise<void> {
  const blueprintId = Number(session.metadata?.blueprintId);
  const paymentRef = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (!userId || !blueprintId || !paymentRef || session.payment_status !== "paid") return;

  // Full refunds take this same lock before looking up the entitlement.
  const [bp] = await tx.select().from(blueprintsTable).where(eq(blueprintsTable.id, blueprintId)).for("update");
  if (!bp) return;
  const [existing] = await tx.select({ paymentRef: blueprintPurchasesTable.paymentRef })
    .from(blueprintPurchasesTable).where(and(
      eq(blueprintPurchasesTable.blueprintId, blueprintId),
      eq(blueprintPurchasesTable.buyerUserId, userId),
    ));
  if (existing?.paymentRef === paymentRef || existing?.paymentRef === session.id) return;

  const intent = await stripe.paymentIntents.retrieve(paymentRef, { expand: ["latest_charge"] });
  const charge = intent.latest_charge;
  if (!charge || typeof charge === "string") throw new Error("Stripe did not return the settled blueprint charge");
  if (charge.refunded || (charge.disputed && charge.id !== wonChargeId)) return;

  const amountTotal = session.amount_total ?? 0;
  const priceCredits = bp.priceCredits ?? 0;
  const [purchase] = await tx.insert(blueprintPurchasesTable).values({
    blueprintId,
    buyerUserId: userId,
    authorUserId: bp.authorUserId,
    priceCredits,
    paymentRef,
  }).onConflictDoNothing().returning();
  if (!purchase) {
    afterCommit.push(() => notifyAdmins({
      title: "Review blueprint payment for existing access",
      message: `User #${userId} has payment ${paymentRef} (${usd(amountTotal)}) for blueprint #${blueprintId}, which they already own. Verify that it is a separate charge before issuing a refund in Stripe.`,
      dedupeKey: `duplicate_blueprint_payment_${paymentRef}`, linkUrl: "/admin/stripe",
    }));
    return;
  }
  await tx.update(blueprintsTable).set({ salesCount: sql`${blueprintsTable.salesCount} + 1` })
    .where(eq(blueprintsTable.id, blueprintId));
  if (bp.authorUserId) {
    const authorUserId = bp.authorUserId;
    const earnedCents = await recordCardSaleEarning(tx, {
      creatorId: authorUserId, blueprintId, buyerUserId: userId, paymentRef, grossCents: amountTotal,
    });
    afterCommit.push(() => db.insert(notificationsTable).values({
      userId: authorUserId,
      title: "Blueprint Sold!",
      message: `Your blueprint "${bp.name}" was purchased via card. You earned ${usd(earnedCents)}, payable from Creator Payouts once the refund window passes.`,
      linkUrl: "/creator-payouts",
      notificationType: "success",
      read: false,
    }));
  }
}

/**
 * Undo what a fully refunded or charged-back payment granted: wallet top-ups are taken back,
 * blueprint purchases are revoked along with the creator's share, and subscription payments
 * end the plan (back to free), take back that period's credits and cancel the Stripe subscription.
 */
async function reverseCharge(
  tx: StripeWebhookTx, stripe: StripeClient, charge: any, why: "refund" | "chargeback", afterCommit: AfterCommit, log: any, eventId?: string, reversalAmountCents?: number, prefetchedSession?: any,
): Promise<void> {
  const label = why === "refund" ? "Refund" : "Chargeback";
  const { userId, session } = await chargeOwner(tx, stripe, charge, prefetchedSession);
  const meta = session?.metadata ?? {};
  const computePurchaseLinked = await computePurchaseLinkedToPaymentIntentTx(tx, charge.payment_intent ? String(charge.payment_intent) : null);
  if (meta.kind === "compute_credit_purchase" || computePurchaseLinked) {
    const computeReversal = await reverseComputePurchaseChargeTx(tx, { charge, session, why, eventId, reversalAmountCents });
    const detail = computeReversal.detail ?? "compute credit reversal recorded";
    log.info({ userId, chargeId: charge.id, why, detail }, "Stripe charge reversed");
    afterCommit.push(() => notifyAdmins({
      title: `Stripe ${why}: ${usd(charge.amount)}`,
      message: `${label} on charge ${charge.id}${userId ? ` for user #${userId}` : ""}: ${detail}.`,
      dedupeKey: `${why}_${charge.id}`, linkUrl: "/admin/stripe",
      metadata: { chargeId: charge.id, userId: userId || null },
    }));
    return;
  }
  if (!userId) {
    afterCommit.push(() => notifyAdmins({
      title: `Stripe ${why} for an unknown customer`,
      message: `${label} of ${usd(charge.amount)} on charge ${charge.id} couldn't be matched to a user. Review it in Stripe and adjust access manually.`,
      dedupeKey: `${why}_unmatched_${charge.id}`, linkUrl: "/admin/stripe",
      metadata: { chargeId: charge.id, customerId: charge.customer ?? null },
    }));
    return;
  }

  let detail: string;
  let chargeSub: string | null = null;
  if (meta.kind === "wallet_purchase") {
    const credits = Number(meta.credits) || 0;
    const taken = await takeBackCredits(tx, userId, credits, "wallet", `${label}: wallet top-up of ${credits} credits`);
    detail = `took back ${taken} of ${credits} wallet credits`;
  } else if (meta.kind === "blueprint_purchase") {
    const blueprintId = Number(meta.blueprintId);
    await tx.select({ id: blueprintsTable.id }).from(blueprintsTable)
      .where(eq(blueprintsTable.id, blueprintId)).for("update");
    // Creator earnings can outlive the blueprint and its purchase rows.
    const refs = [charge.payment_intent, session?.id].filter(Boolean).map(String);
    const [purchase] = refs.length ? await tx.delete(blueprintPurchasesTable)
      .where(and(
        eq(blueprintPurchasesTable.blueprintId, blueprintId),
        eq(blueprintPurchasesTable.buyerUserId, userId),
        inArray(blueprintPurchasesTable.paymentRef, refs),
      ))
      .returning() : [];
    const cashReversed = await reverseCardSaleEarning(tx, refs, `${label}: sale refunded`);
    if (purchase) {
      await tx.update(blueprintsTable)
        .set({ salesCount: sql`GREATEST(${blueprintsTable.salesCount} - 1, 0)` })
        .where(eq(blueprintsTable.id, blueprintId));
    }
    detail = purchase
      ? `revoked blueprint #${blueprintId}${cashReversed ? " and reversed the creator's cash earning" : ""}`
      : `no entitlement matched this payment for blueprint #${blueprintId}${cashReversed ? "; reversed the creator's cash earning" : ""}. Review older purchases without payment references in Stripe.`;
  } else if ((chargeSub = await chargeSubscriptionId(stripe, charge, session)) || charge.invoice || session?.mode === "subscription" || meta.tier) {
    const [sub] = await tx.select().from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
    if (chargeSub && sub?.stripeSubscriptionId && chargeSub !== sub.stripeSubscriptionId) {
      // A payment for an earlier subscription: the current plan was paid for separately.
      detail = `payment belonged to earlier subscription ${chargeSub}; current plan left unchanged`;
      log.info({ userId, chargeId: charge.id, why, detail }, "Stripe charge reversed");
      afterCommit.push(() => notifyAdmins({
        title: `Stripe ${why}: ${usd(charge.amount)}`,
        message: `${label} on charge ${charge.id} for user #${userId}: ${detail}.`,
        dedupeKey: `${why}_${charge.id}`, linkUrl: "/admin/stripe",
        metadata: { chargeId: charge.id, userId },
      }));
      return;
    }
    const tier = sub?.tier ?? meta.tier ?? "free";
    const taken = tier === "free" ? 0
      : await takeBackCredits(tx, userId, tierAllotment(tier), "monthly", `${label}: ${tier} plan payment`);
    await tx.update(subscriptionsTable).set({ status: "inactive", tier: "free" }).where(eq(subscriptionsTable.userId, userId));
    await tx.update(usersTable).set({ membershipTier: "free", membershipStatus: "active" }).where(eq(usersTable.id, userId));
    const subscriptionId = chargeSub ?? sub?.stripeSubscriptionId ?? (session?.subscription ? String(session.subscription) : null);
    if (subscriptionId) {
      afterCommit.push(async () => {
        try {
          await stripe.subscriptions.cancel(subscriptionId);
        } catch (err: any) {
          if (err?.code === "resource_missing" || /cancel/i.test(String(err?.message))) return;
          await notifyAdmins({
            title: "Couldn't cancel a refunded subscription",
            message: `User #${userId} was moved to free after a ${why}, but Stripe subscription ${subscriptionId} couldn't be cancelled (${String(err?.message ?? err).slice(0, 150)}). Cancel it in Stripe so they aren't charged again.`,
            dedupeKey: `${why}_cancel_failed_${subscriptionId}`, linkUrl: "/admin/stripe",
          });
        }
      });
    }
    detail = `moved from ${tier} to free and took back ${taken} plan credits`;
  } else {
    detail = "no matching purchase found; access unchanged";
  }

  log.info({ userId, chargeId: charge.id, why, detail }, "Stripe charge reversed");
  afterCommit.push(() => notifyAdmins({
    title: `Stripe ${why}: ${usd(charge.amount)}`,
    message: `${label} on charge ${charge.id} for user #${userId}: ${detail}.`,
    dedupeKey: `${why}_${charge.id}`, linkUrl: "/admin/stripe",
    metadata: { chargeId: charge.id, userId },
  }));
}

router.post("/stripe/webhook", async (req, res): Promise<void> => {
  let verified = false;
  try {
    const stripe = await getUncachableStripeClient();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const isProduction = process.env.REPLIT_DEPLOYMENT === "1" || process.env.NODE_ENV === "production";

    if (!webhookSecret) {
      if (isProduction) {
        // Refuse to process unverified webhooks in production — they could be forged to mint credits.
        req.log.error("STRIPE_WEBHOOK_SECRET not set in production; rejecting unverified webhook");
        res.status(503).json({ error: "Webhook signature verification not configured" });
        return;
      }
      // No webhook secret configured yet — accept and process without verification (dev only)
      req.log.warn("STRIPE_WEBHOOK_SECRET not set, skipping signature verification (dev only)");
    }

    // STRIPE_TEST_WEBHOOK_SECRET: secondary secret for a registered test-mode webhook endpoint.
    // Only active in non-production environments. In production, only STRIPE_WEBHOOK_SECRET is
    // accepted — preventing any test-mode event from being processed on live infrastructure.
    const testWebhookSecret = !isProduction ? process.env.STRIPE_TEST_WEBHOOK_SECRET : undefined;

    let event: any;
    if (webhookSecret) {
      const sig = req.headers["stripe-signature"] as string;
      const rawBody = (req as any).rawBody || req.body;
      try {
        event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
      } catch (primaryErr) {
        // Non-production only: try the test-mode endpoint secret if the primary fails.
        // This allows real Stripe-originated test-mode webhooks (from a registered test
        // endpoint) to be verified without replacing the live-mode STRIPE_WEBHOOK_SECRET.
        if (testWebhookSecret) {
          event = stripe.webhooks.constructEvent(rawBody, sig, testWebhookSecret);
          req.log.info("Stripe webhook verified with STRIPE_TEST_WEBHOOK_SECRET (test-mode endpoint)");
        } else {
          throw primaryErr;
        }
      }
    } else {
      event = req.body;
    }

    // Claim the event and apply it in ONE transaction: if anything fails the
    // claim rolls back with the partial writes, so Stripe's retry re-applies
    // the event cleanly; a concurrent duplicate waits on the unique key and
    // then sees the committed claim.
    verified = true;
    // Best-effort side effects (notifications, referral rewards) run only after
    // the transaction commits. A failed statement inside the transaction aborts
    // it, so nothing that may fail non-fatally is allowed to run on `tx`.
    const afterCommit: Array<() => Promise<unknown>> = [];
    const computeChargeEvidence = event.type === "charge.succeeded" || event.type === "charge.refunded"
      ? await prepareComputeChargeEvidence(event.data.object as any, stripe as never, { includeProcessorFee: event.type === "charge.succeeded" })
      : null;
    const duplicate = await db.transaction(async (tx) => {
      if (event.id) {
        const [inserted] = await tx
          .insert(processedStripeEventsTable)
          .values({ eventId: String(event.id) })
          .onConflictDoNothing()
          .returning();
        if (!inserted) return true;
      }

      if (event.type === "checkout.session.completed") {
        const session = event.data.object as any;
        let userId = Number(session.metadata?.userId) || 0;
        const tier = session.metadata?.tier as string;
        const customerId = session.customer as string;
        const subscriptionId = session.subscription as string;
        const amountTotal: number = session.amount_total ?? 0;

        // Fallback: if no userId in metadata, look up user by Stripe customer email.
        // This handles payments made outside the normal logged-in checkout flow.
        let resolvedStripeEmail: string | null = null;
        if (!userId && customerId) {
          try {
            const stripeCust = await stripe.customers.retrieve(customerId);
            if (stripeCust && !("deleted" in stripeCust) && stripeCust.email) {
              resolvedStripeEmail = stripeCust.email;
              const email = stripeCust.email;
              // Savepoint: a failed lookup must not abort the outer transaction.
              const [found] = await tx.transaction((sp) =>
                sp.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.email, email)),
              );
              if (found) {
                userId = found.id;
                req.log.info({ userId, email: resolvedStripeEmail, customerId }, "Resolved userId from Stripe customer email (no metadata userId)");
              } else {
                req.log.warn({ email: resolvedStripeEmail, customerId }, "checkout.session.completed: Stripe customer email not found in users table — manual provisioning required");
              }
            }
          } catch (lookupErr) {
            req.log.warn({ lookupErr, customerId }, "Could not resolve userId from Stripe customer");
          }
        }

        // If we still have no userId after all resolution attempts and this was a real
        // (non-$0) charge, proactively alert all SUPER_ADMIN users so they can manually
        // provision the customer before a chargeback or support ticket arrives.
        if (!userId && amountTotal > 0 && session.payment_status === "paid") {
          const emailPart = resolvedStripeEmail ? ` (${resolvedStripeEmail})` : "";
          req.log.warn(
            { customerId, email: resolvedStripeEmail, amountTotal, sessionId: session.id },
            "checkout.session.completed: real payment received but userId unresolvable — notifying admins",
          );
          afterCommit.push(async () => {
            try {
              const superAdmins = await db
                .select({ id: usersTable.id })
                .from(usersTable)
                .where(eq(usersTable.role, "SUPER_ADMIN"));

              // Derive the tier from the subscription items if available, otherwise fall
              // back to session metadata (may be undefined for external payments).
              let sessionTier: string | null = tier ?? null;
              if (!sessionTier && subscriptionId) {
                try {
                  const stripeSub = await stripe.subscriptions.retrieve(subscriptionId);
                  const priceId = stripeSub.items.data[0]?.price?.id;
                  sessionTier = priceId ? getTierFromPriceId(priceId) : null;
                } catch { /* non-fatal */ }
              }

              for (const admin of superAdmins) {
                await notifyUser({
                  userId: admin.id,
                  title: "⚠️ Unprovisioned Stripe Payment",
                  message: `A payment of $${(amountTotal / 100).toFixed(2)} was received but the user could not be identified. Stripe customer: ${customerId ?? "unknown"}${emailPart}. Manual provisioning required.`,
                  notificationType: "error",
                  linkUrl: "/admin/stripe",
                  dedupeKey: `unprovisioned_payment_${customerId ?? session.id}`,
                  metadata: {
                    sessionId: session.id,
                    customerId: customerId ?? null,
                    stripeEmail: resolvedStripeEmail,
                    tier: sessionTier,
                    amountTotal,
                    subscriptionId: subscriptionId ?? null,
                  },
                });
              }
            } catch (notifyErr) {
              req.log.warn({ notifyErr }, "Failed to notify admins of unprovisioned Stripe payment");
            }
          });
        }

        if (session.metadata?.kind === "compute_credit_purchase") {
          await processComputeCheckoutSessionTx(tx, event, session);
        } else if (session.metadata?.kind === "blueprint_purchase") {
          await fulfillBlueprintCheckout(tx, stripe, session, userId, afterCommit);
        } else if (session.metadata?.kind === "wallet_purchase") {
          const credits = Number(session.metadata?.credits);
          if (userId && credits > 0) {
            await adjustWalletCredits(userId, credits, { reason: `Wallet top-up: ${credits} credits` }, tx);
            req.log.info({ userId, credits }, "Wallet top-up completed");
          }
        } else if (userId && tier) {
          const priceId = getPriceId(tier);
          const [sub] = await tx.select().from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
          if (sub) {
            await tx.update(subscriptionsTable)
              .set({ stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId, tier, status: "active", stripePriceId: priceId })
              .where(eq(subscriptionsTable.userId, userId));
          } else {
            await tx.insert(subscriptionsTable).values({
              userId, stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId,
              tier, status: "active", stripePriceId: priceId,
            });
          }
          await tx.update(usersTable)
            .set({ membershipTier: tier, membershipStatus: "active" })
            .where(eq(usersTable.id, userId));
          await adjustCredits(userId, tierAllotment(tier), "tier_grant", { reason: `${tier} plan credits` }, tx);
          req.log.info({ userId, tier }, "Stripe webhook: subscription activated");

          // Referral reward — award referrer on first-ever subscription activation
          // 500 bonus credits + 20% of first month as wallet credits (after commit)
          afterCommit.push(async () => {
            try {
              const [signupEvent] = await db
                .select()
                .from(referralEventsTable)
                .where(
                  and(
                    eq(referralEventsTable.referredUserId, userId),
                    eq(referralEventsTable.eventType, "signup"),
                  ),
                );
              if (!signupEvent) return;

              // Ensure this is the first conversion (idempotency)
              const [alreadyConverted] = await db
                .select({ id: referralEventsTable.id })
                .from(referralEventsTable)
                .where(
                  and(
                    eq(referralEventsTable.referrerId, signupEvent.referrerId),
                    eq(referralEventsTable.referredUserId, userId),
                    eq(referralEventsTable.eventType, "conversion"),
                  ),
                );
              if (alreadyConverted) return;

              const amountCents = Number(session.amount_total ?? 0) ||
                (TIER_CONFIG[tier]?.amount ?? 0);
              const bonusCredits = 500;
              const revenueShareCredits = Math.round(amountCents * 0.20 / 100 * 50);
              const totalCredits = bonusCredits + revenueShareCredits;

              await adjustCredits(signupEvent.referrerId, bonusCredits, "signup_grant", {
                reason: `Referral bonus — ${tier} plan signup`,
              });
              await adjustWalletCredits(signupEvent.referrerId, revenueShareCredits, {
                reason: `Referral revenue share — 20% of ${tier} first month`,
              });

              await db.insert(referralEventsTable).values({
                referrerId: signupEvent.referrerId,
                referredUserId: userId,
                eventType: "conversion",
                creditsAwarded: totalCredits,
              });

              await db
                .update(referralCodesTable)
                .set({ conversions: sql`${referralCodesTable.conversions} + 1` })
                .where(eq(referralCodesTable.userId, signupEvent.referrerId));

              await db.insert(notificationsTable).values({
                userId: signupEvent.referrerId,
                title: "Referral Earned!",
                message: `Your referral subscribed to the ${tier} plan. You earned ${bonusCredits} bonus credits + ${revenueShareCredits} wallet credits!`,
                notificationType: "success",
                read: false,
              }).catch(() => {});

              req.log.info({ referrerId: signupEvent.referrerId, userId, tier, totalCredits }, "Referral reward awarded");
            } catch (err) {
              req.log.warn({ err, userId, tier }, "Failed to process referral reward");
            }
          });
        }
      }

      if (event.type === "checkout.session.async_payment_succeeded") {
        await processComputeCheckoutSessionTx(tx, event, event.data.object as any);
      }

      if (event.type === "checkout.session.async_payment_failed" || event.type === "checkout.session.expired") {
        await processComputeCheckoutFailureTx(tx, event, event.data.object as any);
      }

      if (event.type === "customer.subscription.deleted" || event.type === "customer.subscription.paused") {
        const sub = event.data.object as any;
        const userId = Number(sub.metadata?.userId);
        if (userId) {
          await tx.update(subscriptionsTable).set({ status: "inactive", tier: "free" }).where(eq(subscriptionsTable.userId, userId));
          await tx.update(usersTable).set({ membershipTier: "free", membershipStatus: "active" }).where(eq(usersTable.id, userId));
          req.log.info({ userId }, "Subscription cancelled — user downgraded to free tier");
        }
      }

      if (event.type === "invoice.payment_succeeded") {
        const invoice = event.data.object as any;
        const billingReason: string = invoice.billing_reason ?? "";

        // subscription_create is handled by checkout.session.completed — skip to avoid double credit grant.
        // subscription_update tier changes are handled by customer.subscription.updated.
        // Only grant fresh credits on subscription_cycle (monthly/annual renewals).
        const isRenewal = billingReason === "subscription_cycle";

        const userId = Number(invoice.subscription_details?.metadata?.userId);
        if (userId) {
          await tx.update(subscriptionsTable).set({ status: "active" }).where(eq(subscriptionsTable.userId, userId));
          await tx.update(usersTable).set({ membershipStatus: "active" }).where(eq(usersTable.id, userId));

          if (isRenewal) {
            // Look up the user's current tier from the subscriptions table — most authoritative source.
            const [sub] = await tx
              .select({ tier: subscriptionsTable.tier })
              .from(subscriptionsTable)
              .where(eq(subscriptionsTable.userId, userId));
            const currentTier = sub?.tier ?? "free";
            const allotment = tierAllotment(currentTier);
            await adjustCredits(userId, allotment, "tier_grant", {
              reason: `Monthly renewal — ${currentTier} plan (${allotment} credits)`,
            }, tx);
            req.log.info({ userId, tier: currentTier, allotment, billingReason }, "Monthly credit renewal granted");
          } else {
            req.log.info({ userId, billingReason }, "Invoice paid — status re-activated (credits not re-granted)");
          }
        }
      }

      if (event.type === "customer.subscription.updated") {
        const stripeSub = event.data.object as any;
        const customerId = stripeSub.customer as string;
        const stripeStatus: string = stripeSub.status ?? "active";

        // Resolve the new price ID from the first subscription item.
        const newPriceId: string | undefined = stripeSub.items?.data?.[0]?.price?.id;
        const newTier = newPriceId ? getTierFromPriceId(newPriceId) : null;

        // Map Stripe subscription status to our internal status.
        //   active / trialing          → "active"
        //   past_due / unpaid          → "past_due"  (keep access; billing team follows up)
        //   canceled / incomplete_expired / paused → "inactive"
        //   incomplete                 → skip (checkout not finished yet)
        if (stripeStatus === "incomplete") {
          return false;
        }
        const dbStatus =
          ["active", "trialing"].includes(stripeStatus)        ? "active"   :
          ["past_due", "unpaid"].includes(stripeStatus)        ? "past_due" :
                                                                 "inactive";

        // Look up the subscription record by Stripe customer ID — this is
        // more reliable than subscription metadata because the session metadata
        // is set on checkout.session, not on the subscription object itself.
        const [existingSub] = await tx
          .select()
          .from(subscriptionsTable)
          .where(eq(subscriptionsTable.stripeCustomerId, customerId));

        if (existingSub) {
          const userId = existingSub.userId!;

          // Always sync status. Only change tier when the price maps to a known
          // tier (ignore plan changes to unrecognised prices, e.g. grandfathered).
          const subPatch: Record<string, string | null> = { status: dbStatus };
          const userPatch: Record<string, string> = {
            membershipStatus: dbStatus === "active" ? "active" : "inactive",
          };

          let lostOperationsAccess = false;
          if (newTier && newTier !== existingSub.tier) {
            subPatch.tier        = newTier;
            subPatch.stripePriceId = newPriceId ?? null;
            userPatch.membershipTier = newTier;
            // Detect a downgrade that removes ASH Operations Mode so we can warn
            // the user their autonomous automations will stop.
            lostOperationsAccess =
              hasOperationsModeAccess(existingSub.tier) && !hasOperationsModeAccess(newTier);
            req.log.info({ userId, from: existingSub.tier, to: newTier, stripeStatus, lostOperationsAccess },
              "Subscription tier changed");
          }

          await tx.update(subscriptionsTable)
            .set(subPatch)
            .where(eq(subscriptionsTable.userId, userId));
          await tx.update(usersTable)
            .set(userPatch)
            .where(eq(usersTable.id, userId));

          // Tier-change grace notification: tell the user what their plan change
          // means for their running automations, with a one-click path to restore.
          if (lostOperationsAccess) {
            afterCommit.push(() => notifyUser({
              userId,
              notificationType: "warn",
              title: "ASH Operations Mode paused after plan change",
              message: `Your plan changed to ${newTier}, which doesn't include ASH Operations Mode. Your businesses stay saved, but continuous monitoring, content, and scheduling automation are paused. Upgrade to Operator or Empire to resume.`,
              linkUrl: "/pricing",
              dedupeKey: "operations_access_lost",
            }));
          }

          req.log.info({ userId, stripeStatus, dbStatus, newTier }, "Subscription updated");
        } else {
          req.log.warn({ customerId }, "customer.subscription.updated: no matching subscription record found");
        }
      }



      if (event.type === "payment_intent.succeeded") {
        await processComputePaymentIntentSucceededTx(tx, event, event.data.object as any);
      }
      if (event.type === "payment_intent.payment_failed") {
        await processComputePaymentIntentFailureTx(tx, event, event.data.object as any);
      }

      if (event.type === "charge.succeeded") {
        await processComputeChargeSucceededTx(tx, event, event.data.object as any, computeChargeEvidence);
      }

      if (event.type === "charge.refunded") {
        const charge = event.data.object as any;
        const chargeMicros = Number.isInteger(charge.amount) ? charge.amount * 10_000 : 0;
        const computePurchaseCandidate = await computePurchaseExistsForPaymentRefTx(
          tx,
          charge.payment_intent ? String(charge.payment_intent) : null,
          chargeMicros,
          charge.customer ? String(charge.customer) : null,
        );
        const fullRefund = (charge.amount_refunded ?? 0) >= (charge.amount ?? 0);
        let computePartialRefund = false;
        if (!fullRefund && computePurchaseCandidate && charge.payment_intent) {
          computePartialRefund = computeChargeEvidence != null
            || await computePurchaseLinkedToPaymentIntentTx(tx, String(charge.payment_intent));
        }
        if (fullRefund || computePartialRefund || (computePurchaseCandidate && charge.amount_refunded >= charge.amount)) {
          await reverseCharge(tx, stripe, charge, "refund", afterCommit, req.log, event.id ? String(event.id) : undefined, undefined, computeChargeEvidence?.checkoutSession ?? undefined);
        } else {
          // Partial refunds are a judgement call (goodwill, pro-rating), so a person decides.
          afterCommit.push(() => notifyAdmins({
            title: "Partial Stripe refund: review access",
            message: `Charge ${charge.id} was partly refunded (${usd(charge.amount_refunded)} of ${usd(charge.amount)}). Plan and credits were left unchanged; adjust them manually if needed.`,
            dedupeKey: `partial_refund_${charge.id}_${charge.amount_refunded}`, linkUrl: "/admin/stripe",
          }));
        }
      }

      if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") {
        const dispute = event.data.object as any;
        // Serialize event handling for this dispute while checking whether an open event is stale.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stripe_dispute:${dispute.id}`}, 0))`);
        if (event.type === "charge.dispute.created") {
          const current = await stripe.disputes.retrieve(dispute.id);
          if (["won", "lost", "warning_closed"].includes(current.status)) return false;
        }
        const charge = typeof dispute.charge === "string" ? await stripe.charges.retrieve(dispute.charge) : dispute.charge;
        if (event.type === "charge.dispute.closed" && dispute.status === "lost") {
          // Lift the pause from when the dispute opened; reverseCharge then takes back only what
          // the disputed charge paid for (it downgrades the plan if that was the current subscription).
          const { userId, session } = await chargeOwner(tx, stripe, charge);
          const computePurchaseLinked = await computePurchaseLinkedToPaymentIntentTx(
            tx,
            charge?.payment_intent ? String(charge.payment_intent) : null,
          );
          const computeDispute = computePurchaseLinked || session?.metadata?.kind === "compute_credit_purchase";
          if (userId && !computeDispute) await restoreMembership(tx, userId);
          await reverseCharge(tx, stripe, charge, "chargeback", afterCommit, req.log, event.id ? String(event.id) : undefined, typeof dispute.amount === "number" ? dispute.amount : undefined);
        } else {
          const { userId, session } = await chargeOwner(tx, stripe, charge);
          const opened = event.type === "charge.dispute.created";
          const won = dispute.status === "won";
          const computeDisputeHandled = (await applyComputeDisputeTx(tx, {
            dispute,
            charge,
            session,
            eventId: event.id ? String(event.id) : undefined,
            opened,
          })).handled;
          if (userId && won && !computeDisputeHandled && session?.metadata?.kind === "blueprint_purchase") {
            await fulfillBlueprintCheckout(tx, stripe, session, userId, afterCommit, charge?.id);
          }
          // Creator earnings from a disputed sale can't be withdrawn until the dispute resolves.
          const refs = [charge?.payment_intent, session?.id].filter(Boolean).map(String);
          if (opened || won) await holdCardSaleEarning(tx, refs, opened);
          if (userId && opened && !computeDisputeHandled) {
            // Disputed memberships lose paid access until the dispute resolves. Compute-credit
            // disputes do not pause subscription membership; they hold only the disputed prepaid credits.
            await tx.update(usersTable).set({ membershipTier: "free", membershipStatus: "inactive" }).where(eq(usersTable.id, userId));
          } else if (userId && won && !computeDisputeHandled) {
            await restoreMembership(tx, userId);
          }
          afterCommit.push(() => notifyAdmins({
            title: opened ? `Stripe dispute opened: ${usd(dispute.amount)}` : `Stripe dispute closed (${dispute.status})`,
            message: opened
              ? `A chargeback was opened on charge ${charge?.id} (reason: ${dispute.reason ?? "unknown"}). ${userId ? `User #${userId}'s membership is paused until it resolves.` : "No matching user was found."} Respond in Stripe before the deadline.`
              : `The dispute on charge ${charge?.id} closed as ${dispute.status}.${userId && won ? ` User #${userId}'s membership was restored.` : ""}`,
            dedupeKey: `dispute_${dispute.id}_${event.type}`, linkUrl: "/admin/stripe",
            metadata: { disputeId: dispute.id, chargeId: charge?.id ?? null, userId: userId || null },
          }));
        }
      }

      if (event.type === "account.updated") {
        await syncAccountStatus(event.data.object as any, tx);
      }

      if (event.type === "invoice.payment_failed") {
        const invoice = event.data.object as any;
        let userId = Number(invoice.subscription_details?.metadata?.userId) || 0;
        if (!userId && invoice.customer) {
          const [sub] = await tx.select({ userId: subscriptionsTable.userId }).from(subscriptionsTable)
            .where(eq(subscriptionsTable.stripeCustomerId, String(invoice.customer)));
          userId = sub?.userId ?? 0;
        }
        const rawSub = invoice.parent?.subscription_details?.subscription ?? invoice.subscription ?? null;
        const invoiceSub = rawSub ? (typeof rawSub === "string" ? rawSub : rawSub.id) : null;
        let currentSub: string | null = null;
        if (userId) {
          const [sub] = await tx.select({ id: subscriptionsTable.stripeSubscriptionId }).from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
          currentSub = sub?.id ?? null;
        }
        // Only a failed renewal of the current plan pauses it; standalone or older-subscription invoices don't.
        const affectsPlan = Boolean(userId && invoiceSub && (!currentSub || currentSub === invoiceSub));
        if (affectsPlan) {
          // Same mapping as customer.subscription.updated → past_due. Stripe keeps retrying the card;
          // a later invoice.payment_succeeded re-activates, a final failure cancels the subscription.
          await tx.update(subscriptionsTable).set({ status: "past_due" }).where(eq(subscriptionsTable.userId, userId));
          await tx.update(usersTable).set({ membershipStatus: "inactive" }).where(eq(usersTable.id, userId));
          afterCommit.push(() => notifyUser({
            userId,
            notificationType: "error",
            title: "Your payment didn't go through",
            message: `We couldn't charge your card for ${usd(invoice.amount_due)}. Update your payment method to keep your plan active.`,
            linkUrl: "/credits",
            dedupeKey: `payment_failed_${invoice.id}`,
          }));
        }
        afterCommit.push(() => notifyAdmins({
          title: `Subscription payment failed: ${usd(invoice.amount_due)}`,
          message: `Invoice ${invoice.id}${userId ? ` for user #${userId}` : ""} failed (attempt ${invoice.attempt_count ?? 1}). Stripe will retry automatically.${userId && !affectsPlan ? " It isn't for the current plan, so access was left unchanged." : ""}`,
          dedupeKey: `admin_payment_failed_${invoice.id}`, linkUrl: "/admin/stripe",
        }));
      }

      return false;
    });

    if (duplicate) {
      req.log.info({ eventId: event.id }, "Duplicate Stripe event ignored");
      res.json({ received: true, duplicate: true });
      return;
    }

    for (const job of afterCommit) {
      void job().catch((err) => req.log.warn({ err }, "Stripe post-commit follow-up failed"));
    }
    res.json({ received: true });
  } catch (err: any) {
    req.log.error({ err }, "Stripe webhook error");
    // Signature/parse failures are 400; processing failures are 500 so Stripe retries.
    res.status(verified ? 500 : 400).json({ error: "Webhook processing failed" });
  }
});

// POST /api/subscriptions/portal — create a Stripe Customer Portal session
router.post("/subscriptions/portal", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const [sub] = await db
    .select()
    .from(subscriptionsTable)
    .where(eq(subscriptionsTable.userId, userId));

  if (!sub?.stripeCustomerId) {
    res.status(404).json({ error: "No active subscription found. Upgrade to a paid plan first." });
    return;
  }

  try {
    const stripe = await getUncachableStripeClient();

    const domain = process.env.REPLIT_DOMAINS?.split(",")[0];
    const returnUrl = domain ? `https://${domain}/credits` : "http://localhost:80/credits";

    const portalSession = await stripe.billingPortal.sessions.create({
      customer: sub.stripeCustomerId,
      return_url: returnUrl,
    });

    res.json({ url: portalSession.url });
  } catch (err: any) {
    req.log.error({ err }, "Stripe billing portal error");
    const msg = err?.code === "resource_missing"
      ? "Billing portal is not configured in your Stripe dashboard. Enable it at dashboard.stripe.com/settings/billing/portal."
      : "Failed to open billing portal. Please try again.";
    res.status(500).json({ error: msg });
  }
});

// GET /api/subscriptions/publishable-key — for client-side Stripe.js
router.get("/subscriptions/publishable-key", async (_req, res): Promise<void> => {
  try {
    const { getStripePublishableKey } = await import("../lib/stripe");
    const key = await getStripePublishableKey();
    res.json({ publishableKey: key });
  } catch {
    res.status(503).json({ error: "Stripe not configured" });
  }
});

export default router;
