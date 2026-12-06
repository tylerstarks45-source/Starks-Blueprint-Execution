# STARKS and ASH unified backend engineering program

## Authority and acceptance

The December 1 Final Unified Master Engineering Directive defines this program. The December 1 Reports A–H and GitHub head `4872910b3c4ef9397a769448dfb35bd78a2cb6de` are the baseline. The numbered phases here supersede historical phase numbering. Original Build IDs, previous directive sections and business category IDs retain their identities.

The requested outcome is complete business operation from objective through customer delivery, financial measurement and an evidence-informed next action across every requested category. A category name, generated plan, successful build, checkout link or isolated connector call provides only that specific evidence.

Proceed in order from Phase 0 to Phase 15. A phase passes only when every assigned portable backend requirement and mandatory check has an evidence record and no unresolved critical defect. Later phases stay pending until their predecessor passes. A phase report records the exact revision, commands, results, known gaps and external dependencies. Production acceptance remains a separate gate requiring the owner-authorized Replit release and real provider accounts.

Provider fixtures are appropriate for deterministic contract, retry, isolation and accounting tests. They cannot establish provider acceptance or replace a phase requirement for an available external sandbox. Where the required evidence needs unavailable access, record a blocking dependency against that test and stop at that phase. The simulated independent treasury is intentionally authorized only for simulated funds.

The owner explicitly authorized this plan followed by Phase 0 implementation and sequential work. Material changes to these requirements require review. Work proceeds on a development branch above the existing cumulative candidate. The final release candidate and the final Replit implementation message are Phase 15 deliverables.

## Baseline and provenance

- Primary source is `tylerstarks45-source/Starks-Blueprint-Execution`.
- GitHub main is `9ac901be8104163e56d4b271fdb2d80151fb6c23`. The existing cumulative candidate is `devin/1796106828-genesis-capability-missions` at `4872910b3c4ef9397a769448dfb35bd78a2cb6de`.
- PRs 29–32 are merged. PRs 33–46 form the open dependency chain. Each branch head must remain an ancestor of the working candidate. See the captured PR inventory.
- Baseline evidence is 350 API tests across 53 files, 19 migration records, typecheck, API/web builds, local Node 24 smoke and CI restore drill. Connector and payment acceptance used controlled data. These results establish a starting point.
- The private Replit tree and database are outside this checkout. Final integration compares both source histories and preserves Replit-only work before migrations or deployment.
- The prior 50-business audit is a historical assessment. Each business has ten lifecycle cells in the new matrix. None receives end-to-end completion until its own applicable journey has passing evidence.
- The supplied revenue-stream list contains 25 named rows. Preserve a 26th unresolved requirement because the user's request and baseline refer to 26. Recover its name and intended mechanism from the owner before claiming all 26 complete.
- Original Build 042 is explicitly unspecified in the recovered historical register. Preserve that missing-specification dependency. Do not infer an implementation from its number.

## Source crosswalk

The source inventory records the attachments' hashes and headings. The requirements ledger preserves each current directive clause with its source line, work item, responsible phase, existing module and acceptance gate. Earlier crosswalks remain part of this specification.

| Original source | Existing reconciliation | Current implementation ownership |
| --- | --- | --- |
| Builds 001–057 | `../ash-master-directive-audit.md`, historical build register | Brain and analysis interfaces P2, research/memory P3, adapters P4–5, workspaces P6, factories P7, commerce P8, operations P10, learning P11, economics P12, devices P13 |
| Project Helix | `../reuse-and-gaps.md`, `../implementation-plan.md` numbered-roadmap reconciliation | P2–12 complete the research, planning, execution, measurement and learning loop. P14 proves the combined journey |
| November 30 expansion and final directives | 28-item and 30-section crosswalk in `../implementation-plan.md` | Existing entries remain requirements of the corresponding phases below |
| Project Infinity | 24-section crosswalk in `../implementation-plan.md` | Objective constraints P2, unfamiliar research P3, capability acquisition P5, durable specialists P10, knowledge reuse P11, allocation P12 |
| Project Genesis | 30-section plan and 11 scenarios in the existing Genesis report, implementation rows in `../implementation-plan.md` | Provider contracts P4–5, business/asset ownership P6, factories P7, customer lifecycle P8, operations P9–10, combined acceptance P14 |
| ASH Live and Unreal directive | `../ASH-LIVE-PROTOCOL.md`, `../command-center-protocol.md`, prior ASH Live PRs | Cross-device context P2, device sessions and event recovery P13, native/Unreal provider acceptance external |
| December 1 50-business list | `business-lifecycles.csv`, `revenue-streams.csv`, `original-abilities.csv` | Each business is linked to reusable workflow families and ten individually assessed lifecycle stages |
| December 1 Reports A–H | Baseline report and current source inventory | Known defects P1, engineering gaps P2–13, regression P14, production dependencies P15 and Replit |
| Final Unified Master Directive | `requirements.csv`, source clauses and section map | P0–15 and external acceptance, as specified below |

The historical register includes dated status statements. Use current evidence for status and retain the older records for requirement provenance.

## Unified execution architecture

### Entry and authority

Web, mobile, desktop and Unreal clients authenticate through existing Express routes. Every operation receives a server-resolved actor, owner, business, client workspace and optional system identity. Client-provided identifiers are validated against ownership. Business context is included in conversation and mission state and is checked again before execution.

The existing `ash-agent` loop becomes the common execution entry. The Executive Brain supplies goal, project, decomposition and decision context through an in-process service interface. The Brain Registry supplies available reasoning and specialist metadata. Existing analysis engines remain callable analysis capabilities with explicit inputs, output provenance and bounded execution. Their outputs do not authorize external actions.

Compatibility routes retain their response and stream formats while delegating to common services. Replace internal HTTP forwarding only once route compatibility and error behavior are covered. Keep the existing Builder's structured actions until adapters preserve their callers' behavior. No independent replacement controller is introduced.

### Execution and tools

`ash-control` resolves current autonomy, approvals, spending and pause state. `capabilities` owns discoverability and readiness. `ash-agent/tools.ts` and the existing launch/custom integration adapters supply executable contracts. The shared gateway validates input, ownership, credential scope, provider permissions, action risk, cost policy and idempotency before dispatch.

The mission runner remains responsible for durable progress. The existing action journal remains responsible for recording intent, replaying success, retaining exact retry inputs and holding uncertain external effects for reconciliation. Durable specialist tasks extend the same owner/business/mission scope and use the same gateway. The scheduler creates due work and the worker claims it using existing locks and leases.

A capability contract adds version, input/output schemas, permission requirements, risk/cost semantics, supported execution modes, retry/reconciliation rules and receipt verification. Registration requires executable evidence. Revocation invalidates new dispatch and requires reauthorization of stale approvals where the approved target or capability version changed.

Generated adapters and software builds run in isolated environments with explicit egress, resource, credential and filesystem limits. Outputs are validated before registration. Control-plane credentials are unavailable to generated code. Artifacts are promoted only with build/test evidence, source revision and rollback information.

### Shared data ownership

| Entity | Authoritative existing source | Expansion and invariant |
| --- | --- | --- |
| Owner and identity | users, auth sessions and token versions | Authentication and role checks remain mandatory at each entry |
| Business | businesses and existing type registry | One owner and an explicit client workspace/system scope. Archive/revoke semantics preserve provenance |
| Income stream | Empire stream records | Attribute each eligible receipt, expense, entitlement and experiment to a business and stream |
| Mission and actions | ash_missions, pending_approvals, existing action journal | Persist original input, capability version, policy decision, provider attempt, receipt and uncertainty |
| Asset | canonical Empire Asset Vault | Add version and typed relationships to mission, provider object, source, deployment and customer delivery |
| Credentials | user_credentials and connector scope resolver | Active, unexpired, correctly scoped keys only. Deletion and revocation never widen their scope |
| Conversation and memory | existing conversation, user/business memory and research records | User/business context isolation, provenance, retrieval, correction and deletion |
| Customer sale | extend business commerce records through scoped services | Separate business-customer lifecycle from Starks membership, credits and creator payouts |
| Finance | provider events and business ledger | Integer minor units, explicit currency, idempotent external IDs, settlement/fee/refund attribution |
| Independent economy | new simulated books linked to existing economic analysis | Separate legal-owner namespace, balances, reservations and simulated movements from user funds |
| Learning | recommendation outcomes, strategy reviews, A/B experiments and lessons | Versioned evidence, privacy-safe reuse, measured next decision and reversible promotion |

New tables are introduced only for missing durable concepts. Existing legacy metadata is linked or migrated with explicit compatibility handling. Additive migrations precede switching readers or writers.

### Security boundaries

1. Treat prompts, retrieved pages, provider data and generated code as untrusted inputs.
2. Validate authorization at API entry, task creation, approval and provider dispatch.
3. Use safe URL parsing, DNS checks at connection time, bounded responses and explicit redirect handling for user-selected destinations.
4. Bind approvals to the actual owner, business, resource, action, inputs and relevant credential/capability version.
5. Reserve and reconcile financial commitments atomically. Ambiguous effects require reconciliation before retry.
6. Scope media, preview, generated content and customer-download access. Isolate executable HTML and generated applications from the authenticated control-plane origin.
7. Emergency stop and revocation prevent new external work. Record any in-flight operation and reconcile its outcome.
8. Log safe metadata and receipts. Secrets, tokens and private customer data never enter reusable knowledge packages.

## Phase schedule and implementation units

Each phase depends on the previous accepted phase. Phase numbers describe order, without calendar estimates. The listed files are starting integration locations. All detailed clauses remain in the requirements ledger.

| Phase / work item | Deliverables and integration points | Mandatory acceptance |
| --- | --- | --- |
| P0 / ARCH | Requirements ledger, PR/source inventory, original-build crosswalk, architecture, dependency map, 50-business lifecycle matrix, revenue inventory, acceptance ledger and rollback plan | Every current clause and inherited requirement has a source, assigned implementation/work item, dependency or explicit missing specification. Verify branch ancestry, file references and all 16 gates |
| P1 / SAFE | Authorization and scope repair, generated-content isolation, provider network safety, financial events, retry behavior, API validation, dependency/runtime/migration fixes. Existing routes, connector scope, public HTTPS transport, approvals, journal, webhook and middleware modules | Reproduce each critical defect before repair, pass its regression and the relevant security suites, typecheck, dependency triage, fresh and existing-data migrations, restore, full API suite and both builds. Zero known unresolved Phase 1 critical defects |
| P2 / BRAIN | Executive Brain service composed into ASH agent, consistent specialist contracts, goals, natural follow-ups, streaming, conversation continuity and status. Existing executive-brain, cognitive-foundation, ash-agent, ash-live and conversation services | Complex and informal requests resolve the correct business, delegate, consume specialist evidence and perform only authorized actions. Test follow-up, topic change, cancellation, interrupted stream, repeated request and old client compatibility. Run recorded model evaluations separately from deterministic fixtures |
| P3 / KNOW | Shared evidence retrieval, source provenance and confidence, unfamiliar opportunity planning, scheduled research, user/business/economic memory retrieval and retention | An unfamiliar business plan cites retained sources, uses stored relevant context and preserves tenant isolation. Check stale/conflicting source handling, missing provider behavior and recurring-job deduplication. Evaluate real retrieval with configured search/model access |
| P4 / TOOLS | Extend existing capabilities and connector registry into versioned typed contracts, provider directory, gateway, readiness, costs, rate limits and health | Every advertised operation resolves to validated input/output, authority, current scope and evidence. Unsupported/manual actions fail before provider calls. Test stale credentials, revoked approval, provider throttling, retries and ambiguous results |
| P5 / EXTEND | Documentation-grounded constrained adapter generation, test/install lifecycle, business-scoped registration, versioning, rollback and revocation | Acquire an unfamiliar supported declarative integration in an isolated test service, validate it, obtain approval, use it in the original mission and reuse it. Reject forbidden network access and unapproved or changed packages. Real-provider acceptance retains its separate evidence |
| P6 / WORKSPACE | Workspace aggregation APIs, custom types, scoped assets and asset versions, graph links, streams and portfolio | Two businesses and a client workspace create, list, mutate and recover their own missions, assets and finances. Cross-scope reads and writes fail. Legacy assets remain readable and migration roundtrip preserves rows |
| P7 / FACTORY | Extend Builder into requirements/source/artifact lifecycle, sandbox builds, tests, database/auth scaffolding, domains, hosting/deployment adapters, maintenance and rollback | Build and functionally exercise a website, authenticated database application, paid API and representative native/extension projects. Preserve source and tests. Verify supported local/sandbox deployment and rollback receipts. Domain purchase paths enforce explicit authorized cost |
| P8 / COMMERCE | Business customer checkout, subscriptions, entitlements, licensing, digital delivery, usage events, product variants, inventory/supplier sync, orders, fulfillment, returns, settlement and attribution | Purchase-to-delivery, activation, renewal, cancellation, dispute, refund and failed-renewal flows update access and ledger exactly once. Exercise duplicate/out-of-order events, currency/fees, inventory conflicts and fulfillment uncertainty. Typed supplier sandbox verifies genuine stock updates |
| P9 / ACQUIRE | Paid advertising, scoped budgets and receipts, media jobs, organic social, scheduling, analytics, conversions and performance actions | Prepare a campaign and creative, authorize bounded test execution where supported, import results and demonstrate pause/limit enforcement. Verify attribution and A/B results influence an authorized next action. Separate paid ads from organic publishing |
| P10 / OPERATE | Workflow composition and reusable venture lifecycle, durable employees, CRM/pipelines, consent, scheduling, contracts/invoices, support, recurring service delivery and recovery | Complete the supported objective-to-delivery business workflow and subsequent strategy review. Verify two simultaneous businesses, isolated employee tasks, task pause, owner approval, logout, worker crash and side-effect reconciliation |
| P11 / LEARN | Business Knowledge Compiler, versioned procedural/capability packages, evaluation, recurring research/learning, failure analysis, upgrades and rollback | Learn a new verified workflow, reuse it in a later task with measured reduction in failed/missing steps, and prove later decisions cite the prior evidence. Reject cross-tenant customer/secret leakage and rollback a failing package |
| P12 / ECONOMY | Attributed business profitability, CAC/conversion/retention, portfolio comparison, growth experiments, simulated treasury/wallet/allocation/reinvestment, cost and sustainability intelligence | Reconcile test receipts, fees, liabilities and cash by currency. Verify concurrent reservations, insufficient funds, reversal and replay. Compare risk-limited allocation with actual test evidence. Assert simulated operations cannot dispatch live transfers |
| P13 / DEVICES | Shared conversations, device-bound scopes, ASH Live events, mobile/desktop protocols, Unreal adapter, auth and reconnect | Protocol tests prove sequence replay, reconnect, revocation, permissions, conversation continuity and interruption. Available browsers/devices must pass the flows. Record unavailable signed native releases and real Unreal assets explicitly |
| P14 / REGRESS | All prior gates, scenarios A–L, every business lifecycle and named revenue stream, compatibility, security, load/reliability and reproducibility | All engineering gates remain green on one revision. Each lifecycle has evidence for every applicable boundary. No skipped mandatory business journey or unresolved critical defect. Report external provider acceptance independently |
| P15 / HANDOFF | Cumulative tested GitHub branch and SHA, schema/API docs, environment, test ledger, rollback and page-by-page Replit directive | Clean-checkout reproduction, complete backend evidence and exact dependency chain. Replit message maps every required page to auth, schemas, events, errors, permissions and providers. Owner reviews before production deployment |

## Lifecycle families and required tests

Shared implementations may satisfy several businesses, but each category keeps its own acceptance record. The matrix names the family and unique deliverable. Each run starts from a new owner-scoped business, follows acquisition through payment and fulfillment, records support and measured results, and ends with a grounded next strategy decision.

| Family | Covered products | Acceptance journey and boundary evidence |
| --- | --- | --- |
| Software | AI SaaS, SaaS, micro-SaaS, agents, APIs, white-label, native apps, plugins and extensions | Requirements → source → isolated build/tests → authenticated deployment/installable artifact → offer → purchase or metered use → provisioning/license → update/revoke → support → revenue/cost → next decision. Record artifact hash, test log, deployment and entitlement IDs |
| Store | Shopify, dropshipping, print-on-demand, private-label and subscription commerce | Supplier/product/variant → stock → offer → customer order → payment → fulfillment/tracking → return/refund → fee and cost reconciliation → catalog decision. Record supplier and order receipts and real stock changes in a provider sandbox |
| Digital/education | Downloads, e-books, templates, prompts, courses, data products and education platforms | Source/licensing → versioned asset/course → offer → acquisition → checkout → verified delivery/enrollment → access/refund → support → attributed outcome. Verify the customer can actually retrieve the paid artifact |
| Affiliate/lead | Affiliate sites and lead generation | Source/offer and account permission → site/disclosure → tracked link/form → consent and attributable referral/lead → approved commission/invoice → reconciliation → support → channel optimization. Enrollment/identity obligations remain owner steps |
| Media | Video channels, blogs, newsletters, podcasts and content studios | Rights-cleared asset → processing → scheduled provider publication → receipt and readback → audience/conversion evidence → ad/sponsor/subscriber revenue → fulfillment/support → next content decision |
| Services | Agencies, consulting, customer support and maintenance | Proposal and consent → contract/invoice → assigned employee/tasks → actual service artifact → delivery and approval → support/SLA → recurring billing and cancellation → economics → measured improvement |
| Community/marketplace | Memberships, directories, job boards, marketplaces and booking platforms | Authenticated roles → listing/content/availability → payment → access/booking or seller transaction → moderation/support/refund → payouts where applicable → conversion/retention → improvement |
| Hybrid/open-ended | Mixed models and previously unregistered businesses | Research unfamiliar requirements → compose supported dependencies → acquire and verify missing integration → complete each revenue-specific fulfillment path → compile reusable package → succeed on a second request |

## Master scenarios A–L

| Scenario | Primary gates | Evidence required |
| --- | --- | --- |
| A financial objective | P2, P3, P6, P10 | Objective, evidence, feasible plan, approval, business and persistent mission IDs |
| B affiliate marketing | P3, P7, P9, P10 | Published page, consent/disclosure, attribution and supported recurring operations |
| C SaaS | P7, P8, P10 | Generated tested app, identity/database, subscription and customer access, deployment receipt |
| D e-commerce | P6, P8, P9, P10 | Products, supplier or stock update, order, fulfillment and financial entries |
| E unfamiliar business | P3, P5, P7, P10 | Novel definition, sourced requirements, dependency resolution and verified components |
| F dynamic integration | P4, P5 | Official docs provenance, constrained spec, isolation tests, approval, registry and mission receipt |
| G capability learning | P11 | Reuse from E on a subsequent task with measured benefit and privacy checks |
| H advertising | P9 | Creative, cost policy, sandbox campaign, conversion/performance data and bounded optimization |
| I multiple businesses | P6, P10, P12 | Two businesses with isolated assets, credentials, employees, queues and finance |
| J offline operations | P10, P14 | Logout/idle, process interruption, resume, lease and duplicate-side-effect evidence |
| K conversation | P2, P13 | Complex multi-turn request, relevant memory, continuity and accurate status across clients |
| L security and recovery | P1, P4, P8, P10, P14 | Revoked permission, blocked cross-scope access, spend caps, unknown-provider hold, safe retries and stop |

## Test execution and evidence

Run focused regression tests first, then the repository-wide gate once after the phase's final edit. Use Node 24 and pnpm 10. Test databases must be isolated from any provider-connected development worker.

```sh
pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2 <affected-test-files>
pnpm run typecheck
pnpm --filter @workspace/scripts run db:migrate
pnpm --filter @workspace/scripts run db:migrate:check
pnpm --filter @workspace/scripts run db:drill
pnpm --filter @workspace/api-spec run codegen
pnpm --filter @workspace/api-server exec vitest run --maxWorkers=2
pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/web run build
```

Schema and generated-client drift checks follow `.github/workflows/ci.yml`. A migration phase additionally upgrades a copy of the prior schema with representative data, verifies constraints and compares retained records. The production-mode rehearsal checks matching web/API SHA, closed rollout, readiness and deep links. Required UI acceptance uses the actual application entry points.

Each ledger record contains phase, requirement/task ID, source paths, revision, implementation state, predecessor/dependencies, test command, result, evidence path, evidence kind, known defects, external blockers and final status. Evidence kinds are source inspection, controlled local test, local deployment, provider sandbox and production. Passing evidence from an earlier revision is a baseline until regression proves it remains valid.

## Rollback and compatibility

Before each phase, save its parent revision and use a separate commit for each cohesive repair. Prefer additive schema changes, backfill with idempotent jobs, and verify old readers until switch-over. Preserve journal hashes and old mission input structures. Keep provider object IDs stable through retries and migrations.

Use forward corrective migrations for shipped database versions. Reverting application code must be compatible with the migrated schema. A destructive schema change needs its own tested copy/restore plan and authorization. Back up the production database and restore into an isolated database before the final deployment. Freeze new task claims during runtime transitions and allow known in-flight operations to reconcile.

Rollback a generated capability by restoring its last verified version and revoking the new version. Hold pending approvals that reference the changed version. Rollback a business website/application using its previous deployment receipt and asset version. Financial corrections use linked reversal entries with idempotent references.

## External dependencies and owner actions

| Dependency | Backend work that proceeds | Evidence that remains blocked |
| --- | --- | --- |
| Build 042 original specification and the unnamed 26th revenue stream | Preserve identifiers and complete other known requirements | Full historical requirement and all-26 completion claims |
| Private Replit and DNS | Portable services, migrations, contracts, local builds and recovery | Deployed tree comparison, public HTTPS, always-on uptime and production restore |
| Stripe and business provider accounts | Typed adapters, configuration validation, sandbox/contract harnesses and deterministic state logic | Provider-approved publishing, commerce, delivery, ads, settlement and permission revocation |
| Checkmarx tenant/project and recent scan | Local security regression, source review and dependency analysis | Checkmarx-specific finding disposition. No Checkmarx credential is currently stored in the session |
| Native signing and Unreal project/assets | Portable device protocols, packages and mock protocol conformance | Signed distribution, physical-device and real-character acceptance |
| Financial legal owner and custody mandate | Isolated simulated accounting and allocation | Live custody, transfers and reinvestment |

The requested website audit belongs to the exposed application surface. Capture failure to reach the public host explicitly, and audit a runnable local candidate for code-level findings. A local website score cannot establish public production readiness.

The requested automation discovery informs repeatable acceptance and operational checks. Existing CI and ASH scheduled operations are the starting point. Any additional externally scheduled automation remains a separate reviewable action and must preserve this phase sequence.

## Phase 0 checklist

- Revalidate source and PR heads against the audit.
- Preserve all current directive clauses and old requirement identities.
- Assign phases, source seams and acceptance gates.
- Record every business's ten lifecycle stages and all named revenue streams.
- Identify missing historical specifications explicitly.
- Produce and inspect the architecture diagram.
- Validate the files, requirement IDs, phase order, evidence classification and source references.
- Mark only Phase 0 accepted after these artifacts pass their checks, then start Phase 1.
