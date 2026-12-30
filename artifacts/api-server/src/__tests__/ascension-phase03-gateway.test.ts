import { describe, it, expect, afterEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  brainResultEnvelopeSchema,
  brainTaskEnvelopeSchema,
  unifiedInferenceRequestSchema,
  COGNITIVE_CONTRACT_VERSION,
  type CognitiveTelemetryEvent,
} from "../lib/cognitive-foundation/contracts";
import { assertTaskAuthority, BrainAuthorityError, invokeBrain, type BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";
import { recordInferenceRequest, runWithInferenceBudget } from "../lib/cognitive-foundation/inference-budget";
import { MODEL_ROUTING_PROFILES, ROUTING_PROFILE_IDS, buildStaticModelCatalog, setCachedModelCatalogForTests, resetModelCatalogForTests, catalogFromOpenRouterResponse, refreshOpenRouterModelCatalog, openRouterCatalogRefreshEnabled, persistedCatalogReloadDue } from "../lib/model-catalog";
import { ModelRoutingError, selectModelRoute } from "../lib/model-router";
import { MODELS } from "../lib/models";

const authority = {
  permissions: ["brain:test"],
  approvalIds: [],
  externalSideEffectsAllowed: false,
  destructiveActionsAllowed: false,
  financialActionsAllowed: false,
  productionActionsAllowed: false,
};

const context = {
  traceId: "trace-000001",
  requestId: "request-000001",
  userId: 7,
  tenantId: "tenant-7",
  actorType: "test" as const,
};

afterEach(() => {
  resetModelCatalogForTests();
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("ASCENSION shared cognitive contracts", () => {
  it("parses governed task, inference and result envelopes", () => {
    const task = brainTaskEnvelopeSchema.parse({
      taskId: "task-000001",
      tenantId: "tenant-7",
      userId: 7,
      assignedBrainId: "executive-brain",
      objective: "Evaluate a controlled business mission",
      authority,
    });
    expect(task.contractVersion).toBe(COGNITIVE_CONTRACT_VERSION);
    expect(task.priority).toBe("normal");

    const inference = unifiedInferenceRequestSchema.parse({
      context,
      brainId: "executive-brain",
      taskClassification: "executive_reasoning",
      routingProfile: "executive_reasoning",
      inputText: "Assess the controlled mission",
      authority,
    });
    expect(inference.dataSensitivity).toBe("internal");
    expect(inference.inputModalities).toEqual(["text"]);
    expect(() => unifiedInferenceRequestSchema.parse({ context, taskClassification: "test", authority })).toThrow(/inputText|inputMessage/);

    const result = brainResultEnvelopeSchema.parse({
      taskId: task.taskId,
      brainId: "executive-brain",
      status: "completed",
      findings: ["controlled finding"],
    });
    expect(result.confidence).toBe("unknown");
    expect(result.resourceUsage.inferenceRequestIds).toEqual([]);
  });

  it("rejects self-granted sensitive authority during invocation", () => {
    expect(() => assertTaskAuthority({ ...authority, permissions: [] }, { permission: "brain:test" })).toThrow(BrainAuthorityError);
    expect(() => assertTaskAuthority(authority, { externalSideEffects: true })).toThrow("External side effects require explicit authority");
    expect(() => assertTaskAuthority(authority, { financial: true })).toThrow("Financial actions require explicit authority");
  });

  it("validates trusted tenant/user scope before invoking a brain", async () => {
    const brain: BrainImplementation<Record<string, never>, { ok: boolean }> = {
      definition: {
        name: "test-brain",
        displayName: "Test Brain",
        purpose: "controlled contract test",
        responsibilities: [],
        status: "active",
        version: "0.1.0",
        owner: "platform",
        priority: "low",
        confidence: "low",
        inputs: [],
        outputs: [],
        dependencies: [],
        capabilities: [],
        extensionPoints: [],
      },
      memoryPolicy: { readScopes: [], writeScopes: [], crossBusinessAccess: "deny" },
      execute: async () => ({ ok: true }),
    };
    const task = brainTaskEnvelopeSchema.parse({
      taskId: "task-scope-1",
      tenantId: "tenant-7",
      userId: 7,
      assignedBrainId: "test-brain",
      objective: "scope validation",
      authority,
    });
    const untrusted = await invokeBrain(brain, {}, { task });
    expect(untrusted.status).toBe("failed");
    expect(untrusted.error?.message).toContain("trusted user and tenant");

    const result = await invokeBrain(brain, {}, { task, trustedTenantId: "other-tenant", trustedUserId: 7 });
    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("brain_authority_denied");

    const mismatched = brainTaskEnvelopeSchema.parse({ ...task, assignedBrainId: "different-brain" });
    const mismatchResult = await invokeBrain(brain, {}, { task: mismatched, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(mismatchResult.status).toBe("failed");
    expect(mismatchResult.error?.message).toContain("not test-brain");

    const permissionedBrain = { ...brain, authorityRequirements: { permission: "brain:test" } };
    const events: CognitiveTelemetryEvent[] = [];
    const allowed = await invokeBrain(permissionedBrain, {}, {
      task,
      trustedTenantId: "tenant-7",
      trustedUserId: 7,
      emitTelemetry: (event) => { events.push(event); },
    });
    expect(allowed.status).toBe("completed");
    expect(events.map((event) => event.eventType)).toEqual(["brain_task_received", "brain_task_completed"]);
    expect(events[0]).toMatchObject({
      brainId: "test-brain",
      context: { tenantId: "tenant-7", userId: 7, requestId: task.taskId },
    });
    const deniedTask = brainTaskEnvelopeSchema.parse({ ...task, authority: { ...authority, permissions: [] } });
    const denied = await invokeBrain(permissionedBrain, {}, { task: deniedTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(denied.status).toBe("failed");
    expect(denied.error?.code).toBe("brain_authority_denied");

    const unverifiedSystemScope = await invokeBrain(permissionedBrain, {}, { task, systemScope: true });
    expect(unverifiedSystemScope.status).toBe("failed");
    expect(unverifiedSystemScope.error?.message).toContain("unverified user scope");
    const verifiedSystemScope = await invokeBrain(permissionedBrain, {}, { task, systemScope: true, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(verifiedSystemScope.status).toBe("completed");

    const specializedBrain = {
      ...permissionedBrain,
      supportedTaskClassifications: ["supported-task"],
      resourceLimits: { maxCostMicros: 100 },
    };
    const unsupportedTask = brainTaskEnvelopeSchema.parse({ ...task, taskClassification: "unsupported-task" });
    const unsupported = await invokeBrain(specializedBrain, {}, { task: unsupportedTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(unsupported.status).toBe("failed");
    expect(unsupported.error?.message).toContain("not supported");
    const missingClassificationTask = brainTaskEnvelopeSchema.parse({ ...task });
    const missingClassification = await invokeBrain(specializedBrain, {}, { task: missingClassificationTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(missingClassification.status).toBe("failed");
    expect(missingClassification.error?.message).toContain("classification is required");

    const missingBudgetTask = brainTaskEnvelopeSchema.parse({ ...task, taskClassification: "supported-task" });
    const missingBudget = await invokeBrain(specializedBrain, {}, { task: missingBudgetTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(missingBudget.status).toBe("failed");
    expect(missingBudget.error?.message).toContain("resource limit");

    const inferenceLimitedBrain: BrainImplementation<Record<string, never>, { ok: boolean }> = {
      ...permissionedBrain,
      resourceLimits: { maxInferenceRequests: 1 },
      execute: async () => {
        recordInferenceRequest();
        recordInferenceRequest();
        return { ok: true };
      },
    };
    const inferenceLimited = await invokeBrain(inferenceLimitedBrain, {}, { task, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(inferenceLimited.status).toBe("failed");
    expect(inferenceLimited.error?.message).toContain("Inference request budget exceeded");

    await expect(runWithInferenceBudget(1, undefined, async () => {
      await runWithInferenceBudget(5, undefined, async () => {
        recordInferenceRequest();
        recordInferenceRequest();
      });
    })).rejects.toThrow(/Inference request budget exceeded/);

    const costLimitedBrain: BrainImplementation<Record<string, never>, { ok: boolean }> = {
      ...permissionedBrain,
      resourceLimits: { maxCostMicros: 100, maxInferenceRequests: 10 },
      execute: async () => {
        recordInferenceRequest(60);
        recordInferenceRequest(50);
        return { ok: true };
      },
    };
    const costTask = brainTaskEnvelopeSchema.parse({ ...task, authority: { ...authority, maxCostMicros: 100 } });
    const costLimited = await invokeBrain(costLimitedBrain, {}, { task: costTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(costLimited.status).toBe("failed");
    expect(costLimited.error?.message).toContain("Inference cost budget exceeded");

    const unknownCostBrain: BrainImplementation<Record<string, never>, { ok: boolean }> = {
      ...costLimitedBrain,
      execute: async () => {
        recordInferenceRequest();
        return { ok: true };
      },
    };
    const unknownCost = await invokeBrain(unknownCostBrain, {}, { task: costTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(unknownCost.status).toBe("failed");
    expect(unknownCost.error?.message).toContain("cannot be estimated");

    const tighterAuthorityTask = brainTaskEnvelopeSchema.parse({ ...task, authority: { ...authority, maxCostMicros: 70 } });
    const tighterAuthority = await invokeBrain(costLimitedBrain, {}, { task: tighterAuthorityTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(tighterAuthority.status).toBe("failed");
    expect(tighterAuthority.error?.message).toContain("Inference cost budget exceeded: maximum 70 micros");

    const authorityOnlyBudgetBrain: BrainImplementation<Record<string, never>, { ok: boolean }> = {
      ...permissionedBrain,
      resourceLimits: { maxInferenceRequests: 10 },
      execute: async () => {
        recordInferenceRequest(60);
        recordInferenceRequest(50);
        return { ok: true };
      },
    };
    const authorityOnlyBudget = await invokeBrain(authorityOnlyBudgetBrain, {}, { task: costTask, trustedTenantId: "tenant-7", trustedUserId: 7 });
    expect(authorityOnlyBudget.status).toBe("failed");
    expect(authorityOnlyBudget.error?.message).toContain("Inference cost budget exceeded");

    await runWithInferenceBudget(undefined, 100, async () => {
      expect(() => recordInferenceRequest(150)).toThrow(/Inference cost budget exceeded/);
      recordInferenceRequest(60);
    });
  });
});

describe("ASCENSION centralized model catalog and routing", () => {
  it("defines all sixteen required routing profiles", () => {
    expect(ROUTING_PROFILE_IDS).toHaveLength(16);
    for (const id of ROUTING_PROFILE_IDS) {
      expect(MODEL_ROUTING_PROFILES[id].id).toBe(id);
      expect(MODEL_ROUTING_PROFILES[id].description.length).toBeGreaterThan(10);
    }
  });

  it("keeps conservative pricing and context metadata in the static canonical fallback catalog", () => {
    const catalog = buildStaticModelCatalog();
    for (const modelId of [MODELS.flagship, MODELS.reasoning, MODELS.swift, MODELS.utility, MODELS.research, MODELS.researchLite]) {
      const entry = catalog.models.find((model) => model.modelId === modelId);
      expect(entry, modelId).toBeDefined();
      expect(entry?.promptCostMicrosPerMillion, modelId).toBeGreaterThan(0);
      expect(entry?.completionCostMicrosPerMillion, modelId).toBeGreaterThan(0);
      expect(entry?.contextTokens, modelId).toBeGreaterThan(0);
      expect(entry?.maxOutputTokens, modelId).toBeGreaterThan(0);
    }
    expect(catalog.models.find((model) => model.modelId === MODELS.flagship)?.supportsReasoning).toBe(true);
    expect(catalog.models.find((model) => model.modelId === MODELS.swift)?.supportsReasoning).toBe(false);
  });

  it("routes a compatible automatic software-engineering request through a validated chain", () => {
    const route = selectModelRoute({
      routingProfile: "software_engineering",
      inputModalities: ["text"],
      outputModalities: ["text"],
      requiresTools: true,
      requiresReasoning: true,
      contextChars: 4_000,
    });
    expect(route.routingProfile).toBe("software_engineering");
    expect(route.model).toBe(MODELS.flagship);
    expect(route.chain?.[0]).toBe(MODELS.flagship);
    expect(route.compatibleModelCount).toBeGreaterThan(0);
    expect(route.catalogVersion).toBe("ascension.model-catalog.v1");
  });

  it("rejects incompatible manual models instead of silently overriding them", () => {
    expect(() => selectModelRoute({
      routingProfile: "vision_interface_interpretation",
      inputModalities: ["text"],
      outputModalities: ["text", "image"],
      requestedModel: MODELS.utility,
    })).toThrow(ModelRoutingError);
  });

  it("omits unavailable fallback entries instead of poisoning a validated manual chain", () => {
    const catalog = buildStaticModelCatalog();
    setCachedModelCatalogForTests({
      ...catalog,
      models: catalog.models.map((model) => model.modelId === MODELS.flagship ? { ...model, availability: "unavailable" as const } : model),
    });
    const route = selectModelRoute({
      routingProfile: "executive_reasoning",
      requestedModelChain: [MODELS.flagship, MODELS.reasoning],
    });
    expect(route.model).toBe(MODELS.reasoning);
    expect(route.chain).toEqual([MODELS.reasoning]);
    expect(route.selectionReason).toContain("omitted 1");
  });

  it("filters unaffordable or unpriced automatic fallbacks instead of rejecting affordable models", () => {
    const catalog = buildStaticModelCatalog();
    const cheap = catalog.models.find((model) => model.modelId === MODELS.utility)!;
    const expensive = catalog.models.find((model) => model.modelId === MODELS.swift)!;
    const unpriced = catalog.models.find((model) => model.modelId === MODELS.reasoning)!;
    setCachedModelCatalogForTests({
      ...catalog,
      models: [
        { ...cheap, promptCostMicrosPerMillion: 100_000, completionCostMicrosPerMillion: 100_000, availability: "available" as const },
        { ...expensive, promptCostMicrosPerMillion: 1_000_000, completionCostMicrosPerMillion: 1_000_000, availability: "available" as const },
        { ...unpriced, availability: "available" as const },
      ],
    });
    const pricedChainCatalog = {
      ...catalog,
      models: [
        { ...cheap, promptCostMicrosPerMillion: 100_000, completionCostMicrosPerMillion: 100_000, availability: "available" as const },
        { ...expensive, promptCostMicrosPerMillion: 1_000_000, completionCostMicrosPerMillion: 1_000_000, availability: "available" as const },
      ],
    };
    setCachedModelCatalogForTests(pricedChainCatalog);
    const uncapped = selectModelRoute({
      routingProfile: "low_cost_routine_execution",
      contextChars: 8_000,
    });
    expect(uncapped.estimatedCostMicros).toBe(3_000);
    setCachedModelCatalogForTests({
      ...catalog,
      models: [
        { ...cheap, promptCostMicrosPerMillion: 100_000, completionCostMicrosPerMillion: 100_000, availability: "available" as const },
        { ...expensive, promptCostMicrosPerMillion: 1_000_000, completionCostMicrosPerMillion: 1_000_000, availability: "available" as const },
        { ...unpriced, availability: "available" as const },
      ],
    });
    const route = selectModelRoute({
      routingProfile: "low_cost_routine_execution",
      maxCostMicros: 1_000,
      contextChars: 8_000,
    });
    expect(route.model).toBe(MODELS.utility);
    expect(route.chain).toEqual([MODELS.utility]);
    expect(route.estimatedCostMicros).toBe(300);
  });

  it("enforces profile-level reasoning requirements", () => {
    expect(() => selectModelRoute({
      routingProfile: "executive_reasoning",
      requestedModel: MODELS.swift,
    })).toThrow(/reasoning unsupported|incompatible/);
    const route = selectModelRoute({ routingProfile: "executive_reasoning" });
    expect(route.chain).not.toContain(MODELS.swift);
  });

  it("does not admit controlled synthetic test models outside NODE_ENV=test", () => {
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      expect(() => selectModelRoute({ requestedModel: "test/dev-only-model" })).toThrow(/incompatible or unsupported|No compatible OpenRouter model/);
    } finally {
      process.env.NODE_ENV = nodeEnv;
    }
  });

  it("fails closed for explicit long-context routing when catalog context length is unverified", () => {
    const catalog = buildStaticModelCatalog();
    setCachedModelCatalogForTests({
      ...catalog,
      models: catalog.models.map((model) => ({ ...model, contextTokens: null })),
    });
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => selectModelRoute({
        routingProfile: "long_context_processing",
        contextChars: 80_000,
      })).toThrow(/No compatible|context length unverified/);
    } finally {
      process.env.NODE_ENV = nodeEnv;
    }
  });

  it("rejects models whose verified output limit cannot satisfy the requested output", () => {
    expect(() => selectModelRoute({
      requestedModel: MODELS.utility,
      maxOutputTokens: 20_000,
    })).toThrow(/output length insufficient|incompatible or unsupported/);
    const route = selectModelRoute({ requestedModel: MODELS.utility, maxOutputTokens: 16_384 });
    expect(route.model).toBe(MODELS.utility);
  });

  it("fails closed for restricted data when no approved model route exists", () => {
    expect(() => selectModelRoute({
      routingProfile: "executive_reasoning",
      dataSensitivity: "restricted",
    })).toThrow(/restricted data|No compatible/);
  });

  it("fails closed for confidential data when no approved model route exists", () => {
    expect(() => selectModelRoute({
      routingProfile: "executive_reasoning",
      dataSensitivity: "confidential",
    })).toThrow(/confidential data|No compatible/);
  });

  it("fails closed for chat-execution of modalities reserved for separate governed paths", () => {
    expect(() => selectModelRoute({ routingProfile: "embedding_generation" })).toThrow(/not executable/);
    expect(() => selectModelRoute({ routingProfile: "speech_audio" })).toThrow(/not executable/);
  });

  it("enforces maximum estimated cost with integer micros", () => {
    const catalog = buildStaticModelCatalog();
    setCachedModelCatalogForTests({
      ...catalog,
      models: catalog.models.map((model) => model.modelId === MODELS.utility
        ? { ...model, promptCostMicrosPerMillion: 1_000_000, completionCostMicrosPerMillion: 1_000_000 }
        : model),
    });
    expect(() => selectModelRoute({
      routingProfile: "fast_classification",
      requestedModel: MODELS.utility,
      maxCostMicros: 1,
      contextChars: 40_000,
      maxOutputTokens: 1_000,
    })).toThrow(/exceeds authorized maximum/);
    setCachedModelCatalogForTests({
      ...catalog,
      models: catalog.models.map((model) => model.modelId === MODELS.utility
        ? { ...model, promptCostMicrosPerMillion: null, completionCostMicrosPerMillion: null }
        : model),
    });
    expect(() => selectModelRoute({
      routingProfile: "fast_classification",
      requestedModel: MODELS.utility,
      maxCostMicros: 1_000,
    })).toThrow(/pricing is unavailable|budget enforcement/);
  });

  it("filters over-cap fallback models out of a manual chain", () => {
    const catalog = buildStaticModelCatalog();
    setCachedModelCatalogForTests({
      ...catalog,
      models: catalog.models.map((model) => {
        if (model.modelId === MODELS.utility) return { ...model, promptCostMicrosPerMillion: 0, completionCostMicrosPerMillion: 0 };
        if (model.modelId === MODELS.swift) return { ...model, promptCostMicrosPerMillion: 1_000_000, completionCostMicrosPerMillion: 1_000_000 };
        return model;
      }),
    });
    const route = selectModelRoute({
      routingProfile: "fast_classification",
      requestedModelChain: [MODELS.utility, MODELS.swift],
      maxCostMicros: 1,
      contextChars: 40_000,
      maxOutputTokens: 1_000,
    });
    expect(route.model).toBe(MODELS.utility);
    expect(route.chain).toEqual([MODELS.utility]);
  });

  it("live catalog refresh replaces static chat availability while preserving configured media fallback entries", async () => {
    const priorKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-catalog-key";
    try {
      const payload = {
        data: [{
          id: "live/model",
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
          pricing: { prompt: "0", completion: "0" },
        }],
      };
      const seenInit: unknown[] = [];
      const catalog = await refreshOpenRouterModelCatalog({
        persist: false,
        fetchImpl: async (_url, init) => {
          seenInit.push(init);
          return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }) as Response;
        },
      });
      expect((seenInit[0] as RequestInit | undefined)?.headers).toBeUndefined();
      expect(catalog.source).toBe("mixed");
      expect(catalog.models.map((model) => model.modelId)).toContain("live/model");
      expect(catalog.models.filter((model) => model.source === "static-fallback").length).toBeGreaterThan(0);
    } finally {
      if (priorKey == null) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = priorKey;
    }
  });

  it("requires explicit enablement plus configured inference credentials for scheduled catalog refresh", () => {
    expect(openRouterCatalogRefreshEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(openRouterCatalogRefreshEnabled({ OPENROUTER_CATALOG_REFRESH_ENABLED: "true" } as NodeJS.ProcessEnv)).toBe(false);
    expect(openRouterCatalogRefreshEnabled({ OPENROUTER_API_KEY: "configured" } as NodeJS.ProcessEnv)).toBe(false);
    expect(openRouterCatalogRefreshEnabled({ OPENROUTER_CATALOG_REFRESH_ENABLED: "true", OPENROUTER_API_KEY: "configured" } as NodeJS.ProcessEnv)).toBe(true);
  });

  it("reloads persisted catalog metadata after its bounded reader TTL", () => {
    const now = 1_800_000;
    expect(persistedCatalogReloadDue(now, now)).toBe(false);
    expect(persistedCatalogReloadDue(now - 299_999, now)).toBe(false);
    expect(persistedCatalogReloadDue(now - 300_000, now)).toBe(true);
    expect(persistedCatalogReloadDue(0, now)).toBe(true);
  });

  it("parses live OpenRouter catalog metadata without credentials", () => {
    const catalog = catalogFromOpenRouterResponse({
      data: [{
        id: "example/model",
        name: "Example",
        context_length: 128000,
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        top_provider: { context_length: 128000, max_completion_tokens: 4096 },
        pricing: { prompt: "0.00000015", completion: "1e-6" },
        supported_parameters: ["tools", "response_format", "reasoning"],
      }],
    });
    const entry = catalog.models[0]!;
    expect(entry.modelId).toBe("example/model");
    expect(entry.inputModalities).toEqual(["text", "image"]);
    expect(entry.supportsTools).toBe(true);
    expect(entry.promptCostMicrosPerMillion).toBe(150_000);
    expect(entry.completionCostMicrosPerMillion).toBe(1_000_000);
  });
});

describe("OpenRouter exclusivity architecture guardrails", () => {
  it("api-server has no direct OpenAI integration dependency or TypeScript project reference", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    const tsconfig = readFileSync(join(__dirname, "..", "..", "tsconfig.json"), "utf8");
    const rootTsconfig = readFileSync(join(__dirname, "..", "..", "..", "..", "tsconfig.json"), "utf8");
    expect(pkg.dependencies?.["@workspace/integrations-openai-ai-server"]).toBeUndefined();
    expect(tsconfig).not.toContain("integrations-openai-ai-server");
    expect(rootTsconfig).not.toContain("integrations-openai-ai-server");
  });

  it("server source does not initialize alternative inference SDKs or direct inference endpoints", () => {
    const offenders = sourceFiles(join(__dirname, "..")).filter((file) => {
      const source = readFileSync(file, "utf8");
      if (/from\s+["'](?:openai|@anthropic-ai\/sdk|@google\/genai)["']/.test(source)) return true;
      if (/fetch\s*\([\s\S]{0,160}(?:api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com)/.test(source)) return true;
      return false;
    });
    expect(offenders).toEqual([]);
  });

  it("keeps canonical OpenRouter model identifiers centralized in models.ts", () => {
    const offenders = sourceFiles(join(__dirname, "..")).filter((file) => {
      const normalized = file.replace(/\\/g, "/");
      if (normalized.endsWith("lib/models.ts")) return false;
      const source = readFileSync(file, "utf8");
      return /["'](?:openai\/gpt-4o|openai\/gpt-4o-mini|anthropic\/claude-opus-5\.5|anthropic\/claude-sonnet-5\.5|perplexity\/sonar|openai\/whisper-large-v3|deepgram\/aura-2|openai\/gpt-image-2)/.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it("exposes the catalog, routing metadata and authority fields in the frontend API contract", () => {
    const spec = readFileSync(join(__dirname, "..", "..", "..", "..", "lib", "api-spec", "openapi.yaml"), "utf8");
    expect(spec).toContain("/openrouter/model-catalog:");
    for (const field of ["tenantId", "traceId", "brainId", "specialistRoleId", "taskClassification", "routingProfile", "dataSensitivity", "maxCostMicros", "deadlineAt", "outputSchemaReference"]) {
      expect(spec).toContain(`${field}:`);
    }
    for (const profile of ROUTING_PROFILE_IDS) expect(spec).toContain(profile);
  });

  it("only the centralized OpenRouter chat and media gateways call inference execution endpoints", () => {
    const offenders = sourceFiles(join(__dirname, "..")).filter((file) => {
      const source = readFileSync(file, "utf8");
      if (!/(chat\/completions|audio\/transcriptions|audio\/speech|images\/generations|api\.elevenlabs\.io\/v1\/(sound-generation|text-to-speech)|api\.heygen\.com\/v2\/video\/generate|api\.dev\.runwayml\.com\/v1\/text_to_video)/.test(source)) return false;
      const normalized = file.replace(/\\/g, "/");
      return !normalized.endsWith("lib/openrouter.ts") && !normalized.endsWith("lib/openrouter-media.ts") && !normalized.endsWith("lib/models.ts");
    });
    expect(offenders).toEqual([]);
  });
});
