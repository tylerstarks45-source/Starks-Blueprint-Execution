import React from 'react';
import { Activity, FolderKanban, HeartPulse, Layers } from 'lucide-react';
import { Card, Stat, btn } from '@/components/empire/ui.jsx';
import {
  ActionForm,
  DataStatus,
  JsonBlock,
  KeyValue,
  StateBadge,
  apiFetch,
  asArray,
  fmtDate,
  useApi,
  useBusinesses,
} from '@/lib/lifecycle.jsx';

export default function WorkspaceProjectsPanel() {
  const businessesState = useBusinesses();
  const workspacesState = useApi('/api/workspace/businesses', []);
  const projectsState = useApi('/api/workspace/projects', []);
  const assetsState = useApi('/api/workspace/assets', []);
  const healthState = useApi('/api/workspace/health', []);
  const activityState = useApi('/api/workspace/activity?limit=30', []);
  const summaryState = useApi('/api/workspace/summary', []);
  const portfolioState = useApi('/api/workspace/portfolio', []);
  const snapshotsState = useApi('/api/workspace/snapshots?limit=10', []);

  const workspaces = asArray(workspacesState.data, 'workspaces');
  const projects = asArray(projectsState.data, 'projects');
  const assets = asArray(assetsState.data, 'assets');
  const health = asArray(healthState.data, 'health');
  const activity = asArray(activityState.data, 'activity');
  const summary = summaryState.data?.summary;
  const portfolio = portfolioState.data?.portfolio ?? null;
  const legacyPortfolioAssets = asArray(portfolio, 'legacyAssets');
  const snapshots = asArray(snapshotsState.data, 'snapshots');

  const reloadAll = () => {
    workspacesState.reload(); projectsState.reload(); assetsState.reload(); healthState.reload(); activityState.reload(); summaryState.reload(); portfolioState.reload(); snapshotsState.reload();
  };

  return (
    <div className="flex-1 overflow-auto bg-[#050507] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-white/75">Unified workspace registry</h2>
          <p className="mt-1 text-xs text-white/40">Real workspace, project, asset, health and activity records from the Phase 6 backend. Existing files and media remain available in their tabs.</p>
        </div>
        <button type="button" className={btn} onClick={reloadAll}>Refresh workspace data</button>
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        <Stat icon={Layers} label="Workspaces" value={summary?.totalWorkspaces ?? workspaces.length} hint="owner-scoped" />
        <Stat icon={FolderKanban} label="Projects" value={summary?.totalProjects ?? projects.length} hint="registry records" />
        <Stat icon={Activity} label="Assets" value={summary?.totalAssets ?? assets.length} hint="registered assets" />
        <Stat icon={HeartPulse} label="Health records" value={health.length} hint="computed project health" />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <ActionForm
          title="Create workspace"
          fields={[
            { name: 'workspaceName', label: 'Workspace name', required: true },
            { name: 'workspaceType', label: 'Type', type: 'select', options: ['business', 'personal', 'team'] },
            { name: 'businessId', label: 'Business', type: 'select', options: businessesState.businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })) },
          ]}
          submitLabel="Create workspace"
          onSubmit={async (payload) => { const result = await apiFetch('/api/workspace/businesses', { method: 'POST', body: payload }); reloadAll(); return result; }}
        />
        <ActionForm
          title="Create project"
          fields={[
            { name: 'projectName', label: 'Project name', required: true },
            { name: 'projectType', label: 'Type', type: 'select', required: true, options: ['website', 'crm', 'automation', 'dashboard', 'saas', 'custom'] },
            { name: 'workspaceId', label: 'Workspace', type: 'select', options: workspaces.map((w) => ({ value: w.id, label: w.workspaceName ?? `Workspace #${w.id}` })) },
            { name: 'businessId', label: 'Business', type: 'select', options: businessesState.businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })) },
            { name: 'description', label: 'Description', type: 'textarea' },
          ]}
          submitLabel="Create project"
          onSubmit={async (payload) => { const result = await apiFetch('/api/workspace/projects', { method: 'POST', body: payload }); reloadAll(); return result; }}
        />
        <ActionForm
          title="Register asset"
          fields={[
            { name: 'projectId', label: 'Project', type: 'select', required: true, options: projects.map((p) => ({ value: p.id, label: `#${p.id} ${p.projectName}` })) },
            { name: 'assetName', label: 'Asset name', required: true },
            { name: 'assetType', label: 'Asset type', type: 'select', required: true, options: ['website', 'landing_page', 'saas', 'workflow', 'automation', 'knowledge_base', 'crm', 'api', 'database', 'dashboard', 'ai_agent', 'prompt_library', 'documentation', 'marketing_campaign', 'brand_kit', 'logo', 'image', 'video', 'document', 'source_code'] },
            { name: 'externalRef', label: 'External reference' },
          ]}
          submitLabel="Register asset"
          onSubmit={async (payload) => { const result = await apiFetch('/api/workspace/assets', { method: 'POST', body: payload }); reloadAll(); return result; }}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Projects">
          <DataStatus state={projectsState} empty="No workspace projects yet.">
            <div className="space-y-2">
              {projects.map((project) => (
                <div key={project.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-white">#{project.id} {project.projectName}</div>
                    <StateBadge>{project.status ?? project.phase ?? 'registered'}</StateBadge>
                  </div>
                  <div className="mt-2 grid gap-2 text-xs text-white/45 md:grid-cols-3">
                    <span>Type: {project.projectType}</span>
                    <span>Workspace: {project.workspaceId ?? '—'}</span>
                    <span>Business: {project.businessId ?? '—'}</span>
                  </div>
                  {project.description && <p className="mt-2 text-xs text-white/50">{project.description}</p>}
                  <button type="button" className={`${btn} mt-3`} onClick={async () => { await apiFetch('/api/workspace/health/compute', { method: 'POST', body: { projectId: project.id } }); reloadAll(); }}>Compute health</button>
                </div>
              ))}
            </div>
          </DataStatus>
        </Card>

        <Card title="Registered assets">
          <DataStatus state={assetsState} empty="No project assets registered yet.">
            <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {assets.map((asset) => (
                <div key={asset.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs text-white/55">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">#{asset.id} {asset.assetName}</span>
                    <StateBadge>{asset.assetStatus ?? asset.deploymentStatus ?? 'registered'}</StateBadge>
                  </div>
                  <div className="mt-2 grid gap-2 md:grid-cols-3">
                    <span>Type: {asset.assetType}</span>
                    <span>Project: {asset.projectId}</span>
                    <span>Version: {asset.currentVersion ?? '—'}</span>
                  </div>
                  {asset.externalRef && <div className="mt-1 break-all">Reference: {asset.externalRef}</div>}
                </div>
              ))}
            </div>
          </DataStatus>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Project health">
          <DataStatus state={healthState} empty="No health records yet.">
            <div className="space-y-2">
              {health.map((row) => (
                <div key={row.id ?? row.projectId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <div className="flex justify-between gap-2"><span>Project #{row.projectId}</span><StateBadge>{row.healthStatus ?? row.status ?? row.overallScore}</StateBadge></div>
                  <div className="mt-1">Overall score: {row.overallScore ?? '—'}</div>
                </div>
              ))}
            </div>
          </DataStatus>
        </Card>
        <Card title="Workspace activity">
          <DataStatus state={activityState} empty="No workspace activity yet.">
            <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
              {activity.map((row) => (
                <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <div className="flex justify-between gap-2"><span>{row.activityType ?? row.eventType}</span><span>{fmtDate(row.createdAt)}</span></div>
                  <div className="mt-1 text-white/70">{row.description ?? row.summary ?? JSON.stringify(row.details ?? row.metadata ?? {})}</div>
                </div>
              ))}
            </div>
          </DataStatus>
        </Card>
        <Card title="Portfolio / summary evidence">
          <DataStatus state={summaryState} empty="No workspace summary returned.">
            <div className="space-y-3">
              {summary && <div className="grid grid-cols-2 gap-3"><KeyValue label="Workspace count" value={summary.totalWorkspaces} /><KeyValue label="Project count" value={summary.totalProjects} /><KeyValue label="Asset count" value={summary.totalAssets} /><KeyValue label="Average health" value={summary.avgHealthScore} /></div>}
              {portfolio && (
                <div className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <div className="font-semibold text-white/75">Portfolio comparison</div>
                  <div className="mt-1">Workspace counts: {Object.entries(portfolio.workspaceCounts ?? {}).map(([scope, count]) => `${scope}: ${count}`).join(' · ') || 'none'}</div>
                  <div className="mt-1">Mission counts: {Object.entries(portfolio.missionCounts ?? {}).map(([scope, count]) => `${scope}: ${count}`).join(' · ') || 'none'}</div>
                  <div className="mt-1">Legacy unassigned assets: {legacyPortfolioAssets.length}</div>
                </div>
              )}
              <details><summary className="cursor-pointer text-xs text-cyan-300">Raw summary</summary><JsonBlock value={summary} /></details>
              <details><summary className="cursor-pointer text-xs text-cyan-300">Raw portfolio evidence</summary><JsonBlock value={portfolio} /></details>
            </div>
          </DataStatus>
        </Card>
      </div>

      <Card title="Workspace snapshots">
        {snapshotsState.error ? (
          <p className="text-sm text-white/50">Workspace snapshot history is exposed only through the backend admin snapshot endpoint. This account cannot inspect it here; no user-side snapshot fabrication is shown. ({snapshotsState.error.message})</p>
        ) : (
          <DataStatus state={snapshotsState} empty="No workspace snapshots recorded yet.">
            <div className="grid gap-2 md:grid-cols-2">
              {snapshots.map((row) => (
                <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <div className="flex justify-between gap-2"><span>Snapshot #{row.id}</span><span>{fmtDate(row.createdAt)}</span></div>
                  <div className="mt-1">workspaces {row.totalWorkspaces} · projects {row.totalProjects} · assets {row.totalAssets} · active projects {row.activeProjects}</div>
                  <div className="mt-1">deployed assets {row.deployedAssets} · average health {row.avgHealthScore}</div>
                </div>
              ))}
            </div>
          </DataStatus>
        )}
      </Card>
    </div>
  );
}
