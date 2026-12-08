import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq, inArray } from "drizzle-orm";
import { db, ashControlSettingsTable, ashMissionsTable, businessesTable, canonicalAssets, clientWorkspacesTable, systemInstancesTable, userCredentialsTable, usersTable } from "@workspace/db";

const model = vi.hoisted(() => vi.fn());
const streamModel = vi.hoisted(() => vi.fn());
vi.mock("../lib/openrouter", () => ({ complete: model, streamCompletion: streamModel }));
import app from "../app";
import { runMissionOnce } from "../lib/ash-missions/runner";
import { encrypt } from "../lib/crypto";
import { StripeConnector } from "../lib/connectors/stripe-connector";
import { WordPressConnector } from "../lib/connectors/wordpress-connector";

let ownerId: number;
let otherId: number;
let businessId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

beforeAll(async () => {
  const users = await db.insert(usersTable).values(["owner", "other"].map(role => ({
    email: `genesis-${role}-${Date.now()}@test.internal`, membershipStatus: "active",
  }))).returning();
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "Genesis", businessType: "other", origin: "imported" }).returning();
  businessId = business!.id;
});

afterEach(() => { vi.restoreAllMocks(); model.mockReset(); streamModel.mockReset(); });
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

async function run(id: number) {
  const [claimed] = await db.update(ashMissionsTable).set({ leaseUntil: new Date(Date.now() + 60_000) })
    .where(and(eq(ashMissionsTable.id, id), eq(ashMissionsTable.status, "running"))).returning();
  expect(claimed).toBeDefined();
  await runMissionOnce(claimed!);
  const [mission] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id));
  return mission!;
}

async function start(connectorId: string, action: string, params: Record<string, unknown>) {
  const [mission] = await db.insert(ashMissionsTable).values({
    userId: ownerId, businessId, goal: "Launch the offer", status: "running", steps: [{ title: "Launch", status: "pending" }],
  }).returning();
  model.mockResolvedValueOnce({ content: "", model: "test", toolCalls: [{ id: "launch", type: "function",
    function: { name: "launch", arguments: JSON.stringify({ connectorId, action, params }) } }] });
  return run(mission!.id);
}

const verify = (id: number, user = ownerId) => request(app).post(`/api/missions/${id}/test-connection`).set(auth(user)).send({});
const saveConnection = (id: number, credentials: Record<string, string>, user = ownerId) =>
  request(app).post(`/api/missions/${id}/connection-credentials`).set(auth(user)).send(credentials);

it("finds exact launch actions and checks business ownership", async () => {
  const search = (user: number) => request(app).get("/api/capabilities").set(auth(user)).query({ businessId, q: "WordPress createPage" });
  const res = await search(ownerId);
  expect(res.status).toBe(200);
  expect(res.body.capabilities[0]).toMatchObject({ key: "website", actions: expect.arrayContaining([
    expect.objectContaining({ id: "wordpress:createPage", label: expect.any(String), connection: "required", execution: "launch" }),
  ]) });
  expect((await search(otherId)).status).toBe(404);
  const sheets = await request(app).get("/api/capabilities").set(auth(ownerId)).query({ businessId, q: "Google Sheets" });
  expect(sheets.body.capabilities.flatMap((c: { actions: unknown[] }) => c.actions))
    .toContainEqual(expect.objectContaining({ id: "google_sheets:appendRow", connection: "required" }));
});

it("uses only active system credentials in Builder publishing and manual retries", async () => {
  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "Publisher" }).returning();
  const credentials = { WORDPRESS_SITE_URL: "https://blog.example.com", WORDPRESS_USERNAME: "owner", WORDPRESS_APP_PASSWORD: "saved-but-disconnected" };
  await db.insert(userCredentialsTable).values(Object.entries(credentials).map(([credentialKey, secret]) => ({
    userId: ownerId, systemInstanceId: system!.id, credentialKey, encryptedValue: encrypt(secret),
    status: credentialKey === "WORDPRESS_APP_PASSWORD" ? "disconnected" : "connected",
  })));
  const action = { channel: "wordpress", contentType: "blog_post", content: "Ready to publish" };
  streamModel.mockImplementation(async function* () {
    yield `<SBEP_DATA>${JSON.stringify({ action: "publish_content", ...action })}</SBEP_DATA>`;
  });
  const stream = await request(app).post("/api/ai-orchestrator/stream").set(auth(ownerId))
    .send({ message: "Publish my post", systemInstanceId: system!.id });
  expect(stream.status).toBe(200);
  expect(stream.text).toContain("WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD credentials required.");
  const base = `/api/system-instances/${system!.id}`;
  const direct = await request(app).post(`${base}/publish`).set(auth(ownerId)).send(action);
  expect(direct.status).toBe(422);
  expect(direct.body.errorMessage).toContain("WORDPRESS_APP_PASSWORD credentials required.");
  const retry = await request(app).post(`${base}/published-content/${direct.body.id}/retry`).set(auth(ownerId)).send({});
  expect(retry.status).toBe(200);
  expect(retry.body.status).toBe("failed");
  expect(retry.body.errorMessage).toContain("WORDPRESS_APP_PASSWORD credentials required.");
});

it("only shows workspace and system credentials in the owning business scope", async () => {
  const [workspace] = await db.insert(clientWorkspacesTable).values({ agencyUserId: ownerId, name: "Managed client", portalToken: `genesis-workspace-${ownerId}` }).returning();
  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, clientWorkspaceId: workspace!.id, name: "Client system" }).returning();
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "Client business", systemInstanceId: system!.id }).returning();
  const [mission] = await db.insert(ashMissionsTable).values({
    userId: ownerId, businessId: business!.id, goal: "Client checkout", status: "waiting_connection",
    steps: [{ title: "Launch", status: "pending", connectionWait: { input: { businessId: business!.id,
      connectorId: "stripe", action: "createCheckout", params: { productName: "Offer", amountCents: 500 } } } }],
  }).returning();
  expect((await request(app).get(`/api/missions/${mission!.id}`).set(auth(ownerId))).body.connectionProvider).toBe("stripe");
  const credentials = { STRIPE_SECRET_KEY: "sk_test_workspace" };
  expect((await saveConnection(mission!.id, credentials, otherId)).status).toBe(404);
  expect((await saveConnection(mission!.id, { ...credentials, WORDPRESS_APP_PASSWORD: "wrong" })).status).toBe(400);
  expect((await saveConnection(mission!.id, credentials)).body).toEqual({ saved: true });
  vi.spyOn(StripeConnector.prototype, "testConnection").mockResolvedValue({ ok: true, latencyMs: 1, message: "OK" });
  expect((await verify(mission!.id)).body.status).toBe("running");
  expect((await saveConnection(mission!.id, credentials)).status).toBe(409);
  const stripeAction = async (id: number) => {
    const response = await request(app).get("/api/capabilities").set(auth(ownerId)).query({ businessId: id, q: "stripe" });
    expect(response.status).toBe(200);
    return response.body.capabilities.find((c: { key: string }) => c.key === "payments")?.actions[0];
  };
  expect(await stripeAction(business!.id)).toMatchObject({ connection: "configured" });
  expect(await stripeAction(businessId)).toMatchObject({ connection: "required" });
  const systemConnections = (user: number) => request(app).get("/api/user-credentials/summary").query({ scope: "system" }).set(auth(user));
  const clientConnection = async () => (await systemConnections(ownerId)).body.find((row: { systemId: number }) => row.systemId === system!.id);
  const connection = await clientConnection();
  expect(connection).toEqual({
    id: expect.any(Number), systemId: system!.id, systemName: "Client system", credentialKey: "STRIPE_SECRET_KEY", status: "connected",
  });
  const overview = await request(app).get("/api/empire/overview").set(auth(ownerId));
  expect(overview.body.businesses).toContainEqual(expect.objectContaining({ id: business!.id, systemInstanceId: system!.id }));
  expect((await systemConnections(otherId)).body).toEqual([]);
  const credentialId = connection.id;
  const [shared] = await db.insert(userCredentialsTable).values({ userId: ownerId, credentialKey: "STRIPE_SECRET_KEY",
    clientWorkspaceId: workspace!.id, encryptedValue: encrypt("sk_test_shared"), status: "connected" }).returning();
  expect((await request(app).patch(`/api/user-credentials/${credentialId}`).set(auth(otherId)).send({ status: "disconnected" })).status).toBe(404);
  expect((await request(app).patch(`/api/user-credentials/${credentialId}`).set(auth(ownerId)).send({ status: "disconnected" })).status).toBe(204);
  expect((await clientConnection()).status).toBe("disconnected");
  expect(await stripeAction(business!.id)).toMatchObject({ connection: "required" });
  const [sharedAfter] = await db.select().from(userCredentialsTable).where(eq(userCredentialsTable.id, shared!.id));
  expect(sharedAfter?.status).toBe("connected");
});

it("keeps an exact pending launch when an earlier tool queues approval in the same turn", async () => {
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "Approval test", businessType: "other" }).returning();
  await db.insert(ashControlSettingsTable).values({ userId: ownerId, businessId: business!.id, level: "advisor" });
  const [mission] = await db.insert(ashMissionsTable).values({
    userId: ownerId, businessId: business!.id, goal: "Draft assets and a page", status: "running", steps: [{ title: "Launch", status: "pending" }],
  }).returning();
  const params = { title: "Saved offer", content: "Use this exact draft" };
  model.mockResolvedValueOnce({ content: "", model: "test", toolCalls: [
    { id: "asset", type: "function", function: { name: "register_asset", arguments: JSON.stringify({ name: "Draft", classKey: "document" }) } },
    { id: "launch", type: "function", function: { name: "launch", arguments: JSON.stringify({ connectorId: "wordpress", action: "createPage", params }) } },
  ] });
  const held = await run(mission!.id);
  expect(held.status).toBe("waiting_approval");
  expect(held.steps[0]?.connectionWait?.input).toMatchObject({ connectorId: "wordpress", action: "createPage", params, businessId: business!.id });
  expect((await request(app).post(`/api/approvals/${held.approvalId}/approve`).set(auth(ownerId)).send({})).status).toBe(200);
  expect((await run(held.id)).status).toBe("waiting_connection");
});

it("holds a launch until its owner verifies a connection, then requires approval and journals the exact receipt once", async () => {
  const params = { title: "Offer", content: "private-genesis-landing-copy" };
  const waiting = await start("wordpress", "createPage", params);
  expect(waiting.status).toBe("waiting_connection");
  const view = await request(app).get(`/api/missions/${waiting.id}`).set(auth(ownerId));
  expect(JSON.stringify(view.body)).not.toContain(params.content);
  expect((await verify(waiting.id, otherId)).status).toBe(404);
  expect((await verify(waiting.id)).status).toBe(422);
  await db.insert(userCredentialsTable).values(Object.entries({
    WORDPRESS_SITE_URL: "https://blog.example.com", WORDPRESS_USERNAME: "owner", WORDPRESS_APP_PASSWORD: "fixture",
  }).map(([credentialKey, value]) => ({ userId: ownerId, credentialKey, encryptedValue: encrypt(value), status: "connected" })));
  const test = vi.spyOn(WordPressConnector.prototype, "testConnection")
    .mockResolvedValueOnce({ ok: false, latencyMs: 1, message: "Unavailable" })
    .mockResolvedValueOnce({ ok: true, latencyMs: 1, message: "OK" });
  const execute = vi.spyOn(WordPressConnector.prototype, "execute").mockResolvedValue({ ok: true, data: { id: 72, url: "https://blog.example.com/offer" } });
  expect((await verify(waiting.id)).status).toBe(422);
  expect((await verify(waiting.id)).body.status).toBe("running");
  expect(test).toHaveBeenCalledTimes(2);
  const held = await run(waiting.id);
  expect(held.status).toBe("waiting_approval");
  expect(execute).not.toHaveBeenCalled();
  const approve = () => request(app).post(`/api/approvals/${held.approvalId}/approve`).set(auth(ownerId)).send({});
  expect((await approve()).status).toBe(200);
  expect((await approve()).status).toBe(400);
  expect(execute).toHaveBeenCalledExactlyOnceWith("createPage", params);
  const recorded = await run(waiting.id);
  expect(recorded.steps[0]?.connectionWait).toBeUndefined();
  const receipt = recorded.steps[0]?.actions?.[0];
  expect(receipt).toMatchObject({ status: "succeeded", providerReceipt: { provider: "wordpress", id: "72" }, assetId: expect.any(Number) });
  const [asset] = await db.select().from(canonicalAssets).where(eq(canonicalAssets.id, receipt!.assetId!));
  expect(asset).toMatchObject({ userId: ownerId, businessId });
  model.mockResolvedValueOnce({ content: "The offer draft is ready.", model: "test" });
  expect((await run(waiting.id)).status).toBe("completed");
  expect(execute).toHaveBeenCalledTimes(1);
});

it("invalidates an approval if the verified Stripe account changes before approval", async () => {
  const waiting = await start("stripe", "createCheckout", { productName: "Offer", amountCents: 500 });
  expect(waiting.status).toBe("waiting_connection");
  const [key] = await db.insert(userCredentialsTable).values({ userId: ownerId, credentialKey: "STRIPE_SECRET_KEY",
    encryptedValue: encrypt("sk_test_first"), status: "connected" }).returning();
  vi.spyOn(StripeConnector.prototype, "testConnection").mockResolvedValue({ ok: true, latencyMs: 1, message: "OK" });
  const execute = vi.spyOn(StripeConnector.prototype, "execute").mockResolvedValue({ ok: true, data: { sessionId: "cs_test_genesis", url: "https://checkout.stripe.com/test" } });
  expect((await verify(waiting.id)).status).toBe(200);
  const first = await run(waiting.id);
  expect(first.status).toBe("waiting_approval");
  await db.update(userCredentialsTable).set({ encryptedValue: encrypt("sk_test_replacement") }).where(eq(userCredentialsTable.id, key!.id));
  const approve = (id: number) => request(app).post(`/api/approvals/${id}/approve`).set(auth(ownerId)).send({});
  expect((await approve(first.approvalId!)).status).toBe(400);
  expect(execute).not.toHaveBeenCalled();
  expect((await verify(waiting.id)).status).toBe(200);
  const second = await run(waiting.id);
  expect(second.status).toBe("waiting_approval");
  expect(second.approvalId).not.toBe(first.approvalId);
  expect((await approve(second.approvalId!)).status).toBe(200);
  expect(execute).toHaveBeenCalledExactlyOnceWith("createCheckout", { productName: "Offer", amountCents: 500, currency: "usd" });
});
