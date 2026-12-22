# NEXUS Phase 7: Compute Viewport Backend Contracts, Streaming Proxy and Control Arbitration

Status: backend contract layer and server-controlled streaming proxy are implemented and offline-verified. Authentic live desktop streaming is **not yet end-to-end operationally verified** because owner-authorized live provider credentials, commercial approval, spending activation and production deployment remain external blockers.

## Scope

This slice implements the server-side security, grant, connection-state, streaming-transport, control-arbitration, protection, recording-reference and visualization-contract integration required by Phase 7. It does not claim that customers can already watch a production live remote desktop end-to-end.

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

The server-controlled media transport is:

- `WS /api/compute/viewport-proxy/:grantId`
- required subprotocols: `compute-viewport.v1` and `auth.<connectionTicket>`

All HTTP routes use `requireAuthActive`. WebSocket upgrades atomically consume the short-lived connection ticket after validating browser Origin when present and rechecking grant/session/permission/restriction state; missing, invalid, expired or previously used tickets are rejected before opening any provider connection. Session and grant ownership are rechecked server-side. Cross-customer access returns not-found semantics rather than leaking existence.

## Durable schema

Migration `0051_nexus_compute_viewport.sql` adds:

- `compute_sessions.viewport_state`
- `compute_sessions.sensitive_auth_protected`
- `compute_viewport_grants`
- `compute_viewport_events`
- `compute_viewport_recordings`

The schema records grant mode, status, connection state, client instance, idempotency key, stream descriptor metadata, encrypted provider stream auth material, grant/ticket expiry, reconnect count, control/protection events and consent metadata. It does not store typed credential content or viewport frames.

## Security and streaming invariants

`artifacts/api-server/src/lib/compute/viewport.ts` and `artifacts/api-server/src/lib/compute/viewport-proxy.ts` implement these invariants:

1. Viewport grants require an owned compute session in `ready`, `idle` or `executing` state so observation can begin while ASH is genuinely working.
2. The selected provider must report `desktop_stream` as supported; if unsupported, no stream is fabricated.
3. Provider stream descriptors are created through the provider contract only.
4. Provider stream URLs and authentication material are server-held; authentication material is encrypted through the existing crypto helper and neither URLs nor authentication material are returned in API-facing sanitized grant objects.
5. Client connection tickets are opaque random values returned once; only SHA-256 hashes are stored.
6. Ticket validation enforces ticket/grant expiry and active grant status; proxy upgrade consumption is atomic and single-use, so replaying an accepted ticket is rejected even before expiry.
7. Grant expiry is bounded to 900 seconds; connection tickets are bounded to 60 seconds and never outlive the grant.
8. Grant revocation clears ticket hashes and encrypted credential references.
9. Disconnecting or closing a viewport only disconnects the grant; it does not terminate the compute session or valid background work.
10. No public unauthenticated stream contract is introduced.
11. The browser never receives the provider stream URL or provider VNC password. The proxy derives the credential-free upstream `/websockify` WebSocket URL server-side.
12. The proxy requires exact downstream RFB 3.8 negotiation and performs the upstream RFB 3.8/VNC-authentication handshake using the server-held credential. Downstream, the browser receives a ticket-authenticated no-authentication RFB session suitable for noVNC.
13. The VNC DES challenge-response implementation is validated against a public RFB challenge/response test vector.
14. Provider frames are relayed only after genuine upstream authentication. No simulated, prerecorded or fabricated frames are generated.
15. Streams close when the grant is revoked/expired/disconnected, sensitive-authentication protection is active, the compute session leaves the live-ready state set, emergency stop occurs, account suspension/spend restriction becomes active, or view permission is removed. Database-backed revocation enforcement is polled at one-second intervals.
16. Backpressure, payload size, connection-count and pre-authentication queue limits are bounded; WebSocket ping heartbeats keep otherwise idle media connections alive.

## Raw-stream input filtering and audit

RFB client messages are parsed across arbitrary WebSocket fragmentation. Unsupported extension message types fail closed rather than being relayed without interpretation.

- Read-only grants drop keyboard, pointer and clipboard input.
- Interactive grants forward keyboard/pointer/clipboard input only while `controlOwner=user`, viewport control is active, sensitive protection is off, the compute session is live-ready, the account is not suspended/spend-blocked, and the corresponding keyboard or mouse permission remains enabled; clipboard input uses the keyboard-input permission because the current compute permission model has no separate clipboard-control permission.
- Input authorization is cached for at most 100 ms per input class to avoid a database query for every high-frequency pointer movement.
- Forwarded and dropped input is written as one-second aggregate viewport audit events. Exact keys, pointer positions and clipboard contents are intentionally not written.
- Pause drops input but does not terminate video. Sensitive-authentication protection terminates/suspends the stream path because pixels themselves are restricted.
- The pre-existing bounded HTTP viewport-input endpoint remains available for schema-validated mouse/keyboard actions through the compute control engine.

## Control arbitration

The compute control engine distinguishes `ash`, `user` and `system` actors.

Implemented behavior:

- ASH control actions require `controlOwner` of `ash` or `shared`.
- Customer mouse/keyboard viewport input requires exclusive `controlOwner=user` in the raw streaming path.
- `takeover` atomically transfers control from `ash`/`shared` to `user` only while the compute session is ready/idle and viewport control is active.
- `return_control` atomically transfers control back to ASH.
- Concurrent schema-bounded mouse/keyboard input remains serialized by the existing compute-session control engine; one action wins and conflicting action attempts receive `control_conflict`.
- `pause` blocks subsequent compute control actions without terminating the compute session.
- `resume` re-enables control explicitly.
- `emergency_stop` marks the viewport emergency-stopped, revokes active grants, clears credential references, records the emergency event and requests provider termination. If termination cannot be verified, that uncertainty is recorded rather than hidden.

## Sensitive authentication protection

Sensitive-authentication protection can be enabled through an interactive grant. While enabled:

- new viewport grants are refused
- new streaming connections are refused
- existing connection tickets are invalidated
- existing proxied streams are closed by authorization polling
- ASH screenshot, terminal, file, mouse and keyboard control is blocked
- customer handoff input remains possible after explicit takeover
- disabling protection requires customer control
- control can then be returned to ASH

## Recording and replay truthfulness

Authorized recording requests require explicit consent. Because no verified provider recording/replay capability exists, the current implementation creates only a `provider_unsupported` recording reference with a precise failure reason. It does not start recording, store frames, create a replay artifact or claim replay availability.

## Activity history

Viewport events are written both to compute-session event history and dedicated viewport event history. The viewport state response also exposes owner-scoped compute lifecycle events and redacted terminal/file/screenshot/input action history; credential-shaped keys and common token/password patterns are redacted before API exposure. Keyboard activity records type/kind and a redaction marker only; typed text and exact credential length are never copied into viewport or compute action history. Browser/application/software-development activity is represented only through genuine compute evidence and provider pixels; no synthetic semantic telemetry is fabricated.

## Frontend integration

The React `/compute` surface uses the noVNC library against the server-controlled proxy only. It passes the one-time connection ticket as a WebSocket subprotocol and never receives the provider URL or provider credential. Read-only grants create a view-only noVNC client. Interactive grants can send input only when the server-side control and permission checks allow it; otherwise the proxy drops that input.

## Visualization integration

`artifacts/api-server/src/lib/visualization-contracts/index.ts` publishes a `computeViewport` state-consumer contract and a `computeViewportState` channel. Visual clients may consume genuine compute/session/grant/event state only. They are explicitly forbidden from inferring authorization, synthesizing frames/progress or creating separate viewport intelligence.

## Remaining external or technical blockers

Phase 7 cannot be marked fully live-accepted yet because the following remain incomplete:

1. owner-authorized live E2B credentials/commercial approval/spending activation
2. live provider-hosted end-to-end observation of cursor, keyboard, browser, application, terminal, file and software-development activity
3. verified provider recording/replay capability
4. production deployment and real-user acceptance validation
5. provider support beyond the implemented RFB 3.8 VNC-authentication path, if a provider selects another security type or nonstandard extension

The implementation intentionally reports live-provider activation as pending instead of pretending that offline proxy tests are production desktop verification.
