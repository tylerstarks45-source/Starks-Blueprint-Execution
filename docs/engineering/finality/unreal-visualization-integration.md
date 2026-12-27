# Project FINALITY — Unreal / ASH Visualization Integration Specification

Date: 2026-12-27  
Classification: **PARTIALLY COMPLETE — contracts implemented and browser orbital preview verified; production Unreal/Vagon/Pixel Streaming integration remains external activation pending.**

## 1. Boundary

The current PlayCanvas orbital room is a browser preview/prototype. It is **not** completed Unreal Engine integration. Unreal Engine, Vagon, Pixel Streaming, and final character/environment assets must remain optional presentation layers. The core platform, ASH brain, backend automation, database, compute controls, and financial controls must continue operating if any visualization provider is unavailable.

## 2. Existing implemented contracts

Use the existing TITAN Phase 42 visualization contracts as the source of truth. They define the realtime event families needed by a visualization client:

| Contract family | Purpose |
|---|---|
| `session.ready` / `session.history` | Establish/resume the same ASH session without resetting conversation state |
| `transcript.user` | Recognized typed or spoken user input |
| `ash.text` | Textual ASH response stream/content |
| `ash.speech` | Voice audio chunks correlated by `turnId`, sequence, timing metadata, and final-chunk marker |
| `ash.speech.error` | Voice degradation while text intelligence remains available |
| `avatar.state` / `avatar.cue` | Constrained visual/emotional/activity cues for the avatar/environment |
| `tasks.snapshot` / `task.progress` | Durable business/task progress visible in the environment |
| `ash.turn.end` | Turn completion boundary |
| `user.speech_start` / `user.interrupt` | Barge-in and interruption hints |
| `page.change` / `desktop.control` / `mobile.control` / `unreal.cue` | Authorized cross-surface context and visualization cues |

Unreal must consume these events. It must not implement independent reasoning, memory, tool execution, approval authority, financial authority, or business orchestration.

## 3. Required integration architecture

```
ASH backend / ASH Live session
  -> authorized websocket/event subscription
  -> visualization adapter
  -> Unreal Engine pixel-streamed client or local Unreal client
  -> constrained avatar/environment animation, speech playback, task visualization
```

Rules:

1. ASH remains the only operational brain.
2. Unreal receives visualization cues and media; it does not decide business actions.
3. User input captured in Unreal must be sent back through the existing ASH Live/device-lifecycle auth path with explicit scopes.
4. Voice playback uses `ash.speech` chunks and timing metadata; client-side viseme approximation must be labelled as client-derived when no provider alignment exists.
5. Every sensitive action represented visually still requires backend permission and approval. Visualization is never evidence of authorization.
6. Unreal outages must degrade to the existing web dashboard/text/voice interface without losing data or conversation continuity.
7. No provider secret, stream credential, or owner-private operational data may be embedded in the Unreal client.

## 4. Vagon/Pixel Streaming requirements

Before production activation, the owner or deployment engineer must validate:

1. Unreal project build/version and asset integrity.
2. Pixel Streaming signalling/webserver configuration.
3. Vagon deployment region, scaling, cost, session limits, and availability.
4. Authenticated user mapping from SGG session to stream session.
5. Input sanitization and permission mapping for keyboard/pointer/voice/control events.
6. Network latency and browser/device compatibility.
7. Recording/privacy boundaries and user consent.
8. Failure behavior when stream startup, allocation, or rendering fails.
9. Cost controls and owner-approved spending limits.
10. Shutdown/reclaim behavior for idle streams.

## 5. Acceptance evidence required before claiming Unreal integration complete

A completion claim requires all of the following:

1. Real Unreal scene loads using production-intended assets.
2. A user can establish/resume the same ASH conversation in Unreal and on the web.
3. Text response, speech playback, interruption, and turn boundaries are synchronized by `turnId`.
4. At least one task progress event updates the visual environment from real backend state.
5. Denied permissions are visibly denied and never executed.
6. Stream/provider outage falls back to the web interface without losing session state.
7. No secret or credential appears in client assets, logs, websocket frames, or stream configuration.
8. Load/latency measurements are recorded for representative desktop and mobile browsers.
9. The test uses owner-authorized credentials/infrastructure and records exact cost exposure.
10. The web platform still passes regression when Unreal/Vagon is entirely unavailable.

## 6. Current FINALITY status

| Item | Status |
|---|---|
| Backend visualization contracts | Implemented and verified in controlled environment |
| Browser PlayCanvas orbital preview | Implemented and browser-verified in controlled environment during FINALITY |
| Unreal project as dashboard-only scope | Prepared for integration; not implemented as completed production integration |
| Vagon/Pixel Streaming | Blocked by external deployment/credential/commercial validation |
| Independent platform operation without Unreal | Required and preserved |
