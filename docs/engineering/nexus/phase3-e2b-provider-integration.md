# Project NEXUS Phase 3 — E2B provider integration boundary

Status: **adapter and offline contract tests implemented; live provider use remains externally blocked and disabled by default**.

This document is evidence for the centralized compute-provider gateway added in Phase 3. It is not a claim that paid virtual computers, customer provisioning, desktop streaming sessions or production compute execution are operational.

## Implemented backend boundary

- `artifacts/api-server/src/lib/compute/provider-gateway.ts` centralizes provider lookup and deliberately rejects production E2B activation until deterministic compute credits, reservations, spending limits, metering and commercial authorization exist.
- `artifacts/api-server/src/lib/compute/providers/e2b.ts` implements the Phase 2 provider-independent interface for E2B desktop sandboxes.
- `artifacts/api-server/src/lib/compute/providers/e2b-capabilities.ts` records truthful per-operation support and explicit unverified/unsupported areas.
- `artifacts/api-server/src/lib/compute/profiles.ts` defines the six desired compute-profile templates as inactive configuration data. They carry no estimated rates and cannot be used until provider resource/rate verification and owner activation.
- `artifacts/api-server/src/__tests__/nexus-e2b-provider.test.ts` contains offline unit/contract tests and a live contract test that is skipped unless owner-authorized credentials and `NEXUS_E2B_RUN_LIVE_CONTRACT=true` are both present.

## Dependency evidence

| Item | Verified value |
| --- | --- |
| Desktop SDK package | `@e2b/desktop` |
| Installed/verified version | `2.5.1` |
| Package license reported by npm | `MIT` |
| Base SDK dependency | `e2b@^2.68.0`, installed as `2.68.0` |
| Repository reported by npm | `git+https://github.com/e2b-dev/e2b.git`, `packages/desktop-js` |
| Prior repository-license evidence | E2B desktop example/template repository material was observed as Apache License 2.0; the installed npm package metadata for `@e2b/desktop` reports MIT. Treat package metadata as controlling for the SDK dependency and preserve both notices in any redistribution review. |

## Public provider evidence reviewed

| Evidence | Source |
| --- | --- |
| Desktop sandboxes provide Linux/Ubuntu XFCE desktop environments and VNC/noVNC streaming | `https://e2b.dev/docs/examples/computer-use` and SDK documentation |
| JavaScript SDK supports create/connect/pause/kill, commands, files, PTY, screenshots, mouse, keyboard and desktop streaming | `https://docs.e2b.dev/sdk-reference/js-sdk/v2.68.0/sandbox` and installed `@e2b/desktop@2.5.1` type definitions |
| Sandbox connect auto-resumes paused sandboxes | `https://docs.e2b.dev/sdk-reference/js-sdk/v2.68.0/sandbox` |
| Per-second usage billing and plan limits exist | `https://docs.e2b.dev/billing` and `https://e2b.dev/pricing` |
| Hobby/Pro/Enterprise public limits differ; Pro/Enterprise can reach up to 32 vCPU and 32 GiB on request | `https://docs.e2b.dev/billing` |
| Resizable template resource selection is account/beta/template dependent | `https://docs.e2b.dev/template/resizable` |
| E2B terms require account/paid-tier acceptance and incorporate the pricing page | `https://e2b.dev/terms` |

## Truthful operation classification

| Operation | Phase 3 classification | Evidence/limits |
| --- | --- | --- |
| create/start/terminate/suspend/resume/status | supported by SDK semantics | create starts a sandbox; kill terminates; pause/connect implement suspend/resume semantics |
| command execution | supported | `commands.run` supports cwd/env/timeout/output capture |
| file operations | supported | read/write/list/mkdir/rename/remove/exists; adapter implements append and overwrite behavior |
| screenshot | supported | returns real screenshot bytes from provider SDK |
| mouse/keyboard | supported with limits | click/move/drag/type/key press verified in SDK; horizontal scroll not verified |
| desktop streaming | supported with security constraints | real noVNC stream; adapter starts it with password auth, marks control arbitration required, and never fabricates frames |
| graceful guest shutdown | unsupported | no separate verified graceful OS shutdown primitive; suspend and terminate are distinct |
| resource resize/configuration | requires verification | CPU/memory selection depends on template/account support; running resize is unsupported |
| authoritative usage/cost retrieval | requires verification | sandbox utilization metrics are not provider billing evidence |
| persistent state preservation | requires verification | SDK exposes snapshots, but account/feature eligibility is unverified |

## Security behavior implemented now

- Adapter is inactive by default.
- Central gateway rejects `production` activation outright at this phase.
- `provider_contract_test` exists only for explicit owner-authorized credential-based verification and is skipped in normal tests.
- Provider API keys are server-only constructor configuration; no key is written into sandbox environment variables.
- Command environment keys matching E2B/provider credential patterns are rejected.
- noVNC streaming is started with `requireAuth: true`; the returned descriptor does not embed `password=` in the URL.
- The stream password is held only in server-side adapter memory as a short-lived transitional implementation detail for the future viewport gateway; it is not returned in public descriptors, logs or frontend contracts. A later phase must replace this with durable server-side credential-vault/grant handling.
- Desktop stream descriptors always require future server-side control arbitration.
- Unsupported and unverified capabilities fail closed instead of being simulated.
- Error sanitization redacts bearer tokens, E2B-looking keys and common key/token/secret fields.

## External blockers that remain

1. Owner-controlled E2B account credentials are not configured.
2. Embedded/customer-facing/resale commercial authorization has not been verified with E2B/legal review.
3. Exact current rate-card values are not exposed as stable public machine-readable rates in the reviewed material; owner account review is required before pricing profiles.
4. Programmatic authoritative billing/cost retrieval is unverified.
5. Account/template eligibility for exact CPU/memory/disk configurations is unverified.
6. Fixed-precision compute credits, atomic reservations and spending limits do not exist yet, so paid customer provisioning must remain blocked.
7. Windows, macOS, GPU and dedicated bare-metal support remain unverified.
8. Live end-to-end provider tests cannot run without owner-authorized credentials and an explicit small-spend authorization.

## Validation evidence

Focused offline contract suite:

```text
cd artifacts/api-server
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/sbep_phase28_validation \
SESSION_SECRET=test CREDENTIAL_ENCRYPTION_KEY=test \
./node_modules/.bin/vitest run src/__tests__/nexus-e2b-provider.test.ts --pool=forks
```

Result: **10 passed, 1 skipped, 0 failed** in the initial run. The skipped test is the explicit live owner-authorized provider contract test; it is not fake-passed.

TypeScript validation for the API workspace completed with no errors using the targeted workspace `tsc --noEmit` command.

## Non-claims

- No live E2B sandbox was created.
- No provider spending occurred.
- No production environment, deployment or Replit state was changed.
- No customer can access compute through this boundary yet.
- The six profiles are inactive templates, not verified provider-backed offerings.
- OpenRouter remains the only AI inference provider; this phase adds no AI inference path.
