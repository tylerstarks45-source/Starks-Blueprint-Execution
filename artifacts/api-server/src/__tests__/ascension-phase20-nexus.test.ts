import { randomUUID } from "node:crypto";
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  computeCreditLedgerEntriesTable,
  computeCreditPurchasesTable,
  computeCreditReservationsTable,
  computeUsageRecordsTable,
  db,
  usersTable,
} from "@workspace/db";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { invokeBrain, type BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";
import { infrastructureComputeBrainImplementation } from "../lib/cognitive-foundation/engineering-brain-implementations";
import {
  beginComputeOperationExecution,
  finalizeComputeOperationReservation,
  processComputeCheckoutSessionTx,
  reserveComputeCreditsForOperation,
  resolveComputeReservationManually,
  upsertComputeSpendingLimit,
} from "../lib/compute/credits";
import { complete, completeUnifiedInference, resetOpenRouterCircuitForTests, streamCompletion, usdToMicrosCeil } from "../lib/openrouter";
import type { NexusMeteredOperationSpec } from "../lib/compute/nexus-metered-operation";

const stamp = Date.now();

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

function completionPayload(content: string, cost?: number) {
  return {
    id: `provider-${randomUUID()}`,
    model: "test/model",
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, cost: cost ?? 0.000001 },
  };
}

async function makeUser(prefix: string, creditsBalance = 1_000): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase20-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function issueComputeCredits(userId: number, amountMicros: number): Promise<void> {
  const purchaseId = `asc20-purchase-${randomUUID()}`;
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

async function invokeInfrastructureBrain<TInput, TOutput>(
  implementation: BrainImplementation<TInput, TOutput>,
  input: TInput,
  trustedUserId: number,
) {
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: trustedUserId,
      userId: trustedUserId,
      assignedBrainId: implementation.definition.name,
      taskClassification: "compute-resource-accounting",
      objective: "Phase 20 controlled NEXUS compute accounting",
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros: 0,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId,
    trustedTenantId: trustedUserId,
  });
}

async function reservationsForTask(userId: number, taskKey: string) {
  return db.select().from(computeCreditReservationsTable).where(and(
    eq(computeCreditReservationsTable.userId, userId),
    eq(computeCreditReservationsTable.taskKey, taskKey),
  ));
}

beforeAll(async () => {
  initializeCognitiveFoundation();
  process.env.OPENROUTER_API_KEY ??= "test-key";
  process.env.OPENROUTER_RATE_LIMIT_MAX_DELAY_MS = "1";
  const owner = await makeUser("limit-owner");
  await upsertComputeSpendingLimit(owner, {
    scopeType: "global_provider",
    scopeKey: "openrouter",
    limitMicros: 1_000_000_000,
    ownerUserId: null,
  });
  await upsertComputeSpendingLimit(owner, {
    scopeType: "global_provider",
    scopeKey: "runtime-worker",
    limitMicros: 1_000_000_000,
    ownerUserId: null,
  });
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
  resetOpenRouterCircuitForTests();
});

describe("ASCENSION Phase 20 NEXUS exact compute accounting", () => {
  it("settles strict OpenRouter inference through exact NEXUS micro accounting without legacy double charging", async () => {
    const userId = await makeUser("strict-success");
    await issueComputeCredits(userId, 200_000);
    const requestId = `asc20-strict-${randomUUID()}`;
    const operationKey = `op-${requestId}`;
    const taskKey = `mission:${requestId}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("exact", 0.00001234)));

    const result = await complete({
      prompt: "strict exact accounting",
      model: "test/model",
      userId,
      requestId,
      maxCostMicros: 100_000,
      nexusBilling: { mode: "strict_compute", operationKey, taskKey, maximumCostMicros: 100_000 },
    });

    expect(result.actualCost).toBe("0.00001234");
    expect(usdToMicrosCeil(0.000012)).toBe(12);
    expect(usdToMicrosCeil(0.0000120000001)).toBe(13);
    expect(usdToMicrosCeil(1e-7)).toBe(1);
    expect(usdToMicrosCeil(0)).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [reservation] = await reservationsForTask(userId, taskKey);
    expect(reservation).toMatchObject({ status: "settled", amountMicros: 100_000, consumedMicros: 13, releasedMicros: 99_987, providerId: "openrouter" });
    expect(reservation!.computeSessionDbId).toBeNull();
    const usageRows = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.reservationDbId, reservation!.id));
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]).toMatchObject({ amountMicros: 13, providerId: "openrouter", taskKey });
    expect((usageRows[0]!.evidence as Record<string, unknown>).costQuantization).toBe("ceil_to_exact_micros");
    const ledgerRows = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.reservationDbId, reservation!.id));
    expect(ledgerRows.map((row) => row.entryType).sort()).toEqual(["reservation", "reservation_release", "usage"]);
    const [user] = await db.select({ creditsBalance: usersTable.creditsBalance }).from(usersTable).where(eq(usersTable.id, userId));
    expect(user!.creditsBalance).toBe(1_000);
  });

  it("carries strict NEXUS billing authority through the unified cognitive inference contract", async () => {
    const userId = await makeUser("strict-unified");
    await issueComputeCredits(userId, 100_000);
    const requestId = `asc20-unified-${randomUUID()}`;
    const taskKey = `mission:${requestId}`;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("unified strict", 0.000001)));
    const result = await completeUnifiedInference({
      context: { traceId: `trace-${requestId}`, requestId, tenantId: userId, userId, missionId: requestId, actorType: "test" },
      brainId: "infrastructure-compute-brain",
      taskClassification: "compute-resource-accounting",
      modelSelectionMode: "manual",
      requestedModel: "test/model",
      inputText: "execute strict unified inference",
      maxCostMicros: 50_000,
      authority: {
        permissions: [],
        approvalIds: [],
        maxCostMicros: 50_000,
        nexusBillingMode: "strict_nexus_compute" as const,
        nexusOperationKey: `op-${requestId}`,
        nexusTaskKey: taskKey,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: true,
        productionActionsAllowed: false,
      },
    });
    expect(result.content).toBe("unified strict");
    const [reservation] = await reservationsForTask(userId, taskKey);
    expect(reservation).toMatchObject({ status: "settled", amountMicros: 50_000, consumedMicros: 1, releasedMicros: 49_999 });
  });

  it("rejects insufficiently funded strict inference before provider execution", async () => {
    const userId = await makeUser("strict-unfunded", 0);
    await issueComputeCredits(userId, 10_000);
    const requestId = `asc20-unfunded-${randomUUID()}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(complete({
      prompt: "must never reach provider",
      model: "test/model",
      userId,
      requestId,
      nexusBilling: { mode: "strict_compute", operationKey: `op-${requestId}`, taskKey: `mission:${requestId}`, maximumCostMicros: 100_000 },
    })).rejects.toMatchObject({ name: "ComputeCreditError", code: "insufficient_compute_credits" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await reservationsForTask(userId, `mission:${requestId}`)).toHaveLength(0);
  });

  it("prevents duplicate strict inference execution and duplicate reconciliation side effects", async () => {
    const userId = await makeUser("strict-duplicate");
    await issueComputeCredits(userId, 200_000);
    const requestId = `asc20-duplicate-${randomUUID()}`;
    const operationKey = `op-${requestId}`;
    const taskKey = `mission:${requestId}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(completionPayload("once", 0.000001)));
    await complete({
      prompt: "execute once",
      model: "test/model",
      userId,
      requestId,
      nexusBilling: { mode: "strict_compute", operationKey, taskKey, maximumCostMicros: 100_000 },
    });
    await expect(complete({
      prompt: "duplicate must not execute",
      model: "test/model",
      userId,
      requestId,
      nexusBilling: { mode: "strict_compute", operationKey, taskKey, maximumCostMicros: 100_000 },
    })).rejects.toMatchObject({ name: "ComputeCreditError" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [reservation] = await reservationsForTask(userId, taskKey);
    const ledgerRows = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.reservationDbId, reservation!.id));
    expect(ledgerRows).toHaveLength(3);
    expect(reservation).toMatchObject({ status: "settled", consumedMicros: 1, releasedMicros: 99_999 });
  });

  it("marks provider 5xx inference as uncertain, blocks additional spend until reconciliation, and resolves manual reconciliation exactly once", async () => {
    const userId = await makeUser("strict-uncertain");
    await issueComputeCredits(userId, 200_000);
    const requestId = `asc20-uncertain-${randomUUID()}`;
    const taskKey = `mission:${requestId}`;
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("provider failure", { status: 500 }));
    await expect(complete({
      prompt: "uncertain provider outcome",
      model: "test/model",
      userId,
      requestId,
      nexusBilling: { mode: "strict_compute", operationKey: `op-${requestId}`, taskKey, maximumCostMicros: 100_000 },
    })).rejects.toThrow(/OpenRouter API error 500/);

    const [reservation] = await reservationsForTask(userId, taskKey);
    expect(reservation).toMatchObject({ status: "reconciliation_required", consumedMicros: 0, releasedMicros: 0 });

    const isolatedRequestId = `asc20-isolated-${randomUUID()}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockClear();
    fetchSpy.mockResolvedValueOnce(jsonResponse(completionPayload("isolated", 0.000001)));
    await expect(complete({
      prompt: "additional spend remains blocked while the prior reservation is unresolved",
      model: "test/model",
      userId,
      requestId: isolatedRequestId,
      nexusBilling: { mode: "strict_compute", operationKey: `op-${isolatedRequestId}`, taskKey: `mission:${isolatedRequestId}`, maximumCostMicros: 1_000 },
    })).rejects.toMatchObject({ name: "ComputeCreditError", code: "usage_reconciliation_required" });
    await expect(complete({
      prompt: "the unresolved operation itself must not repeat",
      model: "test/model",
      userId,
      requestId,
      nexusBilling: { mode: "strict_compute", operationKey: `op-${requestId}`, taskKey, maximumCostMicros: 100_000 },
    })).rejects.toMatchObject({ name: "ComputeCreditError" });
    expect(fetchSpy).not.toHaveBeenCalled();

    const resolution = await resolveComputeReservationManually(userId, {
      reservationId: reservation!.reservationId,
      providerActualAmountMicros: 20_000,
      usageStartedAt: new Date(Date.now() - 1_000),
      usageEndedAt: new Date(),
      evidenceReference: `provider-final-${requestId}`,
      reason: "owner-verified final OpenRouter billing evidence",
      idempotencyKey: `manual-${requestId}`,
      evidence: { providerBillingFinal: true },
    });
    expect(resolution).toMatchObject({ billedMicros: 20_000, releasedMicros: 80_000, deduplicated: false });
    const replay = await resolveComputeReservationManually(userId, {
      reservationId: reservation!.reservationId,
      providerActualAmountMicros: 20_000,
      usageStartedAt: new Date(Date.now() - 1_000),
      usageEndedAt: new Date(),
      evidenceReference: `provider-final-${requestId}`,
      reason: "owner-verified final OpenRouter billing evidence",
      idempotencyKey: `manual-${requestId}`,
      evidence: { providerBillingFinal: true },
    });
    expect(replay.deduplicated).toBe(true);
    const ledgerRows = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.reservationDbId, reservation!.id));
    expect(ledgerRows.filter((row) => row.entryType === "usage")).toHaveLength(1);
  });

  it("marks an interrupted strict stream as uncertain rather than releasing or fabricating cost", async () => {
    const userId = await makeUser("strict-stream");
    await issueComputeCredits(userId, 100_000);
    const requestId = `asc20-stream-${randomUUID()}`;
    const taskKey = `mission:${requestId}`;
    const sse = [
      `data: ${JSON.stringify({ id: "provider-stream", model: "test/model", choices: [{ delta: { content: "partial" } }] })}`,
      `data: ${JSON.stringify({ model: "test/model", choices: [{ delta: { content: "-interrupted" } }] })}`,
      "data: [DONE]", "",
    ].join("\n\n");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(sse, { status: 200 }));

    for await (const _chunk of streamCompletion({
      prompt: "interrupt stream",
      model: "test/model",
      userId,
      requestId,
      nexusBilling: { mode: "strict_compute", operationKey: `op-${requestId}`, taskKey, maximumCostMicros: 50_000 },
    })) break;

    const [reservation] = await reservationsForTask(userId, taskKey);
    expect(reservation).toMatchObject({ status: "reconciliation_required", consumedMicros: 0, releasedMicros: 0 });
    const usageRows = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.reservationDbId, reservation!.id));
    expect(usageRows).toHaveLength(0);
    await resolveComputeReservationManually(userId, {
      reservationId: reservation!.reservationId,
      providerActualAmountMicros: 0,
      usageStartedAt: new Date(Date.now() - 1_000),
      usageEndedAt: new Date(),
      evidenceReference: `provider-stream-final-${requestId}`,
      reason: "owner-verified interrupted stream produced no final provider billing",
      idempotencyKey: `manual-stream-${requestId}`,
      evidence: { providerBillingFinal: true },
    });
  });

  it("marks strict stream transport failure as uncertain after provider execution begins", async () => {
    const userId = await makeUser("strict-stream-transport");
    await issueComputeCredits(userId, 100_000);
    const requestId = `asc20-stream-transport-${randomUUID()}`;
    const taskKey = `mission:${requestId}`;
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("provider transport disconnected"));
    await expect((async () => {
      for await (const _chunk of streamCompletion({
        prompt: "transport failure",
        model: "test/model",
        userId,
        requestId,
        nexusBilling: { mode: "strict_compute", operationKey: `op-${requestId}`, taskKey, maximumCostMicros: 50_000 },
      })) {
        // no chunks expected
      }
    })()).rejects.toThrow(/provider transport disconnected/);
    const [reservation] = await reservationsForTask(userId, taskKey);
    expect(reservation).toMatchObject({ status: "reconciliation_required", consumedMicros: 0, releasedMicros: 0 });
  });

  it("serializes concurrent operation reservations atomically and rejects overspending", async () => {
    const userId = await makeUser("concurrent-reservations");
    await issueComputeCredits(userId, 100_000);
    const attempts = await Promise.all(Array.from({ length: 4 }, (_, index) => reserveComputeCreditsForOperation({
      userId,
      providerId: "runtime-worker",
      resourceKind: "worker_execution",
      operationKey: `concurrent-${index}`,
      taskKey: `mission:concurrent-${stamp}`,
      amountMicros: 40_000,
      idempotencyKey: `asc20-concurrent-${stamp}-${index}`,
      ttlMs: 60_000,
    })));
    expect(attempts.filter((attempt) => attempt.authorized)).toHaveLength(2);
    expect(attempts.filter((attempt) => !attempt.authorized && attempt.code === "insufficient_compute_credits")).toHaveLength(2);
    const reservations = await reservationsForTask(userId, `mission:concurrent-${stamp}`);
    expect(reservations).toHaveLength(2);
    expect(reservations.reduce((sum, row) => sum + row.amountMicros, 0)).toBe(80_000);
  });

  it("allows authoritative late provider evidence to resolve an uncertain operation exactly once", async () => {
    const userId = await makeUser("late-resolution");
    await issueComputeCredits(userId, 100_000);
    const taskKey = `mission:late-${randomUUID()}`;
    const reservation = await reserveComputeCreditsForOperation({
      userId,
      providerId: "runtime-worker",
      resourceKind: "worker_execution",
      operationKey: "late-resolution-operation",
      taskKey,
      amountMicros: 50_000,
      idempotencyKey: `asc20-late-reserve-${randomUUID()}`,
      ttlMs: 60_000,
    });
    if (!reservation.authorized) throw new Error(reservation.reason);
    await beginComputeOperationExecution({
      userId,
      reservationId: reservation.reservation.reservationId,
      executionReference: `late-execution-${randomUUID()}`,
    });
    const uncertain = await finalizeComputeOperationReservation({
      userId,
      reservationId: reservation.reservation.reservationId,
      idempotencyKey: `asc20-late-uncertain-${randomUUID()}`,
      outcome: { kind: "uncertain", reason: "expiration sweep could not verify provider billing", evidence: { sweep: true } },
    });
    expect(uncertain.reconciliationRequired).toBe(true);
    const resolved = await finalizeComputeOperationReservation({
      userId,
      reservationId: reservation.reservation.reservationId,
      idempotencyKey: `asc20-late-metered-${randomUUID()}`,
      outcome: { kind: "metered", actualCostMicros: 5_000, evidence: { authoritativeLateProviderEvidence: true }, usageStatus: "final" },
      usageStartedAt: new Date(Date.now() - 10),
      usageEndedAt: new Date(),
    });
    expect(resolved).toMatchObject({ reconciliationRequired: false, billedMicros: 5_000, releasedMicros: 45_000, deduplicated: false });
    const finalReservation = resolved.reservation;
    expect(finalReservation.status).toBe("settled");
    expect(((finalReservation.metadata as Record<string, unknown>).priorUncertainFinalization as Record<string, unknown>).reconciliationRequired).toBe(true);
    const usageRows = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.reservationDbId, reservation.reservation.id));
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]).toMatchObject({ amountMicros: 5_000, status: "final" });
  });

  it("rejects metered settlement when execution never started", async () => {
    const userId = await makeUser("unstarted-metered");
    await issueComputeCredits(userId, 100_000);
    const reservation = await reserveComputeCreditsForOperation({
      userId,
      providerId: "runtime-worker",
      resourceKind: "worker_execution",
      operationKey: "unstarted-metered-operation",
      taskKey: `mission:unstarted-${randomUUID()}`,
      amountMicros: 20_000,
      idempotencyKey: `asc20-unstarted-reserve-${randomUUID()}`,
      ttlMs: 60_000,
    });
    if (!reservation.authorized) throw new Error(reservation.reason);
    await expect(finalizeComputeOperationReservation({
      userId,
      reservationId: reservation.reservation.reservationId,
      idempotencyKey: `asc20-unstarted-final-${randomUUID()}`,
      outcome: { kind: "metered", actualCostMicros: 1_000 },
    })).rejects.toMatchObject({ code: "operation_execution_not_started" });
    const [unchanged] = await db.select().from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.id, reservation.reservation.id));
    expect(unchanged).toMatchObject({ status: "active", consumedMicros: 0, releasedMicros: 0 });
  });

  it("executes concurrent controlled worker missions through the infrastructure brain with exact ledger invariants", async () => {
    const userId = await makeUser("brain-mission");
    await issueComputeCredits(userId, 500_000);
    const missionKey = `phase20-mission-${randomUUID()}`;
    const operations: NexusMeteredOperationSpec[] = [0, 1, 2].map((index) => ({
      operationKey: `metered-${index}`,
      resourceKind: "worker_execution" as const,
      providerId: "runtime-worker",
      maximumCostMicros: 100_000,
      syntheticOutcome: "metered_success" as const,
      actualCostMicros: 20_000 + index,
      durationMs: 40,
    }));
    operations.push({
      operationKey: "rejected-before-billing",
      resourceKind: "worker_execution",
      providerId: "runtime-worker",
      maximumCostMicros: 100_000,
      syntheticOutcome: "provider_rejected",
      durationMs: 40,
    });
    const result = await invokeInfrastructureBrain(infrastructureComputeBrainImplementation(), {
      operation: "execute_controlled_nexus_missions",
      userId,
      missionKey,
      missionBudgetMicros: 450_000,
      maxConcurrency: 4,
      operations,
      confirmSandboxOperations: true as const,
      idempotencyKey: `asc20-mission-${randomUUID()}`,
    }, userId);

    expect(result.status, result.error?.message).toBe("completed");
    const output = result.output as Record<string, unknown>;
    expect(output).toMatchObject({
      operation: "execute_controlled_nexus_missions",
      missionKey,
      exactInvariant: true,
      simulationOnly: true,
      operationCount: 4,
      completedOperations: 4,
    });
    expect(Number(output.maxObservedConcurrency)).toBeGreaterThanOrEqual(2);
    const accounting = output.accounting as Record<string, unknown>;
    expect(accounting).toMatchObject({
      usageTotalMicros: 60_003,
      usageLedgerTotalMicros: 60_003,
      consumedReservationMicros: 60_003,
      reconciliationRequiredCount: 0,
      zeroMarkup: true,
      noAutomaticRechargeActivated: true,
    });
    const outputOperations = output.operations as Array<Record<string, unknown>>;
    expect(outputOperations.every((operation) => operation.authorized === true)).toBe(true);
    expect(outputOperations.find((operation) => operation.operationKey === "rejected-before-billing")).toMatchObject({ billedMicros: 0, releasedMicros: 100_000 });
  }, 120_000);

  it("replays operation finalization idempotently without duplicate usage or ledger mutations", async () => {
    const userId = await makeUser("finalization-replay");
    await issueComputeCredits(userId, 100_000);
    const taskKey = `mission:replay-${randomUUID()}`;
    const reservation = await reserveComputeCreditsForOperation({
      userId,
      providerId: "runtime-worker",
      resourceKind: "worker_execution",
      operationKey: "replay-operation",
      taskKey,
      amountMicros: 50_000,
      idempotencyKey: `asc20-replay-reserve-${randomUUID()}`,
      ttlMs: 60_000,
    });
    if (!reservation.authorized) throw new Error(reservation.reason);
    await beginComputeOperationExecution({
      userId,
      reservationId: reservation.reservation.reservationId,
      executionReference: `replay-execution-${randomUUID()}`,
    });
    const finalKey = `asc20-replay-final-${randomUUID()}`;
    const outcome = { kind: "metered" as const, actualCostMicros: 10_000, evidence: { test: true }, usageStatus: "metered" as const };
    const first = await finalizeComputeOperationReservation({
      userId,
      reservationId: reservation.reservation.reservationId,
      idempotencyKey: finalKey,
      outcome,
      usageStartedAt: new Date(Date.now() - 10),
      usageEndedAt: new Date(),
    });
    const replay = await finalizeComputeOperationReservation({
      userId,
      reservationId: reservation.reservation.reservationId,
      idempotencyKey: finalKey,
      outcome,
      usageStartedAt: new Date(Date.now() - 10),
      usageEndedAt: new Date(),
    });
    expect(first.deduplicated).toBe(false);
    expect(replay.deduplicated).toBe(true);
    const usageRows = await db.select().from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.reservationDbId, reservation.reservation.id));
    const ledgerRows = await db.select().from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.reservationDbId, reservation.reservation.id));
    expect(usageRows).toHaveLength(1);
    expect(ledgerRows).toHaveLength(3);
  });
});
