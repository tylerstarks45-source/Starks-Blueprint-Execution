# Project TITAN Phase 24 — Database Integrity and Migration Reconciliation

## Scope and safety boundary

Phase 24 performed read-only reconciliation of Replit development and production databases. No production rows, migration records, schemas, credentials, deployments, or provider settings were mutated. Production access was used only for audit queries. Machine-readable table-level evidence is in `phase24-data-inventory.json`; validation evidence is in `phase24-validation.json`.

## Migration inventory

- Canonical checkout: 34 migration files, ending in `0033_plain_beyonder` (`created_at`/`folderMillis` `1797324631107`).
- Development database: 34 journal rows, including `0033_plain_beyonder`.
- Production database: 33 journal rows. Every recorded production `(hash, created_at)` pair matches the canonical migration file when SQL is compared using canonical LF bytes. The only missing canonical pair is `0033_plain_beyonder` with SHA-256 `de55938e96bc548a7d98a76cf7e51194189986441eefc31412b7ae1e9c99de5c`.
- The five `0033` `device_control_*` tables and their constraints/indexes exist in production. Therefore production does not need the `0033` DDL replayed; it needs only an owner-approved journal reconciliation.
- The database does not record which actor or tool created the `0033` objects. The evidence supports schema application/copying outside the migration runner or a transfer that copied schema objects without the final journal row; it does not prove the exact initiating actor. This is documented rather than guessed.
- Journal serial IDs contain gaps in both development and production (`14–19` absent, then later rows continue). PostgreSQL sequences are not rolled back with failed transactions, so ID gaps alone are not evidence of tampering and must not be "repaired" by renumbering. Migration order is determined by `created_at`, not serial ID contiguity.
- `lib/db/manual-migrations/0001_health_unmeasured_and_signal_index.sql` is no longer an untracked required production step: its repair is represented by canonical migration `0018_reconcile_legacy_health_schema.sql`. The manual file remains as historical/operator documentation and must not be applied blindly after the journal already contains `0018`.

## Line-ending defect found and corrected

The first local comparison appeared to show 29 hash mismatches. That was a false cross-platform drift caused by Windows CRLF checkout conversion: Drizzle hashes the exact SQL file bytes, while Replit/Linux used LF bytes and the local Windows working tree used CRLF bytes. After normalizing comparison bytes to LF, all existing production journal hashes matched canonical migrations exactly.

To prevent recurrence, `.gitattributes` now requires `*.sql text eol=lf`. Fresh checkouts therefore hash the same canonical bytes across Windows, Linux, Replit, CI, and release environments. `db:migrate` also accepts `MIGRATIONS_FOLDER` only as an isolated-test hook so upgrade rehearsal can apply a trimmed migration directory before upgrading with the canonical directory.

## Schema comparison

Development and production both have:

- 639 public base tables
- 8,461 columns
- 1,337 constraints
- 1,706 indexes
- 639 primary keys
- 622 foreign keys
- 76 unique constraints
- 0 check constraints
- 0 tables with Row-Level Security enabled and 0 RLS policies
- identical table, constraint, index, sequence, trigger, view, extension, and RLS fingerprints

The only schema difference is column ordinal position for 17 columns in `provider_audits`, `simulation_registry`, and `simulation_snapshots`. Column names, types, nullability, defaults, constraints, and indexes match. This is consistent with objects being created through different physical ordering histories. It is semantically benign for name-based SQL access, but it is real physical drift and should not be hidden. Do not rebuild production tables merely to reorder columns; preserve production data and treat the ordinal difference as documented non-blocking drift.

## Development-data copy inventory

The audit compared row counts and non-content row hashes. Sensitive-name tables were count-only; no credentials, tokens, user row values, or secret material were exported.

Results:

| Classification | Tables | Meaning |
|---|---:|---|
| Identical nonempty | 90 | Same row count and same row-hash multiset in development and production |
| Divergent | 36 | Both sides nonempty but row hashes or counts differ |
| Count-only, both nonempty | 14 | Sensitive-name tables compared by count only |
| Development nonempty, production empty | 27 | Development-only rows not copied or later absent from production |
| Empty in both | 472 | No copied data evidence |
| Production nonempty where development empty | 0 | No production-only table-level additions in this orientation |

Within the divergent tables, 24 had at least one exact shared hashed row, and 17 had `productionOnlyRows = 0` for comparable small tables. Those 17 are strong evidence that production rows are subsets of development-copied data in those tables: `asset_lifecycle`, `asset_manifests`, `asset_registry`, `asset_versions`, `business_projects`, `business_workspaces`, `canonical_assets`, `capability_providers`, `commerce_products`, `commerce_variants`, `device_conversations`, `device_events`, `device_identities`, `project_activity`, `project_assets`, `project_registry`, and `uecios_capabilities`.

The presence of identical hashes does not by itself prove the original transfer mechanism, and differing hashes do not prove rows are unrelated: registry synchronization and runtime mutation can update timestamps or mutable fields. The inventory is therefore a reconciliation input, not a deletion list.

## Non-destructive data remediation proposal

1. Treat production as the system of record. Do not delete, overwrite, or re-copy rows as part of Phase 24.
2. Use `phase24-data-inventory.json` as the review queue. Domain owners must classify identical and subset tables as seed/reference data, test data, or legitimate production state before any remediation.
3. For rows later confirmed to be development/test data, prefer owner-approved quarantine, archival, provenance tagging, or exclusion from user-facing queries. Permanent deletion requires separate explicit owner authorization and a backup verified immediately beforehand.
4. Stop recurrence by keeping development and production credentials separate, using migration-only deployment, and running the audit/compare tooling before future production data transfers.
5. Do not re-seed production from development to "make them match"; that would destroy the evidentiary distinction and could overwrite live state.

## Safe migration reconciliation procedure

This procedure is a proposal only. It has not been executed against production.

1. Obtain explicit owner approval and schedule a maintenance window. Pause writes/deployments that could mutate `device_control_*` tables or migration state.
2. Run `pnpm --filter @workspace/scripts run db:backup` against production and run `db:drill` into an isolated scratch database. Do not proceed unless the drill passes.
3. Re-run `db:audit` in production and verify exactly one missing canonical migration: `0033_plain_beyonder`, hash `de55938e96bc548a7d98a76cf7e51194189986441eefc31412b7ae1e9c99de5c`, `created_at`/`folderMillis` `1797324631107`. Abort if any unexpected journal row or additional missing migration appears.
4. Verify the five `device_control_*` tables and their expected constraints/indexes still exist. Abort if any object is missing; a missing object requires a separate migration recovery plan, not a journal-only repair.
5. In one transaction, insert only the missing journal identity if it is still absent:

```sql
BEGIN;
INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
SELECT
  'de55938e96bc548a7d98a76cf7e51194189986441eefc31412b7ae1e9c99de5c',
  1797324631107
WHERE NOT EXISTS (
  SELECT 1
  FROM drizzle.__drizzle_migrations
  WHERE hash = 'de55938e96bc548a7d98a76cf7e51194189986441eefc31412b7ae1e9c99de5c'
    AND created_at = 1797324631107
);
COMMIT;
```

6. Do not update existing rows, renumber IDs, replay `0033` DDL, run `drizzle-kit push`, or run a wholesale baseline. The insert records that the already-present `0033` schema objects are represented by the canonical migration; it does not claim a false application timestamp because `created_at` is the migration journal ordering value from `_journal.json`.
7. Run `db:migrate:check` from an LF-normalized checkout. Expected result: `Verified 34 migration records for this checkout.`
8. Re-run the audit/compare and preserve the before/after evidence. If verification fails, restore using the verified backup/restore procedure rather than manually deleting rows.

## Integrity, tenant-isolation, financial, index, transaction, pooling, and RLS review

- Referential integrity: all 639 tables have primary keys; 622 foreign keys and 76 unique constraints are present in both environments. There are zero check constraints.
- Tenant/business ownership: static column inventory found 310 tables with `user_id`, 244 with `business_id`, 26 with `system_instance_id`, 24 with `customer_id`, 10 with `workspace_id`, and 6 with `owner_id`. Existing backend isolation tests exercise application-level scoping, but database-level tenant enforcement is not present.
- Financial constraints: 282 financial-ish columns across 134 tables were counted by name/type review. Because there are no check constraints, nonnegative amounts, currency format, credit balances, and status invariants currently depend on application validation and transactions rather than database defense in depth. Future migrations should add targeted checks only after existing rows are audited; a blind constraint migration could fail on legacy data.
- Transactions: static inspection found 139 transaction usage sites in backend/library TypeScript. This is broad usage but not proof every financial mutation is correctly transactional; financial ledger invariants remain a later audit target.
- Indexes: production has 1,706 indexes. A conservative static estimate found leading-index coverage for 317 of 622 foreign-key column sets and no leading coverage for 305. Not every missing foreign-key index is a defect, but heavily joined or parent-delete/update paths should be reviewed with query plans before adding targeted indexes.
- Connection pooling: the main `pg` pool uses the library default size (10), while the mission-lock pool is explicitly capped at 3 and readiness probes use short-lived hard-timeout clients. In a multi-instance or autoscale deployment this can multiply database connections. Phase 25 should make pool sizing explicit and environment-aware before distributed runtime scale-out.
- Row-Level Security: RLS is disabled on all 639 tables and there are no policies in either environment. RLS would be valuable defense in depth for the user/business-owned schema, but partial enablement would be risky. A safe design requires separate application/owner roles, transaction-local tenant context, connection-pool behavior tests, migration rollout, and regression coverage. It should be designed as a later hardening phase rather than enabled opportunistically in Phase 24.

## API test defect resolution

The two Replit-reported API failures were fixed without weakening assertions:

- `media-store.test.ts`: the test now controls `APP_URL` and `REPLIT_DOMAINS` for deterministic relative/absolute URL assertions, then restores the original environment.
- `provider-gateway.test.ts`: the legacy provider fixture now uses a unique deterministic slug instead of colliding with a pre-existing shared-development `slack` slug.

Focused validation under `REPLIT_DOMAINS=phase24.replit.app` with a pre-existing `slack` provider row passed both files: 24/24 tests.

## Acceptance status

Phase 24 acceptance is supported by isolated migration apply/check, 33→34 upgrade rehearsal, backup/restore drill with sentinel rows, explained production discrepancy, deterministic API test fixes, no production mutation, and committed comparison/remediation evidence.
