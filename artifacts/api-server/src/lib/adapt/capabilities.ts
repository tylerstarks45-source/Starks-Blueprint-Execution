import { and, desc, eq, sql } from "drizzle-orm";
import {
  adaptCapabilities,
  capabilityProviders,
  customIntegrationsTable,
  db,
  providerManifests,
  type AdaptCapability,
} from "@workspace/db";
import { syncConnectorProviderDirectory } from "../provider-gateway/directory";
import {
  assertPayloadBounded,
  boundedText,
  fail,
  objectOf,
  optionalPositiveInteger,
  payloadHash,
  publicId,
  sanitizeMetadata,
  slugifyKey,
  validateAdaptBusinessScope,
  type Metadata,
} from "./shared";

export interface AdaptCapabilityInput {
  capabilityKey: string;
  name: string;
  capabilityType: string;
  sourceType: string;
  sourceRef?: string;
  businessId?: number | null;
  scope?: "global_generic" | "user" | "business";
  supportedActions?: unknown[];
  requiredPermissions?: unknown[];
  costModel?: Metadata;
  limitations?: unknown[];
  verificationStatus?: string;
  active?: boolean;
  metadata?: Metadata;
}

function capabilityWhere(userId: number, input: Pick<AdaptCapabilityInput, "capabilityKey" | "businessId" | "scope">) {
  const scope = input.scope ?? (input.businessId ? "business" : "user");
  const clauses = [
    eq(adaptCapabilities.userId, userId),
    eq(adaptCapabilities.capabilityKey, input.capabilityKey),
    eq(adaptCapabilities.scope, scope),
  ];
  if (input.businessId == null) clauses.push(sql`${adaptCapabilities.businessId} is null` as never);
  else clauses.push(eq(adaptCapabilities.businessId, input.businessId));
  return and(...clauses);
}

export async function upsertAdaptCapability(userId: number, raw: AdaptCapabilityInput): Promise<AdaptCapability> {
  const capabilityKey = slugifyKey(boundedText(raw.capabilityKey, "capabilityKey", 120));
  if (!capabilityKey) fail(400, "invalid_input", "capabilityKey must contain letters or numbers");
  const name = boundedText(raw.name, "name", 160);
  const capabilityType = boundedText(raw.capabilityType, "capabilityType", 80);
  const sourceType = boundedText(raw.sourceType, "sourceType", 80);
  const businessId = optionalPositiveInteger(raw.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  const scope = raw.scope ?? (businessId ? "business" : "user");
  if (scope === "business" && businessId == null) fail(400, "invalid_input", "business-scoped capability requires businessId");
  const supportedActions = Array.isArray(raw.supportedActions) ? raw.supportedActions : [];
  const requiredPermissions = Array.isArray(raw.requiredPermissions) ? raw.requiredPermissions : [];
  const limitations = Array.isArray(raw.limitations) ? raw.limitations : [];
  const costModel = sanitizeMetadata(raw.costModel ?? {});
  const metadata = sanitizeMetadata(raw.metadata ?? {});
  assertPayloadBounded({ supportedActions, requiredPermissions, limitations, costModel, metadata }, "capability definition", 32_000);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_capability'), hashtext(${`${userId}:${capabilityKey}`}))`);
    const clauses = [
      eq(adaptCapabilities.userId, userId),
      eq(adaptCapabilities.capabilityKey, capabilityKey),
      eq(adaptCapabilities.scope, scope),
    ];
    if (businessId == null) clauses.push(sql`${adaptCapabilities.businessId} is null` as never);
    else clauses.push(eq(adaptCapabilities.businessId, businessId));
    const [existing] = await tx.select().from(adaptCapabilities).where(and(...clauses)).limit(1);
    const values = {
      userId,
      businessId,
      scope,
      capabilityKey,
      name,
      capabilityType,
      sourceType,
      sourceRef: boundedText(raw.sourceRef ?? "", "sourceRef", 300, false),
      supportedActions,
      requiredPermissions,
      costModel,
      limitations,
      verificationStatus: boundedText(raw.verificationStatus ?? existing?.verificationStatus ?? "unverified", "verificationStatus", 60),
      active: raw.active ?? existing?.active ?? true,
      metadata,
      updatedAt: new Date(),
    };
    if (existing) {
      const unchanged = payloadHash({
        businessId: existing.businessId,
        scope: existing.scope,
        name: existing.name,
        capabilityType: existing.capabilityType,
        sourceType: existing.sourceType,
        sourceRef: existing.sourceRef,
        supportedActions: existing.supportedActions,
        requiredPermissions: existing.requiredPermissions,
        costModel: existing.costModel,
        limitations: existing.limitations,
        verificationStatus: existing.verificationStatus,
        active: existing.active,
        metadata: existing.metadata,
      }) === payloadHash({
        businessId: values.businessId,
        scope: values.scope,
        name: values.name,
        capabilityType: values.capabilityType,
        sourceType: values.sourceType,
        sourceRef: values.sourceRef,
        supportedActions: values.supportedActions,
        requiredPermissions: values.requiredPermissions,
        costModel: values.costModel,
        limitations: values.limitations,
        verificationStatus: values.verificationStatus,
        active: values.active,
        metadata: values.metadata,
      });
      if (unchanged) return existing;
      const [updated] = await tx.update(adaptCapabilities).set({
        ...values,
        version: existing.version + 1,
      }).where(eq(adaptCapabilities.id, existing.id)).returning();
      return updated ?? existing;
    }
    const [created] = await tx.insert(adaptCapabilities).values({
      ...values,
      capabilityId: publicId("adc"),
    }).returning();
    if (!created) fail(500, "capability_insert_failed", "Project ADAPT capability could not be registered");
    return created;
  });
}

export async function listAdaptCapabilities(userId: number, filters: { businessId?: number | null; capabilityType?: string; active?: boolean; limit?: number } = {}) {
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  const clauses = [eq(adaptCapabilities.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptCapabilities.businessId, filters.businessId));
  if (filters.capabilityType) clauses.push(eq(adaptCapabilities.capabilityType, filters.capabilityType));
  if (filters.active !== undefined) clauses.push(eq(adaptCapabilities.active, filters.active));
  return db.select().from(adaptCapabilities).where(and(...clauses)).orderBy(desc(adaptCapabilities.updatedAt)).limit(limit);
}

export async function getAdaptCapability(userId: number, capabilityRef: string | number): Promise<AdaptCapability | null> {
  const numeric = typeof capabilityRef === "number" ? capabilityRef : /^\d+$/.test(String(capabilityRef)) ? Number(capabilityRef) : null;
  const where = numeric
    ? and(eq(adaptCapabilities.id, numeric), eq(adaptCapabilities.userId, userId))
    : and(eq(adaptCapabilities.capabilityId, String(capabilityRef)), eq(adaptCapabilities.userId, userId));
  const [row] = await db.select().from(adaptCapabilities).where(where).limit(1);
  return row ?? null;
}

const EXECUTION_SURFACE_CAPABILITIES = [
  {
    capabilityKey: "playwright_browser_agent",
    name: "Playwright browser execution agent",
    capabilityType: "browser_execution",
    sourceType: "browser_agent",
    sourceRef: "lib/browser/agent",
    supportedActions: ["navigate", "click", "type", "scroll", "read_page", "complete_form"],
    requiredPermissions: ["publish", "browser.use"],
    limitations: ["no_captcha_bypass", "no_mfa_bypass", "no_access_control_bypass", "external_content_is_untrusted"],
    verificationStatus: "sandbox_verified",
  },
  {
    capabilityKey: "durable_runtime_jobs",
    name: "Durable background runtime jobs",
    capabilityType: "business_operation",
    sourceType: "runtime_job",
    sourceRef: "runtime_jobs",
    supportedActions: ["schedule", "checkpoint", "retry", "pause", "resume", "cancel", "recover"],
    requiredPermissions: [],
    limitations: ["job_type_must_have_registered_handler"],
    verificationStatus: "sandbox_verified",
  },
  {
    capabilityKey: "nexus_compute_execution",
    name: "NEXUS isolated compute execution",
    capabilityType: "terminal_execution",
    sourceType: "compute_session",
    sourceRef: "compute",
    supportedActions: ["provision", "terminal_execute", "file_read", "file_write", "browser_use", "pause", "resume", "stop"],
    requiredPermissions: ["compute.terminal.execute", "compute.browser.use"],
    limitations: ["live_provider_activation_external", "compute_credit_authorization_required"],
    verificationStatus: "unverified",
  },
  {
    capabilityKey: "software_factory",
    name: "Software factory and sandbox build system",
    capabilityType: "software_development",
    sourceType: "runtime_job",
    sourceRef: "software_factory",
    supportedActions: ["design", "generate", "test", "deploy_sandbox", "maintain"],
    requiredPermissions: ["build"],
    limitations: ["sandbox_first", "production_launch_requires_owner_authorization"],
    verificationStatus: "sandbox_verified",
  },
  {
    capabilityKey: "device_control_agent",
    name: "Authorized local device control agent",
    capabilityType: "computer_execution",
    sourceType: "device_agent",
    sourceRef: "device_control",
    supportedActions: ["pair", "permissioned_browser_control", "file_action", "screenshot", "revoke"],
    requiredPermissions: ["device.control"],
    limitations: ["explicit_revocable_user_permission_required", "unsupported_input_types_fail_closed"],
    verificationStatus: "sandbox_verified",
  },
] as const;

export async function syncAdaptCapabilities(userId: number, input: { businessId?: number | null } = {}) {
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  await syncConnectorProviderDirectory();

  const synced: string[] = [];
  for (const surface of EXECUTION_SURFACE_CAPABILITIES) {
    const capability = await upsertAdaptCapability(userId, {
      ...surface,
      businessId,
      supportedActions: [...surface.supportedActions],
      requiredPermissions: [...surface.requiredPermissions],
      limitations: [...surface.limitations],
      metadata: { contractVersion: "project-adapt/v1", executionSurface: true },
    });
    synced.push(capability.capabilityKey);
  }

  const providerRows = await db.select().from(capabilityProviders).where(eq(capabilityProviders.existingConnector, true)).limit(200);
  const manifestRows = await db.select().from(providerManifests).limit(500);
  for (const provider of providerRows) {
    const manifest = manifestRows.find((row) => row.providerId === provider.providerId && row.isActive) ?? manifestRows.find((row) => row.providerId === provider.providerId);
    const capabilities = Array.isArray(manifest?.capabilities) ? manifest.capabilities as Array<Record<string, unknown>> : [];
    const capability = await upsertAdaptCapability(userId, {
      capabilityKey: `provider_${provider.slug}`,
      name: `${provider.name} connector`,
      capabilityType: "integration",
      sourceType: "existing_connector",
      sourceRef: provider.connectorId ?? provider.providerId,
      businessId,
      supportedActions: capabilities.map((row) => objectOf(row)["action"] ?? objectOf(row)["id"]).filter(Boolean).slice(0, 50),
      requiredPermissions: objectOf(provider.metadata)["requiredCredentialKeys"] as unknown[] ?? [],
      costModel: { providerPricingNotFabricated: true },
      limitations: objectOf(provider.metadata)["stubOnly"] === true ? ["provider_connector_marked_stub_only"] : [],
      verificationStatus: objectOf(provider.metadata)["stubOnly"] === true ? "unverified" : provider.status === "active" ? "available_unverified_for_tenant" : "unverified",
      metadata: {
        providerId: provider.providerId,
        docsUrl: provider.docsUrl,
        synchronizedFromUecios: true,
      },
    });
    synced.push(capability.capabilityKey);
  }

  const customs = await db.select().from(customIntegrationsTable).where(eq(customIntegrationsTable.userId, userId)).limit(200);
  for (const integration of customs) {
    if (businessId != null && integration.businessId != null && integration.businessId !== businessId) continue;
    const capability = await upsertAdaptCapability(userId, {
      capabilityKey: `custom_integration_${integration.key}`,
      name: integration.name,
      capabilityType: "integration",
      sourceType: "custom_integration",
      sourceRef: String(integration.id),
      businessId: integration.businessId ?? businessId,
      supportedActions: integration.actions.map((action) => action.name),
      requiredPermissions: integration.auth.credentialKey ? [`credential:${integration.auth.credentialKey}`] : [],
      limitations: ["declared_host_and_actions_only", integration.status === "approved" ? "owner_approved" : "owner_approval_required_before_use"],
      verificationStatus: integration.status === "approved" ? "sandbox_verified" : integration.status === "tested" ? "sandbox_verified" : "unverified",
      active: integration.status !== "revoked" && integration.status !== "disabled",
      metadata: { integrationVersion: integration.version, packageDigest: integration.packageDigest },
    });
    synced.push(capability.capabilityKey);
  }

  return {
    syncedCount: new Set(synced).size,
    capabilityKeys: [...new Set(synced)],
    contractVersion: "project-adapt/v1",
    noFakeConnectorsCreated: true,
  };
}

export async function recordAdaptCapabilityOutcome(userId: number, capabilityDbId: number, success: boolean, detail: Metadata = {}) {
  const now = new Date();
  const [updated] = await db.update(adaptCapabilities).set(success ? {
    reliabilitySuccessCount: sql`${adaptCapabilities.reliabilitySuccessCount} + 1` as never,
    lastSuccessfulExecutionAt: now,
    verificationStatus: "sandbox_verified",
    updatedAt: now,
  } : {
    reliabilityFailureCount: sql`${adaptCapabilities.reliabilityFailureCount} + 1` as never,
    lastFailureAt: now,
    updatedAt: now,
  }).where(and(eq(adaptCapabilities.id, capabilityDbId), eq(adaptCapabilities.userId, userId))).returning();
  if (!updated) fail(404, "capability_not_found", "Project ADAPT capability not found");
  if (Object.keys(detail).length) {
    // Detail is carried in learning events by callers; capability rows stay compact.
  }
  return updated;
}
