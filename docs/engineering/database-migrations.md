# Database migrations and seed data

Schema source of truth: `lib/db/src/schema/*.ts` (Drizzle). Versioned SQL migrations live in `lib/db/drizzle/` and are applied in order by `pnpm --filter @workspace/scripts run db:migrate`, which records each one in `drizzle.__drizzle_migrations`.

`0000_baseline.sql` is the full schema as of this change, including `scheduler_state` (now declared in `lib/db/src/schema/scheduler_state.ts`, so drizzle-kit no longer offers to drop it).

## New / empty database

```bash
export DATABASE_URL=...
pnpm --filter @workspace/scripts run db:migrate
pnpm --filter @workspace/scripts run db:migrate:check
pnpm --filter @workspace/scripts run seed   # tool catalog + skills; safe to re-run
```

## Existing database (created with `drizzle-kit push`, e.g. Replit)

Do this once, in order:

1. Back up the database: `pnpm --filter @workspace/scripts run db:backup` (see `backup-restore.md`).
2. Rehearse the upgrade on a protected database copy. Confirm the starting schema and use `pnpm --filter @workspace/scripts run db:baseline` only if the existing schema has no migration records. The script records existing schema migrations in order. It stops at the first missing table or column, or a migration marked `-- @requires-execution`. It checks for tables and added columns. Review schema drift separately, especially if a migration was only partially applied by an earlier push.
3. Run `pnpm --filter @workspace/scripts run db:migrate` to apply the remaining changes, including data backfills. If an existing object conflicts with a migration, compare the copy against the SQL and reconcile the schema before deploying.
4. Run `pnpm --filter @workspace/scripts run db:migrate:check` and verify the affected records. The check compares database migration timestamps and hashes with the checkout. It is read-only and reports journal mismatches.

`db:migrate` refuses to run on a database that has tables but no migration history, so it can never try to re-create existing tables.

Replit's post-merge hook installs dependencies. Apply database migrations explicitly from the release checkout after the rehearsal and backup.

Migration `0018_reconcile_legacy_health_schema` includes the earlier manual health repair. It allows unmeasured scores to be stored as NULL and creates the corrected signal index if needed.

## Changing the schema

1. Edit `lib/db/src/schema/*.ts`.
2. `cd lib/db && DATABASE_URL=unused pnpm exec drizzle-kit generate --name <change>` (doesn't connect to a database).
3. Review and commit the generated SQL plus `meta/`.

Mark a custom migration that mutates existing data with `-- @requires-execution` so baselining leaves it for `db:migrate`.

CI fails if the schema and migrations disagree.

## Seed data

- `seed-tools`: tool categories, tools and affiliate links from `artifacts/web/src/config/toolAffiliateLinks.js`. It now upserts by tool name. The previous version deleted every tool first, which fails, or orphans data, once users have tool selections or credentials. Re-runs refresh descriptive fields (category, description, links) but never change `activeStatus` or a link's `active` flag, so admin deactivations survive.
- `seed-skills`: inserts missing skills by slug.
- Blueprints are not seeded. The repo has no source data for them (they're created by admins in the app), so a new environment needs an export from production.
