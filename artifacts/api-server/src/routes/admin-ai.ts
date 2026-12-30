import { Router, type IRouter, type Request, type Response } from "express";
import { serialize } from "../lib/serialize";
import { desc, eq, sql } from "drizzle-orm";
import { db, openrouterUsageTable } from "@workspace/db";
import { complete } from "../lib/openrouter";
import { ensureModelCatalogLoaded, getCachedModelCatalog } from "../lib/model-catalog";
import { MODELS } from "../lib/models";
import { requireAdmin } from "../lib/auth";

const router: IRouter = Router();

function providerName(modelId: string): string {
  const provider = modelId.split("/")[0] ?? "unknown";
  const names: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", google: "Google", deepseek: "DeepSeek", perplexity: "Perplexity", deepgram: "Deepgram" };
  return names[provider] ?? provider;
}

function microsPerMillionToDollarsPer1k(value: number | null): number | null {
  return value == null ? null : value / 1_000_000_000;
}

function supportedModels() {
  return getCachedModelCatalog().models
    .filter((model) => model.availability !== "unavailable" && model.approvedCategories.includes("chat-completions"))
    .map((model) => ({
      id: model.modelId,
      name: model.displayName ?? model.modelId,
      provider: providerName(model.modelId),
      context: model.contextTokens,
      promptCostPer1k: microsPerMillionToDollarsPer1k(model.promptCostMicrosPerMillion),
      completionCostPer1k: microsPerMillionToDollarsPer1k(model.completionCostMicrosPerMillion),
      costPer1k: microsPerMillionToDollarsPer1k(model.promptCostMicrosPerMillion),
      availability: model.availability,
      source: model.source,
    }));
}

// GET /api/ai/openrouter/models
router.get("/ai/openrouter/models", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;
  await ensureModelCatalogLoaded();
  res.json({ models: supportedModels() });
});

const ADMIN_MODEL_TEST_MAX_TOKENS = 5;
const ADMIN_MODEL_TEST_MAX_COST_MICROS = 10_000;

// POST /api/ai/openrouter/test-connection
async function testOpenRouterConnection(req: Request, res: Response): Promise<void> {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    res.json({ connected: false, error: "OPENROUTER_API_KEY not set" });
    return;
  }

  try {
    const start = Date.now();
    const result = await complete({
      prompt: "Reply with: OK",
      model: MODELS.utility,
      userId: caller.id,
      tenantId: caller.id,
      ashSubsystem: "admin_ai_diagnostics",
      agentId: "openrouter_connection_test",
      taskClassification: "admin_model_test",
      maxTokens: ADMIN_MODEL_TEST_MAX_TOKENS,
      maxCostMicros: ADMIN_MODEL_TEST_MAX_COST_MICROS,
    });
    res.json({
      connected: true,
      model: result.model,
      latencyMs: Date.now() - start,
      totalTokens: result.totalTokens,
    });
  } catch (err) {
    res.json({ connected: false, error: err instanceof Error ? err.message : String(err) });
  }
}
router.post("/ai/openrouter/test-connection", testOpenRouterConnection);

// POST /api/ai/openrouter/send-test-prompt
router.post("/ai/openrouter/send-test-prompt", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  const { prompt, model, systemPrompt } = req.body as {
    prompt?: string;
    model?: string;
    systemPrompt?: string;
  };

  if (!prompt?.trim()) {
    res.status(400).json({ error: "prompt is required" });
    return;
  }

  try {
    const start = Date.now();
    const result = await complete({
      prompt,
      model: model ?? MODELS.utility,
      systemPrompt: systemPrompt ?? undefined,
      userId: caller.id,
      tenantId: caller.id,
      ashSubsystem: "admin_ai_diagnostics",
      agentId: "openrouter_manual_test_prompt",
      taskClassification: "admin_model_test",
    });
    res.json({
      content: result.content,
      model: result.model,
      usage: {
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        total: result.totalTokens,
      },
      responseTimeMs: Date.now() - start,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "OpenRouter request failed";
    res.status(400).json({ error: message });
  }
});

// POST /api/ai/openrouter/test-model
router.post("/ai/openrouter/test-model", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  const { model } = req.body as { model?: string };
  if (!model) {
    res.status(400).json({ error: "model is required" });
    return;
  }

  try {
    const start = Date.now();
    const result = await complete({
      prompt: "Reply with: OK",
      model,
      userId: caller.id,
      tenantId: caller.id,
      ashSubsystem: "admin_ai_diagnostics",
      agentId: "openrouter_single_model_test",
      taskClassification: "admin_model_test",
      maxTokens: ADMIN_MODEL_TEST_MAX_TOKENS,
      maxCostMicros: ADMIN_MODEL_TEST_MAX_COST_MICROS,
    });
    res.json({
      model: result.model,
      success: true,
      latencyMs: Date.now() - start,
      totalTokens: result.totalTokens,
      content: result.content,
    });
  } catch (err) {
    res.json({
      model,
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// GET /api/ai/openrouter/usage
router.get("/ai/openrouter/usage", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  const rows = await db
    .select()
    .from(openrouterUsageTable)
    .orderBy(desc(openrouterUsageTable.createdAt))
    .limit(200);
  res.json({ rows: serialize(rows) });
});

// GET /api/ai/testing/request-history
router.get("/ai/testing/request-history", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  const rows = await db
    .select()
    .from(openrouterUsageTable)
    .where(eq(openrouterUsageTable.success, "true"))
    .orderBy(desc(openrouterUsageTable.createdAt))
    .limit(100);
  res.json({ rows: serialize(rows) });
});

// GET /api/ai/testing/error-history
router.get("/ai/testing/error-history", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  const rows = await db
    .select()
    .from(openrouterUsageTable)
    .where(eq(openrouterUsageTable.success, "false"))
    .orderBy(desc(openrouterUsageTable.createdAt))
    .limit(100);
  res.json({ rows: serialize(rows) });
});

// DELETE /api/ai/testing/clear-usage-stats
router.delete("/ai/testing/clear-usage-stats", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  await db.delete(openrouterUsageTable);
  res.json({ cleared: true });
});

// DELETE /api/ai/testing/clear-errors
router.delete("/ai/testing/clear-errors", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  await db
    .delete(openrouterUsageTable)
    .where(eq(openrouterUsageTable.success, "false"));
  res.json({ cleared: true });
});

// POST /api/ai/testing/test-all-models
router.post("/ai/testing/test-all-models", async (req, res): Promise<void> => {
  const caller = await requireAdmin(req, res);
  if (!caller) return;

  await ensureModelCatalogLoaded();
  const canonicalIds = [...new Set([MODELS.flagship, MODELS.reasoning, MODELS.swift, MODELS.utility, MODELS.research, MODELS.researchLite])];
  const availableIds = new Set(supportedModels().map((model) => model.id));
  const testModels = canonicalIds.filter((id) => availableIds.has(id));
  const results = [];
  for (const modelId of testModels) {
    const start = Date.now();
    try {
      const r = await complete({
        prompt: "Reply with: OK",
        model: modelId,
        userId: caller.id,
        tenantId: caller.id,
        ashSubsystem: "admin_ai_diagnostics",
        agentId: "openrouter_canonical_model_test",
        taskClassification: "admin_model_test",
        maxTokens: ADMIN_MODEL_TEST_MAX_TOKENS,
        maxCostMicros: ADMIN_MODEL_TEST_MAX_COST_MICROS,
      });
      results.push({ model: modelId, success: true, latencyMs: Date.now() - start, content: r.content });
    } catch (err) {
      results.push({ model: modelId, success: false, latencyMs: Date.now() - start, error: err instanceof Error ? err.message : String(err) });
    }
  }

  res.json({
    scope: "canonical_models_only",
    results,
  });
});

export default router;
