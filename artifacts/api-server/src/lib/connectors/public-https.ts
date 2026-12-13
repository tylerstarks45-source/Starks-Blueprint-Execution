import { lookup } from "node:dns/promises";
import https from "node:https";
import http, { type IncomingHttpHeaders } from "node:http";
import type { LookupFunction } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { isBlockedUrl, isPublicAddress } from "./ssrf-guard";

/** DNS lookup used by the connection itself, so the address checked is the address connected to (no rebinding). */
export const publicLookup = ((host: string, opts: { all?: boolean }, cb: (err: Error | null, address: unknown, family?: number) => void) => {
  lookup(host, { all: true }).then((addrs) => {
    if (!addrs.length || addrs.some((a) => !isPublicAddress(a.address))) return cb(new Error("Host resolves to a private or reserved address"), "", 4);
    if (opts?.all) return cb(null, addrs);
    cb(null, addrs[0]!.address, addrs[0]!.family);
  }, (err: Error) => cb(err, "", 4));
}) as unknown as LookupFunction;

const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;

interface PublicRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

interface PublicRequestLimits {
  allowHttp?: boolean;
  maxResponseBytes?: number;
  timeoutMs?: number;
}

export interface PublicResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

function decodeResponseBody(body: Buffer, headers: IncomingHttpHeaders, maxBytes: number) {
  const rawEncoding = Object.entries(headers).find(([name]) => name.toLowerCase() === "content-encoding")?.[1];
  const encoding = (Array.isArray(rawEncoding) ? rawEncoding.join(",") : rawEncoding ?? "").trim().toLowerCase();
  if (!encoding || encoding === "identity" || body.length === 0) return { body, headers };

  let decoded: Buffer;
  try {
    switch (encoding) {
      case "gzip":
      case "x-gzip":
        decoded = gunzipSync(body, { maxOutputLength: maxBytes });
        break;
      case "deflate":
        decoded = inflateSync(body, { maxOutputLength: maxBytes });
        break;
      case "br":
        decoded = brotliDecompressSync(body, { maxOutputLength: maxBytes });
        break;
      default:
        throw new Error("Unsupported response encoding");
    }
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (error instanceof RangeError || code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("Response exceeds the configured size limit");
    }
    throw error instanceof Error ? error : new Error(String(error));
  }

  const decodedHeaders: IncomingHttpHeaders = { ...headers };
  for (const name of Object.keys(decodedHeaders)) {
    if (name.toLowerCase() === "content-encoding" || name.toLowerCase() === "content-length") {
      delete decodedHeaders[name];
    }
  }
  return { body: decoded, headers: decodedHeaders };
}

/** DNS is checked by the socket itself. Redirect responses are returned to the caller. */
export function publicRequest(
  url: URL,
  init: PublicRequestInit = {},
  limits: PublicRequestLimits = {},
): Promise<PublicResponse> {
  return new Promise((resolve, reject) => {
    // Node skips a custom DNS lookup for IP literals. Validate before opening
    // the socket as well, including URL-normalized, bracketed IPv6 addresses.
    if (isBlockedUrl(url.href) || (!limits.allowHttp && url.protocol !== "https:")) {
      reject(new Error("A public HTTPS URL without embedded credentials is required"));
      return;
    }
    const maxBytes = limits.maxResponseBytes ?? MAX_RESPONSE_BYTES;
    const timeoutMs = limits.timeoutMs ?? TIMEOUT_MS;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      reject(new Error("Positive response and timeout limits are required"));
      return;
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(method)) {
      reject(new Error("Unsupported public request method"));
      return;
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      if (!["host", "connection", "content-length", "transfer-encoding", "proxy-authorization", "proxy-connection", "upgrade"].includes(name.toLowerCase())) {
        headers[name] = value;
      }
    }
    if (init.body != null) headers["content-length"] = String(Buffer.byteLength(init.body));
    const client = url.protocol === "https:" ? https : http;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(error);
    };
    const req = client.request(url, { method, headers, lookup: publicLookup, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          fail(new Error("Response exceeds the configured size limit"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (settled) return;
        let decoded: ReturnType<typeof decodeResponseBody>;
        try {
          decoded = decodeResponseBody(Buffer.concat(chunks), res.headers, maxBytes);
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, ...decoded });
      });
      res.on("error", fail);
      res.on("close", () => {
        if (!res.complete) fail(new Error("Response ended before completion"));
      });
    });
    const timer = setTimeout(() => fail(new Error("Request timed out")), timeoutMs);
    req.on("error", fail);
    req.end(init.body);
  });
}

/** Fetch-compatible result for existing connectors, with explicit bounded downloads. */
export async function publicFetch(
  input: string | URL,
  init: PublicRequestInit = {},
  limits: PublicRequestLimits = {},
): Promise<Response> {
  const response = await publicRequest(new URL(input), init, limits);
  const headers = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value != null) {
      headers.set(name, value);
    }
  }
  const emptyBody = init.method?.toUpperCase() === "HEAD" || [204, 205, 304].includes(response.status);
  return new Response(emptyBody ? null : new Uint8Array(response.body), { status: response.status, headers });
}

/** One HTTPS request with the existing text contract, a 10 s deadline and a 64 KB maximum. */
export const transport = {
  async send(url: URL, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; text: string }> {
    const response = await publicRequest(url, init);
    return { status: response.status, text: response.body.toString("utf8") };
  },
};
