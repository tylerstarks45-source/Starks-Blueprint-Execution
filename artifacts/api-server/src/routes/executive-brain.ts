import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { eq, and } from "drizzle-orm";
import { db, ashProjectsTable, ashTasksTable, businessesTable } from "@workspace/db";
import { requireAuthActive } from "../lib/auth";
import { logger } from "../lib/logger";
import { internalForwardHeaders } from "../middlewares/security";
import { runCanonicalCoreBrainMission } from "../lib/cognitive-foundation/canonical-mission";
import { canonicalBusinessWorkflowClientInputSchema, runCanonicalBusinessWorkflow } from "../lib/cognitive-foundation/canonical-business-workflow";
import { BrainAuthorityError } from "../lib/cognitive-foundation/brain-invocation";
import { memoryAutoCaptureImplementation, memoryCompletionLearningImplementation } from "../lib/cognitive-foundation/canonical-brain-implementations";
import { businessOperationsBrainImplementation } from "../lib/cognitive-foundation/business-brain-implementations";
import { controlledBusinessLifecycleClientInputSchema } from "../lib/business-lifecycle/controlled-end-to-end";
import { multiBusinessOperationsClientInputSchema } from "../lib/business-lifecycle/multi-business-operations";
import { controlledCreativeMarketingClientInputSchema, runControlledCreativeMarketingWorkflow } from "../lib/creative-marketing/workflow";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import { resolveBusinessContext } from "../lib/business-context";
import { listProjects, getProject } from "../lib/executive-brain/project-manager";
import { listGoals } from "../lib/executive-brain/goal-manager";
import { listTasks } from "../lib/executive-brain/task-planner";
import { canonicalDependencyManager, canonicalMilestonePlanner, completeCanonicalPlanningTask, failCanonicalPlanningTask } from "../lib/architectural-consolidation";
import {
  assembleBusinessContextPackage,
  assembleCrossBusinessSummary,
  publishBusinessEvent,
  detectCrossBusinessIntent,
  buildBusinessIntelligenceUnavailableNote,
} from "../lib/business-intelligence";
import {
  listBrains,
  getBrain,
  serializeBrain,
  checkBrainHealth,
  getCognitiveHealthReport,
  listCapabilities,
  findCapabilities,
  listExtensionPoints,
  CAPABILITY_STATUSES,
  orchestrate,
  getRuntimeStates,
  runReasoningPipeline,
  getRecentDecisionRecords,
  getDecisionRecord,
  listReflectionHooks,
  REFLECTION_QUESTION_IDS,
  queryArtifacts,
  getArtifact,
  findSimilarDecisions,
  getCognitiveMemorySummary,
  COGNITIVE_RELATIONSHIP_TYPES,
  createRelationship,
  revokeRelationship,
  getRelationship,
  getRelationshipsFor,
  getRelationshipsFrom,
  getRelationshipsTo,
  getGraphNeighborhood,
  findPath,
  findRelatedKnowledge,
  findInfluencingDecisions,
  findProducedArtifacts,
  findSupportingArtifacts,
  getArtifactGraphStats,
  createCluster,
  getCluster,
  listClusters,
  archiveCluster,
  getClusterArtifacts,
  getClusterMembers,
  addArtifactToCluster,
  removeArtifactFromCluster,
  findClustersForArtifact,
} from "../lib/cognitive-foundation";

const router: IRouter = Router();

function postResponseBrainContext(userId: number, brainId: string, taskClassification: string, objective: string) {
  return {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      assignedBrainId: brainId,
      taskClassification,
      objective: objective.slice(0, 2_000),
      authority: {
        permissions: [`brain:${brainId}`],
        approvalIds: [],
        maxCostMicros: 100_000,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  };
}

// ─── ASH Brain v2.0 — Executive Brain Foundation (Phase 1.1) ───────────────
// New entry point that sits IN FRONT of the existing, unmodified
// /ai-orchestrator/stream endpoint. It never reimplements orchestration —
// it runs the Executive Brain phase (project/goal/task resolution), emits
// that plan as an SSE event, then forwards the request internally to the
// existing orchestrator stream and pipes its SSE output straight through.
//
// Flow: User -> Executive Brain -> Goal Manager -> Task Planner ->
//       existing AI Orchestrator -> OpenRouter -> existing Tool Execution.
//
// Fails open: if the Executive Brain phase throws, we log and forward the
// original request untouched so a bug here can never break chat.
router.post("/executive-brain/stream", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const schema = z.object({
    message: z.string().min(1).max(2000),
    history: z.array(z.object({
      role: z.enum(["user", "assistant"]),
      content: z.string(),
    })).optional().default([]),
    systemInstanceId: z.number().int().optional(),
    businessId: z.number().int().positive().optional(),
    agentMode: z.string().optional().default("fast"),
    businessType: z.string().nullish(),
    revenueGoal: z.string().nullish(),
    planMode: z.boolean().optional().default(false),
    // Business Context Isolation: explicit, opt-in-only Cross-Business
    // Analysis. Defaults to false — cross-business aggregation NEVER
    // happens unless this flag is set OR the user's own message clearly
    // asks to compare/aggregate across businesses (detectCrossBusinessIntent
    // below); both are "the user explicitly asked", never ambient/automatic.
    crossBusinessMode: z.boolean().optional().default(false),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const businessContext = parsed.data.businessId == null
    ? null
    : await resolveBusinessContext({ userId, businessId: parsed.data.businessId });
  if (parsed.data.businessId != null && !businessContext) {
    res.status(404).json({ error: "Business not found" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  const send = (event: object) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  let forwardMessage = parsed.data.message;
  let memoryProject: import("@workspace/db").AshProject | null = null;

  try {
    const crossBusinessMode = parsed.data.crossBusinessMode || detectCrossBusinessIntent(parsed.data.message);
    let businessIntelligenceContextNote = "";
    const mission = await runCanonicalCoreBrainMission({
      userId,
      message: parsed.data.message,
      history: parsed.data.history,
      systemInstanceId: parsed.data.systemInstanceId,
      businessId: businessContext?.businessId ?? null,
      businessType: parsed.data.businessType,
      revenueGoal: parsed.data.revenueGoal,
      crossBusinessMode,
      events: {
        onExecutive: async (executiveOutput, missionResolvedBusinessId) => {
          send({
            type: "brain_state",
            project: executiveOutput.project,
            goal: executiveOutput.goal,
            tasks: executiveOutput.tasks,
            isNewProject: executiveOutput.isNewProject,
          });
          memoryProject = executiveOutput.project;

          // Business Intelligence remains business-scoped and fail-open. The
          // canonical mission resolves the business boundary before invoking
          // downstream brains; this callback assembles the richer BI context
          // without delaying project/goal/task state behind research/memory.
          try {
            if (executiveOutput.project.systemInstanceId != null && missionResolvedBusinessId != null) {
              const intelligence = await assembleBusinessContextPackage({ businessId: missionResolvedBusinessId, userId });
              if (intelligence) {
                businessIntelligenceContextNote = intelligence.contextNote;
                send({
                  type: "business_intelligence_state",
                  businessId: intelligence.businessId,
                  lifecycleStage: intelligence.state.lifecycleStage,
                  healthScore: intelligence.state.health.overallScore,
                  reviewCount: intelligence.reviewCount,
                  highImpactConflictCount: intelligence.unresolvedConflicts.filter((conflict) => conflict.impactScore >= 70).length,
                });
              } else {
                businessIntelligenceContextNote = buildBusinessIntelligenceUnavailableNote("no business context package could be assembled");
              }
            }

            if (crossBusinessMode) {
              const summary = await assembleCrossBusinessSummary(userId);
              businessIntelligenceContextNote += summary.contextNote;
              send({ type: "cross_business_state", businessCount: summary.businessCount, businesses: summary.businesses });
            }
          } catch (err) {
            logger.warn({ err, userId, projectId: executiveOutput.project.id }, "Business Intelligence: context assembly failed — forwarding without BI context");
            businessIntelligenceContextNote = buildBusinessIntelligenceUnavailableNote("an internal error occurred while assembling business context");
          }
        },
        onPlanning: (planningOutput) => {
          send({
            type: "planning_state",
            milestones: planningOutput.milestones,
            nextTask: planningOutput.nextTask,
            decision: planningOutput.decision,
          });
        },
        onResearch: (researchOutput, researchType) => {
          send({
            type: "research_state",
            researchType,
            reusedExistingKnowledge: researchOutput.reusedExistingKnowledge,
            confidenceScore: researchOutput.confidenceScore,
          });
        },
      },
    });
    send({
      type: "canonical_cognitive_state",
      missionId: mission.missionId,
      invocations: mission.invocations.map((invocation) => ({ brainId: invocation.brainId, status: invocation.status })),
      failedBrains: mission.failedBrains,
      partialBrains: mission.partialBrains,
    });
    const brainResult = mission.executive;
    if (!brainResult) {
      throw new Error(mission.invocations.find((invocation) => invocation.brainId === "executive-brain")?.error?.message ?? "Canonical executive brain invocation failed");
    }

    const planningContextNote = mission.planningContextNote;
    const researchContextNote = mission.researchContextNote;
    const memoryContextNote = mission.memoryContextNote;
    if (!mission.planning && mission.failedBrains.includes("planning-engine")) {
      logger.warn({ userId }, "Planning Engine: canonical invocation failed — forwarding without planning context");
    }
    if (mission.researchType && !mission.research && mission.failedBrains.includes("research-knowledge-engine")) {
      logger.warn({ userId }, "Research Engine: canonical invocation failed — forwarding without research context");
    }
    if (!mission.memory && mission.failedBrains.includes("memory-engine")) {
      logger.warn({ userId }, "Memory Engine: canonical invocation failed — forwarding without memory context");
    }

    // Give the existing orchestrator situational awareness of the governed
    // multi-brain mission without changing its code or zod schema.
    forwardMessage = `${parsed.data.message}${brainResult.brainContextNote}${businessIntelligenceContextNote}${planningContextNote}${mission.validationContextNote}${researchContextNote}${memoryContextNote}${mission.selfImprovingContextNote}`;
  } catch (err) {
    logger.error({ err, userId }, "Executive Brain phase failed — forwarding request to orchestrator unchanged");
  }

  // Forward to the existing, untouched orchestrator and pipe its SSE stream
  // straight through to the client.
  try {
    const port = process.env["PORT"];
    const upstream = await fetch(`http://127.0.0.1:${port}/api/ai-orchestrator/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: req.headers["authorization"] ?? "",
        ...internalForwardHeaders(),
      },
      body: JSON.stringify({ ...parsed.data, message: forwardMessage }),
    });

    if (!upstream.ok || !upstream.body) {
      send({ type: "error", message: `Orchestrator forwarding failed (${upstream.status})` });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    let assistantReply = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      res.write(chunk);

      // Peek at the piped SSE stream (read-only side channel — never alters
      // what's written to the client) to capture the final assistant reply
      // for Auto Memory, without re-implementing the orchestrator's parsing.
      sseBuffer += chunk;
      const lines = sseBuffer.split("\n");
      sseBuffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const evt = JSON.parse(line.slice(6));
          if (evt?.type === "done" && typeof evt.content === "string") assistantReply = evt.content;
        } catch {
          // Not JSON or a partial line — ignore, this is best-effort.
        }
      }
    }
    res.end();

    // ─── Auto Memory (Phase 1.2): fire-and-forget, after the response has
    // already been sent — adds zero latency to the user and never blocks or
    // fails the request. No frontend involvement required.
    if (memoryProject && assistantReply) {
      void invokeBrain(memoryAutoCaptureImplementation(), {
        userId,
        project: memoryProject,
        userMessage: parsed.data.message,
        assistantReply,
      }, postResponseBrainContext(userId, "memory-engine", "auto-memory-capture", parsed.data.message))
        .then((result) => {
          if (result.status !== "completed") logger.warn({ userId, status: result.status, error: result.error?.message }, "Memory Engine: governed auto-memory capture did not complete");
        })
        .catch((err) => logger.warn({ err, userId }, "Memory Engine: governed auto-memory capture failed"));
    }
  } catch (err) {
    logger.error({ err, userId }, "Executive Brain: failed forwarding to orchestrator");
    send({ type: "error", message: "Failed to reach the orchestration pipeline" });
    res.end();
  }
});

// ─── Read/inspect endpoints ─────────────────────────────────────────────────

// Execute the explicit controlled Phase 05 business workflow for the authenticated owner.
// The client cannot choose userId/tenant scope; both are derived from the authenticated session.
router.post("/executive-brain/business-workflow", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const requestBody = (typeof req.body === "object" && req.body !== null) ? req.body as Record<string, unknown> : {};
  const { userId: _ignoredClientUserId, ...clientInput } = requestBody;
  const parsed = canonicalBusinessWorkflowClientInputSchema.safeParse(clientInput);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid canonical business workflow request",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
    return;
  }

  try {
    const workflow = await runCanonicalBusinessWorkflow({ ...parsed.data, userId }, {
      trustedUserId: userId,
      trustedTenantId: userId,
    });
    res.json(workflow);
  } catch (err) {
    if (err instanceof BrainAuthorityError) {
      res.status(403).json({ error: err.message });
      return;
    }
    logger.error({ err, userId }, "Canonical business workflow execution failed");
    res.status(500).json({ error: "Canonical business workflow execution failed" });
  }
});


// Execute the ASCENSION controlled end-to-end business lifecycle for the authenticated owner.
// The client cannot choose userId/tenant scope; both are derived from the authenticated session.
router.post("/executive-brain/controlled-business-lifecycle", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const requestBody = (typeof req.body === "object" && req.body !== null) ? req.body as Record<string, unknown> : {};
  const { userId: _ignoredClientUserId, ...clientInput } = requestBody;
  const parsed = controlledBusinessLifecycleClientInputSchema.safeParse(clientInput);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid controlled business lifecycle request",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
    return;
  }
  if ((parsed.data.businessId != null) === (parsed.data.newBusiness != null)) {
    res.status(400).json({ error: "Provide exactly one of businessId or newBusiness" });
    return;
  }

  try {
    const result = await invokeBrain(businessOperationsBrainImplementation(), {
      operation: "execute_controlled_business_lifecycle",
      userId,
      businessId: parsed.data.businessId,
      newBusiness: parsed.data.newBusiness,
      objective: parsed.data.objective,
      businessModel: parsed.data.businessModel,
      confirmSandboxOperations: parsed.data.confirmSandboxOperations,
      idempotencyKey: parsed.data.idempotencyKey,
    }, postResponseBrainContext(userId, "business-operations-brain", "controlled-business-lifecycle-execution", parsed.data.objective));
    res.status(result.status === "completed" ? 200 : 409).json(result);
  } catch (err) {
    if (err instanceof BrainAuthorityError) {
      res.status(403).json({ error: err.message });
      return;
    }
    logger.error({ err, userId }, "Controlled business lifecycle execution failed");
    res.status(500).json({ error: "Controlled business lifecycle execution failed" });
  }
});

// Execute the controlled Builder→Studio→creative→marketing composition for the authenticated owner.
// The workflow uses governed creative/marketing brain invocations and keeps publishing, paid media,
// production deployment and external analytics mutation disabled.
router.post("/executive-brain/controlled-creative-marketing", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const requestBody = (typeof req.body === "object" && req.body !== null) ? req.body as Record<string, unknown> : {};
  const { userId: _ignoredClientUserId, ...clientInput } = requestBody;
  const parsed = controlledCreativeMarketingClientInputSchema.safeParse(clientInput);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid controlled creative-marketing request",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
    return;
  }

  try {
    const result = await runControlledCreativeMarketingWorkflow({ ...parsed.data, userId }, {
      trustedUserId: userId,
      trustedTenantId: userId,
    });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof BrainAuthorityError) {
      res.status(403).json({ error: err.message });
      return;
    }
    logger.error({ err, userId }, "Controlled creative-marketing execution failed");
    res.status(500).json({ error: "Controlled creative-marketing execution failed" });
  }
});

// Execute durable concurrent controlled workloads across distinct authenticated-owner businesses.
// This composes the existing runtime scheduler and workers; it does not expose a second scheduler.
router.post("/executive-brain/multi-business-operations", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const requestBody = (typeof req.body === "object" && req.body !== null) ? req.body as Record<string, unknown> : {};
  const { userId: _ignoredClientUserId, ...clientInput } = requestBody;
  const parsed = multiBusinessOperationsClientInputSchema.safeParse(clientInput);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid multi-business operations request",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
    return;
  }

  try {
    const result = await invokeBrain(businessOperationsBrainImplementation(), {
      operation: "execute_multi_business_operations",
      userId,
      objective: parsed.data.objective,
      workloads: parsed.data.workloads,
      businessModel: parsed.data.businessModel,
      confirmSandboxOperations: parsed.data.confirmSandboxOperations,
      maxConcurrency: parsed.data.maxConcurrency,
      idempotencyKey: parsed.data.idempotencyKey,
    }, postResponseBrainContext(userId, "business-operations-brain", "multi-business-operations-execution", parsed.data.objective));
    res.status(result.status === "completed" ? 200 : 409).json(result);
  } catch (err) {
    if (err instanceof BrainAuthorityError) {
      res.status(403).json({ error: err.message });
      return;
    }
    logger.error({ err, userId }, "Multi-business operations execution failed");
    res.status(500).json({ error: "Multi-business operations execution failed" });
  }
});

router.get("/executive-brain/projects", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projects = await listProjects(userId);
  res.json({ projects });
});

router.get("/executive-brain/projects/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const project = await getProject(userId, projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const [goals, tasks] = await Promise.all([listGoals(projectId), listTasks(projectId)]);
  res.json({ project, goals, tasks });
});

router.get("/executive-brain/projects/:id/goals", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = Number(req.params.id);
  const project = await getProject(userId, projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  res.json({ goals: await listGoals(projectId) });
});

router.get("/executive-brain/projects/:id/tasks", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = Number(req.params.id);
  const project = await getProject(userId, projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  res.json({ tasks: await listTasks(projectId) });
});

router.get("/executive-brain/projects/:id/milestones", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = Number(req.params.id);
  const project = await getProject(userId, projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  res.json({ milestones: await canonicalMilestonePlanner.listMilestones(projectId) });
});

router.get("/executive-brain/projects/:id/readiness", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = Number(req.params.id);
  const project = await getProject(userId, projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  res.json({ tasks: await canonicalDependencyManager.classifyProjectTasks(projectId) });
});

// ─── Task outcome reporting (Phase 1.3) ────────────────────────────────────
// The natural hook for Plan Adaptation / Dependency unlocking / auto
// reprioritization: whatever calls the assigned engine for a task (build
// engine, browser agent, media gen, etc.) reports back here when it finishes
// or fails, so the Planning Engine can react. `task-planner.ts`'s
// `updateTaskStatus()` existed but was never wired to a route before this.
const taskOutcomeSchema = z.object({
  status: z.enum(["completed", "failed"]),
  result: z.unknown().optional(),
  errorMessage: z.string().optional(),
});

router.patch("/executive-brain/tasks/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const taskId = Number(req.params.id);
  if (!Number.isFinite(taskId)) {
    res.status(400).json({ error: "Invalid task id" });
    return;
  }

  const [task] = await db.select().from(ashTasksTable).where(eq(ashTasksTable.id, taskId));
  if (!task) {
    res.status(404).json({ error: "Task not found" });
    return;
  }
  const project = await getProject(userId, task.projectId);
  if (!project) {
    res.status(404).json({ error: "Task not found" });
    return;
  }

  const parsed = taskOutcomeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    if (parsed.data.status === "completed") {
      if (parsed.data.result !== undefined) {
        await db.update(ashTasksTable).set({ result: parsed.data.result }).where(eq(ashTasksTable.id, taskId));
      }
      const updated = await completeCanonicalPlanningTask({ taskId });
      if (project.systemInstanceId != null) {
        const [business] = await db
          .select({ id: businessesTable.id })
          .from(businessesTable)
          .where(and(eq(businessesTable.ownerId, userId), eq(businessesTable.systemInstanceId, project.systemInstanceId)))
          .limit(1);
        if (business) {
          void publishBusinessEvent({
            businessId: business.id,
            projectId: project.id,
            eventType: "task.completed",
            source: "executive_brain",
            payload: { description: `Project task completed: ${task.description}`, relatedObjects: { taskId, projectId: project.id } },
            dedupeKey: `task.completed:${taskId}`,
          });
        }
      }
      res.json({ task: updated, action: "completed" });
    } else {
      const { action, task: updated } = await failCanonicalPlanningTask({
        taskId,
        userId,
        errorMessage: parsed.data.errorMessage ?? "Task failed with no error message provided.",
      });
      res.json({ task: updated, action });
    }
  } catch (err) {
    logger.error({ err, userId, taskId }, "Planning Engine: failed to record task outcome");
    res.status(500).json({ error: "Failed to record task outcome" });
  }
});

const patchProjectSchema = z.object({
  status: z.enum(["active", "paused", "completed", "archived"]).optional(),
  currentPhase: z.string().optional(),
});

router.patch("/executive-brain/projects/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const projectId = Number(req.params.id);
  const project = await getProject(userId, projectId);
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const parsed = patchProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  if (Object.keys(parsed.data).length === 0) {
    res.json({ project });
    return;
  }
  const [updated] = await db
    .update(ashProjectsTable)
    .set(parsed.data)
    .where(and(eq(ashProjectsTable.id, projectId), eq(ashProjectsTable.userId, userId)))
    .returning();
  res.json({ project: updated });

  // ─── Learning on completion (Phase 1.2): fire-and-forget, after the
  // response is already sent — never blocks or fails the status update.
  if (updated && parsed.data.status === "completed" && project.status !== "completed") {
    const [goals, tasks] = await Promise.all([listGoals(projectId), listTasks(projectId)]);
    void invokeBrain(memoryCompletionLearningImplementation(), { userId, project: updated, goals, tasks }, postResponseBrainContext(userId, "memory-engine", "project-completion-learning", updated.objective ?? updated.name))
      .then((result) => {
        if (result.status !== "completed") logger.warn({ userId, projectId, status: result.status, error: result.error?.message }, "Memory Engine: governed completion learning did not complete");
      })
      .catch((err) => logger.warn({ err, userId, projectId }, "Memory Engine: governed completion learning failed"));
  }
  if (updated && updated.systemInstanceId != null) {
    const [business] = await db
      .select({ id: businessesTable.id })
      .from(businessesTable)
      .where(and(eq(businessesTable.ownerId, userId), eq(businessesTable.systemInstanceId, updated.systemInstanceId)))
      .limit(1);
    if (business) {
      void publishBusinessEvent({
        businessId: business.id,
        projectId: updated.id,
        eventType: parsed.data.status === "completed" ? "project.completed" : "project.updated",
        source: "executive_brain",
        payload: { description: `Project "${updated.name}" is now ${updated.status}.`, relatedObjects: { projectId: updated.id } },
        dedupeKey: `project.status:${updated.id}:${updated.status}:${updated.updatedAt.getTime()}`,
      });
    }
  }
});

// ─── Cognitive Foundation surfaces (Build 001) ──────────────────────────────
// Read-only registry/health endpoints. Registry contents are platform
// architecture metadata (no user data); auth is still required, consistent
// with every other /executive-brain route.

// List every registered Brain (cached health included; ?refresh=1 re-probes
// stale snapshots first).
router.get("/executive-brain/brains", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    if (req.query["refresh"] === "1") {
      await getCognitiveHealthReport({ maxAgeMs: 0 });
    }
    res.json({ brains: listBrains().map(serializeBrain) });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Foundation: failed to list brains");
    res.status(500).json({ error: "Failed to list brains" });
  }
});

// Aggregated health report across all Brains — the Executive Brain's
// system-wide observation surface. Uses the 30s snapshot cache unless
// ?refresh=1 forces fresh probes.
router.get("/executive-brain/health-report", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    const report = await getCognitiveHealthReport(req.query["refresh"] === "1" ? { maxAgeMs: 0 } : {});
    res.json(report);
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Foundation: failed to build health report");
    res.status(500).json({ error: "Failed to build cognitive health report" });
  }
});

// Detail for one Brain, with a fresh health probe for that Brain only.
router.get("/executive-brain/brains/:name", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const name = String(req.params["name"] ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
    res.status(400).json({ error: "Invalid brain name" });
    return;
  }
  const brain = getBrain(name);
  if (!brain) {
    res.status(404).json({ error: `No brain registered under "${name}"` });
    return;
  }
  try {
    const health = await checkBrainHealth(name);
    res.json({ brain: serializeBrain({ ...brain, lastHealth: health }) });
  } catch (err) {
    logger.error({ err, userId, brain: name }, "Cognitive Foundation: failed to load brain detail");
    res.status(500).json({ error: "Failed to load brain detail" });
  }
});

// Discoverable capability index. Filters: ?q= substring, ?brain= owner,
// ?status= implemented|partial|target|deferred.
const capabilityQuerySchema = z.object({
  q: z.string().max(200).optional(),
  brain: z.string().max(100).optional(),
  status: z.enum(CAPABILITY_STATUSES).optional(),
});

router.get("/executive-brain/capabilities", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  const parsed = capabilityQuerySchema.safeParse({
    q: typeof req.query["q"] === "string" ? req.query["q"] : undefined,
    brain: typeof req.query["brain"] === "string" ? req.query["brain"] : undefined,
    status: typeof req.query["status"] === "string" ? req.query["status"] : undefined,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  try {
    const filterParams = {
      ...(parsed.data.brain !== undefined ? { brain: parsed.data.brain } : {}),
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
    };
    const capabilities = parsed.data.q
      ? findCapabilities(parsed.data.q, filterParams)
      : listCapabilities(filterParams);
    res.json({ capabilities, total: capabilities.length });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Foundation: failed to list capabilities");
    res.status(500).json({ error: "Failed to list capabilities" });
  }
});

// Declared extension points (the nine future-intelligence seams plus any
// Brain-declared ones) and whatever providers have registered against them.
router.get("/executive-brain/extension-points", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    res.json({ extensionPoints: listExtensionPoints() });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Foundation: failed to list extension points");
    res.status(500).json({ error: "Failed to list extension points" });
  }
});

// ─── Build 003: Executive Reasoning endpoints ────────────────────────────────

// Run the full six-stage reasoning pipeline on demand. Returns the structured
// objective analysis, decision record, reasoning graph, and plain-English
// explanation — all derived from registry metadata, no AI call.
// Query: ?objective=<string> (required, max 500 chars)
const reasoningExplainSchema = z.object({
  objective: z.string().min(1).max(500),
});

router.get("/executive-brain/reasoning/explain", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = reasoningExplainSchema.safeParse({
    objective: typeof req.query["objective"] === "string" ? req.query["objective"] : undefined,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    const orchResult = orchestrate({ objective: parsed.data.objective });
    const reasoningResult = runReasoningPipeline(parsed.data.objective, orchResult);
    res.json({
      explanation: reasoningResult.explanation,
      objectiveAnalysis: reasoningResult.objectiveAnalysis,
      decisionRecordId: reasoningResult.decisionRecord.id,
      confidence: reasoningResult.objectiveAnalysis.confidence,
      stages: reasoningResult.pipelineStages.map((s) => ({
        stageId: s.stageId,
        confidence: s.confidence,
        durationMs: s.durationMs,
      })),
      reasonedAt: reasoningResult.reasonedAt,
    });
  } catch (err) {
    logger.error({ err, userId }, "Executive Reasoning: explain endpoint failed");
    res.status(500).json({ error: "Failed to run reasoning pipeline" });
  }
});

// Recent Decision Records — DB-backed (persistent across restarts), with
// in-memory ring buffer as hot fallback. Supports filtering by confidence,
// lifecycle status, and time range — the Historical Reasoning Service surface.
// Query: ?limit=<number> (default 20, max 100)
// Query: ?confidence=high|medium|low|unknown (optional)
// Query: ?lifecycle=active|archived|superseded|retired (optional)
// Query: ?from=<ISO date> ?to=<ISO date> (optional time window)
const decisionRecordsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  confidence: z.enum(["high", "medium", "low", "unknown"]).optional(),
  lifecycle: z.enum(["active", "archived", "superseded", "retired"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

router.get("/executive-brain/reasoning/records", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = decisionRecordsSchema.safeParse({
    limit: typeof req.query["limit"] === "string" ? req.query["limit"] : undefined,
    confidence: typeof req.query["confidence"] === "string" ? req.query["confidence"] : undefined,
    lifecycle: typeof req.query["lifecycle"] === "string" ? req.query["lifecycle"] : undefined,
    from: typeof req.query["from"] === "string" ? req.query["from"] : undefined,
    to: typeof req.query["to"] === "string" ? req.query["to"] : undefined,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    // Primary: DB query (persistent across restarts, supports full filter set)
    const artifacts = await queryArtifacts({
      userId,
      artifactType: "decision_record",
      ...(parsed.data.confidence ? { confidenceOverall: parsed.data.confidence } : {}),
      ...(parsed.data.lifecycle ? { lifecycleStatus: parsed.data.lifecycle } : {}),
      ...(parsed.data.from ? { fromTime: new Date(parsed.data.from) } : {}),
      ...(parsed.data.to ? { toTime: new Date(parsed.data.to) } : {}),
      limit: parsed.data.limit,
    });

    if (artifacts.length > 0) {
      res.json({ records: artifacts.map((a) => a.content), total: artifacts.length, source: "persistent" });
      return;
    }

    // Fallback: in-memory ring buffer (populated before first DB write completes,
    // or if DB is unavailable)
    const records = getRecentDecisionRecords(parsed.data.limit);
    res.json({ records, total: records.length, source: "cache" });
  } catch (err) {
    logger.error({ err, userId }, "Executive Reasoning: records endpoint failed");
    // Final fallback: ring buffer
    try {
      const records = getRecentDecisionRecords(parsed.data.limit);
      res.json({ records, total: records.length, source: "cache" });
    } catch {
      res.status(500).json({ error: "Failed to retrieve decision records" });
    }
  }
});

// Single Decision Record by id — tries DB first, then in-memory ring buffer.
router.get("/executive-brain/reasoning/records/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const id = String(req.params["id"] ?? "");
  if (!id) {
    res.status(400).json({ error: "Missing record id" });
    return;
  }
  try {
    // Try DB first (persistent)
    const artifact = await getArtifact(id);
    if (artifact) {
      res.json({ record: artifact.content, artifact, source: "persistent" });
      return;
    }
    // Fall back to in-memory ring buffer
    const record = getDecisionRecord(id);
    if (!record) {
      res.status(404).json({ error: `No decision record found with id "${id}"` });
      return;
    }
    res.json({ record, source: "cache" });
  } catch (err) {
    logger.error({ err, userId }, "Executive Reasoning: record detail endpoint failed");
    res.status(500).json({ error: "Failed to retrieve decision record" });
  }
});

// Find similar past decisions — Historical Reasoning Service.
// "Have I solved something similar before?" answered from persistent memory.
// Query: ?objective=<string> (required), ?limit=<number> (optional)
const similarDecisionsSchema = z.object({
  objective: z.string().min(1).max(500),
  limit: z.coerce.number().int().min(1).max(20).optional().default(5),
});

router.get("/executive-brain/reasoning/similar", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = similarDecisionsSchema.safeParse({
    objective: typeof req.query["objective"] === "string" ? req.query["objective"] : undefined,
    limit: typeof req.query["limit"] === "string" ? req.query["limit"] : undefined,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    const similar = await findSimilarDecisions(parsed.data.objective, userId, parsed.data.limit);
    res.json({
      objective: parsed.data.objective,
      similar: similar.map((a) => ({
        id: a.id,
        decision: (a.content as Record<string, unknown>)["decision"],
        confidence: a.confidenceOverall,
        brainsSelected: a.brainsSelected,
        objectiveText: a.objectiveText,
        createdAt: a.createdAt,
      })),
      total: similar.length,
    });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Memory: similar decisions query failed");
    res.status(500).json({ error: "Failed to find similar decisions" });
  }
});

// Cognitive Memory summary for the authenticated user — total decisions,
// confidence breakdown, unique Brain combinations encountered.
router.get("/executive-brain/reasoning/memory/summary", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    const summary = await getCognitiveMemorySummary(userId);
    res.json({ userId, ...summary });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Memory: summary query failed");
    res.status(500).json({ error: "Failed to retrieve cognitive memory summary" });
  }
});

// Reflection hooks — what questions are declared and which have handlers.
router.get("/executive-brain/reasoning/reflection-hooks", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    const hooks = listReflectionHooks();
    const questions = REFLECTION_QUESTION_IDS.map((id) => ({
      id,
      hooks: hooks.filter((h) => h.questionId === id),
    }));
    res.json({ questions, declaredCount: REFLECTION_QUESTION_IDS.length, registeredCount: hooks.length });
  } catch (err) {
    logger.error({ err, userId }, "Executive Reasoning: reflection-hooks endpoint failed");
    res.status(500).json({ error: "Failed to retrieve reflection hooks" });
  }
});

// ─── Build 002: Cognitive Orchestration endpoints ────────────────────────────

// Compute a collaboration plan for a given objective. Consumes the Brain
// Registry and Capability Registry to select relevant Brains, topologically
// sort them by dependency, and identify required capabilities — all from
// registry metadata with no AI call.
// Query: ?objective=<string> (required, max 500 chars)
// Query: ?require=<brain,brain> optional comma-separated required Brain names
// Query: ?exclude=<brain,brain> optional comma-separated Brain names to skip
const orchestrationPlanSchema = z.object({
  objective: z.string().min(1).max(500),
  require: z.string().max(500).optional(),
  exclude: z.string().max(500).optional(),
});

router.get("/executive-brain/orchestration/plan", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = orchestrationPlanSchema.safeParse({
    objective: typeof req.query["objective"] === "string" ? req.query["objective"] : undefined,
    require: typeof req.query["require"] === "string" ? req.query["require"] : undefined,
    exclude: typeof req.query["exclude"] === "string" ? req.query["exclude"] : undefined,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    const requireBrains = parsed.data.require
      ? parsed.data.require.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;
    const excludeBrains = parsed.data.exclude
      ? parsed.data.exclude.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;

    const result = orchestrate({
      objective: parsed.data.objective,
      ...(requireBrains ? { requireBrains } : {}),
      ...(excludeBrains ? { excludeBrains } : {}),
    });

    res.json({
      selectedBrains: result.selectedBrains,
      confidence: result.confidence,
      collaborationPlan: result.collaborationPlan,
      capabilityMap: result.capabilityMap,
      orchestratedAt: result.orchestratedAt,
    });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Orchestration: failed to build plan");
    res.status(500).json({ error: "Failed to build orchestration plan" });
  }
});

// Runtime state for every registered Brain: operational states (idle/busy/
// waiting/blocked/recovering/learning) driven by the orchestration layer, plus
// health-derived states (healthy/warning/degraded/offline) from Build 001.
router.get("/executive-brain/runtime-states", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    const brainNames = listBrains().map((b) => b.name);
    const states = getRuntimeStates(brainNames);
    res.json({ runtimeStates: states, total: states.length });
  } catch (err) {
    logger.error({ err, userId }, "Cognitive Orchestration: failed to get runtime states");
    res.status(500).json({ error: "Failed to get runtime states" });
  }
});

// ─── Cognitive Knowledge Graph — Relationship Endpoints (Build 005) ──────────

const createRelationshipSchema = z.object({
  sourceArtifactId: z.string().min(1),
  targetArtifactId: z.string().min(1),
  relationshipType: z.enum(COGNITIVE_RELATIONSHIP_TYPES),
  createdBy: z.string().min(1),
  creationReason: z.string().min(1).max(500),
  confidence: z.enum(["high", "medium", "low", "unknown"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// Create a typed, explainable relationship between two Cognitive Artifacts.
router.post("/executive-brain/graph/relationships", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = createRelationshipSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  try {
    const relationship = await createRelationship({ ...parsed.data, userId });
    res.status(201).json({ relationship });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Graph: create relationship failed");
    res.status(500).json({ error: "Failed to create relationship" });
  }
});

// Get all active edges (outbound + inbound) for a Cognitive Artifact.
// Query: ?direction=outbound|inbound|both (default: both)
// Query: ?types=derived_from,supports,... (comma-separated, optional)
router.get("/executive-brain/graph/artifacts/:id/relationships", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }

  const direction = (req.query["direction"] as string) ?? "both";
  const typesRaw = typeof req.query["types"] === "string" ? req.query["types"] : undefined;
  const types = typesRaw ? typesRaw.split(",").map((t) => t.trim()).filter(Boolean) : undefined;

  try {
    if (direction === "outbound") {
      const edges = await getRelationshipsFrom(artifactId, types);
      res.json({ artifactId, outbound: edges, inbound: [], totalEdges: edges.length });
    } else if (direction === "inbound") {
      const edges = await getRelationshipsTo(artifactId, types);
      res.json({ artifactId, outbound: [], inbound: edges, totalEdges: edges.length });
    } else {
      const { outbound, inbound } = await getRelationshipsFor(artifactId);
      const filteredOut = types ? outbound.filter((e) => types.includes(e.relationshipType)) : outbound;
      const filteredIn  = types ? inbound.filter((e) => types.includes(e.relationshipType))  : inbound;
      res.json({ artifactId, outbound: filteredOut, inbound: filteredIn, totalEdges: filteredOut.length + filteredIn.length });
    }
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Graph: get relationships failed");
    res.status(500).json({ error: "Failed to retrieve relationships" });
  }
});

// Soft-delete (revoke) a relationship edge.
router.delete("/executive-brain/graph/relationships/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const id = String(req.params["id"] ?? "");
  if (!id) { res.status(400).json({ error: "Missing relationship id" }); return; }

  try {
    const existing = await getRelationship(id);
    if (!existing) { res.status(404).json({ error: `Relationship "${id}" not found` }); return; }
    await revokeRelationship(id);
    res.json({ revoked: true, id });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Graph: revoke relationship failed");
    res.status(500).json({ error: "Failed to revoke relationship" });
  }
});

// Return the N-hop subgraph neighborhood of a Cognitive Artifact.
// Query: ?depth=1|2|3|4 (default 2, max 4)
// Query: ?direction=outbound|inbound|both (default both)
// Query: ?types=... (comma-separated relationship types, optional)
const neighborhoodSchema = z.object({
  depth: z.coerce.number().int().min(1).max(4).optional().default(2),
  direction: z.enum(["outbound", "inbound", "both"]).optional().default("both"),
  types: z.string().optional(),
});

router.get("/executive-brain/graph/artifacts/:id/neighborhood", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }

  const parsed = neighborhoodSchema.safeParse({
    depth: typeof req.query["depth"] === "string" ? req.query["depth"] : undefined,
    direction: typeof req.query["direction"] === "string" ? req.query["direction"] : undefined,
    types: typeof req.query["types"] === "string" ? req.query["types"] : undefined,
  });
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const types = parsed.data.types ? parsed.data.types.split(",").map((t) => t.trim()).filter(Boolean) : undefined;
  try {
    const neighborhood = await getGraphNeighborhood(artifactId, {
      maxDepth: parsed.data.depth,
      direction: parsed.data.direction,
      ...(types ? { relationshipTypes: types } : {}),
    });
    res.json(neighborhood);
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Graph: neighborhood traversal failed");
    res.status(500).json({ error: "Failed to traverse graph neighborhood" });
  }
});

// Graph statistics for a single artifact.
router.get("/executive-brain/graph/artifacts/:id/stats", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }
  try {
    const stats = await getArtifactGraphStats(artifactId);
    res.json({ artifactId, ...stats });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Graph: artifact stats failed");
    res.status(500).json({ error: "Failed to get artifact graph stats" });
  }
});

// ─── Knowledge Navigation Endpoints ──────────────────────────────────────────

// "What knowledge is related to this artifact?"
router.get("/executive-brain/graph/artifacts/:id/related", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }
  const typesRaw = typeof req.query["types"] === "string" ? req.query["types"] : undefined;
  const types = typesRaw ? typesRaw.split(",").map((t) => t.trim()).filter(Boolean) : undefined;
  try {
    const artifacts = await findRelatedKnowledge(artifactId, types);
    res.json({ artifactId, related: artifacts, total: artifacts.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Navigation: find related failed");
    res.status(500).json({ error: "Failed to find related knowledge" });
  }
});

// "What decisions influenced this artifact?"
router.get("/executive-brain/graph/artifacts/:id/influencing", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }
  try {
    const artifacts = await findInfluencingDecisions(artifactId);
    res.json({ artifactId, influencing: artifacts, total: artifacts.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Navigation: find influencing failed");
    res.status(500).json({ error: "Failed to find influencing decisions" });
  }
});

// "What did this artifact produce?"
router.get("/executive-brain/graph/artifacts/:id/produced", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }
  try {
    const artifacts = await findProducedArtifacts(artifactId);
    res.json({ artifactId, produced: artifacts, total: artifacts.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Navigation: find produced failed");
    res.status(500).json({ error: "Failed to find produced artifacts" });
  }
});

// "Which artifacts support this conclusion?"
router.get("/executive-brain/graph/artifacts/:id/supporting", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }
  try {
    const artifacts = await findSupportingArtifacts(artifactId);
    res.json({ artifactId, supporting: artifacts, total: artifacts.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Navigation: find supporting failed");
    res.status(500).json({ error: "Failed to find supporting artifacts" });
  }
});

// Find the shortest path between two Cognitive Artifacts in the graph.
// Query: ?to=<artifactId>&maxDepth=<1-6>
const findPathSchema = z.object({
  to: z.string().min(1),
  maxDepth: z.coerce.number().int().min(1).max(6).optional().default(4),
});

router.get("/executive-brain/graph/artifacts/:id/path", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const fromId = String(req.params["id"] ?? "");
  if (!fromId) { res.status(400).json({ error: "Missing source artifact id" }); return; }

  const parsed = findPathSchema.safeParse({
    to: typeof req.query["to"] === "string" ? req.query["to"] : undefined,
    maxDepth: typeof req.query["maxDepth"] === "string" ? req.query["maxDepth"] : undefined,
  });
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  try {
    const path = await findPath(fromId, parsed.data.to, parsed.data.maxDepth);
    res.json({
      from: fromId,
      to: parsed.data.to,
      path,
      found: path !== null,
      hops: path ? path.length - 1 : null,
    });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Graph: find path failed");
    res.status(500).json({ error: "Failed to find path" });
  }
});

// ─── Knowledge Clusters Endpoints ────────────────────────────────────────────

const createClusterSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  clusterType: z.enum(["manual", "auto"]).optional().default("manual"),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// Create a Knowledge Cluster.
router.post("/executive-brain/graph/clusters", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const parsed = createClusterSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const cluster = await createCluster({ ...parsed.data, userId });
    res.status(201).json({ cluster });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: create failed");
    res.status(500).json({ error: "Failed to create cluster" });
  }
});

// List all active clusters for the authenticated user.
router.get("/executive-brain/graph/clusters", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;
  try {
    const clusters = await listClusters(userId);
    res.json({ clusters, total: clusters.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: list failed");
    res.status(500).json({ error: "Failed to list clusters" });
  }
});

// Get a single cluster with its members.
router.get("/executive-brain/graph/clusters/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const clusterId = String(req.params["id"] ?? "");
  if (!clusterId) { res.status(400).json({ error: "Missing cluster id" }); return; }
  try {
    const [cluster, members] = await Promise.all([
      getCluster(clusterId),
      getClusterMembers(clusterId),
    ]);
    if (!cluster) { res.status(404).json({ error: `Cluster "${clusterId}" not found` }); return; }
    res.json({ cluster, members, memberCount: members.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: get failed");
    res.status(500).json({ error: "Failed to get cluster" });
  }
});

// Archive a cluster.
router.delete("/executive-brain/graph/clusters/:id", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const clusterId = String(req.params["id"] ?? "");
  if (!clusterId) { res.status(400).json({ error: "Missing cluster id" }); return; }
  try {
    const existing = await getCluster(clusterId);
    if (!existing) { res.status(404).json({ error: `Cluster "${clusterId}" not found` }); return; }
    await archiveCluster(clusterId);
    res.json({ archived: true, id: clusterId });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: archive failed");
    res.status(500).json({ error: "Failed to archive cluster" });
  }
});

// Add an artifact to a cluster.
const addMemberSchema = z.object({
  artifactId: z.string().min(1),
  membershipReason: z.string().min(1).max(300),
  addedBy: z.string().min(1),
});

router.post("/executive-brain/graph/clusters/:id/members", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const clusterId = String(req.params["id"] ?? "");
  if (!clusterId) { res.status(400).json({ error: "Missing cluster id" }); return; }

  const parsed = addMemberSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    await addArtifactToCluster(clusterId, parsed.data.artifactId, parsed.data.membershipReason, parsed.data.addedBy);
    res.status(201).json({ added: true, clusterId, artifactId: parsed.data.artifactId });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: add member failed");
    res.status(500).json({ error: "Failed to add artifact to cluster" });
  }
});

// Remove an artifact from a cluster.
router.delete("/executive-brain/graph/clusters/:id/members/:artifactId", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const clusterId = String(req.params["id"] ?? "");
  const artifactId = String(req.params["artifactId"] ?? "");
  if (!clusterId || !artifactId) { res.status(400).json({ error: "Missing cluster or artifact id" }); return; }
  try {
    await removeArtifactFromCluster(clusterId, artifactId);
    res.json({ removed: true, clusterId, artifactId });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: remove member failed");
    res.status(500).json({ error: "Failed to remove artifact from cluster" });
  }
});

// Get all artifacts in a cluster.
router.get("/executive-brain/graph/clusters/:id/artifacts", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const clusterId = String(req.params["id"] ?? "");
  if (!clusterId) { res.status(400).json({ error: "Missing cluster id" }); return; }
  try {
    const [cluster, artifacts] = await Promise.all([
      getCluster(clusterId),
      getClusterArtifacts(clusterId),
    ]);
    if (!cluster) { res.status(404).json({ error: `Cluster "${clusterId}" not found` }); return; }
    res.json({ clusterId, artifacts, total: artifacts.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: get artifacts failed");
    res.status(500).json({ error: "Failed to get cluster artifacts" });
  }
});

// Get all clusters an artifact belongs to.
router.get("/executive-brain/graph/artifacts/:id/clusters", async (req, res): Promise<void> => {
  const userId = await requireAuthActive(req, res);
  if (userId === null) return;

  const artifactId = String(req.params["id"] ?? "");
  if (!artifactId) { res.status(400).json({ error: "Missing artifact id" }); return; }
  try {
    const clusters = await findClustersForArtifact(artifactId);
    res.json({ artifactId, clusters, total: clusters.length });
  } catch (err) {
    logger.error({ err, userId }, "Knowledge Clusters: find clusters for artifact failed");
    res.status(500).json({ error: "Failed to find clusters for artifact" });
  }
});

export default router;
