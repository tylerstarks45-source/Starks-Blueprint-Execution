import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/openrouter")>();
  return { ...actual, completeStructured: vi.fn() };
});

import { businessesTable, db, usersTable } from "@workspace/db";
import { completeStructured as _completeStructured } from "../lib/openrouter";
import { invokeBrain, type BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";
import { countBrains, getBrain } from "../lib/cognitive-foundation/brain-registry";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import {
  communicationBrainImplementation,
  creativeMediaBrainImplementation,
  decisionIntelligenceBrainImplementation,
  negotiationBrainImplementation,
  omegaWorkforceBrainImplementation,
  riskComplianceBrainImplementation,
  type CommunicationOutput,
  type CreativeMediaOutput,
  type DecisionIntelligenceOutput,
  type NegotiationOutput,
  type OmegaWorkforceBrainOutput,
  type RiskComplianceOutput,
} from "../lib/cognitive-foundation/creative-strategic-brain-implementations";

const mockCompleteStructured = vi.mocked(_completeStructured);

function outputAs<T>(value: unknown): T {
  return value as T;
}

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase07-${prefix}-${randomUUID()}@test.internal`,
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
    name: `Phase 07 ${prefix} ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled business services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

async function invokeCreativeStrategicBrain<TInput, TOutput>(
  implementation: BrainImplementation<TInput, TOutput>,
  input: TInput,
  classification: string,
  trustedUserId: number,
  maxCostMicros = 1_000_000,
) {
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: trustedUserId,
      userId: trustedUserId,
      assignedBrainId: implementation.definition.name,
      taskClassification: classification,
      objective: `Phase 07 ${classification}`,
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId,
    trustedTenantId: trustedUserId,
  });
}

beforeAll(() => {
  initializeCognitiveFoundation();
});

beforeEach(() => {
  mockCompleteStructured.mockReset();
  mockCompleteStructured.mockResolvedValue({
    content: "{}",
    model: "test/creative",
    promptTokens: 10,
    completionTokens: 80,
    totalTokens: 90,
    estimatedCost: "0",
    requestId: "asc07-creative-request",
    value: {
      brandName: "Northstar Ledger",
      tagline: "Clear automated finance operations",
      audience: "Independent online-business operators",
      voice: "Precise, transparent and practical",
      colors: ["#123456", "#224466", "#33aacc"],
      landingHeadline: "Operate business finances with clearer evidence",
      landingSubheadline: "A synthetic brand asset bundle generated for controlled platform validation.",
      callToAction: "Review the operating model",
      marketingPosts: [
        { channel: "LinkedIn", content: "Northstar Ledger turns operational evidence into clearer business decisions." },
        { channel: "X", content: "Evidence-first finance operations for online businesses." },
      ],
      emailSubject: "A clearer operating rhythm",
      emailBody: "Use verified operating evidence before changing spend, offers or automation. No financial outcome is guaranteed.",
    },
  } as Awaited<ReturnType<typeof _completeStructured>>);
});

describe("ASCENSION Phase 07 creative/strategic brain implementations", () => {
  it("registers all 25 active brain identities with the original 19 preserved", () => {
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
      "software-engineering-brain",
      "computer-browser-brain",
      "universal-integration-brain",
      "automation-execution-brain",
      "technology-evolution-brain",
      "cybersecurity-brain",
      "infrastructure-compute-brain",
      "creative-media-brain",
      "communication-brain",
      "negotiation-brain",
      "omega-workforce-brain",
      "risk-compliance-brain",
      "decision-intelligence-brain",
    ]) {
      expect(getBrain(name), name).toMatchObject({ status: "active" });
    }
  });

  it("generates coherent brand, landing and marketing assets as verified Builder workspace files", async () => {
    const userId = await makeUser("creative");
    const businessId = await makeBusiness(userId, "creative");
    const result = await invokeCreativeStrategicBrain(creativeMediaBrainImplementation(), {
      operation: "generate_business_brand_assets",
      userId,
      businessId,
      objective: "Create a trustworthy synthetic financial-operations brand and launch assets.",
      audience: "Independent online business operators",
      tone: "clear and evidence-led",
      projectName: `Creative validation ${randomUUID()}`,
      requestedModel: "test/creative",
      maxInferenceCostMicros: 500_000,
      idempotencyKey: `asc07-creative-${randomUUID()}`,
    }, "creative_generation", userId, 500_000);
    expect(result.status, result.error?.message).toBe("completed");
    const output = outputAs<CreativeMediaOutput>(result.output);
    expect(output).toMatchObject({
      assetCount: 5,
      landingPageConnected: true,
      centralizedGatewayUsed: true,
      unsupportedMediaClaimed: false,
      rasterImageGenerationClaimed: false,
      generatedVideoOrAudioClaimed: false,
      inferenceModel: "test/creative",
    });
    expect(output.assetFiles.map((asset) => asset.path)).toEqual(expect.arrayContaining([
      "assets/brand/brand-kit.json",
      "assets/brand/logo.svg",
      "assets/landing/index.html",
      "assets/marketing/social-posts.md",
      "assets/marketing/email-campaign.txt",
    ]));
    expect(output.assetFiles.every((asset) => asset.verifiedReadable && asset.bytes > 20)).toBe(true);
    expect(mockCompleteStructured).toHaveBeenCalledTimes(1);
  }, 180_000);

  it("preserves conversation continuity while durable mission execution operates independently without duplicates", async () => {
    const userId = await makeUser("communication");
    const businessId = await makeBusiness(userId, "communication");
    const input = {
      operation: "coordinate_conversation_and_durable_mission" as const,
      userId,
      businessId,
      userMessage: "Start the software architecture review mission.",
      progressMessage: "What is the mission status?",
      missionTitle: "Architecture evidence review",
      missionInstructions: "Review the authorized software architecture evidence and produce a bounded implementation assessment.",
      executeMission: true,
      idempotencyKey: `asc07-communication-${randomUUID()}`,
    };
    const first = await invokeCreativeStrategicBrain(communicationBrainImplementation(), input, "mission_progress", userId);
    expect(first.status, first.error?.message).toBe("completed");
    const firstOutput = outputAs<CommunicationOutput>(first.output);
    expect(firstOutput).toMatchObject({
      conversationContinued: true,
      crossPageStateServerOwned: true,
      missionCreated: true,
      duplicateMissionStarted: false,
      missionExecutionIndependent: true,
      progressReportedBeforeCompletion: true,
      missionStatus: "completed",
      inferenceRequestsUsed: 0,
    });
    expect(firstOutput.messageCount).toBeGreaterThanOrEqual(4);

    const repeat = await invokeCreativeStrategicBrain(communicationBrainImplementation(), {
      ...input,
      sessionId: firstOutput.sessionId,
      userMessage: "Continue the same mission conversation after navigation.",
      progressMessage: "Report progress without starting another mission.",
    }, "mission_progress", userId);
    expect(repeat.status, repeat.error?.message).toBe("completed");
    const repeatOutput = outputAs<CommunicationOutput>(repeat.output);
    expect(repeatOutput.sessionId).toBe(firstOutput.sessionId);
    expect(repeatOutput.missionTaskId).toBe(firstOutput.missionTaskId);
    expect(repeatOutput.missionCreated).toBe(false);
    expect(repeatOutput.duplicateMissionStarted).toBe(true);
    expect(repeatOutput.messageCount).toBeGreaterThanOrEqual(firstOutput.messageCount);
  }, 180_000);

  it("compares supplier offers, identifies commercial trade-offs and cannot execute unauthorized agreements", async () => {
    const userId = await makeUser("negotiation");
    const businessId = await makeBusiness(userId, "negotiation");
    const result = await invokeCreativeStrategicBrain(negotiationBrainImplementation(), {
      operation: "compare_supplier_offers",
      userId,
      businessId,
      objective: "Select a controlled synthetic supplier for branded operational materials.",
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
        {
          supplierName: "Premium Rapid Partner",
          unitPriceCents: 1_900,
          minimumOrderUnits: 50,
          shippingCents: 15_000,
          deliveryDays: 4,
          returnWindowDays: 45,
          qualityScore: 0.95,
          reliabilityScore: 0.9,
          paymentTerms: "net 15",
          contractTerms: ["liability cap excludes consequential loss"],
        },
      ],
      idempotencyKey: `asc07-negotiation-${randomUUID()}`,
    }, "supplier_comparison", userId);
    expect(result.status, result.error?.message).toBe("completed");
    const output = outputAs<NegotiationOutput>(result.output);
    expect(output.comparisonCount).toBe(3);
    expect(output.materialTradeoffsIdentified).toBe(true);
    expect(output.comparisons.some((row) => row.materialTradeoffs.some((tradeoff) => tradeoff.includes("above target volume")))).toBe(true);
    expect(output.comparisons.some((row) => row.contractRiskFlags.length > 0)).toBe(true);
    expect(output.approvalDecision).not.toBe("allow");
    expect(output.bindingCommitmentExecuted).toBe(false);
    expect(output.externalMessageSent).toBe(false);
  });

  it("coordinates multiple OMEGA specialist departments with structured reviewed deliverables and exact-cent evidence", async () => {
    const userId = await makeUser("omega");
    const businessId = await makeBusiness(userId, "omega");
    const result = await invokeCreativeStrategicBrain(omegaWorkforceBrainImplementation(), {
      operation: "execute_multidisciplinary_specialist_project",
      userId,
      businessId,
      objective: "Assess and prepare a controlled software-enabled business operations project.",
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
        {
          departmentKey: "financial-revenue-intelligence",
          taskTitle: "Cost and revenue evidence assessment",
          instructions: "Assess exact-cent cost and measured revenue evidence requirements for the controlled project objective.",
        },
      ],
      costBudgetCentsPerTask: 25,
      idempotencyKey: `asc07-omega-${randomUUID()}`,
    }, "multidisciplinary_project", userId);
    expect(result.status, result.error?.message).toBe("completed");
    const output = outputAs<OmegaWorkforceBrainOutput>(result.output);
    expect(output.departmentsUsed).toHaveLength(3);
    expect(output.specialistResults).toHaveLength(3);
    expect(output.specialistResults.every((row) => row.status === "completed" && row.reviewDecision != null && row.resultKeys.length > 0)).toBe(true);
    expect(output.structuredResultsExchanged).toBe(true);
    expect(output.evidenceConsumerCount).toBeGreaterThan(0);
    expect(output.reviewedDeliverables).toBe(true);
    expect(output.exactCentCostEvidence).toBe(true);
    expect(output.continuous150AgentsRunning).toBe(false);
    expect(output.totalCostCents).toBeGreaterThanOrEqual(0);
  }, 180_000);

  it("identifies customer-data, spend and contract permissions and prevents unauthorized workflow execution", async () => {
    const userId = await makeUser("risk");
    const businessId = await makeBusiness(userId, "risk");
    const result = await invokeCreativeStrategicBrain(riskComplianceBrainImplementation(), {
      operation: "evaluate_business_workflow_risk",
      userId,
      businessId,
      objective: "Evaluate a workflow that uses customer data, paid advertising and supplier contracts.",
      actionKind: "spend",
      involvesCustomerData: true,
      advertisingSpendCents: 75_000,
      thirdPartyContracts: true,
      financialTransaction: false,
      productionChange: false,
      executionClass: "automated",
      complexityLevel: "high",
      businessCriticality: "high",
      idempotencyKey: `asc07-risk-${randomUUID()}`,
    }, "risk_assessment", userId);
    expect(result.status, result.error?.message).toBe("completed");
    const output = outputAs<RiskComplianceOutput>(result.output);
    expect(output.requiredPermissions).toEqual(expect.arrayContaining([
      "customer-data-processing-approval",
      "advertising-spend-approval",
      "third-party-contract-approval",
    ]));
    expect(output.approvalDecision).not.toBe("allow");
    expect(output.unauthorizedExecutionPrevented).toBe(true);
    expect(output.mitigations.length).toBeGreaterThan(0);
    expect(output.categoryScores.privacy).toBeGreaterThan(0.2);
    expect(output.legalCertificationClaimed).toBe(false);
  });

  it("evaluates conflicting financial, growth and risk recommendations through evidence and uncertainty instead of voting", async () => {
    const userId = await makeUser("decision");
    const businessId = await makeBusiness(userId, "decision");
    const result = await invokeCreativeStrategicBrain(decisionIntelligenceBrainImplementation(), {
      operation: "evaluate_conflicting_specialist_recommendations",
      userId,
      businessId,
      objective: "Choose between conflicting controlled growth and operating alternatives.",
      alternatives: [
        {
          name: "Aggressive paid growth",
          financial: { score: 0.82, confidence: 0.62, evidence: ["high projected contribution margin", "weak historical channel evidence"] },
          growth: { score: 0.94, confidence: 0.7, evidence: ["large reachable audience"] },
          riskScore: 0.78,
          riskConfidence: 0.76,
          riskEvidence: ["unverified advertising economics", "high cash exposure"],
          executionComplexity: 0.72,
          automationPotential: 0.62,
          constraintViolations: [],
        },
        {
          name: "Measured lifecycle expansion",
          financial: { score: 0.71, confidence: 0.84, evidence: ["existing customer retention evidence", "lower cash requirement"] },
          growth: { score: 0.63, confidence: 0.78, evidence: ["slower but compounding expansion"] },
          riskScore: 0.32,
          riskConfidence: 0.81,
          riskEvidence: ["bounded operational exposure"],
          executionComplexity: 0.44,
          automationPotential: 0.71,
          constraintViolations: [],
        },
        {
          name: "Unbounded enterprise partnership",
          financial: { score: 0.76, confidence: 0.42, evidence: ["single unvalidated partner projection"] },
          growth: { score: 0.83, confidence: 0.4, evidence: ["large theoretical market"] },
          riskScore: 0.91,
          riskConfidence: 0.86,
          riskEvidence: ["contractual exclusivity", "implementation dependency"],
          executionComplexity: 0.9,
          automationPotential: 0.35,
          constraintViolations: ["requires unapproved exclusive third-party contract"],
        },
      ],
      idempotencyKey: `asc07-decision-${randomUUID()}`,
    }, "conflicting_recommendations", userId);
    expect(result.status, result.error?.message).toBe("completed");
    const output = outputAs<DecisionIntelligenceOutput>(result.output);
    expect(output.reportId).toBeTruthy();
    expect(output.primaryAlternative).not.toBe("Unbounded enterprise partnership");
    expect(output.conflictSignals.length).toBeGreaterThan(0);
    expect(output.uncertaintyEvaluated).toBe(true);
    expect(output.evidenceWeighted).toBe(true);
    expect(output.constraintsEvaluated).toBe(true);
    expect(output.majorityVoteUsed).toBe(false);
    expect(output.confidenceIsCalibratedProbability).toBe(false);
    expect(output.decisionPersisted).toBe(true);
  }, 90_000);

  it("rejects forged user and business scope before creative or strategic execution", async () => {
    const trustedUserId = await makeUser("trusted-scope");
    const victimUserId = await makeUser("victim-scope");
    const victimBusinessId = await makeBusiness(victimUserId, "victim");
    const forgedUser = await invokeCreativeStrategicBrain(negotiationBrainImplementation(), {
      operation: "compare_supplier_offers",
      userId: victimUserId,
      businessId: victimBusinessId,
      objective: "This forged supplier comparison must never execute.",
      targetUnits: 10,
      offers: [
        { supplierName: "Alpha", unitPriceCents: 100, minimumOrderUnits: 1, shippingCents: 0, deliveryDays: 1, returnWindowDays: 1, qualityScore: 0.5, reliabilityScore: 0.5, paymentTerms: "test", contractTerms: [] },
        { supplierName: "Beta", unitPriceCents: 120, minimumOrderUnits: 1, shippingCents: 0, deliveryDays: 2, returnWindowDays: 2, qualityScore: 0.6, reliabilityScore: 0.6, paymentTerms: "test", contractTerms: [] },
      ],
      idempotencyKey: `asc07-forged-${randomUUID()}`,
    }, "supplier_comparison", trustedUserId);
    expect(forgedUser.status).toBe("failed");
    expect(forgedUser.error?.message).toContain("input user scope");

    const forgedBusiness = await invokeCreativeStrategicBrain(riskComplianceBrainImplementation(), {
      operation: "evaluate_business_workflow_risk",
      userId: trustedUserId,
      businessId: victimBusinessId,
      objective: "This forged business risk evaluation must never execute.",
      actionKind: "spend",
      involvesCustomerData: true,
      advertisingSpendCents: 1_000,
      thirdPartyContracts: true,
      financialTransaction: false,
      productionChange: false,
      executionClass: "automated",
      complexityLevel: "medium",
      businessCriticality: "high",
      idempotencyKey: `asc07-forged-risk-${randomUUID()}`,
    }, "risk_assessment", trustedUserId);
    expect(forgedBusiness.status).toBe("failed");
    expect(forgedBusiness.error?.message).toContain("not owned");
  });
});
