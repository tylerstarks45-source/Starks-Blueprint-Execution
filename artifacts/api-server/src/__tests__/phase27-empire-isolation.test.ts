/**
 * Phase 27 acceptance: measured 20-business portfolio capacity, canonical
 * server-side business context propagation, cross-user isolation, scoped
 * workspaces/missions, frozen runtime-job context, and conversation binding.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  db,
  usersTable,
  chatSessionsTable,
  ashProjectsTable,
  runtimeJobsTable,
  runtimeJobEventsTable,
  businessWorkspaces,
  businessProjects,
  projectAssets,
  businessesTable,
  systemInstancesTable,
  notificationsTable,
} from "@workspace/db";
import { enqueue } from "../lib/runtime/jobs";
import { bindAshConversationBusiness } from "../lib/ash-agent/conversation";
import { freezeBusinessContext, resolveBusinessContext } from "../lib/business-context";

const fetchSpy = vi.spyOn(globalThis, "fetch");
let ownerId: number;
let otherId: number;
let ownerToken: string;
let otherToken: string;
const businessIds: number[] = [];
const runtimeJobIds: string[] = [];

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const reply = (message: Record<string, unknown>) =>
  new Response(JSON.stringify({ model: "test/model", choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000001 } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const sentBody = (i: number) => JSON.parse(String(fetchSpy.mock.calls[i]![1]!.body));

beforeAll(async () => {
  process.env["OPENROUTER_API_KEY"] = process.env["OPENROUTER_API_KEY"] || "test-key";
  fetchSpy.mockResolvedValue(reply({ content: "" }));
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p27_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 1000 },
    { email: `p27_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 1000 },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  ownerToken = jwt.sign({ sub: ownerId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
  otherToken = jwt.sign({ sub: otherId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
}, 120_000);

afterEach(() => {
  fetchSpy.mockReset();
  fetchSpy.mockResolvedValue(reply({ content: "" }));
});

afterAll(async () => {
  if (runtimeJobIds.length) {
    const rows = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, runtimeJobIds));
    if (rows.length) await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, rows.map((row) => row.id)));
  }
  await db.delete(projectAssets).where(inArray(projectAssets.userId, [ownerId, otherId]));
  await db.delete(businessProjects).where(inArray(businessProjects.userId, [ownerId, otherId]));
  await db.delete(businessWorkspaces).where(inArray(businessWorkspaces.userId, [ownerId, otherId]));
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
}, 120_000);

describe("Phase 27 empire business isolation", () => {
  it("measures 20 isolated businesses and verifies canonical context switching, portfolio aggregation, and frozen jobs", async () => {
    const scoped: Array<{ businessId: number; workspaceId: number; projectId: number; assetId: number; missionId: number }> = [];

    for (let index = 0; index < 20; index += 1) {
      const created = await request(app).post("/api/empire/businesses").set(as(ownerToken)).send({
        name: `Phase 27 Business ${index + 1}`,
        typeKey: "ecommerce",
      });
      expect(created.status).toBe(201);
      const businessId = created.body.business.id as number;
      businessIds.push(businessId);

      const workspace = await request(app).post("/api/workspace/businesses").set(as(ownerToken)).send({
        businessId,
        workspaceName: `Business ${index + 1} operations`,
      });
      expect(workspace.status).toBe(200);
      const project = await request(app).post("/api/workspace/projects").set(as(ownerToken)).send({
        workspaceId: workspace.body.workspace.id,
        projectName: `Business ${index + 1} website`,
        projectType: "website",
      });
      expect(project.status).toBe(200);
      const asset = await request(app).post("/api/workspace/assets").set(as(ownerToken)).send({
        projectId: project.body.project.id,
        assetName: `Business ${index + 1} asset`,
        assetType: "website",
      });
      expect(asset.status).toBe(200);
      const mission = await request(app).post("/api/missions").set(as(ownerToken)).send({
        businessId,
        goal: `Measure and improve business ${index + 1}`,
      });
      expect(mission.status).toBe(201);
      expect(mission.body.businessId).toBe(businessId);
      expect(mission.body.log[0].message).toContain(`business context ${businessId}`);
      scoped.push({
        businessId,
        workspaceId: workspace.body.workspace.id,
        projectId: project.body.project.id,
        assetId: asset.body.asset.id,
        missionId: mission.body.id,
      });
    }

    expect(new Set(businessIds).size).toBe(20);
    const first = scoped[0]!;
    const second = scoped[1]!;

    const firstContext = await request(app).get(`/api/empire/businesses/${first.businessId}/context`).set(as(ownerToken));
    expect(firstContext.status).toBe(200);
    expect(firstContext.body.context).toMatchObject({
      contractVersion: "business-context/v1",
      userId: ownerId,
      ownerUserId: ownerId,
      businessId: first.businessId,
      businessName: "Phase 27 Business 1",
      standaloneProject: false,
      scopePath: ["account", "empire_portfolio", "selected_business", "business_workspace"],
    });
    expect(firstContext.body.workspaces.map((workspace: { id: number }) => workspace.id)).toContain(first.workspaceId);
    expect(firstContext.body.workspaces.every((workspace: { id: number }) => workspace.id !== second.workspaceId)).toBe(true);
    expect(firstContext.body.projects).toHaveLength(1);
    expect(firstContext.body.projects[0]).toMatchObject({ id: first.projectId, workspaceId: first.workspaceId });

    const secondContext = await request(app).get(`/api/empire/businesses/${second.businessId}/context`).set(as(ownerToken));
    expect(secondContext.status).toBe(200);
    expect(secondContext.body.context.businessId).toBe(second.businessId);
    expect(secondContext.body.workspaces.map((workspace: { id: number }) => workspace.id)).toContain(second.workspaceId);
    expect(secondContext.body.workspaces.every((workspace: { id: number }) => workspace.id !== first.workspaceId)).toBe(true);
    expect(secondContext.body.projects[0].id).toBe(second.projectId);

    expect((await request(app).get(`/api/empire/businesses/${first.businessId}/context`).set(as(otherToken))).status).toBe(404);
    const foreignProjects = await request(app).get(`/api/workspace/projects?businessId=${first.businessId}`).set(as(otherToken));
    expect(foreignProjects.status).toBe(200);
    expect(foreignProjects.body.projects).toHaveLength(0);

    const firstMissions = await request(app).get(`/api/missions?businessId=${first.businessId}`).set(as(ownerToken));
    const secondMissions = await request(app).get(`/api/missions?businessId=${second.businessId}`).set(as(ownerToken));
    expect(firstMissions.status).toBe(200);
    expect(secondMissions.status).toBe(200);
    expect(firstMissions.body.map((m: { id: number }) => m.id)).toContain(first.missionId);
    expect(firstMissions.body.map((m: { id: number }) => m.id)).not.toContain(second.missionId);
    expect(secondMissions.body.map((m: { id: number }) => m.id)).toContain(second.missionId);
    expect((await request(app).get(`/api/missions?businessId=${first.businessId}`).set(as(otherToken))).status).toBe(404);

    await db.insert(notificationsTable).values([
      { userId: ownerId, title: "First business notice", message: "first", metadata: { businessId: first.businessId } },
      { userId: ownerId, title: "Second business notice", message: "second", metadata: { businessId: second.businessId } },
      { userId: ownerId, title: "Account notice", message: "account", metadata: {} },
    ]);
    const firstNotifications = await request(app).get(`/api/notifications?businessId=${first.businessId}`).set(as(ownerToken));
    expect(firstNotifications.status).toBe(200);
    expect(firstNotifications.body.map((row: { title: string }) => row.title)).toEqual(["First business notice"]);
    expect((await request(app).get(`/api/notifications?businessId=${first.businessId}`).set(as(otherToken))).status).toBe(404);

    const overview = await request(app).get("/api/empire/overview").set(as(ownerToken));
    expect(overview.status).toBe(200);
    expect(overview.body.capacity).toMatchObject({ verifiedBusinesses: 20, hardLimit: null, isolationModel: "server_verified_business_context" });
    expect(overview.body.totals.businesses).toBe(20);
    expect(overview.body.businesses).toHaveLength(20);

    const firstJobId = await enqueue("business_health_analysis", { probe: "first" }, { userId: ownerId, businessId: first.businessId, runAfterMs: 60_000 });
    const secondJobId = await enqueue("business_health_analysis", { probe: "second" }, { userId: ownerId, businessId: second.businessId, runAfterMs: 60_000 });
    runtimeJobIds.push(firstJobId, secondJobId);
    const jobs = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, [firstJobId, secondJobId]));
    const firstJob = jobs.find((job) => job.jobId === firstJobId);
    const secondJob = jobs.find((job) => job.jobId === secondJobId);
    expect(firstJob).toMatchObject({ userId: ownerId, businessId: first.businessId });
    expect(secondJob).toMatchObject({ userId: ownerId, businessId: second.businessId });

    const events = await db.select().from(runtimeJobEventsTable).where(and(eq(runtimeJobEventsTable.eventType, "enqueued"), inArray(runtimeJobEventsTable.jobDbId, [firstJob!.id, secondJob!.id])));
    const firstEvent = events.find((event) => event.jobDbId === firstJob!.id);
    const secondEvent = events.find((event) => event.jobDbId === secondJob!.id);
    expect(firstEvent?.payload).toMatchObject({
      businessContext: {
        contractVersion: "business-context/v1",
        userId: ownerId,
        businessId: first.businessId,
        clientWorkspaceId: null,
      },
    });
    expect(secondEvent?.payload).toMatchObject({
      businessContext: {
        contractVersion: "business-context/v1",
        userId: ownerId,
        businessId: second.businessId,
      },
    });
    expect((firstEvent?.payload as { businessContext?: { capturedAt?: string } }).businessContext?.capturedAt).toBeTruthy();

    // Correct context switching means a later B-context job does not redirect A's queued job.
    const afterSwitch = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, firstJobId)).limit(1);
    expect(afterSwitch[0]).toMatchObject({ businessId: first.businessId, userId: ownerId });

    const desktop = await request(app).post("/api/devices/register").set(as(ownerToken)).send({
      name: "Phase 27 desktop",
      surface: "desktop",
      scopes: ["conversation.read", "desktop.control"],
      idempotencyKey: `p27-desktop-${ownerId}`,
    });
    expect(desktop.status).toBe(201);
    const controlJob = await request(app).post("/api/devices/control/jobs").set(as(ownerToken)).send({
      deviceId: desktop.body.device.deviceId,
      actionType: "system_info",
      payload: { sections: ["os"] },
      businessId: first.businessId,
      idempotencyKey: `p27-control-${ownerId}`,
    });
    expect(controlJob.status).toBe(201);
    expect(controlJob.body.job).toMatchObject({ businessId: first.businessId });
    expect(controlJob.body.job.businessContext).toMatchObject({ contractVersion: "business-context/v1", userId: ownerId, businessId: first.businessId });
    const businessControlJobs = await request(app).get(`/api/devices/control/jobs?businessId=${first.businessId}`).set(as(ownerToken));
    expect(businessControlJobs.status).toBe(200);
    expect(businessControlJobs.body.jobs.map((job: { jobId: string }) => job.jobId)).toEqual([controlJob.body.job.jobId]);
    expect((await request(app).get(`/api/devices/control/jobs?businessId=${first.businessId}`).set(as(otherToken))).status).toBe(404);
    const foreignControlJob = await request(app).post("/api/devices/control/jobs").set(as(otherToken)).send({
      deviceId: desktop.body.device.deviceId,
      actionType: "system_info",
      businessId: first.businessId,
      idempotencyKey: `p27-foreign-control-${otherId}`,
    });
    expect(foreignControlJob.status).toBe(404);

    const [primarySystem, unrelatedSystem] = await db.insert(systemInstancesTable).values([
      { userId: ownerId, name: "Primary business system" },
      { userId: ownerId, name: "Unrelated account system" },
    ]).returning({ id: systemInstancesTable.id });
    await db.update(businessesTable).set({ systemInstanceId: primarySystem!.id }).where(eq(businessesTable.id, first.businessId));
    await expect(enqueue("business_health_analysis", {}, { userId: ownerId, businessId: first.businessId, systemInstanceId: unrelatedSystem!.id }))
      .rejects.toThrow("Job system instance does not belong to the target business context");
    const linkedJobId = await enqueue("business_health_analysis", {}, { userId: ownerId, businessId: first.businessId, systemInstanceId: primarySystem!.id, runAfterMs: 60_000 });
    runtimeJobIds.push(linkedJobId);
    const linkedJob = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, linkedJobId)).limit(1);
    expect(linkedJob[0]).toMatchObject({ userId: ownerId, businessId: first.businessId, systemInstanceId: primarySystem!.id });
  }, 120_000);

  it("binds ASH conversations to verified business context and rejects foreign or conflicting businesses", async () => {
    const businessId = businessIds[0]!;
    const otherBusinessId = businessIds[1]!;
    const firstContext = await resolveBusinessContext({ userId: ownerId, businessId });
    const secondContext = await resolveBusinessContext({ userId: ownerId, businessId: otherBusinessId });
    expect(firstContext).toBeTruthy();
    expect(secondContext).toBeTruthy();
    const [raceSession] = await db.insert(chatSessionsTable).values({ userId: ownerId, title: "Race Session" }).returning({ id: chatSessionsTable.id });
    const raceResults = await Promise.all([
      bindAshConversationBusiness(ownerId, raceSession!.id, freezeBusinessContext(firstContext!)),
      bindAshConversationBusiness(ownerId, raceSession!.id, freezeBusinessContext(secondContext!)),
    ]);
    expect(raceResults.sort()).toEqual(["bound", "conflict"]);

    const [session] = await db.insert(chatSessionsTable).values({ userId: ownerId, title: "New Session" }).returning({ id: chatSessionsTable.id });

    fetchSpy.mockImplementationOnce(async () => reply({ content: "First business answer." }));
    const first = await request(app).post("/api/ash/agent").set(as(ownerToken)).send({
      message: "Remember this for my first business",
      sessionId: session!.id,
      businessId,
    });
    expect(first.status).toBe(200);
    expect(first.body.businessId).toBe(businessId);

    const [stored] = await db.select().from(chatSessionsTable).where(eq(chatSessionsTable.id, session!.id));
    const state = JSON.parse(stored!.stateJson) as { businessContext?: { businessId?: number; contractVersion?: string; userId?: number } };
    expect(state.businessContext).toMatchObject({ businessId, contractVersion: "business-context/v1", userId: ownerId });
    expect(String(sentBody(0).messages[0].content)).toContain(`Current authorized business context: #${businessId} Phase 27 Business 1`);

    const clientSave = await request(app).put(`/api/chat-sessions/${session!.id}`).set(as(ownerToken)).send({
      stateJson: JSON.stringify({ builderDraft: true, businessContext: { businessId: otherBusinessId } }),
    });
    expect(clientSave.status).toBe(200);
    const [afterClientSave] = await db.select().from(chatSessionsTable).where(eq(chatSessionsTable.id, session!.id));
    const savedState = JSON.parse(afterClientSave!.stateJson) as { builderDraft?: boolean; businessContext?: { businessId?: number } };
    expect(savedState.builderDraft).toBe(true);
    expect(savedState.businessContext?.businessId).toBe(businessId);

    const [saveRaceSession] = await db.insert(chatSessionsTable).values({ userId: ownerId, title: "Save binding race" }).returning({ id: chatSessionsTable.id });
    const saveRace = request(app).put(`/api/chat-sessions/${saveRaceSession!.id}`).set(as(ownerToken)).send({
      stateJson: JSON.stringify({ builderRace: true }),
    }).then((response) => response);
    const bindRace = bindAshConversationBusiness(ownerId, saveRaceSession!.id, freezeBusinessContext(firstContext!));
    const [saveRaceResponse, bindRaceResult] = await Promise.all([saveRace, bindRace]);
    expect(saveRaceResponse.status).toBe(200);
    expect(["bound", "same"]).toContain(bindRaceResult);
    const [afterSaveRace] = await db.select().from(chatSessionsTable).where(eq(chatSessionsTable.id, saveRaceSession!.id));
    const saveRaceState = JSON.parse(afterSaveRace!.stateJson) as { builderRace?: boolean; businessContext?: { businessId?: number } };
    expect(saveRaceState.builderRace).toBe(true);
    expect(saveRaceState.businessContext?.businessId).toBe(businessId);

    fetchSpy.mockImplementationOnce(async () => reply({ content: "Still in the first business." }));
    const continued = await request(app).post("/api/ash/agent").set(as(ownerToken)).send({
      message: "Continue on another page",
      sessionId: session!.id,
    });
    expect(continued.status).toBe(200);
    expect(continued.body.businessId).toBe(businessId);
    expect(String(sentBody(1).messages[0].content)).toContain(`Current authorized business context: #${businessId} Phase 27 Business 1`);

    const callsBeforeConflict = fetchSpy.mock.calls.length;
    const conflict = await request(app).post("/api/ash/agent").set(as(ownerToken)).send({
      message: "Switch inside the same conversation",
      sessionId: session!.id,
      businessId: otherBusinessId,
    });
    expect(conflict.status).toBe(409);
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeConflict);

    const [brainSessionA] = await db.insert(chatSessionsTable).values({ userId: ownerId, title: "First brain business" }).returning({ id: chatSessionsTable.id });
    fetchSpy.mockImplementationOnce(async () => reply({ content: "First business launch plan." }));
    const brainTurnA = await request(app).post("/api/ash/agent").set(as(ownerToken)).send({
      message: "Launch the first business storefront",
      sessionId: brainSessionA!.id,
      businessId,
    });
    expect(brainTurnA.status).toBe(200);
    const [brainSessionB] = await db.insert(chatSessionsTable).values({ userId: ownerId, title: "Second brain business" }).returning({ id: chatSessionsTable.id });
    fetchSpy.mockImplementationOnce(async () => reply({ content: "Second business launch plan." }));
    const brainTurnB = await request(app).post("/api/ash/agent").set(as(ownerToken)).send({
      message: "Launch the second business storefront",
      sessionId: brainSessionB!.id,
      businessId: otherBusinessId,
    });
    expect(brainTurnB.status).toBe(200);
    expect(brainTurnA.body.brain?.projectId).toBeTruthy();
    expect(brainTurnB.body.brain?.projectId).toBeTruthy();
    expect(brainTurnB.body.brain.projectId).not.toBe(brainTurnA.body.brain.projectId);
    const projectRows = await db.select().from(ashProjectsTable).where(eq(ashProjectsTable.userId, ownerId));
    expect(projectRows.find((row) => row.id === brainTurnA.body.brain.projectId)?.businessId).toBe(businessId);
    expect(projectRows.find((row) => row.id === brainTurnB.body.brain.projectId)?.businessId).toBe(otherBusinessId);

    const forged = await request(app).post("/api/chat-sessions").set(as(ownerToken)).send({
      title: "Forged context attempt",
      stateJson: JSON.stringify({ businessContext: { businessId, contractVersion: "business-context/v1", userId: ownerId } }),
    });
    expect(forged.status).toBe(201);
    expect(JSON.parse(forged.body.stateJson).businessContext).toBeUndefined();

    const foreign = await request(app).post("/api/ash/agent").set(as(otherToken)).send({
      message: "Try to use another user's business",
      businessId,
    });
    expect(foreign.status).toBe(404);
  }, 120_000);

  it("returns an unscoped paid reply without writing it when another device binds the chat mid-turn", async () => {
    const businessId = businessIds[0]!;
    const context = await resolveBusinessContext({ userId: ownerId, businessId });
    expect(context).toBeTruthy();
    const [session] = await db.insert(chatSessionsTable).values({ userId: ownerId, title: "Mid-turn binding race" }).returning({ id: chatSessionsTable.id });

    let release!: (value: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    const callsBefore = fetchSpy.mock.calls.length;
    const pending = request(app).post("/api/ash/agent").set(as(ownerToken)).send({
      message: "Remember this unscoped race message",
      sessionId: session!.id,
    }).then((response) => response);
    for (let i = 0; i < 100 && fetchSpy.mock.calls.length === callsBefore; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(await bindAshConversationBusiness(ownerId, session!.id, freezeBusinessContext(context!))).toBe("bound");
    release(reply({ content: "Unscoped answer that must still be returned." }));
    const raced = await pending;
    expect(raced.status).toBe(200);
    expect(raced.body.content).toBe("Unscoped answer that must still be returned.");
    expect(raced.body.conversation).toBeUndefined();
    expect(raced.body.conversationBindingConflict).toBe(true);

    const [stored] = await db.select().from(chatSessionsTable).where(eq(chatSessionsTable.id, session!.id));
    const state = JSON.parse(stored!.stateJson) as { businessContext?: { businessId?: number }; ashMessages?: unknown[] };
    expect(state.businessContext?.businessId).toBe(businessId);
    expect(state.ashMessages ?? []).toHaveLength(0);
  }, 120_000);
});
