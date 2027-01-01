# ASCENSION Final Phase C — Strict Prepaid NEXUS Accounting Report

## 1. Scope and authority

This report records controlled backend implementation of ASCENSION Final Phase C. The phase places customer-attributable OpenRouter inference and supported media generation behind strict prepaid NEXUS compute authorization, adds reversible legacy-balance compatibility evidence, and introduces bounded platform-funded inference accounting for platform-owned work.

Phase C is backend-only controlled implementation. It does not merge the ASCENSION stack, synchronize Replit, deploy production, rotate credentials, activate paid providers, execute a live financial transaction, enable commercial credit purchases, or publicly launch the platform.

## 2. Authoritative accounting sequence

The centralized OpenRouter execution path now performs the required sequence before billable customer execution:

1. authenticated owning user identity is already established by the caller and is required for customer inference;
2. tenant/business ownership is validated when business attribution is supplied;
3. a bounded maximum operation cost is determined from the operation/NEXUS authority, route estimate and conservative input sizing;
4. exact available prepaid NEXUS micros are checked;
5. funds are atomically reserved inside the compute-credit ledger transaction;
6. the reservation is bound to provider, resource kind, operation key, task key and idempotency identity;
7. execution is authorized only after reservation;
8. execution start is recorded before the provider call;
9. provider-reported usage/cost is tracked;
10. the reservation is settled exactly or marked for reconciliation;
11. unused reservation value is released;
12. immutable compute-ledger entries preserve reservation, usage and release evidence.

Exact integer micro accounting remains authoritative: **1 compute credit = 1 USD = 1,000,000 micros**. No markup is added. SGG does not profit from customer compute usage or credit top-ups; subscription revenue remains the commercial profit mechanism.

## 3. Strict inference migration

`artifacts/api-server/src/lib/openrouter.ts` now defaults authenticated customer inference to strict NEXUS accounting. The prior production legacy post hoc deduction path was removed from the centralized gateway. Compatibility callers do not bypass strict enforcement merely because they use legacy helper functions or legacy credit balances.

Controlled test-only zero-cost catalog entries remain non-production fixtures. Ordinary mocked controlled tests do not create immutable customer financial evidence unless they explicitly opt in with `enforceStrictAccountingInControlledTest`; dedicated strict accounting tests exercise the full lifecycle. Production behavior remains strict by default.

Input sizing is conservative: UTF-8 bytes are used as an upper-bound proxy for tokenizer input units when exact provider tokenization is unavailable. This may over-reserve before settlement but cannot intentionally under-reserve ordinary prompt content; settlement releases unused exact micros.

## 4. Direct caller reconciliation

The previously identified direct `complete`/`streamCompletion` production call-site inventory was reconciled structurally rather than by editing each caller into a separate billing implementation. All production inference continues to enter the same centralized gateway functions; that gateway is now the single strict accounting boundary. Direct callers therefore inherit authentication, tenant/business validation, bounded cost authority, reservation, execution-start, settlement and reconciliation behavior without duplicating accounting logic across dozens of call sites. Production calls without either customer attribution or explicit bounded platform funding fail closed before provider execution.

## 5. Legacy compatibility migration

`ensureLegacyComputeCompatibility` performs a reversible-in-design compatibility bridge:

- original legacy monthly and wallet balances remain stored unchanged as historical evidence;
- converted value is represented once in exact NEXUS micros;
- legacy compatibility state tracks monthly-cycle and wallet conversion checkpoints;
- conversion is idempotent and transactionally locked per user;
- the documented non-promotional base rate is used: **50 legacy credits = 1 USD**, therefore **1 legacy credit = 0.02 USD = 20,000 micros**;
- converted legacy value cannot be spent both as legacy credits and as NEXUS micros;
- later legitimate monthly grants are converted only within their new grant cycle.

No balance reset, overwrite or silent loss is performed. Because original balances remain intact and conversion evidence is explicit, the migration can be operationally reconciled or reversed through reviewed correction evidence rather than destructive mutation.

## 6. Media strict accounting

Transcription, speech and image generation now use the same strict customer authority as inference when user-attributed. Media operations:

- require authenticated user attribution for customer execution;
- validate owned business attribution when supplied;
- atomically reserve bounded exact micros before provider execution;
- bind reservations to media kind, provider, operation identity and idempotency keys;
- record execution start;
- settle exact deterministic model-rate/provider cost evidence or mark uncertainty;
- release unused reservation value;
- reject unfunded media before provider execution.

No media helper bypasses the centralized OpenRouter provider pathway.

## 7. Platform-funded inference

Production inference without customer attribution must now declare explicit platform funding. Durable `platform_funding_budgets` and `platform_funding_operations` tables record:

- bounded exact micro budget limits;
- authorization references;
- atomic operation reservations;
- consumed/released micros;
- settled, rejected or reconciliation-required outcomes.

The self-healing research loop now carries explicit bounded platform funding instead of anonymously consuming inference. Platform funding is separate from customer prepaid compute and cannot draw down customer balances. Migration `0068` also seeds finite global provider exposure ceilings as safety controls; customer execution remains constrained first by exact customer prepaid balances.

## 8. Non-AI and attributable-resource boundaries

Cloud-computer sessions and durable metered worker operations continue to use the NEXUS compute reservation/ledger substrate established in Phase 20. Supported media now uses that same authority. Non-AI business provider execution remains governed by provider contracts plus ADAPT's independent exact-micro financial policy and immutable business financial entries where cost-bearing operations are executed through the canonical ADAPT authority.

In-process controlled browser automation is not externally billable provider execution in the current implementation. Phase C does not fabricate a customer provider cost for internal server CPU/browser time. It remains bounded by session TTL, maximum step counts, ownership, intervention and navigation controls; any future externally metered browser/computer provider must be wired through strict NEXUS or an explicit independent financial authorization before use.

## 9. Duplicate execution, retries, cancellation and uncertainty

Strict operation reservations are idempotency-bound. Repeating an unresolved or finalized operation is rejected instead of blindly duplicating provider execution. Provider 5xx/timeouts, interrupted streams, missing cost evidence and cancellations with uncertain provider outcome become `reconciliation_required`; they are not assumed non-billable. Additional customer spending by the affected user is blocked until unresolved usage is reconciled. Manual reconciliation remains exact-once and evidence-bound.

A controlled concurrency acceptance test verifies that simultaneous inference attempts cannot overspend the prepaid account. Cancellation/reconciliation coverage remains in the focused Phase C and Phase 20 suites.

## 10. Registry and certification updates

- Canonical capability seed inventory increased from 465 to 466 rows with `shared-infrastructure:compute:strict-prepaid-nexus-enforcement`.
- Phase 24 certification now includes strict compute/media implementation and acceptance evidence under `nexus-compute-accounting`.
- Migration count increased from 68/68 to **70/70** in two disposable databases.
- API operation count remains 1,702 operations / 1,531 path entries because Phase C changes backend authority behavior and does not add public operations.

## 11. Validation evidence

Final validation after remediation of review/regression findings:

- Focused Phase C strict accounting suite: **8/8 passed**.
- Full isolated backend regression: **1,091 passed / 2 intentional external-provider skips / 0 failed** across 163 passed files and one skipped file.
- Worker/TEI validation: **3/3 passed**.
- Migration validation: **70/70 migration records verified in two disposable PostgreSQL databases**.
- Root TypeScript project references and API no-emit typecheck: passed.
- API production build: passed inside the isolated harness.
- Web production build and static prerender: passed with 19 prerendered route files; API-data-dependent detail pages were skipped because no local API server was running.
- Generated React/Zod client regeneration and library typecheck through `@workspace/api-spec run codegen`: passed with 714 generated export-collision preferences resolved and no generated-client diff.
- Changed-file secret scan: **33 files scanned, zero actionable findings**; scanner-reported credential-shaped synthetic test fixtures were confirmed false positives.
- `git diff --check`: passed.

## 12. Acceptance mapping

- Insufficient balance blocks provider execution: demonstrated for inference and speech media.
- Concurrent requests cannot overspend: demonstrated with four simultaneous bounded reservations.
- Customer inference paths require strict authorization: centralized gateway default strict behavior verified.
- Media paths use the same accounting authority: speech strict test and media regression evidence.
- Retries do not create duplicate charges: operation/idempotency exact-once evidence in Phase 20 and Phase C.
- Cancellation reconciles actual usage: interrupted-stream uncertainty evidence.
- Provider uncertainty is handled safely: user-scoped reconciliation blocking and exact-once manual resolution evidence.
- Tenant/business attribution remains isolated: cross-tenant business attribution rejected before provider execution.
- Historical balances remain preserved: original legacy balances remain unchanged while conversion state/ledger evidence is written.
- No unauthorized auto-recharge occurs: unfunded execution rejects before provider execution and does not invoke replenishment.

## 13. Remaining limitations

1. Controlled mocked provider evidence is not live production certification and no live financial transaction occurred.
2. Legacy migration is compatibility-preserving and correction-reversible; it is not a destructive one-click database rollback.
3. Exact browser/server CPU cost is not fabricated because current controlled browser execution is internal rather than an externally metered provider.
4. Paid non-AI provider outcomes still depend on provider receipts; ADAPT financial entries govern authorization/evidence, but cannot make an ambiguous external side effect exactly-once.
5. Platform funding governance is backend/durable evidence in this phase; owner-facing administration polish remains later platform-integration work.
