/** Project TITAN Phase 44 controlled performance and scalability measurement.
 *
 * This harness measures isolated backend/control-plane behavior. It does not
 * invent production capacity numbers and does not call live providers.
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdirSync, statfsSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]),
}));
vi.mock("../lib/connectors/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/ssrf-guard")>();
  const fixture = (url: string) => {
    try { return new URL(url).hostname === "fixture.test"; } catch { return false; }
  };
  return {
    ...actual,
    isPublicAddress: (address: string) => address === "127.0.0.1" || actual.isPublicAddress(address),
    isBlockedUrl: (url: string) => (fixture(url) ? false : actual.isBlockedUrl(url)),
  };
});

import app from "../app";
import {
  db,
  pool,
  businessesTable,
  runtimeJobDependenciesTable,
  runtimeJobEventsTable,
  runtimeJobsTable,
  sggExchangeListings,
  usersTable,
} from "@workspace/db";
import { enqueue, claimNextJob, completeJob, reclaimExpiredJobLeases } from "../lib/runtime/jobs";
import { registerRuntimeWorker } from "../lib/runtime/workers";
import { createProject } from "../lib/unified-workspace/project-lifecycle-engine";
import { createFactoryBuild, runFactoryBuild } from "../lib/software-factory";
import { createOmegaTask, executeOmegaRuntimeTask, initializeOmegaWorkforce } from "../lib/omega-workforce";
import { buildAshSystemPrompt } from "../lib/ash-agent/context";
import { acquireOpenRouterInferenceSlot, getOpenRouterQueueStats } from "../lib/openrouter";
import { closeBrowser } from "../lib/browser/crawler";

let ownerId = 0;
let foreignId = 0;
let foreignBusinessId = 0;
let businessIds: number[] = [];
let projectId = 0;
let fixturePort = 0;

const fixtureServer = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html><html><head><title>Phase44 fixture</title></head><body><h1>Phase44 browser fixture</h1><p>controlled isolated browser content</p></body></html>");
});

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[index]!.toFixed(3));
}

function summarizeLatencies(values: number[]) {
  return {
    count: values.length,
    minMs: Number(Math.min(...values).toFixed(3)),
    meanMs: Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3)),
    p50Ms: percentile(values, 50),
    p95Ms: percentile(values, 95),
    maxMs: Number(Math.max(...values).toFixed(3)),
  };
}

async function measureOperations<T>(operations: Array<() => Promise<T>>, concurrency: number) {
  const latencies: number[] = [];
  const errors: string[] = [];
  const started = now();
  let cursor = 0;
  async function lane() {
    while (cursor < operations.length) {
      const index = cursor++;
      const operation = operations[index];
      if (!operation) return;
      const opStarted = now();
      try {
        await operation();
        latencies.push(now() - opStarted);
      } catch (error) {
        errors.push(error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, operations.length) }, () => lane()));
  const durationMs = now() - started;
  return {
    durationMs: Number(durationMs.toFixed(3)),
    operations: operations.length,
    concurrency,
    successfulOperations: latencies.length,
    failedOperations: errors.length,
    errors: errors.slice(0, 5),
    throughputPerSecond: Number((latencies.length / Math.max(durationMs / 1000, 0.001)).toFixed(3)),
    latency: latencies.length ? summarizeLatencies(latencies) : null,
  };
}

const secret = () => process.env.SESSION_SECRET!;
async function bearer(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: user!.role ?? "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await bearer(userId) };
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p44_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p44_foreign_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  foreignId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values([
    ...Array.from({ length: 20 }, (_, index) => ({ ownerId, name: `Phase44 measured business ${index + 1}`, businessType: "saas" })),
    { ownerId: foreignId, name: "Phase44 foreign business", businessType: "agency" },
  ]).returning({ id: businessesTable.id });
  businessIds = businesses.slice(0, 20).map((row) => row.id);
  foreignBusinessId = businesses[20]!.id;
  const project = await createProject({ userId: ownerId, businessId: businessIds[0]!, projectName: `Phase44 performance ${stamp}`, projectType: "saas", description: "Controlled Phase 44 measurement project" });
  projectId = project.id;
  await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
  fixturePort = (fixtureServer.address() as AddressInfo).port;
}, 120_000);

afterAll(async () => {
  await closeBrowser().catch(() => undefined);
  fixtureServer.close();
  const ids = [ownerId, foreignId].filter(Boolean);
  if (ids.length) {
    const jobs = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.userId, ids));
    const runtimeIds = jobs.map((row) => row.id);
    if (runtimeIds.length) {
      await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.jobDbId, runtimeIds)).catch(() => undefined);
      await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.dependsOnJobDbId, runtimeIds)).catch(() => undefined);
      await db.delete(runtimeJobEventsTable).where(inArray(runtimeJobEventsTable.jobDbId, runtimeIds)).catch(() => undefined);
      await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, runtimeIds)).catch(() => undefined);
    }
    await db.delete(businessesTable).where(inArray(businessesTable.ownerId, ids)).catch(() => undefined);
    await db.delete(usersTable).where(inArray(usersTable.id, ids)).catch(() => undefined);
  }
}, 120_000);

describe("Project TITAN Phase 44 performance and scalability measurement", () => {
  it("measures controlled API, database, execution, isolation, marketplace and resource behavior", async () => {
    const harnessStarted = now();
    const cpuBefore = process.cpuUsage();
    const memoryBefore = process.memoryUsage();
    let peakRssBytes = memoryBefore.rss;
    const memoryMonitor = setInterval(() => { peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss); }, 25);
    const measurements: Record<string, unknown> = {};

    try {
      const auth = await as(ownerId);
      measurements.apiLatency = {
        health: await measureOperations(Array.from({ length: 20 }, () => async () => {
          const response = await request(app).get("/api/healthz");
          if (response.status !== 200) throw new Error(`health status ${response.status}`);
        }), 4),
        authenticatedBusinessList: await measureOperations(Array.from({ length: 20 }, () => async () => {
          const response = await request(app).get("/api/businesses").set(auth);
          if (response.status !== 200) throw new Error(`business list status ${response.status}`);
        }), 4),
      };

      expect((measurements.apiLatency as any).health.failedOperations).toBe(0);
      expect((measurements.apiLatency as any).authenticatedBusinessList.failedOperations).toBe(0);

      const isolationResponses = await measureOperations(businessIds.map((businessId) => async () => {
        const response = await request(app).get(`/api/businesses/${businessId}`).set(auth);
        if (response.status !== 200) throw new Error(`business ${businessId} status ${response.status}`);
        if (Number(response.body.id) !== businessId) throw new Error(`business id mismatch ${response.body.id}/${businessId}`);
      }), 20);
      const foreign = await request(app).get(`/api/businesses/${foreignBusinessId}`).set(auth);
      expect(foreign.status).toBe(404);
      measurements.businessIsolationUnderLoad = { ...isolationResponses, businessCount: 20, foreignReadDenied: foreign.status === 404 };
      expect(isolationResponses.failedOperations).toBe(0);

      const userLookup = await measureOperations(Array.from({ length: 30 }, () => async () => {
        const rows = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, ownerId)).limit(1);
        if (rows.length !== 1) throw new Error("indexed user lookup missed");
      }), 5);
      const ownedBusinessLookup = await measureOperations(Array.from({ length: 30 }, () => async () => {
        const rows = await db.select({ id: businessesTable.id }).from(businessesTable).where(and(eq(businessesTable.ownerId, ownerId), inArray(businessesTable.id, businessIds))).limit(20);
        if (rows.length !== 20) throw new Error(`owned business lookup returned ${rows.length}`);
      }), 5);
      const runtimeQueueReads = await measureOperations(Array.from({ length: 20 }, () => async () => {
        await db.select({ count: sql<number>`count(*)` }).from(runtimeJobsTable).where(eq(runtimeJobsTable.userId, ownerId));
      }), 5);
      measurements.databasePerformance = { indexedUserLookup: userLookup, ownerBusinessLookup: ownedBusinessLookup, runtimeQueueCountRead: runtimeQueueReads };
      expect(userLookup.failedOperations + ownedBusinessLookup.failedOperations + runtimeQueueReads.failedOperations).toBe(0);

      const missionMetric = await measureOperations(Array.from({ length: 6 }, (_, index) => async () => {
        const response = await request(app).post("/api/missions").set(auth).send({ goal: `Phase44 concurrent mission ${index + 1}: measure isolated planning records`, businessId: businessIds[index % businessIds.length] });
        if (response.status !== 201) throw new Error(`mission status ${response.status}: ${JSON.stringify(response.body)}`);
        if (response.body.status !== "planning") throw new Error(`unexpected mission status ${response.body.status}`);
      }), 6);
      measurements.concurrentMissions = { ...missionMetric, scope: "mission creation/control-plane records; mission execution recovery is measured separately" };
      expect(missionMetric.failedOperations).toBe(0);

      const conversationMetric = await measureOperations(Array.from({ length: 6 }, (_, index) => async () => {
        const prompt = await buildAshSystemPrompt({ userId: ownerId, message: `Measure concurrent conversation context ${index + 1}`, surface: "web", businessId: businessIds[index % businessIds.length] });
        if (!prompt.includes("untrusted evidence")) throw new Error("ASH prompt missing untrusted-evidence boundary");
      }), 6);
      measurements.concurrentConversations = { ...conversationMetric, scope: "ASH system-context assembly without provider inference" };
      expect(conversationMetric.failedOperations).toBe(0);

      const workerCount = 4;
      const jobCount = 12;
      const workers = await Promise.all(Array.from({ length: workerCount }, (_, index) => registerRuntimeWorker({ workerKind: "runtime", capacity: 3, metadata: { fixture: "phase44", index } })));
      const jobIds: string[] = [];
      for (let index = 0; index < jobCount; index += 1) {
        jobIds.push(await enqueue("ash_task", { userId: ownerId, instruction: `phase44 worker throughput ${index}` }, { userId: ownerId, idempotencyKey: `p44-worker-${ownerId}-${index}` }));
      }
      const queueDepthBefore = jobIds.length;
      const workerStarted = now();
      const completedJobs = new Set<string>();
      async function workerLane(worker: Awaited<ReturnType<typeof registerRuntimeWorker>>) {
        for (;;) {
          const claim = await claimNextJob({ workerId: worker.workerId, workerDbId: worker.id, jobIds, leaseMs: 30_000 });
          if (!claim) return;
          const finished = await completeJob(claim.jobId, { measured: true }, { workerId: worker.workerId, claimToken: claim.claimToken!, workerDbId: worker.id });
          if (!finished) throw new Error(`worker completion rejected for ${claim.jobId}`);
          completedJobs.add(claim.jobId);
          if (completedJobs.size >= jobCount) return;
        }
      }
      await Promise.all(workers.map(workerLane));
      const workerDurationMs = now() - workerStarted;
      const [queueDepthAfterRow] = await db.select({ count: sql<number>`count(*)` }).from(runtimeJobsTable).where(and(inArray(runtimeJobsTable.jobId, jobIds), eq(runtimeJobsTable.status, "queued")));
      measurements.workerThroughput = {
        jobCount,
        workerCount,
        queueDepthBefore,
        queueDepthAfter: Number(queueDepthAfterRow?.count ?? 0),
        completedJobs: completedJobs.size,
        durationMs: Number(workerDurationMs.toFixed(3)),
        throughputJobsPerSecond: Number((jobCount / Math.max(workerDurationMs / 1000, 0.001)).toFixed(3)),
      };
      expect(completedJobs.size).toBe(jobCount);

      const recoveryJobId = await enqueue("ash_task", { userId: ownerId, instruction: "phase44 recovery timing" }, { userId: ownerId, idempotencyKey: `p44-recovery-${ownerId}` });
      const recoveryWorker = workers[0]!;
      const originalClaim = await claimNextJob({ workerId: recoveryWorker.workerId, workerDbId: recoveryWorker.id, jobIds: [recoveryJobId], leaseMs: 30_000 });
      expect(originalClaim?.jobId).toBe(recoveryJobId);
      await pool.query("UPDATE runtime_jobs SET lease_expires_at = NOW() - INTERVAL '1 second' WHERE job_id = $1", [recoveryJobId]);
      const recoveryStarted = now();
      await reclaimExpiredJobLeases(recoveryJobId);
      await pool.query("UPDATE runtime_jobs SET run_after = NOW() WHERE job_id = $1", [recoveryJobId]);
      const recoveredClaim = await claimNextJob({ workerId: workers[1]!.workerId, workerDbId: workers[1]!.id, jobIds: [recoveryJobId], leaseMs: 30_000 });
      expect(recoveredClaim?.jobId).toBe(recoveryJobId);
      expect(await completeJob(recoveryJobId, { recovered: true }, { workerId: workers[1]!.workerId, claimToken: recoveredClaim!.claimToken!, workerDbId: workers[1]!.id })).toBe(true);
      measurements.recoveryPerformance = {
        scenario: "expired runtime-job lease reclaimed and completed by another worker",
        durationMs: Number((now() - recoveryStarted).toFixed(3)),
        recovered: true,
      };

      const buildCreateStarted = now();
      const createdBuilds = [];
      for (let index = 0; index < 3; index += 1) {
        const created = await createFactoryBuild({ userId: ownerId, projectId, productType: "website", name: `Phase44 measured build ${index + 1}`, objective: "Measure controlled concurrent build execution", requirements: {} });
        if ("error" in created || !created.build) throw new Error(created.error ?? "factory build creation failed");
        createdBuilds.push(created.build);
      }
      const buildCreateMs = now() - buildCreateStarted;
      const buildRunStarted = now();
      const buildResults = await Promise.all(createdBuilds.map((build) => runFactoryBuild(ownerId, build.id)));
      const buildRunMs = now() - buildRunStarted;
      expect(buildResults.every((result) => result?.build.testStatus === "passed")).toBe(true);
      measurements.concurrentBuilds = {
        buildCount: createdBuilds.length,
        concurrency: createdBuilds.length,
        creationDurationMs: Number(buildCreateMs.toFixed(3)),
        executionDurationMs: Number(buildRunMs.toFixed(3)),
        throughputBuildsPerSecond: Number((createdBuilds.length / Math.max(buildRunMs / 1000, 0.001)).toFixed(3)),
        passed: buildResults.length,
      };

      const omegaInitStarted = now();
      const omegaInit = await initializeOmegaWorkforce(ownerId);
      const omegaInitMs = now() - omegaInitStarted;
      expect(omegaInit.counts.catalogRoles).toBe(150);
      expect(omegaInit.counts.activeAgents).toBe(150);
      const omegaDepartments = ["business-research", "backend-engineering", "security-engineering", "financial-revenue-intelligence"];
      const omegaTasks = [];
      for (let index = 0; index < omegaDepartments.length; index += 1) {
        const task = await createOmegaTask(ownerId, {
          businessId: businessIds[0]!,
          departmentKey: omegaDepartments[index]!,
          title: `Phase44 measured OMEGA task ${index + 1}`,
          instructions: "Produce deterministic bounded measurement evidence without model inference.",
          input: { measurement: index + 1 },
          costBudgetCents: 5,
          maxRetries: 0,
          requiresReview: true,
          idempotencyKey: `p44-omega-${ownerId}-${index}`,
        });
        omegaTasks.push(task.task.taskId);
      }
      const omegaStarted = now();
      const omegaResults = await Promise.all(omegaTasks.map((taskId) => executeOmegaRuntimeTask({ omegaTaskId: taskId })));
      const omegaDurationMs = now() - omegaStarted;
      expect(omegaResults.every((result) => result.status === "completed")).toBe(true);
      measurements.omegaThroughput = {
        workforceInitialization: { durationMs: Number(omegaInitMs.toFixed(3)), agents: omegaInit.counts.activeAgents, departments: omegaInit.counts.departments },
        controlledConcurrentTasks: { taskCount: omegaTasks.length, durationMs: Number(omegaDurationMs.toFixed(3)), throughputTasksPerSecond: Number((omegaTasks.length / Math.max(omegaDurationMs / 1000, 0.001)).toFixed(3)), policyMaxConcurrentTasks: omegaInit.policy.maxConcurrentTasks },
      };

      const marketplaceMetric = await measureOperations(Array.from({ length: 8 }, () => async () => {
        const response = await request(app).post("/api/exchange/listings").set(auth).send({
          listingType: "professional_service",
          title: "Phase44 marketplace consistency service",
          summary: "Concurrent idempotent listing creation measurement",
          fixedPriceCents: 12500,
          idempotencyKey: `p44-marketplace-${ownerId}`,
        });
        if (![200, 201].includes(response.status)) throw new Error(`listing status ${response.status}: ${JSON.stringify(response.body)}`);
      }), 8);
      const marketplaceRows = await db.select().from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, ownerId), eq(sggExchangeListings.idempotencyKey, `p44-marketplace-${ownerId}`)));
      measurements.marketplaceConsistency = {
        ...marketplaceMetric,
        concurrentIdenticalIdempotencyKeyCreations: 8,
        persistedListingRows: marketplaceRows.length,
        consistentExactlyOnce: marketplaceRows.length === 1,
      };
      expect(marketplaceRows).toHaveLength(1);

      const deviceRegister = await request(app).post("/api/devices/register").set(auth).send({
        name: "Phase44 measured desktop",
        surface: "desktop",
        scopes: ["conversation.read", "desktop.control"],
        idempotencyKey: `p44-device-${ownerId}`,
      });
      expect(deviceRegister.status).toBe(201);
      const deviceId = deviceRegister.body.device.deviceId;
      const permissions = await request(app).put(`/api/devices/${deviceId}/control/permissions`).set(auth).send({
        accessLevel: 1,
        permissions: {
          screen_viewing: true,
          screen_recording: false,
          mouse_control: false,
          keyboard_control: false,
          application_launch: false,
          browser_navigation: false,
          search_engine_access: false,
          website_interaction: false,
          external_account_operation: false,
          file_read: false,
          file_create: false,
          file_edit: false,
          file_move: false,
          file_download: false,
          file_upload: false,
          terminal_command: false,
          software_installation: false,
          network_access: false,
          background_execution: false,
          scheduled_execution: false,
          business_device_usage: true,
        },
        businessAssignments: [businessIds[0]],
        maxSessionMinutes: 30,
        idempotencyKey: `p44-device-permissions-${ownerId}`,
      });
      expect(permissions.status, JSON.stringify(permissions.body)).toBe(200);
      const deviceMetric = await measureOperations(Array.from({ length: 4 }, (_, index) => async () => {
        const response = await request(app).post("/api/devices/control/sessions").set(auth).send({ deviceId, businessId: businessIds[0]!, accessLevel: 1, idempotencyKey: `p44-device-session-${ownerId}-${index}` });
        if (![200, 201].includes(response.status) || response.body.session.status !== "active") throw new Error(`device session status ${response.status}: ${JSON.stringify(response.body)}`);
      }), 4);
      measurements.concurrentDeviceSessions = { ...deviceMetric, scope: "authenticated control-plane session creation, not live desktop execution" };
      expect(deviceMetric.failedOperations).toBe(0);

      const browserMetric = await measureOperations(Array.from({ length: 2 }, () => async () => {
        const response = await request(app).post("/api/browser-intelligence/workflows").set(auth).send({
          startUrl: `http://fixture.test:${fixturePort}/`,
          businessId: businessIds[0]!,
          maxDurationMs: 60000,
          steps: [{ type: "read_page" }],
        });
        if (response.status !== 200 || response.body.status !== "completed") throw new Error(`browser workflow status ${response.status}: ${JSON.stringify(response.body).slice(0, 500)}`);
      }), 2);
      measurements.concurrentBrowserSessions = { ...browserMetric, scope: "ephemeral browser workflows; no persistent cookie/storage session reuse was measured" };
      expect(browserMetric.failedOperations, browserMetric.errors.join(" | ")).toBe(0);

      const userKey = `user:${ownerId}`;
      let maxObservedActiveForUser = 0;
      let maxObservedQueued = 0;
      const queueMonitor = setInterval(() => {
        const stats = getOpenRouterQueueStats();
        maxObservedQueued = Math.max(maxObservedQueued, stats.queuedInference);
      }, 1);
      const openRouterStarted = now();
      await Promise.all(Array.from({ length: 6 }, async () => {
        const release = await acquireOpenRouterInferenceSlot("normal", ownerId);
        try {
          const active = getOpenRouterQueueStats().activeInferenceByUser[userKey] ?? 0;
          maxObservedActiveForUser = Math.max(maxObservedActiveForUser, active);
          await delay(25);
        } finally {
          release();
        }
      }));
      clearInterval(queueMonitor);
      const openRouterDurationMs = now() - openRouterStarted;
      measurements.openRouterThroughput = {
        scope: "internal priority/concurrency queue only; zero live provider calls and zero provider spend",
        requests: 6,
        simulatedWorkMsPerRequest: 25,
        durationMs: Number(openRouterDurationMs.toFixed(3)),
        throughputReservationsPerSecond: Number((6 / Math.max(openRouterDurationMs / 1000, 0.001)).toFixed(3)),
        maxObservedActiveForUser,
        maxObservedQueued,
        statsAfter: getOpenRouterQueueStats(),
      };
      expect(maxObservedActiveForUser).toBeLessThanOrEqual(3);
      expect(getOpenRouterQueueStats().activeInference).toBe(0);

      measurements.memoryCpuStorage = {
        scope: "test harness Node process and local filesystem only",
        memoryBefore: { rssBytes: memoryBefore.rss, heapUsedBytes: memoryBefore.heapUsed },
        peakRssBytes,
      };
    } finally {
      clearInterval(memoryMonitor);
    }

    const durationMs = now() - harnessStarted;
    const cpuAfter = process.cpuUsage(cpuBefore);
    const cpuMicros = cpuAfter.user + cpuAfter.system;
    const cpuUtilizationFraction = cpuMicros / Math.max(durationMs * 1000 * os.cpus().length, 1);
    let storage: Record<string, unknown> | null = null;
    try {
      const stats = statfsSync(path.resolve("."));
      storage = { blockSizeBytes: Number(stats.bsize), blocks: Number(stats.blocks), freeBlocks: Number(stats.bfree), availableBlocks: Number(stats.bavail) };
    } catch (error) {
      storage = { unavailable: error instanceof Error ? error.message : String(error) };
    }
    const memoryAfter = process.memoryUsage();
    measurements.memoryCpuStorage = {
      ...(measurements.memoryCpuStorage as Record<string, unknown>),
      memoryAfter: { rssBytes: memoryAfter.rss, heapUsedBytes: memoryAfter.heapUsed },
      peakRssBytes,
      processCpu: { userMicros: cpuAfter.user, systemMicros: cpuAfter.system, utilizationFractionAcrossAllCores: Number(cpuUtilizationFraction.toFixed(6)), logicalCores: os.cpus().length },
      storage,
    };

    const artifact = {
      phase: 44,
      artifact: "controlled_performance_scalability_measurements",
      generatedAt: new Date().toISOString(),
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        database: "isolated PostgreSQL test database",
        liveProviderCalls: 0,
        productionCapacityClaim: false,
      },
      totalHarnessDurationMs: Number(durationMs.toFixed(3)),
      measurements,
      interpretationLimits: [
        "Measurements are controlled isolated-backend evidence, not production capacity guarantees.",
        "OMEGA tasks were deterministic and did not use model inference.",
        "OpenRouter measurement exercises the internal queue only and performs zero provider calls.",
        "Browser sessions are ephemeral; no cookies/localStorage/sessionStorage persistence is used by the backend browser workflow path.",
        "Device measurement covers authenticated control-plane session creation, not execution on a physical user device.",
      ],
    };
    // Measured values are intentionally nondeterministic. CI runs this regression
    // before the clean-checkout release build, so it must not dirty the tracked
    // evidence artifact; validation runs opt in to refreshing that artifact.
    if (process.env.PHASE44_WRITE_MEASUREMENT_ARTIFACT === "true") {
      const artifactPath = path.resolve(process.cwd(), "../../docs/engineering/titan/phase44-performance-scalability.json");
      mkdirSync(path.dirname(artifactPath), { recursive: true });
      writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
    }

    expect((measurements.businessIsolationUnderLoad as any).foreignReadDenied).toBe(true);
    expect((measurements.marketplaceConsistency as any).consistentExactlyOnce).toBe(true);
    expect((measurements.recoveryPerformance as any).recovered).toBe(true);
  }, 300_000);
});
