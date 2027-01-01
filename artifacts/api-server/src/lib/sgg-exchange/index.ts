import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  businessDnaClaimsTable,
  businessHealthMetricsTable,
  businessImportItemsTable,
  businessImportsTable,
  businessTimelineEventsTable,
  businessesTable,
  canonicalAssets,
  db,
  economyLedgerEntries,
  notificationsTable,
  omegaWorkforceTasks,
  sggExchangeDueDiligence,
  sggExchangeEvents,
  sggExchangeListingVersions,
  sggExchangeListings,
  sggExchangeMonetizationSettings,
  sggExchangeNegotiations,
  sggExchangeOffers,
  sggExchangeOwnershipVerifications,
  sggExchangePassports,
  sggExchangeProfiles,
  sggExchangeServiceAgreements,
  sggExchangeServiceMilestones,
  sggExchangeServicePackages,
  sggExchangeServiceProposals,
  sggExchangeServiceReviews,
  sggExchangeTransactions,
  sggExchangeValuations,
  sggExchangeWatchlists,
  secureTransfers,
  SGG_EXCHANGE_LISTING_TYPES,
} from "@workspace/db";
import { ServiceException } from "../omega-workforce/errors";
import { createOmegaTask } from "../omega-workforce";
import { createAcquisitionCampaign } from "../acquisition-lifecycle";
import { completeSecureTransfer } from "../secure-transfers";

const EXCHANGE_CONTRACT_VERSION = "sgg-exchange/v1";
const LISTING_TYPES = new Set<string>(SGG_EXCHANGE_LISTING_TYPES);
const SALE_TYPES_REQUIRING_OWNERSHIP = new Set([
  "ecommerce", "dropshipping", "saas", "ai_saas", "ai_product", "affiliate_business", "subscription_business",
  "digital_product", "agency", "website", "software", "automation_business", "digital_brand", "revenue_stream",
  "business_portfolio", "entire_empire",
]);

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function isExpired(value: Date | null | undefined): boolean {
  return value != null && value.getTime() < Date.now();
}

function id(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item === undefined ? null : item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

function hash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

function requireSameIdempotentPayload(label: string, existing: unknown, incoming: unknown) {
  if (stableStringify(existing) !== stableStringify(incoming)) fail(409, `${label} idempotency key was already used with different parameters`);
}

function objectContainsSubset(existing: unknown, requested: unknown): boolean {
  if (requested == null) return true;
  if (Array.isArray(requested)) return Array.isArray(existing) && requested.every((item, index) => objectContainsSubset(existing[index], item));
  if (typeof requested === "object") {
    if (existing == null || typeof existing !== "object" || Array.isArray(existing)) return false;
    return Object.entries(requested as Record<string, unknown>).every(([key, value]) => objectContainsSubset((existing as Record<string, unknown>)[key], value));
  }
  return existing === requested;
}

function keyHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 5 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => containsSensitiveKey(item, depth + 1));
  if (typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => {
    if (!/(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|credential)/i.test(key)) return containsSensitiveKey(item, depth + 1);
    if (typeof item === "string" && item.trim()) return true;
    if (item && typeof item === "object") return true;
    return false;
  });
}

function assertSafePayload(value: unknown) {
  if (containsSensitiveKey(value)) fail(400, "Marketplace payloads cannot contain secrets, credentials, authorization headers or access tokens");
}

function cents(value: unknown, field = "amountCents", required = true): number | null {
  if (value == null) {
    if (required) fail(400, `${field} is required`);
    return null;
  }
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 1_000_000_000) fail(400, `${field} must be an integer from 0 to 1000000000`);
  return Number(value);
}

async function event(userId: number | null, eventType: string, payload: Record<string, unknown>, refs: { listingDbId?: number | null; transactionDbId?: number | null; agreementDbId?: number | null } = {}) {
  await db.insert(sggExchangeEvents).values({
    userId,
    eventType,
    listingDbId: refs.listingDbId ?? null,
    transactionDbId: refs.transactionDbId ?? null,
    agreementDbId: refs.agreementDbId ?? null,
    payload,
  });
}

async function notify(userId: number, title: string, message: string, metadata: Record<string, unknown>, dedupeKey: string) {
  const [existing] = await db.select({ id: notificationsTable.id }).from(notificationsTable).where(and(eq(notificationsTable.userId, userId), eq(notificationsTable.dedupeKey, dedupeKey))).limit(1);
  if (existing) return;
  await db.insert(notificationsTable).values({
    userId,
    title,
    message,
    notificationType: "sgg_exchange",
    linkUrl: "/marketplace",
    dedupeKey,
    metadata,
  }).onConflictDoNothing();
}

export function sggExchangeMetadata() {
  return {
    contractVersion: EXCHANGE_CONTRACT_VERSION,
    listingTypes: SGG_EXCHANGE_LISTING_TYPES,
    capabilities: [
      "buyer_seller_profiles", "ownership_verification", "listing_drafts", "draft_updates", "validation", "publishing", "versioning", "business_portfolios", "entire_empire_listings",
      "moderation", "search", "filters", "watchlists", "fixed_prices", "offers", "counteroffers", "negotiations",
      "private_listings", "auctions", "transaction_states", "notifications", "business_digital_passports",
      "evidence_based_valuation_ranges", "ash_business_broker", "ash_acquisition_intelligence", "confidential_due_diligence",
      "professional_service_packages", "proposals", "agreements", "milestones", "deliverables", "progress", "revisions",
      "acceptance", "cancellation", "reviews", "reputation", "disputes", "dispute_resolution", "service_marketing", "configurable_monetization",
      "governed_secure_transfer_completion",
    ],
    boundaries: {
      salePricesNotGuaranteed: true,
      bindingAgreementsRequireAuthorization: true,
      finalOwnershipTransfersRequireAuthorization: true,
      marketplaceCompletionRequiresCompletedSecureTransferLifecycle: true,
      settlementRequiresAuthorization: true,
      productionPaymentMutation: false,
      externalOwnershipMutation: false,
      legacyBlueprintMarketplacePreserved: true,
    },
  };
}

export async function ensureExchangeProfile(userId: number, input: { role: string; displayName?: string; metadata?: unknown }) {
  const role = stringValue(input.role).toLowerCase();
  if (!["buyer", "seller", "both"].includes(role)) fail(400, "role must be buyer, seller or both");
  assertSafePayload(input.metadata ?? {});
  const displayName = stringValue(input.displayName, `User ${userId}`).slice(0, 120) || `User ${userId}`;
  const roles = role === "both" ? ["buyer", "seller"] : [role];
  const profiles = [] as Array<typeof sggExchangeProfiles.$inferSelect>;
  for (const itemRole of roles) {
    const [existing] = await db.select().from(sggExchangeProfiles).where(and(eq(sggExchangeProfiles.userId, userId), eq(sggExchangeProfiles.role, itemRole))).limit(1);
    if (existing) {
      profiles.push(existing);
      continue;
    }
    const inserted = await db.insert(sggExchangeProfiles).values({
      profileId: id("sggprof"), userId, role: itemRole, displayName, metadata: objectValue(input.metadata),
    }).onConflictDoNothing().returning();
    if (inserted[0]) {
      profiles.push(inserted[0]);
      await event(userId, "profile.created", { role: itemRole, profileId: inserted[0].profileId });
    } else {
      const [concurrent] = await db.select().from(sggExchangeProfiles).where(and(eq(sggExchangeProfiles.userId, userId), eq(sggExchangeProfiles.role, itemRole))).limit(1);
      if (!concurrent) fail(409, "Exchange profile state changed concurrently");
      profiles.push(concurrent);
    }
  }
  return { profiles, duplicate: profiles.length < roles.length ? false : undefined };
}

async function ensureSellerProfile(userId: number) {
  const result = await ensureExchangeProfile(userId, { role: "seller" });
  return result.profiles[0]!;
}

async function loadOwnedBusiness(userId: number, businessId: number) {
  const [business] = await db.select().from(businessesTable).where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId))).limit(1);
  if (!business) fail(404, "Business not found or not owned by the authenticated user");
  return business;
}

export async function verifyExchangeOwnership(userId: number, input: { businessId: number; evidence?: unknown }) {
  const business = await loadOwnedBusiness(userId, input.businessId);
  assertSafePayload(input.evidence ?? {});
  const [imported] = await db.select().from(businessImportsTable).where(and(eq(businessImportsTable.userId, userId), eq(businessImportsTable.businessId, input.businessId))).limit(1);
  const externalVerified = imported?.ownershipStatus === "verified";
  const method = externalVerified ? "external_import_verified" : "platform_internal_ownership";
  const evidence = {
    ownerRecordVerified: true,
    businessId: business.id,
    businessName: business.name,
    businessOrigin: business.origin,
    businessType: business.businessType,
    importOwnershipStatus: imported?.ownershipStatus ?? null,
    importVerificationMethod: imported?.ownershipMethod ?? null,
    importVerifiedAt: imported?.verifiedAt ?? null,
    ownerSuppliedEvidence: objectValue(input.evidence),
    verificationBoundary: "This verifies control of the platform business record and any verified import evidence; it is not a legal title opinion.",
  };
  const [existing] = await db.select().from(sggExchangeOwnershipVerifications).where(and(
    eq(sggExchangeOwnershipVerifications.userId, userId),
    eq(sggExchangeOwnershipVerifications.businessId, input.businessId),
    eq(sggExchangeOwnershipVerifications.method, method),
  )).limit(1);
  const now = new Date();
  let row: typeof sggExchangeOwnershipVerifications.$inferSelect;
  if (existing) {
    if (Object.keys(objectValue(input.evidence)).length) {
      const [updated] = await db.update(sggExchangeOwnershipVerifications).set({ status: "verified", evidence, verifiedAt: now }).where(eq(sggExchangeOwnershipVerifications.id, existing.id)).returning();
      row = updated ?? existing;
    } else row = existing;
  } else {
    const inserted = await db.insert(sggExchangeOwnershipVerifications).values({
      verificationId: id("sggverify"), userId, businessId: input.businessId, method, status: "verified", evidence, verifiedAt: now,
    }).onConflictDoNothing().returning();
    if (inserted[0]) row = inserted[0];
    else {
      const [concurrent] = await db.select().from(sggExchangeOwnershipVerifications).where(and(
        eq(sggExchangeOwnershipVerifications.userId, userId),
        eq(sggExchangeOwnershipVerifications.businessId, input.businessId),
        eq(sggExchangeOwnershipVerifications.method, method),
      )).limit(1);
      if (!concurrent) fail(409, "Ownership verification state changed concurrently");
      row = concurrent;
    }
  }
  await event(userId, "ownership.verified", { verificationId: row.verificationId, businessId: input.businessId, method });
  return { verification: row, business };
}

async function singleCount(query: Promise<Array<{ count: number }>>): Promise<number> {
  const rows = await query;
  return Number(rows[0]?.count ?? 0);
}

async function financialSummary(businessId: number) {
  const result = await db.execute(sql`
    select
      coalesce(sum(case when category = 'receipt' then amount_cents else 0 end), 0)::int as revenue_cents,
      coalesce(sum(case when cash_impact_cents < 0 then -cash_impact_cents else 0 end), 0)::int as expense_cents,
      coalesce(sum(cash_impact_cents), 0)::int as cash_flow_cents,
      count(*)::int as entry_count,
      count(*) filter (where cash_impact_cents > 0)::int as revenue_entry_count,
      count(*) filter (where cash_impact_cents < 0)::int as expense_entry_count,
      max(occurred_at) as last_entry_at
    from economy_ledger_entries
    where business_id = ${businessId}
  `);
  const row = (result as unknown as { rows: Array<Record<string, unknown>> }).rows[0] ?? {};
  const revenueCents = Number(row.revenue_cents ?? 0);
  const expenseCents = Number(row.expense_cents ?? 0);
  return {
    evidenceClass: "verified_internal_ledger",
    revenueCents,
    expenseCents,
    profitCents: revenueCents - expenseCents,
    cashFlowCents: Number(row.cash_flow_cents ?? 0),
    entryCount: Number(row.entry_count ?? 0),
    revenueEntryCount: Number(row.revenue_entry_count ?? 0),
    expenseEntryCount: Number(row.expense_entry_count ?? 0),
    recurringRevenueCents: null,
    recurringRevenueEvidence: "not_established",
    acquisitionCostCents: null,
    acquisitionCostEvidence: "not_established",
    lastEntryAt: row.last_entry_at ?? null,
  };
}

export async function generateBusinessPassport(userId: number, input: { businessId: number; sellerClaims?: unknown; estimates?: unknown; projections?: unknown; simulations?: unknown; metadata?: unknown }) {
  const business = await loadOwnedBusiness(userId, input.businessId);
  assertSafePayload(input.sellerClaims ?? {});
  assertSafePayload(input.estimates ?? {});
  assertSafePayload(input.projections ?? {});
  assertSafePayload(input.simulations ?? {});
  assertSafePayload(input.metadata ?? {});
  const ownershipResult = await verifyExchangeOwnership(userId, { businessId: input.businessId });
  const [latestHealth] = await db.select().from(businessHealthMetricsTable).where(eq(businessHealthMetricsTable.businessId, input.businessId)).orderBy(desc(businessHealthMetricsTable.computedAt)).limit(1);
  const [imported] = await db.select().from(businessImportsTable).where(eq(businessImportsTable.businessId, input.businessId)).limit(1);
  const importItems = await db.select({ category: businessImportItemsTable.category, count: sql<number>`count(*)::int` }).from(businessImportItemsTable).where(eq(businessImportItemsTable.businessId, input.businessId)).groupBy(businessImportItemsTable.category);
  const assets = await db.select({ classKey: canonicalAssets.classKey, count: sql<number>`count(*)::int` }).from(canonicalAssets).where(eq(canonicalAssets.businessId, input.businessId)).groupBy(canonicalAssets.classKey);
  const dnaClaims = await db.select({ fieldKey: businessDnaClaimsTable.fieldKey, trustLevel: businessDnaClaimsTable.trustLevel, confidenceScore: businessDnaClaimsTable.confidenceScore }).from(businessDnaClaimsTable).where(eq(businessDnaClaimsTable.businessId, input.businessId)).limit(200);
  const timelineCount = await singleCount(db.select({ count: sql<number>`count(*)::int` }).from(businessTimelineEventsTable).where(eq(businessTimelineEventsTable.businessId, input.businessId)));
  const financials = await financialSummary(input.businessId);
  const importCategories = Object.fromEntries(importItems.map((row) => [row.category, Number(row.count)]));
  const assetClasses = Object.fromEntries(assets.map((row) => [row.classKey, Number(row.count)]));
  const verifiedCore = {
    identity: {
      evidenceClass: "verified_platform_record",
      businessId: business.id,
      name: business.name,
      businessType: business.businessType,
      typeKey: business.typeKey,
      revenueModel: business.revenueModel,
      websiteUrl: business.websiteUrl,
      origin: business.origin,
      status: business.status,
    },
    ownership: {
      evidenceClass: "verified_platform_control",
      verificationId: ownershipResult.verification.verificationId,
      method: ownershipResult.verification.method,
      verifiedAt: ownershipResult.verification.verifiedAt,
      boundary: "Platform control evidence is not a legal title opinion.",
    },
    history: {
      evidenceClass: "verified_platform_history",
      createdAt: business.createdAt,
      updatedAt: business.updatedAt,
      timelineEventCount: timelineCount,
      importLifecycleStage: imported?.lifecycleStage ?? null,
    },
    architecture: {
      evidenceClass: "verified_system_inventory",
      assetClasses,
      canonicalAssetCount: Object.values(assetClasses).reduce((sum, value) => sum + Number(value), 0),
      systemInstanceId: business.systemInstanceId,
    },
    infrastructure: {
      evidenceClass: "verified_system_inventory",
      importCategories,
      discoveredItemCount: imported?.discoveredItemCount ?? 0,
      connectionCount: imported?.connectionCount ?? 0,
    },
    assets: {
      evidenceClass: "verified_system_inventory",
      assetClasses,
      transferableAssetSummaryKnown: Object.keys(assetClasses).length > 0,
    },
    intellectualProperty: {
      evidenceClass: "verified_system_inventory",
      softwareAssetCount: Number(assetClasses.software ?? 0) + Number(assetClasses.application ?? 0),
      brandAssetCount: Number(assetClasses.brand ?? 0),
      transferabilityRequiresLegalReview: true,
    },
    integrations: {
      evidenceClass: "verified_system_inventory",
      integrationCount: Number(importCategories.integrations ?? 0) + Number(importCategories.payment_providers ?? 0),
      categories: importCategories,
    },
    automation: {
      evidenceClass: latestHealth ? "verified_monitoring_snapshot" : "not_established",
      automationScore: latestHealth?.automationScore ?? null,
      workflowCount: Number(importCategories.workflows ?? 0) + Number(importCategories.automations ?? 0),
    },
    financials,
    customers: {
      evidenceClass: "not_established_unless_measured",
      customerConcentration: null,
      retention: null,
      measurementBoundary: "No customer concentration or retention value is fabricated.",
    },
    performance: {
      evidenceClass: latestHealth ? "verified_monitoring_snapshot" : "not_established",
      overallScore: latestHealth?.overallScore ?? null,
      performanceScore: latestHealth?.performanceScore ?? null,
      seoScore: latestHealth?.seoScore ?? null,
      revenueScore: latestHealth?.revenueScore ?? null,
      computedAt: latestHealth?.computedAt ?? null,
    },
    security: {
      evidenceClass: latestHealth ? "verified_monitoring_snapshot" : "not_established",
      securityScore: latestHealth?.securityScore ?? null,
      issueCount: Array.isArray(latestHealth?.issues) ? latestHealth.issues.length : 0,
    },
    maintenance: {
      evidenceClass: imported ? "verified_import_operations" : "limited_platform_evidence",
      lastSyncAt: imported?.lastSyncAt ?? null,
      lastOperationAt: imported?.lastOperationAt ?? null,
      issues: latestHealth?.issues ?? [],
    },
    technicalDebt: {
      evidenceClass: latestHealth ? "verified_monitoring_issues" : "not_established",
      issueCount: Array.isArray(latestHealth?.issues) ? latestHealth.issues.length : 0,
      issues: Array.isArray(latestHealth?.issues) ? latestHealth.issues.slice(0, 20) : [],
    },
    transferEligibility: {
      ownershipVerified: true,
      transferableAssetsIdentified: Object.keys(assetClasses).length > 0 || (imported?.discoveredItemCount ?? 0) > 0,
      legalReviewRequired: true,
      externalAccountTransferRequiredSeparately: true,
      eligibleForMarketplaceReview: true,
    },
    intelligenceClaims: {
      verifiedSystemDataCount: dnaClaims.filter((row) => row.trustLevel === "verified_system_data").length,
      userConfirmedCount: dnaClaims.filter((row) => row.trustLevel === "user_confirmed").length,
      inferredCount: dnaClaims.filter((row) => row.trustLevel.includes("inference")).length,
      trustSeparated: true,
    },
  };
  const separated = {
    ...verifiedCore,
    sellerClaims: objectValue(input.sellerClaims),
    estimates: objectValue(input.estimates),
    projections: objectValue(input.projections),
    simulations: objectValue(input.simulations),
  };
  const evidenceHash = hash(separated);
  const [unchanged] = await db.select().from(sggExchangePassports).where(and(eq(sggExchangePassports.userId, userId), eq(sggExchangePassports.businessId, input.businessId), eq(sggExchangePassports.evidenceHash, evidenceHash))).orderBy(desc(sggExchangePassports.version)).limit(1);
  if (unchanged) return { passport: unchanged, ownershipVerification: ownershipResult.verification, duplicate: true };
  let passport: typeof sggExchangePassports.$inferSelect | null = null;
  let version = 0;
  for (let attempt = 0; attempt < 4 && !passport; attempt += 1) {
    const [latest] = await db.select({ version: sggExchangePassports.version }).from(sggExchangePassports).where(eq(sggExchangePassports.businessId, input.businessId)).orderBy(desc(sggExchangePassports.version)).limit(1);
    version = Number(latest?.version ?? 0) + 1;
    const inserted = await db.insert(sggExchangePassports).values({
      passportId: id("sggpass"), userId, businessId: input.businessId, version, evidenceHash,
      identity: verifiedCore.identity,
      ownership: verifiedCore.ownership,
      history: verifiedCore.history,
      architecture: verifiedCore.architecture,
      infrastructure: verifiedCore.infrastructure,
      assets: verifiedCore.assets,
      intellectualProperty: verifiedCore.intellectualProperty,
      integrations: verifiedCore.integrations,
      automation: verifiedCore.automation,
      financials,
      customers: verifiedCore.customers,
      performance: verifiedCore.performance,
      security: verifiedCore.security,
      maintenance: verifiedCore.maintenance,
      technicalDebt: verifiedCore.technicalDebt,
      valuation: {},
      transferEligibility: verifiedCore.transferEligibility,
      sellerClaims: separated.sellerClaims,
      estimates: separated.estimates,
      projections: separated.projections,
      simulations: separated.simulations,
      metadata: { ...objectValue(input.metadata), intelligenceClaims: verifiedCore.intelligenceClaims },
    }).onConflictDoNothing().returning();
    passport = inserted[0] ?? null;
    if (!passport) {
      const [sameEvidence] = await db.select().from(sggExchangePassports).where(and(eq(sggExchangePassports.userId, userId), eq(sggExchangePassports.businessId, input.businessId), eq(sggExchangePassports.evidenceHash, evidenceHash))).orderBy(desc(sggExchangePassports.version)).limit(1);
      if (sameEvidence) return { passport: sameEvidence, ownershipVerification: ownershipResult.verification, duplicate: true };
    }
  }
  if (!passport) fail(409, "Passport version state changed concurrently");
  await event(userId, "passport.generated", { passportId: passport.passportId, businessId: input.businessId, version });
  return { passport, ownershipVerification: ownershipResult.verification, duplicate: false };
}

async function loadPassport(userId: number, input: { businessId: number; passportId?: string }) {
  const predicates = [eq(sggExchangePassports.userId, userId), eq(sggExchangePassports.businessId, input.businessId)];
  if (input.passportId) predicates.push(eq(sggExchangePassports.passportId, input.passportId));
  const [row] = await db.select().from(sggExchangePassports).where(and(...predicates)).orderBy(desc(sggExchangePassports.version)).limit(1);
  return row ?? null;
}

export async function prepareBusinessValuation(userId: number, input: { businessId: number; passportId?: string; listingId?: string; comparables?: unknown; assumptions?: unknown }) {
  await loadOwnedBusiness(userId, input.businessId);
  assertSafePayload(input.comparables ?? []);
  assertSafePayload(input.assumptions ?? []);
  let passport = await loadPassport(userId, input);
  if (!passport) passport = (await generateBusinessPassport(userId, { businessId: input.businessId })).passport;
  const financials = objectValue(passport.financials);
  const performance = objectValue(passport.performance);
  const automation = objectValue(passport.automation);
  const technicalDebt = objectValue(passport.technicalDebt);
  const revenue = Number(financials.revenueCents ?? 0);
  const expenses = Number(financials.expenseCents ?? 0);
  const profit = Number(financials.profitCents ?? revenue - expenses);
  const entryCount = Number(financials.entryCount ?? 0);
  const overallScore = Number(performance.overallScore ?? 50);
  const automationScore = Number(automation.automationScore ?? 0);
  const debtIssues = Number(technicalDebt.issueCount ?? 0);
  const hasFinancialEvidence = entryCount > 0;
  const profitBase = Math.max(0, profit * 2 + Math.round(revenue * 0.5));
  const qualityMultiplier = Math.max(0.55, Math.min(1.35, 0.75 + overallScore / 250 + automationScore / 500 - Math.min(0.2, debtIssues * 0.02)));
  const midCents = hasFinancialEvidence ? Math.round(profitBase * qualityMultiplier) : 0;
  const lowCents = Math.round(midCents * 0.65);
  const highCents = Math.round(midCents * 1.45);
  const factors = {
    revenueCents: revenue,
    profitCents: profit,
    recurringRevenueCents: financials.recurringRevenueCents ?? null,
    expensesCents: expenses,
    cashFlowCents: financials.cashFlowCents ?? profit,
    growthEvidence: "not_established_without_time_series",
    retentionEvidence: "not_established",
    customerConcentrationEvidence: "not_established",
    acquisitionCostEvidence: financials.acquisitionCostEvidence ?? "not_established",
    automationEfficiencyScore: automationScore,
    softwareQualityScore: overallScore,
    technicalDebtIssueCount: debtIssues,
    intellectualProperty: objectValue(passport.intellectualProperty),
    transferability: objectValue(passport.transferEligibility),
    reliableComparableTransactions: arrayValue(input.comparables).slice(0, 20),
    operationalRisk: debtIssues > 5 ? "elevated" : debtIssues > 0 ? "moderate" : "not_elevated_by_available_evidence",
  };
  const inputHash = hash({ passport: passport.evidenceHash, comparables: arrayValue(input.comparables), assumptions: arrayValue(input.assumptions), methodology: "evidence_weighted_income_quality_v1" });
  const [existing] = await db.select().from(sggExchangeValuations).where(and(eq(sggExchangeValuations.businessId, input.businessId), eq(sggExchangeValuations.inputHash, inputHash))).limit(1);
  if (existing) return { valuation: existing, passport, duplicate: true };
  const assumptions = [
    "Range is evidence-weighted and informational only; it is not a guaranteed sale price.",
    hasFinancialEvidence ? "Internal exact-cent ledger evidence is used as available verified financial input." : "No verified financial ledger evidence was available, so the evidence-based central value is zero.",
    "Recurring revenue, retention, customer concentration and acquisition costs are treated as unknown unless measured evidence exists.",
    "Final market price depends on buyer demand, verified external financials, legal transferability and negotiated terms.",
    ...arrayValue(input.assumptions).map(String).slice(0, 20),
  ];
  let listingDbId: number | null = null;
  if (input.listingId) {
    const [listing] = await db.select().from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, userId), eq(sggExchangeListings.listingId, input.listingId))).limit(1);
    if (!listing) fail(404, "Listing not found");
    listingDbId = listing.id;
  }
  const valuationOutcome = await db.transaction(async (tx) => {
    const inserted = await tx.insert(sggExchangeValuations).values({
      valuationId: id("sggval"), userId, businessId: input.businessId, listingDbId, passportDbId: passport.id, inputHash,
      methodology: "evidence_weighted_income_quality_v1", factors, lowCents, midCents, highCents,
      confidence: hasFinancialEvidence ? Math.max(35, Math.min(82, 45 + Math.min(20, entryCount * 2) + Math.round(overallScore / 10) - debtIssues)) : 20,
      assumptions,
      evidence: { passportId: passport.passportId, passportVersion: passport.version, financials, performance, automation, technicalDebt },
      disclaimer: "Evidence-based valuation range only. Sale price and financial outcomes are not guaranteed.",
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const [concurrent] = await tx.select().from(sggExchangeValuations).where(and(eq(sggExchangeValuations.businessId, input.businessId), eq(sggExchangeValuations.inputHash, inputHash))).limit(1);
      if (!concurrent) fail(409, "Valuation state changed concurrently");
      return { valuation: concurrent, duplicate: true };
    }
    await tx.update(sggExchangeValuations).set({ status: "superseded" }).where(and(eq(sggExchangeValuations.businessId, input.businessId), eq(sggExchangeValuations.status, "current"), sql`${sggExchangeValuations.id} <> ${inserted[0].id}`));
    return { valuation: inserted[0], duplicate: false };
  });
  if (!valuationOutcome.duplicate) await event(userId, "valuation.prepared", { valuationId: valuationOutcome.valuation.valuationId, businessId: input.businessId, lowCents, midCents, highCents });
  return { valuation: valuationOutcome.valuation, passport, duplicate: valuationOutcome.duplicate };
}

function validateListingType(listingType: string) {
  if (!LISTING_TYPES.has(listingType)) fail(400, `listingType must be one of: ${SGG_EXCHANGE_LISTING_TYPES.join(", ")}`);
}

function validatePriceShape(input: { fixedPriceCents?: unknown; auctionEnabled?: boolean; auctionStartCents?: unknown; auctionReserveCents?: unknown }) {
  const fixed = cents(input.fixedPriceCents, "fixedPriceCents", false);
  const auctionStart = cents(input.auctionStartCents, "auctionStartCents", false);
  const reserve = cents(input.auctionReserveCents, "auctionReserveCents", false);
  if (!input.auctionEnabled && fixed == null) fail(400, "fixedPriceCents is required unless auctionEnabled is true");
  if (input.auctionEnabled && auctionStart == null) fail(400, "auctionStartCents is required when auctionEnabled is true");
  if (reserve != null && auctionStart != null && reserve < auctionStart) fail(400, "auctionReserveCents cannot be below auctionStartCents");
  return { fixed, auctionStart, reserve };
}

async function addListingVersion(listing: typeof sggExchangeListings.$inferSelect, actorUserId: number, changeReason: string, query: any = db) {
  await query.insert(sggExchangeListingVersions).values({
    listingDbId: listing.id,
    sellerUserId: listing.sellerUserId,
    version: listing.currentVersion,
    snapshot: {
      listingId: listing.listingId,
      businessId: listing.businessId,
      listingType: listing.listingType,
      title: listing.title,
      summary: listing.summary,
      status: listing.status,
      visibility: listing.visibility,
      fixedPriceCents: listing.fixedPriceCents,
      auctionEnabled: listing.auctionEnabled,
      auctionStartCents: listing.auctionStartCents,
      sellerClaims: listing.sellerClaims,
      terms: listing.terms,
      metadata: listing.metadata,
    },
    changeReason,
    createdByUserId: actorUserId,
  });
}

export async function createExchangeListing(userId: number, input: Record<string, unknown>) {
  const listingType = stringValue(input.listingType);
  validateListingType(listingType);
  assertSafePayload(input.sellerClaims ?? {});
  assertSafePayload(input.terms ?? {});
  assertSafePayload(input.metadata ?? {});
  let businessId = typeof input.businessId === "number" ? input.businessId : null;
  const requestedPortfolioIds = [...new Set(arrayValue(input.portfolioBusinessIds).map(Number).filter((value) => Number.isInteger(value) && value > 0))];
  if (requestedPortfolioIds.length && !["business_portfolio", "entire_empire"].includes(listingType)) fail(400, "portfolioBusinessIds is only valid for business_portfolio or entire_empire listings");
  let portfolioBusinessIds = requestedPortfolioIds;
  if (listingType === "entire_empire" && portfolioBusinessIds.length === 0) {
    const owned = await db.select({ id: businessesTable.id }).from(businessesTable).where(eq(businessesTable.ownerId, userId)).orderBy(asc(businessesTable.id)).limit(500);
    portfolioBusinessIds = owned.map((row) => row.id);
  }
  if (businessId != null && !portfolioBusinessIds.includes(businessId)) portfolioBusinessIds.unshift(businessId);
  if (businessId == null && portfolioBusinessIds.length) businessId = portfolioBusinessIds[0]!;
  if (listingType === "business_portfolio" && portfolioBusinessIds.length < 2) fail(400, "business_portfolio listings require at least two owned businesses");
  if (listingType === "entire_empire" && portfolioBusinessIds.length < 1) fail(400, "entire_empire listings require at least one owned business");
  if (SALE_TYPES_REQUIRING_OWNERSHIP.has(listingType) && businessId == null) fail(400, "businessId is required for this listing type");
  for (const ownedBusinessId of portfolioBusinessIds.length ? portfolioBusinessIds : businessId != null ? [businessId] : []) {
    await verifyExchangeOwnership(userId, { businessId: ownedBusinessId });
  }
  const profile = await ensureSellerProfile(userId);
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  const prices = validatePriceShape(input as any);
  const visibility = stringValue(input.visibility, "public");
  if (!["public", "private", "unlisted"].includes(visibility)) fail(400, "visibility must be public, private or unlisted");
  const privateAccessKey = stringValue(input.privateAccessKey);
  if (visibility === "private" && !privateAccessKey) fail(400, "privateAccessKey is required for private listings");
  const title = stringValue(input.title).slice(0, 180);
  const summary = stringValue(input.summary).slice(0, 4000);
  if (!title || !summary) fail(400, "title and summary are required");
  const duplicateListing = (existing: typeof sggExchangeListings.$inferSelect) => {
    requireSameIdempotentPayload("Listing", {
      businessId: existing.businessId, listingType: existing.listingType, title: existing.title, summary: existing.summary,
      visibility: existing.visibility, fixedPriceCents: existing.fixedPriceCents, auctionEnabled: existing.auctionEnabled, auctionStartCents: existing.auctionStartCents,
      auctionReserveCents: existing.auctionReserveCents, currency: existing.currency, sellerClaims: existing.sellerClaims, terms: existing.terms,
    }, {
      businessId, listingType, title, summary, visibility, fixedPriceCents: prices.fixed, auctionEnabled: input.auctionEnabled === true,
      auctionStartCents: prices.auctionStart, auctionReserveCents: prices.reserve, currency: stringValue(input.currency, "USD").toUpperCase().slice(0, 8) || "USD",
      sellerClaims: objectValue(input.sellerClaims), terms: objectValue(input.terms),
    });
    return { listing: existing, duplicate: true };
  };
  const [existing] = await db.select().from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, userId), eq(sggExchangeListings.idempotencyKey, key))).limit(1);
  if (existing) return duplicateListing(existing);
  const ownershipStatus = businessId != null ? "verified" : listingType === "professional_service" || listingType === "transferable_intellectual_property" ? "seller_attested" : "unverified";
  const listingMetadata = { ...objectValue(input.metadata) };
  if (portfolioBusinessIds.length) Object.assign(listingMetadata, { includedBusinessIds: portfolioBusinessIds, primaryBusinessId: businessId, portfolioOwnershipVerified: true });
  const [listing] = await db.insert(sggExchangeListings).values({
    listingId: id("sgglst"), sellerUserId: userId, sellerProfileDbId: profile.id, businessId, listingType, title, summary,
    visibility, fixedPriceCents: prices.fixed, currency: stringValue(input.currency, "USD").toUpperCase().slice(0, 8) || "USD",
    auctionEnabled: input.auctionEnabled === true, auctionStartCents: prices.auctionStart, auctionReserveCents: prices.reserve,
    auctionEndsAt: input.auctionEndsAt ? new Date(String(input.auctionEndsAt)) : null,
    ownershipVerificationStatus: ownershipStatus,
    sellerClaims: objectValue(input.sellerClaims), terms: objectValue(input.terms), metadata: listingMetadata,
    privateAccessKeyHash: privateAccessKey ? keyHash(privateAccessKey) : null,
    idempotencyKey: key,
  }).onConflictDoNothing().returning();
  if (!listing) {
    const [concurrent] = await db.select().from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, userId), eq(sggExchangeListings.idempotencyKey, key))).limit(1);
    if (!concurrent) fail(409, "Listing state changed concurrently");
    return duplicateListing(concurrent);
  }
  await addListingVersion(listing, userId, "created");
  await event(userId, "listing.created", { listingId: listing.listingId, listingType, businessId }, { listingDbId: listing.id });
  return { listing, duplicate: false };
}

export async function updateExchangeListingDraft(userId: number, listingId: string, input: Record<string, unknown>) {
  const listing = await loadSellerListing(userId, listingId);
  if (!["draft", "rejected", "paused"].includes(listing.status)) fail(409, "Only draft, rejected or paused listings can be updated");
  assertSafePayload(input.sellerClaims ?? {});
  assertSafePayload(input.terms ?? {});
  assertSafePayload(input.metadata ?? {});
  const merged = {
    fixedPriceCents: input.fixedPriceCents ?? listing.fixedPriceCents ?? undefined,
    auctionEnabled: input.auctionEnabled == null ? listing.auctionEnabled : input.auctionEnabled === true,
    auctionStartCents: input.auctionStartCents ?? listing.auctionStartCents ?? undefined,
    auctionReserveCents: input.auctionReserveCents ?? listing.auctionReserveCents ?? undefined,
  };
  const prices = validatePriceShape(merged);
  const visibility = stringValue(input.visibility, listing.visibility);
  if (!["public", "private", "unlisted"].includes(visibility)) fail(400, "visibility must be public, private or unlisted");
  const privateAccessKey = stringValue(input.privateAccessKey);
  if (visibility === "private" && !privateAccessKey && !listing.privateAccessKeyHash) fail(400, "privateAccessKey is required for private listings");
  const title = stringValue(input.title, listing.title).slice(0, 180);
  const summary = stringValue(input.summary, listing.summary).slice(0, 4000);
  if (!title || !summary) fail(400, "title and summary are required");
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeListings).set({
      title,
      summary,
      visibility,
      fixedPriceCents: prices.fixed,
      auctionEnabled: merged.auctionEnabled,
      auctionStartCents: prices.auctionStart,
      auctionReserveCents: prices.reserve,
      auctionEndsAt: input.auctionEndsAt ? new Date(String(input.auctionEndsAt)) : listing.auctionEndsAt,
      sellerClaims: input.sellerClaims == null ? listing.sellerClaims : objectValue(input.sellerClaims),
      terms: input.terms == null ? listing.terms : objectValue(input.terms),
      metadata: input.metadata == null ? listing.metadata : { ...objectValue(listing.metadata), ...objectValue(input.metadata) },
      privateAccessKeyHash: visibility === "private" ? privateAccessKey ? keyHash(privateAccessKey) : listing.privateAccessKeyHash : null,
      moderationStatus: "pending",
      currentVersion: sql`current_version + 1`,
      updatedAt: new Date(),
    }).where(and(eq(sggExchangeListings.id, listing.id), eq(sggExchangeListings.currentVersion, listing.currentVersion), inArray(sggExchangeListings.status, ["draft", "rejected", "paused"]))).returning();
    if (!row) fail(409, "Listing state changed concurrently");
    await addListingVersion(row, userId, "draft updated", tx);
    return row;
  });
  await event(userId, "listing.draft_updated", { listingId, version: updated.currentVersion }, { listingDbId: listing.id });
  return { listing: updated };
}

async function loadSellerListing(userId: number, listingId: string) {
  const [listing] = await db.select().from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, userId), eq(sggExchangeListings.listingId, listingId))).limit(1);
  if (!listing) fail(404, "Listing not found");
  return listing;
}

export async function validateExchangeListing(userId: number, listingId: string) {
  const listing = await loadSellerListing(userId, listingId);
  if (!["draft", "rejected", "paused"].includes(listing.status)) fail(409, "Only draft, rejected or paused listings can be validated");
  validatePriceShape(listing as any);
  let portfolioEvidence: Record<string, unknown> | null = null;
  if (listing.businessId != null) {
    const evidenceBusinessIds = [...new Set(arrayValue(objectValue(listing.metadata).includedBusinessIds).map(Number).filter((value) => Number.isInteger(value) && value > 0))];
    if (!evidenceBusinessIds.includes(listing.businessId)) evidenceBusinessIds.unshift(listing.businessId);
    const valuationEvidence = [];
    for (const evidenceBusinessId of evidenceBusinessIds) {
      await verifyExchangeOwnership(userId, { businessId: evidenceBusinessId });
      const passport = await loadPassport(userId, { businessId: evidenceBusinessId });
      if (!passport) await generateBusinessPassport(userId, { businessId: evidenceBusinessId, sellerClaims: evidenceBusinessId === listing.businessId ? listing.sellerClaims : {} });
      let [valuation] = await db.select().from(sggExchangeValuations).where(and(eq(sggExchangeValuations.businessId, evidenceBusinessId), eq(sggExchangeValuations.status, "current"))).limit(1);
      if (!valuation) valuation = (await prepareBusinessValuation(userId, { businessId: evidenceBusinessId, listingId: evidenceBusinessId === listing.businessId ? listing.listingId : undefined })).valuation;
      valuationEvidence.push({
        businessId: evidenceBusinessId,
        valuationId: valuation.valuationId,
        lowCents: valuation.lowCents,
        midCents: valuation.midCents,
        highCents: valuation.highCents,
        confidence: valuation.confidence,
      });
    }
    if (valuationEvidence.length > 1) {
      portfolioEvidence = {
        methodology: "sum_of_independent_evidence_weighted_business_ranges",
        businesses: valuationEvidence,
        aggregateLowCents: valuationEvidence.reduce((sum, row) => sum + row.lowCents, 0),
        aggregateMidCents: valuationEvidence.reduce((sum, row) => sum + row.midCents, 0),
        aggregateHighCents: valuationEvidence.reduce((sum, row) => sum + row.highCents, 0),
        salePriceNotGuaranteed: true,
      };
    }
  }
  const automatedModeration = {
    decision: "approved",
    reasons: ["ownership_and_required_fields_validated"],
    automated: true,
    humanReviewAvailable: true,
    reviewedAt: new Date().toISOString(),
  };
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeListings).set({
      status: "validated", moderationStatus: "approved", moderationReason: null, currentVersion: sql`current_version + 1`,
      metadata: { ...objectValue(listing.metadata), ...(portfolioEvidence ? { portfolioEvidence } : {}), automatedModeration }, updatedAt: new Date(),
    }).where(and(eq(sggExchangeListings.id, listing.id), eq(sggExchangeListings.currentVersion, listing.currentVersion), inArray(sggExchangeListings.status, ["draft", "rejected", "paused"]))).returning();
    if (!row) fail(409, "Listing state changed concurrently");
    await addListingVersion(row, userId, "validated", tx);
    return row;
  });
  await event(userId, "listing.validated", { listingId, moderation: automatedModeration }, { listingDbId: listing.id });
  return { listing: updated };
}

export async function authorizeExchangeListing(userId: number, listingId: string, input: Record<string, unknown>) {
  const listing = await loadSellerListing(userId, listingId);
  assertSafePayload(input.terms ?? {});
  if (input.approved !== true) fail(400, "approved must be true to record selling authorization");
  const requestedTerms = objectValue(input.terms);
  if (listing.authorizationStatus === "authorized") {
    if (objectContainsSubset(objectValue(listing.terms), requestedTerms)) {
      return { listing, duplicate: true, note: "Existing selling authorization already covers the requested terms; binding agreements, final ownership transfer and settlement still require separate authorization." };
    }
    if (["published", "under_offer", "sold"].includes(listing.status)) fail(409, "Authorized selling terms cannot be changed while the listing is active; pause or reject the listing before re-authorization");
  }
  const terms = { ...objectValue(listing.terms), ...requestedTerms, ownerAuthorizationRecordedAt: new Date().toISOString(), bindingTransferStillRequiresFinalAuthorization: true };
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeListings).set({ authorizationStatus: "authorized", terms, currentVersion: sql`current_version + 1`, updatedAt: new Date() }).where(and(eq(sggExchangeListings.id, listing.id), eq(sggExchangeListings.currentVersion, listing.currentVersion))).returning();
    if (!row) fail(409, "Listing state changed concurrently");
    await addListingVersion(row, userId, "selling authorization recorded", tx);
    return row;
  });
  await event(userId, "listing.authorized", { listingId }, { listingDbId: listing.id });
  return { listing: updated, duplicate: false, note: "Authorization supports listing preparation/publication; binding agreements, final ownership transfer and settlement still require separate authorization." };
}

export async function publishExchangeListing(userId: number, listingId: string) {
  let listing = await loadSellerListing(userId, listingId);
  if (listing.status === "draft" || listing.status === "rejected" || listing.status === "paused") listing = (await validateExchangeListing(userId, listingId)).listing;
  if (listing.status === "published") return { listing, duplicate: true };
  if (listing.authorizationStatus !== "authorized") fail(409, "Selling authorization and terms are required before publishing");
  if (listing.moderationStatus !== "approved") fail(409, "Marketplace moderation approval is required before publishing");
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeListings).set({ status: "published", publishedAt: new Date(), currentVersion: sql`current_version + 1`, updatedAt: new Date() }).where(and(eq(sggExchangeListings.id, listing.id), eq(sggExchangeListings.currentVersion, listing.currentVersion), eq(sggExchangeListings.status, "validated"))).returning();
    if (!row) fail(409, "Listing state changed concurrently");
    await addListingVersion(row, userId, "published", tx);
    return row;
  });
  await event(userId, "listing.published", { listingId }, { listingDbId: listing.id });
  return { listing: updated, duplicate: false };
}

export async function moderateExchangeListing(userId: number, listingId: string, input: Record<string, unknown>, admin = false) {
  if (!admin) fail(403, "Marketplace moderation requires an administrator");
  const [listing] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.listingId, listingId)).limit(1);
  if (!listing) fail(404, "Listing not found");
  const decision = stringValue(input.decision);
  if (!["approved", "rejected", "pending"].includes(decision)) fail(400, "decision must be approved, rejected or pending");
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeListings).set({
      moderationStatus: decision,
      moderationReason: stringValue(input.reason) || null,
      status: decision === "rejected" ? "rejected" : listing.status,
      currentVersion: sql`current_version + 1`,
      updatedAt: new Date(),
    }).where(and(eq(sggExchangeListings.id, listing.id), eq(sggExchangeListings.currentVersion, listing.currentVersion))).returning();
    if (!row) fail(409, "Listing state changed concurrently");
    await addListingVersion(row, userId, `moderation ${decision}`, tx);
    return row;
  });
  await notify(listing.sellerUserId, "Marketplace moderation update", `Listing ${listing.title} was ${decision}.`, { listingId, decision }, `moderation-${listingId}-${updated.currentVersion}`);
  await event(userId, "listing.moderated", { listingId, decision, reason: stringValue(input.reason) || null }, { listingDbId: listing.id });
  return { listing: updated };
}

async function canAccessListing(userId: number | null, listing: typeof sggExchangeListings.$inferSelect, accessKey?: string) {
  if (listing.sellerUserId === userId) return true;
  if (["published", "under_offer", "sold"].includes(listing.status)) {
    if (listing.visibility === "public" || listing.visibility === "unlisted") return true;
    if (listing.visibility === "private" && accessKey && listing.privateAccessKeyHash === keyHash(accessKey)) return true;
  }
  return false;
}

function publicListing(row: typeof sggExchangeListings.$inferSelect) {
  return { ...row, privateAccessKeyHash: null, sellerClaims: row.sellerClaims, confidentialDataIncluded: false };
}

export async function getExchangeListing(userId: number, listingId: string, accessKey?: string) {
  const [listing] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.listingId, listingId)).limit(1);
  if (!listing || !(await canAccessListing(userId, listing, accessKey))) fail(404, "Listing not found");
  const [valuation] = listing.businessId != null
    ? await db.select().from(sggExchangeValuations).where(and(eq(sggExchangeValuations.businessId, listing.businessId), eq(sggExchangeValuations.status, "current"))).orderBy(desc(sggExchangeValuations.createdAt)).limit(1)
    : [null];
  return { listing: publicListing(listing), valuation };
}

export async function searchExchangeListings(userId: number, input: Record<string, unknown>) {
  const conditions = [inArray(sggExchangeListings.status, ["published", "under_offer"])];
  const accessKey = stringValue(input.privateAccessKey);
  if (accessKey) {
    conditions.push(sql`(${sggExchangeListings.visibility} in ('public','unlisted') or ${sggExchangeListings.privateAccessKeyHash} = ${keyHash(accessKey)})` as any);
  } else {
    conditions.push(inArray(sggExchangeListings.visibility, ["public", "unlisted"]));
  }
  if (input.listingType) {
    validateListingType(stringValue(input.listingType));
    conditions.push(eq(sggExchangeListings.listingType, stringValue(input.listingType)));
  }
  if (input.query) conditions.push(sql`(${sggExchangeListings.title} ilike ${`%${stringValue(input.query)}%`} or ${sggExchangeListings.summary} ilike ${`%${stringValue(input.query)}%`})` as any);
  if (input.maxPriceCents != null) conditions.push(sql`coalesce(${sggExchangeListings.fixedPriceCents}, ${sggExchangeListings.auctionStartCents}, 0) <= ${cents(input.maxPriceCents, "maxPriceCents")}` as any);
  if (input.minPriceCents != null) conditions.push(sql`coalesce(${sggExchangeListings.fixedPriceCents}, ${sggExchangeListings.auctionStartCents}, 0) >= ${cents(input.minPriceCents, "minPriceCents")}` as any);
  const rows = await db.select().from(sggExchangeListings).where(and(...conditions)).orderBy(desc(sggExchangeListings.publishedAt)).limit(Math.min(200, Math.max(1, Number(input.limit ?? 50))));
  const valuations = rows.length ? await db.select().from(sggExchangeValuations).where(and(inArray(sggExchangeValuations.businessId, rows.map((row) => row.businessId).filter((value): value is number => value != null)), eq(sggExchangeValuations.status, "current"))) : [];
  const valuationByBusiness = new Map(valuations.map((row) => [row.businessId, row]));
  let results = rows.map((row) => ({ listing: publicListing(row), valuation: valuationByBusiness.get(row.businessId ?? -1) ?? null }));
  if (input.verifiedRevenue === true) results = results.filter((row) => Number(objectValue(row.valuation?.factors).revenueCents ?? 0) > 0);
  return { results, count: results.length };
}

export async function setExchangeWatchlist(userId: number, listingId: string, input: Record<string, unknown>) {
  const listingResult = await getExchangeListing(userId, listingId, stringValue(input.privateAccessKey));
  const listing = listingResult.listing as typeof sggExchangeListings.$inferSelect;
  if (input.watch === false) {
    await db.delete(sggExchangeWatchlists).where(and(eq(sggExchangeWatchlists.userId, userId), eq(sggExchangeWatchlists.listingDbId, listing.id)));
    return { watched: false };
  }
  await db.insert(sggExchangeWatchlists).values({ userId, listingDbId: listing.id, notes: stringValue(input.notes) || null }).onConflictDoNothing();
  return { watched: true };
}

export async function listExchangeWatchlist(userId: number) {
  const rows = await db.select({ watchlist: sggExchangeWatchlists, listing: sggExchangeListings }).from(sggExchangeWatchlists).innerJoin(sggExchangeListings, eq(sggExchangeWatchlists.listingDbId, sggExchangeListings.id)).where(eq(sggExchangeWatchlists.userId, userId)).orderBy(desc(sggExchangeWatchlists.createdAt)).limit(200);
  return { results: rows.map((row) => ({ ...row.watchlist, listing: publicListing(row.listing) })) };
}

async function ensureBuyerProfile(userId: number) {
  const result = await ensureExchangeProfile(userId, { role: "buyer" });
  return result.profiles[0]!;
}

async function getOrCreateNegotiation(listing: typeof sggExchangeListings.$inferSelect, buyerUserId: number, query: any = db) {
  const [existing] = await query.select().from(sggExchangeNegotiations).where(and(eq(sggExchangeNegotiations.listingDbId, listing.id), eq(sggExchangeNegotiations.buyerUserId, buyerUserId))).limit(1);
  if (existing) return { negotiation: existing, duplicate: true };
  const inserted = await query.insert(sggExchangeNegotiations).values({
    negotiationId: id("sggneg"), listingDbId: listing.id, buyerUserId, sellerUserId: listing.sellerUserId,
    confidentiality: { confidential: true, passportAndFinancialAccessRequiresGrant: true }, currency: listing.currency,
  }).onConflictDoNothing().returning();
  if (inserted[0]) return { negotiation: inserted[0], duplicate: false };
  const [concurrent] = await query.select().from(sggExchangeNegotiations).where(and(eq(sggExchangeNegotiations.listingDbId, listing.id), eq(sggExchangeNegotiations.buyerUserId, buyerUserId))).limit(1);
  if (!concurrent) fail(409, "Negotiation state changed concurrently");
  return { negotiation: concurrent, duplicate: true };
}

export async function createExchangeOffer(userId: number, input: Record<string, unknown>) {
  const listingResult = await getExchangeListing(userId, stringValue(input.listingId), stringValue(input.privateAccessKey));
  const listing = listingResult.listing as typeof sggExchangeListings.$inferSelect;
  if (listing.sellerUserId === userId) fail(409, "The seller cannot make a buyer offer on their own listing");
  if (!["published", "under_offer"].includes(listing.status)) fail(409, "Offers can only be made on published listings");
  const amountCents = cents(input.amountCents)!;
  if (input.expiresAt && new Date(String(input.expiresAt)).getTime() < Date.now()) fail(400, "expiresAt cannot be in the past");
  await ensureBuyerProfile(userId);
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  const duplicateOffer = (existing: typeof sggExchangeOffers.$inferSelect) => {
    requireSameIdempotentPayload("Offer", {
      listingDbId: existing.listingDbId, amountCents: existing.amountCents, currency: existing.currency,
      terms: existing.terms, message: existing.message,
    }, { listingDbId: listing.id, amountCents, currency: listing.currency, terms: objectValue(input.terms), message: stringValue(input.message) || null });
    return { offer: existing, duplicate: true };
  };
  const [existing] = await db.select().from(sggExchangeOffers).where(and(eq(sggExchangeOffers.offeredByUserId, userId), eq(sggExchangeOffers.idempotencyKey, key))).limit(1);
  if (existing) return duplicateOffer(existing);
  const outcome = await db.transaction(async (tx) => {
    const [lockedListing] = await tx.select().from(sggExchangeListings).where(eq(sggExchangeListings.id, listing.id)).for("update").limit(1);
    if (!lockedListing || !["published", "under_offer"].includes(lockedListing.status)) fail(409, "Offers can only be made on published listings");
    if (lockedListing.auctionEnabled) {
      if (lockedListing.auctionEndsAt && lockedListing.auctionEndsAt.getTime() < Date.now()) fail(409, "Auction has ended");
      const prior = await tx.select().from(sggExchangeOffers).where(and(eq(sggExchangeOffers.listingDbId, lockedListing.id), inArray(sggExchangeOffers.status, ["open", "accepted"]))).orderBy(desc(sggExchangeOffers.amountCents)).limit(20);
      const highestActive = prior.find((row) => !isExpired(row.expiresAt));
      const minimum = Math.max(Number(lockedListing.auctionStartCents ?? 0), Number(highestActive?.amountCents ?? 0) + 1);
      if (amountCents < minimum) fail(409, `Auction offer must be at least ${minimum} cents`);
    }
    const negotiationResult = await getOrCreateNegotiation(lockedListing, userId, tx);
    const inserted = await tx.insert(sggExchangeOffers).values({
      offerId: id("sggoffer"), listingDbId: lockedListing.id, negotiationDbId: negotiationResult.negotiation.id,
      buyerUserId: userId, sellerUserId: lockedListing.sellerUserId, offeredByUserId: userId,
      amountCents, currency: lockedListing.currency, terms: objectValue(input.terms), message: stringValue(input.message) || null,
      expiresAt: input.expiresAt ? new Date(String(input.expiresAt)) : null, idempotencyKey: key,
    }).onConflictDoNothing().returning();
    if (!inserted[0]) {
      const [concurrent] = await tx.select().from(sggExchangeOffers).where(and(eq(sggExchangeOffers.offeredByUserId, userId), eq(sggExchangeOffers.idempotencyKey, key))).limit(1);
      if (!concurrent) fail(409, "Offer state changed concurrently");
      return { offer: concurrent, negotiation: negotiationResult.negotiation, duplicate: true, created: false };
    }
    await tx.update(sggExchangeNegotiations).set({ currentOfferDbId: inserted[0].id, updatedAt: new Date() }).where(eq(sggExchangeNegotiations.id, negotiationResult.negotiation.id));
    await tx.update(sggExchangeListings).set({ status: "under_offer", updatedAt: new Date() }).where(and(eq(sggExchangeListings.id, lockedListing.id), eq(sggExchangeListings.status, "published")));
    return { offer: inserted[0], negotiation: negotiationResult.negotiation, duplicate: false, created: true };
  });
  if (!outcome.duplicate) {
    await notify(listing.sellerUserId, "New marketplace offer", `${listing.title} received an offer.`, { listingId: listing.listingId, offerId: outcome.offer.offerId }, `offer-${outcome.offer.offerId}`);
    await event(userId, "offer.created", { listingId: listing.listingId, offerId: outcome.offer.offerId, amountCents }, { listingDbId: listing.id });
  }
  return { offer: outcome.offer, negotiation: outcome.negotiation, duplicate: outcome.duplicate };
}

async function loadParticipantOffer(userId: number, offerId: string) {
  const [offer] = await db.select().from(sggExchangeOffers).where(eq(sggExchangeOffers.offerId, offerId)).limit(1);
  if (!offer || ![offer.buyerUserId, offer.sellerUserId].includes(userId)) fail(404, "Offer not found");
  return offer;
}

export async function counterExchangeOffer(userId: number, offerId: string, input: Record<string, unknown>) {
  const parent = await loadParticipantOffer(userId, offerId);
  if (parent.status !== "open") fail(409, "Only open offers can be countered");
  if (parent.offeredByUserId === userId) fail(409, "The offerer cannot counter their own offer");
  if (isExpired(parent.expiresAt)) fail(409, "Expired offers cannot be countered");
  if (input.expiresAt && new Date(String(input.expiresAt)).getTime() < Date.now()) fail(400, "expiresAt cannot be in the past");
  const amountCents = cents(input.amountCents)!;
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  const duplicateCounteroffer = (existing: typeof sggExchangeOffers.$inferSelect) => {
    requireSameIdempotentPayload("Counteroffer", {
      parentOfferDbId: existing.parentOfferDbId, amountCents: existing.amountCents, currency: existing.currency,
      terms: existing.terms, message: existing.message,
    }, { parentOfferDbId: parent.id, amountCents, currency: parent.currency, terms: objectValue(input.terms), message: stringValue(input.message) || null });
    return { offer: existing, duplicate: true };
  };
  const [existing] = await db.select().from(sggExchangeOffers).where(and(eq(sggExchangeOffers.offeredByUserId, userId), eq(sggExchangeOffers.idempotencyKey, key))).limit(1);
  if (existing) return duplicateCounteroffer(existing);
  const [updatedParent] = await db.update(sggExchangeOffers).set({ status: "countered", updatedAt: new Date() }).where(and(eq(sggExchangeOffers.id, parent.id), eq(sggExchangeOffers.status, "open"))).returning();
  if (!updatedParent) fail(409, "Offer state changed concurrently");
  const [offer] = await db.insert(sggExchangeOffers).values({
    offerId: id("sggoffer"), listingDbId: parent.listingDbId, negotiationDbId: parent.negotiationDbId,
    buyerUserId: parent.buyerUserId, sellerUserId: parent.sellerUserId, offeredByUserId: userId, parentOfferDbId: parent.id,
    amountCents, currency: parent.currency, round: parent.round + 1, terms: objectValue(input.terms), message: stringValue(input.message) || null,
    expiresAt: input.expiresAt ? new Date(String(input.expiresAt)) : null, idempotencyKey: key,
  }).onConflictDoNothing().returning();
  if (!offer) {
    const [concurrent] = await db.select().from(sggExchangeOffers).where(and(eq(sggExchangeOffers.offeredByUserId, userId), eq(sggExchangeOffers.idempotencyKey, key))).limit(1);
    if (!concurrent) fail(409, "Counteroffer state changed concurrently");
    return duplicateCounteroffer(concurrent);
  }
  if (parent.negotiationDbId) await db.update(sggExchangeNegotiations).set({ currentOfferDbId: offer.id, updatedAt: new Date() }).where(eq(sggExchangeNegotiations.id, parent.negotiationDbId));
  const recipient = userId === parent.buyerUserId ? parent.sellerUserId : parent.buyerUserId;
  await notify(recipient, "Marketplace counteroffer", "A marketplace offer received a counteroffer.", { offerId: offer.offerId }, `counter-${offer.offerId}`);
  await event(userId, "offer.countered", { offerId: offer.offerId, parentOfferId: parent.offerId, amountCents }, { listingDbId: parent.listingDbId });
  return { offer, duplicate: false };
}

export async function respondExchangeOffer(userId: number, offerId: string, input: Record<string, unknown>) {
  const offer = await loadParticipantOffer(userId, offerId);
  if (offer.status !== "open") fail(409, "Only open offers can be answered");
  if (isExpired(offer.expiresAt)) fail(409, "Expired offers cannot be answered");
  const action = stringValue(input.action);
  if (!["accept", "reject", "withdraw"].includes(action)) fail(400, "action must be accept, reject or withdraw");
  if (action === "withdraw" && offer.offeredByUserId !== userId) fail(403, "Only the offerer can withdraw an offer");
  if (action !== "withdraw" && offer.offeredByUserId === userId) fail(403, "The offerer cannot accept or reject their own offer");
  if (action === "accept") {
    const [listing] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.id, offer.listingDbId)).limit(1);
    if (listing?.auctionEnabled && listing.auctionReserveCents != null && offer.amountCents < listing.auctionReserveCents) fail(409, "Auction reserve price has not been met");
  }
  const status = action === "accept" ? "accepted" : action === "reject" ? "rejected" : "withdrawn";
  const outcome = await db.transaction(async (tx) => {
    const [updatedOffer] = await tx.update(sggExchangeOffers).set({ status, updatedAt: new Date() }).where(and(eq(sggExchangeOffers.id, offer.id), eq(sggExchangeOffers.status, "open"))).returning();
    if (!updatedOffer) fail(409, "Offer state changed concurrently");
    let transaction = null as typeof sggExchangeTransactions.$inferSelect | null;
    if (status === "accepted") {
      await tx.update(sggExchangeOffers).set({ status: "rejected", updatedAt: new Date() }).where(and(eq(sggExchangeOffers.listingDbId, offer.listingDbId), eq(sggExchangeOffers.status, "open"), sql`${sggExchangeOffers.id} <> ${offer.id}`));
      if (offer.negotiationDbId) await tx.update(sggExchangeNegotiations).set({ status: "agreed", agreedAmountCents: offer.amountCents, updatedAt: new Date() }).where(eq(sggExchangeNegotiations.id, offer.negotiationDbId));
      const key = `accepted-${offer.offerId}`;
      const [existingTx] = await tx.select().from(sggExchangeTransactions).where(and(eq(sggExchangeTransactions.buyerUserId, offer.buyerUserId), eq(sggExchangeTransactions.idempotencyKey, key))).limit(1);
      if (existingTx) transaction = existingTx;
      else {
        const inserted = await tx.insert(sggExchangeTransactions).values({
          transactionId: id("sggtx"), listingDbId: offer.listingDbId, negotiationDbId: offer.negotiationDbId, offerDbId: offer.id,
          buyerUserId: offer.buyerUserId, sellerUserId: offer.sellerUserId, amountCents: offer.amountCents, currency: offer.currency,
          state: "authorization_required", authorization: { buyer: null, seller: null }, idempotencyKey: key,
        }).onConflictDoNothing().returning();
        if (inserted[0]) transaction = inserted[0];
        else {
          const [concurrent] = await tx.select().from(sggExchangeTransactions).where(and(eq(sggExchangeTransactions.buyerUserId, offer.buyerUserId), eq(sggExchangeTransactions.idempotencyKey, key))).limit(1);
          if (!concurrent) fail(409, "Transaction state changed concurrently");
          transaction = concurrent;
        }
      }
    } else {
      const remainingOpen = await tx.select({ count: sql<number>`count(*)::int` }).from(sggExchangeOffers).where(and(eq(sggExchangeOffers.listingDbId, offer.listingDbId), eq(sggExchangeOffers.status, "open")));
      if (Number(remainingOpen[0]?.count ?? 0) === 0) {
        await tx.update(sggExchangeListings).set({ status: "published", updatedAt: new Date() }).where(and(eq(sggExchangeListings.id, offer.listingDbId), eq(sggExchangeListings.status, "under_offer")));
      }
    }
    return { updatedOffer, transaction };
  });
  const recipient = userId === offer.buyerUserId ? offer.sellerUserId : offer.buyerUserId;
  await notify(recipient, "Marketplace offer update", `A marketplace offer was ${status}.`, { offerId, status }, `offer-${offerId}-${status}`);
  await event(userId, `offer.${status}`, { offerId, transactionId: outcome.transaction?.transactionId ?? null }, { listingDbId: offer.listingDbId, transactionDbId: outcome.transaction?.id ?? null });
  return { offer: outcome.updatedOffer, transaction: outcome.transaction };
}

async function loadParticipantTransaction(userId: number, transactionId: string) {
  const [transaction] = await db.select().from(sggExchangeTransactions).where(eq(sggExchangeTransactions.transactionId, transactionId)).limit(1);
  if (!transaction || ![transaction.buyerUserId, transaction.sellerUserId].includes(userId)) fail(404, "Transaction not found");
  return transaction;
}

export async function authorizeExchangeTransaction(userId: number, transactionId: string, input: Record<string, unknown>) {
  const participantTransaction = await loadParticipantTransaction(userId, transactionId);
  if (["completed", "cancelled"].includes(participantTransaction.state)) fail(409, "Terminal transactions cannot be authorized");
  if (input.approved !== true) fail(400, "approved must be true");
  assertSafePayload(input.evidence ?? {});
  const role = userId === participantTransaction.buyerUserId ? "buyer" : "seller";
  const approvalEvidence = objectValue(input.evidence);
  const approvalScope = stringValue(input.scope, "transaction_agreement");
  const outcome = await db.transaction(async (tx) => {
    const [transaction] = await tx.select().from(sggExchangeTransactions).where(eq(sggExchangeTransactions.id, participantTransaction.id)).limit(1).for("update");
    if (!transaction) fail(404, "Transaction not found");
    if (["completed", "cancelled"].includes(transaction.state)) fail(409, "Terminal transactions cannot be authorized");
    const existingAuthorization = objectValue(objectValue(transaction.authorization)[role]);
    if (existingAuthorization.approved === true) {
      requireSameIdempotentPayload("Transaction authorization", { evidence: existingAuthorization.evidence, scope: existingAuthorization.scope }, { evidence: approvalEvidence, scope: approvalScope });
      return {
        transaction,
        duplicate: true,
        bothApproved: objectValue(objectValue(transaction.authorization).buyer).approved === true && objectValue(objectValue(transaction.authorization).seller).approved === true,
      };
    }
    const approval = { approved: true, at: new Date().toISOString(), evidence: approvalEvidence, scope: approvalScope };
    const authorization = { ...objectValue(transaction.authorization), [role]: approval };
    const bothApproved = objectValue(authorization.buyer).approved === true && objectValue(authorization.seller).approved === true;
    let nextState = transaction.state;
    if (bothApproved && ["authorization_required", "due_diligence"].includes(transaction.state)) {
      const [diligence] = await tx.select().from(sggExchangeDueDiligence).where(and(eq(sggExchangeDueDiligence.listingDbId, transaction.listingDbId), eq(sggExchangeDueDiligence.buyerUserId, transaction.buyerUserId), eq(sggExchangeDueDiligence.transactionDbId, transaction.id))).orderBy(desc(sggExchangeDueDiligence.createdAt)).limit(1);
      if (diligence?.status === "completed") nextState = "settlement_pending";
    }
    const [updated] = await tx.update(sggExchangeTransactions).set({ authorization, state: nextState, updatedAt: new Date() }).where(eq(sggExchangeTransactions.id, transaction.id)).returning();
    return { transaction: updated!, duplicate: false, bothApproved };
  });
  if (!outcome.duplicate) await event(userId, "transaction.authorized", { transactionId, role, bothApproved: outcome.bothApproved }, { listingDbId: participantTransaction.listingDbId, transactionDbId: participantTransaction.id });
  return { transaction: outcome.transaction, bothApproved: outcome.bothApproved, duplicate: outcome.duplicate ? true : undefined, note: outcome.duplicate ? "This authorization was already recorded; real-money settlement and external ownership mutation are not performed by this backend action." : "This authorizes the transaction record only; real-money settlement and external ownership mutation are not performed by this backend action." };
}

export async function advanceExchangeTransaction(userId: number, transactionId: string, input: Record<string, unknown>) {
  const transaction = await loadParticipantTransaction(userId, transactionId);
  const action = stringValue(input.action);
  if (!["begin_due_diligence", "complete_due_diligence", "finalize_sandbox_transfer", "cancel"].includes(action)) fail(400, "Unsupported transaction action");
  let state = transaction.state;
  const transferEvidence = { ...objectValue(transaction.transferEvidence) };
  if (["completed", "cancelled"].includes(transaction.state)) fail(409, "Terminal transactions cannot be advanced");
  if (action === "begin_due_diligence") {
    if (!["authorization_required", "due_diligence"].includes(transaction.state)) fail(409, "Transaction cannot enter due diligence from its current state");
    const [diligence] = await db.select().from(sggExchangeDueDiligence).where(and(eq(sggExchangeDueDiligence.listingDbId, transaction.listingDbId), eq(sggExchangeDueDiligence.buyerUserId, transaction.buyerUserId), eq(sggExchangeDueDiligence.transactionDbId, transaction.id))).orderBy(desc(sggExchangeDueDiligence.createdAt)).limit(1);
    if (!diligence) fail(409, "A confidential due-diligence request is required before transaction diligence begins");
    state = "due_diligence";
  }
  if (action === "complete_due_diligence") {
    if (!["due_diligence", "settlement_pending"].includes(transaction.state)) fail(409, "Transaction is not in due diligence");
    const [diligence] = await db.select().from(sggExchangeDueDiligence).where(and(eq(sggExchangeDueDiligence.listingDbId, transaction.listingDbId), eq(sggExchangeDueDiligence.buyerUserId, transaction.buyerUserId), eq(sggExchangeDueDiligence.transactionDbId, transaction.id))).orderBy(desc(sggExchangeDueDiligence.createdAt)).limit(1);
    if (!diligence || diligence.status !== "completed") fail(409, "Confidential due diligence must be completed before this transaction state advances");
    state = objectValue(objectValue(transaction.authorization).buyer).approved === true && objectValue(objectValue(transaction.authorization).seller).approved === true ? "settlement_pending" : "authorization_required";
  }
  if (action === "cancel") {
    if (transaction.state === "completed") fail(409, "Completed transactions cannot be cancelled");
    const [linkedTransfer] = await db.select().from(secureTransfers).where(eq(secureTransfers.transactionDbId, transaction.id)).limit(1);
    if (linkedTransfer && !["completed", "recovered"].includes(linkedTransfer.state)) fail(409, "The linked secure transfer must be recovered or resolved before the marketplace transaction can be cancelled");
    state = "cancelled";
  }
  if (action === "finalize_sandbox_transfer") {
    if (transaction.state !== "settlement_pending") fail(409, "Buyer and seller authorization are required before settlement completion");
    if (input.finalTransferAuthorization !== true) fail(403, "Final ownership transfer and settlement require explicit final authorization");
    if (input.simulationOnly !== true) fail(403, "This backend only supports sandbox transfer completion evidence; real settlement/external transfer is forbidden");
    assertSafePayload(input.evidence ?? {});
    const [linkedTransfer] = await db.select().from(secureTransfers).where(eq(secureTransfers.transactionDbId, transaction.id)).limit(1);
    if (!linkedTransfer) fail(409, "A linked secure transfer workflow is required before marketplace settlement can complete");
    if (linkedTransfer.state !== "buyer_acceptance") fail(409, `Linked secure transfer must reach buyer_acceptance before marketplace finalization; current state is ${linkedTransfer.state}`);
    const completion = await completeSecureTransfer(userId, linkedTransfer.transferId, { finalTransferAuthorization: true, evidence: objectValue(input.evidence) });
    const [completedTransaction] = await db.select().from(sggExchangeTransactions).where(eq(sggExchangeTransactions.id, transaction.id)).limit(1);
    await event(userId, "transaction.finalize_sandbox_transfer", { transactionId, state: "completed", secureTransferId: linkedTransfer.transferId, governedTransferLifecycle: true }, { listingDbId: transaction.listingDbId, transactionDbId: transaction.id });
    return { transaction: completedTransaction, secureTransfer: completion.transfer, governedTransferLifecycle: true };
  }
  const updatePredicates = action === "finalize_sandbox_transfer"
    ? and(eq(sggExchangeTransactions.id, transaction.id), eq(sggExchangeTransactions.state, "settlement_pending"))
    : action === "cancel"
      ? and(eq(sggExchangeTransactions.id, transaction.id), inArray(sggExchangeTransactions.state, ["authorization_required", "due_diligence", "settlement_pending"]))
      : eq(sggExchangeTransactions.id, transaction.id);
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeTransactions).set({ state, transferEvidence, completedAt: state === "completed" ? new Date() : null, updatedAt: new Date() }).where(updatePredicates).returning();
    if (!row) fail(409, "Transaction state changed concurrently");
    if (state === "completed") {
      await tx.update(sggExchangeListings).set({ status: "sold", updatedAt: new Date() }).where(eq(sggExchangeListings.id, transaction.listingDbId));
      await tx.update(sggExchangeProfiles).set({ completedSalesCount: sql`completed_sales_count + 1`, updatedAt: new Date() }).where(and(eq(sggExchangeProfiles.userId, transaction.sellerUserId), eq(sggExchangeProfiles.role, "seller")));
    }
    if (state === "cancelled") await tx.update(sggExchangeListings).set({ status: "published", updatedAt: new Date() }).where(and(eq(sggExchangeListings.id, transaction.listingDbId), eq(sggExchangeListings.status, "under_offer")));
    return row;
  });
  if (state === "completed") {
    await notify(transaction.buyerUserId, "Sandbox marketplace transaction completed", "The authorized sandbox transaction was completed without real-money settlement or external ownership mutation.", { transactionId }, `tx-complete-buyer-${transactionId}`);
    await notify(transaction.sellerUserId, "Sandbox marketplace transaction completed", "The authorized sandbox transaction was completed without real-money settlement or external ownership mutation.", { transactionId }, `tx-complete-seller-${transactionId}`);
  }
  await event(userId, `transaction.${action}`, { transactionId, state }, { listingDbId: transaction.listingDbId, transactionDbId: transaction.id });
  return { transaction: updated };
}

export async function requestExchangeDueDiligence(userId: number, input: Record<string, unknown>) {
  const listingResult = await getExchangeListing(userId, stringValue(input.listingId), stringValue(input.privateAccessKey));
  const listing = listingResult.listing as typeof sggExchangeListings.$inferSelect;
  if (listing.sellerUserId === userId) fail(409, "The seller requests diligence through the transaction workflow, not buyer access");
  assertSafePayload(input.accessScope ?? {});
  let transactionDbId: number | null = null;
  if (input.expiresAt && new Date(String(input.expiresAt)).getTime() < Date.now()) fail(400, "expiresAt cannot be in the past");
  if (input.transactionId) {
    const tx = await loadParticipantTransaction(userId, stringValue(input.transactionId));
    if (tx.listingDbId !== listing.id) fail(400, "transactionId must belong to the requested listing");
    transactionDbId = tx.id;
  }
  const [existing] = await db.select().from(sggExchangeDueDiligence).where(and(eq(sggExchangeDueDiligence.listingDbId, listing.id), eq(sggExchangeDueDiligence.buyerUserId, userId), inArray(sggExchangeDueDiligence.status, ["requested", "access_granted", "in_progress"]))).limit(1);
  if (existing) {
    if (transactionDbId != null && existing.transactionDbId == null) {
      const [linked] = await db.update(sggExchangeDueDiligence).set({ transactionDbId, updatedAt: new Date() }).where(eq(sggExchangeDueDiligence.id, existing.id)).returning();
      return { diligence: linked ?? existing, duplicate: true };
    }
    return { diligence: existing, duplicate: true };
  }
  const [created] = await db.insert(sggExchangeDueDiligence).values({
    diligenceId: id("sggdd"), transactionDbId, listingDbId: listing.id, buyerUserId: userId, sellerUserId: listing.sellerUserId,
    accessScope: objectValue(input.accessScope), expiresAt: input.expiresAt ? new Date(String(input.expiresAt)) : null,
  }).returning();
  await notify(listing.sellerUserId, "Due diligence requested", `${listing.title} has a confidential due-diligence request.`, { listingId: listing.listingId, diligenceId: created!.diligenceId }, `dd-${created!.diligenceId}`);
  await event(userId, "due_diligence.requested", { diligenceId: created!.diligenceId, listingId: listing.listingId }, { listingDbId: listing.id, transactionDbId });
  return { diligence: created!, duplicate: false };
}

async function loadDiligenceParticipant(userId: number, diligenceId: string) {
  const [row] = await db.select().from(sggExchangeDueDiligence).where(eq(sggExchangeDueDiligence.diligenceId, diligenceId)).limit(1);
  if (!row || ![row.buyerUserId, row.sellerUserId].includes(userId)) fail(404, "Due diligence record not found");
  return row;
}

export async function grantExchangeDueDiligence(userId: number, diligenceId: string, input: Record<string, unknown>) {
  const diligence = await loadDiligenceParticipant(userId, diligenceId);
  if (diligence.sellerUserId !== userId) fail(403, "Only the seller can grant confidential diligence access");
  if (diligence.expiresAt && diligence.expiresAt.getTime() < Date.now()) fail(409, "Due diligence access request has expired");
  assertSafePayload(input.confidentialData ?? {});
  const [listing] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.id, diligence.listingDbId)).limit(1);
  let passportSummary: Record<string, unknown> = {};
  if (listing?.businessId != null) {
    const [passport] = await db.select().from(sggExchangePassports).where(eq(sggExchangePassports.businessId, listing.businessId)).orderBy(desc(sggExchangePassports.version)).limit(1);
    if (passport) passportSummary = {
      passportId: passport.passportId,
      evidenceHash: passport.evidenceHash,
      identity: passport.identity,
      ownership: passport.ownership,
      financials: passport.financials,
      performance: passport.performance,
      security: passport.security,
      transferEligibility: passport.transferEligibility,
      sellerClaimsSeparated: true,
    };
  }
  const confidentialData = { passportSummary, sellerSupplied: objectValue(input.confidentialData), secretsIncluded: false };
  const [updated] = await db.update(sggExchangeDueDiligence).set({ status: "access_granted", confidentialData, updatedAt: new Date() }).where(eq(sggExchangeDueDiligence.id, diligence.id)).returning();
  await notify(diligence.buyerUserId, "Due diligence access granted", "Confidential diligence access was granted for a marketplace listing.", { diligenceId }, `dd-grant-${diligenceId}`);
  await event(userId, "due_diligence.access_granted", { diligenceId }, { listingDbId: diligence.listingDbId, transactionDbId: diligence.transactionDbId });
  return { diligence: updated };
}

export async function completeExchangeDueDiligence(userId: number, diligenceId: string, input: Record<string, unknown>) {
  const diligence = await loadDiligenceParticipant(userId, diligenceId);
  if (diligence.buyerUserId !== userId) fail(403, "Only the buyer can complete diligence findings");
  if (!["access_granted", "in_progress"].includes(diligence.status)) fail(409, "Diligence access has not been granted");
  if (diligence.expiresAt && diligence.expiresAt.getTime() < Date.now()) fail(409, "Due diligence access has expired");
  assertSafePayload(input.findings ?? []);
  assertSafePayload(input.riskRegister ?? []);
  assertSafePayload(input.postAcquisitionStrategy ?? {});
  if (!arrayValue(input.findings).length) fail(400, "findings are required to complete due diligence");
  const [updated] = await db.update(sggExchangeDueDiligence).set({
    status: "completed", findings: arrayValue(input.findings).slice(0, 100), riskRegister: arrayValue(input.riskRegister).slice(0, 100),
    postAcquisitionStrategy: objectValue(input.postAcquisitionStrategy), completedAt: new Date(), updatedAt: new Date(),
  }).where(eq(sggExchangeDueDiligence.id, diligence.id)).returning();
  await event(userId, "due_diligence.completed", { diligenceId }, { listingDbId: diligence.listingDbId, transactionDbId: diligence.transactionDbId });
  return { diligence: updated };
}

export async function prepareBusinessSale(userId: number, input: Record<string, unknown>) {
  const businessId = Number(input.businessId);
  if (!Number.isInteger(businessId) || businessId <= 0) fail(400, "businessId is required");
  const business = await loadOwnedBusiness(userId, businessId);
  const ownership = await verifyExchangeOwnership(userId, { businessId });
  const passportResult = await generateBusinessPassport(userId, {
    businessId,
    sellerClaims: input.sellerClaims ?? {},
    estimates: input.estimates ?? {},
    projections: input.projections ?? {},
    simulations: input.simulations ?? {},
  });
  const valuationResult = await prepareBusinessValuation(userId, { businessId, passportId: passportResult.passport.passportId, comparables: input.comparables ?? [] });
  const listingType = stringValue(input.listingType, business.businessType === "saas" ? "saas" : business.businessType === "ecommerce" ? "ecommerce" : business.businessType === "agency" ? "agency" : "software");
  validateListingType(listingType);
  const existingRows = await db.select().from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, userId), eq(sggExchangeListings.businessId, businessId), inArray(sggExchangeListings.status, ["draft", "validated", "published", "under_offer", "paused"]))).orderBy(desc(sggExchangeListings.updatedAt)).limit(1);
  let listing = existingRows[0] ?? null;
  let reusedExistingListing = false;
  if (listing) {
    const requestedTerms = input.terms ?? objectValue(input.authorization).terms ?? {};
    if (!objectContainsSubset(objectValue(listing.terms), objectValue(requestedTerms))) fail(409, "An active listing already exists with different selling terms; revise authorization explicitly before changing terms");
  }
  if (!listing) {
    const priorListings = await db.select({ count: sql<number>`count(*)::int` }).from(sggExchangeListings).where(and(eq(sggExchangeListings.sellerUserId, userId), eq(sggExchangeListings.businessId, businessId)));
    const saleSequence = Number(priorListings[0]?.count ?? 0) + 1;
    const created = await createExchangeListing(userId, {
      businessId,
      listingType,
      title: stringValue(input.title, `Sale of ${business.name}`),
      summary: stringValue(input.summary, `Evidence-backed marketplace listing for ${business.name}. Seller claims, estimates and projections are separated in the Business Digital Passport.`),
      fixedPriceCents: input.fixedPriceCents ?? valuationResult.valuation.midCents,
      visibility: input.visibility ?? "public",
      privateAccessKey: input.privateAccessKey,
      sellerClaims: input.sellerClaims ?? {},
      terms: input.terms ?? {},
      metadata: { ashBrokerPrepared: true },
      idempotencyKey: stringValue(input.idempotencyKey, `ash-sale-${businessId}-${saleSequence}-${hash({ listingType, title: stringValue(input.title, `Sale of ${business.name}`), fixedPriceCents: input.fixedPriceCents ?? valuationResult.valuation.midCents, terms: objectValue(input.terms), sellerClaims: objectValue(input.sellerClaims) }).slice(0, 24)}`),
    });
    listing = created.listing as typeof sggExchangeListings.$inferSelect;
  } else reusedExistingListing = true;
  if (["draft", "rejected", "paused"].includes(listing.status)) listing = (await validateExchangeListing(userId, listing.listingId)).listing as typeof sggExchangeListings.$inferSelect;
  if (input.authorization && objectValue(input.authorization).approved === true && listing.authorizationStatus !== "authorized") {
    listing = (await authorizeExchangeListing(userId, listing.listingId, { ...objectValue(input.authorization), terms: input.terms ?? objectValue(input.authorization).terms })).listing as typeof sggExchangeListings.$inferSelect;
  }
  let publishResult: Record<string, unknown> = { requested: input.publish === true, published: false };
  if (input.publish === true) {
    const published = await publishExchangeListing(userId, listing.listingId);
    listing = published.listing as typeof sggExchangeListings.$inferSelect;
    publishResult = { requested: true, published: listing.status === "published" || listing.status === "under_offer", duplicate: published.duplicate === true };
  }
  return {
    business,
    ownershipVerification: ownership.verification,
    passport: passportResult.passport,
    valuation: valuationResult.valuation,
    listing,
    reusedExistingListing,
    publishResult,
    readiness: {
      ownershipVerified: true,
      performanceInspected: true,
      transferableAssetsIdentified: objectValue(passportResult.passport.transferEligibility).transferableAssetsIdentified === true,
      termsEstablished: listing.authorizationStatus === "authorized",
      operatingMaintenanceContinues: stringValue(input.maintenanceInstruction, "continue") !== "pause",
    },
    note: "ASH prepared the sale using verified internal evidence. Sale price is not guaranteed; binding agreements, final ownership transfer and settlement require separate authorization.",
  };
}

export async function executeAshBrokerCommand(userId: number, input: Record<string, unknown>) {
  const command = stringValue(input.command);
  const match = /sell\s+business\s*#?\s*(\d+)/i.exec(command);
  if (!match) fail(400, "Supported broker command form: 'Hey ASH, sell Business #2.'");
  const ordinal = Math.max(1, Number(match[1]));
  const businesses = await db.select().from(businessesTable).where(eq(businessesTable.ownerId, userId)).orderBy(asc(businessesTable.id)).limit(200);
  const business = businesses[ordinal - 1];
  if (!business) fail(404, `Business #${ordinal} was not found in the owner's ordered business portfolio`);
  const result = await prepareBusinessSale(userId, { ...input, businessId: business.id });
  return { command, resolvedBusinessOrdinal: ordinal, ...result };
}

export async function acquisitionIntelligence(userId: number, input: Record<string, unknown>) {
  const search = await searchExchangeListings(userId, input);
  const compared = search.results.slice(0, 50).map((row) => {
    const factors = objectValue(row.valuation?.factors);
    const price = row.listing.fixedPriceCents ?? row.listing.auctionStartCents ?? 0;
    const revenue = Number(factors.revenueCents ?? 0);
    const profit = Number(factors.profitCents ?? 0);
    const automationScore = Number(factors.automationEfficiencyScore ?? 0);
    return {
      listing: row.listing,
      valuation: row.valuation,
      verifiedFinancialEvidence: revenue > 0 || Number(factors.expensesCents ?? 0) > 0,
      priceToRevenueRatio: revenue > 0 ? Number((Number(price) / revenue).toFixed(3)) : null,
      profitMarginBps: revenue > 0 ? Math.round((profit / revenue) * 10000) : null,
      risks: [
        ...(revenue <= 0 ? ["verified revenue not established"] : []),
        ...(profit < 0 ? ["negative verified profit"] : []),
        ...(Number(factors.technicalDebtIssueCount ?? 0) > 0 ? ["technical debt issues observed"] : []),
        ...(arrayValue(factors.reliableComparableTransactions).length ? [] : ["limited comparable transaction evidence"]),
      ].slice(0, 10),
      growthOpportunities: [
        ...(automationScore < 60 ? ["automation efficiency improvement"] : []),
        ...(revenue > 0 && profit > 0 ? ["scale verified profitable acquisition channels after diligence"] : ["validate missing revenue/retention measurements before scaling"]),
        "post-acquisition software quality and technical-debt reduction review",
      ].slice(0, 10),
      postAcquisitionStrategy: {
        first30Days: ["verify external financial statements", "map integrations and ownership transfer requirements", "stabilize operations before growth spend"],
        prohibitedAssumptions: "No revenue multiple, growth projection or sale outcome is guaranteed.",
      },
    };
  });
  return { query: input, results: compared, count: compared.length };
}

export async function createServicePackage(userId: number, input: Record<string, unknown>) {
  assertSafePayload(input.pricing ?? {});
  assertSafePayload(input.buyerRequirements ?? []);
  assertSafePayload(input.metadata ?? {});
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  const name = stringValue(input.name).slice(0, 180);
  const description = stringValue(input.description).slice(0, 4000);
  if (!name || !description) fail(400, "name and description are required");
  await ensureSellerProfile(userId);
  let listingDbId: number | null = null;
  if (input.listingId) {
    const listing = await loadSellerListing(userId, stringValue(input.listingId));
    if (listing.listingType !== "professional_service") fail(400, "listingId must reference a professional_service listing");
    listingDbId = listing.id;
  }
  const duplicatePackage = (existing: typeof sggExchangeServicePackages.$inferSelect) => {
    requireSameIdempotentPayload("Service package", {
      listingDbId: existing.listingDbId, name: existing.name, description: existing.description, category: existing.category,
      pricing: existing.pricing, buyerRequirements: existing.buyerRequirements, deliveryDays: existing.deliveryDays, revisionsIncluded: existing.revisionsIncluded,
    }, {
      listingDbId, name, description, category: stringValue(input.category, "professional_service"), pricing: objectValue(input.pricing),
      buyerRequirements: arrayValue(input.buyerRequirements), deliveryDays: Math.max(1, Math.min(365, Number(input.deliveryDays ?? 7))), revisionsIncluded: Math.max(0, Math.min(20, Number(input.revisionsIncluded ?? 1))),
    });
    return { package: existing, duplicate: true };
  };
  const [existing] = await db.select().from(sggExchangeServicePackages).where(and(eq(sggExchangeServicePackages.sellerUserId, userId), eq(sggExchangeServicePackages.idempotencyKey, key))).limit(1);
  if (existing) return duplicatePackage(existing);
  const [created] = await db.insert(sggExchangeServicePackages).values({
    packageId: id("sggsvc"), listingDbId, sellerUserId: userId, name, description,
    category: stringValue(input.category, "professional_service"), pricing: objectValue(input.pricing), buyerRequirements: arrayValue(input.buyerRequirements),
    deliveryDays: Math.max(1, Math.min(365, Number(input.deliveryDays ?? 7))), revisionsIncluded: Math.max(0, Math.min(20, Number(input.revisionsIncluded ?? 1))),
    metadata: objectValue(input.metadata), idempotencyKey: key,
  }).onConflictDoNothing().returning();
  if (!created) {
    const [concurrent] = await db.select().from(sggExchangeServicePackages).where(and(eq(sggExchangeServicePackages.sellerUserId, userId), eq(sggExchangeServicePackages.idempotencyKey, key))).limit(1);
    if (!concurrent) fail(409, "Service package state changed concurrently");
    return duplicatePackage(concurrent);
  }
  await event(userId, "service_package.created", { packageId: created.packageId });
  return { package: created, duplicate: false };
}

export async function marketServicePackage(userId: number, packageId: string, input: Record<string, unknown>) {
  const [pkg] = await db.select().from(sggExchangeServicePackages).where(eq(sggExchangeServicePackages.packageId, packageId)).limit(1);
  if (!pkg || pkg.sellerUserId !== userId) fail(404, "Service package not found");
  if (pkg.status !== "active") fail(409, "Only active service packages can be marketed");
  const businessId = Number(input.businessId);
  if (!Number.isInteger(businessId) || businessId <= 0) fail(400, "businessId is required so service marketing uses the owner's authorized business scope");
  await loadOwnedBusiness(userId, businessId);
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  if (pkg.listingDbId) {
    const [listing] = await db.select().from(sggExchangeListings).where(eq(sggExchangeListings.id, pkg.listingDbId)).limit(1);
    if (!listing || !["published", "under_offer"].includes(listing.status)) fail(409, "The linked professional-service listing must be published before marketing");
  }
  const objective = stringValue(input.objective, `Generate qualified buyer inquiries for professional service package ${pkg.packageId}`);
  const campaignResult = await createAcquisitionCampaign(userId, {
    businessId,
    name: stringValue(input.campaignName, `Market ${pkg.name}`),
    channelType: "organic",
    objective,
    idempotencyKey: key,
    attribution: { source: "sgg_exchange", packageId: pkg.packageId },
    metadata: { sggExchangeServicePackageId: pkg.packageId, sandboxOnly: true, noPaidSpendAuthorized: true },
  }) as Record<string, unknown>;
  if (typeof campaignResult.error === "string") fail(Number(campaignResult.status ?? 400), campaignResult.error);
  const campaign = objectValue(campaignResult.campaign);
  const existingMarketing = arrayValue(objectValue(pkg.metadata).marketing);
  const alreadyRecorded = existingMarketing.some((item) => objectValue(item).campaignId === campaign.campaignId);
  const marketing = alreadyRecorded ? existingMarketing : [...existingMarketing, {
    campaignId: campaign.campaignId ?? null,
    objective,
    channelType: "organic",
    sandboxOnly: true,
    createdAt: new Date().toISOString(),
  }].slice(-20);
  const [updated] = await db.update(sggExchangeServicePackages).set({ metadata: { ...objectValue(pkg.metadata), marketing }, updatedAt: new Date() }).where(eq(sggExchangeServicePackages.id, pkg.id)).returning();
  await event(userId, "service_package.marketed", { packageId, campaignId: campaign.campaignId ?? null });
  return { package: updated, campaign, duplicate: campaignResult.duplicate === true, sandboxOnly: true, note: "Service marketing is drafted through the existing acquisition system with no paid spend or external publishing executed." };
}

export async function submitServiceProposal(userId: number, input: Record<string, unknown>) {
  const [pkg] = await db.select().from(sggExchangeServicePackages).where(eq(sggExchangeServicePackages.packageId, stringValue(input.packageId))).limit(1);
  if (!pkg || pkg.status !== "active") fail(404, "Service package not found");
  if (pkg.sellerUserId === userId) fail(409, "The seller cannot buy their own service package");
  assertSafePayload(input.requirements ?? {});
  assertSafePayload(input.terms ?? {});
  const key = stringValue(input.idempotencyKey);
  if (!key) fail(400, "idempotencyKey is required");
  const businessId = typeof input.businessId === "number" ? input.businessId : null;
  if (businessId != null) await loadOwnedBusiness(userId, businessId);
  const duplicateProposal = (existing: typeof sggExchangeServiceProposals.$inferSelect) => {
    requireSameIdempotentPayload("Service proposal", {
      packageDbId: existing.packageDbId, businessId: existing.businessId, amountCents: existing.amountCents, currency: existing.currency,
      requirements: existing.requirements, terms: existing.terms,
    }, {
      packageDbId: pkg.id, businessId, amountCents: cents(input.amountCents)!, currency: stringValue(input.currency, "USD").toUpperCase(),
      requirements: objectValue(input.requirements), terms: objectValue(input.terms),
    });
    return { proposal: existing, duplicate: true };
  };
  const [existing] = await db.select().from(sggExchangeServiceProposals).where(and(eq(sggExchangeServiceProposals.buyerUserId, userId), eq(sggExchangeServiceProposals.idempotencyKey, key))).limit(1);
  if (existing) return duplicateProposal(existing);
  await ensureBuyerProfile(userId);
  const [created] = await db.insert(sggExchangeServiceProposals).values({
    proposalId: id("sggprop"), packageDbId: pkg.id, buyerUserId: userId, sellerUserId: pkg.sellerUserId, businessId,
    requirements: objectValue(input.requirements), amountCents: cents(input.amountCents)!, currency: stringValue(input.currency, "USD").toUpperCase(),
    terms: objectValue(input.terms), idempotencyKey: key,
  }).onConflictDoNothing().returning();
  if (!created) {
    const [concurrent] = await db.select().from(sggExchangeServiceProposals).where(and(eq(sggExchangeServiceProposals.buyerUserId, userId), eq(sggExchangeServiceProposals.idempotencyKey, key))).limit(1);
    if (!concurrent) fail(409, "Service proposal state changed concurrently");
    return duplicateProposal(concurrent);
  }
  await notify(pkg.sellerUserId, "New service proposal", `${pkg.name} received a buyer proposal.`, { proposalId: created.proposalId }, `svcprop-${created.proposalId}`);
  await event(userId, "service_proposal.submitted", { proposalId: created.proposalId, packageId: pkg.packageId });
  return { proposal: created, duplicate: false };
}

export async function acceptServiceProposal(userId: number, proposalId: string, input: Record<string, unknown>) {
  const [proposal] = await db.select().from(sggExchangeServiceProposals).where(eq(sggExchangeServiceProposals.proposalId, proposalId)).limit(1);
  if (!proposal || proposal.sellerUserId !== userId) fail(404, "Service proposal not found");
  if (!["submitted", "accepted"].includes(proposal.status)) fail(409, "Only submitted proposals can be accepted");
  if (input.approved !== true) fail(403, "Service fulfillment requires explicit seller authorization");
  const key = stringValue(input.idempotencyKey, `agreement-${proposal.proposalId}`);
  const [existing] = await db.select().from(sggExchangeServiceAgreements).where(and(eq(sggExchangeServiceAgreements.buyerUserId, proposal.buyerUserId), eq(sggExchangeServiceAgreements.idempotencyKey, key))).limit(1);
  if (existing) {
    const milestones = await db.select().from(sggExchangeServiceMilestones).where(eq(sggExchangeServiceMilestones.agreementDbId, existing.id)).orderBy(asc(sggExchangeServiceMilestones.sequence));
    return { agreement: existing, milestones, duplicate: true };
  }
  const outcome = await db.transaction(async (tx) => {
    const [acceptedProposal] = await tx.update(sggExchangeServiceProposals).set({ status: "accepted", updatedAt: new Date() }).where(and(eq(sggExchangeServiceProposals.id, proposal.id), eq(sggExchangeServiceProposals.status, "submitted"))).returning();
    if (!acceptedProposal) {
      const [priorAgreement] = await tx.select().from(sggExchangeServiceAgreements).where(eq(sggExchangeServiceAgreements.proposalDbId, proposal.id)).limit(1);
      if (!priorAgreement) fail(409, "Proposal state changed concurrently");
      const milestones = await tx.select().from(sggExchangeServiceMilestones).where(eq(sggExchangeServiceMilestones.agreementDbId, priorAgreement.id)).orderBy(asc(sggExchangeServiceMilestones.sequence));
      return { agreement: priorAgreement, milestones, duplicate: true, created: false };
    }
    const inserted = await tx.insert(sggExchangeServiceAgreements).values({
      agreementId: id("sggagr"), proposalDbId: proposal.id, packageDbId: proposal.packageDbId, buyerUserId: proposal.buyerUserId, sellerUserId: proposal.sellerUserId,
      businessId: proposal.businessId, amountCents: proposal.amountCents, currency: proposal.currency,
      authorization: { sellerAcceptedAt: new Date().toISOString(), bindingServiceAgreement: true, sandboxFulfillment: true }, idempotencyKey: key,
    }).onConflictDoNothing().returning();
    let agreement = inserted[0];
    let created = Boolean(agreement);
    if (!agreement) {
      const [concurrent] = await tx.select().from(sggExchangeServiceAgreements).where(eq(sggExchangeServiceAgreements.proposalDbId, proposal.id)).limit(1);
      if (!concurrent) fail(409, "Service agreement state changed concurrently");
      agreement = concurrent;
    }
    const rows = [];
    if (created) {
      const milestoneInputs = arrayValue(objectValue(proposal.terms).milestones);
      const milestones = milestoneInputs.length ? milestoneInputs : [{ title: "Service delivery", amountCents: proposal.amountCents }];
      for (const [index, item] of milestones.slice(0, 20).entries()) {
        const obj = objectValue(item);
        const [milestone] = await tx.insert(sggExchangeServiceMilestones).values({
          milestoneId: id("sggmile"), agreementDbId: agreement.id, sequence: index + 1,
          title: stringValue(obj.title, `Milestone ${index + 1}`), amountCents: cents(obj.amountCents, "milestone amountCents", false) ?? 0,
          dueAt: obj.dueAt ? new Date(String(obj.dueAt)) : null,
        }).returning();
        rows.push(milestone!);
      }
    } else {
      rows.push(...await tx.select().from(sggExchangeServiceMilestones).where(eq(sggExchangeServiceMilestones.agreementDbId, agreement.id)).orderBy(asc(sggExchangeServiceMilestones.sequence)));
    }
    return { agreement, milestones: rows, duplicate: !created, created };
  });
  if (!outcome.duplicate) {
    await notify(proposal.buyerUserId, "Service proposal accepted", "Your professional-service proposal was accepted.", { agreementId: outcome.agreement.agreementId }, `svcagr-${outcome.agreement.agreementId}`);
    await event(userId, "service_agreement.created", { agreementId: outcome.agreement.agreementId, proposalId }, { agreementDbId: outcome.agreement.id });
  }
  return { agreement: outcome.agreement, milestones: outcome.milestones, duplicate: outcome.duplicate };
}

async function loadAgreementParticipant(userId: number, agreementId: string) {
  const [agreement] = await db.select().from(sggExchangeServiceAgreements).where(eq(sggExchangeServiceAgreements.agreementId, agreementId)).limit(1);
  if (!agreement || ![agreement.buyerUserId, agreement.sellerUserId].includes(userId)) fail(404, "Service agreement not found");
  return agreement;
}

export async function fulfillServiceAgreement(userId: number, agreementId: string, input: Record<string, unknown>) {
  const agreement = await loadAgreementParticipant(userId, agreementId);
  if (agreement.sellerUserId !== userId) fail(403, "Only the seller can fulfill the service agreement");
  if (!["authorized", "in_progress", "revision_requested"].includes(agreement.status)) fail(409, "Agreement is not in a fulfillable state");
  const key = stringValue(input.idempotencyKey, `svc-fulfill-${agreement.agreementId}`);
  const created = await createOmegaTask(userId, {
    businessId: agreement.businessId ?? undefined,
    departmentKey: "backend-engineering",
    roleKey: "omega-backend-engineering-implementation-specialist",
    title: `Fulfill service agreement ${agreement.agreementId}`,
    instructions: stringValue(input.instructions, "Produce bounded sandbox service deliverable evidence using authorized engineering systems; do not deploy production or mutate external accounts."),
    input: { agreementId: agreement.agreementId, requirements: input.requirements ?? {}, sandboxOnly: true },
    costBudgetCents: Math.min(500, cents(input.costBudgetCents, "costBudgetCents", false) ?? 5),
    maxRetries: 0,
    requiresReview: true,
    triggerType: "event",
    triggerReference: `sgg-service:${agreement.agreementId}`,
    metadata: { sggExchangeServiceAgreementId: agreement.agreementId, sandboxOnly: true },
    idempotencyKey: key,
  });
  if (created.duplicate !== true) {
    await db.update(sggExchangeServiceAgreements).set({ status: "in_progress", startedAt: new Date(), metadata: { ...objectValue(agreement.metadata), fulfillmentOmegaTaskId: created.task.taskId }, updatedAt: new Date() }).where(eq(sggExchangeServiceAgreements.id, agreement.id));
    await event(userId, "service_agreement.fulfillment_started", { agreementId, omegaTaskId: created.task.taskId }, { agreementDbId: agreement.id });
  }
  return { agreementId, omegaTask: created.task, duplicate: created.duplicate === true, sandboxOnly: true };
}

async function loadMilestoneForAgreement(agreementDbId: number, milestoneId: string) {
  const [milestone] = await db.select().from(sggExchangeServiceMilestones).where(and(eq(sggExchangeServiceMilestones.agreementDbId, agreementDbId), eq(sggExchangeServiceMilestones.milestoneId, milestoneId))).limit(1);
  if (!milestone) fail(404, "Service milestone not found");
  return milestone;
}

export async function deliverServiceMilestone(userId: number, agreementId: string, milestoneId: string, input: Record<string, unknown>) {
  const agreement = await loadAgreementParticipant(userId, agreementId);
  if (agreement.sellerUserId !== userId) fail(403, "Only the seller can deliver milestones");
  const milestone = await loadMilestoneForAgreement(agreement.id, milestoneId);
  if (!["pending", "in_progress", "revision_requested"].includes(milestone.status)) fail(409, "Milestone cannot be delivered from its current state");
  assertSafePayload(input.deliverables ?? []);
  assertSafePayload(input.progress ?? {});
  const deliverables = arrayValue(input.deliverables).slice(0, 50);
  if (!deliverables.length) fail(400, "deliverables are required");
  const omegaTaskIds = deliverables.map((item) => stringValue(objectValue(item).omegaTaskId)).filter(Boolean);
  for (const omegaTaskId of omegaTaskIds) {
    const [task] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.taskId, omegaTaskId))).limit(1);
    if (!task) fail(400, "Referenced OMEGA fulfillment task was not found for the seller");
    if (task.status !== "completed") fail(409, "Referenced OMEGA fulfillment task must complete before milestone delivery");
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeServiceMilestones).set({
      status: "delivered", deliverables, progress: { ...objectValue(input.progress), percentComplete: 100, sellerReportedAt: new Date().toISOString() }, deliveredAt: new Date(), updatedAt: new Date(),
    }).where(and(eq(sggExchangeServiceMilestones.id, milestone.id), inArray(sggExchangeServiceMilestones.status, ["pending", "in_progress", "revision_requested"]))).returning();
    if (!row) fail(409, "Milestone state changed concurrently");
    await tx.update(sggExchangeServiceAgreements).set({ status: "delivered", updatedAt: new Date() }).where(eq(sggExchangeServiceAgreements.id, agreement.id));
    return row;
  });
  await notify(agreement.buyerUserId, "Service milestone delivered", "A professional-service milestone is ready for review.", { agreementId, milestoneId }, `deliver-${milestoneId}-${Date.now()}`);
  await event(userId, "service_milestone.delivered", { agreementId, milestoneId }, { agreementDbId: agreement.id });
  return { milestone: updated };
}

export async function reviewServiceMilestone(userId: number, agreementId: string, milestoneId: string, input: Record<string, unknown>) {
  const agreement = await loadAgreementParticipant(userId, agreementId);
  if (agreement.buyerUserId !== userId) fail(403, "Only the buyer can accept milestones or request revisions");
  const milestone = await loadMilestoneForAgreement(agreement.id, milestoneId);
  const action = stringValue(input.action);
  if (!["accept", "request_revision"].includes(action)) fail(400, "action must be accept or request_revision");
  if (milestone.status !== "delivered") fail(409, "Only delivered milestones can be reviewed");
  if (action === "request_revision") {
    const reason = stringValue(input.reason);
    if (!reason) fail(400, "reason is required for revision requests");
    const revisions = [...arrayValue(milestone.revisions), { reason, requestedAt: new Date().toISOString() }];
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(sggExchangeServiceMilestones).set({ status: "revision_requested", revisions, updatedAt: new Date() }).where(and(eq(sggExchangeServiceMilestones.id, milestone.id), eq(sggExchangeServiceMilestones.status, "delivered"))).returning();
      if (!row) fail(409, "Milestone state changed concurrently");
      await tx.update(sggExchangeServiceAgreements).set({ status: "revision_requested", updatedAt: new Date() }).where(eq(sggExchangeServiceAgreements.id, agreement.id));
      return row;
    });
    await event(userId, "service_milestone.revision_requested", { agreementId, milestoneId, reason }, { agreementDbId: agreement.id });
    return { milestone: updated };
  }
  const acceptance = { accepted: true, acceptedAt: new Date().toISOString(), note: stringValue(input.note) || null };
  const acceptanceOutcome = await db.transaction(async (tx) => {
    const [row] = await tx.update(sggExchangeServiceMilestones).set({ status: "accepted", acceptance, acceptedAt: new Date(), updatedAt: new Date() }).where(and(eq(sggExchangeServiceMilestones.id, milestone.id), eq(sggExchangeServiceMilestones.status, "delivered"))).returning();
    if (!row) fail(409, "Milestone state changed concurrently");
    const remaining = await tx.select({ count: sql<number>`count(*)::int` }).from(sggExchangeServiceMilestones).where(and(eq(sggExchangeServiceMilestones.agreementDbId, agreement.id), sql`${sggExchangeServiceMilestones.status} <> 'accepted'`));
    const completed = Number(remaining[0]?.count ?? 0) === 0;
    if (completed) {
      await tx.update(sggExchangeServiceAgreements).set({ status: "accepted", acceptedAt: new Date(), updatedAt: new Date() }).where(eq(sggExchangeServiceAgreements.id, agreement.id));
      await tx.update(sggExchangeProfiles).set({ completedServicesCount: sql`completed_services_count + 1`, updatedAt: new Date() }).where(and(eq(sggExchangeProfiles.userId, agreement.sellerUserId), eq(sggExchangeProfiles.role, "seller")));
      await tx.update(sggExchangeProfiles).set({ completedServicesCount: sql`completed_services_count + 1`, updatedAt: new Date() }).where(and(eq(sggExchangeProfiles.userId, agreement.buyerUserId), eq(sggExchangeProfiles.role, "buyer")));
    }
    return { milestone: row, completed };
  });
  const updated = acceptanceOutcome.milestone;
  await event(userId, "service_milestone.accepted", { agreementId, milestoneId }, { agreementDbId: agreement.id });
  return { milestone: updated, agreementCompleted: acceptanceOutcome.completed };
}

export async function cancelOrDisputeServiceAgreement(userId: number, agreementId: string, input: Record<string, unknown>) {
  const agreement = await loadAgreementParticipant(userId, agreementId);
  const action = stringValue(input.action);
  if (!["cancel", "dispute"].includes(action)) fail(400, "action must be cancel or dispute");
  if (["accepted", "cancelled"].includes(agreement.status)) fail(409, "Agreement is already terminal");
  const reason = stringValue(input.reason);
  if (!reason) fail(400, "reason is required");
  const status = action === "cancel" ? "cancelled" : "disputed";
  const [updated] = await db.update(sggExchangeServiceAgreements).set({ status, cancelledAt: action === "cancel" ? new Date() : null, disputeReason: action === "dispute" ? reason : null, updatedAt: new Date() }).where(and(eq(sggExchangeServiceAgreements.id, agreement.id), sql`${sggExchangeServiceAgreements.status} not in ('accepted', 'cancelled')`)).returning();
  if (!updated) fail(409, "Agreement state changed concurrently");
  await event(userId, `service_agreement.${status}`, { agreementId, reason }, { agreementDbId: agreement.id });
  return { agreement: updated };
}

export async function resolveServiceDispute(userId: number, agreementId: string, input: Record<string, unknown>, admin = false) {
  if (!admin) fail(403, "Dispute resolution requires an administrator");
  const [agreement] = await db.select().from(sggExchangeServiceAgreements).where(eq(sggExchangeServiceAgreements.agreementId, agreementId)).limit(1);
  if (!agreement) fail(404, "Service agreement not found");
  if (agreement.status !== "disputed") fail(409, "Only disputed agreements can be resolved");
  const outcome = stringValue(input.outcome);
  if (!["resume", "cancel"].includes(outcome)) fail(400, "outcome must be resume or cancel");
  const favoredParty = stringValue(input.favoredParty, "neutral");
  if (!["buyer", "seller", "neutral"].includes(favoredParty)) fail(400, "favoredParty must be buyer, seller or neutral");
  const rationale = stringValue(input.rationale);
  if (!rationale) fail(400, "rationale is required");
  const status = outcome === "resume" ? "in_progress" : "cancelled";
  const resolution = { outcome, favoredParty, rationale, resolvedByUserId: userId, resolvedAt: new Date().toISOString(), paymentMutationExecuted: false };
  const [updated] = await db.update(sggExchangeServiceAgreements).set({
    status,
    cancelledAt: status === "cancelled" ? new Date() : null,
    metadata: { ...objectValue(agreement.metadata), disputeResolution: resolution },
    updatedAt: new Date(),
  }).where(and(eq(sggExchangeServiceAgreements.id, agreement.id), eq(sggExchangeServiceAgreements.status, "disputed"))).returning();
  if (!updated) fail(409, "Agreement state changed concurrently");
  await notify(agreement.buyerUserId, "Service dispute resolved", `A professional-service dispute was resolved with outcome ${outcome}.`, { agreementId, outcome }, `dispute-resolve-buyer-${agreementId}`);
  await notify(agreement.sellerUserId, "Service dispute resolved", `A professional-service dispute was resolved with outcome ${outcome}.`, { agreementId, outcome }, `dispute-resolve-seller-${agreementId}`);
  await event(userId, "service_agreement.dispute_resolved", { agreementId, outcome, favoredParty }, { agreementDbId: agreement.id });
  return { agreement: updated, resolution };
}

export async function reviewServiceAgreement(userId: number, agreementId: string, input: Record<string, unknown>) {
  const agreement = await loadAgreementParticipant(userId, agreementId);
  if (agreement.status !== "accepted") fail(409, "Only accepted/completed service agreements can be reviewed");
  const rating = Number(input.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, "rating must be an integer from 1 to 5");
  const revieweeUserId = userId === agreement.buyerUserId ? agreement.sellerUserId : agreement.buyerUserId;
  const [existing] = await db.select().from(sggExchangeServiceReviews).where(and(eq(sggExchangeServiceReviews.agreementDbId, agreement.id), eq(sggExchangeServiceReviews.reviewerUserId, userId))).limit(1);
  if (existing) return { review: existing, duplicate: true };
  const insertedReview = await db.insert(sggExchangeServiceReviews).values({
    reviewId: id("sggrev"), agreementDbId: agreement.id, reviewerUserId: userId, revieweeUserId, rating,
    comment: stringValue(input.comment) || null, reputationTags: arrayValue(input.reputationTags).slice(0, 20),
  }).onConflictDoNothing().returning();
  let review = insertedReview[0];
  if (!review) {
    const [concurrent] = await db.select().from(sggExchangeServiceReviews).where(and(eq(sggExchangeServiceReviews.agreementDbId, agreement.id), eq(sggExchangeServiceReviews.reviewerUserId, userId))).limit(1);
    if (!concurrent) fail(409, "Service review state changed concurrently");
    return { review: concurrent, duplicate: true };
  }
  const delta = rating - 3;
  await db.update(sggExchangeProfiles).set({
    reputationScore: sql`greatest(0, reputation_score + ${delta})`,
    updatedAt: new Date(),
  }).where(and(eq(sggExchangeProfiles.userId, revieweeUserId), eq(sggExchangeProfiles.role, userId === agreement.buyerUserId ? "seller" : "buyer")));
  await event(userId, "service_agreement.reviewed", { agreementId, reviewId: review.reviewId, rating }, { agreementDbId: agreement.id });
  return { review, duplicate: false };
}

export async function getMonetizationSettings() {
  const [existing] = await db.select().from(sggExchangeMonetizationSettings).where(eq(sggExchangeMonetizationSettings.scopeKey, "global")).limit(1);
  if (existing) return { settings: existing, duplicate: true };
  const inserted = await db.insert(sggExchangeMonetizationSettings).values({ scopeKey: "global" }).onConflictDoNothing().returning();
  if (inserted[0]) return { settings: inserted[0], duplicate: false };
  const [concurrent] = await db.select().from(sggExchangeMonetizationSettings).where(eq(sggExchangeMonetizationSettings.scopeKey, "global")).limit(1);
  if (!concurrent) fail(409, "Monetization settings state changed concurrently");
  return { settings: concurrent, duplicate: true };
}

function nullableCents(value: unknown, field: string) {
  return value == null ? null : cents(value, field);
}

function nullableBps(value: unknown, field: string) {
  if (value == null) return null;
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 5000) fail(400, `${field} must be an integer from 0 to 5000 basis points`);
  return Number(value);
}

export async function configureMonetization(userId: number, input: Record<string, unknown>) {
  assertSafePayload(input.configurable ?? {});
  await getMonetizationSettings();
  const updated = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(sggExchangeMonetizationSettings).where(eq(sggExchangeMonetizationSettings.scopeKey, "global")).for("update").limit(1);
    if (!current) fail(409, "Monetization settings state changed concurrently");
    const [row] = await tx.update(sggExchangeMonetizationSettings).set({
      businessCommissionBps: input.businessCommissionBps == null ? current.businessCommissionBps : nullableBps(input.businessCommissionBps, "businessCommissionBps"),
      serviceCommissionBps: input.serviceCommissionBps == null ? current.serviceCommissionBps : nullableBps(input.serviceCommissionBps, "serviceCommissionBps"),
      featuredListingFeeCents: input.featuredListingFeeCents == null ? current.featuredListingFeeCents : nullableCents(input.featuredListingFeeCents, "featuredListingFeeCents"),
      valuationReportFeeCents: input.valuationReportFeeCents == null ? current.valuationReportFeeCents : nullableCents(input.valuationReportFeeCents, "valuationReportFeeCents"),
      premiumSubscriptionFeeCents: input.premiumSubscriptionFeeCents == null ? current.premiumSubscriptionFeeCents : nullableCents(input.premiumSubscriptionFeeCents, "premiumSubscriptionFeeCents"),
      migrationServiceFeeCents: input.migrationServiceFeeCents == null ? current.migrationServiceFeeCents : nullableCents(input.migrationServiceFeeCents, "migrationServiceFeeCents"),
      enterpriseAcquisitionServiceFeeCents: input.enterpriseAcquisitionServiceFeeCents == null ? current.enterpriseAcquisitionServiceFeeCents : nullableCents(input.enterpriseAcquisitionServiceFeeCents, "enterpriseAcquisitionServiceFeeCents"),
      currency: input.currency == null ? current.currency : stringValue(input.currency, "USD").toUpperCase(),
      configurable: input.configurable == null ? objectValue(current.configurable) : objectValue(input.configurable),
      updatedByUserId: userId,
      updatedAt: new Date(),
    }).where(eq(sggExchangeMonetizationSettings.scopeKey, "global")).returning();
    if (!row) fail(409, "Monetization settings state changed concurrently");
    return row;
  });
  await event(userId, "monetization.configured", { scopeKey: "global" });
  return { settings: updated, note: "Commercial pricing is configurable and no charge or billing mutation is executed here." };
}

export async function quoteExchangeMonetization(input: Record<string, unknown>) {
  const { settings } = await getMonetizationSettings();
  const businessAmount = cents(input.businessAmountCents, "businessAmountCents", false) ?? 0;
  const serviceAmount = cents(input.serviceAmountCents, "serviceAmountCents", false) ?? 0;
  return {
    currency: settings.currency,
    businessCommissionCents: settings.businessCommissionBps == null ? null : Math.round((businessAmount * settings.businessCommissionBps) / 10000),
    serviceCommissionCents: settings.serviceCommissionBps == null ? null : Math.round((serviceAmount * settings.serviceCommissionBps) / 10000),
    featuredListingFeeCents: settings.featuredListingFeeCents,
    valuationReportFeeCents: settings.valuationReportFeeCents,
    premiumSubscriptionFeeCents: settings.premiumSubscriptionFeeCents,
    migrationServiceFeeCents: settings.migrationServiceFeeCents,
    enterpriseAcquisitionServiceFeeCents: settings.enterpriseAcquisitionServiceFeeCents,
    billingExecuted: false,
    finalCommercialPricingHardcoded: false,
  };
}

export async function listExchangeEvents(userId: number, input: Record<string, unknown>) {
  const rows = await db.select().from(sggExchangeEvents).where(eq(sggExchangeEvents.userId, userId)).orderBy(desc(sggExchangeEvents.createdAt)).limit(Math.min(200, Math.max(1, Number(input.limit ?? 100))));
  return { events: rows };
}
