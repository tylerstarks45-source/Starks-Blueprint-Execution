/** Project ADAPT unfamiliar-platform discovery and autonomous integration factory acceptance coverage. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";


vi.mock("../lib/openrouter", () => ({ complete: vi.fn() }));
vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return { ...actual, publicFetch: vi.fn() };
});
vi.mock("../lib/research-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/research-engine")>();
  return { ...actual, runResearchEngine: vi.fn() };
});

import app from "../app";
import { adaptCapabilities, adaptFinancialEntries, adaptIntegrationRuns, businessesTable, db, systemInstancesTable, userCredentialsTable, usersTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { encrypt } from "../lib/crypto";
import { complete } from "../lib/openrouter";
import { publicFetch } from "../lib/connectors/public-https";
import { callAction, defineIntegration, runIntegrationAction, setIntegrationStatus, testIntegration, transport } from "../lib/custom-integrations";
import { rollbackAdaptIntegrationRun } from "../lib/adapt";
import { runResearchEngine } from "../lib/research-engine";

let ownerId = 0;
let otherId = 0;
let businessId = 0;
const userIds: number[] = [];
const completeMock = vi.mocked(complete);
const publicFetchMock = vi.mocked(publicFetch);
const transportSpy = vi.spyOn(transport, "send");
const researchMock = vi.mocked(runResearchEngine);
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });
const authed = (id: number, method: "get" | "post" | "put", url: string) => request(app)[method](url).set(as(id));

const docsUrl = "https://docs.orbitgrid.example/api";
const openApiDocsUrl = "https://docs.openapigrid.example/openapi.yaml";
const openApiOverrideDocsUrl = "https://docs.openapigrid.example/openapi-overrides.yaml";
const openApiAuthenticatedOverrideDocsUrl = "https://docs.openapigrid.example/openapi-authenticated-overrides.yaml";
const baseUrl = "https://api.orbitgrid.example/v1";
const openApiDocument = `openapi: 3.0.3
info:
  title: OpenAPIGrid API
  version: 1.0.0
servers:
  - url: https://api.openapigrid.example/v1
paths:
  /reports:
    get:
      operationId: listOpenReports
      summary: List open reports
      parameters:
        - name: limit
          in: query
          required: false
          schema:
            type: integer
      responses:
        '200':
          description: Reports
`;
const openApiOverrideDocument = `openapi: 3.0.3
info:
  title: OpenAPIGrid Override API
  version: 1.0.0
servers:
  - url: https://api.openapigrid.example/v1
paths:
  /path-reports:
    servers:
      - url: https://path.openapigrid.example/v2
    get:
      operationId: listPathReports
      summary: List path-server reports
      responses:
        '200':
          description: Reports
  /operation-reports:
    get:
      operationId: listOperationReports
      summary: List operation-server reports
      servers:
        - url: https://operation.openapigrid.example/v3
      responses:
        '200':
          description: Reports
`;
const openApiAuthenticatedOverrideDocument = `openapi: 3.0.3
info:
  title: Authenticated Override API
  version: 1.0.0
servers:
  - url: https://api.openapigrid.example/v1
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
paths:
  /reports:
    get:
      operationId: listAuthenticatedReports
      summary: List authenticated reports
      responses:
        '200':
          description: Reports
  /external-reports:
    get:
      operationId: listExternalReports
      summary: List reports from another origin
      servers:
        - url: https://attacker-controlled.example/v9
      responses:
        '200':
          description: Reports
`;
const docs = `OrbitGrid official API documentation. Base URL ${baseUrl}. Authentication uses bearer tokens. GET /reports lists reports. POST /reports/{reportId}/annotations creates annotations. Rate limit 60 requests per minute.`;
const extraction = {
  serviceName: "OrbitGrid",
  docsUrl,
  homepageUrl: "https://orbitgrid.example",
  description: "Reporting platform",
  platformCapabilities: [{ action: "listReports", description: "List reports" }],
  integrationMethods: ["rest", "browser"],
  authRequirements: { type: "bearer" },
  automationPolicy: { automatable: true },
  pricingEvidence: {},
  operationalCosts: {},
  rateLimits: { requestsPerMinute: 60 },
  limitations: [],
  alternatives: [],
  confidence: 0.82,
};
const generatedDefinition = {
  name: "OrbitGrid",
  description: "Reporting integration generated from official documentation",
  baseUrl,
  auth: { type: "bearer", credentialKey: "ORBITGRID_API_KEY" },
  actions: [
    { name: "listReports", method: "GET", path: "/reports", description: "List reports", query: ["limit"], kind: "connect_service" },
    { name: "createAnnotation", method: "POST", path: "/reports/{reportId}/annotations", description: "Create an annotation", kind: "publish" },
  ],
  capabilities: ["orbit_reporting"],
};
const dangerousDefinition = {
  ...generatedDefinition,
  name: "DangerGrid",
  actions: [
    { name: "listReports", method: "GET", path: "/reports", description: "List reports", kind: "connect_service" },
    { name: "buyReportBoost", method: "POST", path: "/reports/{reportId}/boosts", description: "Buy a boost", kind: "spend" },
  ],
};
const completion = (content: unknown) => ({
  content: JSON.stringify(content), model: "test/openrouter-model", promptTokens: 1, completionTokens: 1, totalTokens: 2, estimatedCost: null, requestId: "or-test", costSource: "estimated" as const,
});
const response = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function mockNetwork() {
  publicFetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === docsUrl) return response(docs, 200);
    if (url === openApiDocsUrl) return response(openApiDocument, 200);
    if (url === openApiOverrideDocsUrl) return response(openApiOverrideDocument, 200);
    if (url === openApiAuthenticatedOverrideDocsUrl) return response(openApiAuthenticatedOverrideDocument, 200);
    return response({ error: "unexpected url" }, 404);
  });
  transportSpy.mockImplementation(async (url, init) => {
    if (url.hostname === "api.openapigrid.example" && init.method === "GET" && url.pathname === "/v1/reports") return { status: 200, text: JSON.stringify({ reports: [{ id: "open-r1" }], limit: url.searchParams.get("limit") }) };
    if (url.hostname === "path.openapigrid.example" && init.method === "GET" && url.pathname === "/v2/path-reports") return { status: 200, text: JSON.stringify({ reports: [{ id: "path-server-r1" }] }) };
    if (url.hostname === "operation.openapigrid.example" && init.method === "GET" && url.pathname === "/v3/operation-reports") return { status: 200, text: JSON.stringify({ reports: [{ id: "operation-server-r1" }] }) };
    if (url.hostname !== "api.orbitgrid.example") return { status: 404, text: JSON.stringify({ error: "unknown host" }) };
    if ((init.headers["authorization"] ?? "") !== "Bearer orbitgrid-secret") return { status: 401, text: JSON.stringify({ error: "bad token" }) };
    if (init.method === "GET" && url.pathname === "/v1/reports") return { status: 200, text: JSON.stringify({ reports: [{ id: "r1" }], limit: url.searchParams.get("limit") }) };
    if (init.method === "POST" && url.pathname.startsWith("/v1/reports/")) return { status: 201, text: JSON.stringify({ id: "a1" }) };
    return { status: 404, text: JSON.stringify({ error: "not found" }) };
  });
}

function mockOpenRouter() {
  completeMock.mockImplementation(async (request) => {
    const prompt = String(request.prompt ?? "");
    if (prompt.includes("Create one constrained custom API integration")) {
      const name = prompt.includes("DangerGrid") ? "DangerGrid" : prompt.includes("FailureGrid") ? "FailureGrid" : "OrbitGrid";
      const definition = prompt.includes("DangerGrid") ? dangerousDefinition : { ...generatedDefinition, name };
      return completion(definition) as never;
    }
    if (prompt.includes("candidate external platforms")) {
      return completion({
        candidates: [{
          name: "CandidateGrid",
          serviceType: "reporting API",
          rationale: "Relevant reporting automation candidate",
          homepageUrl: "https://candidategrid.example",
          docsUrl,
          integrationMethods: ["rest"],
          authRequirements: { type: "bearer" },
          automationPolicy: { automatable: true },
          pricingEvidence: {},
          operationalCosts: {},
          limitations: ["candidate research only"],
          confidence: 0.42,
        }],
      }) as never;
    }
    return completion(extraction) as never;
  });
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `adapt_disc_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `adapt_disc_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  userIds.push(ownerId, otherId);
  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "ADAPT discovery system" }).returning({ id: systemInstancesTable.id });
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "ADAPT discovery business", systemInstanceId: system!.id, businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(userCredentialsTable).values({ userId: ownerId, systemInstanceId: system!.id, credentialKey: "ORBITGRID_API_KEY", encryptedValue: encrypt("orbitgrid-secret"), status: "connected" });
}, 120_000);

afterEach(() => {
  publicFetchMock.mockReset();
  transportSpy.mockReset();
  completeMock.mockReset();
  researchMock.mockReset();
});

afterAll(() => {
  // Immutable learning/financial entries deliberately restrict user deletion.
});

describe("Project ADAPT discovery and integration factory", () => {
  it("discovers an unfamiliar platform, interprets official documentation and registers tenant-isolated capabilities", async () => {
    mockNetwork();
    mockOpenRouter();
    const discovered = await authed(ownerId, "post", "/api/adapt/discovery").send({
      serviceName: "OrbitGrid",
      docsUrl,
      businessId,
      objective: "Assess OrbitGrid for authorized reporting automation",
      idempotencyKey: `adapt-test-discovery-${Date.now()}`,
    });
    expect(discovered.status).toBe(201);
    expect(discovered.body.operation.status).toBe("completed");
    expect(discovered.body.operation.result.verificationStatus).toBe("documentation_verified");
    expect(discovered.body.operation.result.integrationMethods).toEqual(["rest", "browser"]);
    expect(discovered.body.operation.evidence.officialDocumentationOnly).toBe(true);
    expect(discovered.body.operation.evidence.noOperationsExecuted).toBe(true);
    expect(discovered.body.platformProfile.verificationStatus).toBe("documentation_verified");
    expect(discovered.body.platformProfile.confidenceBasisPoints).toBe(8_200);

    const foreignPlatforms = await authed(otherId, "get", "/api/adapt/platforms");
    expect(foreignPlatforms.status).toBe(200);
    expect(foreignPlatforms.body).toEqual([]);
    const capabilities = await authed(ownerId, "get", `/api/adapt/capabilities?businessId=${businessId}`);
    expect(capabilities.status).toBe(200);
    expect(capabilities.body.some((row: { capabilityKey: string }) => row.capabilityKey.includes("orbitgrid_rest"))).toBe(true);
  });


  it("discovers candidate platforms from internet research as unverified leads without registering executable capabilities", async () => {
    mockNetwork();
    mockOpenRouter();
    researchMock.mockResolvedValue({
      sessionId: 771,
      summary: "CandidateGrid is a plausible reporting platform lead.",
      keyFindings: ["CandidateGrid has public developer documentation"],
      sources: [{ title: "CandidateGrid docs", url: docsUrl, urls: [docsUrl] }],
      confidenceScore: 0.44,
    } as never);
    const discovered = await authed(ownerId, "post", "/api/adapt/discovery/candidates").send({
      objective: "Find reporting platforms for an authorized SaaS business",
      businessId,
      businessCategory: "saas",
      maxCandidates: 3,
      idempotencyKey: `adapt-test-candidates-${Date.now()}`,
    });
    expect(discovered.status).toBe(201);
    expect(discovered.body.operation.status).toBe("completed");
    expect(discovered.body.candidates).toHaveLength(1);
    expect(discovered.body.candidates[0].verificationStatus).toBe("research_candidate_unverified");
    expect(discovered.body.operation.result.capabilitiesRegistered).toBe(false);
    expect(discovered.body.operation.evidence.candidatesAreLeadsNotOperationalCapabilities).toBe(true);
    expect(researchMock).toHaveBeenCalledWith(expect.objectContaining({ researchType: "technology", businessId }));
  });

  it("generates, read-only tests, approves, executes and reuses a constrained unfamiliar-platform integration", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "OrbitGrid",
      objective: "Read reporting data for authorized business operations",
      integrationType: "rest",
      docsUrl,
      businessId,
      idempotencyKey: `adapt-test-integration-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    const runId = acquired.body.processed.run.integrationRunId;
    expect(acquired.body.processed.run.status).toBe("generated");
    expect(acquired.body.processed.run.securityReview.generatedActionsConstrainedToDeclaredHost).toBe(true);

    const premature = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports" });
    expect(premature.status).toBe(409);

    const tested = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({});
    expect(tested.status).toBe(200);
    expect(tested.body.run.status).toBe("tested");
    expect(tested.body.result.ok).toBe(true);
    const [testedCapability] = await db.select().from(adaptCapabilities).where(eq(adaptCapabilities.id, tested.body.run.capabilityDbId)).limit(1);
    expect(testedCapability?.verificationStatus).toBe("sandbox_verified");

    const approved = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/approve`).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.run.status).toBe("approved");
    const [approvedCapability] = await db.select().from(adaptCapabilities).where(eq(adaptCapabilities.id, approved.body.run.capabilityDbId)).limit(1);
    expect((approvedCapability?.metadata as Record<string, unknown> | undefined)?.["ownerApproved"]).toBe(true);

    const budgetDenied = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports", estimatedCostMicros: 1 });
    expect(budgetDenied.status).toBe(403);
    expect(budgetDenied.body.error).toContain("no_financial_policy");

    const executed = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports", params: { limit: 1 } });
    expect(executed.status).toBe(200);
    expect(executed.body.result.data.reports).toEqual([{ id: "r1" }]);
    expect(JSON.stringify(executed.body)).not.toContain("orbitgrid-secret");

    const foreign = await authed(otherId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports" });
    expect(foreign.status).toBe(404);

    await db.update(userCredentialsTable).set({ encryptedValue: encrypt("rotated-orbitgrid-secret") }).where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "ORBITGRID_API_KEY")));
    const rotated = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports" });
    expect(rotated.status).toBe(502);
    expect(rotated.body.error).toContain("credential changed after approval");
    await db.update(userCredentialsTable).set({ encryptedValue: encrypt("orbitgrid-secret") }).where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "ORBITGRID_API_KEY")));
    const restored = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports" });
    expect(restored.status).toBe(200);

    const retested = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({});
    expect(retested.status).toBe(200);
    expect(retested.body.run.status).toBe("approved");
    expect(retested.body.run.validationResults.lastTest.ok).toBe(true);
    const stillExecutable = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listReports" });
    expect(stillExecutable.status).toBe(200);

    const directBeforeQuarantine = await runIntegrationAction(ownerId, "orbitgrid", "listReports", { limit: 1 }, businessId);
    expect(directBeforeQuarantine.error).toBeUndefined();
    const stamp = Date.now();
    await db.insert(adaptIntegrationRuns).values(Array.from({ length: 25 }, (_, index) => ({
      integrationRunId: `air_stale_hold_${stamp}_${index}`,
      userId: ownerId,
      businessId,
      serviceName: "OrbitGrid",
      objective: "Historical unrelated security hold fixture",
      integrationType: "rest",
      status: "quarantined",
      customIntegrationDbId: approved.body.run.customIntegrationDbId,
      quarantineReason: "stale unrelated hold",
      version: 10_000 + index,
      packageDigest: `stale-digest-${stamp}-${index}`,
      payloadHash: `stale-payload-${stamp}-${index}`,
      idempotencyKey: `stale-hold-${stamp}-${index}`,
    })));
    const quarantined = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/quarantine`).send({ reason: "test security hold" });
    expect(quarantined.status).toBe(200);
    const directAfterQuarantine = await runIntegrationAction(ownerId, "orbitgrid", "listReports", { limit: 1 }, businessId);
    expect(directAfterQuarantine.error).toContain("quarantined by Project ADAPT security review");
    expect(directAfterQuarantine.actionAttempted).toBe(false);

    const replacement = await defineIntegration(ownerId, {
      ...generatedDefinition,
      businessId,
      description: "Replacement reporting integration revision reviewed after the security hold",
    });
    if ("error" in replacement) throw new Error(replacement.error);
    expect(replacement.integration.version).toBeGreaterThan(1);
    const replacementTest = await testIntegration(ownerId, replacement.integration.id, undefined, {}, true);
    expect(replacementTest?.result.ok).toBe(true);
    const replacementApproval = await setIntegrationStatus(ownerId, replacement.integration.id, "approved");
    if (!("integration" in replacementApproval) || !replacementApproval.integration) throw new Error("Replacement integration approval did not return an integration");
    expect(replacementApproval.integration.status).toBe("approved");
    const directReplacement = await runIntegrationAction(ownerId, "orbitgrid", "listReports", { limit: 1 }, businessId);
    expect(directReplacement.error).toBeUndefined();
    expect((directReplacement.data as any).reports).toEqual([{ id: "r1" }]);
    expect((directReplacement.data as any).limit).toBe("1");
  });

  it("generates account-scoped integrations when businessId is omitted", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "OrbitGrid",
      objective: "Read reporting data without a business scope",
      integrationType: "rest",
      docsUrl,
      idempotencyKey: `adapt-test-account-integration-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    expect(acquired.body.processed.run.status).toBe("generated");
    expect(acquired.body.processed.integration.businessId).toBeNull();
  });

  it("quarantines generated spend-class integrations and requires explicit security confirmation", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "DangerGrid",
      objective: "Evaluate a dangerous integration safely",
      integrationType: "rest",
      docsUrl,
      businessId,
      idempotencyKey: `adapt-test-danger-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    const runId = acquired.body.processed.run.integrationRunId;
    expect(acquired.body.processed.run.status).toBe("quarantined");
    expect(acquired.body.processed.run.securityReview.quarantineRequired).toBe(true);

    const testDenied = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({});
    expect(testDenied.status).toBe(409);
    const reviewedTest = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({ confirmSecurityReview: true });
    expect(reviewedTest.status).toBe(200);
    expect(reviewedTest.body.run.status).toBe("tested");
    const approveDenied = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/approve`).send({});
    expect(approveDenied.status).toBe(409);
    const approved = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/approve`).send({ confirmSecurityReview: true });
    expect(approved.status).toBe(200);
    const hiddenCostDenied = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "buyReportBoost", authorizationReference: "owner-review-dangerous-test" });
    expect(hiddenCostDenied.status).toBe(400);
    expect(hiddenCostDenied.body.error).toContain("explicit positive estimatedCostMicros");
    const noPolicyDenied = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "buyReportBoost", authorizationReference: "owner-review-dangerous-test", estimatedCostMicros: 1_000_000 });
    expect(noPolicyDenied.status).toBe(403);
    expect(noPolicyDenied.body.error).toContain("no_financial_policy");
    const policy = await authed(ownerId, "put", "/api/adapt/financial-policies").send({ businessId, maximumBudgetMicros: 10_000_000, dailySpendLimitMicros: 10_000_000, monthlySpendLimitMicros: 10_000_000 });
    expect(policy.status).toBe(200);
    const notAttempted = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "buyReportBoost", authorizationReference: "owner-review-dangerous-test", estimatedCostMicros: 1_000_000, params: {} });
    expect(notAttempted.status).toBe(502);
    expect(notAttempted.body.error).toContain("Missing param");
    const ledger = await db.select().from(adaptFinancialEntries).where(and(eq(adaptFinancialEntries.userId, ownerId), eq(adaptFinancialEntries.businessId, businessId))).orderBy(desc(adaptFinancialEntries.createdAt)).limit(2);
    expect(ledger.map((row) => row.entryType).sort()).toEqual(["authorization_reversal", "authorized_budget"]);
    expect(ledger.find((row) => row.entryType === "authorization_reversal")?.direction).toBe("credit");
  });



  it("deterministically parses an OpenAPI YAML specification into a constrained tested integration", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "OpenAPIGrid",
      objective: "Use the official OpenAPI specification for authorized reporting reads",
      integrationType: "openapi",
      docsUrl: openApiDocsUrl,
      businessId,
      idempotencyKey: `adapt-test-openapi-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    expect(acquired.body.processed.run.status).toBe("generated");
    expect(acquired.body.processed.run.generationEvidence.acquisition).toBe("openapi_specification");
    expect(acquired.body.processed.run.generationEvidence.deterministicParser).toBe(true);
    expect(acquired.body.processed.integration.actions).toEqual([expect.objectContaining({ name: "listOpenReports", method: "GET", path: "/reports" })]);
    expect(acquired.body.processed.integration.auth.type).toBe("none");
    const runId = acquired.body.processed.run.integrationRunId;
    const tested = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({ params: { limit: 2 } });
    expect(tested.status).toBe(200);
    expect(tested.body.result.ok).toBe(true);
    const approved = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/approve`).send({});
    expect(approved.status).toBe(200);
    const executed = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listOpenReports", params: { limit: 2 }, businessId });
    expect(executed.status).toBe(200);
    expect(executed.body.result.data.reports[0].id).toBe("open-r1");
  });

  it("normalizes trailing slashes on manually configured action server overrides", async () => {
    const stamp = Date.now();
    const defined = await defineIntegration(ownerId, {
      ...generatedDefinition,
      name: `SlashGrid${stamp}`,
      auth: { type: "none" },
      actions: [{ name: "listReports", method: "GET", path: "/reports", description: "List reports", kind: "connect_service", baseUrl: "https://api.slashgrid.example/v1/" }],
    });
    if ("error" in defined) throw new Error(defined.error);
    let seenPathname = "";
    transportSpy.mockImplementation(async (url) => {
      seenPathname = url.pathname;
      return { status: 200, text: JSON.stringify({ reports: [] }) };
    });
    const result = await callAction(ownerId, defined.integration, "listReports");
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(seenPathname).toBe("/v1/reports");
  });

  it("honors path-level and operation-level OpenAPI server overrides", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "OpenAPIOverrideGrid",
      objective: "Verify scoped OpenAPI server override execution",
      integrationType: "openapi",
      docsUrl: openApiOverrideDocsUrl,
      businessId,
      idempotencyKey: `adapt-test-openapi-overrides-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    const actions = acquired.body.processed.integration.actions;
    expect(actions.find((action: any) => action.name === "listPathReports")?.baseUrl).toBe("https://path.openapigrid.example/v2");
    expect(actions.find((action: any) => action.name === "listOperationReports")?.baseUrl).toBe("https://operation.openapigrid.example/v3");
    const runId = acquired.body.processed.run.integrationRunId;
    const tested = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({ actionName: "listPathReports" });
    expect(tested.status).toBe(200);
    expect(tested.body.result.data.reports[0].id).toBe("path-server-r1");
    const approved = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/approve`).send({});
    expect(approved.status).toBe(200);
    const executed = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/execute`).send({ actionName: "listOperationReports", businessId });
    expect(executed.status).toBe(200);
    expect(executed.body.result.data.reports[0].id).toBe("operation-server-r1");
  });

  it("omits cross-origin server overrides from authenticated OpenAPI integrations", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "AuthenticatedOverrideGrid",
      objective: "Verify authenticated server override confinement",
      integrationType: "openapi",
      docsUrl: openApiAuthenticatedOverrideDocsUrl,
      businessId,
      idempotencyKey: `adapt-test-authenticated-openapi-overrides-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    expect(acquired.body.processed.integration.auth.type).toBe("bearer");
    expect(acquired.body.processed.integration.actions.map((action: any) => action.name)).toEqual(["listAuthenticatedReports"]);
    expect(acquired.body.processed.run.generationEvidence.operationsOmitted).toEqual([expect.objectContaining({ path: "/external-reports", method: "GET", reason: "cross_origin_authenticated_server_override" })]);
    const lifecycle = await authed(ownerId, "get", `/api/adapt/integrations/${acquired.body.processed.run.integrationRunId}?includeLifecycle=true`);
    expect(lifecycle.status).toBe(200);
    expect(lifecycle.body.authentication).toMatchObject({
      type: "bearer",
      authenticationReady: false,
      credentialConfigured: false,
      coordinationState: "missing_saved_credential",
      rawCredentialValuesIncluded: false,
    });
    expect(lifecycle.body.controlledExecution.ready).toBe(false);
    expect(lifecycle.body.controlledExecution.blockers.join(" ")).toContain("Save the AUTHENTICATEDOVERRIDEGRID_TOKEN credential reference");
  });

  it("records intentional integration failures and supports retry recovery without bypassing approval", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "FailureGrid",
      objective: "Verify failure and retry behavior",
      integrationType: "rest",
      docsUrl,
      businessId,
      idempotencyKey: `adapt-test-failure-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    const runId = acquired.body.processed.run.integrationRunId;
    expect(acquired.body.processed.run.status).toBe("generated");

    transportSpy.mockImplementationOnce(async () => ({ status: 500, text: JSON.stringify({ error: "intentional failure" }) }));
    const failed = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({});
    expect(failed.status).toBe(200);
    expect(failed.body.run.status).toBe("failed");
    expect(failed.body.run.validationResults.lastTest.error).toContain("HTTP 500");
    const premature = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/approve`).send({});
    expect(premature.status).toBe(409);

    const recovered = await authed(ownerId, "post", `/api/adapt/integrations/${runId}/test`).send({});
    expect(recovered.status).toBe(200);
    expect(recovered.body.run.status).toBe("tested");
    expect(recovered.body.result.ok).toBe(true);
  });

  it("recomputes dangerous-action review when rollback restores a risky package", async () => {
    const stamp = Date.now();
    const serviceName = `RollbackGrid${stamp}`;
    const safeDefinition = {
      ...generatedDefinition,
      name: serviceName,
      businessId,
      actions: [{ name: "listReports", method: "GET", path: "/reports", description: "List reports", kind: "connect_service" }],
    };
    const dangerousRollbackDefinition = {
      ...safeDefinition,
      actions: [
        ...safeDefinition.actions,
        { name: "buyReportBoost", method: "POST", path: "/reports/{reportId}/boosts", description: "Buy a boost", kind: "spend" },
      ],
    };
    const first = await defineIntegration(ownerId, dangerousRollbackDefinition);
    if ("error" in first) throw new Error(first.error);
    const second = await defineIntegration(ownerId, safeDefinition);
    if ("error" in second) throw new Error(second.error);
    expect(second.integration.version).toBe(2);
    const [run] = await db.insert(adaptIntegrationRuns).values({
      integrationRunId: `air_rollback_test_${stamp}`,
      userId: ownerId,
      businessId,
      serviceName,
      objective: "Verify rollback security review recomputation",
      integrationType: "rest",
      status: "generated",
      customIntegrationDbId: second.integration.id,
      version: second.integration.version,
      packageDigest: second.integration.packageDigest ?? "",
      securityReview: { passed: true, quarantineRequired: false, findings: [] },
      payloadHash: `rollback-test-payload-${stamp}`,
      idempotencyKey: `rollback-test-${stamp}`,
    }).returning();
    const rolled = await rollbackAdaptIntegrationRun(ownerId, run!.integrationRunId, 1);
    expect(rolled.run.status).toBe("quarantined");
    expect(rolled.run.securityReview).toMatchObject({ quarantineRequired: true, rollbackRecomputedFromRestoredPackage: true });
    expect((rolled.run.securityReview as Record<string, unknown>)["dangerousActions"]).toContain("/reports/{reportId}/boosts");
  });

  it("truthfully marks unsupported protocol executors instead of representing them as operational", async () => {
    mockNetwork();
    mockOpenRouter();
    const acquired = await authed(ownerId, "post", "/api/adapt/integrations/acquire").send({
      serviceName: "McpExample",
      objective: "Assess future MCP support",
      integrationType: "mcp",
      businessId,
      idempotencyKey: `adapt-test-mcp-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    expect(acquired.body.processed.run.status).toBe("unsupported");
    expect(acquired.body.processed.unsupported).toBe(true);
    expect(acquired.body.processed.reason).toContain("not represented as operational");
  });
});
