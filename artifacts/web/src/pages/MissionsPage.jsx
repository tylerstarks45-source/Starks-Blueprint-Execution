import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet';
import { toast } from 'sonner';
import { Target, Plus, Pause, Play, X, Inbox, SlidersHorizontal, CheckCircle2, Circle } from 'lucide-react';
import AuthLayout from '@/components/AuthLayout.jsx';
import { Card, Badge, btn, btnPrimary, input, Spinner, ErrorBox, Field } from '@/components/empire/ui.jsx';
import { useEmpire, useOverview, notifyEmpireChanged } from '@/components/empire/useEmpireData.js';
import { controlApi, label } from '@/lib/empireApi.js';
import { CreateIncomeMission, IncomePlanCard, MissionDashboard } from '@/components/empire/IncomeMission.jsx';

const TONE = { planning: 'violet', running: 'cyan', waiting_approval: 'amber', waiting_connection: 'amber', waiting_owner: 'amber', paused: 'slate', completed: 'green', failed: 'amber', cancelled: 'slate' };
const STATUS_TEXT = { waiting_approval: 'Waiting for approval', waiting_connection: 'Needs a connection', waiting_owner: 'Needs you' };

function MissionCard({ m, business, onAction, onResolve, onChanged, busy }) {
  const [showLog, setShowLog] = useState(false);
  const done = m.steps.filter((s) => s.status === 'done').length;
  const unfinishedActions = m.steps.flatMap(step => (step.actions ?? []).filter(action => action.status !== 'succeeded'));
  const uncertain = unfinishedActions.filter(action => action.status === 'started');
  const ownerRequest = m.steps.find(step => step.status === 'pending')?.ownerAction;
  const needsConfirmation = ownerRequest && !ownerRequest.confirmation;
  const can = (a) => ({ pause: ['planning', 'running', 'waiting_approval', 'waiting_connection', 'waiting_owner'], resume: ['paused', 'waiting_owner', 'failed'], cancel: ['planning', 'running', 'waiting_approval', 'waiting_connection', 'waiting_owner', 'paused', 'failed'] })[a].includes(m.status);
  return (
    <li className="rounded-xl border border-white/10 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="text-sm text-white font-medium break-words">{m.goal}</div>
          <div className="text-xs text-white/40 mt-1">{business?.name ?? 'Whole empire'} · started {new Date(m.createdAt).toLocaleString()}</div>
        </div>
        <Badge tone={TONE[m.status] ?? 'slate'}>{STATUS_TEXT[m.status] ?? label(m.status)}</Badge>
      </div>
      {m.planId != null && <MissionDashboard missionId={m.id} refreshKey={`${m.updatedAt}`} onChanged={onChanged} />}
      {m.waitingFor && <p className="text-xs text-amber-200/90 bg-amber-400/5 border border-amber-400/20 rounded-lg px-3 py-2">{m.waitingFor}{m.status === 'waiting_approval' && <> · <Link to="/approvals" className="underline">Open Approvals</Link></>}</p>}
      {m.status === 'waiting_connection' && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link to={`/connections?mission=${m.id}`} className={btn}>Open Connections Hub</Link>
          <button type="button" className={btn} disabled={busy} onClick={() => onAction(m, 'test-connection')}>Verify connection and resume</button>
        </div>
      )}
      {business?.systemInstanceId != null && m.status !== 'waiting_connection' && (
        <Link to={`/connections?system=${business.systemInstanceId}#system-connections`} className="text-xs text-sky-300 underline">Manage system connections</Link>
      )}
      {unfinishedActions.length > 0 && ['waiting_owner', 'paused', 'failed'].includes(m.status) && (
        <div className="space-y-2 text-xs text-amber-100">
          <p>Check the destination service for each action before choosing its outcome.</p>
          {unfinishedActions.map(action => (
            <div key={action.key} className="flex flex-wrap items-center gap-2">
              <span>{label(action.tool)} · {action.key.slice(0, 12)}{action.status === 'retry_required' && ' · Waiting to retry'}</span>
              <button type="button" className={btn} disabled={busy} onClick={() => onResolve(m, action, 'done')}>Confirm completed</button>
              {action.status === 'started' && <button type="button" className={btn} disabled={busy} onClick={() => onResolve(m, action, 'retry')}>Confirm safe to retry</button>}
            </div>
          ))}
        </div>
      )}
      {m.steps.length > 0 && (
        <div>
          <div className="text-xs text-white/50 mb-1">{done} of {m.steps.length} steps done</div>
          <ol className="space-y-1">
            {m.steps.map((s, i) => (
              <li key={i} className="text-xs flex gap-2 text-white/70">
                {s.status === 'done' ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300 shrink-0 mt-0.5" /> : <Circle className="w-3.5 h-3.5 text-white/30 shrink-0 mt-0.5" />}
                <div className="min-w-0">
                  <span className="text-white/90">{s.title}</span>
                  {s.result && <p className="text-white/45">{s.result}</p>}
                  {(s.actions ?? []).filter(a => a.status === 'succeeded' && a.providerReceipt).map(a => (
                    <p key={a.key} className="break-all text-white/55">
                      {label(a.providerReceipt.provider)} receipt {a.providerReceipt.id}
                      {a.assetId != null && <> · <Link to="/asset-vault" className="underline">Asset #{a.assetId}</Link></>}
                    </p>
                  ))}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {can('pause') && <button type="button" className={btn} disabled={busy} onClick={() => onAction(m, 'pause')}><Pause className="w-3.5 h-3.5" /> Pause</button>}
        {can('resume') && <button type="button" className={btnPrimary} disabled={busy || uncertain.length > 0} onClick={() => onAction(m, 'resume')}><Play className="w-3.5 h-3.5" /> {needsConfirmation ? 'Confirm and resume work' : 'Resume'}</button>}
        {can('resume') && needsConfirmation && <button type="button" className={btn} disabled={busy || unfinishedActions.length > 0} onClick={() => onAction(m, 'resume', true)}>Confirm milestone completed</button>}
        {can('cancel') && <button type="button" className={btn} disabled={busy} onClick={() => onAction(m, 'cancel')}><X className="w-3.5 h-3.5" /> Cancel</button>}
        <button type="button" className={btn} aria-expanded={showLog} onClick={() => setShowLog((v) => !v)}>{showLog ? 'Hide' : 'Show'} activity ({m.log.length})</button>
      </div>
      {showLog && (
        <ul className="text-[11px] text-white/55 space-y-1 max-h-64 overflow-y-auto border-t border-white/5 pt-2">
          {[...m.log].reverse().map((e, i) => <li key={i}><span className="text-white/30">{new Date(e.at).toLocaleString()} · {e.kind}</span> — {e.message}</li>)}
        </ul>
      )}
    </li>
  );
}

export default function MissionsPage() {
  const missions = useEmpire(() => controlApi.missions(), []);
  const overview = useOverview();
  const businesses = overview.data?.businesses ?? [];
  const [goal, setGoal] = useState('');
  const [businessId, setBusinessId] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(null);
  const [params, setParams] = useSearchParams();
  const planParam = Number(params.get('plan')) || null;
  const [plan, setPlan] = useState(null);
  useEffect(() => {
    if (!planParam) { setPlan(null); return; }
    controlApi.incomePlan(planParam).then(setPlan).catch((err) => toast.error(err.message));
  }, [planParam]);
  const plans = useEmpire(() => controlApi.incomePlans(), []);
  const drafts = (plans.data ?? []).filter((p) => (p.status === 'draft' || p.status === 'approving') && p.id !== plan?.id);
  const showPlan = (p) => { setPlan(p); setParams({ plan: String(p.id) }); plans.reload(); };
  const planDecided = (p) => { setPlan(p); missions.reload(); plans.reload(); notifyEmpireChanged(); };

  const create = async (e) => {
    e.preventDefault();
    setCreating(true);
    try {
      await controlApi.createMission({ goal, businessId: businessId ? Number(businessId) : null });
      setGoal(''); toast.success('Mission started. ASH plans it within a minute.'); missions.reload();
    } catch (err) { toast.error(err.message); } finally { setCreating(false); }
  };
  const act = async (m, action, completesStep = false) => {
    let data;
    if (action === 'cancel' && !window.confirm('Cancel this mission? ASH stops working on it.')) return;
    const ownerRequest = m.steps.find(step => step.status === 'pending')?.ownerAction;
    if (action === 'resume' && ownerRequest && !ownerRequest.confirmation) {
      const prompt = completesStep ? 'Confirm how you completed the entire milestone.' : 'Confirm that you completed the requested action.';
      const note = window.prompt(`${prompt}\n${ownerRequest.request}`);
      if (!note?.trim()) return;
      data = { note: note.trim(), confirmRequestedAt: ownerRequest.requestedAt, completesStep };
    } else if (action === 'resume' && m.status === 'waiting_owner') {
      const note = window.prompt('Anything ASH should know? (optional)');
      if (note === null) return;
      data = { note };
    }
    setBusy(m.id);
    try { await controlApi.missionAction(m.id, action, data); missions.reload(); notifyEmpireChanged(); } catch (err) { toast.error(err.message); missions.reload(); } finally { setBusy(null); }
  };
  const rows = missions.data ?? [];
  const resolve = async (m, action, resolution) => {
    const note = window.prompt(resolution === 'done' ? 'What confirms this action completed? Include its reference or URL.' : 'What confirms this action did not complete and can safely run again?');
    if (!note?.trim() || note.trim().length < 3) return;
    setBusy(m.id);
    try { await controlApi.resolveMissionAction(m.id, action.key, resolution, note.trim()); reload(); } catch (err) { toast.error(err.message); } finally { setBusy(null); }
  };
  const active = rows.some((m) => ['planning', 'running', 'waiting_approval'].includes(m.status));
  const reviewable = rows.some((m) => m.planId != null && m.status !== 'cancelled');
  const { reload } = missions;
  useEffect(() => {
    if (!active && !reviewable) return undefined;
    const refresh = () => { if (!document.hidden) reload(); };
    const t = setInterval(refresh, active ? 10_000 : 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, reviewable, reload]);
  const businessesById = new Map(businesses.map(business => [business.id, business]));

  return (
    <AuthLayout>
      <Helmet><title>Missions | Starks Global Group</title></Helmet>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-white flex items-center gap-2"><Target className="w-6 h-6 text-cyan-300" /> Missions</h1>
            <p className="text-sm text-white/50 mt-1">Give ASH a goal. She plans it and works on it in the background, step by step, even after you close the site.</p>
          </div>
          <div className="flex gap-2">
            <Link to="/approvals" className={btn}><Inbox className="w-3.5 h-3.5" /> Approvals</Link>
            <Link to="/ash-control" className={btn}><SlidersHorizontal className="w-3.5 h-3.5" /> ASH Control</Link>
          </div>
        </div>
        {plan && <IncomePlanCard plan={plan} onDecided={planDecided} />}
        {drafts.length > 0 && (
          <Card title="Plans waiting for your decision" icon={Inbox}>
            <ul className="space-y-1">
              {drafts.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 text-sm text-white/75">
                  <span className="min-w-0 truncate">{p.plan.businessName} · {p.goal}</span>
                  <button type="button" className={btn} onClick={() => showPlan(p)}>Review</button>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <CreateIncomeMission onDrafted={showPlan} />
        <Card title="New mission" icon={Plus}>
          <form onSubmit={create} className="space-y-3">
            <Field label="Goal" hint="e.g. Build 3 income streams for my SaaS and save everything you make to the vault.">
              <textarea className={`${input} min-h-[80px]`} value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={2000} required minLength={3} />
            </Field>
            <div className="flex gap-2 flex-wrap items-end">
              <Field label="Business">
                <select className={input} value={businessId} onChange={(e) => setBusinessId(e.target.value)}>
                  <option value="">Whole empire</option>
                  {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
              <button type="submit" className={btnPrimary} disabled={creating || goal.trim().length < 3}>{creating ? <Spinner /> : <Target className="w-3.5 h-3.5" />} Start mission</button>
            </div>
            <p className="text-[11px] text-white/35">Missions use your AI credits. ASH can research, plan, build inside your account and launch through supported connected services. Your ASH Control rules govern approvals. Interrupted actions with an uncertain result wait for you to reconcile them.</p>
          </form>
        </Card>
        {missions.error && <ErrorBox>{missions.error}</ErrorBox>}
        {missions.loading && !missions.data ? <div className="py-10 flex justify-center text-white/50"><Spinner className="w-5 h-5" /></div>
          : !rows.length ? <p className="text-sm text-white/50">No missions yet.</p>
          : <ul className="space-y-3">{rows.map((m) => <MissionCard key={m.id} m={m} business={businessesById.get(m.businessId)} onAction={act} onResolve={resolve} onChanged={reload} busy={busy === m.id} />)}</ul>}
      </div>
    </AuthLayout>
  );
}
