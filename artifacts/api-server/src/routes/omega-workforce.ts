import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { decide } from "../lib/ash-control/policy";
import { serialize } from "../lib/serialize";
import {
  cancelOmegaTask,
  createOmegaTask,
  getOmegaCosts,
  getOmegaTask,
  getOmegaTelemetry,
  initializeOmegaWorkforce,
  listOmegaAgents,
  listOmegaTasks,
  omegaServiceError,
  omegaWorkforceMetadata,
  retryOmegaTask,
  setOmegaAgentStatus,
  setOmegaWorkforceStatus,
} from "../lib/omega-workforce";

const router: IRouter = Router();
const id = z.string().trim().min(1).max(200);
const jsonObject = z.record(z.string(), z.unknown());

const initializeSchema = z.object({}).optional();
const createTaskSchema = z.object({
  businessId: z.number().int().positive().optional(),
  departmentKey: z.string().trim().min(1).max(120),
  roleKey: id.optional(),
  title: z.string().trim().min(1).max(240),
  instructions: z.string().trim().min(1).max(4000),
  input: jsonObject.optional(),
  priority: z.number().int().min(0).max(100).optional(),
  dependsOn: z.array(id).max(20).optional(),
  capabilityRequirements: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  triggerType: z.enum(["manual", "scheduled", "event"]).optional(),
  triggerReference: z.string().trim().max(240).optional(),
  costBudgetCents: z.number().int().min(1).max(500).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  requiresReview: z.boolean().optional(),
  runAfterMs: z.number().int().min(0).max(86400000).optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: id,
});
const cancelSchema = z.object({ reason: z.string().trim().max(500).optional(), idempotencyKey: id });
const retrySchema = z.object({ idempotencyKey: id, acknowledgeUncertainty: z.boolean().optional() });
const statusSchema = z.object({ status: z.enum(["active", "paused", "disabled"]), reason: z.string().trim().max(500).optional() });
const agentStatusSchema = z.object({ status: z.enum(["active", "paused", "disabled"]), reason: z.string().trim().max(500).optional() });

async function handle(req: any, res: any, fn: (userId: number) => Promise<unknown>, mutate = false, authenticatedUserId?: number): Promise<void> {
  const userId = authenticatedUserId ?? await requireAuthActive(req, res);
  if (userId === null) return;
  if (mutate) {
    const control = await decide({ userId, businessId: null, kind: "build", interactive: true, clientTool: true });
    if (control.decision !== "allow") {
      res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
      return;
    }
  }
  try {
    const value = await fn(userId) as Record<string, unknown>;
    const statusCode = Number.isInteger(value?.statusCode) ? Number(value.statusCode) : 200;
    const body = { ...(value ?? {}) };
    delete body.statusCode;
    res.status(statusCode).json(serialize(body));
  } catch (error) {
    const service = omegaServiceError(error);
    if (service) res.status(service.status).json({ error: service.error });
    else {
      console.error("OMEGA route error", error);
      res.status(500).json({ error: "Internal server error" });
    }
  }
}


async function preauthenticate(req: any, res: any): Promise<number | null> {
  return requireAuthActive(req, res);
}

router.get("/omega/workforce/metadata", async (req, res): Promise<void> => {
  await handle(req, res, async () => omegaWorkforceMetadata());
});

router.post("/omega/workforce/initialize", async (req, res): Promise<void> => {
  const authUserId = await preauthenticate(req, res);
  if (authUserId === null) return;
  const parsed = initializeSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Invalid initialize payload" }); return; }
  await handle(req, res, (userId) => initializeOmegaWorkforce(userId), true, authUserId);
});

router.get("/omega/workforce/agents", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => listOmegaAgents(userId, {
    departmentKey: typeof req.query.departmentKey === "string" ? req.query.departmentKey : undefined,
    status: typeof req.query.status === "string" ? req.query.status : undefined,
    limit: typeof req.query.limit === "string" ? Number(req.query.limit) : undefined,
  }));
});


router.post("/omega/workforce/agents/:agentId/status", async (req, res): Promise<void> => {
  const authUserId = await preauthenticate(req, res);
  if (authUserId === null) return;
  const parsed = agentStatusSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "agent status must be active, paused or disabled" }); return; }
  await handle(req, res, (userId) => setOmegaAgentStatus(userId, req.params.agentId, parsed.data), true, authUserId);
});

router.post("/omega/workforce/tasks", async (req, res): Promise<void> => {
  const authUserId = await preauthenticate(req, res);
  if (authUserId === null) return;
  const parsed = createTaskSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") }); return; }
  await handle(req, res, async (userId) => {
    const result = await createOmegaTask(userId, parsed.data);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  }, true, authUserId);
});

router.get("/omega/workforce/tasks", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => listOmegaTasks(userId, {
    status: typeof req.query.status === "string" ? req.query.status : undefined,
    departmentKey: typeof req.query.departmentKey === "string" ? req.query.departmentKey : undefined,
    businessId: typeof req.query.businessId === "string" ? Number(req.query.businessId) : undefined,
    limit: typeof req.query.limit === "string" ? Number(req.query.limit) : undefined,
  }));
});

router.get("/omega/workforce/tasks/:taskId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaTask(userId, req.params.taskId));
});

router.post("/omega/workforce/tasks/:taskId/cancel", async (req, res): Promise<void> => {
  const authUserId = await preauthenticate(req, res);
  if (authUserId === null) return;
  const parsed = cancelSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "idempotencyKey is required" }); return; }
  await handle(req, res, (userId) => cancelOmegaTask(userId, req.params.taskId, parsed.data), true, authUserId);
});

router.post("/omega/workforce/tasks/:taskId/retry", async (req, res): Promise<void> => {
  const authUserId = await preauthenticate(req, res);
  if (authUserId === null) return;
  const parsed = retrySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "idempotencyKey is required" }); return; }
  await handle(req, res, (userId) => retryOmegaTask(userId, req.params.taskId, parsed.data), true, authUserId);
});

router.post("/omega/workforce/status", async (req, res): Promise<void> => {
  const authUserId = await preauthenticate(req, res);
  if (authUserId === null) return;
  const parsed = statusSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "status must be active, paused or disabled" }); return; }
  await handle(req, res, (userId) => setOmegaWorkforceStatus(userId, parsed.data), true, authUserId);
});

router.get("/omega/workforce/costs", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCosts(userId));
});

router.get("/omega/workforce/telemetry", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaTelemetry(userId));
});

export default router;
