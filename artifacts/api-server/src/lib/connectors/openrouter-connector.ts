import { BaseConnector, TestResult, ExecResult, type ConnectorTestContext } from "./base";
import { complete, type ChatMessage, type ToolDefinition } from "../openrouter";
import { CHAINS, MODELS } from "../models";
import { ensureModelCatalogLoaded, getCachedModelCatalog } from "../model-catalog";

export class OpenRouterConnector extends BaseConnector {
  readonly id = "openrouter";
  readonly displayName = "OpenRouter AI";
  readonly category = "ai";
  readonly authType = "api_key" as const;
  readonly requiredCredentials = [];
  readonly actions = ["generateText", "getModels"];

  async testConnection(context?: ConnectorTestContext): Promise<TestResult> {
    const start = Date.now();
    try {
      if (!process.env["OPENROUTER_API_KEY"]) {
        return { ok: false, latencyMs: 0, message: "OPENROUTER_API_KEY not configured" };
      }
      if (context?.userId == null) {
        return { ok: false, latencyMs: 0, message: "Attributed user context is required before paid OpenRouter inference can be tested" };
      }
      const result = await complete({
        prompt: "Reply with the single word: pong",
        model: MODELS.utility,
        userId: context.userId,
        tenantId: context.tenantId ?? context.userId,
        systemInstanceId: context.systemInstanceId,
        ashSubsystem: "provider_connection_test",
        agentId: "openrouter_connector_test",
        taskClassification: "provider_connection_test",
        priority: "low",
        maxTokens: 5,
        maxCostMicros: 10_000,
        requestId: context.requestId,
      });
      const latencyMs = Date.now() - start;
      return {
        ok: true,
        latencyMs,
        message: "OpenRouter connection verified",
        details: { model: result.model, tokens: result.totalTokens },
      };
    } catch (err: unknown) {
      return { ok: false, latencyMs: Date.now() - start, message: String(err) };
    }
  }

  async execute(action: string, params: Record<string, unknown>): Promise<ExecResult> {
    if (action === "generateText") {
      try {
        const prompt = (params["prompt"] as string) ?? "";
        const systemPrompt = (params["systemPrompt"] as string) ?? undefined;
        const model = params["model"] as string | undefined;
        const userId = (params["userId"] as number) ?? undefined;
        const systemInstanceId = (params["systemInstanceId"] as number) ?? undefined;
        const priority = params["priority"] === "high" || params["priority"] === "low" ? params["priority"] : "normal";

        const result = await complete({
          prompt,
          model,
          systemPrompt,
          userId,
          systemInstanceId,
          messages: Array.isArray(params["messages"]) ? params["messages"] as ChatMessage[] : undefined,
          tools: Array.isArray(params["tools"]) ? params["tools"] as ToolDefinition[] : undefined,
          businessId: typeof params["businessId"] === "number" ? params["businessId"] : undefined,
          projectId: params["projectId"] as string | number | undefined,
          missionId: params["missionId"] as string | number | undefined,
          ashSubsystem: (params["ashSubsystem"] as string) ?? "provider_gateway",
          agentId: params["agentId"] as string | number | undefined,
          omegaDepartment: params["omegaDepartment"] as string | undefined,
          priority,
          capability: params["capability"] as string | undefined,
          reasoning: typeof params["reasoning"] === "object" && params["reasoning"] !== null ? params["reasoning"] as Record<string, unknown> : undefined,
          responseFormat: typeof params["responseFormat"] === "object" && params["responseFormat"] !== null ? params["responseFormat"] as Record<string, unknown> : undefined,
          maxTokens: typeof params["maxTokens"] === "number" ? params["maxTokens"] : undefined,
          temperature: typeof params["temperature"] === "number" ? params["temperature"] : undefined,
          maxContextMessages: typeof params["maxContextMessages"] === "number" ? params["maxContextMessages"] : undefined,
          maxContextChars: typeof params["maxContextChars"] === "number" ? params["maxContextChars"] : undefined,
        });
        return {
          ok: true,
          data: {
            text: result.content,
            tokens: result.totalTokens,
            model: result.model,
            requestId: result.requestId,
            costSource: result.costSource,
            actualCost: result.actualCost,
            ...(result.toolCalls?.length ? { toolCalls: result.toolCalls } : {}),
          },
        };
      } catch (err: unknown) {
        return { ok: false, error: String(err) };
      }
    }
    if (action === "getModels") {
      const chains = Object.fromEntries(Object.entries(CHAINS).map(([name, chain]) => [name, [...chain]]));
      await ensureModelCatalogLoaded();
      const catalog = getCachedModelCatalog();
      return {
        ok: true,
        data: {
          models: catalog.models,
          canonicalModels: Object.values(MODELS),
          chains,
          count: catalog.models.length,
          catalogVersion: catalog.catalogVersion,
          catalogRefreshedAt: catalog.refreshedAt,
          source: catalog.source,
          message: "Centralized OpenRouter model catalog",
        },
      };
    }
    return { ok: false, error: `Unknown action: ${action}` };
  }
}
