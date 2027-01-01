# ASCENSION Final Phase F — Brain Completion Report

## Scope and preservation statement

Phase F strengthens the existing 25-brain cognitive architecture. It does **not** recreate the brains, introduce a competing intelligence engine, replace HELIX, replace APEX, create a new inference gateway, merge the ASCENSION stack, synchronize Replit, deploy production, activate paid external services, execute a live financial transaction, or guarantee business/financial outcomes.

The implementation preserves the existing brain inventory and composes existing executive, planning, validation, research, memory, learning, approval, durable-execution, integration, factory, runtime, OMEGA and NEXUS systems. Controlled mocked/test adapters remain controlled evidence only; no live production certification is claimed.

## Exact reconciliation inventory outcome

The Phase 24 certification inventory had 146 cognitive capabilities: 128 implemented, 3 partial, 14 target and 1 deferred. After the Phase F implementation and inspection:

| Status | Count | Result |
| --- | ---: | --- |
| Implemented | 145 | Complete in controlled backend scope |
| Partial | 0 | None remain |
| Target | 0 | None remain |
| Deferred | 1 | `executive-brain:tool-coordination` remains intentionally deferred |

The deferred capability was not falsely marked complete. Concrete tool selection and execution remain owned by the canonical downstream execution planes. Adding a separate Executive Brain tool-arbitration layer would duplicate authority rather than complete a missing dependency; changing that scope requires explicit owner approval.

## Implemented completions

### Executive coordination

The existing executive backing systems were inspected rather than recreated. The registry now reflects the operational systems already present and the small completion added in this phase:

- Execution Risk and Planning aggregate-risk evidence are surfaced before execution.
- Authority Resolution and structural approval state are surfaced for planned work.
- Approved/active plans are connected to execution records through the existing execution integration.
- Planning adaptation and durable execution recovery provide bounded retry, blocking and escalation evidence.
- Opportunity Discovery output now explicitly labels high-impact directions as candidate goal directions while preserving the boundary that no goal is created automatically.
- Executive reflection cases and retrospective quality summaries remain the self-review coordination mechanism.

### Planning and validation coordination

`artifacts/api-server/src/lib/planning-engine/index.ts` now implements executable coordination evidence rather than advisory-only text:

- Project lesson memory and privacy-preserving platform lessons are consulted before execution decisions.
- Lesson evidence is secret-pattern-redacted before entering centralized inference prompts.
- Validation signals, deterministic risk categories and decision risks are reconciled into one aggregate risk object.
- Decision/risk escalation creates or reuses a structural pending approval when a linked business approval scope exists, blocks the task while approval is pending, recognizes an already approved task approval, and avoids duplicate pending approval creation in ordinary repeated planning cycles.
- Cross-project coordination evaluates other active owner-scoped projects using bounded aggregate counts only; it does not read or expose other tenants' data and does not copy task content across businesses.
- The context note carries verified lessons, aggregate risk, approval escalation and cross-project coordination into downstream execution evidence.

`artifacts/api-server/src/lib/planning-engine/validation-engine/rules/ambiguity-rule.ts` adds AI-assisted ambiguous requirement resolution. The deterministic gate runs first and only explicit vague formulations enter the centralized OpenRouter pathway. AI failure falls back to deterministic clarification rather than fabricating certainty. Canonical validation-brain invocation now permits exactly one bounded inference request for this rule, with the owning user passed into the centralized inference accounting scope.

### Governed memory and knowledge lifecycle

Long-term memory and project memory writes now use the governed audit pathway with owner attribution and append-only create/update evidence. Together with the already governed business/knowledge write paths, all four persisted memory layers covered by the reconciliation inventory now have governance-compliant write evidence.

`artifacts/api-server/src/lib/memory-engine/maintenance.ts` adds active knowledge lifecycle decay:

- time-sensitive categories have category-specific staleness windows;
- stale knowledge is not deleted merely for age;
- confidence is lowered and lifecycle metadata marks the entry stale and requiring revalidation;
- updates pass through governed write/audit evidence;
- explicit revalidation state prevents reuse even though a governed metadata update refreshes `updatedAt`;
- fresh research updates clear the revalidation requirement and restore reuse only after replacement evidence is saved;
- memory maintenance reports the decay count through the canonical memory-brain output.

### Adaptive research provider selection

`artifacts/api-server/src/lib/search-providers/index.ts` now ranks providers by:

1. query-topic affinity;
2. measured success/failure evidence;
3. recent-failure penalty;
4. the conservative original provider order.

Research gathering uses the broader provider inventory through `searchWebForResearch`. Fallback is deliberately evidence-shape aware: for an unspecialized broad query, ASH does not fall through from high-coverage research providers into narrow vertical or intentionally limited instant-answer sources and then misrepresent that result as equivalent evidence. Specialized topics can use their authoritative vertical providers first and still fall back to broader providers.

When no configured broad provider is available, `searchWebForResearch` preserves the existing Perplexity compatibility fallback as the terminal attempt. In production this exposes the ordinary centralized-inference configuration error instead of a misleading provider-selection error; in controlled tests it keeps the centralized inference boundary mockable without machine-local credentials or public-network dependence. This does not bypass strict accounting or make unavailable external search execution successful.

Measured provider health is currently process-local. It is real adaptive execution evidence but not yet a durable multi-instance provider-reliability ledger; that limitation is explicit rather than hidden.

### Self-improving lesson narration

The Self-Improving Brain now supports a `narrate` operation. Verified aggregate lessons are narrated through the centralized OpenRouter pathway with a constrained prompt that prohibits added claims and requires preservation of sample sizes, uncertainty, outcome labels and the distinction between proven and unproven patterns. Invalid or unavailable AI output falls back to deterministic lesson formatting. The canonical adapter remains bounded to one inference request and carries the trusted user accounting scope when invoked for a user.

### Authorized tool/system references and certification

Every required brain adapter now declares explicit authorized tool/system references appropriate to its executable backing systems. The backend certification verifies for every brain:

- registration and active state;
- governed executable adapter;
- input and output schemas;
- memory policy;
- authorized tool/system references;
- task classification;
- evaluation suite reference;
- health probe;
- implemented capabilities and acceptance evidence.

The certification artifact at `docs/engineering/ascension/phase24/ascension-backend-certification.json` is regenerated and verifies 25/25 brains and 24/24 operational subsystems in controlled backend scope.

## Focused executable evidence

The focused suite is `artifacts/api-server/src/__tests__/ascension-final-phasef-brain-completion.test.ts`. It validates:

1. lesson consultation, aggregate risk, structural approval escalation, task blocking and cross-project coordination;
2. governed project-memory and long-term-memory audit evidence;
3. active stale-knowledge decay, governed revalidation metadata, non-reuse while stale, and reuse restoration after fresh evidence updates the same entry;
4. topic-aware adaptive provider ranking;
5. measured provider success/failure fallback ordering;
6. centralized AI lesson narration with honest fallback structure;
7. canonical validation-brain AI ambiguity resolution;
8. registration of all 25 specialized brains with zero partial/target capabilities and exactly one intentional deferred capability;
9. authorized tool/system reference declarations for the directly exercised planning and self-improving adapters.

The existing OMEGA regression assertion in `phase38-omega-workforce.test.ts` was corrected to accept both truthful terminal fencing outcomes already produced by the durable runtime: state change/failure and ownership loss. This does not weaken the behavioral requirement; late completion overwrite remains prohibited and verified.

## Validation evidence

Final controlled validation is recorded in `phasef-brain-completion-ledger.json`. The final isolated backend regression, worker/TEI regression, migration verification, typechecks/builds/contracts and controlled-diff secret scan must be read from that ledger as the authoritative final evidence for this phase.

## Remaining limitations and boundaries

- Controlled execution evidence is not live production certification.
- Adaptive provider health is process-local rather than a durable distributed reliability ledger.
- A structural approval gates execution; it does not itself execute the underlying task. Existing validation/revalidation and approval workflows remain responsible for approved continuation.
- The deferred Executive tool-coordination capability remains deferred because concrete tool authority belongs downstream; no duplicate Executive arbitration plane was created.
- No merge, Replit synchronization, production deployment, credential change, paid external activation, live financial transaction, external ownership mutation, public registration or commercial launch occurred.
