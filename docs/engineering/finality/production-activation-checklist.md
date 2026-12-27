# Project FINALITY — Production Activation Checklist and Rollback Plan

Date: 2026-12-27  
Classification: owner-controlled activation runbook. Project FINALITY does **not** execute production deployment, public launch, paid-provider activation, domain migration, or live financial operations.

## 1. Hard launch gates

Do not open public registration or claim production launch until every gate below is explicitly completed and evidenced.

| Gate | Owner-controlled action | Verification required before launch |
|---|---|---|
| Final GitHub release | Review/merge the final FINALITY PR through branch protection | Post-merge CI green; exact merge SHA recorded |
| Replit synchronization | Import/merge exact final GitHub SHA into original Replit SGG workspace | Replit worktree clean; backend diff zero except intentional Replit-only files; migrations applied |
| Production deployment | Approve and execute deployment | Production health/readiness/runtime diagnostics green; correct release SHA visible |
| Domain/TLS | Repair `starksglobalgroup.net` DNS/TLS and host mapping | HTTPS serves the deployed web app without certificate or host errors |
| `APP_URL` | Set only after domain serves correctly | Links/media use correct canonical HTTPS URL |
| Owner account | Owner logs in with real account | Owner dashboard and permissions verified; no bootstrap/test account remains active |
| OpenRouter | Confirm commercial key/spend authorization | One controlled low-cost inference smoke passes; usage ledger records actual/estimated cost truthfully |
| E2B | Provide/authorize account and commercial activation | One disposable controlled sandbox create/execute/destroy passes with exact provider usage/cost reconciliation |
| Compute credits | Legal/accounting/payment-provider/owner approval; set `COMPUTE_CREDIT_PURCHASES_ENABLED=true` only then | Minimum purchase flow, webhook credit, refund/dispute reversal, and fail-closed insufficient-balance behavior verified in controlled live test |
| Stripe | Validate live payments, refunds, disputes, subscriptions, payouts and webhook signatures | No unhandled webhook events; ledger and reversal entries exact; no duplicate credit after retries |
| Public rollout | Explicit owner approval to set rollout open | New signup allowed intentionally; closed behavior verified before/after; abuse/rate limits active |
| Mobile/desktop | Sign and validate real physical devices/installers | Auth, continuity, permissions, voice/control scopes, offline/degradation verified |
| Unreal/Vagon | Deploy and validate visualization integration | Acceptance evidence in `unreal-visualization-integration.md` complete |
| Privacy/legal/compliance | Owner/legal review | Terms, privacy, earnings disclaimer, refund policy, tax/accounting treatment approved |

## 2. Pre-activation freeze

1. Freeze the exact GitHub merge SHA selected for release.
2. Export/backup the production database before migration.
3. Record current production deployment/rollback artifact or image.
4. Confirm no temporary test users, test API keys, test webhook endpoints, or development feature flags remain active.
5. Confirm secrets are stored only in approved secret managers, never in repository files or logs.
6. Confirm `PUBLIC_ROLLOUT_OPEN=false` until the owner intentionally opens registration.

## 3. Deployment sequence

1. Apply the exact final GitHub release to the target environment.
2. Run database migrations using the approved migration procedure.
3. Start the API artifact and verify `/api/healthz`, `/api/readyz`, and `/api/diagnostics/runtime`.
4. Start/serve the web artifact and verify `/`, `/login`, authenticated `/user-dashboard`, `/compute`, `/ash-brain`, and `/dashboard?orbitalRoom=preview`.
5. Verify API/web artifact path routing: `/api` to API, `/` to web, `/mobile/` to mobile, `/__mockup` only where intentionally enabled.
6. Verify background workers/scheduler are running exactly as designed for the deployment topology. Do not accidentally run duplicate worker/scheduler replicas without leader/ownership design.
7. Verify logs contain no secrets, connection strings, provider keys, or stack traces in client responses.
8. Verify closed rollout and compute purchase fail-closed behavior before enabling anything commercial.

## 4. Controlled activation sequence

Perform one step at a time; stop on the first mismatch.

1. **OpenRouter controlled inference**: minimum-cost chat completion, one speech/media call if needed. Verify usage ledger, error handling, credits, and no direct non-OpenRouter platform inference.
2. **E2B controlled sandbox**: create one smallest sandbox, execute a harmless command, verify file isolation and credential-path denial, terminate it, reconcile exact provider usage/cost.
3. **Viewport controlled test**: open one authorized viewport session, verify ticket single-use semantics, correct keyboard/pointer/clipboard input, denial without permission, and cleanup.
4. **Stripe controlled payment**: owner-approved minimum real or test-mode transaction per payment-provider policy. Verify checkout, webhook signature, credit posting, idempotency, refund reversal, dispute handling, and payout records without duplicates.
5. **Compute-credit purchase**: only after legal/accounting/owner approval. Verify minimum purchase `$5` or approved amount, exact integer micro-dollar ledger, spending scope enforcement, reservation capture/release, and automatic replenishment consent/limits.
6. **Owner admin verification**: verify owner-only monitoring is aggregate and does not expose private user content or credentials.
7. **Public rollout**: only after explicit owner approval. Open registration, run one controlled signup/onboarding, close or keep open as directed.

## 5. Rollback procedure

If a step fails or creates inconsistent state:

1. Stop further activation immediately; do not retry paid operations in a loop.
2. Preserve logs, webhook delivery IDs, provider operation IDs, ledger rows, and database snapshots needed for reconciliation.
3. Disable newly enabled commercial feature flags first (`COMPUTE_CREDIT_PURCHASES_ENABLED`, rollout opening, provider activation) rather than deleting data.
4. Revert application deployment to the prior known-good artifact while keeping the database online unless migration rollback is explicitly required.
5. Because compute-credit ledger rows are immutable, never edit/delete incorrect ledger rows. Use compensating entries after financial review.
6. For duplicate or incorrect payment events, reconcile by provider object/event ID and issue owner-approved refunds or compensating records through the payment provider, not direct database edits.
7. If database rollback is unavoidable, restore the pre-deployment backup only after assessing data created since backup; document any data-loss window and obtain owner approval.
8. Re-run health, readiness, runtime diagnostics, auth, workspace isolation, and financial integrity checks before resuming activation.

## 6. Launch-blocking defects that must not be hidden

Any of the following blocks public launch:

- Full regression not green or any unexplained test failure.
- Authenticated dashboard/orbital/compute/ASH Brain route crashes or missing production assets.
- Wrong backend/environment routed by public host.
- Missing migrations or release SHA mismatch.
- OpenRouter inference bypassing credits/usage accounting.
- Compute purchase enabled without legal/payment/owner approval.
- Provider usage unknown while paid compute creation remains possible.
- Cross-user/workspace data or credential access.
- Refund/dispute/webhook idempotency mismatch.
- Public signup unintentionally open or closed state untruthfully displayed.
- Unreal/orbital preview represented as production Unreal integration.
- Sandbox autonomy represented as production autonomy or revenue guarantee.
