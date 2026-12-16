/** Runtime job retry ownership: one tenant cannot requeue another tenant's failed job. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq, inArray, sql } from "drizzle-orm";
import app from "../app";
import { db, usersTable, systemInstancesTable, runtimeJobsTable } from "@workspace/db";

let victimId: number;
let attackerId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `job_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `job_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("runtime job retry isolation", () => {
  it("rejects another tenant and preserves the owner's retry behavior", async () => {
    const [system] = await db.insert(systemInstancesTable).values({ userId: victimId, name: "Retry fixture" }).returning({ id: systemInstancesTable.id });
    const stamp = Date.now();
    const jobId = `retry_fixture_${stamp}`;
    const ownerEmail = `owner-${stamp}@example.com`;
    await db.insert(runtimeJobsTable).values({
      jobId,
      systemInstanceId: system!.id,
      jobType: "send_email",
      status: "failed",
      priority: 7,
      payload: { to: ownerEmail },
      attempt: 2,
      maxAttempts: 2,
      error: "fixture failure",
    });

    const stolen = await request(app).post(`/api/runtime/jobs/${jobId}/retry`).set(auth(attackerId));
    expect(stolen.status).toBe(403);
    expect(await db.select().from(runtimeJobsTable).where(sql`${runtimeJobsTable.payload}->>'to' = ${ownerEmail}`)).toHaveLength(1);

    const owned = await request(app).post(`/api/runtime/jobs/${jobId}/retry`).set(auth(victimId));
    expect(owned.status).toBe(200);
    expect(owned.body.newJobId).toBeTruthy();
    const [copy] = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, owned.body.newJobId));
    expect(copy).toMatchObject({ systemInstanceId: system!.id, status: "queued", priority: 7 });
  });
});
