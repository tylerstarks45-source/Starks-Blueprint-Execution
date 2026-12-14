import React, { useMemo } from 'react';
import { BrainCircuit } from 'lucide-react';
import { Card } from '@/components/empire/ui.jsx';
import {
  ActionForm,
  JsonBlock,
  KeyValue,
  LifecycleShell,
  StateBadge,
  apiFetch,
  asArray,
  fmtDate,
  useBusinesses,
} from '@/lib/lifecycle.jsx';

const key = (prefix) => `${prefix}-${crypto.randomUUID()}`;

export default function LearningPage() {
  const businessesState = useBusinesses();
  const businessOptions = useMemo(() => businessesState.businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })), [businessesState.businesses]);

  return (
    <LifecycleShell title="Learning" icon={BrainCircuit} subtitle="ASH learning packages, versioned procedures, exact-version evaluation and activation, rollback, decisions, execution and recurring research cadence. Procedure coverage is deterministic evidence, not live outcome proof.">
      <div className="mb-4"><StateBadge>exact-version activation</StateBadge> <StateBadge>privacy rejection blocks learning</StateBadge> <StateBadge>not live outcome proof</StateBadge></div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Compile learning package"
          initialValues={{ idempotencyKey: key('compile'), packageType: 'procedural' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'workflowId', label: 'Workflow ID', required: true },
            { name: 'name', label: 'Package name', required: true },
            { name: 'packageType', label: 'Package type', type: 'select', options: ['procedural', 'capability'] },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Compile package"
          onSubmit={async (payload) => apiFetch('/api/learning/packages/compile', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Inspect learning package"
          description="Shows active version, version history, required steps, capabilities, evidence refs, evaluation outcomes and research evidence exactly as returned by the backend."
          fields={[{ name: 'packageId', label: 'Package ID', required: true }]}
          submitLabel="Load package detail"
          onSubmit={async ({ packageId }) => apiFetch(`/api/learning/packages/${encodeURIComponent(packageId)}`)}
          renderResult={(detail) => (
            <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
              <div className="grid gap-3 md:grid-cols-4">
                <KeyValue label="Package" value={detail.package?.name} />
                <KeyValue label="Status" value={<StateBadge>{detail.package?.status}</StateBadge>} />
                <KeyValue label="Active version" value={detail.package?.activeVersion || 'none active'} />
                <KeyValue label="Latest version" value={detail.package?.latestVersion} />
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Version history and required steps</h4><div className="space-y-2">{asArray(detail, 'versions').map((row) => <div key={row.versionId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>v{row.version} · {row.versionId}</span><StateBadge>{row.status}{row.version === detail.package?.activeVersion ? ' · active' : ''}</StateBadge></div><div>compile hash {row.compileHash}</div><div className="mt-1 flex flex-wrap gap-1">{asArray(row, 'procedureSteps').map((step) => <StateBadge key={step.key}>{step.key}{step.required === false ? ' optional' : ''}</StateBadge>)}</div><div className="mt-1">capabilities: {Object.keys(row.capabilityManifest ?? {}).join(', ') || '—'} · evidence refs {asArray(row, 'evidenceRefs').length}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Evaluations: baseline versus reuse</h4><div className="space-y-2">{asArray(detail, 'evaluations').map((row) => <div key={row.evaluationId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.scenarioKey}</span><StateBadge>{row.verdict}</StateBadge></div><div>missing-step reduction {row.missingStepReductionPercent}% · failed-step reduction {row.failedStepReductionPercent}%</div><div>baseline coverage: {JSON.stringify(row.baselineMetrics ?? {})}</div><div>reuse coverage: {JSON.stringify(row.reuseMetrics ?? {})}</div><div>{fmtDate(row.createdAt)}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Decisions</h4><div className="space-y-2">{asArray(detail, 'decisions').slice(0, 8).map((row) => <div key={row.decisionId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.decisionType}</span><span>{fmtDate(row.createdAt)}</span></div><div>{row.subject}</div><div>citations {asArray(row, 'citations').length}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Learning events / privacy evidence</h4><div className="space-y-2">{asArray(detail, 'events').slice(0, 12).map((row) => <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.eventType}</span><span>{fmtDate(row.createdAt)}</span></div><div>{row.summary ?? row.error ?? ''}</div></div>)}</div></div>
              </div>
              <details><summary className="cursor-pointer text-xs text-cyan-300">Raw package detail JSON</summary><JsonBlock value={detail} /></details>
            </div>
          )}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create package version"
          description="Steps use stable keys. Backend evaluation distinguishes baseline versus reuse procedural coverage."
          initialValues={{ idempotencyKey: key('version'), addSteps: '[]', removeStepKeys: '[]', breakStepKeys: '[]' }}
          fields={[
            { name: 'packageId', label: 'Package ID', required: true },
            { name: 'changeSummary', label: 'Change summary' },
            { name: 'addSteps', label: 'Steps to add JSON array', type: 'json', hint: 'Keys must be lowercase snake_case; each can include required, capability and evidenceRefs.' },
            { name: 'removeStepKeys', label: 'Step keys to remove JSON array', type: 'json' },
            { name: 'breakStepKeys', label: 'Step keys to mark broken JSON array', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create version"
          onSubmit={async ({ packageId, ...payload }) => apiFetch(`/api/learning/packages/${encodeURIComponent(packageId)}/versions`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Evaluate / activate exact version"
          description="Activation is allowed only after a passing evaluation for the same exact package version."
          initialValues={{ learningAction: 'evaluate', idempotencyKey: key('evaluation'), requiredStepKeys: '[]' }}
          fields={[
            { name: 'versionId', label: 'Version ID', required: true },
            { name: 'learningAction', label: 'Action', type: 'select', required: true, options: ['evaluate', 'activate'] },
            { name: 'scenarioKey', label: 'Scenario key for evaluation' },
            { name: 'requiredStepKeys', label: 'Required step keys JSON array', type: 'json' },
            { name: 'idempotencyKey', label: 'Evaluation idempotency key' },
          ]}
          submitLabel="Apply version action"
          confirm="Apply this learning version action?"
          onSubmit={async ({ versionId, learningAction, scenarioKey, requiredStepKeys, idempotencyKey }) => {
            if (learningAction === 'activate') return apiFetch(`/api/learning/package-versions/${encodeURIComponent(versionId)}/activate`, { method: 'POST' });
            const evaluationBody = { scenarioKey, idempotencyKey };
            if (Array.isArray(requiredStepKeys) && requiredStepKeys.length) evaluationBody.requiredStepKeys = requiredStepKeys;
            return apiFetch(`/api/learning/package-versions/${encodeURIComponent(versionId)}/evaluate`, { method: 'POST', body: evaluationBody });
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Rollback package"
          description="Rollback is explicit and records the reason and optional target version."
          initialValues={{ idempotencyKey: key('rollback') }}
          fields={[
            { name: 'packageId', label: 'Package ID', required: true },
            { name: 'targetVersion', label: 'Target version number', type: 'number' },
            { name: 'reason', label: 'Rollback reason', type: 'textarea', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Rollback package"
          confirm="Rollback this learning package?"
          onSubmit={async ({ packageId, ...payload }) => apiFetch(`/api/learning/packages/${encodeURIComponent(packageId)}/rollback`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Record decision"
          initialValues={{ idempotencyKey: key('decision'), context: '{}' }}
          fields={[
            { name: 'packageId', label: 'Package ID', required: true },
            { name: 'decisionType', label: 'Decision type', required: true },
            { name: 'subject', label: 'Subject', required: true },
            { name: 'context', label: 'Context JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Record decision"
          onSubmit={async ({ packageId, ...payload }) => apiFetch(`/api/learning/packages/${encodeURIComponent(packageId)}/decide`, { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Execute package"
          description="Creates governed operations work using learned procedure context. Owner approval requirements remain enforced."
          initialValues={{ idempotencyKey: key('execute-learning'), context: '{}', ownerApprovalRequired: false }}
          fields={[
            { name: 'packageId', label: 'Package ID', required: true },
            { name: 'workflowId', label: 'Workflow ID' },
            { name: 'role', label: 'Role' },
            { name: 'title', label: 'Title', required: true },
            { name: 'instructions', label: 'Instructions', type: 'textarea', required: true },
            { name: 'context', label: 'Context JSON', type: 'json' },
            { name: 'ownerApprovalRequired', label: 'Owner approval required', type: 'checkbox' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Execute package"
          onSubmit={async ({ packageId, ...payload }) => apiFetch(`/api/learning/packages/${encodeURIComponent(packageId)}/execute`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Create recurring research cycle"
          description="Recurring research has cadence, last-run and next-due state. Research is evidence gathering, not guaranteed performance."
          initialValues={{ idempotencyKey: key('research'), cadence: 'daily' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'topic', label: 'Research topic', type: 'textarea', required: true },
            { name: 'cadence', label: 'Cadence', type: 'select', required: true, options: ['daily', 'weekly', 'monthly'] },
            { name: 'startAt', label: 'Start at ISO timestamp' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create research cycle"
          onSubmit={async (payload) => apiFetch('/api/learning/research-cycles', { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Run due research cycles"
          description="Runs only cycles whose backend next-due state is due. Privacy rejections and provider failures remain visible in the returned evidence."
          fields={[{ name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions }]}
          submitLabel="Run due cycles"
          confirm="Run due research cycles for this business?"
          onSubmit={async (payload) => apiFetch('/api/learning/research-cycles/run-due', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Inspect recurring research state"
          description="Server-authoritative cadence, next-due, last-run and recent run failure evidence. Deterministic research is not live outcome proof."
          fields={[{ name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions }]}
          submitLabel="Load research state"
          onSubmit={async ({ businessId }) => apiFetch(`/api/learning/research-cycles?businessId=${encodeURIComponent(businessId)}`)}
          renderResult={(data) => (
            <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Recurring cycles</h4>
                <div className="space-y-2">
                  {asArray(data, 'cycles').map((row) => (
                    <div key={row.cycleId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                      <div className="flex justify-between gap-2"><span>{row.topic}</span><StateBadge>{row.status}</StateBadge></div>
                      <div className="mt-1">cadence {row.cadence} · next due {fmtDate(row.nextRunAt)} · last run {fmtDate(row.lastRunAt)}</div>
                      <div className="mt-1 break-all font-mono text-[11px] text-white/35">{row.cycleId}</div>
                    </div>
                  ))}
                  {!asArray(data, 'cycles').length ? <p className="text-xs text-white/40">No recurring research cycles for this business.</p> : null}
                </div>
              </div>
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Recent runs and failure evidence</h4>
                <div className="space-y-2">
                  {asArray(data, 'runs').map((row) => (
                    <div key={row.runId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                      <div className="flex justify-between gap-2"><span>{row.runId}</span><StateBadge>{row.status}</StateBadge></div>
                      <div className="mt-1">started {fmtDate(row.startedAt)} · completed {fmtDate(row.completedAt)}</div>
                      {row.error ? <div className="mt-1 text-rose-300">{row.error}</div> : null}
                      {asArray(row, 'findings').length ? <div className="mt-1">{asArray(row, 'findings').join(' ')}</div> : null}
                      {row.failureAnalysis && Object.keys(row.failureAnalysis).length ? <details className="mt-1"><summary className="cursor-pointer text-cyan-300">Failure analysis</summary><JsonBlock value={row.failureAnalysis} /></details> : null}
                    </div>
                  ))}
                  {!asArray(data, 'runs').length ? <p className="text-xs text-white/40">No research runs recorded yet.</p> : null}
                </div>
              </div>
              <details><summary className="cursor-pointer text-xs text-cyan-300">Raw research state JSON</summary><JsonBlock value={data} /></details>
            </div>
          )}
        />
      </div>

      <Card>
        <p className="text-sm text-white/50">Package detail responses expose the server-authoritative active version/history. Use exact server IDs from compile responses or detail JSON for version evaluation and activation.</p>
      </Card>
    </LifecycleShell>
  );
}
