# Project TITAN Phase 27 — Empire OS and Business Workspace Isolation

## Audit baseline

Phase 27 did not rebuild Empire OS. The audit found substantial pre-existing business isolation: businesses, income streams, canonical assets, unified workspaces, projects, project assets, missions, ASH Control overrides, business memory, business knowledge, financial records, software-factory builds, runtime jobs, logs, provider scopes, and portfolio aggregation were already user- and business-aware. Phase 6/Empire tests already covered multiple businesses, mismatched workspace scopes, cross-user denial, verified-versus-projected revenue separation, and portfolio aggregation.

The remaining gaps closed in this phase were:

1. there was no single canonical server-side business-context contract;
2. ASH chat and ASH Live accepted no explicit selected-business context, so memory/knowledge/tool control could not consistently follow the selected business across pages and bodies;
3. server-owned ASH conversations did not durably bind to a business context;
4. runtime-job events did not carry immutable business-context evidence even though job rows already froze `userId`/`businessId`/`systemInstanceId`;
5. Builder sessions validated ownership but did not reject cross-business project/asset combinations or derive business context from a scoped project/asset;
6. software-factory evidence did not explicitly freeze the business context used for a build;
7. notifications had no server-verified business-filtering contract;
8. actual 20-business capacity and context-switching behavior had not been measured as acceptance evidence.

## Canonical server-side business context

`artifacts/api-server/src/lib/business-context.ts` defines `business-context/v1`:

```text
ACCOUNT → EMPIRE PORTFOLIO → SELECTED BUSINESS → BUSINESS WORKSPACE → PROJECTS AND OPERATIONS
```

A resolved context contains the authenticated user id, business owner id, business id/name/type/status, optional client workspace, optional primary system instance, optional business workspace, the fixed scope path, and whether the scope is standalone. Account-wide contexts remain valid where the existing product deliberately supports shared resources or standalone projects.

Clients may propose `businessId`, but they cannot establish context by themselves. `resolveBusinessContext` verifies that the business belongs to the authenticated owner and, when a workspace is supplied, that the workspace belongs to the same owner and business. `freezeBusinessContext` creates the immutable snapshot used in job events, Builder metadata, Factory metadata, and server-owned conversation state.

`GET /api/empire/businesses/:id/context` exposes the authorized context plus the business's own workspaces and projects. Foreign businesses return 404. `GET /api/empire/overview` now reports the measured portfolio acceptance capacity (`verifiedBusinesses: 20`) while keeping `hardLimit: null`; 20 is verified capacity evidence, not an artificial product cap.

## Propagation points

### HTTP ASH agent

`POST /api/ash/agent` and `POST /api/ash/agent/stream` accept optional positive integer `businessId`. The id is resolved server-side before model execution. A foreign or missing business returns 404 before SSE headers or provider inference.

When `sessionId` is present, the server-owned conversation atomically binds to a frozen business context under a row lock before inference. Builder/client session saves use the same row lock and cannot erase or forge that server-owned binding. If an unscoped inference races a binding from another device, the caller still receives the paid reply but that out-of-scope turn is not written into the newly bound history. Once bound:

- omitting `businessId` on later pages continues in the same business context;
- supplying the same id is accepted;
- supplying a different id returns 409 rather than mixing one conversation across businesses;
- another user's business returns 404.

The selected business is inserted into ASH's system prompt as the current authorized business context. The same id is propagated into memory retrieval, knowledge retrieval, OpenRouter attribution, ASH Control decisions, specialist consultation scope, Executive Brain project selection, and tool execution. Interactive launch calls inherit the verified business when the model omits it, so approval policy and connector scope cannot diverge. Executive Brain projects now carry nullable `business_id`; explicit business planning resolves or creates projects only inside that business.

### ASH Live

`session.start` accepts optional `businessId`. ASH Live verifies ownership before binding it. A foreign id returns `business_not_found`; attempting to change an already-bound live conversation or link a differently bound socket/device conversation returns `business_context_mismatch`. The first verified binding is atomically persisted on the shared device conversation so desktop, web, mobile, and Unreal bodies continue in the same business scope. Open live sockets re-read that binding before each turn, adopt bindings made by other devices, and transactionally require the device session, device identity, and conversation to remain active when establishing it. After inference they validate the device and scope again; if the device was revoked or the business scope changed mid-turn, the pending reply is withheld and neither durable nor socket history is advanced with that out-of-scope assistant output. The bound id is included in `session.updated`, passed into the ASH system prompt, and passed into `runAshTurn` so tools and approvals inherit the same scope.

### Missions and ASH tools

Mission creation and mission-list filtering now use the canonical resolver. Mission rows already freeze `businessId`; creation logs identify the authorized business context. Mission execution already passes `businessId` through mission control, OpenRouter attribution, connector scope, approvals, specialists, and tool gating.

### Builder and Factory

Builder session startup now uses the canonical resolver and enforces scope consistency:

- a foreign business is rejected;
- a project owned by another user is rejected;
- a business-bound project cannot be attached to a different selected business;
- an asset cannot be attached to a different project or business;
- a project or asset can derive the effective business context when the client does not supply it;
- standalone account-level projects remain supported when they have no business id;
- the frozen business context is stored in Builder session metadata.

Software Factory builds already derive business/workspace scope from the owned project. The frozen business context is now stored in build metadata and the initial Factory event evidence.

### Integrations, financial operations, marketplace operations, and lifecycle routes

The shared tenant-access ownership helper now delegates to `resolveBusinessContext`, so the commerce lifecycle, acquisition lifecycle, economy lifecycle, learning lifecycle, operations lifecycle, unified revenue/commerce routes, authority-resolution routes, workflow execution, simulation, customer intelligence, external capability, and canvas routes all verify business ownership through the canonical contract rather than maintaining a separate ownership rule. Connector execution uses `businessConnectorScope`, which additionally enforces business/system-instance/client-workspace consistency before credentials or provider operations are loaded.

### Browser, computer, runtime, and event streams

Browser job routes now use the canonical resolver before authorizing or enqueueing work. Runtime jobs already persist `userId`, `businessId`, and `systemInstanceId` at enqueue time and reject cross-user ownership combinations or dependencies outside the same scope. Phase 27 adds two controls:

1. when a business has a primary system instance, a runtime job cannot bind that business to a different system instance;
2. the enqueue event carries the frozen `business-context/v1` snapshot.

Because ids are persisted at enqueue time, switching to another business later does not redirect an already queued or running job. The acceptance test proves an A-context job remains bound to A after a later B-context job is enqueued.

### Notifications

`GET /api/notifications?businessId=<id>` verifies the business server-side and filters notifications tagged with that business id in metadata. Untagged notifications remain account-wide notifications and are not silently reassigned to a business. This preserves the existing account-notification behavior while adding an independently scoped business view.

## Resource scoping matrix

| Resource | Phase 27 scoping model |
|---|---|
| Business profile | Direct `businesses.id` + owner verification |
| Projects/files/code/assets/software/websites/apps | Direct project/asset `businessId` where business-bound; standalone account projects remain explicitly supported |
| Repositories/source artifacts/deployments | Software Factory project/build scope derives from the owning project/business |
| Domains | Canonical asset vault scope; unlinked legacy domain records remain account/unassigned until linked to a business asset/page |
| Hosting/databases/system instances | Primary business system link plus connector/runtime ownership checks |
| Credentials | Server-side credential scope through user, system instance, client workspace, and connector scope; account-shared credentials remain explicit shared resources |
| Products/services/revenue/expenses/budgets | Existing business-scoped commerce/economy/ledger tables plus verified-provider revenue separation |
| Analytics/marketing/automations | Existing business/system/project scope; runtime jobs freeze ownership at enqueue |
| Agents/missions | Mission and ASH-control `businessId`; canonical creation/list validation |
| Conversations | Server-owned ASH conversation state stores frozen context; ASH Live sessions bind per live conversation |
| Memory/knowledge | Existing global/industry/reusable plus business-scoped retrieval; selected business is propagated into retrieval |
| Permissions | ASH Control account defaults plus business overrides |
| Notifications | User account notifications plus server-verified metadata business filtering |
| Logs/events | Existing business/user/system fields; runtime enqueue and factory/builder evidence now carry frozen context |
| Device assignments/computer control | Devices remain user-account control resources with least-capability scopes; optional desktop-control jobs now persist verified `businessId` plus frozen context evidence |
| Operational history | Business events, runtime-job events, factory events, workspace activity, and asset history remain scoped by owning user and business ids |

## Boundaries and non-claims

- 20 businesses is measured acceptance capacity, not a hard maximum.
- Cross-business isolation is operational/context isolation inside one owner account; cross-user isolation remains the security boundary and is tested separately.
- Notifications and domains include legacy account-wide/unassigned states. They are not fabricated as business-owned when no business link exists.
- Device identities are account-level control principals, not business legal entities. Business context attaches to the jobs they perform when those jobs are business-scoped.
- No production deployment, production mutation, real-money activation, provider activation, domain purchase, or public launch is part of this phase.

## Rollback procedure

Rollback is a normal Git revert of the Phase 27 pull request plus restoration of the pre-Phase-27 database backup if the additive migrations must be removed. `0036_business_scoped_device_control` adds nullable `device_control_jobs.business_id`, nullable frozen `business_context`, a foreign key, and an index. `0037_business_scoped_executive_projects` adds nullable `ash_projects.business_id`, a foreign key, and a user/business/status index. Neither requires destructive data rollback. Server-owned conversation state, device-conversation metadata, job events, Builder metadata, Factory metadata, and desktop-control evidence containing `business-context/v1` are additive evidence payloads; older code can ignore them where the older schema still contains the columns.

## Validation evidence

Canonical machine validation is recorded in `docs/engineering/titan/phase27-validation.json` after the final isolated run. The evidence distinguishes implemented backend architecture from frontend adoption and production launch, both of which remain outside Devin's Phase 27 scope.
