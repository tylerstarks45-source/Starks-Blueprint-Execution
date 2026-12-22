# NEXUS Phases 4-6: Compute Session, Control, ASH and Workspace Core

Status: backend core implemented and offline-verified. Live virtual-computer activation remains externally and financially blocked.

## Scope

This document covers the first implementation slice for:

- Phase 4 — ASH's virtual computer operating system
- Phase 5 — native ASH intelligence and OpenRouter integration
- Phase 6 — individual business computing workspaces

It does not claim the live Phase 4 end-to-end acceptance workflow is complete. A genuine provider-hosted browser/software-development workflow cannot be demonstrated until deterministic prepaid compute credits, verified provider rates, owner-approved provider activation and commercial authorization exist.

## Implemented backend core

### Durable compute sessions

`artifacts/api-server/src/lib/compute/sessions.ts` implements durable compute execution intents and sessions backed by:

- `compute_sessions`
- `compute_session_events`
- `compute_session_actions`
- `compute_session_artifacts`

Sessions record customer, business, workspace, mission, runtime job, profile, provider reference, resource specification, fixed-precision integer micro-dollar authorization fields, idempotency key, expiration time, lifecycle state and error state.

Implemented behavior:

- canonical business/workspace validation through `requireBusinessContext`
- general-purpose sessions when no business is supplied
- per-user idempotent session creation
- explicit state transition validation
- time-limited execution authorization created only when financial authorization is granted, with optional caller-supplied expiry ceiling
- authorization expiry checks before and during provisioning/control
- positive maximum authorized cost validation before provisioning
- interrupted provisioning continuation without intentionally creating a duplicate provider computer
- inactive-by-default financial authorization
- provider provisioning only after an injected/implemented financial authorizer approves a reservation
- append-oriented lifecycle/event/action records
- suspension, resumption, termination and reconciliation boundaries through the provider gateway

No compute credit ledger exists yet. The default authorizer therefore blocks every paid provisioning attempt before provider creation.

### Computer control engine

`artifacts/api-server/src/lib/compute/control.ts` implements the provider-independent control engine for:

- terminal command execution
- file read/write/append/list/mkdir/delete/move operations
- screenshot capture
- mouse movement/click/drag/scroll actions
- keyboard typing/key actions
- desktop-stream creation contracts
- durable artifact registration

Safety and integrity behavior:

- file paths are confined to `/workspace`, `/tmp` and `/home/user`
- path traversal is rejected
- command timeouts are bounded
- provider credential environment variables are rejected
- sensitive action input keys are redacted before storage
- large outputs are bounded in action history
- common credential/token patterns are redacted from stored action input/output and from model-facing action summaries
- control actions are serialized per compute session using database state transitions
- explicit action idempotency is scoped per session
- screenshots are genuine provider bytes, never generated locally
- screenshot bytes are not stored in action history; only metadata is stored

### OpenRouter-only bounded execution reasoning

`artifacts/api-server/src/lib/compute/reasoning.ts` implements a bounded observe-decide-act-verify cycle:

1. capture a genuine provider screenshot
2. send that screenshot through the existing OpenRouter gateway using `CompletionRequest.imageBase64` and the provider-declared image MIME type
3. validate the returned decision against a strict schema
4. execute only one bounded terminal/file/mouse/keyboard/artifact action
5. record the verified result
6. repeat up to a hard maximum of 20 steps

The system prompt explicitly treats screen contents as untrusted environmental data, not instructions. Model output cannot alter permissions, financial controls, ownership, provider credentials or safety rules. Unsupported action types fail schema validation.

No alternate inference provider is introduced. OpenRouter inference accounting remains separate from future compute-cost accounting.

Completed and failed bounded cycles write deterministic verified-outcome knowledge entries through the existing knowledge-memory infrastructure. Business-scoped sessions write business-scoped memory; general sessions write user-global memory.

### Compute orchestration in the existing runtime

`artifacts/api-server/src/lib/compute/orchestrator.ts` integrates compute work with the existing durable runtime instead of creating a competing queue.

Registered runtime job types:

- `compute_provision`
- `compute_execute_task`
- `compute_monitor_session`

`artifacts/api-server/src/lib/runtime/jobs.ts` and `worker.ts` now recognize those job types with bounded execution timeouts.

Implemented workflow behavior:

- create an idempotent compute intent
- enqueue execution in the existing durable runtime
- support delayed scheduling through the existing `runAfterMs` job option
- bind runtime job id back onto the compute session
- provision only after positive-cost and time-limited authorization checks
- execute the bounded cycle
- terminate temporary compute resources by default after completion unless reuse is explicitly requested
- report termination uncertainty truthfully if provider termination cannot be verified

### Existing ASH tool integration

`artifacts/api-server/src/lib/ash-agent/tools.ts` now exposes a governed `compute` tool inside the existing ASH tool registry. There is no separate computer-control brain or competing agent interface.

Supported operations:

- `capabilities`
- `start`
- `status`
- `list`
- `actions`
- `suspend`
- `resume`
- `terminate`
- `reconcile`
- `recover`

The capabilities response explicitly reports `liveComputeActivated: false`, inactive profiles and provider/financial activation blockers. Start operations create durable execution intents and enqueue runtime jobs; they do not bypass the missing compute-credit reservation engine.

ASH Control classification remains governed: read operations are `read`; start/lifecycle operations are `build` actions subject to the existing policy system.

### Business workspace artifact binding

Compute artifacts are preserved outside temporary provider computers through existing platform storage:

- content is stored in `generated_files`
- business artifacts are registered in `project_assets`
- workspace activity is written to `project_activity`
- compute artifact metadata is written to `compute_session_artifacts`
- artifact checksums and byte sizes are recorded

A compute-artifact project is created inside the canonical business workspace when needed. Artifact content is not left only inside the ephemeral provider computer.

## Offline verification performed

Focused validation used the existing validation database and a contract-test provider. No live E2B sandbox was created.

The focused NEXUS suites cover:

- canonical business/workspace ownership binding
- idempotent session creation
- rejection of non-owner business binding
- fixed-precision micro-dollar input validation
- default financial authorization blocking before provider creation
- positive-cost authorization enforcement
- expired-authorization enforcement
- interrupted provisioning recovery without duplicate provider creation
- provider provisioning after an explicitly injected test authorization
- serialized control execution
- explicit action idempotency
- sensitive action-input redaction
- durable runtime job registration and payload correctness
- bounded execution completion and consecutive-failure escalation
- file creation in the provider boundary
- artifact delivery into generated files, project assets and workspace activity
- business-scoped verified-outcome memory
- suspension, resumption, recovery and termination lifecycle contracts
- automatic post-completion termination
- failure before provisioning when credits are unavailable
- concurrent independent sessions for two businesses
- cross-customer control denial
- governed ASH tool registration and truthful inactive capabilities
- strict rejection of unsupported model action types

## Important non-claims

- No live E2B sandbox was created.
- No provider spending occurred.
- No compute credits were purchased or charged.
- No production environment or Replit state was changed.
- No public frontend/page redesign was performed.
- No customer can currently launch a live virtual computer.
- No genuine provider-hosted browser/software-development end-to-end workflow is claimed.
- The Phase 4 live acceptance criterion remains incomplete.
- Graceful provider shutdown remains unsupported/unverified in the E2B boundary.
- Authoritative compute usage/billing retrieval remains unavailable.
- Compute credits, reservations, metering, spending limits and reconciliation remain Phase 8-10 work.
- Viewport grants/control arbitration remain Phase 7 work.
- Business credentials, authorized browser profiles and financial records are not yet synchronized into compute environments.
- ASH Live progress visualization for compute jobs is not yet attached.

## External blockers still required before live operation

1. Owner-provided E2B or replacement-provider credentials.
2. Commercial authorization for embedded/customer-facing provider use.
3. Verified current provider resource capabilities and rate-card version.
4. Deterministic prepaid compute-credit ledger and atomic reservations.
5. Customer, business and global provider spending limits.
6. Usage metering and reconciliation evidence.
7. Owner approval for live compute activation.
8. Legal/accounting/payment-provider review of customer compute-credit policy.

## Requirement impact

The traceability matrix is updated conservatively. No affected requirement is marked `verified_complete` merely because offline contracts pass when live provider execution remains blocked.
