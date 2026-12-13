// ─────────────────────────────────────────────────────────────────────────────
// Build 052 — UCE REST Routes
// 13 endpoints mounted at /api/canvas/*
// ─────────────────────────────────────────────────────────────────────────────
import { Router } from "express";
import type { RequestHandler } from "express";
import { requireAuthActive, requireAdmin, getTokenPayload, isAdminRole } from "../lib/auth";
import { userOwnsBusiness } from "../lib/tenant-access";
import { startSession, listViews, saveView } from "../lib/universal-canvas-engine/viewport-engine";
import { serializeSelection } from "../lib/universal-canvas-engine/selection-engine";
import { recordOperation, listHistory } from "../lib/universal-canvas-engine/history-engine";
import { alignNodes, distributeNodes, addGuide, findOverlapping } from "../lib/universal-canvas-engine/layout-engine";
import { CANVAS_SHORTCUTS, CONTEXT_MENU_ITEMS } from "../lib/universal-canvas-engine/interaction-engine";
import { listRenderers, seedPlatformRenderers } from "../lib/universal-canvas-engine/rendering-engine";
import { buildUCESummary, listSnapshots } from "../lib/universal-canvas-engine/uce-orchestrator";
import { canvasRegistry, canvasLayers, canvasDiagnostics, canvasPreferences } from "@workspace/db/schema";
import { db } from "@workspace/db";
import { and, eq, ilike, or } from "drizzle-orm";

export const universalCanvasEngineRouter = Router();

universalCanvasEngineRouter.use(async (req, res, next) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  next();
});

function requestIsAdmin(req: Parameters<typeof getTokenPayload>[0]): boolean {
  const caller = getTokenPayload(req);
  return caller != null && isAdminRole(caller.role);
}

async function canAccessCanvasRecord(userId: number, canvas: typeof canvasRegistry.$inferSelect, isAdmin: boolean, write = false): Promise<boolean> {
  if (isAdmin) return true;
  if (!write && (canvas.isPublic || canvas.ownerType === "system")) return true;
  if (canvas.ownerType === "user" && canvas.ownerId === String(userId)) return true;
  if (canvas.ownerType === "business" && canvas.ownerId != null) {
    const businessId = Number(canvas.ownerId);
    return Number.isInteger(businessId) && businessId > 0 && await userOwnsBusiness(userId, businessId);
  }
  return false;
}

async function canAccessCanvas(userId: number, canvasId: string, isAdmin: boolean, write = false): Promise<boolean> {
  const [canvas] = await db.select().from(canvasRegistry).where(eq(canvasRegistry.canvasId, canvasId)).limit(1);
  return canvas != null && await canAccessCanvasRecord(userId, canvas, isAdmin, write);
}

async function accessibleCanvases(userId: number, isAdmin: boolean): Promise<Array<typeof canvasRegistry.$inferSelect>> {
  const rows = await db.select().from(canvasRegistry);
  const visible = [];
  for (const row of rows) {
    if (await canAccessCanvasRecord(userId, row, isAdmin)) visible.push(row);
  }
  return visible;
}


// ── POST /canvas/session ──────────────────────────────────────────────────────
universalCanvasEngineRouter.post("/session", (async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { canvasId, viewportX, viewportY, zoomLevel } = req.body;
  if (!canvasId) return res.status(400).json({ error: "canvasId required" });
  if (!(await canAccessCanvas(userId, String(canvasId), requestIsAdmin(req), true))) return res.status(404).json({ error: "Canvas not found" });
  const session = await startSession(canvasId, userId, { x: viewportX ?? 0, y: viewportY ?? 0, zoom: zoomLevel ?? 100 });
  // Update registry last session timestamp
  await db.update(canvasRegistry).set({ lastSessionAt: new Date(), updatedAt: new Date() })
    .where(eq(canvasRegistry.canvasId, canvasId));
  return res.status(201).json(session);
}) as RequestHandler);

// ── POST /canvas/selection ────────────────────────────────────────────────────
universalCanvasEngineRouter.post("/selection", (async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { selectedIds, anchorId, mode } = req.body;
  const state = { selectedIds: selectedIds ?? [], anchorId: anchorId ?? null, mode: mode ?? "replace" };
  return res.status(200).json(serializeSelection(state));
}) as RequestHandler);

// ── POST /canvas/history ──────────────────────────────────────────────────────
universalCanvasEngineRouter.post("/history", (async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { canvasId, sessionId, operationType, operationTitle, affectedNodeIds, beforeState, afterState, sequenceNumber } = req.body;
  if (!canvasId || !operationType || !operationTitle) {
    return res.status(400).json({ error: "canvasId, operationType, operationTitle required" });
  }
  if (!(await canAccessCanvas(userId, String(canvasId), requestIsAdmin(req), true))) return res.status(404).json({ error: "Canvas not found" });
  const entry = await recordOperation({
    canvasId, sessionId, operationType, operationTitle,
    affectedNodeIds: affectedNodeIds ?? [],
    beforeState:     beforeState ?? {},
    afterState:      afterState ?? {},
    sequenceNumber:  sequenceNumber ?? 0,
  });
  await db.update(canvasRegistry).set({ lastEditedAt: new Date(), updatedAt: new Date() })
    .where(eq(canvasRegistry.canvasId, canvasId));
  return res.status(201).json(entry);
}) as RequestHandler);

// ── POST /canvas/layout ───────────────────────────────────────────────────────
universalCanvasEngineRouter.post("/layout", (async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const { operation, nodes, target } = req.body;
  if (!operation || !nodes) return res.status(400).json({ error: "operation and nodes required" });
  let result: unknown;
  switch (operation) {
    case "align":      result = alignNodes(nodes, target);           break;
    case "distribute": result = distributeNodes(nodes, target);      break;
    case "overlapping":result = findOverlapping(nodes);              break;
    default: return res.status(400).json({ error: `Unknown layout operation: ${operation}` });
  }
  return res.status(200).json({ operation, nodes: result });
}) as RequestHandler);

// ── GET /canvas ───────────────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/", (async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const mode = req.query.mode as string | undefined;
  const canvases = (await accessibleCanvases(userId, requestIsAdmin(req)))
    .filter((canvas) => !mode || canvas.canvasMode === mode);
  res.json({ canvases, total: canvases.length });
}) as RequestHandler);

// ── GET /canvas/views ─────────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/views", (async (req, res) => {
  const canvasId = req.query.canvasId as string | undefined;
  if (!canvasId) return res.status(400).json({ error: "canvasId query param required" });
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  if (!(await canAccessCanvas(userId, canvasId, requestIsAdmin(req)))) return res.status(404).json({ error: "Canvas not found" });
  const views = await listViews(canvasId);
  return res.json({ views, total: views.length });
}) as RequestHandler);

// ── GET /canvas/layers ────────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/layers", (async (req, res) => {
  const canvasId = req.query.canvasId as string | undefined;
  if (!canvasId) return res.status(400).json({ error: "canvasId query param required" });
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  if (!(await canAccessCanvas(userId, canvasId, requestIsAdmin(req)))) return res.status(404).json({ error: "Canvas not found" });
  const layers = await db.select().from(canvasLayers).where(eq(canvasLayers.canvasId, canvasId));
  return res.json({ layers, total: layers.length });
}) as RequestHandler);

// ── GET /canvas/registry ──────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/registry", (async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const summary = await buildUCESummary();
  const registry = await db.select().from(canvasRegistry);
  res.json({ ...summary, registry });
}) as RequestHandler);

// ── GET /canvas/history ───────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/history", (async (req, res) => {
  const canvasId = req.query.canvasId as string | undefined;
  if (!canvasId) return res.status(400).json({ error: "canvasId query param required" });
  const limit = Math.min(parseInt(req.query.limit as string ?? "50", 10), 100);
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  if (!(await canAccessCanvas(userId, canvasId, requestIsAdmin(req)))) return res.status(404).json({ error: "Canvas not found" });
  const history = await listHistory(canvasId, limit);
  return res.json({ history, total: history.length });
}) as RequestHandler);

// ── GET /canvas/preferences ───────────────────────────────────────────────────
universalCanvasEngineRouter.get("/preferences", (async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const prefs = await db.select().from(canvasPreferences)
    .where(eq(canvasPreferences.userId, userId));
  const shortcuts = CANVAS_SHORTCUTS;
  const contextMenu = CONTEXT_MENU_ITEMS;
  return res.json({ preferences: prefs[0] ?? null, shortcuts, contextMenu });
}) as RequestHandler);

// ── GET /canvas/renderers ─────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/renderers", (async (req, res) => {
  const mode = req.query.mode as string | undefined;
  const renderers = await listRenderers(mode as any);
  res.json({ renderers, total: renderers.length });
}) as RequestHandler);

// ── GET /canvas/diagnostics ───────────────────────────────────────────────────
universalCanvasEngineRouter.get("/diagnostics", (async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const limit = Math.min(parseInt(req.query.limit as string ?? "50", 10), 100);
  const diags = await db.select().from(canvasDiagnostics)
    .orderBy(canvasDiagnostics.createdAt)
    .limit(limit);
  res.json({ diagnostics: diags, total: diags.length });
}) as RequestHandler);

// ── GET /canvas/search ────────────────────────────────────────────────────────
universalCanvasEngineRouter.get("/search", (async (req, res) => {
  const q = (req.query.q as string) ?? "";
  if (!q.trim()) return res.status(400).json({ error: "query parameter 'q' required" });
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const results = (await accessibleCanvases(userId, requestIsAdmin(req)))
    .filter((canvas) => canvas.title.toLowerCase().includes(q.toLowerCase()) || canvas.canvasMode.toLowerCase().includes(q.toLowerCase()));
  return res.json({ results, total: results.length });
}) as RequestHandler);
