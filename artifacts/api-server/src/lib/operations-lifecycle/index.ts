import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  ashMissionsTable,
  businessTeamTable,
  incomePlansTable,
  operationsConsentEvents,
  operationsContracts,
  operationsCustomers,
  operationsDeals,
  operationsEvents,
  operationsInvoices,
  operationsServicePlans,
  operationsServiceRuns,
  operationsSideEffects,
  operationsSupportTickets,
  operationsTasks,
  operationsWorkflowSteps,
  operationsWorkflows,
  pendingApprovalsTable,
} from "@workspace/db";
import { userOwnsBusiness } from "../tenant-access";
import { ensureVenture } from "../ventures";

export const OPERATIONS_WORKFLOW_STEPS = [
  { key: "consented_customer", title: "Establish a consented customer relationship" },
  { key: "accepted_contract", title: "Advance the pipeline and accept a contract" },
  { key: "settled_invoice", title: "Record invoice settlement" },
  { key: "delivered_service", title: "Complete recurring service delivery" },
  { key: "resolved_support", title: "Resolve customer support" },
] as const;

const DEAL_STAGES = ["lead", "qualified", "proposal", "negotiation", "won"] as const;
const CADENCES = ["one_time", "weekly", "monthly"] as const;

class ServiceException extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

function serviceError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function hasUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; cause?: unknown };
  if (row.code === "23505") return true;
  return hasUniqueViolation(row.cause);
}

async function capture<T>(work: () => Promise<T>): Promise<T | { error: string; status: number }> {
  try {
    return await work();
  } catch (error) {
    const known = serviceError(error);
    if (known) return known;
    if (hasUniqueViolation(error)) return { error: "The operation conflicts with an existing record; retry with the same idempotency key or use a different key", status: 409 };
    return Promise.reject(error);
  }
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function stableNormalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => stableNormalized(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableNormalized(item)]));
  }
  return value;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(stableNormalized(value))).digest("hex");
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function normalizeCurrency(value: string): string {
  const currency = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) fail(400, "currency must be a three-letter ISO code");
  return currency;
}

function positiveCents(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0 || value > 1_000_000_000) fail(400, `${name} must be positive integer cents`);
  return value;
}

function validDate(value: Date | string, name: string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) fail(400, `${name} must be a valid date`);
  return date;
}

async function requireBusinessAccess(userId: number, businessId: number): Promise<void> {
  if (!(await userOwnsBusiness(userId, businessId))) fail(403, "Business not found or not owned by caller");
}

async function recordEvent(tx: any, input: {
  userId: number;
  businessId: number;
  workflowDbId?: number | null;
  entityType: string;
  entityDbId?: number | null;
  eventType: string;
  payload?: Record<string, unknown>;
}) {
  await tx.insert(operationsEvents).values({
    userId: input.userId,
    businessId: input.businessId,
    workflowDbId: input.workflowDbId ?? null,
    eventKey: randomUUID(),
    entityType: input.entityType,
    entityDbId: input.entityDbId ?? null,
    eventType: input.eventType,
    payload: input.payload ?? {},
  });
}

function metadataFingerprint(row: { metadata?: unknown; payload?: unknown }, expected: string): boolean {
  return objectValue(row.metadata).requestFingerprint === expected || objectValue(row.payload).requestFingerprint === expected;
}

async function lockWorkflow(tx: any, userId: number, workflowId: string) {
  const rows = await tx.select().from(operationsWorkflows)
    .where(and(eq(operationsWorkflows.workflowId, workflowId), eq(operationsWorkflows.userId, userId)))
    .for("update");
  const workflow = rows[0];
  if (!workflow) fail(404, "Operations workflow not found");
  return workflow;
}

async function workflowForBusiness(tx: any, userId: number, businessId: number, workflowDbId: number | null | undefined) {
  if (workflowDbId == null) return null;
  const rows = await tx.select().from(operationsWorkflows)
    .where(and(
      eq(operationsWorkflows.id, workflowDbId),
      eq(operationsWorkflows.userId, userId),
      eq(operationsWorkflows.businessId, businessId),
    ));
  if (!rows[0]) fail(403, "Operations workflow does not belong to this business");
  return rows[0];
}

async function employeeForRole(tx: any, userId: number, businessId: number, role: string) {
  const rows = await tx.select().from(businessTeamTable)
    .where(and(
      eq(businessTeamTable.userId, userId),
      eq(businessTeamTable.businessId, businessId),
      eq(businessTeamTable.role, role),
    ));
  if (!rows[0]) fail(404, `No durable ${role} employee exists for this business`);
  return rows[0];
}

async function completeStep(tx: any, workflowDbId: number, stepKey: string, evidence: Record<string, unknown>) {
  await tx.update(operationsWorkflowSteps).set({
    status: "completed",
    evidence,
    completedAt: new Date(),
    updatedAt: new Date(),
  }).where(and(
    eq(operationsWorkflowSteps.workflowDbId, workflowDbId),
    eq(operationsWorkflowSteps.stepKey, stepKey),
    eq(operationsWorkflowSteps.status, "pending"),
  ));
}

async function syncWorkflowProgress(tx: any, userId: number, businessId: number, workflowDbId: number) {
  const workflows = await tx.select().from(operationsWorkflows)
    .where(and(eq(operationsWorkflows.id, workflowDbId), eq(operationsWorkflows.userId, userId)))
    .for("update");
  const workflow = workflows[0];
  if (!workflow) fail(404, "Operations workflow not found");

  const customers = await tx.select().from(operationsCustomers)
    .where(and(eq(operationsCustomers.workflowDbId, workflowDbId), eq(operationsCustomers.userId, userId)));
  const consented = customers.find((row: any) => row.consentStatus === "granted");
  if (consented) await completeStep(tx, workflowDbId, "consented_customer", { customerId: consented.customerId });

  const contracts = await tx.select().from(operationsContracts)
    .where(and(eq(operationsContracts.workflowDbId, workflowDbId), eq(operationsContracts.userId, userId)));
  const accepted = contracts.find((row: any) => row.status === "accepted");
  if (accepted) await completeStep(tx, workflowDbId, "accepted_contract", { contractId: accepted.contractId });

  const invoices = await tx.select().from(operationsInvoices)
    .where(and(eq(operationsInvoices.workflowDbId, workflowDbId), eq(operationsInvoices.userId, userId)));
  const paid = invoices.find((row: any) => row.status === "paid");
  if (paid) await completeStep(tx, workflowDbId, "settled_invoice", { invoiceId: paid.invoiceId });

  const runs = await tx.select().from(operationsServiceRuns)
    .where(and(eq(operationsServiceRuns.workflowDbId, workflowDbId), eq(operationsServiceRuns.userId, userId)));
  const delivered = runs.find((row: any) => row.status === "completed");
  if (delivered) await completeStep(tx, workflowDbId, "delivered_service", { runId: delivered.runId });

  const tickets = await tx.select().from(operationsSupportTickets)
    .where(and(eq(operationsSupportTickets.workflowDbId, workflowDbId), eq(operationsSupportTickets.userId, userId)));
  const resolved = tickets.find((row: any) => ["resolved", "closed"].includes(row.status));
  if (resolved) await completeStep(tx, workflowDbId, "resolved_support", { ticketId: resolved.ticketId });

  const steps = await tx.select().from(operationsWorkflowSteps).where(eq(operationsWorkflowSteps.workflowDbId, workflowDbId));
  const complete = steps.length > 0 && steps.every((row: any) => row.status === "completed");
  let completedWorkflow = workflow;
  if (complete && workflow.status !== "completed") {
    const updated = await tx.update(operationsWorkflows).set({
      status: "completed",
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(operationsWorkflows.id, workflowDbId)).returning();
    completedWorkflow = updated[0] ?? workflow;
    await recordEvent(tx, {
      userId,
      businessId,
      workflowDbId,
      entityType: "workflow",
      entityDbId: workflowDbId,
      eventType: "workflow_completed",
    });
    if (workflow.missionDbId && objectValue(workflow.metadata).ownedMission === true) {
      const missions = await tx.select().from(ashMissionsTable)
        .where(and(eq(ashMissionsTable.id, workflow.missionDbId), eq(ashMissionsTable.userId, userId)))
        .for("update");
      const mission = missions[0];
      if (mission && mission.businessId === businessId && mission.status !== "cancelled") {
        await tx.update(ashMissionsTable).set({
          status: "completed",
          completedAt: new Date(),
          waitingFor: null,
          approvalId: null,
          leaseUntil: null,
          steps: mission.steps.map((step: any) => ({ ...step, status: "done" })),
          updatedAt: new Date(),
        }).where(eq(ashMissionsTable.id, mission.id));
      }
    }
  }
  return { workflow: completedWorkflow, steps, complete };
}

export async function createOperationsWorkflow(userId: number, input: {
  businessId: number;
  objective: string;
  idempotencyKey: string;
  missionId?: number;
  incomePlanId?: number;
  metadata?: Record<string, unknown>;
}) {
  return capture(async () => {
    await requireBusinessAccess(userId, input.businessId);
    await ensureVenture(userId, input.businessId);
    const expectedFingerprint = fingerprint({
      businessId: input.businessId,
      objective: input.objective,
      missionId: input.missionId ?? null,
      incomePlanId: input.incomePlanId ?? null,
      metadata: input.metadata ?? {},
    });
    const [existing] = await db.select().from(operationsWorkflows)
      .where(and(eq(operationsWorkflows.businessId, input.businessId), eq(operationsWorkflows.idempotencyKey, input.idempotencyKey)));
    if (existing) {
      if (!metadataFingerprint(existing, expectedFingerprint)) fail(409, "Workflow idempotency key was already used with different parameters");
      const steps = await db.select().from(operationsWorkflowSteps).where(eq(operationsWorkflowSteps.workflowDbId, existing.id));
      return { duplicate: true, workflow: existing, steps };
    }

    return db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('operations_workflow_create'), ${input.businessId}::int)`);
      const concurrentRows = await tx.select().from(operationsWorkflows)
        .where(and(eq(operationsWorkflows.businessId, input.businessId), eq(operationsWorkflows.idempotencyKey, input.idempotencyKey)));
      if (concurrentRows[0]) {
        if (!metadataFingerprint(concurrentRows[0], expectedFingerprint)) fail(409, "Workflow idempotency key was already used with different parameters");
        const steps = await tx.select().from(operationsWorkflowSteps).where(eq(operationsWorkflowSteps.workflowDbId, concurrentRows[0].id));
        return { duplicate: true, workflow: concurrentRows[0], steps };
      }
      let missionDbId: number | null = null;
      let ownedMission = false;
      if (input.missionId != null) {
        const missions = await tx.select().from(ashMissionsTable)
          .where(and(eq(ashMissionsTable.id, input.missionId), eq(ashMissionsTable.userId, userId)));
        const mission = missions[0];
        if (!mission || mission.businessId !== input.businessId) fail(403, "Mission not found for this business");
        const existingMissionWorkflows = await tx.select({ id: operationsWorkflows.id }).from(operationsWorkflows)
          .where(eq(operationsWorkflows.missionDbId, mission.id));
        if (existingMissionWorkflows[0]) fail(409, "Mission is already attached to an operations workflow");
        missionDbId = mission.id;
      } else {
        let incomePlanId: number | null = null;
        if (input.incomePlanId != null) {
          const plans = await tx.select().from(incomePlansTable)
            .where(and(eq(incomePlansTable.id, input.incomePlanId), eq(incomePlansTable.userId, userId)));
          const plan = plans[0];
          if (!plan || plan.businessId !== input.businessId || plan.status !== "approved") {
            fail(403, "Approved income plan not found for this business");
          }
          if (plan.missionId != null) fail(409, "Income plan is already attached to a mission");
          incomePlanId = plan.id;
        }
        const inserted = await tx.insert(ashMissionsTable).values({
          userId,
          businessId: input.businessId,
          planId: incomePlanId,
          goal: input.objective.slice(0, 2000),
          status: "paused",
          waitingFor: "Operations workflow execution",
          steps: OPERATIONS_WORKFLOW_STEPS.map((step) => ({ title: step.title, status: "pending" as const })),
        }).returning();
        missionDbId = inserted[0]!.id;
        ownedMission = true;
        if (incomePlanId) {
          await tx.update(incomePlansTable).set({ missionId: missionDbId }).where(eq(incomePlansTable.id, incomePlanId));
        }
      }
      const metadata = {
        ...(input.metadata ?? {}),
        ownedMission,
        requestFingerprint: expectedFingerprint,
      };
      const workflows = await tx.insert(operationsWorkflows).values({
        workflowId: publicId("opwf"),
        userId,
        businessId: input.businessId,
        missionDbId,
        objective: input.objective,
        idempotencyKey: input.idempotencyKey,
        metadata,
      }).returning();
      const workflow = workflows[0]!;
      const steps = [] as any[];
      for (const [index, step] of OPERATIONS_WORKFLOW_STEPS.entries()) {
        const inserted = await tx.insert(operationsWorkflowSteps).values({
          stepId: publicId("opstep"),
          workflowDbId: workflow.id,
          userId,
          businessId: input.businessId,
          stepKey: step.key,
          title: step.title,
          stepOrder: index + 1,
        }).returning();
        steps.push(inserted[0]);
      }
      await recordEvent(tx, {
        userId,
        businessId: input.businessId,
        workflowDbId: workflow.id,
        entityType: "workflow",
        entityDbId: workflow.id,
        eventType: "workflow_created",
        payload: { objective: input.objective, missionDbId },
      });
      return { duplicate: false, workflow, steps };
    });
  });
}

export async function createOperationsCustomer(userId: number, input: {
  businessId: number;
  workflowId?: string;
  email: string;
  name: string;
  metadata?: Record<string, unknown>;
}) {
  return capture(async () => {
    await requireBusinessAccess(userId, input.businessId);
    const email = input.email.trim().toLowerCase();
    return db.transaction(async (tx) => {
      let workflowDbId: number | null = null;
      if (input.workflowId) workflowDbId = (await lockWorkflow(tx, userId, input.workflowId)).id;
      await workflowForBusiness(tx, userId, input.businessId, workflowDbId);
      const existingRows = await tx.select().from(operationsCustomers)
        .where(and(eq(operationsCustomers.businessId, input.businessId), eq(operationsCustomers.email, email)))
        .for("key share");
      const existing = existingRows[0];
      if (existing) {
        const same = existing.name === input.name
          && (existing.workflowDbId ?? null) === workflowDbId
          && fingerprint(existing.metadata ?? {}) === fingerprint(input.metadata ?? {});
        if (!same) fail(409, "Customer email already exists for this business with different parameters");
        return { duplicate: true, customer: existing };
      }
      const inserted = await tx.insert(operationsCustomers).values({
        customerId: publicId("opcust"),
        userId,
        businessId: input.businessId,
        workflowDbId,
        email,
        name: input.name,
        metadata: input.metadata ?? {},
      }).returning();
      await recordEvent(tx, {
        userId,
        businessId: input.businessId,
        workflowDbId,
        entityType: "customer",
        entityDbId: inserted[0]!.id,
        eventType: "customer_created",
      });
      return { duplicate: false, customer: inserted[0] };
    });
  });
}

export async function updateOperationsConsent(userId: number, customerId: string, input: {
  action: "grant" | "withdraw";
  permissions?: string[];
  note?: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(operationsCustomers)
      .where(and(eq(operationsCustomers.customerId, customerId), eq(operationsCustomers.userId, userId)))
      .for("update");
    const customer = rows[0];
    if (!customer) fail(404, "Operations customer not found");
    await requireBusinessAccess(userId, customer.businessId);
    const target = input.action === "grant" ? "granted" : "withdrawn";
    const permissions = input.action === "grant" ? [...new Set(input.permissions ?? [])].sort() : [];
    if (customer.consentStatus === target) {
      if (input.action === "grant" && JSON.stringify(customer.consentPermissions ?? []) !== JSON.stringify(permissions)) {
        fail(409, "Customer consent is already granted with different permissions");
      }
      return { duplicate: true, customer };
    }
    if (input.action === "grant" && permissions.length === 0) fail(400, "Consent grant requires at least one permission");
    const version = customer.consentVersion + 1;
    const updatedRows = await tx.update(operationsCustomers).set({
      consentStatus: target,
      consentVersion: version,
      consentPermissions: permissions,
      consentUpdatedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(operationsCustomers.id, customer.id)).returning();
    await tx.insert(operationsConsentEvents).values({
      userId,
      businessId: customer.businessId,
      customerDbId: customer.id,
      eventType: input.action,
      version,
      permissions,
      note: input.note ?? null,
    });
    await recordEvent(tx, {
      userId,
      businessId: customer.businessId,
      workflowDbId: customer.workflowDbId,
      entityType: "customer",
      entityDbId: customer.id,
      eventType: `consent_${input.action}`,
      payload: { version, permissions },
    });
    if (customer.workflowDbId && input.action === "grant") {
      await syncWorkflowProgress(tx, userId, customer.businessId, customer.workflowDbId);
    }
    return { duplicate: false, customer: updatedRows[0] };
  }));
}

async function lockCustomer(tx: any, userId: number, customerId: string) {
  const rows = await tx.select().from(operationsCustomers)
    .where(and(eq(operationsCustomers.customerId, customerId), eq(operationsCustomers.userId, userId)))
    .for("update");
  const customer = rows[0];
  if (!customer) fail(404, "Operations customer not found");
  await requireBusinessAccess(userId, customer.businessId);
  return customer;
}

function requireConsent(customer: any, permission?: string) {
  if (customer?.consentStatus !== "granted") fail(409, "Active customer consent is required for this operation");
  if (permission && (!Array.isArray(customer.consentPermissions) || !customer.consentPermissions.includes(permission))) {
    fail(409, `Customer consent does not permit ${permission}`);
  }
}

export async function createOperationsDeal(userId: number, input: {
  businessId: number;
  customerId: string;
  workflowId?: string;
  idempotencyKey: string;
  title: string;
  valueCents: number;
  currency?: string;
  metadata?: Record<string, unknown>;
}) {
  return capture(async () => db.transaction(async (tx) => {
    await requireBusinessAccess(userId, input.businessId);
    const customer = await lockCustomer(tx, userId, input.customerId);
    if (customer.businessId !== input.businessId) fail(403, "Customer does not belong to this business");
    const workflowDbId = input.workflowId ? (await lockWorkflow(tx, userId, input.workflowId)).id : customer.workflowDbId;
    await workflowForBusiness(tx, userId, input.businessId, workflowDbId);
    if (customer.workflowDbId != null && workflowDbId != null && customer.workflowDbId !== workflowDbId) {
      fail(409, "Deal workflow does not match the customer workflow");
    }
    const currency = normalizeCurrency(input.currency ?? "USD");
    positiveCents(input.valueCents, "valueCents");
    const expectedFingerprint = fingerprint({ customerId: customer.customerId, title: input.title, valueCents: input.valueCents, currency, workflowDbId, metadata: input.metadata ?? {} });
    const existingRows = await tx.select().from(operationsDeals)
      .where(and(eq(operationsDeals.businessId, input.businessId), eq(operationsDeals.idempotencyKey, input.idempotencyKey)));
    if (existingRows[0]) {
      if (!metadataFingerprint(existingRows[0], expectedFingerprint)) fail(409, "Deal idempotency key was already used with different parameters");
      return { duplicate: true, deal: existingRows[0] };
    }
    const inserted = await tx.insert(operationsDeals).values({
      dealId: publicId("opdeal"),
      userId,
      businessId: input.businessId,
      workflowDbId,
      customerDbId: customer.id,
      idempotencyKey: input.idempotencyKey,
      title: input.title,
      valueCents: input.valueCents,
      currency,
      metadata: { ...(input.metadata ?? {}), requestFingerprint: expectedFingerprint },
    }).returning();
    await recordEvent(tx, { userId, businessId: input.businessId, workflowDbId, entityType: "deal", entityDbId: inserted[0]!.id, eventType: "deal_created" });
    return { duplicate: false, deal: inserted[0] };
  }));
}

export async function advanceOperationsDeal(userId: number, dealId: string, input: { targetStage: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(operationsDeals)
      .where(and(eq(operationsDeals.dealId, dealId), eq(operationsDeals.userId, userId)))
      .for("update");
    const deal = rows[0];
    if (!deal) fail(404, "Operations deal not found");
    await requireBusinessAccess(userId, deal.businessId);
    if (deal.status !== "open") fail(409, `Deal is already ${deal.status}`);
    const target = input.targetStage;
    if (target === "lost") {
      const updated = await tx.update(operationsDeals).set({ stage: "lost", status: "lost", closedAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsDeals.id, deal.id)).returning();
      return { deal: updated[0] };
    }
    const currentIndex = DEAL_STAGES.indexOf(deal.stage as any);
    const targetIndex = DEAL_STAGES.indexOf(target as any);
    if (targetIndex < 0) fail(400, "targetStage must be a valid pipeline stage or lost");
    if (targetIndex !== currentIndex + 1) fail(409, "Pipeline stages must advance one step at a time");
    const patch: Record<string, unknown> = { stage: target, updatedAt: new Date() };
    if (target === "won") Object.assign(patch, { status: "won", closedAt: new Date() });
    const updated = await tx.update(operationsDeals).set(patch).where(eq(operationsDeals.id, deal.id)).returning();
    if (target === "won") {
      await tx.update(operationsCustomers).set({ status: "customer", updatedAt: new Date() }).where(eq(operationsCustomers.id, deal.customerDbId));
    }
    await recordEvent(tx, { userId, businessId: deal.businessId, workflowDbId: deal.workflowDbId, entityType: "deal", entityDbId: deal.id, eventType: `deal_${target}` });
    return { deal: updated[0] };
  }));
}

export async function createOperationsContract(userId: number, input: {
  businessId: number;
  customerId: string;
  dealId?: string;
  workflowId?: string;
  idempotencyKey: string;
  title: string;
  totalCents: number;
  currency?: string;
  terms?: Record<string, unknown>;
}) {
  return capture(async () => db.transaction(async (tx) => {
    await requireBusinessAccess(userId, input.businessId);
    const customer = await lockCustomer(tx, userId, input.customerId);
    if (customer.businessId !== input.businessId) fail(403, "Customer does not belong to this business");
    let deal: any = null;
    if (input.dealId) {
      const rows = await tx.select().from(operationsDeals)
        .where(and(eq(operationsDeals.dealId, input.dealId), eq(operationsDeals.userId, userId)));
      deal = rows[0];
      if (!deal) fail(404, "Operations deal not found");
      if (deal.customerDbId !== customer.id || deal.businessId !== input.businessId) fail(403, "Deal does not belong to this customer and business");
      if (deal.status === "lost") fail(409, "Cannot contract a lost deal");
    }
    const workflowDbId = input.workflowId ? (await lockWorkflow(tx, userId, input.workflowId)).id : (deal?.workflowDbId ?? customer.workflowDbId);
    await workflowForBusiness(tx, userId, input.businessId, workflowDbId);
    if (deal?.workflowDbId != null && workflowDbId != null && deal.workflowDbId !== workflowDbId) fail(409, "Contract workflow does not match the deal workflow");
    if (customer.workflowDbId != null && workflowDbId != null && customer.workflowDbId !== workflowDbId) fail(409, "Contract workflow does not match the customer workflow");
    const currency = normalizeCurrency(input.currency ?? "USD");
    positiveCents(input.totalCents, "totalCents");
    const expectedFingerprint = fingerprint({ customerId: customer.customerId, dealId: deal?.dealId ?? null, workflowDbId, title: input.title, totalCents: input.totalCents, currency, terms: input.terms ?? {} });
    const existingRows = await tx.select().from(operationsContracts)
      .where(and(eq(operationsContracts.businessId, input.businessId), eq(operationsContracts.idempotencyKey, input.idempotencyKey)));
    if (existingRows[0]) {
      if (!metadataFingerprint(existingRows[0], expectedFingerprint)) fail(409, "Contract idempotency key was already used with different parameters");
      return { duplicate: true, contract: existingRows[0] };
    }
    const inserted = await tx.insert(operationsContracts).values({
      contractId: publicId("opcontract"),
      userId,
      businessId: input.businessId,
      workflowDbId,
      customerDbId: customer.id,
      dealDbId: deal?.id ?? null,
      idempotencyKey: input.idempotencyKey,
      title: input.title,
      totalCents: input.totalCents,
      currency,
      terms: input.terms ?? {},
      metadata: { requestFingerprint: expectedFingerprint },
    }).returning();
    const contract = inserted[0]!;
    await recordEvent(tx, { userId, businessId: input.businessId, workflowDbId, entityType: "contract", entityDbId: contract.id, eventType: "contract_created" });
    return { duplicate: false, contract };
  }));
}

async function lockContract(tx: any, userId: number, contractId: string) {
  const rows = await tx.select().from(operationsContracts)
    .where(and(eq(operationsContracts.contractId, contractId), eq(operationsContracts.userId, userId)))
    .for("update");
  const contract = rows[0];
  if (!contract) fail(404, "Operations contract not found");
  await requireBusinessAccess(userId, contract.businessId);
  return contract;
}

async function customerForContract(tx: any, userId: number, contract: any) {
  const rows = await tx.select().from(operationsCustomers)
    .where(and(eq(operationsCustomers.id, contract.customerDbId), eq(operationsCustomers.userId, userId)));
  if (!rows[0]) fail(404, "Operations customer not found");
  return rows[0];
}

export async function transitionOperationsContract(userId: number, contractId: string, action: "send" | "accept" | "cancel") {
  return capture(async () => db.transaction(async (tx) => {
    const contract = await lockContract(tx, userId, contractId);
    const customer = await customerForContract(tx, userId, contract);
    if (action === "send") {
      if (contract.status === "sent") return { duplicate: true, contract };
      if (contract.status !== "draft") fail(409, `Cannot send a ${contract.status} contract`);
      requireConsent(customer, "contracts");
      const updated = await tx.update(operationsContracts).set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsContracts.id, contract.id)).returning();
      await recordEvent(tx, { userId, businessId: contract.businessId, workflowDbId: contract.workflowDbId, entityType: "contract", entityDbId: contract.id, eventType: "contract_sent" });
      return { contract: updated[0] };
    }
    if (action === "accept") {
      if (contract.status === "accepted") return { duplicate: true, contract };
      if (contract.status !== "sent") fail(409, `Cannot accept a ${contract.status} contract`);
      requireConsent(customer, "contracts");
      if (contract.dealDbId) {
        const deals = await tx.select().from(operationsDeals).where(eq(operationsDeals.id, contract.dealDbId)).for("update");
        const deal = deals[0];
        if (deal && deal.status === "open") {
          if (deal.stage !== "negotiation") fail(409, "The linked deal must reach negotiation before contract acceptance");
          await tx.update(operationsDeals).set({ stage: "won", status: "won", closedAt: new Date(), updatedAt: new Date() })
            .where(eq(operationsDeals.id, deal.id));
        }
      }
      const updated = await tx.update(operationsContracts).set({ status: "accepted", acceptedAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsContracts.id, contract.id)).returning();
      await tx.update(operationsCustomers).set({ status: "customer", updatedAt: new Date() }).where(eq(operationsCustomers.id, customer.id));
      await recordEvent(tx, { userId, businessId: contract.businessId, workflowDbId: contract.workflowDbId, entityType: "contract", entityDbId: contract.id, eventType: "contract_accepted" });
      if (contract.workflowDbId) await syncWorkflowProgress(tx, userId, contract.businessId, contract.workflowDbId);
      return { contract: updated[0] };
    }
    if (contract.status === "accepted") fail(409, "Accepted contracts cannot be cancelled in this phase");
    if (contract.status === "cancelled") return { duplicate: true, contract };
    const updated = await tx.update(operationsContracts).set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
      .where(eq(operationsContracts.id, contract.id)).returning();
    await recordEvent(tx, { userId, businessId: contract.businessId, workflowDbId: contract.workflowDbId, entityType: "contract", entityDbId: contract.id, eventType: "contract_cancelled" });
    return { contract: updated[0] };
  }));
}

export async function createOperationsInvoice(userId: number, input: {
  businessId: number;
  contractId: string;
  invoiceNumber: string;
  amountCents: number;
  currency?: string;
  dueAt: Date | string;
  metadata?: Record<string, unknown>;
}) {
  return capture(async () => db.transaction(async (tx) => {
    await requireBusinessAccess(userId, input.businessId);
    const contract = await lockContract(tx, userId, input.contractId);
    if (contract.businessId !== input.businessId) fail(403, "Contract does not belong to this business");
    if (contract.status !== "accepted") fail(409, "Invoices require an accepted contract");
    positiveCents(input.amountCents, "amountCents");
    if (input.amountCents > contract.totalCents) fail(400, "Invoice amount cannot exceed the contract total");
    const currency = normalizeCurrency(input.currency ?? contract.currency);
    if (currency !== contract.currency) fail(409, "Invoice currency must match the contract currency");
    const dueAt = validDate(input.dueAt, "dueAt");
    const existingRows = await tx.select().from(operationsInvoices)
      .where(and(eq(operationsInvoices.businessId, input.businessId), eq(operationsInvoices.invoiceNumber, input.invoiceNumber)));
    if (existingRows[0]) {
      const existing = existingRows[0];
      const same = existing.contractDbId === contract.id
        && existing.amountCents === input.amountCents
        && existing.currency === currency
        && existing.dueAt.getTime() === dueAt.getTime()
        && fingerprint(existing.metadata ?? {}) === fingerprint(input.metadata ?? {});
      if (!same) fail(409, "Invoice number already exists for this business with different parameters");
      return { duplicate: true, invoice: existing };
    }
    const prior = await tx.select().from(operationsInvoices).where(eq(operationsInvoices.contractDbId, contract.id));
    const committed = prior.filter((row: any) => row.status !== "void").reduce((sum: number, row: any) => sum + row.amountCents, 0);
    if (committed + input.amountCents > contract.totalCents) fail(409, "Invoices would exceed the contract total");
    const inserted = await tx.insert(operationsInvoices).values({
      invoiceId: publicId("opinvoice"),
      userId,
      businessId: input.businessId,
      workflowDbId: contract.workflowDbId,
      customerDbId: contract.customerDbId,
      contractDbId: contract.id,
      invoiceNumber: input.invoiceNumber,
      amountCents: input.amountCents,
      currency,
      dueAt,
      metadata: input.metadata ?? {},
    }).returning();
    await recordEvent(tx, { userId, businessId: input.businessId, workflowDbId: contract.workflowDbId, entityType: "invoice", entityDbId: inserted[0]!.id, eventType: "invoice_created" });
    return { duplicate: false, invoice: inserted[0] };
  }));
}

async function lockInvoice(tx: any, userId: number, invoiceId: string) {
  const rows = await tx.select().from(operationsInvoices)
    .where(and(eq(operationsInvoices.invoiceId, invoiceId), eq(operationsInvoices.userId, userId)))
    .for("update");
  const invoice = rows[0];
  if (!invoice) fail(404, "Operations invoice not found");
  await requireBusinessAccess(userId, invoice.businessId);
  return invoice;
}

export async function transitionOperationsInvoice(userId: number, invoiceId: string, action: "send" | "void" | "record-payment", input: {
  amountCents?: number;
  currency?: string;
  paymentReference?: string;
  occurredAt?: Date | string;
} = {}) {
  return capture(async () => db.transaction(async (tx) => {
    const invoice = await lockInvoice(tx, userId, invoiceId);
    if (action === "send") {
      if (invoice.status === "sent") return { duplicate: true, invoice };
      if (invoice.status !== "draft") fail(409, `Cannot send a ${invoice.status} invoice`);
      const customers = await tx.select().from(operationsCustomers).where(eq(operationsCustomers.id, invoice.customerDbId));
      requireConsent(customers[0], "invoices");
      const updated = await tx.update(operationsInvoices).set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsInvoices.id, invoice.id)).returning();
      await recordEvent(tx, { userId, businessId: invoice.businessId, workflowDbId: invoice.workflowDbId, entityType: "invoice", entityDbId: invoice.id, eventType: "invoice_sent" });
      return { invoice: updated[0] };
    }
    if (action === "void") {
      if (invoice.status === "void") return { duplicate: true, invoice };
      if (invoice.status === "paid") fail(409, "Paid invoices cannot be voided");
      const updated = await tx.update(operationsInvoices).set({ status: "void", updatedAt: new Date() })
        .where(eq(operationsInvoices.id, invoice.id)).returning();
      await recordEvent(tx, { userId, businessId: invoice.businessId, workflowDbId: invoice.workflowDbId, entityType: "invoice", entityDbId: invoice.id, eventType: "invoice_voided" });
      return { invoice: updated[0] };
    }
    if (!input.paymentReference?.trim()) fail(400, "paymentReference is required");
    if (input.amountCents !== invoice.amountCents) fail(409, "Recorded payment must exactly equal the invoice amount");
    if (normalizeCurrency(input.currency ?? invoice.currency) !== invoice.currency) fail(409, "Payment currency must match the invoice currency");
    const occurredAt = input.occurredAt ? validDate(input.occurredAt, "occurredAt") : new Date();
    if (occurredAt.getTime() > Date.now()) fail(400, "Payment cannot be recorded in the future");
    if (invoice.status === "paid") {
      if (invoice.paymentReference !== input.paymentReference.trim()) fail(409, "Invoice is already paid with a different payment reference");
      if (input.occurredAt && invoice.paidAt?.getTime() !== occurredAt.getTime()) fail(409, "Invoice payment was already recorded at a different time");
      return { duplicate: true, invoice };
    }
    if (invoice.status !== "sent") fail(409, `Cannot record payment for a ${invoice.status} invoice`);
    const updated = await tx.update(operationsInvoices).set({
      status: "paid",
      paidAt: occurredAt,
      paymentReference: input.paymentReference.trim(),
      updatedAt: new Date(),
    }).where(eq(operationsInvoices.id, invoice.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: invoice.businessId,
      workflowDbId: invoice.workflowDbId,
      entityType: "invoice",
      entityDbId: invoice.id,
      eventType: "invoice_payment_recorded",
      payload: { amountCents: invoice.amountCents, currency: invoice.currency, paymentReference: input.paymentReference.trim() },
    });
    if (invoice.workflowDbId) await syncWorkflowProgress(tx, userId, invoice.businessId, invoice.workflowDbId);
    return { invoice: updated[0] };
  }));
}

function nextOccurrence(cadence: string, at: Date): Date | null {
  const next = new Date(at.getTime());
  if (cadence === "one_time") return null;
  if (cadence === "weekly") next.setUTCDate(next.getUTCDate() + 7);
  else if (cadence === "monthly") {
    const day = next.getUTCDate();
    next.setUTCMonth(next.getUTCMonth() + 1);
    if (next.getUTCDate() !== day) next.setUTCDate(0);
  }
  else fail(400, "cadence must be one_time, weekly or monthly");
  return next;
}

async function insertServiceRunEffect(tx: any, run: any, plan: any) {
  const inserted = await tx.insert(operationsSideEffects).values({
    effectId: publicId("opeffect"),
    userId: run.userId,
    businessId: run.businessId,
    runDbId: run.id,
    effectKey: `service_run_delivery:${run.runId}`,
    effectType: "service_update",
    payloadFingerprint: fingerprint({ runId: run.runId, deliverable: plan.deliverable, occurrenceAt: run.occurrenceAt.toISOString() }),
  }).returning();
  return inserted[0];
}

async function createServiceRun(tx: any, plan: any, occurrenceAt: Date, employeeDbId: number | null) {
  const inserted = await tx.insert(operationsServiceRuns).values({
    runId: publicId("oprun"),
    userId: plan.userId,
    businessId: plan.businessId,
    workflowDbId: plan.workflowDbId,
    planDbId: plan.id,
    employeeDbId,
    occurrenceAt,
  }).returning();
  const run = inserted[0]!;
  const effect = await insertServiceRunEffect(tx, run, plan);
  return { run, effect };
}

async function runSideEffect(tx: any, runDbId: number) {
  const rows = await tx.select().from(operationsSideEffects).where(eq(operationsSideEffects.runDbId, runDbId));
  return rows[0] ?? null;
}

export async function createOperationsServicePlan(userId: number, input: {
  businessId: number;
  contractId: string;
  idempotencyKey: string;
  deliverable: string;
  cadence: "one_time" | "weekly" | "monthly";
  employeeRole?: string;
  startAt: Date | string;
  metadata?: Record<string, unknown>;
}) {
  return capture(async () => db.transaction(async (tx) => {
    await requireBusinessAccess(userId, input.businessId);
    const contract = await lockContract(tx, userId, input.contractId);
    if (contract.businessId !== input.businessId) fail(403, "Contract does not belong to this business");
    if (contract.status !== "accepted") fail(409, "Recurring service requires an accepted contract");
    requireConsent(await customerForContract(tx, userId, contract), "service_delivery");
    if (!CADENCES.includes(input.cadence)) fail(400, "cadence must be one_time, weekly or monthly");
    const role = input.employeeRole ?? "operations";
    const employee = await employeeForRole(tx, userId, input.businessId, role);
    const startAt = validDate(input.startAt, "startAt");
    const expectedFingerprint = fingerprint({ contractId: contract.contractId, deliverable: input.deliverable, cadence: input.cadence, employeeRole: role, startAt, metadata: input.metadata ?? {} });
    const existingRows = await tx.select().from(operationsServicePlans)
      .where(and(eq(operationsServicePlans.businessId, input.businessId), eq(operationsServicePlans.idempotencyKey, input.idempotencyKey)));
    if (existingRows[0]) {
      if (!metadataFingerprint(existingRows[0], expectedFingerprint)) fail(409, "Service plan idempotency key was already used with different parameters");
      const firstRuns = await tx.select().from(operationsServiceRuns)
        .where(and(eq(operationsServiceRuns.planDbId, existingRows[0].id), eq(operationsServiceRuns.occurrenceAt, startAt)));
      return { duplicate: true, plan: existingRows[0], firstRun: firstRuns[0] ?? null };
    }
    const inserted = await tx.insert(operationsServicePlans).values({
      planId: publicId("opplan"),
      userId,
      businessId: input.businessId,
      workflowDbId: contract.workflowDbId,
      contractDbId: contract.id,
      idempotencyKey: input.idempotencyKey,
      deliverable: input.deliverable,
      cadence: input.cadence,
      employeeRole: role,
      startAt,
      nextRunAt: startAt,
      metadata: { ...(input.metadata ?? {}), requestFingerprint: expectedFingerprint },
    }).returning();
    const plan = inserted[0]!;
    const first = await createServiceRun(tx, plan, startAt, employee.id);
    await recordEvent(tx, { userId, businessId: input.businessId, workflowDbId: contract.workflowDbId, entityType: "service_plan", entityDbId: plan.id, eventType: "service_plan_created" });
    return { duplicate: false, plan, firstRun: first.run, sideEffect: first.effect };
  }));
}

async function lockRun(tx: any, userId: number, runId: string) {
  const rows = await tx.select().from(operationsServiceRuns)
    .where(and(eq(operationsServiceRuns.runId, runId), eq(operationsServiceRuns.userId, userId)))
    .for("update");
  const run = rows[0];
  if (!run) fail(404, "Operations service run not found");
  await requireBusinessAccess(userId, run.businessId);
  return run;
}

async function employeeActiveForRunOrTask(tx: any, userId: number, businessId: number, role: string) {
  const employee = await employeeForRole(tx, userId, businessId, role);
  if (employee.status === "paused") fail(409, `The durable ${role} employee is paused for this business`);
  return employee;
}

async function requireRunDeliveryConsent(tx: any, userId: number, plan: any) {
  const contracts = await tx.select().from(operationsContracts).where(eq(operationsContracts.id, plan.contractDbId));
  if (!contracts[0]) fail(404, "Operations contract not found for service plan");
  requireConsent(await customerForContract(tx, userId, contracts[0]), "service_delivery");
}

function requireLiveLease(row: any, workerId: string, label: string) {
  if (row.leaseWorker !== workerId) fail(409, `${label} is not claimed by this worker`);
  if (!row.leaseUntil || row.leaseUntil.getTime() <= Date.now()) fail(409, `${label} lease has expired; recover the work before continuing`);
}

export async function claimOperationsServiceRun(userId: number, runId: string, input: { workerId: string; leaseSeconds?: number }) {
  return capture(async () => db.transaction(async (tx) => {
    const run = await lockRun(tx, userId, runId);
    if (run.status === "running" && run.leaseWorker === input.workerId && run.leaseUntil && run.leaseUntil.getTime() > Date.now()) {
      return { duplicate: true, run, sideEffect: await runSideEffect(tx, run.id) };
    }
    if (run.status !== "scheduled") fail(409, `Cannot claim a ${run.status} service run`);
    if (run.occurrenceAt > new Date()) fail(409, "Service run is not due yet");
    const plans = await tx.select().from(operationsServicePlans).where(eq(operationsServicePlans.id, run.planDbId));
    const plan = plans[0];
    if (!plan || plan.status !== "active") fail(409, "Service plan is not active");
    await employeeActiveForRunOrTask(tx, userId, run.businessId, plan.employeeRole);
    await requireRunDeliveryConsent(tx, userId, plan);
    const effect = await runSideEffect(tx, run.id);
    if (!effect) fail(409, "Service run has no delivery side-effect journal");
    if (effect.status !== "planned") fail(409, `Cannot claim while delivery side effect is ${effect.status}`);
    const leaseSeconds = Math.min(Math.max(input.leaseSeconds ?? 300, 1), 3600);
    const updated = await tx.update(operationsServiceRuns).set({
      status: "running",
      leaseWorker: input.workerId,
      leaseUntil: new Date(Date.now() + leaseSeconds * 1000),
      updatedAt: new Date(),
    }).where(eq(operationsServiceRuns.id, run.id)).returning();
    const updatedEffect = await tx.update(operationsSideEffects).set({ status: "started", startedAt: new Date() })
      .where(eq(operationsSideEffects.id, effect.id)).returning();
    return { run: updated[0], sideEffect: updatedEffect[0] };
  }));
}

export async function completeOperationsServiceRun(userId: number, runId: string, input: { workerId: string; deliverableSummary: string; result?: Record<string, unknown> }) {
  return capture(async () => db.transaction(async (tx) => {
    const run = await lockRun(tx, userId, runId);
    const completionFingerprint = fingerprint({ workerId: input.workerId, deliverableSummary: input.deliverableSummary, result: input.result ?? {} });
    if (run.status === "completed") {
      if (objectValue(run.result).requestFingerprint !== completionFingerprint) fail(409, "Service run was already completed with different parameters");
      const siblingRuns = await tx.select().from(operationsServiceRuns).where(eq(operationsServiceRuns.planDbId, run.planDbId));
      const nextRun = siblingRuns
        .filter((row: any) => row.id !== run.id && row.occurrenceAt.getTime() > run.occurrenceAt.getTime())
        .sort((a: any, b: any) => a.occurrenceAt.getTime() - b.occurrenceAt.getTime())[0] ?? null;
      return { duplicate: true, run, nextRun, sideEffect: await runSideEffect(tx, run.id) };
    }
    if (run.status !== "running") fail(409, "Service run is not claimed by this worker");
    requireLiveLease(run, input.workerId, "Service run");
    const plans = await tx.select().from(operationsServicePlans).where(eq(operationsServicePlans.id, run.planDbId)).for("update");
    const plan = plans[0];
    if (!plan) fail(404, "Operations service plan not found");
    await requireRunDeliveryConsent(tx, userId, plan);
    let effect = await runSideEffect(tx, run.id);
    if (!effect) fail(409, "Service run has no delivery side-effect journal");
    if (effect.status !== "started" && effect.status !== "succeeded") fail(409, `Cannot complete while delivery side effect is ${effect.status}`);
    if (effect.status === "started") {
      const updatedEffects = await tx.update(operationsSideEffects).set({ status: "succeeded", finishedAt: new Date() })
        .where(eq(operationsSideEffects.id, effect.id)).returning();
      effect = updatedEffects[0] ?? effect;
    }
    const updated = await tx.update(operationsServiceRuns).set({
      status: "completed",
      deliverableSummary: input.deliverableSummary,
      result: { ...(input.result ?? {}), requestFingerprint: completionFingerprint },
      leaseWorker: null,
      leaseUntil: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(operationsServiceRuns.id, run.id)).returning();
    const nextAt = nextOccurrence(plan.cadence, run.occurrenceAt);
    let nextRun: any = null;
    if (nextAt) {
      nextRun = (await createServiceRun(tx, plan, nextAt, run.employeeDbId)).run;
      await tx.update(operationsServicePlans).set({ nextRunAt: nextAt, updatedAt: new Date() }).where(eq(operationsServicePlans.id, plan.id));
    } else {
      await tx.update(operationsServicePlans).set({ status: "completed", updatedAt: new Date() }).where(eq(operationsServicePlans.id, plan.id));
    }
    await recordEvent(tx, { userId, businessId: run.businessId, workflowDbId: run.workflowDbId, entityType: "service_run", entityDbId: run.id, eventType: "service_run_completed" });
    if (run.workflowDbId) await syncWorkflowProgress(tx, userId, run.businessId, run.workflowDbId);
    return { run: updated[0], nextRun, sideEffect: effect };
  }));
}

export async function createOperationsTask(userId: number, input: {
  businessId: number;
  workflowId?: string;
  role: string;
  title: string;
  instructions: string;
  idempotencyKey: string;
  ownerApprovalRequired?: boolean;
  payload?: Record<string, unknown>;
  sideEffect?: { effectKey: string; effectType: string };
}) {
  return capture(async () => db.transaction(async (tx) => {
    await requireBusinessAccess(userId, input.businessId);
    await ensureVenture(userId, input.businessId);
    const workflowDbId = input.workflowId ? (await lockWorkflow(tx, userId, input.workflowId)).id : null;
    await workflowForBusiness(tx, userId, input.businessId, workflowDbId);
    const employee = await employeeForRole(tx, userId, input.businessId, input.role);
    const payload = input.payload ?? {};
    const expectedFingerprint = fingerprint({
      workflowDbId,
      role: input.role,
      title: input.title,
      instructions: input.instructions,
      ownerApprovalRequired: input.ownerApprovalRequired === true,
      payload,
      sideEffect: input.sideEffect ?? null,
    });
    const existingRows = await tx.select().from(operationsTasks)
      .where(and(eq(operationsTasks.businessId, input.businessId), eq(operationsTasks.idempotencyKey, input.idempotencyKey)));
    if (existingRows[0]) {
      if (!metadataFingerprint(existingRows[0], expectedFingerprint)) fail(409, "Task idempotency key was already used with different parameters");
      return { duplicate: true, task: existingRows[0] };
    }
    const inserted = await tx.insert(operationsTasks).values({
      taskId: publicId("optask"),
      userId,
      businessId: input.businessId,
      workflowDbId,
      employeeDbId: employee.id,
      idempotencyKey: input.idempotencyKey,
      role: input.role,
      title: input.title,
      instructions: input.instructions,
      status: input.ownerApprovalRequired ? "waiting_approval" : "queued",
      ownerApprovalRequired: input.ownerApprovalRequired === true,
      payload: { ...payload, requestFingerprint: expectedFingerprint },
    }).returning();
    const task = inserted[0]!;
    let approval: any = null;
    if (input.ownerApprovalRequired) {
      const approvals = await tx.insert(pendingApprovalsTable).values({
        userId,
        businessId: input.businessId,
        category: "ashAction",
        riskLevel: "high",
        title: `Approve operations task: ${input.title}`.slice(0, 240),
        description: input.instructions.slice(0, 2000),
        payload: {
          action: "operations_task_control",
          operationTaskId: task.taskId,
          workflowId: input.workflowId ?? null,
          role: input.role,
        },
      }).returning();
      approval = approvals[0];
      await tx.update(operationsTasks).set({ approvalDbId: approval.id, updatedAt: new Date() }).where(eq(operationsTasks.id, task.id));
    }
    let sideEffect: any = null;
    if (input.sideEffect) {
      const effects = await tx.insert(operationsSideEffects).values({
        effectId: publicId("opeffect"),
        userId,
        businessId: input.businessId,
        taskDbId: task.id,
        effectKey: input.sideEffect.effectKey,
        effectType: input.sideEffect.effectType,
        payloadFingerprint: fingerprint({ task: input.title, payload }),
      }).returning();
      sideEffect = effects[0];
    }
    await recordEvent(tx, { userId, businessId: input.businessId, workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_created" });
    return { duplicate: false, task: { ...task, approvalDbId: approval?.id ?? null }, approval, sideEffect };
  }));
}

async function lockTask(tx: any, userId: number, taskId: string) {
  const rows = await tx.select().from(operationsTasks)
    .where(and(eq(operationsTasks.taskId, taskId), eq(operationsTasks.userId, userId)))
    .for("update");
  const task = rows[0];
  if (!task) fail(404, "Operations task not found");
  await requireBusinessAccess(userId, task.businessId);
  return task;
}

export async function settleOperationsTaskApprovalDecision(userId: number, approvalDbId: number, approved: boolean) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(operationsTasks)
      .where(and(eq(operationsTasks.approvalDbId, approvalDbId), eq(operationsTasks.userId, userId)))
      .for("update");
    const task = rows[0];
    if (!task) return { updated: false };
    if (task.status !== "waiting_approval") return { updated: false, task };
    const updated = await tx.update(operationsTasks).set({
      status: approved ? "queued" : "cancelled",
      completedAt: approved ? task.completedAt : new Date(),
      updatedAt: new Date(),
    }).where(eq(operationsTasks.id, task.id)).returning();
    await recordEvent(tx, {
      userId,
      businessId: task.businessId,
      workflowDbId: task.workflowDbId,
      entityType: "task",
      entityDbId: task.id,
      eventType: approved ? "task_approval_approved" : "task_approval_rejected",
    });
    return { updated: true, task: updated[0] };
  }));
}

export async function syncOperationsTaskApproval(userId: number, taskId: string) {
  return capture(async () => db.transaction(async (tx) => {
    const task = await lockTask(tx, userId, taskId);
    if (!task.approvalDbId) fail(409, "Task does not require owner approval");
    const approvals = await tx.select().from(pendingApprovalsTable)
      .where(and(eq(pendingApprovalsTable.id, task.approvalDbId), eq(pendingApprovalsTable.userId, userId)));
    const approval = approvals[0];
    if (!approval) fail(404, "Task approval not found");
    if (approval.status === "pending") return { task, approval, unchanged: true };
    if (approval.status === "approved" && task.status === "waiting_approval") {
      const updated = await tx.update(operationsTasks).set({ status: "queued", updatedAt: new Date() })
        .where(eq(operationsTasks.id, task.id)).returning();
      await recordEvent(tx, { userId, businessId: task.businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_approval_approved" });
      return { task: updated[0], approval };
    }
    if (approval.status === "rejected" && task.status === "waiting_approval") {
      const updated = await tx.update(operationsTasks).set({ status: "cancelled", completedAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsTasks.id, task.id)).returning();
      await recordEvent(tx, { userId, businessId: task.businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_approval_rejected" });
      return { task: updated[0], approval };
    }
    return { task, approval, unchanged: true };
  }));
}

export async function transitionOperationsTask(userId: number, taskId: string, action: "pause" | "resume") {
  return capture(async () => db.transaction(async (tx) => {
    const task = await lockTask(tx, userId, taskId);
    if (action === "pause") {
      if (!["queued", "waiting_approval"].includes(task.status)) fail(409, `Cannot pause a ${task.status} task before it finishes or is recovered`);
      const updated = await tx.update(operationsTasks).set({ status: "paused", updatedAt: new Date() })
        .where(eq(operationsTasks.id, task.id)).returning();
      await recordEvent(tx, { userId, businessId: task.businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_paused" });
      return { task: updated[0] };
    }
    if (task.status !== "paused") fail(409, `Cannot resume a ${task.status} task`);
    let nextStatus = "queued";
    if (task.ownerApprovalRequired && task.approvalDbId) {
      const approvals = await tx.select({ status: pendingApprovalsTable.status }).from(pendingApprovalsTable)
        .where(eq(pendingApprovalsTable.id, task.approvalDbId));
      nextStatus = approvals[0]?.status === "approved" ? "queued" : "waiting_approval";
    }
    const updated = await tx.update(operationsTasks).set({ status: nextStatus, updatedAt: new Date() })
      .where(eq(operationsTasks.id, task.id)).returning();
    await recordEvent(tx, { userId, businessId: task.businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_resumed" });
    return { task: updated[0] };
  }));
}

export async function claimOperationsTask(userId: number, taskId: string, input: { workerId: string; leaseSeconds?: number }) {
  return capture(async () => db.transaction(async (tx) => {
    const task = await lockTask(tx, userId, taskId);
    if (task.status === "running" && task.leaseWorker === input.workerId && task.leaseUntil && task.leaseUntil.getTime() > Date.now()) {
      return { duplicate: true, task };
    }
    if (task.status !== "queued") fail(409, `Cannot claim a ${task.status} task`);
    await employeeActiveForRunOrTask(tx, userId, task.businessId, task.role);
    const leaseSeconds = Math.min(Math.max(input.leaseSeconds ?? 300, 1), 3600);
    const updated = await tx.update(operationsTasks).set({
      status: "running",
      leaseWorker: input.workerId,
      leaseUntil: new Date(Date.now() + leaseSeconds * 1000),
      startedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(operationsTasks.id, task.id)).returning();
    return { task: updated[0] };
  }));
}

async function taskSideEffect(tx: any, taskDbId: number) {
  const rows = await tx.select().from(operationsSideEffects).where(eq(operationsSideEffects.taskDbId, taskDbId));
  return rows[0] ?? null;
}

export async function startOperationsTaskSideEffect(userId: number, taskId: string, input: { workerId: string }) {
  return capture(async () => db.transaction(async (tx) => {
    const task = await lockTask(tx, userId, taskId);
    if (task.status !== "running") fail(409, "Task is not claimed by this worker");
    requireLiveLease(task, input.workerId, "Task");
    const effect = await taskSideEffect(tx, task.id);
    if (!effect) fail(404, "Task has no side effect");
    if (effect.status === "started") return { duplicate: true, effect };
    if (effect.status !== "planned") fail(409, `Cannot start a ${effect.status} side effect`);
    const updated = await tx.update(operationsSideEffects).set({ status: "started", startedAt: new Date() })
      .where(eq(operationsSideEffects.id, effect.id)).returning();
    return { duplicate: false, effect: updated[0] };
  }));
}

export async function completeOperationsTask(userId: number, taskId: string, input: { workerId: string; result?: Record<string, unknown> }) {
  return capture(async () => db.transaction(async (tx) => {
    const task = await lockTask(tx, userId, taskId);
    const completionFingerprint = fingerprint({ workerId: input.workerId, result: input.result ?? {} });
    if (task.status === "completed") {
      if (objectValue(task.result).requestFingerprint !== completionFingerprint) fail(409, "Task was already completed with different parameters");
      return { duplicate: true, task, sideEffect: await taskSideEffect(tx, task.id) };
    }
    if (task.status !== "running") fail(409, "Task is not claimed by this worker");
    requireLiveLease(task, input.workerId, "Task");
    let effect = await taskSideEffect(tx, task.id);
    if (effect) {
      if (effect.status === "planned") fail(409, "Start the side effect before completing this task");
      if (effect.status === "uncertain") fail(409, "Resolve the uncertain side effect before completing this task");
      if (!["started", "succeeded"].includes(effect.status)) fail(409, `Cannot complete while side effect is ${effect.status}`);
      if (effect.status === "started") {
        const updatedEffects = await tx.update(operationsSideEffects).set({
          status: "succeeded",
          startedAt: effect.startedAt ?? new Date(),
          finishedAt: new Date(),
        }).where(eq(operationsSideEffects.id, effect.id)).returning();
        effect = updatedEffects[0] ?? effect;
      }
    }
    const updated = await tx.update(operationsTasks).set({
      status: "completed",
      result: { ...(input.result ?? {}), requestFingerprint: completionFingerprint },
      leaseWorker: null,
      leaseUntil: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(operationsTasks.id, task.id)).returning();
    await recordEvent(tx, { userId, businessId: task.businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_completed" });
    return { task: updated[0], sideEffect: effect };
  }));
}

export async function recoverExpiredOperationsWork(userId: number, businessId: number) {
  return capture(async () => {
    await requireBusinessAccess(userId, businessId);
    return db.transaction(async (tx) => {
      const now = new Date();
      const tasks = await tx.select().from(operationsTasks)
        .where(and(
          eq(operationsTasks.userId, userId),
          eq(operationsTasks.businessId, businessId),
          eq(operationsTasks.status, "running"),
          sql`${operationsTasks.leaseUntil} < ${now}`,
        ))
        .for("update");
      const recoveredTasks: any[] = [];
      for (const task of tasks) {
        const effect = await taskSideEffect(tx, task.id);
        if (effect && effect.status === "started") {
          await tx.update(operationsSideEffects).set({ status: "uncertain" }).where(eq(operationsSideEffects.id, effect.id));
          const updated = await tx.update(operationsTasks).set({ status: "reconciliation_required", leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
            .where(eq(operationsTasks.id, task.id)).returning();
          recoveredTasks.push({ task: updated[0], sideEffectStatus: "uncertain" });
          await recordEvent(tx, { userId, businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_crash_reconciliation_required" });
        } else {
          const updated = await tx.update(operationsTasks).set({ status: "queued", leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
            .where(eq(operationsTasks.id, task.id)).returning();
          recoveredTasks.push({ task: updated[0], sideEffectStatus: effect?.status ?? null });
          await recordEvent(tx, { userId, businessId, workflowDbId: task.workflowDbId, entityType: "task", entityDbId: task.id, eventType: "task_crash_recovered" });
        }
      }
      const runs = await tx.select().from(operationsServiceRuns)
        .where(and(
          eq(operationsServiceRuns.userId, userId),
          eq(operationsServiceRuns.businessId, businessId),
          eq(operationsServiceRuns.status, "running"),
          sql`${operationsServiceRuns.leaseUntil} < ${now}`,
        ))
        .for("update");
      const recoveredRuns: any[] = [];
      for (const run of runs) {
        const effect = await runSideEffect(tx, run.id);
        if (effect && effect.status === "started") {
          await tx.update(operationsSideEffects).set({ status: "uncertain" }).where(eq(operationsSideEffects.id, effect.id));
          const updated = await tx.update(operationsServiceRuns).set({ status: "reconciliation_required", leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
            .where(eq(operationsServiceRuns.id, run.id)).returning();
          recoveredRuns.push({ run: updated[0], sideEffectStatus: "uncertain" });
          await recordEvent(tx, { userId, businessId, workflowDbId: run.workflowDbId, entityType: "service_run", entityDbId: run.id, eventType: "service_run_crash_reconciliation_required" });
        } else {
          const updated = await tx.update(operationsServiceRuns).set({ status: "scheduled", leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
            .where(eq(operationsServiceRuns.id, run.id)).returning();
          recoveredRuns.push({ run: updated[0], sideEffectStatus: effect?.status ?? null });
          await recordEvent(tx, { userId, businessId, workflowDbId: run.workflowDbId, entityType: "service_run", entityDbId: run.id, eventType: "service_run_crash_recovered" });
        }
      }
      return { recoveredTasks, recoveredRuns };
    });
  });
}

async function completeReconciledServiceRun(tx: any, userId: number, run: any, note: string) {
  const plans = await tx.select().from(operationsServicePlans).where(eq(operationsServicePlans.id, run.planDbId)).for("update");
  const plan = plans[0];
  if (!plan) fail(404, "Operations service plan not found");
  const updated = await tx.update(operationsServiceRuns).set({
    status: "completed",
    deliverableSummary: `Owner reconciled crashed delivery: ${note.slice(0, 1600)}`,
    result: { reconciled: true, reconciliationNote: note.slice(0, 1000) },
    leaseWorker: null,
    leaseUntil: null,
    completedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(operationsServiceRuns.id, run.id)).returning();
  const nextAt = nextOccurrence(plan.cadence, run.occurrenceAt);
  if (nextAt) {
    await createServiceRun(tx, plan, nextAt, run.employeeDbId);
    await tx.update(operationsServicePlans).set({ nextRunAt: nextAt, updatedAt: new Date() }).where(eq(operationsServicePlans.id, plan.id));
  } else {
    await tx.update(operationsServicePlans).set({ status: "completed", updatedAt: new Date() }).where(eq(operationsServicePlans.id, plan.id));
  }
  await recordEvent(tx, { userId, businessId: run.businessId, workflowDbId: run.workflowDbId, entityType: "service_run", entityDbId: run.id, eventType: "service_run_completed" });
  if (run.workflowDbId) await syncWorkflowProgress(tx, userId, run.businessId, run.workflowDbId);
  return updated[0];
}

export async function resolveOperationsSideEffect(userId: number, effectId: string, input: {
  resolution: "done" | "retry" | "failed";
  note: string;
  providerReference?: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(operationsSideEffects)
      .where(and(eq(operationsSideEffects.effectId, effectId), eq(operationsSideEffects.userId, userId)))
      .for("update");
    const effect = rows[0];
    if (!effect) fail(404, "Operations side effect not found");
    await requireBusinessAccess(userId, effect.businessId);
    if (!input.note.trim()) fail(400, "A reconciliation note is required");
    const resolutionFingerprint = fingerprint({ resolution: input.resolution, note: input.note, providerReference: input.providerReference ?? null });
    if (effect.status !== "uncertain") {
      if (objectValue(effect.result).requestFingerprint === resolutionFingerprint) return { duplicate: true, effect };
      fail(409, `Cannot resolve a ${effect.status} side effect`);
    }
    let task: any = null;
    if (effect.taskDbId) {
      const tasks = await tx.select().from(operationsTasks).where(eq(operationsTasks.id, effect.taskDbId)).for("update");
      task = tasks[0];
    }
    let run: any = null;
    if (effect.runDbId) {
      const serviceRuns = await tx.select().from(operationsServiceRuns).where(eq(operationsServiceRuns.id, effect.runDbId)).for("update");
      run = serviceRuns[0];
    }
    const workflowDbId = task?.workflowDbId ?? run?.workflowDbId ?? null;
    if (input.resolution === "done") {
      const updated = await tx.update(operationsSideEffects).set({
        status: "succeeded",
        providerReference: input.providerReference ?? null,
        result: { reconciliationNote: input.note.slice(0, 1000), requestFingerprint: resolutionFingerprint },
        finishedAt: new Date(),
      }).where(eq(operationsSideEffects.id, effect.id)).returning();
      if (task) {
        await tx.update(operationsTasks).set({ status: "completed", completedAt: new Date(), leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
          .where(eq(operationsTasks.id, task.id));
      }
      if (run) await completeReconciledServiceRun(tx, userId, run, input.note);
      await recordEvent(tx, { userId, businessId: effect.businessId, workflowDbId, entityType: "side_effect", entityDbId: effect.id, eventType: "side_effect_reconciled_done" });
      return { effect: updated[0] };
    }
    if (input.resolution === "retry") {
      const updated = await tx.update(operationsSideEffects).set({
        status: "planned",
        providerReference: input.providerReference ?? null,
        result: { reconciliationNote: input.note.slice(0, 1000), requestFingerprint: resolutionFingerprint },
        startedAt: null,
      }).where(eq(operationsSideEffects.id, effect.id)).returning();
      if (task) {
        await tx.update(operationsTasks).set({ status: "queued", leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
          .where(eq(operationsTasks.id, task.id));
      }
      if (run) {
        await tx.update(operationsServiceRuns).set({ status: "scheduled", leaseWorker: null, leaseUntil: null, updatedAt: new Date() })
          .where(eq(operationsServiceRuns.id, run.id));
      }
      await recordEvent(tx, { userId, businessId: effect.businessId, workflowDbId, entityType: "side_effect", entityDbId: effect.id, eventType: "side_effect_reconciled_retry" });
      return { effect: updated[0] };
    }
    const updated = await tx.update(operationsSideEffects).set({
      status: "failed",
      providerReference: input.providerReference ?? null,
      error: input.note.slice(0, 1000),
      result: { reconciliationNote: input.note.slice(0, 1000), requestFingerprint: resolutionFingerprint },
      finishedAt: new Date(),
    }).where(eq(operationsSideEffects.id, effect.id)).returning();
    if (task) {
      await tx.update(operationsTasks).set({ status: "failed", leaseWorker: null, leaseUntil: null, completedAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsTasks.id, task.id));
    }
    if (run) {
      await tx.update(operationsServiceRuns).set({ status: "failed", leaseWorker: null, leaseUntil: null, completedAt: new Date(), updatedAt: new Date() })
        .where(eq(operationsServiceRuns.id, run.id));
    }
    await recordEvent(tx, { userId, businessId: effect.businessId, workflowDbId, entityType: "side_effect", entityDbId: effect.id, eventType: "side_effect_reconciled_failed" });
    return { effect: updated[0] };
  }));
}

export async function createOperationsSupportTicket(userId: number, input: {
  businessId: number;
  customerId: string;
  workflowId?: string;
  serviceRunId?: string;
  idempotencyKey: string;
  subject: string;
  description: string;
  priority?: "low" | "normal" | "high" | "urgent";
}) {
  return capture(async () => db.transaction(async (tx) => {
    await requireBusinessAccess(userId, input.businessId);
    const customer = await lockCustomer(tx, userId, input.customerId);
    if (customer.businessId !== input.businessId) fail(403, "Customer does not belong to this business");
    requireConsent(customer, "support");
    const workflowDbId = input.workflowId ? (await lockWorkflow(tx, userId, input.workflowId)).id : customer.workflowDbId;
    await workflowForBusiness(tx, userId, input.businessId, workflowDbId);
    let runDbId: number | null = null;
    if (input.serviceRunId) {
      const run = await lockRun(tx, userId, input.serviceRunId);
      if (run.businessId !== input.businessId) fail(403, "Service run does not belong to this business");
      const plans = await tx.select().from(operationsServicePlans).where(eq(operationsServicePlans.id, run.planDbId));
      const contracts = plans[0] ? await tx.select().from(operationsContracts).where(eq(operationsContracts.id, plans[0].contractDbId)) : [];
      if (!contracts[0] || contracts[0].customerDbId !== customer.id) fail(403, "Service run does not belong to this customer");
      if (run.workflowDbId != null && workflowDbId != null && run.workflowDbId !== workflowDbId) fail(409, "Support ticket workflow does not match the service run workflow");
      runDbId = run.id;
    }
    const expectedFingerprint = fingerprint({ customerId: customer.customerId, serviceRunId: input.serviceRunId ?? null, subject: input.subject, description: input.description, priority: input.priority ?? "normal" });
    const existingRows = await tx.select().from(operationsSupportTickets)
      .where(and(eq(operationsSupportTickets.businessId, input.businessId), eq(operationsSupportTickets.idempotencyKey, input.idempotencyKey)));
    if (existingRows[0]) {
      if (!metadataFingerprint(existingRows[0], expectedFingerprint)) fail(409, "Support ticket idempotency key was already used with different parameters");
      return { duplicate: true, ticket: existingRows[0] };
    }
    const inserted = await tx.insert(operationsSupportTickets).values({
      ticketId: publicId("opticket"),
      userId,
      businessId: input.businessId,
      workflowDbId,
      customerDbId: customer.id,
      serviceRunDbId: runDbId,
      idempotencyKey: input.idempotencyKey,
      subject: input.subject,
      description: input.description,
      priority: input.priority ?? "normal",
      metadata: { requestFingerprint: expectedFingerprint },
    }).returning();
    await recordEvent(tx, {
      userId,
      businessId: input.businessId,
      workflowDbId,
      entityType: "support_ticket",
      entityDbId: inserted[0]!.id,
      eventType: "support_ticket_created",
    });
    return { duplicate: false, ticket: inserted[0] };
  }));
}

export async function transitionOperationsSupportTicket(userId: number, ticketId: string, input: {
  status: "in_progress" | "waiting_customer" | "resolved" | "closed";
  resolution?: string;
}) {
  return capture(async () => db.transaction(async (tx) => {
    const rows = await tx.select().from(operationsSupportTickets)
      .where(and(eq(operationsSupportTickets.ticketId, ticketId), eq(operationsSupportTickets.userId, userId)))
      .for("update");
    const ticket = rows[0];
    if (!ticket) fail(404, "Operations support ticket not found");
    await requireBusinessAccess(userId, ticket.businessId);
    if (["resolved", "closed"].includes(ticket.status)) {
      if (ticket.status === input.status) return { duplicate: true, ticket };
      fail(409, `Cannot reopen a ${ticket.status} support ticket in this phase`);
    }
    if (input.status === "resolved" && !input.resolution?.trim()) fail(400, "resolution is required when resolving a ticket");
    const resolution = input.status === "resolved" ? input.resolution!.trim() : ticket.resolution;
    const updated = await tx.update(operationsSupportTickets).set({
      status: input.status,
      resolution,
      resolvedAt: input.status === "resolved" ? new Date() : ticket.resolvedAt,
      updatedAt: new Date(),
    }).where(eq(operationsSupportTickets.id, ticket.id)).returning();
    await recordEvent(tx, { userId, businessId: ticket.businessId, workflowDbId: ticket.workflowDbId, entityType: "support_ticket", entityDbId: ticket.id, eventType: `support_ticket_${input.status}` });
    if (ticket.workflowDbId && input.status === "resolved") await syncWorkflowProgress(tx, userId, ticket.businessId, ticket.workflowDbId);
    return { ticket: updated[0] };
  }));
}

export async function getOperationsWorkflowDetail(userId: number, workflowId: string) {
  return capture(async () => {
    const workflows = await db.select().from(operationsWorkflows)
      .where(and(eq(operationsWorkflows.workflowId, workflowId), eq(operationsWorkflows.userId, userId)));
    const workflow = workflows[0];
    if (!workflow) fail(404, "Operations workflow not found");
    await requireBusinessAccess(userId, workflow.businessId);
    const [steps, customers, deals, contracts, invoices, plans, runs, tasks, tickets, events, team] = await Promise.all([
      db.select().from(operationsWorkflowSteps).where(eq(operationsWorkflowSteps.workflowDbId, workflow.id)),
      db.select().from(operationsCustomers).where(eq(operationsCustomers.workflowDbId, workflow.id)),
      db.select().from(operationsDeals).where(eq(operationsDeals.workflowDbId, workflow.id)),
      db.select().from(operationsContracts).where(eq(operationsContracts.workflowDbId, workflow.id)),
      db.select().from(operationsInvoices).where(eq(operationsInvoices.workflowDbId, workflow.id)),
      db.select().from(operationsServicePlans).where(eq(operationsServicePlans.workflowDbId, workflow.id)),
      db.select().from(operationsServiceRuns).where(eq(operationsServiceRuns.workflowDbId, workflow.id)),
      db.select().from(operationsTasks).where(eq(operationsTasks.workflowDbId, workflow.id)),
      db.select().from(operationsSupportTickets).where(eq(operationsSupportTickets.workflowDbId, workflow.id)),
      db.select().from(operationsEvents).where(eq(operationsEvents.workflowDbId, workflow.id)),
      db.select().from(businessTeamTable).where(and(eq(businessTeamTable.userId, userId), eq(businessTeamTable.businessId, workflow.businessId))),
    ]);
    const taskDbIds = new Set(tasks.map((task) => task.id));
    const runDbIds = new Set(runs.map((run) => run.id));
    const businessSideEffects = await db.select().from(operationsSideEffects)
      .where(and(eq(operationsSideEffects.userId, userId), eq(operationsSideEffects.businessId, workflow.businessId)));
    const sideEffects = businessSideEffects.filter((effect) =>
      (effect.taskDbId !== null && taskDbIds.has(effect.taskDbId)) ||
      (effect.runDbId !== null && runDbIds.has(effect.runDbId)));
    return {
      workflow,
      steps: steps.sort((a, b) => a.stepOrder - b.stepOrder),
      customers,
      deals,
      contracts,
      invoices,
      servicePlans: plans,
      serviceRuns: runs,
      tasks,
      sideEffects,
      supportTickets: tickets,
      events: events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()),
      team,
    };
  });
}
