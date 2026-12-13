# Phase 15 clean-checkout reproduction

This document records the exact clean-checkout reproduction performed for the Phase 15 backend handoff. It is controlled backend evidence only; it is not production deployment, live-provider acceptance or public-launch approval.

## 1. Reproduction identity

| Item | Value |
| --- | --- |
| Repository | `tylerstarks45-source/Starks-Blueprint-Execution` |
| Candidate branch | `devin/1796789400-phase15-handoff` |
| Validated code revision | `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d` |
| Clean checkout path | `C:\Users\Administrator\phase15-clean-checkout` |
| OS/runtime | Windows session VM, Node `v24.22.2`, Corepack pnpm `10.25.0` |
| Database | Docker `postgres:16` container `sbep-test-postgres` |
| Primary test database | `postgres://postgres:postgres@localhost:5432/sbep_phase15_clean` |
| Fresh migration database | `sbep_phase15_fresh_final`, dropped after verification |

The checkout was exact and clean after validation: `git rev-parse HEAD` printed `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d` and `git status --porcelain` printed no differences.

## 2. Reproducibility defects found and repaired

Clean-checkout reproduction initially exposed three real reproducibility defects. These were repaired before final validation:

1. **Cross-platform optional dependencies:** pnpm overrides excluded platform-specific Rollup/esbuild/lightningcss/Tailwind optional packages, causing a fresh Windows install to lack `@rollup/rollup-win32-x64-msvc`. The relevant overrides were removed and `pnpm-lock.yaml` regenerated.
2. **Generated-client line endings:** Windows line-ending conversion made generated API clients appear modified after codegen even when content hashes were logically unchanged. `.gitattributes` now forces LF for `lib/api-client-react/src/generated/**` and `lib/api-zod/src/generated/**`.
3. **Generated factory test cleanup:** generated server tests killed child processes but did not wait for process exit before deleting SQLite temporary files. Under parallel Windows load this intermittently failed with `EBUSY: resource busy or locked, unlink ... api.sqlite`. The templates now wait for child-process exit before cleanup. A parallel reproduction passed 240/240 generated paid-API test runs after the repair; before repair, the same style of parallel reproduction produced repeated `EBUSY` failures.

## 3. Exact command sequence

Run from the clean checkout unless noted otherwise. On the Windows validation VM, `/tmp/dbshim` supplied Bash and PostgreSQL 16 client wrappers for the backup/restore drill.

```bash
corepack pnpm install --frozen-lockfile
export DATABASE_URL='postgres://postgres:postgres@localhost:5432/sbep_phase15_clean'

corepack pnpm run typecheck
corepack pnpm --filter @workspace/api-server run build
corepack pnpm --filter @workspace/web run build
corepack pnpm --filter @workspace/api-spec run codegen
git status --porcelain lib/api-client-react/src/generated lib/api-zod/src/generated
corepack pnpm audit --prod

corepack pnpm --filter @workspace/scripts run db:migrate
corepack pnpm --filter @workspace/scripts run db:migrate:check
(cd lib/db && corepack pnpm exec drizzle-kit generate --config ./drizzle.config.ts)
git status --porcelain lib/db/drizzle

corepack pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2
bash scripts/db/drill.sh
python docs/engineering/unified-program/verify.py
python docs/engineering/unified-program/verify-phase15.py
```

Fresh migration verification used a separate empty database:

```bash
# create sbep_phase15_fresh_final in PostgreSQL first
DATABASE_URL='postgres://postgres:postgres@localhost:5432/sbep_phase15_fresh_final' \
  corepack pnpm --filter @workspace/scripts run db:migrate
DATABASE_URL='postgres://postgres:postgres@localhost:5432/sbep_phase15_fresh_final' \
  corepack pnpm --filter @workspace/scripts run db:migrate:check
# count tables, then drop sbep_phase15_fresh_final
```

## 4. Observed final results

| Gate | Observed result |
| --- | --- |
| Frozen install | PASS; `@esbuild/win32-x64` and `@rollup/rollup-win32-x64-msvc` were installed |
| Root typecheck | PASS |
| API build | PASS |
| Web build/prerender | PASS; PWA generated, 19 route files prerendered, sitemap and robots generated |
| API codegen | PASS; `codegen_status_count=0` |
| Production dependency audit | PASS; no known vulnerabilities found |
| Existing migrations | PASS through `0032_premium_slapstick.sql` |
| Migration drift check | PASS; verified 33 migration records |
| Fresh migration | PASS; 33 migration records, 634 public tables, 635 tables including the Drizzle journal schema table; database dropped afterward |
| Drizzle generation cleanliness | PASS; `No schema changes, nothing to migrate`, zero checkout differences |
| Full API regression | PASS; 92 files passed, 2 skipped; 524 tests passed, 5 skipped |
| Backup/restore drill | PASS; 635 tables and 1,906 rows restored identically after the test suite was finished and the database was quiescent |
| Program verifier | PASS; 1,144 clauses, 500 lifecycle cells, 57 builds, 82 inherited items, 16 gates, 14 PR ancestors |
| Phase 15 structural verifier | PASS; 83 existing routes, 90 page-map entries, 7 required new surfaces |
| Final checkout cleanliness | PASS; no source or generated-file differences |

## 5. Interpretation and limits

1. The backup/restore row count is expected to differ from the Phase 14 row count because the controlled test database contents differ; validity comes from identical backup/restore comparison, not matching an arbitrary row total.
2. The drill must not run concurrently with the API test suite against the same database. The final passing drill was run after the regression finished.
3. These results validate backend reproducibility in the controlled Windows/PostgreSQL environment. They do not validate production hosting, live payment settlement, live social/ad/provider accounts, real financial custody, signed native installers, physical mobile devices or owner-specific Unreal assets.
4. If any non-documentation backend code changes after `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d`, this reproduction is stale and the full gates must be rerun on the new revision.
