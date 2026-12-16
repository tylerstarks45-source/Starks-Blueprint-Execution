# Project TITAN — Phase 23 Professional Enterprise Architecture

Baseline: Phase 22 merged at `231607c4fb8306d57badec601ee611df5a2db935`<br>
Machine domain map: `docs/engineering/titan/phase23-domain-map.json`<br>
Verifier: `scripts/audit/verify_phase23_architecture.py`

## Purpose and constraint

Phase 23 establishes professional architecture boundaries without a destructive rewrite. It documents the system as it exists, defines the target ownership model, extracts one small cross-layer scheduling dependency, and adds enforceable static dependency guards where those guards already reflect correct architecture.

This phase does not claim that the legacy backend has been fully decomposed. Large route handlers and lifecycle engines remain in place intentionally so behavior, evidence, migrations and user-facing compatibility are preserved.

## Layering contract

1. **HTTP transport:** `artifacts/api-server/src/routes/*.ts` owns request parsing, response serialization, status codes, route-local validation and entry authentication/authorization checks.
2. **Domain logic:** `artifacts/api-server/src/lib/<domain>` owns reusable business rules and orchestration. Domain logic must be callable from routes, workers and governed tools without constructing Express request/response objects.
3. **Persistence:** `lib/db` and `@workspace/db` own schema, migrations and database primitives. Domain code remains responsible for tenant, user and business predicates.
4. **External adapters:** connector/provider modules own third-party protocol details. Domain services consume those adapters through explicit contracts.
5. **Clients:** web, mobile and desktop consume public API/control contracts only. They must not import server internals or persistence packages.

The first concrete extraction for this boundary is `artifacts/api-server/src/lib/runtime/schedule-time.ts`. `computeNextRunAt` previously lived in the HTTP route `routes/scheduled-tasks.ts` and was imported upward by the runtime scheduler and orchestrator. It now lives in shared runtime infrastructure; the route and orchestrator consume it from there.

## Domain ownership model

The canonical machine-readable model is `phase23-domain-map.json`. It covers all twenty required Project TITAN domains:

| Domain | Architectural responsibility |
|---|---|
| Identity and access | authentication, active-account state, roles, tenant/business ownership, credential protection |
| ASH intelligence | conversation, tools, missions, planning, Executive Brain, capability reasoning and governance |
| OpenRouter | model gateway, model routing, streaming, media-model access, usage/credit accounting |
| Research | external research, search providers, opportunity discovery and evidence collection |
| Memory and knowledge | scoped memory, knowledge graph, recall/forget/retention semantics |
| Learning | measured outcomes, lessons, recommendation feedback and validated improvement |
| Empire OS | portfolio, business context, workspaces, assets, teams and business isolation |
| Software engineering | Software Factory, builds, artifacts, publishing and engineering evidence |
| Builder | visual builder, canvas, themes, pages and component composition |
| Universal integrations | connector registry, custom integrations, provider contracts and external adapters |
| Browser execution | scoped browser automation and evidence |
| Computer execution | scoped desktop-control jobs and action validation |
| Commerce | products, inventory, checkout/access/delivery records and commerce lifecycle |
| Acquisition | leads, campaigns, customer intelligence and marketing lifecycle |
| Operations | operational planning, workflows, launch readiness, orchestration and simulation |
| Finance | revenue, expenses, budgets, income missions, payouts and truthful financial evidence |
| Devices | enrollment, scopes, lifecycle, assignment and device notification registration |
| Marketplace | blueprints, listings, reviews, purchases, referrals, affiliates and white-label distribution |
| Workforce communication | notifications, contact flows and human/agent workforce communication surfaces |
| Shared runtime infrastructure | jobs, scheduler, database primitives, logging, rate limits, rollout, approvals and health |

Marketplace and workforce communication are documented as emerging/route-centric boundaries. Phase 23 does not pretend they already have cohesive service-layer owners.

## Enforceable rules

The verifier currently enforces these non-cosmetic rules:

- web cannot import server internals, Drizzle, `@workspace/db` or `pg`;
- mobile cannot import server internals, Drizzle, `@workspace/db` or `pg`;
- desktop cannot import server internals, Drizzle, `@workspace/db` or `pg`;
- `lib/db` cannot depend on the API application or Express transport;
- shared runtime cannot import Express route modules;
- OpenRouter gateway modules cannot import Express route modules.

These are incremental guards, not a claim of complete Clean Architecture. Broader route-to-service extraction must happen only when behavior remains regression-covered.

## Oversized implementation review

Verified hotspots at this baseline include:

- `routes/ai-orchestrator.ts` — 2,619 lines;
- `routes/admin.ts` — 1,984 lines;
- `routes/executive-brain.ts` — 1,337 lines;
- `lib/commerce-lifecycle/index.ts` — 1,891 lines;
- `lib/executive-brain/index.ts` — 1,574 lines;
- `lib/operations-lifecycle/index.ts` — 1,544 lines;
- `lib/runtime/scheduler.ts` — about 1,300 lines.

Phase 23 does not move these files merely to appear organized. Extraction candidates should be selected by cohesion and regression safety in the owning later phase: ASH/Executive Brain in Phase 28 and OpenRouter-adjacent behavior in Phase 26, lifecycle boundaries in their respective domain phases, runtime decomposition in Phase 25.

## Compatibility preservation

No route path, schema table, public API contract, ASH tool, frontend page, migration, integration or runtime job is removed in Phase 23. The only runtime code movement is the scheduling-time helper extraction, which preserves the same calculation and call signatures. The route still re-exports `_computeNextRunAt` for compatibility with any existing internal callers.

## Open architecture gaps

1. Many route handlers still combine validation, persistence and orchestration.
2. Marketplace and workforce communication lack cohesive domain-service modules.
3. Runtime scheduling distributed-safety gaps were owned by Phase 25; the implemented worker leadership, lease and recovery model is documented in `phase25-durable-execution.md`.
4. OpenRouter usage is inventoried but not yet proven through complete import-graph/runtime attribution; Phase 26 owns that proof.
5. Database production discrepancies and tenant-defense-in-depth belong to Phase 24.
6. Mounted-route/OpenAPI parity belongs to Phase 43.

## Acceptance boundary

Phase 23 acceptance means documented boundaries, preserved compatibility, enforceable dependency guards and passing regression evidence. It does not mean the backend is fully rewritten, production-ready, provider-verified or launch-authorized.
