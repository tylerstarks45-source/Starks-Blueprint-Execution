import { randomUUID } from "crypto";
import { z } from "zod";
import { logger } from "./logger";
import { db } from "@workspace/db";
import { openrouterUsageTable, type ComputeCreditReservation } from "@workspace/db";
import { isModelCapability } from "./models";
import { selectModelRoute, type SelectedModelRoute } from "./model-router";
import { ensureModelCatalogLoaded } from "./model-catalog";
import { brainResultEnvelopeSchema, unifiedInferenceRequestSchema, type CognitiveRetryPolicy, type UnifiedInferenceRequest } from "./cognitive-foundation/contracts";
import { hasActiveInferenceCostBudget, recordInferenceRequest } from "./cognitive-foundation/inference-budget";
import {
  beginComputeOperationExecution,
  ComputeCreditError,
  finalizeComputeOperationReservation,
  reserveComputeCreditsForOperation,
  ensureLegacyComputeCompatibility,
} from "./compute/credits";
import { finalizePlatformFunding, reservePlatformFunding } from "./compute/platform-funding";
import { resolveBusinessContext } from "./business-context";
import { assertCanSpendAi, OutOfCreditsError } from "./credits";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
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
  tenantId?: string | number;
  traceId?: string;
  brainId?: string;
  specialistRoleId?: string;
  taskClassification?: string;
  routingProfile?: string;
  dataSensitivity?: "public" | "internal" | "confidential" | "restricted";
  maxCostMicros?: number;
  deadlineAt?: string;
  outputSchemaReference?: string;
  retryPolicy?: CognitiveRetryPolicy;
  requestId?: string;
  parentRequestId?: string;
  priority?: InferencePriority;
  nexusBilling?: {
    mode: "strict_compute";
    operationKey?: string;
    taskKey?: string;
    maximumCostMicros?: number;
    resourceKind?: string;
  };
  // Explicit bounded authorization for platform-owned inference that is not
  // customer-attributable. Production gateway calls without either a user or
  // this evidence are rejected before provider execution.
  platformFunding?: {
    budgetKey: string;
    maximumCostMicros: number;
    budgetLimitMicros: number;
    authorizationReference: string;
  };
  // Internal strict-accounting state set by the centralized gateway after an
  // atomic NEXUS reservation. These fields are never serialized to OpenRouter.
  nexusReservationId?: string;
  enforceStrictAccountingInControlledTest?: boolean;
  nexusProviderExecutionStarted?: boolean;
  nexusExecutionConflict?: boolean;
  imageBase64?: string;
  imageMimeType?: "image/png" | "image/jpeg";
  signal?: AbortSignal;
  // Internal gateway-owned timeout signal. It is kept separate from caller
  // cancellation/deadline signals so caller-controlled aborts cannot poison the
  // shared provider circuit.
  gatewayTimeoutSignal?: AbortSignal;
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
  providerRequestId?: string | null;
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
const circuitFailureThreshold = () => boundedEnvInteger("OPENROUTER_CIRCUIT_FAILURE_THRESHOLD", 10, 2, 100);
const circuitOpenMs = () => boundedEnvInteger("OPENROUTER_CIRCUIT_OPEN_MS", 30_000, 1_000, 300_000);
const defaultInferenceTimeoutMs = () => boundedEnvInteger("OPENROUTER_DEFAULT_TIMEOUT_MS", 120_000, 1_000, 600_000);

let consecutiveProviderFailures = 0;
let circuitOpenUntil = 0;

function assertCircuitClosed(): void {
  if (circuitOpenUntil > Date.now()) {
    throw new Error("OpenRouter circuit breaker is open after consecutive provider failures; retry after the cooldown");
  }
}

function noteProviderFailure(): void {
  consecutiveProviderFailures += 1;
  if (consecutiveProviderFailures >= circuitFailureThreshold()) {
    circuitOpenUntil = Date.now() + circuitOpenMs();
    logger.error({ consecutiveProviderFailures, circuitOpenUntil }, "OpenRouter circuit breaker opened");
  }
}

function noteProviderReachable(): void {
  consecutiveProviderFailures = 0;
}

export function resetOpenRouterCircuitForTests(): void {
  consecutiveProviderFailures = 0;
  circuitOpenUntil = 0;
}

const UNIFIED_OUTPUT_SCHEMAS: Record<string, z.ZodType<unknown>> = {
  "ascension.brain_result.v1": brainResultEnvelopeSchema,
};

function applyDeadlineSignal(request: CompletionRequest): CompletionRequest {
  const gatewayTimeoutMs = defaultInferenceTimeoutMs();
  const gatewayTimeoutSignal = AbortSignal.timeout(gatewayTimeoutMs);
  const signals: AbortSignal[] = [gatewayTimeoutSignal];
  if (request.signal) signals.push(request.signal);
  if (request.deadlineAt) {
    const remainingMs = new Date(request.deadlineAt).getTime() - Date.now();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) throw new Error("Inference deadline has already passed");
    // The gateway timeout is always the operative bound for longer caller
    // deadlines. Omitting those redundant deadline timers also avoids Node's
    // signed 32-bit timer overflow for dates more than about 24.8 days out.
    if (remainingMs < gatewayTimeoutMs) signals.push(AbortSignal.timeout(remainingMs));
  }
  return {
    ...request,
    signal: signals.length === 1 ? gatewayTimeoutSignal : AbortSignal.any(signals),
    gatewayTimeoutSignal,
  };
}

function jsonSchemaResponseFormat(schemaName: string, schema: z.ZodType<unknown>, strict: boolean): Record<string, unknown> {
  return {
    type: "json_schema",
    json_schema: {
      name: schemaName,
      strict,
      schema: Object.fromEntries(Object.entries(z.toJSONSchema(schema) as Record<string, unknown>).filter(([key]) => key !== "$schema")),
    },
  };
}

function applyOutputSchemaReference(request: CompletionRequest): CompletionRequest {
  if (!request.outputSchemaReference) return request;
  const schema = UNIFIED_OUTPUT_SCHEMAS[request.outputSchemaReference];
  if (!schema) throw new Error(`Unknown registered inference output schema: ${request.outputSchemaReference}`);
  return {
    ...request,
    responseFormat: request.responseFormat ?? jsonSchemaResponseFormat(request.outputSchemaReference, schema, true),
  };
}

function validateRegisteredOutput(request: CompletionRequest, content: string): void {
  if (!request.outputSchemaReference) return;
  const schema = UNIFIED_OUTPUT_SCHEMAS[request.outputSchemaReference];
  if (!schema) return;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(content);
  } catch (err) {
    throw new Error(`OpenRouter registered output was not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(`OpenRouter registered output failed schema validation: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
}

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
    circuit: {
      consecutiveProviderFailures,
      open: circuitOpenUntil > Date.now(),
      openUntil: circuitOpenUntil > Date.now() ? new Date(circuitOpenUntil).toISOString() : null,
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

function retryAfterMs(response: Response, attempt: number, baseBackoffMs = 250): number {
  const header = response.headers.get("retry-after");
  const seconds = header == null ? Number.NaN : Number(header);
  if (Number.isFinite(seconds)) return Math.max(50, Math.min(rateLimitMaxDelayMs(), seconds * 1000));
  const fallback = baseBackoffMs * Math.pow(2, attempt);
  const jitterMs = Math.floor(Math.random() * Math.min(250, fallback * 0.25));
  return Math.max(50, Math.min(rateLimitMaxDelayMs(), fallback + jitterMs));
}

async function fetchWithRateLimitRecovery(body: Record<string, unknown>, request: CompletionRequest): Promise<{ response: Response; release: () => void }> {
  assertCircuitClosed();
  const release = await acquireInferenceSlot(inferencePriority(request.priority), request.userId, request.signal);
  try {
    assertCircuitClosed();
    // Credit state can change while a request waits in the concurrency queue;
    // re-check immediately before provider spend rather than relying only on the pre-queue check.
    assertInferenceExecutionAuthorized(request);
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY environment variable is not set");
    if (shouldUseStrictInferenceAccounting(request) && request.nexusReservationId && !request.nexusProviderExecutionStarted) {
      try {
        await beginComputeOperationExecution({
          userId: request.userId!,
          reservationId: request.nexusReservationId,
          executionReference: request.requestId ?? randomUUID(),
        });
        request.nexusProviderExecutionStarted = true;
      } catch (err) {
        if (err instanceof ComputeCreditError && ["uncertain_repeat_blocked", "operation_already_finalized", "reservation_not_active"].includes(err.code)) {
          request.nexusExecutionConflict = true;
        }
        throw err;
      }
    }
    let response: Response | null = null;
    const retryPolicy = request.retryPolicy;
    const maxAttempts = Math.max(1, Math.min(5, retryPolicy?.maxAttempts ?? 3));
    const rateLimitRetryAllowed = !retryPolicy?.retryableFailureClasses?.length || retryPolicy.retryableFailureClasses.includes("rate_limit");
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      assertCircuitClosed();
      const gatewayTimeoutAlreadyAborted = request.gatewayTimeoutSignal?.aborted === true;
      try {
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
      } catch (err) {
        // Only provider transport failures and gateway timeouts count toward the
        // provider circuit. Local credit, database, configuration and caller
        // cancellation failures must not deny service to other tenants.
        if (!isAbortError(err) || (!gatewayTimeoutAlreadyAborted && isProviderTimeoutError(err, request))) noteProviderFailure();
        throw err;
      }
      if (response.status >= 500) noteProviderFailure();
      else noteProviderReachable();
      // Retry only explicit rate limiting. 5xx responses are uncertain billable
      // operations and must be reconciled/retried by a controlled caller rather
      // than repeated automatically by the gateway.
      const retryableStatus = rateLimitRetryAllowed && response.status === 429;
      if (!retryableStatus || attempt === maxAttempts - 1) return { response, release };
      const delayMs = retryAfterMs(response, attempt, retryPolicy?.backoffMs ?? 250);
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
  // UTF-8 bytes are a conservative upper bound for tokenizer input units: BPE
  // tokens span one or more bytes, so byte length cannot undercount ordinary
  // provider prompt tokens even though it may over-reserve before settlement.
  if (typeof content === "string") return Buffer.byteLength(content, "utf8");
  return Buffer.byteLength(JSON.stringify(content ?? ""), "utf8");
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

function resolveRoute(request: CompletionRequest, messages: Array<Record<string, unknown>>): SelectedModelRoute {
  if (request.capability && !isModelCapability(request.capability)) {
    throw new Error(`Unknown OpenRouter capability: ${request.capability}`);
  }
  const contextChars = messages.reduce((sum, message) => sum + contentSize(message["content"]), 0);
  const inferredCapability = request.capability ?? (request.routingProfile
    ? null
    : request.imageBase64
      ? "vision"
      : request.responseFormat
        ? "structured_extraction"
        : request.tools?.length
          ? "deep_reasoning"
          : contextChars > 100_000
            ? "long_context"
            : request.model || request.models?.length
              ? null
              : "conversation");
  return selectModelRoute({
    capability: inferredCapability,
    routingProfile: request.routingProfile ?? null,
    inputModalities: request.imageBase64 ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    requiresTools: Boolean(request.tools?.length),
    requiresStructuredOutput: Boolean(request.responseFormat),
    requiresReasoning: Boolean(request.reasoning),
    contextChars,
    requestedModel: request.model ?? null,
    requestedModelChain: request.models ?? null,
    dataSensitivity: request.dataSensitivity ?? "internal",
    maxCostMicros: request.maxCostMicros ?? null,
    maxOutputTokens: request.maxTokens ?? null,
  });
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
    ...(request.maxTokens ? { max_tokens: request.maxTokens } : request.maxCostMicros != null || hasActiveInferenceCostBudget() || strictNexusBilling(request) ? { max_tokens: 1_000 } : {}),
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
    tenantId: request.tenantId == null ? null : String(request.tenantId),
    traceId: request.traceId ?? null,
    brainId: request.brainId ?? null,
    specialistRoleId: request.specialistRoleId ?? null,
    taskClassification: request.taskClassification ?? null,
    routingProfile: route.routingProfile,
    dataSensitivity: request.dataSensitivity ?? "internal",
    maxCostMicros: request.maxCostMicros ?? null,
    estimatedCostMicros: route.estimatedCostMicros,
    catalogVersion: route.catalogVersion,
    catalogRefreshedAt: route.catalogRefreshedAt == null ? null : new Date(route.catalogRefreshedAt),
    selectionReason: route.selectionReason,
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
  providerRequestId?: string | null;
  cancelled?: boolean;
}): Promise<void> {
  await db.insert(openrouterUsageTable).values({
    ...attributionValues(request, requestId, route),
    providerRequestId: meta.providerRequestId ?? null,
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

function isProviderTimeoutError(err: unknown, request: CompletionRequest): boolean {
  return err instanceof Error && err.name === "TimeoutError" && request.gatewayTimeoutSignal?.aborted === true;
}

function strictNexusBilling(request: CompletionRequest): CompletionRequest["nexusBilling"] | null {
  if (request.userId == null) return null;
  return request.nexusBilling?.mode === "strict_compute" ? request.nexusBilling : { mode: "strict_compute" };
}

function shouldUseStrictInferenceAccounting(request: CompletionRequest): boolean {
  if (!strictNexusBilling(request)) return false;
  // Controlled mocked test adapters are not production billable provider execution.
  // Explicit strict NEXUS requests and dedicated controlled acceptance tests still
  // exercise the full accounting lifecycle; ordinary test fixtures remain isolated
  // from immutable financial-evidence rows they were never designed to own.
  if (controlledGatewayTestRuntime() && !request.nexusBilling && request.enforceStrictAccountingInControlledTest !== true) return false;
  return true;
}

function controlledGatewayTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" || process.env.VITEST === "true";
}

function assertPlatformInferenceFunding(request: CompletionRequest, route: SelectedModelRoute): void {
  if (request.userId != null) return;
  const funding = request.platformFunding;
  if (!funding) {
    if (controlledGatewayTestRuntime()) return;
    throw new ComputeCreditError(402, "platform_inference_funding_required", "unattributed inference requires explicit platform-funded authorization with a bounded budget before provider execution");
  }
  if (!/^platform:[a-z0-9][a-z0-9_.:-]{1,120}$/.test(funding.budgetKey)) {
    throw new ComputeCreditError(400, "invalid_platform_inference_budget", "platform inference funding requires a governed platform budget key");
  }
  if (!funding.authorizationReference.trim()) {
    throw new ComputeCreditError(400, "platform_inference_authorization_required", "platform inference funding requires an authorization reference");
  }
  if (!Number.isSafeInteger(funding.maximumCostMicros) || funding.maximumCostMicros <= 0 || !Number.isSafeInteger(funding.budgetLimitMicros) || funding.budgetLimitMicros <= 0) {
    throw new ComputeCreditError(400, "invalid_platform_inference_cost_authority", "platform inference funding maximum operation cost and durable budget limit must be positive exact integer micro-dollars");
  }
  if (funding.maximumCostMicros > funding.budgetLimitMicros) {
    throw new ComputeCreditError(400, "invalid_platform_inference_cost_authority", "platform inference operation maximum cannot exceed the durable platform budget limit");
  }
  if (request.maxCostMicros != null && request.maxCostMicros > funding.maximumCostMicros) {
    throw new ComputeCreditError(400, "platform_inference_cost_authority_conflict", "inference request maximum cost exceeds the platform funding authorization");
  }
  const requiredMicros = request.maxCostMicros ?? route.estimatedCostMicros;
  if (requiredMicros != null && requiredMicros > funding.maximumCostMicros) {
    throw new ComputeCreditError(402, "platform_inference_budget_exceeded", "estimated inference cost exceeds the platform-funded operation budget");
  }
}

interface StrictInferenceAccountingState {
  reservation: ComputeCreditReservation;
  operationKey: string;
  maximumCostMicros: number;
  settlementAttempted: boolean;
}

interface PlatformInferenceAccountingState {
  operationKey: string;
  amountMicros: number;
  settlementAttempted: boolean;
}

async function preparePlatformInferenceAccounting(request: CompletionRequest, route: SelectedModelRoute, requestId: string): Promise<PlatformInferenceAccountingState | null> {
  if (request.userId != null || !request.platformFunding) return null;
  const funding = request.platformFunding;
  const amountMicros = request.maxCostMicros ?? route.estimatedCostMicros ?? funding.maximumCostMicros;
  if (!Number.isSafeInteger(amountMicros) || amountMicros <= 0) {
    throw new ComputeCreditError(400, "platform_inference_cost_authority_missing", "platform-funded inference requires a positive exact operation cost reservation");
  }
  if (amountMicros > funding.maximumCostMicros) {
    throw new ComputeCreditError(402, "platform_inference_budget_exceeded", "platform inference operation cost exceeds the authorized operation maximum");
  }
  const operationKey = `platform-inference:${requestId}`;
  await reservePlatformFunding({
    budgetKey: funding.budgetKey,
    authorizationReference: funding.authorizationReference,
    budgetLimitMicros: funding.budgetLimitMicros,
    operationKey,
    amountMicros,
    evidence: { requestId, model: route.model, resourceKind: "model_inference" },
  });
  return { operationKey, amountMicros, settlementAttempted: false };
}

async function settlePlatformInferenceAccounting(input: {
  state: PlatformInferenceAccountingState | null;
  actualCostUsd?: number | null;
  providerHttpStatus?: number | null;
  success: boolean;
  streamFinished?: boolean;
  errorMessage?: string | null;
  model?: string | null;
}): Promise<void> {
  const state = input.state;
  if (!state || state.settlementAttempted) return;
  state.settlementAttempted = true;
  const evidence = {
    providerHttpStatus: input.providerHttpStatus ?? null,
    success: input.success,
    streamFinished: input.streamFinished ?? null,
    errorMessage: input.errorMessage == null ? null : sanitizeProviderErrorText(input.errorMessage),
    model: input.model ?? null,
    providerCostUsd: input.actualCostUsd ?? null,
  };
  let outcome;
  if (!input.success && explicitNonbillableProviderRejection(input.providerHttpStatus ?? null)) {
    outcome = { kind: "nonbillable_rejected" as const, evidence };
  } else if (input.streamFinished === false) {
    outcome = { kind: "uncertain" as const, evidence: { ...evidence, reason: "interrupted stream makes final provider billing uncertain" } };
  } else if (!input.success) {
    outcome = { kind: "uncertain" as const, evidence: { ...evidence, reason: "provider execution outcome makes final billing uncertain" } };
  } else if (input.actualCostUsd == null) {
    outcome = { kind: "uncertain" as const, evidence: { ...evidence, reason: "provider response omitted authoritative final cost" } };
  } else {
    const actualMicros = usdToMicrosCeil(input.actualCostUsd);
    outcome = actualMicros == null
      ? { kind: "uncertain" as const, evidence: { ...evidence, reason: "provider cost could not be represented exactly" } }
      : { kind: "metered" as const, actualMicros, evidence };
  }
  try {
    await finalizePlatformFunding({ operationKey: state.operationKey, outcome });
  } catch (err) {
    logger.error({ err, operationKey: state.operationKey }, "Platform inference funding settlement failed; operation remains reserved for reconciliation");
  }
}

function expandedDecimalText(costUsd: number): string {
  const text = costUsd.toString().toLowerCase();
  if (!text.includes("e")) return text;
  const [mantissa, exponentText] = text.split("e");
  const exponent = Number(exponentText);
  if (!Number.isSafeInteger(exponent) || !mantissa) return text;
  const [wholeText, fractionText = ""] = mantissa.split(".");
  const digits = `${wholeText}${fractionText}`;
  const decimalPosition = wholeText.length + exponent;
  if (decimalPosition <= 0) return `0.${"0".repeat(-decimalPosition)}${digits}`;
  if (decimalPosition >= digits.length) return `${digits}${"0".repeat(decimalPosition - digits.length)}`;
  return `${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
}

export function usdToMicrosCeil(costUsd: number): number | null {
  if (!Number.isFinite(costUsd) || costUsd < 0) return null;
  const decimalText = expandedDecimalText(costUsd);
  if (!/^\d+(\.\d+)?$/.test(decimalText)) return null;
  const [wholeText, fractionText = ""] = decimalText.split(".");
  const whole = Number(wholeText);
  if (!Number.isSafeInteger(whole)) return null;
  const firstSixFractionDigits = Number((fractionText + "000000").slice(0, 6));
  const hasRemainderBeyondMicros = /[1-9]/.test(fractionText.slice(6));
  const micros = whole * 1_000_000 + firstSixFractionDigits + (hasRemainderBeyondMicros ? 1 : 0);
  return Number.isSafeInteger(micros) ? micros : null;
}

async function prepareStrictInferenceAccountingWithRejectionEvidence(request: CompletionRequest, route: SelectedModelRoute, requestId: string, startedAtMs: number): Promise<StrictInferenceAccountingState | null> {
  try {
    return await prepareStrictInferenceAccounting(request, route, requestId);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    try {
      await recordUsage(request, requestId, route, {
        model: route.model,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        success: false,
        errorMessage,
        latencyMs: Date.now() - startedAtMs,
        providerRequestId: null,
        cancelled: false,
      });
    } catch (logErr) {
      logger.error({ err: logErr, requestId }, "Failed to record strict inference preflight rejection");
    }
    throw err;
  }
}

async function prepareStrictInferenceAccounting(request: CompletionRequest, route: SelectedModelRoute, requestId: string): Promise<StrictInferenceAccountingState | null> {
  const strict = strictNexusBilling(request);
  if (!strict || !shouldUseStrictInferenceAccounting(request)) return null;
  if (request.userId == null) throw new ComputeCreditError(400, "nexus_billing_user_required", "strict NEXUS inference billing requires an authenticated numeric user attribution");
  if (typeof request.businessId === "number") {
    const businessContext = await resolveBusinessContext({ userId: request.userId, businessId: request.businessId });
    if (!businessContext) throw new ComputeCreditError(403, "untrusted_business_attribution", "strict NEXUS inference billing business attribution is not owned by the authenticated customer");
  }
  try {
    await assertCanSpendAi(request.userId);
  } catch (err) {
    if (!(err instanceof OutOfCreditsError)) throw err;
  }
  await ensureLegacyComputeCompatibility(request.userId);
  const operationKey = strict.operationKey?.trim() || `inference:${requestId}`;
  const configuredMaximum = strict.maximumCostMicros ?? request.maxCostMicros;
  if (configuredMaximum != null && (!Number.isSafeInteger(configuredMaximum) || configuredMaximum <= 0)) {
    throw new ComputeCreditError(400, "invalid_inference_cost_authority", "strict NEXUS inference maximum cost must be a positive exact integer number of micro-dollars");
  }
  if (strict.maximumCostMicros != null && request.maxCostMicros != null && strict.maximumCostMicros > request.maxCostMicros) {
    throw new ComputeCreditError(400, "inference_cost_authority_conflict", "strict NEXUS operation maximum cannot exceed the inference request maximum cost");
  }
  const amountMicrosInput = configuredMaximum ?? route.estimatedCostMicros;
  if (amountMicrosInput == null || !Number.isSafeInteger(amountMicrosInput) || amountMicrosInput <= 0) {
    throw new ComputeCreditError(400, "inference_cost_authority_missing", "strict NEXUS inference billing requires a positive estimated or configured maximum cost in exact micro-dollars");
  }
  const amountMicros = amountMicrosInput;
  const taskKey = strict.taskKey?.trim() || (request.missionId != null ? `mission:${String(request.missionId)}` : undefined);
  const reserved = await reserveComputeCreditsForOperation({
    userId: request.userId,
    businessId: typeof request.businessId === "number" ? request.businessId : null,
    providerId: "openrouter",
    resourceKind: strict.resourceKind ?? "model_inference",
    operationKey,
    taskKey,
    amountMicros,
    maximumAuthorizedCostMicros: configuredMaximum ?? amountMicros,
    idempotencyKey: `nexus-inference-reserve:${operationKey}`,
    ttlMs: Math.min(600_000, Math.max(60_000, defaultInferenceTimeoutMs() + 60_000)),
    metadata: {
      requestId,
      traceId: request.traceId ?? null,
      brainId: request.brainId ?? null,
      specialistRoleId: request.specialistRoleId ?? null,
      missionId: request.missionId == null ? null : String(request.missionId),
      estimatedCostMicros: route.estimatedCostMicros,
      routedModel: route.model,
      routingMode: route.routingMode,
    },
  });
  if (!reserved.authorized) {
    const statusCode = reserved.code === "insufficient_compute_credits" ? 402 : 403;
    throw new ComputeCreditError(statusCode, reserved.code ?? "nexus_billing_rejected", reserved.reason ?? "strict NEXUS inference billing authorization was rejected");
  }
  request.nexusReservationId = reserved.reservation.reservationId;
  return {
    reservation: reserved.reservation,
    operationKey,
    maximumCostMicros: amountMicros,
    settlementAttempted: false,
  };
}

function explicitNonbillableProviderRejection(status: number | null): boolean {
  return status != null && [400, 401, 402, 403, 404, 409, 413, 422, 429].includes(status);
}

async function settleStrictInferenceAccounting(input: {
  request: CompletionRequest;
  state: StrictInferenceAccountingState | null;
  startedAtMs: number;
  actualCostUsd?: number | null;
  providerHttpStatus?: number | null;
  providerRequestId?: string | null;
  success: boolean;
  streamFinished?: boolean;
  errorMessage?: string | null;
  model?: string | null;
  totalTokens?: number;
}): Promise<void> {
  const state = input.state;
  if (!state || state.settlementAttempted) return;
  state.settlementAttempted = true;
  const request = input.request;
  const providerStarted = request.nexusProviderExecutionStarted === true;
  const evidence: Record<string, unknown> = {
    requestId: request.requestId ?? null,
    providerRequestId: input.providerRequestId ?? null,
    providerHttpStatus: input.providerHttpStatus ?? null,
    model: input.model ?? null,
    success: input.success,
    errorMessage: input.errorMessage == null ? null : sanitizeProviderErrorText(input.errorMessage),
    providerCostUsd: input.actualCostUsd ?? null,
    costQuantization: "ceil_to_exact_micros",
  };
  let outcome;
  if (!providerStarted && request.nexusExecutionConflict) {
    return;
  }
  if (!providerStarted) {
    outcome = { kind: "nonbillable_rejected" as const, reason: "inference did not reach billable provider execution", evidence };
  } else if (!input.success && explicitNonbillableProviderRejection(input.providerHttpStatus ?? null)) {
    outcome = { kind: "nonbillable_rejected" as const, reason: `provider explicitly rejected inference before billable execution with status ${input.providerHttpStatus}`, evidence };
  } else if (input.streamFinished === false) {
    outcome = { kind: "uncertain" as const, reason: "interrupted inference stream makes final provider billing uncertain", evidence };
  } else if (input.actualCostUsd == null) {
    outcome = { kind: "uncertain" as const, reason: input.success ? "provider response omitted authoritative final cost" : "provider execution outcome makes final billing uncertain", evidence };
  } else {
    const actualCostMicros = usdToMicrosCeil(input.actualCostUsd);
    if (actualCostMicros == null) outcome = { kind: "uncertain" as const, reason: "provider cost could not be represented as exact micro-dollars", evidence };
    else outcome = { kind: "metered" as const, actualCostMicros, evidence: { ...evidence, actualCostMicros }, usageStatus: "metered" as const };
  }
  try {
    await finalizeComputeOperationReservation({
      userId: request.userId!,
      reservationId: state.reservation.reservationId,
      idempotencyKey: `nexus-inference-final:${state.operationKey}`,
      outcome,
      usageStartedAt: new Date(input.startedAtMs),
      usageEndedAt: new Date(),
      actorType: "system",
    });
  } catch (err) {
    logger.error({ err, requestId: request.requestId, reservationId: state.reservation.reservationId }, "Strict NEXUS inference settlement failed; reservation remains for reconciliation or expiration sweep");
  }
}

function assertInferenceExecutionAuthorized(request: CompletionRequest): void {
  if (request.userId != null) return;
  if (controlledGatewayTestRuntime()) return;
  if (!request.platformFunding) {
    throw new ComputeCreditError(402, "platform_inference_funding_required", "unattributed inference requires explicit platform-funded authorization with a bounded budget before provider execution");
  }
}

// ─── Streaming completion (async generator) ──────────────────────────────────

export async function* streamCompletion(request: CompletionRequest): AsyncGenerator<string> {
  const started = Date.now();
  const requestId = request.requestId ?? randomUUID();
  if (request.outputSchemaReference) throw new Error("Registered structured output validation is not executable through the streaming gateway path");
  request = applyDeadlineSignal({ ...request, requestId });
  const prepared = prepareMessages(request);
  await ensureModelCatalogLoaded();
  const route = resolveRoute(request, prepared.messages);
  recordInferenceRequest(route.estimatedCostMicros);
  const strictAccounting = await prepareStrictInferenceAccountingWithRejectionEvidence(request, route, requestId, started);
  assertPlatformInferenceFunding(request, route);
  const platformAccounting = await preparePlatformInferenceAccounting(request, route, requestId);

  logger.info({ model: route.model, userId: request.userId, requestId, streaming: true, priority: inferencePriority(request.priority), capability: route.capability }, "Sending streaming OpenRouter request");

  let fetchedStream: { response: Response; release: () => void };
  try {
    fetchedStream = await fetchWithRateLimitRecovery(completionBody(request, route, prepared.messages, true), request);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    await settleStrictInferenceAccounting({
      request,
      state: strictAccounting,
      startedAtMs: started,
      actualCostUsd: null,
      providerHttpStatus: null,
      providerRequestId: null,
      success: false,
      streamFinished: false,
      errorMessage,
      model: route.model,
      totalTokens: 0,
    });
    await settlePlatformInferenceAccounting({ state: platformAccounting, actualCostUsd: null, providerHttpStatus: null, success: false, streamFinished: false, errorMessage, model: route.model });
    throw err;
  }
  const { response, release: releaseStreamSlot } = fetchedStream;
  const providerHttpStatus = response.status;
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
        providerRequestId: response.headers.get("x-request-id"),
        cancelled: false,
      });
    } catch (logErr) {
      logger.error({ err: logErr }, "Failed to log failed streaming OpenRouter usage");
    }
    await settleStrictInferenceAccounting({
      request,
      state: strictAccounting,
      startedAtMs: started,
      actualCostUsd: null,
      providerHttpStatus,
      providerRequestId: response.headers.get("x-request-id"),
      success: false,
      streamFinished: false,
      errorMessage,
      model: route.model,
      totalTokens: 0,
    });
    await settlePlatformInferenceAccounting({ state: platformAccounting, actualCostUsd: null, providerHttpStatus, success: false, streamFinished: false, errorMessage, model: route.model });
    throw new Error(errorMessage);
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullContent = "";
  let finalUsage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number } | null = null;
  let servedModel: string | undefined;
  let providerRequestId: string | null = response.headers.get("x-request-id");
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
            id?: string;
            usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number };
          };

          if (parsed.id) providerRequestId = parsed.id;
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

    releaseStreamSlot();

    const actualCost = usageCost(finalUsage as unknown as Record<string, unknown> | undefined);
    await settleStrictInferenceAccounting({
      request,
      state: strictAccounting,
      startedAtMs: started,
      actualCostUsd: actualCost,
      providerHttpStatus,
      providerRequestId,
      success: success && streamFinished,
      streamFinished,
      errorMessage,
      model: billedModel,
      totalTokens,
    });
    await settlePlatformInferenceAccounting({ state: platformAccounting, actualCostUsd: actualCost, providerHttpStatus, success: success && streamFinished, streamFinished, errorMessage, model: billedModel });
    try {
      await recordUsage(request, requestId, route, {
        model: billedModel,
        promptTokens: finalUsage?.prompt_tokens ?? 0,
        completionTokens: finalUsage?.completion_tokens ?? 0,
        totalTokens,
        actualCost,
        success: success && streamFinished,
        errorMessage,
        latencyMs,
        providerRequestId,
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
  request = applyOutputSchemaReference(applyDeadlineSignal({ ...request, requestId }));
  const prepared = prepareMessages(request);
  await ensureModelCatalogLoaded();
  const route = resolveRoute(request, prepared.messages);
  recordInferenceRequest(route.estimatedCostMicros);
  const strictAccounting = await prepareStrictInferenceAccountingWithRejectionEvidence(request, route, requestId, started);
  assertPlatformInferenceFunding(request, route);
  const platformAccounting = await preparePlatformInferenceAccounting(request, route, requestId);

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
  let failedProviderRequestId: string | null = null;
  let providerHttpStatus: number | null = null;

  try {
    const fetched = await fetchWithRateLimitRecovery(completionBody(request, route, prepared.messages, false), request);
    const { response } = fetched;
    releaseCompletionSlot = fetched.release;
    providerHttpStatus = response.status;

    if (!response.ok) {
      failedProviderRequestId = response.headers.get("x-request-id");
      const errBody = sanitizeProviderErrorText(await response.text());
      throw new Error(`OpenRouter API error ${response.status}: ${errBody}`);
    }

    let data: {
      choices: Array<{ message: { content: string | null; tool_calls?: ToolCall[]; annotations?: Array<{ type: string; url_citation?: { url: string; title?: string } }> } }>;
      citations?: string[];
      model: string;
      id?: string;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; cost?: number };
    };
    data = await response.json() as typeof data;
    const providerRequestId = typeof data.id === "string" ? data.id : response.headers.get("x-request-id");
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
      providerRequestId,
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

    validateRegisteredOutput(request, content);

    return result;
  } catch (err) {
    success = false;
    cancelled = isAbortError(err);
    errorMessage = err instanceof Error ? err.message : String(err);
    logger.error({ err: sanitizeProviderErrorText(errorMessage), requestId }, "OpenRouter completion failed");
    throw err;
  } finally {
    await settleStrictInferenceAccounting({
      request,
      state: strictAccounting,
      startedAtMs: started,
      actualCostUsd: result?.actualCost != null ? Number(result.actualCost) : null,
      providerHttpStatus,
      providerRequestId: result?.providerRequestId ?? failedProviderRequestId,
      success,
      errorMessage,
      model: result?.model ?? route.model,
      totalTokens: result?.totalTokens ?? 0,
    });
    await settlePlatformInferenceAccounting({
      state: platformAccounting,
      actualCostUsd: result?.actualCost != null ? Number(result.actualCost) : null,
      providerHttpStatus,
      success,
      errorMessage,
      model: result?.model ?? route.model,
    });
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
        providerRequestId: result?.providerRequestId ?? failedProviderRequestId,
        cancelled,
      });
    } catch (logErr) {
      logger.error({ err: logErr }, "Failed to log OpenRouter usage");
    }
  }
}

// ─── Unified ASCENSION inference execution adapter ───────────────────────────
// Serializes governed cognitive-contract requests into the existing centralized
// gateway. Unsupported features fail closed instead of being silently ignored.

function requiredNumericUnifiedId(value: UnifiedInferenceRequest["context"]["userId"], field: string): number | undefined {
  if (value == null) return undefined;
  if (typeof value === "number") return value;
  throw new Error(`Unified inference ${field} must be numeric for the current billing and ownership ledger; refusing to drop attribution`);
}

export async function completeUnifiedInference(input: unknown): Promise<CompletionResult> {
  const unified = unifiedInferenceRequestSchema.parse(input);
  if (unified.streaming) {
    throw new Error("Unified streaming inference is not executable through the non-streaming adapter; use streamCompletion with the same routing metadata");
  }
  const unsupportedInputModalities = unified.inputModalities.filter((modality) => modality !== "text");
  if (unsupportedInputModalities.length > 0) {
    throw new Error(`Unified text adapter cannot execute input modalities without explicit governed transport: ${unsupportedInputModalities.join(", ")}`);
  }
  const unsupportedOutputModalities = unified.outputModalities.filter((modality) => modality !== "text" && modality !== "structured");
  if (unsupportedOutputModalities.length > 0) {
    throw new Error(`Unified chat inference cannot execute output modalities: ${unsupportedOutputModalities.join(", ")}`);
  }
  if (unified.outputModalities.includes("structured") && !unified.outputSchemaReference) {
    throw new Error("Structured unified inference requires a registered outputSchemaReference");
  }
  if (unified.modelSelectionMode === "manual" && !unified.requestedModel) throw new Error("Manual model selection requires requestedModel");
  if (unified.modelSelectionMode === "manual_chain" && !unified.requestedModelChain?.length) throw new Error("Manual chain selection requires a non-empty requestedModelChain");
  if (unified.modelSelectionMode === "profile" && !unified.routingProfile) throw new Error("Profile model selection requires routingProfile");
  if (unified.requiredModelCapabilities.length > 1 && !unified.routingProfile) {
    throw new Error("Multiple required model capabilities require an explicit routing profile");
  }
  if (unified.authority.maxCostMicros != null && unified.maxCostMicros != null && unified.maxCostMicros > unified.authority.maxCostMicros) {
    throw new Error("Unified inference request exceeds the maximum cost carried by its execution authority");
  }
  if (unified.authority.nexusBillingMode === "strict_nexus_compute" && unified.authority.financialActionsAllowed !== true) {
    throw new Error("Strict NEXUS compute inference billing requires explicit financial execution authority");
  }

  const outputSchema = unified.outputSchemaReference ? UNIFIED_OUTPUT_SCHEMAS[unified.outputSchemaReference] : undefined;
  const completionRequest: CompletionRequest = {
    model: unified.modelSelectionMode === "manual" ? unified.requestedModel : undefined,
    models: unified.modelSelectionMode === "manual_chain" ? unified.requestedModelChain : undefined,
    capability: unified.requiredModelCapabilities[0],
    routingProfile: unified.routingProfile,
    prompt: unified.inputText,
    messages: unified.inputMessages,
    systemPrompt: unified.systemPrompt,
    userId: requiredNumericUnifiedId(unified.context.userId, "userId"),
    tenantId: unified.context.tenantId,
    businessId: requiredNumericUnifiedId(unified.context.businessId, "businessId"),
    projectId: unified.context.projectId,
    missionId: unified.context.missionId,
    traceId: unified.context.traceId,
    brainId: unified.brainId,
    specialistRoleId: unified.specialistRoleId,
    taskClassification: unified.taskClassification,
    dataSensitivity: unified.dataSensitivity,
    maxCostMicros: unified.maxCostMicros ?? unified.authority.maxCostMicros,
    nexusBilling: unified.authority.nexusBillingMode === "strict_nexus_compute"
      ? {
        mode: "strict_compute",
        operationKey: unified.authority.nexusOperationKey,
        taskKey: unified.authority.nexusTaskKey,
        maximumCostMicros: unified.maxCostMicros ?? unified.authority.maxCostMicros,
      }
      : undefined,
    deadlineAt: unified.deadlineAt,
    outputSchemaReference: unified.outputSchemaReference,
    retryPolicy: unified.retryPolicy,
    requestId: unified.context.requestId,
    parentRequestId: unified.context.parentTaskId,
    reasoning: unified.reasoningPreference,
    maxTokens: unified.maxOutputTokens,
    maxContextChars: unified.maxInputChars,
  };

  if (!outputSchema) return complete(completionRequest);
  const structured = await completeStructured({
    ...completionRequest,
    schemaName: unified.outputSchemaReference!,
    schema: outputSchema,
    strict: true,
  });
  return structured;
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
    responseFormat: completionRequest.responseFormat ?? jsonSchemaResponseFormat(schemaName, schema, strict),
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
