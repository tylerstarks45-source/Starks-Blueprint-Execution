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

## Notes

- This package is intentionally excluded from the root `tsconfig.json`
  project references (per `pnpm-workspace` conventions for leaf artifacts) —
  it has no TypeScript to typecheck.
- Building actual installers (`tauri build`) requires the full native
  toolchain for the target platform (e.g. `dpkg`/`rpm` tooling on Linux,
  Xcode on macOS, WiX on Windows) which may not all be present in every
  environment; `cargo check` is a fast way to verify the Rust code compiles
  without producing a full bundle.
