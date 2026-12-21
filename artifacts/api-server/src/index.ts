import app, { isAllowedOrigin } from "./app";
import { attachAshLive } from "./lib/ash-live/server";
import { attachComputeViewportProxy } from "./lib/compute/viewport-proxy";
import { logger } from "./lib/logger";
import { db, platformSettingsTable, encryptionKeyRotationsTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import { setKeyRotatedAt } from "./lib/crypto";
import { startWorker, stopWorker } from "./lib/runtime/worker";
import { startScheduler, stopScheduler } from "./lib/runtime/scheduler";
import { startMissionRunner, stopMissionRunner } from "./lib/ash-missions/runner";
import { startRevenueSync, stopRevenueSync } from "./lib/revenue/sync";
import { checkEnv } from "./lib/env-check";
import { pool, missionLockPool } from "@workspace/db";
import { backfillBuiltBusinesses } from "./lib/built-businesses";
import { initializeCognitiveFoundation } from "./lib/cognitive-foundation";
import { ensureCatalogSeed } from "./lib/catalog-seed";

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection");
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception — exiting");
  process.exit(1);
});

async function start() {
  const env = checkEnv();
  for (const w of env.warnings) logger.warn(w);
  if (env.errors.length) {
    if (process.env["NODE_ENV"] === "production") {
      for (const e of env.errors) logger.fatal(e);
      throw new Error(`Missing or invalid configuration: ${env.errors.join("; ")}`);
    }
    for (const e of env.errors) logger.warn(e);
  }

  const rawPort = process.env["PORT"];

  if (!rawPort) {
    throw new Error(
      "PORT environment variable is required but was not provided.",
    );
  }

  const port = Number(rawPort);

  if (Number.isNaN(port) || port <= 0) {
    throw new Error(`Invalid PORT value: "${rawPort}"`);
  }

  // Load persisted rotation timestamp from DB so the key-age warning is
  // accurate immediately after a restart (not just while the process runs).
  // Priority: encryption_key_rotations table (authoritative history) →
  //           platform_settings fallback → env var CREDENTIAL_KEY_ROTATED_AT.
  try {
    const [latestRotation] = await db
      .select({ rotatedAt: encryptionKeyRotationsTable.rotatedAt })
      .from(encryptionKeyRotationsTable)
      .orderBy(desc(encryptionKeyRotationsTable.rotatedAt))
      .limit(1);

    if (latestRotation) {
      const iso = latestRotation.rotatedAt.toISOString();
      setKeyRotatedAt(iso);
      logger.info({ rotatedAt: iso }, "Loaded key rotation timestamp from encryption_key_rotations");
    } else {
      // Fallback: legacy platform_settings entry written by older code versions.
      const [setting] = await db
        .select()
        .from(platformSettingsTable)
        .where(eq(platformSettingsTable.key, "credential_key_rotated_at"));
      if (setting) {
        setKeyRotatedAt(setting.value);
        logger.info({ rotatedAt: setting.value }, "Loaded key rotation timestamp from platform_settings (fallback)");
      }
    }
  } catch (err) {
    logger.warn({ err }, "Could not load key rotation timestamp from DB");
  }

  // Register every core Brain (with capabilities, extension points and
  // health probes) in the Cognitive Foundation before the port opens, so
  // the registry endpoints have data from the first request. Never throws.
  initializeCognitiveFoundation();

  try {
    await ensureCatalogSeed();
  } catch (err) {
    logger.error({ err }, "Catalog seed failed at startup — continuing without blocking the service");
  }

  const server = app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ port }, "Server listening");

    // Embedded workers remain the single-service default. Production fleets can
    // set RUNTIME_EMBEDDED_WORKERS=false on request-serving replicas and run
    // `pnpm run start:worker` as persistent worker infrastructure instead.
    if (process.env["RUNTIME_EMBEDDED_WORKERS"] !== "false") {
      // Start the runtime job worker loop (polls DB every 5s, no Redis required)
      startWorker();
      // Start the scheduler loop (polls DB every 60s for due scheduled tasks)
      startScheduler();
      // ASH missions: long-running goals worked on in the background
      startMissionRunner();
      // Start the revenue sync worker (polls enabled providers hourly)
      startRevenueSync();
    } else {
      logger.info("Embedded runtime workers disabled; expecting persistent worker service");
    }
    // Ensure every existing ASH-built system shows up in the Business Portfolio.
    // M-07 fix: log startup failures instead of silently swallowing them
backfillBuiltBusinesses().catch((err: unknown) => logger.error({ err }, "backfillBuiltBusinesses failed at startup — some imported businesses may be missing health scores"));
  });

  // ASH Live realtime sessions (web simulator, Unreal, desktop, mobile) at /api/ash-live.
  const closeAshLive = attachAshLive(server, { isAllowedOrigin });
  // Server-controlled compute viewport streaming proxy. Provider stream URLs
  // and VNC credentials never reach the browser.
  const closeComputeViewportProxy = attachComputeViewportProxy(server, { isAllowedOrigin });

  // Graceful shutdown: stop accepting requests, let the background tick in
  // progress finish (so nothing is left half-done, e.g. a post stuck in
  // "publishing"), then close the DB pool. Forced exit after 25s.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down");
    setTimeout(() => {
      logger.error("Shutdown timed out — forcing exit");
      process.exit(1);
    }, 25_000).unref();
    closeAshLive();
    closeComputeViewportProxy();
    const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
    Promise.all([httpClosed, stopWorker(), stopScheduler(), stopRevenueSync(), stopMissionRunner()])
      .then(() => Promise.all([pool.end(), missionLockPool.end()]))
      .catch((err) => logger.error({ err }, "Error during shutdown"))
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

start().catch((err) => {
  logger.error({ err }, "Fatal startup error");
  process.exit(1);
});
