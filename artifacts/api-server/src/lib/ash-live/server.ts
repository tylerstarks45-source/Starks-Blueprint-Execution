// ASH Live: one realtime WebSocket session per connected ASH body (web
// simulator, Unreal character, desktop, mobile). The intelligence is the same
// tool-using ASH agent as chat; this layer adds turn-taking, interruption,
// speech playback, constrained animation cues and live progress
// from background missions.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { desc, eq, inArray } from "drizzle-orm";
import { computeSessionActionsTable, computeSessionsTable, db, runtimeJobsTable } from "@workspace/db";
import { runAshTurn } from "../ash-agent";
import { ASH_TOOLS, getTool } from "../ash-agent/tools";
import { buildAshSystemPrompt } from "../ash-agent/context";
import { recordUserMessage } from "../ash-agent/persona";
import { listMissions } from "../ash-missions";
import { synthesizeSpeech, transcribeAudio, audioFormatFor } from "../openrouter-media";
import { OutOfCreditsError, DailyAiLimitError } from "../credits";
import { verifyActiveToken } from "../auth";
import { freezeBusinessContext, resolveBusinessContext, storedBusinessId } from "../business-context";
import { bindLiveDeviceConversationBusiness, recordLiveDeviceEvent, validateLiveDeviceSession } from "../device-lifecycle";
import { logger } from "../logger";
import { isComputeViewportProxyPath } from "../compute/viewport-proxy";
import {
  ASH_LIVE_PATH, ASH_LIVE_PROTOCOL, ASH_LIVE_SUBPROTOCOL, AVATAR_STATES, EMOTIONS, GESTURES, LIVE_VOICES, DEFAULT_VOICE,
  FACIAL_EXPRESSIONS, MORPH_COMMANDS, SUPPORTED_VISEMES, VISUAL_FORMS, VISUAL_STATES,
  AshLiveServerMessage, ClientMessage, MAX_LIVE_HISTORY, cueForReply, facialExpressionForCue, toSpokenText,
} from "./protocol";

const HEARTBEAT_MS = 30_000;
const PROGRESS_POLL_MS = 5_000;
const MAX_CONNECTIONS = 500;
const MAX_CONNECTIONS_PER_USER = 5;
const MAX_TURNS_PER_MINUTE = 20;
const MAX_PAYLOAD = 12 * 1024 * 1024;

type Settings = { surface: "live" | "unreal" | "desktop" | "mobile" | "web"; page: string | null; speak: boolean; voice: string; businessId: number | null };
type Turn = { id: string; controller: AbortController };
const LIVE_TOOLS = ASH_TOOLS.map((tool) => tool.function.name)
  .filter((name) => getTool(name)?.kind !== "client" || name === "navigate");

const connections = new Map<number, Set<WebSocket>>();

function errorCode(err: unknown): { code: string; message: string } {
  if (err instanceof DailyAiLimitError) return { code: "daily_ai_limit", message: err.message };
  if (err instanceof OutOfCreditsError) return { code: "out_of_credits", message: "Out of credits" };
  return { code: "unavailable", message: "ASH is unavailable right now" };
}

async function listComputeProgress(userId: number): Promise<Array<Record<string, unknown>>> {
  const sessions = await db.select().from(computeSessionsTable)
    .where(eq(computeSessionsTable.userId, userId))
    .orderBy(desc(computeSessionsTable.updatedAt))
    .limit(20);
  if (!sessions.length) return [];
  const runtimeJobIds = [...new Set(sessions.map((session) => session.runtimeJobId).filter((value): value is string => Boolean(value)))];
  const runtimeJobs = runtimeJobIds.length
    ? await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, runtimeJobIds))
    : [];
  const runtimeByJobId = new Map(runtimeJobs.map((job) => [job.jobId, job]));
  const sessionDbIds = sessions.map((session) => session.id);
  const actions = await db.select({
    sessionDbId: computeSessionActionsTable.sessionDbId,
    status: computeSessionActionsTable.status,
  }).from(computeSessionActionsTable).where(inArray(computeSessionActionsTable.sessionDbId, sessionDbIds));
  return sessions.map((session) => {
    const runtimeJob = session.runtimeJobId ? runtimeByJobId.get(session.runtimeJobId) : undefined;
    const sessionActions = actions.filter((action) => action.sessionDbId === session.id);
    const payload = (runtimeJob?.payload ?? {}) as Record<string, unknown>;
    return {
      computeSessionId: session.sessionId,
      missionId: session.missionId,
      businessId: session.businessId,
      workspaceId: session.workspaceId,
      taskKey: session.taskKey,
      state: session.state,
      controlOwner: session.controlOwner,
      viewportState: session.viewportState,
      providerState: session.providerState,
      runtimeJobId: session.runtimeJobId,
      runtimeStatus: runtimeJob?.status ?? null,
      runtimeProgress: runtimeJob?.progress ?? null,
      progressBasis: "durable_runtime_progress_provider_state_and_action_counts",
      actionsTotal: sessionActions.length,
      actionsCompleted: sessionActions.filter((action) => ["completed", "succeeded"].includes(action.status)).length,
      actionsFailed: sessionActions.filter((action) => action.status === "failed").length,
      maxSteps: typeof payload.maxSteps === "number" ? payload.maxSteps : null,
      error: session.error,
      updatedAt: session.updatedAt.toISOString(),
    };
  });
}

class LiveSession {
  readonly id = randomUUID();
  private polling = false;
  private busy = false;
  private historyInitialized = false;
  settings: Settings = { surface: "live", page: null, speak: true, voice: DEFAULT_VOICE, businessId: null };
  history: Array<{ role: "user" | "assistant"; content: string }> = [];
  turn: Turn | null = null;
  turnTimes: number[] = [];
  progress = new Map<number, string>();
  computeProgress = new Map<string, string>();
  timers: NodeJS.Timeout[] = [];
  alive = true;
  deviceSessionId: string | null = null;
  deviceConversationDbId: number | null = null;
  deviceSurface: Settings["surface"] | null = null;
  deviceScopes: string[] = [];

  constructor(private ws: WebSocket, private readonly userId: number, private readonly token: string) {
    ws.on("message", (raw, isBinary) => {
      if (this.ws.readyState !== WebSocket.OPEN) return;
      void this.onMessage(raw.toString(), isBinary).catch(() => this.close(1011, "Session failed"));
    });
    ws.on("pong", () => { this.alive = true; });
    ws.on("close", () => this.dispose());
    ws.on("error", () => this.dispose());
  }

  send(type: string, data: Record<string, unknown> = {}): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    const payload = { type, ...data };
    const parsed = AshLiveServerMessage.safeParse(payload);
    if (!parsed.success) {
      logger.error({ eventType: type, issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code })) }, "ASH Live server event rejected by realtime contract");
      return;
    }
    this.ws.send(JSON.stringify(payload));
  }
  state(state: (typeof AVATAR_STATES)[number]): void { this.send("avatar.state", { state }); }

  async recordDeviceEvent(eventType: "user.text" | "assistant.text" | "user.audio" | "user.interrupt" | "user.speech_start" | "page.change" | "session.clear", payload: Record<string, unknown>, turnId: string | undefined, idempotencyKey: string): Promise<void> {
    if (!this.deviceSessionId) return;
    const result = await recordLiveDeviceEvent(this.userId, this.deviceSessionId, { eventType, payload, turnId, idempotencyKey });
    if (result && typeof result === "object" && "error" in result) throw new Error(`Device event recording failed: ${String((result as { error?: unknown }).error)}`);
  }

  close(code: number, reason: string): void {
    this.turn?.controller.abort();
    this.ws.close(code, reason);
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.turn?.controller.abort();
    const open = connections.get(this.userId);
    open?.delete(this.ws);
    if (open?.size === 0) connections.delete(this.userId);
  }

  async onMessage(raw: string, isBinary: boolean): Promise<void> {
    let json: unknown;
    try { json = isBinary ? null : JSON.parse(raw); } catch { json = null; }
    const parsed = ClientMessage.safeParse(json);
    if (!parsed.success) { this.send("error", { code: "bad_message", message: "Unrecognised message" }); return; }
    const msg = parsed.data;
    switch (msg.type) {
      case "ping": this.send("pong", { at: new Date().toISOString() }); return;
      case "session.start": {
        let linkedHistory: Array<{ role: "user" | "assistant"; content: string }> | null = null;
        let linkedSettings: Settings | null = null;
        let linkedConversationDbId = this.deviceConversationDbId;
        let candidateDeviceSessionId = this.deviceSessionId;
        let candidateDeviceSurface = this.deviceSurface;
        let candidateDeviceScopes = this.deviceScopes;
        const previousPage = this.deviceSessionId ? this.settings.page : null;
        if (this.deviceSessionId && msg.surface && msg.surface !== this.deviceSurface) {
          this.send("error", { code: "device_surface_mismatch", message: "Device session surface cannot be changed after registration" });
          return;
        }
        if (msg.deviceSessionId) {
          if (this.deviceSessionId && this.deviceSessionId !== msg.deviceSessionId) {
            this.send("error", { code: "device_session_mismatch", message: "This ASH Live connection is already bound to a different device session" });
            return;
          }
          const linked = await validateLiveDeviceSession(this.userId, msg.deviceSessionId);
          if (!linked) {
            this.send("error", { code: "device_session_invalid", message: "Device session is missing, inactive or not permitted for ASH Live" });
            return;
          }
          if (msg.surface && msg.surface !== linked.session.surface) {
            this.send("error", { code: "device_surface_mismatch", message: "Device session surface cannot be changed after registration" });
            return;
          }
          candidateDeviceSessionId = msg.deviceSessionId;
          candidateDeviceSurface = linked.session.surface;
          candidateDeviceScopes = Array.isArray(linked.device.scopes) ? linked.device.scopes.map(String) : [];
          linkedConversationDbId = linked.conversation.id;
          linkedHistory = linked.messages;
          const conversationMetadata = linked.conversation.metadata && typeof linked.conversation.metadata === "object" ? linked.conversation.metadata as Record<string, unknown> : {};
          linkedSettings = {
            surface: linked.session.surface,
            page: linked.session.page,
            speak: linked.session.speak,
            voice: linked.session.voice,
            businessId: storedBusinessId(conversationMetadata["businessContext"]),
          };
        } else if (this.deviceSessionId) {
          const current = await validateLiveDeviceSession(this.userId, this.deviceSessionId);
          if (!current) {
            this.send("error", { code: "device_session_invalid", message: "Device session is missing, inactive or not permitted for ASH Live" });
            return;
          }
          candidateDeviceSurface = current.session.surface;
          candidateDeviceScopes = Array.isArray(current.device.scopes) ? current.device.scopes.map(String) : [];
          linkedConversationDbId = current.conversation.id;
          const currentMetadata = current.conversation.metadata && typeof current.conversation.metadata === "object" ? current.conversation.metadata as Record<string, unknown> : {};
          linkedSettings = {
            surface: current.session.surface,
            page: this.settings.page,
            speak: this.settings.speak,
            voice: this.settings.voice,
            businessId: storedBusinessId(currentMetadata["businessContext"]),
          };
        }
        const nextSpeak = msg.speak ?? linkedSettings?.speak ?? this.settings.speak;
        if (candidateDeviceSessionId && nextSpeak && !candidateDeviceScopes.includes("voice.output")) {
          this.send("error", { code: "device_scope_missing", message: "Device session is not permitted to use voice output" });
          return;
        }
        const socketBusinessId = this.settings.businessId;
        const linkedBusinessId = linkedSettings?.businessId ?? null;
        if (socketBusinessId != null && linkedBusinessId != null && socketBusinessId !== linkedBusinessId) {
          this.send("error", { code: "business_context_mismatch", message: "This ASH Live conversation is bound to a different business context" });
          return;
        }
        let nextBusinessId = socketBusinessId ?? linkedBusinessId ?? null;
        if (nextBusinessId != null && !(await resolveBusinessContext({ userId: this.userId, businessId: nextBusinessId }))) {
          this.send("error", { code: "business_not_found", message: "Business not found" });
          return;
        }
        if (msg.businessId != null) {
          if (nextBusinessId != null && nextBusinessId !== msg.businessId) {
            this.send("error", { code: "business_context_mismatch", message: "This ASH Live conversation is bound to a different business context" });
            return;
          }
          const businessContext = await resolveBusinessContext({ userId: this.userId, businessId: msg.businessId });
          if (!businessContext) {
            this.send("error", { code: "business_not_found", message: "Business not found" });
            return;
          }
          nextBusinessId = businessContext.businessId;
        }
        if (linkedConversationDbId != null && linkedBusinessId == null && nextBusinessId != null) {
          const businessContext = await resolveBusinessContext({ userId: this.userId, businessId: nextBusinessId });
          if (!businessContext) {
            this.send("error", { code: "business_not_found", message: "Business not found" });
            return;
          }
          if (!candidateDeviceSessionId) {
            this.send("error", { code: "device_session_invalid", message: "Device session is missing, inactive or not permitted for ASH Live" });
            return;
          }
          const binding = await bindLiveDeviceConversationBusiness(this.userId, candidateDeviceSessionId, freezeBusinessContext(businessContext));
          if (binding === "conflict") {
            this.send("error", { code: "business_context_mismatch", message: "This ASH Live conversation is bound to a different business context" });
            return;
          }
          if (binding === "invalid") {
            this.send("error", { code: "device_session_invalid", message: "Device session is missing, inactive or not permitted for ASH Live" });
            return;
          }
        }
        if (msg.deviceSessionId) {
          this.deviceSessionId = candidateDeviceSessionId;
          this.deviceSurface = candidateDeviceSurface;
          this.deviceScopes = candidateDeviceScopes;
        }
        this.deviceConversationDbId = linkedConversationDbId ?? this.deviceConversationDbId;
        this.settings = {
          surface: candidateDeviceSurface ?? linkedSettings?.surface ?? msg.surface ?? this.settings.surface,
          page: msg.page ?? linkedSettings?.page ?? this.settings.page,
          speak: nextSpeak,
          voice: msg.voice ?? linkedSettings?.voice ?? this.settings.voice,
          businessId: nextBusinessId,
        };
        if (!this.historyInitialized || linkedHistory) {
          this.history = linkedHistory ?? msg.history ?? [];
          this.historyInitialized = true;
        }
        if (this.deviceSessionId && previousPage && this.settings.page && previousPage !== this.settings.page) {
          try {
            await this.recordDeviceEvent(
              "page.change",
              { page: this.settings.page, surface: this.settings.surface, source: "ash_live" },
              undefined,
              `live-page:${this.deviceSessionId}:${randomUUID()}`,
            );
          } catch (err) {
            logger.warn({ err: err instanceof Error ? err.message : String(err), userId: this.userId }, "ASH Live page-change event recording failed");
          }
        }
        this.send("session.updated", { settings: this.settings, deviceSessionId: this.deviceSessionId ?? undefined });
        if (linkedHistory) {
          this.send("session.history", { deviceSessionId: this.deviceSessionId, messages: linkedHistory, source: "server" });
        }
        return;
      }
      case "session.clear": {
        this.historyInitialized = true;
        if (this.turn && !this.turn.controller.signal.aborted) await this.interrupt("idle");
        else this.state("idle");
        if (this.deviceSessionId) await this.recordDeviceEvent("session.clear", {}, undefined, `live-clear:${this.deviceSessionId}:${randomUUID()}`);
        this.history = [];
        this.send("session.cleared");
        return;
      }
      case "user.speech_start":
        // Barge-in: the user started talking, so ASH stops speaking at once.
        if (this.deviceSessionId && !this.deviceScopes.includes("voice.input")) {
          this.send("error", { code: "device_scope_missing", message: "Device session is not permitted to use voice input" });
          return;
        }
        if (this.deviceSessionId) await this.recordDeviceEvent("user.speech_start", {}, undefined, `live-speech-start:${this.deviceSessionId}:${randomUUID()}`);
        if (this.turn) await this.interrupt();
        this.state("listening");
        return;
      case "user.interrupt":
        if (this.turn) await this.interrupt("idle"); else this.state("idle");
        return;
      case "user.text":
        return this.runTurn(msg.turnId ?? randomUUID(), { text: msg.text });
      case "user.audio":
        return this.runTurn(msg.turnId ?? randomUUID(), { audio: Buffer.from(msg.audioBase64, "base64"), mimeType: msg.mimeType });
    }
  }

  async start(): Promise<void> {
    this.send("session.ready", {
      protocol: ASH_LIVE_PROTOCOL, sessionId: this.id, settings: this.settings,
      vocabulary: {
        states: AVATAR_STATES,
        visualStates: VISUAL_STATES,
        emotions: EMOTIONS,
        facialExpressions: FACIAL_EXPRESSIONS,
        gestures: GESTURES,
        voices: LIVE_VOICES,
        visemes: SUPPORTED_VISEMES,
        visualForms: VISUAL_FORMS,
        morphCommands: MORPH_COMMANDS,
      },
    });
    this.state("idle");
    this.timers.push(setInterval(() => { void this.pollProgress(false); }, PROGRESS_POLL_MS));
    await this.pollProgress(true);
  }

  async interrupt(state: "listening" | "idle" = "listening"): Promise<void> {
    const turn = this.turn!;
    if (turn.controller.signal.aborted) return;
    if (this.deviceSessionId) {
      try {
        await this.recordDeviceEvent("user.interrupt", { turnId: turn.id, source: "ash_live" }, turn.id, `live-interrupt:${this.deviceSessionId}:${turn.id}`);
      } catch (err) {
        logger.warn({ err: err instanceof Error ? err.message : String(err), userId: this.userId }, "ASH Live interruption event recording failed");
      }
    }
    turn.controller.abort();
    this.send("ash.turn.end", { turnId: turn.id, interrupted: true });
    this.state(state);
  }


  /** Re-reads the durable conversation scope and adopts or establishes its immutable business binding. */
  private async syncDeviceBusiness(): Promise<"ok" | "invalid" | "mismatch" | "not_found"> {
    if (!this.deviceSessionId) return "ok";
    const linked = await validateLiveDeviceSession(this.userId, this.deviceSessionId);
    if (!linked) return "invalid";
    this.deviceConversationDbId = linked.conversation.id;
    const conversationMetadata = linked.conversation.metadata && typeof linked.conversation.metadata === "object" ? linked.conversation.metadata as Record<string, unknown> : {};
    const conversationBusinessId = storedBusinessId(conversationMetadata["businessContext"]);
    const socketBusinessId = this.settings.businessId;
    if (conversationBusinessId != null) {
      if (socketBusinessId != null && socketBusinessId !== conversationBusinessId) return "mismatch";
      if (socketBusinessId == null) this.settings = { ...this.settings, businessId: conversationBusinessId };
      return "ok";
    }
    if (socketBusinessId == null) return "ok";
    const businessContext = await resolveBusinessContext({ userId: this.userId, businessId: socketBusinessId });
    if (!businessContext) return "not_found";
    const binding = await bindLiveDeviceConversationBusiness(this.userId, this.deviceSessionId, freezeBusinessContext(businessContext));
    if (binding === "bound" || binding === "same") return "ok";
    if (binding === "invalid") return "invalid";
    const refreshed = await validateLiveDeviceSession(this.userId, this.deviceSessionId);
    if (!refreshed) return "invalid";
    const refreshedMetadata = refreshed.conversation.metadata && typeof refreshed.conversation.metadata === "object" ? refreshed.conversation.metadata as Record<string, unknown> : {};
    return storedBusinessId(refreshedMetadata["businessContext"]) === socketBusinessId ? "ok" : "mismatch";
  }

  async runTurn(turnId: string, input: { text?: string; audio?: Buffer; mimeType?: string }): Promise<void> {
    this.historyInitialized = true;
    const userId = this.userId;
    if (input.audio && this.deviceSessionId && !this.deviceScopes.includes("voice.input")) {
      this.send("error", { code: "device_scope_missing", message: "Device session is not permitted to use voice input", turnId });
      return;
    }
    if (this.busy) { this.send("error", { code: "turn_busy", message: "The previous turn is still finishing. Try again in a moment.", turnId }); return; }
    const now = Date.now();
    this.turnTimes = this.turnTimes.filter((t) => now - t < 60_000);
    if (this.turnTimes.length >= MAX_TURNS_PER_MINUTE) { this.send("error", { code: "rate_limited", message: "Slow down a little", turnId }); return; }
    this.turnTimes.push(now);
    this.busy = true;
    const turn: Turn = { id: turnId, controller: new AbortController() };
    const { signal } = turn.controller;
    const providerSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    this.turn = turn;
    this.state("thinking");
    this.send("avatar.cue", { turnId, emotion: "focused", gesture: "think", facialExpression: facialExpressionForCue("focused", "think") });
    try {
      if (await verifyActiveToken(this.token) !== userId) {
        this.close(4401, "Unauthorized");
        return;
      }
      const initialSync = await this.syncDeviceBusiness();
      if (initialSync === "invalid") {
        this.send("error", { code: "device_session_invalid", message: "Device session is no longer active", turnId });
        this.close(4403, "Device session inactive");
        return;
      }
      if (initialSync === "mismatch" || initialSync === "not_found") {
        this.send("error", { code: initialSync === "mismatch" ? "business_context_mismatch" : "business_not_found", message: initialSync === "mismatch" ? "This ASH Live conversation is bound to a different business context" : "Business not found", turnId });
        return;
      }
      const settings = this.settings;
      const businessAtStart = settings.businessId;
      signal.throwIfAborted();
      let text = input.text ?? "";
      if (input.audio && this.deviceSessionId) {
        await this.recordDeviceEvent("user.audio", { mimeType: input.mimeType ?? "audio/webm", source: "ash_live" }, turnId, `live-user-audio:${this.deviceSessionId}:${turnId}`);
      }
      if (input.audio) {
        text = (await transcribeAudio({ audio: input.audio, format: audioFormatFor(input.mimeType, input.audio), userId, signal: providerSignal, attribution: { ashSubsystem: "ash_live", agentId: "voice_input", priority: "high" } })).trim();
        if (turn.controller.signal.aborted) return;
        if (!text) { this.finish(turn, { code: "no_speech", message: "I didn't catch that." }); return; }
      }
      if (this.deviceSessionId) {
        await this.recordDeviceEvent("user.text", { text, source: input.audio ? "voice" : "text" }, turnId, `live-user-text:${this.deviceSessionId}:${turnId}`);
      }
      this.send("transcript.user", { turnId, text, source: input.audio ? "voice" : "text" });
      const systemPrompt = await buildAshSystemPrompt({ userId, message: text, surface: settings.surface, page: settings.page, businessId: settings.businessId, spoken: settings.speak });
      signal.throwIfAborted();
      const result = await runAshTurn({ userId, message: text, businessId: settings.businessId, history: this.history, systemPrompt, toolNames: LIVE_TOOLS, signal: providerSignal });
      if (turn.controller.signal.aborted) return;
      if (this.deviceSessionId) {
        const finalSync = await this.syncDeviceBusiness();
        if (finalSync === "invalid") {
          this.send("error", { code: "device_session_invalid", message: "Device session is no longer active", turnId });
          this.close(4403, "Device session inactive");
          return;
        }
        if (finalSync === "mismatch" || finalSync === "not_found") {
          this.finish(turn, { code: finalSync === "mismatch" ? "business_context_mismatch" : "business_not_found", message: finalSync === "mismatch" ? "This ASH Live conversation is bound to a different business context" : "Business not found" });
          return;
        }
        if (this.settings.businessId !== businessAtStart) {
          this.finish(turn, { code: "business_context_changed", message: "The conversation business context changed while the turn was running" });
          return;
        }
        await this.recordDeviceEvent("assistant.text", { text: result.content, source: "ash_live" }, turnId, `live-assistant-text:${this.deviceSessionId}:${turnId}`);
      }
      this.history = [...this.history, { role: "user" as const, content: text }, { role: "assistant" as const, content: result.content }].slice(-MAX_LIVE_HISTORY);
      recordUserMessage(userId, text).catch(() => {});
      const spokenText = toSpokenText(result.content);
      this.send("ash.text", { turnId, text: result.content, spokenText, actions: result.clientCalls, steps: result.steps });
      const cue = cueForReply(result.content, result.steps);
      this.send("avatar.cue", { turnId, ...cue, facialExpression: facialExpressionForCue(cue.emotion, cue.gesture) });
      if (settings.speak && spokenText) await this.speak(turn, spokenText, settings.voice, providerSignal);
      this.finish(turn);
    } catch (err) {
      if (turn.controller.signal.aborted) return;
      if (!(err instanceof OutOfCreditsError || err instanceof DailyAiLimitError)) {
        logger.warn({ err: err instanceof Error ? err.message : String(err), userId }, "ASH Live turn failed");
      }
      this.finish(turn, errorCode(err));
    } finally {
      this.busy = false;
      if (this.turn === turn) this.turn = null;
    }
  }

  async speak(turn: Turn, spokenText: string, voice: string, signal: AbortSignal): Promise<void> {
    try {
      const audio = await synthesizeSpeech({ text: spokenText, voice, userId: this.userId, signal, attribution: { ashSubsystem: "ash_live", agentId: "voice_output", priority: "high" } });
      if (turn.controller.signal.aborted) return;
      this.state("speaking");
      this.send("ash.speech", {
        turnId: turn.id,
        seq: 0,
        last: true,
        text: spokenText,
        mimeType: "audio/mpeg",
        audioBase64: audio.toString("base64"),
        audioTiming: {
          encoding: "mp3",
          audioBytes: audio.length,
          durationMs: null,
          wordTimings: null,
          visemeTrack: null,
          alignmentSource: "client_derived",
        },
      });
    } catch (err) {
      if (!turn.controller.signal.aborted) this.send("ash.speech.error", { turnId: turn.id, ...errorCode(err) });
    }
  }

  finish(turn: Turn, error?: { code: string; message: string }): void {
    if (turn.controller.signal.aborted) return;
    if (error) this.send("error", { turnId: turn.id, ...error });
    this.send("ash.turn.end", { turnId: turn.id, interrupted: false });
    if (this.turn === turn) this.turn = null;
    // Speech may still be playing on the client; it reports user.speech_start or sends the next turn.
    this.state("idle");
  }

  async pollProgress(initial: boolean): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      if (!initial && await verifyActiveToken(this.token) !== this.userId) {
        this.close(4401, "Unauthorized");
        return;
      }
      const missions = await listMissions(this.userId, 10);
      const tasks = missions.map((m) => ({
        missionId: m.id, goal: m.goal, status: m.status, businessId: m.businessId,
        stepsDone: m.steps.filter((s) => s.status === "done").length, stepsTotal: m.steps.length,
        currentStep: m.steps.find((s) => s.status === "pending")?.title ?? null, waitingFor: m.waitingFor,
        updatedAt: m.updatedAt.toISOString(),
      }));
      const computeJobs = await listComputeProgress(this.userId);
      if (initial) this.send("tasks.snapshot", { tasks, computeJobs });
      for (const t of tasks) {
        const sig = JSON.stringify(t);
        if (!initial && this.progress.get(t.missionId) !== sig) this.send("task.progress", t);
        this.progress.set(t.missionId, sig);
      }
      for (const job of computeJobs) {
        const key = String(job.computeSessionId);
        const sig = JSON.stringify(job);
        if (!initial && this.computeProgress.get(key) !== sig) this.send("compute.progress", { job });
        this.computeProgress.set(key, sig);
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "ASH Live progress poll failed");
    } finally {
      this.polling = false;
    }
  }
}

/** Adds the ASH Live WebSocket endpoint to the HTTP server. Returns a function that closes every session. */
export function attachAshLive(server: Server, opts: { isAllowedOrigin: (origin: string) => boolean }): () => void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD,
    handleProtocols: (offered) => offered.has(ASH_LIVE_SUBPROTOCOL) ? ASH_LIVE_SUBPROTOCOL : false,
  });
  const sessions = new Map<WebSocket, LiveSession>();
  let shuttingDown = false;

  function reject(socket: Duplex, status: string): void {
    if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  async function authorizeUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const origin = req.headers.origin;
    if (origin && !opts.isAllowedOrigin(origin)) { reject(socket, "403 Forbidden"); return; }
    // Browsers cannot set Authorization on WebSocket; the credential is offered
    // alongside the actual subprotocol, is never selected, and never goes in the URL.
    const offered = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((part) => part.trim());
    const token = offered.find((part) => part.startsWith("auth."))?.slice(5);
    if (!offered.includes(ASH_LIVE_SUBPROTOCOL) || !token || token.length > 4096) { reject(socket, "401 Unauthorized"); return; }
    const userId = await verifyActiveToken(token);
    if (socket.destroyed) return;
    if (userId === null) { reject(socket, "401 Unauthorized"); return; }
    if (shuttingDown || sessions.size >= MAX_CONNECTIONS) { reject(socket, "503 Service Unavailable"); return; }
    const open = connections.get(userId) ?? new Set<WebSocket>();
    if (open.size >= MAX_CONNECTIONS_PER_USER) { reject(socket, "429 Too Many Requests"); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      open.add(ws);
      connections.set(userId, open);
      const session = new LiveSession(ws, userId, token);
      sessions.set(ws, session);
      ws.on("close", () => sessions.delete(ws));
      void session.start().catch(() => session.close(1011, "Session failed"));
    });
  }

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? "").split("?")[0];
    if (pathname !== ASH_LIVE_PATH) {
      if (isComputeViewportProxyPath(pathname)) return;
      socket.destroy();
      return;
    }
    const onError = () => socket.destroy();
    socket.on("error", onError);
    const timer = setTimeout(() => socket.destroy(), 5000);
    void authorizeUpgrade(req, socket, head)
      .catch(() => reject(socket, "503 Service Unavailable"))
      .finally(() => { clearTimeout(timer); socket.off("error", onError); });
  };
  server.on("upgrade", onUpgrade);
  const heartbeat = setInterval(() => {
    for (const [ws, session] of sessions) {
      if (!session.alive) { ws.terminate(); continue; }
      session.alive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  return () => {
    shuttingDown = true;
    clearInterval(heartbeat);
    server.off("upgrade", onUpgrade);
    for (const session of sessions.values()) session.close(1001, "Server shutting down");
    wss.close();
  };
}
