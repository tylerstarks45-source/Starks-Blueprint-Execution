# STARKS GLOBAL GROUP — PROJECT ASCENSION PHASE 20 IMPLEMENTATION REPORT

## 1. Implementation summary

Phase 20 completes the missing centralized NEXUS compute-accounting layer for non-session operations while preserving the existing centralized provider-account architecture and the pre-existing compute desktop/session economy. The repository already had immutable exact-micro ledger entries, compute-credit purchases, session reservations, spending scopes, manual reconciliation, owner-adjustment records, transparent balances and fail-closed reconciliation behavior. It did not have a general atomic reserve/start/finalize lifecycle for model inference, worker execution and other attributable non-session operations, and model inference still used the legacy AI-credit deduction path rather than NEXUS exact compute accounting.

The implementation provides:

- generic exact-micro operation reservations in the existing compute-credit ledger, with no duplicate wallet, ledger or database;
- atomic reservation authorization under existing customer, business, task/mission, global-provider and monthly provider spending controls;
- fail-closed unresolved user/provider reconciliation checks before any additional paid operation reservation;
- explicit operation execution start markers that make duplicate execution fail closed instead of silently repeating billable work;
- exact operation finalization for authoritative metered cost, non-billable provider rejection and uncertain billing;
- idempotent finalization replay and rejection of conflicting finalization evidence;
- authoritative late provider evidence resolution for operations previously marked uncertain, while preserving the original uncertainty evidence in immutable metadata;
- usage-above-reservation fail-closed reconciliation rather than customer overcharge;
- expiration handling for generic operations: unstarted reservations release as non-billable, while started operations become uncertain;
- owner-verified manual reconciliation for non-session operations only when final provider billing or termination evidence is explicitly supplied;
- strict NEXUS accounting for centralized OpenRouter inference, including exact ceiling conversion from provider USD cost to integer micros, with legacy AI-credit deduction disabled for strict NEXUS requests;
- strict inference billing controls in the unified cognitive inference authority contract, requiring explicit financial execution authority;
- controlled concurrent worker-operation execution through the existing durable runtime queue and Infrastructure and Compute Brain;
- task/mission budgets represented by existing task-scoped compute spending limits rather than a second budget system;
- transparent user-facing compute usage records through an authenticated REST contract;
- focused acceptance evidence for concurrent spending attempts, interrupted streams, provider failures, uncertain billing, late provider evidence and duplicate reconciliation/finalization events.

No real payment, provider billing activation, automatic recharge, direct inference provider, external account change or production deployment was added.

## 2. Exact changed source paths

Implementation paths:

- `artifacts/api-server/src/lib/cognitive-foundation/contracts.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/engineering-brain-implementations.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/register-engineering-brains.ts`
- `artifacts/api-server/src/lib/compute/credits.ts`
- `artifacts/api-server/src/lib/compute/nexus-metered-operation.ts`
- `artifacts/api-server/src/lib/openrouter.ts`
- `artifacts/api-server/src/lib/runtime/jobs.ts`
- `artifacts/api-server/src/lib/runtime/worker.ts`
- `artifacts/api-server/src/routes/compute-credits.ts`

Validation path:

- `artifacts/api-server/src/__tests__/ascension-phase20-nexus.test.ts`

Generated/contract paths:

- `lib/api-spec/openapi.yaml`
- `lib/api-client-react/src/generated/api.ts`
- `lib/api-zod/src/generated/api.ts`
- `docs/engineering/titan/phase43-audit.json`
- `docs/engineering/titan/phase43-capability-map.json`
- `docs/engineering/titan/phase43-frontend-contracts.md`

Documentation/ledger paths:

- `docs/engineering/ascension/phase20/ascension-nexus-ledger.json`
- `docs/engineering/ascension/phase20/phase20-implementation-report.md`

No database migration or frontend runtime page was changed. No Replit workspace file was changed.

## 3. Architecture decisions

### 3.1 The existing compute ledger remains the only financial authority

Generic operations reuse `compute_credit_accounts`, `compute_credit_reservations`, `compute_usage_records`, `compute_credit_ledger_entries` and `compute_spending_limits`. Nullable `computeSessionDbId` support already present in those tables is used for non-session operations. No second compute wallet, ledger, budget database or payment flow was introduced.

### 3.2 Reservation, execution start and finalization are separate state transitions

A reservation authorizes maximum spend but does not imply provider execution. `beginComputeOperationExecution` records that a billable operation started and blocks duplicate starts. `finalizeComputeOperationReservation` separately records authoritative metered cost, non-billable rejection or uncertainty. This separation prevents a duplicate caller from treating an active operation as if it had never reached a provider.

### 3.3 Uncertain billing fails closed and is not silently retried

Provider 5xx responses, interrupted streams, missing final cost evidence and started-but-expired operations are uncertain. They create `reconciliation_required` state without fabricating cost. Additional paid operations for the same user/provider fail closed until authoritative evidence resolves the uncertainty. This is not exactly-once provider execution and does not claim that provider side effects are impossible.

### 3.4 Late authoritative evidence may resolve prior uncertainty exactly once

A reconciliation state caused by uncertain evidence is not a permanent dead end. If later final provider evidence proves the operation was non-billable or supplies exact metered cost, finalization can settle the reservation once. Conflicting non-uncertain finalizations remain hard idempotency conflicts, and same-key/same-outcome replay remains deduplicated.

### 3.5 Strict inference uses NEXUS exact compute credits instead of legacy deduction

Strict NEXUS inference reserves maximum authorized cost before provider execution, marks provider execution start, settles exact authoritative cost, releases unused reservation and does not call the legacy AI-credit spend/deduction path. Provider USD cost is converted with exact fixed-decimal ceiling arithmetic to integer micros; float multiplication is not used for ledger conversion.

### 3.6 Unified cognitive inference requires explicit financial authority for strict compute billing

`executionAuthority` now carries optional `nexusBillingMode`, `nexusOperationKey` and `nexusTaskKey`. Strict unified inference is rejected unless `financialActionsAllowed:true` is explicitly present in the authority envelope. Legacy behavior remains unchanged when strict mode is not requested.

### 3.7 Mission budgets use existing task spending scopes

A controlled mission budget is an active task-scoped `compute_spending_limits` row with `window:"total"`. Per-operation maximum cost is enforced through each reservation. Existing customer, business, task, provider and monthly global-provider controls all remain active.

### 3.8 Controlled worker operations use the existing durable runtime, not another scheduler

The Infrastructure and Compute Brain can enqueue controlled `nexus_metered_operation` jobs through the existing durable runtime job substrate. Worker execution uses existing ownership validation, claiming, leases, timeouts, checkpoints and settlement. The operation harness is synthetic and bounded; it validates accounting and concurrency without external providers.

## 4. Existing functionality preserved

The initialized cognitive inventory remains **25 brains** and **430 extension points**; the Infrastructure and Compute Brain capability inventory expands from 139 to **142 registered capabilities**. Existing functionality preserved includes:

- immutable exact-micro compute ledger and account arithmetic;
- prepaid tenant-isolated compute credits and at-cost/zero-markup posture;
- compute desktop/session reservation, metering, reconciliation, refunds/disputes, adjustments and emergency blocks;
- existing customer/business/task/global-provider spending scopes;
- existing no-automatic-recharge posture;
- centralized OpenRouter routing, fallback, circuit breaker, cancellation, rate-limit recovery, usage logging, budget controls and structured-output handling;
- legacy inference credit behavior for non-strict requests;
- durable runtime queue ownership validation, frozen business context, claiming, leases, heartbeats, retries, cancellation and settlement;
- the Infrastructure and Compute Brain's pre-existing controlled reconciliation operation;
- all Phase 02–19 cognitive, business, multi-business, computer/browser, MCP, ADAPT, APEX, durable-runtime and OMEGA functionality.

## 5. Actual execution evidence

Focused controlled execution demonstrates:

1. Strict OpenRouter inference settles exact provider cost `0.00001234` as exactly **13 micros**, releases **99,987 micros** from a **100,000-micro** reservation, creates one usage record and does not legacy-double-charge.
2. Unified cognitive inference carries strict NEXUS billing authority through the shared contract, requires explicit financial authority and settles exact compute usage.
3. An underfunded strict inference request is rejected before any provider `fetch` and creates no reservation.
4. A duplicate strict inference operation cannot execute again; the original settled reservation cannot be released or finalized by the duplicate.
5. A provider 5xx becomes `reconciliation_required`, blocks later paid inference before provider execution, and owner-verified final billing resolves it exactly once.
6. An interrupted strict stream becomes uncertain with no fabricated usage/cost row, and a transport failure after provider execution begins is also marked uncertain.
7. Four concurrent 40,000-micro reservation attempts against a 100,000-micro balance produce exactly two authorized reservations and two insufficient-credit rejections, with no overspend.
8. Authoritative late provider evidence resolves a prior uncertain operation exactly once into 5,000 micros billed and 45,000 micros released.
9. Four controlled worker operations execute concurrently through the Infrastructure and Compute Brain and durable runtime. Exact accounting is invariant across usage rows, usage ledger entries and consumed reservations.
10. A non-billable controlled worker rejection bills zero and releases its full reservation.
11. Metered settlement without execution-start evidence is rejected without consuming or releasing the reservation.
12. Finalization replay deduplicates without duplicate usage rows or ledger mutations.

## 6. Tests executed

Validation commands:

1. Focused harness covering `ascension-phase20-nexus.test.ts`, using disposable SCRAM-authenticated PostgreSQL databases.
2. Full isolated backend convergence harness: `sh scripts/test-convergence-backend-isolated.sh`.
3. API TypeScript typecheck: `cd artifacts/api-server && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`.
4. Workspace/library TypeScript typecheck through generated client codegen.
5. Web production build.
6. Phase 43 contract-map regeneration and structural verification.
7. Generated OpenAPI/React/Zod client regeneration and library typecheck through `lib/api-spec` codegen.
8. Sanitized secret scan of changed implementation/test/contract files.
9. `git diff --check` whitespace validation.
10. Machine-readable ledger JSON validation.

## 7. Tests passed, failed and skipped

Final controlled validation results:

- Focused Phase 20 harness: **12 passed / 0 failed / 0 skipped across 1 passed file**.
- Focused harness migration validation: **67/67 migration records verified in both disposable SCRAM-authenticated PostgreSQL databases**.
- Worker/TEI convergence regression in the focused harness: **3 passed / 0 failed / 0 skipped across 2 passed files**.
- Full isolated ordinary regression: **1,056 passed / 2 intentionally skipped / 0 failed across 156 passed files and one skipped file**.
- Full-harness worker/TEI convergence regression: **3 passed / 0 failed / 0 skipped across 2 passed files**.
- Full harness migration validation: **67/67 migration records verified in both disposable SCRAM-authenticated PostgreSQL databases**.
- API TypeScript typecheck: passed.
- Workspace/library TypeScript typecheck: passed through generated client codegen.
- Web production build and prerender: passed.
- API production build, including `dist/worker-index.mjs`: passed inside focused and full harnesses.
- Phase 43 structural contract verification: passed with **1,695 operations**, **1,524 path entries**, and zero missing scanned operations.
- Machine-readable ledger JSON validation: passed.
- Sanitized secret scan: passed with zero findings across 15 scanned implementation/test/contract/documentation inputs.
- `git diff --check`: passed.

The two ordinary-suite skips are pre-existing intentional external-provider skips unrelated to Phase 20. No final validation failure remains.

## 8. Security verification

Security controls implemented or preserved:

- exact safe-integer positive micro validation;
- atomic balance/reservation mutations inside PostgreSQL transactions with consistent user/provider/global-control locking;
- unresolved user/provider reconciliation blocks additional paid operations;
- global-provider fail-closed behavior requires an active monthly provider cap;
- execution can start only while the reservation is active;
- metered settlement requires recorded execution-start evidence;
- duplicate or finalized execution cannot be restarted;
- non-billable rejection releases the full reservation;
- missing or invalid final cost evidence cannot fabricate usage;
- provider cost above the customer reservation fails closed into reconciliation rather than overcharging;
- manual non-session resolution requires explicit owner-verified final provider billing or termination evidence;
- strict unified inference requires explicit financial execution authority;
- strict cognitive contracts use server-side trusted identity and fail closed on unsupported modalities/side effects;
- controlled NEXUS missions require `confirmSandboxOperations:true` and strict bounded schemas;
- controlled worker payloads must match authoritative runtime job user/business scope;
- payload fingerprints and durable idempotency reject conflicting replay;
- no real payment, live provider billing, automatic recharge, external account, production deployment or direct provider inference path was activated;
- no credential, token or provider secret is logged or committed.

## 9. Cost and performance evaluation

Controlled acceptance cost is synthetic and bounded:

- controlled worker-operation durations are capped at 250 ms per operation;
- controlled mission size is capped at 12 operations and concurrency at 8;
- the focused concurrent brain mission uses four operations with maximum concurrency four;
- metered controlled mission usage totals exactly **60,003 micros** across three metered operations, with one non-billable operation releasing its full reservation;
- strict inference acceptance uses tiny synthetic provider costs, with exact rounding validated at one micro and thirteen micros;
- no paid provider usage, payment processing, advertising or external account cost was incurred.

Performance posture:

- operation reservation and finalization use short PostgreSQL transactions and existing indexes/idempotency keys;
- concurrent worker jobs reuse the durable runtime rather than adding a scheduler;
- transparent usage listing is limited to the 100 most recent usage records for the authenticated user;
- production multi-machine worker scaling was not deployed or measured in this phase.

## 10. Frontend contract updates

One authenticated backend endpoint was added:

- `GET /compute/credits/usage`

The endpoint returns the authenticated user's latest exact-micro compute usage records with explicit `exactMicroAccounting:true` and `zeroMarkup:true` metadata. Generated React-query and Zod clients include `getComputeCreditsUsageContract` / `useGetComputeCreditsUsageContract` through the existing OpenAPI/orval pipeline.

No frontend runtime page or visual control was added in this phase. The generated contract is backend-complete and available for the later Builder/frontend integration phase rather than decorative.

## 11. Remaining limitations

- Real payments and real provider billing remain inactive and require separate authorization.
- Exactly-once external provider execution is not claimed. The implementation prevents known duplicate execution and fails closed on uncertainty, but external provider side effects can never be proven impossible from the client side.
- Strict NEXUS inference accounting is implemented in the centralized OpenRouter gateway and unified cognitive authority contract; every future inference caller must opt into strict mode or be migrated in later integration work. Legacy behavior remains for non-strict requests to preserve compatibility.
- Existing computer desktop/session accounting remains pre-existing and was not replaced; generic non-session resource kinds are now supported by the ledger, but real media-generation or additional worker/provider integrations beyond controlled synthetic execution remain future integration work.
- Transparent usage reporting currently exposes recent usage records but not a dedicated paginated reconciliation dashboard or frontend screen.
- Uncertain provider outcomes require authoritative evidence or owner-verified manual resolution; automatic reconciliation of uncertain external billing is intentionally not claimed.
- No owner-facing frontend runtime page was added.
- Production deployment, public registration, live commercial operation, paid advertising and external financial transactions remain prohibited and unimplemented.

## 12. Reviewed source checkpoint

Validated implementation checkpoint:

- commit: `09f182ff55e3d774a35932ed0d1fa728f9dc60b7`
- tree: `811fb10170d8f269199ff59e6147c03b35c2ee8e`
- branch: `devin/1798738764-ascension-phase20-nexus`

The validation evidence above was produced from the final working-tree source represented by that implementation checkpoint once committed. A later commit may update only this checkpoint record; it does not alter validated runtime implementation behavior.

## 13. Recovery instructions

1. Do not delete compute ledger entries, reservations, usage records, runtime jobs or reconciliation metadata after interruption.
2. Re-run an operation with the same operation key and idempotency key only when retrying the same logical operation. Conflicting reuse correctly fails closed.
3. If an operation is `reconciliation_required`, obtain authoritative provider billing or termination evidence before resolving it. Do not fabricate usage cost.
4. Use exact manual-resolution replay only with the same idempotency key, amount and evidence reference; otherwise use a new key for genuinely new evidence.
5. If a worker process is interrupted, allow the durable runtime lease/recovery substrate to recover the job. Operation finalization idempotency prevents duplicate usage/ledger mutations for the same final evidence.
6. If a reservation expires before execution starts, the sweep releases it as non-billable. If it expires after execution starts, treat it as uncertain and reconcile with evidence.
7. Never manually mutate ledger rows. Use refund, adjustment or owner-verified reconciliation workflows so immutable accounting evidence remains consistent.
