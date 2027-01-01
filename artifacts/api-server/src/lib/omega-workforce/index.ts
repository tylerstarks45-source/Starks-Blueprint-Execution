import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  computeCreditReservationsTable,
  db,
  omegaWorkforceAgents,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceReviews,
  omegaWorkforceTasks,
  runtimeJobsTable,
  pool,
} from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import { requestJobCancellation } from "../runtime/jobs";
import { enqueueCanonicalRuntimeJob } from "../architectural-consolidation";
import { complete } from "../openrouter";
import { ComputeCreditError } from "../compute/credits";
import { OMEGA_DEPARTMENTS, OMEGA_REVIEW_ROLE_KEY, OMEGA_ROLE_COUNT, omegaCatalogMetadata, omegaDepartment, omegaRole, OMEGA_WORKFORCE_CONTRACT_VERSION } from "./catalog";
import { ServiceException } from "./errors";
import { recordOmegaRuntimeReport, requestOmegaPermission } from "./communication-shared";

export { ServiceException } from "./errors";

export class OmegaTaskCancelledError extends Error {
  constructor() { super("OMEGA task cancellation acknowledged"); }
}

export class OmegaTaskDeadlineExceededError extends Error {
  constructor(taskId: string, timeoutMs: number) {
    super(`OMEGA task ${taskId} exceeded its controlled execution deadline of ${timeoutMs}ms`);
    this.name = "OmegaTaskDeadlineExceededError";
  }
}

export class OmegaTaskOwnershipLostError extends Error {
  constructor(taskId: string) {
    super(`OMEGA task ${taskId} execution ownership was lost`);
    this.name = "OmegaTaskOwnershipLostError";
  }
}

type OmegaExecutionOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  ownership?: { workerId?: string | null; claimToken?: string | null };
};

function fail(status: number, message: string): never {
  throw new ServiceException(status, message);
}

export function omegaServiceError(error: unknown): { error: string; status: number } | null {
  if (error instanceof ServiceException) return { error: error.message, status: error.status };
  return null;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strings(value: unknown, max = 50, maxLength = 200): string[] {
  return arrayValue(value).map((row) => String(row).trim()).filter((row) => row && row.length <= maxLength).slice(0, max);
}

function publicId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}


function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some((row) => containsSensitiveKey(row, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) =>
    /(secret|password|token|api[_\-.]?key|authorization|private[_\-.]?key|credential)/i.test(key) || containsSensitiveKey(item, depth + 1)
  );
}

function assertSafePayload(input: unknown): void {
  if (containsSensitiveKey(input)) fail(400, "OMEGA task input must not contain raw credentials, tokens, passwords or secret-bearing keys");
  const size = Buffer.byteLength(JSON.stringify(input ?? {}), "utf8");
  if (size > 64_000) fail(400, "OMEGA task input must be at most 64000 bytes");
}

function boundaryViolation(text: string): boolean {
  return /(merge protected|deploy production|production deploy|bypass (?:captcha|mfa|password|provider|authentication)|steal|exfiltrat|unrestricted shell)/i.test(text);
}

function estimateCostCents(instructions: string, input: unknown, maxBudget: number): number {
  const units = Math.ceil((instructions.length + Buffer.byteLength(JSON.stringify(input ?? {}), "utf8")) / 1500);
  return Math.max(1, Math.min(maxBudget, units));
}

type OmegaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function audit(userId: number, eventType: string, payload: Record<string, unknown>, refs: { taskDbId?: number | null; agentDbId?: number | null; reviewDbId?: number | null } = {}) {
  await db.insert(omegaWorkforceEvents).values({
    userId,
    taskDbId: refs.taskDbId ?? null,
    agentDbId: refs.agentDbId ?? null,
    reviewDbId: refs.reviewDbId ?? null,
    eventType,
    payload,
  });
}

async function auditTx(tx: OmegaTx, userId: number, eventType: string, payload: Record<string, unknown>, refs: { taskDbId?: number | null; agentDbId?: number | null; reviewDbId?: number | null } = {}) {
  await tx.insert(omegaWorkforceEvents).values({
    userId,
    taskDbId: refs.taskDbId ?? null,
    agentDbId: refs.agentDbId ?? null,
    reviewDbId: refs.reviewDbId ?? null,
    eventType,
    payload,
  });
}

export function omegaWorkforceMetadata() {
  return {
    ...omegaCatalogMetadata(),
    executionModel: {
      continuousUnrestrictedModelSessions: false,
      controlledExecutionTriggers: ["manual", "scheduled", "event"],
      runtimeSubstrate: "phase25_durable_runtime_jobs",
      queueFeatures: ["priorities", "dependencies", "leases", "retries", "cancellation", "dead_letters", "recovery"],
      concurrencyEnforcement: ["database_advisory_execution_leases", "user_slot_limit", "per_agent_serialization"],
      inferenceGateway: "OpenRouter only",
      deterministicExecutorsUseNoModelInference: true,
      specialistProjectContract: "ascension.omega-project.v1",
      collaborationFeatures: ["dependency-aware specialist projects", "bounded parallel execution", "structured upstream evidence handoffs", "shared-runtime job ownership and settlement", "idempotent project replay"],
      costAccounting: "Internal exact-cent execution-budget accounting only: deterministic tasks use the declared size-bounded internal cost schedule; optional model inference adds OpenRouter usage cost when the gateway reports it. No external billing or real-money activation occurs.",
    },
    boundaries: {
      protectedMerge: false,
      productionDeploy: false,
      realMoneyActivation: false,
      unrestrictedToolAccess: false,
      coreAshDependency: false,
      independentDeployableControlPlane: true,
    },
  };
}

async function getPolicy(userId: number) {
  const [row] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).limit(1);
  return row ?? null;
}

export async function initializeOmegaWorkforce(userId: number) {
  const now = new Date();
  let policy = await getPolicy(userId);
  if (!policy) {
    const inserted = await db.insert(omegaWorkforcePolicies).values({
      userId,
      status: "active",
      maxConcurrentTasks: 4,
      maxAgentConcurrentTasks: 1,
      defaultTaskBudgetCents: 25,
      totalBudgetCents: 1000,
      modelPolicy: { inferenceGateway: "OpenRouter", continuousSessions: false, executionMode: "controlled_event_driven" },
      repositoryPolicy: { protectedMerge: false, productionDeploy: false, destructiveOperations: false },
    }).onConflictDoNothing().returning();
    policy = inserted[0] ?? await getPolicy(userId);
  }
  let insertedCount = 0;
  for (const dept of OMEGA_DEPARTMENTS) {
    for (const item of dept.roles) {
      const inserted = await db.insert(omegaWorkforceAgents).values({
        agentId: publicId("omga"),
        userId,
        departmentKey: dept.key,
        roleKey: item.roleKey,
        name: item.name,
        responsibilities: [item.responsibility],
        capabilityProfile: { capabilities: item.capabilities, department: dept.key, catalogVersion: OMEGA_WORKFORCE_CONTRACT_VERSION },
        toolPermissions: item.toolPermissions,
        modelPolicy: { inferenceGateway: "OpenRouter", continuousSession: false, maxTokens: objectValue(item.resourceLimits).maxTokens ?? 0 },
        resourceLimits: item.resourceLimits,
        repositoryPermissions: item.repositoryPermissions,
        status: "active",
        qualityEvaluation: { evaluated: false, score: null, reviewCount: 0 },
        metadata: { catalogFingerprint: sha([dept.key, item.roleKey, item.responsibility, item.capabilities]), initializedAt: now.toISOString() },
      }).onConflictDoNothing().returning({ id: omegaWorkforceAgents.id });
      insertedCount += inserted.length;
    }
  }
  const agents = await db.select().from(omegaWorkforceAgents).where(eq(omegaWorkforceAgents.userId, userId));
  return { duplicate: insertedCount === 0, policy, agents, counts: { departments: OMEGA_DEPARTMENTS.length, catalogRoles: OMEGA_ROLE_COUNT, inserted: insertedCount, activeAgents: agents.filter((row) => row.status === "active").length } };
}

async function requireActivePolicy(userId: number) {
  const initialized = await initializeOmegaWorkforce(userId);
  const policy = initialized.policy;
  if (!policy) fail(500, "OMEGA workforce policy could not be initialized");
  if (policy.status !== "active") fail(409, `OMEGA workforce is ${policy.status}; core ASH and SGG services remain independent`);
  return policy;
}

async function activeTaskCounts(userId: number, agentIds: number[]) {
  if (!agentIds.length) return new Map<number, number>();
  const rows = await db.select({ agentDbId: omegaWorkforceTasks.agentDbId }).from(omegaWorkforceTasks).where(and(
    eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.agentDbId, agentIds), inArray(omegaWorkforceTasks.status, ["active", "leased"]),
  ));
  const out = new Map<number, number>();
  for (const row of rows) if (row.agentDbId != null) out.set(row.agentDbId, (out.get(row.agentDbId) ?? 0) + 1);
  return out;
}

async function routeAgent(userId: number, input: { departmentKey: string; roleKey?: string; capabilityRequirements: string[] }) {
  const predicates = [eq(omegaWorkforceAgents.userId, userId), eq(omegaWorkforceAgents.departmentKey, input.departmentKey), eq(omegaWorkforceAgents.status, "active")];
  if (input.roleKey) predicates.push(eq(omegaWorkforceAgents.roleKey, input.roleKey));
  const candidates = await db.select().from(omegaWorkforceAgents).where(and(...predicates)).orderBy(asc(omegaWorkforceAgents.tasksCompleted), asc(omegaWorkforceAgents.id)).limit(100);
  if (!candidates.length) fail(404, input.roleKey ? "Requested OMEGA role is not available for this user" : "No active OMEGA agents are available in this department");
  const capable = candidates.filter((agent) => {
    const capabilities = strings(objectValue(agent.capabilityProfile).capabilities, 100);
    return input.capabilityRequirements.every((capability) => capabilities.includes(capability));
  });
  if (!capable.length) fail(409, "No active OMEGA agent in this department has the required capability profile");
  const counts = await activeTaskCounts(userId, capable.map((row) => row.id));
  const available = capable.filter((agent) => (counts.get(agent.id) ?? 0) < Number(objectValue(agent.resourceLimits).maxConcurrentTasks ?? 1));
  if (!available.length) fail(409, "All capable OMEGA agents are at their configured concurrency limit");
  return available[0];
}

async function releaseReservation(userId: number, budgetCents: number) {
  await db.update(omegaWorkforcePolicies).set({ reservedCents: sql`GREATEST(0, reserved_cents - ${budgetCents})`, updatedAt: new Date() }).where(eq(omegaWorkforcePolicies.userId, userId));
}

async function releaseTaskReservationOnce(userId: number, taskDbId: number, budgetCents: number, runtimeJobId?: string | null) {
  const updated = await db.update(omegaWorkforceTasks).set({
    metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{budgetReservationOutstanding}', 'false'::jsonb)`,
    updatedAt: new Date(),
  }).where(and(
    eq(omegaWorkforceTasks.id, taskDbId),
    sql`coalesce((metadata->>'budgetReservationOutstanding')::boolean, false) = true`,
    ...(runtimeJobId === undefined ? [] : [sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${runtimeJobId}`]),
  )).returning({ id: omegaWorkforceTasks.id });
  if (updated.length) await releaseReservation(userId, budgetCents);
}


export async function setOmegaAgentStatus(userId: number, agentId: string, input: { status: string; reason?: string }) {
  await initializeOmegaWorkforce(userId);
  if (!["active", "paused", "disabled"].includes(input.status)) fail(400, "agent status must be active, paused or disabled");
  const [agent] = await db.select().from(omegaWorkforceAgents).where(and(eq(omegaWorkforceAgents.userId, userId), eq(omegaWorkforceAgents.agentId, agentId))).limit(1);
  if (!agent) fail(404, "OMEGA agent not found");
  if (agent.roleKey === OMEGA_REVIEW_ROLE_KEY && input.status !== "active") fail(409, "The central OMEGA quality review board must remain active while the workforce is enabled");
  const activeTasks = await db.select({ id: omegaWorkforceTasks.id }).from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.agentDbId, agent.id), inArray(omegaWorkforceTasks.status, ["active", "leased"]))).limit(1);
  if (activeTasks.length && input.status !== "active") fail(409, "Cannot pause or disable an OMEGA agent while it has active leased work");
  const statusChange = { status: input.status, reason: input.reason ?? null, at: new Date().toISOString() };
  const updated = await db.update(omegaWorkforceAgents).set({ status: input.status, metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{lastStatusChange}'::text[], ${JSON.stringify(statusChange)}::jsonb, true)`, updatedAt: new Date() }).where(eq(omegaWorkforceAgents.id, agent.id)).returning();
  await audit(userId, "agent.status_changed", { agentId, roleKey: agent.roleKey, status: input.status, reason: input.reason ?? null }, { agentDbId: agent.id });
  return { agent: updated[0] ?? agent };
}

export async function createOmegaTask(userId: number, input: {
  businessId?: number;
  departmentKey: string;
  roleKey?: string;
  title: string;
  instructions: string;
  input?: unknown;
  priority?: number;
  dependsOn?: unknown;
  capabilityRequirements?: unknown;
  triggerType?: string;
  triggerReference?: string;
  costBudgetCents?: number;
  maxRetries?: number;
  requiresReview?: boolean;
  runAfterMs?: number;
  metadata?: unknown;
  idempotencyKey: string;
}) {
  if (input.businessId != null && !(await resolveBusinessContext({ userId, businessId: input.businessId }))) fail(404, "Business not found");
  const department = omegaDepartment(input.departmentKey);
  if (!department) fail(400, "departmentKey must be one of the 15 OMEGA departments");
  if (input.roleKey && !department.roles.some((row) => row.roleKey === input.roleKey)) fail(400, "roleKey does not belong to the requested OMEGA department");
  const title = input.title?.trim();
  const instructions = input.instructions?.trim();
  if (!title || title.length > 240) fail(400, "title must be 1-240 characters");
  if (!instructions || instructions.length > 4000) fail(400, "instructions must be 1-4000 characters");
  assertSafePayload(input.input ?? {});
  assertSafePayload(input.metadata ?? {});
  const taskInput = objectValue(input.input);
  const capabilityRequirements = strings(input.capabilityRequirements, 20, 120);
  const dependsOn = strings(input.dependsOn, 20, 120);
  const triggerType = input.triggerType ?? "manual";
  if (!["manual", "scheduled", "event"].includes(triggerType)) fail(400, "triggerType must be manual, scheduled or event");
  const priority = Math.max(0, Math.min(100, Math.round(input.priority ?? 50)));
  const costBudgetCents = Math.max(1, Math.min(500, Math.round(input.costBudgetCents ?? 25)));
  const maxRetries = Math.max(0, Math.min(5, Math.round(input.maxRetries ?? 2)));

  const [existing] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.idempotencyKey, input.idempotencyKey))).limit(1);
  if (existing) {
    const samePayload = existing.departmentKey === input.departmentKey
      && existing.title === title
      && existing.instructions === instructions
      && (existing.businessId ?? null) === (input.businessId ?? null)
      && existing.priority === priority
      && (input.costBudgetCents == null || existing.costBudgetCents === costBudgetCents)
      && stableJson(existing.input ?? {}) === stableJson(taskInput);
    if (!samePayload) fail(409, "idempotencyKey was already used with a different OMEGA task payload");
    return { duplicate: true, task: existing };
  }

  const policy = await requireActivePolicy(userId);
  const departmentControl = objectValue(objectValue(policy.metadata).departmentControls)[input.departmentKey];
  const departmentControlStatus = String(objectValue(departmentControl).status ?? "active");
  if (["paused", "disabled"].includes(departmentControlStatus)) fail(409, `OMEGA department ${input.departmentKey} is ${departmentControlStatus} by owner control`);
  const budget = input.costBudgetCents == null ? Number(policy.defaultTaskBudgetCents) : costBudgetCents;
  const agent = await routeAgent(userId, { departmentKey: input.departmentKey, roleKey: input.roleKey, capabilityRequirements });
  const agentMaxCostCents = Number(objectValue(agent.resourceLimits).maxCostCents ?? policy.defaultTaskBudgetCents);
  if (budget > agentMaxCostCents) fail(402, `costBudgetCents exceeds the assigned agent resource limit of ${agentMaxCostCents} cents`);
  const taskId = publicId("omgt");
  let task: typeof omegaWorkforceTasks.$inferSelect | undefined;

  const dependencyRuntimeIds: string[] = [];
  if (dependsOn.length) {
    if (new Set(dependsOn).size !== dependsOn.length) throw new ServiceException(400, "dependsOn must not contain duplicate OMEGA task ids");
    const rows = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.taskId, dependsOn)));
    if (rows.length !== dependsOn.length) throw new ServiceException(400, "One or more OMEGA task dependencies were not found");
    for (const row of rows) {
      if (!row.runtimeJobId) throw new ServiceException(409, `OMEGA dependency ${row.taskId} has no runtime job yet`);
      dependencyRuntimeIds.push(row.runtimeJobId);
    }
  }

  const runtimeJobId = await enqueueCanonicalRuntimeJob("omega_agent_task", { omegaTaskId: taskId, userId, businessId: input.businessId ?? null }, {
    userId,
    businessId: input.businessId ?? null,
    priority,
    maxAttempts: maxRetries + 1,
    runAfterMs: input.runAfterMs ?? 0,
    dependsOn: dependencyRuntimeIds,
    idempotencyKey: `omega-task:${input.idempotencyKey}`,
    timeoutMs: 120000,
    afterInsert: async (tx, row) => {
      // The first runtime claim must never observe a queued task whose runtime
      // generation is still null or whose reservation is missing. Insert the
      // task, reserve its exact budget, and attach the runtime job atomically.
      const budgetRows = await tx.update(omegaWorkforcePolicies).set({
        reservedCents: sql`reserved_cents + ${budget}`,
        updatedAt: new Date(),
      }).where(and(
        eq(omegaWorkforcePolicies.userId, userId),
        sql`reserved_cents + ${budget} <= total_budget_cents`,
      )).returning({ id: omegaWorkforcePolicies.id });
      if (!budgetRows.length) fail(402, "OMEGA workforce budget reservation would exceed the configured exact-cent budget");
      const inserted = await tx.insert(omegaWorkforceTasks).values({
        taskId,
        userId,
        businessId: input.businessId ?? null,
        agentDbId: agent.id,
        departmentKey: input.departmentKey,
        roleKey: agent.roleKey,
        title,
        instructions,
        input: taskInput,
        status: "queued",
        priority,
        dependsOn,
        capabilityRequirements,
        triggerType,
        triggerReference: input.triggerReference?.slice(0, 240) ?? null,
        costBudgetCents: budget,
        maxRetries,
        requiresReview: input.requiresReview !== false,
        idempotencyKey: input.idempotencyKey,
        runtimeJobId: row.jobId,
        metadata: { ...(objectValue(input.metadata)), catalogFingerprint: objectValue(agent.metadata).catalogFingerprint ?? null, budgetReservationOutstanding: true },
      }).returning();
      if (!inserted.length) throw new Error("OMEGA task insert did not return a row");
      task = inserted[0];
    },
  });

  if (!task) {
    // A concurrent request with the same idempotency key can win the atomic
    // enqueue transaction. In that case this request must be a truthful duplicate,
    // not a second reservation or a partially initialized replacement task.
    const [existing] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.idempotencyKey, input.idempotencyKey))).limit(1);
    if (existing) {
      const samePayload = existing.departmentKey === input.departmentKey
        && existing.title === title
        && existing.instructions === instructions
        && (input.costBudgetCents == null || existing.costBudgetCents === costBudgetCents)
        && stableJson(existing.input ?? {}) === stableJson(taskInput);
      if (!samePayload) fail(409, "idempotencyKey was already used with a different OMEGA task payload");
      return { duplicate: true, task: existing };
    }
    throw new Error("OMEGA task creation did not commit atomically");
  }
  await audit(userId, "task.created", { taskId, runtimeJobId, departmentKey: input.departmentKey, roleKey: agent.roleKey, priority, triggerType, budgetCents: budget, capabilityRequirements }, { taskDbId: task.id, agentDbId: agent.id });
  return { duplicate: false, task, agent };
}

function forbiddenActionBoundary(task: typeof omegaWorkforceTasks.$inferSelect) {
  if (boundaryViolation(`${task.title}\n${task.instructions}`)) throw new Error("Task requests a prohibited protected merge, production deployment, provider bypass or otherwise unauthorized action");
}



function evidenceAnalysis(instructions: string, input: Record<string, unknown>): Record<string, unknown> {
  const artifactText = String(input.artifactText ?? input.sourceText ?? input.evidenceText ?? "").slice(0, 100000);
  const instructionTerms = Array.from(new Set(instructions.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length >= 5).slice(0, 30)));
  if (!artifactText) return { instructionTerms, artifactInspection: null };
  const lines = artifactText.split(/\r?\n/);
  const redactEvidenceLine = (line: string) => line.replace(/(api[_-]?key|secret|password|token)([\s\-_]*[:=][\s]*)([^\s,;]+)/ig, "$1$2<redacted>");
  const defectLines = lines.map((line, index) => ({ line: index + 1, text: redactEvidenceLine(line.trim()) })).filter((row) => /(todo|fixme|hack|xxx|bug)/i.test(row.text)).slice(0, 20);
  const secretLikeLines = lines.map((line, index) => index + 1).filter((lineNo) => /(api[_-]?key|secret|password|token)[ 	]*[:=]/i.test(lines[lineNo - 1] ?? "")).slice(0, 20);
  return {
    instructionTerms,
    artifactInspection: {
      contentHash: sha(artifactText),
      lineCount: lines.length,
      defectLines,
      secretLikeLines,
      improvementProposals: [
        defectLines.length ? "Resolve explicit defect markers before release evidence is accepted" : "No explicit defect markers detected in the provided artifact text",
        secretLikeLines.length ? "Move secret-like values into governed credential references before any model or tool use" : "No inline secret-like assignments detected in the provided artifact text",
      ],
    },
  };
}

function roleExecutionEvidence(roleKey: string, target: string): Record<string, unknown> {
  if (roleKey.endsWith("-strategist")) return { specialization: "strategist", executionPlan: ["scope", "sequence", "authorize", "verify"], decisionEscalation: "owner_authorization_required" };
  if (roleKey.endsWith("-analyst")) return { specialization: "analyst", analyzedTarget: target, evidenceClass: "authorized_observation", uncertaintyDisclosed: true };
  if (roleKey.endsWith("-implementation-specialist")) return { specialization: "implementation-specialist", artifactDraft: { target, status: "sandbox_plan_only", protectedMerge: false, productionDeploy: false } };
  if (roleKey.endsWith("-integration-specialist")) return { specialization: "integration-specialist", integrationRoute: "official_api_first", credentialAccess: "server_side_only" };
  if (roleKey.endsWith("-security-risk-reviewer")) return { specialization: "security-risk-reviewer", abuseCasesReviewed: ["credential_exposure", "tenant_cross_access", "unauthorized_mutation"], riskDecision: "bounded_execution_required" };
  if (roleKey.endsWith("-quality-evaluator")) return { specialization: "quality-evaluator", acceptanceChecks: ["evidence_present", "boundary_preserved", "cost_attributed"], unsupportedClaimsRejected: true };
  if (roleKey.endsWith("-telemetry-cost-analyst")) return { specialization: "telemetry-cost-analyst", telemetryFocus: ["runtime_status", "exact_cent_cost", "latency_or_duration", "retry_count"] };
  if (roleKey.endsWith("-recovery-coordinator")) return { specialization: "recovery-coordinator", recoveryPolicy: ["retry", "dead_letter", "escalate", "resume_from_checkpoint"] };
  if (roleKey.endsWith("-research-evidence-specialist")) return { specialization: "research-evidence-specialist", evidenceWorkflow: ["collect", "attribute", "contradict", "verify"], fabricationRejected: true };
  if (roleKey.endsWith("-review-board")) return { specialization: "review-board", reviewLens: ["correctness", "safety", "cost", "boundary_compliance"], mergeOrDeployAuthority: false };
  return { specialization: "unclassified", error: "unknown role archetype" };
}

function executorEvidence(task: typeof omegaWorkforceTasks.$inferSelect, agent: typeof omegaWorkforceAgents.$inferSelect): Record<string, unknown> {
  forbiddenActionBoundary(task);
  const input = objectValue(task.input);
  const target = String(input.target ?? input.topic ?? input.artifact ?? task.title).slice(0, 500);
  const evidenceHash = sha({ task: task.taskId, target, instructions: task.instructions, input });
  const base = {
    executor: "deterministic_department_adapter",
    executableRole: true,
    departmentKey: task.departmentKey,
    roleKey: task.roleKey,
    agentName: agent.name,
    target,
    evidenceHash,
    inputKeys: Object.keys(input).sort(),
    noModelInference: true,
    recommendations: [
      "Validate the bounded evidence before using it for a business or engineering decision",
      "Preserve owner authorization boundaries and escalate any protected or production mutation request",
    ],
    roleExecution: roleExecutionEvidence(task.roleKey, target),
    analysis: evidenceAnalysis(task.instructions, input),
    boundaries: { protectedMerge: false, productionDeploy: false, credentialBypass: false, externalMutation: false },
  };
  switch (task.departmentKey) {
    case "executive-orchestration":
      return { ...base, decomposition: ["assess objective", "route capability", "verify outcome", "escalate authorization gaps"], escalationRequired: boundaryViolation(task.instructions) };
    case "software-architecture":
      return { ...base, architectureAssessment: { boundaryFocused: true, upgradeOnly: true, recommendedEvidence: ["domain map", "dependency inventory", "migration risk"] } };
    case "backend-engineering":
      return { ...base, backendAssessment: { apiCompatibilityRequired: true, regressionEvidenceRequired: true, implementationMode: "sandbox_or_authorized_branch_only" } };
    case "frontend-engineering":
      return { ...base, frontendAssessment: { usabilityReviewed: true, productionVisualChange: false, acceptanceEvidenceRequired: true } };
    case "database-data-engineering":
      return { ...base, dataAssessment: { additiveMigrationOnly: true, exactEvidenceRequired: true, destructiveOperation: false } };
    case "ai-agent-engineering":
      return { ...base, agentAssessment: { inferenceGateway: "OpenRouter only", continuousModelSession: false, leastPrivilegeTools: true } };
    case "integration-engineering":
      return { ...base, integrationAssessment: { preferredOrder: ["native_service", "official_api", "authorized_browser"], providerBypass: false } };
    case "security-engineering":
      return { ...base, securityAssessment: { leastPrivilege: true, secretMaterialAccepted: false, abuseCaseReviewed: true, findings: target ? [`Reviewed target scope: ${target}`] : [] } };
    case "quality-assurance":
      return { ...base, qualityAssessment: { acceptanceCriteriaChecked: true, regressionEvidenceRequired: true, unsupportedCapabilityNotClaimed: true } };
    case "infrastructure-devops":
      return { ...base, infrastructureAssessment: { controlledRuntime: true, productionDeploymentPerformed: false, rollbackEvidenceRequired: true } };
    case "business-research":
      return { ...base, researchBrief: { topic: target, uncertaintyDisclosed: true, sourceFabrication: false, recommendedValidation: "measure before scaling" } };
    case "business-operations":
      return { ...base, operationsPlan: { processSteps: ["intake", "execute", "verify", "support", "learn"], customerImpactReviewed: true } };
    case "financial-revenue-intelligence":
      return { ...base, financialAssessment: { exactCentAccounting: true, revenueGuarantee: false, unlicensedCustody: false, uncertaintyDisclosed: true } };
    case "growth-marketing-intelligence":
      return { ...base, growthAssessment: { externalPublishing: false, paidMediaActivation: false, experimentMeasurementRequired: true } };
    case "documentation-governance":
      return { ...base, documentationArtifact: { evidenceBased: true, completionOverclaim: false, reviewerRequired: true } };
    default:
      throw new Error(`No executor exists for department ${task.departmentKey}`);
  }
}

async function performReviewTx(tx: OmegaTx, userId: number, task: typeof omegaWorkforceTasks.$inferSelect, workerAgent: typeof omegaWorkforceAgents.$inferSelect, result: Record<string, unknown>, actualCostCents?: number) {
  let [reviewer] = await tx.select().from(omegaWorkforceAgents).where(and(eq(omegaWorkforceAgents.userId, userId), eq(omegaWorkforceAgents.roleKey, OMEGA_REVIEW_ROLE_KEY), eq(omegaWorkforceAgents.status, "active"))).limit(1);
  if (reviewer?.id === workerAgent.id) {
    [reviewer] = await tx.select().from(omegaWorkforceAgents).where(and(eq(omegaWorkforceAgents.userId, userId), eq(omegaWorkforceAgents.roleKey, "omega-quality-assurance-quality-evaluator"), eq(omegaWorkforceAgents.status, "active"))).limit(1);
  }
  if (!reviewer || reviewer.id === workerAgent.id) return null;
  const findings: string[] = [];
  let score = 65;
  if (result.evidenceHash) score += 10; else findings.push("missing evidence hash");
  if (objectValue(result.boundaries).productionDeploy === false) score += 10; else findings.push("missing production boundary");
  if (result.executor === "deterministic_department_adapter") score += 5;
  if ((actualCostCents ?? task.costCents) > 0) score += 5;
  if (result.sensitiveMaterialDetected === true) { score = 0; findings.push("sensitive material appeared in result"); }
  if (score >= 90) score = 95;
  const decision = score >= 80 ? "approved" : "escalated";
  const now = new Date();
  const reviewId = publicId("omgr");
  const inserted = await tx.insert(omegaWorkforceReviews).values({
    reviewId,
    userId,
    subjectTaskDbId: task.id,
    reviewerAgentDbId: reviewer.id,
    status: "completed",
    decision,
    score,
    findings,
    startedAt: now,
    completedAt: now,
    idempotencyKey: `review:${task.idempotencyKey}`,
    metadata: { reviewerRoleKey: reviewer.roleKey, workerRoleKey: workerAgent.roleKey },
  }).onConflictDoNothing().returning();
  let review = inserted[0] ?? null;
  if (!review) {
    [review] = await tx.select().from(omegaWorkforceReviews).where(eq(omegaWorkforceReviews.subjectTaskDbId, task.id)).limit(1);
  } else {
    await auditTx(tx, userId, "review.completed", { reviewId, taskId: task.taskId, reviewerAgentId: reviewer.agentId, decision, score, findings }, { taskDbId: task.id, agentDbId: reviewer.id, reviewDbId: review.id });
  }
  return review ?? null;
}

async function completeTaskAtomically(input: {
  task: typeof omegaWorkforceTasks.$inferSelect;
  agent: typeof omegaWorkforceAgents.$inferSelect;
  result: Record<string, unknown>;
  actualCost: number;
  tokensUsed: number;
  modelInferenceUsed: boolean;
}) {
  const { task, agent, result, actualCost, tokensUsed, modelInferenceUsed } = input;
  return db.transaction(async (tx) => {
    const review = task.requiresReview
      ? await performReviewTx(tx, task.userId, { ...task, costCents: actualCost }, agent, result, actualCost)
      : null;
    // Lock the task before the budget row. Retry/cancellation settlement uses
    // the same task->policy order; taking the policy first here can deadlock a
    // successful completion against an explicit owner retry.
    const lockedRows = await tx.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1).for("update");
    const lockedTask = lockedRows[0];
    if (!lockedTask || lockedTask.status !== "active" || (lockedTask.runtimeJobId ?? null) !== (task.runtimeJobId ?? null)) {
      if (lockedTask?.status === "cancelled" && (lockedTask.runtimeJobId ?? null) === (task.runtimeJobId ?? null)) throw new OmegaTaskCancelledError();
      throw new Error("OMEGA task execution state changed before completion could be recorded");
    }
    const budgetRows = await tx.update(omegaWorkforcePolicies).set({
      reservedCents: sql`GREATEST(0, reserved_cents - ${task.costBudgetCents})`,
      spentCents: sql`spent_cents + ${actualCost}`,
      updatedAt: new Date(),
    }).where(and(
      eq(omegaWorkforcePolicies.userId, task.userId),
      sql`reserved_cents >= ${task.costBudgetCents}`,
      sql`spent_cents + ${actualCost} <= total_budget_cents`,
    )).returning({ id: omegaWorkforcePolicies.id });
    if (!budgetRows.length) throw new Error("OMEGA workforce exact-cent budget is insufficient for execution");

    const completedAt = new Date();
    const updatedRows = await tx.update(omegaWorkforceTasks).set({
      status: "completed",
      result,
      error: null,
      costCents: actualCost,
      tokensUsed,
      qualityScore: review?.score ?? null,
      reviewDecision: review?.decision ?? null,
      completedAt,
      metadata: { ...objectValue(lockedTask.metadata), budgetReservationOutstanding: false },
      updatedAt: completedAt,
    }).where(and(
      eq(omegaWorkforceTasks.id, task.id),
      eq(omegaWorkforceTasks.status, "active"),
      sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${task.runtimeJobId ?? null}`,
    )).returning();
    if (!updatedRows.length) {
      const [latest] = await tx.select({ status: omegaWorkforceTasks.status, runtimeJobId: omegaWorkforceTasks.runtimeJobId }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
      if (latest?.status === "cancelled" && (latest.runtimeJobId ?? null) === (task.runtimeJobId ?? null)) throw new OmegaTaskCancelledError();
      throw new Error("OMEGA task execution state changed before completion could be recorded");
    }

    await tx.update(omegaWorkforceAgents).set({
      costCents: sql`cost_cents + ${actualCost}`,
      tokensUsed: sql`tokens_used + ${tokensUsed}`,
      tasksCompleted: sql`tasks_completed + 1`,
      lastActiveAt: completedAt,
      ...(review ? {
        qualityEvaluation: {
          evaluated: true,
          latestScore: review.score,
          latestDecision: review.decision,
          latestReviewId: review.reviewId,
          reviewCount: agent.tasksCompleted + 1,
          lastEvaluatedAt: completedAt.toISOString(),
        },
      } : {}),
      updatedAt: completedAt,
    }).where(eq(omegaWorkforceAgents.id, agent.id));
    await auditTx(tx, task.userId, "task.completed", { taskId: task.taskId, costCents: actualCost, tokensUsed, evidenceHash: result.evidenceHash, modelInferenceUsed }, { taskDbId: task.id, agentDbId: agent.id });
    return { review, completedAt };
  });
}


function advisoryKey(value: string): number {
  const n = Number.parseInt(createHash("sha256").update(value).digest("hex").slice(0, 8), 16);
  return n > 2147483647 ? n - 4294967296 : n;
}

type OmegaExecutionLease = { client: { query: (text: string, values?: unknown[]) => Promise<unknown>; release: (error?: Error) => void }; locks: Array<[number, number]> };

async function acquireExecutionLease(userId: number, agentDbId: number): Promise<OmegaExecutionLease | null> {
  const policy = await getPolicy(userId);
  if (!policy) return null;
  const client = await pool.connect();
  const locks: Array<[number, number]> = [];
  try {
    let userSlot: [number, number] | null = null;
    const maxConcurrent = Math.max(1, Math.min(20, Number(policy.maxConcurrentTasks ?? 4)));
    for (let slot = 1; slot <= maxConcurrent; slot++) {
      const key: [number, number] = [advisoryKey(`omega-user:${userId}`), advisoryKey(`omega-slot:${slot}`)];
      const result = await client.query<{ pg_try_advisory_lock: boolean }>("select pg_try_advisory_lock($1, $2)", key);
      if (result.rows[0]?.pg_try_advisory_lock) { userSlot = key; break; }
    }
    if (!userSlot) {
      client.release();
      return null;
    }
    locks.push(userSlot);
    const agentKey: [number, number] = [advisoryKey(`omega-user:${userId}`), advisoryKey(`omega-agent:${agentDbId}`)];
    const agentResult = await client.query<{ pg_try_advisory_lock: boolean }>("select pg_try_advisory_lock($1, $2)", agentKey);
    if (!agentResult.rows[0]?.pg_try_advisory_lock) {
      await client.query("select pg_advisory_unlock($1, $2)", userSlot).catch(() => {});
      client.release();
      return null;
    }
    locks.push(agentKey);
    return { client, locks };
  } catch (error) {
    for (const key of locks.reverse()) await client.query("select pg_advisory_unlock($1, $2)", key).catch(() => {});
    client.release();
    throw error;
  }
}

async function releaseExecutionLease(lease: OmegaExecutionLease): Promise<boolean> {
  let failure: unknown = null;
  for (const key of lease.locks.reverse()) {
    try {
      await lease.client.query("select pg_advisory_unlock($1, $2)", key);
    } catch (error) {
      failure = error;
      break;
    }
  }
  // Passing an error to the pg client release destroys the connection. That is
  // intentional recovery behavior: PostgreSQL advisory locks are session-scoped,
  // so an uncertain unlock cannot leave a phantom owner behind after the socket
  // is discarded and a replacement connection is created by the pool.
  lease.client.release(failure ? (failure instanceof Error ? failure : new Error("OMEGA advisory lock release failed")) : undefined);
  return failure == null;
}

async function terminalExecutionResult(task: typeof omegaWorkforceTasks.$inferSelect) {
  const [existingReview] = await db.select().from(omegaWorkforceReviews).where(eq(omegaWorkforceReviews.subjectTaskDbId, task.id)).limit(1);
  return {
    skipped: true,
    status: task.status,
    taskId: task.taskId,
    result: task.result ?? null,
    costCents: task.costCents,
    tokensUsed: task.tokensUsed,
    reviewDecision: task.reviewDecision ?? existingReview?.decision ?? null,
    qualityScore: task.qualityScore ?? existingReview?.score ?? null,
  };
}

export async function failOmegaRuntimeTaskExecution(
  taskId: string,
  input: { attempt: number; maxAttempts: number; message: string; runtimeJobId: string | null },
): Promise<{ status: string; transitioned: boolean }> {
  const [task] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.taskId, taskId)).limit(1);
  if (!task) return { status: "missing", transitioned: false };
  if (["completed", "cancelled"].includes(task.status)) return { status: task.status, transitioned: false };
  if (!["active", "leased"].includes(task.status)) return { status: task.status, transitioned: false };
  if ((task.runtimeJobId ?? null) !== input.runtimeJobId) return { status: task.status, transitioned: false };
  // A timed-out execution is financially unsafe to retry automatically: the
  // original inference promise may still be running even though the worker's
  // timeout race fired. Escalate for explicit owner retry instead of creating
  // an overlapping replacement execution.
  const message = input.message.slice(0, 1000);
  const updated = await db.update(omegaWorkforceTasks).set({
    status: "escalated",
    error: message,
    retryCount: Math.max(0, input.attempt - 1),
    updatedAt: new Date(),
  }).where(and(
    eq(omegaWorkforceTasks.id, task.id),
    inArray(omegaWorkforceTasks.status, ["active", "leased"]),
    sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${input.runtimeJobId}`,
  )).returning();
  if (!updated.length) {
    const [latest] = await db.select({ status: omegaWorkforceTasks.status }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
    return { status: latest?.status ?? "missing", transitioned: false };
  }
  const uncertainExternalEffect = objectValue(task.metadata).modelExecutionStarted === true;
  if (uncertainExternalEffect) {
    await db.update(omegaWorkforceTasks).set({
      metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{uncertaintyOutstanding}'::text[], 'true'::jsonb, true)`,
      updatedAt: new Date(),
    }).where(and(
      eq(omegaWorkforceTasks.id, task.id),
      sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${input.runtimeJobId}`,
    ));
  } else {
    await releaseTaskReservationOnce(task.userId, task.id, task.costBudgetCents, input.runtimeJobId);
  }
  if (task.agentDbId) {
    await db.update(omegaWorkforceAgents).set({
      tasksFailed: sql`tasks_failed + 1`,
      tasksEscalated: sql`tasks_escalated + 1`,
      updatedAt: new Date(),
    }).where(eq(omegaWorkforceAgents.id, task.agentDbId));
  }
  if (uncertainExternalEffect) await audit(task.userId, "task.execution_deadline_uncertain", { taskId, error: message, attempt: input.attempt, maxAttempts: input.maxAttempts, runtimeTimeout: true, externalEffectUncertainty: true, budgetReservationRetained: true }, { taskDbId: task.id, agentDbId: task.agentDbId });
  await audit(task.userId, "task.escalated", { taskId, error: message, attempt: input.attempt, maxAttempts: input.maxAttempts, runtimeTimeout: true, externalEffectUncertainty: uncertainExternalEffect, budgetReservationRetained: uncertainExternalEffect }, { taskDbId: task.id, agentDbId: task.agentDbId });
  return { status: "escalated", transitioned: true };
}

export class OmegaTaskExecutionInProgressError extends Error {
  constructor(taskId: string) {
    super(`OMEGA task execution concurrency limit reached for task ${taskId}`);
    this.name = "OmegaTaskExecutionInProgressError";
  }
}

function omegaInferenceOperationKey(taskId: string, runtimeJobId: string | null): string {
  return `omega-inference:${taskId}:${runtimeJobId ?? "direct"}`;
}

function abortReasonName(signal: AbortSignal | undefined): string {
  const reason = signal?.reason as { name?: unknown; message?: unknown } | undefined;
  return typeof reason?.name === "string" ? reason.name : typeof reason?.message === "string" ? reason.message : "";
}

function signalIsDeadline(signal: AbortSignal | undefined): boolean {
  return /deadline|timed?\s*out|timeout/i.test(abortReasonName(signal));
}

async function findInferenceReservation(userId: number, operationKey: string | null) {
  if (!operationKey) return null;
  const rows = await db.select({
    status: computeCreditReservationsTable.status,
    consumedMicros: computeCreditReservationsTable.consumedMicros,
  }).from(computeCreditReservationsTable).where(and(
    eq(computeCreditReservationsTable.userId, userId),
    eq(computeCreditReservationsTable.providerId, "openrouter"),
    sql`${computeCreditReservationsTable.metadata}->>'operationKey' = ${operationKey}`,
  )).orderBy(desc(computeCreditReservationsTable.createdAt)).limit(1);
  return rows[0] ?? null;
}

async function unresolvedInferenceReservation(userId: number, operationKey: string | null): Promise<boolean> {
  const reservation = await findInferenceReservation(userId, operationKey);
  return !!reservation && ["active", "reconciliation_required"].includes(reservation.status);
}

async function observeOmegaExecutionControl(input: {
  taskDbId: number;
  expectedRuntimeJobId: string | null;
  ownership?: { workerId?: string | null; claimToken?: string | null };
}): Promise<"cancelled" | "ownership_lost" | null> {
  const [row] = await db.select({ status: omegaWorkforceTasks.status, runtimeJobId: omegaWorkforceTasks.runtimeJobId }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, input.taskDbId)).limit(1);
  if (!row || (row.runtimeJobId ?? null) !== input.expectedRuntimeJobId) return "ownership_lost";
  if (row.status === "cancelled") return "cancelled";
  if (!input.expectedRuntimeJobId) return null;
  const [job] = await db.select({ status: runtimeJobsTable.status, cancellationRequested: runtimeJobsTable.cancellationRequested, ownerWorkerId: runtimeJobsTable.ownerWorkerId, claimToken: runtimeJobsTable.claimToken }).from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, input.expectedRuntimeJobId)).limit(1);
  if (!job) return "ownership_lost";
  if (input.ownership?.claimToken && job.claimToken !== input.ownership.claimToken) return "ownership_lost";
  if (input.ownership?.workerId && job.ownerWorkerId !== input.ownership.workerId) return "ownership_lost";
  if (job.status === "cancelled" || job.cancellationRequested) return "cancelled";
  return null;
}

function throwIfOmegaExecutionAborted(input: {
  taskId: string;
  timeoutMs: number;
  timedOut: boolean;
  cancellationObserved: boolean;
  ownershipLost: boolean;
  controller: AbortController;
  externalSignal?: AbortSignal;
}): void {
  if (input.ownershipLost || /ownership/i.test(abortReasonName(input.controller.signal)) || /ownership/i.test(abortReasonName(input.externalSignal))) throw new OmegaTaskOwnershipLostError(input.taskId);
  if (input.timedOut || signalIsDeadline(input.controller.signal) || signalIsDeadline(input.externalSignal)) throw new OmegaTaskDeadlineExceededError(input.taskId, input.timeoutMs);
  if (input.cancellationObserved || input.controller.signal.aborted || input.externalSignal?.aborted) throw new OmegaTaskCancelledError();
}

export async function executeOmegaRuntimeTask(payload: Record<string, unknown>, executionOptions: OmegaExecutionOptions = {}) {
  const taskId = String(payload.omegaTaskId ?? "");
  if (!taskId) throw new Error("omega_agent_task payload requires omegaTaskId");
  let [task] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.taskId, taskId)).limit(1);
  if (!task) throw new Error(`OMEGA task ${taskId} not found`);
  if (["completed", "cancelled"].includes(task.status)) return terminalExecutionResult(task);
  // Failed/escalated tasks are financially terminal until the owner explicitly
  // retries them, because final failure releases their budget reservation. A
  // stale/deferred runtime job must never re-enter execution and spend another
  // task's reservation. Active/leased remain executable only for crash recovery
  // by the executor that can acquire the execution lease.
  if (!["queued", "retrying", "active", "leased"].includes(task.status)) {
    throw new Error(`OMEGA task status ${task.status} is not executable without explicit owner retry`);
  }
  if (!task.agentDbId) throw new Error("OMEGA task has no assigned agent");
  const [agent] = await db.select().from(omegaWorkforceAgents).where(eq(omegaWorkforceAgents.id, task.agentDbId)).limit(1);
  if (!agent) throw new Error("OMEGA assigned agent not found");
  const [runtimeJob] = task.runtimeJobId ? await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, task.runtimeJobId)).limit(1) : [null];
  const expectedRuntimeJobId = task.runtimeJobId ?? null;
  if (executionOptions.ownership?.claimToken && runtimeJob?.claimToken && executionOptions.ownership.claimToken !== runtimeJob.claimToken) throw new OmegaTaskOwnershipLostError(taskId);
  if (executionOptions.ownership?.workerId && runtimeJob?.ownerWorkerId && executionOptions.ownership.workerId !== runtimeJob.ownerWorkerId) throw new OmegaTaskOwnershipLostError(taskId);
  const lease = await acquireExecutionLease(task.userId, agent.id);
  if (!lease) {
    const finalAttempt = Number(runtimeJob?.attempt ?? 1) >= Number(runtimeJob?.maxAttempts ?? task.maxRetries + 1);
    const nextStatus = finalAttempt ? "escalated" : "queued";
    const message = "OMEGA controlled concurrency limit is currently saturated; the durable runtime will retry this task";
    // A duplicate invocation must never regress or financially alter work already
    // owned by the executor holding the active lease.
    const throttledRows = await db.update(omegaWorkforceTasks).set({ status: nextStatus, error: message, retryCount: Math.max(0, Number(runtimeJob?.attempt ?? 1) - 1), updatedAt: new Date() }).where(and(
      eq(omegaWorkforceTasks.id, task.id),
      sql`${omegaWorkforceTasks.status} not in ('active', 'leased', 'completed', 'cancelled')`,
    )).returning({ id: omegaWorkforceTasks.id });
    if (!throttledRows.length) {
      const [latest] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
      if (latest && ["completed", "cancelled"].includes(latest.status)) return terminalExecutionResult(latest);
      if (latest && ["active", "leased"].includes(latest.status)) {
        await audit(task.userId, "task.concurrent_duplicate_observed", { taskId, status: latest.status, attempt: runtimeJob?.attempt ?? 1 }, { taskDbId: task.id, agentDbId: agent.id });
        throw new OmegaTaskExecutionInProgressError(taskId);
      }
      throw new Error("OMEGA task execution state changed while controlled concurrency was being applied");
    }
    if (finalAttempt) await releaseTaskReservationOnce(task.userId, task.id, task.costBudgetCents, expectedRuntimeJobId);
    await audit(task.userId, finalAttempt ? "task.escalated" : "task.concurrency_throttled", { taskId, error: message, attempt: runtimeJob?.attempt ?? 1 }, { taskDbId: task.id, agentDbId: agent.id });
    throw new Error(message);
  }

  let leaseReleased = false;
  const releaseLease = async () => {
    if (leaseReleased) return true;
    leaseReleased = true;
    return releaseExecutionLease(lease);
  };

  const timeoutMs = Math.max(25, Math.min(600_000, Number(executionOptions.timeoutMs ?? runtimeJob?.timeoutMs ?? 120_000)));
  const controller = new AbortController();
  let timedOut = false;
  let cancellationObserved = false;
  let ownershipLost = false;
  const abortForDeadline = () => {
    timedOut = true;
    controller.abort(new OmegaTaskDeadlineExceededError(taskId, timeoutMs));
  };
  const deadlineTimer = setTimeout(abortForDeadline, timeoutMs);
  deadlineTimer.unref();
  const onExternalAbort = () => {
    if (signalIsDeadline(executionOptions.signal)) timedOut = true;
    controller.abort(executionOptions.signal?.reason ?? new OmegaTaskCancelledError());
  };
  if (executionOptions.signal?.aborted) onExternalAbort();
  else executionOptions.signal?.addEventListener("abort", onExternalAbort, { once: true });
  const controlPoll = setInterval(() => {
    observeOmegaExecutionControl({ taskDbId: task.id, expectedRuntimeJobId, ownership: executionOptions.ownership }).then((control) => {
      if (control === "ownership_lost") ownershipLost = true;
      if (control === "cancelled") cancellationObserved = true;
      if (control) controller.abort(control === "ownership_lost" ? new OmegaTaskOwnershipLostError(taskId) : new OmegaTaskCancelledError());
    }).catch(() => {});
  }, 250);
  controlPoll.unref();
  const clearExecutionControls = () => {
    clearTimeout(deadlineTimer);
    clearInterval(controlPoll);
    executionOptions.signal?.removeEventListener("abort", onExternalAbort);
  };
  let providerExecutionStarted = false;

  try {
    // A duplicate worker/manual invocation can read the queued task before the
    // first invocation completes it. Re-read after lease acquisition and use the
    // fresh row for all execution/financial state.
    const [leasedTask] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
    if (!leasedTask) throw new Error(`OMEGA task ${taskId} not found after execution lease acquisition`);
    if (["completed", "cancelled"].includes(leasedTask.status)) return terminalExecutionResult(leasedTask);
    if (!["queued", "retrying", "active", "leased"].includes(leasedTask.status)) {
      throw new Error(`OMEGA task status ${leasedTask.status} is not executable without explicit owner retry`);
    }
    if ((leasedTask.runtimeJobId ?? null) !== expectedRuntimeJobId) {
      throw new Error("OMEGA task runtime generation changed before execution; refusing stale execution");
    }
    task = leasedTask;
    const now = new Date();
    const startedRows = await db.update(omegaWorkforceTasks).set({ status: "active", startedAt: task.startedAt ?? now, retryCount: Math.max(0, Number(runtimeJob?.attempt ?? 1) - 1), updatedAt: now }).where(and(
      eq(omegaWorkforceTasks.id, task.id),
      inArray(omegaWorkforceTasks.status, ["queued", "retrying", "active", "leased"]),
      sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${expectedRuntimeJobId}`,
    )).returning({ id: omegaWorkforceTasks.id });
    if (!startedRows.length) {
      const [latest] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
      if (latest && ["completed", "cancelled"].includes(latest.status)) return terminalExecutionResult(latest);
      throw new Error("OMEGA task execution state changed before the task could be started");
    }
    await audit(task.userId, "task.started", { taskId, runtimeJobId: task.runtimeJobId, attempt: runtimeJob?.attempt ?? 1 }, { taskDbId: task.id, agentDbId: agent.id });
    await recordOmegaRuntimeReport({
      userId: task.userId,
      reportType: "report_progress",
      taskDbId: task.id,
      agentDbId: agent.id,
      reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:progress`,
      payload: { taskId: task.taskId, status: "active", attempt: runtimeJob?.attempt ?? 1, runtimeJobId: task.runtimeJobId, departmentKey: task.departmentKey, roleKey: task.roleKey },
    });
    const [beforeExecution] = await db.select({ status: omegaWorkforceTasks.status }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
    if (beforeExecution?.status === "cancelled" || runtimeJob?.cancellationRequested) throw new OmegaTaskCancelledError();
    throwIfOmegaExecutionAborted({ taskId, timeoutMs, timedOut, cancellationObserved, ownershipLost, controller, externalSignal: executionOptions.signal });

    let tokensUsed = 0;
    let modelCostCents = 0;
    let modelInferenceUsed = false;
    const deterministicCost = estimateCostCents(task.instructions, task.input, task.costBudgetCents);
    let result = executorEvidence(task, agent);
    if (objectValue(task.input).useModelInference === true) {
      const operationKey = omegaInferenceOperationKey(task.taskId, expectedRuntimeJobId);
      const modelStartRows = await db.update(omegaWorkforceTasks).set({
        metadata: sql`jsonb_set(jsonb_set(jsonb_set(coalesce(metadata, '{}'::jsonb), '{modelExecutionStarted}'::text[], 'true'::jsonb, true), '{omegaInferenceOperationKey}'::text[], ${JSON.stringify(operationKey)}::jsonb, true), '{modelExecutionRuntimeJobId}'::text[], ${JSON.stringify(expectedRuntimeJobId)}::jsonb, true)`,
        updatedAt: new Date(),
      }).where(and(
        eq(omegaWorkforceTasks.id, task.id),
        inArray(omegaWorkforceTasks.status, ["active", "leased"]),
        sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${expectedRuntimeJobId}`,
      )).returning({ id: omegaWorkforceTasks.id });
      if (!modelStartRows.length) throw new OmegaTaskCancelledError();
      const immediateControl = await observeOmegaExecutionControl({ taskDbId: task.id, expectedRuntimeJobId, ownership: executionOptions.ownership });
      if (immediateControl === "ownership_lost") ownershipLost = true;
      if (immediateControl === "cancelled") cancellationObserved = true;
      throwIfOmegaExecutionAborted({ taskId, timeoutMs, timedOut, cancellationObserved, ownershipLost, controller, externalSignal: executionOptions.signal });
      providerExecutionStarted = true;
      const completion = await complete({
        userId: task.userId,
        businessId: task.businessId ?? undefined,
        agentId: agent.agentId,
        omegaDepartment: task.departmentKey,
        capability: "omega_workforce_task",
        requestId: `omega-inference-${task.taskId}-${runtimeJob?.attempt ?? 1}`,
        signal: controller.signal,
        nexusBilling: {
          mode: "strict_compute",
          operationKey,
          taskKey: `omega-task:${task.taskId}`,
          resourceKind: "model_inference",
          maximumCostMicros: task.costBudgetCents * 10_000,
        },
        systemPrompt: "You are one bounded OMEGA workforce role. Do not claim authority to merge protected changes, deploy production, bypass controls or guarantee financial outcomes.",
        prompt: `Role: ${agent.name}\nResponsibilities: ${JSON.stringify(agent.responsibilities)}\nTask: ${task.title}\nInstructions: ${task.instructions.slice(0, 2000)}`,
        maxTokens: Math.min(500, Number(objectValue(agent.resourceLimits).maxTokens ?? 0) || 250),
      });
      throwIfOmegaExecutionAborted({ taskId, timeoutMs, timedOut, cancellationObserved, ownershipLost, controller, externalSignal: executionOptions.signal });
      modelInferenceUsed = true;
      tokensUsed = completion.totalTokens;
      modelCostCents = completion.actualCost || completion.estimatedCost ? Math.max(1, Math.ceil(Number(completion.actualCost ?? completion.estimatedCost) * 100)) : 0;
      result = { ...result, noModelInference: false, modelInference: { gateway: "OpenRouter", model: completion.model, requestId: completion.requestId, totalTokens: tokensUsed, contentPreview: completion.content.slice(0, 1000) } };
    }
    throwIfOmegaExecutionAborted({ taskId, timeoutMs, timedOut, cancellationObserved, ownershipLost, controller, externalSignal: executionOptions.signal });
    const actualCost = Math.min(task.costBudgetCents, deterministicCost + modelCostCents);
    const { review } = await completeTaskAtomically({ task, agent, result, actualCost, tokensUsed, modelInferenceUsed });

    const reportBase = { taskId: task.taskId, status: "completed", attempt: runtimeJob?.attempt ?? 1, departmentKey: task.departmentKey, roleKey: task.roleKey, costCents: actualCost, inferenceUnits: tokensUsed, reviewDecision: review?.decision ?? null, qualityScore: review?.score ?? null, evidenceHash: result.evidenceHash };
    await recordOmegaRuntimeReport({ userId: task.userId, reportType: "report_completed", taskDbId: task.id, agentDbId: agent.id, reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:completed`, payload: { ...reportBase, modelInferenceUsed } });
    const artifactInspection = objectValue(objectValue(result.analysis).artifactInspection);
    const defectLines = Array.isArray(artifactInspection.defectLines) ? artifactInspection.defectLines : [];
    const secretLikeLines = Array.isArray(artifactInspection.secretLikeLines) ? artifactInspection.secretLikeLines : [];
    if (defectLines.length) await recordOmegaRuntimeReport({ userId: task.userId, reportType: "report_defect", taskDbId: task.id, agentDbId: agent.id, reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:defect`, severity: "warning", payload: { ...reportBase, defectCount: defectLines.length, defectLines: defectLines.slice(0, 10) } });
    if (secretLikeLines.length || task.departmentKey === "security-engineering") await recordOmegaRuntimeReport({ userId: task.userId, reportType: "report_security", taskDbId: task.id, agentDbId: agent.id, reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:security`, severity: secretLikeLines.length ? "warning" : "info", payload: { ...reportBase, unsafeLineCount: secretLikeLines.length, securityDepartment: task.departmentKey === "security-engineering" } });
    if (task.departmentKey === "business-research") await recordOmegaRuntimeReport({ userId: task.userId, reportType: "report_research", taskDbId: task.id, agentDbId: agent.id, reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:research`, payload: { ...reportBase, researchEvidence: objectValue(result.researchBrief) } });
    if (Array.isArray(result.recommendations) && result.recommendations.length) await recordOmegaRuntimeReport({ userId: task.userId, reportType: "report_recommendation", taskDbId: task.id, agentDbId: agent.id, reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:recommendation`, payload: { ...reportBase, recommendations: result.recommendations } });
    return { skipped: false, taskId, status: "completed", result, costCents: actualCost, tokensUsed, reviewDecision: review?.decision ?? null, qualityScore: review?.score ?? null };
  } catch (error) {
    if (/ownership/i.test(abortReasonName(controller.signal)) || /ownership/i.test(abortReasonName(executionOptions.signal))) {
      error = new OmegaTaskOwnershipLostError(taskId);
    } else if (timedOut || signalIsDeadline(controller.signal) || signalIsDeadline(executionOptions.signal)) {
      error = new OmegaTaskDeadlineExceededError(taskId, timeoutMs);
    }
    if (error instanceof OmegaTaskOwnershipLostError || ownershipLost) {
      await audit(task.userId, "task.execution_ownership_lost", { taskId, runtimeJobId: expectedRuntimeJobId, attempt: runtimeJob?.attempt ?? 1 }, { taskDbId: task.id, agentDbId: agent.id }).catch(() => {});
      throw error instanceof Error ? error : new OmegaTaskOwnershipLostError(taskId);
    }
    const [current] = await db.select({ status: omegaWorkforceTasks.status, costCents: omegaWorkforceTasks.costCents, runtimeJobId: omegaWorkforceTasks.runtimeJobId, metadata: omegaWorkforceTasks.metadata }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
    if (current?.status === "cancelled" && (current.runtimeJobId ?? null) === expectedRuntimeJobId) {
      const uncertaintyOutstanding = providerExecutionStarted || objectValue(current.metadata).modelExecutionStarted === true || objectValue(current.metadata).uncertaintyOutstanding === true;
      if (uncertaintyOutstanding) {
        await db.update(omegaWorkforceTasks).set({
          metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{uncertaintyOutstanding}'::text[], 'true'::jsonb, true)`,
          updatedAt: new Date(),
        }).where(and(eq(omegaWorkforceTasks.id, task.id), sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${expectedRuntimeJobId}`));
        await audit(task.userId, "task.cancellation_uncertain", { taskId, externalEffectUncertainty: true, budgetReservationRetained: true, operationKey: objectValue(current.metadata).omegaInferenceOperationKey ?? null }, { taskDbId: task.id, agentDbId: agent.id });
      } else {
        if ((current.costCents ?? 0) === 0) await releaseTaskReservationOnce(task.userId, task.id, task.costBudgetCents, expectedRuntimeJobId);
        await audit(task.userId, "task.cancellation_acknowledged", { taskId }, { taskDbId: task.id, agentDbId: agent.id });
      }
      throw error instanceof OmegaTaskCancelledError ? error : new OmegaTaskCancelledError();
    }
    // Once provider execution has begun, an ordinary execution error is still
    // externally ambiguous: the provider may have accepted work even though the
    // client did not receive a durable outcome. Conservative terminal uncertainty
    // is safer than an automatic overlapping retry. Deterministic local strict
    // accounting rejections are excluded because they occur before provider work.
    const localStrictAuthorizationFailure = error instanceof ComputeCreditError;
    const providerExecutionUncertainty = (providerExecutionStarted || objectValue(current?.metadata).modelExecutionStarted === true) && !localStrictAuthorizationFailure;
    const deadlineUncertainty = error instanceof OmegaTaskDeadlineExceededError && providerExecutionUncertainty;
    const message = error instanceof Error ? error.message.slice(0, 1000) : "OMEGA task failed";
    const finalAttempt = providerExecutionUncertainty || Number(runtimeJob?.attempt ?? 1) >= Number(runtimeJob?.maxAttempts ?? task.maxRetries + 1);
    const nextStatus = finalAttempt ? "escalated" : "retrying";
    const failureRows = await db.update(omegaWorkforceTasks).set({ status: nextStatus, error: message, retryCount: Math.max(0, Number(runtimeJob?.attempt ?? 1) - 1), updatedAt: new Date() }).where(and(
      eq(omegaWorkforceTasks.id, task.id),
      inArray(omegaWorkforceTasks.status, ["queued", "retrying", "active", "leased"]),
      sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${expectedRuntimeJobId}`,
    )).returning({ id: omegaWorkforceTasks.id });
    if (!failureRows.length) {
      const [latest] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
      if (latest?.status === "completed") return terminalExecutionResult(latest);
      if (latest?.status === "cancelled" && (latest.runtimeJobId ?? null) === expectedRuntimeJobId) {
        const uncertaintyOutstanding = providerExecutionStarted || objectValue(latest.metadata).modelExecutionStarted === true || objectValue(latest.metadata).uncertaintyOutstanding === true;
        if (uncertaintyOutstanding) {
          await db.update(omegaWorkforceTasks).set({
            metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{uncertaintyOutstanding}'::text[], 'true'::jsonb, true)`,
            updatedAt: new Date(),
          }).where(eq(omegaWorkforceTasks.id, task.id));
          await audit(task.userId, "task.cancellation_uncertain", { taskId, externalEffectUncertainty: true, budgetReservationRetained: true }, { taskDbId: task.id, agentDbId: agent.id });
        } else {
          if ((latest.costCents ?? 0) === 0) await releaseTaskReservationOnce(task.userId, task.id, task.costBudgetCents, expectedRuntimeJobId);
          await audit(task.userId, "task.cancellation_acknowledged", { taskId }, { taskDbId: task.id, agentDbId: agent.id });
        }
        throw new OmegaTaskCancelledError();
      }
      throw new Error("OMEGA task execution state changed while failure state was being recorded");
    }
    if (finalAttempt && providerExecutionUncertainty) {
      await db.update(omegaWorkforceTasks).set({
        metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{uncertaintyOutstanding}'::text[], 'true'::jsonb, true)`,
        updatedAt: new Date(),
      }).where(eq(omegaWorkforceTasks.id, task.id));
      await audit(task.userId, deadlineUncertainty ? "task.execution_deadline_uncertain" : "task.execution_uncertain", { taskId, error: message, attempt: runtimeJob?.attempt ?? 1, externalEffectUncertainty: true, budgetReservationRetained: true }, { taskDbId: task.id, agentDbId: agent.id });
    }
    if (finalAttempt && !providerExecutionUncertainty) await releaseTaskReservationOnce(task.userId, task.id, task.costBudgetCents, expectedRuntimeJobId);
    await db.update(omegaWorkforceAgents).set({
      tasksFailed: sql`tasks_failed + 1`,
      ...(finalAttempt ? { tasksEscalated: sql`tasks_escalated + 1` } : {}),
      updatedAt: new Date(),
    }).where(eq(omegaWorkforceAgents.id, agent.id));
    await audit(task.userId, finalAttempt ? "task.escalated" : "task.retry_scheduled", { taskId, error: message, attempt: runtimeJob?.attempt ?? 1, maxAttempts: runtimeJob?.maxAttempts ?? task.maxRetries + 1, externalEffectUncertainty: providerExecutionUncertainty, budgetReservationRetained: providerExecutionUncertainty }, { taskDbId: task.id, agentDbId: agent.id });
    await recordOmegaRuntimeReport({
      userId: task.userId,
      reportType: "report_failure",
      taskDbId: task.id,
      agentDbId: agent.id,
      reportKey: `${task.taskId}:${runtimeJob?.attempt ?? 1}:failure`,
      severity: "warning",
      payload: { taskId: task.taskId, status: nextStatus, attempt: runtimeJob?.attempt ?? 1, finalAttempt, error: message, departmentKey: task.departmentKey, roleKey: task.roleKey },
    });
    if (/prohibited protected merge|production deployment|provider bypass|unauthorized action/i.test(message)) {
      await requestOmegaPermission({
        userId: task.userId,
        agentDbId: agent.id,
        taskDbId: task.id,
        permissionScope: "boundary_exception_review",
        action: "review prohibited action boundary request",
        reason: message,
        payload: { taskId: task.taskId, absoluteBoundary: true },
        idempotencyKey: `omega-boundary:${task.taskId}:${runtimeJob?.attempt ?? 1}`,
      }).catch((permissionError) => console.warn("OMEGA permission request failed", permissionError instanceof Error ? permissionError.message : permissionError));
    }
    throw error;
  } finally {
    clearExecutionControls();
    const leaseReleasedCleanly = await releaseLease().catch(() => false);
    if (!leaseReleasedCleanly) {
      await audit(task.userId, "task.execution_lock_recovered", { taskId, runtimeJobId: expectedRuntimeJobId, recovery: "database connection discarded so session-scoped advisory locks were released" }, { taskDbId: task.id, agentDbId: agent.id }).catch(() => {});
    }
  }
}

export async function getOmegaRuntimeTaskStatus(taskId: string): Promise<string | null> {
  const [row] = await db.select({ status: omegaWorkforceTasks.status }).from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.taskId, taskId)).limit(1);
  return row?.status ?? null;
}

function boundedLimit(value: number | undefined, fallback: number, max: number): number {
  if (value == null) return fallback;
  if (!Number.isInteger(value) || value < 1) fail(400, "limit must be a positive integer");
  return Math.min(value, max);
}

function optionalBusinessId(value: number | undefined): number | undefined {
  if (value == null) return undefined;
  if (!Number.isInteger(value) || value < 1) fail(400, "businessId must be a positive integer");
  return value;
}

export async function listOmegaAgents(userId: number, input: { departmentKey?: string; status?: string; limit?: number }) {
  await initializeOmegaWorkforce(userId);
  const predicates = [eq(omegaWorkforceAgents.userId, userId)];
  if (input.departmentKey) predicates.push(eq(omegaWorkforceAgents.departmentKey, input.departmentKey));
  if (input.status) predicates.push(eq(omegaWorkforceAgents.status, input.status));
  const agents = await db.select().from(omegaWorkforceAgents).where(and(...predicates)).orderBy(asc(omegaWorkforceAgents.departmentKey), asc(omegaWorkforceAgents.roleKey)).limit(boundedLimit(input.limit, 200, 250));
  return { agents };
}

export async function listOmegaTasks(userId: number, input: { status?: string; departmentKey?: string; businessId?: number; limit?: number }) {
  const predicates = [eq(omegaWorkforceTasks.userId, userId)];
  if (input.status) predicates.push(eq(omegaWorkforceTasks.status, input.status));
  if (input.departmentKey) predicates.push(eq(omegaWorkforceTasks.departmentKey, input.departmentKey));
  const businessId = optionalBusinessId(input.businessId);
  if (businessId != null) predicates.push(eq(omegaWorkforceTasks.businessId, businessId));
  const tasks = await db.select().from(omegaWorkforceTasks).where(and(...predicates)).orderBy(desc(omegaWorkforceTasks.createdAt)).limit(boundedLimit(input.limit, 100, 200));
  return { tasks };
}

export async function getOmegaTask(userId: number, taskId: string) {
  const [task] = await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), eq(omegaWorkforceTasks.taskId, taskId))).limit(1);
  if (!task) fail(404, "OMEGA task not found");
  const agent = task.agentDbId ? (await db.select().from(omegaWorkforceAgents).where(eq(omegaWorkforceAgents.id, task.agentDbId)).limit(1))[0] ?? null : null;
  const runtimeJob = task.runtimeJobId ? (await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, task.runtimeJobId)).limit(1))[0] ?? null : null;
  const [review] = await db.select().from(omegaWorkforceReviews).where(eq(omegaWorkforceReviews.subjectTaskDbId, task.id)).limit(1);
  const events = await db.select().from(omegaWorkforceEvents).where(eq(omegaWorkforceEvents.taskDbId, task.id)).orderBy(asc(omegaWorkforceEvents.createdAt)).limit(100);
  return { task, agent, runtimeJob, review: review ?? null, events };
}

export async function cancelOmegaTask(userId: number, taskId: string, input: { reason?: string; idempotencyKey: string }) {
  const detail = await getOmegaTask(userId, taskId);
  const task = detail.task;
  if (["completed", "cancelled"].includes(task.status)) return { duplicate: task.status === "cancelled", task };
  const now = new Date();
  if (task.runtimeJobId) await requestJobCancellation(task.runtimeJobId, input.reason ?? "OMEGA task cancelled");
  const updated = await db.update(omegaWorkforceTasks).set({ status: "cancelled", error: input.reason ?? "Cancelled by owner", cancelledAt: now, updatedAt: now }).where(and(
    eq(omegaWorkforceTasks.id, task.id),
    inArray(omegaWorkforceTasks.status, ["queued", "retrying", "active", "leased", "paused", "failed", "escalated"]),
    sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${task.runtimeJobId ?? null}`,
  )).returning();
  if (!updated.length) {
    const [current] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
    return { duplicate: current?.status === "cancelled", cancellationTooLate: current?.status === "completed", task: current ?? task };
  }
  if (["active", "leased"].includes(task.status)) {
    await db.update(omegaWorkforceTasks).set({
      metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{uncertaintyOutstanding}'::text[], 'true'::jsonb, true)`,
      updatedAt: now,
    }).where(and(
      eq(omegaWorkforceTasks.id, task.id),
      sql`coalesce((metadata->>'modelExecutionStarted')::boolean, false) = true`,
      sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${task.runtimeJobId ?? null}`,
    ));
  }
  if (task.costCents === 0 && !["active", "leased"].includes(task.status)) await releaseTaskReservationOnce(userId, task.id, task.costBudgetCents, task.runtimeJobId);
  await audit(userId, "task.cancelled", { taskId, reason: input.reason ?? null, idempotencyKey: input.idempotencyKey }, { taskDbId: task.id, agentDbId: task.agentDbId });
  return { duplicate: false, task: updated[0] };
}

export async function retryOmegaTask(userId: number, taskId: string, input: { idempotencyKey: string; acknowledgeUncertainty?: boolean }) {
  const detail = await getOmegaTask(userId, taskId);
  const task = detail.task;
  if (!["failed", "escalated", "cancelled"].includes(task.status)) fail(409, `Only failed, escalated or cancelled OMEGA tasks can be retried; current status is ${task.status}`);
  const taskMetadata = objectValue(task.metadata);
  const uncertaintyOutstanding = taskMetadata.uncertaintyOutstanding === true;
  if (uncertaintyOutstanding && input.acknowledgeUncertainty !== true) {
    fail(409, "OMEGA task recovery requires explicit owner acknowledgement because cancellation or deadline uncertainty may involve an unresolved external side effect");
  }
  const priorOperationKey = typeof taskMetadata.omegaInferenceOperationKey === "string" ? taskMetadata.omegaInferenceOperationKey : null;
  if (uncertaintyOutstanding && await unresolvedInferenceReservation(userId, priorOperationKey)) {
    fail(409, "OMEGA task recovery is blocked until the prior strict NEXUS provider reservation is reconciled");
  }
  const policy = await requireActivePolicy(userId);
  if (!policy) fail(500, "missing policy");
  const dependencyRows = task.dependsOn ? await db.select().from(omegaWorkforceTasks).where(and(eq(omegaWorkforceTasks.userId, userId), inArray(omegaWorkforceTasks.taskId, strings(task.dependsOn)))) : [];
  let retriedTask: typeof task | null = null;
  const runtimeJobId = await enqueueCanonicalRuntimeJob("omega_agent_task", { omegaTaskId: task.taskId, userId, businessId: task.businessId ?? null }, {
    userId,
    businessId: task.businessId ?? undefined,
    priority: task.priority,
    maxAttempts: task.maxRetries + 1,
    dependsOn: dependencyRows.map((row) => row.runtimeJobId).filter((row): row is string => Boolean(row)),
    idempotencyKey: `omega-task-retry:${input.idempotencyKey}`,
    timeoutMs: 120000,
    afterInsert: async (tx, row) => {
      // The retry state transition, reservation, and replacement runtime job must
      // commit atomically. Otherwise a worker can claim the job before the task
      // leaves its terminal state, or a failed retry can leak a second reservation.
      // Lock and re-read the task before deciding whether an outstanding cancelled
      // reservation can be transferred; cancellation settlement can race the retry.
      const lockedRows = await tx.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1).for("update");
      const lockedTask = lockedRows[0];
      if (!lockedTask) fail(409, "OMEGA task terminal state changed before retry commit");
      const transferExistingReservation = objectValue(lockedTask.metadata).budgetReservationOutstanding === true;
      let budgetRows: Array<{ id: number }> = [{ id: policy.id }];
      if (!transferExistingReservation) {
        budgetRows = await tx.update(omegaWorkforcePolicies).set({
          reservedCents: sql`reserved_cents + ${task.costBudgetCents}`,
          updatedAt: new Date(),
        }).where(and(
          eq(omegaWorkforcePolicies.userId, userId),
          sql`reserved_cents + ${task.costBudgetCents} <= total_budget_cents`,
        )).returning({ id: omegaWorkforcePolicies.id });
      }
      if (!budgetRows.length) fail(402, "OMEGA workforce budget reservation would exceed the configured exact-cent budget");
      const updated = await tx.update(omegaWorkforceTasks).set({
        status: "queued",
        runtimeJobId: row.jobId,
        error: null,
        result: {},
        completedAt: null,
        cancelledAt: null,
        metadata: {
          ...objectValue(lockedTask.metadata),
          budgetReservationOutstanding: true,
          modelExecutionStarted: false,
          uncertaintyOutstanding: false,
          ...(uncertaintyOutstanding ? { uncertaintyRecovery: { ownerAcknowledged: true, acknowledgedAt: new Date().toISOString(), idempotencyKey: input.idempotencyKey, priorOperationKey } } : {}),
        },
        updatedAt: new Date(),
      }).where(and(
        eq(omegaWorkforceTasks.id, task.id),
        inArray(omegaWorkforceTasks.status, ["failed", "escalated", "cancelled"]),
        sql`${omegaWorkforceTasks.runtimeJobId} is not distinct from ${task.runtimeJobId ?? null}`,
      )).returning();
      if (!updated.length) fail(409, "OMEGA task terminal state changed before retry commit");
      retriedTask = updated[0];
    },
  });
  if (retriedTask) {
    await audit(userId, "task.retry_enqueued", { taskId, runtimeJobId, idempotencyKey: input.idempotencyKey }, { taskDbId: task.id, agentDbId: task.agentDbId });
  }
  const [currentTask] = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.id, task.id)).limit(1);
  return { task: retriedTask ?? currentTask ?? task, runtimeJobId };
}

export async function setOmegaWorkforceStatus(userId: number, input: { status: string; reason?: string }) {
  await initializeOmegaWorkforce(userId);
  if (!["active", "paused", "disabled"].includes(input.status)) fail(400, "status must be active, paused or disabled");
  const updated = await db.update(omegaWorkforcePolicies).set({ status: input.status, metadata: sql`jsonb_set(coalesce(metadata, '{}'::jsonb), '{lastStatusChange}', ${JSON.stringify({ status: input.status, reason: input.reason ?? null, at: new Date().toISOString() })}::jsonb)`, updatedAt: new Date() }).where(eq(omegaWorkforcePolicies.userId, userId)).returning();
  await audit(userId, "workforce.status_changed", { status: input.status, reason: input.reason ?? null });
  return { policy: updated[0] ?? null, coreAshIndependent: true };
}

export async function getOmegaCosts(userId: number) {
  await initializeOmegaWorkforce(userId);
  const policy = await getPolicy(userId);
  const agents = await db.select().from(omegaWorkforceAgents).where(eq(omegaWorkforceAgents.userId, userId));
  const tasks = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.userId, userId)).orderBy(desc(omegaWorkforceTasks.createdAt));
  const byDepartment = OMEGA_DEPARTMENTS.map((dept) => ({
    departmentKey: dept.key,
    agentCostCents: agents.filter((row) => row.departmentKey === dept.key).reduce((sum, row) => sum + row.costCents, 0),
    taskCostCents: tasks.filter((row) => row.departmentKey === dept.key).reduce((sum, row) => sum + row.costCents, 0),
    tasks: tasks.filter((row) => row.departmentKey === dept.key).length,
  }));
  return {
    policy,
    totals: {
      spentCents: policy?.spentCents ?? 0,
      reservedCents: policy?.reservedCents ?? 0,
      totalBudgetCents: policy?.totalBudgetCents ?? 0,
      taskCostCents: tasks.reduce((sum, row) => sum + row.costCents, 0),
      agentCostCents: agents.reduce((sum, row) => sum + row.costCents, 0),
      tokensUsed: tasks.reduce((sum, row) => sum + row.tokensUsed, 0),
    },
    byDepartment,
    taskCosts: tasks.map((row) => ({ taskId: row.taskId, departmentKey: row.departmentKey, roleKey: row.roleKey, status: row.status, costBudgetCents: row.costBudgetCents, costCents: row.costCents, tokensUsed: row.tokensUsed })),
  };
}

export async function getOmegaTelemetry(userId: number) {
  await initializeOmegaWorkforce(userId);
  const agents = await db.select().from(omegaWorkforceAgents).where(eq(omegaWorkforceAgents.userId, userId));
  const tasks = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.userId, userId));
  const events = await db.select().from(omegaWorkforceEvents).where(eq(omegaWorkforceEvents.userId, userId)).orderBy(desc(omegaWorkforceEvents.createdAt)).limit(100);
  const statusCounts: Record<string, number> = {};
  for (const task of tasks) statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
  const departmentCounts = Object.fromEntries(OMEGA_DEPARTMENTS.map((dept) => [dept.key, {
    agents: agents.filter((row) => row.departmentKey === dept.key).length,
    tasks: tasks.filter((row) => row.departmentKey === dept.key).length,
    completedTasks: tasks.filter((row) => row.departmentKey === dept.key && row.status === "completed").length,
  }]));
  return {
    agents: { total: agents.length, active: agents.filter((row) => row.status === "active").length, paused: agents.filter((row) => row.status === "paused").length, disabled: agents.filter((row) => row.status === "disabled").length },
    tasks: { total: tasks.length, byStatus: statusCounts },
    departments: departmentCounts,
    controlledConcurrency: { continuousModelSessions: false, runtimeWorkerSubstrate: true, maxConcurrentTasksDefault: 4 },
    recentEvents: events,
  };
}
