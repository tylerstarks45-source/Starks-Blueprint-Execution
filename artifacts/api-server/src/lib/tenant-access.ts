import { resolveBusinessContext } from "./business-context";

export async function userOwnsBusiness(userId: number, businessId: number): Promise<boolean> {
  return (await resolveBusinessContext({ userId, businessId })) !== null;
}

/** Rows created before user ownership was added fall back to the owning business tenant. */
export async function tenantRecordVisible(
  record: { userId: number | null; businessId: number },
  userId: number,
): Promise<boolean> {
  if (record.userId != null) return record.userId === userId;
  return userOwnsBusiness(userId, record.businessId);
}
