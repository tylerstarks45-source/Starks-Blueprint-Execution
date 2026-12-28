import { afterAll, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  db,
  pool,
  technologyLifecycle,
  technologyTrends,
  technologyVelocity,
  technologyAdoption,
  technologyOutlook,
  technologyEvolutionRegistry,
  technologyEvolutionSnapshots,
  technologyRecommendationsHistory,
} from "@workspace/db";
import { buildEvolutionSummary, runEvolutionRebuild } from "../lib/technology-evolution/tei-orchestrator";

function assertDisposableDatabase() {
  let databaseUrl: URL;
  try {
    databaseUrl = new URL(process.env["DATABASE_URL"] ?? "");
  } catch {
    throw new Error("EVOLUTION integration test requires an isolated PostgreSQL URL.");
  }
  const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, ""));
  if (
    process.env["CONVERGENCE_WORKER_ISOLATED_TEST"] !== "true"
    || !["postgres:", "postgresql:"].includes(databaseUrl.protocol)
    || databaseUrl.hostname !== "127.0.0.1"
    || !/^sgg_convergence_worker_[a-z0-9_]+$/i.test(databaseName)
  ) {
    throw new Error("EVOLUTION integration test refuses any database except a named loopback disposable database.");
  }
}

assertDisposableDatabase();

const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("External network calls are disabled in this test."));
const countRows = async (table: any) => Number((await db.select({ count: sql<number>`count(*)` }).from(table))[0]!.count);

afterAll(async () => {
  fetchSpy.mockRestore();
  await pool.end();
});

it("persists a complete deterministic rebuild and exposes its Executive Brain summary", async () => {
  const trackedTables = [
    technologyLifecycle,
    technologyTrends,
    technologyVelocity,
    technologyAdoption,
    technologyOutlook,
    technologyEvolutionRegistry,
    technologyEvolutionSnapshots,
    technologyRecommendationsHistory,
  ];
  const beforeCounts = await Promise.all(trackedTables.map(countRows));
  expect(beforeCounts).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

  await runEvolutionRebuild("convergence_isolated_test");

  const [lifecycles, trends, velocities, adoptions, outlooks, registry, snapshots, recommendations] =
    await Promise.all(trackedTables.map(countRows));
  expect(lifecycles).toBe(55);
  expect(trends).toBe(55);
  expect(velocities).toBe(55);
  expect(adoptions).toBe(55);
  expect(outlooks).toBe(55);
  expect(registry).toBe(55);
  expect(snapshots).toBe(1);
  expect(recommendations).toBeGreaterThan(0);

  const summary = await buildEvolutionSummary();
  expect(summary).toMatchObject({
    totalTechnologies: 55,
    platformEvolutionScore: expect.any(Number),
  });
  expect(summary!.platformEvolutionScore).toBeGreaterThanOrEqual(0);
  expect(summary!.platformEvolutionScore).toBeLessThanOrEqual(1);
  expect(fetchSpy).not.toHaveBeenCalled();
});
