import { lookup } from "node:dns/promises";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";

const PRIVATE_V4 = (ip: string) => {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
};
const PRIVATE_V6 = (ip: string) => {
  const v = ip.toLowerCase();
  const hex = v.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) { const hi = parseInt(hex[1]!, 16), lo = parseInt(hex[2]!, 16); return PRIVATE_V4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
  if (v.startsWith("::ffff:")) return PRIVATE_V4(v.slice(7));
  return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff");
};

const isPrivate = (address: string, _family?: number) => (isIP(address) === 4 ? PRIVATE_V4(address) : PRIVATE_V6(address));

/** DNS lookup used by the connection itself, so the address checked is the address connected to (no rebinding). */
export const publicLookup = ((host: string, opts: { all?: boolean }, cb: (err: Error | null, address: unknown, family?: number) => void) => {
  lookup(host, { all: true }).then((addrs) => {
    if (!addrs.length || addrs.some((a) => isPrivate(a.address, a.family))) return cb(new Error("Host resolves to a private address"), "", 4);
    if (opts?.all) return cb(null, addrs);
    cb(null, addrs[0]!.address, addrs[0]!.family);
  }, (err: Error) => cb(err, "", 4));
}) as unknown as LookupFunction;

const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;

/** One HTTPS request: no redirects, pinned public DNS, 10 s deadline, response read up to 64 KB then cut off. */
export const transport = {
  send(url: URL, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const headers = init.body != null ? { ...init.headers, "content-length": String(Buffer.byteLength(init.body)) } : init.headers;
      const req = https.request(url, { method: init.method, headers, lookup: publicLookup, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => { clearTimeout(timer); resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }); };
        res.on("data", (c: Buffer) => {
          const room = MAX_RESPONSE_BYTES - size;
          chunks.push(c.length > room ? c.subarray(0, room) : c);
          size += Math.min(c.length, room);
          if (size >= MAX_RESPONSE_BYTES) { res.removeAllListeners("end"); res.destroy(); finish(); }
        });
        res.on("end", finish);
        res.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      const timer = setTimeout(() => req.destroy(new Error("Request timed out")), TIMEOUT_MS);
      req.on("error", (e) => { clearTimeout(timer); reject(e); });
      req.end(init.body);
    });
  },
};
