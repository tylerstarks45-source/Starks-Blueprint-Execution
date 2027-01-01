# ASCENSION Final Phase G — Canonical HELIX Pathway Report

## Scope and preservation statement

Phase G preserves and strengthens the existing HELIX coordination architecture. It does **not** recreate HELIX, introduce a competing intelligence engine, activate all reserved extension seams, merge the ASCENSION stack, synchronize Replit, deploy production, activate paid external services, execute a live financial transaction, or guarantee business/financial outcomes.

The implementation composes the existing Executive Brain, canonical planning engine, specialist brain factories, validation evidence, mission runtime, HELIX hooks and Universal Intelligence/authorized execution planes. Controlled execution evidence remains controlled backend evidence only; no live production certification is claimed.

## Canonical cognitive execution pathway

The normal deterministic ASH conversation pathway now composes:

`objective -> executive coordination -> canonical task/project planning -> readiness validation -> verified lesson retrieval -> aggregate risk and approval evidence -> prioritized next task -> authorized downstream execution -> validated response context`

`artifacts/api-server/src/lib/executive-brain/index.ts` invokes `runPlanningEngine` after Executive project/goal/task resolution. The result is returned as `canonicalPlanning`, contributes the planning context note used by the ASH response loop, and selects the validated next task when available. The integration is fail-open only to preserve the existing conversation fallback if planning storage is unavailable; ordinary deterministic conversation mode does not add a model round trip.

`artifacts/api-server/src/lib/ash-missions/runner.ts` uses the same deterministic Executive scaffold when a persistent mission is planned. Canonical planning evidence is passed to the mission planner as bounded evidence, canonical task titles are used as a validated fallback when model output has no executable steps, and the mission log records the scaffolded project. Mission execution still uses authorized ASH tools as the execution plane; this report does not falsely claim that the prompt-based mission tool loop itself became a specialist brain.

`artifacts/api-server/src/lib/planning-engine` now supports deterministic decision and milestone modes. This prevents unnecessary model calls for bounded internal planning while preserving AI-assisted decisions as the default where the existing caller does not explicitly request deterministic planning.

## HELIX collaboration strengthening

`artifacts/api-server/src/lib/cognitive-foundation/helix-orchestrator.ts` now strengthens the existing bounded in-process mission orchestrator rather than replacing it:

- all 17 existing intelligence hooks are preserved and verified;
- dependency-aware execution waves remain bounded by existing task, dependency, duration and inference-cost limits;
- tasks can declare explicit dependency-scoped `evidenceInputs` mappings;
- upstream evidence is copied only into declared strict downstream input paths, with bounded scalar/array cardinality, character limits and prototype-path rejection;
- evidence mapping is fail-closed when a required source or target cannot be composed;
- dependents of failed/cancelled tasks are cancelled instead of executing unauthorized downstream work;
- cancellation is propagated before execution and while an invocation is in progress as far as bounded orchestration can enforce it;
- execution summaries record validation counts, output keys, artifact-reference counts and shared-evidence input counts;
- completed, failed and cancelled lifecycle evidence is aggregated through executable extension providers;
- final mission status treats cancellation as failure evidence rather than silently presenting the mission as successful;
- voting/majority proof and calibrated-confidence guarantees remain explicitly false.

Automatic transformation of arbitrary upstream evidence into arbitrary downstream input remains intentionally unsupported. The implemented seam requires explicit source/target mappings and dependency membership because unrestricted object merging would be unsafe for strict brain contracts and tenant isolation.

## Reserved extension-point disposition

The Phase 08 inventory contains 430 extension points. Seventeen required intelligence hooks were already executable. Phase G activates exactly three additional reserved lifecycle seams because they are genuinely required for reliability, cancellation propagation and reviewed learning retention:

| Extension point | Provider | Why required |
| --- | --- | --- |
| `execution-completed` | `self-improving-brain` | Completed mission evidence must expose reviewable learning candidates without auto-applying them. |
| `execution-failed` | `automation-execution-brain` | Failure evidence must require bounded recovery/reconciliation rather than blind retry. |
| `execution-cancelled` | `automation-execution-brain` | Cancellation evidence must prove dependent downstream work did not continue. |

The remaining reserved extensions were not activated merely to increase totals:

| Existing Phase 08 class | Count in original inventory | Phase G disposition |
| --- | ---: | --- |
| `CONSUMER_MISSING_OR_RESERVED` | 363 | Preserved reserved. No legitimate current consumer contract exists; registering empty or meaningless providers would create false capability evidence. |
| `EXISTING_CONSUMER_PROVIDER_NOT_REQUIRED_IN_PHASE08` | 31 | Preserved. Their declaring subsystems already own their direct lifecycle behavior; HELIX does not need duplicate consumers for normal brain coordination. |
| `OPTIONAL_TARGETED_ENHANCEMENT_NOT_REQUIRED_IN_PHASE08` | 18 | Preserved as targeted enhancement seams. The only lifecycle enhancement shown necessary by the canonical mission evidence gap was terminal execution completion/failure/cancellation. |
| `RESERVED_OR_OPTIONAL` | 1 | Preserved reserved/optional. |

These classes overlap conceptually with lifecycle/observability/governance labels in the source inventory, so the table uses the authoritative mutually exclusive implementation-status totals rather than inventing a second count. `execution-started` and per-step lifecycle hooks remain inactive because HELIX already records bounded task executions before invocation; duplicating start evidence would not improve the outcome evidence gap. Validation, security, resource accounting and business execution already have concrete subsystem controls outside these optional seams. Universal Intelligence capability acquisition uses the canonical workflow activated when capability discovery identifies a missing requirement; it does not require hundreds of unrelated reserved cognitive hooks.

## Focused executable evidence

The focused suite is `artifacts/api-server/src/__tests__/ascension-final-phaseg-helix-canonical-pathway.test.ts`. It validates:

1. preservation of all 17 intelligence hooks and activation of exactly the three required lifecycle hooks;
2. explicit upstream-evidence composition into a strict dependent decision-brain input;
3. dependency-cancellation propagation when upstream execution fails closed, including a forged victim-user input;
4. deterministic canonical planning in ordinary Executive Brain turns;
5. persistent mission planning through the same canonical Executive scaffold without recursive mission tools.

## Validation evidence

Final controlled validation is recorded in `phaseg-helix-canonical-pathway-ledger.json`. The final isolated backend regression, worker/TEI regression, migration verification, typechecks/builds/contracts, certification synchronization and controlled-diff secret scan must be read from that ledger as authoritative final evidence for this phase.

## Remaining limitations and boundaries

- Controlled execution evidence is not live production certification.
- Cancellation prevents dependent orchestration from proceeding and propagates the shared abort signal; an underlying brain invocation that ignores cancellation cannot be forcibly killed inside the existing in-process orchestrator.
- Prompt-based mission execution remains an authorized ASH-tool execution plane; explicit structured HELIX and Universal Intelligence workflows are the canonical specialist-brain execution pathway.
- Reserved extension seams not listed above remain inactive because no concrete current consumer contract justifies them.
- No merge, Replit synchronization, production deployment, credential change, paid external activation, live financial transaction, external ownership mutation, public registration or commercial launch occurred.
