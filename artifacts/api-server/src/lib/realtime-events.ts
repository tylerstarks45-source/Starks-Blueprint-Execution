import { ASH_LIVE_PATH, ASH_LIVE_SUBPROTOCOL } from "./ash-live/protocol";
import { COMPUTE_VIEWPORT_PROXY_PATH_PREFIX, COMPUTE_VIEWPORT_PROXY_PROTOCOL, COMPUTE_VIEWPORT_PROXY_TRANSPORT } from "./compute/viewport-proxy-contract";

export const ASH_LIVE_SERVER_EVENT_TYPES = [
  "ash.speech",
  "ash.speech.error",
  "ash.text",
  "ash.turn.end",
  "avatar.cue",
  "avatar.state",
  "compute.progress",
  "error",
  "pong",
  "session.cleared",
  "session.history",
  "session.ready",
  "session.updated",
  "task.progress",
  "tasks.snapshot",
  "transcript.user",
] as const;

export const REALTIME_EVENT_CONTRACTS = [
  {
    contractId: "ash-live.websocket.v1",
    transport: "authenticated WebSocket JSON messages",
    path: ASH_LIVE_PATH,
    subprotocol: ASH_LIVE_SUBPROTOCOL,
    clientMessageSchemaExport: "ClientMessage",
    serverMessageSchemaExport: "AshLiveServerMessage",
    clientEventTypes: ["session.start", "session.clear", "user.text", "user.audio", "user.speech_start", "user.interrupt", "ping"],
    serverEventTypes: ASH_LIVE_SERVER_EVENT_TYPES,
    requiredServerEnvelopeFields: ["type"],
    sensitivePayloadsProhibited: true,
    authentication: "active user credential offered through WebSocket subprotocol and verified server-side",
  },
  {
    contractId: "compute.viewport-rfb.websocket.v1",
    transport: "websocket binary RFB proxy",
    path: COMPUTE_VIEWPORT_PROXY_PATH_PREFIX,
    subprotocol: COMPUTE_VIEWPORT_PROXY_PROTOCOL,
    protocolFamily: COMPUTE_VIEWPORT_PROXY_TRANSPORT,
    clientMessageSchemaExport: "RFB client messages parsed by parseRfbClientMessages in viewport-proxy implementation",
    serverMessageSchema: "binary RFB server frames; no JSON event envelope",
    binaryFrameTransport: true,
    providerStreamUrlExposed: false,
    providerAuthMaterialExposed: false,
    sensitivePayloadsProhibited: true,
    authentication: "short-lived viewport connection ticket offered through WebSocket subprotocol and verified server-side",
  },
] as const;
