/**
 * Phase 31 acceptance: manual connection, ASH-assisted connection,
 * unfamiliar-provider discovery, adapter generation, sandbox testing,
 * business assignment, execution, monitoring, failure detection and rollback.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

vi.mock("../lib/openrouter", () => ({ complete: vi.fn() }));
vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return { ...actual, publicFetch: vi.fn() };
});

import app from "../app";
import {
  businessProjects,
  businessesTable,
  db,
  providerConnections,
  systemInstancesTable,
  userCredentialsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { encrypt } from "../lib/crypto";
import { complete } from "../lib/openrouter";
import { publicFetch } from "../lib/connectors/public-https";
import { transport } from "../lib/custom-integrations";
import { getTool } from "../lib/ash-agent/tools";

let ownerId: number;
let otherId: number;
let businessAId: number;
let businessBId: number;
let systemAId: number;
let projectAId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });
const authed = (id: number, method: "get" | "post", url: string) => request(app)[method](url).set(as(id));
const completeMock = vi.mocked(complete);
const publicFetchMock = vi.mocked(publicFetch);
const transportSpy = vi.spyOn(transport, "send");

const docsUrl = "https://docs.orbitmetrics.example/api";
const baseUrl = "https://api.orbitmetrics.example/v1";
const docs = `Orbit Metrics official API. Base URL ${baseUrl}. GET /reports lists reports. POST /reports/{reportId}/annotations creates annotations. Use bearer tokens.`;
const generatedDefinition = {
  name: "Orbit Metrics",
  description: "Reporting integration generated from official documentation",
  baseUrl,
  auth: { type: "bearer", credentialKey: "ORBIT_API_KEY" },
  actions: [
    { name: "listReports", method: "GET", path: "/reports", description: "List reports", query: ["limit"], kind: "connect_service" },
    { name: "createAnnotation", method: "POST", path: "/reports/{reportId}/annotations", description: "Create an annotation", kind: "publish" },
  ],
  capabilities: ["orbit_reporting"],
};
const completion = () => ({
  content: JSON.stringify(generatedDefinition), model: "test/generator", promptTokens: 1, completionTokens: 1, totalTokens: 2, estimatedCost: null,
});
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function mockUniversalNetwork() {
  publicFetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith(docsUrl)) return response(docs, 200);
    if (url.startsWith("https://hooks.example.test/")) return response({ ok: true }, 200);
    return response({ error: "unexpected url" }, 404);
  });
  transportSpy.mockImplementation(async (url, init) => {
    if (url.hostname !== "api.orbitmetrics.example") return { status: 404, text: JSON.stringify({ error: "unknown host" }) };
    if ((init.headers["authorization"] ?? "") !== "Bearer orbit-system") return { status: 401, text: JSON.stringify({ error: "bad token" }) };
    if (init.method === "GET" && url.pathname === "/v1/reports") return { status: 200, text: JSON.stringify({ reports: [{ id: "r1" }], limit: url.searchParams.get("limit") }) };
    if (init.method === "POST" && url.pathname.startsWith("/v1/reports/")) return { status: 201, text: JSON.stringify({ id: "a1" }) };
    return { status: 404, text: JSON.stringify({ error: "not found" }) };
  });
}

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p31_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p31_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  const [systemA, systemB] = await db.insert(systemInstancesTable).values([
    { userId: ownerId, name: "Phase31 system A" },
    { userId: ownerId, name: "Phase31 system B" },
  ]).returning({ id: systemInstancesTable.id });
  systemAId = systemA!.id;
  const [a, b] = await db.insert(businessesTable).values([
    { ownerId, name: "Phase31 business A", systemInstanceId: systemA!.id },
    { ownerId, name: "Phase31 business B", systemInstanceId: systemB!.id },
  ]).returning({ id: businessesTable.id });
  businessAId = a!.id;
  businessBId = b!.id;
  const [project] = await db.insert(businessProjects).values({
    userId: ownerId, businessId: businessAId, projectName: "Phase31 project", projectType: "custom",
  }).returning({ id: businessProjects.id });
  projectAId = project!.id;
  await db.insert(userCredentialsTable).values([
    { userId: ownerId, credentialKey: "WEBHOOK_URL", encryptedValue: encrypt("https://hooks.example.test/account"), status: "connected" },
    { userId: ownerId, systemInstanceId: systemA!.id, credentialKey: "WEBHOOK_URL", encryptedValue: encrypt("https://hooks.example.test/business-a"), status: "connected" },
    { userId: ownerId, systemInstanceId: systemA!.id, credentialKey: "ORBIT_API_KEY", encryptedValue: encrypt("orbit-system"), status: "connected" },
  ]);
}, 120_000);

afterEach(() => {
  publicFetchMock.mockReset();
  transportSpy.mockReset();
  completeMock.mockReset();
});
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

describe("Phase 31 universal connections", () => {
  it("supports manual connection, testing, execution, monitoring, failure detection, repair, sharing, rotation and history without exposing credentials", async () => {
    mockUniversalNetwork();
    const foreign = await authed(ownerId, "post", "/api/universal-connections/connections").send({ connectorId: "webhook", businessId: 999999 });
    expect(foreign.status).toBe(404);

    const wrongAuthMethod = await authed(ownerId, "post", "/api/universal-connections/connections").send({ connectorId: "webhook", businessId: businessAId, authMethod: "api_key", credentialKeys: ["WEBHOOK_URL"] });
    expect(wrongAuthMethod.status).toBe(400);

    const created = await authed(ownerId, "post", "/api/universal-connections/connections").send({
      connectorId: "webhook",
      businessId: businessAId,
      authMethod: "webhook",
      credentialKeys: ["WEBHOOK_URL"],
      permissions: [{ type: "execute", resourceType: "webhook", granted: true }],
      metadata: { safeLabel: "owner webhook", apiKey: "must-not-be-stored", nested: { password: "must-not-be-stored" } },
    });
    expect(created.status).toBe(201);
    expect(created.body.connection.metadata.safeLabel).toBe("owner webhook");
    expect(JSON.stringify(created.body)).not.toContain("must-not-be-stored");
    expect(created.body.connection).toMatchObject({ status: "pending", businessId: businessAId, providerId: "connector:webhook" });
    expect(JSON.stringify(created.body)).not.toContain("hooks.example.test/business-a");
    const connectionId = created.body.connection.connectionId as string;

    const tested = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/test`).send({});
    expect(tested.status).toBe(200);
    expect(tested.body).toMatchObject({ ok: true, status: "connected", healthStatus: "healthy" });

    const executed = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/execute`).send({ action: "triggerGet", params: { queryParams: { ping: "1" } }, businessId: businessAId });
    expect(executed.status).toBe(200);
    expect(executed.body).toMatchObject({ ok: true, action: "triggerGet", contractVersion: expect.any(String) });

    const monitored = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/monitor`).send({});
    expect(monitored.status).toBe(200);
    expect(monitored.body).toMatchObject({ ok: true, healthStatus: "healthy" });
    expect(monitored.body.configurationState.credentialValuesExposed).toBe(false);

    const permissions = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/permissions`).send({ permissions: [{ type: "execute", resourceType: "webhook", granted: true }, { type: "read", resourceType: "delivery_logs", granted: true }] });
    expect(permissions.status).toBe(200);
    expect(permissions.body.permissions).toHaveLength(2);

    const shared = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/share`).send({ businessId: businessAId, sharedBusinessIds: [businessBId] });
    expect(shared.status).toBe(200);
    const missingBusinessExecution = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/execute`).send({ action: "triggerGet", params: {} });
    expect(missingBusinessExecution.status).toBe(400);
    const wrongBusinessExecution = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/execute`).send({ action: "triggerGet", params: {}, businessId: 999999 });
    expect(wrongBusinessExecution.status).toBe(400);
    const sharedBusinessMonitor = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/monitor`).send({ businessId: businessBId });
    expect(sharedBusinessMonitor.status).toBe(200);
    const unauthorizedBusinessMonitor = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/monitor`).send({ businessId: 999999 });
    expect(unauthorizedBusinessMonitor.status).toBe(409);

    const rotated = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/credentials/rotate`).send({ credentialKey: "WEBHOOK_URL" });
    expect(rotated.status).toBe(200);
    expect(rotated.body.credentialReference).toMatchObject({ vaultRefKey: "WEBHOOK_URL", status: "active" });

    await db.update(userCredentialsTable).set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "WEBHOOK_URL"), eq(userCredentialsTable.systemInstanceId, systemAId)));
    const failedMonitor = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/monitor`).send({});
    expect(failedMonitor.status).toBe(200);
    expect(failedMonitor.body).toMatchObject({ ok: false, healthStatus: "unavailable" });
    expect(failedMonitor.body.connection.status).toBe("expired");
    expect(failedMonitor.body.configurationState.expiredCredentialKeys).toContain("WEBHOOK_URL");

    await db.update(userCredentialsTable).set({ expiresAt: null, status: "connected" })
      .where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "WEBHOOK_URL"), eq(userCredentialsTable.systemInstanceId, systemAId)));
    const repaired = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/repair`).send({});
    expect(repaired.status).toBe(200);
    expect(repaired.body.repair.ok).toBe(true);
    expect(repaired.body.connection.status).toBe("connected");

    await db.update(userCredentialsTable).set({ status: "disconnected" })
      .where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "WEBHOOK_URL"), eq(userCredentialsTable.systemInstanceId, systemAId)));
    const disconnectedMonitor = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/monitor`).send({});
    expect(disconnectedMonitor.status).toBe(200);
    expect(disconnectedMonitor.body.ok).toBe(false);
    expect(disconnectedMonitor.body.connection.status).toBe("drifted");
    expect(disconnectedMonitor.body.configurationState.missingCredentialKeys).toContain("WEBHOOK_URL");
    await db.update(userCredentialsTable).set({ status: "connected" })
      .where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "WEBHOOK_URL"), eq(userCredentialsTable.systemInstanceId, systemAId)));
    const repairedDrift = await authed(ownerId, "post", `/api/universal-connections/connections/${connectionId}/repair`).send({});
    expect(repairedDrift.body.connection.status).toBe("connected");

    const history = await authed(ownerId, "get", `/api/universal-connections/connections/${connectionId}/history`);
    expect(history.status).toBe(200);
    expect(history.body.lifecycle.length).toBeGreaterThan(0);
    expect(history.body.events.some((row: { eventType: string }) => row.eventType === "operation_execution")).toBe(true);
    expect(history.body.credentialReferences[0]).not.toHaveProperty("encryptedValue");
    expect(history.body.credentialValuesExposed).toBe(false);

    const hub = await authed(ownerId, "get", `/api/universal-connections/hub?businessId=${businessAId}`);
    expect(hub.status).toBe(200);
    const hubConnection = hub.body.connections.find((row: { connectionId: string }) => row.connectionId === connectionId);
    expect(hubConnection).toMatchObject({ status: "connected" });
    expect(hubConnection.ownership.sharedBusinessIds).toEqual(expect.arrayContaining([businessAId, businessBId]));
    expect(hubConnection.availableActions).toEqual(expect.arrayContaining(["test", "repair", "history", "execute"]));
    expect(JSON.stringify(hub.body)).not.toContain("hooks.example.test/business-a");

    expect((await authed(otherId, "get", `/api/universal-connections/connections/${connectionId}/history`)).status).toBe(404);
    expect((await authed(otherId, "post", `/api/universal-connections/connections/${connectionId}/test`).send({})).status).toBe(404);
  });

  it("supports ASH-assisted connection, explicit project/device scopes, and unfamiliar-provider discovery without fake connectors", async () => {
    mockUniversalNetwork();
    const assisted = await authed(ownerId, "post", "/api/universal-connections/ash/assist").send({
      serviceName: "Custom Webhook",
      objective: "trigger approved automation webhooks",
      businessId: businessAId,
      credentialKeys: ["WEBHOOK_URL"],
      test: true,
    });
    expect(assisted.status).toBe(201);
    expect(assisted.body.status).toBe("connected");
    expect(assisted.body.steps.map((step: { step: string }) => step.step)).toEqual(expect.arrayContaining(["identify_service", "identify_business", "discover_methods", "determine_permissions", "prepare_connection", "assign_business", "register_capabilities", "guide_authentication", "test_connection", "report_verified_status"]));
    expect(assisted.body.credentialValuesExposed).toBe(false);

    const tool = getTool("assist_connection");
    expect(tool).toBeDefined();
    const toolResult = await tool!.run!(ownerId, { serviceName: "Custom Webhook", businessId: businessAId, credentialKeys: ["WEBHOOK_URL"], test: false }) as { status?: string; connection?: { connectionId?: string } };
    expect(toolResult.status).toBe("pending");
    expect(toolResult.connection?.connectionId).toMatch(/^conn-/);

    const unfamiliar = await authed(ownerId, "post", "/api/universal-connections/ash/assist").send({ serviceName: "Definitely Unknown Provider", businessId: businessAId });
    expect(unfamiliar.status).toBe(201);
    expect(unfamiliar.body).toMatchObject({ status: "unfamiliar_provider", adapterGenerationRequired: true, fakeConnectorCreated: false });

    const invalidAccountScope = await authed(ownerId, "post", "/api/universal-connections/connections").send({ connectorId: "webhook", scopeType: "account", businessId: businessAId, credentialKeys: ["WEBHOOK_URL"] });
    expect(invalidAccountScope.status).toBe(400);

    const projectConnection = await authed(ownerId, "post", "/api/universal-connections/connections").send({ connectorId: "webhook", projectId: projectAId, scopeType: "project", credentialKeys: ["WEBHOOK_URL"] });
    expect(projectConnection.status).toBe(201);
    expect(projectConnection.body.connection.businessId).toBe(businessAId);
    expect(projectConnection.body.connection.metadata.scopeType).toBe("project");
    const wrongProjectExecution = await authed(ownerId, "post", `/api/universal-connections/connections/${projectConnection.body.connection.connectionId}/execute`).send({ action: "triggerGet", params: {}, businessId: businessAId, projectId: 999999 });
    expect(wrongProjectExecution.status).toBe(409);

    const deviceConnection = await authed(ownerId, "post", "/api/universal-connections/connections").send({ connectorId: "webhook", deviceId: "owner-workstation-1", scopeType: "device", credentialKeys: ["WEBHOOK_URL"] });
    expect(deviceConnection.status).toBe(201);
    expect(deviceConnection.body.connection.metadata.scopeType).toBe("device");
  });

  it("generates, sandbox-tests, approves, executes, versions, rolls back, repairs and revokes unfamiliar-provider adapters", async () => {
    mockUniversalNetwork();
    completeMock.mockResolvedValueOnce(completion());
    const generated = await authed(ownerId, "post", "/api/universal-connections/adapters/generate").send({
      serviceName: "Orbit Metrics",
      docsUrl,
      objective: "collect campaign reports and annotate findings",
      businessId: businessAId,
      capability: "orbit_reporting",
    });
    expect(generated.status).toBe(201);
    expect(generated.body.integration).toMatchObject({ key: "orbit_metrics", status: "draft", version: 1, businessId: businessAId });
    const adapterId = generated.body.integration.id as number;

    const tested = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/test`).send({ params: { limit: 2 } });
    expect(tested.status).toBe(200);
    expect(tested.body.result).toMatchObject({ ok: true, status: 200 });
    expect(tested.body.integration.status).toBe("tested");

    const approved = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/approve`).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.integration.status).toBe("approved");

    const executed = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/execute`).send({ action: "listReports", params: { limit: 2 }, businessId: businessAId });
    expect(executed.status).toBe(200);
    expect(executed.body).toMatchObject({ status: 200, data: { reports: [{ id: "r1" }], limit: "2" } });
    const wrongBusiness = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/execute`).send({ action: "listReports", params: {}, businessId: businessBId });
    expect(wrongBusiness.status).toBe(400);

    const edited = await authed(ownerId, "post", "/api/universal-connections/adapters").send({
      ...generatedDefinition,
      docsUrl,
      businessId: businessAId,
      actions: [...generatedDefinition.actions, { name: "getReport", method: "GET", path: "/reports/{reportId}", description: "Get one report" }],
    });
    expect(edited.status).toBe(201);
    expect(edited.body.integration).toMatchObject({ status: "draft", version: 2 });

    const rolledBack = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/rollback`).send({ version: 1 });
    expect(rolledBack.status).toBe(200);
    expect(rolledBack.body.integration).toMatchObject({ status: "draft", version: 3 });

    const repair = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/repair`).send({});
    expect(repair.status).toBe(200);
    expect(repair.body.repair.testResult).toBeDefined();

    const history = await authed(ownerId, "get", `/api/universal-connections/adapters/${adapterId}/history`);
    expect(history.status).toBe(200);
    expect(history.body.versions.map((row: { version: number }) => row.version)).toEqual([3, 2, 1]);
    expect(history.body.events.some((row: { eventType: string }) => row.eventType === "adapter_generated")).toBe(true);
    expect(history.body.credentialValuesExposed).toBe(false);

    const revoked = await authed(ownerId, "post", `/api/universal-connections/adapters/${adapterId}/revoke`).send({});
    expect(revoked.status).toBe(200);
    expect(revoked.body.integration.status).toBe("revoked");
    expect((await authed(otherId, "get", `/api/universal-connections/adapters/${adapterId}/history`)).status).toBe(404);
  });

  it("exposes discovery, research, comparison, evaluation, search, lifecycle, technologies and hub groups", async () => {
    mockUniversalNetwork();
    const discovery = await authed(ownerId, "get", "/api/universal-connections/discover?objective=automation%20webhook%20delivery&capability=webhook");
    expect(discovery.status).toBe(200);
    expect(discovery.body.candidates.some((row: { providerId: string }) => row.providerId === "connector:webhook")).toBe(true);
    expect(discovery.body.fakeConnectorsCreated).toBe(false);

    const evaluation = await authed(ownerId, "get", "/api/universal-connections/evaluate?reference=webhook");
    expect(evaluation.status).toBe(200);
    expect(evaluation.body.lifecycleStage).toBe("evaluate");
    expect(evaluation.body.requiredCredentialKeys).toContain("WEBHOOK_URL");
    expect(evaluation.body.evidence.noFabricatedPricing).toBe(true);

    const comparison = await authed(ownerId, "post", "/api/universal-connections/compare").send({ references: ["webhook", "slack"] });
    expect(comparison.status).toBe(200);
    expect(comparison.body.lifecycleStage).toBe("compare");
    expect(comparison.body.compared).toHaveLength(2);
    expect(comparison.body.recommendedReference).toBeTruthy();

    const research = await authed(ownerId, "get", `/api/universal-connections/research?docsUrl=${encodeURIComponent(docsUrl)}`);
    expect(research.status).toBe(200);
    expect(research.body.lifecycleStage).toBe("research");
    expect(research.body.documentation.authSignals).toContain("bearer");
    expect(research.body.fakeConnectorCreated).toBe(false);

    const orbitDiscovery = await authed(ownerId, "get", "/api/universal-connections/discover?objective=orbit%20reports");
    expect(orbitDiscovery.status).toBe(200);
    expect(orbitDiscovery.body.customAdapters.some((row: { key: string }) => row.key === "orbit_metrics")).toBe(true);

    const accountConnection = await authed(ownerId, "post", "/api/universal-connections/connections").send({ connectorId: "webhook", scopeType: "account", credentialKeys: ["WEBHOOK_URL"] });
    expect(accountConnection.status).toBe(201);
    expect(accountConnection.body.connection.authMethod).toBe("webhook");
    const hub = await authed(ownerId, "get", "/api/universal-connections/hub");
    expect(hub.status).toBe(200);
    expect(hub.body.contractVersion).toBe("universal-connections/v1");
    expect(hub.body.groups.accountWide).toBeGreaterThanOrEqual(1);
    expect(hub.body.groups.sharedAuthorized).toBeGreaterThanOrEqual(1);
    expect(hub.body.groups.catalogOnlyProviders).toBeGreaterThanOrEqual(1);
    expect(hub.body.supportedTechnologies).toEqual(expect.arrayContaining(["REST", "GraphQL", "WebSockets", "Webhooks", "OAuth", "API keys", "MCP-compatible services", "Databases"]));
    expect(hub.body.credentialValuesExposed).toBe(false);

    const search = await authed(ownerId, "get", "/api/universal-connections/search?q=webhook");
    expect(search.status).toBe(200);
    expect(search.body.count).toBeGreaterThan(0);
    const metadata = await authed(ownerId, "get", "/api/universal-connections/metadata");
    expect(metadata.status).toBe(200);
    expect(metadata.body.lifecycle).toEqual(["discover", "research", "compare", "evaluate", "authorize", "connect", "develop", "test", "register", "execute", "monitor", "maintain", "repair", "improve"]);
    expect(metadata.body.noFakeConnectors).toBe(true);
  });
});
