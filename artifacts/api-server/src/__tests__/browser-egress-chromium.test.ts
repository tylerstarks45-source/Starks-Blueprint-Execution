import { existsSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// fixture.test stands in for a public host and resolves to the local fixture server.
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]),
}));
vi.mock("../lib/connectors/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/ssrf-guard")>();
  const fixture = (url: string) => {
    try { return ["fixture.test", "other-fixture.test"].includes(new URL(url).hostname); } catch { return false; }
  };
  return {
    ...actual,
    isPublicAddress: (address: string) => address === "127.0.0.1" || actual.isPublicAddress(address),
    isBlockedUrl: (url: string) => (fixture(url) ? false : actual.isBlockedUrl(url)),
  };
});

import { closeBrowser, createBrowserContext, fetchPage } from "../lib/browser/crawler";
import { fillSecretValueInCurrentPage } from "../lib/browser/agent";

const executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath();
let port = 0;
const seen: string[] = [];
const server = http.createServer((req, res) => {
  seen.push(req.url ?? "");
  if (req.url === "/redirect") { res.writeHead(302, { Location: `http://127.0.0.1:${port}/secret` }).end(); return; }
  if (req.url === "/secret") { res.end("internal"); return; }
  if (req.url === "/login") { res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><title>Login</title><input id="password" type="password">`); return; }
  res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><title>Public</title>
    <img src="http://127.0.0.1:${port}/secret">
    <script>fetch("http://127.0.0.1:${port}/secret").then(() => document.title = "leaked", () => document.title = "blocked")</script>`);
});

async function closedPort(): Promise<number> {
  const listener = http.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const closedPort = (listener.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => {
    listener.close((error) => error ? reject(error) : resolve());
  });
  return closedPort;
}

describe.skipIf(!existsSync(executable))("Chromium egress policy", () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await closeBrowser();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("loads public pages while blocking private subresources and redirects", async () => {
    const context = await createBrowserContext();
    try {
      const page = await context.newPage();
      await page.goto(`http://fixture.test:${port}/`);
      await page.waitForFunction("document.title !== \"Public\"");
      expect(await page.title()).toBe("blocked");
      const outcome = (url: string) => page.goto(url).then((r) => r?.status(), (e: Error) => e.message);
      // Redirect hops bypass Playwright routing; the egress proxy refuses them at the socket layer.
      expect(await outcome(`http://fixture.test:${port}/redirect`)).toBe(403);
      expect(await outcome(`http://127.0.0.1:${port}/secret`)).toContain("ERR_BLOCKED_BY_CLIENT");
    } finally {
      await context.close();
    }
    expect(seen).toContain("/");
    expect(seen).not.toContain("/secret");
  }, 30_000);

  it("checks the current host inside the page before filling saved-login values", async () => {
    const context = await createBrowserContext();
    try {
      const page = await context.newPage();
      await page.goto(`http://fixture.test:${port}/login`);
      const allowed = await fillSecretValueInCurrentPage(page.locator("#password"), "saved-login-secret", "fixture.test");
      expect(allowed).toEqual({ ok: true });
      expect(await page.inputValue("#password")).toBe("saved-login-secret");

      await page.goto(`http://other-fixture.test:${port}/login`);
      const refused = await fillSecretValueInCurrentPage(page.locator("#password"), "saved-login-secret", "fixture.test");
      expect(refused).toMatchObject({ ok: false, host: "other-fixture.test", reason: "host_changed" });
      expect(await page.inputValue("#password")).toBe("");
    } finally {
      await context.close();
    }
  }, 30_000);


  it("refuses private start URLs before launching a page", async () => {
    const result = await fetchPage("http://169.254.169.254/latest/meta-data");
    expect(result.error).toContain("public web addresses");
  });

  it("reports navigation status and upstream connection failures", async () => {
    const loaded = await fetchPage(`http://fixture.test:${port}/`);
    expect(loaded.statusCode).toBe(200);
    expect(loaded.error).toBeUndefined();

    const failed = await fetchPage(`http://fixture.test:${await closedPort()}/`);
    expect(failed.error).toBeDefined();
  }, 30_000);
});
