import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  FACTORY_DEPLOYMENT_ADAPTERS,
  FACTORY_PRODUCT_TYPES,
  createFactoryBuild,
  createFactoryRevision,
  deployFactoryBuild,
  getFactoryBuildDetail,
  listFactoryBuilds,
  performFactoryMaintenance,
  rollbackFactoryDeployment,
  runFactoryBuild,
  stopFactoryDeployment,
  type FactoryDeploymentAdapter,
} from "../lib/software-factory";

const router: IRouter = Router();

const requirementsSchema = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
  try {
    if (JSON.stringify(value).length > 64_000) ctx.addIssue({ code: "custom", message: "requirements may not exceed 64KB when serialized" });
  } catch {
    ctx.addIssue({ code: "custom", message: "requirements must be JSON serializable" });
  }
});
const createSchema = z.object({
  projectId: z.number().int().positive(),
  productType: z.enum(FACTORY_PRODUCT_TYPES),
  name: z.string().trim().min(2).max(120),
  objective: z.string().trim().min(10).max(4000),
  requirements: requirementsSchema.default({}),
});
const revisionSchema = z.object({
  objective: z.string().trim().min(10).max(4000).optional(),
  requirements: requirementsSchema.optional(),
  changeSummary: z.string().trim().max(500).optional(),
});
const deploySchema = z.object({
  adapter: z.enum(["local_process", "sandbox_host"]),
});
const rollbackSchema = z.object({
  toVersion: z.string().trim().regex(/^\d+\.\d+\.\d+$/),
});
const maintenanceSchema = z.object({
  action: z.enum(["health_check", "restart"]),
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function sendServiceError(res: import("express").Response, result: unknown): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? 400).json({ error: row.error });
    return true;
  }
  return false;
}

router.get("/factory/adapters", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json({ adapters: FACTORY_DEPLOYMENT_ADAPTERS, productTypes: FACTORY_PRODUCT_TYPES });
});

router.post("/factory/builds", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await createFactoryBuild({ userId, ...parsed.data });
  if (sendServiceError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.get("/factory/builds", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = req.query.projectId == null ? undefined : Number(req.query.projectId);
  const businessId = req.query.businessId == null ? undefined : Number(req.query.businessId);
  if ((projectId != null && !Number.isInteger(projectId)) || (businessId != null && !Number.isInteger(businessId))) {
    res.status(400).json({ error: "projectId and businessId must be integers" });
    return;
  }
  res.json(serialize(await listFactoryBuilds(userId, { projectId, businessId })));
});

router.get("/factory/builds/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const buildId = Number(req.params.id);
  if (!Number.isInteger(buildId)) { res.status(400).json({ error: "Invalid build id" }); return; }
  const detail = await getFactoryBuildDetail(userId, buildId);
  if (!detail) { res.status(404).json({ error: "Build not found" }); return; }
  res.json(serialize(detail));
});

router.post("/factory/builds/:id/build", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const buildId = Number(req.params.id);
  if (!Number.isInteger(buildId)) { res.status(400).json({ error: "Invalid build id" }); return; }
  const result = await runFactoryBuild(userId, buildId);
  if (!result) { res.status(404).json({ error: "Build not found" }); return; }
  res.status(result.report.ok ? 200 : 422).json(serialize(result));
});

router.post("/factory/builds/:id/revisions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const buildId = Number(req.params.id);
  if (!Number.isInteger(buildId)) { res.status(400).json({ error: "Invalid build id" }); return; }
  const parsed = revisionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await createFactoryRevision({ userId, buildId, ...parsed.data });
  if (!result) { res.status(404).json({ error: "Build not found" }); return; }
  res.status(201).json(serialize(result));
});

router.post("/factory/builds/:id/deploy", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const buildId = Number(req.params.id);
  if (!Number.isInteger(buildId)) { res.status(400).json({ error: "Invalid build id" }); return; }
  const parsed = deploySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  try {
    const result = await deployFactoryBuild(userId, buildId, parsed.data.adapter as FactoryDeploymentAdapter);
    if (!result) { res.status(404).json({ error: "Build not found" }); return; }
    if (sendServiceError(res, result)) return;
    res.status(201).json(serialize(result));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Deployment failed" });
  }
});

router.post("/factory/builds/:id/maintenance", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const buildId = Number(req.params.id);
  if (!Number.isInteger(buildId)) { res.status(400).json({ error: "Invalid build id" }); return; }
  const parsed = maintenanceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await performFactoryMaintenance(userId, buildId, parsed.data.action);
  if (!result) { res.status(404).json({ error: "Build not found" }); return; }
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

router.post("/factory/deployments/:id/rollback", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const deploymentId = Number(req.params.id);
  if (!Number.isInteger(deploymentId)) { res.status(400).json({ error: "Invalid deployment id" }); return; }
  const parsed = rollbackSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  try {
    const result = await rollbackFactoryDeployment(userId, deploymentId, parsed.data.toVersion);
    if (!result) { res.status(404).json({ error: "Deployment not found" }); return; }
    if (sendServiceError(res, result)) return;
    res.status(201).json(serialize(result));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Rollback failed" });
  }
});

router.post("/factory/deployments/:id/stop", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const deploymentId = Number(req.params.id);
  if (!Number.isInteger(deploymentId)) { res.status(400).json({ error: "Invalid deployment id" }); return; }
  const result = await stopFactoryDeployment(userId, deploymentId);
  if (!result) { res.status(404).json({ error: "Deployment not found" }); return; }
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
});

export default router;
