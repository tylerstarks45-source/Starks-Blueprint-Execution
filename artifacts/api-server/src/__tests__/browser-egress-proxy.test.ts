import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// fixture.test stands in for a public host and resolves to the local fixture server.
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]),
}));
vi.mock("../lib/connectors/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/ssrf-guard")>();
  const fixture = (url: string) => {
    try { return new URL(url).hostname === "fixture.test"; } catch { return false; }
  };
  return {
    ...actual,
    isPublicAddress: (address: string) => address === "127.0.0.1" || actual.isPublicAddress(address),
    isBlockedUrl: (url: string) => (fixture(url) ? false : actual.isBlockedUrl(url)),
  };
});

import { createPublicBrowserProxy } from "../lib/browser/public-proxy";

type Proxy = Awaited<ReturnType<typeof createPublicBrowserProxy>>;
let proxy: Proxy;
let proxyPort = 0;
let upstreamPort = 0;
let auth = "";
const seen: Array<{ url?: string; host?: string; proxyAuth?: string }> = [];
const upstream = http.createServer((req, res) => {
  seen.push({ url: req.url, host: req.headers.host, proxyAuth: req.headers["proxy-authorization"] });
  res.writeHead(200, { "Content-Type": "text/plain" }).end("public page");
});

function viaProxy(target: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: proxyPort, path: target, headers }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function connect(target: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: proxyPort, method: "CONNECT", path: target, headers });
    req.on("connect", (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end();
  });
}

async function closedPort(): Promise<number> {
  const listener = http.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => {
    listener.close((error) => error ? reject(error) : resolve());
  });
  return port;
}

beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
  proxy = await createPublicBrowserProxy();
  proxyPort = Number(new URL(proxy.settings.server).port);
  auth = `Basic ${Buffer.from(`${proxy.settings.username}:${proxy.settings.password}`).toString("base64")}`;
});
afterAll(async () => {
  await proxy.close();
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

describe("browser egress proxy", () => {
  it("listens on loopback only and requires its per-context credential", async () => {
    expect(new URL(proxy.settings.server).hostname).toBe("127.0.0.1");
    expect((await viaProxy(`http://fixture.test:${upstreamPort}/`)).status).toBe(407);
    expect((await viaProxy(`http://fixture.test:${upstreamPort}/`, { "proxy-authorization": "Basic bad" })).status).toBe(407);
    expect(await connect(`fixture.test:${upstreamPort}`, {})).toBe(407);
  });

  it("forwards public HTTP requests without leaking proxy credentials", async () => {
    seen.length = 0;
    const res = await viaProxy(`http://fixture.test:${upstreamPort}/page?q=1`, { "proxy-authorization": auth });
    expect(res).toEqual({ status: 200, body: "public page" });
    expect(seen).toEqual([{ url: "/page?q=1", host: `fixture.test:${upstreamPort}`, proxyAuth: undefined }]);
  });

  it("destroys the client response when a public HTTP upstream is unavailable", async () => {
    const port = await closedPort();
    await expect(viaProxy(`http://fixture.test:${port}/`, { "proxy-authorization": auth })).rejects.toThrow();
  });

  it("rejects private destinations for HTTP and CONNECT before contacting them", async () => {
    seen.length = 0;
    for (const target of ["http://10.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data"]) {
      expect((await viaProxy(target, { "proxy-authorization": auth })).status).toBe(403);
    }
    for (const target of ["10.0.0.1:443", "[::1]:443", "localhost:443"]) {
      expect(await connect(target, { "proxy-authorization": auth })).toBe(403);
    }
    expect(seen).toEqual([]);
  });

  it("opens CONNECT tunnels to public hosts", async () => {
    expect(await connect(`fixture.test:${upstreamPort}`, { "proxy-authorization": auth })).toBe(200);
  });

  it("stops accepting connections when closed", async () => {
    const extra = await createPublicBrowserProxy();
    const port = Number(new URL(extra.settings.server).port);
    await extra.close();
    await expect(new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "http://fixture.test/" }, resolve).on("error", reject);
    })).rejects.toThrow();
  });
});
