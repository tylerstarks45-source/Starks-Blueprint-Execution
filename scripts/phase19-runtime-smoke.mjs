#!/usr/bin/env node
// Phase 19 runtime smoke: creates an isolated pre-launch user and exercises the
// lifecycle APIs used by the frontend. Sandbox/test records only; no live provider,
// spending, custody, deployment, or launch action is performed.
import crypto from 'node:crypto';
import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const base = opt('base', 'http://127.0.0.1:8080').replace(/\/$/, '');
const out = opt('out', 'phase19-runtime-smoke.json');
const stamp = Date.now();
const runId = `p19-${stamp}`;
const password = `P19!${crypto.randomBytes(24).toString('base64url')}`;
const results = [];
let token = null;
let failed = false;

function compact(value) {
  if (value == null || typeof value !== 'object') return value;
  const blocked = new Set(['token', 'password', 'passwordHash']);
  const copy = {};
  for (const [key, entry] of Object.entries(value)) {
    if (blocked.has(key)) continue;
    if (key.endsWith('Id') || ['id', 'status', 'version', 'currency', 'amountCents', 'totalCents', 'simulationOnly', 'liveTransferDispatched', 'verdict'].includes(key)) {
      copy[key] = typeof entry === 'string' ? entry.split(runId).join('[redacted-run-id]') : entry;
    }
  }
  return copy;
}

async function api(method, path, body, expected = [200]) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${path} expected ${expected.join('/')} got ${response.status}: ${JSON.stringify(data).slice(0, 800)}`);
  }
  return data;
}

async function step(name, work) {
  try {
    const value = await work();
    results.push({ name, status: 'pass', value: compact(value) });
    console.log(`PASS ${name}`);
    return value;
  } catch (error) {
    failed = true;
    results.push({ name, status: 'fail', error: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
    writeReport();
    process.exit(1);
  }
}

function writeReport() {
  const serialized = JSON.stringify({
    phase: 19,
    kind: 'runtime_api_smoke',
    base,
    generatedAt: new Date().toISOString(),
    status: failed ? 'FAIL' : 'PASS',
    safety: {
      sandboxOnly: true,
      liveProviderVerification: false,
      livePaymentOperation: false,
      liveFinancialCustody: false,
      productionDeployment: false,
      publicLaunch: false,
    },
    results,
  }, null, 2).split(runId).join('[redacted-run-id]');
  fs.writeFileSync(out, serialized);
}

const nowIso = () => new Date().toISOString();

const registered = await step('auth register isolated smoke user', async () => {
  const data = await api('POST', '/auth/register', {
    email: `phase19-smoke-${stamp}@example.test`,
    password,
    name: 'Phase 19 Smoke',
  }, [201]);
  token = data.token;
  if (!token) throw new Error('registration did not return a token');
  return data.user;
});

const business = await step('create business', async () => api('POST', '/businesses', {
  name: `Phase 19 Smoke ${stamp}`,
  businessType: 'saas',
  revenueModel: 'subscription',
}, [201]));
const businessId = business.id;

const workspace = await step('workspace create scoped workspace', async () => api('POST', '/workspace/businesses', {
  businessId,
  workspaceName: `Phase 19 workspace ${stamp}`,
  workspaceType: 'business',
}, [200]));
const project = await step('workspace create project', async () => api('POST', '/workspace/projects', {
  workspaceId: workspace.workspace.id,
  businessId,
  projectName: `Phase 19 project ${stamp}`,
  projectType: 'saas',
}, [200]));
await step('workspace register asset', async () => api('POST', '/workspace/assets', {
  projectId: project.project.id,
  businessId,
  workspaceId: workspace.workspace.id,
  assetName: `Phase 19 asset ${stamp}`,
  assetType: 'saas',
}, [200]));
await step('workspace compute health', async () => api('POST', '/workspace/health/compute', { projectId: project.project.id }, [200]));
await step('workspace read aggregation surfaces', async () => ({
  projects: await api('GET', '/workspace/projects'),
  assets: await api('GET', '/workspace/assets'),
  health: await api('GET', '/workspace/health'),
  activity: await api('GET', '/workspace/activity?limit=5'),
  summary: await api('GET', '/workspace/summary'),
  portfolio: await api('GET', '/workspace/portfolio'),
}));

await step('factory adapters available', async () => api('GET', '/factory/adapters'));
const factoryBuild = await step('factory create website build', async () => api('POST', '/factory/builds', {
  projectId: project.project.id,
  productType: 'website',
  name: `Phase19 Factory ${stamp}`,
  objective: 'Validate the Phase 19 frontend factory lifecycle with a local website build.',
  requirements: { smoke: true },
}, [201]));
const buildId = factoryBuild.build.id;
await step('factory execute build', async () => {
  const data = await api('POST', `/factory/builds/${buildId}/build`, undefined, [200]);
  if (!data.report?.ok) throw new Error('factory report was not ok');
  return data.report;
});
const deployment = await step('factory deploy local sandbox adapter', async () => api('POST', `/factory/builds/${buildId}/deploy`, { adapter: 'local_process' }, [201]));
await step('factory health check local deployment', async () => api('POST', `/factory/builds/${buildId}/maintenance`, { action: 'health_check' }, [200]));
await step('factory stop local deployment', async () => api('POST', `/factory/deployments/${deployment.deployment.id}/stop`, {}, [200, 409]));
await step('factory inspect detail with evidence', async () => api('GET', `/factory/builds/${buildId}`));

const wallet = await step('economy create simulated wallet', async () => api('POST', '/economy/wallets', {
  businessId,
  name: 'Phase 19 simulated treasury',
  currency: 'USD',
  idempotencyKey: `${runId}-wallet`,
}, [201]));
await step('economy record simulated ledger evidence', async () => api('POST', '/economy/ledger-entries', {
  businessId,
  walletId: wallet.wallet.walletId,
  category: 'receipt',
  amountCents: 10000,
  cashImpactCents: 10000,
  currency: 'USD',
  attribution: { streamId: `${runId}-stream`, channel: 'smoke' },
  idempotencyKey: `${runId}-ledger`,
}, [201]));
await step('economy record conversion measurement', async () => api('POST', '/economy/measure-events', {
  businessId,
  eventType: 'conversion',
  quantity: 1,
  currency: 'USD',
  attribution: { streamId: `${runId}-stream`, channel: 'smoke' },
  idempotencyKey: `${runId}-measure`,
}, [201]));
const reservation = await step('economy create simulated reservation', async () => api('POST', '/economy/reservations', {
  walletId: wallet.wallet.walletId,
  amountCents: 1000,
  purpose: 'Phase 19 runtime smoke reservation',
  idempotencyKey: `${runId}-reservation`,
}, [201]));
await step('economy release simulated reservation', async () => api('POST', `/economy/reservations/${reservation.reservation.reservationId}/release`, {
  note: 'Phase 19 smoke release',
  idempotencyKey: `${runId}-release`,
}, [200]));
await step('economy reconcile and read metrics', async () => ({
  reconcile: await api('POST', '/economy/reconcile', { businessId, currency: 'USD', idempotencyKey: `${runId}-reconcile` }, [200, 201]),
  overview: await api('GET', `/economy/businesses/${businessId}/overview?currency=USD`),
  profitability: await api('GET', `/economy/businesses/${businessId}/profitability?currency=USD`),
  sustainability: await api('GET', `/economy/businesses/${businessId}/cost-sustainability?currency=USD`),
  portfolio: await api('GET', '/economy/portfolio?currency=USD'),
}));

const customerProfile = await step('commerce create canonical customer profile', async () => api('POST', '/customers/profiles', {
  businessId,
  entityType: 'customer',
  firstName: 'Phase19',
  lastName: 'Buyer',
  email: `phase19-buyer-${stamp}@example.test`,
}, [201]));
const product = await step('commerce create catalog product', async () => api('POST', '/commerce/products', {
  businessId,
  title: `Phase 19 physical kit ${stamp}`,
  productType: 'physical',
  basePrice: 20,
  currency: 'USD',
  inventoryPolicy: 'tracked',
  sku: `P19-KIT-${stamp}`,
  status: 'active',
}, [200]));
const variant = await step('commerce create exact-cent variant', async () => api('POST', '/commerce/variants', {
  businessId,
  productId: product.product.productId,
  title: 'Smoke kit large',
  sku: `P19-KIT-L-${stamp}`,
  price: 20,
  currency: 'USD',
  attributes: { size: 'large' },
}, [201]));
const supplier = await step('commerce create typed sandbox supplier stock', async () => api('POST', '/commerce/suppliers', {
  businessId,
  name: 'Phase 19 typed sandbox supplier',
  stockItems: [{ supplierSku: `SUP-${stamp}`, productId: product.product.productId, variantId: variant.variant.variantId, quantity: 2, costCents: 900, currency: 'USD' }],
}, [201]));
const checkout = await step('commerce create checkout', async () => api('POST', '/commerce/checkout-sessions', {
  businessId,
  customerId: customerProfile.profile.customerId,
  idempotencyKey: `${runId}-checkout`,
  currency: 'USD',
  items: [{ productId: product.product.productId, variantId: variant.variant.variantId, itemType: 'physical', quantity: 1, lineId: 'smoke-line' }],
  attribution: { channel: 'smoke', source: 'phase19_smoke' },
}, [201]));
const completedOrder = await step('commerce complete sandbox checkout with explicit receipt reference', async () => api('POST', `/commerce/checkout-sessions/${checkout.checkout.checkoutId}/complete`, {
  paymentKey: `${runId}-sandbox-payment-receipt`,
  feeCents: 50,
  occurredAt: nowIso(),
}, [201]));
await step('commerce inspect order and inventory evidence', async () => ({
  order: await api('GET', `/commerce/orders/${completedOrder.order.orderId}`),
  inventory: await api('GET', `/commerce/inventory?businessId=${businessId}`),
}));

const campaign = await step('acquisition create bounded paid campaign', async () => api('POST', '/acquisition/campaigns', {
  businessId,
  name: `Phase 19 acquisition ${stamp}`,
  channelType: 'paid',
  objective: 'Validate bounded acquisition lifecycle in typed sandbox',
  idempotencyKey: `${runId}-campaign`,
  currency: 'USD',
  budgetCapCents: 2000,
  testBudgetCents: 1000,
  attribution: { streamId: `${runId}-stream`, channel: 'smoke' },
}, [201]));
const campaignId = campaign.campaign.campaignId;
const mediaJob = await step('acquisition create media job', async () => api('POST', '/acquisition/media-jobs', {
  businessId,
  campaignId,
  idempotencyKey: `${runId}-media`,
  mediaType: 'copy',
  prompt: 'Typed sandbox copy for a Phase 19 smoke campaign',
}, [201]));
const completedMedia = await step('acquisition complete media job in typed sandbox', async () => api('POST', `/acquisition/media-jobs/${mediaJob.mediaJob.mediaJobId}/complete`, {}, [200]));
await step('acquisition create creative', async () => api('POST', '/acquisition/creatives', {
  businessId,
  campaignId,
  mediaJobId: mediaJob.mediaJob.mediaJobId,
  variantKey: 'control',
  name: 'Control smoke creative',
  content: 'Phase 19 typed sandbox creative.',
  assetUrl: completedMedia.mediaJob.result?.assetUrl,
}, [201]));
await step('acquisition prepare campaign', async () => api('POST', `/acquisition/campaigns/${campaignId}/prepare`, {}, [200]));
await step('acquisition authorize bounded test budget', async () => api('POST', `/acquisition/campaigns/${campaignId}/budget-authorizations`, {
  idempotencyKey: `${runId}-budget-auth`,
  maxAmountCents: 1000,
  scope: 'test',
  ownerNote: 'Automated Phase 19 sandbox validation only',
}, [201]));
await step('acquisition execute typed sandbox test', async () => api('POST', `/acquisition/campaigns/${campaignId}/execute-test`, {
  executionKey: `${runId}-execute`,
  plannedSpendCents: 1000,
}, [200]));
await step('acquisition import exact sandbox result evidence', async () => api('POST', '/acquisition/results/import', {
  businessId,
  campaignId,
  importKey: `${runId}-import`,
  occurredAt: nowIso(),
  impressions: 100,
  clicks: 10,
  conversions: 1,
  revenueCents: 2000,
  spendCents: 1000,
  currency: 'USD',
  attribution: { source: 'typed_sandbox_smoke' },
}, [201]));
await step('acquisition inspect campaign detail', async () => api('GET', `/acquisition/campaigns/${campaignId}`));

const workflow = await step('operations create workflow', async () => api('POST', '/operations/workflows', {
  businessId,
  objective: 'Deliver a recurring operations service for Phase 19 smoke validation',
  idempotencyKey: `${runId}-workflow`,
}, [201]));
const workflowId = workflow.workflow.workflowId;
const operationsCustomer = await step('operations create customer', async () => api('POST', '/operations/customers', {
  businessId,
  workflowId,
  email: `phase19-customer-${stamp}@example.test`,
  name: 'Phase 19 Customer',
}, [201]));
await step('operations grant granular consent', async () => api('POST', `/operations/customers/${operationsCustomer.customer.customerId}/consent`, {
  action: 'grant',
  permissions: ['service_delivery', 'contracts', 'invoices', 'support', 'operations_updates'],
}, [200]));
const deal = await step('operations create deal', async () => api('POST', '/operations/deals', {
  businessId,
  customerId: operationsCustomer.customer.customerId,
  workflowId,
  idempotencyKey: `${runId}-deal`,
  title: 'Phase 19 service engagement',
  valueCents: 12000,
}, [201]));
for (const targetStage of ['qualified', 'proposal', 'negotiation']) {
  await step(`operations advance deal ${targetStage}`, async () => api('POST', `/operations/deals/${deal.deal.dealId}/advance`, { targetStage }, [200]));
}
const contract = await step('operations create contract', async () => api('POST', '/operations/contracts', {
  businessId,
  customerId: operationsCustomer.customer.customerId,
  dealId: deal.deal.dealId,
  workflowId,
  idempotencyKey: `${runId}-contract`,
  title: 'Phase 19 recurring service contract',
  totalCents: 12000,
}, [201]));
await step('operations send contract', async () => api('POST', `/operations/contracts/${contract.contract.contractId}/send`, undefined, [200]));
await step('operations accept contract', async () => api('POST', `/operations/contracts/${contract.contract.contractId}/accept`, undefined, [200]));
const invoice = await step('operations create exact-cent invoice', async () => api('POST', '/operations/invoices', {
  businessId,
  contractId: contract.contract.contractId,
  invoiceNumber: `P19-${stamp}`,
  amountCents: 12000,
  dueAt: new Date(Date.now() + 86400000).toISOString(),
}, [201]));
await step('operations send invoice', async () => api('POST', `/operations/invoices/${invoice.invoice.invoiceId}/send`, undefined, [200]));
await step('operations record exact invoice payment', async () => api('POST', `/operations/invoices/${invoice.invoice.invoiceId}/record-payment`, {
  amountCents: 12000,
  paymentReference: `${runId}-sandbox-invoice-payment`,
  occurredAt: nowIso(),
}, [200]));
const servicePlan = await step('operations create service plan and first run', async () => api('POST', '/operations/service-plans', {
  businessId,
  contractId: contract.contract.contractId,
  idempotencyKey: `${runId}-service-plan`,
  deliverable: 'Phase 19 smoke operations report',
  cadence: 'one_time',
  startAt: new Date(Date.now() - 1000).toISOString(),
}, [201]));
const runIdPublic = servicePlan.firstRun.runId;
await step('operations claim service run', async () => api('POST', `/operations/service-runs/${runIdPublic}/claim`, { workerId: 'phase19-worker', leaseSeconds: 120 }, [200]));
await step('operations complete service run', async () => api('POST', `/operations/service-runs/${runIdPublic}/complete`, {
  workerId: 'phase19-worker',
  deliverableSummary: 'Completed the Phase 19 smoke operations report',
}, [200]));
const operationsTask = await step('operations create task with external side effect', async () => api('POST', '/operations/tasks', {
  businessId,
  workflowId,
  role: 'operations',
  title: 'Phase 19 smoke external delivery task',
  instructions: 'Complete one sandbox external delivery side effect.',
  idempotencyKey: `${runId}-operations-task`,
  sideEffect: { effectKey: `${runId}-external-delivery`, effectType: 'external_delivery' },
}, [201]));
const operationsTaskId = operationsTask.task.taskId;
const operationsEffectId = operationsTask.sideEffect.effectId;
await step('operations claim side-effect task', async () => api('POST', `/operations/tasks/${operationsTaskId}/claim`, { workerId: 'phase19-worker', leaseSeconds: 120 }, [200]));
await step('operations start external side effect', async () => api('POST', `/operations/tasks/${operationsTaskId}/start-side-effect`, { workerId: 'phase19-worker' }, [200]));
await step('operations complete external side effect', async () => api('POST', `/operations/tasks/${operationsTaskId}/complete`, { workerId: 'phase19-worker' }, [200]));
const ticket = await step('operations create support ticket', async () => api('POST', '/operations/support-tickets', {
  businessId,
  customerId: operationsCustomer.customer.customerId,
  workflowId,
  serviceRunId: runIdPublic,
  idempotencyKey: `${runId}-ticket`,
  subject: 'Phase 19 smoke support verification',
  description: 'Resolve the smoke support workflow.',
}, [201]));
await step('operations resolve support ticket', async () => api('POST', `/operations/support-tickets/${ticket.ticket.ticketId}/transition`, {
  status: 'resolved',
  resolution: 'Resolved during Phase 19 runtime smoke.',
}, [200]));
const workflowDetail = await step('operations inspect completed workflow', async () => api('GET', `/operations/workflows/${workflowId}`));
if (workflowDetail.workflow.status !== 'completed') throw new Error(`workflow status was ${workflowDetail.workflow.status}, expected completed`);
if (!workflowDetail.sideEffects?.some((row) => row.effectId === operationsEffectId && row.status === 'succeeded')) throw new Error('workflow detail did not expose the completed external side effect');

const compiled = await step('learning compile completed workflow', async () => api('POST', '/learning/packages/compile', {
  businessId,
  workflowId,
  name: `Phase 19 learned service procedure ${stamp}`,
  idempotencyKey: `${runId}-compile`,
}, [201]));
const version = compiled.version;
const evaluation = await step('learning evaluate exact version', async () => api('POST', `/learning/package-versions/${version.versionId}/evaluate`, {
  scenarioKey: 'phase19_runtime_smoke',
  idempotencyKey: `${runId}-evaluate`,
}, [201]));
if (evaluation.evaluation.verdict !== 'pass') throw new Error(`learning evaluation verdict was ${evaluation.evaluation.verdict}`);
await step('learning activate passing exact version', async () => api('POST', `/learning/package-versions/${version.versionId}/activate`, undefined, [200]));
await step('learning inspect package detail', async () => api('GET', `/learning/packages/${compiled.package.packageId}`));
const researchCycle = await step('learning create recurring research cycle', async () => api('POST', '/learning/research-cycles', {
  businessId,
  topic: 'Reduce measured Phase 19 operations failures',
  cadence: 'weekly',
  startAt: new Date(Date.now() - 1000).toISOString(),
  idempotencyKey: `${runId}-research-cycle`,
}, [201]));
await step('learning run due research cycles', async () => api('POST', '/learning/research-cycles/run-due', { businessId }, [200]));
const researchState = await step('learning inspect recurring research state', async () => api('GET', `/learning/research-cycles?businessId=${businessId}`));
if (!researchState.cycles?.some((row) => row.cycleId === researchCycle.cycle.cycleId && row.cadence === 'weekly' && row.lastRunAt && row.nextRunAt)) throw new Error('research state did not expose cadence, last-run and next-due evidence');
if (!researchState.runs?.some((row) => row.status === 'completed')) throw new Error('research state did not expose a completed run');

const device = await step('devices register scoped browser device', async () => api('POST', '/devices/register', {
  name: `Phase 19 browser smoke ${stamp}`,
  surface: 'web',
  scopes: ['conversation.read', 'conversation.write', 'ash.live'],
  idempotencyKey: `${runId}-device`,
}, [201]));
const conversation = await step('devices create shared conversation', async () => api('POST', '/devices/conversations', {
  title: `Phase 19 shared conversation ${stamp}`,
  idempotencyKey: `${runId}-conversation`,
}, [201]));
const session = await step('devices connect server-owned session', async () => api('POST', '/devices/sessions', {
  deviceId: device.device.deviceId,
  conversationId: conversation.conversation.conversationId,
  page: '/devices',
  speak: false,
  idempotencyKey: `${runId}-session`,
}, [201]));
await step('devices append replayable user event', async () => api('POST', `/devices/sessions/${session.session.sessionId}/events`, {
  eventType: 'user.text',
  payload: { text: 'Phase 19 server-owned conversation smoke event' },
  turnId: `${runId}-turn`,
  idempotencyKey: `${runId}-event`,
}, [201]));
await step('devices replay server event history', async () => api('GET', `/devices/conversations/${conversation.conversation.conversationId}/events`));
await step('devices disconnect session', async () => api('POST', `/devices/sessions/${session.session.sessionId}/disconnect`, {
  note: 'Phase 19 smoke complete',
  idempotencyKey: `${runId}-disconnect`,
}, [200]));
await step('auth rotate disposable smoke password', async () => {
  const rotatedPassword = `P19!${crypto.randomBytes(24).toString('base64url')}`;
  await api('POST', '/auth/change-password', { currentPassword: password, newPassword: rotatedPassword }, [200]);
  return { status: 'rotated' };
});
await step('auth old smoke password rejected', async () => {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `phase19-smoke-${stamp}@example.test`, password }),
  });
  if (response.status !== 401) throw new Error(`old smoke password login expected 401 got ${response.status}`);
  return { status: 'rejected' };
});

writeReport();
console.log(`PHASE19_RUNTIME_SMOKE:PASS ${out}`);
