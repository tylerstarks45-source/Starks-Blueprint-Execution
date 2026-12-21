# NEXUS Phase 18 — Evidence-Based Second Engineering Review

## Verdict

**Implementation review verdict: defects found, corrected, and revalidated offline. NEXUS is not production-ready and no live computing, live payment, live streaming, deployment, public launch or commercial activation is claimed.**

The corrected backend passes the final offline validation evidence recorded in this document. The remaining blockers are external or explicitly bounded design limitations: owner-authorized E2B activation, verified provider pricing/metering, commercial/legal/accounting/payment-provider approval, live Stripe test-environment verification, server-controlled viewport streaming, provider-enforced network-isolation evidence, production deployment approval and the final Phase 19 handoff.

## Scope and method

Reviewed range: `c37cda31408106cdf88758f0bb7f94350c32283f` through the final Phase 18 remediation tree on `devin/1797784600-nexus-phase1`.

The review covered the actual source, diff, dependencies, migrations, security controls, financial accounting, API/generated contracts, provider boundary, ASH orchestration, OMEGA integration, tenant/business isolation, permissions, lifecycle, failure recovery, performance-sensitive queries, documentation, frontend-integration preparation and backward compatibility. Three independent review sessions examined security/finance/recovery, architecture/integration, and contracts/migrations/docs. Their findings were not accepted blindly; each was checked against source before correction.

Scale of reviewed diff:

- 157 files introduced or modified relative to the baseline.
- 0 files deleted or renamed relative to the baseline.
- 9 implementation commits through `83e7891359e19d025084b19ec6a24b0f366f2700`, followed by the Phase 18 remediation changes validated in this review.
- 60 migration records in the final checkout.

This was not a documentation-only review. In-scope defects were corrected and regression-tested. Pre-existing unrelated defects are separately classified.

## Final validation evidence

| Check | Result | Evidence |
|---|---:|---|
| Fresh migration validation | 60/60 verified | `sbep_nexus_final_validation`, `db:migrate:check` |
| Upgrade migration validation | 60/60 verified | `sbep_nexus_upgrade_final`, migration apply plus `db:migrate:check` |
| API TypeScript typecheck | passed | `node scripts/pnpm-shim.cjs --filter @workspace/api-server exec tsc --noEmit --pretty false` |
| Phase 43 contract regeneration | passed | 1,612 scanned operations; 1,448 OpenAPI path entries |
| Phase 43 contract verifier | passed | `python scripts/audit/verify_phase43_contracts.py` |
| Architecture verifier | passed | `python scripts/audit/verify_phase23_architecture.py` |
| Security control assessment | 29/29 covered; 0 evidence gaps | `python scripts/audit/phase44_security_assessment.py` |
| Static analysis | 1,655 files scanned; 0 unresolved findings; 23 reviewed controlled uses | `python scripts/audit/phase44_static_analysis.py` |
| Dependency audit | 0 critical, 0 high, 4 moderate dev-build-toolchain residuals | fresh `corepack pnpm audit --json` |
| Focused Phase 18 remediation tests | 20/20 passed | `nexus-phase18-remediation.test.ts` |
| Focused security/recovery/owner/frontend tests | 9/9 passed | `nexus-security-recovery-owner-frontend.test.ts` |
| Focused OMEGA/business capability tests | 9/9 passed | `nexus-business-capabilities-omega-compute.test.ts` |
| Focused compute-credit tests | 51/51 passed | `nexus-compute-credits.test.ts` |
| Full backend regression | 124 files passed, 2 skipped; 817 tests passed, 6 intentionally externally gated skipped, 0 failed; 179.97s | `vitest run --pool=forks --maxWorkers=3` |
| API production build | passed (`dist/index.mjs`, worker and supporting bundles built in 1.928s) | `cd artifacts/api-server && node build.mjs` |

## Independent review findings and dispositions

### Security, financial and recovery review

| Finding | Disposition | Correction/evidence |
|---|---|---|
| D1 retention sweep could delete financial/enforcement/control evidence | fixed | Financial/audit-linked session events and viewport events are excluded from deletion; protected event types now include financial, enforcement, emergency, control and recovery evidence; regression coverage passed. |
| D2 unaudited spend-control mutations | fixed | Global emergency controls and spending-limit writes now record actor, before/after values and audit metadata transactionally. |
| D3 immutable financial evidence could be erased/mutated by cascading deletes | fixed | Financial foreign keys are restrictive through migrations `0057`/`0058`; account closure with immutable evidence fails closed rather than erasing evidence. Privacy/anonymization remains a documented design limitation. |
| D4 ASH could raise the OMEGA engineering budget | fixed | `authorize_budget` was removed from the ASH tool surface. Budget changes are admin-only, audited, and support an explicit target customer. |
| D5 refund attribution/network-in-transaction weakness | fixed with residual tax limitation | Stripe evidence is prefetched outside the webhook transaction and constrained by local customer/payment linkage. Unrelated non-compute charges do not invoke compute Stripe evidence lookup. Partial taxed refunds now fail closed to manual accounting review instead of writing imprecise reversals. |
| D6 mutable verified rate-card versions | fixed with evidence limitation | Verified rate-card versions are immutable; corrections require a new version. Structured evidence is still owner-supplied evidence until external commercial verification occurs. |
| L1 provider-wide reconciliation block | accepted fail-closed limitation | Unreconciled provider usage blocks additional paid creation because provider-actual billing cannot be verified. |
| L2 no termination retry | fixed | Reconciliation sweep retries independent provider termination before usage reconciliation. |

### Architecture and integration review

| Finding | Disposition | Correction/evidence |
|---|---|---|
| Stripe API call inside every charge webhook transaction | fixed | Compute evidence is prepared before transaction entry and skipped for unrelated non-compute charges. Pre-existing non-compute webhook design limitations remain outside NEXUS scope. |
| Unmapped compute errors/missing catches | fixed | Compute provider/credit errors are mapped and owner routes return structured domain errors. |
| Owner report full-table scans | fixed | Owner reporting uses SQL aggregation/counts with exact integer validation rather than unbounded JS scans. |
| Lifecycle transition inconsistency | fixed | Guarded state transitions are used, including graceful shutdown/stopped states and unprovisioned termination. |
| Nonexistent architecture module paths | fixed | Compute responsibility metadata points to actual modules. |
| Provider instance cache loss | fixed | Provider instances use bounded TTL caching keyed by activation mode/template/credential fingerprint. |
| Null global spending-limit dedupe/extra query | fixed | Partial unique index and null-limit avoidance are implemented. |
| Lost-dispute metadata/viewport serialization | fixed | Compute dispute linkage and JSON serialization were corrected; regression coverage passes. |

### Contracts, migrations and documentation review

| Finding | Disposition | Correction/evidence |
|---|---|---|
| Generated OpenAPI/Zod/React request-schema drift | fixed | Contract extraction/regeneration now covers literals, optional referenced schemas and unions; generated clients/types and verifier pass after the final `targetUserId` and permission-schema changes. |
| Schema-vs-migration drift for constraints/indexes/FKs | fixed for enforceable relational constraints | Drizzle schemas/migrations now include CHECK constraints, missing references, restrictive financial FKs and global-scope uniqueness through migration `0059`. SQL-only ledger immutability triggers are documented and verified in PostgreSQL. |
| Frontend spec missing endpoints/field inaccuracies | fixed | Frontend integration spec now covers all 58 unique endpoint references, correct ledger field names and correct connection-ticket behavior, plus granular permissions and OMEGA approval boundaries. |
| Traceability overclaims/stale missing entries | fixed | Financial/payment/spending entries are `partially_complete` with live verification explicitly externally blocked; validation artifacts are completed in this phase. |
| Compute error/profile-activation contract mismatch | fixed | Error mapping corrected and activation remains an explicit 409 fail-closed path. |
| Phase 43 baseline overwrite/grouping drift | fixed | Historical baseline remains immutable and compute capabilities are grouped under the governed compute pathway. |
| Duplicate simulation table definitions | pre-existing defect | Not caused by NEXUS; left for separate cleanup because consolidating it is outside the compute remediation scope. |

## Additional defects found and fixed during this second review

1. **OMEGA customer-data authorization was self-attested.** Business-scoped OMEGA compute formerly trusted caller-supplied `customerDataAccessAuthorized: true`. It now requires a server-verified approved OMEGA permission request bound to the exact user, business and task. ASH cannot approve that request. Focused OMEGA regression passed 9/9.
2. **Granular compute permissions were incomplete.** Permissions are now hierarchical user fallback, then business override, then workspace override. Enforcement covers session creation, workload admission, terminal/file/input control, viewport visibility/control, recording and manual lifecycle operations. Emergency safety termination remains non-revocable.
3. **Command/file application-layer containment was too weak.** Commands and file paths now fail closed for credential stores, browser secret databases, private keys, cloud metadata endpoints, private network infrastructure, host privilege escalation, persistence, network pivoting and container escape attempts.
4. **Profile activation did not require network-isolation evidence.** Activation requirements now include provider-enforced egress/data-exfiltration isolation evidence. No live isolation is claimed.
5. **Workspace/business binding could treat an unbound workspace as valid.** Canonical scope validation now rejects a workspace whose business does not match the requested business.
6. **Taxed partial Stripe refunds could be imprecisely reversed.** They now enter `payment_review_required` without writing an imprecise immutable reversal; full gross refunds still reverse the full credit basis exactly. Regression passed 51/51 in the compute-credit suite.
7. **Owner OMEGA budget targeting was ambiguous.** The admin-only budget endpoint now accepts an explicit positive `targetUserId`, audits actor/target/customer-billing separation, and generated contracts were refreshed.

## Post-review automated PR findings and dispositions

Devin Review job `pr-review-job-86bbb14a9d054237b7d7cfc75e30ca48` examined the PR after the initial Phase 18/19 documentation. All five open findings were validated as real in-scope defects and corrected; none were rejected or escalated.

| Finding | Disposition | Correction/evidence |
|---|---|---|
| Reconciliation/recovery lifecycle operations bypassed compute permissions | fixed in `e261d77e` | `reconcile` and `recover` now require both `compute.session.view` and `compute.session.control` before reading or mutating session state. |
| Recovery checkpoint creation bypassed compute permissions | fixed in `304bee79` | Checkpoint creation now requires `compute.session.view` and `compute.artifacts.write` before returning or writing checkpoint state. |
| Balance-only compute account creation blocked user deletion | fixed in `4ee59c80` | Account deletion transactionally removes only zero-state compute accounts with no ledger, purchase, reservation or usage evidence; immutable financial evidence remains restrictive. |
| Overlapping cumulative Stripe refunds could restore refunded credits | fixed in `dc7d9003` | Purchase rows are locked with `SELECT ... FOR UPDATE` inside payment webhook transactions before reversal targets are calculated. Concurrent cumulative-refund regression passes. |
| Retention cascade could erase protected termination/control evidence | fixed in `2a40fef2` and `7af65490` | Terminal unprovisioned sessions with protected session/viewport evidence are retained rather than cascade-deleted, without weakening financial/artifact/runtime classification. |

Post-remediation validation: focused remediation/security suites passed 29/29 combined, compute credits passed 51/51, API typecheck passed, and the full backend regression passed 124 files with 817 tests passed, 6 intentionally externally gated skipped and 0 failed.

## Mandatory acceptance scenario matrix

| Scenario | Offline result | Evidence/limitation |
|---|---|---|
| Customers without credits cannot start paid computers | pass | Reservation is required before provider creation; insufficient balance fails closed. |
| Customers cannot spend another customer's credits | pass | Reservations/ledger/session ownership are user-scoped and ownership-checked. |
| Concurrent sessions cannot overspend the same balance | pass | Advisory locks, account mutation checks, DB constraints and focused concurrency tests. |
| ASH cannot override computing budgets | pass | ASH cannot mutate spending limits, credits or OMEGA budget; compute spend passes through financial authorization. |
| ASH cannot independently purchase credits | pass | No ASH purchase tool; commercial purchases remain disabled without explicit environment activation. |
| Duplicate payment events cannot duplicate credits | pass | Stripe event claims, purchase idempotency and immutable ledger tests. |
| Customers cannot access another customer's virtual computer | pass | Session, control, artifact and viewport ownership checks. |
| Business #1 cannot access Business #2 private resources without authorization | pass | Canonical business ownership and workspace/business binding validation. |
| View-only sessions cannot issue unauthorized computer commands | pass | Interactive-mode enforcement plus granular permissions. |
| Worker crashes cannot indefinitely extend paid sessions | pass offline | Reservation expiry, runtime lease reclaim, provider timeout bounds, orphan detection and termination retry. Live provider behavior remains externally unverified. |
| Duplicate computer creation requests are safely reconciled | pass | Payload fingerprint, unique idempotency, advisory locking and conflict handling. |
| Low-credit conditions safely preserve work and suspend usage | pass offline | Full runtime is reserved before provisioning; low balance never overdrafts. Recovery checkpoints preserve authorized state. |
| Provider outages activate protective controls | pass offline | Maintenance mode, recovery-required state, reconciliation blockers and fail-closed usage handling. |
| OMEGA does not consume customer computing credits | pass | Separate owner engineering allocation ledger plus DB CHECK constraints and tests. |
| Existing functionality remains operational during NEXUS outages | pass offline | Full regression covers existing platform behavior; NEXUS compute is additive and independently fail-closed. |
| Existing subscription payments remain unaffected | pass offline | Stripe webhook regression tests; compute branches are additive and non-compute charges do not invoke compute evidence lookup. |
| Existing business budgets remain unaffected | pass offline | Compute credits are separate from AI credits/business budgets; regression coverage passes. |
| Existing ASH tools remain operational | pass offline | Full regression and tool-count/capability tests. |
| Actual computing expenses reconcile with internal accounting | externally blocked/fail closed | Provider-actual usage is unavailable; sessions requiring final settlement enter `reconciliation_required` and block additional paid exposure rather than using estimates as truth. |
| No unauthorized computing profit markup exists | pass offline with evidence limitation | Customer usage equals provider rate-card cost one-for-one; verified versions are immutable. External commercial/rate verification remains required before activation. |

## Security and privacy conclusions

- OpenRouter remains the exclusive inference gateway in NEXUS compute modules; no direct OpenAI/Anthropic/Gemini/Bedrock/Vertex/raw-fetch inference path was found in `lib/compute` or `lib/nexus`.
- Provider credentials remain server-side. Connection tickets are hashed, stream auth material is encrypted/redacted, and credential-shaped metadata is rejected or recursively redacted.
- Owner monitoring is operational metadata only. It does not expose private screens, workspace file contents or external account credentials.
- Live sandbox network egress/exfiltration isolation is **not verified**. Application-layer command/file/network target controls are defense-in-depth only, and compute profile activation remains blocked until provider-enforced isolation evidence exists.
- Immutable financial evidence conflicts with simple user deletion. Restrictive foreign keys intentionally fail closed; a privacy-preserving anonymization design remains required before production account-deletion policy is finalized.

## Performance conclusions

- The independently identified unbounded owner-report table scans were replaced with SQL aggregate/count queries.
- Provider instances are bounded/TTL-cached rather than recreated for every operation.
- Spending-limit evaluation avoids unnecessary customer-exposure queries when no customer monthly limit exists.
- No production-scale load test or live provider benchmark was performed; performance evidence is limited to static query-shape review, existing Phase 44 harness artifacts and regression runtime.

## Backward compatibility conclusions

- No files were deleted or renamed relative to the NEXUS baseline.
- Existing TITAN/SGG regression suites remain part of the full backend regression.
- NEXUS routes are additive under `/api/compute`; generated contract inventory increased to 1,612 operations without removing existing operations.
- Existing subscription/payment, business-budget and ASH tool behavior remains covered by regression tests.

## Remaining external blockers and limitations

1. Live E2B/provider activation is blocked until owner credentials, commercial authorization, exact rate verification, provider metering/reconciliation and owner activation approval exist.
2. Live compute-credit purchases are disabled unless `COMPUTE_CREDIT_PURCHASES_ENABLED=true`; no real charges were made.
3. Stripe test-environment verification for success/duplicate/failure/pending/refund/dispute remains an external owner-authorized requirement.
4. Server-controlled noVNC/WebSocket streaming is absent; `websocketOperational` and live desktop streaming remain false.
5. Provider-actual usage retrieval is unsupported in the current E2B boundary, so final reconciliation intentionally fails closed.
6. Provider-enforced network egress/data-exfiltration isolation evidence does not exist.
7. Rate-card evidence is structured owner-supplied evidence, not independent commercial verification.
8. Partial taxed refunds require manual accounting review because exact tax allocation is unavailable from the processed charge evidence.
9. Privacy retention/anonymization for immutable financial rows is unresolved.
10. ASH Live progress integration for compute jobs, business credential/browser-profile synchronization, live provider-hosted software-development acceptance, manual reconciliation-resolution endpoint and physical database interruption/failover injection remain incomplete or externally gated.
11. Automatic replenishment uses the first saved card rather than explicit payment-method selection; it remains commercially inactive.
12. No production deployment, public launch, real spend, live credits, real provider computer or Replit production modification occurred during Phase 18.

## Conclusion

The applicable Phase 18 engineering-review work is complete only in the offline implementation sense: independent findings were triaged, validated in-scope defects were corrected, contracts/migrations/typechecks/security checks/focused tests were rerun, and the mandatory scenario matrix was evaluated truthfully. This document must not be read as production readiness. Production activation remains prohibited until the external blockers above are resolved and the Phase 19 final X-ray/handoff explicitly records owner authorization and live verification evidence.
