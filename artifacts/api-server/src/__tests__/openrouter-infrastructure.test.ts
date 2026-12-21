import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { businessesTable, creditTransactionsTable, db, openrouterUsageTable, usersTable } from "@workspace/db";
import { complete, completeStructured, streamCompletion } from "../lib/openrouter";

const stamp = Date.now();
let userId: number;
let businessId: number;

const jsonResponse = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { "Content-Type": "application/json" },
  ...init,
});

const completionPayload = (content: string, model = "served/model", cost?: number) => ({
  model,
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, ...(cost == null ? {} : { cost }) },
});

async function rowForRequest(requestId: string) {
  const rows = await db.select().from(openrouterUsageTable).where(eq(openrouterUsageTable.requestId, requestId));
  expect(rows).toHaveLength(1);
  return rows[0]!;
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
  delete process.env.OPENROUTER_MAX_CONCURRENCY;
  delete process.env.OPENROUTER_MAX_USER_CONCURRENCY;
  delete process.env.OPENROUTER_MAX_USER_QUEUED_REQUESTS;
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
    expect(row.parentRequestId).toBe("parent-1");
    expect(row.routingMode).toBe("manual_chain");
    expect(row.priority).toBe("high");
    expect(row.requestedModel).toBe("primary/model");
    expect(row.model).toBe("fallback/model");
    expect(row.fallbackModel).toBe("fallback/model");
    expect(row.actualCost).toBe("0.00001234");
    expect(row.costSource).toBe("actual");
    expect(Number(row.latencyMs)).toBeGreaterThanOrEqual(0);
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

  it("retries one transient provider failure before succeeding", async () => {
    const requestId = `infra-transient-${stamp}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("temporary upstream failure", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse(completionPayload("recovered-from-503")));

    const result = await complete({ prompt: "transient", requestId, model: "openai/gpt-4o-mini" });
    expect(result.content).toBe("recovered-from-503");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const row = await rowForRequest(requestId);
    expect(row.success).toBe("true");
    expect(row.errorMessage).toBeNull();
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

  it("streams full managed conversation context and records cancellation distinctly", async () => {
    const requestId = `infra-stream-cancel-${stamp}`;
    const sse = [
      `data: ${JSON.stringify({ model: "stream/model", choices: [{ delta: { content: "a" } }] })}`,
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
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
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

  it("rechecks spending limits when queued inference reaches the front of the queue", async () => {
    process.env.OPENROUTER_MAX_CONCURRENCY = "1";
    const [limitedUser] = await db.insert(usersTable).values({
      email: `openrouter_limited_${stamp}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
      creditsBalance: 1,
    }).returning({ id: usersTable.id });
    const limitedUserId = limitedUser!.id;
    const resolvers: Array<(response: Response) => void> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => resolvers.push(resolve)));
    try {
      const first = complete({ prompt: "first", model: "test/model", userId: limitedUserId });
      await vi.waitFor(() => expect(resolvers).toHaveLength(1));
      const rejectedRequestId = `infra-spend-recheck-${stamp}`;
      const second = complete({ prompt: "second", model: "test/model", userId: limitedUserId, requestId: rejectedRequestId });
      const secondRejection = expect(second).rejects.toMatchObject({ code: "out_of_credits" });
      await new Promise((resolve) => setImmediate(resolve));

      resolvers[0]!(jsonResponse(completionPayload("first")));
      await first;
      await secondRejection;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const row = await db.select().from(openrouterUsageTable).where(eq(openrouterUsageTable.requestId, rejectedRequestId));
      expect(row).toHaveLength(1);
      expect(row[0]!.success).toBe("false");
      expect(row[0]!.errorMessage).toContain("out of AI credits");
    } finally {
      await db.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, limitedUserId));
      await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.userId, limitedUserId));
      await db.delete(usersTable).where(eq(usersTable.id, limitedUserId));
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
    await new Promise((resolve) => setImmediate(resolve));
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
