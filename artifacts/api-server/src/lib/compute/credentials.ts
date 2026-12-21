import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  computeCredentialGrantsTable,
  computeSessionsTable,
  db,
  type ComputeCredentialGrant,
} from "@workspace/db";
import { businessConnectorScope, loadConnectorCredentials } from "../connector-actions";
import { executeComputeAction, newComputeActionId } from "./control";
import type { ComputeCommandRequest, ComputeProviderGateway } from "./contracts";
import { createComputeProvider } from "./provider-gateway";
import { ComputeSessionError, getComputeSessionForUser, recordComputeEvent } from "./sessions";
import { assertComputePermission } from "./security";

export const COMPUTE_CREDENTIAL_BROKER_VERSION = "nexus-compute-credential-broker/v1";
export const COMPUTE_CREDENTIAL_ENV_NAME = "SGG_COMPUTE_CREDENTIAL_SECRET";
const MAX_GRANT_SECONDS = 60 * 60;

function fail(statusCode: number, code: string, message: string): never {
  throw new ComputeSessionError(message, statusCode, code);
}

function publicGrant(grant: ComputeCredentialGrant, sessionId?: string): Record<string, unknown> {
  return {
    grantId: grant.grantId,
    sessionId,
    businessId: grant.businessId,
    workspaceId: grant.workspaceId,
    credentialKey: grant.credentialKey,
    status: grant.status === "active" && grant.expiresAt.getTime() <= Date.now() ? "expired" : grant.status,
    useCount: grant.useCount,
    expiresAt: grant.expiresAt,
    lastUsedAt: grant.lastUsedAt,
    revokedAt: grant.revokedAt,
    createdAt: grant.createdAt,
    encryptedCredentialValueIncluded: false,
    plaintextCredentialValueIncluded: false,
    fixedEnvironmentVariable: COMPUTE_CREDENTIAL_ENV_NAME,
    exactSessionBusinessWorkspaceBinding: true,
  };
}

async function requireGrantSession(userId: number, sessionId: string) {
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) fail(404, "not_found", "compute session not found");
  return session;
}

async function requireUsableCredential(userId: number, credentialKey: string, businessId: number | null): Promise<string> {
  const scope = await businessConnectorScope(userId, businessId);
  if (!scope) fail(409, "credential_scope_unavailable", "compute session business workspace or system scope is unavailable");
  const credentials = await loadConnectorCredentials(scope, [credentialKey]);
  const plaintext = credentials[credentialKey];
  if (!plaintext) fail(409, "credential_out_of_scope", "credential is not connected within the exact business workspace and system scope");
  return plaintext;
}

export async function createComputeCredentialGrant(userId: number, sessionId: string, input: {
  credentialKey: string;
  expiresInSeconds?: number;
  idempotencyKey: string;
}): Promise<{ grant: ComputeCredentialGrant; sessionId: string; deduplicated: boolean }> {
  const session = await requireGrantSession(userId, sessionId);
  await assertComputePermission(userId, "compute.credentials.use", { businessId: session.businessId, workspaceId: session.workspaceId });
  if (["terminated", "failed", "emergency_stopped"].includes(session.state)) fail(409, "session_terminal", "credential grants cannot be created for terminal compute sessions");
  await requireUsableCredential(userId, input.credentialKey, session.businessId);
  const expiresInSeconds = input.expiresInSeconds ?? 900;
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > MAX_GRANT_SECONDS) {
    fail(400, "invalid_grant_expiry", "credential grant expiry must be between 60 and 3600 seconds");
  }
  const values = {
    grantId: `ccg-${randomUUID()}`,
    userId,
    sessionDbId: session.id,
    businessId: session.businessId,
    workspaceId: session.workspaceId,
    credentialKey: input.credentialKey,
    status: "active",
    idempotencyKey: input.idempotencyKey,
    expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
    metadata: { contractVersion: COMPUTE_CREDENTIAL_BROKER_VERSION },
    updatedAt: new Date(),
  };
  const [inserted] = await db.insert(computeCredentialGrantsTable).values(values).onConflictDoNothing().returning();
  if (inserted) {
    await recordComputeEvent(session.id, "credential_grant_created", "Scoped compute credential grant created", {
      grantId: inserted.grantId,
      credentialKey: inserted.credentialKey,
      expiresAt: inserted.expiresAt.toISOString(),
    }, "user");
    return { grant: inserted, sessionId, deduplicated: false };
  }
  const [existing] = await db.select().from(computeCredentialGrantsTable)
    .where(and(
      eq(computeCredentialGrantsTable.sessionDbId, session.id),
      eq(computeCredentialGrantsTable.userId, userId),
      eq(computeCredentialGrantsTable.idempotencyKey, input.idempotencyKey),
    )).limit(1);
  if (!existing) fail(409, "credential_grant_conflict", "credential grant idempotency conflict");
  if (existing.credentialKey !== input.credentialKey) fail(409, "idempotency_conflict", "credential grant idempotency key was already used with a different credential");
  return { grant: existing, sessionId, deduplicated: true };
}

export async function listComputeCredentialGrants(userId: number, sessionId: string): Promise<Array<Record<string, unknown>>> {
  const session = await requireGrantSession(userId, sessionId);
  const rows = await db.select().from(computeCredentialGrantsTable)
    .where(and(eq(computeCredentialGrantsTable.sessionDbId, session.id), eq(computeCredentialGrantsTable.userId, userId)))
    .orderBy(desc(computeCredentialGrantsTable.createdAt))
    .limit(100);
  return rows.map((row) => publicGrant(row, sessionId));
}

async function requireActiveGrant(userId: number, grantId: string): Promise<ComputeCredentialGrant> {
  const [grant] = await db.select().from(computeCredentialGrantsTable)
    .where(and(eq(computeCredentialGrantsTable.grantId, grantId), eq(computeCredentialGrantsTable.userId, userId)))
    .limit(1);
  if (!grant) fail(404, "not_found", "compute credential grant not found");
  if (grant.status !== "active") fail(409, "credential_grant_not_active", `credential grant is ${grant.status}`);
  if (grant.expiresAt.getTime() <= Date.now()) fail(403, "credential_grant_expired", "credential grant has expired");
  return grant;
}

export async function revokeComputeCredentialGrant(userId: number, grantId: string): Promise<Record<string, unknown>> {
  const grant = await requireActiveGrant(userId, grantId);
  const [updated] = await db.update(computeCredentialGrantsTable)
    .set({ status: "revoked", revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(computeCredentialGrantsTable.id, grant.id), eq(computeCredentialGrantsTable.status, "active")))
    .returning();
  if (!updated) fail(409, "credential_grant_conflict", "credential grant changed while revoking");
  await recordComputeEvent(grant.sessionDbId, "credential_grant_revoked", "Scoped compute credential grant revoked", { grantId }, "user");
  return publicGrant(updated);
}

export async function executeComputeCommandWithCredential(userId: number, grantId: string, input: {
  command: string;
  args?: string[];
  cwd?: string;
  timeoutMs: number;
  captureOutput?: boolean;
  actionId?: string;
}, deps: { provider?: ComputeProviderGateway } = {}): Promise<unknown> {
  const grant = await requireActiveGrant(userId, grantId);
  const [session] = await db.select().from(computeSessionsTable)
    .where(eq(computeSessionsTable.id, grant.sessionDbId))
    .limit(1);
  if (!session) fail(404, "not_found", "compute session for credential grant not found");
  if (session.userId !== userId) fail(403, "forbidden", "credential grant does not belong to this customer");
  await assertComputePermission(userId, "compute.credentials.use", { businessId: session.businessId, workspaceId: session.workspaceId });
  if (grant.businessId !== session.businessId || grant.workspaceId !== session.workspaceId) {
    fail(409, "credential_grant_scope_changed", "credential grant session business/workspace binding changed; create a new explicitly scoped grant");
  }
  const plaintext = await requireUsableCredential(userId, grant.credentialKey, session.businessId);
  const provider = deps.provider ?? createComputeProvider();
  const request: ComputeCommandRequest = {
    command: input.command,
    args: input.args,
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    captureOutput: input.captureOutput ?? true,
    env: { [COMPUTE_CREDENTIAL_ENV_NAME]: plaintext },
  };
  const actionId = input.actionId ?? newComputeActionId();
  const result = await executeComputeAction(userId, session.sessionId, {
    kind: "command_execute",
    input: request,
    actionId,
  }, { provider, actor: "ash", sensitiveValues: [plaintext] });
  await db.update(computeCredentialGrantsTable)
    .set({ useCount: sql`${computeCredentialGrantsTable.useCount} + 1`, lastUsedAt: new Date(), updatedAt: new Date() })
    .where(eq(computeCredentialGrantsTable.id, grant.id));
  await recordComputeEvent(session.id, "credential_command_executed", "Scoped credential-brokered command completed", {
    grantId,
    credentialKey: grant.credentialKey,
    actionId,
    fixedEnvironmentVariable: COMPUTE_CREDENTIAL_ENV_NAME,
  }, "system");
  return result;
}

export { publicGrant as sanitizeComputeCredentialGrant };
