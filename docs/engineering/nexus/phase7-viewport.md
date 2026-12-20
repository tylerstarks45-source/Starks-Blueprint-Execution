# NEXUS Phase 7: Compute Viewport Backend Contracts and Control Arbitration

Status: backend contract layer implemented and offline-verified. Authentic live desktop streaming is **not yet operationally verified** because the server-controlled streaming proxy is not implemented and live provider activation remains credential/commercial/spending blocked.

## Scope

This slice implements the server-side security, grant, connection-state, control-arbitration, protection, recording-reference and visualization-contract integration required by Phase 7. It does not claim that customers can already watch a live remote desktop end-to-end.

Implemented backend endpoints are mounted under `/api/compute`:

- `GET /sessions` for owner-scoped active computer selection across multiple sessions
- `POST /sessions/:sessionId/viewport-grants`
- `POST /viewport-grants/:grantId/connect`
- `POST /viewport-grants/:grantId/disconnect`
- `POST /viewport-grants/:grantId/revoke`
- `GET /sessions/:sessionId/viewport-state`
- `POST /sessions/:sessionId/viewport-control`
- `POST /sessions/:sessionId/sensitive-auth-protection`
- `POST /viewport-grants/:grantId/input`
- `POST /sessions/:sessionId/viewport-recordings`

All routes use `requireAuthActive`. Session and grant ownership are rechecked server-side. Cross-customer access returns not-found semantics rather than leaking existence.

## Durable schema

Migration `0051_nexus_compute_viewport.sql` adds:

- `compute_sessions.viewport_state`
- `compute_sessions.sensitive_auth_protected`
- `compute_viewport_grants`
- `compute_viewport_events`
- `compute_viewport_recordings`

The schema records grant mode, status, connection state, client instance, idempotency key, stream descriptor metadata, encrypted provider stream auth material, grant/ticket expiry, reconnect count, control/protection events and consent metadata. It does not store typed credential content or viewport frames.

## Security and streaming invariants

`artifacts/api-server/src/lib/compute/viewport.ts` implements these invariants:

1. Viewport grants require an owned compute session in `ready`, `idle` or `executing` state so observation can begin while ASH is genuinely working.
2. The selected provider must report `desktop_stream` as supported; if unsupported, no stream is fabricated.
3. Provider stream descriptors are created through the provider contract only.
4. Provider stream URLs and authentication material are server-held; authentication material is encrypted through the existing crypto helper and neither URLs nor authentication material are returned in API-facing sanitized grant objects.
5. Client connection tickets are opaque random values returned once; only SHA-256 hashes are stored.
6. Ticket validation uses constant-time comparison and enforces ticket/grant expiry and active grant status.
7. Grant expiry is bounded to 900 seconds; connection tickets are bounded to 60 seconds and never outlive the grant.
8. Grant revocation clears ticket hashes and encrypted credential references.
9. Disconnecting or closing a viewport only disconnects the grant; it does not terminate the compute session or valid background work.
10. No public unauthenticated stream contract is introduced.
11. Responses explicitly state that a server-controlled streaming proxy is required and that live desktop streaming is not yet operational.

## Control arbitration

The compute control engine now distinguishes `ash`, `user` and `system` actors.

Implemented behavior:

- ASH control actions require `controlOwner` of `ash` or `shared`.
- Customer mouse/keyboard viewport input requires `controlOwner` of `user` or `shared`.
- `takeover` atomically transfers control from `ash`/`shared` to `user` only while the compute session is ready/idle and viewport control is active.
- `return_control` atomically transfers control back to ASH.
- Concurrent mouse/keyboard input remains serialized by the existing compute-session control engine; one action wins and conflicting action attempts receive `control_conflict`.
- `pause` blocks subsequent compute control actions without terminating the compute session.
- `resume` re-enables control explicitly.
- `emergency_stop` marks the viewport emergency-stopped, revokes active grants, clears credential references, records the emergency event and requests provider termination. If termination cannot be verified, that uncertainty is recorded rather than hidden.

Pause is a control pause, not a claim that provider pixel capture is suspended by a live proxy. That distinction matters because the live proxy does not exist yet.

## Sensitive authentication protection

Sensitive-authentication protection can be enabled through an interactive grant. While enabled:

- new viewport grants are refused
- new streaming connections are refused
- existing connection tickets are invalidated
- ASH screenshot, terminal, file, mouse and keyboard control is blocked
- customer handoff input remains possible after explicit takeover
- disabling protection requires customer control
- control can then be returned to ASH

This is backend enforcement only. Actual pixel suspension still requires the future server-controlled streaming proxy.

## Recording and replay truthfulness

Authorized recording requests require explicit consent. Because no verified provider recording/replay capability exists, the current implementation creates only a `provider_unsupported` recording reference with a precise failure reason. It does not start recording, store frames, create a replay artifact or claim replay availability.

## Activity history

Viewport events are written both to compute-session event history and dedicated viewport event history. The viewport state response also exposes owner-scoped compute lifecycle events and redacted terminal/file/screenshot/input action history; credential-shaped keys and common token/password patterns are redacted before API exposure. Keyboard activity records type/kind and a redaction marker only; typed text and exact credential length are never copied into viewport or compute action history. Browser/application/software-development activity is represented only through genuine compute evidence and provider pixels; no synthetic semantic telemetry is fabricated.

## Visualization integration

`artifacts/api-server/src/lib/visualization-contracts/index.ts` now publishes a `computeViewport` state-consumer contract and a `computeViewportState` channel. Visual clients may consume genuine compute/session/grant/event state only. They are explicitly forbidden from inferring authorization, synthesizing frames/progress or creating separate viewport intelligence.

This is contract integration only. No frontend redesign or Unreal visual implementation was performed.

## What remains externally or technically blocked

Phase 7 cannot be marked fully accepted yet because the following remain incomplete:

1. server-controlled authenticated noVNC/WebSocket streaming proxy
2. owner-authorized live E2B credentials/commercial approval/spending activation
3. live provider-hosted observation of cursor, keyboard, browser, application, terminal, file and software-development activity
4. verified recording/replay capability
5. production deployment and real-user acceptance validation

The implementation intentionally reports these gaps in state responses instead of pretending that contract tests are live desktop verification.
