import { OutOfCreditsError, DailyAiLimitError } from "../lib/credits";
import { Router, type IRouter } from "express";
import { requireAuthActive } from "../lib/auth";
import { z } from "zod";
import { db, pool, generatedFilesTable, runtimeJobsTable } from "@workspace/db";
import { eq, and, inArray, desc } from "drizzle-orm";
import { generateImage, synthesizeSpeech } from "../lib/openrouter-media";
import { storeMedia } from "../lib/media-store";

const OPENAI_TTS_VOICES = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"] as const;
type OpenAiTtsVoice = (typeof OPENAI_TTS_VOICES)[number];

function mapVoiceStyleToOpenAi(style: string): OpenAiTtsVoice {
  const s = style.toLowerCase();
  if (s.includes("warm") || s.includes("narrator")) return "fable";
  if (s.includes("professional") || s.includes("authoritative")) return "onyx";
  if (s.includes("energetic")) return "shimmer";
  if (s.includes("calm")) return "nova";
  if (s.includes("friendly")) return "alloy";
  return OPENAI_TTS_VOICES.find(v => v === s) ?? "alloy";
}

const router: IRouter = Router();

// Save completed media to generated_files
async function saveMediaFile(
  userId: number,
  name: string,
  fileType: "video" | "audio" | "image",
  content: string,
  description: string,
  sessionId?: string,
): Promise<number> {
  const [row] = await db.insert(generatedFilesTable).values({
    userId,
    name,
    fileType,
    content,
    description,
    sessionId: sessionId ?? null,
  }).returning({ id: generatedFilesTable.id });
  return row!.id;
}

// Pixel sizes are model-specific (gpt-image-1 rejects 1792x1024); OpenRouter
// clamps a normalized aspect ratio to whatever the model supports.
const ASPECT_FOR_SIZE = { "1024x1024": "1:1", "1792x1024": "16:9", "1024x1792": "9:16" } as const;

// ─── POST /api/media-gen/image ────────────────────────────────────────────────

router.post("/media-gen/image", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    prompt: z.string().min(1).max(1000),
    style: z.string().optional().default("photorealistic"),
    size: z.enum(["1024x1024", "1792x1024", "1024x1792"]).optional().default("1024x1024"),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const { prompt, style, size } = parsed.data;
  try {
    const enhancedPrompt = style && style !== "photorealistic"
      ? `${prompt}, ${style} style, high quality, professional`
      : `${prompt}, photorealistic, ultra-detailed, professional quality`;

    let image: { b64: string; revisedPrompt?: string };
    try {
      image = await generateImage({ prompt: enhancedPrompt, aspectRatio: ASPECT_FOR_SIZE[size], userId, attribution: { ashSubsystem: "media_generation", agentId: "image_generation" } });
    } catch (err) {
      if (err instanceof DailyAiLimitError) {
        res.status(429).json({ error: err.message, code: "daily_ai_limit" });
        return;
      }
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({ error: "Out of credits" });
        return;
      }
      req.log.warn({ err: err instanceof Error ? err.message : String(err) }, "OpenRouter image gen failed");
      res.status(502).json({ error: "Image generation failed" });
      return;
    }
    const imageUrl = await storeMedia(userId, Buffer.from(image.b64, "base64"), "image/png");
    const revisedPrompt = image.revisedPrompt;

    // Save URL to generated_files so it appears in the media gallery
    await saveMediaFile(
      userId,
      `image-${Date.now()}.png`,
      "image",
      imageUrl,
      revisedPrompt ?? enhancedPrompt,
    );

    res.json({
      url: imageUrl,
      prompt: revisedPrompt ?? enhancedPrompt,
      originalPrompt: prompt,
      style,
      size,
    });
  } catch (err) {
    req.log.error({ err }, "Image generation error");
    res.status(500).json({ error: "Image generation failed" });
  }
});

// ─── POST /api/media-gen/video ────────────────────────────────────────────────

router.post("/media-gen/video", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    prompt: z.string().min(1).max(1000),
    aspectRatio: z.enum(["16:9", "9:16"]).optional().default("9:16"),
    durationSeconds: z.number().int().min(4).max(10).optional().default(6),
    script: z.string().optional(),
    style: z.string().optional(),
    avatarId: z.string().optional(),
    voiceId: z.string().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  // ASCENSION inference-gateway rule: video generation is model inference and
  // may not bypass the centralized OpenRouter gateway through HeyGen, Runway,
  // or user-supplied provider keys. OpenRouter does not currently expose an
  // approved video-generation execution adapter in this codebase, so this
  // modality fails closed until an owner-reviewed OpenRouter route exists.
  const { prompt, aspectRatio, durationSeconds } = parsed.data;
  res.status(501).json({
    status: "unsupported",
    code: "openrouter_video_unavailable",
    error: "Video generation is not available through the approved OpenRouter gateway yet",
    message: "Video generation is disabled because direct HeyGen/Runway inference is prohibited and no owner-approved OpenRouter video modality route is currently implemented.",
    prompt,
    aspectRatio,
    durationSeconds,
  });
});

// ─── GET /api/media-gen/jobs/:jobId — poll provider + update DB ───────────────

router.get("/media-gen/jobs/:jobId", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const jobId = req.params["jobId"]!;

  const [job] = await db
    .select()
    .from(runtimeJobsTable)
    .where(eq(runtimeJobsTable.jobId, jobId))
    .limit(1);

  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }

  const payload = job.payload as Record<string, unknown>;

  if (payload.userId !== userId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Already settled — return stored result
  if (job.status === "completed" || job.status === "failed") {
    const result = job.result as Record<string, unknown> | null;
    res.json({
      jobId,
      status: job.status,
      provider: payload.provider,
      mediaUrl: result?.mediaUrl ?? null,
      thumbnailUrl: result?.thumbnailUrl ?? null,
      fileId: result?.fileId ?? null,
      error: job.error,
      completedAt: job.completedAt,
    });
    return;
  }

  // Poll provider for current status
  const provider = payload.provider as string;
  const providerJobId = payload.providerJobId as string;

  try {
    if (provider === "heygen" || provider === "runway") {
      // Direct HeyGen/Runway inference and credential use are prohibited. Legacy
      // jobs are not contacted or mutated here; clients receive an explicit
      // terminal incompatibility response instead of silently polling forever.
      res.status(410).json({
        jobId,
        status: "unsupported",
        error: "legacy_direct_provider_status_disabled",
        message: "This legacy direct-provider media job can no longer be polled. Video generation is unavailable until an owner-approved OpenRouter media route exists.",
      });
      return;
    }

    // ── ElevenLabs polling ──────────────────────────────────────────────────────
    // ElevenLabs tasks run as background Node.js async tasks; their completion
    // is persisted directly to DB — no external provider API to poll.
    // The settled check above (lines 368-382) already handled completed/failed.
    // If we reach here the job is still active (background task running).
    if (provider === "elevenlabs") {
      res.json({ jobId, status: "active", provider: "ElevenLabs", progress: "Generating music…" });
      return;
    }

    res.status(400).json({ error: `Unknown provider: ${provider}` });
  } catch (err) {
    req.log.error({ err }, "Media job poll error");
    res.status(500).json({ error: "Failed to poll job status" });
  }
});

// ─── POST /api/media-gen/music ────────────────────────────────────────────────

router.post("/media-gen/music", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    prompt: z.string().min(1).max(500),
    durationSeconds: z.number().int().min(5).max(300).optional().default(30),
    style: z.string().optional(),
    mood: z.string().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  // Music generation is audio model inference. Direct ElevenLabs execution is
  // not an authorized bypass around the centralized OpenRouter gateway. Until
  // an owner-approved OpenRouter music/audio-generation route exists, classify
  // the modality as unsupported instead of asking users to connect a bypass.
  const { prompt, durationSeconds, style, mood } = parsed.data;
  res.status(501).json({
    status: "unsupported",
    code: "openrouter_music_unavailable",
    error: "Music generation is not available through the approved OpenRouter gateway yet",
    message: "Music generation is disabled because direct ElevenLabs inference is prohibited and no owner-approved OpenRouter music-generation route is currently implemented.",
    prompt,
    durationSeconds,
    style: style ?? null,
    mood: mood ?? null,
  });
});

// ─── POST /api/media-gen/tts ──────────────────────────────────────────────────

router.post("/media-gen/tts", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    text: z.string().min(1).max(5000),
    voice: z.string().optional().default("warm narrator"),
    model: z.string().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const { text, voice } = parsed.data;
  try {
    const openAiVoice = mapVoiceStyleToOpenAi(voice);
    const audioBuffer = await synthesizeSpeech({ text, voice: openAiVoice, userId, attribution: { ashSubsystem: "media_generation", agentId: "speech_generation" } });
    const base64Audio = audioBuffer.toString("base64");
    const dataUri = `data:audio/mpeg;base64,${base64Audio}`;

    const fileId = await saveMediaFile(
      userId,
      `tts-${Date.now()}.mp3`,
      "audio",
      dataUri,
      `TTS: ${text.slice(0, 80)}… (voice: ${openAiVoice})`,
    );

    res.json({
      status: "success",
      provider: "openrouter",
      audioBase64: base64Audio,
      mimeType: "audio/mpeg",
      voice: openAiVoice,
      characterCount: text.length,
      fileId,
      message: "Generated through the platform centralized OpenRouter speech gateway.",
    });
  } catch (err) {
    if (err instanceof DailyAiLimitError) {
      res.status(429).json({ error: err.message, code: "daily_ai_limit" });
      return;
    }
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "Out of credits" });
      return;
    }
    req.log.error({ err }, "OpenRouter TTS generation failed");
    res.status(502).json({
      status: "unavailable",
      code: "openrouter_speech_failed",
      error: "Text-to-speech is temporarily unavailable through the centralized OpenRouter gateway",
      text: text.slice(0, 100) + (text.length > 100 ? "…" : ""),
      voice,
    });
  }
});

// ─── GET /api/media-gen/gallery — user's media files ─────────────────────────

router.get("/media-gen/gallery", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const rows = await db
    .select()
    .from(generatedFilesTable)
    .where(
      and(
        eq(generatedFilesTable.userId, userId),
        inArray(generatedFilesTable.fileType, ["image", "video", "audio"]),
      ),
    )
    .orderBy(desc(generatedFilesTable.createdAt))
    .limit(100);

  res.json(rows.map(r => ({
    id: r.id,
    name: r.name,
    fileType: r.fileType,
    content: r.content,
    description: r.description,
    createdAt: r.createdAt,
  })));
});

export default router;
