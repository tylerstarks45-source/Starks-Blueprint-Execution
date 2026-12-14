import React, { useMemo } from 'react';
import { ClipboardList } from 'lucide-react';
import { Card } from '@/components/empire/ui.jsx';
import {
  ActionForm,
  JsonBlock,
  KeyValue,
  LifecycleShell,
  StateBadge,
  apiFetch,
  asArray,
  fmtCents,
  fmtDate,
  useBusinesses,
} from '@/lib/lifecycle.jsx';

const key = (prefix) => `${prefix}-${crypto.randomUUID()}`;

export default function OperationsPage() {
  const businessesState = useBusinesses();
  const businessOptions = useMemo(() => businessesState.businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })), [businessesState.businesses]);
  const defaultInvoiceDueAt = useMemo(() => new Date(Date.now() + 7 * 86400000).toISOString(), []);
  const defaultServiceStartAt = useMemo(() => new Date().toISOString(), []);

  return (
    <LifecycleShell title="Operations" icon={ClipboardList} subtitle="Customer service delivery, consent, contracts, invoices, tasks, leases, crash recovery, side-effect resolution and support operations. Unsafe externally uncertain work requires owner resolution before retry.">
      <div className="mb-4"><StateBadge>integer cents</StateBadge> <StateBadge>owner approval linkage</StateBadge> <StateBadge>uncertain external result controls</StateBadge></div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create operations workflow"
          initialValues={{ idempotencyKey: key('workflow'), metadata: '{}' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'objective', label: 'Objective', type: 'textarea', required: true },
            { name: 'missionId', label: 'Mission ID', type: 'number' },
            { name: 'incomePlanId', label: 'Income plan ID', type: 'number' },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create workflow"
          onSubmit={async (payload) => apiFetch('/api/operations/workflows', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Inspect workflow detail"
          description="Shows objective/status/steps, linked mission/income plan, customers, contracts, invoices, service runs, tasks, side effects and tickets as returned by the backend."
          fields={[{ name: 'workflowId', label: 'Workflow ID', required: true }]}
          submitLabel="Load workflow detail"
          onSubmit={async ({ workflowId }) => apiFetch(`/api/operations/workflows/${encodeURIComponent(workflowId)}`)}
          renderResult={(detail) => (
            <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
              <div className="grid gap-3 md:grid-cols-4">
                <KeyValue label="Workflow status" value={<StateBadge>{detail.workflow?.status}</StateBadge>} />
                <KeyValue label="Business" value={detail.workflow?.businessId} />
                <KeyValue label="Mission linkage" value={detail.workflow?.missionId ?? '—'} />
                <KeyValue label="Income plan linkage" value={detail.workflow?.incomePlanId ?? '—'} />
              </div>
              <p className="text-sm text-white/55">{detail.workflow?.objective}</p>
              <div className="grid gap-4 lg:grid-cols-2">
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Workflow steps</h4><div className="space-y-2">{asArray(detail, 'steps').map((row) => <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">#{row.stepOrder} {row.title ?? row.stepType} <StateBadge>{row.status}</StateBadge></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Customers and consent</h4><div className="space-y-2">{asArray(detail, 'customers').map((row) => <div key={row.customerId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.name} · {row.email}</span><StateBadge>{row.consentStatus}</StateBadge></div><div className="mt-1 flex flex-wrap gap-1">{asArray(row, 'consentPermissions').map((permission) => <StateBadge key={permission}>{permission}</StateBadge>)}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Contracts and invoices</h4><div className="space-y-2">{asArray(detail, 'contracts').map((row) => <div key={row.contractId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.title}</span><StateBadge>{row.status}</StateBadge></div><div>{fmtCents(row.totalCents, row.currency)} · {row.contractId}</div></div>)}{asArray(detail, 'invoices').map((row) => <div key={row.invoiceId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>Invoice {row.invoiceNumber}</span><StateBadge>{row.status}</StateBadge></div><div>{fmtCents(row.amountCents, row.currency)} · due {fmtDate(row.dueAt)}{row.paymentReference ? ` · ${row.paymentReference}` : ''}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Service runs and task leases</h4><div className="space-y-2">{asArray(detail, 'serviceRuns').map((row) => <div key={row.runId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>Run {row.runId}</span><StateBadge>{row.status}</StateBadge></div><div>worker {row.leaseWorker ?? '—'} · lease until {fmtDate(row.leaseUntil)} · occurrence {fmtDate(row.occurrenceAt)}</div></div>)}{asArray(detail, 'tasks').map((row) => <div key={row.taskId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.title}</span><StateBadge>{row.status}</StateBadge></div><div>role {row.role} · approval {row.ownerApprovalRequired ? 'required' : 'not required'} · approval linkage {row.approvalDbId ?? '—'}</div><div>worker {row.leaseWorker ?? '—'} · lease until {fmtDate(row.leaseUntil)}</div>{row.payload?.sideEffect || row.sideEffect ? <div className="mt-1 text-amber-300/80">side effect evidence present; inspect raw JSON before retry</div> : null}</div>)}</div></div>
                <div>
                  <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">External side effects</h4>
                  <div className="space-y-2">
                    {asArray(detail, 'sideEffects').map((row) => (
                      <div key={row.effectId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                        <div className="flex justify-between gap-2"><span>{row.effectType} · {row.effectId}</span><StateBadge>{row.status}</StateBadge></div>
                        <div className="mt-1">task {row.taskDbId ?? '—'} · service run {row.runDbId ?? '—'} · provider reference {row.providerReference ?? '—'}</div>
                        <div className="mt-1">started {fmtDate(row.startedAt)} · finished {fmtDate(row.finishedAt)}</div>
                        {row.status === 'uncertain' ? <div className="mt-1 text-amber-300">Uncertain external result — owner resolution is required before completing or retrying this work.</div> : null}
                        {row.error ? <div className="mt-1 text-rose-300">{row.error}</div> : null}
                      </div>
                    ))}
                    {!asArray(detail, 'sideEffects').length ? <p className="text-xs text-white/40">No externally uncertain side effects recorded for this workflow.</p> : null}
                  </div>
                </div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Support tickets</h4><div className="space-y-2">{asArray(detail, 'supportTickets').map((row) => <div key={row.ticketId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.subject}</span><StateBadge>{row.status}</StateBadge></div><div>priority {row.priority} · customer {row.customerDbId} · service run linkage {row.serviceRunDbId ?? '—'}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Recent workflow events</h4><div className="space-y-2">{asArray(detail, 'events').slice(-12).reverse().map((row) => <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.eventType}</span><span>{fmtDate(row.occurredAt)}</span></div></div>)}</div></div>
              </div>
              <details><summary className="cursor-pointer text-xs text-cyan-300">Raw workflow detail JSON</summary><JsonBlock value={detail} /></details>
            </div>
          )}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create customer"
          initialValues={{ metadata: '{}' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'workflowId', label: 'Workflow ID' },
            { name: 'email', label: 'Email', type: 'email', required: true },
            { name: 'name', label: 'Name', required: true },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
          ]}
          submitLabel="Create customer"
          onSubmit={async (payload) => apiFetch('/api/operations/customers', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Grant or withdraw granular consent"
          description="Consent is granular across service delivery, contracts, invoices, support and operations updates."
          initialValues={{ action: 'grant', permissions: '["service_delivery"]' }}
          fields={[
            { name: 'customerId', label: 'Customer ID', required: true },
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['grant', 'withdraw'] },
            { name: 'permissions', label: 'Permissions JSON array', type: 'json', required: true, hint: 'service_delivery, contracts, invoices, support, operations_updates' },
            { name: 'note', label: 'Note' },
          ]}
          submitLabel="Update consent"
          confirm="Update this customer consent state?"
          onSubmit={async ({ customerId, ...payload }) => apiFetch(`/api/operations/customers/${encodeURIComponent(customerId)}/consent`, { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create / advance deal"
          initialValues={{ idempotencyKey: key('deal'), currency: 'USD', metadata: '{}', valueCents: 0, targetStage: 'qualified' }}
          fields={[
            { name: 'mode', label: 'Mode', type: 'select', required: true, options: ['create', 'advance'] },
            { name: 'businessId', label: 'Business', type: 'select', options: businessOptions },
            { name: 'customerId', label: 'Customer ID' },
            { name: 'workflowId', label: 'Workflow ID' },
            { name: 'dealId', label: 'Deal ID for advance' },
            { name: 'targetStage', label: 'Target stage', type: 'select', options: ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'] },
            { name: 'title', label: 'Title' },
            { name: 'valueCents', label: 'Value cents', type: 'number' },
            { name: 'currency', label: 'Currency' },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key' },
          ]}
          submitLabel="Apply deal action"
          onSubmit={async ({ mode, dealId, targetStage, ...payload }) => {
            if (mode === 'advance') {
              if (!dealId) throw new Error('dealId is required to advance a deal');
              return apiFetch(`/api/operations/deals/${encodeURIComponent(dealId)}/advance`, { method: 'POST', body: { targetStage } });
            }
            return apiFetch('/api/operations/deals', { method: 'POST', body: payload });
          }}
        />
        <ActionForm
          title="Create / transition contract"
          initialValues={{ idempotencyKey: key('contract'), currency: 'USD', terms: '{}', totalCents: 0, contractAction: 'send' }}
          fields={[
            { name: 'mode', label: 'Mode', type: 'select', required: true, options: ['create', 'transition'] },
            { name: 'businessId', label: 'Business', type: 'select', options: businessOptions },
            { name: 'customerId', label: 'Customer ID' },
            { name: 'dealId', label: 'Deal ID' },
            { name: 'workflowId', label: 'Workflow ID' },
            { name: 'contractId', label: 'Contract ID for transition' },
            { name: 'contractAction', label: 'Contract action', type: 'select', options: ['send', 'accept', 'cancel'] },
            { name: 'title', label: 'Title' },
            { name: 'totalCents', label: 'Total cents', type: 'number' },
            { name: 'currency', label: 'Currency' },
            { name: 'terms', label: 'Terms JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key' },
          ]}
          submitLabel="Apply contract action"
          confirm="Apply this contract lifecycle action?"
          onSubmit={async ({ mode, contractId, contractAction, ...payload }) => {
            if (mode === 'transition') {
              if (!contractId) throw new Error('contractId is required for transition');
              return apiFetch(`/api/operations/contracts/${encodeURIComponent(contractId)}/${contractAction}`, { method: 'POST' });
            }
            return apiFetch('/api/operations/contracts', { method: 'POST', body: payload });
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create invoice"
          initialValues={{ currency: 'USD', metadata: '{}', amountCents: 0, dueAt: defaultInvoiceDueAt }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'contractId', label: 'Contract ID', required: true },
            { name: 'invoiceNumber', label: 'Invoice number', required: true },
            { name: 'amountCents', label: 'Amount cents', type: 'number', required: true },
            { name: 'currency', label: 'Currency' },
            { name: 'dueAt', label: 'Due at ISO timestamp', required: true },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
          ]}
          submitLabel="Create invoice"
          onSubmit={async (payload) => apiFetch('/api/operations/invoices', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Send / void / record invoice payment"
          initialValues={{ invoiceAction: 'send', currency: 'USD', amountCents: 0 }}
          fields={[
            { name: 'invoiceId', label: 'Invoice ID', required: true },
            { name: 'invoiceAction', label: 'Action', type: 'select', required: true, options: ['send', 'void', 'record-payment'] },
            { name: 'amountCents', label: 'Payment amount cents', type: 'number' },
            { name: 'currency', label: 'Currency' },
            { name: 'paymentReference', label: 'Payment reference' },
            { name: 'occurredAt', label: 'Payment occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
          ]}
          submitLabel="Apply invoice action"
          confirm="Apply this invoice action?"
          onSubmit={async ({ invoiceId, invoiceAction, amountCents, currency, paymentReference, occurredAt }) => {
            const body = invoiceAction === 'record-payment' ? { amountCents, currency, paymentReference, occurredAt } : undefined;
            return apiFetch(`/api/operations/invoices/${encodeURIComponent(invoiceId)}/${invoiceAction}`, { method: 'POST', body });
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create service plan"
          initialValues={{ idempotencyKey: key('service-plan'), metadata: '{}', cadence: 'one_time', startAt: defaultServiceStartAt }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'contractId', label: 'Contract ID', required: true },
            { name: 'deliverable', label: 'Deliverable', type: 'textarea', required: true },
            { name: 'cadence', label: 'Cadence', type: 'select', required: true, options: ['one_time', 'weekly', 'monthly'] },
            { name: 'employeeRole', label: 'Employee role' },
            { name: 'startAt', label: 'Start at ISO timestamp', required: true },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create service plan"
          onSubmit={async (payload) => apiFetch('/api/operations/service-plans', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Claim / complete service run"
          initialValues={{ runAction: 'claim', leaseSeconds: 900, result: '{}' }}
          fields={[
            { name: 'runId', label: 'Service run ID', required: true },
            { name: 'runAction', label: 'Action', type: 'select', required: true, options: ['claim', 'complete'] },
            { name: 'workerId', label: 'Worker ID', required: true },
            { name: 'leaseSeconds', label: 'Lease seconds', type: 'number' },
            { name: 'deliverableSummary', label: 'Deliverable summary', type: 'textarea' },
            { name: 'result', label: 'Result JSON', type: 'json' },
          ]}
          submitLabel="Apply service-run action"
          onSubmit={async ({ runId, runAction, workerId, leaseSeconds, deliverableSummary, result }) => {
            const body = runAction === 'claim' ? { workerId, leaseSeconds } : { workerId, deliverableSummary, result };
            return apiFetch(`/api/operations/service-runs/${encodeURIComponent(runId)}/${runAction}`, { method: 'POST', body });
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create operations task"
          description="Owner approval-required tasks remain linked to the approval system; approved tasks are queued by the backend."
          initialValues={{ idempotencyKey: key('task'), payload: '{}', ownerApprovalRequired: false }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'workflowId', label: 'Workflow ID' },
            { name: 'role', label: 'Role', required: true },
            { name: 'title', label: 'Title', required: true },
            { name: 'instructions', label: 'Instructions', type: 'textarea', required: true },
            { name: 'ownerApprovalRequired', label: 'Owner approval required', type: 'checkbox' },
            { name: 'payload', label: 'Payload JSON', type: 'json' },
            { name: 'sideEffect', label: 'Side effect JSON', type: 'json', placeholder: '{"effectKey":"unique-key","effectType":"external_delivery"}' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create task"
          onSubmit={async (payload) => apiFetch('/api/operations/tasks', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Control operations task"
          initialValues={{ taskAction: 'claim', leaseSeconds: 900, result: '{}' }}
          fields={[
            { name: 'taskId', label: 'Task ID', required: true },
            { name: 'taskAction', label: 'Action', type: 'select', required: true, options: ['sync-approval', 'pause', 'resume', 'claim', 'start-side-effect', 'complete'] },
            { name: 'workerId', label: 'Worker ID' },
            { name: 'leaseSeconds', label: 'Lease seconds', type: 'number' },
            { name: 'result', label: 'Result JSON', type: 'json' },
          ]}
          submitLabel="Apply task action"
          confirm="Apply this operations task action?"
          onSubmit={async ({ taskId, taskAction, workerId, leaseSeconds, result }) => {
            let body;
            if (taskAction === 'claim' || taskAction === 'start-side-effect') body = { workerId, leaseSeconds };
            if (taskAction === 'complete') body = { workerId, result };
            return apiFetch(`/api/operations/tasks/${encodeURIComponent(taskId)}/${taskAction}`, { method: 'POST', body });
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <ActionForm
          title="Recover expired work"
          description="Backend recovery reopens expired leases safely instead of silently duplicating side effects."
          fields={[{ name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions }]}
          submitLabel="Run recovery"
          confirm="Recover expired operations work for this business?"
          onSubmit={async (payload) => apiFetch('/api/operations/recover', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Resolve uncertain side effect"
          description="Externally uncertain side effects require owner resolution: done, retry or failed."
          initialValues={{ resolution: 'done' }}
          fields={[
            { name: 'effectId', label: 'Side-effect ID', required: true },
            { name: 'resolution', label: 'Resolution', type: 'select', required: true, options: ['done', 'retry', 'failed'] },
            { name: 'note', label: 'Note', type: 'textarea', required: true },
            { name: 'providerReference', label: 'Provider reference' },
          ]}
          submitLabel="Resolve side effect"
          confirm="Resolve this uncertain external side effect?"
          onSubmit={async ({ effectId, ...payload }) => apiFetch(`/api/operations/side-effects/${encodeURIComponent(effectId)}/resolve`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Create / transition support ticket"
          initialValues={{ mode: 'create', idempotencyKey: key('ticket'), priority: 'normal', ticketStatus: 'in_progress' }}
          fields={[
            { name: 'mode', label: 'Mode', type: 'select', required: true, options: ['create', 'transition'] },
            { name: 'businessId', label: 'Business', type: 'select', options: businessOptions },
            { name: 'customerId', label: 'Customer ID' },
            { name: 'workflowId', label: 'Workflow ID' },
            { name: 'serviceRunId', label: 'Service run ID' },
            { name: 'ticketId', label: 'Ticket ID for transition' },
            { name: 'ticketStatus', label: 'New status', type: 'select', options: ['in_progress', 'waiting_customer', 'resolved', 'closed'] },
            { name: 'resolution', label: 'Resolution' },
            { name: 'subject', label: 'Subject' },
            { name: 'description', label: 'Description', type: 'textarea' },
            { name: 'priority', label: 'Priority', type: 'select', options: ['low', 'normal', 'high', 'urgent'] },
            { name: 'idempotencyKey', label: 'Idempotency key' },
          ]}
          submitLabel="Apply support action"
          onSubmit={async ({ mode, ticketId, ticketStatus, resolution, ...payload }) => {
            if (mode === 'transition') {
              if (!ticketId) throw new Error('ticketId is required for transition');
              return apiFetch(`/api/operations/support-tickets/${encodeURIComponent(ticketId)}/transition`, { method: 'POST', body: { status: ticketStatus, resolution } });
            }
            return apiFetch('/api/operations/support-tickets', { method: 'POST', body: payload });
          }}
        />
      </div>

      <Card>
        <p className="text-sm text-white/50">Workflow inspection returns authoritative server JSON. List endpoints are not part of the current operations API, so server-issued IDs are required for detail and control operations.</p>
      </Card>
    </LifecycleShell>
  );
}
