import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { businessesTable, computeCreditAccountsTable, computeUsageRecordsTable, creditTransactionsTable, db, openrouterUsageTable, usersTable } from "@workspace/db";
import { complete, completeStructured, completeUnifiedInference, getOpenRouterQueueStats, resetOpenRouterCircuitForTests, streamCompletion } from "../lib/openrouter";
import { OpenRouterConnector } from "../lib/connectors/openrouter-connector";
import { runWithInferenceBudget } from "../lib/cognitive-foundation/inference-budget";

const stamp = Date.now();
let userId: number;
let businessId: number;

const jsonResponse = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { "Content-Type": "application/json" },
  ...init,
});

const completionPayload = (content: string, model = "served/model", cost?: number) => ({
  id: `provider-${model}`,
  model,
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, cost: cost ?? 0.000001 },
});

function rejectWhenSignalAborts(...args: Parameters<typeof fetch>): Promise<Response> {
  const signal = args[1]?.signal;
  return new Promise<Response>((_resolve, reject) => {
    if (!signal) {
      reject(new Error("missing abort signal"));
      return;
    }
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

async function rowForRequest(requestId: string) {
  const rows = await db.select().from(openrouterUsageTable).where(eq(openrouterUsageTable.requestId, requestId));
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function waitForQueuedInference(count: number): Promise<void> {
  await vi.waitFor(() => expect(getOpenRouterQueueStats().queuedInference).toBeGreaterThanOrEqual(count));
}

beforeAll(async () => {
  process.env.OPENROUTER_API_KEY ??= "test-key";
  process.env.OPENROUTER_RATE_LIMIT_MAX_DELAY_MS = "1";
  const [user] = await db.insert(usersTable).values({
    email: `openrouter_infra_${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  userId = user!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId: userId,
    name: `OpenRouter Infrastructure ${stamp}`,
    businessType: "custom",
  }).returning({ id: businessesTable.id });
  businessId = business!.id;
});

afterEach(() => {
  vi.restoreAllMocks();
  resetOpenRouterCircuitForTests();
  delete process.env.OPENROUTER_MAX_CONCURRENCY;
  delete process.env.OPENROUTER_MAX_USER_CONCURRENCY;
  delete process.env.OPENROUTER_MAX_USER_QUEUED_REQUESTS;
  delete process.env.OPENROUTER_DEFAULT_TIMEOUT_MS;
});

afterAll(async () => {
  delete process.env.OPENROUTER_RATE_LIMIT_MAX_DELAY_MS;
  await db.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, userId));
  await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.userId, userId));
  await db.delete(usersTable).where(eq(usersTable.id, userId));
});

describe("centralized OpenRouter infrastructure", () => {
  it("records provider-reported actual cost, tracing, routing, and full attribution", async () => {
    const requestId = `infra-attrs-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("ok", "fallback/model", 0.00001234)));
    const result = await complete({
      prompt: "hello",
      systemPrompt: "system",
      models: ["primary/model", "fallback/model"],
      tools: [{ type: "function", function: { name: "lookup", description: "lookup", parameters: { type: "object", properties: {} } } }],
      reasoning: { effort: "medium" },
      responseFormat: { type: "json_object" },
      maxTokens: 123,
      temperature: 0.2,
      userId,
      businessId,
      projectId: "project-1",
      missionId: "mission-1",
      ashSubsystem: "test_subsystem",
      agentId: "agent-1",
      omegaDepartment: "growth",
      tenantId: "tenant-test",
      traceId: `trace-${requestId}`,
      brainId: "executive-brain",
      specialistRoleId: "omega-growth-analyst",
      taskClassification: "business_strategy",
      routingProfile: "business_strategy",
      dataSensitivity: "internal",
      maxCostMicros: 1_000_000,
      requestId,
      parentRequestId: "parent-1",
      priority: "high",
    });

    expect(result.actualCost).toBe("0.00001234");
    expect(result.costSource).toBe("actual");
    expect(result.requestId).toBe(requestId);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body["models"]).toEqual(["primary/model", "fallback/model"]);
    expect(body["reasoning"]).toEqual({ effort: "medium" });
    expect(body["response_format"]).toEqual({ type: "json_object" });
    expect(body["max_tokens"]).toBe(123);
    expect(body["temperature"]).toBe(0.2);
    expect(Array.isArray(body["tools"])).toBe(true);

    const row = await rowForRequest(requestId);
    expect(row.userId).toBe(userId);
    expect(row.businessId).toBe(businessId);
    expect(row.projectId).toBe("project-1");
    expect(row.missionId).toBe("mission-1");
    expect(row.ashSubsystem).toBe("test_subsystem");
    expect(row.agentId).toBe("agent-1");
    expect(row.omegaDepartment).toBe("growth");
    expect(row.tenantId).toBe("tenant-test");
    expect(row.traceId).toBe(`trace-${requestId}`);
    expect(row.brainId).toBe("executive-brain");
    expect(row.specialistRoleId).toBe("omega-growth-analyst");
    expect(row.taskClassification).toBe("business_strategy");
    expect(row.routingProfile).toBe("business_strategy");
    expect(row.dataSensitivity).toBe("internal");
    expect(row.maxCostMicros).toBe(1_000_000);
    expect(row.estimatedCostMicros).toBe(0);
    expect(row.catalogVersion).toBe("ascension.model-catalog.v1");
    expect(row.selectionReason).toContain("user-selected");
    expect(row.parentRequestId).toBe("parent-1");
    expect(row.providerRequestId).toBe("provider-fallback/model");
    expect(row.routingMode).toBe("manual_chain");
    expect(row.priority).toBe("high");
    expect(row.requestedModel).toBe("primary/model");
    expect(row.model).toBe("fallback/model");
    expect(row.fallbackModel).toBe("fallback/model");
    expect(row.actualCost).toBe("0.00001234");
    expect(row.costSource).toBe("actual");
    expect(Number(row.latencyMs)).toBeGreaterThanOrEqual(0);
  });

  it("does not misattribute an explicit routing profile as conversation capability", async () => {
    const requestId = `infra-profile-attribution-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("profile-routed", "anthropic/claude-opus-5.5")));
    await complete({ prompt: "profile routed", requestId, routingProfile: "executive_reasoning" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const row = await rowForRequest(requestId);
    expect(row.capability).toBeNull();
    expect(row.routingProfile).toBe("executive_reasoning");
    expect(row.routingMode).toBe("automatic");
  });

  it("does not overflow timer scheduling for far-future caller deadlines", async () => {
    const requestId = `infra-far-deadline-${stamp}`;
    let capturedSignal: AbortSignal | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (...args: Parameters<typeof fetch>) => {
      capturedSignal = args[1]?.signal ?? null;
      return jsonResponse(completionPayload("far-deadline"));
    });
    await complete({
      prompt: "far future deadline",
      requestId,
      model: "test/model",
      deadlineAt: new Date(Date.now() + 3_000_000_000).toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((capturedSignal as AbortSignal | null)?.aborted).toBe(false);
  });

  it("uses frontier conversation routing rather than the utility model for ordinary user-facing prompts", async () => {
    const requestId = `infra-default-quality-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("quality", "anthropic/claude-sonnet-5.5")));
    await complete({ prompt: "ordinary user question", requestId });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body["model"]).toBe("anthropic/claude-sonnet-5.5");
    expect(body["models"]).toEqual(["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5"]);
  });

  it("enforces the bounded output budget used for capped inference cost validation", async () => {
    const requestId = `infra-capped-output-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("capped")));
    await complete({ prompt: "capped", requestId, model: "test/model", maxCostMicros: 1_000_000 });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body["max_tokens"]).toBe(1_000);
  });

  it("bounds default output while a brain cost budget is active", async () => {
    const requestId = `infra-brain-budget-output-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload("brain-budgeted")));
    await runWithInferenceBudget(undefined, 1_000_000, async () => {
      await complete({ prompt: "brain budgeted", requestId, model: "test/model" });
    });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body["max_tokens"]).toBe(1_000);
  });

  it("executes a unified ASCENSION inference contract through the centralized gateway", async () => {
    const requestId = `unified-${stamp}`;
    const structuredContent = JSON.stringify({
      taskId: "task-unified-1",
      brainId: "executive-brain",
      status: "completed",
      findings: ["controlled execution"],
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload(structuredContent, "served/model")));
    const result = await completeUnifiedInference({
      context: {
        traceId: `trace-${requestId}`,
        requestId,
        tenantId: "tenant-unified",
        userId,
        actorType: "test",
      },
      brainId: "executive-brain",
      taskClassification: "executive_reasoning",
      routingProfile: "executive_reasoning",
      inputText: "Assess the controlled mission",
      outputModalities: ["structured"],
      outputSchemaReference: "ascension.brain_result.v1",
      dataSensitivity: "internal",
      authority: {
        permissions: [],
        approvalIds: [],
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    });

    expect(result.content).toBe(structuredContent);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body["response_format"]).toMatchObject({ type: "json_schema" });
    const row = await rowForRequest(requestId);
    expect(row.traceId).toBe(`trace-${requestId}`);
    expect(row.brainId).toBe("executive-brain");
    expect(row.routingProfile).toBe("executive_reasoning");
    expect(row.taskClassification).toBe("executive_reasoning");
  });

  it("retries provider rate limits with backoff and then succeeds", async () => {
    const requestId = `infra-rate-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(jsonResponse(completionPayload("recovered")));

    const result = await complete({ prompt: "retry", requestId, model: "openai/gpt-4o-mini" });
    expect(result.content).toBe("recovered");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const row = await rowForRequest(requestId);
    expect(row.success).toBe("true");
    expect(row.errorMessage).toBeNull();
  });

  it("does not automatically repeat uncertain provider 5xx billable operations", async () => {
    const requestId = `infra-transient-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("temporary upstream failure", { status: 503, headers: { "x-request-id": "provider-failed-1" } }))
      .mockResolvedValueOnce(jsonResponse(completionPayload("must-not-be-used")));

    await expect(complete({ prompt: "transient", requestId, model: "openai/gpt-4o-mini" })).rejects.toThrow(/OpenRouter API error 503/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const row = await rowForRequest(requestId);
    expect(row.success).toBe("false");
    expect(row.errorMessage).toContain("OpenRouter API error 503");
    expect(row.providerRequestId).toBe("provider-failed-1");
  });

  it("opens the provider circuit after consecutive uncertain failures and fails closed", async () => {
    const priorThreshold = process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
    const priorOpenMs = process.env.OPENROUTER_CIRCUIT_OPEN_MS;
    process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = "2";
    process.env.OPENROUTER_CIRCUIT_OPEN_MS = "1000";
    resetOpenRouterCircuitForTests();
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response("upstream unavailable", { status: 503 }));
      await expect(complete({ prompt: "circuit-1", requestId: `infra-circuit-1-${stamp}`, model: "test/model" })).rejects.toThrow(/503/);
      await expect(complete({ prompt: "circuit-2", requestId: `infra-circuit-2-${stamp}`, model: "test/model" })).rejects.toThrow(/503/);
      const callsBeforeCircuit = fetchSpy.mock.calls.length;
      await expect(complete({ prompt: "circuit-3", requestId: `infra-circuit-3-${stamp}`, model: "test/model" })).rejects.toThrow(/circuit breaker is open/);
      expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeCircuit);
    } finally {
      if (priorThreshold == null) delete process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
      else process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = priorThreshold;
      if (priorOpenMs == null) delete process.env.OPENROUTER_CIRCUIT_OPEN_MS;
      else process.env.OPENROUTER_CIRCUIT_OPEN_MS = priorOpenMs;
      resetOpenRouterCircuitForTests();
    }
  });

  it("does not open the provider circuit for local configuration failures", async () => {
    const priorKey = process.env.OPENROUTER_API_KEY;
    const priorThreshold = process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
    process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = "2";
    delete process.env.OPENROUTER_API_KEY;
    resetOpenRouterCircuitForTests();
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      await expect(complete({ prompt: "missing-key-1", requestId: `infra-local-circuit-1-${stamp}`, model: "test/model" })).rejects.toThrow(/OPENROUTER_API_KEY/);
      await expect(complete({ prompt: "missing-key-2", requestId: `infra-local-circuit-2-${stamp}`, model: "test/model" })).rejects.toThrow(/OPENROUTER_API_KEY/);
      expect(fetchSpy).not.toHaveBeenCalled();
      process.env.OPENROUTER_API_KEY = "test-key";
      fetchSpy.mockResolvedValueOnce(jsonResponse(completionPayload("recovered")));
      await expect(complete({ prompt: "recovered", requestId: `infra-local-circuit-3-${stamp}`, model: "test/model" })).resolves.toMatchObject({ content: "recovered" });
    } finally {
      if (priorKey == null) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = priorKey;
      if (priorThreshold == null) delete process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
      else process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = priorThreshold;
      resetOpenRouterCircuitForTests();
    }
  });

  it("counts gateway-owned provider timeouts toward the circuit breaker", async () => {
    const priorThreshold = process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
    const priorOpenMs = process.env.OPENROUTER_CIRCUIT_OPEN_MS;
    const priorDefaultTimeout = process.env.OPENROUTER_DEFAULT_TIMEOUT_MS;
    process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = "2";
    process.env.OPENROUTER_CIRCUIT_OPEN_MS = "1000";
    process.env.OPENROUTER_DEFAULT_TIMEOUT_MS = "1000";
    resetOpenRouterCircuitForTests();
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(rejectWhenSignalAborts);
      await expect(complete({ prompt: "timeout-1", requestId: `infra-timeout-circuit-1-${stamp}`, model: "test/model" })).rejects.toMatchObject({ name: "TimeoutError" });
      await expect(complete({ prompt: "timeout-2", requestId: `infra-timeout-circuit-2-${stamp}`, model: "test/model" })).rejects.toMatchObject({ name: "TimeoutError" });
      const callsBeforeCircuit = fetchSpy.mock.calls.length;
      await expect(complete({ prompt: "timeout-3", requestId: `infra-timeout-circuit-3-${stamp}`, model: "test/model" })).rejects.toThrow(/circuit breaker is open/);
      expect(fetchSpy).toHaveBeenCalledTimes(callsBeforeCircuit);
    } finally {
      if (priorThreshold == null) delete process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
      else process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = priorThreshold;
      if (priorOpenMs == null) delete process.env.OPENROUTER_CIRCUIT_OPEN_MS;
      else process.env.OPENROUTER_CIRCUIT_OPEN_MS = priorOpenMs;
      if (priorDefaultTimeout == null) delete process.env.OPENROUTER_DEFAULT_TIMEOUT_MS;
      else process.env.OPENROUTER_DEFAULT_TIMEOUT_MS = priorDefaultTimeout;
      resetOpenRouterCircuitForTests();
    }
  });

  it("does not count caller-controlled deadlines toward the provider circuit", async () => {
    const priorThreshold = process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
    const priorOpenMs = process.env.OPENROUTER_CIRCUIT_OPEN_MS;
    process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = "2";
    process.env.OPENROUTER_CIRCUIT_OPEN_MS = "1000";
    resetOpenRouterCircuitForTests();
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(rejectWhenSignalAborts);
      const deadlineAt = () => new Date(Date.now() + 250).toISOString();
      await expect(complete({ prompt: "deadline-1", requestId: `infra-deadline-circuit-1-${stamp}`, model: "test/model", deadlineAt: deadlineAt() })).rejects.toMatchObject({ name: "TimeoutError" });
      await expect(complete({ prompt: "deadline-2", requestId: `infra-deadline-circuit-2-${stamp}`, model: "test/model", deadlineAt: deadlineAt() })).rejects.toMatchObject({ name: "TimeoutError" });
      fetchSpy.mockResolvedValueOnce(jsonResponse(completionPayload("after-deadline")));
      await expect(complete({ prompt: "deadline-3", requestId: `infra-deadline-circuit-3-${stamp}`, model: "test/model" })).resolves.toMatchObject({ content: "after-deadline" });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    } finally {
      if (priorThreshold == null) delete process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD;
      else process.env.OPENROUTER_CIRCUIT_FAILURE_THRESHOLD = priorThreshold;
      if (priorOpenMs == null) delete process.env.OPENROUTER_CIRCUIT_OPEN_MS;
      else process.env.OPENROUTER_CIRCUIT_OPEN_MS = priorOpenMs;
      resetOpenRouterCircuitForTests();
    }
  });

  it("sends OpenRouter-native structured output requests and validates the result", async () => {
    const requestId = `infra-structured-${stamp}`;
    const schema = z.object({ name: z.string(), count: z.number().int() });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse(completionPayload(JSON.stringify({ name: "ash", count: 2 }))));

    const result = await completeStructured({ prompt: "extract", schemaName: "extraction", schema, requestId });
    expect(result.value).toEqual({ name: "ash", count: 2 });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as {
      response_format?: { type?: string; json_schema?: { name?: string; strict?: boolean; schema?: Record<string, unknown> } };
      models?: string[];
    };
    expect(body.response_format?.type).toBe("json_schema");
    expect(body.response_format?.json_schema?.name).toBe("extraction");
    expect(body.response_format?.json_schema?.strict).toBe(true);
    expect(body.response_format?.json_schema?.schema?.["$schema"]).toBeUndefined();
    expect(Array.isArray(body.models)).toBe(true);
    const row = await rowForRequest(requestId);
    expect(row.capability).toBe("structured_extraction");
    expect(row.routingMode).toBe("capability");
  });

  it("verifies OpenRouter connector health through non-inferential key metadata", async () => {
    const priorKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "test-key";
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(jsonResponse({ data: { label: "test-key" } }));
      const result = await new OpenRouterConnector({}).testConnection();
      expect(result.ok).toBe(true);
      expect(result.message).toContain("without inference spend");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]![0])).toBe("https://openrouter.ai/api/v1/key");
    } finally {
      if (priorKey == null) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = priorKey;
    }
  });

  it("streams full managed conversation context and records cancellation distinctly", async () => {
    const requestId = `infra-stream-cancel-${stamp}`;
    const sse = [
      `data: ${JSON.stringify({ id: "provider-stream-1", model: "stream/model", choices: [{ delta: { content: "a" } }] })}`,
      `data: ${JSON.stringify({ model: "stream/model", choices: [{ delta: { content: "b" } }] })}`,
      "data: [DONE]", "",
    ].join("\n\n");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(sse, { status: 200 }));
    const history = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? "assistant" as const : "user" as const, content: `message-${i}` }));

    for await (const _chunk of streamCompletion({
      systemPrompt: "system",
      messages: history,
      maxContextMessages: 4,
      models: ["stream/model"],
      requestId,
    })) break;

    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as { messages?: Array<{ role?: string; content?: string }> };
    expect(body.messages).toHaveLength(4);
    expect(body.messages?.[0]).toEqual({ role: "system", content: "system" });
    expect(body.messages?.[1]?.role).toBe("system");
    expect(body.messages?.[1]?.content).toContain("older conversation message");
    expect(body.messages?.at(-1)?.content).toBe("message-5");

    const row = await rowForRequest(requestId);
    expect(row.cancelled).toBe(true);
    expect(row.success).toBe("false");
    expect(row.costSource).toBe("unavailable");
    expect(row.providerRequestId).toBe("provider-stream-1");
  });

  it("enforces concurrency limits and prioritizes high-priority queued inference", async () => {
    process.env.OPENROUTER_MAX_CONCURRENCY = "1";
    process.env.OPENROUTER_MAX_USER_CONCURRENCY = "3";
    const resolvers: Array<(response: Response) => void> = [];
    const seenPrompts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content?: string }> };
      seenPrompts.push(String(body.messages.at(-1)?.content));
      return new Promise<Response>((resolve) => resolvers.push(resolve));
    });

    const first = complete({ prompt: "first", priority: "low", model: "test/model" });
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    const low = complete({ prompt: "low-queued", priority: "low", model: "test/model" });
    const high = complete({ prompt: "high-queued", priority: "high", model: "test/model" });
    await waitForQueuedInference(2);

    resolvers[0]!(jsonResponse(completionPayload("first")));
    await first;
    await vi.waitFor(() => expect(seenPrompts).toHaveLength(2));
    expect(seenPrompts[1]).toBe("high-queued");

    resolvers[1]!(jsonResponse(completionPayload("high")));
    await high;
    await vi.waitFor(() => expect(seenPrompts).toHaveLength(3));
    expect(seenPrompts[2]).toBe("low-queued");
    resolvers[2]!(jsonResponse(completionPayload("low")));
    await low;
  });

  it("cancels inference while it is still waiting in the concurrency queue", async () => {
    process.env.OPENROUTER_MAX_CONCURRENCY = "1";
    const resolvers: Array<(response: Response) => void> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => resolvers.push(resolve)));
    const first = complete({ prompt: " occupying", model: "test/model" });
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));

    const controller = new AbortController();
    const requestId = `infra-queued-abort-${stamp}`;
    const queued = complete({ prompt: "queued", model: "test/model", signal: controller.signal, requestId });
    await waitForQueuedInference(1);
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolvers[0]!(jsonResponse(completionPayload("first")));
    await first;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const row = await rowForRequest(requestId);
    expect(row.cancelled).toBe(true);
  });

  it("marks aborted non-streaming requests as cancelled without fabricating cost", async () => {
    const requestId = `infra-abort-${stamp}`;
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      expect(init?.signal?.aborted).toBe(true);
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    const controller = new AbortController();
    controller.abort();
    await expect(complete({ prompt: "abort", model: "test/model", signal: controller.signal, requestId })).rejects.toMatchObject({ name: "AbortError" });
    const row = await rowForRequest(requestId);
    expect(row.cancelled).toBe(true);
    expect(row.success).toBe("false");
    expect(row.actualCost).toBeNull();
    expect(row.estimatedCost).toBeNull();
    expect(row.costSource).toBe("unavailable");
  });

  it("enforces combined system and user prompt context character budgets", async () => {
    let bodyText = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodyText = String(init?.body ?? "");
      return jsonResponse(completionPayload("bounded"));
    });
    await complete({
      prompt: "u".repeat(800),
      systemPrompt: "s".repeat(900),
      model: "test/model",
      maxContextChars: 1_000,
    });
    const body = JSON.parse(bodyText) as { messages: Array<{ role: string; content: string }> };
    const totalChars = body.messages.reduce((sum, message) => sum + message.content.length, 0);
    const userMessage = body.messages.find((message) => message.role === "user")!;
    const systemMessage = body.messages.find((message) => message.role === "system")!;
    expect(totalChars).toBeLessThanOrEqual(1_000);
    expect(userMessage.content).toBe("u".repeat(800));
    expect(systemMessage.content.length).toBe(200);
    expect(systemMessage.content).toContain("[context truncated]");

    await complete({
      prompt: "u".repeat(100),
      systemPrompt: "s".repeat(1_200),
      model: "test/model",
      maxContextChars: 1_000,
    });
    const fullSystemBody = JSON.parse(bodyText) as { messages: Array<{ role: string; content: string }> };
    expect(fullSystemBody.messages.find((message) => message.role === "user")!.content).toBe("u".repeat(100));
    expect(fullSystemBody.messages.find((message) => message.role === "system")!.content.length).toBe(900);
  });

  it("reserves exact prepaid compute before queueing and rejects over-commitment before provider execution", async () => {
    process.env.OPENROUTER_MAX_CONCURRENCY = "1";
    const [limitedUser] = await db.insert(usersTable).values({
      email: `openrouter_limited_${stamp}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
      creditsBalance: 0,
    }).returning({ id: usersTable.id });
    const limitedUserId = limitedUser!.id;
    await db.insert(computeCreditAccountsTable).values({ userId: limitedUserId, availableMicros: 1_000 });
    const resolvers: Array<(response: Response) => void> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => resolvers.push(resolve)));
    try {
      const first = complete({ prompt: "first", model: "openai/gpt-4o-mini", userId: limitedUserId, maxCostMicros: 1_000, enforceStrictAccountingInControlledTest: true });
      await vi.waitFor(() => expect(resolvers).toHaveLength(1));
      const rejectedRequestId = `infra-spend-recheck-${stamp}`;
      const second = complete({ prompt: "second", model: "openai/gpt-4o-mini", userId: limitedUserId, requestId: rejectedRequestId, maxCostMicros: 1_000, enforceStrictAccountingInControlledTest: true });
      const secondRejection = expect(second).rejects.toMatchObject({ code: "insufficient_compute_credits" });

      resolvers[0]!(jsonResponse(completionPayload("first")));
      await first;
      await secondRejection;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const row = await db.select().from(openrouterUsageTable).where(eq(openrouterUsageTable.requestId, rejectedRequestId));
      expect(row).toHaveLength(1);
      expect(row[0]!.success).toBe("false");
      expect(row[0]!.errorMessage).toContain("available compute credits");
    } finally {
      await db.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, limitedUserId));
      await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.userId, limitedUserId));
      await db.delete(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.userId, limitedUserId));
      // Strict NEXUS ledger/reservation rows are immutable financial evidence. This
      // isolated database is disposable, so the fixture account and user remain rather
      // than weakening production immutability for test cleanup convenience.
    }
  });

  it("enforces per-user queued inference limits without dropping evidence", async () => {
    process.env.OPENROUTER_MAX_CONCURRENCY = "1";
    process.env.OPENROUTER_MAX_USER_QUEUED_REQUESTS = "1";
    const resolvers: Array<(response: Response) => void> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => resolvers.push(resolve)));

    const active = complete({ prompt: "active", model: "test/model" });
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    const queued = complete({ prompt: "queued", model: "test/model" });
    await waitForQueuedInference(1);
    const rejectedRequestId = `infra-queue-cap-${stamp}`;
    await expect(complete({ prompt: "over-limit", model: "test/model", requestId: rejectedRequestId })).rejects.toThrow("per-user queued request limit");

    const row = await rowForRequest(rejectedRequestId);
    expect(row.success).toBe("false");
    expect(row.errorMessage).toContain("per-user queued request limit");

    resolvers[0]!(jsonResponse(completionPayload("active")));
    await active;
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    resolvers[1]!(jsonResponse(completionPayload("queued")));
    await queued;
  });

  it("rejects an already-expired inference deadline without provider usage", async () => {
    const requestId = `infra-deadline-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(complete({
      prompt: "deadline",
      model: "test/model",
      deadlineAt: new Date(Date.now() - 1_000).toISOString(),
      requestId,
    })).rejects.toThrow(/deadline has already passed/);
    expect(fetchSpy).not.toHaveBeenCalled();
    const rows = await db.select().from(openrouterUsageTable).where(eq(openrouterUsageTable.requestId, requestId));
    expect(rows).toHaveLength(0);
  });

  it("redacts credential-shaped material from recorded provider errors", async () => {
    const requestId = `infra-redact-${stamp}`;
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Bearer sk-or-v1-secretsecret123 api_key=abcdef123456789", { status: 500 }))
      .mockResolvedValueOnce(new Response("Bearer sk-or-v1-secretsecret123 api_key=abcdef123456789", { status: 500 }));
    await expect(complete({ prompt: "fail", model: "test/model", requestId })).rejects.toThrow("OpenRouter API error 500");
    const row = await rowForRequest(requestId);
    expect(row.errorMessage).not.toContain("secretsecret123");
    expect(row.errorMessage).not.toContain("abcdef123456789");
    expect(row.errorMessage).toContain("[redacted]");
  });
});
