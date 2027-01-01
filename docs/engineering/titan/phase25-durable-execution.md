# Project TITAN Phase 25 — Durable Distributed Execution

## Audit baseline

Phase 25 strengthens the existing runtime rather than replacing it. The audit found these existing foundations:

- `runtime_jobs` is already a durable Postgres queue with priorities, retry counts, backoff scheduling, `FOR UPDATE SKIP LOCKED` claiming, per-type execution timeouts, and terminal failure notifications.
- `ash_missions` already has durable state, step checkpoints, owner pause/resume/cancellation states, lease expiry, advisory-lock execution ownership, retry backoff, and an action journal that records intent before external side effects so uncertain outcomes require reconciliation rather than silent duplication.
- `business_domain_events` is already a durable transactional outbox with dedupe keys, atomic processing claims, retry backoff, processing expiry, and redrive.
- Scheduler and revenue loops already use PostgreSQL advisory locks for single-leader execution; revenue ingestion has transaction-scoped duplicate prevention and provider snapshot reconciliation.

The audit also found the multi-replica gaps this phase closes:

- Runtime jobs had no registered worker identity, owner worker, claim token, lease expiry, heartbeat, checkpoint/progress field, dependency graph, idempotency key, pause state, dead-letter record, or user/business ownership columns.
- Startup recovery reset every `active` job globally. In a multi-replica deployment that could steal jobs still owned by healthy workers.
- Hung-job recovery depended on wall-clock age only and did not prove ownership before requeueing.
- Cancellation only covered queued/retrying system jobs and had no cooperative active-job cancellation path.
- Operational monitoring exposed aggregate counts but not workers, stale heartbeats, leases, dead letters, or per-job progress events.
- Mission infrastructure was stronger than runtime jobs, but worker fleet visibility did not include runtime/scheduler/mission loops.

## Implemented execution model

The implementation uses upgrade-only evolution of the existing Postgres-backed runtime:

1. `runtime_workers` registers runtime, scheduler, mission, and revenue loops with worker kind, capacity, host/process metadata, heartbeat timestamps, active/stopped status, and stopped timestamps.
2. `runtime_jobs` now carries user/business ownership, owner worker, claim token, lease expiry, heartbeat, idempotency scope/key, checkpoint, progress, cancellation state, pause state, timeout override, dead-letter timestamp, and update time.
3. `runtime_job_events` records lifecycle, checkpoint, cancellation, pause/resume, retry, completion, failure, reclaim, and dead-letter evidence.
4. `runtime_job_dependencies` blocks a job until every dependency reaches `completed`.
5. `runtime_job_dead_letters` captures terminal failure payloads, attempt evidence, sanitized secret-bearing payload keys, and replay linkage. Dead-letter rows are inserted in the same transaction as terminal failure settlement so process failure cannot persist one without the other. Existing user-facing terminal status remains `failed` for compatibility.
6. Job claiming is an atomic conditional update with active-worker validation, dependency filtering, worker identity, a fresh claim token, and a lease. Optional per-type global concurrency limits are enforced inside the claim transaction with a short per-type advisory transaction lock so simultaneous workers cannot both consume the final slot. Candidate selection keeps the first eligible job for every type available to the claim loop, so a saturated type cannot hide unrelated queued work. Once the type lock is held, the update re-selects that type's current best due job and rechecks its retry time, so stale candidates cannot skip backoff or hide higher-priority same-type work. ASCENSION Phase 16 adds a bounded active-job tenant-fairness cap inside the same atomic claim path, using a tenant-scoped advisory transaction lock so simultaneous claims for different job types cannot jointly exceed the tenant cap. Dynamic reselection is constrained to the tenant whose advisory lock is held, preserving both strict tenant accounting and stale-candidate recovery. Only the exact current worker plus claim token may checkpoint, complete, fail, or settle cancellation.
7. Worker and job heartbeats are independent. Expired leases are reclaimed without resetting active jobs owned by healthy workers. The old global startup reset is now a compatibility wrapper around lease-aware reclaim.
8. Cancellation is immediate for queued/retrying/paused jobs and cooperative for active jobs. Cancellation intent survives lease expiry; reclaimed cancelled jobs settle as cancelled rather than rerunning. Active provider video generation cancellation returns conflict because provider cancellation is not implemented, avoiding accepted-but-ignored cancellation requests.
9. Pause/resume is queue-safe: queued or retrying jobs become paused and resume to their prior waiting state. Active jobs return conflict rather than falsely claiming they are suspended.
10. Ownership is resolved at enqueue time using validated system-instance and business rows. Mismatched user/business/system ownership is rejected. Runtime owner routes enforce the same scope for status, events, retry, pause, resume, and cancellation.
11. Idempotency is scoped by ownership, job type, and caller-supplied key. Duplicate enqueue returns the existing job instead of creating parallel work.
12. Resource limits include worker capacity, global per-type concurrency, bounded per-tenant active-job concurrency (`RUNTIME_JOB_TENANT_CONCURRENCY`, default 8, range 1-64), payload/checkpoint byte caps, retry bounds, timeout bounds, and lease bounds.
13. Operational monitoring is exposed at admin-only `GET /api/runtime/operations` with workers, stale heartbeat count, queue counts, expired active leases, dependency-blocked jobs, tenant-fairness configuration/usage, and recent dead letters.

## Persistent-worker evaluation

The default embedded topology remains supported for development and compatibility. In that mode the API process starts runtime, scheduler, mission, and revenue loops as before.

For multi-replica/autoscale deployment, request-serving replicas can set `RUNTIME_EMBEDDED_WORKERS=false`, while persistent worker replicas run:

```bash
pnpm --filter @workspace/api-server run start:worker
```

The persistent entrypoint is `artifacts/api-server/src/worker-index.ts`, built as `dist/worker-index.mjs`. It starts runtime, scheduler, mission, and revenue loops without listening on the HTTP port. It uses the same database-backed leases, advisory-lock leadership, heartbeats, and recovery logic, so authorized work does not depend on an active browser or frontend session. Worker processes require the same backend service configuration as the API, including database, token/credential encryption, and OpenRouter configuration; optional payment/email/public URL warnings do not prevent isolated startup.

This is an implementation-ready topology, not a production deployment or approval to change production infrastructure.

## External side-effect reconciliation boundary

- ASH missions retain the strongest reconciliation model: action intent is journaled before side effects, and uncertain outcomes require reconciliation instead of blind duplication.
- Business domain events retain transactional outbox dedupe and redrive.
- Revenue synchronization retains advisory-lock leadership, transaction-scoped duplicate prevention, and provider snapshot reconciliation.
- Runtime jobs now prevent duplicate queue entries and duplicate concurrent execution. Non-idempotent external runtime effects are deliberately conservative: webhook email and webhook ASH inference jobs are single-attempt and prefer delivery/event identifiers over shared record identifiers for idempotency when available; worker-generated media jobs are single-attempt because provider generation is not safely retryable as an idempotent operation.
- If a process crashes after an external provider call but before recording its outcome, automatic retry cannot prove whether the provider side effect happened. Phase 25 records terminal/dead-letter evidence and reconciliation metadata rather than pretending exact-once external side effects are possible; self-healing also skips automatic retry for these non-idempotent job types, and manual replay preserves their original single-attempt retry policy. `media_gen_video` remains excluded from automatic active-job reclaim because provider polling reconciles existing provider operations.

## API and operator controls

Owner-scoped controls added to the runtime API:

- `GET /api/runtime/jobs/:jobId/events`
- `POST /api/runtime/jobs/:jobId/pause`
- `POST /api/runtime/jobs/:jobId/resume`
- `POST /api/runtime/jobs/:jobId/cancel`

Existing status and retry endpoints now use the same ownership validation. The operations endpoint is admin-only. No unauthenticated or cross-business control is introduced.

## Compatibility constraints

- Existing `enqueue` callers continue to work without new options.
- Existing terminal statuses and retry APIs remain compatible.
- Existing mission, scheduler, business-event, and revenue infrastructure is reused rather than replaced.
- No production mutation, live external-provider execution, deployment, destructive operation, real-money activation, or public launch is part of this phase.

## Validation evidence

Canonical machine evidence is recorded in `docs/engineering/titan/phase25-validation.json`. The isolated validation completed with:

- fresh canonical migration apply and verification of exactly 35 migration records;
- 34-to-35 upgrade rehearsal with existing runtime job data, valid ownership backfill, invalid-reference protection, and exactly 35 migration records;
- focused runtime durable-execution/retry tests: 19 passed, 0 failed;
- manual hung-job recovery verification passed for execution timeout, loop continuation, and expired-lease retry/failure settlement;
- persistent worker smoke evidence showing active registered mission, revenue, runtime, and scheduler workers;
- root typecheck passed;
- API production build passed and emitted both `dist/index.mjs` and `dist/worker-index.mjs`;
- full isolated API regression: 558 passed, 5 skipped, 0 failed across 96 passed and 2 skipped test files;
- Phase 23 architecture verifier still passed after documentation cross-reference updates.

## Remaining boundaries

- Multi-replica correctness is database-verified in isolated integration tests, but no production multi-replica infrastructure was deployed.
- Persistent worker startup was smoke-tested locally from the production build, but no production worker service was created.
- External providers were mocked or isolated; no live paid provider calls were made.
- Exact-once external side effects are not claimed. The system now has evidence, idempotency where provider semantics allow it, conservative retry policy, dead-letter capture, and reconciliation boundaries.
