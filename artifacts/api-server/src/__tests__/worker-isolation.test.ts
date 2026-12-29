import { describe, expect, it } from "vitest";
import { assertWorkerDatabaseIsolation } from "../lib/runtime/worker-isolation";

describe("persistent worker test database guard", () => {
  it("rejects non-loopback and non-test databases before worker startup", () => {
    expect(() => assertWorkerDatabaseIsolation({
      CONVERGENCE_WORKER_ISOLATED_TEST: "true",
      DATABASE_URL: "postgres://worker@example.invalid:5432/sgg_convergence_worker_test",
    } as NodeJS.ProcessEnv)).toThrow(/loopback PostgreSQL/);

    expect(() => assertWorkerDatabaseIsolation({
      CONVERGENCE_WORKER_ISOLATED_TEST: "true",
      DATABASE_URL: "postgres://worker@127.0.0.1:5432/production",
    } as NodeJS.ProcessEnv)).toThrow(/loopback PostgreSQL/);
  });

  it("accepts only the named loopback test database", () => {
    expect(() => assertWorkerDatabaseIsolation({
      CONVERGENCE_WORKER_ISOLATED_TEST: "true",
      DATABASE_URL: "postgres://worker@127.0.0.1:5432/sgg_convergence_worker_test",
    } as NodeJS.ProcessEnv)).not.toThrow();
  });

  it("leaves ordinary worker startup behavior unchanged when the test guard is off", () => {
    expect(() => assertWorkerDatabaseIsolation({
      DATABASE_URL: "postgres://worker@shared-db.example:5432/sgg",
    } as NodeJS.ProcessEnv)).not.toThrow();
  });
});
