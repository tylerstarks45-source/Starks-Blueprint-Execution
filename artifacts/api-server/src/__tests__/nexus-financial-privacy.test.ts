/** NEXUS privacy boundary: immutable compute financial evidence is retained while direct account identifiers are pseudonymized. */
import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  computeCreditAccountsTable,
  db,
  userCredentialsTable,
  userMemoryTable,
  usersTable,
} from "@workspace/db";

const tokenFor = (id: number) => jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!);

describe("NEXUS financial privacy pseudonymization", () => {
  it("anonymizes account identity and revokes access while preserving immutable compute financial evidence", async () => {
    const stamp = Date.now();
    const originalEmail = `privacy_${stamp}@test.internal`;
    const [user] = await db.insert(usersTable).values({
      email: originalEmail,
      name: "Privacy Test User",
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning();
    await db.insert(computeCreditAccountsTable).values({
      userId: user!.id,
      consumedMicros: 1,
      autoReplenishEnabled: true,
      autoReplenishStripeCustomerId: "cus_privacy_test",
      autoReplenishPaymentMethodId: "pm_privacy_test",
    });
    await db.insert(userCredentialsTable).values({ userId: user!.id, credentialKey: "privacy_test", encryptedValue: "encrypted" });
    await db.insert(userMemoryTable).values({ userId: user!.id, memoryKey: "private fact", memoryValue: "must be removed" });

    const response = await request(app)
      .delete(`/api/users/${user!.id}`)
      .set("Authorization", `Bearer ${tokenFor(user!.id)}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, outcome: "anonymized", immutableFinancialEvidenceRetained: true });

    const [retained] = await db.select().from(usersTable).where(eq(usersTable.id, user!.id));
    expect(retained).toMatchObject({
      email: `deleted-user-${user!.id}@anonymized.invalid`,
      externalId: null,
      name: null,
      passwordHash: null,
      active: false,
      membershipStatus: "inactive",
      emailVerified: false,
      expoPushToken: null,
    });
    expect(retained!.tokenVersion).toBeGreaterThan(1);
    expect(retained!.email).not.toBe(originalEmail);

    const [account] = await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, user!.id));
    expect(account).toMatchObject({
      consumedMicros: 1,
      autoReplenishEnabled: false,
      autoReplenishStripeCustomerId: null,
      autoReplenishPaymentMethodId: null,
    });
    expect(await db.select().from(userCredentialsTable).where(eq(userCredentialsTable.userId, user!.id))).toEqual([]);
    expect(await db.select().from(userMemoryTable).where(eq(userMemoryTable.userId, user!.id))).toEqual([]);

    const oldTokenReplay = await request(app)
      .get(`/api/users/${user!.id}`)
      .set("Authorization", `Bearer ${tokenFor(user!.id)}`);
    expect(oldTokenReplay.status).toBe(403);

    await db.delete(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, user!.id));
    await db.delete(usersTable).where(eq(usersTable.id, user!.id));
  });
});
