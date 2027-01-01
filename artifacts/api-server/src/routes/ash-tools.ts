import { runAshTurn } from "../lib/ash-agent";
import { recordUserMessage } from "../lib/ash-agent/persona";
import { buildAshSystemPrompt } from "../lib/ash-agent/context";
import { appendAshConversation, ashConversationBusinessId, AshConversationBusinessConflictError, bindAshConversationBusiness, loadAshConversation, setAshConversationPhase } from "../lib/ash-agent/conversation";
import { freezeBusinessContext, resolveBusinessContext } from "../lib/business-context";
import { ASH_TOOLS, getTool } from "../lib/ash-agent/tools";

// The global dock can only run navigation; workspace actions need the Builder.
const DOCK_TOOLS = ASH_TOOLS.map((t) => t.function.name).filter((n) => getTool(n)?.kind !== "client" || n === "navigate");
const DOCK_NOTE = "\n\nYou are in the quick-access dock, which cannot run workspace actions (images, video, audio, files, connector actions, scheduled posts). For those, call navigate with /builder and tell the user to ask you there.";
import { Router, type IRouter } from "express";
import { serialize } from "../lib/serialize";
import { eq, desc, and } from "drizzle-orm";
import {
  db,
  generatedFilesTable,
  userCredentialsTable,
  systemActivityEventsTable,
  systemInstancesTable,
  businessesTable,
  businessConnectionsTable,
  userDomainsTable,
  landingPagesTable,
  emailSequencesTable,
  usersTable,
  scheduledPostsTable,
  SOCIAL_PLATFORMS,
} from "@workspace/db";
import { broadcastSequenceStep } from "./email-marketing";
import { requireAuthActive, getTokenPayload, isAdminRole, isFounderAdmin } from "../lib/auth";
import { deleteMediaForContent } from "../lib/media-store";
import { complete } from "../lib/openrouter";
import { MODELS, chainFor, chainForAgentMode, resolveAgentMode } from "../lib/models";
import { OutOfCreditsError, DailyAiLimitError } from "../lib/credits";
import { isKnownConnector, listConnectors } from "../lib/connectors/registry";
import { z } from "zod";
import { connectorScope, runConnectorAction } from "../lib/connector-actions";
import { parseUniversalCapabilityConversationCommand } from "../lib/universal-intelligence/contract";
import { startUniversalCapabilityMission } from "../lib/universal-intelligence";
import { decide } from "../lib/ash-control/policy";

const SOCIAL_PLATFORM_KEYS = [
  { key: "TIKTOK_ACCESS_TOKEN",    name: "TikTok" },
  { key: "INSTAGRAM_ACCESS_TOKEN", name: "Instagram" },
  { key: "FACEBOOK_PAGE_TOKEN",    name: "Facebook" },
  { key: "META_ACCESS_TOKEN",      name: "Facebook/Meta" },
  { key: "TWITTER_BEARER_TOKEN",   name: "X (Twitter)" },
  { key: "LINKEDIN_API_KEY",       name: "LinkedIn" },
  { key: "SNAPCHAT_ACCESS_TOKEN",  name: "Snapchat" },
  { key: "YOUTUBE_API_KEY",        name: "YouTube" },
  { key: "THREADS_ACCESS_TOKEN",   name: "Threads" },
  { key: "PINTEREST_API_KEY",      name: "Pinterest" },
];

const router: IRouter = Router();

// ─── POST /api/ash/search — web search via Perplexity (OpenRouter) ─────────────

router.post("/ai-orchestrator/search", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    query: z.string().min(1).max(500),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    const result = await complete({
      systemPrompt: `You are a business research assistant. Given a search query, provide concise, factual research results.
Return ONLY valid JSON in this exact format (no markdown, no extra text):
{
  "query": "the search query",
  "summary": "2-3 sentence overview of findings",
  "findings": [
    {"point": "key finding", "source": "source name or URL if known"},
    {"point": "key finding", "source": "source name or URL if known"},
    {"point": "key finding", "source": "source name or URL if known"}
  ],
  "marketOpportunity": "1 sentence on the business opportunity or relevance"
}`,
      prompt: `Research this for a business automation context: ${parsed.data.query}`,
      models: chainFor("research"),
      userId,
    });

    let data: Record<string, unknown>;
    try {
      const jsonMatch = result.content.match(/\{[\s\S]*\}/);
      data = jsonMatch ? JSON.parse(jsonMatch[0]) : {
        query: parsed.data.query,
        summary: result.content,
        findings: [],
        marketOpportunity: "",
      };
    } catch {
      data = {
        query: parsed.data.query,
        summary: result.content.slice(0, 500),
        findings: [],
        marketOpportunity: "",
      };
    }

    res.json(data);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Search failed";
    res.status(500).json({ error: msg });
  }
});

// ─── POST /api/ash/image — image generation via Pollinations.ai ───────────────

router.post("/ai-orchestrator/image", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    prompt: z.string().min(1).max(500),
    aspectRatio: z.enum(["landscape", "portrait", "square"]).optional().default("landscape"),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { prompt, aspectRatio } = parsed.data;
  const dims = aspectRatio === "portrait" ? "width=576&height=1024"
    : aspectRatio === "square" ? "width=1024&height=1024"
    : "width=1024&height=576";
  const seed = Math.floor(Math.random() * 999999);
  const encodedPrompt = encodeURIComponent(
    `${prompt}, professional, high quality, business marketing style, cinematic`
  );
  const imageUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?${dims}&seed=${seed}&nologo=true&model=flux`;

  res.json({
    url: imageUrl,
    prompt,
    aspectRatio,
    seed,
  });
});

// ─── GET /api/ash/files — list user's generated files ─────────────────────────

router.get("/ai-orchestrator/files", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const rows = await db
    .select()
    .from(generatedFilesTable)
    .where(eq(generatedFilesTable.userId, userId))
    .orderBy(desc(generatedFilesTable.createdAt))
    .limit(200);

  res.json(serialize(rows));
});

// ─── POST /api/ash/files — create a generated file ────────────────────────────

router.post("/ai-orchestrator/files", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    name: z.string().min(1).max(255),
    content: z.string(),
    fileType: z.string().optional().default("text"),
    description: z.string().optional(),
    sessionId: z.string().optional(),
    systemInstanceId: z.number().int().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (parsed.data.systemInstanceId != null) {
    const [ownedSystem] = await db.select({ id: systemInstancesTable.id }).from(systemInstancesTable)
      .where(and(eq(systemInstancesTable.id, parsed.data.systemInstanceId), eq(systemInstancesTable.userId, userId)));
    if (!ownedSystem) {
      res.status(404).json({ error: "System instance not found" });
      return;
    }
  }

  const [row] = await db
    .insert(generatedFilesTable)
    .values({
      userId,
      name: parsed.data.name,
      content: parsed.data.content,
      fileType: parsed.data.fileType,
      description: parsed.data.description ?? null,
      sessionId: parsed.data.sessionId ?? null,
      systemInstanceId: parsed.data.systemInstanceId ?? null,
    })
    .returning();

  res.status(201).json(serialize(row));
});

// ─── PUT /api/ash/files/:id — update a generated file ────────────────────────

router.put("/ai-orchestrator/files/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const fileId = Number(req.params.id);
  if (!Number.isFinite(fileId)) {
    res.status(400).json({ error: "Invalid file id" });
    return;
  }

  const schema = z.object({
    content: z.string().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [existing] = await db
    .select({ id: generatedFilesTable.id })
    .from(generatedFilesTable)
    .where(and(eq(generatedFilesTable.id, fileId), eq(generatedFilesTable.userId, userId)));

  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  const updates: Partial<typeof generatedFilesTable.$inferInsert> = {};
  if (parsed.data.content !== undefined) updates.content = parsed.data.content;
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.description !== undefined) updates.description = parsed.data.description;

  const [updated] = await db
    .update(generatedFilesTable)
    .set(updates)
    .where(and(eq(generatedFilesTable.id, fileId), eq(generatedFilesTable.userId, userId)))
    .returning();

  res.json(serialize(updated));
});

// ─── DELETE /api/ash/files/:id — delete a generated file ─────────────────────

router.delete("/ai-orchestrator/files/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const fileId = Number(req.params.id);
  if (!Number.isFinite(fileId)) {
    res.status(400).json({ error: "Invalid file id" });
    return;
  }

  const [existing] = await db
    .select({ id: generatedFilesTable.id, userId: generatedFilesTable.userId, content: generatedFilesTable.content })
    .from(generatedFilesTable)
    .where(eq(generatedFilesTable.id, fileId));

  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  const caller = getTokenPayload(req);
  const admin = caller && isAdminRole(caller.role);
  if (!admin && existing.userId !== userId) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  await db
    .delete(generatedFilesTable)
    .where(eq(generatedFilesTable.id, fileId));
  // Blob URLs are public, so the bytes must go too.
  await deleteMediaForContent(existing.content, existing.userId);

  res.status(204).end();
});

// ─── POST /api/ash/connector-action — execute a real connector action ─────────
// Fetches the user's stored credentials, decrypts them, calls the connector's
// execute() method, logs the result to the activity feed, and returns the result.

router.post("/ai-orchestrator/connector-action", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    connectorId: z.string().min(1).max(64),
    action: z.string().min(1).max(64),
    params: z.record(z.string(), z.unknown()).optional().default({}),
    systemInstanceId: z.number().int().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { connectorId, action, params, systemInstanceId } = parsed.data;

  if (!isKnownConnector(connectorId)) {
    res.status(404).json({ error: `Unknown connector: ${connectorId}` });
    return;
  }

  const scope = await connectorScope(userId, systemInstanceId ?? null);
  if (!scope) {
    res.status(404).json({ error: "No uniquely owned system found for this action." });
    return;
  }

  const result = await runConnectorAction(scope, connectorId, action, params);
  if (systemInstanceId != null && !result.status) {
    const { connectorName, ok, latencyMs } = result;
    void db.insert(systemActivityEventsTable).values({
      systemInstanceId,
      eventType: ok ? "action" : "warning",
      description: `Connector action ${ok ? "executed" : "failed"}: ${connectorName} → ${action}`,
      metadata: JSON.stringify({ connectorId, connectorName, action, ok, latencyMs }),
    }).catch(() => { /* non-critical */ });
  }
  res.json(result);
});

// ─── GET /api/ash/connectors — list connected connectors for the current user ──

router.get("/ai-orchestrator/connectors", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  // Get all credential keys stored for this user
  const credRows = await db
    .select({ credentialKey: userCredentialsTable.credentialKey, status: userCredentialsTable.status })
    .from(userCredentialsTable)
    .where(eq(userCredentialsTable.userId, userId));

  const storedKeys = new Set(credRows.map(r => r.credentialKey));

  // listConnectors is statically imported from registry above
  const allConnectors = listConnectors();

  const connected = allConnectors
    .filter(c => !c.stubOnly && c.requiredCredentials.length > 0)
    .map(c => ({
      ...c,
      isConnected: c.requiredCredentials.every(key => storedKeys.has(key)),
      missingCredentials: c.requiredCredentials.filter(key => !storedKeys.has(key)),
    }));

  res.json({ connectors: connected });
});

// ─── GET /api/ash/platform-context — full platform snapshot for ASH awareness ──
// Returns systems, businesses, domains, landing pages, email sequences, social
// accounts, and credit balance in a single parallel-fetched response.

router.get("/ai-orchestrator/platform-context", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const [systems, businesses, domains, pages, sequences, credRows, userRows] = await Promise.all([
    db.select({
      id:          systemInstancesTable.id,
      name:        systemInstancesTable.name,
      buildStatus: systemInstancesTable.buildStatus,
      status:      systemInstancesTable.buildStatus,
      blueprintId: systemInstancesTable.blueprintId,
    })
      .from(systemInstancesTable)
      .where(eq(systemInstancesTable.userId, userId))
      .orderBy(desc(systemInstancesTable.updatedAt))
      .limit(20),

    db.select({ id: businessesTable.id, name: businessesTable.name })
      .from(businessesTable)
      .where(eq(businessesTable.ownerId, userId))
      .orderBy(desc(businessesTable.updatedAt))
      .limit(20),

    db.select({ id: userDomainsTable.id, domain: userDomainsTable.domain, status: userDomainsTable.status })
      .from(userDomainsTable)
      .where(eq(userDomainsTable.userId, userId))
      .orderBy(desc(userDomainsTable.createdAt))
      .limit(20),

    db.select({
      id:          landingPagesTable.id,
      title:       landingPagesTable.title,
      isPublished: landingPagesTable.isPublished,
      published:   landingPagesTable.isPublished,
      slug:        landingPagesTable.slug,
    })
      .from(landingPagesTable)
      .where(eq(landingPagesTable.userId, userId))
      .orderBy(desc(landingPagesTable.updatedAt))
      .limit(20),

    db.select({ id: emailSequencesTable.id, name: emailSequencesTable.name, status: emailSequencesTable.status })
      .from(emailSequencesTable)
      .where(eq(emailSequencesTable.userId, userId))
      .orderBy(desc(emailSequencesTable.createdAt))
      .limit(20),

    db.select({ credentialKey: userCredentialsTable.credentialKey })
      .from(userCredentialsTable)
      .where(eq(userCredentialsTable.userId, userId)),

    db.select({ creditsBalance: usersTable.creditsBalance })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1),
  ]);

  const storedKeySet = new Set(credRows.map((r) => r.credentialKey));
  const socialAccounts = SOCIAL_PLATFORM_KEYS
    .map((p) => ({
      platform:  p.name,
      username:  null,         // key-based auth, no username available
      connected: storedKeySet.has(p.key),
    }))
    .filter((a) => a.connected);

  const creditBalance = userRows[0]?.creditsBalance ?? 0;
  res.json(serialize({
    systems:            systems.map((s) => ({ ...s, status: s.buildStatus })),
    businesses:         businesses.map((b) => ({ ...b, healthScore: null })),
    domains,
    landingPages:       pages.map((p) => ({ ...p, published: p.isPublished })),
    landingPageCount:   pages.length,
    emailSequences:     sequences,
    emailSequenceCount: sequences.length,
    socialAccounts,
    creditBalance,
    fetchedAt:          new Date(),
  }));
});

// ─── POST /api/ash/platform-action — ASH mutating platform tool calls ──────────
// Supported tools: update_system_status, trigger_system_rebuild, create_business_note

router.post("/ai-orchestrator/platform-action", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    tool:   z.enum(["update_system_status", "trigger_system_rebuild", "create_business_note", "schedule_social_post", "send_email_blast"]),
    params: z.record(z.string(), z.unknown()),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { tool, params } = parsed.data;

  if (tool === "update_system_status") {
    const p = z.object({
      id:     z.number().int(),
      status: z.enum(["active", "paused", "building", "error"]),
    }).safeParse(params);
    if (!p.success) { res.status(400).json({ error: p.error.message }); return; }

    const [owned] = await db.select({ id: systemInstancesTable.id })
      .from(systemInstancesTable)
      .where(and(eq(systemInstancesTable.id, p.data.id), eq(systemInstancesTable.userId, userId)));
    if (!owned) { res.status(404).json({ error: "System not found" }); return; }

    const [updated] = await db.update(systemInstancesTable)
      .set({ buildStatus: p.data.status, updatedAt: new Date() })
      .where(eq(systemInstancesTable.id, p.data.id))
      .returning({ id: systemInstancesTable.id, name: systemInstancesTable.name, buildStatus: systemInstancesTable.buildStatus });

    res.json({ ok: true, tool, result: serialize(updated) });
    return;
  }

  if (tool === "trigger_system_rebuild") {
    const p = z.object({ id: z.number().int() }).safeParse(params);
    if (!p.success) { res.status(400).json({ error: p.error.message }); return; }

    const [owned] = await db.select({ id: systemInstancesTable.id, name: systemInstancesTable.name })
      .from(systemInstancesTable)
      .where(and(eq(systemInstancesTable.id, p.data.id), eq(systemInstancesTable.userId, userId)));
    if (!owned) { res.status(404).json({ error: "System not found" }); return; }

    const [updated] = await db.update(systemInstancesTable)
      .set({ buildStatus: "building", updatedAt: new Date() })
      .where(eq(systemInstancesTable.id, p.data.id))
      .returning({ id: systemInstancesTable.id, name: systemInstancesTable.name, buildStatus: systemInstancesTable.buildStatus });

    db.insert(systemActivityEventsTable).values({
      systemInstanceId: p.data.id,
      eventType:        "action",
      description:      "ASH triggered a system rebuild via platform tools",
      metadata:         JSON.stringify({ tool: "trigger_system_rebuild", triggeredAt: new Date().toISOString() }),
    }).catch(() => { /* non-critical */ });

    res.json({ ok: true, tool, result: serialize(updated) });
    return;
  }

  if (tool === "create_business_note") {
    const p = z.object({
      businessId: z.number().int(),
      note:       z.string().min(1).max(2000),
    }).safeParse(params);
    if (!p.success) { res.status(400).json({ error: p.error.message }); return; }

    const [owned] = await db.select({ id: businessesTable.id, name: businessesTable.name })
      .from(businessesTable)
      .where(and(eq(businessesTable.id, p.data.businessId), eq(businessesTable.ownerId, userId)));
    if (!owned) { res.status(404).json({ error: "Business not found" }); return; }

    const [conn] = await db.insert(businessConnectionsTable).values({
      businessId:     p.data.businessId,
      connectionType: "other",
      platformName:   "ASH Note",
      metadata:       p.data.note,
      status:         "active",
    }).returning({ id: businessConnectionsTable.id });

    res.json({
      ok:   true,
      tool,
      result: {
        businessId:   p.data.businessId,
        businessName: owned.name,
        note:         p.data.note,
        connectionId: conn.id,
      },
    });
    return;
  }

  if (tool === "schedule_social_post") {
    const p = z.object({
      platform:         z.enum(SOCIAL_PLATFORMS),
      content:          z.string().min(1).max(10000),
      scheduledAt:      z.string().min(1),
      linkUrl:          z.string().url().max(2000).nullable().optional(),
      mediaUrls:        z.array(z.string()).max(10).optional(),
      systemInstanceId: z.number().int().positive().nullable().optional(),
    }).safeParse(params);
    if (!p.success) { res.status(400).json({ error: p.error.message }); return; }

    const scheduledAt = new Date(p.data.scheduledAt);
    if (isNaN(scheduledAt.getTime())) {
      res.status(400).json({ error: `Invalid scheduledAt: ${p.data.scheduledAt}` });
      return;
    }

    // If tied to a system, verify the caller owns it before attaching.
    let verifiedInstanceId: number | null = null;
    if (p.data.systemInstanceId != null) {
      const [owned] = await db.select({ id: systemInstancesTable.id })
        .from(systemInstancesTable)
        .where(and(eq(systemInstancesTable.id, p.data.systemInstanceId), eq(systemInstancesTable.userId, userId)));
      if (!owned) { res.status(404).json({ error: "System not found" }); return; }
      verifiedInstanceId = p.data.systemInstanceId;
    }

    const [row] = await db.insert(scheduledPostsTable).values({
      userId,
      systemInstanceId: verifiedInstanceId,
      platform:         p.data.platform,
      content:          p.data.content,
      mediaUrls:        p.data.mediaUrls ?? [],
      linkUrl:          p.data.linkUrl ?? null,
      scheduledAt,
      status:           "scheduled",
    }).returning({ id: scheduledPostsTable.id });

    if (verifiedInstanceId != null) {
      db.insert(systemActivityEventsTable).values({
        systemInstanceId: verifiedInstanceId,
        eventType:        "action",
        description:      `ASH scheduled a ${p.data.platform} post for ${scheduledAt.toLocaleString()}`,
        metadata:         JSON.stringify({ tool: "schedule_social_post", scheduledPostId: row.id, platform: p.data.platform }),
      }).catch(() => { /* non-critical */ });
    }

    res.json({
      ok:   true,
      tool,
      result: {
        postId:      row.id,
        platform:    p.data.platform,
        scheduledAt: scheduledAt.toISOString(),
        content:     p.data.content,
      },
    });
    return;
  }

  if (tool === "send_email_blast") {
    const p = z.object({
      sequenceId: z.number().int(),
      stepNumber: z.number().int().min(1).optional(),
    }).safeParse(params);
    if (!p.success) { res.status(400).json({ error: p.error.message }); return; }

    const result = await broadcastSequenceStep({
      userId,
      seqId:      p.data.sequenceId,
      stepNumber: p.data.stepNumber ?? 1,
      log:        req.log,
    });

    if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }

    res.json({
      ok:   true,
      tool,
      result: {
        sequenceId: p.data.sequenceId,
        stepNumber: p.data.stepNumber ?? 1,
        ...(result.queued !== undefined ? { queued: result.queued } : { sent: result.sent, failed: result.failed }),
        message:    result.message,
      },
    });
    return;
  }

  res.status(400).json({ error: "Unknown tool" });
});

// ─── POST /api/ai-orchestrator/agent (alias /api/ash/agent) — ASH with native tool calling
// Same contract as the chat routes' SBEP_DATA: workspace actions come back as
// structuredData {action: "tool_calls", calls}.

router.post("/ai-orchestrator/agent", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    message: z.string().min(1).max(8000),
    history: z
      .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) }))
      .max(20)
      .optional()
      .default([]),
    mode: z.string().optional(),
    page: z.string().max(200).regex(/^\/[\w\-/]*$/).optional(),
    surface: z.enum(["dock"]).optional(),
    sessionId: z.number().int().positive().optional(),
    businessId: z.number().int().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const requestedBusinessContext = parsed.data.businessId == null
    ? null
    : await resolveBusinessContext({ userId, businessId: parsed.data.businessId });
  if (parsed.data.businessId != null && !requestedBusinessContext) {
    res.status(404).json({ error: "Business not found" });
    return;
  }

  try {
    const { message, history, mode, page, surface, sessionId } = parsed.data;
    const storedConversation = sessionId == null ? null : await loadAshConversation(userId, sessionId);
    if (sessionId != null && !storedConversation) {
      res.status(404).json({ error: "Conversation session not found" });
      return;
    }
    const storedBusinessId = storedConversation ? ashConversationBusinessId(storedConversation.session) : null;
    if (storedBusinessId != null && requestedBusinessContext != null && storedBusinessId !== requestedBusinessContext.businessId) {
      res.status(409).json({ error: "Conversation is bound to a different business context" });
      return;
    }
    if (sessionId != null && storedBusinessId == null && requestedBusinessContext) {
      const binding = await bindAshConversationBusiness(userId, sessionId, freezeBusinessContext(requestedBusinessContext));
      if (binding === "missing") {
        res.status(404).json({ error: "Conversation session not found" });
        return;
      }
      if (binding === "conflict") {
        res.status(409).json({ error: "Conversation is bound to a different business context" });
        return;
      }
    }
    const effectiveBusinessId = storedBusinessId ?? requestedBusinessContext?.businessId ?? null;
    const effectiveHistory = storedConversation?.messages.length ? storedConversation.messages : history;
    if (sessionId != null) await setAshConversationPhase(userId, sessionId, "active");

    const universalCommand = parseUniversalCapabilityConversationCommand(message);
    if (universalCommand.kind === "invalid") {
      res.status(400).json({ error: universalCommand.error });
      return;
    }
    if (universalCommand.kind === "mission") {
      const missionInput = { ...universalCommand.input };
      if (effectiveBusinessId != null && missionInput.businessId != null && missionInput.businessId !== effectiveBusinessId) {
        res.status(409).json({ error: "Universal capability mission business context conflicts with this conversation" });
        return;
      }
      if (effectiveBusinessId != null) missionInput.businessId = effectiveBusinessId;
      const control = await decide({ userId, businessId: missionInput.businessId ?? null, kind: "build", interactive: true, clientTool: true });
      if (control.decision !== "allow") {
        res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
        return;
      }
      const missionResult = await startUniversalCapabilityMission(userId, missionInput);
      if ("error" in missionResult) {
        res.status(missionResult.status ?? 500).json({ error: missionResult.error });
        return;
      }
      const detail = missionResult.detail && !("error" in missionResult.detail) ? missionResult.detail : null;
      const mission = missionResult.mission;
      const actionSummary = missionResult.duplicate
        ? "reused the existing idempotent mission record"
        : mission.status === "completed"
          ? "completed the canonical controlled acquisition workflow"
          : mission.status === "blocked"
            ? "stopped safely at the recorded blocker"
            : mission.status === "waiting_approval"
              ? "paused at the required approval boundary"
              : "stopped without fabricating completion";
      const assistant = `Universal capability mission ${mission.missionId} ${mission.status}. I ${actionSummary} and persisted its available step evidence, validation results, resource usage and retained knowledge.`;
      let conversation = null;
      if (sessionId != null) {
        conversation = await appendAshConversation({
          userId,
          sessionId,
          userMessage: message,
          assistantReply: assistant,
          businessContext: requestedBusinessContext ? freezeBusinessContext(requestedBusinessContext) : null,
          expectedBusinessId: effectiveBusinessId,
        });
      }
      recordUserMessage(userId, message).catch((err) =>
        req.log.warn({ err: err instanceof Error ? err.message : String(err) }, "ASH style profile update failed"),
      );
      res.json({
        content: assistant,
        structuredData: { action: "universal_capability_mission", missionId: mission.missionId, status: mission.status, duplicate: missionResult.duplicate },
        steps: [],
        model: null,
        universalCapabilityMission: detail,
        ...(conversation ? { conversation } : {}),
        ...(effectiveBusinessId != null ? { businessId: effectiveBusinessId } : {}),
      });
      return;
    }

    const result = await runAshTurn({
      userId,
      message,
      history: effectiveHistory,
      mode,
      businessId: effectiveBusinessId,
      systemPrompt: await buildAshSystemPrompt({ userId, message, surface: surface ?? "web", page: page ?? null, businessId: effectiveBusinessId, extra: surface === "dock" ? DOCK_NOTE : "" }),
      ...(surface === "dock" ? { toolNames: DOCK_TOOLS } : {}),
    });
    recordUserMessage(userId, message).catch((err) =>
      req.log.warn({ err: err instanceof Error ? err.message : String(err) }, "ASH style profile update failed"),
    );
    let conversation = null;
    let conversationBindingConflict = false;
    if (sessionId != null) {
      try {
        conversation = await appendAshConversation({
          userId,
          sessionId,
          userMessage: message,
          assistantReply: result.content,
          businessContext: requestedBusinessContext ? freezeBusinessContext(requestedBusinessContext) : null,
          expectedBusinessId: effectiveBusinessId,
        });
      } catch (err) {
        // An unscoped turn may race another device that binds the chat while
        // inference is running. Do not write the out-of-scope turn into that
        // newly bound history, but still return the paid reply to its caller.
        if (!(err instanceof AshConversationBusinessConflictError && effectiveBusinessId == null)) throw err;
        conversationBindingConflict = true;
      }
    }
    res.json({
      content: result.content,
      structuredData: result.clientCalls.length ? { action: "tool_calls", calls: result.clientCalls } : null,
      steps: result.steps,
      model: result.model,
      ...(result.brain ? { brain: result.brain } : {}),
      ...(conversation ? { conversation } : {}),
      ...(conversationBindingConflict ? { conversationBindingConflict: true } : {}),
      ...(effectiveBusinessId != null ? { businessId: effectiveBusinessId } : {}),
    });
  } catch (err) {
    if (parsed.data.sessionId != null) await setAshConversationPhase(userId, parsed.data.sessionId, "error").catch(() => undefined);
    if (err instanceof AshConversationBusinessConflictError) {
      res.status(409).json({ error: "Conversation business context changed while the turn was running" });
      return;
    }
    if (err instanceof DailyAiLimitError) {
      res.status(429).json({ error: err.message, code: "daily_ai_limit" });
      return;
    }
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "Out of credits" });
      return;
    }
    req.log.error({ err: err instanceof Error ? err.message : String(err) }, "ASH agent failed");
    res.status(502).json({ error: "ASH is unavailable right now" });
  }
});


// ─── POST /api/ash/agent/stream — SSE-compatible ASH agent turn ─────────────
// Existing JSON clients remain unchanged. Streaming clients receive brain/tool
// status first, then the final answer as ordered chunks; closing the connection
// aborts the underlying model/tool turn so cancelled work is not persisted.
router.post("/ai-orchestrator/agent/stream", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    message: z.string().min(1).max(8000),
    history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) })).max(20).optional().default([]),
    mode: z.string().optional(),
    page: z.string().max(200).regex(/^\/[\w\-/]*$/).optional(),
    surface: z.enum(["dock"]).optional(),
    sessionId: z.number().int().positive().optional(),
    businessId: z.number().int().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const requestedBusinessContext = parsed.data.businessId == null
    ? null
    : await resolveBusinessContext({ userId, businessId: parsed.data.businessId });
  if (parsed.data.businessId != null && !requestedBusinessContext) {
    res.status(404).json({ error: "Business not found" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  const send = (event: object) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}

`);
  };
  const controller = new AbortController();
  req.on("close", () => controller.abort());
  res.on("close", () => controller.abort());
  send({ type: "status", status: "started" });

  try {
    const { message, history, mode, page, surface, sessionId } = parsed.data;
    const storedConversation = sessionId == null ? null : await loadAshConversation(userId, sessionId);
    if (sessionId != null && !storedConversation) {
      send({ type: "error", status: 404, message: "Conversation session not found" });
      res.end();
      return;
    }
    const storedBusinessId = storedConversation ? ashConversationBusinessId(storedConversation.session) : null;
    if (storedBusinessId != null && requestedBusinessContext != null && storedBusinessId !== requestedBusinessContext.businessId) {
      send({ type: "error", status: 409, message: "Conversation is bound to a different business context" });
      res.end();
      return;
    }
    if (sessionId != null && storedBusinessId == null && requestedBusinessContext) {
      const binding = await bindAshConversationBusiness(userId, sessionId, freezeBusinessContext(requestedBusinessContext));
      if (binding === "missing") {
        send({ type: "error", status: 404, message: "Conversation session not found" });
        res.end();
        return;
      }
      if (binding === "conflict") {
        send({ type: "error", status: 409, message: "Conversation is bound to a different business context" });
        res.end();
        return;
      }
    }
    const effectiveBusinessId = storedBusinessId ?? requestedBusinessContext?.businessId ?? null;
    const effectiveHistory = storedConversation?.messages.length ? storedConversation.messages : history;
    if (sessionId != null) await setAshConversationPhase(userId, sessionId, "active");
    if (storedConversation) send({ type: "conversation", sessionId, status: "active", messageCount: storedConversation.messages.length, ...(effectiveBusinessId != null ? { businessId: effectiveBusinessId } : {}) });
    const systemPrompt = await buildAshSystemPrompt({ userId, message, surface: surface ?? "web", page: page ?? null, businessId: effectiveBusinessId, extra: surface === "dock" ? DOCK_NOTE : "" });
    controller.signal.throwIfAborted();
    const result = await runAshTurn({
      userId,
      message,
      history: effectiveHistory,
      mode,
      businessId: effectiveBusinessId,
      signal: controller.signal,
      onBrain: (brain) => send({ type: "brain", brain }),
      systemPrompt,
      ...(surface === "dock" ? { toolNames: DOCK_TOOLS } : {}),
    });
    if (controller.signal.aborted) return;
    recordUserMessage(userId, message).catch((err) =>
      req.log.warn({ err: err instanceof Error ? err.message : String(err) }, "ASH style profile update failed"),
    );
    let conversation = null;
    let conversationBindingConflict = false;
    if (sessionId != null) {
      try {
        conversation = await appendAshConversation({
          userId,
          sessionId,
          userMessage: message,
          assistantReply: result.content,
          businessContext: requestedBusinessContext ? freezeBusinessContext(requestedBusinessContext) : null,
          expectedBusinessId: effectiveBusinessId,
        });
      } catch (err) {
        if (!(err instanceof AshConversationBusinessConflictError && effectiveBusinessId == null)) throw err;
        conversationBindingConflict = true;
      }
    }
    if (conversationBindingConflict) send({ type: "conversation_binding_conflict", sessionId });
    send({ type: "steps", steps: result.steps });
    const chunkSize = 120;
    for (let i = 0; i < result.content.length; i += chunkSize) {
      if (controller.signal.aborted) return;
      send({ type: "delta", content: result.content.slice(i, i + chunkSize) });
    }
    send({
      type: "done",
      content: result.content,
      ...(effectiveBusinessId != null ? { businessId: effectiveBusinessId } : {}),
      structuredData: result.clientCalls.length ? { action: "tool_calls", calls: result.clientCalls } : null,
      steps: result.steps,
      model: result.model,
      ...(result.brain ? { brain: result.brain } : {}),
      ...(conversation ? { conversation } : {}),
      ...(conversationBindingConflict ? { conversationBindingConflict: true } : {}),
    });
    res.end();
  } catch (err) {
    if (controller.signal.aborted) return;
    if (parsed.success && parsed.data.sessionId != null) await setAshConversationPhase(userId, parsed.data.sessionId, "error").catch(() => undefined);
    if (err instanceof AshConversationBusinessConflictError) send({ type: "error", status: 409, message: "Conversation business context changed while the turn was running" });
    else if (err instanceof DailyAiLimitError) send({ type: "error", status: 429, message: err.message, code: "daily_ai_limit" });
    else if (err instanceof OutOfCreditsError) send({ type: "error", status: 402, message: "Out of credits" });
    else {
      req.log.error({ err: err instanceof Error ? err.message : String(err) }, "ASH streaming agent failed");
      send({ type: "error", status: 502, message: "ASH is unavailable right now" });
    }
    res.end();
  }
});

export default router;
