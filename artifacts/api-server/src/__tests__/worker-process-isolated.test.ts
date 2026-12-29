import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  pool,
  usersTable,
  systemInstancesTable,
  runtimeJobsTable,
  runtimeWorkersTable,
} from "@workspace/db";
import { enqueue, getJobById, getJobEvents } from "../lib/runtime/jobs";
import { registerRuntimeWorker, stopRuntimeWorker } from "../lib/runtime/workers";

const databaseUrl = process.env["DATABASE_URL"] ?? "";
const testSessionSecret = process.env["CONVERGENCE_TEST_SESSION_SECRET"] ?? randomBytes(32).toString("hex");
const testCredentialEncryptionKey = process.env["CONVERGENCE_TEST_CREDENTIAL_ENCRYPTION_KEY"] ?? randomBytes(32).toString("hex");
const testOpenRouterFixture = process.env["CONVERGENCE_TEST_OPENROUTER_API_KEY"] ?? `fixture-${randomBytes(16).toString("hex")}-not-provider-access`;
const workerEntrypoint = fileURLToPath(new URL("../../dist/worker-index.mjs", import.meta.url));
const apiServerDirectory = fileURLToPath(new URL("../../", import.meta.url));
const workerProcesses: ChildProcess[] = [];
const jobIds: string[] = [];
const syntheticWorkerIds: string[] = [];
const createdUserIds: number[] = [];
const createdSystemInstanceIds: number[] = [];

function isolatedDatabaseUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Worker integration test requires a valid isolated DATABASE_URL.");
  }
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (
    process.env["CONVERGENCE_WORKER_ISOLATED_TEST"] !== "true"
    || parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:"
    || parsed.hostname !== "127.0.0.1"
    || !/^sgg_convergence_worker_[a-z0-9_]+$/i.test(databaseName)
  ) {
    throw new Error("Worker integration test refuses any database except a named loopback test database.");
  }
  return parsed;
}

// Validate during module collection, before any database connection or cleanup
// hook can target an unauthorized database.
isolatedDatabaseUrl(databaseUrl);

function workerEnv(database: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "/tmp",
    LANG: process.env["LANG"] ?? "C.UTF-8",
    NODE_ENV: "development",
    DATABASE_URL: database,
    SESSION_SECRET: testSessionSecret,
    CREDENTIAL_ENCRYPTION_KEY: testCredentialEncryptionKey,
    OPENROUTER_API_KEY: testOpenRouterFixture,
    CONVERGENCE_WORKER_ISOLATED_TEST: "true",
    RUNTIME_EMBEDDED_WORKERS: "false",
  };
}

function spawnWorker(database: string): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, ["--enable-source-maps", workerEntrypoint], {
    cwd: apiServerDirectory,
    env: workerEnv(database),
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  workerProcesses.push(child);
  let text = "";
  const append = (chunk: Buffer) => {
    text = (text + chunk.toString("utf8")).slice(-20_000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return { child, output: () => text };
}

function waitForExit(child: ChildProcess, timeoutMs = 15_000): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Worker process did not stop within the test deadline."));
    }, timeoutMs);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopWorkerProcess(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    // Windows cannot deliver SIGTERM cooperatively to a Node child process;
    // use the parent-only IPC control channel there while preserving signal
    // coverage on platforms where POSIX shutdown semantics exist.
    if (process.platform === "win32" && typeof child.send === "function") {
      child.send({ type: "worker-shutdown" });
    } else {
      child.kill("SIGTERM");
    }
  }
  return waitForExit(child);
}

async function waitForJobStatus(
  jobId: string,
  status: string,
  child: ChildProcess,
  output: () => string,
) {
  await vi.waitFor(async () => {
    if (child.exitCode !== null) throw new Error(`Worker exited before job settlement: ${output()}`);
    const job = await getJobById(jobId);
    expect(job?.status).toBe(status);
  }, { timeout: 25_000, interval: 100 });
}

async function createSyntheticSystem(label: string) {
  const [user] = await db.insert(usersTable).values({
    email: `worker_isolation_${label}_${Date.now()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  createdUserIds.push(user!.id);

  const [system] = await db.insert(systemInstancesTable).values({
    userId: user!.id,
    name: `Worker integration ${label}`,
  }).returning({ id: systemInstancesTable.id });
  createdSystemInstanceIds.push(system!.id);
  return { userId: user!.id, systemInstanceId: system!.id };
}

describe("isolated persistent worker process", () => {
  it("rejects a shared-looking database before attempting a database connection", async () => {
    expect(() => isolatedDatabaseUrl("postgres://worker@db.example.invalid:5432/sgg_convergence_worker_test"))
      .toThrow(/refuses any database/);

    const rejected = spawnWorker("postgres://worker@db.example.invalid:5432/sgg_convergence_worker_test");
    const result = await waitForExit(rejected.child, 10_000);
    expect(result.code).toBe(1);
    expect(rejected.output()).toMatch(/loopback PostgreSQL database/);
    expect(rejected.output()).not.toMatch(/Persistent runtime worker service started/);
  });

  it("executes synthetic work, gracefully stops, and recovers an expired lease after restart", async () => {
    isolatedDatabaseUrl(databaseUrl);

    const { userId, systemInstanceId } = await createSyntheticSystem("lifecycle");
    const completedJobId = await enqueue(
      "system_startup",
      { userId, systemInstanceId },
      { userId, systemInstanceId, idempotencyKey: `worker-start-${Date.now()}` },
    );
    jobIds.push(completedJobId);

    const first = spawnWorker(databaseUrl);
    await waitForJobStatus(completedJobId, "completed", first.child, first.output);
    const firstExit = await stopWorkerProcess(first.child);
    expect(firstExit).toEqual({ code: 0, signal: null });
    const firstRegistrations = await db.select().from(runtimeWorkersTable)
      .where(eq(runtimeWorkersTable.processId, first.child.pid!));
    expect(firstRegistrations.length).toBeGreaterThan(0);
    expect(firstRegistrations.every((worker) => worker.status === "stopped")).toBe(true);

    const previousWorker = await registerRuntimeWorker({
      workerKind: "runtime",
      metadata: { convergenceWorkerFixture: true },
    });
    syntheticWorkerIds.push(previousWorker.workerId);
    await stopRuntimeWorker(previousWorker.workerId);

    const recoveredJobId = await enqueue(
      "system_startup",
      { userId, systemInstanceId },
      { userId, systemInstanceId, idempotencyKey: `worker-recovery-${Date.now()}` },
    );
    jobIds.push(recoveredJobId);
    await db.update(runtimeJobsTable).set({
      status: "active",
      ownerWorkerId: previousWorker.workerId,
      claimToken: "expired-fixture-claim",
      leaseExpiresAt: new Date(Date.now() - 1_000),
      heartbeatAt: new Date(Date.now() - 60_000),
      startedAt: new Date(Date.now() - 60_000),
      attempt: 1,
      progress: 25,
    }).where(eq(runtimeJobsTable.jobId, recoveredJobId));

    const restarted = spawnWorker(databaseUrl);
    await waitForJobStatus(recoveredJobId, "retrying", restarted.child, restarted.output);
    const recovered = await getJobById(recoveredJobId);
    expect(recovered?.leaseExpiresAt).toBeNull();
    const recoveryEvents = await getJobEvents(recovered!.id, 20);
    expect(recoveryEvents.map((event) => event.eventType)).toContain("lease_reclaimed");

    await db.update(runtimeJobsTable).set({ runAfter: new Date(Date.now() - 1_000) })
      .where(eq(runtimeJobsTable.jobId, recoveredJobId));
    await waitForJobStatus(recoveredJobId, "completed", restarted.child, restarted.output);
    const restartedExit = await stopWorkerProcess(restarted.child);
    expect(restartedExit).toEqual({ code: 0, signal: null });
  });

  afterAll(async () => {
    for (const child of workerProcesses) {
      if (child.exitCode === null && child.signalCode === null) {
        await stopWorkerProcess(child).catch(() => {});
      }
    }

    if (jobIds.length) {
      await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
    }
    if (createdSystemInstanceIds.length) {
      await db.delete(systemInstancesTable).where(inArray(systemInstancesTable.id, createdSystemInstanceIds));
    }
    if (createdUserIds.length) {
      await db.delete(usersTable).where(inArray(usersTable.id, createdUserIds));
    }
    if (syntheticWorkerIds.length) {
      await db.delete(runtimeWorkersTable).where(inArray(runtimeWorkersTable.workerId, syntheticWorkerIds));
    }
    const workerPids = workerProcesses.map((child) => child.pid).filter((pid): pid is number => pid != null);
    if (workerPids.length) {
      await db.delete(runtimeWorkersTable).where(inArray(runtimeWorkersTable.processId, workerPids));
    }
    await pool.query("DELETE FROM runtime_workers WHERE metadata->>'convergenceWorkerFixture' = 'true'");
  });
});
