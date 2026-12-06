/** Admin operational routes must enforce admin auth inline and complete for authorized admins. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable } from "@workspace/db";

let adminId: number;
let userId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `admin_route_${stamp}@test.internal`, role: "SUPER_ADMIN", membershipStatus: "active", membershipTier: "starter" },
    { email: `user_route_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  adminId = users[0]!.id;
  userId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [adminId, userId]));
});

describe("admin operational routes", () => {
  it("complete for admins and reject ordinary users", async () => {
    expect((await request(app).get("/api/admin/platform-config").set(auth(adminId))).status).toBe(200);
    expect((await request(app).patch("/api/admin/platform-config").set(auth(adminId)).send({ monthlyInfraCents: 0 })).status).toBe(200);
    expect((await request(app).get("/api/admin/marketplace-stats").set(auth(adminId))).status).toBe(200);
    expect((await request(app).post("/api/admin/push-platform-update").set(auth(adminId)).send({ title: "Test", body: "Test body" })).status).toBe(200);
    expect((await request(app).get("/api/adapter-framework/adapters").set(auth(adminId))).status).toBe(200);

    expect((await request(app).get("/api/admin/platform-config").set(auth(userId))).status).toBe(403);
    expect((await request(app).get("/api/admin/marketplace-stats").set(auth(userId))).status).toBe(403);
    expect((await request(app).get("/api/adapter-framework/adapters").set(auth(userId))).status).toBe(403);
  });
});
