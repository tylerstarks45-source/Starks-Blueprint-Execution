import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { decide } from "../lib/ash-control/policy";
import { resolveBusinessContext } from "../lib/business-context";
import { logEvent } from "../lib/log-event";
import { serialize } from "../lib/serialize";
import { browserIntelligenceMetadata, runBrowserIntelligenceWorkflow } from "../lib/browser-intelligence";

const router: IRouter = Router();

const workflowSchema = z.object({
  startUrl: z.string().url().max(2048),
  businessId: z.number().int().positive().optional(),
  steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
  maxDurationMs: z.number().int().min(1000).max(60000).optional(),
});

router.get("/browser-intelligence/metadata", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  res.json(serialize(browserIntelligenceMetadata()));
});

router.post("/browser-intelligence/workflows", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = workflowSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
    return;
  }
  const { businessId } = parsed.data;
  if (businessId !== undefined && !(await resolveBusinessContext({ userId, businessId }))) {
    res.status(404).json({ error: "Business not found" });
    return;
  }
  const control = await decide({ userId, businessId: businessId ?? null, kind: "publish", interactive: true, clientTool: true });
  if (control.decision !== "allow") {
    res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
    return;
  }
  let result: Record<string, unknown>;
  try {
    result = await runBrowserIntelligenceWorkflow({ ...parsed.data, userId });
  } catch (error) {
    result = {
      status: "failed",
      contractVersion: "browser-intelligence/v1",
      error: error instanceof Error ? error.message : String(error),
      evidence: [],
      errors: [],
      durationMs: 0,
    };
  }
  void logEvent({
    userId,
    businessId: businessId ?? null,
    category: "browser",
    severity: result.status === "completed" ? "info" : "warning",
    component: "browser-intelligence",
    action: "workflow",
    message: `Browser intelligence workflow ${String(result.status)}`,
    metadata: { workflowId: result.workflowId ?? null, steps: parsed.data.steps.length, durationMs: result.durationMs },
  });
  res.status(result.status === "completed" ? 200 : 422).json(serialize(result));
});

export default router;
