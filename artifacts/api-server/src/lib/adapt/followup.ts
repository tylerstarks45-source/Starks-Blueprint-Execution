import { eq } from "drizzle-orm";
import { db, runtimeJobsTable, type AdaptOperation } from "@workspace/db";
import { enqueueCanonicalRuntimeJob } from "../architectural-consolidation";
import { objectOf } from "./shared";
import { updateAdaptOperation } from "./operations";

const FOLLOW_UP_DELAY_MS = 30_000;
const MAX_AUTOMATIC_FOLLOW_UPS = 40;

/** Schedules a bounded durable follow-up pass for an execution operation that is
 * waiting on a device/compute terminal state. The operation status itself is not
 * reset; the follow-up only refreshes the existing durable execution evidence. */
export async function scheduleAdaptExecutionFollowUp(userId: number, operation: AdaptOperation, delayMs = FOLLOW_UP_DELAY_MS) {
  if (!["running", "waiting_authorization", "waiting_external"].includes(operation.status)) return null;
  const evidence = objectOf(operation.evidence);
  const followUpCount = Math.trunc(Number(evidence["automaticExecutionFollowUpCount"] ?? 0) || 0);
  if (followUpCount >= MAX_AUTOMATIC_FOLLOW_UPS) {
    await updateAdaptOperation(operation, {
      mergeEvidence: {
        automaticExecutionFollowUpStopped: true,
        automaticExecutionFollowUpStopReason: "maximum automatic recovery refreshes reached; explicit owner review or manual requeue is required",
      },
    });
    return null;
  }
  const boundedDelay = Math.max(5_000, Math.min(5 * 60_000, Math.trunc(delayMs) || FOLLOW_UP_DELAY_MS));
  const bucket = Math.floor((Date.now() + boundedDelay) / boundedDelay);
  const jobId = await enqueueCanonicalRuntimeJob("adapt_operation", {
    userId,
    businessId: operation.businessId ?? undefined,
    operationDbId: operation.id,
    operationType: operation.operationType,
    executionFollowUp: true,
  }, {
    userId,
    businessId: operation.businessId,
    idempotencyKey: `adapt-operation:${operation.operationId}:followup:${boundedDelay}:${bucket}`,
    priority: 12,
    runAfterMs: boundedDelay,
    timeoutMs: 15 * 60_000,
    maxAttempts: 2,
  });
  const [runtimeJob] = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, jobId)).limit(1);
  await updateAdaptOperation(operation, {
    runtimeJobDbId: runtimeJob?.id ?? operation.runtimeJobDbId,
    mergeEvidence: {
      automaticExecutionFollowUpCount: followUpCount + 1,
      automaticExecutionFollowUpBounded: true,
    },
  });
  return jobId;
}
