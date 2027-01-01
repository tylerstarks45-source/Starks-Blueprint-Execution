import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { db, computeSessionsTable, type ComputeSession } from "@workspace/db";
import { enqueueCanonicalRuntimeJob } from "../architectural-consolidation";
import type { ComputeProviderGateway, ComputeSessionState } from "./contracts";
import { createComputeProvider } from "./provider-gateway";
import {
  ComputeSessionError,
  createComputeSessionIntent,
  getComputeSessionForUser,
  provisionComputeSession,
  recordComputeEvent,
  transitionComputeSession,
  type ComputeFinancialAuthorizer,
  type CreateComputeSessionInput,
} from "./sessions";
import { runComputeExecutionCycle, type ComputeExecutionCycleResult } from "./reasoning";
import { reconcileComputeSessionCredits } from "./credits";
import { assertComputePermission, type ComputePermissionKey } from "./security";
import type { decideComputeActionWithOpenRouter } from "./reasoning";

export const COMPUTE_ORCHESTRATOR_VERSION = "nexus-compute-orchestrator/v1";

export interface ComputeOrchestratorDeps {
  provider?: ComputeProviderGateway;
  financialAuthorizer?: ComputeFinancialAuthorizer;
  decide?: typeof decideComputeActionWithOpenRouter;
  skipPermissionEnforcement?: boolean;
}

function defaultProvider(): ComputeProviderGateway {
  return createComputeProvider();
}

function stableWorkflowJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableWorkflowJson).join(",")}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableWorkflowJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export async function startComputeWorkflow(userId: number, input: CreateComputeSessionInput & {
  objective: string;
  maxSteps?: number;
  runInBackground?: boolean;
  runAfterMs?: number;
  releaseOnComplete?: boolean;
}, deps: ComputeOrchestratorDeps = {}): Promise<{ session: ComputeSession; deduplicated: boolean; jobId?: string; result?: ComputeExecutionCycleResult }> {
  if (!input.objective.trim()) throw new ComputeSessionError("objective is required", 400, "objective_required");
  const key = input.idempotencyKey?.trim() || `compute-workflow-${createHash("sha256").update(stableWorkflowJson({ userId, input })).digest("hex").slice(0, 40)}`;
  const created = await createComputeSessionIntent(userId, { ...input, idempotencyKey: key });
  if (input.runInBackground !== false) {
    const jobId = await enqueueCanonicalRuntimeJob("compute_execute_task", {
      userId,
      businessId: created.session.businessId ?? undefined,
      sessionId: created.session.sessionId,
      objective: input.objective,
      maxSteps: input.maxSteps,
      releaseOnComplete: input.releaseOnComplete ?? true,
    }, {
      userId,
      businessId: created.session.businessId,
      idempotencyKey: `compute-execute:${created.session.sessionId}`,
      timeoutMs: 15 * 60_000,
      runAfterMs: input.runAfterMs,
    });
    await db.update(computeSessionsTable).set({ runtimeJobId: jobId, updatedAt: new Date() }).where(eq(computeSessionsTable.id, created.session.id));
    await recordComputeEvent(created.session.id, "runtime_job_enqueued", "Compute execution task enqueued in the existing durable runtime", { jobId }, "system");
    return { ...created, jobId };
  }
  const result = await executeComputeWorkflow(userId, {
    sessionId: created.session.sessionId,
    objective: input.objective,
    maxSteps: input.maxSteps,
    releaseOnComplete: input.releaseOnComplete ?? true,
  }, deps);
  return { ...created, result };
}

export async function executeComputeWorkflow(userId: number, input: {
  sessionId: string;
  objective: string;
  maxSteps?: number;
  releaseOnComplete?: boolean;
}, deps: ComputeOrchestratorDeps = {}): Promise<ComputeExecutionCycleResult> {
  const provider = deps.provider ?? defaultProvider();
  const session = await provisionComputeSession(userId, input.sessionId, {
    provider,
    financialAuthorizer: deps.financialAuthorizer,
  });
  if (!["ready", "idle"].includes(session.state)) {
    const reason = session.state === "authorization_pending"
      ? "Compute execution blocked before provisioning because compute credit reservation is unavailable"
      : session.state === "intent_created"
        ? "Compute execution blocked before provisioning because profile activation, provider activation or financial authorization is incomplete"
        : `Compute execution cannot start because session state is ${session.state}${session.error ? `: ${session.error}` : ""}`;
    return {
      status: "failed",
      summary: reason,
      steps: [],
    };
  }
  const result = await runComputeExecutionCycle({
    userId,
    sessionId: input.sessionId,
    objective: input.objective,
    maxSteps: input.maxSteps,
    provider,
    decide: deps.decide,
  });
  if (input.releaseOnComplete !== false) {
    try {
      await lifecycleComputeSession(userId, input.sessionId, "terminate", { provider, skipPermissionEnforcement: true });
      result.resourceRelease = "terminated";
    } catch {
      result.resourceRelease = "termination_unverified";
    }
  } else {
    result.resourceRelease = "not_requested";
  }
  return result;
}

function executionIntentFromSession(session: ComputeSession): import("./contracts").ComputeExecutionIntent {
  return {
    intentId: session.sessionId,
    userId: session.userId,
    businessId: session.businessId,
    workspaceId: session.workspaceId,
    missionId: session.missionId == null ? null : String(session.missionId),
    runtimeJobId: session.runtimeJobId,
    profileKey: session.profileKey as import("./contracts").ComputeProfileKey,
    idempotencyKey: session.idempotencyKey,
    maximumAuthorizedCostMicros: String(session.maximumAuthorizedCostMicros),
    shutdownAllowanceMicros: String(session.shutdownAllowanceMicros),
    expiresAt: session.authorizationExpiresAt?.toISOString() ?? new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

async function transitionRecoveredProviderState(session: ComputeSession, target: ComputeSessionState, patch: Partial<typeof computeSessionsTable.$inferInsert>, message: string): Promise<ComputeSession> {
  const working = session.state === "reconciling"
    ? session
    : await transitionComputeSession(session.id, [session.state], "reconciling", {}, "system", "Compute provider recovery reconciliation started");
  if (target === "reconciling") {
    const [updated] = await db.update(computeSessionsTable).set({ ...patch, error: null, updatedAt: new Date() }).where(eq(computeSessionsTable.id, working.id)).returning();
    return updated!;
  }
  return transitionComputeSession(working.id, "reconciling", target, { ...patch, error: target === "recovery_required" ? "provider state could not be verified" : null }, "system", message);
}

export async function lifecycleComputeSession(userId: number, sessionId: string, operation: "suspend" | "resume" | "terminate" | "reconcile" | "recover", deps: ComputeOrchestratorDeps = {}): Promise<ComputeSession> {
  const provider = deps.provider ?? defaultProvider();
  const session = await getComputeSessionForUser(userId, sessionId);
  if (!session) throw new ComputeSessionError("Compute session not found", 404, "not_found");
  if (deps.skipPermissionEnforcement !== true) {
    const permissions: ComputePermissionKey[] = operation === "suspend"
      ? ["compute.session.pause"]
      : operation === "resume"
        ? ["compute.session.resume"]
        : operation === "terminate"
          ? ["compute.session.stop"]
          : ["compute.session.view", "compute.session.control"];
    for (const permission of permissions) await assertComputePermission(userId, permission, { businessId: session.businessId, workspaceId: session.workspaceId });
  }
  if (operation === "terminate" && session.state === "terminated") return session;
  const reference = session.providerId && session.providerComputerId
    ? {
      providerId: session.providerId,
      providerComputerId: session.providerComputerId,
      providerState: session.providerState ?? "unknown",
      metadata: (session.providerReference ?? {}) as Record<string, unknown>,
    }
    : null;

  if (operation === "reconcile") {
    if (!reference) {
      if (!["terminated", "failed"].includes(session.state)) {
        return transitionComputeSession(session.id, [session.state], "reconciling", {}, "system", "No provider reference exists; reconciliation started").catch(async () => {
          await recordComputeEvent(session.id, "reconciliation_required", "No provider reference exists for non-terminal session", {}, "system");
          return session;
        });
      }
      return session;
    }
    if (session.state !== "reconciling") {
      await transitionComputeSession(session.id, [session.state], "reconciling", {}, "system", "Provider reconciliation started");
    }
    const report = await provider.inspectComputer(reference);
    const nextState: ComputeSessionState = report.state === "provider_unknown" ? "recovery_required" : report.state;
    const updated = nextState === "reconciling"
      ? (await db.update(computeSessionsTable).set({
        providerState: report.reference.providerState,
        providerReference: { ...report.reference },
        lastProviderObservedAt: new Date(report.providerObservedAt),
        error: null,
        updatedAt: new Date(),
      }).where(eq(computeSessionsTable.id, session.id)).returning())[0]
      : await transitionComputeSession(session.id, "reconciling", nextState, {
        providerState: report.reference.providerState,
        providerReference: { ...report.reference },
        lastProviderObservedAt: new Date(report.providerObservedAt),
        error: nextState === "recovery_required" ? "provider state could not be verified" : null,
      }, "system", `Provider state reconciled to ${nextState}`);
    await recordComputeEvent(session.id, "provider_reconciled", `Provider state reconciled to ${nextState}`, { providerState: report.reference.providerState }, "system");
    return updated!;
  }

  if (!reference) {
    if (operation === "recover" && !["terminated", "failed"].includes(session.state)) {
      const recovered = await provider.recoverSession(executionIntentFromSession(session));
      const target = recovered.state === "provider_unknown" ? "recovery_required" : recovered.state;
      const updated = await transitionRecoveredProviderState(session, target, {
        providerId: recovered.reference.providerId,
        providerComputerId: recovered.reference.providerComputerId,
        providerState: recovered.reference.providerState,
        providerReference: { ...recovered.reference },
        lastProviderObservedAt: new Date(recovered.providerObservedAt),
      }, `Provider computer recovered by intent metadata to ${target}`);
      await recordComputeEvent(session.id, "provider_session_recovered", "Provider computer recovered by intent metadata", { providerComputerId: recovered.reference.providerComputerId }, "system");
      return updated;
    }
    if (operation === "terminate" && !["terminated", "failed"].includes(session.state)) {
      const working = session.state === "terminating"
        ? session
        : await transitionComputeSession(session.id, [session.state], "terminating", {}, "system", "Unprovisioned compute intent termination started");
      const updated = await transitionComputeSession(working.id, "terminating", "terminated", { terminatedAt: new Date() }, "system", "Unprovisioned compute intent terminated without provider cost");
      await recordComputeEvent(session.id, "terminated_without_provider", "Unprovisioned compute intent terminated without provider cost", {}, "system");
      return updated;
    }
    throw new ComputeSessionError("compute session is not provisioned", 409, "not_provisioned");
  }

  if (operation === "recover") {
    if (["terminated", "failed"].includes(session.state)) throw new ComputeSessionError("terminal compute session cannot be recovered", 409, "terminal_state");
    const recovered = await provider.recoverSession(executionIntentFromSession(session), reference);
    const target = recovered.state === "provider_unknown" ? "recovery_required" : recovered.state;
    const updated = await transitionRecoveredProviderState(session, target, {
      providerState: recovered.reference.providerState,
      providerReference: { ...recovered.reference },
      lastProviderObservedAt: new Date(recovered.providerObservedAt),
    }, `Provider computer recovery completed to ${target}`);
    await recordComputeEvent(session.id, "provider_session_recovered", "Provider computer recovery completed", { providerComputerId: recovered.reference.providerComputerId }, "system");
    return updated;
  }

  if (operation === "suspend") {
    const current = await transitionComputeSession(session.id, ["ready", "idle"], "suspending", {}, "ash", "Compute suspension started");
    const report = await provider.suspendComputer(reference);
    return transitionComputeSession(current.id, "suspending", "suspended", {
      providerState: report.reference.providerState,
      providerReference: { ...report.reference },
      lastProviderObservedAt: new Date(report.providerObservedAt),
    }, "system", "Provider computer suspended");
  }
  if (operation === "resume") {
    const current = await transitionComputeSession(session.id, "suspended", "resuming", {}, "ash", "Compute resume started");
    const report = await provider.resumeComputer(reference);
    return transitionComputeSession(current.id, "resuming", "ready", {
      providerState: report.reference.providerState,
      providerReference: { ...report.reference },
      lastProviderObservedAt: new Date(report.providerObservedAt),
    }, "system", "Provider computer resumed");
  }

  let working = session;
  if (!["terminated", "terminating"].includes(session.state) && ["ready", "executing", "idle", "suspended"].includes(session.state)) {
    working = await transitionComputeSession(session.id, [session.state], "shutting_down", {}, "ash", "Graceful compute shutdown started");
    try {
      const shutdownReport = await provider.shutdownComputer(reference, 30_000);
      working = await transitionComputeSession(working.id, "shutting_down", "stopped", {
        providerState: shutdownReport.reference.providerState,
        providerReference: { ...shutdownReport.reference },
        lastProviderObservedAt: new Date(shutdownReport.providerObservedAt),
      }, "system", "Graceful provider shutdown completed");
      await recordComputeEvent(working.id, "graceful_shutdown_completed", "Provider computer stopped before termination", {}, "system");
    } catch (error) {
      await recordComputeEvent(working.id, "graceful_shutdown_unverified", `Graceful shutdown unavailable or unverified; independent termination continues: ${error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400)}`, {}, "system");
    }
  }
  const current = ["terminated", "terminating"].includes(session.state)
    ? session
    : await transitionComputeSession(working.id, [working.state], "terminating", {}, "ash", "Compute termination started");
  try {
    const report = await provider.terminateComputer(reference);
    const updated = await transitionComputeSession(current.id, "terminating", "terminated", {
      providerState: report.reference.providerState,
      providerReference: { ...report.reference },
      terminatedAt: new Date(),
      lastProviderObservedAt: new Date(report.providerObservedAt),
    }, "system", "Provider computer terminated");
    await recordComputeEvent(current.id, "terminated", "Provider computer terminated", {}, "system");
    const reconciliation = await reconcileComputeSessionCredits({
      userId,
      sessionDbId: current.id,
      provider,
      providerComputerId: reference.providerComputerId,
      startedAt: session.createdAt,
      endedAt: updated!.terminatedAt ?? new Date(),
    }).catch((error) => ({ status: "unverifiable" as const, error: error instanceof Error ? error.message : String(error) }));
    if (reconciliation.status !== "no_reservation") {
      await recordComputeEvent(current.id, "compute_credit_reconciliation", `Compute credit reconciliation ${reconciliation.status}`, { ...reconciliation }, "system");
    }
    return updated!;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await transitionComputeSession(current.id, "terminating", "recovery_required", { error: message.slice(0, 1000) }, "system", "Provider termination could not be verified");
    throw error;
  }
}

export async function handleComputeProvisionJob(payload: Record<string, unknown>): Promise<unknown> {
  const userId = Number(payload.userId);
  const sessionId = String(payload.sessionId ?? "");
  if (!Number.isInteger(userId) || !sessionId) throw new Error("compute_provision requires userId and sessionId");
  const session = await provisionComputeSession(userId, sessionId, { provider: defaultProvider() });
  return { sessionId: session.sessionId, state: session.state, providerComputerId: session.providerComputerId };
}

export async function handleComputeExecuteTaskJob(payload: Record<string, unknown>): Promise<unknown> {
  const userId = Number(payload.userId);
  const sessionId = String(payload.sessionId ?? "");
  const objective = String(payload.objective ?? "");
  if (!Number.isInteger(userId) || !sessionId || !objective) throw new Error("compute_execute_task requires userId, sessionId and objective");
  return executeComputeWorkflow(userId, {
    sessionId,
    objective,
    maxSteps: typeof payload.maxSteps === "number" ? payload.maxSteps : undefined,
    releaseOnComplete: payload.releaseOnComplete !== false,
  });
}

export async function handleComputeMonitorJob(payload: Record<string, unknown>): Promise<unknown> {
  const userId = Number(payload.userId);
  const sessionId = String(payload.sessionId ?? "");
  if (!Number.isInteger(userId) || !sessionId) throw new Error("compute_monitor_session requires userId and sessionId");
  const session = await lifecycleComputeSession(userId, sessionId, "reconcile", { skipPermissionEnforcement: true });
  return { sessionId: session.sessionId, state: session.state, providerState: session.providerState };
}
