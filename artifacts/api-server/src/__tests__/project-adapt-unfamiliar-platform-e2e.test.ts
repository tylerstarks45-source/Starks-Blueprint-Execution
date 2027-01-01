/** Project ADAPT unfamiliar-platform end-to-end fixture: discovery, documentation interpretation,
 * constrained generation, read-only testing, explicit approval, verified execution and reuse. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq } from "drizzle-orm";

vi.mock("../lib/openrouter", () => ({ complete: vi.fn() }));
vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return { ...actual, publicFetch: vi.fn() };
});

import app from "../app";
import { businessesTable, db, systemInstancesTable, userCredentialsTable, usersTable } from "@workspace/db";
import { encrypt } from "../lib/crypto";
import { complete } from "../lib/openrouter";
import { publicFetch } from "../lib/connectors/public-https";
import { transport } from "../lib/custom-integrations";

const completeMock = vi.mocked(complete);
const publicFetchMock = vi.mocked(publicFetch);
const transportSpy = vi.spyOn(transport, "send");
const meta = (value: unknown) => value as Record<string, any>;

let server: Server;
let localBase = "";
let ownerId = 0;
let businessId = 0;
const fixtureHits: Array<{ method: string; path: string; authorization: string | null; query: string }> = [];
const docsUrl = "https://unfamiliar-fixture.example/docs/api";
const baseUrl = "https://api.unfamiliar-fixture.example/v1";
const docs = `UnfamiliarFixture official API documentation. Base URL ${baseUrl}. Authentication uses bearer tokens. GET /reports lists reports and supports the limit query parameter. POST /reports/{reportId}/annotations creates annotations. Rate limit 30 requests per minute.`;
const extraction = {
  serviceName: "UnfamiliarFixture",
  docsUrl,
  homepageUrl: "https://unfamiliar-fixture.example",
  description: "Unfamiliar reporting fixture platform",
  platformCapabilities: [{ action: "listReports", description: "List reports" }],
  integrationMethods: ["rest"],
  authRequirements: { type: "bearer" },
  automationPolicy: { automatable: true },
  pricingEvidence: {},
  operationalCosts: {},
  rateLimits: { requestsPerMinute: 30 },
  limitations: [],
  alternatives: [],
  confidence: 0.88,
};
const generatedDefinition = {
  name: "UnfamiliarFixture",
  description: "Generated from official documentation during the end-to-end fixture",
  baseUrl,
  auth: { type: "bearer", credentialKey: "UNFAMILIAR_FIXTURE_TOKEN" },
  actions: [
    { name: "listReports", method: "GET", path: "/reports", description: "List reports", query: ["limit"], kind: "connect_service" },
    { name: "createAnnotation", method: "POST", path: "/reports/{reportId}/annotations", description: "Create an annotation", kind: "publish" },
  ],
  capabilities: ["fixture_reporting"],
};
const completion = (content: unknown) => ({
  content: JSON.stringify(content), model: "test/openrouter-model", promptTokens: 1, completionTokens: 1, totalTokens: 2, estimatedCost: null, requestId: "or-fixture", costSource: "estimated" as const,
});
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

async function fixtureFetch(url: URL, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const target = new URL(url.pathname + url.search, localBase);
  return fetch(target, {
    method: init.method ?? "GET",
    headers: init.headers,
    body: init.body,
  });
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture.local");
    fixtureHits.push({ method: req.method ?? "GET", path: url.pathname, authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : null, query: url.search });
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/docs/api") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(docs);
      return;
    }
    if ((req.headers.authorization ?? "") !== "Bearer fixture-secret") {
      json(401, { error: "missing bearer token" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/reports") {
      json(200, { reports: [{ id: "fixture-r1", name: "Recovered fixture report" }], limit: url.searchParams.get("limit") });
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/v1/reports/")) {
      json(201, { id: "fixture-a1" });
      return;
    }
    json(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  localBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const stamp = Date.now();
  const [owner] = await db.insert(usersTable).values({ email: `adapt_e2e_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  ownerId = owner!.id;
  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "ADAPT unfamiliar e2e system" }).returning({ id: systemInstancesTable.id });
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "ADAPT unfamiliar e2e business", systemInstanceId: system!.id, businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(userCredentialsTable).values({ userId: ownerId, systemInstanceId: system!.id, credentialKey: "UNFAMILIAR_FIXTURE_TOKEN", encryptedValue: encrypt("fixture-secret"), status: "connected" });

  publicFetchMock.mockImplementation(async (input) => fixtureFetch(input instanceof URL ? input : new URL(String(input))) as never);
  transportSpy.mockImplementation(async (url, init) => {
    const response = await fixtureFetch(url, init);
    return { status: response.status, text: await response.text() };
  });
  completeMock.mockImplementation(async (request) => {
    const prompt = String(request.prompt ?? "");
    return completion(prompt.includes("Create one constrained custom API integration") ? generatedDefinition : extraction) as never;
  });
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // Immutable learning/financial entries deliberately restrict fixture user deletion.
});

describe("Project ADAPT unfamiliar-platform end-to-end acceptance fixture", () => {
  it("discovers, interprets, generates, tests, approves, executes and reuses a platform with no prebuilt connector", async () => {
    const discovered = await request(app).post("/api/adapt/discovery").set(as(ownerId)).send({
      serviceName: "UnfamiliarFixture",
      docsUrl,
      businessId,
      objective: "Assess the unfamiliar reporting fixture for authorized business automation",
      idempotencyKey: `adapt-e2e-discovery-${Date.now()}`,
    });
    expect(discovered.status).toBe(201);
    expect(discovered.body.operation.status).toBe("completed");
    expect(discovered.body.operation.result.verificationStatus).toBe("documentation_verified");
    expect(discovered.body.operation.evidence.noOperationsExecuted).toBe(true);

    const acquired = await request(app).post("/api/adapt/integrations/acquire").set(as(ownerId)).send({
      serviceName: "UnfamiliarFixture",
      objective: "Read authorized reports from the unfamiliar fixture",
      integrationType: "rest",
      docsUrl,
      businessId,
      idempotencyKey: `adapt-e2e-integration-${Date.now()}`,
    });
    expect(acquired.status).toBe(201);
    const runId = acquired.body.processed.run.integrationRunId;
    const integrationDbId = acquired.body.processed.run.customIntegrationDbId;
    expect(Number.isInteger(integrationDbId)).toBe(true);
    expect(acquired.body.processed.run.status).toBe("generated");
    expect(acquired.body.processed.run.securityReview.noArbitraryCodeExecution).toBe(true);

    const draftLifecycle = await request(app).get(`/api/adapt/integrations/${runId}?includeLifecycle=true`).set(as(ownerId));
    expect(draftLifecycle.status).toBe(200);
    expect(draftLifecycle.body.contractVersion).toBe("ascension.adapt-connector-lifecycle.v1");
    expect(draftLifecycle.body.lifecycle).toHaveLength(12);
    expect(draftLifecycle.body.lifecycle.map((row: any) => row.key)).toEqual([
      "discovery",
      "technical_evaluation",
      "permission_evaluation",
      "configuration",
      "authentication",
      "capability_registration",
      "connection_verification",
      "controlled_execution",
      "operational_monitoring",
      "credential_renewal",
      "revocation",
      "recovery",
    ]);
    expect(draftLifecycle.body.authentication).toMatchObject({
      type: "bearer",
      credentialReferenceKey: "UNFAMILIAR_FIXTURE_TOKEN",
      credentialConfigured: true,
      authenticationReady: true,
      rawCredentialValuesIncluded: false,
    });
    expect(draftLifecycle.body.capabilityMapping.normalizedToolDefinitionCount).toBe(2);
    expect(draftLifecycle.body.capabilityMapping.noAutomaticExposureUponDiscovery).toBe(true);
    expect(draftLifecycle.body.capabilityMapping.exposedOperationNames).toEqual([]);
    const listReportsTool = draftLifecycle.body.capabilityMapping.normalizedTools.find((row: any) => row.actionName === "listReports");
    expect(listReportsTool.inputSchema).toMatchObject({ type: "object", required: [], additionalProperties: false });
    expect(listReportsTool.inputSchema.properties.limit).toBeTruthy();
    expect(listReportsTool.permissionMapping).toMatchObject({ ashControlKind: "connect_service", sideEffectClassification: "read", ownerApprovalRequiredBeforeExecution: true });
    expect(draftLifecycle.body.controlledExecution.ready).toBe(false);
    expect(draftLifecycle.body.controlledExecution.blockers.join(" ")).toContain("Read-only connection verification");
    expect(JSON.stringify(draftLifecycle.body)).not.toContain("fixture-secret");

    const tested = await request(app).post(`/api/adapt/integrations/${runId}/test`).set(as(ownerId)).send({ params: { limit: 1 } });
    expect(tested.status).toBe(200);
    expect(tested.body.result.ok).toBe(true);
    expect(tested.body.run.status).toBe("tested");

    const approved = await request(app).post(`/api/adapt/integrations/${runId}/approve`).set(as(ownerId)).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.run.status).toBe("approved");

    const approvedLifecycle = await request(app).get(`/api/adapt/integrations/${runId}?includeLifecycle=true`).set(as(ownerId));
    expect(approvedLifecycle.status).toBe(200);
    expect(approvedLifecycle.body.controlledExecution).toMatchObject({
      ready: true,
      approvalFingerprintBound: true,
      currentFingerprintMatchesApproval: true,
      explicitOwnerApprovalRequired: true,
    });
    expect(approvedLifecycle.body.lifecycleComplete).toBe(true);
    expect(approvedLifecycle.body.capabilityMapping.exposedOperationNames).toEqual(["listReports", "createAnnotation"]);
    expect(approvedLifecycle.body.capabilityMapping.normalizedTools.every((row: any) => row.exposure.executableNow === true)).toBe(true);

    await db.update(userCredentialsTable).set({ encryptedValue: encrypt("rotated-fixture-secret") }).where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "UNFAMILIAR_FIXTURE_TOKEN")));
    const rotatedLifecycle = await request(app).get(`/api/adapt/integrations/${runId}?includeLifecycle=true`).set(as(ownerId));
    expect(rotatedLifecycle.status).toBe(200);
    expect(rotatedLifecycle.body.authentication).toMatchObject({ authenticationReady: true, credentialConfigured: true, rawCredentialValuesIncluded: false });
    expect(rotatedLifecycle.body.controlledExecution).toMatchObject({ ready: false, approvalFingerprintBound: false, currentFingerprintMatchesApproval: false });
    expect(rotatedLifecycle.body.controlledExecution.blockers.join(" ")).toContain("changed after approval");
    const hitCountBeforeRotatedExecution = fixtureHits.length;
    const rotatedExecution = await request(app).post(`/api/adapt/integrations/${runId}/execute`).set(as(ownerId)).send({ actionName: "listReports", params: { limit: 1 }, businessId });
    expect(rotatedExecution.status).toBe(502);
    expect(rotatedExecution.body.error).toContain("changed after approval");
    expect(fixtureHits).toHaveLength(hitCountBeforeRotatedExecution);
    expect(JSON.stringify(rotatedLifecycle.body)).not.toContain("rotated-fixture-secret");
    await db.update(userCredentialsTable).set({ encryptedValue: encrypt("fixture-secret") }).where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "UNFAMILIAR_FIXTURE_TOKEN")));
    const restoredLifecycle = await request(app).get(`/api/adapt/integrations/${runId}?includeLifecycle=true`).set(as(ownerId));
    expect(restoredLifecycle.body.controlledExecution.ready).toBe(true);

    const budgetDenied = await request(app).post(`/api/adapt/integrations/${runId}/execute`).set(as(ownerId)).send({ actionName: "listReports", estimatedCostMicros: 1 });
    expect(budgetDenied.status).toBe(403);
    expect(budgetDenied.body.error).toContain("no_financial_policy");

    const hitCountBeforeInvalid = fixtureHits.length;
    const invalidParams = await request(app).post(`/api/adapt/integrations/${runId}/execute`).set(as(ownerId)).send({ actionName: "listReports", params: { limit: 1, undeclared: true }, businessId });
    expect(invalidParams.status).toBe(400);
    expect(invalidParams.body.code).toBe("integration_action_params_invalid");
    expect(fixtureHits).toHaveLength(hitCountBeforeInvalid);

    const executed = await request(app).post(`/api/adapt/integrations/${runId}/execute`).set(as(ownerId)).send({ actionName: "listReports", params: { limit: 1 }, businessId });
    expect(executed.status).toBe(200);
    expect(executed.body.result.data.reports).toEqual([{ id: "fixture-r1", name: "Recovered fixture report" }]);
    expect(JSON.stringify(executed.body)).not.toContain("fixture-secret");

    const apiHits = fixtureHits.filter((hit) => hit.path === "/v1/reports");
    expect(apiHits.length).toBeGreaterThanOrEqual(2);
    expect(apiHits.every((hit) => hit.authorization === "Bearer fixture-secret")).toBe(true);
    expect(apiHits.some((hit) => hit.query.includes("limit=1"))).toBe(true);

    const capabilities = await request(app).get(`/api/adapt/capabilities?businessId=${businessId}`).set(as(ownerId));
    expect(capabilities.status).toBe(200);
    const capability = capabilities.body.find((row: any) => row.capabilityKey === "custom_integration_unfamiliarfixture");
    expect(capability).toBeTruthy();
    expect(capability.verificationStatus).toBe("sandbox_verified");
    expect(meta(capability.metadata).ownerApproved).toBe(true);

    const revoked = await request(app).post(`/api/custom-integrations/${integrationDbId}/revoke`).set(as(ownerId)).send({ reason: "End of controlled acceptance fixture" });
    expect(revoked.status).toBe(200);
    expect(revoked.body.status).toBe("revoked");
    const revokedLifecycle = await request(app).get(`/api/adapt/integrations/${runId}?includeLifecycle=true`).set(as(ownerId));
    expect(revokedLifecycle.status).toBe(200);
    expect(revokedLifecycle.body.run.status).toBe("revoked");
    expect(revokedLifecycle.body.capabilityMapping.capabilityVerificationStatus).toBe("revoked");
    expect(revokedLifecycle.body.controlledExecution.ready).toBe(false);
    expect(revokedLifecycle.body.controlledExecution.blockers).toContain("Integration package is revoked");
    const executionAfterRevoke = await request(app).post(`/api/adapt/integrations/${runId}/execute`).set(as(ownerId)).send({ actionName: "listReports", params: { limit: 1 }, businessId });
    expect(executionAfterRevoke.status).toBe(409);
    expect(JSON.stringify(revokedLifecycle.body)).not.toContain("fixture-secret");
  }, 60_000);
});
