import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessesTable, db, systemInstancesTable } from "@workspace/db";
import { detectResearchIntent } from "../research-engine";
import { BrainAuthorityError, invokeBrain, type BrainImplementation } from "./brain-invocation";
import { runWithInferenceBudget } from "./inference-budget";
import type { BrainResultEnvelope } from "./contracts";
import {
  executiveBrainImplementation,
  memoryEngineImplementation,
  planningEngineImplementation,
  researchKnowledgeEngineImplementation,
  selfImprovingBrainImplementation,
  validationEngineImplementation,
  type CanonicalExecutiveOutput,
  type CanonicalMemoryOutput,
  type CanonicalPlanningOutput,
  type CanonicalResearchOutput,
  type CanonicalSelfImprovingOutput,
  type CanonicalValidationOutput,
} from "./canonical-brain-implementations";

// ─── ASCENSION Phase 04 canonical six-brain mission ─────────────────────────
// One governed execution path for the original six cognitive brains. Existing
// specialist engines remain authoritative for their domains; this coordinator
// gives them shared envelopes, trusted scope validation, cumulative mission
// cost control, outcome validation and explicit execution evidence.

export const DEFAULT_CORE_MISSION_MAX_COST_MICROS = 1_000_000; // $1.00 hard cap per canonical mission unless explicitly configured; a reduction from the previously uncapped pathway.

export interface CanonicalCoreMissionInput {
  userId: number;
  message: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  systemInstanceId?: number;
  businessId?: number | null;
  businessType?: string | null;
  revenueGoal?: string | null;
  memoryBusinessId?: number | null;
  crossBusinessMode?: boolean;
  planningMode?: "ai" | "deterministic";
  includeCognitiveCycle?: boolean;
  maxCostMicros?: number;
  events?: {
    onExecutive?: (output: CanonicalExecutiveOutput, resolvedBusinessId: number | null) => void | Promise<void>;
    onPlanning?: (output: CanonicalPlanningOutput) => void | Promise<void>;
    onValidation?: (output: CanonicalValidationOutput) => void | Promise<void>;
    onResearch?: (output: CanonicalResearchOutput, researchType: string) => void | Promise<void>;
    onMemory?: (output: CanonicalMemoryOutput) => void | Promise<void>;
    onSelfImproving?: (output: CanonicalSelfImprovingOutput) => void | Promise<void>;
  };
}

export interface CanonicalCoreMissionOutput {
  missionId: string;
  executive: CanonicalExecutiveOutput | null;
  planning: CanonicalPlanningOutput | null;
  validation: CanonicalValidationOutput | null;
  research: CanonicalResearchOutput | null;
  memory: CanonicalMemoryOutput | null;
  selfImproving: CanonicalSelfImprovingOutput | null;
  researchType: string | null;
  brainContextNote: string;
  planningContextNote: string;
  validationContextNote: string;
  researchContextNote: string;
  memoryContextNote: string;
  selfImprovingContextNote: string;
  resolvedBusinessId: number | null;
  invocations: BrainResultEnvelope[];
  failedBrains: string[];
  partialBrains: string[];
}

function invocationTask(params: {
  brainId: string;
  classification: string;
  objective: string;
  userId: number;
  missionId: string;
  maxCostMicros: number;
  externalSideEffectsAllowed?: boolean;
}) {
  return {
    taskId: randomUUID(),
    missionId: params.missionId,
    tenantId: params.userId,
    userId: params.userId,
    assignedBrainId: params.brainId,
    taskClassification: params.classification,
    objective: params.objective.slice(0, 2_000),
    authority: {
      permissions: [`brain:${params.brainId}`],
      approvalIds: [],
      maxCostMicros: params.maxCostMicros,
      externalSideEffectsAllowed: params.externalSideEffectsAllowed === true,
      destructiveActionsAllowed: false,
      financialActionsAllowed: false,
      productionActionsAllowed: false,
    },
    priority: "normal" as const,
    executionMode: "assisted" as const,
  };
}

async function invokeCoreBrain<TInput, TOutput>(
  brain: BrainImplementation<TInput, TOutput>,
  input: TInput,
  params: {
    classification: string;
    objective: string;
    userId: number;
    missionId: string;
    maxCostMicros: number;
    externalSideEffectsAllowed?: boolean;
  },
): Promise<BrainResultEnvelope> {
  return invokeBrain(brain, input, {
    task: invocationTask({
      brainId: brain.definition.name,
      classification: params.classification,
      objective: params.objective,
      userId: params.userId,
      missionId: params.missionId,
      maxCostMicros: params.maxCostMicros,
      externalSideEffectsAllowed: params.externalSideEffectsAllowed,
    }),
    trustedUserId: params.userId,
    trustedTenantId: params.userId,
  });
}

function outputOrNull<T>(result: BrainResultEnvelope): T | null {
  return result.status === "completed" || result.status === "partial" ? result.output as T : null;
}

function taskIdOf(value: unknown): number | null {
  if (typeof value !== "object" || value === null) return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
}

async function requireOwnedBusinessId(userId: number, businessId: number | null | undefined): Promise<number | null> {
  if (businessId == null) return null;
  const [business] = await db
    .select({ id: businessesTable.id })
    .from(businessesTable)
    .where(and(eq(businessesTable.ownerId, userId), eq(businessesTable.id, businessId)))
    .limit(1);
  if (!business) throw new BrainAuthorityError("Canonical mission business scope is not owned by the trusted user context");
  return business.id;
}

async function requireOwnedSystemInstanceId(userId: number, systemInstanceId: number | null | undefined): Promise<number | null> {
  if (systemInstanceId == null) return null;
  const [systemInstance] = await db
    .select({ id: systemInstancesTable.id, userId: systemInstancesTable.userId })
    .from(systemInstancesTable)
    .where(eq(systemInstancesTable.id, systemInstanceId))
    .limit(1);
  if (!systemInstance || systemInstance.userId !== userId) {
    throw new BrainAuthorityError("Canonical mission system-instance scope is not owned by the trusted user context");
  }
  return systemInstance.id;
}

export async function runCanonicalCoreBrainMission(input: CanonicalCoreMissionInput): Promise<CanonicalCoreMissionOutput> {
  const missionId = randomUUID();
  const maxCostMicros = input.maxCostMicros ?? DEFAULT_CORE_MISSION_MAX_COST_MICROS;
  const invocations: BrainResultEnvelope[] = [];
  const ownedInputBusinessId = await requireOwnedBusinessId(input.userId, input.businessId);
  const ownedMemoryBusinessId = await requireOwnedBusinessId(input.userId, input.memoryBusinessId);
  const ownedInputSystemInstanceId = await requireOwnedSystemInstanceId(input.userId, input.systemInstanceId);

  return runWithInferenceBudget(undefined, maxCostMicros, async () => {
    const executiveResult = await invokeCoreBrain(executiveBrainImplementation(), {
      userId: input.userId,
      message: input.message,
      history: input.history,
      systemInstanceId: ownedInputSystemInstanceId ?? undefined,
      businessId: ownedInputBusinessId,
      businessType: input.businessType ?? null,
      revenueGoal: input.revenueGoal ?? null,
      planningMode: input.planningMode,
      includeCognitiveCycle: input.includeCognitiveCycle,
    }, {
      classification: "executive-request-resolution",
      objective: input.message,
      userId: input.userId,
      missionId,
      maxCostMicros,
    });
    invocations.push(executiveResult);
    const executive = outputOrNull<CanonicalExecutiveOutput>(executiveResult);

    let planning: CanonicalPlanningOutput | null = null;
    let validation: CanonicalValidationOutput | null = null;
    let memory: CanonicalMemoryOutput | null = null;
    let research: CanonicalResearchOutput | null = null;
    let selfImproving: CanonicalSelfImprovingOutput | null = null;
    let researchType: string | null = null;
    let validationContextNote = "";

    let resolvedBusinessId = ownedMemoryBusinessId ?? ownedInputBusinessId;
    if (executive && resolvedBusinessId == null && executive.project.systemInstanceId != null) {
      const [business] = await db
        .select({ id: businessesTable.id })
        .from(businessesTable)
        .where(and(eq(businessesTable.ownerId, input.userId), eq(businessesTable.systemInstanceId, executive.project.systemInstanceId)))
        .limit(1);
      resolvedBusinessId = business?.id ?? null;
    }

    if (executive) {
      // Defense in depth for historical rows: even when the project row is
      // user-owned, its pinned system instance must also belong to the same
      // trusted user before memory/business scope is derived from it.
      await requireOwnedSystemInstanceId(input.userId, executive.project.systemInstanceId);
      await input.events?.onExecutive?.(executive, resolvedBusinessId);
      const planningResult = await invokeCoreBrain(planningEngineImplementation(), {
        userId: input.userId,
        project: executive.project,
        goal: executive.goal,
        tasks: executive.tasks,
        isNewProject: executive.isNewProject,
      }, {
        classification: "planning-and-readiness",
        objective: input.message,
        userId: input.userId,
        missionId,
        maxCostMicros,
      });
      invocations.push(planningResult);
      planning = outputOrNull<CanonicalPlanningOutput>(planningResult);
      if (planning) await input.events?.onPlanning?.(planning);

      const validationTaskId = taskIdOf(planning?.nextTask);
      if (validationTaskId != null) {
        const validationResult = await invokeCoreBrain(validationEngineImplementation(), {
          userId: input.userId,
          taskId: validationTaskId,
          systemInstanceId: executive.project.systemInstanceId,
        }, {
          classification: "task-readiness-validation",
          objective: input.message,
          userId: input.userId,
          missionId,
          maxCostMicros,
        });
        invocations.push(validationResult);
        validation = outputOrNull<CanonicalValidationOutput>(validationResult);
        if (validation) await input.events?.onValidation?.(validation);
        if (validation && !validation.ok) {
          validationContextNote = `\n\n=== VALIDATION ENGINE: READINESS ISSUES ===\n${validation.issues.map((issue) => `- ${(issue as { reason?: unknown }).reason ?? "Unknown validation issue"}`).join("\n")}`;
        }
      }

      researchType = detectResearchIntent(input.message);
      if (researchType) {
        const researchResult = await invokeCoreBrain(researchKnowledgeEngineImplementation(), {
          userId: input.userId,
          projectId: executive.project.id,
          researchType,
          objective: input.message,
          businessId: resolvedBusinessId,
        }, {
          classification: "research-and-knowledge-synthesis",
          objective: input.message,
          userId: input.userId,
          missionId,
          maxCostMicros,
          externalSideEffectsAllowed: true,
        });
        invocations.push(researchResult);
        research = outputOrNull<CanonicalResearchOutput>(researchResult);
        if (research) await input.events?.onResearch?.(research, researchType);
      }

      const memoryResult = await invokeCoreBrain(memoryEngineImplementation(), {
        userId: input.userId,
        message: input.message,
        project: executive.project,
        goal: executive.goal,
        tasks: executive.tasks,
        history: input.history,
        businessId: resolvedBusinessId,
        crossBusinessMode: input.crossBusinessMode,
      }, {
        classification: "relevant-memory-retrieval",
        objective: input.message,
        userId: input.userId,
        missionId,
        maxCostMicros,
      });
      invocations.push(memoryResult);
      memory = outputOrNull<CanonicalMemoryOutput>(memoryResult);
      if (memory) await input.events?.onMemory?.(memory);
    }

    const selfImprovingResult = await invokeCoreBrain(selfImprovingBrainImplementation(), {
      operation: "retrieve",
      businessType: input.businessType ?? executive?.project.businessType ?? null,
      goalText: input.message,
      limit: 3,
    }, {
      classification: "lesson-retrieval",
      objective: input.message,
      userId: input.userId,
      missionId,
      maxCostMicros,
    });
    invocations.push(selfImprovingResult);
    selfImproving = outputOrNull<CanonicalSelfImprovingOutput>(selfImprovingResult);
    if (selfImproving) await input.events?.onSelfImproving?.(selfImproving);

    return {
      missionId,
      executive,
      planning,
      validation,
      research,
      memory,
      selfImproving,
      researchType,
      brainContextNote: executive?.brainContextNote ?? "",
      planningContextNote: planning?.contextNote ?? "",
      validationContextNote,
      researchContextNote: research?.contextNote ?? "",
      memoryContextNote: memory?.contextNote ?? "",
      selfImprovingContextNote: selfImproving?.formattedNote ?? "",
      resolvedBusinessId,
      invocations,
      failedBrains: invocations.filter((result) => result.status === "failed").map((result) => result.brainId),
      partialBrains: invocations.filter((result) => result.status === "partial").map((result) => result.brainId),
    };
  });
}

export function canonicalMissionContextNotes(result: CanonicalCoreMissionOutput): string {
  return `${result.brainContextNote}${result.planningContextNote}${result.validationContextNote}${result.researchContextNote}${result.memoryContextNote}${result.selfImprovingContextNote}`;
}
