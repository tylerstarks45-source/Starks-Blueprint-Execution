import { Router } from "express";
import { requireAuthActive } from "../lib/auth.js";
import { requireAdmin } from "../lib/auth.js";
import { createProcess, listProcesses, searchProcesses } from "../lib/unified-business-process/process-definition-engine.js";
import { createStage, advanceStage, listStages, createStep } from "../lib/unified-business-process/stage-orchestration-engine.js";
import { createRule, listRules, getPendingApprovals } from "../lib/unified-business-process/approval-engine.js";
import { createDependency, listDependencies } from "../lib/unified-business-process/dependency-engine.js";
import { computeProcessMetrics, getMetrics, getDiagnostics } from "../lib/unified-business-process/optimization-engine.js";
import { buildUBPESummary, captureUBPESnapshot } from "../lib/unified-business-process/ubpe-orchestrator.js";
import { userOwnsBusiness } from "../lib/tenant-access.js";
import { db } from "@workspace/db";
import { businessProcesses, processRegistry, processSnapshots, processStages, processTemplates } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";

const router = Router();

async function ownedBusinessId(userId: number, value: unknown): Promise<number | undefined | null> {
  if (value == null) return undefined;
  const businessId = Number(value);
  if (!Number.isInteger(businessId) || businessId <= 0) return null;
  return (await userOwnsBusiness(userId, businessId)) ? businessId : null;
}

async function ownsProcess(userId: number, processId: string): Promise<boolean> {
  const [row] = await db.select({ processId: businessProcesses.processId }).from(businessProcesses)
    .where(and(eq(businessProcesses.processId, processId), eq(businessProcesses.userId, userId))).limit(1);
  return !!row;
}

async function ownsStage(userId: number, stageId: string): Promise<boolean> {
  const [row] = await db.select({ stageId: processStages.stageId }).from(processStages)
    .where(and(eq(processStages.stageId, stageId), eq(processStages.userId, userId))).limit(1);
  return !!row;
}


// ─── POST /processes ─────────────────────────────────────────────────────────
router.post("/", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const linkedBusinessId = await ownedBusinessId(Number(userId), req.body.businessId);
    if (linkedBusinessId === null) return res.status(404).json({ error: "Business not found" });
    const process = await createProcess({ ...req.body, userId: Number(userId), businessId: linkedBusinessId });
    return res.status(201).json({ success: true, process });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── POST /processes/stages ───────────────────────────────────────────────────
router.post("/stages", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const { advanceStageId, status, blockedReason, ...stageInput } = req.body;
    if (advanceStageId) {
      if (!(await ownsStage(Number(userId), String(advanceStageId)))) return res.status(404).json({ error: "Stage not found" });
      const result = await advanceStage(advanceStageId, status, blockedReason);
      return res.json({ success: true, ...result });
    }
    if (!stageInput.processId || !(await ownsProcess(Number(userId), String(stageInput.processId)))) {
      return res.status(404).json({ error: "Process not found" });
    }
    const stage = await createStage({ ...stageInput, userId: Number(userId) });
    return res.status(201).json({ success: true, stage });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── POST /processes/templates ────────────────────────────────────────────────
router.post("/templates", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    const { randomUUID } = await import("crypto");
    const templateId = `tmpl_${randomUUID().replace(/-/g, "").slice(0, 18)}`;
    const rows = (await db.insert(processTemplates).values({
      templateId,
      userId:          Number(userId),
      title:           req.body.title,
      description:     req.body.description ?? null,
      processDomain:   req.body.processDomain,
      processType:     req.body.processType,
      isPlatform:      req.body.isPlatform ?? false,
      stageSchema:     req.body.stageSchema ?? [],
      ruleSchema:      req.body.ruleSchema ?? [],
      estimatedHours:  req.body.estimatedHours ?? null,
    }).returning()) as any[];
    return res.status(201).json({ success: true, template: rows[0] });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── POST /processes/rules ────────────────────────────────────────────────────
router.post("/rules", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    if (!req.body.processId || !(await ownsProcess(Number(userId), String(req.body.processId)))) {
      return res.status(404).json({ error: "Process not found" });
    }
    const rule = await createRule({ ...req.body, userId: Number(userId) });
    return res.status(201).json({ success: true, rule });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// ─── GET /processes ───────────────────────────────────────────────────────────
router.get("/", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const limit  = Number(req.query.limit  ?? 50);
    const offset = Number(req.query.offset ?? 0);
    const domain = req.query.domain as any ?? undefined;
    const processes = await listProcesses(Number(userId), req.query.businessId ? Number(req.query.businessId) : undefined, domain, limit, offset);
    return res.json({ success: true, processes, count: processes.length });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/stages ────────────────────────────────────────────────────
router.get("/stages", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const processId = String(req.query.processId ?? "");
  if (!processId) return res.status(400).json({ error: "processId required" });
  try {
    if (!(await ownsProcess(Number(userId), processId))) return res.status(404).json({ error: "Process not found" });
    const stages = await listStages(processId);
    return res.json({ success: true, stages });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/templates ─────────────────────────────────────────────────
router.get("/templates", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const domain = req.query.domain ? String(req.query.domain) : null;
    let templates;
    if (domain) {
      templates = await db.execute(sql`SELECT * FROM process_templates WHERE process_domain = ${domain} AND (is_platform = true OR user_id = ${Number(userId)}) ORDER BY usage_count DESC`);
    } else {
      templates = await db.execute(sql`SELECT * FROM process_templates WHERE is_platform = true OR user_id = ${Number(userId)} ORDER BY usage_count DESC`);
    }
    return res.json({ success: true, templates: (templates as any).rows ?? [] });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/dependencies ──────────────────────────────────────────────
router.get("/dependencies", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const processId = String(req.query.processId ?? "");
  if (!processId) return res.status(400).json({ error: "processId required" });
  try {
    if (!(await ownsProcess(Number(userId), processId))) return res.status(404).json({ error: "Process not found" });
    const deps = await listDependencies(processId);
    return res.json({ success: true, dependencies: deps });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/registry ──────────────────────────────────────────────────
router.get("/registry", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const summary = await buildUBPESummary(Number(userId));
    const recent  = await db.select().from(processRegistry)
      .where(eq(processRegistry.userId, Number(userId)))
      .orderBy(sql`created_at DESC`).limit(10);
    return res.json({ success: true, summary, recentProcesses: recent });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/metrics ───────────────────────────────────────────────────
router.get("/metrics", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const processId = String(req.query.processId ?? "");
  if (!processId) return res.status(400).json({ error: "processId required" });
  try {
    if (!(await ownsProcess(Number(userId), processId))) return res.status(404).json({ error: "Process not found" });
    if (req.query.recompute === "true") {
      const result = await computeProcessMetrics(processId, Number(userId));
      return res.json({ success: true, ...result });
    }
    const metrics = await getMetrics(processId);
    return res.json({ success: true, metrics: metrics[0] ?? null });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/search ────────────────────────────────────────────────────
router.get("/search", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  const q = String(req.query.q ?? "");
  if (!q) return res.status(400).json({ error: "q required" });
  try {
    const results = await searchProcesses(Number(userId), q);
    return res.json({ success: true, results });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/snapshots ─────────────────────────────────────────────────
router.get("/snapshots", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const snapshots = await db.select().from(processSnapshots)
      .orderBy(sql`created_at DESC`).limit(20);
    return res.json({ success: true, snapshots });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─── GET /processes/diagnostics ───────────────────────────────────────────────
router.get("/diagnostics", async (req, res) => {
  const userId = await requireAuthActive(req, res);
  if (!userId) return;
  try {
    const processId = req.query.processId ? String(req.query.processId) : undefined;
    if (processId && !(await ownsProcess(Number(userId), processId))) return res.status(404).json({ error: "Process not found" });
    const diags = await getDiagnostics(
      processId,
      Number(userId),
    );
    return res.json({ success: true, diagnostics: diags });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;
