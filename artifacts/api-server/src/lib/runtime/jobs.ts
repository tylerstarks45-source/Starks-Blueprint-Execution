import { randomUUID } from "crypto";
import {
  pool,
  db,
  runtimeJobsTable,
  runtimeJobDependenciesTable,
  runtimeJobEventsTable,
  systemConnectorsTable,
  systemInstancesTable,
  businessesTable,
  usersTable,
} from "@workspace/db";
import { eq, and, inArray } from "drizzle-orm";
import { logger } from "../logger";
import { BUSINESS_CONTEXT_CONTRACT_VERSION, freezeBusinessContext, type FrozenBusinessContext } from "../business-context";

export const JOB_TYPES = [
  "connector_test",
  "system_startup",
  "health_check",
  "system_shutdown",
  "scheduled_task",
  "ash_task",
  "send_email",
  "media_gen_video",
  "media_gen_audio",
  "business_health_analysis",
  "business_improvement_pass",
  "business_lifecycle_controlled",
  "omega_agent_task",
  "nexus_metered_operation",
  "compute_provision",
  "compute_execute_task",
  "compute_monitor_session",
  "adapt_operation",
] as const;

export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = ["queued", "active", "completed", "failed", "retrying", "cancelled", "paused"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const RUNTIME_JOB_EVENT_TYPES = [
  "enqueued",
  "claimed",
  "checkpoint",
  "retry_scheduled",
  "retry_deferred",
  "completed",
  "cancelled",
  "cancellation_requested",
  "paused",
  "resumed",
  "dead_lettered",
] as const;
export type RuntimeJobEventType = (typeof RUNTIME_JOB_EVENT_TYPES)[number];

export interface JobPayload {
  systemInstanceId?: number;
  connectorId?: string;
  credentials?: Record<string, string>;
  [key: string]: unknown;
}

export interface RuntimeJob {
  id: number;
  jobId: string;
  systemInstanceId: number | null;
  userId: number | null;
  businessId: number | null;
  jobType: string;
  status: string;
  priority: number;
  payload: JobPayload | null;
  result: unknown;
  attempt: number;
  maxAttempts: number;
  error: string | null;
  ownerWorkerId: string | null;
  claimToken: string | null;
  leaseExpiresAt: Date | null;
  heartbeatAt: Date | null;
  idempotencyScope: string | null;
  idempotencyKey: string | null;
  checkpoint: Record<string, unknown>;
  progress: number;
  cancellationRequested: boolean;
  pausedFromStatus: string | null;
  timeoutMs: number | null;
  deadLetteredAt: Date | null;
  runAfter: Date;
  queuedAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface EnqueueJobOptions {
  priority?: number;
  runAfterMs?: number;
  maxAttempts?: number;
  systemInstanceId?: number | null;
  userId?: number | null;
  businessId?: number | null;
  idempotencyKey?: string | null;
  dependsOn?: string[];
  timeoutMs?: number | null;
  /** Additional atomic work committed with the queued job. Throwing rolls back the job insert. */
  afterInsert?: (tx: DbTransaction, row: { id: number; jobId: string }) => Promise<void>;
}

export interface ClaimJobOptions {
  workerId: string;
  workerDbId?: number | null;
  leaseMs?: number;
  maxActivePerType?: number;
  /** Maximum active jobs across all types for one user, preventing a high-volume tenant from monopolizing workers. */
  maxActivePerTenant?: number;
  jobIds?: string[];
}

const DEFAULT_LEASE_MS = 60_000;
const MAX_LEASE_MS = 5 * 60_000;
const MAX_JOB_PAYLOAD_BYTES = 256 * 1024;
const MAX_CHECKPOINT_BYTES = 32 * 1024;

function numericValue(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

function idempotencyScopeFor(userId: number | null, businessId: number | null, systemInstanceId: number | null): string {
  return `user:${userId ?? 0}:business:${businessId ?? 0}:system:${systemInstanceId ?? 0}`;
}

function jsonByteSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = Number.isFinite(value) ? Math.round(value!) : fallback;
  return Math.max(min, Math.min(max, n));
}

async function resolveJobOwnership(payload: JobPayload, opts: EnqueueJobOptions) {
  const systemInstanceId = opts.systemInstanceId ?? numericValue(payload.systemInstanceId);
  let userId = opts.userId ?? numericValue(payload["userId"]);
  let businessId = opts.businessId ?? numericValue(payload["businessId"]);
  let systemOwnerId: number | null = null;
  let businessOwnerId: number | null = null;
  let businessRow: {
    ownerId: number;
    name: string;
    businessType: string;
    typeKey: string | null;
    status: string;
    clientWorkspaceId: number | null;
    systemInstanceId: number | null;
  } | null = null;

  if (userId != null) {
    const [user] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    if (!user) throw new Error(`Cannot enqueue job for missing user ${userId}`);
  }

  if (systemInstanceId) {
    const [instance] = await db
      .select({ userId: systemInstancesTable.userId })
      .from(systemInstancesTable)
      .where(eq(systemInstancesTable.id, systemInstanceId))
      .limit(1);
    if (!instance) throw new Error(`Cannot enqueue job for missing system instance ${systemInstanceId}`);
    systemOwnerId = instance.userId;
  }

  if (businessId) {
    const [business] = await db
      .select({
        ownerId: businessesTable.ownerId,
        name: businessesTable.name,
        businessType: businessesTable.businessType,
        typeKey: businessesTable.typeKey,
        status: businessesTable.status,
        clientWorkspaceId: businessesTable.clientWorkspaceId,
        systemInstanceId: businessesTable.systemInstanceId,
      })
      .from(businessesTable)
      .where(eq(businessesTable.id, businessId))
      .limit(1);
    if (!business) throw new Error(`Cannot enqueue job for missing business ${businessId}`);
    businessOwnerId = business.ownerId;
    businessRow = business;
  }

  if (userId != null && systemOwnerId != null && userId !== systemOwnerId) {
    throw new Error("Job userId does not own the target system instance");
  }
  if (userId != null && businessOwnerId != null && userId !== businessOwnerId) {
    throw new Error("Job userId does not own the target business");
  }
  if (systemOwnerId != null && businessOwnerId != null && systemOwnerId !== businessOwnerId) {
    throw new Error("Job system instance and business belong to different users");
  }
  if (businessRow?.systemInstanceId != null && systemInstanceId != null && businessRow.systemInstanceId !== systemInstanceId) {
    throw new Error("Job system instance does not belong to the target business context");
  }
  userId ??= businessOwnerId ?? systemOwnerId ?? null;

  const businessContext: FrozenBusinessContext | null = businessRow && userId != null
    ? freezeBusinessContext({
      contractVersion: BUSINESS_CONTEXT_CONTRACT_VERSION,
      userId,
      ownerUserId: businessRow.ownerId,
      businessId: businessId!,
      businessName: businessRow.name,
      businessType: businessRow.businessType,
      typeKey: businessRow.typeKey,
      businessStatus: businessRow.status,
      clientWorkspaceId: businessRow.clientWorkspaceId,
      systemInstanceId: systemInstanceId ?? businessRow.systemInstanceId,
      workspaceId: null,
      standaloneProject: false,
      scopePath: ["account", "empire_portfolio", "selected_business", "business_workspace"],
    })
    : null;

  return { userId, businessId, systemInstanceId, businessContext };
}

async function recordJobEvent(input: {
  jobDbId: number;
  workerDbId?: number | null;
  eventType: string;
  message?: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(runtimeJobEventsTable).values({
      jobDbId: input.jobDbId,
      workerDbId: input.workerDbId ?? null,
      eventType: input.eventType,
      message: input.message ?? null,
      payload: input.payload ?? {},
    });
  } catch (err) {
    logger.warn({ err, jobDbId: input.jobDbId, eventType: input.eventType }, "Failed to record runtime job event");
  }
}

export async function enqueue(
  jobType: JobType,
  payload: JobPayload,
  opts: EnqueueJobOptions = {},
): Promise<string> {
  const ownership = await resolveJobOwnership(payload, opts);
  if (jsonByteSize(payload) > MAX_JOB_PAYLOAD_BYTES) {
    throw new Error(`Job payload exceeds the ${MAX_JOB_PAYLOAD_BYTES} byte resource limit`);
  }
  const jobId = randomUUID();
  const runAfter = new Date(Date.now() + (opts.runAfterMs ?? 0));
  const idempotencyKey = opts.idempotencyKey?.trim() || null;
  const idempotencyScope = idempotencyScopeFor(ownership.userId, ownership.businessId, ownership.systemInstanceId);
  const dependencyJobIds = [...new Set(opts.dependsOn ?? [])].filter((value) => typeof value === "string" && value.length > 0);

  const dependencyRows = dependencyJobIds.length
    ? await db.select({ id: runtimeJobsTable.id, jobId: runtimeJobsTable.jobId, userId: runtimeJobsTable.userId, businessId: runtimeJobsTable.businessId, systemInstanceId: runtimeJobsTable.systemInstanceId }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, dependencyJobIds))
    : [];
  if (dependencyRows.length !== dependencyJobIds.length) {
    const found = new Set(dependencyRows.map((row) => row.jobId));
    throw new Error(`Missing job dependencies: ${dependencyJobIds.filter((id) => !found.has(id)).join(", ")}`);
  }
  if (dependencyRows.some((row) =>
    row.userId !== ownership.userId ||
    row.businessId !== ownership.businessId ||
    row.systemInstanceId !== ownership.systemInstanceId
  )) {
    throw new Error("Job dependencies must share the same user, business, and system ownership scope");
  }

  let inserted: { id: number; jobId: string } | undefined;
  try {
    await db.transaction(async (tx) => {
      const [row] = await tx.insert(runtimeJobsTable).values({
        jobId,
        systemInstanceId: ownership.systemInstanceId,
        userId: ownership.userId,
        businessId: ownership.businessId,
        jobType,
        status: "queued",
        priority: boundedInteger(opts.priority, 10, 0, 100),
        payload: payload as Record<string, unknown>,
        attempt: 0,
        maxAttempts: boundedInteger(opts.maxAttempts, 3, 1, 10),
        runAfter,
        idempotencyScope,
        idempotencyKey,
        timeoutMs: opts.timeoutMs == null ? null : boundedInteger(opts.timeoutMs, 5 * 60_000, 5_000, 15 * 60_000),
      }).returning({ id: runtimeJobsTable.id, jobId: runtimeJobsTable.jobId });
      inserted = row;
      if (dependencyRows.length) {
        await tx.insert(runtimeJobDependenciesTable).values(dependencyRows.map((dependency) => ({
          jobDbId: row!.id,
          dependsOnJobDbId: dependency.id,
        })));
      }
      if (opts.afterInsert) await opts.afterInsert(tx, row!);
    });
  } catch (err) {
    const pgError = err as { code?: string; cause?: { code?: string } };
    if ((pgError.code === "23505" || pgError.cause?.code === "23505") && idempotencyKey) {
      const [existing] = await db
        .select({ jobId: runtimeJobsTable.jobId })
        .from(runtimeJobsTable)
        .where(and(
          eq(runtimeJobsTable.idempotencyScope, idempotencyScope),
          eq(runtimeJobsTable.jobType, jobType),
          eq(runtimeJobsTable.idempotencyKey, idempotencyKey),
        ))
        .limit(1);
      if (existing) return existing.jobId;
    }
    throw err;
  }

  if (inserted) {
    await recordJobEvent({
      jobDbId: inserted.id,
      eventType: "enqueued",
      message: "Job enqueued",
      payload: {
        jobType,
        priority: boundedInteger(opts.priority, 10, 0, 100),
        dependencyCount: dependencyRows.length,
        ...(ownership.businessContext ? { businessContext: ownership.businessContext } : {}),
      },
    });
  }
  logger.debug({ jobId, jobType, systemInstanceId: ownership.systemInstanceId }, "Job enqueued");
  return jobId;
}

// Map a raw PostgreSQL snake_case row to our camelCase RuntimeJob interface.
function mapRow(row: Record<string, unknown>): RuntimeJob {
  return {
    id: row["id"] as number,
    jobId: row["job_id"] as string,
    systemInstanceId: row["system_instance_id"] as number | null,
    userId: row["user_id"] as number | null,
    businessId: row["business_id"] as number | null,
    jobType: row["job_type"] as string,
    status: row["status"] as string,
    priority: row["priority"] as number,
    payload: row["payload"] as JobPayload | null,
    result: row["result"],
    attempt: row["attempt"] as number,
    maxAttempts: row["max_attempts"] as number,
    error: row["error"] as string | null,
    ownerWorkerId: row["owner_worker_id"] as string | null,
    claimToken: row["claim_token"] as string | null,
    leaseExpiresAt: row["lease_expires_at"] as Date | null,
    heartbeatAt: row["heartbeat_at"] as Date | null,
    idempotencyScope: row["idempotency_scope"] as string | null,
    idempotencyKey: row["idempotency_key"] as string | null,
    checkpoint: (row["checkpoint"] ?? {}) as Record<string, unknown>,
    progress: row["progress"] as number,
    cancellationRequested: row["cancellation_requested"] as boolean,
    pausedFromStatus: row["paused_from_status"] as string | null,
    timeoutMs: row["timeout_ms"] as number | null,
    deadLetteredAt: row["dead_lettered_at"] as Date | null,
    runAfter: row["run_after"] as Date,
    queuedAt: row["queued_at"] as Date,
    startedAt: row["started_at"] as Date | null,
    completedAt: row["completed_at"] as Date | null,
  };
}

// Claim the next available job atomically. Dependencies must be complete and
// the job type must be below its global active concurrency cap. Tenant-cap
// filtering happens before candidate ranking, so a saturated tenant cannot
// hide runnable same-type work for other tenants. After taking the type-scoped
// and selected tenant-scoped advisory transaction locks, the claim re-selects
// the current best job for that same type and tenant. This preserves the stale
// candidate reselection behavior without shifting the claim to a tenant whose
// lock was not acquired.
export async function claimNextJob(options: ClaimJobOptions): Promise<RuntimeJob | null> {
  const leaseMs = Math.max(5_000, Math.min(MAX_LEASE_MS, options.leaseMs ?? DEFAULT_LEASE_MS));
  const maxActivePerType = Math.max(1, Math.min(32, options.maxActivePerType ?? 4));
  const maxActivePerTenant = Math.max(1, Math.min(64, options.maxActivePerTenant ?? 8));
  const claimToken = randomUUID();
  const client = await pool.connect();
  let raw: Record<string, unknown> | undefined;
  try {
    const candidateResult = await client.query<{ id: number; job_type: string; user_id: number | null }>(`
      SELECT ranked.id, ranked.job_type, ranked.user_id
      FROM (
        SELECT candidate.id,
               candidate.job_type,
               candidate.priority,
               candidate.queued_at,
               candidate.user_id,
               ROW_NUMBER() OVER (
                 PARTITION BY candidate.job_type
                 ORDER BY candidate.priority ASC, candidate.queued_at ASC, candidate.id ASC
               ) AS type_rank
        FROM runtime_jobs AS candidate
        WHERE candidate.status IN ('queued', 'retrying')
          AND candidate.run_after <= NOW()
          AND NOT EXISTS (
            SELECT 1
            FROM runtime_job_dependencies AS dependency
            JOIN runtime_jobs AS dependency_job ON dependency_job.id = dependency.depends_on_job_db_id
            WHERE dependency.job_db_id = candidate.id
              AND dependency_job.status <> 'completed'
          )
          AND ($2::text[] IS NULL OR candidate.job_id = ANY($2::text[]))
          AND (
            candidate.user_id IS NULL
            OR (
              SELECT count(*) FROM runtime_jobs AS tenant_active
              WHERE tenant_active.user_id = candidate.user_id
                AND tenant_active.status = 'active'
            ) < $3
          )
          AND EXISTS (
            SELECT 1 FROM runtime_workers AS claiming_worker
            WHERE claiming_worker.worker_id = $1
              AND claiming_worker.status = 'active'
          )
      ) AS ranked
      WHERE ranked.type_rank = 1
      ORDER BY ranked.priority ASC, ranked.queued_at ASC, ranked.id ASC
    `, [options.workerId, options.jobIds?.length ? options.jobIds : null, maxActivePerTenant]);
    for (const candidate of candidateResult.rows) {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [candidate.job_type]);
      if (candidate.user_id !== null && candidate.user_id !== undefined) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`runtime-tenant-claim:${candidate.user_id}`]);
      }
      const result = await client.query<Record<string, unknown>>(`
        UPDATE runtime_jobs AS rj
        SET status = 'active',
            started_at = NOW(),
            heartbeat_at = NOW(),
            lease_expires_at = NOW() + $3 * INTERVAL '1 millisecond',
            owner_worker_id = $1,
            claim_token = $2,
            attempt = rj.attempt + 1,
            progress = 0,
            updated_at = NOW()
        WHERE rj.id = (
          SELECT best.id
          FROM runtime_jobs AS best
          WHERE best.job_type = $7
            AND best.user_id IS NOT DISTINCT FROM $8
            AND best.status IN ('queued', 'retrying')
            AND best.run_after <= NOW()
            AND NOT EXISTS (
              SELECT 1
              FROM runtime_job_dependencies AS dependency
              JOIN runtime_jobs AS dependency_job ON dependency_job.id = dependency.depends_on_job_db_id
              WHERE dependency.job_db_id = best.id
                AND dependency_job.status <> 'completed'
            )
            AND ($5::text[] IS NULL OR best.job_id = ANY($5::text[]))
            AND (
              best.user_id IS NULL
              OR (
                SELECT count(*) FROM runtime_jobs AS tenant_active
                WHERE tenant_active.user_id = best.user_id
                  AND tenant_active.status = 'active'
              ) < $6
            )
          ORDER BY best.priority ASC, best.queued_at ASC, best.id ASC
          LIMIT 1
        )
          AND rj.job_type = $7
          AND rj.status IN ('queued', 'retrying')
          AND rj.run_after <= NOW()
          AND (
            SELECT count(*) FROM runtime_jobs AS active_jobs
            WHERE active_jobs.job_type = $7
              AND active_jobs.status = 'active'
          ) < $4
        RETURNING rj.*
      `, [options.workerId, claimToken, leaseMs, maxActivePerType, options.jobIds?.length ? options.jobIds : null, maxActivePerTenant, candidate.job_type, candidate.user_id]);
      raw = result.rows[0];
      await client.query("COMMIT");
      if (raw) break;
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (!raw) return null;
  const job = mapRow(raw);
  await recordJobEvent({
    jobDbId: job.id,
    workerDbId: options.workerDbId ?? null,
    eventType: "claimed",
    message: "Job claimed by worker",
    payload: { workerId: options.workerId, leaseMs, attempt: job.attempt },
  });
  return job;
}

export async function heartbeatJob(jobId: string, workerId: string, claimToken: string, leaseMs = DEFAULT_LEASE_MS): Promise<boolean> {
  const result = await pool.query(
    `UPDATE runtime_jobs
     SET heartbeat_at = NOW(), lease_expires_at = NOW() + $4 * INTERVAL '1 millisecond', updated_at = NOW()
     WHERE job_id = $1 AND owner_worker_id = $2 AND claim_token = $3 AND status = 'active'`,
    [jobId, workerId, claimToken, Math.max(5_000, Math.min(MAX_LEASE_MS, leaseMs))],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function isJobCancellationRequested(jobId: string, claimToken: string): Promise<boolean> {
  const result = await pool.query<{ cancellation_requested: boolean; status: string }>(
    `SELECT cancellation_requested, status FROM runtime_jobs WHERE job_id = $1 AND claim_token = $2`,
    [jobId, claimToken],
  );
  const row = result.rows[0];
  return !!row && (row.cancellation_requested || row.status === "cancelled");
}

export async function updateJobCheckpoint(input: {
  jobId: string;
  workerId: string;
  claimToken: string;
  stage: string;
  progress: number;
  data?: Record<string, unknown>;
  workerDbId?: number | null;
}): Promise<boolean> {
  const checkpoint = {
    stage: input.stage,
    data: input.data ?? {},
    updatedAt: new Date().toISOString(),
  };
  if (jsonByteSize(checkpoint) > MAX_CHECKPOINT_BYTES) {
    throw new Error(`Job checkpoint exceeds the ${MAX_CHECKPOINT_BYTES} byte resource limit`);
  }
  const progress = Math.max(0, Math.min(100, Math.round(input.progress)));
  const result = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET checkpoint = CASE
       WHEN coalesce(checkpoint, '{}'::jsonb) ? 'activeWorkDeferrals'
         THEN jsonb_set($4::jsonb, '{activeWorkDeferrals}'::text[], checkpoint->'activeWorkDeferrals', true)
       ELSE $4::jsonb
     END,
         progress = $5,
         updated_at = NOW()
     WHERE job_id = $1 AND owner_worker_id = $2 AND claim_token = $3 AND status = 'active'
     RETURNING id`,
    [input.jobId, input.workerId, input.claimToken, JSON.stringify(checkpoint), progress],
  );
  const jobDbId = result.rows[0]?.id;
  if (!jobDbId) return false;
  await recordJobEvent({
    jobDbId,
    workerDbId: input.workerDbId ?? null,
    eventType: "checkpoint",
    message: input.stage,
    payload: { progress, ...(input.data ?? {}) },
  });
  return true;
}

function claimWhereSql(): string {
  return "job_id = $1 AND owner_worker_id = $2 AND claim_token = $3 AND status = 'active'";
}

export async function completeJob(jobId: string, result: unknown, claim?: { workerId: string; claimToken: string; workerDbId?: number | null }): Promise<boolean> {
  const sql = claim
    ? `UPDATE runtime_jobs SET status = 'completed', result = $4, completed_at = NOW(), progress = 100, lease_expires_at = NULL, heartbeat_at = NOW(), updated_at = NOW() WHERE ${claimWhereSql()} RETURNING id`
    : `UPDATE runtime_jobs SET status = 'completed', result = $2, completed_at = NOW(), progress = 100, lease_expires_at = NULL, heartbeat_at = NOW(), updated_at = NOW() WHERE job_id = $1 RETURNING id`;
  const params = claim
    ? [jobId, claim.workerId, claim.claimToken, JSON.stringify(result ?? null)]
    : [jobId, JSON.stringify(result ?? null)];
  const updated = await pool.query<{ id: number }>(sql, params);
  const jobDbId = updated.rows[0]?.id;
  if (!jobDbId) return false;
  await recordJobEvent({ jobDbId, workerDbId: claim?.workerDbId ?? null, eventType: "completed", message: "Job completed" });
  return true;
}

function sanitizeDeadLetterValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeDeadLetterValue(item));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !/credential|secret|token|password|api[-_]?key/i.test(key))
      .map(([key, nested]) => [key, sanitizeDeadLetterValue(nested)]),
  );
}

function sanitizeDeadLetterPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  return sanitizeDeadLetterValue(payload) as Record<string, unknown>;
}

function deadLetterMetadata(row: Record<string, unknown>): Record<string, unknown> {
  return {
    source: "runtime_jobs",
    externalReconciliationRequired:
      ["send_email", "media_gen_audio", "media_gen_video", "scheduled_task"].includes(String(row["job_type"] ?? ""))
      || /timed out|uncertain|connection reset|network/i.test(String(row["error"] ?? "")),
  };
}

type DeadLetterQueryClient = { query: (text: string, values?: unknown[]) => Promise<unknown> };

async function insertDeadLetterWithClient(client: DeadLetterQueryClient, row: Record<string, unknown>): Promise<void> {
  const payload = sanitizeDeadLetterPayload(row["payload"]);
  await client.query(
    `INSERT INTO runtime_job_dead_letters
       (job_db_id, job_id, job_type, user_id, business_id, payload, error, attempt, max_attempts, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::jsonb)
     ON CONFLICT (job_db_id) DO NOTHING`,
    [
      row["id"] as number,
      row["job_id"] as string,
      row["job_type"] as string,
      row["user_id"] as number | null,
      row["business_id"] as number | null,
      payload == null ? null : JSON.stringify(payload),
      row["error"] as string | null,
      row["attempt"] as number,
      row["max_attempts"] as number,
      JSON.stringify(deadLetterMetadata(row)),
    ],
  );
}

/** Return a claimed job to the retry queue without recording it as a failure.
 * Pure observer deferrals can discard the just-claimed poll attempt, while an
 * execution that timed out preserves that attempt. A checkpoint counter bounds
 * repeated active-work deferrals independently of the retry-attempt counter. */
export async function deferJob(
  jobId: string,
  reason: string,
  delayMs: number,
  claim?: { workerId: string; claimToken: string; workerDbId?: number | null },
  options: { discardAttempt?: boolean } = {},
): Promise<boolean> {
  const boundedDelay = Math.max(1_000, Math.min(15 * 60_000, Math.round(delayMs)));
  const discardAttempt = options.discardAttempt === true;
  const ownership = claim ? `AND owner_worker_id = $3 AND claim_token = $4 AND status = 'active'` : "AND status = 'active'";
  const params = claim
    ? [jobId, reason.slice(0, 1000), claim.workerId, claim.claimToken, boundedDelay, discardAttempt]
    : [jobId, reason.slice(0, 1000), boundedDelay, discardAttempt];
  const delayParam = claim ? "$5" : "$3";
  const discardParam = claim ? "$6" : "$4";
  const result = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET status = 'retrying',
         error = $2,
         lease_expires_at = NULL,
         heartbeat_at = NOW(),
         run_after = NOW() + ${delayParam} * INTERVAL '1 millisecond',
         attempt = CASE WHEN ${discardParam}::boolean THEN GREATEST(0, attempt - 1) ELSE attempt END,
         checkpoint = jsonb_set(
           coalesce(checkpoint, '{}'::jsonb),
           '{activeWorkDeferrals}'::text[],
           to_jsonb(coalesce((checkpoint->>'activeWorkDeferrals')::integer, 0) + 1),
           true
         ),
         progress = 0,
         updated_at = NOW()
     WHERE job_id = $1 ${ownership}
     RETURNING id`,
    params,
  );
  const jobDbId = result.rows[0]?.id;
  if (!jobDbId) return false;
  await recordJobEvent({
    jobDbId,
    workerDbId: claim?.workerDbId ?? null,
    eventType: "retry_deferred",
    message: "Job retry deferred because work is still active",
    payload: { reason: reason.slice(0, 500), delayMs: boundedDelay },
  });
  return true;
}

export async function failJob(
  jobId: string,
  error: string,
  attempt: number,
  maxAttempts: number,
  claim?: { workerId: string; claimToken: string; workerDbId?: number | null },
): Promise<boolean> {
  const finalFailure = attempt >= maxAttempts;
  const backoffMs = 30_000 * Math.pow(2, Math.max(0, attempt - 1));
  const ownership = claim ? `AND owner_worker_id = $5 AND claim_token = $6 AND status = 'active'` : "";
  const client = await pool.connect();
  let row: Record<string, unknown> | undefined;
  try {
    await client.query("BEGIN");
    const result = await client.query<Record<string, unknown>>(
      `UPDATE runtime_jobs
       SET status = CASE WHEN cancellation_requested THEN 'cancelled' ELSE $4 END,
           error = $2,
           completed_at = CASE WHEN cancellation_requested OR $4 = 'failed' THEN NOW() ELSE NULL END,
           dead_lettered_at = CASE WHEN NOT cancellation_requested AND $4 = 'failed' THEN NOW() ELSE dead_lettered_at END,
           lease_expires_at = NULL,
           heartbeat_at = NOW(),
           run_after = CASE WHEN NOT cancellation_requested AND $4 = 'retrying' THEN NOW() + $3 * INTERVAL '1 millisecond' ELSE run_after END,
           updated_at = NOW()
       WHERE job_id = $1 ${ownership}
       RETURNING *`,
      claim
        ? [jobId, error, backoffMs, finalFailure ? "failed" : "retrying", claim.workerId, claim.claimToken]
        : [jobId, error, backoffMs, finalFailure ? "failed" : "retrying"],
    );
    row = result.rows[0];
    if (row && finalFailure && row["status"] === "failed") {
      await insertDeadLetterWithClient(client, row);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (!row) return false;

  if (finalFailure && row["status"] === "failed") {
    await recordJobEvent({
      jobDbId: row["id"] as number,
      workerDbId: claim?.workerDbId ?? null,
      eventType: "dead_lettered",
      message: "Job exhausted retry attempts",
      payload: { error: error.slice(0, 500), attempt, maxAttempts },
    });
    logger.warn({ jobId, attempt, maxAttempts }, "Job permanently failed");
  } else {
    await recordJobEvent({
      jobDbId: row["id"] as number,
      workerDbId: claim?.workerDbId ?? null,
      eventType: "retry_scheduled",
      message: "Job scheduled for retry",
      payload: { error: error.slice(0, 500), attempt, maxAttempts, backoffMs },
    });
    logger.info({ jobId, attempt, maxAttempts, backoffMs }, "Job scheduled for retry");
  }
  return true;
}

export async function cancelClaimedJob(jobId: string, claim: { workerId: string; claimToken: string; workerDbId?: number | null }, reason = "Cancelled by request"): Promise<boolean> {
  const result = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET status = 'cancelled', error = $4, completed_at = NOW(), lease_expires_at = NULL, updated_at = NOW()
     WHERE ${claimWhereSql()}
     RETURNING id`,
    [jobId, claim.workerId, claim.claimToken, reason],
  );
  const jobDbId = result.rows[0]?.id;
  if (!jobDbId) return false;
  await recordJobEvent({ jobDbId, workerDbId: claim.workerDbId ?? null, eventType: "cancelled", message: reason });
  return true;
}

export async function pauseJob(jobId: string): Promise<"paused" | "not_found" | "not_pausable"> {
  const result = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET status = 'paused', paused_from_status = status, updated_at = NOW()
     WHERE job_id = $1 AND status IN ('queued', 'retrying')
     RETURNING id`,
    [jobId],
  );
  if (result.rows[0]?.id) {
    await recordJobEvent({ jobDbId: result.rows[0].id, eventType: "paused", message: "Job paused before execution" });
    return "paused";
  }
  const existing = await getJobById(jobId);
  return existing ? "not_pausable" : "not_found";
}

export async function resumeJob(jobId: string): Promise<"resumed" | "not_found" | "not_paused"> {
  const result = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET status = COALESCE(paused_from_status, 'queued'), paused_from_status = NULL, run_after = NOW(), updated_at = NOW()
     WHERE job_id = $1 AND status = 'paused'
     RETURNING id`,
    [jobId],
  );
  if (result.rows[0]?.id) {
    await recordJobEvent({ jobDbId: result.rows[0].id, eventType: "resumed", message: "Job resumed" });
    return "resumed";
  }
  const existing = await getJobById(jobId);
  return existing ? "not_paused" : "not_found";
}

export async function requestJobCancellation(jobId: string, reason = "Cancellation requested"): Promise<"cancelled" | "requested" | "not_found" | "not_cancellable"> {
  const immediate = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET status = 'cancelled', error = $2, completed_at = NOW(), updated_at = NOW()
     WHERE job_id = $1 AND status IN ('queued', 'retrying', 'paused')
     RETURNING id`,
    [jobId, reason],
  );
  if (immediate.rows[0]?.id) {
    await recordJobEvent({ jobDbId: immediate.rows[0].id, eventType: "cancelled", message: reason });
    return "cancelled";
  }

  const active = await pool.query<{ id: number }>(
    `UPDATE runtime_jobs
     SET cancellation_requested = true, updated_at = NOW()
     WHERE job_id = $1 AND status = 'active'
     RETURNING id`,
    [jobId],
  );
  if (active.rows[0]?.id) {
    await recordJobEvent({ jobDbId: active.rows[0].id, eventType: "cancellation_requested", message: reason });
    return "requested";
  }
  const existing = await getJobById(jobId);
  return existing ? "not_cancellable" : "not_found";
}

export async function cancelSystemJobs(systemInstanceId: number): Promise<void> {
  await db
    .update(runtimeJobsTable)
    .set({ status: "cancelled", completedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(runtimeJobsTable.systemInstanceId, systemInstanceId),
        inArray(runtimeJobsTable.status, ["queued", "retrying", "paused"] as string[]),
      ),
    );
  await db
    .update(runtimeJobsTable)
    .set({ cancellationRequested: true, updatedAt: new Date() })
    .where(and(eq(runtimeJobsTable.systemInstanceId, systemInstanceId), eq(runtimeJobsTable.status, "active")));
}

export async function getJobsBySystem(systemInstanceId: number, limit = 50) {
  return db
    .select()
    .from(runtimeJobsTable)
    .where(eq(runtimeJobsTable.systemInstanceId, systemInstanceId))
    .limit(limit);
}

export interface ReclaimResult {
  reclaimed: number;
  finalFailed: number;
  cancelled: number;
}

// Reclaim only active jobs whose lease has expired (or legacy active rows that
// predate leasing and are old enough to be unambiguously orphaned). Healthy
// workers' active jobs are never stolen by another replica's startup.
export async function reclaimExpiredJobLeases(jobId?: string): Promise<ReclaimResult> {
  const client = await pool.connect();
  let rows: Array<Record<string, unknown>> = [];
  try {
    await client.query("BEGIN");
    const result = await client.query<Record<string, unknown>>(`
      UPDATE runtime_jobs
      SET
        status       = CASE
                         WHEN cancellation_requested THEN 'cancelled'
                         WHEN attempt >= max_attempts THEN 'failed'
                         ELSE 'retrying'
                       END,
        error        = CASE
                         WHEN cancellation_requested THEN 'Cancellation request settled after execution lease expiry'
                         ELSE 'Execution lease expired; job was reclaimed for retry or dead-letter review'
                       END,
        completed_at = CASE WHEN cancellation_requested OR attempt >= max_attempts THEN NOW() ELSE NULL END,
        dead_lettered_at = CASE WHEN NOT cancellation_requested AND attempt >= max_attempts THEN NOW() ELSE dead_lettered_at END,
        claim_token  = NULL,
        lease_expires_at = NULL,
        heartbeat_at = NULL,
        started_at   = NULL,
        run_after    = CASE
                         WHEN attempt >= max_attempts THEN run_after
                         ELSE NOW() + make_interval(secs => 30.0 * POWER(2.0, GREATEST(attempt - 1, 0)))
                       END,
        updated_at   = NOW()
      WHERE status = 'active'
        AND job_type <> 'media_gen_video'
        AND (
          lease_expires_at < NOW()
          OR (lease_expires_at IS NULL AND started_at IS NOT NULL AND started_at < NOW() - INTERVAL '10 minutes')
        )
        AND ($1::text IS NULL OR job_id = $1)
      RETURNING *
    `, [jobId ?? null]);
    rows = result.rows;
    for (const row of rows) {
      if (row["status"] === "failed") await insertDeadLetterWithClient(client, row);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const finalFailed = rows.filter((r) => r["status"] === "failed").length;
  const cancelled = rows.filter((r) => r["status"] === "cancelled").length;
  const reclaimed = rows.length - finalFailed - cancelled;
  for (const row of rows) {
    const eventType = row["status"] === "failed" ? "dead_lettered" : row["status"] === "cancelled" ? "cancelled" : "lease_reclaimed";
    const message = row["status"] === "failed"
      ? "Expired lease moved job to dead-letter review"
      : row["status"] === "cancelled"
        ? "Expired lease settled a requested cancellation"
        : "Expired lease reclaimed job for retry";
    await recordJobEvent({
      jobDbId: row["id"] as number,
      eventType,
      message,
      payload: { attempt: row["attempt"], maxAttempts: row["max_attempts"] },
    });
  }
  return { reclaimed, finalFailed, cancelled };
}

// Kept for compatibility with the existing startup path. The implementation is
// lease-aware now; it no longer resets every active job globally.
export async function resetOrphanedJobs(): Promise<number> {
  const result = await reclaimExpiredJobLeases();
  return result.reclaimed + result.finalFailed + result.cancelled;
}

// The per-type execution timeout normally fails a hung job before this watchdog
// is needed. The watchdog now handles only expired leases/orphaned claims.
export async function reclaimHungJobs(): Promise<ReclaimResult> {
  return reclaimExpiredJobLeases();
}

export async function getJobById(jobId: string) {
  const [job] = await db
    .select()
    .from(runtimeJobsTable)
    .where(eq(runtimeJobsTable.jobId, jobId))
    .limit(1);
  return job ?? null;
}

export async function getJobEvents(jobDbId: number, limit = 100) {
  return db
    .select()
    .from(runtimeJobEventsTable)
    .where(eq(runtimeJobEventsTable.jobDbId, jobDbId))
    .orderBy(runtimeJobEventsTable.createdAt)
    .limit(limit);
}

export async function upsertConnectorStatus(
  systemInstanceId: number,
  connectorId: string,
  status: string,
  errorMessage?: string | null,
): Promise<void> {
  const existing = await db
    .select({ id: systemConnectorsTable.id })
    .from(systemConnectorsTable)
    .where(
      and(
        eq(systemConnectorsTable.systemInstanceId, systemInstanceId),
        eq(systemConnectorsTable.connector, connectorId),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(systemConnectorsTable)
      .set({ status, lastTestedAt: new Date(), errorMessage: errorMessage ?? null })
      .where(
        and(
          eq(systemConnectorsTable.systemInstanceId, systemInstanceId),
          eq(systemConnectorsTable.connector, connectorId),
        ),
      );
  } else {
    await db.insert(systemConnectorsTable).values({
      systemInstanceId,
      connector: connectorId,
      status,
      lastTestedAt: new Date(),
      errorMessage: errorMessage ?? null,
    });
  }
}
