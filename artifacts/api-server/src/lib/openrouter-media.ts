// Speech-to-text, text-to-speech and image generation through OpenRouter's media
// endpoints, with the same credit gate, deduction and usage logging as chat completions.
import { db, openrouterUsageTable, creditUsageEventsTable } from "@workspace/db";
import { logger } from "./logger";
import { deductForUsage, creditsForUsd, assertCanSpendAi } from "./credits";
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

async function assertCanSpend(userId: number | undefined): Promise<void> {
  if (userId == null) return;
  await assertCanSpendAi(userId);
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
}

type MediaCostEvidence = { usd?: number; costSource?: "actual" | "estimated"; providerRequestId?: string | null };

async function record(kind: MediaKind, model: string, userId: number | undefined, evidence: MediaCostEvidence | undefined, success: boolean, attribution: MediaUsageAttribution = {}): Promise<void> {
  const cost = evidence?.usd ?? FALLBACK_USD[kind];
  const costSource = !success ? "unavailable" : evidence?.costSource ?? "estimated";
  if (userId != null && success) {
    const credits = creditsForUsd(cost);
    try {
      await deductForUsage(userId, 0, model, credits);
      db.insert(creditUsageEventsTable)
        .values({ userId, eventType: `ai_${kind}`, creditsConsumed: credits, tokensUsed: 0, model })
        .catch(() => {});
    } catch (err) {
      logger.error({ alert: "CREDIT_DEDUCTION_FAILED", err, userId, model, kind }, "Media credit deduction failed");
    }
  }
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

async function run<T>(kind: MediaKind, model: string, userId: number | undefined, attribution: MediaUsageAttribution, estimatedCostMicros: number, call: () => Promise<{ value: T } & MediaCostEvidence>): Promise<T> {
  await assertCanSpend(userId);
  await assertCatalogApprovedMediaRoute(kind, model);
  recordInferenceRequest(estimatedCostMicros);
  const started = Date.now();
  try {
    const { value, usd, costSource, providerRequestId } = await call();
    await record(kind, model, userId, { usd, costSource, providerRequestId }, true, { ...attribution, latencyMs: Date.now() - started });
    return value;
  } catch (err) {
    await record(kind, model, userId, err instanceof MediaProviderError ? { providerRequestId: err.providerRequestId } : undefined, false, { ...attribution, latencyMs: Date.now() - started });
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
