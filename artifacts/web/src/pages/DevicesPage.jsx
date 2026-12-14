import React, { useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { Card, btn } from '@/components/empire/ui.jsx';
import {
  ActionForm,
  DataStatus,
  JsonBlock,
  KeyValue,
  LifecycleShell,
  StateBadge,
  apiFetch,
  asArray,
  fmtDate,
  useApi,
} from '@/lib/lifecycle.jsx';

const key = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const scopeOptions = ['conversation.read', 'conversation.write', 'ash.live', 'voice.input', 'voice.output', 'desktop.control', 'mobile.control', 'unreal.animation'];

export default function DevicesPage() {
  const devicesState = useApi('/api/devices', []);
  const conversationsState = useApi('/api/devices/conversations', []);
  const [selectedConversationId, setSelectedConversationId] = useState('');
  const [lastSession, setLastSession] = useState(null);
  const devices = asArray(devicesState.data, 'devices');
  const conversations = asArray(conversationsState.data, 'conversations');
  const selectedConversation = conversations.find((row) => row.conversationId === selectedConversationId) ?? conversations[0];
  const replayState = useApi(selectedConversation?.conversationId ? `/api/devices/conversations/${encodeURIComponent(selectedConversation.conversationId)}/events` : null, [selectedConversation?.conversationId]);
  const replayEvents = asArray(replayState.data, 'events');
  const reload = () => { devicesState.reload(); conversationsState.reload(); replayState.reload(); };

  return (
    <LifecycleShell title="Devices" icon={MonitorSmartphone} subtitle="Registered devices, shared server-owned conversations, ASH Live session state, scoped voice/control capabilities and Unreal adapter status. Browser access alone does not prove desktop/mobile control or a real Unreal connection.">
      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Register device"
          description="Default scopes are least-privilege conversation/live scopes. Add control scopes only for a real client integration that enforces them."
          initialValues={{ idempotencyKey: key('device'), surface: 'web', scopes: '["conversation.read","conversation.write","ash.live"]' }}
          fields={[
            { name: 'name', label: 'Device name', required: true },
            { name: 'surface', label: 'Surface', type: 'select', required: true, options: ['web', 'live', 'desktop', 'mobile', 'unreal'], hint: 'Surface is immutable after the session starts.' },
            { name: 'scopes', label: 'Scopes JSON array', type: 'json', required: true, hint: `Allowed: ${scopeOptions.join(', ')}` },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Register device"
          onSubmit={async (payload) => { const result = await apiFetch('/api/devices/register', { method: 'POST', body: payload }); reload(); return result; }}
        />
        <ActionForm
          title="Create shared conversation"
          initialValues={{ idempotencyKey: key('conversation') }}
          fields={[
            { name: 'title', label: 'Title', required: true },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create conversation"
          onSubmit={async (payload) => { const result = await apiFetch('/api/devices/conversations', { method: 'POST', body: payload }); reload(); const id = result?.conversation?.conversationId; if (id) setSelectedConversationId(id); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Registered devices">
          <DataStatus state={devicesState} empty="No devices registered.">
            <div className="space-y-3">
              {devices.map((device) => (
                <div key={device.deviceId} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><div className="text-sm font-semibold text-white">{device.name}</div><div className="text-xs text-white/40">{device.surface} · {device.deviceId}</div></div>
                    <StateBadge>{device.status}</StateBadge>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">{asArray(device, 'scopes').map((scope) => <StateBadge key={scope}>{scope}</StateBadge>)}</div>
                  {device.status !== 'revoked' && (
                    <button type="button" className={`${btn} mt-3`} onClick={async () => {
                      if (!window.confirm(`Revoke device ${device.name}? Active sessions will no longer be trusted.`)) return;
                      await apiFetch(`/api/devices/${encodeURIComponent(device.deviceId)}/revoke`, { method: 'POST', body: { reason: 'Owner revoked from device lifecycle page', idempotencyKey: key('revoke') } });
                      reload();
                    }}>Revoke device</button>
                  )}
                </div>
              ))}
            </div>
          </DataStatus>
        </Card>

        <Card title="Shared conversations">
          <DataStatus state={conversationsState} empty="No shared conversations yet.">
            <div className="space-y-2">
              {conversations.map((conversation) => (
                <button key={conversation.conversationId} type="button" onClick={() => setSelectedConversationId(conversation.conversationId)} className={`w-full rounded-xl border p-3 text-left ${selectedConversation?.conversationId === conversation.conversationId ? 'border-cyan-400/40 bg-cyan-400/10' : 'border-white/10 bg-white/[0.03]'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold text-white">{conversation.title}</span><StateBadge>{conversation.status}</StateBadge></div>
                  <div className="mt-1 text-xs text-white/40">{conversation.conversationId} · sequence {conversation.latestSequence ?? 0} · {fmtDate(conversation.updatedAt ?? conversation.createdAt)}</div>
                </button>
              ))}
            </div>
          </DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Connect or reconnect session"
          description="Reconnect uses server event replay after clientLastEventSeq; missing events are never fabricated client-side. Voice output is enabled only when the device has voice.output scope."
          initialValues={{ idempotencyKey: key('session'), clientLastEventSeq: 0, speak: false, page: '/devices' }}
          fields={[
            { name: 'deviceId', label: 'Device', type: 'select', required: true, options: devices.map((d) => ({ value: d.deviceId, label: `${d.name} (${d.surface})` })) },
            { name: 'conversationId', label: 'Conversation', type: 'select', required: true, options: conversations.map((c) => ({ value: c.conversationId, label: c.title })) },
            { name: 'sessionId', label: 'Existing session ID for reconnect' },
            { name: 'page', label: 'Application page', placeholder: '/devices' },
            { name: 'clientLastEventSeq', label: 'Client last event sequence', type: 'number' },
            { name: 'speak', label: 'Enable voice output', type: 'checkbox' },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Connect session"
          onSubmit={async (payload) => { const result = await apiFetch('/api/devices/sessions', { method: 'POST', body: payload }); setLastSession(result?.session ?? null); replayState.reload(); return result; }}
        />
        <ActionForm
          title="Append session event"
          description="Use scoped event types only. Desktop/mobile control events are server-recorded intentions; they do not prove a physical client executed them."
          initialValues={{ idempotencyKey: key('event'), eventType: 'user.text', payload: '{"text":""}' }}
          fields={[
            { name: 'sessionId', label: 'Session ID', required: true },
            { name: 'eventType', label: 'Event type', type: 'select', required: true, options: ['user.text', 'user.audio', 'user.speech_start', 'user.interrupt', 'page.change', 'desktop.control', 'mobile.control', 'unreal.cue', 'session.clear'] },
            { name: 'payload', label: 'Payload JSON', type: 'json', required: true },
            { name: 'turnId', label: 'Turn ID' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Append event"
          onSubmit={async ({ sessionId, ...payload }) => { const result = await apiFetch(`/api/devices/sessions/${encodeURIComponent(sessionId)}/events`, { method: 'POST', body: payload }); replayState.reload(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card title="Current session evidence">
          {lastSession ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3"><KeyValue label="Session" value={lastSession.sessionId} /><KeyValue label="Status" value={<StateBadge>{lastSession.status}</StateBadge>} /><KeyValue label="Surface" value={lastSession.surface} /><KeyValue label="Voice output" value={lastSession.speak ? 'enabled' : 'disabled'} /></div>
              <JsonBlock value={lastSession} />
            </div>
          ) : <p className="text-sm text-white/45">Connect a session to inspect server-returned session state.</p>}
        </Card>
        <ActionForm
          title="Disconnect or interrupt"
          initialValues={{ idempotencyKey: key('session-control'), action: 'disconnect' }}
          fields={[
            { name: 'sessionId', label: 'Session ID', required: true },
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['disconnect', 'interrupt'] },
            { name: 'note', label: 'Disconnect note' },
            { name: 'turnId', label: 'Turn ID' },
            { name: 'reason', label: 'Interrupt reason' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Apply session control"
          confirm="Apply this session control?"
          onSubmit={async ({ sessionId, action, note, turnId, reason, idempotencyKey }) => {
            const body = action === 'disconnect' ? { note, idempotencyKey } : { turnId, reason, idempotencyKey };
            return apiFetch(`/api/devices/sessions/${encodeURIComponent(sessionId)}/${action}`, { method: 'POST', body });
          }}
        />
        <ActionForm
          title="Unreal adapter handshake"
          description="Integration surface/handshake only. This does not prove a real owner-verified Unreal asset is connected."
          initialValues={{ idempotencyKey: key('unreal'), clientLastEventSeq: 0, capabilities: '{}' }}
          fields={[
            { name: 'deviceId', label: 'Unreal device', type: 'select', required: true, options: devices.filter((d) => d.surface === 'unreal').map((d) => ({ value: d.deviceId, label: d.name })) },
            { name: 'conversationId', label: 'Conversation', type: 'select', required: true, options: conversations.map((c) => ({ value: c.conversationId, label: c.title })) },
            { name: 'clientLastEventSeq', label: 'Client last event sequence', type: 'number' },
            { name: 'capabilities', label: 'Capabilities JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Run handshake"
          onSubmit={async (payload) => apiFetch('/api/devices/unreal/adapter', { method: 'POST', body: payload })}
        />
      </div>

      <Card title={`Server event replay${selectedConversation ? ` · ${selectedConversation.title}` : ''}`} action={<button type="button" className={btn} onClick={replayState.reload}>Refresh replay</button>}>
        <DataStatus state={replayState} empty="No server events yet for the selected conversation.">
          <div className="space-y-2">
            {replayEvents.map((event) => (
              <div key={event.eventId ?? `${event.sequence}-${event.eventType}`} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                <div className="flex flex-wrap justify-between gap-2"><span>#{event.sequence} {event.eventType}</span><span>{fmtDate(event.createdAt)}</span></div>
                {event.payload && <JsonBlock value={event.payload} />}
              </div>
            ))}
          </div>
        </DataStatus>
      </Card>
    </LifecycleShell>
  );
}
