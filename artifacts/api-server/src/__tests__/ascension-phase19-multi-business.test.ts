import { writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { inArray } from "drizzle-orm";
import app from "../app";
import {
  ashKnowledgeEntriesTable,
  businessLifecycleRuns,
  businessProjects,
  businessesTable,
  commerceOrders,
  commerceProducts,
  computerBrowserSessions,
  continuousResearchMissions,
  db,
  deviceControlSessions,
  economyLedgerEntries,
  economyWallets,
  operationsWorkflows,
  runtimeJobsTable,
  usersTable,
} from "@workspace/db";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { findReusableKnowledge } from "../lib/research-engine";

const as = (userId: number) => ({
  Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}`,
});

async function createUser(prefix: string) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const [user] = await db.insert(usersTable).values({
    email: `${prefix}-${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
    tokenVersion: 1,
  }).returning({ id: usersTable.id });
  return user!.id;
}

function multiBusinessBody(idempotencyKey: string, workloadCount = 20) {
  return {
    objective: "Operate a portfolio of controlled sandbox digital-products businesses concurrently with isolated runtime execution.",
    workloads: Array.from({ length: workloadCount }, (_, index) => ({
      newBusiness: {
        name: `Phase 19 Concurrent Business ${index + 1} ${idempotencyKey.slice(-8)}`,
        typeKey: "digital_products",
        notes: "Controlled ASCENSION Phase 19 concurrent workload.",
      },
    })),
    businessModel: "digital_products",
    confirmSandboxOperations: true,
    maxConcurrency: 4,
    idempotencyKey,
  };
}

beforeEach(() => {
  initializeCognitiveFoundation();
});

describe("ASCENSION Phase 19 multi-business operations", () => {
  it("executes 20 controlled business workloads concurrently with scoped runtime and artifact isolation", async () => {
    const userId = await createUser("phase19-owner");
    const key = `phase19-main-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const body = multiBusinessBody(key, 20);

    const response = await request(app)
      .post("/api/executive-brain/multi-business-operations")
      .set(as(userId))
      .send(body);

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.status).toBe("completed");
    expect(response.body.validationResults?.[0]?.status).toBe("passed");
    const output = response.body.output;
    expect(output).toMatchObject({
      operation: "execute_multi_business_operations",
      simulationOnly: true,
      workloadCount: 20,
      requestedMaxConcurrency: 4,
      completedWorkloads: 20,
      failedWorkloads: 0,
      businessesCreated: 20,
      measuredConcurrentExecution: true,
      isolationVerificationPassed: true,
      noCrossBusinessLeakage: true,
    });
    expect(output.maxObservedConcurrency).toBeGreaterThanOrEqual(2);
    expect(output.maxObservedConcurrency).toBeLessThanOrEqual(4);
    expect(output.throughputPerMinute).toBeGreaterThan(0);
    if (process.env.PHASE19_METRICS_OUTPUT) {
      writeFileSync(process.env.PHASE19_METRICS_OUTPUT, `${JSON.stringify({
        workloadCount: output.workloadCount,
        requestedMaxConcurrency: output.requestedMaxConcurrency,
        peakConcurrency: output.maxObservedConcurrency,
        throughputPerMinute: output.throughputPerMinute,
        executionWindowMs: output.executionWindowMs,
        completedWorkloads: output.completedWorkloads,
        failedWorkloads: output.failedWorkloads,
        businessesCreated: output.businessesCreated,
        isolationVerificationPassed: output.isolationVerificationPassed,
        noCrossBusinessLeakage: output.noCrossBusinessLeakage,
      }, null, 2)}\n`, "utf8");
    }
    expect(output.scheduler).toMatchObject({
      type: "existing_durable_runtime_jobs",
      jobType: "business_lifecycle_controlled",
      typeConcurrencyCap: 4,
      tenantConcurrencyCap: 4,
      maxAttemptsPerJob: 2,
      noSecondSchedulerCreated: true,
    });
    expect(output.businessIds).toHaveLength(20);
    expect(new Set(output.businessIds).size).toBe(20);
    expect(output.workloads).toHaveLength(20);
    expect(output.workloads.every((row: Record<string, unknown>) =>
      row.jobStatus === "completed" &&
      row.lifecycleCompletedStages === 23 &&
      row.operationsCompleted === true &&
      row.verificationPassed === true &&
      Number(row.generatedAssetCount) >= 12 &&
      row.resultBusinessId === row.businessId &&
      row.expectedBusinessId === row.businessId
    )).toBe(true);

    const businessIds = output.businessIds.map(Number);
    const businessIdSet = new Set(businessIds);
    const jobIds = output.workloads.map((row: Record<string, unknown>) => String(row.jobId));
    expect(new Set(jobIds).size).toBe(20);
    const jobRows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
    expect(jobRows).toHaveLength(20);
    expect(jobRows.every((row) =>
      row.jobType === "business_lifecycle_controlled" &&
      row.userId === userId &&
      row.status === "completed" &&
      row.maxAttempts === 2 &&
      row.businessId != null &&
      businessIdSet.has(row.businessId)
    )).toBe(true);

    const lifecycleRows = await db.select().from(businessLifecycleRuns).where(inArray(businessLifecycleRuns.businessId, businessIds));
    expect(lifecycleRows).toHaveLength(20);
    expect(lifecycleRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId))).toBe(true);
    expect(new Set(lifecycleRows.map((row) => row.businessId)).size).toBe(20);

    const workflowRows = await db.select().from(operationsWorkflows).where(inArray(operationsWorkflows.businessId, businessIds));
    expect(workflowRows).toHaveLength(20);
    expect(workflowRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId) && row.status === "completed")).toBe(true);
    expect(new Set(workflowRows.map((row) => row.businessId)).size).toBe(20);

    const missionRows = await db.select().from(continuousResearchMissions).where(inArray(continuousResearchMissions.businessId, businessIds));
    expect(missionRows).toHaveLength(20);
    expect(missionRows.every((row) => row.userId === userId && row.businessId != null && businessIdSet.has(row.businessId))).toBe(true);
    expect(new Set(missionRows.map((row) => row.businessId)).size).toBe(20);

    const projectRows = await db.select().from(businessProjects).where(inArray(businessProjects.businessId, businessIds));
    expect(projectRows).toHaveLength(20);
    expect(projectRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId))).toBe(true);
    expect(new Set(projectRows.map((row) => row.businessId)).size).toBe(20);

    const productRows = await db.select().from(commerceProducts).where(inArray(commerceProducts.businessId, businessIds));
    expect(productRows).toHaveLength(20);
    expect(productRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId))).toBe(true);
    const orderRows = await db.select().from(commerceOrders).where(inArray(commerceOrders.businessId, businessIds));
    expect(orderRows).toHaveLength(20);
    expect(orderRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId) && row.status === "paid")).toBe(true);
    const walletRows = await db.select().from(economyWallets).where(inArray(economyWallets.businessId, businessIds));
    expect(walletRows).toHaveLength(20);
    expect(walletRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId))).toBe(true);
    const ledgerRows = await db.select().from(economyLedgerEntries).where(inArray(economyLedgerEntries.businessId, businessIds));
    expect(ledgerRows).toHaveLength(20);
    expect(ledgerRows.every((row) => row.userId === userId && businessIdSet.has(row.businessId) && row.category === "receipt" && row.amountCents > 0)).toBe(true);

    const browserRows = await db.select().from(computerBrowserSessions).where(inArray(computerBrowserSessions.businessId, businessIds));
    expect(browserRows).toHaveLength(0);
    const deviceRows = await db.select().from(deviceControlSessions).where(inArray(deviceControlSessions.userId, [userId]));
    expect(deviceRows).toHaveLength(0);

    const replay = await request(app)
      .post("/api/executive-brain/multi-business-operations")
      .set(as(userId))
      .send(body);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.status).toBe("completed");
    expect(replay.body.output).toMatchObject({
      multiBusinessBatchId: output.multiBusinessBatchId,
      duplicate: true,
      workloadCount: 20,
      completedWorkloads: 20,
      failedWorkloads: 0,
      isolationVerificationPassed: true,
    });
    expect(replay.body.output.workloads.map((row: Record<string, unknown>) => String(row.jobId))).toEqual(jobIds);
    const replayedJobRows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, jobIds));
    expect(replayedJobRows).toHaveLength(20);
    const lifecycleRowsAfterReplay = await db.select().from(businessLifecycleRuns).where(inArray(businessLifecycleRuns.businessId, businessIds));
    expect(lifecycleRowsAfterReplay).toHaveLength(20);

    const conflictingReplay = await request(app)
      .post("/api/executive-brain/multi-business-operations")
      .set(as(userId))
      .send({ ...body, objective: `${body.objective} Conflicting mutation.` });
    expect(conflictingReplay.status).toBe(409);
    expect(JSON.stringify(conflictingReplay.body.error)).toContain("idempotency key conflicts");
  }, 600_000);

  it("rejects duplicate business scopes and foreign-owned business scopes before runtime execution", async () => {
    const userId = await createUser("phase19-owner-scope");
    const foreignId = await createUser("phase19-foreign-scope");
    const [owned] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: `Phase 19 Owned Scope ${Date.now()}`,
      businessType: "custom",
      typeKey: "digital_products",
      status: "active",
    }).returning({ id: businessesTable.id });
    const [foreign] = await db.insert(businessesTable).values({
      ownerId: foreignId,
      name: `Phase 19 Foreign Scope ${Date.now()}`,
      businessType: "custom",
      typeKey: "digital_products",
      status: "active",
    }).returning({ id: businessesTable.id });

    const duplicateResponse = await request(app)
      .post("/api/executive-brain/multi-business-operations")
      .set(as(userId))
      .send({
        objective: "Reject duplicate business scopes in concurrent controlled execution.",
        workloads: [{ businessId: owned!.id }, { businessId: owned!.id }],
        businessModel: "digital_products",
        confirmSandboxOperations: true,
        maxConcurrency: 2,
        idempotencyKey: `phase19-dup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
    expect(duplicateResponse.status).toBe(409);
    expect(JSON.stringify(duplicateResponse.body.error)).toContain("distinct businesses");

    const foreignResponse = await request(app)
      .post("/api/executive-brain/multi-business-operations")
      .set(as(userId))
      .send({
        objective: "Reject foreign-owned business scopes in concurrent controlled execution.",
        workloads: [
          { businessId: foreign!.id },
          { newBusiness: { name: `Phase 19 Should Not Create ${Date.now()}`, typeKey: "digital_products" } },
        ],
        businessModel: "digital_products",
        confirmSandboxOperations: true,
        maxConcurrency: 2,
        idempotencyKey: `phase19-xown-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
    expect(foreignResponse.status).toBe(409);
    expect(JSON.stringify(foreignResponse.body.error)).toContain("not owned");

    const userJobs = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.userId, [userId]));
    expect(userJobs.filter((row) => row.jobType === "business_lifecycle_controlled")).toHaveLength(0);
  }, 120_000);

  it("keeps business-scoped reusable research memory inside the active business scope", async () => {
    const userId = await createUser("phase19-memory-owner");
    const [businessA] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: `Phase 19 Memory Business A ${Date.now()}`,
      businessType: "custom",
      typeKey: "digital_products",
      status: "active",
    }).returning({ id: businessesTable.id });
    const [businessB] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: `Phase 19 Memory Business B ${Date.now()}`,
      businessType: "custom",
      typeKey: "digital_products",
      status: "active",
    }).returning({ id: businessesTable.id });
    const objective = "digital planner market research";
    await db.insert(ashKnowledgeEntriesTable).values([
      {
        userId,
        ownerUserId: userId,
        scope: "business",
        businessId: businessA!.id,
        category: "market_research",
        title: objective,
        content: "Digital planner market research for business A buyers.",
        tags: ["digital planner", "market research"],
        keyFindings: ["Business A planner audience"],
        confidenceScore: 90,
        lastAccessedAt: new Date(),
      },
      {
        userId,
        ownerUserId: userId,
        scope: "business",
        businessId: businessB!.id,
        category: "market_research",
        title: objective,
        content: "Digital planner market research for business B buyers.",
        tags: ["digital planner", "market research"],
        keyFindings: ["Business B planner audience"],
        confidenceScore: 90,
        lastAccessedAt: new Date(),
      },
    ]);

    const scopedToA = await findReusableKnowledge({ userId, researchType: "market", objective, businessId: businessA!.id });
    expect(scopedToA.reusable?.businessId).toBe(businessA!.id);
    expect(scopedToA.reusable?.content).toContain("business A");
    const scopedToB = await findReusableKnowledge({ userId, researchType: "market", objective, businessId: businessB!.id });
    expect(scopedToB.reusable?.businessId).toBe(businessB!.id);
    expect(scopedToB.reusable?.content).toContain("business B");
  }, 30_000);
});
