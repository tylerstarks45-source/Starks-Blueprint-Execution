import { and, desc, eq, inArray } from "drizzle-orm";
import {
  db,
  capabilityProviders,
  providerHealth,
  providerManifests,
  providerVersions,
  ueciosCapabilities,
} from "@workspace/db";
import { listConnectors, getConnector } from "../connectors/registry";
import { businessConnectorScope, connectorScope, loadConnectorCredentials } from "../connector-actions";
import { contractDirectory, PROVIDER_CONTRACT_VERSION, type ProviderOperationContract } from "./contracts";


const PLATFORM_ENV_REQUIREMENTS: Record<string, string[]> = {
  openrouter: ["OPENROUTER_API_KEY"],
  email: ["RESEND_API_KEY"],
};

function platformCredentialState(providerId: string, requiredCredentials: string[]): { state: "platform_configured" | "platform_missing"; configured: boolean } | null {
  const required = PLATFORM_ENV_REQUIREMENTS[providerId];
  if (!required?.length || requiredCredentials.length > 0) return null;
  const configured = required.every((name) => !!process.env[name]);
  return { state: configured ? "platform_configured" : "platform_missing", configured };
}

let directorySync: Promise<void> | null = null;

export function resetProviderDirectorySyncForTests(): void {
  directorySync = null;
}

export function syncConnectorProviderDirectory(): Promise<void> {
  directorySync ??= syncConnectorProviderDirectoryUncached().catch((err) => { directorySync = null; throw err; });
  return directorySync;
}

async function syncConnectorProviderDirectoryUncached(): Promise<void> {
  const directory = contractDirectory();
  for (const provider of directory.providers) {
    const providerId = `connector:${provider.id}`;
    const domains = [...new Set([provider.category])];
    await db.insert(capabilityProviders).values({
      providerId,
      name: provider.name,
      slug: `connector-${provider.id}`,
      domains,
      authMethods: [provider.authType],
      status: provider.available ? "active" : "unknown",
      existingConnector: true,
      connectorId: provider.id,
      isOfficiallySupported: true,
      capabilityCount: provider.operations.length,
      metadata: {
        contractVersion: PROVIDER_CONTRACT_VERSION,
        requiredCredentialKeys: provider.requiredCredentials,
        stubOnly: provider.stubOnly,
      },
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: capabilityProviders.providerId,
      set: {
        name: provider.name,
        slug: `connector-${provider.id}`,
        domains,
        authMethods: [provider.authType],
        status: provider.available ? "active" : "unknown",
        existingConnector: true,
        connectorId: provider.id,
        capabilityCount: provider.operations.length,
        metadata: {
          contractVersion: PROVIDER_CONTRACT_VERSION,
          requiredCredentialKeys: provider.requiredCredentials,
          stubOnly: provider.stubOnly,
        },
        updatedAt: new Date(),
      },
    });

    await db.update(providerManifests).set({ isActive: false, updatedAt: new Date() })
      .where(eq(providerManifests.providerId, providerId));
    await db.update(providerVersions).set({ isLatest: false })
      .where(eq(providerVersions.providerId, providerId));

    await db.insert(providerManifests).values({
      manifestId: `manifest:${provider.id}:${PROVIDER_CONTRACT_VERSION}`,
      providerId,
      version: PROVIDER_CONTRACT_VERSION,
      capabilities: provider.operations.map((operation) => ({
        id: operation.operationId,
        action: operation.action,
        kind: operation.operationKind,
        support: operation.support,
        authority: operation.authority,
        input: operation.input,
        output: operation.output,
        costProfile: operation.costProfile,
        rateLimit: operation.rateLimit,
      })),
      authRequirements: { type: provider.authType, credentialKeys: provider.requiredCredentials },
      rateLimits: { source: "platform_guardrail", note: "Per-operation fixed-window guardrails are enforced before provider calls; exact provider quotas remain provider evidence." },
      isActive: provider.available,
      metadata: { connectorId: provider.id, generatedFrom: "connector-registry" },
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: providerManifests.manifestId,
      set: {
        capabilities: provider.operations.map((operation) => ({
          id: operation.operationId,
          action: operation.action,
          kind: operation.operationKind,
          support: operation.support,
          authority: operation.authority,
          input: operation.input,
          output: operation.output,
          costProfile: operation.costProfile,
          rateLimit: operation.rateLimit,
        })),
        authRequirements: { type: provider.authType, credentialKeys: provider.requiredCredentials },
        isActive: provider.available,
        updatedAt: new Date(),
      },
    });

    await db.insert(providerVersions).values({
      versionId: `version:${provider.id}:${PROVIDER_CONTRACT_VERSION}`,
      providerId,
      version: PROVIDER_CONTRACT_VERSION,
      changeType: "minor",
      isSupported: true,
      isLatest: true,
      changeNotes: "Generated typed connector operation contract",
      metadata: { connectorId: provider.id },
    }).onConflictDoUpdate({
      target: providerVersions.versionId,
      set: { isSupported: true, isLatest: true, metadata: { connectorId: provider.id } },
    });

    for (const operation of provider.operations) {
      await db.insert(ueciosCapabilities).values({
        capabilityId: operation.operationId,
        providerId,
        domainSlug: provider.category,
        name: `${provider.name}: ${operation.action}`,
        description: `${operation.operationKind} operation governed by typed contract ${operation.version}`,
        capabilityType: operation.operationKind === "read" ? "read" : "execute",
        status: operation.support === "automated" ? "available" : operation.support,
        existingAction: operation.action,
        isRegistered: true,
        metadata: {
          contractVersion: operation.version,
          support: operation.support,
          authority: operation.authority,
          input: operation.input,
          output: operation.output,
          costProfile: operation.costProfile,
          rateLimit: operation.rateLimit,
          evidence: operation.evidence,
        },
      }).onConflictDoUpdate({
        target: ueciosCapabilities.capabilityId,
        set: {
          domainSlug: provider.category,
          name: `${provider.name}: ${operation.action}`,
          description: `${operation.operationKind} operation governed by typed contract ${operation.version}`,
          capabilityType: operation.operationKind === "read" ? "read" : "execute",
          status: operation.support === "automated" ? "available" : operation.support,
          existingAction: operation.action,
          isRegistered: true,
          metadata: {
            contractVersion: operation.version,
            support: operation.support,
            authority: operation.authority,
            input: operation.input,
            output: operation.output,
            costProfile: operation.costProfile,
            rateLimit: operation.rateLimit,
            evidence: operation.evidence,
          },
        },
      });
    }
  }
}

function operationReadiness(operation: ProviderOperationContract, connected: boolean, latestHealth: { healthStatus: string; checkedAt: Date | null } | undefined, businessActive: boolean) {
  const credentialState = connected ? "configured" : "missing";
  const supportState = operation.support === "automated" ? "automated" : operation.support;
  const healthState = latestHealth?.healthStatus ?? "unknown";
  const executable = businessActive && operation.support === "automated" && connected && healthState !== "unavailable";
  return {
    credentialState,
    supportState,
    healthState,
    executable,
    readiness: !businessActive ? "paused" : operation.support !== "automated" ? "unsupported" : !connected ? "connect" : healthState === "unknown" ? "unverified" : healthState === "healthy" ? "ready" : "degraded",
    lastHealthCheckAt: latestHealth?.checkedAt?.toISOString() ?? null,
  };
}

export async function buildProviderDirectoryForUser(userId: number, scopeOptions: { systemInstanceId?: number | null; businessId?: number | null } = {}) {
  await syncConnectorProviderDirectory();
  const directory = contractDirectory();
  if (scopeOptions.systemInstanceId != null && scopeOptions.businessId != null) throw new Error("Choose either systemInstanceId or businessId, not both");
  const scope = scopeOptions.businessId != null
    ? await businessConnectorScope(userId, scopeOptions.businessId)
    : await connectorScope(userId, scopeOptions.systemInstanceId ?? null);
  if (!scope) throw new Error("Provider scope not found");
  const credentials = await loadConnectorCredentials(scope);
  const providerIds = directory.providers.map((provider) => `connector:${provider.id}`);
  const healthRows = providerIds.length ? await db.select({
    providerId: providerHealth.providerId,
    healthStatus: providerHealth.healthStatus,
    checkedAt: providerHealth.checkedAt,
    metadata: providerHealth.metadata,
  }).from(providerHealth)
    .where(and(eq(providerHealth.userId, userId), inArray(providerHealth.providerId, providerIds)))
    .orderBy(desc(providerHealth.checkedAt))
    .limit(1000) : [];
  const scopeMatches = (row: { metadata?: unknown }) => {
    const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {};
    const rowScope = metadata["scope"] && typeof metadata["scope"] === "object" ? metadata["scope"] as Record<string, unknown> : {};
    if (scope.systemInstanceId == null && scope.businessId == null) {
      return rowScope["systemInstanceId"] == null && rowScope["businessId"] == null;
    }
    if (scope.systemInstanceId != null) return rowScope["systemInstanceId"] === scope.systemInstanceId;
    return rowScope["businessId"] === scope.businessId;
  };
  const latest = new Map<string, { healthStatus: string; checkedAt: Date | null }>();
  for (const row of healthRows) {
    if (row.providerId && scopeMatches(row) && !latest.has(row.providerId)) latest.set(row.providerId, { healthStatus: row.healthStatus, checkedAt: row.checkedAt });
  }
  return {
    ...directory,
    generatedAt: new Date().toISOString(),
    scope: { businessId: scope.businessId, systemInstanceId: scope.systemInstanceId, workspaceId: scope.workspaceId, businessActive: scope.businessActive },
    providers: directory.providers.map((provider) => {
      const connector = getConnector(provider.id, credentials);
      const platform = platformCredentialState(provider.id, provider.requiredCredentials);
      const connected = platform?.configured ?? connector?.validateCredentials() === true;
      return {
        ...provider,
        connection: {
          state: platform?.state ?? (connected ? "configured" : "missing"),
          requiredCredentials: provider.requiredCredentials,
        },
        operations: provider.operations.map((operation) => ({
          ...operation,
          readiness: operationReadiness(operation, connected, latest.get(`connector:${provider.id}`), scope.businessActive),
        })),
      };
    }),
  };
}
