import { and, eq } from "drizzle-orm";
import { db, businessesTable } from "@workspace/db";

export async function userOwnsBusiness(userId: number, businessId: number): Promise<boolean> {
  const [row] = await db.select({ id: businessesTable.id }).from(businessesTable)
    .where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId))).limit(1);
  return !!row;
}

/** Rows created before user ownership was added fall back to the owning business tenant. */
export async function tenantRecordVisible(
  record: { userId: number | null; businessId: number },
  userId: number,
): Promise<boolean> {
  if (record.userId != null) return record.userId === userId;
  return userOwnsBusiness(userId, record.businessId);
}
