// Server-controlled RFB/noVNC viewport proxy. The browser receives an
// authenticated local WebSocket only; provider stream URLs and VNC credentials
// remain server-held. This implements the RFB 3.8 VNC-auth handshake upstream
// and presents a ticket-authenticated no-authentication RFB session downstream.
import { createCipheriv } from "node:crypto";
import type { Server } from "node:http";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { and, eq } from "drizzle-orm";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { computeSessionsTable, computeViewportEventsTable, computeViewportGrantsTable, db } from "@workspace/db";
import { decrypt } from "../crypto";
import { consumeComputeViewportConnectionTicket } from "./viewport";
import { effectiveComputePermissions, getComputeAccountRestriction } from "./security";
import {
  COMPUTE_VIEWPORT_PROXY_PATH_PREFIX,
  COMPUTE_VIEWPORT_PROXY_PROTOCOL,
  COMPUTE_VIEWPORT_PROXY_VERSION,
} from "./viewport-proxy-contract";

export { COMPUTE_VIEWPORT_PROXY_PATH_PREFIX, COMPUTE_VIEWPORT_PROXY_PROTOCOL, COMPUTE_VIEWPORT_PROXY_VERSION };
const MAX_PROXY_PAYLOAD = 32 * 1024 * 1024;
const MAX_CONNECTIONS = 200;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const GRANT_POLL_MS = 1_000;
const INPUT_AUDIT_FLUSH_MS = 1_000;

export function isComputeViewportProxyPath(pathname: string): boolean {
  return pathname.startsWith(COMPUTE_VIEWPORT_PROXY_PATH_PREFIX);
}

function rawBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  const view = data as ArrayBufferView;
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
}

function reverseBits(byte: number): number {
  let value = byte;
  value = ((value & 0xf0) >> 4) | ((value & 0x0f) << 4);
  value = ((value & 0xcc) >> 2) | ((value & 0x33) << 2);
  value = ((value & 0xaa) >> 1) | ((value & 0x55) << 1);
  return value;
}

export function vncPasswordDesKey(password: string): Buffer {
  const source = Buffer.alloc(8);
  Buffer.from(password, "utf8").copy(source, 0, 0, 8);
  return Buffer.from([...source].map(reverseBits));
}

/** Encrypts the 16-byte RFB challenge using VNC's bit-reversed DES key. */
export function encryptVncChallenge(password: string, challenge: Buffer): Buffer {
  if (challenge.length !== 16) throw new Error("VNC challenge must be exactly 16 bytes");
  const key8 = vncPasswordDesKey(password);
  try {
    // Node/OpenSSL disables single-DES but still supports triple-DES EDE.
    // With K1=K2=K3, EDE collapses to the single DES encryption required by RFB.
    const key24 = Buffer.concat([key8, key8, key8]);
    const cipher = createCipheriv("des-ede3", key24, null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(challenge), cipher.final()]);
  } finally {
    key8.fill(0);
  }
}

export function computeViewportUpstreamWebSocketUrl(streamUrl: string): string {
  const url = new URL(streamUrl);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") url.protocol = "ws:";
  else if (!["ws:", "wss:"].includes(url.protocol)) throw new Error("provider viewport stream must use HTTP(S) or WebSocket transport");
  url.pathname = "/websockify";
  url.search = "";
  url.hash = "";
  return url.toString();
}

class UpstreamRfbAuthenticator {
  private buffer = Buffer.alloc(0);
  private stage: "version" | "security_count" | "security_types" | "challenge" | "result" | "done" = "version";
  private securityTypeCount = 0;

  constructor(
    private readonly password: string,
    private readonly send: (data: Buffer) => void,
    private readonly fail: (message: string) => void,
    private readonly done: (leftover: Buffer) => void,
  ) {}

  push(data: Buffer): void {
    if (this.stage === "done") {
      this.done(data);
      return;
    }
    this.buffer = Buffer.concat([this.buffer, data]);
    for (;;) {
      if (this.stage === "version") {
        if (this.buffer.length < 12) return;
        const version = this.take(12);
        if (!version.toString("ascii").startsWith("RFB 003.008")) return this.fail("provider viewport does not offer RFB 3.8");
        this.send(version);
        this.stage = "security_count";
        continue;
      }
      if (this.stage === "security_count") {
        if (this.buffer.length < 1) return;
        this.securityTypeCount = this.take(1)[0]!;
        if (this.securityTypeCount === 0) return this.fail("provider viewport refused security negotiation");
        this.stage = "security_types";
        continue;
      }
      if (this.stage === "security_types") {
        if (this.buffer.length < this.securityTypeCount) return;
        const types = this.take(this.securityTypeCount);
        if (!types.includes(2)) return this.fail("provider viewport does not offer VNC authentication");
        this.send(Buffer.from([2]));
        this.stage = "challenge";
        continue;
      }
      if (this.stage === "challenge") {
        if (this.buffer.length < 16) return;
        const challenge = this.take(16);
        this.send(encryptVncChallenge(this.password, challenge));
        this.stage = "result";
        continue;
      }
      if (this.stage === "result") {
        if (this.buffer.length < 4) return;
        const result = this.take(4).readUInt32BE(0);
        if (result !== 0) return this.fail("provider viewport rejected the server-held credential");
        this.stage = "done";
        const leftover = this.buffer;
        this.buffer = Buffer.alloc(0);
        this.done(leftover);
        return;
      }
      return;
    }
  }

  private take(length: number): Buffer {
    const out = this.buffer.subarray(0, length);
    this.buffer = this.buffer.subarray(length);
    return out;
  }
}

class DownstreamRfbHandshake {
  private buffer = Buffer.alloc(0);
  private stage: "version" | "security_selection" | "done" = "version";

  constructor(
    private readonly send: (data: Buffer) => void,
    private readonly fail: (message: string) => void,
    private readonly done: (leftover: Buffer) => void,
  ) {
    this.send(Buffer.from("RFB 003.008\n", "ascii"));
  }

  push(data: Buffer): void {
    if (this.stage === "done") {
      this.done(data);
      return;
    }
    this.buffer = Buffer.concat([this.buffer, data]);
    if (this.stage === "version") {
      if (this.buffer.length < 12) return;
      const version = this.buffer.subarray(0, 12).toString("ascii");
      this.buffer = this.buffer.subarray(12);
      if (version !== "RFB 003.008\n") return this.fail("client offered an unsupported RFB version");
      this.send(Buffer.from([1, 1]));
      this.stage = "security_selection";
    }
    if (this.stage === "security_selection") {
      if (this.buffer.length < 1) return;
      const selection = this.buffer[0];
      this.buffer = this.buffer.subarray(1);
      if (selection !== 1) return this.fail("client did not select the proxied no-authentication security type");
      this.send(Buffer.from([0, 0, 0, 0]));
      this.stage = "done";
      const leftover = this.buffer;
      this.buffer = Buffer.alloc(0);
      this.done(leftover);
    }
  }
}

const MAX_CLIENT_CUT_TEXT_BYTES = 1024 * 1024;
const INPUT_MESSAGE_TYPES = new Set([4, 5, 6, 255]);

type RfbClientMessage = { type: number; bytes: Buffer };

/** Parses standard RFB client messages across arbitrary WebSocket fragmentation. */
class RfbClientMessageParser {
  private buffer = Buffer.alloc(0);

  push(data: Buffer): RfbClientMessage[] {
    this.buffer = Buffer.concat([this.buffer, data]);
    const messages: RfbClientMessage[] = [];
    for (;;) {
      const length = this.messageLength();
      if (length === null) break;
      if (this.buffer.length < length) break;
      const bytes = this.buffer.subarray(0, length);
      this.buffer = this.buffer.subarray(length);
      messages.push({ type: bytes[0]!, bytes });
    }
    return messages;
  }

  private messageLength(): number | null {
    if (!this.buffer.length) return null;
    const type = this.buffer[0]!;
    if (type === 0) return 20; // SetPixelFormat
    if (type === 1) { // FixColourMapEntries (obsolete but standard)
      if (this.buffer.length < 6) return null;
      const count = this.buffer.readUInt16BE(4);
      if (count > 256) throw new Error("unbounded RFB colour map");
      return 6 + count * 6;
    }
    if (type === 2) { // SetEncodings
      if (this.buffer.length < 4) return null;
      const count = this.buffer.readUInt16BE(2);
      if (count > 256) throw new Error("unbounded RFB encoding list");
      return 4 + count * 4;
    }
    if (type === 3) return 10; // FramebufferUpdateRequest
    if (type === 4) return 8; // KeyEvent
    if (type === 5) { // PointerEvent; high marker bit means extended pointer buttons add one byte
      if (this.buffer.length < 2) return null;
      return (this.buffer[1]! & 0x80) ? 7 : 6;
    }
    if (type === 6) { // ClientCutText
      if (this.buffer.length < 8) return null;
      const length = this.buffer.readInt32BE(4);
      if (length < 0) throw new Error("extended clipboard messages are not enabled for proxied compute viewports");
      if (length > MAX_CLIENT_CUT_TEXT_BYTES) throw new Error("RFB clipboard message exceeds the bounded size");
      return 8 + length;
    }
    if (type === 150) return 10; // EnableContinuousUpdates
    if (type === 248) { // ClientFence
      if (this.buffer.length < 9) return null;
      const length = this.buffer[8]!;
      if (length > 64) throw new Error("RFB fence payload exceeds the protocol bound");
      return 9 + length;
    }
    if (type === 255) return 12; // QEMU extended key event
    throw new Error(`unsupported RFB client message type ${type}`);
  }
}

type ComputeViewportProxyTarget = { streamUrl: string; password: string; mode: string; grantDbId: number; sessionDbId: number; userId: number };

async function proxyTarget(grantId: string): Promise<ComputeViewportProxyTarget | null> {
  const [grant] = await db.select().from(computeViewportGrantsTable)
    .where(and(eq(computeViewportGrantsTable.grantId, grantId), eq(computeViewportGrantsTable.status, "active")))
    .limit(1);
  if (!grant?.streamUrl || !grant.encryptedStreamAuthMaterial) return null;
  if (grant.connectionState !== "connected" || grant.grantExpiresAt.getTime() <= Date.now()) return null;
  return { streamUrl: grant.streamUrl, password: decrypt(grant.encryptedStreamAuthMaterial), mode: grant.mode, grantDbId: grant.id, sessionDbId: grant.sessionDbId, userId: grant.userId };
}

async function proxyTargetStillAllowed(grantId: string): Promise<boolean> {
  const [grant] = await db.select().from(computeViewportGrantsTable)
    .where(eq(computeViewportGrantsTable.grantId, grantId))
    .limit(1);
  if (!grant || grant.status !== "active" || grant.connectionState !== "connected" || grant.grantExpiresAt.getTime() <= Date.now()) return false;
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, grant.sessionDbId)).limit(1);
  if (!session || session.sensitiveAuthProtected || session.viewportState === "emergency_stopped" || !["ready", "executing", "idle"].includes(session.state)) return false;
  const [permissions, restriction] = await Promise.all([
    effectiveComputePermissions(grant.userId, session.businessId, session.workspaceId),
    getComputeAccountRestriction(grant.userId),
  ]);
  return Boolean(permissions["compute.session.view"] && !(restriction && (restriction.status === "suspended" || restriction.spendBlocked)));
}

function inputPermissionKey(type: number): "compute.input.keyboard" | "compute.input.mouse" {
  return type === 5 ? "compute.input.mouse" : "compute.input.keyboard";
}

/** Interactive raw-stream input is allowed only while the customer exclusively holds control and the input-specific permission remains enabled. */
async function interactiveInputAllowed(grantId: string, type: number): Promise<boolean> {
  const [grant] = await db.select().from(computeViewportGrantsTable)
    .where(eq(computeViewportGrantsTable.grantId, grantId))
    .limit(1);
  if (!grant || grant.status !== "active" || grant.connectionState !== "connected" || grant.mode !== "interactive") return false;
  if (grant.grantExpiresAt.getTime() <= Date.now()) return false;
  const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, grant.sessionDbId)).limit(1);
  if (!session || session.controlOwner !== "user" || session.viewportState !== "active" || session.sensitiveAuthProtected || !["ready", "executing", "idle"].includes(session.state)) return false;
  const [permissions, restriction] = await Promise.all([
    effectiveComputePermissions(grant.userId, session.businessId, session.workspaceId),
    getComputeAccountRestriction(grant.userId),
  ]);
  return Boolean(permissions[inputPermissionKey(type)] && !(restriction && (restriction.status === "suspended" || restriction.spendBlocked)));
}

type ProxiedInputCounts = { forwardedKeyboard: number; forwardedMouse: number; forwardedClipboard: number; droppedKeyboard: number; droppedMouse: number; droppedClipboard: number };
const emptyInputCounts = (): ProxiedInputCounts => ({ forwardedKeyboard: 0, forwardedMouse: 0, forwardedClipboard: 0, droppedKeyboard: 0, droppedMouse: 0, droppedClipboard: 0 });

function countInput(counts: ProxiedInputCounts, type: number, forwarded: boolean): void {
  const device = type === 5 ? "Mouse" : type === 6 ? "Clipboard" : "Keyboard";
  const key = `${forwarded ? "forwarded" : "dropped"}${device}` as keyof ProxiedInputCounts;
  counts[key] += 1;
}

function hasInputAudit(counts: ProxiedInputCounts): boolean {
  return Object.values(counts).some((count) => count > 0);
}

async function recordProxiedInputAudit(target: ComputeViewportProxyTarget, counts: ProxiedInputCounts): Promise<void> {
  await db.insert(computeViewportEventsTable).values({
    sessionDbId: target.sessionDbId,
    grantDbId: target.grantDbId,
    eventType: "proxied_interactive_input_aggregate",
    actor: "user",
    message: "Server-controlled viewport proxy relayed or dropped bounded interactive input under current control and permission state",
    payload: {
      counts,
      exactKeysPointerPositionsAndClipboardContentIncluded: false,
      aggregationWindowMs: INPUT_AUDIT_FLUSH_MS,
    },
  });
}

/** Adds the server-controlled compute viewport proxy to the HTTP server. */
export function attachComputeViewportProxy(server: Server, opts: { isAllowedOrigin: (origin: string) => boolean }): () => void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PROXY_PAYLOAD,
    handleProtocols: (offered) => offered.has(COMPUTE_VIEWPORT_PROXY_PROTOCOL) ? COMPUTE_VIEWPORT_PROXY_PROTOCOL : false,
  });
  const activeByGrant = new Map<string, WebSocket>();
  let connectionCount = 0;
  let shuttingDown = false;

  function reject(socket: Duplex, status: string): void {
    if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  async function authorizeUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const origin = req.headers.origin;
    if (origin && !opts.isAllowedOrigin(origin)) { reject(socket, "403 Forbidden"); return; }
    const pathname = (req.url ?? "").split("?")[0];
    const grantId = decodeURIComponent(pathname.slice(COMPUTE_VIEWPORT_PROXY_PATH_PREFIX.length));
    const offered = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((part) => part.trim());
    const ticket = offered.find((part) => part.startsWith("auth."))?.slice(5);
    if (!offered.includes(COMPUTE_VIEWPORT_PROXY_PROTOCOL) || !grantId || !ticket || ticket.length > 4096) { reject(socket, "401 Unauthorized"); return; }
    if (shuttingDown || connectionCount >= MAX_CONNECTIONS) { reject(socket, "503 Service Unavailable"); return; }
    const target = await proxyTarget(grantId);
    if (!target || !(await proxyTargetStillAllowed(grantId))) { reject(socket, "409 Conflict"); return; }
    if (!(await consumeComputeViewportConnectionTicket(grantId, ticket))) { reject(socket, "401 Unauthorized"); return; }
    if (socket.destroyed) return;
    wss.handleUpgrade(req, socket, head, (client) => {
      void runProxy(client, grantId, target).catch(() => client.close(1011, "viewport proxy failed"));
    });
  }

  async function runProxy(client: WebSocket, grantId: string, target: ComputeViewportProxyTarget): Promise<void> {
    connectionCount += 1;
    const prior = activeByGrant.get(grantId);
    if (prior && prior.readyState !== WebSocket.CLOSED) prior.close(1012, "viewport connection replaced");
    activeByGrant.set(grantId, client);

    let upstream: WebSocket | null = null;
    let upstreamReady = false;
    let downstreamReady = false;
    let clientInitialized = false;
    let closed = false;
    let handshakeTimer: NodeJS.Timeout | null = null;
    let grantPoller: NodeJS.Timeout | null = null;
    let inputAuditTimer: NodeJS.Timeout | null = null;
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let grantPollInFlight = false;
    const parser = new RfbClientMessageParser();
    const pendingRfbMessages: Buffer[] = [];
    let pendingRfbBytes = 0;
    let queuedDownstreamBytes = 0;
    let downstreamChain: Promise<void> = Promise.resolve();
    let inputCounts = emptyInputCounts();
    let inputAuditInFlight = false;
    const inputAuthorizationCache = new Map<number, { allowed: boolean; expiresAt: number }>();

    const cleanupConnection = () => {
      connectionCount = Math.max(0, connectionCount - 1);
      if (activeByGrant.get(grantId) === client) activeByGrant.delete(grantId);
    };
    client.on("close", cleanupConnection);

    const closeAll = (code = 1000, reason = "viewport closed") => {
      if (closed) return;
      closed = true;
      if (grantPoller) clearInterval(grantPoller);
      if (handshakeTimer) clearTimeout(handshakeTimer);
      if (inputAuditTimer) clearInterval(inputAuditTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (hasInputAudit(inputCounts)) void flushInputAudit();
      try { client.close(code, reason); } catch {}
      try { upstream?.close(code, reason); } catch {}
    };
    const sendClient = (data: Buffer) => {
      if (closed || client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > MAX_PROXY_PAYLOAD) return closeAll(1009, "viewport client backpressure limit");
      client.send(data, { binary: true });
    };
    const sendUpstream = (data: Buffer) => {
      if (closed || !upstream || upstream.readyState !== WebSocket.OPEN) return;
      if (upstream.bufferedAmount > MAX_PROXY_PAYLOAD) return closeAll(1009, "provider viewport backpressure limit");
      upstream.send(data, { binary: true });
    };
    const sendRfbUpstream = (data: Buffer) => {
      if (upstreamReady) {
        sendUpstream(data);
        return;
      }
      pendingRfbMessages.push(Buffer.from(data));
      pendingRfbBytes += data.length;
      if (pendingRfbBytes > MAX_CLIENT_CUT_TEXT_BYTES) closeAll(1009, "viewport pre-authentication input limit");
    };


    const flushInputAudit = async () => {
      if (inputAuditInFlight || !hasInputAudit(inputCounts)) return;
      inputAuditInFlight = true;
      const counts = inputCounts;
      inputCounts = emptyInputCounts();
      try {
        await recordProxiedInputAudit(target, counts);
      } catch {
        closeAll(1011, "viewport input audit failed");
      } finally {
        inputAuditInFlight = false;
      }
    };

    const cachedInteractiveInputAllowed = async (type: number): Promise<boolean> => {
      const cached = inputAuthorizationCache.get(type);
      const current = Date.now();
      if (cached && cached.expiresAt > current) return cached.allowed;
      const allowed = await interactiveInputAllowed(grantId, type);
      inputAuthorizationCache.set(type, { allowed, expiresAt: current + 100 });
      return allowed;
    };

    const enqueueRfbMessage = (message: RfbClientMessage) => {
      if (closed) return;
      queuedDownstreamBytes += message.bytes.length;
      if (queuedDownstreamBytes > MAX_PROXY_PAYLOAD) return closeAll(1009, "viewport input queue limit");
      downstreamChain = downstreamChain.then(async () => {
        try {
          if (closed) return;
          if (INPUT_MESSAGE_TYPES.has(message.type)) {
            // Clipboard/keyboard/pointer messages are input. Read-only grants drop
            // them, and interactive grants forward them only while exclusive user
            // control is current in the database.
            if (target.mode !== "interactive") {
              countInput(inputCounts, message.type, false);
              return;
            }
            if (!(await cachedInteractiveInputAllowed(message.type))) {
              countInput(inputCounts, message.type, false);
              return;
            }
            countInput(inputCounts, message.type, true);
          }
          sendRfbUpstream(message.bytes);
        } finally {
          queuedDownstreamBytes = Math.max(0, queuedDownstreamBytes - message.bytes.length);
        }
      }).catch(() => closeAll(1011, "viewport input authorization failed"));
    };

    const handlePostHandshakeBytes = (data: Buffer) => {
      let bytes = data;
      if (!clientInitialized) {
        if (!bytes.length) return;
        const sharedFlag = bytes[0]!;
        if (![0, 1].includes(sharedFlag)) return closeAll(1002, "invalid RFB client initialization");
        clientInitialized = true;
        enqueueRfbMessage({ type: -1, bytes: Buffer.from([sharedFlag]) });
        bytes = bytes.subarray(1);
      }
      if (!bytes.length) return;
      let messages: RfbClientMessage[];
      try {
        messages = parser.push(bytes);
      } catch (error) {
        closeAll(1002, error instanceof Error ? error.message : "unsupported RFB client message");
        return;
      }
      for (const message of messages) enqueueRfbMessage(message);
    };

    const downstream = new DownstreamRfbHandshake(
      sendClient,
      (message) => closeAll(1002, message),
      (leftover) => {
        downstreamReady = true;
        if (leftover.length) handlePostHandshakeBytes(leftover);
      },
    );
    const upstreamAuth = new UpstreamRfbAuthenticator(
      target.password,
      sendUpstream,
      (message) => closeAll(1002, message),
      (leftover) => {
        upstreamReady = true;
        while (pendingRfbMessages.length) {
          const message = pendingRfbMessages.shift()!;
          pendingRfbBytes = Math.max(0, pendingRfbBytes - message.length);
          sendUpstream(message);
        }
        if (leftover.length) sendClient(leftover);
      },
    );

    client.on("message", (data) => {
      const bytes = rawBuffer(data);
      if (downstreamReady) handlePostHandshakeBytes(bytes);
      else downstream.push(bytes);
    });
    client.on("close", () => closeAll(1000));
    client.on("error", () => closeAll(1011));

    try {
      const upstreamUrl = computeViewportUpstreamWebSocketUrl(target.streamUrl);
      upstream = new WebSocket(upstreamUrl, {
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        maxPayload: MAX_PROXY_PAYLOAD,
        perMessageDeflate: false,
      });
    } catch {
      closeAll(1011, "provider viewport stream unavailable");
      return;
    }
    upstream.on("message", (data) => {
      const bytes = rawBuffer(data);
      if (upstreamReady) sendClient(bytes);
      else upstreamAuth.push(bytes);
    });
    upstream.on("close", () => closeAll(1000));
    upstream.on("error", () => closeAll(1011));

    handshakeTimer = setTimeout(() => {
      if (!upstreamReady || !downstreamReady) closeAll(1008, "viewport authentication timed out");
    }, HANDSHAKE_TIMEOUT_MS);
    inputAuditTimer = setInterval(() => {
      void flushInputAudit();
    }, INPUT_AUDIT_FLUSH_MS);
    heartbeatTimer = setInterval(() => {
      try { if (client.readyState === WebSocket.OPEN) client.ping(); } catch {}
      try { if (upstream?.readyState === WebSocket.OPEN) upstream.ping(); } catch {}
    }, 30_000);
    grantPoller = setInterval(() => {
      if (grantPollInFlight) return;
      grantPollInFlight = true;
      void proxyTargetStillAllowed(grantId).then((allowed) => {
        if (!allowed) closeAll(1008, "viewport authorization ended");
      }).catch(() => closeAll(1011, "viewport authorization check failed"))
        .finally(() => { grantPollInFlight = false; });
    }, GRANT_POLL_MS);
  }

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (req.url ?? "").split("?")[0];
    if (!isComputeViewportProxyPath(pathname)) return;
    const onError = () => socket.destroy();
    socket.on("error", onError);
    const timer = setTimeout(() => socket.destroy(), 5000);
    void authorizeUpgrade(req, socket, head)
      .catch(() => reject(socket, "503 Service Unavailable"))
      .finally(() => { clearTimeout(timer); socket.off("error", onError); });
  };
  server.on("upgrade", onUpgrade);
  return () => {
    shuttingDown = true;
    server.off("upgrade", onUpgrade);
    for (const ws of activeByGrant.values()) ws.close(1001, "server shutting down");
    activeByGrant.clear();
    wss.close();
  };
}
