import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import {
  db,
  deviceControlAgents,
  deviceControlAuditEvents,
  deviceControlJobs,
  deviceControlPairingCodes,
  deviceControlStates,
  deviceIdentities,
  usersTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

let ownerId: number;
let otherId: number;
const secret = () => process.env.SESSION_SECRET!;
const token = async (userId: number) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
};
const as = async (userId: number) => ({ Authorization: await token(userId) });

async function registerDesktop(userId: number, key: string, scopes = ["conversation.read", "desktop.control"]) {
  return request(app).post("/api/devices/register").set(await as(userId)).send({
    name: `Control desktop ${key}`,
    surface: "desktop",
    scopes,
    idempotencyKey: key,
  });
}

async function pairAgent(deviceId: string, key: string, name = "Test control agent") {
  const pairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(ownerId)).send({ deviceId });
  expect(pairing.status).toBe(201);
  expect(pairing.body.pairingCode.code).toMatch(/^dcp_[a-f0-9]{48}$/);
  expect(pairing.body.pairingCode.codeHash).toBeUndefined();
  const paired = await request(app).post("/api/devices/control/agent/pair").send({
    code: pairing.body.pairingCode.code,
    deviceId,
    name,
    metadata: { test: key },
  });
  expect(paired.status).toBe(201);
  expect(paired.body.agent.token).toMatch(/^dca_[a-f0-9]{64}$/);
  expect(paired.body.agent.secretHash).toBeUndefined();
  const replay = await request(app).post("/api/devices/control/agent/pair").send({
    code: pairing.body.pairingCode.code,
    deviceId,
    name,
  });
  expect(replay.status).toBe(401);
  return paired.body.agent;
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p21c_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p21c_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  await db.delete(deviceControlAuditEvents).where(inArray(deviceControlAuditEvents.userId, userIds));
  await db.delete(deviceControlJobs).where(inArray(deviceControlJobs.userId, userIds));
  await db.delete(deviceControlAgents).where(inArray(deviceControlAgents.userId, userIds));
  await db.delete(deviceControlPairingCodes).where(inArray(deviceControlPairingCodes.userId, userIds));
  await db.delete(deviceControlStates).where(inArray(deviceControlStates.userId, userIds));
  await db.delete(deviceIdentities).where(inArray(deviceIdentities.userId, userIds));
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
      break;
    } catch (error) {
      if (attempt === 4 || !String(error).includes("deadlock detected")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
});

describe("Phase 21 scoped desktop control foundation", () => {
  it("pairs a least-capability agent and completes a scoped job with audit and exact retry protection", async () => {
    const device = await registerDesktop(ownerId, "control-device-main");
    expect(device.status).toBe(201);
    const deviceId = device.body.device.deviceId;
    const agent = await pairAgent(deviceId, "main");

    const userTokenPoll = await request(app).post("/api/devices/control/agent/poll").set(await as(ownerId)).send({});
    expect(userTokenPoll.status).toBe(401);
    const anonymousResult = await request(app).post("/api/devices/control/agent/jobs/dc999999-9999-4999-8999-999999999999/result").send({ status: "failed", error: "x" });
    expect(anonymousResult.status).toBe(401);

    const job = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "system_info",
      payload: { sections: ["os", "agent"] },
      idempotencyKey: "system-info-job",
    });
    expect(job.status).toBe(201);
    expect(job.body.job.status).toBe("queued");
    expect(job.body.job.riskLevel).toBe("low");
    const jobId = job.body.job.jobId;

    const duplicate = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "system_info",
      payload: { sections: ["os", "agent"] },
      idempotencyKey: "system-info-job",
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    expect(duplicate.body.job.jobId).toBe(jobId);

    const conflict = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "system_info",
      payload: { sections: ["runtime"] },
      idempotencyKey: "system-info-job",
    });
    expect(conflict.status).toBe(409);

    const isolated = await request(app).get(`/api/devices/control/jobs/${jobId}`).set(await as(otherId));
    expect(isolated.status).toBe(404);

    const auth = { Authorization: `Bearer ${agent.token}` };
    const heartbeat = await request(app).post("/api/devices/control/agent/heartbeat").set(auth).send({});
    expect(heartbeat.status).toBe(200);
    expect(heartbeat.body.halted).toBe(false);

    const poll = await request(app).post("/api/devices/control/agent/poll").set(auth).send({});
    expect(poll.status).toBe(200);
    expect(poll.body.halted).toBe(false);
    expect(poll.body.job.jobId).toBe(jobId);
    expect(poll.body.job.status).toBe("running");
    expect(poll.body.job.agentDbId).toBeUndefined();
    expect(poll.body.job.userId).toBeUndefined();

    const completed = await request(app).post(`/api/devices/control/agent/jobs/${jobId}/result`).set(auth).send({
      status: "succeeded",
      result: { os: { platform: "test" }, agent: { version: "test" } },
    });
    expect(completed.status).toBe(200);
    expect(completed.body.job.status).toBe("succeeded");
    expect(completed.body.job.completedAt).toBeTruthy();

    const repeatedCompletion = await request(app).post(`/api/devices/control/agent/jobs/${jobId}/result`).set(auth).send({
      status: "succeeded",
      result: { os: { platform: "test" }, agent: { version: "test" } },
    });
    expect(repeatedCompletion.status).toBe(200);
    expect(repeatedCompletion.body.duplicate).toBe(true);
    const mismatchedCompletion = await request(app).post(`/api/devices/control/agent/jobs/${jobId}/result`).set(auth).send({
      status: "failed",
      error: "different completion outcome",
    });
    expect(mismatchedCompletion.status).toBe(409);

    const detail = await request(app).get(`/api/devices/control/jobs/${jobId}`).set(await as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.job.status).toBe("succeeded");
    const eventTypes = detail.body.audit.map((event: any) => event.eventType);
    expect(eventTypes).toEqual(expect.arrayContaining(["job.created", "job.claimed", "job.succeeded"]));
  });

  it("supports emergency stop, resume, cancellation and agent revocation without hidden control", async () => {
    const device = await registerDesktop(ownerId, "control-device-stop");
    expect(device.status).toBe(201);
    const deviceId = device.body.device.deviceId;
    const agent = await pairAgent(deviceId, "stop");
    const auth = { Authorization: `Bearer ${agent.token}` };

    const queued = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "open_url",
      payload: { url: "https://example.com/check" },
      idempotencyKey: "queued-before-stop",
    });
    expect(queued.status).toBe(201);

    const stopped = await request(app).post("/api/devices/control/emergency-stop").set(await as(ownerId)).send({ reason: "test emergency stop" });
    expect(stopped.status).toBe(200);
    expect(stopped.body.halted).toBe(true);
    expect(stopped.body.cancelledQueuedJobs).toBeGreaterThanOrEqual(1);

    const detail = await request(app).get(`/api/devices/control/jobs/${queued.body.job.jobId}`).set(await as(ownerId));
    expect(detail.body.job.status).toBe("cancelled");
    expect(detail.body.audit.map((event: any) => event.eventType)).toContain("job.emergency_stop");

    const haltedPoll = await request(app).post("/api/devices/control/agent/poll").set(auth).send({});
    expect(haltedPoll.status).toBe(200);
    expect(haltedPoll.body.halted).toBe(true);
    expect(haltedPoll.body.job).toBeNull();

    const blockedCreate = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "blocked-while-stopped",
    });
    expect(blockedCreate.status).toBe(409);
    const exactStoppedRetry = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "open_url",
      payload: { url: "https://example.com/check" },
      idempotencyKey: "queued-before-stop",
    });
    expect(exactStoppedRetry.status).toBe(200);
    expect(exactStoppedRetry.body.duplicate).toBe(true);
    expect(exactStoppedRetry.body.job.status).toBe("cancelled");

    const resumed = await request(app).post("/api/devices/control/resume").set(await as(ownerId)).send({});
    expect(resumed.status).toBe(200);
    expect(resumed.body.halted).toBe(false);

    const second = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "after-resume",
    });
    expect(second.status).toBe(201);
    const cancel = await request(app).post(`/api/devices/control/jobs/${second.body.job.jobId}/cancel`).set(await as(ownerId)).send({
      reason: "not needed",
      idempotencyKey: "cancel-after-resume",
    });
    expect(cancel.status).toBe(200);
    expect(cancel.body.job.status).toBe("cancelled");
    const cancelRetry = await request(app).post(`/api/devices/control/jobs/${second.body.job.jobId}/cancel`).set(await as(ownerId)).send({
      reason: "not needed",
      idempotencyKey: "cancel-after-resume",
    });
    expect(cancelRetry.status).toBe(200);
    expect(cancelRetry.body.duplicate).toBe(true);
    const cancelMismatch = await request(app).post(`/api/devices/control/jobs/${second.body.job.jobId}/cancel`).set(await as(ownerId)).send({
      reason: "changed reason",
      idempotencyKey: "cancel-after-resume",
    });
    expect(cancelMismatch.status).toBe(409);
    const cancelNewKey = await request(app).post(`/api/devices/control/jobs/${second.body.job.jobId}/cancel`).set(await as(ownerId)).send({
      reason: "not needed",
      idempotencyKey: "cancel-after-resume-new-key",
    });
    expect(cancelNewKey.status).toBe(409);

    const expiring = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "lease-expiry",
    });
    expect(expiring.status).toBe(201);
    const expiredPoll = await request(app).post("/api/devices/control/agent/poll").set(auth).send({});
    expect(expiredPoll.status).toBe(200);
    expect(expiredPoll.body.job.jobId).toBe(expiring.body.job.jobId);
    const runningCancel = await request(app).post(`/api/devices/control/jobs/${expiring.body.job.jobId}/cancel`).set(await as(ownerId)).send({
      reason: "cancel running lease job",
      idempotencyKey: "cancel-running-lease-job",
    });
    expect(runningCancel.status).toBe(200);
    const heartbeat = await request(app).post("/api/devices/control/agent/heartbeat").set(auth).send({});
    expect(heartbeat.status).toBe(200);
    expect(heartbeat.body.cancellations).toContain(expiring.body.job.jobId);
    await db.update(deviceControlJobs).set({ leaseExpiresAt: new Date(0) }).where(eq(deviceControlJobs.jobId, expiring.body.job.jobId));
    const lateCompletion = await request(app).post(`/api/devices/control/agent/jobs/${expiring.body.job.jobId}/result`).set(auth).send({
      status: "succeeded",
      result: { os: { platform: "late" } },
    });
    expect(lateCompletion.status).toBe(409);
    const expiredDetail = await request(app).get(`/api/devices/control/jobs/${expiring.body.job.jobId}`).set(await as(ownerId));
    expect(expiredDetail.status).toBe(200);
    expect(expiredDetail.body.job.status).toBe("failed");
    expect(expiredDetail.body.job.error).toContain("lease expired");
    expect(expiredDetail.body.audit.map((event: any) => event.eventType)).toContain("job.lease_expired");

    const revoked = await request(app).post(`/api/devices/control/agents/${agent.agentId}/revoke`).set(await as(ownerId)).send({ reason: "test revocation" });
    expect(revoked.status).toBe(200);
    expect(revoked.body.agent.status).toBe("revoked");
    expect(revoked.body.agent.secretHash).toBeUndefined();

    const revokedPoll = await request(app).post("/api/devices/control/agent/poll").set(auth).send({});
    expect(revokedPoll.status).toBe(401);

    const status = await request(app).get("/api/devices/control/status").set(await as(ownerId));
    expect(status.status).toBe(200);
    expect(status.body.state.halted).toBe(false);
    expect(status.body.agents.some((row: any) => row.agentId === agent.agentId && row.status === "revoked")).toBe(true);
    expect(status.body.audit.some((row: any) => row.eventType === "agent.revoked")).toBe(true);
  });

  it("enforces device scopes, safe action validation, pairing device binding and tenant isolation", async () => {
    const noScope = await registerDesktop(ownerId, "control-device-no-scope", ["conversation.read"]);
    expect(noScope.status).toBe(201);
    const noScopePairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(ownerId)).send({ deviceId: noScope.body.device.deviceId });
    expect(noScopePairing.status).toBe(403);

    const mobile = await request(app).post("/api/devices/register").set(await as(ownerId)).send({
      name: "Control mobile wrong surface",
      surface: "mobile",
      scopes: ["conversation.read", "desktop.control"],
      idempotencyKey: "control-mobile-wrong-surface",
    });
    expect(mobile.status).toBe(201);
    const wrongSurfacePairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(ownerId)).send({ deviceId: mobile.body.device.deviceId });
    expect(wrongSurfacePairing.status).toBe(400);

    const device = await registerDesktop(ownerId, "control-device-binding");
    expect(device.status).toBe(201);
    const otherDevice = await registerDesktop(ownerId, "control-device-binding-other");
    expect(otherDevice.status).toBe(201);
    const pairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(ownerId)).send({ deviceId: device.body.device.deviceId });
    expect(pairing.status).toBe(201);
    const wrongDevicePair = await request(app).post("/api/devices/control/agent/pair").send({
      code: pairing.body.pairingCode.code,
      deviceId: otherDevice.body.device.deviceId,
      name: "Wrong device agent",
    });
    expect(wrongDevicePair.status).toBe(401);
    const correctPair = await request(app).post("/api/devices/control/agent/pair").send({
      code: pairing.body.pairingCode.code,
      deviceId: device.body.device.deviceId,
      name: "Correct device agent",
    });
    expect(correctPair.status).toBe(201);

    const suspendedPairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(ownerId)).send({ deviceId: device.body.device.deviceId });
    expect(suspendedPairing.status).toBe(201);
    await db.update(usersTable).set({ active: false }).where(eq(usersTable.id, ownerId));
    const suspendedPair = await request(app).post("/api/devices/control/agent/pair").send({
      code: suspendedPairing.body.pairingCode.code,
      deviceId: device.body.device.deviceId,
      name: "Suspended account agent",
    });
    expect(suspendedPair.status).toBe(403);
    const suspendedPoll = await request(app).post("/api/devices/control/agent/poll").set({ Authorization: `Bearer ${correctPair.body.agent.token}` }).send({});
    expect(suspendedPoll.status).toBe(403);
    await db.update(usersTable).set({ active: true }).where(eq(usersTable.id, ownerId));
    const pairAfterReactivate = await request(app).post("/api/devices/control/agent/pair").send({
      code: suspendedPairing.body.pairingCode.code,
      deviceId: device.body.device.deviceId,
      name: "Reactivated account agent",
    });
    expect(pairAfterReactivate.status).toBe(201);

    const tenantPairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(otherId)).send({ deviceId: device.body.device.deviceId });
    expect(tenantPairing.status).toBe(404);
    const tenantJob = await request(app).post("/api/devices/control/jobs").set(await as(otherId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "tenant-job",
    });
    expect(tenantJob.status).toBe(404);

    const shellAction = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "run_shell",
      payload: { command: "echo unsafe" },
      idempotencyKey: "shell-action",
    });
    expect(shellAction.status).toBe(400);

    const credentialUrl = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "open_url",
      payload: { url: "https://user:password@example.com/" },
      idempotencyKey: "credential-url",
    });
    expect(credentialUrl.status).toBe(400);

    const remotePlainHttp = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "open_url",
      payload: { url: "http://example.com/insecure" },
      idempotencyKey: "remote-plain-http-url",
    });
    expect(remotePlainHttp.status).toBe(400);

    const encodedLongUrl = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "open_url",
      payload: { url: `https://example.com/${"☃".repeat(300)}` },
      idempotencyKey: "encoded-long-url",
    });
    expect(encodedLongUrl.status).toBe(400);

    const revokeJob = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "job-before-device-revoke",
    });
    expect(revokeJob.status).toBe(201);
    const revokeDevice = await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(await as(ownerId)).send({
      reason: "device retired",
      idempotencyKey: "revoke-control-device",
    });
    expect(revokeDevice.status).toBe(200);
    const revokedControlStatus = await request(app).get("/api/devices/control/status").set(await as(ownerId));
    expect(revokedControlStatus.status).toBe(200);
    expect(revokedControlStatus.body.agents.find((row: any) => row.agentId === correctPair.body.agent.agentId)?.status).toBe("revoked");
    const revokedJobDetail = await request(app).get(`/api/devices/control/jobs/${revokeJob.body.job.jobId}`).set(await as(ownerId));
    expect(revokedJobDetail.status).toBe(200);
    expect(revokedJobDetail.body.job.status).toBe("cancelled");
    expect(revokedJobDetail.body.job.error).toContain("Device revoked");
    expect(revokedJobDetail.body.audit.map((event: any) => event.eventType)).toContain("job.device_revoked");

    const queueDevice = await registerDesktop(ownerId, "control-device-queue-bound");
    expect(queueDevice.status).toBe(201);
    await db.insert(deviceControlJobs).values(Array.from({ length: 100 }, (_, index) => ({
      jobId: `dcj-queue-fill-${index}`,
      userId: ownerId,
      deviceDbId: queueDevice.body.device.id,
      actionType: "system_info",
      payload: {},
      status: "queued",
      createdBy: "test",
      riskLevel: "low",
      idempotencyKey: `queue-fill-${index}`,
    })));
    const queueLimited = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: queueDevice.body.device.deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "queue-limited",
    });
    expect(queueLimited.status).toBe(429);
    await db.update(deviceControlJobs).set({ status: "cancelled", completedAt: new Date(), updatedAt: new Date() }).where(eq(deviceControlJobs.createdBy, "test"));
  });

  it("expires stale queued jobs before they can execute much later", async () => {
    const device = await registerDesktop(ownerId, "control-device-queued-expiry");
    expect(device.status).toBe(201);
    const staleCreatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await db.insert(deviceControlJobs).values({
      jobId: "dcj-queued-expiry",
      userId: ownerId,
      deviceDbId: device.body.device.id,
      actionType: "system_info",
      payload: {},
      status: "queued",
      createdBy: "test",
      riskLevel: "low",
      idempotencyKey: "queued-expiry",
      createdAt: staleCreatedAt,
      updatedAt: staleCreatedAt,
    });

    const status = await request(app).get("/api/devices/control/status").set(await as(ownerId));
    expect(status.status).toBe(200);
    const detail = await request(app).get("/api/devices/control/jobs/dcj-queued-expiry").set(await as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.job.status).toBe("cancelled");
    expect(detail.body.job.error).toContain("expired before an agent picked it up");
    expect(detail.body.audit.map((event: any) => event.eventType)).toContain("job.queued_expired");

    const otherDevice = await registerDesktop(ownerId, "control-device-queued-expiry-other");
    expect(otherDevice.status).toBe(201);
    await db.insert(deviceControlJobs).values({
      jobId: "dcj-queued-expiry-create-path",
      userId: ownerId,
      deviceDbId: otherDevice.body.device.id,
      actionType: "system_info",
      payload: {},
      status: "queued",
      createdBy: "test",
      riskLevel: "low",
      idempotencyKey: "queued-expiry-create-path",
      createdAt: staleCreatedAt,
      updatedAt: staleCreatedAt,
    });
    const replacement = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "post-expiry-create",
    });
    expect(replacement.status).toBe(201);
    const createPathDetail = await request(app).get("/api/devices/control/jobs/dcj-queued-expiry-create-path").set(await as(ownerId));
    expect(createPathDetail.body.job.status).toBe("cancelled");
  });
});
