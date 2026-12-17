import { Router, type IRouter } from "express";
import os from "node:os";
import crypto from "node:crypto";
import { serialize } from "../lib/serialize";
import { sendPasswordResetEmail } from "../lib/email";
import { sendPushNotification } from "../lib/push";
import { desc, sql, eq, and, or, ilike, gte, inArray, like } from "drizzle-orm";
import {
  db,
  pool,
  adminUsersTable,
  adminActivityTable,
  systemHealthTable,
  usersTable,
  blueprintsTable,
  toolsTable,
  toolCategoriesTable,
  userToolSelectionsTable,
  systemInstancesTable,
  affiliateLinksTable,
  openrouterUsageTable,
  creditTransactionsTable,
  creditUsageEventsTable,
  chatSessionsTable,
  subscriptionsTable,
  systemActivityEventsTable,
  userCredentialsTable,
  platformSettingsTable,
  encryptionKeyRotationsTable,
  scheduledTasksTable,
  businessesTable,
  businessHealthScoresTable,
  systemLogsTable,
  pendingApprovalsTable,
  monitoringLogEventsTable,
  businessRecommendationsTable,
  notificationsTable,
} from "@workspace/db";
import { z } from "zod/v4";
import { requireAdmin } from "../lib/auth";
import { adjustCredits, TIER_PRICES, TIER_ALLOTMENTS, TIER_SYSTEM_LIMITS, TIER_NAMES, tierAllotment } from "../lib/credits";
import { getUncachableStripeClient } from "../lib/stripe";
import { getKeyRotationStatus, setKeyRotatedAt, setActiveKey, encryptWithKey, decryptWithKeyHex } from "../lib/crypto";
import {
  ListAdminUsersResponse,
  CreateAdminUserBody,
  ListAdminActivityResponse,
  CreateAdminActivityBody,
  ListSystemHealthResponse,
  RecordSystemHealthBody,
  GetAdminDashboardResponse,
  GetAdminAnalyticsResponse,
  GetAdminHealthResponse,
  GetAdminUsageByUserResponse,
  GetAdminRevenueResponse,
  GetAdminBusinessOpsAnalyticsResponse,
  TestAdminOpenRouterResponse,
  ListPlatformUsersResponse,
  ListPlatformUsersQueryParams,
  UpdatePlatformUserParams,
  UpdatePlatformUserBody,
  UpdatePlatformUserResponse,
  AdjustPlatformUserCreditsParams,
  AdjustPlatformUserCreditsBody,
  AdjustPlatformUserCreditsResponse,
  RotateCredentialKeyBody,
  RotateCredentialKeyResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

// Live OpenRouter reachability check used by the health card and the "test connection" action.
async function pingOpenRouter(): Promise<{
  ok: boolean;
  latencyMs: number | null;
  modelsOnline: number | null;
  message: string;
}> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return { ok: false, latencyMs: null, modelsOnline: null, message: "OPENROUTER_API_KEY is not configured" };
  }
  const start = Date.now();
  try {
    const resp = await fetch(`${OPENROUTER_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const latencyMs = Date.now() - start;
    if (!resp.ok) {
      return { ok: false, latencyMs, modelsOnline: null, message: `OpenRouter returned HTTP ${resp.status}` };
    }
    const data = (await resp.json()) as { data?: unknown[] };
    const modelsOnline = Array.isArray(data.data) ? data.data.length : null;
    return { ok: true, latencyMs, modelsOnline, message: "Connection stable" };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      modelsOnline: null,
      message: err instanceof Error ? err.message : "Connection failed",
    };
  }
}

// ── Admin users (operator accounts) ─────────────────────────────────────────
router.get("/admin/users", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const rows = await db.select().from(adminUsersTable).orderBy(adminUsersTable.createdAt);
  res.json(ListAdminUsersResponse.parse(serialize(rows)));
});

router.post("/admin/users", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = CreateAdminUserBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [row] = await db.insert(adminUsersTable).values(parsed.data).returning();
  res.status(201).json(ListAdminUsersResponse.element.parse(serialize(row)));
});

router.get("/admin/activity", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  let query = db.select().from(adminActivityTable).orderBy(desc(adminActivityTable.createdAt)).limit(limit);

  if (req.query.adminId) {
    query = db
      .select()
      .from(adminActivityTable)
      .where(eq(adminActivityTable.adminId, Number(req.query.adminId)))
      .orderBy(desc(adminActivityTable.createdAt))
      .limit(limit) as typeof query;
  }

  const rows = await query;
  res.json(ListAdminActivityResponse.parse(serialize(rows)));
});

router.post("/admin/activity", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = CreateAdminActivityBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [row] = await db.insert(adminActivityTable).values(parsed.data).returning();
  res.status(201).json(ListAdminActivityResponse.element.parse(serialize(row)));
});

router.get("/admin/system-health", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const rows = await db.select().from(systemHealthTable).orderBy(desc(systemHealthTable.checkedAt)).limit(100);
  res.json(ListSystemHealthResponse.parse(serialize(rows)));
});

router.post("/admin/system-health", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = RecordSystemHealthBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [row] = await db.insert(systemHealthTable).values(parsed.data).returning();
  res.status(201).json(ListSystemHealthResponse.element.parse(serialize(row)));
});

// ── Dashboard summary ────────────────────────────────────────────────────────
router.get("/admin/dashboard", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const [
    [userCount],
    [blueprintCount],
    [toolCount],
    [instanceCount],
    [activeInstanceCount],
    [clickSum],
    [tokenSum],
    recentActivity,
    [insecureCredRow],
    latestRotations,
    [activeScheduledRow],
    [platformRealRevenueRow],
  ] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable),
    db.select({ count: sql<number>`count(*)::int` }).from(blueprintsTable),
    db.select({ count: sql<number>`count(*)::int` }).from(toolsTable),
    db.select({ count: sql<number>`count(*)::int` }).from(systemInstancesTable),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(systemInstancesTable)
      .where(eq(systemInstancesTable.buildStatus, "active")),
    db
      .select({ total: sql<number>`coalesce(sum(${affiliateLinksTable.clickCount}), 0)::int` })
      .from(affiliateLinksTable),
    db
      .select({ total: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int` })
      .from(openrouterUsageTable),
    db.select().from(adminActivityTable).orderBy(desc(adminActivityTable.createdAt)).limit(10),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(userCredentialsTable)
      .where(sql`${userCredentialsTable.encryptedValue} not like 'gcm:%'`),
    db
      .select({ rotatedAt: encryptionKeyRotationsTable.rotatedAt })
      .from(encryptionKeyRotationsTable)
      .orderBy(desc(encryptionKeyRotationsTable.rotatedAt))
      .limit(1),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(scheduledTasksTable)
      .where(eq(scheduledTasksTable.enabled, true)),
    db
      .select({
        total: sql<number>`coalesce(sum(${systemActivityEventsTable.amountCents}), 0)::int`,
      })
      .from(systemActivityEventsTable)
      .where(
        and(
          eq(systemActivityEventsTable.eventType, "revenue"),
          sql`${systemActivityEventsTable.revenueProvider} is not null`,
        ),
      ),
  ]);

  // Prefer the latest DB record; fall back to in-process override / env var.
  const latestDbRotation = latestRotations[0];
  const encryptionKeyStatus = latestDbRotation
    ? (() => {
        const THRESHOLD = 90;
        const rotatedAt = new Date(latestDbRotation.rotatedAt);
        const daysSince = Math.floor((Date.now() - rotatedAt.getTime()) / 86_400_000);
        return {
          lastRotatedAt: rotatedAt.toISOString(),
          daysSinceRotation: daysSince,
          warningThresholdDays: THRESHOLD,
          needsRotation: daysSince >= THRESHOLD,
        };
      })()
    : getKeyRotationStatus();

  res.json(
    GetAdminDashboardResponse.parse(
      serialize({
        totalUsers: userCount.count,
        totalBlueprints: blueprintCount.count,
        totalTools: toolCount.count,
        totalSystemInstances: instanceCount.count,
        activeSystemInstances: activeInstanceCount.count,
        totalAffiliateClicks: clickSum.total,
        openrouterTotalTokens: tokenSum.total,
        recentActivity,
        encryptionKeyStatus,
        insecureCredentialsCount: insecureCredRow?.count ?? 0,
        activeScheduledTasksCount: activeScheduledRow?.count ?? 0,
        platformRealRevenueCents: Number(platformRealRevenueRow?.total ?? 0),
      }),
    ),
  );
});

// ── Comprehensive analytics ──────────────────────────────────────────────────
router.get("/admin/analytics", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const [
    [userCount],
    [activeUserCount],
    [suspendedUserCount],
    [newToday],
    [newWeek],
    [activeMemberAgg],
    [instanceCount],
    [activeInstanceCount],
    [buildingInstanceCount],
    [clickSum],
    [aiAgg],
    [tokensHour],
    [req24],
    [creditAgg],
    [balanceAgg],
    modelRows,
    tierRows,
    growthRows,
    recentActivity,
    recentErrors,
  ] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable),
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(eq(usersTable.active, true)),
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(eq(usersTable.active, false)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(usersTable)
      .where(gte(usersTable.createdAt, sql`date_trunc('day', now())`)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(usersTable)
      .where(gte(usersTable.createdAt, sql`now() - interval '7 days'`)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(usersTable)
      .where(eq(usersTable.membershipStatus, "active")),
    db.select({ count: sql<number>`count(*)::int` }).from(systemInstancesTable),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(systemInstancesTable)
      .where(eq(systemInstancesTable.buildStatus, "active")),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(systemInstancesTable)
      .where(sql`${systemInstancesTable.buildStatus} in ('building', 'pending', 'queued')`),
    db
      .select({ total: sql<number>`coalesce(sum(${affiliateLinksTable.clickCount}), 0)::int` })
      .from(affiliateLinksTable),
    db
      .select({
        totalTokens: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
        totalPromptTokens: sql<number>`coalesce(sum(${openrouterUsageTable.promptTokens}), 0)::int`,
        totalCompletionTokens: sql<number>`coalesce(sum(${openrouterUsageTable.completionTokens}), 0)::int`,
        totalRequests: sql<number>`count(*)::int`,
        successfulRequests: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} = 'true' then 1 else 0 end), 0)::int`,
        failedRequests: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} <> 'true' then 1 else 0 end), 0)::int`,
        totalCostUsd: sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      })
      .from(openrouterUsageTable),
    db
      .select({ total: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int` })
      .from(openrouterUsageTable)
      .where(gte(openrouterUsageTable.createdAt, sql`now() - interval '1 hour'`)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(openrouterUsageTable)
      .where(gte(openrouterUsageTable.createdAt, sql`now() - interval '24 hours'`)),
    db
      .select({
        totalConsumed: sql<number>`coalesce(sum(case when ${creditTransactionsTable.amount} < 0 then -${creditTransactionsTable.amount} else 0 end), 0)::int`,
        totalGranted: sql<number>`coalesce(sum(case when ${creditTransactionsTable.type} in ('signup_grant', 'tier_grant', 'admin_adjust') and ${creditTransactionsTable.amount} > 0 then ${creditTransactionsTable.amount} else 0 end), 0)::int`,
        totalPurchased: sql<number>`coalesce(sum(case when ${creditTransactionsTable.type} = 'purchase' then ${creditTransactionsTable.amount} else 0 end), 0)::int`,
      })
      .from(creditTransactionsTable),
    db
      .select({ outstanding: sql<number>`coalesce(sum(${usersTable.creditsBalance}), 0)::int` })
      .from(usersTable),
    db
      .select({
        model: openrouterUsageTable.model,
        requests: sql<number>`count(*)::int`,
        tokens: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
        promptTokens: sql<number>`coalesce(sum(${openrouterUsageTable.promptTokens}), 0)::int`,
        completionTokens: sql<number>`coalesce(sum(${openrouterUsageTable.completionTokens}), 0)::int`,
        costUsd: sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
        successCount: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} = 'true' then 1 else 0 end), 0)::int`,
        failureCount: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} <> 'true' then 1 else 0 end), 0)::int`,
        creditsConsumed: sql<number>`coalesce((select -sum(ct.amount) from credit_transactions ct where ct.model = ${openrouterUsageTable.model} and ct.amount < 0), 0)::int`,
      })
      .from(openrouterUsageTable)
      .groupBy(openrouterUsageTable.model)
      .orderBy(desc(sql`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)`)),
    db
      .select({
        tier: sql<string>`coalesce(${usersTable.membershipTier}, 'none')`,
        count: sql<number>`count(*)::int`,
      })
      .from(usersTable)
      .where(eq(usersTable.membershipStatus, "active"))
      .groupBy(sql`coalesce(${usersTable.membershipTier}, 'none')`),
    db
      .select({
        date: sql<string>`to_char(date_trunc('day', ${usersTable.createdAt}), 'YYYY-MM-DD')`,
        count: sql<number>`count(*)::int`,
      })
      .from(usersTable)
      .where(gte(usersTable.createdAt, sql`now() - interval '14 days'`))
      .groupBy(sql`date_trunc('day', ${usersTable.createdAt})`)
      .orderBy(sql`date_trunc('day', ${usersTable.createdAt})`),
    db.select().from(adminActivityTable).orderBy(desc(adminActivityTable.createdAt)).limit(10),
    db
      .select({
        id: openrouterUsageTable.id,
        userId: openrouterUsageTable.userId,
        model: openrouterUsageTable.model,
        errorMessage: openrouterUsageTable.errorMessage,
        createdAt: openrouterUsageTable.createdAt,
      })
      .from(openrouterUsageTable)
      .where(sql`${openrouterUsageTable.success} <> 'true'`)
      .orderBy(desc(openrouterUsageTable.createdAt))
      .limit(10),
  ]);

  const activeMembers = activeMemberAgg.count;
  const paidSubscribers = tierRows
    .filter((r) => (TIER_PRICES[r.tier] ?? 0) > 0)
    .reduce((sum, r) => sum + r.count, 0);
  const mrrCents = tierRows.reduce((sum, r) => sum + (TIER_PRICES[r.tier] ?? 0) * r.count, 0);
  const successRate = aiAgg.totalRequests > 0 ? (aiAgg.successfulRequests / aiAgg.totalRequests) * 100 : 0;

  res.json(
    GetAdminAnalyticsResponse.parse(
      serialize({
        platform: {
          totalUsers: userCount.count,
          activeUsers: activeUserCount.count,
          suspendedUsers: suspendedUserCount.count,
          newUsersToday: newToday.count,
          newUsersThisWeek: newWeek.count,
          paidSubscribers,
          activeMembers,
          mrrCents,
          totalSystemInstances: instanceCount.count,
          activeSystemInstances: activeInstanceCount.count,
          buildingSystemInstances: buildingInstanceCount.count,
          totalAffiliateClicks: clickSum.total,
        },
        ai: {
          totalTokens: aiAgg.totalTokens,
          totalPromptTokens: aiAgg.totalPromptTokens,
          totalCompletionTokens: aiAgg.totalCompletionTokens,
          totalRequests: aiAgg.totalRequests,
          successfulRequests: aiAgg.successfulRequests,
          failedRequests: aiAgg.failedRequests,
          successRate,
          totalCostUsd: aiAgg.totalCostUsd,
          tokensLastHour: tokensHour.total,
          requestsLast24h: req24.count,
        },
        credits: {
          totalConsumed: creditAgg.totalConsumed,
          totalGranted: creditAgg.totalGranted,
          totalPurchased: creditAgg.totalPurchased,
          outstandingBalance: balanceAgg.outstanding,
        },
        models: modelRows,
        subscriptions: tierRows,
        growth: growthRows,
        recentActivity,
        recentErrors,
      }),
    ),
  );
});

// ── Live service + runtime health ────────────────────────────────────────────
router.get("/admin/health", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const dbStart = Date.now();
  let dbOk = true;
  let dbMessage: string | null = "Operational";
  try {
    await db.execute(sql`select 1`);
  } catch (err) {
    dbOk = false;
    dbMessage = err instanceof Error ? err.message : "Database error";
  }
  const dbLatency = Date.now() - dbStart;

  const orPing = await pingOpenRouter();

  const mem = process.memoryUsage();
  res.json(
    GetAdminHealthResponse.parse({
      services: [
        { name: "Database", status: dbOk ? "healthy" : "down", latencyMs: dbLatency, message: dbMessage },
        {
          name: "OpenRouter",
          status: orPing.ok ? "healthy" : "degraded",
          latencyMs: orPing.latencyMs,
          message: orPing.message,
        },
        { name: "API Server", status: "healthy", latencyMs: 0, message: "Operational" },
      ],
      runtime: {
        uptimeSeconds: process.uptime(),
        memoryUsedMb: mem.rss / 1048576,
        memoryTotalMb: os.totalmem() / 1048576,
        cpuLoad: os.loadavg()[0] ?? 0,
        nodeVersion: process.version,
      },
    }),
  );
});

// ── AI usage per user ────────────────────────────────────────────────────────
router.get("/admin/usage/by-user", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const limit = req.query.limit ? Number(req.query.limit) : 50;
  const rows = await db
    .select({
      userId: usersTable.id,
      email: usersTable.email,
      name: usersTable.name,
      requests: sql<number>`coalesce(count(${openrouterUsageTable.id}), 0)::int`,
      tokens: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
      costUsd: sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      creditsBalance: usersTable.creditsBalance,
    })
    .from(usersTable)
    .leftJoin(openrouterUsageTable, eq(openrouterUsageTable.userId, usersTable.id))
    .groupBy(usersTable.id)
    .orderBy(desc(sql`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)`))
    .limit(limit);
  res.json(GetAdminUsageByUserResponse.parse(serialize(rows)));
});

// ── Platform-wide revenue activity ───────────────────────────────────────────
router.get("/admin/revenue", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const filterUserId = req.query.userId ? Number(req.query.userId) : null;
  const filterSystemInstanceId = req.query.systemInstanceId ? Number(req.query.systemInstanceId) : null;

  // Resolve date-range window for the trend chart and scoped queries.
  // Priority: from/to (custom range) > days > default 30.
  const fromParam = typeof req.query.from === "string" ? req.query.from : null;
  const toParam = typeof req.query.to === "string" ? req.query.to : null;
  const daysParam = req.query.days ? Number(req.query.days) : null;

  // Validate date params — reject anything that isn't YYYY-MM-DD to prevent injection.
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  if (fromParam !== null && !ISO_DATE_RE.test(fromParam)) {
    res.status(400).json({ error: "from must be a date in YYYY-MM-DD format" });
    return;
  }
  if (toParam !== null && !ISO_DATE_RE.test(toParam)) {
    res.status(400).json({ error: "to must be a date in YYYY-MM-DD format" });
    return;
  }
  if (daysParam !== null && (!Number.isInteger(daysParam) || daysParam < 1 || daysParam > 3650)) {
    res.status(400).json({ error: "days must be an integer between 1 and 3650" });
    return;
  }

  // Build Date bounds — used as bound SQL parameters (no sql.raw).
  let rangeStartDate: Date;
  let rangeEndDate: Date;
  if (fromParam && toParam) {
    rangeStartDate = new Date(`${fromParam}T00:00:00.000Z`);
    rangeEndDate = new Date(`${toParam}T23:59:59.999Z`);
    if (isNaN(rangeStartDate.getTime()) || isNaN(rangeEndDate.getTime())) {
      res.status(400).json({ error: "Invalid date values for from or to" });
      return;
    }
    if (rangeStartDate > rangeEndDate) {
      res.status(400).json({ error: "from must not be later than to" });
      return;
    }
  } else {
    const days = daysParam ?? 30;
    rangeStartDate = new Date(Date.now() - days * 86_400_000);
    rangeEndDate = new Date();
  }

  const needsInstanceJoin = filterUserId !== null || filterSystemInstanceId !== null;

  // Build a base WHERE condition for revenue events.
  // Always require amountCents > 0. Optionally scope to a user or system instance.
  function buildWhere() {
    const conditions = [
      sql`${systemActivityEventsTable.amountCents} is not null and ${systemActivityEventsTable.amountCents} > 0`,
    ];
    if (filterSystemInstanceId !== null) {
      conditions.push(sql`${systemActivityEventsTable.systemInstanceId} = ${filterSystemInstanceId}`);
    }
    if (filterUserId !== null) {
      conditions.push(sql`${systemInstancesTable.userId} = ${filterUserId}`);
    }
    return conditions.length === 1 ? conditions[0] : and(...conditions);
  }

  // WHERE that also restricts to the selected date range (for chart, byBlueprint, recentEvents).
  // rangeStartDate / rangeEndDate are JS Date objects — Drizzle binds them as parameters.
  function buildWhereInRange() {
    const conditions = [
      sql`${systemActivityEventsTable.amountCents} is not null and ${systemActivityEventsTable.amountCents} > 0`,
      sql`${systemActivityEventsTable.createdAt} >= ${rangeStartDate}`,
      sql`${systemActivityEventsTable.createdAt} <= ${rangeEndDate}`,
    ];
    if (filterSystemInstanceId !== null) {
      conditions.push(sql`${systemActivityEventsTable.systemInstanceId} = ${filterSystemInstanceId}`);
    }
    if (filterUserId !== null) {
      conditions.push(sql`${systemInstancesTable.userId} = ${filterUserId}`);
    }
    return and(...conditions);
  }

  // Stats query needs the instances join when filtering by userId.
  // Stats tiles (today / week / month / all-time) are always absolute-period snapshots;
  // we also include rangeCents = total within the selected window.
  const statsQuery = needsInstanceJoin
    ? db
        .select({
          allTimeCents: sql<number>`coalesce(sum(${systemActivityEventsTable.amountCents}), 0)::int`,
          todayCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= date_trunc('day', now()) then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          weekCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= now() - interval '7 days' then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          monthCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= now() - interval '30 days' then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          rangeCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= ${rangeStartDate} and ${systemActivityEventsTable.createdAt} <= ${rangeEndDate} then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          eventCount: sql<number>`count(*)::int`,
        })
        .from(systemActivityEventsTable)
        .innerJoin(systemInstancesTable, eq(systemInstancesTable.id, systemActivityEventsTable.systemInstanceId))
        .where(buildWhere())
    : db
        .select({
          allTimeCents: sql<number>`coalesce(sum(${systemActivityEventsTable.amountCents}), 0)::int`,
          todayCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= date_trunc('day', now()) then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          weekCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= now() - interval '7 days' then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          monthCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= now() - interval '30 days' then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          rangeCents: sql<number>`coalesce(sum(case when ${systemActivityEventsTable.createdAt} >= ${rangeStartDate} and ${systemActivityEventsTable.createdAt} <= ${rangeEndDate} then ${systemActivityEventsTable.amountCents} else 0 end), 0)::int`,
          eventCount: sql<number>`count(*)::int`,
        })
        .from(systemActivityEventsTable)
        .where(buildWhere());

  const [statsRows, byBlueprintRows, recentEventsRows, dailyRevenueResult] = await Promise.all([
    statsQuery,

    // Per-blueprint revenue breakdown — scoped to selected date range
    db
      .select({
        blueprintId: blueprintsTable.id,
        blueprintName: blueprintsTable.name,
        totalCents: sql<number>`coalesce(sum(${systemActivityEventsTable.amountCents}), 0)::int`,
        eventCount: sql<number>`count(*)::int`,
      })
      .from(systemActivityEventsTable)
      .innerJoin(systemInstancesTable, eq(systemInstancesTable.id, systemActivityEventsTable.systemInstanceId))
      .innerJoin(blueprintsTable, eq(blueprintsTable.id, systemInstancesTable.blueprintId))
      .where(buildWhereInRange())
      .groupBy(blueprintsTable.id, blueprintsTable.name)
      .orderBy(desc(sql`coalesce(sum(${systemActivityEventsTable.amountCents}), 0)`))
      .limit(10),

    // Recent revenue events — scoped to selected date range
    db
      .select({
        id: systemActivityEventsTable.id,
        systemInstanceId: systemActivityEventsTable.systemInstanceId,
        blueprintName: blueprintsTable.name,
        amountCents: systemActivityEventsTable.amountCents,
        description: systemActivityEventsTable.description,
        createdAt: systemActivityEventsTable.createdAt,
        userEmail: usersTable.email,
        userName: usersTable.name,
        systemInstanceName: systemInstancesTable.name,
      })
      .from(systemActivityEventsTable)
      .innerJoin(systemInstancesTable, eq(systemInstancesTable.id, systemActivityEventsTable.systemInstanceId))
      .innerJoin(blueprintsTable, eq(blueprintsTable.id, systemInstancesTable.blueprintId))
      .innerJoin(usersTable, eq(usersTable.id, systemInstancesTable.userId))
      .where(buildWhereInRange())
      .orderBy(desc(systemActivityEventsTable.createdAt))
      .limit(25),

    // Daily revenue trend — full date spine via generate_series so zero-revenue
    // days appear as 0 rather than being omitted, giving a continuous line.
    // Optional filter fragments are built separately so both filterSystemInstanceId
    // and filterUserId are applied independently and correctly in all combinations.
    (() => {
      const instanceCondition =
        filterSystemInstanceId !== null
          ? sql`AND sae.system_instance_id = ${filterSystemInstanceId}`
          : sql``;
      const userCondition =
        filterUserId !== null
          ? sql`AND sae.system_instance_id IN (SELECT id FROM system_instances WHERE user_id = ${filterUserId})`
          : sql``;
      return db.execute<{ date: string; amountCents: number }>(sql`
        SELECT
          to_char(d.day, 'YYYY-MM-DD') AS date,
          coalesce(sum(sae.amount_cents), 0)::int AS "amountCents"
        FROM generate_series(
          ${rangeStartDate}::date,
          ${rangeEndDate}::date,
          '1 day'::interval
        ) AS d(day)
        LEFT JOIN system_activity_events sae
          ON date_trunc('day', sae.created_at) = d.day
          AND sae.amount_cents IS NOT NULL
          AND sae.amount_cents > 0
          AND sae.created_at >= ${rangeStartDate}
          AND sae.created_at <= ${rangeEndDate}
          ${instanceCondition}
          ${userCondition}
        GROUP BY d.day
        ORDER BY d.day
      `);
    })(),
  ]);

  const [statsRow] = statsRows;

  res.json(
    GetAdminRevenueResponse.parse(
      serialize({
        stats: {
          todayCents: statsRow?.todayCents ?? 0,
          weekCents: statsRow?.weekCents ?? 0,
          monthCents: statsRow?.monthCents ?? 0,
          allTimeCents: statsRow?.allTimeCents ?? 0,
          rangeCents: statsRow?.rangeCents ?? 0,
          eventCount: statsRow?.eventCount ?? 0,
        },
        byBlueprint: byBlueprintRows,
        recentEvents: recentEventsRows.map((e) => ({
          ...e,
          amountCents: e.amountCents ?? 0,
        })),
        dailyRevenue: dailyRevenueResult.rows,
      }),
    ),
  );
});

// ── Business operations analytics (task #249) ────────────────────────────────
// Platform-wide business-ops metrics computed from real data: businesses,
// business_health_scores, system_logs, pending_approvals, and
// business_recommendations. Optional ?businessId scopes every metric (except
// the platform-wide totals tile) to a single business for drill-down, reusing
// the same filter pattern as /admin/revenue.
router.get("/admin/business-ops-analytics", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const businessIdParam = req.query.businessId ? Number(req.query.businessId) : null;
  if (businessIdParam !== null && (!Number.isInteger(businessIdParam) || businessIdParam < 1)) {
    res.status(400).json({ error: "businessId must be a positive integer" });
    return;
  }
  const businessId = businessIdParam;
  const businessCond = businessId !== null ? sql`AND business_id = ${businessId}` : sql``;

  const [
    totalsRows,
    healthRows,
    automationRows,
    browserResearchRows,
    errorRows,
    marketplaceRows,
    buildTimeRows,
    recoveryTimeRows,
    businessOptionRows,
  ] = await Promise.all([
    db
      .select({
        total: sql<number>`count(*)::int`,
        built: sql<number>`count(*) filter (where ${businessesTable.origin} = 'built')::int`,
        imported: sql<number>`count(*) filter (where ${businessesTable.origin} = 'imported')::int`,
      })
      .from(businessesTable),

    db.execute<{ avg_health: string | null }>(sql`
      SELECT AVG(latest.overall_health) AS avg_health
      FROM (
        SELECT DISTINCT ON (business_id) business_id, overall_health
        FROM business_health_scores
        WHERE 1=1 ${businessCond}
        ORDER BY business_id, created_at DESC
      ) latest
    `),

    db.execute<{ success_count: number; total_count: number }>(sql`
      SELECT
        count(*) FILTER (WHERE status = 'success')::int AS success_count,
        count(*)::int AS total_count
      FROM monitoring_log_events
      WHERE event_type = 'self_heal' ${businessCond}
    `),

    db.execute<{ browser_count: number; research_started: number; research_completed: number }>(sql`
      SELECT
        count(*) FILTER (WHERE category = 'browser')::int AS browser_count,
        count(*) FILTER (WHERE component = 'research-loop' AND action = 'research_started')::int AS research_started,
        count(*) FILTER (WHERE component = 'research-loop' AND action = 'research_completed')::int AS research_completed
      FROM system_logs
      WHERE 1=1 ${businessCond}
    `),

    db.execute<{ component: string | null; message: string; severity: string; count: number; last_seen_at: string }>(sql`
      SELECT component, message, severity, count(*)::int AS count, max(created_at) AS last_seen_at
      FROM system_logs
      WHERE severity IN ('error', 'critical') ${businessCond}
      GROUP BY component, message, severity
      ORDER BY count DESC
      LIMIT 10
    `),

    db
      .select({ count: sql<number>`count(*)::int` })
      .from(businessRecommendationsTable)
      .where(
        businessId !== null
          ? and(
              eq(businessRecommendationsTable.status, "applied"),
              sql`${businessRecommendationsTable.suggestedToolId} is not null`,
              eq(businessRecommendationsTable.businessId, businessId),
            )
          : and(
              eq(businessRecommendationsTable.status, "applied"),
              sql`${businessRecommendationsTable.suggestedToolId} is not null`,
            ),
      ),

    db.execute<{ avg_seconds: string | null }>(sql`
      SELECT AVG(EXTRACT(EPOCH FROM (activated.activated_at - build_start.min_at))) AS avg_seconds
      FROM (
        SELECT system_instance_id, MIN(created_at) AS min_at
        FROM system_logs
        WHERE category = 'build' AND system_instance_id IS NOT NULL ${businessCond}
        GROUP BY system_instance_id
      ) build_start
      JOIN (
        SELECT system_instance_id, MIN(created_at) AS activated_at
        FROM system_logs
        WHERE category = 'deploy' AND action = 'system_activated' AND system_instance_id IS NOT NULL ${businessCond}
        GROUP BY system_instance_id
      ) activated ON activated.system_instance_id = build_start.system_instance_id
      WHERE activated.activated_at > build_start.min_at
    `),

    db.execute<{ avg_seconds: string | null }>(sql`
      SELECT AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))) AS avg_seconds
      FROM pending_approvals
      WHERE resolved_at IS NOT NULL ${businessCond}
    `),

    db
      .select({ id: businessesTable.id, name: businessesTable.name, origin: businessesTable.origin })
      .from(businessesTable)
      .orderBy(businessesTable.name)
      .limit(200),
  ]);

  const [totalsRow] = totalsRows;
  const avgHealthRaw = healthRows.rows[0]?.avg_health;
  const automation = automationRows.rows[0] ?? { success_count: 0, total_count: 0 };
  const browserResearch = browserResearchRows.rows[0] ?? { browser_count: 0, research_started: 0, research_completed: 0 };
  const [marketplaceRow] = marketplaceRows;
  const avgBuildRaw = buildTimeRows.rows[0]?.avg_seconds;
  const avgRecoveryRaw = recoveryTimeRows.rows[0]?.avg_seconds;

  res.json(
    GetAdminBusinessOpsAnalyticsResponse.parse(
      serialize({
        scopedBusinessId: businessId,
        totals: {
          total: totalsRow?.total ?? 0,
          built: totalsRow?.built ?? 0,
          imported: totalsRow?.imported ?? 0,
        },
        avgHealthScore: avgHealthRaw != null ? Math.round(Number(avgHealthRaw) * 10) / 10 : null,
        automationSuccessRate:
          automation.total_count > 0 ? Math.round((automation.success_count / automation.total_count) * 10000) / 100 : 0,
        automationEventCount: automation.total_count,
        browserResearchUsageCount: browserResearch.browser_count + browserResearch.research_started,
        browserResearchSuccessRate:
          browserResearch.research_started > 0
            ? Math.round((browserResearch.research_completed / browserResearch.research_started) * 10000) / 100
            : 0,
        marketplaceConversions: marketplaceRow?.count ?? 0,
        avgBuildTimeSeconds: avgBuildRaw != null ? Math.round(Number(avgBuildRaw)) : null,
        avgRecoveryTimeSeconds: avgRecoveryRaw != null ? Math.round(Number(avgRecoveryRaw)) : null,
        mostCommonErrors: errorRows.rows.map((r) => ({
          component: r.component,
          message: r.message,
          severity: r.severity,
          count: r.count,
          lastSeenAt: r.last_seen_at,
        })),
        businesses: businessOptionRows,
      }),
    ),
  );
});

// ── Live OpenRouter connection test ──────────────────────────────────────────
router.post("/admin/openrouter/test", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pingOpenRouter();
  res.json(TestAdminOpenRouterResponse.parse(result));
});

// ── Email delivery health check ───────────────────────────────────────────────
// Returns Resend API reachability + domain verification status for the platform
// sending domain (starksglobalgroup.net). No user credentials needed — uses
// the platform RESEND_API_KEY environment variable.

// In-memory store for the most recent test-send outcome so the GET status
// endpoint can surface it without a DB round-trip.
let lastEmailTestResult: {
  ok: boolean;
  to: string;
  latencyMs: number | null;
  error: string | null;
  testedAt: string;
} | null = null;

router.get("/admin/email-status", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const apiKey = process.env["RESEND_API_KEY"];
  if (!apiKey) {
    res.json({
      configured: false,
      fromAddress: null,
      domainVerified: false,
      domainStatus: "not_configured",
      latencyMs: 0,
      error: "RESEND_API_KEY not configured",
      lastTestResult: lastEmailTestResult,
    });
    return;
  }

  const FROM_DOMAIN = "starksglobalgroup.net";
  const FROM_ADDRESS = `noreply@${FROM_DOMAIN}`;
  const start = Date.now();

  try {
    const domainsRes = await fetch("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const latencyMs = Date.now() - start;

    if (!domainsRes.ok) {
      res.json({
        configured: true,
        fromAddress: FROM_ADDRESS,
        domainVerified: false,
        domainStatus: "api_error",
        latencyMs,
        error: `Resend API returned ${domainsRes.status}`,
        lastTestResult: lastEmailTestResult,
      });
      return;
    }

    const data = (await domainsRes.json()) as { data?: Array<{ name: string; status: string }> };
    const domains = data.data ?? [];
    const match = domains.find((d) => d.name === FROM_DOMAIN);

    res.json({
      configured: true,
      fromAddress: FROM_ADDRESS,
      domainVerified: match?.status === "verified",
      domainStatus: match?.status ?? "not_found",
      latencyMs,
      error: null,
      lastTestResult: lastEmailTestResult,
    });
  } catch (err: unknown) {
    res.json({
      configured: true,
      fromAddress: FROM_ADDRESS,
      domainVerified: false,
      domainStatus: "unreachable",
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
      lastTestResult: lastEmailTestResult,
    });
  }
});

// ── Email delivery test (sends a real email to the requesting admin) ──────────
router.post("/admin/email-status/test", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const apiKey = process.env["RESEND_API_KEY"];
  if (!apiKey) {
    res.status(400).json({ ok: false, error: "RESEND_API_KEY not configured" });
    return;
  }

  const [adminUser] = await db
    .select({ email: usersTable.email })
    .from(usersTable)
    .where(eq(usersTable.id, admin.id))
    .limit(1);
  const toEmail = adminUser?.email ?? "tylerstarks77@gmail.com";
  const start = Date.now();

  try {
    const { Resend } = await import("resend");
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send({
      from: "Starks Global Group <noreply@starksglobalgroup.net>",
      to: [toEmail],
      subject: "SBEP Email Health Check",
      text: `This is a test email from the SBEP admin email health check.\n\nIf you're reading this, email delivery is working correctly.\n\nSent: ${new Date().toISOString()}\nLatency: ${Date.now() - start}ms`,
    });
    if (error) {
      lastEmailTestResult = { ok: false, to: toEmail, latencyMs: null, error: error.message, testedAt: new Date().toISOString() };
      res.json({ ok: false, to: toEmail, error: error.message });
      return;
    }
    const latencyMs = Date.now() - start;
    lastEmailTestResult = { ok: true, to: toEmail, latencyMs, error: null, testedAt: new Date().toISOString() };
    res.json({ ok: true, to: toEmail, latencyMs, error: null });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    lastEmailTestResult = { ok: false, to: toEmail, latencyMs: null, error: errMsg, testedAt: new Date().toISOString() };
    res.json({ ok: false, to: toEmail, error: errMsg });
  }
});

// ── Credential key rotation ───────────────────────────────────────────────────
router.post("/admin/credentials/rotate-key", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const parsed = RotateCredentialKeyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { newKeyHex } = parsed.data;

  // Strict hex validation (OpenAPI schema only enforces length).
  if (!/^[0-9a-fA-F]{64}$/.test(newKeyHex)) {
    res.status(400).json({ error: "newKeyHex must be exactly 64 hexadecimal characters (0-9, a-f)." });
    return;
  }

  // Reject if the new key is the same as the current active key.
  const currentKeyHex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!currentKeyHex || currentKeyHex.length !== 64) {
    res.status(400).json({ error: "CREDENTIAL_ENCRYPTION_KEY is not configured on the server." });
    return;
  }
  if (newKeyHex === currentKeyHex) {
    res.status(400).json({ error: "The new key must be different from the current active key." });
    return;
  }

  const rows = await db
    .select({ id: userCredentialsTable.id, encryptedValue: userCredentialsTable.encryptedValue })
    .from(userCredentialsTable);

  const toRotate: Array<{ id: number; plaintext: string }> = [];
  let skippedCount = 0;
  const newKeyBuf = Buffer.from(newKeyHex, "hex");

  for (const row of rows) {
    // Try the new key first — if it works the row is already rotated.
    try {
      decryptWithKeyHex(row.encryptedValue, newKeyHex);
      skippedCount++;
      continue;
    } catch {
      // Expected: row was not encrypted with the new key yet.
    }

    // Decrypt with the current (old) key.
    try {
      const plaintext = decryptWithKeyHex(row.encryptedValue, currentKeyHex);
      toRotate.push({ id: row.id, plaintext });
    } catch (err) {
      req.log.error({ err, credentialId: row.id }, "rotate-key: failed to decrypt row with current key");
      res.status(400).json({
        error: `Credential row id=${row.id} could not be decrypted with the current key. Rotation aborted.`,
      });
      return;
    }
  }

  // Execute all re-encryptions in a single atomic transaction.
  if (toRotate.length > 0) {
    await db.transaction(async (tx) => {
      for (const { id, plaintext } of toRotate) {
        const newValue = encryptWithKey(plaintext, newKeyBuf);
        await tx
          .update(userCredentialsTable)
          .set({ encryptedValue: newValue, updatedAt: new Date() })
          .where(eq(userCredentialsTable.id, id));
      }
    });
  }

  const rotatedAt = new Date().toISOString();

  // 1. Switch the active key in-process so subsequent decrypt/encrypt uses the new key immediately.
  setActiveKey(newKeyHex);

  // 2. Insert an audit record into the dedicated rotation history table.
  await db.insert(encryptionKeyRotationsTable).values({
    rotatedAt: new Date(rotatedAt),
    rotatedByAdminId: admin.id,
    notes: `Admin-initiated rotation via API. Rotated ${toRotate.length} row(s), skipped ${skippedCount}.`,
  });

  // 3. Also persist to platform_settings as a backward-compatible fallback for any process that
  //    has not yet been updated to read from encryption_key_rotations.
  await db
    .insert(platformSettingsTable)
    .values({ key: "credential_key_rotated_at", value: rotatedAt, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: platformSettingsTable.key,
      set: { value: rotatedAt, updatedAt: new Date() },
    });

  // 4. Update the in-process timestamp override so getKeyRotationStatus() reflects the new date.
  setKeyRotatedAt(rotatedAt);

  await db.insert(adminActivityTable).values({
    action: "rotate_credential_key",
    resourceType: "credentials",
    resourceId: "user_credentials",
    details: JSON.stringify({ rotatedCount: toRotate.length, skippedCount, byUserId: admin.id }),
  });

  res.json(
    RotateCredentialKeyResponse.parse({ rotatedCount: toRotate.length, skippedCount, rotatedAt }),
  );
});

// ── Platform user management ─────────────────────────────────────────────────
router.get("/admin/platform-users", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const q = ListPlatformUsersQueryParams.safeParse(req.query);
  if (!q.success) {
    res.status(400).json({ error: q.error.message });
    return;
  }
  const { search, role, status, page: rawPage, perPage: rawPerPage } = q.data;
  const page = rawPage && rawPage > 0 ? rawPage : 1;
  const perPage = rawPerPage && rawPerPage > 0 ? Math.min(rawPerPage, 200) : 25;

  const conditions = [];
  if (search) {
    conditions.push(or(ilike(usersTable.email, `%${search}%`), ilike(usersTable.name, `%${search}%`)));
  }
  if (role) conditions.push(eq(usersTable.role, role));
  if (status === "active") conditions.push(eq(usersTable.active, true));
  if (status === "suspended") conditions.push(eq(usersTable.active, false));
  const where = conditions.length ? and(...conditions) : undefined;

  const [[totalRow], items] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(usersTable).where(where),
    db
      .select()
      .from(usersTable)
      .where(where)
      .orderBy(desc(usersTable.createdAt))
      .limit(perPage)
      .offset((page - 1) * perPage),
  ]);

  res.json(ListPlatformUsersResponse.parse(serialize({ items, total: totalRow.total, page, perPage })));
});

// ── Stripe live data ──────────────────────────────────────────────────────────
router.get("/admin/stripe/overview", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const stripe = await getUncachableStripeClient();

    const [charges, customers, subscriptions] = await Promise.all([
      stripe.charges.list({ limit: 50 }),
      stripe.customers.list({ limit: 50 }),
      stripe.subscriptions.list({ limit: 50, status: "all" }),
    ]);

    // Cross-reference Stripe customers with local DB by stripeCustomerId
    const customerIds = customers.data.map((c) => c.id);
    const localSubRows = customerIds.length > 0
      ? await db
          .select({
            userId: subscriptionsTable.userId,
            stripeCustomerId: subscriptionsTable.stripeCustomerId,
            tier: subscriptionsTable.tier,
            status: subscriptionsTable.status,
          })
          .from(subscriptionsTable)
          .where(inArray(subscriptionsTable.stripeCustomerId, customerIds))
      : [];
    const localSubByCustId: Record<string, typeof localSubRows[0]> = {};
    for (const s of localSubRows) { if (s.stripeCustomerId) localSubByCustId[s.stripeCustomerId] = s; }

    // Also cross-ref by email for customers not yet in subscriptions table
    const emails = customers.data.map((c) => c.email).filter((e): e is string => !!e);
    const localUserRows = emails.length > 0
      ? await db
          .select({ id: usersTable.id, email: usersTable.email, membershipTier: usersTable.membershipTier, membershipStatus: usersTable.membershipStatus })
          .from(usersTable)
          .where(inArray(usersTable.email, emails))
      : [];
    const localUserByEmail: Record<string, typeof localUserRows[0]> = {};
    for (const u of localUserRows) localUserByEmail[u.email] = u;

    const enrichedCustomers = customers.data.map((c) => {
      const localSub  = localSubByCustId[c.id];
      const localUser = localUserByEmail[c.email ?? ""];
      return {
        stripeCustomerId: c.id,
        email: c.email,
        name: c.name,
        created: c.created,
        hasLocalAccount: !!(localUser || localSub),
        localUserId: localUser?.id ?? null,
        localTier: localUser?.membershipTier ?? localSub?.tier ?? null,
        localStatus: localUser?.membershipStatus ?? localSub?.status ?? null,
      };
    });

    const successfulCharges = charges.data.filter((c) => c.status === "succeeded");
    const totalRevenueCents = successfulCharges.reduce((s, c) => s + c.amount, 0);
    const activeSubs = subscriptions.data.filter((s) => s.status === "active");
    const mrrCents = activeSubs.reduce((s, sub) => s + (sub.items.data[0]?.price?.unit_amount ?? 0), 0);

    res.json(
      serialize({
        summary: {
          totalRevenueCents,
          activeSubscriptions: activeSubs.length,
          mrrCents,
          totalCustomers: customers.data.length,
        },
        recentCharges: charges.data.map((c) => ({
          id: c.id,
          amount: c.amount,
          currency: c.currency,
          status: c.status,
          customerEmail: (c.billing_details as { email?: string | null })?.email ?? null,
          customerId: typeof c.customer === "string" ? c.customer : (c.customer as { id?: string } | null)?.id ?? null,
          description: c.description,
          created: c.created,
          refunded: c.refunded,
        })),
        customers: enrichedCustomers,
        activeSubscriptions: activeSubs.map((s) => {
          const stripeAny = s as any;
          return {
            id: s.id,
            customerId: typeof s.customer === "string" ? s.customer : (s.customer as { id?: string } | null)?.id ?? null,
            status: s.status,
            currentPeriodEnd: stripeAny.current_period_end ?? null,
            cancelAtPeriodEnd: stripeAny.cancel_at_period_end ?? false,
            amount: s.items.data[0]?.price?.unit_amount ?? 0,
            interval: s.items.data[0]?.price?.recurring?.interval ?? "month",
          };
        }),
      }),
    );
  } catch (err: unknown) {
    req.log.error({ err }, "Stripe overview error");
    const msg = err instanceof Error ? err.message : "Failed to fetch Stripe data";
    res.status(500).json({ error: msg });
  }
});

// ── GET /admin/stripe/status (also aliased as /admin/stripe-status) ───────────
router.get("/admin/stripe-status", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const priceId = process.env.STRIPE_PRICE_BUILDER
    ?? process.env.STRIPE_PRICE_PRO
    ?? process.env.STRIPE_PRICE_STARTER
    ?? null;

  if (!priceId) {
    res.json({ configured: false, mode: null, pricesReachable: false, message: "No Stripe price IDs configured (STRIPE_PRICE_BUILDER not set)" });
    return;
  }

  try {
    const stripe = await getUncachableStripeClient();
    const price = await stripe.prices.retrieve(priceId);
    const livemode: boolean = (price as unknown as { livemode: boolean }).livemode ?? false;
    res.json({
      configured: true,
      mode: livemode ? "live" : "test",
      pricesReachable: true,
      message: livemode ? "Stripe is in LIVE mode — real payments will be charged" : "Stripe is in TEST mode — no real payments",
    });
  } catch (err: unknown) {
    req.log.warn({ err }, "Stripe status check failed");
    res.json({ configured: true, mode: null, pricesReachable: false, message: err instanceof Error ? err.message : "Could not reach Stripe" });
  }
});

router.get("/admin/stripe/status", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const priceId = process.env.STRIPE_PRICE_BUILDER
    ?? process.env.STRIPE_PRICE_PRO
    ?? process.env.STRIPE_PRICE_STARTER
    ?? null;

  if (!priceId) {
    res.json({
      configured: false,
      mode: null,
      pricesReachable: false,
      message: "No Stripe price IDs configured (STRIPE_PRICE_BUILDER not set)",
    });
    return;
  }

  try {
    const stripe = await getUncachableStripeClient();
    const price = await stripe.prices.retrieve(priceId);
    const livemode: boolean = (price as unknown as { livemode: boolean }).livemode ?? false;
    res.json({
      configured: true,
      mode: livemode ? "live" : "test",
      pricesReachable: true,
      message: livemode
        ? "Stripe is in LIVE mode — real payments will be charged"
        : "Stripe is in TEST mode — no real payments",
    });
  } catch (err: unknown) {
    req.log.warn({ err }, "Stripe status check failed");
    res.json({
      configured: true,
      mode: null,
      pricesReachable: false,
      message: err instanceof Error ? err.message : "Could not reach Stripe",
    });
  }
});

// ── GET /admin/stripe/unprovisioned-sessions — unread unprovisioned payment notifications ──
router.get("/admin/stripe/unprovisioned-sessions", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const rows = await db
    .select()
    .from(notificationsTable)
    .where(
      and(
        eq(notificationsTable.read, false),
        like(notificationsTable.dedupeKey, "unprovisioned_payment_%"),
      ),
    )
    .orderBy(desc(notificationsTable.createdAt));

  res.json(serialize({ sessions: rows }));
});

// ── POST /admin/stripe/provision-user — create/link local user from Stripe ───
router.post("/admin/stripe/provision-user", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const schema = z.object({
    stripeCustomerId: z.string().min(1),
    email: z.string().email(),
    name: z.string().optional(),
    tier: z.enum(["builder", "operator", "empire"]),
    stripeSubscriptionId: z.string().optional(),
    /** If set, the notification with this id is marked read after successful provisioning. */
    notificationId: z.number().int().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid body", issues: parsed.error.issues });
    return;
  }
  const { stripeCustomerId, email, name, tier, stripeSubscriptionId, notificationId } = parsed.data;

  // Find or create the local user
  const [existingUser] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  let userId: number;
  let action: "created" | "updated";

  if (existingUser) {
    userId = existingUser.id;
    action  = "updated";
    await db.update(usersTable)
      .set({ membershipTier: tier, membershipStatus: "active" })
      .where(eq(usersTable.id, userId));
  } else {
    const bcrypt = (await import("bcryptjs")).default;
    const tempPass = crypto.randomBytes(24).toString("base64url");
    const passwordHash = await bcrypt.hash(tempPass, 10);
    const [newUser] = await db.insert(usersTable).values({
      email,
      name: name ?? null,
      passwordHash,
      role: "USER",
      membershipTier: tier,
      membershipStatus: "active",
      active: true,
      creditsBalance: 0,
    }).returning();
    userId = newUser.id;
    action  = "created";
  }

  // Upsert subscription record
  const [existingSub] = await db.select().from(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
  const subData = {
    stripeCustomerId,
    stripeSubscriptionId: stripeSubscriptionId ?? null,
    tier,
    status: "active" as const,
  };
  if (existingSub) {
    await db.update(subscriptionsTable).set(subData).where(eq(subscriptionsTable.userId, userId));
  } else {
    await db.insert(subscriptionsTable).values({ userId, ...subData });
  }

  // Grant credits only for newly created users
  if (action === "created") {
    await adjustCredits(userId, tierAllotment(tier), "tier_grant", { reason: `Manual provision: ${tier} plan` });
  }

  // Mark the source notification resolved so the admin alert clears
  if (notificationId) {
    await db
      .update(notificationsTable)
      .set({ read: true })
      .where(eq(notificationsTable.id, notificationId))
      .catch(() => { /* non-fatal */ });
  }

  const [finalUser] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  res.json(serialize({ user: finalUser, action }));
});

// ── GET /admin/platform-users/:id — full user detail for admin monitoring ────
router.get("/admin/platform-users/:id", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const userId = Number(req.params.id);
  if (!Number.isFinite(userId) || userId <= 0) {
    res.status(400).json({ error: "Invalid user id" });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const [systems, sessions, usageRows, recentUsage, creditHistory, realRevenueRow] = await Promise.all([
    db
      .select({
        id: systemInstancesTable.id,
        name: systemInstancesTable.name,
        blueprintId: systemInstancesTable.blueprintId,
        buildStatus: systemInstancesTable.buildStatus,
        healthStatus: systemInstancesTable.healthStatus,
        createdAt: systemInstancesTable.createdAt,
        updatedAt: systemInstancesTable.updatedAt,
      })
      .from(systemInstancesTable)
      .where(eq(systemInstancesTable.userId, userId))
      .orderBy(desc(systemInstancesTable.createdAt))
      .limit(50),
    db
      .select({
        id: chatSessionsTable.id,
        title: chatSessionsTable.title,
        messageCount: chatSessionsTable.messageCount,
        phase: chatSessionsTable.phase,
        createdAt: chatSessionsTable.createdAt,
        updatedAt: chatSessionsTable.updatedAt,
      })
      .from(chatSessionsTable)
      .where(eq(chatSessionsTable.userId, userId))
      .orderBy(desc(chatSessionsTable.updatedAt))
      .limit(50),
    db
      .select({
        requests: sql<number>`count(*)::int`,
        tokens: sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
        costUsd: sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      })
      .from(openrouterUsageTable)
      .where(eq(openrouterUsageTable.userId, userId)),
    db
      .select()
      .from(openrouterUsageTable)
      .where(eq(openrouterUsageTable.userId, userId))
      .orderBy(desc(openrouterUsageTable.createdAt))
      .limit(30),
    db
      .select()
      .from(creditTransactionsTable)
      .where(eq(creditTransactionsTable.userId, userId))
      .orderBy(desc(creditTransactionsTable.createdAt))
      .limit(30),
    db
      .select({
        total: sql<number>`coalesce(sum(${systemActivityEventsTable.amountCents}), 0)::int`,
      })
      .from(systemActivityEventsTable)
      .innerJoin(systemInstancesTable, eq(systemInstancesTable.id, systemActivityEventsTable.systemInstanceId))
      .where(
        and(
          eq(systemInstancesTable.userId, userId),
          eq(systemActivityEventsTable.eventType, "revenue"),
          sql`${systemActivityEventsTable.revenueProvider} is not null`,
        )
      ),
  ]);

  res.json(
    serialize({
      user,
      systems,
      sessions,
      usageSummary: usageRows[0] ?? { requests: 0, tokens: 0, costUsd: 0 },
      recentUsage,
      creditHistory,
      realRevenueCents: Number(realRevenueRow[0]?.total ?? 0),
    }),
  );
});

router.patch("/admin/platform-users/:id", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const params = UpdatePlatformUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const body = UpdatePlatformUserBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const set: Record<string, unknown> = {};
  if (body.data.role !== undefined) set.role = body.data.role;
  if (body.data.active !== undefined) set.active = body.data.active;
  if (body.data.name !== undefined) set.name = body.data.name;
  if (body.data.membershipTier !== undefined) set.membershipTier = body.data.membershipTier;
  if (body.data.membershipStatus !== undefined) set.membershipStatus = body.data.membershipStatus;

  if (Object.keys(set).length === 0) {
    res.status(400).json({ error: "No updatable fields provided" });
    return;
  }

  const [row] = await db.update(usersTable).set(set).where(eq(usersTable.id, params.data.id)).returning();
  if (!row) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  await db.insert(adminActivityTable).values({
    action: "update_user",
    resourceType: "user",
    resourceId: String(params.data.id),
    details: JSON.stringify({ by: admin.id, changes: set }),
  });

  res.json(UpdatePlatformUserResponse.parse(serialize(row)));
});

router.post("/admin/platform-users/:id/credits", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const params = AdjustPlatformUserCreditsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const body = AdjustPlatformUserCreditsBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const [user] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, params.data.id));
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const balance = await adjustCredits(params.data.id, body.data.delta, "admin_adjust", {
    reason: body.data.reason ?? `Admin adjustment by user #${admin.id}`,
  });

  await db.insert(adminActivityTable).values({
    action: "adjust_credits",
    resourceType: "user",
    resourceId: String(params.data.id),
    details: JSON.stringify({ by: admin.id, delta: body.data.delta, reason: body.data.reason ?? null }),
  });

  res.json(
    AdjustPlatformUserCreditsResponse.parse({ userId: params.data.id, balance, delta: body.data.delta }),
  );
});

// ── POST /admin/platform-users/:id/send-reset — admin-triggered password reset ─
router.post("/admin/platform-users/:id/send-reset", async (req, res): Promise<void> => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const userId = Number(req.params.id);
  if (!Number.isFinite(userId) || userId <= 0) {
    res.status(400).json({ error: "Invalid user id" });
    return;
  }

  const [user] = await db.select({ id: usersTable.id, email: usersTable.email, name: usersTable.name })
    .from(usersTable).where(eq(usersTable.id, userId));
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  await db.update(usersTable)
    .set({ resetToken: tokenHash, resetTokenExpiry: expiry })
    .where(eq(usersTable.id, userId));

  const sent = await sendPasswordResetEmail(user.email, rawToken);
  if (!sent) {
    res.status(502).json({ error: "Failed to send reset email — check Resend configuration" });
    return;
  }

  await db.insert(adminActivityTable).values({
    action: "send_password_reset",
    resourceType: "user",
    resourceId: String(userId),
    details: JSON.stringify({ by: admin.id, to: user.email }),
  });

  res.json({ ok: true, email: user.email });
});

// ── AI cost analytics (dedicated endpoint for the AI Analytics tab) ──────────
router.get("/admin/ai-analytics", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const days = req.query.days ? Math.min(Math.max(Number(req.query.days), 1), 365) : 30;

  const [dailyResult, [totals], [monthCost], [todayCost], modelRows, tierRows] = await Promise.all([
    // Daily AI usage with generate_series so zero-request days appear
    db.execute(sql`
      SELECT
        to_char(d.day, 'YYYY-MM-DD')               AS date,
        coalesce(count(u.id)::int,      0)          AS requests,
        coalesce(sum(u.total_tokens)::int, 0)       AS tokens,
        coalesce(sum(u.estimated_cost)::float, 0)   AS cost_usd
      FROM generate_series(
        date_trunc('day', now()) - ((${days}::int - 1) * interval '1 day'),
        date_trunc('day', now()),
        interval '1 day'
      ) AS d(day)
      LEFT JOIN openrouter_usage u
             ON date_trunc('day', u.created_at) = d.day
      GROUP BY d.day
      ORDER BY d.day
    `),
    // All-time totals
    db.select({
      totalRequests:     sql<number>`count(*)::int`,
      totalTokens:       sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
      totalCostUsd:      sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      successfulRequests: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} = 'true' then 1 else 0 end), 0)::int`,
      failedRequests:    sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} <> 'true' then 1 else 0 end), 0)::int`,
    }).from(openrouterUsageTable),
    // This month
    db.select({
      costUsd: sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      requests: sql<number>`count(*)::int`,
      tokens:   sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
    }).from(openrouterUsageTable)
      .where(gte(openrouterUsageTable.createdAt, sql`date_trunc('month', now())`)),
    // Today
    db.select({
      costUsd:  sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      requests: sql<number>`count(*)::int`,
      tokens:   sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
    }).from(openrouterUsageTable)
      .where(gte(openrouterUsageTable.createdAt, sql`date_trunc('day', now())`)),
    // Per-model breakdown with cost
    db.select({
      model:        openrouterUsageTable.model,
      requests:     sql<number>`count(*)::int`,
      tokens:       sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
      promptTokens: sql<number>`coalesce(sum(${openrouterUsageTable.promptTokens}), 0)::int`,
      completionTokens: sql<number>`coalesce(sum(${openrouterUsageTable.completionTokens}), 0)::int`,
      costUsd:      sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
      successCount: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} = 'true' then 1 else 0 end), 0)::int`,
      failureCount: sql<number>`coalesce(sum(case when ${openrouterUsageTable.success} <> 'true' then 1 else 0 end), 0)::int`,
    }).from(openrouterUsageTable)
      .groupBy(openrouterUsageTable.model)
      .orderBy(desc(sql`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)`)),
    // AI usage broken down by user membership tier
    db.select({
      tier:    usersTable.membershipTier,
      requests: sql<number>`count(${openrouterUsageTable.id})::int`,
      tokens:   sql<number>`coalesce(sum(${openrouterUsageTable.totalTokens}), 0)::int`,
      costUsd:  sql<number>`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)::float`,
    }).from(openrouterUsageTable)
      .innerJoin(usersTable, eq(openrouterUsageTable.userId, usersTable.id))
      .groupBy(usersTable.membershipTier)
      .orderBy(desc(sql`coalesce(sum(coalesce(${openrouterUsageTable.actualCost}::numeric, ${openrouterUsageTable.estimatedCost}::numeric)), 0)`)),
  ]);

  res.json({
    daily: (dailyResult.rows as any[]).map((r) => ({
      date:     r.date as string,
      requests: Number(r.requests),
      tokens:   Number(r.tokens),
      costUsd:  Number(r.cost_usd),
    })),
    totals: {
      totalRequests:     totals.totalRequests,
      totalTokens:       totals.totalTokens,
      totalCostUsd:      totals.totalCostUsd,
      successfulRequests: totals.successfulRequests,
      failedRequests:    totals.failedRequests,
    },
    thisMonth: { costUsd: monthCost.costUsd, requests: monthCost.requests, tokens: monthCost.tokens },
    today:     { costUsd: todayCost.costUsd, requests: todayCost.requests, tokens: todayCost.tokens },
    models:    modelRows,
    byTier:    tierRows,
    days,
  });
});

// ── Credit cost analytics (Phase 4) ──────────────────────────────────────────
// Aggregates credit consumption, revenue, and per-event-type breakdown.
router.get("/admin/analytics/credit-costs", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const [
    [txSummary],
    eventTypeRows,
    topConsumers,
    [monthlyRevenue],
  ] = await Promise.all([
    // All-time credit consumption summary from transaction ledger
    db.select({
      totalConsumed:  sql<number>`coalesce(sum(case when ${creditTransactionsTable.amount} < 0 then -${creditTransactionsTable.amount} else 0 end), 0)::int`,
      totalGranted:   sql<number>`coalesce(sum(case when ${creditTransactionsTable.type} in ('signup_grant','tier_grant') and ${creditTransactionsTable.amount} > 0 then ${creditTransactionsTable.amount} else 0 end), 0)::int`,
      totalPurchased: sql<number>`coalesce(sum(case when ${creditTransactionsTable.type} = 'wallet_purchase' and ${creditTransactionsTable.amount} > 0 then ${creditTransactionsTable.amount} else 0 end), 0)::int`,
    }).from(creditTransactionsTable),

    // Credits consumed broken down by event type (ai_call, browser_action, etc.)
    db.select({
      eventType:    creditUsageEventsTable.eventType,
      totalCredits: sql<number>`coalesce(sum(${creditUsageEventsTable.creditsConsumed}), 0)::int`,
      totalCalls:   sql<number>`count(*)::int`,
      avgCredits:   sql<number>`round(avg(${creditUsageEventsTable.creditsConsumed}), 1)::float`,
    }).from(creditUsageEventsTable)
      .groupBy(creditUsageEventsTable.eventType)
      .orderBy(desc(sql`sum(${creditUsageEventsTable.creditsConsumed})`)),

    // Top 10 credit consumers by usage type
    db.select({
      userId:        creditTransactionsTable.userId,
      email:         usersTable.email,
      tier:          usersTable.membershipTier,
      totalConsumed: sql<number>`coalesce(sum(case when ${creditTransactionsTable.amount} < 0 then -${creditTransactionsTable.amount} else 0 end), 0)::int`,
    }).from(creditTransactionsTable)
      .innerJoin(usersTable, eq(creditTransactionsTable.userId, usersTable.id))
      .where(eq(creditTransactionsTable.type, "usage"))
      .groupBy(creditTransactionsTable.userId, usersTable.email, usersTable.membershipTier)
      .orderBy(desc(sql`sum(case when ${creditTransactionsTable.amount} < 0 then -${creditTransactionsTable.amount} else 0 end)`))
      .limit(10),

    // This month's credit wallet revenue (wallet purchases only)
    db.select({
      creditsRevenue: sql<number>`coalesce(sum(case when ${creditTransactionsTable.type} = 'wallet_purchase' and ${creditTransactionsTable.amount} > 0 then ${creditTransactionsTable.amount} else 0 end), 0)::int`,
    }).from(creditTransactionsTable)
      .where(gte(creditTransactionsTable.createdAt, sql`date_trunc('month', now())`)),
  ]);

  res.json({
    allTime: txSummary,
    byEventType: eventTypeRows,
    topConsumers,
    thisMonth: { walletCreditsRevenue: monthlyRevenue?.creditsRevenue ?? 0 },
    rateInfo: {
      baseCreditsPerDollar: 50,
      note: "Custom purchase rate. Preset tiers offer 60–100 cr/$ for larger amounts.",
    },
  });
});

// ── Platform configuration (tier limits, infra cost) ─────────────────────────
router.get("/admin/platform-config", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const [row] = await db
    .select({ value: platformSettingsTable.value })
    .from(platformSettingsTable)
    .where(eq(platformSettingsTable.key, "monthly_infra_cents"));

  const monthlyInfraCents = row ? parseInt(row.value, 10) : 0;

  // Only expose canonical tiers (exclude legacy aliases)
  const canonicalTiers = ["free", "builder", "operator", "empire"] as const;
  const tierSystemLimits: Record<string, number> = {};
  const tierAllotments: Record<string, number> = {};
  const tierPrices: Record<string, number> = {};
  const tierNames: Record<string, string> = {};

  for (const tier of canonicalTiers) {
    tierSystemLimits[tier] = TIER_SYSTEM_LIMITS[tier] ?? 1;
    tierAllotments[tier]   = TIER_ALLOTMENTS[tier]   ?? 0;
    tierPrices[tier]       = TIER_PRICES[tier]        ?? 0;
    tierNames[tier]        = TIER_NAMES[tier]         ?? tier;
  }

  res.json({ tierSystemLimits, tierAllotments, tierPrices, tierNames, monthlyInfraCents });
});

router.patch("/admin/platform-config", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const Body = z.object({
    monthlyInfraCents: z.number().int().min(0).max(100_000_00),
  });
  const parsed = Body.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "monthlyInfraCents must be a non-negative integer (cents)" });
    return;
  }
  const { monthlyInfraCents } = parsed.data;

  await db
    .insert(platformSettingsTable)
    .values({ key: "monthly_infra_cents", value: String(monthlyInfraCents) })
    .onConflictDoUpdate({
      target: platformSettingsTable.key,
      set: { value: String(monthlyInfraCents), updatedAt: new Date() },
    });

  res.json({ monthlyInfraCents });
});

// ── GET /api/admin/marketplace-stats ─────────────────────────────────────────
router.get("/admin/marketplace-stats", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const toolStats = await db
    .select({
      id: toolsTable.id,
      name: toolsTable.name,
      description: toolsTable.description,
      affiliateLink: toolsTable.affiliateLink,
      pricing: toolsTable.pricing,
      activeStatus: toolsTable.activeStatus,
      categoryName: toolCategoriesTable.name,
      selectionCount: sql<number>`count(${userToolSelectionsTable.id})::int`,
    })
    .from(toolsTable)
    .leftJoin(toolCategoriesTable, eq(toolsTable.categoryId, toolCategoriesTable.id))
    .leftJoin(userToolSelectionsTable, eq(toolsTable.id, userToolSelectionsTable.toolId))
    .groupBy(toolsTable.id, toolCategoriesTable.name)
    .orderBy(sql`count(${userToolSelectionsTable.id}) desc`);

  const totalSelections = toolStats.reduce((sum, t) => sum + (t.selectionCount ?? 0), 0);
  const activeTools = toolStats.filter((t) => t.activeStatus).length;
  const toolsWithAffiliate = toolStats.filter((t) => t.affiliateLink).length;

  const categoryBreakdown: Record<string, { count: number; selections: number }> = {};
  for (const t of toolStats) {
    const cat = t.categoryName ?? "Uncategorized";
    if (!categoryBreakdown[cat]) categoryBreakdown[cat] = { count: 0, selections: 0 };
    categoryBreakdown[cat].count++;
    categoryBreakdown[cat].selections += t.selectionCount ?? 0;
  }

  res.json(
    serialize({
      tools: toolStats,
      summary: {
        totalTools: toolStats.length,
        activeTools,
        toolsWithAffiliate,
        totalSelections,
      },
      categoryBreakdown,
    }),
  );
});

// ── POST /api/admin/push-platform-update ─────────────────────────────────────
// Sends a platform-wide push notification to all users with notifyPlatform=true
router.post("/admin/push-platform-update", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({
    title: z.string().min(1).max(100),
    body: z.string().min(1).max(300),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "title and body are required" });
    return;
  }
  const { title, body } = parsed.data;

  const users = await db
    .select({ expoPushToken: usersTable.expoPushToken })
    .from(usersTable)
    .where(eq(usersTable.notifyPlatform, true));

  const targets = users.filter((u) => !!u.expoPushToken);

  // Fire-and-forget: send to all opted-in users in parallel
  await Promise.allSettled(
    targets.map((u) =>
      sendPushNotification(u.expoPushToken!, title, body, { type: "platform_update" }),
    ),
  );

  res.json({ sent: targets.length });
});

// ── GET /api/admin/email-health ───────────────────────────────────────────────
// Platform-wide email delivery health and volume stats for the admin dashboard.
router.get("/admin/email-health", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  // Derive all metrics from timestamp columns so they're additive and not
  // overwritten as the email progresses through the status lifecycle.
  const thirtyDay = await pool.query<{
    total_sent: string; total_delivered: string; total_opened: string;
    total_clicked: string; total_bounced: string; total_unsubscribed: string;
    total_failed: string; active_senders: string; today_sent: string;
  }>(`
    SELECT
      COUNT(*) FILTER (WHERE status != 'failed')                              AS total_sent,
      COUNT(*) FILTER (WHERE delivered_at IS NOT NULL)                        AS total_delivered,
      COUNT(*) FILTER (WHERE opened_at IS NOT NULL)                           AS total_opened,
      COUNT(*) FILTER (WHERE clicked_at IS NOT NULL)                          AS total_clicked,
      COUNT(*) FILTER (WHERE bounced_at IS NOT NULL OR status = 'bounced')    AS total_bounced,
      COUNT(*) FILTER (WHERE unsubscribed_at IS NOT NULL OR status = 'unsubscribed') AS total_unsubscribed,
      COUNT(*) FILTER (WHERE status = 'failed')                               AS total_failed,
      COUNT(DISTINCT user_id)                                                 AS active_senders,
      COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE AND status != 'failed') AS today_sent
    FROM email_deliveries
    WHERE created_at > NOW() - INTERVAL '30 days'
  `);

  const campaignRow = await pool.query<{ total_campaigns: string; sent_campaigns: string }>(`
    SELECT
      COUNT(*) AS total_campaigns,
      COUNT(*) FILTER (WHERE status = 'sent') AS sent_campaigns
    FROM email_campaigns
    WHERE created_at > NOW() - INTERVAL '30 days'
  `);

  const stats = thirtyDay.rows[0] ?? {};
  const camps = campaignRow.rows[0] ?? {};

  const totalSent      = Number(stats.total_sent ?? 0);
  const totalDelivered = Number(stats.total_delivered ?? 0);
  const totalOpened    = Number(stats.total_opened ?? 0);
  const totalClicked   = Number(stats.total_clicked ?? 0);
  const totalBounced   = Number(stats.total_bounced ?? 0);
  const totalFailed    = Number(stats.total_failed ?? 0);

  res.json({
    period: "last_30_days",
    volume: {
      totalSent,
      totalDelivered,
      totalFailed,
      todaySent: Number(stats.today_sent ?? 0),
      activeSenders: Number(stats.active_senders ?? 0),
    },
    engagement: {
      openRate:        totalDelivered > 0 ? +(totalOpened   / totalDelivered * 100).toFixed(1) : 0,
      clickRate:       totalDelivered > 0 ? +(totalClicked  / totalDelivered * 100).toFixed(1) : 0,
      bounceRate:      totalSent > 0      ? +(totalBounced  / totalSent      * 100).toFixed(1) : 0,
      deliveryRate:    totalSent > 0      ? +(totalDelivered/ totalSent      * 100).toFixed(1) : 0,
      unsubscribes:    Number(stats.total_unsubscribed ?? 0),
    },
    campaigns: {
      total:  Number(camps.total_campaigns ?? 0),
      sent:   Number(camps.sent_campaigns  ?? 0),
    },
  });
});

export default router;
