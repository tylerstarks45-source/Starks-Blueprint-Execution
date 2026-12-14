import { apiFetch, authHeaders } from './lifecycle.jsx';

const DEVICE_SCOPES = ['conversation.read', 'conversation.write', 'ash.live', 'voice.input', 'voice.output'];
const sharedConversationBody = {
  title: 'ASH shared conversation',
  metadata: { ashShared: true, client: 'ash-web' },
  idempotencyKey: 'ash-shared-conversation-v1',
};

const instanceKeyFor = (ownerId) => `ash_web_instance_${ownerId}`;
const deviceKeyFor = (ownerId) => `ash_web_device_v2_${ownerId}`;
const sessionKeyFor = (ownerId, instance) => `ash_web_device_session_${ownerId}_${instance}`;
const sequenceKeyFor = (ownerId, instance) => `ash_web_event_seq_${ownerId}_${instance}`;
const reconnectKeyFor = (ownerId, instance) => `ash_web_reconnect_count_${ownerId}_${instance}`;
const disconnectKeyFor = (ownerId, instance) => `ash_web_disconnect_count_${ownerId}_${instance}`;
const sessionReconnectCountKeyFor = (ownerId, instance) => `ash_web_session_reconnect_count_${ownerId}_${instance}`;
const pendingConnectKeyFor = (ownerId, instance) => `ash_web_pending_connect_${ownerId}_${instance}`;
const connectEpochKeyFor = (ownerId, instance, deviceId) => `ash_web_connect_epoch_${ownerId}_${instance}_${deviceId}`;

function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function getItem(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function setItem(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Storage unavailable. */ }
}
function removeItem(key) {
  try { localStorage.removeItem(key); } catch { /* Storage unavailable. */ }
}
function getJsonItem(key) {
  try { return JSON.parse(getItem(key) ?? 'null'); } catch { return null; }
}
function instanceKey(ownerId) {
  const key = instanceKeyFor(ownerId);
  let value = getItem(key);
  if (!value) {
    value = randomId();
    setItem(key, value);
  }
  return value;
}
function numberValue(key) {
  const value = Number(getItem(key) ?? 0);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

const continuityClientId = randomId();
const presenceKeyFor = (ownerId) => `ash_web_presence_${ownerId}`;
const PRESENCE_TTL_MS = 5 * 60_000;
function readPresence(ownerId) {
  const now = Date.now();
  try {
    const parsed = JSON.parse(getItem(presenceKeyFor(ownerId)) ?? '{}');
    return Object.fromEntries(Object.entries(parsed).filter(([, at]) => Number(at) > now - PRESENCE_TTL_MS));
  } catch {
    return {};
  }
}
function writePresence(ownerId, rows) {
  setItem(presenceKeyFor(ownerId), JSON.stringify(rows));
}
export function joinWebAshPresence(ownerId) {
  const clientId = randomId();
  heartbeatWebAshPresence(ownerId, clientId);
  return clientId;
}
export function heartbeatWebAshPresence(ownerId, clientId) {
  if (!clientId) return;
  const rows = readPresence(ownerId);
  rows[clientId] = Date.now();
  writePresence(ownerId, rows);
}
export function leaveWebAshPresence(ownerId, clientId) {
  const rows = readPresence(ownerId);
  if (clientId) delete rows[clientId];
  writePresence(ownerId, rows);
  return Object.keys(rows).length;
}

export function countWebAshPresence(ownerId) {
  return Object.keys(readPresence(ownerId)).length;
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

async function ensureWebAshContinuityInner(ownerId, { page, speak, voice }) {
  const instance = instanceKey(ownerId);
  const previousDeviceId = getItem(deviceKeyFor(ownerId));
  const device = await ensureDevice(ownerId, instance);
  const conversation = await ensureSharedConversation();
  if (!device?.deviceId || !conversation?.conversationId) throw new Error('ASH continuity device setup did not return server identifiers');

  const deviceWasReplaced = Boolean(previousDeviceId && previousDeviceId !== device.deviceId);
  const storedSessionId = deviceWasReplaced ? null : getItem(sessionKeyFor(ownerId, instance));
  const reconnectCount = numberValue(reconnectKeyFor(ownerId, instance));
  const clientLastEventSeq = numberValue(sequenceKeyFor(ownerId, instance));
  const pendingKey = pendingConnectKeyFor(ownerId, instance);
  const pendingBody = getJsonItem(pendingKey);
  const usablePendingBody = pendingBody?.deviceId === device.deviceId && pendingBody?.conversationId === conversation.conversationId
    ? pendingBody
    : null;

  const connectEpochKey = connectEpochKeyFor(ownerId, instance, device.deviceId);
  let connectEpoch = getItem(connectEpochKey);
  if (!connectEpoch) {
    connectEpoch = randomId();
    setItem(connectEpochKey, connectEpoch);
  }
  const initialBody = () => ({
    deviceId: device.deviceId,
    conversationId: conversation.conversationId,
    page,
    speak,
    voice,
    clientLastEventSeq,
    metadata: { client: 'ash-web', instance },
    idempotencyKey: `ash-web-connect-${instance}-${device.deviceId}-${connectEpoch}`,
  });
  const reconnectBody = (sessionId) => ({
    deviceId: device.deviceId,
    conversationId: conversation.conversationId,
    sessionId,
    page,
    speak,
    voice,
    clientLastEventSeq,
    metadata: { client: 'ash-web', instance, continuityClientId },
    idempotencyKey: `ash-web-reconnect-${instance}-${continuityClientId}-${reconnectCount}`,
  });
  const connect = async (body) => {
    setItem(pendingKey, JSON.stringify(body));
    return apiFetch('/api/devices/sessions', { method: 'POST', body });
  };

  let result;
  try {
    const body = usablePendingBody ?? (storedSessionId ? reconnectBody(storedSessionId) : initialBody());
    result = await connect(body);
  } catch (error) {
    if (!storedSessionId || ![404, 409].includes(error.status)) throw error;
    removeItem(pendingKey);
    result = await connect(initialBody());
  }
  const session = result?.session;
  if (!session?.sessionId) throw new Error('ASH continuity session setup did not return a server session');
  removeItem(pendingKey);
  setItem(sessionKeyFor(ownerId, instance), session.sessionId);
  setItem(sequenceKeyFor(ownerId, instance), String(Number(result.latestSequence ?? clientLastEventSeq) || 0));
  setItem(sessionReconnectCountKeyFor(ownerId, instance), String(Number(session.reconnectCount ?? 0) || 0));
  if (storedSessionId) setItem(reconnectKeyFor(ownerId, instance), String(reconnectCount + 1));
  return {
    device,
    conversation,
    session,
    latestSequence: Number(result.latestSequence ?? clientLastEventSeq) || 0,
    reconnected: result.reconnected === true,
  };
}

export async function ensureWebAshContinuity(ownerId, settings) {
  if (!globalThis.navigator?.locks?.request) return ensureWebAshContinuityInner(ownerId, settings);
  return globalThis.navigator.locks.request(`ash-web-continuity-${ownerId}`, () => ensureWebAshContinuityInner(ownerId, settings));
}

export async function disconnectWebAshContinuity(ownerId, note = 'ASH turned off in the web client') {
  const instance = instanceKey(ownerId);
  const sessionId = getItem(sessionKeyFor(ownerId, instance));
  if (!sessionId) return null;
  const count = numberValue(disconnectKeyFor(ownerId, instance)) + 1;
  const result = await apiFetch(`/api/devices/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
    method: 'POST',
    body: { note, expectedReconnectCount: numberValue(sessionReconnectCountKeyFor(ownerId, instance)), idempotencyKey: `ash-web-disconnect-${instance}-${count}` },
  });
  setItem(disconnectKeyFor(ownerId, instance), String(count));
  return result;
}

export function disconnectWebAshContinuityOnUnload(ownerId, note = 'ASH browser tab closed') {
  const instance = instanceKey(ownerId);
  const sessionId = getItem(sessionKeyFor(ownerId, instance));
  if (!sessionId) return false;
  const headers = authHeaders();
  if (!headers.Authorization) return false;
  const count = numberValue(disconnectKeyFor(ownerId, instance)) + 1;
  setItem(disconnectKeyFor(ownerId, instance), String(count));
  void fetch(`/api/devices/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ note, expectedReconnectCount: numberValue(sessionReconnectCountKeyFor(ownerId, instance)), idempotencyKey: `ash-web-disconnect-${instance}-${count}` }),
    keepalive: true,
  }).catch(() => {});
  return true;
}
