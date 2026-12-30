import { Router, type IRouter } from "express";
import { serialize } from "../lib/serialize";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, openrouterUsageTable, systemInstancesTable } from "@workspace/db";
import { complete } from "../lib/openrouter";
import { ensureModelCatalogLoaded, getCachedModelCatalog } from "../lib/model-catalog";
import { requireAuthActive } from "../lib/auth";
import {
  OpenrouterCompleteBody,
  GetOpenrouterModelCatalogResponse,
  ListOpenrouterUsageResponse,
  GetOpenrouterUsageSummaryResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/openrouter/model-catalog", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await ensureModelCatalogLoaded();
  const catalog = getCachedModelCatalog();
  res.json(GetOpenrouterModelCatalogResponse.parse(serialize({
    catalogVersion: catalog.catalogVersion,
    refreshedAt: catalog.refreshedAt,
    source: catalog.source,
    // Measured performance is aggregated across tenants for routing. Do not
    // expose those cross-tenant operational signals through the user catalog.
    models: catalog.models.map((model) => ({ ...model, measuredReliability: null, measuredLatencyMs: null })),
  })));
});

router.post("/openrouter/complete", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = OpenrouterCompleteBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    if (parsed.data.systemInstanceId != null) {
      const [systemInstance] = await db.select({ id: systemInstancesTable.id }).from(systemInstancesTable)
        .where(and(eq(systemInstancesTable.id, parsed.data.systemInstanceId), eq(systemInstancesTable.userId, userId)))
        .limit(1);
      if (!systemInstance) {
        res.status(403).json({ error: "System instance is not owned by the authenticated user" });
        return;
      }
    }
    const { deadlineAt, maxCostMicros, ...requestData } = parsed.data;
    if (maxCostMicros != null && (!Number.isSafeInteger(maxCostMicros) || maxCostMicros < 0)) {
      res.status(400).json({ error: "maxCostMicros must be a nonnegative safe integer" });
      return;
    }
    if (requestData.maxTokens != null && (!Number.isSafeInteger(requestData.maxTokens) || requestData.maxTokens < 1 || requestData.maxTokens > 100_000)) {
      res.status(400).json({ error: "maxTokens must be an integer between 1 and 100000" });
      return;
    }
    // Authoritative user id from the JWT — never trust a client-supplied userId for billing.
    const result = await complete({
      ...requestData,
      ...(deadlineAt ? { deadlineAt: deadlineAt.toISOString() } : {}),
      ...(maxCostMicros != null ? { maxCostMicros: Number(maxCostMicros) } : {}),
      userId,
      tenantId: userId,
      ashSubsystem: "openrouter_api",
      agentId: "user_completion",
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "OpenRouter request failed";
    if ((err as { code?: string })?.code === "out_of_credits") {
      res.status(402).json({ error: message, code: "out_of_credits" });
      return;
    }
    if ((err as { code?: string })?.code === "daily_ai_limit") {
      res.status(429).json({ error: message, code: "daily_ai_limit" });
      return;
    }
    res.status(400).json({ error: message });
  }
});

// Returns only the authenticated user's own usage rows — never platform-wide data.
router.get("/openrouter/usage", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const rows = await db
    .select()
    .from(openrouterUsageTable)
    .where(eq(openrouterUsageTable.userId, userId))
    .orderBy(desc(openrouterUsageTable.createdAt))
    .limit(200);
  res.json(ListOpenrouterUsageResponse.parse(serialize(rows)));
});

// Returns aggregated stats scoped to the authenticated user only.
// Platform-wide aggregates are available via GET /api/ai/openrouter/usage (admin-only).
router.get("/openrouter/usage/summary", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const [summary] = await db
    .select({
      totalRequests: sql<number>`count(*)::int`,
      totalTokens: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
      successfulRequests: sql<number>`count(*) filter (where ${openrouterUsageTable.success} = 'true')::int`,
      failedRequests: sql<number>`count(*) filter (where ${openrouterUsageTable.success} = 'false')::int`,
      totalEstimatedCost: sql<string>`coalesce(sum(${openrouterUsageTable.estimatedCost}::numeric), 0)::text`,
      totalActualCost: sql<string>`coalesce(sum(${openrouterUsageTable.actualCost}::numeric), 0)::text`,
    })
    .from(openrouterUsageTable)
    .where(eq(openrouterUsageTable.userId, userId));

  res.json(GetOpenrouterUsageSummaryResponse.parse(serialize(summary)));
});

export default router;
