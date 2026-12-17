// Universal Connections composition layer. This does not replace the connector
// registry, provider gateway, credential vault, Connections Hub metadata or the
// custom integration engine; it binds those existing systems into one scoped
// ownership, lifecycle, monitoring and adapter-management contract.
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  businessProjects,
  capabilityProviders,
  customIntegrationsTable,
  db,
  providerAudits,
  providerConnections,
  providerCredentials,
  providerDiagnostics,
  providerEvents,
  providerHealth,
  providerLifecycle,
  providerPermissions,
  providerVersions,
  ueciosCapabilities,
  userCredentialsTable,
  type CustomIntegration,
} from "@workspace/db";
import { businessConnectorScope, loadConnectorCredentials, runConnectorAction } from "../connector-actions";
import { publicFetch } from "../connectors/public-https";
import { getConnector, isKnownConnector } from "../connectors/registry";
import { syncConnectorProviderDirectory } from "../provider-gateway/directory";
import { userOwnsBusiness } from "../tenant-access";
import {
  defineIntegration,
  generateIntegrationFromDocumentation,
  listIntegrationVersions,
  rollbackIntegration,
  revokeIntegration,
  integrationExecutionFingerprint,
  runIntegrationAction,
  setIntegrationStatus,
  testIntegration,
} from "../custom-integrations";

export const UNIVERSAL_CONNECTIONS_CONTRACT_VERSION = "universal-connections/v1";
export const UNIVERSAL_CONNECTION_SCOPE_TYPES = ["account", "business", "shared", "project", "device", "unassigned"] as const;
export const UNIVERSAL_CONNECTION_METHODS = ["manual", "ash_assisted"] as const;
export const UNIVERSAL_CONNECTION_AUTH_METHODS = ["api_key", "oauth2", "access_token", "service_account", "webhook", "database", "basic", "certificate", "custom_provider", "none"] as const;
export const UNIVERSAL_INTEGRATION_LIFECYCLE = ["discover", "research", "compare", "evaluate", "authorize", "connect", "develop", "test", "register", "execute", "monitor", "maintain", "repair", "improve"] as const;
export const UNIVERSAL_INTEGRATION_TECHNOLOGIES = ["REST", "GraphQL", "WebSockets", "Webhooks", "OAuth", "API keys", "Access tokens", "SDKs", "MCP-compatible services", "Databases", "File services", "Authorized browser workflows", "Authorized desktop applications", "Local device services"] as const;

type ConnectionRow = typeof providerConnections.$inferSelect;
type ProviderRow = typeof capabilityProviders.$inferSelect;
type ScopeType = (typeof UNIVERSAL_CONNECTION_SCOPE_TYPES)[number];
type ConnectionMethod = (typeof UNIVERSAL_CONNECTION_METHODS)[number];

type Metadata = Record<string, unknown>;
type ErrorResult = { error: string; status: number; discovery?: Record<string, unknown> };

export interface PermissionInput {
  type: string;
  resourceType?: string | null;
  granted?: boolean;
}

export interface UniversalConnectionInput {
  providerId?: string;
  connectorId?: string;
  serviceName?: string;
  businessId?: number | null;
  sharedBusinessIds?: number[];
  projectId?: number | null;
  deviceId?: string | null;
  scopeType?: ScopeType;
  authMethod?: string;
  credentialKeys?: string[];
  permissions?: PermissionInput[];
  connectionMethod?: ConnectionMethod;
  metadata?: Metadata;
}


const SENSITIVE_METADATA_KEY = /(?:^|[_\-.])(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|client[_\-.]?secret|credential[_\-.]?value)(?:$|[_\-.])/i;

function sanitizeMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeMetadata);
  if (!value || typeof value !== "object") return value;
  const out: Metadata = {};
  for (const [key, item] of Object.entries(value as Metadata)) {
    if (SENSITIVE_METADATA_KEY.test(key)) continue;
    out[key] = sanitizeMetadata(item);
  }
  return out;
}

function metadataOf(row: Pick<ConnectionRow, "metadata"> | null | undefined): Metadata {
  const value = row?.metadata;
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function scopedBusinessIds(row: ConnectionRow): number[] {
  const fromMetadata = metadataOf(row)["sharedBusinessIds"];
  const ids = new Set<number>();
  if (typeof row.businessId === "number") ids.add(row.businessId);
  if (Array.isArray(fromMetadata)) for (const value of fromMetadata) if (Number.isInteger(value) && Number(value) > 0) ids.add(Number(value));
  const scopeIds = Array.isArray(row.scopeIds) ? row.scopeIds : [];
  for (const scope of scopeIds) {
    if (scope && typeof scope === "object" && (scope as Metadata)["type"] === "business" && Number.isInteger((scope as Metadata)["id"])) ids.add(Number((scope as Metadata)["id"]));
  }
  return [...ids];
}

function scopeTypeFor(row: ConnectionRow): ScopeType {
  const value = metadataOf(row)["scopeType"];
  return (UNIVERSAL_CONNECTION_SCOPE_TYPES as readonly string[]).includes(String(value)) ? value as ScopeType : row.businessId ? "business" : "unassigned";
}

function providerReference(input: Pick<UniversalConnectionInput, "providerId" | "connectorId" | "serviceName">): string {
  return String(input.providerId ?? input.connectorId ?? input.serviceName ?? "").trim();
}

function normalizeConnectorProviderId(reference: string): string {
  const clean = reference.trim();
  if (clean.startsWith("connector:")) return clean;
  return isKnownConnector(clean) ? `connector:${clean}` : clean;
}

async function recordLifecycle(userId: number, providerId: string, connectionId: string | null, stage: string, reason: string, triggeredBy: "system" | "user" | "admin" | "auto", metadata: Metadata = {}) {
  await db.insert(providerLifecycle).values({
    lifecycleId: `lc-${randomUUID()}`, providerId, connectionId, userId,
    lifecycleStage: stage, transitionReason: reason.slice(0, 500), triggeredBy, metadata,
  });
}

async function recordEvent(userId: number, providerId: string, connectionId: string | null, eventType: string, severity: "info" | "warning" | "critical", payload: Metadata = {}) {
  await db.insert(providerEvents).values({
    eventId: `evt-${randomUUID()}`, providerId, connectionId, userId, eventType, severity, payload,
  });
}

async function recordAudit(userId: number, providerId: string, connectionId: string | null, action: string, after: Metadata = {}, before: Metadata = {}) {
  await db.insert(providerAudits).values({
    auditId: `audit-${randomUUID()}`, providerId, connectionId, userId, actorId: userId,
    action, before, after,
  });
}

export async function resolveUniversalProvider(reference: string): Promise<ProviderRow | null> {
  const clean = reference.trim();
  if (!clean) return null;
  await syncConnectorProviderDirectory();
  const providerId = normalizeConnectorProviderId(clean);
  const [exact] = await db.select().from(capabilityProviders).where(eq(capabilityProviders.providerId, providerId)).limit(1);
  if (exact) return exact;
  const rows = await db.select().from(capabilityProviders)
    .where(sql`lower(${capabilityProviders.name}) = ${clean.toLowerCase()} or lower(${capabilityProviders.slug}) = ${clean.toLowerCase()} or lower(${capabilityProviders.providerId}) = ${clean.toLowerCase()}`)
    .limit(2);
  return rows[0] ?? null;
}


function searchTokens(text: string | undefined): string[] {
  const stop = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "service", "tool", "integration", "connect"]);
  return [...new Set(String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 3 && !stop.has(token)))].slice(0, 30);
}

function providerSearchText(provider: ProviderRow): string {
  return [provider.providerId, provider.name, provider.slug, JSON.stringify(provider.domains ?? []), JSON.stringify(provider.authMethods ?? []), JSON.stringify(provider.metadata ?? {})].join(" ").toLowerCase();
}

function providerMatchScore(provider: ProviderRow, tokens: string[], domain?: string, capability?: string): number {
  if (!tokens.length && !domain && !capability) return 1;
  const haystack = providerSearchText(provider);
  let score = 0;
  for (const token of tokens) if (haystack.includes(token)) score += provider.name.toLowerCase().includes(token) || provider.slug.toLowerCase().includes(token) ? 4 : 2;
  if (domain && JSON.stringify(provider.domains ?? []).toLowerCase().includes(domain.toLowerCase())) score += 5;
  if (capability && haystack.includes(capability.toLowerCase())) score += 5;
  return score;
}

function publicProvider(provider: ProviderRow) {
  return {
    providerId: provider.providerId,
    name: provider.name,
    slug: provider.slug,
    domains: provider.domains,
    authMethods: provider.authMethods,
    docsUrl: provider.docsUrl,
    baseUrl: provider.baseUrl,
    existingConnector: provider.existingConnector,
    connectorId: provider.connectorId,
    status: provider.status,
    capabilityCount: provider.capabilityCount,
    healthScore: provider.healthScore,
    metadata: sanitizeMetadata(provider.metadata ?? {}),
  };
}

export async function discoverUniversalIntegrationTools(userId: number, input: { objective?: string; domain?: string; capability?: string; limit?: number } = {}) {
  await syncConnectorProviderDirectory();
  const tokens = searchTokens(input.objective);
  const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 20) || 20));
  const [providers, customs, connections] = await Promise.all([
    db.select().from(capabilityProviders).limit(500),
    db.select().from(customIntegrationsTable).where(eq(customIntegrationsTable.userId, userId)).limit(200),
    db.select().from(providerConnections).where(eq(providerConnections.userId, userId)).limit(200),
  ]);
  const connectedByProvider = new Map(connections.map((row) => [row.providerId, row]));
  const candidates = providers.map((provider) => ({ provider, score: providerMatchScore(provider, tokens, input.domain, input.capability) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.provider.existingConnector) - Number(a.provider.existingConnector) || a.provider.name.localeCompare(b.provider.name))
    .slice(0, limit)
    .map(({ provider, score }) => ({
      ...publicProvider(provider),
      relevanceScore: score,
      lifecycleStage: "discover" as const,
      executableAdapterAvailable: Boolean(provider.existingConnector),
      connection: connectedByProvider.has(provider.providerId) ? { connectionId: connectedByProvider.get(provider.providerId)!.connectionId, status: connectedByProvider.get(provider.providerId)!.status, businessId: connectedByProvider.get(provider.providerId)!.businessId } : null,
      fakeConnector: false,
    }));
  const customAdapters = customs.filter((integration) => {
    if (!tokens.length && !input.capability) return false;
    const haystack = [integration.key, integration.name, integration.description, integration.capabilities.join(" ")].join(" ").toLowerCase();
    return tokens.some((token) => haystack.includes(token)) || Boolean(input.capability && integration.capabilities.some((capability) => capability.toLowerCase().includes(input.capability!.toLowerCase())));
  }).slice(0, limit).map((integration) => ({ id: integration.id, key: integration.key, name: integration.name, status: integration.status, version: integration.version, businessId: integration.businessId, capabilities: integration.capabilities, customProvider: true, fakeConnector: false }));
  return { lifecycleStage: "discover", objective: input.objective ?? null, candidates, customAdapters, count: candidates.length + customAdapters.length, unfamiliarProviderRequiresGeneration: candidates.length === 0 && customAdapters.length === 0, fakeConnectorsCreated: false };
}

export async function evaluateUniversalProvider(reference: string) {
  const provider = await resolveUniversalProvider(reference);
  if (!provider) return { error: "Provider is not in the verified catalog", status: 404, discovery: { status: "unfamiliar_provider", reference, adapterGenerationRequired: true, fakeConnectorCreated: false } };
  const [capabilities, versions] = await Promise.all([
    db.select().from(ueciosCapabilities).where(eq(ueciosCapabilities.providerId, provider.providerId)).limit(500),
    db.select().from(providerVersions).where(eq(providerVersions.providerId, provider.providerId)).orderBy(desc(providerVersions.createdAt)).limit(20),
  ]);
  const metadata = provider.metadata && typeof provider.metadata === "object" ? sanitizeMetadata(provider.metadata) as Metadata : {};
  return {
    lifecycleStage: "evaluate",
    provider: publicProvider(provider),
    capabilities: capabilities.map((capability) => ({ capabilityId: capability.capabilityId, name: capability.name, domainSlug: capability.domainSlug, type: capability.capabilityType, status: capability.status, existingAction: capability.existingAction, registered: capability.isRegistered })),
    operations: capabilities.map((capability) => capability.existingAction).filter(Boolean),
    authMethods: provider.authMethods,
    requiredCredentialKeys: asStringArray(metadata["requiredCredentialKeys"]),
    pricing: metadata["pricing"] ?? null,
    restrictions: metadata["restrictions"] ?? [],
    rateLimits: metadata["rateLimits"] ?? [],
    permissionModel: metadata["permissions"] ?? null,
    versions: versions.map((version) => ({ version: version.version, changeType: version.changeType, isSupported: version.isSupported, isLatest: version.isLatest, releaseDate: version.releaseDate })),
    evidence: { catalogBacked: true, docsUrl: provider.docsUrl, noFabricatedPricing: metadata["pricing"] == null },
  };
}

export async function compareUniversalProviders(references: string[]) {
  const unique = [...new Set(references.map((reference) => reference.trim()).filter(Boolean))].slice(0, 10);
  if (unique.length < 2) return { error: "At least two provider references are required", status: 400 };
  const evaluated = await Promise.all(unique.map((reference) => evaluateUniversalProvider(reference)));
  const rows = evaluated.map((result, index) => {
    if ("error" in result) return { reference: unique[index], error: result.error, unknown: true, score: 0 };
    const capabilityCount = result.capabilities.length;
    const executableCount = result.capabilities.filter((capability) => capability.existingAction).length;
    const score = capabilityCount * 3 + executableCount * 5 + (result.provider.existingConnector ? 25 : 0) + Math.round((result.provider.healthScore ?? 0) * 10) + (result.provider.docsUrl ? 5 : 0);
    return {
      reference: unique[index],
      provider: result.provider,
      capabilityCount,
      executableOperationCount: executableCount,
      authMethods: result.authMethods,
      restrictionCount: Array.isArray(result.restrictions) ? result.restrictions.length : 0,
      rateLimitEvidence: result.rateLimits,
      pricingEvidence: result.pricing,
      score,
      unknown: false,
    };
  }).sort((a, b) => b.score - a.score);
  return { lifecycleStage: "compare", compared: rows, recommendedReference: rows.find((row) => !row.unknown)?.reference ?? null, evidenceBasis: "verified catalog capabilities, existing executable adapters, health and documentation availability; unknown pricing is not fabricated" };
}

export async function researchUniversalProvider(reference: string | undefined, docsUrlInput?: string) {
  const provider = reference ? await resolveUniversalProvider(reference) : null;
  const docsUrl = String(docsUrlInput ?? provider?.docsUrl ?? "").trim();
  if (!docsUrl) return { error: "A public provider documentation URL is required", status: 400 };
  let text = "";
  let status = 0;
  try {
    const response = await publicFetch(docsUrl, {}, { maxResponseBytes: 64_000, timeoutMs: 10_000 });
    status = response.status;
    text = await response.text();
    if (!response.ok) return { error: `Documentation fetch failed with HTTP ${response.status}`, status: 502 };
  } catch (error) {
    return { error: error instanceof Error ? error.message.slice(0, 300) : "Documentation research failed", status: 400 };
  }
  const lower = text.toLowerCase();
  const pickSignals = (names: string[]) => names.filter((name) => lower.includes(name));
  return {
    lifecycleStage: "research",
    provider: provider ? publicProvider(provider) : null,
    documentation: {
      url: docsUrl,
      status,
      bytesRead: text.length,
      excerpt: text.replace(/\s+/g, " ").slice(0, 1000),
      authSignals: pickSignals(["oauth", "api key", "bearer", "access token", "service account", "webhook"]),
      rateLimitSignals: pickSignals(["rate limit", "throttle", "quota"]),
      pricingSignals: pickSignals(["pricing", "billing", "paid plan", "free tier"]),
      restrictionSignals: pickSignals(["permission", "scope", "approval", "terms", "policy"]),
    },
    nextLifecycleAction: provider ? "compare_or_evaluate_verified_catalog_provider" : "generate_documentation_grounded_adapter_after_authorization",
    fakeConnectorCreated: false,
  };
}

async function validateBusinessScope(userId: number, businessId: number | null | undefined, sharedBusinessIds: number[] = []): Promise<ErrorResult | null> {
  const ids = [...new Set([...(businessId ? [businessId] : []), ...sharedBusinessIds])];
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0 || !(await userOwnsBusiness(userId, id))) return { error: "Business not found", status: 404 };
  }
  return null;
}

async function validateProjectScope(userId: number, projectId: number | null | undefined, businessId: number | null | undefined): Promise<ErrorResult | null> {
  if (projectId == null) return null;
  if (!Number.isInteger(projectId) || projectId <= 0) return { error: "projectId must be a positive integer", status: 400 };
  const [project] = await db.select().from(businessProjects).where(and(eq(businessProjects.id, projectId), eq(businessProjects.userId, userId))).limit(1);
  if (!project) return { error: "Project not found", status: 404 };
  if (businessId != null && project.businessId != null && project.businessId !== businessId) return { error: "Project does not belong to the selected business", status: 409 };
  return null;
}


async function inferProjectBusinessScope(userId: number, input: UniversalConnectionInput): Promise<ErrorResult | null> {
  if (input.projectId == null || input.businessId != null) return null;
  if (!Number.isInteger(input.projectId) || input.projectId <= 0) return { error: "projectId must be a positive integer", status: 400 };
  const [project] = await db.select().from(businessProjects).where(and(eq(businessProjects.id, input.projectId), eq(businessProjects.userId, userId))).limit(1);
  if (!project) return { error: "Project not found", status: 404 };
  if (project.businessId != null) input.businessId = project.businessId;
  return null;
}

function deriveScopeType(input: UniversalConnectionInput): ScopeType {
  if (input.scopeType) return input.scopeType;
  if ((input.sharedBusinessIds?.length ?? 0) > 0) return "shared";
  if (input.projectId != null) return "project";
  if (input.deviceId) return "device";
  if (input.businessId != null) return "business";
  return "unassigned";
}

function validateScopeConsistency(input: UniversalConnectionInput, scopeType: ScopeType): ErrorResult | null {
  if (scopeType === "business" && input.businessId == null) return { error: "business scope requires businessId", status: 400 };
  if (scopeType === "shared" && (input.sharedBusinessIds?.length ?? 0) === 0 && input.businessId == null) return { error: "shared scope requires at least one business", status: 400 };
  if (scopeType === "project" && input.projectId == null) return { error: "project scope requires projectId", status: 400 };
  if (scopeType === "device" && !input.deviceId?.trim()) return { error: "device scope requires deviceId", status: 400 };
  if (scopeType === "business" && (input.sharedBusinessIds?.length ?? 0) > 0) return { error: "Use shared scope when authorizing multiple businesses", status: 400 };
  if (scopeType === "business" && (input.projectId != null || input.deviceId != null)) return { error: "Use project or device scope when projectId or deviceId is supplied", status: 400 };
  if (scopeType === "shared" && (input.projectId != null || input.deviceId != null)) return { error: "Shared business connections cannot also be project or device scoped", status: 400 };
  if (input.projectId != null && input.deviceId != null) return { error: "projectId and deviceId require separate connection scopes", status: 400 };
  if ((scopeType === "account" || scopeType === "unassigned") && (input.businessId != null || (input.sharedBusinessIds?.length ?? 0) > 0 || input.projectId != null || input.deviceId != null)) return { error: `${scopeType} scope cannot also have business, project or device scope`, status: 400 };
  return null;
}

function scopeIdsFor(input: UniversalConnectionInput): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const businesses = [...new Set([...(input.businessId ? [input.businessId] : []), ...(input.sharedBusinessIds ?? [])])];
  for (const id of businesses) out.push({ type: "business", id });
  if (input.projectId != null) out.push({ type: "project", id: input.projectId });
  if (input.deviceId) out.push({ type: "device", id: input.deviceId });
  return out;
}

async function credentialRows(userId: number, keys: string[], scope: { systemInstanceId: number | null; workspaceId: number | null } | null = null) {
  if (!keys.length) return [];
  const scoped = scope === null ? [] : [
    scope.workspaceId === null ? isNull(userCredentialsTable.clientWorkspaceId) : eq(userCredentialsTable.clientWorkspaceId, scope.workspaceId),
    scope.systemInstanceId === null ? isNull(userCredentialsTable.systemInstanceId) : or(isNull(userCredentialsTable.systemInstanceId), eq(userCredentialsTable.systemInstanceId, scope.systemInstanceId)),
  ];
  return db.select({
    credentialKey: userCredentialsTable.credentialKey,
    status: userCredentialsTable.status,
    expiresAt: userCredentialsTable.expiresAt,
    systemInstanceId: userCredentialsTable.systemInstanceId,
    clientWorkspaceId: userCredentialsTable.clientWorkspaceId,
  }).from(userCredentialsTable)
    .where(and(eq(userCredentialsTable.userId, userId), inArray(userCredentialsTable.credentialKey, keys), ...scoped))
    .orderBy(sql`${userCredentialsTable.systemInstanceId} asc nulls first`, asc(userCredentialsTable.id));
}

function credentialIsUsable(row: { status: string; expiresAt: Date | null } | undefined): boolean {
  return !!row && row.status === "connected" && (!row.expiresAt || row.expiresAt > new Date());
}

async function syncCredentialReferences(userId: number, connection: Pick<ConnectionRow, "connectionId" | "providerId">, keys: string[], credentialType = "api_key", scope: { systemInstanceId: number | null; workspaceId: number | null } | null = null) {
  const unique = [...new Set(keys.map((key) => key.trim()).filter((key) => /^[A-Za-z0-9_]{2,80}$/.test(key)))];
  const rows = await credentialRows(userId, unique, scope);
  const effective = new Map(rows.map((row) => [row.credentialKey, row] as const));
  for (const key of unique) {
    const usable = credentialIsUsable(effective.get(key));
    const existing = await db.select().from(providerCredentials)
      .where(and(eq(providerCredentials.connectionId, connection.connectionId), eq(providerCredentials.vaultRefKey, key), eq(providerCredentials.userId, userId))).limit(1);
    const values = {
      credentialType,
      status: usable ? "active" : "invalid",
      metadata: { referenceOnly: true, credentialValueStoredHere: false, updatedAt: new Date().toISOString() },
    };
    if (existing[0]) {
      await db.update(providerCredentials).set(values).where(eq(providerCredentials.id, existing[0]!.id));
    } else {
      await db.insert(providerCredentials).values({
        credentialId: `cred-${randomUUID()}`, connectionId: connection.connectionId, providerId: connection.providerId,
        userId, vaultRefKey: key, ...values,
      });
    }
  }
  return unique;
}

async function syncPermissions(userId: number, connection: Pick<ConnectionRow, "connectionId" | "providerId">, permissions: PermissionInput[] = []) {
  const clean = permissions.filter((permission) => typeof permission.type === "string" && permission.type.trim()).slice(0, 30);
  const existing = await db.select().from(providerPermissions)
    .where(and(eq(providerPermissions.connectionId, connection.connectionId), eq(providerPermissions.userId, userId)));
  for (const permission of clean) {
    const resourceType = permission.resourceType?.trim() || null;
    const match = existing.find((row) => row.permissionType === permission.type && (row.resourceType ?? null) === resourceType);
    const values = {
      isGranted: permission.granted !== false,
      grantedAt: permission.granted === false ? null : new Date(),
      revokedAt: permission.granted === false ? new Date() : null,
      metadata: { source: UNIVERSAL_CONNECTIONS_CONTRACT_VERSION, updatedAt: new Date().toISOString() },
    };
    if (match) await db.update(providerPermissions).set(values).where(eq(providerPermissions.id, match.id));
    else await db.insert(providerPermissions).values({
      permissionId: `perm-${randomUUID()}`, connectionId: connection.connectionId, providerId: connection.providerId,
      userId, permissionType: permission.type.trim(), resourceType, ...values,
    });
  }
  return clean;
}

export async function getUniversalConnection(userId: number, connectionRef: string): Promise<ConnectionRow | null> {
  const numeric = Number(connectionRef);
  const condition = Number.isInteger(numeric) && numeric > 0 ? eq(providerConnections.id, numeric) : eq(providerConnections.connectionId, connectionRef);
  const [row] = await db.select().from(providerConnections).where(and(condition, eq(providerConnections.userId, userId))).limit(1);
  return row ? { ...row, metadata: sanitizeMetadata(row.metadata ?? {}) as Metadata } : null;
}

export async function createUniversalConnection(userId: number, input: UniversalConnectionInput): Promise<{ connection: ConnectionRow; provider: ProviderRow; credentialKeys: string[]; permissions: PermissionInput[] } | ErrorResult> {
  const reference = providerReference(input);
  if (!reference) return { error: "providerId, connectorId or serviceName is required", status: 400 };
  const scopeType = deriveScopeType(input);
  const consistency = validateScopeConsistency(input, scopeType);
  if (consistency) return consistency;
  const projectInference = await inferProjectBusinessScope(userId, input);
  if (projectInference) return projectInference;
  const businessError = await validateBusinessScope(userId, input.businessId, input.sharedBusinessIds ?? []);
  if (businessError) return businessError;
  const projectError = await validateProjectScope(userId, input.projectId, input.businessId);
  if (projectError) return projectError;

  const provider = await resolveUniversalProvider(reference);
  if (!provider) {
    return {
      error: "Provider is not in the verified catalog. Use unfamiliar-provider adapter generation before connecting it.",
      status: 404,
      discovery: { status: "unfamiliar_provider", reference, adapterGenerationRequired: true, fakeConnectorCreated: false },
    };
  }

  const method = input.connectionMethod ?? "manual";
  const providerAuthMethods = asStringArray(provider.authMethods);
  const authMethod = input.authMethod ?? providerAuthMethods[0] ?? "api_key";
  if (providerAuthMethods.length > 0 && !providerAuthMethods.includes(authMethod)) return { error: `Provider supports ${providerAuthMethods.join(", ")} authentication, not ${authMethod}`, status: 400 };
  const metadata = {
    ...(sanitizeMetadata(input.metadata ?? {}) as Metadata),
    contractVersion: UNIVERSAL_CONNECTIONS_CONTRACT_VERSION,
    connectionMethod: method,
    scopeType,
    sharedBusinessIds: [...new Set(input.sharedBusinessIds ?? [])],
    projectId: input.projectId ?? null,
    deviceId: input.deviceId ?? null,
    ownershipVerified: true,
    credentialValuesExposed: false,
    credentialKeys: [...new Set(input.credentialKeys ?? [])],
  };
  const connectionId = `conn-${randomUUID()}`;
  const [connection] = await db.insert(providerConnections).values({
    connectionId,
    userId,
    businessId: input.businessId ?? null,
    providerId: provider.providerId,
    status: "pending",
    authMethod,
    scopeIds: scopeIdsFor(input),
    metadata,
  }).returning();
  if (!connection) return { error: "Connection creation failed", status: 500 };

  const connectorScope = await connectorScopeForConnection(userId, connection);
  const credentialKeys = await syncCredentialReferences(userId, connection, input.credentialKeys ?? [], authMethod, connectorScopeConfig(connectorScope));
  const permissions = await syncPermissions(userId, connection, input.permissions ?? []);
  await recordLifecycle(userId, provider.providerId, connectionId, "authorize", `${method} connection prepared for ${scopeType} scope`, method === "ash_assisted" ? "auto" : "user", { scopeType });
  await recordEvent(userId, provider.providerId, connectionId, "connection_created", "info", { scopeType, authMethod, connectionMethod: method });
  await recordAudit(userId, provider.providerId, connectionId, "connection_created", { scopeType, authMethod, connectionMethod: method });
  return { connection, provider, credentialKeys, permissions };
}

async function verificationBusinessId(userId: number, connection: ConnectionRow, requestedBusinessId?: number | null): Promise<{ businessId: number | null } | ErrorResult> {
  const scopeType = scopeTypeFor(connection);
  if (scopeType === "shared") {
    const allowed = scopedBusinessIds(connection);
    if (requestedBusinessId != null) {
      if (!allowed.includes(requestedBusinessId)) return { error: "Business is not authorized for this shared connection", status: 409 };
      return { businessId: requestedBusinessId };
    }
    return { businessId: connection.businessId ?? allowed[0] ?? null };
  }
  if ((scopeType === "business" || scopeType === "project") && connection.businessId != null) {
    if (requestedBusinessId != null && requestedBusinessId !== connection.businessId) return { error: "This connection belongs to a different business", status: 409 };
    return { businessId: connection.businessId };
  }
  if (requestedBusinessId != null && !(await userOwnsBusiness(userId, requestedBusinessId))) return { error: "Business not found", status: 404 };
  return { businessId: requestedBusinessId ?? connection.businessId ?? null };
}

async function connectorScopeForConnection(userId: number, connection: ConnectionRow, requestedBusinessId?: number | null) {
  const selected = await verificationBusinessId(userId, connection, requestedBusinessId);
  if ("error" in selected) return selected;
  return businessConnectorScope(userId, selected.businessId);
}


function connectorScopeConfig(scope: unknown): { systemInstanceId: number | null; workspaceId: number | null } | null {
  if (!scope || typeof scope !== "object" || "error" in scope) return null;
  const row = scope as { systemInstanceId?: number | null; workspaceId?: number | null };
  return { systemInstanceId: row.systemInstanceId ?? null, workspaceId: row.workspaceId ?? null };
}

async function requiredCredentialKeys(connection: ConnectionRow, provider?: ProviderRow | null): Promise<string[]> {
  const meta = metadataOf(connection);
  const explicit = asStringArray(meta["credentialKeys"]);
  if (explicit.length) return explicit;
  const providerMeta = provider?.metadata && typeof provider.metadata === "object" ? provider.metadata as Metadata : {};
  return asStringArray(providerMeta["requiredCredentialKeys"]);
}

async function credentialIssueState(userId: number, keys: string[], scope: { systemInstanceId: number | null; workspaceId: number | null } | null = null) {
  const rows = await credentialRows(userId, keys, scope);
  const effective = new Map<string, (typeof rows)[number]>();
  for (const row of rows) effective.set(row.credentialKey, row);
  const missing = keys.filter((key) => {
    const row = effective.get(key);
    return !row || !credentialIsUsable(row);
  });
  const expired = keys.filter((key) => {
    const row = effective.get(key);
    return row?.status === "connected" && row.expiresAt != null && row.expiresAt <= new Date();
  });
  return { missing, expired, rows };
}

async function insertConnectionHealth(userId: number, connection: ConnectionRow, input: { ok: boolean; latencyMs: number; message?: string; authState?: "valid" | "expired" | "revoked" | "unknown"; probe: string }) {
  const status = input.ok ? "healthy" : input.authState === "expired" || input.authState === "revoked" ? "unavailable" : "degraded";
  await db.insert(providerHealth).values({
    healthId: `health-${randomUUID()}`,
    providerId: connection.providerId,
    connectionId: connection.connectionId,
    userId,
    healthStatus: status,
    availabilityScore: input.ok ? 1 : status === "unavailable" ? 0 : 0.5,
    latencyMs: Math.max(0, Math.round(input.latencyMs)),
    authState: input.authState ?? (input.ok ? "valid" : "unknown"),
    issues: input.ok ? [] : [{ message: String(input.message ?? "connection verification failed").slice(0, 500), at: new Date().toISOString() }],
    metadata: { source: UNIVERSAL_CONNECTIONS_CONTRACT_VERSION, probe: input.probe, scope: { businessId: connection.businessId, scopeIds: connection.scopeIds } },
  });
  return status;
}

async function insertDiagnosticIfNeeded(userId: number, connection: ConnectionRow, input: { ok: boolean; message?: string; category?: string }) {
  if (input.ok) return;
  await db.insert(providerDiagnostics).values({
    diagnosticId: `diag-${randomUUID()}`,
    providerId: connection.providerId,
    connectionId: connection.connectionId,
    userId,
    engineName: "universal-connections",
    severity: input.category === "credential_expired" || input.category === "auth_failure" ? "critical" : "warning",
    category: input.category ?? "connection_failure",
    title: "Universal connection verification failed",
    description: String(input.message ?? "Connection verification failed").slice(0, 1000),
    recommendation: "Check credential state, provider permissions, service health and adapter version; repair or rollback the integration before further execution.",
    metadata: { contractVersion: UNIVERSAL_CONNECTIONS_CONTRACT_VERSION },
  });
}

export async function testUniversalConnection(userId: number, connectionRef: string, requestedBusinessId?: number | null): Promise<{ connection: ConnectionRow; ok: boolean; status: string; latencyMs: number; message: string; healthStatus: string } | ErrorResult | null> {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (connection.status === "revoked") return { error: "Connection is revoked", status: 409 };
  const providerId = connection.providerId;
  const connectorId = providerId.startsWith("connector:") ? providerId.slice("connector:".length) : null;
  let ok = false;
  let latencyMs = 0;
  let message = "Provider has no executable connector adapter";
  let authState: "valid" | "expired" | "revoked" | "unknown" = "unknown";
  let failureCategory = "connection_failure";

  if (!connectorId || !isKnownConnector(connectorId)) {
    message = "No verified connector adapter is registered for this provider; generate or repair a custom adapter first";
  } else {
    const scope = await connectorScopeForConnection(userId, connection, requestedBusinessId);
    if (scope && "error" in scope) return scope;
    if (!scope?.businessActive) {
      message = "The assigned business scope is unavailable or inactive";
    } else {
      const connectorMeta = getConnector(connectorId)?.describe();
      const keys = connectorMeta?.requiredCredentials ?? [];
      const issues = await credentialIssueState(userId, keys, { systemInstanceId: scope.systemInstanceId, workspaceId: scope.workspaceId });
      const credentials = await loadConnectorCredentials(scope, keys);
      const connector = getConnector(connectorId, credentials);
      if (!connector?.validateCredentials()) {
        message = `Missing or expired credential keys: ${keys.filter((key) => !credentials[key]).join(", ") || "required credentials"}`;
        authState = issues.expired.length ? "expired" : "unknown";
        failureCategory = issues.expired.length ? "credential_expired" : "auth_failure";
      } else {
        const started = Date.now();
        const result = await connector.testConnection();
        latencyMs = result.latencyMs || Date.now() - started;
        ok = result.ok;
        message = result.message;
        authState = result.ok ? "valid" : "unknown";
        failureCategory = /auth|credential|401|403|expired|revoked/i.test(result.message) ? "auth_failure" : "connection_failure";
      }
    }
  }

  const healthStatus = await insertConnectionHealth(userId, connection, { ok, latencyMs, message, authState, probe: "live_connection_test" });
  const nextStatus = ok ? "connected" : authState === "expired" ? "expired" : connection.status === "connected" ? "drifted" : "pending";
  const [updated] = await db.update(providerConnections).set({
    status: nextStatus,
    connectedAt: ok ? connection.connectedAt ?? new Date() : connection.connectedAt,
    lastHealthCheck: new Date(),
    driftDetectedAt: nextStatus === "drifted" ? new Date() : ok ? null : connection.driftDetectedAt,
    healthScore: ok ? 1 : 0.35,
    updatedAt: new Date(),
  }).where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId))).returning();
  await insertDiagnosticIfNeeded(userId, connection, { ok, message, category: failureCategory });
  await recordLifecycle(userId, providerId, connection.connectionId, ok ? "monitor" : "maintain", ok ? "Connection test verified" : "Connection test failed", "user", { ok, healthStatus });
  await recordEvent(userId, providerId, connection.connectionId, "connection_tested", ok ? "info" : "warning", { ok, latencyMs, healthStatus, message: message.slice(0, 500) });
  return { connection: updated ?? connection, ok, status: nextStatus, latencyMs, message, healthStatus };
}

export async function monitorUniversalConnection(userId: number, connectionRef: string, requestedBusinessId?: number | null): Promise<{ connection: ConnectionRow; ok: boolean; configurationState: Record<string, unknown>; healthStatus: string } | ErrorResult | null> {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  const provider = await resolveUniversalProvider(connection.providerId);
  const keys = await requiredCredentialKeys(connection, provider);
  const connectorScope = await connectorScopeForConnection(userId, connection, requestedBusinessId);
  if (connectorScope && "error" in connectorScope) return connectorScope;
  const issues = await credentialIssueState(userId, keys, connectorScopeConfig(connectorScope));
  const ok = issues.missing.length === 0 && issues.expired.length === 0 && connection.status !== "revoked" && connectorScope?.businessActive === true;
  const authState = issues.expired.length ? "expired" as const : ok ? "valid" as const : "unknown" as const;
  const message = ok ? "Credential references and ownership scope are currently valid" : `Credential attention required; missing=${issues.missing.join(",") || "none"}, expired=${issues.expired.join(",") || "none"}`;
  const healthStatus = await insertConnectionHealth(userId, connection, { ok, latencyMs: 0, message, authState, probe: "configuration_monitor" });
  const references = await db.select().from(providerCredentials)
    .where(and(eq(providerCredentials.connectionId, connection.connectionId), eq(providerCredentials.userId, userId)));
  const effectiveCredentials = new Map(issues.rows.map((row) => [row.credentialKey, row] as const));
  for (const reference of references) {
    const effective = effectiveCredentials.get(reference.vaultRefKey);
    const usable = credentialIsUsable(effective);
    const expired = effective?.status === "connected" && effective.expiresAt != null && effective.expiresAt <= new Date();
    const referenceStatus = usable ? "active" : expired ? "expired" : "invalid";
    if (reference.status !== referenceStatus) await db.update(providerCredentials).set({ status: referenceStatus }).where(eq(providerCredentials.id, reference.id));
  }
  const nextStatus = connection.status === "revoked" ? "revoked" : issues.expired.length ? "expired" : !ok && connection.status === "connected" ? "drifted" : connection.status;
  const [updated] = await db.update(providerConnections).set({ status: nextStatus, lastHealthCheck: new Date(), driftDetectedAt: nextStatus === "drifted" ? connection.driftDetectedAt ?? new Date() : ok ? null : connection.driftDetectedAt, healthScore: ok ? 0.9 : 0.3, updatedAt: new Date() })
    .where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId))).returning();
  await insertDiagnosticIfNeeded(userId, connection, { ok, message, category: issues.expired.length ? "credential_expired" : "auth_failure" });
  await recordEvent(userId, connection.providerId, connection.connectionId, "health_changed", ok ? "info" : "warning", { ok, source: "configuration_monitor", missingCredentialKeys: issues.missing, expiredCredentialKeys: issues.expired });
  return {
    connection: updated ?? connection,
    ok,
    configurationState: { requiredCredentialKeys: keys, missingCredentialKeys: issues.missing, expiredCredentialKeys: issues.expired, credentialValuesExposed: false },
    healthStatus,
  };
}

function scopeListContains(row: ConnectionRow, type: string, id: unknown): boolean {
  const scopes = Array.isArray(row.scopeIds) ? row.scopeIds : [];
  return scopes.some((scope) => scope && typeof scope === "object" && (scope as Metadata)["type"] === type && String((scope as Metadata)["id"]) === String(id));
}

async function executionBusinessScope(userId: number, connection: ConnectionRow, requestedBusinessId: number | null | undefined): Promise<{ businessId: number | null } | ErrorResult> {
  const scopeType = scopeTypeFor(connection);
  if (scopeType === "unassigned") return { error: "Assign this connection to an account or business scope before execution", status: 409 };
  if (scopeType === "business") {
    if (requestedBusinessId != null && requestedBusinessId !== connection.businessId) return { error: "This connection belongs to a different business", status: 409 };
    return { businessId: connection.businessId ?? null };
  }
  if (scopeType === "shared") {
    const allowed = scopedBusinessIds(connection);
    if (!requestedBusinessId || !allowed.includes(requestedBusinessId)) return { error: "A shared connection requires an explicitly authorized businessId", status: 400 };
    return { businessId: requestedBusinessId };
  }
  if (scopeType === "project") {
    if (requestedBusinessId != null && connection.businessId != null && requestedBusinessId !== connection.businessId) return { error: "Project connection business does not match", status: 409 };
    return { businessId: connection.businessId ?? requestedBusinessId ?? null };
  }
  if (scopeType === "device") {
    if (requestedBusinessId != null && !(await userOwnsBusiness(userId, requestedBusinessId))) return { error: "Business not found", status: 404 };
    return { businessId: requestedBusinessId ?? connection.businessId ?? null };
  }
  if (requestedBusinessId != null && !(await userOwnsBusiness(userId, requestedBusinessId))) return { error: "Business not found", status: 404 };
  return { businessId: requestedBusinessId ?? null };
}

export async function executeUniversalConnectionAction(userId: number, connectionRef: string, input: { action?: string; params?: Record<string, unknown>; businessId?: number | null; projectId?: number | null; deviceId?: string | null }): Promise<Record<string, unknown> | ErrorResult | null> {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (connection.status !== "connected") return { error: "Connection is not verified as connected", status: 409 };
  const action = String(input.action ?? "").trim();
  if (!action) return { error: "action is required", status: 400 };
  const connectorId = connection.providerId.startsWith("connector:") ? connection.providerId.slice("connector:".length) : null;
  if (!connectorId || !isKnownConnector(connectorId)) return { error: "This provider has no executable connector adapter; use a custom adapter action instead", status: 409 };
  const meta = metadataOf(connection);
  if (scopeTypeFor(connection) === "project" && String(input.projectId ?? "") !== String(meta["projectId"] ?? "")) return { error: "projectId does not match this project-scoped connection", status: 409 };
  if (scopeTypeFor(connection) === "device" && String(input.deviceId ?? "") !== String(meta["deviceId"] ?? "")) return { error: "deviceId does not match this device-scoped connection", status: 409 };
  const scoped = await executionBusinessScope(userId, connection, input.businessId);
  if ("error" in scoped) return scoped;
  const scope = await businessConnectorScope(userId, scoped.businessId);
  if (!scope?.businessActive) return { error: "The selected business scope is unavailable or inactive", status: 409 };
  const result = await runConnectorAction(scope, connectorId, action, input.params ?? {}, false, undefined, true);
  await db.update(providerConnections).set({ lastActiveAt: new Date(), updatedAt: new Date() }).where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId)));
  await recordLifecycle(userId, connection.providerId, connection.connectionId, "execute", `Connector action ${action} ${result.ok ? "completed" : "did not complete"}`, "user", { outcome: result.ok ? "success" : result.status ?? "failure" });
  await recordEvent(userId, connection.providerId, connection.connectionId, "operation_execution", result.ok ? "info" : "warning", {
    action,
    outcome: result.ok ? "success" : result.status === "awaiting_approval" ? "awaiting_approval" : "failure",
    businessId: scoped.businessId,
    contractVersion: (result as unknown as Record<string, unknown>)["contractVersion"] ?? null,
    latencyMs: result.latencyMs ?? 0,
  });
  return result as unknown as Record<string, unknown>;
}

async function updateConnectionScope(userId: number, connectionRef: string, input: UniversalConnectionInput, action: "assign" | "share") {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (connection.status === "revoked") return { error: "Connection is revoked", status: 409 };
  const projectInference = await inferProjectBusinessScope(userId, input);
  if (projectInference) return projectInference;
  const businessError = await validateBusinessScope(userId, input.businessId, input.sharedBusinessIds ?? []);
  if (businessError) return businessError;
  const projectError = await validateProjectScope(userId, input.projectId, input.businessId);
  if (projectError) return projectError;
  const hasExplicitScopeFields = input.businessId != null || (input.sharedBusinessIds?.length ?? 0) > 0 || input.projectId != null || input.deviceId != null;
  const scopeType = deriveScopeType({ ...input, scopeType: input.scopeType ?? (action === "share" ? "shared" : hasExplicitScopeFields ? undefined : scopeTypeFor(connection)) });
  const consistency = validateScopeConsistency(input, scopeType);
  if (consistency) return consistency;
  const metadata = { ...metadataOf(connection), scopeType, sharedBusinessIds: [...new Set(input.sharedBusinessIds ?? [])], projectId: input.projectId ?? metadataOf(connection)["projectId"] ?? null, deviceId: input.deviceId ?? metadataOf(connection)["deviceId"] ?? null };
  const [updated] = await db.update(providerConnections).set({
    businessId: input.businessId ?? null,
    scopeIds: scopeIdsFor(input),
    metadata,
    updatedAt: new Date(),
  }).where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId))).returning();
  await recordLifecycle(userId, connection.providerId, connection.connectionId, "connect", action === "share" ? "Connection explicitly shared to authorized businesses" : "Connection assigned to verified business scope", "user", { scopeType, businessId: input.businessId ?? null, sharedBusinessIds: input.sharedBusinessIds ?? [] });
  await recordEvent(userId, connection.providerId, connection.connectionId, action === "share" ? "connection_shared" : "connection_assigned", "info", { scopeType, businessId: input.businessId ?? null, sharedBusinessIds: input.sharedBusinessIds ?? [] });
  return { connection: updated ?? connection };
}

export async function assignUniversalConnection(userId: number, connectionRef: string, input: UniversalConnectionInput) {
  return updateConnectionScope(userId, connectionRef, input, "assign");
}

export async function shareUniversalConnection(userId: number, connectionRef: string, input: UniversalConnectionInput) {
  return updateConnectionScope(userId, connectionRef, { ...input, scopeType: "shared" }, "share");
}

export async function modifyUniversalPermissions(userId: number, connectionRef: string, permissions: PermissionInput[]) {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (connection.status === "revoked") return { error: "Connection is revoked", status: 409 };
  const clean = await syncPermissions(userId, connection, permissions);
  await recordEvent(userId, connection.providerId, connection.connectionId, "permissions_modified", "info", { permissions: clean.map((permission) => ({ type: permission.type, resourceType: permission.resourceType ?? null, granted: permission.granted !== false })) });
  await recordAudit(userId, connection.providerId, connection.connectionId, "permissions_modified", { count: clean.length });
  return { connection, permissions: clean };
}

export async function rotateUniversalCredential(userId: number, connectionRef: string, credentialKey: string) {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (connection.status === "revoked") return { error: "Connection is revoked", status: 409 };
  const key = credentialKey.trim();
  if (!/^[A-Za-z0-9_]{2,80}$/.test(key)) return { error: "credentialKey must be a vault reference key", status: 400 };
  const [reference] = await db.select().from(providerCredentials)
    .where(and(eq(providerCredentials.connectionId, connection.connectionId), eq(providerCredentials.userId, userId), eq(providerCredentials.vaultRefKey, key))).limit(1);
  if (!reference) return { error: "Credential reference not found for this connection", status: 404 };
  const scope = await connectorScopeForConnection(userId, connection);
  const rows = await credentialRows(userId, [key], connectorScopeConfig(scope));
  const effective = new Map(rows.map((row) => [row.credentialKey, row] as const));
  if (!credentialIsUsable(effective.get(key))) return { error: "Save the rotated credential in the credential vault before marking rotation complete", status: 409 };
  const [updated] = await db.update(providerCredentials).set({ status: "active", lastRotatedAt: new Date(), rotationDueAt: null, metadata: { referenceOnly: true, credentialValueStoredHere: false, rotatedAt: new Date().toISOString() } })
    .where(eq(providerCredentials.id, reference.id)).returning();
  await recordEvent(userId, connection.providerId, connection.connectionId, "credential_rotated", "info", { credentialRefKey: key, referenceOnly: true });
  await recordAudit(userId, connection.providerId, connection.connectionId, "credential_rotated", { credentialRefKey: key });
  return { connection, credentialReference: updated ?? reference };
}

async function transitionConnection(userId: number, connectionRef: string, action: "disconnect" | "revoke" | "reconnect") {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (action === "disconnect") {
    if (connection.status === "revoked") return { error: "Connection is revoked", status: 409 };
    const [updated] = await db.update(providerConnections).set({ status: "suspended", updatedAt: new Date() }).where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId))).returning();
    await recordLifecycle(userId, connection.providerId, connection.connectionId, "terminate", "Connection disconnected by owner", "user");
    await recordEvent(userId, connection.providerId, connection.connectionId, "disconnected", "warning", { status: "suspended" });
    return { connection: updated ?? connection };
  }
  if (action === "revoke") {
    const [updated] = await db.update(providerConnections).set({ status: "revoked", updatedAt: new Date() }).where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId))).returning();
    await db.update(providerCredentials).set({ status: "revoked" }).where(and(eq(providerCredentials.connectionId, connection.connectionId), eq(providerCredentials.userId, userId)));
    await recordLifecycle(userId, connection.providerId, connection.connectionId, "terminate", "Connection and credential references revoked", "user");
    await recordEvent(userId, connection.providerId, connection.connectionId, "revoked", "critical", { credentialValuesExposed: false });
    await recordAudit(userId, connection.providerId, connection.connectionId, "connection_revoked", { status: "revoked" }, { status: connection.status });
    return { connection: updated ?? connection };
  }
  if (connection.status === "revoked") return { error: "Connection is revoked", status: 409 };
  await db.update(providerConnections).set({ status: "pending", updatedAt: new Date() }).where(and(eq(providerConnections.id, connection.id), eq(providerConnections.userId, userId)));
  await recordLifecycle(userId, connection.providerId, connection.connectionId, "connect", "Connection reconnection requested", "user");
  return testUniversalConnection(userId, connectionRef);
}

export async function disconnectUniversalConnection(userId: number, connectionRef: string) { return transitionConnection(userId, connectionRef, "disconnect"); }
export async function revokeUniversalConnection(userId: number, connectionRef: string) { return transitionConnection(userId, connectionRef, "revoke"); }
export async function reconnectUniversalConnection(userId: number, connectionRef: string) { return transitionConnection(userId, connectionRef, "reconnect"); }

export async function repairUniversalConnection(userId: number, connectionRef: string) {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  if (connection.status === "revoked") return { error: "A revoked connection cannot be repaired; create a new reviewed connection", status: 409 };
  await recordLifecycle(userId, connection.providerId, connection.connectionId, "repair", "Universal connection repair started", "user");
  const monitored = await monitorUniversalConnection(userId, connectionRef);
  if (!monitored || "error" in monitored) return monitored;
  let updated = monitored.connection;
  let liveVerification: Awaited<ReturnType<typeof testUniversalConnection>> | null = null;
  if (monitored.ok) {
    liveVerification = await testUniversalConnection(userId, connectionRef);
    if (liveVerification && !("error" in liveVerification)) updated = liveVerification.connection;
  }
  const repairOk = monitored.ok && Boolean(liveVerification && !("error" in liveVerification) && liveVerification.ok);
  await db.update(providerDiagnostics).set({ isResolved: repairOk, resolvedAt: repairOk ? new Date() : null })
    .where(and(eq(providerDiagnostics.connectionId, connection.connectionId), eq(providerDiagnostics.userId, userId), eq(providerDiagnostics.engineName, "universal-connections")));
  await recordEvent(userId, connection.providerId, connection.connectionId, "integration_repaired", repairOk ? "info" : "warning", { ok: repairOk, status: updated.status });
  return { connection: updated, repair: { ok: repairOk, configurationState: monitored.configurationState, liveVerification: liveVerification && !("error" in liveVerification) ? { ok: liveVerification.ok, message: liveVerification.message, latencyMs: liveVerification.latencyMs } : null, note: repairOk ? "Connection configuration and live provider verification repaired" : "Repair could not verify credentials or the live provider connection; check the credential vault and provider permissions" } };
}

export async function universalConnectionHistory(userId: number, connectionRef: string) {
  const connection = await getUniversalConnection(userId, connectionRef);
  if (!connection) return null;
  const [lifecycle, events, audits, health, credentials, permissions] = await Promise.all([
    db.select().from(providerLifecycle).where(and(eq(providerLifecycle.connectionId, connection.connectionId), eq(providerLifecycle.userId, userId))).orderBy(desc(providerLifecycle.createdAt)).limit(100),
    db.select().from(providerEvents).where(and(eq(providerEvents.connectionId, connection.connectionId), eq(providerEvents.userId, userId))).orderBy(desc(providerEvents.createdAt)).limit(100),
    db.select().from(providerAudits).where(and(eq(providerAudits.connectionId, connection.connectionId), eq(providerAudits.userId, userId))).orderBy(desc(providerAudits.createdAt)).limit(100),
    db.select().from(providerHealth).where(and(eq(providerHealth.connectionId, connection.connectionId), eq(providerHealth.userId, userId))).orderBy(desc(providerHealth.checkedAt)).limit(50),
    db.select().from(providerCredentials).where(and(eq(providerCredentials.connectionId, connection.connectionId), eq(providerCredentials.userId, userId))),
    db.select().from(providerPermissions).where(and(eq(providerPermissions.connectionId, connection.connectionId), eq(providerPermissions.userId, userId))),
  ]);
  return { connection, lifecycle, events, audits, health, credentialReferences: credentials, permissions, credentialValuesExposed: false };
}

function latestBy<T>(rows: T[], key: (row: T) => string | null): Map<string, T> {
  const out = new Map<string, T>();
  for (const row of rows) {
    const id = key(row);
    if (id && !out.has(id)) out.set(id, row);
  }
  return out;
}

export async function buildUniversalConnectionsHub(userId: number, filters: { q?: string; businessId?: number | null; scopeType?: string; status?: string; source?: string } = {}) {
  await syncConnectorProviderDirectory();
  const [rawConnections, providers, customs, healthRows, diagnostics, events, credentials, permissions, capabilityRows] = await Promise.all([
    db.select().from(providerConnections).where(eq(providerConnections.userId, userId)).orderBy(desc(providerConnections.createdAt)).limit(200),
    db.select().from(capabilityProviders).orderBy(capabilityProviders.name).limit(300),
    db.select().from(customIntegrationsTable).where(eq(customIntegrationsTable.userId, userId)).orderBy(desc(customIntegrationsTable.updatedAt)).limit(200),
    db.select().from(providerHealth).where(eq(providerHealth.userId, userId)).orderBy(desc(providerHealth.checkedAt)).limit(500),
    db.select().from(providerDiagnostics).where(and(eq(providerDiagnostics.userId, userId), eq(providerDiagnostics.isResolved, false))).orderBy(desc(providerDiagnostics.createdAt)).limit(200),
    db.select().from(providerEvents).where(eq(providerEvents.userId, userId)).orderBy(desc(providerEvents.createdAt)).limit(500),
    db.select().from(providerCredentials).where(eq(providerCredentials.userId, userId)).limit(500),
    db.select().from(providerPermissions).where(eq(providerPermissions.userId, userId)).limit(500),
    db.select().from(ueciosCapabilities).limit(1000),
  ]);
  const connections = rawConnections.map((connection) => ({ ...connection, metadata: sanitizeMetadata(connection.metadata ?? {}) as Metadata }));
  const providerMap = new Map(providers.map((provider) => [provider.providerId, provider]));
  const latestHealth = latestBy(healthRows, (row) => row.connectionId ?? row.providerId);
  const latestEvent = latestBy(events, (row) => row.connectionId ?? null);
  const q = filters.q?.trim().toLowerCase() ?? "";
  const enriched = connections.map((connection) => {
    const meta = metadataOf(connection);
    const provider = providerMap.get(connection.providerId) ?? null;
    const health = latestHealth.get(connection.connectionId) ?? null;
    const event = latestEvent.get(connection.connectionId) ?? null;
    const refs = credentials.filter((row) => row.connectionId === connection.connectionId);
    const grants = permissions.filter((row) => row.connectionId === connection.connectionId);
    const connectionDiagnostics = diagnostics.filter((row) => row.connectionId === connection.connectionId);
    const scopeType = scopeTypeFor(connection);
    return {
      ...connection,
      provider: provider ? { providerId: provider.providerId, name: provider.name, slug: provider.slug, domains: provider.domains, authMethods: provider.authMethods, docsUrl: provider.docsUrl, baseUrl: provider.baseUrl, existingConnector: provider.existingConnector, status: provider.status } : null,
      ownership: { ownerUserId: userId, businessId: connection.businessId, scopeType, sharedBusinessIds: scopedBusinessIds(connection), projectId: meta["projectId"] ?? null, deviceId: meta["deviceId"] ?? null, verified: meta["ownershipVerified"] === true },
      source: { connectionMethod: meta["connectionMethod"] ?? "manual", catalogOnly: false, customProvider: false, ashGenerated: false },
      authentication: { method: connection.authMethod, state: health?.authState ?? "unknown", expiresAt: connection.expiresAt, credentialReferences: refs.map((row) => ({ credentialRefKey: row.vaultRefKey, credentialType: row.credentialType, status: row.status, expiresAt: row.expiresAt, rotationDueAt: row.rotationDueAt, lastRotatedAt: row.lastRotatedAt, valueExposed: false })) },
      permissions: grants.map((row) => ({ type: row.permissionType, resourceType: row.resourceType, granted: row.isGranted, verified: row.isVerified, grantedAt: row.grantedAt, revokedAt: row.revokedAt })),
      health: health ? { status: health.healthStatus, score: connection.healthScore, latencyMs: health.latencyMs, checkedAt: health.checkedAt, issues: health.issues } : { status: "unknown", score: connection.healthScore, latencyMs: null, checkedAt: null, issues: [] },
      lastSuccessfulOperation: events.find((row) => row.connectionId === connection.connectionId && row.eventType === "operation_execution" && (row.payload as Metadata | null)?.["outcome"] === "success")?.createdAt ?? null,
      recentActivity: event ? { eventType: event.eventType, severity: event.severity, at: event.createdAt } : null,
      usage: { recentEventCount: events.filter((row) => row.connectionId === connection.connectionId).length, costAvailable: events.some((row) => row.connectionId === connection.connectionId && Boolean((row.payload as Metadata | null)?.["costProfile"])) },
      errors: connectionDiagnostics.map((row) => ({ category: row.category, severity: row.severity, title: row.title, createdAt: row.createdAt })),
      maintenanceRequirements: connectionDiagnostics.map((row) => row.recommendation).filter(Boolean).slice(0, 5),
      availableActions: ["test", "reconnect", "assign", "share", "permissions", "rotate_credential", "disconnect", "revoke", "repair", "history", ...(connection.status === "connected" ? ["execute"] : [])],
    };
  }).filter((connection) => {
    if (filters.status && connection.status !== filters.status) return false;
    if (filters.scopeType && connection.ownership.scopeType !== filters.scopeType) return false;
    if (filters.businessId != null && connection.businessId !== filters.businessId && !connection.ownership.sharedBusinessIds.includes(filters.businessId)) return false;
    if (filters.source && connection.source.connectionMethod !== filters.source) return false;
    if (!q) return true;
    return [connection.connectionId, connection.providerId, connection.provider?.name, connection.status, connection.ownership.scopeType].filter(Boolean).join(" ").toLowerCase().includes(q);
  });

  const customAdapters = customs.map((integration) => ({
    id: integration.id,
    key: integration.key,
    name: integration.name,
    status: integration.status,
    version: integration.version,
    businessId: integration.businessId,
    capabilities: integration.capabilities,
    actionCount: integration.actions.length,
    actions: integration.actions.map((action) => ({ name: action.name, method: action.method, kind: action.kind ?? null })),
    auth: { type: integration.auth.type, credentialKey: integration.auth.credentialKey ?? null, credentialValueExposed: false },
    lastTest: integration.lastTest,
    packageDigestPresent: Boolean(integration.packageDigest),
    sourceEvidence: integration.sourceEvidence,
    ashGenerated: (integration.sourceEvidence as Metadata | null)?.["acquisition"] === "documentation_generation",
    ownership: { ownerUserId: userId, businessId: integration.businessId, scopeType: integration.businessId ? "business" : "account" },
    availableActions: ["test", "approve", "disable", "execute", "versions", "rollback", "revoke", "repair", "history"],
    updatedAt: integration.updatedAt,
  })).filter((integration) => {
    if (filters.businessId != null && integration.businessId !== filters.businessId && integration.businessId != null) return false;
    if (!q) return true;
    return [integration.key, integration.name, integration.status, integration.capabilities.join(" ")].join(" ").toLowerCase().includes(q);
  });

  const connectedProviderIds = new Set(connections.map((connection) => connection.providerId));
  const catalogOnly = providers.filter((provider) => !connectedProviderIds.has(provider.providerId)).map((provider) => ({
    providerId: provider.providerId,
    name: provider.name,
    slug: provider.slug,
    domains: provider.domains,
    authMethods: provider.authMethods,
    docsUrl: provider.docsUrl,
    baseUrl: provider.baseUrl,
    existingConnector: provider.existingConnector,
    capabilityCount: provider.capabilityCount,
    catalogOnly: true,
    fakeConnector: false,
  })).filter((provider) => !q || [provider.providerId, provider.name, provider.slug, JSON.stringify(provider.domains)].join(" ").toLowerCase().includes(q));

  const grouped = {
    accountWide: enriched.filter((row) => row.ownership.scopeType === "account"),
    businessScoped: Object.fromEntries([...new Set(enriched.flatMap((row) => row.ownership.sharedBusinessIds))].map((businessId) => [String(businessId), enriched.filter((row) => row.ownership.sharedBusinessIds.includes(businessId))])),
    sharedAuthorized: enriched.filter((row) => row.ownership.scopeType === "shared"),
    projectScoped: enriched.filter((row) => row.ownership.scopeType === "project"),
    deviceScoped: enriched.filter((row) => row.ownership.scopeType === "device"),
    unassigned: enriched.filter((row) => row.ownership.scopeType === "unassigned"),
    manuallyConnected: enriched.filter((row) => row.source.connectionMethod === "manual"),
    ashConnected: enriched.filter((row) => row.source.connectionMethod === "ash_assisted"),
    ashGeneratedIntegrations: customAdapters.filter((row) => row.ashGenerated),
    customProviders: customAdapters,
    catalogOnlyProviders: catalogOnly,
  };
  const groups = {
    allConnectedTools: enriched.length,
    accountWide: grouped.accountWide.length,
    unassigned: grouped.unassigned.length,
    sharedAuthorized: grouped.sharedAuthorized.length,
    manuallyConnected: grouped.manuallyConnected.length,
    ashConnected: grouped.ashConnected.length,
    ashGeneratedIntegrations: grouped.ashGeneratedIntegrations.length,
    customProviders: grouped.customProviders.length,
    catalogOnlyProviders: grouped.catalogOnlyProviders.length,
    byBusiness: Object.fromEntries(Object.entries(grouped.businessScoped).map(([businessId, rows]) => [businessId, rows.length])),
  };
  const source = filters.source?.trim().toLowerCase();
  const visibleConnections = source === "custom" || source === "ash_generated" || source === "catalog_only" || source === "available" ? [] : enriched;
  const visibleCustomAdapters = source === "manual" || source === "ash_assisted" || source === "catalog_only" || source === "available" ? [] : customAdapters;
  const visibleCatalogOnly = source === "manual" || source === "ash_assisted" || source === "custom" || source === "ash_generated" ? [] : catalogOnly;

  return {
    contractVersion: UNIVERSAL_CONNECTIONS_CONTRACT_VERSION,
    lifecycle: UNIVERSAL_INTEGRATION_LIFECYCLE,
    supportedTechnologies: UNIVERSAL_INTEGRATION_TECHNOLOGIES,
    credentialValuesExposed: false,
    connections: visibleConnections,
    customAdapters: visibleCustomAdapters,
    availableIntegrations: visibleCatalogOnly,
    grouped,
    capabilitiesRegistered: capabilityRows.length,
    groups,
    summary: {
      totalConnections: enriched.length,
      connected: enriched.filter((row) => row.status === "connected").length,
      pending: enriched.filter((row) => row.status === "pending").length,
      unhealthy: enriched.filter((row) => ["degraded", "unavailable"].includes(String(row.health.status))).length,
      expiredCredentials: enriched.flatMap((row) => row.authentication.credentialReferences).filter((row) => row.status === "expired").length,
      unresolvedErrors: diagnostics.length,
    },
    filters,
    generatedAt: new Date().toISOString(),
  };
}

export async function assistUniversalConnection(userId: number, input: UniversalConnectionInput & { objective?: string; test?: boolean }) {
  const reference = providerReference(input);
  const provider = reference ? await resolveUniversalProvider(reference) : null;
  const steps: Array<{ step: string; status: "completed" | "blocked" | "failed"; detail: string }> = [];
  if (!provider) {
    steps.push({ step: "identify_service", status: "blocked", detail: "The service is unfamiliar or not yet in the verified provider catalog" });
    steps.push({ step: "recommended_next_action", status: "completed", detail: "Use adapter generation from official documentation; no fake connector was created" });
    return { status: "unfamiliar_provider", steps, adapterGenerationRequired: true, fakeConnectorCreated: false };
  }
  steps.push({ step: "identify_service", status: "completed", detail: `${provider.name} resolved as ${provider.providerId}` });
  const businessError = await validateBusinessScope(userId, input.businessId, input.sharedBusinessIds ?? []);
  if (businessError) {
    steps.push({ step: "identify_business", status: "failed", detail: businessError.error });
    return { status: "error", steps, error: businessError.error };
  }
  steps.push({ step: "identify_business", status: "completed", detail: input.businessId ? `Verified business ${input.businessId}` : "No business assigned yet" });
  steps.push({ step: "discover_methods", status: "completed", detail: `Supported auth methods: ${(provider.authMethods as string[] | null)?.join(", ") || input.authMethod || "api_key"}` });
  const permissions = input.permissions?.length ? input.permissions : [{ type: "read", resourceType: "provider_data", granted: true }];
  steps.push({ step: "determine_permissions", status: "completed", detail: `${permissions.length} permission entries prepared` });
  const created = await createUniversalConnection(userId, { ...input, providerId: provider.providerId, permissions, connectionMethod: "ash_assisted" });
  if ("error" in created) {
    steps.push({ step: "prepare_connection", status: "failed", detail: created.error });
    return { status: "error", steps, error: created.error };
  }
  steps.push({ step: "prepare_connection", status: "completed", detail: created.connection.connectionId });
  steps.push({ step: "assign_business", status: created.connection.businessId ? "completed" : "blocked", detail: created.connection.businessId ? `Assigned to business ${created.connection.businessId}` : "Awaiting explicit business assignment" });
  const capabilityCount = await db.select({ id: ueciosCapabilities.id }).from(ueciosCapabilities).where(eq(ueciosCapabilities.providerId, provider.providerId)).limit(500);
  steps.push({ step: "register_capabilities", status: "completed", detail: `${capabilityCount.length} provider capabilities registered in UECIOS` });
  const connectionScope = await connectorScopeForConnection(userId, created.connection);
  const requiredKeys = input.credentialKeys?.length ? input.credentialKeys : asStringArray((provider.metadata as Metadata | null)?.["requiredCredentialKeys"]);
  const credentialState = await credentialIssueState(userId, requiredKeys, connectorScopeConfig(connectionScope));
  steps.push({
    step: "guide_authentication",
    status: credentialState.missing.length === 0 && credentialState.expired.length === 0 ? "completed" : "blocked",
    detail: credentialState.missing.length === 0 && credentialState.expired.length === 0
      ? "Credential vault references are present; no credential values are exposed to ASH"
      : `Ask the owner to complete provider authentication or save rotated credentials in the encrypted vault for: ${[...credentialState.missing, ...credentialState.expired].join(", ") || "required credentials"}`,
  });
  let verification: Awaited<ReturnType<typeof testUniversalConnection>> | null = null;
  if (input.test !== false) {
    verification = await testUniversalConnection(userId, created.connection.connectionId);
    if (verification && !("error" in verification)) steps.push({ step: "test_connection", status: verification.ok ? "completed" : "blocked", detail: verification.message });
    else steps.push({ step: "test_connection", status: "failed", detail: verification && "error" in verification ? verification.error : "Connection test failed" });
  }
  const latest = await getUniversalConnection(userId, created.connection.connectionId);
  const finalStatus = latest?.status ?? created.connection.status;
  steps.push({ step: "report_verified_status", status: finalStatus === "connected" ? "completed" : "blocked", detail: `Verified connection status: ${finalStatus}` });
  return {
    status: finalStatus,
    connection: latest ?? created.connection,
    provider,
    steps,
    objective: input.objective ?? null,
    credentialValuesExposed: false,
  };
}

function customProviderId(integration: Pick<CustomIntegration, "key">): string {
  return `custom:${integration.key}`;
}

async function recordAdapterEvent(userId: number, integration: CustomIntegration, eventType: string, severity: "info" | "warning" | "critical", payload: Metadata = {}) {
  await recordEvent(userId, customProviderId(integration), null, eventType, severity, { integrationId: integration.id, key: integration.key, version: integration.version, businessId: integration.businessId, ...payload });
}

async function recordAdapterLifecycle(userId: number, integration: CustomIntegration, stage: string, reason: string, metadata: Metadata = {}) {
  await recordLifecycle(userId, customProviderId(integration), null, stage, reason, "user", { integrationId: integration.id, key: integration.key, version: integration.version, businessId: integration.businessId, ...metadata });
}

export async function defineUniversalAdapter(userId: number, raw: unknown) {
  const defined = await defineIntegration(userId, raw);
  if (!("error" in defined)) {
    await recordAdapterEvent(userId, defined.integration, "adapter_defined", "info", { sandboxRequired: true, ownerApprovalRequired: true });
    await recordAdapterLifecycle(userId, defined.integration, "develop", "Custom provider adapter defined", { sandboxRequired: true });
  }
  return defined;
}

export async function generateUniversalAdapter(userId: number, raw: unknown) {
  const generated = await generateIntegrationFromDocumentation(userId, raw);
  if ("error" in generated) return generated;
  await recordAdapterEvent(userId, generated.integration, "adapter_generated", "info", { generation: generated.generation, sandboxRequired: true, ownerApprovalRequired: true });
  await recordAdapterLifecycle(userId, generated.integration, "develop", "Documentation-grounded adapter generated", { sandboxRequired: true });
  return generated;
}

export async function testUniversalAdapter(userId: number, id: number, actionName?: string, params: Record<string, unknown> = {}) {
  const tested = await testIntegration(userId, id, actionName, params, true);
  if (!tested) return null;
  await recordAdapterEvent(userId, tested.integration, "adapter_sandbox_tested", tested.result.ok ? "info" : "warning", { ok: tested.result.ok, status: tested.result.status, action: actionName ?? null, error: tested.result.error ?? null });
  await recordAdapterLifecycle(userId, tested.integration, "test", tested.result.ok ? "Sandbox test passed" : "Sandbox test failed", { ok: tested.result.ok });
  return tested;
}

export async function setUniversalAdapterStatus(userId: number, id: number, to: "approved" | "disabled") {
  const result = await setIntegrationStatus(userId, id, to);
  if (!("error" in result)) {
    await recordAdapterEvent(userId, result.integration, to === "approved" ? "adapter_approved" : "adapter_disabled", "info", {});
    await recordAdapterLifecycle(userId, result.integration, to === "approved" ? "register" : "maintain", to === "approved" ? "Adapter approved for governed execution" : "Adapter disabled", {});
  }
  return result;
}

export async function executeUniversalAdapterAction(userId: number, id: number, action: string, params: Record<string, unknown>, businessId: number | null) {
  const rows = await db.select().from(customIntegrationsTable).where(and(eq(customIntegrationsTable.userId, userId), eq(customIntegrationsTable.id, id))).limit(1);
  const integration = rows[0];
  if (!integration) return null;
  const effectiveBusinessId = businessId ?? integration.businessId ?? null;
  const fingerprint = await integrationExecutionFingerprint(userId, integration.key, effectiveBusinessId);
  if (!fingerprint) return { error: "Adapter execution could not verify its current revision and credential scope; test and approve it again", status: 409 };
  const result = await runIntegrationAction(userId, integration.key, action, params, effectiveBusinessId, fingerprint);
  await recordAdapterEvent(userId, integration, "adapter_execution", "error" in result ? "warning" : "info", { action, ok: !("error" in result), status: (result as Record<string, unknown>)["status"] ?? null, businessId: effectiveBusinessId });
  await recordAdapterLifecycle(userId, integration, "execute", `Adapter action ${action} ${"error" in result ? "failed" : "completed"}`, { businessId: effectiveBusinessId });
  return result;
}

export async function rollbackUniversalAdapter(userId: number, id: number, version: number) {
  const result = await rollbackIntegration(userId, id, version);
  if (!("error" in result)) {
    await recordAdapterEvent(userId, result.integration, "adapter_rollback", "warning", { rollbackOfVersion: version, requiresTestAndApproval: true });
    await recordAdapterLifecycle(userId, result.integration, "improve", "Prior immutable adapter package restored as a reviewed draft", { rollbackOfVersion: version });
  }
  return result;
}

export async function revokeUniversalAdapter(userId: number, id: number) {
  const result = await revokeIntegration(userId, id);
  if (!("error" in result)) {
    await recordAdapterEvent(userId, result.integration, "adapter_revoked", "critical", {});
    await recordAdapterLifecycle(userId, result.integration, "terminate", "Adapter package revoked", {});
  }
  return result;
}

export async function repairUniversalAdapter(userId: number, id: number) {
  const rows = await db.select().from(customIntegrationsTable).where(and(eq(customIntegrationsTable.userId, userId), eq(customIntegrationsTable.id, id))).limit(1);
  const integration = rows[0];
  if (!integration) return null;
  if (integration.status === "revoked") return { error: "A revoked adapter cannot be repaired; rollback or define a new reviewed version", status: 409 };
  const tested = await testIntegration(userId, id, undefined, {}, true);
  if (!tested) return null;
  const versions = await listIntegrationVersions(userId, id);
  await recordAdapterEvent(userId, tested.integration, "adapter_repair", tested.result.ok ? "info" : "warning", { ok: tested.result.ok, recommendedRollbackVersion: tested.result.ok ? null : versions?.[1]?.version ?? versions?.[0]?.version ?? null });
  await recordAdapterLifecycle(userId, tested.integration, "repair", tested.result.ok ? "Adapter repair verification passed" : "Adapter repair verification failed", { ok: tested.result.ok });
  return {
    integration: tested.integration,
    repair: {
      ok: tested.result.ok,
      testResult: tested.result,
      recommendedAction: tested.result.ok ? "none" : "Inspect credentials/provider changes, repair the definition, or rollback to a prior immutable version",
      recommendedRollbackVersion: tested.result.ok ? null : versions?.[1]?.version ?? versions?.[0]?.version ?? null,
    },
  };
}

export async function universalAdapterHistory(userId: number, id: number) {
  const rows = await db.select().from(customIntegrationsTable).where(and(eq(customIntegrationsTable.userId, userId), eq(customIntegrationsTable.id, id))).limit(1);
  const integration = rows[0];
  if (!integration) return null;
  const [versions, events, lifecycle] = await Promise.all([
    listIntegrationVersions(userId, id),
    db.select().from(providerEvents).where(and(eq(providerEvents.providerId, customProviderId(integration)), eq(providerEvents.userId, userId))).orderBy(desc(providerEvents.createdAt)).limit(100),
    db.select().from(providerLifecycle).where(and(eq(providerLifecycle.providerId, customProviderId(integration)), eq(providerLifecycle.userId, userId))).orderBy(desc(providerLifecycle.createdAt)).limit(100),
  ]);
  return { integration, versions, events, lifecycle, credentialValuesExposed: false };
}

export function universalConnectionsMetadata() {
  return {
    contractVersion: UNIVERSAL_CONNECTIONS_CONTRACT_VERSION,
    lifecycle: UNIVERSAL_INTEGRATION_LIFECYCLE,
    supportedTechnologies: UNIVERSAL_INTEGRATION_TECHNOLOGIES,
    scopeTypes: UNIVERSAL_CONNECTION_SCOPE_TYPES,
    connectionMethods: UNIVERSAL_CONNECTION_METHODS,
    autonomousIntegrationDevelopment: true,
    connectionMethodCoverage: { manualUserConnection: true, ashAssistedConnection: true, autonomousIntegrationDevelopment: true },
    authMethods: UNIVERSAL_CONNECTION_AUTH_METHODS,
    credentialValuesExposed: false,
    noFakeConnectors: true,
  };
}
