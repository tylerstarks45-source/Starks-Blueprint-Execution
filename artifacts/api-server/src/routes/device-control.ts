import { Router, type IRouter, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  DEVICE_CONTROL_ACCESS_LEVELS,
  DEVICE_CONTROL_ACTIONS,
  DEVICE_CONTROL_PERMISSIONS,
  authenticateDeviceControlAgent,
  cancelDeviceControlJob,
  completeDeviceControlJob,
  createDeviceControlJob,
  createDeviceControlPairingCode,
  createDeviceControlSession,
  decideDeviceControlApproval,
  disconnectDeviceControlSession,
  emergencyStopDeviceControl,
  getDeviceControlCapabilities,
  getDeviceControlJob,
  getDeviceControlMetadata,
  getDeviceControlPermissions,
  getDeviceControlStatus,
  getDeviceScreenPreview,
  heartbeatDeviceControlAgent,
  listDeviceControlApprovals,
  listDeviceControlJobs,
  listDeviceControlSessions,
  pairDeviceControlAgent,
  pauseDeviceControlSession,
  pollDeviceControlJobs,
  reportDeviceControlCapabilityManifest,
  resumeDeviceControl,
  resumeDeviceControlSession,
  revokeDeviceControlAgent,
  revokeDeviceControlPermissions,
  routeDeviceExecution,
  terminateDeviceControlSession,
  upsertDeviceControlPermissions,
} from "../lib/device-control";

const router: IRouter = Router();
const jsonObject = z.record(z.string(), z.unknown());
const idempotencySchema = z.string().trim().min(4).max(200);
const publicIdSchema = z.string().trim().min(4).max(240);

const pairingLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many pairing attempts; try again shortly" },
});

const agentLimiter = rateLimit({
  windowMs: 60_000,
  limit: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many control agent requests; try again shortly" },
});

const pairingCodeSchema = z.object({
  deviceId: publicIdSchema,
});

const pairAgentSchema = z.object({
  code: z.string().trim().regex(/^dcp_[a-f0-9]{48}$/),
  deviceId: publicIdSchema,
  name: z.string().trim().min(2).max(200),
  metadata: jsonObject.optional(),
});

const createJobSchema = z.object({
  deviceId: publicIdSchema,
  actionType: z.enum(DEVICE_CONTROL_ACTIONS),
  payload: jsonObject.optional(),
  businessId: z.number().int().positive().optional(),
  projectId: z.union([z.string().trim().min(1).max(200), z.number().int().positive()]).optional(),
  sessionId: publicIdSchema.optional(),
  idempotencyKey: idempotencySchema,
});


const permissionGrantSchema = z.union([
  z.boolean(),
  z.object({
    enabled: z.boolean().optional(),
    approvalRequired: z.boolean().optional(),
    expiresAt: z.string().datetime().optional(),
  }),
]);

const permissionsSchema = z.object({
  accessLevel: z.number().int().min(0).max(4),
  permissions: z.record(z.enum(DEVICE_CONTROL_PERMISSIONS), permissionGrantSchema).optional(),
  allowedApplications: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  allowedFolders: z.array(z.string().trim().min(1).max(1024)).max(100).optional(),
  allowedDomains: z.array(z.string().trim().min(1).max(255)).max(100).optional(),
  businessAssignments: z.array(z.number().int().positive()).max(100).optional(),
  projectAssignments: z.array(z.union([z.number().int().positive(), z.string().trim().min(1).max(200)])).max(100).optional(),
  readOnly: z.boolean().optional(),
  requireInteractiveApproval: z.boolean().optional(),
  maxSessionMinutes: z.number().int().min(1).max(1440).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const revokePermissionsSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencySchema,
});

const createSessionSchema = z.object({
  deviceId: publicIdSchema,
  businessId: z.number().int().positive().optional(),
  accessLevel: z.number().int().min(0).max(4).optional(),
  expiresAt: z.string().datetime().optional(),
  metadata: jsonObject.optional(),
  idempotencyKey: idempotencySchema,
});

const sessionTransitionSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencySchema,
});

const approvalDecisionSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencySchema,
});

const capabilityManifestSchema = z.object({
  osType: z.string().trim().max(100).optional(),
  osVersion: z.string().trim().max(100).optional(),
  deviceType: z.string().trim().max(100).optional(),
  agentVersion: z.string().trim().max(100).optional(),
  capabilities: jsonObject.optional(),
  supportedActions: z.array(z.enum(DEVICE_CONTROL_ACTIONS)).max(200).optional(),
  unsupportedActions: z.array(z.enum(DEVICE_CONTROL_ACTIONS)).max(200).optional(),
  health: jsonObject.optional(),
});

const routeExecutionSchema = z.object({
  task: z.string().trim().min(1).max(1000),
  businessId: z.number().int().positive().optional(),
  nativeServiceAvailable: z.boolean().optional(),
  existingApiIntegrationAvailable: z.boolean().optional(),
  authorizedIntegrationAvailable: z.boolean().optional(),
  browserAuthorized: z.boolean().optional(),
  desktopAuthorized: z.boolean().optional(),
  specializedAgentAvailable: z.boolean().optional(),
  userActionRequired: z.boolean().optional(),
});

const cancelJobSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: idempotencySchema,
});

const stopSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const revokeAgentSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const completeJobSchema = z.object({
  status: z.enum(["succeeded", "failed", "cancelled"]),
  result: jsonObject.optional(),
  error: z.string().trim().max(1000).optional(),
});

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return null;
  }
  return parsed.data;
}

function sendServiceError(res: Response, result: unknown): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? 400).json({ error: row.error });
    return true;
  }
  return false;
}

function sendCreated(res: Response, result: unknown): void {
  const duplicate = result && typeof result === "object" && "duplicate" in result && result.duplicate === true;
  res.status(duplicate ? 200 : 201).json(serialize(result));
}

async function handle(req: import("express").Request, res: Response, work: (userId: number) => Promise<unknown>, created = false): Promise<void> {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const result = await work(userId);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

async function handleBody<T>(req: import("express").Request, res: Response, schema: z.ZodType<T>, work: (userId: number, input: T) => Promise<unknown>, created = false): Promise<void> {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const input = parseBody(schema, req.body, res);
  if (!input) return;
  const result = await work(userId, input);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

async function requireControlAgent(req: import("express").Request, res: Response): Promise<any | null> {
  const header = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    res.status(401).json({ error: "Control agent bearer token required" });
    return null;
  }
  const agent = await authenticateDeviceControlAgent(match[1]);
  if (!agent) {
    res.status(401).json({ error: "Control agent token is invalid or revoked" });
    return null;
  }
  return agent;
}

async function handleAgent(req: import("express").Request, res: Response, work: (agent: any) => Promise<unknown>, created = false): Promise<void> {
  const agent = await requireControlAgent(req, res);
  if (!agent) return;
  const result = await work(agent);
  if (sendServiceError(res, result)) return;
  if (created) sendCreated(res, result);
  else res.json(serialize(result));
}

async function handleAgentBody<T>(req: import("express").Request, res: Response, schema: z.ZodType<T>, work: (agent: any, input: T) => Promise<unknown>): Promise<void> {
  const agent = await requireControlAgent(req, res);
  if (!agent) return;
  const input = parseBody(schema, req.body, res);
  if (!input) return;
  const result = await work(agent, input);
  if (sendServiceError(res, result)) return;
  res.json(serialize(result));
}

function queryString(req: import("express").Request, name: string): string | undefined {
  const value = req.query[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

router.post("/devices/control/pairing-codes", async (req, res): Promise<void> => {
  await handleBody(req, res, pairingCodeSchema, (userId, input) => createDeviceControlPairingCode(userId, input), true);
});

router.post("/devices/control/agent/pair", pairingLimiter, async (req, res): Promise<void> => {
  const input = parseBody(pairAgentSchema, req.body, res);
  if (!input) return;
  const result = await pairDeviceControlAgent(input);
  if (sendServiceError(res, result)) return;
  sendCreated(res, result);
});

router.get("/devices/control/status", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getDeviceControlStatus(userId));
});

router.post("/devices/control/emergency-stop", async (req, res): Promise<void> => {
  await handleBody(req, res, stopSchema, (userId, input) => emergencyStopDeviceControl(userId, input));
});

router.post("/devices/control/resume", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => resumeDeviceControl(userId));
});

router.post("/devices/control/jobs", async (req, res): Promise<void> => {
  await handleBody(req, res, createJobSchema, (userId, input) => createDeviceControlJob(userId, input), true);
});

router.get("/devices/control/jobs", async (req, res): Promise<void> => {
  const status = queryString(req, "status");
  const limitValue = queryString(req, "limit");
  const limit = limitValue ? Number(limitValue) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
    res.status(400).json({ error: "limit must be an integer between 1 and 200" });
    return;
  }
  const businessValue = queryString(req, "businessId");
  const businessId = businessValue ? Number(businessValue) : undefined;
  if (businessValue && (!Number.isInteger(businessId) || businessId! <= 0)) {
    res.status(400).json({ error: "businessId must be a positive integer" });
    return;
  }
  await handle(req, res, (userId) => listDeviceControlJobs(userId, {
    deviceId: queryString(req, "deviceId"),
    status,
    businessId,
    limit,
  }));
});

router.get("/devices/control/jobs/:jobId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getDeviceControlJob(userId, req.params.jobId));
});

router.post("/devices/control/jobs/:jobId/cancel", async (req, res): Promise<void> => {
  await handleBody(req, res, cancelJobSchema, (userId, input) => cancelDeviceControlJob(userId, req.params.jobId, input));
});

router.post("/devices/control/agents/:agentId/revoke", async (req, res): Promise<void> => {
  await handleBody(req, res, revokeAgentSchema, (userId, input) => revokeDeviceControlAgent(userId, req.params.agentId, input));
});

router.post("/devices/control/agent/heartbeat", agentLimiter, async (req, res): Promise<void> => {
  await handleAgent(req, res, (agent) => heartbeatDeviceControlAgent(agent));
});

router.post("/devices/control/agent/poll", agentLimiter, async (req, res): Promise<void> => {
  await handleAgent(req, res, (agent) => pollDeviceControlJobs(agent));
});

router.post("/devices/control/agent/jobs/:jobId/result", agentLimiter, async (req, res): Promise<void> => {
  await handleAgentBody(req, res, completeJobSchema, (agent, input) => completeDeviceControlJob(agent, req.params.jobId as string, input));
});

router.get("/devices/control/metadata", async (req, res): Promise<void> => {
  await handle(req, res, () => getDeviceControlMetadata());
});

router.get("/devices/:deviceId/control/capabilities", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getDeviceControlCapabilities(userId, req.params.deviceId));
});

router.get("/devices/:deviceId/control/screen-preview", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getDeviceScreenPreview(userId, req.params.deviceId));
});

router.put("/devices/:deviceId/control/permissions", async (req, res): Promise<void> => {
  await handleBody(req, res, permissionsSchema, (userId, input) => upsertDeviceControlPermissions(userId, req.params.deviceId, input));
});

router.get("/devices/:deviceId/control/permissions", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getDeviceControlPermissions(userId, req.params.deviceId));
});

router.post("/devices/:deviceId/control/permissions/revoke", async (req, res): Promise<void> => {
  await handleBody(req, res, revokePermissionsSchema, (userId, input) => revokeDeviceControlPermissions(userId, req.params.deviceId, input));
});

router.post("/devices/control/sessions", async (req, res): Promise<void> => {
  await handleBody(req, res, createSessionSchema, (userId, input) => createDeviceControlSession(userId, input), true);
});

router.get("/devices/control/sessions", async (req, res): Promise<void> => {
  const limitValue = queryString(req, "limit");
  const limit = limitValue ? Number(limitValue) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
    res.status(400).json({ error: "limit must be an integer between 1 and 200" });
    return;
  }
  const businessValue = queryString(req, "businessId");
  const businessId = businessValue ? Number(businessValue) : undefined;
  if (businessValue && (!Number.isInteger(businessId) || businessId! <= 0)) {
    res.status(400).json({ error: "businessId must be a positive integer" });
    return;
  }
  await handle(req, res, (userId) => listDeviceControlSessions(userId, {
    deviceId: queryString(req, "deviceId"),
    status: queryString(req, "status"),
    businessId,
    limit,
  }));
});

router.post("/devices/control/sessions/:sessionId/pause", async (req, res): Promise<void> => {
  await handleBody(req, res, sessionTransitionSchema, (userId, input) => pauseDeviceControlSession(userId, req.params.sessionId, input));
});

router.post("/devices/control/sessions/:sessionId/resume", async (req, res): Promise<void> => {
  await handleBody(req, res, sessionTransitionSchema, (userId, input) => resumeDeviceControlSession(userId, req.params.sessionId, input));
});

router.post("/devices/control/sessions/:sessionId/terminate", async (req, res): Promise<void> => {
  await handleBody(req, res, sessionTransitionSchema, (userId, input) => terminateDeviceControlSession(userId, req.params.sessionId, input));
});

router.post("/devices/control/sessions/:sessionId/disconnect", async (req, res): Promise<void> => {
  await handleBody(req, res, sessionTransitionSchema, (userId, input) => disconnectDeviceControlSession(userId, req.params.sessionId, input));
});

router.get("/devices/control/approvals", async (req, res): Promise<void> => {
  const limitValue = queryString(req, "limit");
  const limit = limitValue ? Number(limitValue) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
    res.status(400).json({ error: "limit must be an integer between 1 and 200" });
    return;
  }
  await handle(req, res, (userId) => listDeviceControlApprovals(userId, {
    deviceId: queryString(req, "deviceId"),
    status: queryString(req, "status"),
    limit,
  }));
});

router.post("/devices/control/approvals/:approvalId/approve", async (req, res): Promise<void> => {
  await handleBody(req, res, approvalDecisionSchema, (userId, input) => decideDeviceControlApproval(userId, req.params.approvalId, "approved", input));
});

router.post("/devices/control/approvals/:approvalId/deny", async (req, res): Promise<void> => {
  await handleBody(req, res, approvalDecisionSchema, (userId, input) => decideDeviceControlApproval(userId, req.params.approvalId, "denied", input));
});

router.post("/devices/control/route", async (req, res): Promise<void> => {
  await handleBody(req, res, routeExecutionSchema, (userId, input) => routeDeviceExecution(userId, input));
});

router.post("/devices/control/agent/capabilities", agentLimiter, async (req, res): Promise<void> => {
  await handleAgentBody(req, res, capabilityManifestSchema, (agent, input) => reportDeviceControlCapabilityManifest(agent, input));
});

export default router;
