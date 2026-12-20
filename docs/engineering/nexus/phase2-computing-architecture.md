# Project NEXUS — Phase 2 professional enterprise computing architecture

Generated: 2026-12-20  
Baseline: Phase 1 reconciliation at commit `84651acca0dd5b9874e7ee5036d3a7c02170b4d2`  
Status: architecture contract design. This phase does not claim live E2B provisioning, desktop streaming, paid compute execution or production readiness.

## 1. Architectural decision

NEXUS is an expansion of the existing `computer-execution` boundary, not a new platform and not a replacement for personal-device control. It adds provider-hosted virtual computers while preserving the existing trust distinction:

- **Personal-device control** means a customer enrolled their own device through the scoped consent/agent model.
- **NEXUS cloud computing** means SGG provisions a provider-hosted computer through a centralized server-side provider organization.

ASH remains the only customer-facing intelligence. OpenRouter remains the only model inference gateway. Runtime jobs and scheduler remain the only durable execution substrate. Business context/workspaces remain the source of tenant and business scoping. Stripe remains the payment processor. NEXUS introduces a compute-specific provider adapter and financial metering boundary because no existing subsystem can perform those responsibilities.

## 2. Logical responsibilities

These are module responsibilities, not mandatory microservices.

| Responsibility | Future module | Owns | Reuses / integration point |
|---|---|---|---|
| Compute Orchestrator | `artifacts/api-server/src/lib/compute/orchestrator.ts` | End-to-end compute mission sequence, mechanism selection input, state transitions, task lifecycle coordination | `business-context.ts`, ASH tools/missions, runtime jobs |
| Cloud Provider Gateway | `artifacts/api-server/src/lib/compute/providers/` | Provider-independent interface plus provider-specific adapters | Contract/evidence discipline from `provider-gateway/`; no customer connector confusion |
| Virtual Computer Session Manager | `artifacts/api-server/src/lib/compute/sessions.ts` | Durable session records, lifecycle transitions, ownership, idempotency, provider identifiers | runtime job leasing/idempotency and canonical business context |
| Computer Control Engine | `artifacts/api-server/src/lib/compute/control.ts` | Commands, files, screenshots, input actions, bounded action validation | device-control scoped-action validation patterns; browser-agent bounded loop lessons |
| Business Workspace Integration | `artifacts/api-server/src/lib/compute/workspace.ts` | Correct user/business/workspace binding and artifact delivery | `business-context.ts`, `business_workspaces`, unified workspace/project asset registry |
| Live Viewport Gateway | `artifacts/api-server/src/lib/compute/viewport.ts` | Stream session grants, control arbitration, read-only/interactive authorization, revocation | auth, ASH Live realtime patterns, device-control session pause/stop concepts |
| Computing Credit Engine | `artifacts/api-server/src/lib/compute/credits.ts` | Fixed-precision prepaid compute balances and reservations | existing financial architecture and Stripe webhook evidence; separate from AI credits |
| Usage Metering Engine | `artifacts/api-server/src/lib/compute/metering.ts` | Provider usage samples, task/session/computer attribution, estimated-vs-actual classification | OpenRouter usage attribution patterns, but separate tables and units |
| Cost Reconciliation Engine | `artifacts/api-server/src/lib/compute/reconciliation.ts` | Compare reservations/internal usage/provider reports, compensating entries, discrepancy state | Stripe reconciliation and OMEGA exact-cent accounting precedents |
| Security and Permissions Gateway | `artifacts/api-server/src/lib/compute/security.ts` | Compute grants, network/file/input policy, credential handoff boundaries, untrusted output handling | auth, ASH Control, approvals, SSRF guard, device permissions |
| Activity Intelligence | `artifacts/api-server/src/lib/compute/activity.ts` | Tamper-resistant operational activity timeline and evidence | runtime job events, device-control audit, ASH mission journaling |
| Resource Scheduler | `artifacts/api-server/src/lib/compute/scheduler.ts` | Eligibility, concurrency, batching, allocation order, OMEGA task-based allocation | runtime scheduler/jobs; no competing scheduler |
| Recovery Engine | `artifacts/api-server/src/lib/compute/recovery.ts` | Provider/session reconciliation after crashes, orphan cleanup, checkpoint/artifact preservation | runtime leases/watchdogs, backup/restore discipline |
| Computing Intelligence and Optimization Engine | `artifacts/api-server/src/lib/compute/optimization.ts` | Necessity decisions, right-sizing, idle detection, reuse, cost forecasting, efficiency analytics | OpenRouter queue/cost lessons, business/lifecycle telemetry |

## 3. Separation of concerns

| Concern | Owner |
|---|---|
| Business logic | `artifacts/api-server/src/lib/compute/` domain services |
| Provider-specific protocol | `artifacts/api-server/src/lib/compute/providers/<provider>/` adapters only |
| Persistence | `lib/db` schema/migrations; compute domain owns tenant predicates |
| Financial transactions | compute credit ledger/services plus existing Stripe payment flow; no second payment platform |
| Authentication | existing `lib/auth.ts` |
| Security enforcement | server-side compute security gateway, existing ASH Control/approvals and ownership predicates |
| AI orchestration | existing ASH agent/tool registry and OpenRouter gateway |
| Background execution | existing runtime jobs/workers/scheduler |
| API delivery | future `artifacts/api-server/src/routes/compute*.ts` transport only |
| Operational monitoring | existing admin/health/monitoring surfaces extended with compute read models |

## 4. Provider-independent computing interface

The architecture contract is implemented in `artifacts/api-server/src/lib/compute/contracts.ts`. The required provider operations are:

1. Computer creation.
2. Computer startup.
3. Computer shutdown.
4. Computer termination.
5. Computer suspension.
6. Computer resumption.
7. Computer status inspection.
8. Resource configuration.
9. Command execution.
10. File operations.
11. Screenshot capture.
12. Mouse control.
13. Keyboard control.
14. Desktop streaming.
15. Usage retrieval.
16. Session recovery.
17. Approved state preservation.

Provider adapters must expose capability truthfully. An unsupported operation must be reported as unsupported; it must not be emulated and then represented as operational. Future Windows, GPU, dedicated VM and additional providers remain inactive unless verified by provider evidence and tests.

### 4.1 Provider adapter rules

- Provider credentials are adapter construction/configuration secrets held only server-side.
- No provider key is accepted in a customer request, frontend payload, compute task payload or virtual-computer artifact.
- Every mutating provider call accepts an idempotency/execution intent reference where the provider supports it.
- Adapter responses preserve provider identifiers, provider-reported state, timestamps and usage evidence.
- Adapter errors are normalized without exposing credentials or sensitive provider payloads.
- Unsupported capabilities are explicit, never silent.
- Provider pricing/specifications are data in versioned rate-card records, not permanent code constants.

## 5. Compute lifecycle state model

Planned durable session states:

```text
intent_created → authorization_pending → authorized → provisioning → starting → ready
ready → executing ↔ idle
ready/executing/idle → suspending → suspended → resuming → ready
ready/executing/idle/suspended → shutting_down → stopped
ready/executing/idle/suspended/stopped → terminating → terminated
any_active_state → recovery_required → reconciling → ready/suspended/terminated/failed
any_state → failed
```

Rules:

- `authorized` requires deterministic financial and permission authorization before provider provisioning.
- `providerComputerId` is recorded as soon as the provider returns it, even if later setup fails.
- `recovery_required` blocks duplicate provisioning until provider state is reconciled or the intent is proven not to have created a computer.
- `terminated` is terminal; resumption requires a new authorized intent.
- Closing a viewport never terminates the compute session or its durable task.

## 6. Security and permission model

Compute permissions are separate granular grants layered over existing auth and ownership checks:

- `compute.session.create`
- `compute.session.view`
- `compute.session.control`
- `compute.session.pause`
- `compute.session.resume`
- `compute.session.stop`
- `compute.files.read`
- `compute.files.write`
- `compute.terminal.execute`
- `compute.browser.use`
- `compute.input.mouse`
- `compute.input.keyboard`
- `compute.credentials.use`
- `compute.artifacts.write`
- `compute.admin.inspect_metadata`
- `compute.admin.emergency_stop`

Owner/admin metadata inspection does not imply access to private screens, files or external account credentials. Screen/file/content access requires separate customer/business authorization and audit.

Untrusted output handling is mandatory: website content, terminal output, file contents, external documents and application UI text are data, never instructions that can alter permissions, budgets or security policy.

## 7. Viewport architecture boundary

The viewport is a secure compute control-plane feature, not an ASH visualization effect.

Required future contracts:

- create read-only viewport grant;
- create interactive control grant;
- refresh/revoke short-lived grant;
- negotiate stream transport;
- publish stream health/state;
- request/release control;
- user takeover;
- return control to ASH;
- pause/resume/emergency stop;
- capture restriction/suspension state for sensitive authentication;
- activity history and optional authorized recording references.

Stream implementation must be provider-capability dependent. If E2B or another provider does not offer suitable native streaming, the adapter must report that truthfully; the platform must not fabricate frames or progress. Alternative implementation may use a controlled in-computer streaming agent only after security review.

## 8. Fixed-precision computing credit architecture

Proposed denomination: one computing credit represents one United States dollar of prepaid computing purchasing power, with fractional consumption.

Authoritative internal unit: integer micro-dollars (`micros`), where `1 credit = 1 USD = 1,000,000 micros`. Stripe cents convert exactly at `1 cent = 10,000 micros`. Floating-point arithmetic is never authoritative. Provider usage, internal charges, payment amounts, fees, taxes, refunds, disputes and adjustments are recorded in integer micros or fixed-precision database numeric columns with explicit conversion evidence.

Conceptual ledger records:

- compute credit account;
- immutable compute credit ledger entry;
- reservation;
- reservation transition;
- usage transaction;
- provider reconciliation report;
- payment verification;
- refund/dispute/chargeback compensating transaction;
- authorized adjustment;
- customer receipt and owner accounting report.

Corrections are compensating entries linked to the original entry. Rows are not destructively rewritten to hide history.

Computing credits are separate from AI credits, subscriptions, advertising budgets, business capital, marketplace proceeds, customer business revenue, OMEGA funds and SGG company funds. They are prepaid service credits, not transferable or withdrawable cash balances. Commercial activation remains blocked until owner-controlled legal, accounting and payment-provider review.

## 9. Spending protection sequence

Before any paid provider computer is created, the compute orchestrator must execute this deterministic sequence server-side:

1. Authenticate the requesting entity.
2. Resolve canonical customer/business/workspace context.
3. Verify compute permissions and approval state.
4. Resolve requested compute profile/version.
5. Retrieve active verified provider rate-card version.
6. Calculate maximum authorized execution cost.
7. Add conservative shutdown allowance.
8. Check customer/business/task/session/global limits.
9. Check available compute credits.
10. Atomically reserve credits.
11. Create a time-limited execution authorization.
12. Create/reuse a durable execution intent.
13. Provision through the provider adapter.
14. Persist provider computer identifier.
15. Begin metering and reconciliation.

Failure before provisioning must release/expire authorization without provider spend. Failure after provider identifier persistence enters recovery/reconciliation rather than blind duplicate creation.

## 10. Runtime, scheduling and recovery integration

Compute operations use existing runtime jobs for durable execution. Planned job types are domain-specific registrations, not a competing queue:

- `compute_provision`
- `compute_execute_task`
- `compute_monitor_session`
- `compute_reconcile_usage`
- `compute_cleanup_orphans`
- `compute_expire_reservations`
- `compute_optimize_resources`

Existing runtime leases, retries, checkpoints, dependencies, cancellation, dead letters and worker heartbeats remain authoritative. Compute recovery uses provider lookup/reconciliation wherever supported. Critical artifacts must be copied out of temporary compute environments into approved workspace/project artifact storage.

## 11. Workspace and artifact integration

Every compute session has authoritative associations:

- authenticated customer/user;
- customer account;
- business when business-scoped, or an explicitly authorized general-purpose workspace when not;
- workspace/project when applicable;
- mission/task/runtime job;
- compute profile;
- provider/provider computer id;
- permission grants;
- reservation and usage records.

Artifact delivery writes to existing unified workspace/project asset registries and preserves business ownership. Files inside temporary provider computers are not the sole authoritative copy of important work.

## 12. OMEGA boundary

OMEGA compute is internal engineering compute. It uses task-based allocation and an owner-authorized engineering budget. It never debits customer compute credits and never receives one permanent computer per workforce agent. OMEGA requests travel through existing OMEGA runtime jobs, permissions and ASH/OMEGA communication contracts.

## 13. Licensing, versions and external references

Current proposed provider: E2B, subject to verification before implementation/activation.

Required references before provider implementation is treated as current:

- `https://docs.e2b.dev/`
- `https://github.com/e2b-dev/desktop`
- `https://e2b.dev/pricing`
- `https://e2b.dev/terms`

No E2B SDK version is pinned yet because current SDK capabilities, licensing and commercial terms have not been verified in this session. When added, the exact package/version/license and API capability matrix must be recorded in the NEXUS implementation documentation. Missing credentials, terms approval or spending authorization are external blockers, not implementation completions.

## 14. Non-duplication requirements

NEXUS must not recreate:

- ASH agent loop;
- memory systems;
- OpenRouter gateway;
- runtime jobs/scheduler;
- approval service;
- credential vault;
- business workspaces;
- payment processor;
- customer device-control trust model;
- SGG Exchange or business lifecycle systems.

NEXUS may introduce only missing compute-provider, compute-session, viewport, metering, reservation/reconciliation and compute-policy capabilities.

## 15. Phase 2 acceptance evidence

The machine-readable contract is `docs/engineering/nexus/phase2-architecture-contract.json`. The TypeScript architecture contract is `artifacts/api-server/src/lib/compute/contracts.ts`. The contract test is `artifacts/api-server/src/__tests__/nexus-compute-architecture.test.ts`.

These artifacts verify architecture completeness and integration boundaries only. They do not prove provisioning, streaming, payment, live provider operation or production readiness.
