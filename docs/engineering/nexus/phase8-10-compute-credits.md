# NEXUS Phases 8-10: Compute Credits, Stripe Purchases and Deterministic Spending Protection

Status: backend implementation and offline payment/computation verification complete. Commercial credit purchases, live Stripe test-environment verification, live provider pricing/metering and production compute activation remain externally blocked and disabled.

## Scope

This slice implements prepaid compute-dollar credits as a new financial system. It does **not** reinterpret the existing integer AI-credit wallet and does not merge compute funds with subscription revenue, advertising budgets, business operating capital, acquisition funds, marketplace proceeds, customer business revenue, OMEGA funds or SGG company funds.

The implementation covers:

- fixed-precision prepaid compute credit accounts
- immutable append-only compute ledger entries with database-level update/delete protection
- reservations, consumption, release, expiry and reconciliation
- zero-markup Stripe Checkout creation and verified payment issuance
- duplicate, delayed and out-of-order Stripe event handling, including deterministic payment-provider idempotency keys for Checkout Session and off-session PaymentIntent creation
- refunds, disputes, chargebacks, processing-fee/tax recording, receipts and transaction history
- optional automatic replenishment with explicit customer authorization, thresholds, amount limits, monthly caps and off-session payment safeguards
- customer, business, task, session and global-provider monthly/total spending limits
- customer/global emergency spending controls
- atomic pre-provisioning credit authorization before provider creation
- maximum machine specification enforcement
- concurrency restrictions and duplicate computer/session prevention; a concurrent in-flight creation attempt is rejected rather than starting a second provider computer
- orphan detection, independent cleanup, crash recovery and delayed-metering reconciliation
- owner financial separation reporting

## Monetary model

The authoritative denomination is integer micro-dollars:

- `1 compute credit = 1 USD = 1,000,000 micros`
- `1 cent = 10,000 micros`
- floating-point arithmetic is never authoritative

Account balances are divided into `availableMicros`, `reservedMicros` and `consumedMicros`. Reservations move available balance into reserved balance. Verified usage moves reserved balance into consumed balance. Unused reservation amounts are explicitly released back to available balance.

Negative available balance is not normal spending authorization. It is allowed only for verified payment reversals that arrive before issuance or after some credit has already been consumed. In that case it represents a transparent clawback liability in the audit ledger; it is not withdrawable, transferable or spendable.

## Immutability and auditability

`compute_credit_ledger_entries` is append-only. Corrections never edit the original row; they are new `adjustment_correction` entries pointing to `correctionOfEntryId` and carrying actor, reason, idempotency key and exact balance snapshots.

Migration `0052_past_maverick.sql` installs `BEFORE UPDATE` and `BEFORE DELETE` database triggers that reject mutation of ledger rows, plus nonnegative/exact relational checks for purchase, reservation, usage, rate and spending-limit amounts. Migration `0057_brainy_miracleman.sql` represents those check constraints and financial-evidence foreign keys in the Drizzle schema, replaces the SQL-only nullable-owner expression index with a partial unique index for ownerless global provider scopes, and uses restrictive deletion for customer financial evidence. This means financial ledger rows survive user-cascade deletion attempts. Ledger immutability triggers remain SQL-only because the current Drizzle schema representation does not model PostgreSQL trigger functions; migrations remain authoritative for those triggers. Customer/account deletion and privacy retention therefore require a separate Phase 15-16 retention design that anonymizes or closes customer profile data without erasing required financial audit history.

Every ledger mutation stores the resulting exact available/reserved/consumed balances. Per-user idempotency keys are unique, and the owning user row is locked before idempotency checks and ledger insertion. Reusing a purchase, usage, reservation or ledger idempotency key with different financial parameters is rejected as an explicit conflict rather than silently replaying a different operation.

## Stripe purchase lifecycle

`POST /api/compute/credits/checkout` creates a zero-markup Checkout Session with `unit_amount` exactly equal to the requested prepaid compute purchasing power. Credits are never issued because the frontend displays success. Issuance requires a verified Stripe webhook/payment confirmation matching:

- `metadata.kind = compute_credit_purchase`
- the exact purchase id and customer user id
- exact USD prepaid-compute value net of transparently recorded tax
- verified paid/succeeded payment state

`payment_intent.succeeded` processing additionally verifies that the payment intent either carries exact compute-purchase metadata or is already linked to the purchase, and rejects conflicts with an already recorded payment-intent linkage. Checkout events must match the stored checkout-session identifier exactly. Unverified ownership metadata is sent to payment review and does not issue credits. Purchases in verification discrepancy or payment-review states do not issue credits automatically. Late failure/expiry events do not erase a purchase whose credits were already terminally issued.

Checkout purchase rows are committed before the external Stripe Checkout call. This prevents a paid webhook from referencing a purchase row that was rolled back. If a payment confirmation arrives before checkout-session persistence finishes, issuance is preserved and the later persistence transaction does not overwrite a financially terminal status.

Implemented webhook handling includes:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`
- `payment_intent.succeeded`
- `payment_intent.payment_failed`
- `charge.succeeded`
- `charge.refunded`
- `charge.dispute.created`
- `charge.dispute.closed`

Stripe event processing continues to use raw-body signature validation, `processedStripeEventsTable` replay protection and transaction-scoped claiming. Compute payment events are additionally copied into a compute-specific audit table. Duplicate webhook delivery does not duplicate issuance or reversal.

Refunds and disputes are synchronized cumulatively rather than blindly subtracting the amount in each event. Partial refunds are supported exactly once, including linked off-session automatic-replenishment charges that have no Checkout Session metadata. Out-of-order refund-before-completion creates a transparent negative liability and later verified issuance nets against it while preserving refunded or partially refunded status. Dispute opening temporarily holds/debits only compute credits and does not pause subscription membership. Winning a dispute releases the hold; losing it makes only the exact disputed amount permanent without double-debiting an earlier hold or mutating subscription membership. `charge.succeeded` records receipt references and, when Stripe balance-transaction data is available, exact processing fees. Checkout tax totals are recorded when supplied, while credit issuance verifies the exact tax-exclusive prepaid compute value. A gross payment-intent amount that includes tax is not interpreted as credit value without checkout-session tax detail.

## Automatic replenishment

Automatic replenishment is disabled by default. Enabling it requires `customerAuthorized: true`; the server records `autoReplenishAuthorizedAt`. ASH has no separate authority to enable replenishment, modify payment methods, raise limits or initiate charges.

When enabled, the backend supports conservative off-session Stripe payment attempts using a saved customer card created through Checkout `setup_future_usage`. Safeguards include:

- positive customer-defined threshold, amount and monthly cap
- amount may not exceed monthly cap
- monthly cap counting includes successful and unresolved automatic attempts
- an unresolved automatic attempt blocks further automatic attempts fail-closed until reconciled
- at most one automatic attempt per customer per UTC day through deterministic idempotency
- exact amount verification before credit issuance
- no credit issuance for failed, unverified, mismatched or authentication-required payments
- customer and global emergency spending controls block new automatic charges
- commercial execution remains disabled unless `COMPUTE_CREDIT_PURCHASES_ENABLED=true`

The daily/idempotency and unresolved-attempt behavior is intentionally conservative: it favors preventing duplicate customer charges over immediate retry availability. Production commercial activation still requires legal, accounting, payment-provider and owner review.

## Pre-provisioning deterministic authorization

Compute session provisioning now uses `computeCreditsFinancialAuthorizer` by default. Before provider creation it performs the required sequence:

1. session identity and ownership already authenticated through compute session creation
2. profile/resource validation
3. verified provider rate-card lookup
4. exact maximum runtime cost calculation
5. conservative shutdown allowance addition
6. maximum authorized cost validation
7. unresolved user/provider reconciliation check
8. customer and global emergency-control checks
9. customer/global concurrency checks
10. available compute-credit verification
11. customer, business, task, session and required global-provider monthly/total exposure checks
12. atomic reservation and immutable ledger reservation under serialized global/user/provider advisory locks
13. bounded reservation expiry
14. immediate re-verification that an active reservation still exists before paid provider creation
15. only then provider provisioning and provider identifier recording

Cross-provider simultaneous creation attempts take the same global advisory lock before any balance mutation, so global concurrency limits cannot be bypassed by racing different providers.

Missing verified rates or missing global-provider limits fail closed. Resource overrides cannot exceed the maximum permitted machine specification and GPU cannot be requested when unsupported.

## Reconciliation and crash recovery

Usage records are exact positive micro-dollar amounts linked to reservations. Delayed usage can be recorded exactly once; usage above the remaining reservation is rejected without mutation. Full or partial usage settlement releases unused reserved amounts.

The scheduler now runs compute-credit protection every five minutes:

- expired unprovisioned reservations are released
- when expiration may have occurred after provider creation but before identifier persistence, the sweep performs provider-side recovery using the deterministic compute intent metadata, records orphan detection, terminates the recovered computer and reconciles actual usage
- expired provider-linked computers are independently terminated, enforcing maximum execution duration rather than relying only on provider timeout configuration
- provider usage reports must be `provider_actual`; estimated usage is not settled or released as final consumption
- unresolved reconciliation is retried through provider usage reports
- additional paid compute creation is blocked while user/provider reconciliation remains unresolved
- automatic replenishment is evaluated only when commercial purchases are enabled

A worker crash after reservation but before provider creation therefore does not strand credits. Once a reservation is released or settled, a later authorization attempt may create a new explicitly numbered reservation cycle rather than being permanently blocked by the original idempotency key; expired or unreconciled active reservations still fail closed. A worker crash after provider creation but before identifier persistence is recovered through provider metadata where supported. If the platform cannot distinguish “provider creation never happened” from “an orphaned computer existed and terminated before recovery,” the reservation becomes reconciliation-required instead of being released on a guess. A provider crash or orphan after creation does not silently guess usage; it blocks additional paid creation until provider state/usage is resolved.

## Authenticated backend routes

New routes mounted under `/api/compute` include:

- `GET /credits/account`
- `GET /credits/ledger`
- `GET /credits/purchases`
- `GET /credits/purchases/:purchaseId/receipt`
- `GET /credits/reservations`
- `GET /credits/rate-cards`
- `PUT /credits/protection`
- `PUT /credits/replenishment`
- `POST /credits/emergency-spend-block`
- `POST /credits/global-emergency-spend-block`
- `POST /credits/spending-limits`
- `GET /credits/spending-limits`
- `POST /credits/checkout`
- `POST /credits/corrections`
- `GET /credits/owner-report`

All customer routes require an active authenticated user. Global emergency controls, global-provider limits, corrections and owner reports require administrator control.

## Zero markup and separation

Checkout metadata and purchase records carry `zeroMarkup: true`. Rate cards represent provider cost pass-through. The account API explicitly reports compute credits as non-transferable and non-withdrawable. The owner report aggregates compute credits separately from AI credits, includes processing-fee/tax totals as payment-cost transparency, and quantifies bounded residual exposure: negative clawback liability, active reserved exposure, unreconciled reservation count and unreconciled reserved exposure.

## Validation coverage

The focused test suite covers:

- account creation, explicit authorization and inactive commercial checkout
- exact zero-markup checkout metadata and no pre-webhook issuance
- verified payment issuance, duplicate webhook prevention, deterministic payment-provider idempotency keys and receipts
- webhook-before-checkout persistence race protection
- pending/failed payment behavior
- processor fee/tax/receipt transparency, including tax-exclusive credit verification
- partial refunds exactly once, including linked off-session automatic-replenishment charges
- dispute holds, won release, full and partial lost chargebacks and no membership pause
- payment-intent delayed automatic-replenishment confirmation
- payment-intent ownership-metadata mismatch and payment-linkage conflict denial
- exact checkout/payment amount/currency mismatch denial
- exact Stripe checkout-session/payment-intent linkage conflict denial across success, failure, refund and dispute events
- late payment failure/expiry after terminal issuance having no effect
- unauthorized, over-cap and emergency-blocked automatic-replenishment denial
- missing rate/global-limit fail-closed behavior
- exact atomic pre-provision reservation and provider identifier ordering
- exhausted credits before provider creation
- concurrent overspend prevention, duplicate same-session deduplication and duplicate provider-computer prevention
- missing active reservation denial even if session state claims authorization
- financial idempotency-key conflict rejection across purchases, reservations, usage and ledger entries
- customer/business/task/session/global-provider monthly and total spending limits
- customer/global emergency spending controls
- customer concurrency and maximum machine-specification restrictions
- delayed usage, over-reservation rejection, unused release and a new audited authorization cycle after reconciliation
- worker interruption expiry release
- orphan provider computer reconciliation-required blocking
- orphan recovery before provider-identifier persistence followed by independent termination
- fail-closed treatment when interrupted provisioning cannot disprove an orphan
- maximum-execution-duration enforcement through expired-reservation provider termination
- estimated-provider-usage fail-closed behavior
- independent delayed-metering recovery sweep
- low-balance notification
- out-of-order refund-before-completion accounting
- traceable compensating corrections
- database-level immutable ledger update/delete rejection
- owner-report separation, residual-exposure monitoring and non-admin denial

## Remaining blockers and non-claims

1. No real Stripe charge or live Stripe test-environment verification has occurred.
2. `COMPUTE_CREDIT_PURCHASES_ENABLED` remains false unless owner/commercial activation explicitly enables it.
3. Legal, accounting and payment-provider review is still required before commercial credit policies activate.
4. E2B live pricing, resource eligibility, usage metering and commercial embedded-use authorization remain unverified.
5. Live paid compute provisioning remains disabled by the centralized provider gateway.
6. Stripe balance-transaction fee retrieval depends on live provider data access; offline tests use contract-shaped payment-provider data.
7. Database immutability means customer financial ledger rows are not cascade-deleted; Phase 15-16 must define privacy retention/anonymization behavior explicitly.
8. Automatic replenishment currently selects the first saved card returned by Stripe rather than exposing a customer-selected payment-method identifier; production activation must not occur until that customer-facing selection/authorization design is reviewed.
9. Progressive in-flight provider metering, checkpoint-before-suspension and budget-approaching suspension cannot be truthfully verified until a provider exposes reliable live usage/state APIs; reservation caps, provider expiration and independent termination are the implemented offline-enforced bounds.
10. These controls reduce overspend and duplicate-charge risk but do not eliminate every possible infrastructure or payment-processing loss.


## Phase 18 financial remediation addendum

Partial Stripe refunds for purchases with nonzero tax evidence are not automatically converted into credit reversals when exact tax allocation is unavailable. They are recorded as payment evidence and the purchase enters `payment_review_required` rather than writing an imprecise immutable ledger entry. A full gross refund still reverses the full credit basis exactly. Untaxed partial refunds remain exact because gross and credit basis are identical. Commercial activation remains blocked pending legal/accounting/payment-provider review.
