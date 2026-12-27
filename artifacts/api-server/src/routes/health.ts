import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool, probeDatabase } from "@workspace/db";
import { publicRolloutOpen } from "../lib/rollout";

declare const __RELEASE_SHA__: string | null;
const router: IRouter = Router();

router.use(["/healthz", "/readyz", "/diagnostics/runtime"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  const sha = releaseSha();
  if (sha) res.set("X-Starks-Release", sha);
  res.set("X-Starks-Public-Rollout", publicRolloutOpen() ? "open" : "closed");
  next();
});

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Readiness: the process is up AND the database answers. Use this for load
// balancer / uptime checks; /healthz only proves the process is alive.
// Single-flight: concurrent probes share one bounded check.
let pendingProbe: Promise<void> | null = null;

router.get("/readyz", async (_req, res) => {
  const started = Date.now();
  pendingProbe ??= probeDatabase(3000).finally(() => { pendingProbe = null; });
  try {
    await pendingProbe;
    res.json({ status: "ready", db: "ok", latencyMs: Date.now() - started });
  } catch {
    res.status(503).json({ status: "unavailable", db: "unreachable" });
  }
});

const runtimeInstanceId = randomUUID();
const runtimeStartedAt = new Date().toISOString();

function releaseSha(): string | null {
  if (typeof __RELEASE_SHA__ === "string" && __RELEASE_SHA__) return __RELEASE_SHA__;
  return process.env.STARKS_RELEASE_SHA || process.env.GIT_COMMIT || process.env.SOURCE_VERSION || null;
}

async function migrationDiagnostics() {
  const unavailable = { available: false, appliedCount: null, latestCreatedAt: null };
  let timeout: NodeJS.Timeout | null = null;
  try {
    const query = pool.query<{ count: string | number; latestCreatedAt: string | number | null }>(
      'select count(*)::int as count, max(created_at)::text as "latestCreatedAt" from drizzle.__drizzle_migrations',
    );
    const bounded = new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), 1200);
      timeout.unref();
    });
    const result = await Promise.race([query, bounded]);
    if (!result) return unavailable;
    const row = result.rows[0];
    return {
      available: true,
      appliedCount: Number(row?.count ?? 0),
      latestCreatedAt: row?.latestCreatedAt == null ? null : String(row.latestCreatedAt),
    };
  } catch {
    return unavailable;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

let pendingDatabaseDiagnostics: Promise<Record<string, unknown>> | null = null;
let databaseDiagnosticsCache: { expiresAt: number; value: Record<string, unknown> } | null = null;

async function runtimeDatabaseDiagnostics() {
  if (databaseDiagnosticsCache && databaseDiagnosticsCache.expiresAt > Date.now()) return databaseDiagnosticsCache.value;
  pendingDatabaseDiagnostics ??= (async () => {
    const started = Date.now();
    try {
      await probeDatabase(1500);
      return { reachable: true, latencyMs: Date.now() - started, migrations: await migrationDiagnostics() };
    } catch {
      return { reachable: false, latencyMs: Date.now() - started, migrations: { available: false, appliedCount: null, latestCreatedAt: null } };
    } finally {
      pendingDatabaseDiagnostics = null;
    }
  })();
  const value = await pendingDatabaseDiagnostics;
  databaseDiagnosticsCache = { value, expiresAt: Date.now() + 1000 };
  return value;
}

// Non-sensitive runtime identity used to detect stale deployments, duplicate
// backends, wrong host routing and database/environment mismatches. It never
// exposes connection strings, secrets, user data or raw environment values.
router.get("/diagnostics/runtime", async (req, res) => {
  const database = await runtimeDatabaseDiagnostics();
  res.json({
    service: "sgg-api-server",
    runtimeInstanceId,
    startedAt: runtimeStartedAt,
    uptimeSeconds: Math.floor(process.uptime()),
    nodeEnv: process.env.NODE_ENV ?? "development",
    releaseSha: releaseSha(),
    publicRollout: publicRolloutOpen() ? "open" : "closed",
    requestHost: req.get("host") ?? null,
    database,
  });
});

export default router;
