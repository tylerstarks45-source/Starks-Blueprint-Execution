# Project TITAN Repository Guide

This guide defines where new backend work belongs under the Phase 23 architecture.

## Repository layout

- `artifacts/api-server/src/routes/` — HTTP transport only. Parse/validate input, invoke domain services, serialize output, set status codes.
- `artifacts/api-server/src/lib/` — backend domain services and adapters. Choose the owning domain from `phase23-domain-map.json` before adding a module.
- `lib/db/` — Drizzle schema, migrations and database package. No Express, ASH reasoning, provider orchestration or frontend concerns.
- `lib/api-spec/` — OpenAPI contract source. Contract changes must be deliberate and compared with mounted routes in the contract phase.
- `lib/api-zod/` and `lib/api-client-react/` — generated validation/client artifacts; do not hand-edit unless the existing generation limitation is documented.
- `artifacts/web/` — browser client. It consumes public API contracts only.
- `artifacts/mobile/` — mobile client, intentionally outside the pnpm workspace glob. Validate independently.
- `artifacts/desktop/` — desktop shell/control-agent contracts. It is not a general unrestricted local executor.
- `scripts/audit/` — reproducible evidence and architecture verification tools.
- `docs/engineering/titan/` — Project TITAN machine evidence, architecture decisions and operational standards.

## Where new code goes

1. Determine the owning domain before writing code.
2. Put reusable business rules in the domain service, not in the route.
3. Keep provider protocol details in the integration/provider adapter layer.
4. Keep persistence schema changes in `lib/db` with migration evidence.
5. Use shared runtime primitives for queueing, scheduling, logging and approvals instead of creating parallel systems.
6. Do not create a competing ASH brain, memory store, ledger, credential vault, task queue or approval service.

## Naming conventions

- Domains use lower-kebab directory names matching the domain map.
- Native ASH tools use lower snake_case.
- Database tables use lower snake_case.
- HTTP route files use lower-kebab `.ts` names.
- Evidence files use `phaseNN-purpose.json` or `phaseNN-purpose.md`.

## Documentation expectations

A change that alters architecture, security posture, deployment, recovery or provider authority must update the relevant standard or ADR in the same PR. Machine evidence must be JSON when another tool or future verifier consumes it.
