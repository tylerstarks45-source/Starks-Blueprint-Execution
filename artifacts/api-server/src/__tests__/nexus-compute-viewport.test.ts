/** NEXUS Phase 7 offline viewport grant/control-arbitration coverage. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  businessWorkspaces,
  businessesTable,
  computeSessionsTable,
  computeViewportEventsTable,
  computeViewportGrantsTable,
  db,
  usersTable,
} from "@workspace/db";
import type {
  ComputeCommandRequest,
  ComputeFileOperation,
  ComputeFileResult,
  ComputeProviderGateway,
  ComputeProviderReference,
  ComputeStatusReport,
} from "../lib/compute/contracts";
import { createComputeSessionIntent, provisionComputeSession } from "../lib/compute/sessions";
import { executeComputeAction } from "../lib/compute/control";
import {
  arbitrateComputeViewportControl,
  connectComputeViewportGrant,
  createComputeViewportGrant,
  disconnectComputeViewportGrant,
  getComputeViewportSessionState,
  listComputeViewportSessions,
  performComputeViewportInput,
  requestComputeViewportRecording,
  revokeComputeViewportGrant,
  sanitizeComputeViewportGrant,
  setComputeViewportSensitiveAuthProtection,
  validateComputeViewportConnectionTicket,
} from "../lib/compute/viewport";

let ownerId: number;
let attackerId: number;
let businessId: number;
let workspaceId: number;
const createdUserIds: number[] = [];

function report(reference: ComputeProviderReference, providerState: string): ComputeStatusReport {
  return {
    reference: { ...reference, providerState },
    state: providerState === "ready" ? "ready" : providerState === "suspended" ? "suspended" : providerState === "terminated" ? "terminated" : "recovery_required",
    reachable: providerState !== "terminated",
    providerObservedAt: new Date().toISOString(),
  };
}

function mockProvider(options: { inputDelayMs?: number } = {}) {
  let nextComputer = 0;
  let nextStream = 0;
  const states = new Map<string, string>();
  const calls = { mouse: 0, keyboard: 0, screenshot: 0, streams: 0, terminate: 0 };
  const auth = new Map<string, string>();
  const provider: ComputeProviderGateway & { getDesktopStreamAuthMaterial: (streamId: string) => string | null } = {
    providerId: "viewport-contract-provider",
    capabilities: async () => ({
      providerId: "viewport-contract-provider",
      operations: Object.fromEntries([
        "computer_create", "computer_start", "computer_shutdown", "computer_terminate", "computer_suspend", "computer_resume",
        "computer_status", "resource_configure", "command_execute", "file_operate", "screenshot_capture", "mouse_control",
        "keyboard_control", "desktop_stream", "usage_retrieve", "session_recover", "state_preserve",
      ].map((key) => [key, "supported"])) as never,
      resourceProfiles: ["standard_business_operations"],
      desktopStreaming: "native",
      commercialActivationVerified: false,
      evidence: { contractTestOnly: true },
    }),
    createComputer: vi.fn(async () => {
      nextComputer += 1;
      const reference = { providerId: "viewport-contract-provider", providerComputerId: `computer-${nextComputer}`, providerState: "created" };
      states.set(reference.providerComputerId, "created");
      return reference;
    }),
    startComputer: async (reference) => { states.set(reference.providerComputerId, "ready"); return report(reference, "ready"); },
    shutdownComputer: async () => { throw new Error("unsupported"); },
    terminateComputer: async (reference) => { calls.terminate += 1; states.set(reference.providerComputerId, "terminated"); return report(reference, "terminated"); },
    suspendComputer: async (reference) => report(reference, "suspended"),
    resumeComputer: async (reference) => report(reference, "ready"),
    inspectComputer: async (reference) => report(reference, states.get(reference.providerComputerId) ?? "missing"),
    configureResources: async (reference) => report(reference, "ready"),
    executeCommand: async (_reference: ComputeProviderReference, request: ComputeCommandRequest) => ({ exitCode: 0, stdout: request.command, stderr: "", durationMs: 1, timedOut: false, startedAt: new Date().toISOString(), completedAt: new Date().toISOString() }),
    performFileOperation: async (_reference: ComputeProviderReference, operation: ComputeFileOperation): Promise<ComputeFileResult> => operation.kind === "read" ? { contentBase64: "" } : { existed: true },
    captureScreenshot: async () => { calls.screenshot += 1; return { imageBase64: Buffer.from("frame").toString("base64"), mimeType: "image/png" as const, width: 800, height: 600, capturedAt: new Date().toISOString() }; },
    performMouseAction: async () => {
      calls.mouse += 1;
      if (options.inputDelayMs) await new Promise((resolve) => setTimeout(resolve, options.inputDelayMs));
    },
    performKeyboardAction: async () => {
      calls.keyboard += 1;
      if (options.inputDelayMs) await new Promise((resolve) => setTimeout(resolve, options.inputDelayMs));
    },
    createDesktopStream: async (_reference, streamOptions) => {
      calls.streams += 1;
      nextStream += 1;
      const streamId = `stream-${nextStream}`;
      auth.set(streamId, `auth-material-${streamId}`);
      return {
        streamId,
        protocol: "contract-novnc-password-required",
        url: "https://stream.example.invalid/vnc",
        expiresAt: new Date(Date.now() + streamOptions.expiresInSeconds * 1000).toISOString(),
        readOnly: streamOptions.readOnly,
        controlArbitrationRequired: true,
      };
    },
    getDesktopStreamAuthMaterial: (streamId) => auth.get(streamId) ?? null,
    retrieveUsage: async () => { throw new Error("usage unavailable"); },
    recoverSession: async (_intent, reference) => report(reference ?? { providerId: "viewport-contract-provider", providerComputerId: "computer-1", providerState: "ready" }, "ready"),
    preserveState: async () => ({ preservationId: "preserve-1", providerState: "paused", artifactReferences: [], createdAt: new Date().toISOString() }),
  };
  return { provider, calls };
}

async function provisionedSession(key: string, provider: ComputeProviderGateway) {
  const { session } = await createComputeSessionIntent(ownerId, {
    businessId,
    workspaceId,
    profileKey: "standard_business_operations",
    idempotencyKey: key,
    maximumAuthorizedCostMicros: "1000000",
    shutdownAllowanceMicros: "100000",
  });
  return provisionComputeSession(ownerId, session.sessionId, {
    provider,
    financialAuthorizer: async () => ({ authorized: true, reason: "contract test authorization", expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
  });
}

async function interactiveGrant(sessionId: string, provider: ComputeProviderGateway & { getDesktopStreamAuthMaterial: (streamId: string) => string | null }, key = `grant-${Date.now()}-${Math.random()}`) {
  return createComputeViewportGrant(ownerId, sessionId, {
    mode: "interactive",
    clientInstanceId: "test-viewport-client",
    expiresInSeconds: 120,
    idempotencyKey: key,
  }, { provider });
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `nexus_viewport_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `nexus_viewport_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  attackerId = users[1]!.id;
  createdUserIds.push(ownerId, attackerId);
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "NEXUS viewport fixture", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  const [workspace] = await db.insert(businessWorkspaces).values({ userId: ownerId, businessId, workspaceName: "NEXUS viewport workspace", workspaceType: "business" }).returning({ id: businessWorkspaces.id });
  workspaceId = workspace!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, createdUserIds.length ? createdUserIds : [-1]));
});

describe.sequential("NEXUS compute viewport grants and control arbitration", () => {
  it("requires authentication on every viewport API contract including read-only state", async () => {
    const [{ default: app }, { default: request }] = await Promise.all([import("../app"), import("supertest")]);
    const checks: Array<[string, string]> = [
      ["get", "/api/compute/sessions"],
      ["get", "/api/compute/sessions/session-id/viewport-state"],
      ["post", "/api/compute/sessions/session-id/viewport-grants"],
      ["post", "/api/compute/viewport-grants/grant-id/connect"],
      ["post", "/api/compute/viewport-grants/grant-id/disconnect"],
      ["post", "/api/compute/viewport-grants/grant-id/revoke"],
      ["post", "/api/compute/sessions/session-id/viewport-control"],
      ["post", "/api/compute/sessions/session-id/sensitive-auth-protection"],
      ["post", "/api/compute/viewport-grants/grant-id/input"],
      ["post", "/api/compute/sessions/session-id/viewport-recordings"],
    ];
    for (const [method, path] of checks) {
      const response = await (request(app) as unknown as Record<string, (url: string) => { send: (body: unknown) => Promise<{ status: number }> }>)[method]!(path).send({});
      expect(response.status, `${method.toUpperCase()} ${path}`).toBe(401);
    }
  });

  it("creates idempotent authenticated stream grants without exposing provider auth material", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-grant-1", provider);
    const input = { mode: "read_only" as const, clientInstanceId: "browser-client-1", expiresInSeconds: 90, idempotencyKey: "grant-idem-1" };
    const first = await createComputeViewportGrant(ownerId, session.sessionId, input, { provider });
    const duplicate = await createComputeViewportGrant(ownerId, session.sessionId, input, { provider });
    expect(first.deduplicated).toBe(false);
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.grant.grantId).toBe(first.grant.grantId);
    const [stored] = await db.select().from(computeViewportGrantsTable).where(eq(computeViewportGrantsTable.id, first.grant.id));
    expect(stored!.encryptedStreamAuthMaterial).toMatch(/^gcm:/);
    const sanitized = sanitizeComputeViewportGrant(first.grant);
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("auth-material-stream");
    expect(serialized).not.toContain("stream.example.invalid");
    expect(serialized).not.toContain("encryptedStreamAuthMaterial");
    expect((sanitized.stream as Record<string, unknown>).providerAuthMaterialExposed).toBe(false);
    expect((sanitized.stream as Record<string, unknown>).urlExposedToClient).toBe(false);
    const sessions = await listComputeViewportSessions(ownerId, businessId);
    expect(sessions.find((row) => row.sessionId === session.sessionId)).toMatchObject({
      state: "ready",
      viewportSelectable: true,
      activeComputerCandidate: true,
    });
    const state = await getComputeViewportSessionState(ownerId, session.sessionId);
    expect(state.liveDesktopStreamingOperational).toBe(false);
    expect(state.serverControlledStreamingProxyOperational).toBe(true);
    expect(state.liveProviderEndToEndActivationVerified).toBe(false);
    expect((state.streamingTransport as Record<string, unknown>).serverControlledProxyRequired).toBe(true);
    expect((state.streamingTransport as Record<string, unknown>).liveProxyImplemented).toBe(true);
    expect((state.activity as Array<Record<string, unknown>>).some((event) => event.eventType === "grant_created")).toBe(true);
    const viewportEvents = await db.select().from(computeViewportEventsTable).where(eq(computeViewportEventsTable.sessionDbId, session.id));
    expect(viewportEvents.some((event) => event.eventType === "grant_created")).toBe(true);
  });

  it("issues short-lived reconnectable connection tickets and closing the viewport does not terminate compute", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-connect-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "connect-grant-1");
    const first = await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    expect(first.grant.connectionState).toBe("connected");
    expect(first.connectionTicket).toMatch(/^cvpt-/);
    expect(first.transport).toMatchObject({ operational: true, kind: "server_controlled_websocket_rfb_proxy", protocol: "compute-viewport.v1", providerStreamUrlExposed: false, providerAuthMaterialExposed: false });
    expect(first.transport.path).toBe(`/api/compute/viewport-proxy/${encodeURIComponent(grant.grantId)}`);
    await expect(validateComputeViewportConnectionTicket(grant.grantId, first.connectionTicket, { provider })).resolves.toBe(true);
    const disconnected = await disconnectComputeViewportGrant(ownerId, grant.grantId, { provider });
    expect(disconnected.connectionState).toBe("disconnected");
    await expect(validateComputeViewportConnectionTicket(grant.grantId, first.connectionTicket, { provider })).resolves.toBe(false);
    const [afterClose] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(["ready", "idle"]).toContain(afterClose!.state);
    expect(afterClose!.terminatedAt).toBeNull();
    const second = await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    expect(second.grant.reconnectCount).toBe(1);
    await expect(validateComputeViewportConnectionTicket(grant.grantId, second.connectionTicket, { provider })).resolves.toBe(true);
  });

  it("refuses viewport grants when provider desktop streaming is unsupported instead of fabricating a stream", async () => {
    const { provider: baseProvider } = mockProvider();
    const baseCapabilities = await baseProvider.capabilities();
    const provider = {
      ...baseProvider,
      capabilities: async () => ({
        ...baseCapabilities,
        operations: { ...baseCapabilities.operations, desktop_stream: "unsupported" as const },
      }),
    };
    const session = await provisionedSession("viewport-unsupported-1", provider);
    await expect(createComputeViewportGrant(ownerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "unsupported-client", expiresInSeconds: 60, idempotencyKey: "unsupported-grant-1",
    }, { provider })).rejects.toMatchObject({ code: "stream_unsupported" });
    const rows = await db.select().from(computeViewportGrantsTable).where(eq(computeViewportGrantsTable.sessionDbId, session.id));
    expect(rows).toHaveLength(0);
  });

  it("expires short-lived tickets and makes revoked grants unusable", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-expiry-1", provider);
    let currentMs = Date.now();
    const deps = { provider, now: () => new Date(currentMs) };
    const { grant } = await createComputeViewportGrant(ownerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "expiry-client", expiresInSeconds: 30, idempotencyKey: "expiry-grant-1",
    }, deps);
    const connection = await connectComputeViewportGrant(ownerId, grant.grantId, deps);
    await expect(validateComputeViewportConnectionTicket(grant.grantId, connection.connectionTicket, deps)).resolves.toBe(true);
    currentMs += 31_000;
    await expect(validateComputeViewportConnectionTicket(grant.grantId, connection.connectionTicket, deps)).resolves.toBe(false);
    await expect(connectComputeViewportGrant(ownerId, grant.grantId, deps)).rejects.toMatchObject({ code: "grant_inactive" });

    const second = await createComputeViewportGrant(ownerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "revoke-client", expiresInSeconds: 60, idempotencyKey: "revoke-grant-1",
    }, { provider });
    const revoked = await revokeComputeViewportGrant(ownerId, second.grant.grantId, { provider });
    expect(revoked.status).toBe("revoked");
    await expect(connectComputeViewportGrant(ownerId, second.grant.grantId, { provider })).rejects.toMatchObject({ code: "grant_inactive" });
  });

  it("allows observation grants to be created while ASH is genuinely executing", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-executing-1", provider);
    await db.update(computeSessionsTable).set({ state: "executing" }).where(eq(computeSessionsTable.id, session.id));
    const { grant } = await createComputeViewportGrant(ownerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "executing-client", expiresInSeconds: 60, idempotencyKey: "executing-grant-1",
    }, { provider });
    expect(grant.status).toBe("active");
    const selectable = (await listComputeViewportSessions(ownerId)).find((entry) => entry["sessionId"] === session.sessionId);
    expect(selectable).toMatchObject({ sessionId: session.sessionId, viewportSelectable: true, activeComputerCandidate: true });
  });

  it("denies read-only control/input and cross-customer viewport access", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-security-1", provider);
    const { grant } = await createComputeViewportGrant(ownerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "readonly-client", expiresInSeconds: 60, idempotencyKey: "readonly-grant-1",
    }, { provider });
    await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    await expect(performComputeViewportInput(ownerId, grant.grantId, { type: "mouse", action: { kind: "move", x: 1, y: 1 } }, { provider })).rejects.toMatchObject({ code: "interactive_required" });
    await expect(arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "takeover", { provider })).rejects.toMatchObject({ code: "interactive_required" });
    await expect(createComputeViewportGrant(attackerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "attacker-client", expiresInSeconds: 60, idempotencyKey: "attacker-grant",
    }, { provider })).rejects.toMatchObject({ code: "not_found" });
    await expect(connectComputeViewportGrant(attackerId, grant.grantId, { provider })).rejects.toMatchObject({ code: "not_found" });
    await expect(getComputeViewportSessionState(attackerId, session.sessionId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("serializes concurrent grant creation idempotently", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-race-1", provider);
    const input = { mode: "read_only" as const, clientInstanceId: "race-client", expiresInSeconds: 60, idempotencyKey: "race-grant-1" };
    const results = await Promise.all([
      createComputeViewportGrant(ownerId, session.sessionId, input, { provider }),
      createComputeViewportGrant(ownerId, session.sessionId, input, { provider }),
    ]);
    expect(results.map((result) => result.grant.grantId)).toHaveLength(2);
    expect(new Set(results.map((result) => result.grant.grantId)).size).toBe(1);
    expect(results.filter((result) => !result.deduplicated)).toHaveLength(1);
    const rows = await db.select().from(computeViewportGrantsTable).where(and(eq(computeViewportGrantsTable.sessionDbId, session.id), eq(computeViewportGrantsTable.idempotencyKey, "race-grant-1")));
    expect(rows).toHaveLength(1);
  });

  it("arbitrates takeover, blocks ASH input, allows customer input, and returns control", async () => {
    const { provider, calls } = mockProvider();
    const session = await provisionedSession("viewport-control-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "control-grant-1");
    await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    const controlled = await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "takeover", { provider });
    expect(controlled.controlOwner).toBe("user");
    await expect(executeComputeAction(ownerId, session.sessionId, { kind: "screenshot_capture", input: {} }, { provider })).rejects.toMatchObject({ code: "control_not_held" });
    await performComputeViewportInput(ownerId, grant.grantId, { type: "mouse", action: { kind: "click", x: 10, y: 10, button: "left", clickCount: 1 } }, { provider });
    await performComputeViewportInput(ownerId, grant.grantId, { type: "keyboard", action: { kind: "type", text: "secret-password" } }, { provider });
    expect(calls.mouse).toBe(1);
    expect(calls.keyboard).toBe(1);
    const state = await getComputeViewportSessionState(ownerId, session.sessionId);
    const activityText = JSON.stringify(state.activity);
    expect(activityText).toContain("interactive_input_performed");
    expect(activityText).not.toContain("secret-password");
    const computeActivityText = JSON.stringify(state.computeActivity);
    expect(computeActivityText).toContain("keyboard_control");
    expect(computeActivityText).toContain("mouse_control");
    expect(computeActivityText).not.toContain("secret-password");
    const returned = await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "return_control", { provider });
    expect(returned.controlOwner).toBe("ash");
    await executeComputeAction(ownerId, session.sessionId, { kind: "screenshot_capture", input: {} }, { provider });
    expect(calls.screenshot).toBe(1);
  });

  it("serializes simultaneous customer inputs through the existing control engine", async () => {
    const { provider, calls } = mockProvider({ inputDelayMs: 30 });
    const session = await provisionedSession("viewport-input-race-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "input-race-grant-1");
    await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "takeover", { provider });
    const results = await Promise.allSettled([
      performComputeViewportInput(ownerId, grant.grantId, { type: "mouse", action: { kind: "move", x: 1, y: 1 } }, { provider }),
      performComputeViewportInput(ownerId, grant.grantId, { type: "keyboard", action: { kind: "key", key: "Enter" } }, { provider }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(calls.mouse + calls.keyboard).toBe(1);
  });

  it("pauses new control input without terminating the session and resumes explicitly", async () => {
    const { provider, calls } = mockProvider();
    const session = await provisionedSession("viewport-pause-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "pause-grant-1");
    await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    const paused = await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "pause", { provider });
    expect(paused.viewportState).toBe("paused");
    await expect(executeComputeAction(ownerId, session.sessionId, { kind: "screenshot_capture", input: {} }, { provider })).rejects.toMatchObject({ code: "viewport_control_inactive" });
    await expect(arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "takeover", { provider })).rejects.toMatchObject({ code: "control_conflict" });
    const resumed = await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "resume", { provider });
    expect(resumed.viewportState).toBe("active");
    await executeComputeAction(ownerId, session.sessionId, { kind: "screenshot_capture", input: {} }, { provider });
    expect(calls.screenshot).toBe(1);
    const [persisted] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(persisted!.terminatedAt).toBeNull();
  });

  it("sensitive authentication protection blocks ASH observation/control while preserving customer handoff input", async () => {
    const { provider, calls } = mockProvider();
    const session = await provisionedSession("viewport-sensitive-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "sensitive-grant-1");
    const connection = await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    const protectedSession = await setComputeViewportSensitiveAuthProtection(ownerId, session.sessionId, grant.grantId, true, { provider });
    expect(protectedSession.sensitiveAuthProtected).toBe(true);
    await expect(validateComputeViewportConnectionTicket(grant.grantId, connection.connectionTicket, { provider })).resolves.toBe(false);
    await expect(connectComputeViewportGrant(ownerId, grant.grantId, { provider })).rejects.toMatchObject({ code: "sensitive_auth_protected" });
    await expect(executeComputeAction(ownerId, session.sessionId, { kind: "screenshot_capture", input: {} }, { provider })).rejects.toMatchObject({ code: "sensitive_auth_protected" });
    await expect(createComputeViewportGrant(ownerId, session.sessionId, {
      mode: "read_only", clientInstanceId: "blocked-client", expiresInSeconds: 60, idempotencyKey: "blocked-sensitive-grant",
    }, { provider })).rejects.toMatchObject({ code: "sensitive_auth_protected" });
    await expect(setComputeViewportSensitiveAuthProtection(ownerId, session.sessionId, grant.grantId, false, { provider })).rejects.toMatchObject({ code: "customer_control_required" });
    await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "takeover", { provider });
    await performComputeViewportInput(ownerId, grant.grantId, { type: "keyboard", action: { kind: "type", text: "credential-entry" } }, { provider });
    expect(calls.keyboard).toBe(1);
    const unprotected = await setComputeViewportSensitiveAuthProtection(ownerId, session.sessionId, grant.grantId, false, { provider });
    expect(unprotected.sensitiveAuthProtected).toBe(false);
    await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "return_control", { provider });
    await executeComputeAction(ownerId, session.sessionId, { kind: "screenshot_capture", input: {} }, { provider });
    expect(calls.screenshot).toBe(1);
  });

  it("emergency stop revokes viewport access and terminates the provider computer", async () => {
    const { provider, calls } = mockProvider();
    const session = await provisionedSession("viewport-emergency-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "emergency-grant-1");
    const connection = await connectComputeViewportGrant(ownerId, grant.grantId, { provider });
    const stopped = await arbitrateComputeViewportControl(ownerId, session.sessionId, grant.grantId, "emergency_stop", { provider });
    expect(stopped.state).toBe("terminated");
    expect(calls.terminate).toBe(1);
    const [updatedGrant] = await db.select().from(computeViewportGrantsTable).where(eq(computeViewportGrantsTable.id, grant.id));
    expect(updatedGrant!.status).toBe("revoked");
    expect(updatedGrant!.encryptedStreamAuthMaterial).toBeNull();
    await expect(validateComputeViewportConnectionTicket(grant.grantId, connection.connectionTicket, { provider })).resolves.toBe(false);
    const [updatedSession] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
    expect(updatedSession!.viewportState).toBe("emergency_stopped");
  });

  it("creates truthful authorized recording references without fabricating recording or replay", async () => {
    const { provider } = mockProvider();
    const session = await provisionedSession("viewport-recording-1", provider);
    const { grant } = await interactiveGrant(session.sessionId, provider, "recording-grant-1");
    await expect(requestComputeViewportRecording(ownerId, session.sessionId, grant.grantId, { consentConfirmed: false }, { provider })).rejects.toMatchObject({ code: "consent_required" });
    const recording = await requestComputeViewportRecording(ownerId, session.sessionId, grant.grantId, { consentConfirmed: true, reason: "owner requested audit reference" }, { provider });
    expect(recording.status).toBe("provider_unsupported");
    expect(recording.artifactReference).toBeNull();
    expect(recording.failureReason).toContain("no recording was started or fabricated");
    const state = await getComputeViewportSessionState(ownerId, session.sessionId);
    const recordings = state.recordings as Array<Record<string, unknown>>;
    expect(recordings[0]).toMatchObject({ status: "provider_unsupported", replayAvailable: false });
  });
});
