import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db, systemInstancesTable, systemConnectorsTable, runtimeWorkersTable, runtimeJobDeadLettersTable } from "@workspace/db";
import { requireAuthActive, requireAdmin } from "../lib/auth";
import {
  deploySystem,
  pauseSystem,
  restartSystem,
  archiveSystem,
  DeploymentError,
} from "../lib/runtime/deployment";
import { getJobsBySystem, getJobById, cancelSystemJobs, pauseJob, resumeJob, requestJobCancellation, getJobEvents } from "../lib/runtime/jobs";
import { enqueueCanonicalRuntimeJob } from "../lib/architectural-consolidation";
import { serialize } from "../lib/serialize";

const router: IRouter = Router();

// Ensure caller owns the system instance. Returns instance or null + sends 403/404.
async function requireOwner(req: import("express").Request, res: import("express").Response, id: number) {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return null;

  const [instance] = await db
    .select()
    .from(systemInstancesTable)
    .where(eq(systemInstancesTable.id, id));

  if (!instance) { res.status(404).json({ error: "System not found" }); return null; }
  if (instance.userId !== userId) { res.status(403).json({ error: "Forbidden" }); return null; }
  return instance;
}

// POST /api/runtime/systems/:id/deploy
router.post("/runtime/systems/:id/deploy", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  try {
    await deploySystem(id);
    res.json({ success: true, message: "Deployment started", systemId: id, status: "deploying" });
  } catch (err) {
    if (err instanceof DeploymentError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: "Deployment failed" });
    }
  }
});

// POST /api/runtime/systems/:id/pause
router.post("/runtime/systems/:id/pause", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  try {
    await pauseSystem(id);
    res.json({ success: true, message: "System paused", systemId: id, status: "paused" });
  } catch (err) {
    if (err instanceof DeploymentError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: "Pause failed" });
    }
  }
});

// POST /api/runtime/systems/:id/restart
router.post("/runtime/systems/:id/restart", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  try {
    await restartSystem(id);
    res.json({ success: true, message: "System restart initiated", systemId: id, status: "deploying" });
  } catch (err) {
    if (err instanceof DeploymentError) {
      res.status(400).json({ error: err.message, code: err.code });
    } else {
      res.status(500).json({ error: "Restart failed" });
    }
  }
});

// DELETE /api/runtime/systems/:id — archive (soft delete)
router.delete("/runtime/systems/:id", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  try {
    await archiveSystem(id);
    res.json({ success: true, message: "System archived", systemId: id });
  } catch (err) {
    res.status(500).json({ error: "Archive failed" });
  }
});

// GET /api/runtime/systems/:id/status
router.get("/runtime/systems/:id/status", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  const connectors = await db
    .select()
    .from(systemConnectorsTable)
    .where(eq(systemConnectorsTable.systemInstanceId, id));

  const recentJobs = await getJobsBySystem(id, 10);

  res.json({
    systemId: id,
    buildStatus: instance.buildStatus,
    healthStatus: instance.healthStatus,
    connectors: serialize(connectors),
    recentJobs: serialize(recentJobs),
  });
});

// GET /api/runtime/systems/:id/jobs
router.get("/runtime/systems/:id/jobs", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  const jobs = await getJobsBySystem(id, 100);
  res.json(serialize(jobs));
});

// GET /api/runtime/systems/:id/connectors
router.get("/runtime/systems/:id/connectors", async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  const instance = await requireOwner(req, res, id);
  if (!instance) return;

  const connectors = await db
    .select()
    .from(systemConnectorsTable)
    .where(eq(systemConnectorsTable.systemInstanceId, id));

  res.json(serialize(connectors));
});

async function requireJobOwner(req: import("express").Request, res: import("express").Response, jobId: string) {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return null;
  const job = await getJobById(jobId);
  if (!job) { res.status(404).json({ error: "Job not found" }); return null; }

  let ownerUserId = job.userId ?? null;
  const payload = (job.payload ?? {}) as Record<string, unknown>;
  if (ownerUserId === null && job.systemInstanceId) {
    const [instance] = await db
      .select({ userId: systemInstancesTable.userId })
      .from(systemInstancesTable)
      .where(eq(systemInstancesTable.id, job.systemInstanceId));
    ownerUserId = instance?.userId ?? null;
  }
  if (ownerUserId === null && typeof payload["userId"] === "number") ownerUserId = payload["userId"];

  if (ownerUserId !== userId) { res.status(403).json({ error: "Forbidden" }); return null; }
  return job;
}

// GET /api/runtime/jobs/:jobId
// Unified job status endpoint — handles both system runtime jobs and media gen jobs.
// For media jobs (media_gen_video / media_gen_audio) it delegates to the media-gen
// polling endpoint which contacts the external provider (HeyGen / Runway) live.
router.get("/runtime/jobs/:jobId", async (req, res): Promise<void> => {
  const job = await requireJobOwner(req, res, req.params["jobId"]!);
  if (!job) return;

  const isMediaJob =
    job.jobType === "media_gen_video" || job.jobType === "media_gen_audio";

  if (isMediaJob) {
    const payload = (job.payload ?? {}) as Record<string, unknown>;
    // For in-flight video jobs, proxy to media-gen polling so the external
    // provider (HeyGen / Runway) status is live. Audio jobs are now processed
    // by the worker and settle directly in the DB, so they fall through to the
    // stored result below (status is queued/active while generating).
    if (job.jobType === "media_gen_video" && (job.status === "active" || job.status === "queued")) {
      try {
        const pollRes = await fetch(
          `http://localhost:${process.env.PORT ?? 8080}/api/media-gen/jobs/${job.jobId}`,
          { headers: { Authorization: (req.headers["authorization"] as string) ?? "" } },
        );
        if (pollRes.ok) {
          res.json(await pollRes.json());
          return;
        }
      } catch { /* fall through to DB result */ }
    }

    // Settled or proxy failed — return stored result from DB
    const result = (job.result ?? {}) as Record<string, unknown>;
    res.json({
      jobId: job.jobId,
      jobType: job.jobType,
      status: job.status,
      provider: payload["provider"] ?? null,
      mediaUrl: result["mediaUrl"] ?? null,
      thumbnailUrl: result["thumbnailUrl"] ?? null,
      fileId: result["fileId"] ?? null,
      error: job.error ?? null,
      completedAt: job.completedAt ?? null,
    });
    return;
  }

  res.json(serialize(job));
});

// POST /api/runtime/jobs/:jobId/retry — manually retry a failed job
router.post("/runtime/jobs/:jobId/retry", async (req, res): Promise<void> => {
  const job = await requireJobOwner(req, res, req.params["jobId"]!);
  if (!job) return;
  if (job.status !== "failed") {
    res.status(400).json({ error: "Only failed jobs can be retried" });
    return;
  }

  const payload = (job.payload ?? {}) as Record<string, unknown>;

  // Re-enqueue with same payload
  const newJobId = await enqueueCanonicalRuntimeJob(
    job.jobType as any,
    payload,
    {
      systemInstanceId: job.systemInstanceId ?? undefined,
      userId: job.userId ?? undefined,
      businessId: job.businessId ?? undefined,
      priority: job.priority,
      maxAttempts: job.maxAttempts,
      timeoutMs: job.timeoutMs ?? undefined,
    },
  );
  await db
    .update(runtimeJobDeadLettersTable)
    .set({ replayedJobId: newJobId })
    .where(eq(runtimeJobDeadLettersTable.jobDbId, job.id));

  res.json({ success: true, newJobId });
});

// GET /api/runtime/jobs/:jobId/events — owner-visible checkpoint and lifecycle events
router.get("/runtime/jobs/:jobId/events", async (req, res): Promise<void> => {
  const job = await requireJobOwner(req, res, req.params["jobId"]!);
  if (!job) return;
  const events = await getJobEvents(job.id, 200);
  res.json(serialize(events));
});

// POST /api/runtime/jobs/:jobId/pause — pause queued/retrying work before it starts
router.post("/runtime/jobs/:jobId/pause", async (req, res): Promise<void> => {
  const job = await requireJobOwner(req, res, req.params["jobId"]!);
  if (!job) return;
  const outcome = await pauseJob(job.jobId);
  if (outcome === "paused") { res.json({ success: true, status: "paused" }); return; }
  res.status(outcome === "not_found" ? 404 : 409).json({ error: outcome === "not_found" ? "Job not found" : "Only queued or retrying jobs can be paused" });
});

// POST /api/runtime/jobs/:jobId/resume — resume a paused job
router.post("/runtime/jobs/:jobId/resume", async (req, res): Promise<void> => {
  const job = await requireJobOwner(req, res, req.params["jobId"]!);
  if (!job) return;
  const outcome = await resumeJob(job.jobId);
  if (outcome === "resumed") { res.json({ success: true, status: "queued" }); return; }
  res.status(outcome === "not_found" ? 404 : 409).json({ error: outcome === "not_found" ? "Job not found" : "Job is not paused" });
});

// POST /api/runtime/jobs/:jobId/cancel — cancel queued work or cooperatively cancel active work
router.post("/runtime/jobs/:jobId/cancel", async (req, res): Promise<void> => {
  const job = await requireJobOwner(req, res, req.params["jobId"]!);
  if (!job) return;
  if (job.jobType === "media_gen_video" && job.status === "active") {
    res.status(409).json({ error: "Provider video generation cannot be cancelled after it has started" });
    return;
  }
  const reason = typeof req.body?.reason === "string" && req.body.reason.trim() ? req.body.reason.trim().slice(0, 300) : "Cancellation requested by owner";
  const outcome = await requestJobCancellation(job.jobId, reason);
  if (outcome === "cancelled" || outcome === "requested") {
    res.json({ success: true, status: outcome });
    return;
  }
  res.status(outcome === "not_found" ? 404 : 409).json({ error: outcome === "not_found" ? "Job not found" : "Job can no longer be cancelled" });
});

// GET /api/runtime/operations — admin operational visibility for distributed execution
router.get("/runtime/operations", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;

  const workers = await db
    .select()
    .from(runtimeWorkersTable)
    .orderBy(desc(runtimeWorkersTable.lastHeartbeatAt))
    .limit(100);
  const deadLetters = await db
    .select()
    .from(runtimeJobDeadLettersTable)
    .orderBy(desc(runtimeJobDeadLettersTable.failedAt))
    .limit(50);
  const countsResult = await db.execute<{ status: string; cnt: string }>(
    `SELECT status, COUNT(*) AS cnt FROM runtime_jobs
     WHERE queued_at > NOW() - INTERVAL '24 hours'
     GROUP BY status` as any,
  );
  const leaseResult = await db.execute<{ expired_active: string }>(
    `SELECT COUNT(*) AS expired_active FROM runtime_jobs
     WHERE status = 'active' AND lease_expires_at < NOW()` as any,
  );
  const blockedResult = await db.execute<{ blocked: string }>(
    `SELECT COUNT(DISTINCT dependency.job_db_id) AS blocked
     FROM runtime_job_dependencies dependency
     JOIN runtime_jobs blocked_job ON blocked_job.id = dependency.job_db_id
     JOIN runtime_jobs dependency_job ON dependency_job.id = dependency.depends_on_job_db_id
     WHERE blocked_job.status IN ('queued', 'retrying')
       AND dependency_job.status <> 'completed'` as any,
  );
  const tenantActiveResult = await db.execute<{ user_id: number | null; active_count: string }>(
    `SELECT user_id, COUNT(*) AS active_count
     FROM runtime_jobs
     WHERE status = 'active' AND user_id IS NOT NULL
     GROUP BY user_id
     ORDER BY active_count DESC, user_id ASC
     LIMIT 20` as any,
  );
  const configuredTenantCap = Number(process.env["RUNTIME_JOB_TENANT_CONCURRENCY"] ?? 8);
  const maxActivePerTenant = Number.isFinite(configuredTenantCap) ? Math.max(1, Math.min(64, Math.round(configuredTenantCap))) : 8;

  const jobCounts: Record<string, number> = {};
  for (const row of (countsResult as any).rows ?? []) jobCounts[row.status] = Number(row.cnt);
  res.json(serialize({
    workers,
    staleWorkers: workers.filter((worker) => worker.status === "active" && Date.now() - new Date(worker.lastHeartbeatAt).getTime() > 30_000).length,
    jobCounts24h: jobCounts,
    expiredActiveLeases: Number((leaseResult as any).rows?.[0]?.expired_active ?? 0),
    dependencyBlockedJobs: Number((blockedResult as any).rows?.[0]?.blocked ?? 0),
    tenantFairness: {
      maxActivePerTenant,
      activeByTenant: ((tenantActiveResult as any).rows ?? []).map((row: { user_id: number | null; active_count: string }) => ({ userId: row.user_id, activeJobs: Number(row.active_count) })),
    },
    deadLetters,
  }));
});

// GET /api/runtime/health — overall worker health
router.get("/runtime/health", async (_req, res): Promise<void> => {
  const result = await db.execute<{ status: string; cnt: string }>(
    `SELECT status, COUNT(*) as cnt FROM runtime_jobs 
     WHERE queued_at > NOW() - INTERVAL '24 hours'
     GROUP BY status` as any,
  );
  const stats: Record<string, number> = {};
  for (const row of (result as any).rows ?? []) {
    stats[row.status] = Number(row.cnt);
  }
  res.json({ worker: "running", jobs24h: stats });
});

export default router;
