/** Scoped compute credential broker contracts: exact session binding, no plaintext exposure, revocation and output redaction. */
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  businessWorkspaces,
  businessesTable,
  clientWorkspacesTable,
  computeCredentialGrantsTable,
  computeSessionActionsTable,
  computeSessionsTable,
  db,
  systemInstancesTable,
  userCredentialsTable,
  usersTable,
} from "@workspace/db";
import type {
  ComputeCommandRequest,
  ComputeProviderGateway,
  ComputeProviderReference,
  ComputeStatusReport,
} from "../lib/compute/contracts";
import { executeComputeCommandWithCredential } from "../lib/compute/credentials";
import { createComputeSessionIntent, provisionComputeSession } from "../lib/compute/sessions";
import { upsertComputeSecurityPolicy } from "../lib/compute/security";
import { encrypt } from "../lib/crypto";

const tag = `nxcred${Date.now()}`;
let sequence = 0;
function nextId(prefix: string): string {
  sequence += 1;
  return `${tag}-${prefix}-${sequence}`;
}

function auth(userId: number): { Authorization: string } {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
}

async function makeUser(): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `${nextId("user")}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  return user!.id;
}

function status(reference: ComputeProviderReference, providerState: string): ComputeStatusReport {
  return {
    reference: { ...reference, providerState },
    state: providerState === "ready" ? "ready" : providerState === "terminated" ? "terminated" : "recovery_required",
    reachable: providerState !== "terminated",
    providerObservedAt: new Date().toISOString(),
  };
}

function credentialProvider(secretStdout: string) {
  const executeCommand = vi.fn(async (_reference: ComputeProviderReference, request: ComputeCommandRequest) => ({
    exitCode: 0,
    stdout: secretStdout.replace("__SECRET__", request.env?.SGG_COMPUTE_CREDENTIAL_SECRET ?? ""),
    stderr: "",
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    timedOut: false,
  }));
  const provider: ComputeProviderGateway = {
    providerId: "credential-contract-provider",
    capabilities: async () => ({
      providerId: "credential-contract-provider",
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
    createComputer: async () => ({ providerId: "credential-contract-provider", providerComputerId: nextId("computer"), providerState: "created" }),
    startComputer: async (reference) => status(reference, "ready"),
    shutdownComputer: async (reference) => status(reference, "suspended"),
    terminateComputer: async (reference) => status(reference, "terminated"),
    suspendComputer: async (reference) => status(reference, "suspended"),
    resumeComputer: async (reference) => status(reference, "ready"),
    inspectComputer: async (reference) => status(reference, "ready"),
    configureResources: async (reference) => status(reference, "ready"),
    executeCommand,
    performFileOperation: async () => ({ existed: true }),
    captureScreenshot: async () => ({ imageBase64: "", mimeType: "image/png" as const, width: 1, height: 1, capturedAt: new Date().toISOString() }),
    performMouseAction: async () => undefined,
    performKeyboardAction: async () => undefined,
    createDesktopStream: async (_reference, options) => ({
      streamId: nextId("stream"),
      protocol: "contract-test",
      url: "https://stream.example.invalid",
      expiresAt: new Date(Date.now() + options.expiresInSeconds * 1000).toISOString(),
      readOnly: options.readOnly,
      controlArbitrationRequired: true,
    }),
    retrieveUsage: async () => { throw new Error("usage unavailable"); },
    recoverSession: async (_intent, reference) => status(reference ?? { providerId: "credential-contract-provider", providerComputerId: "computer-1", providerState: "ready" }, "ready"),
    preserveState: async () => ({ preservationId: "preserve-1", providerState: "paused", artifactReferences: [], createdAt: new Date().toISOString() }),
  };
  return { provider, executeCommand };
}

async function fixture(enableCredentialPermission = true) {
  const userId = await makeUser();
  const attackerId = await makeUser();
  const credentialKey = nextId("credential");
  const plaintext = `credential-secret-${nextId("value")}`;
  await db.insert(userCredentialsTable).values({
    userId,
    credentialKey,
    encryptedValue: encrypt(plaintext),
    status: "connected",
    connectedAt: new Date(),
  });
  if (enableCredentialPermission) await upsertComputeSecurityPolicy(userId, { computePermissions: { "compute.credentials.use": true } });
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: "credential fixture", businessType: "saas" }).returning({ id: businessesTable.id });
  const [workspace] = await db.insert(businessWorkspaces).values({ userId, businessId: business!.id, workspaceName: "credential workspace", workspaceType: "business" }).returning({ id: businessWorkspaces.id });
  return { userId, attackerId, credentialKey, plaintext, businessId: business!.id, workspaceId: workspace!.id };
}

async function createIntent(userId: number, businessId: number, workspaceId: number | null, key: string) {
  const created = await createComputeSessionIntent(userId, {
    businessId,
    workspaceId,
    profileKey: "standard_business_operations",
    idempotencyKey: `${tag}-${key}`,
    maximumAuthorizedCostMicros: "1000000",
    shutdownAllowanceMicros: "100000",
  });
  return created.session;
}

describe.sequential("NEXUS scoped compute credential synchronization", () => {
  it("creates exact session/business/workspace-bound grants idempotently without exposing secret material", async () => {
    const f = await fixture();
    const session = await createIntent(f.userId, f.businessId, f.workspaceId, "grant");
    const payload = { credentialKey: f.credentialKey, expiresInSeconds: 600, idempotencyKey: nextId("grant-idem") };
    const created = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.userId)).send(payload);
    expect(created.status).toBe(201);
    expect(created.body.grant).toMatchObject({
      credentialKey: f.credentialKey,
      businessId: f.businessId,
      workspaceId: f.workspaceId,
      status: "active",
      useCount: 0,
      encryptedCredentialValueIncluded: false,
      plaintextCredentialValueIncluded: false,
      fixedEnvironmentVariable: "SGG_COMPUTE_CREDENTIAL_SECRET",
      exactSessionBusinessWorkspaceBinding: true,
    });
    expect(JSON.stringify(created.body)).not.toContain(f.plaintext);
    const duplicate = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.userId)).send(payload);
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.deduplicated).toBe(true);
    expect(duplicate.body.grant.grantId).toBe(created.body.grant.grantId);
    const listed = await request(app).get(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.userId));
    expect(listed.status).toBe(200);
    expect(listed.body.grants).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(f.plaintext);
    expect(JSON.stringify(listed.body)).not.toContain("encryptedValue");
    const attacker = await request(app).get(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.attackerId));
    expect(attacker.status).toBe(404);
  });


  it("denies credential grants while the granular compute.credentials.use permission remains disabled by default", async () => {
    const f = await fixture(false);
    const session = await createIntent(f.userId, f.businessId, f.workspaceId, "denied");
    const response = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.userId)).send({
      credentialKey: f.credentialKey,
      expiresInSeconds: 600,
      idempotencyKey: nextId("denied-grant"),
    });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("compute_permission_denied");
    expect(JSON.stringify(response.body)).not.toContain(f.plaintext);
  });

  it("injects credentials only through a fixed server-controlled environment variable and redacts exact leaked output", async () => {
    const f = await fixture();
    const session = await createIntent(f.userId, f.businessId, f.workspaceId, "execute");
    const { provider, executeCommand } = credentialProvider("token=__SECRET__ end");
    const provisioned = await provisionComputeSession(f.userId, session.sessionId, {
      provider,
      financialAuthorizer: async () => ({ authorized: true, reason: "contract test authorization", expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
    });
    expect(provisioned.state).toBe("ready");
    const created = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.userId)).send({
      credentialKey: f.credentialKey,
      expiresInSeconds: 600,
      idempotencyKey: nextId("execute-grant"),
    });
    expect(created.status).toBe(201);
    const grantId = created.body.grant.grantId as string;
    const result = await executeComputeCommandWithCredential(f.userId, grantId, {
      command: "sh",
      args: ["-c", "printf token=$SGG_COMPUTE_CREDENTIAL_SECRET"],
      timeoutMs: 5000,
      captureOutput: true,
      actionId: nextId("credential-action"),
    }, { provider }) as { stdout?: string };
    expect(executeCommand).toHaveBeenCalledTimes(1);
    const providerRequest = executeCommand.mock.calls[0]![1];
    expect(providerRequest.env).toEqual({ SGG_COMPUTE_CREDENTIAL_SECRET: f.plaintext });
    expect(result.stdout).toBe("token=[redacted] end");
    expect(JSON.stringify(result)).not.toContain(f.plaintext);
    const [grant] = await db.select().from(computeCredentialGrantsTable).where(eq(computeCredentialGrantsTable.grantId, grantId));
    expect(grant?.useCount).toBe(1);
    const allActions = await db.select().from(computeSessionActionsTable).where(eq(computeSessionActionsTable.sessionDbId, grant!.sessionDbId));
    expect(allActions).toHaveLength(1);
    expect(JSON.stringify(allActions[0])).not.toContain(f.plaintext);
    expect(JSON.stringify(allActions[0]?.result)).toContain("[redacted]");
    const revoked = await request(app).post(`/api/compute/credential-grants/${grantId}/revoke`).set(auth(f.userId)).send({});
    expect(revoked.status).toBe(200);
    expect(revoked.body.grant.status).toBe("revoked");
    await expect(executeComputeCommandWithCredential(f.userId, grantId, { command: "echo", timeoutMs: 1000 }, { provider })).rejects.toMatchObject({ code: "credential_grant_not_active" });
  });


  it("enforces the connector credential workspace and system scope instead of accepting same-user keys globally", async () => {
    const userId = await makeUser();
    await upsertComputeSecurityPolicy(userId, { computePermissions: { "compute.credentials.use": true } });
    const [clientWorkspace] = await db.insert(clientWorkspacesTable).values({
      agencyUserId: userId,
      name: nextId("client-workspace"),
      portalToken: nextId("portal"),
    }).returning({ id: clientWorkspacesTable.id });
    const [system] = await db.insert(systemInstancesTable).values({
      userId,
      name: nextId("system"),
      clientWorkspaceId: clientWorkspace!.id,
    }).returning({ id: systemInstancesTable.id });
    const credentialKey = nextId("scoped-credential");
    const plaintext = `scoped-secret-${nextId("value")}`;
    await db.insert(userCredentialsTable).values({
      userId,
      credentialKey,
      encryptedValue: encrypt(plaintext),
      status: "connected",
      connectedAt: new Date(),
      clientWorkspaceId: clientWorkspace!.id,
      systemInstanceId: system!.id,
    });
    const [business] = await db.insert(businessesTable).values({ ownerId: userId, name: "scoped credential fixture", businessType: "saas" }).returning({ id: businessesTable.id });
    const [workspace] = await db.insert(businessWorkspaces).values({ userId, businessId: business!.id, workspaceName: "compute workspace", workspaceType: "business" }).returning({ id: businessWorkspaces.id });
    const session = await createIntent(userId, business!.id, workspace!.id, "scoped-credential");

    const denied = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(userId)).send({
      credentialKey,
      expiresInSeconds: 600,
      idempotencyKey: nextId("scoped-denied"),
    });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("credential_out_of_scope");
    expect(JSON.stringify(denied.body)).not.toContain(plaintext);

    await db.update(businessesTable).set({ systemInstanceId: system!.id, clientWorkspaceId: clientWorkspace!.id }).where(eq(businessesTable.id, business!.id));
    const allowed = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(userId)).send({
      credentialKey,
      expiresInSeconds: 600,
      idempotencyKey: nextId("scoped-allowed"),
    });
    expect(allowed.status).toBe(201);
    expect(JSON.stringify(allowed.body)).not.toContain(plaintext);
  });

  it("fails closed when a compute session workspace binding changes after credential grant issuance", async () => {
    const f = await fixture();
    const session = await createIntent(f.userId, f.businessId, null, "workspace-change");
    const created = await request(app).post(`/api/compute/sessions/${session.sessionId}/credential-grants`).set(auth(f.userId)).send({
      credentialKey: f.credentialKey,
      expiresInSeconds: 600,
      idempotencyKey: nextId("workspace-change-grant"),
    });
    expect(created.status).toBe(201);
    expect(created.body.grant.workspaceId).toBeNull();
    await db.update(computeSessionsTable).set({ workspaceId: f.workspaceId, updatedAt: new Date() }).where(eq(computeSessionsTable.sessionId, session.sessionId));
    const { provider } = credentialProvider("never executed");
    await expect(executeComputeCommandWithCredential(f.userId, created.body.grant.grantId, {
      command: "echo",
      timeoutMs: 1000,
    }, { provider })).rejects.toMatchObject({ code: "credential_grant_scope_changed" });
  });
});
