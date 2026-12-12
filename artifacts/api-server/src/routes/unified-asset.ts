// ── Build 048: UBAF REST routes ───────────────────────────────────────────────
import { Router } from "express";
import type { Request, Response } from "express";
import { requireAuthActive, requireAdmin } from "../lib/auth";
import {
  registerCanonicalAsset,
  listCanonicalAssets,
  searchAssets,
  getAssetLifecycle,
  getAssetRegistry,
  computeUBAFSummary,
  initializeUBAF,
  captureUBAFSnapshot,
} from "../lib/unified-asset/ubaf-orchestrator";
import { classifyBuilderObject, listAssetClasses } from "../lib/unified-asset/asset-classification-engine";
import { translateBuilderObject } from "../lib/unified-asset/translation-engine";
import { produceManifest, getLatestManifest } from "../lib/unified-asset/asset-manifest-engine";
import { listCapabilitiesForUser } from "../lib/unified-asset/capability-engine";
import { getRelationshipsForUser, getRelationshipsForAsset } from "../lib/unified-asset/relationship-engine";
import { db } from "@workspace/db";
import { assetSnapshots, canonicalAssets, businessesTable, businessWorkspaces, businessProjects } from "@workspace/db/schema";
import { and, desc, eq } from "drizzle-orm";

const router = Router();

async function ownsBusiness(userId: number, businessId: number): Promise<boolean> {
  const [row] = await db.select({ id: businessesTable.id }).from(businessesTable)
    .where(and(eq(businessesTable.id, businessId), eq(businessesTable.ownerId, userId))).limit(1);
  return !!row;
}

async function ownsWorkspace(userId: number, workspaceId: number): Promise<boolean> {
  const [row] = await db.select({ id: businessWorkspaces.id }).from(businessWorkspaces)
    .where(and(eq(businessWorkspaces.id, workspaceId), eq(businessWorkspaces.userId, userId))).limit(1);
  return !!row;
}

async function ownsProject(userId: number, projectId: number): Promise<boolean> {
  const [row] = await db.select({ id: businessProjects.id }).from(businessProjects)
    .where(and(eq(businessProjects.id, projectId), eq(businessProjects.userId, userId))).limit(1);
  return !!row;
}

async function ownsCanonicalAsset(userId: number, assetId: number): Promise<boolean> {
  const [row] = await db.select({ id: canonicalAssets.id }).from(canonicalAssets)
    .where(and(eq(canonicalAssets.id, assetId), eq(canonicalAssets.userId, userId))).limit(1);
  return !!row;
}

async function validateAssetLinks(userId: number, links: { businessId?: number; projectId?: number; workspaceId?: number }): Promise<string | null> {
  if (links.businessId != null && !(await ownsBusiness(userId, links.businessId))) return "Business not found";
  if (links.projectId != null && !(await ownsProject(userId, links.projectId))) return "Project not found";
  if (links.workspaceId != null && !(await ownsWorkspace(userId, links.workspaceId))) return "Workspace not found";
  return null;
}

// ── POST /assets/register ─────────────────────────────────────────────────────
router.post("/register", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { classKey, canonicalName, description, businessId, projectId, workspaceId, tags, externalUrl } = req.body;
  if (!classKey || !canonicalName) {
    res.status(400).json({ error: "classKey and canonicalName are required" });
    return;
  }
  const linkError = await validateAssetLinks(userId, {
    businessId: businessId ? Number(businessId) : undefined,
    projectId: projectId ? Number(projectId) : undefined,
    workspaceId: workspaceId ? Number(workspaceId) : undefined,
  });
  if (linkError) {
    res.status(404).json({ error: linkError });
    return;
  }
  const result = await registerCanonicalAsset({
    userId,
    classKey,
    canonicalName,
    description,
    businessId: businessId ? Number(businessId) : undefined,
    projectId:  projectId  ? Number(projectId)  : undefined,
    workspaceId: workspaceId ? Number(workspaceId) : undefined,
    tags,
    externalUrl,
  });
  res.status(201).json(result);
});

// ── POST /assets/classify ─────────────────────────────────────────────────────
router.post("/classify", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { builderObjectType } = req.body;
  if (!builderObjectType) {
    res.status(400).json({ error: "builderObjectType is required" });
    return;
  }
  const classKey = classifyBuilderObject(builderObjectType);
  res.json({ classKey, builderObjectType });
});

// ── POST /assets/translate ────────────────────────────────────────────────────
router.post("/translate", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { builderSource, builderObjectId, builderObjectType, rawPayload, businessId, projectId, workspaceId } = req.body;
  if (!builderSource || !builderObjectId || !builderObjectType || !rawPayload) {
    res.status(400).json({ error: "builderSource, builderObjectId, builderObjectType, rawPayload are required" });
    return;
  }
  const linkError = await validateAssetLinks(userId, {
    businessId: businessId ? Number(businessId) : undefined,
    projectId: projectId ? Number(projectId) : undefined,
    workspaceId: workspaceId ? Number(workspaceId) : undefined,
  });
  if (linkError) {
    res.status(404).json({ error: linkError });
    return;
  }
  const result = await translateBuilderObject({
    userId,
    builderSource,
    builderObjectId: String(builderObjectId),
    builderObjectType,
    rawPayload,
    businessId: businessId ? Number(businessId) : undefined,
    projectId:  projectId  ? Number(projectId)  : undefined,
    workspaceId: workspaceId ? Number(workspaceId) : undefined,
  });
  res.status(result.isNew ? 201 : 200).json(result);
});

// ── POST /assets/manifest ─────────────────────────────────────────────────────
router.post("/manifest", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { assetId } = req.body;
  if (!assetId) {
    res.status(400).json({ error: "assetId is required" });
    return;
  }
  if (!(await ownsCanonicalAsset(userId, Number(assetId)))) {
    res.status(404).json({ error: "Asset not found" });
    return;
  }
  const result = await produceManifest(Number(assetId), userId);
  res.status(201).json(result);
});

// ── GET /assets ───────────────────────────────────────────────────────────────
router.get("/", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { classKey, status } = req.query;
  const assets = await listCanonicalAssets(userId, classKey as string | undefined, status as string | undefined);
  res.json(assets);
});

// ── GET /assets/classes ───────────────────────────────────────────────────────
router.get("/classes", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { category } = req.query;
  const classes = await listAssetClasses(category as string | undefined);
  res.json(classes);
});

// ── GET /assets/relationships ─────────────────────────────────────────────────
router.get("/relationships", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { assetId } = req.query;
  if (assetId) {
    if (!(await ownsCanonicalAsset(userId, Number(assetId)))) {
      res.status(404).json({ error: "Asset not found" });
      return;
    }
    const rels = await getRelationshipsForAsset(Number(assetId));
    res.json(rels);
    return;
  }
  const rels = await getRelationshipsForUser(userId);
  res.json(rels);
});

// ── GET /assets/capabilities ──────────────────────────────────────────────────
router.get("/capabilities", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const caps = await listCapabilitiesForUser(userId);
  res.json(caps);
});

// ── GET /assets/registry ──────────────────────────────────────────────────────
router.get("/registry", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const registry = await getAssetRegistry(userId);
  res.json(registry);
});

// ── GET /assets/search ────────────────────────────────────────────────────────
router.get("/search", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { q } = req.query;
  if (!q) {
    res.status(400).json({ error: "q query parameter is required" });
    return;
  }
  const results = await searchAssets(userId, String(q));
  res.json(results);
});

// ── GET /assets/snapshots ─────────────────────────────────────────────────────
router.get("/snapshots", async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;
  const rows = await db.select().from(assetSnapshots).orderBy(desc(assetSnapshots.createdAt)).limit(20);
  res.json(rows);
});

// ── GET /assets/lifecycle ─────────────────────────────────────────────────────
router.get("/lifecycle", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { assetId } = req.query;
  if (!assetId) {
    res.status(400).json({ error: "assetId query parameter is required" });
    return;
  }
  if (!(await ownsCanonicalAsset(userId, Number(assetId)))) {
    res.status(404).json({ error: "Asset not found" });
    return;
  }
  const events = await getAssetLifecycle(Number(assetId));
  res.json(events);
});

// ── GET /assets/summary ───────────────────────────────────────────────────────
router.get("/summary", async (req: Request, res: Response) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const summary = await computeUBAFSummary(userId);
  res.json(summary);
});

// ── POST /assets/initialize (admin) ──────────────────────────────────────────
router.post("/initialize", async (req: Request, res: Response) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  await initializeUBAF();
  await captureUBAFSnapshot(admin.id);
  res.json({ success: true, message: "UBAF initialized: 30 asset classes seeded and snapshot captured" });
});

export { router as unifiedAssetRouter };
