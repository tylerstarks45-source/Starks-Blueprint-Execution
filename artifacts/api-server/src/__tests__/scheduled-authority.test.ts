import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import jwt from "jsonwebtoken";
import request from "supertest";
import {
  db, usersTable, businessesTable, systemInstancesTable, clientWorkspacesTable,
  userCredentialsTable, ashControlSettingsTable, scheduledTasksTable, scheduledPostsTable, runtimeJobsTable, type AshActionKind,
} from "@workspace/db";
import app from "../app";
import { encrypt } from "../lib/crypto";
import { SlackConnector } from "../lib/connectors/slack-connector";
import { loadCredentials } from "../lib/runtime/worker";
import { __schedulerStateForTests as scheduler } from "../lib/runtime/scheduler";
import { executeScheduledTaskJob } from "../lib/runtime/scheduled-task-execution";
import { claimNextJob, completeJob, failJob } from "../lib/runtime/jobs";
import { registerRuntimeWorker, stopRuntimeWorker, type RuntimeWorkerRegistration } from "../lib/runtime/workers";
import { publish } from "../lib/publishing";

vi.mock("../lib/publishing", async (original) => ({
  ...await original<typeof import("../lib/publishing")>(),
  publish: vi.fn().mockResolvedValue({ ok: true, publishedUrl: "https://example.com/published" }),
}));
vi.mock("../lib/social-oauth", async (original) => ({
  ...await original<typeof import("../lib/social-oauth")>(), refreshExpiringCredentials: vi.fn(),
}));

let userId: number;
let otherId: number;
let businessId: number;
let systemId: number;
let keyId: number;
let task: typeof scheduledTasksTable.$inferSelect;
let schedulerWorker: RuntimeWorkerRegistration;
let received: Record<string, string>;
const execute = vi.spyOn(SlackConnector.prototype, "execute").mockImplementation(async function (this: SlackConnector) {
  received = { ...(this as unknown as { creds: Record<string, string> }).creds };
  return { ok: true, data: { message: "fixture completed" } };
});

async function drainScheduledRuntimeJobs(): Promise<void> {
  const queued = (await db.select().from(runtimeJobsTable).where(and(
    eq(runtimeJobsTable.jobType, "scheduled_task"),
    inArray(runtimeJobsTable.status, ["queued", "retrying"]),
  ))).filter((row) => (row.payload as Record<string, unknown> | null)?.["scheduledTaskId"] === task.id);
  for (const row of queued) {
    const claimed = await claimNextJob({ workerId: schedulerWorker.workerId, workerDbId: schedulerWorker.id, jobIds: [row.jobId], leaseMs: 15_000 });
    if (!claimed) continue;
    try {
      const result = await executeScheduledTaskJob((claimed.payload ?? {}) as Record<string, unknown>);
      await completeJob(claimed.jobId, result, { workerId: schedulerWorker.workerId, claimToken: claimed.claimToken!, workerDbId: schedulerWorker.id });
    } catch (err) {
      await failJob(claimed.jobId, err instanceof Error ? err.message : String(err), claimed.attempt, claimed.maxAttempts, { workerId: schedulerWorker.workerId, claimToken: claimed.claimToken!, workerDbId: schedulerWorker.id });
    }
  }
}

beforeAll(async () => {
  const owners = await db.insert(usersTable).values([
    { email: `scheduled_${Date.now()}@test.internal` }, { email: `scheduled_other_${Date.now()}@test.internal` },
  ]).returning();
  userId = owners[0]!.id;
  otherId = owners[1]!.id;
  const workspaces = await db.insert(clientWorkspacesTable).values([
    { agencyUserId: userId, name: "Client A", portalToken: `scheduled_a_${userId}` },
    { agencyUserId: userId, name: "Client B", portalToken: `scheduled_b_${userId}` },
  ]).returning();
  const [system] = await db.insert(systemInstancesTable).values({ userId, name: "Client A system", clientWorkspaceId: workspaces[0]!.id }).returning();
  systemId = system!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: "Scheduled business", systemInstanceId: systemId }).returning();
  businessId = business!.id;
  await db.insert(ashControlSettingsTable).values({ userId, businessId, level: "operator", approvalRequired: [] });
  await db.insert(userCredentialsTable).values([
    { userId, credentialKey: "SLACK_WEBHOOK_URL", encryptedValue: encrypt("account-fixture"), status: "connected" },
    { userId, clientWorkspaceId: workspaces[0]!.id, credentialKey: "SLACK_WEBHOOK_URL", encryptedValue: encrypt("client-shared-fixture"), status: "connected" },
    { userId, clientWorkspaceId: workspaces[1]!.id, credentialKey: "SLACK_WEBHOOK_URL", encryptedValue: encrypt("other-client-fixture"), status: "connected" },
    { userId: otherId, credentialKey: "SLACK_WEBHOOK_URL", encryptedValue: encrypt("other-owner-fixture"), status: "connected" },
    { userId, clientWorkspaceId: workspaces[0]!.id, credentialKey: "EXPIRED_FIXTURE", encryptedValue: encrypt("expired-fixture"), status: "connected", expiresAt: new Date(0) },
  ]);
  const [key] = await db.insert(userCredentialsTable).values({
    userId, systemInstanceId: systemId, clientWorkspaceId: workspaces[0]!.id,
    credentialKey: "SLACK_WEBHOOK_URL", encryptedValue: encrypt("system-fixture"), status: "connected",
  }).returning();
  keyId = key!.id;
  const [savedTask] = await db.insert(scheduledTasksTable).values({
    userId, systemInstanceId: systemId, name: "Scoped schedule", scheduleType: "daily", scheduleConfig: { hour: 9 },
    actionType: "connector", actionParams: { connectorId: "slack", action: "postMessage", params: { text: "Scheduled fixture" } }, nextRunAt: new Date("2099-01-01"),
  }).returning();
  task = savedTask!;
  schedulerWorker = await registerRuntimeWorker({ workerKind: "runtime", capacity: 1, metadata: { fixture: "scheduled-authority" } });
});

beforeEach(async () => {
  execute.mockClear();
  vi.mocked(publish).mockClear();
  await db.update(businessesTable).set({ status: "active" }).where(eq(businessesTable.id, businessId));
  await db.update(usersTable).set({ active: true }).where(eq(usersTable.id, userId));
  await db.update(ashControlSettingsTable).set({ level: "operator", approvalRequired: [] }).where(eq(ashControlSettingsTable.businessId, businessId));
  await db.update(userCredentialsTable).set({ status: "connected", expiresAt: null }).where(eq(userCredentialsTable.id, keyId));
});

afterAll(async () => {
  execute.mockRestore();
  await stopRuntimeWorker(schedulerWorker.workerId).catch(() => {});
  await db.delete(usersTable).where(inArray(usersTable.id, [userId, otherId]));
});

it("uses only active credentials for the scheduled system and its client workspace", async () => {
  expect(await scheduler.executeTask(task)).toMatchObject({ ok: true });
  expect(received).toEqual({ SLACK_WEBHOOK_URL: "system-fixture" });
  expect(await loadCredentials(systemId)).toEqual(received);
  await expect(scheduler.executeTask({ ...task, userId: otherId })).rejects.toThrow("unavailable or paused");
  expect(execute).toHaveBeenCalledTimes(1);
});

it("keeps disconnected and expired overrides from falling back to a shared credential", async () => {
  for (const patch of [{ status: "disconnected" }, { status: "connected", expiresAt: new Date(0) }]) {
    await db.update(userCredentialsTable).set(patch).where(eq(userCredentialsTable.id, keyId));
    expect(await scheduler.executeTask(task)).toMatchObject({ ok: false, output: expect.stringContaining("missing active credentials") });
    expect(await loadCredentials(systemId)).toEqual({});
    expect(execute).not.toHaveBeenCalled();
  }
});

it("keeps a recurring schedule enabled through repeated holds and resumes on its next run", async () => {
  await db.update(ashControlSettingsTable).set({ level: "copilot" }).where(eq(ashControlSettingsTable.businessId, businessId));
  const taskFilter = eq(scheduledTasksTable.id, task.id);
  let occurrenceOffset = 0;
  const makeDue = () => db.update(scheduledTasksTable).set({ nextRunAt: new Date(Date.now() - 60_000 - occurrenceOffset++) }).where(taskFilter);
  for (let i = 0; i < 6; i++) {
    await makeDue();
    await scheduler.processDueTasks();
    await drainScheduledRuntimeJobs();
  }
  const [held] = await db.select().from(scheduledTasksTable).where(taskFilter);
  expect(held).toMatchObject({ enabled: true, failureCount: 0, lastRunStatus: "held", lastRunError: expect.stringContaining("ASH Control") });
  expect(held?.nextRunAt?.getTime()).toBeGreaterThan(Date.now());
  expect(execute).not.toHaveBeenCalled();

  await db.update(ashControlSettingsTable).set({ level: "operator" }).where(eq(ashControlSettingsTable.businessId, businessId));
  await makeDue();
  await scheduler.processDueTasks();
  await drainScheduledRuntimeJobs();
  const [resumed] = await db.select().from(scheduledTasksTable).where(taskFilter);
  expect(resumed).toMatchObject({ enabled: true, failureCount: 0, lastRunStatus: "success", lastRunError: null });
  expect(execute).toHaveBeenCalledOnce();
});

it("holds connector and publishing schedules when authority is reduced or the business is paused", async () => {
  const publishing = { ...task, actionType: "publish", actionParams: { channel: "twitter", content: "Scheduled fixture" } };
  const controls: Array<{ level: string; approvalRequired: AshActionKind[] }> = [
    { level: "advisor", approvalRequired: [] },
    { level: "operator", approvalRequired: ["connect_service", "publish"] },
    { level: "copilot", approvalRequired: [] },
  ];
  for (const patch of controls) {
    await db.update(ashControlSettingsTable).set(patch).where(eq(ashControlSettingsTable.businessId, businessId));
    for (const scheduled of [task, publishing]) {
      await expect(scheduler.executeTask(scheduled)).rejects.toThrow("Scheduled action held by ASH Control");
    }
  }
  await db.update(businessesTable).set({ status: "paused" }).where(eq(businessesTable.id, businessId));
  await expect(scheduler.executeTask(task)).rejects.toThrow("unavailable or paused");
  expect(await loadCredentials(systemId)).toEqual({});
  expect(execute).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it("stops scheduled external actions when the account is suspended", async () => {
  await db.update(usersTable).set({ active: false }).where(eq(usersTable.id, userId));
  await expect(scheduler.executeTask(task)).rejects.toThrow("unavailable or suspended");
  expect(execute).not.toHaveBeenCalled();
});

it("publishes an authorized schedule with the same isolated credentials", async () => {
  expect(await scheduler.executeTask({ ...task, actionType: "publish", actionParams: { channel: "twitter", content: "Scheduled fixture" } })).toMatchObject({ ok: true });
  expect(publish).toHaveBeenCalledWith("twitter", { SLACK_WEBHOOK_URL: "system-fixture" }, expect.objectContaining({ content: "Scheduled fixture" }));
});

it("publishes owner-scheduled posts in co-pilot while applying policy to ASH posts", async () => {
  await db.update(ashControlSettingsTable).set({ level: "copilot" }).where(eq(ashControlSettingsTable.businessId, businessId));
  const authorization = `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}`;
  const body = { systemInstanceId: systemId, platform: "twitter", content: "Owner scheduled", scheduledAt: new Date().toISOString() };
  const ownerPost = await request(app).post("/api/social/posts").set("Authorization", authorization).send(body);
  expect(ownerPost.status).toBe(201);
  const [ashPost, rescheduledPost, movedPost] = await db.insert(scheduledPostsTable).values([
    { ...body, content: "Scheduled by ASH", userId, scheduledAt: new Date(body.scheduledAt) },
    { ...body, content: "Needs editing", userId, scheduledAt: new Date(body.scheduledAt), status: "failed" },
    { ...body, content: "Existing scheduled post moved by owner", userId, scheduledAt: new Date("2099-01-01") },
  ]).returning();
  const editPost = (data: object) => request(app).patch(`/api/social/posts/${rescheduledPost!.id}`).set("Authorization", authorization).send(data);
  const edited = await editPost({ content: "Rescheduled by owner", scheduledAt: body.scheduledAt });
  expect(edited.status).toBe(200);
  expect(edited.body).toMatchObject({ status: "failed", ownerScheduled: false });
  const rescheduled = await editPost({ status: "scheduled", scheduledAt: body.scheduledAt });
  expect(rescheduled.status).toBe(200);
  const moved = await request(app).patch(`/api/social/posts/${movedPost!.id}`).set("Authorization", authorization)
    .send({ status: "scheduled", scheduledAt: body.scheduledAt });
  expect(moved.body).toMatchObject({ status: "scheduled", ownerScheduled: true });
  await scheduler.ensureSchedulerStateTable();
  await scheduler.setState("social_posts", 0);
  await scheduler.processDuePosts();
  const posts = await db.select().from(scheduledPostsTable).where(inArray(scheduledPostsTable.id, [
    ownerPost.body.id, ashPost!.id, rescheduledPost!.id, movedPost!.id,
  ]));
  const byId = new Map(posts.map(post => [post.id, post]));
  expect(byId.get(ownerPost.body.id)?.status).toBe("published");
  expect(byId.get(rescheduledPost!.id)?.status).toBe("published");
  expect(byId.get(movedPost!.id)?.status).toBe("published");
  expect(byId.get(ashPost!.id)).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("ASH Control") });
  expect(publish).toHaveBeenCalledTimes(3);
  expect(publish).toHaveBeenCalledWith("twitter", { SLACK_WEBHOOK_URL: "system-fixture" }, expect.objectContaining({ content: body.content }));
});
