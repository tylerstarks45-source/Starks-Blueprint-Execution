/** ASH Live realtime sessions: auth, turns, speech chunks, barge-in, mission progress, memory isolation. */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";
import request from "supertest";
import { chromium } from "playwright";
import fs from "node:fs";

const { turn, speak, hear } = vi.hoisted(() => ({ turn: vi.fn(), speak: vi.fn(), hear: vi.fn() }));
vi.mock("../lib/ash-agent", async (orig) => ({ ...(await orig<typeof import("../lib/ash-agent")>()), runAshTurn: (o: unknown) => turn(o) }));
vi.mock("../lib/openrouter-media", async (orig) => ({
  ...(await orig<typeof import("../lib/openrouter-media")>()),
  synthesizeSpeech: (o: { text: string }) => speak(o),
  transcribeAudio: (o: unknown) => hear(o),
}));

import app, { isAllowedOrigin } from "../app";
import { attachAshLive } from "../lib/ash-live/server";
import { ClientMessage, MAX_LIVE_HISTORY, cueForReply, toSpokenText } from "../lib/ash-live/protocol";
import { getTool } from "../lib/ash-agent/tools";
import { toolActionKind } from "../lib/ash-control/policy";
import { db, usersTable, userMemoryTable, ashMissionsTable, businessesTable, deviceConversations, computeSessionsTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";

let server: http.Server;
let close: () => void;
let url: string;
let ownerId: number;
let otherId: number;
let missionId: number;
let liveBusinessId: number;
let secondLiveBusinessId: number;
let foreignBusinessId: number;
const tokenFor = (id: number) => jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!);
const reply = (content: string, steps: unknown[] = []) => ({ content, clientCalls: [], steps, model: "test" });

type Msg = { type: string; [k: string]: unknown };
function client(token = tokenFor(ownerId)) {
  const ws = new WebSocket(url, ['ash-live.v1', `auth.${token}`]);
  const got: Msg[] = [];
  const waiters: Array<() => void> = [];
  ws.on("message", (raw) => { got.push(JSON.parse(raw.toString())); waiters.splice(0).forEach((w) => w()); });
  const closed = new Promise<{ code: number }>((resolve) => ws.on("close", (code) => resolve({ code })));
  const opened = new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
  const next = (pred: (m: Msg) => boolean, ms = 8000) => new Promise<Msg>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out; got ${got.map((m) => m.type).join(",")}`)), ms);
    const check = () => { const m = got.find(pred); if (m) { clearTimeout(timer); resolve(m); } else waiters.push(check); };
    check();
  });
  const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
  return { ws, got, next, send, closed, opened };
}
async function signedIn(id = ownerId) {
  const c = client(tokenFor(id));
  await c.opened;
  expect(c.ws.protocol).toBe('ash-live.v1');
  await c.next((m) => m.type === "session.ready");
  return c;
}

it("allows loopback browser realtime origins only outside production", () => {
  const original = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "development";
    expect(isAllowedOrigin("http://127.0.0.1:22333")).toBe(true);
    expect(isAllowedOrigin("http://localhost:22333")).toBe(true);
    process.env.NODE_ENV = "production";
    expect(isAllowedOrigin("http://127.0.0.1:22333")).toBe(false);
  } finally {
    if (original == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original;
  }
});

beforeAll(async () => {
  const stamp = Date.now();
  const [o, x] = await db.insert(usersTable).values([
    { email: `live_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `live_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = o!.id; otherId = x!.id;
  await db.insert(userMemoryTable).values([
    { userId: ownerId, memoryKey: "Pets are my favorite niche", memoryValue: "Owner loves pet products" },
    { userId: otherId, memoryKey: "favorite niche", memoryValue: "Other user secret: crypto courses" },
  ]);
  const [business, secondBusiness, foreignBusiness] = await db.insert(businessesTable).values([
    { ownerId, name: "Live Pet Store", businessType: "ecommerce" },
    { ownerId, name: "Live Second Store", businessType: "ecommerce" },
    { ownerId: otherId, name: "Foreign Live Store", businessType: "ecommerce" },
  ]).returning({ id: businessesTable.id });
  liveBusinessId = business!.id;
  secondLiveBusinessId = secondBusiness!.id;
  foreignBusinessId = foreignBusiness!.id;
  const [m] = await db.insert(ashMissionsTable).values({ userId: ownerId, businessId: liveBusinessId, goal: "Launch the pet store", status: "running", steps: [{ title: "Build the store", status: "pending" }] }).returning();
  missionId = m!.id;
  await db.insert(ashMissionsTable).values({ userId: otherId, goal: "Other user's mission", status: "running" });
  await db.insert(computeSessionsTable).values({
    sessionId: `live-compute-${stamp}`,
    userId: ownerId,
    businessId: liveBusinessId,
    missionId,
    taskKey: "live_compute_progress_test",
    profileKey: "standard_business_operations",
    state: "executing",
    maximumAuthorizedCostMicros: 1_000_000,
    idempotencyKey: `live-compute-${stamp}`,
  });
  server = http.createServer(app);
  close = attachAshLive(server, { isAllowedOrigin });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/ash-live`;
}, 120_000);
afterAll(async () => {
  close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
});

describe("ASH Live protocol helpers", () => {
  it("bounds restored history and only accepts conversation roles", () => {
    const entry = { role: "user", content: "Earlier message" };
    const history = Array.from({ length: MAX_LIVE_HISTORY }, () => entry);
    expect(ClientMessage.safeParse({ type: "session.start", history }).success).toBe(true);
    expect(ClientMessage.safeParse({ type: "session.start", history: [...history, entry] }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "session.start", history: [{ ...entry, role: "system" }] }).success).toBe(false);
    expect(ClientMessage.safeParse({ type: "session.start", history: [{ ...entry, content: "a".repeat(8001) }] }).success).toBe(false);
  });

  it("pronounces ASH as a name and picks cues from fixed rules", () => {
    expect(toSpokenText("**ASH** here, from STARKS.")).toBe("Ash here, from Starks.");
    expect(toSpokenText("Hello ".repeat(800))).toHaveLength(2000);
    expect(cueForReply("Done.", [{ ok: true, approvalId: 3 }])).toEqual({ emotion: "focused", gesture: "explain" });
    expect(cueForReply("Congratulations on the first sale!", [])).toEqual({ emotion: "happy", gesture: "celebrate" });
    expect(cueForReply("Which store should I start with?", [])).toEqual({ emotion: "curious", gesture: "none" });
  });
});

describe("ASH Live sessions", () => {
  it("requires a valid token before anything else", async () => {
    const missing = new WebSocket(url);
    await expect(new Promise((resolve, reject) => { missing.on("open", resolve); missing.on("error", reject); })).rejects.toThrow(/401/);
    await expect(client("not-a-token").opened).rejects.toThrow(/401/);
    const foreign = new WebSocket(url, { headers: { Origin: "https://evil.example" } });
    await expect(new Promise((resolve, reject) => { foreign.on("open", resolve); foreign.on("error", reject); })).rejects.toThrow(/403/);
  });

  it("runs a turn with the owner's memory and missions only, then synthesizes the entire reply once", async () => {
    turn.mockResolvedValueOnce(reply("Hey! Your pet store is being built. I'll tell you when it's live."));
    speak.mockImplementation(async (o: { text: string }) => Buffer.from(`mp3:${o.text}`));
    const c = await signedIn();
    const ready = c.got.find((m) => m.type === "session.ready");
    expect((ready?.vocabulary as { visemes?: string[] }).visemes).toContain("aa");
    expect((ready?.vocabulary as { visualForms?: string[] }).visualForms).toContain("natural_black_particles");
    expect((ready?.vocabulary as { morphCommands?: string[] }).morphCommands).toContain("show_thinking_brain");
    const snapshot = await c.next((m) => m.type === "tasks.snapshot");
    expect((snapshot.tasks as Array<{ goal: string }>).map((t) => t.goal)).toEqual(["Launch the pet store"]);
    expect(snapshot.computeJobs).toEqual([expect.objectContaining({
      computeSessionId: expect.stringContaining("live-compute-"),
      missionId,
      businessId: liveBusinessId,
      state: "executing",
      progressBasis: "durable_runtime_progress_provider_state_and_action_counts",
    })]);

    c.send({ type: "user.text", text: "how is my pet niche going?", turnId: "t1" });
    await c.next((m) => m.type === "ash.turn.end" && m.turnId === "t1");
    const prompt = (turn.mock.calls[0]![0] as { systemPrompt: string }).systemPrompt;
    expect(prompt).toContain("Owner loves pet products");
    expect(prompt).toContain("Launch the pet store");
    expect(prompt).not.toContain("crypto courses");
    expect(prompt).not.toContain("Other user's mission");
    expect(prompt).toContain("You are speaking out loud");

    const types = c.got.filter((m) => m.turnId === "t1" || m.type === "avatar.state").map((m) => m.type === "avatar.state" ? `state:${m.state}` : m.type);
    expect(types).toEqual(["state:idle", "state:thinking", "avatar.cue", "transcript.user", "ash.text", "avatar.cue", "state:speaking", "ash.speech", "ash.turn.end", "state:idle"]);
    const cues = c.got.filter((m) => m.type === "avatar.cue");
    expect(cues.length).toBeGreaterThan(0);
    expect(cues.every((m) => typeof (m as { facialExpression?: unknown }).facialExpression === "string")).toBe(true);
    const speech = c.got.filter((m) => m.type === "ash.speech");
    expect(speech.map((m) => [m.seq, m.text, m.last])).toEqual([[0, "Hey! Your pet store is being built. I'll tell you when it's live.", true]]);
    expect(speech[0]!.audioTiming).toMatchObject({ encoding: "mp3", audioBytes: Buffer.from(`mp3:${speech[0]!.text}`).length, durationMs: null, wordTimings: null, visemeTrack: null, alignmentSource: "client_derived" });
    expect(Buffer.from(String(speech[0]!.audioBase64), "base64").toString()).toBe(`mp3:${speech[0]!.text}`);
    expect(speak).toHaveBeenCalledTimes(1);
    c.ws.close();
  });

  it("binds live sessions to verified business context and refuses foreign or conflicting context", async () => {
    turn.mockResolvedValueOnce(reply("Working in the pet store context."));
    const c = await signedIn();
    try {
      c.send({ type: "session.start", businessId: foreignBusinessId, speak: false });
      expect((await c.next((m) => m.type === "error" && m.code === "business_not_found")).code).toBe("business_not_found");

      c.send({ type: "session.start", businessId: liveBusinessId, speak: false });
      const updated = await c.next((m) => m.type === "session.updated");
      expect((updated.settings as { businessId?: number }).businessId).toBe(liveBusinessId);

      c.send({ type: "user.text", text: "which business are we using?", turnId: "biz" });
      await c.next((m) => m.type === "ash.turn.end" && m.turnId === "biz");
      expect(turn).toHaveBeenLastCalledWith(expect.objectContaining({ businessId: liveBusinessId }));
      const prompt = (turn.mock.calls.at(-1)![0] as { systemPrompt: string }).systemPrompt;
      expect(prompt).toContain(`Current authorized business context: #${liveBusinessId} Live Pet Store`);

      c.send({ type: "session.start", businessId: secondLiveBusinessId, speak: false });
      expect((await c.next((m) => m.type === "error" && m.code === "business_context_mismatch")).code).toBe("business_context_mismatch");
    } finally {
      c.ws.close();
    }
  });

  it("restores history once, follows the current page, and clears history without affecting another session", async () => {
    const c = await signedIn();
    const other = await signedIn(otherId);
    const history = [{ role: "user", content: "My project is called Orchid" }];
    try {
      c.send({ type: "session.start", surface: "web", page: "/dashboard", speak: false, history });
      c.send({ type: "session.start", page: "/builder", history: [{ role: "assistant", content: "Replacement" }] });
      turn.mockResolvedValueOnce(reply("Of course."));
      c.send({ type: "user.text", text: "What is it called?", turnId: "history" });
      await c.next((m) => m.type === "ash.turn.end" && m.turnId === "history");
      expect(turn).toHaveBeenLastCalledWith(expect.objectContaining({
        userId: ownerId, history, systemPrompt: expect.stringContaining("/builder"),
      }));

      turn.mockResolvedValueOnce(reply("Tell me more."));
      other.send({ type: "user.text", text: "What is it called?", turnId: "other" });
      await other.next((m) => m.type === "ash.turn.end" && m.turnId === "other");
      expect(turn).toHaveBeenLastCalledWith(expect.objectContaining({ userId: otherId, history: [] }));

      c.send({ type: "session.clear" });
      await c.next((m) => m.type === "session.cleared");
      turn.mockResolvedValueOnce(reply("Tell me more."));
      c.send({ type: "user.text", text: "What is it called?", turnId: "cleared" });
      await c.next((m) => m.type === "ash.turn.end" && m.turnId === "cleared");
      expect(turn).toHaveBeenLastCalledWith(expect.objectContaining({ userId: ownerId, history: [] }));
    } finally {
      c.ws.close();
      other.ws.close();
    }
  });

  it("stops speaking the moment the user starts talking", async () => {
    turn.mockResolvedValueOnce(reply("First sentence. Second sentence that is long enough to stay separate."));
    let release!: () => void;
    speak.mockImplementationOnce(() => new Promise<Buffer>((resolve) => { release = () => resolve(Buffer.from("b")); }));
    const c = await signedIn();
    c.send({ type: "user.text", text: "tell me something", turnId: "t2" });
    await c.next((m) => m.type === "ash.text" && m.turnId === "t2");
    c.send({ type: "user.speech_start" });
    const end = await c.next((m) => m.type === "ash.turn.end" && m.turnId === "t2");
    expect(end.interrupted).toBe(true);
    release();
    await new Promise((r) => setTimeout(r, 200));
    expect(c.got.filter((m) => m.type === "ash.speech" && m.turnId === "t2")).toHaveLength(0);
    expect(c.got.filter((m) => m.type === "ash.turn.end" && m.turnId === "t2")).toHaveLength(1);
    expect(c.got.at(-1)).toMatchObject({ type: "avatar.state", state: "listening" });
    c.ws.close();
  });

  it("transcribes voice turns and pushes mission progress while connected", async () => {
    hear.mockResolvedValueOnce("what are you working on");
    turn.mockResolvedValueOnce(reply("Building your store."));
    const c = await signedIn();
    c.send({ type: "session.start", speak: false });
    await c.next((m) => m.type === "session.updated");
    c.send({ type: "user.audio", audioBase64: Buffer.from("webm").toString("base64"), mimeType: "audio/webm", turnId: "t3" });
    expect((await c.next((m) => m.type === "transcript.user")).text).toBe("what are you working on");
    await c.next((m) => m.type === "ash.turn.end" && m.turnId === "t3");
    expect(c.got.some((m) => m.type === "ash.speech")).toBe(false);

    await db.update(ashMissionsTable).set({ status: "waiting_owner", waitingFor: "Connect Shopify", steps: [{ title: "Build the store", status: "done" }] }).where(eq(ashMissionsTable.id, missionId));
    const progress = await c.next((m) => m.type === "task.progress", 9000);
    expect(progress).toMatchObject({ missionId, status: "waiting_owner", stepsDone: 1, stepsTotal: 1, waitingFor: "Connect Shopify" });
    c.ws.close();
  }, 20_000);

  it("binds ASH Live to a durable device session, records ordered events and restores shared continuity after reconnect", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Live browser device",
      surface: "web",
      scopes: ["conversation.read", "conversation.write", "ash.live", "voice.output"],
      idempotencyKey: `live-device-${Date.now()}`,
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Durable live conversation",
      idempotencyKey: `live-conversation-${Date.now()}`,
    });
    expect(conversation.status).toBe(201);
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      page: "/dashboard",
      speak: false,
      idempotencyKey: `live-connect-${Date.now()}`,
    });
    expect(session.status).toBe(201);

    const first = await signedIn();
    first.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
    const updated = await first.next((m) => m.type === "session.updated");
    expect(updated.deviceSessionId).toBe(session.body.session.sessionId);
    const initialHistory = await first.next((m) => m.type === "session.history");
    expect(initialHistory).toMatchObject({ deviceSessionId: session.body.session.sessionId, source: "server", messages: [] });
    turn.mockResolvedValueOnce(reply("The durable answer is blue."));
    first.send({ type: "user.text", text: "remember the durable answer", turnId: "durable-live-1" });
    await first.next((m) => m.type === "ash.turn.end" && m.turnId === "durable-live-1");
    first.ws.close();
    await first.closed;

    const events = await request(app).get(`/api/devices/conversations/${conversation.body.conversation.conversationId}/events?afterSeq=0&deviceId=${device.body.device.deviceId}`).set(auth);
    expect(events.status).toBe(200);
    const types = events.body.events.map((event: any) => event.eventType);
    expect(types).toContain("session.start");
    expect(types).toContain("user.text");
    expect(types).toContain("assistant.text");
    const sequences = events.body.events.map((event: any) => event.sequence);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(new Set(sequences).size).toBe(sequences.length);

    const reconnect = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      sessionId: session.body.session.sessionId,
      page: "/dashboard",
      speak: false,
      idempotencyKey: `live-reconnect-${Date.now()}`,
    });
    expect(reconnect.status).toBe(201);
    expect(reconnect.body.reconnected).toBe(true);

    const second = await signedIn();
    try {
      second.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
      await second.next((m) => m.type === "session.updated");
      const restored = await second.next((m) => m.type === "session.history");
      expect(restored.messages).toEqual(expect.arrayContaining([
        { role: "user", content: "remember the durable answer" },
        { role: "assistant", content: "The durable answer is blue." },
      ]));
      second.send({ type: "session.start", speak: true });
      const speechEnabled = await second.next((m) => m.type === "session.updated" && (m.settings as { speak?: boolean } | undefined)?.speak === true);
      expect((speechEnabled.settings as { speak?: boolean }).speak).toBe(true);
      second.send({ type: "session.start", page: "/factory" });
      const factoryUpdate = await second.next((m) => m.type === "session.updated" && (m.settings as { page?: string } | undefined)?.page === "/factory");
      expect((factoryUpdate.settings as { speak?: boolean }).speak).toBe(true);
      second.send({ type: "session.start", speak: false });
      const speechDisabled = await second.next((m) => m.type === "session.updated" && (m.settings as { page?: string; speak?: boolean } | undefined)?.page === "/factory" && (m.settings as { speak?: boolean } | undefined)?.speak === false);
      expect((speechDisabled.settings as { page?: string }).page).toBe("/factory");
      turn.mockResolvedValueOnce(reply("It was blue."));
      second.send({ type: "user.text", text: "what was the answer?", turnId: "durable-live-2" });
      await second.next((m) => m.type === "ash.turn.end" && m.turnId === "durable-live-2");
      const lastCall = turn.mock.calls.at(-1)![0] as { history: Array<{ role: string; content: string }> };
      expect(lastCall.history).toEqual(expect.arrayContaining([
        { role: "user", content: "remember the durable answer" },
        { role: "assistant", content: "The durable answer is blue." },
      ]));
    } finally {
      second.ws.close();
    }
    const finalEvents = await request(app).get(`/api/devices/conversations/${conversation.body.conversation.conversationId}/events?afterSeq=0&deviceId=${device.body.device.deviceId}`).set(auth);
    expect(finalEvents.status).toBe(200);
    expect(finalEvents.body.events.map((event: any) => event.eventType)).toContain("page.change");
    expect(finalEvents.body.events.find((event: any) => event.eventType === "page.change")?.payload).toMatchObject({ page: "/factory", source: "ash_live" });
  });

  it("rejects linking a live socket to a durable device conversation bound to another business", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const stamp = Date.now();
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Business mismatch live device",
      surface: "web",
      idempotencyKey: `business-live-device-${stamp}`,
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Business mismatch live conversation",
      idempotencyKey: `business-live-conversation-${stamp}`,
    });
    expect(conversation.status).toBe(201);
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `business-live-connect-${stamp}`,
    });
    expect(session.status).toBe(201);

    const first = await signedIn();
    first.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, businessId: liveBusinessId, speak: false });
    const firstUpdate = await first.next((m) => m.type === "session.updated");
    expect((firstUpdate.settings as { businessId?: number }).businessId).toBe(liveBusinessId);
    first.ws.close();
    await first.closed;

    const second = await signedIn();
    try {
      second.send({ type: "session.start", businessId: secondLiveBusinessId, speak: false });
      await second.next((m) => m.type === "session.updated");
      second.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
      expect((await second.next((m) => m.type === "error" && m.code === "business_context_mismatch")).code).toBe("business_context_mismatch");
    } finally {
      second.ws.close();
    }
  });

  it("synchronizes durable business bindings across open and later live devices", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const stamp = Date.now();
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Business sync live device",
      surface: "web",
      idempotencyKey: `business-sync-device-${stamp}`,
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Business sync live conversation",
      idempotencyKey: `business-sync-conversation-${stamp}`,
    });
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `business-sync-connect-${stamp}`,
    });
    expect(session.status).toBe(201);

    const openSocket = await signedIn();
    const bindingSocket = await signedIn();
    try {
      openSocket.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
      await openSocket.next((m) => m.type === "session.updated");
      bindingSocket.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, businessId: liveBusinessId, speak: false });
      await bindingSocket.next((m) => m.type === "session.updated");

      turn.mockResolvedValueOnce(reply("Now synchronized to the first business."));
      openSocket.send({ type: "user.text", text: "continue here", turnId: `sync-${stamp}` });
      await openSocket.next((m) => m.type === "ash.turn.end" && m.turnId === `sync-${stamp}`);
      expect(turn).toHaveBeenLastCalledWith(expect.objectContaining({ businessId: liveBusinessId }));
    } finally {
      openSocket.ws.close();
      bindingSocket.ws.close();
    }

    const laterConversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Later selection conversation",
      idempotencyKey: `later-selection-conversation-${stamp}`,
    });
    const laterSession = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: laterConversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `later-selection-connect-${stamp}`,
    });
    const selector = await signedIn();
    selector.send({ type: "session.start", deviceSessionId: laterSession.body.session.sessionId, speak: false });
    await selector.next((m) => m.type === "session.updated");
    selector.send({ type: "session.start", businessId: secondLiveBusinessId, speak: false });
    const selected = await selector.next((m) => m.type === "session.updated" && (m.settings as { businessId?: number }).businessId === secondLiveBusinessId);
    expect((selected.settings as { businessId?: number }).businessId).toBe(secondLiveBusinessId);
    selector.ws.close();
    await selector.closed;

    const restore = await signedIn();
    try {
      restore.send({ type: "session.start", deviceSessionId: laterSession.body.session.sessionId, speak: false });
      const restored = await restore.next((m) => m.type === "session.updated");
      expect((restored.settings as { businessId?: number }).businessId).toBe(secondLiveBusinessId);
    } finally {
      restore.ws.close();
    }
  });

  it("does not let a revoked device bind its cached shared conversation", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const stamp = Date.now();
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Revoked binding device",
      surface: "web",
      idempotencyKey: `revoked-binding-device-${stamp}`,
    });
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Revoked binding conversation",
      idempotencyKey: `revoked-binding-conversation-${stamp}`,
    });
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `revoked-binding-connect-${stamp}`,
    });
    expect(session.status).toBe(201);
    const c = await signedIn();
    try {
      c.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
      await c.next((m) => m.type === "session.updated");
      const revoked = await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(auth).send({
        reason: "binding revocation test",
        idempotencyKey: `revoked-binding-action-${stamp}`,
      });
      expect(revoked.status).toBe(200);

      c.send({ type: "session.start", businessId: liveBusinessId, speak: false });
      expect((await c.next((m) => m.type === "error" && m.code === "device_session_invalid")).code).toBe("device_session_invalid");
      const [stored] = await db.select().from(deviceConversations).where(eq(deviceConversations.conversationId, conversation.body.conversation.conversationId));
      expect((stored!.metadata as Record<string, unknown> | null)?.businessContext).toBeUndefined();
    } finally {
      c.ws.close();
    }
  });

  it("rejects ASH Live turns after the bound device is revoked", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const stamp = Date.now();
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Revocable live device",
      surface: "web",
      idempotencyKey: `revoke-device-${stamp}`,
    });
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Revocable live conversation",
      idempotencyKey: `revoke-conversation-${stamp}`,
    });
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `revoke-connect-${stamp}`,
    });
    const c = await signedIn();
    c.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
    await c.next((m) => m.type === "session.updated");

    const revoked = await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(auth).send({
      reason: "test revocation",
      idempotencyKey: `revoke-device-action-${stamp}`,
    });
    expect(revoked.status).toBe(200);
    c.send({ type: "user.text", text: "are you still there?", turnId: `revoked-${stamp}` });
    expect((await c.next((m) => m.type === "error" && m.code === "device_session_invalid")).turnId).toBe(`revoked-${stamp}`);
    await expect(c.closed).resolves.toMatchObject({ code: 4403 });
  });

  it("withholds pending replies and socket history when device trust or business scope changes mid-turn", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const stamp = Date.now();
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Midturn trust device",
      surface: "web",
      idempotencyKey: `midturn-trust-device-${stamp}`,
    });
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Midturn trust conversation",
      idempotencyKey: `midturn-trust-conversation-${stamp}`,
    });
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `midturn-trust-connect-${stamp}`,
    });
    expect(session.status).toBe(201);

    const revokedSocket = await signedIn();
    revokedSocket.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
    await revokedSocket.next((m) => m.type === "session.updated");
    let releaseRevoked!: () => void;
    const beforeRevokedCall = turn.mock.calls.length;
    turn.mockImplementationOnce(() => new Promise((resolve) => { releaseRevoked = () => resolve(reply("This reply must not reach a revoked device.")); }));
    revokedSocket.send({ type: "user.text", text: "revoke during this turn", turnId: `midturn-revoked-${stamp}` });
    for (let i = 0; i < 100 && turn.mock.calls.length === beforeRevokedCall; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(turn.mock.calls.length).toBeGreaterThan(beforeRevokedCall);
    const revoked = await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(auth).send({
      reason: "mid-turn revocation test",
      idempotencyKey: `midturn-revoke-action-${stamp}`,
    });
    expect(revoked.status).toBe(200);
    releaseRevoked();
    expect((await revokedSocket.next((m) => m.type === "error" && m.code === "device_session_invalid")).turnId).toBe(`midturn-revoked-${stamp}`);
    await expect(revokedSocket.closed).resolves.toMatchObject({ code: 4403 });
    expect(revokedSocket.got.some((m) => m.type === "ash.text" && m.turnId === `midturn-revoked-${stamp}`)).toBe(false);

    const scopedDevice = await request(app).post("/api/devices/register").set(auth).send({
      name: "Midturn scope device",
      surface: "web",
      idempotencyKey: `midturn-scope-device-${stamp}`,
    });
    const scopedConversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Midturn scope conversation",
      idempotencyKey: `midturn-scope-conversation-${stamp}`,
    });
    const scopedSession = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: scopedDevice.body.device.deviceId,
      conversationId: scopedConversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `midturn-scope-connect-${stamp}`,
    });
    expect(scopedSession.status).toBe(201);

    const unscopedSocket = await signedIn();
    const binder = await signedIn();
    try {
      unscopedSocket.send({ type: "session.start", deviceSessionId: scopedSession.body.session.sessionId, speak: false });
      await unscopedSocket.next((m) => m.type === "session.updated");
      let releaseScoped!: () => void;
      const beforeScopedCall = turn.mock.calls.length;
      turn.mockImplementationOnce(() => new Promise((resolve) => { releaseScoped = () => resolve(reply("Unscoped live reply that must not become business context.")); }));
      unscopedSocket.send({ type: "user.text", text: "bind during this turn", turnId: `midturn-scope-${stamp}` });
      for (let i = 0; i < 100 && turn.mock.calls.length === beforeScopedCall; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(turn.mock.calls.length).toBeGreaterThan(beforeScopedCall);

      binder.send({ type: "session.start", deviceSessionId: scopedSession.body.session.sessionId, businessId: liveBusinessId, speak: false });
      await binder.next((m) => m.type === "session.updated");
      releaseScoped();
      expect((await unscopedSocket.next((m) => m.type === "error" && m.code === "business_context_changed" && m.turnId === `midturn-scope-${stamp}`)).code).toBe("business_context_changed");
      expect(unscopedSocket.got.some((m) => m.type === "ash.text" && m.turnId === `midturn-scope-${stamp}`)).toBe(false);

      turn.mockResolvedValueOnce(reply("Scoped follow-up."));
      unscopedSocket.send({ type: "user.text", text: "continue in scope", turnId: `midturn-followup-${stamp}` });
      await unscopedSocket.next((m) => m.type === "ash.turn.end" && m.turnId === `midturn-followup-${stamp}`);
      const followupCall = turn.mock.calls.at(-1)![0] as { businessId?: number; history: Array<{ role: string; content: string }> };
      expect(followupCall.businessId).toBe(liveBusinessId);
      expect(followupCall.history).not.toEqual(expect.arrayContaining([
        { role: "assistant", content: "Unscoped live reply that must not become business context." },
      ]));
    } finally {
      unscopedSocket.ws.close();
      binder.ws.close();
    }
  }, 20_000);

  const browserExecutablePath = process.env["PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"] || "C:/devin/chrome/chrome-win64/chrome.exe";
  (fs.existsSync(browserExecutablePath) ? it : it.skip)("passes the durable device flow through a real browser WebSocket client", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Browser client",
      surface: "web",
      idempotencyKey: `browser-live-device-${Date.now()}-${Math.random()}`,
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Browser client conversation",
      idempotencyKey: `browser-live-conversation-${Date.now()}-${Math.random()}`,
    });
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `browser-live-connect-${Date.now()}-${Math.random()}`,
    });
    expect(session.status).toBe(201);

    const staticServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>ASH browser protocol test</body></html>");
    });
    await new Promise<void>((resolve, reject) => {
      staticServer.once("error", reject);
      staticServer.listen(0, "127.0.0.1", () => resolve());
    });
    const staticAddress = staticServer.address() as AddressInfo;
    let browser: import("playwright").Browser | undefined;
    try {
      browser = await chromium.launch({ executablePath: browserExecutablePath, headless: true });
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${staticAddress.port}/`);
      turn.mockResolvedValueOnce(reply("The browser flow works."));
      const result = await page.evaluate(({ wsUrl, token, deviceSessionId }) => new Promise<{ protocol: string; types: string[]; error?: string }>((resolve) => {
        const types: string[] = [];
        const timer = setTimeout(() => resolve({ protocol: "", types, error: "browser websocket timed out" }), 10_000);
        const ws = new (globalThis as any).WebSocket(wsUrl, ["ash-live.v1", `auth.${token}`]);
        ws.onerror = () => resolve({ protocol: ws.protocol, types, error: "browser websocket errored" });
        ws.onclose = () => resolve({ protocol: ws.protocol, types, error: types.includes("ash.turn.end") ? undefined : "browser websocket closed early" });
        ws.onmessage = (event: any) => {
          const message = JSON.parse(String(event.data));
          types.push(message.type);
          if (message.type === "session.ready") ws.send(JSON.stringify({ type: "session.start", deviceSessionId, speak: false }));
          if (message.type === "session.updated") ws.send(JSON.stringify({ type: "user.text", text: "prove the browser flow", turnId: "browser-turn" }));
          if (message.type === "ash.turn.end" && message.turnId === "browser-turn") {
            clearTimeout(timer);
            ws.close();
          }
        };
      }), { wsUrl: url, token: tokenFor(ownerId), deviceSessionId: session.body.session.sessionId });
      expect(result.error).toBeUndefined();
      expect(result.protocol).toBe("ash-live.v1");
      expect(result.types).toEqual(expect.arrayContaining(["session.ready", "session.updated", "transcript.user", "ash.text", "ash.turn.end"]));
    } finally {
      if (browser) await browser.close();
      await new Promise<void>((resolve) => staticServer.close(() => resolve()));
    }

    const events = await request(app).get(`/api/devices/conversations/${conversation.body.conversation.conversationId}/events?deviceId=${device.body.device.deviceId}`).set(auth);
    expect(events.status).toBe(200);
    expect(events.body.events.map((event: any) => event.eventType)).toEqual(expect.arrayContaining(["session.start", "user.text", "assistant.text"]));
  }, 30_000);

  it("does not let a linked device escalate its surface or voice-output permission across session.start messages", async () => {
    const auth = { Authorization: `Bearer ${tokenFor(ownerId)}` };
    const device = await request(app).post("/api/devices/register").set(auth).send({
      name: "Scope-limited live device",
      surface: "web",
      scopes: ["conversation.read", "conversation.write", "ash.live"],
      idempotencyKey: `limited-live-device-${Date.now()}-${Math.random()}`,
    });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(auth).send({
      title: "Scope-limited live conversation",
      idempotencyKey: `limited-live-conversation-${Date.now()}-${Math.random()}`,
    });
    const session = await request(app).post("/api/devices/sessions").set(auth).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      speak: false,
      idempotencyKey: `limited-live-connect-${Date.now()}-${Math.random()}`,
    });
    expect(session.status).toBe(201);
    const c = await signedIn();
    try {
      c.send({ type: "session.start", deviceSessionId: session.body.session.sessionId, speak: false });
      const updated = await c.next((m) => m.type === "session.updated");
      expect(updated.settings).toMatchObject({ surface: "web", speak: false });
      c.send({ type: "session.start", surface: "desktop" });
      const surfaceDenied = await c.next((m) => m.type === "error" && m.code === "device_surface_mismatch");
      expect(surfaceDenied.message).toContain("surface");
      c.send({ type: "session.start", speak: true });
      const denied = await c.next((m) => m.type === "error" && m.code === "device_scope_missing");
      expect(denied.message).toContain("voice output");
      expect(c.got.filter((m) => m.type === "session.updated")).toHaveLength(1);
      c.send({ type: "user.audio", audioBase64: Buffer.from("tiny").toString("base64"), mimeType: "audio/webm", turnId: "voice-input-denied" });
      const voiceDenied = await c.next((m) => m.type === "error" && m.turnId === "voice-input-denied");
      expect(voiceDenied.code).toBe("device_scope_missing");
      expect(voiceDenied.message).toContain("voice input");
    } finally {
      c.ws.close();
    }
  });

  it("stops accepting turns after the authorization token is revoked", async () => {
    const c = await signedIn();
    try {
      await db.update(usersTable).set({ tokenVersion: 2 }).where(eq(usersTable.id, ownerId));
      const calls = turn.mock.calls.length;
      c.send({ type: "user.text", text: "What are you doing?", turnId: "revoked" });
      expect((await c.closed).code).toBe(4401);
      expect(turn.mock.calls).toHaveLength(calls);
    } finally {
      await db.update(usersTable).set({ tokenVersion: 1 }).where(eq(usersTable.id, ownerId));
      c.ws.close();
    }
  });
});

describe("ASH memory tools", () => {
  it("remembers, recalls and forgets only the caller's own memories", async () => {
    const run = (name: string, userId: number, args: Record<string, unknown>) => getTool(name)!.run!(userId, args);
    expect(await run("remember", ownerId, { topic: "Answer style", fact: "Prefers short spoken answers" })).toMatchObject({ remembered: true });
    const found = (await run("recall_memory", ownerId, { query: "answer style short" })) as Array<{ id: number; topic: string; fact: string }>;
    const saved = found.find((m) => m.fact === "Prefers short spoken answers")!;
    expect(saved.topic).toBe("answer style");
    const theirs = (await run("recall_memory", otherId, { query: "answer style short pet" })) as Array<{ fact: string }>;
    expect(theirs.map((m) => m.fact)).not.toContain("Prefers short spoken answers");
    expect(theirs.map((m) => m.fact)).not.toContain("Owner loves pet products");
    const manual = found.find((m) => m.fact === "Owner loves pet products")!;
    expect(await run("remember", otherId, { memoryId: manual.id, fact: "Not mine" })).toEqual({ error: "Memory not found" });
    expect(await run("remember", ownerId, { memoryId: manual.id, fact: "Owner now prefers garden products" })).toMatchObject({ corrected: true });
    const [record] = await db.select().from(userMemoryTable).where(eq(userMemoryTable.id, manual.id));
    expect(record?.memoryValue).toBe("Owner now prefers garden products");
    expect(record?.memoryKey).not.toContain("Pets");
    expect(await run("remember", ownerId, { memoryId: saved.id, topic: "Answer style", fact: "Prefers detailed answers" })).toMatchObject({ corrected: true });
    await run("remember", ownerId, { topic: "answer style", fact: "Prefers detailed answers with examples" });
    const after = (await run("recall_memory", ownerId, { query: "answer style detailed" })) as typeof found;
    expect(after.filter((m) => m.topic === "answer style")).toEqual([
      { id: saved.id, topic: "answer style", fact: "Prefers detailed answers with examples" },
    ]);
    expect(await run("forget_memory", otherId, { memoryId: saved.id })).toEqual({ error: "Memory not found" });
    expect(await run("forget_memory", ownerId, { memoryId: saved.id })).toEqual({ forgotten: true });
    expect(toolActionKind("forget_memory")).toBe("delete");
    expect(toolActionKind("remember")).toBe("build");
    expect(toolActionKind("research")).toBe("read");
  });

  it("allows only one concurrent correction to claim the same normalized topic", async () => {
    const remember = getTool("remember")!.run!;
    const originals = await db.insert(userMemoryTable).values([
      { userId: ownerId, memoryKey: "auto:user_stated:voice", memoryValue: "Voice", category: "user_stated" },
      { userId: ownerId, memoryKey: "auto:user_stated:tone", memoryValue: "Tone", category: "user_stated" },
    ]).returning({ id: userMemoryTable.id });
    const results = await Promise.all(originals.map(({ id }, i) => remember(ownerId, {
      memoryId: id, topic: i ? "delivery style" : "Delivery Style", fact: `Correction ${i}`,
    })));
    expect(results.filter((result) => "corrected" in (result as object))).toHaveLength(1);
    expect(results).toContainEqual({ error: expect.stringContaining("already belongs") });
    const rows = await db.select().from(userMemoryTable).where(and(
      eq(userMemoryTable.userId, ownerId), eq(userMemoryTable.memoryKey, "auto:user_stated:delivery_style"),
    ));
    expect(rows).toHaveLength(1);
  });
});
