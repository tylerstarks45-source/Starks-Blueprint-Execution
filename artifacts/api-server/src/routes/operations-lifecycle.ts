import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAuthActive } from "../lib/auth";
import { serialize } from "../lib/serialize";
import {
  advanceOperationsDeal,
  claimOperationsServiceRun,
  claimOperationsTask,
  completeOperationsServiceRun,
  completeOperationsTask,
  createOperationsContract,
  createOperationsCustomer,
  createOperationsDeal,
  createOperationsInvoice,
  createOperationsServicePlan,
  createOperationsSupportTicket,
  createOperationsTask,
  createOperationsWorkflow,
  getOperationsWorkflowDetail,
  recoverExpiredOperationsWork,
  resolveOperationsSideEffect,
  startOperationsTaskSideEffect,
  syncOperationsTaskApproval,
  transitionOperationsContract,
  transitionOperationsInvoice,
  transitionOperationsSupportTicket,
  transitionOperationsTask,
  updateOperationsConsent,
} from "../lib/operations-lifecycle";

const router: IRouter = Router();
const currencySchema = z.string().trim().regex(/^[A-Za-z]{3}$/, "currency must be a three-letter ISO code");
const dateSchema = z.coerce.date();
const jsonObject = z.record(z.string(), z.unknown());

const workflowSchema = z.object({
  businessId: z.number().int().positive(),
  objective: z.string().trim().min(8).max(2000),
  idempotencyKey: z.string().trim().min(4).max(200),
  missionId: z.number().int().positive().optional(),
  incomePlanId: z.number().int().positive().optional(),
  metadata: jsonObject.default({}),
});

const customerSchema = z.object({
  businessId: z.number().int().positive(),
  workflowId: z.string().trim().min(1).max(240).optional(),
  email: z.string().trim().email().max(320),
  name: z.string().trim().min(1).max(240),
  metadata: jsonObject.default({}),
});

const consentSchema = z.object({
  action: z.enum(["grant", "withdraw"]),
  permissions: z.array(z.enum(["service_delivery", "contracts", "invoices", "support", "operations_updates"])).max(10).optional(),
  note: z.string().trim().max(1000).optional(),
});

const dealSchema = z.object({
  businessId: z.number().int().positive(),
  customerId: z.string().trim().min(1).max(240),
  workflowId: z.string().trim().min(1).max(240).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  title: z.string().trim().min(2).max(240),
  valueCents: z.number().int().positive().max(1_000_000_000),
  currency: currencySchema.optional(),
  metadata: jsonObject.default({}),
});

const contractSchema = z.object({
  businessId: z.number().int().positive(),
  customerId: z.string().trim().min(1).max(240),
  dealId: z.string().trim().min(1).max(240).optional(),
  workflowId: z.string().trim().min(1).max(240).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  title: z.string().trim().min(2).max(240),
  totalCents: z.number().int().positive().max(1_000_000_000),
  currency: currencySchema.optional(),
  terms: jsonObject.default({}),
});

const invoiceSchema = z.object({
  businessId: z.number().int().positive(),
  contractId: z.string().trim().min(1).max(240),
  invoiceNumber: z.string().trim().min(1).max(120),
  amountCents: z.number().int().positive().max(1_000_000_000),
  currency: currencySchema.optional(),
  dueAt: dateSchema,
  metadata: jsonObject.default({}),
});

const paymentSchema = z.object({
  amountCents: z.number().int().positive().max(1_000_000_000),
  currency: currencySchema.optional(),
  paymentReference: z.string().trim().min(2).max(240),
  occurredAt: dateSchema.optional(),
});

const servicePlanSchema = z.object({
  businessId: z.number().int().positive(),
  contractId: z.string().trim().min(1).max(240),
  idempotencyKey: z.string().trim().min(4).max(200),
  deliverable: z.string().trim().min(2).max(1000),
  cadence: z.enum(["one_time", "weekly", "monthly"]),
  employeeRole: z.string().trim().min(1).max(80).optional(),
  startAt: dateSchema,
  metadata: jsonObject.default({}),
});

const workerSchema = z.object({
  workerId: z.string().trim().min(2).max(200),
  leaseSeconds: z.number().int().min(1).max(3600).optional(),
});

const completeRunSchema = z.object({
  workerId: z.string().trim().min(2).max(200),
  deliverableSummary: z.string().trim().min(2).max(2000),
  result: jsonObject.default({}),
});

const taskSchema = z.object({
  businessId: z.number().int().positive(),
  workflowId: z.string().trim().min(1).max(240).optional(),
  role: z.string().trim().min(1).max(80),
  title: z.string().trim().min(2).max(240),
  instructions: z.string().trim().min(2).max(4000),
  idempotencyKey: z.string().trim().min(4).max(200),
  ownerApprovalRequired: z.boolean().optional(),
  payload: jsonObject.default({}),
  sideEffect: z.object({
    effectKey: z.string().trim().min(4).max(200),
    effectType: z.enum(["external_delivery", "customer_notification", "service_update", "other"]),
  }).optional(),
});

const completeTaskSchema = z.object({
  workerId: z.string().trim().min(2).max(200),
  result: jsonObject.default({}),
});

const recoverSchema = z.object({
  businessId: z.number().int().positive(),
});

const resolveEffectSchema = z.object({
  resolution: z.enum(["done", "retry", "failed"]),
  note: z.string().trim().min(2).max(1000),
  providerReference: z.string().trim().max(240).optional(),
});

const ticketSchema = z.object({
  businessId: z.number().int().positive(),
  customerId: z.string().trim().min(1).max(240),
  workflowId: z.string().trim().min(1).max(240).optional(),
  serviceRunId: z.string().trim().min(1).max(240).optional(),
  idempotencyKey: z.string().trim().min(4).max(200),
  subject: z.string().trim().min(2).max(240),
  description: z.string().trim().min(2).max(4000),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
});

const ticketTransitionSchema = z.object({
  status: z.enum(["in_progress", "waiting_customer", "resolved", "closed"]),
  resolution: z.string().trim().max(2000).optional(),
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

router.post("/operations/workflows", async (req, res): Promise<void> => {
  const input = parseBody(workflowSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsWorkflow(userId, input), true);
});

router.get("/operations/workflows/:workflowId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getOperationsWorkflowDetail(userId, req.params.workflowId));
});

router.post("/operations/customers", async (req, res): Promise<void> => {
  const input = parseBody(customerSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsCustomer(userId, input), true);
});

router.post("/operations/customers/:customerId/consent", async (req, res): Promise<void> => {
  const input = parseBody(consentSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => updateOperationsConsent(userId, req.params.customerId, input));
});

router.post("/operations/deals", async (req, res): Promise<void> => {
  const input = parseBody(dealSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsDeal(userId, input), true);
});

router.post("/operations/deals/:dealId/advance", async (req, res): Promise<void> => {
  const input = parseBody(z.object({ targetStage: z.enum(["lead", "qualified", "proposal", "negotiation", "won", "lost"]) }), req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => advanceOperationsDeal(userId, req.params.dealId, input));
});

router.post("/operations/contracts", async (req, res): Promise<void> => {
  const input = parseBody(contractSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsContract(userId, input), true);
});

router.post("/operations/contracts/:contractId/:action", async (req, res): Promise<void> => {
  const action = req.params.action;
  if (!["send", "accept", "cancel"].includes(action)) {
    res.status(404).json({ error: "Unknown contract action" });
    return;
  }
  await handle(req, res, (userId) => transitionOperationsContract(userId, req.params.contractId, action as "send" | "accept" | "cancel"));
});

router.post("/operations/invoices", async (req, res): Promise<void> => {
  const input = parseBody(invoiceSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsInvoice(userId, input), true);
});

router.post("/operations/invoices/:invoiceId/:action", async (req, res): Promise<void> => {
  const action = req.params.action;
  if (action === "send" || action === "void") {
    await handle(req, res, (userId) => transitionOperationsInvoice(userId, req.params.invoiceId, action));
    return;
  }
  if (action === "record-payment") {
    const input = parseBody(paymentSchema, req.body, res);
    if (!input) return;
    await handle(req, res, (userId) => transitionOperationsInvoice(userId, req.params.invoiceId, "record-payment", input));
    return;
  }
  res.status(404).json({ error: "Unknown invoice action" });
});

router.post("/operations/service-plans", async (req, res): Promise<void> => {
  const input = parseBody(servicePlanSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsServicePlan(userId, input), true);
});

router.post("/operations/service-runs/:runId/claim", async (req, res): Promise<void> => {
  const input = parseBody(workerSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => claimOperationsServiceRun(userId, req.params.runId, input));
});

router.post("/operations/service-runs/:runId/complete", async (req, res): Promise<void> => {
  const input = parseBody(completeRunSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => completeOperationsServiceRun(userId, req.params.runId, input));
});

router.post("/operations/tasks", async (req, res): Promise<void> => {
  const input = parseBody(taskSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsTask(userId, input), true);
});

router.post("/operations/tasks/:taskId/sync-approval", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => syncOperationsTaskApproval(userId, req.params.taskId));
});

router.post("/operations/tasks/:taskId/:action", async (req, res): Promise<void> => {
  const action = req.params.action;
  if (action === "pause" || action === "resume") {
    await handle(req, res, (userId) => transitionOperationsTask(userId, req.params.taskId, action));
    return;
  }
  if (action === "claim" || action === "start-side-effect") {
    const input = parseBody(workerSchema, req.body, res);
    if (!input) return;
    await handle(req, res, (userId) => action === "claim"
      ? claimOperationsTask(userId, req.params.taskId, input)
      : startOperationsTaskSideEffect(userId, req.params.taskId, input));
    return;
  }
  if (action === "complete") {
    const input = parseBody(completeTaskSchema, req.body, res);
    if (!input) return;
    await handle(req, res, (userId) => completeOperationsTask(userId, req.params.taskId, input));
    return;
  }
  res.status(404).json({ error: "Unknown task action" });
});

router.post("/operations/recover", async (req, res): Promise<void> => {
  const input = parseBody(recoverSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => recoverExpiredOperationsWork(userId, input.businessId));
});

router.post("/operations/side-effects/:effectId/resolve", async (req, res): Promise<void> => {
  const input = parseBody(resolveEffectSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => resolveOperationsSideEffect(userId, req.params.effectId, input));
});

router.post("/operations/support-tickets", async (req, res): Promise<void> => {
  const input = parseBody(ticketSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => createOperationsSupportTicket(userId, input), true);
});

router.post("/operations/support-tickets/:ticketId/transition", async (req, res): Promise<void> => {
  const input = parseBody(ticketTransitionSchema, req.body, res);
  if (!input) return;
  await handle(req, res, (userId) => transitionOperationsSupportTicket(userId, req.params.ticketId, input));
});

export default router;
