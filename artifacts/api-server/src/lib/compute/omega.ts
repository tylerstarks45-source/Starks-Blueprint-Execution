// Project NEXUS / OMEGA compute integration.
//
// OMEGA engineering compute is budgeted separately from customer compute
// credits. This module performs offline authorization, scheduling and exact
// micro-dollar accounting only: no provider computer is provisioned here and no
// customer credit ledger is touched.
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  omegaComputeAllocations,
  omegaWorkforceAgents,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceTasks,
  omegaPermissionRequests,
  type OmegaComputeAllocation,
} from "@workspace/db";
import { queueComputeWorkload } from "./optimization";
import { resolveBusinessContext } from "../business-context";
import { initializeOmegaWorkforce } from "../omega-workforce";
import { delegateAshTask } from "../omega-workforce/communication";
import { requestOmegaPermission } from "../omega-workforce/communication-shared";
import { omegaDepartment } from "../omega-workforce/catalog";

export const OMEGA_COMPUTE_CONTRACT_VERSION = "nexus-omega-compute/v1";
export const OMEGA_ENGINEERING_TASK_TYPES = [
  "software_engineering",
  "automated_testing",
  "code_review",
  "bug_reproduction",
  "technical_documentation",
  "dependency_management",
  "authorized_security_testing",
  "performance_analysis",
  "integration_development",
  "operational_maintenance",
  "infrastructure_diagnostics",
  "approved_engineering_improvements",
] as const;
export type OmegaEngineeringTaskType = (typeof OMEGA_ENGINEERING_TASK_TYPES)[number];

type Metadata = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class OmegaComputeError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "OmegaComputeError";
    this.status = status;
    this.code = code;
  }
}

function fail(status: number, code: string, message: string): never {
  throw new OmegaComputeError(status, code, message);
}

function objectValue(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Metadata).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Metadata)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function micros(value: unknown, field: string, positive = false): number {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : typeof value === "number" ? value : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0 || (positive && parsed === 0)) {
    fail(400, "invalid_micros", `${field} must be a ${positive ? "positive" : "non-negative"} safe integer micro-dollar value`);
  }
  return parsed;
}

function boundedText(value: unknown, field: string, max: number, required = true): string {
  const text = String(value ?? "").trim();
  if ((!text && required) || text.length > max) fail(400, "invalid_input", `${field} must be ${required ? "1" : "0"}-${max} characters`);
  return text;
}

function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some((row) => containsSensitiveKey(row, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Metadata).some(([key, item]) =>
    ((key !== "credentialKey" && /(secret|password|token|api[_\-.]?key|private[_\-.]?key|credential)/i.test(key)) || containsSensitiveKey(item, depth + 1))
  );
}

function assertSafePayload(value: unknown): void {
  if (containsSensitiveKey(value)) fail(400, "secret_payload_rejected", "OMEGA compute input must not contain raw credentials, tokens, passwords or secret-bearing keys");
  if (Buffer.byteLength(JSON.stringify(value ?? {}), "utf8") > 64_000) fail(400, "payload_too_large", "OMEGA compute input must be at most 64000 bytes");
}

function engineeringPlan(taskType: OmegaEngineeringTaskType): {
  workloadType: "software_testing" | "software_engineering" | "advanced_engineering" | "performance_analysis" | "terminal_task" | "file_processing";
  requiresFilesystem: boolean;
  requiresTerminal: boolean;
  requiresBrowser: boolean;
  sensitiveDefault: boolean;
} {
  switch (taskType) {
    case "automated_testing":
    case "authorized_security_testing":
      return { workloadType: "software_testing", requiresFilesystem: true, requiresTerminal: true, requiresBrowser: false, sensitiveDefault: taskType === "authorized_security_testing" };
    case "performance_analysis":
      return { workloadType: "performance_analysis", requiresFilesystem: true, requiresTerminal: true, requiresBrowser: false, sensitiveDefault: false };
    case "code_review":
    case "technical_documentation":
      return { workloadType: "file_processing", requiresFilesystem: true, requiresTerminal: false, requiresBrowser: false, sensitiveDefault: false };
    case "bug_reproduction":
    case "dependency_management":
    case "operational_maintenance":
    case "infrastructure_diagnostics":
      return { workloadType: "terminal_task", requiresFilesystem: true, requiresTerminal: true, requiresBrowser: false, sensitiveDefault: false };
    case "integration_development":
    case "approved_engineering_improvements":
    case "software_engineering":
      return { workloadType: "software_engineering", requiresFilesystem: true, requiresTerminal: true, requiresBrowser: false, sensitiveDefault: false };
  }
}


const CUSTOMER_DATA_ACCESS_SCOPE = "customer_data_access";
const CUSTOMER_DATA_ACCESS_ACTION = "omega_compute_business_data_access";

function customerDataAccessIdempotency(userId: number, businessId: number, taskId: string): string {
  return `omega-compute-data-access:${userId}:${businessId}:${taskId}`;
}

async function ensureCustomerDataAccessApproval(userId: number, businessId: number, taskId: string, approvalId?: string): Promise<string> {
  if (!approvalId?.trim()) {
    const requested = await requestOmegaPermission({
      userId,
      permissionScope: CUSTOMER_DATA_ACCESS_SCOPE,
      action: CUSTOMER_DATA_ACCESS_ACTION,
      reason: "OMEGA compute requested access to business-scoped customer data; explicit customer-owner approval is required before compute allocation",
      payload: { businessId, taskId, access: "business_scoped_compute_data", customerComputeCreditsUsed: false },
      idempotencyKey: customerDataAccessIdempotency(userId, businessId, taskId),
    });
    fail(403, "customer_data_access_not_authorized", `business-scoped OMEGA compute requires approved customer-data permission request ${requested.permissionRequest.permissionRequestId}`);
  }
  const [approval] = await db.select().from(omegaPermissionRequests)
    .where(and(eq(omegaPermissionRequests.userId, userId), eq(omegaPermissionRequests.permissionRequestId, approvalId.trim())))
    .limit(1);
  const payload = objectValue(approval?.payload);
  const valid = approval
    && approval.status === "approved"
    && approval.decision === "approved"
    && approval.permissionScope === CUSTOMER_DATA_ACCESS_SCOPE
    && approval.action === CUSTOMER_DATA_ACCESS_ACTION
    && Number(payload.businessId) === businessId
    && String(payload.taskId ?? "") === taskId
    && (!approval.expiresAt || approval.expiresAt.getTime() > Date.now());
  if (!valid) fail(403, "customer_data_access_not_authorized", "business-scoped OMEGA compute approval is missing, expired, denied or bound to a different business");
  return approval!.permissionRequestId;
}

async function audit(userId: number, eventType: string, payload: Metadata, refs: { taskDbId?: number | null; agentDbId?: number | null } = {}) {
  await db.insert(omegaWorkforceEvents).values({
    userId,
    taskDbId: refs.taskDbId ?? null,
    agentDbId: refs.agentDbId ?? null,
    eventType,
    payload,
  });
}

export function omegaComputeMetadata() {
  return {
    contractVersion: OMEGA_COMPUTE_CONTRACT_VERSION,
    taskTypes: [...OMEGA_ENGINEERING_TASK_TYPES],
    separateOwnerEngineeringBudget: true,
    customerComputeCreditsUsed: false,
    customerBillable: false,
    permanent150Computers: false,
    taskBasedAllocation: true,
    concurrencyControlled: true,
    liveProviderProvisioningOccurred: false,
    provisioningBlockedUntilOwnerBudgetProviderMetering: true,
    externalBlockers: [
      "live provider activation and provider-actual metering remain externally unavailable",
      "production deployment and protected merges remain prohibited",
      "customer data access requires the existing owner-scoped business authorization and remains isolated",
    ],
  };
}

export async function authorizeOmegaComputeBudget(userId: number, input: {
  budgetMicros: number | string;
  reason?: string;
}) {
  const budgetMicros = micros(input.budgetMicros, "budgetMicros");
  const reason = boundedText(input.reason ?? "Owner engineering compute budget authorization", "reason", 500, false);
  await initializeOmegaWorkforce(userId);
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).for("update").limit(1);
    const policy = rows[0];
    if (!policy) fail(500, "policy_missing", "OMEGA workforce policy could not be initialized");
    const committed = policy.computeReservedMicros + policy.computeSpentMicros;
    if (!Number.isSafeInteger(committed)) fail(409, "financial_arithmetic_unsafe", "OMEGA compute committed budget exceeds exact integer arithmetic bounds");
    if (budgetMicros < committed) fail(409, "budget_below_committed", "compute budget cannot be reduced below reserved plus spent micros");
    if (policy.computeBudgetMicros === budgetMicros) return { duplicate: true, policy };
    const [updated] = await tx.update(omegaWorkforcePolicies).set({
      computeBudgetMicros: budgetMicros,
      metadata: {
        ...objectValue(policy.metadata),
        computeBudgetAuthorization: {
          budgetMicros,
          reason,
          authorizedAt: new Date().toISOString(),
          fundingSource: "owner_engineering_budget",
          customerBilling: false,
        },
      },
      updatedAt: new Date(),
    }).where(eq(omegaWorkforcePolicies.id, policy.id)).returning();
    return { duplicate: false, policy: updated };
  });
}

async function activeAllocationCount(tx: Tx, userId: number): Promise<number> {
  const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(omegaComputeAllocations)
    .where(and(eq(omegaComputeAllocations.userId, userId), inArray(omegaComputeAllocations.status, ["budget_reserved", "planned", "scheduled", "reuse_planned", "batch_planned"])));
  return Number(row?.count ?? 0);
}

async function loadOwnedOmegaTask(userId: number, taskId: string) {
  const [task] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.taskId, taskId))).limit(1);
  if (!task) fail(404, "omega_task_not_found", "OMEGA task not found");
  if (["cancelled", "escalated"].includes(task.status)) fail(409, "omega_task_not_allocatable", `OMEGA task is ${task.status}`);
  return task;
}

async function releaseReservationForFailure(userId: number, allocationDbId: number) {
  await db.transaction(async (tx) => {
    const rows = await tx.select().from(omegaComputeAllocations).where(and(eq(omegaComputeAllocations.userId, userId), eq(omegaComputeAllocations.id, allocationDbId))).for("update").limit(1);
    const allocation = rows[0];
    if (!allocation || !["budget_reserved", "planned", "scheduled", "reuse_planned", "batch_planned"].includes(allocation.status)) return;
    const policies = await tx.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).for("update").limit(1);
    const policy = policies[0];
    if (!policy) return;
    await tx.update(omegaWorkforcePolicies).set({
      computeReservedMicros: Math.max(0, policy.computeReservedMicros - allocation.maximumCostMicros),
      updatedAt: new Date(),
    }).where(eq(omegaWorkforcePolicies.id, policy.id));
    await tx.update(omegaComputeAllocations).set({
      status: "failed",
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(omegaComputeAllocations.id, allocation.id));
  });
}

export async function allocateOmegaCompute(userId: number, input: {
  taskId: string;
  engineeringTaskType: OmegaEngineeringTaskType;
  maximumCostMicros: number | string;
  estimatedRuntimeSeconds?: number;
  businessId?: number | null;
  workspaceId?: number | null;
  requestedProfileKey?: string;
  reuseAuthorized?: boolean;
  batchEligible?: boolean;
  customerDataAccessApprovalId?: string;
  objective?: string;
  payload?: Metadata;
  metadata?: Metadata;
  idempotencyKey: string;
}): Promise<{ allocation: OmegaComputeAllocation; computePlan: Awaited<ReturnType<typeof queueComputeWorkload>>; duplicate: boolean }> {
  if (!OMEGA_ENGINEERING_TASK_TYPES.includes(input.engineeringTaskType)) fail(400, "invalid_engineering_task_type", "engineeringTaskType is not an approved OMEGA compute task type");
  const maximumCostMicros = micros(input.maximumCostMicros, "maximumCostMicros", true);
  const estimatedRuntimeSeconds = input.estimatedRuntimeSeconds ?? 15 * 60;
  if (!Number.isSafeInteger(estimatedRuntimeSeconds) || estimatedRuntimeSeconds <= 0 || estimatedRuntimeSeconds > 24 * 3600) fail(400, "invalid_runtime", "estimatedRuntimeSeconds must be a positive integer no greater than 24 hours");
  assertSafePayload(input.payload ?? {});
  assertSafePayload(input.metadata ?? {});
  const idempotencyKey = boundedText(input.idempotencyKey, "idempotencyKey", 200);
  const task = await loadOwnedOmegaTask(userId, boundedText(input.taskId, "taskId", 240));
  if (!task.agentDbId) fail(409, "omega_task_unassigned", "OMEGA task has no assigned agent");
  const [agent] = await db.select().from(omegaWorkforceAgents).where(and(eq(omegaWorkforceAgents.userId, userId), eq(omegaWorkforceAgents.id, task.agentDbId))).limit(1);
  if (!agent) fail(404, "omega_agent_not_found", "OMEGA assigned agent not found");
  const department = omegaDepartment(task.departmentKey);
  if (!department || department.toolClass !== "engineering") fail(403, "department_not_compute_eligible", "OMEGA compute allocation is limited to engineering departments and task-based engineering work");
  const businessId = input.businessId ?? task.businessId ?? null;
  if (businessId != null && !(await resolveBusinessContext({ userId, businessId }))) fail(404, "business_not_found", "business does not belong to the authenticated user");
  const customerDataAccessApprovalId = businessId == null ? null : await ensureCustomerDataAccessApproval(userId, businessId, task.taskId, input.customerDataAccessApprovalId);

  const payloadHash = hash({
    taskId: task.taskId,
    agentDbId: agent.id,
    engineeringTaskType: input.engineeringTaskType,
    maximumCostMicros,
    estimatedRuntimeSeconds,
    businessId,
    workspaceId: input.workspaceId ?? null,
    requestedProfileKey: input.requestedProfileKey ?? null,
    payload: input.payload ?? {},
  });
  const baseAllocation = {
    userId,
    omegaTaskDbId: task.id,
    agentDbId: agent.id,
    businessId,
    workspaceId: input.workspaceId ?? null,
    engineeringTaskType: input.engineeringTaskType,
    maximumCostMicros,
    payloadHash,
    idempotencyKey,
    metadata: {
      ...(input.metadata ?? {}),
      contractVersion: OMEGA_COMPUTE_CONTRACT_VERSION,
      customerDataAccessApprovalId,
      customerDataAccessAuthorizedByApprovalId: customerDataAccessApprovalId,
      liveProviderProvisioningOccurred: false,
      provisioningBlockedUntilOwnerBudgetProviderMetering: true,
      computeCreditsMayNotBeUsed: true,
    },
  };

  const reserved = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('omega_compute_allocate'), ${userId})`);
    const [existing] = await tx.select().from(omegaComputeAllocations)
      .where(and(eq(omegaComputeAllocations.userId, userId), eq(omegaComputeAllocations.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (existing) {
      if (existing.payloadHash !== payloadHash) fail(409, "idempotency_conflict", "idempotencyKey was already used with a different OMEGA compute allocation payload");
      return { existing, duplicate: true };
    }
    // Lock the referenced workforce task before the budget policy. Completion
    // uses the same task->policy order; otherwise the allocation insert's
    // foreign-key lock can deadlock against a completing task.
    await tx.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1).for("update");
    const policies = await tx.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).for("update").limit(1);
    const policy = policies[0];
    if (!policy) fail(409, "omega_not_initialized", "OMEGA workforce policy must exist before compute allocation");
    if (policy.status !== "active") fail(409, "omega_not_active", `OMEGA workforce is ${policy.status}`);
    const activeCount = await activeAllocationCount(tx, userId);
    if (activeCount >= policy.maxConcurrentTasks) fail(429, "omega_compute_parallel_limit", "OMEGA compute concurrency limit is allocated; task remains governed instead of creating another computer");
    const reservedAfter = policy.computeReservedMicros + maximumCostMicros;
    if (!Number.isSafeInteger(reservedAfter)) fail(409, "financial_arithmetic_unsafe", "OMEGA compute reservation exceeds exact integer arithmetic bounds");
    const committedAfter = reservedAfter + policy.computeSpentMicros;
    if (!Number.isSafeInteger(committedAfter)) fail(409, "financial_arithmetic_unsafe", "OMEGA compute committed budget exceeds exact integer arithmetic bounds");
    if (committedAfter > policy.computeBudgetMicros) {
      fail(402, "omega_compute_budget_exhausted", "owner-authorized OMEGA engineering compute budget is insufficient; customer compute credits are never used");
    }
    await tx.update(omegaWorkforcePolicies).set({ computeReservedMicros: reservedAfter, updatedAt: new Date() }).where(eq(omegaWorkforcePolicies.id, policy.id));
    const inserted = await tx.insert(omegaComputeAllocations).values({
      ...baseAllocation,
      allocationId: `oca_${randomUUID()}`,
      status: "budget_reserved",
      authorizationStatus: "owner_budget_reserved",
      customerBillable: false,
    }).returning();
    const allocation = inserted[0];
    if (!allocation) fail(500, "allocation_insert_failed", "OMEGA compute allocation could not be recorded");
    return { existing: allocation, duplicate: false };
  });

  if (reserved.duplicate) {
    const replay = await queueComputeWorkload(userId, {
      businessId,
      workspaceId: input.workspaceId ?? null,
      taskKey: `omega:${task.taskId}`,
      workloadType: engineeringPlan(input.engineeringTaskType).workloadType,
      objective: input.objective ?? task.title,
      requiresBrowser: engineeringPlan(input.engineeringTaskType).requiresBrowser,
      requiresFilesystem: engineeringPlan(input.engineeringTaskType).requiresFilesystem,
      requiresTerminal: engineeringPlan(input.engineeringTaskType).requiresTerminal,
      requiresDesktop: false,
      isolationClass: "task_isolated",
      sensitivity: businessId != null || engineeringPlan(input.engineeringTaskType).sensitiveDefault ? "sensitive" : "standard",
      reuseAuthorized: input.reuseAuthorized === true,
      batchEligible: input.batchEligible === true && businessId == null && !engineeringPlan(input.engineeringTaskType).sensitiveDefault,
      requestedProfileKey: input.requestedProfileKey as never,
      estimatedRuntimeSeconds,
      payload: input.payload ?? {},
      metadata: { omegaComputeAllocationId: reserved.existing.allocationId, ownerEngineeringBudgetOnly: true },
      idempotencyKey: `omega-compute:${reserved.existing.allocationId}`,
    });
    return { allocation: reserved.existing, computePlan: replay, duplicate: true };
  }

  const allocation = reserved.existing;
  try {
    const surfaces = engineeringPlan(input.engineeringTaskType);
    const computePlan = await queueComputeWorkload(userId, {
      businessId,
      workspaceId: input.workspaceId ?? null,
      taskKey: `omega:${task.taskId}`,
      workloadType: surfaces.workloadType,
      objective: input.objective ?? task.title,
      requiresBrowser: surfaces.requiresBrowser,
      requiresFilesystem: surfaces.requiresFilesystem,
      requiresTerminal: surfaces.requiresTerminal,
      requiresDesktop: false,
      isolationClass: "task_isolated",
      sensitivity: businessId != null || surfaces.sensitiveDefault ? "sensitive" : "standard",
      reuseAuthorized: input.reuseAuthorized === true,
      batchEligible: input.batchEligible === true && businessId == null && !surfaces.sensitiveDefault,
      requestedProfileKey: input.requestedProfileKey as never,
      estimatedRuntimeSeconds,
      payload: input.payload ?? {},
      metadata: {
        omegaTaskId: task.taskId,
        omegaAgentId: agent.agentId,
        omegaComputeAllocationId: allocation.allocationId,
        ownerEngineeringBudgetOnly: true,
        customerComputeCreditsUsed: false,
      },
      idempotencyKey: `omega-compute:${allocation.allocationId}`,
    });
    if (computePlan.decision.decision === "unsupported_requirements") {
      fail(409, "omega_compute_requirements_unsupported", "no approved compute profile can satisfy the engineering requirements; reservation was released and provisioning is blocked");
    }
    if ((computePlan.decision.estimatedCostMicros ?? 0) > maximumCostMicros) {
      fail(402, "omega_compute_estimate_exceeds_budget", "exact compute forecast exceeds the owner-authorized maximum; provisioning is blocked");
    }
    const status = computePlan.decision.decision === "reuse_authorized_session"
      ? "reuse_planned"
      : computePlan.decision.decision.startsWith("batch")
        ? "batch_planned"
        : computePlan.decision.decision === "no_compute_required"
          ? "no_compute_required"
          : "planned";
    const [updated] = await db.update(omegaComputeAllocations).set({
      computeDecisionDbId: computePlan.decision.id,
      computeWorkloadDbId: computePlan.request.id,
      estimatedCostMicros: computePlan.decision.estimatedCostMicros,
      status,
      updatedAt: new Date(),
    }).where(eq(omegaComputeAllocations.id, allocation.id)).returning();
    await audit(userId, "compute_allocation.planned", {
      allocationId: allocation.allocationId,
      engineeringTaskType: input.engineeringTaskType,
      decision: computePlan.decision.decision,
      estimatedCostMicros: computePlan.decision.estimatedCostMicros,
      maximumCostMicros,
      customerBillable: false,
      liveProviderProvisioningOccurred: false,
    }, { taskDbId: task.id, agentDbId: agent.id });
    return { allocation: updated ?? allocation, computePlan, duplicate: false };
  } catch (error) {
    await releaseReservationForFailure(userId, allocation.id).catch(() => {});
    throw error;
  }
}

export async function settleOmegaComputeAllocation(userId: number, allocationRef: string, input: {
  outcome: "completed" | "failed" | "cancelled";
  actualCostMicros?: number | string;
}) {
  if (!["completed", "failed", "cancelled"].includes(input.outcome)) fail(400, "invalid_outcome", "outcome must be completed, failed or cancelled");
  const actualCostMicros = micros(input.actualCostMicros ?? 0, "actualCostMicros");
  if (actualCostMicros !== 0) {
    fail(409, "provider_actual_unavailable", "non-zero actual compute cost cannot be recorded until provider-actual owner-budget metering exists");
  }
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(omegaComputeAllocations).where(and(eq(omegaComputeAllocations.userId, userId), eq(omegaComputeAllocations.allocationId, allocationRef))).for("update").limit(1);
    const allocation = rows[0];
    if (!allocation) fail(404, "allocation_not_found", "OMEGA compute allocation not found");
    if (["completed", "failed", "cancelled"].includes(allocation.status)) {
      if (allocation.status !== input.outcome || allocation.actualCostMicros !== actualCostMicros) fail(409, "allocation_already_settled", "OMEGA compute allocation was already settled differently");
      return { duplicate: true, allocation };
    }
    const policies = await tx.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).for("update").limit(1);
    const policy = policies[0];
    if (!policy) fail(500, "policy_missing", "OMEGA workforce policy missing");
    const reservedAfter = policy.computeReservedMicros - allocation.maximumCostMicros;
    if (reservedAfter < 0) fail(409, "reservation_inconsistent", "OMEGA compute reservation ledger is inconsistent");
    const spentAfter = policy.computeSpentMicros + actualCostMicros;
    if (!Number.isSafeInteger(spentAfter)) fail(409, "financial_arithmetic_unsafe", "OMEGA compute spend exceeds exact integer arithmetic bounds");
    await tx.update(omegaWorkforcePolicies).set({
      computeReservedMicros: reservedAfter,
      computeSpentMicros: spentAfter,
      updatedAt: new Date(),
    }).where(eq(omegaWorkforcePolicies.id, policy.id));
    const [updated] = await tx.update(omegaComputeAllocations).set({
      status: input.outcome,
      actualCostMicros,
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(omegaComputeAllocations.id, allocation.id)).returning();
    return { duplicate: false, allocation: updated ?? allocation };
  });
}

export async function omegaComputeAccounting(userId: number) {
  await initializeOmegaWorkforce(userId);
  const [policy] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).limit(1);
  const allocations = await db.select().from(omegaComputeAllocations).where(eq(omegaComputeAllocations.userId, userId));
  return {
    contractVersion: OMEGA_COMPUTE_CONTRACT_VERSION,
    budgetMicros: policy?.computeBudgetMicros ?? 0,
    reservedMicros: policy?.computeReservedMicros ?? 0,
    spentMicros: policy?.computeSpentMicros ?? 0,
    availableMicros: Math.max(0, (policy?.computeBudgetMicros ?? 0) - (policy?.computeReservedMicros ?? 0) - (policy?.computeSpentMicros ?? 0)),
    allocationCount: allocations.length,
    activeAllocationCount: allocations.filter((row) => ["budget_reserved", "planned", "scheduled", "reuse_planned", "batch_planned"].includes(row.status)).length,
    customerBillableMicros: 0,
    customerComputeCreditsUsed: false,
    fundingSource: "owner_engineering_budget",
    allocations: allocations.map((row) => ({
      allocationId: row.allocationId,
      omegaTaskDbId: row.omegaTaskDbId,
      engineeringTaskType: row.engineeringTaskType,
      status: row.status,
      maximumCostMicros: row.maximumCostMicros,
      estimatedCostMicros: row.estimatedCostMicros,
      actualCostMicros: row.actualCostMicros,
      customerBillable: row.customerBillable,
    })),
  };
}

export async function delegateOmegaComputeTask(userId: number, input: {
  departmentKey: string;
  roleKey?: string;
  title: string;
  instructions: string;
  engineeringTaskType: OmegaEngineeringTaskType;
  maximumCostMicros: number | string;
  businessId?: number | null;
  customerDataAccessApprovalId?: string;
  input?: Metadata;
  metadata?: Metadata;
  idempotencyKey: string;
}) {
  const idempotencyKey = boundedText(input.idempotencyKey, "idempotencyKey", 180);
  const delegation = await delegateAshTask(userId, {
    departmentKey: input.departmentKey,
    roleKey: input.roleKey,
    title: input.title,
    instructions: input.instructions,
    businessId: input.businessId ?? undefined,
    input: input.input ?? {},
    metadata: {
      ...(input.metadata ?? {}),
      omegaComputeRequested: true,
      customerComputeCreditsUsed: false,
    },
    idempotencyKey: `${idempotencyKey}:delegate`,
  });
  const task = delegation.task;
  if (!task) fail(500, "delegation_failed", "ASH-to-OMEGA delegation did not return a task");
  const allocated = await allocateOmegaCompute(userId, {
    taskId: task.taskId,
    engineeringTaskType: input.engineeringTaskType,
    maximumCostMicros: input.maximumCostMicros,
    businessId: input.businessId ?? task.businessId ?? null,
    customerDataAccessApprovalId: input.customerDataAccessApprovalId,
    objective: input.title,
    payload: input.input ?? {},
    metadata: {
      ...(input.metadata ?? {}),
      ashDelegationRequestId: objectValue(delegation.request).requestId ?? null,
    },
    idempotencyKey: `${idempotencyKey}:compute`,
  });
  return {
    contractVersion: OMEGA_COMPUTE_CONTRACT_VERSION,
    duplicate: delegation.duplicate === true && allocated.duplicate,
    communicationRequest: delegation.request,
    task,
    agent: delegation.agent ?? null,
    allocation: allocated.allocation,
    computePlan: allocated.computePlan,
    independentCostAccounting: {
      fundingSource: "owner_engineering_budget",
      customerBillable: false,
      customerComputeCreditsUsed: false,
      maximumCostMicros: allocated.allocation.maximumCostMicros,
      estimatedCostMicros: allocated.allocation.estimatedCostMicros,
    },
    liveProviderProvisioningOccurred: false,
    provisioningBlockedUntilOwnerBudgetProviderMetering: true,
  };
}
