# Backend API and schema handoff

This is the Phase 15 integration reference for the backend. It supplements, but does not replace, the generated legacy OpenAPI specification in `lib/api-spec/openapi.yaml`.

## 1. Transport, authentication and error conventions

### HTTP base

- Express API is mounted under `/api`.
- `/api/ash/*` is rewritten to `/api/ai-orchestrator/*` before middleware and routing. Both spellings therefore hit the same authenticated implementation; do not implement them as separate agents.
- JSON bodies use `Content-Type: application/json` except signed raw-body webhook endpoints.
- Browser origins must be in the server CORS allowlist (`ALLOWED_ORIGINS`, `APP_URL`, Replit domains or localhost in development).

### Authentication

- Browser clients send `Authorization: Bearer <token>` using the token stored by the existing auth flow.
- Protected server routes use `requireAuthActive`, which verifies the bearer token signature, account active state, and current token `tokenVersion`. Admin routes use `requireAdmin`, which applies the same revocation checks before enforcing the current database role. Public routes that personalize anonymous content use `getOptionalActiveCallerPayload` and must treat missing, invalid, suspended, or revoked credentials as anonymous. The older synchronous `requireAuth` helper remains exported only as deprecated compatibility surface and must not be used by route handlers.
- API-key automation can send `X-API-Key`; `apiKeyMiddleware` validates, rate-limits and writes usage before route handling.
- Client-workspace requests may include `X-Client-Workspace-Id`; this never bypasses authenticated user ownership.
- Cross-tenant resources must be hidden as not found or denied; tests intentionally accept either not-found/authorization behavior where the route contract says so, but never cross-tenant data exposure.

### Rate limits and error shape

- Global API rate limiting is configured by `API_RATE_LIMIT_PER_MINUTE` (default 600).
- Public forms use `PUBLIC_FORM_RATE_LIMIT_PER_MINUTE` (default 30).
- AI/model endpoints use `AI_RATE_LIMIT_PER_MINUTE` (default 20).
- Ordinary errors are JSON, normally `{ "error": "human-readable message" }`.
- Credit exhaustion uses HTTP 402 with `{ "code": "out_of_credits" }`; the web app listens for this and opens the credits modal.
- Malformed JSON, over-large bodies, missing auth, validation failures, state conflicts and redacted internal errors must remain machine-visible as status codes plus JSON errors; do not convert them into successful empty responses.
- Server-side validation is authoritative even when the client validates first. Authentication occurs before validation on protected lifecycle routes so anonymous callers cannot use validation differences as a route oracle.

### Idempotency and conflict semantics

Lifecycle write routes use caller-supplied idempotency keys, unique database constraints and stable payload/request fingerprints:

- Exact retry with the same key and same payload returns the original result without a duplicate side effect.
- Reusing the same key with a different payload returns HTTP 409.
- Unhandled unique races are converted to 409 rather than duplicate writes.
- Write actions are not blindly retried after ambiguous network/5xx failures because duplicate external side effects are possible.
- Lease-bearing operations work must recover expired leases before completion or retry.

Important key fields: `idempotencyKey`, `paymentKey`, `eventKey`, `operationKey`, `executionKey`, `activationKey`, `effectKey`, `importKey`, `receiptKey`, `entryKey`, `eventKey`, `reservationKey`, `experimentKey`, `connectKey` and event-specific keys documented in the route schemas.

## 2. Schema source of truth and migrations

- Drizzle schema source: `lib/db/src/schema/*.ts`.
- Versioned SQL: `lib/db/drizzle/*.sql` plus generated `meta/*_snapshot.json` files.
- Migration journal table: `drizzle.__drizzle_migrations`.
- Apply: `pnpm --filter @workspace/scripts run db:migrate` with `DATABASE_URL` set.
- Verify: `pnpm --filter @workspace/scripts run db:migrate:check`.
- Generate after schema edits: `cd lib/db && pnpm exec drizzle-kit generate --config ./drizzle.config.ts` with the required environment present.
- Never hand-write a migration without committing the generated snapshot. CI fails when schema metadata and migration files drift.
- Never edit or delete a shipped migration. Add a new migration and rehearse on a backup copy.

At Phase 14 validation the database had 634 public tables plus the drizzle journal table (635 tables in the backup/restore comparison) and migrations through `0032_premium_slapstick.sql`.

## 3. Generated API client boundary

`lib/api-spec/openapi.yaml` and `pnpm --filter @workspace/api-spec run codegen` cover the legacy/public typed API surface and regenerate the React client and zod types. The Phase 6–15 lifecycle endpoints added in the unified backend program are documented in this file and the page map, but are not all represented in that legacy OpenAPI document. Replit must either:

1. use explicit typed fetch wrappers for these documented lifecycle endpoints, or
2. extend `openapi.yaml` carefully and regenerate clients, verifying codegen drift and runtime behavior.

Do not invent response types or treat generated client coverage as proof that every backend endpoint is typed.

## 4. Core platform API groups already represented in OpenAPI

Use `lib/api-spec/openapi.yaml` as the canonical request/response specification for these groups: health, blueprint categories, blueprints/steps/reviews/purchases, tool categories/tools, affiliate links, users, system instances, build sessions/progress/outputs, user memory, user credentials, domains/Namecheap, OpenRouter usage, credits, admin operations, notifications, social posts/analytics, businesses and the older platform/build framework routes.

The rest of this document focuses on unified-program surfaces that need explicit integration attention.

## 5. ASH agent, streaming and conversation continuity

| Surface | Method/protocol | Auth | Request/state | Events/errors | Providers/permissions |
| --- | --- | --- | --- | --- | --- |
| `/api/ai-orchestrator/chat` and `/api/ash/chat` alias | POST JSON | active user | conversation/message payload validated by orchestrator schemas | 400/401/402/403/409/429/500; ASH action policy can require approval | OpenRouter; ASH Control permissions |
| `/api/ai-orchestrator/stream` and `/api/ash/stream` alias | POST, server-sent events | active user | message plus conversation continuity state | SSE brain/status/error events; AI rate limit | OpenRouter; server-owned state |
| `/api/ai-orchestrator/transcribe`, `/image`, `/search` and action endpoints | POST JSON/multipart as implemented | active user | media/search/action request | 402 credits, provider failures, validation errors | OpenRouter/search/connectors according to tool |
| `/api/chat-sessions*` | REST | owner | server-owned sessions/messages | not found across tenants; validation/state errors | PostgreSQL |
| WebSocket `/api/ash-live` | WSS, subprotocol `ash-live.v1` | bearer/session plus optional device session | `session.start`, user/assistant/control/interruption messages | origin, auth, scope, sequence and surface errors close/deny socket | OpenRouter realtime/model pipeline; device scopes |

Integration rules:

- Keep one Executive Brain/agent implementation. Do not fork ASH for a page.
- Use server-owned continuity (`chat_sessions.stateJson.ashMessages` and, for device-linked conversations, `device_conversations`/`device_events`).
- Do not trust client replacement history as authoritative for linked device sessions.
- Ingress must pass WebSocket upgrades and preserve `Sec-WebSocket-Protocol`; do not log credential-bearing protocol headers.

## 6. Phase 4/5 provider and extension integration APIs

| Endpoint | Method | Purpose and key request fields | Safety boundary |
| --- | --- | --- | --- |
| `/api/custom-integrations` | GET/POST | List or define an integration. Definition includes business scoping, provider/package metadata, actions and credential requirements as implemented by `defineIntegration`. | Active user; owner/business scoped. |
| `/api/custom-integrations/generate` | POST | Generate a draft integration from provider documentation. Body is passed to `generateIntegrationFromDocumentation`. | Documentation-grounded draft only; not live approval. |
| `/api/custom-integrations/:id/test` | POST | `{ action?, params? }`; runs sandbox test for a version-bound action. | Exact integration/credential revision; no implicit live use. |
| `/api/custom-integrations/:id/versions` | GET | List versions. | Owner scoped. |
| `/api/custom-integrations/:id/rollback` | POST | `{ version: positive integer }`. | Exact retry safe; disabled/revoked states protected. |
| `/api/custom-integrations/:id/revoke` | POST | Revoke integration. | Revocation blocks later use. |
| `/api/custom-integrations/:id/approve` or `/disable` | POST | Owner lifecycle transition. | Approval does not survive definition/credential changes silently. |
| `/api/capabilities` | GET | List capability state, optional `businessId`. | Owner scoped. |
| `/api/capability-requests` | POST | `{ capability, reason }`. | Creates request only; does not grant capability. |
| `/api/capability-requests/:id/dismiss` | POST | Dismiss request. | Owner scoped. |
| `/api/connectors`, `/api/connectors/catalog-status`, `/api/connectors/:id/test` | GET/POST | Connector catalog and controlled tests. | Credential workspace isolation and exact approval binding. |
| `/api/revenue-providers*`, `/api/system-instances/:id/revenue-providers*` | REST | Connect/sync/read provider-verified revenue. | Verified revenue only; projected income remains estimate. |

Provider contract behavior is mostly internal: typed contracts declare capabilities, readiness, costs, rate limits, health and failure behavior before dispatch. Search priority is Tavily, then Serper, then Perplexity-through-OpenRouter fallback. Mock/sandbox responses must never be represented as live-provider verification.

## 7. Phase 6 workspace API

The legacy page already exists at `/workspace`; integrate these controls there rather than creating a competing workspace backend.

| Endpoint | Method | Request/schema |
| --- | --- | --- |
| `/api/workspace/businesses` | POST | `{ businessId?, orgId?, workspaceName, workspaceType?: business|personal|team, configuration? }` |
| `/api/workspace/projects` | POST | `{ workspaceId?, businessId?, projectName, projectType: website|crm|automation|dashboard|saas|custom, description?, tags?, templateId?, metadata? }` |
| `/api/workspace/projects/:projectId/assets` | POST | project asset registration payload defined by `unified-workspace` route |

Schemas: `business_workspaces`, `project_registry`, `project_assets`, `project_health`, `project_activity`, `workspace_snapshots` and related project/workspace tables. Owner and business scoping are mandatory.

## 8. Phase 7 software factory API

| Endpoint | Method | Key request schema |
| --- | --- | --- |
| `/api/factory/adapters` | GET | List available adapters. |
| `/api/factory/builds` | POST/GET | Create/list. Create: `{ projectId, productType, name, objective, requirements }`; `productType` is one of the factory product types. `requirements` is a bounded object. |
| `/api/factory/builds/:id` | GET | Build detail, source/artifact/deployment state. |
| `/api/factory/builds/:id/build` | POST | Execute/build current source. |
| `/api/factory/builds/:id/revisions` | POST | `{ objective?, changeSummary? }`; creates revision. |
| `/api/factory/builds/:id/deploy` | POST | `{ adapter: local_process|sandbox_host }` plus adapter-specific fields accepted by schema. |
| `/api/factory/builds/:id/maintenance` | POST | `{ action: health_check|restart }`. |
| `/api/factory/deployments/:id/rollback` | POST | `{ toVersion: x.y.z }`. |
| `/api/factory/deployments/:id/stop` | POST | Stop deployment. |

Schemas: `factory_builds`, `factory_source_files`, `factory_artifacts`, `factory_deployments`, `factory_events`.

Safety rules:

- Child local factory processes must not inherit server secrets.
- Stored process PIDs must not be blindly signaled after server restart because PID reuse can target unrelated processes.
- Artifact hashes, smoke receipts and deployment IDs are evidence; retain them in UI detail views.
- Rollback is to recorded artifact versions and does not rewrite source history.

## 9. Phase 8 commerce lifecycle API

Legacy `/api/commerce` catalog/product/service routes coexist with lifecycle routes. Do not duplicate ledgers; lifecycle records are the authoritative purchase/delivery/economic records for the new program.

| Endpoint | Method | Key request schema |
| --- | --- | --- |
| `/api/commerce/products/:productId/status` | POST | `{ businessId, status: draft|active|paused|archived|out_of_stock }` |
| `/api/commerce/variants` | POST | `{ businessId, productId, title, sku?, price, currency?, attributes?, inventoryQty? }` |
| `/api/commerce/suppliers` | POST | `{ businessId, name, stockItems: [{ supplierSku, productId, variantId?, quantity, costCents? }] }` |
| `/api/commerce/suppliers/:supplierId/sync` | POST | `{ operationKey, updates: [{ supplierSku, delta }] }` |
| `/api/commerce/checkout-sessions` | POST | `{ businessId, customerId, offerId?, idempotencyKey, currency, items: [{ lineId?, productId, variantId?, itemType, quantity, billingInterval?, seats? }], attribution?, expiresAt? }` |
| `/api/commerce/checkout-sessions/:checkoutId/complete` | POST | `{ paymentKey, feeCents?, occurredAt? }` |
| `/api/commerce/checkout-sessions/:checkoutId/cancel` | POST | cancellation payload as implemented |
| `/api/commerce/events` | POST | `{ businessId, eventKey, eventType, occurredAt?, orderId?, subscriptionContractId?, amountCents?, feeCents?, currency?, outcome?, fulfillmentId?, fulfillmentStatus?, trackingReference?, returnId?, reason?, revokeAccess? }` |
| `/api/commerce/usage-events` | POST | `{ businessId, customerId, subscriptionContractId?, entitlementId?, idempotencyKey, metric, quantity, unitAmountCents, currency, occurredAt? }` |
| `/api/commerce/licenses/activate` | POST | `{ licenseKey, activationKey, deviceFingerprint }` |
| `/api/commerce/digital-deliveries/:deliveryId/deliver` | POST | `{ token, deliveredAt? }` |
| `/api/commerce/returns` | POST | `{ businessId, orderId, lineId, idempotencyKey, quantity, amountCents?, restock?, revokeAccess?, occurredAt? }` |
| `/api/commerce/orders/:orderId` | GET | owner/customer-scoped order detail |
| `/api/commerce/customers/:customerId/access` | GET | access/entitlement state |
| `/api/commerce/inventory` | GET | inventory list/filter state |

Item types include the commerce lifecycle `COMMERCE_ITEM_TYPES` values used for digital, physical, subscription, service and related commerce items. Fulfillment statuses are constrained by `COMMERCE_FULFILLMENT_STATUSES`.

Schemas: products/variants/suppliers/stock, checkout sessions, orders/items, entitlements, licenses/activations, digital deliveries, fulfillments, inventory/movements, returns, settlements, usage events, ledger entries and lifecycle events.

Money rules:

- Amounts are exact cents and currencies are three-letter ISO codes.
- Test/sandbox receipts are not live Stripe settlement.
- Refund/dispute semantics must preserve ledger sign correctness and access revocation.
- Inventory and entitlement transitions use unique keys plus database constraints.

## 10. Phase 9 acquisition lifecycle API

| Endpoint | Method | Key request schema |
| --- | --- | --- |
| `/api/acquisition/campaigns` | POST | `{ businessId, name, channelType: paid|organic, objective, idempotencyKey, currency?, budgetCapCents?, testBudgetCents?, abTestId?, attribution?, metadata? }` |
| `/api/acquisition/media-jobs` | POST | `{ businessId, campaignId?, idempotencyKey, mediaType: image|video|copy, prompt }` |
| `/api/acquisition/media-jobs/:mediaJobId/complete` | POST | completion/result payload as implemented |
| `/api/acquisition/creatives` | POST | `{ businessId, campaignId, mediaJobId?, variantKey, name, content, assetUrl?, metadata? }` |
| `/api/acquisition/campaigns/:campaignId/prepare` | POST | prepare campaign |
| `/api/acquisition/campaigns/:campaignId/budget-authorizations` | POST | `{ idempotencyKey, maxAmountCents, scope?: test|campaign, ownerNote? }` |
| `/api/acquisition/budget-authorizations/:authorizationId/revoke` | POST | revoke authorization |
| `/api/acquisition/campaigns/:campaignId/execute-test` | POST | `{ executionKey, plannedSpendCents }` |
| `/api/acquisition/campaigns/:campaignId/pause` | POST | pause |
| `/api/acquisition/results/import` | POST | `{ businessId, campaignId, importKey, creativeId?, postId?, occurredAt?, impressions?, clicks?, conversions?, revenueCents?, spendCents?, currency?, attribution? }` |
| `/api/acquisition/posts` | POST | `{ businessId, campaignId, creativeId?, idempotencyKey, platform: twitter|linkedin|instagram|tiktok|facebook, content?, linkUrl?, scheduledAt }` |
| `/api/acquisition/posts/:postId/publish` | POST | `{ platformPostId, publishedUrl?, occurredAt? }` |
| `/api/acquisition/campaigns/:campaignId` | GET | detail/results |
| `/api/acquisition/campaigns/:campaignId/evaluate` | POST | `{ minVisits? }` and evaluation options as implemented |
| `/api/acquisition/actions/:actionId/reconcile` | POST | reconcile owner/external uncertainty |

Schemas: campaigns, media jobs, creatives, budget authorizations, receipts, posts, events and actions.

Rules:

- Spend is bounded by explicit owner authorization and exact integer cents.
- Disclosed affiliate-style tracked content must preserve disclosure text and UTM/link attribution.
- Typed sandbox execution is not live ads/social provider acceptance.
- Attribution import must be exact-retry safe and cross-tenant isolated.

## 11. Phase 10 operations lifecycle API

| Endpoint | Method | Key request schema |
| --- | --- | --- |
| `/api/operations/workflows` | POST | `{ businessId, objective, idempotencyKey, missionId?, incomePlanId?, metadata? }` |
| `/api/operations/workflows/:workflowId` | GET | workflow detail/steps |
| `/api/operations/customers` | POST | `{ businessId, workflowId?, email, name, metadata? }` |
| `/api/operations/customers/:customerId/consent` | POST | `{ action: grant|withdraw, permissions?: service_delivery|contracts|invoices|support|operations_updates[], note? }` |
| `/api/operations/deals` | POST | `{ businessId, customerId, workflowId?, idempotencyKey, title, valueCents, currency?, metadata? }` |
| `/api/operations/deals/:dealId/advance` | POST | advance stage |
| `/api/operations/contracts` | POST | `{ businessId, customerId, dealId?, workflowId?, idempotencyKey, title, totalCents, currency?, terms? }` |
| `/api/operations/contracts/:contractId/:action` | POST | lifecycle action such as send/accept as implemented |
| `/api/operations/invoices` | POST | `{ businessId, contractId, invoiceNumber, amountCents, currency?, dueAt, metadata? }` |
| `/api/operations/invoices/:invoiceId/:action` | POST | issue/pay/cancel actions as implemented; payment uses `{ amountCents, currency?, paymentReference, occurredAt? }` for payment action |
| `/api/operations/service-plans` | POST | `{ businessId, contractId, idempotencyKey, deliverable, cadence: one_time|weekly|monthly, employeeRole?, startAt, metadata? }` |
| `/api/operations/service-runs/:runId/claim` | POST | `{ workerId, leaseSeconds? }` |
| `/api/operations/service-runs/:runId/complete` | POST | `{ workerId, deliverableSummary, result? }` |
| `/api/operations/tasks` | POST | `{ businessId, workflowId?, role, title, instructions, idempotencyKey, ownerApprovalRequired?, payload?, sideEffect?: { effectKey, effectType } }` |
| `/api/operations/tasks/:taskId/sync-approval` | POST | compatibility/reconciliation approval sync |
| `/api/operations/tasks/:taskId/:action` | POST | pause/resume/claim/start-side-effect/complete with worker/result payloads |
| `/api/operations/recover` | POST | `{ businessId }` |
| `/api/operations/side-effects/:effectId/resolve` | POST | `{ resolution: done|retry|failed, note, providerReference? }` |
| `/api/operations/support-tickets` | POST | `{ businessId, customerId, workflowId?, serviceRunId?, idempotencyKey, subject, description, priority? }` |
| `/api/operations/support-tickets/:ticketId/transition` | POST | `{ status: in_progress|waiting_customer|resolved|closed, resolution? }` |

Rules:

- Consent is granular; generic `granted` is insufficient without the relevant permission.
- Owner approval automatically queues approved operations tasks; rejection cancels them.
- A supplied mission cannot attach to more than one operations workflow; attached income plans cannot be silently reassigned.
- Lease expiry requires recovery before worker completion.
- Crashed externally uncertain side effects require owner reconciliation; exact retry uses the request fingerprint stored in the side-effect result.

## 12. Phase 11 learning lifecycle API

| Endpoint | Method | Key request schema |
| --- | --- | --- |
| `/api/learning/packages/compile` | POST | `{ businessId, workflowId, name, packageType?: procedural|capability, idempotencyKey }` |
| `/api/learning/packages/:packageId` | GET | package detail/active version/evaluations |
| `/api/learning/packages/:packageId/versions` | POST | `{ idempotencyKey, changeSummary?, addSteps?, removeStepKeys?, breakStepKeys? }`; steps have `{ key, title?, required?, capability?, evidenceRefs?, verificationStatus? }` |
| `/api/learning/packages/:packageId/rollback` | POST | `{ reason, targetVersion?, idempotencyKey }` |
| `/api/learning/packages/:packageId/decide` | POST | `{ decisionType, subject, idempotencyKey }` |
| `/api/learning/packages/:packageId/execute` | POST | `{ workflowId?, role?, title, instructions, ownerApprovalRequired?, idempotencyKey }` |
| `/api/learning/package-versions/:versionId/evaluate` | POST | `{ scenarioKey, requiredStepKeys?, idempotencyKey }` |
| `/api/learning/package-versions/:versionId/activate` | POST | activate exact version only when latest exact-version evaluation passes |
| `/api/learning/research-cycles` | POST | `{ businessId, topic, cadence: daily|weekly|monthly, idempotencyKey }` |
| `/api/learning/research-cycles/run-due` | POST | `{ businessId }` |

Rules:

- Customer-identifying emails and secret-like material are rejected before reusable knowledge persists.
- Baseline-vs-reuse coverage is deterministic procedural evidence, not live business/customer outcome proof.
- Rollback and activation are exact-retry safe; older passing evidence does not activate a later failing version.

## 13. Phase 12 economy lifecycle API

| Endpoint | Method | Key request schema |
| --- | --- | --- |
| `/api/economy/wallets` | POST | `{ businessId, name, currency, idempotencyKey }` |
| `/api/economy/ledger-entries` | POST | `{ businessId, walletId?, category, amountCents, cashImpactCents, liabilityImpactCents?, currency, attribution?, occurredAt?, metadata?, idempotencyKey }` |
| `/api/economy/measure-events` | POST | `{ businessId, eventType: click|conversion|customer_acquired|customer_retained, quantity, currency, attribution?, occurredAt?, metadata?, idempotencyKey }` |
| `/api/economy/reservations` | POST | `{ walletId, amountCents, purpose, metadata?, idempotencyKey }` |
| `/api/economy/reservations/:reservationId/settle` | POST | `{ note?, category?, idempotencyKey }` |
| `/api/economy/reservations/:reservationId/release` | POST | `{ note?, idempotencyKey }` |
| `/api/economy/reservations/:reservationId/reverse` | POST | `{ note?, category?, idempotencyKey }` |
| `/api/economy/reconcile` | POST | `{ businessId, currency?, idempotencyKey }` |
| `/api/economy/businesses/:businessId/overview` | GET | wallet/ledger overview |
| `/api/economy/businesses/:businessId/profitability` | GET | CAC/conversion/retention/profit metrics |
| `/api/economy/businesses/:businessId/cost-sustainability` | GET | cost intelligence |
| `/api/economy/portfolio` | GET | owner portfolio comparison |
| `/api/economy/growth-experiments` | POST | `{ businessId, name, hypothesis, currency, riskMaxCents, reinvestmentPercent?, evidence?, idempotencyKey }` |
| `/api/economy/growth-experiments/:experimentId/evaluate` | POST | evaluation payload as implemented |
| `/api/economy/growth-experiments/:experimentId/allocate` | POST | `{ walletId, dispatchLive?, idempotencyKey }` |

Rules:

- Treasury is simulation-only. `dispatchLive` must not cause a live transfer.
- Financial accounting uses integer cents, currency filtering, strict category/sign semantics and bounded signed totals.
- Growth allocation uses recorded evidence, not caller-fabricated profitability claims.
- Concurrent reservations, insufficient funds, reversal and exact replay are explicitly tested.

## 14. Phase 13 device lifecycle API

| Endpoint | Method/protocol | Key request schema |
| --- | --- | --- |
| `/api/devices/register` | POST | `{ name, surface, scopes?, metadata?, idempotencyKey }`; default scopes are least-privilege conversation/live scopes |
| `/api/devices` | GET | list owner devices |
| `/api/devices/:deviceId/revoke` | POST | `{ reason?, idempotencyKey }` |
| `/api/devices/conversations` | POST/GET | create/list; create `{ title, metadata?, idempotencyKey }` |
| `/api/devices/conversations/:conversationId` | GET | detail |
| `/api/devices/conversations/:conversationId/events` | GET | ordered replay |
| `/api/devices/sessions` | POST | connect: `{ deviceId, conversationId, sessionId?, surface?, page?, speak?, voice?, clientLastEventSeq?, metadata?, idempotencyKey }` |
| `/api/devices/sessions/:sessionId/events` | POST | `{ eventType, payload?, turnId?, idempotencyKey }`; constrained event types include user text/audio/speech/interruption/page/control/unreal/clear |
| `/api/devices/sessions/:sessionId/disconnect` | POST | `{ note?, idempotencyKey }` |
| `/api/devices/sessions/:sessionId/interrupt` | POST | `{ turnId?, reason?, idempotencyKey }` |
| `/api/devices/unreal/adapter` | POST | `{ deviceId, conversationId, clientLastEventSeq?, capabilities?, idempotencyKey }` |

Rules:

- Connect requires `conversation.write`, `conversation.read` and `ash.live`.
- Voice output/input and desktop/mobile/Unreal control require matching granular scopes.
- Sequences are allocated under conversation row locking with unique `(conversationDbId, sequence)` and `(conversationDbId, idempotencyKey)` constraints.
- Lock ordering is device → conversation → session to reduce deadlock risk.
- A linked session cannot change surface, rebind another device session or escalate voice input/output after start.
- Device sessions bind users to registered surfaces/scopes; they do not prove physical hardware identity or replace OS-level client security.

## 14.1 Phase 21 scoped desktop-control foundation API

| Endpoint | Method/auth | Key request schema |
| --- | --- | --- |
| `/api/devices/control/pairing-codes` | POST user | `{ deviceId }`; creates a single-use plaintext pairing code that expires after 10 minutes and is never stored plaintext |
| `/api/devices/control/agent/pair` | POST public, rate-limited | `{ code, deviceId, name, metadata? }`; exchanges a valid unused code for a hashed-at-rest agent bearer token |
| `/api/devices/control/status` | GET user | owner control state, redacted paired agents, recent jobs and recent audit events |
| `/api/devices/control/emergency-stop` | POST user | `{ reason? }`; halts job issue, cancels queued jobs and signals running-job cancellation |
| `/api/devices/control/resume` | POST user | clears emergency-stop state; cancelled jobs are not silently requeued |
| `/api/devices/control/jobs` | POST user | `{ deviceId, actionType: system_info|open_url|show_notification, payload?, idempotencyKey }` |
| `/api/devices/control/jobs` | GET user | optional `deviceId`, `status`, `limit` filters |
| `/api/devices/control/jobs/:jobId` | GET user | job detail plus ordered audit events |
| `/api/devices/control/jobs/:jobId/cancel` | POST user | `{ reason?, idempotencyKey }` |
| `/api/devices/control/agents/:agentId/revoke` | POST user | `{ reason? }`; revokes the agent credential and marks unfinished agent-claimed jobs cancelled without claiming execution |
| `/api/devices/control/agent/heartbeat` | POST agent bearer | liveness plus emergency-stop state and running-job cancellation signals |
| `/api/devices/control/agent/poll` | POST agent bearer | atomically claims at most one queued low-risk job with a short lease |
| `/api/devices/control/agent/jobs/:jobId/result` | POST agent bearer | `{ status: succeeded|failed|cancelled, result?, error? }` |

Rules:

- This is a least-capability foundation only. Supported actions are `system_info`, `open_url` and `show_notification`; shell commands, file access, credential access, screen capture, mouse control and keyboard control are not implemented or implied.
- Control jobs require an active desktop-surface device with explicit `desktop.control` scope. Device/agent revocation, account suspension and emergency stop are enforced server-side before job issue or completion acceptance.
- Revoking the underlying desktop device also revokes its control agents and cancels unfinished control jobs in the same transaction.
- Agent tokens are random bearer secrets stored only as SHA-256 hashes. Pairing codes are also stored only as hashes, expire quickly, and can be used once.
- Pairing is rate-limited more strictly; agent heartbeat/poll/result endpoints also have per-IP rate limits.
- Job creation is exact-retry safe by `(userId, idempotencyKey)`; reusing a key with different device/action/payload returns 409.
- At most 100 unfinished control jobs may exist per user at once; terminal jobs do not count against that queue bound.
- Job cancellation is exact-retry safe through its recorded cancellation key/parameters; cancellation of an already terminal job or a mismatched retry returns 409.
- Job status transitions and pairing/revocation/emergency-stop decisions are written to `device_control_audit_events`.
- The reference Node agent is a development foundation, not a signed production installer and not proof of physical desktop control. It requires HTTPS for remote API access and permits plaintext HTTP only for localhost development.

## 15. Database schema groups by product area

| Area | Primary tables |
| --- | --- |
| Identity/auth | `users`, `admin_users`, `api_keys`, credential/reset/verification state, `subscriptions` |
| Credits/billing | `credit_transactions`, `credit_usage_events`, `processed_stripe_events`, `creator_*` payout tables |
| Business/Empire | `businesses`, `business_connections`, `business_health_*`, `business_team`, `business_expenses`, `revenue_streams`, `custom_business_types` |
| Memory/intelligence | `user_memory`, `ash_*` knowledge/research/memory tables, `business_memory`, `business_dna_*`, cognitive/executive tables |
| Governance | `pending_approvals`, `ash_control_settings`, `audit_trail_entries`, `business_timeline_events`, domain/outbox events |
| Workspace/factory | `business_workspaces`, `project_*`, `factory_*` |
| Commerce | legacy `commerce_*` catalog tables plus lifecycle `commerce_checkout_sessions`, `commerce_orders`, `commerce_entitlements`, `commerce_inventory_*`, `commerce_suppliers`, `commerce_returns`, `commerce_settlements` |
| Acquisition | `acquisition_*` |
| Operations | `operations_*` |
| Learning | `learning_*` |
| Economy | `economy_*` |
| Devices/live | `device_*`, `chat_sessions`, `media_blobs` |
| Providers/extensions | `provider_*`, `system_connectors`, `user_credentials`, `custom_integrations`, `custom_integration_versions`, `capability_requests` |

Use table names as integration references, not as permission to query the database directly from the browser. Browser code must call backend APIs.
