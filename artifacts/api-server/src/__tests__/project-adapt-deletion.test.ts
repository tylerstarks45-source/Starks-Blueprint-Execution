/** Project ADAPT immutable-evidence account and business deletion behavior. */
import { describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import { assertCanSpendAi, hasCredits } from "../lib/credits";
import { adaptFinancialEntries, adaptLearningEvents, businessesTable, computeCreditLedgerEntriesTable, computeCreditReservationsTable, db, usersTable } from "@workspace/db";

const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });

async function createUser(label: string) {
  const [user] = await db.insert(usersTable).values({
    email: `adapt_delete_${label}_${Date.now()}_${Math.floor(Math.random() * 100000)}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 10,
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
    const portfolio = await request(app).get("/api/businesses").set(as(owner.id));
    expect(portfolio.status).toBe(200);
    expect(portfolio.body.some((row: any) => row.id === business!.id)).toBe(false);
    const withArchived = await request(app).get("/api/businesses?includeArchived=true").set(as(owner.id));
    expect(withArchived.status).toBe(200);
    expect(withArchived.body.some((row: any) => row.id === business!.id)).toBe(true);
  });

  it("archives a business instead of hard-deleting immutable compute-credit evidence", async () => {
    const owner = await createUser("compute_business");
    const [business] = await db.insert(businessesTable).values({ ownerId: owner.id, name: "Compute deletion evidence business", businessType: "ecommerce" }).returning();
    const stamp = Date.now();
    await db.insert(computeCreditReservationsTable).values({
      reservationId: `ccr_delete_boundary_${stamp}`,
      userId: owner.id,
      businessId: business!.id,
      providerId: "e2b",
      status: "settled",
      amountMicros: 1,
      consumedMicros: 1,
      expiresAt: new Date(Date.now() + 60_000),
      idempotencyKey: `compute-delete-boundary-${stamp}`,
      metadata: { deletionBoundaryTest: true },
    });

    const deleted = await request(app).delete(`/api/businesses/${business!.id}`).set(as(owner.id));
    expect(deleted.status).toBe(200);
    expect(deleted.body.outcome).toBe("archived");
    const [retained] = await db.select().from(businessesTable).where(eq(businessesTable.id, business!.id)).limit(1);
    expect(retained?.status).toBe("archived");
  });

  it("pseudonymizes a user who is immutable actor evidence on another user's compute ledger", async () => {
    const actor = await createUser("ledger_actor");
    const principal = await createUser("ledger_principal");
    const stamp = Date.now();
    await db.insert(computeCreditLedgerEntriesTable).values({
      entryId: `ccle_actor_delete_boundary_${stamp}`,
      userId: principal.id,
      actorUserId: actor.id,
      actorType: "user",
      entryType: "manual_adjustment",
      amountMicros: 1,
      availableDeltaMicros: 0,
      reservedDeltaMicros: 0,
      consumedDeltaMicros: 0,
      availableAfterMicros: 0,
      reservedAfterMicros: 0,
      consumedAfterMicros: 0,
      idempotencyKey: `actor-delete-boundary-${stamp}`,
      reason: "deletion boundary regression fixture",
      metadata: { deletionBoundaryTest: true },
    });

    const deleted = await request(app).delete(`/api/users/${actor.id}`).set(as(actor.id));
    expect(deleted.status).toBe(200);
    expect(deleted.body.outcome).toBe("anonymized");
    const [retained] = await db.select().from(usersTable).where(eq(usersTable.id, actor.id)).limit(1);
    expect(retained?.active).toBe(false);
    expect(retained?.email).toContain("@anonymized.invalid");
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

    expect(await hasCredits(owner.id)).toBe(true);
    const deleted = await request(app).delete(`/api/users/${owner.id}`).set(as(owner.id));
    expect(deleted.status).toBe(200);
    expect(deleted.body.outcome).toBe("anonymized");
    expect(deleted.body.immutableFinancialEvidenceRetained).toBe(true);
    const [retained] = await db.select().from(usersTable).where(eq(usersTable.id, owner.id)).limit(1);
    expect(retained?.active).toBe(false);
    expect(retained?.email).toContain("@anonymized.invalid");
    expect(retained?.email).not.toBe(owner.email);
    expect(await hasCredits(owner.id)).toBe(false);
    await expect(assertCanSpendAi(owner.id)).rejects.toMatchObject({ code: "out_of_credits" });
  });
});
