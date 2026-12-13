# Backup and rollback runbook

This is the operational rollback reference for the backend handoff. It is a runbook, not authorization to deploy or mutate production.

## 1. Rollback principles

1. Stop unsafe writes before diagnosing.
2. Preserve evidence: commit SHA, migration state, error responses, logs and provider receipts.
3. Prefer rolling application code back before rolling data back.
4. Never delete or edit shipped migrations.
5. Never overwrite the only backup with an untested archive.
6. Rehearse restore on a scratch database before any real rollback.
7. External side effects cannot be rolled back by reverting code; reconcile providers/customers explicitly.

## 2. Before any production or shared-environment migration

Create a current backup and record:

- exact application commit SHA;
- exact database host/database role/database name, without passwords;
- migration journal hash/count;
- backup filename, checksum and secure location;
- operator and timestamp;
- confirmation that a restore rehearsal passed.

Minimum capture:

```bash
export DATABASE_URL='postgres://USER:PASSWORD@HOST:5432/DBNAME'
bash scripts/db/backup.sh backups/pre-change-$(date -u +%Y%m%dT%H%M%SZ).dump
sha256sum backups/pre-change-*.dump | tail -1
```

Do not place real credentials in shell history, tickets, documentation or screenshots. Use a secret manager/operator environment in real operations.

## 3. Verify backup by restoring to scratch

Use the repository drill. It backs up `DATABASE_URL`, restores into a scratch database and compares row counts for every table in `public` and `drizzle`:

```bash
export DATABASE_URL='postgres://USER:PASSWORD@HOST:5432/DBNAME'
bash scripts/db/drill.sh
```

Successful output has the form:

```text
DRILL PASSED: <tables> tables, <rows> rows restored identically
```

The drill restores only into a scratch database by default. `KEEP_DRILL_DB=1` keeps it for manual inspection. `DRILL_TARGET_URL` can point at an explicitly empty rehearsal target; never point it at production.

## 4. Application rollback decision tree

### A. Bad application behavior, database still compatible

1. Identify the last known-good commit SHA from the acceptance record.
2. Deploy/revert application code to that SHA.
3. Do not roll back the database if newer migration-compatible rows must be preserved.
4. Verify health, authentication, representative owner workflow and API regression smoke checks.

### B. Bad migration or data corruption, but rows after the incident are disposable test data only

1. Stop application writes.
2. Take a fresh incident-state backup before touching anything.
3. Restore the pre-change backup into a scratch database.
4. Compare schema/data and run application checks against scratch.
5. Only after owner approval, plan a production restore or migration repair. This runbook does not authorize that step.

### C. Bad migration plus valuable post-incident production rows

Do not perform a blind restore. Create a reconciliation plan that preserves newer rows. Use a forward migration or targeted data repair reviewed against exact evidence.

### D. External provider side effect is wrong

Reverting code does not undo Stripe charges/refunds, social posts, ads spend, supplier orders, customer messages or domain operations. Use the operations lifecycle side-effect reconciliation path and provider-specific evidence. Do not retry ambiguous writes automatically.

## 5. Database rollback safety rules

- `pg_dump` and `pg_restore` major versions must match PostgreSQL 16.
- A restore is destructive to the target. The scripts require explicit target confirmation; do not bypass that guard.
- Never test a restore by pointing it at production.
- Preserve the incident-state backup even if it is corrupt; it may be the only evidence of rows created after the last good backup.
- Migrations are forward-only. To undo schema behavior, create a new reviewed migration after understanding the data impact.
- The drizzle journal table is `drizzle.__drizzle_migrations`; compare it during recovery.

## 6. Recovery validation checklist

After any rollback or repair rehearsal, verify at minimum:

```bash
corepack pnpm --filter @workspace/scripts run db:migrate:check
corepack pnpm run typecheck
corepack pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2 artifacts/api-server/src/__tests__/route-auth-sweep.test.ts
corepack pnpm --filter @workspace/api-server run build
```

Then verify:

- `GET /api/healthz` is healthy;
- login and active-token authorization work;
- no cross-tenant access regression;
- critical ledger tables have consistent currency/integer-cent values;
- no queued runtime/device/operations work is incorrectly marked complete;
- backup/restore drill still passes on the recovered copy.

For release acceptance, use the full gates in `docs/engineering/BACKEND-TEST-LEDGER.md`, not this smoke list.

## 7. Owner approvals that remain mandatory

Owner review is required before:

- production deployment or rollback;
- live database restore;
- live financial/payment operation;
- live supplier/ads/social execution;
- customer-facing incident communication;
- public launch.

## 8. Evidence archive

Store the following with the rollback record:

- input/output of `scripts/db/drill.sh`;
- backup checksum and location reference;
- migration journal count/hash;
- application SHA before/after;
- validation command output summaries;
- unresolved external-provider side effects.

Do not store secrets in the evidence archive.
