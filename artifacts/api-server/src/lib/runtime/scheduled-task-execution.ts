import { pool, db, usersTable, scheduledTasksTable, systemActivityEventsTable, publishedContentTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../logger";
import { getConnector } from "../connectors/registry";
import { connectorScope, loadConnectorCredentials } from "../connector-actions";
import { executeConnectorContract } from "../provider-gateway/execution";
import { decide } from "../ash-control/policy";
import { publish, PUBLISHING_CHANNELS } from "../publishing";
import { notifyUser } from "../notify";
import { notifyAdmins } from "../admin-alerts";

class ScheduledActionHeld extends Error {}

// Resolve current ownership and authority again when a scheduled action actually runs.
export async function scheduledScope(userId: number, systemInstanceId: number | null, kind: "publish" | "connect_service", ownerScheduled = false) {
  const [owner] = await db.select({ active: usersTable.active }).from(usersTable).where(eq(usersTable.id, userId));
  if (!owner || !owner.active) throw new ScheduledActionHeld("The scheduled action's account is unavailable or suspended.");
  const scope = await connectorScope(userId, systemInstanceId);
  if (!scope || !scope.businessActive) throw new ScheduledActionHeld("The scheduled action's system or business is unavailable or paused.");
  if (ownerScheduled) return scope;
  const control = await decide({ userId, businessId: scope.businessId, kind, interactive: false });
  if (control.decision !== "allow") throw new ScheduledActionHeld(`Scheduled action held by ASH Control. ${control.reason}.`);
  return scope;
}

// Execute a single scheduled task
export async function executeScheduledTask(task: typeof scheduledTasksTable.$inferSelect): Promise<{ ok: boolean; output: string }> {
  const actionParams = (task.actionParams ?? {}) as Record<string, unknown>;

  if (task.actionType === "connector") {
    const connectorId = actionParams["connectorId"] as string;
    const action = actionParams["action"] as string;
    const params = (actionParams["params"] ?? {}) as Record<string, unknown>;

    if (!connectorId || !action) {
      return { ok: false, output: "Missing connectorId or action in actionParams" };
    }

    const scope = await scheduledScope(task.userId, task.systemInstanceId, "connect_service");
    const creds = await loadConnectorCredentials(scope);
    const connector = getConnector(connectorId, creds);
    if (!connector) {
      return { ok: false, output: `Unknown connector: ${connectorId}` };
    }
    const metadata = connector.describe();
    if (!metadata.available || !metadata.actions.includes(action) || metadata.actionMeta[action] !== "automated") {
      return { ok: false, output: "This service action is unavailable for automated execution." };
    }
    if (!connector.validateCredentials()) return { ok: false, output: `${connector.displayName} is missing active credentials. Check Connections.` };

    const result = await executeConnectorContract(scope, connector, action, params);
    if (result.ok) {
      return { ok: true, output: JSON.stringify(result.data ?? { success: true }) };
    }
    return { ok: false, output: result.error ?? "Connector execution failed" };
  }

  if (task.actionType === "activity_log") {
    const description = (actionParams["description"] as string) ?? "Scheduled task ran";
    return { ok: true, output: description };
  }

  if (task.actionType === "publish") {
    const channel     = (actionParams["channel"] as string | undefined) ?? "";
    const contentType = (actionParams["contentType"] as string | undefined) ?? "post";
    const title       = (actionParams["title"] as string | undefined) ?? undefined;
    const content     = (actionParams["content"] as string | undefined) ?? "";
    const imageUrl    = (actionParams["imageUrl"] as string | undefined) ?? undefined;
    const listId      = (actionParams["listId"] as string | undefined) ?? undefined;
    const siteUrl     = (actionParams["siteUrl"] as string | undefined) ?? undefined;
    const videoId     = (actionParams["videoId"] as string | undefined) ?? undefined;
    const tags        = (actionParams["tags"] as string[] | undefined) ?? undefined;
    const categoryId  = (actionParams["categoryId"] as string | undefined) ?? undefined;

    if (!channel) return { ok: false, output: "publish action requires actionParams.channel" };
    if (!content) return { ok: false, output: "publish action requires actionParams.content" };

    const scope = await scheduledScope(task.userId, task.systemInstanceId, "publish");
    const creds = await loadConnectorCredentials(scope);
    const result = await publish(channel, creds, { channel, contentType, title, content, imageUrl, listId, siteUrl, videoId, tags, categoryId });

    // Reconcile: find the pre-created scheduled record (if any) that was inserted
    // when the task was created via ASH create_schedule. We match on scheduledTaskId
    // stored in metadata. If found, UPDATE that row; otherwise INSERT a new one.
    const now = new Date();
    const existingRows = await pool.query<{ id: number }>(
      `SELECT id FROM published_content
       WHERE system_instance_id = $1
         AND status = 'scheduled'
         AND metadata::jsonb->>'scheduledTaskId' = $2
       LIMIT 1`,
      [task.systemInstanceId, String(task.id)],
    );

    const resultMeta = JSON.stringify({
      ...(imageUrl   ? { imageUrl }   : {}),
      ...(listId     ? { listId }     : {}),
      ...(siteUrl    ? { siteUrl }    : {}),
      ...(videoId    ? { videoId }    : {}),
      ...(tags       ? { tags }       : {}),
      ...(categoryId ? { categoryId } : {}),
      scheduledTaskId: task.id,
      ...(result.data ?? {}),
    });

    if (existingRows.rowCount && existingRows.rowCount > 0) {
      // Update the pre-created scheduled row
      await pool.query(
        `UPDATE published_content SET
           status = $1, published_url = $2, published_at = $3,
           error_message = $4, metadata = $5, retry_count = $6
         WHERE id = $7`,
        [
          result.ok ? "published" : "failed",
          result.publishedUrl ?? null,
          result.ok ? now : null,
          result.ok ? null : (result.error ?? "Unknown error"),
          resultMeta,
          0,
          existingRows.rows[0]!.id,
        ],
      ).catch(() => {});
    } else {
      // No pre-created record — insert fresh
      await db.insert(publishedContentTable).values({
        systemInstanceId: task.systemInstanceId,
        channel,
        contentType,
        title: title ?? null,
        content,
        status: result.ok ? "published" : "failed",
        publishedUrl: result.publishedUrl ?? null,
        publishedAt: result.ok ? now : null,
        errorMessage: result.ok ? null : (result.error ?? "Unknown error"),
        metadata: resultMeta,
      }).catch(() => {});
    }

    if (result.ok) {
      return { ok: true, output: `Published to ${PUBLISHING_CHANNELS[channel]?.displayName ?? channel}${result.publishedUrl ? ": " + result.publishedUrl : ""}` };
    }
    return { ok: false, output: result.error ?? `Publish to ${channel} failed` };
  }

  return { ok: false, output: `Unknown action type: ${task.actionType}` };
}

// Real exponential backoff for scheduled tasks (Task #283) — replaces the old
// 2-strike disable. A transient failure no longer permanently kills automation:
// the task is retried up to MAX_TASK_ATTEMPTS times with 5min × 2^(n-1) backoff
// (capped), and only disabled after all retries are exhausted.
const MAX_TASK_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000; // 6 hours

function backoffDelayMs(attempt: number): number {
  // attempt is 1-based (1 = first failure). 5m, 10m, 20m, 40m, …
  return Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
}

function formatDelay(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"}`;
  const hours = Math.round(mins / 60);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

async function handleTaskFailure(
  taskId: number,
  systemInstanceId: number,
  userId: number,
  taskName: string,
  previousFailureCount: number,
  errorMsg: string,
): Promise<void> {
  const newFailureCount = previousFailureCount + 1;

  if (newFailureCount < MAX_TASK_ATTEMPTS) {
    // Retry with exponential backoff.
    const delayMs = backoffDelayMs(newFailureCount);
    const retryAt = new Date(Date.now() + delayMs);
    const delayLabel = formatDelay(delayMs);

    await pool.query(
      `UPDATE scheduled_tasks SET last_run_status = 'retrying', last_run_error = $1, failure_count = $2, next_run_at = $3 WHERE id = $4`,
      [errorMsg.slice(0, 500), newFailureCount, retryAt, taskId],
    );

    await db.insert(systemActivityEventsTable).values({
      systemInstanceId,
      eventType: "error",
      description: `Scheduled: ${taskName} failed (attempt ${newFailureCount}/${MAX_TASK_ATTEMPTS}) — retrying in ${delayLabel}. Error: ${errorMsg.slice(0, 150)}`,
      metadata: JSON.stringify({ scheduledTaskId: taskId, status: "retrying", attempt: newFailureCount, error: errorMsg }),
    });

    logger.warn({ taskId, taskName, attempt: newFailureCount, delayMs, errorMsg }, "Scheduled task failed — backing off");
  } else {
    // Retries exhausted — disable and notify the user with a one-click link.
    await pool.query(
      `UPDATE scheduled_tasks SET last_run_status = 'failed', last_run_error = $1, failure_count = $2, enabled = false WHERE id = $3`,
      [errorMsg.slice(0, 500), newFailureCount, taskId],
    );

    await db.insert(systemActivityEventsTable).values({
      systemInstanceId,
      eventType: "error",
      description: `Scheduled: ${taskName} failed ${newFailureCount} times and was disabled. Error: ${errorMsg.slice(0, 150)}`,
      metadata: JSON.stringify({ scheduledTaskId: taskId, status: "failed", attempt: newFailureCount, error: errorMsg }),
    });

    await notifyUser({
      userId,
      notificationType: "error",
      title: `Scheduled Task Disabled: ${taskName}`,
      message: `Your scheduled task "${taskName}" failed ${newFailureCount} times (with automatic retries) and has been disabled. Last error: ${errorMsg.slice(0, 200)}. Fix the issue and re-enable it from the system page.`,
      linkUrl: systemInstanceId ? `/systems/${systemInstanceId}` : "/dashboard",
      dedupeKey: `task_disabled_${taskId}`,
    });

    await notifyAdmins({
      title: `Background task disabled: ${taskName}`,
      message: `Scheduled task #${taskId} for user #${userId} failed ${newFailureCount} times and was disabled. Last error: ${errorMsg.slice(0, 200)}`,
      dedupeKey: `admin_task_disabled_${taskId}`,
      metadata: { taskId, userId, systemInstanceId, error: errorMsg.slice(0, 500) },
    });
    logger.error({ taskId, taskName, attempts: newFailureCount, errorMsg }, "Scheduled task disabled after exhausting retries — user and admins notified");
  }
}


export interface ScheduledTaskExecutionContext {
  checkpoint?(stage: string, progress: number, data?: Record<string, unknown>): Promise<void>;
  checkCancellation?(): Promise<void>;
}

async function recordScheduledTaskSuccess(task: typeof scheduledTasksTable.$inferSelect, output: string): Promise<void> {
  await pool.query(
    `UPDATE scheduled_tasks SET last_run_status = 'success', last_run_error = NULL, failure_count = 0 WHERE id = $1`,
    [task.id],
  );
  await db.insert(systemActivityEventsTable).values({
    systemInstanceId: task.systemInstanceId,
    eventType: "action",
    description: `Scheduled: ${task.name} - ${output.slice(0, 200)}`,
    metadata: JSON.stringify({ scheduledTaskId: task.id, scheduleType: task.scheduleType, status: "success" }),
  });
  logger.info({ taskId: task.id, name: task.name }, "Scheduled task succeeded");
}

/** Execute one durable scheduled-task occurrence claimed by the runtime worker.
 * Controlled failures are recorded in the schedule's existing backoff lifecycle and
 * returned as job results. Unexpected throws remain worker failures so lease recovery
 * dead-letters the single-attempt occurrence instead of repeating an uncertain side effect.
 */
export async function executeScheduledTaskJob(payload: Record<string, unknown>, context?: ScheduledTaskExecutionContext): Promise<Record<string, unknown>> {
  const scheduledTaskId = typeof payload["scheduledTaskId"] === "number" ? payload["scheduledTaskId"] as number : Number(payload["scheduledTaskId"]);
  if (!Number.isInteger(scheduledTaskId) || scheduledTaskId <= 0) throw new Error("scheduled_task job requires a positive scheduledTaskId");
  const occurrenceAt = typeof payload["occurrenceAt"] === "string" ? payload["occurrenceAt"] as string : null;
  await context?.checkpoint?.("loading_scheduled_task", 10, { scheduledTaskId });
  const [task] = await db.select().from(scheduledTasksTable).where(eq(scheduledTasksTable.id, scheduledTaskId)).limit(1);
  if (!task) return { ok: false, missing: true, output: "Scheduled task no longer exists", scheduledTaskId, occurrenceAt };
  if (!task.enabled) return { ok: false, skipped: true, output: "Scheduled task was disabled before execution", scheduledTaskId, occurrenceAt };

  await context?.checkpoint?.("executing_scheduled_action", 30, { scheduledTaskId, actionType: task.actionType });
  try {
    // Cancellation is cooperative only before the potentially external action starts.
    // After invocation begins, the outcome must be settled/reconciled rather than hidden.
    await context?.checkCancellation?.();
    const result = await executeScheduledTask(task);
    if (result.ok) {
      await recordScheduledTaskSuccess(task, result.output);
    } else {
      await handleTaskFailure(task.id, task.systemInstanceId, task.userId, task.name, task.failureCount, result.output);
    }
    await context?.checkpoint?.("scheduled_action_settled", 95, { scheduledTaskId, ok: result.ok });
    return { ...result, scheduledTaskId, occurrenceAt };
  } catch (err) {
    if (err instanceof ScheduledActionHeld) {
      await db.update(scheduledTasksTable).set({ lastRunStatus: "held", lastRunError: err.message })
        .where(eq(scheduledTasksTable.id, task.id));
      return { ok: false, held: true, output: err.message, scheduledTaskId, occurrenceAt };
    }
    throw err;
  }
}
