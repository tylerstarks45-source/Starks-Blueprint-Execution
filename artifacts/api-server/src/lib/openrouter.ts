import { randomUUID } from "crypto";
import { z } from "zod";
import { logger } from "./logger";
import { db } from "@workspace/db";
import { openrouterUsageTable, creditUsageEventsTable } from "@workspace/db";
import { deductForUsage, creditsForTokens, assertCanSpendAi } from "./credits";
import { chainForCapability, isModelCapability } from "./models";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "openai/gpt-4o-mini";
const DEFAULT_MAX_CONTEXT_MESSAGES = 80;
const DEFAULT_MAX_CONTEXT_CHARS = 200_000;

export interface ToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type InferencePriority = "high" | "normal" | "low";
export type InferenceCostSource = "actual" | "estimated" | "unavailable";

export interface CompletionRequest {
  model?: string;
  // Ordered best-first fallback chain. OpenRouter's native model routing tries
  // each in order and skips unavailable ones.
  models?: string[];
  // Capability-aware centralized routing used when neither model nor models is set.
  capability?: string;
  prompt?: string;
  // Full conversation; replaces `prompt` when set. `systemPrompt` is still prepended.
  messages?: ChatMessage[];
  // Native function calling (complete() only). Calls come back in `toolCalls`.
  tools?: ToolDefinition[];
  systemPrompt?: string;
  userId?: number;
  systemInstanceId?: number;
  businessId?: number;
  projectId?: string | number;
  missionId?: string | number;
  ashSubsystem?: string;
  agentId?: string | number;
  omegaDepartment?: string;
  requestId?: string;
  parentRequestId?: string;
  priority?: InferencePriority;
  imageBase64?: string;
  imageMimeType?: "image/png" | "image/jpeg";
  signal?: AbortSignal;
  reasoning?: Record<string, unknown>;
  responseFormat?: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  maxContextMessages?: number;
  maxContextChars?: number;
}

export interface CompletionResult {
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCost: string | null;
  actualCost?: string | null;
  costSource?: InferenceCostSource;
  requestId?: string;
  routingMode?: string;
  capability?: string | null;
  priority?: InferencePriority;
  latencyMs?: number;
  toolCalls?: ToolCall[];
  sources?: Array<{ url: string; title?: string }>;
}

function boundedEnvInteger(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const n = raw == null ? fallback : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

const inferenceConcurrency = () => boundedEnvInteger("OPENROUTER_MAX_CONCURRENCY", 8, 1, 64);
const inferenceUserConcurrency = () => boundedEnvInteger("OPENROUTER_MAX_USER_CONCURRENCY", 3, 1, 16);
const inferenceQueueLimit = () => boundedEnvInteger("OPENROUTER_MAX_QUEUED_REQUESTS", 256, 1, 5_000);
const inferenceUserQueueLimit = () => boundedEnvInteger("OPENROUTER_MAX_USER_QUEUED_REQUESTS", 16, 1, 256);
const rateLimitMaxDelayMs = () => boundedEnvInteger("OPENROUTER_RATE_LIMIT_MAX_DELAY_MS", 4_000, 1, 60_000);

function inferencePriority(priority: InferencePriority | undefined): InferencePriority {
  return priority === "high" || priority === "low" ? priority : "normal";
}

type QueueWaiter = { priority: InferencePriority; userKey: string; resolve: () => void };
const inferenceQueues: Record<InferencePriority, QueueWaiter[]> = { high: [], normal: [], low: [] };
let activeInference = 0;
const activeInferenceByUser = new Map<string, number>();

function queuedInferenceCount(): number {
  return inferenceQueues.high.length + inferenceQueues.normal.length + inferenceQueues.low.length;
}

function queuedInferenceCountForUser(userKey: string): number {
  return Object.values(inferenceQueues).reduce((sum, queue) => sum + queue.filter((waiter) => waiter.userKey === userKey).length, 0);
}

function drainInferenceQueue(): void {
  while (activeInference < inferenceConcurrency()) {
    let selected: QueueWaiter | undefined;
    for (const priority of ["high", "normal", "low"] as const) {
      const queue = inferenceQueues[priority];
      const index = queue.findIndex((waiter) => (activeInferenceByUser.get(waiter.userKey) ?? 0) < inferenceUserConcurrency());
      if (index >= 0) {
        selected = queue.splice(index, 1)[0];
        break;
      }
    }
    if (!selected) return;
    activeInference += 1;
    activeInferenceByUser.set(selected.userKey, (activeInferenceByUser.get(selected.userKey) ?? 0) + 1);
    selected.resolve();
  }
}

export function getOpenRouterQueueStats() {
  return {
    activeInference,
    activeInferenceByUser: Object.fromEntries(activeInferenceByUser),
    queuedInference: queuedInferenceCount(),
    queuedInferenceByPriority: {
      high: inferenceQueues.high.length,
      normal: inferenceQueues.normal.length,
      low: inferenceQueues.low.length,
    },
    limits: {
      globalConcurrency: inferenceConcurrency(),
      perUserConcurrency: inferenceUserConcurrency(),
      globalQueue: inferenceQueueLimit(),
      perUserQueue: inferenceUserQueueLimit(),
    },
  };
}

// Internal control-plane reservation primitive. This is exported for isolated
// capacity tests and operational instrumentation; it does not perform provider
// inference or spend by itself.
export function acquireOpenRouterInferenceSlot(priority: InferencePriority, userId: number | undefined, signal?: AbortSignal): Promise<() => void> {
  return acquireInferenceSlot(priority, userId, signal);
}

async function acquireInferenceSlot(priority: InferencePriority, userId: number | undefined, signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) throw new DOMException("OpenRouter request aborted", "AbortError");
  if (queuedInferenceCount() >= inferenceQueueLimit()) {
    throw new Error("OpenRouter request queue is saturated; retry after in-flight inference completes");
  }
  const userKey = userId == null ? "unattributed" : `user:${userId}`;
  if (queuedInferenceCountForUser(userKey) >= inferenceUserQueueLimit()) {
    throw new Error("OpenRouter per-user queued request limit reached; retry after queued inference completes");
  }
  await new Promise<void>((resolve, reject) => {
    const waiter = { priority, userKey, resolve: () => undefined as void };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const onAbort = () => {
      for (const queue of Object.values(inferenceQueues)) {
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
      }
      cleanup();
      reject(new DOMException("OpenRouter request aborted", "AbortError"));
    };
    waiter.resolve = () => {
      cleanup();
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    inferenceQueues[priority].push(waiter);
    drainInferenceQueue();
  });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeInference = Math.max(0, activeInference - 1);
    const current = activeInferenceByUser.get(userKey) ?? 0;
    if (current <= 1) activeInferenceByUser.delete(userKey);
    else activeInferenceByUser.set(userKey, current - 1);
    drainInferenceQueue();
  };
}

export function sanitizeProviderErrorText(text: string, maxLength = 500): string {
  return text
    .replace(/\b(bearer\s+)[a-z0-9._~+-]+/gi, "$1[redacted]")
    .replace(/((?:[?&]|\b)(?:api[_-]?key|access[_-]?token|token|key)\s*[=:]\s*)[^&\s,;]+/gi, "$1[redacted]")
    .replace(/\b(sk-or|sk|shpat|xox[baprs]|ya29|AIza)[A-Za-z0-9_\-]{8,}\b/g, "$1_[redacted]")
    .slice(0, maxLength);
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("OpenRouter request aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("OpenRouter request aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMs(response: Response, attempt: number): number {
  const header = response.headers.get("retry-after");
  const seconds = header == null ? Number.NaN : Number(header);
  const fallback = 250 * Math.pow(2, attempt);
  return Math.max(50, Math.min(rateLimitMaxDelayMs(), Number.isFinite(seconds) ? seconds * 1000 : fallback));
}

async function fetchWithRateLimitRecovery(body: Record<string, unknown>, request: CompletionRequest): Promise<{ response: Response; release: () => void }> {
  const release = await acquireInferenceSlot(inferencePriority(request.priority), request.userId, request.signal);
  try {
    // Credit state can change while a request waits in the concurrency queue;
    // re-check immediately before provider spend rather than relying only on the pre-queue check.
    await assertInferenceSpendAllowed(request);
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY environment variable is not set");
    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": process.env.APP_URL ?? "https://sbep.replit.app",
          "X-Title": "SBEP - Starks Blueprint Execution Platform",
        },
        signal: request.signal,
        body: JSON.stringify(body),
      });
      const retryableStatus = response.status === 429 || ((response.status === 500 || response.status === 502 || response.status === 503 || response.status === 504) && attempt === 0);
      if (!retryableStatus || attempt === 2) return { response, release };
      const delayMs = retryAfterMs(response, attempt);
      logger.warn({ requestId: request.requestId, status: response.status, delayMs, attempt: attempt + 1 }, "OpenRouter retryable failure; backing off before retry");
      await response.arrayBuffer().catch(() => undefined);
      await sleepWithAbort(delayMs, request.signal);
    }
    return { response: response!, release };
  } catch (err) {
    release();
    throw err;
  }
}

function contentSize(content: unknown): number {
  if (typeof content === "string") return content.length;
  return JSON.stringify(content ?? "").length;
}

function prepareMessages(request: CompletionRequest): { messages: Array<Record<string, unknown>>; omittedMessages: number; truncatedChars: number } {
  const messages: Array<Record<string, unknown>> = [];
  if (request.systemPrompt) messages.push({ role: "system", content: request.systemPrompt });
  if (request.messages) {
    messages.push(...(request.messages as Array<Record<string, unknown>>).map((message) => ({ ...message })));
  } else if (request.imageBase64) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: request.prompt },
        { type: "image_url", image_url: { url: `data:${request.imageMimeType ?? "image/jpeg"};base64,${request.imageBase64}` } },
      ],
    });
  } else {
    messages.push({ role: "user", content: request.prompt ?? "" });
  }

  const maxMessages = Math.max(2, Math.min(500, request.maxContextMessages ?? DEFAULT_MAX_CONTEXT_MESSAGES));
  const maxChars = Math.max(1_000, Math.min(1_000_000, request.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS));
  let omittedMessages = 0;
  if (messages.length > maxMessages) {
    const systemMessages = messages.filter((message) => message["role"] === "system");
    const conversation = messages.filter((message) => message["role"] !== "system");
    const keepCount = Math.max(1, maxMessages - systemMessages.length - 1);
    omittedMessages = Math.max(0, conversation.length - keepCount);
    messages.splice(0, messages.length,
      ...systemMessages,
      { role: "system", content: `[context-management] ${omittedMessages} older conversation message(s) were omitted to keep this request within context limits.` },
      ...conversation.slice(omittedMessages),
    );
  }

  let totalChars = messages.reduce((sum, message) => sum + contentSize(message["content"]), 0);
  let truncatedChars = 0;
  while (totalChars > maxChars && messages.length > 2) {
    const systemCount = messages.filter((message) => message["role"] === "system").length;
    const removeIndex = messages.findIndex((message) => message["role"] !== "system");
    if (removeIndex < 0 || systemCount + 1 >= messages.length) break;
    const [removed] = messages.splice(removeIndex, 1);
    totalChars -= contentSize(removed?.["content"]);
    omittedMessages += 1;
  }
  const contextTruncationMarker = "\n[context truncated]";
  // Trim earlier/system context before the latest user request: the user prompt is
  // required for a meaningful completion and must be the last thing sacrificed.
  for (let index = 0; index < messages.length && totalChars > maxChars; index += 1) {
    const message = messages[index];
    const content = message?.["content"];
    if (!message || typeof content !== "string" || content.length === 0) continue;
    const otherChars = totalChars - content.length;
    const budget = maxChars - otherChars;
    if (budget >= content.length) continue;
    if (budget <= 0) {
      truncatedChars += content.length;
      message["content"] = "";
      totalChars = otherChars;
      continue;
    }
    const canMark = budget > contextTruncationMarker.length;
    const keptChars = canMark ? budget - contextTruncationMarker.length : budget;
    message["content"] = `${content.slice(0, keptChars)}${canMark ? contextTruncationMarker : ""}`;
    truncatedChars += content.length - keptChars;
    totalChars = otherChars + String(message["content"]).length;
  }
  return { messages, omittedMessages, truncatedChars };
}

function resolveRoute(request: CompletionRequest, messages: Array<Record<string, unknown>>): { model: string; chain?: string[]; routingMode: string; capability: string | null } {
  if (request.models?.length) {
    return { model: request.models[0]!, chain: request.models, routingMode: "manual_chain", capability: request.capability ?? null };
  }
  if (request.model) {
    return { model: request.model, routingMode: "manual", capability: request.capability ?? null };
  }
  if (request.capability) {
    if (!isModelCapability(request.capability)) {
      throw new Error(`Unknown OpenRouter capability: ${request.capability}`);
    }
    const chain = chainForCapability(request.capability);
    return { model: chain[0]!, chain, routingMode: "capability", capability: request.capability };
  }

  const contextChars = messages.reduce((sum, message) => sum + contentSize(message["content"]), 0);
  const inferredCapability = request.imageBase64
    ? "vision"
    : request.responseFormat
      ? "structured_extraction"
      : request.tools?.length
        ? "deep_reasoning"
        : contextChars > 100_000
          ? "long_context"
          : null;
  if (inferredCapability) {
    const chain = chainForCapability(inferredCapability);
    return { model: chain[0]!, chain, routingMode: "automatic", capability: inferredCapability };
  }
  return { model: DEFAULT_MODEL, routingMode: "automatic", capability: null };
}

function completionBody(request: CompletionRequest, route: ReturnType<typeof resolveRoute>, messages: Array<Record<string, unknown>>, stream: boolean): Record<string, unknown> {
  return {
    model: route.model,
    ...(route.chain ? { models: route.chain } : {}),
    messages,
    usage: { include: true },
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
    ...(request.tools?.length ? { tools: request.tools, tool_choice: "auto" } : {}),
    ...(request.reasoning ? { reasoning: request.reasoning } : {}),
    ...(request.responseFormat ? { response_format: request.responseFormat } : {}),
    ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
    ...(request.temperature != null ? { temperature: request.temperature } : {}),
  };
}

function attributionValues(request: CompletionRequest, requestId: string, route: ReturnType<typeof resolveRoute>) {
  return {
    userId: request.userId ?? null,
    systemInstanceId: request.systemInstanceId ?? null,
    businessId: request.businessId ?? null,
    projectId: request.projectId == null ? null : String(request.projectId),
    missionId: request.missionId == null ? null : String(request.missionId),
    ashSubsystem: request.ashSubsystem ?? null,
    agentId: request.agentId == null ? null : String(request.agentId),
    omegaDepartment: request.omegaDepartment ?? null,
    requestId,
    parentRequestId: request.parentRequestId ?? null,
    capability: route.capability,
    routingMode: route.routingMode,
    priority: inferencePriority(request.priority),
    requestedModel: route.model,
  };
}

async function recordUsage(request: CompletionRequest, requestId: string, route: ReturnType<typeof resolveRoute>, meta: {
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCost?: string | null;
  actualCost?: number | null;
  success: boolean;
  errorMessage?: string | null;
  latencyMs: number;
  cancelled?: boolean;
}): Promise<void> {
  await db.insert(openrouterUsageTable).values({
    ...attributionValues(request, requestId, route),
    fallbackModel: meta.model !== route.model ? meta.model : null,
    model: meta.model,
    promptTokens: meta.promptTokens,
    completionTokens: meta.completionTokens,
    totalTokens: meta.totalTokens,
    estimatedCost: meta.estimatedCost ?? null,
    actualCost: meta.actualCost != null ? meta.actualCost.toFixed(8) : null,
    costSource: meta.actualCost != null ? "actual" : meta.estimatedCost != null ? "estimated" : "unavailable",
    latencyMs: Math.round(meta.latencyMs),
    cancelled: meta.cancelled ?? false,
    success: meta.success ? "true" : "false",
    errorMessage: meta.errorMessage ? sanitizeProviderErrorText(meta.errorMessage) : null,
  });
}

function usageCost(usage: Record<string, unknown> | undefined): number | null {
  const cost = usage?.["cost"];
  return typeof cost === "number" && Number.isFinite(cost) ? cost : null;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || /aborted|abort/i.test(err.message));
}

async function deductChatCredits(request: CompletionRequest, totalTokens: number, model: string): Promise<void> {
  if (request.userId == null) return;
  try {
    await deductForUsage(request.userId, totalTokens, model);
    db.insert(creditUsageEventsTable).values({
      userId: request.userId,
      systemInstanceId: request.systemInstanceId ?? null,
      eventType: "ai_call",
      creditsConsumed: creditsForTokens(totalTokens),
      tokensUsed: totalTokens,
      model,
    }).catch(() => { /* non-critical */ });
  } catch (err) {
    logger.error(
      {
        alert: "CREDIT_DEDUCTION_FAILED",
        err,
        userId: request.userId,
        tokens: totalTokens,
        model,
        systemInstanceId: request.systemInstanceId ?? null,
      },
      "Credit deduction failed after AI usage — unbilled usage requires reconciliation",
    );
  }
}

async function assertInferenceSpendAllowed(request: CompletionRequest): Promise<void> {
  if (request.userId == null) return;
  try {
    await assertCanSpendAi(request.userId);
  } catch (err) {
    logger.warn({ userId: request.userId, reason: (err as Error).name }, "Blocked OpenRouter call: credit check failed");
    throw err;
  }
}

// ─── Streaming completion (async generator) ──────────────────────────────────

export async function* streamCompletion(request: CompletionRequest): AsyncGenerator<string> {
  const started = Date.now();
  const requestId = request.requestId ?? randomUUID();
  request = { ...request, requestId };
  const prepared = prepareMessages(request);
  const route = resolveRoute(request, prepared.messages);
  await assertInferenceSpendAllowed(request);

  logger.info({ model: route.model, userId: request.userId, requestId, streaming: true, priority: inferencePriority(request.priority), capability: route.capability }, "Sending streaming OpenRouter request");

  const { response, release: releaseStreamSlot } = await fetchWithRateLimitRecovery(completionBody(request, route, prepared.messages, true), request);
  if (!response.ok) {
    releaseStreamSlot();
    const errBody = sanitizeProviderErrorText(await response.text());
    const errorMessage = `OpenRouter streaming error ${response.status}: ${errBody}`;
    try {
      await recordUsage(request, requestId, route, {
        model: route.model,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        success: false,
        errorMessage,
        latencyMs: Date.now() - started,
        cancelled: false,
      });
    } catch (logErr) {
      logger.error({ err: logErr }, "Failed to log failed streaming OpenRouter usage");
    }
    throw new Error(errorMessage);
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullContent = "";
  let finalUsage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number } | null = null;
  let servedModel: string | undefined;
  let success = true;
  let streamFinished = false;
  let errorMessage: string | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamFinished = true;
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") {
          streamFinished = true;
          break;
        }

        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string } }>;
            model?: string;
            usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number };
          };

          if (parsed.model) servedModel = parsed.model;
          if (parsed.usage) finalUsage = parsed.usage;
          const delta = parsed.choices?.[0]?.delta?.content ?? "";
          if (delta) { fullContent += delta; yield delta; }
        } catch { /* skip malformed SSE lines */ }
      }
      if (streamFinished) break;
    }
  } catch (err) {
    success = false;
    errorMessage = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    if (!streamFinished) await reader.cancel().catch(() => undefined);
    try { reader.releaseLock(); } catch { /* ignore */ }

    const latencyMs = Date.now() - started;
    const totalTokens = finalUsage?.total_tokens ?? Math.ceil(fullContent.length / 3);
    const billedModel = servedModel ?? route.model;
    const cancelled = !streamFinished || (errorMessage != null && /abort/i.test(errorMessage));

    try {
      if (request.userId != null && fullContent.length > 0) {
        await deductChatCredits(request, totalTokens, billedModel);
      }
    } finally {
      releaseStreamSlot();
    }

    try {
      await recordUsage(request, requestId, route, {
        model: billedModel,
        promptTokens: finalUsage?.prompt_tokens ?? 0,
        completionTokens: finalUsage?.completion_tokens ?? 0,
        totalTokens,
        actualCost: usageCost(finalUsage as unknown as Record<string, unknown> | undefined),
        success: success && streamFinished,
        errorMessage,
        latencyMs,
        cancelled,
      });
    } catch (logErr) {
      logger.error({ err: logErr }, "Failed to log streaming OpenRouter usage");
    }
  }
}

// ─── Non-streaming completion ────────────────────────────────────────────────

export async function complete(request: CompletionRequest): Promise<CompletionResult> {
  const started = Date.now();
  const requestId = request.requestId ?? randomUUID();
  request = { ...request, requestId };
  const prepared = prepareMessages(request);
  const route = resolveRoute(request, prepared.messages);
  await assertInferenceSpendAllowed(request);

  logger.info({
    model: route.model,
    userId: request.userId,
    requestId,
    priority: inferencePriority(request.priority),
    capability: route.capability,
    contextManaged: prepared.omittedMessages > 0 || prepared.truncatedChars > 0,
  }, "Sending OpenRouter completion request");

  let success = true;
  let errorMessage: string | null = null;
  let result: CompletionResult | null = null;
  let cancelled = false;
  let releaseCompletionSlot: (() => void) | undefined;

  try {
    const fetched = await fetchWithRateLimitRecovery(completionBody(request, route, prepared.messages, false), request);
    const { response } = fetched;
    releaseCompletionSlot = fetched.release;

    if (!response.ok) {
      const errBody = sanitizeProviderErrorText(await response.text());
      throw new Error(`OpenRouter API error ${response.status}: ${errBody}`);
    }

    let data: {
      choices: Array<{ message: { content: string | null; tool_calls?: ToolCall[]; annotations?: Array<{ type: string; url_citation?: { url: string; title?: string } }> } }>;
      citations?: string[];
      model: string;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number };
    };
    data = await response.json() as typeof data;
    const content = data.choices[0]?.message?.content ?? "";
    const toolCalls = data.choices[0]?.message?.tool_calls;
    const usage = data.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const actualCost = usageCost(usage as unknown as Record<string, unknown>);
    const latencyMs = Date.now() - started;

    result = {
      content,
      model: data.model ?? route.model,
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      totalTokens: usage.total_tokens,
      estimatedCost: null,
      actualCost: actualCost != null ? actualCost.toFixed(8) : null,
      costSource: actualCost != null ? "actual" : "unavailable",
      requestId,
      routingMode: route.routingMode,
      capability: route.capability,
      priority: inferencePriority(request.priority),
      latencyMs,
      ...(toolCalls?.length ? { toolCalls } : {}),
      sources: [
        ...(data.citations ?? []).map(url => ({ url })),
        ...(data.choices[0]?.message?.annotations ?? [])
          .filter(a => a.type === "url_citation" && a.url_citation)
          .map(a => a.url_citation!),
      ].filter(source => /^https?:\/\//i.test(source.url)),
    };

    logger.info({ model: result.model, totalTokens: result.totalTokens, requestId, latencyMs }, "OpenRouter completion succeeded");

    if (request.userId != null) {
      await deductChatCredits(request, result.totalTokens, result.model);
    }

    return result;
  } catch (err) {
    success = false;
    cancelled = isAbortError(err);
    errorMessage = err instanceof Error ? err.message : String(err);
    logger.error({ err: sanitizeProviderErrorText(errorMessage), requestId }, "OpenRouter completion failed");
    throw err;
  } finally {
    releaseCompletionSlot?.();
    try {
      await recordUsage(request, requestId, route, {
        model: result?.model ?? route.model,
        promptTokens: result?.promptTokens ?? 0,
        completionTokens: result?.completionTokens ?? 0,
        totalTokens: result?.totalTokens ?? 0,
        estimatedCost: result?.estimatedCost ?? null,
        actualCost: result?.actualCost != null ? Number(result.actualCost) : null,
        success,
        errorMessage,
        latencyMs: result?.latencyMs ?? Date.now() - started,
        cancelled,
      });
    } catch (logErr) {
      logger.error({ err: logErr }, "Failed to log OpenRouter usage");
    }
  }
}

// ─── Structured output helper ────────────────────────────────────────────────

export interface StructuredCompletionRequest<T> extends CompletionRequest {
  schemaName: string;
  schema: z.ZodType<T>;
  strict?: boolean;
}

export async function completeStructured<T>(request: StructuredCompletionRequest<T>): Promise<CompletionResult & { value: T }> {
  const { schemaName, schema, strict = true, ...completionRequest } = request;
  const result = await complete({
    ...completionRequest,
    capability: completionRequest.capability ?? "structured_extraction",
    responseFormat: completionRequest.responseFormat ?? {
      type: "json_schema",
      json_schema: {
        name: schemaName,
        strict,
        schema: Object.fromEntries(Object.entries(z.toJSONSchema(schema) as Record<string, unknown>).filter(([key]) => key !== "$schema")),
      },
    },
  });
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(result.content);
  } catch (err) {
    throw new Error(`OpenRouter structured output was not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(`OpenRouter structured output failed schema validation: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  return { ...result, value: parsed.data };
}
