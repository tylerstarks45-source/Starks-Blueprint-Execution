import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  businessesTable,
  computeCreditAccountsTable,
  computeCreditLedgerEntriesTable,
  computeCreditPurchasesTable,
  computeCreditReservationsTable,
  computeUsageRecordsTable,
  creditTransactionsTable,
  db,
  legacyCreditCompatibilityStatesTable,
  platformFundingBudgetsTable,
  platformFundingOperationsTable,
  usersTable,
} from "@workspace/db";
import {
  ensureLegacyComputeCompatibility,
  LEGACY_CREDIT_COMPATIBILITY_MICROS_PER_CREDIT,
  processComputeCheckoutSessionTx,
} from "../lib/compute/credits";
import { complete, resetOpenRouterCircuitForTests, streamCompletion } from "../lib/openrouter";
import { synthesizeSpeech } from "../lib/openrouter-media";

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

function completionPayload(content: string, cost = 0.000001) {
  return {
    id: `provider-${randomUUID()}`,
    model: "test/model",
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, cost },
  };
}

async function makeUser(prefix: string, creditsBalance = 0, walletBalance = 0): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `final-phasec-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance,
    walletBalance,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function issueComputeCredits(userId: number, amountMicros: number): Promise<void> {
  const purchaseId = `phasec-purchase-${randomUUID()}`;
  const checkoutSessionId = `cs_${purchaseId}`;
  await db.insert(computeCreditPurchasesTable).values({
    purchaseId,
    userId,
    amountMicros,
    status: "checkout_created",
    stripeCheckoutSessionId: checkoutSessionId,
    idempotencyKey: purchaseId,
  });
  await db.transaction(async (tx) => {
    await processComputeCheckoutSessionTx(tx, { id: `evt_${purchaseId}`, type: "checkout.session.completed" }, {
      id: checkoutSessionId,
      amount_total: amountMicros / 10_000,
      currency: "usd",
      payment_status: "paid",
      payment_intent: `pi_${purchaseId}`,
      metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
    });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  resetOpenRouterCircuitForTests();
  delete process.env.OPENROUTER_MAX_USER_CONCURRENCY;
});

describe("ASCENSION Final Phase C strict prepaid NEXUS enforcement", () => {
  process.env.OPENROUTER_API_KEY ??= "test-key";

  it("migrates legacy balances into exact micros reversibly, idempotently, and without overwriting historical evidence", async () => {
    const userId = await makeUser("legacy-migration", 100, 50);
    const first = await ensureLegacyComputeCompatibility(userId);
    const second = await ensureLegacyComputeCompatibility(userId);

    expect(first.convertedMicros).toBe(150 * LEGACY_CREDIT_COMPATIBILITY_MICROS_PER_CREDIT);
    expect(first.ledgerEntry).toBeTruthy();
    expect(second.convertedMicros).toBe(0);
    expect(second.state.totalLegacyCreditsConverted).toBe(150);
    expect(second.state.totalMicrosConverted).toBe(3_000_000);

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    expect(user).toMatchObject({ creditsBalance: 100, walletBalance: 50 });
    const migrationEntries = await db.select().from(computeCreditLedgerEntriesTable).where(and(
      eq(computeCreditLedgerEntriesTable.userId, userId),
      eq(computeCreditLedgerEntriesTable.entryType, "legacy_compatibility_migration"),
    ));
    expect(migrationEntries).toHaveLength(1);
    expect(migrationEntries[0]).toMatchObject({ amountMicros: 3_000_000, availableDeltaMicros: 3_000_000 });
    expect((migrationEntries[0]!.metadata as Record<string, unknown>).originalLegacyBalancesPreserved).toBe(true);
    const [account] = await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId));
    expect(account).toMatchObject({ availableMicros: 3_000_000, autoReplenishEnabled: false });
  });

  it("uses strict NEXUS accounting by default for customer inference without a legacy deduction", async () => {
    const userId = await makeUser("default-strict", 100, 0);
    const requestId = `phasec-default-${randomUUID()}`;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("strict default", 0.000002)));

    const result = await complete({ prompt: "default strict inference", model: "openai/gpt-4o-mini", userId, requestId, maxCostMicros: 50_000, enforceStrictAccountingInControlledTest: true });
    expect(result.content).toBe("strict default");

    const reservations = await db.select().from(computeCreditReservationsTable).where(and(
      eq(computeCreditReservationsTable.userId, userId),
      eq(computeCreditReservationsTable.providerId, "openrouter"),
    ));
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({ status: "settled", amountMicros: 50_000, consumedMicros: 2, releasedMicros: 49_998 });
    expect((reservations[0]!.metadata as Record<string, unknown>).resourceKind).toBe("model_inference");
    const usageRows = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.reservationDbId, reservations[0]!.id));
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]!.amountMicros).toBe(2);
    const legacyUsage = await db.select().from(creditTransactionsTable).where(and(
      eq(creditTransactionsTable.userId, userId),
      eq(creditTransactionsTable.type, "usage"),
    ));
    expect(legacyUsage).toHaveLength(0);
  });

  it("blocks unfunded customer inference before provider execution and does not auto-recharge", async () => {
    const userId = await makeUser("unfunded-default", 0, 0);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(complete({ prompt: "never execute", model: "openai/gpt-4o-mini", userId, requestId: `phasec-unfunded-${randomUUID()}`, maxCostMicros: 10_000, enforceStrictAccountingInControlledTest: true }))
      .rejects.toMatchObject({ name: "ComputeCreditError", code: "insufficient_compute_credits" });
    expect(fetchSpy).not.toHaveBeenCalled();
    const [account] = await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId));
    expect(account).toMatchObject({ availableMicros: 0, autoReplenishEnabled: false });
  });

  it("prevents concurrent customer inference reservations from overspending", async () => {
    process.env.OPENROUTER_MAX_USER_CONCURRENCY = "1";
    const userId = await makeUser("concurrent-default", 0, 0);
    await issueComputeCredits(userId, 100_000);
    let releaseFirstProvider!: () => void;
    const firstProvider = new Promise<void>((resolve) => { releaseFirstProvider = resolve; });
    let providerCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      providerCalls += 1;
      if (providerCalls === 1) await firstProvider;
      return jsonResponse(completionPayload("concurrent", 0.000001));
    });
    const earlyOutcomes: Array<"fulfilled" | "rejected"> = [];
    const attempts = Array.from({ length: 4 }, (_, index) => complete({
      prompt: `concurrent ${index}`,
      model: "openai/gpt-4o-mini",
      userId,
      requestId: `phasec-concurrent-${index}-${randomUUID()}`,
      maxCostMicros: 40_000,
      enforceStrictAccountingInControlledTest: true,
    }).then(
      (value) => {
        earlyOutcomes.push("fulfilled");
        return { status: "fulfilled" as const, value };
      },
      (reason) => {
        earlyOutcomes.push("rejected");
        return { status: "rejected" as const, reason };
      },
    ));
    await vi.waitFor(async () => {
      const activeReservations = await db.select().from(computeCreditReservationsTable).where(and(
        eq(computeCreditReservationsTable.userId, userId),
        eq(computeCreditReservationsTable.status, "active"),
      ));
      expect(activeReservations).toHaveLength(2);
      expect(earlyOutcomes.filter((outcome) => outcome === "rejected")).toHaveLength(2);
    });
    releaseFirstProvider();
    const results = await Promise.all(attempts);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(2);
    const [account] = await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId));
    expect(account!.consumedMicros).toBe(2);
    expect(account!.availableMicros + account!.reservedMicros).toBeLessThanOrEqual(100_000);
  });

  it("rejects business attribution owned by another tenant before provider execution", async () => {
    const ownerId = await makeUser("business-owner", 0, 0);
    const intruderId = await makeUser("business-intruder", 100, 0);
    const [business] = await db.insert(businessesTable).values({ ownerId, name: `Phase C tenant ${randomUUID()}`, businessType: "custom" }).returning({ id: businessesTable.id });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(complete({ prompt: "tenant isolation", model: "openai/gpt-4o-mini", userId: intruderId, businessId: business!.id, requestId: `phasec-tenant-${randomUUID()}`, maxCostMicros: 10_000, enforceStrictAccountingInControlledTest: true }))
      .rejects.toMatchObject({ code: "untrusted_business_attribution" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("meters speech media through the same strict authority and blocks unfunded media before provider execution", async () => {
    const userId = await makeUser("media-strict", 100, 0);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), { status: 200 }));
    const audio = await synthesizeSpeech({ text: "hi", voice: "alloy", userId, attribution: { requestId: `phasec-media-${randomUUID()}`, enforceStrictAccountingInControlledTest: true } });
    expect([...audio]).toEqual([1, 2]);
    const reservations = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.userId, userId));
    expect(reservations).toHaveLength(1);
    expect((reservations[0]!.metadata as Record<string, unknown>).resourceKind).toBe("media_speech");
    expect(reservations[0]).toMatchObject({ status: "settled", consumedMicros: 1_000 });

    const brokeId = await makeUser("media-unfunded", 0, 0);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockClear();
    await expect(synthesizeSpeech({ text: "no", voice: "alloy", userId: brokeId, attribution: { requestId: `phasec-media-blocked-${randomUUID()}`, enforceStrictAccountingInControlledTest: true } }))
      .rejects.toMatchObject({ code: "insufficient_compute_credits" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("marks interrupted streams uncertain instead of assuming cancellation was non-billable", async () => {
    const userId = await makeUser("stream-uncertain", 0, 0);
    await issueComputeCredits(userId, 100_000);
    const sse = [
      `data: ${JSON.stringify({ model: "test/model", choices: [{ delta: { content: "x" } }] })}`,
      "data: [DONE]", "",
    ].join("\n\n");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(sse, { status: 200 }));
    for await (const _chunk of streamCompletion({ prompt: "cancel", model: "openai/gpt-4o-mini", userId, requestId: `phasec-stream-${randomUUID()}`, maxCostMicros: 50_000, enforceStrictAccountingInControlledTest: true })) break;
    const reservations = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.userId, userId));
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({ status: "reconciliation_required", consumedMicros: 0, releasedMicros: 0 });
  });

  it("requires explicit bounded platform funding for production inference without customer attribution", async () => {
    const priorNodeEnv = process.env.NODE_ENV;
    const priorVitest = process.env.VITEST;
    delete process.env.NODE_ENV;
    delete process.env.VITEST;
    try {
      await expect(complete({ prompt: "unattributed production", model: "openai/gpt-4o-mini", requestId: `phasec-platform-blocked-${randomUUID()}`, maxCostMicros: 1_000 }))
        .rejects.toMatchObject({ code: "platform_inference_funding_required" });
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("platform funded", 0.000001)));
      const result = await complete({
        prompt: "platform operation",
        model: "openai/gpt-4o-mini",
        requestId: `phasec-platform-${randomUUID()}`,
        maxCostMicros: 1_000,
        platformFunding: { budgetKey: "platform:controlled-validation", maximumCostMicros: 2_000, budgetLimitMicros: 10_000, authorizationReference: "phase-c-controlled-test" },
      });
      expect(result.content).toBe("platform funded");
      const [budget] = await db.select().from(platformFundingBudgetsTable).where(eq(platformFundingBudgetsTable.budgetKey, "platform:controlled-validation"));
      expect(budget).toMatchObject({ budgetLimitMicros: 10_000, reservedMicros: 0, consumedMicros: 1 });
      const operations = await db.select().from(platformFundingOperationsTable).where(eq(platformFundingOperationsTable.budgetId, budget!.id));
      expect(operations).toHaveLength(1);
      expect(operations[0]).toMatchObject({ status: "settled", reservedMicros: 1_000, consumedMicros: 1, releasedMicros: 999 });
    } finally {
      if (priorNodeEnv == null) delete process.env.NODE_ENV; else process.env.NODE_ENV = priorNodeEnv;
      if (priorVitest == null) delete process.env.VITEST; else process.env.VITEST = priorVitest;
    }
  });
});
