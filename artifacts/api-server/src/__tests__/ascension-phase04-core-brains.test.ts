import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

vi.mock("../lib/openrouter", () => ({
  complete: vi.fn(),
  streamCompletion: vi.fn(),
}));

import {
  ashGoalsTable,
  ashKnowledgeEntriesTable,
  ashProjectMemoryTable,
  ashProjectsTable,
  ashTasksTable,
  businessesTable,
  db,
  systemInstancesTable,
  usersTable,
} from "@workspace/db";
import { complete as _complete } from "../lib/openrouter";
import { invokeBrain, type BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import {
  executiveBrainImplementation,
  memoryAutoCaptureImplementation,
  memoryCompletionLearningImplementation,
  memoryEngineImplementation,
  planningEngineImplementation,
  researchKnowledgeEngineImplementation,
  selfImprovingBrainImplementation,
  validationEngineImplementation,
  invokeSelfImprovingDistillationBrain,
  type CanonicalExecutiveOutput,
  type CanonicalMemoryOutput,
  type CanonicalPlanningOutput,
  type CanonicalResearchOutput,
  type CanonicalSelfImprovingOutput,
  type CanonicalValidationOutput,
} from "../lib/cognitive-foundation/canonical-brain-implementations";
import { runCanonicalCoreBrainMission } from "../lib/cognitive-foundation/canonical-mission";

let userId = 0;
const mockComplete = vi.mocked(_complete);

beforeEach(async () => {
  process.env.OPENROUTER_API_KEY ??= "test-key";
  mockComplete.mockReset();
  mockComplete.mockResolvedValue({
    content: JSON.stringify({
      decision: "proceed",
      goalAlignmentScore: 85,
      confidenceScore: 85,
      riskLevel: "low",
      risks: [],
      requiredResources: [],
      selectedPath: "Execute the validated next step.",
      reasoning: "Deterministic test decision.",
    }),
    model: "test/model",
    promptTokens: 1,
    completionTokens: 1,
    totalTokens: 2,
    estimatedCost: "0.000001",
  });
  initializeCognitiveFoundation();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const [user] = await db.insert(usersTable).values({
    email: `phase04-${stamp}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  userId = user.id;
});

afterEach(async () => {
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
  userId = 0;
});

async function invokeCanonical<TInput, TOutput>(
  implementation: BrainImplementation<TInput, TOutput>,
  input: TInput,
  classification: string,
  externalSideEffectsAllowed = false,
) {
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      assignedBrainId: implementation.definition.name,
      taskClassification: classification,
      objective: `Phase 04 ${classification}`,
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros: 1_000_000,
        externalSideEffectsAllowed,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  });
}

async function insertScaffold(description = "Prepare the next launch checklist") {
  const [project] = await db.insert(ashProjectsTable).values({
    userId,
    name: "Phase 04 validation project",
    objective: description,
  }).returning();
  const [goal] = await db.insert(ashGoalsTable).values({
    projectId: project.id,
    goalText: description,
    status: "active",
    priority: "high",
  }).returning();
  const [task] = await db.insert(ashTasksTable).values({
    projectId: project.id,
    goalId: goal.id,
    description,
    status: "pending",
    priority: "high",
    assignedEngine: "manual",
  }).returning();
  return { project, goal, task };
}

async function seedReusableMarketKnowledge(objective: string) {
  await db.insert(ashKnowledgeEntriesTable).values({
    userId,
    ownerUserId: userId,
    category: "market_research",
    title: "Digital planner market research",
    content: "Digital planners serve productivity buyers who want reusable planning systems.",
    tags: ["digital planner", "productivity"],
    keyFindings: ["Reusability is a core buyer benefit"],
    confidenceScore: 90,
    lastAccessedAt: new Date(),
  });
  return objective;
}

describe("ASCENSION Phase 04 canonical core-brain implementations", () => {
  it("executes the Executive Brain independently through the governed envelope", async () => {
    const result = await invokeCanonical(executiveBrainImplementation(), {
      userId,
      message: "Prepare a simple launch checklist",
      history: [],
      planningMode: "deterministic",
      includeCognitiveCycle: false,
    }, "executive-request-resolution");

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalExecutiveOutput;
    expect(output.project.userId).toBe(userId);
    expect(output.tasks.length).toBeGreaterThan(0);
    expect(output.brainContextNote).toContain("EXECUTIVE BRAIN");
    expect(result.validationResults[0]?.status).toBe("passed");
  });

  it("executes the Planning Engine independently through the governed envelope", async () => {
    const scaffold = await insertScaffold();
    const result = await invokeCanonical(planningEngineImplementation(), {
      userId,
      project: scaffold.project,
      goal: scaffold.goal,
      tasks: [scaffold.task],
      isNewProject: true,
    }, "planning-and-readiness");

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalPlanningOutput;
    expect(output.tasks.length).toBeGreaterThan(0);
    expect(typeof output.contextNote).toBe("string");
    expect(result.validationResults[0]?.summary).toContain("Planned");
  });

  it("executes the Validation Engine independently and enforces task ownership", async () => {
    const scaffold = await insertScaffold();
    const result = await invokeCanonical(validationEngineImplementation(), {
      userId,
      taskId: scaffold.task.id,
      systemInstanceId: null,
    }, "task-readiness-validation");

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalValidationOutput;
    expect(output.taskId).toBe(scaffold.task.id);
    expect(typeof output.ok).toBe("boolean");
    expect(Array.isArray(output.issues)).toBe(true);

    const [otherUser] = await db.insert(usersTable).values({
      email: `phase04-other-${Date.now()}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning({ id: usersTable.id });
    try {
      const denied = await invokeBrain(validationEngineImplementation(), {
        userId: otherUser.id,
        taskId: scaffold.task.id,
        systemInstanceId: null,
      }, {
        task: {
          taskId: randomUUID(),
          tenantId: otherUser.id,
          userId: otherUser.id,
          assignedBrainId: "validation-engine",
          taskClassification: "task-readiness-validation",
          objective: "Cross-user validation must fail",
          authority: { permissions: ["brain:validation-engine"], approvalIds: [] },
        },
        trustedUserId: otherUser.id,
        trustedTenantId: otherUser.id,
      });
      expect(denied.status).toBe("failed");
      expect(denied.error?.message).toContain("not owned");
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, otherUser.id));
    }
  });

  it("executes the Memory Engine independently through the governed envelope", async () => {
    const scaffold = await insertScaffold();
    const result = await invokeCanonical(memoryEngineImplementation(), {
      userId,
      message: "What is the current objective?",
      project: scaffold.project,
      goal: scaffold.goal,
      tasks: [scaffold.task],
      history: [],
      businessId: null,
      crossBusinessMode: false,
    }, "relevant-memory-retrieval");

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalMemoryOutput;
    expect(output.working).toBeTruthy();
    expect(typeof output.contextNote).toBe("string");
    expect(result.validationResults[0]?.summary).toContain("Retrieved");

    const forged = await invokeCanonical(memoryEngineImplementation(), {
      userId,
      message: "Read this project memory",
      project: { ...scaffold.project, userId: userId + 9999 },
      goal: scaffold.goal,
      tasks: [scaffold.task],
      history: [],
      businessId: null,
      crossBusinessMode: false,
    }, "relevant-memory-retrieval");
    expect(forged.status).toBe("failed");
    expect(forged.error?.message).toContain("project scope");
  });

  it("executes the Research and Knowledge Engine independently through knowledge reuse", async () => {
    const objective = "Market research for selling digital planners";
    await seedReusableMarketKnowledge(objective);
    const result = await invokeCanonical(researchKnowledgeEngineImplementation(), {
      userId,
      projectId: null,
      researchType: "market",
      objective,
    }, "research-and-knowledge-synthesis", true);

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalResearchOutput;
    expect(output.reusedExistingKnowledge).toBe(true);
    expect(output.summary).toContain("Digital planners");
    expect(output.contextNote).toContain("RESEARCH");
  });

  it("executes the Self-Improving Brain independently through governed lesson retrieval", async () => {
    const result = await invokeCanonical(selfImprovingBrainImplementation(), {
      operation: "retrieve",
      goalText: "build a digital planner business",
      limit: 3,
    }, "lesson-retrieval");

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalSelfImprovingOutput;
    expect(output.operation).toBe("retrieve");
    expect(Array.isArray(output.lessons)).toBe(true);
    expect(output.formattedNote).toContain("ASH LEARNED PATTERNS");
  });

  it("executes a working six-brain canonical mission with chained outputs", async () => {
    const objective = "Market research for selling digital planners";
    await seedReusableMarketKnowledge(objective);

    const eventOrder: string[] = [];
    const mission = await runCanonicalCoreBrainMission({
      userId,
      message: objective,
      history: [],
      planningMode: "deterministic",
      includeCognitiveCycle: false,
      events: {
        onExecutive: () => { eventOrder.push("executive"); },
        onPlanning: () => { eventOrder.push("planning"); },
        onValidation: () => { eventOrder.push("validation"); },
        onResearch: () => { eventOrder.push("research"); },
        onMemory: () => { eventOrder.push("memory"); },
        onSelfImproving: () => { eventOrder.push("self-improving"); },
      },
    });

    expect(mission.executive).not.toBeNull();
    expect(mission.planning).not.toBeNull();
    expect(mission.validation).not.toBeNull();
    expect(mission.research).not.toBeNull();
    expect(mission.memory).not.toBeNull();
    expect(mission.selfImproving).not.toBeNull();
    expect(mission.research?.reusedExistingKnowledge).toBe(true);
    expect(mission.failedBrains).toEqual([]);
    expect(eventOrder).toEqual(["executive", "planning", "validation", "research", "memory", "self-improving"]);

    const brainIds = mission.invocations.map((invocation) => invocation.brainId);
    for (const brainId of [
      "executive-brain",
      "planning-engine",
      "validation-engine",
      "research-knowledge-engine",
      "memory-engine",
      "self-improving-brain",
    ]) {
      expect(brainIds).toContain(brainId);
    }
    expect(mission.invocations.every((invocation) => invocation.status === "completed" || invocation.status === "partial")).toBe(true);
    expect(mission.invocations.every((invocation) => invocation.output !== undefined)).toBe(true);
  }, 60_000);

  it("rejects a canonical mission scoped to another user's business", async () => {
    const [otherUser] = await db.insert(usersTable).values({
      email: `phase04-owner-${Date.now()}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning({ id: usersTable.id });
    try {
      const [foreignBusiness] = await db.insert(businessesTable).values({
        ownerId: otherUser.id,
        name: "Foreign business",
        businessType: "saas",
      }).returning({ id: businessesTable.id });
      await expect(runCanonicalCoreBrainMission({
        userId,
        businessId: foreignBusiness.id,
        message: "Prepare a simple launch checklist",
        history: [],
        planningMode: "deterministic",
        includeCognitiveCycle: false,
      })).rejects.toThrow("not owned");
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, otherUser.id));
    }
  });


  it("rejects a canonical mission scoped to another user's system instance", async () => {
    const [otherUser] = await db.insert(usersTable).values({
      email: `phase04-system-owner-${Date.now()}@test.internal`,
      role: "USER",
      membershipStatus: "active",
      membershipTier: "starter",
    }).returning({ id: usersTable.id });
    try {
      const [foreignSystem] = await db.insert(systemInstancesTable).values({
        userId: otherUser.id,
        name: "Foreign system",
      }).returning({ id: systemInstancesTable.id });
      await expect(runCanonicalCoreBrainMission({
        userId,
        systemInstanceId: foreignSystem.id,
        message: "Prepare a simple launch checklist",
        history: [],
        planningMode: "deterministic",
        includeCognitiveCycle: false,
      })).rejects.toThrow("system-instance scope is not owned");
    } finally {
      await db.delete(usersTable).where(eq(usersTable.id, otherUser.id));
    }
  });


  it("executes governed memory write and completion-learning operations", async () => {
    const scaffold = await insertScaffold("Complete a small launch project");

    mockComplete.mockResolvedValueOnce({
      content: JSON.stringify([{ layer: "project", category: "decision", title: "Launch checklist decision", content: "The user decided to prepare a launch checklist first.", tags: ["launch"], importanceScore: 80, confidenceScore: 90 }]),
      model: "test/model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      estimatedCost: "0.000001",
    });
    const captureResult = await invokeCanonical(memoryAutoCaptureImplementation(), {
      userId,
      project: scaffold.project,
      userMessage: "I want to prepare the launch checklist first",
      assistantReply: "Understood — I will prioritize the launch checklist.",
    }, "auto-memory-capture");
    expect(captureResult.status).toBe("completed");
    const captureOutput = captureResult.output as { extractionFailed: boolean; extractedCount: number; eligibleCount: number; persistedCount: number };
    expect(captureOutput).toMatchObject({ extractionFailed: false, eligibleCount: 1, persistedCount: 1 });
    const projectMemoryRows = await db.select().from(ashProjectMemoryTable).where(eq(ashProjectMemoryTable.projectId, scaffold.project.id));
    expect(projectMemoryRows.some((row) => row.content.includes("launch checklist first"))).toBe(true);

    mockComplete.mockResolvedValueOnce({
      content: JSON.stringify({ lessonsLearned: "Small scopes complete faster.", successfulStrategies: "Checklist-first execution.", failuresToAvoid: "Unscoped work.", recommendations: "Keep milestones small." }),
      model: "test/model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      estimatedCost: "0.000001",
    });
    const learningResult = await invokeCanonical(memoryCompletionLearningImplementation(), {
      userId,
      project: scaffold.project,
      goals: [scaffold.goal],
      tasks: [scaffold.task],
    }, "project-completion-learning");
    expect(learningResult.status).toBe("completed");
    const knowledgeRows = await db.select().from(ashKnowledgeEntriesTable).where(eq(ashKnowledgeEntriesTable.userId, userId));
    expect(knowledgeRows.some((row) => row.category === "project_retrospective" && row.content.includes("Small scopes complete faster"))).toBe(true);
    expect(String(mockComplete.mock.calls[1]?.[0]?.routingProfile ?? "")).toBe("structured_data_extraction");
  });


  it("executes deterministic self-improving distillation through the governed system-scope envelope", async () => {
    const result = await invokeSelfImprovingDistillationBrain(`test-distill-${randomUUID()}`);
    expect(["completed", "partial"]).toContain(result.status);
    expect(result.brainId).toBe("self-improving-brain");
    const output = result.output as CanonicalSelfImprovingOutput;
    expect(output.operation).toBe("distill");
    expect(output.distilled?.scanned).toBeGreaterThanOrEqual(0);
    expect(output.distilled?.lessons).toBeGreaterThanOrEqual(0);
  });

});
