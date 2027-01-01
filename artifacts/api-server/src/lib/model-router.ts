import { getCachedModelCatalog, MODEL_ROUTING_PROFILES, type ModelCatalogEntry, type RoutingProfile, type RoutingProfileId } from "./model-catalog";
import { chainForCapability, type ModelCapability } from "./models";

// ─── ASCENSION model routing ─────────────────────────────────────────────────
// Requirement-driven synchronous routing over the cached central catalog. The
// gateway hot path never blocks on provider discovery; refreshOpenRouterModelCatalog
// updates the cache separately. Manual model choices are validated and never
// silently replaced.

export class ModelRoutingError extends Error {
  readonly code = "model_routing_error";
  constructor(message: string) {
    super(message);
    this.name = "ModelRoutingError";
  }
}

export interface ModelRouteRequirements {
  capability?: string | null;
  routingProfile?: string | null;
  inputModalities?: string[];
  outputModalities?: string[];
  requiresTools?: boolean;
  requiresStructuredOutput?: boolean;
  requiresReasoning?: boolean;
  contextChars?: number;
  requestedModel?: string | null;
  requestedModelChain?: string[] | null;
  dataSensitivity?: "public" | "internal" | "confidential" | "restricted";
  maxCostMicros?: number | null;
  estimatedInputTokens?: number | null;
  maxOutputTokens?: number | null;
}

export interface SelectedModelRoute {
  model: string;
  chain?: string[];
  routingMode: string;
  capability: string | null;
  routingProfile: RoutingProfileId | null;
  selectionReason: string;
  catalogVersion: string;
  catalogRefreshedAt: string | null;
  estimatedCostMicros: number | null;
  compatibleModelCount: number;
}

const CAPABILITY_PROFILES: Record<ModelCapability, RoutingProfileId> = {
  conversation: "executive_reasoning",
  deep_reasoning: "executive_reasoning",
  code_generation: "software_engineering",
  business_reasoning: "business_strategy",
  structured_extraction: "structured_data_extraction",
  research: "research_synthesis",
  vision: "vision_interface_interpretation",
  classification: "fast_classification",
  long_context: "long_context_processing",
};

function capabilityProfile(capability: string | null | undefined): RoutingProfileId | null {
  return capability ? CAPABILITY_PROFILES[capability as ModelCapability] ?? null : null;
}

function isRoutingProfileId(value: string): value is RoutingProfileId {
  return Object.prototype.hasOwnProperty.call(MODEL_ROUTING_PROFILES, value);
}

function normalizeModality(value: string): string {
  return value.toLowerCase();
}

const CONTROLLED_TEST_MODEL_IDS = new Set(["primary/model", "fallback/model", "stream/model", "served/model"]);

function isControlledTestModel(modelId: string): boolean {
  return modelId.startsWith("test/") || CONTROLLED_TEST_MODEL_IDS.has(modelId);
}

function syntheticTestEntry(modelId: string): ModelCatalogEntry {
  return {
    modelId,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    contextTokens: 1_000_000,
    maxOutputTokens: 100_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsReasoning: true,
    supportsStreaming: true,
    promptCostMicrosPerMillion: 0,
    completionCostMicrosPerMillion: 0,
    availability: "available",
    dataRestrictions: [],
    approvedCategories: ["chat-completions", "controlled-test"],
    measuredReliability: null,
    measuredLatencyMs: null,
    source: "measured-override",
  };
}

function catalogWithSyntheticTestEntries(requestedModelIds: Array<string | null | undefined> = []): ModelCatalogEntry[] {
  const catalog = getCachedModelCatalog();
  const models = [...catalog.models];
  if (process.env.NODE_ENV === "test") {
    // Controlled synthetic adapter entries exist only for explicitly requested
    // mocked test models. They are never inferred into automatic routing and
    // are unavailable outside NODE_ENV=test so dev/staging cannot bypass catalog governance.
    for (const modelId of requestedModelIds.filter((value): value is string => typeof value === "string" && isControlledTestModel(value))) {
      if (!models.some((model) => model.modelId === modelId)) models.push(syntheticTestEntry(modelId));
    }
  }
  return models;
}

function compatible(model: ModelCatalogEntry, profile: RoutingProfile | null, requirements: ModelRouteRequirements): string | null {
  if (model.availability === "unavailable") return "model is unavailable";
  const inputRequirements = new Set([...(profile?.requiredInputModalities ?? []), ...(requirements.inputModalities ?? [])].map(normalizeModality));
  const outputRequirements = new Set([...(profile?.requiredOutputModalities ?? []), ...(requirements.outputModalities ?? [])].map(normalizeModality));
  for (const modality of inputRequirements) {
    if (!model.inputModalities.some((supported) => supported === modality)) return `missing input modality ${modality}`;
  }
  for (const modality of outputRequirements) {
    // Text output is the default chat-completions modality. Non-text outputs
    // must be explicit so unsupported modalities fail closed.
    if (!model.outputModalities.some((supported) => supported === modality)) return `missing output modality ${modality}`;
  }
  if ((profile?.requiresTools || requirements.requiresTools) && !model.supportsTools) return "tool calling unsupported";
  if ((profile?.requiresStructuredOutput || requirements.requiresStructuredOutput) && !model.supportsStructuredOutput) return "structured output unsupported";
  if ((profile?.requiresReasoning || requirements.requiresReasoning) && !model.supportsReasoning) return "reasoning unsupported";
  if (requirements.contextChars != null) {
    const estimatedInputTokens = Math.ceil(requirements.contextChars / 4);
    if (model.contextTokens != null && estimatedInputTokens > model.contextTokens) return "context length insufficient";
    if (profile?.id === "long_context_processing" && model.contextTokens == null) return "context length unverified";
  }
  if (requirements.maxOutputTokens != null && model.maxOutputTokens != null && requirements.maxOutputTokens > model.maxOutputTokens) {
    return "output length insufficient";
  }
  if (requirements.dataSensitivity === "confidential" && !model.dataRestrictions.includes("confidential-approved")) {
    return "confidential data is not approved for this external model route";
  }
  if (requirements.dataSensitivity === "restricted" && !model.dataRestrictions.includes("restricted-approved")) {
    return "restricted data is not approved for this external model route";
  }
  return null;
}

function estimateCostMicros(model: ModelCatalogEntry, inputTokens: number, outputTokens: number): number | null {
  if (model.promptCostMicrosPerMillion == null || model.completionCostMicrosPerMillion == null) return null;
  return Math.ceil((inputTokens * model.promptCostMicrosPerMillion + outputTokens * model.completionCostMicrosPerMillion) / 1_000_000);
}

function rankModels(models: ModelCatalogEntry[], profile: RoutingProfile | null): ModelCatalogEntry[] {
  const preferredOrder = new Map((profile?.preferredModels ?? []).map((id, index) => [id, index]));
  return [...models].sort((a, b) => {
    const preferredA = preferredOrder.get(a.modelId) ?? Number.MAX_SAFE_INTEGER;
    const preferredB = preferredOrder.get(b.modelId) ?? Number.MAX_SAFE_INTEGER;
    if (preferredA !== preferredB) return preferredA - preferredB;
    const reliabilityA = a.measuredReliability ?? -1;
    const reliabilityB = b.measuredReliability ?? -1;
    if (reliabilityA !== reliabilityB) return reliabilityB - reliabilityA;
    const latencyA = a.measuredLatencyMs ?? Number.MAX_SAFE_INTEGER;
    const latencyB = b.measuredLatencyMs ?? Number.MAX_SAFE_INTEGER;
    if (latencyA !== latencyB) return latencyA - latencyB;
    const costA = (a.promptCostMicrosPerMillion ?? Number.MAX_SAFE_INTEGER) + (a.completionCostMicrosPerMillion ?? Number.MAX_SAFE_INTEGER);
    const costB = (b.promptCostMicrosPerMillion ?? Number.MAX_SAFE_INTEGER) + (b.completionCostMicrosPerMillion ?? Number.MAX_SAFE_INTEGER);
    if (profile?.costPreference === "low" && costA !== costB) return costA - costB;
    return a.modelId.localeCompare(b.modelId);
  });
}

function resolveProfile(requirements: ModelRouteRequirements): RoutingProfile | null {
  if (requirements.routingProfile) {
    if (!isRoutingProfileId(requirements.routingProfile)) throw new ModelRoutingError(`Unknown model routing profile: ${requirements.routingProfile}`);
    return MODEL_ROUTING_PROFILES[requirements.routingProfile];
  }
  const profileId = capabilityProfile(requirements.capability);
  return profileId ? MODEL_ROUTING_PROFILES[profileId] : null;
}

function estimateRouteCostMicros(model: ModelCatalogEntry, requirements: ModelRouteRequirements): number | null {
  const inputTokens = requirements.estimatedInputTokens ?? Math.ceil((requirements.contextChars ?? 8_000) / 4);
  const outputTokens = requirements.maxOutputTokens ?? 1_000;
  return estimateCostMicros(model, inputTokens, outputTokens);
}

function validateCostLimit(model: ModelCatalogEntry, requirements: ModelRouteRequirements): number | null {
  const estimate = estimateRouteCostMicros(model, requirements);
  if (requirements.maxCostMicros == null) return estimate;
  if (estimate == null) {
    throw new ModelRoutingError(`Cannot enforce maximum inference cost for ${model.modelId}: provider pricing is unavailable`);
  }
  if (estimate > requirements.maxCostMicros) {
    throw new ModelRoutingError(`Estimated inference cost ${estimate} micros exceeds authorized maximum ${requirements.maxCostMicros} micros`);
  }
  return estimate;
}

function filterCostEnforceableModels(models: ModelCatalogEntry[], requirements: ModelRouteRequirements): { accepted: ModelCatalogEntry[]; firstError: ModelRoutingError | null } {
  if (requirements.maxCostMicros == null) return { accepted: models, firstError: null };
  const accepted: ModelCatalogEntry[] = [];
  let firstError: ModelRoutingError | null = null;
  for (const model of models) {
    try {
      validateCostLimit(model, requirements);
      accepted.push(model);
    } catch (err) {
      if (!(err instanceof ModelRoutingError)) throw err;
      firstError ??= err;
    }
  }
  return { accepted, firstError };
}

function validateCostLimitForChain(models: ModelCatalogEntry[], requirements: ModelRouteRequirements): number | null {
  if (models.length === 0) return null;
  const estimates = models.map((model) => validateCostLimit(model, requirements));
  if (estimates.some((estimate) => estimate == null)) return null;
  return Math.max(...estimates.map((estimate) => estimate ?? 0));
}

export function selectModelRoute(requirements: ModelRouteRequirements): SelectedModelRoute {
  const profile = resolveProfile(requirements);
  if (profile?.unsupportedThroughChatCompletions) {
    throw new ModelRoutingError(`Routing profile ${profile.id} is not executable through the chat-completions gateway path`);
  }

  const catalog = getCachedModelCatalog();
  const allModels = catalogWithSyntheticTestEntries([...(requirements.requestedModelChain ?? []), requirements.requestedModel]);
  const compatibleModels = allModels.filter((model) => compatible(model, profile, requirements) == null);
  if (compatibleModels.length === 0) {
    throw new ModelRoutingError(`No compatible OpenRouter model is available for ${profile?.id ?? requirements.capability ?? "the requested inference task"}`);
  }

  const manualChain = requirements.requestedModelChain?.length ? requirements.requestedModelChain : null;
  if (manualChain) {
    // A fallback chain is resilient by contract: unavailable, unknown or
    // incompatible entries are omitted rather than poisoning the entire chain.
    // Omitted entries are never sent to OpenRouter; if every entry is omitted,
    // the request fails closed. Single-model manual selection remains strict.
    const compatibleChainModels: ModelCatalogEntry[] = [];
    let omittedChainModels = 0;
    for (const modelId of manualChain) {
      const entry = allModels.find((model) => model.modelId === modelId);
      if (!entry || compatible(entry, profile, requirements) != null) {
        omittedChainModels += 1;
        continue;
      }
      if (!compatibleChainModels.some((model) => model.modelId === modelId)) compatibleChainModels.push(entry);
    }
    if (compatibleChainModels.length === 0) {
      throw new ModelRoutingError(`Requested model chain is incompatible or unsupported: ${manualChain.join(", ")}`);
    }
    const costFiltered = filterCostEnforceableModels(compatibleChainModels, requirements);
    if (requirements.maxCostMicros != null && costFiltered.accepted.length === 0) {
      throw costFiltered.firstError ?? new ModelRoutingError("No requested fallback model can satisfy the authorized cost limit");
    }
    const chainModels = costFiltered.accepted;
    const chain = chainModels.map((model) => model.modelId);
    return {
      model: chain[0]!,
      chain,
      routingMode: "manual_chain",
      capability: requirements.capability ?? null,
      routingProfile: profile?.id ?? null,
      selectionReason: omittedChainModels > 0
        ? `validated user-selected model chain; omitted ${omittedChainModels} unavailable or incompatible fallback entr${omittedChainModels === 1 ? "y" : "ies"}`
        : "validated user-selected model chain",
      catalogVersion: catalog.catalogVersion,
      catalogRefreshedAt: catalog.refreshedAt,
      estimatedCostMicros: validateCostLimitForChain(chainModels, requirements),
      compatibleModelCount: compatibleModels.length,
    };
  }

  if (requirements.requestedModel) {
    const selected = compatibleModels.find((model) => model.modelId === requirements.requestedModel);
    if (!selected) {
      throw new ModelRoutingError(`Requested model is incompatible or unsupported: ${requirements.requestedModel}`);
    }
    return {
      model: selected.modelId,
      routingMode: "manual",
      capability: requirements.capability ?? null,
      routingProfile: profile?.id ?? null,
      selectionReason: "validated user-selected model",
      catalogVersion: catalog.catalogVersion,
      catalogRefreshedAt: catalog.refreshedAt,
      estimatedCostMicros: validateCostLimit(selected, requirements),
      compatibleModelCount: compatibleModels.length,
    };
  }

  const legacyCapabilityChain = requirements.capability && !requirements.routingProfile ? chainForCapability(requirements.capability) : [];
  const ranked = rankModels(compatibleModels, profile);
  const costFiltered = filterCostEnforceableModels(ranked, requirements);
  if (requirements.maxCostMicros != null && costFiltered.accepted.length === 0) {
    throw costFiltered.firstError ?? new ModelRoutingError("No compatible model can satisfy the authorized cost limit");
  }
  const routableModels = costFiltered.accepted;
  const preferred = legacyCapabilityChain.length
    ? [...legacyCapabilityChain.filter((id) => routableModels.some((model) => model.modelId === id)), ...routableModels.map((model) => model.modelId).filter((id) => !legacyCapabilityChain.includes(id))]
    : routableModels.map((model) => model.modelId);
  const chain = preferred.filter((id, index) => preferred.indexOf(id) === index).slice(0, 4);
  if (chain.length === 0) throw new ModelRoutingError("No compatible OpenRouter model is available after cost and capability filtering");
  const selectedModel = allModels.find((model) => model.modelId === chain[0]) ?? routableModels[0]!;
  const chainModels = chain.map((modelId) => allModels.find((model) => model.modelId === modelId)).filter((model): model is ModelCatalogEntry => model != null);
  return {
    model: selectedModel.modelId,
    chain,
    routingMode: requirements.capability ? "capability" : "automatic",
    capability: requirements.capability ?? null,
    routingProfile: profile?.id ?? null,
    selectionReason: profile ? `automatic ${profile.id} profile routing` : "automatic default routing",
    catalogVersion: catalog.catalogVersion,
    catalogRefreshedAt: catalog.refreshedAt,
    estimatedCostMicros: validateCostLimitForChain(chainModels, requirements),
    compatibleModelCount: compatibleModels.length,
  };
}
