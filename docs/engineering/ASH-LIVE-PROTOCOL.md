# ASH Live: realtime protocol for the simulator, Unreal and other ASH bodies

ASH Live is one secure WebSocket that any ASH "body" connects to: the web simulator at `/ash-live`, and future Unreal Engine, desktop, mobile, in-car or robot clients. Every body talks to the same ASH: the same tool-using agent, personality, memory, ASH Control rules and missions as the chat dock. A body never runs its own AI and never holds OpenRouter or voice-provider keys.

Code: `artifacts/api-server/src/lib/ash-live/` (`protocol.ts` is the contract, `server.ts` the session), shared prompt in `lib/ash-agent/context.ts`, simulator in `artifacts/web/src/pages/AshLivePage.jsx`, tests in `src/__tests__/ash-live.test.ts`.

## Transport decision

| Option | Verdict |
| --- | --- |
| WebSocket (`ws`, same port as the API) | **Used now.** Requires the deployment proxy to forward the WebSocket upgrade, from browsers and from Unreal (built-in `WebSockets` module), carries JSON events and audio chunks both ways, no extra infrastructure. |
| SSE + HTTP POST | Rejected: one-way, so interrupts and audio need a second channel. |
| WebRTC | Later, only if measured latency needs it. It offers audio-specific congestion and jitter handling, but adds signaling and may require TURN and a media gateway. Echo cancellation is a client concern. The event protocol below stays the same; only the audio path would move. |

## Connecting

1. Open `wss://<api-host>/api/ash-live`. Browsers must come from an allowed origin (`ALLOWED_ORIGINS` or Replit domains); native clients send no `Origin`.
2. Offer two values in `Sec-WebSocket-Protocol`: `ash-live.v1` and `auth.<JWT from POST /api/auth/login>`. The server selects only `ash-live.v1` and validates the JWT before upgrading. Missing or invalid credentials return HTTP 401. Never put the credential in the URL or log the request header. The server rechecks it during turns and progress polling and closes revoked sessions with `4401`.
3. The server replies `session.ready` with the protocol version and the fixed animation vocabulary, then `avatar.state` `idle` and a `tasks.snapshot`.
4. Optional `session.start` sets `surface` (`live`, `unreal`, `desktop`, `mobile`, `web`), `page`, `speak`, `voice`. It can be sent again at any time without starting a new realtime connection. When `deviceSessionId` links a durable device session, server-owned `session.history` is authoritative and replacement client history must not be sent. Only an unlinked legacy client may supply client `history` on its first call before a turn (up to 20 text messages, each up to 8,000 characters). Client history is conversation context, never an approval, identity claim, or completed action.
5. For a durable shared conversation, first use the Phase 13 device REST lifecycle below and pass its `deviceSessionId` in `session.start`. The server then ignores replacement client history, restores the server-owned conversation, fixes the surface to the registered device session, records user/assistant/interruption events in the ordered shared log, and rejects scope or surface escalation.

Limits: 500 connections per process, 5 sessions per user per process (HTTP 429), 20 turns a minute per connection, 12 MB per message, 30-second ping/pong heartbeat. Reconnect with backoff on any other close. Unlinked realtime history is per connection; linked device conversations are server-owned and reconnectable, and long-term memory is shared.

## Client → server

| type | fields | meaning |
| --- | --- | --- |
| `session.start` | `surface?`, `page?`, `speak?`, `voice?`, `deviceSessionId?`, `history?` | Settings and optional first-call text history (`role`, `content`). With `deviceSessionId`, server-owned history and registered device settings win. |
| `session.clear` | – | Interrupt the active turn and reset recent conversation history. Does not delete long-term memory or stop missions. |
| `user.text` | `text`, `turnId?` | A typed or locally transcribed turn. |
| `user.audio` | `audioBase64`, `mimeType?`, `turnId?` | One spoken utterance (webm, ogg, wav, mp3, m4a). The server transcribes it. |
| `user.speech_start` | – | The user started talking. ASH stops speaking at once (barge-in). |
| `user.interrupt` | – | Stop button. Same effect. |
| `ping` | – | App-level keepalive; answered with `pong`. |

One backend turn runs at a time per connection. If you send a turn while the prior turn is still winding down, the server returns `turn_busy`; wait and retry deliberately. Stop local playback immediately on any interruption, even after the server finished sending speech. Interrupting stops new tool calls, but does not undo a tool that already started or cancel a background mission.

## Server → client

| type | fields | meaning |
| --- | --- | --- |
| `session.ready` / `session.updated` | `settings`; `protocol`, `sessionId`, `vocabulary` on ready only | Connected / settings changed. |
| `session.cleared` | – | Conversation history reset. |
| `avatar.state` | `state`: `idle` \| `listening` \| `thinking` \| `speaking` | Drive idle, listening, thinking and talking loops. |
| `avatar.cue` | `turnId`, `emotion`, `gesture`, `facialExpression` | Facial expression and one gesture for the reply. |
| `transcript.user` | `turnId`, `text`, `source` | Confirms an accepted typed turn (`text`) or recognized utterance (`voice`). |
| `ash.text` | `turnId`, `text` (markdown), `spokenText`, `actions`, `steps` | Her full reply, the workspace actions to apply (e.g. `navigate`) and the tools she ran (`ok`, `approvalId` when it is waiting for the owner). |
| `ash.speech` | `turnId`, `seq`, `last`, `text`, `mimeType`, `audioBase64`, `audioTiming` | One synthesized reply (`seq: 0`, `last: true`). `audioTiming.audioBytes` is measured exactly; duration, word timings and viseme track are `null` when the provider did not supply them. Use `text` for captions and the local audio playback clock/signal for lip-sync when `alignmentSource` is `client_derived`. |
| `ash.speech.error` | `turnId`, `code`, `message` | Voice failed; show the text instead. |
| `ash.turn.end` | `turnId`, `interrupted` | The turn is over. When `interrupted` is true, drop any queued audio for that turn. |
| `tasks.snapshot` / `task.progress` | `missionId`, `goal`, `status`, `stepsDone`, `stepsTotal`, `currentStep`, `waitingFor` | Background missions. `tasks.snapshot` wraps rows in `tasks`; `task.progress` is one row. Progress polls every five seconds. |
| `error` | `code`, `message`, `turnId?` | `bad_message`, `turn_busy`, `rate_limited`, `no_speech`, `out_of_credits`, `daily_ai_limit`, `device_session_invalid`, `device_session_mismatch`, `device_surface_mismatch`, `device_scope_missing`, `unavailable`. |

## Durable device lifecycle

The REST lifecycle creates the durable objects a realtime client binds to. Every route requires the same active account authentication as the rest of the API; request validation runs only after authentication. Mutations require an idempotency key. Exact retries replay the original outcome; reusing a key with different parameters returns 409.

1. `POST /api/devices/register` creates a device identity for `web`, `desktop`, `mobile`, `live` or `unreal`. Default scopes are least-privilege conversation access plus ASH Live: `conversation.read`, `conversation.write`, `ash.live`. Sensitive permissions are explicit: `voice.input`, `voice.output`, `desktop.control`, `mobile.control`, `unreal.animation`.
2. `POST /api/devices/conversations` creates a server-owned shared conversation. `GET /api/devices/conversations/:id` returns its durable message state; `GET /api/devices/conversations/:id/events?afterSeq=n` returns ordered replay. When `deviceId` is supplied, that device must be active and have `conversation.read`.
3. `POST /api/devices/sessions` connects or reconnects a device to a conversation. Connect requires `conversation.read`, `conversation.write` and `ash.live`; voice output additionally requires `voice.output`. The server allocates monotonically increasing per-conversation event sequences under row locking. `clientLastEventSeq` controls replay after reconnect.
4. `POST /api/devices/sessions/:sessionId/events` appends scoped protocol events. Voice input events require `voice.input`; desktop/mobile control events require their matching control scope; Unreal cues require `unreal.animation` and are constrained to the fixed cue vocabulary.
5. `POST /api/devices/sessions/:sessionId/disconnect` ends a session while preserving replay. Reconnecting with the same `sessionId` creates a `session.reconnect` event and increments `reconnectCount`.
6. `POST /api/devices/sessions/:sessionId/interrupt` records interruption. `POST /api/devices/:deviceId/revoke` revokes the device, marks active sessions revoked, writes `device.revoked` events, and prevents further connect/event use.
7. `POST /api/devices/unreal/adapter` performs the constrained Unreal adapter handshake and returns protocol/cue vocabulary plus explicit `signedNativeReleaseAvailable: false` and `realUnrealAssetsVerified: false` until those external artifacts exist and are verified.

The event log is append-only. Sequence numbers are unique and ordered per conversation. Device sessions are bound to authenticated user accounts and are not public unauthenticated capabilities. Production desktop/mobile/native clients must still implement local consent, secure credential storage and platform-specific release signing.

## Animation rules (Unreal and other bodies)

Emotions are `neutral, warm, happy, focused, concerned, curious`; gestures are `none, nod, wave, explain, think, celebrate, reassure`. The server picks them from fixed rules (`cueForReply` in `protocol.ts`): for example a tool waiting for approval gives `focused`/`explain`, a failed tool `concerned`/`reassure`. The model never writes animation commands, so a body only ever receives one of these names. Map each to a pre-built animation or blend shape set and ignore names you don't know (new ones may be added under the same protocol version).

Phase 42 fixed visual vocabularies are additive contract metadata in `session.ready` and the Unreal adapter response: supported visemes `sil, PP, FF, TH, DD, kk, CH, SS, nn, RR, aa, E, I, O, U`; facial expressions `neutral, warm_smile, focused_brow, concerned_brow, curious_raise, celebration_smile`; forms `natural_black_particles, photorealistic_female_face, thinking_brain, business_statistics, graphs, voice_energy, task_specific, user_requested`; morph commands `set_form, blend_form, return_to_natural_particles, show_thinking_brain, present_business_statistics, present_graph, show_voice_energy, show_task_specific_form`; extended visual states `idle, listening, thinking, researching, engineering, browser_execution, computer_execution, business_operations, speaking, error`. These are synchronization contracts only: they do not claim that owner-supplied Unreal or Spline assets already exist.

Lip-sync: drive visemes locally from the audio you play (for example Unreal's audio envelope or a viseme plugin). Speech arrives as mp3; decode it with a runtime audio importer. The server includes exact encoded byte length in `audioTiming.audioBytes` and nullable duration/word/viseme alignment fields; `null` means no provider alignment was supplied, not a fabricated zero duration.

## Unreal adapter checklist

**Dashboard integration:** The signed-in web client binds ASH Live to a durable server-owned shared conversation and device session before opening the socket. Enabled tabs in the same browser coordinate one shared device/session; separate browsers or native devices use separate sessions but restore the same server-owned conversation. Page changes, user/assistant messages, disconnects and interruption evidence are durable device events rather than browser-local history. The dashboard's `AshAvatarStage` currently renders the portrait placeholder using the session's state, emotion and gesture. A future trusted renderer can receive those cues and the active audio/playhead through the stage adapter. It must not create another conversation, take the browser JWT, or play the same reply independently. Connect and test the Unreal transport with the real character project before enabling it. The steps below are for a *standalone* Unreal client instead.

1. Log in with `POST /api/auth/login`, keep the JWT in memory only.
2. Register an `unreal` device with `unreal.animation` plus any needed voice scopes, create or choose a shared conversation, then call `POST /api/devices/unreal/adapter`. Treat the adapter response's unavailable signed-release and real-asset flags as blocking launch gaps until owner-verified artifacts exist.
3. Connect with the `WebSockets` module, using the two handshake values above; wait for `session.ready` before sending `session.start` with the adapter `sessionId` as `deviceSessionId`. Do not send replacement client history for a linked session.
4. Capture the mic with echo cancellation on, run voice activity detection, stop local playback immediately, send `user.speech_start` the moment speech begins, and send `user.audio` when the utterance ends.
5. Queue `ash.speech` audio by `seq`, stop and clear it on `ash.turn.end` with `interrupted: true`.
6. Drive the character only from `avatar.state` and `avatar.cue`; show `tasks.snapshot` and `task.progress` on the command-center screens. `GET /api/command-center/context` gives the business and portfolio data for the room.
7. Never run anything else from the messages. All business actions happen on the server under ASH Control.

### Minimal Unreal client flow (pseudocode)

~~~text
Connect(offeredProtocols: ["ash-live.v1", "auth." + SessionJwt])
Socket.OnMessage(event):
    session.ready  → SendJson({ type: "session.start", deviceSessionId: AdapterSessionId })
    ash.speech     → If event.turnId == ActiveTurn, enqueue decoded MP3 by seq
    avatar.cue     → Play only an animation from the local allowlist
    ash.turn.end   → If interrupted, discard remaining audio for event.turnId
Mic.OnSpeechStart  → StopLocalAudio(); SendJson({ type: "user.speech_start" })
Mic.OnUtteranceEnd → ActiveTurn = NewGuid(); SendJson({ type: "user.audio",
    turnId: ActiveTurn, mimeType: "audio/wav", audioBase64: EncodeBase64(WavBytes) })
~~~

The server's `speaking` state marks synthesis/delivery, not the end of audible playback.
Drive the speaking loop and lip-sync from the local audio player and leave it idle when the queue drains.

## Phase 42 visualization snapshot contract

`GET /api/visualization/contract` returns the fixed backend contract for the future Unreal command room, Builder particle visualization and future Spline adapters. `GET /api/visualization/sessions/:sessionId/state` returns an owner-scoped synchronization snapshot composed from the existing device lifecycle, ASH Live continuity, business records, missions, OMEGA tasks, Builder sessions, revenue projections, exact-cent financial mission records, health metrics, chart descriptors and alerts. `POST /api/visualization/sessions/:sessionId/sync` records a visual client's monotonic `lastRenderedEventSeq` acknowledgement plus optional rendered form/morph/audio playback position; exact idempotent retries replay the acknowledgement, future or backwards sequences are rejected, and the acknowledgement never grants authority. All routes require normal active-account authentication.

The snapshot is presentation-only. It preserves one Executive Brain, one memory/knowledge/tool/execution path and one conversation continuity model. It never creates another intelligence, independent approval authority or visual-only business action path. Disconnecting or crashing the visual client must not stop ASH; reconnect through the durable device session and ordered replay instead.

## Robots and vehicles

ASH Live only carries conversation, expression and progress. It has no motor, steering or driving messages, and none should be added here. A future robot or vehicle client must keep movement in its own certified safety controller; ASH may at most suggest a high-level goal that that controller accepts or refuses.

## Not built yet

- Streaming speech-to-text while the user is still talking (today an utterance is sent when it ends). Plan: Deepgram Flux or similar behind the server, keeping the same `transcript.user` event and adding partial transcripts.
- Token-by-token model streaming. The agent finishes its tool loop before the reply is synthesized.
- Wake word.
- Signed native desktop/mobile releases, a physical mobile-device validation matrix and owner-verified real Unreal character assets. The backend adapter explicitly reports these as unavailable rather than claiming them.
- Production desktop/mobile local-control executors. Phase 13 defines and permission-checks the backend protocol events; local executors must be installed and consent-gated on each client before real machine control is enabled.
- Premium voice: see `ASH-VOICE-PROVIDERS.md`.
