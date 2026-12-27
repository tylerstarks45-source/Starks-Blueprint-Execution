# Project FINALITY — Replit Synchronization Instructions

Date: 2026-12-27  
Purpose: exact procedure for importing the verified FINALITY GitHub release into the original Replit SGG workspace. Project FINALITY does not independently perform the final Replit upgrade.

## 1. Inputs Replit AI must use

| Input | Value |
|---|---|
| GitHub repository | `tylerstarks45-source/Starks-Blueprint-Execution` |
| Original Replit workspace | `https://replit.com/@ronaldbrandon25/Starks-Blueprint-Execution` |
| Final release commit SHA | Record the exact post-merge SHA from the final FINALITY report before syncing; do not sync an intermediate branch SHA |
| Backup requirement | Create a Replit branch/copy and database backup before changing files or migrations |

## 2. Pre-sync verification

In the Replit workspace shell:

```bash
git status --short
git rev-parse HEAD
git log --oneline -5
git remote -v
```

Requirements before proceeding:

1. Worktree must be clean or every uncommitted change must be intentionally backed up.
2. Existing Replit-only orbital/dashboard/environment work must be preserved.
3. Create a backup branch, for example `backup/pre-finality-sync-$(date -u +%Y%m%dT%H%M%SZ)`.
4. Back up the database before migrations.
5. Do not force-push, reset away owner/Replit changes, or overwrite `.replit` runtime secrets/environment.

## 3. Import sequence

1. Fetch the final GitHub release.
2. Merge or cherry-pick the exact final release commit recorded in the final report.
3. Resolve conflicts by preserving merged GitHub backend correctness and Replit-only environment/runtime configuration that is intentionally local.
4. Do not copy secrets from GitHub; none should exist there.
5. Install frozen dependencies with the workspace package manager exactly as configured.
6. Apply database migrations using the repository migration procedure (`pnpm --filter @workspace/scripts run db:migrate`, or the workspace shim equivalent), not ad-hoc schema edits.
7. Rebuild `@workspace/db` declarations after any schema/migration change before API typecheck (`pnpm run typecheck:libs`).
8. Run serialized typecheck/build validation appropriate to Replit resource limits.

Suggested validation commands, adjusted to the workspace package-manager shim if necessary:

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/web run build
```

The root recursive desktop/Tauri build is not a required Replit acceptance gate when desktop cargo/signing prerequisites are absent; API and web artifact builds are required.

## 4. Routing/environment verification

FINALITY corrected the repository `.replit` port mapping so the public root external port targets the web artifact:

- API `/api` -> port `8080`
- Web `/` -> port `22333`, external port `80`
- Mobile `/mobile/` -> port `18115`
- Mockup `/__mockup` -> port `8081`

After restart, verify:

```bash
curl -i http://127.0.0.1:8080/api/healthz
curl -i http://127.0.0.1:8080/api/readyz
curl -i http://127.0.0.1:8080/api/diagnostics/runtime
curl -I http://127.0.0.1:22333/
```

Then verify the externally visible development URL in an authenticated Replit browser session. Private Replit development domains may redirect unauthenticated external clients to silent-auth HTML; that is Replit platform behavior, not proof that the app failed.

Use `/api/diagnostics/runtime` to distinguish the backend instance. It must not expose secrets. If `releaseSha` is null, the deployment environment did not inject a release identifier; use the workspace Git SHA as local evidence and configure a release SHA variable in the next deployment improvement.

## 5. Required authenticated smoke checks

Using a controlled test account or the owner account, verify at minimum:

1. Login succeeds with correct credentials and fails with wrong credentials.
2. Public signup remains closed with `rollout_closed` when verified under production runtime settings (`NODE_ENV=production` with `PUBLIC_ROLLOUT_OPEN` unset/false). In development mode the rollout helper intentionally permits local signup unless production settings are used.
3. `/user-dashboard` renders without error boundary.
4. `/dashboard?orbitalRoom=preview` renders the PlayCanvas preview.
5. `/compute` renders compute truth state even though E2B/commercial compute is inactive.
6. `/ash-brain` renders without missing dependency/page errors.
7. ASH conversation continuity survives navigation across pages.
8. Device lifecycle state reconnects/replays without resetting the shared conversation.
9. Compute purchase remains fail-closed unless commercial activation is explicitly approved.
10. ADAPT/NEXUS read-only endpoints return truthful inactive or controlled-environment states.
11. Browser console has no missing chunk, dependency 504, or uncaught page error on the target routes.

## 6. Post-sync acceptance record

Create a JSON or Markdown acceptance record in the Replit workspace documenting:

- exact final GitHub SHA imported;
- Replit commit SHA after import;
- backup branch and database backup location;
- migration count and latest migration;
- dependency install result;
- typecheck/build results;
- health/readiness/runtime diagnostics responses;
- authenticated browser route results;
- intentional remaining differences from GitHub;
- owner-controlled activation items not performed.

Do not commit secrets, connection strings, provider keys, tokens, or raw `.replit` secret values into that record.

## 7. What Replit AI must not do

1. Do not redesign the public website or signed-in frontend beyond integration instructions.
2. Do not enable public registration without explicit owner approval.
3. Do not activate paid services, E2B spend, live compute purchases, or live Stripe transactions without owner approval.
4. Do not treat PlayCanvas orbital preview as completed Unreal integration.
5. Do not treat sandbox ADAPT autonomy as production autonomy.
6. Do not overwrite orbital/dashboard work merely because it differs from GitHub; reconcile intentionally.
7. Do not report successful compilation as proof of runtime operation.

## 8. Handoff to frontend integration

After backend synchronization is accepted, use `docs/engineering/finality/frontend-integration-map.md` as the signed-in frontend integration contract and `production-activation-checklist.md` as the launch-gate boundary. The next stage is frontend integration, not public launch.
