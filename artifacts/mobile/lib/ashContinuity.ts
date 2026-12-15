import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { apiFetch } from "@/lib/api";

const DEVICE_SCOPES = ["conversation.read", "conversation.write", "ash.live", "voice.input", "voice.output"];

// Keep this byte-for-byte identical to the web client's shared-conversation
// request. The backend idempotency fingerprint is what unifies web, desktop,
// and mobile into one server-owned ASH conversation.
const SHARED_CONVERSATION_BODY = {
  title: "ASH shared conversation",
  metadata: { ashShared: true, client: "ash-web" },
  idempotencyKey: "ash-shared-conversation-v1",
};

const key = (ownerId: number, name: string) => `ash_mobile_${name}_${ownerId}`;

function randomId() {
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

async function getItem(name: string): Promise<string | null> {
  if (Platform.OS === "web") {
    return typeof localStorage !== "undefined" ? localStorage.getItem(name) : null;
  }
  return SecureStore.getItemAsync(name);
}

async function setItem(name: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof localStorage !== "undefined") localStorage.setItem(name, value);
    return;
  }
  await SecureStore.setItemAsync(name, value);
}

async function deleteItem(name: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof localStorage !== "undefined") localStorage.removeItem(name);
    return;
  }
  await SecureStore.deleteItemAsync(name);
}

async function numberItem(name: string): Promise<number> {
  const value = Number((await getItem(name)) ?? 0);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

async function instanceId(ownerId: number): Promise<string> {
  const name = key(ownerId, "instance");
  let value = await getItem(name);
  if (!value) {
    value = randomId();
    await setItem(name, value);
  }
  return value;
}

function usableDevice(device: any) {
  return device?.status === "active" && device?.surface === "mobile"
    && DEVICE_SCOPES.every((scope) => Array.isArray(device.scopes) && device.scopes.includes(scope));
}

async function ensureDevice(ownerId: number, instance: string) {
  const epochKey = key(ownerId, "device_epoch");
  let epoch = await numberItem(epochKey);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await apiFetch<{ device: any }>("/devices/register", {
      method: "POST",
      body: JSON.stringify({
        name: "ASH mobile app",
        surface: "mobile",
        scopes: DEVICE_SCOPES,
        metadata: { client: "ash-mobile", instance, epoch },
        idempotencyKey: `ash-mobile-device-v1-${instance}-${epoch}`,
      }),
    });
    if (usableDevice(result.device)) {
      await setItem(epochKey, String(epoch));
      return result.device;
    }
    epoch += 1;
  }
  throw new Error("No active mobile ASH device with the required scopes is available");
}

async function ensureSharedConversation() {
  const result = await apiFetch<{ conversation: any }>("/devices/conversations", {
    method: "POST",
    body: JSON.stringify(SHARED_CONVERSATION_BODY),
  });
  return result.conversation;
}

export interface MobileAshContinuity {
  device: any;
  conversation: any;
  session: any;
  latestSequence: number;
}

export async function ensureMobileAshContinuity(ownerId: number, page = "/build"): Promise<MobileAshContinuity> {
  const instance = await instanceId(ownerId);
  const device = await ensureDevice(ownerId, instance);
  const conversation = await ensureSharedConversation();
  if (!device?.deviceId || !conversation?.conversationId) {
    throw new Error("ASH continuity setup did not return server identifiers");
  }

  const sessionKey = key(ownerId, "session");
  const sequenceKey = key(ownerId, "sequence");
  const reconnectKey = key(ownerId, "reconnect_count");
  const epochKey = key(ownerId, "connect_epoch");
  const storedSessionId = await getItem(sessionKey);
  const clientLastEventSeq = await numberItem(sequenceKey);
  const reconnectCount = await numberItem(reconnectKey);
  let connectEpoch = await getItem(epochKey);
  if (!connectEpoch) {
    connectEpoch = randomId();
    await setItem(epochKey, connectEpoch);
  }

  const connectOnce = async (body: Record<string, unknown>) => apiFetch<{ session: any; latestSequence?: number }>("/devices/sessions", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const freshBody = (epoch: string) => ({
    deviceId: device.deviceId,
    conversationId: conversation.conversationId,
    page,
    speak: false,
    clientLastEventSeq,
    metadata: { client: "ash-mobile", instance },
    idempotencyKey: `ash-mobile-connect-${instance}-${device.deviceId}-${epoch}`,
  });
  const reconnectBody = (sessionId: string) => ({
    deviceId: device.deviceId,
    conversationId: conversation.conversationId,
    sessionId,
    page,
    speak: false,
    clientLastEventSeq,
    metadata: { client: "ash-mobile", instance },
    idempotencyKey: `ash-mobile-reconnect-${instance}-${reconnectCount}`,
  });

  let result: { session: any; latestSequence?: number };
  if (storedSessionId) {
    try {
      result = await connectOnce(reconnectBody(storedSessionId));
      await setItem(reconnectKey, String(reconnectCount + 1));
    } catch (error) {
      const status = Number((error as { status?: unknown } | null)?.status ?? 0);
      if (![401, 404, 409].includes(status)) throw error;
      await deleteItem(sessionKey);
      const nextEpoch = randomId();
      await setItem(epochKey, nextEpoch);
      result = await connectOnce(freshBody(nextEpoch));
    }
  } else {
    result = await connectOnce(freshBody(connectEpoch));
  }

  if (!result.session?.sessionId) throw new Error("ASH continuity did not return a server session");
  await setItem(sessionKey, result.session.sessionId);
  await setItem(sequenceKey, String(Number(result.latestSequence ?? clientLastEventSeq) || 0));
  return {
    device,
    conversation,
    session: result.session,
    latestSequence: Number(result.latestSequence ?? clientLastEventSeq) || 0,
  };
}

export async function getMobileAshConversation(deviceId: string, conversationId: string) {
  return apiFetch<{ conversation: any }>(`/devices/conversations/${encodeURIComponent(conversationId)}?deviceId=${encodeURIComponent(deviceId)}`);
}

export async function disconnectMobileAshContinuity(ownerId: number, note = "ASH mobile session ended") {
  const sessionKey = key(ownerId, "session");
  const countKey = key(ownerId, "disconnect_count");
  const sessionId = await getItem(sessionKey);
  if (!sessionId) return null;
  const count = (await numberItem(countKey)) + 1;
  const result = await apiFetch(`/devices/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
    method: "POST",
    body: JSON.stringify({ note, idempotencyKey: `ash-mobile-disconnect-${ownerId}-${count}` }),
  });
  await setItem(countKey, String(count));
  await deleteItem(sessionKey);
  await setItem(key(ownerId, "connect_epoch"), randomId());
  return result;
}
