/** Business-process records are authenticated and tenant-scoped. */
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
    { email: `proc_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `proc_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "Victim process business" }).returning({ id: businessesTable.id });
  victimBusinessId = business!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("business process tenant isolation", () => {
  it("requires auth for global process data and scopes process access", async () => {
    expect((await request(app).get("/api/processes/registry")).status).toBe(401);

    const stolenLink = await request(app).post("/api/processes").set(auth(attackerId)).send({
      title: "attacker process", processDomain: "operations", processType: "workflow", businessId: victimBusinessId,
    });
    expect(stolenLink.status).toBe(404);

    const created = await request(app).post("/api/processes").set(auth(victimId)).send({
      title: "victim process", processDomain: "operations", processType: "workflow", businessId: victimBusinessId,
    });
    expect(created.status).toBe(201);
    const processId = created.body.process.processId as string;

    expect((await request(app).get("/api/processes/stages").query({ processId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/processes/dependencies").query({ processId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/processes/metrics").query({ processId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/processes/stages").query({ processId }).set(auth(victimId))).status).toBe(200);
  });
});
