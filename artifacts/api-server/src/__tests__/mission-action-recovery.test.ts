import { afterAll, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
const model = vi.hoisted(() => vi.fn());
vi.mock("../lib/openrouter", () => ({ complete: model, streamCompletion: vi.fn() }));
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, ashMissionsTable, usersTable } from "@workspace/db";
import app from "../app";
import { runMissionAction } from "../lib/ash-missions/action-journal";
import { ownerMissionAction } from "../lib/ash-missions";
import { runLaunchAction } from "../lib/launch";
import { claimDueMissions, runMissionOnce } from "../lib/ash-missions/runner";

let userId: number;
let otherId: number;
let id: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `recovery_${stamp}@test.internal`, membershipStatus: "active" },
    { email: `recovery_other_${stamp}@test.internal`, membershipStatus: "active" },
  ]).returning();
  userId = users[0]!.id;
  otherId = users[1]!.id;
  const [mission] = await db.insert(ashMissionsTable).values({
    userId, goal: "Publish the approved offer", status: "running", steps: [{ title: "Publish", status: "pending" }],
  }).returning();
  id = mission!.id;
});

afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [userId, otherId])); });

it("replays the durable result when a worker retries a completed action with reordered arguments", async () => {
  const provider = vi.fn().mockResolvedValue({ url: "https://example.com/published" });
  await runMissionAction(userId, id, 0, "launch", { connector: "test", params: { b: 2, a: 1 } }, provider);
  const result = await runMissionAction(userId, id, 0, "launch", { params: { a: 1, b: 2 }, connector: "test" }, provider);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(result).toEqual({ url: "https://example.com/published" });
});

it("lets ASH correct an invalid checkout without asking the owner to reconcile a provider call", async () => {
  const invalid = { connectorId: "stripe", action: "createCheckout", params: { productName: "Offer" } };
  const result = await runMissionAction(userId, id, 0, "launch", invalid, () => runLaunchAction(userId, invalid));
  expect(result).toMatchObject({ error: expect.stringContaining("explicit USD price") });
  const [mission] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id));
  expect(mission?.steps[0]?.actions?.some(action => action.status === "started")).toBe(false);
});


it("treats evidenceless research as a safe failure instead of uncertain reconciliation", async () => {
  const [mission] = await db.insert(ashMissionsTable).values({
    userId, goal: "Research a new niche", status: "running", steps: [{ title: "Research", status: "pending" }],
  }).returning();
  const result = await runMissionAction(userId, mission!.id, 0, "research", { query: "No evidence niche" }, async () => ({ error: "No web evidence was retrieved." }));
  expect(result).toMatchObject({ error: "No web evidence was retrieved." });
  expect(result).not.toMatchObject({ reconciliationRequired: true });
  const [saved] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission!.id));
  expect(saved?.steps[0]?.actions?.some((action) => action.status === "started")).toBe(false);
});

it("persists an uncertain network result across worker recovery and requires the owner's reconciliation", async () => {
  const provider = vi.fn().mockRejectedValue(new Error("connection lost after commit"));
  const result = await runMissionAction(userId, id, 0, "launch", { title: "Another offer" }, provider);
  expect(result).toMatchObject({ reconciliationRequired: true });
  const claimed = (await claimDueMissions(100)).find(m => m.id === id)!;
  await runMissionOnce(claimed);
  const [recovered] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id));
  expect(recovered!.status).toBe("waiting_owner");
  expect(await ownerMissionAction(userId, id, "resume")).toMatchObject({ status: 409 });
  const retry = await runMissionAction(userId, id, 0, "launch", { title: "Another offer" }, provider);
  expect(retry).toMatchObject({ error: expect.any(String) });
  expect(provider).toHaveBeenCalledTimes(1);
  const key = recovered!.steps[0]!.actions!.find(a => a.status === "started")!.key;
  expect((await request(app).post(`/api/missions/${id}/actions/${key}/resolve`).set(auth(otherId)).send({ resolution: "retry", note: "Checked provider" })).status).toBe(404);
  expect((await request(app).post(`/api/missions/${id}/actions/${key}/resolve`).set(auth(userId)).send({ resolution: "done", note: "Provider reference test_123" })).status).toBe(200);
  expect("mission" in await ownerMissionAction(userId, id, "resume")).toBe(true);
  const saved = await runMissionAction(userId, id, 0, "launch", { title: "Another offer" }, provider);
  expect(saved).toMatchObject({ ownerConfirmed: true });
  expect(provider).toHaveBeenCalledTimes(1);
});

it("serializes concurrent calls before their side effects", async () => {
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const provider = vi.fn(async () => { entered(); await held; return { ok: true }; });
  const first = runMissionAction(userId, id, 0, "launch", { title: "Concurrent" }, provider);
  await started;
  const second = await runMissionAction(userId, id, 0, "launch", { title: "Concurrent" }, provider);
  expect(second).toMatchObject({ reconciliationRequired: true });
  release();
  await first;
  expect(provider).toHaveBeenCalledTimes(1);
});

it("blocks reconciliation while the inbox request still owns the approval", async () => {
  const approvalId = 2147483647;
  const result = await runMissionAction(userId, id, 0, "launch", { title: "Approved offer" },
    async () => { throw new Error("Provider response lost"); }, approvalId);
  const key = (result as { actionKey: string }).actionKey;
  await ownerMissionAction(userId, id, "pause");
  const resolve = () => request(app).post(`/api/missions/${id}/actions/${key}/resolve`)
    .set(auth(userId)).send({ resolution: "retry", note: "Checked the provider" });
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('approval_approve'), ${approvalId}::int)`);
    expect((await resolve()).status).toBe(409);
  });
  expect((await resolve()).status).toBe(200);
});

it("keeps a safe retry as unfinished work even when a prior draft succeeded", async () => {
  const [mission] = await db.insert(ashMissionsTable).values({
    userId, goal: "Save and publish the offer", status: "running", steps: [{ title: "Save and publish", status: "pending" }],
  }).returning();
  const missionId = mission!.id;
  await runMissionAction(userId, missionId, 0, "register_asset", { name: "Draft" }, async () => ({ id: 1 }));
  const input = { title: "Offer", privateDelivery: "private-retry-fixture" };
  const provider = vi.fn().mockRejectedValueOnce(new Error("Lost response")).mockResolvedValue({ published: true });
  const failed = await runMissionAction(userId, missionId, 0, "launch", input, provider) as { actionKey: string };
  await db.update(ashMissionsTable).set({ status: "waiting_owner", leaseUntil: null }).where(eq(ashMissionsTable.id, missionId));
  const resolved = await request(app).post(`/api/missions/${missionId}/actions/${failed.actionKey}/resolve`)
    .set(auth(userId)).send({ resolution: "retry", note: "The provider confirms publication never happened" });
  expect(resolved.status).toBe(200);
  expect(resolved.body.steps[0].actions[1]).toMatchObject({ status: "retry_required" });
  expect(resolved.body.steps[0].actions[1]).not.toHaveProperty("input");
  for (const path of ["/api/missions", `/api/missions/${missionId}`, `/api/missions/${missionId}/dashboard`]) {
    const response = await request(app).get(path).set(auth(userId));
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain("private-retry-fixture");
  }
  await ownerMissionAction(userId, missionId, "resume");
  const due = async () => {
    await db.update(ashMissionsTable).set({ nextRunAt: new Date(0), leaseUntil: null }).where(eq(ashMissionsTable.id, missionId));
    const claimed = (await claimDueMissions(100)).find(m => m.id === missionId)!;
    await runMissionOnce(claimed);
    const [saved] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, missionId));
    return saved!;
  };
  model.mockResolvedValueOnce({ content: "The draft is saved.", model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  const unfinished = await due();
  expect(unfinished.steps[0]?.status).toBe("pending");
  expect(unfinished.failureCount).toBe(1);
  expect(model.mock.calls[0]?.[0].messages[0].content).toContain("private-retry-fixture");
  expect(provider).toHaveBeenCalledTimes(1);
  expect(await runMissionAction(userId, missionId, 0, "launch", { ...input, title: "Changed offer" }, provider))
    .toMatchObject({ error: expect.stringContaining("exact outstanding action") });
  expect(provider).toHaveBeenCalledTimes(1);

  // Recovered workers retain the original action identity and execute it once.
  expect(await runMissionAction(userId, missionId, 0, "launch", input, provider)).toEqual({ published: true });
  model.mockResolvedValueOnce({ content: "The draft is saved and the offer is published.", model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  expect((await due()).status).toBe("completed");
  expect(provider).toHaveBeenCalledTimes(2);
  expect(await runMissionAction(userId, missionId, 0, "launch", input, provider)).toMatchObject({ error: expect.any(String) });
  expect(provider).toHaveBeenCalledTimes(2);
});

it("leaves the milestone open when the final model response requests an undispatched action", async () => {
  const [mission] = await db.insert(ashMissionsTable).values({
    userId, goal: "Find the business and publish the approved offer", status: "running",
    steps: [{ title: "Publish the offer", status: "pending" }],
  }).returning();
  const answer = (name: string) => ({ content: "", model: "test", toolCalls: [{ id: `call-${name}`, type: "function", function: { name, arguments: "{}" } }] });
  for (let round = 0; round < 6; round++) model.mockResolvedValueOnce(answer("list_businesses"));
  model.mockResolvedValueOnce(answer("launch"));
  const claimed = (await claimDueMissions(100)).find(m => m.id === mission!.id)!;
  await runMissionOnce(claimed);
  const [saved] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, mission!.id));
  expect(saved?.status).toBe("running");
  expect(saved?.steps[0]?.status).toBe("pending");
  expect(saved?.failureCount).toBe(1);
  expect(saved?.log?.at(-1)?.message).toContain("tool limit with work remaining");
});
