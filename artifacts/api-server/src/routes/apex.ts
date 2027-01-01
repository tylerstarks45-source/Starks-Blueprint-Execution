import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import { apexMetadata, authorizeApexCycle, getApexCycleDetail, listApexCycles, resumeApexCycle, startApexCycle } from "../lib/apex";
import { decide } from "../lib/ash-control/policy";
import { autonomousSoftwareEngineeringInputSchema, autonomousSoftwareMetadata, executeAutonomousSoftwareEngineering } from "../lib/apex/software-engineering-autonomy";

const router: IRouter = Router();
const zerr = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 600);
const metadataSchema = z.record(z.string(), z.unknown());
const integrationDiscoverySchema = z.object({
  serviceName: z.string().trim().min(1).max(120),
  docsUrl: z.string().url().max(500),
  objective: z.string().trim().min(3).max(1000).optional(),
  capability: z.string().trim().min(1).max(80).optional(),
  action: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/).optional(),
  params: metadataSchema.optional(),
});
const createSchema = z.object({
  objective: z.string().trim().min(10).max(2000),
  businessId: z.number().int().positive().optional(),
  businessName: z.string().trim().min(1).max(160).optional(),
  businessTypeKey: z.string().trim().min(1).max(80).optional(),
  websiteUrl: z.string().url().max(1000).optional(),
  notes: z.string().trim().max(3000).optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
  integrationDiscovery: integrationDiscoverySchema.optional(),
  softwarePreference: z.enum(["website", "authenticated_database_app", "paid_api", "native_app", "browser_extension"]).optional(),
  sandbox: z.object({
    keepRunning: z.boolean().optional(),
    deploymentAdapter: z.enum(["local_process", "sandbox_host"]).optional(),
  }).optional(),
  reinvestment: z.object({
    currency: z.string().trim().regex(/^[A-Z]{3}$/).optional(),
    riskMaxCents: z.number().int().positive().max(1_000_000).optional(),
    reinvestmentPercent: z.number().int().min(1).max(100).optional(),
  }).optional(),
  metadata: metadataSchema.optional(),
});

async function userIdOrNull(req: import("express").Request, res: import("express").Response): Promise<number | null> {
  return requireAuthActive(req, res);
}

function sendResult(res: import("express").Response, result: unknown, successStatus = 200): void {
  if (result && typeof result === "object" && "error" in result && !("cycle" in result)) {
    const row = result as { error: unknown; status?: unknown };
    res.status(typeof row.status === "number" ? row.status : 500).json({ error: String(row.error) });
    return;
  }
  res.status(successStatus).json(serialize(result));
}

router.get("/apex/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize(apexMetadata()));
});


router.get("/apex/software-engineering/metadata", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  res.json(serialize(autonomousSoftwareMetadata()));
});

router.post("/apex/software-engineering/tasks", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = autonomousSoftwareEngineeringInputSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  const control = await decide({ userId, businessId: parsed.data.businessId ?? null, kind: "build", interactive: true, clientTool: true });
  if (control.decision !== "allow") {
    res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
    return;
  }
  try {
    const result = await executeAutonomousSoftwareEngineering(userId, parsed.data, { authorityMaxCostMicros: 2_000_000 });
    res.status(201).json(serialize(result));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.get("/apex/cycles", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const businessId = typeof req.query["businessId"] === "string" && /^\d+$/.test(req.query["businessId"]) ? Number(req.query["businessId"]) : undefined;
  sendResult(res, { cycles: await listApexCycles(userId, businessId) });
});

router.post("/apex/cycles", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: zerr(parsed.error) });
    return;
  }
  const result = await startApexCycle(userId, parsed.data);
  sendResult(res, result, 201);
});

router.get("/apex/cycles/:cycleRef", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await getApexCycleDetail(userId, req.params["cycleRef"]!));
});

router.post("/apex/cycles/:cycleRef/resume", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await resumeApexCycle(userId, req.params["cycleRef"]!));
});

router.get("/apex/cycles/:cycleRef/authorization", async (req, res): Promise<void> => {
  const userId = await userIdOrNull(req, res);
  if (userId === null) return;
  sendResult(res, await authorizeApexCycle(userId, req.params["cycleRef"]!));
});

export default router;
