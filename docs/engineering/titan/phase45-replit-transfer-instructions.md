# Project TITAN Phase 45 Replit transfer instructions

Audience: Replit AI or the engineer integrating the verified backend into the STARKS Global Group/Replit workspace.

This document supersedes older candidate-specific handoff revisions for the Project TITAN backend. It is an integration directive only. It does **not** authorize production deployment, live provider activation, real-money activation, domain migration or public launch.

## Fixed source of truth

Use the merged Phase 45 pull request and current `origin/main` after merge. Do not use older hard-coded candidate SHAs in historical handoff documents. Before integration:

```bash
git fetch origin
git rev-parse origin/main
git log --oneline --grep='Project TITAN Phase 45' -1
```

Record the resulting final repository commit in the Replit integration acceptance record. If the Phase 45 PR is not merged yet, stop; do not integrate a moving branch as final.

## Read these artifacts together

- `docs/engineering/launch-checklist.md` — current post-TITAN launch activation checklist, including PR #114 client validation and owner-only activation items.
- `docs/engineering/titan/launch-activation-status.json` — machine-readable post-TITAN activation/blocker status.
- `docs/engineering/titan/phase45-release-package.md` — final package index and non-claims.
- `docs/engineering/titan/phase45-acceptance-matrix.json` — exact 70-scenario evidence matrix.
- `docs/engineering/titan/phase45-release-inventory.json` — machine-readable inventories.
- `docs/engineering/titan/phase45-validation.json` — final runtime/build/test results once recorded.
- `docs/engineering/titan/phase43-capability-map.json` — complete static capability/API/frontend contract map (144 capabilities, 1557 operations).
- `docs/engineering/titan/phase43-frontend-contracts.md` — frontend integration matrix.
- `docs/engineering/titan/phase44-infrastructure-requirements.md` — deployment/infrastructure requirements.
- `docs/engineering/titan/recovery-procedures.md` and `docs/engineering/titan/incident-response-runbook.md` — recovery operations.
- `docs/engineering/titan/phase22-baseline.md` through `phase44-validation.json` — phase-by-phase evidence.

## Merge rules for Replit AI

1. Preserve `.replit`, `replit.nix`, `.replitignore`, Replit secrets, object-storage IDs, port mappings and deployment settings unless the owner explicitly approves a change.
2. Do not overwrite Replit-specific configuration with repository defaults. Compare first; keep Replit-managed values.
3. Pull or merge `origin/main`; do not copy files piecemeal without understanding the workspace layout.
4. Do not delete existing routes, migrations, tests, documentation, generated clients, evidence artifacts or frontend behavior because they look unfamiliar.
5. Do not recreate ASH, the Executive Brain, APEX, OMEGA, the runtime, the ledger, the marketplace or approval systems. Integrate with the existing backend.
6. Keep OpenRouter as the only model inference gateway. Browser/frontend code must not call model providers directly.
7. Apply database migrations with the documented migration command before starting the backend. Never use destructive reset against production or owner data.
8. Configure secrets through Replit Secrets. Never write secret values to files, tests, logs, frontend storage or documentation.
9. Keep financial behavior simulation-only unless a future owner-authorized phase explicitly adds licensed custody/payment execution.
10. Do not treat sandbox deployment evidence as production deployment evidence.
11. Do not hide owner approval requirements in the UI.
12. Preserve earnings/disclaimer copy and never guarantee financial outcomes.

## Required backend environment without secret values

Core required values:

- `DATABASE_URL` — PostgreSQL connection string.
- `SESSION_SECRET` — server-side session/JWT signing secret.
- `CREDENTIAL_ENCRYPTION_KEY` — exactly the configured credential-encryption key format required by the backend.
- `OPENROUTER_API_KEY` — OpenRouter key for approved centralized inference.

Common optional/provider values are inventoried in `phase45-release-inventory.json`; absence must degrade gracefully unless the corresponding provider feature is explicitly activated. Replit-managed `REPLIT_*` values are environment-provided and must not be fabricated.

## Startup verification

From the repository root in Replit:

```bash
corepack pnpm install --frozen-lockfile
node scripts/pnpm-shim.cjs --filter ./scripts run db:migrate:check
node scripts/pnpm-shim.cjs run typecheck
node scripts/pnpm-shim.cjs run build
```

Start the API and web services using the existing workspace scripts/ports. Verify:

- `GET /api/healthz` returns `ok` and the expected release header when release stamping is available;
- `GET /api/readyz` returns ready;
- authenticated login works;
- ASH conversation continuity survives navigation;
- no direct database access is added to browser code.

## Frontend redesign boundary

Replit performs the signed-in frontend redesign after backend acceptance. Use `phase43-frontend-contracts.md` and the capability map. Do not use the redesign as an excuse to replace backend behavior. Every page must handle loading, empty, error, permission, approval, conflict and rate-limit states.

The global ASH architecture must remain one server-owned conversation across pages. Voice input/output is explicit user-controlled behavior. Device/control affordances must display truthful capability status; a browser page or PWA by itself does not grant unrestricted OS control.

## External activation still required after integration

These are owner-controlled activation steps, not completed by the backend acceptance:

- production deployment approval;
- live OpenRouter spend/provider activation;
- payment/provider credentials and webhook configuration;
- domain/DNS migration in the separate launch account;
- signed desktop/mobile installers and OS-specific permission review;
- real Unreal asset/project connection;
- live marketplace custody/settlement/legal review;
- public launch approval.

## If uncertain

Stop and preserve the current state. Incorrect merging is worse than slow merging. Consult the machine-readable inventories before changing architecture or deleting anything.
