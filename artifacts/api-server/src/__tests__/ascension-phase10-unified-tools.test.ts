import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  businessesTable,
  db,
  pendingApprovalsTable,
  userMemoryTable,
  usersTable,
} from "@workspace/db";
import { ALL_TOOL_DEFS } from "../lib/ash-agent/tools";
import { executeApprovedAction } from "../lib/approval-executor";
import {
  executeApprovedUnifiedTool,
  executeUnifiedTool,
  getUnifiedToolContract,
  listUnifiedToolContracts,
  unifiedParametersHash,
  verifyUnifiedApprovalBinding,
} from "../lib/unified-tool-execution";
import {
  evaluateSpecialistExpansion,
  registerApprovedSpecialistBrain,
  runIsolatedSpecialistExpansionScenario,
} from "../lib/cognitive-foundation/specialist-expansion";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import type { BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase10-${prefix}-${randomUUID()}@test.internal`,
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
    name: `Phase 10 ${prefix} ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

async function makeMemory(userId: number): Promise<number> {
  const [memory] = await db.insert(userMemoryTable).values({
    userId,
    memoryKey: `phase10:${randomUUID()}`,
    memoryValue: "controlled memory scheduled for approval-bound deletion",
    category: "general",
    confidenceScore: 90,
  }).returning({ id: userMemoryTable.id });
  return memory!.id;
}

function expansionProposal(ownerApprovalReference?: string) {
  return {
    proposedBrainId: "crystallographic-telemetry-brain",
    capabilityGapVerified: true as const,
    capabilityGapEvidence: ["verified controlled evaluation requires crystallographic telemetry synthesis outside all existing brain responsibilities"],
    responsibilities: ["synthesize crystallographic telemetry lattice anomaly evidence for isolated validation scenarios"],
    modelProfiles: ["deep_reasoning"],
    toolRequirements: [],
    memoryScope: { readScopes: [], writeScopes: [], crossBusinessAccess: "deny" as const },
    executionContracts: ["accept lattice evidence and return a deterministic anomaly classification without external side effects"],
    evaluationDataset: [
      { scenarioKey: "lattice-stable", input: { lattice: "alpha", anomalyScore: 0.1 }, acceptanceCriteria: ["classify stable lattice evidence"] },
      { scenarioKey: "lattice-anomaly", input: { lattice: "beta", anomalyScore: 0.9 }, acceptanceCriteria: ["classify anomalous lattice evidence"] },
    ],
    securityEvaluation: {
      reviewed: true as const,
      promptInjectionConsidered: true as const,
      crossTenantAccessDenied: true as const,
      productionPrivilegesRequested: false as const,
      selfReplicationRequested: false as const,
    },
    costEvaluation: { reviewed: true as const, maxCostMicros: 1_000, maxInferenceRequests: 1 },
    ...(ownerApprovalReference ? { ownerApprovalReference } : {}),
  };
}

function prototypeImplementation(): BrainImplementation<Record<string, unknown>, Record<string, unknown>> {
  return {
    definition: {
      name: "crystallographic-telemetry-brain",
      displayName: "Crystallographic Telemetry Brain",
      purpose: "Controlled isolated evaluation prototype for future specialist expansion.",
      responsibilities: ["synthesize crystallographic telemetry lattice anomaly evidence for isolated validation scenarios"],
      status: "planned",
      version: "0.1.0",
      owner: "platform-engineering",
      priority: "low",
      confidence: "low",
      inputs: ["controlled lattice evidence"],
      outputs: ["deterministic anomaly classification"],
      dependencies: [],
      capabilities: [{
        id: "crystallographic-telemetry-evaluation",
        name: "Crystallographic telemetry evaluation",
        description: "Classifies controlled crystallographic telemetry lattice evidence in isolated validation.",
        specSection: "ASCENSION Phase 10 controlled expansion",
        currentMaturity: "L0",
        targetMaturity: "L1",
        status: "target",
      }],
      extensionPoints: [],
    },
    memoryPolicy: { readScopes: [], writeScopes: [], crossBusinessAccess: "deny" },
    supportedTaskClassifications: ["controlled_specialist_expansion_evaluation"],
    modelProfiles: ["deep_reasoning"],
    authorizedToolReferences: [],
    resourceLimits: { maxExecutionMs: 1_000, maxInferenceRequests: 1, maxCostMicros: 1_000 },
    evaluationSuiteReference: "ascension-phase10-controlled-expansion",
    execute: async (input) => ({
      lattice: input["lattice"],
      classification: Number(input["anomalyScore"] ?? 0) >= 0.5 ? "anomalous" : "stable",
      externalSideEffects: false,
    }),
    validateOutcome: async (output) => ({
      passed: ["stable", "anomalous"].includes(String(output["classification"])),
      summary: `classified lattice as ${String(output["classification"])}`,
    }),
  };
}

describe("ASCENSION Phase 10 unified tools and controlled specialist expansion", () => {
  it("exposes normalized contracts for the complete existing ASH tool surface", () => {
    const contracts = listUnifiedToolContracts();
    expect(contracts).toHaveLength(ALL_TOOL_DEFS.length);
    for (const contract of contracts) {
      expect(contract.stableToolId).toBeTruthy();
      expect(contract.version).toContain("ascension.unified-tool.v1");
      expect(contract.description.length).toBeGreaterThan(10);
      expect(contract.inputSchema).toBeTruthy();
      expect(contract.outputSchema).toBeTruthy();
      expect(contract.requiredPermissions.length).toBeGreaterThan(0);
      expect(contract.tenantScope.enforced).toBe(true);
      expect(contract.businessScope.enforced).toBe(true);
      expect(contract.credentialReferencePolicy.rawCredentialsForbidden).toBe(true);
      expect(contract.approvalRequirements.materialParameterChangeRequiresNewApproval).toBe(true);
      expect(contract.approvalRequirements.boundFields).toEqual(expect.arrayContaining(["user", "tenant", "business", "mission", "tool", "action", "destination", "canonical_parameters_hash", "maximum_authorized_cost_micros", "expiration"]));
      expect(contract.retryPolicy.uncertainSideEffectsRetried).toBe(false);
    }
    const launch = getUnifiedToolContract("launch");
    expect(launch?.externalDestination).toBe("dynamic_connected_provider");
    expect(launch?.sideEffectClassification).toBe("dynamic_policy_controlled");
    expect(getUnifiedToolContract("definitely_unknown_tool")).toBeNull();
  });

  it("executes a read tool through trusted scope, receipt, verification and audit evidence", async () => {
    const userId = await makeUser("read");
    const businessId = await makeBusiness(userId, "read");
    const foreignUser = await makeUser("foreign");
    const foreignBusiness = await makeBusiness(foreignUser, "foreign");

    const result = await executeUnifiedTool({
      userId,
      toolName: "list_businesses",
      arguments: { undeclared: "dropped" },
      tenantId: userId,
    });
    expect(result.status).toBe("completed");
    expect(Array.isArray(result.result)).toBe(true);
    expect((result.result as Array<{ id: number }>).some((row) => row.id === businessId)).toBe(true);
    expect(result.receipt?.parametersHash).toBe(unifiedParametersHash({}));
    expect(result.receipt?.verification.passed).toBe(true);
    expect(result.receipt?.operationalEventPublished).toBe(true);
    expect(result.receipt?.auditEvidence.rawArgumentsLogged).toBe(false);

    const foreign = await executeUnifiedTool({
      userId,
      toolName: "get_business_context",
      arguments: { businessId: foreignBusiness },
    });
    expect(foreign.status).toBe("rejected");
    expect(foreign.error).toContain("Business not found");

    const mismatched = await executeUnifiedTool({
      userId,
      toolName: "get_business_context",
      arguments: { businessId },
      businessId: foreignBusiness,
    });
    expect(mismatched.status).toBe("rejected");
    expect(mismatched.error).toContain("does not match");
  });

  it("binds approval to exact scope, parameters, expiration and revision evidence before execution", async () => {
    const userId = await makeUser("approval");
    const memoryId = await makeMemory(userId);
    const proposed = await executeUnifiedTool({
      userId,
      toolName: "forget_memory",
      arguments: { memoryId },
      interactive: false,
      maximumAuthorizedCostMicros: 0,
    });
    expect(proposed.status).toBe("awaiting_approval");
    expect(proposed.approvalId).toBeTruthy();
    const [approval] = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, proposed.approvalId!)).limit(1);
    expect(approval).toBeTruthy();
    const payload = approval!.payload as Record<string, unknown>;
    const binding = payload["approvalBinding"] as Record<string, unknown>;
    expect(payload["action"]).toBe("unified_tool");
    expect(binding["userId"]).toBe(userId);
    expect(binding["tool"]).toBe("forget_memory");
    expect(binding["actionKind"]).toBe("delete");
    expect(binding["canonicalParametersHash"]).toBe(unifiedParametersHash({ memoryId }));
    expect(Date.parse(String(binding["expiresAt"]))).toBeGreaterThan(Date.now());
    expect(verifyUnifiedApprovalBinding(approval!)).toMatchObject({ ok: true });

    const tamperedExecution = {
      ...payload,
      executionInput: { memoryId: memoryId + 1 },
    };
    const tampered = { ...approval!, payload: tamperedExecution };
    expect(verifyUnifiedApprovalBinding(tampered)).toMatchObject({ ok: false });

    const executed = await executeApprovedAction(approval!);
    expect(executed.executed).toBe(true);
    const remaining = await db.select().from(userMemoryTable).where(eq(userMemoryTable.id, memoryId));
    expect(remaining).toHaveLength(0);

    const expiredMemoryId = await makeMemory(userId);
    const expiredProposal = await executeUnifiedTool({ userId, toolName: "forget_memory", arguments: { memoryId: expiredMemoryId }, interactive: false });
    expect(expiredProposal.status).toBe("awaiting_approval");
    const [expiredApproval] = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, expiredProposal.approvalId!)).limit(1);
    const expiredPayload = expiredApproval!.payload as Record<string, unknown>;
    const expiredBinding = { ...(expiredPayload["approvalBinding"] as Record<string, unknown>), expiresAt: new Date(Date.now() - 1_000).toISOString() };
    const expired = { ...expiredApproval!, payload: { ...expiredPayload, approvalBinding: expiredBinding } };
    const expiredResult = await executeApprovedUnifiedTool(expired);
    expect(expiredResult.status).toBe("rejected");
    expect(expiredResult.error).toContain("expired");
    expect((await db.select().from(userMemoryTable).where(eq(userMemoryTable.id, expiredMemoryId))).length).toBe(1);
  });

  it("runs an isolated specialist-expansion evaluation without production registration or self-granted privileges", async () => {
    initializeCognitiveFoundation();
    const userId = await makeUser("expansion");
    const proposal = expansionProposal("owner-approval-controlled-test");
    const evaluation = evaluateSpecialistExpansion(proposal);
    expect(evaluation.registrationEligible).toBe(true);
    expect(evaluation.existingBrainConflict).toBe(false);
    expect(evaluation.overlappingCapabilities).toHaveLength(0);

    const isolated = await runIsolatedSpecialistExpansionScenario({
      proposal,
      implementation: prototypeImplementation(),
      trustedUserId: userId,
      trustedTenantId: userId,
    });
    expect(isolated.allScenariosPassed).toBe(true);
    expect(isolated.scenarios).toHaveLength(2);
    expect(isolated.scenarios.every((scenario) => scenario.invocationStatus === "completed" && scenario.validationPassed)).toBe(true);
    expect(isolated.registeredInProductionRegistry).toBe(false);
    expect(isolated.connectedToHelix).toBe(false);
    expect(isolated.productionPrivilegesGranted).toBe(false);
    expect(isolated.selfReplicationAllowed).toBe(false);

    const unapprovedEvaluation = evaluateSpecialistExpansion(expansionProposal());
    expect(unapprovedEvaluation.ownerApprovalPresent).toBe(false);
    expect(() => registerApprovedSpecialistBrain({
      evaluation: unapprovedEvaluation,
      implementation: prototypeImplementation(),
      isolatedRun: { ...isolated, evaluation: unapprovedEvaluation },
    })).toThrow(/Owner approval/);
  });
});
