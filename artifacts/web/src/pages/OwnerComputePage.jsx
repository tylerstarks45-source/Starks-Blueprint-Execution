import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Card, Stat, btn } from '@/components/empire/ui.jsx';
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
const PROFILE_OPTIONS = ['lightweight_research', 'standard_business_operations', 'software_engineering', 'advanced_development', 'high_performance', 'enterprise'];
const microsToDollars = (value) => `$${(Number(value ?? 0) / 1_000_000).toFixed(2)}`;

function OwnerComputerRows({ rows, onAction }) {
  if (!rows.length) return <p className="text-sm text-white/45">No compute sessions are visible.</p>;
  return <div className="space-y-3">{rows.map((row) => (
    <div key={row.sessionId} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <code className="text-xs text-cyan-200">{row.sessionId}</code>
            <StateBadge>{row.state}</StateBadge>
            <StateBadge>{row.providerState ?? 'provider inactive'}</StateBadge>
          </div>
          <p className="mt-1 text-xs text-white/40">user {row.userId} · business {row.businessId ?? 'unscoped'} · max {microsToDollars(row.maximumAuthorizedCostMicros)} · updated {fmtDate(row.updatedAt)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={() => onAction(row.sessionId, 'suspend')}>Suspend</button>
          <button type="button" className={`${btn} border-rose-400/30 text-rose-200`} onClick={() => onAction(row.sessionId, 'emergency-shutdown')}>Emergency shutdown</button>
        </div>
      </div>
    </div>
  ))}</div>;
}

export default function OwnerComputePage() {
  const overviewState = useApi('/api/compute/nexus/owner/overview', []);
  const computersState = useApi('/api/compute/nexus/owner/computers?limit=100', []);
  const profilesState = useApi('/api/compute/nexus/owner/profile-catalog', []);
  const auditState = useApi('/api/compute/nexus/owner/audit-review?limit=50', []);
  const ownerReportState = useApi('/api/compute/credits/owner-report', []);
  const overview = overviewState.data;
  const computers = asArray(computersState.data);

  const reloadAll = () => {
    overviewState.reload();
    computersState.reload();
    profilesState.reload();
    auditState.reload();
    ownerReportState.reload();
  };

  const computerAction = async (sessionId, action) => {
    const emergency = action === 'emergency-shutdown';
    if (emergency && !window.confirm('Emergency-shutdown this customer compute session?')) return;
    try {
      const path = emergency
        ? `/api/compute/nexus/owner/computers/${encodeURIComponent(sessionId)}/emergency-shutdown`
        : `/api/compute/nexus/owner/computers/${encodeURIComponent(sessionId)}/suspend`;
      await apiFetch(path, {
        method: 'POST',
        body: emergency ? { reason: 'Owner emergency shutdown from compute command center' } : {},
      });
      toast.success(`Owner ${action} completed`);
      reloadAll();
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <LifecycleShell title="Owner Compute Command" icon={ShieldCheck} subtitle="Aggregate operational monitoring and owner-only compute controls. This surface intentionally excludes private screens, workspace file contents, credential values and provider computer identifiers.">
      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Active computers" value={overview?.activeComputers?.total ?? '—'} hint={`${overview?.activeComputingCustomers ?? 0} customers`} />
        <Stat label="Unreconciled" value={overview?.abnormalities?.unreconciledReservations ?? '—'} hint="reservations needing reconciliation" tone="text-amber-300" />
        <Stat label="Expired leases" value={overview?.abnormalities?.expiredActiveLeases ?? '—'} hint="runtime recovery signal" tone="text-amber-300" />
        <Stat label="Failed jobs 24h" value={overview?.abnormalities?.failedJobs24h ?? '—'} hint="runtime jobs" tone="text-rose-300" />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Owner compute overview" action={<button type="button" className={btn} onClick={reloadAll}>Refresh</button>}>
          <DataStatus state={overviewState}><JsonBlock value={overview} /></DataStatus>
        </Card>
        <Card title="Compute sessions">
          <DataStatus state={computersState}><OwnerComputerRows rows={computers} onAction={computerAction} /></DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Global compute spending limit"
          description="Owner-controlled global provider exposure cap in exact micro-dollars."
          initialValues={{ scopeKey: 'e2b', window: 'monthly', active: true }}
          fields={[
            { name: 'scopeKey', label: 'Scope key (provider ID)', required: true, hint: 'Use the exact provider ID enforced by the reservation engine, currently e2b.' },
            { name: 'limitMicros', label: 'Limit micros', type: 'number', required: true },
            { name: 'window', label: 'Window', type: 'select', options: ['monthly', 'total'] },
            { name: 'active', label: 'Active', type: 'checkbox' },
          ]}
          submitLabel="Save global limit"
          confirm="Apply this global compute spending limit?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/owner/global-spending-limit', { method: 'PUT', body: payload }); reloadAll(); return result; }}
        />

        <ActionForm
          title="Provider maintenance mode"
          description="Blocks new paid compute creation while preserving existing evidence and recovery workflows."
          initialValues={{ enabled: true, providerId: 'e2b' }}
          fields={[
            { name: 'enabled', label: 'Maintenance enabled', type: 'checkbox' },
            { name: 'providerId', label: 'Provider ID' },
            { name: 'reason', label: 'Reason', required: true },
          ]}
          submitLabel="Save maintenance state"
          confirm="Change provider maintenance mode?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/owner/provider-maintenance', { method: 'PUT', body: payload }); reloadAll(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Customer compute restriction"
          description="Restricts compute access for a customer without exposing or modifying private workspace content."
          initialValues={{ status: 'restricted', spendBlocked: false }}
          fields={[
            { name: 'targetUserId', label: 'Target user ID', type: 'number', required: true },
            { name: 'status', label: 'Status', type: 'select', options: ['active', 'restricted', 'suspended'] },
            { name: 'concurrentComputerLimit', label: 'Concurrent computer limit', type: 'number' },
            { name: 'spendBlocked', label: 'Spend blocked', type: 'checkbox' },
            { name: 'reason', label: 'Reason', required: true },
          ]}
          submitLabel="Save restriction"
          confirm="Apply this customer compute restriction?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/owner/account-restriction', { method: 'PUT', body: payload }); reloadAll(); return result; }}
        />

        <ActionForm
          title="Verified provider rate card"
          description="Registers immutable versioned provider pricing evidence. Compute remains unavailable until activation requirements are satisfied."
          initialValues={{ providerId: 'e2b', profileKey: 'standard_business_operations', rateCardVersion: `owner-${new Date().toISOString().slice(0, 10)}`, effectiveFrom: new Date().toISOString() }}
          fields={[
            { name: 'providerId', label: 'Provider ID', required: true },
            { name: 'profileKey', label: 'Profile', type: 'select', required: true, options: PROFILE_OPTIONS },
            { name: 'rateCardVersion', label: 'Rate card version', required: true },
            { name: 'microsPerHour', label: 'Micros per hour', type: 'number', required: true },
            { name: 'effectiveFrom', label: 'Effective from ISO timestamp', required: true },
            { name: 'source', label: 'Verification source' },
            { name: 'resourceSpec', label: 'Resource spec JSON', type: 'json' },
            { name: 'verificationEvidence', label: 'Verification evidence JSON', type: 'json' },
          ]}
          submitLabel="Register rate card"
          confirm="Register this owner-verified immutable rate card?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/owner/provider-rate-cards', { method: 'POST', body: payload }); reloadAll(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Compute profile configuration"
          description="Adjusts inactive catalog templates. Activation remains blocked until provider support, rates, commercial authorization and network isolation are verified."
          initialValues={{ profileKey: 'standard_business_operations', enabled: true }}
          fields={[
            { name: 'profileKey', label: 'Profile', type: 'select', required: true, options: PROFILE_OPTIONS },
            { name: 'maxRuntimeSeconds', label: 'Maximum runtime seconds', type: 'number' },
            { name: 'resourceOverrides', label: 'Resource overrides JSON', type: 'json' },
            { name: 'enabled', label: 'Enabled', type: 'checkbox' },
            { name: 'notes', label: 'Notes' },
          ]}
          submitLabel="Save profile configuration"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/owner/profile-config', { method: 'PUT', body: payload }); profilesState.reload(); return result; }}
        />

        <ActionForm
          title="OMEGA compute budget"
          description="Authorizes separate owner engineering budget for task-based OMEGA compute. This never debits customer compute credits."
          initialValues={{}}
          fields={[
            { name: 'targetUserId', label: 'Target user ID (optional)', type: 'number' },
            { name: 'budgetMicros', label: 'Budget micros', type: 'number', required: true },
            { name: 'reason', label: 'Reason', required: true },
          ]}
          submitLabel="Authorize OMEGA budget"
          confirm="Authorize this separate owner engineering compute budget?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/nexus/owner/omega-compute-budget', { method: 'POST', body: payload }); reloadAll(); return result; }}
        />
      </div>

      <ActionForm
        title="Resolve reconciliation manually"
        description="Owner-only settlement path for provider-actual usage when automated provider retrieval is unavailable. Requires explicit evidence; missing provider computers require terminal-state attestation."
        initialValues={{ ownerAbsorbExcess: false, providerComputerTerminated: false, idempotencyKey: key('manual-reconciliation') }}
        resetOnChange={{
          reservationId: {
            providerActualAmountMicros: undefined,
            usageStartedAt: undefined,
            usageEndedAt: undefined,
            ownerAbsorbExcess: false,
            providerComputerTerminated: false,
            evidenceReference: undefined,
            reason: undefined,
            evidence: undefined,
          },
        }}
        fields={[
          { name: 'reservationId', label: 'Reservation ID', required: true },
          { name: 'providerActualAmountMicros', label: 'Provider actual micros', required: true },
          { name: 'usageStartedAt', label: 'Usage started ISO timestamp', required: true },
          { name: 'usageEndedAt', label: 'Usage ended ISO timestamp', required: true },
          { name: 'ownerAbsorbExcess', label: 'Owner absorbs unbilled excess', type: 'checkbox' },
          { name: 'providerComputerTerminated', label: 'I explicitly verify the provider computer terminated or never existed', type: 'checkbox' },
          { name: 'evidenceReference', label: 'Evidence reference', required: true },
          { name: 'reason', label: 'Reason', required: true },
          { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          { name: 'evidence', label: 'Evidence JSON', type: 'json', hint: 'Optional additional owner-verified provider evidence; the termination checkbox is never prefilled.' },
        ]}
        submitLabel="Resolve reconciliation"
        confirm="Apply this immutable manual financial reconciliation?"
        onSubmit={async (payload) => {
          const { reservationId, providerComputerTerminated, evidence, ...body } = payload;
          const evidenceJson = { ...(evidence ?? {}) };
          if (providerComputerTerminated) {
            evidenceJson.providerComputerTerminated = true;
            evidenceJson.providerComputerState = evidenceJson.providerComputerState ?? 'terminated';
          }
          const result = await apiFetch(`/api/compute/nexus/owner/reconciliation/${encodeURIComponent(reservationId)}/resolve`, {
            method: 'POST',
            body: { ...body, ...(Object.keys(evidenceJson).length ? { evidence: evidenceJson } : {}) },
          });
          reloadAll();
          return result;
        }}
      />

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Global emergency spend block"
          description="Owner emergency control for all new compute spending. This does not alter immutable financial evidence."
          initialValues={{ blocked: true }}
          fields={[{ name: 'blocked', label: 'Block all new compute spending', type: 'checkbox' }]}
          submitLabel="Apply global emergency state"
          confirm="Apply the global compute emergency spend state?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/credits/global-emergency-spend-block', { method: 'POST', body: payload }); reloadAll(); return result; }}
        />

        <ActionForm
          title="Compute credit correction"
          description="Creates an owner-reviewed compensating immutable ledger correction. Existing ledger rows are never mutated."
          initialValues={{ direction: 'credit', idempotencyKey: key('compute-correction') }}
          fields={[
            { name: 'customerUserId', label: 'Customer user ID', type: 'number', required: true },
            { name: 'correctionOfEntryId', label: 'Corrects ledger entry ID', required: true },
            { name: 'amountMicros', label: 'Amount micros', type: 'number', required: true },
            { name: 'direction', label: 'Direction', type: 'select', required: true, options: ['credit', 'debit'] },
            { name: 'reason', label: 'Reason', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Record correction"
          confirm="Record this immutable compensating compute-credit correction?"
          onSubmit={async (payload) => { const result = await apiFetch('/api/compute/credits/corrections', { method: 'POST', body: payload }); ownerReportState.reload(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Attempt compute profile activation"
          description="Activation intentionally fails closed while provider support, rate evidence, commercial authorization or network isolation remain unverified."
          initialValues={{ profileKey: 'standard_business_operations' }}
          fields={[{ name: 'profileKey', label: 'Profile', type: 'select', required: true, options: PROFILE_OPTIONS }]}
          submitLabel="Check activation eligibility"
          onSubmit={(payload) => apiFetch('/api/compute/nexus/owner/profile-activation', { method: 'POST', body: payload })}
        />

        <Card title="Exact owner compute financial report">
          <DataStatus state={ownerReportState}><JsonBlock value={ownerReportState.data} /></DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Compute profile catalog">
          <DataStatus state={profilesState}><JsonBlock value={profilesState.data} /></DataStatus>
        </Card>
        <Card title="Redacted owner audit review">
          <DataStatus state={auditState}><JsonBlock value={auditState.data} /></DataStatus>
        </Card>
      </div>

      <Card title="Owner monitoring boundary">
        <div className="grid gap-3 md:grid-cols-4">
          <KeyValue label="Private screens" value={<StateBadge>not included</StateBadge>} />
          <KeyValue label="Workspace file contents" value={<StateBadge>not included</StateBadge>} />
          <KeyValue label="Credential values" value={<StateBadge>not included</StateBadge>} />
          <KeyValue label="Monitoring basis" value="aggregate metadata only" />
        </div>
      </Card>
    </LifecycleShell>
  );
}
