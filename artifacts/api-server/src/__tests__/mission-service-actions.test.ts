/** Background missions run connected-service actions in the business's scope under ASH Control. */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq, inArray } from "drizzle-orm";
import { db, ashControlSettingsTable, ashMissionsTable, businessesTable, clientWorkspacesTable, customIntegrationsTable, pendingApprovalsTable, systemInstancesTable, userCredentialsTable, usersTable } from "@workspace/db";

const model = vi.hoisted(() => vi.fn());
vi.mock("../lib/openrouter", () => ({ complete: model, streamCompletion: vi.fn() }));
import app from "../app";
import { runMissionOnce } from "../lib/ash-missions/runner";
import { encrypt } from "../lib/crypto";
import { readConnectedService } from "../lib/connector-actions";
import { ShopifyConnector } from "../lib/connectors/shopify-connector";
import { transport } from "../lib/connectors/public-https";
import { actionKey, replayMissionAction } from "../lib/ash-missions/action-journal";
import { executeApprovedAction } from "../lib/approval-executor";
import { connectorScope, loadConnectorCredentials } from "../lib/connector-actions";

let ownerId: number;
let otherId: number;
let businessId: number;
let otherBusinessId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

beforeAll(async () => {
  const users = await db.insert(usersTable).values(["owner", "other"].map(role => ({
    email: `service-${role}-${Date.now()}@test.internal`, membershipStatus: "active",
  }))).returning();
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const [business, other] = await db.insert(businessesTable).values([
    { ownerId, name: "Store", businessType: "shopify", origin: "imported" },
    { ownerId: otherId, name: "Not yours", businessType: "shopify", origin: "imported" },
  ]).returning();
  businessId = business!.id;
  otherBusinessId = other!.id;
  await db.insert(userCredentialsTable).values([
    { userId: ownerId, credentialKey: "SHOPIFY_SHOP_DOMAIN", encryptedValue: encrypt("store.myshopify.com"), status: "connected" },
    { userId: ownerId, credentialKey: "SHOPIFY_ACCESS_TOKEN", encryptedValue: encrypt("shpat_owner"), status: "connected" },
  ]);
});

afterEach(() => { vi.restoreAllMocks(); model.mockReset(); });
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

async function missionCalling(args: Record<string, unknown>, options: { tool?: string; businessId?: number; retry?: boolean } = {}) {
  const tool = options.tool ?? "read_connected_service";
  const [mission] = await db.insert(ashMissionsTable).values({
    userId: ownerId, businessId: options.businessId ?? businessId, goal: "Keep the store running", status: "running",
    steps: [{ title: "Operate", status: "pending", ...(options.retry ? {
      actions: [{ key: actionKey(tool, args), tool, input: args, status: "retry_required" }],
    } : {}) }],
  }).returning();
  model.mockResolvedValueOnce({ content: "", model: "test", toolCalls: [{ id: "svc", type: "function",
    function: { name: tool, arguments: JSON.stringify(args) } }] })
    .mockResolvedValue({ content: "Done.", model: "test", toolCalls: [] });
  const [claimed] = await db.update(ashMissionsTable).set({ leaseUntil: new Date(Date.now() + 60_000) })
    .where(eq(ashMissionsTable.id, mission!.id)).returning();
  await runMissionOnce(claimed!);
  const [after] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission!.id));
  return after!;
}

it("shows the scoped read actions as available to background missions", async () => {
  const res = await request(app).get("/api/capabilities").set(auth(ownerId)).query({ businessId, q: "shopify getOrders" });
  expect(res.status).toBe(200);
  expect(res.body.capabilities).toContainEqual(expect.objectContaining({
    key: "store_reports", execution: "background", approvalMayApply: false,
    actions: expect.arrayContaining([expect.objectContaining({ id: "shopify:getOrders", connection: "configured", execution: "read" })]),
  }));
  expect((await request(app).get("/api/capabilities").set(auth(otherId)).query({ businessId })).status).toBe(404);
});

it("runs a read in the background with the business's own credentials", async () => {
  const execute = vi.spyOn(ShopifyConnector.prototype, "execute").mockImplementation(async function (this: ShopifyConnector) {
    expect((this as unknown as { creds: Record<string, string> }).creds["SHOPIFY_ACCESS_TOKEN"]).toBe("shpat_owner");
    return { ok: true, data: { count: 1 } };
  });
  const mission = await missionCalling({ connectorId: "shopify", action: "getOrders" });
  expect(execute).toHaveBeenCalledWith("getOrders", {});
  expect(mission.steps[0]!.status).toBe("done");
});

it("refuses cross-business reads and actions outside the read allowlist", async () => {
  const execute = vi.spyOn(ShopifyConnector.prototype, "execute");
  await missionCalling({ connectorId: "shopify", action: "getOrders", businessId: otherBusinessId });
  expect(await readConnectedService(ownerId, { connectorId: "shopify", action: "getOrders", businessId: otherBusinessId }))
    .toMatchObject({ error: "The business is unavailable." });
  expect(await readConnectedService(ownerId, { connectorId: "shopify", action: "createProduct", businessId }))
    .toMatchObject({ error: expect.stringContaining("unavailable") });
  expect(execute).not.toHaveBeenCalled();
});

it("uses only client credentials for a workspace business without a system", async () => {
  const [workspace] = await db.insert(clientWorkspacesTable).values({
    agencyUserId: ownerId, name: "Client shop", portalToken: `service-client-${ownerId}`,
  }).returning();
  const [business] = await db.insert(businessesTable).values({
    ownerId, name: "Client shop", clientWorkspaceId: workspace!.id,
  }).returning();
  const args = { connectorId: "shopify", action: "getOrders", businessId: business!.id };
  const execute = vi.spyOn(ShopifyConnector.prototype, "execute").mockResolvedValue({ ok: true, data: { count: 2 } });
  expect(await readConnectedService(ownerId, args)).toMatchObject({ error: expect.stringContaining("missing credentials") });
  expect(execute).not.toHaveBeenCalled();

  await db.insert(userCredentialsTable).values([
    { userId: ownerId, credentialKey: "SHOPIFY_SHOP_DOMAIN", encryptedValue: encrypt("client.myshopify.com"), clientWorkspaceId: workspace!.id },
    { userId: ownerId, credentialKey: "SHOPIFY_ACCESS_TOKEN", encryptedValue: encrypt("shpat_client"), clientWorkspaceId: workspace!.id },
  ].map(row => ({ ...row, status: "connected" })));
  expect(await readConnectedService(ownerId, args)).toMatchObject({ data: { count: 2 } });

  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "Account system" }).returning();
  await db.update(businessesTable).set({ systemInstanceId: system!.id }).where(eq(businessesTable.id, business!.id));
  expect(await readConnectedService(ownerId, args)).toMatchObject({ error: "The business is unavailable." });
  expect(execute).toHaveBeenCalledTimes(1);
});

it("never uses a disconnected credential", async () => {
  await db.update(userCredentialsTable).set({ status: "disconnected" })
    .where(and(eq(userCredentialsTable.userId, ownerId), eq(userCredentialsTable.credentialKey, "SHOPIFY_ACCESS_TOKEN")));
  const execute = vi.spyOn(ShopifyConnector.prototype, "execute");
  expect(await readConnectedService(ownerId, { connectorId: "shopify", action: "getOrders", businessId }))
    .toMatchObject({ error: expect.stringContaining("missing credentials") });
  expect(execute).not.toHaveBeenCalled();
});

it("reports Shopify inventory sync as manual and never reports a product listing as a sync", async () => {
  const connector = new ShopifyConnector({ SHOPIFY_SHOP_DOMAIN: "store.myshopify.com", SHOPIFY_ACCESS_TOKEN: "shpat_owner" });
  expect(connector.describe().actionMeta.syncInventory).toBe("manual_required");
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  expect(await connector.execute("syncInventory", {})).toMatchObject({ ok: false, error: expect.stringContaining("requires") });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("uses the protected HTTPS transport and refuses Shopify redirects", async () => {
  const connector = new ShopifyConnector({ SHOPIFY_SHOP_DOMAIN: "store.myshopify.com", SHOPIFY_ACCESS_TOKEN: "shpat_owner" });
  const send = vi.spyOn(transport, "send").mockResolvedValue({ status: 302, text: "" });
  expect(await connector.execute("getOrders", {})).toMatchObject({ ok: false, error: "Shopify 302" });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0].searchParams.get("fields")).toBe("id");
});

it("keeps legacy integration retry keys and queues client-workspace integrations for approval", async () => {
  const tool = "run_integration_action";
  const args = { integration: "health", action: "getStatus", params: {} };
  await db.insert(customIntegrationsTable).values({
    userId: ownerId, name: "Health", key: "health", status: "approved", baseUrl: "https://example.com",
    auth: { type: "none" }, actions: [{ name: "getStatus", path: "/status", method: "GET", description: "Read status" }], capabilities: ["health_checks"],
  });
  const send = vi.spyOn(transport, "send").mockResolvedValue({ status: 200, text: "{}" });
  await db.insert(ashControlSettingsTable).values({ userId: ownerId, level: "operator", approvalRequired: [] });
  const completed = await missionCalling(args, { tool, retry: true });
  expect(completed.steps[0]?.actions).toMatchObject([{ key: actionKey(tool, args), status: "succeeded" }]);
  expect(send).toHaveBeenCalledTimes(1);

  const [workspace] = await db.insert(clientWorkspacesTable).values({
    agencyUserId: ownerId, name: "Another client", portalToken: `service-other-client-${ownerId}`,
  }).returning();
  const [client] = await db.insert(businessesTable).values({
    ownerId, name: "Client podcast", clientWorkspaceId: workspace!.id,
  }).returning();
  await db.update(ashControlSettingsTable).set({ level: "advisor" }).where(eq(ashControlSettingsTable.userId, ownerId));
  const capabilities = await request(app).get("/api/capabilities").set(auth(ownerId)).query({ businessId: client!.id, q: "health" });
  expect(capabilities.status).toBe(200);
  expect(capabilities.body.capabilities).toContainEqual(expect.objectContaining({ key: "health_checks", status: "ready" }));
  const queued = await missionCalling(args, { tool, businessId: client!.id });
  expect(queued.approvalId).not.toBeNull();
  expect(queued.steps[0]?.status).toBe("pending");
  expect(send).toHaveBeenCalledTimes(1);
});

it("never promotes a deleted workspace's credentials to the owner account", async () => {
  const [workspace] = await db.insert(clientWorkspacesTable).values({
    agencyUserId: ownerId, name: "Departing client", portalToken: `departing-${ownerId}`,
  }).returning();
  const key = "STRIPE_SECRET_KEY";
  await db.insert(userCredentialsTable).values([
    { userId: ownerId, credentialKey: key, encryptedValue: encrypt("test_account"), status: "connected" },
    { userId: ownerId, credentialKey: key, encryptedValue: encrypt("test_client"), status: "connected", clientWorkspaceId: workspace!.id },
  ]);
  const url = `/api/clients/${workspace!.id}`;
  expect((await request(app).delete(url).set(auth(otherId))).status).toBe(403);
  expect((await request(app).delete(url).set(auth(ownerId))).status).toBe(204);
  expect(await loadConnectorCredentials((await connectorScope(ownerId, null))!, [key])).toEqual({ [key]: "test_account" });
});

it("classifies a shadowed business integration action with the mission business before approval", async () => {
  const key = `shadowed_ops_${ownerId}`;
  await db.insert(customIntegrationsTable).values([
    {
      userId: ownerId, name: "Shadowed Ops", key, status: "approved", baseUrl: "https://example.com",
      auth: { type: "none" }, actions: [{ name: "listItems", path: "/items", method: "GET", description: "Read items" }],
    },
    {
      userId: ownerId, businessId, name: "Shadowed Ops", key, status: "approved", baseUrl: "https://example.com",
      auth: { type: "none" }, actions: [{ name: "publishItem", path: "/items", method: "POST", description: "Publish item", kind: "publish" }],
    },
  ]);
  await db.update(ashControlSettingsTable).set({ level: "operator", approvalRequired: ["publish"] }).where(eq(ashControlSettingsTable.userId, ownerId));
  const send = vi.spyOn(transport, "send").mockResolvedValue({ status: 200, text: "{}" });
  const originalArgs = { integration: key, action: "publishItem", params: {} };
  const mission = await missionCalling(originalArgs, { tool: "run_integration_action" });
  expect(mission.status).toBe("waiting_approval");
  expect(mission.approvalId).not.toBeNull();
  expect(send).not.toHaveBeenCalled();

  const [approval] = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, mission.approvalId!));
  expect((approval?.payload as Record<string, unknown>)["args"]).toMatchObject(originalArgs);
  expect(((approval?.payload as Record<string, unknown>)["executionArgs"] as Record<string, unknown>)["businessId"]).toBe(businessId);
  const execution = await executeApprovedAction(approval!);
  expect(execution.executed).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  const [afterExecution] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission.id));
  expect(afterExecution?.steps[0]?.actions?.[0]).toMatchObject({ key: actionKey("run_integration_action", originalArgs), status: "succeeded" });
  await db.update(ashMissionsTable).set({ status: "running" }).where(eq(ashMissionsTable.id, mission.id));
  expect(await replayMissionAction(ownerId, mission.id, 0, "run_integration_action", originalArgs)).not.toBeNull();
});
