// ASH missions: long-running goals ASH works on in the background, one step
// per run, persisted so they survive restarts. The runner lives in runner.ts.
import { db, ashMissionsTable, clientWorkspacesTable, pendingApprovalsTable, userCredentialsTable, type AshMission, type MissionLogEntry, type PendingApproval } from "@workspace/db";
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { resolveBusinessContext } from "../business-context";
import { canResumeLaunch, launchInput, verifyLaunchConnection } from "../launch";
import { businessConnectorScope } from "../connector-actions";
import { getConnector } from "../connectors/registry";
import { encrypt } from "../crypto";

const MAX_LOG = 200;
export const MAX_GOAL_CHARS = 2000;

export const logEntry = (kind: MissionLogEntry["kind"], message: string): MissionLogEntry => ({
  at: new Date().toISOString(),
  kind,
  message: message.slice(0, 2000),
});

export const withLog = (log: MissionLogEntry[] | null | undefined, ...entries: MissionLogEntry[]) =>
  [...(log ?? []), ...entries].slice(-MAX_LOG);

/** Retry inputs belong to the worker, not the mission API or dashboard. */
export function missionView(mission: AshMission) {
  const wait = mission.steps.find(step => step.status === "pending")?.connectionWait;
  return {
    ...mission,
    connectionProvider: mission.status === "waiting_connection" && wait ? launchInput(wait.input).connectorId : undefined,
    steps: mission.steps.map(({ connectionWait: _connectionWait, ...step }) => ({
      ...step,
      actions: step.actions?.map(({ input: _input, ...action }) => action),
    })),
  };
}

export async function createMission(userId: number, input: { goal: string; businessId?: number | null }):
  Promise<{ mission: AshMission } | { error: string }> {
  const goal = input.goal.trim().slice(0, MAX_GOAL_CHARS);
  if (goal.length < 3) return { error: "Describe the goal" };
  const businessId = input.businessId ?? null;
  const businessContext = businessId == null ? null : await resolveBusinessContext({ userId, businessId });
  if (businessId != null && !businessContext) return { error: "Business not found" };
  const [mission] = await db.insert(ashMissionsTable).values({
    userId,
    businessId,
    goal,
    status: "planning",
    log: [logEntry("status", businessContext ? `Mission created in business context ${businessContext.businessId}` : "Mission created")],
  }).returning();
  return { mission: mission! };
}

/** The newest missions plus every one that still has controls (not completed or cancelled). */
export async function listMissions(userId: number, limit = 50, businessId?: number) {
  const scope = businessId == null ? undefined : eq(ashMissionsTable.businessId, businessId);
  const [recent, open] = await Promise.all([
    db.select().from(ashMissionsTable).where(and(eq(ashMissionsTable.userId, userId), scope)).orderBy(desc(ashMissionsTable.createdAt)).limit(limit),
    db.select().from(ashMissionsTable).where(and(eq(ashMissionsTable.userId, userId), scope, notInArray(ashMissionsTable.status, ["completed", "cancelled"]))),
  ]);
  const seen = new Set(recent.map((m) => m.id));
  return [...recent, ...open.filter((m) => !seen.has(m.id))].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export async function getMission(userId: number, id: number) {
  const [m] = await db.select().from(ashMissionsTable)
    .where(and(eq(ashMissionsTable.id, id), eq(ashMissionsTable.userId, userId)));
  return m ?? null;
}

export type OwnerMissionAction = "pause" | "resume" | "cancel";

const FROM: Record<OwnerMissionAction, string[]> = {
  pause: ["planning", "running", "waiting_approval", "waiting_connection", "waiting_owner"],
  resume: ["paused", "waiting_owner", "failed"],
  cancel: ["planning", "running", "waiting_approval", "waiting_connection", "waiting_owner", "paused", "failed"],
};

/** Update only the provider this mission is waiting for, in its execution scope. */
export async function saveMissionCredentials(userId: number, id: number, credentials: Record<string, string>) {
  return db.transaction(async tx => {
    const [mission] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, id), eq(ashMissionsTable.userId, userId))).for("update");
    if (!mission) return { error: "Not found", status: 404 };
    const wait = mission.steps.find(step => step.status === "pending")?.connectionWait;
    if (mission.status !== "waiting_connection" || !wait || (wait.input.businessId ?? null) !== mission.businessId) {
      return { error: "This mission is no longer waiting for a connection.", status: 409 };
    }
    const input = launchInput(wait.input);
    const connector = canResumeLaunch(input) ? getConnector(input.connectorId, credentials) : undefined;
    const keys = connector?.requiredCredentials;
    if (!keys?.length || Object.keys(credentials).length !== keys.length || !keys.every(key => credentials[key])) {
      return { error: "Provide all required credentials for the requested provider.", status: 400 };
    }
    const scope = await businessConnectorScope(userId, mission.businessId, tx);
    if (!scope?.businessActive) return { error: "The business connection scope is no longer available.", status: 409 };
    if (scope.workspaceId != null) {
      const [workspace] = await tx.select({ id: clientWorkspacesTable.id }).from(clientWorkspacesTable)
        .where(and(eq(clientWorkspacesTable.id, scope.workspaceId), eq(clientWorkspacesTable.agencyUserId, userId)));
      if (!workspace) return { error: "The client workspace is no longer available.", status: 409 };
    }
    // Serialize saves from two missions attached to the same system or account.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ash_mission_connection'), ${userId}::int)`);
    const now = new Date();
    for (const key of keys) {
      const values = { encryptedValue: encrypt(credentials[key]!), status: "connected", connectedAt: now, lastSyncAt: null, expiresAt: null, updatedAt: now };
      const updated = await tx.update(userCredentialsTable).set(values).where(and(eq(userCredentialsTable.userId, userId),
        eq(userCredentialsTable.credentialKey, key),
        scope.workspaceId == null ? isNull(userCredentialsTable.clientWorkspaceId) : eq(userCredentialsTable.clientWorkspaceId, scope.workspaceId),
        scope.systemInstanceId == null ? isNull(userCredentialsTable.systemInstanceId) : eq(userCredentialsTable.systemInstanceId, scope.systemInstanceId),
      )).returning({ id: userCredentialsTable.id });
      if (!updated.length) await tx.insert(userCredentialsTable).values({ ...values, userId,
        credentialKey: key, clientWorkspaceId: scope.workspaceId, systemInstanceId: scope.systemInstanceId });
    }
    await tx.update(ashMissionsTable).set({ updatedAt: now }).where(eq(ashMissionsTable.id, mission.id));
    return { saved: true };
  });
}

export async function verifyMissionConnection(userId: number, id: number): Promise<{ mission: AshMission } | { error: string; status: number }> {
  const mission = await getMission(userId, id);
  if (!mission) return { error: "Not found", status: 404 };
  const index = mission.steps.findIndex(s => s.status === "pending");
  const wait = mission.steps[index]?.connectionWait;
  if (mission.status !== "waiting_connection" || !wait || (wait.input.businessId ?? null) !== mission.businessId) {
    return { error: "This mission is no longer waiting for this connection.", status: 409 };
  }
  const verified = await verifyLaunchConnection(userId, launchInput(wait.input));
  if (!verified.fingerprint) return { error: verified.error ?? "Connection verification failed.", status: 422 };
  // The provider call is outside the transaction. A pause, cancellation or change
  // in the pending action during the test invalidates the result.
  const [row] = await db.update(ashMissionsTable).set({
    status: "running", waitingFor: null, nextRunAt: new Date(), updatedAt: new Date(),
    steps: mission.steps.map((step, i) => i === index ? { ...step, connectionWait: { ...wait, fingerprint: verified.fingerprint } } : step),
    log: withLog(mission.log, logEntry("status", "Connection verified. The saved action is queued to resume.")),
  }).where(and(eq(ashMissionsTable.id, id), eq(ashMissionsTable.userId, userId),
    eq(ashMissionsTable.status, "waiting_connection"), eq(ashMissionsTable.updatedAt, mission.updatedAt),
    mission.businessId === null ? sql`${ashMissionsTable.businessId} is null` : eq(ashMissionsTable.businessId, mission.businessId),
  )).returning();
  return row ? { mission: row } : { error: "The mission changed during the test. Refresh the mission.", status: 409 };
}

export async function ownerMissionAction(userId: number, id: number, action: OwnerMissionAction,
  note?: string, confirmRequestedAt?: string, completesStep = false):
  Promise<{ mission: AshMission } | { error: string; status: number }> {
  // Same row lock as onApprovalResolved, so a decision landing mid-resume is never missed.
  return db.transaction(async (tx) => {
    const [m] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, id), eq(ashMissionsTable.userId, userId))).for("update");
    if (!m) return { error: "Not found", status: 404 };
    if (!FROM[action].includes(m.status)) return { error: `Can't ${action} a ${m.status.replace("_", " ")} mission`, status: 409 };
    const entries = [logEntry("owner", `Owner ${action === "pause" ? "paused" : action === "resume" ? "resumed" : "cancelled"} the mission`)];
    if (note?.trim()) entries.push(logEntry("owner", `Owner note: ${note.trim().slice(0, 1000)}`));
    const patch: Partial<AshMission> = { log: withLog(m.log, ...entries), updatedAt: new Date() };
    if (action === "pause") Object.assign(patch, { status: "paused" });
    if (action === "cancel") Object.assign(patch, { status: "cancelled", completedAt: new Date(), waitingFor: null });
    if (action === "resume") {
      if (m.steps.some(s => s.actions?.some(a => a.status === "started"))) {
        return { error: "Reconcile the uncertain action before resuming this mission.", status: 409 };
      }
      const ownerStep = m.steps.find(step => step.status === "pending");
      if (ownerStep?.ownerAction && !ownerStep.ownerAction.confirmation) {
        if (confirmRequestedAt !== ownerStep.ownerAction.requestedAt || !note?.trim()) {
          return { error: "Confirm completion of the current owner request before resuming.", status: 409 };
        }
        ownerStep.ownerAction.confirmation = { note: note.trim().slice(0, 1000), at: new Date().toISOString(), completesStep };
        patch.steps = m.steps;
      } else if (confirmRequestedAt != null) {
        return { error: "The owner request changed. Refresh the mission before resuming.", status: 409 };
      }
      // Actions still waiting in the inbox keep the mission waiting; the step must not run again without the owner's decision.
      const pending = await tx.select({ id: pendingApprovalsTable.id }).from(pendingApprovalsTable)
        .where(and(eq(pendingApprovalsTable.userId, userId), eq(pendingApprovalsTable.status, "pending"), missionApproval(id)))
        .orderBy(asc(pendingApprovalsTable.id));
      Object.assign(patch, {
        ...(pending.length
          ? { status: "waiting_approval", approvalId: pending[0]!.id,
            waitingFor: pending.length > 1 ? `${pending.length} actions waiting in your Approvals inbox` : "Your approval in the Approvals inbox" }
          : { status: m.steps.length ? "running" : "planning", waitingFor: null, approvalId: null }),
        // Keep any lease: a step still running from before the pause must finish before another claim.
        failureCount: 0, nextRunAt: new Date(),
        maxStepRuns: m.stepRuns >= m.maxStepRuns ? m.maxStepRuns + 20 : m.maxStepRuns,
      });
    }
    const [row] = await tx.update(ashMissionsTable).set(patch)
      .where(and(eq(ashMissionsTable.id, id), inArray(ashMissionsTable.status, FROM[action]))).returning();
    if (!row) return { error: "Mission changed, try again", status: 409 };
    if (action === "cancel") {
      await tx.update(pendingApprovalsTable).set({ status: "rejected", resolvedAt: new Date() })
        .where(and(eq(pendingApprovalsTable.userId, userId), eq(pendingApprovalsTable.status, "pending"), missionApproval(id)));
    }
    return { mission: row };
  });
}

const missionApproval = (missionId: number) => sql`${pendingApprovalsTable.payload}->>'missionId' = ${String(missionId)}`;

/** Records the owner's decision on an approval a mission raised, and resumes the mission if it was waiting on it. */
export async function onApprovalResolved(approval: PendingApproval, approved: boolean, detail?: string): Promise<void> {
  const missionId = Number((approval.payload as Record<string, unknown> | null)?.["missionId"]);
  if (!Number.isInteger(missionId)) return;
  // Row lock: approvals resolved together each add their note to the latest steps instead of overwriting one another.
  await db.transaction(async (tx) => {
    const [m] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, approval.userId))).for("update");
    if (!m) return;
    const message = approved
      ? `Owner approved "${approval.title}"${detail ? ` — ${detail.slice(0, 300)}` : ""}`
      : `Owner rejected "${approval.title}". Find another way or skip it.`;
    const note = approved
      ? `Already done (owner approved, do not repeat): ${approval.title}`
      : `Owner rejected, do not retry: ${approval.title}`;
    const idx = m.steps.findIndex((s) => s.status === "pending");
    const proof = (approval.payload as Record<string, unknown> | null)?.connectionFingerprint;
    const abandoned = !approved && typeof proof === "string" && m.steps[idx]?.connectionWait?.fingerprint === proof;
    const steps = idx < 0 ? m.steps : m.steps.map((s, i) => i === idx ? {
      ...s, notes: [...(s.notes ?? []), note].slice(-20), ...(abandoned ? { connectionWait: undefined } : {}),
    } : s);
    // One step can queue several actions; keep waiting until all of them are decided.
    const [next] = await tx.select({ id: pendingApprovalsTable.id }).from(pendingApprovalsTable)
      .where(and(eq(pendingApprovalsTable.userId, approval.userId), eq(pendingApprovalsTable.status, "pending"),
        ne(pendingApprovalsTable.id, approval.id), missionApproval(m.id)))
      .orderBy(asc(pendingApprovalsTable.id)).limit(1);
    const base = { log: withLog(m.log, logEntry("approval", message)), steps, updatedAt: new Date() };
    if (m.status !== "waiting_approval") {
      await tx.update(ashMissionsTable).set(base).where(eq(ashMissionsTable.id, m.id));
      return;
    }
    await tx.update(ashMissionsTable).set(next
      ? { ...base, approvalId: next.id }
      : { ...base, status: "running", approvalId: null, waitingFor: null, nextRunAt: new Date() })
      .where(and(eq(ashMissionsTable.id, m.id), eq(ashMissionsTable.status, "waiting_approval")));
  });
}
