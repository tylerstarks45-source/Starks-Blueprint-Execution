# Replit AI integration directive

> **SUPERSEDED FOR PROJECT TITAN PHASE 45:** use `docs/engineering/titan/phase45-replit-transfer-instructions.md` as the controlling integration directive for the final Project TITAN backend. The fixed SHA and Phase 15-17 candidate instructions below are historical pre-TITAN evidence only; do not integrate the old hard-coded candidate revision after Phase 45. Preserve Replit-specific configuration and do not deploy automatically.

Audience: Replit AI or the engineer integrating the cumulative backend into the STARKS Global Group frontend/deployment environment.

This directive replaces older release-candidate handoff text. It is precise because incorrect merging is worse than slow merging. It does **not** authorize production deployment, live provider configuration or public launch.

## 1. Non-negotiable interpretation rules

1. Preserve existing working functionality. Do not delete routes/components/services because their backend integration is unfamiliar.
2. Do not restart ASH or create a second Executive Brain, agent runtime, ledger, commerce engine or approval system.
3. Integrate with the documented backend APIs. Do not access the database directly from browser code.
4. Do not fabricate live provider, revenue, settlement, deployment or launch status.
5. Keep OpenRouter as the centralized AI model gateway. Do not call model providers directly from the frontend.
6. Financial values are integer cents plus ISO currency. Display formatting is client-side only.
7. Verified revenue is only authenticated provider-sync revenue; projections remain estimates.
8. Treasury/wallet behavior is simulation-only unless future owner-approved work explicitly adds custody.
9. Owner approval boundaries are product behavior, not UX inconvenience. Do not hide approval requirements.
10. Keep all earnings disclaimers and public legal/disclosure content intact.
11. Authentication/authorization happens server-side. Frontend guards are navigation UX only.
12. If a route is not yet backed by a dedicated page, add the documented integration surface without replacing existing pages.

## 2. Candidate source and exact revision

Use `docs/engineering/FINAL-INTEGRATION-CANDIDATE.md` before copying anything. `FINAL-BACKEND-CANDIDATE.md` remains the historical Phase 15 handoff record, but it is no longer the integration source after Phase 16 hardening and Phase 17 consolidation.

At integration time run:

```bash
git fetch origin devin/final-integration-candidate
git rev-parse origin/devin/final-integration-candidate
```

The printed SHA must be exactly `3a92a173856a493962e963fcf6318008c3289473`. Record it in the integration/acceptance record. If it differs, stop and treat the candidate as unvalidated. The validated backend code revision inside that candidate is `e23855b1fd21238eca85246b9aaf7b66c7177d9c`; any non-documentation backend code change after that revision requires the full backend gates to be rerun before integration acceptance.

## 3. Documents that must be read together

- `docs/engineering/FINAL-INTEGRATION-CANDIDATE.md` — exact fixed candidate, full dependency chain, merge strategy and Phase 17 validation.
- `docs/engineering/FINAL-BACKEND-CANDIDATE.md` — historical Phase 15 dependency chain, validated revisions and non-claims.
- `docs/engineering/launch-program/phase17-chain.json` — machine-readable exact PR ancestry chain.
- `docs/engineering/launch-program/phase16-validation.json` — launch-hardening evidence and limitations.
- `docs/engineering/BACKEND-API-SCHEMA.md` — API conventions, lifecycle endpoints and schema groups.
- `docs/engineering/replit-page-map.json` — machine-readable page-by-page integration map.
- `docs/engineering/replit-page-map.md` — human review version of the same map.
- `docs/engineering/BACKEND-ENVIRONMENT.md` — environment, startup and provider posture.
- `docs/engineering/BACKEND-TEST-LEDGER.md` — controlled validation evidence and limitations.
- `docs/engineering/ROLLBACK-RUNBOOK.md` — backup/rollback safety.
- `docs/engineering/unified-program/MASTER-PLAN.md` — phase intent and acceptance context.

Do not use only this prose file; the page map is part of the directive.

## 4. Backend startup contract

Use the backend as a service. Configure PostgreSQL, `SESSION_SECRET`, `CREDENTIAL_ENCRYPTION_KEY` and `OPENROUTER_API_KEY` exactly as described in `BACKEND-ENVIRONMENT.md`. Apply migrations before starting the app.

For development frontend integration:

- start `@workspace/api-server` normally with the backend environment;
- start `@workspace/web` with `VITE_API_URL` pointing at the API;
- verify `GET /api/healthz` before debugging pages;
- use login-created bearer tokens; never hard-code tokens;
- preserve `Authorization` and, where applicable, `X-Client-Workspace-Id` headers.

Existing helper behavior to preserve or mirror:

```js
Authorization: `Bearer ${localStorage.getItem('sbep_auth_token')}`,
'Content-Type': 'application/json',
'X-Client-Workspace-Id': String(activeWorkspace.id) // only when a workspace is active
```

## 5. Authentication, tenant and workspace UX rules

Every authenticated page must handle these outcomes visibly without crashing:

| Status/meaning | Required frontend behavior |
| --- | --- |
| 401 | expire local session, send user to login, preserve safe return target if already supported |
| 403 | show permission/tenant/workspace denial; do not silently render empty owner data |
| 404 | resource unavailable or hidden cross-tenant; do not expose whether another tenant owns it |
| 409 | idempotency/state conflict; show exact server message and offer refresh/retry semantics appropriate to the action |
| 402 `out_of_credits` | open existing credits modal/flow; do not duplicate a second modal system |
| 429 | show rate-limit feedback and stop automatic retry loops |
| 500 | show redacted failure; never expose stack traces/secrets |

Do not use query parameters, hidden form fields or local storage as authorization. Workspace selection is context, not permission.

## 6. Global ASH continuity requirement

Tyler's product requirement is that users can talk to ASH by typing or speaking on every page and that the conversation remains the same across navigation.

The existing frontend already mounts `AshDock` globally under `AshConversationProvider` in `artifacts/web/src/App.jsx`. Preserve this architecture. Do not create page-local independent ASH chats.

Implement/verify:

1. one server-owned conversation/session identity across route changes;
2. no reset when navigating among dashboard, business, settings, lifecycle or public pages after login;
3. explicit user control for voice input/output;
4. interruption/stop control for active speech or generation;
5. rate-limit/credit/provider failure display inside the dock;
6. ASH actions respect existing approval and ASH Control settings;
7. use `/api/ai-orchestrator` or `/api/ash` alias consistently, not a new agent backend;
8. do not treat browser/device control as available merely because the UI is open.

## 7. Device, desktop, mobile and Unreal integration boundary

The backend exposes device lifecycle endpoints and `/api/ash-live`, but the repository does not contain a production-signed native desktop/mobile client or owner-verified Unreal asset. Therefore:

- Do not claim full local computer control in UI copy.
- Browser UI may expose device registration/session status and clear capability labels.
- Desktop/mobile control events must only appear when the user has registered a device with matching granular scopes and the corresponding real client integration exists.
- `/api/devices/unreal/adapter` is a handshake/integration surface; do not represent it as proof a real Unreal project is connected.
- A future downloadable desktop app/PWA/Electron/Tauri client must be a separate reviewed artifact. A browser download page alone cannot grant OS control.
- Device sessions bind users to registered surfaces/scopes; they do not prove physical hardware identity.

## 8. Required new lifecycle surfaces

Add these authenticated routes/pages without removing existing routes. They are integration shells over existing backend APIs, not new backends.

### `/factory`

Purpose: software factory visibility and control.

Backend/schema/events:

- create/list builds through `POST/GET /api/factory/builds` with `{ projectId, productType, name, objective, requirements }`;
- build detail `GET /api/factory/builds/:id`;
- execute `POST /api/factory/builds/:id/build`;
- revision `POST /api/factory/builds/:id/revisions` with `{ objective?, changeSummary? }`;
- deploy `POST /api/factory/builds/:id/deploy` with adapter selection;
- maintenance `POST /api/factory/builds/:id/maintenance` with health check/restart;
- rollback/stop deployments through `/api/factory/deployments/:id/rollback|stop`;
- schemas `factory_builds`, `factory_source_files`, `factory_artifacts`, `factory_deployments`, `factory_events`.

UX requirements: show artifact hashes, deployment IDs/status, smoke receipts, adapter type, revision history and failure reasons. Rollback/stop are explicit controls with confirmation. Never imply production hosting exists when adapter is local/sandbox.

Permissions/providers: authenticated owner/business scope; local process/sandbox adapters. Errors include 400/401/403/404/409/429/500.

### `/commerce`

Purpose: unified commerce lifecycle operations.

Backend/schema/events: `/api/commerce/*` lifecycle endpoints documented in `BACKEND-API-SCHEMA.md`; checkout, orders, entitlements/licenses, digital delivery, inventory/suppliers, returns/refunds/disputes, usage and settlement records.

UX requirements:

- create/update product status and variants;
- create suppliers and sync stock with operation keys;
- build checkout sessions with exact line items and currency;
- complete/cancel checkout using explicit confirmation;
- display order ledger events, fees, refunds/disputes and entitlement state;
- show inventory movement and fulfillment/tracking;
- activate licenses and deliver digital goods only through server endpoints;
- display test/sandbox status distinctly from live settlement.

Never grant access or mark payment complete from a client redirect alone. Use exact cents and currency. Errors include validation, auth, not found, idempotency conflict and provider-side failure.

### `/acquisition`

Purpose: acquisition campaign/creative/spend-control operations.

Backend/schema/events: `/api/acquisition/campaigns`, media jobs, creatives, prepare, budget authorizations/revoke, execute-test, pause, results import, posts/publish, campaign detail/evaluate, action reconcile.

UX requirements:

- separate paid and organic campaigns;
- show objective, budget cap, test budget, attribution and A/B linkage;
- budget authorization is explicit owner control and displays max amount/scope/revocation state;
- execute-test requires confirmation and shows sandbox/provider boundary;
- posts must preserve platform, schedule, content/link and disclosure/UTM evidence;
- results import shows impressions/clicks/conversions/spend/revenue without treating typed imports as live-platform proof;
- evaluation/reconciliation outcomes remain visible.

### `/operations`

Purpose: service operations/customer delivery execution.

Backend/schema/events: `/api/operations/workflows`, customers/consent, deals, contracts, invoices/payments, service plans/runs, tasks/claim/start/complete, recovery, side-effect resolution and support tickets.

UX requirements:

- workflow objective/status/steps and linked mission/income plan where present;
- granular customer consent chips for contracts, invoices, service delivery, support and operations updates;
- invoices/payments in integer cents and currency;
- service-run lease state, worker and expiry/recovery state;
- task approval state and owner approval queue linkage;
- externally uncertain side effects must show `needs_resolution` style state and require owner resolution (`done`, `retry`, `failed`) before unsafe retry;
- support tickets include status, priority, customer and service-run linkage.

### `/learning`

Purpose: reusable learning packages and measured improvement evidence.

Backend/schema/events: package compile/detail/version/rollback/decision/execution, version evaluation/activation and recurring research cycles.

UX requirements:

- show active version, version history, required steps/capabilities/evidence references;
- evaluations must distinguish baseline versus reuse procedural coverage;
- activation only after latest exact-version passing evaluation;
- rollback requires explicit reason/target;
- recurring research cadence and next-due/last-run state;
- privacy rejection (customer emails/secret-like material) must be visible as failure, not silently discarded;
- never phrase deterministic procedure coverage as live customer/business outcome proof.

### `/economy`

Purpose: simulated treasury, cost, measurement and portfolio intelligence.

Backend/schema/events: `/api/economy/wallets`, ledger entries, measure events, reservations settle/release/reverse, reconcile, overview/profitability/cost-sustainability/portfolio and growth experiments.

UX requirements:

- label treasury/wallet behavior as simulation-only;
- integer cents and currency everywhere; never mix currencies silently;
- ledger category/sign semantics visible;
- reservation status, settlement/release/reversal and insufficient-funds errors;
- CAC/conversion/retention/profitability/cost-sustainability metrics with evidence limitations;
- portfolio comparison across owner businesses;
- growth experiment hypothesis, evidence, risk max, reinvestment percent and allocation outcome;
- no live transfer/custody affordance.

### `/devices`

Purpose: device registration, shared conversations, ASH Live sessions, voice/control scopes and Unreal integration status.

Backend/schema/events: `/api/devices/register`, list/revoke, conversations/events, sessions/events/disconnect/interrupt, `/api/devices/unreal/adapter`, WebSocket `/api/ash-live`.

UX requirements:

- register device name/surface/scopes;
- show scopes individually and default least-privilege state;
- create/select shared conversations and event replay;
- connect/disconnect/interruption controls;
- voice input/output only when scopes and browser/client capabilities permit;
- surface immutable after session start;
- reconnect/replay uses server event history, not fabricated client history;
- Unreal adapter section must say integration surface/handshake unless a real verified asset exists.

## 9. Existing page integration priorities

The complete route-by-route table is in `replit-page-map.md/json`. Implement it exactly. Highest-risk existing pages are:

- `/login`, `/signup`, `/verify-email`, `/reset-password`: preserve verification, rollout and token behavior.
- `/pricing`, `/subscribe/success`, `/subscribe/cancel`, `/credits`: payment/credits are server/webhook verified only.
- `/marketplace*`, `/blueprints*`, `/tools/:id`: preserve purchases, installs and ownership boundaries.
- `/dashboard/*`, `/user-dashboard`, `/system-builder`, `/build/:systemInstanceId`: preserve existing build/runtime flows and ASH context.
- `/workspace`: extend existing workspace page with Phase 6 workspace/project/asset/health/snapshot APIs; do not replace it with a blank new page.
- `/business/:id`, `/business-portfolio`, `/empire`, `/income-streams`: preserve owner-scoped business/Empire data and mission/income-plan relationships.
- `/approvals`, `/ash-control`, `/ash-live`, `/ash-brain`, `/ash-intelligence`: integrate approvals, control, memory/intelligence and live state without duplicating agents.
- `/connections`, `/social-accounts`, `/social`, `/email-marketing`: connector/provider state must reflect approval, credential and revocation state.
- `/landing-pages`, `/affiliate-links`: preserve disclosure/tracking, tenant isolation and generated-page sandbox boundaries.
- `/admin/*`, `/admin-dashboard`: admin-only operational controls; hidden cross-tenant data must not leak through errors or lists.
- `/settings*`: environment/feature configuration must never expose secrets after storage.

## 10. Data-display and mutation rules

- Use server-returned IDs and state; never derive ownership or completion solely from local state.
- Use idempotency keys for lifecycle mutations where schemas require them. Generate stable keys for a user-initiated operation and reuse the same key only for exact retry.
- If the user edits a payload, generate a new key. Reusing an old key with changed payload correctly produces 409.
- After mutation, refresh authoritative detail/list state.
- Render timestamps in user locale but keep raw ISO/UTC values available in detail views.
- Render monetary values as exact cents converted for display with currency code.
- Do not round server financial values before display logic.
- Keep attribution (`streamId`, channel, campaign, source) visible where present.
- Never hide disclaimers on revenue or income projections.

## 11. Real-time/event integration

- Polling is acceptable for first integration unless an existing websocket/SSE surface already exists.
- ASH streaming uses server-sent events on the orchestrator stream endpoint; handle partial events, errors and cancellation.
- ASH Live uses WebSocket subprotocol `ash-live.v1`; implement explicit state machine: connecting, connected, degraded, disconnected.
- Device conversation event replay must be ordered by server sequence.
- Interruption must stop playback/generation UI and send the documented interrupt event.
- Do not let client-side reconnect fabricate missing events.

## 12. Error/copy boundaries

Forbidden UI claims until separately verified:

- “live revenue verified” when data is projected/imported/test;
- “money transferred” for economy treasury simulation;
- “desktop controlled” for browser-only control;
- “Unreal connected” for adapter handshake without real asset verification;
- “production deployed” for local/sandbox factory deployment;
- “provider connected” when a credential exists but readiness/test failed;
- “guaranteed earnings” anywhere.

Required copy style: explicit state labels such as `test`, `sandbox`, `simulated`, `imported`, `provider verified`, `owner approval required`, `uncertain external result`, `blocked` and `unverified`.

## 13. Integration order

Do not redesign everything at once. Use this order:

1. Select exact candidate branch/SHA and verify backend starts/migrates.
2. Preserve existing frontend routes and auth/session flow.
3. Verify global `AshDock` continuity on existing pages.
4. Add typed API helpers for lifecycle endpoints using shared auth/error handling.
5. Integrate `/workspace` first because factory projects depend on workspace context.
6. Add `/factory`.
7. Add `/economy` read-only views, then mutations.
8. Add `/commerce`.
9. Add `/acquisition`.
10. Add `/operations`.
11. Add `/learning`.
12. Add `/devices` and ASH Live status/control.
13. Run smoke/regression tests and fix integration defects.
14. Only after owner review, plan provider configuration and production deployment separately.

## 14. Acceptance evidence Replit must produce before owner review

At minimum:

- exact integrated commit SHA and backend candidate SHA;
- database migration state;
- frontend/backend build output;
- route inventory proving no existing route was deleted unintentionally;
- screenshots or recording of global ASH continuity across at least three different authenticated pages;
- lifecycle page smoke evidence for all seven new surfaces;
- auth/tenant/error-state evidence for 401/403/404/409/402/429 handling where feasible;
- explicit list of unverified provider/live/production features;
- backup taken before any production/shared migration.

## 15. Final owner gate

After integration, the owner must review before production deployment. Production deployment, live provider setup, final acceptance and public launch are separate phases and are not approved by this document.
