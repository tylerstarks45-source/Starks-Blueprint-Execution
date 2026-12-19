# @workspace/desktop

A lightweight [Tauri](https://tauri.app) desktop shell that wraps the
`artifacts/web` app in a native window — no bundled frontend assets, just a
thin webview pointed at the live site (or a local dev server).

## How it works

The window is created programmatically in `src-tauri/src/main.rs` and loads
whatever URL is set in the `DESKTOP_APP_URL` environment variable, falling
back to `https://starksglobalgroup.net` if unset. `tauri.conf.json`'s
`frontendDist` points at a placeholder (`dist-shell/index.html`) purely to
satisfy Tauri's build requirements — it is never actually rendered.

## Requirements

- Rust (`rust-stable` module) + Cargo
- System libs: webkitgtk, gtk3, libsoup3, librsvg, glib, cairo, pango,
  gdk-pixbuf, atk (Linux/Replit — already provisioned in this workspace)

## Scripts

- `pnpm --filter @workspace/desktop run dev` — launch the shell pointed at
  `http://localhost:22333` (the `artifacts/web` dev server) by default.
  Override with `DESKTOP_APP_URL=<url> pnpm --filter @workspace/desktop run dev`.
- `pnpm --filter @workspace/desktop run build` — produce a native installer
  (AppImage/deb/msi/dmg depending on host OS) that points at the production
  URL (`https://starksglobalgroup.net`) by default. Set `DESKTOP_APP_URL`
  in the runtime environment when launching the binary against a local
  test site.

To enable a platform's download on the web Install page, set its build
variable to the signed release's HTTPS installer URL and rebuild the web
app. The variables are `VITE_DESKTOP_WINDOWS_DOWNLOAD_URL`,
`VITE_DESKTOP_MACOS_DOWNLOAD_URL`, and `VITE_DESKTOP_LINUX_DOWNLOAD_URL`.
Configure a URL after the installer has passed acceptance on its target OS.

## Release validation

`.github/workflows/client-release-validation.yml` builds the Tauri shell on
Windows, macOS, and Linux and uploads the resulting bundles as unsigned CI
artifacts. Those artifacts prove compilation and packaging only. They are not
production release assets until the owner supplies platform signing credentials,
signing/notarization is completed, the installers pass target-OS acceptance,
and the signed files are uploaded to owner-controlled release hosting.

The same workflow typechecks the mobile app and builds the Expo static update
bundles. Expo static bundles are not native App Store/Play Store builds; native
mobile release still requires owner-controlled Expo/Apple/Google credentials,
signing assets, device or emulator acceptance, and store review.

## Notes

- This package is intentionally excluded from the root `tsconfig.json`
  project references (per `pnpm-workspace` conventions for leaf artifacts) —
  it has no TypeScript to typecheck.
- Building actual installers (`tauri build`) requires the full native
  toolchain for the target platform (e.g. `dpkg`/`rpm` tooling on Linux,
  Xcode on macOS, WiX on Windows) which may not all be present in every
  environment; `cargo check` is a fast way to verify the Rust code compiles
  without producing a full bundle.

## Scoped control agent (development foundation)

`control-agent/agent.mjs` is a dependency-free Node.js reference agent for the
server's scoped desktop-control protocol. It is intentionally **not** hidden or
unrestricted computer control. The implemented actions are:

- `system_info` — basic OS/runtime/agent metadata plus truthful capability status;
- `open_url` / `open_website` — open a credential-free HTTP/HTTPS URL in the default browser;
- `open_browser` / `open_search_engine` / `create_browser_tab` — open browser or search pages in the default browser;
- `show_notification` — best-effort native notification;
- `browse_files`, `read_file`, `create_file`, `edit_file`, `move_file`, and `file_download` — local file operations for paths authorized by backend folder scopes;
- `observe_screen` / `capture_screenshot` — best-effort OS screenshot capture where the required platform tool exists.

`edit_file` replaces the complete file when `content` is supplied. A `patch`
must be JSON text with `find`, `replacement`, and optional `replaceAll`; it is
not a unified diff. `file_download` requires `destinationPath` so backend
folder-scope policy cannot be bypassed. Downloads are limited to 25 MB, do
not overwrite existing files, and do not follow redirects; callers must provide
the final authorized URL. Remote downloads must use HTTPS; plaintext HTTP is
permitted only for loopback smoke tests. Screenshots are limited to 750 KB so
they fit the backend evidence boundary.

It does not implement shell commands, browser DOM control, mouse control,
keyboard control, credential access, or persistence as an operating-system
service. Production local control still requires signed installers,
user-visible consent, OS service/update hardening, additional action policy
review, and platform acceptance evidence.

When the agent starts, it reports this exact supported-action manifest to the
backend so ASH and the Devices page do not treat unimplemented physical-control
actions as available merely because an agent is paired.

Pairing is initiated by a signed-in user through the backend. The Install and
Devices pages can download the same reference agent source as
`starks-control-agent.mjs`, so end users do not need a repository checkout. The
reference agent requires
Node.js 18 or newer. The pairing code is single-use and expires after 10
minutes. The agent credential is shown once
and stored locally by the reference agent. New pairings use Windows DPAPI,
macOS Keychain, or Linux Secret Service when available; if none is available,
the agent explicitly warns and falls back to user-only file permissions where
the OS supports them:

```bash
node artifacts/desktop/control-agent/agent.mjs pair \
  --api-base https://your-replit-app.example \
  --device-id dev-... \
  --code dcp_... \
  --name "My desktop"

node artifacts/desktop/control-agent/agent.mjs run
```

`STARKS_CONTROL_API_BASE`, `STARKS_CONTROL_DEVICE_ID` and
`STARKS_CONTROL_PAIRING_CODE` may be used instead of command-line flags when a
secret manager or shell environment is safer than shell history. Remote API
connections must use HTTPS; plaintext HTTP is accepted only for localhost
development and smoke tests.

Existing plaintext reference-agent stores are migrated automatically the next
time the agent runs when an OS credential store is available. The storage
backend can be checked without printing the credential:

```bash
node artifacts/desktop/control-agent/agent.mjs secure-storage-self-test
```

Use Ctrl+C to stop the agent. The web/API emergency-stop control prevents new
jobs from being issued and cancels queued work. The reference agent checks the
cancellation signal before execution and before reporting completion; it skips
execution when authorization or control state cannot be confirmed. Because the
currently allowed OS actions are short-lived and may not be reversible, a late
cancellation is recorded with an explicit warning that the local side effect
may already have occurred. Linux URL-open results record launcher acceptance,
not independent proof that a browser window became visible.
