import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import { MEDIA_MODELS, MODELS } from "./models";

// ─── Central OpenRouter model capability catalog ─────────────────────────────
// Static fallback metadata keeps routing deterministic only when the provider
// catalog is unavailable. refreshOpenRouterModelCatalog() is the only runtime
// refresh path; it runs inside the trusted backend, never exposes the provider
// credential, and persists only non-secret capability/pricing metadata.

export const MODEL_CATALOG_VERSION = "ascension.model-catalog.v1";
export const MODEL_CATALOG_SETTING_KEY = "openrouter_model_catalog_v1";

// Catalog refresh is non-inferential public metadata discovery, but it is still
// external provider contact. It is disabled unless operations explicitly enable
// refresh and the governed OpenRouter integration is configured.
export function openRouterCatalogRefreshEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OPENROUTER_CATALOG_REFRESH_ENABLED === "true" && Boolean(env.OPENROUTER_API_KEY);
}

export const modelModalitySchema = z.enum(["text", "image", "audio", "video", "embedding", "file"]);
export type ModelModality = z.infer<typeof modelModalitySchema>;

export const modelCatalogEntrySchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().min(1).optional(),
  inputModalities: z.array(modelModalitySchema).default(["text"]),
  outputModalities: z.array(modelModalitySchema).default(["text"]),
  contextTokens: z.number().int().positive().nullable().default(null),
  maxOutputTokens: z.number().int().positive().nullable().default(null),
  supportsTools: z.boolean().default(false),
  supportsStructuredOutput: z.boolean().default(false),
  supportsReasoning: z.boolean().default(false),
  supportsStreaming: z.boolean().default(true),
  promptCostMicrosPerMillion: z.number().int().nonnegative().nullable().default(null),
  completionCostMicrosPerMillion: z.number().int().nonnegative().nullable().default(null),
  availability: z.enum(["available", "unavailable", "unknown"]).default("unknown"),
  dataRestrictions: z.array(z.string().min(1)).default([]),
  approvedCategories: z.array(z.string().min(1)).default([]),
  measuredReliability: z.number().min(0).max(1).nullable().default(null),
  measuredLatencyMs: z.number().int().nonnegative().nullable().default(null),
  source: z.enum(["openrouter-live", "static-fallback", "measured-override"]).default("static-fallback"),
});
export type ModelCatalogEntry = z.infer<typeof modelCatalogEntrySchema>;

export const modelCatalogSchema = z.object({
  catalogVersion: z.literal(MODEL_CATALOG_VERSION).default(MODEL_CATALOG_VERSION),
  refreshedAt: z.string().datetime().nullable().default(null),
  source: z.enum(["openrouter-live", "static-fallback", "mixed"]).default("static-fallback"),
  models: z.array(modelCatalogEntrySchema),
});
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;

export const ROUTING_PROFILE_IDS = [
  "executive_reasoning",
  "complex_planning",
  "fast_classification",
  "research_synthesis",
  "software_engineering",
  "structured_data_extraction",
  "tool_execution",
  "independent_validation",
  "financial_analysis_assistance",
  "business_strategy",
  "vision_interface_interpretation",
  "embedding_generation",
  "creative_generation",
  "speech_audio",
  "long_context_processing",
  "low_cost_routine_execution",
] as const;
export type RoutingProfileId = (typeof ROUTING_PROFILE_IDS)[number];

export interface RoutingProfile {
  id: RoutingProfileId;
  description: string;
  preferredModels: string[];
  requiredInputModalities: ModelModality[];
  requiredOutputModalities: ModelModality[];
  requiresTools?: boolean;
  requiresStructuredOutput?: boolean;
  requiresReasoning?: boolean;
  costPreference: "quality" | "balanced" | "low";
  unsupportedThroughChatCompletions?: boolean;
}

export const MODEL_ROUTING_PROFILES: Record<RoutingProfileId, RoutingProfile> = {
  executive_reasoning: {
    id: "executive_reasoning",
    description: "Highest-quality executive judgment and cross-system coordination.",
    preferredModels: [MODELS.flagship, MODELS.reasoning, MODELS.swift],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresReasoning: true,
    costPreference: "quality",
  },
  complex_planning: {
    id: "complex_planning",
    description: "Deep multi-step planning, dependency analysis and recovery planning.",
    preferredModels: [MODELS.flagship, MODELS.reasoning],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresReasoning: true,
    costPreference: "quality",
  },
  fast_classification: {
    id: "fast_classification",
    description: "Low-latency internal classification and routing decisions.",
    preferredModels: [MODELS.utility, MODELS.swift],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    costPreference: "low",
  },
  research_synthesis: {
    id: "research_synthesis",
    description: "Online-capable research collection, citation and synthesis.",
    preferredModels: [MODELS.research, MODELS.researchLite],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    costPreference: "balanced",
  },
  software_engineering: {
    id: "software_engineering",
    description: "Code generation, debugging, refactoring and architecture analysis.",
    preferredModels: [MODELS.flagship, MODELS.reasoning],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresTools: true,
    requiresReasoning: true,
    costPreference: "quality",
  },
  structured_data_extraction: {
    id: "structured_data_extraction",
    description: "Schema-constrained extraction and machine-readable transformation.",
    preferredModels: [MODELS.utility, MODELS.swift],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresStructuredOutput: true,
    costPreference: "low",
  },
  tool_execution: {
    id: "tool_execution",
    description: "Tool argument generation and action execution support.",
    preferredModels: [MODELS.reasoning, MODELS.flagship, MODELS.swift],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresTools: true,
    costPreference: "quality",
  },
  independent_validation: {
    id: "independent_validation",
    description: "Independent review, adversarial validation and verification.",
    preferredModels: [MODELS.reasoning, MODELS.flagship],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresReasoning: true,
    costPreference: "quality",
  },
  financial_analysis_assistance: {
    id: "financial_analysis_assistance",
    description: "Non-authoritative financial reasoning assistance around deterministic calculations.",
    preferredModels: [MODELS.reasoning, MODELS.flagship],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    requiresStructuredOutput: true,
    costPreference: "quality",
  },
  business_strategy: {
    id: "business_strategy",
    description: "Business model, growth, market and portfolio strategy.",
    preferredModels: [MODELS.reasoning, MODELS.flagship],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    costPreference: "quality",
  },
  vision_interface_interpretation: {
    id: "vision_interface_interpretation",
    description: "Screenshot, UI and visual-interface interpretation.",
    preferredModels: [MODELS.swift, MODELS.reasoning],
    requiredInputModalities: ["text", "image"],
    requiredOutputModalities: ["text"],
    costPreference: "balanced",
  },
  embedding_generation: {
    id: "embedding_generation",
    description: "Semantic embedding generation. Reserved until a governed OpenRouter embedding execution path is implemented.",
    preferredModels: [],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["embedding"],
    unsupportedThroughChatCompletions: true,
    costPreference: "balanced",
  },
  creative_generation: {
    id: "creative_generation",
    description: "Creative copy, media prompts and generative asset direction.",
    preferredModels: [MODELS.reasoning, MODELS.swift],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    costPreference: "balanced",
  },
  speech_audio: {
    id: "speech_audio",
    description: "Speech/audio transcription or generation through the governed media gateway paths.",
    preferredModels: [MEDIA_MODELS.transcription, MEDIA_MODELS.speech],
    requiredInputModalities: ["audio"],
    requiredOutputModalities: ["text", "audio"],
    unsupportedThroughChatCompletions: true,
    costPreference: "balanced",
  },
  long_context_processing: {
    id: "long_context_processing",
    description: "Long-context document, repository and mission analysis.",
    preferredModels: [MODELS.reasoning, MODELS.flagship],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    costPreference: "quality",
  },
  low_cost_routine_execution: {
    id: "low_cost_routine_execution",
    description: "Routine internal execution where cost and latency dominate.",
    preferredModels: [MODELS.utility, MODELS.swift],
    requiredInputModalities: ["text"],
    requiredOutputModalities: ["text"],
    costPreference: "low",
  },
};

function staticEntry(modelId: string, overrides: Partial<ModelCatalogEntry> = {}): ModelCatalogEntry {
  return modelCatalogEntrySchema.parse({
    modelId,
    inputModalities: ["text"],
    outputModalities: ["text"],
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsReasoning: modelId === MODELS.flagship || modelId === MODELS.reasoning,
    approvedCategories: ["chat-completions"],
    source: "static-fallback",
    ...overrides,
  });
}

export function buildStaticModelCatalog(): ModelCatalog {
  return modelCatalogSchema.parse({
    refreshedAt: null,
    source: "static-fallback",
    models: [
      // Static prices/contexts are fallback metadata captured from the public
      // OpenRouter catalog during ASCENSION implementation on 2026-12-30. They
      // can become stale; explicit non-inferential refresh replaces them with
      // current public metadata when operations enables that external contact.
      staticEntry(MODELS.flagship, {
        inputModalities: ["text", "image", "file"],
        contextTokens: 1_000_000,
        maxOutputTokens: 128_000,
        promptCostMicrosPerMillion: 4_000_000,
        completionCostMicrosPerMillion: 20_000_000,
      }),
      staticEntry(MODELS.reasoning, {
        inputModalities: ["text", "image", "file"],
        contextTokens: 1_000_000,
        maxOutputTokens: 128_000,
        promptCostMicrosPerMillion: 2_000_000,
        completionCostMicrosPerMillion: 10_000_000,
      }),
      staticEntry(MODELS.swift, {
        inputModalities: ["text", "image", "file"],
        contextTokens: 128_000,
        maxOutputTokens: 16_384,
        promptCostMicrosPerMillion: 2_500_000,
        completionCostMicrosPerMillion: 10_000_000,
      }),
      staticEntry(MODELS.utility, {
        inputModalities: ["text", "image", "file"],
        contextTokens: 128_000,
        maxOutputTokens: 16_384,
        promptCostMicrosPerMillion: 150_000,
        completionCostMicrosPerMillion: 600_000,
      }),
      staticEntry(MODELS.research, {
        inputModalities: ["text", "image"],
        contextTokens: 200_000,
        maxOutputTokens: 8_000,
        promptCostMicrosPerMillion: 3_000_000,
        completionCostMicrosPerMillion: 15_000_000,
        supportsTools: false,
        supportsStructuredOutput: false,
        supportsReasoning: false,
        approvedCategories: ["chat-completions", "research"],
      }),
      staticEntry(MODELS.researchLite, {
        inputModalities: ["text", "image"],
        contextTokens: 127_072,
        maxOutputTokens: 114_364,
        promptCostMicrosPerMillion: 1_000_000,
        completionCostMicrosPerMillion: 1_000_000,
        supportsTools: false,
        supportsReasoning: false,
        approvedCategories: ["chat-completions", "research"],
      }),
      staticEntry(MEDIA_MODELS.transcription, {
        inputModalities: ["audio"],
        outputModalities: ["text"],
        supportsTools: false,
        supportsStructuredOutput: false,
        supportsReasoning: false,
        approvedCategories: ["audio-transcription"],
      }),
      staticEntry(MEDIA_MODELS.speech, {
        inputModalities: ["text"],
        outputModalities: ["audio"],
        supportsTools: false,
        supportsStructuredOutput: false,
        supportsReasoning: false,
        approvedCategories: ["speech-generation"],
      }),
      staticEntry(MEDIA_MODELS.image, {
        inputModalities: ["text", "image"],
        outputModalities: ["image"],
        supportsTools: false,
        supportsStructuredOutput: false,
        supportsReasoning: false,
        approvedCategories: ["image-generation"],
      }),
    ],
  });
}

let cachedCatalog: ModelCatalog = buildStaticModelCatalog();

export function getCachedModelCatalog(): ModelCatalog {
  return cachedCatalog;
}

export function setCachedModelCatalogForTests(catalog: ModelCatalog): void {
  cachedCatalog = modelCatalogSchema.parse(catalog);
}

export function resetModelCatalogForTests(): void {
  cachedCatalog = buildStaticModelCatalog();
  resetPersistedCatalogLoadForTests();
}

function decimalDollarsPerTokenToMicrosPerMillion(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "number" && (!Number.isFinite(value) || value < 0)) return null;
  const text = String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match || match[1] === "-") return null;
  const fractional = match[3] ?? "";
  const coefficientText = (match[2] + fractional).replace(/^0+(?=\d)/, "") || "0";
  // Dollars/token multiplied by 1e6 tokens/million and 1e6 micros/dollar is a
  // factor of 1e12. Convert with BigInt decimal arithmetic rather than binary
  // floating point so catalog cost metadata never introduces rounding drift.
  const exponent = Number(match[4] ?? 0) - fractional.length + 12;
  if (coefficientText.length > 100 || Math.abs(exponent) > 30) return null;
  const coefficient = BigInt(coefficientText);
  let micros: bigint;
  if (exponent >= 0) {
    micros = coefficient * (10n ** BigInt(exponent));
  } else {
    const divisor = 10n ** BigInt(-exponent);
    micros = (coefficient * 2n + divisor) / (2n * divisor);
  }
  if (micros > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(micros);
}

const openRouterModelResponseSchema = z.object({
  data: z.array(z.object({
    id: z.string().min(1),
    name: z.string().optional(),
    context_length: z.number().int().positive().optional(),
    architecture: z.object({
      input_modalities: z.array(z.string()).optional(),
      output_modalities: z.array(z.string()).optional(),
    }).optional(),
    top_provider: z.object({
      context_length: z.number().int().positive().optional(),
      max_completion_tokens: z.number().int().positive().optional(),
    }).optional(),
    pricing: z.object({
      prompt: z.union([z.string(), z.number()]).optional(),
      completion: z.union([z.string(), z.number()]).optional(),
    }).optional(),
    supported_parameters: z.array(z.string()).optional(),
  }).loose()),
});

function normalizeModality(value: string): ModelModality | null {
  const normalized = value.toLowerCase();
  if (normalized === "text" || normalized === "image" || normalized === "audio" || normalized === "video" || normalized === "file" || normalized === "embedding") return normalized as ModelModality;
  return null;
}

export function catalogFromOpenRouterResponse(payload: unknown): ModelCatalog {
  const parsed = openRouterModelResponseSchema.parse(payload);
  const models = parsed.data.map((model) => {
    const supported = new Set((model.supported_parameters ?? []).map((value) => value.toLowerCase()));
    return modelCatalogEntrySchema.parse({
      modelId: model.id,
      displayName: model.name,
      inputModalities: (model.architecture?.input_modalities ?? ["text"]).map(normalizeModality).filter(Boolean),
      outputModalities: (model.architecture?.output_modalities ?? ["text"]).map(normalizeModality).filter(Boolean),
      contextTokens: model.top_provider?.context_length ?? model.context_length ?? null,
      maxOutputTokens: model.top_provider?.max_completion_tokens ?? null,
      supportsTools: supported.has("tools") || supported.has("tool_choice"),
      supportsStructuredOutput: supported.has("response_format") || supported.has("structured_outputs"),
      supportsReasoning: supported.has("reasoning") || supported.has("include_reasoning"),
      promptCostMicrosPerMillion: decimalDollarsPerTokenToMicrosPerMillion(model.pricing?.prompt),
      completionCostMicrosPerMillion: decimalDollarsPerTokenToMicrosPerMillion(model.pricing?.completion),
      availability: "available",
      approvedCategories: ["chat-completions"],
      source: "openrouter-live",
    });
  });
  return modelCatalogSchema.parse({
    refreshedAt: new Date().toISOString(),
    source: "openrouter-live",
    models,
  });
}

async function persistCatalog(catalog: ModelCatalog): Promise<void> {
  try {
    const { db, platformSettingsTable } = await import("@workspace/db");
    const value = JSON.stringify(catalog);
    await db.insert(platformSettingsTable).values({ key: MODEL_CATALOG_SETTING_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({ target: platformSettingsTable.key, set: { value, updatedAt: new Date() } });
  } catch (err) {
    logger.warn({ err }, "Unable to persist OpenRouter model catalog; using in-memory catalog only");
  }
}

export async function loadPersistedModelCatalog(): Promise<ModelCatalog> {
  try {
    const { db, platformSettingsTable } = await import("@workspace/db");
    const [row] = await db.select({ value: platformSettingsTable.value }).from(platformSettingsTable)
      .where(eq(platformSettingsTable.key, MODEL_CATALOG_SETTING_KEY)).limit(1);
    if (!row) return cachedCatalog;
    cachedCatalog = modelCatalogSchema.parse(JSON.parse(row.value));
  } catch (err) {
    logger.warn({ err }, "Unable to load persisted OpenRouter model catalog; using static fallback");
  }
  return cachedCatalog;
}

const PERSISTED_CATALOG_RELOAD_MS = 5 * 60 * 1000;

export function persistedCatalogReloadDue(loadedAtMs: number, nowMs: number): boolean {
  return loadedAtMs <= 0 || nowMs - loadedAtMs >= PERSISTED_CATALOG_RELOAD_MS;
}

let persistedCatalogLoad: Promise<ModelCatalog> | null = null;
let persistedCatalogLoadedAtMs = 0;

export function ensureModelCatalogLoaded(): Promise<ModelCatalog> {
  const stale = persistedCatalogReloadDue(persistedCatalogLoadedAtMs, Date.now());
  if (!persistedCatalogLoad || stale) {
    // Mark the reload window immediately so concurrent readers share the same
    // in-flight database load. Counting from the start is conservative: a slow
    // load becomes due sooner, never later than the bounded reader TTL.
    persistedCatalogLoadedAtMs = Date.now();
    persistedCatalogLoad = loadPersistedModelCatalog().catch((err) => {
      persistedCatalogLoadedAtMs = 0;
      throw err;
    });
  }
  return persistedCatalogLoad;
}

export function resetPersistedCatalogLoadForTests(): void {
  persistedCatalogLoad = null;
  persistedCatalogLoadedAtMs = 0;
}

export function markPersistedCatalogStaleForTests(): void {
  persistedCatalogLoadedAtMs = Date.now() - PERSISTED_CATALOG_RELOAD_MS - 1;
  persistedCatalogLoad = null;
}

async function applyMeasuredModelPerformance(catalog: ModelCatalog): Promise<ModelCatalog> {
  try {
    const { db, openrouterUsageTable } = await import("@workspace/db");
    const result = await db.execute(sql`
      select
        ${openrouterUsageTable.model} as model,
        count(*)::int as total_requests,
        count(*) filter (where ${openrouterUsageTable.success} = 'true')::int as successful_requests,
        avg(${openrouterUsageTable.latencyMs})::float as average_latency_ms
      from ${openrouterUsageTable}
      where ${openrouterUsageTable.createdAt} > now() - interval '30 days'
      group by ${openrouterUsageTable.model}
    `);
    const stats = new Map((result.rows as Array<Record<string, unknown>>).map((row) => [String(row["model"]), row]));
    return modelCatalogSchema.parse({
      ...catalog,
      models: catalog.models.map((model) => {
        const row = stats.get(model.modelId);
        const total = Number(row?.["total_requests"] ?? 0);
        if (!row || !Number.isFinite(total) || total <= 0) return model;
        const successful = Number(row["successful_requests"] ?? 0);
        const latency = Number(row["average_latency_ms"] ?? 0);
        return {
          ...model,
          measuredReliability: Math.max(0, Math.min(1, successful / total)),
          measuredLatencyMs: Number.isFinite(latency) && latency >= 0 ? Math.round(latency) : null,
        };
      }),
    });
  } catch (err) {
    logger.warn({ err }, "Unable to apply measured OpenRouter model performance; continuing with catalog metadata only");
    return catalog;
  }
}

export async function refreshOpenRouterModelCatalog(options: { fetchImpl?: typeof fetch; persist?: boolean; timeoutMs?: number } = {}): Promise<ModelCatalog> {
  // The model-discovery document is non-inferential metadata. It is deliberately
  // fetched without the inference credential so catalog maintenance never needs
  // access to OPENROUTER_API_KEY.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await fetchImpl("https://openrouter.ai/api/v1/models", {
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`OpenRouter model catalog refresh failed with status ${response.status}`);
    const payload = await response.json();
    const live = catalogFromOpenRouterResponse(payload);
    // OpenRouter's public model-discovery document does not reliably list the
    // specialized media endpoint models even when those endpoints remain
    // configured. Preserve those explicitly configured fallback entries while
    // replacing chat-completions availability with live metadata.
    const staticMediaModels = buildStaticModelCatalog().models.filter((model) => !model.approvedCategories.includes("chat-completions"));
    const missingMediaModels = staticMediaModels.filter((model) => !live.models.some((candidate) => candidate.modelId === model.modelId));
    cachedCatalog = await applyMeasuredModelPerformance(modelCatalogSchema.parse({
      refreshedAt: live.refreshedAt,
      source: missingMediaModels.length > 0 ? "mixed" : "openrouter-live",
      models: [...live.models, ...missingMediaModels],
    }));
    if (options.persist !== false) await persistCatalog(cachedCatalog);
    return cachedCatalog;
  } finally {
    clearTimeout(timeout);
  }
}
