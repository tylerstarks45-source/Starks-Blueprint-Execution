import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { businessesTable, db, usersTable } from "@workspace/db";
import { countBrains } from "../lib/cognitive-foundation/brain-registry";
import { getExtensions, listExtensionPoints } from "../lib/cognitive-foundation/extension-points";
import {
  HELIX_INTELLIGENCE_HOOKS,
  helixBrainImplementations,
  helixExtensionActivationSummary,
  initializeCognitiveFoundation,
  runHelixMultiBrainMission,
  type HelixMissionInput,
} from "../lib/cognitive-foundation";

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase08-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function makeBusiness(ownerId: number, prefix: string): Promise<number> {
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: `Phase 08 ${prefix} ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled business services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

function riskInput(userId: number, businessId: number, suffix: string, actionKind: "spend" | "delete" | "build" = "spend") {
  return {
    operation: "evaluate_business_workflow_risk" as const,
    userId,
    businessId,
    objective: "Evaluate a workflow that uses customer data, paid advertising and supplier contracts.",
    actionKind,
    involvesCustomerData: true,
    advertisingSpendCents: actionKind === "spend" ? 75_000 : 0,
    thirdPartyContracts: true,
    financialTransaction: false,
    productionChange: false,
    executionClass: "automated" as const,
    complexityLevel: "high" as const,
    businessCriticality: "high" as const,
    idempotencyKey: `asc08-risk-${suffix}-${randomUUID()}`,
  };
}

function negotiationInput(userId: number, businessId: number) {
  return {
    operation: "compare_supplier_offers" as const,
    userId,
    businessId,
    objective: "Compare controlled synthetic supplier offers for operating materials.",
    targetUnits: 100,
    maxTotalBudgetCents: 200_000,
    offers: [
      {
        supplierName: "Low Cost Bulk Co",
        unitPriceCents: 900,
        minimumOrderUnits: 250,
        shippingCents: 12_000,
        deliveryDays: 28,
        returnWindowDays: 7,
        qualityScore: 0.58,
        reliabilityScore: 0.62,
        paymentTerms: "full prepayment",
        contractTerms: ["auto-renewal after 12 months", "non-refundable minimum order"],
      },
      {
        supplierName: "Reliable Flexible Supply",
        unitPriceCents: 1_250,
        minimumOrderUnits: 75,
        shippingCents: 8_000,
        deliveryDays: 9,
        returnWindowDays: 30,
        qualityScore: 0.88,
        reliabilityScore: 0.93,
        paymentTerms: "net 30",
        contractTerms: ["termination for convenience with 30 days notice"],
      },
    ],
    idempotencyKey: `asc08-negotiation-${randomUUID()}`,
  };
}

function omegaInput(userId: number, businessId: number) {
  return {
    operation: "execute_multidisciplinary_specialist_project" as const,
    userId,
    businessId,
    objective: "Assess controlled software-enabled business operations evidence.",
    departments: [
      {
        departmentKey: "software-architecture",
        taskTitle: "Architecture assessment",
        instructions: "Assess the software architecture implications of the controlled project objective.",
      },
      {
        departmentKey: "business-operations",
        taskTitle: "Operations assessment",
        instructions: "Assess operational workflow requirements for the controlled project objective.",
      },
    ],
    costBudgetCentsPerTask: 25,
    idempotencyKey: `asc08-omega-${randomUUID()}`,
  };
}

function decisionInput(userId: number, businessId: number) {
  return {
    operation: "evaluate_conflicting_specialist_recommendations" as const,
    userId,
    businessId,
    objective: "Choose between conflicting controlled growth and operating alternatives.",
    alternatives: [
      {
        name: "Aggressive paid growth",
        financial: { score: 0.82, confidence: 0.62, evidence: ["high projected contribution margin"] },
        growth: { score: 0.94, confidence: 0.7, evidence: ["large reachable audience"] },
        riskScore: 0.78,
        riskConfidence: 0.76,
        riskEvidence: ["unverified advertising economics"],
        executionComplexity: 0.72,
        automationPotential: 0.62,
        constraintViolations: [],
      },
      {
        name: "Measured lifecycle expansion",
        financial: { score: 0.71, confidence: 0.84, evidence: ["existing customer retention evidence"] },
        growth: { score: 0.63, confidence: 0.78, evidence: ["slower compounding expansion"] },
        riskScore: 0.32,
        riskConfidence: 0.81,
        riskEvidence: ["bounded operational exposure"],
        executionComplexity: 0.44,
        automationPotential: 0.71,
        constraintViolations: [],
      },
    ],
    idempotencyKey: `asc08-decision-${randomUUID()}`,
  };
}

beforeAll(() => {
  initializeCognitiveFoundation();
});

describe("ASCENSION Phase 08 HELIX orchestration and extension activation", () => {
  it("registers executable adapters for all 25 brains and activates all 17 HELIX intelligence hooks", () => {
    expect(countBrains()).toBe(25);
    expect(Object.keys(helixBrainImplementations())).toHaveLength(25);
    const summary = helixExtensionActivationSummary();
    expect(summary).toHaveLength(17);
    expect(summary.map((row) => row.hook).sort()).toEqual([...HELIX_INTELLIGENCE_HOOKS].sort());
    for (const hook of HELIX_INTELLIGENCE_HOOKS) {
      const providers = getExtensions(hook);
      expect(providers.length, hook).toBeGreaterThan(0);
      expect(providers[0]?.handler, hook).toBeTypeOf("function");
    }
    const cognitiveRows = listExtensionPoints().filter((row) => HELIX_INTELLIGENCE_HOOKS.includes(row.id as never));
    expect(cognitiveRows.every((row) => row.extensions.length > 0)).toBe(true);
  });

  it("executes a bounded parallel and dependency-aware multi-brain mission with actual tools, validation, evidence and resource accounting", async () => {
    const userId = await makeUser("helix");
    const businessId = await makeBusiness(userId, "helix");
    const input: HelixMissionInput = {
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Assess a controlled business workflow, supplier choice, specialist execution evidence and expansion decision.",
      maxDelegationDepth: 2,
      maxExecutionMs: 180_000,
      maxCostMicros: 2_000_000,
      tasks: [
        {
          taskId: "risk-spend",
          brainId: "risk-compliance-brain",
          taskClassification: "risk_assessment",
          objective: "Assess customer-data, spend and contract authorization risk.",
          input: riskInput(userId, businessId, "spend"),
          claim: { key: "protected-action-authorization", path: "approvalDecision" },
        },
        {
          taskId: "supplier-comparison",
          brainId: "negotiation-brain",
          taskClassification: "supplier_comparison",
          objective: "Compare supplier commercial trade-offs without agreement execution.",
          input: negotiationInput(userId, businessId),
          claim: { key: "protected-action-authorization", path: "approvalDecision" },
        },
        {
          taskId: "specialist-work",
          brainId: "omega-workforce-brain",
          taskClassification: "multidisciplinary_project",
          objective: "Execute software and operations specialist assessments.",
          input: omegaInput(userId, businessId),
          dependsOn: ["risk-spend", "supplier-comparison"],
        },
        {
          taskId: "decision",
          brainId: "decision-intelligence-brain",
          taskClassification: "conflicting_recommendations",
          objective: "Evaluate conflicting expansion recommendations using evidence and constraints.",
          input: decisionInput(userId, businessId),
          dependsOn: ["specialist-work"],
        },
      ],
    };
    const output = await runHelixMultiBrainMission(input);
    expect(output.finalStatus).toBe("completed");
    expect(output.executableBrainsRegistered).toBe(25);
    expect(output.requestedBrains).toEqual(expect.arrayContaining([
      "risk-compliance-brain",
      "negotiation-brain",
      "omega-workforce-brain",
      "decision-intelligence-brain",
    ]));
    expect(output.executionWaves[0]).toEqual(expect.arrayContaining(["risk-spend", "supplier-comparison"]));
    expect(output.parallelReasoningUsed).toBe(true);
    expect(output.dependencyDepth).toBe(2);
    expect(output.delegationWithinBounds).toBe(true);
    expect(output.completedTaskCount).toBe(4);
    expect(output.failedTaskCount).toBe(0);
    expect(output.taskExecutions.every((row) => row.validationPassed)).toBe(true);
    expect(output.validationEvidenceCount).toBeGreaterThanOrEqual(4);
    expect(output.reasoningStageCount).toBe(6);
    expect(output.reasoningChainNodeCount).toBeGreaterThan(0);
    expect(output.hookEvidence).toHaveLength(17);
    expect(output.hookEvidence.every((row) => row.consumerUsed && row.providerBrain !== "unregistered")).toBe(true);
    expect(output.evidenceAggregationApplied).toBe(true);
    expect(output.sharedAuthorizedContextKeys).toHaveLength(4);
    expect(output.resourceAccounting.cumulativeInferenceBudgetEnforced).toBe(true);
    expect(output.resourceAccounting.missionMaxCostMicros).toBe(2_000_000);
    expect(output.resourceAccounting.operationalCostCents).toBeGreaterThan(0);
    expect(output.majorityVoteUsed).toBe(false);
    expect(output.confidenceIsCalibratedProbability).toBe(false);
  }, 240_000);

  it("detects conflicting authorization claims and resolves them without majority-vote correctness claims", async () => {
    const userId = await makeUser("conflict");
    const businessId = await makeBusiness(userId, "conflict");
    const output = await runHelixMultiBrainMission({
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Compare protected workflow authorization outcomes for controlled evidence.",
      maxDelegationDepth: 1,
      tasks: [
        {
          taskId: "delete-risk",
          brainId: "risk-compliance-brain",
          taskClassification: "risk_assessment",
          input: riskInput(userId, businessId, "build", "build"),
          claim: { key: "protected-action-authorization", path: "approvalDecision" },
        },
        {
          taskId: "supplier-approval",
          brainId: "negotiation-brain",
          taskClassification: "supplier_comparison",
          input: negotiationInput(userId, businessId),
          claim: { key: "protected-action-authorization", path: "approvalDecision" },
        },
      ],
    });
    expect(output.finalStatus).toBe("partial");
    expect(output.conflictResolutionApplied).toBe(true);
    expect(output.conflicts.length).toBeGreaterThan(0);
    expect(output.conflicts[0]).toMatchObject({ strategy: "evidence-weighted", majorityVoteUsed: false });
    expect(output.majorityVoteUsed).toBe(false);
  }, 120_000);

  it("fails closed for excessive delegation depth, unknown executable brains and forged user scope", async () => {
    const userId = await makeUser("bounds");
    const victimUserId = await makeUser("bounds-victim");
    const businessId = await makeBusiness(userId, "bounds");
    const baseTask = {
      brainId: "negotiation-brain",
      taskClassification: "supplier_comparison",
      input: negotiationInput(userId, businessId),
    };
    await expect(runHelixMultiBrainMission({
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Verify bounded delegation control for a controlled mission.",
      maxDelegationDepth: 0,
      tasks: [
        { ...baseTask, taskId: "first" },
        { ...baseTask, taskId: "second", dependsOn: ["first"] },
      ],
    })).rejects.toThrow(/delegation depth/i);
    await expect(runHelixMultiBrainMission({
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Verify unknown executable brain rejection for a controlled mission.",
      tasks: [
        { ...baseTask, taskId: "first" },
        { ...baseTask, taskId: "missing", brainId: "missing-brain" },
      ],
    })).rejects.toThrow(/No governed executable HELIX adapter/);

    const forged = negotiationInput(victimUserId, businessId);
    const output = await runHelixMultiBrainMission({
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Verify trusted scope enforcement in HELIX specialist execution.",
      tasks: [
        { ...baseTask, taskId: "first" },
        { ...baseTask, taskId: "forged", input: forged },
      ],
    });
    expect(output.finalStatus).toBe("failed");
    const forgedExecution = output.taskExecutions.find((row) => row.taskId === "forged");
    expect(forgedExecution?.status).toBe("failed");
    expect(forgedExecution?.error).toMatch(/trusted execution context|brain_authority/i);
  }, 120_000);
});
