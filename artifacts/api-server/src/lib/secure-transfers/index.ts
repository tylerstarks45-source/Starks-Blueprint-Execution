import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  ashKnowledgeEntriesTable,
  businessConnectionsTable,
  businessImportItemsTable,
  businessImportsTable,
  businessMemoryTable,
  businessesTable,
  canonicalAssets,
  db,
  notificationsTable,
  secureTransferCredentialRotations,
  secureTransferDataRooms,
  secureTransferEvents,
  secureTransferItems,
  secureTransferKnowledgeHandoffs,
  secureTransferRecoveryPoints,
  secureTransfers,
  sggExchangeListings,
  sggExchangeMonetizationSettings,
  sggExchangePassports,
  sggExchangeProfiles,
  sggExchangeTransactions,
  usersTable,
} from "@workspace/db";
import { ServiceException } from "../omega-workforce/errors";

const CONTRACT_VERSION = "secure-transfers/v1";
const STAGES = ["listed", "verified", "negotiated", "due_diligence", "authorized", "agreement", "payment_verification", "transfer_preparation", "asset_transfer", "access_rotation", "buyer_acceptance", "completed"] as const;

function fail(status: number, message: string): never { throw new ServiceException(status, message); }
function objectValue(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function arrayValue(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function stringValue(value: unknown, fallback = ""): string { return typeof value === "string" && value.trim() ? value.trim() : fallback; }
function id(prefix: string): string { return `${prefix}-${randomUUID()}`; }
function stableStringify(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item === undefined ? null : item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}
function hash(value: unknown): string { return createHash("sha256").update(stableStringify(value)).digest("hex"); }
function ids(value: unknown): number[] { return [...new Set(arrayValue(value).map(Number).filter((item) => Number.isInteger(item) && item > 0))].sort((a, b) => a - b); }
function isExpired(value: Date | null | undefined): boolean { return value != null && value.getTime() < Date.now(); }
function cents(value: unknown, field = "amountCents", required = true): number | null {
  if (value == null) { if (required) fail(400, `${field} is required`); return null; }
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 1_000_000_000) fail(400, `${field} must be an integer from 0 to 1000000000`);
  return Number(value);
}
function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 5 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => containsSensitiveKey(item, depth + 1));
  if (typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => {
    if (!/(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|credential)/i.test(key)) return containsSensitiveKey(item, depth + 1);
    if (typeof item === "string" && item.trim()) return true;
    return item != null && typeof item === "object";
  });
}
function assertSafePayload(value: unknown) {
  if (containsSensitiveKey(value)) fail(400, "Secure-transfer payloads cannot contain secrets, credentials, authorization headers or access tokens");
}
function requireSameIdempotentPayload(label: string, existing: unknown, incoming: unknown) {
  if (stableStringify(existing) !== stableStringify(incoming)) fail(409, `${label} idempotency key was already used with different parameters`);
}

export function secureTransferMetadata() {
  return {
    contractVersion: CONTRACT_VERSION,
    lifecycle: STAGES,
    capabilities: [
      "ownership_verification", "transfer_eligibility", "asset_manifests", "included_excluded_assets", "dependency_mapping", "transfer_planning",
      "confidential_data_rooms", "time_limited_access", "agreement_records", "buyer_seller_authorization", "third_party_payment_verification",
      "third_party_escrow_contract_evidence", "backup_preparation", "integrity_verification", "transfer_checkpoints", "ownership_reassignment",
      "external_provider_transfer_coordination", "credential_rotation", "seller_access_revocation", "buyer_integration_reconnection",
      "buyer_acceptance", "recovery", "disputes", "audit_trails", "ash_to_ash_handoff", "exact_cent_financial_controls", "duplicate_prevention",
      "ownership_domain_classification", "controlled_legal_provider_transfer_evidence",
    ],
    ownershipDomains: [
      "sgg_workspace_ownership", "source_code_ownership", "domain_ownership", "store_ownership",
      "external_platform_accounts", "intellectual_property", "customer_data", "contractual_obligations",
    ],
    boundaries: {
      liveSettlementDisabled: true,
      unlicensedCustodyForbidden: true,
      externalProviderMutationNotExecuted: true,
      personalPaymentAccountsNotTransferred: true,
      privateCredentialsNotTransferred: true,
      privateConversationsNotTransferred: true,
      unrelatedAccountInformationNotTransferred: true,
      buyerExistingIntelligencePreserved: true,
      sellerPrivateMemoryExcluded: true,
      providerTransferRestrictionsRespected: true,
      externalPlatformAccountTransferRequiresVerifiedProviderSupport: true,
      legalApprovalEvidenceRequiredForControlledTransfer: true,
      controlledEvidenceDoesNotVerifyExternalProviders: true,
    },
  };
}

async function transferEvent(transferDbId: number, actorUserId: number | null, eventType: string, stage: string | null, payload: Record<string, unknown>, query: any = db) {
  await query.insert(secureTransferEvents).values({ transferDbId, actorUserId, eventType, stage, payload });
}

async function notify(userId: number, title: string, message: string, metadata: Record<string, unknown>, dedupeKey: string) {
  const [existing] = await db.select({ id: notificationsTable.id }).from(notificationsTable).where(and(eq(notificationsTable.userId, userId), eq(notificationsTable.dedupeKey, dedupeKey))).limit(1);
  if (existing) return;
  await db.insert(notificationsTable).values({ userId, title, message, notificationType: "secure_transfer", linkUrl: "/marketplace", dedupeKey, metadata }).onConflictDoNothing();
}

async function loadParticipantTransfer(userId: number, transferId: string) {
  const [transfer] = await db.select().from(secureTransfers).where(eq(secureTransfers.transferId, transferId)).limit(1);
  if (!transfer || ![transfer.sellerUserId, transfer.buyerUserId].includes(userId)) fail(404, "Secure transfer not found");
  return transfer;
}
function requireActive(transfer: typeof secureTransfers.$inferSelect) {
  if (transfer.state === "completed") fail(409, "Completed transfers are terminal");
  if (transfer.state === "recovered") fail(409, "Recovered transfers are terminal");
  if (transfer.disputeStatus === "open") fail(409, "Open disputes must be resolved before transfer execution continues");
}
function requireStage(transfer: typeof secureTransfers.$inferSelect, expected: string) {
  requireActive(transfer);
  if (transfer.state !== expected) fail(409, `Secure transfer must be in ${expected} state`);
}
async function transition(transfer: typeof secureTransfers.$inferSelect, expected: string, next: string, patch: Record<string, unknown>, actorUserId: number, eventType: string, payload: Record<string, unknown> = {}) {
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(secureTransfers).set({ state: next, ...patch, updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.state, expected))).returning();
    if (!row) fail(409, "Secure transfer state changed concurrently");
    await transferEvent(transfer.id, actorUserId, eventType, next, payload, tx);
    return row;
  });
  return updated;
}

async function loadBusinesses(businessIds: number[]) {
  if (!businessIds.length) return [];
  return db.select().from(businessesTable).where(inArray(businessesTable.id, businessIds)).orderBy(asc(businessesTable.id));
}

function prefixedItemIds(items: Array<typeof secureTransferItems.$inferSelect>, prefix: string, includedOnly = true): number[] {
  return [...new Set(items
    .filter((row) => (!includedOnly || row.included) && row.itemKey.startsWith(prefix))
    .map((row) => Number(row.itemKey.slice(prefix.length)))
    .filter((value) => Number.isInteger(value) && value > 0))];
}

async function latestPassport(businessId: number) {
  const [passport] = await db.select().from(sggExchangePassports).where(eq(sggExchangePassports.businessId, businessId)).orderBy(desc(sggExchangePassports.version)).limit(1);
  return passport ?? null;
}

function sanitizePassport(passport: typeof sggExchangePassports.$inferSelect | null) {
  if (!passport) return null;
  return {
    passportId: passport.passportId,
    version: passport.version,
    evidenceHash: passport.evidenceHash,
    identity: passport.identity,
    architecture: passport.architecture,
    infrastructure: passport.infrastructure,
    assets: passport.assets,
    intellectualProperty: passport.intellectualProperty,
    integrations: passport.integrations,
    automation: passport.automation,
    financials: passport.financials,
    performance: passport.performance,
    security: passport.security,
    maintenance: passport.maintenance,
    technicalDebt: passport.technicalDebt,
    transferEligibility: passport.transferEligibility,
    sellerClaimsExcluded: true,
    privateMemoryExcluded: true,
  };
}

async function buildManifest(sellerUserId: number, businessIds: number[], input: Record<string, unknown>) {
  const assets = businessIds.length ? await db.select().from(canonicalAssets).where(and(eq(canonicalAssets.userId, sellerUserId), inArray(canonicalAssets.businessId, businessIds))).orderBy(asc(canonicalAssets.id)) : [];
  const imports = businessIds.length ? await db.select().from(businessImportItemsTable).where(and(eq(businessImportItemsTable.userId, sellerUserId), inArray(businessImportItemsTable.businessId, businessIds))).orderBy(asc(businessImportItemsTable.id)) : [];
  const connections = businessIds.length ? await db.select().from(businessConnectionsTable).where(inArray(businessConnectionsTable.businessId, businessIds)).orderBy(asc(businessConnectionsTable.id)) : [];
  const excludedInput = new Set(arrayValue(input.excludedAssetKeys).map(String));
  const rows: Array<any> = [];
  for (const businessId of businessIds) {
    rows.push({
      businessId, itemType: "business_record", itemKey: `business:${businessId}`, name: `Platform business record ${businessId}`, included: true,
      dependencyMap: { canonicalAssetCount: assets.filter((row) => row.businessId === businessId).length, importItemCount: imports.filter((row) => row.businessId === businessId).length, connectionCount: connections.filter((row) => row.businessId === businessId).length },
      providerRestriction: { internalPlatformRecord: true, externalMutationRequired: false }, metadata: { transferable: true },
    });
  }
  for (const asset of assets) {
    const itemKey = `canonical:${asset.id}`;
    rows.push({
      businessId: asset.businessId, assetDbId: asset.id, itemType: asset.classKey, itemKey, name: asset.canonicalName, included: !excludedInput.has(itemKey),
      dependencyMap: { builderSource: asset.builderSource, builderObjectId: asset.builderObjectId, projectId: asset.projectId, workspaceId: asset.workspaceId, tags: asset.tags },
      providerRestriction: { externalProviderMutationRequired: Boolean(asset.externalUrl), providerRestrictionsRespected: true },
      externalReference: asset.externalUrl, metadata: { status: asset.status, version: asset.version },
    });
  }
  for (const item of imports) {
    const itemKey = `import:${item.id}`;
    rows.push({
      businessId: item.businessId, assetDbId: item.assetId, itemType: item.category, itemKey, name: item.name, included: !excludedInput.has(itemKey),
      dependencyMap: { source: item.source, connectionId: item.connectionId, nodeId: item.nodeId, importItemKey: item.itemKey },
      providerRestriction: { externalProviderMutationRequired: Boolean(item.externalRef || item.url), providerRestrictionsRespected: true },
      externalReference: item.externalRef ?? item.url, metadata: item.metadata,
    });
  }
  for (const connection of connections) {
    const itemKey = `connection:${connection.id}`;
    const paymentLike = connection.connectionType === "payment_processor";
    rows.push({
      businessId: connection.businessId, itemType: "provider_connection", itemKey, name: `${connection.platformName} connection`, included: !paymentLike && !excludedInput.has(itemKey),
      dependencyMap: { connectionType: connection.connectionType, credentialReferencePresent: connection.userCredentialId != null },
      providerRestriction: {
        externalProviderMutationRequired: true,
        providerRestrictionsRespected: true,
        personalPaymentAccountNotTransferred: paymentLike,
        credentialValueNeverTransferred: true,
      },
      externalReference: null,
      metadata: { status: connection.status, coordinationOnly: true },
    });
    if (connection.userCredentialId != null) rows.push({
      businessId: connection.businessId, itemType: "private_credential", itemKey: `credential:${connection.userCredentialId}`, name: `${connection.platformName} private credential`, included: false,
      dependencyMap: { connectionId: connection.id }, providerRestriction: { credentialValueNeverTransferred: true, sellerAccessWillBeRevoked: true },
      metadata: { exclusionReason: "Private credentials are never copied or transferred; buyer reconnection is required." },
    });
  }
  rows.push(
    { itemType: "private_conversations", itemKey: "excluded:private-conversations", name: "Seller private conversations", included: false, dependencyMap: {}, providerRestriction: { privacyProtected: true }, metadata: { exclusionReason: "Private conversations are unrelated account information." } },
    { itemType: "seller_private_memory", itemKey: "excluded:seller-private-memory", name: "Seller private account memory", included: false, dependencyMap: {}, providerRestriction: { privacyProtected: true }, metadata: { exclusionReason: "Only business-specific authorized knowledge is handed off." } },
    { itemType: "unrelated_account_information", itemKey: "excluded:unrelated-account-information", name: "Unrelated seller account information", included: false, dependencyMap: {}, providerRestriction: { privacyProtected: true }, metadata: { exclusionReason: "Unrelated account information is outside transfer scope." } },
  );
  return rows.map((row) => ({ ...row, integrityChecksum: hash(row) }));
}

type TransferDomainStatus = {
  status: string;
  present: boolean;
  itemKeys: string[];
  externalDependency: string;
  providerSupportEvidenceRequired: boolean;
  legalApprovalEvidenceRequired: boolean;
  privacyOrCredentialBoundary: string | null;
};

function domainItems(items: Array<any>, pattern: RegExp, includedOnly = true): Array<any> {
  return items.filter((row) => (!includedOnly || row.included === true) && pattern.test(`${String(row.itemType ?? "")} ${String(row.name ?? "")} ${String(row.externalReference ?? "")}`.toLowerCase()));
}

function ownershipDomain(status: string, present: boolean, itemKeys: string[], externalDependency: string, providerSupportEvidenceRequired: boolean, legalApprovalEvidenceRequired: boolean, privacyOrCredentialBoundary: string | null = null): TransferDomainStatus {
  return { status, present, itemKeys, externalDependency, providerSupportEvidenceRequired, legalApprovalEvidenceRequired, privacyOrCredentialBoundary };
}

export function classifyTransferOwnershipDomains(items: Array<any>, evidence: { passportSummaries?: Array<Record<string, unknown>>; memoryBusinessIds?: number[] } = {}): Record<string, TransferDomainStatus> {
  const businessRows = domainItems(items, /^business_record\b/, true);
  const sourceRows = domainItems(items, /\b(repository|source[_ -]?code|software|codebase)\b/, true);
  const domainRows = domainItems(items, /(\bdomain\b|dns|registrar)/, true);
  const storeRows = domainItems(items, /(\b(store|storefront|ecommerce|e-commerce|shopify)\b|commerce platform)/, true);
  const includedConnections = items.filter((row) => row.included === true && row.itemType === "provider_connection");
  const excludedConnections = items.filter((row) => row.included !== true && row.itemType === "provider_connection");
  const intellectualRows = domainItems(items, /(intellectual|copyright|trademark|brand|content library|digital_product|digital product)/, true);
  const customerRows = domainItems(items, /(customer|subscriber|audience|crm|client data)/, true);
  const contractRows = domainItems(items, /(\b(contract|agreement|terms)\b|subscription obligation|service obligation)/, true);
  const passportHasIntellectualProperty = (evidence.passportSummaries ?? []).some((summary) => {
    const intellectualProperty = objectValue(objectValue(summary.passport).intellectualProperty);
    return Number(intellectualProperty.softwareAssetCount ?? 0) + Number(intellectualProperty.brandAssetCount ?? 0) > 0;
  });
  const customerDataPresent = customerRows.length > 0 || (evidence.memoryBusinessIds ?? []).length > 0;
  return {
    sgg_workspace_ownership: ownershipDomain(
      businessRows.length ? "controlled_internal_transfer" : "not_detected_in_controlled_inventory",
      businessRows.length > 0,
      businessRows.map((row) => String(row.itemKey)),
      "none; SGG platform ownership records are internally controlled",
      false,
      false,
    ),
    source_code_ownership: ownershipDomain(
      sourceRows.length ? "controlled_inventory_transfer_with_legal_review" : "not_detected_in_controlled_inventory",
      sourceRows.length > 0,
      sourceRows.map((row) => String(row.itemKey)),
      "repository or hosting provider coordination may be required for external references",
      false,
      sourceRows.length > 0,
    ),
    domain_ownership: ownershipDomain(
      domainRows.length ? "registrar_coordination_required" : "not_detected_in_controlled_inventory",
      domainRows.length > 0,
      domainRows.map((row) => String(row.itemKey)),
      "domain registrar/provider support is required for any external domain transfer",
      domainRows.length > 0,
      domainRows.length > 0,
    ),
    store_ownership: ownershipDomain(
      storeRows.length ? "store_platform_coordination_required" : "not_detected_in_controlled_inventory",
      storeRows.length > 0,
      storeRows.map((row) => String(row.itemKey)),
      "store platform support is required for any external store transfer",
      storeRows.length > 0,
      storeRows.length > 0,
    ),
    external_platform_accounts: ownershipDomain(
      includedConnections.length ? "verified_provider_support_and_legal_evidence_required" : excludedConnections.length ? "excluded_or_buyer_reconnection_required" : "not_detected_in_controlled_inventory",
      includedConnections.length + excludedConnections.length > 0,
      includedConnections.map((row) => String(row.itemKey)),
      "external provider support must be verified; no provider mutation is executed by SGG",
      includedConnections.length > 0,
      includedConnections.length > 0,
      "credential values are never copied or transferred",
    ),
    intellectual_property: ownershipDomain(
      intellectualRows.length || passportHasIntellectualProperty ? "legal_assignment_evidence_required" : "not_detected_in_controlled_inventory",
      intellectualRows.length > 0 || passportHasIntellectualProperty,
      intellectualRows.map((row) => String(row.itemKey)),
      "legal assignment and chain-of-title review are external dependencies",
      false,
      intellectualRows.length > 0 || passportHasIntellectualProperty,
    ),
    customer_data: ownershipDomain(
      customerDataPresent ? "privacy_and_legal_review_required" : "not_detected_in_controlled_inventory",
      customerDataPresent,
      customerRows.map((row) => String(row.itemKey)),
      "privacy, consent, contractual and data-protection review are external dependencies",
      false,
      customerDataPresent,
      "customer details and seller private memory are excluded from ASH handoff evidence",
    ),
    contractual_obligations: ownershipDomain(
      contractRows.length ? "legal_assumption_review_required" : "not_detected_in_controlled_inventory",
      contractRows.length > 0,
      contractRows.map((row) => String(row.itemKey)),
      "contract assignment, assumption or novation review is an external legal dependency",
      false,
      contractRows.length > 0,
    ),
  };
}

function requiredTransferEvidenceDomains(domains: Record<string, TransferDomainStatus>) {
  return Object.entries(domains).filter(([, row]) => row.present && (row.providerSupportEvidenceRequired || row.legalApprovalEvidenceRequired)).map(([key]) => key);
}

async function ownershipDomainEvidence(businessIds: number[]) {
  const memoryRows = businessIds.length
    ? await db.select({ businessId: businessMemoryTable.businessId, customers: businessMemoryTable.customers }).from(businessMemoryTable).where(inArray(businessMemoryTable.businessId, businessIds))
    : [];
  return {
    memoryBusinessIds: [...new Set(memoryRows.filter((row) => Array.isArray(row.customers) && row.customers.length > 0).map((row) => row.businessId).filter((value): value is number => typeof value === "number"))],
  };
}

export async function initiateSecureTransfer(userId: number, input: Record<string, unknown>) {
  assertSafePayload(input.metadata ?? {});
  assertSafePayload(input.excludedAssetKeys ?? []);
  let transaction: typeof sggExchangeTransactions.$inferSelect | null = null;
  let listing: typeof sggExchangeListings.$inferSelect | null = null;
  if (input.transactionId) {
    const [tx] = await db.select().from(sggExchangeTransactions).where(eq(sggExchangeTransactions.transactionId, stringValue(input.transactionId))).limit(1);
    if (!tx || tx.sellerUserId !== userId) fail(404, "Marketplace transaction not found for seller");
    if (["completed", "cancelled"].includes(tx.state)) fail(409, "Terminal marketplace transactions cannot start a secure transfer");
    transaction = tx;
    const [listingRow] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.id, tx.listingDbId)).limit(1);
    listing = listingRow ?? null;
  }
  const sellerUserId = transaction?.sellerUserId ?? userId;
  if (sellerUserId !== userId) fail(403, "Only the seller can initiate a secure transfer");
  const buyerUserId = transaction?.buyerUserId ?? Number(input.buyerUserId);
  if (!Number.isInteger(buyerUserId) || buyerUserId <= 0) fail(400, "buyerUserId is required without a marketplace transaction");
  if (buyerUserId === sellerUserId) fail(400, "buyerUserId must differ from the seller");
  const [buyer] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, buyerUserId)).limit(1);
  if (!buyer) fail(404, "Buyer not found");
  let businessIds = ids(input.businessIds);
  if (!businessIds.length && listing) businessIds = ids(objectValue(listing.metadata).includedBusinessIds);
  if (!businessIds.length && listing?.businessId != null) businessIds = [listing.businessId];
  if (!businessIds.length && transaction) {
    const [txListing] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.id, transaction.listingDbId)).limit(1);
    if (txListing?.businessId != null) businessIds = [txListing.businessId];
  }
  if (!businessIds.length && input.businessId != null) businessIds = ids([input.businessId]);
  if (!businessIds.length) fail(400, "At least one business is required");
  const businesses = await loadBusinesses(businessIds);
  if (businesses.length !== businessIds.length || businesses.some((row) => row.ownerId !== sellerUserId)) fail(403, "Every transferred business must currently be owned by the seller");
  const scope = stringValue(input.scope, businessIds.length > 1 ? listing?.listingType === "entire_empire" ? "entire_empire" : "business_portfolio" : "business");
  if (!["business", "business_portfolio", "entire_empire"].includes(scope)) fail(400, "scope must be business, business_portfolio or entire_empire");
  if (scope === "business" && businessIds.length !== 1) fail(400, "business scope requires exactly one business");
  if (scope === "business_portfolio" && businessIds.length < 2) fail(400, "business_portfolio scope requires at least two businesses");
  const amountCents = transaction?.amountCents ?? cents(input.amountCents, "amountCents", true);
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  const canonicalPayload = { transactionDbId: transaction?.id ?? null, businessIds, buyerUserId, scope, amountCents };
  const [existing] = await db.select().from(secureTransfers).where(and(eq(secureTransfers.sellerUserId, sellerUserId), eq(secureTransfers.idempotencyKey, key))).limit(1);
  if (existing) {
    requireSameIdempotentPayload("Secure transfer", { transactionDbId: existing.transactionDbId, businessIds: existing.businessIds, buyerUserId: existing.buyerUserId, scope: existing.scope, amountCents: existing.amountCents }, canonicalPayload);
    return { transfer: existing, duplicate: true };
  }
  if (transaction) {
    const [existingForTx] = await db.select().from(secureTransfers).where(eq(secureTransfers.transactionDbId, transaction.id)).limit(1);
    if (existingForTx) fail(409, "A secure transfer already exists for this marketplace transaction");
  }
  const active = await db.select().from(secureTransfers).where(eq(secureTransfers.sellerUserId, sellerUserId)).orderBy(desc(secureTransfers.createdAt));
  const overlapping = active.find((row) => !["completed", "recovered"].includes(row.state) && ids(row.businessIds).some((businessId) => businessIds.includes(businessId)));
  if (overlapping) fail(409, `Business is already in active secure transfer ${overlapping.transferId}`);
  const manifest = await buildManifest(sellerUserId, businessIds, input);
  const passportSummaries: Array<Record<string, unknown>> = [];
  for (const businessId of businessIds) passportSummaries.push({ businessId, passport: sanitizePassport(await latestPassport(businessId)) });
  const ownershipDomains = classifyTransferOwnershipDomains(manifest, {
    passportSummaries,
    ...(await ownershipDomainEvidence(businessIds)),
  });
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${sellerUserId})`);
    const activeInside = await tx.select().from(secureTransfers).where(eq(secureTransfers.sellerUserId, sellerUserId)).orderBy(desc(secureTransfers.createdAt));
    const overlappingInside = activeInside.find((row) => !["completed", "recovered"].includes(row.state) && ids(row.businessIds).some((businessId) => businessIds.includes(businessId)));
    if (overlappingInside) fail(409, `Business is already in active secure transfer ${overlappingInside.transferId}`);
    const inserted = await tx.insert(secureTransfers).values({
      transferId: id("stx"), transactionDbId: transaction?.id ?? null, listingDbId: transaction?.listingDbId ?? listing?.id ?? null,
      sellerUserId, buyerUserId, scope, primaryBusinessId: businessIds[0], businessIds,
      amountCents, currency: transaction?.currency ?? stringValue(input.currency, "USD").toUpperCase(),
      metadata: { ...objectValue(input.metadata), sandboxOnly: true, liveSettlementDisabled: true, ownershipDomains }, idempotencyKey: key,
    }).onConflictDoNothing().returning();
    let transfer = inserted[0];
    if (!transfer) {
      const [concurrent] = await tx.select().from(secureTransfers).where(and(eq(secureTransfers.sellerUserId, sellerUserId), eq(secureTransfers.idempotencyKey, key))).limit(1);
      if (!concurrent) fail(409, "Secure transfer state changed concurrently");
      requireSameIdempotentPayload("Secure transfer", { transactionDbId: concurrent.transactionDbId, businessIds: concurrent.businessIds, buyerUserId: concurrent.buyerUserId, scope: concurrent.scope, amountCents: concurrent.amountCents }, canonicalPayload);
      return { transfer: concurrent, duplicate: true, items: [], dataRoom: null };
    }
    const items = [];
    for (const row of manifest) {
      const [item] = await tx.insert(secureTransferItems).values({
        itemId: id("sti"), transferDbId: transfer.id, businessId: typeof row.businessId === "number" ? row.businessId : null,
        assetDbId: typeof row.assetDbId === "number" ? row.assetDbId : null, itemType: String(row.itemType), itemKey: String(row.itemKey), name: String(row.name),
        included: row.included === true, transferStatus: row.included === true ? "pending" : "excluded",
        dependencyMap: objectValue(row.dependencyMap), providerRestriction: objectValue(row.providerRestriction), externalReference: typeof row.externalReference === "string" ? row.externalReference : null,
        integrityChecksum: String(row.integrityChecksum), metadata: objectValue(row.metadata),
      }).returning();
      items.push(item!);
    }
    const [dataRoom] = await tx.insert(secureTransferDataRooms).values({
      roomId: id("strm"), transferDbId: transfer.id, sellerUserId, buyerUserId,
      accessScope: { passportSummaries: true, assetManifest: true, financialEvidence: true, securityEvidence: true, secretsIncluded: false },
      confidentialPackage: { passportSummaries, manifestItemCount: items.length, includedItemCount: items.filter((row) => row.included).length, ownershipDomains, secretsIncluded: false, privateMemoryExcluded: true },
    }).returning();
    await transferEvent(transfer.id, userId, "transfer.listed", "listed", { businessIds, scope, itemCount: items.length, ownershipDomainCount: Object.keys(ownershipDomains).length }, tx);
    return { transfer, duplicate: false, items, dataRoom: dataRoom! };
  });
  if (!outcome.duplicate) await notify(buyerUserId, "Secure transfer initiated", "A confidential secure business transfer was initiated.", { transferId: outcome.transfer.transferId }, `secure-transfer-${outcome.transfer.transferId}`);
  return outcome;
}

export async function getSecureTransfer(userId: number, transferId: string) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  const [items, dataRoom, rotations, handoffs, recoveryPoints, events] = await Promise.all([
    db.select().from(secureTransferItems).where(eq(secureTransferItems.transferDbId, transfer.id)).orderBy(asc(secureTransferItems.id)),
    db.select().from(secureTransferDataRooms).where(eq(secureTransferDataRooms.transferDbId, transfer.id)).limit(1),
    db.select().from(secureTransferCredentialRotations).where(eq(secureTransferCredentialRotations.transferDbId, transfer.id)).orderBy(asc(secureTransferCredentialRotations.id)),
    db.select().from(secureTransferKnowledgeHandoffs).where(eq(secureTransferKnowledgeHandoffs.transferDbId, transfer.id)).orderBy(asc(secureTransferKnowledgeHandoffs.id)),
    db.select().from(secureTransferRecoveryPoints).where(eq(secureTransferRecoveryPoints.transferDbId, transfer.id)).orderBy(desc(secureTransferRecoveryPoints.createdAt)),
    db.select().from(secureTransferEvents).where(eq(secureTransferEvents.transferDbId, transfer.id)).orderBy(asc(secureTransferEvents.createdAt)).limit(300),
  ]);
  let visibleDataRoom = dataRoom[0] ?? null;
  if (visibleDataRoom?.status === "access_granted" && isExpired(visibleDataRoom.expiresAt)) {
    const [expiredRoom] = await db.update(secureTransferDataRooms).set({ status: "expired", accessRevokedAt: new Date(), updatedAt: new Date() }).where(and(eq(secureTransferDataRooms.id, visibleDataRoom.id), eq(secureTransferDataRooms.status, "access_granted"))).returning();
    if (expiredRoom) {
      visibleDataRoom = expiredRoom;
      await transferEvent(transfer.id, null, "transfer.data_room_expired", transfer.state, { roomId: expiredRoom.roomId, accessRevoked: true });
    }
  }
  if (visibleDataRoom && userId === transfer.buyerUserId && visibleDataRoom.status !== "access_granted") {
    visibleDataRoom = { ...visibleDataRoom, confidentialPackage: { redacted: true, accessStatus: visibleDataRoom.status, accessRevoked: visibleDataRoom.accessRevokedAt != null, secretsIncluded: false } };
  }
  return { transfer, items, dataRoom: visibleDataRoom, rotations, handoffs, recoveryPoints, events };
}

export async function verifySecureTransfer(userId: number, transferId: string) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireStage(transfer, "listed");
  const businessIds = ids(transfer.businessIds);
  const businesses = await loadBusinesses(businessIds);
  const eligibility = businesses.map((business) => ({
    businessId: business.id,
    ownershipVerified: business.ownerId === transfer.sellerUserId,
    active: business.status === "active",
    transferEligible: business.ownerId === transfer.sellerUserId && business.status === "active",
    legalReviewRequired: true,
    providerRestrictionsRequireCoordination: true,
  }));
  if (businesses.length !== businessIds.length || eligibility.some((row) => !row.transferEligible)) fail(409, "Transfer eligibility verification failed");
  const updated = await transition(transfer, "listed", "verified", { integrity: { ...objectValue(transfer.integrity), ownershipVerification: eligibility, verifiedAt: new Date().toISOString() } }, userId, "transfer.verified", { eligibility });
  return { transfer: updated, eligibility };
}

export async function confirmSecureTransferNegotiation(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireStage(transfer, "verified");
  assertSafePayload(input.negotiationEvidence ?? {});
  let evidence: Record<string, unknown>;
  if (transfer.transactionDbId) {
    const [tx] = await db.select().from(sggExchangeTransactions).where(eq(sggExchangeTransactions.id, transfer.transactionDbId)).limit(1);
    if (!tx) fail(409, "Linked marketplace transaction is missing");
    evidence = { transactionId: tx.transactionId, offerAccepted: tx.offerDbId != null, amountCents: tx.amountCents, marketplaceNegotiationConfirmed: true };
  } else {
    if (objectValue(input.negotiationEvidence).agreed !== true) fail(409, "Direct transfers require explicit negotiation agreement evidence");
    evidence = { ...objectValue(input.negotiationEvidence), directAgreementEvidence: true };
  }
  const updated = await transition(transfer, "verified", "negotiated", { metadata: { ...objectValue(transfer.metadata), negotiationEvidence: evidence } }, userId, "transfer.negotiated", evidence);
  return { transfer: updated, evidence };
}

export async function grantTransferDataRoom(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.sellerUserId !== userId) fail(403, "Only the seller can grant transfer data-room access");
  requireActive(transfer);
  if (!["negotiated", "due_diligence"].includes(transfer.state)) fail(409, "Secure transfer must be negotiated before data-room access is granted");
  assertSafePayload(input.confidentialData ?? {});
  const [room] = await db.select().from(secureTransferDataRooms).where(eq(secureTransferDataRooms.transferDbId, transfer.id)).limit(1);
  if (!room) fail(404, "Transfer data room not found");
  if (room.status === "completed") fail(409, "Completed data-room diligence cannot be reopened");
  if (room.status === "access_granted" && !isExpired(room.expiresAt)) fail(409, "Data-room access is already active");
  const hours = Math.max(1, Math.min(168, Number(input.accessHours ?? 24)));
  const expiresAt = input.expiresAt ? new Date(String(input.expiresAt)) : new Date(Date.now() + hours * 3600_000);
  if (expiresAt.getTime() <= Date.now()) fail(400, "Data-room access must expire in the future");
  const priorStatuses = ["sealed", "expired", "access_granted"].includes(room.status) ? [room.status] : ["sealed"];
  const updated = await db.transaction(async (tx) => {
    const [nextRoom] = await tx.update(secureTransferDataRooms).set({
      status: "access_granted", grantedAt: new Date(), expiresAt, accessRevokedAt: null,
      confidentialPackage: { ...objectValue(room.confidentialPackage), sellerSupplied: objectValue(input.confidentialData), secretsIncluded: false },
      updatedAt: new Date(),
    }).where(and(eq(secureTransferDataRooms.id, room.id), inArray(secureTransferDataRooms.status, priorStatuses))).returning();
    if (!nextRoom) fail(409, "Data-room state changed concurrently");
    let nextTransfer = transfer;
    if (transfer.state === "negotiated") {
      const [advanced] = await tx.update(secureTransfers).set({ state: "due_diligence", updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.state, "negotiated"))).returning();
      if (!advanced) fail(409, "Secure transfer state changed concurrently");
      nextTransfer = advanced;
    }
    await transferEvent(transfer.id, userId, room.status === "expired" ? "transfer.data_room_regranted" : "transfer.data_room_granted", "due_diligence", { expiresAt: expiresAt.toISOString(), timeLimited: true }, tx);
    return { dataRoom: nextRoom, transfer: nextTransfer };
  });
  return updated;
}

export async function completeTransferDataRoom(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.buyerUserId !== userId) fail(403, "Only the buyer can complete transfer due diligence");
  requireStage(transfer, "due_diligence");
  assertSafePayload(input.findings ?? []);
  assertSafePayload(input.riskRegister ?? []);
  if (!arrayValue(input.findings).length) fail(400, "findings are required to complete the transfer data room");
  const [room] = await db.select().from(secureTransferDataRooms).where(eq(secureTransferDataRooms.transferDbId, transfer.id)).limit(1);
  if (!room || room.status !== "access_granted") fail(409, "Data-room access has not been granted");
  if (isExpired(room.expiresAt)) fail(409, "Data-room access has expired");
  const [updated] = await db.update(secureTransferDataRooms).set({
    status: "completed", findings: arrayValue(input.findings).slice(0, 100), riskRegister: arrayValue(input.riskRegister).slice(0, 100), completedAt: new Date(), accessRevokedAt: new Date(), updatedAt: new Date(),
  }).where(and(eq(secureTransferDataRooms.id, room.id), eq(secureTransferDataRooms.status, "access_granted"))).returning();
  if (!updated) fail(409, "Data-room state changed concurrently");
  await transferEvent(transfer.id, userId, "transfer.due_diligence_completed", "due_diligence", { findingsCount: arrayValue(input.findings).length, accessRevoked: true });
  return { dataRoom: updated, transfer };
}

export async function authorizeSecureTransfer(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (!["due_diligence", "authorized"].includes(transfer.state)) fail(409, "Transfer diligence must be completed before authorization");
  requireActive(transfer);
  if (input.approved !== true) fail(400, "approved must be true");
  assertSafePayload(input.evidence ?? {});
  const [room] = await db.select().from(secureTransferDataRooms).where(eq(secureTransferDataRooms.transferDbId, transfer.id)).limit(1);
  if (!room || room.status !== "completed") fail(409, "Confidential transfer data-room diligence must be completed before authorization");
  const role = userId === transfer.buyerUserId ? "buyer" : "seller";
  const current = objectValue(objectValue(transfer.authorization)[role]);
  if (current.approved === true) {
    requireSameIdempotentPayload("Secure transfer authorization", { evidence: current.evidence, scope: current.scope }, { evidence: objectValue(input.evidence), scope: stringValue(input.scope, "secure_transfer") });
    return { transfer, duplicate: true };
  }
  const approval = { approved: true, at: new Date().toISOString(), evidence: objectValue(input.evidence), scope: stringValue(input.scope, "secure_transfer") };
  const rolePath = sql.raw(`'{${role}}'::text[]`);
  await db.update(secureTransfers).set({ authorization: sql`jsonb_set(coalesce("authorization", '{}'::jsonb), ${rolePath}, ${JSON.stringify(approval)}::jsonb, true)`, updatedAt: new Date() }).where(eq(secureTransfers.id, transfer.id));
  const [updated] = await db.select().from(secureTransfers).where(eq(secureTransfers.id, transfer.id)).limit(1);
  const auth = objectValue(updated!.authorization);
  const bothApproved = objectValue(auth.buyer).approved === true && objectValue(auth.seller).approved === true;
  let finalRow = updated!;
  if (bothApproved && updated!.state === "due_diligence") {
    const [next] = await db.update(secureTransfers).set({ state: "authorized", updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.state, "due_diligence"))).returning();
    if (next) finalRow = next;
  }
  await transferEvent(transfer.id, userId, "transfer.authorized", finalRow.state, { role, bothApproved });
  return { transfer: finalRow, bothApproved };
}

export async function recordTransferAgreement(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireStage(transfer, "authorized");
  if (input.approved !== true) fail(403, "Binding sandbox transfer agreement requires explicit approval");
  assertSafePayload(input.terms ?? {});
  const agreement = { approved: true, terms: objectValue(input.terms), recordedByUserId: userId, recordedAt: new Date().toISOString(), sandboxAgreement: true, liveLegalExecutionNotPerformed: true };
  const updated = await transition(transfer, "authorized", "agreement", { agreement }, userId, "transfer.agreement_recorded", { sandboxAgreement: true });
  return { transfer: updated, agreement };
}

export async function verifyTransferPayment(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireStage(transfer, "agreement");
  assertSafePayload(input.paymentEvidence ?? {});
  assertSafePayload(input.escrowContract ?? {});
  if (input.simulationOnly !== true) fail(403, "Live settlement is disabled; payment verification evidence must be simulationOnly");
  const amountCents = cents(input.amountCents ?? transfer.amountCents)!;
  if (transfer.amountCents != null && amountCents !== transfer.amountCents) fail(409, "Payment amount does not exactly match the transfer agreement amount");
  const provider = stringValue(input.provider, "sandbox_third_party_provider");
  const reference = stringValue(input.providerReference);
  if (!reference) fail(400, "providerReference is required for third-party payment verification");
  const escrow = objectValue(input.escrowContract);
  if (Object.keys(escrow).length && escrow.simulationOnly !== true) fail(403, "Escrow contract evidence must remain simulation-only");
  const [settings] = await db.select().from(sggExchangeMonetizationSettings).where(eq(sggExchangeMonetizationSettings.scopeKey, "global")).limit(1);
  const commissionCents = settings?.businessCommissionBps == null ? null : Math.round((amountCents * settings.businessCommissionBps) / 10000);
  const fraudFlags = [
    ...(transfer.amountCents != null && amountCents !== transfer.amountCents ? ["amount_mismatch"] : []),
    ...(provider.includes("sandbox") ? [] : ["provider_review_required"]),
  ];
  const paymentVerification = { provider, providerReference: reference, amountCents, currency: transfer.currency, verifiedAt: new Date().toISOString(), simulationOnly: true, liveSettlementExecuted: false, unlicensedCustodyCreated: false };
  const financialControls = { exactCentAccounting: true, amountCents, commissionCents, reconciliationStatus: "sandbox_reconciled", refundStatus: "none", disputeStatus: transfer.disputeStatus ?? "none", fraudMonitoring: { status: fraudFlags.length ? "review_required" : "clear", flags: fraudFlags }, liveSettlementDisabled: true };
  const updated = await transition(transfer, "agreement", "payment_verification", { paymentVerification, escrowContract: { ...escrow, custodyExecution: "third_party_evidence_only" }, financialControls }, userId, "transfer.payment_verified", { provider, amountCents, simulationOnly: true });
  return { transfer: updated, paymentVerification, financialControls };
}

async function collectTransferState(query: any, sellerUserId: number, businessIds: number[], lockRows = false) {
  const lock = <T>(select: T): T => lockRows ? (select as any).for("update") : select;
  const [businesses, connections, assets, importRows, memoryRows] = await Promise.all([
    lock(query.select().from(businessesTable).where(inArray(businessesTable.id, businessIds)).orderBy(asc(businessesTable.id))),
    lock(query.select().from(businessConnectionsTable).where(inArray(businessConnectionsTable.businessId, businessIds)).orderBy(asc(businessConnectionsTable.id))),
    lock(query.select().from(canonicalAssets).where(and(eq(canonicalAssets.userId, sellerUserId), inArray(canonicalAssets.businessId, businessIds))).orderBy(asc(canonicalAssets.id))),
    lock(query.select().from(businessImportsTable).where(and(eq(businessImportsTable.userId, sellerUserId), inArray(businessImportsTable.businessId, businessIds))).orderBy(asc(businessImportsTable.id))),
    lock(query.select().from(businessMemoryTable).where(inArray(businessMemoryTable.businessId, businessIds)).orderBy(asc(businessMemoryTable.id))),
  ]);
  const ownershipSnapshot: Record<string, unknown> = Object.fromEntries(businesses.map((row: typeof businessesTable.$inferSelect) => [row.id, { ownerId: row.ownerId, status: row.status, updatedAt: row.updatedAt } ]));
  ownershipSnapshot._imports = Object.fromEntries(importRows.map((row: typeof businessImportsTable.$inferSelect) => [row.id, { status: row.status, mode: row.mode, lifecycleStage: row.lifecycleStage } ]));
  ownershipSnapshot._businessMemory = Object.fromEntries(memoryRows.map((row: typeof businessMemoryTable.$inferSelect) => [row.id, { ownerUserId: row.ownerUserId, governanceStatus: row.governanceStatus } ]));
  const connectionSnapshot = Object.fromEntries(connections.map((row: typeof businessConnectionsTable.$inferSelect) => [row.id, { userCredentialId: row.userCredentialId, status: row.status, metadata: row.metadata } ]));
  const assetSnapshot = Object.fromEntries(assets.map((row: typeof canonicalAssets.$inferSelect) => [row.id, { userId: row.userId, businessId: row.businessId, status: row.status } ]));
  return { businesses, connections, assets, importRows, memoryRows, ownershipSnapshot, connectionSnapshot, assetSnapshot };
}

export async function prepareSecureTransfer(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.sellerUserId !== userId) fail(403, "Only the seller can execute this transfer preparation or access-control step");
  requireStage(transfer, "payment_verification");
  assertSafePayload(input.planNotes ?? {});
  assertSafePayload(input.transferLegalEvidence ?? {});
  const businessIds = ids(transfer.businessIds);
  const [items, state] = await Promise.all([
    db.select().from(secureTransferItems).where(eq(secureTransferItems.transferDbId, transfer.id)),
    collectTransferState(db, transfer.sellerUserId, businessIds),
  ]);
  const { connections, ownershipSnapshot, connectionSnapshot, assetSnapshot } = state;
  const passportSummaries: Array<Record<string, unknown>> = [];
  for (const businessId of businessIds) passportSummaries.push({ businessId, passport: sanitizePassport(await latestPassport(businessId)) });
  const ownershipDomains = classifyTransferOwnershipDomains(items, {
    passportSummaries,
    ...(await ownershipDomainEvidence(businessIds)),
  });
  const requiredEvidenceDomains = requiredTransferEvidenceDomains(ownershipDomains);
  const transferLegalEvidence = objectValue(input.transferLegalEvidence);
  if (requiredEvidenceDomains.length) {
    const rawCovers = arrayValue(transferLegalEvidence.covers).map(String);
    const validDomains = new Set(Object.keys(ownershipDomains));
    if (rawCovers.length > validDomains.size || rawCovers.some((domain) => !validDomains.has(domain))) fail(400, "transferLegalEvidence.covers must contain only known ownership-transfer domains");
    if (stringValue(transferLegalEvidence.evidenceReference).length > 500) fail(400, "transferLegalEvidence.evidenceReference must be at most 500 characters");
    const covers = new Set(rawCovers);
    const missingCoverage = requiredEvidenceDomains.filter((domain) => !covers.has(domain));
    const providerEvidenceRequired = requiredEvidenceDomains.some((domain) => ownershipDomains[domain]?.providerSupportEvidenceRequired === true);
    if (transferLegalEvidence.legalApprovalConfirmed !== true) fail(403, `Legal approval evidence is required for ownership-transfer domains: ${requiredEvidenceDomains.join(", ")}`);
    if (providerEvidenceRequired && transferLegalEvidence.providerSupportVerified !== true) fail(403, "Verified provider-support evidence is required before included external platform accounts or provider-controlled assets can be prepared for transfer");
    if (!stringValue(transferLegalEvidence.evidenceReference)) fail(400, "transferLegalEvidence.evidenceReference is required for controlled transfer preparation");
    if (missingCoverage.length) fail(403, `transferLegalEvidence.covers must include: ${missingCoverage.join(", ")}`);
  }
  const plan = {
    includedItems: items.filter((row) => row.included).map((row) => row.itemKey),
    excludedItems: items.filter((row) => !row.included).map((row) => row.itemKey),
    dependencyMap: Object.fromEntries(items.map((row) => [row.itemKey, row.dependencyMap])),
    providerCoordination: connections.map((row: any) => ({ connectionId: row.id, platformName: row.platformName, externalMutationExecuted: false, providerRestrictionsRespected: true })),
    ownershipDomains,
    requiredEvidenceDomains,
    legalAndProviderEvidence: requiredEvidenceDomains.length ? {
      legalApprovalConfirmed: transferLegalEvidence.legalApprovalConfirmed === true,
      providerSupportVerified: transferLegalEvidence.providerSupportVerified === true,
      evidenceReference: stringValue(transferLegalEvidence.evidenceReference),
      controlledAttestationOnly: true,
      externalVerificationExecuted: false,
    } : null,
    planNotes: objectValue(input.planNotes),
    backupPrepared: true,
    recoveryAvailable: true,
  };
  const integrityChecksum = hash({ ownershipSnapshot, connectionSnapshot, assetSnapshot, plan });
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(secureTransfers).set({
      state: "transfer_preparation", transferPlan: plan, backupSummary: { prepared: true, sandboxBackup: true, integrityChecksum, preparedAt: new Date().toISOString() }, integrity: { ...objectValue(transfer.integrity), preparationChecksum: integrityChecksum }, updatedAt: new Date(),
    }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.state, "payment_verification"))).returning();
    if (!row) fail(409, "Secure transfer state changed concurrently");
    await tx.insert(secureTransferRecoveryPoints).values({
      recoveryPointId: id("strp"), transferDbId: transfer.id, checkpointStage: "pre_transfer", ownershipSnapshot, connectionSnapshot, assetSnapshot, integrityChecksum,
    }).onConflictDoNothing();
    await transferEvent(transfer.id, userId, "transfer.prepared", "transfer_preparation", { integrityChecksum, itemCount: items.length }, tx);
    return row;
  });
  return { transfer: updated, transferPlan: plan, integrityChecksum };
}

async function buildKnowledgeHandoff(transfer: typeof secureTransfers.$inferSelect, businessId: number, tx: any) {
  const passport = await latestPassport(businessId);
  const [memory] = await tx.select().from(businessMemoryTable).where(eq(businessMemoryTable.businessId, businessId)).limit(1);
  const knowledgePackage = {
    businessId,
    architecture: objectValue(passport?.architecture),
    infrastructure: objectValue(passport?.infrastructure),
    automation: objectValue(passport?.automation),
    integrations: objectValue(passport?.integrations),
    performance: objectValue(passport?.performance),
    security: objectValue(passport?.security),
    maintenance: objectValue(passport?.maintenance),
    technicalDebt: objectValue(passport?.technicalDebt),
    verifiedPerformance: objectValue(passport?.financials),
    businessMemory: memory ? { products: memory.products, services: memory.services, customerCount: Array.isArray(memory.customers) ? memory.customers.length : 0, customerDetailsExcludedForPrivacy: true, competitors: memory.competitors, marketingStrategy: memory.marketingStrategy, seoStrategy: memory.seoStrategy, automationStrategy: memory.automationStrategy } : {},
    transferContext: { scope: transfer.scope, transferId: transfer.transferId },
  };
  const payloadHash = hash(knowledgePackage);
  const content = JSON.stringify({ contractVersion: CONTRACT_VERSION, businessId, knowledgePackage, privacy: { sellerPrivateMemoryExcluded: true, privateConversationsExcluded: true, credentialsExcluded: true, buyerExistingIntelligencePreserved: true } });
  const [entry] = await tx.insert(ashKnowledgeEntriesTable).values({
    userId: transfer.buyerUserId,
    scope: "business",
    businessId,
    category: "business_research",
    title: `Secure transfer handoff for business ${businessId}`,
    content,
    tags: ["secure-transfer", "business-handoff"],
    keyFindings: ["Authorized business-specific architecture, workflows, maintenance requirements, dependencies, strategy and verified performance were transferred without seller private memory."],
    sources: [{ label: "secure-transfer-passport-and-business-memory", reliability: 90 }],
    metadata: { transferId: transfer.transferId, payloadHash, additiveOnly: true },
    importanceScore: 80,
    confidenceScore: 90,
    ownerUserId: transfer.buyerUserId,
    sourceEngine: "secure_transfer",
    createdByUserId: transfer.buyerUserId,
    updatedByUserId: transfer.buyerUserId,
  }).returning();
  const inserted = await tx.insert(secureTransferKnowledgeHandoffs).values({
    handoffId: id("stkh"), transferDbId: transfer.id, businessId, payloadHash,
    includedCategories: ["architecture", "workflows", "maintenance_requirements", "dependencies", "strategy", "verified_performance"],
    excludedCategories: ["seller_private_memory", "private_conversations", "private_credentials", "unrelated_account_information"],
    buyerKnowledgeEntryId: entry!.id,
    preservationEvidence: { buyerExistingIntelligencePreserved: true, additiveEntryCreated: true, noSellerMemoryCopied: true },
    status: "completed", completedAt: new Date(),
  }).onConflictDoNothing().returning();
  if (!inserted[0]) {
    const [existing] = await tx.select().from(secureTransferKnowledgeHandoffs).where(and(eq(secureTransferKnowledgeHandoffs.transferDbId, transfer.id), eq(secureTransferKnowledgeHandoffs.businessId, businessId))).limit(1);
    return existing!;
  }
  return inserted[0];
}

export async function executeSecureAssetTransfer(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.sellerUserId !== userId) fail(403, "Only the seller can execute this transfer preparation or access-control step");
  requireStage(transfer, "transfer_preparation");
  if (input.authorized !== true) fail(403, "Asset transfer requires explicit execution authorization");
  if (input.simulationOnly !== true) fail(403, "Asset transfer execution is limited to authorized sandbox/internal platform records");
  const businessIds = ids(transfer.businessIds);
  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(secureTransfers).where(eq(secureTransfers.id, transfer.id)).for("update").limit(1);
    if (!locked || locked.state !== "transfer_preparation") fail(409, "Secure transfer state changed concurrently");
    for (const businessId of businessIds) {
      const [business] = await tx.select().from(businessesTable).where(eq(businessesTable.id, businessId)).for("update").limit(1);
      if (!business || business.ownerId !== transfer.sellerUserId) fail(409, `Business ${businessId} ownership changed before transfer`);
    }
    const [recoveryPoint] = await tx.select().from(secureTransferRecoveryPoints).where(and(eq(secureTransferRecoveryPoints.transferDbId, transfer.id), eq(secureTransferRecoveryPoints.checkpointStage, "pre_transfer"))).limit(1);
    if (!recoveryPoint) fail(409, "Pre-transfer recovery point is required before asset transfer");
    const currentState = await collectTransferState(tx, transfer.sellerUserId, businessIds, true);
    const currentChecksum = hash({ ownershipSnapshot: currentState.ownershipSnapshot, connectionSnapshot: currentState.connectionSnapshot, assetSnapshot: currentState.assetSnapshot, plan: objectValue(transfer.transferPlan) });
    if (currentChecksum !== recoveryPoint.integrityChecksum) fail(409, "Pre-transfer integrity verification failed; transfer state changed after backup preparation");
    const manifestItems = await tx.select().from(secureTransferItems).where(eq(secureTransferItems.transferDbId, transfer.id));
    const transferableAssetIds = prefixedItemIds(manifestItems, "canonical:");
    const transferableConnectionIds = prefixedItemIds(manifestItems, "connection:");
    if (transferableAssetIds.length) {
      const lockedAssets = await tx.select().from(canonicalAssets).where(inArray(canonicalAssets.id, transferableAssetIds)).for("update");
      if (lockedAssets.length !== transferableAssetIds.length || lockedAssets.some((row) => row.userId !== transfer.sellerUserId || row.businessId == null || !businessIds.includes(row.businessId))) {
        fail(409, "An included transferable asset changed ownership before transfer");
      }
    }
    if (transferableConnectionIds.length) {
      const lockedConnections = await tx.select().from(businessConnectionsTable).where(inArray(businessConnectionsTable.id, transferableConnectionIds)).for("update");
      if (lockedConnections.length !== transferableConnectionIds.length || lockedConnections.some((row) => !businessIds.includes(row.businessId))) {
        fail(409, "An included provider connection changed before transfer");
      }
    }
    await tx.update(businessesTable).set({ ownerId: transfer.buyerUserId, updatedAt: new Date() }).where(inArray(businessesTable.id, businessIds));
    if (transferableAssetIds.length) await tx.update(canonicalAssets).set({ userId: transfer.buyerUserId, updatedAt: new Date() }).where(and(eq(canonicalAssets.userId, transfer.sellerUserId), inArray(canonicalAssets.id, transferableAssetIds)));
    await tx.update(businessMemoryTable).set({ ownerUserId: transfer.buyerUserId, updatedByUserId: transfer.buyerUserId, updatedAt: new Date() }).where(inArray(businessMemoryTable.businessId, businessIds));
    if (transferableConnectionIds.length) await tx.update(businessConnectionsTable).set({ userCredentialId: null, status: "needs_reconnect", updatedAt: new Date() }).where(inArray(businessConnectionsTable.id, transferableConnectionIds));
    await tx.update(businessImportsTable).set({ status: "transfer_revoked", updatedAt: new Date() }).where(and(eq(businessImportsTable.userId, transfer.sellerUserId), inArray(businessImportsTable.businessId, businessIds)));
    await tx.update(secureTransferItems).set({ transferStatus: "transferred", transferredAt: new Date(), updatedAt: new Date() }).where(and(eq(secureTransferItems.transferDbId, transfer.id), eq(secureTransferItems.included, true)));
    await tx.update(secureTransferItems).set({ transferStatus: "excluded_preserved", updatedAt: new Date() }).where(and(eq(secureTransferItems.transferDbId, transfer.id), eq(secureTransferItems.included, false)));
    const handoffs = [];
    for (const businessId of businessIds) handoffs.push(await buildKnowledgeHandoff(transfer, businessId, tx));
    const [updated] = await tx.update(secureTransfers).set({ state: "asset_transfer", completionEvidence: { ...objectValue(transfer.completionEvidence), internalOwnershipReassigned: true, externalOwnershipMutationExecuted: false, assetTransferAt: new Date().toISOString() }, updatedAt: new Date() }).where(eq(secureTransfers.id, transfer.id)).returning();
    await transferEvent(transfer.id, userId, "transfer.assets_transferred", "asset_transfer", { businessIds, handoffCount: handoffs.length, externalProviderMutationExecuted: false }, tx);
    return { transfer: updated!, handoffs };
  });
  return outcome;
}

export async function rotateTransferAccess(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.sellerUserId !== userId) fail(403, "Only the seller can execute this transfer preparation or access-control step");
  requireStage(transfer, "asset_transfer");
  if (input.authorized !== true) fail(403, "Credential rotation and seller access revocation require explicit authorization");
  const [recoveryPoint] = await db.select().from(secureTransferRecoveryPoints).where(and(eq(secureTransferRecoveryPoints.transferDbId, transfer.id), eq(secureTransferRecoveryPoints.checkpointStage, "pre_transfer"))).limit(1);
  if (!recoveryPoint) fail(409, "Pre-transfer recovery point is required before access rotation");
  const connections = Object.entries(objectValue(recoveryPoint.connectionSnapshot));
  const businessIds = ids(transfer.businessIds);
  const allConnectionRows = businessIds.length ? await db.select().from(businessConnectionsTable).where(inArray(businessConnectionsTable.businessId, businessIds)) : [];
  const manifestItems = await db.select().from(secureTransferItems).where(eq(secureTransferItems.transferDbId, transfer.id));
  const transferableConnectionIds = new Set(prefixedItemIds(manifestItems, "connection:"));
  const connectionRows = allConnectionRows.filter((row) => transferableConnectionIds.has(row.id));
  const outcome = await db.transaction(async (tx) => {
    const rotations = [];
    for (const connection of connectionRows) {
      const snap = objectValue(objectValue(recoveryPoint.connectionSnapshot)[connection.id]);
      const inserted = await tx.insert(secureTransferCredentialRotations).values({
        rotationId: id("stcr"), transferDbId: transfer.id, businessConnectionDbId: connection.id, businessId: connection.businessId,
        platformName: connection.platformName, sellerCredentialRefId: typeof snap.userCredentialId === "number" ? snap.userCredentialId : null,
        rotationStatus: "rotated_sandbox", providerTransferStatus: "coordination_recorded_no_external_mutation", sellerAccessRevoked: true,
        buyerReconnectionStatus: "pending", rotationEvidence: { credentialValueCopied: false, sellerReferenceDetached: true, buyerMustReconnect: true, rotationAt: new Date().toISOString() }, rotatedAt: new Date(),
      }).onConflictDoNothing().returning();
      if (inserted[0]) rotations.push(inserted[0]);
      else {
        const [existing] = await tx.select().from(secureTransferCredentialRotations).where(and(eq(secureTransferCredentialRotations.transferDbId, transfer.id), eq(secureTransferCredentialRotations.businessConnectionDbId, connection.id))).limit(1);
        if (existing) rotations.push(existing);
      }
    }
    const [updated] = await tx.update(secureTransfers).set({ state: "access_rotation", completionEvidence: { ...objectValue(transfer.completionEvidence), credentialRotationCount: rotations.length, sellerAccessRevoked: true, buyerReconnectionPending: rotations.length > 0 }, updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.state, "asset_transfer"))).returning();
    if (!updated) fail(409, "Secure transfer state changed concurrently");
    await transferEvent(transfer.id, userId, "transfer.access_rotated", "access_rotation", { rotationCount: rotations.length, sellerAccessRevoked: true, secretsCopied: false }, tx);
    return { transfer: updated, rotations };
  });
  return outcome;
}

export async function acceptSecureTransfer(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.buyerUserId !== userId) fail(403, "Only the buyer can accept the transferred business");
  requireStage(transfer, "access_rotation");
  if (input.accepted !== true) fail(400, "accepted must be true");
  assertSafePayload(input.acceptanceEvidence ?? {});
  const reconnections = arrayValue(input.integrationReconnections).slice(0, 100);
  await db.transaction(async (tx) => {
    for (const item of reconnections) {
      const obj = objectValue(item);
      const rotationId = stringValue(obj.rotationId);
      if (!rotationId) continue;
      const status = stringValue(obj.status, "reconnected_sandbox");
      if (!["pending", "reconnected_sandbox", "provider_review_required"].includes(status)) fail(400, "Invalid buyer reconnection status");
      await tx.update(secureTransferCredentialRotations).set({ buyerReconnectionStatus: status, reconnectedAt: status === "reconnected_sandbox" ? new Date() : null, updatedAt: new Date() }).where(and(eq(secureTransferCredentialRotations.transferDbId, transfer.id), eq(secureTransferCredentialRotations.rotationId, rotationId)));
    }
  });
  const acceptance = { accepted: true, at: new Date().toISOString(), evidence: objectValue(input.acceptanceEvidence), externalProviderMutationExecuted: false };
  const updated = await transition(transfer, "access_rotation", "buyer_acceptance", { completionEvidence: { ...objectValue(transfer.completionEvidence), buyerAcceptance: acceptance } }, userId, "transfer.buyer_accepted", acceptance);
  return { transfer: updated, acceptance };
}

export async function completeSecureTransfer(userId: number, transferId: string, marketplaceFinalizationEvidence?: Record<string, unknown>) {
  if (marketplaceFinalizationEvidence) assertSafePayload(marketplaceFinalizationEvidence);
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireStage(transfer, "buyer_acceptance");
  if (transfer.transactionDbId) {
    const [marketplaceTransaction] = await db.select().from(sggExchangeTransactions).where(eq(sggExchangeTransactions.id, transfer.transactionDbId)).limit(1);
    if (!marketplaceTransaction || marketplaceTransaction.state !== "settlement_pending") fail(409, "Linked marketplace transaction must complete authorization and due diligence before secure-transfer completion");
    if (marketplaceFinalizationEvidence?.finalTransferAuthorization !== true) fail(403, "Linked marketplace secure-transfer completion requires explicit final transfer authorization");
  }
  const businessIds = ids(transfer.businessIds);
  const businesses = await loadBusinesses(businessIds);
  if (businesses.some((row) => row.ownerId !== transfer.buyerUserId)) fail(409, "Transferred businesses are not owned by the buyer");
  const handoffs = await db.select().from(secureTransferKnowledgeHandoffs).where(eq(secureTransferKnowledgeHandoffs.transferDbId, transfer.id));
  if (handoffs.length !== businessIds.length || handoffs.some((row) => row.status !== "completed")) fail(409, "ASH knowledge handoff is incomplete");
  const rotations = await db.select().from(secureTransferCredentialRotations).where(eq(secureTransferCredentialRotations.transferDbId, transfer.id));
  if (rotations.some((row) => !row.sellerAccessRevoked)) fail(409, "Seller access revocation is incomplete");
  if (rotations.some((row) => row.buyerReconnectionStatus === "pending")) fail(409, "Buyer integration reconnection is incomplete");
  const completionEvidence = { ...objectValue(transfer.completionEvidence), completedAt: new Date().toISOString(), sandboxInternalTransferCompleted: true, realMoneySettlementExecuted: false, externalOwnershipMutationExecuted: false, privacyProtected: true };
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(secureTransfers).set({ state: "completed", completedAt: new Date(), completionEvidence, updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.state, "buyer_acceptance"))).returning();
    if (!row) fail(409, "Secure transfer state changed concurrently");
    if (transfer.transactionDbId) {
      const [completedMarketplaceTransaction] = await tx.update(sggExchangeTransactions).set({ state: "completed", completedAt: new Date(), transferEvidence: { secureTransferId: transfer.transferId, simulationOnly: true, realMoneySettlementExecuted: false, externalOwnershipMutationExecuted: false, ...(marketplaceFinalizationEvidence ? { marketplaceFinalizationEvidence, finalizedAt: new Date().toISOString() } : {}) }, updatedAt: new Date() }).where(and(eq(sggExchangeTransactions.id, transfer.transactionDbId), eq(sggExchangeTransactions.state, "settlement_pending"))).returning({ id: sggExchangeTransactions.id });
      if (!completedMarketplaceTransaction) fail(409, "Linked marketplace transaction state changed concurrently before completion");
    }
    if (transfer.listingDbId) await tx.update(sggExchangeListings).set({ status: "sold", updatedAt: new Date() }).where(eq(sggExchangeListings.id, transfer.listingDbId));
    if (transfer.transactionDbId) await tx.update(sggExchangeProfiles).set({ completedSalesCount: sql`completed_sales_count + 1`, updatedAt: new Date() }).where(and(eq(sggExchangeProfiles.userId, transfer.sellerUserId), eq(sggExchangeProfiles.role, "seller")));
    await transferEvent(transfer.id, userId, "transfer.completed", "completed", { businessIds, privacyProtected: true }, tx);
    return row;
  });
  await notify(transfer.sellerUserId, "Secure transfer completed", "The authorized sandbox business transfer completed without external provider or real-money mutation.", { transferId }, `secure-complete-seller-${transferId}`);
  await notify(transfer.buyerUserId, "Secure transfer completed", "The authorized sandbox business transfer completed without external provider or real-money mutation.", { transferId }, `secure-complete-buyer-${transferId}`);
  return { transfer: updated, completionEvidence };
}

export async function recordTransferRefund(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireActive(transfer);
  if (!objectValue(transfer.paymentVerification).providerReference) fail(409, "Payment verification is required before refund evidence can be recorded");
  if (input.simulationOnly !== true) fail(403, "Refund evidence must remain simulation-only; no payment mutation is executed");
  assertSafePayload(input.evidence ?? {});
  const amountCents = cents(input.amountCents)!;
  if (amountCents <= 0) fail(400, "amountCents must be positive");
  const providerReference = stringValue(input.providerReference);
  const reason = stringValue(input.reason);
  if (!providerReference || !reason) fail(400, "providerReference and reason are required");
  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(secureTransfers).where(eq(secureTransfers.id, transfer.id)).for("update").limit(1);
    if (!locked) fail(404, "Secure transfer not found");
    const controls = objectValue(locked.financialControls);
    const verifiedAmount = Number(objectValue(locked.paymentVerification).amountCents ?? locked.amountCents ?? 0);
    const refunds = arrayValue(controls.refunds).map(objectValue);
    const alreadyRefunded = refunds.reduce((sum, row) => sum + Number(row.amountCents ?? 0), 0);
    if (alreadyRefunded + amountCents > verifiedAmount) fail(409, "Refund amount exceeds verified payment amount using exact-cent accounting");
    const refund = { amountCents, currency: locked.currency, providerReference, reason, evidence: objectValue(input.evidence), simulationOnly: true, paymentMutationExecuted: false, recordedByUserId: userId, recordedAt: new Date().toISOString() };
    const nextRefunds = [...refunds, refund];
    const totalRefunded = alreadyRefunded + amountCents;
    const nextControls = { ...controls, refunds: nextRefunds, refundStatus: totalRefunded === verifiedAmount ? "refunded_full_sandbox" : "refunded_partial_sandbox", exactCentAccounting: true, liveSettlementDisabled: true };
    const [updated] = await tx.update(secureTransfers).set({ financialControls: nextControls, updatedAt: new Date() }).where(eq(secureTransfers.id, transfer.id)).returning();
    await transferEvent(transfer.id, userId, "transfer.refund_recorded", transfer.state, { amountCents, totalRefunded, paymentMutationExecuted: false }, tx);
    return { transfer: updated!, refund, totalRefundedCents: totalRefunded };
  });
  return outcome;
}

async function performRecovery(transfer: typeof secureTransfers.$inferSelect, actorUserId: number, reason: string) {
  if (transfer.state === "completed") fail(409, "Completed transfers cannot be recovered through the pre-completion recovery path");
  const [point] = await db.select().from(secureTransferRecoveryPoints).where(and(eq(secureTransferRecoveryPoints.transferDbId, transfer.id), eq(secureTransferRecoveryPoints.checkpointStage, "pre_transfer"), eq(secureTransferRecoveryPoints.status, "available"))).limit(1);
  if (!point) {
    if (["asset_transfer", "access_rotation", "buyer_acceptance"].includes(transfer.state)) fail(404, "No available pre-transfer recovery point");
    return db.transaction(async (tx) => {
      const [row] = await tx.update(secureTransfers).set({ state: "recovered", recovery: { recoveredAt: new Date().toISOString(), reason, noAssetTransferExecuted: true, externalOwnershipMutationExecuted: false }, updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), inArray(secureTransfers.state, ["listed", "verified", "negotiated", "due_diligence", "authorized", "agreement", "payment_verification", "transfer_preparation"]))).returning();
      if (!row) fail(409, "Secure transfer state changed concurrently before recovery");
      await tx.update(secureTransferItems).set({ transferStatus: "recovery_restored", updatedAt: new Date() }).where(eq(secureTransferItems.transferDbId, transfer.id));
      await transferEvent(transfer.id, actorUserId, "transfer.recovered", "recovered", { reason, noAssetTransferExecuted: true }, tx);
      return row;
    });
  }
  const ownership = objectValue(point.ownershipSnapshot);
  const connectionSnapshot = objectValue(point.connectionSnapshot);
  const assetSnapshot = objectValue(point.assetSnapshot);
  const recovered = await db.transaction(async (tx) => {
    for (const [businessId, snap] of Object.entries(ownership)) {
      if (businessId.startsWith("_")) continue;
      await tx.update(businessesTable).set({ ownerId: Number(objectValue(snap).ownerId), updatedAt: new Date() }).where(eq(businessesTable.id, Number(businessId)));
    }
    for (const [importId, snap] of Object.entries(objectValue(ownership._imports))) {
      await tx.update(businessImportsTable).set({ status: stringValue(objectValue(snap).status, "active"), mode: stringValue(objectValue(snap).mode, "read_only"), lifecycleStage: stringValue(objectValue(snap).lifecycleStage, "connect"), updatedAt: new Date() }).where(eq(businessImportsTable.id, Number(importId)));
    }
    for (const [memoryId, snap] of Object.entries(objectValue(ownership._businessMemory))) {
      await tx.update(businessMemoryTable).set({ ownerUserId: Number(objectValue(snap).ownerUserId), governanceStatus: stringValue(objectValue(snap).governanceStatus, "active"), updatedAt: new Date() }).where(eq(businessMemoryTable.id, Number(memoryId)));
    }
    const manifestItems = await tx.select().from(secureTransferItems).where(eq(secureTransferItems.transferDbId, transfer.id));
    const transferableAssetIds = new Set(prefixedItemIds(manifestItems, "canonical:"));
    const transferableConnectionIds = new Set(prefixedItemIds(manifestItems, "connection:"));
    for (const [assetId, snap] of Object.entries(assetSnapshot)) {
      if (!transferableAssetIds.has(Number(assetId))) continue;
      await tx.update(canonicalAssets).set({ userId: Number(objectValue(snap).userId), businessId: objectValue(snap).businessId == null ? null : Number(objectValue(snap).businessId), updatedAt: new Date() }).where(eq(canonicalAssets.id, Number(assetId)));
    }
    for (const [connectionId, snap] of Object.entries(connectionSnapshot)) {
      if (!transferableConnectionIds.has(Number(connectionId))) continue;
      await tx.update(businessConnectionsTable).set({ userCredentialId: objectValue(snap).userCredentialId == null ? null : Number(objectValue(snap).userCredentialId), status: stringValue(objectValue(snap).status, "pending"), updatedAt: new Date() }).where(eq(businessConnectionsTable.id, Number(connectionId)));
    }
    await tx.update(secureTransferItems).set({ transferStatus: "recovery_restored", updatedAt: new Date() }).where(eq(secureTransferItems.transferDbId, transfer.id));
    await tx.update(secureTransferCredentialRotations).set({ rotationStatus: "recovery_reverted", sellerAccessRevoked: false, buyerReconnectionStatus: "recovery_reverted", updatedAt: new Date() }).where(eq(secureTransferCredentialRotations.transferDbId, transfer.id));
    const handoffs = await tx.select().from(secureTransferKnowledgeHandoffs).where(eq(secureTransferKnowledgeHandoffs.transferDbId, transfer.id));
    for (const handoff of handoffs) {
      if (handoff.buyerKnowledgeEntryId != null) {
        await tx.update(ashKnowledgeEntriesTable).set({ governanceStatus: "archived", metadata: sql`jsonb_set(coalesce(${ashKnowledgeEntriesTable.metadata}, '{}'::jsonb), '{recovery}'::text[], ${JSON.stringify({ transferId: transfer.transferId, archivedBecauseTransferRecovered: true })}::jsonb, true)`, updatedAt: new Date() }).where(and(eq(ashKnowledgeEntriesTable.id, handoff.buyerKnowledgeEntryId), eq(ashKnowledgeEntriesTable.userId, transfer.buyerUserId)));
      }
    }
    await tx.update(secureTransferKnowledgeHandoffs).set({ status: "recovery_revoked", preservationEvidence: sql`jsonb_set(coalesce(${secureTransferKnowledgeHandoffs.preservationEvidence}, '{}'::jsonb), '{buyerKnowledgeArchived}'::text[], 'true'::jsonb, true)` }).where(eq(secureTransferKnowledgeHandoffs.transferDbId, transfer.id));
    await tx.update(secureTransferRecoveryPoints).set({ status: "used", usedAt: new Date() }).where(eq(secureTransferRecoveryPoints.id, point.id));
    const [row] = await tx.update(secureTransfers).set({ state: "recovered", recovery: { recoveredAt: new Date().toISOString(), reason, recoveryPointId: point.recoveryPointId, externalOwnershipMutationExecuted: false }, updatedAt: new Date() }).where(eq(secureTransfers.id, transfer.id)).returning();
    await transferEvent(transfer.id, actorUserId, "transfer.recovered", "recovered", { reason, recoveryPointId: point.recoveryPointId }, tx);
    return row!;
  });
  return recovered;
}

export async function recoverSecureTransfer(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  if (transfer.sellerUserId !== userId) fail(403, "Only the seller can directly invoke pre-dispute recovery; buyer disputes require admin resolution");
  if (["asset_transfer", "access_rotation", "buyer_acceptance"].includes(transfer.state)) fail(403, "Recovery after asset reassignment requires a dispute and administrator resolution");
  if (transfer.state === "recovered") return { transfer, duplicate: true };
  const reason = stringValue(input.reason);
  if (!reason) fail(400, "reason is required for recovery");
  const recovered = await performRecovery(transfer, userId, reason);
  return { transfer: recovered, duplicate: false };
}

export async function disputeSecureTransfer(userId: number, transferId: string, input: Record<string, unknown>) {
  const transfer = await loadParticipantTransfer(userId, transferId);
  requireActive(transfer);
  const reason = stringValue(input.reason);
  if (!reason) fail(400, "reason is required");
  const [updated] = await db.update(secureTransfers).set({ disputeStatus: "open", disputeReason: reason, updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), sql`${secureTransfers.disputeStatus} is null`)).returning();
  if (!updated) fail(409, "Transfer dispute state changed concurrently");
  await transferEvent(transfer.id, userId, "transfer.disputed", transfer.state, { reason });
  return { transfer: updated };
}

export async function resolveSecureTransferDispute(userId: number, transferId: string, input: Record<string, unknown>, admin = false) {
  if (!admin) fail(403, "Transfer dispute resolution requires an administrator");
  const [transfer] = await db.select().from(secureTransfers).where(eq(secureTransfers.transferId, transferId)).limit(1);
  if (!transfer) fail(404, "Secure transfer not found");
  if (transfer.disputeStatus !== "open") fail(409, "Only open transfer disputes can be resolved");
  const outcome = stringValue(input.outcome);
  if (!["resume", "recover"].includes(outcome)) fail(400, "outcome must be resume or recover");
  const rationale = stringValue(input.rationale);
  if (!rationale) fail(400, "rationale is required");
  if (outcome === "recover") {
    const recovered = await performRecovery({ ...transfer, disputeStatus: null }, userId, `dispute resolution: ${rationale}`);
    await db.update(secureTransfers).set({ disputeStatus: "resolved", metadata: { ...objectValue(recovered.metadata), disputeResolution: { outcome, rationale, resolvedByUserId: userId, resolvedAt: new Date().toISOString(), paymentMutationExecuted: false } }, updatedAt: new Date() }).where(eq(secureTransfers.id, transfer.id));
    const [current] = await db.select().from(secureTransfers).where(eq(secureTransfers.id, transfer.id)).limit(1);
    return { transfer: current, resolution: { outcome, paymentMutationExecuted: false } };
  }
  const [updated] = await db.update(secureTransfers).set({ disputeStatus: "resolved", metadata: { ...objectValue(transfer.metadata), disputeResolution: { outcome, rationale, resolvedByUserId: userId, resolvedAt: new Date().toISOString(), paymentMutationExecuted: false } }, updatedAt: new Date() }).where(and(eq(secureTransfers.id, transfer.id), eq(secureTransfers.disputeStatus, "open"))).returning();
  if (!updated) fail(409, "Transfer dispute state changed concurrently");
  await transferEvent(transfer.id, userId, "transfer.dispute_resolved", transfer.state, { outcome, rationale });
  return { transfer: updated, resolution: { outcome, paymentMutationExecuted: false } };
}
