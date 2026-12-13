/** Commerce write endpoints cannot attach records to another tenant's business. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { inArray } from "drizzle-orm";
import app from "../app";
import { db, usersTable, businessesTable } from "@workspace/db";
import { buildURCMPSummary } from "../lib/unified-revenue-commerce/urcmp-orchestrator";

let victimId: number;
let attackerId: number;
let victimBusinessId: number;
const auth = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `commerce_victim_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `commerce_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  victimId = users[0]!.id;
  attackerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: victimId, name: "Victim commerce business" }).returning({ id: businessesTable.id });
  victimBusinessId = business!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [victimId, attackerId]));
});

describe("commerce tenant isolation", () => {
  it("rejects commerce writes linked to another tenant's business", async () => {
    const stolen = await request(app).post("/api/commerce/products").set(auth(attackerId)).send({
      title: "attacker product", productType: "digital", businessId: victimBusinessId,
    });
    expect(stolen.status).toBe(404);

    const victimCatalog = await request(app).post("/api/commerce/catalogs").set(auth(victimId)).send({
      title: "victim catalog", businessId: victimBusinessId,
    });
    expect(victimCatalog.status).toBe(200);

    const owned = await request(app).post("/api/commerce/products").set(auth(victimId)).send({
      title: "victim product", productType: "digital", businessId: victimBusinessId,
    });
    expect(owned.status).toBe(200);
    expect(owned.body.product.businessId).toBe(victimBusinessId);

    const attackerSummary = await buildURCMPSummary(attackerId);
    expect(attackerSummary.totalProducts).toBe(0);
    expect(attackerSummary.catalogHealthScore).toBe(0);
  });
});
