// Phase 6 migration support for pre-scope-enforcement project assets.
// Backfills nullable/mismatched asset scope from the owning project and keeps an
// append-only owner-scoped activity receipt so the migration can be rolled back
// without deleting or duplicating rows.
import { and, eq, inArray } from "drizzle-orm";
import { db, businessProjects, businessWorkspaces, projectActivity, projectAssets } from "@workspace/db";

type ScopeRow = {
  id: number;
  projectId: number;
  businessId: number | null;
  workspaceId: number | null;
  targetBusinessId: number | null;
  targetWorkspaceId: number | null;
};

function effectiveProjectScope(project: typeof businessProjects.$inferSelect, workspaces: Array<typeof businessWorkspaces.$inferSelect>) {
  const workspace = project.workspaceId == null ? null : workspaces.find((row) => row.id === project.workspaceId) ?? null;
  const workspaceCompatible = project.businessId == null || workspace?.businessId == null || workspace.businessId === project.businessId;
  return {
    businessId: project.businessId ?? workspace?.businessId ?? null,
    workspaceId: workspaceCompatible ? project.workspaceId ?? null : null,
  };
}

function scopeRows(assets: Array<typeof projectAssets.$inferSelect>, projects: Array<typeof businessProjects.$inferSelect>, workspaces: Array<typeof businessWorkspaces.$inferSelect>): ScopeRow[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  return assets.flatMap((asset) => {
    const project = byId.get(asset.projectId);
    if (!project) return [];
    const scope = effectiveProjectScope(project, workspaces);
    // Legacy rows are inconsistent about whether the project or asset carried
    // scope. Backfill missing values and correct authoritative mismatches, but
    // never erase an existing non-null attribution when the project itself is
    // still unscoped.
    const targetBusinessId = scope.businessId ?? asset.businessId ?? null;
    let targetWorkspaceId: number | null;
    if (scope.workspaceId != null) {
      targetWorkspaceId = scope.workspaceId;
    } else if (scope.businessId != null && asset.workspaceId != null) {
      const assetWorkspace = workspaces.find((workspace) => workspace.id === asset.workspaceId) ?? null;
      targetWorkspaceId = assetWorkspace?.businessId === scope.businessId ? asset.workspaceId : null;
    } else {
      targetWorkspaceId = asset.workspaceId ?? null;
    }
    if ((asset.businessId ?? null) === targetBusinessId && (asset.workspaceId ?? null) === targetWorkspaceId) return [];
    return [{
      id: asset.id,
      projectId: asset.projectId,
      businessId: asset.businessId ?? null,
      workspaceId: asset.workspaceId ?? null,
      targetBusinessId,
      targetWorkspaceId,
    }];
  });
}

export async function migrateLegacyProjectAssetScopes(userId: number, businessId?: number): Promise<{ migrationId: number; migratedCount: number; rows: ScopeRow[] }> {
  const allProjects = await db.select().from(businessProjects).where(eq(businessProjects.userId, userId));
  const workspaces = await db.select().from(businessWorkspaces).where(eq(businessWorkspaces.userId, userId));
  const projects = allProjects.filter((project) => businessId == null || effectiveProjectScope(project, workspaces).businessId === businessId);
  const projectIds = projects.map((project) => project.id);
  const assets = projectIds.length === 0 ? [] : await db.select().from(projectAssets).where(and(eq(projectAssets.userId, userId), inArray(projectAssets.projectId, projectIds)));
  const rows = scopeRows(assets, projects, workspaces);
  if (rows.length === 0) return { migrationId: 0, migratedCount: 0, rows: [] };

  const activity = await db.transaction(async (tx) => {
    for (const row of rows) {
      await tx.update(projectAssets).set({
        businessId: row.targetBusinessId,
        workspaceId: row.targetWorkspaceId,
        updatedAt: new Date(),
      }).where(and(eq(projectAssets.id, row.id), eq(projectAssets.userId, userId)));
    }
    const [receipt] = await tx.insert(projectActivity).values({
      userId,
      businessId: businessId ?? null,
      activityType: "asset_scope_migration",
      actor: "user",
      summary: `Migrated ${rows.length} legacy project asset scope${rows.length === 1 ? "" : "s"}`,
      details: { migrationVersion: 1, direction: "migrate", rowCount: rows.length, rows },
    }).returning({ id: projectActivity.id });
    return receipt!;
  });
  return { migrationId: activity.id, migratedCount: rows.length, rows };
}

export async function rollbackLegacyProjectAssetScopeMigration(userId: number, migrationId: number): Promise<{ rolledBackCount: number; error?: string } | null> {
  const [activity] = await db.select().from(projectActivity).where(and(eq(projectActivity.id, migrationId), eq(projectActivity.userId, userId), eq(projectActivity.activityType, "asset_scope_migration"))).limit(1);
  if (!activity) return null;
  const details = activity.details as { direction?: string; rows?: ScopeRow[] };
  if (details.direction !== "migrate" || !Array.isArray(details.rows)) return { rolledBackCount: 0, error: "Migration receipt is invalid" };

  const assetIds = details.rows.map((row) => row.id);
  const beforeRows = assetIds.length === 0 ? [] : await db.select({ id: projectAssets.id, businessId: projectAssets.businessId, workspaceId: projectAssets.workspaceId }).from(projectAssets).where(and(eq(projectAssets.userId, userId), inArray(projectAssets.id, assetIds)));
  if (beforeRows.length !== details.rows.length) return { rolledBackCount: 0, error: "Migration row set changed; rollback refused" };
  const currentById = new Map(beforeRows.map((row) => [row.id, row]));
  if (details.rows.some((row) => (currentById.get(row.id)?.businessId ?? null) !== row.targetBusinessId || (currentById.get(row.id)?.workspaceId ?? null) !== row.targetWorkspaceId)) {
    return { rolledBackCount: 0, error: "Migrated rows changed after migration; rollback refused" };
  }

  const afterRows = await db.transaction(async (tx) => {
    for (const row of details.rows!) {
      await tx.update(projectAssets).set({
        businessId: row.businessId,
        workspaceId: row.workspaceId,
        updatedAt: new Date(),
      }).where(and(eq(projectAssets.id, row.id), eq(projectAssets.userId, userId)));
    }
    const rowsAfter = assetIds.length === 0 ? [] : await tx.select({ id: projectAssets.id }).from(projectAssets).where(and(eq(projectAssets.userId, userId), inArray(projectAssets.id, assetIds)));
    if (rowsAfter.length !== details.rows!.length) throw new Error("Rollback did not preserve the migration rows");
    await tx.insert(projectActivity).values({
      userId,
      businessId: activity.businessId,
      activityType: "asset_scope_migration_rollback",
      actor: "user",
      summary: `Rolled back ${details.rows!.length} project asset scope${details.rows!.length === 1 ? "" : "s"}`,
      details: { migrationVersion: 1, direction: "rollback", rollbackOfMigrationId: migrationId, rowCount: details.rows!.length },
    });
    return rowsAfter;
  });
  return { rolledBackCount: afterRows.length };
}
