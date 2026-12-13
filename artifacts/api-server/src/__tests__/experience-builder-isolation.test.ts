/** Business Experience Builder records are authenticated and tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, businessesTable } from "@workspace/db";

let victimId: number;
let attackerId: number;
let victimBusinessId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `exp_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `exp_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "Victim experience business" }).returning({ id: businessesTable.id });
  victimBusinessId = business!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("business experience builder tenant isolation", () => {
  it("requires auth for global data and scopes experience access", async () => {
    expect((await request(app).get("/api/experiences/registry")).status).toBe(401);

    const stolenLink = await request(app).post("/api/experiences").set(auth(attackerId)).send({
      title: "attacker experience", experienceType: "business_website", slug: `stolen-${Date.now()}`, businessId: victimBusinessId,
    });
    expect(stolenLink.status).toBe(404);

    const created = await request(app).post("/api/experiences").set(auth(victimId)).send({
      title: "victim experience", experienceType: "business_website", slug: `victim-${Date.now()}`, businessId: victimBusinessId,
    });
    expect(created.status).toBe(201);
    const experienceId = created.body.experienceId as string;

    const all = await request(app).get("/api/experiences?all=true").set(auth(attackerId));
    expect(all.status).toBe(200);
    expect(JSON.stringify(all.body)).not.toContain(experienceId);

    expect((await request(app).get("/api/experiences/pages").query({ experienceId })).status).toBe(401);
    expect((await request(app).get("/api/experiences/pages").query({ experienceId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/experiences/navigation").query({ experienceId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/experiences/seo").query({ experienceId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/experiences/pages").query({ experienceId }).set(auth(victimId))).status).toBe(200);
  });
});
