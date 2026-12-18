import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { decide } from "../lib/ash-control/policy";
import { serialize } from "../lib/serialize";
import { omegaServiceError } from "../lib/omega-workforce";
import {
  coordinateAshPriority,
  delegateAshTask,
  discoverOmegaCapabilities,
  getOmegaCommunicationRequest,
  getOmegaCommunications,
  getOmegaCommunicationEvents,
  inspectAshEvidence,
  monitorAshTask,
  omegaCommunicationMetadata,
  omegaServiceHeartbeat,
  rejectAshResult,
  requestAshCorrection,
  retryOmegaCommunication,
  reviewAshResult,
} from "../lib/omega-workforce/communication";
import {
  assignOmegaOwnerTask,
  cancelOmegaOwnerTask,
  controlOmegaOwnerAgent,
  decideOmegaPermission,
  emergencyStopOmegaOwnerWorkforce,
  getOmegaAgentDirectory,
  getOmegaAgentsByActivity,
  getOmegaApprovals,
  getOmegaAuditHistory,
  getOmegaBudgets,
  getOmegaCurrentActivity,
  getOmegaCurrentTasks,
  getOmegaDepartments,
  getOmegaEngineeringProgress,
  getOmegaModelUsage,
  getOmegaOwnerCosts,
  getOmegaOwnerOverview,
  getOmegaOwnerTelemetry,
  getOmegaQualityScores,
  getOmegaQueues,
  getOmegaRepositoryActivity,
  getOmegaSecurityFindings,
  getOmegaWorkByStatus,
  pauseOmegaOwnerWorkforce,
  resumeOmegaOwnerWorkforce,
  retryOmegaOwnerTask,
  setOmegaDepartmentControl,
} from "../lib/omega-workforce/owner-control";

const router: IRouter = Router();
const id = z.string().trim().min(1).max(200);
const jsonObject = z.record(z.string(), z.unknown());

const heartbeatSchema = z.object({ idempotencyKey: id, metadata: jsonObject.optional() });
const discoverSchema = z.object({ idempotencyKey: id });
const delegateSchema = z.object({
  businessId: z.number().int().positive().optional(),
  departmentKey: z.string().trim().min(1).max(120),
  roleKey: id.optional(),
  title: z.string().trim().min(1).max(240),
  instructions: z.string().trim().min(1).max(4000),
  input: jsonObject.optional(),
  priority: z.number().int().min(0).max(100).optional(),
  dependsOn: z.array(id).max(20).optional(),
  capabilityRequirements: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  costBudgetCents: z.number().int().min(1).max(500).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  requiresReview: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: id,
});
const taskOperationSchema = z.object({ taskId: id, idempotencyKey: id });
const reviewSchema = z.object({ taskId: id, idempotencyKey: id, decision: z.enum(["approved", "needs_correction", "rejected"]).optional(), findings: z.array(z.unknown()).max(20).optional(), qualityScore: z.number().min(0).max(100).optional() });
const correctionSchema = z.object({ taskId: id, idempotencyKey: id, correctionInstructions: z.string().trim().min(1).max(4000), priority: z.number().int().min(0).max(100).optional() });
const prioritySchema = z.object({ taskId: id, idempotencyKey: id, priority: z.number().int().min(0).max(100) });
const ownerTaskSchema = delegateSchema.omit({ timeoutMs: true }).extend({ triggerType: z.enum(["manual", "scheduled", "event"]).optional(), triggerReference: z.string().trim().max(240).optional(), runAfterMs: z.number().int().min(0).max(86400000).optional() });
const ownerCancelSchema = z.object({ reason: z.string().trim().max(500).optional(), idempotencyKey: id });
const controlSchema = z.object({ status: z.enum(["active", "paused", "disabled"]), reason: z.string().trim().max(500).optional() });
const permissionDecisionSchema = z.object({ decision: z.enum(["approved", "denied"]), reason: z.string().trim().max(500).optional(), idempotencyKey: id });
const emergencySchema = z.object({ reason: z.string().trim().max(500).optional(), idempotencyKey: id });
const retrySchema = z.object({ idempotencyKey: id });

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
      console.error("OMEGA communication/owner route error", error);
      res.status(500).json({ error: "Internal server error" });
    }
  }
}

async function mutation<T>(req: any, res: any, schema: z.ZodType<T>, fn: (userId: number, input: T) => Promise<unknown>): Promise<void> {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null) return;
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
    return;
  }
  await handle(req, res, (userId) => fn(userId, parsed.data), true, authUserId);
}

function numberQuery(value: unknown): number | undefined {
  return typeof value === "string" && value ? Number(value) : undefined;
}

// ASH-OMEGA authenticated service communication contracts.
router.get("/omega/communication/metadata", async (req, res): Promise<void> => {
  await handle(req, res, async () => omegaCommunicationMetadata());
});

router.post("/omega/communication/ash/discover", async (req, res): Promise<void> => {
  await mutation(req, res, discoverSchema, (userId, input) => discoverOmegaCapabilities(userId, input));
});

router.post("/omega/communication/ash/delegate", async (req, res): Promise<void> => {
  await mutation(req, res, delegateSchema, async (userId, input) => {
    const result = await delegateAshTask(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/omega/communication/ash/monitor", async (req, res): Promise<void> => {
  await mutation(req, res, taskOperationSchema, (userId, input) => monitorAshTask(userId, input));
});

router.post("/omega/communication/ash/inspect", async (req, res): Promise<void> => {
  await mutation(req, res, taskOperationSchema, (userId, input) => inspectAshEvidence(userId, input));
});

router.post("/omega/communication/ash/review", async (req, res): Promise<void> => {
  await mutation(req, res, reviewSchema, (userId, input) => reviewAshResult(userId, { ...input, decision: input.decision ?? "approved" }));
});

router.post("/omega/communication/ash/corrections", async (req, res): Promise<void> => {
  await mutation(req, res, correctionSchema, async (userId, input) => {
    const result = await requestAshCorrection(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/omega/communication/ash/reject", async (req, res): Promise<void> => {
  await mutation(req, res, taskOperationSchema.extend({ findings: z.array(z.unknown()).max(20).optional(), qualityScore: z.number().min(0).max(100).optional() }), (userId, input) => rejectAshResult(userId, input));
});

router.post("/omega/communication/ash/priority", async (req, res): Promise<void> => {
  await mutation(req, res, prioritySchema, (userId, input) => coordinateAshPriority(userId, input));
});

router.post("/omega/communication/services/:serviceKey/heartbeat", async (req, res): Promise<void> => {
  await mutation(req, res, heartbeatSchema, (userId, input) => omegaServiceHeartbeat(userId, req.params.serviceKey, input));
});

router.post("/omega/communication/requests/:requestId/retry", async (req, res): Promise<void> => {
  await mutation(req, res, retrySchema, (userId, input) => retryOmegaCommunication(userId, req.params.requestId, input));
});

router.get("/omega/communication/requests", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCommunications(userId, {
    status: typeof req.query.status === "string" ? req.query.status : undefined,
    requestType: typeof req.query.requestType === "string" ? req.query.requestType : undefined,
    limit: numberQuery(req.query.limit),
  }));
});

router.get("/omega/communication/requests/:requestId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCommunicationRequest(userId, req.params.requestId));
});

router.get("/omega/communication/events", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCommunicationEvents(userId, { taskDbId: numberQuery(req.query.taskDbId), limit: numberQuery(req.query.limit) }));
});

// Owner-only OMEGA command panel backend contracts.
router.get("/omega/owner/overview", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaOwnerOverview(userId));
});

router.get("/omega/owner/agents", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaAgentDirectory(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/agents/active", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaAgentsByActivity(userId, "active", { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/agents/idle", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaAgentsByActivity(userId, "idle", { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/departments", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaDepartments(userId));
});

router.get("/omega/owner/tasks/current", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCurrentTasks(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/activity/current", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCurrentActivity(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/queues", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaQueues(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/work/completed", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaWorkByStatus(userId, "completed", { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/work/failed", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaWorkByStatus(userId, "failed", { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/engineering-progress", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaEngineeringProgress(userId));
});

router.get("/omega/owner/repository-activity", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaRepositoryActivity(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/communications", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaCommunications(userId, {
    status: typeof req.query.status === "string" ? req.query.status : undefined,
    requestType: typeof req.query.requestType === "string" ? req.query.requestType : undefined,
    limit: numberQuery(req.query.limit),
  }));
});

router.get("/omega/owner/quality-scores", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaQualityScores(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/model-usage", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaModelUsage(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/costs", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaOwnerCosts(userId));
});

router.get("/omega/owner/budgets", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaBudgets(userId));
});

router.get("/omega/owner/security-findings", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaSecurityFindings(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/approvals", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaApprovals(userId, { status: typeof req.query.status === "string" ? req.query.status : undefined, limit: numberQuery(req.query.limit) }));
});

router.post("/omega/owner/approvals/:permissionRequestId/decision", async (req, res): Promise<void> => {
  await mutation(req, res, permissionDecisionSchema, (userId, input) => decideOmegaPermission(userId, req.params.permissionRequestId, input));
});

router.post("/omega/owner/tasks", async (req, res): Promise<void> => {
  await mutation(req, res, ownerTaskSchema, async (userId, input) => {
    const result = await assignOmegaOwnerTask(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/omega/owner/tasks/:taskId/cancel", async (req, res): Promise<void> => {
  await mutation(req, res, ownerCancelSchema, (userId, input) => cancelOmegaOwnerTask(userId, req.params.taskId, input));
});

router.post("/omega/owner/tasks/:taskId/retry", async (req, res): Promise<void> => {
  await mutation(req, res, retrySchema, (userId, input) => retryOmegaOwnerTask(userId, req.params.taskId, input));
});

router.post("/omega/owner/departments/:departmentKey/controls", async (req, res): Promise<void> => {
  await mutation(req, res, controlSchema, (userId, input) => setOmegaDepartmentControl(userId, req.params.departmentKey, input));
});

router.post("/omega/owner/agents/:agentId/controls", async (req, res): Promise<void> => {
  await mutation(req, res, controlSchema, (userId, input) => controlOmegaOwnerAgent(userId, req.params.agentId, input));
});

router.post("/omega/owner/workforce/pause", async (req, res): Promise<void> => {
  await mutation(req, res, z.object({ reason: z.string().trim().max(500).optional() }), (userId, input) => pauseOmegaOwnerWorkforce(userId, input));
});

router.post("/omega/owner/workforce/resume", async (req, res): Promise<void> => {
  await mutation(req, res, z.object({ reason: z.string().trim().max(500).optional() }), (userId, input) => resumeOmegaOwnerWorkforce(userId, input));
});

router.post("/omega/owner/workforce/emergency-stop", async (req, res): Promise<void> => {
  await mutation(req, res, emergencySchema, (userId, input) => emergencyStopOmegaOwnerWorkforce(userId, input));
});

router.get("/omega/owner/audit-history", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaAuditHistory(userId, { limit: numberQuery(req.query.limit) }));
});

router.get("/omega/owner/telemetry", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOmegaOwnerTelemetry(userId));
});

export default router;
