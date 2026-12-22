# Project NEXUS — Phase 1 reconciliation report

Generated: 2026-12-20  
Status: Phase 1 baseline reconciliation complete; this document is evidence for Phase 1, not a claim that NEXUS is implemented.

## 1. Baseline identity

| Field | Value |
|---|---|
| Repository | `tylerstarks45-source/Starks-Blueprint-Execution` |
| Branch | `devin/1797784600-nexus-phase1` |
| Baseline commit | `c37cda31408106cdf88758f0bb7f94350c32283f` |
| Baseline source | `origin/main` after merged PR #115 |
| Local machine | Windows Server 2022, Node `v24.22.2`, pnpm shim `10.25.0` |
| Validation database | `postgres://postgres:postgres@127.0.0.1:5432/sbep_phase28_validation` |
| Replit state | Original SGG Replit workspace contains the transferred TITAN backend at Replit commit `0ab35b788e00261a9f76f15841a9e3f084f78eb6`; NEXUS has not been transferred |

Recent merged baseline work: PRs #88–#115, including Project TITAN Phases 22–45, post-merge browser stabilization, client release validation, scoped desktop-control hardening, and the post-TITAN launch activation package.

## 2. Controlling architectural guidance

The current architecture baseline is `docs/engineering/titan/phase23-architecture.md` and `docs/engineering/titan/phase23-domain-map.json`. `docs/engineering/architecture-map.md` is explicitly superseded and is historical evidence only.

The controlling repository rules are in `docs/engineering/titan/repository-guide.md`:

- HTTP transport belongs in `artifacts/api-server/src/routes/`.
- Domain logic belongs in `artifacts/api-server/src/lib/<domain>/`.
- Drizzle schema and migrations belong in `lib/db/`.
- Provider-specific details belong in adapters.
- Shared runtime primitives own queueing, scheduling, logging and approvals.
- NEXUS must not create a competing ASH brain, memory store, ledger, credential vault, task queue or approval service.

## 3. Repository scale and API inventory

Static inventory at the baseline:

| Inventory item | Count / location |
|---|---:|
| Route source files | 145 files under `artifacts/api-server/src/routes/` |
| Contract capabilities | 144 in `docs/engineering/titan/phase43-capability-map.json` |
| Mapped backend operations | 1,557 |
| Unique API paths | 1,395 |
| Required future signed-in pages | 12 |
| OpenAPI source | `lib/api-spec/openapi.yaml` |
| Generated clients | `lib/api-client-react/src/generated/api.ts`, `api.schemas.ts` |
| Database schema files | 159 |
| Database tables declared in schema | 570 |
| SQL migration files | 50 through `lib/db/drizzle/0049_phase41_secure_transfers.sql` |
| Backend test files | 118 under `artifacts/api-server/src/__tests__/` |

The API inventory is broad enough that NEXUS must be integrated through the existing contract/capability mapping and OpenAPI generation flow rather than exposed as undocumented ad hoc endpoints.

## 4. Subsystem reconciliation

### 4.1 ASH brain, orchestration, tools and memory

Status: **verified complete for existing TITAN scope; partially complete for NEXUS.**

Reusable implementation:

- `artifacts/api-server/src/lib/ash-agent/index.ts` — single OpenRouter native function-calling agent loop.
- `artifacts/api-server/src/lib/ash-agent/tools.ts` — governed tool registry, server/client/delegate tool separation.
- `artifacts/api-server/src/lib/ash-control/policy.ts` — server-side ASH Control decisions and approvals.
- `artifacts/api-server/src/lib/ash-missions/action-journal.ts` — durable mission action journaling/replay.
- `artifacts/api-server/src/lib/memory-engine/`, `artifacts/api-server/src/lib/ash-brain/` — memory and learned-pattern infrastructure.

Relevant tests include `ash-agent.test.ts`, `ash-control-missions.test.ts`, `phase28-ash-capabilities.test.ts`, memory isolation tests and Phase 45 acceptance evidence.

NEXUS integration point: add governed compute tools to the existing ASH tool registry and policy gate. Do not create a separate computer-control AI, memory system or orchestration loop.

Gap: no compute-specific ASH tool, compute mission sequence, screenshot/GUI loop, compute cost estimation/reservation path or compute artifact-delivery workflow exists.

### 4.2 OpenRouter and model routing

Status: **verified complete for existing inference scope; partially complete for NEXUS routing needs.**

Reusable implementation:

- `artifacts/api-server/src/lib/openrouter.ts` — exclusive inference gateway, concurrency/priority queues, per-user limits, rate-limit recovery, usage logging, actual/estimated cost attribution, streaming and non-streaming calls.
- `artifacts/api-server/src/lib/models.ts` — centralized model IDs, capability chains, fallback chains and tier-gated agent modes.
- `lib/db/src/schema/openrouter_usage.ts` — OpenRouter usage attribution.

NEXUS integration point: use `complete`/`streamCompletion` and centralized capability chains for screenshot interpretation, GUI reasoning, engineering, planning, research and recovery. Add only missing compute-specific routing policy.

Gap: screenshot-interpretation/GUI reasoning has not been operationally validated in a compute control loop. OpenRouter inference cost accounting exists, but virtual-computer cost accounting is absent and must remain separate.

### 4.3 Durable jobs, workers, scheduler and recovery

Status: **verified complete for existing runtime scope; reusable for NEXUS.**

Reusable implementation:

- `artifacts/api-server/src/lib/runtime/jobs.ts` — durable jobs with priorities, dependencies, leases, retries, cancellation, idempotency, checkpoints, pause/resume and recovery.
- `artifacts/api-server/src/lib/runtime/worker.ts` — worker execution, timeouts, heartbeats, credential loading.
- `artifacts/api-server/src/lib/runtime/scheduler.ts` — persistent scheduler state, due tasks and periodic platform work.
- `runtime-durable-execution.test.ts`, `runtime-job-retry.test.ts`, `scheduler-state.test.ts` and related suites.

NEXUS integration point: register compute orchestration, provisioning, monitoring, reconciliation and cleanup as job types in this substrate. Do not build a parallel task queue.

Gap: job types currently cover connectors, startup, health, ASH, email, media, business improvement and OMEGA; no compute lifecycle or provider reconciliation jobs exist.

### 4.4 Browser automation

Status: **partially complete/reusable, but not a NEXUS virtual computer.**

Reusable implementation:

- `artifacts/api-server/src/lib/browser/agent.ts` — Playwright Chromium agent using OpenRouter decisions, bounded steps, credential-domain binding and secret redaction.
- `artifacts/api-server/src/routes/browser-agent.ts` — authenticated SSE execution API.
- Tests include `browser-agent-authority.test.ts`, browser egress and workflow regression suites.

This is useful for lightweight server-side browser tasks and as a reference for bounded observe/act loops. It is not a customer-isolated provider-hosted desktop: it cannot provide general terminal access, application windows, desktop streaming, mouse/keyboard control of a full operating system, durable cloud session recovery or provider usage reconciliation.

### 4.5 Personal-device control

Status: **partially complete/reusable, but distinct from NEXUS.**

Reusable implementation:

- `artifacts/api-server/src/lib/device-control/index.ts` and `artifacts/api-server/src/routes/device-control.ts` — pairing, scoped permissions, jobs, emergency stop/resume, control sessions, capabilities and evidence.
- `artifacts/desktop/control-agent/agent.mjs` — reference local agent.
- `artifacts/desktop/README.md` documents exact supported/unsupported actions.

The reference agent truthfully implements system information, opening URLs/browser/search pages, notifications, scoped file operations and best-effort screenshots. It does not implement shell commands, browser DOM control, mouse control, keyboard control, credential access or hidden persistence. Production local control also requires signed installers, OS permissions, service/update hardening and platform acceptance.

NEXUS integration point: reuse scoped permissions, audit and user-consent patterns. Do not treat personal-device control as provider-hosted cloud computing and do not merge the two trust models.

### 4.6 Business workspaces, context and tenant isolation

Status: **verified complete for existing business architecture; partially complete for computing.**

Reusable implementation:

- `artifacts/api-server/src/lib/business-context.ts` — canonical owner/business/workspace resolution and frozen context for jobs/events.
- `lib/db/src/schema/businesses.ts`, `business_workspaces.ts` — business and workspace persistence.
- `artifacts/api-server/src/lib/unified-workspace/` — workspace/project/asset/health infrastructure.
- Isolation tests include `workspace-isolation.test.ts`, `phase27-empire-isolation.test.ts`, `memory-engine-business-isolation.test.ts`, `engine-tenant-isolation.test.ts` and others.

NEXUS integration point: every compute session must carry canonical user/business/workspace/task context and be tested with the same isolation discipline.

Gap: no compute-specific files, browser profiles, usage, financial records, session resources or artifacts are bound to workspaces.

### 4.7 Builder, software engineering and business lifecycle

Status: **verified complete for current backend scope; partially complete for compute-backed execution.**

Reusable implementation/evidence:

- Phase 29 software engineering backend and tests.
- Phase 30 unified Builder backend and tests.
- Phase 32 business import.
- Phase 33 APEX adaptive intelligence.
- Phase 34 continuous intelligence.
- Phase 35 financial growth missions.
- Phase 36 unified business lifecycle.
- Phase 45 acceptance matrix maps 70 mandatory existing-platform scenarios.

NEXUS integration point: compute sessions should become an execution resource available to these systems when a full isolated computer is necessary. They must not replace Builder, Software Factory, APEX, lifecycle orchestration or existing native tools.

Gap: no genuine provider-hosted build/test/artifact environment exists yet.

### 4.8 Connection Hub, provider gateway and custom capabilities

Status: **verified complete for current connector scope; integration pattern reusable.**

Reusable implementation:

- `artifacts/api-server/src/lib/connectors/` — connector registry and implementations.
- `artifacts/api-server/src/lib/provider-gateway/` — operation contracts, validation, authority classification, cost notes and execution evidence.
- `artifacts/api-server/src/lib/universal-connections/` and `custom-integrations/` — integration assistance and approved generated capabilities.

Important boundary: this provider gateway is for business/service connectors. E2B is infrastructure for compute environments and should be implemented behind a compute-specific provider adapter boundary, while reusing the same contract validation and evidence discipline.

### 4.9 Payments, subscriptions, wallet credits and Stripe

Status: **partially complete and highly reusable; current AI credit ledger is not NEXUS-compliant computing credit infrastructure.**

Reusable implementation:

- `artifacts/api-server/src/lib/stripe.ts` — server-side Stripe client.
- `artifacts/api-server/src/routes/subscriptions.ts` — subscription checkout, webhook verification, processed-event idempotency, user resolution, wallet top-up fulfillment, blueprint fulfillment, refunds, chargebacks and admin notifications.
- `lib/db/src/schema/processed_stripe_events.ts` — Stripe event replay protection.
- Tests include `stripe-payment-lifecycle.test.ts`, `stripe-webhook-retry.test.ts`, `stripe-revenue-refunds.test.ts` and `blueprint-payment-reconciliation.test.ts`.

Existing AI credit behavior:

- `artifacts/api-server/src/lib/credits.ts` — monthly credits plus wallet credits, integer credit deduction and wallet tiers.
- Wallet tiers grant bonus credits per dollar, which is appropriate for AI usage packaging but conflicts with NEXUS zero-markup cost-pass-through computing credits.
- `lib/db/src/schema/credit_transactions.ts` stores integer credit amounts, not fixed-precision dollar-denominated compute purchasing power.
- No compute reservation, reconciliation, fixed-precision immutable ledger, compute receipt or separate compute financial boundary exists.

NEXUS integration point: extend the existing Stripe/payment architecture and reuse webhook/idempotency/reversal patterns. Add a compute-credit ledger as part of the same financial architecture, without reusing the AI wallet denomination as if it were compliant computing credit and without creating a competing payment platform.

### 4.10 OMEGA workforce

Status: **verified complete for TITAN workforce control-plane scope; partially complete for NEXUS.**

Reusable implementation:

- `artifacts/api-server/src/lib/omega-workforce/` — 150-agent catalog/control plane, runtime job execution, authorization, quality review, events and exact-cent internal budget fields.
- `phase38-omega-workforce.test.ts` and `phase39-ash-omega-communication.test.ts` passed in TITAN evidence.
- Metadata explicitly states OpenRouter only, controlled execution triggers, durable runtime substrate and no protected merge/production deploy/real-money activation.

NEXUS integration point: allocate compute sessions task-by-task through existing OMEGA jobs and communication controls, with a separate owner engineering compute budget. Do not provision 150 permanent paid computers.

Gap: no OMEGA compute allocation, provider usage attribution or owner compute budget integration exists.

### 4.11 SGG Exchange and secure transfers

Status: **verified complete for implemented sandbox/backend scope; not real-world activation.**

Reusable implementation:

- `artifacts/api-server/src/lib/sgg-exchange/` — marketplace, valuation, listings, service agreements and sandbox fulfillment.
- `artifacts/api-server/src/lib/secure-transfers/` — secure transfer lifecycle, evidence, disputes and recovery.
- Tests in `phase40-sgg-exchange.test.ts` and `phase41-secure-transfers.test.ts`.

NEXUS integration point: acquisition diligence and transfer workflows may use compute environments for authorized research/verification, but live settlement, custody, legal transfer and provider mutation remain external/approval-gated.

### 4.12 Monitoring, owner controls and security

Status: **verified complete for existing platform scope; compute-specific controls missing.**

Reusable implementation:

- `artifacts/api-server/src/routes/admin.ts` — operational, credit, OpenRouter, infrastructure and platform analytics.
- `artifacts/api-server/src/routes/monitoring.ts` — system/business health and self-healing read models.
- `docs/engineering/titan/phase44-security-assessment.json` — 29 general security controls mapped/covered.
- `artifacts/api-server/src/lib/auth.ts`, ownership governance, SSRF guard, public-network policy, rate limiting and credential encryption.
- `artifacts/api-server/src/routes/command-center.ts` — owner command-center context and ASH turn contract.

NEXUS integration point: extend owner/admin monitoring with compute provider expenditure, active environments, reservations, reconciliation, idle resources, failures and emergency controls, while preserving customer privacy.

Gap: no compute telemetry, global compute spending controls, viewport privacy controls, compute audit model or compute owner command-center data exists.

### 4.13 API/events/frontend integration preparation

Status: **partially complete.**

Reusable implementation:

- Phase 43 complete static contract map and generated OpenAPI/client flow.
- ASH Live WebSocket server at `artifacts/api-server/src/lib/ash-live/server.ts`.
- Visualization contracts in `artifacts/api-server/src/lib/visualization-contracts/` and routes.
- Command-center protocol in `artifacts/api-server/src/routes/command-center.ts`.

NEXUS integration point: compute center, Builder compute tabs, workspace compute state, billing center, permissions center, owner compute monitoring and Unreal/ASH compute status events must be added to the existing OpenAPI/capability/event contract flow.

Gap: no authentic desktop streaming, compute input arbitration, compute terminal/files APIs or compute usage/credit read models exist.

## 5. Explicit NEXUS implementation absence check

A source/schema search found no implementation for:

- `computing_credit`
- `virtual_computer`
- `cloud_computer`
- `desktop_stream`
- `provider_session`
- `computer_session`

No literal NEXUS/E2B product implementation was found. Historical documentation and hash strings contain accidental substring matches only; they are not implementations.

## 6. Overlaps, conflicts and duplication risks

| Area | Finding | Required resolution |
|---|---|---|
| Personal-device control vs cloud computers | Both involve screenshots/files/control concepts but have different ownership, trust, persistence and provider-cost models. | Reuse scoped action/audit patterns, but keep device control and provider-hosted compute separate. |
| Server-side browser agent vs cloud browser | Existing browser agent overlaps web navigation but cannot provide full desktop computing. | Use it for lightweight eligible tasks; use compute only when isolation/full OS/browser profile/terminal/GUI is required. |
| Connector provider gateway vs compute provider gateway | Naming overlaps, but connector operations and cloud machine lifecycle are different domains. | Reuse contract/evidence discipline while implementing a compute-specific adapter boundary. |
| AI credits vs computing credits | Current wallet uses integer AI credits and bonus/markup tiers; NEXUS requires fixed-precision zero-markup dollar-denominated prepaid compute credits. | Add compute-specific fixed-precision ledger/reservation/reconciliation inside the existing financial architecture; do not silently reinterpret AI credits. |
| OpenRouter usage cost vs compute cost | Both are provider costs but different meters and payers. | Keep separate usage tables and reconcile separately; link them only through mission/task attribution. |
| ASH/visualization state vs real viewport | Existing avatar/visualization events can represent status but are not proof of computer activity. | Visualization may consume genuine compute events; never use it as a substitute for authentic streaming or operational evidence. |
| OMEGA internal budget vs customer compute credits | OMEGA engineering is platform/internal workforce cost. | Use separate owner-authorized engineering compute budget; never debit customer compute credits. |

## 7. Baseline validation evidence

Commands run at the baseline on this branch:

| Check | Command / source | Result |
|---|---|---|
| Migration reconciliation | `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/sbep_phase28_validation node scripts/pnpm-shim.cjs --filter ./scripts run db:migrate:check` | PASS — verified 50 migration records |
| Root typecheck | `node scripts/pnpm-shim.cjs run typecheck` | PASS — libs, api-server, web, mockup-sandbox and scripts typecheck completed with exit 0 |
| Full backend regression | `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/sbep_phase28_validation SESSION_SECRET=... CREDENTIAL_ENCRYPTION_KEY=... ./node_modules/.bin/vitest run --maxWorkers=3` from `artifacts/api-server` | PASS — 115 test files passed, 2 skipped; 672 tests passed, 5 skipped, 0 failed in 195.60s |

Historical but relevant prior evidence, not a substitute for the current run: TITAN Phase 45 local regression passed 676 tests with 1 intentionally skipped and 0 failed, then post-merge stabilization PR #112 fixed browser timing CI. Replit transfer acceptance verified dependencies, migrations, targeted API/web builds, health/readiness and authenticated dev flows in the original SGG workspace.

## 8. Known defects, limitations and security concerns

### Known gaps/defects relevant to NEXUS

1. No provider-hosted virtual computers exist.
2. No E2B SDK/adapter/credential/commercial validation exists.
3. No authentic desktop streaming/viewport or compute input arbitration exists.
4. No compute-specific fixed-precision prepaid credit ledger exists.
5. No compute reservation, usage metering, provider reconciliation or orphan cleanup exists.
6. No compute-specific deterministic spending authorization sequence exists.
7. No compute resource optimization, rate-card versioning or idle detection exists.
8. No compute-specific tenant isolation/security/recovery tests exist.
9. No NEXUS frontend integration contracts exist.
10. Existing device control is truthful but limited; it does not provide unrestricted desktop control.
11. Existing exchange/transfer implementation is sandbox/backend scoped; real-money/legal activation remains external.
12. In Replit, the root recursive build still requires unavailable desktop Tauri/cargo tooling; targeted API and web artifact builds pass. This is an environment/toolchain limitation, not a NEXUS backend failure.

### Security concerns that must be designed into NEXUS

- Provider API keys must remain server-side and never enter frontend, virtual computers, logs or customer artifacts.
- Viewport streams must not be public and must protect credential-entry/sensitive authentication screens.
- Website, terminal, file and application output must be treated as untrusted input and must not override system/financial/permission policy.
- Compute sessions need network restrictions, SSRF protection and data-exfiltration controls appropriate to authorized tasks.
- Input control requires arbitration so ASH and the customer cannot issue conflicting simultaneous control.
- Financial enforcement must be deterministic and fail closed before provider provisioning.
- Paused/suspended environments must not create uncontrolled storage or runtime cost.
- Owner monitoring must not imply unrestricted access to private customer screens, files or external credentials.

## 9. Dependency and external-blocker map

| Dependency / decision | Current status | Required owner/external action |
|---|---|---|
| E2B account/API key | Not present | Owner must authorize/create provider account and supply server-side credentials through secure configuration. |
| E2B commercial terms/pricing/embedded-use authorization | Not verified | Review current docs, pricing, terms and any required commercial authorization before live use. |
| E2B live tests | Blocked | Requires credentials and explicit permission to incur provider usage cost. |
| Stripe test/live verification for compute credits | Existing Stripe infrastructure present; compute-specific external verification not run | Owner-controlled Stripe environment/webhook credentials and payment-provider review. |
| Legal/accounting review of prepaid compute credits | Not supplied | Required before commercial credit policies are enabled. |
| Production deployment/Replit activation | Not authorized for NEXUS | Owner approval and controlled GitHub-to-Replit transfer after implementation/review. |
| Real-money marketplace/transfer/custody | External/legal scope | Owner/legal/payment-provider authorization; not part of autonomous backend activation. |

## 10. Traceability matrix

The detailed machine-readable matrix is `docs/engineering/nexus/phase1-requirements-traceability.json`. It currently contains 78 requirement records. Summary counts at generation time:

| Classification | Count | Meaning |
|---|---:|---|
| `verified_complete` | 1 | Existing OpenRouter-only inference boundary is already verified for current scope. |
| `partially_complete` | 38 | Strong reusable infrastructure exists, but NEXUS-specific integration is absent. |
| `missing` | 35 | No current implementation exists. |
| `externally_blocked` | 4 | Live/provider/commercial/legal/payment verification requires owner-controlled external authorization or credentials. |

These counts are reconciliation results, not implementation progress percentages.

## 11. Phase 1 conclusion

The existing SGG backend is broad, tested and suitable for reuse. The correct NEXUS path is integration, not replacement:

- ASH remains the central intelligence.
- OpenRouter remains the only inference gateway.
- Runtime jobs/scheduler own durable execution.
- Canonical business context and workspaces own business scoping.
- Stripe/webhook/payment infrastructure is extended rather than duplicated.
- Device control and browser automation are adjacent reusable capabilities, not cloud-computer substitutes.
- A compute-specific provider adapter, session manager, viewport, metering, reservation and reconciliation domain is required.

The baseline regression result is recorded above and has zero failures. No baseline defect blocks Phase 2 design; the blocking items are the missing NEXUS implementation and the explicitly external provider/payment/legal activation dependencies.
