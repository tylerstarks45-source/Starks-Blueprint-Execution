# Project TITAN Phase 26 — Centralized OpenRouter Infrastructure

## Audit baseline

Phase 26 reuses the existing OpenRouter chat gateway, media gateway, static model registry, credit ledger, daily AI usage limit, usage records, and provider-gateway contracts. It does not introduce a second model gateway or any direct OpenAI/Anthropic/Google/xAI inference path.

The pre-existing gateway already covered centralized chat completion, ordered fallback chains, manual model selection, native tool calls in non-streaming completions, streaming, token accounting, owner credit checks, media credit checks, and basic usage logging. The gaps closed here were structured outputs, reasoning controls, full-message streaming context, streaming cancellation propagation, retryable rate-limit/provider-failure recovery, request tracing, actual-versus-estimated cost evidence, rich attribution, priority/concurrency governance, context management, and systematic credential redaction.

## Implemented control plane

`artifacts/api-server/src/lib/openrouter.ts` is the centralized chat inference control plane. It now provides:

- manual single-model selection through `model`;
- manual ordered fallback chains through `models`;
- automatic routing for ordinary prompts and inferred vision, structured-extraction, tool-reasoning, and long-context workloads;
- explicit capability-aware routing through `capability` and the centralized capability chains in `lib/models.ts`, with unknown capabilities rejected rather than silently misrouted;
- OpenRouter-native `reasoning` passthrough;
- OpenRouter-native function/tool definitions and returned tool calls;
- structured outputs through `response_format` and the validated `completeStructured` helper;
- streaming and non-streaming completions using the same routing, accounting, context, retry, and attribution path;
- context management with bounded message count and bounded combined serialized context size, trimming earlier/system context before the latest user request;
- bounded output through caller-supplied `max_tokens`, plus existing balance and daily-credit spending limits;
- process-local inference concurrency governance with global, per-owner active, global queued, and per-owner queued caps, plus a second credit/daily-limit check when a queued request reaches execution;
- high/normal/low request priorities for queued inference;
- cancellation before execution, while queued, during backoff, during non-streaming fetch, and during streaming consumption;
- request and parent request identifiers in logs and persisted usage rows;
- provider-reported token usage and provider-reported cost capture when OpenRouter returns `usage.cost`;
- truthful `costSource` values: `actual`, `estimated`, or `unavailable`;
- fallback model evidence distinguishing requested and served models;
- redaction of bearer tokens, API-key-shaped values, access tokens, and common provider key formats before provider errors are logged or persisted.

429 responses are retried with bounded backoff honoring `Retry-After` when present. One transient 500/502/503/504 response is also retried before the request is allowed to fail. Ambiguous network failures are not blindly retried by the inference gateway because a retry cannot prove whether the provider consumed the first request; those failures remain visible in usage evidence.

Concurrency governance is process-local. It is suitable for the current API/worker topology and complements, rather than replaces, the Phase 25 distributed runtime-job concurrency controls.

## Attribution model

`openrouter_usage` now carries nullable attribution dimensions for:

- user;
- system instance;
- business;
- project;
- mission;
- ASH subsystem;
- individual agent;
- OMEGA department;
- request and parent request;
- capability, routing mode, priority, requested model, fallback model, latency, and cancellation.

The centralized gateway accepts these fields and persists them for success and failure rows. High-volume central inference paths now propagate the dimensions available to them, including ASH missions, the unified ASH agent, ASH Live voice input/output, the AI orchestrator, runtime-worker business analysis, Executive Brain goal/project/task derivation, income-mission planning, command-center speech, media generation, the public OpenRouter completion route, and the provider-gateway OpenRouter service interface.

The provider gateway does not trust caller-supplied user, system-instance, or business ownership. Those ownership fields are server-injected from the authenticated connector scope before the OpenRouter connector calls the centralized gateway.

No OMEGA workforce inference implementation exists in the current backend. The OMEGA attribution column and provider-gateway service interface are present so the future OMEGA implementation must use the centralized path; no hidden alternate OMEGA gateway was found.

## Media gateway cost evidence

`artifacts/api-server/src/lib/openrouter-media.ts` remains the centralized OpenRouter media gateway for transcription, speech, and images.

Provider-returned media cost is stored as `actualCost` with `costSource = actual`. Platform fallback/computed media charges, such as character-based speech pricing when the provider returns no cost object, are stored as `estimatedCost` with `costSource = estimated`. Failed calls use `costSource = unavailable` and do not fabricate cost. Dashboard and administrative spend totals use provider-reported actual cost when present and otherwise fall back to estimated cost. Media rows also accept the same subsystem/agent/business/project/mission attribution fields.

## API and contract changes

The OpenRouter API contract now exposes priority, capability, reasoning, response-format, token, temperature, and context controls for authorized completion requests. Usage records expose actual cost, estimated cost, cost source, trace IDs, routing metadata, attribution dimensions, latency, and cancellation state. User usage summaries now distinguish aggregate estimated cost from aggregate provider-reported actual cost.

The OpenRouter provider-gateway connector exposes the centralized controls through its typed service interface, accepts either a prompt or a non-empty conversation, passes numeric temperature controls, and returns native tool calls. Ownership attribution remains server-scoped and authenticated AI orchestrator attribution rejects system instances not owned by the caller.

## Documented exceptions and boundaries

Direct OpenRouter `/models` reads remain in two non-inference paths:

1. `artifacts/api-server/src/routes/admin.ts` uses `/api/v1/models` only for administrative reachability/model-count health checks.
2. `artifacts/api-server/src/routes/user-credentials.ts` uses `/api/v1/models` only to validate an owner-supplied OpenRouter credential.

These are metadata/authentication validation calls, not model inference, and do not bypass the centralized inference gateway.

Existing owner-supplied ElevenLabs media exceptions remain:

1. `artifacts/api-server/src/lib/runtime/worker.ts` calls ElevenLabs sound-generation for user-connected music generation jobs.
2. `artifacts/api-server/src/routes/media-gen.ts` calls ElevenLabs voice/sound APIs when the owner explicitly connects and selects that provider.

These are user-credentialed media-provider exceptions, not chat/model inference. The built-in speech fallback now uses the centralized OpenRouter media gateway. No active direct `api.openai.com` inference implementation was found in the audited backend source; `OPENAI_API_KEY` remains a Connections Hub/provider catalog capability and historical compatibility surface. A future approved migration plan is still required before retiring ElevenLabs compatibility.

## Security and safety boundaries

- The platform OpenRouter credential remains server-side only in `OPENROUTER_API_KEY`.
- No credential is written to the repository, usage table, or logs by this phase.
- Provider error text is redacted before persistence.
- User ownership for billing is derived server-side; caller-supplied user identity is not trusted by authenticated routes or the provider gateway.
- Existing credit balance and daily AI spending limits are enforced before queueing and re-checked immediately before provider execution; inference slots remain held through credit deduction so a queued successor cannot pass its recheck before the predecessor is billed.
- No production deployment, production mutation, live paid provider call, real-money activation, or public launch is part of this phase.

## Rollback procedure

Rollback is a normal Git revert of the Phase 26 pull request. Because migration `0035_centralized_openrouter_infrastructure` only adds nullable columns, nullable indexes, one nullable foreign key, and defaulted non-null metadata columns, a code rollback does not require deleting data. If database rollback were explicitly authorized in a disposable environment, the additive columns and indexes could be dropped after verifying no downstream dependency; no such destructive production action is authorized or required.

## Validation evidence

Canonical machine validation is recorded in `docs/engineering/titan/phase26-validation.json` after the final isolated run. The evidence distinguishes implemented backend behavior from external production activation, which remains outside scope.
