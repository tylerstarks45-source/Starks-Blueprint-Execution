/**
 * Phase 5 / EXTEND: documentation-grounded constrained integration acquisition,
 * isolated sandbox testing, owner approval, original-mission use, reuse, business
 * scoping, versioning, rollback, revocation and package-change rejection.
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
import { db, usersTable, userCredentialsTable, businessesTable, customIntegrationsTable, ashMissionsTable, systemInstancesTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { encrypt } from "../lib/crypto";
import { complete } from "../lib/openrouter";
import { publicFetch } from "../lib/connectors/public-https";
import {
  approvedCapabilityProviders,
  defineIntegration,
  generateIntegrationFromDocumentation,
  integrationExecutionFingerprint,
  listIntegrationVersions,
  rollbackIntegration,
  runIntegrationAction,
  transport,
} from "../lib/custom-integrations";
import { runMissionAction } from "../lib/ash-missions/action-journal";
import { getTool } from "../lib/ash-agent/tools";

let ownerId: number;
let otherId: number;
let businessAId: number;
let businessBId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });
const docsUrl = "https://docs.orbitmetrics.example/api";
const baseUrl = "https://api.orbitmetrics.example/v1";
const docs = `Orbit Metrics official API. Base URL ${baseUrl}. GET /reports lists reports. POST /reports/{reportId}/annotations creates an annotation. Use bearer tokens.`;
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
const completion = (content = JSON.stringify(generatedDefinition)) => ({
  content, model: "test/generator", promptTokens: 1, completionTokens: 1, totalTokens: 2, estimatedCost: null,
});
const ok = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });
const completeMock = vi.mocked(complete);
const docsMock = vi.mocked(publicFetch);
const fetchSpy = vi.spyOn(transport, "send");

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p5_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p5_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  const [systemA, systemB] = await db.insert(systemInstancesTable).values([
    { userId: ownerId, name: "Orbit system A" },
    { userId: ownerId, name: "Orbit system B" },
  ]).returning({ id: systemInstancesTable.id });
  const [a, b] = await db.insert(businessesTable).values([
    { ownerId, name: "Orbit business A", systemInstanceId: systemA!.id },
    { ownerId, name: "Orbit business B", systemInstanceId: systemB!.id },
  ]).returning({ id: businessesTable.id });
  businessAId = a!.id;
  businessBId = b!.id;
  await db.insert(userCredentialsTable).values([
    { userId: ownerId, credentialKey: "ORBIT_API_KEY", encryptedValue: encrypt("orbit-shared"), status: "connected" },
    { userId: ownerId, systemInstanceId: systemA!.id, credentialKey: "ORBIT_API_KEY", encryptedValue: encrypt("orbit-system"), status: "connected" },
  ]);
}, 120_000);

afterEach(() => {
  fetchSpy.mockReset();
  completeMock.mockReset();
  docsMock.mockReset();
});
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

describe("Phase 5 extension system", () => {
  it("acquires, tests, approves, uses in a mission, reuses, versions, rolls back and revokes a business-scoped integration", async () => {
    docsMock.mockResolvedValueOnce(new Response(docs, { status: 200 }));
    completeMock.mockResolvedValueOnce(completion());
    const generated = await generateIntegrationFromDocumentation(ownerId, {
      serviceName: "Orbit Metrics", docsUrl, objective: "collect campaign reports and annotate findings", businessId: businessAId, capability: "orbit_reporting",
    });
    expect("error" in generated).toBe(false);
    if ("error" in generated) return;
    const integ = generated.integration;
    expect(integ).toMatchObject({ key: "orbit_metrics", status: "draft", version: 1, businessId: businessAId });
    expect(integ.packageDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(integ.sourceEvidence).toMatchObject({ acquisition: "documentation_generation", documentationUrl: docsUrl });
    expect((await listIntegrationVersions(ownerId, integ.id))?.map((v) => v.version)).toEqual([1]);

    expect(await runIntegrationAction(ownerId, "orbit_metrics", "listReports", {}, businessAId)).toMatchObject({ actionAttempted: false, error: expect.stringContaining("isn't approved") });
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(ok({ reports: [] }));
    const tested = await request(app).post(`/api/custom-integrations/${integ.id}/test`).set(as(ownerId)).send({ params: { limit: 2 } });
    expect(tested.body.result).toMatchObject({ ok: true, status: 200 });
    expect(tested.body.integration.status).toBe("tested");
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(`${baseUrl}/reports?limit=2`);
    expect((fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>)["authorization"]).toBe("Bearer orbit-system");
    const approved = await request(app).post(`/api/custom-integrations/${integ.id}/approve`).set(as(ownerId));
    expect(approved.body.status).toBe("approved");
    expect((await approvedCapabilityProviders(ownerId, businessAId)).has("orbit_reporting")).toBe(true);
    expect((await approvedCapabilityProviders(ownerId, businessBId)).has("orbit_reporting")).toBe(false);
    expect((await approvedCapabilityProviders(ownerId, null)).has("orbit_reporting")).toBe(false);

    const [mission] = await db.insert(ashMissionsTable).values({
      userId: ownerId, businessId: businessAId, goal: "collect orbit reports", status: "running", steps: [{ title: "Collect", status: "pending" }],
    }).returning();
    fetchSpy.mockResolvedValueOnce(ok({ reports: [{ id: "r1" }] }));
    const missionResult = await runMissionAction(ownerId, mission!.id, 0, "run_integration_action", { integration: "orbit_metrics", action: "listReports", params: {}, businessId: businessAId },
      () => runIntegrationAction(ownerId, "orbit_metrics", "listReports", {}, businessAId));
    expect(missionResult).toMatchObject({ status: 200 });
    fetchSpy.mockResolvedValueOnce(ok({ id: "a1" }, 201));
    expect(await runIntegrationAction(ownerId, "orbit_metrics", "createAnnotation", { reportId: "r1", body: { text: "reuse" } }, businessAId)).toMatchObject({ status: 201 });
    expect(await runIntegrationAction(ownerId, "orbit_metrics", "listReports", {}, businessBId)).toMatchObject({ actionAttempted: false, error: expect.stringContaining("owning business") });
    expect(await runIntegrationAction(ownerId, "orbit_metrics", "listReports", {}, null)).toMatchObject({ actionAttempted: false, error: expect.stringContaining("owning business") });
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    const changed = await defineIntegration(ownerId, { ...generatedDefinition, docsUrl, businessId: businessAId, actions: [...generatedDefinition.actions, { name: "getReport", method: "GET", path: "/reports/{reportId}", description: "Get one report" }] });
    expect("error" in changed).toBe(false);
    if (!("error" in changed)) expect(changed.integration).toMatchObject({ status: "draft", version: 2 });
    expect((await listIntegrationVersions(ownerId, integ.id))?.map((v) => v.version)).toEqual([2, 1]);
    expect(await runIntegrationAction(ownerId, "orbit_metrics", "listReports", {}, businessAId)).toMatchObject({ error: expect.stringContaining("isn't approved") });
    const sameKeyOtherBusiness = await defineIntegration(ownerId, { ...generatedDefinition, docsUrl, businessId: businessBId });
    expect("error" in sameKeyOtherBusiness).toBe(false);
    const nullBusinessEdit = await defineIntegration(ownerId, { ...generatedDefinition, docsUrl, businessId: null });
    expect("error" in nullBusinessEdit).toBe(false);
    if (!("error" in nullBusinessEdit)) expect(nullBusinessEdit.integration.businessId).toBeNull();
    const rolledBack = await rollbackIntegration(ownerId, integ.id, 1);
    expect("error" in rolledBack).toBe(false);
    if (!("error" in rolledBack)) expect(rolledBack.integration).toMatchObject({ status: "draft", version: 3 });
    expect((await listIntegrationVersions(ownerId, integ.id))?.[0]).toMatchObject({ version: 3, rollbackOfVersion: 1 });

    await db.update(customIntegrationsTable).set({ status: "approved" }).where(eq(customIntegrationsTable.id, integ.id));
    const revoked = await request(app).post(`/api/custom-integrations/${integ.id}/revoke`).set(as(ownerId));
    expect(revoked.body.status).toBe("revoked");
    expect(await runIntegrationAction(ownerId, "orbit_metrics", "listReports", {}, businessAId)).toMatchObject({ actionAttempted: false, error: expect.stringContaining("revoked") });

    expect((await request(app).get(`/api/custom-integrations/${integ.id}/versions`).set(as(otherId))).status).toBe(404);
    expect((await request(app).post(`/api/custom-integrations/${integ.id}/revoke`).set(as(otherId))).status).toBe(404);
  });

  it("rejects forbidden network access, ungrounded generation and changed installed packages before transport", async () => {
    const forbidden = await generateIntegrationFromDocumentation(ownerId, {
      serviceName: "Private API", docsUrl: "http://127.0.0.1/docs", objective: "read data",
    });
    expect(forbidden).toMatchObject({ error: expect.stringContaining("public https") });
    expect(docsMock).not.toHaveBeenCalled();

    docsMock.mockResolvedValueOnce(new Response(docs, { status: 200 }));
    completeMock.mockResolvedValueOnce(completion(JSON.stringify({ ...generatedDefinition, baseUrl: "https://api.unrelated.example/v1" })));
    const ungrounded = await generateIntegrationFromDocumentation(ownerId, {
      serviceName: "Orbit Metrics", docsUrl, objective: "collect reports",
    });
    expect(ungrounded).toMatchObject({ error: expect.stringContaining("not grounded") });

    docsMock.mockResolvedValueOnce(new Response(docs, { status: 200 }));
    completeMock.mockResolvedValueOnce(completion(JSON.stringify({ ...generatedDefinition, baseUrl: "https://" })));
    const invalid = await generateIntegrationFromDocumentation(ownerId, {
      serviceName: "Orbit Metrics", docsUrl, objective: "collect reports",
    });
    expect(invalid).toMatchObject({ error: expect.stringContaining("not grounded") });

    const defined = await defineIntegration(ownerId, { ...generatedDefinition, name: "Tamper Check", docsUrl, businessId: businessAId });
    expect("error" in defined).toBe(false);
    if ("error" in defined) return;
    await db.update(customIntegrationsTable).set({ status: "approved", lastTest: { ok: true, action: "listReports", status: 200, detail: "ok", at: new Date().toISOString() } })
      .where(eq(customIntegrationsTable.id, defined.integration.id));
    await db.update(customIntegrationsTable).set({ actions: [{ name: "listReports", method: "GET", path: "/reports", description: "changed" }] })
      .where(eq(customIntegrationsTable.id, defined.integration.id));
    expect(await runIntegrationAction(ownerId, "tamper_check", "listReports", {}, businessAId)).toMatchObject({ actionAttempted: false, error: expect.stringContaining("changed after versioning") });
    expect(fetchSpy).not.toHaveBeenCalled();
    const fingerprint = await integrationExecutionFingerprint(ownerId, "tamper_check");
    expect(typeof fingerprint).toBe("string");
  });

  it("does not report a shadowed account integration ready in a business draft scope", async () => {
    const definition = { ...generatedDefinition, name: "Shadowed Capability", docsUrl, capabilities: ["shadowed_reporting"] };
    const account = await defineIntegration(ownerId, { ...definition, businessId: null });
    const business = await defineIntegration(ownerId, { ...definition, businessId: businessBId });
    expect("error" in account).toBe(false);
    expect("error" in business).toBe(false);
    if ("error" in account || "error" in business) return;
    await db.update(customIntegrationsTable).set({ status: "approved" }).where(eq(customIntegrationsTable.id, account.integration.id));
    expect((await approvedCapabilityProviders(ownerId, null)).has("shadowed_reporting")).toBe(true);
    expect((await approvedCapabilityProviders(ownerId, businessBId)).has("shadowed_reporting")).toBe(false);
    expect(await runIntegrationAction(ownerId, "shadowed_capability", "listReports", {}, businessBId)).toMatchObject({ actionAttempted: false, error: expect.stringContaining("isn't approved") });
    const revoke = getTool("revoke_integration");
    const revoked = await revoke?.run?.(ownerId, { integration: "shadowed_capability", businessId: businessBId });
    expect(revoked).toMatchObject({ key: "shadowed_capability", status: "revoked" });
    const rows = await db.select({ id: customIntegrationsTable.id, status: customIntegrationsTable.status }).from(customIntegrationsTable)
      .where(inArray(customIntegrationsTable.id, [account.integration.id, business.integration.id]));
    expect(rows.find((row) => row.id === account.integration.id)?.status).toBe("approved");
    expect(rows.find((row) => row.id === business.integration.id)?.status).toBe("revoked");
  });
});
