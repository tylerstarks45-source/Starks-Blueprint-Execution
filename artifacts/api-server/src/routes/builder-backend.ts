import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import type { EngineeringOperationType } from "../lib/software-engineering";
import {
  addBuilderTask,
  builderVisualizationMetadata,
  controlBuilderSession,
  createBuilderProject,
  decideBuilderApproval,
  deployBuilderProject,
  executeBuilderOperation,
  getBuilderGitSummary,
  getBuilderSession,
  getBuilderState,
  listBuilderFiles,
  listBuilderProjects,
  readBuilderFile,
  rollbackBuilderDeployment,
  runBuilderResearch,
  sendBuilderChat,
  startBuilderSession,
  updateBuilderSettings,
  updateBuilderTaskStatus,
  writeBuilderFile,
} from "../lib/builder-backend";
import { defineIntegration, listIntegrationVersions, rollbackIntegration, revokeIntegration, setIntegrationStatus, testIntegration } from "../lib/custom-integrations";

const router: IRouter = Router();

const createProjectSchema = z.object({
  name: z.string().trim().min(2).max(160),
  projectType: z.enum(["website", "crm", "automation", "dashboard", "saas", "custom"]),
  businessId: z.number().int().positive().optional(),
  description: z.string().trim().max(4000).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
});

const startSessionSchema = z.object({
  projectId: z.number().int().positive(),
  businessId: z.number().int().positive().optional(),
  agentMode: z.string().trim().max(60).optional(),
  model: z.string().trim().max(180).optional(),
  reasoning: z.record(z.string(), z.unknown()).optional(),
  repositoryUrl: z.string().url().max(1000).optional(),
});

const writeFileSchema = z.object({
  path: z.string().trim().min(1).max(500),
  content: z.string().max(256 * 1024).optional(),
  append: z.string().max(256 * 1024).optional(),
  replacements: z.array(z.object({ find: z.string().min(1).max(20_000), replace: z.string().max(20_000) })).max(20).optional(),
}).refine((value) => value.content !== undefined || value.append !== undefined || Boolean(value.replacements?.length), "content, append or replacements is required");

const operationInputSchema = z.record(z.string(), z.unknown());

function idParam(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function zerr(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function sendError(res: import("express").Response, result: unknown, fallback = 400): boolean {
  if (result && typeof result === "object" && "error" in result) {
    const row = result as { error: string; status?: number };
    res.status(row.status ?? fallback).json({ error: row.error });
    return true;
  }
  return false;
}

async function stateOr404(userId: number, sessionId: number, res: import("express").Response) {
  const state = await getBuilderState(userId, sessionId);
  if (!state) {
    res.status(404).json({ error: "Builder session not found" });
    return null;
  }
  return state;
}


function integrationInSession(state: Awaited<ReturnType<typeof getBuilderState>>, integrationId: number): boolean {
  const rows = (state?.integrations ?? []) as Array<{ id: number }>;
  const row = rows.find((integration) => integration.id === integrationId);
  return Boolean(row);
}


async function runOperation(req: import("express").Request, res: import("express").Response, type: EngineeringOperationType, rawInput?: Record<string, unknown>) {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const parsedInput = operationInputSchema.safeParse(rawInput ?? req.body ?? {});
  if (!parsedInput.success) { res.status(400).json({ error: zerr(parsedInput.error) }); return; }
  const input = parsedInput.data;
  const result = await executeBuilderOperation(userId, sessionId, type, input, typeof input.idempotencyKey === "string" ? input.idempotencyKey : undefined);
  if (sendError(res, result)) return;
  const status = (result as { operation?: { status?: string } }).operation?.status === "failed" ? 422 : 200;
  res.status(status).json(serialize(result));
}

router.post("/projects", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await createBuilderProject(userId, parsed.data);
  if (sendError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.get("/projects", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const businessId = req.query.businessId == null ? undefined : idParam(req.query.businessId);
  if (req.query.businessId != null && !businessId) { res.status(400).json({ error: "businessId must be a positive integer" }); return; }
  res.json(serialize({ projects: await listBuilderProjects(userId, businessId ?? undefined) }));
});

router.post("/sessions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = startSessionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await startBuilderSession(userId, parsed.data);
  if (sendError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.get("/sessions/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const session = sessionId ? await getBuilderSession(userId, sessionId) : null;
  if (!session) { res.status(404).json({ error: "Builder session not found" }); return; }
  res.json(serialize({ session, persistent: true, recoverable: true }));
});

router.get("/sessions/:id/state", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (state) res.json(serialize(state));
});

router.post("/sessions/:id/chat", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const parsed = z.object({ message: z.string().trim().min(1).max(12_000) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await sendBuilderChat(userId, sessionId, parsed.data.message);
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.get("/sessions/:id/files", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const listing = await listBuilderFiles(userId, sessionId);
  if (!listing) { res.status(404).json({ error: "Builder session not found" }); return; }
  res.json(serialize(listing));
});

router.get("/sessions/:id/files/search", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const listing = await listBuilderFiles(userId, sessionId, String(req.query.q ?? ""));
  if (!listing) { res.status(404).json({ error: "Builder session not found" }); return; }
  res.json(serialize({ query: String(req.query.q ?? ""), ...listing }));
});

router.get("/sessions/:id/files/content", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const relativePath = String(req.query.path ?? "");
  if (!sessionId || !relativePath) { res.status(400).json({ error: "session id and path are required" }); return; }
  const file = await readBuilderFile(userId, sessionId, relativePath);
  if (!file) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, file)) return;
  res.json(serialize(file));
});

router.post("/sessions/:id/files", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const parsed = writeFileSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await writeBuilderFile(userId, sessionId, parsed.data);
  if (sendError(res, result)) return;
  res.status((result as { operation?: { status?: string } }).operation?.status === "failed" ? 422 : 200).json(serialize(result));
});

router.get("/sessions/:id/editor", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const relativePath = String(req.query.path ?? "");
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  if (!relativePath) {
    const state = await stateOr404(userId, sessionId, res);
    if (state) res.json(serialize(state.codeEditor));
    return;
  }
  const file = await readBuilderFile(userId, sessionId, relativePath);
  if (!file) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, file)) return;
  const extension = relativePath.split(".").pop()?.toLowerCase() ?? "text";
  res.json(serialize({ file, language: extension, readonly: false, diagnostics: [] }));
});

router.get("/sessions/:id/repository", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (state) res.json(serialize(state.repository));
});

router.get("/sessions/:id/git/history", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const summary = await getBuilderGitSummary(userId, sessionId);
  if (!summary) { res.status(404).json({ error: "Builder session not found" }); return; }
  res.json(serialize(summary));
});
router.post("/sessions/:id/git/branches", async (req, res): Promise<void> => runOperation(req, res, "git_branch", { branchName: String((req.body ?? {}).branchName ?? "") }));
router.post("/sessions/:id/git/commits", async (req, res): Promise<void> => runOperation(req, res, "git_commit", { message: String((req.body ?? {}).message ?? "Builder checkpoint") }));
router.post("/sessions/:id/terminal", async (req, res): Promise<void> => runOperation(req, res, "run_terminal"));
router.post("/sessions/:id/plans", async (req, res): Promise<void> => runOperation(req, res, "plan_implementation"));
router.post("/sessions/:id/previews", async (req, res): Promise<void> => runOperation(req, res, "start_preview"));
router.post("/sessions/:id/browser-tests", async (req, res): Promise<void> => runOperation(req, res, "browser_test"));
router.post("/sessions/:id/tests", async (req, res): Promise<void> => runOperation(req, res, "run_tests"));
router.post("/sessions/:id/debug", async (req, res): Promise<void> => runOperation(req, res, "debug_failure"));
router.post("/sessions/:id/review", async (req, res): Promise<void> => runOperation(req, res, "review_code"));
router.post("/sessions/:id/security-scan", async (req, res): Promise<void> => runOperation(req, res, "security_scan"));
router.post("/sessions/:id/performance-review", async (req, res): Promise<void> => runOperation(req, res, "performance_review"));
router.post("/sessions/:id/operations/:type", async (req, res): Promise<void> => {
  const type = String(req.params.type) as EngineeringOperationType;
  await runOperation(req, res, type);
});

router.post("/sessions/:id/tasks", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const parsed = z.object({ title: z.string().trim().min(2).max(240), instructions: z.string().trim().max(4000).optional(), ownerApprovalRequired: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await addBuilderTask(userId, sessionId, parsed.data);
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  res.status(201).json(serialize(result));
});


router.patch("/sessions/:id/tasks/:taskId", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const taskId = String(req.params.taskId ?? "");
  const status = String((req.body ?? {}).status ?? "");
  if (!sessionId || !taskId || !["queued", "running", "completed", "cancelled", "failed"].includes(status)) { res.status(400).json({ error: "session id, task id and valid status are required" }); return; }
  const result = await updateBuilderTaskStatus(userId, sessionId, taskId, status as "queued" | "running" | "completed" | "cancelled" | "failed");
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.get("/sessions/:id/tasks", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (state) res.json(serialize({ tasks: state.tasks }));
});

router.get("/sessions/:id/activity", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (state) res.json(serialize({ agentActivity: state.agentActivity, liveBuildProgress: state.liveBuildProgress }));
});

router.post("/sessions/:id/research", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const parsed = z.object({ topic: z.string().trim().min(3).max(4000) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await runBuilderResearch(userId, sessionId, parsed.data.topic);
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.post("/sessions/:id/deploy", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const adapter = (req.body ?? {}).adapter === "sandbox_host" ? "sandbox_host" : "local_process";
  const result = await deployBuilderProject(userId, sessionId, adapter);
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.post("/sessions/:id/rollback", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const deploymentId = idParam((req.body ?? {}).deploymentId);
  const toVersion = String((req.body ?? {}).toVersion ?? "");
  if (!sessionId || !deploymentId || !/^\d+\.\d+\.\d+$/.test(toVersion)) { res.status(400).json({ error: "session id, deploymentId and semver toVersion are required" }); return; }
  const result = await rollbackBuilderDeployment(userId, sessionId, deploymentId, toVersion);
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.put("/sessions/:id/settings", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const parsed = z.object({
    model: z.string().trim().max(180).nullable().optional(),
    agentMode: z.string().trim().max(60).optional(),
    reasoning: z.record(z.string(), z.unknown()).optional(),
    selectedFile: z.string().trim().max(500).nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  const result = await updateBuilderSettings(userId, sessionId, parsed.data);
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  res.json(serialize({ session: result }));
});

for (const section of ["errors", "version-history", "checkpoints", "cost", "integrations", "connections", "approvals"] as const) {
  router.get(`/sessions/:id/${section}`, async (req, res): Promise<void> => {
    const userId = await requireAuthActive(req, res);
    if (userId === null) return;
    const sessionId = idParam(req.params.id);
    if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
    const state = await stateOr404(userId, sessionId, res);
    if (!state) return;
    const key = section === "cost" ? "costTracking" : section === "version-history" ? "versionHistory" : section === "connections" ? "universalConnections" : section;
    res.json(serialize({ [section]: state[key as keyof typeof state] }));
  });
}


router.post("/sessions/:id/integrations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (!state) return;
  const body = { ...(req.body ?? {}), businessId: state.session.businessId ?? (req.body ?? {}).businessId ?? null };
  const result = await defineIntegration(userId, body);
  if (sendError(res, result)) return;
  res.status(201).json(serialize(result));
});

router.post("/sessions/:id/integrations/:integrationId/test", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const integrationId = idParam(req.params.integrationId);
  if (!sessionId || !integrationId) { res.status(400).json({ error: "session id and integration id are required" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (!state) return;
  if (!integrationInSession(state, integrationId)) { res.status(404).json({ error: "Integration not found in the selected Builder context" }); return; }
  const result = await testIntegration(userId, integrationId, typeof (req.body ?? {}).action === "string" ? (req.body ?? {}).action : undefined, ((req.body ?? {}).params ?? {}) as Record<string, unknown>, true);
  if (!result) { res.status(404).json({ error: "Integration not found" }); return; }
  res.json(serialize(result));
});

router.post("/sessions/:id/integrations/:integrationId/status", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const integrationId = idParam(req.params.integrationId);
  const status = String((req.body ?? {}).status ?? "");
  if (!sessionId || !integrationId || !["approved", "disabled"].includes(status)) { res.status(400).json({ error: "session id, integration id and approved/disabled status are required" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (!state) return;
  if (!integrationInSession(state, integrationId)) { res.status(404).json({ error: "Integration not found in the selected Builder context" }); return; }
  const result = await setIntegrationStatus(userId, integrationId, status as "approved" | "disabled");
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.get("/sessions/:id/integrations/:integrationId/versions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const integrationId = idParam(req.params.integrationId);
  if (!sessionId || !integrationId) { res.status(400).json({ error: "session id and integration id are required" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (!state) return;
  if (!integrationInSession(state, integrationId)) { res.status(404).json({ error: "Integration not found in the selected Builder context" }); return; }
  const rows = await listIntegrationVersions(userId, integrationId);
  if (!rows) { res.status(404).json({ error: "Integration not found" }); return; }
  res.json(serialize({ versions: rows }));
});

router.post("/sessions/:id/integrations/:integrationId/rollback", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const integrationId = idParam(req.params.integrationId);
  const version = idParam((req.body ?? {}).version);
  if (!sessionId || !integrationId || !version) { res.status(400).json({ error: "session id, integration id and version are required" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (!state) return;
  if (!integrationInSession(state, integrationId)) { res.status(404).json({ error: "Integration not found in the selected Builder context" }); return; }
  const result = await rollbackIntegration(userId, integrationId, version);
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.post("/sessions/:id/integrations/:integrationId/revoke", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const integrationId = idParam(req.params.integrationId);
  if (!sessionId || !integrationId) { res.status(400).json({ error: "session id and integration id are required" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (!state) return;
  if (!integrationInSession(state, integrationId)) { res.status(404).json({ error: "Integration not found in the selected Builder context" }); return; }
  const result = await revokeIntegration(userId, integrationId);
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.post("/sessions/:id/approvals/:approvalId/decision", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const approvalId = idParam(req.params.approvalId);
  const decision = String((req.body ?? {}).decision ?? "");
  if (!sessionId || !approvalId || !["approve", "reject"].includes(decision)) { res.status(400).json({ error: "session id, approval id and approve/reject decision are required" }); return; }
  const result = await decideBuilderApproval(userId, sessionId, approvalId, decision as "approve" | "reject");
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.post("/sessions/:id/control", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  const action = String((req.body ?? {}).action ?? "");
  if (!sessionId || !["pause", "resume", "cancel"].includes(action)) { res.status(400).json({ error: "session id and pause/resume/cancel action are required" }); return; }
  const result = await controlBuilderSession(userId, sessionId, action as "pause" | "resume" | "cancel");
  if (!result) { res.status(404).json({ error: "Builder session not found" }); return; }
  if (sendError(res, result)) return;
  res.json(serialize(result));
});

router.get("/sessions/:id/events", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const sessionId = idParam(req.params.id);
  if (!sessionId) { res.status(400).json({ error: "Invalid Builder session id" }); return; }
  const state = await stateOr404(userId, sessionId, res);
  if (state) res.json(serialize({ events: state.agentActivity, visualization: state.visualization }));
});

router.get("/visualization", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(builderVisualizationMetadata()));
});

export default router;
