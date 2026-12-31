import { pool, db, usersTable, scheduledTasksTable, systemInstancesTable, systemActivityEventsTable, notificationsTable, abTestsTable, abVariantsTable, emailSequencesTable, emailSequenceStepsTable, emailSubscribersTable, emailDeliveriesTable, scheduledPostsTable } from "@workspace/db";
import { eq, and, lte, sql, gt } from "drizzle-orm";
import { logger } from "../logger";
import { runIfLockAcquired, SCHEDULER_LOCK_KEY } from "./single-runner";
import { loadConnectorCredentials } from "../connector-actions";
import { complete } from "../openrouter";
import { MODELS } from "../models";
import { sendWeeklyDigestEmail } from "../email";
import { sendPushNotification } from "../push";
import { computeNextRunAt as _computeNextRunAt, type ScheduleType } from "./schedule-time";
import { publish, PUBLISHING_CHANNELS } from "../publishing";
import { sendEmailViaCredentials, getBaseUrl as getSocialBaseUrl } from "../sendgrid";
import { recomputeAllActiveSystemsHealth, recomputeAllActiveBusinessesHealth } from "../health-monitor";
import { attemptSelfHeal } from "../self-healing";
import { loadCredentials as loadSystemCredentials, notifyOutOfCredits } from "./worker";
import { businessesTable } from "@workspace/db";
import { enqueue, reclaimHungJobs } from "./jobs";
import { executeScheduledTask as executeTask, scheduledScope } from "./scheduled-task-execution";
import { notifyUser } from "../notify";
import { credentialDisplayName } from "../connectors/catalog-map";
import { OutOfCreditsError } from "../credits";
import { createPendingApproval } from "../approvals";
import { hasOperationsModeAccess } from "../operations-gate";
import { runScheduledResearch } from "../research-engine/scheduled";
import { runDueContinuousResearchMissions } from "../continuous-intelligence";
import { measureRecommendationOutcomes } from "../recommendation-outcomes";
import { runOpportunityScan } from "../research-engine/opportunity-scan";
import { runDueStrategyReviews, applyHeldReviews } from "../strategy-reviews";
import { invokeMemoryMaintenanceBrain } from "../memory-engine/brain-implementation";
import { invokeSelfImprovingDistillationBrain } from "../cognitive-foundation/canonical-brain-implementations";
import { initializeBusinessDna, publishBusinessEvent, redriveDueBusinessEvents } from "../business-intelligence";
// A-03 fix: expire stale DOL execution sessions on a regular interval
import { expireStaleSessionsLocal } from "../digital-operating-layer/dol-session-engine";
import { registerRuntimeWorker, startWorkerHeartbeat, stopRuntimeWorker, type RuntimeWorkerRegistration } from "./workers";
import { runComputeAutoReplenishmentSweep, runComputeCreditProtectionSweep, runComputeUsageReconciliationSweep } from "../compute/credits";
import { getUncachableStripeClient } from "../stripe";
import { createComputeProvider } from "../compute/provider-gateway";
import { openRouterCatalogRefreshEnabled, refreshOpenRouterModelCatalog } from "../model-catalog";
import { runComputeLifecycleOptimizationSweep } from "../compute/optimization";

const POLL_INTERVAL_MS = 60_000;
let running = false;
let inFlight: Promise<void> = Promise.resolve();
let schedulerWorker: RuntimeWorkerRegistration | null = null;
let stopSchedulerHeartbeat: (() => void) | null = null;

// ─── Persistent scheduler state ───────────────────────────────────────────────
// Each sub-task's "last ran at" timestamp is stored in a small DB table so it
// survives process restarts. An in-memory cache (populated at startup) keeps
// every tick fast — the DB is only written when a task actually fires.

const stateCache = new Map<string, number>();

async function ensureSchedulerStateTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS scheduler_state (
      task_key   TEXT        PRIMARY KEY,
      last_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function loadSchedulerState(): Promise<void> {
  try {
    const rows = await pool.query<{ task_key: string; last_run_at: Date }>(
      `SELECT task_key, last_run_at FROM scheduler_state`,
    );
    // Keep the newer of the cached and stored timestamps: a local run whose
    // state write failed must not be rolled back to the older DB value.
    for (const row of rows.rows) {
      const stored = new Date(row.last_run_at).getTime();
      stateCache.set(row.task_key, Math.max(stored, stateCache.get(row.task_key) ?? 0));
    }
    logger.debug({ keys: rows.rowCount }, "Scheduler state loaded from DB");
  } catch (err) {
    logger.warn({ err }, "Failed to load scheduler state from DB — all tasks will start fresh");
  }
}

function getState(key: string): number {
  return stateCache.get(key) ?? 0;
}

async function setState(key: string, ts: number): Promise<void> {
  stateCache.set(key, ts);
  try {
    await pool.query(
      `INSERT INTO scheduler_state (task_key, last_run_at)
       VALUES ($1, $2)
       ON CONFLICT (task_key) DO UPDATE SET last_run_at = EXCLUDED.last_run_at`,
      [key, new Date(ts)],
    );
  } catch (err) {
    logger.warn({ err, key }, "Failed to persist scheduler state to DB");
  }
}

function computeNextRunAt(scheduleType: ScheduleType, scheduleConfig: Record<string, unknown>): Date {
  return _computeNextRunAt(scheduleType, scheduleConfig, new Date());
}

// Run all tasks that are due. Each occurrence is compiled into the existing
// durable runtime queue before execution; the schedule advance and job insert commit
// atomically, so a scheduler interruption neither loses the occurrence nor enqueues it twice.
async function processDueTasks(): Promise<void> {
  const now = new Date();

  const dueTasks = await pool.query<{
    id: number;
    system_instance_id: number;
    user_id: number;
    name: string;
    schedule_type: string;
    schedule_config: Record<string, unknown>;
    next_run_at: Date | null;
  }>(
    `SELECT id, system_instance_id, user_id, name, schedule_type, schedule_config, next_run_at
     FROM scheduled_tasks
     WHERE enabled = true AND next_run_at <= $1
     LIMIT 50`,
    [now],
  );

  if (dueTasks.rowCount === 0) return;

  logger.info({ count: dueTasks.rowCount }, "Scheduler queueing due tasks");

  for (const row of dueTasks.rows) {
    if (!row.next_run_at) continue;
    const occurrenceAt = row.next_run_at;
    const scheduleType = row.schedule_type as ScheduleType;
    const nextRun = computeNextRunAt(scheduleType, row.schedule_config);
    const existingOccurrence = await pool.query<{ job_id: string; status: string }>(
      `SELECT job_id, status FROM runtime_jobs
       WHERE job_type = 'scheduled_task'
         AND payload->>'scheduledTaskId' = $1
         AND (
           payload->>'occurrenceAt' = $2
           OR status IN ('queued', 'active', 'retrying', 'paused')
         )
       LIMIT 1`,
      [String(row.id), occurrenceAt.toISOString()],
    );

    if ((existingOccurrence.rowCount ?? 0) > 0) {
      await pool.query(
        `UPDATE scheduled_tasks SET next_run_at = $1, last_run_at = $2, updated_at = NOW()
         WHERE id = $3 AND next_run_at = $4`,
        [nextRun, now, row.id, occurrenceAt],
      );
      logger.info({ taskId: row.id, existingJobId: existingOccurrence.rows[0]!.job_id, existingStatus: existingOccurrence.rows[0]!.status }, "Scheduled task occurrence already materialized or overlapped an active durable job; occurrence coalesced");
      continue;
    }

    try {
      await enqueue("scheduled_task", {
        scheduledTaskId: row.id,
        occurrenceAt: occurrenceAt.toISOString(),
        userId: row.user_id,
        systemInstanceId: row.system_instance_id,
      }, {
        userId: row.user_id,
        systemInstanceId: row.system_instance_id,
        idempotencyKey: `scheduled-task:${row.id}:${occurrenceAt.getTime()}`,
        maxAttempts: 1,
        timeoutMs: 9 * 60_000,
        afterInsert: async (tx) => {
          const updated = await tx.update(scheduledTasksTable)
            .set({ nextRunAt: nextRun, lastRunAt: now, updatedAt: now })
            .where(and(eq(scheduledTasksTable.id, row.id), eq(scheduledTasksTable.nextRunAt, occurrenceAt)))
            .returning({ id: scheduledTasksTable.id });
          if (!updated.length) throw new Error(`Scheduled task ${row.id} changed before its occurrence could be claimed`);
        },
      });
    } catch (err) {
      logger.warn({ err, taskId: row.id, name: row.name }, "Failed to enqueue durable scheduled task occurrence");
    }
  }
}

// ─── Weekly digest (runs once per week) ──────────────────────────────────────

const WEEKLY_DIGEST_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

async function processWeeklyDigest(): Promise<void> {
  const now = Date.now();
  if (now - getState("weekly_digest") < WEEKLY_DIGEST_INTERVAL_MS) return;
  await setState("weekly_digest", now);

  const weekAgo = new Date(now - 7 * 86_400_000);

  const users = await pool.query<{ id: number; name: string | null; email: string; expo_push_token: string | null }>(
    `SELECT u.id, u.name, u.email, u.expo_push_token
     FROM users u
     JOIN system_instances si ON si.user_id = u.id
     WHERE u.active = true
     GROUP BY u.id`,
  );

  if (users.rowCount === 0) return;

  logger.info({ userCount: users.rowCount }, "Weekly digest: sending");

  let sent = 0;
  for (const user of users.rows) {
    try {
      const instances = await pool.query<{ id: number; name: string; build_status: string }>(
        `SELECT id, name, build_status FROM system_instances WHERE user_id = $1`,
        [user.id],
      );

      const instanceIds = instances.rows.map((i) => i.id);
      const revenueRow = await pool.query<{ total: number; count: number }>(
        `SELECT COALESCE(SUM(amount_cents), 0)::int AS total, COUNT(*)::int AS count
         FROM system_activity_events
         WHERE system_instance_id = ANY($1)
           AND event_type = 'revenue'
           AND created_at >= $2`,
        [instanceIds.length > 0 ? instanceIds : [-1], weekAgo],
      );

      const activeSystems        = instances.rows.filter((i) => i.build_status === "active").length;
      const weeklyRevenueDollars = (revenueRow.rows[0]?.total ?? 0) / 100;
      const context = `User: ${user.name ?? user.email}. Active systems: ${activeSystems}/${instances.rowCount}. Revenue last 7 days: $${weeklyRevenueDollars.toFixed(2)} (${revenueRow.rows[0]?.count ?? 0} events).`;

      const result = await complete({
        userId: user.id,
        prompt: `Write a concise, motivating 2–3 sentence "What's Working" weekly digest for this SBEP user. Mention a specific win if there is revenue, and suggest one concrete next action. Context: ${context}`,
        model: MODELS.utility,
        systemPrompt: "You are the SBEP AI advisor. Write short, encouraging, actionable weekly digests. Be specific and upbeat. No fluff.",
      });

      if (!result.content) continue;

      // In-app notification
      await db.insert(notificationsTable).values({
        userId: user.id,
        title: "Your Weekly Digest — What's Working",
        message: result.content,
        notificationType: "info",
        read: false,
      });

      // Email (fire-and-forget)
      sendWeeklyDigestEmail(
        user.email,
        user.name ?? user.email,
        result.content,
        { activeSystems, weeklyRevenueDollars },
      ).catch((err: unknown) => {
        logger.warn({ userId: user.id, err }, "Scheduled weekly digest email failed");
      });

      // Push (fire-and-forget)
      if (user.expo_push_token) {
        sendPushNotification(
          user.expo_push_token,
          "📊 Your Weekly Digest",
          result.content.slice(0, 150) + (result.content.length > 150 ? "…" : ""),
          { screen: "dashboard" },
        ).catch((err: unknown) => {
          logger.warn({ userId: user.id, err }, "Scheduled weekly digest push failed");
        });
      }

      sent++;
    } catch (err: unknown) {
      if (err instanceof OutOfCreditsError) {
        await notifyOutOfCredits(user.id, "Your weekly digest");
      }
      logger.warn({ userId: user.id, err }, "Weekly digest failed for user");
    }
  }

  logger.info({ sent, total: users.rowCount }, "Weekly digest: complete");
}

// ─── A/B Test winner selection (runs nightly) ─────────────────────────────────

const AB_TEST_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

async function processABTests(): Promise<void> {
  const now = Date.now();
  if (now - getState("ab_test_check") < AB_TEST_CHECK_INTERVAL_MS) return;
  await setState("ab_test_check", now);

  const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
  const fortyEightHoursAgo = new Date(now - 48 * 60 * 60 * 1000);

  // Find running tests ready to conclude:
  // landing_page: 100+ total visits OR 7 days old
  // email_subject: 48 hours old (subject line open rate window)
  const candidateTests = await pool.query<{
    id: number;
    user_id: number;
    system_instance_id: number;
    name: string;
    type: string;
    created_at: Date;
    config: Record<string, unknown>;
    total_visits: string;
  }>(
    `SELECT t.id, t.user_id, t.system_instance_id, t.name, t.type, t.created_at, t.config,
            COALESCE(SUM(v.visits), 0) AS total_visits
     FROM ab_tests t
     LEFT JOIN ab_variants v ON v.test_id = t.id
     WHERE t.status = 'running'
     GROUP BY t.id
     HAVING
       (t.type = 'landing_page' AND (COALESCE(SUM(v.visits), 0) >= 100 OR t.created_at <= $1))
       OR
       (t.type = 'email_subject' AND t.created_at <= $2)`,
    [sevenDaysAgo, fortyEightHoursAgo],
  );

  if (candidateTests.rowCount === 0) return;

  logger.info({ count: candidateTests.rowCount }, "A/B test winner selection running");

  for (const row of candidateTests.rows) {
    const variants = await pool.query<{
      id: number;
      name: string;
      visits: number;
      conversions: number;
      content_ref: string;
      conversion_events: Record<string, number> | null;
    }>(
      `SELECT id, name, visits, conversions, content_ref, conversion_events FROM ab_variants WHERE test_id = $1 ORDER BY id`,
      [row.id],
    );

    if (variants.rowCount === 0) continue;

    // Pick winning variant.
    // - landing_page tests: highest conversion rate (conversions / max(visits, 1))
    // - email_subject tests: highest open rate (email_open events / max(visits, 1))
    let winnerVariant = variants.rows[0]!;
    for (const v of variants.rows) {
      const scoreOf = (variant: typeof v): number => {
        if (row.type === "email_subject") {
          const opens = (variant.conversion_events?.email_open ?? 0);
          return opens / Math.max(variant.visits, 1);
        }
        return variant.conversions / Math.max(variant.visits, 1);
      };
      if (scoreOf(v) > scoreOf(winnerVariant)) winnerVariant = v;
    }

    const concludedAt = new Date();
    await pool.query(
      `UPDATE ab_tests SET status = 'concluded', winner_variant_id = $1, concluded_at = $2 WHERE id = $3`,
      [winnerVariant.id, concludedAt, row.id],
    );

    // Archive all losing variants
    await pool.query(
      `UPDATE ab_variants SET status = 'archived' WHERE test_id = $1 AND id != $2`,
      [row.id, winnerVariant.id],
    ).catch((err: unknown) => {
      logger.warn({ err, testId: row.id }, "Failed to archive losing variants");
    });

    // For landing_page tests: promote the winning variant's HTML to the landing
    // page. This is an autonomous, user-facing change. For businesses running
    // under ASH Operations Mode we don't apply it silently — we queue a pending
    // approval (logged + reversible via lib/approval-executor.ts) so the owner
    // signs off first. Otherwise (no linked business / not on Operations Mode)
    // we keep the original auto-promote behavior.
    let promotionGated = false;
    if (row.type === "landing_page") {
      const landingPageId = (row.config as Record<string, unknown>)?.landingPageId as number | undefined;
      if (landingPageId && winnerVariant.content_ref.length > 200) {
        const [biz] = await db
          .select({ id: businessesTable.id, ownerId: businessesTable.ownerId })
          .from(businessesTable)
          .where(eq(businessesTable.systemInstanceId, row.system_instance_id))
          .limit(1);

        if (biz) {
          const [owner] = await db
            .select({ membershipTier: usersTable.membershipTier, role: usersTable.role })
            .from(usersTable)
            .where(eq(usersTable.id, biz.ownerId));

          if (hasOperationsModeAccess(owner?.membershipTier, owner?.role)) {
            promotionGated = true;
            const convRate = ((winnerVariant.conversions / Math.max(winnerVariant.visits, 1)) * 100).toFixed(1);
            await createPendingApproval({
              businessId: biz.id,
              userId: biz.ownerId,
              category: "schedulePosts",
              riskLevel: "high",
              title: `Promote A/B winner "${winnerVariant.name}" to your landing page`,
              description: `ASH selected "${winnerVariant.name}" as the winning variant for "${row.name}" (${convRate}% conversion rate). Approve to publish it live — you can undo this afterwards.`,
              payload: {
                action: "promote_ab_variant",
                landingPageId,
                winnerHtml: winnerVariant.content_ref,
                systemInstanceId: row.system_instance_id,
                winnerName: winnerVariant.name,
              },
            });
          }
        }

        if (!promotionGated) {
          await pool.query(
            `UPDATE landing_pages SET html_content = $1 WHERE id = $2`,
            [winnerVariant.content_ref, landingPageId],
          ).catch((err: unknown) => {
            logger.error({ err, testId: row.id, landingPageId }, "Failed to promote winning variant to landing page");
          });
        }
      }
    }

    await db.insert(systemActivityEventsTable).values({
      systemInstanceId: row.system_instance_id,
      eventType: "info",
      description: `A/B Test "${row.name}" concluded — winner: ${winnerVariant.name} (${winnerVariant.conversions} conv / ${winnerVariant.visits} visits)`,
      metadata: JSON.stringify({
        testId: row.id,
        testType: row.type,
        winnerVariantId: winnerVariant.id,
        winnerName: winnerVariant.name,
        visits: winnerVariant.visits,
        conversions: winnerVariant.conversions,
      }),
    });

    const landingSuffix =
      row.type !== "landing_page"
        ? ""
        : promotionGated
          ? " ASH needs your approval before publishing the winner — review it in your approvals queue."
          : " Your landing page has been updated to show the winning variant.";
    await db.insert(notificationsTable).values({
      userId: row.user_id,
      title: `A/B Test Complete: ${row.name}`,
      message: `Your ${row.type === "email_subject" ? "email subject" : "landing page"} A/B test "${row.name}" has concluded. Winner: "${winnerVariant.name}" (${((winnerVariant.conversions / Math.max(winnerVariant.visits, 1)) * 100).toFixed(1)}% conversion rate).${landingSuffix}`,
      notificationType: "info",
      read: false,
    });

    logger.info({ testId: row.id, type: row.type, winnerId: winnerVariant.id, winnerName: winnerVariant.name }, "A/B test concluded");
  }
}

// ─── Email sequence delivery engine ──────────────────────────────────────────
// Runs every 5 minutes. Finds active sequences and delivers steps that are due
// to subscribers based on their subscription date + step delayDays.

const EMAIL_SEQUENCE_INTERVAL_MS = 5 * 60 * 1000;

async function processEmailSequences(): Promise<void> {
  const now = Date.now();
  if (now - getState("email_sequence") < EMAIL_SEQUENCE_INTERVAL_MS) return;
  await setState("email_sequence", now);

  // Get all active sequences that have a linked list
  const sequences = await pool.query<{
    id: number;
    user_id: number;
    list_id: number;
  }>(
    `SELECT id, user_id, list_id FROM email_sequences WHERE status = 'active' AND list_id IS NOT NULL`,
  );
  if (sequences.rowCount === 0) return;

  for (const seq of sequences.rows) {
    try {
      // Get all steps for this sequence, ordered by delay
      const stepsRes = await pool.query<{
        id: number;
        step_number: number;
        subject: string;
        body: string;
        delay_days: number;
      }>(
        `SELECT id, step_number, subject, body, delay_days FROM email_sequence_steps WHERE sequence_id = $1 ORDER BY step_number`,
        [seq.id],
      );
      if (stepsRes.rowCount === 0) continue;
      const steps = stepsRes.rows;

      // Get active subscribers in the linked list
      const subsRes = await pool.query<{
        id: number;
        email: string;
        first_name: string | null;
        last_name: string | null;
        created_at: Date;
      }>(
        `SELECT id, email, first_name, last_name, created_at FROM email_subscribers WHERE list_id = $1 AND status = 'active'`,
        [seq.list_id],
      );
      if (subsRes.rowCount === 0) continue;

      const nowDate = new Date();

      for (const sub of subsRes.rows) {
        // Determine which step(s) this subscriber is due for
        // A step is due when: subscribedAt + delayDays <= now
        // AND the subscriber hasn't received this step yet
        for (const step of steps) {
          const dueAt = new Date(sub.created_at);
          dueAt.setDate(dueAt.getDate() + step.delay_days);
          if (dueAt > nowDate) continue; // not due yet

          // Check if already delivered
          const alreadySent = await pool.query<{ count: string }>(
            `SELECT COUNT(*) AS count FROM email_deliveries WHERE sequence_id = $1 AND step_id = $2 AND subscriber_id = $3`,
            [seq.id, step.id, sub.id],
          );
          if (parseInt(alreadySent.rows[0]?.count ?? "0", 10) > 0) continue;

          // Send the email
          const vars: Record<string, string> = {
            firstName: sub.first_name ?? "",
            lastName: sub.last_name ?? "",
            email: sub.email,
          };
          const { buildUnsubscribeUrl: buildUrl, getBaseUrl: getBase } = await import("../sendgrid");
          const result = await sendEmailViaCredentials({
            userId: seq.user_id,
            to: sub.email,
            subject: step.subject,
            body: step.body,
            vars,
            unsubscribeUrl: buildUrl(getBase(), sub.id, sub.email),
          });

          // Record delivery
          await db.insert(emailDeliveriesTable).values({
            userId: seq.user_id,
            subscriberId: sub.id,
            sequenceId: seq.id,
            stepId: step.id,
            toEmail: sub.email,
            subject: step.subject,
            status: result.ok ? "sent" : "failed",
            messageId: result.messageId ?? null,
            sentAt: result.ok ? new Date() : null,
            errorMessage: result.error ?? null,
          }).catch((err: unknown) => {
            logger.warn({ err, subId: sub.id, stepId: step.id }, "Failed to record sequence delivery");
          });

          if (!result.ok) {
            logger.warn({ seqId: seq.id, stepId: step.id, subId: sub.id, error: result.error }, "Sequence step delivery failed");
          }
        }
      }
    } catch (err: unknown) {
      logger.warn({ err, seqId: seq.id }, "Error processing email sequence delivery");
    }
  }
}

// ─── Social post scheduler ────────────────────────────────────────────────────
// Runs every 5 minutes. Publishes due scheduled_posts rows to their target
// platform via the publishing dispatcher, mirroring processEmailSequences().

const SOCIAL_POSTS_INTERVAL_MS = 5 * 60 * 1000;

async function processDuePosts(): Promise<void> {
  const now = Date.now();
  if (now - getState("social_posts") < SOCIAL_POSTS_INTERVAL_MS) return;
  await setState("social_posts", now);

  const nowDate = new Date();

  // Claim due posts atomically — flip to 'publishing' immediately to prevent double-firing.
  const claimed = await pool.query<{
    id: number;
    user_id: number;
    system_instance_id: number | null;
    platform: string;
    content: string;
    media_urls: string[];
    link_url: string | null;
    owner_scheduled: boolean;
  }>(
    `UPDATE scheduled_posts
     SET status = 'publishing', updated_at = NOW()
     WHERE id IN (
       SELECT id FROM scheduled_posts
       WHERE status = 'scheduled' AND scheduled_at <= $1
       ORDER BY scheduled_at
       LIMIT 25
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, user_id, system_instance_id, platform, content, media_urls, link_url, owner_scheduled`,
    [nowDate],
  );

  if (claimed.rowCount === 0) return;

  logger.info({ count: claimed.rowCount }, "Scheduler processing due social posts");

  for (const row of claimed.rows) {
    try {
      const scope = await scheduledScope(row.user_id, row.system_instance_id, "publish", row.owner_scheduled);
      const creds = await loadConnectorCredentials(scope);
      const mediaUrls = Array.isArray(row.media_urls) ? row.media_urls : [];
      // Route the outbound link through the click-tracking redirect so
      // clicks are counted before landing on the destination page.
      const trackedLink = row.link_url ? `${getSocialBaseUrl()}/api/r/${row.id}` : null;
      const result = await publish(row.platform, creds, {
        channel: row.platform,
        contentType: "post",
        content: trackedLink ? `${row.content}\n\n${trackedLink}` : row.content,
        imageUrl: mediaUrls[0],
      });

      if (result.ok) {
        await pool.query(
          `UPDATE scheduled_posts
           SET status = 'published', published_at = $1, platform_post_id = $2, published_url = $3, error_message = NULL
           WHERE id = $4`,
          [nowDate, result.externalId ?? null, result.publishedUrl ?? null, row.id],
        );
      } else {
        await pool.query(
          `UPDATE scheduled_posts SET status = 'failed', error_message = $1 WHERE id = $2`,
          [(result.error ?? "Unknown error").slice(0, 500), row.id],
        );
        await db.insert(notificationsTable).values({
          userId: row.user_id,
          title: `Scheduled ${row.platform} post failed`,
          message: `Your ${row.platform} post scheduled for ${nowDate.toLocaleString()} failed to publish: ${(result.error ?? "Unknown error").slice(0, 200)}. Edit and reschedule it from the Content Calendar.`,
          notificationType: "error",
          read: false,
        }).catch(() => {});
      }

      if (row.system_instance_id != null) {
        await db.insert(systemActivityEventsTable).values({
          systemInstanceId: row.system_instance_id,
          eventType: result.ok ? "action" : "error",
          description: result.ok
            ? `Scheduled post published to ${PUBLISHING_CHANNELS[row.platform]?.displayName ?? row.platform}`
            : `Scheduled post to ${PUBLISHING_CHANNELS[row.platform]?.displayName ?? row.platform} failed: ${(result.error ?? "").slice(0, 150)}`,
          metadata: JSON.stringify({ scheduledPostId: row.id, platform: row.platform, ok: result.ok }),
        }).catch(() => {});
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await pool.query(
        `UPDATE scheduled_posts SET status = 'failed', error_message = $1 WHERE id = $2`,
        [errorMsg.slice(0, 500), row.id],
      ).catch(() => {});
      logger.error({ err, postId: row.id }, "Scheduled post publish threw an error");
    }
  }
}

// ─── Continuous monitoring & self-healing tick (Task #246) ───────────────────
// Runs every 5 minutes: recomputes per-dimension health scores for every
// active system instance and business, then runs the whitelisted low-risk
// self-healing pass for each active system instance. Elevated-risk fixes are
// escalated to a Pending Approval inside attemptSelfHeal() rather than run
// here — this tick never applies anything outside the low-risk whitelist.

const HEALTH_MONITOR_INTERVAL_MS = 5 * 60 * 1000;

async function processHealthMonitoring(): Promise<void> {
  const now = Date.now();
  if (now - getState("health_monitor") < HEALTH_MONITOR_INTERVAL_MS) return;
  await setState("health_monitor", now);

  try {
    const systemCount = await recomputeAllActiveSystemsHealth();
    const businessCount = await recomputeAllActiveBusinessesHealth();
    const businesses = await db.select({ id: businessesTable.id }).from(businessesTable);
    await Promise.allSettled(businesses.map((business) => publishBusinessEvent({
      businessId: business.id,
      eventType: "health.monitoring_recomputed",
      source: "health_monitor",
      payload: { description: "Business monitoring health was recomputed." },
      dedupeKey: `health.monitoring_recomputed:${business.id}:${Math.floor(now / HEALTH_MONITOR_INTERVAL_MS)}`,
    })));
    logger.info({ systemCount, businessCount }, "Health monitoring recompute complete");
  } catch (err) {
    logger.warn({ err }, "Health monitoring recompute failed");
  }

  try {
    const activeInstances = await db
      .select({ id: systemInstancesTable.id })
      .from(systemInstancesTable)
      .where(sql`${systemInstancesTable.buildStatus} in ('running', 'building')`);

    for (const { id } of activeInstances) {
      try {
        const healResults = await attemptSelfHeal(id, loadSystemCredentials);
        // Notify the system owner when self-heal explicitly tried and failed to fix an issue.
        // Dedupe is enforced against ALL notifications with the same key in the past 24h
        // (regardless of read status) so a user who dismisses the alert won't be re-notified
        // within the same day.
        const unfixedCount = healResults.filter((r) => r.attempted && !r.fixed).length;
        if (unfixedCount > 0) {
          const [sys] = await db
            .select({ name: systemInstancesTable.name, userId: systemInstancesTable.userId })
            .from(systemInstancesTable)
            .where(eq(systemInstancesTable.id, id))
            .limit(1);
          if (sys?.userId) {
            const dedupeKey = `system_unhealthy_${id}`;
            const windowStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
            // Read-status-independent dedupe: check without filtering on read=false
            const [recent] = await db
              .select({ id: notificationsTable.id })
              .from(notificationsTable)
              .where(
                and(
                  eq(notificationsTable.userId, sys.userId),
                  eq(notificationsTable.dedupeKey, dedupeKey),
                  gt(notificationsTable.createdAt, windowStart),
                ),
              )
              .limit(1);
            if (!recent) {
              await db.insert(notificationsTable).values({
                userId: sys.userId,
                title: `System needs attention: ${sys.name ?? "Your system"}`,
                message: `ASH attempted to repair "${sys.name}" automatically but could not fix ${unfixedCount === 1 ? "an issue" : `${unfixedCount} issues`}. Open the system detail page to review.`,
                notificationType: "error",
                linkUrl: `/systems/${id}`,
                dedupeKey,
              }).catch((err: unknown) => {
                logger.warn({ err, systemInstanceId: id }, "Failed to insert system-unhealthy notification");
              });
            }
          }
        }
      } catch (err) {
        logger.warn({ err, systemInstanceId: id }, "Self-healing pass failed for system instance");
      }
    }
  } catch (err) {
    logger.warn({ err }, "Self-healing tick failed");
  }
}

const BI_RECONCILIATION_INTERVAL_MS = 60 * 60 * 1000;

async function processBusinessIntelligenceReconciliation(): Promise<void> {
  const now = Date.now();
  if (now - getState("bi_reconciliation") < BI_RECONCILIATION_INTERVAL_MS) return;
  await setState("bi_reconciliation", now);
  try {
    const businesses = await db.select({ id: businessesTable.id }).from(businessesTable);
    const results = await Promise.allSettled(businesses.map((business) => initializeBusinessDna(business.id)));
    const failures = results.filter((result) => result.status === "rejected").length;
    logger.info({ businessCount: businesses.length, failures }, "Business Intelligence reconciliation complete");
  } catch (err) {
    logger.warn({ err }, "Business Intelligence reconciliation failed");
  }
}

const BUSINESS_EVENT_OUTBOX_INTERVAL_MS = 60 * 1000;

async function processBusinessEventOutbox(): Promise<void> {
  const now = Date.now();
  if (now - getState("business_event_outbox") < BUSINESS_EVENT_OUTBOX_INTERVAL_MS) return;
  await setState("business_event_outbox", now);
  try {
    const result = await redriveDueBusinessEvents(100);
    if (result.candidates > 0) {
      logger.info(result, "Business event outbox redrive complete");
    }
  } catch (err) {
    logger.warn({ err }, "Business event outbox redrive failed");
  }
}

// ─── Hung-job watchdog tick ───────────────────────────────────────────────────
// Runs every 5 minutes. Finds active jobs whose execution leases have expired
// (or legacy pre-lease rows old enough to be orphaned) and settles them through
// lease-aware retry, cancellation, or dead-letter recovery. Healthy workers'
// active jobs are not reset merely because they are long-running.

const HUNG_JOB_WATCHDOG_INTERVAL_MS = 5 * 60 * 1000;

async function processHungJobWatchdog(): Promise<void> {
  const now = Date.now();
  if (now - getState("hung_job_watchdog") < HUNG_JOB_WATCHDOG_INTERVAL_MS) return;
  await setState("hung_job_watchdog", now);

  try {
    const { reclaimed, finalFailed, cancelled } = await reclaimHungJobs();
    if (reclaimed > 0 || finalFailed > 0 || cancelled > 0) {
      logger.warn({ reclaimed, finalFailed, cancelled }, "Hung job watchdog: reclaimed expired execution leases");
    } else {
      logger.debug("Hung job watchdog: no stuck jobs found");
    }
  } catch (err) {
    logger.warn({ err }, "Hung job watchdog failed");
  }
}


const COMPUTE_CREDIT_PROTECTION_INTERVAL_MS = 5 * 60 * 1000;

async function processComputeCreditProtection(): Promise<void> {
  const now = Date.now();
  if (now - getState("compute_credit_protection") < COMPUTE_CREDIT_PROTECTION_INTERVAL_MS) return;
  await setState("compute_credit_protection", now);
  try {
    const expirations = await runComputeCreditProtectionSweep({
      now: new Date(now),
      limit: 100,
      providerFactory: (providerId) => createComputeProvider(providerId),
    });
    const reconciliations = await runComputeUsageReconciliationSweep({
      now: new Date(now),
      limit: 25,
      providerFactory: (providerId) => createComputeProvider(providerId),
    });
    const automaticReplenishment = await runComputeAutoReplenishmentSweep({
      now: new Date(now),
      limit: 25,
      stripeFactory: async () => await getUncachableStripeClient() as never,
    });
    const lifecycleOptimization = await runComputeLifecycleOptimizationSweep({
      now: new Date(now),
      limit: 100,
      terminateIdle: true,
      providerFactory: (providerId) => createComputeProvider(providerId),
    });
    if (expirations.expiredReleased || expirations.reconciliationRequired || reconciliations.reconciled || reconciliations.stillUnverifiable || automaticReplenishment.issued || automaticReplenishment.failures || lifecycleOptimization.suspended || lifecycleOptimization.terminated || lifecycleOptimization.failures) {
      logger.info({ expirations, reconciliations, automaticReplenishment, lifecycleOptimization }, "Compute credit protection and lifecycle optimization sweep complete");
    }
  } catch (err) {
    logger.warn({ err }, "Compute credit protection sweep failed");
  }
}

// ─── AI Improvement Engine tick (Task #248) ──────────────────────────────────
// Runs once per day: enqueues a business_improvement_pass job for every
// active business. Each pass analyzes the business, checks the Marketplace
// catalog first, and writes fresh business_recommendations rows consumed by
// the Growth Recommendations panel.

const IMPROVEMENT_PASS_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function processImprovementPasses(): Promise<void> {
  const now = Date.now();
  if (now - getState("improvement_pass") < IMPROVEMENT_PASS_INTERVAL_MS) return;
  await setState("improvement_pass", now);

  try {
    const activeBusinesses = await db
      .select({ id: businessesTable.id })
      .from(businessesTable)
      .where(eq(businessesTable.status, "active"));

    const scheduleDate = new Date(now).toISOString().slice(0, 10);
    for (const { id } of activeBusinesses) {
      try {
        await enqueue("business_improvement_pass", { businessId: id }, { priority: 8, businessId: id, idempotencyKey: `improvement-pass:${id}:${scheduleDate}` });
      } catch (err) {
        logger.warn({ err, businessId: id }, "Failed to enqueue improvement pass");
      }
    }
    logger.info({ count: activeBusinesses.length }, "Improvement pass tick: enqueued jobs for active businesses");
  } catch (err) {
    logger.warn({ err }, "Improvement pass tick failed");
  }
}

// ─── ASH brain distillation tick (Task #312) ─────────────────────────────────
// Runs once per day: distills real outcomes (revenue, health, tools, niches)
// into durable "lessons" ASH retrieves at plan/build/recommend time. Purely
// deterministic SQL aggregation — no AI cost, no fabricated claims.

const BRAIN_DISTILL_INTERVAL_MS = 24 * 60 * 60 * 1000;

const RECOMMENDATION_OUTCOME_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function processRecommendationOutcomes(): Promise<void> {
  const now = Date.now();
  if (now - getState("recommendation_outcomes") < RECOMMENDATION_OUTCOME_INTERVAL_MS) return;
  await setState("recommendation_outcomes", now);
  try {
    const result = await measureRecommendationOutcomes(new Date(now));
    logger.info(result, "Recommendation outcome tick complete");
  } catch (err) {
    logger.warn({ err }, "Recommendation outcome tick failed");
  }
}

async function processBrainDistillation(): Promise<void> {
  const now = Date.now();
  if (now - getState("brain_distill") < BRAIN_DISTILL_INTERVAL_MS) return;
  await setState("brain_distill", now);

  try {
    const result = await invokeSelfImprovingDistillationBrain();
    if (result.status === "failed") throw new Error(result.error?.message ?? "self-improving brain distillation invocation failed");
    logger.info({ output: result.output, validationResults: result.validationResults }, "ASH brain distillation brain invocation completed");
  } catch (err) {
    logger.warn({ err }, "ASH brain distillation tick failed");
  }
}

// ─── Scheduled research tick ─────────────────────────────────────────────────
// Daily check; each Operations Mode business gets market research once a week.

const SCHEDULED_RESEARCH_TICK_MS = 24 * 60 * 60 * 1000;

async function processScheduledResearch(): Promise<void> {
  const now = Date.now();
  if (now - getState("scheduled_research") < SCHEDULED_RESEARCH_TICK_MS) return;
  await setState("scheduled_research", now);
  try {
    const result = await runScheduledResearch({ now, lastRun: getState, markRun: setState });
    logger.info(result, "Scheduled research tick complete");
  } catch (err) {
    logger.warn({ err }, "Scheduled research tick failed");
  }
}

const CONTINUOUS_RESEARCH_TICK_MS = 60 * 60 * 1000;

async function processContinuousResearch(): Promise<void> {
  const now = Date.now();
  if (now - getState("continuous_research") < CONTINUOUS_RESEARCH_TICK_MS) return;
  await setState("continuous_research", now);
  try {
    const result = await runDueContinuousResearchMissions({ now: new Date(now), limit: 10 });
    logger.info({ scanned: result.scanned, completed: result.completed, failed: result.failed }, "Continuous research tick complete");
  } catch (err) {
    logger.warn({ err }, "Continuous research tick failed");
  }
}

const STRATEGY_REVIEW_CHECK_MS = 6 * 60 * 60 * 1000;
const HELD_REVIEW_CHECK_MS = 10 * 60 * 1000;

async function processStrategyReviews(): Promise<void> {
  const now = Date.now();
  if (now - getState("strategy_reviews_held") >= HELD_REVIEW_CHECK_MS) {
    await setState("strategy_reviews_held", now);
    try {
      const r = await applyHeldReviews();
      if (r.applied) logger.info(r, "Held strategy reviews applied");
    } catch (err) {
      logger.warn({ err }, "Applying held strategy reviews failed");
    }
  }
  if (now - getState("strategy_reviews") < STRATEGY_REVIEW_CHECK_MS) return;
  await setState("strategy_reviews", now);
  try {
    const r = await runDueStrategyReviews();
    if (r.reviewed) logger.info(r, "Strategy reviews completed");
  } catch (err) {
    logger.warn({ err }, "Strategy reviews failed");
  }
}

async function processOpportunityScan(): Promise<void> {
  try {
    const result = await runOpportunityScan({ now: Date.now(), lastRun: getState, markRun: setState });
    if (result.reason !== "not_due") logger.info(result, "Opportunity scan tick complete");
  } catch (err) {
    logger.warn({ err }, "Opportunity scan tick failed");
  }
}

// ─── Credential-expiry warnings ───────────────────────────────────────────────
// Proactively warn users before a connected credential expires so their
// automations don't silently break. Skips keys that auto-refresh on their own
// (handled by social-oauth's refreshExpiringCredentials); the prime target is
// LinkedIn, whose ~60-day token cannot be refreshed and must be reconnected.

const EXPIRY_WARNING_INTERVAL_MS = 6 * 60 * 60 * 1000; // check ~4×/day (7-day window applied in SQL)
const EXPIRY_WARNING_DEDUPE_MS = 3 * 24 * 60 * 60 * 1000; // at most once / 3 days

// Credentials whose tokens are refreshed automatically elsewhere — no warning.
const AUTO_REFRESHABLE_KEYS = new Set([
  "TWITTER_BEARER_TOKEN",
  "TIKTOK_ACCESS_TOKEN",
  "META_ACCESS_TOKEN",
]);

async function processExpiringCredentialWarnings(): Promise<void> {
  const now = Date.now();
  if (now - getState("expiry_warning") < EXPIRY_WARNING_INTERVAL_MS) return;
  await setState("expiry_warning", now);

  try {
    const result = await pool.query(
      `SELECT id, user_id, credential_key, expires_at
         FROM user_credentials
        WHERE status = 'connected'
          AND expires_at IS NOT NULL
          AND expires_at > NOW()
          AND expires_at <= NOW() + INTERVAL '7 days'`,
    );
    const rows = result.rows as {
      id: number;
      user_id: number;
      credential_key: string;
      expires_at: Date;
    }[];

    let warned = 0;
    for (const row of rows) {
      if (AUTO_REFRESHABLE_KEYS.has(row.credential_key)) continue;
      const expiresMs = new Date(row.expires_at).getTime();
      const days = Math.max(1, Math.ceil((expiresMs - now) / (24 * 60 * 60 * 1000)));
      const name = credentialDisplayName(row.credential_key);
      const inserted = await notifyUser({
        userId: row.user_id,
        title: `${name} connection expires soon`,
        message: `Your ${name} credential expires in ${days} day${days === 1 ? "" : "s"}. Reconnect it in the Connections Hub to keep your automations running.`,
        notificationType: "warn",
        linkUrl: "/connections",
        dedupeKey: `cred_expiry_${row.id}`,
        dedupeWindowMs: EXPIRY_WARNING_DEDUPE_MS,
      });
      if (inserted) warned++;
    }
    if (warned > 0) {
      logger.info({ warned, scanned: rows.length }, "Credential-expiry warnings sent");
    }
  } catch (err) {
    logger.warn({ err }, "Credential-expiry warning tick failed");
  }
}

// ─── Memory Engine maintenance (ASH Brain v2.0 — Phase 1.2) ────────────────
// Cleanup/dedup/compression sweep. Runs a few times a day — this is
// housekeeping, not latency-sensitive, and each run is idempotent.
const MEMORY_MAINTENANCE_INTERVAL_MS = 4 * 60 * 60 * 1000;

async function processMemoryMaintenance(): Promise<void> {
  const now = Date.now();
  if (now - getState("memory_maintenance") < MEMORY_MAINTENANCE_INTERVAL_MS) return;
  await setState("memory_maintenance", now);

  try {
    const result = await invokeMemoryMaintenanceBrain();
    if (result.status === "failed") throw new Error(result.error?.message ?? "memory maintenance brain invocation failed");
    logger.info({ validationResults: result.validationResults, learningCandidates: result.learningCandidates.length }, "Memory Engine maintenance brain invocation completed");
  } catch (err) {
    logger.warn({ err }, "Memory Engine maintenance tick failed");
  }
}

// ─── OpenRouter model catalog refresh ────────────────────────────────────────
// Capability/pricing discovery only — no inference and no user data. The cached
// catalog is the synchronous routing source for the centralized gateway.
const OPENROUTER_MODEL_CATALOG_INTERVAL_MS = 6 * 60 * 60 * 1000;

async function processOpenRouterModelCatalogRefresh(): Promise<void> {
  if (!openRouterCatalogRefreshEnabled()) return;
  const now = Date.now();
  if (now - getState("openrouter_model_catalog") < OPENROUTER_MODEL_CATALOG_INTERVAL_MS) return;
  await setState("openrouter_model_catalog", now);
  try {
    const catalog = await refreshOpenRouterModelCatalog();
    logger.info({ refreshedAt: catalog.refreshedAt, modelCount: catalog.models.length }, "OpenRouter model catalog refresh complete");
  } catch (err) {
    logger.warn({ err }, "OpenRouter model catalog refresh failed; existing cached/static catalog remains active");
  }
}

// ─── A-03: DOL session expiry ─────────────────────────────────────────────────
// Scans all "active" DOL execution sessions and expires any whose expiresAt is in
// the past. Runs every 5 minutes to keep the sessions table clean.
const DOL_SESSION_EXPIRY_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

async function processDolSessionExpiry(): Promise<void> {
  const now = Date.now();
  if (now - getState("dol_session_expiry") < DOL_SESSION_EXPIRY_INTERVAL_MS) return;
  try {
    const expired = await expireStaleSessionsLocal();
    await setState("dol_session_expiry", now);
    if (expired > 0) logger.info({ expired }, "A-03: expired stale DOL execution sessions");
  } catch (err) {
    logger.warn({ err }, "A-03: DOL session expiry tick failed — will retry next cycle");
  }
}

// ─── Main scheduler loop ──────────────────────────────────────────────────────

export function startScheduler(): void {
  if (running) return;
  running = true;

  registerRuntimeWorker({ workerKind: "scheduler", capacity: 1, metadata: { pollIntervalMs: POLL_INTERVAL_MS } })
    .then((registration) => {
      if (!running) {
        void stopRuntimeWorker(registration.workerId).catch(() => {});
        return;
      }
      schedulerWorker = registration;
      stopSchedulerHeartbeat = startWorkerHeartbeat(registration.workerId);
    })
    .catch((err) => logger.warn({ err }, "Scheduler worker registration unavailable"));

  async function tick(): Promise<void> {
    // Another replica may have run tasks since our last tick; refresh the cache
    // so a task it already ran is not run again here.
    await loadSchedulerState();
    await processDueTasks();
    await processABTests();
    await processWeeklyDigest();
    await processEmailSequences();
    await processDuePosts();
    await processHealthMonitoring();
    await processHungJobWatchdog();
    await processComputeCreditProtection();
    await processBusinessEventOutbox();
    await processImprovementPasses();
    await processBrainDistillation();
    await processScheduledResearch();
    await processContinuousResearch();
    await processOpportunityScan();
    await processStrategyReviews();
    await processRecommendationOutcomes();
    await processExpiringCredentialWarnings();
    await processMemoryMaintenance();
    await processOpenRouterModelCatalogRefresh();
    await processBusinessIntelligenceReconciliation();
    await processDolSessionExpiry(); // A-03: DOL stale session cleanup, every 5 min
  }

  async function loop(): Promise<void> {
    let done!: () => void;
    inFlight = new Promise<void>((r) => (done = r));
    try {
      // Only one replica runs a tick at a time; the others skip it.
      const outcome = await runIfLockAcquired(SCHEDULER_LOCK_KEY, tick);
      if (!outcome.ran) logger.debug("Scheduler tick skipped: another instance holds the lock");
    } catch (err) {
      logger.error({ err }, "Scheduler loop error");
    } finally {
      done();
      if (running) setTimeout(loop, POLL_INTERVAL_MS);
    }
  }

  // Ensure the state table exists and hydrate the in-memory cache from DB
  // before the first tick so no task fires spuriously after a restart.
  ensureSchedulerStateTable()
    .then(() => loadSchedulerState())
    .then(() => {
      if (running) setTimeout(loop, POLL_INTERVAL_MS);
    })
    .catch((err) => {
      logger.error({ err }, "Scheduler state init failed — starting without persisted state");
      if (running) setTimeout(loop, POLL_INTERVAL_MS);
    });

  logger.info({ pollIntervalMs: POLL_INTERVAL_MS }, "Scheduler started");
}

// Resolves once the tick in progress (if any) has finished.
export async function stopScheduler(): Promise<void> {
  running = false;
  stopSchedulerHeartbeat?.();
  stopSchedulerHeartbeat = null;
  const worker = schedulerWorker;
  schedulerWorker = null;
  if (worker) await stopRuntimeWorker(worker.workerId).catch((err) => logger.warn({ err }, "Failed to mark scheduler worker stopped"));
  logger.info("Scheduler stopped");
  return inFlight;
}

export const __schedulerStateForTests = { ensureSchedulerStateTable, loadSchedulerState, getState, setState, executeTask, processDueTasks, processDuePosts };
