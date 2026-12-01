# ASH development roadmap

The November 30 expansion and final master directives extend the November 26 roadmap. Continue from the existing candidate and reuse the current brains, tools, schemas and clients. Historical builds keep their original IDs in the [001–057 register](ash-master-directive-audit.md#3-historical-build-register-001057). The seven phases below are delivery phases. The November 30 reconciliation below updates the earlier inventory without changing historical build identities.

**Public launch readiness** means one verified release of the paid platform with signup and billing opening together. Private staging, provider test accounts and recovery drills precede that release. **Full ASH vision completion** tracks the entire roadmap, including the independent economy, cross-device and Unreal work. Record the status and evidence per capability. Passing release acceptance does not establish a percentage for the full vision.

## Current capability coverage

Status vocabulary includes **Implemented and verified** (state the environment and scope), **Implemented but unverified**, **Partially implemented**, **Planning only**, **Not implemented**, **Blocked by dependency**, and **Requires owner authorization**. The table below preserves the November 26 baseline. The November 30 reconciliation records changes through [55cf785](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/commit/55cf785b123a54334f817b5845cbc00a9374b0ef) on [PR #43](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/43). Local CI, sandbox browser checks, provider sandbox checks and production checks are distinct evidence.

| Subsystem | Status and current evidence | Work remaining |
|---|---|---|
| Accounts, auth, signup, verification, marketplace, subscriptions and credits | Partially implemented for launch. Core routes and authorization tests exist. | Verify tenant boundaries, real email delivery, account lifecycle, billing and support on staging. |
| Executive Brain, Brain Registry and historical reasoning, context, knowledge, planning, observation and reflection engines | Partially implemented. Registry and pipelines exist. Some normal entry points use other orchestration paths. See the historical register. | Reuse one ASH entry path and verify each registered engine in real workflows. |
| Specialist Brain Network and AI Workforce | Partially implemented. Five tool-using specialists and per-business staff in the candidate. | Durable delegation, permissions, assigned queues, performance and recovery evidence. |
| Persistent Memory and Knowledge | Partially implemented. User and business memory, research records, redaction and isolation tests. | Evidence retrieval on each surface, data lifecycle and cross-device continuity. |
| Research Lab, Opportunity Scanner and scheduled research | Partially implemented. Three optional or fallback retrieval integrations, seven-topic cadence, separate chat and income-plan research. | One shared evidence service, live provider proof and open-ended opportunity discovery. |
| Universal Goal Engine and Income Missions | Partially implemented. Candidate parses goals, compares opportunities including new types, and creates approved missions. Earlier private browser test used live AI research and a local database. | Typed milestones, verification criteria, cost, resources and dependencies from plan through scale. |
| ASH Control, Approvals and durable execution | Partially implemented. Main tool path and missions enforce owner rules and persist in Postgres. | Same checks on Builder, connector, custom API, scheduler and device paths. Prove stop, pause, revoke and duplicate prevention after restart. |
| Venture Factory, Empire, Business Type Registry, Income Streams and Asset Vault | Partially implemented. Candidates create workspaces, staff, memory and ledger. Empire records businesses, income streams and assets. | Execute complete venture workflows and store one authoritative record per asset with links from each relevant view. |
| Builder, websites, applications, commerce, CRM, customer support and automation | Partially implemented. Builder, connector and launch modules cover selected actions. | Evidence-backed build, test and launch, followed by recurring delivery and operations for each advertised business model. |
| Capability Registry, Connections Hub and integration synchronization | Partially implemented. Action lists, connection readiness and declarative custom APIs exist. | Authoritative action contracts, provider authorization, verified account readiness, revocation, and owner-tested registration. |
| Revenue, expenses, subscriptions, creator payouts and ledgers | Partially implemented. Stripe balance imports cover charges, refunds, disputes and reversals. Missions and the Venture ledger deduct imported USD transaction fees from recorded net. | Reconcile payouts, settlement, account-level fees, legacy and manually recorded fees, and other providers. Verify actual provider events in test mode. |
| Continuous Learning, Economic Memory for user businesses and Growth | Partially implemented. Daily outcome jobs and candidate weekly strategy reviews exist. | Evidence-based experiments, next-decision replay, safe scaling limits and versioned rollback. |
| ASH's independent ventures, Revenue Engine and accounting | Planning only as a distinct economy. User finance and Venture modules provide reusable components. | Isolated ownership model, books, sandbox provider adapters and separate economic memory. |
| ASH wallet, treasury, capital allocation, reinvestment, self-sustainability and Capital Deployment Bridge | Requires owner authorization for live custody and transfers. Provider-independent design remains in scope. | Simulated double-entry ledger, budget/risk controls and approval/audit records. Owner decides ownership, custody and compliance before live activation. |
| Shared ASH chat and ASH Live | Partially implemented. Candidate text, voice and page continuity passed Chromium sandbox suites. | Production WSS and real voice/provider proof, streaming speech and durable cross-device history. |
| Mobile, browser install and Windows companion | Partially implemented. Expo client, PWA install surface and remote Tauri shell exist. Supported native local operations are not implemented. | Device builds, signed installer, approved actions on scoped apps or files, visible logs and immediate revocation. |
| Unreal digital human | Blocked by dependency for actual character verification. Owner confirms the Unreal project exists separately. Web placeholder, command-center endpoints and ASH Live contract are present. | Use the existing project for adapter, session, transcript, lip sync, animation and mission-event tests. |
| Replit, backup, recovery and monitoring | Partially implemented. Local migrations, readiness, restore, workers and alerts passed prior checks. | Read actual deployed SHA and config, verify hostname and ingress, exercise migration, recovery and load on a protected copy. |

## Phase 1 — Integrate and stabilize

### Nine-PR sequence

The branches already form a local candidate above the last confirmed GitHub main, [9ac901b](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/commit/9ac901be8104163e56d4b271fdb2d80151fb6c23). The exact dependency order is [#33](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/33) safety and payment → [#34](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/34) income missions → [#35](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/35) capabilities → [#36](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/36) custom APIs → [#37](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/37) Venture Factory → [#38](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/38) launch adapters → [#39](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/39) strategy reviews → [#40](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/40) ASH Live → [#41](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/41) shared ASH conversation.

1. Confirm all nine heads and their ancestry at the release freeze. Record the private Replit deployed SHA, branch, runtime, migration ledger, ingress and workers. Preserve any unpushed Replit work on its own branch.
2. Compare that branch with the candidate in an integration branch. Resolve differences without discarding features, then run CI and protected staging with the combined revision. Verify HTTP, WSS, scheduler/worker behavior, credit accounting and provider health.
3. Rehearse backup, restore, baseline and additive migrations against the protected copy. Replace production schema push with versioned migrations after confirming the baseline. Record the rollback revision, compatible database state and recovery timing. See the [Replit handoff](REPLIT-HANDOFF.md).
4. Land the stack in dependency order when its backend gates pass. Verify each next PR targets the already integrated base and preserves its changes. Record and test the final release SHA if the merge process changes it. Keep public signup and billing closed through Phase 7.

### Critical launch blockers

| Blocker | Closure evidence |
|---|---|
| Apex HTTPS, www routing, deployed SHA and runtime | Canonical HTTPS and redirect, deep links, WSS and readiness from external networks on the known candidate. Verify runtime parity with CI. |
| Generated previews, sites and applications share too much trust | Opaque or isolated origin for generated content, restricted trusted analytics/form handling, and tests proving no access to authenticated app state or other businesses. |
| Inconsistent authorization and legacy browser credential flow | A server policy check at each action entry point and again at dispatch, tenant and target scoping, approval and stop coverage. Use provider-supported authorization and remove the legacy credential-retrieval flow. |
| Credential exposure, repository visibility, dependencies and webhook sizes | Owner confirms rotation and repository visibility review. Patch production dependencies and verify bounded webhook parsing and signed provider traffic on staging ingress. |
| Paid entitlements and payroll/payouts | Link entitlement to settled payment, reconcile duplicate and out-of-order events, verify refund, dispute, cancellation, renewal and creator payouts against Stripe. |
| Revenue integrity | Keep currencies distinct, reconcile provider fees and reversals, reconcile expenses once, and prove deduplicated ingestion never skips a failed record. Label data freshness and distinguish actual, estimate and sandbox. |
| Provider action retries and completion claims | Durable execution record, provider verification and reconciliation on timeout or restart. Do not mark a step complete on an AI message alone. |
| Public claims and customer acceptance | Omit unsupported earnings and counts from public pages. Prove the Leaderboard and Success Wall use only verified production records before promoting them as evidence. Verify account flows, alerts, accessibility, capacity and recovery on the candidate. |
| Signup and billing activation | Verify server-side controls for public registration and new checkout before staging. Confirm restricted access before release and open public signup and billing together only after exact-candidate acceptance. |

## Phase 2 — Unify research, goals and execution

- **Research.** Route Chat, Builder, Research Lab, specialists, Venture Factory, missions, scheduled research and both opportunity lanes through the existing Research Engine and provider abstraction. Keep OpenRouter for models. Use official retrieval APIs with quota, budget and failover controls. Persist provider, timestamp, citation URL, finding and confidence in existing research records. Cross-check important claims, merge duplicate sources, distinguish contradictory evidence and surface freshness. Keep the seven-topic scan as a baseline and use fresh demand and market signals to discover unfamiliar models.
- **Goal and persistent mission.** Use the existing Executive Brain, income plans and mission runner. One lifecycle runs from goal through research, opportunity comparison, plan, authorization, build, test, launch, operate, measure, learn, improve and scale. Store business, target, budget, resources, limits, team, dependencies, typed action, completion criteria, receipts, financial measures, learning and next scheduled action. Atomic claims and leases protect multi-worker execution. Recover after logout and restart, and record blocked owner steps.
- **Action verification.** Issue a durable operation ID before an external call. Record actor, account, business, budget and exact approved action. Check permissions and connection at dispatch. Use provider idempotency keys or reconciliation before retry, with explicit uncertain, confirmed and cancelled states. A stop prevents new dispatches. Work already accepted by a provider is reconciled and reported. Link the verified receipt to the mission and authoritative asset.

## Phase 3 — Complete real business creation and operations

- **Reusable actions.** Bind create offer, build asset, price, take payment, acquire customers, deliver, support, measure and improve to typed provider-backed actions in the same registry. Separate account readiness from verification evidence for the exact action and execution surface.
- **Capability expansion.** Search the registry and official provider API docs first. Draft declarative integrations, test with scoped sandbox accounts and get owner approval before registering a version. Any new code is reviewed and tested in isolation before release. Browser support uses explicit, bounded actions on authorized first-party or test surfaces. Secrets and production activation stay in approved provider flows.
- **Venture Factory.** Extend existing workspace bootstrapping through demand validation, product development, branding, checkout, publishing, support and growth. Allocate specialist work and attach receipts to existing asset records. Use the registry to flag missing capabilities and resume eligible work after resolution.
- **Recurring operations.** SaaS runs health, subscriber and support queues. Commerce runs catalog, order, inventory and fulfillment queues. Newsletter and membership run content, subscriber and renewal queues. Digital products run delivery and updates. Services run lead, project and quality queues. Affiliate workflows track content and verified commissions. Store owner limits, intervals, alert conditions, retries and next run.

## Phase 4 — Expand learning and scaling

Run daily outcome jobs over recorded hypotheses, baselines, periods, costs, actions, results, sample sizes and confidence. Reuse private lessons only within the permitted owner scope. Publish vetted aggregate patterns only when the data can be safely shared. Compare each subsequent decision against the baseline and prior strategy. Retain, revise or retire lessons based on repeatable evidence. Version prompts, tools, workflow definitions and decision policies and test rollback. Use measured net margin, conversion, retention, acquisition cost, demand, capacity and available budget to decide growth. Keep spending changes within authorized caps.

## Phase 5 — Complete independent economic intelligence

Develop a sandbox-first economy with separate venture ownership, opportunity queues, accounting, economic memory and risk controls. Reuse Venture and finance components through scoped interfaces. Use a provider-independent double-entry ledger and simulated wallet. Record allowed capitalization sources, obligations, cash-flow forecasts, eligible expenses and reinvestment proposals. Add an approval and reconciliation boundary for the Capital Deployment Bridge. Keep customer assets separate. Owner decisions on entity, custody, geography, risk, legal and transaction controls are required for live operations.

## Phase 6 — Complete shared interfaces

Keep one authenticated ASH session and mission source across web chat, voice, mobile, desktop and Unreal. Verify session isolation, retention, reconnect and sign-out behavior. Use the existing ASH Live event contract for text, audio, expression and mission status. Register Windows devices with revocable, scope-limited access, visible logs and Stop. Use approved device operations for files and apps. Validate the real character in the separate Unreal project with shared text and voice, authentication, events, lip sync, movement and mission views. Record the adapter commit, compatible project version, character asset and animation interfaces needed for acceptance.

## Phase 7 — Exact-candidate acceptance and one public release

Use actual test providers where applicable. Record release SHA, test environment, account, authorization, action IDs, provider receipts, measured outcomes and failure/recovery evidence with secrets redacted. Mocks support regression testing. Provider acceptance requires provider evidence. Every end-to-end business case verifies a continuing operation after logout and worker restart.

| Scenario | Evidence required |
|---|---|
| A. Digital products | Approved offer, published product, paid test checkout, digital delivery, refunds and reconciled ledger. |
| B. Physical commerce | Product and inventory updates, order, fulfillment, settlement and fees or refunds. |
| C. SaaS | Build and test software, verified sandbox deployment, account access, subscriptions, operating checks and recovery. |
| D. Newsletter or memberships | Content publishing, signup and subscriber operations, scheduled work, billing where supported. |
| E. Services and lead generation | Offer, landing page, consent-aware lead and CRM records, authorized follow-up, service delivery and invoice workflow. |
| E2. Affiliate | Approved program link, published content, attribution and verifiable test commission through a suitable provider. Mark blocked if a provider has no supported test flow. |
| F. Unfamiliar income model | No starter blueprint, researched alternatives, new registered type, missing capability handling, approved integration and provider action. |
| G. Persistence | Continue across logout, worker restart and reconnect. Verify lease recovery, uncertain response reconciliation and no duplicate action. |
| H. Learning | Show that a measured result changed the next decision. Cover successful, failed and insufficient-evidence outcomes. |
| I. Payments and finance | Test checkout, renewal, cancellation, refund, dispute, failed renewal and payout. Replay duplicates and out-of-order events and verify currency, fees, totals and entitlement history. |
| J. Authority and isolation | Verify all four ASH levels, revocation, disconnect, emergency stop, user/business isolation, payload bounds and generated content isolation. |
| Platform release | Canonical HTTPS, deep links, WSS, signup, verified email, reset, logout, credits, quotas, readiness, worker capacity, monitoring and alert receipt, backup/restore/rollback, browsers, accessibility, mobile and advertised voice. |

Publish the capability catalog from the action registry with examples, supported providers and readiness, permissions and proof. Mark unverified features explicitly. Open public signup and billing together only after the release checklist and acceptance matrix pass.

## Owner actions and dependencies

1. Supply access to the private Replit project and domain controls or export the deployed revision/configuration and a protected database snapshot. Preserve local Replit work. Apply domain changes through the authorized owner account if access cannot be delegated.
2. Confirm GitHub visibility and rotate exposed bootstrap, admin and OpenRouter credentials through authorized secret stores. Confirm session invalidation. Plan any encryption key change with migration of existing encrypted credentials.
3. Provision separate staging credentials for OpenRouter and enabled search, email, voice, Stripe and other test providers. Complete Stripe Connect and provider-admin consent or identity checks. Use test modes for acceptance and configure production signing secrets securely.
4. Supply access to the separate Unreal project, compatible character/animation assets and signing accounts for supported native distribution.
5. Decide legal ownership, custody and controls before enabling ASH's independent economy with real assets. Complete identity, provider agreements and bank authorizations personally where required.
6. Confirm the exact release candidate, evidence and recovery window before opening registration and billing.

## November 30 directive reconciliation and next implementation

### 1. Current subsystem evidence

The local rehearsal covered fresh migrations and repeat seeding, a Replit-style baseline with existing payment records, and backup and restore of 572 tables. The API started under Node 20 with database readiness. The five PR #43 findings below have fixes and regression coverage. Deployment and sandbox acceptance require separate evidence.

| Subsystem | Current classification | Evidence and precise remaining work |
|---|---|---|
| Research and opportunity intelligence | Partially implemented | `search-providers/`, `research-engine/`, `income-missions/` now share retrieval for chat, plans and Research Lab. Tavily, Serper and Perplexity fallback preserves provider, timestamps and source links. Two live Perplexity plan runs each saved 15 sources. Continuous research and opportunity jobs exist. Unbounded search-engine access, opportunity scoring calibration and provider-wide acceptance remain open. |
| Natural-language goals and persistent income plans | Partially implemented | `income-missions/` compares opportunities, accepts new business types, saves evidence and creates a mission after approval. Two live-research plans reached local missions. Typed dependencies, acceptance conditions, resource estimates and launch-to-operation proof remain open. |
| Executive Brain and historical engines | Implemented but unverified | Brain registry, context, reasoning, knowledge graph, reflection and planning modules remain in place. End-to-end evidence for each historical engine and consistent entry-point participation remain open. |
| Specialist network and AI Workforce | Partially implemented | Tool specialists and business staff records exist. Durable assigned responsibilities, queue recovery, measurable output quality and provider-backed delivery remain open. |
| ASH Control and approvals | Partially implemented | Four control levels, scoped credentials, approvals, spend checks and cancellation have regression coverage. Approved mission tools now use the durable journal. Full surface-wide budget reservations, emergency-stop proof and real-provider revocation acceptance remain open. |
| Mission execution and recovery | Partially implemented | PostgreSQL leases, bounded advisory-lock connections, saved tool outcomes, exact owner confirmation and safe retry obligations have regression coverage. Load, worker-restart and live-provider evidence remain required. |
| Empire, Venture Factory, income streams and Asset Vault | Partially implemented | Business workspaces, staff, memory, streams and ledgers exist. Each business lifecycle must still prove asset creation, launch, customer delivery, continuing operations and measured improvement. |
| Capability Registry and custom integrations | Partially implemented | Searchable skills show providers, examples, readiness and execution location. Video readiness respects active HeyGen and Runway keys. Declarative HTTPS integrations support read-only testing and owner approval, with explicit preflight and transport outcomes. Isolated software engineering, approved executable tools and general browser fallback remain open. |
| Builder and launch tools | Partially implemented | Supported launch actions cover WordPress, Shopify, Stripe checkout, Beehiiv, Mailchimp, Twitter, LinkedIn and Cloudflare. Checkout requires an explicit USD price and saves the result in the Asset Vault. Live provider acceptance, arbitrary application development/deployment and complete delivery workflows remain open. |
| Commerce, CRM, support, content, marketing and automation | Partially implemented | Connector and Builder actions exist for selected providers. Background actions recheck the account, business, and credentials at execution. Recurring actions held by ASH Control stay enabled for the next scheduled run. Calendar posts explicitly scheduled by their owner carry that authorization. Older posts have no recorded source and follow the ASH publishing policy until the owner reschedules them. Supplier management, inventory, fulfillment, subscriber lifecycle, consent-aware follow-up, customer support and service delivery each need verified recurring workflows. |
| Subscription billing and marketplace entitlements | Partially implemented | Regression tests cover refunds, disputes, renewals, duplicate/out-of-order events and payment-linked access. Stripe test-mode acceptance, creator settlement and legacy payments without references require reconciliation. |
| Business financial reporting | Partially implemented | Stripe imports payments, refunds, disputes, and failure and reversal entries from the balance feed. The venture ledger and mission dashboard deduct imported USD transaction fees from recorded net. Gumroad and PayPal retain their reconciliation rules. Remaining work includes provider payout and settlement matching, account-level fees, taxes, statement reconciliation, and legacy adjustments. |
| Measured learning, strategy and growth | Partially implemented | Daily measured outcomes, lesson confidence and strategy reviews exist. Income plans and reviews consult lessons. Full experiment records, sample sizes, causality checks, policy version rollback and a measured next-decision acceptance run remain open. |
| ASH independent economy | Planning only | User-business components are reusable foundations. Separate legal ownership, books, ventures, economic memory, independent revenue and operating-cost funding remain undeveloped. |
| Treasury, wallet and capital deployment | Planning only | Provider-independent design is specified below. Live ownership, custody, keys, withdrawal authority, compliance and provider approvals require owner decisions. |
| Shared web conversation and ASH Live | Partially implemented | Signed-in text/voice continuity, reconnect, microphone controls and memory approvals passed earlier Chromium sandbox tests. True streaming transcription, live voice quality and durable cross-device continuity remain open. |
| Desktop, PWA and mobile | Partially implemented | PWA and Expo clients exist. An unsigned Linux x86-64 Tauri package built and loaded a local page. HTTPS installer URL configuration exists. Signed Windows/macOS/Linux distribution, native scoped operations, stop/revoke logs and mobile acceptance remain open. |
| Unreal digital human | Blocked by dependency | ASH Live protocol, command-center endpoints and dashboard placeholder exist. Actual project, compatible character, animation/lip-sync interfaces and rendering transport are required for adapter verification. |
| Production, security and operations | Partially implemented | Generated-page isolation, authority checks, webhook size/signature preservation, rollout gates, local migration and restore rehearsal, and monitoring code exist. Both public hostnames failed HTTPS from the test environment. Private Replit revision/configuration, production recovery, alert delivery, load and device acceptance remain unverified. |

### 2. Numbered roadmap and Project Helix reconciliation

Both attached directives remain active. The following crosswalk covers all 28 expansion items and all 30 final directive sections. The original Builds 001–057 remain individually listed in the historical audit. Build 042 requires the missing source specification. Recover it from the owner archives before assigning behavior or declaring it complete.

| Expansion item | Final directive sections | Existing implementation and next dependency |
|---|---|---|
| 001 Purpose | 1, 2, 25 | Goal → researched plan → authorized mission is the principal entry flow. Complete lifecycle execution and evidence. |
| 002 Financial objectives | 8, 25 | Income plans and dashboards exist. Extend typed milestones, dependencies, resources and verification criteria. |
| 003 Open-ended business intelligence | 7, 9, 10, 13 | Expandable type registry and unknown-type plans exist. Verify new supported action paths for unfamiliar opportunities. |
| 004 Opportunity discovery | 6, 7 | Research and scanner jobs exist. Persist demand, competition, costs, risk, scalability and capability evidence consistently. |
| 005 Business creation catalog | 9, 11, 13, 24 | Reuse capabilities across the families below. Each advertised action requires its own acceptance evidence. |
| 006 Venture Factory | 11, 24 | Workspace/staff/memory/ledger foundation. Complete specification, build, launch, customer delivery and operations. |
| 007 Engineering intelligence | 9, 10 | Builder and generated assets exist. Isolated build/test/deploy/maintenance workspaces, version history and reviewed release promotion remain open. |
| 008 Capability expansion | 10, 20 | Registry, missing requests and approved declarative APIs exist. Add isolated code-tool development and constrained browser workflows. |
| 009 Specialist network | 9, 11, 24 | Tool specialists exist. Persist assignment, outputs, review, least privilege and recovery. |
| 010 Marketing and acquisition | 12, 15 | Selected email/social/page/CRM actions exist. Verify consent, attribution, acquisition costs, retention and authorized optimization. |
| 011 Ongoing business operations | 12 | Scheduler and mission foundation exist. Complete per-business recurring responsibilities, work queues and provider verification. |
| 012 Financial intelligence | 17 | Provider sync and scoped ledgers exist. Complete fees, settlements, refunds, liabilities, cash and profitability. |
| 013 Treasury and wallet | 16 | Planning only. Build simulated books and authorization architecture before a live bridge. |
| 014 Reinvestment and scaling | 15, 16 | Recommendations and reviews exist. Add evidence-driven allocations, reservations, exposure limits and rollback. |
| 015 Learning and improvement | 14 | Outcome jobs and lessons exist. Complete experiment provenance, sample size and measured next-decision proof. |
| 016 Scheduling and availability | 12, 18, 27 | Persistent jobs, mission leases and scheduler exist. Verify capacity, restart, uncertainty and cancellation under load. |
| 017 Humanlike communication | 21, 25 | Shared chat and voice simulator exist. Complete streaming, cross-device continuity and live voice acceptance. |
| 018 Unreal | 23 | Shared protocol and placeholder exist. Verify adapter against actual project and assets. |
| 019 Desktop/device intelligence | 21, 22 | Remote native shell and PWA exist. Scoped local actions, device registration and signed releases remain open. |
| 020 Organization and Asset Vault | 24 | Existing business/stream/asset records remain authoritative. Add missing relationships and views during each workflow implementation. |
| 021 Operating authority | 5, 18, 27 | Control/approval/credential policies exist. Complete provider/action budgets and every execution-surface acceptance case. |
| 022 Execution evidence | 13, 18, 20, 26 | Journal and provider-linked finance exist. Attach verification criteria and provider receipts to every released capability. |
| 023 Recovery | 18, 27 | Leases, saved results and reconciliation exist. Fix the review gaps and prove outage/restart behavior. |
| 024 Production readiness | 3, 4, 5, 17, 19, 27 | Existing eight launch work packages remain mandatory. See blocker list and runbooks. |
| 025 Lifecycle tests | 13, 26 | A–J matrix below includes multiple independent ventures and every business family. Provider acceptance remains open. |
| 026 Original roadmap | 2, 28 | Historical 001–057 register, Helix loop and this crosswalk preserve all requirement identities. |
| 027 Release strategy | 3, 28, 29 | One public opening of signup and billing after staging and acceptance. Maintain full-vision backlog through all seven phases. |
| 028 Required outputs | 30 | These sixteen sections provide the requested reconciliation and implementation order. Continue authorized repository work after delivery. |

Project Helix follows RESEARCH → UNDERSTAND → PLAN → EXECUTE → MEASURE → LEARN → IMPROVE → REPEAT. Retrieval and evidence persistence implement part of Research. Plans implement part of Understand/Plan. Allow-listed tools and missions implement part of Execute. Provider sync supplies part of Measure. Outcome jobs, lessons and reviews implement part of Learn/Improve. Persistent recurring operations and a measured second decision across business models are still required to verify the full loop.

Catalog coverage remains open across e-commerce/retail, software/technology, digital products, affiliate/performance marketing, media/publishing, online services/agencies, and marketplaces/communities. Shopify or WordPress actions provide reusable components within those families. WooCommerce, sourcing, fulfillment, software licensing, courses, referral attribution, media licensing and community moderation each need their own supported workflow and evidence. A new business type can use the registry without introducing a separate execution engine.

### 3. Exact integration sequence

GitHub on November 30 confirms eleven open dependent PRs. The original nine-PR sequence remains [#33](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/33) → [#34](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/34) → [#35](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/35) → [#36](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/36) → [#37](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/37) → [#38](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/38) → [#39](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/39) → [#40](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/40) → [#41](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/41). Follow with [#42](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/42) and [#43](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/43). The current candidate already contains their code through branch ancestry. Merging and deployment require the corresponding authorization. Compare the deployed Replit tree and database before applying the integrated release.

### 4. Critical launch blockers

1. Restore valid HTTPS for apex and www, verify canonical redirects, deep links and WSS from external clients.
2. Reconcile private Replit code, release SHA, environment, migrations, worker topology, production schema and retained data.
3. Verify provider receipts, retry and reconciliation behavior across worker restarts, mission capacity under load, and server-side policy on the exact deployed candidate.
4. Exercise Stripe test checkout, renewal failure, refund, dispute and creator payout, with duplicate/out-of-order events, settled fees/currencies and entitlement checks. Reconcile legacy payments without references.
5. Complete provider-backed business lifecycles, continuing operations and a measured second strategy decision in the acceptance matrix.
6. Verify owner-controlled credential rotation, repository visibility and existing-account/session lifecycle. Validate dependency audit findings on the exact lockfile.
7. Verify backup/restore/rollback, monitoring and alert receipt, rate/AI limits, load, browsers, mobile accessibility and advertised voice on the deployed candidate.

`PUBLIC_ROLLOUT_OPEN` keeps production registration and new checkout closed by default. Verified acceptance testers and administrators can test before the single public rollout. Record each blocker with its evidence before the owner opens registration and billing together.

### 5. Research consolidation design

Keep `search-providers/` as the common retrieval boundary and `research-engine/` as the structured synthesis layer. Use the existing credit check before retrieval. Preserve query purpose, source URL, provider, retrieval timestamp and confidence with the resulting plan or research record. Distinguish factual source statements, model estimates and insufficient evidence. Empty retrieval fails explicitly. A response with findings and zero links must disclose that source verification is unavailable. Fallback only uses configured providers. Extend open-ended discovery through research queries and capability assessment without restricting it to the business-type seed catalog. Add provider adapters through this boundary when their API, terms and credentials are available.

### 6. Reusable business execution architecture

Route goal → evidence → plan → business/type/streams → capability checks → approved mission → existing tool dispatcher → journal → provider → result/asset/ledger → review. Reuse `income-missions`, `venture-factory`, `empire`, `ash-agent`, `ash-control`, `capabilities`, `custom-integrations`, `launch` and `revenue`. Offer, product, website, pricing, checkout, acquisition, delivery, support, measurement and improvement are capability compositions. Add typed inputs, outputs, authority kind, resource estimate, provider verification and version to existing action contracts. Keep business ownership, scope and current permissions enforced at execution time. Store an asset once and reference it from every relevant view.

### 7. Persistent mission architecture and immediate design

Keep PostgreSQL mission steps, leases, logs and approval IDs. Durable action intent is written before an external call. A successful result replays on retry. An uncertain result blocks execution until the owner reconciles the destination. Completion requires tool evidence or explicit owner confirmation of the whole milestone.

- Bound mission admission across polls and acquire long-lived advisory locks through a separate bounded connection pool so model calls cannot occupy the application database pool.
- Persist each owner-only request on its exact pending step. On Resume, an explicit confirmation carries the request timestamp and a completion note. A stale request or a general note leaves it open. Confirming a prerequisite resumes the remaining work and requires new tool evidence. The owner can separately attest that the whole milestone is complete.
- Retain a `retry_required` action after the owner confirms no side effect occurred. Keep its canonical key and tool identity so unrelated saved successes cannot complete the step. Include retry obligations in the model context and require that action to succeed. Recheck current authority on its next attempt.
- Load active video credentials separately from connector IDs so readiness agrees with the existing media execution path.
- Propagate an explicit preflight marker for custom-integration validation failures before transport. Keep uncertain network/provider errors in reconciliation.

These are additive JSON step fields, compatible with existing missions. The API continues to return mission state through existing owner-scoped routes. Regression tests must cover old records, pause/resume, owner isolation, retry obligations, concurrent missions, expired credentials, missing parameters and uncertain transport outcomes.

### 8. Dynamic capability expansion architecture

Use the existing capability catalog and missing-capability requests as the discovery queue. Inspect installed tools, research official APIs, define a scoped declarative action, run a real read-only sandbox test, obtain owner approval and register its version. Browser workflows require a supported bounded adapter and session revocation. New executable code requires an isolated workspace, limited credentials/resources, tests, code review and an approved release. Persist test evidence and compatible tool version before activation. An approved API definition establishes permission to call declared actions. Each external action still requires its own operational verification.

### 9. Venture Factory completion plan

Extend the current workspace/staff/memory/ledger transaction through opportunity evidence, demand validation, competitor analysis, financial feasibility, product specification, specialist assignments, build/test, branding, payment configuration, authorized launch, acquisition, delivery and ongoing work. Associate outputs with existing asset IDs and originating mission/action IDs. Verify every transition and leave failed/blocked stages visibly incomplete. Complete one provider-backed family at a time while preserving the acceptance obligations for every requested family.

### 10. Recurring business operations plan

Reuse the durable job worker and mission runner. Add per-business operating policies, cadence/event triggers, action responsibilities, budgets, lease/retry state and next-review time. Scheduled work must recheck account status, business scope, provider connection and ASH Control. Avoid overlapping duplicate operations and carry uncertain effects into reconciliation. SaaS needs uptime, bug/subscription/support workflows. Commerce needs inventory, suppliers, orders, fulfillment and returns. Publishing needs content/subscriber/sponsorship operations. Services need consent-aware lead qualification, delivery, invoicing and retention. Affiliate businesses need link health, attribution and verified commission sync. Each family must pass logout/restart/recovery tests with its provider.

### 11. Learning and scaling architecture

Extend existing recommendations, measured outcomes, lessons and strategy reviews with hypothesis, baseline, measurement window, action IDs, cost, sample size, observed result, confidence, outcome, lesson references and next decision. Use verified, currency-aware financial inputs. Retire repeated failures and retain insufficient-evidence outcomes explicitly. Scope private learning to the owner and business. Version workflow/prompt/tool/decision-policy changes through reviewed releases with rollback. Growth actions consume measurable margin, retention, acquisition cost, capacity and available capital. Reserve approved resources before spending and reconcile actual costs afterward. Test a changed next decision using a known measured outcome.

### 12. Independent economy and treasury development plan

Planning is provider-independent and retains ASH Opportunity Scanner, Independent Revenue Engine, Venture Factory, Treasury, Cryptocurrency Wallet, Economic Memory, Capital Allocation, Reinvestment, Self-Sustainability, Financial Accounting, Risk Management and Capital Deployment Bridge as explicit requirements.

Reuse business and action components with a separate economic-owner scope, separate books and explicit operator permissions. Proposed ledger accounts represent cash, pending settlements, liabilities, fees, expenses, revenue and capital by currency. Immutable journal entries need balanced postings, source references and unique idempotency keys. Simulated wallet adapters implement balance, reserve, commit, release and reconciliation. Allocations record hypothesis, available settled funds, exposure, spending limits, approvals and actual outcomes. The self-sustainability view compares eligible realized income against operating costs. Economic memory links those decisions to outcomes. The bridge selects only a configured provider and revalidates permissions, reservations and emergency stop before execution.

Implement and test simulated books and controls after the current user-finance foundation is reconciled. Live custody, keys, transfers and withdrawals remain dependent on explicit legal ownership, custody, provider, compliance and withdrawal-authority decisions. This section defines planned architecture. No treasury implementation or financial-transaction capability is established by this document.

### 13. Cross-device and Unreal status

Use the same authenticated conversation and business/mission sources in every client. Preserve opt-in microphone behavior and stop audio on sign-out. Persist conversation selection and authorized memory for cross-device reconnection. Build and test the Expo application on supported devices and exercise real WSS and voice providers. The Tauri wrapper needs signed releases plus a registered-device companion for scoped files/apps, logs, emergency stop and revocation before device actions are advertised.

Unreal acceptance requires the project repository/export, Unreal version and target platform, character mesh/rig/materials, animation blueprint and state interface, facial blendshape/viseme mapping, audio synchronization expectations, and the selected Pixel Streaming or native rendering transport. Bind those to the ASH Live authentication/events and existing command-center snapshot. Verify listening, thinking, speaking, working, transcript, expressions, lip sync, movement, reconnect and mission status against the same conversation.

### 14. Exact owner actions and external integrations

The owner supplies private Replit access or a deployed code/config export and protected database copy, domain controls or makes the TLS/DNS changes, and authorizes the eventual merge/deployment. The owner verifies repository visibility and rotates exposed bootstrap/admin/OpenRouter credentials through secret storage. Stage encryption-key changes with credential migration. Supply separate test credentials/consent for enabled search, AI, email, speech, publishing, commerce, domain, payment and deployment providers. Complete provider identity, bank and Stripe Connect requirements. Supply signing accounts and actual Unreal assets/project. Decide legal ownership/custody/withdrawal controls before a live economic bridge. These dependencies do not prevent repository fixes, simulated financial architecture or isolated tests.

### 15. Complete acceptance matrix and evidence protocol

The Phase 7 A–J matrix above remains mandatory. It includes digital products, commerce, SaaS, newsletters/memberships, services/leads, affiliate, unfamiliar business, persistence, learning, finance and authority/isolation. Add a multiple-venture run proving separate credentials, budgets, assets, customer records, ledgers and missions. Verify each revoked/disconnected/paused/emergency-stopped path prevents subsequent actions. Exercise resource exhaustion and database/provider failure while other missions remain active.

Record exact candidate SHA, environment, provider/test mode, authorization scope, action and receipt IDs, asset/transaction references, observed outcomes and recovery evidence. Automated mocked-provider tests verify code behavior in their named scope. Actual sandbox/provider receipts are required for integration acceptance. Deployed readiness also requires signup/verification/reset/logout, credit billing/limits, webhook delivery, migrations, backup/restore/rollback, worker health, alerts, HTTPS/redirects/deep links/WSS, browser/device/accessibility and advertised voice checks. The matrix remains open until each item has evidence or a visible dependency.

### 16. Dependency-ordered implementation and milestone tracking

| Order | Repository changes | Verification and completion condition |
|---|---|---|
| 1 | Repair mission admission/locks, owner confirmations, retry obligations, video readiness and integration preflight. | Regression tests, full backend suite, typecheck, builds and review. |
| 2 | Rehearse migrations, baseline/data backfills, backup/restore and Node 20 compatibility on this candidate. | Fresh and existing-data checks, exact table counts after restore, startup and readyz. |
| 3 | Extend existing action contracts and plan milestones with dependencies, resources and provider verification evidence. | Owner approval/revocation, uncertain action recovery and one complete reusable action chain. |
| 4 | Complete Venture Factory outputs and recurring operating policies through existing assets, jobs and missions. | Provider-backed family scenarios and multiple-venture isolation after logout/restart. |
| 5 | Complete fees, settlements, refunds, currency/stream attribution, payouts and financial freshness. | Provider test-mode reconciliation including duplicates and out-of-order history. |
| 6 | Complete experiment records and authorized growth/reservations using measured data. | Known baseline → action → observed outcome → changed decision and rollback. |
| 7 | Implement independent simulated books, wallet/reservations, allocation and economic memory. | Balanced currency-aware postings, replay/overdraft/isolation/stop tests. Owner decisions precede live bridge. |
| 8 | Complete desktop/mobile/voice/Unreal adapters using the existing shared ASH context. | Signed installer and device/provider/project acceptance for each supported surface. |
| 9 | Reconcile Replit and run the full deployed release matrix. | Exact SHA, provider receipts, recovery/load/security evidence and truthful advertised coverage before single public opening. |

Database changes should extend current schemas with typed milestone/operation/experiment and evidence relationships. Keep provider records immutable or versioned with idempotency constraints. Backend changes belong in the existing service boundaries. Frontend views should read the authoritative business/asset/mission/capability records. Worker changes reuse durable jobs and bounded mission concurrency. Each work package reports changed files, commands, observed results and remaining dependencies in its PR and completion report.

Public launch readiness requires the deployed acceptance conditions above. Full ASH vision completion additionally requires every historical build, expansion item, business family, independent economic component and supported device to meet its own operational evidence requirements. A full-vision percentage needs a defined, weighted capability inventory and verified evidence before it can be recalculated.

## Project Infinity expansion

The November 30 Project Infinity directive extends the phases above. This reconciliation covers its 24 sections and preserves Builds 001–057, Project Helix and the existing execution services. The GitHub checkpoint preceding these upgrades is `63c2f0702de3090c98d30c88b59ac947ffc50ad6`, the head of [PR #44](https://github.com/tylerstarks45-source/Starks-Blueprint-Execution/pull/44). Private Replit code and configuration still require reconciliation against that candidate.

### Goal and specialist upgrades

The income-mission engine now stores revenue or net-profit objectives, planning reserves, monthly running-cost limits, risk tolerance and existing resources in its existing objective JSON. Natural-language parsing recognizes common target, starting-budget, reserve, monthly-spend and risk phrases. Optional structured preferences on `/api/income-plans` and the `plan_income_mission` ASH tool override inferred values. The Missions form exposes those preferences and the saved interpretation for owner review. Ambiguous wording requires correction through the explicit fields when drafting a new plan.

Each opportunity can retain a demand, competition, feasibility, regulatory/risk and growth/automation assessment. Evidence links are restricted to URLs returned by the research provider for that plan. These links show the supplied sources. The assessment text and opportunity scores remain model-generated estimates whose underlying claims need validation.

Approval now checks estimated startup cost + one month of running cost + reserve against the starting budget, and checks recurring cost against the monthly planning limit. An unaffordable plan returns 409 and stays draft, with no new mission. The first-month window is an initial feasibility assumption. ASH Control continues to authorize individual actions, and actual cash, future liabilities, aggregate capital allocation and enforced reserve balances still need dedicated accounting. Net-profit progress uses recorded USD receipts after imported reversals, provider fees, business action spend and recorded business expenses. Unrecorded expenses leave the profit evidence incomplete.

`consult_specialist` accepts `custom` with a named discipline. It runs the existing agent loop with a read-only tool allowlist, the same owner identity, model routing, billing, mission controls and cancellation signal. The operations employee's pause applies to custom consultations. Foreign business IDs and cross-business delegation from a scoped mission are rejected. Five distinct consultations fit one turn, including all five existing disciplines. Identical consultations reuse their report, failed attempts consume the limit, and each specialist has three tool rounds. The last model response cannot execute another tool round. Custom consultations produce research and recommendations. Persistent specialist definitions, validated skills and software-deployment authority remain further work.

The schema additions are optional JSON fields, so this phase requires no new database migration. Existing revenue-only objectives continue to measure revenue. A rollback should preserve the objective JSON and use a compatible service revision that understands net-profit goals before resuming those missions.

### Coverage of all directive sections

Paths below are relative to `artifacts/api-server/src/lib` unless otherwise stated. Partial status means that substantial executable or acceptance work remains.

| Section | Existing services and this upgrade | Remaining implementation or proof |
|---|---|---|
| 1. Goal-driven intelligence | `income-missions`, `ash-agent/tools.ts` and Missions UI now carry the target metric, resources and affordability assessment into an approved persistent mission. | Rich typed milestones, dependencies, verified completion criteria and the complete provider-backed lifecycle. |
| 2. Open-ended business models | `empire/business-types.ts` and income-plan approval already register owner-scoped custom types. Planner prompts retain unfamiliar options. | Prove unfamiliar businesses can build, deliver and operate through authorized tools. |
| 3. Full business lifecycle | Missions, Venture Factory, capabilities, launch tools and strategy reviews cover portions of the lifecycle. | Connect and verify the entire research-to-recurring-operations chain for each advertised workflow. |
| 4. Opportunity discovery | `research-engine/opportunity-scan.ts` rotates seven broad topics. Plans compare goal-specific options with sources and new feasibility fields. | User-specific continuous discovery, evidence freshness, economics and rankings that adapt to available resources and measured outcomes. |
| 5. Self-education and skills | Shared search, learned patterns, capability requests and custom specialist research exist. | Isolated implementation and security testing, versioned skill validation, registration and measured reuse. A research report alone supplies partial knowledge. |
| 6. Dynamic tools | `custom-integrations` supports fixed HTTPS action contracts, credential references, read-only tests, owner approval and disabling. | Complete output contracts, version history, dependency/test evidence, controlled code generation and rollback. |
| 7. Specialized brains | Five built-in specialists plus temporary custom disciplines reuse the bounded ASH loop. | Persistent mission-specific specialist configurations, evaluation and durable work allocation. |
| 8. Capital and budgets | ASH Control has daily/monthly limits and approvals. New planning checks cover startup, first month, reserve and recurring estimates. | Atomic total/per-business allocations and reservations, ad/subscription/reinvestment policies, reserve accounting and concurrent-spend acceptance. |
| 9. Revenue-stream expansion | Empire tracks streams and strategy reviews propose mission adjustments. | Evidence-based portfolio expansion decisions with capital and operational-capacity checks. |
| 10. Daily optimization | Daily research/learning and weekly mission reviews exist. Reviews receive the correct objective metric and resources. | Experiment baseline, hypothesis, versioned configuration, measurement windows and verified rollback. |
| 11. Recovery | `ash-missions/action-journal.ts`, leases and runtime jobs preserve results and hold uncertain side effects for reconciliation. | Provider-specific diagnosis and bounded automated repair, including outages and expired credentials on deployed workers. |
| 12. Persistent experience | `ash-brain`, `memory-engine`, knowledge entries and business memory retain lessons and context. Plans/reviews consult measured patterns. | Unified retrieval, confidence/provenance across all paths and proof of a later decision changing from measured experience. |
| 13. Controlled improvement | Learned-pattern prompts and existing engineering review procedures provide groundwork. | Candidate evaluations, regression comparisons, controlled promotion, retirement and rollback of learned strategies. |
| 14. Autonomy modes | Advisor, Co-pilot, Operator and Autopilot, business overrides, approvals and mission controls already exist. | Deployed coverage of authority, revocation and spending across every execution surface. |
| 15. Persistent operation | PostgreSQL missions, leases, journaled actions and runtime workers persist beyond the browser. | Deployed restart, timeout, concurrency, provider reconciliation and capacity acceptance. Continuous operation requires available infrastructure. |
| 16. Browser and desktop | Existing Playwright browser agent and remote Tauri desktop shell remain available in the candidate. | Unified scoped computer-action permissions, verification, prompt-injection defenses, local revocation and signed device releases. |
| 17. Dynamic model routing | `models.ts` centralizes task/mode fallback chains and membership gating. Specialists inherit the same models. | Live model discovery, evaluated task suitability/reliability and resource-aware dynamic selection. Current chains use configured model IDs. |
| 18. Economic intelligence | User businesses have ledgers, revenue ingestion and expenses. The independent-economy architecture remains in the earlier roadmap. | Isolated simulated books, wallet/reservations, reconciled custody/settlement adapters and economic memory. Live funds require owner/provider/legal authorization. |
| 19. Long-term objectives | Income objectives, persistent missions and strategy-review metrics capture targets and recorded outcomes. | Multiple time horizons, dependable cash/working-capital positions, scenario alternatives and milestone resource forecasts. |
| 20. Empire dashboard | Empire, Missions, Capabilities and Venture views read actual saved records. New views expose planning limits, opportunity evidence and net-profit progress. | Consolidated experiments, allocations, health, learned improvements and validated skill/agent status. |
| 21. Proactive communication | Existing notifications, admin alerts, mission logs and approvals communicate selected events. | Consistent owner consent, quiet hours, channel preferences, deduplication and event coverage for every requested business event. |
| 22. Governance | Tenant scoping, ASH Control, approval and action journals, credential checks, SSRF controls and bounded loops cover selected paths. | One enforced governance and verification contract across legacy browser/desktop/build paths, plus adversarial and deployed acceptance. |
| 23. Full end-to-end scenario | Focused tests exercise a $500 plan and $5,000 target, affordability, approval, persistence, simulated recorded finances and strategy metrics. Existing tests cover unfamiliar types and action recovery. | The full 25-step directive scenario with actual sandbox research, software/integration creation, infrastructure, launch, delivery, optimization, experiments and multi-session receipts. |
| 24. Delivery and readiness | This reconciliation extends the existing roadmap, names the checkpoint, reuses current services and records completion criteria. | Replit reconciliation, exact-candidate provider/device evidence and independently verified production readiness. |

### Independent delivery phases

1. **Goals and delegated research.** Deliver the objective, affordability, opportunity evidence and temporary-specialist changes described above. Verify parser compatibility, API/tool paths, old records, account isolation, pause, duplicate consultation reuse, limits and billing behavior. Use the existing income-mission, strategy-review and agent test suites.
2. **Validated capabilities and persistent expertise.** Extend capability requests and declarative integrations with versioned contracts, test evidence, skill validation and rollback. Use an unfamiliar provider sandbox to prove an authorized new capability can be acquired, resumed and reused.
3. **Financial allocation and controlled experiments.** Extend the existing ledger and spend services with atomic reservations and allocation policies, then add baseline/hypothesis/measurement/rollback records to strategy reviews. Verify duplicate, concurrent, failed and revoked operations against provider receipts and simulated books.
4. **Continuous discovery, recovery and intelligence.** Expand opportunity selection, persistent specialist work, model discovery/evaluation and bounded repair through the existing scheduler, workers and memories. Verify evidence-driven decisions and worker restarts with isolated businesses.
5. **Devices and exact-candidate acceptance.** Complete scoped browser/desktop controls and shared voice/Unreal clients. Run the full section 23 scenario and the Phase 7 matrix on the actual Replit candidate before opening signup and billing together.

### Verification and operational limits

The focused local run passed 37 income-mission, strategy-review and agent tests, and workspace typecheck passed during implementation. The final full-suite, build and GitHub results belong in the upgrade PR. Test research, model responses and the financial fixture are simulated. The fixture inserts $5,000 in receipts, $250 in fees, $100 in expenses and $50 in action costs, verifying $4,600 recorded net and 92% progress against a $5,000 net-profit objective. This exercises accounting behavior in a test database. It provides no business earnings evidence.

External/provider acceptance, private Replit state, real cash/reserve enforcement, customer delivery, deployed worker persistence and native device execution remain unverified for Project Infinity. Missing provider accounts, deployment access, domain configuration, signing credentials and Unreal assets remain the owner/external dependencies listed above. The software work in phases 2–4 also remains open. Public launch readiness continues to require Phase 7 acceptance.

## Project Genesis implementation

The first upgrade extends the existing ASH capability registry, Missions, Connections Hub, launch adapters and Asset Vault.

| Area | Status | Evidence or next requirement |
| --- | --- | --- |
| Action discovery | Implemented | Capabilities and ASH show registered connector actions using the selected business's credential scope. Configured credentials indicate availability for an attempt. |
| Connection recovery | Implemented for WordPress page and post creation and Stripe checkout | Missions retain the exact pending request. The owner verifies the connection from Missions. The worker rechecks the business and credentials and applies current ASH Control. A credential change invalidates the verification and any approval tied to it. |
| Execution evidence | Implemented for launch results with a provider object ID | The mission journal stores the provider reference and the Asset Vault ID. A checkout session is evidence of checkout creation. Payment and revenue verification still use the financial ledger. |
| Connected-service reporting | Implemented for three read actions | ASH chat and Missions can read recent Shopify order counts, a Shopify product sample, and YouTube channel metadata through the business's active credentials. Capabilities shows these as background reads. Test both providers with business-scoped accounts before rollout. Shopify inventory synchronization remains manual. |
| Client workspace credential routing | Implemented | A client business uses workspace credentials even without a linked system. If the business and its linked system specify different workspace scopes, the resolver rejects the connection instead of choosing an account. |
| Sandbox acceptance | Pending | Run research, WordPress publishing, and Stripe checkout on the intended Replit candidate with provider test accounts. Verify delivery, settled financial reporting, and recovery. Then run the remaining Genesis business scenarios. |
| Further Genesis development | Planned | Versioned capability contracts and isolated installation, typed business asset relationships, broader provisioning and recurring operations, resource metering, and interface expansion. |

## Historical implementation plan

The earlier delivery phases below record the scope originally approved. Use the current phases and capability table above for sequencing and status.

Each item ships as its own PR off `main`, with tests, a green CI run, and no production deploy. Effort is in Devin sessions (about one engineer-week each). "Owner" marks steps only the repo/Replit owner can do.

## Phase 1: Security (PR #1, in review)

Done in code: secrets removed from tracked files, helmet, per-user AI rate limit on provider-spending routes, 5xx redaction, parameterized SQL, dependency patches, runbook.

Owner steps:
- Rotate or delete `ADMIN_BOOTSTRAP_TOKEN`.
- Reset admin passwords.
- Make the repos private.
- Optionally purge git history.

Remaining:
- **1a. Zod 3 to 4 upgrade** across `lib/api-zod`, generated code and route validators. Fixes the last high vulnerability. Effort 0.5. Depends on 2e (reproducible codegen) so the generated code can be regenerated rather than hand-edited.
- **1b. Authorization sweep.** Table-driven test that hits every mutating route as anonymous, as a user, and as another tenant. Asserts 401/403/404 and never another tenant's data. Effort 0.5.

## Phase 2: Reliability and infrastructure (PRs #2, #3, in review)

Done: service-worker deep links, duplicate index, `/analytics`, typecheck, stale test, honest health scores, versioned migrations + baseline tooling, tracked `scheduler_state`, idempotent tool/skill seeds, CI.

Remaining:
- **2a. Owner:** back up the Replit database and follow the [versioned migration handoff](database-migrations.md), which includes the earlier manual health repair.
- **2b.** Switch `scripts/post-merge.sh` to `db:migrate`. Depends on 2a. Effort <0.1.
- **2c. Backup/restore drill.** Script `pg_dump` and restore into a scratch database, run migrate + smoke test against it, document RPO/RTO. Effort 0.2.
- **2d. Blueprint seed.** Needs the owner to export production blueprints or confirm a canonical list. Effort 0.1 once data exists.
- **2e. Reproducible Orval codegen.** Fix the duplicate `UpdatePlatformContextBody` and add a CI check that codegen output is committed. Effort 0.3.
- **2f. Single-runner guard for worker/scheduler.** Postgres advisory lock so autoscaled replicas don't double-run jobs. Effort 0.2.

## Phase 3: ASH core (backend). Starts after Phases 1–2 merge

Order matters: each step uses the one before it.

1. **3a. Close OpenRouter bypasses.** Images, transcription and admin calls go through `lib/openrouter.ts` so credits and usage are recorded. Refresh `models.ts` IDs. Record the served model for streams. Owner decision needed on the TTS/STT exception. Effort 0.3.
2. **3b. Native tool calling.** Replace the `SBEP_DATA` text block with JSON-schema'd OpenRouter tools, keeping the same action names and executors. Keep the text parser as a fallback for models without tool support. Tests: each action round-trips, malformed calls are rejected, and a failed tool call is recovered from. Effort 1.0.
3. **3c. One coordinator.** Fold executive-brain's project/goal/task resolution into the orchestrator as a pre-step. `/executive-brain/stream` stays as a compatible alias. `planning-engine` becomes the single planner that writes persisted, executable task graphs. Owner decision on the Build 015–057 surfaces: wire, freeze, or keep read-only. Effort 1.0–1.5.
4. **3d. Specialist agents on the job queue.** Research, Finance, Marketing and Operations as tool-using workers. Each has a declared tool allowlist, a permission scope and an input/output contract, runs as a durable job, and gates risky actions through `approvals.ts`. Includes delegation, conflict resolution between agent outputs, retries and duplicate prevention. Effort 2–3.
5. **3e. Outcome records and learning.** Every executed step stores expected vs actual results (revenue, health, task completion). Memory-engine gains embeddings (pgvector) and becomes the single retrieval API. Repeated-mistake detection runs over outcomes. Effort 1.5.
6. **3f. Scheduled research.** A scheduler sub-task that runs research jobs per business. Results are stored as evidence records with sources, separating facts from assumptions. Effort 0.5.

## Phase 4: Execution surface

- **4a. Authorized computer use.**
  - Device registration and auth.
  - Per-device permission grants, plus revoke.
  - Emergency stop.
  - Disconnected-device handling.
  - Builds on `lib/browser` and approvals.
  - Effort 2.
- **4b. Command-center contract.**
  - WebSocket event schema and a `/command-center/context` snapshot endpoint, both fed by the coordinator.
  - Prerequisite for any 3D/Unreal client.
  - Effort 1.

## Phase 5: Command center and digital human

Blocked on the Unreal project and owner choices. Visual work starts only after 4b is stable. See the audit report §4 for the hybrid web-3D/Unreal design.

## Phase 6: Universal autonomous business creation (owner directive, 2026-11-18)

Extends the existing platform; nothing is replaced. Phases A–C (Empire, ASH Control, Missions) and #33 are the base.

| Stage | Scope | Builds on | Status |
|---|---|---|---|
| 6.1 Goal Engine + Income Missions | Parse income goals (target, budget, timeline, constraints); research and compare 3–5 opportunities, including types outside the registry; plan for owner approval; approval creates the business (and a custom business type if needed) and a mission whose steps are the plan's milestones; mission dashboard with verified revenue, recorded spend, net, progress to target, blockers, next actions. `income_plans` table, `ash_missions.plan_id`, `plan_income_mission` ASH tool, `/api/income-plans`, `/api/missions/:id/dashboard`. | ash-missions, empire/business-types, empire/overview, research chain | In progress |
| 6.2 Capability discovery | Registry of what ASH can do (tools, connectors, adapters); check each plan against it; capability requests; declarative custom API integrations from provider docs, sandbox-tested, owner-approved, then reusable. No arbitrary code execution or platform code changes. | capability-planning, capability-intelligence, adapter-framework, connectors | Done: registry (`lib/capabilities`), plan checks, capability requests, Capabilities page; declarative custom integrations (`lib/custom-integrations`): draft → read-only sandbox test → owner approval, host-locked, SSRF-guarded. |
| 6.3 Venture Factory | Every created business gets workspace, ledger, assigned AI employees (specialists), business memory and a persistent mission. | 6.1, empire, specialists | Done: `lib/ventures`: workspace, business memory (seeded from the approved plan), AI employee team (pausable; activity recorded on delegation), ledger (verified revenue, ASH spend, owner expenses, net), missions; Venture panel on each business, team on the mission dashboard. |
| 6.4 Launch adapters | Sites, stores, products, domains, email, social on outside services (Phase D/E). | 6.2 | Part 1 done: `lib/launch` — `launch` tool runs an allow-list of 10 connector actions (WordPress pages/posts, Shopify products/collections, Beehiiv, Mailchimp, X, LinkedIn, Cloudflare deploy) server-side with the owner's credentials, also inside missions; policy kind per action; launched items saved to the Asset Vault; Launch tools card on Capabilities. Domains and stores beyond Shopify remain. |
| 6.5 Adaptive intelligence + learning | Underperformance reviews that adjust pricing, marketing, funnels within ASH Control; reuse of proven strategies and capabilities. | 6.1–6.4, ash-brain | Part 1 done: `lib/strategy-reviews` (table `strategy_reviews`, migration 0009): weekly scheduled and on-demand reviews of each income mission's verified revenue, net and milestones against its target (verdict on_track / behind / no_data; no revenue is ever estimated), up to 5 new steps that skip ones already pending; auto-applied on Operator/Autopilot, otherwise owner applies/dismisses on the mission dashboard; `review_strategy` ASH tool. Remaining: reuse of proven strategies across businesses. |
| 6.6 Treasury / ASH economy | Design only until the owner decides legal entity and custody. | Phase F | Blocked on owner |
| 6.7 Acceptance | Sandbox run of "I want to make $5,000 per month…" plus one unregistered business type; sandbox results never shown as real revenue. | all | Planned |

## Decisions needed from the owner

1. Secret rotation and making the repos private (Phase 1).
2. Baseline the Replit database (2a) and provide blueprint data (2d).
3. TTS/STT provider exception to the OpenRouter-only rule (3a).
4. Executive Brain and Builds 015–057: consolidate into the orchestrator (recommended), wire up as-is, or freeze (3c).
5. Test credentials (OpenRouter, Stripe test mode) so AI flows can be verified end to end.
