// ── Build 047: Asset Registry Engine ─────────────────────────────────────────
// Registers every platform asset. Every asset must belong to a project.
import { db } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { projectAssets, assetVersions, projectRegistry } from "@workspace/db/schema";
import { logger } from "../logger";
import type { AssetType, AssetStatus, DeploymentStatus, ProjectAsset } from "./types";

/** Register a new asset in a project */
export async function registerAsset(params: {
  userId:       number;
  projectId:    number;
  businessId?:  number;
  workspaceId?: number;
  assetName:    string;
  assetType:    AssetType;
  externalRef?: string;
  metadata?:    Record<string, unknown>;
}): Promise<ProjectAsset> {
  const asset = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(projectAssets as any)
      .values({
        userId:      params.userId,
        projectId:   params.projectId,
        businessId:  params.businessId ?? null,
        workspaceId: params.workspaceId ?? null,
        assetName:   params.assetName,
        assetType:   params.assetType,
        externalRef: params.externalRef ?? null,
        metadata:    params.metadata ?? {},
      })
      .returning() as any[];
    const inserted = rows[0] as ProjectAsset;
    await tx.insert(assetVersions as any).values({
      assetId: inserted.id,
      userId: params.userId,
      version: "1.0.0",
      changeType: "create",
      changeSummary: "Initial registration",
      snapshotData: { after: inserted },
    });
    await tx
      .update(projectRegistry as any)
      .set({ assetCount: sql`asset_count + 1`, updatedAt: new Date() } as any)
      .where(sql`project_id = ${params.projectId}`);
    return inserted;
  });

  logger.info({ assetId: asset.id, projectId: params.projectId, assetType: params.assetType }, "UWPS: asset registered");
  return asset;
}

/** List assets in a project */
export async function listProjectAssets(
  projectId: number,
  userId:    number,
  assetType?: AssetType,
): Promise<ProjectAsset[]> {
  let cond = sql`project_id = ${projectId} AND user_id = ${userId} AND asset_status != 'archived'`;
  if (assetType) cond = sql`${cond} AND asset_type = ${assetType}`;
  const rows = await db
    .select()
    .from(projectAssets as any)
    .where(cond)
    .orderBy(sql`created_at DESC`) as any[];
  return rows as ProjectAsset[];
}

/** List all assets for a user */
export async function listUserAssets(
  userId:      number,
  assetType?:  AssetType,
  assetStatus?: AssetStatus,
): Promise<ProjectAsset[]> {
  let cond = sql`user_id = ${userId}`;
  if (assetType)   cond = sql`${cond} AND asset_type = ${assetType}`;
  if (assetStatus) cond = sql`${cond} AND asset_status = ${assetStatus}`;
  else             cond = sql`${cond} AND asset_status != 'archived'`;
  const rows = await db
    .select()
    .from(projectAssets as any)
    .where(cond)
    .orderBy(sql`updated_at DESC`) as any[];
  return rows as ProjectAsset[];
}

/** Update an owned asset and record the resulting immutable state as a version. */
export async function updateAsset(
  assetId:     number,
  userId:      number,
  updates:     Partial<{ assetStatus: AssetStatus; currentVersion: string; deploymentStatus: DeploymentStatus; externalRef: string | null; checksum: string | null; sizeBytes: number | null; metadata: Record<string, unknown> }>,
  changeType?: string,
  changeSummary?: string,
): Promise<ProjectAsset | null> {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(projectAssets as any)
      .where(and(eq((projectAssets as any).id, assetId), eq((projectAssets as any).userId, userId))).limit(1).for("update") as any[];
    if (!before) return null;
    const rows = await tx
      .update(projectAssets as any)
      .set({ ...updates, updatedAt: new Date() } as any)
      .where(and(eq((projectAssets as any).id, assetId), eq((projectAssets as any).userId, userId)))
      .returning() as any[];
    const after = rows[0] as ProjectAsset | undefined;
    if (!after) return null;
    await tx.insert(assetVersions as any).values({
      assetId,
      userId,
      version: after.currentVersion,
      changeType: changeType ?? "update",
      changeSummary: changeSummary ?? "",
      snapshotData: { before, after },
    });
    return after;
  });
}

/** Restores the immutable state captured in a prior version as a new rollback version. */
export async function rollbackAsset(assetId: number, userId: number, version: string): Promise<ProjectAsset | null | { error: string }> {
  return db.transaction(async (tx) => {
    const [asset] = await tx.select().from(projectAssets as any)
      .where(and(eq((projectAssets as any).id, assetId), eq((projectAssets as any).userId, userId))).limit(1).for("update") as any[];
    if (!asset) return null;
    const versions = await tx.select().from(assetVersions as any)
      .where(sql`asset_id = ${assetId} AND user_id = ${userId}`)
      .orderBy(sql`created_at DESC, id DESC`) as any[];
    const matches = versions.filter((row) => row.version === version);
    // Version labels can repeat when owner metadata or deployment state changes
    // without a content-version bump. A rollback to a label means the first
    // restorable state carried by that label, not a newer same-labelled edit.
    const target = [...matches].reverse().find((row) => {
      const snapshot = (row.snapshotData as Record<string, unknown> | undefined)?.["after"] as ProjectAsset | undefined;
      return snapshot?.id === assetId;
    });
    if (!target) return { error: matches.length === 0 ? "Version not found" : "That version predates restorable snapshots" };
    const after = (target.snapshotData as Record<string, unknown> | undefined)?.["after"] as ProjectAsset | undefined;
    if (!after) return { error: "That version predates restorable snapshots" };
    const mutable = {
      assetStatus: after.assetStatus,
      currentVersion: after.currentVersion,
      deploymentStatus: after.deploymentStatus,
      externalRef: after.externalRef,
      checksum: after.checksum,
      sizeBytes: after.sizeBytes,
      metadata: after.metadata,
    };
    const rows = await tx.update(projectAssets as any)
      .set({ ...mutable, updatedAt: new Date() } as any)
      .where(and(eq((projectAssets as any).id, assetId), eq((projectAssets as any).userId, userId)))
      .returning() as any[];
    const restored = rows[0] as ProjectAsset | undefined;
    if (!restored) return { error: "It changed; reload and try again" };
    await tx.insert(assetVersions as any).values({
      assetId,
      userId,
      version: restored.currentVersion,
      changeType: "rollback",
      changeSummary: `Rollback to ${version}`,
      snapshotData: { before: asset, after: restored, rollbackOfVersion: version },
    });
    return restored;
  });
}

/** Record an asset version entry */
export async function recordAssetVersion(
  assetId:      number,
  userId:       number,
  version:      string,
  changeType:   string,
  changeSummary: string,
  snapshotData?: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(assetVersions as any)
    .values({
      assetId,
      userId,
      version,
      changeType,
      changeSummary,
      snapshotData: snapshotData ?? {},
    });
}

/** Get asset version history */
export async function getAssetVersionHistory(assetId: number, userId?: number): Promise<any[]> {
  const cond = userId == null ? sql`asset_id = ${assetId}` : sql`asset_id = ${assetId} AND user_id = ${userId}`;
  return db
    .select()
    .from(assetVersions as any)
    .where(cond)
    .orderBy(sql`created_at DESC, id DESC`) as any;
}

/** Count assets across types for a project */
export async function countAssetsByType(projectId: number): Promise<Record<string, number>> {
  const rows = await db
    .select({
      assetType: sql<string>`asset_type`,
      count:     sql<number>`count(*)::int`,
    })
    .from(projectAssets as any)
    .where(sql`project_id = ${projectId} AND asset_status != 'archived'`)
    .groupBy(sql`asset_type`) as any[];
  return Object.fromEntries(rows.map((r: any) => [r.asset_type, r.count]));
}
