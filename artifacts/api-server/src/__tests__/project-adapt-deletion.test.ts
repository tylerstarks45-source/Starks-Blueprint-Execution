/** Project ADAPT immutable-evidence account and business deletion behavior. */
import { describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import { adaptFinancialEntries, adaptLearningEvents, businessesTable, db, usersTable } from "@workspace/db";

const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

async function createUser(label: string) {
  const [user] = await db.insert(usersTable).values({
    email: `adapt_delete_${label}_${Date.now()}_${Math.floor(Math.random() * 100000)}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning();
  return user!;
}

describe("Project ADAPT immutable evidence deletion boundaries", () => {
  it("archives a business instead of hard-deleting immutable ADAPT financial evidence", async () => {
    const owner = await createUser("business");
    const [business] = await db.insert(businessesTable).values({ ownerId: owner.id, name: "ADAPT deletion evidence business", businessType: "ecommerce" }).returning();
    const stamp = Date.now();
    await db.insert(adaptFinancialEntries).values({
      financialEntryId: `afe_delete_boundary_${stamp}`,
      userId: owner.id,
      businessId: business!.id,
      entryType: "expense",
      direction: "debit",
      amountMicros: 1,
      currency: "USD",
      externalReference: "delete-boundary-test",
      idempotencyKey: `adapt-delete-boundary-${stamp}`,
      evidence: { deletionBoundaryTest: true },
    });

    const deleted = await request(app).delete(`/api/businesses/${business!.id}`).set(as(owner.id));
    expect(deleted.status).toBe(200);
    expect(deleted.body.outcome).toBe("archived");
    expect(deleted.body.immutableFinancialEvidenceRetained).toBe(true);
    const [retained] = await db.select().from(businessesTable).where(eq(businessesTable.id, business!.id)).limit(1);
    expect(retained?.status).toBe("archived");
  });

  it("pseudonymizes a user instead of hard-deleting immutable ADAPT learning evidence", async () => {
    const owner = await createUser("user");
    const stamp = Date.now();
    await db.insert(adaptLearningEvents).values({
      learningEventId: `ale_delete_boundary_${stamp}`,
      userId: owner.id,
      eventType: "success",
      severity: "info",
      summary: "Deletion boundary immutable learning fixture",
      details: { deletionBoundaryTest: true },
    });

    const deleted = await request(app).delete(`/api/users/${owner.id}`).set(as(owner.id));
    expect(deleted.status).toBe(200);
    expect(deleted.body.outcome).toBe("anonymized");
    expect(deleted.body.immutableFinancialEvidenceRetained).toBe(true);
    const [retained] = await db.select().from(usersTable).where(eq(usersTable.id, owner.id)).limit(1);
    expect(retained?.active).toBe(false);
    expect(retained?.email).toContain("@anonymized.invalid");
    expect(retained?.email).not.toBe(owner.email);
  });
});
