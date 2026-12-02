import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// fixture.test stands in for a public host and resolves to the local fixture server.
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]),
}));
vi.mock("../lib/connectors/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/ssrf-guard")>();
  const fixture = (url: string | undefined) => {
    try { return new URL(url ?? "").hostname === "fixture.test"; } catch { return false; }
  };
  return {
    ...actual,
    isPublicAddress: (address: string) => address === "127.0.0.1" || actual.isPublicAddress(address),
    isBlockedUrl: (url: string) => (fixture(url) ? false : actual.isBlockedUrl(url)),
    validateExternalUrl: (url: string | undefined, label: string) =>
      (fixture(url) ? null : actual.validateExternalUrl(url, label)),
  };
});

import { publicFetch, publicRequest } from "../lib/connectors/public-https";
import { WebhookConnector } from "../lib/connectors/webhook-connector";
import { ShopifyConnector } from "../lib/connectors/shopify-connector";
import { WordPressConnector } from "../lib/connectors/wordpress-connector";

let base = "";
const hits: string[] = [];
const server = http.createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  if (req.url === "/large") { res.end("x".repeat(2048)); return; }
  if (req.url === "/aborted") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("partial");
    setTimeout(() => res.socket?.destroy(), 20);
    return;
  }
  if (req.url === "/redirect") { res.writeHead(302, { Location: `${base}/target` }).end(); return; }
  if (req.url === "/slow") return;
  if (req.url === "/no-content") { res.writeHead(204).end(); return; }
  if (req.url?.startsWith("/text")) { res.writeHead(200, { "Content-Type": "text/plain" }).end("accepted"); return; }
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true }));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://fixture.test:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("protected public transport", () => {
  it("requires HTTPS unless HTTP is explicitly allowed", async () => {
    await expect(publicRequest(new URL(`${base}/json`))).rejects.toThrow("HTTPS");
    expect((await publicRequest(new URL(`${base}/json`), {}, { allowHttp: true })).status).toBe(200);
  });

  it("rejects responses over the size limit", async () => {
    await expect(publicFetch(`${base}/large`, {}, { allowHttp: true, maxResponseBytes: 1024 }))
      .rejects.toThrow("size limit");
  });

  it("rejects responses that end before completion", async () => {
    await expect(publicFetch(`${base}/aborted`, {}, { allowHttp: true })).rejects.toThrow();
  });

  it("returns redirects without following them", async () => {
    hits.length = 0;
    const res = await publicFetch(`${base}/redirect`, {}, { allowHttp: true });
    expect(res.status).toBe(302);
    expect(hits).toEqual(["GET /redirect"]);
  });

  it("enforces the request deadline", async () => {
    await expect(publicFetch(`${base}/slow`, {}, { allowHttp: true, timeoutMs: 100 })).rejects.toThrow("timed out");
  });

  it("rejects unsupported methods and private literals before connecting", async () => {
    await expect(publicFetch(`${base}/json`, { method: "TRACE" }, { allowHttp: true })).rejects.toThrow("method");
    await expect(publicFetch("http://[::1]/", {}, { allowHttp: true })).rejects.toThrow();
  });
});

describe("connectors on protected transport", () => {
  it("webhook accepts plain-text and 204 responses", async () => {
    const text = await new WebhookConnector({ WEBHOOK_URL: `${base}/text` }).execute("trigger", { event: "x" });
    expect(text).toMatchObject({ ok: true, data: { status: 200, response: "accepted" } });
    const empty = await new WebhookConnector({ WEBHOOK_URL: `${base}/no-content` }).execute("trigger", {});
    expect(empty).toMatchObject({ ok: true, data: { status: 204, response: null } });
  });

  it("webhook GET appends query parameters and rejects other methods", async () => {
    hits.length = 0;
    const res = await new WebhookConnector({ WEBHOOK_URL: `${base}/text?a=1` })
      .execute("triggerGet", { queryParams: { b: "two words" } });
    expect(res.ok).toBe(true);
    expect(hits).toEqual(["GET /text?a=1&b=two+words"]);
    const bad = await new WebhookConnector({ WEBHOOK_URL: `${base}/text` }).execute("trigger", { method: "GET" });
    expect(bad).toMatchObject({ ok: false });
  });

  it("webhook rejects private destinations", async () => {
    const res = await new WebhookConnector({ WEBHOOK_URL: "http://[::1]/hook" }).execute("trigger", {});
    expect(res.ok).toBe(false);
  });

  it("shopify requires a myshopify.com domain for every operation", async () => {
    const shop = new ShopifyConnector({ SHOPIFY_SHOP_DOMAIN: "shop.example.com", SHOPIFY_ACCESS_TOKEN: "t" });
    expect((await shop.testConnection()).ok).toBe(false);
    for (const action of ["createProduct", "updateProduct", "createCollection"]) {
      expect(await shop.execute(action, { productId: "1", title: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("myshopify.com") });
    }
  });

  it("shopify and wordpress reject non-numeric path IDs", async () => {
    const shop = new ShopifyConnector({ SHOPIFY_SHOP_DOMAIN: "demo.myshopify.com", SHOPIFY_ACCESS_TOKEN: "t" });
    expect(await shop.execute("updateProduct", { productId: "1/../../shop" })).toMatchObject({ ok: false, error: expect.stringContaining("positive number") });
    const wp = new WordPressConnector({ WORDPRESS_SITE_URL: base, WORDPRESS_USERNAME: "u", WORDPRESS_APP_PASSWORD: "p" });
    expect(await wp.execute("updatePost", { postId: "../users" })).toMatchObject({ ok: false, error: expect.stringContaining("positive number") });
  });

  it("wordpress legacy reads use protected transport with compact fields", async () => {
    hits.length = 0;
    const wp = new WordPressConnector({ WORDPRESS_SITE_URL: base, WORDPRESS_USERNAME: "u", WORDPRESS_APP_PASSWORD: "p" });
    await wp.execute("getCategories", {});
    expect(hits[0]).toMatch(/^GET \/wp-json\/wp\/v2\/categories\?per_page=20&_fields=id%2Cname%2Cslug$/);
  });
});
