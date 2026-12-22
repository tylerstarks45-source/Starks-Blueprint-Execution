/** NEXUS Phases 11 and 13 compute optimization and lifecycle integration coverage. */
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  computeProviderRateCardsTable,
  computeSessionsTable,
  computeUsageRecordsTable,
  computeWorkloadBatchesTable,
  computeWorkloadRequestsTable,
  businessesTable,
  db,
  usersTable,
} from "@workspace/db";
import {
  computeOptimizationAnalytics,
  queueComputeWorkload,
  recordComputePerformanceMetric,
  registerComputeDependencyCache,
  runComputeLifecycleOptimizationSweep,
  scheduleComputeWorkloadBatch,
} from "../lib/compute/optimization";
import { createComputeSessionIntent } from "../lib/compute/sessions";
import type { ComputeProviderGateway, ComputeProviderReference, ComputeStatusReport } from "../lib/compute/contracts";
import { getTool } from "../lib/ash-agent/tools";

const tag = `nco${Date.now()}`;
const createdUserIds: number[] = [];
const providerIds: string[] = [];
let sequence = 0;

function nextId(prefix: string): string {
  sequence += 1;
  return `${tag}-${prefix}-${sequence}`;
}

async function makeUser(): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `${nextId("user")}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  createdUserIds.push(user!.id);
  return user!.id;
}

async function seedRates(providerId: string): Promise<void> {
  providerIds.push(providerId);
  const rates: Array<[string, number]> = [
    ["lightweight_research", 100_000],
    ["standard_business_operations", 200_000],
    ["software_engineering", 400_000],
    ["advanced_development", 800_000],
    ["high_performance", 1_600_000],
    ["enterprise", 3_200_000],
  ];
  await db.insert(computeProviderRateCardsTable).values(rates.map(([profileKey, microsPerHour]) => ({
    providerId,
    profileKey,
    rateCardVersion: `${providerId}-${profileKey}-v1`,
    microsPerHour,
    resourceSpec: {},
    status: "verified",
    effectiveFrom: new Date(Date.now() - 60_000),
    verifiedAt: new Date(),
    source: "offline optimization contract-test rate card",
    metadata: { offlineTest: true },
  })));
}

function workloadInput(overrides: Record<string, unknown> = {}) {
  return {
    workloadType: "browser_research",
    objective: "Inspect authorized web evidence for a bounded sandbox business task",
    requiresBrowser: true,
    estimatedRuntimeSeconds: 900,
    idempotencyKey: nextId("workload"),
    providerId: providerIds[0],
    ...overrides,
  } as const;
}

function optimizationProvider(providerId: string): { provider: ComputeProviderGateway; calls: { suspend: number; terminate: number } } {
  const calls = { suspend: 0, terminate: 0 };
  const report = (reference: ComputeProviderReference, state: string, reachable: boolean): ComputeStatusReport => ({
    reference: { ...reference, providerState: state },
    state: state === "terminated" ? "terminated" : state === "paused" ? "suspended" : "ready",
    reachable,
    providerObservedAt: new Date().toISOString(),
  });
  const provider: ComputeProviderGateway = {
    providerId,
    capabilities: async () => ({ providerId, operations: {} as never, resourceProfiles: [] as never, desktopStreaming: "unsupported", commercialActivationVerified: false, evidence: { test: true } }),
    createComputer: async () => { throw new Error("not used"); },
    startComputer: async (reference) => report(reference, "ready", true),
    shutdownComputer: async () => { throw new Error("unsupported"); },
    terminateComputer: async (reference) => { calls.terminate += 1; return report(reference, "terminated", false); },
    suspendComputer: async (reference) => { calls.suspend += 1; return report(reference, "paused", false); },
    resumeComputer: async (reference) => report(reference, "ready", true),
    inspectComputer: async (reference) => report(reference, "ready", true),
    configureResources: async (reference) => report(reference, "ready", true),
    executeCommand: async () => { throw new Error("unsupported"); },
    performFileOperation: async () => { throw new Error("unsupported"); },
    captureScreenshot: async () => { throw new Error("unsupported"); },
    performMouseAction: async () => { throw new Error("unsupported"); },
    performKeyboardAction: async () => { throw new Error("unsupported"); },
    createDesktopStream: async () => { throw new Error("unsupported"); },
    retrieveUsage: async () => { throw new Error("provider actual usage unavailable in this test"); },
    recoverSession: async () => { throw new Error("unsupported"); },
    preserveState: async () => ({ preservationId: "p", providerState: "paused", artifactReferences: [], createdAt: new Date().toISOString() }),
  };
  return { provider, calls };
}

afterAll(async () => {
  if (providerIds.length) await db.delete(computeProviderRateCardsTable).where(inArray(computeProviderRateCardsTable.providerId, providerIds));
  // Usage records are restrictive financial evidence; disposable validation users referenced by them are preserved.
});

describe.sequential("NEXUS compute optimization and lifecycle integration", () => {
  it("selects the least expensive capable profile and records exact forecast savings versus an unnecessary high-performance request", async () => {
    const userId = await makeUser();
    const providerId = nextId("provider");
    await seedRates(providerId);
    const planned = await queueComputeWorkload(userId, workloadInput({
      providerId,
      requestedProfileKey: "high_performance",
      minimumProfileKey: "lightweight_research",
    }));
    expect(planned.decision).toMatchObject({
      decision: "provision_dedicated",
      recommendedProfileKey: "lightweight_research",
      baselineProfileKey: "high_performance",
      estimatedCostMicros: 41_667,
      baselineCostMicros: 666_667,
      estimatedSavingsMicros: 625_000,
      costEstimateSource: "verified_rate_card",
    });
    expect(planned.decision.rationale).toMatch(/rejected as unnecessary/);
    expect(planned.decision.metadata).toMatchObject({
      costEstimateIsForecastNotActualCharge: true,
      actualChargesRequireProviderActualReconciliation: true,
      leastExpensiveCapableConfigurationSelected: true,
    });
  });

  it("fails closed for unsupported resource requirements instead of fabricating provider capacity", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const planned = await queueComputeWorkload(userId, workloadInput({
      providerId,
      workloadType: "advanced_engineering",
      requiresTerminal: true,
      requiresBrowser: false,
      requiredResources: { gpu: true },
    }));
    expect(planned.decision).toMatchObject({ decision: "unsupported_requirements", recommendedProfileKey: null, status: "blocked" });
    expect(planned.decision.rationale).toMatch(/no approved compute profile can satisfy/);
    await expect(queueComputeWorkload(userId, workloadInput({
      providerId,
      requiredResources: { cpuCount: 0 },
    }))).rejects.toMatchObject({ code: "invalid_required_resources" });
  });

  it("chooses a larger capable profile when verified provider pricing makes it less expensive", async () => {
    const userId = await makeUser();
    const directProvider = nextId("direct-nonmonotonic-provider");
    providerIds.push(directProvider);
    const directRates: Array<[string, number]> = [
      ["lightweight_research", 100_000],
      ["standard_business_operations", 50_000],
      ["software_engineering", 400_000],
      ["advanced_development", 800_000],
      ["high_performance", 1_600_000],
      ["enterprise", 3_200_000],
    ];
    await db.insert(computeProviderRateCardsTable).values(directRates.map(([profileKey, microsPerHour]) => ({
      providerId: directProvider,
      profileKey,
      rateCardVersion: `${directProvider}-${profileKey}-v1`,
      microsPerHour,
      resourceSpec: {},
      status: "verified",
      effectiveFrom: new Date(Date.now() - 60_000),
      verifiedAt: new Date(),
      source: "offline non-monotonic optimization rate card",
      metadata: { offlineTest: true },
    })));
    const planned = await queueComputeWorkload(userId, workloadInput({ providerId: directProvider }));
    expect(planned.decision).toMatchObject({
      decision: "provision_dedicated",
      recommendedProfileKey: "standard_business_operations",
      baselineProfileKey: "lightweight_research",
    });
    expect(planned.decision.rationale).toMatch(/verified rate card is less expensive/);
  });

  it("avoids provisioning a computer for ordinary operations with no execution surface", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const planned = await queueComputeWorkload(userId, workloadInput({
      providerId,
      workloadType: "business_operations",
      objective: "Run ordinary sandbox operations through existing platform systems",
      requiresBrowser: false,
      requiresFilesystem: false,
      requiresTerminal: false,
      requiresDesktop: false,
    }));
    expect(planned.decision).toMatchObject({
      decision: "no_compute_required",
      recommendedProfileKey: null,
      estimatedCostMicros: 0,
      status: "completed_no_compute",
    });
    expect(planned.decision.rationale).toMatch(/no browser, filesystem, terminal or desktop execution surface/);
  });

  it("exposes cost-aware compute optimization through the existing governed ASH compute tool without provisioning", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const result = await getTool("compute")!.run!(userId, {
      operation: "optimize",
      workloadType: "browser_research",
      objective: "Research authorized business evidence in a bounded browser workflow",
      requiresBrowser: true,
      reuseAuthorized: true,
      batchEligible: true,
      estimatedRuntimeSeconds: 900,
      idempotencyKey: nextId("ash-opt"),
    }) as Record<string, unknown>;
    expect(result).toMatchObject({
      contract: "nexus-compute-optimization/v1",
      decision: expect.any(String),
      costEstimateIsForecastNotActualCharge: true,
      liveProviderProvisioningOccurred: false,
      provisioningStillRequiresComputeCreditAuthorization: true,
    });
    expect(result["decisionId"]).toBeTruthy();
    expect(result["workloadId"]).toBeTruthy();
  });

  it("records a cost-aware necessity decision before ASH starts even an explicit compute workflow", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const result = await getTool("compute")!.run!(userId, {
      operation: "start",
      objective: "Run a bounded offline terminal validation workflow",
      profileKey: "high_performance",
      maximumAuthorizedCostMicros: "0",
      shutdownAllowanceMicros: "0",
      estimatedRuntimeSeconds: 900,
      idempotencyKey: nextId("ash-start"),
    }) as Record<string, unknown>;
    expect(result).toMatchObject({
      optimizationDecision: expect.any(String),
      optimizationDecisionId: expect.any(String),
      costEstimateIsForecastNotActualCharge: true,
      liveComputeActivated: false,
    });
    expect(result["sessionId"]).toBeTruthy();
    expect(result["recommendedProfileKey"]).not.toBe("high_performance");
    const sessions = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.userId, userId));
    expect(sessions.at(-1)?.profileKey).not.toBe("high_performance");
  });

  it("batches compatible workloads, schedules one governed session intent and preserves exact full worst-case authorization bounds", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const base = workloadInput({
      providerId,
      workloadType: "software_testing",
      objective: "Run bounded sandbox software validation",
      requiresBrowser: false,
      requiresFilesystem: true,
      requiresTerminal: true,
      batchEligible: true,
      estimatedRuntimeSeconds: 900,
    });
    const first = await queueComputeWorkload(userId, { ...base, idempotencyKey: nextId("batch-one") });
    const second = await queueComputeWorkload(userId, { ...base, idempotencyKey: nextId("batch-two") });
    expect(first.decision.decision).toBe("batch_new");
    expect(second.decision.decision).toBe("batch_existing");
    expect(second.batch?.id).toBe(first.batch?.id);
    expect(second.batch?.taskCount).toBe(2);
    expect(second.decision.estimatedCostMicros).toBe(0);

    const scheduled = await scheduleComputeWorkloadBatch(userId, first.batch!.batchId, { parallelLimit: 2 });
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.session).toMatchObject({
      profileKey: "software_engineering",
      maximumAuthorizedCostMicros: 1_666_667,
      shutdownAllowanceMicros: 66_667,
      state: "intent_created",
    });
    const requests = await db.select().from(computeWorkloadRequestsTable).where(eq(computeWorkloadRequestsTable.batchDbId, first.batch!.id));
    expect(requests.every((row) => row.status === "assigned" && row.computeSessionDbId === scheduled.session!.id)).toBe(true);

    const third = await queueComputeWorkload(userId, { ...base, idempotencyKey: nextId("batch-three") });
    expect(third.decision.decision).toBe("batch_new");
    const deferred = await scheduleComputeWorkloadBatch(userId, third.batch!.batchId, { parallelLimit: 1 });
    expect(deferred).toMatchObject({ status: "deferred_parallel_limit" });
    const [deferredBatch] = await db.select().from(computeWorkloadBatchesTable).where(eq(computeWorkloadBatchesTable.id, third.batch!.id)).limit(1);
    expect(deferredBatch?.state).toBe("deferred");

    const usageStart = new Date(Date.now() - 120_000);
    const usageEnd = new Date(Date.now() - 60_000);
    await db.insert(computeUsageRecordsTable).values([
      {
        usageRecordId: nextId("actual-usage"),
        userId,
        providerId,
        status: "reconciled",
        amountMicros: 12_345,
        usageStartedAt: usageStart,
        usageEndedAt: usageEnd,
        evidence: { usageSource: "provider_actual", providerEvidence: { offlineTest: true } },
        idempotencyKey: nextId("actual-usage"),
      },
      {
        usageRecordId: nextId("estimated-usage"),
        userId,
        providerId,
        status: "estimated",
        amountMicros: 99_999,
        usageStartedAt: usageStart,
        usageEndedAt: usageEnd,
        evidence: { usageSource: "estimated" },
        idempotencyKey: nextId("estimated-usage"),
      },
    ]);
    const analytics = await computeOptimizationAnalytics(userId);
    expect(analytics.actualReconciledCostMicros).toBe(12_345);
    expect(analytics.providerActualUsageRecordCount).toBe(1);
    expect(analytics.excludedNonProviderActualUsageRecordCount).toBe(1);
    expect(analytics.batchedWorkloadCount).toBe(3);
    expect(analytics.estimatedSavingsMicros).toBeGreaterThan(0);
    expect(analytics.estimatesAreForecastsNotActualCharges).toBe(true);
  });

  it("does not batch sensitive or credentialled workloads into shared compute capacity", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const input = workloadInput({
      providerId,
      workloadType: "terminal_task",
      objective: "Run a bounded sensitive terminal operation",
      requiresBrowser: false,
      requiresTerminal: true,
      batchEligible: true,
      sensitivity: "credentialled",
    });
    const first = await queueComputeWorkload(userId, { ...input, idempotencyKey: nextId("sensitive-one") });
    const second = await queueComputeWorkload(userId, { ...input, idempotencyKey: nextId("sensitive-two") });
    expect(first.decision.decision).toBe("provision_dedicated");
    expect(second.decision.decision).toBe("provision_dedicated");
    expect(first.batch).toBeNull();
    expect(second.batch).toBeNull();
    await expect(queueComputeWorkload(userId, { ...input, idempotencyKey: nextId("bad-sensitivity"), sensitivity: "unknown" })).rejects.toMatchObject({ code: "invalid_sensitivity_class" });
  });

  it("reuses only explicitly authorized compatible active sessions without creating duplicate computers", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const created = await createComputeSessionIntent(userId, {
      profileKey: "standard_business_operations",
      idempotencyKey: nextId("reuse-session"),
      taskKey: "shared-task",
      maximumAuthorizedCostMicros: "1000000",
      shutdownAllowanceMicros: "100000",
    });
    await db.update(computeSessionsTable).set({ state: "ready" }).where(eq(computeSessionsTable.id, created.session.id));
    const planned = await queueComputeWorkload(userId, workloadInput({
      providerId,
      workloadType: "business_operations",
      requiresBrowser: false,
      requiresTerminal: true,
      taskKey: "shared-task",
      reuseAuthorized: true,
      estimatedRuntimeSeconds: 600,
    }));
    expect(planned.decision).toMatchObject({ decision: "reuse_authorized_session", reuseSessionDbId: created.session.id, estimatedCostMicros: 0 });
    expect(planned.request.computeSessionDbId).toBe(created.session.id);
  });

  it("scopes dependency-cache reuse and records performance metrics without treating them as billing evidence", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    await registerComputeDependencyCache(userId, {
      profileKey: "software_engineering",
      cacheKey: "node-test-dependencies",
      artifactReference: "workspace-artifact://dependency-cache/test",
      taskKey: "task-a",
      isolationClass: "task_isolated",
      sha256: "a".repeat(64),
    });
    const hit = await queueComputeWorkload(userId, workloadInput({
      providerId,
      workloadType: "software_testing",
      requiresBrowser: false,
      requiresFilesystem: true,
      requiresTerminal: true,
      taskKey: "task-a",
      isolationClass: "task_isolated",
      dependencyCacheKey: "node-test-dependencies",
    }));
    const miss = await queueComputeWorkload(userId, workloadInput({
      providerId,
      workloadType: "software_testing",
      requiresBrowser: false,
      requiresFilesystem: true,
      requiresTerminal: true,
      taskKey: "task-b",
      isolationClass: "task_isolated",
      dependencyCacheKey: "node-test-dependencies",
    }));
    expect(hit.cacheHit?.artifactReference).toBe("workspace-artifact://dependency-cache/test");
    expect(miss.cacheHit).toBeNull();

    const created = await createComputeSessionIntent(userId, {
      profileKey: "software_engineering",
      idempotencyKey: nextId("metric-session"),
      maximumAuthorizedCostMicros: "1000000",
      shutdownAllowanceMicros: "100000",
    });
    const metric = await recordComputePerformanceMetric(userId, {
      sessionDbId: created.session.id,
      cpuPercent: 12,
      memoryPercent: 20,
      idleSeconds: 120,
      measurementSource: "system_observed",
      evidence: { testObservation: true },
    });
    expect(metric).toMatchObject({ cpuPercent: 12, measurementSource: "system_observed" });
    await expect(recordComputePerformanceMetric(userId, { sessionDbId: created.session.id, cpuPercent: 101 })).rejects.toMatchObject({ code: "invalid_performance_metric" });
  });

  it("detects idle computers and verifies automated suspension or termination through the provider boundary", async () => {
    const userId = await makeUser();
    const providerId = nextId("lifecycle-provider");
    providerIds.push(providerId);
    const { provider, calls } = optimizationProvider(providerId);
    const now = new Date();
    const makeReady = async (ageMinutes: number) => {
      const created = await createComputeSessionIntent(userId, {
        profileKey: "standard_business_operations",
        idempotencyKey: nextId("idle-session"),
        maximumAuthorizedCostMicros: "1000000",
        shutdownAllowanceMicros: "100000",
      });
      const old = new Date(now.getTime() - ageMinutes * 60_000);
      await db.update(computeSessionsTable).set({
        state: "ready",
        providerId,
        providerComputerId: `${providerId}-${created.session.id}`,
        providerState: "running",
        createdAt: old,
        updatedAt: old,
      }).where(eq(computeSessionsTable.id, created.session.id));
      return created.session.id;
    };
    const suspendId = await makeReady(20);
    const terminateId = await makeReady(120);
    const result = await runComputeLifecycleOptimizationSweep({
      now,
      userId,
      idleSuspendSeconds: 5 * 60,
      idleTerminateSeconds: 60 * 60,
      providerFactory: (id) => id === providerId ? provider : { ...provider, providerId: id },
    });
    expect(result).toMatchObject({ suspended: 1, terminated: 1, failures: 0 });
    expect(calls).toEqual({ suspend: 1, terminate: 1 });
    const rows = await db.select().from(computeSessionsTable).where(inArray(computeSessionsTable.id, [suspendId, terminateId]));
    expect(Object.fromEntries(rows.map((row) => [row.id, row.state]))).toEqual({ [suspendId]: "suspended", [terminateId]: "terminated" });
  });

  it("rejects compute planning against a business owned by another user", async () => {
    const userId = await makeUser();
    const foreignUserId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const [foreignBusiness] = await db.insert(businessesTable).values({
      ownerId: foreignUserId,
      name: `foreign compute business ${tag}`,
      businessType: "agency",
    }).returning({ id: businessesTable.id });
    await expect(queueComputeWorkload(userId, workloadInput({
      providerId,
      businessId: foreignBusiness!.id,
      requiresBrowser: false,
      requiresTerminal: true,
    }))).rejects.toMatchObject({ status: 404, code: "business_not_found" });
  });

  it("deduplicates exact workload retries and rejects conflicting idempotency reuse", async () => {
    const userId = await makeUser();
    const providerId = providerIds[0] ?? nextId("provider");
    if (!providerIds.includes(providerId)) await seedRates(providerId);
    const input = workloadInput({ providerId, idempotencyKey: nextId("dedupe") });
    const first = await queueComputeWorkload(userId, input);
    const second = await queueComputeWorkload(userId, input);
    expect(second.deduplicated).toBe(true);
    expect(second.request.workloadId).toBe(first.request.workloadId);
    await expect(queueComputeWorkload(userId, { ...input, objective: "different objective" })).rejects.toMatchObject({ code: "idempotency_conflict" });
  });
});
