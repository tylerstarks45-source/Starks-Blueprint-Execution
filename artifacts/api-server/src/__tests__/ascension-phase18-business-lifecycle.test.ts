import { beforeEach, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  businessAnalysisReportsTable,
  businessImportsTable,
  businessLifecycleRuns,
  businessProjects,
  businessesTable,
  commerceCheckoutSessions,
  commerceOrders,
  commerceProducts,
  db,
  factoryBuilds,
  landingPagesTable,
  operationsWorkflowSteps,
  operationsWorkflows,
  usersTable,
} from "@workspace/db";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";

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

function controlledLifecycleBody(idempotencyKey: string) {
  return {
    newBusiness: {
      name: `Phase 18 Controlled Digital Products ${idempotencyKey.slice(-8)}`,
      typeKey: "digital_products",
      notes: "Controlled ASCENSION acceptance business.",
    },
    objective: "Create, onboard, build, operate, monitor and optimize a controlled digital products business in sandbox mode.",
    businessModel: "digital_products",
    confirmSandboxOperations: true,
    idempotencyKey,
  };
}

beforeEach(() => {
  initializeCognitiveFoundation();
});

describe("ASCENSION Phase 18 controlled business lifecycle", () => {
  it("creates and onboards a new business, executes generated assets and completes operations end to end", async () => {
    const userId = await createUser("phase18-owner");
    const key = `phase18-main-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const body = controlledLifecycleBody(key);

    const response = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(userId))
      .send(body);

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.status).toBe("completed");
    expect(response.body.validationResults?.[0]?.status).toBe("passed");
    const output = response.body.output;
    expect(output).toMatchObject({
      operation: "execute_controlled_business_lifecycle",
      businessCreated: true,
      simulationOnly: true,
      lifecycleCompletedStages: 23,
      operationsCompleted: true,
      monitoringSetupPresent: true,
      optimizationEvidencePresent: true,
      verificationPassed: true,
    });
    expect(output.controlledBusinessId).toBeGreaterThan(0);
    expect(output.generatedAssetCount).toBeGreaterThanOrEqual(12);
    expect(output.onboardingImportId).toMatch(/^bimp_/);
    expect(output.operationsWorkflowId).toMatch(/^opwf-/);

    const businessId = Number(output.controlledBusinessId);
    const assets = output.generatedAssets;
    const [project] = await db.select().from(businessProjects).where(eq(businessProjects.id, Number(assets.builderProjectId))).limit(1);
    expect(project?.businessId).toBe(businessId);
    const [build] = await db.select().from(factoryBuilds).where(eq(factoryBuilds.id, Number(assets.factoryBuildId))).limit(1);
    expect(build?.userId).toBe(userId);
    const [landingPage] = await db.select().from(landingPagesTable).where(eq(landingPagesTable.id, Number(assets.landingPageId))).limit(1);
    expect(landingPage?.userId).toBe(userId);
    expect(landingPage?.isPublished).toBe(false);
    const [product] = await db.select().from(commerceProducts).where(eq(commerceProducts.productId, String(assets.commerceProductId))).limit(1);
    expect(product?.businessId).toBe(businessId);
    const [checkout] = await db.select().from(commerceCheckoutSessions).where(eq(commerceCheckoutSessions.checkoutId, String(assets.checkoutId))).limit(1);
    expect(checkout).toMatchObject({ userId, businessId, status: "completed", currency: "USD" });
    const [order] = await db.select().from(commerceOrders).where(eq(commerceOrders.orderId, String(assets.commerceOrderId))).limit(1);
    expect(order).toMatchObject({ userId, businessId, status: "paid", paymentStatus: "paid" });
    expect(order?.netCents).toBeGreaterThan(0);
    const [monitoringReport] = await db.select().from(businessAnalysisReportsTable).where(eq(businessAnalysisReportsTable.id, String(assets.monitoringReportId))).limit(1);
    expect(monitoringReport?.businessId).toBe(businessId);

    const [workflow] = await db.select().from(operationsWorkflows).where(eq(operationsWorkflows.workflowId, String(output.operationsWorkflowId))).limit(1);
    expect(workflow).toMatchObject({ userId, businessId, status: "completed" });
    const steps = await db.select().from(operationsWorkflowSteps).where(eq(operationsWorkflowSteps.workflowDbId, workflow!.id));
    expect(steps).toHaveLength(5);
    expect(steps.every((step) => step.status === "completed")).toBe(true);

    const replay = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(userId))
      .send(body);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.status).toBe("completed");
    expect(replay.body.output).toMatchObject({
      controlledBusinessId: output.controlledBusinessId,
      lifecycleId: output.lifecycleId,
      operationsWorkflowId: output.operationsWorkflowId,
      duplicate: true,
      operationsCompleted: true,
      verificationPassed: true,
    });

    const conflictingReplay = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(userId))
      .send({ ...body, objective: `${body.objective} Conflicting objective mutation.` });
    expect(conflictingReplay.status).toBe(409);
    expect(JSON.stringify(conflictingReplay.body.error)).toContain("idempotency key conflicts");

    const lifecycleRows = await db.select().from(businessLifecycleRuns).where(eq(businessLifecycleRuns.businessId, businessId));
    expect(lifecycleRows).toHaveLength(1);
    const workflowRows = await db.select().from(operationsWorkflows).where(eq(operationsWorkflows.businessId, businessId));
    expect(workflowRows).toHaveLength(1);
  }, 300_000);

  it("onboards an existing owned business before executing lifecycle assets and operations", async () => {
    const userId = await createUser("phase18-existing-owner");
    const [existingBusiness] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: `Phase 18 Existing Business ${Date.now()}`,
      businessType: "custom",
      typeKey: "digital_products",
      status: "active",
    }).returning({ id: businessesTable.id });

    const response = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(userId))
      .send({
        businessId: existingBusiness!.id,
        objective: "Onboard the existing controlled business, then build, operate, monitor and optimize it in sandbox mode.",
        businessModel: "digital_products",
        confirmSandboxOperations: true,
        idempotencyKey: `phase18-existing-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.status).toBe("completed");
    expect(response.body.output).toMatchObject({
      controlledBusinessId: existingBusiness!.id,
      businessCreated: false,
      lifecycleCompletedStages: 23,
      operationsCompleted: true,
      verificationPassed: true,
    });
    expect(response.body.output.generatedAssetCount).toBeGreaterThanOrEqual(12);
    expect(response.body.output.onboardingImportId).toMatch(/^bimp_/);

    const [importRow] = await db.select().from(businessImportsTable).where(eq(businessImportsTable.businessId, existingBusiness!.id)).limit(1);
    expect(importRow).toMatchObject({
      userId,
      businessId: existingBusiness!.id,
      mode: "read_only",
      ownershipStatus: "unverified",
    });
    const [workflow] = await db.select().from(operationsWorkflows).where(eq(operationsWorkflows.businessId, existingBusiness!.id)).limit(1);
    expect(workflow?.status).toBe("completed");
  }, 300_000);

  it("rejects cross-owner lifecycle execution before creating lifecycle or operations evidence", async () => {
    const ownerId = await createUser("phase18-owner");
    const otherId = await createUser("phase18-other");
    const [foreignBusiness] = await db.insert(businessesTable).values({
      ownerId: otherId,
      name: `Phase 18 Foreign ${Date.now()}`,
      businessType: "custom",
      typeKey: "digital_products",
      status: "active",
    }).returning({ id: businessesTable.id });

    const response = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(ownerId))
      .send({
        businessId: foreignBusiness!.id,
        objective: "Reject controlled lifecycle execution for a business outside the authenticated owner scope.",
        businessModel: "digital_products",
        confirmSandboxOperations: true,
        idempotencyKey: `phase18-foreign-${Date.now()}`,
      });

    expect(response.status).toBe(409);
    expect(response.body.status).toBe("failed");
    expect(JSON.stringify(response.body.error)).toContain("not owned");
    const lifecycleRows = await db.select().from(businessLifecycleRuns).where(eq(businessLifecycleRuns.businessId, foreignBusiness!.id));
    expect(lifecycleRows).toHaveLength(0);
  }, 120_000);

  it("requires explicit sandbox confirmation and exactly one business scope", async () => {
    const userId = await createUser("phase18-validation");
    const missingConfirmation = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(userId))
      .send({
        ...controlledLifecycleBody(`phase18-validation-${Date.now()}`),
        confirmSandboxOperations: false,
      });
    expect(missingConfirmation.status).toBe(400);

    const missingScope = await request(app)
      .post("/api/executive-brain/controlled-business-lifecycle")
      .set(as(userId))
      .send({
        objective: "Reject a controlled lifecycle request without a new or existing business scope.",
        businessModel: "digital_products",
        confirmSandboxOperations: true,
        idempotencyKey: `phase18-missing-scope-${Date.now()}`,
      });
    expect(missingScope.status).toBe(400);
    expect(missingScope.body.error).toContain("exactly one");
  }, 120_000);
});
