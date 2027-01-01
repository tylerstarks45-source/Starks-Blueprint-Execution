import { logger } from "../logger";
import { OutOfCreditsError, DailyAiLimitError, assertCanSpendAi } from "../credits";
import { perplexitySearchProvider } from "./providers/perplexity-provider";
import { tavilySearchProvider } from "./providers/tavily-provider";
import { serperSearchProvider } from "./providers/serper-provider";
import type { SearchProvider, SearchProviderResponse } from "./types";
import {
  bingSearchProvider,
  braveSearchProvider,
  crossrefAcademicProvider,
  dataGovProvider,
  duckDuckGoProvider,
  googleSearchProvider,
  githubTechnologyProvider,
  newsApiProvider,
  semanticScholarProvider,
  secEdgarProvider,
} from "./providers/official-providers";

export type { SearchProvider, SearchProviderResponse, SearchResultItem } from "./types";

// ─── Search Provider Abstraction ────────────────────────────────────────────
// Callers (the Research Engine today, any future engine tomorrow) call
// searchWeb() and never import a concrete provider. Providers are tried in
// priority order; the first one whose isAvailable() returns true is used.
// Today only "Existing Search" (Perplexity) is configured, so behavior is
// byte-for-byte the same as before this abstraction existed — Tavily/Serper
// activate automatically the moment their API keys are added as secrets,
// with no code changes anywhere that calls searchWeb().
const PROVIDER_PRIORITY: SearchProvider[] = [
  tavilySearchProvider,
  serperSearchProvider,
  perplexitySearchProvider, // existing search — the guaranteed fallback
];


type ProviderHealth = { successes: number; failures: number; lastFailureAt: number };
const providerHealth = new Map<string, ProviderHealth>();

function healthFor(providerId: string): ProviderHealth {
  return providerHealth.get(providerId) ?? { successes: 0, failures: 0, lastFailureAt: 0 };
}

function recordProviderOutcome(providerId: string, ok: boolean): void {
  const current = healthFor(providerId);
  providerHealth.set(providerId, ok
    ? { ...current, successes: current.successes + 1 }
    : { successes: current.successes, failures: current.failures + 1, lastFailureAt: Date.now() });
}

function queryTopicAffinity(providerId: string, query: string): number {
  const q = query.toLowerCase();
  const hasAny = (terms: string[]) => terms.some((term) => {
    const escaped = [...term].map((char) => /[a-z0-9]/i.test(char) ? char : "\\" + char).join("");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(q);
  });
  const academic = hasAny(["academic", "paper", "study", "research paper", "journal", "doi", "scientific"]);
  const government = hasAny(["government", "federal", "public data", "census", "dataset", "regulation", "sec filing", "municipal"]);
  const news = hasAny(["news", "latest", "breaking", "trending", "today", "current events"]);
  const technology = hasAny(["github", "repository", "sdk", "api doc", "documentation", "software", "framework", "open-source", "open source", "programming"]);
  const financial = hasAny(["sec", "edgar", "10-k", "10-q", "public compan", "stock", "financial filing"]);
  if (academic && (providerId === "crossref" || providerId === "semantic_scholar")) return 100;
  if (financial && providerId === "sec_edgar") return 110;
  if (government && providerId === "data_gov") return 100;
  if (news && providerId === "newsapi") return 90;
  if (technology && providerId === "github") return 90;
  if (providerId === "tavily" || providerId === "serper" || providerId === "google" || providerId === "bing" || providerId === "brave" || providerId === "perplexity") return 30;
  if (providerId === "duckduckgo") return 15;
  return 5;
}

/** Adaptive provider ordering: topic affinity first, then measured in-process
 * success/failure evidence, then the conservative provider priority order. */
export function rankSearchProviders(query: string, providers: SearchProvider[] = PROVIDER_PRIORITY): SearchProvider[] {
  const originalIndex = new Map(providers.map((provider, index) => [provider.id, index]));
  return [...providers].sort((a, b) => {
    const affinity = queryTopicAffinity(b.id, query) - queryTopicAffinity(a.id, query);
    if (affinity !== 0) return affinity;
    const ah = healthFor(a.id);
    const bh = healthFor(b.id);
    const aScore = Math.min(15, ah.successes * 2) - Math.min(30, ah.failures * 6) - (Date.now() - ah.lastFailureAt < 10 * 60_000 ? 10 : 0);
    const bScore = Math.min(15, bh.successes * 2) - Math.min(30, bh.failures * 6) - (Date.now() - bh.lastFailureAt < 10 * 60_000 ? 10 : 0);
    if (aScore !== bScore) return bScore - aScore;
    return (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0);
  });
}

export function getAdaptiveSearchProvider(query: string, providers: SearchProvider[] = PROVIDER_PRIORITY): SearchProvider {
  return rankSearchProviders(query, providers).find((p) => p.isAvailable()) ?? perplexitySearchProvider;
}

export function getActiveSearchProvider(): SearchProvider {
  return PROVIDER_PRIORITY.find((p) => p.isAvailable()) ?? perplexitySearchProvider;
}

export function listSearchProviders(): SearchProvider[] {
  return PROVIDER_PRIORITY;
}

export async function searchWeb(query: string, opts?: { userId?: number }): Promise<SearchProviderResponse> {
  if (opts?.userId !== undefined) await assertCanSpendAi(opts.userId);
  const ranked = rankSearchProviders(query).filter((provider) => provider.isAvailable());
  const provider = ranked[0] ?? perplexitySearchProvider;
  try {
    const result = await provider.search(query, opts);
    if (!result.content.trim()) throw new Error("Search returned no findings");
    recordProviderOutcome(provider.id, true);
    return result;
  } catch (err) {
    if (err instanceof OutOfCreditsError || err instanceof DailyAiLimitError) throw err;
    recordProviderOutcome(provider.id, false);
    logger.warn({ err, provider: provider.id }, "Search provider failed, trying next available provider");
    for (const fallback of ranked) {
      if (fallback.id === provider.id) continue;
      try {
        const result = await fallback.search(query, opts);
        if (!result.content.trim()) throw new Error("Search returned no findings");
        recordProviderOutcome(fallback.id, true);
        return result;
      } catch (fallbackErr) {
        if (fallbackErr instanceof OutOfCreditsError || fallbackErr instanceof DailyAiLimitError) throw fallbackErr;
        recordProviderOutcome(fallback.id, false);
        logger.warn({ err: fallbackErr, provider: fallback.id }, "Fallback search provider also failed");
      }
    }
    throw err;
  }
}


// Multi-source research uses a separate intentionally broader fan-out list. It
// does not alter the legacy searchWeb() provider preference above.
const MULTI_SOURCE_PROVIDER_PRIORITY: SearchProvider[] = [
  tavilySearchProvider,
  serperSearchProvider,
  googleSearchProvider,
  bingSearchProvider,
  braveSearchProvider,
  duckDuckGoProvider,
  crossrefAcademicProvider,
  semanticScholarProvider,
  dataGovProvider,
  newsApiProvider,
  githubTechnologyProvider,
  secEdgarProvider,
  perplexitySearchProvider,
];


/** Research-provider fan-in uses the broader multi-source inventory but still
 * performs one provider call first. Topic affinity and measured outcomes adapt
 * the choice while preserving the same response contract as searchWeb(). */
export async function searchWebForResearch(query: string, opts?: { userId?: number }): Promise<SearchProviderResponse> {
  if (opts?.userId !== undefined) await assertCanSpendAi(opts.userId);
  let ranked = rankSearchProviders(query, MULTI_SOURCE_PROVIDER_PRIORITY).filter((provider) => provider.isAvailable());
  // Research fallback must remain evidence-shape aware: broad high-coverage
  // providers and providers with a real topic match are eligible, while narrow
  // unrelated verticals and intentionally limited instant-answer sources are
  // never treated as equivalent evidence merely because they are available.
  ranked = ranked.filter((provider) => queryTopicAffinity(provider.id, query) >= 30);
  // Preserve the legacy research compatibility contract when no configured
  // broad provider exists: Perplexity remains the terminal attempt even if its
  // environment is incomplete. In production that surfaces the ordinary
  // configuration error rather than a misleading "no provider" outcome; in
  // controlled tests the centralized inference boundary can be mocked without
  // depending on machine-local credentials or public network access.
  if (ranked.length === 0) {
    ranked = [perplexitySearchProvider];
  }
  let firstError: unknown = new Error("No research search provider is available");
  for (const provider of ranked.slice(0, 4)) {
    try {
      const result = await provider.search(query, opts);
      if (!result.content.trim() && (result.results?.length ?? 0) === 0) throw new Error("Search returned no findings");
      recordProviderOutcome(provider.id, true);
      return result;
    } catch (err) {
      if (err instanceof OutOfCreditsError || err instanceof DailyAiLimitError) throw err;
      recordProviderOutcome(provider.id, false);
      firstError = err;
      logger.warn({ err, provider: provider.id }, "Adaptive research provider failed, trying next provider");
    }
  }
  throw firstError;
}

export interface MultiSourceSearchResult {
  query: string;
  successes: SearchProviderResponse[];
  failures: Array<{ provider: string; error: string }>;
}

export interface SearchProviderCapability {
  id: string;
  displayName: string;
  category: "general_web" | "academic" | "government" | "news" | "technology_documentation" | "public_financial" | "market_research" | "industry_database" | "business_intelligence" | "private_knowledge" | "browser_only";
  implemented: boolean;
  available: boolean;
  accessMethod: string;
  requiredConfiguration: string[];
  capabilityNote: string;
}

function capabilityFor(provider: SearchProvider, category: SearchProviderCapability["category"]): SearchProviderCapability {
  return {
    id: provider.id,
    displayName: provider.displayName,
    category,
    implemented: true,
    available: provider.isAvailable(),
    accessMethod: provider.accessMethod ?? "official_api",
    requiredConfiguration: provider.requiredConfiguration ?? [],
    capabilityNote: provider.capabilityNote ?? "Implemented search provider.",
  };
}

export function listMultiSourceProviders(): SearchProvider[] {
  return MULTI_SOURCE_PROVIDER_PRIORITY;
}

export function searchProviderCapabilities(): SearchProviderCapability[] {
  return [
    capabilityFor(tavilySearchProvider, "general_web"),
    capabilityFor(serperSearchProvider, "general_web"),
    capabilityFor(googleSearchProvider, "general_web"),
    capabilityFor(bingSearchProvider, "general_web"),
    capabilityFor(braveSearchProvider, "general_web"),
    capabilityFor(duckDuckGoProvider, "general_web"),
    capabilityFor(crossrefAcademicProvider, "academic"),
    capabilityFor(semanticScholarProvider, "academic"),
    capabilityFor(dataGovProvider, "government"),
    capabilityFor(newsApiProvider, "news"),
    capabilityFor(githubTechnologyProvider, "technology_documentation"),
    capabilityFor(secEdgarProvider, "public_financial"),
    capabilityFor(perplexitySearchProvider, "general_web"),
    {
      id: "yahoo",
      displayName: "Yahoo Search",
      category: "browser_only",
      implemented: false,
      available: false,
      accessMethod: "authorized_browser_when_permitted",
      requiredConfiguration: [],
      capabilityNote: "No approved automated Yahoo Search API is configured; ASH may only use authorized browser execution where provider terms permit it.",
    },
    {
      id: "market_research_sources",
      displayName: "Authorized market research sources",
      category: "market_research",
      implemented: true,
      available: true,
      accessMethod: "official_search_providers_and_owner_authorized_connectors",
      requiredConfiguration: [],
      capabilityNote: "Market research is gathered through configured general/news providers and any owner-authorized market-data connectors; ASH does not bypass paid research access controls.",
    },
    {
      id: "industry_databases",
      displayName: "Authorized industry databases",
      category: "industry_database",
      implemented: true,
      available: true,
      accessMethod: "owner_authorized_connectors",
      requiredConfiguration: ["connector-specific authorization"],
      capabilityNote: "Industry databases are reachable only through configured authenticated connectors or documented public APIs; no hardcoded fake connector is assumed.",
    },
    {
      id: "market_industry_private",
      displayName: "Authorized industry, market and private knowledge sources",
      category: "private_knowledge",
      implemented: true,
      available: true,
      accessMethod: "owner_scoped_knowledge_memory_and_authorized_connectors",
      requiredConfiguration: [],
      capabilityNote: "ASH first uses owner-authorized Knowledge Memory and existing governed connectors; no credential or paywall bypass is permitted.",
    },
  ];
}

export async function searchWebMulti(query: string, opts?: {
  userId?: number;
  maxProviders?: number;
  providerIds?: string[];
}): Promise<MultiSourceSearchResult> {
  if (opts?.userId !== undefined) await assertCanSpendAi(opts.userId);
  const requested = new Set((opts?.providerIds ?? []).map((id) => id.toLowerCase()));
  const providers = MULTI_SOURCE_PROVIDER_PRIORITY
    .filter((provider) => requested.size === 0 || requested.has(provider.id))
    .filter((provider) => provider.isAvailable())
    .slice(0, Math.max(1, Math.min(6, opts?.maxProviders ?? 3)));
  const settled = await Promise.allSettled(providers.map((provider) => provider.search(query, opts)));
  const successes: SearchProviderResponse[] = [];
  const failures: Array<{ provider: string; error: string }> = [];
  settled.forEach((result, index) => {
    const provider = providers[index]!;
    if (result.status === "fulfilled" && (result.value.content.trim() || (result.value.results?.length ?? 0) > 0)) {
      successes.push(result.value);
    } else {
      const error = result.status === "rejected" ? result.reason : new Error("Search returned no findings");
      failures.push({ provider: provider.id, error: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240) });
    }
  });
  return { query, successes, failures };
}
