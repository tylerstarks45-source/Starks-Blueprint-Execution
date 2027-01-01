# ASCENSION Final Phase I — Backend Contract Repair and Certification Report

## Scope and preservation statement

Phase I completes controlled backend contract repair and certification consolidation. It does **not** merge the ASCENSION stack, synchronize Replit, deploy production, change credentials, activate paid external services, execute financial transactions, mutate external ownership, publicly publish a real user asset, or claim live production certification.

All implementation is additive or compatibility-preserving. Existing Builder behavior, landing-page state compatibility, TITAN certification consumers, ASCENSION certification consumers, launch-hardening consumers, generated API contracts, ASH Live protocol behavior and compute viewport transport boundaries are preserved.

## Builder publishing contract reconciliation

The reported mismatch was genuine:

- `artifacts/web/src/pages/BuilderPage.jsx` already called `POST /api/landing-pages/{id}/publish`.
- `artifacts/api-server/src/routes/landing-pages.ts` had no concrete publish operation.
- `PATCH /api/landing-pages/{id}` could mutate `isPublished`, but that path did not provide an explicit governed publication contract, publication-state validation, publication audit metadata or truthful resource-accounting metadata.
- `artifacts/api-server/src/lib/publishing/index.ts` is the external channel/social publishing engine and is not the authoritative landing-page publication operation.

Phase I therefore implements the missing canonical operation rather than duplicating the unrelated external publishing engine.

## Governed landing-page publication

`artifacts/api-server/src/lib/landing-page-publishing/index.ts` now implements the canonical controlled publication-state transition used by:

- `POST /api/landing-pages/:id/publish`
- compatibility `PATCH /api/landing-pages/:id` when the request contains `isPublished`

The operation verifies authenticated active ownership, rejects cross-tenant access with the existing not-found boundary, requires non-empty page content before publication, row-locks the owned page inside the transaction, computes and persists the platform public URL, preserves `publishedAt` history across unpublication, writes a paired governed audit-trail entry in the same transaction as the state mutation, and treats repeated same-state publication calls as idempotent no-ops, including under concurrent duplicate requests.

The response carries an explicit publication contract:

- ownership verified;
- publication state validated;
- whether the state changed;
- the explicit authenticated owner request as the publication approval basis;
- automated or ASH publication remains separately governed;
- no external deployment occurred;
- zero inference operations and zero customer-attributable compute micros charged because publication uses existing stored HTML and the platform route.

Compatibility is preserved for existing controlled clients that publish or unpublish through `PATCH` with only `isPublished`. Mixed content-plus-publication `PATCH` requests remain compatible and are applied atomically through the same row-locked governed transition; content-only updates remain available through `PATCH` without `isPublished`.

Controlled tests use disposable test assets only. No real user asset is publicly published.

## API contract reconciliation

The final backend contract inventory was regenerated through the existing Phase 43 contract pipeline rather than manually editing endpoint counts. The originally reported 1,698 operations / 1,527 path entries were already superseded by additive ASCENSION and final-phase API growth: the authoritative pre-Phase-I baseline was 1,707 operations / 1,535 unique paths. The final controlled backend now records 1,708 operations / 1,536 unique paths after adding the missing concrete publish operation. The generator reports zero missing scanned operations and no stale operations removed, preserving compatibility while preventing undocumented endpoint drift.

Artifacts regenerated or refreshed:

- `lib/api-spec/openapi.yaml`
- `lib/api-client-react/src/generated/api.ts`
- `lib/api-client-react/src/generated/api.schemas.ts`
- `lib/api-zod/src/generated/api.ts`
- `lib/api-zod/src/generated/types/index.ts`
- `lib/api-zod/src/generated/types/postLandingPagesIdPublishContractBody.ts`
- `lib/api-zod/src/index.ts`
- `docs/engineering/titan/phase43-audit.json`
- `docs/engineering/titan/phase43-capability-map.json`
- `docs/engineering/titan/phase43-frontend-contracts.md`

Generated-client EOF normalization was reapplied after Orval generation so repository diffs and certification hashes remain deterministic across Windows and Linux checkouts.

## Realtime event contracts

Realtime contracts are now separately declared in `artifacts/api-server/src/lib/realtime-events.ts`:

1. `ash-live.websocket.v1` — authenticated ASH Live JSON messages on `/api/ash-live` using subprotocol `ash-live.v1`.
2. `compute.viewport-rfb.websocket.v1` — authenticated binary RFB viewport proxy transport with no provider stream URL or provider authentication material exposed.

`artifacts/api-server/src/lib/ash-live/protocol.ts` now exports `AshLiveServerMessage`, a discriminated server-event schema covering every ASH Live server event type. `LiveSession.send` validates every outbound event against that schema before transmission and refuses invalid contract events rather than emitting undocumented shapes.

The ASCENSION certification builder statically extracts all `.send("...")` server event types from `ash-live/server.ts` and verifies exact bidirectional agreement with the declared event inventory. It also preserves the existing cognitive telemetry and runtime job-event contracts. This distinguishes JSON control/event contracts from the separate binary RFB viewport transport.

## Unified certification profiles

`artifacts/api-server/src/lib/certification-framework` establishes versioned shared certification framework metadata with three compatibility profiles:

1. `titan-legacy-six-brain-certification` — preserves the legacy TITAN certification contract and administrative consumers in `lib/certification`.
2. `ascension-25-brain-controlled-backend` — preserves the current ASCENSION 25-brain controlled backend artifact builder and admin endpoint consumers in `lib/ascension-certification`.
3. `launch-readiness-hardening` — preserves launch-hardening remediation, verification, regression and readiness consumers in `lib/launch-hardening`.

The genuinely duplicated ratio calculation used by legacy dependency scoring and launch-hardening confidence scoring is unified in the shared `verificationFraction` primitive. Semantically distinct dependency checks, readiness ladders, hardening remediation logic, ASCENSION structural certification and historical evidence are intentionally not merged or weakened.

## Complete controlled backend certification

`buildAscensionBackendCertification` now includes an explicit `requiredCoverage` matrix. All 30 required coverage rows are satisfied in controlled backend scope, covering:

- all 25 brains and required cognitive capabilities;
- Universal Intelligence, autonomous capability creation and cross-mission learning;
- HELIX coordination and OpenRouter exclusivity;
- strict NEXUS accounting, OMEGA execution/recovery and durable runtime;
- ADAPT, MCP and computer/browser operations;
- business lifecycle, multi-business isolation and all ten NEXUS business capabilities;
- financial intelligence, commerce, creative workflows, marketing workflows and SGG Exchange;
- device contracts, Builder contracts and the repaired Builder publication contract;
- authentication/security, canonical capability ownership and duplicate-prevention controls;
- frontend integration contracts, realtime event contracts and unified certification profiles.

The artifact remains controlled backend certification only. It is not live production certification and does not certify external paid providers, production deployment, commercial launch or real customer outcomes.

## Focused executable evidence

The focused suite is `artifacts/api-server/src/__tests__/ascension-final-phasei-backend-contracts.test.ts`. It validates:

1. governed publication ownership, content validation, cross-tenant rejection, audit evidence, idempotency, unpublish/republish behavior, compatibility `PATCH` publication and atomic mixed content-plus-publication updates;
2. declared realtime contracts, exact ASH Live event inventory alignment and versioned certification profiles;
3. presence and satisfaction of the explicit complete-backend certification coverage matrix.

The existing `ash-live.test.ts` suite exercises live authenticated WebSocket behavior after schema enforcement, including ready/snapshot payloads, turn events, speech payloads, mission progress and realtime session behavior.

## Validation evidence

Final controlled validation is recorded in `phasei-backend-contracts-certification-ledger.json`: focused Phase I plus Phase 24 contract tests passed 6/6; the final isolated backend regression passed 1,117 tests with 2 intentional external-provider skips and 0 failures across 168 passed and 1 intentionally skipped test files; worker/TEI regression passed 3/3; 71/71 migrations applied and verified in two disposable databases; API typecheck, root production build, Phase 43 contract verification, generated-client verification, two-generation certification determinism and the controlled-diff secret scan passed with zero findings.

## Remaining limitations and boundaries

- Controlled certification is not live production certification.
- Publication changes platform visibility for the owned page only; it is not external deployment and does not use paid external infrastructure.
- ASH or automated publication still requires separate governed authorization and must not bypass explicit owner controls.
- No merge, Replit synchronization, production deployment, credential change, paid external activation, live financial transaction, external ownership mutation, public registration or commercial launch occurred.
