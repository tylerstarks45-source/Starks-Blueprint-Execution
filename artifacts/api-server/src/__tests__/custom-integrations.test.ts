/**
 * Custom API integrations: validation (no private hosts or odd paths), read-only sandbox test,
 * owner approval gate, auth from the owner's saved credential, capability registry, isolation.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

const { resolved } = vi.hoisted(() => ({ resolved: { address: "93.184.216.34", family: 4 } }));
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [resolved]) }));

import app from "../app";
import { db, usersTable, userCredentialsTable, customIntegrationsTable, ashMissionsTable, businessesTable, clientWorkspacesTable, pendingApprovalsTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { encrypt } from "../lib/crypto";
import { defineIntegration, runIntegrationAction, testIntegration, transport, publicLookup, integrationExecutionFingerprint } from "../lib/custom-integrations";
import { executeApprovedAction } from "../lib/approval-executor";
import { runMissionAction } from "../lib/ash-missions/action-journal";

let ownerId: number;
let otherId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });
const def = {
  name: "Acme Podcasts",
  docsUrl: "https://docs.acme.example/api",
  baseUrl: "https://api.acme.example/v1",
  auth: { type: "bearer", credentialKey: "ACME_API_KEY" },
  actions: [
    { name: "listShows", method: "GET", path: "/shows", query: ["limit"] },
    { name: "createEpisode", method: "POST", path: "/shows/{showId}/episodes" },
  ],
  capabilities: ["Podcast hosting"],
};
const fetchSpy = vi.spyOn(transport, "send");
const ok = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });
const lookupOnce = (host: string) => new Promise<{ err: Error | null; address: unknown }>((resolve) =>
  (publicLookup as unknown as (h: string, o: object, cb: (e: Error | null, a: unknown) => void) => void)(host, {}, (err, address) => resolve({ err, address })));

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `ci_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ci_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  await db.insert(userCredentialsTable).values({ userId: ownerId, credentialKey: "ACME_API_KEY", encryptedValue: encrypt("sk_owner"), status: "connected" });
}, 120_000);

afterEach(() => { fetchSpy.mockReset(); resolved.address = "93.184.216.34"; });
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

describe("custom integrations", () => {
  it("uses workspace-scoped credentials for an account custom integration in an owned client workspace", async () => {
    const [workspace] = await db.insert(clientWorkspacesTable).values({
      agencyUserId: ownerId, name: "Podcast client", portalToken: `podcast-${ownerId}`,
    }).returning();
    const [business] = await db.insert(businessesTable).values({
      ownerId, name: "Podcast client", clientWorkspaceId: workspace!.id,
    }).returning();
    const defined = await defineIntegration(ownerId, { ...def, name: "Workspace Podcasts" });
    expect("integration" in defined ? defined.integration.key : null).toBe("workspace_podcasts");
    await db.update(customIntegrationsTable).set({ status: "approved" }).where(eq(customIntegrationsTable.key, "workspace_podcasts"));
    expect(await integrationExecutionFingerprint(ownerId, "workspace_podcasts", business!.id)).toBeNull();
    await db.insert(userCredentialsTable).values({
      userId: ownerId, credentialKey: "ACME_API_KEY", encryptedValue: encrypt("sk_workspace"), status: "connected", clientWorkspaceId: workspace!.id,
    });
    expect(await integrationExecutionFingerprint(ownerId, "workspace_podcasts", business!.id)).toEqual(expect.any(String));
    fetchSpy.mockResolvedValueOnce(ok({ shows: [] }));
    expect(await runIntegrationAction(ownerId, "workspace_podcasts", "listShows", {}, business!.id)).toMatchObject({ status: 200, data: { shows: [] } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>)["authorization"]).toBe("Bearer sk_workspace");
  });

  it("lets a mission correct missing integration input while retaining uncertain transport outcomes", async () => {
    await db.insert(customIntegrationsTable).values({ ...def, userId: ownerId, key: "retry_podcasts", status: "approved",
      auth: { type: "bearer", credentialKey: "ACME_API_KEY" },
      actions: def.actions.map(action => ({ ...action, method: action.method as "GET" | "POST", description: "Test action" })),
    });
    const [mission] = await db.insert(ashMissionsTable).values({
      userId: ownerId, goal: "Publish an episode", status: "running", steps: [{ title: "Publish", status: "pending" }],
    }).returning();
    const args = { integration: "retry_podcasts", action: "createEpisode", params: {} };
    const run = (params: Record<string, unknown>) => runMissionAction(ownerId, mission!.id, 0, "run_integration_action", { ...args, params },
      () => runIntegrationAction(ownerId, args.integration, args.action, params));
    expect(await run({})).toMatchObject({ error: 'Missing param "showId"', actionAttempted: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    const [rejected] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission!.id));
    expect(rejected?.steps[0]?.actions).toHaveLength(0);
    fetchSpy.mockRejectedValueOnce(new Error("Connection lost after send"));
    expect(await run({ showId: "show_1" })).toMatchObject({ reconciliationRequired: true });
    const [uncertain] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission!.id));
    expect(uncertain?.steps[0]?.actions?.[0]?.status).toBe("started");
    await db.delete(customIntegrationsTable).where(eq(customIntegrationsTable.key, "retry_podcasts"));
  });
  it("rejects private hosts, plain http and paths that escape the host", async () => {
    for (const bad of [
      { ...def, baseUrl: "http://api.acme.example" },
      { ...def, baseUrl: "https://127.0.0.1/v1" },
      { ...def, baseUrl: "https://user:pw@api.acme.example" },
      { ...def, actions: [{ name: "x", method: "GET", path: "//evil.example/x" }] },
      { ...def, actions: [{ name: "x", method: "GET", path: "/../admin" }] },
      { ...def, auth: { type: "bearer" } },
    ]) expect((await request(app).post("/api/custom-integrations").set(as(ownerId)).send(bad)).status).toBe(400);
  });

  it("goes draft -> tested -> approved, then ASH can run actions with the owner's credential", async () => {
    const c = await request(app).post("/api/custom-integrations").set(as(ownerId)).send(def);
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ key: "acme_podcasts", status: "draft", capabilities: ["podcast_hosting"] });
    const id = c.body.id;

    expect((await request(app).post(`/api/custom-integrations/${id}/approve`).set(as(ownerId))).status).toBe(409);
    expect(await runIntegrationAction(ownerId, "acme_podcasts", "listShows", {})).toMatchObject({ error: expect.stringContaining("isn't approved") });

    // ASH can't send the owner's saved key to an unreviewed host; only the owner's test does.
    expect((await testIntegration(ownerId, id))!.result).toMatchObject({ ok: false, error: expect.stringContaining("owner tests it") });

    // The sandbox test refuses write actions and never calls the API for them.
    const w = await request(app).post(`/api/custom-integrations/${id}/test`).set(as(ownerId)).send({ action: "createEpisode" });
    expect(w.body.result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(ok({ shows: [] }));
    const t = await request(app).post(`/api/custom-integrations/${id}/test`).set(as(ownerId)).send({ params: { limit: 5 } });
    expect(t.body.result).toMatchObject({ ok: true, status: 200 });
    expect(t.body.integration.status).toBe("tested");
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe("https://api.acme.example/v1/shows?limit=5");
    expect(((init as RequestInit).headers as Record<string, string>)["authorization"]).toBe("Bearer sk_owner");

    // Other accounts can't see, test, approve or delete it.
    expect((await request(app).get("/api/custom-integrations").set(as(otherId))).body).toEqual([]);
    expect((await request(app).post(`/api/custom-integrations/${id}/test`).set(as(otherId))).status).toBe(404);
    expect((await request(app).post(`/api/custom-integrations/${id}/approve`).set(as(otherId))).status).toBe(404);
    expect((await request(app).delete(`/api/custom-integrations/${id}`).set(as(otherId))).status).toBe(404);

    const a = await request(app).post(`/api/custom-integrations/${id}/approve`).set(as(ownerId));
    expect(a.body.status).toBe("approved");
    const caps = await request(app).get("/api/capabilities").set(as(ownerId));
    expect(caps.body.capabilities.find((x: { key: string }) => x.key === "podcast_hosting")).toMatchObject({ status: "ready" });
    expect((await request(app).get("/api/capabilities").set(as(otherId))).body.capabilities.find((x: { key: string }) => x.key === "podcast_hosting")).toBeUndefined();

    // Without its saved key the integration can't run, so its capability isn't ready.
    await db.delete(userCredentialsTable).where(eq(userCredentialsTable.userId, ownerId));
    expect((await request(app).get("/api/capabilities").set(as(ownerId))).body.capabilities.find((x: { key: string }) => x.key === "podcast_hosting")).toBeUndefined();
    await db.insert(userCredentialsTable).values({ userId: ownerId, credentialKey: "ACME_API_KEY", encryptedValue: encrypt("sk_owner"), status: "connected" });

    fetchSpy.mockResolvedValueOnce(ok({ id: 9 }, 201));
    expect(await runIntegrationAction(ownerId, "acme_podcasts", "createEpisode", { showId: "a/b", body: { title: "Ep 1" } })).toEqual({ status: 201, data: { id: 9 } });
    const [u2, i2] = fetchSpy.mock.calls[1]!;
    expect(String(u2)).toBe("https://api.acme.example/v1/shows/a%2Fb/episodes");
    expect((i2 as RequestInit).body).toBe(JSON.stringify({ title: "Ep 1" }));
    for (const showId of ["..", "."]) expect(await runIntegrationAction(ownerId, "acme_podcasts", "createEpisode", { showId })).toMatchObject({ error: expect.stringContaining("declared path") });
    expect(await runIntegrationAction(ownerId, "acme_podcasts", "deleteEverything", {})).toMatchObject({ error: expect.stringContaining("Unknown action") });
    expect(await runIntegrationAction(otherId, "acme_podcasts", "listShows", {})).toMatchObject({ error: expect.stringContaining("No custom integration") });

    // Redirects aren't followed, and a host that resolves to a private address is refused.
    fetchSpy.mockResolvedValueOnce({ status: 302, text: "" });
    expect(await runIntegrationAction(ownerId, "acme_podcasts", "listShows", {})).toMatchObject({ error: expect.stringContaining("redirect") });
    expect((await lookupOnce("api.acme.example")).address).toBe("93.184.216.34");
    resolved.address = "10.0.0.5";
    expect((await lookupOnce("api.acme.example")).err?.message).toContain("private");
    resolved.address = "::ffff:7f00:1";
    expect((await lookupOnce("api.acme.example")).err?.message).toContain("private");
    resolved.address = "::ffff:127.0.0.1";
    expect((await lookupOnce("api.acme.example")).err?.message).toContain("private");
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    // Editing sends it back to draft, so it needs a new test and approval.
    const e = await request(app).post("/api/custom-integrations").set(as(ownerId)).send({ ...def, actions: [...def.actions, { name: "getShow", method: "GET", path: "/shows/{id}" }] });
    expect(e.body).toMatchObject({ id, status: "draft", lastTest: null });
    expect(await runIntegrationAction(ownerId, "acme_podcasts", "listShows", {})).toMatchObject({ error: expect.stringContaining("isn't approved") });
    expect((await request(app).delete(`/api/custom-integrations/${id}`).set(as(ownerId))).status).toBe(204);
  });

  it("binds integration approvals to the integration revision and credential state", async () => {
    await db.insert(customIntegrationsTable).values({ ...def, userId: ownerId, key: "bound_podcasts", status: "approved",
      auth: { type: "bearer", credentialKey: "ACME_API_KEY" },
      actions: def.actions.map(action => ({ ...action, method: action.method as "GET" | "POST", description: "Test action" })),
    });
    const fingerprint = await integrationExecutionFingerprint(ownerId, "bound_podcasts");
    expect(typeof fingerprint).toBe("string");
    const approvalPayload = {
      action: "ash_tool", tool: "run_integration_action",
      args: { integration: "bound_podcasts", action: "listShows", params: {} }, integrationFingerprint: fingerprint,
    };
    const insertApproval = () => db.insert(pendingApprovalsTable).values({
      userId: ownerId, category: "ashAction", riskLevel: "low", title: "Run integration", payload: approvalPayload,
    }).returning();

    fetchSpy.mockResolvedValueOnce(ok({ shows: [] }));
    const [approval] = await insertApproval();
    expect(await executeApprovedAction(approval!)).toMatchObject({ executed: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [stale] = await insertApproval();
    await db.update(customIntegrationsTable).set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(customIntegrationsTable.key, "bound_podcasts"));
    expect(await executeApprovedAction(stale!)).toMatchObject({ executed: false, detail: expect.stringContaining("changed after approval") });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [legacy] = await db.insert(pendingApprovalsTable).values({
      userId: ownerId, category: "ashAction", riskLevel: "low", title: "Run legacy integration",
      payload: { ...approvalPayload, integrationFingerprint: undefined },
    }).returning();
    expect(await executeApprovedAction(legacy!)).toMatchObject({ executed: false, detail: expect.stringContaining("predates revision binding") });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await db.delete(customIntegrationsTable).where(eq(customIntegrationsTable.key, "bound_podcasts"));
  });

});
