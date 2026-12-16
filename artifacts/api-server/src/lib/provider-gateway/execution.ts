import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessesTable, db, providerEvents, providerHealth } from "@workspace/db";
import type { ExecResult } from "../connectors/base";
import type { ConnectorScope } from "../connector-actions";
import {
  getProviderOperationContract,
  validateOperationInput,
  validateOperationOutput,
  type ProviderOperationContract,
} from "./contracts";

export type ProviderFailureClass = "rate_limited" | "auth_invalid" | "transient" | "ambiguous" | "permanent";

export interface ContractGateResult {
  ok: false;
  error: string;
  failureClass?: ProviderFailureClass;
  contractViolation?: true;
  rateLimited?: true;
  ambiguous?: true;
  retryAfterMs?: number;
}

const windows = new Map<string, { resetAt: number; used: number }>();

function rateKey(scope: ConnectorScope, contract: ProviderOperationContract): string {
  // Scope evidence remains business/workspace-specific, but the guardrail is per owner:
  // creating another workspace or business must not multiply the owner's provider-call budget.
  return [scope.userId, contract.operationId].join(":");
}

export function resetProviderGatewayRateLimits(): void {
  windows.clear();
}

export function checkProviderRateLimit(scope: ConnectorScope, contract: ProviderOperationContract): { allowed: true } | { allowed: false; retryAfterMs: number } {
  const now = Date.now();
  const key = rateKey(scope, contract);
  const current = windows.get(key);
  const state = current && current.resetAt > now ? current : { resetAt: now + contract.rateLimit.windowMs, used: 0 };
  if (state.used >= contract.rateLimit.limit) return { allowed: false, retryAfterMs: Math.max(1, state.resetAt - now) };
  state.used += 1;
  windows.set(key, state);
  return { allowed: true };
}

export function classifyProviderFailure(error: string | undefined, operationKind: ProviderOperationContract["operationKind"]): ProviderFailureClass {
  const text = String(error ?? "").toLowerCase();
  if (/\b429\b|rate.?limit|too many requests|throttl/.test(text)) return "rate_limited";
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid api key|revoked|expired token/.test(text)) return "auth_invalid";
  if (/timeout|timed out|econn|enotfound|network|socket|\b5\d\d\b|temporar|unavailable/.test(text)) {
    return operationKind === "read" ? "transient" : "ambiguous";
  }
  return operationKind === "read" ? "permanent" : "ambiguous";
}

function redactEvidenceText(text: string): string {
  return text
    .replace(/\b(bearer\s+)[a-z0-9._~+-]+/gi, "$1[redacted]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|key)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/\b(sk|shpat|xox[baprs]|ya29|AIza)[A-Za-z0-9_\-]{8,}\b/g, "$1_[redacted]");
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

function parameterEvidence(params: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, {
    type: Array.isArray(value) ? "array" : typeof value,
    bytes: JSON.stringify(value ?? null).length,
    digest: digest(value),
  }]));
}

async function recordProviderEvent(scope: ConnectorScope, contract: ProviderOperationContract, outcome: string, detail: Record<string, unknown>): Promise<void> {
  try {
    await db.insert(providerEvents).values({
      eventId: `evt-${randomUUID()}`,
      providerId: `connector:${contract.connectorId}`,
      userId: scope.userId,
      eventType: "operation_execution",
      severity: outcome === "success" ? "info" : outcome === "ambiguous" ? "critical" : "warning",
      payload: {
        operationId: contract.operationId,
        contractVersion: contract.version,
        outcome,
        scope: {
          businessId: scope.businessId,
          systemInstanceId: scope.systemInstanceId,
          workspaceId: scope.workspaceId,
        },
        ...detail,
      },
    });
  } catch {
    // Provider evidence must never become a second failure path for the provider call itself.
  }
}

export async function recordConnectionTestHealth(input: {
  userId: number;
  connectorId: string;
  systemInstanceId?: number | null;
  ok: boolean;
  latencyMs: number;
  message?: string;
}): Promise<void> {
  const status = input.ok ? "healthy" : "degraded";
  let businessId: number | null = null;
  try {
    if (input.systemInstanceId != null) {
      const businesses = await db.select({ id: businessesTable.id }).from(businessesTable)
        .where(and(eq(businessesTable.systemInstanceId, input.systemInstanceId), eq(businessesTable.ownerId, input.userId)))
        .limit(2);
      if (businesses.length === 1) businessId = businesses[0]!.id;
    }
  } catch { /* health evidence below still records the system scope */ }
  try {
    await db.insert(providerHealth).values({
      healthId: `health-${randomUUID()}`,
      providerId: `connector:${input.connectorId}`,
      userId: input.userId,
      healthStatus: status,
      availabilityScore: input.ok ? 1 : 0.5,
      latencyMs: input.latencyMs,
      authState: input.ok ? "valid" : "unknown",
      issues: input.ok ? [] : [{ message: redactEvidenceText(input.message ?? "connection test failed").slice(0, 500), at: new Date().toISOString() }],
      metadata: { source: "connection_test", scope: { businessId, systemInstanceId: input.systemInstanceId ?? null, workspaceId: null } },
    });
    await db.insert(providerEvents).values({
      eventId: `evt-${randomUUID()}`,
      providerId: `connector:${input.connectorId}`,
      userId: input.userId,
      eventType: "health_checked",
      severity: input.ok ? "info" : "warning",
      payload: {
        outcome: input.ok ? "success" : "failure",
        latencyMs: input.latencyMs,
        systemInstanceId: input.systemInstanceId ?? null,
        businessId,
        message: redactEvidenceText(input.message ?? "").slice(0, 500),
      },
    });
  } catch {
    // Health evidence must not change the outcome of the live connection test.
  }
}

async function recordHealth(scope: ConnectorScope, contract: ProviderOperationContract, input: {
  status: "healthy" | "degraded" | "unavailable";
  latencyMs: number;
  authState?: "valid" | "expired" | "revoked" | "unknown";
  rateLimitState?: "ok" | "warning" | "throttled";
  issue?: string;
}): Promise<void> {
  try {
    await db.insert(providerHealth).values({
      healthId: `health-${randomUUID()}`,
      providerId: `connector:${contract.connectorId}`,
      userId: scope.userId,
      healthStatus: input.status,
      availabilityScore: input.status === "healthy" ? 1 : input.status === "degraded" ? 0.5 : 0,
      latencyMs: input.latencyMs,
      authState: input.authState ?? "unknown",
      rateLimitState: input.rateLimitState ?? "ok",
      issues: input.issue ? [{ message: redactEvidenceText(input.issue).slice(0, 500), at: new Date().toISOString() }] : [],
      metadata: {
        operationId: contract.operationId,
        contractVersion: contract.version,
        scope: { businessId: scope.businessId, systemInstanceId: scope.systemInstanceId, workspaceId: scope.workspaceId },
      },
    });
  } catch {
    // Same evidence-isolation rationale as operation events.
  }
}

export async function rejectBeforeProviderCall(
  scope: ConnectorScope,
  contract: ProviderOperationContract | null,
  connectorId: string,
  action: string,
  reason: string,
  detail: Record<string, unknown> = {},
): Promise<ContractGateResult> {
  if (contract) {
    await recordProviderEvent(scope, contract, "rejected_before_provider_call", { reason: reason.slice(0, 500), ...detail });
  } else {
    try {
      await db.insert(providerEvents).values({
        eventId: `evt-${randomUUID()}`,
        providerId: `connector:${connectorId}`,
        userId: scope.userId,
        eventType: "operation_execution",
        severity: "warning",
        payload: { operationId: `${connectorId}.${action}`, outcome: "rejected_before_provider_call", reason: reason.slice(0, 500), ...detail },
      });
    } catch { /* evidence isolation */ }
  }
  return { ok: false, error: reason, contractViolation: true };
}

export function validateContractInput(scope: ConnectorScope, connectorId: string, action: string, params: Record<string, unknown>) {
  const contract = getProviderOperationContract(connectorId, action);
  if (!contract) return { contract: null, validation: null as ReturnType<typeof validateOperationInput> | null };
  return { contract, validation: validateOperationInput(contract, params) };
}

function errorMessage(result: ExecResult): string {
  return result.error ?? "Provider action failed";
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function scopedExecutionParams(scope: ConnectorScope, connectorId: string, params: Record<string, unknown>): Record<string, unknown> {
  if (connectorId !== "openrouter") return params;
  return { ...params, userId: scope.userId, ...(scope.systemInstanceId != null ? { systemInstanceId: scope.systemInstanceId } : {}), ...(scope.businessId != null ? { businessId: scope.businessId } : {}) };
}

export async function executeConnectorContract(
  scope: ConnectorScope,
  connector: { id: string; displayName: string; execute: (action: string, params: Record<string, unknown>) => Promise<ExecResult>; validateCredentials?: () => boolean },
  action: string,
  params: Record<string, unknown>,
) {
  const contract = getProviderOperationContract(connector.id, action);
  if (!contract) {
    return { ok: false as const, error: `${connector.displayName} action ${action} has no versioned provider contract.`, latencyMs: 0, attempts: 0, contractVersion: "uncontracted" };
  }
  if (contract.support !== "automated") {
    const error = `${connector.displayName} action ${action} is ${contract.support} and cannot be executed automatically.`;
    await rejectBeforeProviderCall(scope, contract, connector.id, action, error);
    return { ok: false as const, error, latencyMs: 0, attempts: 0, contractVersion: contract.version, contractViolation: true as const };
  }
  if (connector.validateCredentials?.() === false) {
    return { ok: false as const, error: `${connector.displayName} is missing credentials. Check Connections.`, latencyMs: 0, attempts: 0, contractVersion: contract.version };
  }
  const validation = validateOperationInput(contract, params);
  if (!validation.ok) {
    await rejectBeforeProviderCall(scope, contract, connector.id, action, validation.error);
    return { ok: false as const, error: validation.error, latencyMs: 0, attempts: 0, contractVersion: contract.version, contractViolation: true as const };
  }
  return executeContractOperation(scope, contract, (validatedParams) => connector.execute(action, scopedExecutionParams(scope, connector.id, validatedParams)), validation.params);
}

export async function executeContractOperation(
  scope: ConnectorScope,
  contract: ProviderOperationContract,
  execute: (params: Record<string, unknown>) => Promise<ExecResult>,
  params: Record<string, unknown>,
): Promise<ExecResult & {
  latencyMs: number;
  failureClass?: ProviderFailureClass;
  ambiguous?: true;
  retryAfterMs?: number;
  attempts: number;
  contractVersion: string;
}> {
  if (contract.support !== "automated") {
    const error = `${contract.providerName} action ${contract.action} is ${contract.support} and cannot be executed automatically.`;
    await rejectBeforeProviderCall(scope, contract, contract.connectorId, contract.action, error);
    return { ok: false, error, latencyMs: 0, attempts: 0, contractVersion: contract.version };
  }
  const rate = checkProviderRateLimit(scope, contract);
  if (!rate.allowed) {
    const error = `${contract.providerName} is temporarily rate limited by the platform guardrail. Retry after ${Math.ceil(rate.retryAfterMs / 1000)} seconds.`;
    await recordProviderEvent(scope, contract, "rate_limited_before_provider_call", { retryAfterMs: rate.retryAfterMs });
    await recordHealth(scope, contract, { status: "degraded", latencyMs: 0, rateLimitState: "throttled", issue: error });
    return { ok: false, error, latencyMs: 0, failureClass: "rate_limited", retryAfterMs: rate.retryAfterMs, attempts: 0, contractVersion: contract.version };
  }

  const maxAttempts = contract.operationKind === "read" ? 2 : 1;
  let attempts = 0;
  let last: ExecResult = { ok: false, error: "Provider action failed" };
  let failureClass: ProviderFailureClass = "permanent";
  const started = Date.now();

  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      last = await execute(params);
    } catch (error) {
      last = { ok: false, error: error instanceof Error ? error.message : "Provider action failed" };
    }
    if (last.ok) break;
    failureClass = classifyProviderFailure(errorMessage(last), contract.operationKind);
    const retryable = attempts < maxAttempts && (failureClass === "transient" || failureClass === "rate_limited");
    if (!retryable) break;
    await wait(25 * attempts);
  }

  const latencyMs = Date.now() - started;
  const outputValidation = validateOperationOutput(last);
  if (!outputValidation.ok) {
    const ambiguous = last.ok === true;
    const error = `${contract.providerName} returned an invalid result: ${outputValidation.error}`;
    await recordProviderEvent(scope, contract, ambiguous ? "ambiguous" : "invalid_output", {
      attempts,
      outputDigest: digest(last),
      validationError: outputValidation.error,
    });
    await recordHealth(scope, contract, { status: "degraded", latencyMs, issue: error });
    return {
      ok: false,
      error,
      latencyMs,
      failureClass: ambiguous ? "ambiguous" : failureClass,
      ...(ambiguous ? { ambiguous: true as const } : {}),
      attempts,
      contractVersion: contract.version,
    };
  }

  if (last.ok) {
    await recordProviderEvent(scope, contract, "success", {
      attempts,
      inputEvidence: parameterEvidence(params),
      outputDigest: digest(last.data),
      costProfile: contract.costProfile,
    });
    await recordHealth(scope, contract, { status: "healthy", latencyMs, authState: "valid", rateLimitState: "ok" });
    return { ...last, latencyMs, attempts, contractVersion: contract.version };
  }

  failureClass = classifyProviderFailure(errorMessage(last), contract.operationKind);
  const ambiguous = failureClass === "ambiguous";
  const error = ambiguous
    ? `${contract.providerName} could not confirm whether ${contract.action} completed. Do not retry blindly; reconcile the provider state first.`
    : errorMessage(last);
  await recordProviderEvent(scope, contract, ambiguous ? "ambiguous" : "failure", {
    attempts,
    failureClass,
    inputEvidence: parameterEvidence(params),
    error: redactEvidenceText(errorMessage(last)).slice(0, 500),
    costProfile: contract.costProfile,
  });
  await recordHealth(scope, contract, {
    status: failureClass === "auth_invalid" ? "unavailable" : "degraded",
    latencyMs,
    authState: failureClass === "auth_invalid" ? "revoked" : "unknown",
    rateLimitState: failureClass === "rate_limited" ? "throttled" : "ok",
    issue: errorMessage(last),
  });
  return {
    ...last,
    error,
    latencyMs,
    failureClass,
    ...(ambiguous ? { ambiguous: true as const } : {}),
    ...(failureClass === "rate_limited" ? { retryAfterMs: 60_000 } : {}),
    attempts,
    contractVersion: contract.version,
  };
}
