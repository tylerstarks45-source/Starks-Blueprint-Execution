import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  db,
  omegaCircuitBreakers,
  omegaCommunicationEvents,
  omegaCommunicationRequests,
  omegaPermissionRequests,
  omegaServiceIdentities,
  omegaWorkforceAgents,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceReviews,
  omegaWorkforceTasks,
  openrouterUsageTable,
  runtimeJobsTable,
} from "@workspace/db";
import { OMEGA_DEPARTMENTS, omegaCatalogMetadata } from "./catalog";
import {
  cancelOmegaTask,
  createOmegaTask,
  getOmegaCosts,
  getOmegaTelemetry,
  getOmegaTask,
  initializeOmegaWorkforce,
  listOmegaAgents,
  listOmegaTasks,
  retryOmegaTask,
  setOmegaAgentStatus,
  setOmegaWorkforceStatus,
} from "./index";
import { pauseJob, resumeJob } from "../runtime/jobs";
import { commFail, expireTimedOutCommunicationRequests, listCommunicationRequests, objectValue, payloadHash } from "./communication-shared";
import { getOmegaCommunicationEvents, getOmegaCommunications } from "./communication";

function limit(value: unknown, fallback = 100, max = 250): number {
  if (value == null) return fallback;
  if (!Number.isInteger(value) || Number(value) < 1) commFail(400, "limit must be a positive integer");
  return Math.min(Number(value), max);
}

async function policy(userId: number) {
  await initializeOmegaWorkforce(userId);
  const [row] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).limit(1);
  if (!row) commFail(404, "OMEGA workforce policy not found");
  return row;
}

async function allWorkforceRows(userId: number) {
  await initializeOmegaWorkforce(userId);
  const [policyRow, agents, tasks, reviews] = await Promise.all([
    policy(userId),
    db.select().from(omegaWorkforceAgents).where(eq(omegaWorkforceAgents.userId, userId)).orderBy(asc(omegaWorkforceAgents.id)),
    db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.userId, userId)).orderBy(desc(omegaWorkforceTasks.createdAt)),
    db.select().from(omegaWorkforceReviews).where(eq(omegaWorkforceReviews.userId, userId)).orderBy(desc(omegaWorkforceReviews.createdAt)),
  ]);
  return { policy: policyRow, agents, tasks, reviews };
}

function taskStatusCounts(tasks: Array<typeof omegaWorkforceTasks.$inferSelect>) {
  const counts: Record<string, number> = {};
  for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1;
  return counts;
}

function activeAgentIds(tasks: Array<typeof omegaWorkforceTasks.$inferSelect>) {
  return new Set(tasks.filter((task) => ["active", "leased"].includes(task.status)).map((task) => task.agentDbId).filter((id): id is number => id != null));
}

export async function getOmegaOwnerOverview(userId: number) {
  const { policy: policyRow, agents, tasks, reviews } = await allWorkforceRows(userId);
  await expireTimedOutCommunicationRequests(userId);
  const [communicationStatusRows, permissionStatusRows, identities, breakers] = await Promise.all([
    db.select({ status: omegaCommunicationRequests.status, count: sql<number>`count(*)::int` }).from(omegaCommunicationRequests).where(eq(omegaCommunicationRequests.userId, userId)).groupBy(omegaCommunicationRequests.status),
    db.select({ status: omegaPermissionRequests.status, count: sql<number>`count(*)::int` }).from(omegaPermissionRequests).where(eq(omegaPermissionRequests.userId, userId)).groupBy(omegaPermissionRequests.status),
    db.select().from(omegaServiceIdentities).where(eq(omegaServiceIdentities.userId, userId)),
    db.select().from(omegaCircuitBreakers).where(eq(omegaCircuitBreakers.userId, userId)),
  ]);
  const communicationCounts = Object.fromEntries(communicationStatusRows.map((row) => [row.status, Number(row.count)]));
  const permissionCounts = Object.fromEntries(permissionStatusRows.map((row) => [row.status, Number(row.count)]));
  const activeIds = activeAgentIds(tasks);
  return {
    contractVersion: "omega-owner-control/v1",
    workforceStatus: policyRow.status,
    catalog: { departments: OMEGA_DEPARTMENTS.length, roles: OMEGA_DEPARTMENTS.reduce((sum, dept) => sum + dept.roles.length, 0) },
    agents: { total: agents.length, active: agents.filter((row) => row.status === "active").length, working: activeIds.size, idle: agents.filter((row) => row.status === "active" && !activeIds.has(row.id)).length, paused: agents.filter((row) => row.status === "paused").length, disabled: agents.filter((row) => row.status === "disabled").length },
    tasks: { total: tasks.length, byStatus: taskStatusCounts(tasks), current: tasks.filter((row) => ["queued", "retrying", "active", "leased", "paused"].includes(row.status)).length },
    reviews: { total: reviews.length, approved: reviews.filter((row) => row.decision === "approved").length, averageScore: reviews.length ? reviews.reduce((sum, row) => sum + (row.score ?? 0), 0) / reviews.length : null },
    communications: { total: Object.values(communicationCounts).reduce((sum, count) => sum + Number(count), 0), byStatus: communicationCounts, serviceIdentities: identities.length, circuitBreakers: breakers },
    approvals: { pending: Number(permissionCounts.pending ?? 0), total: Object.values(permissionCounts).reduce((sum, count) => sum + Number(count), 0) },
    budgets: { totalBudgetCents: policyRow.totalBudgetCents, spentCents: policyRow.spentCents, reservedCents: policyRow.reservedCents },
    ownerControl: { departmentControls: objectValue(policyRow.metadata).departmentControls ?? {}, emergencyStopAvailable: true },
  };
}

export async function getOmegaAgentDirectory(userId: number, input: { limit?: number } = {}) {
  const { agents, tasks } = await allWorkforceRows(userId);
  const activeIds = activeAgentIds(tasks);
  return { agents: agents.slice(0, limit(input.limit, 200, 250)).map((agent) => ({ ...agent, activityState: activeIds.has(agent.id) ? "working" : agent.status === "active" ? "idle" : agent.status })) };
}

export async function getOmegaDepartments(userId: number) {
  const { policy: policyRow, agents, tasks } = await allWorkforceRows(userId);
  const controls = objectValue(objectValue(policyRow.metadata).departmentControls);
  return { departments: OMEGA_DEPARTMENTS.map((dept) => ({
    ...dept,
    control: objectValue(controls[dept.key]).status ? objectValue(controls[dept.key]) : { status: "active" },
    agents: agents.filter((row) => row.departmentKey === dept.key).length,
    activeAgents: agents.filter((row) => row.departmentKey === dept.key && row.status === "active").length,
    tasks: tasks.filter((row) => row.departmentKey === dept.key).length,
    completedTasks: tasks.filter((row) => row.departmentKey === dept.key && row.status === "completed").length,
    failedTasks: tasks.filter((row) => row.departmentKey === dept.key && ["failed", "escalated"].includes(row.status)).length,
  })) };
}

export async function getOmegaAgentsByActivity(userId: number, activity: "active" | "idle", input: { limit?: number } = {}) {
  const directory = await getOmegaAgentDirectory(userId, input);
  return { agents: directory.agents.filter((agent) => activity === "active" ? agent.activityState === "working" : agent.activityState === "idle") };
}

export async function getOmegaCurrentTasks(userId: number, input: { limit?: number } = {}) {
  await initializeOmegaWorkforce(userId);
  const tasks = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.status, ["queued", "retrying", "active", "leased", "paused"]))).orderBy(asc(omegaWorkforceTasks.priority), desc(omegaWorkforceTasks.createdAt)).limit(limit(input.limit, 100, 250));
  return { tasks };
}

export async function getOmegaCurrentActivity(userId: number, input: { limit?: number } = {}) {
  const { tasks } = await allWorkforceRows(userId);
  const current = tasks.filter((task) => ["active", "leased"].includes(task.status)).slice(0, limit(input.limit));
  const activity = [];
  for (const task of current) activity.push(await getOmegaTask(userId, task.taskId));
  return { activity };
}

export async function getOmegaQueues(userId: number, input: { limit?: number } = {}) {
  await initializeOmegaWorkforce(userId);
  const [jobs, statusRows] = await Promise.all([
    db.select().from(runtimeJobsTable).where(and(eq(runtimeJobsTable.userId, userId), eq(runtimeJobsTable.jobType, "omega_agent_task"))).orderBy(asc(runtimeJobsTable.priority), asc(runtimeJobsTable.runAfter)).limit(limit(input.limit, 100, 250)),
    db.select({ status: runtimeJobsTable.status, count: sql<number>`count(*)::int` }).from(runtimeJobsTable).where(and(eq(runtimeJobsTable.userId, userId), eq(runtimeJobsTable.jobType, "omega_agent_task"))).groupBy(runtimeJobsTable.status),
  ]);
  const byStatus = Object.fromEntries(statusRows.map((row) => [row.status, Number(row.count)]));
  return { queueType: "omega_agent_task", byStatus, total: Object.values(byStatus).reduce((sum, count) => sum + Number(count), 0), jobs };
}

export async function getOmegaWorkByStatus(userId: number, workStatus: "completed" | "failed", input: { limit?: number } = {}) {
  const statuses = workStatus === "completed" ? ["completed"] : ["failed", "escalated"];
  const tasks = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.status, statuses))).orderBy(desc(omegaWorkforceTasks.updatedAt)).limit(limit(input.limit));
  return { tasks };
}

export async function getOmegaEngineeringProgress(userId: number) {
  const { tasks, reviews } = await allWorkforceRows(userId);
  const engineeringDepartments = ["software-architecture", "backend-engineering", "frontend-engineering", "database-data-engineering", "ai-agent-engineering", "integration-engineering", "security-engineering", "quality-assurance", "infrastructure-devops", "documentation-governance"];
  const rows = engineeringDepartments.map((departmentKey) => {
    const deptTasks = tasks.filter((task) => task.departmentKey === departmentKey);
    return { departmentKey, total: deptTasks.length, completed: deptTasks.filter((task) => task.status === "completed").length, active: deptTasks.filter((task) => ["queued", "retrying", "active", "leased", "paused"].includes(task.status)).length, failed: deptTasks.filter((task) => ["failed", "escalated"].includes(task.status)).length, averageQuality: deptTasks.length ? deptTasks.reduce((sum, task) => sum + (task.qualityScore ?? 0), 0) / deptTasks.length : null };
  });
  return { engineeringProgress: rows, recentReviews: reviews.filter((review) => engineeringDepartments.some((dept) => tasks.find((task) => task.id === review.subjectTaskDbId)?.departmentKey === dept)).slice(0, 50) };
}

export async function getOmegaRepositoryActivity(userId: number, input: { limit?: number } = {}) {
  const { agents, tasks } = await allWorkforceRows(userId);
  const events = await db.select().from(omegaWorkforceEvents).where(eq(omegaWorkforceEvents.userId, userId)).orderBy(desc(omegaWorkforceEvents.createdAt)).limit(limit(input.limit));
  return {
    repositoryActivity: {
      protectedMerge: false,
      productionDeploy: false,
      actualRepositoryMutation: false,
      sandboxArtifactOrProposalTasks: tasks.filter((task) => task.roleKey.includes("implementation-specialist")).length,
      scopedWriteAgents: agents.filter((agent) => objectValue(agent.repositoryPermissions).mode === "scoped_write").length,
      readOnlyAgents: agents.filter((agent) => objectValue(agent.repositoryPermissions).mode === "read").length,
      forbiddenScopes: ["protected_branches", "production_infrastructure", "secrets", "customer_data"],
    },
    auditEvents: events,
  };
}

export async function getOmegaQualityScores(userId: number, input: { limit?: number } = {}) {
  const { agents, tasks, reviews } = await allWorkforceRows(userId);
  return {
    agents: agents.map((agent) => ({ agentId: agent.agentId, roleKey: agent.roleKey, departmentKey: agent.departmentKey, qualityEvaluation: agent.qualityEvaluation, tasksCompleted: agent.tasksCompleted, tasksFailed: agent.tasksFailed })),
    tasks: tasks.filter((task) => task.qualityScore != null).slice(0, limit(input.limit)).map((task) => ({ taskId: task.taskId, qualityScore: task.qualityScore, reviewDecision: task.reviewDecision, departmentKey: task.departmentKey })),
    reviews: reviews.slice(0, limit(input.limit)),
  };
}

export async function getOmegaModelUsage(userId: number, input: { limit?: number } = {}) {
  const rows = await db.select().from(openrouterUsageTable).where(eq(openrouterUsageTable.userId, userId)).orderBy(desc(openrouterUsageTable.createdAt));
  const usage = rows.filter((row) => row.capability === "omega_workforce_task" || row.omegaDepartment != null).slice(0, limit(input.limit));
  return { usage, totals: { requests: usage.length, totalTokens: usage.reduce((sum, row) => sum + row.totalTokens, 0), actualCost: usage.reduce((sum, row) => sum + Number(row.actualCost ?? 0), 0), estimatedCost: usage.reduce((sum, row) => sum + Number(row.estimatedCost ?? 0), 0) }, inferenceGateway: "OpenRouter only" };
}

export async function getOmegaBudgets(userId: number) {
  const costs = await getOmegaCosts(userId);
  return { policy: costs.policy, totals: costs.totals, byDepartment: costs.byDepartment, budgetEnforcement: { atomicReservation: true, exactCentAttribution: true, noExternalBilling: true } };
}

export async function getOmegaSecurityFindings(userId: number, input: { limit?: number } = {}) {
  const communications = await listCommunicationRequests(userId, { requestType: "report_security", limit: limit(input.limit) });
  const { tasks } = await allWorkforceRows(userId);
  const artifactFindings = tasks.map((task) => {
    const inspection = objectValue(objectValue(objectValue(task.result).analysis).artifactInspection);
    const secretLikeLines = Array.isArray(inspection.secretLikeLines) ? inspection.secretLikeLines : [];
    const defectLines = Array.isArray(inspection.defectLines) ? inspection.defectLines : [];
    return secretLikeLines.length || defectLines.length ? { taskId: task.taskId, secretLikeLineCount: secretLikeLines.length, defectCount: defectLines.length, severity: secretLikeLines.length ? "warning" : "info" } : null;
  }).filter(Boolean);
  return { securityReports: communications.requests, artifactFindings, boundaries: { credentialBypass: false, providerBypass: false, protectedMerge: false, productionDeploy: false } };
}

export async function getOmegaApprovals(userId: number, input: { status?: string; limit?: number } = {}) {
  await db.update(omegaPermissionRequests).set({ status: "expired", updatedAt: new Date() }).where(and(eq(omegaPermissionRequests.userId, userId), eq(omegaPermissionRequests.status, "pending"), lt(omegaPermissionRequests.expiresAt, new Date())));
  const predicates = [eq(omegaPermissionRequests.userId, userId)];
  if (input.status) predicates.push(eq(omegaPermissionRequests.status, input.status));
  const approvals = await db.select().from(omegaPermissionRequests).where(and(...predicates)).orderBy(desc(omegaPermissionRequests.createdAt)).limit(limit(input.limit));
  return { approvals };
}

export async function decideOmegaPermission(userId: number, permissionRequestId: string, input: { decision: string; reason?: string; idempotencyKey: string }) {
  if (!["approved", "denied"].includes(input.decision)) commFail(400, "decision must be approved or denied");
  const [row] = await db.select().from(omegaPermissionRequests).where(and(eq(omegaPermissionRequests.userId, userId), eq(omegaPermissionRequests.permissionRequestId, permissionRequestId))).limit(1);
  if (!row) commFail(404, "OMEGA permission request not found");
  if (row.status !== "pending") return { duplicate: true, permissionRequest: row };
  if (row.expiresAt && row.expiresAt < new Date()) {
    const expired = await db.update(omegaPermissionRequests).set({ status: "expired", updatedAt: new Date() }).where(eq(omegaPermissionRequests.id, row.id)).returning();
    return { duplicate: false, expired: true, permissionRequest: expired[0] ?? row };
  }
  const updated = await db.update(omegaPermissionRequests).set({ status: input.decision, decision: input.decision, decisionReason: input.reason?.slice(0, 1000) ?? null, decidedAt: new Date(), updatedAt: new Date() }).where(and(eq(omegaPermissionRequests.id, row.id), eq(omegaPermissionRequests.status, "pending"))).returning();
  if (!updated.length) {
    const [current] = await db.select().from(omegaPermissionRequests).where(eq(omegaPermissionRequests.id, row.id)).limit(1);
    return { duplicate: true, permissionRequest: current ?? row };
  }
  const permissionRequest = updated[0];
  const decisionPayload = { permissionRequestId, decision: input.decision, idempotencyKey: input.idempotencyKey, absoluteBoundariesRemainEnforced: true };
  await db.insert(omegaCommunicationEvents).values({
    eventId: `omgevent-owner-${randomUUID()}`,
    userId,
    taskDbId: row.taskDbId,
    agentDbId: row.agentDbId,
    serviceKey: "owner",
    eventType: "owner.permission_decision",
    severity: input.decision === "denied" ? "warning" : "info",
    message: `Owner ${input.decision} OMEGA permission request`,
    payload: decisionPayload,
    payloadHash: payloadHash(decisionPayload),
  });
  return { duplicate: false, permissionRequest, note: "Owner approval records authorization evidence only; protected merge, production deployment, destructive actions and credential/provider bypasses remain forbidden." };
}

export async function assignOmegaOwnerTask(userId: number, input: Parameters<typeof createOmegaTask>[1]) {
  return createOmegaTask(userId, input);
}

export async function cancelOmegaOwnerTask(userId: number, taskId: string, input: { reason?: string; idempotencyKey: string }) {
  return cancelOmegaTask(userId, taskId, input);
}

export async function retryOmegaOwnerTask(userId: number, taskId: string, input: { idempotencyKey: string; acknowledgeUncertainty?: boolean }) {
  return retryOmegaTask(userId, taskId, input);
}

export async function setOmegaDepartmentControl(userId: number, departmentKey: string, input: { status: string; reason?: string }) {
  if (!OMEGA_DEPARTMENTS.some((dept) => dept.key === departmentKey)) commFail(404, "OMEGA department not found");
  if (!["active", "paused", "disabled"].includes(input.status)) commFail(400, "status must be active, paused or disabled");
  const row = await policy(userId);
  const control = { status: input.status, reason: input.reason ?? null, at: new Date().toISOString() };
  const controlPath = `{departmentControls,${departmentKey}}`;
  const updated = await db.update(omegaWorkforcePolicies).set({
    metadata: sql`jsonb_set(jsonb_set(coalesce(metadata, '{}'::jsonb), '{departmentControls}'::text[], coalesce(metadata->'departmentControls', '{}'::jsonb), true), ${controlPath}::text[], ${JSON.stringify(control)}::jsonb, true)`,
    updatedAt: new Date(),
  }).where(eq(omegaWorkforcePolicies.id, row.id)).returning();
  await db.insert(omegaWorkforceEvents).values({ userId, eventType: "owner.department_control", payload: { departmentKey, status: input.status, reason: input.reason ?? null } });
  return { policy: updated[0] ?? row, departmentKey, control };
}

export async function controlOmegaOwnerAgent(userId: number, agentId: string, input: { status: string; reason?: string }) {
  return setOmegaAgentStatus(userId, agentId, input);
}

export async function pauseOmegaOwnerWorkforce(userId: number, input: { reason?: string }) {
  const paused = await setOmegaWorkforceStatus(userId, { status: "paused", reason: input.reason });
  const now = new Date();
  const pausableTasks = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.status, ["queued", "retrying"])));
  const runtimeJobIds = pausableTasks.map((task) => task.runtimeJobId).filter((row): row is string => Boolean(row));
  for (const runtimeJobId of runtimeJobIds) await pauseJob(runtimeJobId);
  for (const task of pausableTasks) {
    const pauseMetadata = { ownerPaused: true, ownerPausedFromStatus: task.status, ownerPauseReason: input.reason ?? null, ownerPausedAt: now.toISOString() };
    await db.update(omegaWorkforceTasks).set({ status: "paused", metadata: sql`coalesce(metadata, '{}'::jsonb) || ${JSON.stringify(pauseMetadata)}::jsonb`, updatedAt: now }).where(and(eq(omegaWorkforceTasks.id, task.id), inArray(omegaWorkforceTasks.status, ["queued", "retrying"])));
  }
  await db.insert(omegaWorkforceEvents).values({ userId, eventType: "owner.workforce_pause_tasks", payload: { pausedTasks: pausableTasks.length, activeTasksContinueGracefully: true, reason: input.reason ?? null } });
  return { ...paused, pausedTasks: pausableTasks.length, activeTasksContinueGracefully: true };
}

export async function resumeOmegaOwnerWorkforce(userId: number, input: { reason?: string }) {
  const resumed = await setOmegaWorkforceStatus(userId, { status: "active", reason: input.reason });
  const now = new Date();
  const pausedTasks = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.status, "paused")));
  const resumable = pausedTasks.filter((task) => objectValue(task.metadata).ownerPaused === true);
  const runtimeJobIds = resumable.map((task) => task.runtimeJobId).filter((row): row is string => Boolean(row));
  for (const task of resumable) {
    const restoreStatus = objectValue(task.metadata).ownerPausedFromStatus === "retrying" ? "retrying" : "queued";
    await db.update(omegaWorkforceTasks).set({ status: restoreStatus, metadata: sql`coalesce(metadata, '{}'::jsonb) - 'ownerPaused' - 'ownerPausedFromStatus' - 'ownerPauseReason' - 'ownerPausedAt'`, updatedAt: now }).where(and(eq(omegaWorkforceTasks.id, task.id), eq(omegaWorkforceTasks.status, "paused")));
  }
  for (const runtimeJobId of runtimeJobIds) await resumeJob(runtimeJobId);
  await db.insert(omegaWorkforceEvents).values({ userId, eventType: "owner.workforce_resume_tasks", payload: { resumedTasks: resumable.length, reason: input.reason ?? null } });
  return { ...resumed, resumedTasks: resumable.length };
}

export async function emergencyStopOmegaOwnerWorkforce(userId: number, input: { reason?: string; idempotencyKey: string }) {
  const stopped = await setOmegaWorkforceStatus(userId, { status: "disabled", reason: input.reason ?? "Owner emergency stop" });
  const tasks = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.status, ["queued", "retrying", "active", "leased", "paused"])));
  const results = [];
  for (const task of tasks) {
    results.push(await cancelOmegaTask(userId, task.taskId, { reason: input.reason ?? "Owner emergency stop", idempotencyKey: `${input.idempotencyKey}:${task.taskId}` }));
  }
  await db.insert(omegaWorkforceEvents).values({ userId, eventType: "owner.emergency_stop", payload: { reason: input.reason ?? null, affectedTasks: tasks.length, idempotencyKey: input.idempotencyKey, coreAshIndependent: true } });
  return { emergencyStopped: true, policy: stopped.policy, affectedTasks: results.length, tasks: results.map((row) => row.task), coreAshIndependent: true, note: "Emergency stop cancels current OMEGA work and disables new work; it does not affect core ASH or SGG availability." };
}

export async function getOmegaAuditHistory(userId: number, input: { limit?: number } = {}) {
  const rowLimit = limit(input.limit);
  const [workforceEvents, communicationEvents] = await Promise.all([
    db.select().from(omegaWorkforceEvents).where(eq(omegaWorkforceEvents.userId, userId)).orderBy(desc(omegaWorkforceEvents.createdAt)).limit(rowLimit),
    db.select().from(omegaCommunicationEvents).where(eq(omegaCommunicationEvents.userId, userId)).orderBy(desc(omegaCommunicationEvents.createdAt)).limit(rowLimit),
  ]);
  return { workforceEvents, communicationEvents };
}

export async function getOmegaOwnerTelemetry(userId: number) {
  return getOmegaTelemetry(userId);
}

export { getOmegaCosts as getOmegaOwnerCosts, getOmegaCommunications as getOmegaOwnerCommunications, getOmegaCommunicationEvents as getOmegaOwnerCommunicationEvents };
export { listOmegaAgents as listOmegaOwnerAgents, listOmegaTasks as listOmegaOwnerTasks };
export { omegaCatalogMetadata as getOmegaOwnerCatalog };
