import { businessesTable, clientWorkspacesTable, db, systemInstancesTable, userCredentialsTable } from "@workspace/db";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { createPendingApproval } from "./approvals";
import { decide, toolActionKind, type Decision } from "./ash-control/policy";
import type { ExecResult } from "./connectors/base";
import { getConnector } from "./connectors/registry";
import { decrypt } from "./crypto";
import { createHmac } from "node:crypto";
import { executeContractOperation, rejectBeforeProviderCall, validateContractInput } from "./provider-gateway/execution";
import { getProviderOperationContract } from "./provider-gateway/contracts";

export type ConnectorScope = {
  userId: number;
  systemInstanceId: number | null;
  businessId: number | null;
  workspaceId: number | null;
  businessActive: boolean;
};

type ConnectorActionResult = ExecResult & {
  connectorId: string;
  connectorName: string;
  action: string;
  latencyMs: number;
  status?: "not_allowed" | "awaiting_approval";
  approvalId?: number;
};

export async function connectorScope(userId: number, systemInstanceId: number | null, client: Pick<typeof db, "select"> = db): Promise<ConnectorScope | null> {
  if (systemInstanceId === null) {
    return { userId, systemInstanceId, businessId: null, workspaceId: null, businessActive: true };
  }
  const [system] = await client.select({ workspaceId: systemInstancesTable.clientWorkspaceId })
    .from(systemInstancesTable)
    .where(and(eq(systemInstancesTable.id, systemInstanceId), eq(systemInstancesTable.userId, userId)));
  if (!system) return null;
  const businesses = await client.select({ id: businessesTable.id, status: businessesTable.status })
    .from(businessesTable)
    .where(and(eq(businessesTable.systemInstanceId, systemInstanceId), eq(businessesTable.ownerId, userId)))
    .limit(2);
  // A system linked to multiple businesses has no unambiguous owner policy.
  if (businesses.length > 1) return null;
  const [business] = businesses;
  return {
    userId, systemInstanceId, workspaceId: system.workspaceId, businessId: business?.id ?? null,
    businessActive: !business || business.status === "active",
  };
}

export async function businessConnectorScope(userId: number, businessId: number | null, client: Pick<typeof db, "select"> = db): Promise<ConnectorScope | null> {
  if (businessId === null) return connectorScope(userId, null, client);
  const [business] = await client.select({
    systemId: businessesTable.systemInstanceId, workspaceId: businessesTable.clientWorkspaceId, status: businessesTable.status,
  })
    .from(businessesTable).where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId)));
  if (!business) return null;
  const scope = await connectorScope(userId, business.systemId, client);
  if (!scope || (business.systemId != null && scope.businessId !== businessId)) return null;
  if (business.systemId != null && business.workspaceId != null && business.workspaceId !== scope.workspaceId) return null;
  const workspaceId = business.workspaceId ?? scope.workspaceId;
  if (workspaceId != null) {
    const [workspace] = await client.select({ id: clientWorkspacesTable.id }).from(clientWorkspacesTable)
      .where(and(eq(clientWorkspacesTable.id, workspaceId), eq(clientWorkspacesTable.agencyUserId, userId)));
    if (!workspace) return null;
  }
  return { ...scope, businessId, workspaceId, businessActive: business.status === "active" && scope.businessActive };
}

export async function decideConnectorAction(scope: ConnectorScope, interactive = true, kind: Parameters<typeof decide>[0]["kind"] = toolActionKind("connector_action")): Promise<Decision> {
  if (!scope.businessActive) return { decision: "block", reason: "The linked business is paused or archived." };
  if (kind === "read") return decide({ userId: scope.userId, businessId: scope.businessId, kind, interactive });
  const connectedServiceDecision = await decide({ userId: scope.userId, businessId: scope.businessId, kind: "connect_service", interactive });
  if (connectedServiceDecision.decision !== "allow" || kind === "connect_service") return connectedServiceDecision;
  return decide({ userId: scope.userId, businessId: scope.businessId, kind, interactive });
}

export async function loadConnectorCredentials(scope: ConnectorScope, keys?: string[]): Promise<Record<string, string>> {
  const shared = isNull(userCredentialsTable.systemInstanceId);
  const rows = await db.select({
    credentialKey: userCredentialsTable.credentialKey,
    encryptedValue: userCredentialsTable.encryptedValue,
    status: userCredentialsTable.status,
    expiresAt: userCredentialsTable.expiresAt,
  }).from(userCredentialsTable).where(and(
    eq(userCredentialsTable.userId, scope.userId),
    scope.workspaceId === null
      ? isNull(userCredentialsTable.clientWorkspaceId)
      : eq(userCredentialsTable.clientWorkspaceId, scope.workspaceId),
    scope.systemInstanceId === null ? shared : or(shared, eq(userCredentialsTable.systemInstanceId, scope.systemInstanceId)),
    keys === undefined ? undefined : inArray(userCredentialsTable.credentialKey, keys),
  )).orderBy(sql`${userCredentialsTable.systemInstanceId} asc nulls first`, asc(userCredentialsTable.id));

  const creds: Record<string, string> = Object.create(null);
  const now = new Date();
  // A saved system key overrides a shared key even when the system key was disconnected.
  for (const row of rows) {
    delete creds[row.credentialKey];
    if (row.status !== "connected" || (row.expiresAt && row.expiresAt <= now)) continue;
    try { creds[row.credentialKey] = decrypt(row.encryptedValue); } catch { /* treat malformed credentials as missing */ }
  }
  return creds;
}

export function connectorCredentialFingerprint(scope: ConnectorScope, creds: Record<string, string>): string {
  return createHmac("sha256", process.env["SESSION_SECRET"]!)
    .update(JSON.stringify([scope.userId, scope.businessId, scope.systemInstanceId, scope.workspaceId,
      Object.entries(creds).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");
}

export async function runConnectorAction(scope: ConnectorScope, connectorId: string, action: string, params: Record<string, unknown>, approved = false, expectedCredentialFingerprint?: string, interactive = true): Promise<ConnectorActionResult> {
  const metadata = getConnector(connectorId)?.describe();
  const base = { connectorId, connectorName: metadata?.displayName ?? connectorId, action, latencyMs: 0 };
  if (!metadata?.available || !metadata.actions.includes(action) || metadata.actionMeta[action] !== "automated") {
    const error = "This service action is unavailable for automated execution.";
    const contract = getProviderOperationContract(connectorId, action);
    return { ...base, ...(await rejectBeforeProviderCall(scope, contract, connectorId, action, error)) };
  }
  const proposalCreds = await loadConnectorCredentials(scope);
  const proposalConnector = getConnector(connectorId, proposalCreds);
  const credentialsValid = proposalConnector?.validateCredentials() === true;
  const contractForAuthority = getProviderOperationContract(connectorId, action);
  const authority = contractForAuthority?.authority === "unsupported" || contractForAuthority?.authority == null ? toolActionKind("connector_action") : contractForAuthority.authority;
  const control = await decideConnectorAction(scope, interactive, authority);
  if (control.decision === "block") return { ...base, ok: false, status: "not_allowed", error: control.reason };
  const { contract, validation } = validateContractInput(scope, connectorId, action, params);
  if (!contract) {
    return { ...base, ...(await rejectBeforeProviderCall(scope, null, connectorId, action, "This service action has no versioned provider contract.")) };
  }
  if (!validation) {
    return { ...base, ok: false, error: "This service action has no input validator." };
  }
  if (!validation.ok) {
    const rejection = await rejectBeforeProviderCall(scope, contract, connectorId, action, validation.error);
    return { ...base, ...rejection };
  }
  if (!credentialsValid) {
    return { ...base, ok: false, error: `${base.connectorName} is missing credentials. Check Connections.` };
  }
  const credentialFingerprint = connectorCredentialFingerprint(scope, proposalCreds);
  if (expectedCredentialFingerprint !== undefined && credentialFingerprint !== expectedCredentialFingerprint) {
    return { ...base, ok: false, error: "The connector credentials changed after approval. Request a new approval." };
  }
  if (control.decision === "approve" && !approved) {
    const approval = await createPendingApproval({
      businessId: scope.businessId,
      userId: scope.userId,
      category: "ashAction",
      riskLevel: "low",
      title: `Run ${action} on ${metadata.displayName}`,
      description: control.reason,
      payload: {
        action: "run_connector_action", connectorId, connectorAction: action, params,
        systemInstanceId: scope.systemInstanceId, workspaceId: scope.workspaceId, credentialFingerprint,
      },
    });
    return { ...base, ok: false, status: "awaiting_approval", approvalId: approval!.id, error: `Waiting for your approval in the Approvals inbox. ${control.reason}` };
  }
  const connector = getConnector(connectorId, proposalCreds)!;
  if (!connector.validateCredentials()) {
    return { ...base, ok: false, error: `${connector.displayName} is missing credentials. Check Connections.` };
  }
  const result = await executeContractOperation(scope, contract, (validatedParams) => connector.execute(action, connectorId === "openrouter" ? { ...validatedParams, userId: scope.userId, ...(scope.systemInstanceId != null ? { systemInstanceId: scope.systemInstanceId } : {}) } : validatedParams), validation.params);
  return { ...base, ...result };
}

/** Read-only connector actions reviewed for use in ASH chat and missions. */
export const SERVICE_READ_ACTIONS = {
  "shopify:getOrders": "Read a count of recent Shopify orders",
  "shopify:getProducts": "Read a sample of Shopify products",
  "youtube:getChannelInfo": "Read the connected YouTube channel details",
} as const;

export async function readConnectedService(userId: number, args: Record<string, unknown>) {
  const connectorId = String(args["connectorId"]);
  const action = String(args["action"]);
  if (!Object.hasOwn(SERVICE_READ_ACTIONS, `${connectorId}:${action}`)) {
    return { error: "This action is unavailable through the read-only connected-service tool." };
  }
  const businessId = typeof args["businessId"] === "number" ? args["businessId"] : null;
  const scope = await businessConnectorScope(userId, businessId);
  if (!scope?.businessActive) return { error: "The business is unavailable." };
  const keys = getConnector(connectorId, {})?.requiredCredentials ?? [];
  const connector = getConnector(connectorId, await loadConnectorCredentials(scope, [...keys]));
  if (!connector?.validateCredentials()) return { error: "The service is missing credentials. Check Connections." };
  const { contract, validation } = validateContractInput(scope, connectorId, action, {});
  if (!contract || !validation) return { error: "This action has no versioned provider contract." };
  if (!validation.ok) return { error: validation.error };
  const result = await executeContractOperation(scope, contract, (params) => connector.execute(action, params), validation.params);
  return result.ok ? { service: connector.displayName, action, data: result.data, contractVersion: result.contractVersion, attempts: result.attempts }
    : { error: `${connector.displayName} could not complete this read. Check the connection and provider permissions.` };
}
