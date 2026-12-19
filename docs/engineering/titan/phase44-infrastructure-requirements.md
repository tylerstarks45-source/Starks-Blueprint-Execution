# Phase 44 Infrastructure Requirements

This document records measured isolated-backend behavior and the infrastructure required to operate it honestly. It is not a production capacity guarantee and does not authorize production deployment, real-money activation or public launch.

## Measured isolated evidence

The final artifact-refreshing Phase 44 controlled-harness measurement ran against isolated PostgreSQL on a Windows validation host with Node v24.22.2, 8 logical cores, zero live provider calls and zero provider spend. Exact raw evidence is in `phase44-performance-scalability.json` (generated 2026-12-19T01:31:24.676Z).

| Area | Controlled measurement | Interpretation |
|---|---:|---|
| Health API | 20 operations, concurrency 4, p50 7.132 ms, p95 20.403 ms, 0 failures | Measures in-process isolated API behavior only |
| Authenticated business list | 20 operations, concurrency 4, p50 10.086 ms, p95 52.346 ms, 0 failures | Includes bearer authentication and owner-scoped list query |
| Twenty-business reads | 20 concurrent reads, duration 88.490 ms, 0 failures; foreign business read denied | Exercises the target 20-business owner account shape under controlled concurrency |
| Indexed user lookup | p50 0.561 ms, p95 1.110 ms | Single indexed PostgreSQL lookup |
| Owner business lookup | p50 1.253 ms, p95 2.233 ms | Owner-filtered query returning 20 rows |
| Runtime queue count read | p50 0.630 ms, p95 2.835 ms | Queue-depth style aggregate read |
| Concurrent missions | 6 created concurrently in 27.357 ms, 0 failures | Control-plane mission creation, not full mission completion |
| Concurrent ASH context assembly | 6 concurrent prompts in 20.284 ms, 0 failures | No provider inference or provider cost |
| Runtime workers | 12 jobs across 4 workers, queue depth 12→0 in 45.328 ms, measured 264.737 jobs/s in harness | In-memory controlled completion workload; not a production throughput promise |
| Expired lease recovery | 13.824 ms controlled reclaim/reclaim-complete path | One measured recovery operation, not a recovery-time objective |
| Concurrent factory builds | 3 concurrent passing builds, execution 314.929 ms | Sandbox source-test execution |
| OMEGA workforce | 15 departments/150 agents initialized in 175.630 ms; 4 deterministic concurrent tasks in 95.478 ms | Exercises the full catalog size and policy concurrency without model inference |
| Marketplace consistency | 8 concurrent identical idempotent listing creations; exactly 1 persisted row | Exactly-once idempotency behavior under controlled concurrency |
| Device control sessions | 4 concurrent active control-plane sessions in 28.884 ms | Session creation only, not physical device command execution |
| Browser workflows | 2 concurrent ephemeral workflows in 741.075 ms, 0 failures | Controlled fixture navigation; no persistent cookie/localStorage/sessionStorage reuse |
| OpenRouter queue | 6 synthetic reservations, max active/user 3, max queued 3, drained to 0 | Internal queue behavior only; zero live provider calls |
| Memory | peak RSS 472,686,592 bytes in the test harness process | Includes test/framework overhead; not a production memory limit |
| CPU | measured process utilization fraction 0.069604 across 8 logical cores during harness | Controlled harness only |
| Storage | validation filesystem reported 22,004,562 available 4096-byte blocks at measurement time | Host-specific point-in-time evidence |

## Required production-shaped components

1. **API service:** Node.js 24 runtime, production build output, HTTPS termination, environment-managed secrets, structured logs and health/readiness endpoints.
2. **Runtime worker service:** at least one persistent `start:worker` process. In multi-replica operation, request-serving API replicas should use `RUNTIME_EMBEDDED_WORKERS=false`; workers use database leases, heartbeats, retry backoff and dead-letter evidence.
3. **PostgreSQL:** PostgreSQL 16-compatible database with backup privileges, migration access, connection limits sized to API plus worker replicas, encrypted transport in production and point-in-time recovery where available.
4. **Object/artifact storage or durable database storage:** artifacts, audit evidence, reports, backups and engineering outputs must be durable outside ephemeral process memory.
5. **Browser execution environment:** browser workflows require the approved browser runtime and controlled network egress. Persistent browser cookies/localStorage/sessionStorage are not part of the backend workflow design.
6. **Device control plane:** device agents are separate user-approved components. The backend control plane must not be treated as proof that commands executed on a physical device.
7. **OpenRouter secret path:** inference must use the configured server-side OpenRouter secret. No additional inference provider is authorized by this document.
8. **Operational observability:** runtime worker heartbeats, queue depth, dead letters, integration health, OpenRouter usage/cost uncertainty, device sessions, audit events, database latency, memory, CPU and storage must be visible before public launch.

## Scaling rules and known limits

- Do not quote the harness rates as production capacity. Use them as regression evidence and compare future measurements against them.
- In-process rate limiting is per instance. Multi-instance production deployment requires centralized/external rate limiting or an explicitly documented per-instance limit calculation.
- OpenRouter inference is intentionally bounded by `OPENROUTER_MAX_CONCURRENCY` (default 8), `OPENROUTER_MAX_USER_CONCURRENCY` (default 3), `OPENROUTER_MAX_QUEUED_REQUESTS` (default 256) and `OPENROUTER_MAX_USER_QUEUED_REQUESTS` (default 16). These are backpressure controls, not capacity entitlements.
- OMEGA policy default is 4 concurrent tasks per workforce and 1 per agent in the measured configuration. Increasing it requires measured evidence and owner-controlled budget review.
- Browser execution is comparatively expensive; scale it separately from simple API traffic and enforce maximum duration/step limits.
- Database-backed leases allow worker recovery, but workers must remain idempotent and reconcile ambiguous external side effects before retry.
- PostgreSQL connection count must exceed the combined API, worker, migration and administrative demand with headroom; exact sizing requires production-shaped load measurement.

## Backup, restore and rollback requirements

- Use `scripts/db/backup.sh` before risky migration, restore or recovery work.
- Validate restoration with `scripts/db/drill.sh` in a scratch database; compare every public/drizzle table row count and preserve output evidence.
- Production restoration is destructive and requires explicit owner authorization.
- Deployment rollback must identify the exact application commit and database migration boundary. Additive migrations may make a code-only rollback safe, but destructive or backfilled migrations require a separate data recovery decision.
- Keep rollback, backup and incident evidence outside a single ephemeral host.

## Required launch-time additions not claimed here

- External centralized rate limiting for multi-instance deployment.
- Production firewall/egress policy enforcement.
- Managed SIEM/on-call alerting or an explicitly documented owner-operated equivalent.
- Production-shaped load testing with real infrastructure limits and honest capacity planning.
- Signed release/provenance attestations if required by the launch security posture.
