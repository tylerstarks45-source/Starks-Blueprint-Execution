// Project TITAN Phase 42: additive visualization contracts for the separately
// developed Unreal command room and Builder particle visualization. This is a
// presentation contract layer only; all intelligence, memory, tools and
// execution remain in the existing Executive Brain/ASH systems.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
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
} from "@workspace/db";
import { storedBusinessId } from "../business-context";
import {
  ASH_LIVE_PATH,
  ASH_LIVE_PROTOCOL,
  ASH_LIVE_SUBPROTOCOL,
  AVATAR_STATES,
  EMOTIONS,
  FACIAL_EXPRESSIONS,
  GESTURES,
  LIVE_VOICES,
  MORPH_COMMANDS,
  SUPPORTED_VISEMES,
  VISUAL_FORMS,
  VISUAL_STATES,
} from "../ash-live/protocol";
import { COMPUTE_VIEWPORT_VERSION } from "../compute/viewport";

export const VISUALIZATION_CONTRACT_VERSION = "visualization-contracts/v1";
export const VISUALIZATION_PROFILES = ["unreal_command_room", "builder_particle"] as const;

class ServiceException extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

export function visualizationServiceError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => stableNormalized(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(stableNormalized(value));
}

function mergeCurrencyTotals<T>(rows: T[], currencyOf: (row: T) => string | null | undefined, valueOf: (row: T) => number): Array<{ currency: string | null; value: number }> {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const currency = currencyOf(row)?.trim().toUpperCase() || "UNSPECIFIED";
    const value = valueOf(row);
    if (!Number.isFinite(value)) continue;
    totals.set(currency, (totals.get(currency) ?? 0) + value);
  }
  return [...totals.entries()].map(([currency, value]) => ({ currency: currency === "UNSPECIFIED" ? null : currency, value }));
}

const audioTimingContract = {
  realtimeEvent: "ash.speech",
  fields: {
    turnId: "string correlating speech with ash.text and ash.turn.end",
    seq: "monotonic audio chunk sequence within the turn",
    last: "true on the final audio chunk",
    audioBytes: "exact encoded byte length supplied by the server",
    durationMs: "nullable number; null means the provider did not supply measured duration",
    wordTimings: "nullable array; null means no provider alignment was supplied",
    visemeTrack: "nullable array of {atMs, viseme, weight}; null means the visual client derives lip sync locally",
    alignmentSource: "provider | client_derived",
  },
  synchronization: "Clients correlate turnId, seq and their local playback clock. They must not infer authorization or create a separate ASH turn from visual state.",
  supportedVisemes: SUPPORTED_VISEMES,
};

const realtimeEvents = {
  clientToServer: [
    { type: "session.start", fields: ["surface", "page", "speak", "voice", "businessId", "deviceSessionId", "history"], purpose: "bind or update the visual body without resetting the server-owned conversation" },
    { type: "session.clear", fields: [], purpose: "owner-requested conversation reset" },
    { type: "user.text", fields: ["text", "turnId"], purpose: "typed user turn" },
    { type: "user.audio", fields: ["audioBase64", "mimeType", "turnId"], purpose: "spoken user turn" },
    { type: "user.speech_start", fields: [], purpose: "barge-in/interruption hint" },
    { type: "user.interrupt", fields: [], purpose: "stop speaking and cancel the active turn" },
    { type: "ping", fields: [], purpose: "transport liveness" },
  ],
  serverToClient: [
    { type: "session.ready", fields: ["protocol", "sessionId", "settings", "vocabulary"], purpose: "initial fixed visual vocabulary" },
    { type: "session.updated", fields: ["settings", "deviceSessionId"], purpose: "surface/page/voice/business settings acknowledgement" },
    { type: "session.history", fields: ["deviceSessionId", "messages", "source"], purpose: "server-owned continuity history" },
    { type: "transcript.user", fields: ["turnId", "text", "source"], purpose: "recognized user speech or typed text" },
    { type: "ash.text", fields: ["turnId", "text", "spokenText", "actions", "steps"], purpose: "Executive Brain answer and tool evidence" },
    { type: "ash.speech", fields: ["turnId", "seq", "last", "text", "mimeType", "audioBase64", "audioTiming"], purpose: "voice audio with timing contract" },
    { type: "ash.speech.error", fields: ["turnId", "code", "message"], purpose: "voice outage while preserving text intelligence" },
    { type: "avatar.state", fields: ["state"], purpose: "idle/listening/thinking/speaking synchronization" },
    { type: "avatar.cue", fields: ["turnId", "emotion", "gesture", "facialExpression"], purpose: "fixed emotion and gesture cues" },
    { type: "tasks.snapshot", fields: ["tasks"], purpose: "mission progress snapshot" },
    { type: "task.progress", fields: ["missionId", "goal", "status", "businessId", "stepsDone", "stepsTotal", "currentStep", "waitingFor", "updatedAt"], purpose: "mission progress update" },
    { type: "ash.turn.end", fields: ["turnId", "interrupted"], purpose: "turn completion boundary" },
    { type: "session.cleared", fields: [], purpose: "conversation cleared" },
    { type: "error", fields: ["code", "message"], purpose: "protocol or authorization failure" },
    { type: "pong", fields: ["at"], purpose: "transport liveness" },
  ],
  durableDeviceEvents: [
    "user.text",
    "assistant.text",
    "user.audio",
    "user.speech_start",
    "user.interrupt",
    "page.change",
    "desktop.control",
    "mobile.control",
    "unreal.cue",
    "session.clear",
  ],
};

export function getVisualizationContract() {
  return {
    contractVersion: VISUALIZATION_CONTRACT_VERSION,
    generatedAt: new Date().toISOString(),
    intelligence: {
      singleExecutiveBrain: true,
      separateVisualIntelligence: false,
      usesExistingAshMemoryKnowledgeToolsAndExecution: true,
      openRouterExclusiveInferenceGateway: true,
    },
    authentication: {
      userBearerJwt: "required for REST contract/session endpoints",
      ashLiveBearerJwt: "required as an auth.<token> offered WebSocket subprotocol value alongside ash-live.v1; the credential is never selected or placed in the URL",
      activeTokenVerification: true,
      deviceScopes: {
        requiredForSession: ["conversation.read", "conversation.write", "ash.live"],
        featureGated: ["voice.input", "voice.output", "unreal.animation"],
      },
    },
    transports: {
      ashLiveWebSocket: { path: ASH_LIVE_PATH, protocol: ASH_LIVE_PROTOCOL, subprotocol: ASH_LIVE_SUBPROTOCOL },
      restSnapshot: "GET /api/visualization/sessions/:sessionId/state",
      renderSynchronization: "POST /api/visualization/sessions/:sessionId/sync",
      durableReplay: "GET /api/devices/conversations/:conversationId/events?afterSeq=n",
    },
    profiles: {
      unreal_command_room: {
        purpose: "future owner-supplied Unreal Engine command center dashboard scene",
        preservesExistingUnrealAdapter: true,
        adapterEndpoint: "POST /api/devices/unreal/adapter",
        dashboardRebuilt: false,
      },
      builder_particle: {
        purpose: "Builder workspace particle visualization for active engineering and conversation state",
        usesUnifiedBuilderBackend: true,
      },
    },
    sessionContinuity: {
      serverOwnedSharedConversation: true,
      createConversation: "POST /api/devices/conversations",
      connectSession: "POST /api/devices/sessions",
      appendEvent: "POST /api/devices/sessions/:sessionId/events",
      disconnect: "POST /api/devices/sessions/:sessionId/disconnect",
      orderedReplay: true,
      explicitRenderAcknowledgement: "POST /api/visualization/sessions/:sessionId/sync records monotonic lastRenderedEventSeq and optional audio playback timing without granting authority; at most 20 distinct render clients per session",
      historyDoesNotResetAcrossPagesOrVisualForms: true,
    },
    vocabularies: {
      avatarStates: AVATAR_STATES,
      visualStates: VISUAL_STATES,
      emotions: EMOTIONS,
      facialExpressions: FACIAL_EXPRESSIONS,
      gestures: GESTURES,
      voices: LIVE_VOICES,
      visemes: SUPPORTED_VISEMES,
      visualForms: VISUAL_FORMS,
      morphCommands: MORPH_COMMANDS,
    },
    morphCommands: Object.fromEntries(MORPH_COMMANDS.map((command) => [command, {
      fixedVocabularyOnly: true,
      fields: ["command", "targetForm", "blend", "durationMs", "reason", "evidenceRef"],
      freeFormModelOutputForbidden: true,
    }])),
    audioTiming: audioTimingContract,
    events: realtimeEvents,
    stateChannels: {
      thinkingState: "avatar.state=thinking plus task progress",
      researchState: "mission/task progress and Builder research events",
      engineeringState: "Builder particle state, engineering operation events and active Builder sessions",
      browserExecutionState: "authorized browser/device events and mission progress",
      computerExecutionState: "scoped desktop/mobile control events and execution evidence",
      computeViewportState: "owner-scoped compute session/grant/control/event records only; never synthesized frames or progress",
      businessOperations: "business context, health, operations, missions and alerts",
      agentActivity: "OMEGA workforce task status and cost evidence",
      missionProgress: "ASH missions and task.progress events",
      revenue: "projected revenue stream records only; never a guarantee",
      financialStatistics: "exact-cent mission budgets where present and clearly labelled projections elsewhere",
      analytics: "counts and latest health metrics derived from owner-visible records",
      charts: "server-shaped chart descriptors; rendering remains client-side",
      alerts: "derived health/session alerts with severity and source",
    },
    computeViewport: {
      contractVersion: COMPUTE_VIEWPORT_VERSION,
      stateConsumerOnly: true,
      separateViewportIntelligence: false,
      fabricatedFramesOrProgressForbidden: true,
      liveDesktopStreamingOperational: false,
      serverControlledProxyOperational: true,
      serverControlledProxyRequired: true,
      genuineStateSources: ["compute_sessions", "compute_viewport_grants", "compute_viewport_events", "compute_session_events", "runtime_jobs"],
      endpoints: {
        listSessions: "GET /api/compute/sessions",
        createGrant: "POST /api/compute/sessions/:sessionId/viewport-grants",
        connectGrant: "POST /api/compute/viewport-grants/:grantId/connect",
        disconnectGrant: "POST /api/compute/viewport-grants/:grantId/disconnect",
        revokeGrant: "POST /api/compute/viewport-grants/:grantId/revoke",
        state: "GET /api/compute/sessions/:sessionId/viewport-state",
        control: "POST /api/compute/sessions/:sessionId/viewport-control",
        input: "POST /api/compute/viewport-grants/:grantId/input",
        sensitiveProtection: "POST /api/compute/sessions/:sessionId/sensitive-auth-protection",
        recordingReference: "POST /api/compute/sessions/:sessionId/viewport-recordings",
      },
      clientRules: [
        "display only server-returned compute state and genuine provider stream pixels",
        "never infer authorization from visual state",
        "never simulate cursor, keyboard, browser, terminal, file or development activity",
        "closing the viewport must call disconnect and must not terminate background compute work",
      ],
    },
    userRequestedForms: {
      supportedAsFutureVisualForms: true,
      requiresOwnerAuthorization: true,
      contractForm: "user_requested",
      authorizationEvidenceRequired: true,
      unauthorizedOrUnsafeFormExecutionForbidden: true,
    },
    splineAdapter: {
      supportedAsFutureVisualAdapter: true,
      separateIntelligenceForbidden: true,
      contractReuse: ["vocabularies", "events", "state snapshot", "session continuity"],
    },
    resilience: {
      visualizationOutageInterruptsAsh: false,
      voiceOutageInterruptsTextAsh: false,
      disconnectRecovery: "reconnect a scoped device session and replay ordered durable events after clientLastEventSeq",
      visualClientAuthority: "presentation only; no independent approvals, identity claims or tool execution",
    },
    ownerSuppliedValidationGaps: {
      realUnrealAssetsVerified: false,
      signedNativeReleaseAvailable: false,
    },
  };
}


function visualizationProfileForSurface(surface: string): (typeof VISUALIZATION_PROFILES)[number] | null {
  if (surface === "unreal") return "unreal_command_room";
  if (surface === "web") return "builder_particle";
  return null;
}

function latestCue(events: Array<typeof deviceEvents.$inferSelect>): Record<string, unknown> {
  const cue = events.find((event) => event.eventType === "unreal.cue");
  return objectValue(cue?.payload);
}

function inferVisualState(events: Array<typeof deviceEvents.$inferSelect>, engineeringActive: boolean): string {
  for (const event of events) {
    if (event.eventType === "user.speech_start") return "listening";
    if (event.eventType === "user.interrupt" || event.eventType === "session.clear") return "idle";
    if (event.eventType === "desktop.control" || event.eventType === "mobile.control") return "computer_execution";
    if (event.eventType === "user.text" || event.eventType === "user.audio") return "thinking";
    if (event.eventType === "assistant.text") return "speaking";
    if (event.eventType === "unreal.cue") {
      const state = objectValue(event.payload).state;
      if (typeof state === "string" && (VISUAL_STATES as readonly string[]).includes(state)) return state;
    }
  }
  return engineeringActive ? "engineering" : "idle";
}

function formForState(state: string, profile: string): { form: string; morphCommand: string } {
  if (state === "thinking" || state === "researching") return { form: "thinking_brain", morphCommand: "show_thinking_brain" };
  if (state === "speaking") return { form: profile === "unreal_command_room" ? "photorealistic_female_face" : "voice_energy", morphCommand: "show_voice_energy" };
  if (state === "business_operations") return { form: "business_statistics", morphCommand: "present_business_statistics" };
  if (["engineering", "browser_execution", "computer_execution"].includes(state)) return { form: "task_specific", morphCommand: "show_task_specific_form" };
  return { form: "natural_black_particles", morphCommand: "return_to_natural_particles" };
}

export interface VisualizationSyncInput {
  clientInstanceId: string;
  lastRenderedEventSeq: number;
  profile?: (typeof VISUALIZATION_PROFILES)[number];
  currentForm?: (typeof VISUAL_FORMS)[number];
  morphCommand?: (typeof MORPH_COMMANDS)[number];
  audioPlayback?: {
    turnId?: string;
    seq?: number;
    positionMs?: number;
    alignmentSource?: "provider" | "client_derived";
  };
  idempotencyKey: string;
}

/** Records a visual client's monotonic render/replay acknowledgement.
 *
 * The server cannot treat device-session writes as proof that a renderer consumed
 * replay, so visualization synchronization uses this explicit additive acknowledgement.
 * It is presentation metadata only and never authorizes actions.
 */
export async function syncVisualizationClient(userId: number, sessionId: string, input: VisualizationSyncInput) {
  return db.transaction(async (tx) => {
    const sessionRows = await tx.select().from(deviceSessions).where(and(eq(deviceSessions.sessionId, sessionId), eq(deviceSessions.userId, userId))).for("update");
    const session = sessionRows[0];
    if (!session) fail(404, "Visualization session not found");
    const deviceRows = await tx.select().from(deviceIdentities).where(and(eq(deviceIdentities.id, session.deviceDbId), eq(deviceIdentities.userId, userId))).for("update");
    const device = deviceRows[0];
    const conversationRows = await tx.select().from(deviceConversations).where(and(eq(deviceConversations.id, session.conversationDbId), eq(deviceConversations.userId, userId))).for("update");
    const conversation = conversationRows[0];
    if (!device || !conversation) fail(409, "Visualization session device or conversation is missing");
    if (session.status !== "active") fail(409, `Cannot synchronize a ${session.status} visualization session`);
    if (device.status !== "active") fail(409, "Cannot synchronize a revoked visualization device");
    if (!arrayValue(device.scopes).includes("ash.live")) fail(409, "Visualization device is missing the ash.live scope");
    const expectedProfile = visualizationProfileForSurface(device.surface);
    if (!expectedProfile) fail(400, `Visualization contracts do not support the ${device.surface} device surface`);
    if (input.profile && input.profile !== expectedProfile) fail(400, `Visualization profile does not match the ${device.surface} device surface`);
    if (!Number.isInteger(input.lastRenderedEventSeq) || input.lastRenderedEventSeq < 0) fail(400, "lastRenderedEventSeq must be a non-negative integer");
    if (input.lastRenderedEventSeq > conversation.latestSequence) fail(409, "Visual client cannot acknowledge an event sequence the server has not written");

    const metadata = objectValue(session.metadata);
    const clients = objectValue(metadata.visualizationSyncClients);
    const existing = objectValue(clients[input.clientInstanceId]);
    if (typeof existing.clientInstanceId !== "string" && Object.keys(clients).length >= 20) fail(409, "Visualization session supports at most 20 distinct render clients");
    const requestFingerprint = canonicalJson({
      clientInstanceId: input.clientInstanceId,
      lastRenderedEventSeq: input.lastRenderedEventSeq,
      profile: input.profile ?? null,
      currentForm: input.currentForm ?? null,
      morphCommand: input.morphCommand ?? null,
      audioPlayback: input.audioPlayback ?? null,
    });
    const idempotencyRow = Object.values(clients).map((row) => objectValue(row)).find((row) => row.idempotencyKey === input.idempotencyKey);
    if (idempotencyRow) {
      if (idempotencyRow.requestFingerprint !== requestFingerprint) fail(409, "Visualization sync idempotency key was already used with different parameters");
      return { duplicate: true, session, sync: idempotencyRow, synchronized: Number(idempotencyRow.lastRenderedEventSeq ?? 0) >= conversation.latestSequence, latestSequence: conversation.latestSequence };
    }
    const priorSeq = typeof existing.lastRenderedEventSeq === "number" ? existing.lastRenderedEventSeq : -1;
    if (priorSeq > input.lastRenderedEventSeq) fail(409, "Visualization render acknowledgement cannot move backwards");
    const sync = {
      contractVersion: VISUALIZATION_CONTRACT_VERSION,
      clientInstanceId: input.clientInstanceId,
      lastRenderedEventSeq: input.lastRenderedEventSeq,
      profile: input.profile ?? null,
      currentForm: input.currentForm ?? null,
      morphCommand: input.morphCommand ?? null,
      audioPlayback: input.audioPlayback ?? null,
      acknowledgedAt: new Date().toISOString(),
      latestSequenceAtAck: conversation.latestSequence,
      requestFingerprint,
      idempotencyKey: input.idempotencyKey,
    };
    const updatedMetadata = {
      ...metadata,
      visualizationSyncClients: {
        ...clients,
        [input.clientInstanceId]: sync,
      },
    };
    const updated = await tx.update(deviceSessions).set({ metadata: updatedMetadata, updatedAt: new Date() }).where(eq(deviceSessions.id, session.id)).returning();
    return { duplicate: false, session: updated[0] ?? session, sync, synchronized: input.lastRenderedEventSeq >= conversation.latestSequence, latestSequence: conversation.latestSequence };
  });
}

function latestVisualizationSync(metadataInput: unknown, profile: string): Record<string, unknown> | null {
  const clients = objectValue(objectValue(metadataInput).visualizationSyncClients);
  const rows = Object.values(clients).map((row) => objectValue(row)).filter((row) => typeof row.clientInstanceId === "string");
  const relevant = rows.filter((row) => row.profile == null || row.profile === profile);
  relevant.sort((left, right) => String(right.acknowledgedAt ?? "").localeCompare(String(left.acknowledgedAt ?? "")));
  return relevant[0] ?? null;
}

export async function getVisualizationSnapshot(userId: number, sessionId: string) {
  const [session] = await db.select().from(deviceSessions).where(and(eq(deviceSessions.sessionId, sessionId), eq(deviceSessions.userId, userId))).limit(1);
  if (!session) fail(404, "Visualization session not found");
  const [device] = await db.select().from(deviceIdentities).where(and(eq(deviceIdentities.id, session.deviceDbId), eq(deviceIdentities.userId, userId))).limit(1);
  const [conversation] = await db.select().from(deviceConversations).where(and(eq(deviceConversations.id, session.conversationDbId), eq(deviceConversations.userId, userId))).limit(1);
  if (!device || !conversation) fail(409, "Visualization session device or conversation is missing");

  const eventsDescending = await db.select().from(deviceEvents)
    .where(eq(deviceEvents.conversationDbId, conversation.id))
    .orderBy(desc(deviceEvents.sequence))
    .limit(200);
  const events = [...eventsDescending].reverse();
  const metadata = objectValue(conversation.metadata);
  const businessId = storedBusinessId(metadata.businessContext);

  const businessRows = businessId == null
    ? await db.select().from(businessesTable).where(eq(businessesTable.ownerId, userId)).orderBy(desc(businessesTable.updatedAt)).limit(50)
    : await db.select().from(businessesTable).where(and(eq(businessesTable.ownerId, userId), eq(businessesTable.id, businessId))).limit(1);
  const scopedBusinesses = businessRows;
  const missionActiveStatuses = ["planning", "running", "waiting_approval", "waiting_connection", "waiting_owner"];
  const omegaActiveStatuses = ["queued", "retrying", "active", "leased"];
  const [
    missionsAll,
    omegaAll,
    financialAll,
    revenueAll,
    healthAll,
    builderAll,
    missionActiveCountRows,
    omegaActiveCountRows,
    revenueAggregateRows,
    financialBudgetAggregateRows,
    businessCountRows,
    activeBusinessCountRows,
    activeBuilderCountRows,
    activeVisualSessionCountRows,
    connectedVisualDeviceCountRows,
  ] = await Promise.all([
    db.select().from(ashMissionsTable).where(eq(ashMissionsTable.userId, userId)).orderBy(desc(ashMissionsTable.updatedAt)).limit(20),
    db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.userId, userId)).orderBy(desc(omegaWorkforceTasks.updatedAt)).limit(20),
    db.select().from(financialGrowthMissions).where(eq(financialGrowthMissions.userId, userId)).orderBy(desc(financialGrowthMissions.updatedAt)).limit(20),
    db.select().from(revenueStreams).where(eq(revenueStreams.userId, userId)).orderBy(desc(revenueStreams.updatedAt)).limit(20),
    businessId == null
      ? db.select().from(businessHealthMetricsTable).where(eq(businessHealthMetricsTable.ownerUserId, userId)).orderBy(desc(businessHealthMetricsTable.computedAt)).limit(20)
      : db.select().from(businessHealthMetricsTable).where(and(eq(businessHealthMetricsTable.ownerUserId, userId), eq(businessHealthMetricsTable.businessId, businessId))).orderBy(desc(businessHealthMetricsTable.computedAt)).limit(1),
    db.select().from(builderSessions).where(eq(builderSessions.userId, userId)).orderBy(desc(builderSessions.lastActivityAt)).limit(10),
    db.select({ count: sql<number>`count(*)::int` }).from(ashMissionsTable).where(and(
      eq(ashMissionsTable.userId, userId),
      inArray(ashMissionsTable.status, missionActiveStatuses),
      ...(businessId == null ? [] : [eq(ashMissionsTable.businessId, businessId)]),
    )),
    db.select({ count: sql<number>`count(*)::int` }).from(omegaWorkforceTasks).where(and(
      eq(omegaWorkforceTasks.userId, userId),
      inArray(omegaWorkforceTasks.status, omegaActiveStatuses),
      ...(businessId == null ? [] : [eq(omegaWorkforceTasks.businessId, businessId)]),
    )),
    db.select({
      currency: revenueStreams.currency,
      numericCount: sql<number>`count(${revenueStreams.estimatedMonthlyRevenue})::int`,
      value: sql<number>`coalesce(sum(${revenueStreams.estimatedMonthlyRevenue}), 0)::float8`,
    }).from(revenueStreams).where(and(
      eq(revenueStreams.userId, userId),
      inArray(revenueStreams.status, ["active", "projected"]),
      ...(businessId == null ? [] : [eq(revenueStreams.businessId, businessId)]),
    )).groupBy(revenueStreams.currency),
    db.select({
      currency: financialGrowthMissions.currency,
      amountCents: sql<number>`coalesce(sum(${financialGrowthMissions.budgetCents}), 0)::int`,
    }).from(financialGrowthMissions).where(and(
      eq(financialGrowthMissions.userId, userId),
      ...(businessId == null ? [] : [eq(financialGrowthMissions.businessId, businessId)]),
    )).groupBy(financialGrowthMissions.currency),
    db.select({ count: sql<number>`count(*)::int` }).from(businessesTable).where(eq(businessesTable.ownerId, userId)),
    db.select({ count: sql<number>`count(*)::int` }).from(businessesTable).where(and(eq(businessesTable.ownerId, userId), eq(businessesTable.status, "active"))),
    db.select({ count: sql<number>`count(*)::int` }).from(builderSessions).where(and(
      eq(builderSessions.userId, userId),
      eq(builderSessions.sessionState, "active"),
      ...(businessId == null ? [] : [eq(builderSessions.businessId, businessId)]),
    )),
    db.select({ count: sql<number>`count(*)::int` }).from(deviceSessions).where(and(
      eq(deviceSessions.userId, userId),
      eq(deviceSessions.status, "active"),
      inArray(deviceSessions.surface, ["unreal", "web"]),
    )),
    db.select({ count: sql<number>`count(distinct ${deviceSessions.deviceDbId})::int` }).from(deviceSessions).where(and(
      eq(deviceSessions.userId, userId),
      eq(deviceSessions.status, "active"),
      inArray(deviceSessions.surface, ["unreal", "web"]),
    )),
  ]);
  const inBusiness = <T extends { businessId: number | null }>(rows: T[]) => rows.filter((row) => businessId == null || row.businessId === businessId).slice(0, 10);
  const missions = inBusiness(missionsAll);
  const omegaTasks = inBusiness(omegaAll);
  const financialMissions = inBusiness(financialAll);
  const streams = inBusiness(revenueAll);
  const activeBuilderCount = Number(activeBuilderCountRows[0]?.count ?? 0);
  const latestHealth = healthAll[0];
  const engineeringActive = activeBuilderCount > 0;
  const visualState = inferVisualState(eventsDescending, engineeringActive);
  const cue = latestCue(eventsDescending);
  const profile = visualizationProfileForSurface(device.surface);
  if (!profile) fail(400, `Visualization contracts do not support the ${device.surface} device surface`);
  const morph = formForState(visualState, profile);
  const connected = session.status === "active" && device.status === "active";
  const latestSequence = conversation.latestSequence;
  const clientRenderSync = latestVisualizationSync(session.metadata, profile);
  const lastAcknowledgedEventSeq = typeof clientRenderSync?.lastRenderedEventSeq === "number" ? clientRenderSync.lastRenderedEventSeq : null;
  const synchronized = lastAcknowledgedEventSeq != null && lastAcknowledgedEventSeq >= latestSequence;
  const projectedMonthlyRevenueByCurrency = mergeCurrencyTotals(
    revenueAggregateRows.filter((row) => Number(row.numericCount ?? 0) > 0),
    (row) => row.currency,
    (row) => Number(row.value ?? 0),
  );
  const exactCentMissionBudgetsByCurrency = mergeCurrencyTotals(
    financialBudgetAggregateRows,
    (row) => row.currency,
    (row) => Number(row.amountCents ?? 0),
  ).map((row) => ({ currency: row.currency, amountCents: Math.round(row.value) }));
  const projectedMonthlyRevenue = projectedMonthlyRevenueByCurrency.length === 1 ? projectedMonthlyRevenueByCurrency[0]!.value : null;
  const exactCentMissionBudgets = exactCentMissionBudgetsByCurrency.length === 1 ? exactCentMissionBudgetsByCurrency[0]!.amountCents : null;
  const currency = projectedMonthlyRevenueByCurrency.length === 1
    ? projectedMonthlyRevenueByCurrency[0]!.currency
    : exactCentMissionBudgetsByCurrency.length === 1
      ? exactCentMissionBudgetsByCurrency[0]!.currency
      : null;
  const activeVisualSessionCount = Number(activeVisualSessionCountRows[0]?.count ?? 0);
  const connectedDeviceCount = Number(connectedVisualDeviceCountRows[0]?.count ?? 0);
  const healthIssues = arrayValue(latestHealth?.issues).map((row) => objectValue(row));
  const alerts = [
    ...healthIssues.slice(0, 10).map((issue, index) => ({
      id: `health-${latestHealth?.id ?? 0}-${index}`,
      severity: typeof issue.severity === "string" ? issue.severity : "warning",
      source: "business_health",
      message: typeof issue.message === "string" ? issue.message : typeof issue.title === "string" ? issue.title : "Business health issue requires review",
    })),
    ...(connected ? [] : [{
      id: `visual-session-${session.sessionId}`,
      severity: "info",
      source: "visualization_session",
      message: "Visualization is disconnected; ASH intelligence and execution remain independent",
    }]),
  ];

  return {
    contractVersion: VISUALIZATION_CONTRACT_VERSION,
    generatedAt: new Date().toISOString(),
    profile,
    authentication: { authenticatedUserId: userId, activeBearerVerified: true, deviceScopes: device.scopes },
    sessionContinuity: {
      conversationId: conversation.conversationId,
      deviceSessionId: session.sessionId,
      sessionStatus: session.status,
      deviceStatus: device.status,
      reconnectCount: session.reconnectCount,
      latestSequence,
      lastEventSeq: session.lastEventSeq,
      lastAcknowledgedEventSeq,
      synchronized,
      serverReplayAvailable: true,
      replayAfterSeq: lastAcknowledgedEventSeq ?? 0,
      sharedConversationPreserved: conversation.status === "active",
      clientRenderSync,
    },
    visualization: {
      connected,
      outageInterruptsAsh: false,
      currentState: visualState,
      stateBasis: "durable_event_inference",
      realtimeStateAuthority: "ASH Live avatar.state and avatar.cue events are authoritative for live rendering; REST snapshots only infer the latest durable evidence",
      avatarState: typeof cue.state === "string" ? cue.state : visualState,
      emotion: typeof cue.emotion === "string" ? cue.emotion : "neutral",
      gesture: typeof cue.gesture === "string" ? cue.gesture : "none",
      facialExpression: typeof cue.facialExpression === "string" ? cue.facialExpression : "neutral",
      currentForm: morph.form,
      morphCommand: {
        command: morph.morphCommand,
        targetForm: morph.form,
        blend: 1,
        durationMs: 600,
        reason: `state:${visualState}`,
      },
      supportedForms: VISUAL_FORMS,
      supportedMorphCommands: MORPH_COMMANDS,
      supportedVisemes: SUPPORTED_VISEMES,
      supportedFacialExpressions: FACIAL_EXPRESSIONS,
    },
    voice: {
      speak: session.speak,
      voice: session.voice,
      audioTiming: audioTimingContract,
    },
    businessContext: {
      businessId,
      businesses: scopedBusinesses.map((row) => ({ id: row.id, name: row.name, businessType: row.businessType, status: row.status, origin: row.origin })),
    },
    conversation: {
      title: conversation.title,
      latestSequence,
      eventWindowLimit: 200,
      eventsTruncated: latestSequence > events.length,
      events: events.map((event) => ({
        eventId: event.eventId,
        sequence: event.sequence,
        eventType: event.eventType,
        actorRole: event.actorRole,
        turnId: event.turnId,
        payload: event.payload,
        createdAt: event.createdAt,
      })),
    },
    states: {
      thinking: visualState === "thinking",
      research: visualState === "researching" || missions.some((row) => /research/i.test(row.goal) && ["planning", "running"].includes(row.status)),
      engineering: engineeringActive || visualState === "engineering",
      browserExecution: visualState === "browser_execution",
      computerExecution: visualState === "computer_execution",
      businessOperations: scopedBusinesses.length > 0,
    },
    businessOperations: {
      health: latestHealth ? {
        overallScore: latestHealth.overallScore,
        status: latestHealth.status,
        connectionScore: latestHealth.connectionScore,
        performanceScore: latestHealth.performanceScore,
        revenueScore: latestHealth.revenueScore,
        automationScore: latestHealth.automationScore,
        computedAt: latestHealth.computedAt,
      } : null,
      activeBusinessCount: Number(activeBusinessCountRows[0]?.count ?? 0),
      scopedBusinessCount: businessId == null ? Number(businessCountRows[0]?.count ?? 0) : scopedBusinesses.length,
    },
    agentActivity: {
      activeCount: Number(omegaActiveCountRows[0]?.count ?? 0),
      sampleLimit: 10,
      tasks: omegaTasks.map((row) => ({ taskId: row.taskId, title: row.title, departmentKey: row.departmentKey, roleKey: row.roleKey, status: row.status, costCents: row.costCents, updatedAt: row.updatedAt })),
    },
    missionProgress: {
      activeCount: Number(missionActiveCountRows[0]?.count ?? 0),
      sampleLimit: 10,
      missions: missions.map((row) => ({ id: row.id, goal: row.goal, status: row.status, stepRuns: row.stepRuns, waitingFor: row.waitingFor, updatedAt: row.updatedAt })),
    },
    revenue: {
      sampleLimit: 10,
      streams: streams.map((row) => ({ streamId: row.streamId, title: row.title, streamType: row.streamType, status: row.status, estimatedMonthlyRevenue: row.estimatedMonthlyRevenue, currency: row.currency })),
      projectedMonthlyRevenue,
      projectedMonthlyRevenueByCurrency,
      currency,
      mixedCurrencies: projectedMonthlyRevenueByCurrency.length > 1,
      projectionNotGuarantee: true,
    },
    financialStatistics: {
      exactCentMissionBudgets,
      exactCentMissionBudgetsByCurrency,
      currency,
      mixedCurrencies: exactCentMissionBudgetsByCurrency.length > 1,
      sampleLimit: 10,
      financialMissions: financialMissions.map((row) => ({ missionId: row.missionId, name: row.name, status: row.status, budgetCents: row.budgetCents, spendingCapCents: row.spendingCapCents, targetMonthlyCents: row.targetMonthlyCents })),
      liveMoneyActivationPerformedByThisContract: false,
    },
    analytics: {
      businessCount: Number(businessCountRows[0]?.count ?? 0),
      connectedDeviceCount,
      activeVisualSessionCount,
      eventCount: latestSequence,
      latestHealthScore: latestHealth?.overallScore ?? null,
    },
    charts: [
      {
        id: "projected_revenue_by_stream",
        type: "bar",
        title: "Projected monthly revenue by stream",
        currency,
        series: streams.map((row) => ({ label: row.title, value: row.estimatedMonthlyRevenue ?? null, currency: row.currency ?? null, streamType: row.streamType })),
        evidence: "projected_not_guaranteed",
      },
      {
        id: "business_health_scores",
        type: "radar",
        title: "Business health",
        series: latestHealth ? [
          { label: "overall", value: latestHealth.overallScore },
          { label: "connections", value: latestHealth.connectionScore },
          { label: "performance", value: latestHealth.performanceScore },
          { label: "revenue", value: latestHealth.revenueScore },
          { label: "automation", value: latestHealth.automationScore },
        ] : [],
      },
    ],
    alerts,
    adapters: {
      unreal: { preserved: true, commandRoomProfile: "unreal_command_room", realAssetsVerified: false },
      builderParticle: { contractProfile: "builder_particle", separateIntelligence: false },
      spline: { futureAdapterSupported: true, separateIntelligence: false },
    },
  };
}
