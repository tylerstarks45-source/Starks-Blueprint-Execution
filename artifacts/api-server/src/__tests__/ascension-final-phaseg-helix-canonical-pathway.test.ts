import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ashMissionsTable, businessesTable, db, usersTable } from "@workspace/db";
import {
  HELIX_INTELLIGENCE_HOOKS,
  HELIX_REQUIRED_LIFECYCLE_HOOKS,
  getExtensions,
  initializeCognitiveFoundation,
  runHelixMultiBrainMission,
} from "../lib/cognitive-foundation";
import { runExecutiveBrain } from "../lib/executive-brain";
import { runMissionOnce } from "../lib/ash-missions/runner";

const missionPlannerModel = vi.hoisted(() => vi.fn());
vi.mock("../lib/openrouter", () => ({ complete: missionPlannerModel, streamCompletion: vi.fn() }));

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phaseg-${prefix}-${randomUUID()}@test.internal`,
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
    name: `Phase G ${prefix} ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled business services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

function riskInput(userId: number, businessId: number) {
  return {
    operation: "evaluate_business_workflow_risk" as const,
    userId,
    businessId,
    objective: "Evaluate a controlled customer-data and supplier workflow before execution.",
    actionKind: "spend" as const,
    involvesCustomerData: true,
    advertisingSpendCents: 75_000,
    thirdPartyContracts: true,
    financialTransaction: false,
    productionChange: false,
    executionClass: "automated" as const,
    complexityLevel: "high" as const,
    businessCriticality: "high" as const,
    idempotencyKey: `phaseg-risk-${randomUUID()}`,
  };
}

function decisionInput(userId: number, businessId: number) {
  return {
    operation: "evaluate_conflicting_specialist_recommendations" as const,
    userId,
    businessId,
    objective: "Choose between controlled growth alternatives using upstream risk evidence.",
    alternatives: [
      {
        name: "Measured lifecycle expansion",
        financial: { score: 0.72, confidence: 0.84, evidence: ["retention evidence exists"] },
        growth: { score: 0.68, confidence: 0.78, evidence: ["compounding customer evidence"] },
        riskScore: 0.31,
        riskConfidence: 0.82,
        riskEvidence: ["bounded operational exposure"],
        executionComplexity: 0.42,
        automationPotential: 0.7,
        constraintViolations: [],
      },
      {
        name: "Aggressive paid expansion",
        financial: { score: 0.81, confidence: 0.58, evidence: ["projected margin remains unverified"] },
        growth: { score: 0.9, confidence: 0.66, evidence: ["large audience estimate"] },
        riskScore: 0.76,
        riskConfidence: 0.72,
        riskEvidence: ["unverified advertising economics"],
        executionComplexity: 0.7,
        automationPotential: 0.62,
        constraintViolations: [],
      },
    ],
    idempotencyKey: `phaseg-decision-${randomUUID()}`,
  };
}

beforeAll(() => {
  initializeCognitiveFoundation();
});

describe("ASCENSION final Phase G canonical HELIX pathway", () => {
  it("preserves the 17 intelligence hooks and activates only the three required lifecycle extensions", () => {
    expect(HELIX_INTELLIGENCE_HOOKS).toHaveLength(17);
    for (const hook of HELIX_INTELLIGENCE_HOOKS) expect(getExtensions(hook).length).toBeGreaterThan(0);
    expect(HELIX_REQUIRED_LIFECYCLE_HOOKS).toEqual(["execution-completed", "execution-failed", "execution-cancelled"]);
    for (const hook of HELIX_REQUIRED_LIFECYCLE_HOOKS) {
      const providers = getExtensions(hook);
      expect(providers).toHaveLength(1);
      expect(providers[0]?.handler).toBeTypeOf("function");
    }
  });

  it("composes sanitized upstream evidence into a strict dependent brain input without weakening validation", async () => {
    const userId = await makeUser("evidence");
    const businessId = await makeBusiness(userId, "evidence");
    const output = await runHelixMultiBrainMission({
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Use upstream controlled risk evidence in a downstream expansion decision.",
      maxDelegationDepth: 1,
      tasks: [
        {
          taskId: "risk",
          brainId: "risk-compliance-brain",
          taskClassification: "risk_assessment",
          input: riskInput(userId, businessId),
        },
        {
          taskId: "decision",
          brainId: "decision-intelligence-brain",
          taskClassification: "conflicting_recommendations",
          input: decisionInput(userId, businessId),
          dependsOn: ["risk"],
          evidenceInputs: [
            { fromTaskId: "risk", sourcePath: "overallRiskLevel", targetPath: "alternatives.0.riskEvidence", maxChars: 120, required: true },
          ],
        },
      ],
    });
    expect(output.finalStatus).toBe("completed");
    expect(output.taskExecutions.find((row) => row.taskId === "decision")).toMatchObject({ sharedEvidenceInputCount: 1, validationPassed: true });
    expect(output.executionLifecycle.requiredReservedExtensionsActivated).toEqual([...HELIX_REQUIRED_LIFECYCLE_HOOKS]);
    expect(output.executionLifecycle.completedEvidence).toMatchObject({ autoApplied: false });
  }, 120_000);

  it("propagates dependency failure as cancellation instead of executing unauthorized downstream work", async () => {
    const userId = await makeUser("cancel");
    const victimUserId = await makeUser("cancel-victim");
    const businessId = await makeBusiness(userId, "cancel");
    const output = await runHelixMultiBrainMission({
      operation: "execute_multi_brain_mission",
      userId,
      businessId,
      objective: "Verify downstream cancellation when upstream authority validation fails.",
      maxDelegationDepth: 1,
      tasks: [
        {
          taskId: "forged-risk",
          brainId: "risk-compliance-brain",
          taskClassification: "risk_assessment",
          input: riskInput(victimUserId, businessId),
        },
        {
          taskId: "dependent-decision",
          brainId: "decision-intelligence-brain",
          taskClassification: "conflicting_recommendations",
          input: decisionInput(userId, businessId),
          dependsOn: ["forged-risk"],
        },
      ],
    });
    expect(output.finalStatus).toBe("failed");
    expect(output.taskExecutions.find((row) => row.taskId === "forged-risk")?.status).toBe("failed");
    expect(output.taskExecutions.find((row) => row.taskId === "dependent-decision")?.status).toBe("cancelled");
    expect(output.executionLifecycle.cancellationPropagated).toBe(true);
    expect(output.executionLifecycle.cancellationEvidence).toMatchObject({ downstreamExecutionPrevented: true });
  }, 120_000);

  it("scaffolds persistent mission planning through the same canonical executive pathway", async () => {
    const userId = await makeUser("mission");
    missionPlannerModel.mockReset();
    missionPlannerModel.mockResolvedValue({
      content: '{"steps":["Validate the controlled objective","Prepare the authorized implementation","Measure the outcome and retain lessons"]}',
      model: "test/model",
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    });
    const [mission] = await db.insert(ashMissionsTable).values({
      userId,
      goal: "Prepare a controlled validation plan for an online service business; then measure the outcome.",
      status: "planning",
      leaseUntil: new Date(Date.now() + 60_000),
    }).returning();
    await runMissionOnce(mission!);
    const [saved] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission!.id));
    expect(saved?.status).toBe("running");
    expect(saved?.steps).toHaveLength(3);
    expect(saved?.log.some((entry) => entry.message.includes("Canonical executive planning scaffolded mission project"))).toBe(true);
    expect(missionPlannerModel).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("uses canonical executable planning in ordinary deterministic ASH executive turns", async () => {
    const userId = await makeUser("conversation");
    const result = await runExecutiveBrain({
      userId,
      message: "Build a controlled online service business launch plan; then validate the operating risks; then prepare a measured growth decision.",
      history: [],
      planningMode: "deterministic",
      includeCognitiveCycle: false,
    });
    expect(result.canonicalPlanning).toBeDefined();
    expect(result.canonicalPlanning?.nextTask?.id).toBeTypeOf("number");
    expect(result.canonicalPlanning?.contextNote).toContain("PLANNING ENGINE");
    expect(result.brainContextNote).toContain("PLANNING ENGINE");
    expect(result.project.currentTaskId).toBe(result.canonicalPlanning?.nextTask?.id ?? null);
  }, 120_000);
});
