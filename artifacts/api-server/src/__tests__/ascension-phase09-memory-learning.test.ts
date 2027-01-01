import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  ashGoalsTable,
  ashKnowledgeEntriesTable,
  ashProjectMemoryTable,
  ashProjectsTable,
  ashTasksTable,
  businessesTable,
  db,
  graphEvidence,
  knowledgeGraphEdges,
  knowledgeGraphNodes,
  operationsEvents,
  operationsWorkflowSteps,
  operationsWorkflows,
  userMemoryTable,
  usersTable,
} from "@workspace/db";
import {
  retrieveGovernedMemory,
  runGovernedMemoryKnowledgeLearning,
  syncMemoryKnowledgeGraph,
} from "../lib/memory-engine";
import { memoryEngineImplementation, type CanonicalMemoryOutput } from "../lib/cognitive-foundation/canonical-brain-implementations";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { getExtensions } from "../lib/cognitive-foundation/extension-points";

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase09-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function makeBusiness(ownerId: number, prefix: string): Promise<number> {
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: `Phase 09 ${prefix} ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

async function makeProject(ownerId: number, businessId: number) {
  const [project] = await db.insert(ashProjectsTable).values({
    userId: ownerId,
    businessId,
    name: `Phase 09 project ${randomUUID()}`,
    objective: "Improve recurring revenue operations with verified memory and learning.",
  }).returning();
  const [goal] = await db.insert(ashGoalsTable).values({
    projectId: project!.id,
    goalText: "Use verified memory to improve recurring revenue operations.",
    status: "active",
    priority: "high",
  }).returning();
  const [task] = await db.insert(ashTasksTable).values({
    projectId: project!.id,
    goalId: goal!.id,
    description: "Retrieve relevant verified memory and apply the learned procedure.",
    status: "pending",
    priority: "high",
    assignedEngine: "memory-engine",
  }).returning();
  return { project: project!, goal: goal!, task: task! };
}

async function insertKnowledge(userId: number, businessId: number | null, title: string, content: string, scope: "global" | "business" = "business") {
  const [row] = await db.insert(ashKnowledgeEntriesTable).values({
    userId,
    ownerUserId: userId,
    businessId: scope === "business" ? businessId : null,
    scope,
    category: "playbook",
    title,
    content,
    tags: ["phase09", "memory", "learning"],
    keyFindings: [content.slice(0, 120)],
    sources: [{ label: "controlled phase09 test evidence", reliability: 95 }],
    confidenceScore: 92,
    importanceScore: 82,
    sourceEngine: "ascension-phase09-test",
    createdByUserId: userId,
    updatedByUserId: userId,
  }).returning();
  return row!;
}

async function seedCompletedWorkflow(userId: number, businessId: number) {
  const stamp = randomUUID();
  const [workflow] = await db.insert(operationsWorkflows).values({
    workflowId: `opwf-phase09-${stamp}`,
    userId,
    businessId,
    objective: "Deliver a verified recurring operations service",
    status: "completed",
    idempotencyKey: `wf-phase09-${stamp}`,
    completedAt: new Date(),
  }).returning();
  const stepTitles: Record<string, string> = {
    consented_customer: "Establish a consented customer relationship",
    accepted_contract: "Advance the pipeline and accept a contract",
    settled_invoice: "Record invoice settlement",
    delivered_service: "Complete recurring service delivery",
    resolved_support: "Resolve customer support",
  };
  let order = 1;
  for (const [stepKey, title] of Object.entries(stepTitles)) {
    await db.insert(operationsWorkflowSteps).values({
      stepId: `opstep-phase09-${stepKey}-${stamp}`,
      workflowDbId: workflow!.id,
      userId,
      businessId,
      stepKey,
      title,
      stepOrder: order++,
      status: "completed",
      evidence: { verified: true, phase: "ascension09" },
      completedAt: new Date(),
    });
  }
  await db.insert(operationsEvents).values({
    userId,
    businessId,
    workflowDbId: workflow!.id,
    eventKey: `event-phase09-${stamp}`,
    entityType: "workflow",
    entityDbId: workflow!.id,
    eventType: "workflow_completed",
    payload: { verifiedCompletion: true },
  });
  return workflow!;
}

describe("ASCENSION Phase 09 governed memory, knowledge graph and learning", () => {
  it("retrieves scoped memory through the full governed pipeline with deterministic semantic ranking, duplicate control, freshness, budget and evidence", async () => {
    const userId = await makeUser("retrieval");
    const otherUserId = await makeUser("foreign");
    const businessId = await makeBusiness(userId, "retrieval");
    const otherBusinessId = await makeBusiness(userId, "other");
    const foreignBusinessId = await makeBusiness(otherUserId, "foreign");

    await db.insert(userMemoryTable).values({
      userId,
      memoryKey: "auto:business_knowledge:customer_revenue_retention",
      memoryValue: "Customer income growth improved when retention email onboarding was measured weekly.",
      category: "business_knowledge",
      scope: "business",
      businessId,
      tags: ["customer", "revenue", "retention"],
      confidenceScore: 94,
      importanceScore: 90,
    });
    await db.insert(userMemoryTable).values({
      userId,
      memoryKey: "auto:business_knowledge:other_business_secret",
      memoryValue: "Other business inventory reorder fact that must not appear.",
      category: "business_knowledge",
      scope: "business",
      businessId: otherBusinessId,
      tags: ["inventory"],
      confidenceScore: 94,
      importanceScore: 90,
    });
    await db.insert(userMemoryTable).values({
      userId: otherUserId,
      memoryKey: "auto:business_knowledge:foreign_secret",
      memoryValue: "Foreign user revenue fact that must never appear.",
      category: "business_knowledge",
      scope: "business",
      businessId: foreignBusinessId,
      confidenceScore: 100,
      importanceScore: 100,
    });
    const relevant = await insertKnowledge(userId, businessId, "Retention revenue playbook", "Customer income growth uses onboarding, retention measurement and lifecycle email evidence.");
    await insertKnowledge(userId, businessId, "Retention revenue playbook", "Customer income growth uses onboarding, retention measurement and lifecycle email evidence.");
    await insertKnowledge(userId, businessId, "Unrelated supplier note", "Warehouse pallet dimensions and unrelated supplier packing details.");

    const result = await retrieveGovernedMemory({
      userId,
      businessId,
      query: "How can ASH increase client profit with retention?",
      maxResults: 5,
      contextBudgetChars: 4_000,
    });

    expect(result.pipelineStages).toEqual([
      "query_normalization",
      "scope_enforcement",
      "keyword_retrieval",
      "semantic_retrieval",
      "metadata_filtering",
      "candidate_ranking",
      "optional_reranking",
      "duplicate_elimination",
      "freshness_assessment",
      "context_budget_enforcement",
      "evidence_attachment",
    ]);
    expect(result.normalizedQuery).toBe("how can ash increase client profit with retention");
    expect(result.expandedQueryTerms).toEqual(expect.arrayContaining(["customer", "revenue", "income"]));
    expect(result.semanticRetrievalMode).toBe("deterministic_hash_embedding");
    expect(result.semanticIndexPersistent).toBe(false);
    expect(result.optionalRerankingApplied).toBe(false);
    expect(result.neuralEmbeddingUsed).toBe(false);
    expect(result.openRouterInferenceUsed).toBe(false);
    expect(result.pgvectorActive).toBe(false);
    expect(result.candidatesConsidered).toBeGreaterThanOrEqual(4);
    expect(result.duplicatesRemoved).toBeGreaterThanOrEqual(1);
    expect(result.evidenceAttached).toBe(true);
    expect(result.isolationEnforced).toBe(true);
    expect(result.contextCharsUsed).toBeLessThanOrEqual(result.contextBudgetChars);
    expect(result.memories.length).toBeGreaterThan(0);
    const retainedKnowledge = result.memories.find((row) => row.memoryId === `ash_knowledge_entries:${relevant.id}`);
    const unrelatedKnowledge = result.memories.find((row) => row.title === "Unrelated supplier note");
    expect(retainedKnowledge).toBeTruthy();
    expect(retainedKnowledge?.relevanceMetadata.semanticScore).toBeGreaterThan(0);
    expect(retainedKnowledge?.memoryType).toBe("knowledge");
    expect(retainedKnowledge?.scope).toBe("business");
    expect(result.memories.find((row) => row.memoryId.startsWith("user_memory:"))?.memoryType).toBe("long_term");
    expect((retainedKnowledge?.relevanceMetadata.compositeScore ?? 0)).toBeGreaterThan(unrelatedKnowledge?.relevanceMetadata.compositeScore ?? 0);
    expect(result.memories.every((row) => row.userId === userId)).toBe(true);
    expect(result.memories.some((row) => row.content.includes("Other business inventory"))).toBe(false);
    expect(result.memories.some((row) => row.content.includes("Foreign user"))).toBe(false);
    expect(result.memories.every((row) => row.evidenceReferences.length >= 3)).toBe(true);
    expect(result.memories.every((row) => row.verificationBasis.length > 0)).toBe(true);
    expect(result.memories.some((row) => row.verificationStatus === "unverified")).toBe(true);

    const mismatchedProject = await makeProject(userId, otherBusinessId);
    await expect(retrieveGovernedMemory({ userId, businessId, projectId: mismatchedProject.project.id, query: "mismatched scope" })).rejects.toThrow("does not match");
    await expect(retrieveGovernedMemory({ userId, businessId: foreignBusinessId, query: "foreign data" })).rejects.toThrow("not owned");
  });

  it("synchronizes memory and knowledge into the existing graph with provenance, temporal history, relationships and explicit contradictions", async () => {
    const userId = await makeUser("graph");
    const businessId = await makeBusiness(userId, "graph");
    const otherBusinessId = await makeBusiness(userId, "graph-other");
    const project = await makeProject(userId, businessId);
    const isolatedOtherBusinessEntry = await insertKnowledge(userId, otherBusinessId, "Other business private supplier lesson", "Other business supplier evidence must not enter the active business graph scope.");
    const left = await insertKnowledge(userId, businessId, "Email retention is strongest", "Measured evidence says lifecycle email produces the strongest retention improvement.");
    const right = await insertKnowledge(userId, businessId, "Email retention is weakest", "A contradictory unreviewed claim says lifecycle email produces the weakest retention improvement.");
    await db.insert(ashProjectMemoryTable).values({
      projectId: project.project.id,
      type: "lesson_learned",
      title: "Measured onboarding lesson",
      content: "The controlled project verified onboarding measurement before scaling lifecycle email.",
      tags: ["onboarding", "retention"],
      confidenceScore: 91,
      importanceScore: 86,
    });

    const result = await syncMemoryKnowledgeGraph({
      userId,
      businessId,
      projectId: project.project.id,
      contradictions: [{
        leftSourceReference: `ash_knowledge_entries:${left.id}`,
        rightSourceReference: `ash_knowledge_entries:${right.id}`,
        reason: "Conflicting retention effectiveness claims require review",
        confidence: 0.9,
      }],
    });

    expect(result.businessNodeId).toBeGreaterThan(0);
    expect(result.knowledgeNodesCreated).toBeGreaterThanOrEqual(2);
    expect(result.projectMemoryNodesCreated).toBeGreaterThanOrEqual(1);
    expect(result.relationshipsCreated).toBeGreaterThanOrEqual(3);
    expect(result.contradictionEdgesCreated).toBe(1);
    expect(result.evidenceRecordsCreated).toBeGreaterThanOrEqual(5);
    expect(result.temporalHistoryRecords).toBeGreaterThanOrEqual(4);
    expect(result.provenanceAttached).toBe(true);
    expect(result.modelAssertionOnlyFactsCreated).toBe(false);

    const knowledgeNodes = await db.select().from(knowledgeGraphNodes).where(and(
      eq(knowledgeGraphNodes.externalRefType, "ash_knowledge_entries"),
      eq(knowledgeGraphNodes.externalRefId, String(left.id)),
    ));
    expect(knowledgeNodes).toHaveLength(1);
    expect(knowledgeNodes[0]?.description).not.toContain("strongest retention improvement");
    expect(JSON.stringify(knowledgeNodes[0]?.metadata)).not.toContain("strongest retention improvement");
    const isolatedNodes = await db.select().from(knowledgeGraphNodes).where(and(
      eq(knowledgeGraphNodes.externalRefType, "ash_knowledge_entries"),
      eq(knowledgeGraphNodes.externalRefId, String(isolatedOtherBusinessEntry.id)),
    ));
    expect(isolatedNodes).toHaveLength(0);
    const evidence = await db.select().from(graphEvidence).where(eq(graphEvidence.nodeId, knowledgeNodes[0]!.id));
    expect(evidence.length).toBeGreaterThan(0);
    const contradiction = await db.select().from(knowledgeGraphEdges).where(eq(knowledgeGraphEdges.relationshipType, "contradicts"));
    expect(contradiction.some((edge) => edge.semanticLabel.includes("Conflicting retention"))).toBe(true);
  });

  it("compiles, evaluates and activates outcome-based learning while separating raw observations, candidates, verified lessons and approved improvements", async () => {
    const userId = await makeUser("learning");
    const businessId = await makeBusiness(userId, "learning");
    const workflow = await seedCompletedWorkflow(userId, businessId);
    const key = randomUUID();

    const result = await runGovernedMemoryKnowledgeLearning({
      userId,
      businessId,
      query: "verified recurring operations service playbook",
      workflowId: workflow.workflowId,
      packageName: `Phase 09 verified service procedure ${key}`,
      compileIdempotencyKey: `compile-${key}`,
      evaluationIdempotencyKey: `evaluate-${key}`,
      scenarioKey: "phase09_baseline",
      maxResults: 5,
    });

    expect(result.learning.compiled).toBe(true);
    expect(result.learning.duplicateCompile).toBe(false);
    expect(result.learning.packageId).toMatch(/^lpkg-/);
    expect(result.learning.version).toBe(1);
    expect(result.learning.evaluationVerdict).toBe("pass");
    expect(result.learning.missingStepReductionPercent).toBe(100);
    expect(result.learning.failedStepReductionPercent).toBe(100);
    expect(result.learning.activated).toBe(true);
    expect(result.learning.activeVersion).toBe(1);
    expect(result.learning.snapshot.rawObservations).toBeGreaterThan(0);
    expect(result.learning.snapshot.candidateLessons).toBe(0);
    expect(result.learning.snapshot.verifiedLessons).toBeGreaterThanOrEqual(1);
    expect(result.learning.snapshot.approvedOperationalImprovements).toBe(1);
    expect(result.learning.snapshot.rejectedImprovements).toBe(0);
    expect(result.learning.snapshot.baselineEvaluationDatasets).toContain("phase09_baseline");
    expect(result.learning.snapshot.versionedBehavioralChanges).toBe(true);
    expect(result.learning.snapshot.regressionComparisonRequired).toBe(true);
    expect(result.lifecycleSeparationVerified).toBe(true);
    expect(result.outcomeBasedImprovementVerified).toBe(true);
    const compiledMemory = result.retrieval.memories.find((memory) => memory.content.includes("Verified procedural package"));
    expect(compiledMemory).toBeTruthy();
    expect(compiledMemory?.verificationStatus).toBe("verified");
    expect(compiledMemory?.verificationBasis).toContain("compile hash");
    expect(result.graph.knowledgeNodesCreated).toBeGreaterThanOrEqual(1);
  });

  it("integrates governed retrieval into the canonical memory brain without replacing existing memory behavior", async () => {
    initializeCognitiveFoundation();
    const userId = await makeUser("canonical");
    const businessId = await makeBusiness(userId, "canonical");
    const scaffold = await makeProject(userId, businessId);
    await insertKnowledge(userId, businessId, "Canonical retention lesson", "Customer revenue retention improves when measured onboarding lessons are reused.");

    const implementation = memoryEngineImplementation();
    const result = await invokeBrain(implementation, {
      userId,
      message: "What customer revenue retention lesson should ASH reuse?",
      project: scaffold.project,
      goal: scaffold.goal,
      tasks: [scaffold.task],
      history: [],
      businessId,
      crossBusinessMode: false,
    }, {
      task: {
        taskId: randomUUID(),
        tenantId: userId,
        userId,
        assignedBrainId: implementation.definition.name,
        taskClassification: "relevant-memory-retrieval",
        objective: "Phase 09 canonical governed memory retrieval",
        authority: {
          permissions: [`brain:${implementation.definition.name}`],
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
    });

    expect(result.status).toBe("completed");
    const output = result.output as CanonicalMemoryOutput & { governed: Awaited<ReturnType<typeof retrieveGovernedMemory>> };
    expect(typeof output.contextNote).toBe("string");
    expect(output.governed.pipelineStages).toContain("semantic_retrieval");
    expect(output.governed.pipelineStages).toContain("evidence_attachment");
    expect(output.governed.scope.projectScopeVerified).toBe(true);
    expect(output.governed.scope.businessScopeVerified).toBe(true);
    expect(output.governed.memories.some((memory) => memory.content.includes("Customer revenue retention"))).toBe(true);
    expect(result.validationResults[0]?.status).toBe("passed");

    const memoryHook = getExtensions("memory-intelligence")[0];
    expect(memoryHook?.handler).toBeTypeOf("function");
    const hookEvidence = await memoryHook!.handler!("What customer revenue retention lesson should ASH reuse?", { userId, businessId }) as {
      governedMemory?: { available?: boolean; memoryCount?: number; evidenceAttached?: boolean; isolationEnforced?: boolean; pipelineStages?: string[] };
    };
    expect(hookEvidence.governedMemory?.available).toBe(true);
    expect(hookEvidence.governedMemory?.memoryCount).toBeGreaterThan(0);
    expect(hookEvidence.governedMemory?.pipelineStages).toContain("semantic_retrieval");
    expect(hookEvidence.governedMemory?.evidenceAttached).toBe(true);
    expect(hookEvidence.governedMemory?.isolationEnforced).toBe(true);
  });
});
