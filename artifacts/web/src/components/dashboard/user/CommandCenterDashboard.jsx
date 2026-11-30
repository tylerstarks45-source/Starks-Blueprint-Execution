import React, { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Building2, CircleHelp, Cpu, Gauge, MessageSquareText, RefreshCw, X } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext.jsx';
import { getGetMyCreditsQueryKey, getListBusinessesQueryKey, getListSystemInstancesQueryKey, useGetMyCredits, useListBusinesses, useListSystemInstances } from '@workspace/api-client-react';
import ASHAssistantPanel from './ASHAssistantPanel.jsx';
import './command-center.css';

const HelixLaboratoryScene = lazy(() => import('./HelixLaboratoryScene.jsx'));

const navItems = [
  ['Overview', '/dashboard'], ['Builder', '/builder'], ['Marketplace', '/marketplace'],
  ['Systems', '/systems'], ['Businesses', '/business-portfolio'], ['Credits', '/credits'],
  ['Analytics', '/analytics'], ['ASH intelligence', '/ash-intelligence'], ['Connections', '/connections'],
  ['Social', '/social'], ['Media', '/media'], ['Memory', '/memory'], ['Workspace', '/workspace'], ['Settings', '/settings'],
];

function dynamicAuthHeaders() {
  if (typeof window === 'undefined') return {};
  return new Proxy({}, {
    ownKeys: () => ['Authorization'],
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    get: (_, key) => key === 'Authorization'
      ? (window.localStorage.getItem('sbep_auth_token') ? `Bearer ${window.localStorage.getItem('sbep_auth_token')}` : undefined)
      : undefined,
  });
}

function MetricPanel({ icon: Icon, title, value, note, href, state, onRetry, testId }) {
  return (
    <section className="helix-console-panel" data-testid={testId}>
      <div className="helix-panel-head">
        <h2><Icon size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />{title}</h2>
        {state === 'error' ? <button className="helix-button" onClick={onRetry} aria-label={`Retry ${title}`} data-testid={`button-retry-${testId}`}><RefreshCw size={12}/></button> : <span className="helix-panel-count">{state === 'loading' ? 'SYNCING' : 'ACCOUNT'}</span>}
      </div>
      {state === 'loading' ? <div aria-label={`Loading ${title}`} className="helix-skeleton"><div className="helix-skeleton-line"/><div className="helix-skeleton-line" style={{ width: '48%' }}/></div>
        : state === 'error' ? <div className="helix-error" role="alert" data-testid={`status-error-${testId}`}>Could not load {title.toLowerCase()}. Retry to reconnect.</div>
          : value === null ? <div className="helix-empty" data-testid={`status-unavailable-${testId}`}>This information is unavailable.</div>
            : <div className="helix-metric-line"><span className="helix-metric-number" data-testid={`value-${testId}`}>{value}</span><span className="helix-metric-label">{note}</span></div>}
      <Link to={href} className="helix-display-link" data-testid={`link-detail-${testId}`}>Open {title} <ArrowUpRight size={12}/></Link>
    </section>
  );
}

function SystemsPanel({ systems, state, retry }) {
  return (
    <section className="helix-console-panel" data-testid="panel-systems">
      <div className="helix-panel-head"><h2><Cpu size={13} style={{ verticalAlign: '-2px', marginRight: 6 }}/>Your systems</h2><span className="helix-panel-count">{state === 'loading' ? 'SYNCING' : 'RECENT'}</span></div>
      {state === 'loading' ? <div className="helix-skeleton"><div className="helix-skeleton-line"/><div className="helix-skeleton-line"/></div>
        : state === 'error' ? <div className="helix-error" role="alert">Systems could not be loaded. <button className="helix-display-link" onClick={retry} data-testid="button-retry-systems">Try again</button></div>
          : systems.length ? <div className="helix-small-list" data-testid="list-systems">{systems.slice(0, 3).map((system) => <Link key={system.id} to={`/systems/${system.id}`} className="helix-list-link" data-testid={`link-system-${system.id}`}><span>{system.name}</span><span className="helix-list-meta">{system.buildStatus}</span></Link>)}</div>
            : <p className="helix-empty" data-testid="status-empty-systems">No systems yet. Start with a blueprint or create a build.</p>}
      <Link to="/systems" className="helix-display-link" data-testid="link-detail-systems">View all systems <ArrowUpRight size={12}/></Link>
    </section>
  );
}

function BusinessPanel({ businesses, state, retry }) {
  return (
    <section className="helix-console-panel" data-testid="panel-businesses">
      <div className="helix-panel-head"><h2><Building2 size={13} style={{ verticalAlign: '-2px', marginRight: 6 }}/>Business portfolio</h2><span className="helix-panel-count">{state === 'loading' ? 'SYNCING' : 'PORTFOLIO'}</span></div>
      {state === 'loading' ? <div className="helix-skeleton"><div className="helix-skeleton-line"/><div className="helix-skeleton-line"/></div>
        : state === 'error' ? <div className="helix-error" role="alert">Businesses could not be loaded. <button className="helix-display-link" onClick={retry} data-testid="button-retry-businesses">Try again</button></div>
          : businesses.length ? <div className="helix-small-list" data-testid="list-businesses">{businesses.slice(0, 3).map((business) => <Link key={business.id} to={`/business/${business.id}`} className="helix-list-link" data-testid={`link-business-${business.id}`}><span>{business.name}</span><span className="helix-list-meta">{business.status}</span></Link>)}</div>
            : <p className="helix-empty" data-testid="status-empty-businesses">No businesses in your portfolio yet.</p>}
      <Link to="/business-portfolio" className="helix-display-link" data-testid="link-detail-businesses">Open portfolio <ArrowUpRight size={12}/></Link>
    </section>
  );
}

export default function CommandCenterDashboard() {
  const { currentUser } = useAuth();
  const [ashOpen, setAshOpen] = useState(false);
  const [quality, setQuality] = useState('Balanced');
  const [sceneFailed, setSceneFailed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const userId = currentUser?.id;
  const authenticated = Boolean(userId);
  const tokenAvailable = typeof window !== 'undefined' && Boolean(window.localStorage.getItem('sbep_auth_token'));
  const systemsParams = useMemo(() => ({ limit: 100, sort: 'updatedAt', order: 'desc' }), []);
  const systemsQuery = useListSystemInstances(systemsParams, {
    query: { enabled: authenticated && tokenAvailable, queryKey: [...getListSystemInstancesQueryKey(systemsParams), 'user', userId] },
    request: { headers: dynamicAuthHeaders() },
  });
  const businessesQuery = useListBusinesses(undefined, {
    query: { enabled: authenticated && tokenAvailable, queryKey: [...getListBusinessesQueryKey(), 'user', userId] },
    request: { headers: dynamicAuthHeaders() },
  });
  const creditsQuery = useGetMyCredits({
    query: { enabled: authenticated && tokenAvailable, queryKey: [...getGetMyCreditsQueryKey(), 'user', userId] },
    request: { headers: dynamicAuthHeaders() },
  });
  const systems = systemsQuery.data ?? [];
  const businesses = businessesQuery.data ?? [];
  const requestEnabled = authenticated && tokenAvailable;
  const systemsState = !requestEnabled || systemsQuery.isError ? 'error' : systemsQuery.isLoading ? 'loading' : 'ready';
  const businessState = !requestEnabled || businessesQuery.isError ? 'error' : businessesQuery.isLoading ? 'loading' : 'ready';
  const creditState = !requestEnabled || creditsQuery.isError ? 'error' : creditsQuery.isLoading ? 'loading' : 'ready';
  const retrySystems = useCallback(() => systemsQuery.refetch(), [systemsQuery.refetch]);
  const retryBusinesses = useCallback(() => businessesQuery.refetch(), [businessesQuery.refetch]);
  const retryCredits = useCallback(() => creditsQuery.refetch(), [creditsQuery.refetch]);
  const setSceneFailure = useCallback((value) => setSceneFailed(value), []);
  const userName = currentUser?.name?.trim()?.split(/\s+/)[0] || currentUser?.email?.split('@')[0] || 'there';

  return (
    <div className="helix-dashboard min-h-[100dvh]" data-testid="dashboard-project-helix">
      <header className="helix-topbar">
        <Link to="/dashboard" className="helix-brand" aria-label="Starks Global Group dashboard" data-testid="link-dashboard-home">
          <span className="helix-mark"><span>SG</span></span>
          <span><span className="helix-brand-name">STARKS GLOBAL</span><span className="helix-brand-sub">PROJECT HELIX 9000</span></span>
        </Link>
        <nav className="helix-nav" aria-label="Primary navigation">
          {navItems.map(([label, path]) => <Link key={path} to={path} aria-current={path === '/dashboard' ? 'page' : undefined} data-testid={`nav-${path.replaceAll('/', '') || 'root'}`}>{label}</Link>)}
        </nav>
        <div className="helix-user">
          <span className="helix-avatar" aria-hidden="true">{userName.slice(0, 2).toUpperCase()}</span>
          <span><span className="helix-user-name" data-testid="text-user-name">{currentUser?.name || currentUser?.email || 'Account'}</span><span className="helix-user-caption">OWNER ACCESS</span></span>
        </div>
      </header>

      <main className="helix-main">
        <div className="helix-heading">
          <div>
            <div className="helix-eyebrow">Operations cockpit / Account overview</div>
            <h1>Good to see you, {userName}.</h1>
            <p>Your systems and business portfolio, in one place.</p>
          </div>
          <div className="helix-controls">
            <label className="helix-eyebrow" htmlFor="helix-quality">Graphics</label>
            <select id="helix-quality" className="helix-select" value={quality} onChange={(event) => setQuality(event.target.value)} data-testid="select-graphics-quality" aria-label="Graphics quality">
              {['Ultra', 'High', 'Balanced', 'Performance', 'Lightweight'].map((level) => <option key={level}>{level}</option>)}
            </select>
            <button className="helix-button" onClick={() => setReducedMotion((value) => !value)} aria-pressed={reducedMotion} data-testid="button-reduced-motion">{reducedMotion ? 'Motion off' : 'Motion on'}</button>
            <button className="helix-button" onClick={() => setAshOpen(true)} data-testid="button-open-ash"><MessageSquareText size={14}/> Talk to ASH</button>
          </div>
        </div>

        <section className="helix-stage" aria-label="Project Helix research laboratory">
          <div className="helix-stage-caption"><div className="helix-caption-title">PROJECT HELIX 9000</div><div className="helix-caption-detail">A LIVE VIEW OF YOUR OPERATING SPACE</div></div>
          {sceneFailed ? (
            <div className="helix-fallback" data-testid="state-webgl-fallback">
              <div className="helix-fallback-core"><div className="helix-core-orbit"><div className="helix-core-label">ASH</div></div><p className="helix-eyebrow" style={{ marginTop: 22 }}>Your operations, clearly in view</p></div>
              <div className="helix-fallback-side">
                <SystemsPanel systems={systems} state={systemsState} retry={retrySystems}/>
                <BusinessPanel businesses={businesses} state={businessState} retry={retryBusinesses}/>
                <MetricPanel icon={Gauge} title="Credits" value={creditState === 'ready' ? (creditsQuery.data?.balance?.toLocaleString() ?? null) : null} note="available" href="/credits" state={creditState} onRetry={retryCredits} testId="credits"/>
                <MetricPanel icon={CircleHelp} title="ASH intelligence" value={null} note="" href="/ash-intelligence" state="ready" testId="ash-intelligence"/>
              </div>
            </div>
          ) : (
            <Suspense fallback={<div className="helix-skeleton" style={{ padding: 30 }} data-testid="state-scene-loading"><div className="helix-skeleton-line"/><p>Preparing the laboratory scene…</p></div>}>
              <HelixLaboratoryScene systems={systems} businesses={businesses} credits={creditsQuery.data} systemsState={systemsState} businessState={businessState} creditState={creditState} reducedMotion={reducedMotion} quality={quality} onOpenAsh={() => setAshOpen(true)} setFailed={setSceneFailure}/>
            </Suspense>
          )}
        </section>

        <div className="helix-console" aria-label="Account overview">
          <SystemsPanel systems={systems} state={systemsState} retry={retrySystems}/>
          <BusinessPanel businesses={businesses} state={businessState} retry={retryBusinesses}/>
          <MetricPanel icon={Gauge} title="Credits" value={creditState === 'ready' ? (creditsQuery.data?.balance?.toLocaleString() ?? null) : null} note="available" href="/credits" state={creditState} onRetry={retryCredits} testId="credits"/>
          <section className="helix-console-panel" data-testid="panel-ash">
            <div className="helix-panel-head"><h2><MessageSquareText size={13} style={{ verticalAlign: '-2px', marginRight: 6 }}/>ASH conversation</h2><span className="helix-panel-count">TEXT CHAT</span></div>
            <p className="helix-empty">Ask ASH a question using the existing text conversation.</p>
            <button className="helix-display-link" onClick={() => setAshOpen(true)} data-testid="button-ash-conversation">Open conversation <ArrowUpRight size={12}/></button>
          </section>
        </div>

        <div className="helix-bottom-actions">
          <nav className="helix-quick-nav" aria-label="Quick destinations">{navItems.slice(1).map(([label, path]) => <Link key={path} to={path} data-testid={`quick-${path.slice(1)}`}>{label}</Link>)}</nav>
          <span className="helix-note">No operational status is inferred when a verified source is unavailable.</span>
        </div>
      </main>
      <nav className="helix-mobile-nav" aria-label="Mobile product navigation">{navItems.map(([label, path]) => <Link key={path} to={path} aria-current={path === '/dashboard' ? 'page' : undefined} data-testid={`mobile-nav-${path.replaceAll('/', '') || 'root'}`}>{label}</Link>)}</nav>
      {ashOpen && <div className="helix-ash-drawer" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setAshOpen(false); }}>
        <section className="helix-ash-drawer-inner" role="dialog" aria-modal="true" aria-label="ASH text assistant" data-testid="dialog-ash-chat">
          <div style={{ display:'flex',justifyContent:'flex-end',marginBottom:8 }}><button className="helix-button" onClick={() => setAshOpen(false)} aria-label="Close ASH chat" data-testid="button-close-ash"><X size={15}/></button></div>
          <div className="helix-assistant"><ASHAssistantPanel userName={userName}/></div>
        </section>
      </div>}
    </div>
  );
}
