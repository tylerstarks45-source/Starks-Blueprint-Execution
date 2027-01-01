import { and, eq } from "drizzle-orm";
import { adaptExecutionRequests, adaptIntegrationRuns, adaptOperations, db, runtimeJobsTable, type AdaptOperation } from "@workspace/db";
import { enqueueCanonicalRuntimeJob } from "../architectural-consolidation";
import { startApexCycle } from "../apex";
import {
  boundedText,
  fail,
  objectOf,
  optionalPositiveInteger,
  recordAdaptLearningEvent,
  sanitizeMetadata,
  type Metadata,
} from "./shared";
import {
  completeAdaptOperation,
  createAdaptOperation,
  failAdaptOperation,
  requireAdaptOperation,
  updateAdaptOperation,
  upsertAdaptOperationStep,
} from "./operations";
import { runAdaptPlatformCandidateDiscovery, runAdaptPlatformDiscovery } from "./discovery";
import { processAdaptIntegrationAcquisition } from "./integrations";
import { executeAdaptExecutionRequest, refreshAdaptExecutionRequest } from "./execution";
import { syncAdaptCapabilities } from "./capabilities";
import { evaluateAdaptDomainAsset, runAdaptEcommercePilot } from "./pilots";
import { scheduleAdaptExecutionFollowUp } from "./followup";

export async function enqueueAdaptOperation(userId: number, operationRef: string | number, options: { runAfterMs?: number; priority?: number } = {}) {
  const operation = await requireAdaptOperation(userId, operationRef);
  if (["completed", "cancelled"].includes(operation.status)) return { operation, duplicate: true };
  let idempotencyKey = `adapt-operation:${operation.operationId}`;
  if (operation.runtimeJobDbId != null) {
    const [existingJob] = await db.select({ id: runtimeJobsTable.id, status: runtimeJobsTable.status }).from(runtimeJobsTable).where(eq(runtimeJobsTable.id, operation.runtimeJobDbId)).limit(1);
    if (existingJob && ["queued", "active", "retrying", "paused"].includes(existingJob.status)) {
      return { operation, jobId: undefined, duplicate: true };
    }
    if (existingJob) idempotencyKey = `${idempotencyKey}:rerun-after-job:${existingJob.id}`;
  }
  const jobId = await enqueueCanonicalRuntimeJob("adapt_operation", {
    userId,
    businessId: operation.businessId ?? undefined,
    operationDbId: operation.id,
    operationType: operation.operationType,
  }, {
    userId,
    businessId: operation.businessId,
    idempotencyKey,
    priority: options.priority ?? 10,
    runAfterMs: options.runAfterMs ?? 0,
    timeoutMs: 15 * 60_000,
    maxAttempts: 3,
  });
  const [runtimeJob] = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, jobId)).limit(1);
  const updated = await updateAdaptOperation(operation, { runtimeJobDbId: runtimeJob?.id ?? null, status: "queued", currentStage: "runtime_queued" });
  return { operation: updated, jobId };
}

async function processExistingBusinessOperation(operation: AdaptOperation) {
  const input = objectOf(operation.input);
  const apex = await startApexCycle(operation.userId, {
    objective: operation.objective,
    businessId: operation.businessId ?? undefined,
    notes: typeof input["businessIdea"] === "string" ? input["businessIdea"] as string : undefined,
    softwarePreference: typeof input["softwarePreference"] === "string" ? input["softwarePreference"] as never : undefined,
    idempotencyKey: `${operation.operationId}:apex`,
  });
  if ((apex as { error?: unknown }).error != null) {
    const failed = apex as { error?: unknown; status?: number };
    fail(Number(failed.status ?? 500), "apex_operation_failed", String(failed.error ?? "APEX operation failed"));
  }
  const successful = apex as { cycle?: { id?: number; cycleId?: string }; duplicate?: boolean };
  const cycleDbId = Number(successful.cycle?.id ?? 0) || null;
  await upsertAdaptOperationStep(operation, {
    stepKey: "apex_business_operation",
    stepIndex: 1,
    status: "completed",
    output: sanitizeMetadata({ cycleId: successful.cycle?.cycleId ?? null, duplicate: successful.duplicate === true }),
    markCompleted: true,
  });
  return updateAdaptOperation(operation, { apexCycleDbId: cycleDbId, mergeResult: { apexCycleId: successful.cycle?.cycleId ?? null } });
}

export async function processAdaptOperation(userId: number, operationRef: string | number) {
  const operation = await requireAdaptOperation(userId, operationRef);
  if (operation.status === "completed") return operation;
  if (operation.humanInterventionRequired && operation.status === "waiting_authorization" && !["browser_execution", "computer_execution", "software_execution"].includes(operation.operationType)) return operation;
  try {
    if (operation.operationType === "platform_discovery") {
      const input = objectOf(operation.input);
      if (input["discoveryMode"] === "candidate_search") {
        await runAdaptPlatformCandidateDiscovery(userId, {
          objective: operation.objective,
          businessCategory: typeof input["businessCategory"] === "string" ? input["businessCategory"] as string : undefined,
          maxCandidates: typeof input["maxCandidates"] === "number" ? input["maxCandidates"] as number : undefined,
          businessId: operation.businessId,
          workspaceId: operation.workspaceId,
          idempotencyKey: operation.idempotencyKey,
        }, operation);
      } else {
        await runAdaptPlatformDiscovery(userId, {
          serviceName: String(input["serviceName"] ?? ""),
          objective: operation.objective,
          docsUrl: typeof input["docsUrl"] === "string" ? input["docsUrl"] as string : undefined,
          homepageUrl: typeof input["homepageUrl"] === "string" ? input["homepageUrl"] as string : undefined,
          businessId: operation.businessId,
          workspaceId: operation.workspaceId,
          idempotencyKey: operation.idempotencyKey,
        }, operation);
      }
    } else if (operation.operationType === "integration_acquisition") {
      const [run] = await db.select().from(adaptIntegrationRuns).where(and(eq(adaptIntegrationRuns.operationDbId, operation.id), eq(adaptIntegrationRuns.userId, userId))).limit(1);
      if (!run) fail(404, "integration_run_not_found", "No Project ADAPT integration run is linked to this operation");
      await processAdaptIntegrationAcquisition(userId, run.id);
    } else if (["browser_execution", "computer_execution", "software_execution"].includes(operation.operationType)) {
      const requests = await db.select().from(adaptExecutionRequests).where(and(eq(adaptExecutionRequests.operationDbId, operation.id), eq(adaptExecutionRequests.userId, userId))).limit(20);
      if (!requests.length) fail(404, "execution_request_not_found", "No Project ADAPT execution request is linked to this operation");
      for (const request of requests) {
        if (request.status === "completed") {
          await upsertAdaptOperationStep(operation, {
            stepKey: `execution_${request.executionKind}`,
            status: "completed",
            output: objectOf(request.result),
            markCompleted: true,
          });
          await updateAdaptOperation(operation, { humanInterventionRequired: false, interventionReason: "" });
          await completeAdaptOperation(operation, { executionRequestId: request.executionRequestId, recoveredTerminalExecution: true }, { executionEvidence: objectOf(request.evidence) });
        } else if (["failed", "blocked"].includes(request.status)) {
          fail(502, "execution_recovery_failed", request.error ?? "Execution failed");
        } else if (request.status === "queued") {
          await executeAdaptExecutionRequest(userId, request.id, objectOf(request.evidence)["executionInput"] as Metadata ?? {});
        } else if (["running", "waiting_authorization"].includes(request.status)) {
          const result = objectOf(request.result);
          const hasDurableExternalReference = Boolean(request.adapterSessionId) || typeof result["runtimeJobId"] === "string" && String(result["runtimeJobId"]).length > 0;
          if (request.status === "running" && !hasDurableExternalReference) {
            if (!["browser_navigation", "visual_screen_interpretation"].includes(request.executionKind)) {
              fail(409, "interrupted_execution_requires_owner_review", `Interrupted ${request.executionKind} execution cannot be safely retried automatically because external side effects cannot be ruled out`);
            }
            await executeAdaptExecutionRequest(userId, request.id, objectOf(request.evidence)["executionInput"] as Metadata ?? {});
            continue;
          }
          const refreshed = await refreshAdaptExecutionRequest(userId, request.id);
          if (refreshed.status === "completed") {
            await updateAdaptOperation(operation, { humanInterventionRequired: false, interventionReason: "" });
            await completeAdaptOperation(operation, { executionRequestId: refreshed.executionRequestId, recoveredAfterAuthorization: true }, { executionEvidence: objectOf(refreshed.evidence), automaticContinuationAfterAuthorization: true });
          } else if (["failed", "blocked"].includes(refreshed.status)) {
            fail(502, "execution_recovery_failed", refreshed.error ?? "Execution failed after authorization review");
          }
        }
      }
    } else if (operation.operationType === "business_operation") {
      const updated = await processExistingBusinessOperation(operation);
      await completeAdaptOperation(updated, objectOf(updated.result), { composedApex: true });
    } else if (operation.operationType === "domain_pilot") {
      const input = objectOf(operation.input);
      await evaluateAdaptDomainAsset(userId, {
        domainName: String(input["domainName"] ?? ""),
        objective: operation.objective,
        registrationCostMicros: typeof input["registrationCostMicros"] === "number" ? input["registrationCostMicros"] as number : undefined,
        renewalCostMicros: typeof input["renewalCostMicros"] === "number" ? input["renewalCostMicros"] as number : undefined,
        businessId: operation.businessId,
        idempotencyKey: operation.idempotencyKey,
      }, operation);
    } else if (operation.operationType === "ecommerce_pilot") {
      const input = objectOf(operation.input);
      await runAdaptEcommercePilot(userId, {
        businessId: Number(operation.businessId ?? 0),
        objective: operation.objective,
        businessModel: typeof input["businessModel"] === "string" ? input["businessModel"] as string : undefined,
        idempotencyKey: operation.idempotencyKey,
      }, operation);
    } else {
      fail(409, "runtime_processor_not_available", `Durable runtime processing is not available for ${operation.operationType}`);
    }
    return requireAdaptOperation(userId, operation.id);
  } catch (error) {
    await failAdaptOperation(operation, error);
    throw error;
  }
}

export async function runAdaptBusinessOperation(userId: number, input: {
  objective: string;
  businessId?: number | null;
  businessIdea?: string;
  softwarePreference?: string;
  idempotencyKey?: string;
}) {
  const objective = boundedText(input.objective, "objective", 2000);
  const businessId = optionalPositiveInteger(input.businessId, "businessId");
  const { operation } = await createAdaptOperation(userId, {
    operationType: "business_operation",
    objective,
    businessId,
    input: sanitizeMetadata({ businessIdea: input.businessIdea ?? null, softwarePreference: input.softwarePreference ?? null }),
    idempotencyKey: input.idempotencyKey ?? `adapt-business-operation:${businessId ?? "account"}:${objective.slice(0, 80)}`,
  });
  let op = await updateAdaptOperation(operation, { status: "running", currentStage: "capability_sync", markStarted: true });
  try {
    const capabilitySync = await syncAdaptCapabilities(userId, { businessId });
    await upsertAdaptOperationStep(op, { stepKey: "capability_sync", stepIndex: 1, status: "completed", output: { syncedCount: capabilitySync.syncedCount }, markCompleted: true });
    op = await updateAdaptOperation(op, { currentStage: "apex_business_operation" });
    const updated = await processExistingBusinessOperation(op);
    op = await completeAdaptOperation(updated, objectOf(updated.result), {
      capabilitySync,
      composedApex: true,
      productionDeployment: false,
      realMoneyActivation: false,
    });
    return { operation: op };
  } catch (error) {
    await failAdaptOperation(op, error);
    throw error;
  }
}

export async function adaptOperationRuntimeHandler(payload: Metadata) {
  const userId = Number(payload["userId"]);
  const operationDbId = Number(payload["operationDbId"]);
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(operationDbId) || operationDbId <= 0) {
    throw new Error("adapt_operation payload requires userId and operationDbId");
  }
  let operation = await processAdaptOperation(userId, operationDbId);
  if (["running", "waiting_authorization", "waiting_external"].includes(operation.status)) {
    await scheduleAdaptExecutionFollowUp(userId, operation);
    operation = await requireAdaptOperation(userId, operation.id);
  }
  await recordAdaptLearningEvent({
    userId,
    businessId: operation.businessId,
    operationDbId: operation.id,
    eventType: operation.status === "completed" ? "success" : operation.status === "failed" ? "failure" : "recovery",
    summary: `Durable Project ADAPT operation runtime pass finished with status ${operation.status}`,
    details: { operationId: operation.operationId, status: operation.status },
  });
  return { operationId: operation.operationId, status: operation.status };
}
