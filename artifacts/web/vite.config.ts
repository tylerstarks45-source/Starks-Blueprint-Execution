import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { VitePWA } from "vite-plugin-pwa";
import { getReleaseSha } from "../../scripts/release-sha.mjs";

// PORT is only used by the dev/preview server — it is not needed during
// `vite build`, so fall back to a sensible default when it is absent.
const rawPort = process.env.PORT ?? "22333";
const port = Number(rawPort);

// BASE_PATH controls asset URLs in the built output; default to "/" which
// is correct for this deployment (path-based routing from root).
const basePath = process.env.BASE_PATH ?? "/";

export default defineConfig({
  base: basePath,
  plugins: [
    react(),
    runtimeErrorOverlay(),
    {
      name: "starks-release",
      apply: "build",
      transformIndexHtml() {
        const sha = getReleaseSha();
        return sha ? [{ tag: "meta", attrs: { name: "starks-release", content: sha }, injectTo: "head" }] : [];
      },
    },
    // Minimal offline-fallback service worker. `injectRegister: false` means
    // no auto-registration script is injected — registration happens
    // manually in `src/main.jsx`, gated on `import.meta.env.PROD`, so normal
    // dev/browser behavior is completely unaffected.
    VitePWA({
      injectRegister: false,
      registerType: "autoUpdate",
      manifest: false,
      includeManifestIcons: false,
      devOptions: {
        enabled: false,
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico}"],
        // Exclude only the lazy-loaded PlayCanvas orbital room preview chunk (~2.26 MB)
        // from SW precache so Workbox's default 2 MiB limit, PWA manifest, and offline
        // precache/fallback behavior remain intact for all other app assets.
        globIgnores: ["**/OrbitalRoomPreview-*.js"],
        // No navigateFallback: it registers a NavigationRoute that answers every
        // non-precached navigation (all SPA deep links) with offline.html even when
        // online. Navigations go network-first instead; offline.html is served only
        // when the network request fails.
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) =>
              request.mode === "navigate" && !url.pathname.startsWith("/api/"),
            handler: "NetworkFirst",
            options: {
              cacheName: "pages-cache",
              networkTimeoutSeconds: 3,
              precacheFallback: { fallbackURL: "/offline.html" },
            },
          },
        ],
      },
    }),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, ".."),
            }),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@assets": path.resolve(import.meta.dirname, "..", "..", "attached_assets"),
    },
    dedupe: ["react", "react-dom"],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  optimizeDeps: {
    include: [
      "@novnc/novnc",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "recharts",
    ],
    esbuildOptions: {
      sourcemap: false,
    },
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
        ws: true,
      },
    },
    warmup: {
      clientFiles: [
        "./src/pages/DashboardPage.jsx",
        "./src/pages/ComputePage.jsx",
        "./src/pages/AshBrainPage.jsx",
        "./src/components/dashboard/user/orbital-room/OrbitalRoomPreview.jsx",
      ],
    },
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
