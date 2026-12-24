import { and, desc, eq, sql } from "drizzle-orm";
import { adaptPlatformProfiles, db, type AdaptPlatformProfile } from "@workspace/db";
import {
  assertPayloadBounded,
  boundedText,
  canonicalUrlKey,
  confidenceBasisPoints,
  fail,
  optionalPositiveInteger,
  publicId,
  sanitizeMetadata,
  slugifyKey,
  validateAdaptBusinessScope,
  type Metadata,
} from "./shared";

export interface AdaptPlatformProfileInput {
  serviceName: string;
  canonicalKey?: string;
  homepageUrl?: string | null;
  docsUrl?: string | null;
  businessId?: number | null;
  scope?: "global_generic" | "user" | "business";
  description?: string;
  platformCapabilities?: unknown[];
  integrationMethods?: unknown[];
  authRequirements?: Metadata;
  automationPolicy?: Metadata;
  pricingEvidence?: Metadata;
  operationalCosts?: Metadata;
  rateLimits?: Metadata;
  limitations?: unknown[];
  alternatives?: unknown[];
  verificationStatus?: string;
  confidenceBasisPoints?: number;
  sourceEvidence?: Metadata;
}

function validHttpsUrl(value: string | null | undefined, field: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") fail(400, "invalid_url", `${field} must be an HTTPS URL`);
    if (url.username || url.password) fail(400, "invalid_url", `${field} must not embed credentials`);
    return url.toString();
  } catch (error) {
    if (error instanceof Error && error.name === "AdaptError") throw error;
    fail(400, "invalid_url", `${field} must be a valid HTTPS URL`);
  }
}

function boundedArray(value: unknown[] | undefined, maxItems = 100): unknown[] {
  return (Array.isArray(value) ? value : []).slice(0, maxItems);
}

export async function upsertAdaptPlatformProfile(userId: number, raw: AdaptPlatformProfileInput): Promise<AdaptPlatformProfile> {
  const serviceName = boundedText(raw.serviceName, "serviceName", 160);
  const businessId = optionalPositiveInteger(raw.businessId, "businessId");
  await validateAdaptBusinessScope(userId, businessId);
  const scope = raw.scope ?? (businessId ? "business" : "user");
  if (scope === "business" && businessId == null) fail(400, "invalid_input", "business-scoped platform profile requires businessId");
  const homepageUrl = validHttpsUrl(raw.homepageUrl, "homepageUrl");
  const docsUrl = validHttpsUrl(raw.docsUrl, "docsUrl");
  const canonicalKey = slugifyKey(raw.canonicalKey || serviceName || (docsUrl ? canonicalUrlKey(docsUrl) : ""));
  if (!canonicalKey) fail(400, "invalid_input", "serviceName or docsUrl must produce a canonical key");

  const values = {
    userId,
    businessId,
    scope,
    canonicalKey,
    name: serviceName,
    homepageUrl,
    docsUrl,
    description: boundedText(raw.description ?? "", "description", 1000, false),
    platformCapabilities: boundedArray(raw.platformCapabilities),
    integrationMethods: boundedArray(raw.integrationMethods, 30),
    authRequirements: sanitizeMetadata(raw.authRequirements ?? {}),
    automationPolicy: sanitizeMetadata(raw.automationPolicy ?? {}),
    pricingEvidence: sanitizeMetadata(raw.pricingEvidence ?? {}),
    operationalCosts: sanitizeMetadata(raw.operationalCosts ?? {}),
    rateLimits: sanitizeMetadata(raw.rateLimits ?? {}),
    limitations: boundedArray(raw.limitations, 100),
    alternatives: boundedArray(raw.alternatives, 50),
    verificationStatus: boundedText(raw.verificationStatus ?? "unverified", "verificationStatus", 60),
    confidenceBasisPoints: Math.max(0, Math.min(10_000, Math.round(raw.confidenceBasisPoints ?? 0))),
    sourceEvidence: sanitizeMetadata(raw.sourceEvidence ?? {}),
    updatedAt: new Date(),
  };
  assertPayloadBounded(values, "platform profile", 64_000);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('adapt_platform_profile'), hashtext(${`${userId}:${canonicalKey}`}))`);
    const clauses = [
      eq(adaptPlatformProfiles.userId, userId),
      eq(adaptPlatformProfiles.canonicalKey, canonicalKey),
      eq(adaptPlatformProfiles.scope, scope),
    ];
    if (businessId == null) clauses.push(sql`${adaptPlatformProfiles.businessId} is null` as never);
    else clauses.push(eq(adaptPlatformProfiles.businessId, businessId));
    const [existing] = await tx.select().from(adaptPlatformProfiles).where(and(...clauses)).limit(1);
    if (existing) {
      const [updated] = await tx.update(adaptPlatformProfiles).set(values).where(eq(adaptPlatformProfiles.id, existing.id)).returning();
      return updated ?? existing;
    }
    const [created] = await tx.insert(adaptPlatformProfiles).values({
      ...values,
      platformProfileId: publicId("adp"),
    }).returning();
    if (!created) fail(500, "profile_insert_failed", "Project ADAPT platform profile could not be recorded");
    return created;
  });
}

export async function listAdaptPlatformProfiles(userId: number, filters: { businessId?: number | null; verificationStatus?: string; limit?: number } = {}) {
  const limit = Math.max(1, Math.min(200, Math.trunc(filters.limit ?? 100) || 100));
  const clauses = [eq(adaptPlatformProfiles.userId, userId)];
  if (filters.businessId != null) clauses.push(eq(adaptPlatformProfiles.businessId, filters.businessId));
  if (filters.verificationStatus) clauses.push(eq(adaptPlatformProfiles.verificationStatus, filters.verificationStatus));
  return db.select().from(adaptPlatformProfiles).where(and(...clauses)).orderBy(desc(adaptPlatformProfiles.updatedAt)).limit(limit);
}

export async function getAdaptPlatformProfile(userId: number, profileRef: string | number): Promise<AdaptPlatformProfile | null> {
  const numeric = typeof profileRef === "number" ? profileRef : /^\d+$/.test(String(profileRef)) ? Number(profileRef) : null;
  const where = numeric
    ? and(eq(adaptPlatformProfiles.id, numeric), eq(adaptPlatformProfiles.userId, userId))
    : and(eq(adaptPlatformProfiles.platformProfileId, String(profileRef)), eq(adaptPlatformProfiles.userId, userId));
  const [row] = await db.select().from(adaptPlatformProfiles).where(where).limit(1);
  return row ?? null;
}

export function extractionToProfileInput(input: {
  serviceName: string;
  docsUrl: string | null;
  businessId?: number | null;
  extraction: Metadata;
  documentationSha256?: string;
  documentationBytes?: number;
  researchEvidence?: Metadata;
}): AdaptPlatformProfileInput {
  const extraction = input.extraction;
  const integrationMethods = Array.isArray(extraction["integrationMethods"]) ? extraction["integrationMethods"] as unknown[] : [];
  return {
    serviceName: boundedText(extraction["serviceName"] ?? input.serviceName, "serviceName", 160),
    docsUrl: typeof extraction["docsUrl"] === "string" ? extraction["docsUrl"] as string : input.docsUrl,
    homepageUrl: typeof extraction["homepageUrl"] === "string" ? extraction["homepageUrl"] as string : null,
    businessId: input.businessId ?? null,
    description: typeof extraction["description"] === "string" ? extraction["description"] as string : "",
    platformCapabilities: Array.isArray(extraction["platformCapabilities"]) ? extraction["platformCapabilities"] as unknown[] : [],
    integrationMethods,
    authRequirements: typeof extraction["authRequirements"] === "object" ? extraction["authRequirements"] as Metadata : {},
    automationPolicy: typeof extraction["automationPolicy"] === "object" ? extraction["automationPolicy"] as Metadata : {},
    pricingEvidence: typeof extraction["pricingEvidence"] === "object" ? extraction["pricingEvidence"] as Metadata : {},
    operationalCosts: typeof extraction["operationalCosts"] === "object" ? extraction["operationalCosts"] as Metadata : {},
    rateLimits: typeof extraction["rateLimits"] === "object" ? extraction["rateLimits"] as Metadata : {},
    limitations: Array.isArray(extraction["limitations"]) ? extraction["limitations"] as unknown[] : [],
    alternatives: Array.isArray(extraction["alternatives"]) ? extraction["alternatives"] as unknown[] : [],
    verificationStatus: "documentation_verified",
    confidenceBasisPoints: confidenceBasisPoints(extraction["confidence"], 5_000),
    sourceEvidence: {
      documentationSha256: input.documentationSha256 ?? null,
      documentationBytes: input.documentationBytes ?? 0,
      interpretedBy: "openrouter",
      researchEvidence: input.researchEvidence ?? {},
      externalContentUntrusted: true,
    },
  };
}
