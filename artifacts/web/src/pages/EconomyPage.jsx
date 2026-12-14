import React, { useMemo, useState } from 'react';
import { PiggyBank } from 'lucide-react';
import { Card, ErrorBox, Field, Stat, input } from '@/components/empire/ui.jsx';
import {
  ActionForm,
  DataStatus,
  JsonBlock,
  KeyValue,
  LifecycleShell,
  StateBadge,
  apiFetch,
  asArray,
  fmtCents,
  useApi,
  useBusinesses,
} from '@/lib/lifecycle.jsx';

const key = (prefix) => `${prefix}-${crypto.randomUUID()}`;

export default function EconomyPage() {
  const businessesState = useBusinesses();
  const businesses = businessesState.businesses;
  const [businessId, setBusinessId] = useState('');
  const [currency, setCurrency] = useState('USD');
  const selectedBusinessId = businessId || businesses[0]?.id || '';
  const query = selectedBusinessId && currency ? `?currency=${encodeURIComponent(currency)}` : '';
  const overviewState = useApi(selectedBusinessId && currency ? `/api/economy/businesses/${selectedBusinessId}/overview${query}` : null, [selectedBusinessId, currency]);
  const profitabilityState = useApi(selectedBusinessId && currency ? `/api/economy/businesses/${selectedBusinessId}/profitability${query}` : null, [selectedBusinessId, currency]);
  const sustainabilityState = useApi(selectedBusinessId && currency ? `/api/economy/businesses/${selectedBusinessId}/cost-sustainability${query}` : null, [selectedBusinessId, currency]);
  const portfolioState = useApi(currency ? `/api/economy/portfolio?currency=${encodeURIComponent(currency)}` : null, [currency]);
  const overview = overviewState.data;
  const metrics = overview?.metrics ?? profitabilityState.data?.metrics;
  const wallets = asArray(overview, 'wallets');
  const portfolio = asArray(portfolioState.data, 'businesses');
  const reload = () => { overviewState.reload(); profitabilityState.reload(); sustainabilityState.reload(); portfolioState.reload(); };
  const businessOptions = useMemo(() => businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })), [businesses]);

  return (
    <LifecycleShell title="Economy" icon={PiggyBank} subtitle="Simulation-only treasury, exact-cent cost measurement and portfolio intelligence. No wallet control here transfers real money or creates financial custody.">
      <Card title="Business and currency scope">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Business">
            <select className={input} value={selectedBusinessId} onChange={(e) => setBusinessId(e.target.value)}>
              {!businesses.length && <option value="">No businesses available</option>}
              {businessOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </Field>
          <Field label="Currency" hint="Exact ISO-style currency. Values are never mixed silently.">
            <input className={input} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))} />
          </Field>
          <div className="flex items-end"><StateBadge>simulation-only treasury</StateBadge></div>
        </div>
        {businessesState.error && <ErrorBox>{businessesState.error.message}</ErrorBox>}
      </Card>

      <div className="grid gap-3 md:grid-cols-4">
        <Stat label="Net revenue" value={fmtCents(metrics?.netRevenueCents, metrics?.currency ?? currency)} hint="simulated ledger receipt total" />
        <Stat label="Net profit" value={fmtCents(metrics?.netProfitCents, metrics?.currency ?? currency)} hint={`margin ${metrics?.profitMarginPercent ?? '—'}%`} />
        <Stat label="CAC" value={fmtCents(metrics?.cacCents, metrics?.currency ?? currency)} hint={`conversion ${metrics?.conversionRatePercent ?? '—'}%`} />
        <Stat label="Retention" value={metrics?.retentionRatePercent == null ? '—' : `${metrics.retentionRatePercent}%`} hint="measured events only" />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Wallets and reservations">
          <DataStatus state={overviewState} empty="No wallets or overview data for this business/currency.">
            <div className="space-y-2">
              {wallets.map((wallet) => (
                <div key={wallet.walletId} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold text-white">{wallet.name}</span><StateBadge>{wallet.status}</StateBadge></div>
                  <div className="mt-2 grid gap-2 text-xs text-white/55 md:grid-cols-4">
                    <span>Cash {fmtCents(wallet.cashCents, wallet.currency)}</span>
                    <span>Reserved {fmtCents(wallet.reservedCents, wallet.currency)}</span>
                    <span>Available {fmtCents(wallet.availableCents, wallet.currency)}</span>
                    <span>Liabilities {fmtCents(wallet.liabilityCents, wallet.currency)}</span>
                  </div>
                  <div className="mt-1 break-all text-[11px] text-white/35">{wallet.walletId}</div>
                </div>
              ))}
              {!wallets.length && <p className="text-sm text-white/45">No wallets in this currency yet.</p>}
            </div>
          </DataStatus>
        </Card>

        <Card title="Cost sustainability evidence">
          <DataStatus state={sustainabilityState} empty="No cost intelligence returned.">
            <JsonBlock value={sustainabilityState.data?.intelligence} />
          </DataStatus>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <ActionForm
          title="Create simulation wallet"
          initialValues={{ idempotencyKey: key('wallet'), currency }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'name', label: 'Wallet name', required: true },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create wallet"
          onSubmit={async (payload) => { const result = await apiFetch('/api/economy/wallets', { method: 'POST', body: payload }); reload(); return result; }}
        />
        <ActionForm
          title="Record ledger entry"
          description="Exact integer cents only. Category semantics are enforced by the backend; costs generally use positive amountCents with negative cashImpactCents."
          initialValues={{ idempotencyKey: key('ledger'), currency, amountCents: 0, cashImpactCents: 0, liabilityImpactCents: 0 }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'walletId', label: 'Wallet public ID' },
            { name: 'category', label: 'Category', type: 'select', required: true, options: ['receipt', 'refund', 'fee', 'expense', 'acquisition_spend', 'ai_cost', 'infrastructure_cost', 'sustainability_cost', 'liability', 'liability_payment', 'cash_adjustment', 'simulated_allocation', 'reversal'] },
            { name: 'amountCents', label: 'Amount cents', type: 'number', required: true },
            { name: 'cashImpactCents', label: 'Cash impact cents', type: 'number', required: true },
            { name: 'liabilityImpactCents', label: 'Liability impact cents', type: 'number' },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'attribution', label: 'Attribution JSON', type: 'json', placeholder: '{"channel":"manual"}' },
            { name: 'occurredAt', label: 'Occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Record entry"
          onSubmit={async (payload) => { const result = await apiFetch('/api/economy/ledger-entries', { method: 'POST', body: payload }); reload(); return result; }}
        />
        <ActionForm
          title="Record measurement event"
          initialValues={{ idempotencyKey: key('measure'), currency, quantity: 1 }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'eventType', label: 'Event type', type: 'select', required: true, options: ['click', 'conversion', 'customer_acquired', 'customer_retained'] },
            { name: 'quantity', label: 'Quantity', type: 'number', required: true },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'attribution', label: 'Attribution JSON', type: 'json', placeholder: '{"campaign":"manual"}' },
            { name: 'occurredAt', label: 'Occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Record measurement"
          onSubmit={async (payload) => { const result = await apiFetch('/api/economy/measure-events', { method: 'POST', body: payload }); reload(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <ActionForm
          title="Create reservation"
          initialValues={{ idempotencyKey: key('reservation'), amountCents: 0 }}
          fields={[
            { name: 'walletId', label: 'Wallet public ID', required: true },
            { name: 'amountCents', label: 'Amount cents', type: 'number', required: true },
            { name: 'purpose', label: 'Purpose', required: true },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create reservation"
          onSubmit={async (payload) => { const result = await apiFetch('/api/economy/reservations', { method: 'POST', body: payload }); reload(); return result; }}
        />
        <ActionForm
          title="Settle / release / reverse reservation"
          description="Reservation IDs are server-issued public IDs. Insufficient-funds and state errors are shown from the backend."
          initialValues={{ idempotencyKey: key('reservation-action'), action: 'settle' }}
          fields={[
            { name: 'reservationId', label: 'Reservation public ID', required: true },
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['settle', 'release', 'reverse'] },
            { name: 'note', label: 'Note' },
            { name: 'category', label: 'Settlement category' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Apply reservation action"
          confirm="Apply this reservation state change?"
          onSubmit={async ({ reservationId, action, ...payload }) => { const result = await apiFetch(`/api/economy/reservations/${encodeURIComponent(reservationId)}/${action}`, { method: 'POST', body: payload }); reload(); return result; }}
        />
        <ActionForm
          title="Reconcile simulation ledger"
          initialValues={{ idempotencyKey: key('reconcile'), currency }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Run reconciliation"
          onSubmit={async (payload) => { const result = await apiFetch('/api/economy/reconcile', { method: 'POST', body: payload }); reload(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create growth experiment"
          description="Risk limits and allocation are simulated. Backend allocation never dispatches a live transfer from this surface."
          initialValues={{ idempotencyKey: key('experiment'), currency, reinvestmentPercent: 30, riskMaxCents: 0, evidence: '{}' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'name', label: 'Name', required: true },
            { name: 'hypothesis', label: 'Hypothesis', type: 'textarea', required: true },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'riskMaxCents', label: 'Risk max cents', type: 'number', required: true },
            { name: 'reinvestmentPercent', label: 'Reinvestment percent', type: 'number' },
            { name: 'evidence', label: 'Evidence JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create experiment"
          onSubmit={async (payload) => apiFetch('/api/economy/growth-experiments', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Evaluate or allocate experiment"
          initialValues={{ idempotencyKey: key('experiment-action'), action: 'evaluate', evidence: '{}' }}
          fields={[
            { name: 'experimentId', label: 'Experiment public ID', required: true },
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['evaluate', 'allocate'] },
            { name: 'evidence', label: 'Evaluation evidence JSON', type: 'json', hint: 'Used by evaluate.' },
            { name: 'walletId', label: 'Wallet public ID', hint: 'Used by allocate.' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Run experiment action"
          confirm="Run this experiment action? Allocation remains simulation-only."
          onSubmit={async ({ experimentId, action, evidence, ...payload }) => {
            const body = action === 'evaluate' ? { ...payload, evidence } : payload;
            return apiFetch(`/api/economy/growth-experiments/${encodeURIComponent(experimentId)}/${action}`, { method: 'POST', body });
          }}
        />
      </div>

      <Card title="Owner portfolio comparison">
        <DataStatus state={portfolioState} empty="No portfolio economy data for this currency.">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="text-white/40"><tr><th className="py-2">Business</th><th>Net revenue</th><th>Net profit</th><th>Margin</th><th>CAC</th><th>Conversion</th><th>Retention</th><th>Rank</th></tr></thead>
              <tbody className="divide-y divide-white/5 text-white/65">
                {portfolio.map((row) => (
                  <tr key={row.businessId}>
                    <td className="py-2">{row.name ?? `Business #${row.businessId}`}</td>
                    <td>{fmtCents(row.netRevenueCents, currency)}</td>
                    <td>{fmtCents(row.netProfitCents, currency)}</td>
                    <td>{row.profitMarginPercent ?? '—'}%</td>
                    <td>{fmtCents(row.cacCents, currency)}</td>
                    <td>{row.conversionRatePercent ?? '—'}%</td>
                    <td>{row.retentionRatePercent ?? '—'}%</td>
                    <td>{row.profitabilityRank ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataStatus>
      </Card>
    </LifecycleShell>
  );
}
