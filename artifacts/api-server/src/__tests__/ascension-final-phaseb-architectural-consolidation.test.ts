import path from "node:path";
import { describe, expect, it } from "vitest";
import { CANONICAL_CAPABILITY_SEED } from "../lib/canonical-capabilities/reconciliation-seed";
import {
  ARCHITECTURAL_CONSOLIDATION_CONTRACT_VERSION,
  CANONICAL_ARCHITECTURE_PLANES,
  canonicalIntegrationResponsibility,
  validateCanonicalIntegrationExecutionContract,
  verifyArchitecturalConsolidation,
} from "../lib/architectural-consolidation";

const repoRoot = path.resolve(process.cwd(), "..", "..");

describe("ASCENSION final Phase B architectural consolidation", () => {
  it("declares canonical ownership for all consolidated architecture planes", () => {
    expect(ARCHITECTURAL_CONSOLIDATION_CONTRACT_VERSION).toBe("ascension-final.architectural-consolidation/v1");
    expect(CANONICAL_ARCHITECTURE_PLANES.map((plane) => plane.id)).toEqual([
      "executable-planning",
      "memory-access",
      "external-integration",
      "asset-software-production",
      "durable-execution",
      "computer-browser-device-environment",
    ]);
    for (const plane of CANONICAL_ARCHITECTURE_PLANES) {
      expect(plane.authoritativeService.length).toBeGreaterThan(0);
      expect(plane.executableEntryPoint.length).toBeGreaterThan(0);
      expect(plane.preservedSpecializedLayers.length).toBeGreaterThan(0);
      expect(plane.prohibitedDuplicateBehavior.length).toBeGreaterThan(0);
    }
  });

  it("verifies consolidated consumers, preserved composition layers and the single durable job write path", () => {
    const result = verifyArchitecturalConsolidation(repoRoot);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it("keeps integration responsibilities distinct while applying shared governance contracts", () => {
    const expected = {
      known_connector: "connectors + provider-gateway",
      unfamiliar_platform: "ADAPT + universal-connections",
      generated_custom_adapter: "custom-integrations governed by universal-connections",
      governed_mcp: "mcp pinned/quarantined execution",
      composition: "universal-connections",
    } as const;
    for (const [plane, owner] of Object.entries(expected)) {
      const responsibility = canonicalIntegrationResponsibility(plane as keyof typeof expected);
      expect(responsibility.authoritativeOwner).toBe(owner);
      expect(responsibility.sharedContracts).toEqual(expect.arrayContaining([
        "ownership scope",
        "credential reference",
        "permission boundary",
        "lifecycle state",
        "health/status",
        "structured execution result",
        "sanitized audit/event evidence",
      ]));
    }
  });
  it("validates the shared integration execution contract and rejects credential-bearing evidence", () => {
    const now = new Date().toISOString();
    const base = {
      contractVersion: ARCHITECTURAL_CONSOLIDATION_CONTRACT_VERSION,
      integrationPlane: "known_connector",
      providerId: "connector:webhook",
      connectionId: "conn-controlled",
      operationId: "webhook:send",
      capabilityId: "backend-feature:connections-hub",
      ownerUserId: 1,
      businessId: 2,
      lifecycleState: "active",
      healthState: "healthy",
      credentialReference: { credentialId: "cred-ref-1", fingerprintSha256: "a".repeat(64), secretMaterialPresent: false },
      permissionScope: ["execute"],
      execution: { executionId: "exec-1", idempotencyKey: "idem-0001", status: "succeeded", startedAt: now, completedAt: now, costReservationId: null },
      evidence: { summary: "controlled fixture", events: [{ eventType: "executed", severity: "info", summary: "sanitized" }], providerResponseSecretFree: true },
    };
    expect(validateCanonicalIntegrationExecutionContract(base).execution.status).toBe("succeeded");
    expect(() => validateCanonicalIntegrationExecutionContract({
      ...base,
      evidence: { ...base.evidence, events: [{ eventType: "executed", severity: "info", summary: "bad", api_key: "redacted" }] },
    })).toThrow(/credential-shaped keys/);
  });

  it("registers the consolidation implementation in the canonical capability inventory", () => {
    expect(CANONICAL_CAPABILITY_SEED).toHaveLength(466);
    const row = CANONICAL_CAPABILITY_SEED.find((candidate) => candidate.canonicalId === "shared-infrastructure:canonical-architectural-consolidation");
    expect(row).toBeTruthy();
    expect(row?.authoritativeOwner).toBe("architectural-consolidation");
    expect(row?.implementationEntryPoints.length).toBeGreaterThan(0);
    expect(row?.controlledEvidence).toContain("ascension-final-phaseb-architectural-consolidation.test.ts");
  });

});
