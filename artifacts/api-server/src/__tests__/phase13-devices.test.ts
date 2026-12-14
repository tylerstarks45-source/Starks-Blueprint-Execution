import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import {
  db,
  deviceConversations,
  deviceEvents,
  deviceIdentities,
  deviceSessions,
  usersTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

let ownerId: number;
let otherId: number;
const secret = () => process.env.SESSION_SECRET!;
const token = async (userId: number) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
};
const as = async (userId: number) => ({ Authorization: await token(userId) });

async function registerDevice(userId: number, input: Record<string, unknown>) {
  return request(app).post("/api/devices/register").set(await as(userId)).send(input);
}
async function createConversation(userId: number, key = "conversation-main") {
  return request(app).post("/api/devices/conversations").set(await as(userId)).send({
    title: "Cross-device ASH conversation",
    idempotencyKey: key,
  });
}
async function connect(userId: number, input: Record<string, unknown>) {
  return request(app).post("/api/devices/sessions").set(await as(userId)).send(input);
}
async function appendEvent(userId: number, sessionId: string, input: Record<string, unknown>) {
  return request(app).post(`/api/devices/sessions/${sessionId}/events`).set(await as(userId)).send(input);
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p13_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p13_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  await db.delete(deviceEvents).where(inArray(deviceEvents.userId, userIds));
  await db.delete(deviceSessions).where(inArray(deviceSessions.userId, userIds));
  await db.delete(deviceConversations).where(inArray(deviceConversations.userId, userIds));
  await db.delete(deviceIdentities).where(inArray(deviceIdentities.userId, userIds));
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
      break;
    } catch (error) {
      if (attempt === 4 || !String(error).includes("deadlock detected")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
});

describe("Phase 13 device lifecycle", () => {
  it("shares one server-owned conversation across devices with ordered sequence replay, reconnect, interruption and exact retries", async () => {
    const desktopDevice = await registerDevice(ownerId, {
      name: "Owner desktop",
      surface: "desktop",
      idempotencyKey: "desktop-main",
    });
    expect(desktopDevice.status).toBe(201);
    const duplicateDevice = await registerDevice(ownerId, {
      name: "Owner desktop",
      surface: "desktop",
      idempotencyKey: "desktop-main",
    });
    expect(duplicateDevice.status).toBe(200);
    expect(duplicateDevice.body.device.deviceId).toBe(desktopDevice.body.device.deviceId);
    expect((await registerDevice(ownerId, {
      name: "Changed desktop",
      surface: "desktop",
      idempotencyKey: "desktop-main",
    })).status).toBe(409);
    expect((await registerDevice(ownerId, {
      name: "Bad device",
      surface: "desktop",
      scopes: ["owner.override"],
      idempotencyKey: "bad-scope",
    })).status).toBe(400);

    const conversation = await createConversation(ownerId);
    expect(conversation.status).toBe(201);
    const conversationId = conversation.body.conversation.conversationId;
    expect((await createConversation(ownerId)).status).toBe(200);
    expect((await request(app).get(`/api/devices/conversations/${conversationId}`).set(await as(otherId))).status).toBe(404);

    const desktop = await connect(ownerId, {
      deviceId: desktopDevice.body.device.deviceId,
      conversationId,
      page: "/dashboard",
      speak: false,
      idempotencyKey: "connect-desktop",
    });
    expect(desktop.status).toBe(201);
    expect(desktop.body.events[0].eventType).toBe("session.start");
    expect(desktop.body.events[0].sequence).toBe(1);

    const text = await appendEvent(ownerId, desktop.body.session.sessionId, {
      eventType: "user.text",
      payload: { text: "Remember that the launch checklist is blue.", source: "desktop" },
      turnId: "turn-shared-1",
      idempotencyKey: "shared-user-text",
    });
    expect(text.status).toBe(201);
    expect(text.body.event.sequence).toBe(2);
    const duplicateText = await appendEvent(ownerId, desktop.body.session.sessionId, {
      eventType: "user.text",
      payload: { text: "Remember that the launch checklist is blue.", source: "desktop" },
      turnId: "turn-shared-1",
      idempotencyKey: "shared-user-text",
    });
    expect(duplicateText.status).toBe(200);
    expect(duplicateText.body.event.eventId).toBe(text.body.event.eventId);
    expect((await appendEvent(ownerId, desktop.body.session.sessionId, {
      eventType: "user.text",
      payload: { text: "A different message must not reuse the key." },
      turnId: "turn-shared-1",
      idempotencyKey: "shared-user-text",
    })).status).toBe(409);

    const concurrent = await Promise.all([
      appendEvent(ownerId, desktop.body.session.sessionId, {
        eventType: "page.change",
        payload: { page: "/builder" },
        idempotencyKey: "seq-race-a",
      }),
      appendEvent(ownerId, desktop.body.session.sessionId, {
        eventType: "page.change",
        payload: { page: "/missions" },
        idempotencyKey: "seq-race-b",
      }),
    ]);
    expect(concurrent.map((row) => row.status).sort()).toEqual([201, 201]);
    const racedSequences = concurrent.map((row) => row.body.event.sequence).sort((a, b) => a - b);
    expect(racedSequences).toEqual([3, 4]);

    const webDevice = await registerDevice(ownerId, {
      name: "Owner browser",
      surface: "web",
      idempotencyKey: "web-main",
    });
    expect(webDevice.status).toBe(201);
    const web = await connect(ownerId, {
      deviceId: webDevice.body.device.deviceId,
      conversationId,
      page: "/builder",
      speak: false,
      clientLastEventSeq: 0,
      idempotencyKey: "connect-web",
    });
    expect(web.status).toBe(201);
    expect(web.body.events.map((event: any) => event.sequence)).toEqual([1, 2, 3, 4, 5]);

    const shared = await request(app).get(`/api/devices/conversations/${conversationId}?deviceId=${webDevice.body.device.deviceId}`).set(await as(ownerId));
    expect(shared.status).toBe(200);
    expect(shared.body.messages).toEqual([expect.objectContaining({ role: "user", content: "Remember that the launch checklist is blue.", sequence: 2 })]);

    const prematureDisconnect = await request(app).post(`/api/devices/sessions/${web.body.session.sessionId}/disconnect`).set(await as(ownerId)).send({
      note: "stale browser tab close",
      expectedReconnectCount: 1,
      idempotencyKey: "disconnect-web-stale",
    });
    expect(prematureDisconnect.status).toBe(409);
    const disconnected = await request(app).post(`/api/devices/sessions/${web.body.session.sessionId}/disconnect`).set(await as(ownerId)).send({
      note: "browser tab closed",
      expectedReconnectCount: 0,
      idempotencyKey: "disconnect-web",
    });
    expect(disconnected.status).toBe(200);
    expect(disconnected.body.session.status).toBe("disconnected");
    const duplicateDisconnect = await request(app).post(`/api/devices/sessions/${web.body.session.sessionId}/disconnect`).set(await as(ownerId)).send({
      note: "browser tab closed",
      expectedReconnectCount: 0,
      idempotencyKey: "disconnect-web",
    });
    expect(duplicateDisconnect.status).toBe(200);
    expect(duplicateDisconnect.body.duplicate).toBe(true);

    const reconnected = await connect(ownerId, {
      deviceId: webDevice.body.device.deviceId,
      conversationId,
      sessionId: web.body.session.sessionId,
      page: "/builder",
      speak: false,
      clientLastEventSeq: 4,
      idempotencyKey: "reconnect-web",
    });
    expect(reconnected.status).toBe(201);
    expect(reconnected.body.reconnected).toBe(true);
    expect(reconnected.body.session.reconnectCount).toBe(1);
    expect(reconnected.body.session.page).toBe("/builder");
    expect(reconnected.body.session.speak).toBe(false);
    expect(reconnected.body.event.eventType).toBe("session.reconnect");
    const duplicateReconnect = await connect(ownerId, {
      deviceId: webDevice.body.device.deviceId,
      conversationId,
      sessionId: web.body.session.sessionId,
      page: "/builder",
      speak: false,
      clientLastEventSeq: 4,
      idempotencyKey: "reconnect-web",
    });
    expect(duplicateReconnect.status).toBe(200);
    expect(duplicateReconnect.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/devices/sessions/${web.body.session.sessionId}/disconnect`).set(await as(ownerId)).send({
      note: "stale browser tab close",
      expectedReconnectCount: 0,
      idempotencyKey: "disconnect-web-after-reconnect",
    })).status).toBe(409);

    const interrupt = await request(app).post(`/api/devices/sessions/${desktop.body.session.sessionId}/interrupt`).set(await as(ownerId)).send({
      turnId: "turn-shared-1",
      reason: "user started speaking",
      idempotencyKey: "interrupt-main",
    });
    expect(interrupt.status).toBe(200);
    expect(interrupt.body.event.eventType).toBe("user.interrupt");
    const duplicateInterrupt = await request(app).post(`/api/devices/sessions/${desktop.body.session.sessionId}/interrupt`).set(await as(ownerId)).send({
      turnId: "turn-shared-1",
      reason: "user started speaking",
      idempotencyKey: "interrupt-main",
    });
    expect(duplicateInterrupt.status).toBe(200);
    expect(duplicateInterrupt.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/devices/sessions/${desktop.body.session.sessionId}/interrupt`).set(await as(ownerId)).send({
      turnId: "turn-shared-2",
      reason: "user started speaking again",
      idempotencyKey: "interrupt-main",
    })).status).toBe(409);
    const secondInterrupt = await request(app).post(`/api/devices/sessions/${desktop.body.session.sessionId}/interrupt`).set(await as(ownerId)).send({
      turnId: "turn-shared-2",
      reason: "user started speaking again",
      idempotencyKey: "interrupt-second",
    });
    expect(secondInterrupt.status).toBe(200);
    expect(secondInterrupt.body.duplicate).not.toBe(true);

    const replay = await request(app).get(`/api/devices/conversations/${conversationId}/events?afterSeq=4&deviceId=${webDevice.body.device.deviceId}`).set(await as(ownerId));
    expect(replay.status).toBe(200);
    const sequences = replay.body.events.map((event: any) => event.sequence);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(new Set(sequences).size).toBe(sequences.length);
    expect(replay.body.events.map((event: any) => event.eventType)).toContain("session.reconnect");
    expect(replay.body.events.map((event: any) => event.eventType)).toContain("user.interrupt");
  });

  it("enforces device-bound scopes for reading, voice input, desktop/mobile control and surface-specific protocols", async () => {
    const limitedDevice = await registerDevice(ownerId, {
      name: "Limited mobile",
      surface: "mobile",
      scopes: ["conversation.write", "ash.live"],
      idempotencyKey: "limited-mobile",
    });
    expect(limitedDevice.status).toBe(201);
    const conversation = await createConversation(ownerId, "conversation-permissions");
    const conversationId = conversation.body.conversation.conversationId;
    expect((await connect(ownerId, {
      deviceId: limitedDevice.body.device.deviceId,
      conversationId,
      speak: false,
      idempotencyKey: "connect-limited-mobile",
    })).status).toBe(403);
    expect((await request(app).get(`/api/devices/conversations/${conversationId}/events?deviceId=${limitedDevice.body.device.deviceId}`).set(await as(ownerId))).status).toBe(403);

    const capableMobile = await registerDevice(ownerId, {
      name: "Capable mobile",
      surface: "mobile",
      scopes: ["conversation.read", "conversation.write", "ash.live", "mobile.control"],
      idempotencyKey: "capable-mobile",
    });
    const mobileSession = await connect(ownerId, {
      deviceId: capableMobile.body.device.deviceId,
      conversationId,
      speak: false,
      idempotencyKey: "connect-capable-mobile",
    });
    expect(mobileSession.status).toBe(201);
    expect((await appendEvent(ownerId, mobileSession.body.session.sessionId, {
      eventType: "user.audio",
      payload: { mimeType: "audio/webm" },
      idempotencyKey: "voice-denied",
    })).status).toBe(403);
    expect((await appendEvent(ownerId, mobileSession.body.session.sessionId, {
      eventType: "user.speech_start",
      payload: {},
      idempotencyKey: "speech-start-denied",
    })).status).toBe(403);
    expect((await appendEvent(ownerId, mobileSession.body.session.sessionId, {
      eventType: "desktop.control",
      payload: { action: "open-terminal" },
      idempotencyKey: "desktop-control-denied",
    })).status).toBe(403);
    expect((await appendEvent(ownerId, mobileSession.body.session.sessionId, {
      eventType: "mobile.control",
      payload: { action: "sync-notifications" },
      idempotencyKey: "mobile-control-allowed",
    })).status).toBe(201);
    expect((await appendEvent(ownerId, mobileSession.body.session.sessionId, {
      eventType: "user.text",
      payload: { text: "small", padding: "x".repeat(17_000) },
      idempotencyKey: "oversized-event-payload",
    })).status).toBe(400);
    expect((await connect(ownerId, {
      deviceId: capableMobile.body.device.deviceId,
      conversationId,
      surface: "desktop",
      speak: false,
      idempotencyKey: "wrong-surface",
    })).status).toBe(400);
  });

  it("revokes device access and rejects later connect, event and cross-tenant use", async () => {
    const device = await registerDevice(ownerId, {
      name: "Revocable desktop",
      surface: "desktop",
      idempotencyKey: "revocable-desktop",
    });
    const conversation = await createConversation(ownerId, "conversation-revocation");
    const conversationId = conversation.body.conversation.conversationId;
    const session = await connect(ownerId, {
      deviceId: device.body.device.deviceId,
      conversationId,
      speak: false,
      idempotencyKey: "connect-revocable",
    });
    expect(session.status).toBe(201);

    expect((await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(await as(otherId)).send({
      idempotencyKey: "other-revoke",
    })).status).toBe(404);
    const revoked = await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(await as(ownerId)).send({
      reason: "lost device",
      idempotencyKey: "revoke-main",
    });
    expect(revoked.status).toBe(200);
    expect(revoked.body.device.status).toBe("revoked");
    const revokeReplay = await request(app).get(`/api/devices/conversations/${conversationId}/events`).set(await as(ownerId));
    expect(revokeReplay.status).toBe(200);
    expect(revokeReplay.body.events.map((event: any) => event.eventType)).toContain("device.revoked");
    const duplicateRevoke = await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(await as(ownerId)).send({
      reason: "lost device",
      idempotencyKey: "revoke-main",
    });
    expect(duplicateRevoke.status).toBe(200);
    expect(duplicateRevoke.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/devices/${device.body.device.deviceId}/revoke`).set(await as(ownerId)).send({
      reason: "different reason",
      idempotencyKey: "revoke-main",
    })).status).toBe(409);

    expect((await appendEvent(ownerId, session.body.session.sessionId, {
      eventType: "user.text",
      payload: { text: "This must not be accepted." },
      idempotencyKey: "post-revoke-event",
    })).status).toBe(409);
    expect((await connect(ownerId, {
      deviceId: device.body.device.deviceId,
      conversationId,
      speak: false,
      idempotencyKey: "post-revoke-connect",
    })).status).toBe(409);
  });

  it("provides the constrained Unreal adapter handshake, validates cues and explicitly records unavailable native release/assets", async () => {
    const device = await registerDevice(ownerId, {
      name: "Unreal character",
      surface: "unreal",
      scopes: ["conversation.read", "conversation.write", "ash.live", "voice.output", "unreal.animation"],
      idempotencyKey: "unreal-main",
    });
    expect(device.status).toBe(201);
    const conversation = await createConversation(ownerId, "conversation-unreal");
    const adapter = await request(app).post("/api/devices/unreal/adapter").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      capabilities: { skeletalMesh: true, lipSync: true },
      idempotencyKey: "unreal-handshake",
    });
    expect(adapter.status).toBe(201);
    expect(adapter.body.adapter).toMatchObject({
      surface: "unreal",
      transport: "ash-live.v1",
      signedNativeReleaseAvailable: false,
      realUnrealAssetsVerified: false,
    });
    expect(adapter.body.adapter.cueVocabulary.emotions).toContain("warm");
    expect(adapter.body.adapter.cueVocabulary.gestures).toContain("explain");
    const duplicate = await request(app).post("/api/devices/unreal/adapter").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      capabilities: { skeletalMesh: true, lipSync: true },
      idempotencyKey: "unreal-handshake",
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);

    expect((await appendEvent(ownerId, adapter.body.session.sessionId, {
      eventType: "unreal.cue",
      payload: { state: "speaking", emotion: "warm", gesture: "explain" },
      turnId: "unreal-turn-1",
      idempotencyKey: "valid-unreal-cue",
    })).status).toBe(201);
    expect((await appendEvent(ownerId, adapter.body.session.sessionId, {
      eventType: "unreal.cue",
      payload: { state: "speaking", emotion: "free-form-model-output", gesture: "explain" },
      idempotencyKey: "invalid-unreal-cue",
    })).status).toBe(400);
  });
});
