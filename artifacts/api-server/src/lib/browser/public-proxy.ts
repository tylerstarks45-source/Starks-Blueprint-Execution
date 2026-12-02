import { randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import net, { type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { publicLookup } from "../connectors/public-https";
import { isBlockedUrl } from "../connectors/ssrf-guard";

const IDLE_TIMEOUT_MS = 30_000;

function publicTarget(raw: string, tunnel = false): URL {
  const url = new URL(tunnel ? `https://${raw}` : raw);
  if (isBlockedUrl(url.href) || (tunnel && (url.pathname !== "/" || url.search || url.hash))) {
    throw new Error("A public network destination is required");
  }
  return url;
}

function forwardedHeaders(req: IncomingMessage, target: URL): http.OutgoingHttpHeaders {
  const connectionHeaders = String(req.headers.connection ?? "").toLowerCase().split(",").map((name) => name.trim());
  const blocked = new Set(["proxy-authorization", "proxy-connection", "connection", "host", ...connectionHeaders]);
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !blocked.has(name)));
  return { ...headers, host: target.host, connection: "close" };
}

/** A context-private proxy checks the address of the actual HTTP or CONNECT socket.
 * Chromium's own DNS, redirects, subresources and WebSockets cannot select a
 * different address after the policy check.
 */
export async function createPublicBrowserProxy() {
  const password = randomBytes(32).toString("hex");
  const expectedAuth = Buffer.from(`Basic ${Buffer.from(`ash:${password}`).toString("base64")}`);
  const sockets = new Set<Socket>();
  const authenticated = (req: IncomingMessage) => {
    const supplied = Buffer.from(req.headers["proxy-authorization"] ?? "");
    return supplied.length === expectedAuth.length && timingSafeEqual(supplied, expectedAuth);
  };
  const trackSocket = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => { /* request/tunnel handlers propagate failure */ });
    socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
  };

  const server = http.createServer((req, res) => {
    if (!authenticated(req)) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="ash-egress"' }).end();
      req.resume();
      return;
    }
    let target: URL;
    try {
      target = publicTarget(req.url ?? "");
    } catch {
      res.writeHead(403).end("Blocked network destination");
      req.resume();
      return;
    }
    const client = target.protocol === "https:" ? https : http;
    const upstream = client.request(target, {
      method: req.method,
      headers: forwardedHeaders(req, target),
      lookup: publicLookup,
      agent: false,
    }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.on("error", () => res.destroy());
      response.pipe(res);
    });
    upstream.on("socket", trackSocket);
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502).end("Public destination unavailable");
      else res.destroy();
    });
    req.on("aborted", () => upstream.destroy());
    req.on("error", () => upstream.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.maxConnections = 128;
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.on("connection", trackSocket);

  const tunnel = (req: IncomingMessage, downstream: Duplex, head: Buffer, upgrade: boolean) => {
    if (!authenticated(req)) {
      downstream.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="ash-egress"\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    let target: URL;
    try {
      target = publicTarget(req.url ?? "", !upgrade);
      if (upgrade && target.protocol !== "http:") throw new Error("Unsupported upgrade");
    } catch {
      downstream.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = net.connect({
      host: target.hostname.replace(/^\[|\]$/g, ""),
      port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
      lookup: publicLookup,
    });
    trackSocket(upstream);
    upstream.on("connect", () => {
      if (upgrade) {
        const headers = { ...forwardedHeaders(req, target), connection: "Upgrade", upgrade: req.headers.upgrade };
        upstream.write(`${req.method} ${target.pathname}${target.search} HTTP/1.1\r\n`);
        for (const [name, value] of Object.entries(headers)) {
          if (value != null) upstream.write(`${name}: ${Array.isArray(value) ? value.join(", ") : value}\r\n`);
        }
        upstream.write("\r\n");
      } else {
        downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      }
      if (head.length) upstream.write(head);
      upstream.pipe(downstream);
      downstream.pipe(upstream);
    });
    upstream.on("error", () => downstream.destroy());
    upstream.on("close", () => downstream.destroy());
    downstream.on("error", () => upstream.destroy());
    downstream.on("close", () => upstream.destroy());
  };
  server.on("connect", (req, socket, head) => tunnel(req, socket, head, false));
  server.on("upgrade", (req, socket, head) => tunnel(req, socket, head, true));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address() as net.AddressInfo;
  let closing: Promise<void> | undefined;
  return {
    settings: { server: `http://127.0.0.1:${address.port}`, username: "ash", password, bypass: "<-loopback>" },
    close(): Promise<void> {
      closing ??= new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      });
      return closing;
    },
  };
}
