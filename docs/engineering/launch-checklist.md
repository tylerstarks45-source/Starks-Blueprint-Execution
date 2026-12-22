# Launch activation checklist

Current controlling checklist for the post-Project-TITAN backend. The historical pre-TITAN checklist is preserved below only as evidence; its old PR numbers and open/merged labels are not current launch state.

Prepared after `origin/main` commit `f048408c6bfca42a15f6d6e71cbe7f9dcd5177dc` (`Harden client release validation and scoped desktop control (#114)`). The NEXUS continuation is currently on [PR #116](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/116), not `main`; the green reviewed PR head `6282ced3490cbadd001182036dfe8197ab80cbcd` has already been transferred into the original owner-controlled Replit backend workspace and validated there. Do not treat any historical SHA as a fixed final candidate for future transfers.

## 1. Verified complete

| Area | Current evidence |
| --- | --- |
| Project TITAN backend Phases 22-45 | Merged through PRs #88-#111; final local backend regression was 676 passed / 1 intentionally skipped / 0 failed; all 70 mandatory scenarios mapped |
| Post-merge backend stabilization/evidence | PRs #112-#113 merged |
| Client release validation | PR #114 merged; Windows/macOS/Linux unsigned desktop packaging CI and mobile typecheck/static-bundle CI exist and passed on `main` |
| Scoped desktop-control truthfulness | PR #114 merged; reference agent reports exact capabilities, implements bounded file/URL/notification/screenshot actions, and fails unsupported mouse control closed |
| Release integration directive | `docs/engineering/titan/phase45-replit-transfer-instructions.md` |
| Recovery/security/performance evidence | `docs/engineering/titan/phase44-*` artifacts |
| Capability/API inventory | `docs/engineering/titan/phase43-capability-map.json` |
| Project NEXUS backend/frontend launch-readiness continuation | PR #116 branch evidence in `docs/engineering/nexus/launch-readiness-final-evidence-2026-12-21.md`; full backend regression 838 passed / 6 intentional external skips / 0 failed on final runtime validation; final evidence head `6282ced3490cbadd001182036dfe8197ab80cbcd` |
| Server-controlled compute viewport proxy | Implemented/offline-tested; provider stream credentials stay server-side; live provider activation still external |
| Compute customer/owner frontend surfaces | `/compute` and `/owner/compute` implemented without private screen/file/credential exposure; live provider end-to-end validation still external |
| Original Replit backend transfer | Completed in the original owner-controlled Replit workspace using merge-preserving transfer; merge commit `8fc0795c13048777553c0117b3f9f5aa994b5b5d`, acceptance commit `c4bc91072f793fe874d412d90e8305a3afad9c48`, evidence in `docs/engineering/nexus/replit-backend-acceptance-2026-12-21.json` |

No production deployment, live provider spend, real-money activation, custody/settlement, domain migration, signed-installer release, or public launch is claimed by the items above.

## 2. Source to move into Replit

The original owner-controlled Replit backend transfer has already been performed and validated with reviewed source head `6282ced3490cbadd001182036dfe8197ab80cbcd`. For any future migration into the separate launch account, use the exact reviewed green head of the integration branch chosen at that time. Until PR #116 is merged, that means the current green head of `devin/1797784600-nexus-phase1`; after merge, use current reviewed `origin/main`. Do not use the historical `devin/final-integration-candidate` branch or old hard-coded Phase 17 SHAs. Before a new integration run:

```bash
git fetch origin
git rev-parse origin/main
git ls-remote origin devin/1797784600-nexus-phase1
```

Record the printed SHA in the Replit integration acceptance record. Preserve Replit-managed values in the target workspace. In particular compare before overwriting `.replit`, `replit.nix`, `.replitignore`, secrets, object-storage bucket IDs, port mappings, deployment settings, Stripe price IDs and any Replit-owned workflow metadata.

## 3. Replit backend transfer procedure

1. Sign in to the correct owner-controlled Replit account/workspace. Do not share passwords in chat or files.
2. Export or otherwise back up the current workspace files and database before merging new code.
3. Pull/merge current reviewed `origin/main`; do not copy files piecemeal.
4. Preserve target-workspace Replit configuration and secrets. Never write secret values to the repository.
5. Install dependencies:

   ```bash
   corepack pnpm install --frozen-lockfile
   ```

6. Configure required secret names through Replit Secrets:

   - `DATABASE_URL`
   - `SESSION_SECRET`
   - `CREDENTIAL_ENCRYPTION_KEY`
   - `OPENROUTER_API_KEY`

   Optional provider activation values such as `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RESEND_API_KEY`, `APP_URL`, search/provider OAuth keys and object-storage values are configured only when that feature is intentionally activated.
7. Apply migrations first against a staging copy or protected backup rehearsal, not directly against untested production data:

   ```bash
   node scripts/pnpm-shim.cjs --filter ./scripts run db:migrate
   node scripts/pnpm-shim.cjs --filter ./scripts run db:migrate:check
   ```

8. Run the backend gates. In the original Replit workspace, use serialized typechecks and targeted deployable-artifact builds because recursive root typecheck can exhaust memory and root recursive build reaches the desktop Tauri artifact without `cargo`:

   ```bash
   NODE_OPTIONS='--max-old-space-size=3072' node scripts/pnpm-shim.cjs run typecheck:libs
   NODE_OPTIONS='--max-old-space-size=3072' node scripts/pnpm-shim.cjs --workspace-concurrency=1 -r --filter "./artifacts/**" --filter "./scripts" --if-present run typecheck
   node scripts/pnpm-shim.cjs --filter @workspace/api-server run build
   node scripts/pnpm-shim.cjs --filter @workspace/web run build
   ```

9. Start the existing artifact services; do not invent a replacement architecture:
   - API: `artifacts/api-server/.replit-artifact/artifact.toml`, port 8080, production entry `artifacts/api-server/dist/index.mjs`
   - Web: `artifacts/web/.replit-artifact/artifact.toml`, port 22333, static production build
   - Mobile manifest/update server where needed: `artifacts/mobile/.replit-artifact/artifact.toml`, port 18115
10. Verify before any public exposure:
    - `GET /api/healthz` returns healthy;
    - `GET /api/readyz` returns ready;
    - owner login works with a real owner-created account;
    - ASH conversation continuity survives navigation/reload;
    - the Devices page shows only truthfully reported control capabilities;
    - Stripe/webhook/provider calls are absent or explicitly configured, never fabricated.

Optional staging-only smoke scripts are `scripts/phase19-runtime-smoke.mjs` and `scripts/phase20-ash-continuity-smoke.mjs`. They create isolated test records/browser state and must not be run against production data without owner approval.

## 4. Owner-controlled activation still required

These are not complete and must not be represented as complete:

1. New launch/migration Replit account access/sign-in and final target workspace selection. The original development backend transfer itself has already been verified.
2. Production PostgreSQL backup, migration rehearsal, monitoring and rollback confirmation.
3. Live OpenRouter credit/spend approval and production model routing verification.
4. Stripe/payment provider live keys, webhook secret/events, payout/connect review, refund/dispute handling and financial/legal review.
5. Live marketplace custody/settlement/licensing/compliance review.
6. Domain/DNS/TLS migration in the separate owner-controlled launch account. The currently observed `starksglobalgroup.net` TLS failure must be retested and fixed there before launch.
7. Production deployment approval in Replit, including autoscale/replica behavior and environment separation.
8. Signed desktop releases: Windows signing, macOS signing/notarization, Linux packaging acceptance, owner-controlled release hosting, and target-OS device-permission tests. Unsigned CI bundles are compile evidence only.
9. Mobile release: owner-controlled Expo/Apple/Google credentials, signing assets, physical-device or approved emulator validation, and store review. Expo static bundles are not native store builds.
10. Owner-supplied dashboard-only Unreal asset/project integration and validation.
11. Live third-party provider OAuth/API connections with owner-approved scopes.
12. Owner-authorized E2B/provider credentials, verified pricing/metering, commercial approval, network-isolation evidence and compute activation for NEXUS.
13. Live provider end-to-end compute viewport verification, including cursor, keyboard, browser, applications, terminal, file and software-development activity. The offline-tested proxy must not be represented as live production proof.
14. Compute-credit commercial activation review, including Stripe live webhook/payment-method/refund/dispute validation, legal/accounting review and explicit enablement.
15. Final production smoke, backup/restore drill, monitoring alert test, rollback rehearsal, security review and explicit public-launch approval.

## 5. Launch decision rule

The backend can be considered ready for Replit integration once the transfer verification in section 3 passes. The platform is not ready for public launch until every applicable owner-controlled activation item in section 4 is complete or explicitly deferred in writing by the owner. Financial outcomes must never be guaranteed or fabricated.

---

## Historical pre-TITAN checklist (superseded evidence)

Use the [current Replit handoff](REPLIT-HANDOFF.md) and [exact-candidate acceptance matrix](implementation-plan.md#phase-7--exact-candidate-acceptance-and-one-public-release) for release decisions. The sections below record the original backend hardening sequence from before the integration branch landed.

Status of each launch area, which PR covers it, and what only the owner can do.
"Open PR" means the fix exists and is tested but is **not on `main` or the live site** until merged.

### Areas

| Area | Status | Covered by |
|---|---|---|
| Secrets removed from repo, security headers, AI rate limits, error redaction, parameterized SQL, dependency patches | Open PR | #1 |
| Launch-hardening admin routes callable anonymously (unawaited admin check) | Open PR | #10 |
| Authorization on every mutating route; tenant isolation on engine routes | Open PR | #6 → #8 |
| Scheduler / revenue sync run on one instance at a time (Replit autoscale) | Open PR | #5 |
| Startup config validation, `/api/readyz`, JSON 404/500 errors, graceful shutdown | Open PR | #24 |
| Stripe webhook: verified, idempotent, atomic (credits + payouts commit together, retries re-apply) | Open PR | #25 |
| Database backup / restore scripts + CI restore drill | Open PR | #7 |
| Versioned migrations + CI with Postgres | Merged | #3 |
| Generated API clients reproducible, CI drift check | Open PR | #9 |
| Current OpenRouter model IDs (research was broken) | Open PR | #16 |
| Voice / transcription / images via OpenRouter with credit billing | Open PR | #11 → #14 |
| Memory add / system launch / credential save 400s | Open PR | #23 |

### Merge order

Merge top to bottom. An arrow means the second PR is built on the first.

1. #1 security hardening
2. #10 admin check
3. #5 single-runner locks
4. #6 auth sweep → #8 tenant isolation
5. #7 backup / restore
6. #9 API client drift check
7. #24 launch readiness, #25 Stripe webhook
8. #23 numeric user id
9. #16 model IDs (required by #15 and #18)
10. #11 OpenRouter media → #14 media store
11. #12 ASH tools → #13 Unreal command center (also needs #11)
12. #12 → #20 specialists → #21 ASH dock / Brain / Stats → #26 ASH Guide (and #22 audit doc)
13. #15 weekly research → #18 daily online-income research
14. #17 measured outcomes → #19 confidence calibration
15. #4 engineering docs (any time)

Later PRs may need a rebase after earlier ones merge; ask Devin to resolve conflicts.

### Original owner-only actions

- Rotate `ADMIN_BOOTSTRAP_TOKEN` (it is committed in `.replit` on `main` until #1 merges), admin passwords, and the OpenRouter key that was shared in chat.
- Make the repositories private.
- Replit Secrets (production): `DATABASE_URL`, `SESSION_SECRET` (≥32 chars), `CREDENTIAL_ENCRYPTION_KEY` (64 hex), `OPENROUTER_API_KEY` are **required** — after #24 the server refuses to start without them. Also set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RESEND_API_KEY`, `APP_URL=https://starksglobalgroup.net`.
- Database: follow the current [versioned migration and verification procedure](database-migrations.md) on a protected copy and back up production before applying it.
- Run one real backup + restore drill against a copy of production (#7).
- Point an uptime monitor at `https://starksglobalgroup.net/api/readyz` (503 = database unreachable).
- In Stripe, confirm the webhook endpoint and signing secret match `STRIPE_WEBHOOK_SECRET`. Subscribe it to the events listed in `REPLIT-HANDOFF.md` (including refunds, disputes and failed invoices) and enable Connect for creator payouts.
