# STARKS GLOBAL GROUP — PROJECT ASCENSION PHASE 10 IMPLEMENTATION REPORT

## 1. Implementation summary

Phase 10 implements controlled unified tool execution and governed future specialist-brain expansion on top of the existing ASH tool registry, ASH Control policy system, approval inbox, mission action journal, launch/connectors infrastructure, custom-integration revision binding and cognitive-foundation invocation controls.

The implementation does not create a duplicate tool registry, duplicate approval system, duplicate mission journal, duplicate orchestration system, direct provider pathway or uncontrolled self-replication mechanism.

The implementation provides:

- normalized machine-readable contracts for the complete existing ASH tool definition surface;
- stable tool identifiers, schema-versioned contract versions, input schema references, generic output verification contracts, permission classes, tenant/business scope declarations, side-effect classifications, destination declarations, credential-reference policy, resource estimates, approval requirements, idempotency posture, timeouts, retry posture, verification method and execution adapter classification;
- recursive declared input-schema validation for nested object/array shapes while preserving open-ended objects where the historical schema is intentionally open;
- trusted execution-scope validation before server-tool execution;
- business ownership and mission ownership/status/business-scope enforcement;
- ASH Control policy evaluation inside the unified execution sequence;
- exact approval binding to user, tenant, business, mission, step, tool, action kind, destination, canonical parameter hash, maximum authorized cost field, expiration, contract version and credential/integration revision evidence where applicable;
- approval expiration and material-parameter-change rejection;
- backend execution of approved unified server tools through the existing approval executor;
- direct ASH server-tool execution routed through the same unified executor instead of a separate model-to-tool privileged path;
- execution receipts, operational log events, parameter hashes, result serializability/size verification and secret-like output rejection;
- mission action-journal replay/idempotency preservation for non-read mission tools;
- launch connection-change recovery and uncertainty/reconciliation behavior preserved inside the unified pathway;
- controlled specialist-expansion proposal evaluation, overlap detection, isolated prototype scenarios, restrictive invocation authority and explicit registration gating;
- process-local HELIX visibility only for explicitly approved specialist implementations, with persistent startup registration still requiring reviewed source changes.

## 2. Exact changed source paths

Implementation paths:

- `artifacts/api-server/src/lib/unified-tool-execution/index.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/specialist-expansion.ts`
- `artifacts/api-server/src/lib/ash-agent/index.ts`
- `artifacts/api-server/src/lib/ash-agent/tools.ts`
- `artifacts/api-server/src/lib/approval-executor.ts`
- `artifacts/api-server/src/lib/launch/index.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/index.ts`

Validation path:

- `artifacts/api-server/src/__tests__/ascension-phase10-unified-tools.test.ts`

Documentation/ledger paths:

- `docs/engineering/ascension/phase10/ascension-unified-tools-ledger.json`
- `docs/engineering/ascension/phase10/phase10-implementation-report.md`

No migration files were added. No frontend runtime source was changed. No Replit workspace file was changed.

## 3. Architecture decisions

### 3.1 The existing ASH tool registry remains authoritative

Phase 10 does not duplicate tool definitions. `getUnifiedToolContract` derives normalized contracts from `ALL_TOOL_DEFS` and the existing tool metadata. The schema hash is embedded in the contract version, so a tool input-schema change produces a different contract version.

Because historical tools do not declare exact output schemas, Phase 10 uses a truthful generic output contract: results must be JSON-serializable, bounded in size and free of secret-like object fields. It does not fabricate exact output schemas that the underlying tools do not currently declare.

### 3.2 Server tools use one backend execution sequence

The direct ASH agent server-tool path now calls `executeUnifiedTool` after its existing model/tool selection and preflight logic. Approved server tools created through the agent are stored as `unified_tool` approvals and execute through `executeApprovedUnifiedTool` from the existing approval executor.

Workspace client tools still run in the user's workspace after explicit client-side mediation. Delegate specialist consultations still use their existing bounded specialist pathway. The unified backend executor intentionally rejects direct backend execution of client/delegate tools rather than pretending those distinct execution domains are server tools.

### 3.3 Existing policy and mission safety are preserved, not bypassed

The unified executor uses the existing `decide` policy engine, existing action-kind resolution, existing launch/custom-integration dynamic classification, existing mission action journal and existing provider adapters. It adds scope, schema, binding, receipt and verification controls around those systems.

Mission-scoped non-read tools retain action-journal keys based on the model-visible journal arguments while executing the exact schema-checked execution arguments. This preserves replay behavior for shadowed business-scoped integration actions.

### 3.4 Approval binding is exact and expiration-bound

Unified approvals carry an `approvalBinding` object with the trusted user, tenant, business, mission, step, tool, action kind, destination, canonical parameter hash, maximum authorized cost field, expiration, contract version and explicit statements that material parameter changes require new approval and broad natural-language approval is insufficient.

At execution time the approval must still match the approval row's user/business, canonical parameters and expiration. Custom integrations also recheck the integration definition/credential revision fingerprint. Launch actions recheck the connected-account credential fingerprint. If launch credentials changed, no provider side effect is attempted and the mission is returned to the connection-verification path.

### 3.5 Specialist expansion is isolated before registration

`runIsolatedSpecialistExpansionScenario` evaluates a supplied prototype through `invokeBrain` with no permissions, no external side effects, no destructive actions, no financial actions and no production actions. It does not register the prototype in the production registry and does not connect it to HELIX during evaluation.

`registerApprovedSpecialistBrain` is separate and requires an owner approval reference, distinct responsibilities/capabilities and passing isolated scenarios. Registration is process-local only. The HELIX orchestrator can see only implementations registered through that controlled process-local path; persistent startup registration still requires a reviewed source change. ASH has no tool or route in this phase that lets it register a new production brain by itself.

## 4. Existing functionality preserved

All prior cognitive registrations remain active. Cognitive initialization still reports:

- **25 brains**;
- **136 cognitive capabilities**;
- **430 declared extension points**.

Preserved systems include:

- all existing ASH tool definitions and tool names;
- existing ASH Control owner autonomy settings;
- existing approval inbox behavior and approval executor actions;
- existing mission replay, uncertainty, connection-verification and reconciliation semantics;
- existing launch connector credential verification and Stripe checkout behavior;
- existing custom-integration revision/credential binding;
- existing provider gateway and OpenRouter-only inference boundary;
- all prior HELIX brain implementations and extension hooks;
- all 25 startup brain registrations.

No endpoint, migration, frontend route, provider, deployment, Replit workspace, tool or prior brain behavior was removed or intentionally downgraded.

## 5. Actual execution evidence

Focused controlled validation established:

- every existing ASH tool definition has a normalized contract;
- contracts include trusted scope, business scope, credential policy, approval binding fields, idempotency posture, timeout, retry posture and verification method;
- unknown tools have no contract;
- a read execution completes through trusted scope and produces receipt, parameter hash, verification and operational-event evidence;
- undeclared top-level arguments are dropped before execution;
- foreign business scope is rejected with the existing non-enumerating `Business not found` behavior;
- mismatched trusted business scope is rejected;
- approval-required memory deletion creates a unified approval rather than executing immediately;
- approval binding records exact user, business, mission/tool/action/destination, canonical parameter hash, maximum authorized cost field and expiration;
- parameter tampering fails approval verification;
- approved execution deletes only the bound memory row;
- expired approval execution is rejected before deletion;
- an isolated specialist-expansion proposal is compared against the existing 25-brain registry;
- the isolated prototype passes two controlled scenarios through `invokeBrain` with restrictive authority;
- the isolated run is not production-registered, not HELIX-connected, not granted production privileges and not allowed self-replication;
- registration without an owner approval reference is rejected.

Compatibility validation also established that existing mission integration shadowing, approval execution, launch connection verification, changed-credential invalidation, re-verification, second approval and exactly-once provider receipt journaling still pass through the unified pathway.

## 6. Tests executed

The following validation was executed locally on the Phase 10 implementation source:

1. Focused isolated Phase 10 harness:
   - `sh /tmp/run-phase10-focused.sh`
   - creates a disposable SCRAM-authenticated PostgreSQL database, applies migrations, then runs `artifacts/api-server/src/__tests__/ascension-phase10-unified-tools.test.ts`.
2. Focused affected-surface harness:
   - Phase 10 plus ASH agent, mission service actions, mission action recovery, ASH control missions and custom integrations.
3. Focused genesis/connection harness:
   - Phase 10 plus `genesis-mission-connections.test.ts`.
4. Full isolated convergence harness:
   - `sh scripts/test-convergence-backend-isolated.sh`
   - initializes separate disposable SCRAM-authenticated ordinary and worker/TEI databases through the standard migration runner.
5. API typecheck:
   - `cd artifacts/api-server && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`
6. Workspace typecheck:
   - `node scripts/pnpm-shim.cjs run typecheck`
7. Web production build:
   - `cd artifacts/web && node ../../scripts/pnpm-shim.cjs run build`
8. Sanitized secret scan over implementation, validation, ledger and report paths:
   - `python scripts/security/scan_secrets.py --paths ...`
9. Whitespace diff validation:
   - `git diff --check`

## 7. Tests passed

Final controlled validation results on the implementation source:

- Focused Phase 10 suite: **4 passed / 0 failed**.
- Focused affected-surface suite: **75 passed / 0 failed** across six files.
- Focused Phase 10 + genesis/connection suite: **10 passed / 0 failed** across two files.
- Full isolated ordinary regression: **1,017 passed / 2 intentionally skipped / 0 failed** across 147 passed files and one skipped file.
- Worker/TEI convergence regression: **3 passed / 0 failed** across two files.
- Migration validation: 65/65 migration records verified in both disposable ordinary and worker/TEI databases before regression execution.
- API typecheck: passed.
- Workspace typecheck: passed.
- Web production build: passed.
- Sanitized implementation/report secret scan: passed; 11 files/directories scanned with zero unique findings.
- `git diff --check`: passed.

## 8. Tests failed

Zero tests failed in the final focused validation, affected-surface validation, full ordinary regression or worker/TEI convergence regression.

During implementation, one intermediate full-regression run exposed a launch connection-change recovery regression in the first unified approval prevalidation design. That defect was corrected before the final validation: credential mismatch now returns the mission to connection verification without attempting the provider side effect. The final genesis/connection suite and full regression pass.

## 9. Tests skipped and reasons

Two ordinary regression tests are expected to remain intentionally skipped because they require live external provider activation. They are not evidence of missing Phase 10 functionality. No test is intentionally skipped to hide a Phase 10 failure.

## 10. Security verification

Implemented and validated controls:

- positive trusted user scope required;
- tenant scope currently equals the owning user and mismatches are rejected;
- raw credential/password/secret/token-like argument keys are rejected recursively;
- input size and JSON serializability are enforced;
- recursive declared nested input-schema validation is enforced;
- business ownership is verified before scoped execution;
- mission ownership, executable status and business scope are verified;
- policy denial blocks execution before adapter invocation;
- approval-required actions do not execute before approval;
- exact canonical parameter hash and expiration are rechecked at approved execution time;
- custom-integration revision/credential fingerprints are rechecked;
- launch credential fingerprints are rechecked before provider invocation;
- changed launch credentials prevent provider execution and restore the connection-verification workflow;
- mission action uncertainty is not silently retried;
- tool results are size-bounded and secret-like output fields are suppressed/rejected;
- operational logs store parameter hashes rather than raw arguments;
- specialist expansion isolated authority denies external, destructive, financial and production actions;
- specialist expansion cannot request production privileges or self-replication under the schema;
- no live provider inference, paid provider use, credential use, deployment, financial transaction, public registration or external account mutation occurred.

## 11. Cost and performance evaluation

Phase 10 adds local schema validation, scope queries, policy evaluation, receipt construction and one operational log row per backend server-tool execution. It does not itself add a paid inference path, provider account or persistent infrastructure dependency.

Focused validation completed in seconds after migration; the full ordinary regression completed in approximately two minutes in the isolated harness. Additional database writes are bounded operational audit evidence. The timeout is enforced cooperatively and no automatic retry of uncertain side effects is introduced.

## 12. Frontend contract updates

No frontend runtime source or user-facing frontend contract was added in Phase 10. The unified contracts and execution receipts are currently backend contracts. A later backend-certification/frontend integration phase must expose authenticated API/websocket/frontend contracts before users are told a unified tool-inspection interface exists.

## 13. Remaining limitations

- Financial reservation is not fully active in the unified layer. The receipt explicitly reports `financialReservationActive:false`; inference/financial controls remain in the underlying governed subsystems.
- `maximumAuthorizedCostMicros` is bound when supplied, but most historical tools do not yet provide reliable total-cost estimates; unknown-cost integration work remains approval-gated rather than falsely capped.
- Timeout cancellation is cooperative because `Promise.race` cannot necessarily stop already-running underlying work.
- Tenant is represented by owning user id until a separate tenant model exists.
- Workspace client tools and delegate specialist consultations retain their existing controlled pathways rather than backend unified execution.
- Output verification is generic because historical tools do not declare exact output schemas.
- Direct unified execution currently supports server tools only.
- Specialist registration is process-local. Persistent startup registration and production use require reviewed source changes; the owner approval reference is not yet a dedicated cryptographically bound approval action type.
- Controlled specialist expansion does not yet include a persistent performance-monitoring loop for newly registered specialists.
- Full ASCENSION delivery, durable hours-long recovery, universal MCP execution, complete business lifecycle, frontend integration and commercial certification remain later-phase work.

## 14. Reviewed source checkpoint

Implementation checkpoint: `df0ac813` (`Implement ASCENSION phase 10 unified tool execution`). Final branch-head CI/review status remains externally authoritative before any merge decision.

Controlled review PR: pending at report-writing time. It must be created as the dependent top layer above Phase 09/PR #137 in GitHub stack #132 and must remain unmerged unless separately authorized.

This report must not be treated as merged, production-deployed, commercially certified or complete ASCENSION delivery.

## 15. Recovery instructions

To reproduce controlled validation from the reviewed checkpoint:

1. Check out the reviewed Phase 10 branch/commit.
2. Install workspace dependencies with the existing pnpm shim if needed.
3. Run `sh /tmp/run-phase10-focused.sh` for the focused isolated database validation.
4. Run `sh scripts/test-convergence-backend-isolated.sh` for full ordinary and worker/TEI regression.
5. Run the API typecheck command in section 6.
6. Inspect `docs/engineering/ascension/phase10/ascension-unified-tools-ledger.json` for machine-readable unified-tool and specialist-expansion evidence.

No production rollback is required because no deployment, migration, external account or live provider state was changed.
