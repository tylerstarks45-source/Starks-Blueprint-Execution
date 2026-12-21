/** NEXUS viewport proxy: RFB authentication stays server-side while the browser gets a ticket-authenticated local stream. */
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { eq } from "drizzle-orm";
import { computeSessionsTable, computeViewportEventsTable, computeViewportGrantsTable, db, usersTable } from "@workspace/db";
import { encrypt } from "../lib/crypto";
import {
  COMPUTE_VIEWPORT_PROXY_PROTOCOL,
  attachComputeViewportProxy,
  computeViewportUpstreamWebSocketUrl,
  encryptVncChallenge,
} from "../lib/compute/viewport-proxy";

const RFB_VERSION = Buffer.from("RFB 003.008\n", "ascii");
const VNC_PASSWORD = "BBBBBBBB";
const CHALLENGE = Buffer.from("318E90D502A379A7B1583C35DB772138", "hex");
const EXPECTED_RESPONSE = Buffer.from("1D214EF554123712A0DC9BCF003C27F4", "hex");

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function waitMessage(ws: WebSocket, predicate: (data: Buffer) => boolean, ms = 5000, seen: Buffer[] = []): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const existing = seen.find(predicate);
    if (existing) return resolve(existing);
    const timer = setTimeout(() => reject(new Error(`timed out waiting for websocket message; saw ${seen.map((entry) => entry.toString("hex")).join(",")}`)), ms);
    const onMessage = (data: Buffer) => {
      seen.push(data);
      if (predicate(data)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(data);
      }
    };
    ws.on("message", onMessage);
  });
}

describe("compute viewport RFB proxy cryptography and URL derivation", () => {
  it("matches the public RFB/VNC challenge-response test vector", () => {
    expect(encryptVncChallenge(VNC_PASSWORD, CHALLENGE)).toEqual(EXPECTED_RESPONSE);
  });

  it("derives a credential-free websockify URL from the provider noVNC page", () => {
    const derived = computeViewportUpstreamWebSocketUrl("https://stream.example/vnc.html?autoconnect=true&resize=scale#fragment");
    expect(derived).toBe("wss://stream.example/websockify");
    expect(derived).not.toContain("autoconnect");
    expect(derived).not.toContain("password");
    expect(computeViewportUpstreamWebSocketUrl("http://127.0.0.1:6080/vnc.html")).toBe("ws://127.0.0.1:6080/websockify");
  });
});

describe("compute viewport server-controlled proxy", () => {
  let userId: number;
  let sessionDbId: number;
  let grantId: string;
  let ticket: string;
  let proxyServer: http.Server;
  let upstreamServer: http.Server;
  let closeProxy: () => void;
  let proxyPort: number;
  let upstreamPort: number;
  let upstreamWss: WebSocketServer;
  const upstreamUpgradeUrls: string[] = [];
  const upstreamMessages: Buffer[] = [];
  const postAuthMessages: Buffer[] = [];

  beforeAll(async () => {
    upstreamWss = new WebSocketServer({ noServer: true });
    upstreamServer = http.createServer();
    upstreamServer.on("upgrade", (req, socket, head) => {
      upstreamUpgradeUrls.push(req.url ?? "");
      upstreamWss.handleUpgrade(req, socket, head, (upstream) => {
        upstream.send(RFB_VERSION);
        let stage: "version" | "security" | "challenge" | "relay" = "version";
        upstream.on("message", (data) => {
          const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          upstreamMessages.push(bytes);
          if (stage === "version") {
            expect(bytes).toEqual(RFB_VERSION);
            upstream.send(Buffer.from([1, 2]));
            stage = "security";
            return;
          }
          if (stage === "security") {
            expect(bytes).toEqual(Buffer.from([2]));
            upstream.send(CHALLENGE);
            stage = "challenge";
            return;
          }
          if (stage === "challenge") {
            expect(bytes).toEqual(EXPECTED_RESPONSE);
            upstream.send(Buffer.from([0, 0, 0, 0]));
            stage = "relay";
            return;
          }
          postAuthMessages.push(Buffer.from(bytes));
          if (bytes.equals(Buffer.from([1]))) {
            upstream.send(Buffer.from("SERVERINIT"));
            return;
          }
          upstream.send(Buffer.concat([Buffer.from("ECHO:"), bytes]));
        });
      });
    });
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
    upstreamPort = (upstreamServer.address() as AddressInfo).port;

    const stamp = Date.now();
    const [user] = await db.insert(usersTable).values({
      email: `viewport_proxy_${stamp}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning({ id: usersTable.id });
    userId = user!.id;
    const [session] = await db.insert(computeSessionsTable).values({
      sessionId: `viewport-proxy-${stamp}`,
      userId,
      profileKey: "standard_business_operations",
      state: "ready",
      viewportState: "active",
      maximumAuthorizedCostMicros: 1_000_000,
      idempotencyKey: `viewport-proxy-${stamp}`,
    }).returning({ id: computeSessionsTable.id });
    sessionDbId = session!.id;
    grantId = `vp-grant-${stamp}`;
    ticket = `cvpt-test-${stamp}`;
    await db.insert(computeViewportGrantsTable).values({
      grantId,
      sessionDbId,
      userId,
      mode: "interactive",
      status: "active",
      connectionState: "connected",
      clientInstanceId: "proxy-test-client",
      idempotencyKey: `vp-idem-${stamp}`,
      streamId: "stream-test",
      streamProtocol: "e2b-novnc-v1-password-required",
      streamUrl: `http://127.0.0.1:${upstreamPort}/vnc.html?autoconnect=true`,
      encryptedStreamAuthMaterial: encrypt(VNC_PASSWORD),
      streamExpiresAt: new Date(Date.now() + 60_000),
      grantExpiresAt: new Date(Date.now() + 60_000),
      connectionTicketHash: sha256(ticket),
      connectionTicketExpiresAt: new Date(Date.now() + 30_000),
    });

    proxyServer = http.createServer();
    closeProxy = attachComputeViewportProxy(proxyServer, { isAllowedOrigin: () => true });
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
    proxyPort = (proxyServer.address() as AddressInfo).port;
  }, 30_000);

  afterAll(async () => {
    closeProxy();
    for (const client of upstreamWss.clients) client.terminate();
    upstreamWss.close();
    await Promise.all([
      new Promise<void>((resolve) => proxyServer.close(() => resolve())),
      new Promise<void>((resolve) => upstreamServer.close(() => resolve())),
    ]);
    await db.delete(usersTable).where(eq(usersTable.id, userId));
  });

  function proxyUrl(): string {
    return `ws://127.0.0.1:${proxyPort}/api/compute/viewport-proxy/${encodeURIComponent(grantId)}`;
  }

  async function issueTicket(): Promise<void> {
    ticket = `cvpt-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await db.update(computeViewportGrantsTable).set({
      connectionTicketHash: sha256(ticket),
      connectionTicketExpiresAt: new Date(Date.now() + 30_000),
    }).where(eq(computeViewportGrantsTable.grantId, grantId));
  }

  async function connectProxy(options: { refreshTicket?: boolean } = {}): Promise<{ ws: WebSocket; seen: Buffer[] }> {
    if (options.refreshTicket !== false) await issueTicket();
    const ws = new WebSocket(proxyUrl(), [COMPUTE_VIEWPORT_PROXY_PROTOCOL, `auth.${ticket}`]);
    const seen: Buffer[] = [];
    ws.on("message", (data) => seen.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)));
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    return { ws, seen };
  }

  it("rejects missing or invalid connection tickets before opening the stream", async () => {
    for (const protocols of [[COMPUTE_VIEWPORT_PROXY_PROTOCOL], [COMPUTE_VIEWPORT_PROXY_PROTOCOL, "auth.bad-ticket"]]) {
      const ws = new WebSocket(proxyUrl(), protocols);
      await expect(new Promise((resolve, reject) => {
        ws.on("open", resolve);
        ws.on("error", reject);
      })).rejects.toThrow(/401/);
    }
  });

  it("performs VNC credential authentication upstream without exposing the credential or provider URL downstream", async () => {
    const { ws, seen } = await connectProxy();
    try {
      expect(ws.protocol).toBe(COMPUTE_VIEWPORT_PROXY_PROTOCOL);
      await waitMessage(ws, (data) => data.equals(RFB_VERSION), 5000, seen);
      ws.send(RFB_VERSION);
      await waitMessage(ws, (data) => data.equals(Buffer.from([1, 1])), 5000, seen);
      ws.send(Buffer.from([1]));
      await waitMessage(ws, (data) => data.equals(Buffer.from([0, 0, 0, 0])), 5000, seen);
      ws.send(Buffer.from([1]));
      await waitMessage(ws, (data) => data.toString() === "SERVERINIT", 5000, seen);

      const setEncodings = Buffer.alloc(8);
      setEncodings[0] = 2;
      setEncodings.writeUInt16BE(1, 2);
      ws.send(setEncodings);
      await waitMessage(ws, (data) => data.subarray(5).equals(setEncodings), 5000, seen);

      const framebufferRequest = Buffer.alloc(10);
      framebufferRequest[0] = 3;
      framebufferRequest.writeUInt16BE(640, 6);
      ws.send(framebufferRequest);
      const echo = await waitMessage(ws, (data) => data.subarray(5).equals(framebufferRequest), 5000, seen);
      expect(echo.subarray(5)).toEqual(framebufferRequest);

      // ASH initially holds control, so raw keyboard input is dropped even on an interactive grant.
      const droppedKey = Buffer.alloc(8);
      droppedKey[0] = 4;
      droppedKey.writeUInt32BE(65, 4);
      ws.send(droppedKey);
      const afterDropRequest = Buffer.from(framebufferRequest);
      afterDropRequest.writeUInt16BE(642, 6);
      ws.send(afterDropRequest);
      await waitMessage(ws, (data) => data.subarray(5).equals(afterDropRequest), 5000, seen);
      expect(postAuthMessages.some((data) => data.equals(droppedKey))).toBe(false);

      // After explicit takeover, the same input is relayed. Pausing the viewport
      // drops later input without terminating the video stream.
      await db.update(computeSessionsTable).set({ controlOwner: "user" }).where(eq(computeSessionsTable.id, sessionDbId));
      await new Promise((resolve) => setTimeout(resolve, 125));
      const acceptedKey = Buffer.alloc(8);
      acceptedKey[0] = 4;
      acceptedKey[4] = 1;
      acceptedKey.writeUInt32BE(66, 4);
      ws.send(acceptedKey);
      await waitMessage(ws, (data) => data.subarray(5).equals(acceptedKey), 5000, seen);
      expect(postAuthMessages.some((data) => data.equals(acceptedKey))).toBe(true);

      await db.update(computeSessionsTable).set({ viewportState: "paused" }).where(eq(computeSessionsTable.id, sessionDbId));
      await new Promise((resolve) => setTimeout(resolve, 125));
      const pausedKey = Buffer.alloc(8);
      pausedKey[0] = 4;
      pausedKey[4] = 1;
      pausedKey.writeUInt32BE(67, 4);
      ws.send(pausedKey);
      const afterPauseRequest = Buffer.from(framebufferRequest);
      afterPauseRequest.writeUInt16BE(643, 6);
      ws.send(afterPauseRequest);
      await waitMessage(ws, (data) => data.subarray(5).equals(afterPauseRequest), 5000, seen);
      expect(postAuthMessages.some((data) => data.equals(pausedKey))).toBe(false);
      expect(ws.readyState).toBe(WebSocket.OPEN);

      expect(upstreamUpgradeUrls).toEqual(["/websockify"]);
      expect(upstreamUpgradeUrls[0]).not.toContain(VNC_PASSWORD);
      expect(upstreamMessages).toContainEqual(EXPECTED_RESPONSE);
      expect(seen.some((data) => data.includes(Buffer.from(VNC_PASSWORD)))).toBe(false);
      expect(seen.some((data) => data.includes(CHALLENGE))).toBe(false);
    } finally {
      ws.close();
    }

    const deadline = Date.now() + 3000;
    let auditRows: Array<{ payload: unknown }> = [];
    while (Date.now() < deadline) {
      auditRows = await db.select({ payload: computeViewportEventsTable.payload }).from(computeViewportEventsTable)
        .where(eq(computeViewportEventsTable.eventType, "proxied_interactive_input_aggregate"));
      if (auditRows.length) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(auditRows.length).toBeGreaterThan(0);
    const counts = auditRows.map((row) => (row.payload as { counts: Record<string, number> }).counts).reduce((total, row) => ({
      forwardedKeyboard: total.forwardedKeyboard + row.forwardedKeyboard,
      forwardedMouse: total.forwardedMouse + row.forwardedMouse,
      forwardedClipboard: total.forwardedClipboard + row.forwardedClipboard,
      droppedKeyboard: total.droppedKeyboard + row.droppedKeyboard,
      droppedMouse: total.droppedMouse + row.droppedMouse,
      droppedClipboard: total.droppedClipboard + row.droppedClipboard,
    }), { forwardedKeyboard: 0, forwardedMouse: 0, forwardedClipboard: 0, droppedKeyboard: 0, droppedMouse: 0, droppedClipboard: 0 });
    expect(counts.forwardedKeyboard).toBeGreaterThanOrEqual(1);
    expect(counts.droppedKeyboard).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(auditRows.map((row) => row.payload))).not.toContain("66");
  });

  it("consumes connection tickets once and rejects their reuse before expiry", async () => {
    await issueTicket();
    const first = await connectProxy({ refreshTicket: false });
    first.ws.close();
    const reused = new WebSocket(proxyUrl(), [COMPUTE_VIEWPORT_PROXY_PROTOCOL, `auth.${ticket}`]);
    await expect(new Promise((resolve, reject) => {
      reused.on("open", resolve);
      reused.on("error", reject);
    })).rejects.toThrow(/401/);
  });

  it("drops input on a read-only grant even when the customer holds compute control", async () => {
    await db.update(computeSessionsTable).set({ controlOwner: "user", viewportState: "active" }).where(eq(computeSessionsTable.id, sessionDbId));
    await db.update(computeViewportGrantsTable).set({ mode: "read_only" }).where(eq(computeViewportGrantsTable.grantId, grantId));
    const { ws, seen } = await connectProxy();
    try {
      await waitMessage(ws, (data) => data.equals(RFB_VERSION), 5000, seen);
      ws.send(RFB_VERSION);
      await waitMessage(ws, (data) => data.equals(Buffer.from([1, 1])), 5000, seen);
      ws.send(Buffer.from([1]));
      await waitMessage(ws, (data) => data.equals(Buffer.from([0, 0, 0, 0])), 5000, seen);
      ws.send(Buffer.from([1]));
      await waitMessage(ws, (data) => data.toString() === "SERVERINIT", 5000, seen);

      const readOnlyKey = Buffer.alloc(8);
      readOnlyKey[0] = 4;
      readOnlyKey[4] = 1;
      readOnlyKey.writeUInt32BE(68, 4);
      const extendedClipboardCaps = Buffer.alloc(12);
      extendedClipboardCaps[0] = 6;
      extendedClipboardCaps.writeInt32BE(-4, 4);
      extendedClipboardCaps.writeUInt32BE(1, 8);
      const framebufferRequest = Buffer.alloc(10);
      framebufferRequest[0] = 3;
      framebufferRequest.writeUInt16BE(641, 6);
      ws.send(readOnlyKey);
      ws.send(extendedClipboardCaps);
      ws.send(framebufferRequest);
      await waitMessage(ws, (data) => data.subarray(5).equals(framebufferRequest), 5000, seen);
      expect(postAuthMessages.some((data) => data.equals(readOnlyKey))).toBe(false);
      expect(postAuthMessages.some((data) => data.equals(extendedClipboardCaps))).toBe(false);
      expect(postAuthMessages.some((data) => data.equals(framebufferRequest))).toBe(true);
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      ws.close();
      await db.update(computeViewportGrantsTable).set({ mode: "interactive" }).where(eq(computeViewportGrantsTable.grantId, grantId));
    }
  });

  it("closes an established stream when the underlying viewport grant is revoked", async () => {
    const { ws, seen } = await connectProxy();
    const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
    await waitMessage(ws, (data) => data.equals(RFB_VERSION), 5000, seen);
    await db.update(computeViewportGrantsTable).set({ status: "revoked", revokedAt: new Date() }).where(eq(computeViewportGrantsTable.grantId, grantId));
    expect(await closed).toBe(1008);
  });
});
