import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  analyzeBusinessImport,
  authorizeBusinessImportSandboxImprovement,
  buildBusinessImportInfrastructureMap,
  businessImportMetadata,
  discoverBusinessImport,
  getBusinessImportDetail,
  importExistingBusiness,
  listBusinessImports,
  ownershipChallenge,
  findBusinessImport,
  strategizeBusinessImport,
  synchronizeBusinessImport,
  verifyBusinessImportOwnership,
} from "../lib/business-import";
import { BUSINESS_IMPORT_CATEGORIES } from "@workspace/db";

const router: IRouter = Router();
const zerr = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
const metadataSchema = z.record(z.string(), z.unknown());
const permissionSchema = z.object({
  type: z.string().trim().min(1).max(80),
  resourceType: z.string().trim().min(1).max(120).nullish(),
  granted: z.boolean().optional(),
});
const connectionSchema = z.object({
  providerId: z.string().trim().min(1).max(200).optional(),
  connectorId: z.string().trim().min(1).max(120).optional(),
  serviceName: z.string().trim().min(1).max(200).optional(),
  scopeType: z.enum(["account", "business", "shared", "project", "device", "unassigned"]).optional(),
  authMethod: z.enum(["api_key", "oauth2", "access_token", "service_account", "webhook", "database", "basic", "certificate", "custom_provider", "none"]).optional(),
  credentialKeys: z.array(z.string().regex(/^[A-Za-z0-9_]{2,80}$/)).max(30).optional(),
  permissions: z.array(permissionSchema).max(30).optional(),
  metadata: metadataSchema.optional(),
  category: z.enum(BUSINESS_IMPORT_CATEGORIES).optional(),
  itemKey: z.string().trim().min(1).max(100).optional(),
  test: z.boolean().optional(),
});
const inventoryItemSchema = z.object({
  category: z.enum(BUSINESS_IMPORT_CATEGORIES),
  itemKey: z.string().trim().min(1).max(100).optional(),
  name: z.string().trim().min(1).max(200),
  status: z.string().trim().min(1).max(40).optional(),
  source: z.string().trim().min(1).max(80).optional(),
  externalRef: z.string().trim().min(1).max(300).optional(),
  url: z.string().url().max(1000).optional(),
  metadata: metadataSchema.optional(),
  connection: connectionSchema.optional(),
});
const metricSchema = z.object({
  name: z.string().trim().min(1).max(160),
  kpiType: z.enum(["revenue", "mrr", "arr", "conversion_rate", "cac", "ltv", "profit", "traffic", "lead_velocity", "retention", "churn", "pipeline_value", "growth_rate", "custom"]),
  currentValue: z.number().finite().optional(),
  targetValue: z.number().finite().optional(),
  unit: z.string().trim().max(30).optional(),
  period: z.enum(["daily", "weekly", "monthly", "quarterly", "annual"]).optional(),
});
const moneyEventSchema = z.object({
  amountCents: z.number().int().nonnegative().max(1_000_000_000),
  currency: z.string().trim().regex(/^[A-Z]{3}$/).optional(),
  occurredAt: z.string().trim().max(80).optional(),
  source: z.string().trim().max(160).optional(),
  externalRef: z.string().trim().max(300).optional(),
  category: z.string().trim().max(100).optional(),
  vendor: z.string().trim().max(160).optional(),
});
const dataSchema = z.object({
  metrics: z.array(metricSchema).max(50).optional(),
  revenueEvents: z.array(moneyEventSchema).max(500).optional(),
  expenses: z.array(moneyEventSchema).max(500).optional(),
  customerCount: z.number().int().nonnegative().max(100_000_000).optional(),
  activeSubscriptions: z.number().int().nonnegative().max(100_000_000).optional(),
  period: z.string().trim().min(1).max(80).optional(),
  notes: z.string().trim().max(2000).optional(),
});
const discoverySchema = z.object({
  inventory: z.array(inventoryItemSchema).max(150).optional(),
  connections: z.array(connectionSchema).max(40).optional(),
  data: dataSchema.optional(),
});
const createSchema = discoverySchema.extend({
  businessId: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  typeKey: z.string().trim().min(1).max(80).optional(),
  websiteUrl: z.string().url().max(1000).optional(),
  notes: z.string().trim().max(3000).optional(),
  metadata: metadataSchema.optional(),
});
const verifySchema = z.object({ method: z.enum(["verification_file", "html_meta", "dns_txt"]).optional() });
const authorizeSchema = z.object({
  actionType: z.enum(["create_optimization_backlog_item", "refresh_health_baseline"]).optional(),
  title: z.string().trim().min(3).max(200).optional(),
  description: z.string().trim().min(3).max(2000).optional(),
  recommendationId: z.number().int().positive().optional(),
  sandboxInput: metadataSchema.optional(),
});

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

router.get("/business-imports/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(businessImportMetadata());
});

router.get("/business-imports", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize({ imports: await listBusinessImports(userId), contractVersion: "business-import/v1" }));
});

router.post("/business-imports", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await importExistingBusiness(userId, parsed.data), 201);
});

router.get("/business-imports/:importRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getBusinessImportDetail(userId, req.params["importRef"]!));
});

router.get("/business-imports/:importRef/verification-challenge", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const importRow = await findBusinessImport(userId, req.params["importRef"]!);
  if (!importRow) { res.status(404).json({ error: "Business import not found" }); return; }
  res.json(serialize(ownershipChallenge(importRow)));
});

router.post("/business-imports/:importRef/verify", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = verifySchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await verifyBusinessImportOwnership(userId, req.params["importRef"]!, parsed.data));
});

router.post("/business-imports/:importRef/discover", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = discoverySchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await discoverBusinessImport(userId, req.params["importRef"]!, parsed.data));
});

router.post("/business-imports/:importRef/sync", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = discoverySchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await synchronizeBusinessImport(userId, req.params["importRef"]!, parsed.data));
});

router.get("/business-imports/:importRef/map", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await buildBusinessImportInfrastructureMap(userId, req.params["importRef"]!));
});

router.post("/business-imports/:importRef/map", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await buildBusinessImportInfrastructureMap(userId, req.params["importRef"]!, { persistRun: true }));
});

router.post("/business-imports/:importRef/analyze", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await analyzeBusinessImport(userId, req.params["importRef"]!));
});

router.post("/business-imports/:importRef/strategize", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await strategizeBusinessImport(userId, req.params["importRef"]!));
});

router.post("/business-imports/:importRef/improvements/authorize", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = authorizeSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: zerr(parsed.error) }); return; }
  sendResult(res, await authorizeBusinessImportSandboxImprovement(userId, req.params["importRef"]!, parsed.data), 201);
});

export default router;
