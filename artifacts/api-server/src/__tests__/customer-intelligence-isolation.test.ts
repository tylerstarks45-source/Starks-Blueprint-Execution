/** Customer intelligence records are authenticated and tenant-scoped. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, customerRelationships } from "@workspace/db";
import { buildUCIESummary } from "../lib/unified-customer-intelligence/ucie-orchestrator";

let victimId: number;
let attackerId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `cust_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `cust_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("customer intelligence tenant isolation", () => {
  it("requires auth for registry and hides another tenant's customer lifecycle", async () => {
    expect((await request(app).get("/api/customers/registry")).status).toBe(401);

    const created = await request(app).post("/api/customers/profiles").set(auth(victimId)).send({ entityType: "individual", firstName: "Victim" });
    expect(created.status).toBe(201);
    const customerId = created.body.profile.customerId as string;

    expect((await request(app).get("/api/customers/lifecycle").query({ customerId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/customers/engagement").query({ customerId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/customers/relationships").query({ customerId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/customers/quality").query({ customerId }).set(auth(attackerId))).status).toBe(404);
    expect((await request(app).get("/api/customers/lifecycle").query({ customerId }).set(auth(victimId))).status).toBe(200);
    expect((await request(app).get("/api/customers/quality").query({ customerId }).set(auth(victimId))).status).toBe(200);

    const victimOrg = await request(app).post("/api/customers/organizations").set(auth(victimId)).send({ orgType: "company", name: "Victim Org" });
    expect(victimOrg.status).toBe(201);
    const victimSummary = await buildUCIESummary(victimId);
    expect(victimSummary.totalOrganizations).toBe(1);
    const attackerSummary = await buildUCIESummary(attackerId);
    expect(attackerSummary.totalOrganizations).toBe(0);
  });

  it("does not traverse cross-tenant customer relationships", async () => {
    const victimCustomer = await request(app).post("/api/customers/profiles").set(auth(victimId)).send({ entityType: "individual", firstName: "Victim Root" });
    const attackerCustomer = await request(app).post("/api/customers/profiles").set(auth(attackerId)).send({ entityType: "individual", firstName: "Attacker Root" });
    expect(victimCustomer.status).toBe(201);
    expect(attackerCustomer.status).toBe(201);
    const victimCustomerId = victimCustomer.body.profile.customerId as string;
    const attackerCustomerId = attackerCustomer.body.profile.customerId as string;

    await db.insert(customerRelationships).values({
      relationshipId: `rel_cross_${Date.now()}`,
      sourceId: attackerCustomerId,
      sourceType: "customer",
      targetId: victimCustomerId,
      targetType: "customer",
      relationshipType: "contact",
    });

    const graph = await request(app).get("/api/customers/relationships").query({ customerId: attackerCustomerId }).set(auth(attackerId));
    expect(graph.status).toBe(200);
    expect(graph.body.nodes.map((node: { id: string }) => node.id)).toEqual([attackerCustomerId]);
    expect(graph.body.edges).toEqual([]);
  });
});
