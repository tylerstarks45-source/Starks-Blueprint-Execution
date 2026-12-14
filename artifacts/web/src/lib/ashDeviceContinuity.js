import { apiFetch, authHeaders } from './lifecycle.jsx';

const DEVICE_SCOPES = ['conversation.read', 'conversation.write', 'ash.live', 'voice.input', 'voice.output'];
const sharedConversationBody = {
  title: 'ASH shared conversation',
  metadata: { ashShared: true, client: 'ash-web' },
  idempotencyKey: 'ash-shared-conversation-v1',
};

const instanceKeyFor = (ownerId) => `ash_web_instance_${ownerId}`;
const tabInstanceKeyFor = (ownerId) => `ash_web_tab_instance_${ownerId}`;
const deviceKeyFor = (ownerId) => `ash_web_device_v2_${ownerId}`;
const sessionKeyFor = (ownerId, instance) => `ash_web_device_session_${ownerId}_${instance}`;
const sequenceKeyFor = (ownerId, instance) => `ash_web_event_seq_${ownerId}_${instance}`;
const reconnectKeyFor = (ownerId, instance) => `ash_web_reconnect_count_${ownerId}_${instance}`;
const disconnectKeyFor = (ownerId, instance) => `ash_web_disconnect_count_${ownerId}_${instance}`;

function getItem(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function setItem(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Storage unavailable. */ }
}
function getSessionItem(key) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function setSessionItem(key, value) {
  try { sessionStorage.setItem(key, value); } catch { /* Storage unavailable. */ }
}
function instanceKey(ownerId) {
  const key = instanceKeyFor(ownerId);
  let value = getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    setItem(key, value);
  }
  return value;
}
const fallbackTabInstances = new Map();
function tabInstanceKey(ownerId) {
  const key = tabInstanceKeyFor(ownerId);
  let value = getSessionItem(key) ?? fallbackTabInstances.get(key);
  if (!value) {
    value = crypto.randomUUID();
    fallbackTabInstances.set(key, value);
    setSessionItem(key, value);
  }
  return value;
}
function numberValue(key) {
  const value = Number(getItem(key) ?? 0);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

async function ensureDevice(ownerId, instance) {
  const storedId = getItem(deviceKeyFor(ownerId));
  const listed = await apiFetch('/api/devices');
  const devices = Array.isArray(listed?.devices) ? listed.devices : [];
  const usable = (device) => device?.status === 'active' && device?.surface === 'web'
    && DEVICE_SCOPES.every((scope) => Array.isArray(device.scopes) && device.scopes.includes(scope));
  const existing = devices.find((device) => device.deviceId === storedId && usable(device));
  if (existing) return existing;
  const epochKey = `ash_web_device_epoch_${ownerId}`;
  let epoch = numberValue(epochKey);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const created = await apiFetch('/api/devices/register', {
      method: 'POST',
      body: {
        name: 'ASH web browser',
        surface: 'web',
        scopes: DEVICE_SCOPES,
        metadata: { client: 'ash-web', instance, epoch },
        idempotencyKey: `ash-web-device-v2-${instance}-${epoch}`,
      },
    });
    if (usable(created?.device)) {
      setItem(deviceKeyFor(ownerId), created.device.deviceId);
      setItem(epochKey, String(epoch));
      return created.device;
    }
    epoch += 1;
  }
  throw new Error('No active web ASH device with the required scopes is available');
}

async function ensureSharedConversation() {
  const result = await apiFetch('/api/devices/conversations', { method: 'POST', body: sharedConversationBody });
  return result.conversation;
}

export async function ensureWebAshContinuity(ownerId, { page, speak, voice }) {
  const instance = instanceKey(ownerId);
  const tabInstance = tabInstanceKey(ownerId);
  const previousDeviceId = getItem(deviceKeyFor(ownerId));
  const device = await ensureDevice(ownerId, instance);
  const conversation = await ensureSharedConversation();
  if (!device?.deviceId || !conversation?.conversationId) throw new Error('ASH continuity device setup did not return server identifiers');

  const deviceWasReplaced = Boolean(previousDeviceId && previousDeviceId !== device.deviceId);
  const storedSessionId = deviceWasReplaced ? null : getItem(sessionKeyFor(ownerId, tabInstance));
  const reconnectCount = numberValue(reconnectKeyFor(ownerId, tabInstance));
  const clientLastEventSeq = numberValue(sequenceKeyFor(ownerId, tabInstance));
  const connect = (sessionId) => apiFetch('/api/devices/sessions', {
    method: 'POST',
    body: {
      deviceId: device.deviceId,
      conversationId: conversation.conversationId,
      ...(sessionId ? { sessionId } : {}),
      page,
      speak,
      voice,
      clientLastEventSeq,
      metadata: { client: 'ash-web', instance, tabInstance },
      idempotencyKey: sessionId
        ? `ash-web-reconnect-${instance}-${tabInstance}-${reconnectCount}`
        : `ash-web-connect-${instance}-${tabInstance}-${device.deviceId}`,
    },
  });

  let result;
  try {
    result = await connect(storedSessionId || undefined);
  } catch (error) {
    if (!storedSessionId || ![404, 409].includes(error.status)) throw error;
    result = await connect(undefined);
  }
  const session = result?.session;
  if (!session?.sessionId) throw new Error('ASH continuity session setup did not return a server session');
  setItem(sessionKeyFor(ownerId, tabInstance), session.sessionId);
  setItem(sequenceKeyFor(ownerId, tabInstance), String(Number(result.latestSequence ?? clientLastEventSeq) || 0));
  if (storedSessionId) setItem(reconnectKeyFor(ownerId, tabInstance), String(reconnectCount + 1));
  return {
    device,
    conversation,
    session,
    latestSequence: Number(result.latestSequence ?? clientLastEventSeq) || 0,
    reconnected: result.reconnected === true,
  };
}

export async function disconnectWebAshContinuity(ownerId, note = 'ASH turned off in the web client') {
  const instance = instanceKey(ownerId);
  const tabInstance = tabInstanceKey(ownerId);
  const sessionId = getItem(sessionKeyFor(ownerId, tabInstance));
  if (!sessionId) return null;
  const count = numberValue(disconnectKeyFor(ownerId, tabInstance)) + 1;
  const result = await apiFetch(`/api/devices/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
    method: 'POST',
    body: { note, idempotencyKey: `ash-web-disconnect-${instance}-${tabInstance}-${count}` },
  });
  setItem(disconnectKeyFor(ownerId, tabInstance), String(count));
  return result;
}

export function disconnectWebAshContinuityOnUnload(ownerId, note = 'ASH browser tab closed') {
  const instance = instanceKey(ownerId);
  const tabInstance = tabInstanceKey(ownerId);
  const sessionId = getItem(sessionKeyFor(ownerId, tabInstance));
  if (!sessionId) return false;
  const headers = authHeaders();
  if (!headers.Authorization) return false;
  const count = numberValue(disconnectKeyFor(ownerId, tabInstance)) + 1;
  setItem(disconnectKeyFor(ownerId, tabInstance), String(count));
  void fetch(`/api/devices/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ note, idempotencyKey: `ash-web-disconnect-${instance}-${tabInstance}-${count}` }),
    keepalive: true,
  }).catch(() => {});
  return true;
}
