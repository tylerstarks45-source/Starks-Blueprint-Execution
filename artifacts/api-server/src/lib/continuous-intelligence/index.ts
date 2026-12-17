import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import {
  ashKnowledgeEntriesTable,
  businessesTable,
  continuousResearchContradictions,
  continuousResearchEvidence,
  continuousResearchMissions,
  continuousResearchRuns,
  db,
  type AshResearchType,
  CONTINUOUS_INTELLIGENCE_CONTRACT_VERSION,
} from "@workspace/db";
import { complete } from "../openrouter";
import { MODELS } from "../models";
import { logger } from "../logger";
import { generateResearchPlan } from "../research-engine/planner";
import { generateStructuredSummary } from "../research-engine/summarizer";
import { scoreAllSources } from "../research-engine/reliability";
import { categoryForResearchType } from "../research-engine/knowledge-lookup";
import type { RawFinding } from "../research-engine/types";
import { searchProviderCapabilities, searchWebMulti } from "../search-providers";
import { publicFetch } from "../connectors/public-https";
import { insertKnowledgeEntry } from "../governance/writes/knowledge-writes";
import { actorFor } from "../governance/types";

export { CONTINUOUS_INTELLIGENCE_CONTRACT_VERSION };

export const CONTINUOUS_RESEARCH_TOPICS = [
  { key: "emerging_online_business_models", label: "Emerging online business models", researchType: "trend" },
  { key: "new_revenue_opportunities", label: "New revenue opportunities", researchType: "market" },
  { key: "market_trends", label: "Market trends", researchType: "market" },
  { key: "competitor_developments", label: "Competitor developments", researchType: "competitor" },
  { key: "new_ai_capabilities", label: "New AI capabilities", researchType: "ai_tool" },
  { key: "software_engineering_practices", label: "Software engineering practices", researchType: "technology" },
  { key: "new_technologies", label: "New technologies", researchType: "technology" },
  { key: "external_tool_discoveries", label: "External tool discoveries", researchType: "ai_tool" },
  { key: "integration_improvements", label: "Integration improvements", researchType: "technology" },
  { key: "business_automation", label: "Business automation", researchType: "business" },
  { key: "marketing_strategies", label: "Marketing strategies", researchType: "market" },
  { key: "operational_efficiency", label: "Operational efficiency", researchType: "business" },
  { key: "security_developments", label: "Security developments", researchType: "technology" },
  { key: "software_maintenance", label: "Software maintenance", researchType: "technology" },
  { key: "business_growth_strategies", label: "Business growth strategies", researchType: "business" },
] as const;

const CADENCE_MS: Record<string, number> = {
  hourly: 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};
const PRIORITY_ORDER = sql`case ${continuousResearchMissions.priority} when 'high' then 0 when 'normal' then 1 else 2 end`;
const MAX_EVIDENCE_ITEMS = 30;
const OPENED_PAGE_LIMIT = 2;
const MAX_SNIPPET = 900;

interface MissionInput {
  topicKey?: string;
  topic?: string;
  objective?: string;
  businessId?: number | null;
  cadence?: string;
  priority?: string;
  triggerEvents?: string[];
  maxQueriesPerRun?: number;
  maxProvidersPerQuery?: number;
  maxResultsPerProvider?: number;
  maxRunsPerDay?: number;
  firstRunAt?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

interface EvidenceDraft {
  sourceType: string;
  provider: string | null;
  query: string | null;
  title: string | null;
  url: string | null;
  normalizedUrl: string | null;
  snippet: string | null;
  contentExcerpt: string | null;
  publishedAt: Date | null;
  credibilityScore: number;
  freshnessScore: number;
  provenanceHash: string;
  privacyScope: string;
  isCorroborated: boolean;
  metadata: Record<string, unknown>;
}

function stableNormalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalized);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableNormalized(item)]));
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SECRET_VALUE_PATTERNS = [
  /\b(?:sk|xox[baprs]|ghp|AKIA|github_pat)[-_][A-Za-z0-9_-]{10,}\b/gi,
  /\b(?:api[_-]?key|secret|password|private[_-]?key|access[_-]?token|refresh[_-]?token)\b\s*["'=:\s]+\s*["']?[A-Za-z0-9_./+-]{8,}/gi,
];

function sanitizeResearchText(value: string): string {
  let sanitized = value.replace(EMAIL_PATTERN, "[redacted-email]");
  for (const pattern of SECRET_VALUE_PATTERNS) sanitized = sanitized.replace(pattern, "[redacted-secret]");
  return sanitized;
}

function clip(value: unknown, length = MAX_SNIPPET): string | null {
  return typeof value === "string" && value.trim() ? sanitizeResearchText(value.replace(/\s+/g, " ").trim().slice(0, length)) : null;
}

function safeUrl(url: unknown): string | null {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(access_)?token|api[_-]?key|apikey|secret|signature|auth/i.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function redact(text: string): string {
  return text.replace(/([?&](?:key|api_key|apikey|access_token|token)=)[^&\s]+/gi, "$1[redacted]").slice(0, 400);
}

function normalizeUrl(url: unknown): string | null {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$)/i.test(key) || /^(access_)?token|api[_-]?key|apikey|secret|signature|auth/i.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return null;
  }
}

function parsePublishedAt(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const normalized = value.replace(/^(\d{4})-(\d{1,2})$/, "$1-$2-01").replace(/^(\d{4})$/, "$1-01-01");
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function credibilityScore(item: { url?: string | null; sourceType?: string | null; provider?: string | null }): number {
  const target = `${item.url ?? ""} ${item.sourceType ?? ""} ${item.provider ?? ""}`.toLowerCase();
  if (/\.gov\b|data_gov|government/.test(target)) return 90;
  if (/\.edu\b|crossref|semantic_scholar|academic|doi\.org/.test(target)) return 85;
  if (/reuters|bloomberg|wsj\.com|ft\.com|sec\.gov/.test(target)) return 80;
  if (/techcrunch|forbes|wired|hbr\.org|mckinsey|gartner/.test(target)) return 70;
  if (/wikipedia/.test(target)) return 60;
  if (item.url) return 55;
  return item.provider === "knowledge_memory" ? 65 : 35;
}

function freshnessScore(publishedAt: Date | null, now: Date): number {
  if (!publishedAt) return 40;
  const days = Math.max(0, (now.getTime() - publishedAt.getTime()) / 86_400_000);
  if (days <= 30) return 95;
  if (days <= 180) return 85;
  if (days <= 365) return 70;
  if (days <= 1095) return 50;
  return 30;
}

function cadenceNext(cadence: string, from: Date): Date {
  const ms = CADENCE_MS[cadence];
  return new Date(from.getTime() + (ms ?? 100 * 365 * 24 * 60 * 60 * 1000));
}

function errorResult(error: string, status = 400) {
  return { error, status };
}

async function ownedBusiness(userId: number, businessId: number | null | undefined) {
  if (businessId == null) return null;
  const [business] = await db.select({ id: businessesTable.id, ownerId: businessesTable.ownerId }).from(businessesTable).where(eq(businessesTable.id, businessId)).limit(1);
  if (!business || business.ownerId !== userId) return false;
  return business;
}

function validResearchType(value: unknown): AshResearchType {
  return ["business", "competitor", "market", "seo", "product", "technology", "ai_tool", "trend"].includes(String(value)) ? value as AshResearchType : "trend";
}

export function continuousIntelligenceMetadata() {
  return {
    contractVersion: CONTINUOUS_INTELLIGENCE_CONTRACT_VERSION,
    purpose: "Continuous provider-agnostic research, evidence retention, verified learning and governed self-improvement.",
    topics: CONTINUOUS_RESEARCH_TOPICS,
    improvementLoop: ["research", "verify", "learn", "apply", "measure", "evaluate", "improve", "research_again"],
    providerCapabilities: searchProviderCapabilities(),
    privateKnowledgeSources: ["owner_scoped_knowledge_memory", "governed_business_connectors"],
    authorizedBrowserExecution: {
      available: true,
      tool: "browser_task",
      use: "Open supported search engines or public pages only when authorized and permitted.",
      forbidden: ["captcha_bypass", "authentication_bypass", "paywall_bypass", "provider_restriction_bypass"],
    },
    governance: {
      budgets: ["maxQueriesPerRun", "maxProvidersPerQuery", "maxResultsPerProvider", "maxRunsPerDay", "priority", "cadence"],
      inferenceGateway: "OpenRouter only",
      modelWeightTraining: false,
      autonomousSecurityPolicyRewrite: false,
      autonomousPermissionExpansion: false,
      productionSelfModification: "reviewed_engineering_pipeline_and_owner_authorization_required",
    },
    verifiedLearning: {
      memoryReuse: "owner-and-business-scoped Knowledge Memory with provenance, freshness and confidence metadata",
      existingLearningLifecycle: ["compile", "evaluate", "activate", "execute", "version", "rollback", "success_analysis", "failure_analysis"],
      proceduralLearningIsModelWeightTraining: false,
      productionCodeSelfImprovement: "engineering testing review and owner authorization required",
    },
    semanticRetrievalEvaluation: {
      evaluated: true,
      activeVectorSearch: false,
      decision: "Current governed keyword/topical retrieval is retained; pgvector/embedding retrieval is a justified future extension only after an approved embedding pipeline, privacy evaluation and resource budget exist.",
    },
  };
}

export async function createContinuousResearchMission(userId: number, input: MissionInput) {
  const topicKey = String(input.topicKey ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const catalogTopic = CONTINUOUS_RESEARCH_TOPICS.find((topic) => topic.key === topicKey);
  const topic = String(input.topic ?? catalogTopic?.label ?? "").trim();
  const objective = String(input.objective ?? (topic ? `Continuously research ${topic} and retain verified, cited findings.` : "")).trim();
  if (!topicKey || topicKey.length > 80) return errorResult("topicKey is required and must be at most 80 characters");
  if (!topic || topic.length > 200) return errorResult("topic is required and must be at most 200 characters");
  if (!objective || objective.length < 10 || objective.length > 2000) return errorResult("objective must be 10-2000 characters");
  const cadence = String(input.cadence ?? "daily");
  if (![...Object.keys(CADENCE_MS), "manual"].includes(cadence)) return errorResult("cadence must be hourly, daily, weekly or manual");
  const priority = String(input.priority ?? "normal");
  if (!["low", "normal", "high"].includes(priority)) return errorResult("priority must be low, normal or high");
  const businessId = input.businessId ?? null;
  if ((await ownedBusiness(userId, businessId)) === false) return errorResult("Business not found", 404);
  const maxQueriesPerRun = Math.max(1, Math.min(4, Math.round(Number(input.maxQueriesPerRun ?? 2))));
  const maxProvidersPerQuery = Math.max(1, Math.min(6, Math.round(Number(input.maxProvidersPerQuery ?? 3))));
  const maxResultsPerProvider = Math.max(1, Math.min(10, Math.round(Number(input.maxResultsPerProvider ?? 5))));
  const maxRunsPerDay = Math.max(1, Math.min(12, Math.round(Number(input.maxRunsPerDay ?? 2))));
  const idempotencyKey = String(input.idempotencyKey ?? `continuous-${topicKey}-${sha256({ userId, businessId, objective }).slice(0, 24)}`).slice(0, 160);
  const existing = await db.select().from(continuousResearchMissions).where(and(eq(continuousResearchMissions.userId, userId), eq(continuousResearchMissions.idempotencyKey, idempotencyKey))).limit(1);
  if (existing[0]) return { duplicate: true, mission: existing[0] };
  const firstRunAt = input.firstRunAt ? new Date(input.firstRunAt) : new Date();
  const nextRunAt = cadence === "manual" ? cadenceNext("manual", firstRunAt) : firstRunAt;
  const [mission] = await db.insert(continuousResearchMissions).values({
    missionId: `crm_${randomUUID()}`,
    userId,
    businessId,
    topicKey,
    topic,
    objective,
    researchType: validResearchType(catalogTopic?.researchType),
    cadence,
    priority,
    triggerEvents: Array.isArray(input.triggerEvents) ? input.triggerEvents.filter((event) => typeof event === "string").slice(0, 20) : [],
    budget: {
      maxQueriesPerRun,
      maxProvidersPerQuery,
      maxResultsPerProvider,
      maxRunsPerDay,
      model: MODELS.utility,
      costMeasurement: "openrouter_usage_is_measured; external_search_api_cost_is_provider_configured_and_not_fabricated",
    },
    maxQueriesPerRun,
    maxProvidersPerQuery,
    maxResultsPerProvider,
    maxRunsPerDay,
    nextRunAt,
    idempotencyKey,
    metadata: { contractVersion: CONTINUOUS_INTELLIGENCE_CONTRACT_VERSION, ...(input.metadata ?? {}) },
  }).returning();
  return { mission };
}

export async function listContinuousResearchMissions(userId: number, businessId?: number) {
  const conditions = [eq(continuousResearchMissions.userId, userId)];
  if (businessId != null) conditions.push(eq(continuousResearchMissions.businessId, businessId));
  return db.select().from(continuousResearchMissions).where(and(...conditions)).orderBy(desc(continuousResearchMissions.updatedAt)).limit(100);
}

async function getOwnedMission(userId: number, missionRef: string) {
  const id = /^\d+$/.test(missionRef) ? Number(missionRef) : null;
  const [mission] = await db.select().from(continuousResearchMissions).where(and(
    eq(continuousResearchMissions.userId, userId),
    id ? eq(continuousResearchMissions.id, id) : eq(continuousResearchMissions.missionId, missionRef),
  )).limit(1);
  return mission ?? null;
}

async function reusableKnowledge(userId: number, businessId: number | null, topic: string) {
  const scope = businessId == null
    ? isNull(ashKnowledgeEntriesTable.businessId)
    : or(isNull(ashKnowledgeEntriesTable.businessId), eq(ashKnowledgeEntriesTable.businessId, businessId));
  const rows = await db.select().from(ashKnowledgeEntriesTable).where(and(eq(ashKnowledgeEntriesTable.userId, userId), scope)).orderBy(desc(ashKnowledgeEntriesTable.updatedAt)).limit(40);
  const genericTopicTokens = new Set(["business", "online", "model", "models", "market", "markets", "trend", "trends", "research", "growth", "strategies", "strategy", "developments", "opportunities"]);
  const distinctiveTerms = topic.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 3 && !genericTopicTokens.has(term));
  const terms = new Set(distinctiveTerms.length > 0 ? distinctiveTerms : []);
  if (terms.size === 0) return [];
  return rows.filter((entry) => {
    const text = `${entry.title} ${entry.content} ${Array.isArray(entry.tags) ? entry.tags.join(" ") : ""}`.toLowerCase();
    return [...terms].every((term) => text.includes(term)) || [...terms].some((term) => term.length > 7 && text.includes(term));
  }).slice(0, 5);
}

function draftEvidenceFromSearch(results: Awaited<ReturnType<typeof searchWebMulti>>[], maxResultsPerProvider: number, now: Date): EvidenceDraft[] {
  const drafts: EvidenceDraft[] = [];
  for (const result of results) {
    for (const success of result.successes) {
      const items = (success.results ?? []).slice(0, maxResultsPerProvider);
      if (items.length === 0 && success.content.trim()) {
        items.push({ title: `${success.provider} synthesis`, snippet: success.content.slice(0, 700), sourceType: "provider_synthesis" });
      }
      for (const item of items) {
        const normalized = normalizeUrl(item.url);
        const publishedAt = parsePublishedAt(item.publishedAt);
        drafts.push({
          sourceType: item.sourceType ?? "search_result",
          provider: success.provider,
          query: result.query,
          title: clip(item.title, 240),
          url: safeUrl(item.url),
          normalizedUrl: normalized,
          snippet: clip(item.snippet ?? success.content, 900),
          contentExcerpt: null,
          publishedAt,
          credibilityScore: credibilityScore({ url: item.url, sourceType: item.sourceType, provider: success.provider }),
          freshnessScore: freshnessScore(publishedAt, now),
          provenanceHash: sha256({ provider: success.provider, query: result.query, url: normalized, title: item.title, snippet: item.snippet }),
          privacyScope: "public_research",
          isCorroborated: false,
          metadata: {},
        });
      }
    }
  }
  const unique = new Map<string, EvidenceDraft>();
  for (const draft of drafts) {
    const key = draft.normalizedUrl ?? `${draft.provider}:${draft.title}:${draft.provenanceHash.slice(0, 16)}`;
    if (!unique.has(key) || (unique.get(key)!.credibilityScore < draft.credibilityScore)) unique.set(key, draft);
  }
  const deduped = [...unique.values()].slice(0, MAX_EVIDENCE_ITEMS);
  const urlProviders = new Map<string, Set<string>>();
  for (const draft of drafts) {
    if (!draft.normalizedUrl || !draft.provider) continue;
    if (!urlProviders.has(draft.normalizedUrl)) urlProviders.set(draft.normalizedUrl, new Set());
    urlProviders.get(draft.normalizedUrl)!.add(draft.provider);
  }
  for (const draft of deduped) {
    const corroboratingProviders = draft.normalizedUrl ? [...(urlProviders.get(draft.normalizedUrl) ?? new Set<string>())] : [];
    draft.isCorroborated = corroboratingProviders.length > 1;
    if (draft.isCorroborated) draft.metadata["corroboratingProviders"] = corroboratingProviders;
  }
  return deduped;
}

function htmlText(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function extractLinks(html: string, baseUrl: string): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(/<a\s+[^>]*href=["']([^"'#]+)["'][^>]*>/gi)) {
    try {
      const url = new URL(match[1]!, baseUrl);
      if (/^https:$/.test(url.protocol)) links.push(url.toString());
    } catch { /* ignore malformed links */ }
  }
  return [...new Set(links)].slice(0, 10);
}

async function openRelevantPages(drafts: EvidenceDraft[], topic: string): Promise<void> {
  const candidates = drafts
    .filter((draft) => draft.url && /^https:\/\//i.test(draft.url))
    .sort((a, b) => b.credibilityScore - a.credibilityScore)
    .slice(0, OPENED_PAGE_LIMIT);
  const topicTerms = topic.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 3);
  for (const draft of candidates) {
    try {
      const response = await publicFetch(draft.url!, { method: "GET", headers: { accept: "text/html,text/plain;q=0.9,*/*;q=0.1" } }, { timeoutMs: 5_000, maxResponseBytes: 32 * 1024 });
      if (!response.ok) {
        draft.metadata["openStatus"] = `http_${response.status}`;
        continue;
      }
      const html = await response.text();
      const text = sanitizeResearchText(htmlText(html));
      draft.contentExcerpt = text.slice(0, 1200) || null;
      draft.metadata["opened"] = true;
      const links = extractLinks(html, draft.url!).map((link) => safeUrl(link)).filter((link): link is string => Boolean(link && link !== draft.url));
      const relevant = links.filter((link) => topicTerms.some((term) => link.toLowerCase().includes(term))).slice(0, 3);
      draft.metadata["relevantLinks"] = relevant;
      if (relevant[0]) {
        try {
          const followed = await publicFetch(relevant[0], { method: "GET", headers: { accept: "text/html,text/plain;q=0.9" } }, { timeoutMs: 5_000, maxResponseBytes: 16 * 1024 });
          draft.metadata["followedLink"] = { url: relevant[0], status: followed.status, authorizedPublicFetch: true };
        } catch (error) {
          draft.metadata["followedLink"] = { url: relevant[0], error: redact(error instanceof Error ? error.message : String(error)) };
        }
      }
    } catch (error) {
      draft.metadata["openError"] = redact(error instanceof Error ? error.message : String(error));
    }
  }
}

interface ContradictionAnalysis {
  contradictions: Array<{ topic: string; claimA: string; claimB: string; sourceA?: Record<string, unknown>; sourceB?: Record<string, unknown>; severity: string }>;
  resolutions: Array<{ topic: string; resolution: string; confidence?: number }>;
}

function heuristicGrowthContradictions(compact: Array<{ index: number; text: string }>): ContradictionAnalysis["contradictions"] {
  const claims = compact.map((item) => {
    const match = item.text.match(/growth\s+(?:is\s+)?(?:was\s+)?(?:only\s+)?(?:at\s+)?(\d+(?:\.\d+)?)\s*(?:percent|%)/i);
    return match ? { ...item, value: Number(match[1]), claim: item.text.slice(Math.max(0, (match.index ?? 0) - 80), (match.index ?? 0) + match[0].length + 80) } : null;
  }).filter((item): item is { index: number; text: string; value: number; claim: string } => Boolean(item));
  const first = claims[0];
  const conflicting = first ? claims.find((item) => item.index !== first.index && Math.abs(item.value - first.value) >= 5) : undefined;
  if (!first || !conflicting) return [];
  return [{
    topic: "market growth rate",
    claimA: first.claim,
    claimB: conflicting.claim,
    sourceA: { index: first.index },
    sourceB: { index: conflicting.index },
    severity: "medium",
  }];
}

async function analyzeContradictions(userId: number, evidence: EvidenceDraft[], priorContradictions: Array<{ topic: string; claimA: string; claimB: string }> = []): Promise<ContradictionAnalysis> {
  const compact = evidence.slice(0, 14).map((item, index) => ({
    index,
    provider: item.provider,
    title: item.title,
    url: item.url,
    publishedAt: item.publishedAt?.toISOString() ?? null,
    credibilityScore: item.credibilityScore,
    text: `${item.snippet ?? ""} ${item.contentExcerpt ?? ""}`.slice(0, 500),
  }));
  if (compact.length < 2) return { contradictions: [], resolutions: [] };
  try {
    const result = await complete({
      userId,
      model: MODELS.utility,
      systemPrompt: `You compare research evidence. Identify only material factual contradictions, preserving uncertainty. Do not invent claims. Return ONLY JSON shaped {"contradictions":[{"topic":"...","claimA":"...","claimB":"...","sourceA":{"index":0},"sourceB":{"index":1},"severity":"low|medium|high"}],"resolutions":[{"topic":"...","resolution":"...","confidence":0}]}. If none, return empty arrays.`,
      prompt: JSON.stringify({ evidence: compact, priorOpenContradictions: priorContradictions.slice(0, 10) }),
    });
    const match = result.content.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : result.content) as Partial<ContradictionAnalysis>;
    const contradictions = Array.isArray(parsed.contradictions) ? parsed.contradictions.filter((item) => item && typeof item.topic === "string" && typeof item.claimA === "string" && typeof item.claimB === "string").slice(0, 5).map((item) => ({
      topic: sanitizeResearchText(item.topic.slice(0, 200)), claimA: sanitizeResearchText(item.claimA.slice(0, 800)), claimB: sanitizeResearchText(item.claimB.slice(0, 800)),
      sourceA: item.sourceA && typeof item.sourceA === "object" ? item.sourceA : {}, sourceB: item.sourceB && typeof item.sourceB === "object" ? item.sourceB : {},
      severity: ["low", "medium", "high"].includes(String(item.severity)) ? String(item.severity) : "medium",
    })) : [];
    return {
      contradictions: contradictions.length > 0 ? contradictions : heuristicGrowthContradictions(compact),
      resolutions: Array.isArray(parsed.resolutions) ? parsed.resolutions.filter((item) => item && typeof item.topic === "string" && typeof item.resolution === "string").slice(0, 5).map((item) => ({ topic: item.topic.slice(0, 200), resolution: item.resolution.slice(0, 1000), confidence: Number(item.confidence ?? 50) })) : [],
    };
  } catch (error) {
    logger.warn({ err: error }, "Continuous intelligence contradiction analysis failed; preserving evidence without inferred contradictions");
    return { contradictions: heuristicGrowthContradictions(compact), resolutions: [] };
  }
}

function topicMatches(a: string, b: string): boolean {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left.includes(right) || right.includes(left) || left.split(/\s+/).some((token) => token.length > 5 && right.includes(token));
}

export async function runContinuousResearchMission(userId: number, missionRef: string, input: { triggerType?: string; now?: Date } = {}) {
  const mission = await getOwnedMission(userId, missionRef);
  if (!mission) return errorResult("Continuous research mission not found", 404);
  if (mission.status !== "active") return errorResult("Continuous research mission is not active", 409);
  const now = input.now ?? new Date();
  const triggerType = ["manual", "scheduled", "event", "comparable_test"].includes(String(input.triggerType)) ? String(input.triggerType) : "manual";
  let run: typeof continuousResearchRuns.$inferSelect | undefined;
  let startError: { error: string; status: number } | null = null;
  await db.transaction(async (tx) => {
    // This short transaction serializes only the check-and-insert start of a
    // mission. External research happens after commit, so the advisory lock is
    // never held across network or inference work.
    await tx.execute(sql`select pg_advisory_xact_lock(${mission.id})`);
    const staleBefore = new Date(now.getTime() - 15 * 60 * 1000);
    const [activeRun] = await tx.select().from(continuousResearchRuns).where(and(
      eq(continuousResearchRuns.missionDbId, mission.id),
      eq(continuousResearchRuns.status, "running"),
    )).orderBy(desc(continuousResearchRuns.startedAt)).limit(1);
    if (activeRun && activeRun.startedAt > staleBefore) {
      startError = { error: "A continuous research run is already active for this mission", status: 409 };
      return;
    }
    if (activeRun) {
      await tx.update(continuousResearchRuns).set({ status: "failed", error: "Run interrupted before completion", completedAt: now }).where(eq(continuousResearchRuns.id, activeRun.id));
    }
    const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const [countRow] = await tx.select({ count: sql<number>`count(*)::int` }).from(continuousResearchRuns).where(and(eq(continuousResearchRuns.missionDbId, mission.id), sql`${continuousResearchRuns.startedAt} >= ${startOfDay}`));
    if (Number(countRow?.count ?? 0) >= mission.maxRunsPerDay) {
      startError = { error: "Mission daily run budget reached", status: 429 };
      return;
    }
    const [inserted] = await tx.insert(continuousResearchRuns).values({
      runId: `crr_${randomUUID()}`,
      missionDbId: mission.id,
      userId,
      businessId: mission.businessId,
      triggerType,
      status: "running",
    }).returning();
    run = inserted;
  });
  if (startError) return startError;
  if (!run) return errorResult("Continuous research run could not be started", 500);
  const startedRun = run;

  try {
    const privateEntries = await reusableKnowledge(userId, mission.businessId, mission.topic);
    const researchType = validResearchType(mission.researchType);
    const objective = `${mission.objective}\nRetained private knowledge already available:\n${privateEntries.map((entry) => `- ${sanitizeResearchText(entry.title)}: ${sanitizeResearchText(entry.content.slice(0, 240))}`).join("\n") || "None"}`;
    const plan = await generateResearchPlan(researchType, objective, userId);
    const queries = plan.steps.slice(0, mission.maxQueriesPerRun);
    const multiResults: Awaited<ReturnType<typeof searchWebMulti>>[] = [];
    for (const step of queries) {
      multiResults.push(await searchWebMulti(step.query, {
        userId,
        maxProviders: mission.maxProvidersPerQuery,
      }));
    }
    const evidence = draftEvidenceFromSearch(multiResults, mission.maxResultsPerProvider, now);
    await openRelevantPages(evidence, mission.topic);

    for (const entry of privateEntries) {
      evidence.unshift({
        sourceType: "private_knowledge",
        provider: "knowledge_memory",
        query: mission.topic,
        title: entry.title,
        url: null,
        normalizedUrl: null,
        snippet: sanitizeResearchText(entry.content.slice(0, 700)),
        contentExcerpt: sanitizeResearchText(entry.content.slice(0, 1200)),
        publishedAt: entry.updatedAt,
        credibilityScore: 65,
        freshnessScore: freshnessScore(entry.updatedAt, now),
        provenanceHash: sha256({ knowledgeEntryId: entry.id, updatedAt: entry.updatedAt }),
        privacyScope: mission.businessId == null ? "owner_private" : "business_private",
        isCorroborated: false,
        metadata: { knowledgeEntryId: entry.id, privacyIsolated: true },
      });
    }

    const priorOpenContradictions = await db.select().from(continuousResearchContradictions).where(and(
      eq(continuousResearchContradictions.missionDbId, mission.id),
      eq(continuousResearchContradictions.status, "open"),
    )).limit(20);
    const contradictionAnalysis = await analyzeContradictions(userId, evidence, priorOpenContradictions);
    const rawFindings: RawFinding[] = multiResults.map((result) => ({
      query: result.query,
      content: result.successes.map((success) => `Provider ${success.provider}:\n${sanitizeResearchText(success.content)}`).join("\n\n"),
      sourceResults: result.successes.flatMap((success) => success.results ?? []).slice(0, 12),
    })).filter((finding) => finding.content.trim().length > 0);
    const summary = await generateStructuredSummary({ researchType, objective: mission.objective, findings: rawFindings, userId });
    const openContradictionPenalty = contradictionAnalysis.contradictions.length * 8;
    summary.confidenceScore = Math.max(0, Math.min(100, summary.confidenceScore - openContradictionPenalty + Math.min(10, privateEntries.length * 3)));
    if (contradictionAnalysis.contradictions.length > 0) {
      summary.summary = `${summary.summary} Conflicting evidence was detected and preserved rather than hidden.`.slice(0, 1500);
      summary.tags = [...new Set([...summary.tags, "contradiction_review"])].slice(0, 8);
    }

    const reliabilitySources = scoreAllSources(rawFindings);
    const evidenceCount = evidence.length;
    const corroboratedCount = evidence.filter((item) => item.isCorroborated).length;
    const providerSet = new Set(multiResults.flatMap((result) => result.successes.map((success) => success.provider)));
    const searchCallCount = multiResults.reduce((sum, result) => sum + result.successes.length + result.failures.length, 0);
    const metrics = {
      evidenceCount,
      corroboratedCount,
      corroborationRate: evidenceCount ? Math.round((corroboratedCount / evidenceCount) * 100) : 0,
      providerCount: providerSet.size,
      queryCount: queries.length,
      searchCallCount,
      privateKnowledgeReuseCount: privateEntries.length,
      contradictionCount: contradictionAnalysis.contradictions.length,
      confidenceScore: summary.confidenceScore,
      openedPageCount: evidence.filter((item) => item.metadata["opened"] === true).length,
      meanCredibilityScore: evidenceCount ? Math.round(evidence.reduce((sum, item) => sum + item.credibilityScore, 0) / evidenceCount) : 0,
      meanFreshnessScore: evidenceCount ? Math.round(evidence.reduce((sum, item) => sum + item.freshnessScore, 0) / evidenceCount) : 0,
    };

    const [previousRun] = await db.select().from(continuousResearchRuns).where(and(
      eq(continuousResearchRuns.missionDbId, mission.id),
      eq(continuousResearchRuns.status, "completed"),
    )).orderBy(desc(continuousResearchRuns.completedAt)).limit(1);
    const previousMetrics = (previousRun?.metrics ?? {}) as Record<string, unknown>;
    const confidenceDelta = previousRun ? metrics.confidenceScore - Number(previousMetrics["confidenceScore"] ?? 0) : 0;
    const contradictionReduction = previousRun ? Number(previousMetrics["contradictionCount"] ?? 0) - metrics.contradictionCount : 0;
    const corroborationDelta = previousRun ? metrics.corroborationRate - Number(previousMetrics["corroborationRate"] ?? 0) : 0;
    const privateReuseDelta = previousRun ? metrics.privateKnowledgeReuseCount - Number(previousMetrics["privateKnowledgeReuseCount"] ?? 0) : 0;
    const improvement = {
      comparableMission: previousRun ? { runId: previousRun.runId, completedAt: previousRun.completedAt } : null,
      confidenceDelta,
      contradictionReduction,
      corroborationDelta,
      privateReuseDelta,
      measurableImprovement: previousRun ? confidenceDelta > 0 || contradictionReduction > 0 || corroborationDelta > 0 || privateReuseDelta > 0 : false,
      measurementBasis: "same continuous mission; immutable per-run metrics; no financial outcome is guaranteed or fabricated",
    };

    let knowledgeEntryId: number | null = null;
    await db.transaction(async (tx) => {
      const evidenceRows = evidence.map((item) => ({
        evidenceId: `cre_${randomUUID()}`,
        runDbId: startedRun.id,
        missionDbId: mission.id,
        userId,
        businessId: mission.businessId,
        sourceType: item.sourceType,
        provider: item.provider,
        query: item.query,
        title: item.title,
        url: item.url,
        normalizedUrl: item.normalizedUrl,
        snippet: item.snippet,
        contentExcerpt: item.contentExcerpt,
        publishedAt: item.publishedAt,
        retrievedAt: now,
        credibilityScore: item.credibilityScore,
        freshnessScore: item.freshnessScore,
        provenanceHash: item.provenanceHash,
        privacyScope: item.privacyScope,
        isCorroborated: item.isCorroborated,
        metadata: item.metadata,
      }));
      if (evidenceRows.length > 0) await tx.insert(continuousResearchEvidence).values(evidenceRows);

      const contradictionsToInsert = contradictionAnalysis.contradictions.filter((item) => !priorOpenContradictions.some((prior) => topicMatches(item.topic, prior.topic)));
      if (contradictionsToInsert.length > 0) {
        await tx.insert(continuousResearchContradictions).values(contradictionsToInsert.map((item) => ({
          contradictionId: `crc_${randomUUID()}`,
          runDbId: startedRun.id,
          missionDbId: mission.id,
          userId,
          businessId: mission.businessId,
          topic: item.topic,
          claimA: item.claimA,
          claimB: item.claimB,
          sourceA: item.sourceA ?? {},
          sourceB: item.sourceB ?? {},
          severity: item.severity,
          status: "open",
          metadata: { evidencePreserved: true },
        })));
      }

      for (const prior of priorOpenContradictions) {
        const resolution = contradictionAnalysis.resolutions.find((item) => topicMatches(item.topic, prior.topic));
        if (!resolution) continue;
        await tx.update(continuousResearchContradictions).set({
          status: "resolved",
          resolvedAt: now,
          resolution: {
            text: resolution.resolution,
            confidence: resolution.confidence ?? 50,
            resolvedByRunId: startedRun.runId,
            evidenceBased: true,
          },
        }).where(eq(continuousResearchContradictions.id, prior.id));
      }

      if (summary.confidenceScore >= 35) {
        const entry = await insertKnowledgeEntry(tx, {
          ownerUserId: userId,
          sourceEngine: "continuous_intelligence.research",
          actor: actorFor("ai"),
          businessId: mission.businessId,
        }, {
          userId,
          businessId: mission.businessId,
          sourceProjectId: null,
          scope: mission.businessId == null ? "global" : "business",
          category: categoryForResearchType(researchType),
          title: summary.title,
          content: summary.summary,
          tags: [...new Set([...summary.tags, "continuous_research", mission.topicKey])].slice(0, 10),
          keyFindings: summary.keyFindings,
          sources: reliabilitySources,
          confidenceScore: summary.confidenceScore,
          importanceScore: Math.max(40, Math.min(90, summary.confidenceScore)),
          metadata: {
            contractVersion: CONTINUOUS_INTELLIGENCE_CONTRACT_VERSION,
            missionId: mission.missionId,
            runId: startedRun.runId,
            provenance: "continuous_research_evidence_rows",
            freshnessMeasuredAt: now.toISOString(),
            contradictionCount: contradictionAnalysis.contradictions.length,
            privacyScope: mission.businessId == null ? "owner_private" : "business_private",
          },
          lastAccessedAt: now,
        });
        knowledgeEntryId = entry.id;
      }

      await tx.update(continuousResearchRuns).set({
        knowledgeEntryDbId: knowledgeEntryId,
        status: "completed",
        queries,
        providerResults: multiResults.map((result) => ({
          query: result.query,
          successfulProviders: result.successes.map((success) => success.provider),
          failures: result.failures.map((failure) => ({ provider: failure.provider, error: redact(failure.error) })),
        })),
        summary: { ...summary, contradictions: contradictionAnalysis.contradictions, resolutions: contradictionAnalysis.resolutions },
        metrics,
        improvement,
        completedAt: now,
      }).where(eq(continuousResearchRuns.id, startedRun.id));
      await tx.update(continuousResearchMissions).set({ lastRunAt: now, nextRunAt: cadenceNext(mission.cadence, now) }).where(eq(continuousResearchMissions.id, mission.id));
    });

    return {
      mission: { ...mission, lastRunAt: now, nextRunAt: cadenceNext(mission.cadence, now) },
      run: { ...startedRun, knowledgeEntryDbId: knowledgeEntryId, status: "completed", metrics, improvement, summary },
      evidenceCount,
      contradictionCount: contradictionAnalysis.contradictions.length,
    };
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error));
    logger.warn({ err: error, missionId: mission.missionId }, "Continuous research mission run failed");
    await db.update(continuousResearchRuns).set({ status: "failed", error: message, completedAt: now }).where(eq(continuousResearchRuns.id, startedRun.id));
    await db.update(continuousResearchMissions).set({ nextRunAt: cadenceNext(mission.cadence, now) }).where(eq(continuousResearchMissions.id, mission.id));
    return errorResult(message, 500);
  }
}

export async function runDueContinuousResearchMissions(input: { now?: Date; limit?: number } = {}) {
  const now = input.now ?? new Date();
  const due = await db.select().from(continuousResearchMissions).where(and(
    eq(continuousResearchMissions.status, "active"),
    lte(continuousResearchMissions.nextRunAt, now),
    sql`${continuousResearchMissions.cadence} <> 'manual'`,
  )).orderBy(PRIORITY_ORDER, continuousResearchMissions.nextRunAt).limit(Math.max(1, Math.min(25, input.limit ?? 10)));
  const results = [];
  for (const mission of due) {
    results.push(await runContinuousResearchMission(mission.userId, mission.missionId, { triggerType: "scheduled", now }));
  }
  return { scanned: due.length, completed: results.filter((result) => !("error" in result)).length, failed: results.filter((result) => "error" in result).length, results };
}

export async function triggerContinuousResearchEvent(userId: number, input: { businessId?: number | null; eventType: string; payload?: Record<string, unknown> }) {
  const eventType = String(input.eventType ?? "").trim();
  if (!eventType || eventType.length > 120) return errorResult("eventType is required and must be at most 120 characters");
  if ((await ownedBusiness(userId, input.businessId ?? null)) === false) return errorResult("Business not found", 404);
  const missions = await db.select().from(continuousResearchMissions).where(and(eq(continuousResearchMissions.userId, userId), eq(continuousResearchMissions.status, "active"))).limit(100);
  const matched = missions.filter((mission) => {
    const events = Array.isArray(mission.triggerEvents) ? mission.triggerEvents : [];
    if (!events.includes(eventType)) return false;
    if (input.businessId != null && mission.businessId != null && mission.businessId !== input.businessId) return false;
    return true;
  }).slice(0, 5);
  const results = [];
  for (const mission of matched) results.push(await runContinuousResearchMission(userId, mission.missionId, { triggerType: "event" }));
  return { matched: matched.length, results };
}

export async function setContinuousResearchMissionStatus(userId: number, missionRef: string, status: string) {
  if (!["active", "paused"].includes(status)) return errorResult("status must be active or paused");
  const mission = await getOwnedMission(userId, missionRef);
  if (!mission) return errorResult("Continuous research mission not found", 404);
  const now = new Date();
  const nextRunAt = status === "active" && mission.cadence !== "manual" && mission.nextRunAt > now ? mission.nextRunAt : status === "active" && mission.cadence !== "manual" ? now : mission.nextRunAt;
  const [updated] = await db.update(continuousResearchMissions).set({ status, nextRunAt }).where(eq(continuousResearchMissions.id, mission.id)).returning();
  return { mission: updated };
}

export async function getContinuousResearchMissionDetail(userId: number, missionRef: string) {
  const mission = await getOwnedMission(userId, missionRef);
  if (!mission) return errorResult("Continuous research mission not found", 404);
  const runs = await db.select().from(continuousResearchRuns).where(eq(continuousResearchRuns.missionDbId, mission.id)).orderBy(desc(continuousResearchRuns.startedAt)).limit(20);
  const contradictions = await db.select().from(continuousResearchContradictions).where(eq(continuousResearchContradictions.missionDbId, mission.id)).orderBy(desc(continuousResearchContradictions.detectedAt)).limit(50);
  return { mission, runs, contradictions };
}

export async function getContinuousResearchRunDetail(userId: number, runRef: string) {
  const id = /^\d+$/.test(runRef) ? Number(runRef) : null;
  const [run] = await db.select().from(continuousResearchRuns).where(and(
    eq(continuousResearchRuns.userId, userId),
    id ? eq(continuousResearchRuns.id, id) : eq(continuousResearchRuns.runId, runRef),
  )).limit(1);
  if (!run) return errorResult("Continuous research run not found", 404);
  const evidence = await db.select().from(continuousResearchEvidence).where(eq(continuousResearchEvidence.runDbId, run.id)).orderBy(desc(continuousResearchEvidence.credibilityScore)).limit(100);
  const contradictions = await db.select().from(continuousResearchContradictions).where(eq(continuousResearchContradictions.runDbId, run.id)).limit(50);
  return { run, evidence, contradictions };
}
