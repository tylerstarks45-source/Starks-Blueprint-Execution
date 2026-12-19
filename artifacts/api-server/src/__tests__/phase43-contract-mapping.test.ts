import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(process.cwd(), "..", "..");
const contract = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs/engineering/titan/phase43-capability-map.json"), "utf8"));

const requiredCapabilityKeys = [
  "capabilityId",
  "userFacingPurpose",
  "futurePages",
  "apiEndpoints",
  "permissions",
  "businessContext",
  "loadingStates",
  "emptyStates",
  "errorStates",
  "executionStatus",
  "progressEvents",
  "approvalRequirements",
  "cancellationSupport",
  "testEvidence",
  "recommendedFrontendIntegration",
  "ashExecutionPathway",
];

describe("Project TITAN Phase 43 contract mapping", () => {
  it("covers every resolved backend operation exactly once with complete frontend contract metadata", () => {
    expect(contract.phase).toBe(43);
    expect(contract.statistics.operations).toBeGreaterThan(1500);
    expect(contract.statistics.capabilities).toBe(contract.capabilities.length);
    expect(contract.openApi.coverage.after.missingScannedOperations).toBe(0);

    const endpointIds = new Set<string>();
    for (const capability of contract.capabilities) {
      for (const key of requiredCapabilityKeys) expect(capability, `${capability.capabilityId} missing ${key}`).toHaveProperty(key);
      expect(capability.loadingStates.length).toBeGreaterThan(0);
      expect(capability.emptyStates.length).toBeGreaterThan(0);
      expect(capability.errorStates.length).toBeGreaterThan(0);
      expect(capability.ashExecutionPathway.type).toMatch(/governed_ash_tool|owner_controlled_ash_pathway|ash_intelligence_pathway/);
      expect(capability.ashExecutionPathway.tool).toBeTruthy();
      if (capability.futurePages.length > 0) {
        expect(capability.recommendedFrontendIntegration).toContain(capability.futurePages[0]);
      } else {
        expect(capability.surface).toBe("public_website_or_account_shell");
        expect(capability.recommendedFrontendIntegration).toContain("public website");
      }
      for (const endpoint of capability.apiEndpoints) {
        expect(endpointIds.has(endpoint.endpointId), `duplicate endpoint ${endpoint.endpointId}`).toBe(false);
        endpointIds.add(endpoint.endpointId);
        expect(endpoint.method).toMatch(/GET|POST|PUT|PATCH|DELETE/);
        expect(endpoint.path).toMatch(/^\//);
        expect(endpoint.path).not.toContain("${");
        expect(endpoint.requestSchema).toHaveProperty("pathParameters");
        expect(endpoint.requestSchema).toHaveProperty("query");
        if (["POST", "PUT", "PATCH"].includes(endpoint.method)) expect(endpoint.requestSchema.body).toBeTruthy();
        expect(endpoint.responseSchema.successStatus).toBeGreaterThanOrEqual(200);
        expect(endpoint.responseSchema.successStatus).toBeLessThan(300);
        expect(endpoint.openApiCoverage).toBe("existing_or_generated");
      }
    }
    expect(endpointIds.size).toBe(contract.statistics.operations);
  });

  it("maps every required future page to backend and ASH execution pathways", () => {
    const pages = [
      "Main Dashboard",
      "Empire",
      "Individual Business Workspace",
      "Builder",
      "Universal Connections Hub",
      "ASH Device Control Center",
      "ASH Browser Intelligence",
      "Business Operations",
      "Financial Missions",
      "ASH Intelligence",
      "SGG Exchange",
      "Owner Administration",
    ];
    for (const page of pages) {
      expect(contract.futurePageArchitecture[page], page).toBeTruthy();
      expect(contract.futurePageArchitecture[page].capabilityIds.length, page).toBeGreaterThan(0);
    }
    expect(contract.preservation.publicWebsite).toContain("unchanged");
    expect(contract.preservation.dashboard).toContain("not rebuilt");
    expect(contract.preservation.ash).toContain("single existing ASH");
  });
});
