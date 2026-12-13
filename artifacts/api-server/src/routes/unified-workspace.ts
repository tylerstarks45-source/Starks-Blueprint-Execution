// ── Build 047: Unified Workspace & Project System — REST API ─────────────────
import { Router } from "express";
import { z } from "zod";
import { requireAuthActive, requireAdmin } from "../lib/auth";
import { db, businessesTable, businessWorkspaces, businessProjects, projectAssets } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import {
  createBusinessWorkspace,
  listBusinessWorkspaces,
} from "../lib/unified-workspace/business-org-engine";
import {
  createProject,
  listProjects,
  archiveProject,
  listTemplates,
  seedProjectTemplates,
  getProjectRegistry,
} from "../lib/unified-workspace/project-lifecycle-engine";
import {
  registerAsset,
  listUserAssets,
  listProjectAssets,
  updateAsset,
  rollbackAsset,
  getAssetVersionHistory,
} from "../lib/unified-workspace/asset-registry-engine";
import {
  getRecentActivity,
} from "../lib/unified-workspace/workspace-activity-engine";
import {
  getAllProjectHealth,
  computeProjectHealth,
} from "../lib/unified-workspace/project-health-engine";
import {
  buildUWPSSummary,
  workspaceSearch,
  fetchLatestSnapshot,
  captureWorkspaceSnapshot,
} from "../lib/unified-workspace/uwps-orchestrator";
import { appendActivity } from "../lib/unified-workspace/workspace-activity-engine";
import { upsertProjectRegistry } from "../lib/unified-workspace/project-lifecycle-engine";
import { addAssetRelationship, getProjectDependencyGraph } from "../lib/unified-workspace/asset-relationship-engine";
import { getBusinessWorkspaceAggregate, getClientWorkspaceAggregate, getWorkspacePortfolio } from "../lib/workspace-aggregation";
import { migrateLegacyProjectAssetScopes, rollbackLegacyProjectAssetScopeMigration } from "../lib/unified-workspace/workspace-migration";

export const unifiedWorkspaceRouter = Router();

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
  return (await getOwnedProject(userId, projectId)) != null;
}

async function getOwnedWorkspace(userId: number, workspaceId: number) {
  const [row] = await db.select().from(businessWorkspaces)
    .where(and(eq(businessWorkspaces.id, workspaceId), eq(businessWorkspaces.userId, userId))).limit(1);
  return row ?? null;
}

async function getOwnedProject(userId: number, projectId: number) {
  const [row] = await db.select().from(businessProjects)
    .where(and(eq(businessProjects.id, projectId), eq(businessProjects.userId, userId))).limit(1);
  return row ?? null;
}

async function getOwnedAsset(userId: number, assetId: number) {
  const [row] = await db.select().from(projectAssets)
    .where(and(eq(projectAssets.id, assetId), eq(projectAssets.userId, userId))).limit(1);
  return row ?? null;
}

async function getEffectiveProjectScope(userId: number, project: typeof businessProjects.$inferSelect) {
  const projectWorkspace = project.workspaceId == null ? null : await getOwnedWorkspace(userId, project.workspaceId);
  const businessId = project.businessId ?? projectWorkspace?.businessId ?? null;
  const workspaceCompatible = project.businessId == null || projectWorkspace?.businessId == null || projectWorkspace.businessId === project.businessId;
  return { businessId, workspaceId: workspaceCompatible ? project.workspaceId ?? null : null };
}

// ── POST /workspace/businesses — create a business workspace ─────────────────
const CreateWorkspaceSchema = z.object({
  businessId:    z.number().optional(),
  orgId:         z.number().optional(),
  workspaceName: z.string().min(1).max(200),
  workspaceType: z.enum(["business", "personal", "team"]).optional(),
  configuration: z.record(z.string(), z.unknown()).optional(),
});

unifiedWorkspaceRouter.post("/businesses", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = CreateWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  if (parsed.data.businessId != null && !(await ownsBusiness(userId, parsed.data.businessId))) {
    res.status(404).json({ error: "Business not found" });
    return;
  }
  const workspace = await createBusinessWorkspace({ userId, ...parsed.data });
  await appendActivity(userId, "workspace_created",
    { workspaceName: workspace.workspaceName, workspaceId: workspace.id },
    { workspaceId: workspace.id, actor: "user" });
  res.json({ success: true, workspace });
});

// ── GET /workspace/businesses — list workspaces ───────────────────────────────
unifiedWorkspaceRouter.get("/businesses", async (req, res) => {
  const userId     = await requireAuthActive(req, res);
  if (!userId) return;
  const businessId = req.query.businessId ? Number(req.query.businessId) : undefined;
  const workspaces = await listBusinessWorkspaces(userId, businessId);
  res.json({ success: true, workspaces, count: workspaces.length });
});

// ── POST /workspace/projects — create a project ───────────────────────────────
const CreateProjectSchema = z.object({
  workspaceId: z.number().optional(),
  businessId:  z.number().optional(),
  projectName: z.string().min(1).max(200),
  projectType: z.enum(["website", "crm", "automation", "dashboard", "saas", "custom"]),
  description: z.string().optional(),
  tags:        z.array(z.string()).optional(),
  templateId:  z.number().optional(),
  metadata:    z.record(z.string(), z.unknown()).optional(),
});

unifiedWorkspaceRouter.post("/projects", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = CreateProjectSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  if (parsed.data.businessId != null && !(await ownsBusiness(userId, parsed.data.businessId))) {
    res.status(404).json({ error: "Business not found" });
    return;
  }
  if (parsed.data.workspaceId != null && !(await ownsWorkspace(userId, parsed.data.workspaceId))) {
    res.status(404).json({ error: "Workspace not found" });
    return;
  }
  const workspace = parsed.data.workspaceId != null ? await getOwnedWorkspace(userId, parsed.data.workspaceId) : null;
  if (workspace && parsed.data.businessId != null && workspace.businessId !== parsed.data.businessId) {
    res.status(409).json({ error: "Project business must match the workspace business scope" });
    return;
  }
  if (workspace?.businessId != null && parsed.data.businessId == null) parsed.data.businessId = workspace.businessId;
  const project = await createProject({ userId, ...parsed.data });
  await appendActivity(userId, "project_created",
    { projectName: project.projectName, projectId: project.id, projectType: project.projectType },
    { projectId: project.id, workspaceId: project.workspaceId ?? undefined, businessId: project.businessId ?? undefined, actor: "user" });
  res.json({ success: true, project });
});

// ── GET /workspace/projects — list projects ───────────────────────────────────
unifiedWorkspaceRouter.get("/projects", async (req, res) => {
  const userId     = await requireAuthActive(req, res);
  if (!userId) return;
  const businessId = req.query.businessId ? Number(req.query.businessId) : undefined;
  const workspaceId = req.query.workspaceId ? Number(req.query.workspaceId) : undefined;
  const projects   = await listProjects(userId, businessId, workspaceId);
  res.json({ success: true, projects, count: projects.length });
});

// ── POST /workspace/assets — register an asset ────────────────────────────────
const RegisterAssetSchema = z.object({
  projectId:   z.number(),
  businessId:  z.number().optional(),
  workspaceId: z.number().optional(),
  assetName:   z.string().min(1).max(300),
  assetType:   z.enum([
    "website", "landing_page", "saas", "workflow", "automation",
    "knowledge_base", "crm", "api", "database", "dashboard",
    "ai_agent", "prompt_library", "documentation", "marketing_campaign",
    "brand_kit", "logo", "image", "video", "document", "source_code",
  ]),
  externalRef: z.string().optional(),
  metadata:    z.record(z.string(), z.unknown()).optional(),
});

unifiedWorkspaceRouter.post("/assets", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = RegisterAssetSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  const project = await getOwnedProject(userId, parsed.data.projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  if (parsed.data.businessId != null && !(await ownsBusiness(userId, parsed.data.businessId))) {
    res.status(404).json({ error: "Business not found" });
    return;
  }
  if (parsed.data.workspaceId != null && !(await ownsWorkspace(userId, parsed.data.workspaceId))) {
    res.status(404).json({ error: "Workspace not found" });
    return;
  }
  const effectiveScope = await getEffectiveProjectScope(userId, project);
  const effectiveBusinessId = effectiveScope.businessId;
  const effectiveWorkspaceId = effectiveScope.workspaceId;
  if (parsed.data.businessId != null && parsed.data.businessId !== effectiveBusinessId) {
    res.status(409).json({ error: "Asset business must match the project business scope" });
    return;
  }
  if (parsed.data.workspaceId != null && parsed.data.workspaceId !== effectiveWorkspaceId) {
    res.status(409).json({ error: "Asset workspace must match the project workspace scope" });
    return;
  }
  const asset = await registerAsset({ userId, ...parsed.data, businessId: effectiveBusinessId ?? undefined, workspaceId: effectiveWorkspaceId ?? undefined });
  await appendActivity(userId, "asset_added",
    { assetName: asset.assetName, assetId: asset.id, assetType: asset.assetType },
    { projectId: asset.projectId, assetId: asset.id, businessId: asset.businessId ?? undefined, actor: "user" });
  res.json({ success: true, asset });
});

// ── GET /workspace/assets — list assets ──────────────────────────────────────
unifiedWorkspaceRouter.get("/assets", async (req, res) => {
  const userId    = await requireAuthActive(req, res);
  if (!userId) return;
  const projectId = req.query.projectId ? Number(req.query.projectId) : undefined;
  const assetType = req.query.assetType as any;
  if (projectId && !(await ownsProject(userId, projectId))) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const assets    = projectId
    ? await listProjectAssets(projectId, userId, assetType)
    : await listUserAssets(userId, assetType);
  res.json({ success: true, assets, count: assets.length });
});

// ── GET/PATCH /workspace/assets/:id — scoped asset inspection and mutation ──
const UpdateAssetSchema = z.object({
  assetStatus: z.enum(["draft", "active", "deprecated", "archived"]).optional(),
  currentVersion: z.string().trim().min(1).max(40).optional(),
  deploymentStatus: z.enum(["undeployed", "deployed", "staging", "failed"]).optional(),
  externalRef: z.string().max(1000).nullable().optional(),
  checksum: z.string().max(128).nullable().optional(),
  sizeBytes: z.number().int().nonnegative().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  changeSummary: z.string().trim().max(500).optional(),
});

unifiedWorkspaceRouter.get("/assets/:id", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const asset = await getOwnedAsset(userId, Number(req.params["id"]));
  if (!asset) { res.status(404).json({ error: "Not found" }); return; }
  res.json({ success: true, asset });
});

unifiedWorkspaceRouter.patch("/assets/:id", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = UpdateAssetSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  const { changeSummary, ...updates } = parsed.data;
  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No asset changes supplied" }); return; }
  const asset = await updateAsset(Number(req.params["id"]), userId, updates, "update", changeSummary ?? "Owner update");
  if (!asset) { res.status(404).json({ error: "Not found" }); return; }
  await appendActivity(userId, "asset_updated", { assetId: asset.id, version: asset.currentVersion }, { projectId: asset.projectId, assetId: asset.id, businessId: asset.businessId ?? undefined, actor: "user" });
  res.json({ success: true, asset });
});

unifiedWorkspaceRouter.get("/assets/:id/versions", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const asset = await getOwnedAsset(userId, Number(req.params["id"]));
  if (!asset) { res.status(404).json({ error: "Not found" }); return; }
  const versions = await getAssetVersionHistory(asset.id, userId);
  res.json({ success: true, versions, count: versions.length });
});

unifiedWorkspaceRouter.post("/assets/:id/rollback", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const version = typeof req.body?.version === "string" ? req.body.version : "";
  if (!version) { res.status(400).json({ error: "version is required" }); return; }
  const restored = await rollbackAsset(Number(req.params["id"]), userId, version);
  if (!restored) { res.status(404).json({ error: "Not found" }); return; }
  if ("error" in restored) { res.status(409).json({ error: restored.error }); return; }
  await appendActivity(userId, "asset_updated", { assetId: restored.id, version: restored.currentVersion, rollbackOfVersion: version }, { projectId: restored.projectId, assetId: restored.id, businessId: restored.businessId ?? undefined, actor: "user" });
  res.json({ success: true, asset: restored });
});

// ── Asset graph links ────────────────────────────────────────────────────────
const RelationshipSchema = z.object({
  targetAssetId: z.number().int().positive(),
  relationshipType: z.enum(["depends_on", "uses", "extends", "replaces", "references", "generates", "deploys_to", "documents"]),
  strength: z.enum(["required", "optional", "informational"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

unifiedWorkspaceRouter.post("/assets/:id/relationships", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const parsed = RelationshipSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() }); return; }
  const source = await getOwnedAsset(userId, Number(req.params["id"]));
  const target = await getOwnedAsset(userId, parsed.data.targetAssetId);
  if (!source || !target) { res.status(404).json({ error: "Not found" }); return; }
  if (source.id === target.id) { res.status(400).json({ error: "An asset cannot relate to itself" }); return; }
  const [sourceProject, targetProject] = await Promise.all([getOwnedProject(userId, source.projectId), getOwnedProject(userId, target.projectId)]);
  if (!sourceProject || !targetProject) { res.status(404).json({ error: "Not found" }); return; }
  const [sourceScope, targetScope] = await Promise.all([getEffectiveProjectScope(userId, sourceProject), getEffectiveProjectScope(userId, targetProject)]);
  if ((sourceScope.businessId ?? null) !== (targetScope.businessId ?? null)) {
    res.status(409).json({ error: "Asset relationships cannot cross business scopes" });
    return;
  }
  const relationship = await addAssetRelationship({ sourceAssetId: source.id, ...parsed.data });
  await appendActivity(userId, "asset_updated", { assetId: source.id, relationshipId: relationship.id, relationshipType: relationship.relationshipType }, { projectId: source.projectId, assetId: source.id, businessId: source.businessId ?? undefined, actor: "user" });
  res.status(201).json({ success: true, relationship });
});

unifiedWorkspaceRouter.get("/projects/:id/graph", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const project = await getOwnedProject(userId, Number(req.params["id"]));
  if (!project) { res.status(404).json({ error: "Not found" }); return; }
  const graph = await getProjectDependencyGraph(project.id);
  res.json({ success: true, graph: { relationships: graph.relationships, assetIds: [...graph.assetIds] } });
});

// ── Legacy asset scope migration and rollback ───────────────────────────────
unifiedWorkspaceRouter.post("/migrations/asset-scopes", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const rawBusinessId = req.body?.businessId;
  const businessId = rawBusinessId == null ? undefined : Number(rawBusinessId);
  if (rawBusinessId != null && (!Number.isInteger(businessId) || businessId! <= 0)) {
    res.status(400).json({ error: "businessId must be a positive integer" });
    return;
  }
  if (businessId != null && !(await ownsBusiness(userId, businessId))) {
    res.status(404).json({ error: "Business not found" });
    return;
  }
  const migration = await migrateLegacyProjectAssetScopes(userId, businessId);
  res.json({ success: true, migration });
});

unifiedWorkspaceRouter.post("/migrations/asset-scopes/:id/rollback", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const migrationId = Number(req.params["id"]);
  if (!Number.isInteger(migrationId) || migrationId <= 0) { res.status(400).json({ error: "Invalid migration id" }); return; }
  const result = await rollbackLegacyProjectAssetScopeMigration(userId, migrationId);
  if (!result) { res.status(404).json({ error: "Not found" }); return; }
  if (result.error) { res.status(409).json({ error: result.error }); return; }
  res.json({ success: true, ...result });
});

// ── Workspace scope aggregation and portfolio ────────────────────────────────
unifiedWorkspaceRouter.get("/businesses/:id/overview", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const aggregate = await getBusinessWorkspaceAggregate(userId, Number(req.params["id"]));
  if (!aggregate) { res.status(404).json({ error: "Not found" }); return; }
  res.json({ success: true, ...aggregate });
});

unifiedWorkspaceRouter.get("/client-workspaces/:id/overview", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const aggregate = await getClientWorkspaceAggregate(userId, Number(req.params["id"]));
  if (!aggregate) { res.status(404).json({ error: "Not found" }); return; }
  res.json({ success: true, ...aggregate });
});

unifiedWorkspaceRouter.get("/portfolio", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  res.json({ success: true, portfolio: await getWorkspacePortfolio(userId) });
});

// ── POST /workspace/templates — create a template (admin) ────────────────────
unifiedWorkspaceRouter.post("/templates", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const seeded = await seedProjectTemplates();
  const all    = await listTemplates();
  res.json({ success: true, seeded, templates: all, count: all.length });
});

// ── GET /workspace/activity — activity timeline ───────────────────────────────
unifiedWorkspaceRouter.get("/activity", async (req, res) => {
  const userId    = await requireAuthActive(req, res);
  if (!userId) return;
  const limit     = req.query.limit ? Number(req.query.limit) : 50;
  const projectId = req.query.projectId ? Number(req.query.projectId) : undefined;
  const activity  = await getRecentActivity(userId, limit, projectId);
  res.json({ success: true, activity, count: activity.length });
});

// ── GET /workspace/health — project health scores ─────────────────────────────
unifiedWorkspaceRouter.get("/health", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const health  = await getAllProjectHealth(userId);
  res.json({ success: true, health, count: health.length });
});

// ── POST /workspace/health/compute — trigger health computation ───────────────
unifiedWorkspaceRouter.post("/health/compute", async (req, res) => {
  const userId    = await requireAuthActive(req, res);
  if (!userId) return;
  const { projectId } = req.body;
  if (!projectId) { res.status(400).json({ error: "projectId required" }); return; }
  const projectRows = await listProjects(userId);
  const project = projectRows.find(p => p.id === Number(projectId));
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }
  const score = await computeProjectHealth(project);
  await appendActivity(userId, "health_computed",
    { score: score.overallScore, projectId: project.id },
    { projectId: project.id, actor: "system" });
  res.json({ success: true, health: score });
});

// ── GET /workspace/registry — project registry ────────────────────────────────
unifiedWorkspaceRouter.get("/registry", async (req, res) => {
  const userId   = await requireAuthActive(req, res);
  if (!userId) return;
  const registry = await getProjectRegistry(userId);
  res.json({ success: true, registry, count: registry.length });
});

// ── GET /workspace/search — cross-object search ───────────────────────────────
unifiedWorkspaceRouter.get("/search", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const q      = req.query.q as string;
  const kinds  = req.query.kinds ? String(req.query.kinds).split(",") : undefined;
  const limit  = req.query.limit ? Number(req.query.limit) : 20;
  if (!q) { res.status(400).json({ error: "q (query) is required" }); return; }
  const results = await workspaceSearch(userId, q, kinds, limit);
  res.json({ success: true, results, count: results.length });
});

// ── GET /workspace/snapshots — workspace snapshots (admin) ───────────────────
unifiedWorkspaceRouter.get("/snapshots", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const limit = req.query.limit ? Number(req.query.limit) : 10;
  const rows  = await db_snapshotsAdmin(limit);
  res.json({ success: true, snapshots: rows, count: rows.length });
});

async function db_snapshotsAdmin(limit: number): Promise<any[]> {
  const { db } = await import("@workspace/db");
  const { workspaceSnapshots } = await import("@workspace/db/schema");
  const { sql } = await import("drizzle-orm");
  return db
    .select()
    .from(workspaceSnapshots as any)
    .orderBy(sql`created_at DESC`)
    .limit(limit) as any;
}

// ── GET /workspace/summary — UWPS summary ────────────────────────────────────
unifiedWorkspaceRouter.get("/summary", async (req, res) => {
  const userId  = await requireAuthActive(req, res);
  if (!userId) return;
  const summary = await buildUWPSSummary(userId);
  res.json({ success: true, summary });
});

// ── POST /workspace/initialize — admin re-seed ───────────────────────────────
unifiedWorkspaceRouter.post("/initialize", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const { initializeUWPS } = await import("../lib/unified-workspace/uwps-orchestrator");
  const result = await initializeUWPS();
  res.json({ success: true, ...result });
});
