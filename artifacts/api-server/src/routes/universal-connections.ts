import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  assignUniversalConnection,
  assistUniversalConnection,
  compareUniversalProviders,
  buildUniversalConnectionsHub,
  createUniversalConnection,
  defineUniversalAdapter,
  discoverUniversalIntegrationTools,
  disconnectUniversalConnection,
  executeUniversalAdapterAction,
  evaluateUniversalProvider,
  executeUniversalConnectionAction,
  generateUniversalAdapter,
  getUniversalConnection,
  modifyUniversalPermissions,
  monitorUniversalConnection,
  reconnectUniversalConnection,
  repairUniversalAdapter,
  repairUniversalConnection,
  researchUniversalProvider,
  revokeUniversalAdapter,
  revokeUniversalConnection,
  rollbackUniversalAdapter,
  rotateUniversalCredential,
  setUniversalAdapterStatus,
  shareUniversalConnection,
  testUniversalAdapter,
  testUniversalConnection,
  universalAdapterHistory,
  universalConnectionHistory,
  universalConnectionsMetadata,
} from "../lib/universal-connections";
import { listIntegrations } from "../lib/custom-integrations";

const router: IRouter = Router();
const zerr = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
const idOf = (value: unknown) => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; };

const scopeTypeSchema = z.enum(["account", "business", "shared", "project", "device", "unassigned"]);
const permissionSchema = z.object({
  type: z.string().trim().min(1).max(80),
  resourceType: z.string().trim().min(1).max(120).nullish(),
  granted: z.boolean().optional(),
});
const connectionInputSchema = z.object({
  providerId: z.string().trim().min(1).max(200).optional(),
  connectorId: z.string().trim().min(1).max(120).optional(),
  serviceName: z.string().trim().min(1).max(200).optional(),
  businessId: z.number().int().positive().nullish(),
  sharedBusinessIds: z.array(z.number().int().positive()).max(50).optional(),
  projectId: z.number().int().positive().nullish(),
  deviceId: z.string().trim().min(1).max(200).nullish(),
  scopeType: scopeTypeSchema.optional(),
  authMethod: z.enum(["api_key", "oauth2", "access_token", "service_account", "webhook", "database", "basic", "certificate", "custom_provider", "none"]).optional(),
  credentialKeys: z.array(z.string().regex(/^[A-Za-z0-9_]{2,80}$/)).max(30).optional(),
  permissions: z.array(permissionSchema).max(30).optional(),
  connectionMethod: z.enum(["manual", "ash_assisted"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const assistInputSchema = connectionInputSchema.extend({
  objective: z.string().trim().min(3).max(1000).optional(),
  test: z.boolean().optional(),
});
const assignInputSchema = z.object({
  businessId: z.number().int().positive().nullish(),
  sharedBusinessIds: z.array(z.number().int().positive()).max(50).optional(),
  projectId: z.number().int().positive().nullish(),
  deviceId: z.string().trim().min(1).max(200).nullish(),
  scopeType: scopeTypeSchema.optional(),
});
const permissionsInputSchema = z.object({ permissions: z.array(permissionSchema).max(30) });
const rotateInputSchema = z.object({ credentialKey: z.string().regex(/^[A-Za-z0-9_]{2,80}$/) });
const verificationInputSchema = z.object({ businessId: z.number().int().positive().nullish() });
const executeInputSchema = z.object({
  action: z.string().trim().min(1).max(120),
  params: z.record(z.string(), z.unknown()).optional(),
  businessId: z.number().int().positive().nullish(),
  projectId: z.number().int().positive().nullish(),
  deviceId: z.string().trim().min(1).max(200).nullish(),
});
const adapterExecuteSchema = z.object({
  action: z.string().trim().min(1).max(80),
  params: z.record(z.string(), z.unknown()).optional(),
  businessId: z.number().int().positive().nullish(),
});
const adapterTestSchema = z.object({
  action: z.string().trim().min(1).max(80).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const rollbackSchema = z.object({ version: z.number().int().positive() });

function sendResult(res: import("express").Response, result: unknown, successStatus = 200): void {
  if (result === null || result === undefined) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (typeof result === "object" && result !== null && "error" in result) {
    const row = result as { error: unknown; status?: unknown };
    res.status(typeof row.status === "number" ? row.status : 400).json({ error: row.error, ...(typeof result === "object" && result !== null && "discovery" in result ? { discovery: (result as { discovery?: unknown }).discovery } : {}) });
    return;
  }
  res.status(successStatus).json(serialize(result));
}

async function userIdOrNull(req: import("express").Request, res: import("express").Response): Promise<number | null> {
  return requireAuthActive(req, res);
}

router.get("/universal-connections/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(universalConnectionsMetadata());
});

router.get("/universal-connections/hub", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = req.query["businessId"] == null ? undefined : idOf(req.query["businessId"]);
  if (req.query["businessId"] != null && businessId == null) { res.status(400).json({ error: "businessId must be a positive integer" }); return; }
  const source = typeof req.query["source"] === "string" ? req.query["source"] : undefined;
  if (source != null && !["manual", "ash_assisted", "ash_generated", "custom", "catalog_only", "available"].includes(source)) { res.status(400).json({ error: "source must be manual, ash_assisted, ash_generated, custom, catalog_only or available" }); return; }
  const scopeType = typeof req.query["scopeType"] === "string" ? req.query["scopeType"] : undefined;
  if (scopeType != null && !["account", "business", "shared", "project", "device", "unassigned"].includes(scopeType)) { res.status(400).json({ error: "scopeType must be account, business, shared, project, device or unassigned" }); return; }
  const hub = await buildUniversalConnectionsHub(userId, {
    q: typeof req.query["q"] === "string" ? req.query["q"] : undefined,
    businessId,
    scopeType,
    status: typeof req.query["status"] === "string" ? req.query["status"] : undefined,
    source,
  });
  res.json(serialize(hub));
});

router.get("/universal-connections/search", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const hub = await buildUniversalConnectionsHub(userId, { q: typeof req.query["q"] === "string" ? req.query["q"] : undefined });
  res.json(serialize({ query: req.query["q"] ?? "", connections: hub.connections, customAdapters: hub.customAdapters, availableIntegrations: hub.availableIntegrations, count: hub.connections.length + hub.customAdapters.length + hub.availableIntegrations.length }));
});

router.get("/universal-connections/discover", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const limit = req.query["limit"] == null ? undefined : Number(req.query["limit"]);
  if (limit != null && (!Number.isInteger(limit) || limit < 1 || limit > 50)) { res.status(400).json({ error: "limit must be an integer between 1 and 50" }); return; }
  sendResult(res, await discoverUniversalIntegrationTools(userId, {
    objective: typeof req.query["objective"] === "string" ? req.query["objective"] : undefined,
    domain: typeof req.query["domain"] === "string" ? req.query["domain"] : undefined,
    capability: typeof req.query["capability"] === "string" ? req.query["capability"] : undefined,
    limit,
  }));
});

router.get("/universal-connections/evaluate", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const reference = typeof req.query["reference"] === "string" ? req.query["reference"].trim() : "";
  if (!reference) { res.status(400).json({ error: "reference is required" }); return; }
  sendResult(res, await evaluateUniversalProvider(reference));
});

const compareSchema = z.object({ references: z.array(z.string().trim().min(1).max(200)).min(2).max(10) });
router.post("/universal-connections/compare", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = compareSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await compareUniversalProviders(parsed.data.references));
});

router.get("/universal-connections/research", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await researchUniversalProvider(
    typeof req.query["reference"] === "string" ? req.query["reference"] : undefined,
    typeof req.query["docsUrl"] === "string" ? req.query["docsUrl"] : undefined,
  ));
});

router.post("/universal-connections/connections", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = connectionInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await createUniversalConnection(userId, parsed.data), 201);
});

router.get("/universal-connections/connections/:connectionId", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const connection = await getUniversalConnection(userId, String(req.params["connectionId"]));
  if (!connection) { res.status(404).json({ error: "Not found" }); return; }
  res.json(serialize({ connection, credentialValuesExposed: false }));
});

router.post("/universal-connections/connections/:connectionId/test", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = verificationInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await testUniversalConnection(userId, String(req.params["connectionId"]), parsed.data.businessId ?? null));
});

router.post("/universal-connections/connections/:connectionId/monitor", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = verificationInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await monitorUniversalConnection(userId, String(req.params["connectionId"]), parsed.data.businessId ?? null));
});

router.post("/universal-connections/connections/:connectionId/reconnect", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await reconnectUniversalConnection(userId, String(req.params["connectionId"])));
});

router.post("/universal-connections/connections/:connectionId/disconnect", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await disconnectUniversalConnection(userId, String(req.params["connectionId"])));
});

router.post("/universal-connections/connections/:connectionId/revoke", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await revokeUniversalConnection(userId, String(req.params["connectionId"])));
});

router.post("/universal-connections/connections/:connectionId/repair", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await repairUniversalConnection(userId, String(req.params["connectionId"])));
});

for (const action of ["assign", "share"] as const) {
  router.post(`/universal-connections/connections/:connectionId/${action}`, async (req, res): Promise<void> => {
    const userId = await userIdOrNull(req, res);
    if (userId === null) return;
    const parsed = assignInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
    const fn = action === "assign" ? assignUniversalConnection : shareUniversalConnection;
    sendResult(res, await fn(userId, String(req.params["connectionId"]), parsed.data));
  });
}

router.post("/universal-connections/connections/:connectionId/permissions", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = permissionsInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await modifyUniversalPermissions(userId, String(req.params["connectionId"]), parsed.data.permissions));
});

router.post("/universal-connections/connections/:connectionId/credentials/rotate", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = rotateInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await rotateUniversalCredential(userId, String(req.params["connectionId"]), parsed.data.credentialKey));
});

router.post("/universal-connections/connections/:connectionId/execute", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = executeInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await executeUniversalConnectionAction(userId, String(req.params["connectionId"]), parsed.data));
});

router.get("/universal-connections/connections/:connectionId/history", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await universalConnectionHistory(userId, String(req.params["connectionId"])));
});

router.post("/universal-connections/ash/assist", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = assistInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await assistUniversalConnection(userId, parsed.data), 201);
});

router.get("/universal-connections/adapters", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = req.query["businessId"] == null ? undefined : idOf(req.query["businessId"]);
  if (req.query["businessId"] != null && businessId == null) { res.status(400).json({ error: "businessId must be a positive integer" }); return; }
  res.json(serialize(await listIntegrations(userId, businessId)));
});

router.post("/universal-connections/adapters", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await defineUniversalAdapter(userId, req.body), 201);
});

router.post("/universal-connections/adapters/generate", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await generateUniversalAdapter(userId, req.body), 201);
});

router.post("/universal-connections/adapters/:id/test", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const id = idOf(req.params["id"]);
  if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
  const parsed = adapterTestSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await testUniversalAdapter(userId, id, parsed.data.action, parsed.data.params ?? {}));
});

for (const action of ["approve", "disable"] as const) {
  router.post(`/universal-connections/adapters/:id/${action}`, async (req, res): Promise<void> => {
    const userId = await userIdOrNull(req, res);
    if (userId === null) return;
    const id = idOf(req.params["id"]);
    if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
    sendResult(res, await setUniversalAdapterStatus(userId, id, action === "approve" ? "approved" : "disabled"));
  });
}

router.post("/universal-connections/adapters/:id/execute", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const id = idOf(req.params["id"]);
  if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
  const parsed = adapterExecuteSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await executeUniversalAdapterAction(userId, id, parsed.data.action, parsed.data.params ?? {}, parsed.data.businessId ?? null));
});

router.post("/universal-connections/adapters/:id/rollback", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const id = idOf(req.params["id"]);
  const parsed = rollbackSchema.safeParse(req.body ?? {});
  if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await rollbackUniversalAdapter(userId, id, parsed.data.version));
});

router.post("/universal-connections/adapters/:id/revoke", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const id = idOf(req.params["id"]);
  if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
  sendResult(res, await revokeUniversalAdapter(userId, id));
});

router.post("/universal-connections/adapters/:id/repair", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const id = idOf(req.params["id"]);
  if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
  sendResult(res, await repairUniversalAdapter(userId, id));
});

router.get("/universal-connections/adapters/:id/history", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const id = idOf(req.params["id"]);
  if (!id) { res.status(400).json({ error: "Invalid adapter id" }); return; }
  sendResult(res, await universalAdapterHistory(userId, id));
});

export default router;
