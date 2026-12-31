# Project TITAN Deployment Procedures

## Environments

- **Local/isolated validation:** disposable PostgreSQL database plus workspace builds/tests. On Windows validation hosts, native PostgreSQL 16 is the validated stable database service; Docker/WSL PostgreSQL repeatedly proved unstable under full backend regression load and is not required.
- **Replit development workspace:** source synchronization and development runtime validation only. Preserve Replit publish metadata commits; never reset them without a verified backup.
- **Production/public deployment:** outside backend implementation authorization. No production mutation, real-money activation or public launch is implied by development or validation evidence.

## Standard validation sequence

1. Ensure the working tree is clean and based on the accepted baseline.
2. Apply migrations to a disposable database.
3. Run migration verification and record exact counts.
4. Run structural architecture verification.
5. Run root typecheck.
6. Run API build and regression tests.
7. Run web build.
8. Run mobile typecheck with independent workspace mode.
9. Check desktop control-agent syntax when affected.
10. Record exact pass/fail/skip counts and limitations in phase validation evidence.

## Runtime worker topology

The single-service development/default topology starts embedded runtime, scheduler, mission and revenue loops inside the API process. For multi-replica or autoscale production infrastructure, request-serving replicas should set `RUNTIME_EMBEDDED_WORKERS=false`, and one or more persistent replicas should run `pnpm --filter @workspace/api-server run start:worker`. Persistent workers use the same database-backed leases, advisory-lock leadership, heartbeats and recovery logic; they do not require an active browser or frontend session. `RUNTIME_JOB_TENANT_CONCURRENCY` bounds active runtime jobs per tenant (default 8, range 1-64) alongside worker and per-type concurrency limits. Worker rows in `runtime_workers` and `/api/runtime/operations` are the operational evidence that the expected fleet is alive.

## Migration procedure

Never falsify migration history. Apply canonical migrations in order to an isolated database before considering production reconciliation. Production discrepancies belong to Phase 24 and require direct evidence, backup/rollback planning and explicit authorization before mutation.

## Replit synchronization

Before assuming source parity, compare commit, tree diff and status. A Replit publish commit can be ahead while tree-identical; that is metadata, not source divergence. Treat Replit Agent statements as unverified until independently checked.

## Release checkpoint

Every phase must identify the commit it started from, the commit/PR that merged it, rollback impact, database impact and deployment impact. Additive documentation/tooling phases have simple rollback; runtime/migration phases require stronger recovery evidence.
