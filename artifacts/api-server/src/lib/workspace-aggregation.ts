// Phase 6 workspace aggregation. This composes the existing venture, mission,
// UWPS project/asset, Empire asset and finance records into scope-correct read
// models instead of creating a competing workspace service.
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  db,
  ashMissionsTable,
  businessesTable,
  businessExpensesTable,
  businessProjects,
  businessWorkspaces,
  canonicalAssets,
  clientWorkspacesTable,
  projectActivity,
  projectAssets,
  revenueStreams,
} from "@workspace/db";
import { getEmpireOverview } from "./empire/overview";
import { getVenture } from "./ventures";
import { buildUWPSSummary } from "./unified-workspace/uwps-orchestrator";

async function ownedBusiness(userId: number, businessId: number) {
  const [row] = await db.select().from(businessesTable)
    .where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId))).limit(1);
  return row ?? null;
}

/** Business-scoped aggregate used by the workspace API. */
export async function getBusinessWorkspaceAggregate(userId: number, businessId: number) {
  const business = await ownedBusiness(userId, businessId);
  if (!business) return null;
  const venture = await getVenture(userId, businessId);
  if (!venture) return null;
  const [projects, uwpsAssets, empireAssets, streams, expenses, activity] = await Promise.all([
    db.select().from(businessProjects).where(and(eq(businessProjects.userId, userId), eq(businessProjects.businessId, businessId))).orderBy(desc(businessProjects.updatedAt)).limit(100),
    db.select().from(projectAssets).where(and(eq(projectAssets.userId, userId), eq(projectAssets.businessId, businessId))).orderBy(desc(projectAssets.updatedAt)).limit(200),
    db.select().from(canonicalAssets).where(and(eq(canonicalAssets.userId, userId), eq(canonicalAssets.businessId, businessId))).orderBy(desc(canonicalAssets.updatedAt)).limit(200),
    db.select().from(revenueStreams).where(and(eq(revenueStreams.userId, userId), eq(revenueStreams.businessId, businessId))).orderBy(desc(revenueStreams.createdAt)).limit(100),
    db.select().from(businessExpensesTable).where(and(eq(businessExpensesTable.userId, userId), eq(businessExpensesTable.businessId, businessId))).orderBy(desc(businessExpensesTable.occurredAt)).limit(100),
    db.select().from(projectActivity).where(and(eq(projectActivity.userId, userId), eq(projectActivity.businessId, businessId))).orderBy(desc(projectActivity.createdAt)).limit(50),
  ]);
  return {
    scope: { type: "business" as const, id: businessId, clientWorkspaceId: business.clientWorkspaceId },
    business,
    venture,
    projects,
    assets: { projects: uwpsAssets, canonical: empireAssets },
    finances: { ledger: venture.ledger, streams, expenses },
    missions: venture.missions,
    activity,
  };
}

/** Client-workspace aggregate. Only businesses explicitly assigned to the workspace are included. */
export async function getClientWorkspaceAggregate(userId: number, clientWorkspaceId: number) {
  const [workspace] = await db.select().from(clientWorkspacesTable)
    .where(and(eq(clientWorkspacesTable.id, clientWorkspaceId), eq(clientWorkspacesTable.agencyUserId, userId))).limit(1);
  if (!workspace) return null;
  const businesses = await db.select().from(businessesTable)
    .where(and(eq(businessesTable.ownerId, userId), eq(businessesTable.clientWorkspaceId, clientWorkspaceId)))
    .orderBy(desc(businessesTable.createdAt)).limit(100);
  const aggregates = await Promise.all(businesses.map((business) => getBusinessWorkspaceAggregate(userId, business.id)));
  const rows = aggregates.filter((row): row is NonNullable<typeof row> => row != null);
  return {
    scope: { type: "client_workspace" as const, id: clientWorkspaceId },
    workspace,
    businesses: rows,
    totals: {
      businesses: rows.length,
      missions: rows.reduce((sum, row) => sum + row.missions.length, 0),
      projectAssets: rows.reduce((sum, row) => sum + row.assets.projects.length, 0),
      canonicalAssets: rows.reduce((sum, row) => sum + row.assets.canonical.length, 0),
      streams: rows.reduce((sum, row) => sum + row.finances.streams.length, 0),
      expenses: rows.reduce((sum, row) => sum + row.finances.expenses.length, 0),
    },
  };
}

/** Account portfolio across businesses, including legacy unassigned assets. */
export async function getWorkspacePortfolio(userId: number) {
  const [empire, uwps, legacyAssets, workspaceRows, missionRows] = await Promise.all([
    getEmpireOverview(userId),
    buildUWPSSummary(userId),
    db.select().from(canonicalAssets).where(and(eq(canonicalAssets.userId, userId), isNull(canonicalAssets.businessId))).orderBy(desc(canonicalAssets.updatedAt)).limit(100),
    db.select({ businessId: businessWorkspaces.businessId, count: sql<number>`count(*)::int` }).from(businessWorkspaces).where(eq(businessWorkspaces.userId, userId)).groupBy(businessWorkspaces.businessId),
    db.select({ businessId: ashMissionsTable.businessId, count: sql<number>`count(*)::int` }).from(ashMissionsTable).where(eq(ashMissionsTable.userId, userId)).groupBy(ashMissionsTable.businessId),
  ]);
  return {
    empire,
    workspace: uwps,
    legacyAssets,
    workspaceCounts: Object.fromEntries(workspaceRows.map((row) => [String(row.businessId ?? "account"), Number(row.count)])),
    missionCounts: Object.fromEntries(missionRows.map((row) => [String(row.businessId ?? "account"), Number(row.count)])),
  };
}
