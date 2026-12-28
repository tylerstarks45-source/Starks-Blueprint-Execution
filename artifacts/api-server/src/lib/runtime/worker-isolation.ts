const ISOLATED_WORKER_DATABASE_NAME = /^sgg_convergence_worker_[a-z0-9_]+$/i;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

/**
 * Test-only fail-closed guard for the persistent worker integration harness.
 * Normal development and production workers keep their existing database behavior.
 */
export function assertWorkerDatabaseIsolation(env: NodeJS.ProcessEnv = process.env): void {
  if (env["CONVERGENCE_WORKER_ISOLATED_TEST"] !== "true") return;

  let databaseUrl: URL;
  try {
    databaseUrl = new URL(env["DATABASE_URL"] ?? "");
  } catch {
    throw new Error("Isolated worker test requires a valid loopback PostgreSQL database URL.");
  }

  const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, ""));
  if (
    !["postgres:", "postgresql:"].includes(databaseUrl.protocol)
    || !LOOPBACK_HOSTS.has(databaseUrl.hostname.toLowerCase())
    || !ISOLATED_WORKER_DATABASE_NAME.test(databaseName)
  ) {
    throw new Error("Isolated worker test requires a loopback PostgreSQL database named sgg_convergence_worker_*.");
  }
}
