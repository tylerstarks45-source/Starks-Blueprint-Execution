import React, { useMemo, useState } from 'react';
import { Cpu, ShieldCheck, WalletCards } from 'lucide-react';
import { toast } from 'sonner';
import { Card, Stat, btn } from '@/components/empire/ui.jsx';
import ComputeViewportViewer from '@/components/compute/ComputeViewportViewer.jsx';
import { useAuth } from '@/contexts/AuthContext.jsx';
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
  useBusinesses,
} from '@/lib/lifecycle.jsx';

const key = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const PROFILE_OPTIONS = ['lightweight_research', 'standard_business_operations', 'software_engineering', 'advanced_development', 'high_performance', 'enterprise'];

function microsToDollars(value) {
  const number = Number(value ?? 0);
  return `$${(number / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
}

function dollarsToMicros(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error('Enter a positive dollar amount');
  return Math.round(number * 1_000_000);
}

function clientInstanceId() {
  const storageKey = 'sbep_compute_client_instance';
  const existing = window.localStorage.getItem(storageKey);
  if (existing) return existing;
  const created = crypto.randomUUID();
  window.localStorage.setItem(storageKey, created);
  return created;
}

function SessionRows({ sessions, onLifecycle }) {
  if (!sessions.length) return <p className="text-sm text-white/45">No compute sessions yet.</p>;
  return (
    <div className="space-y-3">
      {sessions.map((session) => (
        <div key={session.sessionId} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <code className="text-xs text-cyan-200">{session.sessionId}</code>
                <StateBadge>{session.state}</StateBadge>
                <StateBadge>{session.viewportState}</StateBadge>
              </div>
              <p className="mt-1 text-xs text-white/40">Profile {session.profileKey} · updated {fmtDate(session.updatedAt)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {['suspend', 'resume', 'reconcile', 'recover'].map((operation) => (
                <button key={operation} type="button" className={btn} onClick={() => onLifecycle(session.sessionId, operation)}>{operation}</button>
              ))}
              <button type="button" className={`${btn} border-rose-400/30 text-rose-200`} onClick={() => onLifecycle(session.sessionId, 'terminate')}>terminate</button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ComputePage() {
  const { currentUser } = useAuth();
  const sessionsState = useApi('/api/compute/sessions', []);
  const accountState = useApi('/api/compute/credits/account', []);
  const ledgerState = useApi('/api/compute/credits/ledger?limit=30', []);
  const purchasesState = useApi('/api/compute/credits/purchases?limit=20', []);
  const reservationsState = useApi('/api/compute/credits/reservations', []);
  const limitsState = useApi('/api/compute/credits/spending-limits', []);
  const rateCardsState = useApi('/api/compute/credits/rate-cards', []);
  const postureState = useApi('/api/compute/nexus/security/posture', []);
  const optimizationAnalyticsState = useApi('/api/compute/nexus/optimization/analytics', []);
  const recoveryMetadataState = useApi('/api/compute/nexus/recovery/metadata', []);
  const integrationSpecState = useApi('/api/compute/nexus/frontend-integration', []);
  const computerSpecState = useApi('/api/compute/nexus/frontend-integration/pages/ash_computer_center', []);
  const businessesResult = useBusinesses();
  const sessions = asArray(sessionsState.data, 'sessions');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const selectedSession = sessions.find((session) => session.sessionId === selectedSessionId) ?? sessions[0];
  const viewportState = useApi(selectedSession?.sessionId ? `/api/compute/sessions/${encodeURIComponent(selectedSession.sessionId)}/viewport-state` : null, [selectedSession?.sessionId]);
  const credentialGrantsState = useApi(selectedSession?.sessionId ? `/api/compute/sessions/${encodeURIComponent(selectedSession.sessionId)}/credential-grants` : null, [selectedSession?.sessionId]);
  const viewportData = viewportState.data?.state ?? viewportState.data;
  const [instanceId] = useState(clientInstanceId);
  const [latestGrant, setLatestGrant] = useState(null);
  const [viewportConnection, setViewportConnection] = useState(null);
  const account = accountState.data?.account;

  const reloadAll = () => {
    sessionsState.reload();
    accountState.reload();
    ledgerState.reload();
    purchasesState.reload();
    reservationsState.reload();
    limitsState.reload();
    rateCardsState.reload();
    postureState.reload();
    optimizationAnalyticsState.reload();
    recoveryMetadataState.reload();
    integrationSpecState.reload();
    computerSpecState.reload();
    viewportState.reload();
    credentialGrantsState.reload();
  };

  const lifecycle = async (sessionId, operation) => {
    if (operation === 'terminate' && !window.confirm('Terminate this compute session?')) return;
    try {
      await apiFetch(`/api/compute/sessions/${encodeURIComponent(sessionId)}/lifecycle`, { method: 'POST', body: { operation } });
      toast.success(`Compute ${operation} requested`);
      reloadAll();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const sessionOptions = useMemo(() => sessions.map((session) => ({ value: session.sessionId, label: `${session.sessionId.slice(0, 18)}… (${session.state})` })), [sessions]);
  const businessOptions = useMemo(() => businessesResult.businesses.map((business) => ({ value: business.id, label: business.name ?? `Business ${business.id}` })), [businessesResult.businesses]);
  const credentialGrants = asArray(credentialGrantsState.data, 'grants');
  const credentialGrantOptions = useMemo(() => credentialGrants.filter((grant) => grant.status === 'active').map((grant) => ({ value: grant.grantId, label: `${grant.credentialKey} · expires ${fmtDate(grant.expiresAt)}` })), [credentialGrants]);

  return (
    <LifecycleShell title="Compute" icon={Cpu} subtitle="NEXUS compute sessions, prepaid compute credits, viewport grants and security controls. Desktop streaming uses the server-controlled proxy; live provider activation remains externally gated and this page never displays simulated frames as live desktop output.">
      <div className="grid gap-4 md:grid-cols-4">
        <Stat icon={WalletCards} label="Available" value={microsToDollars(account?.availableMicros)} hint="prepaid compute purchasing power" />
        <Stat label="Reserved" value={microsToDollars(account?.reservedMicros)} hint="authorized but not final-billed" />
        <Stat label="Consumed" value={microsToDollars(account?.consumedMicros)} hint="provider-actual usage" />
        <Stat icon={ShieldCheck} label="Live streaming" value={postureState.data?.credentialsAndTransport?.serverControlledStreamingProxyOperational ? 'operational' : 'inactive'} hint="server-controlled RFB proxy" tone="text-amber-300" />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Start governed compute session"
          description="Creates a bounded provider-compute workflow only after deterministic permissions and prepaid-credit authorization. Provider activation may still fail closed until external owner setup is complete."
          initialValues={{ profileKey: 'standard_business_operations', maximumAuthorizedCostMicros: '1000000', maxSteps: 4, runInBackground: true, releaseOnComplete: true, idempotencyKey: key('compute-session') }}
          fields={[
            { name: 'objective', label: 'Objective', type: 'textarea', required: true },
            { name: 'profileKey', label: 'Compute profile', type: 'select', required: true, options: PROFILE_OPTIONS },
            { name: 'businessId', label: 'Business', type: 'select', options: businessOptions },
            { name: 'taskKey', label: 'Task key' },
            { name: 'maximumAuthorizedCostMicros', label: 'Maximum cost micros', required: true, hint: '1,000,000 micros = $1.00 exact prepaid authorization.' },
            { name: 'shutdownAllowanceMicros', label: 'Shutdown allowance micros' },
            { name: 'maxSteps', label: 'Maximum bounded steps', type: 'number' },
            { name: 'runInBackground', label: 'Run in background', type: 'checkbox' },
            { name: 'releaseOnComplete', label: 'Release on complete', type: 'checkbox' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Start compute"
          confirm="Authorize this bounded compute session and prepaid-credit reservation?"
          onSubmit={async (payload) => {
            const result = await apiFetch('/api/compute/sessions', { method: 'POST', body: payload });
            reloadAll();
            return result;
          }}
        />

        <Card title="Compute sessions" action={<button type="button" className={btn} onClick={reloadAll}>Refresh</button>}>
          <DataStatus state={sessionsState}>
            <SessionRows sessions={sessions} onLifecycle={lifecycle} />
          </DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create viewport grant"
          description="Creates a short-lived authenticated viewport grant. Connecting authorizes the server-controlled streaming proxy; genuine live frames still depend on external provider activation."
          resetKey={selectedSession?.sessionId}
          initialValues={{ sessionId: selectedSession?.sessionId ?? '', mode: 'read_only', clientInstanceId: instanceId, expiresInSeconds: 300, idempotencyKey: key('viewport-grant') }}
          fields={[
            { name: 'sessionId', label: 'Compute session', type: 'select', required: true, options: sessionOptions },
            { name: 'mode', label: 'Mode', type: 'select', required: true, options: ['read_only', 'interactive'] },
            { name: 'clientInstanceId', label: 'Client instance', required: true },
            { name: 'expiresInSeconds', label: 'Expires in seconds', type: 'number' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create grant"
          onSubmit={async (payload) => {
            const { sessionId, ...body } = payload;
            const result = await apiFetch(`/api/compute/sessions/${encodeURIComponent(sessionId)}/viewport-grants`, { method: 'POST', body });
            setSelectedSessionId(sessionId);
            setLatestGrant(result?.grant ?? null);
            viewportState.reload();
            return result;
          }}
          renderResult={(result) => (
            <div className="mt-3 space-y-2">
              {result?.grant?.grantId && (
                <button type="button" className={btn} onClick={async () => {
                  try {
                    const connected = await apiFetch(`/api/compute/viewport-grants/${encodeURIComponent(result.grant.grantId)}/connect`, { method: 'POST', body: {} });
                    setViewportConnection(connected);
                    toast.success(connected?.transport?.operational ? 'Viewport stream connection authorized' : 'Viewport grant connected; live streaming is not operational yet');
                    viewportState.reload();
                  } catch (error) { toast.error(error.message); }
                }}>Connect grant</button>
              )}
              <JsonBlock value={result} />
            </div>
          )}
        />

        <Card title="Viewport state" action={<button type="button" className={btn} onClick={viewportState.reload}>Refresh</button>}>
          <DataStatus state={viewportState} empty="Select or create a compute session to inspect viewport state.">
            {viewportState.data ? (
              <div className="space-y-3">
                <div className="grid gap-3 md:grid-cols-3">
                  <KeyValue label="Session" value={viewportData.session?.sessionId} />
                  <KeyValue label="Control owner" value={<StateBadge>{viewportData.control?.controlOwner}</StateBadge>} />
                  <KeyValue label="Viewport" value={<StateBadge>{viewportData.control?.viewportState}</StateBadge>} />
                  <KeyValue label="Live streaming" value={<StateBadge>{viewportData.liveDesktopStreamingOperational ? 'operational' : 'provider activation pending'}</StateBadge>} />
                  <KeyValue label="Provider" value={viewportData.session?.providerId ?? 'inactive'} />
                  <KeyValue label="Sensitive auth protected" value={String(viewportData.control?.sensitiveAuthProtected ?? false)} />
                </div>
                {latestGrant && <KeyValue label="Latest grant" value={latestGrant.grantId} />}
                <JsonBlock value={viewportData} />
              </div>
            ) : null}
          </DataStatus>
        </Card>
      </div>

      {viewportConnection ? (
        <Card title="Live compute viewport">
          <ComputeViewportViewer connection={viewportConnection} onClose={() => setViewportConnection(null)} />
        </Card>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Viewport control arbitration"
          description="Takes over, returns, pauses, resumes or emergency-stops viewport control for an active grant. Disconnecting or revoking a grant never terminates unrelated background execution."
          resetKey={selectedSession?.sessionId}
          initialValues={{ sessionId: selectedSession?.sessionId ?? '', grantId: latestGrant?.grantId ?? '', operation: 'takeover' }}
          fields={[
            { name: 'sessionId', label: 'Compute session', type: 'select', required: true, options: sessionOptions },
            { name: 'grantId', label: 'Viewport grant ID', required: true },
            { name: 'operation', label: 'Operation', type: 'select', required: true, options: ['takeover', 'return_control', 'pause', 'resume', 'emergency_stop'] },
          ]}
          submitLabel="Apply viewport control"
          confirm="Apply this viewport control operation?"
          footer={latestGrant?.grantId ? <div className="flex gap-2">
            <button type="button" className={btn} onClick={async () => { await apiFetch(`/api/compute/viewport-grants/${encodeURIComponent(latestGrant.grantId)}/disconnect`, { method: 'POST', body: {} }); setViewportConnection(null); viewportState.reload(); }}>Disconnect latest</button>
            <button type="button" className={btn} onClick={async () => { if (!window.confirm('Revoke the latest viewport grant?')) return; await apiFetch(`/api/compute/viewport-grants/${encodeURIComponent(latestGrant.grantId)}/revoke`, { method: 'POST', body: {} }); setViewportConnection(null); viewportState.reload(); }}>Revoke latest</button>
          </div> : null}
          onSubmit={async (payload) => {
            const { sessionId, ...body } = payload;
            const result = await apiFetch(`/api/compute/sessions/${encodeURIComponent(sessionId)}/viewport-control`, { method: 'POST', body });
            viewportState.reload();
            return result;
          }}
        />

        <ActionForm
          title="Bounded viewport input"
          description="Sends one schema-bounded mouse or keyboard input through an active interactive grant. Raw credential entry is protected by sensitive-authentication mode."
          initialValues={{ grantId: latestGrant?.grantId ?? '', inputJson: '{"type":"mouse","action":{"kind":"click","x":100,"y":100,"button":"left","clickCount":1}}' }}
          resetKey={latestGrant?.grantId}
          fields={[
            { name: 'grantId', label: 'Viewport grant ID', required: true },
            { name: 'inputJson', label: 'Input JSON', type: 'json', required: true, hint: 'Mouse move/click/drag/scroll or keyboard type/key only.' },
          ]}
          submitLabel="Send input"
          confirm="Send this input to the remote compute session?"
          onSubmit={async (payload) => apiFetch(`/api/compute/viewport-grants/${encodeURIComponent(payload.grantId)}/input`, { method: 'POST', body: payload.inputJson })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create scoped credential grant"
          description="Binds one already-connected credential key to the exact selected compute session, business and workspace for a maximum of one hour. The secret value is never displayed or returned."
          resetKey={selectedSession?.sessionId}
          initialValues={{ sessionId: selectedSession?.sessionId ?? '', expiresInSeconds: 900, idempotencyKey: key('credential-grant') }}
          fields={[
            { name: 'sessionId', label: 'Compute session', type: 'select', required: true, options: sessionOptions },
            { name: 'credentialKey', label: 'Connected credential key', required: true, hint: 'Use the key shown in Connections Hub; never paste the credential value.' },
            { name: 'expiresInSeconds', label: 'Expires in seconds', type: 'number' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create credential grant"
          confirm="Bind this credential to the selected compute session?"
          onSubmit={async (payload) => {
            const { sessionId, ...body } = payload;
            const result = await apiFetch(`/api/compute/sessions/${encodeURIComponent(sessionId)}/credential-grants`, { method: 'POST', body });
            setSelectedSessionId(sessionId);
            credentialGrantsState.reload();
            return result;
          }}
        />

        <Card title="Scoped credential grants" action={<button type="button" className={btn} onClick={credentialGrantsState.reload}>Refresh</button>}>
          <DataStatus state={credentialGrantsState} empty="No grants for the selected compute session.">
            <div className="space-y-3">
              {credentialGrants.map((grant) => (
                <div key={grant.grantId} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2"><code className="text-xs text-cyan-200">{grant.credentialKey}</code><StateBadge>{grant.status}</StateBadge></div>
                      <p className="mt-1 text-xs text-white/40">expires {fmtDate(grant.expiresAt)} · used {grant.useCount ?? 0} times</p>
                    </div>
                    {grant.status === 'active' && <button type="button" className={btn} onClick={async () => {
                      try {
                        await apiFetch(`/api/compute/credential-grants/${encodeURIComponent(grant.grantId)}/revoke`, { method: 'POST', body: {} });
                        toast.success('Credential grant revoked');
                        credentialGrantsState.reload();
                      } catch (error) { toast.error(error.message); }
                    }}>Revoke</button>}
                  </div>
                </div>
              ))}
              {!credentialGrants.length && <p className="text-sm text-white/45">No scoped credential grants.</p>}
            </div>
          </DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Run credential-brokered command"
          description="Injects the approved credential only into the fixed SGG_COMPUTE_CREDENTIAL_SECRET environment variable for one bounded command. Stored action input and exact leaked output are redacted."
          initialValues={{ timeoutMs: 30000, captureOutput: true, args: [], actionId: key('credential-command') }}
          fields={[
            { name: 'grantId', label: 'Active credential grant', type: 'select', required: true, options: credentialGrantOptions },
            { name: 'command', label: 'Command', required: true, hint: 'Use $SGG_COMPUTE_CREDENTIAL_SECRET inside the command; never paste the secret value.' },
            { name: 'args', label: 'Arguments JSON array', type: 'json' },
            { name: 'timeoutMs', label: 'Timeout milliseconds', type: 'number' },
            { name: 'captureOutput', label: 'Capture output', type: 'checkbox' },
            { name: 'actionId', label: 'Action idempotency key', required: true },
          ]}
          submitLabel="Run brokered command"
          confirm="Run this command with the scoped credential grant?"
          onSubmit={async (payload) => {
            const { grantId, ...body } = payload;
            const result = await apiFetch(`/api/compute/credential-grants/${encodeURIComponent(grantId)}/execute-command`, { method: 'POST', body });
            credentialGrantsState.reload();
            return result;
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Sensitive authentication protection"
          description="Suspends viewport streaming/input during sensitive authentication so secrets are not exposed through the viewport path."
          resetKey={selectedSession?.sessionId}
          initialValues={{ sessionId: selectedSession?.sessionId ?? '', grantId: latestGrant?.grantId ?? '', enabled: true }}
          fields={[
            { name: 'sessionId', label: 'Compute session', type: 'select', required: true, options: sessionOptions },
            { name: 'grantId', label: 'Viewport grant ID', required: true },
            { name: 'enabled', label: 'Protection enabled', type: 'checkbox' },
          ]}
          submitLabel="Save protection"
          onSubmit={async (payload) => {
            const { sessionId, ...body } = payload;
            const result = await apiFetch(`/api/compute/sessions/${encodeURIComponent(sessionId)}/sensitive-auth-protection`, { method: 'POST', body });
            viewportState.reload();
            return result;
          }}
        />

        <ActionForm
          title="Request viewport recording"
          description="Requests consent-scoped recording evidence. Availability remains truthful and provider/transport dependent."
          resetKey={selectedSession?.sessionId}
          initialValues={{ sessionId: selectedSession?.sessionId ?? '', grantId: latestGrant?.grantId ?? '', consentConfirmed: false }}
          fields={[
            { name: 'sessionId', label: 'Compute session', type: 'select', required: true, options: sessionOptions },
            { name: 'grantId', label: 'Viewport grant ID', required: true },
            { name: 'consentConfirmed', label: 'I consent to recording', type: 'checkbox' },
            { name: 'reason', label: 'Reason' },
          ]}
          submitLabel="Request recording"
          confirm="Request recording for this viewport session?"
          onSubmit={async (payload) => {
            const { sessionId, ...body } = payload;
            const result = await apiFetch(`/api/compute/sessions/${encodeURIComponent(sessionId)}/viewport-recordings`, { method: 'POST', body });
            viewportState.reload();
            return result;
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Queue optimized compute workload"
          description="Advanced necessity/right-sizing workload admission. Enter the complete backend workload contract as JSON; invalid or unauthorized requests fail closed."
          initialValues={{ workloadJson: '{"workloadType":"browser_research","objective":"Research approved business evidence","estimatedRuntimeSeconds":300,"idempotencyKey":"ui-workload-example"}' }}
          fields={[{ name: 'workloadJson', label: 'Workload JSON', type: 'json', required: true }]}
          submitLabel="Queue workload"
          confirm="Queue this optimized compute workload?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/optimization/workloads', { method: 'POST', body: payload.workloadJson }); optimizationAnalyticsState.reload(); return result; }}
        />

        <ActionForm
          title="Schedule optimization batch"
          description="Schedules an existing eligible batch with bounded parallelism."
          initialValues={{ parallelLimit: 2, idempotencyKey: key('compute-batch') }}
          fields={[
            { name: 'batchId', label: 'Batch ID', required: true },
            { name: 'parallelLimit', label: 'Parallel limit', type: 'number' },
            { name: 'authorizationExpiresAt', label: 'Authorization expires ISO timestamp' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Schedule batch"
          onSubmit={async (payload) => {
            const { batchId, ...body } = payload;
            const result = await apiFetch(`/api/compute/nexus/optimization/batches/${encodeURIComponent(batchId)}/schedule`, { method: 'POST', body });
            optimizationAnalyticsState.reload();
            return result;
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Register dependency cache"
          description="Registers scoped reusable dependency evidence for approved compute reuse."
          initialValues={{ profileKey: 'standard_business_operations', isolationClass: 'business_isolated' }}
          fields={[
            { name: 'cacheKey', label: 'Cache key', required: true },
            { name: 'artifactReference', label: 'Artifact reference', required: true },
            { name: 'profileKey', label: 'Profile', type: 'select', required: true, options: PROFILE_OPTIONS },
            { name: 'businessId', label: 'Business', type: 'select', options: businessOptions },
            { name: 'taskKey', label: 'Task key' },
            { name: 'isolationClass', label: 'Isolation class', type: 'select', options: ['business_isolated', 'task_isolated', 'workspace_isolated'] },
            { name: 'sha256', label: 'SHA-256' },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
          ]}
          submitLabel="Register cache"
          onSubmit={(payload) => apiFetch('/api/compute/nexus/optimization/cache', { method: 'POST', body: payload })}
        />

        <Card title="Optimization analytics">
          <DataStatus state={optimizationAnalyticsState}><JsonBlock value={optimizationAnalyticsState.data} /></DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create recovery checkpoint"
          description="Creates durable recovery evidence for a compute session without exposing private workspace contents."
          resetKey={selectedSession?.sessionId}
          initialValues={{ sessionId: selectedSession?.sessionId ?? '', idempotencyKey: key('compute-checkpoint') }}
          fields={[
            { name: 'sessionId', label: 'Compute session', type: 'select', required: true, options: sessionOptions },
            { name: 'reason', label: 'Reason' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create checkpoint"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/recovery/checkpoints', { method: 'POST', body: payload }); recoveryMetadataState.reload(); return result; }}
        />

        <Card title="Recovery metadata and checkpoints" action={selectedSession?.sessionId ? <button type="button" className={btn} onClick={async () => {
          try {
            const rows = await apiFetch(`/api/compute/nexus/recovery/sessions/${encodeURIComponent(selectedSession.sessionId)}/checkpoints`);
            toast.success(`Loaded ${asArray(rows, 'checkpoints').length || 'checkpoint'} evidence`);
            recoveryMetadataState.reload();
          } catch (error) { toast.error(error.message); }
        }}>Load selected checkpoints</button> : null}>
          <DataStatus state={recoveryMetadataState}><JsonBlock value={recoveryMetadataState.data} /></DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Verify recovery checkpoint"
          description="Verifies checkpoint integrity before any restore is permitted."
          initialValues={{}}
          fields={[{ name: 'artifactId', label: 'Checkpoint artifact ID', required: true }]}
          submitLabel="Verify checkpoint"
          onSubmit={(payload) => apiFetch(`/api/compute/nexus/recovery/checkpoints/${encodeURIComponent(payload.artifactId)}/verify`)}
        />

        <ActionForm
          title="Restore recovery checkpoint"
          description="Restores only after verification and explicit approval for any failed-job requeue."
          initialValues={{ recoverProvider: true, requeueFailedJobApproved: false }}
          fields={[
            { name: 'artifactId', label: 'Checkpoint artifact ID', required: true },
            { name: 'recoverProvider', label: 'Recover provider computer', type: 'checkbox' },
            { name: 'requeueFailedJobApproved', label: 'Approve failed-job requeue', type: 'checkbox' },
          ]}
          submitLabel="Restore checkpoint"
          confirm="Restore this recovery checkpoint?"
          onSubmit={async (payload) => {
            const { artifactId, ...body } = payload;
            const result = await apiFetch(`/api/compute/nexus/recovery/checkpoints/${encodeURIComponent(artifactId)}/restore`, { method: 'POST', body });
            recoveryMetadataState.reload();
            return result;
          }}
        />
      </div>

      <Card title="Compute integration contracts">
        <div className="grid gap-4 xl:grid-cols-2">
          <DataStatus state={integrationSpecState}><JsonBlock value={integrationSpecState.data} /></DataStatus>
          <DataStatus state={computerSpecState}><JsonBlock value={computerSpecState.data} /></DataStatus>
        </div>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Purchase compute credits"
          description="Creates a Stripe checkout for exact zero-markup prepaid compute credits. Credits are issued only after verified webhook evidence. Commercial purchases remain inactive unless the owner enables them."
          initialValues={{ amountDollars: 10, idempotencyKey: key('compute-checkout') }}
          fields={[
            { name: 'amountDollars', label: 'Amount (USD)', type: 'number', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create checkout"
          confirm="Create a Stripe checkout for prepaid compute credits?"
          onSubmit={async (payload) => {
            const result = await apiFetch('/api/compute/credits/checkout', { method: 'POST', body: { amountMicros: dollarsToMicros(payload.amountDollars), idempotencyKey: payload.idempotencyKey } });
            reloadAll();
            return result;
          }}
          renderResult={(result) => result?.checkoutUrl ? (
            <div className="mt-3 space-y-2">
              <a className={btn} href={result.checkoutUrl}>Open Stripe checkout</a>
              <JsonBlock value={result} />
            </div>
          ) : <JsonBlock value={result} />}
        />

        <ActionForm
          title="Customer compute protection"
          description="Sets optional monthly and low-balance protection thresholds in exact micro-dollars."
          initialValues={{}}
          fields={[
            { name: 'monthlySpendLimitMicros', label: 'Monthly spend limit micros', type: 'number' },
            { name: 'lowBalanceThresholdMicros', label: 'Low-balance threshold micros', type: 'number' },
          ]}
          submitLabel="Save protection"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/credits/protection', { method: 'PUT', body: payload }); reloadAll(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Automatic replenishment"
          description="Disabled by default. Enabling requires explicit customer authorization plus a verified Stripe customer and payment-method binding. No hidden charging is enabled by this page."
          initialValues={{ enabled: false, customerAuthorized: false }}
          fields={[
            { name: 'enabled', label: 'Enable automatic replenishment', type: 'checkbox' },
            { name: 'customerAuthorized', label: 'I explicitly authorize automatic charging', type: 'checkbox' },
            { name: 'thresholdMicros', label: 'Threshold micros', type: 'number' },
            { name: 'amountMicros', label: 'Replenishment amount micros', type: 'number' },
            { name: 'monthlyCapMicros', label: 'Monthly cap micros', type: 'number' },
            { name: 'stripeCustomerId', label: 'Stripe customer ID' },
            { name: 'paymentMethodId', label: 'Payment method ID' },
          ]}
          submitLabel="Save replenishment"
          confirm="Save automatic compute-credit replenishment settings?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/credits/replenishment', { method: 'PUT', body: payload }); reloadAll(); return result; }}
        />

        <ActionForm
          title="Scoped spending limit"
          description="Adds deterministic spend protection for a customer, business, task, session, or provider scope."
          initialValues={{ scopeType: 'customer', scopeKey: String(currentUser?.id ?? ''), window: 'monthly', active: true }}
          fields={[
            { name: 'scopeType', label: 'Scope type', type: 'select', required: true, options: ['customer', 'business', 'task', 'session', 'global_provider'] },
            { name: 'scopeKey', label: 'Scope key', required: true, hint: 'Customer scope must be your numeric user ID; business/task/session scopes use their exact backend keys.' },
            { name: 'window', label: 'Window', type: 'select', options: ['monthly', 'total'] },
            { name: 'limitDollars', label: 'Limit (USD)', type: 'number', required: true },
            { name: 'active', label: 'Active', type: 'checkbox' },
          ]}
          submitLabel="Save limit"
          onSubmit={async (payload) => {
            const { limitDollars, ...rest } = payload;
            const result = await apiFetch('/api/compute/credits/spending-limits', { method: 'POST', body: { ...rest, limitMicros: dollarsToMicros(limitDollars) } });
            reloadAll();
            return result;
          }}
        />
      </div>

      <Card title="Emergency compute spend control" action={(
        <div className="flex gap-2">
          <button type="button" className={btn} onClick={async () => { await apiFetch('/api/compute/credits/emergency-spend-block', { method: 'POST', body: { blocked: false } }); reloadAll(); }}>Allow spending</button>
          <button type="button" className={`${btn} border-rose-400/30 text-rose-200`} onClick={async () => {
            if (!window.confirm('Emergency-block all new compute spending for your account?')) return;
            await apiFetch('/api/compute/credits/emergency-spend-block', { method: 'POST', body: { blocked: true } });
            reloadAll();
          }}>Emergency block</button>
        </div>
      )}>
        <div className="grid gap-3 md:grid-cols-4">
          <KeyValue label="Spend blocked" value={<StateBadge>{String(account?.emergencySpendBlocked ?? false)}</StateBadge>} />
          <KeyValue label="Auto replenish" value={<StateBadge>{String(account?.autoReplenishEnabled ?? false)}</StateBadge>} />
          <KeyValue label="Commercial purchases" value={<StateBadge>{String(accountState.data?.commercialPurchasesEnabled ?? false)}</StateBadge>} />
          <KeyValue label="Denomination" value="1 credit = $1 exact" />
        </div>
      </Card>

      <ActionForm
        title="Retrieve compute purchase receipt"
        description="Loads receipt evidence for one of your verified compute-credit purchases."
        initialValues={{}}
        fields={[{ name: 'purchaseId', label: 'Purchase ID', required: true }]}
        submitLabel="Load receipt"
        onSubmit={(payload) => apiFetch(`/api/compute/credits/purchases/${encodeURIComponent(payload.purchaseId)}/receipt`)}
      />

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Compute ledger">
          <DataStatus state={ledgerState}><JsonBlock value={asArray(ledgerState.data, 'entries')} /></DataStatus>
        </Card>
        <Card title="Purchases and reservations">
          <DataStatus state={purchasesState}><JsonBlock value={{ purchases: asArray(purchasesState.data, 'purchases'), reservations: asArray(reservationsState.data, 'reservations') }} /></DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Compute retention and permission policy"
          description="Sets durable compute security policy for your business/workspace. Credential use remains off unless explicitly enabled and separately implemented by provider contracts."
          initialValues={{ preserveApprovedArtifacts: true, computePermissions: '{"compute.session.create":true,"compute.session.view":true,"compute.session.control":true,"compute.credentials.use":false}' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', options: businessOptions },
            { name: 'sessionRetentionDays', label: 'Session retention days', type: 'number' },
            { name: 'artifactRetentionDays', label: 'Artifact retention days', type: 'number' },
            { name: 'eventRetentionDays', label: 'Event retention days', type: 'number' },
            { name: 'preserveApprovedArtifacts', label: 'Preserve approved artifacts', type: 'checkbox' },
            { name: 'computePermissions', label: 'Compute permissions JSON', type: 'json', required: true },
          ]}
          submitLabel="Save policy"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/security/retention-policy', { method: 'PUT', body: payload }); postureState.reload(); return result; }}
        />

        <ActionForm
          title="Check network target"
          description="Server-side guardrail check for private-network, cloud-metadata, host-escape and exfiltration-sensitive compute targets."
          initialValues={{ url: 'https://example.com' }}
          fields={[{ name: 'url', label: 'URL or host', required: true }]}
          submitLabel="Check target"
          onSubmit={(payload) => apiFetch('/api/compute/nexus/security/network-target-check', { method: 'POST', body: payload })}
        />
      </div>

      <Card title="Security posture and verified rate cards" action={<button type="button" className={btn} onClick={async () => { await apiFetch('/api/compute/nexus/security/retention-sweep', { method: 'POST', body: {} }); postureState.reload(); }}>Run retention sweep</button>}>
        <div className="grid gap-4 xl:grid-cols-2">
          <DataStatus state={postureState}><JsonBlock value={postureState.data} /></DataStatus>
          <DataStatus state={rateCardsState}><JsonBlock value={{ rateCards: asArray(rateCardsState.data, 'rateCards'), spendingLimits: asArray(limitsState.data, 'limits') }} /></DataStatus>
        </div>
      </Card>
    </LifecycleShell>
  );
}
