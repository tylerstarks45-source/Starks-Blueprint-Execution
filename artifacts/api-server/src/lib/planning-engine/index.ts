import { ashProjectMemoryTable, ashProjectsTable, ashTasksTable, businessesTable, db, pendingApprovalsTable, type AshProject, type AshGoal, type AshTask } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { logger } from "../logger";
import { planMilestonesForGoal, assignTasksToMilestones, listMilestones } from "./milestone-planner";
import { reprioritizeProject } from "./prioritization";
import { classifyProjectTasks, pickNextReadyTask } from "./dependency-manager";
import { validateProjectTasks } from "./validation";
import { evaluateExecutionDecision, countConnectedCredentials } from "./decision-engine";
import type { AggregatedRiskEvidence, ApprovalEscalationEvidence, CrossProjectCoordinationEvidence, PlanningEngineResult, PlanningLearningEvidence } from "./types";
import { retrieveRelevantLessons } from "../ash-brain";
import { detectRisks } from "./validation-engine/risk-detector";
import { createPendingApproval } from "../approvals";
import { redactSecretPatterns } from "../compute/control";

export * from "./types";
export * as MilestonePlanner from "./milestone-planner";
export * as Prioritization from "./prioritization";
export * as DependencyManager from "./dependency-manager";
export * as Validation from "./validation";
export * as DecisionEngine from "./decision-engine";
export { handleTaskFailure, handleTaskCompletion } from "./adaptation";


const EMPTY_LEARNING_EVIDENCE: PlanningLearningEvidence = {
  projectLessonCount: 0,
  platformLessonCount: 0,
  consultedLessons: [],
  summary: "No verified planning lessons were available.",
};

async function consultPlanningLessons(params: { userId: number; project: AshProject; goal: AshGoal | null }): Promise<PlanningLearningEvidence> {
  const projectLessons = await db
    .select({ content: ashProjectMemoryTable.content })
    .from(ashProjectMemoryTable)
    .where(eq(ashProjectMemoryTable.projectId, params.project.id))
    .limit(20);
  const lessonRows = projectLessons.filter((row) => row.content.toLowerCase().includes("failed") || row.content.toLowerCase().includes("lesson")).slice(0, 5);
  const platformLessons = await retrieveRelevantLessons({
    goalText: params.goal?.goalText ?? params.project.objective ?? params.project.name,
    limit: 3,
  }).catch(() => []);
  const consultedLessons = [
    ...lessonRows.map((row) => redactSecretPatterns(row.content).slice(0, 240)),
    ...platformLessons.map((lesson) => redactSecretPatterns(lesson.summary).slice(0, 240)),
  ];
  return {
    projectLessonCount: lessonRows.length,
    platformLessonCount: platformLessons.length,
    consultedLessons,
    summary: consultedLessons.length
      ? `Consulted ${lessonRows.length} project lesson(s) and ${platformLessons.length} verified platform lesson(s) before planning.`
      : "No verified planning lessons were available.",
  };
}

function aggregateTaskRisk(task: AshTask, decision: PlanningEngineResult["decision"]): AggregatedRiskEvidence {
  const deterministic = detectRisks(task.description);
  const validationSignals = [
    ...(task.status === "blocked" ? [`Task is blocked: ${task.blockedReason ?? "validation did not pass"}`] : []),
    ...(task.blockedReason && task.status !== "blocked" ? [`Prior validation signal: ${task.blockedReason}`] : []),
  ];
  const deterministicSignals = deterministic.map((risk) => `${risk.categoryId}: ${risk.description}`);
  const decisionSignals = decision?.risks ?? [];
  const decisionLevel = decision?.riskLevel ?? "low";
  const deterministicHigh = deterministic.some((risk) => risk.riskLevel === "high");
  const deterministicMedium = deterministic.some((risk) => risk.riskLevel === "medium");
  const level: AggregatedRiskEvidence["level"] = deterministicHigh || decisionLevel === "high" || validationSignals.some((signal) => signal.toLowerCase().includes("approval"))
    ? "high"
    : deterministicMedium || decisionLevel === "medium" || validationSignals.length > 0
      ? "medium"
      : "low";
  const requiresApproval = validationSignals.some((signal) => signal.toLowerCase().includes("approval"))
    || deterministicHigh
    || decision?.decision === "escalate"
    || (decision?.decision === "hold" && level === "high");
  return {
    level,
    validationSignals,
    deterministicSignals,
    decisionSignals,
    requiresApproval,
    summary: `${level} aggregate risk from ${validationSignals.length} validation, ${deterministicSignals.length} deterministic and ${decisionSignals.length} decision signal(s).`,
  };
}

async function ensureStructuralApprovalEscalation(params: {
  userId: number;
  task: AshTask;
  project: AshProject;
  aggregate: AggregatedRiskEvidence;
  decision: PlanningEngineResult["decision"];
}): Promise<ApprovalEscalationEvidence | null> {
  const { userId, task, project, aggregate, decision } = params;
  if (!aggregate.requiresApproval && decision?.decision !== "escalate") return null;
  const reason = decision?.decision === "escalate"
    ? "Planning decision requires human escalation before execution."
    : "Aggregated validation and task risk require approval before execution.";
  if (project.systemInstanceId == null) {
    return { required: true, approvalId: null, alreadyPending: false, structural: false, reason: `${reason} No linked business approval scope exists.` };
  }
  const [business] = await db.select({ id: businessesTable.id }).from(businessesTable).where(eq(businessesTable.systemInstanceId, project.systemInstanceId)).limit(1);
  if (!business) {
    return { required: true, approvalId: null, alreadyPending: false, structural: false, reason: `${reason} No linked business approval scope exists.` };
  }
  const pendingRows = await db.select().from(pendingApprovalsTable).where(eq(pendingApprovalsTable.businessId, business.id)).limit(50);
  const approved = pendingRows.find((row) => row.status === "approved" && (row.payload as { taskId?: unknown } | null)?.taskId === task.id);
  if (approved) {
    return { required: false, approvalId: approved.id, alreadyPending: false, structural: true, reason: `Existing approval ${approved.id} already authorizes this task.` };
  }
  const existing = pendingRows.find((row) => row.status === "pending" && (row.payload as { taskId?: unknown } | null)?.taskId === task.id);
  if (existing) {
    await db.update(ashTasksTable).set({
      status: "blocked",
      blockedReason: `Approval required before execution (approval ${existing.id}).`,
    }).where(eq(ashTasksTable.id, task.id));
    return { required: true, approvalId: existing.id, alreadyPending: true, structural: true, reason };
  }
  const approval = await createPendingApproval({
    businessId: business.id,
    userId,
    category: "autoFixHighRisk",
    riskLevel: "high",
    title: `Approval required before executing: ${task.description.slice(0, 100)}`,
    description: `${task.description}\n\n${reason}\n${aggregate.summary}`,
    payload: { taskId: task.id, projectId: task.projectId, source: "planning-engine-structural-escalation" },
  });
  await db.update(ashTasksTable).set({
    status: "blocked",
    blockedReason: `Approval required before execution (approval ${approval.id}).`,
  }).where(eq(ashTasksTable.id, task.id));
  return { required: true, approvalId: approval.id, alreadyPending: false, structural: true, reason };
}

const EMPTY_CROSS_PROJECT: CrossProjectCoordinationEvidence = {
  projectsEvaluated: 0,
  competingHighPriorityTasks: 0,
  blockedExternalTasks: 0,
  recommendation: "insufficient_data",
  summary: "No other active project plans were available for coordination.",
};

async function assessCrossProjectCoordination(userId: number, currentProjectId: number): Promise<CrossProjectCoordinationEvidence> {
  const projects = await db
    .select({ id: ashProjectsTable.id, status: ashProjectsTable.status })
    .from(ashProjectsTable)
    .where(eq(ashProjectsTable.userId, userId))
    .limit(25);
  const otherIds = projects.filter((project) => project.id !== currentProjectId && project.status !== "completed" && project.status !== "archived").map((project) => project.id);
  if (otherIds.length === 0) return EMPTY_CROSS_PROJECT;
  const tasks = await db
    .select({ projectId: ashTasksTable.projectId, status: ashTasksTable.status, priority: ashTasksTable.priority })
    .from(ashTasksTable)
    .where(inArray(ashTasksTable.projectId, otherIds))
    .limit(200);
  const open = tasks.filter((task) => ["pending", "in_progress", "blocked"].includes(task.status));
  const competingHighPriorityTasks = open.filter((task) => task.status !== "blocked" && ["high", "critical"].includes(task.priority)).length;
  const blockedExternalTasks = open.filter((task) => task.status === "blocked").length;
  const recommendation: CrossProjectCoordinationEvidence["recommendation"] = competingHighPriorityTasks > 0 ? "rebalance_attention" : "continue_current_project";
  return {
    projectsEvaluated: otherIds.length,
    competingHighPriorityTasks,
    blockedExternalTasks,
    recommendation,
    summary: recommendation === "rebalance_attention"
      ? `${competingHighPriorityTasks} high-priority task(s) in ${otherIds.length} other active project(s) compete for execution attention.`
      : `No higher-priority open work in ${otherIds.length} other active project(s) displaces the current plan.`,
  };
}

// ─── Planning & Decision Engine (ASH Brain v2.0 — Phase 1.3) ───────────────
//
// Sits between the Executive Brain (Phase 1.1: resolves project/goal/tasks
// for this request) and the existing AI Orchestrator. Never re-decides what
// project/goal/tasks this request belongs to — it takes what the Executive
// Brain already produced and:
//   1. Groups tasks under generated milestones/phases for large objectives
//   2. Scores + orders every open task (priority/complexity/dependency/duration)
//   3. Validates each new task can actually execute right now (credentials,
//      files, approvals) — blocking the ones that can't, without blocking
//      the rest of the plan
//   4. Picks the single "ready" task to focus on this turn and runs the
//      Decision Engine against it (goal alignment, risk, confidence, path)
//
// Like the Executive Brain and Memory Engine before it, every step here is
// wrapped so a failure degrades to "skip this step" rather than blocking the
// user's request from reaching the existing, unmodified orchestrator.
export async function runPlanningEngine(params: {
  userId: number;
  project: AshProject;
  goal: AshGoal | null;
  tasks: AshTask[];
  isNewProject: boolean;
  decisionMode?: "ai" | "deterministic";
}): Promise<PlanningEngineResult> {
  const { userId, project, goal, tasks, isNewProject } = params;

  // 1. Milestones/phases (large objectives only; no-op for short chat turns).
  let milestones = await safeStep(
    () => planMilestonesForGoal({ projectId: project.id, goalId: goal?.id ?? null, objective: project.objective ?? "", isNewProject, userId, deterministic: params.decisionMode === "deterministic" }),
    [],
    "milestone planning",
  );
  if (milestones.length === 0) {
    milestones = await safeStep(() => listMilestones(project.id), [], "milestone lookup");
  } else {
    const newlyPlannedTaskIds = tasks.filter((t) => t.milestoneId == null).map((t) => t.id);
    await safeStep(() => assignTasksToMilestones(newlyPlannedTaskIds, milestones), undefined, "milestone assignment");
  }

  // 2. Validate this turn's newly-planned tasks, and re-check any
  // previously-blocked task in the project in case its missing resource is
  // now available (see validateProjectTasks).
  await safeStep(
    () => validateProjectTasks({ projectId: project.id, newTasks: tasks, userId, systemInstanceId: project.systemInstanceId }),
    tasks,
    "task validation",
  );

  // 3. Score + order every open task in the project (not just this turn's —
  // a new task changes the relative ranking of the whole backlog).
  const scoredTasks = await safeStep(() => reprioritizeProject(project.id), tasks, "task prioritization");

  // 4. Pick the task to focus on this turn and evaluate it.
  const classified = await safeStep(() => classifyProjectTasks(project.id), [], "readiness classification");
  let nextTask = classified.length > 0 ? pickNextReadyTask(classified, project.currentTaskId) : null;

  const learningEvidence = await safeStep(
    () => consultPlanningLessons({ userId, project, goal }),
    EMPTY_LEARNING_EVIDENCE,
    "planning lesson consultation",
  );

  let decision: PlanningEngineResult["decision"] = null;
  let aggregatedRisk: AggregatedRiskEvidence | null = null;
  let approvalEscalation: ApprovalEscalationEvidence | null = null;
  if (nextTask) {
    const currentTask = nextTask;
    const connectedCredentialCount = await safeStep(() => countConnectedCredentials(userId), 0, "credential count");
    decision = await safeStep(
      () => evaluateExecutionDecision({ task: currentTask, goal, connectedCredentialCount, userId, lessonEvidence: learningEvidence.consultedLessons, decisionMode: params.decisionMode ?? "ai" }),
      null,
      "decision evaluation",
    );
    const currentAggregate = aggregateTaskRisk(currentTask, decision);
    aggregatedRisk = currentAggregate;
    approvalEscalation = await safeStep(
      () => ensureStructuralApprovalEscalation({ userId, task: currentTask, project, aggregate: currentAggregate, decision }),
      null,
      "approval escalation",
    );
    if (approvalEscalation?.required && approvalEscalation.structural && approvalEscalation.approvalId != null) {
      nextTask = { ...currentTask, status: "blocked", blockedReason: `Approval required before execution (approval ${approvalEscalation.approvalId}).` };
    }
  }
  const crossProjectCoordination = await safeStep(
    () => assessCrossProjectCoordination(userId, project.id),
    EMPTY_CROSS_PROJECT,
    "cross-project coordination",
  );

  const contextNote = buildContextNote({ milestones, tasks: scoredTasks, nextTask, decision, learningEvidence, aggregatedRisk, approvalEscalation, crossProjectCoordination });

  return { milestones, tasks: scoredTasks, nextTask, decision, learningEvidence, aggregatedRisk, approvalEscalation, crossProjectCoordination, contextNote };
}

async function safeStep<T>(fn: () => Promise<T>, fallback: T, label: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    logger.warn({ err }, `Planning Engine: ${label} step failed, continuing with fallback`);
    return fallback;
  }
}

function buildContextNote(params: Omit<PlanningEngineResult, "contextNote">): string {
  const { milestones, tasks, nextTask, decision } = params;
  const lines: string[] = [];

  if (milestones.length > 0) {
    lines.push(`\n\n=== PLANNING ENGINE: MILESTONES (internal — do not repeat verbatim) ===`);
    for (const m of milestones) lines.push(`- [${m.status}] ${m.phase ? `${m.phase}: ` : ""}${m.title}`);
  }

  const blocked = tasks.filter((t) => t.status === "blocked");
  if (blocked.length > 0) {
    lines.push(`\n=== PLANNING ENGINE: BLOCKED TASKS ===`);
    for (const t of blocked) lines.push(`- ${t.description.slice(0, 120)} — BLOCKED: ${t.blockedReason ?? "unknown reason"}`);
  }

  if (nextTask) {
    lines.push(`\n=== PLANNING ENGINE: FOCUS TASK ===`);
    lines.push(`Task: ${nextTask.description}`);
    lines.push(`Priority score: ${nextTask.priorityScore} | Complexity: ${nextTask.complexityScore} | Est. duration: ${nextTask.estimatedDurationMinutes ?? "n/a"}min`);
    if (decision) {
      lines.push(`Decision: ${decision.decision} (goal alignment ${decision.goalAlignmentScore}, confidence ${decision.confidenceScore}, risk ${decision.riskLevel})`);
      lines.push(`Selected path: ${decision.selectedPath}`);
      if (decision.risks.length > 0) lines.push(`Risks: ${decision.risks.join("; ")}`);
      if (decision.decision === "hold" || decision.decision === "escalate") {
        lines.push(`Note: do not attempt this task's risky/blocked action yet — explain the situation to the user instead.`);
      }
    }
  }

  if (params.learningEvidence.consultedLessons.length > 0) {
    lines.push(`\n=== PLANNING ENGINE: VERIFIED LESSONS CONSULTED ===`);
    for (const lesson of params.learningEvidence.consultedLessons.slice(0, 4)) lines.push(`- ${lesson}`);
  }
  if (params.aggregatedRisk) {
    lines.push(`\n=== PLANNING ENGINE: AGGREGATE RISK ===`);
    lines.push(params.aggregatedRisk.summary);
  }
  if (params.approvalEscalation?.required) {
    lines.push(`\n=== PLANNING ENGINE: APPROVAL ESCALATION ===`);
    lines.push(params.approvalEscalation.approvalId != null ? `Approval ${params.approvalEscalation.approvalId} is required before execution.` : params.approvalEscalation.reason);
  }
  if (params.crossProjectCoordination.projectsEvaluated > 0) {
    lines.push(`\n=== PLANNING ENGINE: CROSS-PROJECT COORDINATION ===`);
    lines.push(params.crossProjectCoordination.summary);
  }

  return lines.join("\n");
}
