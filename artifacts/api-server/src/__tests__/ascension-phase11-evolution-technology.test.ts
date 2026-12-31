import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { usersTable, db } from "@workspace/db";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import {
  technologyEvolutionBrainImplementation,
  type TechnologyEvolutionOutput,
} from "../lib/cognitive-foundation/engineering-brain-implementations";
import {
  ASCENSION_TECHNOLOGY_EVALUATIONS,
  getAscensionTechnologyEvaluation,
  summarizeAscensionTechnologyInventory,
} from "../lib/technology-evolution/ascension-technology-inventory";
import { TECHNOLOGY_CATALOG } from "../lib/global-technology/gti-discovery-engine";
import { assessCompatibility } from "../lib/global-technology/gti-compatibility-engine";

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase11-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function invokeTechnologyBrain(input: {
  userId: number;
  candidateKeys: string[];
  inventoryEvaluation?: "ascension22";
}, trustedUserId = input.userId) {
  const implementation = technologyEvolutionBrainImplementation();
  return invokeBrain(implementation, {
    operation: "evaluate_technology_candidates",
    userId: input.userId,
    capabilityGap: "Evaluate the complete ASCENSION technology inventory without duplicating existing governed capabilities.",
    existingSystemKeys: ["helix-orchestration", "memory-engine", "unified-tool-execution"],
    candidateKeys: input.candidateKeys,
    ...(input.inventoryEvaluation ? { inventoryEvaluation: input.inventoryEvaluation } : {}),
  }, {
    task: {
      taskId: randomUUID(),
      tenantId: trustedUserId,
      userId: trustedUserId,
      assignedBrainId: implementation.definition.name,
      taskClassification: input.inventoryEvaluation ? "ascension-technology-inventory-evaluation" : "technology-candidate-evaluation",
      objective: "Phase 11 controlled EVOLUTION technology evaluation",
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
    trustedUserId,
    trustedTenantId: trustedUserId,
  });
}

describe("ASCENSION Phase 11 EVOLUTION technology integration", () => {
  it("contains exactly the verified 22-technology inventory with complete evaluation evidence", () => {
    initializeCognitiveFoundation();
    expect(ASCENSION_TECHNOLOGY_EVALUATIONS).toHaveLength(22);
    expect(ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => row.ordinal)).toEqual(Array.from({ length: 22 }, (_, index) => index + 1));
    expect(ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => row.key)).toEqual([
      "langgraph", "browser-use", "playwright", "firecrawl", "crawl4ai", "letta", "mem0", "qdrant", "pgvector", "dspy", "pydantic-ai", "agentscope", "openhands", "mini-swe-agent", "elizaos", "coinbase-agentkit", "mcp", "temporal", "n8n", "flowise", "rerun", "arize-phoenix",
    ]);

    const requiredTextFields = [
      "actualPurpose", "candidateSupportedFunctionality", "existingSggOverlap", "sggCurrentSupport", "openRouterCompatibility",
      "languageRuntimeCompatibility", "licensing", "maintenance", "security", "resourceRequirements", "deploymentRequirements",
      "decisionRationale", "reviewedArchitectureDecision",
    ] as const;
    for (const row of ASCENSION_TECHNOLOGY_EVALUATIONS) {
      for (const field of requiredTextFields) expect(row[field].length, `${row.key}.${field}`).toBeGreaterThan(20);
      expect(row.relevantCapabilityGaps.length, `${row.key}.relevantCapabilityGaps`).toBeGreaterThan(0);
      expect(row.evidenceSourceUrls.length, `${row.key}.evidenceSourceUrls`).toBeGreaterThan(0);
      expect(row.existingEvidencePaths.length, `${row.key}.existingEvidencePaths`).toBeGreaterThan(0);
      expect(row.benchmarkResults.measuredExternalPerformance).toBe(false);
      expect(row.benchmarkResults.compositeScore).toBeGreaterThan(0);
      expect(row.benchmarkResults.compositeScore).toBeLessThanOrEqual(1);
      expect(row.ownerApprovalRequiredBeforeExternalAdoption).toBe(true);
      expect(row.autonomousInstallationPermitted).toBe(false);
    }
  });

  it("records reviewed non-duplicating adoption decisions for beneficial capabilities", () => {
    const summary = summarizeAscensionTechnologyInventory();
    expect(summary.completeInventory).toBe(true);
    expect(summary.externalInstallationsPerformed).toBe(0);
    expect(summary.openRouterBypassed).toBe(false);
    expect(summary.alreadyIntegratedKeys).toEqual(["playwright"]);
    expect(summary.deferredKeys).toEqual(expect.arrayContaining(["pgvector", "mcp", "temporal", "rerun"]));
    expect(summary.ownerReviewKeys).toEqual(expect.arrayContaining(["coinbase-agentkit", "arize-phoenix"]));
    expect(summary.rejectedKeys).toEqual(expect.arrayContaining(["firecrawl", "crawl4ai", "qdrant"]));
    expect(summary.internalPatternKeys).toEqual(expect.arrayContaining(["langgraph", "browser-use", "letta", "mem0", "dspy", "pydantic-ai", "agentscope", "openhands", "mini-swe-agent", "elizaos", "n8n", "flowise"]));
    expect(summary.duplicationPreventedCount).toBeGreaterThanOrEqual(15);
    expect(summary.verifiedImprovements.length).toBeGreaterThanOrEqual(4);

    expect(getAscensionTechnologyEvaluation("pgvector")?.decisionRationale).toContain("embedding pipeline");
    expect(getAscensionTechnologyEvaluation("pgvector")?.sggCurrentSupport).toContain("No pgvector memory index is active");
    const catalogPgvector = TECHNOLOGY_CATALOG.find((row) => row.key === "pgvector:extension");
    expect(catalogPgvector?.description).toContain("not currently active");
    const pgvectorCompatibility = catalogPgvector ? assessCompatibility(catalogPgvector) : null;
    expect(pgvectorCompatibility?.compatibilityLevel).toBe("partial");
    expect(pgvectorCompatibility?.blockers).toContain("No approved embedding pipeline");
    expect(getAscensionTechnologyEvaluation("temporal")?.reviewedArchitectureDecision).toContain("Phase 16");
    expect(getAscensionTechnologyEvaluation("mcp")?.reviewedArchitectureDecision).toContain("Phase 13");
  });

  it("executes the complete inventory through the governed Technology Evolution Brain without inference or installation", async () => {
    initializeCognitiveFoundation();
    const userId = await makeUser("inventory");
    const result = await invokeTechnologyBrain({
      userId,
      candidateKeys: ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => row.key),
      inventoryEvaluation: "ascension22",
    });
    expect(result.status, result.error?.message).toBe("completed");
    const output = result.output as TechnologyEvolutionOutput;
    expect(output.evaluatedCandidates).toBe(22);
    expect(output.duplicationRejected).toBe(true);
    expect(output.autonomousInstallationPerformed).toBe(false);
    expect(output.ownerApprovalRequiredForAdoption).toBe(true);
    expect(output.ascensionInventory?.completeInventory).toBe(true);
    expect(output.ascensionInventory?.externalInstallationsPerformed).toBe(0);
    expect(output.ascensionInventory?.openRouterBypassed).toBe(false);
    expect(output.technologyDecisions).toHaveLength(22);
    expect(output.technologyInventoryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(output.evidence.every((row) => row.compositeScore > 0 && row.securityPostureScore > 0)).toBe(true);
  });

  it("rejects incomplete inventory evaluation and forged trusted scope before execution", async () => {
    initializeCognitiveFoundation();
    const userId = await makeUser("incomplete");
    const incomplete = await invokeTechnologyBrain({
      userId,
      candidateKeys: ASCENSION_TECHNOLOGY_EVALUATIONS.slice(0, 21).map((row) => row.key),
      inventoryEvaluation: "ascension22",
    });
    expect(incomplete.status).toBe("failed");
    expect(incomplete.error?.message).toContain("exactly the 22 verified candidate keys");

    const otherUserId = await makeUser("forged");
    const forged = await invokeTechnologyBrain({
      userId: otherUserId,
      candidateKeys: ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => row.key),
      inventoryEvaluation: "ascension22",
    }, userId);
    expect(forged.status).toBe("failed");
    expect(forged.error?.message).toContain("input user scope");
  });

  it("verifies no external candidate runtime or dependency was added", () => {
    const apiPackage = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const dependencyNames = new Set([...Object.keys(apiPackage.dependencies ?? {}), ...Object.keys(apiPackage.devDependencies ?? {})]);
    expect(dependencyNames.has("playwright")).toBe(true);
    for (const prohibited of ["langgraph", "browser-use", "firecrawl", "crawl4ai", "letta", "mem0", "qdrant", "dspy", "pydantic-ai", "agentscope", "openhands", "mini-swe-agent", "elizaos", "@coinbase/agentkit", "@modelcontextprotocol/sdk", "@temporalio/workflow", "n8n", "flowise", "rerun", "@arizeai/phoenix"]) {
      expect(dependencyNames.has(prohibited), `${prohibited} must not be installed in Phase 11`).toBe(false);
    }

    for (const row of ASCENSION_TECHNOLOGY_EVALUATIONS) {
      for (const evidencePath of row.existingEvidencePaths) {
        const candidates = [
          evidencePath,
          `../../${evidencePath}`,
          `../../../${evidencePath}`,
        ];
        expect(candidates.some((candidate) => existsSync(candidate)), `${row.key} evidence path ${evidencePath}`).toBe(true);
      }
    }
  });
});
