# Project TITAN Recovery Procedures

This document is the Phase 44 recovery operating guide. It separates verified backend recovery evidence from owner-controlled production recovery actions. It does not authorize production deployment, real-money activation, destructive restoration or external account mutation.

## General recovery principles

Preserve evidence before repairing. Do not delete user/business data, historical migrations, runtime jobs, memory, integration state or engineering evidence as a shortcut. Prefer reversible action, backups and explicit rollback commits. Ambiguous external side effects are reconciliation-required; never assume a failed request means no provider action happened.

## Recovery evidence matrix

| Recovery area | Verified isolated evidence | Operating recovery rule |
|---|---|---|
| Backup and restoration | `scripts/db/backup.sh`, `scripts/db/restore.sh` and `scripts/db/drill.sh`; CI runs a PostgreSQL backup/restore drill that restores into scratch and compares row counts for every public/drizzle table | Capture a fresh backup first, restore only into an approved target, compare counts/constraints/journal state, preserve the pre-restore safety archive |
| Worker recovery | `runtime-durable-execution.test.ts` verifies claims, heartbeats, lease expiry, reclaiming, retry backoff, checkpoints, dead letters and cross-worker recovery; Phase 44 measures one controlled expired-lease recovery duration | Requeue only idempotent or reconciled jobs; inspect dead letters and external side effects before retry |
| Engineering recovery | `phase29-software-engineering.test.ts` verifies inspection, regression repair, sandbox deployment and rollback evidence | Restore source through workspace/file history or rollback evidence; rerun focused tests before reopening work |
| Browser recovery | `phase37-device-browser-permissions.test.ts` verifies interface-change fallback recovery in a browser workflow; browser sessions are ephemeral rather than persisted cookie/storage sessions | Treat failure as evidence, do not reuse sensitive browser state, re-run with explicit workflow authorization and public-navigation constraints |
| Device recovery | `phase37-device-browser-permissions.test.ts` verifies pause/resume, disconnect/reconnect, reconnect count, emergency stop and controlled recovery | Revoke or terminate unsafe sessions first; resume only after permission profile, agent status and pending job state are verified |
| Integration outages | `phase31-universal-connections.test.ts` verifies health monitoring, unavailable/expired detection, drift detection, repair, reconnection, rotation and credential-safe history | Mark provider/connector state unavailable or drifted, block dependent actions where required, repair through credential/health evidence, reconcile ambiguous executions |
| OpenRouter outages | `openrouter-infrastructure.test.ts` verifies bounded retry/backoff for retryable provider statuses, outage/failure usage logging, priority/per-user queues, cancellation and sanitized errors | Do not treat queued or failed inference as successful work; drain or retry only through the centralized OpenRouter gateway and reconcile usage/credit state |
| OMEGA outages | `phase38-omega-workforce.test.ts` verifies cancellation, retry, escalation and independent workforce controls; `phase39-ash-omega-communication.test.ts` verifies circuit breakers, timeout, retry and ASH independence during OMEGA outage | Keep core ASH services independent, open/reset circuit state deliberately, escalate or retry tasks according to durable runtime evidence |
| Visualization outages | `phase42-visualization-contracts.test.ts` verifies disconnection, reconnect, synchronized conversation continuity and `outageInterruptsAsh: false` | Treat visualization as non-authoritative presentation infrastructure; preserve shared conversation state and reconnect by sequence acknowledgement |
| Deployment rollback | `phase29-software-engineering.test.ts` verifies sandbox deployment rollback evidence; production rollback remains owner-controlled | Identify the exact release/migration checkpoint, use a revert/rollback plan compatible with schema and jobs, never rewrite public main history |
| Marketplace transfer recovery | `phase41-secure-transfers.test.ts` verifies backup preparation, recovery points, disputes, admin recovery, revoked handoffs, partial sandbox refund evidence and duplicate prevention without provider mutation | Freeze transfer progression, preserve ownership/payment/access evidence, resolve disputes through authorized recovery, rotate/revoke access as required |
| Financial reconciliation | Stripe/payment/refund/revenue regression suites plus exact-cent economy and transfer records verify sandbox accounting boundaries | Separate sandbox from live settlement, preserve provider references, reconcile before retry or refund; never fabricate missing financial evidence |

## Code rollback

1. Identify the release checkpoint and exact merged commit.
2. Determine whether the change touched schema, runtime behavior, provider credentials, financial state or deployment configuration.
3. For additive documentation/tooling, revert the additive commit.
4. For runtime code, revert only after checking migration and job compatibility.
5. Never rewrite public history on `main`.
6. After rollback, run the focused domain regression plus migration/typecheck/build gates relevant to the rollback.

## Database backup and restoration

Use the repository scripts rather than ad-hoc destructive SQL:

```bash
DATABASE_URL=postgres://user:password@host:port/database ./scripts/db/backup.sh
RESTORE_TARGET_URL=postgres://user:password@host:port/approved_target CONFIRM_RESTORE=restore-approved-target ./scripts/db/restore.sh artifacts/db-backups/<file>.dump
DATABASE_URL=postgres://user:password@host:port/database ./scripts/db/drill.sh
```

Rules:

- The restore script requires an explicit target and exact confirmation.
- It creates a safety backup before replacing the target schema.
- Validate `drizzle.__drizzle_migrations`, constraints, indexes, row counts and application smoke tests after restore.
- Do not falsify migration rows to make counts match.
- Production restoration is destructive and requires explicit owner authorization.

## Runtime worker recovery

1. Stop enrolling new work for the affected type if the failure is active.
2. Inspect runtime job status, attempt, checkpoint, progress, owner worker, claim token, heartbeat, lease expiry and events.
3. Classify side effects as none, idempotent, external-verified or external-ambiguous.
4. Reclaim expired leases with the runtime watchdog path.
5. Retry only idempotent/reconciled jobs; keep ambiguous jobs in review/dead-letter state until evidence exists.
6. Restore worker heartbeats and verify a controlled claim/complete cycle.
7. Record recovery duration and remaining queue depth.

## Engineering workspace recovery

1. Preserve workspace path, operation history, tree digest, test report and deployment artifact references.
2. If generated code is corrupted, restore through immutable source rows or rollback evidence rather than deleting the workspace.
3. Rerun architecture/dependency inspection and regression tests.
4. For sandbox deployment failure, stop the deployment and use the verified rollback path.
5. Do not mutate external repositories or production deployments as part of automated recovery.

## Browser recovery

1. Treat webpages and browser output as untrusted evidence.
2. If a workflow fails, preserve workflow id, duration, error category, evidence hash and public URL classification.
3. Do not persist or reconstruct cookies/localStorage/sessionStorage as an implicit session; use explicitly authorized credential references only when the owner and host/business scope permit them.
4. Re-run only bounded workflow actions; do not bypass CAPTCHA, MFA, paywall or provider restrictions.
5. Verify interface fallback behavior rather than assuming selectors remain stable.

## Device recovery

1. Determine whether the device, agent, permission profile, control session or individual job failed.
2. Use emergency stop when execution safety is uncertain.
3. Disconnect/resume sessions through the explicit session contract; verify reconnect count and job cancellation behavior.
4. Revoke agent credentials or permissions when compromise or scope drift is possible.
5. Resume only after active sessions, approvals, permission profile revision and pending jobs are consistent.

## Integration outage recovery

1. Mark the connection unhealthy, expired, drifted or unavailable based on monitored evidence.
2. Block dependent execution when credential/configuration state is insufficient.
3. Repair using rotation, reauthentication or configuration correction; never expose credential material in history or evidence.
4. Reconcile prior executions before retrying externally visible actions.
5. Verify health after repair and record outage/recovery timestamps.

## OpenRouter outage recovery

1. Treat 429/retryable 5xx as provider-backpressure signals and honor bounded retry/backoff.
2. Preserve usage rows for success and failure, including cost-source uncertainty.
3. Keep the global/per-user concurrency queues bounded; do not bypass the queue.
4. After provider recovery, retry only requests whose credit/spend authority remains valid.
5. Redact provider keys/tokens from all errors and incident evidence.

## OMEGA outage recovery

1. Keep core ASH and SGG services independent; an OMEGA outage must not stop unrelated owner/account operation.
2. Inspect circuit-breaker state, task status, retry count, escalation evidence, budget reservation and agent availability.
3. Requeue only idempotent deterministic tasks or tasks whose external effects are reconciled.
4. Release incorrect budget reservations exactly once.
5. Resume departments/agents only after owner-control state and circuit cooldown are verified.

## Visualization outage recovery

1. Treat Unreal/visualization connectivity as a presentation/session layer, not execution authority.
2. Verify `outageInterruptsAsh` remains false.
3. Preserve shared conversation/session sequence state.
4. Reconnect using heartbeat and event acknowledgement; then verify Builder/morph/data-channel synchronization.
5. Do not block ASH core operation merely because visualization is disconnected.

## Marketplace, transfer and financial recovery

1. Freeze the affected listing, transaction, transfer or refund path.
2. Preserve ownership verification, passport, ledger, transaction, access-rotation, recovery-point and audit evidence.
3. Distinguish sandbox simulation from live settlement/provider state.
4. Use dispute/admin recovery only through authorized roles.
5. Reconcile amounts exactly in cents before retrying or completing recovery.
6. Do not guarantee sale price, financial outcome, legal ownership transfer or provider settlement.

## Incident evidence

Recovery notes must state what happened, what was verified, what was mutated, what was not mutated, rollback state and remaining risk. Do not hide blockers or convert unverified assumptions into acceptance evidence.
