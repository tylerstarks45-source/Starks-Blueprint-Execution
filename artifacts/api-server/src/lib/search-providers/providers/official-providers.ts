import type { SearchProvider, SearchProviderResponse, SearchResultItem } from "../types";

function clip(text: unknown, chars = 1200): string | undefined {
  return typeof text === "string" && text.trim() ? text.replace(/\s+/g, " ").trim().slice(0, chars) : undefined;
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Search provider request failed (${res.status}): ${text.slice(0, 160)}`);
  }
  return res.json();
}

function response(provider: string, results: SearchResultItem[], extra?: string): SearchProviderResponse {
  const content = extra || results.map((item) => [item.title, item.snippet, item.url].filter(Boolean).join("\n")).filter(Boolean).join("\n\n");
  return { content, results, provider };
}

export const googleSearchProvider: SearchProvider = {
  id: "google",
  displayName: "Google Programmable Search",
  accessMethod: "official_api",
  capabilityNote: "Official Google Programmable Search API when both key and search-engine id are configured.",
  requiredConfiguration: ["GOOGLE_SEARCH_API_KEY", "GOOGLE_SEARCH_CX"],
  isAvailable: () => Boolean(process.env.GOOGLE_SEARCH_API_KEY && process.env.GOOGLE_SEARCH_CX),
  async search(query) {
    const key = process.env.GOOGLE_SEARCH_API_KEY;
    const cx = process.env.GOOGLE_SEARCH_CX;
    if (!key || !cx) throw new Error("Google Programmable Search is not configured");
    const data = await getJson(`https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(key)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=5`);
    const results = (data.items ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.title, 240), url: typeof item.link === "string" ? item.link : undefined,
      snippet: clip(item.snippet), publishedAt: item.pagemap?.metatags?.[0]?.["article:published_time"], sourceType: "web",
    }));
    return response("google", results);
  },
};

export const bingSearchProvider: SearchProvider = {
  id: "bing",
  displayName: "Bing Web Search",
  accessMethod: "official_api",
  capabilityNote: "Official Microsoft Bing Web Search API when configured.",
  requiredConfiguration: ["BING_SEARCH_API_KEY"],
  isAvailable: () => Boolean(process.env.BING_SEARCH_API_KEY),
  async search(query) {
    const key = process.env.BING_SEARCH_API_KEY;
    if (!key) throw new Error("Bing Web Search is not configured");
    const data = await getJson(`https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=5`, { "Ocp-Apim-Subscription-Key": key });
    const results = (data.webPages?.value ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.name, 240), url: typeof item.url === "string" ? item.url : undefined,
      snippet: clip(item.snippet), publishedAt: item.datePublished, sourceType: "web",
    }));
    return response("bing", results);
  },
};

export const braveSearchProvider: SearchProvider = {
  id: "brave",
  displayName: "Brave Search",
  accessMethod: "official_api",
  capabilityNote: "Official Brave Search API when configured.",
  requiredConfiguration: ["BRAVE_SEARCH_API_KEY"],
  isAvailable: () => Boolean(process.env.BRAVE_SEARCH_API_KEY),
  async search(query) {
    const key = process.env.BRAVE_SEARCH_API_KEY;
    if (!key) throw new Error("Brave Search is not configured");
    const data = await getJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, { "X-Subscription-Token": key, Accept: "application/json" });
    const results = (data.web?.results ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.title, 240), url: typeof item.url === "string" ? item.url : undefined,
      snippet: clip(item.description), publishedAt: item.age, sourceType: "web",
    }));
    return response("brave", results);
  },
};

export const duckDuckGoProvider: SearchProvider = {
  id: "duckduckgo",
  displayName: "DuckDuckGo Instant Answer",
  accessMethod: "permitted_public_api",
  capabilityNote: "Permitted public Instant Answer API; intentionally limited and not represented as full web-search coverage.",
  async search(query) {
    const data = await getJson(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&no_redirect=1`);
    const related = Array.isArray(data.RelatedTopics) ? data.RelatedTopics.flatMap((item: any) => item.Topics ?? [item]) : [];
    const results = [
      data.AbstractURL && data.AbstractText ? { title: clip(data.Heading ?? query, 240), url: data.AbstractURL, snippet: clip(data.AbstractText), sourceType: "instant_answer" } : null,
      ...related.slice(0, 4).map((item: any) => item.FirstURL && item.Text ? { title: clip(item.Text.split(" - ")[0], 240), url: item.FirstURL, snippet: clip(item.Text), sourceType: "related_topic" } : null),
    ].filter(Boolean) as SearchResultItem[];
    return response("duckduckgo", results, clip(data.AbstractText));
  },
  isAvailable: () => true,
};

export const crossrefAcademicProvider: SearchProvider = {
  id: "crossref",
  displayName: "Crossref Academic Works",
  accessMethod: "permitted_public_api",
  capabilityNote: "Specialized academic metadata source, not a general web search engine.",
  async search(query) {
    const data = await getJson(`https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=5&select=DOI,title,URL,abstract,published`);
    const results = (data.message?.items ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.title?.[0], 240), url: typeof item.URL === "string" ? item.URL : undefined,
      snippet: clip(item.abstract?.replace(/<[^>]+>/g, " ")), publishedAt: item.published?.["date-parts"]?.[0]?.join("-"), sourceType: "academic",
    }));
    return response("crossref", results);
  },
  isAvailable: () => true,
};

export const semanticScholarProvider: SearchProvider = {
  id: "semantic_scholar",
  displayName: "Semantic Scholar Academic Search",
  accessMethod: "permitted_public_api",
  capabilityNote: "Specialized academic paper search within public rate limits; optional API key can raise access where authorized.",
  requiredConfiguration: [],
  isAvailable: () => true,
  async search(query) {
    const headers: Record<string, string> = {};
    if (process.env.SEMANTIC_SCHOLAR_API_KEY) headers["x-api-key"] = process.env.SEMANTIC_SCHOLAR_API_KEY;
    const data = await getJson(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=5&fields=title,url,abstract,year,publicationDate`, headers);
    const results = (data.data ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.title, 240), url: typeof item.url === "string" ? item.url : undefined,
      snippet: clip(item.abstract), publishedAt: item.publicationDate ?? (item.year ? String(item.year) : undefined), sourceType: "academic",
    }));
    return response("semantic_scholar", results);
  },
};

export const dataGovProvider: SearchProvider = {
  id: "data_gov",
  displayName: "Data.gov Public Government Data",
  accessMethod: "permitted_public_api",
  capabilityNote: "Public government dataset catalog source, not a general web search engine.",
  isAvailable: () => true,
  async search(query) {
    const data = await getJson(`https://catalog.data.gov/api/3/action/package_search?q=${encodeURIComponent(query)}&rows=5`);
    const results = (data.result?.results ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.title, 240), url: typeof item.url === "string" ? item.url : `https://catalog.data.gov/dataset/${encodeURIComponent(String(item.name ?? ""))}`,
      snippet: clip(item.notes), publishedAt: item.metadata_modified, sourceType: "government",
    }));
    return response("data_gov", results);
  },
};

export const newsApiProvider: SearchProvider = {
  id: "newsapi",
  displayName: "NewsAPI",
  accessMethod: "official_api",
  capabilityNote: "Official news search API when configured; provider plan restrictions still apply.",
  requiredConfiguration: ["NEWS_API_KEY"],
  isAvailable: () => Boolean(process.env.NEWS_API_KEY),
  async search(query) {
    const key = process.env.NEWS_API_KEY;
    if (!key) throw new Error("NewsAPI is not configured");
    const data = await getJson(`https://newsapi.org/v2/everything?q=${encodeURIComponent(query)}&pageSize=5&sortBy=publishedAt`, { "X-Api-Key": key });
    const results = (data.articles ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.title, 240), url: typeof item.url === "string" ? item.url : undefined,
      snippet: clip(item.description ?? item.content), publishedAt: item.publishedAt, sourceType: "news",
    }));
    return response("newsapi", results);
  },
};


export const githubTechnologyProvider: SearchProvider = {
  id: "github",
  displayName: "GitHub Technology and Documentation Search",
  accessMethod: "official_api",
  capabilityNote: "Official GitHub repository search used as a technology-documentation and implementation-discovery source within unauthenticated or configured rate limits.",
  requiredConfiguration: [],
  isAvailable: () => true,
  async search(query) {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "SBEP-Continuous-Research" };
    if (process.env.GITHUB_SEARCH_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_SEARCH_TOKEN}`;
    const data = await getJson(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=5`, headers);
    const results = (data.items ?? []).map((item: any): SearchResultItem => ({
      title: clip(item.full_name, 240), url: typeof item.html_url === "string" ? item.html_url : undefined,
      snippet: clip(item.description), publishedAt: item.updated_at, sourceType: "technology_documentation",
    }));
    return response("github", results);
  },
};

export const secEdgarProvider: SearchProvider = {
  id: "sec_edgar",
  displayName: "SEC EDGAR Public Financial Filings",
  accessMethod: "official_api",
  capabilityNote: "Official SEC EDGAR full-text filing search when an accurate owner-configured SEC_USER_AGENT identification string is provided.",
  requiredConfiguration: ["SEC_USER_AGENT"],
  isAvailable: () => Boolean(process.env.SEC_USER_AGENT),
  async search(query) {
    const userAgent = process.env.SEC_USER_AGENT;
    if (!userAgent) throw new Error("SEC EDGAR search identification is not configured");
    const data = await getJson(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(query)}&forms=10-K,10-Q,8-K`, {
      "User-Agent": userAgent,
      Accept: "application/json",
    });
    const hits = data.hits?.hits ?? [];
    const results = hits.slice(0, 5).map((hit: any): SearchResultItem => {
      const source = hit._source ?? {};
      const accession = String(source.adsh ?? hit._id ?? "").replace(/-/g, "");
      const cik = String((source.ciks ?? [])[0] ?? "").replace(/^0+/, "");
      const fileName = typeof source.file_name === "string" ? source.file_name : "";
      const url = accession && cik && fileName ? `https://www.sec.gov/Archives/edgar/data/${encodeURIComponent(cik)}/${encodeURIComponent(accession)}/${encodeURIComponent(fileName)}` : undefined;
      return {
        title: clip(`${source.display_names?.[0] ?? "SEC filing"} ${source.form ?? ""}`, 240),
        url,
        snippet: clip(hit._source?.file_description ?? hit._source?.display_names?.join?.(", ")),
        publishedAt: source.file_date,
        sourceType: "public_financial",
      };
    }).filter((item: SearchResultItem) => item.url);
    return response("sec_edgar", results);
  },
};
