import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import { businessesTable, db, usersTable } from "@workspace/db";
import app from "../app";
import { invokeBrain, type BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";
import { countBrains, getBrain } from "../lib/cognitive-foundation/brain-registry";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { canonicalBusinessWorkflowInputSchema, runCanonicalBusinessWorkflow } from "../lib/cognitive-foundation/canonical-business-workflow";
import {
  businessOperationsBrainImplementation,
  ecommerceBrainImplementation,
  financialIntelligenceBrainImplementation,
  growthStrategyBrainImplementation,
  marketingSalesBrainImplementation,
  marketOpportunityBrainImplementation,
  type BusinessOperationsOutput,
  type EcommerceOutput,
  type FinancialIntelligenceOutput,
  type GrowthStrategyOutput,
  type MarketingSalesOutput,
  type MarketOpportunityOutput,
} from "../lib/cognitive-foundation/business-brain-implementations";

let userId = 0;
let businessId = 0;

beforeEach(async () => {
  initializeCognitiveFoundation();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const [user] = await db.insert(usersTable).values({
    email: `phase05-${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  userId = user.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId: userId,
    name: `Phase 05 Test Business ${stamp}`,
    businessType: "digital_products",
    revenueModel: "digital product sales",
    status: "active",
  }).returning({ id: businessesTable.id });
  businessId = business.id;
});

afterEach(async () => {
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
  userId = 0;
  businessId = 0;
});

async function invokeBusinessBrain<TInput, TOutput>(
  implementation: BrainImplementation<TInput, TOutput>,
  input: TInput,
  classification: string,
) {
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      assignedBrainId: implementation.definition.name,
      taskClassification: classification,
      objective: `Phase 05 ${classification}`,
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros: 0,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  });
}

function outputAs<T>(value: unknown): T {
  return value as T;
}

function authHeaders(id: number) {
  return { Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
}

function workflowRequestBody(idempotencyKey: string) {
  return {
    businessId,
    objective: "Create and validate a controlled digital products business workflow.",
    businessModel: "digital_products",
    productTitle: "Canonical Workflow Planner",
    productDescription: "Sandbox digital product for the canonical business workflow.",
    priceCents: 2_400,
    currency: "USD",
    budgetCents: 20_000,
    operatingReserveCents: 4_000,
    spendingCapCents: 8_000,
    approvalThresholdCents: 1_000,
    campaignName: "Canonical Organic Campaign",
    creativeName: "Canonical planner creative",
    creativeContent: "A controlled campaign for a practical digital planner built around measurable weekly execution.",
    idempotencyKey,
  };
}

describe("ASCENSION Phase 05 business-brain implementations", () => {
  it("preserves all twelve business/core brains inside the expanded twenty-five-brain registry", () => {
    expect(countBrains()).toBe(25);
    for (const name of [
      "executive-brain",
      "planning-engine",
      "validation-engine",
      "memory-engine",
      "research-knowledge-engine",
      "self-improving-brain",
      "business-operations-brain",
      "financial-intelligence-brain",
      "ecommerce-brain",
      "marketing-sales-brain",
      "market-opportunity-brain",
      "growth-strategy-brain",
    ]) {
      expect(getBrain(name)?.status).toBe("active");
    }
  });

  it("executes controlled business creation and operations workflow creation", async () => {
    const lifecycle = await invokeBusinessBrain(businessOperationsBrainImplementation(), {
      operation: "create_lifecycle",
      userId,
      businessId,
      objective: "Build and operate a controlled digital products business lifecycle.",
      businessModel: "digital_products",
      idempotencyKey: `phase05-lifecycle-${randomUUID()}`,
    }, "business-lifecycle-creation");
    expect(lifecycle.status).toBe("completed");
    expect(lifecycle.output).toMatchObject({
      lifecycleStatus: "ready",
      simulationOnly: true,
    });
    expect(outputAs<BusinessOperationsOutput>(lifecycle.output).stageCount).toBeGreaterThan(10);

    const workflow = await invokeBusinessBrain(businessOperationsBrainImplementation(), {
      operation: "create_operations_workflow",
      userId,
      businessId,
      objective: "Operate the controlled digital products business workflow.",
      idempotencyKey: `phase05-ops-${randomUUID()}`,
    }, "operations-workflow-creation");
    expect(workflow.status).toBe("completed");
    expect(outputAs<BusinessOperationsOutput>(workflow.output).workflowId).toMatch(/^opwf-/);
    expect(outputAs<BusinessOperationsOutput>(workflow.output).stepCount).toBeGreaterThan(3);
    expect(workflow.validationResults[0]?.status).toBe("passed");
  });

  it("executes financial analysis and controlled growth mission provisioning", async () => {
    const analysis = await invokeBusinessBrain(financialIntelligenceBrainImplementation(), {
      operation: "analyze_profitability",
      userId,
      businessId,
      currency: "USD",
    }, "financial-analysis");
    expect(analysis.status).toBe("completed");
    expect(analysis.output).toMatchObject({
      simulationOnly: true,
      liveMoneyActivated: false,
      netRevenueCents: 0,
      costCents: 0,
    });

    const mission = await invokeBusinessBrain(financialIntelligenceBrainImplementation(), {
      operation: "create_growth_mission",
      userId,
      businessId,
      objective: "Grow the controlled digital products business using measured evidence.",
      currency: "USD",
      budgetCents: 25_000,
      operatingReserveCents: 5_000,
      spendingCapCents: 10_000,
      approvalThresholdCents: 1_000,
      idempotencyKey: `phase05-fgm-${randomUUID()}`,
    }, "financial-growth-mission-provisioning");
    expect(mission.status).toBe("completed");
    expect(outputAs<FinancialIntelligenceOutput>(mission.output).missionId).toMatch(/^fgm_/);
    expect(outputAs<FinancialIntelligenceOutput>(mission.output).liveMoneyActivated).toBe(false);
    expect(outputAs<FinancialIntelligenceOutput>(mission.output).walletId).toBeTruthy();
  });

  it("executes a controlled sandbox digital commerce sale without real money", async () => {
    const result = await invokeBusinessBrain(ecommerceBrainImplementation(), {
      operation: "execute_sandbox_digital_sale",
      userId,
      businessId,
      productTitle: "Phase 05 Digital Planner",
      productDescription: "Controlled sandbox digital product for validation.",
      priceCents: 1_900,
      currency: "USD",
      customerEmail: `buyer-${randomUUID()}@example.com`,
      quantity: 1,
      idempotencyKey: `phase05-checkout-${randomUUID()}`,
      paymentKey: `sandbox:${randomUUID()}`,
    }, "sandbox-commerce-execution");

    expect(result.status).toBe("completed");
    expect(result.output).toMatchObject({
      sandboxExecution: true,
      realMoney: false,
      totalCents: 1_900,
    });
    expect(outputAs<EcommerceOutput>(result.output).checkoutId).toMatch(/^checkout-/);
    expect(outputAs<EcommerceOutput>(result.output).orderId).toMatch(/^order-/);
    expect(result.validationResults[0]?.status).toBe("passed");
  });

  it("replays sandbox commerce execution idempotently without duplicating sellable records", async () => {
    const input = {
      operation: "execute_sandbox_digital_sale" as const,
      userId,
      businessId,
      productTitle: "Idempotent Phase 05 Planner",
      productDescription: "Controlled sandbox digital product for idempotency validation.",
      priceCents: 1_900,
      currency: "USD",
      customerEmail: `repeat-buyer-${randomUUID()}@example.com`,
      quantity: 1,
      idempotencyKey: `phase05-repeat-${randomUUID()}`,
      paymentKey: `sandbox:${randomUUID()}`,
    };
    const first = await invokeBusinessBrain(ecommerceBrainImplementation(), input, "sandbox-commerce-execution");
    const second = await invokeBusinessBrain(ecommerceBrainImplementation(), input, "sandbox-commerce-execution");

    expect(first.status).toBe("completed");
    expect(second.status).toBe("completed");
    const firstOutput = outputAs<EcommerceOutput>(first.output);
    const secondOutput = outputAs<EcommerceOutput>(second.output);
    expect(secondOutput.productId).toBe(firstOutput.productId);
    expect(secondOutput.customerId).toBe(firstOutput.customerId);
    expect(secondOutput.checkoutId).toBe(firstOutput.checkoutId);
    expect(secondOutput.orderId).toBe(firstOutput.orderId);
    expect(secondOutput.duplicateCheckout).toBe(true);
    expect(secondOutput.duplicateOrder).toBe(true);
    expect(secondOutput.checkoutStatus).toBe("completed");
  });

  it("serializes concurrent identical sandbox commerce executions", async () => {
    const input = {
      operation: "execute_sandbox_digital_sale" as const,
      userId,
      businessId,
      productTitle: "Concurrent Phase 05 Planner",
      productDescription: "Controlled sandbox digital product for concurrency validation.",
      priceCents: 2_100,
      currency: "USD",
      customerEmail: `concurrent-buyer-${randomUUID()}@example.com`,
      quantity: 1,
      idempotencyKey: `phase05-concurrent-${randomUUID()}`,
      paymentKey: `sandbox:${randomUUID()}`,
    };
    const [first, second] = await Promise.all([
      invokeBusinessBrain(ecommerceBrainImplementation(), input, "sandbox-commerce-execution"),
      invokeBusinessBrain(ecommerceBrainImplementation(), input, "sandbox-commerce-execution"),
    ]);

    expect(first.status).toBe("completed");
    expect(second.status).toBe("completed");
    const firstOutput = outputAs<EcommerceOutput>(first.output);
    const secondOutput = outputAs<EcommerceOutput>(second.output);
    expect(secondOutput.checkoutId).toBe(firstOutput.checkoutId);
    expect(secondOutput.orderId).toBe(firstOutput.orderId);
    expect([firstOutput.duplicateOrder, secondOutput.duplicateOrder].filter(Boolean)).toHaveLength(1);
  });

  it("prepares a controlled organic marketing campaign without external publishing", async () => {
    const result = await invokeBusinessBrain(marketingSalesBrainImplementation(), {
      operation: "prepare_controlled_campaign",
      userId,
      businessId,
      name: "Phase 05 Organic Launch",
      objective: "Prepare an evidence-based organic launch campaign for the digital planner.",
      creativeName: "Digital planner launch copy",
      creativeContent: "A practical digital planner that helps buyers organize goals, projects and weekly priorities.",
      idempotencyKey: `phase05-campaign-${randomUUID()}`,
    }, "controlled-marketing-workflow-preparation");

    expect(result.status).toBe("completed");
    expect(result.output).toMatchObject({
      campaignStatus: "ready",
      ready: true,
      sandboxOnly: true,
      externalPublishing: false,
      paidMediaExecuted: false,
    });
    expect(outputAs<MarketingSalesOutput>(result.output).creativeCount).toBe(1);
  });

  it("serializes concurrent identical controlled marketing preparations", async () => {
    const input = {
      operation: "prepare_controlled_campaign" as const,
      userId,
      businessId,
      name: "Concurrent Organic Launch",
      objective: "Prepare a concurrent controlled organic campaign without duplicate execution records.",
      creativeName: "Concurrent creative",
      creativeContent: "A controlled concurrent campaign for a practical digital planner and measurable weekly execution.",
      idempotencyKey: `phase05-marketing-concurrent-${randomUUID()}`,
    };
    const [first, second] = await Promise.all([
      invokeBusinessBrain(marketingSalesBrainImplementation(), input, "controlled-marketing-workflow-preparation"),
      invokeBusinessBrain(marketingSalesBrainImplementation(), input, "controlled-marketing-workflow-preparation"),
    ]);

    expect(first.status).toBe("completed");
    expect(second.status).toBe("completed");
    const firstOutput = outputAs<MarketingSalesOutput>(first.output);
    const secondOutput = outputAs<MarketingSalesOutput>(second.output);
    expect(secondOutput.campaignId).toBe(firstOutput.campaignId);
    expect(secondOutput.mediaJobId).toBe(firstOutput.mediaJobId);
    expect(secondOutput.creativeId).toBe(firstOutput.creativeId);
    expect(secondOutput.ready).toBe(true);
  });

  it("executes business analysis and opportunity discovery for an owned business", async () => {
    const result = await invokeBusinessBrain(marketOpportunityBrainImplementation(), {
      operation: "discover_opportunities",
      userId,
      businessId,
    }, "market-opportunity-discovery");

    expect(result.status).toBe("completed");
    expect(outputAs<MarketOpportunityOutput>(result.output).analysisReportId).toMatch(/^bar_/);
    expect(outputAs<MarketOpportunityOutput>(result.output).opportunityReportId).toMatch(/^opr_/);
    expect(outputAs<MarketOpportunityOutput>(result.output).totalOpportunities).toBeGreaterThanOrEqual(0);
    expect(result.validationResults[0]?.status).toBe("passed");
  });

  it("executes the deterministic growth strategy chain for an owned business", async () => {
    const result = await invokeBusinessBrain(growthStrategyBrainImplementation(), {
      operation: "build_growth_strategy",
      userId,
      businessId,
    }, "growth-strategy-chain");

    expect(result.status).toBe("completed");
    expect(outputAs<GrowthStrategyOutput>(result.output).simulationReportId).toBeTruthy();
    expect(outputAs<GrowthStrategyOutput>(result.output).decisionReportId).toBeTruthy();
    expect(outputAs<GrowthStrategyOutput>(result.output).strategyReportId).toBeTruthy();
    expect(outputAs<GrowthStrategyOutput>(result.output).scenarioCount).toBeGreaterThan(0);
    expect(outputAs<GrowthStrategyOutput>(result.output).planningReportId).toBeTruthy();
    expect(outputAs<GrowthStrategyOutput>(result.output).programCount).toBeGreaterThan(0);
    expect(result.validationResults[0]?.status).toBe("passed");
  });

  it("rejects forged input user scope even when the victim business is valid", async () => {
    const [otherUser] = await db.insert(usersTable).values({
      email: `phase05-forged-${Date.now()}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning({ id: usersTable.id });
    try {
      const result = await invokeBrain(marketOpportunityBrainImplementation(), {
        operation: "discover_opportunities",
        userId,
        businessId,
      }, {
        task: {
          taskId: randomUUID(),
          tenantId: otherUser.id,
          userId: otherUser.id,
          businessId,
          assignedBrainId: "market-opportunity-brain",
          taskClassification: "market-opportunity-discovery",
          objective: "Forged victim scope must fail",
          authority: { permissions: ["brain:market-opportunity-brain"], approvalIds: [] },
        },
        trustedUserId: otherUser.id,
        trustedTenantId: otherUser.id,
      });
      expect(result.status).toBe("failed");
      expect(result.error?.message).toContain("input user scope");
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, otherUser.id));
    }
  });

  it("executes the complete controlled business workflow through canonical brain invocations", async () => {
    const workflow = await runCanonicalBusinessWorkflow({
      userId,
      businessId,
      objective: "Create and validate a controlled digital products business workflow.",
      businessModel: "digital_products",
      productTitle: "Canonical Workflow Planner",
      productDescription: "Sandbox digital product for the canonical business workflow.",
      priceCents: 2_400,
      currency: "USD",
      budgetCents: 20_000,
      operatingReserveCents: 4_000,
      spendingCapCents: 8_000,
      approvalThresholdCents: 1_000,
      campaignName: "Canonical Organic Campaign",
      creativeName: "Canonical planner creative",
      creativeContent: "A controlled campaign for a practical digital planner built around measurable weekly execution.",
      idempotencyKey: `phase05-canonical-${randomUUID()}`,
    }, { trustedUserId: userId, trustedTenantId: userId });

    expect(workflow.completed).toBe(true);
    expect(workflow.invocations).toHaveLength(8);
    expect(workflow.failedBrains).toEqual([]);
    expect(workflow.partialBrains).toEqual([]);
    expect(workflow.realMoney).toBe(false);
    expect(workflow.externalPublishing).toBe(false);
    expect(workflow.paidAdvertising).toBe(false);
    expect(workflow.productionDeployment).toBe(false);
    expect(workflow.invocations.map((invocation) => invocation.brainId)).toEqual([
      "business-operations-brain",
      "business-operations-brain",
      "financial-intelligence-brain",
      "financial-intelligence-brain",
      "ecommerce-brain",
      "marketing-sales-brain",
      "market-opportunity-brain",
      "growth-strategy-brain",
    ]);
    expect(workflow.growthStrategy).toBeTruthy();
  });

  it("rejects canonical workflow input that does not match trusted execution scope", async () => {
    await expect(runCanonicalBusinessWorkflow({
      userId,
      businessId,
      objective: "Reject forged canonical workflow scope before any execution.",
      productTitle: "Forged Scope Product",
      priceCents: 2_000,
      budgetCents: 20_000,
      operatingReserveCents: 4_000,
      spendingCapCents: 8_000,
      approvalThresholdCents: 1_000,
      campaignName: "Forged Scope Campaign",
      creativeName: "Forged scope creative",
      creativeContent: "A controlled campaign used only to validate trusted scope enforcement.",
      idempotencyKey: `phase05-forged-workflow-${randomUUID()}`,
    }, { trustedUserId: userId + 1, trustedTenantId: userId + 1 })).rejects.toThrow("input user scope");
  });

  it("rejects non-sandbox payment keys before commerce execution", async () => {
    const result = await invokeBusinessBrain(ecommerceBrainImplementation(), {
      operation: "execute_sandbox_digital_sale",
      userId,
      businessId,
      productTitle: "Rejected Live Payment Planner",
      priceCents: 1_900,
      currency: "USD",
      quantity: 1,
      idempotencyKey: `phase05-live-payment-${randomUUID()}`,
      paymentKey: "live:not-authorized",
    }, "sandbox-commerce-execution");

    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain("sandbox payment keys");
  });

  it("rejects canonical workflow prices outside exact sandbox cent storage bounds", () => {
    expect(() => canonicalBusinessWorkflowInputSchema.parse({
      userId,
      businessId,
      objective: "Validate exact sandbox price bounds before workflow execution.",
      productTitle: "Oversized Sandbox Product",
      priceCents: 3_000_001,
      budgetCents: 20_000,
      operatingReserveCents: 4_000,
      spendingCapCents: 8_000,
      approvalThresholdCents: 1_000,
      campaignName: "Bound Validation Campaign",
      creativeName: "Bound validation creative",
      creativeContent: "A controlled campaign used only to validate schema bounds.",
      idempotencyKey: `phase05-bound-${randomUUID()}`,
    })).toThrow();
  });

  it("requires authentication for the canonical business workflow route", async () => {
    const res = await request(app)
      .post("/api/executive-brain/business-workflow")
      .send(workflowRequestBody(`phase05-unauth-${randomUUID()}`));
    expect(res.status).toBe(401);
  });

  it("executes the canonical workflow route using authenticated scope rather than client userId", async () => {
    const res = await request(app)
      .post("/api/executive-brain/business-workflow")
      .set(authHeaders(userId))
      .send({
        ...workflowRequestBody(`phase05-route-${randomUUID()}`),
        userId: userId + 999_999,
      });

    expect(res.status).toBe(200);
    expect(res.body.completed).toBe(true);
    expect(res.body.invocations).toHaveLength(8);
    expect(res.body.failedBrains).toEqual([]);
    expect(res.body.partialBrains).toEqual([]);
    expect(res.body.realMoney).toBe(false);
    expect(res.body.externalPublishing).toBe(false);
    expect(res.body.paidAdvertising).toBe(false);
    expect(res.body.productionDeployment).toBe(false);
  });

  it("rejects cross-business brain execution", async () => {
    const [otherUser] = await db.insert(usersTable).values({
      email: `phase05-other-${Date.now()}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning({ id: usersTable.id });
    try {
      const result = await invokeBrain(marketOpportunityBrainImplementation(), {
        operation: "discover_opportunities",
        userId: otherUser.id,
        businessId,
      }, {
        task: {
          taskId: randomUUID(),
          tenantId: otherUser.id,
          userId: otherUser.id,
          assignedBrainId: "market-opportunity-brain",
          taskClassification: "market-opportunity-discovery",
          objective: "Cross-business execution must fail",
          authority: { permissions: ["brain:market-opportunity-brain"], approvalIds: [] },
        },
        trustedUserId: otherUser.id,
        trustedTenantId: otherUser.id,
      });
      expect(result.status).toBe("failed");
      expect(result.error?.message).toContain("not owned");
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, otherUser.id));
    }
  });
});
