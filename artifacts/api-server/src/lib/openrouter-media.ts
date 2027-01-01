// Speech-to-text, text-to-speech and image generation through OpenRouter's media
// endpoints, with the same credit gate, deduction and usage logging as chat completions.
import { db, openrouterUsageTable } from "@workspace/db";
import { logger } from "./logger";
import { randomUUID } from "node:crypto";
import { beginComputeOperationExecution, ComputeCreditError, ensureLegacyComputeCompatibility, finalizeComputeOperationReservation, reserveComputeCreditsForOperation } from "./compute/credits";
import { resolveBusinessContext } from "./business-context";
import { usdToMicrosCeil } from "./openrouter";
import { assertCanSpendAi, OutOfCreditsError } from "./credits";
import { MEDIA_MODELS } from "./models";
import { ensureModelCatalogLoaded, getCachedModelCatalog, type ModelModality } from "./model-catalog";
import { recordInferenceRequest } from "./cognitive-foundation/inference-budget";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const MEDIA_TIMEOUT_MS = (() => {
  const n = Number(process.env.OPENROUTER_MEDIA_TIMEOUT_MS ?? 120_000);
  return Number.isFinite(n) ? Math.max(1_000, Math.min(600_000, Math.round(n))) : 120_000;
})();

// Used when OpenRouter does not report a cost for the call.
const FALLBACK_USD = { transcription: 0.01, speech: 0.015, image: 0.04 } as const;
// The speech endpoint returns raw audio with no usage block, so bill by input length
// at Deepgram Aura-2's $30 per million characters.
const SPEECH_USD_PER_MILLION_CHARS = 30;
const MIN_SPEECH_USD = 0.001;
// Multiply before dividing to avoid float error that rounds up a credit.
export const speechCostUsd = (text: string): number =>
  Math.max(MIN_SPEECH_USD, (text.length * SPEECH_USD_PER_MILLION_CHARS) / 1_000_000);
type MediaKind = keyof typeof FALLBACK_USD;

export class MediaProviderError extends Error {
  constructor(public status: number, public providerRequestId: string | null = null) {
    super(`OpenRouter media request failed (${status})`);
  }
}

const MEDIA_MODALITY_REQUIREMENTS: Record<MediaKind, { input: ModelModality[]; output: ModelModality[] }> = {
  transcription: { input: ["audio"], output: ["text"] },
  speech: { input: ["text"], output: ["audio"] },
  image: { input: ["text"], output: ["image"] },
};

async function assertCatalogApprovedMediaRoute(kind: MediaKind, model: string): Promise<void> {
  await ensureModelCatalogLoaded();
  const catalog = getCachedModelCatalog();
  const entry = catalog.models.find((candidate) => candidate.modelId === model);
  if (!entry || entry.availability === "unavailable") {
    throw new Error(`OpenRouter media model ${model} is not available in the centralized catalog`);
  }
  const requirements = MEDIA_MODALITY_REQUIREMENTS[kind];
  for (const modality of requirements.input) {
    if (!entry.inputModalities.includes(modality)) throw new Error(`OpenRouter media model ${model} does not accept ${modality} input in the centralized catalog`);
  }
  for (const modality of requirements.output) {
    if (!entry.outputModalities.includes(modality)) throw new Error(`OpenRouter media model ${model} does not produce ${modality} output in the centralized catalog`);
  }
}

async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const apiKey = process.env["OPENROUTER_API_KEY"];
  if (!apiKey) throw new Error("OPENROUTER_API_KEY environment variable is not set");
  const timeoutSignal = AbortSignal.timeout(MEDIA_TIMEOUT_MS);
  const response = await fetch(`${OPENROUTER_BASE_URL}${path}`, {
    method: "POST",
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env["APP_URL"] ?? "https://sbep.replit.app",
      "X-Title": "SBEP - Starks Blueprint Execution Platform",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    // Provider error bodies can echo request details; log the status only.
    logger.warn({ path, status: response.status }, "OpenRouter media request failed");
    throw new MediaProviderError(response.status, response.headers.get("x-request-id"));
  }
  return response;
}


export interface MediaUsageAttribution {
  systemInstanceId?: number;
  businessId?: number;
  projectId?: string | number;
  missionId?: string | number;
  ashSubsystem?: string;
  agentId?: string | number;
  omegaDepartment?: string;
  requestId?: string;
  parentRequestId?: string;
  priority?: "high" | "normal" | "low";
  latencyMs?: number;
  enforceStrictAccountingInControlledTest?: boolean;
}

type MediaCostEvidence = { usd?: number; costSource?: "actual" | "estimated"; providerRequestId?: string | null };

async function record(kind: MediaKind, model: string, userId: number | undefined, evidence: MediaCostEvidence | undefined, success: boolean, attribution: MediaUsageAttribution = {}): Promise<void> {
  const cost = evidence?.usd ?? FALLBACK_USD[kind];
  const costSource = !success ? "unavailable" : evidence?.costSource ?? "estimated";
  await db
    .insert(openrouterUsageTable)
    .values({
      userId: userId ?? null,
      systemInstanceId: attribution.systemInstanceId ?? null,
      businessId: attribution.businessId ?? null,
      projectId: attribution.projectId == null ? null : String(attribution.projectId),
      missionId: attribution.missionId == null ? null : String(attribution.missionId),
      ashSubsystem: attribution.ashSubsystem ?? null,
      agentId: attribution.agentId == null ? null : String(attribution.agentId),
      omegaDepartment: attribution.omegaDepartment ?? null,
      requestId: attribution.requestId ?? null,
      providerRequestId: evidence?.providerRequestId ?? null,
      parentRequestId: attribution.parentRequestId ?? null,
      priority: attribution.priority ?? "normal",
      latencyMs: attribution.latencyMs == null ? null : Math.round(attribution.latencyMs),
      capability: kind === "transcription" ? "speech_to_text" : kind === "speech" ? "text_to_speech" : "image_generation",
      routingMode: "manual",
      model,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCost: success && costSource === "estimated" ? String(cost) : null,
      actualCost: success && costSource === "actual" ? String(cost) : null,
      costSource,
      success: success ? "true" : "false",
      errorMessage: success ? null : `${kind} failed`,
    })
    .catch((err) => logger.error({ err }, "Failed to log OpenRouter media usage"));
}

function estimateMediaCostMicros(kind: MediaKind, text?: string): number {
  const usd = kind === "speech" && text != null ? speechCostUsd(text) : FALLBACK_USD[kind];
  return Math.ceil(usd * 1_000_000);
}

function controlledMediaTestRuntime(): boolean {
  return process.env.NODE_ENV === "test" || process.env.VITEST === "true";
}

interface StrictMediaAccountingState {
  userId: number;
  reservationId: string;
  operationKey: string;
  settlementAttempted: boolean;
}

function explicitNonbillableMediaRejection(status: number | null): boolean {
  return status != null && status >= 400 && status < 500;
}

async function prepareStrictMediaAccounting(input: {
  kind: MediaKind;
  model: string;
  userId: number | undefined;
  attribution: MediaUsageAttribution;
  requestId: string;
  estimatedCostMicros: number;
}): Promise<StrictMediaAccountingState | null> {
  if (input.userId == null) {
    if (controlledMediaTestRuntime()) return null;
    throw new ComputeCreditError(402, "media_billing_user_required", "customer media generation requires authenticated strict NEXUS billing attribution");
  }
  if (controlledMediaTestRuntime() && input.attribution.enforceStrictAccountingInControlledTest !== true) return null;
  if (!Number.isSafeInteger(input.estimatedCostMicros) || input.estimatedCostMicros <= 0) {
    throw new ComputeCreditError(400, "media_cost_authority_missing", "media generation requires a positive exact maximum cost in micro-dollars");
  }
  if (typeof input.attribution.businessId === "number") {
    const businessContext = await resolveBusinessContext({ userId: input.userId, businessId: input.attribution.businessId });
    if (!businessContext) throw new ComputeCreditError(403, "untrusted_business_attribution", "strict NEXUS media billing business attribution is not owned by the authenticated customer");
  }
  try {
    await assertCanSpendAi(input.userId);
  } catch (err) {
    if (!(err instanceof OutOfCreditsError)) throw err;
  }
  await ensureLegacyComputeCompatibility(input.userId);
  const operationKey = `media:${input.kind}:${input.requestId}`;
  const reserved = await reserveComputeCreditsForOperation({
    userId: input.userId,
    businessId: typeof input.attribution.businessId === "number" ? input.attribution.businessId : null,
    providerId: "openrouter",
    resourceKind: `media_${input.kind}`,
    operationKey,
    taskKey: input.attribution.missionId == null ? undefined : `mission:${String(input.attribution.missionId)}`,
    amountMicros: input.estimatedCostMicros,
    maximumAuthorizedCostMicros: input.estimatedCostMicros,
    idempotencyKey: `nexus-media-reserve:${operationKey}`,
    ttlMs: Math.min(600_000, MEDIA_TIMEOUT_MS + 60_000),
    metadata: {
      requestId: input.requestId,
      mediaKind: input.kind,
      model: input.model,
      estimatedCostMicros: input.estimatedCostMicros,
      ashSubsystem: input.attribution.ashSubsystem ?? null,
      agentId: input.attribution.agentId == null ? null : String(input.attribution.agentId),
    },
  });
  if (!reserved.authorized) {
    const statusCode = reserved.code === "insufficient_compute_credits" ? 402 : 403;
    throw new ComputeCreditError(statusCode, reserved.code ?? "media_billing_rejected", reserved.reason ?? "strict NEXUS media billing authorization was rejected");
  }
  return { userId: input.userId, reservationId: reserved.reservation.reservationId, operationKey, settlementAttempted: false };
}

async function settleStrictMediaAccounting(input: {
  state: StrictMediaAccountingState | null;
  kind: MediaKind;
  model: string;
  startedAtMs: number;
  success: boolean;
  costUsd?: number;
  costSource?: "actual" | "estimated";
  providerRequestId?: string | null;
  providerHttpStatus?: number | null;
  errorMessage?: string;
}): Promise<void> {
  const state = input.state;
  if (!state || state.settlementAttempted) return;
  state.settlementAttempted = true;
  const evidence = {
    mediaKind: input.kind,
    model: input.model,
    success: input.success,
    providerRequestId: input.providerRequestId ?? null,
    providerHttpStatus: input.providerHttpStatus ?? null,
    providerCostUsd: input.costUsd ?? null,
    costSource: input.costSource ?? null,
    errorMessage: input.errorMessage?.slice(0, 300) ?? null,
  };
  let outcome;
  if (!input.success && explicitNonbillableMediaRejection(input.providerHttpStatus ?? null)) {
    outcome = { kind: "nonbillable_rejected" as const, reason: `provider explicitly rejected media generation before billable execution with status ${input.providerHttpStatus}`, evidence };
  } else if (!input.success) {
    outcome = { kind: "uncertain" as const, reason: "media provider execution outcome makes final billing uncertain", evidence };
  } else {
    const deterministicSpeechRateCard = input.kind === "speech" && input.costSource === "estimated" && typeof input.costUsd === "number";
    const authoritativeActual = input.costSource === "actual" && typeof input.costUsd === "number";
    const actualCostMicros = authoritativeActual || deterministicSpeechRateCard ? usdToMicrosCeil(input.costUsd!) : null;
    if (actualCostMicros == null) {
      outcome = { kind: "uncertain" as const, reason: "media provider response omitted authoritative final cost", evidence };
    } else {
      outcome = { kind: "metered" as const, actualCostMicros, evidence: { ...evidence, actualCostMicros, costBasis: authoritativeActual ? "provider_reported_actual" : "deterministic_speech_rate_card" }, usageStatus: "metered" as const };
    }
  }
  try {
    await finalizeComputeOperationReservation({
      userId: state.userId,
      reservationId: state.reservationId,
      idempotencyKey: `nexus-media-final:${state.operationKey}`,
      outcome,
      usageStartedAt: new Date(input.startedAtMs),
      usageEndedAt: new Date(),
      actorType: "system",
    });
  } catch (err) {
    logger.error({ err, reservationId: state.reservationId, mediaKind: input.kind }, "Strict NEXUS media settlement failed; reservation remains for reconciliation");
  }
}

async function run<T>(kind: MediaKind, model: string, userId: number | undefined, attribution: MediaUsageAttribution, estimatedCostMicros: number, call: () => Promise<{ value: T } & MediaCostEvidence>): Promise<T> {
  await assertCatalogApprovedMediaRoute(kind, model);
  recordInferenceRequest(estimatedCostMicros);
  const requestId = attribution.requestId ?? randomUUID();
  const strictAccounting = await prepareStrictMediaAccounting({ kind, model, userId, attribution, requestId, estimatedCostMicros });
  const started = Date.now();
  if (strictAccounting) {
    await beginComputeOperationExecution({ userId: strictAccounting.userId, reservationId: strictAccounting.reservationId, executionReference: requestId });
  }
  try {
    const { value, usd, costSource, providerRequestId } = await call();
    await record(kind, model, userId, { usd, costSource, providerRequestId }, true, { ...attribution, requestId, latencyMs: Date.now() - started });
    await settleStrictMediaAccounting({ state: strictAccounting, kind, model, startedAtMs: started, success: true, costUsd: usd, costSource, providerRequestId });
    return value;
  } catch (err) {
    const providerStatus = err instanceof MediaProviderError ? err.status : null;
    const providerRequestId = err instanceof MediaProviderError ? err.providerRequestId : null;
    await record(kind, model, userId, err instanceof MediaProviderError ? { providerRequestId } : undefined, false, { ...attribution, requestId, latencyMs: Date.now() - started });
    await settleStrictMediaAccounting({ state: strictAccounting, kind, model, startedAtMs: started, success: false, providerHttpStatus: providerStatus, providerRequestId, errorMessage: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

/** Container format from the file's leading bytes, for uploads sent as octet-stream. */
function sniffAudioFormat(audio: Buffer): string | null {
  const ascii = (start: number, end: number) => audio.subarray(start, end).toString("latin1");
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (audio.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "webm";
  if (ascii(0, 4) === "OggS") return "ogg";
  if (ascii(0, 4) === "fLaC") return "flac";
  if (ascii(4, 8) === "ftyp") return "m4a";
  if (ascii(0, 3) === "ID3" || (audio[0] === 0xff && ((audio[1] ?? 0) & 0xe0) === 0xe0)) {
    // 0xFFF1/0xFFF9 is an ADTS AAC frame; other 0xFFEx/0xFFFx syncs are MPEG audio.
    return ((audio[1] ?? 0) & 0xf6) === 0xf0 ? "aac" : "mp3";
  }
  return null;
}

/** Maps an uploaded audio MIME type (or, failing that, its bytes) to OpenRouter's `input_audio.format`. */
export function audioFormatFor(mimeType: string | undefined, audio?: Buffer): string {
  const m = (mimeType ?? "").toLowerCase();
  if (!m.startsWith("audio/") && audio) {
    const sniffed = sniffAudioFormat(audio);
    if (sniffed) return sniffed;
  }
  if (m.includes("webm")) return "webm";
  if (m.includes("ogg")) return "ogg";
  if (m.includes("wav")) return "wav";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("flac")) return "flac";
  if (m.includes("aac")) return "aac";
  return "m4a";
}

export function transcribeAudio(opts: { audio: Buffer; format: string; userId?: number; language?: string; signal?: AbortSignal; attribution?: MediaUsageAttribution }): Promise<string> {
  const model = MEDIA_MODELS.transcription;
  return run("transcription", model, opts.userId, opts.attribution ?? {}, estimateMediaCostMicros("transcription"), async () => {
    const res = await post("/audio/transcriptions", {
      model,
      input_audio: { data: opts.audio.toString("base64"), format: opts.format },
      ...(opts.language ? { language: opts.language } : {}),
    }, opts.signal);
    const data = (await res.json()) as { text?: string; usage?: { cost?: number } };
    return { value: data.text ?? "", usd: data.usage?.cost, costSource: typeof data.usage?.cost === "number" ? "actual" : "estimated", providerRequestId: res.headers.get("x-request-id") };
  });
}

// Callers use OpenAI voice names; Aura-2 has its own catalog. Aura-2 names pass through.
const AURA_VOICES: Record<string, string> = {
  alloy: "aura-2-thalia-en",
  echo: "aura-2-arcas-en",
  fable: "aura-2-draco-en",
  onyx: "aura-2-orion-en",
  nova: "aura-2-luna-en",
  shimmer: "aura-2-asteria-en",
  ash: "aura-2-apollo-en",
  coral: "aura-2-cora-en",
  sage: "aura-2-athena-en",
};
export const speechVoice = (voice: string): string =>
  voice.startsWith("aura-2-") ? voice : AURA_VOICES[voice.toLowerCase()] ?? AURA_VOICES.onyx;

export function synthesizeSpeech(opts: { text: string; voice: string; userId?: number; instructions?: string; signal?: AbortSignal; attribution?: MediaUsageAttribution }): Promise<Buffer> {
  const model = MEDIA_MODELS.speech;
  return run("speech", model, opts.userId, opts.attribution ?? {}, estimateMediaCostMicros("speech", opts.text), async () => {
    const res = await post("/audio/speech", {
      model,
      input: opts.text,
      voice: speechVoice(opts.voice),
      response_format: "mp3",
      ...(opts.instructions ? { instructions: opts.instructions } : {}),
    }, opts.signal);
    return { value: Buffer.from(await res.arrayBuffer()), usd: speechCostUsd(opts.text), costSource: "estimated", providerRequestId: res.headers.get("x-request-id") };
  });
}

export function generateImage(opts: { prompt: string; aspectRatio?: string; userId?: number; attribution?: MediaUsageAttribution }): Promise<{ b64: string; revisedPrompt?: string }> {
  const model = MEDIA_MODELS.image;
  return run("image", model, opts.userId, opts.attribution ?? {}, estimateMediaCostMicros("image"), async () => {
    const res = await post("/images", { model, prompt: opts.prompt, n: 1, ...(opts.aspectRatio ? { aspect_ratio: opts.aspectRatio } : {}) });
    const data = (await res.json()) as { data?: Array<{ b64_json?: string; revised_prompt?: string }>; usage?: { cost?: number } };
    const image = data.data?.[0];
    if (!image?.b64_json) throw new MediaProviderError(502);
    return { value: { b64: image.b64_json, revisedPrompt: image.revised_prompt }, usd: data.usage?.cost, costSource: typeof data.usage?.cost === "number" ? "actual" : "estimated", providerRequestId: res.headers.get("x-request-id") };
  });
}
