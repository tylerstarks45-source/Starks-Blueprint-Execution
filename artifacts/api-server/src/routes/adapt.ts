import { Router, type IRouter, type Response } from "express";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  ADAPT_CONTRACT_VERSION,
  ADAPT_EXECUTION_KINDS,
  ADAPT_INTEGRATION_TYPES,
  ADAPT_OPERATION_TYPES,
  errorResult,
} from "../lib/adapt/shared";
import { getAdaptOperationDetail, listAdaptOperations } from "../lib/adapt/operations";
import { listAdaptPlatformProfiles, getAdaptPlatformProfile } from "../lib/adapt/platform-profiles";
import { runAdaptPlatformCandidateDiscovery, runAdaptPlatformDiscovery } from "../lib/adapt/discovery";
import { listAdaptCapabilities, syncAdaptCapabilities, getAdaptCapability } from "../lib/adapt/capabilities";
import {
  approveAdaptIntegrationRun,
  executeAdaptIntegrationAction,
  listAdaptIntegrationRuns,
  processAdaptIntegrationAcquisition,
  quarantineAdaptIntegrationRun,
  requireAdaptIntegrationRun,
  repairAdaptIntegrationRun,
  rollbackAdaptIntegrationRun,
  startAdaptIntegrationAcquisition,
  testAdaptIntegrationRun,
} from "../lib/adapt/integrations";
import { ADAPT_CONNECTOR_LIFECYCLE_CONTRACT_VERSION, getAdaptConnectorLifecycle } from "../lib/adapt/connector-lifecycle";
import {
  createAndExecuteAdaptExecution,
  executeAdaptExecutionRequest,
  listAdaptExecutionRequests,
  refreshAdaptExecutionRequest,
  requireAdaptExecutionRequest,
} from "../lib/adapt/execution";
import {
  getAdaptProcedure,
  listAdaptLearningEvents,
  listAdaptProcedures,
  recordAdaptProcedureOutcome,
  revalidateAdaptProcedure,
  upsertAdaptProcedure,
} from "../lib/adapt/learning";
import {
  adaptFinancialSummary,
  listAdaptFinancialEntries,
  listAdaptFinancialPolicies,
  recordAdaptFinancialEntry,
  upsertAdaptFinancialPolicy,
} from "../lib/adapt/finance";
import { adaptAutonomyMetrics } from "../lib/adapt/metrics";
import { businessOperatingSystemAutonomyMetrics, businessOperatingSystemContract } from "../lib/nexus/business-operating-system";
import {
  adaptDomainPortfolioSummary,
  authorizeAdaptDomainTransaction,
  evaluateAdaptDomainAsset,
  listAdaptDomainAssets,
  listAdaptDomainEvaluations,
  proposeAdaptDomainTransaction,
  recordAdaptDomainTransactionOutcome,
  requireAdaptDomainAsset,
  runAdaptEcommercePilot,
} from "../lib/adapt/pilots";
import { createAdaptOperation, requireAdaptOperation } from "../lib/adapt/operations";
import { enqueueAdaptOperation, processAdaptOperation, runAdaptBusinessOperation } from "../lib/adapt/orchestrator";
import type { Metadata } from "../lib/adapt/shared";

const router: IRouter = Router();

function sendKnown(error: unknown, res: Response): boolean {
  const known = errorResult(error);
  if (known.status === 500 && known.code === "adapt_internal_error") return false;
  res.status(known.status).json({ error: known.error, code: known.code });
  return true;
}

function idQuery(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function refParam(req: { params: Record<string, string | undefined> }, key = "id"): string | number {
  const raw = String(req.params[key] ?? "");
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

async function handle(res: Response, work: () => Promise<unknown>, status = 200): Promise<void> {
  try {
    res.status(status).json(serialize(await work()));
  } catch (error) {
    if (!sendKnown(error, res)) throw error;
  }
}

router.get("/adapt/metadata", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json({
    contractVersion: ADAPT_CONTRACT_VERSION,
    connectorLifecycleContractVersion: ADAPT_CONNECTOR_LIFECYCLE_CONTRACT_VERSION,
    operationTypes: ADAPT_OPERATION_TYPES,
    integrationTypes: ADAPT_INTEGRATION_TYPES,
    executionKinds: ADAPT_EXECUTION_KINDS,
    implementedIntegrationExecutors: ["rest", "openapi", "browser"],
    truthfulUnsupportedExecutors: ["graphql", "webhook", "mcp", "oauth", "sdk", "file", "database", "cloud", "custom"],
    usesOpenRouterExclusively: true,
    composesExistingSystems: ["APEX", "ASH", "Universal Connections", "custom integrations", "runtime jobs", "browser agent", "device control", "software factory", "NEXUS compute", "financial controls"],
    noProductionDeployment: true,
    noLiveFinancialExecution: true,
    noCaptchaMfaOrAccessBypass: true,
    noProfitabilityGuarantees: true,
    noAutomaticExposureOfDiscoveredOperations: true,
    ownerInitiatedRevocationSupported: true,
  });
});

router.get("/adapt/operations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptOperations(userId, {
    businessId: idQuery(req.query["businessId"]),
    operationType: typeof req.query["operationType"] === "string" ? req.query["operationType"] : undefined,
    status: typeof req.query["status"] === "string" ? req.query["status"] : undefined,
    limit: idQuery(req.query["limit"]) ?? undefined,
  }));
});

router.get("/adapt/operations/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, async () => {
    const detail = await getAdaptOperationDetail(userId, refParam(req));
    if ("error" in detail) throw Object.assign(new Error(detail.error), { status: detail.status });
    return detail;
  });
});

router.post("/adapt/operations/:id/run", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => enqueueAdaptOperation(userId, refParam(req), { runAfterMs: Number((req.body ?? {})["runAfterMs"] ?? 0) || 0 }), 202);
});

router.post("/adapt/operations/:id/process", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => processAdaptOperation(userId, refParam(req)));
});

router.post("/adapt/business-operations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => runAdaptBusinessOperation(userId, req.body ?? {}), 201);
});


router.post("/adapt/discovery/candidates", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const body = (req.body ?? {}) as Metadata;
  await handle(res, async () => {
    if (body["runInBackground"] === true) {
      const created = await createAdaptOperation(userId, {
        operationType: "platform_discovery",
        objective: String(body["objective"] ?? "Discover candidate platforms"),
        businessId: idQuery(body["businessId"]),
        workspaceId: idQuery(body["workspaceId"]),
        input: { discoveryMode: "candidate_search", businessCategory: body["businessCategory"] ?? null, maxCandidates: body["maxCandidates"] ?? null },
        idempotencyKey: typeof body["idempotencyKey"] === "string" ? body["idempotencyKey"] : undefined,
      });
      return enqueueAdaptOperation(userId, created.operation.id);
    }
    return runAdaptPlatformCandidateDiscovery(userId, body as never);
  }, 201);
});

router.post("/adapt/discovery", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const body = (req.body ?? {}) as Metadata;
  await handle(res, async () => {
    if (body["runInBackground"] === true) {
      const created = await createAdaptOperation(userId, {
        operationType: "platform_discovery",
        objective: String(body["objective"] ?? `Discover and assess ${String(body["serviceName"] ?? "")}`),
        businessId: idQuery(body["businessId"]),
        workspaceId: idQuery(body["workspaceId"]),
        input: { serviceName: body["serviceName"], docsUrl: body["docsUrl"] ?? null, homepageUrl: body["homepageUrl"] ?? null },
        idempotencyKey: typeof body["idempotencyKey"] === "string" ? body["idempotencyKey"] : undefined,
      });
      return enqueueAdaptOperation(userId, created.operation.id);
    }
    return runAdaptPlatformDiscovery(userId, body as never);
  }, 201);
});

router.get("/adapt/platforms", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptPlatformProfiles(userId, { businessId: idQuery(req.query["businessId"]), verificationStatus: typeof req.query["verificationStatus"] === "string" ? req.query["verificationStatus"] : undefined, limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.get("/adapt/platforms/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, async () => {
    const profile = await getAdaptPlatformProfile(userId, refParam(req));
    if (!profile) throw Object.assign(new Error("Project ADAPT platform profile not found"), { status: 404 });
    return profile;
  });
});

router.get("/adapt/capabilities", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptCapabilities(userId, { businessId: idQuery(req.query["businessId"]), capabilityType: typeof req.query["capabilityType"] === "string" ? req.query["capabilityType"] : undefined, active: req.query["active"] == null ? undefined : req.query["active"] === "true", limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.post("/adapt/capabilities/sync", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => syncAdaptCapabilities(userId, { businessId: idQuery((req.body ?? {})["businessId"]) }));
});

router.get("/adapt/capabilities/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, async () => {
    const row = await getAdaptCapability(userId, refParam(req));
    if (!row) throw Object.assign(new Error("Project ADAPT capability not found"), { status: 404 });
    return row;
  });
});

router.get("/adapt/integrations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptIntegrationRuns(userId, { businessId: idQuery(req.query["businessId"]), status: typeof req.query["status"] === "string" ? req.query["status"] : undefined, limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.post("/adapt/integrations/acquire", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const body = (req.body ?? {}) as Metadata;
  await handle(res, async () => {
    const started = await startAdaptIntegrationAcquisition(userId, body as never);
    if (body["runInBackground"] === true) {
      const queued = await enqueueAdaptOperation(userId, started.operation.id);
      return { ...started, runtime: queued };
    }
    if (!started.duplicate || ["discovered", "generation_pending", "failed"].includes(started.run.status)) {
      const processed = await processAdaptIntegrationAcquisition(userId, started.run.id);
      return { ...started, processed };
    }
    return started;
  }, 201);
});

router.get("/adapt/integrations/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => req.query["includeLifecycle"] === "true"
    ? getAdaptConnectorLifecycle(userId, refParam(req))
    : requireAdaptIntegrationRun(userId, refParam(req)));
});

router.post("/adapt/integrations/:id/test", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => testAdaptIntegrationRun(userId, refParam(req), req.body ?? {}));
});

router.post("/adapt/integrations/:id/approve", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => approveAdaptIntegrationRun(userId, refParam(req), req.body ?? {}));
});

router.post("/adapt/integrations/:id/quarantine", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => quarantineAdaptIntegrationRun(userId, refParam(req), String((req.body ?? {})["reason"] ?? "Manually quarantined by owner")));
});


router.post("/adapt/integrations/:id/repair", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => repairAdaptIntegrationRun(userId, refParam(req)));
});

router.post("/adapt/integrations/:id/rollback", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => rollbackAdaptIntegrationRun(userId, refParam(req), Number((req.body ?? {})["targetVersion"])));
});

router.post("/adapt/integrations/:id/execute", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => executeAdaptIntegrationAction(userId, refParam(req), req.body ?? {}));
});

router.get("/adapt/execution-requests", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptExecutionRequests(userId, { businessId: idQuery(req.query["businessId"]), status: typeof req.query["status"] === "string" ? req.query["status"] : undefined, executionKind: typeof req.query["executionKind"] === "string" ? req.query["executionKind"] : undefined, limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.post("/adapt/execution-requests", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => createAndExecuteAdaptExecution(userId, req.body ?? {}), 201);
});

router.get("/adapt/execution-requests/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => requireAdaptExecutionRequest(userId, refParam(req)));
});

router.post("/adapt/execution-requests/:id/execute", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => executeAdaptExecutionRequest(userId, refParam(req), req.body ?? {}));
});

router.post("/adapt/execution-requests/:id/refresh", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => refreshAdaptExecutionRequest(userId, refParam(req)));
});

router.get("/adapt/procedures", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptProcedures(userId, { businessId: idQuery(req.query["businessId"]), status: typeof req.query["status"] === "string" ? req.query["status"] : undefined, limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.post("/adapt/procedures", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => upsertAdaptProcedure(userId, req.body ?? {}), 201);
});

router.get("/adapt/procedures/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, async () => {
    const row = await getAdaptProcedure(userId, refParam(req));
    if (!row) throw Object.assign(new Error("Project ADAPT procedure memory not found"), { status: 404 });
    return row;
  });
});

router.post("/adapt/procedures/:id/outcome", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => recordAdaptProcedureOutcome(userId, refParam(req), req.body ?? {}));
});

router.post("/adapt/procedures/:id/revalidate", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => revalidateAdaptProcedure(userId, refParam(req), req.body ?? {}));
});

router.get("/adapt/learning-events", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptLearningEvents(userId, { businessId: idQuery(req.query["businessId"]), eventType: typeof req.query["eventType"] === "string" ? req.query["eventType"] : undefined, operationDbId: idQuery(req.query["operationDbId"]), limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.get("/adapt/financial-policies", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptFinancialPolicies(userId));
});

router.put("/adapt/financial-policies", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => upsertAdaptFinancialPolicy(userId, req.body ?? {}));
});

router.get("/adapt/financial-entries", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptFinancialEntries(userId, { businessId: idQuery(req.query["businessId"]), operationDbId: idQuery(req.query["operationDbId"]), limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.post("/adapt/financial-entries", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => {
    const body = (req.body ?? {}) as Metadata;
    if (body["direction"] === "credit") throw Object.assign(new Error("Revenue entries cannot be manually fabricated; they must come from externally referenced transaction outcomes"), { status: 403 });
    return recordAdaptFinancialEntry({ ...body, userId } as never);
  }, 201);
});

router.get("/adapt/financial-summary", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => adaptFinancialSummary(userId, idQuery(req.query["businessId"])));
});

router.get("/adapt/autonomy-metrics", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, async () => {
    const businessId = idQuery(req.query["businessId"]);
    const adapt = await adaptAutonomyMetrics(userId, { businessId });
    const businessOperatingSystem = await businessOperatingSystemAutonomyMetrics(userId, { businessId });
    return { ...adapt, businessOperatingSystem };
  });
});

router.get("/adapt/business-operating-system-contract", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, async () => businessOperatingSystemContract());
});

router.get("/adapt/domains", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptDomainAssets(userId, { businessId: idQuery(req.query["businessId"]), status: typeof req.query["status"] === "string" ? req.query["status"] : undefined, limit: idQuery(req.query["limit"]) ?? undefined }));
});

router.post("/adapt/domains/evaluate", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => evaluateAdaptDomainAsset(userId, req.body ?? {}), 201);
});

router.get("/adapt/domains/summary", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => adaptDomainPortfolioSummary(userId, idQuery(req.query["businessId"])));
});

router.get("/adapt/domains/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => requireAdaptDomainAsset(userId, refParam(req)));
});

router.get("/adapt/domains/:id/evaluations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => listAdaptDomainEvaluations(userId, refParam(req)));
});

router.post("/adapt/domains/:id/transactions", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => proposeAdaptDomainTransaction(userId, refParam(req), req.body ?? {}), 201);
});

router.post("/adapt/domain-transactions/:id/authorize", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => authorizeAdaptDomainTransaction(userId, refParam(req), req.body ?? {}));
});

router.post("/adapt/domain-transactions/:id/outcome", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => recordAdaptDomainTransactionOutcome(userId, refParam(req), req.body ?? {}));
});

router.post("/adapt/pilots/ecommerce", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  await handle(res, () => runAdaptEcommercePilot(userId, req.body ?? {}), 201);
});

export default router;
