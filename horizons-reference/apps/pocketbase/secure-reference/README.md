# Secure PocketBase reference replacement preparation

This directory contains the additive secure replacement preparation for the historical `horizons-reference/apps/pocketbase` reference application. It does **not** delete or modify the legacy reference runtime, archives, SQLite databases, or migration files. Those destructive cleanup steps remain owner-approval gated because Phase 01 found unclassified account-shaped data and plaintext credential material in public history.

## Security posture

- The active SGG web frontend uses `artifacts/web/src/lib/pocketbaseClient.js` as a compatibility shim over the current SGG REST API. It does not require the historical PocketBase runtime database.
- Do not remove or rewrite the active SGG auth system merely because the compatibility shim or historical files contain the PocketBase name.
- Runtime `pb_data` directories, SQLite databases, archives, environment files, backups and key material must remain outside Git. Expanded root `.gitignore` rules now cover those shapes, but ignore rules do not untrack existing historical files.
- No real account information, reusable password, provider token, customer record, or runtime database is introduced here.

## Schema-only migration extraction

Generate reviewable schema-only migration candidates with:

```sh
python scripts/security/extract_pocketbase_schema_migrations.py \
  --output horizons-reference/apps/pocketbase/secure-reference/pb_schema_only \
  --manifest horizons-reference/apps/pocketbase/secure-reference/schema-extraction-manifest.json \
  --replace-output
```

The extractor is deliberately fail-closed:

- collection/schema-shaped migrations are copied;
- record mutations, credential creation, seed data, update/delete-by-filter migrations, and uncertain mixed files are skipped;
- no attempt is made to silently rewrite mixed migrations because that could corrupt migration ordering or hide data-loss behavior;
- output is scanned with the sanitized secret scanner and the command fails if actionable credential-shaped content remains;
- the manifest records every copied/skipped file and the manual-review gap.

The reviewed extraction output is committed in `pb_schema_only/`: 114 schema-shaped candidates, with 83 record/uncertain migrations skipped and no actionable scanner findings. `migration-disposition-matrix.json` accounts for all 197 migrations: 118 required safe replacements, 22 optional synthetic fixtures, 53 obsolete runtime-data mutations, and 4 credential-bearing migrations that must not be restored. The disposable reference is validated for explicit secure reference workflows, but it is still not a complete reproduction of legacy runtime state and must not be treated as one.

## Disposable local runtime initialization

The optional initializer uses only environment-injected local credentials and an empty hooks directory. It refuses runtime data directories inside the repository tree.

Required environment names only (never commit values):

- `PB_REFERENCE_ADMIN_EMAIL` — disposable admin email; must use `.test`, `.example`, or `test.internal` unless `PB_REFERENCE_ALLOW_NON_SYNTHETIC_ADMIN=true` is explicitly set for a controlled local exception.
- `PB_REFERENCE_ADMIN_PASSWORD` — generated local-only password, at least 12 characters, not derived from the account name.
- `PB_ENCRYPTION_KEY` — generated local-only PocketBase encryption key, at least 32 characters when executing.
- `PB_REFERENCE_DATA_DIR` — optional disposable data directory outside the repository.
- `PB_REFERENCE_SCHEMA_MIGRATIONS_DIR` — optional schema-only migration output path.
- `POCKETBASE_BIN` — optional binary path override.

Validate without changing a runtime:

```sh
node horizons-reference/apps/pocketbase/secure-reference/init-disposable-admin.mjs
```

Execute disposable initialization only after schema extraction:

```sh
node horizons-reference/apps/pocketbase/secure-reference/init-disposable-admin.mjs --execute
```

The initializer stages schema-only migrations plus all secure migrations in `pb_migrations/` in a temporary directory, invokes PocketBase migration initialization, redacts credential environment values from output, and removes the staged migration copy afterward. It does not pass the admin password as a command-line argument.

For a deeper disposable validation that starts PocketBase and exercises HTTP workflows, run:

```sh
python scripts/security/validate_secure_pocketbase_reference.py --output-json secure-pocketbase-validation.json
```

On the Windows Devin VM this validation was executed inside WSL because the preserved reference binary is a Linux executable. The validation covers migration application, required collections, access rules, a representative index, secure admin hashing/authentication, public browse workflows, contact submission confidentiality, authorized admin workflows, synthetic-only fixture content, and the active frontend REST shim compatibility boundary.

## Clearly synthetic fixture records

`synthetic-seed/synthetic-records.json` documents the synthetic fixture shape. Runtime fixture creation is environment-gated in `pb_migrations/1790000000100_synthetic_reference_fixtures.js` and occurs only when `PB_REFERENCE_SEED_SYNTHETIC=true`. The fixtures contain reserved-domain synthetic examples and no passwords. A real user password, if needed for a disposable fixture, must come from `PB_REFERENCE_USER_PASSWORD` at runtime. These records are schema-validation fixtures only and do not represent real people, customers, accounts, businesses, revenue, or operational results.

## Precisely scoped cleanup proposal — not executed

After the owner completes credential rotation and encrypted preservation verification, the following active-source cleanup can be reviewed as a separate change:

1. Remove `horizons-reference/apps/pocketbase/pb_data/` from Git tracking after encrypted offline preservation is verified.
2. Remove `horizons-reference/app.tar.gz` and `attached_assets/horizons-export-c23c9050-cfff-41bf-82a4-af121e0b4678_1780345572841.zip` after preservation is verified and replacement reference instructions are accepted.
3. Replace the three plaintext admin-user migration files named `1779364453_003_create_user_admin_at_starksglobalgroup_net.js`, `1779364609_001_create_user_admin_at_starksglobalgroup_net.js`, and `1779385372_001_create_user_admin_at_starksglobalgroup_net.js` with the environment-injected disposable bootstrap pattern or remove them entirely from active source.
4. Review historical documentation that repeats account-shaped credential material and replace it with secret names/configuration locations only.
5. Regenerate schema-only extraction output and run scanner regression plus reference initialization verification before merge.
6. Only after active-source cleanup and rotation are complete, evaluate the separate Git-history remediation plan. Active-source deletion alone does not remove public history exposure.

This proposal is not authorization to delete files. It exists so the owner can approve a precise scope without broad or ambiguous destructive remediation.
