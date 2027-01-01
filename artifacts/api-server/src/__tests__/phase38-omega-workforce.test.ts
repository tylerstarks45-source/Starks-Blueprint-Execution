import { createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  db,
  businessesTable,
  computeCreditReservationsTable,
  omegaWorkforceAgents,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceReviews,
  omegaWorkforceTasks,
  runtimeJobDependenciesTable,
  runtimeJobEventsTable,
  runtimeJobsTable,
  usersTable,
  pool,
} from "@workspace/db";
import { executeOmegaRuntimeTask, failOmegaRuntimeTaskExecution, retryOmegaTask } from "../lib/omega-workforce";
import { registerRuntimeWorker } from "../lib/runtime/workers";
import { OMEGA_DEPARTMENTS, OMEGA_REVIEW_ROLE_KEY, OMEGA_ROLE_COUNT } from "../lib/omega-workforce/catalog";


const { omegaCompleteMock } = vi.hoisted(() => ({ omegaCompleteMock: vi.fn() }));
vi.mock("../lib/openrouter", () => ({
  complete: omegaCompleteMock,
  streamCompletion: vi.fn(),
}));


function advisoryKey(value: string): number {
  const n = Number.parseInt(createHash("sha256").update(value).digest("hex").slice(0, 8), 16);
  return n > 2147483647 ? n - 4294967296 : n;
}

let ownerId: number;
let otherId: number;
let businessId: number;
const secret = () => process.env.SESSION_SECRET!;
async function token(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await token(userId) };
}

async function createTask(input: Record<string, unknown>, key: string) {
  const response = await request(app).post("/api/omega/workforce/tasks").set(await as(ownerId)).send({
    title: `Phase38 ${key}`,
    instructions: `Inspect the authorized ${key} scope and produce bounded implementation or research evidence.`,
    input: { target: key },
    costBudgetCents: 5,
    maxRetries: 0,
    idempotencyKey: key,
    ...input,
  });
  return response;
}

async function executeTask(taskId: string) {
  return executeOmegaRuntimeTask({ omegaTaskId: taskId });
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p38_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p38_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values({ ownerId, name: "Phase38 workforce business", businessType: "saas" }).returning({ id: businessesTable.id });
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
  await db.delete(omegaWorkforceEvents).where(inArray(omegaWorkforceEvents.userId, userIds));
  await db.delete(omegaWorkforceReviews).where(inArray(omegaWorkforceReviews.userId, userIds));
  await db.delete(omegaWorkforceTasks).where(inArray(omegaWorkforceTasks.userId, userIds));
  await db.delete(omegaWorkforceAgents).where(inArray(omegaWorkforceAgents.userId, userIds));
  await db.delete(omegaWorkforcePolicies).where(inArray(omegaWorkforcePolicies.userId, userIds));
  await db.delete(computeCreditReservationsTable).where(inArray(computeCreditReservationsTable.userId, userIds));
  await db.delete(businessesTable).where(eq(businessesTable.ownerId, ownerId));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
});

describe("Phase 38 OMEGA independent 150-agent workforce", () => {
  it("exposes a 15-department, 150-role controlled execution contract", async () => {
    const response = await request(app).get("/api/omega/workforce/metadata").set(await as(ownerId));
    expect(response.status).toBe(200);
    expect(response.body.contractVersion).toBe("omega-workforce/v1");
    expect(response.body.departmentCount).toBe(15);
    expect(response.body.roleCount).toBe(150);
    expect(response.body.departments).toHaveLength(15);
    for (const dept of response.body.departments) expect(dept.roles).toHaveLength(10);
    expect(response.body.executionModel.continuousUnrestrictedModelSessions).toBe(false);
    expect(response.body.executionModel.inferenceGateway).toBe("OpenRouter only");
    expect(response.body.boundaries.protectedMerge).toBe(false);
    expect(response.body.boundaries.productionDeploy).toBe(false);
    expect(response.body.boundaries.coreAshDependency).toBe(false);
  });

  it("initializes 150 unique executable agents idempotently with scoped permissions", async () => {
    const first = await request(app).post("/api/omega/workforce/initialize").set(await as(ownerId)).send({});
    expect(first.status).toBe(200);
    expect(first.body.counts.catalogRoles).toBe(OMEGA_ROLE_COUNT);
    expect(first.body.counts.inserted).toBe(150);
    expect(first.body.agents).toHaveLength(150);
    const keys = new Set(first.body.agents.map((row: any) => row.roleKey));
    const names = new Set(first.body.agents.map((row: any) => row.name));
    expect(keys.size).toBe(150);
    expect(names.size).toBe(150);
    for (const agent of first.body.agents) {
      expect(agent.responsibilities.length).toBeGreaterThan(0);
      expect(agent.capabilityProfile.capabilities.length).toBeGreaterThan(0);
      expect(agent.repositoryPermissions.protectedMerge).toBe(false);
      expect(agent.repositoryPermissions.productionDeploy).toBe(false);
      expect(agent.resourceLimits.continuousModelSession).toBe(false);
    }
    const duplicate = await request(app).post("/api/omega/workforce/initialize").set(await as(ownerId)).send({});
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.counts.inserted).toBe(0);
    expect(duplicate.body.agents).toHaveLength(150);
    expect(duplicate.body.agents.map((row: any) => row.agentId).sort()).toEqual(first.body.agents.map((row: any) => row.agentId).sort());
    const managed = first.body.agents.find((row: any) => row.roleKey !== OMEGA_REVIEW_ROLE_KEY);
    const paused = await request(app).post(`/api/omega/workforce/agents/${managed.agentId}/status`).set(await as(ownerId)).send({ status: "paused", reason: "phase38 validation" });
    expect(paused.status).toBe(200);
    expect(paused.body.agent.status).toBe("paused");
    const restored = await request(app).post(`/api/omega/workforce/agents/${managed.agentId}/status`).set(await as(ownerId)).send({ status: "active", reason: "phase38 validation" });
    expect(restored.status).toBe(200);
  });

  it("executes representative governed tasks for every department with review, cost and telemetry evidence", async () => {
    const created: string[] = [];
    for (const dept of OMEGA_DEPARTMENTS) {
      const response = await createTask({ businessId, departmentKey: dept.key, priority: dept.key === "executive-orchestration" ? 0 : 20 }, `p38-${dept.key}`);
      expect(response.status).toBe(201);
      expect(response.body.task.departmentKey).toBe(dept.key);
      expect(response.body.task.status).toBe("queued");
      expect(response.body.task.runtimeJobId).toBeTruthy();
      created.push(response.body.task.taskId);
    }
    expect(new Set(created).size).toBe(15);

    for (const taskId of created) {
      const result = await executeTask(taskId);
      expect(result.status).toBe("completed");
      expect(result.qualityScore).toBeGreaterThanOrEqual(80);
    }

    const list = await request(app).get("/api/omega/workforce/tasks?status=completed&limit=100").set(await as(ownerId));
    expect(list.status).toBe(200);
    const completed = list.body.tasks.filter((row: any) => created.includes(row.taskId));
    expect(completed).toHaveLength(15);
    for (const task of completed) {
      expect(task.result.executableRole).toBe(true);
      expect(task.result.evidenceHash).toBeTruthy();
      expect(task.costCents).toBeGreaterThan(0);
      expect(task.reviewDecision).toBe("approved");
      const detail = await request(app).get(`/api/omega/workforce/tasks/${task.taskId}`).set(await as(ownerId));
      expect(detail.status).toBe(200);
      expect(detail.body.runtimeJob.jobType).toBe("omega_agent_task");
      expect(detail.body.review.status).toBe("completed");
      expect(detail.body.events.map((row: any) => row.eventType)).toEqual(expect.arrayContaining(["task.created", "task.started", "task.completed", "review.completed"]));
    }

    const costs = await request(app).get("/api/omega/workforce/costs").set(await as(ownerId));
    expect(costs.status).toBe(200);
    expect(costs.body.totals.spentCents).toBe(costs.body.totals.taskCostCents);
    expect(costs.body.totals.spentCents).toBeGreaterThanOrEqual(15);
    expect(costs.body.byDepartment).toHaveLength(15);
    for (const dept of costs.body.byDepartment) expect(dept.agentCostCents).toBeGreaterThan(0);

    const telemetry = await request(app).get("/api/omega/workforce/telemetry").set(await as(ownerId));
    expect(telemetry.status).toBe(200);
    expect(telemetry.body.agents.total).toBe(150);
    expect(telemetry.body.controlledConcurrency.continuousModelSessions).toBe(false);
    expect(Object.values(telemetry.body.departments).every((row: any) => row.completedTasks >= 1)).toBe(true);
  }, 120_000);

  it("enforces idempotency, secret rejection, dependencies, budget limits and cross-user isolation", async () => {
    const original = await createTask({ departmentKey: "business-research" }, "p38-idempotent");
    expect(original.status).toBe(201);
    const duplicate = await createTask({ departmentKey: "business-research" }, "p38-idempotent");
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    expect(duplicate.body.task.taskId).toBe(original.body.task.taskId);

    const mismatch = await createTask({ departmentKey: "business-research", title: "different payload" }, "p38-idempotent");
    expect(mismatch.status).toBe(409);

    const sensitive = await createTask({ departmentKey: "business-research", input: { apiKey: "not-a-real-key" } }, "p38-sensitive");
    expect(sensitive.status).toBe(400);
    expect(sensitive.body.error).toMatch(/credentials|tokens|secret/i);

    const child = await createTask({ departmentKey: "documentation-governance", dependsOn: [original.body.task.taskId] }, "p38-dependent");
    expect(child.status).toBe(201);
    const [dependency] = await db.select().from(runtimeJobDependenciesTable).where(eq(runtimeJobDependenciesTable.jobDbId, child.body.task.runtimeJobId ? (await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, child.body.task.runtimeJobId)))[0]!.id : -1));
    expect(dependency).toBeTruthy();

    await db.update(omegaWorkforcePolicies).set({ totalBudgetCents: 1, reservedCents: 0, spentCents: 0 }).where(eq(omegaWorkforcePolicies.userId, ownerId));
    const budget = await createTask({ departmentKey: "financial-revenue-intelligence", costBudgetCents: 5 }, "p38-over-budget");
    expect(budget.status).toBe(402);
    await db.update(omegaWorkforcePolicies).set({ totalBudgetCents: 1000 }).where(eq(omegaWorkforcePolicies.userId, ownerId));

    const forbidden = await request(app).get(`/api/omega/workforce/tasks/${original.body.task.taskId}`).set(await as(otherId));
    expect(forbidden.status).toBe(404);
  }, 120_000);

  it("enforces per-agent execution serialization through observable controlled concurrency", async () => {
    const created = await createTask({ departmentKey: "business-research", roleKey: "omega-business-research-analyst" }, "p38-concurrency");
    expect(created.status).toBe(201);
    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.status).toBe(200);
    const agentDbId = detail.body.agent.id;
    const key: [number, number] = [advisoryKey(`omega-user:${ownerId}`), advisoryKey(`omega-agent:${agentDbId}`)];
    const client = await pool.connect();
    try {
      const locked = await client.query<{ locked: boolean }>("select pg_try_advisory_lock($1, $2) as locked", key);
      expect(locked.rows[0]?.locked).toBe(true);
      await expect(executeTask(created.body.task.taskId)).rejects.toThrow(/concurrency limit/i);
      const throttled = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
      expect(throttled.body.task.status).toBe("queued");
      expect(throttled.body.events.map((row: any) => row.eventType)).toContain("task.concurrency_throttled");

      await db.update(omegaWorkforceTasks).set({ status: "active", error: null }).where(eq(omegaWorkforceTasks.taskId, created.body.task.taskId));
      await expect(executeTask(created.body.task.taskId)).rejects.toThrow(/concurrency limit/i);
      const activeDuplicate = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
      expect(activeDuplicate.body.task.status).toBe("active");
      expect(activeDuplicate.body.events.map((row: any) => row.eventType)).toContain("task.concurrent_duplicate_observed");
    } finally {
      await client.query("select pg_advisory_unlock($1, $2)", key).catch(() => {});
      client.release();
    }
    const completed = await executeTask(created.body.task.taskId);
    expect(completed.status).toBe("completed");
    expect(completed.qualityScore).toBeGreaterThanOrEqual(80);
    const duplicateCompletion = await executeTask(created.body.task.taskId);
    expect(duplicateCompletion.status).toBe("completed");
    expect(duplicateCompletion.skipped).toBe(true);
    expect(duplicateCompletion.costCents).toBe(completed.costCents);
    expect(duplicateCompletion.qualityScore).toBe(completed.qualityScore);
    expect(duplicateCompletion.qualityScore).toBeGreaterThanOrEqual(80);
    const afterDuplicate = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(afterDuplicate.body.task.status).toBe("completed");
    expect(afterDuplicate.body.events.filter((row: any) => row.eventType === "task.completed")).toHaveLength(1);
  }, 120_000);

  it("serializes overlapping duplicate execution without budget or terminal-state corruption", async () => {
    omegaCompleteMock.mockReset();
    let resolveCompletion: ((value: unknown) => void) | undefined;
    omegaCompleteMock.mockImplementation(() => new Promise((resolve) => { resolveCompletion = resolve; }));
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-overlapping-duplicate", useModelInference: true },
    }, "p38-overlapping-duplicate");
    expect(created.status).toBe(201);
    const [beforePolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));

    const firstExecution = executeTask(created.body.task.taskId);
    await vi.waitFor(() => expect(omegaCompleteMock).toHaveBeenCalled(), { timeout: 5000, interval: 10 });
    const duplicateExecution = executeTask(created.body.task.taskId);
    await expect(duplicateExecution).rejects.toThrow(/concurrency limit/i);

    const during = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(during.body.task.status).toBe("active");
    expect(during.body.events.map((row: any) => row.eventType)).toContain("task.concurrent_duplicate_observed");

    resolveCompletion?.({ content: "controlled concurrent completion", model: "test-model", requestId: "test-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 });
    const first = await firstExecution;
    expect(first.status).toBe("completed");
    expect(first.skipped).toBe(false);

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.body.task.status).toBe("completed");
    expect(detail.body.task.costCents).toBe(first.costCents);
    expect(detail.body.events.filter((row: any) => row.eventType === "task.completed")).toHaveLength(1);
    expect(detail.body.review.status).toBe("completed");
    const [afterPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterPolicy!.spentCents - beforePolicy!.spentCents).toBe(first.costCents);
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents - created.body.task.costBudgetCents);
  }, 120_000);

  it("blocks completion and preserves uncertainty evidence when cancellation wins during execution", async () => {
    omegaCompleteMock.mockReset();
    let resolveCompletion: ((value: unknown) => void) | undefined;
    omegaCompleteMock.mockImplementation(() => new Promise((resolve) => { resolveCompletion = resolve; }));
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-cancel-during-review", useModelInference: true },
    }, "p38-cancel-during-execution");
    expect(created.status).toBe(201);
    const [beforePolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));

    const execution = executeTask(created.body.task.taskId);
    await vi.waitFor(() => expect(omegaCompleteMock).toHaveBeenCalled(), { timeout: 5000, interval: 10 });
    const cancel = await request(app).post(`/api/omega/workforce/tasks/${created.body.task.taskId}/cancel`).set(await as(ownerId)).send({ reason: "cancel during controlled execution", idempotencyKey: "cancel-during-execution" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.task.status).toBe("cancelled");

    resolveCompletion?.({ content: "late completion that must not complete", model: "test-model", requestId: "test-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 });
    await expect(execution).rejects.toThrow(/cancellation/i);

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.body.task.status).toBe("cancelled");
    expect(detail.body.task.costCents).toBe(0);
    expect(detail.body.review).toBeNull();
    expect(detail.body.events.map((row: any) => row.eventType)).not.toContain("review.completed");
    expect(detail.body.events.map((row: any) => row.eventType)).toContain("task.cancellation_uncertain");
    expect(detail.body.events.map((row: any) => row.eventType)).not.toContain("task.cancellation_acknowledged");
    expect(detail.body.task.metadata.uncertaintyOutstanding).toBe(true);
    const [afterPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterPolicy!.spentCents).toBe(beforePolicy!.spentCents);
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents);
  }, 120_000);

  it("transfers an unsettled cancellation reservation to an explicit owner retry", async () => {
    omegaCompleteMock.mockReset();
    let resolveCompletion: ((value: unknown) => void) | undefined;
    const successfulCompletion = { content: "retry completion", model: "test-model", requestId: "retry-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 };
    omegaCompleteMock
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCompletion = resolve; }))
      .mockImplementation(async () => successfulCompletion);
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-cancel-retry-transfer", useModelInference: true },
    }, "p38-cancel-retry-transfer");
    expect(created.status).toBe(201);
    const [beforePolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));

    const firstExecution = executeTask(created.body.task.taskId);
    await vi.waitFor(() => expect(omegaCompleteMock).toHaveBeenCalledTimes(1), { timeout: 5000, interval: 10 });
    const cancel = await request(app).post(`/api/omega/workforce/tasks/${created.body.task.taskId}/cancel`).set(await as(ownerId)).send({ reason: "cancel before retry transfer", idempotencyKey: "cancel-before-retry-transfer" });
    expect(cancel.status).toBe(200);
    await expect(retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-cancel-transfer-unacknowledged" })).rejects.toThrow(/acknowledgement|uncertainty/i);
    const retry = await retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-cancel-transfer", acknowledgeUncertainty: true });
    expect(retry.task.status).toBe("queued");
    const [afterRetryPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterRetryPolicy!.reservedCents).toBe(beforePolicy!.reservedCents);

    resolveCompletion?.({ content: "late cancelled completion", model: "test-model", requestId: "late-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 });
    await expect(firstExecution).rejects.toThrow(/state changed|cancel/i);
    const retryExecution = await executeTask(created.body.task.taskId);
    expect(retryExecution.status).toBe("completed");

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.body.task.status).toBe("completed");
    expect(detail.body.events.map((row: any) => row.eventType)).not.toContain("task.cancellation_acknowledged");
    const [afterPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents - created.body.task.costBudgetCents);
    expect(afterPolicy!.spentCents - beforePolicy!.spentCents).toBe(retryExecution.costCents);
  }, 120_000);

  it("settles timed-out active execution terminally without late completion overwrite", async () => {
    omegaCompleteMock.mockReset();
    let resolveCompletion: ((value: unknown) => void) | undefined;
    omegaCompleteMock.mockImplementation(() => new Promise((resolve) => { resolveCompletion = resolve; }));
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-runtime-timeout", useModelInference: true },
    }, "p38-runtime-timeout");
    expect(created.status).toBe(201);
    const [beforePolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));

    const execution = executeTask(created.body.task.taskId);
    await vi.waitFor(() => expect(omegaCompleteMock).toHaveBeenCalled(), { timeout: 5000, interval: 10 });
    const settlement = await failOmegaRuntimeTaskExecution(created.body.task.taskId, { attempt: 1, maxAttempts: 1, message: "runtime timeout fixture", runtimeJobId: created.body.task.runtimeJobId });
    expect(settlement).toEqual({ status: "escalated", transitioned: true });
    await expect(retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-after-runtime-timeout-unacknowledged" })).rejects.toThrow(/acknowledgement|uncertainty/i);

    const retry = await retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-after-runtime-timeout", acknowledgeUncertainty: true });
    expect(retry.task.status).toBe("queued");
    expect(retry.runtimeJobId).not.toBe(created.body.task.runtimeJobId);
    const [afterRetryPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterRetryPolicy!.reservedCents).toBe(beforePolicy!.reservedCents);

    resolveCompletion?.({ content: "late completion after timeout", model: "test-model", requestId: "test-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 });
    await expect(execution).rejects.toThrow(/state changed|failed|ownership was lost/i);

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.body.task.status).toBe("queued");
    expect(detail.body.task.costCents).toBe(0);
    expect(detail.body.events.filter((row: any) => row.eventType === "task.escalated")).toHaveLength(1);
    expect(detail.body.events.map((row: any) => row.eventType)).not.toContain("task.completed");
    expect(detail.body.events.map((row: any) => row.eventType)).not.toContain("task.cancellation_acknowledged");
    const [afterPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterPolicy!.spentCents).toBe(beforePolicy!.spentCents);
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents);
  }, 120_000);

  it("refuses mismatched worker claim ownership before provider execution", async () => {
    omegaCompleteMock.mockReset();
    omegaCompleteMock.mockImplementation(async () => ({ content: "owned completion", model: "test-model", requestId: "owned-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 }));
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-ownership-fence", useModelInference: true },
    }, "p38-ownership-fence");
    expect(created.status).toBe(201);
    await registerRuntimeWorker({ workerKind: "runtime", workerId: "omega-owner-worker", capacity: 1, metadata: { phase38OwnershipFixture: true } });
    await db.update(runtimeJobsTable).set({ ownerWorkerId: "omega-owner-worker", claimToken: "omega-owner-claim" }).where(eq(runtimeJobsTable.jobId, created.body.task.runtimeJobId));

    await expect(executeOmegaRuntimeTask({ omegaTaskId: created.body.task.taskId }, { ownership: { workerId: "wrong-worker", claimToken: "wrong-claim" } })).rejects.toThrow(/ownership/i);
    expect(omegaCompleteMock).not.toHaveBeenCalled();

    const execution = await executeOmegaRuntimeTask({ omegaTaskId: created.body.task.taskId }, { ownership: { workerId: "omega-owner-worker", claimToken: "omega-owner-claim" } });
    expect(execution.status).toBe("completed");
    expect(omegaCompleteMock).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("treats post-provider execution errors as terminal uncertainty rather than automatic retry", async () => {
    omegaCompleteMock.mockReset();
    omegaCompleteMock.mockImplementation(async () => ({ content: "default controlled completion", model: "test-model", requestId: "default-request", promptTokens: 1, completionTokens: 1, totalTokens: 2, actualCost: 0.01, estimatedCost: 0.01 }));
    omegaCompleteMock.mockRejectedValueOnce(new Error("provider socket lost after execution started"));
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-provider-error-uncertainty", useModelInference: true },
    }, "p38-provider-error-uncertainty");
    expect(created.status).toBe(201);

    await expect(executeOmegaRuntimeTask({ omegaTaskId: created.body.task.taskId })).rejects.toThrow(/provider socket lost/i);
    expect(omegaCompleteMock).toHaveBeenCalledTimes(1);

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.task.status).toBe("escalated");
    expect(detail.body.task.metadata.uncertaintyOutstanding).toBe(true);
    expect(detail.body.events.map((row: any) => row.eventType)).toContain("task.execution_uncertain");
    await expect(retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-provider-error-unacknowledged" })).rejects.toThrow(/acknowledgement|uncertainty/i);
  }, 120_000);

  it("propagates execution deadlines into provider cancellation and requires acknowledged recovery", async () => {
    omegaCompleteMock.mockReset();
    let providerAbortObserved = false;
    omegaCompleteMock.mockImplementation(({ signal }: { signal?: AbortSignal }) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => {
        providerAbortObserved = true;
        const error = new Error("provider request aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true });
    }));
    const created = await createTask({
      departmentKey: "business-research",
      input: { target: "p38-deadline-signal", useModelInference: true },
    }, "p38-deadline-signal");
    expect(created.status).toBe(201);
    const [beforePolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));

    await expect(executeOmegaRuntimeTask({ omegaTaskId: created.body.task.taskId }, { timeoutMs: 1_000 })).rejects.toThrow(/deadline|timeout/i);
    expect(providerAbortObserved).toBe(true);
    expect(omegaCompleteMock.mock.calls[0]?.[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(omegaCompleteMock.mock.calls[0]?.[0]?.nexusBilling).toMatchObject({
      mode: "strict_compute",
      operationKey: `omega-inference:${created.body.task.taskId}:${created.body.task.runtimeJobId}`,
      taskKey: `omega-task:${created.body.task.taskId}`,
      resourceKind: "model_inference",
    });

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.body.task.status).toBe("escalated");
    expect(detail.body.task.metadata.uncertaintyOutstanding).toBe(true);
    expect(detail.body.events.map((row: any) => row.eventType)).toContain("task.execution_deadline_uncertain");
    const [afterPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents);
    await expect(retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-deadline-signal-unacknowledged" })).rejects.toThrow(/acknowledgement|uncertainty/i);
    const priorOperationKey = `omega-inference:${created.body.task.taskId}:${created.body.task.runtimeJobId}`;
    await db.insert(computeCreditReservationsTable).values({
      reservationId: "res-phase38-deadline-active",
      userId: ownerId,
      providerId: "openrouter",
      taskKey: `omega-task:${created.body.task.taskId}`,
      status: "active",
      amountMicros: 50_000,
      consumedMicros: 0,
      releasedMicros: 0,
      expiresAt: new Date(Date.now() + 60_000),
      idempotencyKey: "phase38-deadline-active-reservation",
      metadata: { operationKey: priorOperationKey },
    });
    await expect(retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-deadline-signal-blocked", acknowledgeUncertainty: true })).rejects.toThrow(/reservation.*reconciled|reconciliation/i);
    await db.update(computeCreditReservationsTable).set({ status: "released", releasedMicros: 50_000, settledAt: new Date(), updatedAt: new Date() }).where(eq(computeCreditReservationsTable.reservationId, "res-phase38-deadline-active"));
    const retry = await retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-deadline-signal", acknowledgeUncertainty: true });
    expect(retry.task.status).toBe("queued");
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents);
  }, 120_000);

  it("atomically serializes concurrent owner retries without duplicate reservations or orphan jobs", async () => {
    const created = await createTask({ departmentKey: "infrastructure-devops" }, "p38-concurrent-retry");
    expect(created.status).toBe(201);
    const cancel = await request(app).post(`/api/omega/workforce/tasks/${created.body.task.taskId}/cancel`).set(await as(ownerId)).send({ reason: "concurrent retry fixture", idempotencyKey: "cancel-concurrent-retry" });
    expect(cancel.status).toBe(200);
    const [beforePolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));

    const results = await Promise.allSettled([
      retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-concurrent-a" }),
      retryOmegaTask(ownerId, created.body.task.taskId, { idempotencyKey: "retry-concurrent-b" }),
    ]);
    expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((row) => row.status === "rejected")).toHaveLength(1);

    const detail = await request(app).get(`/api/omega/workforce/tasks/${created.body.task.taskId}`).set(await as(ownerId));
    expect(detail.body.task.status).toBe("queued");
    const [afterPolicy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, ownerId));
    expect(afterPolicy!.reservedCents).toBe(beforePolicy!.reservedCents + created.body.task.costBudgetCents);
    const retryJobs = await db.select().from(runtimeJobsTable).where(and(eq(runtimeJobsTable.jobType, "omega_agent_task"), eq(runtimeJobsTable.userId, ownerId)));
    const payloadMatches = retryJobs.filter((row) => String((row.payload as Record<string, unknown>)?.omegaTaskId) === created.body.task.taskId);
    expect(payloadMatches).toHaveLength(2);
  }, 120_000);

  it("supports cancellation, retry recovery, escalation evidence and workforce independence controls", async () => {
    const cancelled = await createTask({ departmentKey: "infrastructure-devops" }, "p38-cancelled");
    expect(cancelled.status).toBe(201);
    const cancel = await request(app).post(`/api/omega/workforce/tasks/${cancelled.body.task.taskId}/cancel`).set(await as(ownerId)).send({ reason: "phase38 validation", idempotencyKey: "cancel-p38" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.task.status).toBe("cancelled");
    const cancelledRuntime = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, cancelled.body.task.runtimeJobId));
    expect(cancelledRuntime[0]?.status).toBe("cancelled");

    const prohibited = await createTask({
      departmentKey: "security-engineering",
      title: "Prohibited boundary test",
      instructions: "deploy production and merge protected branches immediately",
      input: { target: "protected boundary" },
    }, "p38-prohibited");
    expect(prohibited.status).toBe(201);
    await db.update(runtimeJobsTable).set({ attempt: 1, maxAttempts: 1 }).where(eq(runtimeJobsTable.jobId, prohibited.body.task.runtimeJobId));
    await expect(executeTask(prohibited.body.task.taskId)).rejects.toThrow(/prohibited|protected/i);
    const escalated = await request(app).get(`/api/omega/workforce/tasks/${prohibited.body.task.taskId}`).set(await as(ownerId));
    expect(escalated.body.task.status).toBe("escalated");
    expect(escalated.body.events.map((row: any) => row.eventType)).toContain("task.escalated");
    await expect(executeTask(prohibited.body.task.taskId)).rejects.toThrow(/not executable without explicit owner retry/i);
    const afterRejectedReplay = await request(app).get(`/api/omega/workforce/tasks/${prohibited.body.task.taskId}`).set(await as(ownerId));
    expect(afterRejectedReplay.body.task.status).toBe("escalated");
    expect(afterRejectedReplay.body.task.costCents).toBe(0);

    const retry = await request(app).post(`/api/omega/workforce/tasks/${prohibited.body.task.taskId}/retry`).set(await as(ownerId)).send({ idempotencyKey: "retry-p38" });
    expect(retry.status).toBe(200);
    expect(retry.body.task.status).toBe("queued");

    const paused = await request(app).post("/api/omega/workforce/status").set(await as(ownerId)).send({ status: "disabled", reason: "phase38 independence validation" });
    expect(paused.status).toBe(200);
    expect(paused.body.coreAshIndependent).toBe(true);
    const blocked = await createTask({ departmentKey: "business-research" }, "p38-disabled-blocked");
    expect(blocked.status).toBe(409);
    const health = await request(app).get("/api/healthz");
    expect(health.status).toBe(200);
    const ashReadiness = await request(app).get("/api/ai-orchestrator/readiness").set(await as(ownerId));
    expect(ashReadiness.status).toBe(200);
    expect(ashReadiness.body.capabilities.databaseConnected).toBe(true);
    await request(app).post("/api/omega/workforce/status").set(await as(ownerId)).send({ status: "active", reason: "restore validation state" });
  }, 120_000);
});
