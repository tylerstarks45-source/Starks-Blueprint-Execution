# NEXUS Phases 15-17 — Security, Recovery, Owner Command Center and Frontend Integration Preparation

## Scope

This phase adds backend-only enterprise controls and integration contracts for NEXUS compute. It does not redesign frontend pages, deploy production, activate a provider, charge customers, create unrestricted owner access, or claim live desktop streaming exists.

Post-phase launch-readiness update (2026-12-21): later work implemented the `/compute` and `/owner/compute` surfaces plus the server-controlled authenticated RFB/noVNC viewport proxy and offline integration tests. Statements below about absent streaming/frontend modification describe the original Phase 15-17 scope only; current live-provider end-to-end activation remains externally pending.

## Implemented security controls

### Tenant, business and permission boundaries

- Compute sessions remain scoped by authenticated `userId`; business and workspace references are validated through canonical business-context ownership before use.
- Cross-customer computer access is not permitted.
- Business-scoped compute retains business/workspace ownership and sensitive workload isolation already implemented in Phases 4-6 and 11/13.
- Viewport access remains grant-based, short-lived, read-only/interactive permissioned, revocable and sensitive-auth protected.
- Raw credentials are rejected from compute session objectives/task keys, compute workload objectives/payloads/metadata and dependency-cache references; connector credential references are not credential values. Security/owner audit changes and metadata are recursively redacted before persistence.
- Owner monitoring exposes aggregate/session operational metadata only. Owner computer and audit outputs recursively redact credential-shaped fields/secrets. It does not expose private customer screens, workspace file contents or external account credentials.

### Configurable retention and artifact preservation

Migration `0055_sweet_argent.sql` adds `nexus_compute_security_policies` and `nexus_compute_account_restrictions`. Migration `0056_bent_captain_cross.sql` adds a compute-session idempotency payload fingerprint so a reused key with different execution parameters/objective fails closed with `idempotency_conflict` instead of silently replaying the wrong session.

Retention policy controls are bounded to 1-3650 days for sessions, artifacts, viewport recordings and events. Essential approved-artifact preservation cannot be disabled. Policy changes and retention sweeps are written to the existing audit trail. The sweep deletes expired transient operational events/viewport records, explicitly transient unpreserved artifact metadata, and expired never-provisioned terminal compute sessions and terminal compute runtime jobs only when there is no financial linkage, no recovery/preserved artifacts and no non-terminal runtime job dependency. It never deletes financial records, audit rows, recovery checkpoints or preserved/approved artifacts.

Recovery checkpoints are stored as existing `compute_session_artifacts` rows with:

- `artifactType = recovery_checkpoint`
- `preservedOutsideCompute = true`
- sha256 integrity digest
- byte size
- user/business/workspace ownership metadata

This composes the existing artifact substrate rather than creating a competing checkpoint store.

### Network, exfiltration and external-content defenses

The shared network target validator permits only public HTTPS URLs and rejects plaintext HTTP, embedded credentials, localhost/private/reserved/internal infrastructure targets. DNS/public-address enforcement continues to use the existing connector SSRF implementation for actual outbound connector traffic.

External websites, documents, terminal output and connected-application output are classified as untrusted data. They cannot override system permissions, financial controls or customer authorization. OpenRouter decisions remain bounded and schema-validated; no external content can expand tool permissions or bypass financial authorization.

### Account restrictions and abuse prevention

Owner-configured restrictions can suspend compute use, block spend, or impose a 0-100 concurrent-computer limit per customer account. Enforcement happens before compute intent creation and before provisioning. Restriction changes are audited.

Existing controls continue to provide customer/global emergency compute spend blocks, bounded payload sizes, bounded execution steps, exact prepaid reservations, immutable financial ledger entries, runtime leases, dead letters and cancellation controls.

### Provider maintenance mode

Owner-controlled provider maintenance state is stored in platform settings and blocks additional provisioning for the global provider scope or a selected provider. The block occurs before provider creation, so a maintenance-mode rejection does not create a computer or mutate the compute session into provisioning.

## Implemented recovery composition

Recovery uses existing durable state rather than a parallel recovery platform:

- `compute_sessions` and immutable-ish operational session events for lifecycle state;
- `runtime_jobs` for leases, heartbeats, checkpoints, retries, cancellation, pause/resume and dead letters;
- `compute_session_artifacts` for preserved checkpoints/artifact manifests;
- compute-credit reservations, usage records and immutable ledger entries for financial recovery evidence;
- provider reconcile/recover boundaries for provider outages and unexpected termination.

Checkpoint restore first verifies sha256 integrity and refuses tampered artifacts. It then evaluates bounded recovery actions:

1. optional provider/session recovery through the existing lifecycle orchestrator;
2. expired runtime worker lease reclaim through the existing runtime recovery function;
3. explicit owner-approved one-time requeue of a failed compute job, bounded by the existing self-healing retry counter;
4. exhausted-credit blocking without automatic purchase;
5. expired-authorization detection requiring new time-limited authorization.

Sensitive keys in runtime checkpoints are redacted before preservation. Live provider recovery remains externally unverified and is reported as such rather than simulated.

## Implemented owner command-center backend

Admin-only endpoints provide aggregate operational truth:

- active computers by state;
- active computing customers and workspaces;
- compute credits available/reserved/consumed/purchased;
- purchase/payment discrepancy and unreconciled-reservation exposure;
- usage by estimated/metered/reconciled/final status, with a clear boundary that only provider-actual reconciled/final usage is financial truth;
- OMEGA compute allocation totals, always separately owner-funded and non-customer-billable;
- runtime job failures and expired active leases;
- idle environments, capacity metrics and efficiency estimates;
- provider maintenance, rate-card status and global spending limits;
- restriction counts and abnormalities.

Implemented owner controls are audited and include global spending limits, provider maintenance, customer account restrictions, computer suspension/emergency shutdown, structured provider rate-card configuration, bounded inactive compute-profile configuration/catalog review and audit review. Owner-supplied rate evidence must include an approved evidence type, external reference, capture timestamp, sha256 evidence digest and matching owner reviewer identity before a rate is marked verified; malformed or absent evidence remains unverified. Profile activation intentionally fails closed because provider capability, exact effective rates, commercial authorization and owner activation approval remain externally unverified.

## Backend API additions

Customer/session APIs:

- `POST /api/compute/sessions`
- `POST /api/compute/sessions/:sessionId/lifecycle`
- `GET /api/compute/nexus/security/posture`
- `PUT /api/compute/nexus/security/retention-policy`
- `POST /api/compute/nexus/security/network-target-check`
- `POST /api/compute/nexus/security/retention-sweep`
- `POST /api/compute/nexus/optimization/workloads`
- `POST /api/compute/nexus/optimization/batches/:batchId/schedule`
- `GET /api/compute/nexus/optimization/analytics`
- `POST /api/compute/nexus/optimization/cache`
- `POST /api/compute/nexus/recovery/checkpoints`
- `GET /api/compute/nexus/recovery/metadata`
- `GET /api/compute/nexus/recovery/sessions/:sessionId/checkpoints`
- `GET /api/compute/nexus/recovery/checkpoints/:artifactId/verify`
- `POST /api/compute/nexus/recovery/checkpoints/:artifactId/restore`
- `GET /api/compute/nexus/frontend-integration`
- `GET /api/compute/nexus/frontend-integration/pages/:pageKey`

Admin/owner APIs:

- `GET /api/compute/nexus/owner/overview`
- `GET /api/compute/nexus/owner/computers`
- `POST /api/compute/nexus/owner/computers/:sessionId/suspend`
- `POST /api/compute/nexus/owner/computers/:sessionId/emergency-shutdown`
- `PUT /api/compute/nexus/owner/global-spending-limit`
- `PUT /api/compute/nexus/owner/provider-maintenance`
- `PUT /api/compute/nexus/owner/account-restriction`
- `POST /api/compute/nexus/owner/provider-rate-cards`
- `GET /api/compute/nexus/owner/profile-catalog`
- `PUT /api/compute/nexus/owner/profile-config`
- `POST /api/compute/nexus/owner/profile-activation`
- `GET /api/compute/nexus/owner/audit-review`

## Frontend integration preparation

`nexusFrontendIntegrationSpec()` supplies the machine-readable page-by-page backend contract for:

- ASH Computer Center
- Next-Generation Builder
- Business Workspaces
- Credits and Billing Center
- Connection Hub
- Permissions Center
- Owner Command Center
- Unreal/ASH visualization

Each page includes required endpoints, permission boundaries, response-schema notes and operational behavior. The exported machine-readable specification currently references 58 concrete endpoints, and all 58 resolve in the regenerated 152-capability, 1,611-operation Phase 43 capability inventory. The spec references the existing Phase 43 complete backend capability inventory and OpenAPI/generated clients rather than duplicating that inventory into a second competing map.

Visualization states covered are listening, thinking, researching, planning, building, operating a computer, testing software, resolving an error, waiting for authorization, waiting for credits, completing work and monitoring businesses. These must be derived from genuine ASH Live/compute/runtime state. If visualization is unavailable, the underlying ASH/SGG functionality remains available through normal backend APIs.

No frontend page was redesigned or modified.

## Truthful limitations and external blockers

- Live E2B/provider activation, provider account limits, commercial embedded-use authorization and provider-actual billing remain externally blocked.
- Server-controlled noVNC/WebSocket viewport streaming is still absent; event contracts are therefore authenticated polling/backend contracts, not operational push streams.
- Real Stripe charges and commercial compute-credit sales remain inactive unless separately authorized and configured.
- Progressive in-flight provider metering/checkpoint-before-suspension remains unverified where provider live usage/state APIs are unavailable.
- Privacy retention/anonymization design for immutable financial ledger rows remains a future legal/data-retention review item.
- Automatic production deployment/rollback is not implemented or authorized; interrupted deployment recovery is limited to durable evidence, job state and artifact preservation.
- Physical database interruption/failover was not injected in this backend phase; database recovery relies on existing transactional durability, runtime-job leases/checkpoints and the separately verified backup/restore procedures rather than a fabricated live failover claim.
- Owner emergency shutdown outcome is truthful: provider termination failure leaves the lifecycle in recovery/unverified state instead of pretending termination succeeded.

## Validation coverage

The focused test `artifacts/api-server/src/__tests__/nexus-security-recovery-owner-frontend.test.ts` covers:

- customer compute-session tenant isolation, objective/task-key raw-secret rejection, execution-parameter/objective idempotency conflict enforcement, retention policy persistence, dry-run/executed retention sweeps and immutable approved-artifact preservation;
- network target blocking/allowance;
- owner account restriction enforcement;
- provider maintenance fail-closed behavior;
- recovery checkpoint idempotency, integrity verification and tamper refusal;
- sensitive checkpoint redaction;
- approved bounded failed-job recovery and repeat-loop prevention;
- aggregate owner monitoring privacy boundaries and owner computer/audit secret redaction;
- compute workload optimization endpoint idempotency, analytics, dependency-cache registration and objective/payload raw-secret rejection;
- emergency shutdown, spending limits, rate-card configuration, bounded inactive compute-profile configuration, profile activation blocking and audit review;
- all eight frontend page contracts, twelve visualization states and truthful absence of live streaming.

## Final validation evidence

- Focused NEXUS security/recovery/owner/frontend regression: 9/9 passed.
- Full backend regression: 793 passed, 6 intentionally externally gated skips, 0 failed across 123 passed and 2 skipped test files.
- Validation database migration upgrade/check: 57/57 migration records verified.
- Fresh database migration validation: 57/57 migration records verified.
- `drizzle-kit generate`: no schema drift.
- Root typecheck: passed.
- API production build: passed.
- Phase 23 architecture verifier: passed.
- Phase 43 contract regeneration/verification: passed with 152 capabilities, 1,611 operations and 1,447 OpenAPI path entries.
- Frontend integration export validation: 58 concrete endpoints referenced, 58/58 resolved in the capability inventory, 0 missing.


## Phase 18 security remediation addendum

- Granular compute permissions are now explicit customer/business/workspace-scoped policy data. User policy is the fallback, business policy overrides it, and workspace policy overrides both. Permission checks are enforced before session creation, workload admission, terminal/file/input control, viewport visibility/control, recording and manual lifecycle operations.
- `compute.credentials.use` defaults to false. Emergency stop and provider-cost safety termination remain non-revocable protective controls; they do not expose private screens, files or credentials and do not bypass financial authorization.
- Commands and file operations fail closed for credential stores, browser secret databases, private keys, cloud metadata endpoints, private network infrastructure, host privilege escalation, persistence, network pivoting and container escape attempts. This is application-layer containment, not proof of live provider network isolation.
- Compute profile activation additionally requires provider-enforced network egress/data-exfiltration isolation evidence. Live sandbox egress isolation remains externally unverified, so activation remains blocked.
- Business-scoped OMEGA compute no longer accepts self-attested `customerDataAccessAuthorized` input. It requires an approved OMEGA permission request whose scope, action, business and exact task are verified server-side. ASH can surface the approval requirement but cannot approve it.
