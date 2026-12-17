import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  ENGINEERING_OPERATION_TYPES,
  archiveEngineeringWorkspace,
  createEngineeringWorkspace,
  executeEngineeringOperation,
  getEngineeringWorkspaceDetail,
  listEngineeringWorkspaces,
} from "../lib/software-engineering";

const router: IRouter = Router();

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(160),
  businessId: z.number().int().positive().optional(),
  projectId: z.number().int().positive().optional(),
  factoryBuildId: z.number().int().positive().optional(),
  repositoryUrl: z.string().trim().url().max(1000).optional(),
  branchName: z.string().trim().min(1).max(140).optional(),
  networkPolicy: z.enum(["isolated", "package-registry", "public-git"]).default("isolated"),
});

const executeSchema = z.object({
  operationType: z.enum(ENGINEERING_OPERATION_TYPES),
  input: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().trim().min(4).max(200).optional(),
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

router.post("/engineering/workspaces", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = createWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await createEngineeringWorkspace({ userId, ...parsed.data });
  if (sendServiceError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.get("/engineering/workspaces", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const businessId = req.query.businessId == null ? undefined : Number(req.query.businessId);
  if (businessId != null && !Number.isInteger(businessId)) { res.status(400).json({ error: "businessId must be an integer" }); return; }
  res.json(serialize({ workspaces: await listEngineeringWorkspaces(userId, businessId) }));
});

router.get("/engineering/workspaces/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const workspaceId = Number(req.params.id);
  if (!Number.isInteger(workspaceId)) { res.status(400).json({ error: "Invalid workspace id" }); return; }
  const detail = await getEngineeringWorkspaceDetail(userId, workspaceId);
  if (!detail) { res.status(404).json({ error: "Workspace not found" }); return; }
  res.json(serialize(detail));
});

router.post("/engineering/workspaces/:id/operations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const workspaceId = Number(req.params.id);
  if (!Number.isInteger(workspaceId)) { res.status(400).json({ error: "Invalid workspace id" }); return; }
  const parsed = executeSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await executeEngineeringOperation(userId, workspaceId, parsed.data.operationType, parsed.data.input, parsed.data.idempotencyKey);
  if (sendServiceError(res, result)) return;
  const status = result.operation?.status === "failed" ? 422 : 200;
  res.status(status).json(serialize(result));
});

router.post("/engineering/workspaces/:id/archive", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const workspaceId = Number(req.params.id);
  if (!Number.isInteger(workspaceId)) { res.status(400).json({ error: "Invalid workspace id" }); return; }
  const result = await archiveEngineeringWorkspace(userId, workspaceId);
  if (!result) { res.status(404).json({ error: "Workspace not found" }); return; }
  res.json(serialize(result));
});

export default router;
