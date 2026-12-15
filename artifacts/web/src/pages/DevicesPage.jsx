import React, { useRef, useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { Card, btn } from '@/components/empire/ui.jsx';
import { controlAgentFileName, downloadControlAgent } from '@/lib/controlAgentDownload.js';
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
const desktopSetupStorageKey = 'sbep_desktop_control_setup_instance';

function desktopSetupInstanceId() {
  const existing = window.localStorage.getItem(desktopSetupStorageKey);
  if (existing) return existing;
  const created = crypto.randomUUID();
  window.localStorage.setItem(desktopSetupStorageKey, created);
  return created;
}


export default function DevicesPage() {
  const devicesState = useApi('/api/devices', []);
  const conversationsState = useApi('/api/devices/conversations', []);
  const [selectedConversationId, setSelectedConversationId] = useState('');
  const [lastSession, setLastSession] = useState(null);
  const [selectedControlDeviceId, setSelectedControlDeviceId] = useState('');
  const [quickDesktopBusy, setQuickDesktopBusy] = useState(false);
  const [quickDesktopError, setQuickDesktopError] = useState('');
  const quickDesktopKeyRef = useRef(null);
  const devices = asArray(devicesState.data, 'devices');
  const conversations = asArray(conversationsState.data, 'conversations');
  const selectedConversation = conversations.find((row) => row.conversationId === selectedConversationId) ?? conversations[0];
  const replayState = useApi(selectedConversation?.conversationId ? `/api/devices/conversations/${encodeURIComponent(selectedConversation.conversationId)}/events` : null, [selectedConversation?.conversationId]);
  const controlState = useApi('/api/devices/control/status', []);
  const replayEvents = asArray(replayState.data, 'events');
  const controlAgents = asArray(controlState.data, 'agents');
  const controlJobs = asArray(controlState.data, 'jobs');
  const controlAudit = asArray(controlState.data, 'audit');
  const controlHalted = Boolean(controlState.data?.state?.halted);
  const controlDevices = devices.filter((device) => device.surface === 'desktop' && device.status === 'active' && asArray(device, 'scopes').includes('desktop.control'));
  const apiOrigin = typeof window === 'undefined' ? 'https://your-app.example' : window.location.origin;
  const reload = () => { devicesState.reload(); conversationsState.reload(); replayState.reload(); controlState.reload(); };
  const prepareDesktopControlDevice = async () => {
    if (quickDesktopBusy) return;
    quickDesktopKeyRef.current ??= key('desktop-control-device');
    setQuickDesktopBusy(true);
    setQuickDesktopError('');
    try {
      const setupInstanceId = desktopSetupInstanceId();
      const latestDevices = await apiFetch('/api/devices');
      const existing = asArray(latestDevices, 'devices').find((device) => device.surface === 'desktop' && device.status === 'active' && asArray(device, 'scopes').includes('desktop.control') && device.metadata?.setupInstanceId === setupInstanceId);
      if (existing) {
        setSelectedControlDeviceId(existing.deviceId);
      } else {
        const result = await apiFetch('/api/devices/register', {
          method: 'POST',
          body: {
            name: `Desktop control device ${setupInstanceId.slice(0, 8)}`,
            surface: 'desktop',
            scopes: ['conversation.read', 'conversation.write', 'ash.live', 'desktop.control'],
            metadata: { createdBy: 'devices-quickstart', client: 'reference-control-agent', setupInstanceId },
            idempotencyKey: quickDesktopKeyRef.current,
          },
        });
        if (result?.device?.deviceId) setSelectedControlDeviceId(result.device.deviceId);
      }
      quickDesktopKeyRef.current = null;
      reload();
    } catch (error) {
      setQuickDesktopError(error.message);
    } finally {
      setQuickDesktopBusy(false);
    }
  };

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
        <ActionForm
          title="Pair scoped desktop control agent"
          description="Creates a single-use 10-minute pairing code for an active desktop device with desktop.control scope. Run this guided setup in a browser on the computer you want ASH to control; manual registration is only needed for custom integrations. The reference agent only supports system_info, open_url and show_notification; it does not provide hidden or unrestricted control."
          initialValues={{ deviceId: selectedControlDeviceId }}
          fields={[
            { name: 'deviceId', label: 'Desktop control device', type: 'select', required: true, options: controlDevices.map((device) => ({ value: device.deviceId, label: device.name })), hint: 'Use Prepare desktop device to create/select one automatically, or register a custom desktop device with the desktop.control scope first.' },
          ]}
          submitLabel="Create pairing code"
          footer={<div className="flex flex-col gap-1">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn} disabled={quickDesktopBusy} onClick={prepareDesktopControlDevice}>{quickDesktopBusy ? 'Preparing…' : 'Prepare desktop device'}</button>
              <button type="button" className={btn} onClick={downloadControlAgent}>Download reference agent</button>
            </div>
            {quickDesktopError && <p className="max-w-xs text-xs text-red-300">{quickDesktopError}</p>}
          </div>}
          onSubmit={async (payload) => { const result = await apiFetch('/api/devices/control/pairing-codes', { method: 'POST', body: payload }); controlState.reload(); return result; }}
          renderResult={(result) => result?.pairingCode ? (
            <div className="mt-3 space-y-2 rounded-xl border border-amber-300/25 bg-amber-300/10 p-3 text-xs text-amber-100">
              <p>Copy this one-time code now. It expires at {fmtDate(result.pairingCode.expiresAt)} and is not shown again.</p>
              <code className="block break-all rounded bg-black/30 p-2 text-amber-50">{result.pairingCode.code}</code>
              <p>Download the reference agent first, then open a terminal in the folder where your browser saved it (usually Downloads). Node.js 18 or newer is required.</p>
              <code className="block break-all rounded bg-black/30 p-2 text-white/70">node ./{controlAgentFileName} pair --api-base {apiOrigin} --device-id {result.pairingCode.deviceId} --code {result.pairingCode.code} --name "My desktop"</code>
              <code className="block break-all rounded bg-black/30 p-2 text-white/70">node ./{controlAgentFileName} run</code>
            </div>
          ) : <JsonBlock value={result} />}
        />
        <ActionForm
          title="Create scoped desktop control job"
          description="Creates a user-visible low-risk job for a paired local agent. Queued jobs expire after 24 hours if no agent picks them up. open_url allows https URLs and loopback http only. Shell commands, files, credentials, screen capture, mouse control and keyboard control are not supported."
          initialValues={{ idempotencyKey: key('control-job'), actionType: 'system_info', payload: '{"sections":["os","runtime","agent"]}' }}
          fields={[
            { name: 'deviceId', label: 'Desktop control device', type: 'select', required: true, options: controlDevices.map((device) => ({ value: device.deviceId, label: device.name })) },
            { name: 'actionType', label: 'Action', type: 'select', required: true, options: ['system_info', 'open_url', 'show_notification'] },
            { name: 'payload', label: 'Payload JSON', type: 'json', required: true, hint: 'system_info: {"sections":["os"]}; open_url: {"url":"https://..."}; show_notification: {"title":"...","body":"..."}' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Queue control job"
          confirm="Queue this scoped desktop control job?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/devices/control/jobs', { method: 'POST', body: payload }); controlState.reload(); return result; }}
        />
      </div>

      <Card
        title="Scoped desktop control safety"
        action={controlHalted ? (
          <button type="button" className={btn} onClick={async () => { await apiFetch('/api/devices/control/resume', { method: 'POST', body: {} }); controlState.reload(); }}>Resume control</button>
        ) : (
          <button type="button" className={btn} onClick={async () => {
            if (!window.confirm('Emergency-stop desktop control? Queued jobs will be cancelled and running jobs will receive cancellation signals.')) return;
            await apiFetch('/api/devices/control/emergency-stop', { method: 'POST', body: { reason: 'Owner emergency stop from devices page' } });
            controlState.reload();
          }}>Emergency stop</button>
        )}
      >
        <DataStatus state={controlState} empty="No scoped desktop control state yet.">
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              <KeyValue label="Control state" value={<StateBadge>{controlHalted ? 'emergency stopped' : 'active'}</StateBadge>} />
              <KeyValue label="Paired agents" value={controlAgents.length} />
              <KeyValue label="Recent jobs" value={controlJobs.length} />
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-white">Paired agents</h3>
              {controlAgents.length ? <div className="space-y-2">{controlAgents.map((agent) => (
                <div key={agent.agentId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <span>{agent.name} · {agent.agentId} · {agent.status} · last seen {agent.lastSeenAt ? fmtDate(agent.lastSeenAt) : 'never'}</span>
                  {agent.status === 'active' && <button type="button" className={btn} onClick={async () => {
                    if (!window.confirm(`Revoke control agent ${agent.name}?`)) return;
                    await apiFetch(`/api/devices/control/agents/${encodeURIComponent(agent.agentId)}/revoke`, { method: 'POST', body: { reason: 'Owner revoked from devices page' } });
                    controlState.reload();
                  }}>Revoke</button>}
                </div>
              ))}</div> : <p className="text-xs text-white/40">No agents paired. Pairing requires a one-time code and does not happen silently.</p>}
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-white">Recent control jobs</h3>
              {controlJobs.length ? <div className="space-y-2">{controlJobs.slice(0, 10).map((job) => (
                <div key={job.jobId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>{job.actionType} · {job.jobId}</span>
                    <span className="flex items-center gap-2"><StateBadge>{job.status}</StateBadge>{['queued', 'claimed', 'running'].includes(job.status) && <button type="button" className={btn} onClick={async () => {
                      await apiFetch(`/api/devices/control/jobs/${encodeURIComponent(job.jobId)}/cancel`, { method: 'POST', body: { reason: 'Owner cancelled from devices page', idempotencyKey: `cancel-control-${job.jobId}` } });
                      controlState.reload();
                    }}>Cancel</button>}</span>
                  </div>
                  <div className="mt-1">{fmtDate(job.createdAt)}{job.error ? ` · ${job.error}` : ''}</div>
                </div>
              ))}</div> : <p className="text-xs text-white/40">No control jobs yet.</p>}
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-white">Control audit trail</h3>
              {controlAudit.length ? <div className="space-y-1">{controlAudit.slice(0, 8).map((event) => (
                <div key={event.id} className="flex flex-wrap justify-between gap-2 rounded-lg border border-white/10 px-2 py-1 text-xs text-white/45">
                  <span>{event.eventType}</span>
                  <span>{fmtDate(event.createdAt)}</span>
                </div>
              ))}</div> : <p className="text-xs text-white/40">No control audit events yet.</p>}
            </div>
          </div>
        </DataStatus>
      </Card>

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
