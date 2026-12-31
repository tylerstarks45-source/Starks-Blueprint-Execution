import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { BrainDefinition } from "./types";
import { runWithInferenceBudget } from "./inference-budget";
import {
  brainTaskEnvelopeSchema,
  brainResultEnvelopeSchema,
  type BrainResultEnvelope,
  type BrainTaskEnvelope,
  type CognitiveExecutionAuthority,
  type CognitiveTelemetryEvent,
  cognitiveTelemetryEventSchema,
} from "./contracts";

// ─── Standard brain invocation surface ───────────────────────────────────────
// Existing brains keep their current implementations. This additive interface
// gives HELIX and future specialized brains one governed invocation lifecycle
// without granting any brain authority over its own permissions.

export interface BrainInvocationContext {
  task: z.input<typeof brainTaskEnvelopeSchema>;
  trustedUserId?: string | number;
  trustedTenantId?: string | number;
  systemScope?: boolean;
  signal?: AbortSignal;
  emitTelemetry?: (event: CognitiveTelemetryEvent) => void | Promise<void>;
}

export interface BrainImplementation<TInput = unknown, TResult = unknown> {
  definition: BrainDefinition;
  inputSchema?: z.ZodType<TInput>;
  outputSchema?: z.ZodType<TResult>;
  memoryPolicy: {
    readScopes: string[];
    writeScopes: string[];
    crossBusinessAccess: "deny" | "same-business" | "approved-only";
  };
  authorityRequirements?: {
    permission?: string;
    externalSideEffects?: boolean;
    destructive?: boolean;
    financial?: boolean;
    production?: boolean;
  };
  supportedTaskClassifications?: string[];
  modelProfiles?: string[];
  authorizedToolReferences?: string[];
  resourceLimits?: {
    maxExecutionMs?: number;
    maxInferenceRequests?: number;
    maxCostMicros?: number;
  };
  evaluationSuiteReference?: string;
  execute: (input: TInput, context: BrainInvocationContext) => Promise<TResult>;
  validateOutcome?: (output: TResult, context: BrainInvocationContext) => Promise<{ passed: boolean; summary: string }>;
  captureLearning?: (output: TResult, context: BrainInvocationContext) => Promise<BrainResultEnvelope["learningCandidates"]>;
}

export class BrainAuthorityError extends Error {
  readonly code = "brain_authority_denied";
  constructor(message: string) {
    super(message);
    this.name = "BrainAuthorityError";
  }
}

function idsDiffer(a: string | number | undefined, b: string | number | undefined): boolean {
  return a != null && b != null && String(a) !== String(b);
}

export function validateTaskAgainstTrustedContext(task: BrainTaskEnvelope, context: Pick<BrainInvocationContext, "trustedUserId" | "trustedTenantId" | "systemScope">): void {
  if (context.systemScope === true) {
    if (task.userId != null && context.trustedUserId == null) {
      throw new BrainAuthorityError("System-scoped brain task cannot carry an unverified user scope");
    }
    if (task.tenantId != null && context.trustedTenantId == null) {
      throw new BrainAuthorityError("System-scoped brain task cannot carry an unverified tenant scope");
    }
    if (idsDiffer(task.userId, context.trustedUserId)) {
      throw new BrainAuthorityError("System-scoped brain task user scope does not match the trusted execution context");
    }
    if (idsDiffer(task.tenantId, context.trustedTenantId)) {
      throw new BrainAuthorityError("System-scoped brain task tenant scope does not match the trusted execution context");
    }
    return;
  }
  if (context.trustedUserId == null || context.trustedTenantId == null) {
    throw new BrainAuthorityError("Brain invocation requires a trusted user and tenant execution context");
  }
  if (task.userId == null || task.tenantId == null) {
    throw new BrainAuthorityError("Brain task requires explicit user and tenant scope");
  }
  if (idsDiffer(task.userId, context.trustedUserId)) {
    throw new BrainAuthorityError("Brain task user scope does not match the trusted execution context");
  }
  if (idsDiffer(task.tenantId, context.trustedTenantId)) {
    throw new BrainAuthorityError("Brain task tenant scope does not match the trusted execution context");
  }
}

export function assertTaskAuthority(authority: CognitiveExecutionAuthority, requirements: {
  permission?: string;
  externalSideEffects?: boolean;
  destructive?: boolean;
  financial?: boolean;
  production?: boolean;
} = {}): void {
  if (requirements.permission && !authority.permissions.includes(requirements.permission)) {
    throw new BrainAuthorityError(`Missing required brain permission: ${requirements.permission}`);
  }
  if (requirements.externalSideEffects && !authority.externalSideEffectsAllowed) {
    throw new BrainAuthorityError("External side effects require explicit authority");
  }
  if (requirements.destructive && !authority.destructiveActionsAllowed) {
    throw new BrainAuthorityError("Destructive actions require explicit authority");
  }
  if (requirements.financial && !authority.financialActionsAllowed) {
    throw new BrainAuthorityError("Financial actions require explicit authority");
  }
  if (requirements.production && !authority.productionActionsAllowed) {
    throw new BrainAuthorityError("Production actions require explicit authority");
  }
}

async function emitSafely(context: BrainInvocationContext, eventType: CognitiveTelemetryEvent["eventType"], summary: string, metrics: Record<string, number> = {}): Promise<void> {
  try {
    const task = context.task;
    const event = cognitiveTelemetryEventSchema.parse({
      eventId: randomUUID(),
      eventType,
      context: {
        traceId: `trace-${task.taskId}`,
        requestId: task.taskId,
        tenantId: task.tenantId,
        userId: task.userId,
        businessId: task.businessId,
        projectId: task.projectId,
        missionId: task.missionId,
        parentTaskId: task.parentTaskId,
        actorType: task.userId != null ? "user" : "system",
      },
      brainId: task.assignedBrainId,
      summary,
      metrics,
      occurredAt: new Date().toISOString(),
    });
    await context.emitTelemetry?.(event);
  } catch {
    // Telemetry must never become an execution authority or availability dependency.
  }
}

export async function invokeBrain<TInput, TResult>(brain: BrainImplementation<TInput, TResult>, input: TInput, context: BrainInvocationContext): Promise<BrainResultEnvelope> {
  const task = brainTaskEnvelopeSchema.parse(context.task);
  await emitSafely(context, "brain_task_received", `Brain ${brain.definition.name} received task ${task.taskId}`);
  try {
    validateTaskAgainstTrustedContext(task, context);
    if (task.assignedBrainId !== brain.definition.name) {
      throw new BrainAuthorityError(`Task is assigned to ${task.assignedBrainId}, not ${brain.definition.name}`);
    }
    if (brain.supportedTaskClassifications?.length) {
      if (!task.taskClassification) throw new BrainAuthorityError(`Task classification is required for ${brain.definition.name}`);
      if (!brain.supportedTaskClassifications.includes(task.taskClassification)) {
        throw new BrainAuthorityError(`Task classification ${task.taskClassification} is not supported by ${brain.definition.name}`);
      }
    }
    assertTaskAuthority(task.authority, brain.authorityRequirements ?? {});
    const maxCostMicros = brain.resourceLimits?.maxCostMicros;
    if (maxCostMicros != null && (task.authority.maxCostMicros == null || task.authority.maxCostMicros > maxCostMicros)) {
      throw new BrainAuthorityError(`Brain resource limit requires authority maxCostMicros of at most ${maxCostMicros}`);
    }
    if (brain.inputSchema) input = brain.inputSchema.parse(input);
    const maxExecutionMs = brain.resourceLimits?.maxExecutionMs;
    const timeoutController = maxExecutionMs == null ? undefined : new AbortController();
    const timeoutSignal = timeoutController
      ? context.signal ? AbortSignal.any([context.signal, timeoutController.signal]) : timeoutController.signal
      : context.signal;
    const invocationContext = { ...context, task, signal: timeoutSignal };
    let output: TResult;
    let executionTimer: NodeJS.Timeout | undefined;
    try {
      const costLimits = [brain.resourceLimits?.maxCostMicros, task.authority.maxCostMicros].filter((value): value is number => value != null);
      const effectiveMaxCostMicros = costLimits.length > 0 ? Math.min(...costLimits) : undefined;
      const executeWithinBudget = () => runWithInferenceBudget(brain.resourceLimits?.maxInferenceRequests, effectiveMaxCostMicros, () => brain.execute(input, invocationContext));
      output = maxExecutionMs == null
        ? await executeWithinBudget()
        : await Promise.race([
            executeWithinBudget(),
            new Promise<never>((_, reject) => {
              executionTimer = setTimeout(() => {
                timeoutController?.abort(new Error(`Brain execution exceeded ${maxExecutionMs}ms resource limit`));
                reject(new Error(`Brain execution exceeded ${maxExecutionMs}ms resource limit`));
              }, maxExecutionMs);
            }),
          ]);
    } finally {
      if (executionTimer) clearTimeout(executionTimer);
    }
    if (brain.outputSchema) brain.outputSchema.parse(output);
    const validation = brain.validateOutcome ? await brain.validateOutcome(output, { ...context, task }) : undefined;
    const learningCandidates = brain.captureLearning ? await brain.captureLearning(output, { ...context, task }) : [];
    const result: BrainResultEnvelope = brainResultEnvelopeSchema.parse({
      taskId: task.taskId,
      brainId: brain.definition.name,
      status: validation && !validation.passed ? "partial" : "completed",
      output,
      findings: [],
      recommendations: [],
      validationResults: validation ? [{ validator: `${brain.definition.name}.outcome`, status: validation.passed ? "passed" : "warning", summary: validation.summary }] : [],
      learningCandidates: learningCandidates ?? [],
    });
    await emitSafely(context, "brain_task_completed", `Brain ${brain.definition.name} completed task ${task.taskId}`);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await emitSafely(context, "brain_task_failed", `Brain ${brain.definition.name} failed task ${task.taskId}: ${message}`);
    return brainResultEnvelopeSchema.parse({
      taskId: task.taskId,
      brainId: brain.definition.name,
      status: "failed",
      error: {
        code: err instanceof BrainAuthorityError ? err.code : "brain_execution_failed",
        message,
        retryable: false,
      },
    });
  }
}
