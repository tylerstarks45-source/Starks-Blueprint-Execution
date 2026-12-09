# Backend test ledger

This ledger records the controlled evidence inherited by the Phase 15 backend handoff. It is not live-provider, production or public-launch acceptance.

Validated cumulative code revision before Phase 15 documentation: `d9ead21d770b5c00464c6c7d79df819283adb948`.

## 1. Cumulative regression gates

| Gate | Command/evidence | Result at validated revision |
| --- | --- | --- |
| Full API regression | `corepack pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2` | PASS: 92 files passed, 2 skipped; 524 tests passed, 5 skipped |
| Focused Phase 14 regression | `phase14-regression.test.ts` | PASS: 2/2 tests |
| Root typecheck | `corepack pnpm run typecheck` | PASS |
| API build | `corepack pnpm --filter @workspace/api-server run build` | PASS |
| Web build/prerender | `corepack pnpm --filter @workspace/web run build` | PASS |
| API codegen drift/build | `corepack pnpm --filter @workspace/api-spec run codegen` | PASS, clean generated output |
| Production dependency audit | `corepack pnpm audit --prod` | PASS, no known production advisories |
| Existing migrations | `corepack pnpm --filter @workspace/scripts run db:migrate` | PASS through `0032_premium_slapstick.sql` |
| Fresh migration | fresh database plus journal check | PASS, 33 journal records |
| Migration drift check | `corepack pnpm --filter @workspace/scripts run db:migrate:check` | PASS |
| Drizzle generation cleanliness | `cd lib/db && pnpm exec drizzle-kit generate --config ./drizzle.config.ts` plus git status | PASS, no schema/migration drift |
| Backup/restore drill | `scripts/db/drill.sh` | PASS: 635 tables and 17,346 rows restored identically |
| Program verifier | `python docs/engineering/unified-program/verify.py` | PASS |
| Phase 14 verifier | `python docs/engineering/unified-program/verify-phase14.py` | PASS |
| GitHub CI at validated revision | PR #60 workflow run | PASS before acceptance docs commit |
| Devin Review at validated revision | PR #60 review | PASS/no unresolved findings |

## 2. Regression matrix completeness

`docs/engineering/unified-program/phase14-regression-matrix.json` covers:

- all 50 original business lifecycle records;
- scenarios A–L;
- revenue streams R01–R25 with evidence and R26 explicitly blocked/unspecified;
- eight lifecycle families: Software, Store, Digital/education, Affiliate/lead, Media, Services, Community/marketplace, Hybrid/open-ended;
- quality gates for compatibility, security, load/reliability and reproducibility;
- external provider acceptance independently marked not claimed.

## 3. Focused phase evidence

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
| `phase7-factory.test.ts` | factory builds, source/artifact hashes, revisions, deployment, maintenance and rollback evidence |
| `phase8-commerce.test.ts` | checkout, idempotency, inventory, entitlement, refund/dispute, access and ledger behavior |
| `phase9-acquisition.test.ts` | campaigns, creative/media, owner-bounded budgets, test execution, posts, attribution and evaluation |
| `phase10-operations.test.ts` | workflows, consent, contracts/invoices, service runs, leases, recovery, approval settlement and side-effect reconciliation |
| `phase11-learning.test.ts` | compile/version/rollback/activation/evaluation/research behavior, privacy filters and deterministic reuse measurement |
| `phase12-economy.test.ts` | currency-scoped wallets/ledger, concurrent reservations, measurement, reconciliation, portfolio and simulated growth allocation |
| `phase13-devices.test.ts`, `ash-live.test.ts` | device registration/scopes, shared conversations, exact sequence/idempotency, interruption/replay, surface immutability and real WebSocket flow |
| `phase14-regression.test.ts` | one composed cross-phase owner journey and static regression-matrix completeness |

## 4. Important evidence limitations

1. Most focused tests use controlled/mock provider boundaries. They verify backend logic and side-effect safety, not live provider acceptance.
2. The ASH Live WebSocket test used a real browser/server WebSocket path in a controlled local environment, not production ingress.
3. Stripe/payment behavior validated in the lifecycle tests is typed/test evidence, not live settlement.
4. Treasury behavior is simulation-only.
5. Physical mobile validation, signed desktop/mobile artifacts and real owner Unreal assets remain external client work.
6. These results apply only to the validated code revision. Any non-documentation backend change requires rerunning applicable tests and, for release acceptance, the full cumulative gates.

## 5. How to reproduce

Use `docs/engineering/BACKEND-ENVIRONMENT.md` for environment setup, then run the cumulative commands in section 1. For a clean-checkout reproduction, use `docs/engineering/PHASE15-CLEAN-CHECKOUT-REPRODUCTION.md`.
