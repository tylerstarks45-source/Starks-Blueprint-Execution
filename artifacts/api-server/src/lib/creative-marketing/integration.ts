import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import {
  builderSessions,
  businessesTable,
  db,
  emailCampaignsTable,
  generatedFilesTable,
  landingPagesTable,
} from "@workspace/db";
import { readBuilderFile } from "../builder-backend";
import { initializeUBAF } from "../unified-asset/ubaf-orchestrator";
import { translateBuilderObject } from "../unified-asset/translation-engine";

const positiveId = z.number().int().positive();

export const builderCreativeIntegrationInputSchema = z.object({
  builderProjectId: positiveId,
  builderSessionId: positiveId,
}).strict();

export const syntheticPerformanceSchema = z.object({
  impressions: z.number().int().positive().max(1_000_000),
  clicks: z.number().int().positive().max(100_000),
  conversions: z.number().int().positive().max(10_000),
  revenueCents: z.number().int().nonnegative().max(1_000_000_000),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).default("USD"),
}).strict().refine((value) => value.clicks <= value.impressions, {
  message: "clicks cannot exceed impressions",
  path: ["clicks"],
}).refine((value) => value.conversions <= value.clicks, {
  message: "conversions cannot exceed clicks",
  path: ["conversions"],
}).refine((value) => value.revenueCents === 0 || value.conversions > 0, {
  message: "conversion revenue requires at least one conversion",
  path: ["revenueCents"],
});

export type BuilderCreativeIntegrationInput = z.output<typeof builderCreativeIntegrationInputSchema>;
export type SyntheticPerformanceInput = z.output<typeof syntheticPerformanceSchema>;

export interface IntegratedCreativeAssets {
  builderProjectId: number;
  builderSessionId: number;
  verifiedAssetPaths: string[];
  brandName: string;
  audience: string;
  voice: string;
  creativeContent: string;
  emailSubject: string;
  emailBody: string;
  studioFileId: number;
  studioAssetUrl: string;
  landingPageId: number;
  landingPageSlug: string;
  emailCampaignId: number;
  canonicalAssetIds: {
    logo: number;
    landingPage: number;
  };
  audienceConfiguration: Record<string, unknown>;
  conversionTracking: Record<string, unknown>;
  truthfulClaimsValidated: true;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function objectRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${label} is missing from the generated creative asset bundle`);
  return value;
}

async function readRequiredAsset(userId: number, sessionId: number, path: string): Promise<{ content: string; sha256: string; bytes: number }> {
  const result = await readBuilderFile(userId, sessionId, path);
  if (!result || "error" in result || typeof result.content !== "string" || result.content.length === 0) {
    throw new Error(`Required Builder creative asset ${path} is unreadable or unavailable`);
  }
  return { content: result.content, sha256: sha256(result.content), bytes: Buffer.byteLength(result.content) };
}

function assertTruthfulControlledMarketingCopy(contents: Record<string, string>): void {
  const prohibited = /(guaranteed\s+(income|profit|revenue|results?|sales|wealth)|risk[-\s]?free|get\s+rich\s+quick|financial\s+freedom\s+guaranteed|proven\s+results|trusted\s+by\s+thousands)/i;
  for (const [label, content] of Object.entries(contents)) {
    if (prohibited.test(content)) {
      throw new Error(`Generated ${label} contains prohibited unverifiable or deceptive marketing claims`);
    }
  }
}

function parseBrandKit(content: string): { brandName: string; audience: string; voice: string; tagline: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("Generated brand kit is not valid JSON");
  }
  const row = objectRecord(parsed);
  return {
    brandName: requiredString(row.brandName, "brandName"),
    audience: requiredString(row.audience, "audience"),
    voice: requiredString(row.voice, "voice"),
    tagline: requiredString(row.tagline, "tagline"),
  };
}

function parseEmail(content: string): { subject: string; body: string } {
  const match = /^Subject:\s*(.+)\r?\n\r?\n([\s\S]+)$/.exec(content.trim());
  if (!match) throw new Error("Generated email campaign asset does not contain a usable Subject/body structure");
  return { subject: match[1]!.trim(), body: match[2]!.trim() };
}

function landingHtmlWithBuilderMarker(html: string, projectId: number): string {
  const marker = `<meta name="sgg-builder-project" content="${projectId}">`;
  if (html.includes('name="sgg-builder-project"')) return html;
  return html.includes("</head>") ? html.replace("</head>", `  ${marker}\n</head>`) : `${marker}\n${html}`;
}

function studioDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

async function upsertStudioLogo(userId: number, input: {
  projectId: number;
  sessionId: number;
  brandName: string;
  logoSvg: string;
  idempotencyKey: string;
}): Promise<{ fileId: number; assetUrl: string }> {
  const assetUrl = studioDataUrl(input.logoSvg);
  const name = `ascension-creative-project-${input.projectId}-logo.svg`;
  const sessionKey = `builder-session-${input.sessionId}`;
  const [existing] = await db.select().from(generatedFilesTable).where(and(
    eq(generatedFilesTable.userId, userId),
    eq(generatedFilesTable.name, name),
    eq(generatedFilesTable.sessionId, sessionKey),
  )).limit(1);
  if (existing) {
    if (existing.fileType !== "image" || existing.content !== assetUrl) {
      throw new Error("Deterministic Studio creative asset idempotency collides with different content");
    }
    return { fileId: existing.id, assetUrl };
  }
  const [created] = await db.insert(generatedFilesTable).values({
    userId,
    sessionId: sessionKey,
    name,
    content: assetUrl,
    fileType: "image",
    description: `${input.brandName} Builder-generated SVG logo. Controlled creative asset; no raster image generation is claimed. Key ${input.idempotencyKey.slice(0, 80)}`,
  }).returning({ id: generatedFilesTable.id });
  if (!created) throw new Error("Studio creative asset registration did not return a file id");
  return { fileId: created.id, assetUrl };
}

async function upsertLandingPage(userId: number, input: {
  projectId: number;
  brandName: string;
  tagline: string;
  html: string;
  systemInstanceId: number | null;
}): Promise<{ landingPageId: number; slug: string; html: string }> {
  const slug = `ash-creative-${input.projectId}`.replace(/[^a-z0-9-]+/g, "-").toLowerCase().slice(0, 90);
  const html = landingHtmlWithBuilderMarker(input.html, input.projectId);
  const title = `${input.brandName} controlled launch draft`.slice(0, 200);
  const [existing] = await db.select().from(landingPagesTable).where(eq(landingPagesTable.slug, slug)).limit(1);
  if (existing) {
    if (existing.userId !== userId) throw new Error("Deterministic landing-page slug is owned outside the trusted user context");
    const existingProject = /name="sgg-builder-project" content="(\d+)"/.exec(existing.htmlContent)?.[1];
    if (existing.htmlContent && existingProject !== String(input.projectId)) {
      throw new Error("Deterministic landing-page draft belongs to a different Builder project");
    }
    if (existing.isPublished) throw new Error("Controlled creative workflow cannot overwrite or mutate a published landing page");
    const [updated] = await db.update(landingPagesTable).set({
      title,
      description: `${input.tagline} Draft generated from verified Builder assets; not published.`,
      htmlContent: html,
      metaTitle: input.brandName.slice(0, 200),
      metaDescription: input.tagline.slice(0, 300),
      updatedAt: new Date(),
    }).where(eq(landingPagesTable.id, existing.id)).returning({ id: landingPagesTable.id });
    return { landingPageId: updated?.id ?? existing.id, slug, html };
  }
  const [created] = await db.insert(landingPagesTable).values({
    userId,
    systemInstanceId: input.systemInstanceId,
    title,
    slug,
    description: `${input.tagline} Draft generated from verified Builder assets; not published.`,
    htmlContent: html,
    metaTitle: input.brandName.slice(0, 200),
    metaDescription: input.tagline.slice(0, 300),
    isPublished: false,
  }).returning({ id: landingPagesTable.id });
  if (!created) throw new Error("Controlled landing-page draft did not return an id");
  return { landingPageId: created.id, slug, html };
}

async function upsertEmailDraft(userId: number, input: {
  projectId: number;
  brandName: string;
  subject: string;
  body: string;
}): Promise<number> {
  const name = `ascension-creative-project-${input.projectId}-email`.slice(0, 180);
  const [existing] = await db.select().from(emailCampaignsTable).where(and(
    eq(emailCampaignsTable.userId, userId),
    eq(emailCampaignsTable.name, name),
  )).limit(1);
  if (existing) {
    if (existing.subject !== input.subject || existing.body !== input.body || existing.status !== "draft") {
      throw new Error("Deterministic email draft idempotency collides with different or non-draft content");
    }
    return existing.id;
  }
  const [created] = await db.insert(emailCampaignsTable).values({
    userId,
    listId: null,
    name,
    subject: input.subject,
    body: input.body,
    fromName: input.brandName.slice(0, 120),
    status: "draft",
  }).returning({ id: emailCampaignsTable.id });
  if (!created) throw new Error("Controlled email draft did not return an id");
  return created.id;
}

export async function registerControlledCampaignAsset(userId: number, businessId: number, input: {
  campaignId: string;
  campaignName: string;
  builderProjectId: number;
  landingPageId: number;
}): Promise<number> {
  await initializeUBAF();
  const translated = await translateBuilderObject({
    userId,
    businessId,
    projectId: input.builderProjectId,
    builderSource: "acquisition",
    builderObjectId: `u${userId}:campaign:${input.campaignId}`,
    builderObjectType: "campaign",
    rawPayload: {
      name: input.campaignName,
      campaignId: input.campaignId,
      channelType: "organic",
      landingPageId: input.landingPageId,
      controlledDraftOnly: true,
      externalPublishing: false,
      paidMediaExecuted: false,
    },
  });
  return translated.canonicalAssetId;
}

export async function prepareIntegratedCreativeAssets(userId: number, businessId: number, input: BuilderCreativeIntegrationInput & {
  idempotencyKey: string;
}): Promise<IntegratedCreativeAssets> {
  const [builderSession] = await db.select().from(builderSessions).where(and(
    eq(builderSessions.id, input.builderSessionId),
    eq(builderSessions.userId, userId),
  )).limit(1);
  if (!builderSession || builderSession.projectId !== input.builderProjectId || builderSession.businessId !== businessId) {
    throw new Error("Builder creative integration session does not belong to the verified project and business scope");
  }
  const [brandKitAsset, logoAsset, landingAsset, socialAsset, emailAsset] = await Promise.all([
    readRequiredAsset(userId, input.builderSessionId, "assets/brand/brand-kit.json"),
    readRequiredAsset(userId, input.builderSessionId, "assets/brand/logo.svg"),
    readRequiredAsset(userId, input.builderSessionId, "assets/landing/index.html"),
    readRequiredAsset(userId, input.builderSessionId, "assets/marketing/social-posts.md"),
    readRequiredAsset(userId, input.builderSessionId, "assets/marketing/email-campaign.txt"),
  ]);
  const brand = parseBrandKit(brandKitAsset.content);
  const email = parseEmail(emailAsset.content);
  assertTruthfulControlledMarketingCopy({
    brandKit: brandKitAsset.content,
    landingPage: landingAsset.content,
    socialPosts: socialAsset.content,
    emailCampaign: emailAsset.content,
  });

  const [business] = await db.select().from(businessesTable).where(and(
    eq(businessesTable.id, businessId),
    eq(businessesTable.ownerId, userId),
  )).limit(1);
  if (!business) throw new Error("Integrated creative business scope is not owned by the trusted user context");

  const studio = await upsertStudioLogo(userId, {
    projectId: input.builderProjectId,
    sessionId: input.builderSessionId,
    brandName: brand.brandName,
    logoSvg: logoAsset.content,
    idempotencyKey: input.idempotencyKey,
  });
  const landing = await upsertLandingPage(userId, {
    projectId: input.builderProjectId,
    brandName: brand.brandName,
    tagline: brand.tagline,
    html: landingAsset.content,
    systemInstanceId: business.systemInstanceId ?? null,
  });
  const emailCampaignId = await upsertEmailDraft(userId, {
    projectId: input.builderProjectId,
    brandName: brand.brandName,
    subject: email.subject,
    body: email.body,
  });

  await initializeUBAF();
  const logoCanonical = await translateBuilderObject({
    userId,
    businessId,
    projectId: input.builderProjectId,
    builderSource: "builder",
    builderObjectId: `u${userId}:p${input.builderProjectId}:assets/brand/logo.svg`,
    builderObjectType: "logo",
    rawPayload: {
      name: `${brand.brandName} logo`,
      path: "assets/brand/logo.svg",
      sha256: logoAsset.sha256,
      controlledGeneratedAsset: true,
      studioFileId: studio.fileId,
    },
  });
  const landingCanonical = await translateBuilderObject({
    userId,
    businessId,
    projectId: input.builderProjectId,
    builderSource: "builder",
    builderObjectId: `u${userId}:p${input.builderProjectId}:assets/landing/index.html`,
    builderObjectType: "landing_page",
    rawPayload: {
      name: `${brand.brandName} landing page`,
      path: "assets/landing/index.html",
      sha256: sha256(landing.html),
      controlledGeneratedAsset: true,
      landingPageId: landing.landingPageId,
      published: false,
    },
  });

  return {
    builderProjectId: input.builderProjectId,
    builderSessionId: input.builderSessionId,
    verifiedAssetPaths: [
      "assets/brand/brand-kit.json",
      "assets/brand/logo.svg",
      "assets/landing/index.html",
      "assets/marketing/social-posts.md",
      "assets/marketing/email-campaign.txt",
    ],
    brandName: brand.brandName,
    audience: brand.audience,
    voice: brand.voice,
    creativeContent: socialAsset.content,
    emailSubject: email.subject,
    emailBody: email.body,
    studioFileId: studio.fileId,
    studioAssetUrl: studio.assetUrl,
    landingPageId: landing.landingPageId,
    landingPageSlug: landing.slug,
    emailCampaignId,
    canonicalAssetIds: {
      logo: logoCanonical.canonicalAssetId,
      landingPage: landingCanonical.canonicalAssetId,
    },
    audienceConfiguration: {
      audience: brand.audience,
      voice: brand.voice,
      channels: ["organic_social", "email_draft", "landing_page"],
      frequencyCap: "draft_review_before_any_activation",
      consentRequiredBeforeEmailSend: true,
      spamProhibited: true,
      deceptiveClaimsProhibited: true,
    },
    conversionTracking: {
      mode: "controlled_internal_measurement",
      landingPageId: landing.landingPageId,
      eventTypes: ["impression", "click", "conversion"],
      acquisitionEventImportRequired: true,
      externalPixelInstalled: false,
      externalAnalyticsProviderMutation: false,
    },
    truthfulClaimsValidated: true,
  };
}
