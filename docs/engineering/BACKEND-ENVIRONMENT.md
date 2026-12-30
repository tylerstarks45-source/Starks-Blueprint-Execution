# Backend environment and integration runbook

This document tells Replit/frontend integration work how to configure the backend locally before any production deployment decision. It does not authorize production deployment or live provider configuration.

## 1. Runtime prerequisites

- Node.js 24 or another runtime compatible with the repository package engines/lockfile.
- pnpm through Corepack (`corepack enable`; the repository was validated with pnpm 10.25.0).
- PostgreSQL 16.
- Docker is useful for disposable PostgreSQL containers and backup/restore drills, but is not a production architecture decision.
- `DATABASE_URL` must point at PostgreSQL, not a placeholder.

## 2. Install and validate locally

From a clean checkout of the candidate branch:

```bash
corepack enable
corepack pnpm install --frozen-lockfile
cp .env.example .env    # then fill real values; never commit .env
```

Required variables enforced at server startup:

| Variable | Purpose | Validation |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL connection string | required |
| `SESSION_SECRET` | signs login/session tokens | required, at least 32 characters |
| `CREDENTIAL_ENCRYPTION_KEY` | encrypts stored credentials | required, exactly 64 lowercase/uppercase hex characters |
| `OPENROUTER_API_KEY` | centralized AI model gateway | required |

Recommended operational variables:

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | payments/subscriptions when owner configures Stripe |
| `STRIPE_WEBHOOK_SECRET` | verifies signed Stripe webhooks |
| `RESEND_API_KEY` | transactional email |
| `APP_URL` | canonical application base URL used for links/media |
| `ALLOWED_ORIGINS` | explicit production/browser CORS origins |
| `VITE_API_URL` | frontend API base URL when frontend and backend have different origins |
| `VITE_WS_URL` | WebSocket base when different from API base |
| `OPENROUTER_CATALOG_REFRESH_ENABLED` | set exactly `true` to permit scheduled non-inferential OpenRouter model-catalog metadata refresh; requires `OPENROUTER_API_KEY` and defaults disabled |

Additional integration variables are feature dependent and documented by `.env.example`: Stripe Connect, Namecheap, Tavily/Serper, social providers, Supabase storage, SMTP/Resend and runtime tuning values. Do not invent values or paste placeholders into production.

## 3. Database setup and migration discipline

```bash
export DATABASE_URL='postgres://postgres:postgres@localhost:5432/sbep'
corepack pnpm --filter @workspace/scripts run db:migrate
corepack pnpm --filter @workspace/scripts run db:migrate:check
```

For schema edits only:

```bash
cd lib/db
pnpm exec drizzle-kit generate --config ./drizzle.config.ts
```

Rules:

1. `DATABASE_URL` must be set for migration, migration verification and generation commands.
2. Generated `meta/*_snapshot.json` files must be committed with migrations.
3. Never edit shipped migrations; add a new migration.
4. Test migrations on a copy before production use.
5. The migration journal table is `drizzle.__drizzle_migrations`.
6. `pg_dump`/`pg_restore` major versions must match PostgreSQL 16.

## 4. Backend validation gates

Run these before treating any integration revision as backend validated:

```bash
corepack pnpm run typecheck
corepack pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2
corepack pnpm --filter @workspace/api-server run build
corepack pnpm --filter @workspace/web run build
corepack pnpm --filter @workspace/api-spec run codegen
python docs/engineering/unified-program/verify.py
python docs/engineering/unified-program/verify-phase14.py
python docs/engineering/unified-program/verify-phase15.py
corepack pnpm audit --prod
```

Windows note: shell scripts and PostgreSQL client behavior differ on Windows. Use a real Bash environment and PostgreSQL 16-compatible clients. In the validation VM, disposable Docker client wrappers were used; those wrappers are local tooling, not committed product code.

## 5. Starting services for frontend integration

The exact workspace scripts should be read from `package.json` at integration time. Typical integration needs:

1. Apply migrations.
2. Start `@workspace/api-server` with the backend environment.
3. Start `@workspace/web` with `VITE_API_URL` pointing at the API.
4. Confirm `GET /api/healthz` returns healthy JSON before opening frontend pages.
5. Use an authenticated user token from the normal login flow; do not seed bearer tokens into client code.
6. For ASH Live, connect to `/api/ash-live` using subprotocol `ash-live.v1` and verify ingress permits WebSocket upgrade.

## 6. Provider configuration posture

The backend can use these providers only when owner-approved credentials/configuration exist:

- OpenRouter: centralized AI model gateway.
- Stripe: payments/subscriptions/webhooks; test mode must remain visibly non-live.
- Resend/SMTP: transactional email.
- Tavily/Serper: search; fallback may use Perplexity through OpenRouter.
- Social/ads/commerce/supplier connectors: connector/custom-integration governed.
- Namecheap: domain features.
- Supabase storage: media/object storage when configured.

Never represent mock, typed sandbox or no-provider behavior as live-provider verification. Live provider configuration is an owner/operator step after backend handoff review.

## 7. Security operations

- `.env` files must never be committed.
- `CREDENTIAL_ENCRYPTION_KEY` must be generated randomly and backed up securely; losing it makes encrypted stored credentials unreadable.
- `SESSION_SECRET` rotation behavior is token/security sensitive; plan rotation deliberately.
- Browser origins must be explicit; do not use wildcard credentialed CORS.
- Do not expose API keys or decrypted credentials in API responses, logs, screenshots or frontend source.
- Keep Stripe webhook endpoints raw-body signed; do not parse/re-serialize before signature verification.
- Sandbox generated pages use a credentialess relaxed CORS surface; this must not be copied onto ordinary authenticated API routes.

## 8. Failure behavior to preserve

- Missing required environment fails fast at startup.
- Provider call failure must surface as a controlled API/provider error, not fabricated success.
- Spend/transfer/fulfillment actions must not be retried blindly after ambiguous network failure.
- Crash-uncertain externally visible side effects require owner reconciliation in the operations lifecycle.
- Rate-limit responses are intentional safety behavior and should be displayed without retry storms.
