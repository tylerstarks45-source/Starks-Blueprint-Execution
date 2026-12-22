# NEXUS Phases 12 and 14 — Advanced Business Capabilities and OMEGA Compute

Status: backend implementation and offline validation complete on this branch. Live provider provisioning, production deployment, real-world activation, customer charges, paid advertising, purchases, ownership transfers, external publishing and real-money movement remain blocked and were not performed.

## Scope

Phase 12 integrates ten advanced autonomous business capabilities with the existing ASH/APEX business-intelligence and operating systems. Phase 14 integrates task-based OMEGA engineering compute allocation without recreating OMEGA or creating a competing orchestration system.

The implementation intentionally composes existing systems rather than duplicating them:

- continuous research, knowledge memory and authorized provider-agnostic web research;
- business graph, business analysis, opportunity discovery and future simulation;
- the existing 23-stage unified business lifecycle;
- Builder, Software Factory, canonical assets and sandbox deployment artifacts;
- acquisition/media/creative/draft-publishing lifecycle;
- operations lifecycle and factory maintenance;
- SGG Exchange valuation/acquisition intelligence;
- documentation-grounded constrained adapter generation and approval;
- Empire OS/Venture Factory independent workspaces;
- OMEGA workforce catalog, task routing, durable runtime jobs and ASH↔OMEGA communication;
- NEXUS compute optimization decisions and workload requests.

## Durable backend additions

Migration `lib/db/drizzle/0054_unique_justice.sql` adds:

- `nexus_capability_workflows`: idempotent workflow records with tenant/business/workspace scope, objective, payload hash, evidence, external requirements, compute decision/workload references, status, error and completion time;
- `omega_compute_allocations`: idempotent task-based engineering allocations with exact integer micro-dollar maximum/estimated/actual amounts, funding source, owner-budget authorization state, compute decision/workload references and completion state;
- exact micro-dollar owner engineering budget columns on `omega_workforce_policies`: `compute_budget_micros`, `compute_reserved_micros`, `compute_spent_micros`;
- database checks requiring non-negative exact micro amounts, committed budget not exceeding authorization, positive allocation maximums, hash shape, fixed capability keys, and `customer_billable = false` / owner-engineering funding for OMEGA allocations.

The migration also repairs pre-existing future-simulation storage drift by adding the missing implemented aggregate columns and removing an incompatible legacy foreign key from `simulation_snapshots.report_id`. It preserves legacy rows and does not drop business data.

## Phase 12 capability workflows

The new composition module is `artifacts/api-server/src/lib/nexus/business-capabilities.ts`. ASH accesses it through the governed `nexus_business_capabilities` tool. Raw secrets and secret-bearing keys are rejected; `credentialKey` remains permitted only as a reference name, never as a credential value.

Representative workflows are offline-tested for all ten capabilities:

1. **Global Opportunity Hunter** — runs continuous research, business analysis and deterministic opportunity discovery; records evidence, operating constraints, risks and compute necessity. It does not fabricate market demand or guarantee outcomes.
2. **Autonomous Business Factory** — creates and runs the existing sandbox unified business lifecycle, requiring completion of research, planning, authorization, creation, build, connect, test, launch, market, operate, monitor, maintain, learn and optimize stages. The lifecycle remains authoritative; production launch remains disabled.
3. **Autonomous Marketing Agency** — creates an organic campaign, typed sandbox media job, creative and draft-only scheduled post. External publishing and paid advertising remain unauthorized; advertising spend requires a separate explicit budget.
4. **Digital Business Simulation Laboratory** — runs analysis, opportunity discovery and future simulation plus exact integer pricing, cost, contribution-margin, break-even and scenario calculations. Hypothetical outcomes are explicitly separated from verified performance.
5. **Autonomous Business Rescue** — runs business analysis, executes a governed operations task and, for the representative software asset, performs a loopback sandbox deployment restart/maintenance verification and cleanup. Production repair and external account mutation are not claimed.
6. **Digital Asset Manufacturing** — creates a Builder project and Software Factory build, executes generated sandbox tests and registers canonical asset evidence. Intellectual-property/commercial rights remain outside the automated approval boundary.
7. **Autonomous Business Acquisition** — prepares evidence-weighted valuation and acquisition intelligence through SGG Exchange. Purchase, legal review, ownership transfer and funds movement remain external authorization gates.
8. **Autonomous Capability Creation** — fetches official documentation, generates a constrained adapter through the existing documentation-grounded integration system, runs an isolated read-only sandbox test and only then permits owner approval. It does not broaden permissions or deploy unrestricted production modifications.
9. **Global Business Expansion** — runs continuous expansion research and produces deterministic regional currency/pricing/localization/compliance-identification plans. Legal/tax/regulated activity is identified for review, not executed or treated as legal advice.
10. **Autonomous Empire Replication** — requires explicit approved-template and individual-authorization flags, enforces the up-to-20-business architecture, creates an independent business/workspace/memory/ledger boundary, copies no credentials/verified financial history/operational history, and attributes compute planning to the replicated business.

Every workflow is idempotent by user-scoped key and payload hash. Reusing a key with different input fails closed. Compute cost values are forecasts only; no forecast is represented as an actual provider charge.

## Phase 14 OMEGA compute integration

The new module is `artifacts/api-server/src/lib/compute/omega.ts`. ASH accesses it through the governed `omega_compute` tool; coordinated delegation reuses the established `delegateAshTask` ASH↔OMEGA communication path.

Implemented controls:

- twelve approved engineering compute task classes: software engineering, automated testing, code review, bug reproduction, technical documentation, dependency management, authorized security testing, performance analysis, integration development, operational maintenance, infrastructure diagnostics and approved engineering improvements;
- only OMEGA departments whose catalog tool class is engineering may receive compute;
- compute allocation is task-based and concurrency-limited; OMEGA does not receive 150 permanent computers;
- engineering compute uses a separate owner-authorized exact micro-dollar budget;
- customer compute credits are never used and database constraints require `customer_billable = false`;
- reservation, settlement and release use exact integer arithmetic under row locks and per-user advisory serialization;
- business-scoped engineering compute requires explicit owner authorization for that customer-data scope;
- sensitive work uses task-isolated sensitive compute planning and is not batch-shared;
- unsupported resource requirements and estimates above the owner maximum fail closed;
- non-zero actual spend cannot currently be recorded because provider-actual owner-budget metering does not exist;
- live provider provisioning still does not occur and protected merges, production deployment, secret access and unrestricted control remain prohibited.

## Truthful external blockers

The implementation does not claim the following:

- live E2B or other provider-hosted computer execution;
- provider-actual usage metering or progressive in-flight metering;
- real Stripe charges, customer debit or commercial credit purchase activation;
- production deployment, public launch, DNS/domain migration or Replit migration;
- external advertising spend, publishing, purchase, legal transfer or regulated operation;
- guaranteed profitability, income, valuation, growth, acquisition or expansion success;
- unrestricted owner or ASH access to private screens, files or credentials.

## Validation evidence

Focused acceptance coverage is in `artifacts/api-server/src/__tests__/nexus-business-capabilities-omega-compute.test.ts` and covers all ten capability workflows, documentation-grounded adapter approval, sandbox rescue restart verification, idempotency, cross-tenant rejection, secret rejection, budget exhaustion, concurrency limits, engineering-department restrictions, customer-data authorization, sensitive isolation, settlement invariants and coordinated ASH↔OMEGA delegation.

Final measured counts are recorded in `docs/engineering/nexus/phase12-14-validation.json` after the full regression run.
