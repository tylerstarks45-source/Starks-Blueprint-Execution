import { afterAll, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, pool, missionLockPool, usersTable, ashMissionsTable } from "@workspace/db";
import { runMissionOnce } from "../lib/ash-missions/runner";

const model = vi.hoisted(() => vi.fn());
vi.mock("../lib/openrouter", () => ({ complete: model }));

// Configure before the first query so no pre-existing idle connections can hide starvation.
pool.options.max = 1;
let userId: number;
afterAll(async () => {
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
  await Promise.all([pool.end(), missionLockPool.end()]);
});

it("finishes overlapping missions while reserving the single application connection for queries", async () => {
  const [owner] = await db.insert(usersTable).values({ email: `capacity_${Date.now()}@test.internal` }).returning();
  userId = owner!.id;
  const missions = await db.insert(ashMissionsTable).values(Array.from({ length: 3 }, (_, index) => ({
    userId, goal: `Plan concurrent venture ${index}`, status: "planning", leaseUntil: new Date(Date.now() + 60_000),
  }))).returning();
  let entered = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  model.mockImplementation(async () => {
    entered++;
    if (entered === missions.length) release();
    await barrier;
    return { content: '{"steps":["Research demand"]}', model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  });
  try {
    await Promise.all(missions.map(runMissionOnce));
    expect(entered).toBe(3);
    expect(pool.totalCount).toBe(1);
    const saved = await db.select().from(ashMissionsTable).where(inArray(ashMissionsTable.id, missions.map(m => m.id)));
    expect(saved.every(m => m.status === "running" && m.leaseUntil === null)).toBe(true);
  } finally {
    release();
  }
});
