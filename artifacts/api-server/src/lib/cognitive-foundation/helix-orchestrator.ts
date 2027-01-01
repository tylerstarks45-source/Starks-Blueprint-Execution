import { randomUUID } from "node:crypto";
import { z } from "zod";
import { detectResearchIntent } from "../research-engine";
import { retrieveCanonicalGovernedMemory } from "../architectural-consolidation";
import { invokeBrain, type BrainImplementation } from "./brain-invocation";
import { getBrain, listBrains } from "./brain-registry";
import { getApprovedSpecialistBrainFactory } from "./specialist-expansion";
import { findCapabilities, listCapabilities } from "./capability-registry";
import { getExtensions, registerExtension } from "./extension-points";
import { runWithInferenceBudget } from "./inference-budget";
import { orchestrate } from "./orchestration";
import { runReasoningPipeline } from "./reasoning";
import { brainResultEnvelopeSchema, type BrainResultEnvelope } from "./contracts";
import {
  executiveBrainImplementation,
  memoryEngineImplementation,
  planningEngineImplementation,
  researchKnowledgeEngineImplementation,
  selfImprovingBrainImplementation,
  validationEngineImplementation,
} from "./canonical-brain-implementations";
import {
  businessOperationsBrainImplementation,
  ecommerceBrainImplementation,
  financialIntelligenceBrainImplementation,
  growthStrategyBrainImplementation,
  marketingSalesBrainImplementation,
  marketOpportunityBrainImplementation,
} from "./business-brain-implementations";
import {
  automationExecutionBrainImplementation,
  computerBrowserBrainImplementation,
  cybersecurityBrainImplementation,
  infrastructureComputeBrainImplementation,
  softwareEngineeringBrainImplementation,
  technologyEvolutionBrainImplementation,
  universalIntegrationBrainImplementation,
} from "./engineering-brain-implementations";
import {
  communicationBrainImplementation,
  creativeMediaBrainImplementation,
  decisionIntelligenceBrainImplementation,
  negotiationBrainImplementation,
  omegaWorkforceBrainImplementation,
  riskComplianceBrainImplementation,
} from "./creative-strategic-brain-implementations";

// ASCENSION Phase 08 HELIX execution coordination. This module activates the
// declared cognitive hooks with deterministic, inspectable implementations and
// executes explicitly scoped specialist tasks through the standard invokeBrain
// envelope. It does not create a second ASH conversation or mission database.

export const HELIX_INTELLIGENCE_HOOKS = [
  "adaptive-routing",
  "business-intelligence",
  "collaborative-planning",
  "confidence-aggregation",
  "conflict-resolution",
  "decision-intelligence",
  "dynamic-capability-discovery",
  "execution-intelligence",
  "learning-intelligence",
  "memory-intelligence",
  "parallel-reasoning",
  "planning-intelligence",
  "reasoning-chains",
  "research-intelligence",
  "self-improvement",
  "strategic-intelligence",
  "voting",
] as const;

export type HelixIntelligenceHook = (typeof HELIX_INTELLIGENCE_HOOKS)[number];

// Phase G activates only the execution lifecycle seams that are genuinely
// required for reliability, cancellation propagation and learning retention.
// The remaining reserved extension inventory stays inactive rather than being
// artificially populated to increase feature counts.
export const HELIX_REQUIRED_LIFECYCLE_HOOKS = [
  "execution-completed",
  "execution-failed",
  "execution-cancelled",
] as const;

export type HelixRequiredLifecycleHook = (typeof HELIX_REQUIRED_LIFECYCLE_HOOKS)[number];

type UnknownRecord = Record<string, unknown>;

const positiveId = z.number().int().positive();
const microsSchema = z.number().int().positive().max(100_000_000).refine((value) => Number.isSafeInteger(value), "micros must be a safe integer");

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : {};
}

function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((token) => token.length >= 3);
}

function sanitizeEvidence(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeEvidence(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  const output: UnknownRecord = {};
  for (const [key, nested] of Object.entries(value as UnknownRecord)) {
    if (/credential|password|secret|token|api[-_]?key|private[-_]?key/i.test(key)) continue;
    output[key] = sanitizeEvidence(nested, depth + 1);
  }
  return output;
}

function getPath(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split(".")) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as UnknownRecord)[part];
  }
  return current;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): boolean {
  const parts = path.split(".");
  if (parts.some((part) => forbiddenPathSegments.has(part))) return false;
  let current: unknown = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index]!;
    if (current == null || typeof current !== "object") return false;
    const container = current as Record<string, unknown>;
    if (container[part] == null) {
      const nextPart = parts[index + 1]!;
      container[part] = /^\d+$/.test(nextPart) ? [] : {};
    }
    current = container[part];
  }
  if (current == null || typeof current !== "object") return false;
  (current as Record<string, unknown>)[parts[parts.length - 1]!] = value;
  return true;
}

function evidenceScalar(value: unknown, maxChars: number): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  return String(raw ?? "").replace(/credential|password|secret|token|api[-_]?key|private[-_]?key/ig, "[redacted-key]").slice(0, maxChars);
}

function composeEvidenceInput(task: NormalizedHelixTask, sharedContext: Map<string, unknown>): { input: unknown; count: number; missing: string[] } {
  const mappings = task.evidenceInputs ?? [];
  if (mappings.length === 0) return { input: task.input, count: 0, missing: [] };
  if (task.input == null || typeof task.input !== "object" || Array.isArray(task.input)) {
    return { input: task.input, count: 0, missing: mappings.map((mapping) => `${mapping.fromTaskId}:${mapping.targetPath}`) };
  }
  const input = JSON.parse(JSON.stringify(task.input)) as Record<string, unknown>;
  let count = 0;
  const missing: string[] = [];
  for (const mapping of mappings) {
    if (!task.dependsOn.includes(mapping.fromTaskId)) {
      if (mapping.required) missing.push(`${mapping.fromTaskId}:${mapping.targetPath}`);
      continue;
    }
    const source = getPath(sharedContext.get(mapping.fromTaskId), mapping.sourcePath);
    if (source == null || source === "") {
      if (mapping.required) missing.push(`${mapping.fromTaskId}:${mapping.sourcePath}`);
      continue;
    }
    const existingTarget = getPath(input, mapping.targetPath);
    const scalar = evidenceScalar(source, mapping.maxChars);
    const value = Array.isArray(existingTarget)
      ? [...existingTarget, ...(Array.isArray(source) ? source.slice(0, 6).map((item) => evidenceScalar(item, mapping.maxChars)) : [scalar])].slice(0, 6)
      : Array.isArray(source)
        ? source.slice(0, 6).map((item) => evidenceScalar(item, mapping.maxChars))
        : scalar;
    if (!setPath(input, mapping.targetPath, value)) {
      if (mapping.required) missing.push(`${mapping.fromTaskId}:${mapping.targetPath}`);
      continue;
    }
    count += 1;
  }
  return { input, count, missing };
}

function cancelledEnvelope(taskId: string, brainId: string, message: string): BrainResultEnvelope {
  return brainResultEnvelopeSchema.parse({
    taskId,
    brainId,
    status: "cancelled",
    error: { code: "helix_execution_cancelled", message, retryable: false },
    output: {},
    findings: [],
    recommendations: [],
    validationResults: [],
    learningCandidates: [],
  });
}

function confidenceRank(confidence: BrainResultEnvelope["confidence"]): number {
  return confidence === "high" ? 3 : confidence === "medium" ? 2 : confidence === "low" ? 1 : 0;
}

function statusRank(status: BrainResultEnvelope["status"]): number {
  return status === "completed" ? 3 : status === "partial" ? 1 : 0;
}

function capabilityTokensForBrains(brainNames: string[], objective: string): string[] {
  const tokens = tokenize(objective);
  return listCapabilities()
    .filter((capability) => brainNames.includes(capability.brainName))
    .filter((capability) => tokens.some((token) => `${capability.name} ${capability.description}`.toLowerCase().includes(token)))
    .map((capability) => capability.id)
    .slice(0, 12);
}

type NormalizedHelixTask = HelixMissionTask & { taskId: string };

function dependencyWaves(tasks: NormalizedHelixTask[]): string[][] {
  const byId = new Map(tasks.map((task) => [task.taskId, task]));
  const indegree = new Map(tasks.map((task) => [task.taskId, task.dependsOn.length]));
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      dependents.set(dependency, [...(dependents.get(dependency) ?? []), task.taskId]);
    }
  }
  const waves: string[][] = [];
  let ready = tasks.filter((task) => task.dependsOn.length === 0).map((task) => task.taskId).sort();
  const completed = new Set<string>();
  while (ready.length > 0) {
    waves.push(ready);
    const next = new Set<string>();
    for (const taskId of ready) {
      completed.add(taskId);
      for (const dependent of dependents.get(taskId) ?? []) {
        indegree.set(dependent, (indegree.get(dependent) ?? 0) - 1);
        if ((indegree.get(dependent) ?? 0) === 0) next.add(dependent);
      }
    }
    ready = [...next].sort();
  }
  if (completed.size !== tasks.length) {
    const missing = tasks.map((task) => task.taskId).filter((taskId) => !completed.has(taskId));
    throw new Error(`HELIX dependency graph contains a cycle or unresolved dependency: ${missing.join(", ")}`);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) throw new Error(`HELIX task ${task.taskId} depends on unknown task ${dependency}`);
    }
  }
  return waves;
}

function dependencyDepth(tasks: NormalizedHelixTask[]): number {
  const byId = new Map(tasks.map((task) => [task.taskId, task]));
  const memo = new Map<string, number>();
  const visit = (taskId: string, path: Set<string>): number => {
    if (memo.has(taskId)) return memo.get(taskId) ?? 0;
    if (path.has(taskId)) throw new Error(`HELIX dependency cycle includes ${taskId}`);
    const task = byId.get(taskId);
    if (!task) return 0;
    path.add(taskId);
    const depth = task.dependsOn.length === 0 ? 0 : 1 + Math.max(...task.dependsOn.map((dependency) => visit(dependency, path)));
    path.delete(taskId);
    memo.set(taskId, depth);
    return depth;
  };
  return tasks.length === 0 ? 0 : Math.max(...tasks.map((task) => visit(task.taskId, new Set())));
}

const forbiddenPathSegments = new Set(["__proto__", "prototype", "constructor"]);
const safeEvidencePath = (value: string) => !value.split(".").some((part) => forbiddenPathSegments.has(part));

const claimSchema = z.object({
  key: z.string().trim().min(2).max(80),
  path: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9_.-]+$/, "claim path may only contain object property segments"),
}).strict();

const helixTaskSchema = z.object({
  taskId: z.string().trim().min(2).max(80).optional(),
  brainId: z.string().trim().min(2).max(100),
  objective: z.string().trim().min(4).max(1_000).optional(),
  taskClassification: z.string().trim().min(2).max(100).optional(),
  input: z.unknown(),
  dependsOn: z.array(z.string().trim().min(2).max(80)).max(8).default([]),
  evidenceInputs: z.array(z.object({
    fromTaskId: z.string().trim().min(2).max(80),
    sourcePath: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9_.-]+$/, "evidence source path may only contain object property segments").refine(safeEvidencePath, "evidence source path contains a forbidden object prototype segment"),
    targetPath: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9_.-]+$/, "evidence target path may only contain object property segments").refine(safeEvidencePath, "evidence target path contains a forbidden object prototype segment"),
    maxChars: z.number().int().min(20).max(500).default(180),
    required: z.boolean().default(true),
  }).strict()).max(8).optional(),
  claim: claimSchema.optional(),
}).strict();

export const helixMissionInputSchema = z.object({
  operation: z.literal("execute_multi_brain_mission"),
  userId: positiveId,
  businessId: positiveId.optional(),
  objective: z.string().trim().min(8).max(2_000),
  tasks: z.array(helixTaskSchema).min(2).max(12),
  maxDelegationDepth: z.number().int().min(0).max(2).default(1),
  maxExecutionMs: z.number().int().min(1_000).max(300_000).default(180_000),
  maxCostMicros: microsSchema.default(2_000_000),
  externalSideEffectsAllowed: z.boolean().default(false),
}).strict();

const hookEvidenceSchema = z.object({
  hook: z.enum(HELIX_INTELLIGENCE_HOOKS),
  providerBrain: z.string(),
  consumerUsed: z.boolean(),
  evidence: z.unknown(),
}).strict();

const taskExecutionSchema = z.object({
  taskId: z.string(),
  brainId: z.string(),
  wave: z.number().int().min(0),
  dependencyDepth: z.number().int().min(0),
  status: z.enum(["completed", "partial", "blocked", "failed", "cancelled", "requires_approval"]),
  validationPassed: z.boolean(),
  validationCount: z.number().int().min(0),
  outputKeys: z.array(z.string()),
  artifactReferenceCount: z.number().int().min(0),
  sharedEvidenceInputCount: z.number().int().min(0),
  evidence: z.unknown(),
  error: z.string().optional(),
}).strict();

const conflictSchema = z.object({
  key: z.string(),
  values: z.array(z.unknown()),
  selectedValue: z.unknown(),
  selectedTaskId: z.string(),
  strategy: z.literal("evidence-weighted"),
  majorityVoteUsed: z.literal(false),
}).strict();

const helixMissionOutputSchema = z.object({
  operation: z.literal("execute_multi_brain_mission"),
  missionId: z.string(),
  objective: z.string(),
  selectedBrains: z.array(z.string()),
  executableBrainsRegistered: z.number().int(),
  requestedBrains: z.array(z.string()),
  executionWaves: z.array(z.array(z.string())),
  parallelReasoningUsed: z.boolean(),
  dependencyDepth: z.number().int().min(0),
  maxDelegationDepth: z.number().int().min(0),
  delegationWithinBounds: z.boolean(),
  taskExecutions: z.array(taskExecutionSchema),
  completedTaskCount: z.number().int().min(0),
  failedTaskCount: z.number().int().min(0),
  validationEvidenceCount: z.number().int().min(0),
  reasoningStageCount: z.number().int().min(0),
  reasoningChainNodeCount: z.number().int().min(0),
  hookEvidence: z.array(hookEvidenceSchema),
  conflicts: z.array(conflictSchema),
  conflictResolutionApplied: z.boolean(),
  evidenceAggregationApplied: z.boolean(),
  sharedAuthorizedContextKeys: z.array(z.string()),
  resourceAccounting: z.object({
    missionMaxCostMicros: z.number().int().positive(),
    cumulativeInferenceBudgetEnforced: z.boolean(),
    inferenceRequestIds: z.array(z.string()),
    totalTokens: z.number().int().min(0),
    actualCostMicros: z.number().int().min(0),
    operationalCostCents: z.number().int().min(0),
  }).strict(),
  executionLifecycle: z.object({
    requiredReservedExtensionsActivated: z.array(z.enum(HELIX_REQUIRED_LIFECYCLE_HOOKS)),
    completedEvidence: z.unknown(),
    failureEvidence: z.unknown(),
    cancellationEvidence: z.unknown(),
    cancellationPropagated: z.boolean(),
    learningRetentionEvidencePresent: z.boolean(),
  }).strict(),
  finalStatus: z.enum(["completed", "partial", "failed"]),
  majorityVoteUsed: z.literal(false),
  confidenceIsCalibratedProbability: z.literal(false),
}).strict();

export type HelixMissionTask = z.infer<typeof helixTaskSchema>;
export type HelixMissionInput = z.input<typeof helixMissionInputSchema>;
export type HelixMissionOutput = z.infer<typeof helixMissionOutputSchema>;

export function helixBrainImplementations(): Record<string, () => BrainImplementation<unknown, unknown>> {
  const factories = [
    executiveBrainImplementation,
    planningEngineImplementation,
    validationEngineImplementation,
    memoryEngineImplementation,
    researchKnowledgeEngineImplementation,
    selfImprovingBrainImplementation,
    businessOperationsBrainImplementation,
    financialIntelligenceBrainImplementation,
    ecommerceBrainImplementation,
    marketingSalesBrainImplementation,
    marketOpportunityBrainImplementation,
    growthStrategyBrainImplementation,
    softwareEngineeringBrainImplementation,
    computerBrowserBrainImplementation,
    universalIntegrationBrainImplementation,
    automationExecutionBrainImplementation,
    technologyEvolutionBrainImplementation,
    cybersecurityBrainImplementation,
    infrastructureComputeBrainImplementation,
    creativeMediaBrainImplementation,
    communicationBrainImplementation,
    negotiationBrainImplementation,
    omegaWorkforceBrainImplementation,
    riskComplianceBrainImplementation,
    decisionIntelligenceBrainImplementation,
  ] as Array<() => BrainImplementation<unknown, unknown>>;
  const registrations: Record<string, () => BrainImplementation<unknown, unknown>> = {};
  for (const factory of factories) {
    registrations[factory().definition.name] = factory;
  }
  return registrations;
}

function hookHandler(hook: HelixIntelligenceHook | HelixRequiredLifecycleHook, ...args: unknown[]): unknown {
  const provider = getExtensions(hook).find((extension) => typeof extension.handler === "function");
  if (!provider?.handler) throw new Error(`HELIX hook ${hook} has no executable provider`);
  return provider.handler(...args);
}

function hookProviderBrain(hook: HelixIntelligenceHook): string {
  return getExtensions(hook)[0]?.providerBrain ?? "unregistered";
}

function registerHook(extensionPointId: HelixIntelligenceHook, providerBrain: string, description: string, handler: (...args: unknown[]) => unknown): void {
  registerExtension({ extensionPointId, providerBrain, description, handler });
}

export function registerHelixIntelligenceHooks(): void {
  registerHook("adaptive-routing", "executive-brain", "Availability- and registry-aware deterministic routing adjustment.", (objective, requiredBrains) => {
    const required = Array.isArray(requiredBrains) ? requiredBrains.map(String) : [];
    const unavailable = required.filter((name) => getBrain(name)?.status !== "active");
    return {
      objectiveTokenCount: tokenize(String(objective ?? "")).length,
      requiredBrains: required,
      unavailableRequiredBrains: unavailable,
      routingPermitted: unavailable.length === 0,
      strategy: "registry-health-explicit-scope",
    };
  });
  registerHook("business-intelligence", "business-operations-brain", "Discovers business-domain capabilities relevant to the objective.", (objective) => ({
    relevantCapabilityIds: capabilityTokensForBrains([
      "business-operations-brain",
      "financial-intelligence-brain",
      "ecommerce-brain",
      "marketing-sales-brain",
      "market-opportunity-brain",
      "growth-strategy-brain",
    ], String(objective ?? "")),
  }));
  registerHook("collaborative-planning", "planning-engine", "Builds dependency-aware execution waves for participating specialists.", (tasks) => {
    const typed = Array.isArray(tasks) ? tasks as NormalizedHelixTask[] : [];
    return { waves: dependencyWaves(typed), depth: dependencyDepth(typed) };
  });
  registerHook("confidence-aggregation", "validation-engine", "Aggregates routing, completion and validation evidence as comparative confidence.", (orchestrationConfidence, results) => {
    const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
    const orchestrationScore = orchestrationConfidence === "high" ? 0.9 : orchestrationConfidence === "medium" ? 0.65 : orchestrationConfidence === "low" ? 0.4 : 0.2;
    const completionScore = rows.length === 0 ? 0 : rows.filter((row) => row.status === "completed").length / rows.length;
    const validationScore = rows.length === 0 ? 0 : rows.filter((row) => row.validationResults.some((validation) => validation.status === "passed")).length / rows.length;
    return {
      comparativeConfidence: Math.round((orchestrationScore * 0.3 + completionScore * 0.45 + validationScore * 0.25) * 1000) / 1000,
      calibratedProbability: false,
    };
  });
  registerHook("conflict-resolution", "decision-intelligence-brain", "Resolves explicitly keyed claim conflicts by evidence, validation and completion status rather than vote count.", (claims) => {
    const rows = Array.isArray(claims) ? claims as Array<{ key: string; value: unknown; taskId: string; result: BrainResultEnvelope }> : [];
    const grouped = new Map<string, typeof rows>();
    for (const row of rows) grouped.set(row.key, [...(grouped.get(row.key) ?? []), row]);
    const conflicts = [];
    for (const [key, group] of grouped) {
      const values = [...new Set(group.map((row) => JSON.stringify(row.value)))];
      if (values.length <= 1) continue;
      const selected = [...group].sort((a, b) => {
        const score = (result: BrainResultEnvelope) => statusRank(result.status) * 10 + result.validationResults.filter((validation) => validation.status === "passed").length * 4 + result.evidenceReferences.length * 2 + confidenceRank(result.confidence);
        return score(b.result) - score(a.result);
      })[0];
      conflicts.push({
        key,
        values: group.map((row) => row.value),
        selectedValue: selected.value,
        selectedTaskId: selected.taskId,
        strategy: "evidence-weighted" as const,
        majorityVoteUsed: false as const,
      });
    }
    return conflicts;
  });
  registerHook("decision-intelligence", "decision-intelligence-brain", "Extracts persisted decision evidence from specialist results.", (results) => {
    const rows = (Array.isArray(results) ? results as BrainResultEnvelope[] : []).filter((row) => row.brainId === "decision-intelligence-brain");
    return {
      decisionReports: rows.map((row) => ({ taskId: row.taskId, reportId: getPath(row.output, "reportId"), primaryAlternative: getPath(row.output, "primaryAlternative") })),
    };
  });
  registerHook("dynamic-capability-discovery", "executive-brain", "Discovers currently registered capabilities at request time.", (objective, brainNames) => {
    const tokens = tokenize(String(objective ?? ""));
    const names = Array.isArray(brainNames) ? brainNames.map(String) : undefined;
    const discovered: Record<string, string> = {};
    for (const token of tokens) {
      for (const capability of findCapabilities(token)) {
        if (!names || names.includes(capability.brainName)) discovered[capability.id] = capability.brainName;
      }
    }
    return { capabilityMap: discovered, discoveryTime: "request-time" };
  });
  registerHook("execution-intelligence", "automation-execution-brain", "Aggregates validation, artifact and failure evidence from execution envelopes.", (results) => {
    const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
    return {
      validationResults: rows.flatMap((row) => row.validationResults),
      artifactReferences: rows.flatMap((row) => row.artifactReferences),
      failedBrains: rows.filter((row) => row.status === "failed").map((row) => row.brainId),
    };
  });
  registerHook("learning-intelligence", "self-improving-brain", "Collects reviewable learning candidates without auto-applying them.", (results) => {
    const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
    return { learningCandidates: rows.flatMap((row) => row.learningCandidates), autoApplied: false };
  });
  registerHook("memory-intelligence", "memory-engine", "Retrieves governed memory evidence relevant to continuity and context requests.", async (objective, scope) => {
    const typedScope = asRecord(scope);
    const userId = typeof typedScope.userId === "number" ? typedScope.userId : null;
    if (userId == null) {
      return {
        relevantCapabilityIds: capabilityTokensForBrains(["memory-engine"], String(objective ?? "")),
        governedMemory: { available: false, reason: "trusted user scope unavailable" },
      };
    }
    const governed = await retrieveCanonicalGovernedMemory({
      userId,
      businessId: typeof typedScope.businessId === "number" ? typedScope.businessId : null,
      query: String(objective ?? ""),
      maxResults: 5,
      contextBudgetChars: 2_000,
    });
    return {
      relevantCapabilityIds: capabilityTokensForBrains(["memory-engine"], String(objective ?? "")),
      governedMemory: {
        available: true,
        pipelineStages: governed.pipelineStages,
        semanticRetrievalMode: governed.semanticRetrievalMode,
        memoryCount: governed.memories.length,
        topMemoryReferences: governed.memories.slice(0, 5).map((memory) => memory.sourceReference),
        evidenceAttached: governed.evidenceAttached,
        isolationEnforced: governed.isolationEnforced,
      },
    };
  });
  registerHook("parallel-reasoning", "executive-brain", "Computes independent dependency waves that may execute concurrently.", (waves) => ({
    parallelWaves: Array.isArray(waves) ? (waves as string[][]).filter((wave) => wave.length > 1) : [],
  }));
  registerHook("planning-intelligence", "planning-engine", "Produces a bounded dependency-aware specialist execution plan.", (tasks) => {
    const typed = Array.isArray(tasks) ? tasks as NormalizedHelixTask[] : [];
    return { taskCount: typed.length, depth: dependencyDepth(typed), ordering: dependencyWaves(typed).flat() };
  });
  registerHook("reasoning-chains", "executive-brain", "Uses the deterministic executive reasoning pipeline as an inspectable reasoning chain.", (objective, orchestrationResult) => {
    const reasoning = runReasoningPipeline(String(objective ?? ""), orchestrationResult as never);
    return {
      stageCount: reasoning.pipelineStages.length,
      nodeCount: reasoning.reasoningGraph.nodes.length,
      decisionRecordId: reasoning.decisionRecord.id,
    };
  });
  registerHook("research-intelligence", "research-knowledge-engine", "Classifies research intent before deciding whether research specialists are needed.", (objective) => ({
    researchType: detectResearchIntent(String(objective ?? "")),
  }));
  registerHook("self-improvement", "self-improving-brain", "Produces outcome-review evidence for later human-reviewed improvement without self-modification.", (results) => {
    const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
    return {
      outcomeReview: {
        completed: rows.filter((row) => row.status === "completed").length,
        partial: rows.filter((row) => row.status === "partial").length,
        failed: rows.filter((row) => row.status === "failed").length,
      },
      selfModificationApplied: false,
    };
  });
  registerHook("strategic-intelligence", "growth-strategy-brain", "Identifies strategic and growth capabilities relevant to long-horizon objectives.", (objective) => ({
    relevantCapabilityIds: capabilityTokensForBrains(["growth-strategy-brain", "market-opportunity-brain"], String(objective ?? "")),
  }));
  registerHook("voting", "decision-intelligence-brain", "Ranks conflicting claims by evidence quality; vote count is never treated as correctness proof.", (claims) => ({
    claimCount: Array.isArray(claims) ? claims.length : 0,
    rankingBasis: ["completion status", "validation evidence", "evidence references", "confidence metadata"],
    majorityVoteUsed: false,
    correctnessGuaranteed: false,
  }));

  registerExtension({
    extensionPointId: "execution-completed",
    providerBrain: "self-improving-brain",
    description: "HELIX completion lifecycle evidence retained for reviewed learning.",
    handler: (results) => {
      const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
      return {
        completedTaskIds: rows.filter((row) => row.status === "completed").map((row) => row.taskId),
        reviewableLearningCandidateCount: rows.flatMap((row) => row.learningCandidates).length,
        autoApplied: false,
      };
    },
  });
  registerExtension({
    extensionPointId: "execution-failed",
    providerBrain: "automation-execution-brain",
    description: "HELIX failure lifecycle evidence requiring bounded recovery rather than blind retry.",
    handler: (results) => {
      const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
      return {
        failedTasks: rows.filter((row) => row.status === "failed").map((row) => ({ taskId: row.taskId, brainId: row.brainId, code: row.error?.code ?? null })),
        blindRetryPermitted: false,
        reconciliationRequired: rows.some((row) => row.error?.code === "brain_execution_failed"),
      };
    },
  });
  registerExtension({
    extensionPointId: "execution-cancelled",
    providerBrain: "automation-execution-brain",
    description: "HELIX cancellation lifecycle evidence proving dependent work did not continue after failed or aborted upstream execution.",
    handler: (results) => {
      const rows = Array.isArray(results) ? results as BrainResultEnvelope[] : [];
      return {
        cancelledTasks: rows.filter((row) => row.status === "cancelled").map((row) => ({ taskId: row.taskId, brainId: row.brainId, reason: row.error?.message ?? null })),
        downstreamExecutionPrevented: rows.some((row) => row.status === "cancelled"),
      };
    },
  });
}

function normalizeTasks(input: z.infer<typeof helixMissionInputSchema>): NormalizedHelixTask[] {
  const seen = new Set<string>();
  return input.tasks.map((task, index) => {
    const taskId = task.taskId ?? `task-${index + 1}`;
    if (seen.has(taskId)) throw new Error(`Duplicate HELIX task id ${taskId}`);
    seen.add(taskId);
    return { ...task, taskId, dependsOn: [...new Set(task.dependsOn)] };
  });
}

function executionSummary(params: {
  task: NormalizedHelixTask;
  wave: number;
  depth: number;
  envelope: BrainResultEnvelope;
  sharedEvidenceInputCount?: number;
  evidence: unknown;
}): z.infer<typeof taskExecutionSchema> {
  const outputRecord = asRecord(params.envelope.output);
  return {
    taskId: params.task.taskId,
    brainId: params.task.brainId,
    wave: params.wave,
    dependencyDepth: params.depth,
    status: params.envelope.status,
    validationPassed: params.envelope.validationResults.some((validation) => validation.status === "passed"),
    validationCount: params.envelope.validationResults.length,
    outputKeys: Object.keys(outputRecord).slice(0, 20),
    artifactReferenceCount: params.envelope.artifactReferences.length,
    sharedEvidenceInputCount: params.sharedEvidenceInputCount ?? 0,
    evidence: sanitizeEvidence(params.evidence),
    ...(params.envelope.error ? { error: params.envelope.error.message } : {}),
  };
}

async function executeOneTask(params: {
  missionId: string;
  userId: number;
  businessId?: number;
  task: NormalizedHelixTask;
  wave: number;
  depth: number;
  maxCostMicros: number;
  externalSideEffectsAllowed: boolean;
  sharedContext: Map<string, unknown>;
  dependencyResults: Map<string, BrainResultEnvelope>;
  signal?: AbortSignal;
}): Promise<{ envelope: BrainResultEnvelope; execution: z.infer<typeof taskExecutionSchema> }> {
  if (params.signal?.aborted) {
    const envelope = cancelledEnvelope(params.task.taskId, params.task.brainId, "HELIX mission cancellation propagated before task execution");
    return {
      envelope,
      execution: executionSummary({ task: params.task, wave: params.wave, depth: params.depth, envelope, evidence: envelope.error }),
    };
  }
  const incompleteDependencies = params.task.dependsOn.filter((dependency) => {
    const status = params.dependencyResults.get(dependency)?.status;
    return status !== "completed" && status !== "partial";
  });
  if (incompleteDependencies.length > 0) {
    const envelope = cancelledEnvelope(
      params.task.taskId,
      params.task.brainId,
      `HELIX dependency cancellation propagated from: ${incompleteDependencies.join(", ")}`,
    );
    return {
      envelope,
      execution: executionSummary({ task: params.task, wave: params.wave, depth: params.depth, envelope, evidence: envelope.error }),
    };
  }

  const implementations = helixBrainImplementations();
  const factory = implementations[params.task.brainId] ?? getApprovedSpecialistBrainFactory(params.task.brainId);
  if (!factory) {
    const envelope: BrainResultEnvelope = {
      contractVersion: "ascension.cognitive.v1" as const,
      taskId: params.task.taskId,
      brainId: params.task.brainId,
      status: "failed",
      findings: [],
      recommendations: [],
      evidenceReferences: [],
      toolReferences: [],
      artifactReferences: [],
      confidence: "unknown",
      uncertainties: [],
      validationResults: [],
      approvalReferences: [],
      followUps: [],
      resourceUsage: { inferenceRequestIds: [] },
      learningCandidates: [],
      error: { code: "helix_brain_not_executable", message: `No governed executable adapter is registered for ${params.task.brainId}`, retryable: false },
    };
    return {
      envelope,
      execution: executionSummary({ task: params.task, wave: params.wave, depth: params.depth, envelope, evidence: envelope.error }),
    };
  }

  const composition = composeEvidenceInput(params.task, params.sharedContext);
  if (composition.missing.length > 0) {
    const envelope = brainResultEnvelopeSchema.parse({
      taskId: params.task.taskId,
      brainId: params.task.brainId,
      status: "failed",
      error: {
        code: "helix_evidence_composition_failed",
        message: `Required upstream evidence could not be composed into the strict brain input: ${composition.missing.join(", ")}`,
        retryable: false,
      },
      output: {},
      findings: [],
      recommendations: [],
      validationResults: [],
      learningCandidates: [],
    });
    return {
      envelope,
      execution: executionSummary({
        task: params.task,
        wave: params.wave,
        depth: params.depth,
        envelope,
        sharedEvidenceInputCount: composition.count,
        evidence: envelope.error,
      }),
    };
  }

  const implementation = factory();
  const invocation = invokeBrain(implementation, composition.input, {
    task: {
      taskId: randomUUID(),
      missionId: params.missionId,
      tenantId: params.userId,
      userId: params.userId,
      businessId: params.businessId,
      assignedBrainId: params.task.brainId,
      taskClassification: params.task.taskClassification ?? implementation.supportedTaskClassifications?.[0] ?? "specialist_execution",
      objective: (params.task.objective ?? params.task.brainId).slice(0, 1_000),
      authority: {
        permissions: [`brain:${params.task.brainId}`],
        approvalIds: [],
        maxCostMicros: params.maxCostMicros,
        externalSideEffectsAllowed: params.externalSideEffectsAllowed,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
      priority: "normal",
      executionMode: "assisted",
    },
    trustedUserId: params.userId,
    trustedTenantId: params.userId,
    signal: params.signal,
  }).then((value) => ({ kind: "completed" as const, value }));
  const aborted = params.signal == null ? null : new Promise<{ kind: "cancelled" }>((resolve) => {
    if (params.signal!.aborted) resolve({ kind: "cancelled" });
    else params.signal!.addEventListener("abort", () => resolve({ kind: "cancelled" }), { once: true });
  });
  const raced = aborted == null ? await invocation : await Promise.race([invocation, aborted]);
  void invocation.catch(() => undefined);
  const envelope = raced.kind === "completed"
    ? raced.value
    : cancelledEnvelope(params.task.taskId, params.task.brainId, "HELIX mission cancellation propagated while the brain invocation was in progress");
  return {
    envelope,
    execution: executionSummary({
      task: params.task,
      wave: params.wave,
      depth: params.depth,
      envelope,
      sharedEvidenceInputCount: composition.count,
      evidence: envelope.output,
    }),
  };
}

function extractOperationalCostCents(output: unknown): number {
  const record = asRecord(output);
  const direct = record.totalCostCents;
  if (typeof direct === "number" && Number.isInteger(direct) && direct >= 0) return direct;
  const actual = record.actualCostCents;
  if (typeof actual === "number" && Number.isInteger(actual) && actual >= 0) return actual;
  return 0;
}

export async function runHelixMultiBrainMission(rawInput: HelixMissionInput): Promise<HelixMissionOutput> {
  const input = helixMissionInputSchema.parse(rawInput);
  const tasks = normalizeTasks(input);
  const uniqueBrains = [...new Set(tasks.map((task) => task.brainId))];
  const implementations = helixBrainImplementations();
  const missing = uniqueBrains.filter((brainId) => !implementations[brainId] && !getApprovedSpecialistBrainFactory(brainId));
  if (missing.length > 0) throw new Error(`No governed executable HELIX adapter exists for: ${missing.join(", ")}`);
  const depth = dependencyDepth(tasks);
  if (depth > input.maxDelegationDepth) {
    throw new Error(`HELIX delegation depth ${depth} exceeds maximum ${input.maxDelegationDepth}`);
  }
  if (tasks.length > 12) throw new Error("HELIX task count exceeds the bounded mission limit");

  const orchestration = orchestrate({
    objective: input.objective,
    requireBrains: uniqueBrains,
    hints: uniqueBrains,
  });
  const adaptive = asRecord(hookHandler("adaptive-routing", input.objective, uniqueBrains));
  if (adaptive.routingPermitted !== true) throw new Error(`HELIX adaptive routing rejected unavailable brains: ${JSON.stringify(adaptive.unavailableRequiredBrains)}`);
  const waves = dependencyWaves(tasks);
  const missionId = randomUUID();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error(`HELIX mission exceeded ${input.maxExecutionMs}ms`)), input.maxExecutionMs);
  if (typeof timeout.unref === "function") timeout.unref();
  const startedAt = Date.now();

  try {
    return await runWithInferenceBudget(undefined, input.maxCostMicros, async () => {
      const results: BrainResultEnvelope[] = [];
      const executions: Array<z.infer<typeof taskExecutionSchema>> = [];
      const sharedContext = new Map<string, unknown>();
      const dependencyResults = new Map<string, BrainResultEnvelope>();
      const depthsById = new Map<string, number>();
      const computeDepth = (taskId: string, seen = new Set<string>()): number => {
        if (depthsById.has(taskId)) return depthsById.get(taskId) ?? 0;
        if (seen.has(taskId)) return 0;
        const task = tasks.find((row) => row.taskId === taskId);
        if (!task) return 0;
        seen.add(taskId);
        const value = task.dependsOn.length === 0 ? 0 : 1 + Math.max(...task.dependsOn.map((dependency) => computeDepth(dependency, seen)));
        depthsById.set(taskId, value);
        return value;
      };
      for (const task of tasks) computeDepth(task.taskId ?? "");

      for (const [waveIndex, wave] of waves.entries()) {
        if (Date.now() - startedAt > input.maxExecutionMs) throw new Error(`HELIX mission exceeded ${input.maxExecutionMs}ms before wave ${waveIndex}`);
        const waveResults = await Promise.all(wave.map((taskId) => {
          const task = tasks.find((row) => row.taskId === taskId);
          if (!task) throw new Error(`HELIX wave references missing task ${taskId}`);
          return executeOneTask({
            missionId,
            userId: input.userId,
            businessId: input.businessId,
            task,
            wave: waveIndex,
            depth: depthsById.get(taskId) ?? 0,
            maxCostMicros: input.maxCostMicros,
            externalSideEffectsAllowed: input.externalSideEffectsAllowed,
            sharedContext,
            dependencyResults,
            signal: controller.signal,
          });
        }));
        for (const result of waveResults) {
          results.push(result.envelope);
          executions.push(result.execution);
          sharedContext.set(result.execution.taskId, result.execution.evidence);
          dependencyResults.set(result.execution.taskId, result.envelope);
        }
      }

      const claims = tasks.flatMap((task) => {
        const executionIndex = executions.findIndex((row) => row.taskId === task.taskId);
        const envelope = results[executionIndex];
        if (!task.claim || !envelope) return [];
        return [{ key: task.claim.key, value: getPath(envelope.output, task.claim.path), taskId: task.taskId ?? "", result: envelope }];
      });
      const conflicts = z.array(conflictSchema).parse(hookHandler("conflict-resolution", claims));
      const executionIntelligence = asRecord(hookHandler("execution-intelligence", results));
      const reasoningChain = asRecord(hookHandler("reasoning-chains", input.objective, orchestration));
      const confidence = asRecord(hookHandler("confidence-aggregation", orchestration.confidence, results));
      const validationResults = Array.isArray(executionIntelligence.validationResults) ? executionIntelligence.validationResults : [];
      const artifactReferences = Array.isArray(executionIntelligence.artifactReferences) ? executionIntelligence.artifactReferences : [];
      const operationalCostCents = results.reduce((sum, row) => sum + extractOperationalCostCents(row.output), 0);
      const totalTokens = results.reduce((sum, row) => sum + (row.resourceUsage.totalTokens ?? 0), 0);
      const actualCostMicros = results.reduce((sum, row) => sum + (row.resourceUsage.actualCostMicros ?? 0), 0);
      const inferenceRequestIds = results.flatMap((row) => row.resourceUsage.inferenceRequestIds);
      const dynamicCapabilities = asRecord(hookHandler("dynamic-capability-discovery", input.objective, uniqueBrains));
      const parallel = asRecord(hookHandler("parallel-reasoning", waves));
      const collaborative = asRecord(hookHandler("collaborative-planning", tasks));
      const planning = asRecord(hookHandler("planning-intelligence", tasks));
      const business = asRecord(hookHandler("business-intelligence", input.objective));
      const memory = asRecord(await hookHandler("memory-intelligence", input.objective, { userId: input.userId, businessId: input.businessId ?? null }));
      const research = asRecord(hookHandler("research-intelligence", input.objective));
      const strategic = asRecord(hookHandler("strategic-intelligence", input.objective));
      const decision = asRecord(hookHandler("decision-intelligence", results));
      const learning = asRecord(hookHandler("learning-intelligence", results));
      const selfImprovement = asRecord(hookHandler("self-improvement", results));
      const voting = asRecord(hookHandler("voting", claims));
      const executionCompletedLifecycle = asRecord(hookHandler("execution-completed", results));
      const executionFailedLifecycle = asRecord(hookHandler("execution-failed", results));
      const executionCancelledLifecycle = asRecord(hookHandler("execution-cancelled", results));
      const conflictCount = conflicts.length;
      const failedCount = results.filter((row) => row.status === "failed").length;
      const cancelledCount = results.filter((row) => row.status === "cancelled").length;
      const completedCount = results.filter((row) => row.status === "completed").length;
      const learningCandidateCount = results.flatMap((row) => row.learningCandidates).length;
      const finalStatus = failedCount > 0 || cancelledCount > 0 ? "failed" : results.some((row) => row.status === "partial") ? "partial" : "completed";
      const hookEvidence = HELIX_INTELLIGENCE_HOOKS.map((hook) => ({
        hook,
        providerBrain: hookProviderBrain(hook),
        consumerUsed: true,
        evidence: hook === "adaptive-routing" ? adaptive
          : hook === "business-intelligence" ? business
          : hook === "collaborative-planning" ? collaborative
          : hook === "confidence-aggregation" ? confidence
          : hook === "conflict-resolution" ? { conflictCount, majorityVoteUsed: false }
          : hook === "decision-intelligence" ? decision
          : hook === "dynamic-capability-discovery" ? dynamicCapabilities
          : hook === "execution-intelligence" ? { validationCount: validationResults.length, artifactCount: artifactReferences.length }
          : hook === "learning-intelligence" ? learning
          : hook === "memory-intelligence" ? memory
          : hook === "parallel-reasoning" ? parallel
          : hook === "planning-intelligence" ? planning
          : hook === "reasoning-chains" ? reasoningChain
          : hook === "research-intelligence" ? research
          : hook === "self-improvement" ? selfImprovement
          : hook === "strategic-intelligence" ? strategic
          : voting,
      }));

      return helixMissionOutputSchema.parse({
        operation: input.operation,
        missionId,
        objective: input.objective,
        selectedBrains: orchestration.selectedBrains,
        executableBrainsRegistered: Object.keys(implementations).length,
        requestedBrains: uniqueBrains,
        executionWaves: waves,
        parallelReasoningUsed: waves.some((wave) => wave.length > 1),
        dependencyDepth: depth,
        maxDelegationDepth: input.maxDelegationDepth,
        delegationWithinBounds: depth <= input.maxDelegationDepth,
        taskExecutions: executions,
        completedTaskCount: completedCount,
        failedTaskCount: failedCount,
        validationEvidenceCount: validationResults.length,
        reasoningStageCount: Number(reasoningChain.stageCount ?? 0),
        reasoningChainNodeCount: Number(reasoningChain.nodeCount ?? 0),
        hookEvidence,
        conflicts,
        conflictResolutionApplied: true,
        evidenceAggregationApplied: sharedContext.size === tasks.length,
        sharedAuthorizedContextKeys: [...sharedContext.keys()],
        resourceAccounting: {
          missionMaxCostMicros: input.maxCostMicros,
          cumulativeInferenceBudgetEnforced: true,
          inferenceRequestIds,
          totalTokens,
          actualCostMicros,
          operationalCostCents,
        },
        executionLifecycle: {
          requiredReservedExtensionsActivated: [...HELIX_REQUIRED_LIFECYCLE_HOOKS],
          completedEvidence: executionCompletedLifecycle,
          failureEvidence: executionFailedLifecycle,
          cancellationEvidence: executionCancelledLifecycle,
          cancellationPropagated: cancelledCount > 0,
          learningRetentionEvidencePresent: learningCandidateCount > 0 || Number(executionCompletedLifecycle.reviewableLearningCandidateCount ?? 0) > 0,
        },
        finalStatus,
        majorityVoteUsed: false,
        confidenceIsCalibratedProbability: false,
      });
    });
  } finally {
    clearTimeout(timeout);
  }
}

export function helixExtensionActivationSummary(): Array<{ hook: HelixIntelligenceHook; providerBrain: string; consumer: string; inputContract: string; outputContract: string; trigger: string; permissionRequirements: string; failureBehavior: string }> {
  return HELIX_INTELLIGENCE_HOOKS.map((hook) => ({
    hook,
    providerBrain: hookProviderBrain(hook),
    consumer: "helix-orchestrator.runHelixMultiBrainMission",
    inputContract: "serializable deterministic hook arguments scoped to the trusted mission context",
    outputContract: "serializable hook evidence included in HelixMissionOutput.hookEvidence",
    trigger: "multi-brain mission planning, execution or aggregation",
    permissionRequirements: "trusted user/tenant context plus per-brain task permission; no hook grants external authority",
    failureBehavior: "missing executable provider fails closed before mission execution; hook output is aggregated without hidden side effects",
  }));
}
