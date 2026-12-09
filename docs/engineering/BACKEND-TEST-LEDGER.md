# Backend test ledger

This ledger records the controlled evidence inherited and reproduced by the Phase 15 backend handoff. It is not live-provider, production or public-launch acceptance.

Validated Phase 15 cumulative code revision: `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d`.
Inherited Phase 14 validated code revision: `d9ead21d770b5c00464c6c7d79df819283adb948`.

## 1. Phase 15 clean-checkout cumulative gates

Clean-checkout reproduction used `C:\Users\Administrator\phase15-clean-checkout` at exactly `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d` with Node `v24.22.2`, Corepack pnpm `10.25.0` and Docker `postgres:16`.

| Gate | Command/evidence | Result at validated revision |
| --- | --- | --- |
| Frozen install | `corepack pnpm install --frozen-lockfile` | PASS; platform optional dependencies for Rollup/esbuild present |
| Full API regression | `corepack pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2` | PASS: 92 files passed, 2 skipped; 524 tests passed, 5 skipped |
| Generated-factory cleanup reproduction | repeated generated paid-API test runs | PASS after repair: 240/240 parallel runs passed; pre-repair reproduction showed Windows `EBUSY` SQLite cleanup failures |
| Root typecheck | `corepack pnpm run typecheck` | PASS |
| API build | `corepack pnpm --filter @workspace/api-server run build` | PASS |
| Web build/prerender | `corepack pnpm --filter @workspace/web run build` | PASS, including PWA generation, 19 prerendered route files, sitemap and robots generation |
| API codegen drift/build | `corepack pnpm --filter @workspace/api-spec run codegen` | PASS, zero generated-file checkout differences |
| Production dependency audit | `corepack pnpm audit --prod` | PASS, no known production advisories |
| Existing migrations | `corepack pnpm --filter @workspace/scripts run db:migrate` | PASS through `0032_premium_slapstick.sql` |
| Fresh migration | fresh database plus journal check | PASS, 33 migration records, 634 public tables and 635 tables including the Drizzle journal schema table |
| Migration drift check | `corepack pnpm --filter @workspace/scripts run db:migrate:check` | PASS, 33 records verified |
| Drizzle generation cleanliness | `cd lib/db && corepack pnpm exec drizzle-kit generate --config ./drizzle.config.ts` plus git status | PASS, no schema/migration drift |
| Backup/restore drill | `scripts/db/drill.sh` after tests completed and the database was quiescent | PASS: 635 tables and 1,906 rows restored identically |
| Program verifier | `python docs/engineering/unified-program/verify.py` | PASS |
| Phase 15 verifier | `python docs/engineering/unified-program/verify-phase15.py` | PASS: 83 existing routes, 90 page-map entries, 7 required lifecycle surfaces |
| Checkout cleanliness after validation | `git status --porcelain` | PASS, no source or generated-file differences |

GitHub CI and Devin Review results for the validated revision are recorded in `docs/engineering/unified-program/phase15-validation.json` and in the PR evidence after the final workflow run completes.

## 2. Inherited Phase 14 cumulative evidence

The Phase 14 candidate at `d9ead21d770b5c00464c6c7d79df819283adb948` previously passed the full API regression with 92 files passed, 2 skipped, 524 tests passed and 5 skipped. Its backup/restore drill restored 635 tables and 17,346 rows identically. The focused Phase 14 regression passed 2/2 tests, and the regression matrix covered all 50 businesses, scenarios A-L, revenue streams R01-R26 and eight lifecycle families. Those results remain inherited evidence; the Phase 15 revision was independently rerun because Phase 15 changed dependency metadata, generated-file line-ending rules and generated factory test cleanup.

## 3. Regression matrix completeness

`docs/engineering/unified-program/phase14-regression-matrix.json` covers:

- all 50 original business lifecycle records;
- scenarios A-L;
- revenue streams R01-R25 with evidence and R26 explicitly blocked/unspecified;
- eight lifecycle families: Software, Store, Digital/education, Affiliate/lead, Media, Services, Community/marketplace, Hybrid/open-ended;
- quality gates for compatibility, security, load/reliability and reproducibility;
- external provider acceptance independently marked not claimed.

## 4. Focused phase evidence

| Phase/evidence file | Controlled behavior represented |
| --- | --- |
| `route-auth-sweep.test.ts` | unauthenticated callers cannot enumerate or use protected validation/state as an oracle |
| `business-event-retry.test.ts` | durable business-event retry/recovery, transaction consistency and timestamp matching |
| `runtime-job-retry.test.ts` | tenant-isolated runtime retry recovery |
| `browser-agent-authority.test.ts` | browser-agent authorization and tenant isolation |
| `browser-egress-chromium.test.ts` | real Chromium egress behavior in the controlled environment |
| `income-missions.test.ts`, `creator-payouts.test.ts` | mission/income-plan and payout safety behavior |
| `phase5-extension-system.test.ts` | documentation-grounded integrations, sandbox testing, owner approval, versioning, rollback, revocation and tamper rejection |
| `phase6-workspace.test.ts` | owner/business-scoped workspace, project, asset, health, activity and snapshot aggregation |
| `phase7-factory.test.ts` | factory builds, source/artifact hashes, revisions, deployment, maintenance, rollback and generated-test process cleanup evidence |
| `phase8-commerce.test.ts` | checkout, idempotency, inventory, entitlement, refund/dispute, access and ledger behavior |
| `phase9-acquisition.test.ts` | campaigns, creative/media, owner-bounded budgets, test execution, posts, attribution and evaluation |
| `phase10-operations.test.ts` | workflows, consent, contracts/invoices, service runs, leases, recovery, approval settlement and side-effect reconciliation |
| `phase11-learning.test.ts` | compile/version/rollback/activation/evaluation/research behavior, privacy filters and deterministic reuse measurement |
| `phase12-economy.test.ts` | currency-scoped wallets/ledger, concurrent reservations, measurement, reconciliation, portfolio and simulated growth allocation |
| `phase13-devices.test.ts`, `ash-live.test.ts` | device registration/scopes, shared conversations, exact sequence/idempotency, interruption/replay, surface immutability and real WebSocket flow |
| `phase14-regression.test.ts` | one composed cross-phase owner journey and static regression-matrix completeness |

## 5. Important evidence limitations

1. Most focused tests use controlled/mock provider boundaries. They verify backend logic and side-effect safety, not live provider acceptance.
2. The ASH Live WebSocket test used a real browser/server WebSocket path in a controlled local environment, not production ingress.
3. Stripe/payment behavior validated in the lifecycle tests is typed/test evidence, not live settlement.
4. Treasury behavior is simulation-only.
5. Physical mobile validation, signed desktop/mobile artifacts and real owner Unreal assets remain external client work.
6. These results apply only to `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d`. Any non-documentation backend change requires rerunning applicable tests and, for release acceptance, the full cumulative gates.

## 6. How to reproduce

Use `docs/engineering/BACKEND-ENVIRONMENT.md` for environment setup, then follow `docs/engineering/PHASE15-CLEAN-CHECKOUT-REPRODUCTION.md` for the exact clean-checkout reproduction sequence and observed results.
