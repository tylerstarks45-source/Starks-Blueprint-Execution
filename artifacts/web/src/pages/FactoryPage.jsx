import React, { useMemo, useState } from 'react';
import { Hammer, Play, RotateCcw, Square, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Card, ErrorBox, Spinner, btn, btnPrimary } from '@/components/empire/ui.jsx';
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

function BuildRow({ build, selected, onSelect }) {
  return (
    <button type="button" onClick={() => onSelect(build)} className={`w-full rounded-xl border p-3 text-left transition-colors ${selected ? 'border-cyan-400/40 bg-cyan-400/10' : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-white">#{build.id} {build.name}</div>
          <div className="mt-1 text-xs text-white/40">{build.productType} · project {build.projectId} · {fmtDate(build.createdAt)}</div>
        </div>
        <StateBadge>{build.status ?? build.buildStatus ?? 'created'}</StateBadge>
      </div>
      {build.objective && <p className="mt-2 line-clamp-2 text-xs text-white/45">{build.objective}</p>}
    </button>
  );
}

export default function FactoryPage() {
  const [selected, setSelected] = useState(null);
  const projectsState = useApi('/api/workspace/projects', []);
  const adaptersState = useApi('/api/factory/adapters', []);
  const buildsState = useApi('/api/factory/builds', []);
  const detailState = useApi(selected?.id ? `/api/factory/builds/${selected.id}` : null, [selected?.id]);
  const projects = asArray(projectsState.data, 'projects');
  const builds = asArray(buildsState.data, 'builds', 'data');
  const detail = detailState.data;
  const deployments = asArray(detail, 'deployments');
  const artifacts = asArray(detail, 'artifacts');
  const events = asArray(detail, 'events');
  const sourceFiles = asArray(detail, 'sourceFiles');
  const latestDeployment = deployments[0];
  const latestFailure = events.find((event) => String(event.severity ?? '').toLowerCase() === 'error' || String(event.eventType ?? '').includes('failed'));
  const productTypes = adaptersState.data?.productTypes ?? [];
  const adapters = adaptersState.data?.adapters ?? [];
  const createInitial = useMemo(() => ({ productType: productTypes[0] ?? '', requirements: '{}' }), [productTypes]);

  const refresh = async () => {
    await buildsState.reload();
    if (selected?.id) await detailState.reload();
  };
  const action = async (path, body, success) => {
    try {
      const result = await apiFetch(path, { method: 'POST', body });
      toast.success(success);
      await refresh();
      return result;
    } catch (error) {
      toast.error(error.message);
      await refresh();
      throw error;
    }
  };

  return (
    <LifecycleShell title="Factory" icon={Hammer} subtitle="Software factory visibility and control. Local process and sandbox deployments are explicitly not production hosting.">
      <div className="grid gap-5 xl:grid-cols-[380px_1fr]">
        <div className="space-y-5">
          <ActionForm
            title="Create factory build"
            description="Creates source in a workspace project. The server generates and tests the product; no production deployment is implied."
            initialValues={createInitial}
            fields={[
              { name: 'projectId', label: 'Project', type: 'select', required: true, options: projects.map((p) => ({ value: p.id, label: `#${p.id} ${p.projectName}` })) },
              { name: 'productType', label: 'Product type', type: 'select', required: true, options: productTypes },
              { name: 'name', label: 'Name', required: true },
              { name: 'objective', label: 'Objective', type: 'textarea', required: true, hint: 'Minimum 10 characters.' },
              { name: 'requirements', label: 'Requirements JSON', type: 'json', placeholder: '{}' },
            ]}
            submitLabel="Create build"
            onSubmit={async (payload) => {
              const result = await apiFetch('/api/factory/builds', { method: 'POST', body: payload });
              await buildsState.reload();
              if (result?.build?.id) setSelected(result.build);
              return result;
            }}
          />
          <Card title="Builds" action={<button type="button" className={btn} onClick={buildsState.reload}>Refresh</button>}>
            <DataStatus state={buildsState} empty="No factory builds yet.">
              <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
                {builds.map((build) => <BuildRow key={build.id} build={build} selected={selected?.id === build.id} onSelect={setSelected} />)}
              </div>
            </DataStatus>
          </Card>
        </div>

        <div className="space-y-5">
          {!selected ? (
            <Card><p className="text-sm text-white/50">Select a build to inspect artifacts, deployments, smoke receipts, revisions and failure events.</p></Card>
          ) : detailState.error ? <ErrorBox>{detailState.error.message}</ErrorBox> : detailState.loading && !detail ? <div className="flex justify-center py-10"><Spinner className="h-6 w-6" /></div> : detail ? (
            <>
              <Card title={`Build #${detail.build.id} · ${detail.build.name}`} action={<StateBadge>{detail.build.status ?? detail.build.buildStatus ?? 'created'}</StateBadge>}>
                <div className="grid gap-3 md:grid-cols-3">
                  <KeyValue label="Product type" value={detail.build.productType} />
                  <KeyValue label="Project" value={detail.build.projectId} />
                  <KeyValue label="Version" value={detail.build.version ?? detail.build.currentVersion} />
                  <KeyValue label="Created" value={fmtDate(detail.build.createdAt)} />
                  <KeyValue label="Updated" value={fmtDate(detail.build.updatedAt)} />
                  <KeyValue label="Failure" value={detail.build.failureReason ?? detail.build.lastError ?? latestFailure?.summary ?? 'none recorded'} />
                </div>
                <p className="mt-3 text-sm text-white/60">{detail.build.objective}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" className={btnPrimary} onClick={() => { action(`/api/factory/builds/${detail.build.id}/build`, {}, 'Build executed').catch(() => {}); }}><Play className="h-3.5 w-3.5" /> Execute build</button>
                  <button type="button" className={btn} onClick={() => { action(`/api/factory/builds/${detail.build.id}/maintenance`, { action: 'health_check' }, 'Health check complete').catch(() => {}); }}><Wrench className="h-3.5 w-3.5" /> Health check</button>
                  <button type="button" className={btn} onClick={() => { action(`/api/factory/builds/${detail.build.id}/maintenance`, { action: 'restart' }, 'Restart requested').catch(() => {}); }}><RotateCcw className="h-3.5 w-3.5" /> Restart</button>
                </div>
              </Card>

              <div className="grid gap-5 lg:grid-cols-2">
                <ActionForm
                  title="Create revision"
                  resetKey={detail.build.id}
                  initialValues={{ objective: detail.build.objective, requirements: JSON.stringify(detail.build.requirements ?? {}), changeSummary: '' }}
                  fields={[
                    { name: 'objective', label: 'Objective', type: 'textarea' },
                    { name: 'requirements', label: 'Requirements JSON', type: 'json' },
                    { name: 'changeSummary', label: 'Change summary' },
                  ]}
                  submitLabel="Create revision"
                  onSubmit={(payload) => action(`/api/factory/builds/${detail.build.id}/revisions`, payload, 'Revision created')}
                />
                <ActionForm
                  title="Deploy locally or to sandbox"
                  description="Adapter selection is explicit. These adapters are local/sandbox only and must not be represented as production hosting."
                  initialValues={{ adapter: adapters[0] ?? 'local_process' }}
                  fields={[{ name: 'adapter', label: 'Adapter', type: 'select', required: true, options: adapters.length ? adapters : ['local_process', 'sandbox_host'] }]}
                  submitLabel="Deploy"
                  confirm="Deploy this build using the selected local/sandbox adapter?"
                  onSubmit={(payload) => action(`/api/factory/builds/${detail.build.id}/deploy`, payload, 'Deployment created')}
                />
              </div>

              <Card title="Deployments">
                {!deployments.length ? <p className="text-sm text-white/45">No deployments yet.</p> : (
                  <div className="space-y-3">
                    {deployments.map((deployment) => (
                      <div key={deployment.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-sm font-semibold text-white">Deployment #{deployment.id} · {deployment.adapter ?? deployment.adapterType}</div>
                          <StateBadge>{deployment.status}</StateBadge>
                        </div>
                        <div className="mt-2 grid gap-2 text-xs text-white/50 md:grid-cols-3">
                          <span>Version: {deployment.version ?? '—'}</span>
                          <span>Created: {fmtDate(deployment.createdAt)}</span>
                          <span>Port/target: {deployment.port ?? deployment.targetRef ?? deployment.targetUrl ?? deployment.externalRef ?? 'local process'}</span>
                        </div>
                        {deployment.receiptDigest && <div className="mt-1 break-all font-mono text-[11px] text-white/40">receipt digest: {deployment.receiptDigest}</div>}
                        {(deployment.smokeReceipt ?? deployment.metadata?.smoke) && <details className="mt-2"><summary className="cursor-pointer text-xs text-cyan-300">Smoke receipt</summary><JsonBlock value={deployment.smokeReceipt ?? deployment.metadata?.smoke} /></details>}
                        {deployment.id === latestDeployment?.id && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" className={btn} onClick={() => {
                              const toVersion = window.prompt('Rollback to semantic version (x.y.z)');
                              if (toVersion && window.confirm(`Rollback deployment #${deployment.id} to ${toVersion}?`)) action(`/api/factory/deployments/${deployment.id}/rollback`, { toVersion }, 'Rollback created').catch(() => {});
                            }}><RotateCcw className="h-3.5 w-3.5" /> Rollback</button>
                            <button type="button" className={btn} onClick={() => { if (window.confirm(`Stop deployment #${deployment.id}?`)) action(`/api/factory/deployments/${deployment.id}/stop`, {}, 'Deployment stopped').catch(() => {}); }}><Square className="h-3.5 w-3.5" /> Stop</button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <div className="grid gap-5 lg:grid-cols-2">
                <Card title="Artifacts and hashes">
                  {!artifacts.length ? <p className="text-sm text-white/45">No artifacts yet.</p> : (
                    <ul className="space-y-2">
                      {artifacts.map((artifact) => (
                        <li key={artifact.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                          <div className="flex flex-wrap justify-between gap-2"><span>#{artifact.id} {artifact.kind ?? artifact.artifactType}</span><StateBadge>{artifact.status ?? artifact.testStatus ?? 'recorded'}</StateBadge></div>
                          <div className="mt-1 break-all font-mono">digest/hash: {artifact.digest ?? artifact.sha256 ?? artifact.hash ?? '—'}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                <Card title="Revision history">
                  {!sourceFiles.length ? <p className="text-sm text-white/45">No source revisions yet.</p> : (
                    <ul className="max-h-72 space-y-1 overflow-y-auto text-xs text-white/55">
                      {[...new Set(sourceFiles.map((file) => file.version))].map((version) => (
                        <li key={version} className="rounded-lg border border-white/10 p-2">
                          <div className="font-semibold text-white/75">Version {version}</div>
                          <div>{sourceFiles.filter((file) => file.version === version).length} source files</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>

              <Card title="Factory events">
                {!events.length ? <p className="text-sm text-white/45">No events yet.</p> : (
                  <ul className="space-y-2">
                    {events.slice(0, 30).map((event) => (
                      <li key={event.id} className="rounded-lg border border-white/10 p-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2"><StateBadge>{event.severity ?? event.eventType}</StateBadge><span className="text-white/35">{fmtDate(event.createdAt)}</span></div>
                        <div className="mt-1 text-white/65">{event.summary ?? event.eventType}</div>
                        {event.details && <details className="mt-1"><summary className="cursor-pointer text-cyan-300">Details</summary><JsonBlock value={event.details} /></details>}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          ) : null}
        </div>
      </div>
    </LifecycleShell>
  );
}
