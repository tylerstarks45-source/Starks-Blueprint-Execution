/**
 * ASH Control (autonomy levels, approvals for held-back actions, spend limits)
 * and missions (planning, background steps, owner pauses, approval resumes).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

// Business DNA inference runs in the background after a business is created; answer it here so it
// can't take a reply queued for the call under test.
const { queued } = vi.hoisted(() => ({ queued: vi.fn() }));
vi.mock("../lib/openrouter", () => ({
  complete: (opts: { systemPrompt?: string }) => (String(opts?.systemPrompt ?? "").startsWith("You infer likely business facts")
    ? Promise.resolve({ content: "{}", model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null })
    : queued(opts)),
  streamCompletion: vi.fn(),
}));

import app from "../app";
import { db, usersTable, businessesTable, ashMissionsTable, ashSpendEventsTable, pendingApprovalsTable, ashKnowledgeEntriesTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { decide } from "../lib/ash-control/policy";
import { runAshAgent, runAshTurn } from "../lib/ash-agent";
import { claimDueMissions, runMissionOnce } from "../lib/ash-missions/runner";

const mockComplete = queued;
let ownerId: number;
let otherId: number;
let bizId: number;
const token = (id: number) => jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
const as = (id: number) => ({ Authorization: `Bearer ${token(id)}` });
const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null };
const toolCall = (name: string, args: Record<string, unknown>) => ({
  content: "", model: "test", ...usage, toolCalls: [{ id: `c-${Math.random()}`, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }],
});
const reply = (content: string) => ({ content, model: "test", ...usage });
const setLevel = (level: string, extra: Record<string, unknown> = {}) =>
  request(app).put("/api/ash-control").set(as(ownerId)).send({ level, approvalRequired: ["spend", "delete", "legal"], ...extra });
const ownerBusinesses = () => db.select().from(businessesTable).where(eq(businessesTable.ownerId, ownerId));

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `ctl_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `ctl_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  const b = await request(app).post("/api/empire/businesses").set(as(ownerId)).send({ name: "Control Co", typeKey: "saas" });
  bizId = b.body.business.id;
}, 120_000);

afterAll(async () => {
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, [ownerId, otherId]));
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
});

beforeEach(() => mockComplete.mockReset());

describe("ASH Control settings", () => {
  it("defaults to co-pilot and keeps settings per owner", async () => {
    const def = await request(app).get("/api/ash-control").set(as(ownerId));
    expect(def.status).toBe(200);
    expect(def.body.isDefault).toBe(true);
    expect(def.body.account.level).toBe("copilot");

    expect((await setLevel("operator", { dailySpendLimitCents: 5000 })).status).toBe(200);
    expect((await setLevel("operator", { dailySpendLimitCents: 6000 })).body.dailySpendLimitCents).toBe(6000);
    expect((await request(app).put("/api/ash-control").set(as(ownerId)).send({ level: "god" })).status).toBe(400);

    const o = await request(app).put(`/api/ash-control/businesses/${bizId}`).set(as(ownerId)).send({ level: "advisor" });
    expect(o.status).toBe(200);
    expect((await request(app).put(`/api/ash-control/businesses/${bizId}`).set(as(otherId)).send({ level: "autopilot" })).status).toBe(404);

    const mine = await request(app).get("/api/ash-control").set(as(ownerId));
    expect(mine.body.account.level).toBe("operator");
    expect(mine.body.businesses.find((b: { businessId: number }) => b.businessId === bizId).override.level).toBe("advisor");
    const theirs = await request(app).get("/api/ash-control").set(as(otherId));
    expect(theirs.body.isDefault).toBe(true);
    expect(theirs.body.businesses).toHaveLength(0);

    expect((await request(app).delete(`/api/ash-control/businesses/${bizId}`).set(as(ownerId))).status).toBe(204);
  });

  it("decides allow / approve / block by level, action kind and spend limits", async () => {
    const d = (kind: Parameters<typeof decide>[0]["kind"], interactive = false, extra = {}) =>
      decide({ userId: ownerId, businessId: null, kind, interactive, ...extra }).then((r) => r.decision);

    await setLevel("advisor");
    expect(await d("read")).toBe("allow");
    expect(await d("build")).toBe("approve");
    expect(await d("build", true, { clientTool: true })).toBe("block");

    await setLevel("copilot");
    expect(await d("build")).toBe("allow");
    expect(await d("publish")).toBe("approve");
    expect(await d("publish", true)).toBe("allow");
    expect(await d("delete", true)).toBe("approve");
    expect(await d("spend", true)).toBe("approve");

    await setLevel("operator");
    expect(await d("publish")).toBe("allow");
    expect(await d("spend")).toBe("approve");

    await setLevel("autopilot", { approvalRequired: [], dailySpendLimitCents: 1000 });
    expect(await d("spend", false, { costCents: 500 })).toBe("allow");
    await db.insert(ashSpendEventsTable).values({ userId: ownerId, amountCents: 800, description: "test domain" });
    expect(await d("spend", false, { costCents: 500 })).toBe("approve");
    expect(await d("legal")).toBe("approve");
    await db.delete(ashSpendEventsTable).where(eq(ashSpendEventsTable.userId, ownerId));
  });
});

describe("ASH tool gating", () => {
  it("queues a held-back action for approval and runs it when the owner approves", async () => {
    await setLevel("advisor");
    mockComplete
      .mockResolvedValueOnce(toolCall("create_business", { name: "Queued Biz", typeKey: "saas" }))
      .mockResolvedValueOnce(reply("Queued for your approval."));
    const turn = await runAshTurn({ userId: ownerId, message: "start Queued Biz", history: [] });
    const step = turn.steps.find((s) => s.tool === "create_business")!;
    expect(step.approvalId).toBeTypeOf("number");
    expect((await ownerBusinesses()).some((b) => b.name === "Queued Biz")).toBe(false);

    expect((await request(app).post(`/api/approvals/${step.approvalId}/approve`).set(as(otherId))).status).toBe(404);
    const ok = await request(app).post(`/api/approvals/${step.approvalId}/approve`).set(as(ownerId));
    expect(ok.status).toBe(200);
    expect(ok.body.executedAt).not.toBeNull();
    expect((await ownerBusinesses()).some((b) => b.name === "Queued Biz")).toBe(true);
  });


  it("queues mission research when the mission business requires build approval", async () => {
    await setLevel("copilot");
    expect((await request(app).put(`/api/ash-control/businesses/${bizId}`).set(as(ownerId)).send({ level: "advisor" })).status).toBe(200);
    try {
      const [mission] = await db.insert(ashMissionsTable).values({
        userId: ownerId,
        businessId: bizId,
        goal: "Research Control Co's market",
        status: "running",
        steps: [{ title: "Research", status: "pending" }],
      }).returning({ id: ashMissionsTable.id });
      await db.update(usersTable).set({ creditsBalance: 100 }).where(eq(usersTable.id, ownerId));
      mockComplete
        .mockResolvedValueOnce(toolCall("research", { query: "Control Co market research" }))
        .mockResolvedValueOnce(reply("Waiting for approval."));
      const report = await runAshAgent({
        userId: ownerId,
        systemPrompt: "Test mission agent",
        messages: [{ role: "user", content: "Research the market" }],
        models: ["test/model"],
        control: { interactive: false, missionId: mission!.id, stepIndex: 0, businessId: bizId },
      });
      const step = report.steps.find((item) => item.tool === "research");
      expect(step?.approvalId).toBeTypeOf("number");
    } finally {
      await request(app).delete(`/api/ash-control/businesses/${bizId}`).set(as(ownerId));
    }
  });


  it("lets a business operator override authorize mission research persistence", async () => {
    await setLevel("advisor");
    expect((await request(app).put(`/api/ash-control/businesses/${bizId}`).set(as(ownerId)).send({ level: "operator" })).status).toBe(200);
    try {
      const [mission] = await db.insert(ashMissionsTable).values({
        userId: ownerId,
        businessId: bizId,
        goal: "Research Control Co's market",
        status: "running",
        steps: [{ title: "Research", status: "pending" }],
      }).returning({ id: ashMissionsTable.id });
      mockComplete
        .mockResolvedValueOnce(toolCall("research", { query: "Control Co market research" }))
        .mockResolvedValueOnce(reply(JSON.stringify({ steps: [{ query: "control co market", purpose: "primary" }] })))
        .mockResolvedValueOnce(reply("According to example.com, Control Co's niche is expanding."))
        .mockResolvedValueOnce(reply(JSON.stringify({
          title: "Control Co market research",
          summary: "Control Co's niche is expanding according to cited evidence.",
          keyFindings: ["The niche is expanding"],
          tags: ["control co"],
          confidenceScore: 80,
        })))
        .mockResolvedValueOnce(reply("Research complete."));
      const report = await runAshAgent({
        userId: ownerId,
        systemPrompt: "Test mission agent",
        messages: [{ role: "user", content: "Research the market" }],
        models: ["test/model"],
        control: { interactive: false, missionId: mission!.id, stepIndex: 0, businessId: bizId },
      });
      const step = report.steps.find((item) => item.tool === "research");
      expect(step).toMatchObject({ ok: true });
      expect(step?.approvalId).toBeUndefined();
      const entries = await db.select().from(ashKnowledgeEntriesTable).where(eq(ashKnowledgeEntriesTable.userId, ownerId));
      expect(entries.some((entry) => entry.businessId === bizId && entry.title === "Control Co market research")).toBe(true);
    } finally {
      await db.delete(ashKnowledgeEntriesTable).where(eq(ashKnowledgeEntriesTable.userId, ownerId));
      await request(app).delete(`/api/ash-control/businesses/${bizId}`).set(as(ownerId));
    }
  });

  it("lets co-pilot build directly in chat", async () => {
    await setLevel("copilot");
    mockComplete
      .mockResolvedValueOnce(toolCall("create_business", { name: "Direct Biz", typeKey: "saas" }))
      .mockResolvedValueOnce(reply("Done."));
    const turn = await runAshTurn({ userId: ownerId, message: "start Direct Biz", history: [] });
    expect(turn.steps[0]).toMatchObject({ tool: "create_business", ok: true });
    expect(turn.steps[0]!.approvalId).toBeUndefined();
    expect((await ownerBusinesses()).some((b) => b.name === "Direct Biz")).toBe(true);
  });
});

describe("missions", () => {
  const runDue = async (id: number) => {
    await db.update(ashMissionsTable).set({ nextRunAt: new Date(0), leaseUntil: null }).where(eq(ashMissionsTable.id, id));
    const claimed = await claimDueMissions(50);
    const m = claimed.find((x) => x.id === id)!;
    expect(m).toBeDefined();
    await runMissionOnce(m);
    const [after] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id));
    return after!;
  };

  it("is scoped to the owner", async () => {
    const m = await request(app).post("/api/missions").set(as(ownerId)).send({ goal: "Grow Control Co", businessId: bizId });
    expect(m.status).toBe(201);
    expect((await request(app).get(`/api/missions/${m.body.id}`).set(as(otherId))).status).toBe(404);
    expect((await request(app).post(`/api/missions/${m.body.id}/cancel`).set(as(otherId))).status).toBe(404);
    expect((await request(app).post("/api/missions").set(as(otherId)).send({ goal: "Hijack", businessId: bizId })).status).toBe(404);
    expect((await request(app).get("/api/missions").set(as(otherId))).body).toHaveLength(0);
    expect((await request(app).post(`/api/missions/${m.body.id}/cancel`).set(as(ownerId))).body.status).toBe("cancelled");
  });

  it("plans, works step by step, waits for approval and finishes", async () => {
    await setLevel("copilot");
    const created = await request(app).post("/api/missions").set(as(ownerId)).send({ goal: "Add two income streams to Control Co", businessId: bizId });
    const id = created.body.id as number;

    mockComplete.mockResolvedValueOnce(reply('{"steps": ["Add a subscription stream", "Schedule a launch post"]}'));
    let m = await runDue(id);
    expect(m.status).toBe("running");
    expect(m.steps.map((s) => s.title)).toEqual(["Add a subscription stream", "Schedule a launch post"]);

    // A second claim while leased returns nothing.
    await db.update(ashMissionsTable).set({ nextRunAt: new Date(0), leaseUntil: null }).where(eq(ashMissionsTable.id, id));
    expect((await claimDueMissions(50)).some((x) => x.id === id)).toBe(true);
    expect((await claimDueMissions(50)).some((x) => x.id === id)).toBe(false);

    mockComplete
      .mockResolvedValueOnce(toolCall("add_income_stream", { businessId: bizId, title: "Pro plan", streamType: "subscriptions" }))
      .mockResolvedValueOnce(reply("Added the Pro plan stream (projected)."));
    m = await runDue(id);
    expect(m.steps[0]!.status).toBe("done");
    expect(m.status).toBe("running");

    // Background work at advisor level gets queued, and the mission waits.
    await setLevel("advisor");
    mockComplete
      .mockResolvedValueOnce(toolCall("register_asset", { name: "Launch post draft", classKey: "document", businessId: bizId }))
      .mockResolvedValueOnce(reply("Queued the draft for approval."));
    m = await runDue(id);
    expect(m.status).toBe("waiting_approval");
    expect(m.approvalId).toBeTypeOf("number");
    const [approval] = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, m.approvalId!));
    expect(approval!.category).toBe("ashAction");
    expect((approval!.payload as { missionId: number }).missionId).toBe(id);

    expect((await request(app).post(`/api/approvals/${m.approvalId}/reject`).set(as(ownerId))).status).toBe(200);
    [m] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id)) as [typeof m];
    expect(m.status).toBe("running");
    expect(m.log.some((e) => e.message.includes("rejected"))).toBe(true);

    await setLevel("copilot");
    mockComplete.mockResolvedValueOnce(reply("Wrote the launch post plan in the mission notes instead."));
    m = await runDue(id);
    expect(m.steps[1]!.status).toBe("pending");
    expect(m.failureCount).toBe(1);
    mockComplete
      .mockResolvedValueOnce(toolCall("register_asset", { name: "Revised launch plan", classKey: "document", businessId: bizId }))
      .mockResolvedValueOnce(reply("Saved the revised launch plan."));
    m = await runDue(id);
    expect(m.status).toBe("completed");
    expect(m.completedAt).not.toBeNull();
  });

  it.each([true, false])("distinguishes whole-milestone confirmation from a prerequisite (%s)", async (completesStep) => {
    const created = await request(app).post("/api/missions").set(as(ownerId)).send({ goal: "Open a Stripe account for Control Co", businessId: bizId });
    const id = created.body.id as number;
    const step = completesStep ? "Ask the owner to create the Stripe account" : "Connect Stripe and save the offer";
    mockComplete.mockResolvedValueOnce(reply(JSON.stringify({ steps: [step] })));
    await runDue(id);
    mockComplete
      .mockResolvedValueOnce(toolCall("request_owner_action", { message: "Create a Stripe account and connect it on Connections." }))
      .mockResolvedValueOnce(reply("Waiting on the owner."));
    let m = await runDue(id);
    expect(m.status).toBe("waiting_owner");
    expect(m.waitingFor).toContain("Stripe");

    expect((await request(app).post(`/api/missions/${id}/pause`).set(as(ownerId))).body.status).toBe("paused");
    expect((await request(app).post(`/api/missions/${id}/resume`).set(as(ownerId))).status).toBe(409);
    const resume = (data: Record<string, unknown>) => request(app).post(`/api/missions/${id}/resume`).set(as(ownerId)).send(data);
    expect((await resume({ note: "Any updates?" })).status).toBe(409);
    expect((await resume({ note: "Completed", confirmRequestedAt: "stale-request" })).status).toBe(409);
    const resumed = await resume({ note: "Done, Stripe is connected", confirmRequestedAt: m.steps[0]!.ownerAction!.requestedAt, completesStep });
    expect(resumed.body.status).toBe("running");
    expect(resumed.body.log.some((e: { message: string }) => e.message.includes("Stripe is connected"))).toBe(true);
    expect((await request(app).post(`/api/missions/${id}/resume`).set(as(ownerId))).status).toBe(409);
    expect(resumed.body.steps[0].ownerAction.confirmation).toMatchObject({ note: "Done, Stripe is connected", completesStep });
    mockComplete.mockResolvedValueOnce(reply("Recorded your confirmation that Stripe is connected."));
    m = await runDue(id);
    expect(mockComplete.mock.calls.at(-1)?.[0].messages[0].content).toContain("Done, Stripe is connected");
    if (!completesStep) {
      expect(m.steps[0]?.status).toBe("pending");
      mockComplete
        .mockResolvedValueOnce(toolCall("register_asset", { name: "Approved offer", classKey: "document", businessId: bizId }))
        .mockResolvedValueOnce(reply("Saved the offer."));
      m = await runDue(id);
    }
    expect(m.status).toBe("completed");
    expect(m.steps[0]?.status).toBe("done");
  });

  it("does not let a paused mission be overwritten by an in-flight step", async () => {
    const created = await request(app).post("/api/missions").set(as(ownerId)).send({ goal: "Research pricing", businessId: bizId });
    const id = created.body.id as number;
    await db.update(ashMissionsTable).set({ nextRunAt: new Date(0) }).where(eq(ashMissionsTable.id, id));
    const [m] = (await claimDueMissions(50)).filter((x) => x.id === id);
    await request(app).post(`/api/missions/${id}/pause`).set(as(ownerId));
    mockComplete.mockResolvedValueOnce(reply('{"steps": ["Look up competitor pricing"]}'));
    await runMissionOnce(m!);
    const [after] = await db.select().from(ashMissionsTable).where(and(eq(ashMissionsTable.id, id)));
    expect(after!.status).toBe("paused");
    expect(after!.leaseUntil).toBeNull();
  });
  const plannedMission = async (goal: string, steps: string[]) => {
    const created = await request(app).post("/api/missions").set(as(ownerId)).send({ goal, businessId: bizId });
    mockComplete.mockResolvedValueOnce(reply(JSON.stringify({ steps })));
    await runDue(created.body.id);
    return created.body.id as number;
  };

  it("retries a step whose tool failed instead of marking it done", async () => {
    await setLevel("copilot");
    const id = await plannedMission("Check settings", ["Read ASH Control"]);
    mockComplete
      .mockResolvedValueOnce(toolCall("get_ash_control", { businessId: 999999999 }))
      .mockResolvedValueOnce(reply("Checked."));
    const m = await runDue(id);
    expect(m.steps[0]!.status).toBe("pending");
    expect(m.failureCount).toBe(1);
    expect(m.status).toBe("running");
  });

  it("rejects a cancelled mission's pending approvals so they can't run later", async () => {
    await setLevel("advisor");
    const id = await plannedMission("Save a draft", ["Save the draft"]);
    mockComplete
      .mockResolvedValueOnce(toolCall("register_asset", { name: "Cancelled draft", classKey: "document", businessId: bizId }))
      .mockResolvedValueOnce(reply("Queued."));
    const m = await runDue(id);
    expect(m.status).toBe("waiting_approval");
    expect((await request(app).post(`/api/missions/${id}/cancel`).set(as(ownerId))).body.status).toBe("cancelled");
    const [a] = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.id, m.approvalId!));
    expect(a!.status).toBe("rejected");
    expect((await request(app).post(`/api/approvals/${m.approvalId}/approve`).set(as(ownerId))).status).not.toBe(200);
  });

  it("pauses a suspended account's mission without running it", async () => {
    await setLevel("copilot");
    const id = await plannedMission("Suspended work", ["Do the work"]);
    await db.update(usersTable).set({ active: false }).where(eq(usersTable.id, ownerId));
    try {
      mockComplete.mockClear();
      const m = await runDue(id);
      expect(m.status).toBe("paused");
      expect(mockComplete).not.toHaveBeenCalled();
    } finally {
      await db.update(usersTable).set({ active: true }).where(eq(usersTable.id, ownerId));
    }
  });

  it("stops writing once the owner pauses the mission mid-step", async () => {
    await setLevel("copilot");
    const id = await plannedMission("Paused mid-step", ["Save the asset"]);
    mockComplete
      .mockImplementationOnce(async () => {
        await db.update(ashMissionsTable).set({ status: "paused" }).where(eq(ashMissionsTable.id, id));
        return toolCall("register_asset", { name: "After pause", classKey: "document", businessId: bizId });
      })
      .mockResolvedValueOnce(reply("Stopped."));
    const m = await runDue(id);
    expect(m.status).toBe("paused");
    const assets = await request(app).get("/api/empire/assets").set(as(ownerId));
    expect(JSON.stringify(assets.body)).not.toContain("After pause");
  });

  it("runs an approved action once even when approve is clicked twice at the same time", async () => {
    await setLevel("advisor");
    mockComplete
      .mockResolvedValueOnce(toolCall("create_business", { name: "Twice Biz", typeKey: "saas" }))
      .mockResolvedValueOnce(reply("Queued."));
    const turn = await runAshTurn({ userId: ownerId, message: "start Twice Biz", history: [] });
    const approvalId = turn.steps.find((s) => s.tool === "create_business")!.approvalId!;
    const results = await Promise.all([1, 2].map(() => request(app).post(`/api/approvals/${approvalId}/approve`).set(as(ownerId))));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((st) => st === 200)).toHaveLength(1);
    expect(statuses.find((st) => st !== 200)).toBeOneOf([400, 409]);
    expect((await ownerBusinesses()).filter((b) => b.name === "Twice Biz")).toHaveLength(1);
  });

  it("waits for every approval a step queued and remembers them for the retry", async () => {
    await setLevel("advisor");
    const id = await plannedMission("Save two drafts", ["Save both drafts"]);
    const call = (name: string) => ({ id: `c-${name}`, type: "function" as const, function: { name: "register_asset", arguments: JSON.stringify({ name, classKey: "document", businessId: bizId }) } });
    mockComplete
      .mockResolvedValueOnce({ content: "", model: "test", ...usage, toolCalls: [call("Draft A"), call("Draft B")] })
      .mockResolvedValueOnce(reply("Queued both."));
    let m = await runDue(id);
    expect(m.status).toBe("waiting_approval");
    const ids = (await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, ownerId)))
      .filter((a) => a.status === "pending" && (a.payload as { missionId?: number }).missionId === id).map((a) => a.id).sort((x, y) => x - y);
    expect(ids).toHaveLength(2);

    await request(app).post(`/api/approvals/${ids[0]}/approve`).set(as(ownerId));
    [m] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id)) as [typeof m];
    expect(m.status).toBe("waiting_approval");
    expect(m.approvalId).toBe(ids[1]);

    await request(app).post(`/api/approvals/${ids[1]}/reject`).set(as(ownerId));
    [m] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id)) as [typeof m];
    expect(m.status).toBe("running");
    expect(m.steps[0]!.notes).toEqual([
      expect.stringContaining("Already done"), expect.stringContaining("rejected"),
    ]);
    expect(m.steps[0]!.actions).toEqual([expect.objectContaining({ tool: "register_asset", status: "succeeded" })]);
    mockComplete
      .mockResolvedValueOnce({ content: "", model: "test", ...usage, toolCalls: [call("Draft A")] })
      .mockResolvedValueOnce(reply("The approved draft is already saved."));
    const resumed = await runDue(id);
    expect(resumed.status).toBe("completed");
    expect(resumed.steps[0]!.actions).toHaveLength(1);
    const approvals = (await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.userId, ownerId)))
      .filter(a => (a.payload as { missionId?: number }).missionId === id);
    expect(approvals).toHaveLength(2);
  });
  it("keeps a step open when one of several same-tool calls failed, and remembers the ones that succeeded", async () => {
    await setLevel("copilot");
    const id = await plannedMission("Save two drafts", ["Save both drafts"]);
    const call = (name: string, businessId: number) => ({ id: `c-${name}`, type: "function" as const, function: { name: "register_asset", arguments: JSON.stringify({ name, classKey: "document", businessId }) } });
    mockComplete
      .mockResolvedValueOnce({ content: "", model: "test", ...usage, toolCalls: [call("Lost draft", 999999999), call("Saved draft", bizId)] })
      .mockResolvedValueOnce(reply("Saved."));
    const m = await runDue(id);
    expect(m.steps[0]!.status).toBe("pending");
    expect(m.failureCount).toBe(1);
    expect(m.steps[0]!.notes).toEqual([expect.stringContaining("Saved draft")]);
  });
  it("resuming a paused mission whose approval is still pending keeps it waiting", async () => {
    await setLevel("advisor");
    const id = await plannedMission("Save a draft", ["Save the draft"]);
    mockComplete
      .mockResolvedValueOnce(toolCall("register_asset", { name: "Paused draft", classKey: "document", businessId: bizId }))
      .mockResolvedValueOnce(reply("Queued."));
    const m = await runDue(id);
    expect(m.status).toBe("waiting_approval");
    await request(app).post(`/api/missions/${id}/pause`).set(as(ownerId));
    const resumed = await request(app).post(`/api/missions/${id}/resume`).set(as(ownerId));
    expect(resumed.body.status).toBe("waiting_approval");
    expect(resumed.body.approvalId).toBe(m.approvalId);
    await request(app).post(`/api/approvals/${m.approvalId}/approve`).set(as(ownerId));
    const [after] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, id));
    expect(after!.status).toBe("running");
    expect(after!.steps[0]!.status).toBe("pending");
  });
});
