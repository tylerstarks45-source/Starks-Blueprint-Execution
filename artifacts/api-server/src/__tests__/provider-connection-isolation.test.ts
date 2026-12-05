/** External capability connections cannot be linked to another tenant's business. */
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
    { email: `provider_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `provider_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "Victim provider business" }).returning({ id: businessesTable.id });
  victimBusinessId = business!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("provider connection tenant isolation", () => {
  it("rejects connections linked to another tenant's business", async () => {
    const stolen = await request(app).post("/api/capabilities/connections").set(auth(attackerId)).send({
      providerId: "test-provider", businessId: victimBusinessId,
    });
    expect(stolen.status).toBe(404);

    const owned = await request(app).post("/api/capabilities/connections").set(auth(victimId)).send({
      providerId: "test-provider", businessId: victimBusinessId,
    });
    expect(owned.status).toBe(200);
    expect(owned.body.connection.businessId).toBe(victimBusinessId);
  });
});
