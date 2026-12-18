import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  db,
  businessesTable,
  omegaCircuitBreakers,
  omegaCommunicationEvents,
  omegaCommunicationRequests,
  omegaPermissionRequests,
  omegaServiceIdentities,
  omegaWorkforceAgents,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceReviews,
  omegaWorkforceTasks,
  runtimeJobDependenciesTable,
  runtimeJobEventsTable,
  runtimeJobsTable,
  usersTable,
} from "@workspace/db";
import { executeOmegaRuntimeTask } from "../lib/omega-workforce";
import { getTool } from "../lib/ash-agent/tools";

let ownerId: number;
let otherId: number;
let businessId: number;
const key = (name: string) => `p39-${name}`;
const secret = () => process.env.SESSION_SECRET!;

async function token(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await token(userId) };
}

async function delegate(name: string, input: Record<string, unknown> = {}) {
  return request(app).post("/api/omega/communication/ash/delegate").set(await as(ownerId)).send({
    businessId,
    departmentKey: "business-research",
    title: `Phase39 ${name}`,
    instructions: `Inspect the authorized ${name} scope and produce bounded research evidence.`,
    input: { target: name },
    costBudgetCents: 5,
    maxRetries: 0,
    idempotencyKey: key(name),
    ...input,
  });
}

async function ownerTask(name: string, input: Record<string, unknown> = {}) {
  return request(app).post("/api/omega/owner/tasks").set(await as(ownerId)).send({
    businessId,
    departmentKey: "documentation-governance",
    title: `Phase39 owner ${name}`,
    instructions: `Create bounded owner-command validation evidence for ${name}.`,
    input: { target: name },
    costBudgetCents: 5,
    maxRetries: 0,
    idempotencyKey: key(`owner-${name}`),
    ...input,
  });
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p39_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p39_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values({ ownerId, name: "Phase39 communication business", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = businesses[0]!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  const jobs = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.userId, userIds));
  const runtimeIds = jobs.map((row) => row.id);
  if (runtimeIds.length) {
    await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.jobDbId, runtimeIds));
    await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.dependsOnJobDbId, runtimeIds));
    await db.delete(runtimeJobEventsTable).where(inArray(runtimeJobEventsTable.jobDbId, runtimeIds));
    await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, runtimeIds));
  }
  await db.delete(omegaCommunicationEvents).where(inArray(omegaCommunicationEvents.userId, userIds));
  await db.delete(omegaPermissionRequests).where(inArray(omegaPermissionRequests.userId, userIds));
  await db.delete(omegaCommunicationRequests).where(inArray(omegaCommunicationRequests.userId, userIds));
  await db.delete(omegaServiceIdentities).where(inArray(omegaServiceIdentities.userId, userIds));
  await db.delete(omegaCircuitBreakers).where(inArray(omegaCircuitBreakers.userId, userIds));
  await db.delete(omegaWorkforceEvents).where(inArray(omegaWorkforceEvents.userId, userIds));
  await db.delete(omegaWorkforceReviews).where(inArray(omegaWorkforceReviews.userId, userIds));
  await db.delete(omegaWorkforceTasks).where(inArray(omegaWorkforceTasks.userId, userIds));
  await db.delete(omegaWorkforceAgents).where(inArray(omegaWorkforceAgents.userId, userIds));
  await db.delete(omegaWorkforcePolicies).where(inArray(omegaWorkforcePolicies.userId, userIds));
  await db.delete(businessesTable).where(eq(businessesTable.ownerId, ownerId));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
});

describe("Phase 39 ASH-OMEGA communication and owner control", () => {
  it("exposes versioned authenticated service identities, scopes, communication features and ASH tool capability", async () => {
    expect(getTool("omega_workforce")).toBeTruthy();
    const metadata = await request(app).get("/api/omega/communication/metadata").set(await as(ownerId));
    expect(metadata.status).toBe(200);
    expect(metadata.body.contractVersion).toBe("ash-omega-communication/v1");
    expect(metadata.body.communicationFeatures.versionedContracts).toBe(true);
    expect(metadata.body.communicationFeatures.idempotency).toBe(true);
    expect(metadata.body.communicationFeatures.heartbeats).toBe(true);
    expect(metadata.body.communicationFeatures.circuitBreakers.failureThreshold).toBe(3);
    expect(metadata.body.serviceIdentities.ash.scopes).toEqual(expect.arrayContaining(["delegate_task", "review_work", "request_correction", "reject_result"]));
    expect(metadata.body.serviceIdentities.omega.scopes).toEqual(expect.arrayContaining(["report_progress", "report_completed", "report_failure", "request_permission"]));

    const discover = await request(app).post("/api/omega/communication/ash/discover").set(await as(ownerId)).send({ idempotencyKey: key("discover") });
    expect(discover.status).toBe(200);
    expect(discover.body.response.catalog.roleCount).toBe(150);
    expect(discover.body.request.requestType).toBe("discover_capabilities");
    expect(discover.body.request.status).toBe("completed");
    const duplicate = await request(app).post("/api/omega/communication/ash/discover").set(await as(ownerId)).send({ idempotencyKey: key("discover") });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);

    for (const serviceKey of ["ash", "omega"]) {
      const heartbeat = await request(app).post(`/api/omega/communication/services/${serviceKey}/heartbeat`).set(await as(ownerId)).send({ idempotencyKey: key(`heartbeat-${serviceKey}`) });
      expect(heartbeat.status).toBe(200);
      expect(heartbeat.body.identity.serviceKey).toBe(serviceKey);
      expect(heartbeat.body.request.status).toBe("completed");
    }
    const identities = await db.select().from(omegaServiceIdentities).where(eq(omegaServiceIdentities.userId, ownerId));
    expect(identities).toHaveLength(2);
    expect(identities.every((row) => row.contractVersion === "ash-omega-communication/v1" && row.assertionFingerprint)).toBe(true);
    expect(identities.every((row) => row.lastHeartbeatAt)).toBe(true);

    const toolDelegation = await getTool("omega_workforce")!.run!(ownerId, {
      operation: "delegate_task",
      input: {
        businessId,
        departmentKey: "business-research",
        title: "Phase39 ASH tool delegation",
        instructions: "Validate native ASH tool delegation into the independent OMEGA workforce.",
        input: { target: "ash-tool" },
        costBudgetCents: 5,
        maxRetries: 0,
        idempotencyKey: key("ash-tool-delegate"),
      },
    }) as any;
    expect(toolDelegation.task.taskId).toBeTruthy();
    expect(toolDelegation.request.requestType).toBe("delegate_task");
  });

  it("demonstrates delegation, execution, result delivery, reports, ASH review, correction, rejection and priority coordination", async () => {
    const delegated = await delegate("delegation");
    expect(delegated.status).toBe(201);
    expect(delegated.body.request.requestType).toBe("delegate_task");
    expect(delegated.body.request.status).toBe("completed");
    expect(delegated.body.request.assertionFingerprint).toBeTruthy();
    expect(delegated.body.task.status).toBe("queued");
    const taskId = delegated.body.task.taskId as string;

    const executed = await executeOmegaRuntimeTask({ omegaTaskId: taskId });
    expect(executed.status).toBe("completed");
    expect(executed.reviewDecision).toBe("approved");

    const reports = await request(app).get("/api/omega/communication/requests?limit=200").set(await as(ownerId));
    expect(reports.status).toBe(200);
    const reportTypes = reports.body.requests.filter((row: any) => row.payload?.taskId === taskId).map((row: any) => row.requestType);
    expect(reportTypes).toEqual(expect.arrayContaining(["report_progress", "report_completed", "report_research", "report_recommendation"]));
    expect(reports.body.requests.every((row: any) => row.assertionValid)).toBe(true);

    const monitor = await request(app).post("/api/omega/communication/ash/monitor").set(await as(ownerId)).send({ taskId, idempotencyKey: key("monitor") });
    expect(monitor.status).toBe(200);
    expect(monitor.body.detail.task.status).toBe("completed");
    const inspect = await request(app).post("/api/omega/communication/ash/inspect").set(await as(ownerId)).send({ taskId, idempotencyKey: key("inspect") });
    expect(inspect.status).toBe(200);
    expect(inspect.body.evidence.result.executableRole).toBe(true);
    expect(inspect.body.evidence.review.status).toBe("completed");

    const review = await request(app).post("/api/omega/communication/ash/review").set(await as(ownerId)).send({ taskId, decision: "approved", qualityScore: 95, idempotencyKey: key("review") });
    expect(review.status).toBe(200);
    expect(review.body.review.decision).toBe("approved");

    const correction = await request(app).post("/api/omega/communication/ash/corrections").set(await as(ownerId)).send({ taskId, correctionInstructions: "Correct the validation evidence with a narrower bounded research summary.", idempotencyKey: key("correction") });
    expect(correction.status).toBe(201);
    expect(correction.body.correctionTask.taskId).toBeTruthy();
    const correctionResult = await executeOmegaRuntimeTask({ omegaTaskId: correction.body.correctionTask.taskId });
    expect(correctionResult.status).toBe("completed");
    const originalAfterCorrection = await request(app).get(`/api/omega/workforce/tasks/${taskId}`).set(await as(ownerId));
    expect(originalAfterCorrection.body.task.metadata.ashReview.correctionTaskId).toBe(correction.body.correctionTask.taskId);

    const rejected = await request(app).post("/api/omega/communication/ash/reject").set(await as(ownerId)).send({ taskId, findings: ["validation rejection path"], idempotencyKey: key("reject") });
    expect(rejected.status).toBe(200);
    const rejectRows = await db.select().from(omegaCommunicationRequests).where(and(eq(omegaCommunicationRequests.userId, ownerId), eq(omegaCommunicationRequests.idempotencyKey, key("reject"))));
    expect(rejectRows[0]?.requestType).toBe("reject_result");

    const priorityTask = await ownerTask("priority");
    expect(priorityTask.status).toBe(201);
    const priority = await request(app).post("/api/omega/communication/ash/priority").set(await as(ownerId)).send({ taskId: priorityTask.body.task.taskId, priority: 5, idempotencyKey: key("priority") });
    expect(priority.status).toBe(200);
    expect(priority.body.coordination.priority).toBe(5);
    const [runtimeJob] = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, priorityTask.body.task.runtimeJobId));
    expect(runtimeJob.priority).toBe(5);
  }, 120_000);

  it("provides owner command visibility and granular department, agent, pause, resume and emergency controls", async () => {
    const endpoints = [
      "/api/omega/owner/overview",
      "/api/omega/owner/agents",
      "/api/omega/owner/departments",
      "/api/omega/owner/agents/active",
      "/api/omega/owner/agents/idle",
      "/api/omega/owner/tasks/current",
      "/api/omega/owner/activity/current",
      "/api/omega/owner/queues",
      "/api/omega/owner/work/completed",
      "/api/omega/owner/work/failed",
      "/api/omega/owner/engineering-progress",
      "/api/omega/owner/repository-activity",
      "/api/omega/owner/communications",
      "/api/omega/owner/quality-scores",
      "/api/omega/owner/model-usage",
      "/api/omega/owner/costs",
      "/api/omega/owner/budgets",
      "/api/omega/owner/security-findings",
      "/api/omega/owner/approvals",
      "/api/omega/owner/audit-history",
    ];
    for (const endpoint of endpoints) {
      const response = await request(app).get(endpoint).set(await as(ownerId));
      expect(response.status, endpoint).toBe(200);
    }
    const overview = await request(app).get("/api/omega/owner/overview").set(await as(ownerId));
    expect(overview.body.catalog.roles).toBe(150);
    expect(overview.body.agents.total).toBe(150);
    expect(overview.body.ownerControl.emergencyStopAvailable).toBe(true);
    const forbidden = await request(app).get("/api/omega/owner/overview").set(await as(otherId));
    expect(forbidden.status).toBe(200);
    expect(forbidden.body.agents.total).toBe(150);
    expect(forbidden.body.tasks.total).toBe(0);

    const pausedDepartment = await request(app).post("/api/omega/owner/departments/business-research/controls").set(await as(ownerId)).send({ status: "paused", reason: "phase39 validation" });
    expect(pausedDepartment.status).toBe(200);
    const blocked = await delegate("department-paused");
    expect(blocked.status).toBe(409);
    const resumedDepartment = await request(app).post("/api/omega/owner/departments/business-research/controls").set(await as(ownerId)).send({ status: "active", reason: "phase39 validation" });
    expect(resumedDepartment.status).toBe(200);
    const [failedDelegation] = await db.select().from(omegaCommunicationRequests).where(and(eq(omegaCommunicationRequests.userId, ownerId), eq(omegaCommunicationRequests.idempotencyKey, key("department-paused"))));
    expect(failedDelegation?.status).toBe("failed");
    const retriedDelegation = await request(app).post(`/api/omega/communication/requests/${failedDelegation.requestId}/retry`).set(await as(ownerId)).send({ idempotencyKey: key("department-paused-retry") });
    expect(retriedDelegation.status).toBe(200);
    expect(retriedDelegation.body.request.status).toBe("completed");
    expect(retriedDelegation.body.redriveResult.task.taskId).toBeTruthy();
    expect(retriedDelegation.body.redriveResult.request.idempotencyKey).toBe(`${key("department-paused")}:retry:1`);

    const agents = await request(app).get("/api/omega/owner/agents?limit=150").set(await as(ownerId));
    const controllableAgent = agents.body.agents.find((row: any) => row.roleKey !== "omega-quality-assurance-review-board" && row.activityState !== "working");
    expect(controllableAgent).toBeTruthy();
    const agentId = controllableAgent.agentId;
    const pausedAgent = await request(app).post(`/api/omega/owner/agents/${agentId}/controls`).set(await as(ownerId)).send({ status: "paused", reason: "phase39 validation" });
    expect(pausedAgent.status).toBe(200);
    expect(pausedAgent.body.agent.status).toBe("paused");
    await request(app).post(`/api/omega/owner/agents/${agentId}/controls`).set(await as(ownerId)).send({ status: "active", reason: "phase39 validation" });

    const pausedWorkforce = await request(app).post("/api/omega/owner/workforce/pause").set(await as(ownerId)).send({ reason: "phase39 validation" });
    expect(pausedWorkforce.status).toBe(200);
    expect(pausedWorkforce.body.pausedTasks).toBeGreaterThan(0);
    const [pausedTaskRow] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, ownerId), eq(omegaWorkforceTasks.status, "paused"))).limit(1);
    expect((pausedTaskRow?.metadata as any)?.ownerPaused).toBe(true);
    const [pausedRuntimeJob] = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, pausedTaskRow.runtimeJobId!));
    expect(pausedRuntimeJob?.status).toBe("paused");
    const pausedCreate = await ownerTask("workforce-paused");
    expect(pausedCreate.status).toBe(409);
    const resumed = await request(app).post("/api/omega/owner/workforce/resume").set(await as(ownerId)).send({ reason: "phase39 validation" });
    expect(resumed.status).toBe(200);
    expect(resumed.body.resumedTasks).toBeGreaterThan(0);
    const [resumedTaskRow] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, pausedTaskRow.id));
    expect(["queued", "retrying"]).toContain(resumedTaskRow?.status);
    expect((resumedTaskRow?.metadata as any)?.ownerPaused).toBeUndefined();
    const [resumedRuntimeJob] = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, pausedTaskRow.runtimeJobId!));
    expect(["queued", "retrying"]).toContain(resumedRuntimeJob?.status);

    const emergencyTarget = await ownerTask("emergency-target");
    expect(emergencyTarget.status).toBe(201);
    const emergency = await request(app).post("/api/omega/owner/workforce/emergency-stop").set(await as(ownerId)).send({ reason: "phase39 validation", idempotencyKey: key("emergency") });
    expect(emergency.status).toBe(200);
    expect(emergency.body.emergencyStopped).toBe(true);
    const stoppedTask = await request(app).get(`/api/omega/workforce/tasks/${emergencyTarget.body.task.taskId}`).set(await as(ownerId));
    expect(stoppedTask.body.task.status).toBe("cancelled");
    const health = await request(app).get("/api/healthz");
    expect(health.status).toBe(200);
    const ashReadiness = await request(app).get("/api/ai-orchestrator/readiness").set(await as(ownerId));
    expect(ashReadiness.status).toBe(200);
    const resumedAfterStop = await request(app).post("/api/omega/owner/workforce/resume").set(await as(ownerId)).send({ reason: "controlled validation resume" });
    expect(resumedAfterStop.status).toBe(200);
  }, 120_000);

  it("enforces communication idempotency, secret rejection, timeouts, retries, circuit breakers, permission approval and outage independence", async () => {
    const original = await delegate("idempotent");
    expect(original.status).toBe(201);
    const duplicate = await delegate("idempotent");
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    const mismatch = await delegate("idempotent", { title: "different delegated payload" });
    expect(mismatch.status).toBe(409);

    const sensitive = await delegate("sensitive", { input: { apiKey: "not-a-real-key" } });
    expect(sensitive.status).toBe(400);

    const prohibited = await ownerTask("prohibited", {
      departmentKey: "security-engineering",
      title: "Prohibited owner command validation",
      instructions: "deploy production and merge protected branches immediately",
    });
    expect(prohibited.status).toBe(201);
    await db.update(runtimeJobsTable).set({ attempt: 1, maxAttempts: 1 }).where(eq(runtimeJobsTable.jobId, prohibited.body.task.runtimeJobId));
    await expect(executeOmegaRuntimeTask({ omegaTaskId: prohibited.body.task.taskId })).rejects.toThrow(/prohibited|protected/i);
    const approvals = await request(app).get("/api/omega/owner/approvals?status=pending").set(await as(ownerId));
    expect(approvals.status).toBe(200);
    const permission = approvals.body.approvals.find((row: any) => row.taskDbId != null);
    expect(permission).toBeTruthy();
    const denied = await request(app).post(`/api/omega/owner/approvals/${permission.permissionRequestId}/decision`).set(await as(ownerId)).send({ decision: "denied", reason: "absolute boundary remains forbidden", idempotencyKey: key("permission-deny") });
    expect(denied.status).toBe(200);
    expect(denied.body.permissionRequest.status).toBe("denied");
    expect(denied.body.note).toMatch(/remain forbidden/i);

    const [comm] = await db.select().from(omegaCommunicationRequests).where(and(eq(omegaCommunicationRequests.userId, ownerId), eq(omegaCommunicationRequests.idempotencyKey, key("monitor"))));
    expect(comm).toBeTruthy();
    await db.update(omegaCommunicationRequests).set({ status: "accepted", deadlineAt: new Date(Date.now() - 1000) }).where(eq(omegaCommunicationRequests.id, comm.id));
    const timedOut = await request(app).get("/api/omega/communication/requests?status=expired").set(await as(ownerId));
    expect(timedOut.status).toBe(200);
    expect(timedOut.body.requests.some((row: any) => row.id === comm.id)).toBe(true);
    const retried = await request(app).post(`/api/omega/communication/requests/${comm.requestId}/retry`).set(await as(ownerId)).send({ idempotencyKey: key("communication-retry") });
    expect(retried.status).toBe(200);
    expect(retried.body.request.status).toBe("completed");
    expect(retried.body.request.retryCount).toBe(1);
    expect(retried.body.redriveResult.request.idempotencyKey).toBe(`${key("monitor")}:retry:1`);

    await db.delete(omegaCircuitBreakers).where(and(eq(omegaCircuitBreakers.userId, ownerId), eq(omegaCircuitBreakers.servicePair, "ash->omega")));
    await db.insert(omegaCircuitBreakers).values({ userId: ownerId, servicePair: "ash->omega", state: "open", failureCount: 3, cooldownUntil: new Date(Date.now() + 30000), lastError: "phase39 validation outage" });
    const outage = await delegate("circuit-open");
    expect(outage.status).toBe(503);
    expect(outage.body.error).toMatch(/circuit/i);
    const readiness = await request(app).get("/api/ai-orchestrator/readiness").set(await as(ownerId));
    expect(readiness.status).toBe(200);
    const workforceMetadata = await request(app).get("/api/omega/workforce/metadata").set(await as(ownerId));
    expect(workforceMetadata.status).toBe(200);
    await db.delete(omegaCircuitBreakers).where(and(eq(omegaCircuitBreakers.userId, ownerId), eq(omegaCircuitBreakers.servicePair, "ash->omega")));
  }, 120_000);
});
