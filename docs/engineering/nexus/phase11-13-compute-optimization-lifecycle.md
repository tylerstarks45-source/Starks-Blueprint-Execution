# Project NEXUS Phases 11 and 13: compute optimization and unified lifecycle integration

Status: implemented for offline/backend validation. This document does **not** claim live E2B provisioning, commercial provider activation, production deployment, real-money activation, or public launch readiness.

## Implemented boundary

The implementation inserts compute planning into the existing platform instead of creating a competing lifecycle, queue, ledger, or intelligence system.

Primary components:

- `artifacts/api-server/src/lib/compute/optimization.ts` — necessity decisions, right-sizing, reuse, batching, cache scoping, performance metric records, idle lifecycle optimization, exact forecast accounting, and efficiency analytics.
- `artifacts/api-server/src/lib/ash-agent/tools.ts` — the existing governed `compute` ASH tool now exposes `optimize`, `schedule_batch`, `analytics`, and scoped dependency-cache registration.
- `artifacts/api-server/src/lib/runtime/scheduler.ts` — the existing periodic compute-protection sweep now also runs idle suspension/termination lifecycle optimization through the provider boundary.
- `artifacts/api-server/src/lib/business-lifecycle/index.ts` — the existing 23-stage lifecycle records compute decisions in `test`, `operate`, and `optimize` without replacing the lifecycle.
- `lib/db/src/schema/compute.ts` and migration `0053_nosy_scarlet_witch.sql` — durable workload requests, decisions, batches, performance metrics, and dependency-cache entries.

## Phase 11 requirement mapping

### Necessity before provisioning

`queueComputeWorkload` requires a bounded objective and evaluates whether the workload has a browser, filesystem, terminal, or desktop execution surface. If none is required, the decision is `no_compute_required`; no session intent is created and no forecast cost is assigned.

### Cost-aware scheduling and forecasting

Verified provider rate-card rows are versioned and effective-dated. Forecast cost uses exact integer micro-dollar arithmetic:

```text
ceil(micros_per_hour * runtime_seconds / 3600)
+
ceil(micros_per_hour * shutdown_grace_seconds / 3600)
```

No floating-point value is authoritative. These values are forecasts only. Reconciled charges still require provider-actual usage and the compute-credit usage ledger.

If no verified effective rate card exists, planning can be recorded as `planned_estimate_unverified`, but batch scheduling for paid provisioning refuses to proceed with `cost_estimate_unverified`.

### Right-sizing

Approved inactive profile templates determine the minimum capable resource floor. The planner then compares exact forecast cost across every capable verified-rate profile and chooses the least expensive capable configuration, even when provider pricing is non-monotonic. Profiles without verified effective rates cannot prove cost efficiency and make the comparison incomplete.

A higher requested profile is rejected unless `measuredPerformanceNeed` is explicitly supplied. Unsupported requirements produce `unsupported_requirements`/`blocked`; the planner does not fabricate support or silently oversize.

### Approved templates

The implementation reuses the existing inactive compute-profile templates rather than duplicating them. Provider support remains unverified until commercial/provider activation evidence exists.

### Session reuse

Reuse occurs only when all of the following are true:

- reuse is explicitly authorized for the workload;
- the candidate belongs to the same user;
- the candidate is active (`ready` or `idle`);
- profile, business, and workspace bindings match;
- task-isolated or non-standard sensitivity workloads keep the required task binding.

Suspended sessions are not treated as already-active reusable capacity because resumption cost/state is provider-dependent and not yet reconciled.

### Batching and parallel execution

Only standard-sensitivity workloads may batch. Sensitive, credentialled, or regulated workloads remain dedicated. Batch affinity includes business/workspace scope, workload type, isolation class, and a hash of required resources.

A batch schedules one governed compute-session intent, not a live computer. Provisioning still requires compute-credit authorization. Scheduling uses the profile maximum runtime plus shutdown allowance as the exact conservative authorization bound. Parallel execution is bounded by a per-user parallel limit; excess batches are deferred rather than oversubscribed.

### Dependency caching

Dependency-cache entries are durable references to artifacts preserved outside the compute environment. Cache scope includes business, workspace, isolation class, and task binding for task-isolated workloads. Cache registration validates business/workspace ownership. Entries can expire and are scoped by profile.

This is metadata/artifact coordination only; it does not weaken isolation or copy secrets into compute environments.

### Performance monitoring

`compute_performance_metrics` records CPU, memory, active seconds, idle seconds, source, timestamps, and evidence. Measurement sources distinguish `provider_actual`, `system_observed`, `workload_reported`, and `estimated`. Utilization metrics are not billing evidence.

### Idle detection, suspension and termination

The scheduler scans active `ready`/`idle` sessions. Idle time is based on session timestamps, control actions, and measured performance activity. Beyond configured thresholds it attempts:

1. provider-backed suspension; or
2. provider-backed termination for longer idle sessions.

If provider evidence is unavailable, only an auditable recommendation event is recorded. The system does not claim suspension or termination occurred without provider confirmation. Termination still participates in the existing credit reconciliation boundary.

### Efficiency analytics

`computeOptimizationAnalytics` aggregates exact integer forecast, baseline, savings, actual-cost, no-compute, reuse, and batching counts. Forecast savings are explicitly marked as estimates, not reconciled financial outcomes. Only usage rows in `reconciled` or `final` status with `usageSource=provider_actual` evidence contribute to `actualReconciledCostMicros`; estimated or unverified usage is counted separately as excluded evidence.

## Phase 13 lifecycle integration

The existing TITAN Phase 36 lifecycle remains the only business lifecycle. No replacement lifecycle was created.

The exact 23-stage sequence remains:

```text
Understand → Research → Discover → Evaluate → Plan → Authorize → Create → Build → Connect → Test → Launch → Market → Generate Revenue → Operate → Monitor → Maintain → Repair → Learn → Optimize → Scale → Expand → Reinvest → Repeat
```

Compute integration is inserted at existing stages:

- `test`: software validation records a compute necessity/right-sizing/batching decision linked to the lifecycle run and cycle.
- `operate`: ordinary operations record whether a virtual computer is actually necessary; ordinary operations can avoid compute entirely.
- `optimize`: lifecycle evidence includes compute efficiency analytics, including forecast savings and avoided/reused/batched counts.

The lifecycle continues to preserve business workspace, permissions, memory, accounting, artifacts, evidence, audit events, sandbox boundaries, and owner control. Compute integration does not bypass compute credits or provider activation gates.

## Security and correctness controls

- Business and workspace IDs are validated against the authenticated owner before planning.
- Cross-user businesses are rejected with `business_not_found`.
- Workspace/business mismatches are rejected.
- Exact idempotency retries deduplicate; conflicting reuse of the same key fails closed.
- Batch sharing is disabled for non-standard sensitivity classes.
- Optimization rows are tenant-scoped by user and linked to existing business/workspace/lifecycle identifiers.
- Forecasts are never labeled actual charges.
- No provisioning path skips the compute-credit financial authorizer.

## Validation scope

Focused tests cover:

- exact right-sizing and forecast savings, including non-monotonic verified pricing;
- no-compute avoidance;
- batch formation, scheduling authorization bounds, and parallel-limit deferral;
- governed ASH tool integration;
- active-session reuse;
- sensitive-workload isolation;
- dependency-cache scoping, digest validation, and ownership boundaries;
- performance metric validation;
- provider-backed idle suspension/termination;
- unsupported-resource fail-closed behavior and cross-tenant rejection;
- idempotency deduplication/conflict handling.

The existing Phase 36 lifecycle acceptance verifies that the 23-stage lifecycle still completes and now carries compute decision/analytics evidence.

## External non-claims

Still not operational or not verified:

- live E2B computer creation, suspension, termination, streaming, or billing;
- commercial provider rates or provider-actual reconciliation;
- progressive in-flight provider metering;
- production deployment or public launch;
- real Stripe charges or compute-credit purchase activation;
- desktop/mobile control or any public/frontend redesign.

Those remain owner/commercial/provider activation dependencies, not hidden implementation gaps.
