import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

const { reply } = vi.hoisted(() => ({ reply: vi.fn() }));
vi.mock("../lib/openrouter", () => ({ complete: (opts: unknown) => reply(opts), streamCompletion: vi.fn() }));

import app from "../app";
import {
  db,
  ashMissionsTable,
  businessesTable,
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
  strategyReviewsTable,
  usersTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { claimOperationsTask, completeOperationsTask } from "../lib/operations-lifecycle";

let ownerId: number;
let otherId: number;
const secret = () => process.env.SESSION_SECRET!;
const token = async (userId: number) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
};
const as = async (userId: number) => ({ Authorization: await token(userId) });
const llm = (obj: unknown) => ({ content: JSON.stringify(obj), model: "test", promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null });

async function makeBusiness(userId: number, name: string) {
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name, businessType: "other", origin: "imported" }).returning();
  return business!;
}

async function makeIncomePlan(userId: number, businessId: number) {
  const [plan] = await db.insert(incomePlansTable).values({
    userId,
    status: "approved",
    goal: "Operate a recurring service business",
    businessId,
    objective: { targetMonthlyRevenueCents: 300_000, budgetCents: null, timelineMonths: 6, constraints: [] },
    plan: { businessName: "Operations Co", typeKey: "other", newType: null, market: "m", strategy: "s", timeline: "t", risks: [], permissions: [], milestones: [], startupCostCents: 0, monthlyCostCents: 0 },
  }).returning();
  return plan!;
}

async function workflow(userId: number, businessId: number, key: string, incomePlanId?: number) {
  const response = await request(app).post("/api/operations/workflows").set(await as(userId)).send({
    businessId,
    objective: "Deliver a recurring operations service",
    idempotencyKey: key,
    ...(incomePlanId ? { incomePlanId } : {}),
  });
  expect(response.status).toBe(201);
  return response.body.workflow;
}

async function customer(userId: number, businessId: number, workflowId: string, email: string) {
  const response = await request(app).post("/api/operations/customers").set(await as(userId)).send({
    businessId,
    workflowId,
    email,
    name: "Customer One",
  });
  expect(response.status).toBe(201);
  return response.body.customer;
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p10_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p10_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  await db.delete(operationsEvents).where(inArray(operationsEvents.userId, userIds));
  await db.delete(operationsSideEffects).where(inArray(operationsSideEffects.userId, userIds));
  await db.delete(operationsSupportTickets).where(inArray(operationsSupportTickets.userId, userIds));
  await db.delete(operationsServiceRuns).where(inArray(operationsServiceRuns.userId, userIds));
  await db.delete(operationsServicePlans).where(inArray(operationsServicePlans.userId, userIds));
  await db.delete(operationsInvoices).where(inArray(operationsInvoices.userId, userIds));
  await db.delete(operationsContracts).where(inArray(operationsContracts.userId, userIds));
  await db.delete(operationsDeals).where(inArray(operationsDeals.userId, userIds));
  await db.delete(operationsConsentEvents).where(inArray(operationsConsentEvents.userId, userIds));
  await db.delete(operationsCustomers).where(inArray(operationsCustomers.userId, userIds));
  await db.delete(operationsTasks).where(inArray(operationsTasks.userId, userIds));
  await db.delete(operationsWorkflowSteps).where(inArray(operationsWorkflowSteps.userId, userIds));
  await db.delete(operationsWorkflows).where(inArray(operationsWorkflows.userId, userIds));
  await db.delete(strategyReviewsTable).where(inArray(strategyReviewsTable.userId, userIds));
  await db.delete(pendingApprovalsTable).where(inArray(pendingApprovalsTable.userId, userIds));
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
      break;
    } catch (error) {
      if (attempt === 4 || !String(error).includes("deadlock detected")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
});

describe("Phase 10 operations lifecycle", () => {
  it("completes the supported objective-to-delivery workflow and a subsequent strategy review", async () => {
    const business = await makeBusiness(ownerId, "Operations Co");
    const plan = await makeIncomePlan(ownerId, business.id);
    const wf = await workflow(ownerId, business.id, "wf-main", plan.id);
    expect(wf.missionDbId).toBeGreaterThan(0);

    const cust = await customer(ownerId, business.id, wf.workflowId, "buyer@example.com");
    const consent = await request(app).post(`/api/operations/customers/${cust.customerId}/consent`).set(await as(ownerId)).send({
      action: "grant",
      permissions: ["service_delivery", "contracts", "invoices", "support", "operations_updates"],
    });
    expect(consent.status).toBe(200);

    const dealResponse = await request(app).post("/api/operations/deals").set(await as(ownerId)).send({
      businessId: business.id,
      customerId: cust.customerId,
      workflowId: wf.workflowId,
      idempotencyKey: "deal-main",
      title: "Recurring service engagement",
      valueCents: 120_000,
    });
    expect(dealResponse.status).toBe(201);
    const deal = dealResponse.body.deal;
    for (const targetStage of ["qualified", "proposal", "negotiation"]) {
      const advanced = await request(app).post(`/api/operations/deals/${deal.dealId}/advance`).set(await as(ownerId)).send({ targetStage });
      expect(advanced.status).toBe(200);
    }

    const contractResponse = await request(app).post("/api/operations/contracts").set(await as(ownerId)).send({
      businessId: business.id,
      customerId: cust.customerId,
      dealId: deal.dealId,
      workflowId: wf.workflowId,
      idempotencyKey: "contract-main",
      title: "Recurring service contract",
      totalCents: 120_000,
    });
    expect(contractResponse.status).toBe(201);
    const contract = contractResponse.body.contract;
    expect((await request(app).post(`/api/operations/contracts/${contract.contractId}/send`).set(await as(ownerId))).status).toBe(200);
    const accepted = await request(app).post(`/api/operations/contracts/${contract.contractId}/accept`).set(await as(ownerId));
    expect(accepted.status).toBe(200);
    expect(accepted.body.contract.status).toBe("accepted");

    const invoiceResponse = await request(app).post("/api/operations/invoices").set(await as(ownerId)).send({
      businessId: business.id,
      contractId: contract.contractId,
      invoiceNumber: "INV-0001",
      amountCents: 120_000,
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(invoiceResponse.status).toBe(201);
    const invoice = invoiceResponse.body.invoice;
    expect((await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/send`).set(await as(ownerId))).status).toBe(200);
    const paid = await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/record-payment`).set(await as(ownerId)).send({
      amountCents: 120_000,
      paymentReference: "sandbox-payment-0001",
    });
    expect(paid.status).toBe(200);
    expect(paid.body.invoice.status).toBe("paid");

    const planResponse = await request(app).post("/api/operations/service-plans").set(await as(ownerId)).send({
      businessId: business.id,
      contractId: contract.contractId,
      idempotencyKey: "service-plan-main",
      deliverable: "Weekly operations report",
      cadence: "weekly",
      startAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(planResponse.status).toBe(201);
    const run = planResponse.body.firstRun;
    expect((await request(app).post(`/api/operations/service-runs/${run.runId}/claim`).set(await as(ownerId)).send({ workerId: "worker-a", leaseSeconds: 60 })).status).toBe(200);
    const duplicateClaim = await request(app).post(`/api/operations/service-runs/${run.runId}/claim`).set(await as(ownerId)).send({ workerId: "worker-a", leaseSeconds: 60 });
    expect(duplicateClaim.status).toBe(200);
    expect(duplicateClaim.body.duplicate).toBe(true);
    const completedRun = await request(app).post(`/api/operations/service-runs/${run.runId}/complete`).set(await as(ownerId)).send({
      workerId: "worker-a",
      deliverableSummary: "Delivered the first weekly operations report",
    });
    expect(completedRun.status).toBe(200);
    expect(completedRun.body.nextRun).toBeTruthy();
    expect(completedRun.body.sideEffect.status).toBe("succeeded");
    const duplicateCompletion = await request(app).post(`/api/operations/service-runs/${run.runId}/complete`).set(await as(ownerId)).send({
      workerId: "worker-a",
      deliverableSummary: "Delivered the first weekly operations report",
    });
    expect(duplicateCompletion.status).toBe(200);
    expect(duplicateCompletion.body.duplicate).toBe(true);
    expect(duplicateCompletion.body.nextRun?.runId).toBe(completedRun.body.nextRun.runId);
    expect((await request(app).post(`/api/operations/service-runs/${run.runId}/complete`).set(await as(ownerId)).send({
      workerId: "worker-a",
      deliverableSummary: "A different completion result",
    })).status).toBe(409);

    const crashedRun = completedRun.body.nextRun;
    await db.update(operationsServiceRuns).set({ occurrenceAt: new Date(Date.now() - 1000) }).where(eq(operationsServiceRuns.runId, crashedRun.runId));
    expect((await request(app).post(`/api/operations/service-runs/${crashedRun.runId}/claim`).set(await as(ownerId)).send({ workerId: "crashing-service-worker", leaseSeconds: 60 })).status).toBe(200);
    await db.update(operationsServiceRuns).set({ leaseUntil: new Date(Date.now() - 1000) }).where(eq(operationsServiceRuns.runId, crashedRun.runId));
    const recoveredRuns = await request(app).post("/api/operations/recover").set(await as(ownerId)).send({ businessId: business.id });
    expect(recoveredRuns.status).toBe(200);
    expect(recoveredRuns.body.recoveredRuns[0].run.status).toBe("reconciliation_required");
    const [crashedRunRow] = await db.select().from(operationsServiceRuns).where(eq(operationsServiceRuns.runId, crashedRun.runId));
    const [runEffect] = await db.select().from(operationsSideEffects).where(eq(operationsSideEffects.runDbId, crashedRunRow!.id));
    expect(runEffect?.status).toBe("uncertain");
    const reconciledRunEffect = await request(app).post(`/api/operations/side-effects/${runEffect!.effectId}/resolve`).set(await as(ownerId)).send({
      resolution: "done",
      note: "The customer confirmed the crashed worker delivered the service occurrence exactly once.",
      providerReference: "service-delivery-receipt-1",
    });
    expect(reconciledRunEffect.status).toBe(200);
    expect(reconciledRunEffect.body.effect.status).toBe("succeeded");
    const duplicateReconciliation = await request(app).post(`/api/operations/side-effects/${runEffect!.effectId}/resolve`).set(await as(ownerId)).send({
      resolution: "done",
      note: "The customer confirmed the crashed worker delivered the service occurrence exactly once.",
      providerReference: "service-delivery-receipt-1",
    });
    expect(duplicateReconciliation.status).toBe(200);
    expect(duplicateReconciliation.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/operations/side-effects/${runEffect!.effectId}/resolve`).set(await as(ownerId)).send({
      resolution: "done",
      note: "A different reconciliation outcome.",
      providerReference: "service-delivery-receipt-1",
    })).status).toBe(409);
    const [reconciledRun] = await db.select().from(operationsServiceRuns).where(eq(operationsServiceRuns.runId, crashedRun.runId));
    expect(reconciledRun?.status).toBe("completed");

    const ticketResponse = await request(app).post("/api/operations/support-tickets").set(await as(ownerId)).send({
      businessId: business.id,
      customerId: cust.customerId,
      workflowId: wf.workflowId,
      serviceRunId: run.runId,
      idempotencyKey: "ticket-main",
      subject: "Question about the first delivery",
      description: "Please confirm the operating cadence.",
    });
    expect(ticketResponse.status).toBe(201);
    const ticket = ticketResponse.body.ticket;
    expect((await request(app).post(`/api/operations/support-tickets/${ticket.ticketId}/transition`).set(await as(ownerId)).send({ status: "in_progress" })).status).toBe(200);
    expect((await request(app).post(`/api/operations/support-tickets/${ticket.ticketId}/transition`).set(await as(ownerId)).send({ status: "resolved", resolution: "Confirmed the recurring cadence." })).status).toBe(200);

    const detail = await request(app).get(`/api/operations/workflows/${wf.workflowId}`).set(await as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.workflow.status).toBe("completed");
    expect(detail.body.steps.every((step: any) => step.status === "completed")).toBe(true);
    expect(detail.body.team.length).toBeGreaterThanOrEqual(5);
    const [mission] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, wf.missionDbId));
    expect(mission?.status).toBe("completed");
    expect(mission?.steps.every((step: any) => step.status === "done")).toBe(true);

    reply.mockResolvedValueOnce(llm({ verdict: "no_data", summary: "No verified provider revenue is connected yet.", adjustments: ["Connect Stripe to measure revenue"] }));
    const review = await request(app).post(`/api/missions/${wf.missionDbId}/strategy-reviews`).set(await as(ownerId));
    expect(review.status).toBe(201);
    expect(review.body.review).toMatchObject({ verdict: "no_data", status: "proposed" });
    const applied = await request(app).post(`/api/strategy-reviews/${review.body.review.id}/apply`).set(await as(ownerId));
    expect(applied.status).toBe(200);
    expect(applied.body.status).toBe("applied");
    const [reopened] = await db.select().from(ashMissionsTable).where(eq(ashMissionsTable.id, wf.missionDbId));
    expect(reopened?.steps.some((step: any) => step.title === "Connect Stripe to measure revenue" && step.status === "pending")).toBe(true);
  }, 120_000);

  it("enforces consent revocation/restoration, exact invoice settlement and idempotent creation", async () => {
    const business = await makeBusiness(ownerId, "Consent Co");
    const wf = await workflow(ownerId, business.id, "wf-consent");
    const duplicate = await request(app).post("/api/operations/workflows").set(await as(ownerId)).send({
      businessId: business.id,
      objective: "Deliver a recurring operations service",
      idempotencyKey: "wf-consent",
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    const mismatch = await request(app).post("/api/operations/workflows").set(await as(ownerId)).send({
      businessId: business.id,
      objective: "A different objective",
      idempotencyKey: "wf-consent",
    });
    expect(mismatch.status).toBe(409);

    const cust = await customer(ownerId, business.id, wf.workflowId, "consent@example.com");
    const customerMismatch = await request(app).post("/api/operations/customers").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: wf.workflowId,
      email: "consent@example.com",
      name: "Different Name",
    });
    expect(customerMismatch.status).toBe(409);

    const contractResponse = await request(app).post("/api/operations/contracts").set(await as(ownerId)).send({
      businessId: business.id,
      customerId: cust.customerId,
      workflowId: wf.workflowId,
      idempotencyKey: "contract-consent",
      title: "Consent-gated service contract",
      totalCents: 50_000,
    });
    const contract = contractResponse.body.contract;
    expect((await request(app).post(`/api/operations/contracts/${contract.contractId}/send`).set(await as(ownerId))).status).toBe(409);
    await request(app).post(`/api/operations/customers/${cust.customerId}/consent`).set(await as(ownerId)).send({ action: "grant", permissions: ["contracts", "invoices", "service_delivery"] });
    expect((await request(app).post(`/api/operations/contracts/${contract.contractId}/send`).set(await as(ownerId))).status).toBe(200);
    await request(app).post(`/api/operations/customers/${cust.customerId}/consent`).set(await as(ownerId)).send({ action: "withdraw" });
    expect((await request(app).post(`/api/operations/contracts/${contract.contractId}/accept`).set(await as(ownerId))).status).toBe(409);
    await request(app).post(`/api/operations/customers/${cust.customerId}/consent`).set(await as(ownerId)).send({ action: "grant", permissions: ["contracts", "invoices", "service_delivery"] });
    expect((await request(app).post(`/api/operations/contracts/${contract.contractId}/accept`).set(await as(ownerId))).status).toBe(200);

    const tooLarge = await request(app).post("/api/operations/invoices").set(await as(ownerId)).send({
      businessId: business.id,
      contractId: contract.contractId,
      invoiceNumber: "INV-TOO-LARGE",
      amountCents: 50_001,
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(tooLarge.status).toBe(400);
    const invoiceResponse = await request(app).post("/api/operations/invoices").set(await as(ownerId)).send({
      businessId: business.id,
      contractId: contract.contractId,
      invoiceNumber: "INV-EXACT",
      amountCents: 50_000,
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const invoice = invoiceResponse.body.invoice;
    const duplicateInvoice = await request(app).post("/api/operations/invoices").set(await as(ownerId)).send({
      businessId: business.id,
      contractId: contract.contractId,
      invoiceNumber: "INV-EXACT",
      amountCents: 50_000,
      dueAt: invoice.dueAt,
    });
    expect(duplicateInvoice.status).toBe(200);
    expect(duplicateInvoice.body.duplicate).toBe(true);
    const mismatchInvoice = await request(app).post("/api/operations/invoices").set(await as(ownerId)).send({
      businessId: business.id,
      contractId: contract.contractId,
      invoiceNumber: "INV-EXACT",
      amountCents: 50_000,
      dueAt: new Date(Date.now() + 172_800_000).toISOString(),
    });
    expect(mismatchInvoice.status).toBe(409);
    await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/send`).set(await as(ownerId));
    expect((await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/record-payment`).set(await as(ownerId)).send({ amountCents: 49_999, paymentReference: "wrong-amount" })).status).toBe(409);
    expect((await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/record-payment`).set(await as(ownerId)).send({ amountCents: 50_000, currency: "EUR", paymentReference: "wrong-currency" })).status).toBe(409);
    expect((await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/record-payment`).set(await as(ownerId)).send({ amountCents: 50_000, paymentReference: "correct-payment" })).status).toBe(200);
    expect((await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/record-payment`).set(await as(ownerId)).send({ amountCents: 50_000, paymentReference: "correct-payment" })).status).toBe(200);
    expect((await request(app).post(`/api/operations/invoices/${invoice.invoiceId}/record-payment`).set(await as(ownerId)).send({ amountCents: 50_000, paymentReference: "different-reference" })).status).toBe(409);
  }, 120_000);

  it("keeps simultaneous business employee tasks isolated and continues durable work after logout", async () => {
    const businessA = await makeBusiness(ownerId, "Employee Co A");
    const businessB = await makeBusiness(ownerId, "Employee Co B");
    const wfA = await workflow(ownerId, businessA.id, "wf-a");
    const wfB = await workflow(ownerId, businessB.id, "wf-b");

    const approvalTaskResponse = await request(app).post("/api/operations/tasks").set(await as(ownerId)).send({
      businessId: businessA.id,
      workflowId: wfA.workflowId,
      role: "operations",
      title: "Prepare controlled customer operations update",
      instructions: "Prepare the controlled operations update.",
      idempotencyKey: "task-approval",
      ownerApprovalRequired: true,
    });
    expect(approvalTaskResponse.status).toBe(201);
    const approvalTask = approvalTaskResponse.body.task;
    expect(approvalTask.status).toBe("waiting_approval");
    const approvalId = approvalTaskResponse.body.approval.id;
    expect((await request(app).post(`/api/operations/tasks/${approvalTask.taskId}/claim`).set(await as(ownerId)).send({ workerId: "worker-a" })).status).toBe(409);
    expect((await request(app).post(`/api/approvals/${approvalId}/approve`).set(await as(ownerId))).status).toBe(200);
    const [approvedTaskRow] = await db.select().from(operationsTasks).where(eq(operationsTasks.taskId, approvalTask.taskId));
    expect(approvedTaskRow?.status).toBe("queued");
    const synced = await request(app).post(`/api/operations/tasks/${approvalTask.taskId}/sync-approval`).set(await as(ownerId));
    expect(synced.body.task.status).toBe("queued");
    expect((await request(app).post(`/api/operations/tasks/${approvalTask.taskId}/pause`).set(await as(ownerId))).status).toBe(200);
    expect((await request(app).post(`/api/operations/tasks/${approvalTask.taskId}/claim`).set(await as(ownerId)).send({ workerId: "worker-a" })).status).toBe(409);
    const resumed = await request(app).post(`/api/operations/tasks/${approvalTask.taskId}/resume`).set(await as(ownerId));
    expect(resumed.body.task.status).toBe("queued");

    const taskBResponse = await request(app).post("/api/operations/tasks").set(await as(ownerId)).send({
      businessId: businessB.id,
      workflowId: wfB.workflowId,
      role: "operations",
      title: "Deliver isolated operations update",
      instructions: "Deliver the isolated operations update.",
      idempotencyKey: "task-b",
    });
    const taskB = taskBResponse.body.task;
    const offlineTaskResponse = await request(app).post("/api/operations/tasks").set(await as(ownerId)).send({
      businessId: businessB.id,
      workflowId: wfB.workflowId,
      role: "operations",
      title: "Continue while owner is offline",
      instructions: "Continue the authorized offline operations task.",
      idempotencyKey: "task-offline",
    });
    const offlineTask = offlineTaskResponse.body.task;

    expect((await request(app).post(`/api/empire/businesses/${businessA.id}/team/operations`).set(await as(ownerId)).send({ status: "paused" })).status).toBe(200);
    expect((await request(app).post(`/api/operations/tasks/${approvalTask.taskId}/claim`).set(await as(ownerId)).send({ workerId: "worker-a" })).status).toBe(409);
    expect((await request(app).post(`/api/operations/tasks/${taskB.taskId}/claim`).set(await as(ownerId)).send({ workerId: "worker-b" })).status).toBe(200);
    expect((await request(app).post(`/api/operations/tasks/${taskB.taskId}/complete`).set(await as(ownerId)).send({ workerId: "worker-b", result: { delivered: true } })).status).toBe(200);

    const oldAuth = await as(ownerId);
    expect((await request(app).post("/api/auth/logout").set(oldAuth)).status).toBe(200);
    expect((await request(app).get(`/api/operations/workflows/${wfB.workflowId}`).set(oldAuth)).status).toBe(401);
    const claimed = await claimOperationsTask(ownerId, offlineTask.taskId, { workerId: "background-worker", leaseSeconds: 60 });
    expect("task" in claimed).toBe(true);
    const completed = await completeOperationsTask(ownerId, offlineTask.taskId, { workerId: "background-worker", result: { offline: true } });
    expect("task" in completed && completed.task.status).toBe("completed");
  }, 120_000);

  it("recovers worker crashes through side-effect reconciliation and isolates tenants", async () => {
    const business = await makeBusiness(ownerId, "Recovery Co");
    const otherBusiness = await makeBusiness(otherId, "Other Tenant Co");
    const wf = await workflow(ownerId, business.id, "wf-recovery");
    const otherWf = await workflow(otherId, otherBusiness.id, "wf-other-tenant");

    const normalEffectTaskResponse = await request(app).post("/api/operations/tasks").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: wf.workflowId,
      role: "operations",
      title: "Publish normal operations artifact",
      instructions: "Publish the normal operations artifact exactly once.",
      idempotencyKey: "task-effect-normal",
      sideEffect: { effectKey: "publish-artifact-normal", effectType: "external_delivery" },
    });
    const normalEffectTask = normalEffectTaskResponse.body.task;
    expect((await request(app).post(`/api/operations/tasks/${normalEffectTask.taskId}/complete`).set(await as(ownerId)).send({ workerId: "worker-normal" })).status).toBe(409);
    expect((await request(app).post(`/api/operations/tasks/${normalEffectTask.taskId}/claim`).set(await as(ownerId)).send({ workerId: "worker-normal", leaseSeconds: 60 })).status).toBe(200);
    expect((await request(app).post(`/api/operations/tasks/${normalEffectTask.taskId}/start-side-effect`).set(await as(ownerId)).send({ workerId: "worker-normal" })).status).toBe(200);
    const normalComplete = await request(app).post(`/api/operations/tasks/${normalEffectTask.taskId}/complete`).set(await as(ownerId)).send({ workerId: "worker-normal" });
    expect(normalComplete.status).toBe(200);
    expect(normalComplete.body.sideEffect.status).toBe("succeeded");
    const duplicateNormalCompletion = await request(app).post(`/api/operations/tasks/${normalEffectTask.taskId}/complete`).set(await as(ownerId)).send({ workerId: "worker-normal" });
    expect(duplicateNormalCompletion.status).toBe(200);
    expect(duplicateNormalCompletion.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/operations/tasks/${normalEffectTask.taskId}/complete`).set(await as(ownerId)).send({ workerId: "worker-normal", result: { different: true } })).status).toBe(409);

    const taskResponse = await request(app).post("/api/operations/tasks").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: wf.workflowId,
      role: "operations",
      title: "Publish operations artifact",
      instructions: "Publish the operations artifact exactly once.",
      idempotencyKey: "task-crash",
      sideEffect: { effectKey: "publish-artifact-1", effectType: "external_delivery" },
    });
    expect(taskResponse.status).toBe(201);
    const task = taskResponse.body.task;
    const effect = taskResponse.body.sideEffect;
    expect((await request(app).post(`/api/operations/tasks/${task.taskId}/claim`).set(await as(ownerId)).send({ workerId: "crashing-worker", leaseSeconds: 1 })).status).toBe(200);
    expect((await request(app).post(`/api/operations/tasks/${task.taskId}/start-side-effect`).set(await as(ownerId)).send({ workerId: "crashing-worker" })).status).toBe(200);
    await db.update(operationsTasks).set({ leaseUntil: new Date(Date.now() - 1000) }).where(eq(operationsTasks.id, task.id));

    const recovered = await request(app).post("/api/operations/recover").set(await as(ownerId)).send({ businessId: business.id });
    expect(recovered.status).toBe(200);
    expect(recovered.body.recoveredTasks[0].task.status).toBe("reconciliation_required");
    expect(recovered.body.recoveredTasks[0].sideEffectStatus).toBe("uncertain");

    const resolved = await request(app).post(`/api/operations/side-effects/${effect.effectId}/resolve`).set(await as(ownerId)).send({
      resolution: "done",
      note: "The provider confirmed the artifact was published exactly once.",
      providerReference: "artifact-provider-1",
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body.effect.status).toBe("succeeded");
    const detail = await request(app).get(`/api/operations/workflows/${wf.workflowId}`).set(await as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.sideEffects).toEqual(expect.arrayContaining([
      expect.objectContaining({ effectId: effect.effectId, status: "succeeded", providerReference: "artifact-provider-1" }),
    ]));
    const [savedTask] = await db.select().from(operationsTasks).where(eq(operationsTasks.id, task.id));
    expect(savedTask?.status).toBe("completed");

    expect((await request(app).get(`/api/operations/workflows/${wf.workflowId}`).set(await as(otherId))).status).toBe(404);
    expect((await request(app).get(`/api/operations/workflows/${otherWf.workflowId}`).set(await as(ownerId))).status).toBe(404);
    const crossBusinessCustomer = await customer(otherId, otherBusiness.id, otherWf.workflowId, "other@example.com");
    const wrongDeal = await request(app).post("/api/operations/deals").set(await as(ownerId)).send({
      businessId: business.id,
      customerId: crossBusinessCustomer.customerId,
      workflowId: wf.workflowId,
      idempotencyKey: "wrong-tenant-deal",
      title: "Wrong tenant",
      valueCents: 1000,
    });
    expect(wrongDeal.status).toBe(404);
  }, 120_000);
});
