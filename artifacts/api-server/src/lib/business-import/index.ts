// Business Import composition layer. This preserves and reuses Empire business
// records, the canonical asset vault, Business Graph, deterministic Business
// Analysis, Universal Connections, governed recommendations and the central
// approval executor instead of creating a competing operating system.
import { randomUUID } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import {
  BUSINESS_IMPORT_CATEGORIES,
  BUSINESS_IMPORT_LIFECYCLE_STAGES,
  businessImportItemsTable,
  businessImportRunsTable,
  businessImportsTable,
  businessesTable,
  businessRecommendationsTable,
  canonicalAssets,
  db,
  providerConnections,
  revenueStreams,
  type BusinessImport,
  type BusinessImportItem,
} from "@workspace/db";
import { createEmpireBusiness } from "../empire/actions";
import { ownedBusinessIds, registerAsset } from "../empire/assets";
import { publicFetch } from "../connectors/public-https";
import {
  buildUniversalConnectionsHub,
  createUniversalConnection,
  testUniversalConnection,
  type UniversalConnectionInput,
} from "../universal-connections";
import { saveEdge, saveNode, listEdges, listKpis, listNodes, saveKpi, updateKpi } from "../business-graph/business-registry";
import { refreshBusinessGraph } from "../business-graph/business-orchestrator";
import { buildKpiSpec, computeTrend, evaluateKpiHealth } from "../business-graph/kpi-engine";
import type { BusinessEdgeType, BusinessNodeType, KpiPeriod, KpiType } from "../business-graph/types";
import { runBusinessAnalysis } from "../business-analysis/analysis-orchestrator";
import { actorFor } from "../governance/types";
import { insertRecommendation, updateRecommendation } from "../governance/writes/recommendations-writes";
import { createPendingApproval } from "../approvals";

export const BUSINESS_IMPORT_CONTRACT_VERSION = "business-import/v1";
export const BUSINESS_IMPORT_MODES = ["read_only", "sandbox_authorized"] as const;
export const BUSINESS_IMPORT_OWNERSHIP_METHODS = ["verification_file", "html_meta", "dns_txt"] as const;
export const BUSINESS_IMPORT_SANDBOX_ACTIONS = ["create_optimization_backlog_item", "refresh_health_baseline"] as const;

type Metadata = Record<string, unknown>;
type ErrorResult = { error: string; status: number };
type ImportRow = BusinessImport;
type ImportItemRow = BusinessImportItem;
type ConnectionTestSummary = { ok?: boolean; status?: string; healthStatus?: string; error?: string } | null;

export interface ImportInventoryInput {
  category: string;
  itemKey?: string;
  name: string;
  status?: string;
  source?: string;
  externalRef?: string;
  url?: string;
  metadata?: Metadata;
  connection?: UniversalConnectionInput & { test?: boolean };
}

export interface ImportMetricInput {
  name: string;
  kpiType: KpiType;
  currentValue?: number;
  targetValue?: number;
  unit?: string;
  period?: KpiPeriod;
}

export interface ImportDataInput {
  metrics?: ImportMetricInput[];
  revenueEvents?: Array<{ amountCents: number; currency?: string; occurredAt?: string; source?: string; externalRef?: string }>;
  expenses?: Array<{ amountCents: number; currency?: string; occurredAt?: string; category?: string; vendor?: string; externalRef?: string }>;
  customerCount?: number;
  activeSubscriptions?: number;
  period?: string;
  notes?: string;
}

export interface ImportDiscoveryInput {
  inventory?: ImportInventoryInput[];
  connections?: Array<UniversalConnectionInput & { category?: string; itemKey?: string; test?: boolean }>;
  data?: ImportDataInput;
}

const CATEGORY_SET = new Set<string>(BUSINESS_IMPORT_CATEGORIES);
const STAGE_ORDER = new Map(BUSINESS_IMPORT_LIFECYCLE_STAGES.map((stage, index) => [stage, index]));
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

function postgresErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const row = error as { code?: unknown; cause?: { code?: unknown } };
  return String(row.code ?? row.cause?.code ?? "");
}

function metadataOf(row: { metadata?: unknown } | null | undefined): Metadata {
  const value = row?.metadata;
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function slugKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 90) || "item";
}

function importStageIndex(stage: string): number {
  return STAGE_ORDER.get(stage as (typeof BUSINESS_IMPORT_LIFECYCLE_STAGES)[number]) ?? -1;
}

async function advanceImportStage(importRow: ImportRow, stage: string, fields: Record<string, unknown> = {}) {
  if (importStageIndex(stage) < importStageIndex(importRow.lifecycleStage)) return importRow;
  const [updated] = await db.update(businessImportsTable).set({
    lifecycleStage: stage,
    updatedAt: new Date(),
    ...fields,
  }).where(eq(businessImportsTable.id, importRow.id)).returning();
  return updated ?? { ...importRow, lifecycleStage: stage };
}

async function recordRun(importRow: ImportRow, runType: string, status: string, input: unknown, result: unknown = {}, error?: string) {
  const now = new Date();
  const [run] = await db.insert(businessImportRunsTable).values({
    runId: `bir_${randomUUID()}`,
    importDbId: importRow.id,
    userId: importRow.userId,
    businessId: importRow.businessId,
    runType,
    status,
    input: sanitizeMetadata(input ?? {}) as object,
    result: sanitizeMetadata(result ?? {}) as object,
    error: error ?? null,
    startedAt: now,
    completedAt: now,
  }).returning();
  return run;
}

export async function findBusinessImport(userId: number, importRef: string | number): Promise<ImportRow | null> {
  const numeric = typeof importRef === "number" ? importRef : /^\d+$/.test(String(importRef)) ? Number(importRef) : null;
  const rows = await db.select().from(businessImportsTable).where(and(
    eq(businessImportsTable.userId, userId),
    numeric != null
      ? or(eq(businessImportsTable.id, numeric), eq(businessImportsTable.importId, String(importRef)))
      : eq(businessImportsTable.importId, String(importRef)),
  )).limit(1);
  return rows[0] ?? null;
}

async function requireImport(userId: number, importRef: string | number): Promise<ImportRow | ErrorResult> {
  const importRow = await findBusinessImport(userId, importRef);
  return importRow ?? { error: "Business import not found", status: 404 };
}

export async function listBusinessImports(userId: number) {
  const rows = await db.select().from(businessImportsTable).where(eq(businessImportsTable.userId, userId)).orderBy(desc(businessImportsTable.createdAt));
  return rows.map((row) => ({
    ...row,
    ownershipToken: undefined,
    verificationChallengeAvailable: row.ownershipStatus !== "verified",
    contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION,
  }));
}

export function businessImportMetadata() {
  return {
    contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION,
    lifecycle: BUSINESS_IMPORT_LIFECYCLE_STAGES,
    categories: BUSINESS_IMPORT_CATEGORIES,
    modes: BUSINESS_IMPORT_MODES,
    ownershipMethods: BUSINESS_IMPORT_OWNERSHIP_METHODS,
    sandboxActions: BUSINESS_IMPORT_SANDBOX_ACTIONS,
    boundaries: {
      startsReadOnly: true,
      ownershipVerificationRequiredBeforeOperation: true,
      preservesExistingBusinessOperationsAndCustomerData: true,
      externalProviderMutationRequiresExistingApprovalPath: true,
      financialOutcomesNeverGuaranteed: true,
    },
  };
}

export async function importExistingBusiness(userId: number, input: {
  businessId?: number;
  name?: string;
  typeKey?: string;
  websiteUrl?: string;
  notes?: string;
  inventory?: ImportInventoryInput[];
  connections?: ImportDiscoveryInput["connections"];
  data?: ImportDataInput;
  metadata?: Metadata;
}): Promise<{ import: ImportRow; business: typeof businessesTable.$inferSelect; alreadyConnected?: boolean; discovery?: unknown } | ErrorResult> {
  let business: typeof businessesTable.$inferSelect | undefined;
  if (input.businessId != null) {
    if (!(await ownedBusinessIds(userId, [input.businessId])).has(input.businessId)) return { error: "Business not found", status: 404 };
    const [row] = await db.select().from(businessesTable).where(eq(businessesTable.id, input.businessId)).limit(1);
    business = row;
  } else {
    if (!input.name?.trim()) return { error: "name is required when businessId is not supplied", status: 400 };
    const created = await createEmpireBusiness(userId, {
      name: input.name.trim(),
      typeKey: input.typeKey ?? "custom",
      websiteUrl: input.websiteUrl,
      notes: input.notes,
      createDefaultStreams: false,
    });
    if ("error" in created) return { error: String(created.error ?? "Unknown business type"), status: 400 };
    business = created.business;
  }
  if (!business) return { error: "Business could not be resolved", status: 500 };

  const [existing] = await db.select().from(businessImportsTable).where(and(
    eq(businessImportsTable.userId, userId), eq(businessImportsTable.businessId, business.id),
  )).limit(1);
  if (existing) {
    return { import: existing, business, alreadyConnected: true };
  }

  const websiteUrl = input.websiteUrl ?? business.websiteUrl ?? null;
  let importRow: ImportRow | undefined;
  try {
    [importRow] = await db.insert(businessImportsTable).values({
      importId: `bimp_${randomUUID()}`,
      userId,
      businessId: business.id,
      status: "active",
      mode: "read_only",
      lifecycleStage: "connect",
      ownershipStatus: "unverified",
      ownershipToken: `sgi-verify-${randomUUID()}`,
      websiteUrl,
      metadata: {
        ...(sanitizeMetadata(input.metadata ?? {}) as Metadata),
        contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION,
        readOnlyImport: true,
        importedWithoutRebuilding: true,
        externalModificationAuthorized: false,
      },
    }).returning();
  } catch (error) {
    if (postgresErrorCode(error) !== "23505") throw error;
    const [concurrent] = await db.select().from(businessImportsTable).where(and(
      eq(businessImportsTable.userId, userId), eq(businessImportsTable.businessId, business.id),
    )).limit(1);
    if (concurrent) return { import: concurrent, business, alreadyConnected: true };
  }
  if (!importRow) return { error: "Business import creation failed", status: 500 };

  await recordRun(importRow, "connect", "completed", { businessId: business.id, websiteUrl }, {
    mode: "read_only",
    ownershipStatus: "unverified",
    preservedExistingOperations: true,
  });

  let discovery: unknown;
  try {
    discovery = await discoverBusinessImport(userId, importRow.importId, {
      inventory: input.inventory,
      connections: input.connections,
      data: input.data,
    });
  } catch (error) {
    discovery = {
      error: error instanceof Error ? error.message : String(error),
      recovery: "The import connection was preserved in read-only mode; retry discovery.",
    };
  }

  return { import: (await findBusinessImport(userId, importRow.importId)) ?? importRow, business, discovery };
}

export function ownershipChallenge(importRow: ImportRow) {
  const host = safeUrlHost(importRow.websiteUrl);
  return {
    importId: importRow.importId,
    businessId: importRow.businessId,
    ownershipStatus: importRow.ownershipStatus,
    token: importRow.ownershipToken,
    methods: [
      {
        method: "verification_file",
        instruction: host ? `Publish the exact token as the only content at https://${host}/.well-known/sgi-ownership-verification.txt` : "Set the business website URL, then publish the exact token at /.well-known/sgi-ownership-verification.txt",
      },
      {
        method: "html_meta",
        instruction: host ? `Add <meta name="sgi-ownership-verification" content="${importRow.ownershipToken}"> to https://${host}` : "Set the business website URL, then add the HTML meta tag containing the exact token",
      },
      {
        method: "dns_txt",
        instruction: host ? `Add a DNS TXT record for ${host} containing ${importRow.ownershipToken}` : "Set the business website URL or domain, then add a DNS TXT record containing the exact token",
      },
    ],
    verificationIsReadOnly: true,
  };
}

function safeUrlHost(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol)) return null;
    return url.hostname;
  } catch {
    return null;
  }
}

export async function verifyBusinessImportOwnership(userId: number, importRef: string | number, input: { method?: string }): Promise<{ import: ImportRow; verified: boolean; evidence: Metadata } | ErrorResult> {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  const importRow = resolved;
  const method = input.method ?? "verification_file";
  if (!BUSINESS_IMPORT_OWNERSHIP_METHODS.includes(method as (typeof BUSINESS_IMPORT_OWNERSHIP_METHODS)[number])) {
    return { error: `method must be one of ${BUSINESS_IMPORT_OWNERSHIP_METHODS.join(", ")}`, status: 400 };
  }
  if (importRow.ownershipStatus === "verified") {
    return { import: importRow, verified: true, evidence: metadataOf({ metadata: importRow.ownershipEvidence }) };
  }

  const baseUrl = importRow.websiteUrl ?? (await db.select({ websiteUrl: businessesTable.websiteUrl }).from(businessesTable).where(eq(businessesTable.id, importRow.businessId)).limit(1))[0]?.websiteUrl;
  const host = safeUrlHost(baseUrl);
  if (!host) {
    await recordRun(importRow, "verify_ownership", "failed", { method }, {}, "A public website or domain is required for ownership verification");
    return { error: "A public website or domain is required for ownership verification", status: 400 };
  }

  let verified = false;
  const evidence: Metadata = { method, host, checkedAt: new Date().toISOString() };
  try {
    if (method === "dns_txt") {
      const records = await resolveTxt(host);
      verified = records.some((parts) => parts.join("").includes(importRow.ownershipToken));
      evidence["recordCount"] = records.length;
    } else {
      const url = method === "verification_file"
        ? `https://${host}/.well-known/sgi-ownership-verification.txt`
        : baseUrl!;
      const response = await publicFetch(url, { headers: { "user-agent": "SGG-ownership-verification/1.0" } }, { maxResponseBytes: 128 * 1024, timeoutMs: 8_000 });
      const text = (await response.text()).slice(0, 128 * 1024);
      const escapedToken = importRow.ownershipToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const metaPattern = new RegExp(`<meta[^>]+name\\s*=\\s*["']sgi-ownership-verification["'][^>]+content\\s*=\\s*["']${escapedToken}["'][^>]*>|<meta[^>]+content\\s*=\\s*["']${escapedToken}["'][^>]+name\\s*=\\s*["']sgi-ownership-verification["'][^>]*>`, "i");
      verified = response.status >= 200 && response.status < 300 && (method === "verification_file" ? text.trim() === importRow.ownershipToken : metaPattern.test(text));
      evidence["url"] = url;
      evidence["httpStatus"] = response.status;
    }
  } catch (error) {
    evidence["error"] = error instanceof Error ? error.message : String(error);
  }

  const nextStatus = verified ? "verified" : "failed";
  const [updated] = await db.update(businessImportsTable).set({
    ownershipStatus: nextStatus,
    ownershipMethod: method,
    ownershipEvidence: evidence,
    verifiedAt: verified ? new Date() : null,
    updatedAt: new Date(),
  }).where(eq(businessImportsTable.id, importRow.id)).returning();
  const nextImport = await advanceImportStage(updated ?? importRow, verified ? "verify_ownership" : importRow.lifecycleStage);
  await recordRun(importRow, "verify_ownership", verified ? "completed" : "failed", { method }, { verified, evidence }, verified ? undefined : "Ownership token was not found");
  return { import: nextImport, verified, evidence };
}

function normalizeInventoryItem(item: ImportInventoryInput): ImportInventoryInput | ErrorResult {
  if (!CATEGORY_SET.has(item.category)) return { error: `category must be one of ${BUSINESS_IMPORT_CATEGORIES.join(", ")}`, status: 400 };
  if (!item.name?.trim()) return { error: "inventory item name is required", status: 400 };
  return {
    ...item,
    itemKey: slugKey(item.itemKey ?? item.name),
    name: item.name.trim(),
    metadata: sanitizeMetadata(item.metadata ?? {}) as Metadata,
  };
}

async function upsertImportItem(importRow: ImportRow, item: ImportInventoryInput) {
  const key = slugKey(item.itemKey ?? item.name);
  const now = new Date();
  const [existing] = await db.select().from(businessImportItemsTable).where(and(
    eq(businessImportItemsTable.importDbId, importRow.id),
    eq(businessImportItemsTable.category, item.category),
    eq(businessImportItemsTable.itemKey, key),
  )).limit(1);
  if (existing) {
    const [updated] = await db.update(businessImportItemsTable).set({
      name: item.name.trim(),
      status: item.status ?? existing.status,
      source: item.source ?? existing.source,
      externalRef: item.externalRef ?? existing.externalRef,
      url: item.url ?? existing.url,
      metadata: { ...metadataOf(existing), ...(sanitizeMetadata(item.metadata ?? {}) as Metadata) },
      lastSeenAt: now,
      updatedAt: now,
    }).where(eq(businessImportItemsTable.id, existing.id)).returning();
    return updated ?? existing;
  }
  try {
    const [created] = await db.insert(businessImportItemsTable).values({
      itemId: `bit_${randomUUID()}`,
      importDbId: importRow.id,
      userId: importRow.userId,
      businessId: importRow.businessId,
      category: item.category,
      itemKey: key,
      name: item.name.trim(),
      status: item.status ?? "unknown",
      source: item.source ?? "owner_declared",
      externalRef: item.externalRef ?? null,
      url: item.url ?? null,
      metadata: sanitizeMetadata(item.metadata ?? {}) as object,
      firstSeenAt: now,
      lastSeenAt: now,
    }).returning();
    return created!;
  } catch (error) {
    if (postgresErrorCode(error) !== "23505") throw error;
    const [concurrent] = await db.select().from(businessImportItemsTable).where(and(
      eq(businessImportItemsTable.importDbId, importRow.id),
      eq(businessImportItemsTable.category, item.category),
      eq(businessImportItemsTable.itemKey, key),
    )).limit(1);
    if (!concurrent) throw error;
    const [updated] = await db.update(businessImportItemsTable).set({
      name: item.name.trim(),
      status: item.status ?? concurrent.status,
      source: item.source ?? concurrent.source,
      externalRef: item.externalRef ?? concurrent.externalRef,
      url: item.url ?? concurrent.url,
      metadata: { ...metadataOf(concurrent), ...(sanitizeMetadata(item.metadata ?? {}) as Metadata) },
      lastSeenAt: now,
      updatedAt: now,
    }).where(eq(businessImportItemsTable.id, concurrent.id)).returning();
    return updated ?? concurrent;
  }
}

async function updateImportItem(importRow: ImportRow, itemId: number, patch: Partial<typeof businessImportItemsTable.$inferInsert>) {
  await db.update(businessImportItemsTable).set({ ...patch, updatedAt: new Date() }).where(and(
    eq(businessImportItemsTable.id, itemId), eq(businessImportItemsTable.importDbId, importRow.id),
  ));
}

async function findExistingImportConnection(importRow: ImportRow, item: ImportItemRow) {
  if (item.connectionId) return item.connectionId;
  const rows = await db.select().from(providerConnections).where(and(
    eq(providerConnections.userId, importRow.userId),
    eq(providerConnections.businessId, importRow.businessId),
  ));
  const match = rows.find((row) => metadataOf(row)["importItemKey"] === item.itemKey && metadataOf(row)["importId"] === importRow.importId);
  return match?.connectionId ?? null;
}

async function registerItemConnection(importRow: ImportRow, item: ImportItemRow, input: UniversalConnectionInput & { test?: boolean }) {
  const existingConnectionId = await findExistingImportConnection(importRow, item);
  if (existingConnectionId) {
    await updateImportItem(importRow, item.id, { connectionId: existingConnectionId });
    return { connectionId: existingConnectionId, alreadyRegistered: true };
  }
  const created = await createUniversalConnection(importRow.userId, {
    ...input,
    serviceName: input.serviceName ?? input.connectorId ?? input.providerId ?? item.name,
    businessId: importRow.businessId,
    connectionMethod: "ash_assisted",
    metadata: {
      ...(sanitizeMetadata(input.metadata ?? {}) as Metadata),
      importId: importRow.importId,
      importItemKey: item.itemKey,
      importCategory: item.category,
      businessImportContract: BUSINESS_IMPORT_CONTRACT_VERSION,
    },
  });
  if ("error" in created) return { error: created.error, status: created.status, discovery: created.discovery };
  let testResult: ConnectionTestSummary = null;
  if (input.test === true) testResult = await testUniversalConnection(importRow.userId, created.connection.connectionId, importRow.businessId) as ConnectionTestSummary;
  await updateImportItem(importRow, item.id, { connectionId: created.connection.connectionId });
  return {
    connectionId: created.connection.connectionId,
    providerId: created.provider.providerId,
    credentialKeys: created.credentialKeys,
    permissions: created.permissions,
    test: testResult && !testResult.error ? { ok: testResult.ok, status: testResult.status, healthStatus: testResult.healthStatus } : testResult,
  };
}

const ASSET_CLASS_BY_CATEGORY: Record<string, string> = {
  websites: "website",
  applications: "application",
  repositories: "api",
  hosting: "integration",
  domains: "domain",
  databases: "api",
  products: "product",
  services: "service",
  payment_providers: "integration",
  revenue_sources: "offer",
  expenses: "other",
  advertising_accounts: "campaign",
  analytics: "integration",
  crm_systems: "integration",
  email_systems: "email_list",
  social_accounts: "integration",
  integrations: "integration",
  automations: "automation",
  workflows: "marketing_funnel",
  technical_dependencies: "other",
};

const NODE_TYPE_BY_CATEGORY: Record<string, BusinessNodeType> = {
  websites: "asset",
  applications: "asset",
  repositories: "asset",
  hosting: "asset",
  domains: "asset",
  databases: "asset",
  products: "product",
  services: "service",
  payment_providers: "asset",
  revenue_sources: "revenue_stream",
  expenses: "expense",
  advertising_accounts: "campaign",
  analytics: "process",
  crm_systems: "process",
  email_systems: "process",
  social_accounts: "asset",
  integrations: "asset",
  automations: "automation",
  workflows: "process",
  technical_dependencies: "asset",
};

async function ensureImportGraph(importRow: ImportRow, items: ImportItemRow[]) {
  const nodes = await listNodes(importRow.businessId, false);
  const root = nodes.find((node) => node.nodeType === "company" && metadataOf(node)["importId"] === importRow.importId)
    ?? nodes.find((node) => node.nodeType === "company")
    ?? await saveNode({
      businessId: importRow.businessId,
      userId: importRow.userId,
      nodeType: "company",
      name: "Imported business",
      description: "Existing business represented by the business import.",
      lifecycle: "active",
      health: "unknown",
      status: "active",
      ownerName: null,
      priority: 5,
      risk: "medium",
      confidence: 0.8,
      businessValue: 0.8,
      strategicImportance: 0.8,
      isActive: true,
      tags: ["business-import"],
      metadata: { importId: importRow.importId, contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION },
    });

  const byImportKey = new Map(nodes.filter((node) => typeof metadataOf(node)["importItemKey"] === "string").map((node) => [`${String(metadataOf(node)["importCategory"] ?? "")}:${String(metadataOf(node)["importItemKey"])}`, node]));
  const byItemKey = new Map(nodes.filter((node) => typeof metadataOf(node)["importItemKey"] === "string").map((node) => [String(metadataOf(node)["importItemKey"]), node]));
  let createdNodes = 0;
  for (const item of items) {
    const graphKey = `${item.category}:${item.itemKey}`;
    let node = byImportKey.get(graphKey);
    if (!node) {
      node = await saveNode({
        businessId: importRow.businessId,
        userId: importRow.userId,
        nodeType: NODE_TYPE_BY_CATEGORY[item.category] ?? "asset",
        name: item.name,
        description: `Imported ${item.category.replace(/_/g, " ")}: ${item.name}`,
        lifecycle: item.status === "deprecated" ? "deprecated" : "active",
        health: "unknown",
        status: ["inactive", "archived", "deprecated"].includes(item.status) ? "inactive" : "active",
        ownerName: null,
        priority: 5,
        risk: item.category === "payment_providers" || item.category === "databases" ? "high" : "medium",
        confidence: 0.75,
        businessValue: item.category === "revenue_sources" || item.category === "products" ? 0.8 : 0.55,
        strategicImportance: item.category === "technical_dependencies" ? 0.7 : 0.55,
        isActive: true,
        tags: ["business-import", item.category],
        metadata: {
          ...(metadataOf(item)),
          importId: importRow.importId,
          importItemKey: item.itemKey,
          importItemId: item.itemId,
          importCategory: item.category,
          externalRef: item.externalRef,
          url: item.url,
        },
      });
      byImportKey.set(graphKey, node);
      if (!byItemKey.has(item.itemKey)) byItemKey.set(item.itemKey, node);
      createdNodes++;
    }
    if (item.nodeId !== node.id) await updateImportItem(importRow, item.id, { nodeId: node.id });
  }

  const edges = await listEdges(importRow.businessId, false);
  let createdEdges = 0;
  const ensureEdge = async (toNodeId: string, edgeType: BusinessEdgeType, label: string, metadata: Metadata = {}) => {
    const exists = edges.some((edge) => edge.fromNodeId === root.id && edge.toNodeId === toNodeId && edge.edgeType === edgeType);
    if (exists) return;
    await saveEdge({
      businessId: importRow.businessId,
      userId: importRow.userId,
      fromNodeId: root.id,
      toNodeId,
      edgeType,
      label,
      weight: 1,
      version: 1,
      isActive: true,
      metadata,
    });
    createdEdges++;
  };
  for (const item of items) {
    const node = byImportKey.get(`${item.category}:${item.itemKey}`);
    if (!node) continue;
    await ensureEdge(node.id, item.category === "revenue_sources" ? "generates" : item.category === "expenses" ? "depends_on" : "owns", `imported ${item.category}`);
    const dependsOn = metadataOf(item)["dependsOnItemKey"];
    if (typeof dependsOn === "string" && byItemKey.has(slugKey(dependsOn))) {
      const dependencyNode = byItemKey.get(slugKey(dependsOn));
      if (dependencyNode) {
        const dependencyExists = edges.some((edge) => edge.fromNodeId === node.id && edge.toNodeId === dependencyNode.id && edge.edgeType === "depends_on");
        if (!dependencyExists) {
          await saveEdge({
            businessId: importRow.businessId,
            userId: importRow.userId,
            fromNodeId: node.id,
            toNodeId: dependencyNode.id,
            edgeType: "depends_on",
            label: "declared technical dependency",
            weight: 1,
            version: 1,
            isActive: true,
            metadata: { importId: importRow.importId, source: "owner_declared" },
          });
          createdEdges++;
        }
      }
    }
  }
  return { rootNodeId: root.id, createdNodes, createdEdges, nodeCount: byImportKey.size };
}

async function syncRevenueSource(importRow: ImportRow, item: ImportItemRow) {
  if (item.category !== "revenue_sources") return null;
  const existing = await db.select().from(revenueStreams).where(and(eq(revenueStreams.userId, importRow.userId), eq(revenueStreams.businessId, importRow.businessId)));
  const match = existing.find((row) => row.streamId === item.externalRef || metadataOf(row)["importItemKey"] === item.itemKey);
  const estimated = Number(metadataOf(item)["estimatedMonthlyRevenue"] ?? metadataOf(item)["monthlyRevenue"] ?? 0) || null;
  const streamType = typeof metadataOf(item)["streamType"] === "string" ? String(metadataOf(item)["streamType"]) : "other";
  if (match) {
    await db.update(revenueStreams).set({
      title: item.name,
      status: item.status === "inactive" ? "inactive" : item.status === "unknown" ? "projected" : "active",
      estimatedMonthlyRevenue: estimated ?? match.estimatedMonthlyRevenue,
      metadata: { ...metadataOf(match), importId: importRow.importId, importItemKey: item.itemKey, source: "business_import" },
      updatedAt: new Date(),
    }).where(eq(revenueStreams.id, match.id));
    return { streamId: match.streamId, updated: true };
  }
  const [created] = await db.insert(revenueStreams).values({
    streamId: randomUUID(),
    userId: importRow.userId,
    businessId: importRow.businessId,
    title: item.name,
    streamType,
    status: item.status === "unknown" ? "projected" : item.status,
    estimatedMonthlyRevenue: estimated,
    metadata: { importId: importRow.importId, importItemKey: item.itemKey, source: "business_import" },
  }).returning();
  return created ? { streamId: created.streamId, created: true } : null;
}

function financialSummary(data?: ImportDataInput) {
  const revenueEvents = data?.revenueEvents ?? [];
  const expenses = data?.expenses ?? [];
  const revenueCents = revenueEvents.reduce((sum, event) => sum + Math.max(0, Math.trunc(Number(event.amountCents) || 0)), 0);
  const expenseCents = expenses.reduce((sum, expense) => sum + Math.max(0, Math.trunc(Number(expense.amountCents) || 0)), 0);
  const netCents = revenueCents - expenseCents;
  return {
    period: data?.period ?? "synchronized_period",
    currency: revenueEvents[0]?.currency ?? expenses[0]?.currency ?? "USD",
    revenueEventCount: revenueEvents.length,
    expenseCount: expenses.length,
    revenueCents,
    expenseCents,
    netCents,
    profitMargin: revenueCents > 0 ? netCents / revenueCents : null,
    customerCount: data?.customerCount ?? null,
    activeSubscriptions: data?.activeSubscriptions ?? null,
    measuredNotGuaranteed: true,
  };
}

async function syncMetrics(importRow: ImportRow, metrics: ImportMetricInput[] = []) {
  const validTypes = new Set(["revenue", "mrr", "arr", "conversion_rate", "cac", "ltv", "profit", "traffic", "lead_velocity", "retention", "churn", "pipeline_value", "growth_rate", "custom"]);
  const existing = await listKpis(importRow.businessId);
  let created = 0;
  let updated = 0;
  for (const metric of metrics.slice(0, 50)) {
    if (!metric.name?.trim() || !validTypes.has(metric.kpiType)) continue;
    const match = existing.find((kpi) => kpi.name === metric.name.trim() && kpi.kpiType === metric.kpiType);
    if (match) {
      const previousValue = match.currentValue;
      const currentValue = metric.currentValue ?? match.currentValue;
      const targetValue = metric.targetValue ?? match.targetValue;
      await updateKpi({
        ...match,
        currentValue,
        targetValue,
        previousValue,
        unit: metric.unit ?? match.unit,
        period: metric.period ?? match.period,
        trend: computeTrend(currentValue ?? 0, previousValue),
        isHealthy: evaluateKpiHealth(metric.kpiType, currentValue, targetValue),
        measuredAt: currentValue != null ? new Date() : match.measuredAt,
        metadata: { ...metadataOf(match), importId: importRow.importId, source: "business_import" },
      });
      updated++;
    } else {
      await saveKpi(buildKpiSpec({
        businessId: importRow.businessId,
        userId: importRow.userId,
        name: metric.name.trim(),
        kpiType: metric.kpiType,
        currentValue: metric.currentValue,
        targetValue: metric.targetValue,
        unit: metric.unit,
        period: metric.period,
        metadata: { importId: importRow.importId, source: "business_import" },
      }));
      created++;
    }
  }
  return { created, updated };
}

const ASSET_CATEGORY_BY_CLASS: Record<string, string> = {
  website: "websites",
  application: "applications",
  domain: "domains",
  email_list: "email_systems",
  product: "products",
  service: "services",
  offer: "revenue_sources",
  campaign: "advertising_accounts",
  automation: "automations",
  integration: "integrations",
  api: "technical_dependencies",
  marketing_funnel: "workflows",
};

async function autoDiscoveredInventory(importRow: ImportRow): Promise<ImportInventoryInput[]> {
  const [assets, streams, connections, business, existingItems] = await Promise.all([
    db.select().from(canonicalAssets).where(and(eq(canonicalAssets.userId, importRow.userId), eq(canonicalAssets.businessId, importRow.businessId))),
    db.select().from(revenueStreams).where(and(eq(revenueStreams.userId, importRow.userId), eq(revenueStreams.businessId, importRow.businessId))),
    db.select().from(providerConnections).where(and(eq(providerConnections.userId, importRow.userId), eq(providerConnections.businessId, importRow.businessId))),
    db.select().from(businessesTable).where(eq(businessesTable.id, importRow.businessId)).limit(1),
    db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, importRow.id)),
  ]);
  const items: ImportInventoryInput[] = [];
  const websiteUrl = importRow.websiteUrl ?? business[0]?.websiteUrl ?? null;
  const websiteHost = safeUrlHost(websiteUrl);
  const websiteAlreadyMapped = existingItems.some((item) => item.category === "websites" && safeUrlHost(item.url) === websiteHost);
  if (websiteUrl && websiteHost && !websiteAlreadyMapped) {
    items.push({ category: "websites", itemKey: slugKey(websiteHost), name: websiteHost, url: websiteUrl, status: "active", source: "business_record" });
  }
  for (const asset of assets.filter((row) => row.status !== "deleted" && !existingItems.some((item) => item.assetId === row.id))) {
    items.push({
      category: ASSET_CATEGORY_BY_CLASS[asset.classKey] ?? "technical_dependencies",
      itemKey: slugKey(asset.canonicalName),
      name: asset.canonicalName,
      status: asset.status ?? "active",
      source: "asset_vault",
      externalRef: `${asset.builderSource ?? "asset"}:${asset.builderObjectId ?? asset.id}`,
      url: asset.externalUrl ?? undefined,
      metadata: { assetId: asset.id, classKey: asset.classKey },
    });
  }
  for (const stream of streams.filter((row) => row.status !== "archived" && !existingItems.some((item) => item.category === "revenue_sources" && (item.externalRef === row.streamId || item.itemKey === slugKey(row.title) || item.itemKey === metadataOf(row)["importItemKey"])))) {
    items.push({
      category: "revenue_sources",
      itemKey: slugKey(stream.title),
      name: stream.title,
      status: stream.status,
      source: "revenue_stream_registry",
      externalRef: stream.streamId,
      metadata: { streamType: stream.streamType, estimatedMonthlyRevenue: stream.estimatedMonthlyRevenue, currency: stream.currency },
    });
  }
  for (const connection of connections.filter((row) => !existingItems.some((item) => item.connectionId === row.connectionId || item.externalRef === row.connectionId || item.itemKey === metadataOf(row)["importItemKey"]))) {
    const connectionMetadata = metadataOf(connection);
    items.push({
      category: "integrations",
      itemKey: typeof connectionMetadata["importItemKey"] === "string" ? String(connectionMetadata["importItemKey"]) : `connection_${connection.connectionId.replace(/[^a-zA-Z0-9]/g, "_").slice(-24)}`,
      name: typeof connectionMetadata["serviceName"] === "string" ? String(connectionMetadata["serviceName"]) : connection.providerId.replace(/^connector:/, "").replace(/_/g, " "),
      status: connection.status,
      source: "universal_connections_hub",
      externalRef: connection.connectionId,
      metadata: { providerId: connection.providerId, authMethod: connection.authMethod, hubRegistered: true },
    });
  }
  return items;
}

async function ingestBusinessImport(importRow: ImportRow, input: ImportDiscoveryInput, runType: "discover" | "sync") {
  const errors: Array<Record<string, unknown>> = [];
  const normalized: ImportInventoryInput[] = [];
  const ownerInventory = (input.inventory ?? []).slice(0, 150);
  for (const auto of await autoDiscoveredInventory(importRow)) {
    const duplicatedByOwnerInput = ownerInventory.some((raw) => {
      if (raw.category !== auto.category) return false;
      if (slugKey(raw.itemKey ?? raw.name) === slugKey(auto.itemKey ?? auto.name)) return true;
      if (slugKey(raw.name) === slugKey(auto.name)) return true;
      const rawHost = safeUrlHost(raw.url ?? null);
      const autoHost = safeUrlHost(auto.url ?? null);
      return rawHost != null && rawHost === autoHost;
    });
    if (duplicatedByOwnerInput) continue;
    const item = normalizeInventoryItem(auto);
    if (!("error" in item)) normalized.push(item);
  }
  for (const raw of ownerInventory) {
    const item = normalizeInventoryItem(raw);
    if ("error" in item) errors.push({ item: raw.name, error: item.error });
    else normalized.push(item);
  }

  const persisted: ImportItemRow[] = [];
  for (const item of normalized) persisted.push(await upsertImportItem(importRow, item));

  const connectionInputs = input.connections ?? [];
  const connectionResults: unknown[] = [];
  for (const connectionInput of connectionInputs.slice(0, 40)) {
    const category = CATEGORY_SET.has(String(connectionInput.category)) ? String(connectionInput.category) : "integrations";
    const itemKey = slugKey(connectionInput.itemKey ?? connectionInput.serviceName ?? connectionInput.connectorId ?? connectionInput.providerId ?? "connection");
    let item = persisted.find((candidate) => candidate.category === category && candidate.itemKey === itemKey);
    if (!item) {
      item = await upsertImportItem(importRow, {
        category,
        itemKey,
        name: connectionInput.serviceName ?? connectionInput.connectorId ?? connectionInput.providerId ?? itemKey,
        source: "ash_discovered",
        metadata: { registeredFromConnectionDiscovery: true },
      });
      persisted.push(item);
    }
    const result = await registerItemConnection(importRow, item, connectionInput);
    if (typeof result === "object" && result !== null && "error" in result) errors.push({ itemKey, category, error: (result as { error?: unknown }).error });
    connectionResults.push({ itemKey, category, ...result });
  }

  for (const item of persisted) {
    const inputItem = normalized.find((candidate) => candidate.category === item.category && slugKey(candidate.itemKey ?? candidate.name) === item.itemKey);
    if (inputItem?.connection) {
      const result = await registerItemConnection(importRow, item, inputItem.connection);
      if (typeof result === "object" && result !== null && "error" in result) errors.push({ itemKey: item.itemKey, category: item.category, error: (result as { error?: unknown }).error });
      connectionResults.push({ itemKey: item.itemKey, category: item.category, ...result });
    }
    const candidateAssetId = Number(metadataOf(item)["assetId"]);
    let trustedAssetId: number | null = null;
    if (Number.isInteger(candidateAssetId) && candidateAssetId > 0) {
      const [ownedAsset] = await db.select({ id: canonicalAssets.id }).from(canonicalAssets).where(and(
        eq(canonicalAssets.id, candidateAssetId),
        eq(canonicalAssets.userId, importRow.userId),
        eq(canonicalAssets.businessId, importRow.businessId),
      )).limit(1);
      trustedAssetId = ownedAsset?.id ?? null;
    }
    const assetId = trustedAssetId ?? await registerAsset({
        userId: importRow.userId,
        businessId: importRow.businessId,
        classKey: ASSET_CLASS_BY_CATEGORY[item.category] ?? "other",
        name: item.name,
        description: `Imported ${item.category.replace(/_/g, " ")}`,
        builderSource: "business_import",
        builderObjectId: `${importRow.importId}:${item.category}:${item.itemKey}`,
        externalUrl: item.url,
        status: item.status === "unknown" ? "active" : item.status,
      });
    if (item.assetId !== assetId) await updateImportItem(importRow, item.id, { assetId });
    await syncRevenueSource(importRow, item);
  }

  const refreshedItems = await db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, importRow.id));
  const graph = await ensureImportGraph(importRow, refreshedItems);
  const metrics = await syncMetrics(importRow, input.data?.metrics ?? []);
  const financial = financialSummary(input.data);
  await refreshBusinessGraph(importRow.businessId, importRow.userId);

  const connectionsRegistered = new Set(refreshedItems.map((item) => item.connectionId).filter((value): value is string => typeof value === "string" && value.length > 0)).size;
  const result = {
    inventoryCount: refreshedItems.length,
    newOrUpdatedInventoryCount: persisted.length,
    connectionResults,
    connectionsRegistered,
    graph,
    metrics,
    financialSummary: financial,
    errors,
  };
  const status = errors.length ? "completed_with_errors" : "completed";
  await recordRun(importRow, runType, status, input, result);
  const [updated] = await db.update(businessImportsTable).set({
    discoveredItemCount: refreshedItems.length,
    connectionCount: connectionsRegistered,
    lastDiscoveryAt: runType === "discover" ? new Date() : importRow.lastDiscoveryAt,
    lastSyncAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(businessImportsTable.id, importRow.id)).returning();
  const nextImport = await advanceImportStage(updated ?? importRow, runType === "discover" ? "discover" : "map");
  return { import: nextImport, ...result };
}

export async function discoverBusinessImport(userId: number, importRef: string | number, input: ImportDiscoveryInput) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  return ingestBusinessImport(resolved, input, "discover");
}

export async function synchronizeBusinessImport(userId: number, importRef: string | number, input: ImportDiscoveryInput) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  return ingestBusinessImport(resolved, input, "sync");
}

export async function getBusinessImportDetail(userId: number, importRef: string | number) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  const [items, runs] = await Promise.all([
    db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, resolved.id)).orderBy(desc(businessImportItemsTable.lastSeenAt)),
    db.select().from(businessImportRunsTable).where(eq(businessImportRunsTable.importDbId, resolved.id)).orderBy(desc(businessImportRunsTable.createdAt)).limit(100),
  ]);
  return {
    import: { ...resolved, ownershipToken: undefined, contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION },
    items,
    runs,
    ownershipChallenge: ownershipChallenge(resolved),
  };
}

export async function buildBusinessImportInfrastructureMap(userId: number, importRef: string | number, options: { persistRun?: boolean } = {}) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  const [items, nodes, edges, hub] = await Promise.all([
    db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, resolved.id)),
    listNodes(resolved.businessId, false),
    listEdges(resolved.businessId, false),
    buildUniversalConnectionsHub(userId, { businessId: resolved.businessId }),
  ]);
  const byCategory = Object.fromEntries(BUSINESS_IMPORT_CATEGORIES.map((category) => [category, items.filter((item) => item.category === category)]));
  const importNodes = nodes.filter((node) => metadataOf(node)["importId"] === resolved.importId || typeof metadataOf(node)["importItemKey"] === "string");
  const importNodeIds = new Set(importNodes.map((node) => node.id));
  const importEdges = edges.filter((edge) => importNodeIds.has(edge.fromNodeId) || importNodeIds.has(edge.toNodeId));
  const missingCategories = BUSINESS_IMPORT_CATEGORIES.filter((category) => !items.some((item) => item.category === category));
  const map = {
    contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION,
    importId: resolved.importId,
    businessId: resolved.businessId,
    generatedAt: new Date().toISOString(),
    coverage: {
      populatedCategories: BUSINESS_IMPORT_CATEGORIES.length - missingCategories.length,
      totalCategories: BUSINESS_IMPORT_CATEGORIES.length,
      coverageRate: (BUSINESS_IMPORT_CATEGORIES.length - missingCategories.length) / BUSINESS_IMPORT_CATEGORIES.length,
      missingCategories,
    },
    categories: byCategory,
    graph: {
      nodes: importNodes,
      edges: importEdges,
      nodeCount: importNodes.length,
      edgeCount: importEdges.length,
    },
    universalConnections: hub,
    technicalDependencies: items.filter((item) => item.category === "technical_dependencies" || metadataOf(item)["dependsOnItemKey"] != null),
  };
  let importRow = resolved;
  if (options.persistRun) {
    importRow = await advanceImportStage(resolved, "map");
    await recordRun(resolved, "map", "completed", {}, {
      nodeCount: importNodes.length,
      edgeCount: importEdges.length,
      missingCategories,
      coverageRate: map.coverage.coverageRate,
    });
  }
  return { import: importRow, map };
}

function latestFinancialRunResult(runs: Array<typeof businessImportRunsTable.$inferSelect>): Metadata {
  const run = runs.find((candidate) => {
    if (!["sync", "discover"].includes(candidate.runType) || !candidate.result || typeof candidate.result !== "object" || Array.isArray(candidate.result)) return false;
    const summary = (candidate.result as Metadata)["financialSummary"];
    if (!summary || typeof summary !== "object" || Array.isArray(summary)) return false;
    const row = summary as Metadata;
    return Number(row["revenueEventCount"] ?? 0) > 0 || Number(row["expenseCount"] ?? 0) > 0 || row["customerCount"] != null || row["activeSubscriptions"] != null;
  });
  return run?.result && typeof run.result === "object" && !Array.isArray(run.result) ? run.result as Metadata : {};
}

function securityAssessment(items: ImportItemRow[], importRow: ImportRow, hub: unknown): Metadata {
  const connections = (hub as { connections?: Array<{ status?: string }> })?.connections ?? [];
  const findings: string[] = [];
  const httpItems = items.filter((item) => item.url?.startsWith("http://"));
  if (httpItems.length) findings.push(`${httpItems.length} inventoried item(s) still use unencrypted HTTP URLs.`);
  if (importRow.ownershipStatus !== "verified") findings.push("External ownership is not yet verified, so operation remains read-only.");
  const unhealthyConnections = connections.filter((connection) => connection.status && !["connected", "pending"].includes(connection.status));
  if (unhealthyConnections.length) findings.push(`${unhealthyConnections.length} connection(s) require attention before reliable operation.`);
  const databases = items.filter((item) => item.category === "databases");
  if (databases.some((item) => metadataOf(item)["backupConfigured"] !== true)) findings.push("At least one database does not have backup evidence in its metadata.");
  return {
    score: Math.max(0, 100 - findings.length * 20),
    status: findings.length === 0 ? "strong_evidence" : findings.length <= 2 ? "attention_required" : "high_risk",
    findings,
    evidence: "bounded metadata review; no credential values or private systems inspected",
  };
}

function technicalDebtAssessment(items: ImportItemRow[], dependencyCount: number): Metadata {
  const legacy = items.filter((item) => ["legacy", "deprecated", "outdated"].includes(item.status) || metadataOf(item)["outdated"] === true);
  const missingRepository = !items.some((item) => item.category === "repositories");
  const missingBackups = items.some((item) => item.category === "databases" && metadataOf(item)["backupConfigured"] !== true);
  const findings: string[] = [];
  if (legacy.length) findings.push(`${legacy.length} item(s) are marked legacy, deprecated or outdated.`);
  if (missingRepository) findings.push("No repository is mapped, limiting safe change management.");
  if (missingBackups) findings.push("Database backup evidence is incomplete.");
  if (dependencyCount > 5) findings.push("The dependency graph is dense enough to require staged rollout and rollback planning.");
  return {
    score: Math.max(0, 100 - findings.length * 18),
    status: findings.length === 0 ? "low" : findings.length <= 2 ? "moderate" : "high",
    findings,
    dependencyCount,
  };
}

function operationalRecommendations(items: ImportItemRow[], missingCategories: readonly string[], analysisReport: Awaited<ReturnType<typeof runBusinessAnalysis>>): string[] {
  const recommendations = new Set<string>();
  if (missingCategories.includes("analytics")) recommendations.add("Connect an analytics source so traffic and conversion changes can be measured.");
  if (missingCategories.includes("payment_providers")) recommendations.add("Connect or map the payment provider before relying on revenue synchronization.");
  if (!items.some((item) => item.category === "repositories")) recommendations.add("Map the source repository before ASH proposes software changes.");
  if (!items.some((item) => item.category === "automations" || item.category === "workflows")) recommendations.add("Map existing automations and workflows before adding new operating automation.");
  for (const finding of analysisReport?.bottlenecks.slice(0, 3) ?? []) recommendations.add(`Resolve bottleneck: ${finding.title}`);
  for (const leverage of analysisReport?.leveragePoints.slice(0, 3) ?? []) recommendations.add(`Use leverage point: ${leverage.title}`);
  return [...recommendations].slice(0, 8);
}

export async function analyzeBusinessImport(userId: number, importRef: string | number) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  await refreshBusinessGraph(resolved.businessId, userId);
  const analysisReport = await runBusinessAnalysis(resolved.businessId, userId);
  const [items, runs, hub, nodes, edges] = await Promise.all([
    db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, resolved.id)),
    db.select().from(businessImportRunsTable).where(eq(businessImportRunsTable.importDbId, resolved.id)).orderBy(desc(businessImportRunsTable.createdAt)).limit(100),
    buildUniversalConnectionsHub(userId, { businessId: resolved.businessId }),
    listNodes(resolved.businessId, false),
    listEdges(resolved.businessId, false),
  ]);
  const syncResult = latestFinancialRunResult(runs);
  const financial = syncResult["financialSummary"] && typeof syncResult["financialSummary"] === "object" ? syncResult["financialSummary"] as Metadata : financialSummary();
  const missingCategories = BUSINESS_IMPORT_CATEGORIES.filter((category) => !items.some((item) => item.category === category));
  const importNodes = nodes.filter((node) => metadataOf(node)["importId"] === resolved.importId || metadataOf(node)["importItemKey"] != null);
  const nodeIds = new Set(importNodes.map((node) => node.id));
  const dependencyCount = edges.filter((edge) => nodeIds.has(edge.fromNodeId) && nodeIds.has(edge.toNodeId) && edge.edgeType === "depends_on").length;
  const assessments = {
    infrastructureMap: {
      itemCount: items.length,
      nodeCount: importNodes.length,
      edgeCount: edges.filter((edge) => nodeIds.has(edge.fromNodeId) || nodeIds.has(edge.toNodeId)).length,
      coverageRate: (BUSINESS_IMPORT_CATEGORIES.length - missingCategories.length) / BUSINESS_IMPORT_CATEGORIES.length,
      missingCategories,
    },
    healthAssessment: {
      overallHealth: analysisReport?.healthAnalysis.overallHealth ?? null,
      weakestDimension: analysisReport?.healthAnalysis.weakestDimension ?? null,
      businessStability: analysisReport?.businessStability ?? null,
      confidence: analysisReport?.businessConfidence ?? null,
    },
    revenueAnalysis: financial,
    profitabilityAnalysis: {
      revenueCents: financial["revenueCents"] ?? 0,
      expenseCents: financial["expenseCents"] ?? 0,
      netCents: financial["netCents"] ?? 0,
      profitMargin: financial["profitMargin"] ?? null,
      measuredNotGuaranteed: true,
    },
    securityAssessment: securityAssessment(items, resolved, hub),
    technicalDebtAssessment: technicalDebtAssessment(items, dependencyCount),
    operationalRecommendations: operationalRecommendations(items, missingCategories, analysisReport),
    deterministicAnalysisReportId: analysisReport?.id ?? null,
  };
  const [updated] = await db.update(businessImportsTable).set({ lastAnalysisAt: new Date(), updatedAt: new Date() }).where(eq(businessImportsTable.id, resolved.id)).returning();
  const importRow = await advanceImportStage(updated ?? resolved, "learn");
  await recordRun(resolved, "analyze", "completed", {}, assessments);
  await recordRun(resolved, "learn", "completed", {}, {
    learnedFrom: "synchronized_inventory_metrics_and_deterministic_analysis",
    noOutcomeFabrication: true,
    evidenceRunTypes: runs.map((run) => run.runType).slice(0, 12),
  });
  return { import: importRow, analysis: assessments, report: analysisReport };
}

function buildGrowthStrategies(analysis: Metadata, items: ImportItemRow[]) {
  const strategies: Array<Record<string, unknown>> = [];
  const missing = Array.isArray((analysis["infrastructureMap"] as Metadata | undefined)?.["missingCategories"]) ? (analysis["infrastructureMap"] as Metadata)["missingCategories"] as string[] : [];
  if (missing.includes("analytics")) {
    strategies.push({
      key: "measurement_foundation",
      title: "Establish measurement before scaling",
      objective: "Connect analytics and synchronize baseline traffic/conversion metrics.",
      actions: ["connect_analytics", "sync_baseline_metrics", "review_weekly_trend"],
      sandboxFirst: true,
      financialOutcomeGuaranteed: false,
    });
  }
  if (items.some((item) => item.category === "revenue_sources")) {
    strategies.push({
      key: "revenue_stream_resilience",
      title: "Reduce revenue concentration and measure profitability",
      objective: "Validate revenue sources, expenses and margin before expanding acquisition.",
      actions: ["reconcile_revenue_sources", "map_expense_drivers", "test_one_sandbox_offer_or_pricing_improvement"],
      sandboxFirst: true,
      financialOutcomeGuaranteed: false,
    });
  }
  if (items.some((item) => item.category === "applications" || item.category === "websites")) {
    strategies.push({
      key: "conversion_and_reliability",
      title: "Improve reliability and conversion without disrupting operations",
      objective: "Use Business Graph findings to prioritize low-risk fixes before external rollout.",
      actions: ["resolve_critical_dependency", "create_sandbox_improvement", "measure_before_after_metrics"],
      sandboxFirst: true,
      financialOutcomeGuaranteed: false,
    });
  }
  strategies.push({
    key: "controlled_scale",
    title: "Scale only after measured evidence",
    objective: "Promote improvements only after sandbox validation, owner approval and measured results.",
    actions: ["verify_ownership", "authorize_one_change", "measure_result", "repeat_or_rollback"],
    sandboxFirst: true,
    financialOutcomeGuaranteed: false,
  });
  return strategies.slice(0, 5);
}

export async function strategizeBusinessImport(userId: number, importRef: string | number) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  const analyzed = await analyzeBusinessImport(userId, importRef);
  if ("error" in analyzed) return analyzed;
  const items = await db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, resolved.id));
  const strategies = buildGrowthStrategies(analyzed.analysis as Metadata, items);
  const ctx = { ownerUserId: userId, businessId: resolved.businessId, sourceEngine: "business_import.strategy", actor: actorFor("system", userId) };
  const existing = await db.select().from(businessRecommendationsTable).where(eq(businessRecommendationsTable.businessId, resolved.businessId));
  const coverageRate = Number(((analyzed.analysis as Metadata)["infrastructureMap"] as Metadata | undefined)?.["coverageRate"] ?? 0);
  const evidenceConfidence = Math.max(40, Math.min(90, Math.round(50 + coverageRate * 30 + (resolved.ownershipStatus === "verified" ? 10 : 0))));
  const recommendations = [];
  for (const strategy of strategies) {
    const key = `business_import:${resolved.importId}:${String(strategy["key"])}`;
    const match = existing.find((row) => row.payload && typeof row.payload === "object" && (row.payload as Metadata)["importStrategyKey"] === key);
    const payload = {
      importStrategyKey: key,
      importId: resolved.importId,
      strategy,
      requiresOwnershipVerification: true,
      sandboxFirst: true,
      financialOutcomeGuaranteed: false,
    };
    if (match) {
      recommendations.push(await updateRecommendation(db, ctx, match, {
        title: String(strategy["title"]),
        description: `${String(strategy["objective"])} Actions: ${(strategy["actions"] as string[]).join(", ")}`,
        confidence: evidenceConfidence,
        status: match.status === "stale" ? "new" : match.status,
        payload,
      }));
    } else {
      recommendations.push(await insertRecommendation(db, ctx, {
        businessId: resolved.businessId,
        category: String(strategy["key"]).includes("revenue") ? "revenue" : String(strategy["key"]).includes("measurement") ? "marketing" : "automation",
        title: String(strategy["title"]),
        description: `${String(strategy["objective"])} Actions: ${(strategy["actions"] as string[]).join(", ")}`,
        confidence: evidenceConfidence,
        status: "new",
        sourceType: "improvement_pass",
        payload,
      }));
    }
  }
  const [updated] = await db.update(businessImportsTable).set({ lastStrategyAt: new Date(), updatedAt: new Date() }).where(eq(businessImportsTable.id, resolved.id)).returning();
  const importRow = await advanceImportStage(updated ?? resolved, "strategize");
  await recordRun(resolved, "strategize", "completed", {}, { strategies, recommendationIds: recommendations.map((row) => row.id) });
  return { import: importRow, strategies, recommendations, analysis: analyzed.analysis };
}

export async function authorizeBusinessImportSandboxImprovement(userId: number, importRef: string | number, input: {
  actionType?: string;
  title?: string;
  description?: string;
  recommendationId?: number;
  sandboxInput?: Metadata;
}) {
  const resolved = await requireImport(userId, importRef);
  if ("error" in resolved) return resolved;
  if (resolved.ownershipStatus !== "verified") return { error: "Ownership verification is required before authorizing operation", status: 409 };
  const actionType = input.actionType ?? "create_optimization_backlog_item";
  if (!BUSINESS_IMPORT_SANDBOX_ACTIONS.includes(actionType as (typeof BUSINESS_IMPORT_SANDBOX_ACTIONS)[number])) {
    return { error: `actionType must be one of ${BUSINESS_IMPORT_SANDBOX_ACTIONS.join(", ")}`, status: 400 };
  }
  const title = input.title?.trim() || "Run imported-business sandbox improvement";
  const approval = await createPendingApproval({
    businessId: resolved.businessId,
    userId,
    category: "autoFixHighRisk",
    riskLevel: "high",
    title,
    description: input.description ?? "Sandbox-only imported-business improvement. No external provider or customer data is modified by this action.",
    payload: {
      action: "business_import_sandbox_improvement",
      importId: resolved.importId,
      businessId: resolved.businessId,
      improvement: {
        actionType,
        recommendationId: input.recommendationId ?? null,
        sandboxInput: sanitizeMetadata(input.sandboxInput ?? {}) as Metadata,
      },
      sandboxOnly: true,
      externalModification: false,
    },
  });
  const [updated] = await db.update(businessImportsTable).set({ lastAuthorizedAt: new Date(), updatedAt: new Date() }).where(eq(businessImportsTable.id, resolved.id)).returning();
  const importRow = await advanceImportStage(updated ?? resolved, "authorize");
  await recordRun(resolved, "authorize", "pending_approval", input, { approvalId: approval.id, sandboxOnly: true });
  return { import: importRow, approval, sandboxOnly: true };
}

export async function executeApprovedBusinessImportSandboxImprovement(userId: number, payload: Metadata) {
  const importId = String(payload["importId"] ?? "");
  const businessId = Number(payload["businessId"] ?? 0);
  const improvement = payload["improvement"] && typeof payload["improvement"] === "object" ? payload["improvement"] as Metadata : {};
  const importRow = await findBusinessImport(userId, importId);
  if (!importRow || importRow.businessId !== businessId) return { ok: false, error: "Business import scope no longer matches the approval" };
  if (importRow.ownershipStatus !== "verified") return { ok: false, error: "Ownership verification is required before imported-business operation" };

  const actionType = String(improvement["actionType"] ?? "create_optimization_backlog_item");
  const outcome: Metadata = {
    sandboxOnly: true,
    externalModification: false,
    customerDataModified: false,
    actionType,
  };
  if (actionType === "refresh_health_baseline") {
    await refreshBusinessGraph(businessId, userId);
    const report = await runBusinessAnalysis(businessId, userId);
    outcome["analysisReportId"] = report?.id ?? null;
    outcome["overallHealth"] = report?.healthAnalysis.overallHealth ?? null;
  } else if (actionType === "create_optimization_backlog_item") {
    const title = String(improvement["sandboxInput"] && typeof improvement["sandboxInput"] === "object" ? (improvement["sandboxInput"] as Metadata)["title"] ?? "Imported business optimization" : "Imported business optimization");
    const node = await saveNode({
      businessId,
      userId,
      nodeType: "objective",
      name: title,
      description: "Sandbox-approved optimization backlog item for the imported business. It is internal evidence and does not modify the external business.",
      lifecycle: "planning",
      health: "unknown",
      status: "pending",
      ownerName: null,
      priority: 4,
      risk: "medium",
      confidence: 0.75,
      businessValue: 0.7,
      strategicImportance: 0.7,
      isActive: true,
      tags: ["business-import", "sandbox-improvement"],
      metadata: {
        importId,
        contractVersion: BUSINESS_IMPORT_CONTRACT_VERSION,
        sandboxOnly: true,
        recommendationId: improvement["recommendationId"] ?? null,
        sandboxInput: sanitizeMetadata(improvement["sandboxInput"] ?? {}) as Metadata,
      },
    });
    outcome["backlogNodeId"] = node.id;
  } else {
    return { ok: false, error: `Unsupported sandbox improvement action ${actionType}` };
  }

  const now = new Date();
  const [updated] = await db.update(businessImportsTable).set({
    mode: "sandbox_authorized",
    lastOperationAt: now,
    updatedAt: now,
    metadata: {
      ...metadataOf(importRow),
      lastSandboxImprovement: {
        actionType,
        executedAt: now.toISOString(),
        outcome,
      },
    },
  }).where(eq(businessImportsTable.id, importRow.id)).returning();
  const operated = await advanceImportStage(updated ?? importRow, "scale");
  await recordRun(importRow, "operate", "completed", improvement, outcome);
  await recordRun(importRow, "optimize", "completed", improvement, outcome);
  await recordRun(importRow, "scale", "completed", improvement, {
    scaleDecision: "sandbox_evidence_created; external scaling still requires separate approval and measured results",
    outcome,
  });
  return { ok: true, import: operated, outcome };
}
