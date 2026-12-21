import { Router, type IRouter } from "express";
import { serialize } from "../lib/serialize";
import { eq, sql } from "drizzle-orm";
import {
  computeCreditAccountsTable,
  computeCreditLedgerEntriesTable,
  computeCreditPurchasesTable,
  computeCreditReservationsTable,
  computeUsageRecordsTable,
  db,
  userCredentialsTable,
  userMemoryTable,
  usersTable,
} from "@workspace/db";
import { getActiveCallerPayload, isAdminRole } from "../lib/auth";
import {
  ListUsersResponse,
  GetUserResponse,
  UpdateUserBody,
  GetUserParams,
  UpdateUserParams,
} from "@workspace/api-zod";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function deleteUnusedComputeCreditAccountTx(tx: Tx, userId: number): Promise<boolean> {
  const [account] = await tx.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1).for("update");
  if (!account) return true;
  const hasAccountState = account.availableMicros !== 0
    || account.reservedMicros !== 0
    || account.consumedMicros !== 0
    || account.lifetimePurchasedMicros !== 0
    || account.lifetimeRefundedMicros !== 0
    || account.lifetimeDisputedMicros !== 0;
  if (hasAccountState) return false;
  const countRows = async (query: Promise<Array<{ count: number }>>): Promise<number> => Number((await query)[0]?.count ?? 0);
  const evidenceCount = await countRows(tx.select({ count: sql<number>`count(*)::int` }).from(computeCreditLedgerEntriesTable).where(eq(computeCreditLedgerEntriesTable.userId, userId)))
    + await countRows(tx.select({ count: sql<number>`count(*)::int` }).from(computeCreditPurchasesTable).where(eq(computeCreditPurchasesTable.userId, userId)))
    + await countRows(tx.select({ count: sql<number>`count(*)::int` }).from(computeCreditReservationsTable).where(eq(computeCreditReservationsTable.userId, userId)))
    + await countRows(tx.select({ count: sql<number>`count(*)::int` }).from(computeUsageRecordsTable).where(eq(computeUsageRecordsTable.userId, userId)));
  if (evidenceCount > 0) return false;
  await tx.delete(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.id, account.id));
  return true;
}


async function pseudonymizeUserWithFinancialEvidenceTx(tx: Tx, userId: number): Promise<boolean> {
  const tombstoneEmail = `deleted-user-${userId}@anonymized.invalid`;
  const [updated] = await tx.update(usersTable).set({
    externalId: null,
    email: tombstoneEmail,
    name: null,
    passwordHash: null,
    active: false,
    membershipStatus: "inactive",
    resetToken: null,
    resetTokenExpiry: null,
    emailVerified: false,
    emailVerifyToken: null,
    emailVerifyExpiry: null,
    socialProofConsent: false,
    notifyRevenue: false,
    notifyMilestone: false,
    notifyBuild: false,
    notifyPlatform: false,
    expoPushToken: null,
    tokenVersion: sql`${usersTable.tokenVersion} + 1`,
    updatedAt: new Date(),
  }).where(eq(usersTable.id, userId)).returning({ id: usersTable.id });
  if (!updated) return false;
  await tx.update(computeCreditAccountsTable).set({
    autoReplenishEnabled: false,
    autoReplenishStripeCustomerId: null,
    autoReplenishPaymentMethodId: null,
  }).where(eq(computeCreditAccountsTable.userId, userId));
  await tx.delete(userCredentialsTable).where(eq(userCredentialsTable.userId, userId));
  await tx.delete(userMemoryTable).where(eq(userMemoryTable.userId, userId));
  return true;
}

const router: IRouter = Router();

// ── GET /api/users ─────────────────────────────────────────────────────────
// Admin-only: returns the full user list.
// Regular users must use GET /api/users/:id with their own id.
router.get("/users", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;
  if (!isAdminRole(caller.role)) {
    res.status(403).json({ error: "Admin privileges required" });
    return;
  }
  const rows = await db.select().from(usersTable).orderBy(usersTable.createdAt);
  res.json(ListUsersResponse.parse(serialize(rows)));
});

// ── GET /api/users/:id ─────────────────────────────────────────────────────
// Requires authentication. A user may only read their own profile; admins may
// read any profile.
router.get("/users/:id", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const params = GetUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  if (!isAdminRole(caller.role) && caller.id !== params.data.id) {
    res.status(403).json({ error: "Forbidden: cannot read another user's profile" });
    return;
  }

  const [row] = await db.select().from(usersTable).where(eq(usersTable.id, params.data.id));
  if (!row) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(GetUserResponse.parse(serialize(row)));
});

// ── PATCH /api/users/me ────────────────────────────────────────────────────
// Convenience endpoint: lets an authenticated user update their own profile
// without knowing their numeric ID. Applies the same privilege restrictions
// as PATCH /api/users/:id for non-admin callers.
router.patch("/users/me", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const parsed = UpdateUserBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const isAdmin = isAdminRole(caller.role);
  const { role: _role, membershipTier: _tier, membershipStatus: _ms, creditsBalance: _cb, active: _active, ...userFields } = parsed.data as Record<string, unknown>;
  const updateData = isAdmin ? (parsed.data as object) : userFields;

  if (Object.keys(updateData).length === 0) {
    res.status(400).json({ error: "No updatable fields provided" });
    return;
  }

  const [row] = await db
    .update(usersTable)
    .set(updateData)
    .where(eq(usersTable.id, caller.id))
    .returning();
  if (!row) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(GetUserResponse.parse(serialize(row)));
});

// ── PATCH /api/users/:id ───────────────────────────────────────────────────
// Requires authentication. A user may only update their own profile; admins
// may update any profile.
//
// Privilege-escalation protection: non-admin callers cannot write to the
// following fields regardless of what they send in the body:
//   role, membershipTier, membershipStatus, creditsBalance, active
//
// Only an admin can change those fields (and only via this route or the
// dedicated /admin/platform-users/:id endpoint).
router.patch("/users/:id", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const params = UpdateUserParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const isAdmin = isAdminRole(caller.role);
  const isSelf = caller.id === params.data.id;

  if (!isAdmin && !isSelf) {
    res.status(403).json({ error: "Forbidden: cannot update another user's profile" });
    return;
  }

  const parsed = UpdateUserBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Strip admin-only fields for non-admin callers.
  // Destructure to produce a clean update object without privileged keys.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { role: _role, membershipTier: _tier, membershipStatus: _ms, creditsBalance: _cb, active: _active, ...userFields } = parsed.data as Record<string, unknown>;
  const updateData = isAdmin ? (parsed.data as object) : userFields;

  if (Object.keys(updateData).length === 0) {
    res.status(400).json({ error: "No updatable fields provided" });
    return;
  }

  const [row] = await db
    .update(usersTable)
    .set(updateData)
    .where(eq(usersTable.id, params.data.id))
    .returning();
  if (!row) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(GetUserResponse.parse(serialize(row)));
});

router.delete("/users/:id", async (req, res): Promise<void> => {
  const caller = await getActiveCallerPayload(req, res);
  if (!caller) return;

  const numericId = parseInt(req.params["id"] ?? "", 10);
  if (isNaN(numericId)) {
    res.status(400).json({ error: "Invalid user id" });
    return;
  }

  const isAdmin = isAdminRole(caller.role);
  const isSelf = caller.id === numericId;

  if (!isAdmin && !isSelf) {
    res.status(403).json({ error: "Forbidden: cannot delete another user's account" });
    return;
  }

  // Prevent deletion of admin accounts by non-super-admins.
  if (!isSelf || isAdmin) {
    const [target] = await db.select().from(usersTable).where(eq(usersTable.id, numericId)).limit(1);
    if (!target) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    if (target.role && isAdminRole(target.role) && caller.role !== "SUPER_ADMIN" && caller.role !== "FOUNDER_ADMIN") {
      res.status(403).json({ error: "Forbidden: cannot delete an admin account" });
      return;
    }
  }

  let computeFinancialEvidenceRetained = false;
  const outcome = await db.transaction(async (tx) => {
    if (!await deleteUnusedComputeCreditAccountTx(tx, numericId)) {
      computeFinancialEvidenceRetained = true;
      return await pseudonymizeUserWithFinancialEvidenceTx(tx, numericId) ? "anonymized" : "missing";
    }
    const [row] = await tx.delete(usersTable).where(eq(usersTable.id, numericId)).returning();
    return row ? "deleted" : "missing";
  });
  if (outcome === "missing") {
    res.status(404).json({ error: "User not found" });
    return;
  }

  req.log.info({ deletedUserId: numericId, callerUserId: caller.id, outcome }, "User account deletion completed");
  res.json({
    success: true,
    outcome,
    message: outcome === "anonymized"
      ? "Account access and personal profile identifiers were removed; immutable financial evidence was retained in pseudonymized form."
      : "Account deleted.",
    immutableFinancialEvidenceRetained: computeFinancialEvidenceRetained,
  });
});

export default router;
