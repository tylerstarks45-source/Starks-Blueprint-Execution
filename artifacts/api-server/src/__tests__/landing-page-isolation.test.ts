/** Landing pages cannot be linked to another tenant's system instance. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, systemInstancesTable } from "@workspace/db";

let victimId: number;
let attackerId: number;
let victimSystemId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `lp_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `lp_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [system] = await db.insert(systemInstancesTable).values({ userId: victimId, name: "Victim landing system" }).returning({ id: systemInstancesTable.id });
  victimSystemId = system!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("landing page tenant isolation", () => {
  it("rejects cross-tenant system links and preserves owner creation", async () => {
    const stolen = await request(app).post("/api/landing-pages").set(auth(attackerId))
      .send({ title: "attacker page", systemInstanceId: victimSystemId });
    expect(stolen.status).toBe(404);

    const owned = await request(app).post("/api/landing-pages").set(auth(victimId))
      .send({ title: "victim page", systemInstanceId: victimSystemId });
    expect(owned.status).toBe(201);
    expect(owned.body.systemInstanceId).toBe(victimSystemId);
  });
});
