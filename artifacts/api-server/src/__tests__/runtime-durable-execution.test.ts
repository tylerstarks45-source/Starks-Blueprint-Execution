/** Phase 25 durable distributed execution integration coverage. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  pool,
  usersTable,
  businessesTable,
  runtimeJobsTable,
  runtimeJobDeadLettersTable,
} from "@workspace/db";
import {
  enqueue,
  claimNextJob,
  completeJob,
  failJob,
  deferJob,
  pauseJob,
  resumeJob,
  requestJobCancellation,
  cancelClaimedJob,
  isJobCancellationRequested,
  updateJobCheckpoint,
  getJobEvents,
  getJobById,
  reclaimExpiredJobLeases,
  resetOrphanedJobs,
} from "../lib/runtime/jobs";
import {
  registerRuntimeWorker,
  heartbeatRuntimeWorker,
  getRuntimeWorker,
  type RuntimeWorkerRegistration,
} from "../lib/runtime/workers";

let ownerId: number;
let attackerId: number;
let businessId: number;
let workerA: RuntimeWorkerRegistration;
let workerB: RuntimeWorkerRegistration;
let adminId: number;

const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

async function claim(jobIds: string[], worker = workerA) {
  return claimNextJob({ workerId: worker.workerId, workerDbId: worker.id, jobIds, leaseMs: 15_000 });
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `durable_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `durable_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `durable_admin_${stamp}@test.internal`, role: "ADMIN", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  attackerId = users[1]!.id;
  adminId = users[2]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "Durable execution fixture" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  workerA = await registerRuntimeWorker({ workerKind: "runtime", capacity: 2, metadata: { fixture: "phase25-a" } });
  workerB = await registerRuntimeWorker({ workerKind: "runtime", capacity: 2, metadata: { fixture: "phase25-b" } });
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, attackerId, adminId]));
});

describe.sequential("durable distributed runtime execution", () => {
  it("registers and heartbeats workers", async () => {
    await heartbeatRuntimeWorker(workerA.workerId);
    const worker = await getRuntimeWorker(workerA.workerId);
    expect(worker).toMatchObject({ workerId: workerA.workerId, workerKind: "runtime", status: "active", capacity: 2 });
  });

  it("deduplicates enqueue by scoped idempotency key", async () => {
    const key = `idem-${Date.now()}`;
    const first = await enqueue("ash_task", { userId: ownerId, instruction: "idempotency fixture" }, { userId: ownerId, idempotencyKey: key });
    const second = await enqueue("ash_task", { userId: ownerId, instruction: "idempotency fixture" }, { userId: ownerId, idempotencyKey: key });
    expect(second).toBe(first);
    const rows = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, first));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: ownerId, idempotencyKey: key, status: "queued" });
  });

  it("rejects business-scoped jobs when the user does not own the business", async () => {
    await expect(enqueue(
      "business_health_analysis",
      { businessId, userId: attackerId },
      { businessId, userId: attackerId },
    )).rejects.toThrow(/does not own the target business/);

    const valid = await enqueue(
      "business_health_analysis",
      { businessId, userId: ownerId },
      { businessId, userId: ownerId },
    );
    const row = await getJobById(valid);
    expect(row).toMatchObject({ businessId, userId: ownerId, status: "queued" });
  });

  it("allows only one competing worker to claim the same job", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "single claim fixture" }, { userId: ownerId });
    const [claimA, claimB] = await Promise.all([
      claim([jobId], workerA),
      claim([jobId], workerB),
    ]);
    const claims = [claimA, claimB].filter(Boolean);
    expect(claims).toHaveLength(1);
    expect(claims[0]!.jobId).toBe(jobId);
    expect(claims[0]!.ownerWorkerId).toBeTruthy();
    expect(claims[0]!.claimToken).toBeTruthy();
    const winner = claimA ? workerA : workerB;
    const settled = await completeJob(jobId, { ok: true }, { workerId: winner.workerId, claimToken: claims[0]!.claimToken!, workerDbId: winner.id });
    expect(settled).toBe(true);
  });

  it("enforces per-type global concurrency caps across simultaneous worker claims", async () => {
    const firstId = await enqueue("business_improvement_pass", { userId: ownerId, instruction: "concurrency first" }, { userId: ownerId });
    const secondId = await enqueue("business_improvement_pass", { userId: ownerId, instruction: "concurrency second" }, { userId: ownerId });
    const options = { jobIds: [firstId, secondId], leaseMs: 15_000, maxActivePerType: 1 };
    const [claimA, claimB] = await Promise.all([
      claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, ...options }),
      claimNextJob({ workerId: workerB.workerId, workerDbId: workerB.id, ...options }),
    ]);
    const initialClaims = [
      { worker: workerA, job: claimA },
      { worker: workerB, job: claimB },
    ].filter((entry) => entry.job);
    expect(initialClaims).toHaveLength(1);

    const winner = initialClaims[0]!;
    expect(await completeJob(winner.job!.jobId, { ok: true }, { workerId: winner.worker.workerId, claimToken: winner.job!.claimToken!, workerDbId: winner.worker.id })).toBe(true);
    const remaining = await claimNextJob({ workerId: workerB.workerId, workerDbId: workerB.id, ...options });
    expect(remaining).toBeTruthy();
    expect([firstId, secondId]).toContain(remaining!.jobId);
    expect(remaining!.jobId).not.toBe(winner.job!.jobId);
    expect(await completeJob(remaining!.jobId, { ok: true }, { workerId: workerB.workerId, claimToken: remaining!.claimToken!, workerDbId: workerB.id })).toBe(true);
  });

  it("skips a saturated job type and claims unrelated eligible work", async () => {
    const runningTypeJobId = await enqueue("business_improvement_pass", { userId: ownerId, instruction: "saturated type running" }, { userId: ownerId });
    const saturatedQueuedJobId = await enqueue("business_improvement_pass", { userId: ownerId, instruction: "saturated type waiting" }, { userId: ownerId });
    const independentJobId = await enqueue("system_shutdown", { userId: ownerId, instruction: "independent work" }, { userId: ownerId });
    const options = { jobIds: [runningTypeJobId, saturatedQueuedJobId, independentJobId], leaseMs: 15_000, maxActivePerType: 1 };

    const running = await claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, ...options });
    expect(running?.jobId).toBe(runningTypeJobId);
    const independent = await claimNextJob({ workerId: workerB.workerId, workerDbId: workerB.id, jobIds: [saturatedQueuedJobId, independentJobId], leaseMs: 15_000, maxActivePerType: 1 });
    expect(independent?.jobId).toBe(independentJobId);

    expect(await completeJob(runningTypeJobId, { ok: true }, { workerId: workerA.workerId, claimToken: running!.claimToken!, workerDbId: workerA.id })).toBe(true);
    expect(await completeJob(independentJobId, { ok: true }, { workerId: workerB.workerId, claimToken: independent!.claimToken!, workerDbId: workerB.id })).toBe(true);
    const waiting = await claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, jobIds: [saturatedQueuedJobId], leaseMs: 15_000, maxActivePerType: 1 });
    expect(waiting?.jobId).toBe(saturatedQueuedJobId);
    expect(await completeJob(saturatedQueuedJobId, { ok: true }, { workerId: workerA.workerId, claimToken: waiting!.claimToken!, workerDbId: workerA.id })).toBe(true);
  });

  it("reselects same-type higher-priority work during competing claims", async () => {
    const firstHighId = await enqueue("business_improvement_pass", { userId: ownerId, instruction: "race high one" }, { userId: ownerId, priority: 1 });
    const secondHighId = await enqueue("business_improvement_pass", { userId: ownerId, instruction: "race high two" }, { userId: ownerId, priority: 1 });
    const lowerId = await enqueue("system_shutdown", { userId: ownerId, instruction: "lower priority" }, { userId: ownerId, priority: 9 });
    const options = { jobIds: [firstHighId, secondHighId, lowerId], leaseMs: 15_000, maxActivePerType: 2 };
    const [claimA, claimB] = await Promise.all([
      claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, ...options }),
      claimNextJob({ workerId: workerB.workerId, workerDbId: workerB.id, ...options }),
    ]);
    const claimedIds = [claimA?.jobId, claimB?.jobId].filter(Boolean).sort();
    expect(claimedIds).toEqual([firstHighId, secondHighId].sort());

    for (const [worker, job] of [[workerA, claimA], [workerB, claimB]] as const) {
      expect(job).toBeTruthy();
      expect(await completeJob(job!.jobId, { ok: true }, { workerId: worker.workerId, claimToken: job!.claimToken!, workerDbId: worker.id })).toBe(true);
    }
    const lower = await claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, jobIds: [lowerId], leaseMs: 15_000, maxActivePerType: 2 });
    expect(lower?.jobId).toBe(lowerId);
    expect(await completeJob(lowerId, { ok: true }, { workerId: workerA.workerId, claimToken: lower!.claimToken!, workerDbId: workerA.id })).toBe(true);
  });

  it("blocks dependencies and prevents claim-token theft", async () => {
    const parentId = await enqueue("ash_task", { userId: ownerId, instruction: "parent fixture" }, { userId: ownerId });
    const childId = await enqueue("ash_task", { userId: ownerId, instruction: "child fixture" }, { userId: ownerId, dependsOn: [parentId] });

    expect(await claim([childId], workerA)).toBeNull();
    const parent = await claim([parentId], workerA);
    expect(parent?.jobId).toBe(parentId);

    expect(await completeJob(parentId, { stolen: true }, { workerId: workerB.workerId, claimToken: "wrong-token", workerDbId: workerB.id })).toBe(false);
    expect(await completeJob(parentId, { ok: true }, { workerId: workerA.workerId, claimToken: parent!.claimToken!, workerDbId: workerA.id })).toBe(true);

    const child = await claim([childId], workerB);
    expect(child?.jobId).toBe(childId);
    expect(await completeJob(childId, { ok: true }, { workerId: workerB.workerId, claimToken: child!.claimToken!, workerDbId: workerB.id })).toBe(true);
  });

  it("reclaims expired leases without stealing healthy worker ownership", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "lease fixture" }, { userId: ownerId });
    const original = await claim([jobId], workerA);
    expect(original?.jobId).toBe(jobId);

    await resetOrphanedJobs();
    let row = await getJobById(jobId);
    expect(row).toMatchObject({ status: "active", ownerWorkerId: workerA.workerId, claimToken: original!.claimToken });

    await pool.query("UPDATE runtime_jobs SET lease_expires_at = NOW() - INTERVAL '1 second' WHERE job_id = $1", [jobId]);
    await reclaimExpiredJobLeases();
    row = await getJobById(jobId);
    expect(row).toMatchObject({ status: "retrying", claimToken: null, ownerWorkerId: workerA.workerId });

    // Recovery uses retry backoff in production; the fixture verifies eligibility
    // after that backoff has elapsed without waiting thirty seconds.
    await pool.query("UPDATE runtime_jobs SET run_after = NOW() WHERE job_id = $1", [jobId]);
    const recovered = await claim([jobId], workerB);
    expect(recovered?.jobId).toBe(jobId);
    expect(recovered?.ownerWorkerId).toBe(workerB.workerId);
    expect(await completeJob(jobId, { recovered: true }, { workerId: workerB.workerId, claimToken: recovered!.claimToken!, workerDbId: workerB.id })).toBe(true);
  });

  it("persists checkpoints and progress events only for the owning claim", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "checkpoint fixture" }, { userId: ownerId });
    const claimed = await claim([jobId], workerA);
    expect(claimed?.jobId).toBe(jobId);

    expect(await updateJobCheckpoint({ jobId, workerId: workerB.workerId, claimToken: "wrong-token", stage: "stolen", progress: 99 })).toBe(false);
    expect(await updateJobCheckpoint({ jobId, workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id, stage: "halfway", progress: 42, data: { fixture: true } })).toBe(true);

    const row = await getJobById(jobId);
    expect(row?.progress).toBe(42);
    expect((row?.checkpoint as Record<string, unknown>)?.["stage"]).toBe("halfway");
    const events = await getJobEvents(row!.id, 50);
    expect(events.map((event) => event.eventType)).toEqual(expect.arrayContaining(["enqueued", "claimed", "checkpoint"]));

    expect(await completeJob(jobId, { ok: true }, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id })).toBe(true);
  });

  it("pauses, resumes, and cancels queued work without execution", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "pause fixture" }, { userId: ownerId });
    expect(await pauseJob(jobId)).toBe("paused");
    expect(await claim([jobId], workerA)).toBeNull();
    expect((await getJobById(jobId))?.status).toBe("paused");

    expect(await resumeJob(jobId)).toBe("resumed");
    expect((await getJobById(jobId))?.status).toBe("queued");

    expect(await requestJobCancellation(jobId)).toBe("cancelled");
    expect((await getJobById(jobId))?.status).toBe("cancelled");
    expect(await claim([jobId], workerA)).toBeNull();
  });

  it("preserves cancellation intent when an active lease expires", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "cancel lease fixture" }, { userId: ownerId });
    const claimed = await claim([jobId], workerA);
    expect(claimed?.jobId).toBe(jobId);
    expect(await requestJobCancellation(jobId)).toBe("requested");
    await pool.query("UPDATE runtime_jobs SET lease_expires_at = NOW() - INTERVAL '1 second' WHERE job_id = $1", [jobId]);
    await reclaimExpiredJobLeases();
    expect((await getJobById(jobId))?.status).toBe("cancelled");
    expect(await claim([jobId], workerB)).toBeNull();
  });

  it("cooperatively cancels active claimed work", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "cancel active fixture" }, { userId: ownerId });
    const claimed = await claim([jobId], workerA);
    expect(claimed?.jobId).toBe(jobId);

    expect(await requestJobCancellation(jobId)).toBe("requested");
    expect(await isJobCancellationRequested(jobId, claimed!.claimToken!)).toBe(true);
    expect(await cancelClaimedJob(jobId, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id })).toBe(true);
    expect((await getJobById(jobId))?.status).toBe("cancelled");
  });

  it("enforces ownership on pause/resume/cancel/events routes", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "route control fixture" }, { userId: ownerId });

    expect((await request(app).post(`/api/runtime/jobs/${jobId}/pause`).set(auth(attackerId))).status).toBe(403);
    const paused = await request(app).post(`/api/runtime/jobs/${jobId}/pause`).set(auth(ownerId));
    expect(paused.status).toBe(200);
    expect(paused.body.status).toBe("paused");

    const events = await request(app).get(`/api/runtime/jobs/${jobId}/events`).set(auth(ownerId));
    expect(events.status).toBe(200);
    expect(events.body.some((event: { eventType: string }) => event.eventType === "paused")).toBe(true);

    expect((await request(app).post(`/api/runtime/jobs/${jobId}/resume`).set(auth(ownerId))).status).toBe(200);
    const cancelled = await request(app).post(`/api/runtime/jobs/${jobId}/cancel`).set(auth(ownerId)).send({ reason: "route fixture complete" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
  });


  it("defers still-active external work without failing or resetting retry attempts", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "defer active work fixture" }, { userId: ownerId, maxAttempts: 2 });
    const claimed = await claim([jobId], workerA);
    expect(claimed).toMatchObject({ jobId, attempt: 1, maxAttempts: 2, status: "active" });

    expect(await deferJob(jobId, "external execution is still active", 1_000, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id })).toBe(true);
    const deferred = await getJobById(jobId);
    expect(deferred).toMatchObject({ status: "retrying", attempt: 1, maxAttempts: 2 });
    expect(deferred?.error).toMatch(/still active/);

    await db.update(runtimeJobsTable).set({ runAfter: new Date(Date.now() - 1000) }).where(eq(runtimeJobsTable.jobId, jobId));
    const reclaimed = await claim([jobId], workerA);
    expect(reclaimed).toMatchObject({ jobId, attempt: 2, status: "active" });
    expect(await completeJob(jobId, { deferred: true }, { workerId: workerA.workerId, claimToken: reclaimed!.claimToken!, workerDbId: workerA.id })).toBe(true);
  });

  it("does not consume retry attempts for pure observer deferrals", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "observer deferral fixture" }, { userId: ownerId, maxAttempts: 1 });
    const claimed = await claim([jobId], workerA);
    expect(claimed).toMatchObject({ jobId, attempt: 1, maxAttempts: 1, status: "active" });

    expect(await deferJob(jobId, "duplicate observer only", 1_000, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id }, { discardAttempt: true })).toBe(true);
    const deferred = await getJobById(jobId);
    expect(deferred).toMatchObject({ status: "retrying", attempt: 0, maxAttempts: 1 });
    expect((deferred?.checkpoint as Record<string, unknown> | undefined)?.activeWorkDeferrals).toBe(1);

    await db.update(runtimeJobsTable).set({ runAfter: new Date(Date.now() - 1000) }).where(eq(runtimeJobsTable.jobId, jobId));
    const reclaimed = await claim([jobId], workerA);
    expect(reclaimed).toMatchObject({ jobId, attempt: 1, status: "active" });
    expect(await updateJobCheckpoint({ jobId, workerId: workerA.workerId, claimToken: reclaimed!.claimToken!, workerDbId: workerA.id, stage: "execution_started", progress: 5 })).toBe(true);
    const afterCheckpoint = await getJobById(jobId);
    expect((afterCheckpoint?.checkpoint as Record<string, unknown> | undefined)?.activeWorkDeferrals).toBe(1);
    expect(await completeJob(jobId, { observed: true }, { workerId: workerA.workerId, claimToken: reclaimed!.claimToken!, workerDbId: workerA.id })).toBe(true);
  });

  it("preserves single-attempt policy on manual replay", async () => {
    const jobId = await enqueue("send_email", { userId: ownerId, to: "owner@example.test", subject: "fixture", body: "fixture" }, { userId: ownerId, maxAttempts: 1 });
    const claimed = await claim([jobId], workerA);
    expect(claimed?.jobId).toBe(jobId);
    expect(await failJob(jobId, "provider outcome uncertain", claimed!.attempt, claimed!.maxAttempts, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id })).toBe(true);

    const replay = await request(app).post(`/api/runtime/jobs/${jobId}/retry`).set(auth(ownerId));
    expect(replay.status).toBe(200);
    const replayed = await getJobById(replay.body.newJobId);
    expect(replayed).toMatchObject({ jobType: "send_email", maxAttempts: 1, status: "queued" });
  });

  it("rejects cancellation for active provider video reconciliation", async () => {
    const videoJobId = `video-cancel-${Date.now()}`;
    await db.insert(runtimeJobsTable).values({
      jobId: videoJobId,
      userId: ownerId,
      jobType: "media_gen_video",
      status: "active",
      payload: { userId: ownerId, provider: "fixture", providerJobId: "fixture-provider-job" },
      attempt: 1,
      maxAttempts: 1,
      startedAt: new Date(),
    });

    const response = await request(app).post(`/api/runtime/jobs/${videoJobId}/cancel`).set(auth(ownerId));
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/cannot be cancelled/);
  });

  it("exposes operational worker and dead-letter monitoring to admins only", async () => {
    expect((await request(app).get("/api/runtime/operations").set(auth(ownerId))).status).toBe(403);
    const response = await request(app).get("/api/runtime/operations").set(auth(adminId));
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty("workers");
    expect(response.body).toHaveProperty("staleWorkers");
    expect(response.body).toHaveProperty("expiredActiveLeases");
    expect(response.body).toHaveProperty("dependencyBlockedJobs");
    expect(response.body).toHaveProperty("tenantFairness.maxActivePerTenant");
    expect(response.body).toHaveProperty("tenantFairness.activeByTenant");
    expect(response.body).toHaveProperty("deadLetters");
    expect(response.body.workers.some((worker: { workerId: string }) => worker.workerId === workerA.workerId)).toBe(true);
  });

  it("dead-letters terminal failures with execution metadata", async () => {
    const jobId = await enqueue("ash_task", { userId: ownerId, instruction: "dead letter fixture", nested: { apiKey: "fixture-secret", nestedSecret: "fixture-secret", safe: "kept" } }, { userId: ownerId, maxAttempts: 1 });
    const claimed = await claim([jobId], workerA);
    expect(claimed?.jobId).toBe(jobId);

    expect(await failJob(jobId, "terminal fixture failure", claimed!.attempt, claimed!.maxAttempts, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id })).toBe(true);
    const row = await getJobById(jobId);
    expect(row).toMatchObject({ status: "failed", error: "terminal fixture failure" });
    expect(row?.deadLetteredAt).toBeTruthy();

    const deadLetters = await db.select().from(runtimeJobDeadLettersTable).where(eq(runtimeJobDeadLettersTable.jobDbId, row!.id));
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]).toMatchObject({ jobId, jobType: "ash_task", userId: ownerId, error: "terminal fixture failure" });
    expect((deadLetters[0].payload as Record<string, unknown>)["instruction"]).toBe("dead letter fixture");
    expect(JSON.stringify(deadLetters[0].payload)).not.toContain("fixture-secret");
    expect(JSON.stringify(deadLetters[0].payload)).toContain("kept");
    const events = await getJobEvents(row!.id, 50);
    expect(events.map((event) => event.eventType)).toContain("dead_lettered");
  });
});
