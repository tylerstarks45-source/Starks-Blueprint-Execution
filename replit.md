# SBEP — Starks Blueprint Execution Platform

An AI-powered automation platform for starksglobalgroup.net. Users select blueprints, connect their tools via credential input, and an AI agent builds/runs automated income systems on their behalf. Revenue via subscription tiers.

> **Merging work from GitHub?** Read `docs/engineering/REPLIT-HANDOFF.md` first and follow its section 0 step by step: it pulls `main` into Replit without losing Replit-side work, updates the existing database safely, and lists the owner-only steps, secrets and rules for further changes.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080, proxied at `/api/*`)
- `pnpm --filter @workspace/web run dev` — run the React frontend (port 22333, proxied at `/`)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)

## Required Environment Variables

- `DATABASE_URL` — Postgres connection string (auto-provisioned)
- `SESSION_SECRET` — JWT signing secret (provisioned)
- `OPENROUTER_API_KEY` — OpenRouter API key for all platform AI inference and built-in media generation, including the speech fallback in `POST /api/media-gen/tts` when a user has no ElevenLabs key.
- `AI_INTEGRATIONS_OPENAI_API_KEY` / `AI_INTEGRATIONS_OPENAI_BASE_URL` — legacy optional Replit-managed integration variables only; they are not required and are not used for ASH, OMEGA, or platform inference.

### Optional — Namecheap domain registration

- `NAMECHEAP_API_KEY`, `NAMECHEAP_API_USER`, `NAMECHEAP_CLIENT_IP` — enable live domain search/purchase via Namecheap. Without these, `/api/domains/*` routes degrade gracefully (HTTP 200 with `configured: false` / `success: false`) instead of failing — the Domains page (`/domains`) still renders and explains that registration isn't activated yet.
- `NAMECHEAP_SANDBOX` — set to `"true"` to hit Namecheap's sandbox API instead of live.
- `GET /api/domains/status` — health check endpoint reporting `{configured, mode, reachable, message}`.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5 (port 8080)
- DB: PostgreSQL + Drizzle ORM (18 tables)
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- Frontend: React 18 + Vite 7 + Tailwind CSS v3 + shadcn/ui
- AI: OpenRouter (gpt-4o-mini default, configurable per request)
- Auth: JWT (bcryptjs + jsonwebtoken), 7-day expiry

## Where things live

- `artifacts/api-server/src/routes/` — all 19 route groups (auth, blueprints, tools, system-instances, openrouter, etc.)
- `artifacts/api-server/src/lib/openrouter.ts` — OpenRouter completion helper + usage logging
- `artifacts/api-server/src/lib/serialize.ts` — DB→JSON date serializer
- `artifacts/web/src/lib/pocketbaseClient.js` — PocketBase-compatible shim routing to SBEP REST API
- `artifacts/web/src/contexts/AuthContext.jsx` — auth state, login/signup/logout
- `artifacts/web/src/hooks/useSystemGenerator.js` — AI-powered blueprint matching
- `lib/db/src/schema/` — all 18 Drizzle table schemas
- `lib/api-spec/` — OpenAPI spec (source of truth for codegen)

## Architecture decisions

- **PocketBase shim**: All Horizons JSX uses `pb.collection('x').getList()` etc. Rather than rewriting 300+ files, a drop-in shim (`pocketbaseClient.js`) translates PocketBase API calls to SBEP REST endpoints. Field mapping is snake_case→camelCase handled per collection.
- **Tailwind v3**: Catalog has v4 but frontend uses v3 (`tailwindcss@^3.4.17`) due to Horizons source compatibility. Do NOT upgrade to v4 without a full migration.
- **Zod date serialization**: Drizzle returns JS `Date` objects; the generated Zod schemas expect strings. The `serialize()` helper does `JSON.parse(JSON.stringify(data))` before every `.parse()` call to coerce dates.
- **JWT auth**: bcryptjs + jsonwebtoken, tokens stored in localStorage as `sbep_auth_token`. Session secret from `SESSION_SECRET` env var.

## Runtime maintenance & scaling (verified 2026-07-02)

ASH-managed systems keep running unattended via three always-on loops, all confirmed live during the Task #273 hardening pass:

- **Stuck job recovery**: `runtime/worker.ts` polls every 5s. On process startup, `resetOrphanedJobs()` requeues any job left `active` by a crash/restart. Failures retry with exponential backoff (`30s × 2^attempt`) up to `maxAttempts`, then are marked permanently failed and trigger a self-heal + push notification. Verified live: an out-of-credits job retried twice with correct backoff timing, then failed permanently as designed; `runtime_jobs` had zero stuck rows.
  - **Known gap** (tracked as a follow-up task): orphan recovery only runs at worker *startup*, not periodically — a job hung mid-run while the process stays alive has no watchdog to reclaim it.
- **Recurring scheduled tasks**: `runtime/scheduler.ts` polls every `POLL_INTERVAL_MS` and drives due-task execution, A/B test conclusion, weekly digest, email sequences, due social posts, and a 5-minute health-monitoring + self-healing pass (`self-healing.ts`) over every active system instance. Verified live in server logs during this session (weekly digest, health-monitor recompute, per-user AI-credit failures handled gracefully).
- **24h business improvement pass**: `processImprovementPasses()` in `runtime/scheduler.ts` enqueues a `business_improvement_pass` job for every active business once per day. Verified live: enqueued and executed successfully for active businesses in this session.
  - **Known gap** (tracked as a follow-up task): when this pass (or the weekly digest) fails due to the user being out of AI credits, it's logged server-side only — there's no user-facing notification that their automation paused.

## PWA & Desktop

- `artifacts/web` is installable as a PWA: `public/manifest.json`, `public/icons/` (192/512 + apple-touch-icon, generated from `artifacts/mobile/assets/images/icon.png`), theme-color/apple meta tags in `index.html`.
- Production-only service worker via `vite-plugin-pwa` (configured in `artifacts/web/vite.config.ts`), registered manually in `src/main.jsx` gated on `import.meta.env.PROD` — no effect in dev. Provides an offline fallback shell (`public/offline.html`) and precaches build assets.
- `artifacts/desktop` — a Tauri v2 desktop shell wrapping the web app (`@workspace/desktop`). The window loads a remote URL (`DESKTOP_APP_URL` env var, defaults to `http://localhost:22333` in dev / `https://starksglobalgroup.net` in prod) rather than bundling frontend assets. Not added to the root `tsconfig.json` references (no TypeScript). See `artifacts/desktop/README.md` for dev/build commands and requirements.

## Product

- **Blueprints**: Pre-built AI system architectures (8 live). Each has steps, difficulty, cost/time estimates.
- **Marketplace**: Curated tool directory (17 tools across 8 categories). Affiliate links.
- **System Builder**: AI agent (powered by OpenRouter) matches user goals to blueprints, creates system instances.
- **Dashboard**: Per-user command center showing active systems, credits, subscription tier.
- **Admin Dashboard**: Platform analytics, user management, AI/OpenRouter health monitoring.

## Seeded Data

- 1 SUPER_ADMIN: `admin@starksglobalgroup.net` (password is not stored in the repo; set or reset it through `POST /api/auth/admin-bootstrap` only during a controlled recovery window with `ADMIN_BOOTSTRAP_ENABLED=true` and a strong `ADMIN_BOOTSTRAP_TOKEN` stored in Replit Secrets)
- 8 blueprints across 6 categories
- 17 tools across 8 categories
- 6 blueprint categories, 8 tool categories

## User preferences

- Horizons design must be preserved exactly — dark cinematic theme, Space Mono + Outfit fonts, glassmorphism cards
- Backend: PostgreSQL only, PocketBase fully replaced
- AI: OpenRouter is the only AI provider

## Gotchas

- Never use `pnpm dev` at workspace root — use per-artifact workflows
- After DB schema changes: run `pnpm --filter @workspace/db run push` then restart API workflow
- After OpenAPI spec changes: run `pnpm --filter @workspace/api-spec run codegen` then restart API
- Tailwind v3 config uses `tailwind.config.js` (not `tailwind.config.ts`) — Horizons uses CJS
- The `serialize()` wrapper MUST be used before all `.parse(rows)` calls in route handlers

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
