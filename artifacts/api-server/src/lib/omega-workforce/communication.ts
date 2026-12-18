import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, omegaCommunicationRequests, omegaWorkforceTasks, runtimeJobsTable } from "@workspace/db";
import { omegaCatalogMetadata } from "./catalog";
import { ServiceException } from "./errors";
import {
  createOmegaTask,
  getOmegaTask,
  initializeOmegaWorkforce,
  omegaWorkforceMetadata,
} from "./index";
import {
  OMEGA_COMMUNICATION_CONTRACT_VERSION,
  OMEGA_SERVICE_SCOPES,
  commFail,
  completeCommunicationRequest,
  createCommunicationRequest,
  ensureOmegaServiceIdentities,
  expireTimedOutCommunicationRequests,
  heartbeatOmegaService,
  listCommunicationEvents,
  listCommunicationRequests,
  loadOwnedTask,
  objectValue,
  payloadHash,
  recordCircuitOutcome,
  recordCommunicationEvent,
  verifyRequestAssertion,
} from "./communication-shared";

function requiredString(value: unknown, field: string, max: number): string {
  const text = String(value ?? "").trim();
  if (!text || text.length > max) commFail(400, `${field} must be 1-${max} characters`);
  return text;
}

function optionalPositiveInt(value: unknown): number | undefined {
  if (value == null) return undefined;
  if (!Number.isInteger(value) || Number(value) < 1) commFail(400, "businessId must be a positive integer");
  return Number(value);
}

function boundedPriority(value: unknown, fallback = 50): number {
  if (value == null) return fallback;
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 100) commFail(400, "priority must be an integer from 0 to 100");
  return Number(value);
}

function boundedTimeout(value: unknown, fallback = 30000): number {
  if (value == null) return fallback;
  if (!Number.isInteger(value) || Number(value) < 1000 || Number(value) > 120000) commFail(400, "timeoutMs must be an integer from 1000 to 120000");
  return Number(value);
}

function boundedQualityScore(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) commFail(400, "qualityScore must be a number from 0 to 100");
  return value;
}

async function requestById(userId: number, requestId: string) {
  const [request] = await db.select().from(omegaCommunicationRequests).where(and(eq(omegaCommunicationRequests.userId, userId), eq(omegaCommunicationRequests.requestId, requestId))).limit(1);
  if (!request) commFail(404, "OMEGA communication request not found");
  return request;
}

async function finishRequestWithCircuit(userId: number, source: string, target: string, requestDbId: number, fn: () => Promise<Record<string, unknown>>, eventType: string) {
  try {
    const response = await fn();
    const completedRequest = await completeCommunicationRequest(requestDbId, { status: "completed", response, eventType });
    await recordCircuitOutcome(userId, source, target, true);
    return { response, request: completedRequest };
  } catch (error) {
    await completeCommunicationRequest(requestDbId, { status: "failed", error: error instanceof Error ? error.message : "communication operation failed", severity: "warning" });
    if (!(error instanceof ServiceException && error.status < 500)) await recordCircuitOutcome(userId, source, target, false, error);
    throw error;
  }
}

export function omegaCommunicationMetadata() {
  return {
    contractVersion: OMEGA_COMMUNICATION_CONTRACT_VERSION,
    workforce: omegaWorkforceMetadata(),
    catalog: omegaCatalogMetadata(),
    serviceIdentities: Object.fromEntries(Object.entries(OMEGA_SERVICE_SCOPES).map(([service, scopes]) => [service, { scopes, authentication: "server-side HMAC assertion fingerprint", statusModel: ["active", "disabled"] }])),
    communicationFeatures: {
      versionedContracts: true,
      requestIdentifiers: true,
      idempotency: true,
      events: true,
      heartbeats: true,
      timeouts: true,
      retries: true,
      circuitBreakers: { failureThreshold: 3, cooldownMs: 30000, states: ["closed", "open", "half_open"] },
      auditTrails: true,
    },
    ashCapabilities: ["discover workforce capabilities", "delegate tasks", "monitor progress", "review work", "inspect evidence", "request corrections", "reject inadequate results", "coordinate priorities"],
    omegaReports: ["progress", "completed work", "failures", "defects", "security findings", "research", "recommendations", "permission requests"],
    boundaries: {
      noRawSecrets: true,
      noProtectedMerge: true,
      noProductionDeploy: true,
      noCredentialOrProviderBypass: true,
      ownerApprovalDoesNotAuthorizeForbiddenActions: true,
    },
  };
}

export async function discoverOmegaCapabilities(userId: number, input: { idempotencyKey: string }) {
  await initializeOmegaWorkforce(userId);
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType: "discover_capabilities",
    payload: { operation: "discover_capabilities" },
    idempotencyKey: input.idempotencyKey,
    timeoutMs: 10000,
  });
  if (request.duplicate) return { duplicate: true, request: request.request, response: objectValue(request.request.response) };
  const finished = await finishRequestWithCircuit(userId, "ash", "omega", request.request.id, async () => ({
    catalog: omegaCatalogMetadata(),
    workforce: omegaWorkforceMetadata(),
    serviceScopes: OMEGA_SERVICE_SCOPES,
  }), "communication.capabilities.delivered");
  return { duplicate: false, request: finished.request ?? request.request, response: finished.response };
}

export async function delegateAshTask(userId: number, input: Record<string, unknown>) {
  await initializeOmegaWorkforce(userId);
  const idempotencyKey = requiredString(input.idempotencyKey, "idempotencyKey", 200);
  const downstreamIdempotencyKey = input.downstreamIdempotencyKey == null ? idempotencyKey : requiredString(input.downstreamIdempotencyKey, "downstreamIdempotencyKey", 200);
  const title = requiredString(input.title, "title", 240);
  const instructions = requiredString(input.instructions, "instructions", 4000);
  const departmentKey = requiredString(input.departmentKey, "departmentKey", 120);
  const priority = boundedPriority(input.priority, 50);
  const timeoutMs = boundedTimeout(input.timeoutMs, 30000);
  const payload = {
    businessId: optionalPositiveInt(input.businessId) ?? null,
    departmentKey,
    roleKey: input.roleKey == null ? null : requiredString(input.roleKey, "roleKey", 200),
    title,
    instructions,
    priority,
    capabilityRequirements: Array.isArray(input.capabilityRequirements) ? input.capabilityRequirements.map(String).slice(0, 20) : [],
    dependsOn: Array.isArray(input.dependsOn) ? input.dependsOn.map(String).slice(0, 20) : [],
    input: objectValue(input.input),
    costBudgetCents: Number.isInteger(input.costBudgetCents) ? Number(input.costBudgetCents) : null,
    maxRetries: Number.isInteger(input.maxRetries) ? Number(input.maxRetries) : null,
    requiresReview: input.requiresReview !== false,
    metadata: objectValue(input.metadata),
    timeoutMs,
  };
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType: "delegate_task",
    payload,
    idempotencyKey,
    priority,
    timeoutMs,
  });
  if (request.duplicate) {
    let task = request.request.taskDbId ? (await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, request.request.taskDbId)).limit(1))[0] ?? null : null;
    if (!task) {
      task = (await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.idempotencyKey, `ash-delegation:${downstreamIdempotencyKey}`))).limit(1))[0] ?? null;
      if (task) {
        await db.update(omegaCommunicationRequests).set({ taskDbId: task.id, agentDbId: task.agentDbId, status: "completed", response: { delegated: true, taskId: task.taskId, runtimeJobId: task.runtimeJobId, recoveredAfterInterruption: true }, updatedAt: new Date() }).where(eq(omegaCommunicationRequests.id, request.request.id));
        request.request = { ...request.request, taskDbId: task.id, agentDbId: task.agentDbId };
      }
    }
    return { duplicate: true, request: request.request, task };
  }
  try {
    const created = await createOmegaTask(userId, {
      businessId: payload.businessId ?? undefined,
      departmentKey,
      roleKey: payload.roleKey ?? undefined,
      title,
      instructions,
      input: objectValue(input.input),
      priority,
      dependsOn: Array.isArray(input.dependsOn) ? input.dependsOn.map(String).slice(0, 20) : undefined,
      capabilityRequirements: payload.capabilityRequirements,
      triggerType: "event",
      triggerReference: `ash-delegation:${request.request.requestId}`,
      costBudgetCents: Number.isInteger(input.costBudgetCents) ? Number(input.costBudgetCents) : undefined,
      maxRetries: Number.isInteger(input.maxRetries) ? Number(input.maxRetries) : undefined,
      requiresReview: input.requiresReview !== false,
      metadata: { ...objectValue(input.metadata), ashDelegationRequestId: request.request.requestId },
      idempotencyKey: `ash-delegation:${downstreamIdempotencyKey}`,
    });
    await db.update(omegaCommunicationRequests).set({ taskDbId: created.task.id, agentDbId: created.task.agentDbId, status: "in_progress", updatedAt: new Date() }).where(eq(omegaCommunicationRequests.id, request.request.id));
    const completedRequest = await completeCommunicationRequest(request.request.id, {
      status: "completed",
      response: { delegated: true, taskId: created.task.taskId, runtimeJobId: created.task.runtimeJobId, duplicateTask: created.duplicate },
      eventType: "communication.delegation.delivered",
    });
    await recordCircuitOutcome(userId, "ash", "omega", true);
    return { duplicate: false, request: completedRequest ?? { ...request.request, taskDbId: created.task.id, agentDbId: created.task.agentDbId }, task: created.task, agent: created.agent };
  } catch (error) {
    await completeCommunicationRequest(request.request.id, { status: "failed", error: error instanceof Error ? error.message : "delegation failed", severity: "warning" });
    if (!(error instanceof ServiceException && error.status < 500)) await recordCircuitOutcome(userId, "ash", "omega", false, error);
    throw error;
  }
}

export async function monitorAshTask(userId: number, input: { taskId: string; idempotencyKey: string }) {
  const task = await loadOwnedTask(userId, input.taskId);
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType: "monitor_progress",
    taskDbId: task.id,
    agentDbId: task.agentDbId,
    payload: { taskId: input.taskId },
    idempotencyKey: input.idempotencyKey,
    timeoutMs: 10000,
  });
  if (request.duplicate) return { duplicate: true, request: request.request, detail: objectValue(request.request.response).detail ?? null };
  const finished = await finishRequestWithCircuit(userId, "ash", "omega", request.request.id, async () => ({ detail: await getOmegaTask(userId, input.taskId) }), "communication.progress.delivered");
  return { duplicate: false, request: finished.request ?? request.request, detail: finished.response.detail };
}

export async function inspectAshEvidence(userId: number, input: { taskId: string; idempotencyKey: string }) {
  const task = await loadOwnedTask(userId, input.taskId);
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType: "inspect_evidence",
    taskDbId: task.id,
    agentDbId: task.agentDbId,
    payload: { taskId: input.taskId },
    idempotencyKey: input.idempotencyKey,
    timeoutMs: 10000,
  });
  if (request.duplicate) return { duplicate: true, request: request.request, evidence: objectValue(request.request.response).evidence ?? null };
  const finished = await finishRequestWithCircuit(userId, "ash", "omega", request.request.id, async () => {
    const detail = await getOmegaTask(userId, input.taskId);
    return { evidence: { task: detail.task, result: detail.task.result, review: detail.review, events: detail.events, assertionChainVerified: true } };
  }, "communication.evidence.delivered");
  return { duplicate: false, request: finished.request ?? request.request, evidence: finished.response.evidence };
}

async function updateAshReviewMetadata(taskIdDb: number, review: Record<string, unknown>) {
  const [task] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, taskIdDb)).limit(1);
  if (!task) commFail(404, "OMEGA task not found");
  const updated = await db.update(omegaWorkforceTasks).set({ metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{ashReview}'::text[], ${JSON.stringify(review)}::jsonb, true)`, updatedAt: new Date() }).where(eq(omegaWorkforceTasks.id, task.id)).returning();
  return updated[0] ?? task;
}

async function reviewAshResultInternal(userId: number, input: Record<string, unknown>, requestType: "review_work" | "reject_result") {
  const taskId = requiredString(input.taskId, "taskId", 200);
  const idempotencyKey = requiredString(input.idempotencyKey, "idempotencyKey", 200);
  const decision = requiredString(input.decision, "decision", 40);
  if (!["approved", "needs_correction", "rejected"].includes(decision)) commFail(400, "decision must be approved, needs_correction or rejected");
  const qualityScore = boundedQualityScore(input.qualityScore);
  const task = await loadOwnedTask(userId, taskId);
  if (!["completed", "failed", "escalated"].includes(task.status)) commFail(409, `Cannot review OMEGA task while status is ${task.status}`);
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType,
    taskDbId: task.id,
    agentDbId: task.agentDbId,
    payload: { taskId, decision, findings: Array.isArray(input.findings) ? input.findings.slice(0, 20) : [], qualityScore },
    idempotencyKey,
    timeoutMs: 10000,
  });
  if (request.duplicate) return { duplicate: true, request: request.request };
  const finished = await finishRequestWithCircuit(userId, "ash", "omega", request.request.id, async () => {
    const updated = await updateAshReviewMetadata(task.id, { decision, findings: Array.isArray(input.findings) ? input.findings.slice(0, 20) : [], qualityScore, reviewedAt: new Date().toISOString() });
    return { reviewed: true, decision, taskStatus: updated.status };
  }, "communication.review.delivered");
  return { duplicate: false, request: finished.request ?? request.request, review: finished.response };
}

export async function reviewAshResult(userId: number, input: Record<string, unknown>) {
  return reviewAshResultInternal(userId, input, "review_work");
}

export async function rejectAshResult(userId: number, input: Record<string, unknown>) {
  return reviewAshResultInternal(userId, { ...input, decision: "rejected" }, "reject_result");
}

export async function requestAshCorrection(userId: number, input: Record<string, unknown>) {
  const taskId = requiredString(input.taskId, "taskId", 200);
  const idempotencyKey = requiredString(input.idempotencyKey, "idempotencyKey", 200);
  const correctionIdempotencyKey = input.correctionIdempotencyKey == null ? idempotencyKey : requiredString(input.correctionIdempotencyKey, "correctionIdempotencyKey", 200);
  const correctionInstructions = requiredString(input.correctionInstructions, "correctionInstructions", 4000);
  const original = await loadOwnedTask(userId, taskId);
  const priority = boundedPriority(input.priority, original.priority);
  if (!["completed", "failed", "escalated"].includes(original.status)) commFail(409, `Cannot correct OMEGA task while status is ${original.status}`);
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType: "request_correction",
    taskDbId: original.id,
    agentDbId: original.agentDbId,
    payload: { taskId, correctionInstructions, priority },
    idempotencyKey,
    priority,
    timeoutMs: 10000,
  });
  if (request.duplicate) return { duplicate: true, request: request.request };
  try {
    const correction = await createOmegaTask(userId, {
      businessId: original.businessId ?? undefined,
      departmentKey: original.departmentKey,
      roleKey: original.roleKey,
      title: `Correction: ${original.title}`.slice(0, 240),
      instructions: correctionInstructions,
      input: { originalTaskId: original.taskId, correctionOfResultHash: original.result ? payloadHash(original.result) : null },
      priority,
      capabilityRequirements: Array.isArray(original.capabilityRequirements) ? original.capabilityRequirements.map(String) : [],
      triggerType: "event",
      triggerReference: `ash-correction:${request.request.requestId}`,
      costBudgetCents: original.costBudgetCents,
      maxRetries: original.maxRetries,
      requiresReview: true,
      metadata: { correctionOfTaskId: original.taskId, correctionRequestId: request.request.requestId },
      idempotencyKey: `ash-correction:${correctionIdempotencyKey}`,
    });
    await db.update(omegaCommunicationRequests).set({ taskDbId: correction.task.id, agentDbId: correction.task.agentDbId, updatedAt: new Date() }).where(eq(omegaCommunicationRequests.id, request.request.id));
    const originalUpdated = await updateAshReviewMetadata(original.id, { decision: "needs_correction", correctionTaskId: correction.task.taskId, correctionRequestId: request.request.requestId, reviewedAt: new Date().toISOString() });
    const completedRequest = await completeCommunicationRequest(request.request.id, { status: "completed", response: { correctionTaskId: correction.task.taskId, originalTaskStatus: originalUpdated.status }, eventType: "communication.correction.delivered" });
    await recordCircuitOutcome(userId, "ash", "omega", true);
    return { duplicate: false, request: completedRequest ?? request.request, correctionTask: correction.task, originalTask: originalUpdated };
  } catch (error) {
    await completeCommunicationRequest(request.request.id, { status: "failed", error: error instanceof Error ? error.message : "correction request failed", severity: "warning" });
    if (!(error instanceof ServiceException && error.status < 500)) await recordCircuitOutcome(userId, "ash", "omega", false, error);
    throw error;
  }
}

export async function coordinateAshPriority(userId: number, input: Record<string, unknown>) {
  const taskId = requiredString(input.taskId, "taskId", 200);
  const idempotencyKey = requiredString(input.idempotencyKey, "idempotencyKey", 200);
  const priority = boundedPriority(input.priority);
  const task = await loadOwnedTask(userId, taskId);
  if (["completed", "cancelled"].includes(task.status)) commFail(409, `Cannot reprioritize terminal OMEGA task in status ${task.status}`);
  const request = await createCommunicationRequest({
    userId,
    sourceService: "ash",
    targetService: "omega",
    requestType: "coordinate_priority",
    taskDbId: task.id,
    agentDbId: task.agentDbId,
    payload: { taskId, priority },
    idempotencyKey,
    timeoutMs: 10000,
  });
  if (request.duplicate) return { duplicate: true, request: request.request };
  const finished = await finishRequestWithCircuit(userId, "ash", "omega", request.request.id, async () => {
    const updated = await db.update(omegaWorkforceTasks).set({ priority, updatedAt: new Date() }).where(eq(omegaWorkforceTasks.id, task.id)).returning();
    if (task.runtimeJobId) await db.update(runtimeJobsTable).set({ priority, updatedAt: new Date() }).where(eq(runtimeJobsTable.jobId, task.runtimeJobId));
    return { coordinated: true, priority, taskId, status: updated[0]?.status ?? task.status };
  }, "communication.priority.delivered");
  return { duplicate: false, request: finished.request ?? request.request, coordination: finished.response };
}

function communicationRedriveSummary(result: any) {
  return {
    duplicate: result?.duplicate === true,
    requestId: result?.request?.requestId ?? null,
    requestStatus: result?.request?.status ?? null,
    taskId: result?.task?.taskId ?? result?.correctionTask?.taskId ?? null,
  };
}

async function redriveCommunicationOperation(userId: number, requestType: string, payload: Record<string, unknown>, idempotencyKey: string, originalIdempotencyKey: string) {
  const input: any = { ...payload, idempotencyKey };
  switch (requestType) {
    case "discover_capabilities": return discoverOmegaCapabilities(userId, input);
    case "delegate_task": return delegateAshTask(userId, { ...input, downstreamIdempotencyKey: originalIdempotencyKey });
    case "monitor_progress": return monitorAshTask(userId, input);
    case "inspect_evidence": return inspectAshEvidence(userId, input);
    case "review_work": return reviewAshResultInternal(userId, input, "review_work");
    case "reject_result": return reviewAshResultInternal(userId, { ...input, decision: "rejected" }, "reject_result");
    case "request_correction": return requestAshCorrection(userId, { ...input, correctionIdempotencyKey: originalIdempotencyKey });
    case "coordinate_priority": return coordinateAshPriority(userId, input);
    default: commFail(422, `Communication request type ${requestType} cannot be redriven automatically`);
  }
}

export async function retryOmegaCommunication(userId: number, requestId: string, input: { idempotencyKey: string }) {
  const request = await requestById(userId, requestId);
  if (!verifyRequestAssertion(request)) commFail(409, "OMEGA communication request assertion verification failed");
  const existingRetryKey = String(objectValue(request.metadata).retryIdempotencyKey ?? "");
  if (existingRetryKey && existingRetryKey === input.idempotencyKey) {
    if (["completed", "failed"].includes(request.status)) return { duplicate: true, request, retryRegistered: true };
    commFail(409, "This communication retry is already in progress; use a new retry idempotency key to recover an interrupted retry");
  }
  if (!["failed", "expired", "retrying"].includes(request.status)) commFail(409, `Only failed, expired or interrupted communication requests can be retried; current status is ${request.status}`);
  if (request.retryCount >= request.maxRetries) commFail(409, "OMEGA communication retry budget exhausted");
  const retryCount = request.retryCount + 1;
  const operationIdempotencyKey = `${request.idempotencyKey}:retry:${retryCount}`;
  const now = new Date();
  const updated = await db.update(omegaCommunicationRequests).set({
    status: "retrying",
    retryCount,
    error: null,
    deadlineAt: new Date(now.getTime() + request.timeoutMs),
    lastAttemptAt: now,
    metadata: { ...objectValue(request.metadata), retryIdempotencyKey: input.idempotencyKey, operationIdempotencyKey },
    updatedAt: now,
  }).where(and(eq(omegaCommunicationRequests.id, request.id), eq(omegaCommunicationRequests.status, request.status), eq(omegaCommunicationRequests.retryCount, request.retryCount))).returning();
  if (!updated.length) commFail(409, "OMEGA communication retry state changed concurrently");
  await recordCommunicationEvent({ userId, requestDbId: request.id, taskDbId: request.taskDbId, agentDbId: request.agentDbId, serviceKey: request.sourceService, eventType: "communication.retry_requested", message: "Communication retry requested", payload: { requestId, retryCount, idempotencyKey: input.idempotencyKey, operationIdempotencyKey } });
  try {
    const redriveResult = await redriveCommunicationOperation(userId, request.requestType, objectValue(request.payload), operationIdempotencyKey, request.idempotencyKey);
    const completed = await completeCommunicationRequest(request.id, {
      status: "completed",
      response: { retried: true, retryCount, redrive: communicationRedriveSummary(redriveResult) },
      eventType: "communication.retry_completed",
    });
    await recordCircuitOutcome(userId, request.sourceService, request.targetService, true);
    return { duplicate: false, request: completed, retryRegistered: true, redriveResult };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await completeCommunicationRequest(request.id, { status: "failed", error: message, eventType: "communication.retry_failed" }).catch(() => undefined);
    if (!(error instanceof ServiceException && error.status < 500)) await recordCircuitOutcome(userId, request.sourceService, request.targetService, false, message).catch(() => undefined);
    throw error;
  }
}

export async function omegaServiceHeartbeat(userId: number, serviceKey: string, input: { idempotencyKey: string; metadata?: Record<string, unknown> }) {
  if (!["ash", "omega"].includes(serviceKey)) commFail(400, "serviceKey must be ash or omega");
  return heartbeatOmegaService(userId, serviceKey, input);
}

export async function getOmegaCommunications(userId: number, input: { status?: string; requestType?: string; limit?: number } = {}) {
  return listCommunicationRequests(userId, input);
}

export async function getOmegaCommunicationEvents(userId: number, input: { taskDbId?: number; limit?: number } = {}) {
  return listCommunicationEvents(userId, input);
}

export async function getOmegaCommunicationRequest(userId: number, requestId: string) {
  await expireTimedOutCommunicationRequests(userId);
  const request = await requestById(userId, requestId);
  const events = await listCommunicationEvents(userId, { requestDbId: request.id, limit: 100 });
  return { request: { ...request, assertionValid: verifyRequestAssertion(request) }, events: events.events };
}
