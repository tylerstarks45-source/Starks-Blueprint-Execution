# STARKS Global Group launch-readiness review and execution plan

Date: 2026-12-21
Branch reviewed: `devin/1797784600-nexus-phase1`
Current reviewed branch head at preparation: `b9b82a9a` (pushed)
Pull request: [PR #116](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/116)

This review combines the Project TITAN launch state, Project NEXUS audit evidence, current CI/review state, frontend implementation evidence, and Replit migration state. It is an execution plan, not a production readiness claim.

## 1. Verified current engineering state

| Area | Current verified state |
|---|---|
| Project TITAN backend | Phases 22-45 are merged in PRs #88-#111; stabilization/evidence/client/activation PRs #112-#115 are merged. |
| Project NEXUS backend | Phases 1-19 are implemented offline in PR #116, including compute sessions, ASH/OMEGA integration, credits, Stripe webhook logic, optimization, security, recovery, owner controls, frontend specifications, second engineering review, and final audit. |
| Automated PR review | The first review found 5 valid defects; all were fixed, regression-tested, documented, triaged, and pushed. A fresh review is running on the browser-timing remediation commit. |
| Full backend regression | 124 files passed, 2 skipped; 817 tests passed, 6 intentionally externally gated skipped, 0 failed locally. |
| Focused browser regression after CI remediation | 7/7 passed locally. |
| Migration validation | 60/60 migration records verified in `sbep_nexus_final_validation`. |
| API typecheck | Passed. |
| API production build | Passed. |
| Architecture verifier | Passed. |
| Phase 43 contract verifier | Passed. |
| Security control assessment | 29/29 controls covered, 0 evidence gaps. |
| Static analysis | 1,655 files scanned, 0 unresolved findings, 23 reviewed controlled uses. |
| GitHub CI | Currently being rerun after `b9b82a9a`; the prior failure was the pre-existing Phase 37 browser-workflow maximum-duration timing failure, not a NEXUS runtime regression. |
| Replit access | Currently blocked in this VM browser because Replit is signed out and the private workspace returns 404. No Replit credential is stored in Devin secrets. |

## 2. Current integration state

The original Replit SGG workspace previously received the post-TITAN backend merge and passed authenticated development verification. Final observed Replit workspace commit was `0ab35b788e00261a9f76f15841a9e3f084f78eb6`; the merge was local to Replit and was not pushed back to GitHub. That state does **not** include Project NEXUS because NEXUS was implemented afterward.

The correct next transfer must therefore:

1. Preserve all existing Replit-only orbital/dashboard work and Replit configuration.
2. Treat the current GitHub NEXUS branch as the new source candidate only after CI/review are green.
3. Back up the Replit workspace/database before merging NEXUS.
4. Apply the additional NEXUS migrations and rerun install/typecheck/build/startup verification.
5. Record a fresh acceptance artifact; do not rely on the older post-TITAN acceptance artifact as NEXUS evidence.

## 3. Material launch gaps found in this review

### A. Blocking current PR integration

| Gap | Classification | Required action |
|---|---|---|
| GitHub CI browser workflow timing failure | pre-existing test-harness timing defect, remediation pushed | monitor `b9b82a9a`; if CI still fails, inspect the exact failure before changing code again |
| PR #116 remains open | integration gate | merge only after green CI/review and owner authorization |
| Replit workspace signed out | external access blocker | owner sign-in required before transfer verification can continue |

### B. Autonomous backend gaps that can still be improved without spending money

| Gap | Current truth | Plan |
|---|---|---|
| Server-controlled viewport streaming transport | absent | implement a server-controlled authenticated WebSocket/stream proxy contract behind inactive provider activation, with fake-provider tests and truthful `websocketOperational` reporting |
| Manual reconciliation-resolution endpoint | absent | add owner/admin resolution workflow with exact evidence, audit, compensating entries only, and tests |
| Automatic replenishment payment-method selection | first saved card only | add explicit customer-selected payment-method binding/verification while keeping replenishment disabled by default |
| Owner-report bigint overflow risk | theoretical extreme-scale risk | move exact summation safeguards into SQL/bigint-safe boundaries or reject overflow before JS conversion; add tests |
| Immutable financial evidence vs account deletion/privacy | restrictive fail-closed design only | design/implement privacy-preserving pseudonymization that never mutates ledger amounts/evidence and requires legal/accounting review before production use |
| ASH Live progress integration for compute jobs | future integration documented | connect existing durable compute job progress/events to genuine ASH Live state without fabricated progress |
| Business credential/browser-profile synchronization into compute environments | future integration documented | implement scoped encrypted handoff contracts with explicit permission evidence and no credential exposure to owner/logs |
| Provider-hosted browser/software-development acceptance | externally blocked | keep fail-closed until E2B activation; build offline contract tests now where possible |

### C. Frontend gaps

The NEXUS frontend integration specification exists, but the current React frontend does not implement the compute-facing customer/owner surfaces. A static endpoint-literal scan found 0 required NEXUS compute endpoint literals in `artifacts/web/src` for the specified pages; manual inspection found only legacy AI compute metrics. This is not a backend regression, but it means NEXUS is not yet user-operable through the product UI.

Required frontend work:

1. Customer Compute Center: sessions, state, permissions, artifacts, recovery state, emergency stop, truthful streaming unavailable/active states.
2. Compute Credits/Billing: exact micro-dollar balance, ledger, purchases, reservations, spending limits, protection, replenishment settings, receipts, inactive commercial states.
3. Permissions/Security Center: compute permissions, retention policy, posture, audit visibility.
4. Owner Command Center: aggregate-only operational metrics, rate cards, spending controls, OMEGA budget, audit review, emergency controls.
5. Builder/workspace integration: compute-backed task state and artifact delivery where genuinely available.
6. Unreal/dashboard-only visualization projection: genuine state only, never fabricated progress.

### D. Owner/external activation gaps that cannot be completed autonomously

These remain mandatory and must not be hidden:

- Replit account sign-in/workspace access.
- PR merge authorization after green checks.
- production database backup/migration/deployment approval.
- live OpenRouter credits/spend approval.
- live E2B account/API key/template/commercial authorization/pricing/metering/network-isolation verification.
- Stripe test/live keys, webhook configuration, legal/accounting/tax/refund/chargeback review.
- marketplace custody/settlement/licensing/compliance review.
- domain/DNS/TLS migration in the separate launch account.
- signed desktop/mobile installers, signing credentials, OS permission validation, store review.
- owner-supplied dashboard-only Unreal asset/project integration.
- final production smoke, monitoring alert test, rollback rehearsal, security review, and explicit public-launch approval.

## 4. Dependency-ordered execution plan

### Stage 1 — close current integration gate

1. Monitor CI and Devin Review for `b9b82a9a`.
2. If CI fails, inspect exact logs; do not assume flakiness.
3. Once green, obtain/apply owner authorization for merge according to the repository merge rules.
4. Keep commercial/provider activation flags disabled after merge.

### Stage 2 — close autonomous backend correctness gaps

Implement and test in dependency order:

1. Manual reconciliation-resolution workflow.
2. Explicit payment-method selection for replenishment.
3. Owner-report overflow hardening.
4. ASH Live genuine compute progress integration.
5. Credential/browser-profile scoped synchronization contracts.
6. Privacy/pseudonymization design and safe offline implementation boundaries.
7. Server-controlled viewport streaming transport behind inactive provider activation.

Each item requires focused tests, typecheck, relevant regression, generated contract refresh where routes/schemas change, and documentation updates.

### Stage 3 — implement NEXUS frontend surfaces

Implement the React surfaces using the existing generated clients/patterns:

1. Compute Credits/Billing first because it is financial and must expose exact inactive/active state truthfully.
2. Customer Compute Center second.
3. Permissions/Security Center third.
4. Owner Command Center fourth.
5. Builder/workspace integration fifth.
6. Dashboard-only visualization projection last.

Every page must handle loading, empty, error, permission, approval, conflict, rate-limit, inactive-provider, reconciliation-required, and streaming-unavailable states. No public stream, fabricated screenshot, fabricated desktop control, or guaranteed financial outcome may be shown.

### Stage 4 — final validation and updated evidence

1. Regenerate OpenAPI/zod/React clients and verify Phase 43 contracts.
2. Run migration validation fresh and upgrade.
3. Run focused suites and full backend regression.
4. Run web typecheck/build and relevant UI smoke checks.
5. Run architecture/security/static/dependency validation.
6. Update the final audit, launch checklist, activation status JSON, and Replit transfer instructions with exact evidence.

### Stage 5 — Replit backend transfer

After the reviewed source is green and authorized:

1. Owner signs in to the correct Replit account in the browser.
2. Confirm the correct original SGG workspace and preserve all existing local Replit commits/configuration.
3. Back up workspace files and database.
4. Merge the reviewed backend source rather than copying piecemeal.
5. Install frozen dependencies.
6. Apply and verify migrations against the protected workspace database.
7. Run serialized typecheck and production builds.
8. Start API/web services and verify health/readiness.
9. Run authenticated owner or controlled development smoke checks for login, ASH continuity, devices, compute-inactive behavior, credits-inactive behavior, and frontend surfaces.
10. Commit and record a fresh acceptance artifact in the Replit workspace.

### Stage 6 — owner activation and launch gate

Only after Stage 5: configure production credentials, perform provider/payment test validation, approve commercial policies, connect domain/TLS, validate signed clients/mobile/Unreal, rehearse backup/rollback, deploy production, run owner smoke tests, and then decide whether public launch is authorized.

## 5. Immediate execution decision

The next implementation actions are Stage 2 backend gaps while CI/review run. Replit transfer remains blocked until owner sign-in, but local code completion does not need to wait for that access.
