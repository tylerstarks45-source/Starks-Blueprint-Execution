import { Router, type IRouter, type Response } from "express";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { errorResult, objectOf, type Metadata } from "../lib/adapt/shared";
import {
  MCP_CONTRACT_VERSION,
  approveMcpServerConfig,
  approveMcpTool,
  checkMcpServerHealth,
  discoverMcpServerTools,
  executeMcpTool,
  getMcpServerDetail,
  listMcpAuditEvents,
  listMcpServers,
  registerMcpServer,
  rejectMcpTool,
  revokeMcpServer,
} from "../lib/mcp";

const router: IRouter = Router();

function sendKnown(error: unknown, res: Response): boolean {
  const known = errorResult(error);
  if (known.status === 500 && known.code === "adapt_internal_error") return false;
  res.status(known.status).json({ error: known.error, code: known.code });
  return true;
}

async function handle(res: Response, work: () => Promise<unknown>, status = 200): Promise<void> {
  try {
    res.status(status).json(serialize(await work()));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
}

function body(req: { body?: unknown }): Metadata {
  return objectOf(req.body);
}

router.get("/mcp/metadata", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json({
    contractVersion: MCP_CONTRACT_VERSION,
    implementedTransports: ["stdio"],
    unsupportedTransports: ["streamable_http", "sse", "websocket"],
    ownerApprovalRequired: true,
    exactToolDefinitionPinning: true,
    renewedReviewOnMaterialDefinitionChange: true,
    automaticCriticalToolQuarantine: true,
    credentialSharingBetweenServersPrevented: true,
    rawCredentialValuesNeverExposed: true,
    sandbox: {
      type: "constrained_process_sandbox",
      shell: false,
      inheritedEnvironment: false,
      ephemeralWorkingDirectory: true,
      outputAndArgumentCaps: true,
      timeoutMs: 10_000,
      osMandatoryIsolation: false,
    },
  });
});

router.post("/mcp/servers", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => registerMcpServer(userId, body(req)), 201);
});

router.get("/mcp/servers", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listMcpServers(userId));
});

router.get("/mcp/servers/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => getMcpServerDetail(userId, String(req.params["id"] ?? "")));
});

router.post("/mcp/servers/:id/approve-config", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => approveMcpServerConfig(userId, String(req.params["id"] ?? ""), body(req)));
});

router.post("/mcp/servers/:id/discover", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => discoverMcpServerTools(userId, String(req.params["id"] ?? "")));
});

router.post("/mcp/servers/:id/health", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => checkMcpServerHealth(userId, String(req.params["id"] ?? "")));
});

router.post("/mcp/servers/:id/revoke", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => revokeMcpServer(userId, String(req.params["id"] ?? ""), body(req)));
});

router.get("/mcp/servers/:id/audit", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listMcpAuditEvents(userId, String(req.params["id"] ?? "")));
});

router.post("/mcp/tools/:toolId/approve", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => approveMcpTool(userId, String(req.params["toolId"] ?? ""), body(req)));
});

router.post("/mcp/tools/:toolId/reject", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => rejectMcpTool(userId, String(req.params["toolId"] ?? ""), body(req)));
});

router.post("/mcp/tools/:toolId/execute", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => executeMcpTool(userId, String(req.params["toolId"] ?? ""), body(req)));
});

export default router;
