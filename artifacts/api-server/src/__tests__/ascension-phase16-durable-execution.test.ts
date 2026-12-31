import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
const model = vi.hoisted(() => vi.fn());
vi.mock("../lib/openrouter", () => ({ complete: model, streamCompletion: vi.fn() }));
import { eq } from "drizzle-orm";
import { ashMissionsTable, db, runtimeJobDeadLettersTable, runtimeJobsTable, scheduledTasksTable, systemInstancesTable, usersTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { claimNextJob, completeJob, enqueue, getJobById, reclaimExpiredJobLeases, requestJobCancellation, updateJobCheckpoint } from "../lib/runtime/jobs";
import { registerRuntimeWorker, stopRuntimeWorker, type RuntimeWorkerRegistration } from "../lib/runtime/workers";
import { cancelDurableWorkflow, compileDurableWorkflow, inspectDurableWorkflow, missionStatusToDurableWorkflowState } from "../lib/runtime/durable-workflows";
import { runMissionAction } from "../lib/ash-missions/action-journal";
import { claimDueMissions, runMissionOnce } from "../lib/ash-missions/runner";
import { __schedulerStateForTests as scheduler } from "../lib/runtime/scheduler";
import { executeScheduledTaskJob } from "../lib/runtime/scheduled-task-execution";

let ownerId: number;
let otherId: number;
let workerA: RuntimeWorkerRegistration;
let workerB: RuntimeWorkerRegistration;

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `asc16_owner_${stamp}@test.internal`, membershipStatus: "active" },
    { email: `asc16_other_${stamp}@test.internal`, membershipStatus: "active" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  workerA = await registerRuntimeWorker({ workerKind: "runtime", capacity: 2, metadata: { fixture: "asc16-a" } });
  workerB = await registerRuntimeWorker({ workerKind: "runtime", capacity: 2, metadata: { fixture: "asc16-b" } });
}, 120_000);

afterAll(async () => {
  await stopRuntimeWorker(workerA.workerId).catch(() => {});
  await stopRuntimeWorker(workerB.workerId).catch(() => {});
  // The harness database is disposable. Leaving the unique fixture users in place avoids
  // cascading user-deletion lock order interference with unrelated parallel test files.
});

function claim(jobIds: string[], worker = workerA, maxActivePerTenant?: number) {
  return claimNextJob({ workerId: worker.workerId, workerDbId: worker.id, jobIds, leaseMs: 15_000, ...(maxActivePerTenant ? { maxActivePerTenant } : {}) });
}

async function bundleCrashingWorkerFixture(): Promise<string> {
  const testFile = fileURLToPath(import.meta.url);
  const apiServerRoot = path.resolve(path.dirname(testFile), "..", "..");
  const outdir = await mkdtemp(path.join(os.tmpdir(), "asc16-worker-fixture-"));
  const require = createRequire(import.meta.url);
  (globalThis as Record<string, unknown>)["require"] ??= require;
  const pinoPluginModule = require("esbuild-plugin-pino") as { default?: (options: { transports: string[] }) => unknown } | ((options: { transports: string[] }) => unknown);
  const pinoPlugin = typeof pinoPluginModule === "function" ? pinoPluginModule : pinoPluginModule.default!;
  await esbuild({
    entryPoints: [path.join(apiServerRoot, "src/__tests__/fixtures/phase16-crashing-worker.ts")],
    outdir,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    logLevel: "silent",
    outExtension: { ".js": ".mjs" },
    external: ["*.node", "sharp", "bcrypt", "argon2", "fsevents", "re2", "bufferutil", "utf-8-validate", "ssh2", "cpu-features", "isolated-vm", "lightningcss", "pg-native"],
    plugins: [pinoPlugin({ transports: ["pino-pretty"] }) as never],
    banner: { js: "import { createRequire as __bannerCrReq } from 'node:module';\nglobalThis.require = __bannerCrReq(import.meta.url);" },
  });
  return path.join(outdir, "phase16-crashing-worker.mjs");
}

async function terminateWorkerProcessAfterCheckpoint(bundlePath: string, jobId: string, workerId: string): Promise<void> {
  const child = spawn(process.execPath, [bundlePath, jobId, workerId], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`crashing worker fixture did not checkpoint within 15 seconds: ${stderr}`)), 15_000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      if (stdout.includes("checkpointed")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`crashing worker fixture exited before termination: code=${code} signal=${signal} stderr=${stderr}`));
    });
  });
  expect(child.kill("SIGKILL")).toBe(true);
  const exit = await exitPromise;
  expect(exit.code).not.toBe(0);
  expect(stdout).toContain("checkpointed");
}

describe.sequential("ASCENSION Phase 16 durable execution", () => {
  it("compiles dependency workflows idempotently and derives owner-visible state", async () => {
    const workflowKey = `asc16-compile-${randomUUID()}`;
    const plan = {
      workflowKey,
      userId: ownerId,
      tasks: [
        { key: "parent", jobType: "ash_task" as const, payload: { userId: ownerId, instruction: "compile parent" } },
        { key: "child", jobType: "ash_task" as const, dependsOn: ["parent"], payload: { userId: ownerId, instruction: "compile child" } },
      ],
    };
    const first = await compileDurableWorkflow(plan);
    const second = await compileDurableWorkflow({
      ...plan,
      tasks: [
        { ...plan.tasks[1]!, payload: { instruction: "compile child", userId: ownerId } },
        { ...plan.tasks[0]!, payload: { instruction: "compile parent", userId: ownerId } },
      ],
    });
    expect(second.compileFingerprint).toBe(first.compileFingerprint);
    expect(second.tasks.map((task) => task.jobId)).toEqual(first.tasks.map((task) => task.jobId));
    expect(first.rootJobIds).toHaveLength(1);
    expect(first.terminalJobIds).toHaveLength(1);

    const initial = await inspectDurableWorkflow(first, ownerId);
    expect(initial.state).toBe("queued");
    expect(initial.counts["queued"]).toBe(2);
    expect(initial.exactlyOnceExternalExecution).toBe(false);
    expect(missionStatusToDurableWorkflowState("waiting_approval")).toBe("waiting_for_approval");
    expect(missionStatusToDurableWorkflowState("waiting_connection")).toBe("waiting_for_external_dependency");
    expect(missionStatusToDurableWorkflowState("planning")).toBe("validating");
    await expect(inspectDurableWorkflow(first, otherId)).rejects.toThrow(/does not belong/);

    const childId = first.tasks.find((task) => task.key === "child")!.jobId;
    expect(await claim([childId])).toBeNull();
    const cancelled = await cancelDurableWorkflow(first, ownerId, "phase16 compile fixture cleanup");
    expect(cancelled.outcomes["cancelled"]).toBe(2);
    expect(cancelled.inspection.state).toBe("cancelled");
  });

  it("enforces tenant fairness while preserving per-type concurrency controls", async () => {
    const key = randomUUID();
    const ownerFirst = await enqueue("ash_task", { userId: ownerId, instruction: `fairness owner first ${key}` }, { userId: ownerId, priority: 1 });
    const ownerSecond = await enqueue("ash_task", { userId: ownerId, instruction: `fairness owner second ${key}` }, { userId: ownerId, priority: 2 });
    const otherJob = await enqueue("ash_task", { userId: otherId, instruction: `fairness other ${key}` }, { userId: otherId, priority: 3 });
    const jobIds = [ownerFirst, ownerSecond, otherJob];

    const first = await claim(jobIds, workerA, 1);
    expect(first?.jobId).toBe(ownerFirst);
    const second = await claim(jobIds, workerB, 1);
    expect(second?.jobId).toBe(otherJob);

    expect(await completeJob(ownerFirst, { ok: true }, { workerId: workerA.workerId, claimToken: first!.claimToken!, workerDbId: workerA.id })).toBe(true);
    expect(await completeJob(otherJob, { ok: true }, { workerId: workerB.workerId, claimToken: second!.claimToken!, workerDbId: workerB.id })).toBe(true);
    const remaining = await claim([ownerSecond], workerA, 1);
    expect(remaining?.jobId).toBe(ownerSecond);
    expect(await completeJob(ownerSecond, { ok: true }, { workerId: workerA.workerId, claimToken: remaining!.claimToken!, workerDbId: workerA.id })).toBe(true);
  });

  it("enforces tenant fairness across simultaneous claims for different job types", async () => {
    const jobTypes = ["connector_test", "health_check"] as const;
    const jobIds: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      jobIds.push(await enqueue(jobTypes[index % jobTypes.length]!, { userId: ownerId, fixture: `tenant-race-${index}` }, { userId: ownerId, maxAttempts: 1 }));
    }

    const claims = await Promise.all(jobIds.map((jobId, index) => claimNextJob({
      workerId: (index % 2 === 0 ? workerA : workerB).workerId,
      workerDbId: (index % 2 === 0 ? workerA : workerB).id,
      jobIds: [jobId],
      leaseMs: 15_000,
      maxActivePerTenant: 1,
    })));
    const claimed = claims.filter((job) => job !== null);
    expect(claimed.length).toBeLessThanOrEqual(1);

    for (const job of claimed) {
      await completeJob(job.jobId, { cleanup: true }, { workerId: job.ownerWorkerId!, claimToken: job.claimToken!, workerDbId: null });
    }
    for (const jobId of jobIds) {
      await requestJobCancellation(jobId, "phase16 concurrency fixture cleanup");
    }
  });

  it("recovers an interrupted compiled workflow on a replacement worker without repeating completed work", async () => {
    const workflowKey = `asc16-recover-${randomUUID()}`;
    const compiled = await compileDurableWorkflow({
      workflowKey,
      userId: ownerId,
      tasks: [
        { key: "stage-one", jobType: "ash_task", payload: { userId: ownerId, instruction: "first durable stage" } },
        { key: "stage-two", jobType: "ash_task", dependsOn: ["stage-one"], payload: { userId: ownerId, instruction: "second durable stage" } },
      ],
    });
    const parentId = compiled.tasks.find((task) => task.key === "stage-one")!.jobId;
    const childId = compiled.tasks.find((task) => task.key === "stage-two")!.jobId;

    const parent = await claim([parentId], workerA);
    expect(parent?.jobId).toBe(parentId);
    expect(await completeJob(parentId, { stage: "complete" }, { workerId: workerA.workerId, claimToken: parent!.claimToken!, workerDbId: workerA.id })).toBe(true);

    const crashingWorkerId = `asc16-crashing-${randomUUID()}`;
    const bundlePath = await bundleCrashingWorkerFixture();
    await terminateWorkerProcessAfterCheckpoint(bundlePath, childId, crashingWorkerId);
    const interruptedRow = await getJobById(childId);
    expect(interruptedRow).toMatchObject({ status: "active", ownerWorkerId: crashingWorkerId, progress: 50 });
    expect((interruptedRow?.checkpoint as Record<string, unknown>)?.["stage"]).toBe("process-terminated-after-checkpoint");
    const leaseRemainingMs = Math.max(0, (interruptedRow?.leaseExpiresAt?.getTime() ?? 0) - Date.now()) + 150;
    await new Promise((resolve) => setTimeout(resolve, leaseRemainingMs));
    const reclaim = await reclaimExpiredJobLeases(childId);
    expect(reclaim.reclaimed).toBe(1);
    // The production retry policy correctly applies backoff after lease loss. The
    // acceptance fixture fast-forwards that already-persisted retry instead of waiting
    // for the real backoff interval.
    await db.execute(sql`update runtime_jobs set run_after = now() where job_id = ${childId}`);

    const recovered = await claim([childId], workerB);
    expect(recovered?.jobId).toBe(childId);
    expect(recovered?.ownerWorkerId).toBe(workerB.workerId);
    expect(await completeJob(childId, { stage: "recovered", checkpointContinued: true }, { workerId: workerB.workerId, claimToken: recovered!.claimToken!, workerDbId: workerB.id })).toBe(true);
    expect(await completeJob(parentId, { repeated: true }, { workerId: workerA.workerId, claimToken: parent!.claimToken!, workerDbId: workerA.id })).toBe(false);

    const inspection = await inspectDurableWorkflow(compiled, ownerId);
    expect(inspection.state).toBe("completed");
    expect(inspection.jobs.find((job) => job.key === "stage-two")).toMatchObject({ status: "completed", attempt: 2, checkpointStage: "process-terminated-after-checkpoint" });
    const recompiled = await compileDurableWorkflow({
      workflowKey,
      userId: ownerId,
      tasks: [
        { key: "stage-one", jobType: "ash_task", payload: { userId: ownerId, instruction: "first durable stage" } },
        { key: "stage-two", jobType: "ash_task", dependsOn: ["stage-one"], payload: { userId: ownerId, instruction: "second durable stage" } },
      ],
    });
    expect(recompiled.tasks.map((task) => task.jobId)).toEqual(compiled.tasks.map((task) => task.jobId));
    expect((await getJobById(parentId))?.status).toBe("completed");
  });

  it("queues scheduled occurrences exactly once and settles them through the runtime worker path", async () => {
    const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: `ASC16 scheduler system ${randomUUID()}` }).returning({ id: systemInstancesTable.id });
    const occurrenceAt = new Date(Date.now() - 1_000);
    const [scheduled] = await db.insert(scheduledTasksTable).values({
      userId: ownerId,
      systemInstanceId: system!.id,
      name: "ASC16 durable schedule",
      scheduleType: "every_n_minutes",
      scheduleConfig: { intervalMinutes: 15 },
      actionType: "activity_log",
      actionParams: { description: "durable schedule receipt" },
      nextRunAt: occurrenceAt,
    }).returning();

    await scheduler.processDueTasks();
    await scheduler.processDueTasks();
    const jobs = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobType, "scheduled_task"));
    const matching = jobs.filter((job) => (job.payload as Record<string, unknown> | null)?.["scheduledTaskId"] === scheduled!.id);
    expect(matching).toHaveLength(1);
    expect(matching[0]).toMatchObject({ status: "queued", userId: ownerId, systemInstanceId: system!.id, maxAttempts: 1 });

    const claimed = await claim([matching[0]!.jobId], workerA);
    expect(claimed?.jobId).toBe(matching[0]!.jobId);
    const checkpoints: string[] = [];
    const result = await executeScheduledTaskJob((claimed!.payload ?? {}) as Record<string, unknown>, {
      checkpoint: async (stage) => { checkpoints.push(stage); },
    });
    expect(result).toMatchObject({ ok: true, scheduledTaskId: scheduled!.id, output: "durable schedule receipt" });
    expect(checkpoints).toEqual(["loading_scheduled_task", "executing_scheduled_action", "scheduled_action_settled"]);
    expect(await completeJob(claimed!.jobId, result, { workerId: workerA.workerId, claimToken: claimed!.claimToken!, workerDbId: workerA.id })).toBe(true);

    const [settled] = await db.select().from(scheduledTasksTable).where(eq(scheduledTasksTable.id, scheduled!.id));
    expect(settled).toMatchObject({ lastRunStatus: "success", lastRunError: null, failureCount: 0, enabled: true });
    expect(settled?.nextRunAt?.getTime()).toBeGreaterThan(Date.now());

    // Rewinding the schedule to the already completed occurrence must reconcile the
    // terminal idempotent receipt and advance the schedule rather than enqueueing it again.
    await db.update(scheduledTasksTable).set({ nextRunAt: occurrenceAt }).where(eq(scheduledTasksTable.id, scheduled!.id));
    await scheduler.processDueTasks();
    const terminalReplayRows = (await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobType, "scheduled_task")))
      .filter((job) => (job.payload as Record<string, unknown> | null)?.["scheduledTaskId"] === scheduled!.id);
    expect(terminalReplayRows).toHaveLength(1);
    const [rewound] = await db.select().from(scheduledTasksTable).where(eq(scheduledTasksTable.id, scheduled!.id));
    expect(rewound?.nextRunAt?.getTime()).toBeGreaterThan(Date.now());

    // If the worker disappears during a later occurrence, the single-attempt durable
    // job dead-letters for reconciliation instead of repeating a possibly committed external action.
    await db.update(scheduledTasksTable).set({ nextRunAt: new Date(Date.now() - 500) }).where(eq(scheduledTasksTable.id, scheduled!.id));
    await scheduler.processDueTasks();
    const interruptedRows = (await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobType, "scheduled_task")))
      .filter((job) => (job.payload as Record<string, unknown> | null)?.["scheduledTaskId"] === scheduled!.id && job.status === "queued");
    expect(interruptedRows).toHaveLength(1);
    const interrupted = await claim([interruptedRows[0]!.jobId], workerA);
    expect(interrupted?.jobId).toBe(interruptedRows[0]!.jobId);
    await db.execute(sql`update runtime_jobs set lease_expires_at = now() - interval '1 second' where job_id = ${interruptedRows[0]!.jobId}`);
    await reclaimExpiredJobLeases();
    const [deadLetter] = await db.select().from(runtimeJobDeadLettersTable).where(eq(runtimeJobDeadLettersTable.jobId, interruptedRows[0]!.jobId));
    expect(deadLetter).toBeTruthy();
    expect((deadLetter?.metadata as Record<string, unknown>)?.["externalReconciliationRequired"]).toBe(true);
    expect((await getJobById(interruptedRows[0]!.jobId))?.status).toBe("failed");
  });

  it("recovers a multi-stage mission after lease loss without repeating a completed side effect", async () => {
    const [mission] = await db.insert(ashMissionsTable).values({
      userId: ownerId,
      goal: "Research then publish the controlled offer",
      status: "running",
      steps: [
        { title: "Research the controlled offer", status: "done", result: "Research evidence was already saved." },
        { title: "Publish the controlled offer", status: "pending" },
      ],
      leaseUntil: new Date(Date.now() + 60_000),
    }).returning();
    const missionId = mission!.id;
    const input = { title: `Controlled offer ${randomUUID()}`, connector: "test" };
    const provider = vi.fn().mockResolvedValue({ published: true, receipt: "test-receipt" });

    const original = await runMissionAction(ownerId, missionId, 1, "launch", input, provider);
    expect(original).toEqual({ published: true, receipt: "test-receipt" });
    expect(provider).toHaveBeenCalledTimes(1);

    // The worker is interrupted after the side-effect receipt is journaled but before
    // the mission checkpoint is finished. A replay of the exact action must use the journal.
    const replayed = await runMissionAction(ownerId, missionId, 1, "launch", input, provider);
    expect(replayed).toEqual(original);
    expect(provider).toHaveBeenCalledTimes(1);
    await db.update(ashMissionsTable).set({ leaseUntil: new Date(Date.now() - 1_000), nextRunAt: new Date(0) }).where(eq(ashMissionsTable.id, missionId));

    const claimed = (await claimDueMissions(10)).find((row) => row.id === missionId);
    expect(claimed).toBeTruthy();
    model.mockResolvedValueOnce({ content: "The saved publication receipt completes the controlled offer.", model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0 });
    await runMissionOnce(claimed!);

    const [recovered] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, missionId));
    expect(recovered?.status).toBe("completed");
    expect(recovered?.steps[1]?.status).toBe("done");
    expect(provider).toHaveBeenCalledTimes(1);
    const prompt = model.mock.calls[0]?.[0]?.messages?.[0]?.content as string;
    expect(prompt).toContain("Already completed actions");
    expect(prompt).toContain("do not repeat");
  });

  it("rejects invalid workflow graphs before any job is enqueued", async () => {
    const workflowKey = `asc16-invalid-${randomUUID()}`;
    await expect(compileDurableWorkflow({
      workflowKey,
      userId: ownerId,
      tasks: [
        { key: "a", jobType: "ash_task", dependsOn: ["b"], payload: { userId: ownerId } },
        { key: "b", jobType: "ash_task", dependsOn: ["a"], payload: { userId: ownerId } },
      ],
    })).rejects.toThrow(/cycle/);
    await expect(compileDurableWorkflow({
      workflowKey,
      userId: ownerId,
      tasks: [{ key: "missing-dep", jobType: "ash_task", dependsOn: ["absent"], payload: { userId: ownerId } }],
    })).rejects.toThrow(/missing task/);
  });
});
