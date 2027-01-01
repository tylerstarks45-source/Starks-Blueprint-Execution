import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { listConnectors, getConnector, isKnownConnector } from "../lib/connectors/registry";
import { buildCatalogStatus } from "../lib/connectors/catalog-map";
import { enqueueCanonicalRuntimeJob } from "../lib/architectural-consolidation";
import { logEvent } from "../lib/log-event";
import { recordConnectionTestHealth } from "../lib/provider-gateway/execution";
import { connectorScope, loadConnectorCredentials } from "../lib/connector-actions";

const router: IRouter = Router();

// GET /api/connectors — list all connectors with metadata
router.get("/connectors", async (_req, res): Promise<void> => {
  res.json(listConnectors());
});

// GET /api/connectors/catalog-status — honest per-credential-key functional
// status for the Connections Hub. Keyed by the catalog credential key the user
// pastes; tells the frontend which entries ASH can genuinely operate (and with
// what actions) vs. affiliate/manual-only listings.
router.get("/connectors/catalog-status", async (_req, res): Promise<void> => {
  res.json(buildCatalogStatus());
});

// POST /api/connectors/:id/test — live test a connector (with optional credentials)
router.post("/connectors/:id/test", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const connectorId = req.params["id"]!;
  if (!isKnownConnector(connectorId)) {
    res.status(404).json({ error: `Unknown connector: ${connectorId}` });
    return;
  }

  const schema = z.object({
    credentials: z.record(z.string(), z.string()).optional(),
    systemInstanceId: z.number().int().optional(),
    async: z.boolean().optional(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const { credentials = {}, systemInstanceId, async: runAsync } = parsed.data;

  // Async mode: enqueue a job only for a system owned by the authenticated user.
  if (runAsync && systemInstanceId) {
    const scope = await connectorScope(userId, systemInstanceId);
    if (!scope) {
      res.status(404).json({ error: "System instance not found" });
      return;
    }
    const jobId = await enqueueCanonicalRuntimeJob(
      "connector_test",
      { connectorId, systemInstanceId, credentials },
      { systemInstanceId, priority: 2 },
    );
    res.json({ queued: true, jobId });
    return;
  }

  // Sync mode: caller-supplied credentials are an ad hoc pre-save check. When they
  // are omitted, test the authoritative saved scope and only that authoritative
  // result may update provider health/readiness.
  const adHocCredentials = Object.keys(credentials).length > 0;
  const scope = await connectorScope(userId, systemInstanceId ?? null);
  if (!scope) {
    res.status(404).json({ error: "System instance not found" });
    return;
  }
  const effectiveCredentials = adHocCredentials ? credentials : await loadConnectorCredentials(scope);
  const connector = getConnector(connectorId, effectiveCredentials);
  if (!connector) {
    res.status(404).json({ error: "Connector not found" });
    return;
  }

  const result = await connector.testConnection({ userId, tenantId: userId, systemInstanceId: systemInstanceId ?? undefined });
  if (!adHocCredentials) {
    await recordConnectionTestHealth({ userId, connectorId, systemInstanceId: systemInstanceId ?? null, ok: result.ok, latencyMs: result.latencyMs, message: result.message });
  }

  void logEvent({
    systemInstanceId: systemInstanceId ?? null,
    userId,
    category: "connection",
    severity: result.ok ? "info" : "warning",
    component: connector.displayName,
    action: "test_connection",
    message: result.ok
      ? `${connector.displayName} connection test succeeded`
      : `${connector.displayName} connection test failed: ${(result.message ?? "unknown").slice(0, 160)}`,
    metadata: { connectorId, ok: result.ok },
  });

  res.json({
    connectorId,
    ...result,
    meta: connector.describe(),
  });
});

export default router;
