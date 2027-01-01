/** NEXUS Phases 15-17 enterprise security, recovery, owner controls and frontend integration contracts. */
import { describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  auditTrailEntriesTable,
  computeSessionArtifactsTable,
  computeSessionEventsTable,
  computeSessionsTable,
  db,
  nexusComputeAccountRestrictions,
  nexusComputeSecurityPolicies,
  runtimeJobsTable,
  usersTable,
} from "@workspace/db";
import { createComputeSessionIntent, provisionComputeSession } from "../lib/compute/sessions";
import { assertComputeProviderAllowsProvisioning, insertSecurityAudit, setComputeProviderMaintenanceMode } from "../lib/compute/security";
import { createComputeRecoveryCheckpoint, restoreComputeRecoveryCheckpoint, verifyComputeRecoveryCheckpoint } from "../lib/compute/resilience";
import { ownerSuspendComputeSession } from "../lib/compute/owner-center";

const tag = `nxsec${Date.now()}`;
let sequence = 0;

function nextId(prefix: string): string {
  sequence += 1;
  return `${tag}-${prefix}-${sequence}`;
}

async function makeUser(role = "USER"): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `${nextId("user")}@test.internal`,
    role,
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  return user!.id;
}

function auth(userId: number, role = "USER"): { Authorization: string } {
  return { Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role, tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` };
}

async function createSession(userId: number, key: string) {
  const created = await createComputeSessionIntent(userId, {
    profileKey: "standard_business_operations",
    idempotencyKey: `${tag}-${key}`,
    taskKey: `${tag}-task-${key}`,
    maximumAuthorizedCostMicros: "1200000",
    shutdownAllowanceMicros: "100000",
  });
  return created.session;
}

describe("NEXUS enterprise security, recovery, owner center and frontend integration", () => {
  it("stores bounded customer retention policy and audits the security posture without weakening preservation", async () => {
    const userId = await makeUser();
    const response = await request(app).put("/api/compute/nexus/security/retention-policy").set(auth(userId)).send({
      sessionRetentionDays: 45,
      artifactRetentionDays: 120,
      viewportRecordingRetentionDays: 20,
      eventRetentionDays: 100,
      networkPolicy: { customerAllowlistMode: "default_public_https" },
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      userId,
      sessionRetentionDays: 45,
      artifactRetentionDays: 120,
      preserveApprovedArtifacts: true,
    });
    expect(response.body.networkPolicy).toMatchObject({
      internalInfrastructureAccess: "denied",
      embeddedCredentialsInUrls: "denied",
      privateOrReservedAddressAccess: "denied",
    });
    const denied = await request(app).put("/api/compute/nexus/security/retention-policy").set(auth(userId)).send({ preserveApprovedArtifacts: false });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("approved_artifact_preservation_required");
    const secretPolicy = await request(app).put("/api/compute/nexus/security/retention-policy").set(auth(userId)).send({ metadata: { accessToken: "raw-policy-token" } });
    expect(secretPolicy.status).toBe(400);
    expect(secretPolicy.body.code).toBe("raw_secret_not_allowed");

    const posture = await request(app).get("/api/compute/nexus/security/posture").set(auth(userId));
    expect(posture.status).toBe(200);
    expect(posture.body.tenantIsolation.crossCustomerComputerAccessPermitted).toBe(false);
    expect(posture.body.externalContentSecurity.externalContentMayOverrideFinancialControls).toBe(false);
    expect(posture.body.accessControl.ownerMayInspectPrivateScreensFilesOrCredentialsWithoutAuthorization).toBe(false);
    expect(posture.body.dataProtection.immutableFinancialLedgerCorrectionOnly).toBe(true);

    const [policy] = await db.select().from(nexusComputeSecurityPolicies).where(eq(nexusComputeSecurityPolicies.userId, userId));
    expect(policy?.artifactRetentionDays).toBe(120);

    await request(app).put("/api/compute/nexus/security/retention-policy").set(auth(userId)).send({
      sessionRetentionDays: 1,
      artifactRetentionDays: 1,
      viewportRecordingRetentionDays: 1,
      eventRetentionDays: 1,
    });
    const retentionSession = await createSession(userId, "retention");
    await db.insert(computeSessionEventsTable).values({
      sessionDbId: retentionSession.id,
      eventType: "state_ready",
      actor: "system",
      message: "old transient operational event",
      payload: {},
    });
    const oldDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await db.update(computeSessionEventsTable).set({ createdAt: oldDate }).where(eq(computeSessionEventsTable.sessionDbId, retentionSession.id));
    const transientArtifactId = nextId("transient-artifact");
    await db.insert(computeSessionArtifactsTable).values({
      artifactId: transientArtifactId,
      sessionDbId: retentionSession.id,
      userId,
      path: "/tmp/transient-screenshot.png",
      artifactType: "screenshot",
      sha256: "a".repeat(64),
      sizeBytes: 10,
      preservedOutsideCompute: false,
      metadata: {},
      createdAt: oldDate,
    });
    const preserved = await createComputeRecoveryCheckpoint(userId, { sessionId: retentionSession.sessionId, reason: "retention preservation validation" });
    await db.update(computeSessionArtifactsTable).set({ createdAt: oldDate }).where(eq(computeSessionArtifactsTable.artifactId, preserved.artifact.artifactId));
    await db.update(computeSessionsTable).set({ state: "terminated", terminatedAt: oldDate, updatedAt: oldDate }).where(eq(computeSessionsTable.id, retentionSession.id));
    const deletableSession = await createSession(userId, "retention-delete");
    const deletableJobId = nextId("retention-runtime-job");
    await db.insert(runtimeJobsTable).values({
      jobId: deletableJobId,
      userId,
      jobType: "compute_execute_task",
      status: "completed",
      payload: { objective: "expired offline compute job" },
      progress: 100,
      completedAt: oldDate,
    });
    await db.update(computeSessionsTable).set({ state: "terminated", terminatedAt: oldDate, updatedAt: oldDate, runtimeJobId: deletableJobId }).where(eq(computeSessionsTable.id, deletableSession.id));
    const activeJobSession = await createSession(userId, "retention-active-job");
    const activeJobId = nextId("retention-active-runtime-job");
    await db.insert(runtimeJobsTable).values({
      jobId: activeJobId,
      userId,
      jobType: "compute_execute_task",
      status: "paused",
      payload: { objective: "paused offline compute job" },
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await db.update(computeSessionsTable).set({ state: "terminated", terminatedAt: oldDate, updatedAt: oldDate, runtimeJobId: activeJobId }).where(eq(computeSessionsTable.id, activeJobSession.id));

    const dryRun = await request(app).post("/api/compute/nexus/security/retention-sweep").set(auth(userId)).send({ dryRun: true });
    expect(dryRun.status).toBe(200);
    expect(dryRun.body.sessionEventsDeleted).toBeGreaterThanOrEqual(1);
    expect(dryRun.body.transientArtifactsDeleted).toBe(1);
    expect(dryRun.body.financialRecordsDeleted).toBe(0);
    expect(dryRun.body.preservedArtifactsDeleted).toBe(0);
    expect(dryRun.body.recoveryCheckpointsDeleted).toBe(0);
    expect(dryRun.body.sessionsDeleted).toBe(1);
    expect(dryRun.body.sessionsRetainedForPreservedArtifacts).toBe(1);
    expect(dryRun.body.sessionsRetainedForActiveRuntimeJob).toBe(1);
    const swept = await request(app).post("/api/compute/nexus/security/retention-sweep").set(auth(userId)).send({ dryRun: false });
    expect(swept.status).toBe(200);
    expect(swept.body.transientArtifactsDeleted).toBe(1);
    expect(swept.body.sessionsDeleted).toBe(1);
    expect(swept.body.runtimeJobsDeleted).toBe(1);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, deletableSession.id)))).toHaveLength(0);
    expect((await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, deletableJobId)))).toHaveLength(0);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, activeJobSession.id)))).toHaveLength(1);
    expect((await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, activeJobId)))).toHaveLength(1);
    expect((await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, retentionSession.id)))).toHaveLength(1);
    expect((await db.select().from(computeSessionArtifactsTable).where(eq(computeSessionArtifactsTable.artifactId, transientArtifactId)))).toHaveLength(0);
    expect((await db.select().from(computeSessionArtifactsTable).where(eq(computeSessionArtifactsTable.artifactId, preserved.artifact.artifactId)))).toHaveLength(1);
    const remainingEvents = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, retentionSession.id));
    expect(remainingEvents.some((row) => row.eventType === "state_ready")).toBe(false);
    expect(remainingEvents.some((row) => row.eventType === "recovery_checkpoint_created")).toBe(true);
  });

  it("rejects private infrastructure, embedded credentials and plaintext network targets while allowing public HTTPS", async () => {
    const userId = await makeUser();
    const valid = await request(app).post("/api/compute/nexus/security/network-target-check").set(auth(userId)).send({ url: "https://example.com/path?q=1" });
    expect(valid.status).toBe(200);
    expect(valid.body.target.transport).toBe("https");
    for (const url of [
      "http://example.com",
      "https://127.0.0.1/internal",
      "https://localhost/internal",
      "https://user:password@example.com/",
      "https://10.0.0.8/internal",
    ]) {
      const blocked = await request(app).post("/api/compute/nexus/security/network-target-check").set(auth(userId)).send({ url });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe("network_target_blocked");
    }
  });

  it("enforces owner account-level suspension, spend blocking and concurrency restrictions before compute creation", async () => {
    const adminId = await makeUser("SUPER_ADMIN");
    const targetUserId = await makeUser();
    const suspended = await request(app).put("/api/compute/nexus/owner/account-restriction").set(auth(adminId, "SUPER_ADMIN")).send({
      targetUserId,
      status: "suspended",
      spendBlocked: true,
      reason: "offline abuse-prevention validation",
    });
    expect(suspended.status).toBe(200);
    await expect(createComputeSessionIntent(targetUserId, {
      profileKey: "standard_business_operations",
      maximumAuthorizedCostMicros: "100000",
      idempotencyKey: nextId("blocked-intent"),
    })).rejects.toMatchObject({ code: "compute_account_restricted", statusCode: 403 });

    await request(app).put("/api/compute/nexus/owner/account-restriction").set(auth(adminId, "SUPER_ADMIN")).send({
      targetUserId,
      status: "restricted",
      concurrentComputerLimit: 0,
      spendBlocked: false,
      reason: "offline concurrency validation",
    });
    await expect(createComputeSessionIntent(targetUserId, {
      profileKey: "standard_business_operations",
      maximumAuthorizedCostMicros: "100000",
      idempotencyKey: nextId("limited-intent"),
    })).rejects.toMatchObject({ code: "compute_account_concurrency_restricted", statusCode: 429 });

    const [restriction] = await db.select().from(nexusComputeAccountRestrictions).where(eq(nexusComputeAccountRestrictions.userId, targetUserId));
    expect(restriction).toMatchObject({ status: "restricted", concurrentComputerLimit: 0, spendBlocked: false });

    const raceUserId = await makeUser();
    await request(app).put("/api/compute/nexus/owner/account-restriction").set(auth(adminId, "SUPER_ADMIN")).send({
      targetUserId: raceUserId,
      status: "restricted",
      concurrentComputerLimit: 1,
      spendBlocked: false,
      reason: "offline concurrent allocation validation",
    });
    const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, index) => createComputeSessionIntent(raceUserId, {
      profileKey: "standard_business_operations",
      maximumAuthorizedCostMicros: "100000",
      idempotencyKey: nextId(`race-intent-${index}`),
    })));
    const fulfilled = attempts.filter((row) => row.status === "fulfilled");
    const rejected = attempts.filter((row) => row.status === "rejected") as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(9);
    expect(rejected.every((row) => row.reason?.code === "compute_account_concurrency_restricted")).toBe(true);
  });

  it("exposes authenticated compute session creation and lifecycle APIs without hidden provider activation", async () => {
    const userId = await makeUser();
    const key = nextId("api-session");
    const created = await request(app).post("/api/compute/sessions").set(auth(userId)).send({
      profileKey: "standard_business_operations",
      objective: "offline API contract validation",
      idempotencyKey: key,
      maximumAuthorizedCostMicros: "1200000",
      shutdownAllowanceMicros: "100000",
      runInBackground: false,
      maxSteps: 1,
    });
    expect(created.status).toBe(201);
    expect(created.body.session).toMatchObject({ userId, idempotencyKey: key, profileKey: "standard_business_operations" });
    expect(created.body.result.status).toBe("failed");
    expect(created.body.result.summary).toContain("Compute execution blocked");
    const duplicate = await request(app).post("/api/compute/sessions").set(auth(userId)).send({
      profileKey: "standard_business_operations",
      objective: "offline API contract validation",
      idempotencyKey: key,
      maximumAuthorizedCostMicros: "1200000",
      shutdownAllowanceMicros: "100000",
      runInBackground: false,
      maxSteps: 1,
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.deduplicated).toBe(true);
    const secretObjective = await request(app).post("/api/compute/sessions").set(auth(userId)).send({
      objective: "offline objective sk-abcdefghijklmnopqrstuvwxyz",
      idempotencyKey: nextId("secret-objective-session"),
      maximumAuthorizedCostMicros: "1200000",
      profileKey: "lightweight_research",
    });
    expect(secretObjective.status).toBe(400);
    expect(secretObjective.body.code).toBe("raw_secret_not_allowed");

    const conflicting = await request(app).post("/api/compute/sessions").set(auth(userId)).send({
      profileKey: "standard_business_operations",
      objective: "different offline objective",
      idempotencyKey: key,
      maximumAuthorizedCostMicros: "1200000",
      shutdownAllowanceMicros: "100000",
      runInBackground: false,
      maxSteps: 1,
    });
    expect(conflicting.status).toBe(409);
    expect(conflicting.body.code).toBe("idempotency_conflict");
    const otherUserId = await makeUser();
    const crossLifecycle = await request(app).post(`/api/compute/sessions/${created.body.session.sessionId}/lifecycle`).set(auth(otherUserId)).send({ operation: "terminate" });
    expect(crossLifecycle.status).toBe(404);
    const otherSessions = await request(app).get("/api/compute/sessions").set(auth(otherUserId));
    expect(otherSessions.status).toBe(200);
    expect(JSON.stringify(otherSessions.body.sessions)).not.toContain(created.body.session.sessionId);
    const terminate = await request(app).post(`/api/compute/sessions/${created.body.session.sessionId}/lifecycle`).set(auth(userId)).send({ operation: "terminate" });
    expect(terminate.status).toBe(200);
    expect(terminate.body.state).toBe("terminated");
  });

  it("enforces provider maintenance mode without mutating the target compute session state", async () => {
    const adminId = await makeUser("SUPER_ADMIN");
    const userId = await makeUser();
    const providerId = `${tag}-offline-provider`;
    const session = await createSession(userId, "maintenance");
    await db.update(computeSessionsTable).set({ providerId }).where(eq(computeSessionsTable.id, session.id));
    await setComputeProviderMaintenanceMode(adminId, { enabled: true, providerId, reason: "offline maintenance validation" });
    try {
      await assertComputeProviderAllowsProvisioning(providerId).then(
        () => { throw new Error("maintenance mode unexpectedly allowed provisioning"); },
        (error) => expect(error).toMatchObject({ code: "provider_maintenance_mode", statusCode: 503 }),
      );
      await expect(provisionComputeSession(userId, session.sessionId, {
        provider: {
          createComputer: async () => { throw new Error("provider creation must not be reached"); },
          startComputer: async () => { throw new Error("provider start must not be reached"); },
        },
      })).rejects.toMatchObject({ code: "provider_maintenance_mode", statusCode: 503 });
      const [unchanged] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.id, session.id));
      expect(unchanged.state).toBe("intent_created");
    } finally {
      await setComputeProviderMaintenanceMode(adminId, { enabled: false, providerId, reason: "offline validation complete" });
    }
  });

  it("creates idempotent sha256-verified recovery checkpoints and refuses tampered restoration", async () => {
    const userId = await makeUser();
    const otherUserId = await makeUser();
    const session = await createSession(userId, "checkpoint");
    const checkpointKey = nextId("checkpoint");
    const response = await request(app).post("/api/compute/nexus/recovery/checkpoints").set(auth(userId)).send({
      sessionId: session.sessionId,
      reason: "offline recovery validation",
      idempotencyKey: checkpointKey,
    });
    expect(response.status).toBe(201);
    expect(response.body.artifact).toMatchObject({ artifactType: "recovery_checkpoint", preservedOutsideCompute: true });
    expect(response.body.artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
    const duplicate = await request(app).post("/api/compute/nexus/recovery/checkpoints").set(auth(userId)).send({
      sessionId: session.sessionId,
      reason: "offline recovery validation",
      idempotencyKey: checkpointKey,
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    expect(duplicate.body.artifact.artifactId).toBe(response.body.artifact.artifactId);
    const conflicting = await request(app).post("/api/compute/nexus/recovery/checkpoints").set(auth(userId)).send({
      sessionId: session.sessionId,
      reason: "different recovery reason",
      idempotencyKey: checkpointKey,
    });
    expect(conflicting.status).toBe(409);
    expect(conflicting.body.code).toBe("idempotency_conflict");
    const concurrentKey = nextId("checkpoint-race");
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => createComputeRecoveryCheckpoint(userId, {
      sessionId: session.sessionId,
      reason: "concurrent recovery validation",
      idempotencyKey: concurrentKey,
    })));
    expect(concurrent.filter((row) => !row.duplicate)).toHaveLength(1);
    expect(new Set(concurrent.map((row) => row.artifact.artifactId)).size).toBe(1);

    const valid = await verifyComputeRecoveryCheckpoint(userId, response.body.artifact.artifactId);
    expect(valid).toMatchObject({ valid: true, status: "valid" });
    await expect(verifyComputeRecoveryCheckpoint(otherUserId, response.body.artifact.artifactId)).rejects.toMatchObject({ statusCode: 404 });

    await db.update(computeSessionArtifactsTable).set({ metadata: { checkpoint: { tampered: true } } })
      .where(eq(computeSessionArtifactsTable.artifactId, response.body.artifact.artifactId));
    const tampered = await verifyComputeRecoveryCheckpoint(userId, response.body.artifact.artifactId);
    expect(tampered.status).toBe("tampered");
    await expect(restoreComputeRecoveryCheckpoint(userId, response.body.artifact.artifactId)).rejects.toMatchObject({ code: "checkpoint_tampered", statusCode: 409 });

    const clean = await createComputeRecoveryCheckpoint(userId, { sessionId: session.sessionId, reason: "clean restore validation" });
    const restored = await restoreComputeRecoveryCheckpoint(userId, clean.artifact.artifactId, {});
    expect(restored.status).toBe("restored");
    expect(restored.verification.valid).toBe(true);
  });

  it("recovers bounded failed compute jobs only with explicit approval and redacts sensitive checkpoint data", async () => {
    const userId = await makeUser();
    const session = await createSession(userId, "runtime-recovery");
    const jobId = nextId("runtime-job");
    await db.insert(runtimeJobsTable).values({
      jobId,
      userId,
      jobType: "compute_execute_task",
      status: "failed",
      payload: { objective: "offline recovery objective" },
      checkpoint: { stage: "browser_step", apiKey: "raw-secret-value", nested: { accessToken: "raw-token-value" } },
      progress: 40,
      attempt: 2,
      maxAttempts: 3,
      error: "offline injected browser failure sk-abcdefghijklmnopqrstuvwxyz",
    });
    await db.update(computeSessionsTable).set({ runtimeJobId: jobId, state: "recovery_required" }).where(eq(computeSessionsTable.id, session.id));
    const checkpoint = await createComputeRecoveryCheckpoint(userId, { sessionId: session.sessionId, reason: "runtime failure validation" });
    const serialized = JSON.stringify(checkpoint.checkpoint);
    expect(serialized).not.toContain("raw-secret-value");
    expect(serialized).not.toContain("raw-token-value");
    expect(serialized).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(serialized).toContain("[redacted]");

    const restored = await restoreComputeRecoveryCheckpoint(userId, checkpoint.artifact.artifactId, { requeueFailedJobApproved: true });
    expect(restored.recoveryNeeds).toContain("provider_or_session_recovery");
    expect(restored.recoveryNeeds).toContain("application_or_worker_failure_review");
    expect(restored.actions.find((row) => row.type === "failed_compute_job_requeue")).toMatchObject({ status: "completed", boundedRetryCount: 1 });
    const [job] = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, jobId));
    expect(job).toMatchObject({ status: "queued", attempt: 0, selfHealRetryCount: 1 });

    await db.update(runtimeJobsTable).set({ status: "failed", error: "second offline injected failure" }).where(eq(runtimeJobsTable.jobId, jobId));
    const second = await restoreComputeRecoveryCheckpoint(userId, checkpoint.artifact.artifactId, { requeueFailedJobApproved: true });
    expect(second.actions.find((row) => row.type === "failed_compute_job_requeue")?.status).toBe("approval_or_dead_letter_review_required");
  });

  it("provides aggregate owner monitoring and auditable controls without exposing private screens, files or credentials", async () => {
    const adminId = await makeUser("SUPER_ADMIN");
    const customerId = await makeUser();
    const session = await createSession(customerId, "owner-control");

    const denied = await request(app).get("/api/compute/nexus/owner/overview").set(auth(customerId));
    expect(denied.status).toBe(403);
    const failedJobId = nextId("owner-failed-job");
    const expiredLeaseJobId = nextId("owner-expired-lease-job");
    await db.insert(runtimeJobsTable).values([
      { jobId: failedJobId, userId: customerId, jobType: "compute_execute_task", status: "failed", payload: {}, error: "offline owner monitoring failure injection" },
      { jobId: expiredLeaseJobId, userId: customerId, jobType: "compute_execute_task", status: "active", payload: {}, leaseExpiresAt: new Date(Date.now() - 60_000) },
    ]);
    await db.update(computeSessionsTable).set({ state: "recovery_required" }).where(eq(computeSessionsTable.id, session.id));
    const overview = await request(app).get("/api/compute/nexus/owner/overview").set(auth(adminId, "SUPER_ADMIN"));
    expect(overview.status).toBe(200);
    expect(overview.body).toHaveProperty("activeComputers");
    expect(overview.body).toHaveProperty("credits.availableMicros");
    expect(overview.body).toHaveProperty("usage.byStatus");
    expect(overview.body).toHaveProperty("omegaCompute.customerBillableMicros", 0);
    expect(overview.body.privacyBoundary).toMatchObject({
      aggregateOperationalMetadataOnly: true,
      unrestrictedPrivateScreenInspectionAuthorized: false,
      workspaceFileContentsExposed: false,
      externalAccountCredentialsExposed: false,
    });
    expect(overview.body.abnormalities.failedJobs24h).toBeGreaterThanOrEqual(1);
    expect(overview.body.abnormalities.expiredActiveLeases).toBeGreaterThanOrEqual(1);
    expect(overview.body.abnormalities.recoveryRequiredSessions).toBeGreaterThanOrEqual(1);
    expect(overview.body.health).toBe("attention_required");
    await db.delete(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, expiredLeaseJobId));
    expect(JSON.stringify(overview.body)).not.toContain("raw-secret-value");
    await db.update(computeSessionsTable).set({ error: "provider failed with sk-abcdefghijklmnopqrstuvwxyz" }).where(eq(computeSessionsTable.id, session.id));
    const computers = await request(app).get("/api/compute/nexus/owner/computers").set(auth(adminId, "SUPER_ADMIN"));
    expect(computers.status).toBe(200);
    expect(Array.isArray(computers.body)).toBe(true);
    expect(JSON.stringify(computers.body)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(JSON.stringify(computers.body)).toContain("[redacted_secret]");
    expect(computers.body[0]).toMatchObject({ providerComputerIdentifierIncluded: false, taskOrIdempotencyKeysIncluded: false });
    expect(computers.body[0]).not.toHaveProperty("providerComputerId");
    expect(computers.body[0]).not.toHaveProperty("taskKey");

    const suspendTarget = await createSession(customerId, "owner-suspend");
    await db.update(computeSessionsTable).set({
      state: "ready",
      providerId: `${tag}-suspend-provider`,
      providerComputerId: `${tag}-computer`,
      providerState: "running",
      providerReference: { providerId: `${tag}-suspend-provider`, providerComputerId: `${tag}-computer`, providerState: "running" },
    }).where(eq(computeSessionsTable.id, suspendTarget.id));
    const mockProvider = {
      suspendComputer: async () => ({
        reference: { providerId: `${tag}-suspend-provider`, providerComputerId: `${tag}-computer`, providerState: "paused" },
        state: "suspended",
        reachable: false,
        providerObservedAt: new Date().toISOString(),
      }),
    } as never;
    const suspendedSession = await ownerSuspendComputeSession(adminId, suspendTarget.sessionId, { provider: mockProvider });
    expect(suspendedSession.state).toBe("suspended");
    await expect(ownerSuspendComputeSession(adminId, suspendTarget.sessionId, { provider: mockProvider })).rejects.toThrow();

    const shutdown = await request(app).post(`/api/compute/nexus/owner/computers/${session.sessionId}/emergency-shutdown`).set(auth(adminId, "SUPER_ADMIN")).send({ reason: "offline emergency validation" });
    expect(shutdown.status).toBe(200);
    expect(shutdown.body.state).toBe("terminated");

    const spending = await request(app).put("/api/compute/nexus/owner/global-spending-limit").set(auth(adminId, "SUPER_ADMIN")).send({
      scopeKey: `${tag}-provider`,
      limitMicros: 25_000_000,
      window: "monthly",
    });
    expect(spending.status).toBe(200);
    expect(spending.body).toMatchObject({ scopeType: "global_provider", scopeKey: `${tag}-provider`, limitMicros: 25_000_000, userId: null });

    const rateCard = await request(app).post("/api/compute/nexus/owner/provider-rate-cards").set(auth(adminId, "SUPER_ADMIN")).send({
      providerId: `${tag}-provider`,
      profileKey: "standard_business_operations",
      rateCardVersion: `${tag}-rates-v1`,
      microsPerHour: 500_000,
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      source: "offline owner validation",
    });
    expect(rateCard.status).toBe(201);
    expect(rateCard.body).toMatchObject({ status: "unverified", microsPerHour: 500_000 });
    const malformedEvidenceRate = await request(app).post("/api/compute/nexus/owner/provider-rate-cards").set(auth(adminId, "SUPER_ADMIN")).send({
      providerId: `${tag}-provider`,
      profileKey: "standard_business_operations",
      rateCardVersion: `${tag}-rates-malformed-evidence`,
      microsPerHour: 500_000,
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      verificationEvidence: { note: "trust me" },
    });
    expect(malformedEvidenceRate.status).toBe(201);
    expect(malformedEvidenceRate.body.status).toBe("unverified");
    const structuredEvidenceRate = await request(app).post("/api/compute/nexus/owner/provider-rate-cards").set(auth(adminId, "SUPER_ADMIN")).send({
      providerId: `${tag}-provider`,
      profileKey: "standard_business_operations",
      rateCardVersion: `${tag}-rates-structured-evidence`,
      microsPerHour: 500_000,
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      verificationEvidence: {
        evidenceType: "provider_pricing_document",
        reference: "offline-test://provider-pricing-v1",
        capturedAt: new Date().toISOString(),
        evidenceSha256: "b".repeat(64),
        ownerReviewedByUserId: adminId,
      },
    });
    expect(structuredEvidenceRate.status).toBe(201);
    expect(structuredEvidenceRate.body.status).toBe("verified");
    expect(structuredEvidenceRate.body.metadata.verificationBasis).toBe("structured_owner_reviewed_provider_evidence");

    const profileConfig = await request(app).put("/api/compute/nexus/owner/profile-config").set(auth(adminId, "SUPER_ADMIN")).send({
      profileKey: "standard_business_operations",
      resourceOverrides: { cpuCount: 1, memoryMb: 1024, storageMb: 4096 },
      maxRuntimeSeconds: 3600,
      notes: "offline bounded owner configuration validation",
    });
    expect(profileConfig.status).toBe(200);
    expect(profileConfig.body).toMatchObject({ profileKey: "standard_business_operations", enabled: false, activationBlocked: true, maxRuntimeSeconds: 3600 });
    const enableAttempt = await request(app).put("/api/compute/nexus/owner/profile-config").set(auth(adminId, "SUPER_ADMIN")).send({ profileKey: "standard_business_operations", enabled: true });
    expect(enableAttempt.status).toBe(409);
    expect(enableAttempt.body.code).toBe("profile_activation_blocked");
    const catalog = await request(app).get("/api/compute/nexus/owner/profile-catalog").set(auth(adminId, "SUPER_ADMIN"));
    expect(catalog.status).toBe(200);
    const configuredProfile = catalog.body.profiles.find((row: any) => row.profileKey === "standard_business_operations");
    expect(configuredProfile.enabled).toBe(false);
    expect(configuredProfile.ownerConfiguration).toMatchObject({ maxRuntimeSeconds: 3600, activationBlocked: true });

    const omegaBudget = await request(app).post("/api/compute/nexus/owner/omega-compute-budget").set(auth(adminId, "SUPER_ADMIN")).send({
      targetUserId: customerId,
      budgetMicros: 2500000,
      reason: "offline explicit owner engineering budget authorization",
    });
    expect(omegaBudget.status).toBe(200);
    const duplicateOmegaBudget = await request(app).post("/api/compute/nexus/owner/omega-compute-budget").set(auth(adminId, "SUPER_ADMIN")).send({
      targetUserId: customerId,
      budgetMicros: 2500000,
      reason: "offline duplicate budget authorization",
    });
    expect(duplicateOmegaBudget.status).toBe(200);
    const deniedOmegaBudget = await request(app).post("/api/compute/nexus/owner/omega-compute-budget").set(auth(customerId)).send({ budgetMicros: 1 });
    expect(deniedOmegaBudget.status).toBe(403);
    const activation = await request(app).post("/api/compute/nexus/owner/profile-activation").set(auth(adminId, "SUPER_ADMIN")).send({ profileKey: "standard_business_operations" });
    expect(activation.status).toBe(409);
    expect(activation.body.code).toBe("profile_activation_blocked");

    await db.insert(auditTrailEntriesTable).values({
      ownerUserId: customerId,
      recordTable: "compute_sessions",
      recordId: session.id,
      action: "update",
      sourceEngine: "nexus_compute_security",
      actorType: "user",
      actorUserId: adminId,
      changes: {},
      metadata: { apiKey: "audit-raw-secret", nested: { credentialValue: "audit-credential-secret" } },
    });
    await insertSecurityAudit({
      ownerUserId: customerId,
      recordTable: "compute_sessions",
      recordId: session.id,
      action: "update",
      actorUserId: adminId,
      metadata: { operation: "offline_audit_redaction_probe", nested: { accessToken: "raw-token-value" }, note: "failure sk-abcdefghijklmnopqrstuvwxyz" },
    });
    const storedProbe = await db.select().from(auditTrailEntriesTable)
      .where(eq(auditTrailEntriesTable.recordId, session.id))
      .limit(30);
    const storedProbeSerialized = JSON.stringify(storedProbe.map((row) => row.metadata));
    expect(storedProbeSerialized).toContain("offline_audit_redaction_probe");
    expect(storedProbeSerialized).not.toContain("raw-token-value");
    expect(storedProbeSerialized).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");

    const audit = await request(app).get("/api/compute/nexus/owner/audit-review").set(auth(adminId, "SUPER_ADMIN"));
    expect(audit.status).toBe(200);
    expect(audit.body.credentialValuesIncluded).toBe(false);
    expect(JSON.stringify(audit.body.securityAudit)).toContain("owner_authorize_omega_compute_budget");
    expect(JSON.stringify(audit.body.securityAudit)).toContain("owner_emergency_shutdown_compute_session");
    expect(JSON.stringify(audit.body.securityAudit)).toContain("owner_suspend_compute_session_unverified");
    expect(JSON.stringify(audit.body.securityAudit)).not.toContain("audit-raw-secret");
    expect(JSON.stringify(audit.body.securityAudit)).not.toContain("audit-credential-secret");
    expect(JSON.stringify(audit.body.securityAudit)).toContain("[redacted]");
  });

  it("exposes complete page-by-page frontend integration contracts without claiming live streaming or changing frontend pages", async () => {
    const userId = await makeUser();
    const workloadBody = {
      workloadType: "research",
      objective: "evaluate an offline compute necessity decision",
      estimatedRuntimeSeconds: 30,
      idempotencyKey: nextId("frontend-optimization-workload"),
    };
    const workload = await request(app).post("/api/compute/nexus/optimization/workloads").set(auth(userId)).send(workloadBody);
    expect(workload.status).toBe(201);
    expect(workload.body.deduplicated).toBe(false);
    const duplicateWorkload = await request(app).post("/api/compute/nexus/optimization/workloads").set(auth(userId)).send(workloadBody);
    expect(duplicateWorkload.status).toBe(200);
    expect(duplicateWorkload.body.deduplicated).toBe(true);
    const secretWorkload = await request(app).post("/api/compute/nexus/optimization/workloads").set(auth(userId)).send({ ...workloadBody, idempotencyKey: nextId("frontend-secret-workload"), payload: { accessToken: "raw-token-value" } });
    expect(secretWorkload.status).toBe(400);
    expect(secretWorkload.body.code).toBe("raw_secret_not_allowed");
    const secretObjectiveWorkload = await request(app).post("/api/compute/nexus/optimization/workloads").set(auth(userId)).send({
      workloadType: "research",
      objective: "research objective sk-abcdefghijklmnopqrstuvwxyz",
      idempotencyKey: nextId("secret-workload-objective"),
      estimatedRuntimeSeconds: 60,
    });
    expect(secretObjectiveWorkload.status).toBe(400);
    expect(secretObjectiveWorkload.body.code).toBe("raw_secret_not_allowed");
    const analytics = await request(app).get("/api/compute/nexus/optimization/analytics").set(auth(userId));
    expect(analytics.status).toBe(200);
    expect(analytics.body.decisionCount).toBeGreaterThanOrEqual(1);
    const cache = await request(app).post("/api/compute/nexus/optimization/cache").set(auth(userId)).send({
      profileKey: "lightweight_research",
      cacheKey: nextId("dependency-cache"),
      artifactReference: "artifact://nexus-offline-test",
      sha256: "a".repeat(64),
    });
    expect(cache.status).toBe(201);
    const secretCache = await request(app).post("/api/compute/nexus/optimization/cache").set(auth(userId)).send({
      profileKey: "lightweight_research",
      cacheKey: nextId("dependency-cache-secret"),
      artifactReference: "artifact://sk-abcdefghijklmnopqrstuvwxyz",
    });
    expect(secretCache.status).toBe(400);
    const embeddedCredentialCache = await request(app).post("/api/compute/nexus/optimization/cache").set(auth(userId)).send({
      profileKey: "lightweight_research",
      cacheKey: nextId("dependency-cache-embedded-credential"),
      artifactReference: "https://user:password@example.com/artifact.tgz",
    });
    expect(embeddedCredentialCache.status).toBe(400);

    const response = await request(app).get("/api/compute/nexus/frontend-integration").set(auth(userId));
    expect(response.status).toBe(200);
    expect(response.body.frontendModificationPerformed).toBe(true);
    expect(response.body.comprehensiveCapabilityInventory.source).toContain("phase43-capability-map");
    const pages = response.body.pages;
    expect(Object.keys(pages).sort()).toEqual([
      "ash_computer_center",
      "business_operating_system",
      "business_workspaces",
      "connection_hub",
      "credits_billing_center",
      "next_generation_builder",
      "owner_command_center",
      "permissions_center",
      "unreal_ash_visualization",
    ].sort());
    for (const page of Object.values(pages) as Array<Record<string, unknown>>) {
      expect(Array.isArray(page.requiredEndpoints)).toBe(true);
      expect((page.requiredEndpoints as unknown[]).length).toBeGreaterThan(0);
      expect(Array.isArray(page.permissions)).toBe(true);
      expect(page.responseSchemas).toBeTruthy();
      expect(Array.isArray(page.operationalBehavior)).toBe(true);
    }
    expect(pages.business_operating_system.requiredEndpoints).toContain("GET /api/adapt/autonomy-metrics");
    expect(pages.owner_command_center.requiredEndpoints).toContain("GET /api/compute/nexus/owner/overview");
    expect(pages.ash_computer_center.requiredEndpoints).toContain("POST /api/compute/nexus/recovery/checkpoints");
    expect(pages.ash_computer_center.requiredEndpoints).toContain("POST /api/compute/sessions/:sessionId/credential-grants");
    expect(pages.ash_computer_center.requiredEndpoints).toContain("POST /api/compute/credential-grants/:grantId/execute-command");
    expect(pages.ash_computer_center.responseSchemas.credentialGrant).toContain("never returned");
    expect(response.body.eventContracts.computeSessionChanged.websocketOperational).toBe(false);
    for (const contract of Object.values(response.body.eventContracts) as Array<Record<string, unknown>>) expect(String(contract.pollingEndpoint)).toMatch(/^GET \/api\//);
    expect(response.body.visualization.states).toHaveLength(12);
    expect(response.body.visualization.fabricatedProgressForbidden).toBe(true);

    const page = await request(app).get("/api/compute/nexus/frontend-integration/pages/owner_command_center").set(auth(userId));
    expect(page.status).toBe(200);
    expect(page.body.page.responseSchemas.overview).toContain("no private screen/file/credential");
    const missing = await request(app).get("/api/compute/nexus/frontend-integration/pages/not_a_page").set(auth(userId));
    expect(missing.status).toBe(404);
  });
});
