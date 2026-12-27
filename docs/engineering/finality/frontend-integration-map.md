# Project FINALITY — Frontend-to-Backend Integration Map for Replit AI

Date: 2026-12-27  
Purpose: instruct the next-stage Replit AI frontend integration without redesigning the public website, replacing ASH, weakening backend controls, or treating simulated/external-blocked features as live production capabilities.

## 1. Non-negotiable integration rules

1. Do not redesign the public-facing website in this stage.
2. Do not remove or replace existing signed-in interfaces wholesale. Integrate incrementally and preserve current behavior.
3. Do not create a second ASH brain, a second scheduler, a second integration registry, or a second compute ledger.
4. Use server state as authoritative. Never derive financial balances, permissions, compute state, approval state, or operational completion solely from local UI state.
5. Use explicit loading, empty, error, unauthorized, forbidden, and externally-inactive states.
6. Sensitive mutations must use the existing approval/permission surfaces and must not be hidden behind optimistic UI.
7. Generated React Query/Zod clients are additive helpers; server-side validation remains authoritative.
8. Do not expose provider stream credentials, connector secrets, database URLs, raw environment values, or owner-private operational content in the browser.
9. If an endpoint returns an externally inactive state such as `commercial_review_required`, `rollout_closed`, `provider_inactive`, or permission denied, render that truthfully.
10. Do not represent the PlayCanvas orbital preview as completed Unreal Engine integration.

## 2. Authoritative contract artifacts

Use these existing artifacts first:

| Artifact | Use |
|---|---|
| `docs/engineering/titan/phase43-frontend-contracts.md` | Human-readable page/capability contract index |
| `docs/engineering/titan/phase43-capability-map.json` | Machine-readable capability map |
| `docs/engineering/nexus/phase17-frontend-integration-spec.json` | NEXUS page/event/integration specification |
| `docs/engineering/titan/phase42-validation.json` and visualization contract source | ASH/visualization event contract evidence |
| `docs/engineering/finality/master-backend-certification-report.md` and `docs/engineering/titan/phase43-capability-map.json` | FINALITY release context and machine-readable backend capability inventory |
| `/api/diagnostics/runtime` | Non-sensitive runtime identity/environment diagnostic added by FINALITY |

Regenerate contract artifacts only with the documented Phase 43 command sequence; do not hand-edit generated client output except through the documented collision resolver.

## 3. Application shell and routing

| Surface | Current implementation | Integration instruction |
|---|---|---|
| Public web artifact | `artifacts/web`, Vite React, root path `/` | Preserve existing pages and visual design |
| API artifact | `artifacts/api-server`, `/api`, port `8080` | Browser calls should remain same-origin `/api` in Replit through the web dev proxy or artifact routing |
| Mobile artifact | `artifacts/mobile`, `/mobile/`, port `18115` | Do not map the public root port to mobile; FINALITY corrected `.replit` so external port 80 targets web port `22333` |
| Mockup sandbox | `artifacts/mockup-sandbox`, `/__mockup`, port `8081` | Development/design sandbox only; not production runtime |
| Desktop | Tauri shell around web app | Loads platform URL; no separate backend |
| Auth state | `sbep_auth_token` and `sbep_auth_user` localStorage through `pocketbaseClient.js` shim | Both values are required. `/auth/me` returns stringified user ID in the compatibility user object |

## 4. Core signed-in pages and backend families

| Page / surface | Backend families to integrate | Required UI truth |
|---|---|---|
| Main dashboard / `/user-dashboard` | dashboard, command center, approvals, notifications, auth/me, businesses, ASH state | Server-backed counts/status; no fabricated metrics |
| Orbital preview `/dashboard?orbitalRoom=preview` | command center, visualization contracts, ASH Live state/events | Label as preview/prototype unless Unreal/Vagon validation is complete |
| Empire / portfolio | empire, business graph, business analysis, future simulation | Business-scoped data only; cross-business aggregation only where authorized |
| Individual business workspace | businesses, business intelligence/lifecycle/health/import, workspace-scoped connectors | Exact business isolation; never leak another workspace's credentials/data |
| Builder | build sessions/progress/outputs, builder backend, business experience builder | Durable progress polling/events; generation failures visible |
| ASH Live / conversation | ai-orchestrator, ASH Live websocket/device lifecycle | Preserve same conversation across pages; replay/reconnect events; no local-only reset |
| ASH Brain / Intelligence | executive brain, memory, learning, research, continuous intelligence, knowledge graph | Separate measured facts from model-generated suggestions |
| ASH Control / permissions | ash control, authority resolution, device control permissions | Permission state and approval evidence must be explicit |
| Compute / ASH Computer Center | compute sessions, compute viewport, runtime jobs, NEXUS frontend integration endpoints | Provider inactive/unavailable is not a runtime crash; viewport requires server-issued ticket/session |
| Credits / compute credits | AI credits, compute credits ledger/account/purchases/rate cards/spending limits | Compute credits are separate from AI credits; commercial purchase state must render fail-closed status |
| Financial missions | income missions, financial growth, economy lifecycle, creator payouts, affiliate links | Approval-required plans show draft/approving/retry truthfully; no guaranteed income language |
| Connections Hub | connections hub, connectors, custom integrations, credentials | Generated integrations require explicit approval; quarantined/test states visible |
| Business operations | clients, commerce lifecycle, email/social/content/landing pages/domains/media | External connector inactivity must not appear as completed external action |
| Exchange | blueprints/categories/marketplace/transfer APIs | No real transfer/payment implication unless backend confirms it |
| Owner administration | admin, owner compute/financial/security/certification/launch endpoints | Founder/admin-only; deny normal users; aggregate operational data only |

## 5. NEXUS compute integration specifics

1. List compute sessions from server APIs; do not infer active compute from viewport rendering.
2. Viewport streaming must use the server-controlled authenticated proxy and single-use tickets. Never expose E2B stream URLs/passwords to the browser.
3. Input events use the correct RFB types keyboard/pointer/clipboard/QEMU-key (`4`, `5`, `6`, `255`); never framebuffer request type `3`.
4. Compute purchases remain inactive unless backend explicitly enables them. Render `commercial_review_required` as a truthful blocked state.
5. Present ledger amounts using exact micro-dollar integer semantics; never floating-point monetary arithmetic.
6. Compute session `workspaceId` is a business workspace ID. Connector credential `clientWorkspaceId` is a different namespace. Do not mix them.
7. Owner monitoring displays aggregate operational metadata only, never private screen content, files, credentials, or customer secrets.

## 6. ADAPT integration specifics

1. Treat ADAPT as an orchestration/evidence layer over existing ASH/APEX/NEXUS/connection/runtime systems.
2. Generated custom integrations follow draft → tested → approved lifecycle. Edits return them to draft. ASH must not self-approve.
3. Quarantined integrations require explicit security-review confirmation for read-only tests and still require approval before use.
4. Browser capability registration and REST/OpenAPI declarative integrations are implemented. Unsupported protocols must be shown as unsupported, not operational.
5. Sandbox/fixture autonomy results must be labelled sandbox evidence. Do not display “90% production autonomy” as achieved.
6. Financial actions require server authorization evidence. ASH must not mutate financial-policy ceilings or self-attest human approval.

## 7. ASH continuity and realtime integration

1. The conversation identity must survive navigation across pages.
2. Reconnects must replay durable device/session events rather than restarting state.
3. Typed and voice input are alternate input paths into the same session, not separate brains.
4. Speech failure must degrade to text with a visible truthful error; it must not erase the conversation.
5. Page-control and desktop-control actions require explicit device scopes/permissions and must be auditable.
6. ASH Live visualization state uses the documented event contract: session ready/history, transcript, ASH text/speech, avatar state/cue, task snapshot/progress, turn end.

## 8. Environment and deployment behavior

Use `/api/diagnostics/runtime` to confirm which backend the frontend reached. It intentionally exposes only non-sensitive metadata: service name, runtime instance ID, start time, uptime, Node environment, release SHA when injected, rollout state, request host, database reachability/latency, and migration count/latest migration timestamp. It must never expose `DATABASE_URL`, secrets, provider keys, or connection strings.

If the shorter public Replit development host and internal workspace host disagree, trust the artifact routing plus runtime diagnostics after synchronization. The root external port must route to the web artifact, not mobile.

## 9. Acceptance checks for Replit AI

Before reporting frontend integration complete, Replit AI must verify:

1. Authenticated `/user-dashboard` renders without error boundary or missing dependency failures.
2. `/dashboard?orbitalRoom=preview` renders the PlayCanvas preview and returns to dashboard correctly.
3. `/compute` renders compute/credit/provider truth states without a crash when E2B is inactive.
4. `/ash-brain` renders intelligence state without a crash.
5. Conversation continuity survives navigation among at least dashboard, compute, connections, and ASH Brain.
6. Wrong-user/workspace access cannot read or mutate another user's business, compute, connector, credential, or financial data.
7. Public signup remains closed unless the owner explicitly opens rollout.
8. Compute purchase checkout remains fail-closed unless commercial activation is explicitly approved.
9. No browser console page error, missing chunk, or dependency 504 occurs on the target routes.
10. The integration does not modify public visual design or claim production launch readiness.
