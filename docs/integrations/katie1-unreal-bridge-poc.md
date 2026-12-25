# Katie1 Unreal bridge preparation

## Status

Preparation only. No Katie1 endpoint, Unreal version, authentication method, or
owner-authorized remote bridge is configured in this workspace. The connection
is therefore disabled and has not been tested. This document does not represent
a connected Unreal project.

## Verified in the SGG project

- The regular `/dashboard` remains the default. The orbital room is isolated
  behind the authenticated `/dashboard?orbitalRoom=preview` route.
- The current preview uses the existing PlayCanvas renderer. No Katie1 assets,
  Unreal project, Pixel Streaming client, or remote editor endpoint is present
  in this repository.
- The API's `/api/devices/unreal/adapter` is an ASH device/session handshake.
  Its own UI and API contract explicitly say that it does not verify an actual
  Unreal asset or editor connection. Do not reuse it as an editor-control bridge.
- The project already declares an `mcp_servers` provider category in its
  Connections Hub. That catalog entry is not a live Replit Agent MCP connection.
- Replit's available integration search did not return a Vagon, Unreal, or
  custom MCP connection. GitHub is the only configured integration visible in
  the current workspace snapshot.
- No dashboard, API, authentication, database, or renderer code is changed by
  this preparation.

## Baseline checks

- `pnpm --filter @workspace/web run typecheck`: passed.
- `pnpm --filter @workspace/api-server run typecheck`: passed.
- `pnpm --filter @workspace/api-server exec vitest run src/__tests__/phase13-devices.test.ts`:
  passed, 4 tests. These test the existing device lifecycle and Unreal
  handshake contract, not a connection to Katie1.
- `PORT=22333 BASE_PATH=/ pnpm --filter @workspace/web run build`: passed,
  including PWA generation and 113 prerendered route files.
- `pnpm run typecheck`: not fully green. The separate mockup-sandbox package
  reports unresolved `@vitejs/plugin-react` and
  `@replit/vite-plugin-cartographer` imports in its `vite.config.ts`. The
  web and API typechecks pass independently.
- `git diff --check`: passed.

## Two separate transports

### Editor development control

Use Replit Agent's supported custom MCP connection only after Tyler's existing
Katie1 machine exposes an owner-authorized, authenticated HTTPS MCP endpoint.
The UE 5.9 Unreal MCP is documented as experimental and normally communicates
locally with the Editor. For other UE versions, select a compatible control
surface only after confirming that exact version; UE Remote Control is a
separate beta HTTP/WebSocket API, not itself an MCP server.

The recommended boundary is a small bridge on the existing GPU machine:

1. Keep the Editor's local control interface bound to loopback.
2. Expose only the confirmed, read-only inspection operations through the
   bridge. Do not expose arbitrary console, Python, filesystem, shell, or
   actor-edit operations.
3. Require TLS and authenticated access. Prefer a private or outbound
   authenticated tunnel over opening an Editor port to the internet.
4. Configure the MCP URL and its authentication in Replit's MCP connection
   settings, not in browser code, Git, or chat.
5. Initially allow only connection initialization, tool discovery, and
   explicitly reviewed read-only inspection. Do not invoke mutation tools.

Replit Agent can use a custom MCP server after it is connected in Replit. This
does not give the SGG app runtime access to that MCP connection and does not
make Katie1 reachable by itself.

### End-user rendering

Pixel Streaming/WebRTC is a different transport. It would run a packaged
Katie1 Unreal application on a GPU host and deliver its frames to the isolated
dashboard preview. It requires a streaming frontend, signaling and WebRTC
networking, and a GPU video encoder. A remote editor-control MCP connection is
not a stream, and a stream does not grant editor access.

No Pixel Streaming endpoint, client SDK, session broker, or Vagon Streams
configuration is present or tested. The existing PlayCanvas preview remains
the fallback.

## Details required before a real read-only connection test

Tyler should provide or configure these on the existing Katie1 machine:

- Exact Unreal Engine version and build, OS, and whether the editor is already
  running the Katie1 project.
- Confirmation of which compatible control mechanism is enabled for that
  version: Unreal MCP, or a reviewed MCP wrapper around the version-compatible
  Remote Control API.
- A reachable HTTPS MCP bridge URL and its authentication method. Do not send
  a bearer token or private credential in chat; enter it in Replit's secure
  MCP connection flow.
- The bridge's explicit read-only tool allowlist and confirmation that
  unauthenticated requests and all write/control operations are denied.
- Confirmation that the existing Vagon machine/network allows the connection
  without opening the raw Editor API to the public internet.

If any item is unavailable, stop without attempting a connection. Do not guess
an address, protocol, Unreal version, plugin, or credential.

## Minimal proof-of-concept acceptance

After the prerequisites are supplied, the first test should be an Agent-side
MCP handshake and tool listing, followed only by owner-approved read-only
inspection of Katie1. Confirm the remote project identity and engine version
from the machine; record which read-only tools are available and verify that a
write attempt is rejected without invoking a scene mutation. Keep logs free of
credentials. This test does not alter the SGG dashboard or authorize
Pixel Streaming.

No Replit deployment or persistent GPU service is needed for editor-control
discovery. A Pixel Streaming test would consume the existing Vagon GPU
machine's runtime and network resources; managed streaming, relay/TURN traffic,
concurrency, resolution, frame rate, and uptime may add separate costs. No
machine or paid service was started as part of this preparation.

## Rollback

This preparation adds only this Markdown document. Reverting this isolated
work means deleting `docs/integrations/katie1-unreal-bridge-poc.md`. There is
no active connection to disable and no app behavior or user data to restore.
