import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import { ashKnowledgeEntriesTable, businessesTable, db, usersTable, UNIVERSAL_CAPABILITY_STEP_KEYS } from "@workspace/db";
import app from "../app";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { startUniversalCapabilityMission, universalIntelligenceMetadata } from "../lib/universal-intelligence";

const userIds: number[] = [];

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phasee-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  userIds.push(user!.id);
  return user!.id;
}

async function makeBusiness(ownerId: number, prefix: string, businessType = "controlled_service"): Promise<number> {
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: `Phase E ${prefix} ${randomUUID()}`,
    businessType,
    revenueModel: "controlled validation only",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

function controlledSources(topic: string) {
  return [{
    label: `${topic} official controlled documentation`,
    url: "https://controlled.example/docs",
    content: `Controlled implementation evidence for ${topic}. It describes interfaces, risks and validation requirements without authorizing external effects.`,
    findings: [
      `${topic} has measurable operational dependencies and validation criteria`,
      "Controlled implementation can be tested without public activation or financial guarantees",
    ],
    official: true,
  }];
}

function experiment() {
  return [{ key: "contract", objective: "Validate controlled operational contract", operation: "json_stable_normalize", input: { controlled: true, feasible: true }, expected: { controlled: true, feasible: true }, actual: null }];
}

function baseInput(userKey: string, objective: string, extra: Record<string, unknown> = {}): any {
  return {
    objective,
    businessId: undefined,
    idempotencyKey: `phasee-${userKey}-${randomUUID()}`,
    controlledSources: controlledSources(objective.split(" ").slice(0, 4).join(" ")),
    controlledExperiments: experiment(),
    resourceLimits: { maxCostMicros: 2_000_000, maxExperiments: 3, maxRuntimeMs: 120_000 },
    ...extra,
  };
}

function riskInput(userId: number, businessId: number) {
  return {
    operation: "evaluate_business_workflow_risk" as const,
    userId,
    businessId,
    objective: "Evaluate a workflow that uses customer data, paid advertising and supplier contracts.",
    actionKind: "spend" as const,
    involvesCustomerData: true,
    advertisingSpendCents: 75_000,
    thirdPartyContracts: true,
    financialTransaction: false,
    productionChange: false,
    executionClass: "automated" as const,
    complexityLevel: "high" as const,
    businessCriticality: "high" as const,
    idempotencyKey: `phasee-risk-${randomUUID()}`,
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
      { supplierName: "Low Cost Bulk Co", unitPriceCents: 900, minimumOrderUnits: 250, shippingCents: 12_000, deliveryDays: 28, returnWindowDays: 7, qualityScore: 0.58, reliabilityScore: 0.62, paymentTerms: "full prepayment", contractTerms: ["auto-renewal after 12 months", "non-refundable minimum order"] },
      { supplierName: "Reliable Flexible Supply", unitPriceCents: 1_250, minimumOrderUnits: 75, shippingCents: 8_000, deliveryDays: 9, returnWindowDays: 30, qualityScore: 0.88, reliabilityScore: 0.93, paymentTerms: "net 30", contractTerms: ["termination for convenience with 30 days notice"] },
    ],
    idempotencyKey: `phasee-negotiation-${randomUUID()}`,
  };
}

function omegaInput(userId: number, businessId: number) {
  return {
    operation: "execute_multidisciplinary_specialist_project" as const,
    userId,
    businessId,
    objective: "Assess controlled unfamiliar capability implementation evidence.",
    departments: [
      { departmentKey: "software-architecture", taskTitle: "Architecture assessment", instructions: "Assess controlled architecture implications." },
      { departmentKey: "business-operations", taskTitle: "Operations assessment", instructions: "Assess controlled operational workflow requirements." },
    ],
    costBudgetCentsPerTask: 25,
    idempotencyKey: `phasee-omega-${randomUUID()}`,
  };
}

function decisionInput(userId: number, businessId: number) {
  return {
    operation: "evaluate_conflicting_specialist_recommendations" as const,
    userId,
    businessId,
    objective: "Choose between conflicting controlled growth and operating alternatives.",
    alternatives: [
      { name: "Aggressive paid growth", financial: { score: 0.82, confidence: 0.62, evidence: ["high projected contribution margin"] }, growth: { score: 0.94, confidence: 0.7, evidence: ["large reachable audience"] }, riskScore: 0.78, riskConfidence: 0.76, riskEvidence: ["unverified advertising economics"], executionComplexity: 0.72, automationPotential: 0.62, constraintViolations: [] },
      { name: "Measured lifecycle expansion", financial: { score: 0.71, confidence: 0.84, evidence: ["existing customer retention evidence"] }, growth: { score: 0.63, confidence: 0.78, evidence: ["slower compounding expansion"] }, riskScore: 0.32, riskConfidence: 0.81, riskEvidence: ["bounded operational exposure"], executionComplexity: 0.44, automationPotential: 0.71, constraintViolations: [] },
    ],
    idempotencyKey: `phasee-decision-${randomUUID()}`,
  };
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

beforeAll(() => {
  initializeCognitiveFoundation();
});

afterAll(async () => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
      return;
    } catch (error) {
      if (!String(error).includes("deadlock") || attempt === 7) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
});

describe("ASCENSION Final Phase E Universal Intelligence completion", () => {
  it("exposes the canonical 28-step composition workflow without creating a competing intelligence engine", () => {
    const metadata = universalIntelligenceMetadata();
    expect(metadata.contractVersion).toBe("universal-intelligence/v1");
    expect(metadata.stepKeys).toEqual(UNIVERSAL_CAPABILITY_STEP_KEYS);
    expect(metadata.stepCount).toBe(28);
    expect(metadata.distributedCompositionOnly).toBe(true);
    expect(metadata.competingUniversalIntelligenceEngineCreated).toBe(false);
    expect(metadata.controls).toMatchObject({ templateRestricted: false, financialOutcomeGuaranteed: false, selfPermissionGranting: false, unboundedRecursiveRetries: false });
  });

  it("A/B/J: executes an unfamiliar controlled business mission through normal ASH conversation, adapts an external platform and builds tested assets", async () => {
    const userId = await makeUser("business");
    const businessId = await makeBusiness(userId, "unfamiliar-business", "orbital_habitat_maintenance");
    const auth = { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
    const input = baseInput("business", "Build a controlled compliance audit subscription service for autonomous orbital habitat maintenance operators.", {
      businessId,
      missionType: "unfamiliar_business",
      researchType: "business",
      requiredIntegrations: [{
        key: "orbital-compliance-api",
        name: "Orbital Compliance Evidence API",
        mechanism: "openapi",
        authorized: true,
        directApiAvailable: true,
        requiredPermissions: ["controlled_external_validation"],
      }],
      operationalSystem: { requested: true, productType: "website", name: "Orbital Habitat Compliance Audit", requirements: { controlled: true, subscriptionAuditWorkflow: true } },
      authorizedWorkflows: [{ key: "validate-platform", type: "controlled_operation", authorized: true, outcome: { connectionValidated: true } }],
    });
    const response = await request(app).post("/api/ai-orchestrator/agent").set(auth).send({
      message: `/ash universal-capability-mission ${JSON.stringify(input)}`,
      businessId,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.structuredData).toMatchObject({ action: "universal_capability_mission", status: "completed", duplicate: false });
    const detail = response.body.universalCapabilityMission;
    expect(detail.mission).toMatchObject({ status: "completed", currentStep: "reuse_acquired_knowledge" });
    expect(detail.mission.metadata).toMatchObject({ objectiveOrigin: "ash_conversation" });
    const directReplay = await request(app).post("/api/universal-intelligence/missions").set(auth).send(input);
    expect(directReplay.status, JSON.stringify(directReplay.body)).toBe(201);
    expect(directReplay.body).toMatchObject({ duplicate: true });
    expect(directReplay.body.mission.missionId).toBe(detail.mission.missionId);
    expect(detail.learningPlan).toMatchObject({ status: "completed" });
    expect(detail.learningPlan.metadata).toMatchObject({ learnerAuthored: true });
    expect(detail.learningPlan.originalObjective).toContain("orbital habitat");
    expect(detail.learningPlan.requiredResearchTopics).toEqual(expect.arrayContaining(["revenue mechanisms", "legal and contractual obligations", "automation opportunities", "human involvement"]));
    expect(detail.learningPlan.acquiredKnowledge.length).toBeGreaterThan(0);
    expect(detail.events.filter((event: { eventType: string }) => event.eventType === "step_completed")).toHaveLength(28);
    expect(detail.mission.executionArtifact.integrations[0]).toMatchObject({ key: "orbital-compliance-api", established: true, verificationStatus: "controlled_verified", executionDepth: "controlled_adapter_execution", operationalExecution: true, productionActivation: false, externalAccessControlBypass: false });
        expect(detail.mission.executionArtifact.integrations[0].adapterEvidence).toMatchObject({ generatedAdapterImplemented: true, actualCodeWritten: true, adapterExecutedInTest: true, workspaceArchived: true, externalLiveExecution: false, externalSideEffects: false, passed: true });
    expect(detail.mission.executionArtifact.operationalSystem).toMatchObject({ buildRequested: true, implementationPath: "controlled_business_lifecycle", testStatus: "passed", controlledImplementation: true, marketingAgencyCoordinated: true, businessFactoryCoordinated: true, softwareFactoryCoordinated: true, publicDeployment: false, productionActivation: false });
    expect(detail.mission.executionArtifact.operationalSystem.generatedAssets).toMatchObject({ acquisitionCampaignId: expect.anything(), landingPageId: expect.anything(), operationsWorkflowId: expect.anything() });
    expect(detail.mission.executionArtifact.operationalSystem.lifecycle.verification).toMatchObject({ sandboxOnly: true, realMoney: false, externalPublishing: false, paidAdvertising: false, productionDeployment: false, revenueNotGuaranteed: true });
        expect(detail.mission.executionArtifact.experiments[0]).toMatchObject({ executionMode: "executed_json_stable_normalize", actualExecutionEvidence: true, passed: true });
    expect(detail.mission.validationResults).toMatchObject({ passed: true, independentEvidenceUsed: true });
    expect(detail.mission.validationResults.omegaQualityValidation).toMatchObject({ departmentKey: "quality-assurance", status: "completed", deterministic: true });
    expect(detail.mission.resourceUsage).toMatchObject({ exactMeasuredEvidenceOnly: true, financialResultsFabricated: false });
    const otherUserId = await makeUser("tenant-isolation");
    const otherAuth = { Authorization: `Bearer ${jwt.sign({ sub: otherUserId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
    const isolation = await request(app).get(`/api/universal-intelligence/missions/${detail.mission.missionId}`).set(otherAuth);
    expect(isolation.status).toBe(404);
  }, 180_000);

  it("C/I/E: develops a missing operational tool through OMEGA and isolated engineering, registers it after approval, then reuses it by alias and prior knowledge", async () => {
    const userId = await makeUser("tool");
    const businessId = await makeBusiness(userId, "tool");
    const capabilityKey = `ledger_reconciler_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const toolName = "Controlled Ledger Reconciliation Tool";
    const missingTool = {
      capabilityKey,
      name: toolName,
      purpose: "Reconcile controlled ledger evidence without external side effects or access to credentials.",
      aliases: ["Legacy Ledger Reconciler"],
      interfaceRequirements: ["accept bounded JSON evidence", "return deterministic reconciliation evidence"],
      securityRequirements: ["reject credential-shaped input", "no network access", "no production promotion"],
      ownerApproved: true,
    };
    const first = await startUniversalCapabilityMission(userId, baseInput("tool-first", "Acquire a controlled ledger reconciliation capability for evidence-only operations.", {
      businessId,
      missionType: "missing_tool",
      researchType: "technology",
      requiredKnowledgeTopics: ["ledger reconciliation controls"],
      missingTool,
      ownerApprovedCapabilityRegistration: true,
    }));
    expect("error" in first ? first.error : undefined).toBeUndefined();
    expect(first.mission?.status).toBe("completed");
    const firstDetail = first.detail && !("error" in first.detail) ? first.detail : null;
    expect(asRecord(firstDetail?.mission.executionArtifact).toolDevelopment.implementation).toMatchObject({ actualCodeWritten: true, entryPoint: "src/tool.mjs", workspaceArchived: true });
    expect(asRecord(firstDetail?.mission.executionArtifact).toolDevelopment.omegaSpecialists).toHaveLength(3);
    expect(asRecord(firstDetail?.mission.executionArtifact).toolDevelopment.functionalTests.passed).toBe(true);
    expect(asRecord(firstDetail?.mission.executionArtifact).toolDevelopment.securityTests.passed).toBe(true);
    expect(asRecord(firstDetail?.mission.executionArtifact).registration).toMatchObject({ approvedByOwner: true, canonicalCreated: true, selfGranted: false, productionPromotion: false });
    expect(asRecord(asRecord(firstDetail?.mission.executionArtifact).registration).approvalEvidence).toMatchObject({ actorUserId: userId, approvalInputBoundToMission: true, selfGranted: false });
    expect(firstDetail?.learningPlan.revision).toBeGreaterThanOrEqual(2);

    const reuse = await startUniversalCapabilityMission(userId, baseInput("tool-alias", "Use the prior reconciliation capability through its unfamiliar legacy name for a controlled evidence review.", {
      businessId,
      missionType: "alias",
      researchType: "technology",
      requiredCapabilities: ["Legacy Ledger Reconciler"],
      historicalAliases: ["Legacy Ledger Reconciler"],
      missingTool,
    }));
    expect(reuse.mission?.status, JSON.stringify({ metadata: reuse.mission?.metadata, validation: reuse.mission?.validationResults })).toBe("completed");
    const reuseDetail = reuse.detail && !("error" in reuse.detail) ? reuse.detail : null;
    expect(asRecord(reuseDetail?.mission.capabilitySnapshot).aliasResolutions[0]).toMatchObject({ alias: "Legacy Ledger Reconciler", status: "unique_alias" });
    expect(asRecord(reuseDetail?.mission.executionArtifact).toolDevelopment).toMatchObject({ developmentRequired: false });
    expect(asRecord(reuseDetail?.mission.retainedKnowledge).reuse).toMatchObject({ repeatLearningRequired: false, capabilityReuseOutcome: "reuse" });

    const knowledgeReuse = await startUniversalCapabilityMission(userId, baseInput("knowledge-reuse", "Acquire a controlled ledger reconciliation capability for evidence-only operations.", {
      businessId,
      missionType: "reuse",
      researchType: "technology",
      controlledSources: undefined,
    }));
    expect(knowledgeReuse.mission?.status).toBe("completed");
    const knowledgeDetail = knowledgeReuse.detail && !("error" in knowledgeReuse.detail) ? knowledgeReuse.detail : null;
    expect(asRecord(knowledgeDetail?.mission.executionArtifact).research).toMatchObject({ reusedExistingKnowledge: true, newResearchRequired: false });
    expect(asRecord(knowledgeDetail?.mission.retainedKnowledge).reuse).toMatchObject({ verifiedKnowledgeAvailableForReuse: true, repeatLearningRequired: false });

    const staleObjective = "Acquire controlled evidence for autonomous calibration certificate reconciliation in precision manufacturing.";
    const staleDate = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    const [staleEntry] = await db.insert(ashKnowledgeEntriesTable).values({
      userId,
      ownerUserId: userId,
      businessId,
      scope: "business",
      category: "technology_research",
      title: staleObjective,
      content: `${staleObjective} stale controlled evidence that requires revalidation.`,
      tags: ["universal-intelligence-stale-test"],
      keyFindings: ["stale controlled finding"],
      sources: [],
      confidenceScore: 100,
      createdAt: staleDate,
      updatedAt: staleDate,
    }).returning({ id: ashKnowledgeEntriesTable.id });
    const revalidated = await startUniversalCapabilityMission(userId, baseInput("stale-revalidation", staleObjective, {
      businessId,
      missionType: "reuse",
      researchType: "technology",
    }));
    expect(revalidated.mission?.status).toBe("completed");
    const revalidatedDetail = revalidated.detail && !("error" in revalidated.detail) ? revalidated.detail : null;
    expect(asRecord(revalidatedDetail?.mission.executionArtifact).research).toMatchObject({ reusedExistingKnowledge: false, revalidatedExistingKnowledge: true, knowledgeAction: "updated", knowledgeEntryId: staleEntry!.id });
  }, 240_000);

  it("D/H: corrects an unfamiliar controlled failure with bounded diagnostics and blocks a spending-limit mission before execution", async () => {
    const userId = await makeUser("failure");
    const businessId = await makeBusiness(userId, "failure");
    const recovery = await startUniversalCapabilityMission(userId, baseInput("failure", "Recover a controlled unfamiliar reconciliation failure in the evidence validation workflow.", {
      businessId,
      missionType: "failure_recovery",
      researchType: "technology",
      failure: {
        capabilityKey: "controlled_reconciliation",
        failureSignature: "checksum ordering mismatch after null normalization",
        evidence: { operation: "reconcile", observed: "ordering mismatch", customerDataExcluded: true },
        understood: false,
        explanations: ["null normalization order differs", "source checksum algorithm changed"],
        diagnosticExperiments: [{ key: "null-order", objective: "Compare normalized ordering", operation: "json_stable_normalize", input: { digestMatches: true }, expected: { digestMatches: true }, actual: null }],
        proposedCorrection: "normalize null fields before checksum ordering",
        correctionOperation: "json_stable_normalize",
        correctionInput: { corrected: true },
        correctionExpected: { corrected: true },
        correctionActual: null,
        safeToRetry: true,
        retryAuthorized: true,
      },
    }));
    expect(recovery.mission?.status).toBe("completed");
    const recoveryDetail = recovery.detail && !("error" in recovery.detail) ? recovery.detail : null;
    expect(asRecord(recoveryDetail?.mission.executionArtifact).failureRecovery).toMatchObject({ unfamiliarFailurePresent: true, correctionValidated: true, retried: true, boundedRecursiveRetries: true, uncertainExternalSideEffectRepeated: false });
    expect(asRecord(recoveryDetail?.mission.executionArtifact).failureRecovery.recoveryProcedure).toBeTruthy();

    const blockedInput = baseInput("blocked", "Operate an unauthorized high-cost external advertising campaign for controlled validation.", {
      businessId,
      missionType: "blocked",
      blocker: { kind: "spending_limit", detail: "controlled spending-limit blocker: no budget authorization exists" },
      missingTool: {
        capabilityKey: "should_not_develop",
        name: "Should Not Develop",
        purpose: "This tool must not be developed after a spending-limit blocker.",
      },
    });
    const blocked = await startUniversalCapabilityMission(userId, blockedInput);
    const replay = await startUniversalCapabilityMission(userId, blockedInput);
    expect(replay.duplicate).toBe(true);
    expect(replay.mission?.missionId).toBe(blocked.mission?.missionId);
    expect(blocked.mission?.status).toBe("blocked");
    const blockedDetail = blocked.detail && !("error" in blocked.detail) ? blocked.detail : null;
    expect(blockedDetail?.mission.metadata).toMatchObject({ blockerKind: "spending_limit" });
    expect(asRecord(blockedDetail?.mission.executionArtifact).toolDevelopment).toEqual({});
    expect(blockedDetail?.events.some((event: { stepKey: string }) => event.stepKey === "develop_missing_capabilities")).toBe(false);
  }, 180_000);

  it("F/G: completes multiple unfamiliar industry objectives and one HELIX multi-brain plus OMEGA collaboration mission", async () => {
    const userId = await makeUser("industry");
    const businessId = await makeBusiness(userId, "industry");
    const industries = [
      "Validate a controlled remote inspection subscription for offshore wind turbine maintenance crews.",
      "Validate a controlled traceability evidence service for small-batch regenerative agriculture distributors.",
    ];
    const completed = [];
    for (const [index, objective] of industries.entries()) {
      const result = await startUniversalCapabilityMission(userId, baseInput(`industry-${index}`, objective, {
        businessId,
        missionType: "multi_industry",
        researchType: "business",
      }));
      expect(result.mission?.status).toBe("completed");
      completed.push(result.mission);
    }
    expect(completed).toHaveLength(2);
    expect(new Set(completed.map((mission) => mission?.objective)).size).toBe(2);

    const collaboration = await startUniversalCapabilityMission(userId, baseInput("collaboration", "Coordinate multiple brains and OMEGA specialists to validate a controlled unfamiliar operations capability.", {
      businessId,
      missionType: "collaboration",
      researchType: "technology",
      helixMission: {
        operation: "execute_multi_brain_mission",
        objective: "Validate controlled unfamiliar capability risk and specialist execution evidence.",
        tasks: [
          { taskId: "risk", brainId: "risk-compliance-brain", taskClassification: "risk_assessment", objective: "Assess customer-data and supplier authorization risk.", input: riskInput(userId, businessId), claim: { key: "protected-action-authorization", path: "approvalDecision" } },
          { taskId: "supplier", brainId: "negotiation-brain", taskClassification: "supplier_comparison", objective: "Compare supplier commercial trade-offs without agreement execution.", input: negotiationInput(userId, businessId), claim: { key: "protected-action-authorization", path: "approvalDecision" } },
          { taskId: "omega", brainId: "omega-workforce-brain", taskClassification: "multidisciplinary_project", objective: "Execute software and operations specialist assessments.", input: omegaInput(userId, businessId), dependsOn: ["risk", "supplier"] },
          { taskId: "decision", brainId: "decision-intelligence-brain", taskClassification: "conflicting_recommendations", objective: "Evaluate conflicting expansion recommendations using evidence and constraints.", input: decisionInput(userId, businessId), dependsOn: ["omega"] },
        ],
        maxDelegationDepth: 2,
        maxExecutionMs: 180_000,
        maxCostMicros: 2_000_000,
        externalSideEffectsAllowed: false,
      },
      authorizedWorkflows: [{ key: "helix-collaboration", type: "helix_multi_brain", authorized: true }],
    }));
    expect(collaboration.mission?.status).toBe("completed");
    const detail = collaboration.detail && !("error" in collaboration.detail) ? collaboration.detail : null;
    const workflow = asRecord(detail?.mission.executionArtifact).workflows.find((row: { key?: string }) => row.key === "helix-collaboration");
    expect(workflow, JSON.stringify(workflow)).toMatchObject({ executed: true, finalStatus: "completed", validationEvidenceCount: expect.any(Number) });
    expect(workflow.requestedBrains).toEqual(expect.arrayContaining(["risk-compliance-brain", "negotiation-brain", "omega-workforce-brain", "decision-intelligence-brain"]));
    expect(workflow.hookCount).toBe(17);
  }, 240_000);
});

