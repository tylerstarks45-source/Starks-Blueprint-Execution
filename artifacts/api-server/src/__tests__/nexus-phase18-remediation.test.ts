/** NEXUS Phase 18 regression coverage for validated second-review remediations. */
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq, inArray, sql } from "drizzle-orm";
import app from "../app";
import {
  auditTrailEntriesTable,
  businessesTable,
  businessWorkspaces,
  computeCreditAccountsTable,
  computeCreditLedgerEntriesTable,
  computeCreditPurchasesTable,
  computeCreditReservationsTable,
  computeProviderRateCardsTable,
  computeSessionEventsTable,
  computeSessionsTable,
  computeSpendingLimitsTable,
  computeViewportEventsTable,
  db,
  usersTable,
} from "@workspace/db";
import {
  computePurchaseExistsForPaymentRefTx,
  computeCreditOwnerReport,
  configureComputeCreditProtection,
  getComputeCreditAccount,
  configureComputeReplenishment,
  prepareComputeChargeEvidence,
  processComputeChargeSucceededTx,
  processComputeCheckoutSessionTx,
  reverseComputePurchaseChargeTx,
  setComputeEmergencySpendBlocked,
  setGlobalComputeEmergencySpendBlocked,
  upsertComputeSpendingLimit,
} from "../lib/compute/credits";
import { effectiveComputePermissions, insertSecurityAudit, runComputeRetentionSweep, upsertComputeSecurityPolicy } from "../lib/compute/security";
import { ownerConfigureProviderRateCard } from "../lib/compute/owner-center";
import { createComputeSessionIntent, provisionComputeSession } from "../lib/compute/sessions";
import { lifecycleComputeSession } from "../lib/compute/orchestrator";
import { createComputeProvider } from "../lib/compute/provider-gateway";
import { executeComputeAction } from "../lib/compute/control";
import { getComputeViewportSessionState, listComputeViewportSessions } from "../lib/compute/viewport";
import { queueComputeWorkload } from "../lib/compute/optimization";
import { createComputeRecoveryCheckpoint } from "../lib/compute/resilience";
import type { ComputeProviderGateway, ComputeStatusReport } from "../lib/compute/contracts";

const tag = `nxp18${Date.now()}`;
let sequence = 0;
function nextId(prefix: string): string {
  sequence += 1;
  return `${tag}-${prefix}-${sequence}`;
}

function authHeader(userId: number, role = "USER"): { Authorization: string } {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role, tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
}

async function makeUser(role = "USER"): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `${nextId("user")}@test.internal`,
    role,
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function issueCredits(userId: number, amountMicros: number): Promise<{ purchaseId: string; paymentIntentId: string }> {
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
    await processComputeCheckoutSessionTx(tx, { id: `evt_${purchaseId}`, type: "checkout.session.completed" }, {
      id: checkoutSessionId,
      amount_total: amountMicros / 10_000,
      currency: "usd",
      payment_status: "paid",
      payment_intent: paymentIntentId,
      metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) },
    });
  });
  return { purchaseId, paymentIntentId };
}

async function createSession(userId: number, key: string) {
  const created = await createComputeSessionIntent(userId, {
    profileKey: "standard_business_operations",
    idempotencyKey: `${tag}-${key}`,
    taskKey: `${tag}-task-${key}`,
    maximumAuthorizedCostMicros: "1200000",
    shutdownAllowanceMicros: "100000",
  });
  return created.session;
}

function report(providerId: string, computerId: string, state: ComputeStatusReport["state"]): ComputeStatusReport {
  return {
    reference: { providerId, providerComputerId: computerId, providerState: state === "provider_unknown" ? "unknown" : state },
    state,
    reachable: state !== "terminated" && state !== "provider_unknown",
    providerObservedAt: new Date().toISOString(),
  };
}

describe.sequential("NEXUS Phase 18 remediation regressions", () => {
  it("audits customer and global compute spend-control mutations transactionally", async () => {
    const userId = await makeUser();
    const adminId = await makeUser("SUPER_ADMIN");
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId: `binding-${tag}-phase18-auto`,
      userId,
      amountMicros: 5_000_000,
      status: "issued",
      stripeCustomerId: "cus_phase18_auto",
      idempotencyKey: `binding-${tag}-phase18-auto`,
    });
    await configureComputeReplenishment(userId, {
      enabled: true,
      thresholdMicros: 100_000,
      amountMicros: 5_000_000,
      monthlyCapMicros: 10_000_000,
      stripeCustomerId: "cus_phase18_auto",
      paymentMethodId: "pm_phase18_auto",
      customerAuthorized: true,
    });
    await configureComputeCreditProtection(userId, { monthlySpendLimitMicros: 2_000_000, lowBalanceThresholdMicros: 50_000 });
    await setComputeEmergencySpendBlocked(userId, true);
    await upsertComputeSpendingLimit(userId, { scopeType: "customer", scopeKey: "default", limitMicros: 3_000_000 });
    // Re-writing the already-false global state creates the required audit evidence without changing behavior for parallel tests.
    await setGlobalComputeEmergencySpendBlocked(false, adminId);

    const rows = await db.select().from(auditTrailEntriesTable).where(inArray(auditTrailEntriesTable.ownerUserId, [userId, adminId]));
    const operations = rows.map((row) => String((row.metadata as Record<string, unknown>)?.operation ?? ""));
    expect(operations).toEqual(expect.arrayContaining([
      "configure_compute_replenishment",
      "configure_compute_credit_protection",
      "set_compute_emergency_spend_blocked",
      "upsert_compute_spending_limit",
      "set_global_compute_emergency_spend_blocked",
    ]));
  });

  it("prevents deletion of customers referenced by immutable compute ledger entries", async () => {
    const userId = await makeUser();
    await issueCredits(userId, 1_000_000);
    await expect(db.delete(usersTable).where(eq(usersTable.id, userId))).rejects.toThrow();
    const ledgerRows = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.userId, userId));
    expect(ledgerRows.length).toBeGreaterThan(0);
  });

  it("allows account deletion after a balance-only compute account lookup", async () => {
    const userId = await makeUser();
    await getComputeCreditAccount(userId);
    expect((await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId))).length).toBe(1);
    const response = await request(app).delete(`/api/users/${userId}`).set(authHeader(userId));
    expect(response.status).toBe(200);
    expect((await db.select().from(usersTable).where(eq(usersTable.id, userId))).length).toBe(0);
    expect((await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId))).length).toBe(0);
  });

  it("serializes overlapping cumulative refunds without restoring refunded credits", async () => {
    const userId = await makeUser();
    const { paymentIntentId } = await issueCredits(userId, 1_000_000);
    const chargeId = nextId("charge");
    await Promise.all([
      db.transaction(async (tx) => reverseComputePurchaseChargeTx(tx, {
        charge: { id: chargeId, amount: 100, amount_refunded: 70, payment_intent: paymentIntentId },
        eventId: nextId("large-refund"),
        why: "refund",
      })),
      db.transaction(async (tx) => reverseComputePurchaseChargeTx(tx, {
        charge: { id: chargeId, amount: 100, amount_refunded: 40, payment_intent: paymentIntentId },
        eventId: nextId("small-refund"),
        why: "refund",
      })),
    ]);
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.stripePaymentIntentId, paymentIntentId));
    expect(purchase!.reversedMicros).toBe(700_000);
    const account = await getComputeCreditAccount(userId);
    expect(account.availableMicros).toBe(300_000);
  });

  it("fails closed exactly when owner compute aggregates exceed JavaScript safe integer range", async () => {
    const rollback = nextId("rollback-overflow-test");
    await expect(db.transaction(async (tx) => {
      const users = await tx.insert(usersTable).values([
        { email: `${nextId("overflow-a")}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
        { email: `${nextId("overflow-b")}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
      ]).returning({ id: usersTable.id });
      for (const user of users) {
        await tx.execute(sql`insert into compute_credit_accounts (user_id, available_micros) values (${user!.id}, 4500000000000000000::bigint)`);
      }
      await expect(computeCreditOwnerReport(tx)).rejects.toThrow(/exceeded exact integer range/);
      throw new Error(rollback);
    })).rejects.toThrow(rollback);
  });

  it("matches amount-only compute refund fallbacks within the same Stripe customer only", async () => {
    const firstUser = await makeUser();
    const secondUser = await makeUser();
    const amount = 777_000;
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId: nextId("refund-purchase"),
      userId: firstUser,
      amountMicros: amount,
      status: "checkout_created",
      stripeCustomerId: `cus_${tag}_a`,
      idempotencyKey: nextId("refund-idem"),
    });
    const firstOnly = await db.transaction(async (tx) => ({
      wrongCustomer: await computePurchaseExistsForPaymentRefTx(tx, null, amount, `cus_${tag}_b`),
      rightCustomer: await computePurchaseExistsForPaymentRefTx(tx, null, amount, `cus_${tag}_a`),
      missingCustomer: await computePurchaseExistsForPaymentRefTx(tx, null, amount, null),
    }));
    expect(firstOnly).toEqual({ wrongCustomer: false, rightCustomer: true, missingCustomer: false });
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId: nextId("refund-purchase"),
      userId: secondUser,
      amountMicros: amount,
      status: "checkout_created",
      stripeCustomerId: `cus_${tag}_b`,
      idempotencyKey: nextId("refund-idem"),
    });
    const secondOwnCustomer = await db.transaction((tx) => computePurchaseExistsForPaymentRefTx(tx, null, amount, `cus_${tag}_b`));
    expect(secondOwnCustomer).toBe(true);
  });

  it("prefetches out-of-order charge linkage and processor evidence outside the webhook transaction", async () => {
    const userId = await makeUser();
    const purchaseId = nextId("charge-purchase");
    const checkoutSessionId = `cs_${purchaseId}`;
    const paymentIntentId = `pi_${purchaseId}`;
    await db.insert(computeCreditPurchasesTable).values({
      purchaseId,
      userId,
      amountMicros: 1_500_000,
      status: "checkout_created",
      stripeCheckoutSessionId: checkoutSessionId,
      stripeCustomerId: `cus_${purchaseId}`,
      idempotencyKey: purchaseId,
    });
    const sessionsList = vi.fn(async () => ({ data: [{ id: checkoutSessionId, metadata: { kind: "compute_credit_purchase", purchaseId, userId: String(userId) } }] }));
    const balanceRetrieve = vi.fn(async () => ({ fee: 123 }));
    const evidence = await prepareComputeChargeEvidence({
      payment_intent: paymentIntentId,
      balance_transaction: "txn_phase18",
      customer: `cus_${purchaseId}`,
      amount: 150,
    }, {
      checkout: { sessions: { list: sessionsList } },
      balanceTransactions: { retrieve: balanceRetrieve },
    });
    expect(evidence).toMatchObject({ purchaseId, checkoutSessionId, processorFeeMicros: 1_230_000 });
    expect(sessionsList).toHaveBeenCalledWith({ payment_intent: paymentIntentId, limit: 1 });
    await db.transaction(async (tx) => {
      await processComputeChargeSucceededTx(tx, { id: nextId("charge-event") }, {
        id: "ch_phase18",
        payment_intent: paymentIntentId,
        receipt_url: "https://stripe.example/receipt",
      }, evidence);
    });
    const [purchase] = await db.select().from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.purchaseId, purchaseId));
    expect(purchase).toMatchObject({ stripePaymentIntentId: paymentIntentId, receiptUrl: "https://stripe.example/receipt", processorFeeMicros: 1_230_000 });
  });

  it("blocks inactive catalog profiles before the real provider path can reach financial authorization", async () => {
    const userId = await makeUser();
    const { session } = await createComputeSessionIntent(userId, {
      profileKey: "standard_business_operations",
      idempotencyKey: nextId("inactive-profile"),
      maximumAuthorizedCostMicros: "1000000",
      shutdownAllowanceMicros: "100000",
    });
    const blocked = await provisionComputeSession(userId, session.sessionId, { provider: createComputeProvider() });
    expect(blocked).toMatchObject({ state: "intent_created", providerComputerId: null });
    const events = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, session.id));
    expect(events.some((row) => row.eventType === "profile_activation_blocked")).toBe(true);
  });

  it("keeps verified provider rate-card versions immutable and requires a new version for corrections", async () => {
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("rate-provider");
    const input = {
      providerId,
      profileKey: "standard_business_operations",
      rateCardVersion: "v1",
      microsPerHour: 500_000,
      effectiveFrom: new Date(Date.now() - 60_000),
      verificationEvidence: {
        evidenceType: "provider_pricing_document",
        reference: "offline pricing evidence reference",
        capturedAt: new Date().toISOString(),
        evidenceSha256: "a".repeat(64),
        ownerReviewedByUserId: adminId,
      },
    };
    const created = await ownerConfigureProviderRateCard(adminId, input);
    expect(created.status).toBe("verified");
    await expect(ownerConfigureProviderRateCard(adminId, { ...input, microsPerHour: 600_000 })).rejects.toMatchObject({
      statusCode: 409,
      code: "verified_rate_card_immutable",
    });
    const corrected = await ownerConfigureProviderRateCard(adminId, { ...input, rateCardVersion: "v2", microsPerHour: 600_000 });
    expect(corrected.microsPerHour).toBe(600_000);
  });

  it("deduplicates null-owner global provider spending limits transactionally", async () => {
    const adminId = await makeUser("SUPER_ADMIN");
    const providerId = nextId("global-limit-provider");
    const first = await upsertComputeSpendingLimit(adminId, { scopeType: "global_provider", scopeKey: providerId, limitMicros: 1_000_000, ownerUserId: null });
    const second = await upsertComputeSpendingLimit(adminId, { scopeType: "global_provider", scopeKey: providerId, limitMicros: 2_000_000, ownerUserId: null });
    expect(second.id).toBe(first.id);
    expect(second.limitMicros).toBe(2_000_000);
    const rows = await db.select().from(computeSpendingLimitsTable).where(and(
      eq(computeSpendingLimitsTable.scopeType, "global_provider"),
      eq(computeSpendingLimitsTable.scopeKey, providerId),
    ));
    expect(rows).toHaveLength(1);
  });

  it("preserves financially or audit-linked session evidence during retention sweeps", async () => {
    const userId = await makeUser();
    await upsertComputeSecurityPolicy(userId, { sessionRetentionDays: 1, artifactRetentionDays: 1, viewportRecordingRetentionDays: 1, eventRetentionDays: 1 });
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const financialSession = await createSession(userId, "financial-retention");
    const auditSession = await createSession(userId, "audit-retention");
    const deletableSession = await createSession(userId, "deletable-retention");
    const controlSession = await createSession(userId, "control-retention");
    for (const session of [financialSession, auditSession, deletableSession, controlSession]) {
      await db.update(computeSessionsTable).set({ state: "terminated", terminatedAt: old, updatedAt: old }).where(eq(computeSessionsTable.id, session.id));
      await db.insert(computeSessionEventsTable).values({
        sessionDbId: session.id,
        eventType: "ordinary_old_event",
        actor: "system",
        message: "old transient evidence test event",
        payload: {},
        createdAt: old,
      });
    }
    await db.insert(computeCreditLedgerEntriesTable).values({
      entryId: nextId("ledger-evidence"),
      userId,
      computeSessionDbId: financialSession.id,
      entryType: "test_financial_evidence",
      amountMicros: 1,
      availableDeltaMicros: 0,
      reservedDeltaMicros: 0,
      consumedDeltaMicros: 0,
      availableAfterMicros: 0,
      reservedAfterMicros: 0,
      consumedAfterMicros: 0,
      idempotencyKey: nextId("ledger-evidence-idem"),
      actorUserId: userId,
      reason: "phase18 retention evidence validation",
    });
    await db.insert(computeViewportEventsTable).values([
      {
        sessionDbId: controlSession.id,
        eventType: "ordinary_viewport_event",
        actor: "user",
        message: "old transient viewport event",
        payload: {},
        createdAt: old,
      },
      {
        sessionDbId: controlSession.id,
        eventType: "emergency_stop",
        actor: "user",
        message: "old protected emergency-control evidence",
        payload: {},
        createdAt: old,
      },
    ]);
    await db.insert(computeSessionEventsTable).values({
      sessionDbId: controlSession.id,
      eventType: "viewport_emergency_stop",
      actor: "user",
      message: "old protected compute-control evidence",
      payload: {},
      createdAt: old,
    });

    await insertSecurityAudit({
      ownerUserId: userId,
      recordTable: "compute_sessions",
      recordId: auditSession.id,
      action: "update",
      actorUserId: userId,
      changes: { phase18: "audit linked retention evidence" },
      metadata: { operation: "phase18_retention_test" },
    });

    const result = await runComputeRetentionSweep(userId, { dryRun: false });
    expect(result.sessionsRetainedForFinancialEvidence).toBeGreaterThanOrEqual(2);
    expect(result.sessionsRetainedForProtectedEvidence).toBeGreaterThanOrEqual(1);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, financialSession.id)))).toHaveLength(1);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, auditSession.id)))).toHaveLength(1);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, controlSession.id)))).toHaveLength(1);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, deletableSession.id)))).toHaveLength(0);
    expect((await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, financialSession.id))).length).toBeGreaterThan(0);
    expect((await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, auditSession.id))).length).toBeGreaterThan(0);
    const controlComputeEvents = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, controlSession.id));
    const controlViewportEvents = await db.select().from(computeViewportEventsTable).where(eq(computeViewportEventsTable.sessionDbId, controlSession.id));
    expect(controlComputeEvents.some((row) => row.eventType === "viewport_emergency_stop")).toBe(true);
    expect(controlViewportEvents.map((row) => row.eventType)).toEqual(["emergency_stop"]);
  });

  it("uses guarded graceful shutdown, stopped, terminating and terminated transitions", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "graceful-lifecycle");
    const providerId = nextId("provider");
    const computerId = nextId("computer");
    await db.update(computeSessionsTable).set({ state: "ready", providerId, providerComputerId: computerId }).where(eq(computeSessionsTable.id, session.id));
    const calls: string[] = [];
    const provider = {
      providerId,
      shutdownComputer: vi.fn(async () => { calls.push("shutdown"); return report(providerId, computerId, "stopped"); }),
      terminateComputer: vi.fn(async () => { calls.push("terminate"); return report(providerId, computerId, "terminated"); }),
    } as unknown as ComputeProviderGateway;
    const updated = await lifecycleComputeSession(userId, session.sessionId, "terminate", { provider });
    expect(updated.state).toBe("terminated");
    expect(calls).toEqual(["shutdown", "terminate"]);
    const events = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, session.id));
    expect(events.map((row) => row.eventType)).toEqual(expect.arrayContaining(["state_shutting_down", "state_stopped", "state_terminating", "state_terminated", "graceful_shutdown_completed"]));
  });

  it("uses guarded transitions when terminating unprovisioned compute intents", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "unprovisioned-termination");
    const terminated = await lifecycleComputeSession(userId, session.sessionId, "terminate", { provider: {} as ComputeProviderGateway });
    expect(terminated.state).toBe("terminated");
    const events = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, session.id));
    expect(events.map((row) => row.eventType)).toEqual(expect.arrayContaining(["state_terminating", "state_terminated", "terminated_without_provider"]));
  });

  it("routes provider recovery through reconciliation state instead of direct state writes", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "guarded-recovery");
    const providerId = nextId("provider");
    const computerId = nextId("computer");
    await db.update(computeSessionsTable).set({ state: "ready", providerId, providerComputerId: computerId }).where(eq(computeSessionsTable.id, session.id));
    const provider = {
      providerId,
      recoverSession: vi.fn(async () => report(providerId, computerId, "ready")),
    } as unknown as ComputeProviderGateway;
    const recovered = await lifecycleComputeSession(userId, session.sessionId, "recover", { provider });
    expect(recovered.state).toBe("ready");
    const events = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, session.id));
    expect(events.map((row) => row.eventType)).toEqual(expect.arrayContaining(["state_reconciling", "state_ready", "provider_session_recovered"]));
  });

  it("enforces configurable granular compute permissions without disabling safety termination", async () => {
    const userId = await makeUser();
    await upsertComputeSecurityPolicy(userId, {
      computePermissions: {
        "compute.session.create": false,
      } as Record<string, boolean>,
    });
    await expect(createComputeSessionIntent(userId, {
      profileKey: "standard_business_operations",
      idempotencyKey: nextId("denied-create"),
      maximumAuthorizedCostMicros: "1200000",
    })).rejects.toMatchObject({ code: "compute_permission_denied" });

    await upsertComputeSecurityPolicy(userId, {
      computePermissions: {
        "compute.session.create": true,
        "compute.terminal.execute": false,
        "compute.browser.use": false,
        "compute.session.stop": false,
      } as Record<string, boolean>,
    });
    const session = await createSession(userId, "granular-permissions");
    const providerId = nextId("provider");
    const computerId = nextId("computer");
    await db.update(computeSessionsTable).set({ state: "ready", providerId, providerComputerId: computerId }).where(eq(computeSessionsTable.id, session.id));
    const provider = {
      providerId,
      executeCommand: vi.fn(async () => { throw new Error("must not execute"); }),
      terminateComputer: vi.fn(async () => report(providerId, computerId, "terminated")),
    } as unknown as ComputeProviderGateway;
    await expect(queueComputeWorkload(userId, {
      workloadType: "browser_research",
      objective: "review a public competitor page",
      requiresBrowser: true,
      estimatedRuntimeSeconds: 300,
      idempotencyKey: nextId("browser-permission"),
    })).rejects.toMatchObject({ code: "compute_permission_denied" });
    await expect(executeComputeAction(userId, session.sessionId, {
      kind: "command_execute",
      input: { command: "echo", args: ["blocked"], timeoutMs: 1000, captureOutput: true },
    }, { provider })).rejects.toMatchObject({ code: "compute_permission_denied" });
    expect(provider.executeCommand).not.toHaveBeenCalled();
    await expect(lifecycleComputeSession(userId, session.sessionId, "terminate", { provider })).rejects.toMatchObject({ code: "compute_permission_denied" });
    const terminated = await lifecycleComputeSession(userId, session.sessionId, "terminate", { provider, skipPermissionEnforcement: true });
    expect(terminated.state).toBe("terminated");
  });

  it("blocks unauthorized credential-access and host-escape commands before provider execution", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "command-guard");
    const provider = {
      providerId: `offline-${tag}`,
      executeCommand: vi.fn(async () => { throw new Error("must not execute"); }),
      performFileOperation: vi.fn(async () => { throw new Error("must not execute"); }),
    } as never;
    await expect(executeComputeAction(userId, session.sessionId, {
      kind: "command_execute",
      input: { command: "cat", args: ["/home/user/.ssh/id_rsa"], timeoutMs: 1000, captureOutput: true },
    }, { provider })).rejects.toMatchObject({ code: "unauthorized_command" });
    await expect(executeComputeAction(userId, session.sessionId, {
      kind: "command_execute",
      input: { command: "sudo", args: ["cat", "/etc/shadow"], timeoutMs: 1000, captureOutput: true },
    }, { provider })).rejects.toMatchObject({ code: "unauthorized_command" });
    await expect(executeComputeAction(userId, session.sessionId, {
      kind: "file_operate",
      input: { kind: "read", path: "/home/user/.aws/credentials", maxBytes: 100 },
    }, { provider })).rejects.toMatchObject({ code: "credential_path_forbidden" });
    expect((provider as any).executeCommand).not.toHaveBeenCalled();
    expect((provider as any).performFileOperation).not.toHaveBeenCalled();
  });

  it("inherits granular compute permissions from user to business to workspace scopes", async () => {
    const userId = await makeUser();
    const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: nextId("permission-business"), businessType: "custom" }).returning({ id: businessesTable.id });
    const [workspace] = await db.insert(businessWorkspaces).values({ userId, businessId: business!.id, workspaceName: nextId("permission-workspace") }).returning({ id: businessWorkspaces.id });
    await upsertComputeSecurityPolicy(userId, {
      businessId: business!.id,
      computePermissions: { "compute.files.read": false },
    });
    expect((await effectiveComputePermissions(userId, business!.id, workspace!.id))["compute.files.read"]).toBe(false);
    await upsertComputeSecurityPolicy(userId, {
      businessId: business!.id,
      workspaceId: workspace!.id,
      computePermissions: { "compute.files.read": true },
    });
    expect((await effectiveComputePermissions(userId, business!.id, workspace!.id))["compute.files.read"]).toBe(true);
  });

  it("enforces view and control permissions for reconciliation and recovery lifecycle operations", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "lifecycle-recovery-permission");
    await upsertComputeSecurityPolicy(userId, {
      computePermissions: { "compute.session.view": false } as Record<string, boolean>,
    });
    await expect(lifecycleComputeSession(userId, session.sessionId, "reconcile", { provider: {} as ComputeProviderGateway })).rejects.toMatchObject({ code: "compute_permission_denied" });
    await upsertComputeSecurityPolicy(userId, {
      computePermissions: { "compute.session.view": true, "compute.session.control": false } as Record<string, boolean>,
    });
    await expect(lifecycleComputeSession(userId, session.sessionId, "recover", { provider: {} as ComputeProviderGateway })).rejects.toMatchObject({ code: "compute_permission_denied" });
  });

  it("enforces view and artifact-write permissions before recovery checkpoint creation", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "checkpoint-permission");
    await upsertComputeSecurityPolicy(userId, {
      computePermissions: { "compute.artifacts.write": false } as Record<string, boolean>,
    });
    await expect(createComputeRecoveryCheckpoint(userId, { sessionId: session.sessionId, reason: "permission validation" })).rejects.toMatchObject({ code: "compute_permission_denied" });
    await upsertComputeSecurityPolicy(userId, {
      computePermissions: { "compute.session.view": false, "compute.artifacts.write": true } as Record<string, boolean>,
    });
    await expect(createComputeRecoveryCheckpoint(userId, { sessionId: session.sessionId, reason: "permission validation" })).rejects.toMatchObject({ code: "compute_permission_denied" });
  });

  it("applies compute view permission to viewport state and session visibility", async () => {
    const userId = await makeUser();
    const visible = await createSession(userId, "before-view-disabled");
    await upsertComputeSecurityPolicy(userId, {
      computePermissions: { "compute.session.view": false } as Record<string, boolean>,
    });
    await expect(getComputeViewportSessionState(userId, visible.sessionId)).rejects.toMatchObject({ code: "compute_permission_denied" });
    expect(await listComputeViewportSessions(userId)).toEqual([]);
  });

  it("reuses bounded non-production provider instances without caching production activation", async () => {
    const env = { NEXUS_E2B_ACTIVATION_MODE: "disabled", NEXUS_E2B_TEMPLATE: nextId("template") };
    expect(createComputeProvider("e2b", env)).toBe(createComputeProvider("e2b", env));
    expect(createComputeProvider("e2b", { ...env, NEXUS_E2B_TEMPLATE: nextId("template") })).not.toBe(createComputeProvider("e2b", env));
    expect(() => createComputeProvider("e2b", { NEXUS_E2B_ACTIVATION_MODE: "production", NEXUS_E2B_API_KEY: "test-not-a-real-key" })).toThrow();
  });
});
