import { logger } from "./lib/logger";
import { checkEnv } from "./lib/env-check";
import { startWorker, stopWorker } from "./lib/runtime/worker";
import { startScheduler, stopScheduler } from "./lib/runtime/scheduler";
import { startMissionRunner, stopMissionRunner } from "./lib/ash-missions/runner";
import { startRevenueSync, stopRevenueSync } from "./lib/revenue/sync";
import { assertWorkerDatabaseIsolation } from "./lib/runtime/worker-isolation";
import { initializeCognitiveFoundation } from "./lib/cognitive-foundation";
import { pool, missionLockPool } from "@workspace/db";

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection in persistent worker");
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception in persistent worker — exiting");
  process.exit(1);
});

async function start() {
  assertWorkerDatabaseIsolation();
  const env = checkEnv();
  for (const warning of env.warnings) logger.warn(warning);
  if (env.errors.length) {
    for (const error of env.errors) logger.error(error);
    throw new Error(`Missing or invalid worker configuration: ${env.errors.join("; ")}`);
  }

  initializeCognitiveFoundation();
  startWorker();
  startScheduler();
  startMissionRunner();
  startRevenueSync();
  logger.info("Persistent runtime worker service started");

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Persistent worker shutting down");
    setTimeout(() => {
      logger.error("Persistent worker shutdown timed out — forcing exit");
      process.exit(1);
    }, 25_000).unref();
    Promise.all([stopWorker(), stopScheduler(), stopRevenueSync(), stopMissionRunner()])
      .then(() => Promise.all([pool.end(), missionLockPool.end()]))
      .catch((err) => logger.error({ err }, "Error during persistent worker shutdown"))
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  if (process.send) {
    process.on("message", (message) => {
      if (message && typeof message === "object" && (message as { type?: unknown }).type === "worker-shutdown") {
        shutdown("ipc");
      }
    });
  }
}

start().catch((err) => {
  logger.error({ err }, "Fatal persistent worker startup error");
  process.exit(1);
});
