import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

vi.mock("../lib/openrouter", () => ({
  complete: vi.fn(),
  streamCompletion: vi.fn(),
}));

import {
  ashKnowledgeEntriesTable,
  ashLessonsTable,
  ashProjectsTable,
  ashTasksTable,
  auditTrailEntriesTable,
  businessesTable,
  db,
  systemInstancesTable,
  usersTable,
} from "@workspace/db";
import { complete as mockedComplete } from "../lib/openrouter";
import { initializeCognitiveFoundation, listBrains } from "../lib/cognitive-foundation";
import { invokeBrain, type BrainImplementation } from "../lib/cognitive-foundation/brain-invocation";
import {
  planningEngineImplementation,
  selfImprovingBrainImplementation,
  validationEngineImplementation,
} from "../lib/cognitive-foundation/canonical-brain-implementations";
import { addProjectMemory } from "../lib/memory-engine/project-memory";
import { upsertLongTermMemory } from "../lib/memory-engine/long-term-memory";
import { decayStaleKnowledge } from "../lib/memory-engine/maintenance";
import { findReusableKnowledge } from "../lib/research-engine/knowledge-lookup";
import { saveOrUpdateKnowledgeMemory } from "../lib/research-engine/knowledge-writer";
import { listMultiSourceProviders, rankSearchProviders, searchWebForResearch } from "../lib/search-providers";
import { tavilySearchProvider } from "../lib/search-providers/providers/tavily-provider";
import { serperSearchProvider } from "../lib/search-providers/providers/serper-provider";
import { perplexitySearchProvider } from "../lib/search-providers/providers/perplexity-provider";

let userId = 0;
const lessonIds: number[] = [];
const completeMock = vi.mocked(mockedComplete);

function decisionResponse(decision: "proceed" | "hold" | "escalate" = "proceed", riskLevel: "low" | "medium" | "high" = "low") {
  return {
    content: JSON.stringify({
      decision,
      goalAlignmentScore: 85,
      confidenceScore: 82,
      riskLevel,
      risks: decision === "escalate" ? ["The execution consequence is uncertain and requires owner review."] : [],
      requiredResources: [],
      selectedPath: decision === "escalate" ? "Pause for explicit owner approval." : "Execute the validated next step.",
      reasoning: "Controlled Phase F test decision.",
    }),
    model: "test/model",
    promptTokens: 1,
    completionTokens: 1,
    totalTokens: 2,
    estimatedCost: "0.000001",
  };
}

beforeEach(async () => {
  process.env.OPENROUTER_API_KEY ??= "test-key";
  completeMock.mockReset();
  completeMock.mockResolvedValue(decisionResponse());
  initializeCognitiveFoundation();
  const [user] = await db.insert(usersTable).values({
    email: `phasef-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "operator",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  userId = user!.id;
});

afterEach(async () => {
  if (lessonIds.length) {
    await db.delete(ashLessonsTable).where(inArray(ashLessonsTable.id, lessonIds.splice(0)));
  }
  if (userId) await db.delete(usersTable).where(eq(usersTable.id, userId));
  userId = 0;
});

async function invokeCanonical<TInput, TOutput>(
  implementation: BrainImplementation<TInput, TOutput>,
  input: TInput,
  classification: string,
) {
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      assignedBrainId: implementation.definition.name,
      taskClassification: classification,
      objective: `Phase F ${classification}`,
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros: 1_000_000,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  });
}

async function insertProject(input: { name?: string; objective?: string; systemInstanceId?: number | null } = {}) {
  const [project] = await db.insert(ashProjectsTable).values({
    userId,
    name: input.name ?? "Phase F project",
    objective: input.objective ?? "Coordinate a controlled supplier launch",
    systemInstanceId: input.systemInstanceId ?? null,
  }).returning();
  return project!;
}

async function insertTask(projectId: number, description: string, priority: "low" | "medium" | "high" | "critical" = "high") {
  const [task] = await db.insert(ashTasksTable).values({
    projectId,
    description,
    status: "pending",
    priority,
    assignedEngine: "manual",
  }).returning();
  return task!;
}

describe("ASCENSION final Phase F brain completion", () => {
  it("consults lessons, aggregates risk, escalates structurally and coordinates across projects", async () => {
    const [system] = await db.insert(systemInstancesTable).values({
      userId,
      name: "Phase F controlled system",
    }).returning({ id: systemInstancesTable.id });
    const [business] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: "Phase F controlled business",
      businessType: "controlled_service",
      systemInstanceId: system!.id,
      status: "active",
    }).returning({ id: businessesTable.id });
    expect(business!.id).toBeGreaterThan(0);

    const project = await insertProject({ systemInstanceId: system!.id });
    const task = await insertTask(project.id, "Contact the supplier and confirm controlled launch contract terms");
    await addProjectMemory({
      projectId: project.id,
      type: "lesson_learned",
      title: "Prior supplier launch lesson",
      content: "Lesson: supplier launch failed previously when contract boundaries were not confirmed before execution.",
      importanceScore: 80,
    });
    await upsertLongTermMemory({
      userId,
      systemInstanceId: system!.id,
      category: "preference",
      title: "Supplier confirmation preference",
      content: "Confirm supplier obligations before launch execution.",
      tags: ["supplier", "launch"],
      importanceScore: 70,
      confidenceScore: 90,
    });

    const otherProject = await insertProject({ name: "Competing controlled project", objective: "Run a parallel controlled operations plan" });
    await insertTask(otherProject.id, "Prepare the competing controlled operations review", "critical");

    completeMock.mockReset();
    completeMock.mockResolvedValue(decisionResponse("escalate", "high"));
    const result = await invokeCanonical(planningEngineImplementation(), {
      userId,
      project,
      goal: null,
      tasks: [task],
      isNewProject: false,
    }, "planning-and-readiness");

    expect(result.status).toBe("completed");
    expect(planningEngineImplementation().authorizedToolReferences).toContain("planning-engine/structural-approval-escalation");
    expect(planningEngineImplementation().authorizedToolReferences).toContain("planning-engine/cross-project-coordination");
    const output = result.output as any;
    expect(output.learningEvidence.projectLessonCount).toBeGreaterThan(0);
    expect(output.learningEvidence.consultedLessons.join(" ")).toContain("supplier launch failed");
    expect(output.aggregatedRisk.level).toBe("high");
    expect(output.aggregatedRisk.requiresApproval).toBe(true);
    expect(output.approvalEscalation.required).toBe(true);
    expect(output.approvalEscalation.structural).toBe(true);
    expect(output.approvalEscalation.approvalId).toBeGreaterThan(0);
    expect(output.nextTask.status).toBe("blocked");
    expect(output.crossProjectCoordination.projectsEvaluated).toBe(1);
    expect(output.crossProjectCoordination.competingHighPriorityTasks).toBe(1);
    expect(output.crossProjectCoordination.recommendation).toBe("rebalance_attention");
    expect(output.contextNote).toContain("VERIFIED LESSONS CONSULTED");
    expect(output.contextNote).toContain("AGGREGATE RISK");
    expect(output.contextNote).toContain("APPROVAL ESCALATION");
    expect(output.contextNote).toContain("CROSS-PROJECT COORDINATION");

    const auditRows = await db.select().from(auditTrailEntriesTable).where(and(
      eq(auditTrailEntriesTable.ownerUserId, userId),
      inArray(auditTrailEntriesTable.recordTable, ["ash_project_memory", "user_memory"]),
    ));
    expect(auditRows.some((row) => row.recordTable === "ash_project_memory" && row.action === "create")).toBe(true);
    expect(auditRows.some((row) => row.recordTable === "user_memory" && row.action === "create")).toBe(true);
  }, 30_000);

  it("actively decays stale knowledge with governed revalidation metadata", async () => {
    const old = new Date(Date.now() - 50 * 24 * 60 * 60 * 1000);
    const [entry] = await db.insert(ashKnowledgeEntriesTable).values({
      userId,
      ownerUserId: userId,
      sourceEngine: "phasef_test",
      category: "market_research",
      title: "Old controlled market research",
      content: "Controlled market evidence that should decay with age.",
      confidenceScore: 80,
      importanceScore: 60,
      updatedAt: old,
      createdAt: old,
    }).returning();

    const decayed = await decayStaleKnowledge(new Date(), { userId });
    expect(decayed).toBeGreaterThanOrEqual(1);
    const [updated] = await db.select().from(ashKnowledgeEntriesTable).where(eq(ashKnowledgeEntriesTable.id, entry!.id));
    expect(updated!.confidenceScore).toBeLessThan(80);
    const lifecycle = (updated!.metadata as any).lifecycle;
    expect(lifecycle.decayState).toBe("stale");
    expect(lifecycle.requiresRevalidation).toBe(true);
    expect(lifecycle.evidenceUpdatedAt).toBe(old.toISOString());
    const reuse = await findReusableKnowledge({ userId, researchType: "market", objective: "Old controlled market research" });
    expect(reuse.reusable).toBeNull();

    const rewrite = await saveOrUpdateKnowledgeMemory({
      userId,
      sourceProjectId: null,
      researchType: "market",
      summary: {
        title: "Old controlled market research",
        summary: "Fresh controlled market evidence replacing the decayed report.",
        keyFindings: ["Fresh controlled evidence is reusable after revalidation."],
        tags: ["controlled", "revalidated"],
        confidenceScore: 82,
      },
      sources: [{ label: "controlled revalidation evidence", reliability: 90, reasoning: "focused lifecycle test" }],
      existingEntryId: entry!.id,
    });
    expect(rewrite.action).toBe("updated");
    const reuseAfterRevalidation = await findReusableKnowledge({ userId, researchType: "market", objective: "Old controlled market research" });
    expect(reuseAfterRevalidation.reusable?.id).toBe(entry!.id);
    expect((reuseAfterRevalidation.reusable!.metadata as any).lifecycle.requiresRevalidation).toBe(false);
    expect((reuseAfterRevalidation.reusable!.metadata as any).lifecycle.decayState).toBe("revalidated");

    const auditRows = await db.select().from(auditTrailEntriesTable).where(and(
      eq(auditTrailEntriesTable.ownerUserId, userId),
      eq(auditTrailEntriesTable.recordTable, "ash_knowledge_entries"),
      eq(auditTrailEntriesTable.recordId, entry!.id),
      eq(auditTrailEntriesTable.action, "update"),
    ));
    expect(auditRows.length).toBeGreaterThan(0);
  });

  it("ranks search providers adaptively by query topic before fallback selection", () => {
    const academic = rankSearchProviders("academic research paper about durable execution systems", listMultiSourceProviders());
    expect(["crossref", "semantic_scholar"]).toContain(academic[0]!.id);

    const technology = rankSearchProviders("github repository sdk documentation for browser automation", listMultiSourceProviders());
    expect(technology[0]!.id).toBe("github");

    const government = rankSearchProviders("government public data census dataset", listMultiSourceProviders());
    expect(government[0]!.id).toBe("data_gov");

    const cybersecurity = rankSearchProviders("security architecture for browser automation", listMultiSourceProviders());
    expect(cybersecurity[0]!.id).not.toBe("sec_edgar");

    const financial = rankSearchProviders("sec filing 10-k public company evidence", listMultiSourceProviders());
    expect(financial[0]!.id).toBe("sec_edgar");
  });

  it("uses measured provider outcomes for adaptive research fallback ordering", async () => {
    const availabilitySpies = [
      vi.spyOn(tavilySearchProvider, "isAvailable").mockReturnValue(true),
      vi.spyOn(serperSearchProvider, "isAvailable").mockReturnValue(true),
      vi.spyOn(perplexitySearchProvider, "isAvailable").mockReturnValue(true),
    ];
    const searchSpies = [
      vi.spyOn(tavilySearchProvider, "search").mockResolvedValue({ content: " ", provider: "tavily" }),
      vi.spyOn(serperSearchProvider, "search").mockRejectedValue(new Error("controlled outage")),
      vi.spyOn(perplexitySearchProvider, "search").mockResolvedValue({ content: "controlled evidence", provider: "perplexity", results: [{ url: "https://controlled.example/evidence" }] }),
    ];
    try {
      const result = await searchWebForResearch("controlled market research evidence", { userId });
      expect(result.provider).toBe("perplexity");
      const reranked = rankSearchProviders("controlled market research evidence", [tavilySearchProvider, serperSearchProvider, perplexitySearchProvider]);
      expect(reranked[0]!.id).toBe("perplexity");
    } finally {
      for (const spy of [...availabilitySpies, ...searchSpies]) spy.mockRestore();
    }
  });

  it("narrates verified lessons through the centralized inference pathway with honest fallback structure", async () => {
    const scopeKey = `phasef-${randomUUID()}`;
    const [lesson] = await db.insert(ashLessonsTable).values({
      scopeType: "niche",
      scopeKey,
      scopeLabel: "digital planner controlled niche",
      sampleSize: 4,
      successCount: 3,
      outcome: "proven",
      summary: "Across 4 digital planner controlled businesses, 3 earned real revenue. This is a proven controlled pattern.",
      confidence: 80,
    }).returning({ id: ashLessonsTable.id });
    lessonIds.push(lesson!.id);

    completeMock.mockReset();
    completeMock.mockResolvedValue({
      content: JSON.stringify({ narrative: "Verified evidence across 4 controlled samples favors the digital planner pattern, while preserving uncertainty and prohibiting income guarantees." }),
      model: "test/model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      estimatedCost: "0.000001",
    });

    const result = await invokeCanonical(selfImprovingBrainImplementation(), {
      operation: "narrate",
      goalText: "digital planner controlled niche",
      limit: 3,
    }, "lesson-retrieval");

    expect(result.status).toBe("completed");
    expect(selfImprovingBrainImplementation().authorizedToolReferences).toContain("openrouter/lesson-narration");
    const output = result.output as any;
    expect(output.aiNarrationUsed).toBe(true);
    expect(output.narrative).toContain("4 controlled samples");
    expect(output.narrative).not.toContain("guaranteed income");
  });

  it("uses bounded centralized inference to require clarification for ambiguous tasks", async () => {
    const project = await insertProject();
    const task = await insertTask(project.id, "fix it");
    completeMock.mockReset();
    completeMock.mockResolvedValue({
      content: JSON.stringify({ requiresClarification: true, clarifyingQuestion: "What exact asset or defect should be fixed?", concreteDeliverable: false, reason: "No target is identified." }),
      model: "test/model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      estimatedCost: "0.000001",
    });

    const result = await invokeCanonical(validationEngineImplementation(), {
      userId,
      taskId: task.id,
      systemInstanceId: null,
    }, "task-readiness-validation");
    expect(result.status).toBe("completed");
    const output = result.output as any;
    expect(output.ok).toBe(false);
    expect(output.issues.some((issue: any) => issue.ruleId === "ambiguous_requirement_resolution" && issue.reason.includes("What exact asset"))).toBe(true);
  });

  it("registers all 25 specialized brains with no partial or target capabilities and one intentional deferred capability", () => {
    initializeCognitiveFoundation();
    const brains = listBrains();
    expect(brains).toHaveLength(25);
    const incomplete = brains.flatMap((brain) => brain.capabilities.filter((capability) => capability.status === "partial" || capability.status === "target").map((capability) => `${brain.name}:${capability.id}:${capability.status}`));
    expect(incomplete).toEqual([]);
    const deferred = brains.flatMap((brain) => brain.capabilities.filter((capability) => capability.status === "deferred").map((capability) => `${brain.name}:${capability.id}`));
    expect(deferred).toEqual(["executive-brain:tool-coordination"]);
    expect(brains.every((brain) => brain.responsibilities.length > 0 && brain.capabilities.length > 0)).toBe(true);
  });
});
