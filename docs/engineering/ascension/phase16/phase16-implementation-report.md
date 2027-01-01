# STARKS GLOBAL GROUP — PROJECT ASCENSION PHASE 16 IMPLEMENTATION REPORT

## 1. Implementation summary

Phase 16 completes the next durable-execution layer by reconciling and extending the existing PostgreSQL-backed runtime rather than introducing a competing workflow engine. Before this phase, runtime jobs already had durable ownership, dependencies, leases, checkpoints, retries, cancellation, pause/resume and dead letters; ASH missions already had lease recovery and pre-side-effect action journaling; and the business-event system already had transactional outbox infrastructure. The remaining gaps were that scheduled work executed inside the scheduler loop, scheduler advancement/execution was not one recoverable durable occurrence, runtime claiming had no cross-type tenant fairness control, the Automation Execution Brain manually assembled parent/child jobs, and operational monitoring did not expose tenant saturation.

The implementation provides:

- a validated durable workflow compiler that compiles dependency graphs into the existing runtime-job DAG;
- deterministic compile fingerprints and scoped idempotency keys so recompilation after interruption reconstructs the same workflow mapping instead of enqueueing duplicates;
- dependency validation for duplicate, missing, self-referential and cyclic tasks before any job is materialized;
- owner-scoped workflow inspection and cancellation helpers using existing runtime job state;
- explicit ASCENSION execution-state vocabulary and truthful mission-state mapping;
- strict per-tenant active-job fairness in atomic runtime claims, including simultaneous claims across different job types;
- scheduler occurrence materialization into durable `scheduled_task` runtime jobs;
- atomic advancement of `scheduled_tasks.next_run_at` in the same transaction as occurrence-job insertion;
- exactly-once queue-materialization semantics for a scheduled occurrence, including terminal receipt reconciliation when a schedule is manually rewound;
- runtime worker dispatch for `scheduled_task` jobs with checkpoints and cooperative cancellation before potentially external actions begin;
- conservative single-attempt handling for scheduled occurrences because connector/publish actions may have uncertain external effects;
- dead-letter metadata marking scheduled tasks as requiring reconciliation before repetition;
- admin operational visibility for tenant fairness configuration and current active-job usage;
- Automation Execution Brain integration through the shared compiler contract;
- an actual externally terminated worker-process acceptance fixture proving checkpointed lease recovery on a replacement worker;
- updated durable-execution operator documentation and structural Phase 43 contract-verification evidence.

No Temporal, LangGraph, second workflow database, duplicate orchestration control plane, external provider runtime, dependency package or production worker service was added.

## 2. Exact changed source paths

Implementation paths:

- `artifacts/api-server/src/lib/runtime/durable-workflows.ts`
- `artifacts/api-server/src/lib/runtime/scheduled-task-execution.ts`
- `artifacts/api-server/src/lib/runtime/jobs.ts`
- `artifacts/api-server/src/lib/runtime/worker.ts`
- `artifacts/api-server/src/lib/runtime/scheduler.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/engineering-brain-implementations.ts`
- `artifacts/api-server/src/routes/runtime.ts`

Validation paths:

- `artifacts/api-server/src/__tests__/ascension-phase16-durable-execution.test.ts`
- `artifacts/api-server/src/__tests__/fixtures/phase16-crashing-worker.ts`
- `artifacts/api-server/src/__tests__/runtime-durable-execution.test.ts`
- `artifacts/api-server/src/__tests__/scheduled-authority.test.ts`

Operator/contract evidence paths:

- `docs/engineering/titan/phase25-durable-execution.md`
- `docs/engineering/titan/deployment-procedures.md`
Documentation/ledger paths:

- `docs/engineering/ascension/phase16/ascension-durable-execution-ledger.json`
- `docs/engineering/ascension/phase16/phase16-implementation-report.md`

No database migration was added because the existing runtime-job, worker, dependency, event, dead-letter, scheduler-state, mission and action-journal tables already provide the required persistence primitives. No dependency manifest or frontend runtime source was changed. No Replit workspace file was changed.

## 3. Architecture decisions

### 3.1 Existing PostgreSQL runtime remains the authoritative execution store

Phase 16 uses the existing `runtime_jobs`, worker, dependency, event and dead-letter tables as the single runtime-orchestration store. Temporal and LangGraph were evaluated in earlier architecture work and were not installed. Temporal would require a separate operational control plane and migration strategy; LangGraph would duplicate orchestration state without supplying the missing externally consistent side-effect semantics. The measured gap was integration and conservative recovery, not absence of durable queue primitives.

### 3.2 The workflow compiler is an idempotent compilation façade, not another engine

`compileDurableWorkflow` validates a small JSON-serializable DAG, canonicalizes task/dependency ordering, hashes the immutable plan, and materializes each task as a scoped idempotent runtime job. Runtime dependencies enforce execution order. Recompiling the same plan returns existing job IDs, allowing callers to reconstruct the mapping after process interruption without a duplicate workflow-state database.

Workflow keys are part of the immutable plan identity. A caller that intentionally changes a plan must treat it as a new workflow/revision rather than relying on silent mutation of in-flight work.

### 3.3 Scheduler leadership and worker execution are separate durable boundaries

The scheduler remains single-leader through its existing advisory-lock runner. It now materializes due occurrences into the durable queue and advances the schedule in the same database transaction. If the scheduler crashes before that transaction commits, the occurrence remains due and a later scheduler pass can materialize it. If it crashes after commit, the durable job receipt exists. Runtime workers execute the occurrence independently with leases, heartbeats, timeouts and checkpoints.

### 3.4 Exactly-once external execution is not claimed

Queue materialization is idempotent, but external side effects are not claimed to be exactly-once. Scheduled connector/publish actions can be uncertain if a worker crashes after invoking a provider and before recording the result. Scheduled occurrences therefore use one runtime attempt; crash/timeout dead letters require reconciliation before any replay. Controlled failures returned by the action itself still use the pre-existing scheduled-task backoff lifecycle because those outcomes are known.

ASH missions remain the stronger external-effect path because action intent/result journaling can distinguish completed, uncertain and retryable outcomes. The mission acceptance fixture verifies recovery without repeating a completed provider call.

### 3.5 Tenant fairness is enforced inside the atomic claim transaction

`RUNTIME_JOB_TENANT_CONCURRENCY` defaults to 8 active jobs per user and is bounded to 1–64. Tenant-cap filtering happens before candidate ranking, so a saturated tenant cannot hide runnable work for other tenants. The final claim takes the type-scoped lock and then the selected tenant's transaction advisory lock before atomically reselecting the current best candidate for that same type and tenant; stale candidates therefore cannot bypass ordering, and the claim cannot shift to a tenant whose lock was not acquired. This prevents simultaneous claims for different job types from jointly exceeding the tenant cap, prevents a claim from shifting to a tenant whose lock was not acquired, and preserves the existing per-type cap.

### 3.6 Runtime events are evidence, not the correctness authority

Runtime-job state transitions and dead-letter rows are committed transactionally in the job tables. Runtime job events are observability evidence; failure to append observability does not alter the authoritative job state. Existing business domain events remain the transactional outbox for domain-event consumers. No duplicate event bus was introduced.

## 4. Existing functionality preserved

The initialized cognitive inventory remains **25 brains**, **139 capabilities**, and **430 extension points**. Existing functionality preserved includes:

- runtime-job ownership validation, payload/checkpoint bounds, priorities, dependencies, scoped idempotency, leases, heartbeats, timeouts, pause/resume, cancellation and dead-letter sanitization;
- worker capacity and per-type concurrency controls;
- mission leases, step checkpoints, owner pause/cancel states, advisory-lock execution and action journaling;
- transactional business-domain-event outbox behavior;
- scheduler advisory-lock leadership and all existing periodic subsystems;
- scheduled connector/publish authority re-evaluation through ASH Control at execution time;
- existing scheduled-task controlled-failure backoff, disablement and notification behavior;
- social-post scheduler behavior;
- OpenRouter as the exclusive inference gateway;
- all lower ASCENSION phases through Phase 15.

No existing endpoint, job type, migration, worker entrypoint or scheduler subsystem was removed.

## 5. Actual execution evidence

The focused controlled acceptance suite demonstrates the following actual operations against disposable SCRAM-authenticated PostgreSQL databases:

1. compiles a two-task workflow and proves dependency ordering before execution;
2. recompiles the same plan with reordered task/payload object keys and receives identical compile fingerprints and job IDs;
3. rejects cyclic, missing and self-referential dependency graphs before materializing work;
4. blocks a child job until its parent completes;
5. cancels queued workflow jobs through owner-scoped workflow cancellation;
6. enforces the per-tenant cap for saturated sequential work;
7. enforces the same cap across simultaneous claims for different job types;
8. completes the parent of a two-stage compiled workflow;
9. starts a separately bundled Node worker process for the child;
10. persists a real checkpoint from that process;
11. externally terminates the worker process with `SIGKILL` after the checkpoint commit;
12. waits for the real lease expiry and reclaims the lease;
13. fast-forwards only the persisted retry backoff in the test fixture;
14. recovers the child on a replacement worker and completes it;
15. verifies the completed parent cannot be completed again through its stale claim;
16. verifies post-recovery workflow inspection is completed and preserves the checkpoint stage;
17. recompiles the workflow after recovery and receives the same job IDs;
18. queues the same scheduled occurrence only once across repeated scheduler passes;
19. executes that occurrence through the runtime worker job path with checkpoint evidence;
20. rewinds the schedule to a completed occurrence and verifies the terminal idempotent receipt is reconciled without another job;
21. expires a later scheduled occurrence lease and verifies single-attempt dead-letter reconciliation metadata instead of uncertain repetition;
22. recovers a multi-stage mission after lease loss;
23. verifies the mission completes while its controlled provider side effect is invoked exactly once;
24. verifies admin-only operational monitoring includes tenant fairness data while non-admin access remains forbidden.

No live provider inference, paid provider call, real publishing action, production worker mutation or external account change was used.

## 6. Tests executed

Validation executed or regenerated locally on the Phase 16 implementation source:

1. Focused durable-execution harness covering `ascension-phase16-durable-execution.test.ts`, `ascension-phase06-engineering-brains.test.ts`, and `scheduled-authority.test.ts` against disposable SCRAM-authenticated PostgreSQL databases.
2. Full isolated backend convergence harness: `sh scripts/test-convergence-backend-isolated.sh`.
3. API TypeScript typecheck: `cd artifacts/api-server && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`.
4. Workspace/library TypeScript typecheck: `node scripts/pnpm-shim.cjs run typecheck:libs`.
5. Web production build: `node scripts/pnpm-shim.cjs --filter @workspace/web run build`.
6. Phase 43 contract-map regeneration and structural verification.
7. Sanitized diff secret scan and whitespace validation.
8. Machine-readable ledger JSON validation.

## 7. Tests passed, failed and skipped

Final controlled validation results:

- Focused Phase 16/runtime-durability/Automation/scheduler harness: **45 passed / 0 failed / 0 skipped across 4 passed files**.
- Focused harness migration validation: **67/67 migration records verified in both disposable SCRAM-authenticated PostgreSQL databases**.
- Full isolated ordinary regression: **1,035 passed / 2 intentionally skipped / 0 failed across 152 passed files and one skipped file**.
- Worker/TEI convergence regression: **3 passed / 0 failed / 0 skipped across 2 passed files**.
- Full harness migration validation: **67/67 migration records verified in both disposable ordinary and worker/TEI databases**.
- API TypeScript typecheck: passed.
- Workspace/library TypeScript typecheck: passed.
- Web production build and prerender: passed.
- API production build, including `dist/worker-index.mjs`: passed inside both focused and full harnesses.
- Phase 43 structural contract verification: passed with **1,692 operations**, **1,521 path entries**, and zero missing scanned operations.
- Machine-readable ledger JSON validation: passed.
- Sanitized secret scans of the implementation diff and new Phase 16 files: passed with zero unregistered findings.
- `git diff --check`: passed.

Validation failure/repair history: an intermediate full run had one cascading fixture-user cleanup deadlock in the pre-existing Phase 04 cleanup path while parallel tests were active. The Phase 16 fixture no longer performs unnecessary cascading user deletion in its disposable database. A later review pass found that tenant-safe exact-candidate claiming had not preserved same-type stale-candidate reselection; the implementation now constrains dynamic reselection to the locked tenant and the expanded runtime-focused harness passes. The final full isolated run then passed with zero failures. The two ordinary-suite skips are pre-existing intentional external-provider skips unrelated to Phase 16.

## 8. Security verification

Security controls implemented or preserved:

- workflow plans are strict-schema validated, bounded to 20 tasks, and must be JSON serializable;
- dependency ownership remains scoped to the same user/business/system ownership context;
- workflow inspection and cancellation require the owning user;
- runtime enqueue ownership validation is unchanged;
- tenant fairness cannot be bypassed through simultaneous cross-type claims;
- `GET /api/runtime/operations` remains admin-only; non-admin access is verified as forbidden;
- the admin tenant-fairness response exposes user IDs and active counts only to administrators;
- scheduler payloads contain task/occurrence references rather than duplicated connector credentials or full action parameter copies;
- scheduled authority is re-evaluated at execution time through the existing connector scope and ASH Control policy;
- cooperative cancellation is checked before a potentially external scheduled action starts;
- dead-letter payload sanitization remains active;
- scheduled-task dead letters are explicitly marked for external reconciliation before repetition;
- no credential, token or provider secret is logged or committed;
- no direct provider inference path was added;
- no unrestricted shell, host credential exposure, deployment, financial transaction or external account mutation was added;
- sanitized secret scanning is part of the final checkpoint evidence.

## 9. Cost and performance evaluation

- No new inference path or model cost was introduced.
- Workflow compilation is bounded to 20 tasks and 20 dependencies per task.
- Runtime claims now perform bounded count queries and short advisory-lock transactions. The tenant lock serializes only same-tenant claim attempts and is held only for the atomic claim transaction.
- The scheduler examines at most 50 due tasks per pass, unchanged in batch size; each due row now performs one indexed-runtime-job lookup and one durable enqueue transaction rather than executing provider work inline.
- Moving scheduled execution out of the scheduler loop prevents a slow connector/publish action from blocking unrelated scheduler subsystems.
- Existing payload, checkpoint, retry, timeout, worker-capacity and per-type caps remain active.
- No database index migration was added. Existing `runtime_jobs_user_idx`, status/run-after and lease indexes support the new operational paths at expected controlled scale; very high tenant/job volume may justify a composite user/status index in a later measured migration.

## 10. Frontend contract updates

No new public owner-facing endpoint was added. The existing admin-only `GET /api/runtime/operations` JSON object now includes:

- `tenantFairness.maxActivePerTenant`
- `tenantFairness.activeByTenant`

The OpenAPI operation already uses the compatible generic JSON-object contract, so generated React/Zod client regeneration produced no endpoint-shape change. Phase 43 contract-map regeneration/verification reports **1,692 operations** and **1,521 path entries** with zero missing scanned operations. The capability inventory was structurally verified; because no endpoint or typed schema changed, the existing generated inventory and clients did not require a committed regeneration diff.

No frontend runtime page was changed. Existing owner runtime-job endpoints remain the user-facing job control surface; workflow compilation is currently an internal cognitive/runtime contract rather than a public workflow-design API.

## 11. Remaining limitations

- Durable queue materialization is idempotent, but exactly-once external provider execution is not claimed.
- A crashed scheduled occurrence dead-letters for reconciliation rather than automatically repeating. This is intentional for connector/publish uncertainty but means manual or future evidence-based reconciliation is required before replay.
- The workflow compiler currently supports at most 20 tasks per compiled graph and is an internal backend contract. There is no public workflow-design REST surface or frontend canvas in this phase.
- `created` and `validating` are transient compile-time states; persisted inspection begins once runtime jobs exist. Approval/external waiting states are authoritative in missions and truthfully mapped rather than fabricated for runtime-only jobs.
- Runtime job events are observability, not a second transactional outbox. Business domain events remain the transactional outbox for domain consumers.
- Multi-process recovery is proven through an actual externally terminated bundled worker process in disposable infrastructure; no production multi-replica infrastructure was deployed.
- Provider outages, rate limiting, network interruption, approval pauses, budget exhaustion and user cancellation remain governed by the existing subsystem-specific runtime, mission, credit and approval controls; this phase does not claim universal provider-specific reconciliation for every external service.
- Temporal/LangGraph remain unevaluated for production migration beyond the existing architecture decision; neither was installed because the measured implementation gap did not justify a second control plane.

## 12. Reviewed source checkpoint

Controlled implementation commit: `f4e076ed05d965acdbe28fbbc464f5bb177ca123`

Reviewed implementation tree: `4df75c99e060c381cd0d9ccd41095b16c2f1bc42`

Branch: `devin/1798719000-ascension-phase16-durable-execution`

The checkpoint is the committed source state produced after the final isolated regression, focused runtime harness, typecheck, build, contract verification, diff validation and secret scans recorded above. No production deployment, external live inference, financial transaction, public registration, external-account modification or Replit synchronization was performed.

## 13. Recovery instructions

1. Do not delete `runtime_jobs`, dependencies, events or dead-letter rows for an interrupted workflow.
2. Recompile the exact immutable workflow plan. The scoped idempotency keys return the original job IDs instead of enqueueing duplicates.
3. Inspect worker ownership, claim tokens, lease expiry, checkpoint/progress and events through the existing owner/admin runtime surfaces.
4. Allow expired leases to be reclaimed by the normal runtime recovery path. Do not manually reset all active jobs globally.
5. For a dead-lettered scheduled occurrence, inspect provider/content evidence before replay; never assume a missing receipt proves the external side effect did not occur.
6. For mission uncertainty, use the ASH mission action journal reconciliation path rather than repeating the action.
7. If the scheduler host restarts, start the normal worker/scheduler entrypoint. Single-leader advisory locking and durable occurrence receipts determine the next safe action.
8. If a tenant appears saturated, inspect admin `GET /api/runtime/operations` tenant-fairness usage and adjust `RUNTIME_JOB_TENANT_CONCURRENCY` only within the documented 1–64 bound for the deployment.
9. Production deployment, external-provider activation, financial transactions and destructive cleanup remain outside this phase and require separate owner authorization.

## 14. Exit-gate determination

The Phase 16 exit gate is satisfied for the controlled backend scope: a multi-stage durable workflow was compiled into the existing persistent runtime; an actual separately bundled worker process checkpointed the child job and was externally terminated; the real lease expired and was reclaimed; a replacement worker resumed and completed the workflow without repeating the completed parent; recompilation returned the same job IDs; and a multi-stage mission recovered after lease loss while its controlled provider side effect was invoked exactly once. Scheduled occurrence materialization is idempotent, and uncertain scheduled external outcomes are dead-lettered for reconciliation rather than silently repeated.
