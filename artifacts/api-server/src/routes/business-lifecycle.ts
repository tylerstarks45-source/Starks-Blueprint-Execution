import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  BUSINESS_LIFECYCLE_BRANCH_TYPES,
  BUSINESS_LIFECYCLE_MODELS,
  businessLifecycleMetadata,
  configureBusinessLifecycleBranch,
  createBusinessLifecycle,
  getBusinessLifecycleDetail,
  listBusinessLifecycles,
  repeatBusinessLifecycle,
  runBusinessLifecycle,
} from "../lib/business-lifecycle";

const router: IRouter = Router();
const zerr = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
const createSchema = z.object({
  businessId: z.number().int().positive(),
  businessModel: z.enum(BUSINESS_LIFECYCLE_MODELS).optional(),
  objective: z.string().trim().min(10).max(2000),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
  sandbox: z.literal(true).optional(),
  production: z.literal(false).optional(),
  live: z.literal(false).optional(),
});
const runSchema = z.object({
  retry: z.boolean().optional(),
  production: z.literal(false).optional(),
  live: z.literal(false).optional(),
  dispatchLive: z.literal(false).optional(),
});
const repeatSchema = z.object({ execute: z.boolean().optional() });
const branchSchema = z.object({
  status: z.enum(["optional", "requested", "deferred", "cancelled"]).optional(),
  note: z.string().trim().max(800).optional(),
});

async function userIdOrNull(req: import("express").Request, res: import("express").Response): Promise<number | null> {
  return requireAuthActive(req, res);
}

function sendResult(res: import("express").Response, result: unknown, successStatus = 200): void {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: unknown; status?: unknown };
    res.status(typeof row.status === "number" ? row.status : 500).json({ error: String(row.error) });
    return;
  }
  res.status(successStatus).json(serialize(result));
}

router.get("/business-lifecycle/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize(businessLifecycleMetadata()));
});

router.get("/business-lifecycle/runs", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = typeof req.query["businessId"] === "string" && /^\d+$/.test(req.query["businessId"]) ? Number(req.query["businessId"]) : undefined;
  res.json(serialize({ lifecycles: await listBusinessLifecycles(userId, businessId) }));
});

router.post("/business-lifecycle/runs", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await createBusinessLifecycle(userId, parsed.data), 201);
});

router.get("/business-lifecycle/runs/:lifecycleRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getBusinessLifecycleDetail(userId, req.params["lifecycleRef"]!));
});

router.post("/business-lifecycle/runs/:lifecycleRef/run", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = runSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await runBusinessLifecycle(userId, req.params["lifecycleRef"]!, parsed.data));
});

router.post("/business-lifecycle/runs/:lifecycleRef/repeat", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = repeatSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await repeatBusinessLifecycle(userId, req.params["lifecycleRef"]!, parsed.data));
});

router.post("/business-lifecycle/runs/:lifecycleRef/branches/:branchType", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  if (!(BUSINESS_LIFECYCLE_BRANCH_TYPES as readonly string[]).includes(req.params["branchType"]!)) {
    res.status(400).json({ error: "Unsupported lifecycle branch type" });
    return;
  }
  const parsed = branchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  sendResult(res, await configureBusinessLifecycleBranch(userId, req.params["lifecycleRef"]!, req.params["branchType"]!, parsed.data));
});

export default router;
