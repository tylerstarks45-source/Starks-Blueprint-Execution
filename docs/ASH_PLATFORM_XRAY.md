# STARKS / ASH Platform X-Ray

**Purpose:** A handoff guide for an engineer or AI agent who needs to understand
the current platform, how ASH behaves today, and how that differs from the
Project Helix directive.

**Source inspected:** `origin/main` at `3e711fe536534181bc11fcbaca61c54c9296d833`
on 2026-11-11. The mounted workspace branch remains at
`b4f5816667a701a211d4cfd388a007bf6b3b1306`, six commits behind the fetched
remote main. The current workspace branch was not switched or reset.

**Scope:** Read-only architecture and code-path review. No application source
was changed. Tests, dependency audits, production database state, and live
third-party integrations were not run or independently verified as part of
this review.

> This is a system map, not a literal annotation of every source line. The
> repository has hundreds of thousands of tracked code-like lines, including
> generated clients and retained reference code. This guide explains the
> product, major subsystems, important execution paths, and where to read next.
> A truly line-by-line explanation would need to be produced module by module.

---

## 1. The short version

STARKS began as the **Starks Blueprint Execution Platform (SBEP)**: a web
product where users select a prebuilt business-automation blueprint, connect
their external services, and ask ASH to help configure and operate that system.
The platform has grown far beyond that initial scope. It now contains business
portfolio features, many deterministic intelligence engines, a persistent
background job system, an Executive Brain, memory and research services,
commerce and marketing tools, and a separate mobile and desktop shell.

The long-term goal in the ASH Master Engineering Directive is broader:

> One secure AI business operating system that researches opportunities,
> helps users create and operate businesses, executes authorized work, measures
> real outcomes, learns from evidence, and supports many businesses as one
> portfolio.

**Project Helix** is the proposed architecture for connecting:

1. **Business Intelligence** — markets, opportunities, products, customers,
   revenue, marketing, operations, and risks.
2. **Execution and Evolution** — plans, agents, tools, computer operation,
   task records, verification, memory, and controlled improvement.

The most important reality check is that the codebase contains a large amount
of infrastructure, but **the existence of an engine directory or API does not
mean that capability is a fully autonomous AI worker**. Many engines are
deterministic calculations, database-backed summaries, registries, or
recommendation generators. The current user-facing ASH agent is still centered
on an OpenRouter-powered chat endpoint that interprets a structured block
inside model text and then performs supported server-side actions.

---

## 2. What code was reviewed and what was not

### Source-of-truth finding

The configured `origin` remote resolves through Replit's secure GitHub proxy to
`tylerstarks45-source/Starks-Blueprint-Execution`.

- Mounted local branch: `main` at `b4f5816`.
- Fetched remote branch: `main` at `3e711fe`.
- The remote main is six commits ahead of the mounted local branch.
- The remote update includes database migration tooling, a CI workflow, and
  fixes for measured-versus-unknown health scores, the analytics auth-context
  mismatch, a mockup style property, and service-worker deep-link behavior.

This guide follows the **latest remote main** selected for the review. The
running Replit preview is based on the mounted checkout, which was not
advanced. Therefore, do not assume the currently running preview already
contains every change described here.

### Scale and inventory

Approximate source inventory at the inspected revision:

- 855 API-server source files.
- 111 API route-group files (plus the route registry).
- 67 top-level API-server library families.
- 132 Drizzle schema source files.
- 558 `pgTable(...)` declarations in schema source.
- 391 web source files.
- 44 mobile files in the tracked mobile artifact.
- 14 desktop files and 65 mockup-sandbox source files.
- Six API-server test files were found in the latest remote tree.

These are source-repository counts, **not** a query of a live production
database. The schema declaration count must not be treated as proof that a
database has every table or that every table is actively used.

### Important documentation drift

The root `replit.md` still describes an older system as having 18 database
tables and 19 route groups. The inspected source is substantially larger.
Treat `replit.md` as useful product history and selected operating guidance,
not as an accurate current architecture inventory.

---

## 3. Workspace map

This is a pnpm monorepo. The key top-level areas are:

| Area | What it does |
|---|---|
| `artifacts/api-server` | Express 5 backend: authentication, business APIs, AI orchestration, tools, jobs, schedulers, and domain engines. |
| `artifacts/web` | React/Vite website and authenticated product UI. |
| `artifacts/mobile` | Expo/React Native mobile client with authentication and tab-based screens. |
| `artifacts/desktop` | Thin Tauri v2 desktop wrapper that opens the web application in a native window. |
| `artifacts/mockup-sandbox` | Isolated Vite environment for component previews and design mockups; not the main product runtime. |
| `lib/db` | Shared PostgreSQL pool and Drizzle schema package. |
| `lib/api-spec` | OpenAPI contract used as an input to API code generation. |
| `lib/api-zod` | Generated API/Zod schemas and shared validation types. |
| `lib/api-client-react` | Generated React API client/hooks. |
| `lib/integrations-openai-ai-server` | Legacy Replit-managed OpenAI client package retained in the workspace. It is not imported by the API server runtime and is not used for ASH, OMEGA, or platform inference; built-in speech/media uses OpenRouter through `openrouter-media.ts`. |
| `horizons-reference` | Retained Horizons/PocketBase-era reference code and type files. It is not the active PostgreSQL API server. |
| `scripts` | Database migrations, baseline registration, seed operations, and maintenance utilities. |
| `docs` | Architecture, migration, compliance, and project documentation. |

The web application retains a **PocketBase-compatible client shim** at
`artifacts/web/src/lib/pocketbaseClient.js`. It translates legacy-style
`pb.collection(...)` calls into the current SBEP REST API so older UI code
doesn't all need to be rewritten at once. The live backend is PostgreSQL and
Express; this shim is compatibility code, not an active PocketBase database.

---

## 4. How a normal ASH request travels through the platform

### The current main Builder chat path

The principal Builder chat path is:

```text
Browser: BuilderPage.jsx
  → POST /api/ai-orchestrator/stream
  → Express route registry
  → authentication and request validation
  → platform/user context + skills + memories
  → model selection
  → OpenRouter streaming completion
  → parse <SBEP_DATA> action payload
  → execute supported server-side actions
  → Server-Sent Events back to the browser
  → Builder UI updates state or starts a build
```

The key files are:

- `artifacts/web/src/pages/BuilderPage.jsx` — collects chat input, sends it to
  `/api/ai-orchestrator/stream`, reads the SSE response, and updates the
  Builder interface.
- `artifacts/api-server/src/app.ts` — sets up logging, proxy trust, CORS, raw
  webhook-body capture, JSON parsing, `/api/ash/*` path aliasing, API-key
  middleware, and the API router.
- `artifacts/api-server/src/routes/index.ts` — imports and mounts the route
  groups.
- `artifacts/api-server/src/routes/ai-orchestrator.ts` — the main chat and
  stream handlers, prompt construction, tool/action processing, and stream
  event emission.
- `artifacts/api-server/src/lib/models.ts` — model chains, agent modes, and
  tier-based model-mode gating.
- `artifacts/api-server/src/lib/openrouter.ts` — OpenRouter chat-completion
  and streaming helpers, credit checks/deductions, and usage logging.

The stream handler gathers the user's existing systems, businesses, domains,
published pages, email sequences, credentials, credit balance, and activated
skills. It builds a large system prompt, chooses a model chain, streams the
model response, and sends event objects such as `thinking`, `token`,
`tool_result`, `media_progress`, `media_complete`, `done`, and `error`.

The UI sends the conversation history with the request. The handler also
injects user memory and a limited live platform snapshot into the prompt.
These facts help ASH refer to the user's actual systems instead of inventing
IDs, but a prompt is not itself an authorization boundary: server-side
ownership and validation must still decide whether a requested operation is
allowed.

### How the current action protocol works

The model is instructed to emit a tagged block such as:

```text
<SBEP_DATA>
{"action":"...","...":"..."}
</SBEP_DATA>
```

The server removes the tagged block from the user-visible text, parses its JSON,
and routes the action to code. If a build plan appears to be missing its
machine-readable block, the code can make another completion to try to extract
it.

Supported action families visible in the prompt and handler include:

- Blueprint plan presentation, credential collection, and starting a build.
- Search/research and image requests.
- Browser-agent tasks.
- Generated files, images, video, music, and text-to-speech requests.
- Connector actions.
- Scheduled connector or publishing tasks.
- Social calendar posts.
- Email-sequence and A/B-variant generation.
- Landing-page creation and publishing.
- Platform read actions for the user's systems/businesses/domains/pages/social
  accounts.
- A bounded set of platform write actions, such as changing a system status,
  initiating a rebuild, creating a business note, scheduling a post, or
  sending an email blast.

This is a real, working tool-execution design, but the model-to-server
interface is **text plus a custom JSON parser**, not native OpenRouter tool
calling. The shared `complete()` / `streamCompletion()` request body in
`lib/openrouter.ts` sends messages and streaming options; it does not define
native `tools`, `tool_choice`, or structured-output schemas. As a result,
correctness depends on prompt adherence, parser validation, route-level
authorization, and safe action handlers.

### The Executive Brain path is separate

The backend also exposes `/api/executive-brain/stream` in
`artifacts/api-server/src/routes/executive-brain.ts`. That route runs the
Executive Brain phase, adds project, goal, task, business-intelligence,
research, and memory context, then forwards the enriched request to the
existing `/api/ai-orchestrator/stream` handler.

However, the current primary `BuilderPage.jsx` calls
`/api/ai-orchestrator/stream` directly. The dashboard `UserAIChatCard.jsx`
calls `/api/ai-orchestrator/chat`. The web source search did not find those
main UI clients calling `/api/executive-brain/stream`.

**Implication:** Executive Brain exists and has a defined API path, but the
main Builder interaction does not currently go through that path. This matches
the directive's concern that the main UI and Executive Brain do not yet share
the intended primary orchestration path. The codebase needs an explicit
architecture decision: route the main interface through Executive Brain, or
document why the direct orchestrator path is intentional. Avoid quietly
maintaining two competing user-facing entry points.

---

## 5. What the Executive Brain and “agents” actually are today

### Executive Brain

`artifacts/api-server/src/lib/executive-brain/index.ts` is the orchestration
entry for the Executive Brain v2 work. Its documented responsibility is to
resolve or create an ASH project, resolve its goal, create/update a task plan,
run context/reasoning/judgment/planning and intelligence integrations, persist
reasoning records, and return a context note to the existing AI orchestrator.
It deliberately does **not** produce the user-facing answer or directly own
all task execution.

The brain integrates a large number of subsystems, including:

- Project and goal management.
- Task decomposition and status tracking.
- Executive context snapshots.
- Reasoning and decision records.
- Judgment, strategy, goals, plans, and execution state.
- Observation, reflection, governance, and principle learning.
- Business graph, business analysis, and opportunity discovery.
- Future-state simulation and decision intelligence.
- Strategic, capability, operational, execution, and risk planning.
- Portfolio, priority, technology, systems-dynamics, and trade-off analysis.
- Unified platform/workspace/application/component/canvas/business/process/
  customer/commerce/capability views.

It uses fail-open patterns for many optional intelligence integrations so one
engine failure should not necessarily block the user request. That improves
availability, but it also means a response can continue with missing context.
Callers must be able to tell the difference between “the engine reported no
finding” and “the engine failed and its summary is absent.”

### Cognitive Foundation and deterministic routing

`artifacts/api-server/src/lib/cognitive-foundation` contains in-process
registries for brains, capabilities, extension points, cognitive memory, and
reasoning/orchestration helpers. The orchestration selector tokenizes the
objective and scores registered brain metadata such as purpose,
responsibilities, capabilities, and inputs/outputs. It can sort selected
brains based on declared dependencies.

That registry layer is useful for discoverability and deterministic routing. It
does not, by itself, spawn independent model-backed specialists.

### Unified cognitive cycle

`artifacts/api-server/src/lib/unified-orchestration/ucos-orchestrator.ts`
coordinates the Build 015–039 family of 25 intelligence engines in
dependency-ordered waves. Engines in one wave run concurrently; later waves
wait for their dependencies. The cycle records success/failure diagnostics,
timings, evidence counts, confidence information, and summary data. Many
integrations read the latest engine summary and trigger a throttled
recalculation in the background.

This is **parallel engine orchestration**, not proof that 25 independent AI
agents are each reasoning, choosing tools, and executing user-authorized
work. Most of those engines are deterministic services. Some subsystems call
OpenRouter; many do not.

### All 67 API-server library families, grouped by responsibility

These are the 67 top-level directories under
`artifacts/api-server/src/lib/`. Their presence means source code exists; it
does not certify production readiness or independent AI agency.

| Family | Current subsystem groups |
|---|---|
| Core platform and AI runtime | `adapter-framework`, `browser`, `cognitive-foundation`, `connectors`, `db`, `planning-engine`, `runtime`, `search-providers`, `unified-orchestration` |
| Executive lifecycle | `executive-brain`, `executive-context`, `executive-execution`, `executive-goal`, `executive-governance`, `executive-judgment`, `executive-learning`, `executive-observation`, `executive-plan`, `executive-reflection`, `executive-strategy` |
| Business understanding and portfolio | `business-analysis`, `business-experience-builder`, `business-graph`, `business-intelligence`, `decision-intelligence`, `future-simulation`, `opportunity-discovery`, `portfolio-intelligence`, `priority-intelligence`, `systems-dynamics`, `tradeoff-intelligence` |
| Planning, execution, and authority | `authority-resolution`, `capability-intelligence`, `capability-planning`, `execution-orchestration`, `execution-risk`, `execution-simulation`, `operational-planning`, `strategic-planning`, `universal-execution`, `workflow-execution` |
| Technology, governance, and operations | `certification`, `connections-hub`, `digital-operating-layer`, `global-technology`, `governance`, `launch-hardening`, `platform-infrastructure`, `platform-registry`, `publishing`, `revenue`, `technology-evolution`, `technology-relationships` |
| Memory, research, and knowledge | `knowledge-graph`, `memory-engine`, `research-engine` |
| Unified platform and product foundations | `unified-application-framework`, `unified-asset`, `unified-builder-runtime`, `unified-business-process`, `unified-customer-intelligence`, `unified-external-capability`, `unified-platform`, `unified-revenue-commerce`, `unified-visual-component-framework`, `unified-workspace`, `universal-canvas-engine` |

The detailed exported function in a module's `index.ts`, its `types.ts`, its
route file, and its tables in `lib/db/src/schema/` are the best starting points
for understanding a particular engine. The route registry shows whether a
module is actually reachable from HTTP.

---

## 6. AI models, memory, and research

### OpenRouter and model policy

`artifacts/api-server/src/lib/models.ts` defines model IDs, fallback chains,
agent modes, membership-tier rules, and response-depth instructions. The main
user-facing chat path selects a frontier model chain based on mode; modes are
intended to control depth/scope and credit use, not simply select low-quality
models.

`artifacts/api-server/src/lib/openrouter.ts` owns the shared chat-completion
helpers. It:

- Calls OpenRouter's OpenAI-compatible chat-completions endpoint.
- Supports streaming and non-streaming completions.
- Checks credit balance for user-attributed calls, with a founder-role
  exception.
- Deducts credits after usage and writes usage events.
- Logs token counts and success/failure information.

Important gaps visible in the source:

- Some backend call sites still provide literal model IDs instead of using
  `lib/models.ts`; central selection is not universal.
- The shared completion result currently leaves `estimatedCost` as `null`.
  Token/credit accounting exists, but this review did not establish accurate
  provider-dollar cost accounting across streaming and non-streaming calls.
- Media generation, speech transcription, and model-list checks call other
  OpenRouter endpoints directly. They use the same gateway but do not all go
  through the common chat-completion helper.
- Provider success, fallback behavior, and external integration quality were
  not live-tested here.

### Memory

The platform has several forms of persistence that should not be mistaken for
one finished semantic-memory system:

- `user_memory` stores per-user key/value context.
- Business-scoped memory stores facts tied to businesses.
- ASH research and knowledge-entry tables store research outputs.
- `ash_lessons` and related brain tables store learned patterns and project
  decisions.
- Cognitive artifacts and graph tables persist decision/reasoning records and
  relationships.
- The AI chat prompt can retrieve and inject selected user memory or learned
  patterns.

The inspected cognitive-artifact retrieval uses token matching and SQL
`ILIKE`; research deduplication uses textual similarity. The source search did
not find an actual pgvector embedding column or operational vector-similarity
retrieval path. The repository mentions pgvector in technology-catalog data,
but that is not evidence that semantic memory is deployed.

**Current characterization:** multiple useful memory stores and retrieval
paths exist; semantic retrieval, cross-store unification, and end-to-end
evaluation of memory quality remain incomplete or unverified.

### Research

ASH has on-demand research functionality through `routes/research.ts`,
search-provider abstractions, OpenRouter online-research models, and research
memory writes. It can run research tool workflows and produce a report. The
main scheduler source inspected did not show an autonomous recurring market
research loop. Therefore, “scheduled research that continuously monitors the
business world” remains a target capability, not a verified current behavior.

---

## 7. Background jobs and unattended operations

The platform's cloud-side background runtime is one of its stronger existing
foundations.

### Runtime job worker

Key files:

- `artifacts/api-server/src/lib/runtime/jobs.ts`
- `artifacts/api-server/src/lib/runtime/worker.ts`
- `artifacts/api-server/src/routes/runtime.ts`

Jobs are persisted in PostgreSQL rather than held only in memory. The worker
polls on a five-second loop, claims jobs, dispatches by job type, applies
per-job timeouts, records success/failure, and retries or marks failures
according to job policy. Startup recovery requeues orphaned active jobs. A
periodic `reclaimHungJobs()` watchdog is invoked by the scheduler as a further
recovery mechanism.

Handlers include connector tests, system startup, health checks, ASH tasks,
email, business-health analysis, business-improvement passes, and media audio
generation. This worker is an important execution substrate, but it is not a
general-purpose, arbitrary-code computer-control runtime.

### Scheduler

`artifacts/api-server/src/lib/runtime/scheduler.ts` polls on an approximately
60-second cadence. It handles due recurring tasks and several platform
maintenance/automation processes, including publishing, email-related work,
health recomputation, self-healing, memory maintenance, business-improvement
passes, and hung-job reclamation.

Scheduler state is persisted in a `scheduler_state` table so cadence data can
survive process restarts. The latest remote change adds this table to the
Drizzle schema and baseline migration. The project task about duplicate
scheduled execution should still be verified with restart/concurrency tests;
code comments and persisted timestamps are not a substitute for that evidence.

---

## 8. Business and product capabilities

The product has two overlapping but distinct concepts:

1. **Blueprint/system automation:** a user selects a blueprint, connects
   provider credentials, creates a system instance, builds/configures it, and
   operates it through runtime jobs, connectors, logs, health, schedules, and
   revenue integrations.
2. **Business portfolio intelligence:** a user creates or imports businesses,
   associates systems and integrations, tracks health and business context,
   receives recommendations, and can run portfolio-level analysis.

Important route families include:

- **Accounts and access:** auth, users, roles, API keys, developer tools,
  clients, workspace access.
- **Blueprint/product catalog:** blueprints, blueprint categories, tool
  categories, tools, submissions, reviews, purchases, affiliate links.
- **System build and runtime:** system instances, build sessions, build
  progress, build outputs, build engine, runtime, jobs, scheduled tasks,
  logs, monitoring, notifications, approvals, webhooks.
- **AI and ASH:** AI orchestrator, Executive Brain, ASH tools, browser agent,
  user memory, chat sessions, skills, research, media generation.
- **Business intelligence:** businesses, business graph, business analysis,
  business intelligence, health, recommendations, opportunity discovery,
  portfolio intelligence, executive strategy/planning/decision engines.
- **Marketing and operations:** social, social OAuth, publishing, email
  marketing, landing pages, domains, referrals, media, revenue providers,
  A/B tests.
- **Platform foundations:** unified platform/workspace/assets/runtime/
  applications/components/canvas/experiences/customers/processes/commerce/
  capabilities, universal execution, adapters, certification, and launch
  hardening.
- **Administration and reporting:** admin routes, dashboard, analytics,
  health, logs, leaderboard, contact, white-label configuration.

The OpenAPI contract, generated Zod schemas, and generated React API client
support typed API integration. The web app also contains many direct `fetch`
calls and PocketBase-shim calls, so the generated client is not the only
frontend API access pattern.

---

## 9. What the applications do—and do not do

### Web

`artifacts/web/src/App.jsx` defines public pages and protected routes. The
protected application includes the dashboard, Builder, system detail pages,
business portfolio, connections, research, media, memory, analytics, settings,
and admin routes.

`AuthContext.jsx` owns browser authentication state. The client stores the
JWT as `sbep_auth_token` in `localStorage`; individual API helpers read that
token and send a Bearer header. This is simple and currently used broadly, but
it makes XSS prevention particularly important because JavaScript-accessible
storage can be read by injected scripts.

The latest remote main fixes the service-worker configuration so deep-link
navigations use the network rather than being replaced by the offline page
while the app is online. The same revision fixes AnalyticsPage to read
`currentUser` from AuthContext.

### Mobile

The Expo artifact contains login/signup/password-reset screens and tab-based
build, dashboard/home, notification, and settings screens. It is a separate
client and uses secure storage dependencies. This review did not build or
launch the mobile artifact; its install/run status is not certified here.

### Desktop

`artifacts/desktop/src-tauri/src/main.rs` creates a native window pointed at a
remote URL. The README confirms it is a thin wrapper around the live website,
not a local execution agent. There is no verified local device-enrollment,
screen-observation, mouse/keyboard, filesystem, or emergency-stop backend
protocol in the inspected API route surface.

The cloud browser agent is a separate capability: Playwright/Chromium runs on
the server and can inspect or operate web pages. That is not the same as
operating the user's actual desktop, native applications, local files, or
development environment.

### Unreal and digital human

No Unreal Engine project or implemented MetaHuman/digital-human stack was
identified in the inspected repository. The directive correctly treats Unreal
visualization and the digital human as future clients of the same backend, not
as already completed components.

---

## 10. Data, APIs, migrations, and tests

### Database

`lib/db/src/index.ts` creates the shared PostgreSQL pool and Drizzle instance,
then exports the schema. `lib/db/src/schema/` contains the table definitions
used by all backend subsystems. New tables should be added to the relevant
schema module and exported from the schema index.

The latest remote main introduces a versioned SQL migration baseline:

- `lib/db/drizzle/0000_baseline.sql`
- `lib/db/drizzle/meta/0000_snapshot.json`
- `lib/db/drizzle/meta/_journal.json`
- `lib/db/manual-migrations/0001_health_unmeasured_and_signal_index.sql`
- `scripts/src/db-baseline.ts`
- `scripts/src/db-migrate.ts`
- `docs/engineering/database-migrations.md`

The migration guide distinguishes two cases:

1. Empty databases run the migration baseline and then idempotent seed
   procedures.
2. Existing databases created with `drizzle-kit push` must be backed up,
   brought to the baseline with the manual migration, and explicitly
   baselined before the new runner is used.

The migration runner refuses to apply a baseline to an existing application
schema with no migration history. This is a useful safety guard. However, the
actual Replit database's migration history and the required one-time baseline
procedure were not inspected here. Do not assume production has been baselined.

The seed guide says tools and skills have seed procedures, but blueprints are
not seeded from source because the repository has no blueprint export. A truly
fresh environment therefore needs an explicit blueprint bootstrap/export plan.

### OpenAPI and generated code

The intended flow is:

```text
lib/api-spec/openapi.yaml
  → Orval generation
  → lib/api-zod
  → lib/api-client-react
  → typed UI/API integration
```

The generated outputs should be regenerated when the OpenAPI source changes.
Because the backend contains many routes and some older routes are not
necessarily described by the generated contract, endpoint parity should be
validated rather than assumed.

### CI and tests

The latest remote main adds `.github/workflows/ci.yml`. It starts PostgreSQL
16, installs the pnpm workspace, applies migrations to an empty database,
runs the seed process twice to check idempotency, checks schema/migration
parity, runs workspace typechecks, runs API tests, and builds the web app.

Six API test files were present in the reviewed tree. They cover selected ASH
pipeline/tool behavior, business intelligence, health scoring, memory
business-isolation, and research knowledge reuse. The automated test suite is
useful but narrow relative to the 111 route groups and broad engine surface.
No CI run or test suite was executed during this X-ray.

---

## 11. Current-state matrix against the directive

| Directive goal | Current evidence | Honest status |
|---|---|---|
| Preserve and extend the existing platform | Large Express/PostgreSQL/React system with many working route and engine families. | **Implemented foundation** |
| One central AI gateway | Shared OpenRouter completion helper and model registry; some literal model IDs and direct provider-specific OpenRouter endpoints remain. | **Partial** |
| Chief Brain coordinates user work | Executive Brain route and service create project/goal/task context and forward to the existing orchestrator. Main Builder UI still calls the orchestrator directly. | **Partial / not primary UI path** |
| Genuine specialist AI workers | Registries, plans, deterministic engines, connector execution, and some model-backed workflows exist. Most engine families do not make their own model calls. | **Partial; do not describe all engines as autonomous agents** |
| Native structured tool calling | Main chat uses the custom `<SBEP_DATA>` text-and-JSON protocol. | **Not implemented in the shared chat gateway** |
| Durable cloud task execution | PostgreSQL-backed runtime jobs, worker, retries, timeouts, scheduler, and recovery logic exist. | **Substantial foundation; verify restart/concurrency behavior** |
| Business intelligence and portfolio operations | Business records, graph, health, recommendations, opportunity and portfolio modules exist. | **Implemented foundations; data coverage varies** |
| Accurate real-world health metrics | Latest remote changes use null/unknown when evidence is absent instead of inventing a healthy score. | **Important correction implemented; verify data sources** |
| Persistent memory | User/business memories, research entries, learned patterns, cognitive artifacts, and graphs exist. | **Multiple useful stores; not yet one unified semantic memory** |
| Semantic retrieval with pgvector | Technology catalog mentions pgvector; actual memory search found token/`ILIKE` retrieval and no operational vector store in the reviewed schema/code. | **Not demonstrated** |
| Continuous business research | On-demand research and online search flows exist. Scheduler did not reveal continuous recurring market research. | **Partial / mostly on demand** |
| Learn from measured outcomes | Usage, health, recommendations, business metrics, and lessons are stored; actual revenue/performance coverage depends on integrations. | **Partial; outcome evidence must be distinguished from estimates** |
| Controlled self-improvement | Learning and improvement-pass components exist; no verified production code self-modification/evaluation/promotion pipeline was found. | **Partial; safe autonomous code changes are not present** |
| Operate the user's computer | Cloud browser automation exists; desktop shell only hosts the web app. No local control protocol or agent was identified. | **Not implemented** |
| Desktop app shares the same brain | Tauri shell points to the remote website, but not a computer-use worker. | **Thin shell only** |
| Unreal command center and digital human | No Unreal project or avatar implementation identified. | **Future work** |
| Security and governance | JWT auth, role checks, credential encryption, approval routes, API-key tier/rate enforcement, and audit-oriented tables/modules exist. | **Foundation present; complete security review not performed** |
| Versioned DB migrations and CI | Latest remote main adds baseline SQL, migration scripts, migration docs, and PostgreSQL CI. Existing DB baseline still requires verification. | **Implemented in source; rollout unverified** |

---

## 12. High-priority findings for the next engineer

### 1. Keep the code snapshot explicit

The mounted Replit branch is six commits behind the remote main that this guide
describes. Before implementation, sync or deliberately choose a branch and
record the commit. The review did not switch branches.

### 2. Rotate exposed credentials before treating the repository as safe

The supplied engineering directive reports an exposed bootstrap token in
`.replit`; the current root project guide also contains a seeded
SUPER_ADMIN credential entry. **Credential values are intentionally not
repeated in this report.** Rotate affected credentials first, then handle
repository history and access. Removing a line or making a repository private
does not revoke a previously exposed credential. This review did not validate
whether the credential still works or inspect its value.

### 3. Make Executive Brain the intentional primary path—or document otherwise

The dedicated Executive Brain stream route exists and adds richer context, but
the main Builder UI uses the direct AI orchestrator route. This is a concrete
integration gap against the directive's “one central brain” intent.

### 4. Replace or harden prompt-encoded tool dispatch

The custom `<SBEP_DATA>` protocol should be treated as a transitional
interface. The long-term design should use validated, typed tool contracts
where supported, enforce ownership and permissions server-side, require
approval for consequential actions, and record evidence of completion.

### 5. Distinguish engine outputs from autonomous agents

Document each engine's input, output, data sources, whether it calls a model,
whether it can mutate state, and whether it requires approval. Use “AI agent”
only for workflows that actually reason, use tools, verify effects, and report
evidence.

### 6. Verify database migration rollout and fresh provisioning

The migration/CI foundation is now in the remote repository, but the existing
database must be backed up and baselined according to the new migration guide.
Also decide how a fresh environment receives required blueprint catalog data.

### 7. Treat desktop control as a separate security project

Do not infer local computer-use capability from the cloud browser agent or the
Tauri window. Device enrollment, scoped permissions, secure local/cloud
communication, action auditing, pause/stop behavior, and verification need
their own backend contracts and tests.

---

## 13. Security observations and limits

This section records static observations, not a certification:

- Passwords are hashed with `bcryptjs`; JWTs are used for authentication.
- The auth code includes login/registration and password-reset rate limiting,
  token-version invalidation, and verification routes.
- User credentials are encrypted by `lib/crypto.ts` before storage and
  decrypted for authorized connector operations.
- The API app configures proxy trust and a CORS allowlist.
- API keys have tier checks and per-key rate limits.
- Some sensitive operations have approval routes and admin-role checks.
- The browser stores its JWT in `localStorage`; protect all rendered content
  from script injection and review token/session architecture.
- The API app startup excerpt did not show a single global security-header
  middleware; some public-page routes set headers directly. Confirm the
  effective headers at the production proxy.
- Targeted rate limits exist, but this review did not prove that every
  expensive user-JWT AI endpoint has a robust global/per-user limit.
- No current dependency audit, SAST scan, secret-history scan, or
  endpoint-by-endpoint authorization review was performed.
- A route's use of `requireAuthActive` is not by itself proof that the route
  checks ownership of each requested business/system/file ID. Resource
  ownership must be verified for every mutation and lookup.

Never paste secret values into reports, prompts, logs, test output, or normal
chat. Use the workspace's secure secret mechanism for rotation and setup.

---

## 14. Suggested phase order

This ordering follows the directive and the code findings:

1. **Source and secrets:** synchronize to the chosen revision; rotate exposed
   credentials; inspect repository access/history; run dependency and secret
   scans.
2. **Operational reliability:** finish the database baseline rollout; prove
   fresh install, seed idempotency, scheduler restart behavior, worker
   recovery, and tenant ownership boundaries.
3. **One user-facing brain path:** decide how Builder and dashboard chat enter
   Executive Brain, and preserve safe fail-open behavior without hiding missing
   context.
4. **Typed action execution:** replace or progressively phase out
   `SBEP_DATA`; formalize tool schemas, policy checks, approval gates, retries,
   action evidence, and accurate cost accounting.
5. **Evidence-backed business intelligence:** connect real data sources and
   label actuals versus estimates. Add semantic memory only with real
   embeddings/vector retrieval and tenant-isolation tests.
6. **Real specialist workers:** choose a few high-value business workflows;
   make each model-backed specialist's contract, tools, permissions,
   evaluation, and evidence explicit before scaling the catalog.
7. **Desktop computer use:** build device identity, scoped local permissions,
   execution sessions, a local agent, secure transport, and emergency stop.
8. **Future clients:** expose stable API/event contracts for Unreal and the
   digital human after the brain and authorization model are dependable.

Do not advance a phase just because many files or tables have been added.
Require measurable behavior and repeatable tests.

---

## 15. Quick navigation

| To understand… | Start here |
|---|---|
| Server startup and background services | `artifacts/api-server/src/index.ts` |
| Express middleware and routing | `artifacts/api-server/src/app.ts`, `artifacts/api-server/src/routes/index.ts` |
| User-facing ASH prompt/actions/SSE | `artifacts/api-server/src/routes/ai-orchestrator.ts` |
| Builder user experience | `artifacts/web/src/pages/BuilderPage.jsx` |
| Executive Brain request flow | `artifacts/api-server/src/routes/executive-brain.ts`, `artifacts/api-server/src/lib/executive-brain/index.ts` |
| Brain/capability registry and routing | `artifacts/api-server/src/lib/cognitive-foundation/` |
| Unified engine waves | `artifacts/api-server/src/lib/unified-orchestration/ucos-orchestrator.ts` |
| Models and fallback policy | `artifacts/api-server/src/lib/models.ts` |
| Shared OpenRouter completion/usage | `artifacts/api-server/src/lib/openrouter.ts` |
| Persistent jobs and worker handlers | `artifacts/api-server/src/lib/runtime/jobs.ts`, `worker.ts` |
| Recurring automation | `artifacts/api-server/src/lib/runtime/scheduler.ts`, `artifacts/api-server/src/routes/scheduled-tasks.ts` |
| Connector catalog and execution | `artifacts/api-server/src/lib/connectors/`, `artifacts/api-server/src/routes/connections-hub.ts` |
| Credentials and cryptography | `artifacts/api-server/src/routes/user-credentials.ts`, `artifacts/api-server/src/lib/crypto.ts` |
| Business portfolio state | `artifacts/api-server/src/lib/business-intelligence/`, `business-graph/`, `portfolio-intelligence/` |
| Database schema | `lib/db/src/schema/`, `lib/db/src/index.ts` |
| Migration process | `docs/engineering/database-migrations.md`, `lib/db/drizzle/`, `scripts/src/db-migrate.ts` |
| Generated API contract | `lib/api-spec/openapi.yaml`, `lib/api-zod/`, `lib/api-client-react/` |
| Mobile and desktop boundaries | `artifacts/mobile/app/`, `artifacts/desktop/src-tauri/src/main.rs` |

---

## 16. Glossary

- **Artifact:** A separately configured app or service in this Replit
  workspace, such as the web app or API server.
- **Route:** An HTTP endpoint such as `POST /api/ai-orchestrator/stream`.
- **Drizzle schema:** TypeScript definitions of PostgreSQL tables and their
  relationships.
- **OpenAPI:** A machine-readable description of API paths and request/response
  shapes.
- **Orval:** The generator that creates typed client and Zod schema outputs
  from the OpenAPI file.
- **Connector:** A provider-specific adapter that tests or performs actions
  against an external service using stored credentials.
- **Runtime job:** A durable unit of background work stored in PostgreSQL and
  handled by the worker.
- **Scheduler:** A recurring loop that checks for due work and maintenance
  processes.
- **Brain/engine:** A named subsystem with a defined responsibility. It may be
  deterministic, model-backed, or a mix; the name alone does not mean it is an
  autonomous agent.
- **Extension point:** A declared place where a future implementation can
  integrate. A declaration is not the same as a completed feature.
- **Project Helix:** The target architecture connecting business knowledge to
  authorized execution, measurement, and controlled learning.
- **Evidence of completion:** A verifiable result—such as a published URL,
  database state, provider confirmation, or test result—not merely generated
  text claiming success.

