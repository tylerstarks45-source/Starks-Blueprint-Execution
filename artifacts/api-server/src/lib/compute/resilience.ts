// NEXUS Phase 15 recovery and checkpoint composition. It uses the existing
// durable compute-session, artifact, runtime-job and compute-credit records as
// the recovery substrate rather than introducing a competing queue or ledger.
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  computeCreditAccountsTable,
  computeCreditReservationsTable,
  computeSessionArtifactsTable,
  computeSessionsTable,
  computeWorkloadRequestsTable,
  db,
  runtimeJobsTable,
  type ComputeSessionArtifact,
} from "@workspace/db";
import { ComputeSessionError, getComputeSessionForUser, recordComputeEvent } from "./sessions";
import { lifecycleComputeSession, type ComputeOrchestratorDeps } from "./orchestrator";
import { reclaimExpiredJobLeases } from "../runtime/jobs";
import { assertComputePermission } from "./security";

export const NEXUS_COMPUTE_RECOVERY_VERSION = "nexus-compute-recovery/v1";

type Metadata = Record<string, unknown>;

function fail(status: number, code: string, message: string): never {
  throw new ComputeSessionError(message, status, code);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Metadata).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Metadata)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[redacted_depth]";
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  if (typeof value === "string") return sanitizeText(value);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Metadata).map(([key, item]) => [
    key,
    /(secret|password|token|api[_\-.]?key|private[_\-.]?key|credential)/i.test(key) ? "[redacted]" : sanitize(item, depth + 1),
  ]));
}

function sanitizeText(value: string): string {
  return value
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "[redacted_private_key]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[redacted_secret]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted_access_key]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted_token]");
}

function boundedReason(value: unknown): string {
  return sanitizeText(String(value ?? "owner-authorized recovery checkpoint").trim().slice(0, 500)) || "owner-authorized recovery checkpoint";
}

function artifactCheckpoint(artifact: ComputeSessionArtifact): Metadata | null {
  const metadata = artifact.metadata && typeof artifact.metadata === "object" && !Array.isArray(artifact.metadata)
    ? artifact.metadata as Metadata
    : {};
  const checkpoint = metadata.checkpoint;
  return checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint) ? checkpoint as Metadata : null;
}

async function loadCheckpointArtifact(userId: number, artifactId: string): Promise<ComputeSessionArtifact> {
  const [artifact] = await db.select().from(computeSessionArtifactsTable)
    .where(and(eq(computeSessionArtifactsTable.userId, userId), eq(computeSessionArtifactsTable.artifactId, artifactId)))
    .limit(1);
  if (!artifact || artifact.artifactType !== "recovery_checkpoint") fail(404, "recovery_checkpoint_not_found", "compute recovery checkpoint artifact not found");
  return artifact;
}

export async function createComputeRecoveryCheckpoint(userId: number, input: {
  sessionId: string;
  reason?: string;
  idempotencyKey?: string;
}): Promise<{ artifact: ComputeSessionArtifact; checkpoint: Metadata; duplicate: boolean }> {
  const session = await getComputeSessionForUser(userId, input.sessionId);
  if (!session) fail(404, "not_found", "Compute session not found");
  const scope = { businessId: session.businessId, workspaceId: session.workspaceId };
  await assertComputePermission(userId, "compute.session.view", scope);
  await assertComputePermission(userId, "compute.artifacts.write", scope);
  const artifactId = input.idempotencyKey
    ? `ckpt_${sha256({ userId, sessionId: session.sessionId, idempotencyKey: input.idempotencyKey }).slice(0, 40)}`
    : `ckpt_${randomUUID()}`;
  const [existing] = await db.select().from(computeSessionArtifactsTable)
    .where(and(eq(computeSessionArtifactsTable.userId, userId), eq(computeSessionArtifactsTable.artifactId, artifactId)))
    .limit(1);
  const reason = boundedReason(input.reason);
  if (existing) {
    const checkpoint = artifactCheckpoint(existing);
    if (!checkpoint) fail(409, "checkpoint_invalid", "existing checkpoint artifact is missing its recovery payload");
    if (checkpoint.reason !== reason) fail(409, "idempotency_conflict", "compute recovery checkpoint idempotency key was already used with a different recovery reason");
    return { artifact: existing, checkpoint, duplicate: true };
  }

  const [runtimeJob] = session.runtimeJobId
    ? await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, session.runtimeJobId)).limit(1)
    : [];
  const artifactRows = await db.select().from(computeSessionArtifactsTable)
    .where(eq(computeSessionArtifactsTable.sessionDbId, session.id))
    .orderBy(desc(computeSessionArtifactsTable.createdAt))
    .limit(100);
  const reservations = await db.select().from(computeCreditReservationsTable)
    .where(eq(computeCreditReservationsTable.computeSessionDbId, session.id))
    .orderBy(desc(computeCreditReservationsTable.createdAt))
    .limit(20);
  const workloads = await db.select().from(computeWorkloadRequestsTable)
    .where(eq(computeWorkloadRequestsTable.computeSessionDbId, session.id))
    .orderBy(desc(computeWorkloadRequestsTable.createdAt))
    .limit(20);

  const checkpoint: Metadata = {
    contractVersion: NEXUS_COMPUTE_RECOVERY_VERSION,
    createdAt: new Date().toISOString(),
    reason,
    session: {
      sessionId: session.sessionId,
      state: session.state,
      controlOwner: session.controlOwner,
      viewportState: session.viewportState,
      profileKey: session.profileKey,
      taskKey: session.taskKey,
      businessId: session.businessId,
      workspaceId: session.workspaceId,
      providerId: session.providerId,
      providerComputerId: session.providerComputerId,
      providerState: session.providerState,
      maximumAuthorizedCostMicros: session.maximumAuthorizedCostMicros,
      shutdownAllowanceMicros: session.shutdownAllowanceMicros,
      authorizationExpiresAt: session.authorizationExpiresAt?.toISOString() ?? null,
    },
    runtimeJob: runtimeJob ? {
      jobId: runtimeJob.jobId,
      jobType: runtimeJob.jobType,
      status: runtimeJob.status,
      progress: runtimeJob.progress,
      attempt: runtimeJob.attempt,
      maxAttempts: runtimeJob.maxAttempts,
      selfHealRetryCount: runtimeJob.selfHealRetryCount,
      leaseExpiresAt: runtimeJob.leaseExpiresAt?.toISOString() ?? null,
      checkpoint: sanitize(runtimeJob.checkpoint ?? {}),
      error: runtimeJob.error ? sanitizeText(runtimeJob.error.slice(0, 500)) : null,
    } : null,
    artifactManifest: artifactRows.filter((row) => row.artifactType !== "recovery_checkpoint").map((row) => ({
      artifactId: row.artifactId,
      path: row.path,
      artifactType: row.artifactType,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      preservedOutsideCompute: row.preservedOutsideCompute,
    })),
    financial: {
      activeReservations: reservations.filter((row) => row.status === "active").map((row) => ({
        reservationId: row.reservationId,
        amountMicros: row.amountMicros,
        consumedMicros: row.consumedMicros,
        releasedMicros: row.releasedMicros,
        expiresAt: row.expiresAt.toISOString(),
      })),
      reconciliationRequiredCount: reservations.filter((row) => row.status === "reconciliation_required").length,
    },
    workloadManifest: workloads.map((row) => ({
      workloadId: row.workloadId,
      workloadType: row.workloadType,
      status: row.status,
      sensitivity: row.sensitivity,
      isolationClass: row.isolationClass,
      estimatedCostMicros: row.estimatedCostMicros,
    })),
  };
  // Recovery artifacts are durable evidence, not secret stores. Sanitize the
  // complete checkpoint recursively before hashing/persisting so user-controlled
  // task keys, artifact paths and provider/runtime strings cannot preserve raw
  // credential material inside the checkpoint substrate.
  const sanitizedCheckpoint = sanitize(checkpoint) as Metadata;
  const digest = sha256(sanitizedCheckpoint);
  const serialized = stableJson(sanitizedCheckpoint);
  const inserted = await db.insert(computeSessionArtifactsTable).values({
    artifactId,
    sessionDbId: session.id,
    userId,
    businessId: session.businessId,
    workspaceId: session.workspaceId,
    path: `/.nexus/recovery/${session.sessionId}/${artifactId}.json`,
    artifactType: "recovery_checkpoint",
    sha256: digest,
    sizeBytes: Buffer.byteLength(serialized, "utf8"),
    preservedOutsideCompute: true,
    metadata: {
      contractVersion: NEXUS_COMPUTE_RECOVERY_VERSION,
      checkpointSha256: digest,
      checkpoint: sanitizedCheckpoint,
    },
  }).onConflictDoNothing({ target: computeSessionArtifactsTable.artifactId }).returning();
  let artifact = inserted[0];
  if (!artifact) {
    const [conflicted] = await db.select().from(computeSessionArtifactsTable)
      .where(and(eq(computeSessionArtifactsTable.userId, userId), eq(computeSessionArtifactsTable.artifactId, artifactId)))
      .limit(1);
    if (!conflicted) fail(409, "checkpoint_idempotency_conflict", "compute recovery checkpoint artifact id conflicted with a different scope");
    const conflictCheckpoint = artifactCheckpoint(conflicted);
    if (!conflictCheckpoint) fail(409, "checkpoint_invalid", "existing checkpoint artifact is missing its recovery payload");
    if (conflictCheckpoint.reason !== reason) fail(409, "idempotency_conflict", "compute recovery checkpoint idempotency key was already used with a different recovery reason");
    return { artifact: conflicted, checkpoint: conflictCheckpoint, duplicate: true };
  }
  await recordComputeEvent(session.id, "recovery_checkpoint_created", "Compute recovery checkpoint preserved outside the temporary computer", {
    artifactId,
    checkpointSha256: digest,
    preservedOutsideCompute: true,
  }, "system");
  return { artifact, checkpoint: sanitizedCheckpoint, duplicate: false };
}

export async function listComputeRecoveryCheckpoints(userId: number, sessionId: string): Promise<ComputeSessionArtifact[]> {
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) fail(404, "not_found", "Compute session not found");
  return db.select().from(computeSessionArtifactsTable)
    .where(and(eq(computeSessionArtifactsTable.userId, userId), eq(computeSessionArtifactsTable.sessionDbId, session.id), eq(computeSessionArtifactsTable.artifactType, "recovery_checkpoint")))
    .orderBy(desc(computeSessionArtifactsTable.createdAt))
    .limit(100);
}

export async function verifyComputeRecoveryCheckpoint(userId: number, artifactId: string): Promise<{
  artifact: ComputeSessionArtifact;
  valid: boolean;
  status: "valid" | "tampered" | "missing_payload";
  expectedSha256: string | null;
  actualSha256: string | null;
}> {
  const artifact = await loadCheckpointArtifact(userId, artifactId);
  const checkpoint = artifactCheckpoint(artifact);
  if (!checkpoint) return { artifact, valid: false, status: "missing_payload", expectedSha256: artifact.sha256, actualSha256: null };
  const actualSha256 = sha256(checkpoint);
  const valid = actualSha256 === artifact.sha256 && artifact.preservedOutsideCompute === true;
  return { artifact, valid, status: valid ? "valid" : "tampered", expectedSha256: artifact.sha256, actualSha256 };
}

function recoveryNeeds(sessionState: string, runtimeStatus: string | null, creditAvailableMicros: number | null): string[] {
  const needs: string[] = [];
  if (["recovery_required", "reconciling", "failed"].includes(sessionState)) needs.push("provider_or_session_recovery");
  if (runtimeStatus === "active") needs.push("worker_lease_check");
  if (runtimeStatus === "failed") needs.push("application_or_worker_failure_review");
  if (creditAvailableMicros != null && creditAvailableMicros <= 0) needs.push("exhausted_compute_credits");
  return needs;
}

export async function restoreComputeRecoveryCheckpoint(userId: number, artifactId: string, input: {
  recoverProvider?: boolean;
  requeueFailedJobApproved?: boolean;
} = {}, deps: ComputeOrchestratorDeps = {}): Promise<{
  status: "restored" | "partial" | "blocked";
  verification: Awaited<ReturnType<typeof verifyComputeRecoveryCheckpoint>>;
  recoveryNeeds: string[];
  actions: Metadata[];
  externalBlockers: string[];
}> {
  const verification = await verifyComputeRecoveryCheckpoint(userId, artifactId);
  if (!verification.valid) fail(409, "checkpoint_tampered", "compute recovery checkpoint failed integrity verification and cannot be restored");
  const checkpoint = artifactCheckpoint(verification.artifact)!;
  const checkpointSession = checkpoint.session as Metadata;
  const sessionId = String(checkpointSession.sessionId ?? "");
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) fail(404, "not_found", "checkpointed compute session no longer exists");
  const [runtimeJob] = session.runtimeJobId
    ? await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, session.runtimeJobId)).limit(1)
    : [];
  const [creditAccount] = await db.select().from(computeCreditAccountsTable).where(eq(computeCreditAccountsTable.userId, userId)).limit(1);
  const needs = recoveryNeeds(session.state, runtimeJob?.status ?? null, creditAccount?.availableMicros ?? null);
  const actions: Metadata[] = [];
  const externalBlockers: string[] = [];

  if (input.recoverProvider === true && ["recovery_required", "reconciling", "failed"].includes(session.state)) {
    try {
      const recovered = await lifecycleComputeSession(userId, sessionId, "recover", { ...deps, skipPermissionEnforcement: true });
      actions.push({ type: "provider_session_recovery", status: "completed", state: recovered.state });
    } catch (error) {
      actions.push({ type: "provider_session_recovery", status: "unverified", error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) });
      externalBlockers.push("live provider recovery could not be verified in the offline environment");
    }
  }

  if (runtimeJob?.status === "active" && runtimeJob.leaseExpiresAt && runtimeJob.leaseExpiresAt.getTime() <= Date.now()) {
    const reclaimed = await reclaimExpiredJobLeases(runtimeJob.jobId);
    actions.push({ type: "worker_lease_reclaim", status: reclaimed.reclaimed + reclaimed.finalFailed + reclaimed.cancelled > 0 ? "completed" : "not_required", ...reclaimed });
  }

  if (runtimeJob?.status === "failed") {
    if (input.requeueFailedJobApproved === true && runtimeJob.jobType.startsWith("compute_") && runtimeJob.selfHealRetryCount < 1) {
      await db.update(runtimeJobsTable).set({
        status: "queued",
        attempt: 0,
        error: null,
        startedAt: null,
        completedAt: null,
        runAfter: new Date(),
        selfHealRetryCount: runtimeJob.selfHealRetryCount + 1,
        updatedAt: new Date(),
      }).where(eq(runtimeJobsTable.id, runtimeJob.id));
      actions.push({ type: "failed_compute_job_requeue", status: "completed", boundedRetryCount: runtimeJob.selfHealRetryCount + 1 });
    } else {
      actions.push({ type: "failed_compute_job_requeue", status: "approval_or_dead_letter_review_required", selfHealRetryCount: runtimeJob.selfHealRetryCount });
    }
  }

  if (creditAccount && creditAccount.availableMicros <= 0) {
    actions.push({ type: "exhausted_compute_credits", status: "blocked_customer_must_authorize_additional_prepaid_credits", automaticPurchaseAttempted: false });
  }
  if (session.authorizationExpiresAt && session.authorizationExpiresAt.getTime() <= Date.now()) {
    actions.push({ type: "session_authorization_expired", status: "new_time_limited_authorization_required" });
  }

  await recordComputeEvent(session.id, "recovery_checkpoint_restored", "Compute recovery checkpoint verified and recovery actions evaluated", {
    artifactId,
    recoveryNeeds: needs,
    actionStatuses: actions.map((row) => `${row.type}:${row.status}`),
  }, "system");
  const blocked = actions.some((row) => String(row.status).includes("blocked") || String(row.status).includes("required"));
  const partial = externalBlockers.length > 0 || actions.some((row) => row.status === "unverified");
  return {
    status: blocked ? "blocked" : partial ? "partial" : "restored",
    verification,
    recoveryNeeds: needs,
    actions,
    externalBlockers,
  };
}

export function nexusComputeRecoveryMetadata(): Metadata {
  return {
    contractVersion: NEXUS_COMPUTE_RECOVERY_VERSION,
    durableStateSources: [
      "compute_sessions and compute_session_events",
      "compute_session_artifacts with preservedOutsideCompute=true",
      "runtime_jobs checkpoint/lease/dead-letter state",
      "compute credit reservations, usage records and immutable ledger entries",
      "compute workload and optimization decision records",
    ],
    protectedFailures: [
      "worker failures and expired execution leases",
      "provider outages and provider_unknown state",
      "network disconnections through durable state plus reconnection contracts",
      "unexpected computer termination through provider reconcile/recover boundary",
      "browser failures and application errors through bounded runtime-job state",
      "exhausted computing credits without automatic purchase",
      "interrupted builds and failed deployments through durable jobs/artifacts rather than production mutation",
      "session expiration through time-limited authorization evidence",
      "database interruptions through transactional durable state",
    ],
    checkpointing: "sha256-verified recovery checkpoint artifacts preserved outside temporary compute environments",
    uncontrolledPausedRetentionCostsAllowed: false,
    liveProviderRecoveryOperational: false,
    productionDeploymentOrRollbackPerformedAutomatically: false,
  };
}
