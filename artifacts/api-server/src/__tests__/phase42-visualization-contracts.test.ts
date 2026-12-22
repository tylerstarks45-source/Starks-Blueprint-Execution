import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  ashMissionsTable,
  businessHealthMetricsTable,
  businessesTable,
  builderSessions,
  db,
  deviceConversations,
  deviceEvents,
  deviceIdentities,
  deviceSessions,
  financialGrowthMissions,
  omegaWorkforceTasks,
  revenueStreams,
  usersTable,
} from "@workspace/db";
import { MORPH_COMMANDS, SUPPORTED_VISEMES, VISUAL_FORMS, VISUAL_STATES } from "../lib/ash-live/protocol";

let ownerId: number;
let otherId: number;
let businessId: number;
const secret = () => process.env.SESSION_SECRET!;
const key = (name: string) => `p42-${name}`;

async function token(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: user!.role ?? "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await token(userId) };
}
async function connectVisual(userId: number, input: Record<string, unknown>) {
  return request(app).post("/api/devices/sessions").set(await as(userId)).send(input);
}
async function appendEvent(userId: number, sessionId: string, input: Record<string, unknown>) {
  return request(app).post(`/api/devices/sessions/${sessionId}/events`).set(await as(userId)).send(input);
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p42_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p42_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: "Phase 42 Visual Contract Co",
    businessType: "saas",
    status: "active",
    origin: "built",
  }).returning();
  businessId = business!.id;
  await db.insert(revenueStreams).values({
    streamId: key("revenue-stream"),
    userId: ownerId,
    businessId,
    title: "Sandbox subscriptions",
    streamType: "subscriptions",
    status: "projected",
    estimatedMonthlyRevenue: 1250.5,
    currency: "USD",
  });
  await db.insert(financialGrowthMissions).values({
    missionId: key("financial-mission"),
    userId: ownerId,
    businessId,
    name: "Sandbox financial mission",
    objective: "validate visualization financial contract",
    currency: "USD",
    budgetCents: 25000,
    spendingCapCents: 50000,
    idempotencyKey: key("financial-idem"),
  });
  await db.insert(ashMissionsTable).values({
    userId: ownerId,
    businessId,
    goal: "Research sandbox visualization demand",
    status: "running",
    steps: [{ title: "Research", status: "pending" }],
  });
  await db.insert(omegaWorkforceTasks).values({
    taskId: key("omega-task"),
    userId: ownerId,
    businessId,
    departmentKey: "research",
    roleKey: "market_researcher",
    title: "Research visualization demand",
    instructions: "sandbox only",
    status: "active",
    idempotencyKey: key("omega-idem"),
  });
  await db.insert(businessHealthMetricsTable).values({
    businessId,
    ownerUserId: ownerId,
    overallScore: 82,
    status: "healthy",
    connectionScore: 88,
    performanceScore: 76,
    revenueScore: 71,
    automationScore: 84,
    issues: [{ dimension: "performance", severity: "high", message: "Sandbox warning", autoFixable: false, autoFixed: false }],
  });
  await db.insert(builderSessions).values({
    userId: ownerId,
    businessId,
    builderType: "website_builder",
    sessionState: "active",
  });
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  await db.delete(deviceEvents).where(inArray(deviceEvents.userId, userIds));
  await db.delete(deviceSessions).where(inArray(deviceSessions.userId, userIds));
  await db.delete(deviceConversations).where(inArray(deviceConversations.userId, userIds));
  await db.delete(deviceIdentities).where(inArray(deviceIdentities.userId, userIds));
  await db.delete(builderSessions).where(inArray(builderSessions.userId, userIds));
  await db.delete(businessHealthMetricsTable).where(inArray(businessHealthMetricsTable.ownerUserId, userIds));
  await db.delete(omegaWorkforceTasks).where(inArray(omegaWorkforceTasks.userId, userIds));
  await db.delete(ashMissionsTable).where(inArray(ashMissionsTable.userId, userIds));
  await db.delete(financialGrowthMissions).where(inArray(financialGrowthMissions.userId, userIds));
  await db.delete(revenueStreams).where(inArray(revenueStreams.userId, userIds));
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, userIds));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
});

describe("Phase 42 visualization contracts", () => {
  it("publishes complete fixed contracts for Unreal and Builder particle visual clients without a separate intelligence", async () => {
    const response = await request(app).get("/api/visualization/contract").set(await as(ownerId));
    expect(response.status).toBe(200);
    expect(response.body.contractVersion).toBe("visualization-contracts/v1");
    expect(response.body.intelligence).toMatchObject({
      singleExecutiveBrain: true,
      separateVisualIntelligence: false,
      usesExistingAshMemoryKnowledgeToolsAndExecution: true,
    });
    expect(response.body.profiles.unreal_command_room).toMatchObject({ preservesExistingUnrealAdapter: true, dashboardRebuilt: false });
    expect(response.body.profiles.builder_particle.usesUnifiedBuilderBackend).toBe(true);
    expect(response.body.sessionContinuity).toMatchObject({ serverOwnedSharedConversation: true, orderedReplay: true, historyDoesNotResetAcrossPagesOrVisualForms: true });
    expect(response.body.vocabularies.visemes).toEqual(SUPPORTED_VISEMES);
    expect(response.body.vocabularies.visualForms).toEqual(VISUAL_FORMS);
    expect(response.body.vocabularies.morphCommands).toEqual(MORPH_COMMANDS);
    expect(response.body.vocabularies.visualStates).toEqual(VISUAL_STATES);
    expect(response.body.vocabularies.facialExpressions).toContain("focused_brow");
    expect(response.body.audioTiming.fields.visemeTrack).toMatch(/nullable/);
    expect(response.body.audioTiming.supportedVisemes).toContain("aa");
    for (const eventType of ["session.ready", "session.history", "ash.text", "ash.speech", "avatar.state", "avatar.cue", "tasks.snapshot", "task.progress", "ash.turn.end"]) {
      expect(response.body.events.serverToClient.map((row: any) => row.type)).toContain(eventType);
    }
    for (const channel of ["thinkingState", "researchState", "engineeringState", "browserExecutionState", "computerExecutionState", "computeViewportState", "businessOperations", "agentActivity", "missionProgress", "revenue", "financialStatistics", "analytics", "charts", "alerts"]) {
      expect(response.body.stateChannels[channel]).toBeTruthy();
    }
    expect(response.body.userRequestedForms).toMatchObject({ supportedAsFutureVisualForms: true, requiresOwnerAuthorization: true, authorizationEvidenceRequired: true });
    expect(response.body.computeViewport).toMatchObject({
      stateConsumerOnly: true,
      separateViewportIntelligence: false,
      fabricatedFramesOrProgressForbidden: true,
      liveDesktopStreamingOperational: false,
      serverControlledProxyRequired: true,
    });
    expect(response.body.computeViewport.endpoints.state).toBe("GET /api/compute/sessions/:sessionId/viewport-state");
    expect(response.body.splineAdapter).toMatchObject({ supportedAsFutureVisualAdapter: true, separateIntelligenceForbidden: true });
    expect(response.body.resilience).toMatchObject({ visualizationOutageInterruptsAsh: false, voiceOutageInterruptsTextAsh: false });
    expect(response.body.ownerSuppliedValidationGaps.realUnrealAssetsVerified).toBe(false);
  });

  it("supports a mock Unreal client through synchronized continuity, morph state, data channels and outage-independent recovery", async () => {
    const device = await request(app).post("/api/devices/register").set(await as(ownerId)).send({
      name: "Mock Unreal command room",
      surface: "unreal",
      scopes: ["conversation.read", "conversation.write", "ash.live", "voice.output", "unreal.animation"],
      idempotencyKey: key("unreal-device"),
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(await as(ownerId)).send({
      title: "Mock visual client conversation",
      metadata: { businessContext: { businessId } },
      idempotencyKey: key("conversation"),
    });
    expect(conversation.status).toBe(201);
    const adapter = await request(app).post("/api/devices/unreal/adapter").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      capabilities: { mockVisualClient: true, skeletalMesh: true, lipSync: true },
      idempotencyKey: key("adapter"),
    });
    expect(adapter.status).toBe(201);
    expect(adapter.body.adapter.cueVocabulary.visemes).toEqual(SUPPORTED_VISEMES);
    expect(adapter.body.adapter.cueVocabulary.visualForms).toEqual(VISUAL_FORMS);
    expect(adapter.body.adapter.cueVocabulary.morphCommands).toEqual(MORPH_COMMANDS);
    const sessionId = adapter.body.session.sessionId as string;

    expect((await appendEvent(ownerId, sessionId, {
      eventType: "user.text",
      payload: { text: "Show the business operating picture.", source: "mock-unreal" },
      turnId: "visual-turn-1",
      idempotencyKey: key("user-text"),
    })).status).toBe(201);
    expect((await appendEvent(ownerId, sessionId, {
      eventType: "unreal.cue",
      payload: { state: "speaking", emotion: "warm", gesture: "explain", facialExpression: "warm_smile" },
      turnId: "visual-turn-1",
      idempotencyKey: key("cue"),
    })).status).toBe(201);

    const sync = await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "mock-unreal-renderer",
      lastRenderedEventSeq: 3,
      profile: "unreal_command_room",
      currentForm: "photorealistic_female_face",
      morphCommand: "show_voice_energy",
      audioPlayback: { turnId: "visual-turn-1", seq: 0, positionMs: 250, alignmentSource: "client_derived" },
      idempotencyKey: key("sync-3"),
    });
    expect(sync.status).toBe(201);
    expect(sync.body).toMatchObject({ synchronized: true, latestSequence: 3 });
    expect(sync.body.sync.audioPlayback.positionMs).toBe(250);
    const duplicateSync = await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "mock-unreal-renderer",
      lastRenderedEventSeq: 3,
      profile: "unreal_command_room",
      currentForm: "photorealistic_female_face",
      morphCommand: "show_voice_energy",
      audioPlayback: { turnId: "visual-turn-1", seq: 0, positionMs: 250, alignmentSource: "client_derived" },
      idempotencyKey: key("sync-3"),
    });
    expect(duplicateSync.status).toBe(200);
    expect(duplicateSync.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "another-renderer",
      lastRenderedEventSeq: 3,
      profile: "unreal_command_room",
      idempotencyKey: key("sync-3"),
    })).status).toBe(409);
    expect((await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "mock-unreal-renderer",
      lastRenderedEventSeq: 2,
      idempotencyKey: key("sync-backwards"),
    })).status).toBe(409);
    expect((await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "mock-unreal-renderer",
      lastRenderedEventSeq: 99,
      idempotencyKey: key("sync-future"),
    })).status).toBe(409);

    const snapshot = await request(app).get(`/api/visualization/sessions/${sessionId}/state`).set(await as(ownerId));
    expect(snapshot.status).toBe(200);
    expect(snapshot.body.profile).toBe("unreal_command_room");
    expect(snapshot.body.authentication.activeBearerVerified).toBe(true);
    expect(snapshot.body.sessionContinuity).toMatchObject({ synchronized: true, sharedConversationPreserved: true });
    expect(snapshot.body.visualization).toMatchObject({
      connected: true,
      outageInterruptsAsh: false,
      currentState: "speaking",
      emotion: "warm",
      gesture: "explain",
      facialExpression: "warm_smile",
    });
    expect(snapshot.body.visualization.supportedVisemes).toEqual(SUPPORTED_VISEMES);
    expect(snapshot.body.visualization.supportedForms).toEqual(VISUAL_FORMS);
    expect(snapshot.body.voice.audioTiming.supportedVisemes).toEqual(SUPPORTED_VISEMES);
    expect(snapshot.body.businessContext.businessId).toBe(businessId);
    expect(snapshot.body.conversation.events.map((row: any) => row.sequence)).toEqual([...snapshot.body.conversation.events.map((row: any) => row.sequence)].sort((a, b) => a - b));
    expect(snapshot.body.states).toMatchObject({ businessOperations: true, research: true, engineering: true });
    expect(snapshot.body.businessOperations.health.overallScore).toBe(82);
    expect(snapshot.body.agentActivity.tasks[0]).toMatchObject({ status: "active", departmentKey: "research" });
    expect(snapshot.body.agentActivity.activeCount).toBe(1);
    expect(snapshot.body.missionProgress.missions[0]).toMatchObject({ status: "running" });
    expect(snapshot.body.revenue).toMatchObject({ projectedMonthlyRevenue: 1250.5, projectionNotGuarantee: true, currency: "USD" });
    expect(snapshot.body.financialStatistics.exactCentMissionBudgets).toBe(25000);
    expect(snapshot.body.charts.map((row: any) => row.id)).toEqual(expect.arrayContaining(["projected_revenue_by_stream", "business_health_scores"]));
    expect(snapshot.body.alerts.some((row: any) => row.source === "business_health")).toBe(true);

    const disconnected = await request(app).post(`/api/devices/sessions/${sessionId}/disconnect`).set(await as(ownerId)).send({
      note: "mock renderer process exited",
      expectedReconnectCount: 0,
      idempotencyKey: key("disconnect"),
    });
    expect(disconnected.status).toBe(200);
    const outage = await request(app).get(`/api/visualization/sessions/${sessionId}/state`).set(await as(ownerId));
    expect(outage.status).toBe(200);
    expect(outage.body.visualization.connected).toBe(false);
    expect(outage.body.visualization.outageInterruptsAsh).toBe(false);
    expect(outage.body.sessionContinuity.sharedConversationPreserved).toBe(true);
    expect(outage.body.alerts.some((row: any) => row.source === "visualization_session" && row.severity === "info")).toBe(true);

    expect((await appendEvent(ownerId, sessionId, {
      eventType: "page.change",
      payload: { page: "/empire" },
      idempotencyKey: key("offline-page"),
    })).status).toBe(409);
    expect((await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "mock-unreal-renderer",
      lastRenderedEventSeq: 3,
      idempotencyKey: key("sync-while-disconnected"),
    })).status).toBe(409);
    const reconnected = await connectVisual(ownerId, {
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      sessionId,
      page: "/command-center",
      speak: true,
      voice: "nova",
      clientLastEventSeq: 1,
      idempotencyKey: key("reconnect"),
    });
    expect(reconnected.status).toBe(201);
    expect(reconnected.body.events.map((row: any) => row.sequence)).toEqual(expect.arrayContaining([2, 3]));
    const resync = await request(app).post(`/api/visualization/sessions/${sessionId}/sync`).set(await as(ownerId)).send({
      clientInstanceId: "mock-unreal-renderer",
      lastRenderedEventSeq: reconnected.body.latestSequence,
      profile: "unreal_command_room",
      currentForm: "natural_black_particles",
      morphCommand: "return_to_natural_particles",
      idempotencyKey: key("sync-reconnect"),
    });
    expect(resync.status).toBe(201);
    expect(resync.body.synchronized).toBe(true);
    const recovered = await request(app).get(`/api/visualization/sessions/${sessionId}/state`).set(await as(ownerId));
    expect(recovered.status).toBe(200);
    expect(recovered.body.visualization.connected).toBe(true);
    expect(recovered.body.sessionContinuity).toMatchObject({ reconnectCount: 1, synchronized: true, lastAcknowledgedEventSeq: reconnected.body.latestSequence });

    expect((await request(app).get(`/api/visualization/sessions/${sessionId}/state`).set(await as(otherId))).status).toBe(404);
  });

  it("exposes the same contract to a mock Builder particle client while preserving independent Builder engineering state", async () => {
    const device = await request(app).post("/api/devices/register").set(await as(ownerId)).send({
      name: "Mock Builder particle viewport",
      surface: "web",
      scopes: ["conversation.read", "conversation.write", "ash.live"],
      idempotencyKey: key("builder-device"),
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(await as(ownerId)).send({
      title: "Builder particle conversation",
      metadata: { businessContext: { businessId }, visualProfile: "builder_particle" },
      idempotencyKey: key("builder-conversation"),
    });
    expect(conversation.status).toBe(201);
    const session = await connectVisual(ownerId, {
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      page: "/builder",
      speak: false,
      idempotencyKey: key("builder-connect"),
    });
    expect(session.status).toBe(201);
    const snapshot = await request(app).get(`/api/visualization/sessions/${session.body.session.sessionId}/state`).set(await as(ownerId));
    expect(snapshot.status).toBe(200);
    expect(snapshot.body.profile).toBe("builder_particle");
    expect(snapshot.body.states.engineering).toBe(true);
    expect(snapshot.body.visualization.currentForm).toBe("task_specific");
    expect(snapshot.body.visualization.morphCommand.command).toBe("show_task_specific_form");
    expect(snapshot.body.adapters.builderParticle).toMatchObject({ contractProfile: "builder_particle", separateIntelligence: false });
    expect(snapshot.body.adapters.spline).toMatchObject({ futureAdapterSupported: true, separateIntelligence: false });
  });
});
