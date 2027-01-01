import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { ashGoalsTable, ashProjectsTable, ashTasksTable, businessesTable, db, systemInstancesTable, type AshGoal, type AshProject, type AshTask } from "@workspace/db";
import { runExecutiveBrain } from "../executive-brain";
import { complete } from "../openrouter";
import { runResearchEngine } from "../research-engine";
import { captureCanonicalAutoMemory, recordCanonicalProjectCompletionLessons, retrieveCanonicalMemory, runCanonicalExecutablePlanning } from "../architectural-consolidation";
import { runValidationEngine } from "../planning-engine/validation-engine";
import { distillAshBrain, formatLessonsForPrompt, retrieveRelevantLessons } from "../ash-brain";
import { getBrain } from "./brain-registry";
import { registerCoreBrains } from "./register-core-brains";
import { BrainAuthorityError, invokeBrain, type BrainImplementation } from "./brain-invocation";
import type { BrainResultEnvelope } from "./contracts";

// ─── ASCENSION Phase 04 canonical core-brain implementations ───────────────
// These implementations do not replace the existing specialized engines. They
// bind the already-operational engines into the shared governed invocation
// contract so HELIX/ASH can execute, validate, budget, trace and chain them
// through one canonical pathway.

const conversationHistorySchema = z.array(z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
}).strict());

const positiveId = z.number().int().positive();
const nullablePositiveId = positiveId.nullable().optional();
const unknownValue = z.unknown();
const unknownArray = z.array(z.unknown());

// Row contracts validate the fields the canonical chain actually relies on
// while passthrough preserves the complete database rows consumed by the
// existing specialized engines.
const ashProjectRowSchema = z.object({
  id: positiveId,
  userId: positiveId,
  systemInstanceId: positiveId.nullable(),
  businessId: positiveId.nullable(),
  name: z.string().min(1),
  status: z.string().min(1),
  objective: z.string().nullable(),
}).passthrough();
const ashGoalRowSchema = z.object({
  id: positiveId,
  projectId: positiveId,
  goalText: z.string().min(1),
  status: z.string().min(1),
  priority: z.string().min(1),
}).passthrough();
const ashTaskRowSchema = z.object({
  id: positiveId,
  projectId: positiveId,
  goalId: positiveId.nullable(),
  description: z.string().min(1),
  status: z.string().min(1),
  priority: z.string().min(1),
  assignedEngine: z.string().min(1),
}).passthrough();
const ashTaskRowsSchema = z.array(ashTaskRowSchema);

function requireBrainDefinition(name: string) {
  if (!getBrain(name)) registerCoreBrains();
  const definition = getBrain(name);
  if (!definition) throw new Error(`${name} is not registered in the cognitive foundation`);
  return definition;
}

function objectWithId(value: unknown): value is { id: number } {
  return typeof value === "object" && value !== null && typeof (value as { id?: unknown }).id === "number";
}

// Brain inputs can carry row objects across internal boundaries. Re-verify the
// persisted ownership/scope of those rows inside each implementation instead
// of trusting object identity or caller-supplied foreign keys.
async function requireOwnedProjectScope(userId: number, project: Pick<AshProject, "id" | "userId">): Promise<void> {
  if (project.userId !== userId) throw new BrainAuthorityError("Brain project scope does not match the trusted user context");
  const [row] = await db
    .select({ id: ashProjectsTable.id })
    .from(ashProjectsTable)
    .where(and(eq(ashProjectsTable.id, project.id), eq(ashProjectsTable.userId, userId)))
    .limit(1);
  if (!row) throw new BrainAuthorityError("Brain project scope is not owned by the trusted user context");
}

async function requireProjectRowsInScope(projectId: number, table: "goal" | "task", rows: Array<Pick<AshGoal, "id" | "projectId"> | Pick<AshTask, "id" | "projectId">>): Promise<void> {
  if (rows.length === 0) return;
  if (rows.some((row) => row.projectId !== projectId)) {
    throw new BrainAuthorityError(`Brain ${table} scope does not belong to the trusted project context`);
  }
  const ids = [...new Set(rows.map((row) => row.id))];
  const source = table === "goal" ? ashGoalsTable : ashTasksTable;
  const persisted = await db
    .select({ id: source.id })
    .from(source)
    .where(and(inArray(source.id, ids), eq(source.projectId, projectId)));
  if (persisted.length !== ids.length) throw new BrainAuthorityError(`Brain ${table} scope contains rows outside the trusted project context`);
}

async function requireOwnedSystemInstanceScope(userId: number, systemInstanceId: number | null | undefined): Promise<void> {
  if (systemInstanceId == null) return;
  const [row] = await db
    .select({ userId: systemInstancesTable.userId })
    .from(systemInstancesTable)
    .where(eq(systemInstancesTable.id, systemInstanceId))
    .limit(1);
  if (!row || row.userId !== userId) throw new BrainAuthorityError("Brain system-instance scope is not owned by the trusted user context");
}

async function requireOwnedBusinessScope(userId: number, businessId: number | null | undefined): Promise<void> {
  if (businessId == null) return;
  const [row] = await db
    .select({ ownerId: businessesTable.ownerId })
    .from(businessesTable)
    .where(eq(businessesTable.id, businessId))
    .limit(1);
  if (!row || row.ownerId !== userId) throw new BrainAuthorityError("Brain business scope is not owned by the trusted user context");
}

// ─── Executive Brain ────────────────────────────────────────────────────────

const executiveInputSchema = z.object({
  userId: positiveId,
  message: z.string().min(1).max(20_000),
  history: conversationHistorySchema,
  systemInstanceId: positiveId.optional(),
  businessId: nullablePositiveId,
  businessType: z.string().nullable().optional(),
  revenueGoal: z.string().nullable().optional(),
  planningMode: z.enum(["ai", "deterministic"]).optional(),
  includeCognitiveCycle: z.boolean().optional(),
}).strict();

const executiveOutputSchema = z.object({
  project: ashProjectRowSchema,
  goal: ashGoalRowSchema.nullable(),
  tasks: ashTaskRowsSchema,
  isNewProject: z.boolean(),
  brainContextNote: z.string(),
// The Executive Brain legitimately returns many additive advisory summaries
// from its unified cognitive cycle. Validate the canonical chain contract
// while preserving those domain-specific outputs for existing consumers.
}).passthrough();

export type CanonicalExecutiveInput = z.infer<typeof executiveInputSchema>;
export type CanonicalExecutiveOutput = z.infer<typeof executiveOutputSchema> & {
  project: AshProject;
  goal: AshGoal | null;
  tasks: AshTask[];
};

export function executiveBrainImplementation(): BrainImplementation<CanonicalExecutiveInput, CanonicalExecutiveOutput> {
  return {
    definition: requireBrainDefinition("executive-brain"),
    inputSchema: executiveInputSchema,
    outputSchema: executiveOutputSchema as unknown as z.ZodType<CanonicalExecutiveOutput>,
    memoryPolicy: { readScopes: ["memory", "business", "cognitive"], writeScopes: ["projects", "goals", "tasks", "cognitive"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["executive-brain/context-assembly", "executive-brain/execution-integration", "executive-brain/opportunity-integration", "executive-brain/reflection-integration"],
    authorityRequirements: { permission: "brain:executive-brain" },
    supportedTaskClassifications: ["executive-request-resolution"],
    modelProfiles: ["executive_reasoning"],
    resourceLimits: { maxExecutionMs: 90_000 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      await requireOwnedSystemInstanceScope(input.userId, input.systemInstanceId);
      await requireOwnedBusinessScope(input.userId, input.businessId);
      const output = await runExecutiveBrain(input) as CanonicalExecutiveOutput;
      await requireOwnedSystemInstanceScope(input.userId, output.project.systemInstanceId);
      return output;
    },
    validateOutcome: async (output) => ({
      passed: objectWithId(output.project) && Array.isArray(output.tasks) && typeof output.brainContextNote === "string",
      summary: objectWithId(output.project)
        ? `Resolved project ${output.project.id} with ${output.tasks.length} task(s)`
        : "Executive output did not include a persisted project",
    }),
  };
}

// ─── Planning Engine ────────────────────────────────────────────────────────

const planningInputSchema = z.object({
  userId: positiveId,
  project: ashProjectRowSchema,
  goal: ashGoalRowSchema.nullable(),
  tasks: ashTaskRowsSchema,
  isNewProject: z.boolean(),
}).strict();

const planningOutputSchema = z.object({
  milestones: unknownArray,
  tasks: ashTaskRowsSchema,
  nextTask: ashTaskRowSchema.nullable(),
  decision: unknownValue,
  learningEvidence: unknownValue,
  aggregatedRisk: unknownValue,
  approvalEscalation: unknownValue,
  crossProjectCoordination: unknownValue,
  contextNote: z.string(),
}).strict();

export type CanonicalPlanningInput = z.infer<typeof planningInputSchema> & {
  project: AshProject;
  goal: AshGoal | null;
  tasks: AshTask[];
};
export type CanonicalPlanningOutput = z.infer<typeof planningOutputSchema>;

export function planningEngineImplementation(): BrainImplementation<CanonicalPlanningInput, CanonicalPlanningOutput> {
  return {
    definition: requireBrainDefinition("planning-engine"),
    inputSchema: planningInputSchema as unknown as z.ZodType<CanonicalPlanningInput>,
    outputSchema: planningOutputSchema as unknown as z.ZodType<CanonicalPlanningOutput>,
    memoryPolicy: { readScopes: ["projects", "goals", "tasks", "credentials", "approvals"], writeScopes: ["tasks", "milestones", "decisions"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["planning-engine/milestone-planner", "planning-engine/dependency-manager", "planning-engine/decision-engine", "planning-engine/structural-approval-escalation", "planning-engine/cross-project-coordination"],
    authorityRequirements: { permission: "brain:planning-engine" },
    supportedTaskClassifications: ["planning-and-readiness"],
    modelProfiles: ["complex_planning"],
    resourceLimits: { maxExecutionMs: 60_000 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      await requireOwnedProjectScope(input.userId, input.project);
      if (input.goal) await requireProjectRowsInScope(input.project.id, "goal", [input.goal]);
      await requireProjectRowsInScope(input.project.id, "task", input.tasks);
      return await runCanonicalExecutablePlanning(input) as CanonicalPlanningOutput;
    },
    validateOutcome: async (output) => ({
      passed: Array.isArray(output.tasks) && typeof output.contextNote === "string",
      summary: `Planned ${output.tasks.length} task(s) across ${output.milestones.length} milestone(s)`,
    }),
  };
}

// ─── Validation Engine ──────────────────────────────────────────────────────

const validationInputSchema = z.object({
  userId: positiveId,
  taskId: positiveId,
  systemInstanceId: positiveId.nullable().optional(),
}).strict();

const validationOutputSchema = z.object({
  taskId: positiveId,
  ok: z.boolean(),
  issues: unknownArray,
}).strict();

export type CanonicalValidationInput = z.infer<typeof validationInputSchema>;
export type CanonicalValidationOutput = z.infer<typeof validationOutputSchema>;

export function validationEngineImplementation(): BrainImplementation<CanonicalValidationInput, CanonicalValidationOutput> {
  return {
    definition: requireBrainDefinition("validation-engine"),
    inputSchema: validationInputSchema,
    outputSchema: validationOutputSchema as z.ZodType<CanonicalValidationOutput>,
    memoryPolicy: { readScopes: ["tasks", "credentials", "approvals", "integrations"], writeScopes: [], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["validation-engine/rule-registry", "validation-engine/risk-detector", "validation-engine/ai-assisted-ambiguity-resolution"],
    authorityRequirements: { permission: "brain:validation-engine" },
    supportedTaskClassifications: ["task-readiness-validation"],
    modelProfiles: ["structured_data_extraction"],
    resourceLimits: { maxExecutionMs: 20_000, maxInferenceRequests: 1 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      const rows = await db
        .select({ task: ashTasksTable, projectUserId: ashProjectsTable.userId, projectSystemInstanceId: ashProjectsTable.systemInstanceId })
        .from(ashTasksTable)
        .innerJoin(ashProjectsTable, eq(ashTasksTable.projectId, ashProjectsTable.id))
        .where(and(eq(ashTasksTable.id, input.taskId), eq(ashProjectsTable.userId, input.userId)))
        .limit(1);
      const row = rows[0];
      if (!row) throw new BrainAuthorityError("Validation task is not owned by the trusted user context");
      await requireOwnedSystemInstanceScope(input.userId, input.systemInstanceId ?? row.projectSystemInstanceId);
      const result = await runValidationEngine({
        task: row.task,
        userId: input.userId,
        systemInstanceId: input.systemInstanceId ?? row.projectSystemInstanceId,
      });
      return { taskId: input.taskId, ok: result.ok, issues: result.issues };
    },
    validateOutcome: async (output) => ({
      passed: typeof output.ok === "boolean" && Array.isArray(output.issues),
      summary: output.ok ? `Task ${output.taskId} passed validation` : `Task ${output.taskId} has ${output.issues.length} validation issue(s)`,
    }),
  };
}

// ─── Research and Knowledge Engine ──────────────────────────────────────────

const researchInputSchema = z.object({
  userId: positiveId,
  projectId: positiveId.nullable(),
  researchType: z.string().min(1),
  objective: z.string().min(1).max(20_000),
  forceFresh: z.boolean().optional(),
  businessId: nullablePositiveId,
  knowledgeTag: z.string().optional(),
  persistKnowledge: z.boolean().optional(),
}).strict();

const researchOutputSchema = z.object({
  sessionId: positiveId,
  reusedExistingKnowledge: z.boolean(),
  knowledgeEntryId: positiveId.nullable(),
  knowledgeAction: z.string(),
  summary: z.string(),
  keyFindings: z.array(z.string()),
  confidenceScore: z.number(),
  sources: unknownArray,
  contextNote: z.string(),
}).strict();

export type CanonicalResearchInput = z.infer<typeof researchInputSchema>;
export type CanonicalResearchOutput = z.infer<typeof researchOutputSchema>;

export function researchKnowledgeEngineImplementation(): BrainImplementation<CanonicalResearchInput, CanonicalResearchOutput> {
  return {
    definition: requireBrainDefinition("research-knowledge-engine"),
    inputSchema: researchInputSchema,
    outputSchema: researchOutputSchema as z.ZodType<CanonicalResearchOutput>,
    memoryPolicy: { readScopes: ["knowledge", "research"], writeScopes: ["knowledge", "research"], crossBusinessAccess: "same-business" },
    authorizedToolReferences: ["research-engine/planner", "research-engine/adaptive-search-providers", "research-engine/knowledge-memory"],
    authorityRequirements: { permission: "brain:research-knowledge-engine", externalSideEffects: true },
    supportedTaskClassifications: ["research-and-knowledge-synthesis"],
    modelProfiles: ["research_synthesis"],
    resourceLimits: { maxExecutionMs: 90_000 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      if (input.projectId != null) {
        const [project] = await db
          .select({ id: ashProjectsTable.id, userId: ashProjectsTable.userId })
          .from(ashProjectsTable)
          .where(eq(ashProjectsTable.id, input.projectId))
          .limit(1);
        if (!project) throw new BrainAuthorityError("Research project scope is not owned by the trusted user context");
        await requireOwnedProjectScope(input.userId, project);
      }
      await requireOwnedBusinessScope(input.userId, input.businessId);
      return await runResearchEngine({
        ...input,
        researchType: input.researchType as never,
      }) as CanonicalResearchOutput;
    },
    validateOutcome: async (output) => ({
      passed: output.summary.length > 0 && output.confidenceScore >= 0 && output.confidenceScore <= 100,
      summary: output.reusedExistingKnowledge ? "Reused verified knowledge memory" : `Research confidence ${output.confidenceScore}`,
    }),
  };
}

// ─── Memory Engine ──────────────────────────────────────────────────────────

const memoryInputSchema = z.object({
  userId: positiveId,
  message: z.string().min(1).max(20_000),
  project: ashProjectRowSchema,
  goal: ashGoalRowSchema.nullable(),
  tasks: ashTaskRowsSchema,
  history: conversationHistorySchema,
  businessId: nullablePositiveId,
  crossBusinessMode: z.boolean().optional(),
}).strict();

const memoryOutputSchema = z.object({
  working: unknownValue,
  longTerm: unknownArray,
  project: unknownArray,
  business: unknownValue,
  knowledge: unknownArray,
  contextNote: z.string(),
  governed: unknownValue,
}).strict();

export type CanonicalMemoryInput = z.infer<typeof memoryInputSchema> & {
  project: AshProject;
  goal: AshGoal | null;
  tasks: AshTask[];
};
export type CanonicalMemoryOutput = z.infer<typeof memoryOutputSchema>;

export function memoryEngineImplementation(): BrainImplementation<CanonicalMemoryInput, CanonicalMemoryOutput> {
  return {
    definition: requireBrainDefinition("memory-engine"),
    inputSchema: memoryInputSchema as unknown as z.ZodType<CanonicalMemoryInput>,
    outputSchema: memoryOutputSchema as unknown as z.ZodType<CanonicalMemoryOutput>,
    memoryPolicy: { readScopes: ["memory", "knowledge", "business"], writeScopes: [], crossBusinessAccess: "approved-only" },
    authorizedToolReferences: ["memory-engine/long-term-memory", "memory-engine/project-memory", "memory-engine/knowledge-memory", "memory-engine/lifecycle-decay"],
    authorityRequirements: { permission: "brain:memory-engine" },
    supportedTaskClassifications: ["relevant-memory-retrieval"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 20_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      await requireOwnedProjectScope(input.userId, input.project);
      if (input.goal) await requireProjectRowsInScope(input.project.id, "goal", [input.goal]);
      await requireProjectRowsInScope(input.project.id, "task", input.tasks);
      await requireOwnedBusinessScope(input.userId, input.businessId);
      await requireOwnedSystemInstanceScope(input.userId, input.project.systemInstanceId);
      return await retrieveCanonicalMemory(input) as CanonicalMemoryOutput;
    },
    validateOutcome: async (output) => ({
      passed: typeof output.contextNote === "string" && output.working != null && output.governed != null,
      summary: `Retrieved ${output.longTerm.length + output.project.length + output.knowledge.length} relevant memory item(s) through the governed canonical pipeline`,
    }),
  };
}

// ─── Memory Engine write/learning operations ────────────────────────────────

const autoMemoryInputSchema = z.object({
  userId: positiveId,
  project: ashProjectRowSchema,
  userMessage: z.string().min(1).max(20_000),
  assistantReply: z.string().min(1).max(50_000),
}).strict();
const autoMemoryOutputSchema = z.object({
  extractionFailed: z.boolean(),
  extractedCount: z.number().int().nonnegative(),
  eligibleCount: z.number().int().nonnegative(),
  persistedCount: z.number().int().nonnegative(),
}).strict();
const completionLearningOutputSchema = z.object({
  recorded: z.boolean(),
  knowledgeEntryId: positiveId.nullable(),
}).strict();

export type CanonicalAutoMemoryInput = z.infer<typeof autoMemoryInputSchema> & { project: AshProject };
export type CanonicalAutoMemoryOutput = z.infer<typeof autoMemoryOutputSchema>;
export type CanonicalCompletionLearningOutput = z.infer<typeof completionLearningOutputSchema>;

export function memoryAutoCaptureImplementation(): BrainImplementation<CanonicalAutoMemoryInput, CanonicalAutoMemoryOutput> {
  return {
    definition: requireBrainDefinition("memory-engine"),
    inputSchema: autoMemoryInputSchema as unknown as z.ZodType<CanonicalAutoMemoryInput>,
    outputSchema: autoMemoryOutputSchema,
    memoryPolicy: { readScopes: ["conversation"], writeScopes: ["memory", "knowledge", "business"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["memory-engine/long-term-memory", "memory-engine/project-memory", "memory-engine/knowledge-memory", "memory-engine/lifecycle-decay"],
    authorityRequirements: { permission: "brain:memory-engine" },
    supportedTaskClassifications: ["auto-memory-capture"],
    modelProfiles: ["structured_data_extraction"],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 1 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      await requireOwnedProjectScope(input.userId, input.project);
      await requireOwnedSystemInstanceScope(input.userId, input.project.systemInstanceId);
      return await captureCanonicalAutoMemory(input);
    },
    validateOutcome: async (output) => ({
      passed: !output.extractionFailed && output.persistedCount === output.eligibleCount,
      summary: output.extractionFailed
        ? "Auto-memory extraction failed before persistence"
        : `Auto-memory captured ${output.persistedCount} of ${output.eligibleCount} eligible item(s) from ${output.extractedCount} extracted item(s)`,
    }),
  };
}

const completionLearningInputSchema = z.object({
  userId: positiveId,
  project: ashProjectRowSchema,
  goals: z.array(ashGoalRowSchema),
  tasks: ashTaskRowsSchema,
}).strict();

export type CanonicalCompletionLearningInput = z.infer<typeof completionLearningInputSchema> & {
  project: AshProject;
  goals: AshGoal[];
  tasks: AshTask[];
};

export function memoryCompletionLearningImplementation(): BrainImplementation<CanonicalCompletionLearningInput, CanonicalCompletionLearningOutput> {
  return {
    definition: requireBrainDefinition("memory-engine"),
    inputSchema: completionLearningInputSchema as unknown as z.ZodType<CanonicalCompletionLearningInput>,
    outputSchema: completionLearningOutputSchema,
    memoryPolicy: { readScopes: ["projects", "memory"], writeScopes: ["memory", "knowledge"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["memory-engine/long-term-memory", "memory-engine/project-memory", "memory-engine/knowledge-memory", "memory-engine/lifecycle-decay"],
    authorityRequirements: { permission: "brain:memory-engine" },
    supportedTaskClassifications: ["project-completion-learning"],
    modelProfiles: ["structured_data_extraction"],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 1 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input) => {
      await requireOwnedProjectScope(input.userId, input.project);
      await requireProjectRowsInScope(input.project.id, "goal", input.goals);
      await requireProjectRowsInScope(input.project.id, "task", input.tasks);
      await requireOwnedSystemInstanceScope(input.userId, input.project.systemInstanceId);
      return await recordCanonicalProjectCompletionLessons(input);
    },
    validateOutcome: async (output) => ({
      passed: output.recorded,
      summary: output.recorded ? `Project completion learning recorded knowledge entry ${output.knowledgeEntryId}` : "Project completion learning did not record a knowledge entry",
    }),
  };
}

// ─── Self-Improving Brain ───────────────────────────────────────────────────

const selfImprovingInputSchema = z.object({
  operation: z.enum(["distill", "retrieve", "narrate"]),
  businessType: z.string().nullable().optional(),
  blueprintCategory: z.string().nullable().optional(),
  goalText: z.string().nullable().optional(),
  limit: z.number().int().min(1).max(10).optional(),
}).strict();

const selfImprovingOutputSchema = z.object({
  operation: z.enum(["distill", "retrieve", "narrate"]),
  lessons: unknownArray,
  formattedNote: z.string(),
  narrative: z.string().optional(),
  aiNarrationUsed: z.boolean().optional(),
  distilled: z.object({
    lessons: z.number().int().nonnegative(),
    scanned: z.number().int().nonnegative(),
    skipped: z.boolean().optional(),
  }).strict().optional(),
}).strict();

export type CanonicalSelfImprovingInput = z.infer<typeof selfImprovingInputSchema>;
export type CanonicalSelfImprovingOutput = z.infer<typeof selfImprovingOutputSchema>;

export function selfImprovingBrainImplementation(): BrainImplementation<CanonicalSelfImprovingInput, CanonicalSelfImprovingOutput> {
  return {
    definition: requireBrainDefinition("self-improving-brain"),
    inputSchema: selfImprovingInputSchema,
    outputSchema: selfImprovingOutputSchema as z.ZodType<CanonicalSelfImprovingOutput>,
    memoryPolicy: { readScopes: ["lessons", "outcomes"], writeScopes: ["lessons"], crossBusinessAccess: "approved-only" },
    authorizedToolReferences: ["ash-lessons/retrieval", "openrouter/lesson-narration"],
    authorityRequirements: { permission: "brain:self-improving-brain" },
    supportedTaskClassifications: ["lesson-distillation", "lesson-retrieval"],
    modelProfiles: ["research_synthesis"],
    resourceLimits: { maxExecutionMs: 60_000, maxInferenceRequests: 1 },
    evaluationSuiteReference: "src/__tests__/ascension-phase04-core-brains.test.ts",
    execute: async (input, context) => {
      const invocationUserId = context.trustedUserId != null && Number.isFinite(Number(context.trustedUserId)) ? Number(context.trustedUserId) : undefined;
      if (input.operation === "distill") {
        const distilled = await distillAshBrain();
        return { operation: input.operation, lessons: [], formattedNote: "", distilled };
      }
      const lessons = await retrieveRelevantLessons({
        businessType: input.businessType,
        blueprintCategory: input.blueprintCategory,
        goalText: input.goalText,
        limit: input.limit,
      });
      const formattedNote = formatLessonsForPrompt(lessons);
      if (input.operation === "narrate") {
        if (lessons.length === 0) {
          return { operation: input.operation, lessons, formattedNote, narrative: "No verified lessons are available to narrate.", aiNarrationUsed: false };
        }
        try {
          const narration = await complete({
            userId: invocationUserId,
            routingProfile: "research_synthesis",
            systemPrompt:
              'You narrate verified ASH lessons without adding claims. Return only JSON: {"narrative": string}. ' +
              "The narrative must preserve sample sizes, uncertainty, outcome labels, and the distinction between proven and unproven patterns.",
            prompt: lessons.map((lesson) => `[${lesson.outcome}; confidence ${lesson.confidence}; samples ${lesson.sampleSize}] ${lesson.summary}`).join("\n"),
          });
          const match = narration.content.match(/\{[\s\S]*\}/);
          const parsed = match ? JSON.parse(match[0]) as { narrative?: unknown } : null;
          if (typeof parsed?.narrative === "string" && parsed.narrative.trim()) {
            return { operation: input.operation, lessons, formattedNote, narrative: parsed.narrative.trim().slice(0, 2_000), aiNarrationUsed: true };
          }
        } catch {
          // Deterministic formatted lessons remain the safe fallback below.
        }
        return { operation: input.operation, lessons, formattedNote, narrative: formattedNote, aiNarrationUsed: false };
      }
      return { operation: input.operation, lessons, formattedNote };
    },
    validateOutcome: async (output) => ({
      passed: output.operation === "distill" ? output.distilled != null : typeof output.formattedNote === "string" && (output.operation !== "narrate" || typeof output.narrative === "string"),
      summary: output.operation === "distill"
        ? `Distilled ${output.distilled?.lessons ?? 0} lesson(s) from ${output.distilled?.scanned ?? 0} scanned system(s)`
        : `Retrieved ${output.lessons.length} relevant lesson(s)`,
    }),
  };
}

/** System-scoped scheduled/manual distillation through the same governed brain
 * envelope used by canonical missions. The distillation itself is deterministic
 * SQL aggregation and uses no inference budget. */
export async function invokeSelfImprovingDistillationBrain(taskId = `self-improving-distill-${Date.now()}`): Promise<BrainResultEnvelope> {
  return invokeBrain(selfImprovingBrainImplementation(), { operation: "distill" }, {
    systemScope: true,
    task: {
      taskId,
      assignedBrainId: "self-improving-brain",
      taskClassification: "lesson-distillation",
      objective: "Distill verified platform outcome rows into aggregate ASH lessons",
      inputReferences: [],
      dependencies: [],
      priority: "normal",
      deliverables: ["ash-lesson-distillation-counts"],
      acceptanceCriteria: ["distillation returns nonnegative scanned and lesson counts"],
      authority: {
        permissions: ["brain:self-improving-brain"],
        approvalIds: [],
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
      executionMode: "autonomous",
    },
  });
}

