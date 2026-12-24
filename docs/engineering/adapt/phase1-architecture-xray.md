# Project ADAPT Phase 1 — Existing Architecture X-Ray and Dependency Map

Date: 2026-12-24
Branch scope: backend-only, additive, backward-compatible. No frontend, production deployment, paid external service activation, live financial transaction, or public launch is part of this phase.

## 1. Audit method

The audit inspected the current backend source, database schema, route registry, Project TITAN/NEXUS implementation and focused acceptance tests. Project ADAPT is not being built as a separate brain or parallel platform. It must compose the existing ASH, APEX, Universal Connections, custom-integration, browser, device, runtime-job and NEXUS infrastructure.

## 2. Existing systems inventory

| Area | Existing implementation | Phase 1 classification |
|---|---|---|
| ASH cognitive/tool architecture | `artifacts/api-server/src/lib/ash-agent/*`, OpenRouter-only tool calling, specialist delegation, long-term memory, business context, research, connector/custom-integration tools | Exists; reuse |
| APEX adaptive unfamiliar-business lifecycle | `artifacts/api-server/src/lib/apex/index.ts`, durable cycles/steps, research, feasibility, capability discovery, integration generation, software factory, owner authorization, sandbox operation, lessons and recurring learning | Exists; reuse as business lifecycle substrate |
| Agent orchestration | OMEGA workforce/communication, runtime jobs, scheduler, ASH missions and lifecycle systems | Exists; reuse |
| Memory/knowledge | ASH lessons, project memory, knowledge entries, knowledge graph, business memory, research knowledge reuse | Exists; reuse; needs ADAPT-specific procedure memory semantics |
| Browser execution | Playwright browser agent in `lib/browser/agent.ts` with real Chromium control, secret-host confinement and redaction; browser-intelligence/crawler modules | Exists; needs durable ADAPT operation binding, explicit intervention states and stronger central policy evidence |
| Computer/device execution | Device lifecycle/control, device browser permissions, secure storage, scoped desktop-control hardening | Exists; reuse through explicit revocable permissions |
| Software engineering/code execution | Software Factory, software engineering routes/libs, builder backend, generated files, unified builder runtime | Exists; reuse |
| External integrations | Connector registry, Connections Hub, provider gateway, UECIOS capability provider catalog, Universal Connections composition | Exists; reuse |
| Documentation-grounded integration generation | `lib/custom-integrations/index.ts` generates constrained declarative REST adapters from official documentation; immutable package versions, package digests, sandbox read-only test, owner approval, rollback and revoke | Exists for REST-style HTTP APIs; partial for broader protocol families |
| MCP/dynamic tool discovery | Connector/provider catalog recognizes MCP-compatible services; no complete autonomous MCP client lifecycle was found | Partial/missing depending on provider |
| Computing sandbox | Project NEXUS compute sessions, provider gateway, compute profiles, viewport proxy, exact compute-credit ledger, optimization, credential brokering, security/recovery controls | Exists; external live provider activation remains blocked/owner-controlled |
| Authentication/credential management | Encrypted user credentials, scoped connector credential loading, provider credential references, OAuth/social credential lifecycle, compute scoped credential grants | Exists; reuse; raw credentials must stay out of ADAPT records |
| Automated business building | Empire, business lifecycle, builder, software factory, acquisition/commerce/operations/learning/economy lifecycles | Exists; reuse |
| Financial controls | ASH Control, financial-growth missions, exact integer NEXUS compute-credit ledger/reservations, spending scopes, Stripe lifecycle controls | Exists; ADAPT needs a unified per-operation budget enforcement/evidence facade rather than a parallel ledger |
| Job scheduling/recovery | `runtime_jobs` with durable leasing, heartbeats, checkpoints, cancellation, pause/resume, dead letters and recovery | Exists; reuse |
| Security/authorization | tenant access, role checks, ASH Control, pending approvals, NEXUS security policies, audit trail, SSRF/public HTTPS guards, compute permission enforcement | Exists; ADAPT must pass through and expose evidence |
| Universal execution/adapters | Universal Execution engine, adapter framework, adapter capabilities/permissions/contracts/telemetry/sandbox | Exists; reuse for execution contracts |
| Domain management | `user_domains` and `routes/domains.ts` support ordinary user domain purchase/linking; no autonomous domain-flipping pilot lifecycle was found | Partial; pilot missing |
| Human/autonomy measurement | Numerous health/performance/reliability tables exist, but no ADAPT-level autonomy metric contract measuring completed workflows, intervention frequency, integration success, recovery, cost and verified profit was found | Missing |

## 3. Requirement-to-capability dependency map

| Project ADAPT requirement | Current status | Implementation dependency |
|---|---|---|
| Search/discover unfamiliar platforms and documentation | Partial. Research engine, continuous intelligence, Universal Connections research/discovery and public HTTPS fetch exist. No single durable ADAPT discovery operation records the complete discovery decision chain. | Add ADAPT discovery operations composing research/universal-connection functions. |
| Understand capabilities, APIs, SDKs, MCP, auth, pricing, automation terms and alternatives | Partial. Provider manifests/catalog, research signals and comparison exist. Evidence is not normalized in one platform profile. | Add tenant-safe platform profiles and evidence records. |
| Integration factory for REST/GraphQL/OpenAPI/MCP/webhooks/OAuth/SDK/browser/file/database/cloud/custom | Partial. Declarative REST-like custom integrations and connector framework exist. Universal Connections names broader technologies but does not fully implement all protocol families. | Add integration acquisition runs, explicit supported/unsupported boundaries, type-specific validation and quarantine; implement truthful REST/OpenAPI-derived declarative generation first. |
| Generate, isolated-test, verify, register, monitor, repair integrations | Mostly exists for constrained HTTP adapters through custom integrations + Universal Connections. Missing central ADAPT registry evidence and broader protocol validation. | Compose custom integration lifecycle; do not duplicate it. |
| Universal browser/computer execution | Partial. Browser agent, device control and NEXUS compute exist independently. No unified ADAPT execution request state machine. | Add execution requests binding browser/device/compute/runtime jobs, permission checks, evidence and intervention outcomes. |
| Learn workflows, successes/failures, recurring errors, alternatives, revalidation and effectiveness | Partial. APEX/learning lifecycle/executive learning exist. Missing compact reusable procedure memory keyed by capabilities and outcomes. | Add ADAPT procedure memory and learning events with tenant isolation. |
| End-to-end business operations across models | Partial/existing. APEX, business lifecycle, NEXUS business capabilities cover many operations. Missing unified ADAPT orchestration and honest measured-autonomy reporting. | Compose rather than replace. |
| Domain acquisition/resale pilot | Partial. Ordinary domain purchase support exists; no research/evaluation/portfolio/listing/offer/sale/transfer/P&L lifecycle. | Add pilot domain asset/evaluation/transaction state with mandatory financial authorization. |
| Financial governance per autonomous business | Exists in pieces. Need ADAPT operation budget policy and exact-cost evidence facade. | Add immutable budget policy/entry records linked to operations, reusing exact integer micros. |
| Long-running workflow execution/recovery | Exists. Runtime jobs are durable and recoverable. ADAPT-specific operations need to enqueue/checkpoint/resume through it. | Add ADAPT runtime job handlers and checkpoint mapping. |
| Security, tenant isolation, credential safety, injection defense | Exists in pieces. Must be enforced centrally for every ADAPT mutation/execution. | Reuse tenant access, ASH Control, compute permissions, SSRF guards and audit trail. |
| 90% autonomy metrics | Missing. | Add measured metrics from completed operation/step/evidence rows; never claim target without measured evidence. |

## 4. Architectural decision

Project ADAPT will be implemented as an additive orchestration and evidence layer named `adapt`:

1. `adapt_operations` records durable autonomous operation lifecycles and idempotency.
2. `adapt_operation_steps` records checkpoints, outputs, failures, recovery and intervention requirements.
3. `adapt_platform_profiles` stores verified reusable external-platform knowledge with source evidence.
4. `adapt_capabilities` is the central capability registry overlay linking existing connectors, generated integrations, procedures and compute/browser/device execution surfaces.
5. `adapt_integration_runs` records documentation-grounded acquisition, generation, validation, quarantine, approval, rollback and repair evidence while reusing `custom_integrations` rather than creating a second adapter package format.
6. `adapt_execution_requests` binds browser/software/device/compute execution to explicit permissions, runtime jobs and evidence.
7. `adapt_procedure_memory` and `adapt_learning_events` retain generalized operational knowledge separately from tenant-private data.
8. `adapt_financial_policies` and `adapt_financial_entries` create per-business/operation exact integer budget authority and audit evidence. They do not replace the NEXUS compute-credit ledger or Stripe processing.
9. `adapt_domain_assets`, `adapt_domain_evaluations` and `adapt_domain_transactions` implement the domain pilot as a state machine. Live purchase/sale remains blocked without explicit authorization and real provider evidence.
10. Runtime execution uses existing `runtime_jobs`; it does not introduce a competing scheduler.

## 5. Non-goals and boundaries

- No frontend or visual redesign.
- No CAPTCHA, multifactor-authentication, paywall, access-control or identity-verification bypass.
- No live domain purchase/sale, paid advertising, external paid provisioning or Stripe transaction during development tests.
- No guarantee of profitability or fabricated valuation.
- No raw credentials in operation inputs, logs, prompts, procedure memory or evidence.
- No production deployment or activation claim.
- Broader non-REST protocol support must be represented truthfully: unsupported or externally gated capabilities are not mocked as operational.

## 6. Phase progression gate

Phase 1 identifies enough existing infrastructure that Project ADAPT should proceed directly. The main implementation work is not creating another intelligence system; it is adding the missing durable orchestration, capability acquisition, procedure memory, autonomy measurement, financial evidence and pilot state machines while composing existing proven systems.
