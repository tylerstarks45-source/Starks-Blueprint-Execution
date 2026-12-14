import React, { useMemo } from 'react';
import { Megaphone } from 'lucide-react';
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

export default function AcquisitionPage() {
  const businessesState = useBusinesses();
  const businessOptions = useMemo(() => businessesState.businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })), [businessesState.businesses]);
  const defaultScheduledAt = useMemo(() => new Date(Date.now() + 3600000).toISOString(), []);

  return (
    <LifecycleShell title="Acquisition" icon={Megaphone} subtitle="Campaign, creative and spend-control operations. Typed result imports remain imported evidence, not live-platform proof; test execution stays inside the backend sandbox/provider boundary.">
      <div className="mb-4"><StateBadge>owner-controlled budgets</StateBadge> <StateBadge>imported results are not live verification</StateBadge></div>
      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create campaign"
          description="Separate paid and organic channel types. Budget caps are exact integer cents; creating a campaign does not authorize spend."
          initialValues={{ idempotencyKey: key('campaign'), channelType: 'organic', currency: 'USD', attribution: '{}', metadata: '{}' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'name', label: 'Campaign name', required: true },
            { name: 'channelType', label: 'Channel type', type: 'select', required: true, options: ['paid', 'organic'] },
            { name: 'objective', label: 'Objective', type: 'textarea', required: true },
            { name: 'currency', label: 'Currency' },
            { name: 'budgetCapCents', label: 'Budget cap cents', type: 'number' },
            { name: 'testBudgetCents', label: 'Test budget cents', type: 'number' },
            { name: 'abTestId', label: 'A/B test ID', type: 'number' },
            { name: 'attribution', label: 'Attribution JSON', type: 'json' },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create campaign"
          onSubmit={async (payload) => apiFetch('/api/acquisition/campaigns', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Create media job"
          initialValues={{ idempotencyKey: key('media'), mediaType: 'copy' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'campaignId', label: 'Campaign ID' },
            { name: 'mediaType', label: 'Media type', type: 'select', required: true, options: ['image', 'video', 'copy'] },
            { name: 'prompt', label: 'Prompt', type: 'textarea', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create media job"
          onSubmit={async (payload) => apiFetch('/api/acquisition/media-jobs', { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Complete media job / create creative"
          description="Completion uses the backend media job state; creatives preserve variant, content, asset URL and evidence metadata."
          initialValues={{ metadata: '{}' }}
          fields={[
            { name: 'mediaJobId', label: 'Media job ID to complete' },
            { name: 'businessId', label: 'Business for creative', type: 'select', options: businessOptions },
            { name: 'campaignId', label: 'Campaign ID for creative' },
            { name: 'creativeMediaJobId', label: 'Creative media job ID' },
            { name: 'variantKey', label: 'Variant key' },
            { name: 'name', label: 'Creative name' },
            { name: 'content', label: 'Creative content', type: 'textarea' },
            { name: 'assetUrl', label: 'Asset URL' },
            { name: 'metadata', label: 'Metadata JSON', type: 'json' },
          ]}
          submitLabel="Run selected media/creative action"
          onSubmit={async ({ mediaJobId, creativeMediaJobId, ...creative }) => {
            if (mediaJobId) return apiFetch(`/api/acquisition/media-jobs/${encodeURIComponent(mediaJobId)}/complete`, { method: 'POST' });
            if (!creative.businessId || !creative.campaignId) throw new Error('businessId and campaignId are required to create a creative');
            return apiFetch('/api/acquisition/creatives', { method: 'POST', body: { ...creative, mediaJobId: creativeMediaJobId } });
          }}
        />
        <ActionForm
          title="Inspect campaign detail"
          description="Shows campaign objective, attribution, authorizations, posts, imported results, evaluation and reconciliation evidence exactly as returned by the backend."
          fields={[{ name: 'campaignId', label: 'Campaign ID', required: true }]}
          submitLabel="Load campaign detail"
          onSubmit={async ({ campaignId }) => apiFetch(`/api/acquisition/campaigns/${encodeURIComponent(campaignId)}`)}
          renderResult={(detail) => (
            <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
              <div className="grid gap-3 md:grid-cols-4">
                <KeyValue label="Campaign" value={detail.campaign?.name} />
                <KeyValue label="Status" value={<StateBadge>{detail.campaign?.status}</StateBadge>} />
                <KeyValue label="Channel" value={detail.campaign?.channelType} />
                <KeyValue label="Provider boundary" value={detail.campaign?.provider ?? 'typed sandbox'} />
                <KeyValue label="Budget cap" value={fmtCents(detail.campaign?.budgetCapCents, detail.campaign?.currency)} />
                <KeyValue label="Test budget" value={fmtCents(detail.campaign?.testBudgetCents, detail.campaign?.currency)} />
                <KeyValue label="Spent" value={fmtCents(detail.campaign?.spentCents, detail.campaign?.currency)} />
                <KeyValue label="A/B linkage" value={detail.campaign?.abTestDbId ?? '—'} />
              </div>
              <p className="text-sm text-white/55">{detail.campaign?.objective}</p>
              <div className="text-xs text-white/45">Attribution: {JSON.stringify(detail.campaign?.attribution ?? {})}</div>
              <div className="grid gap-4 lg:grid-cols-2">
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Budget authorizations</h4><div className="space-y-2">{asArray(detail, 'authorizations').map((row) => <div key={row.authorizationId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.scope}: {fmtCents(row.maxAmountCents, row.currency)}</span><StateBadge>{row.status}</StateBadge></div><div>consumed {fmtCents(row.consumedCents, row.currency)}{row.revokedAt ? ` · revoked ${fmtDate(row.revokedAt)}` : ''}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Imported receipts/results</h4><div className="space-y-2">{asArray(detail, 'receipts').map((row) => <div key={row.receiptId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.receiptType}: {fmtCents(row.amountCents, row.currency)}</span><StateBadge>{row.status}</StateBadge></div><div>{row.providerReference} · {fmtDate(row.occurredAt)}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Posts</h4><div className="space-y-2">{asArray(detail, 'posts').map((row) => <div key={row.postId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{row.platform} · {fmtDate(row.scheduledAt)}</span><StateBadge>{row.status}</StateBadge></div><div className="line-clamp-2">{row.content}</div><div>{row.publishedUrl ?? row.platformPostId ?? 'not published'}{row.error ? ` · error: ${row.error}` : ''}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Creatives / media jobs / actions</h4><div className="space-y-2">{asArray(detail, 'creatives').map((row) => <div key={row.creativeId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">{row.variantKey}: {row.name} <StateBadge>{row.status}</StateBadge></div>)}{asArray(detail, 'mediaJobs').map((row) => <div key={row.mediaJobId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">media {row.mediaType} · {row.provider} <StateBadge>{row.status}</StateBadge></div>)}{asArray(detail, 'actions').map((row) => <div key={row.actionId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">action {row.actionType ?? row.actionId} <StateBadge>{row.status}</StateBadge></div>)}</div></div>
              </div>
              <details><summary className="cursor-pointer text-xs text-cyan-300">Evaluation metrics and raw campaign JSON</summary><JsonBlock value={detail} /></details>
            </div>
          )}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <ActionForm
          title="Prepare / pause campaign"
          initialValues={{ action: 'prepare' }}
          fields={[
            { name: 'campaignId', label: 'Campaign ID', required: true },
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['prepare', 'pause'] },
          ]}
          submitLabel="Apply campaign action"
          confirm="Apply this campaign lifecycle action?"
          onSubmit={async ({ campaignId, action }) => apiFetch(`/api/acquisition/campaigns/${encodeURIComponent(campaignId)}/${action}`, { method: 'POST' })}
        />
        <ActionForm
          title="Authorize budget"
          description="Budget authorization is explicit owner control and displays exact maximum amount and scope in the server response."
          initialValues={{ idempotencyKey: key('budget'), maxAmountCents: 0, scope: 'test' }}
          fields={[
            { name: 'campaignId', label: 'Campaign ID', required: true },
            { name: 'maxAmountCents', label: 'Maximum amount cents', type: 'number', required: true },
            { name: 'scope', label: 'Scope', type: 'select', options: ['test', 'campaign'] },
            { name: 'ownerNote', label: 'Owner note' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Authorize budget"
          confirm="Authorize this exact budget limit?"
          onSubmit={async ({ campaignId, ...payload }) => apiFetch(`/api/acquisition/campaigns/${encodeURIComponent(campaignId)}/budget-authorizations`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Revoke budget authorization"
          fields={[{ name: 'authorizationId', label: 'Authorization ID', required: true }]}
          submitLabel="Revoke authorization"
          confirm="Revoke this budget authorization?"
          onSubmit={async ({ authorizationId }) => apiFetch(`/api/acquisition/budget-authorizations/${encodeURIComponent(authorizationId)}/revoke`, { method: 'POST' })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Execute sandbox test"
          description="Requires explicit confirmation and a prior backend-valid authorization. This is a controlled test boundary, not live ad spend proof."
          initialValues={{ executionKey: key('execute'), plannedSpendCents: 0 }}
          fields={[
            { name: 'campaignId', label: 'Campaign ID', required: true },
            { name: 'plannedSpendCents', label: 'Planned spend cents', type: 'number', required: true },
            { name: 'executionKey', label: 'Execution key', required: true },
          ]}
          submitLabel="Execute test"
          confirm="Execute this controlled campaign test?"
          onSubmit={async ({ campaignId, ...payload }) => apiFetch(`/api/acquisition/campaigns/${encodeURIComponent(campaignId)}/execute-test`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Import typed results"
          description="Imports are labeled typed/imported evidence. They are not treated as live-platform verification."
          initialValues={{ importKey: key('import'), currency: 'USD', attribution: '{}', impressions: 0, clicks: 0, conversions: 0, spendCents: 0, revenueCents: 0 }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'campaignId', label: 'Campaign ID', required: true },
            { name: 'creativeId', label: 'Creative ID' },
            { name: 'postId', label: 'Post ID' },
            { name: 'occurredAt', label: 'Results occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z', hint: 'Use the provider observation time for delayed imports.' },
            { name: 'impressions', label: 'Impressions', type: 'number' },
            { name: 'clicks', label: 'Clicks', type: 'number' },
            { name: 'conversions', label: 'Conversions', type: 'number' },
            { name: 'spendCents', label: 'Spend cents', type: 'number' },
            { name: 'revenueCents', label: 'Revenue cents', type: 'number' },
            { name: 'currency', label: 'Currency' },
            { name: 'attribution', label: 'Attribution JSON', type: 'json' },
            { name: 'importKey', label: 'Import key', required: true },
          ]}
          submitLabel="Import results"
          onSubmit={async (payload) => apiFetch('/api/acquisition/results/import', { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <ActionForm
          title="Schedule post"
          description="Platform, schedule, content/link and campaign linkage are preserved exactly. Add UTM/disclosure evidence in content or link as appropriate."
          initialValues={{ idempotencyKey: key('post'), platform: 'twitter', scheduledAt: defaultScheduledAt }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'campaignId', label: 'Campaign ID', required: true },
            { name: 'creativeId', label: 'Creative ID' },
            { name: 'platform', label: 'Platform', type: 'select', required: true, options: ['twitter', 'linkedin', 'instagram', 'tiktok', 'facebook'] },
            { name: 'content', label: 'Content', type: 'textarea' },
            { name: 'linkUrl', label: 'Link URL' },
            { name: 'scheduledAt', label: 'Scheduled at ISO timestamp', required: true },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Schedule post"
          onSubmit={async (payload) => apiFetch('/api/acquisition/posts', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Mark post published"
          description="Use only after the platform/provider returns a real platform post ID; the backend preserves the evidence."
          fields={[
            { name: 'postId', label: 'Post ID', required: true },
            { name: 'platformPostId', label: 'Platform post ID', required: true },
            { name: 'publishedUrl', label: 'Published URL' },
            { name: 'occurredAt', label: 'Published at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
          ]}
          submitLabel="Record publish"
          onSubmit={async ({ postId, ...payload }) => apiFetch(`/api/acquisition/posts/${encodeURIComponent(postId)}/publish`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Evaluate campaign / reconcile action"
          initialValues={{ action: 'evaluate', minVisits: 1 }}
          fields={[
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['evaluate', 'reconcile'] },
            { name: 'campaignId', label: 'Campaign ID for evaluate' },
            { name: 'minVisits', label: 'Minimum visits', type: 'number' },
            { name: 'actionId', label: 'Action ID for reconcile' },
          ]}
          submitLabel="Run evaluation/reconciliation"
          onSubmit={async ({ action, campaignId, minVisits, actionId }) => {
            if (action === 'evaluate') {
              if (!campaignId) throw new Error('campaignId is required for evaluation');
              return apiFetch(`/api/acquisition/campaigns/${encodeURIComponent(campaignId)}/evaluate`, { method: 'POST', body: { minVisits } });
            }
            if (!actionId) throw new Error('actionId is required for reconciliation');
            return apiFetch(`/api/acquisition/actions/${encodeURIComponent(actionId)}/reconcile`, { method: 'POST' });
          }}
        />
      </div>

      <Card>
        <p className="text-sm text-white/50">Campaign detail responses are shown as server JSON in the inspection action above because the backend currently exposes detail lookup by campaign ID rather than a campaign list endpoint.</p>
      </Card>
    </LifecycleShell>
  );
}
