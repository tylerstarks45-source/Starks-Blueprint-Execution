import { and, eq } from "drizzle-orm";
import { db, businessesTable, businessWorkspaces } from "@workspace/db";

/**
 * Canonical server-side business context contract.
 *
 * A client may propose a businessId, but only this resolver turns it into an
 * authorized execution context. Background jobs persist the resulting business
 * id/user id at enqueue time, so later portfolio selection changes cannot
 * redirect work that was already started for another business.
 */
export const BUSINESS_CONTEXT_CONTRACT_VERSION = "business-context/v1";
export const VERIFIED_PORTFOLIO_CAPACITY = 20;

export interface CanonicalBusinessContext {
  contractVersion: typeof BUSINESS_CONTEXT_CONTRACT_VERSION;
  userId: number;
  ownerUserId: number;
  businessId: number;
  businessName: string;
  businessType: string;
  typeKey: string | null;
  businessStatus: string;
  clientWorkspaceId: number | null;
  systemInstanceId: number | null;
  workspaceId: number | null;
  standaloneProject: false;
  scopePath: ["account", "empire_portfolio", "selected_business", "business_workspace"];
}

export interface FrozenBusinessContext {
  contractVersion: typeof BUSINESS_CONTEXT_CONTRACT_VERSION;
  userId: number;
  businessId: number;
  clientWorkspaceId: number | null;
  systemInstanceId: number | null;
  workspaceId: number | null;
  capturedAt: string;
}

export class BusinessContextError extends Error {
  constructor(message: string, readonly statusCode: 404 | 409 = 404) {
    super(message);
    this.name = "BusinessContextError";
  }
}

export function positiveInteger(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Resolves an owned business and, optionally, an owned workspace that belongs to it. */
export async function resolveBusinessContext(input: {
  userId: number;
  businessId: number;
  workspaceId?: number | null;
}): Promise<CanonicalBusinessContext | null> {
  if (!Number.isInteger(input.businessId) || input.businessId <= 0) return null;
  const [business] = await db.select({
    id: businessesTable.id,
    ownerId: businessesTable.ownerId,
    name: businessesTable.name,
    businessType: businessesTable.businessType,
    typeKey: businessesTable.typeKey,
    status: businessesTable.status,
    clientWorkspaceId: businessesTable.clientWorkspaceId,
    systemInstanceId: businessesTable.systemInstanceId,
  }).from(businessesTable)
    .where(and(eq(businessesTable.id, input.businessId), eq(businessesTable.ownerId, input.userId)))
    .limit(1);
  if (!business) return null;

  let workspaceId: number | null = null;
  if (input.workspaceId != null) {
    const [workspace] = await db.select({ id: businessWorkspaces.id, businessId: businessWorkspaces.businessId })
      .from(businessWorkspaces)
      .where(and(eq(businessWorkspaces.id, input.workspaceId), eq(businessWorkspaces.userId, input.userId)))
      .limit(1);
    if (!workspace || workspace.businessId !== business.id) return null;
    workspaceId = workspace.id;
  }

  return {
    contractVersion: BUSINESS_CONTEXT_CONTRACT_VERSION,
    userId: input.userId,
    ownerUserId: business.ownerId,
    businessId: business.id,
    businessName: business.name,
    businessType: business.businessType,
    typeKey: business.typeKey,
    businessStatus: business.status,
    clientWorkspaceId: business.clientWorkspaceId,
    systemInstanceId: business.systemInstanceId,
    workspaceId,
    standaloneProject: false,
    scopePath: ["account", "empire_portfolio", "selected_business", "business_workspace"],
  };
}

export async function requireBusinessContext(input: {
  userId: number;
  businessId: number;
  workspaceId?: number | null;
}): Promise<CanonicalBusinessContext> {
  const context = await resolveBusinessContext(input);
  if (!context) throw new BusinessContextError("Business not found");
  return context;
}

/** Small immutable snapshot safe to carry in job payloads, events and conversation state. */
export function freezeBusinessContext(context: CanonicalBusinessContext): FrozenBusinessContext {
  return {
    contractVersion: BUSINESS_CONTEXT_CONTRACT_VERSION,
    userId: context.userId,
    businessId: context.businessId,
    clientWorkspaceId: context.clientWorkspaceId,
    systemInstanceId: context.systemInstanceId,
    workspaceId: context.workspaceId,
    capturedAt: new Date().toISOString(),
  };
}

/** Parses the optional context embedded in server-owned conversation/session state. */
export function storedBusinessId(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as { businessId?: unknown };
  return positiveInteger(row.businessId);
}
