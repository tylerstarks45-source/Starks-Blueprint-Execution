# Project TITAN Recovery Procedures

## General recovery principles

Preserve evidence before repairing. Do not delete user/business data, historical migrations, runtime jobs, memory, integration state or engineering evidence as a shortcut. Prefer reversible action, backups and explicit rollback commits.

## Code rollback

1. Identify the release checkpoint and exact merged commit.
2. Determine whether the change touched schema, runtime behavior, provider credentials, financial state or deployment configuration.
3. For additive documentation/tooling, revert the additive commit.
4. For runtime code, revert only after checking migration and job compatibility.
5. Never rewrite public history on `main`.

## Database recovery

Database recovery is owned by Phase 24 procedures and must include backup/restore testing before production mutation. Do not falsify migration rows to make counts match. If a migration discrepancy exists, compare actual schema, constraints, indexes and journal rows before proposing reconciliation.

## Worker/scheduler recovery

Runtime jobs may be retried only when their side effects are idempotent or reconcilable. External side effects require evidence of whether they already occurred. Do not assume a failed job means no provider action happened. Phase 25 owns stronger distributed leases, heartbeats, dead letters and reconciliation.

## Replit recovery

If the Replit workspace diverges, first capture `HEAD`, `origin/main`, status, diffstat and deployment state. Preserve publish commits on a backup branch before any reset. Do not use the imported-copy workspace as production.

## Incident evidence

Recovery notes must state what happened, what was verified, what was mutated, what was not mutated, rollback state and remaining risk. Do not hide blockers or convert unverified assumptions into acceptance evidence.
