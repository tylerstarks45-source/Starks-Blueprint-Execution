/** NEXUS privacy boundary: immutable compute financial evidence is retained while direct account identifiers are pseudonymized. */
import { describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";

const { stripeSubscriptionCancel } = vi.hoisted(() => ({ stripeSubscriptionCancel: vi.fn() }));
vi.mock("../lib/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/stripe")>()),
  getUncachableStripeClient: async () => ({ subscriptions: { cancel: stripeSubscriptionCancel } }),
}));
import request from "supertest";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  computeCreditAccountsTable,
  db,
  landingPagesTable,
  subscriptionsTable,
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
    await db.insert(landingPagesTable).values({ userId: user!.id, title: "Privacy public page", slug: `privacy-public-${stamp}`, isPublished: true });
    await db.insert(subscriptionsTable).values({ userId: user!.id, stripeCustomerId: "cus_privacy_sub", stripeSubscriptionId: `sub_privacy_${stamp}`, tier: "pro", status: "active" });
    stripeSubscriptionCancel.mockClear();

    const response = await request(app)
      .delete(`/api/users/${user!.id}`)
      .set("Authorization", `Bearer ${tokenFor(user!.id)}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, outcome: "anonymized", immutableFinancialEvidenceRetained: true });

    const [retained] = await db.select().from(usersTable).where(eq(usersTable.id, user!.id));
    expect(retained).toMatchObject({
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
    expect(retained!.email).toMatch(new RegExp(`^deleted-user-${user!.id}-[0-9a-f-]+@anonymized\.invalid$`));

    const [page] = await db.select().from(landingPagesTable).where(eq(landingPagesTable.userId, user!.id));
    expect(page!.isPublished).toBe(false);
    const [subscription] = await db.select().from(subscriptionsTable).where(eq(subscriptionsTable.userId, user!.id));
    expect(subscription).toMatchObject({ status: "inactive", tier: "free" });
    expect(stripeSubscriptionCancel).toHaveBeenCalledWith(`sub_privacy_${stamp}`);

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
  it("blocks deletion instead of stranding usable prepaid compute credits", async () => {
    const stamp = Date.now();
    const [user] = await db.insert(usersTable).values({
      email: `privacy_blocked_${stamp}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning();
    await db.insert(computeCreditAccountsTable).values({ userId: user!.id, availableMicros: 100_000, consumedMicros: 1 });

    const response = await request(app)
      .delete(`/api/users/${user!.id}`)
      .set("Authorization", `Bearer ${tokenFor(user!.id)}`);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "usable_compute_credits_remain", automaticRefundPerformed: false });
    const [retained] = await db.select().from(usersTable).where(eq(usersTable.id, user!.id));
    expect(retained).toMatchObject({ active: true, email: `privacy_blocked_${stamp}@test.internal` });

    await db.delete(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, user!.id));
    await db.delete(usersTable).where(eq(usersTable.id, user!.id));
  });

});
