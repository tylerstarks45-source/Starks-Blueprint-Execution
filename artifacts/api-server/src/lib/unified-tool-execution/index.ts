import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  ashMissionsTable,
  db,
  pendingApprovalsTable,
  type PendingApproval,
} from "@workspace/db";
import { ALL_TOOL_DEFS, checkToolArgs, getTool } from "../ash-agent/tools";
import { decide, toolActionKind, type ToolActionKind } from "../ash-control/policy";
import { createPendingApproval } from "../approvals";
import { ownedBusinessIds } from "../empire/assets";
import {
  integrationActionKind,
  integrationExecutionFingerprint,
  runIntegrationAction,
} from "../custom-integrations";
import {
  launchActionKind,
  launchCredentialFingerprint,
  launchInput,
  runLaunchAction,
} from "../launch";
import { logEvent } from "../log-event";
import { replayMissionAction, runMissionAction } from "../ash-missions/action-journal";

export const UNIFIED_TOOL_CONTRACT_VERSION = "ascension.unified-tool.v1";
export const UNIFIED_APPROVAL_BINDING_VERSION = "ascension.tool-approval-binding.v1";

const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_ARGUMENT_CHARS = 100_000;
const MAX_RESULT_CHARS = 100_000;
const DEFAULT_APPROVAL_TTL_MS = 15 * 60_000;

export interface NormalizedToolContract {
  stableToolId: string;
  version: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  requiredPermissions: string[];
  tenantScope: { type: "calling_user"; enforced: true; tenantModel: "user_id_until separate tenant model exists" };
  businessScope: { type: "optional_owned_business"; enforced: true };
  sideEffectClassification: "read" | "internal_write" | "workspace_client" | "external_write" | "dynamic_policy_controlled";
  externalDestination: string | null;
  credentialReferencePolicy: { rawCredentialsForbidden: true; savedCredentialReferencesOnly: true; credentialBinding: string };
  estimatedResourceRequirements: { timeoutMs: number; maxArgumentChars: number; maxResultChars: number; cost: string };
  approvalRequirements: {
    policyControlled: true;
    boundFields: string[];
    materialParameterChangeRequiresNewApproval: true;
    broadNaturalLanguageApprovalInsufficient: true;
  };
  idempotency: { support: "read_only_natural" | "mission_journal_when_mission_scoped" | "not_guaranteed"; duplicateSideEffectsAutomaticallyRetried: false };
  timeout: { timeoutMs: number; cooperativeCancellationOnly: true };
  retryPolicy: { automaticRetries: number; uncertainSideEffectsRetried: false; callerMayRetryReads: boolean };
  verificationMethod: string;
  executionAdapter: "ash_agent_server_tool" | "workspace_client_tool" | "delegate_specialist";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalize(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function unifiedParametersHash(args: Record<string, unknown>): string {
  return sha256(canonicalize(args));
}

function sensitiveKey(key: string): boolean {
  return /(^|[_-])(password|secret|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|credential)([_-]|$)/i.test(key);
}

function containsSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 16 || value == null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => containsSensitiveKey(item, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => sensitiveKey(key) || containsSensitiveKey(item, depth + 1));
}

function jsonSize(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    return serialized == null ? null : serialized.length;
  } catch {
    return null;
  }
}

function actionKindPermissions(name: string): string[] {
  if (name === "run_integration_action") return ["dynamic_custom_integration_action", "connect_service", "build", "publish", "email_customers", "spend", "delete"];
  if (name === "launch") return ["dynamic_provider_launch_action", "publish", "email_customers", "spend", "connect_service"];
  return [toolActionKind(name)];
}

function sideEffectFor(name: string, kind: string): NormalizedToolContract["sideEffectClassification"] {
  if (kind === "delegate") return "dynamic_policy_controlled";
  if (kind === "client") return "workspace_client";
  if (["launch", "connector_action", "run_integration_action"].includes(name)) return "dynamic_policy_controlled";
  if (name === "read_connected_service") return "read";
  if (name === "research") return "internal_write";
  return toolActionKind(name) === "read" ? "read" : "internal_write";
}

function destinationFor(name: string, args?: Record<string, unknown>): string | null {
  if (args) {
    if (typeof args["connectorId"] === "string") return String(args["connectorId"]);
    if (typeof args["integration"] === "string") return `custom_integration:${String(args["integration"])}`;
  }
  if (["launch", "connector_action", "read_connected_service"].includes(name)) return "dynamic_connected_provider";
  if (name === "run_integration_action") return "dynamic_custom_integration";
  return null;
}

function timeoutFor(name: string): number {
  if (["research", "browser_task"].includes(name)) return 90_000;
  return DEFAULT_TIMEOUT_MS;
}

export function getUnifiedToolContract(name: string): NormalizedToolContract | null {
  const spec = getTool(name);
  if (!spec) return null;
  const schemaHash = sha256(canonicalize(spec.parameters)).slice(0, 12);
  const timeoutMs = timeoutFor(name);
  const sideEffectClassification = sideEffectFor(name, spec.kind);
  return {
    stableToolId: name,
    version: `${UNIFIED_TOOL_CONTRACT_VERSION}+schema.${schemaHash}`,
    description: spec.description,
    inputSchema: spec.parameters,
    outputSchema: {
      type: ["object", "array", "string", "number", "integer", "boolean", "null"],
      description: "Tool-specific JSON result. Exact result shape remains owned by the existing tool implementation; unified execution verifies serializability, size and absence of secret-like fields.",
    },
    requiredPermissions: actionKindPermissions(name),
    tenantScope: { type: "calling_user", enforced: true, tenantModel: "user_id_until separate tenant model exists" },
    businessScope: { type: "optional_owned_business", enforced: true },
    sideEffectClassification,
    externalDestination: destinationFor(name),
    credentialReferencePolicy: {
      rawCredentialsForbidden: true,
      savedCredentialReferencesOnly: true,
      credentialBinding: name === "run_integration_action"
        ? "approved integration definition and credential fingerprint"
        : name === "launch"
          ? "connected-account credential fingerprint when approval-bound"
          : "no raw credential values accepted by the unified tool path",
    },
    estimatedResourceRequirements: {
      timeoutMs,
      maxArgumentChars: MAX_ARGUMENT_CHARS,
      maxResultChars: MAX_RESULT_CHARS,
      cost: "cost resolved by the underlying governed subsystem; uncertain billable work is not automatically retried",
    },
    approvalRequirements: {
      policyControlled: true,
      boundFields: ["user", "tenant", "business", "mission", "tool", "action", "destination", "canonical_parameters_hash", "maximum_authorized_cost_micros", "expiration", "credential_or_integration_revision_when_applicable"],
      materialParameterChangeRequiresNewApproval: true,
      broadNaturalLanguageApprovalInsufficient: true,
    },
    idempotency: {
      support: sideEffectClassification === "read" ? "read_only_natural" : "mission_journal_when_mission_scoped",
      duplicateSideEffectsAutomaticallyRetried: false,
    },
    timeout: { timeoutMs, cooperativeCancellationOnly: true },
    retryPolicy: { automaticRetries: 0, uncertainSideEffectsRetried: false, callerMayRetryReads: sideEffectClassification === "read" },
    verificationMethod: "schema validation, trusted scope verification, ASH Control policy decision, execution receipt, JSON serializability/size verification and secret-like output rejection",
    executionAdapter: spec.kind === "server" ? "ash_agent_server_tool" : spec.kind === "client" ? "workspace_client_tool" : "delegate_specialist",
  };
}

export function listUnifiedToolContracts(): NormalizedToolContract[] {
  return ALL_TOOL_DEFS.map((definition) => getUnifiedToolContract(definition.function.name)).filter((contract): contract is NormalizedToolContract => contract != null);
}

export async function buildUnifiedToolApprovalPayload(input: {
  userId: number;
  tenantId?: number | null;
  toolName: string;
  args: Record<string, unknown>;
  businessId: number | null;
  missionId?: number | null;
  stepIndex?: number | null;
  actionKind: ToolActionKind;
  maximumAuthorizedCostMicros?: number | null;
  approvalTtlMs?: number;
}): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; error: string }> {
  const contract = getUnifiedToolContract(input.toolName);
  if (!contract) return { ok: false, error: `Unknown tool ${input.toolName}` };
  const tenantId = input.tenantId ?? input.userId;
  const maximumAuthorizedCostMicros = input.maximumAuthorizedCostMicros != null && Number.isSafeInteger(input.maximumAuthorizedCostMicros) && input.maximumAuthorizedCostMicros >= 0
    ? Math.trunc(input.maximumAuthorizedCostMicros)
    : null;
  const expiresAt = new Date(Date.now() + Math.max(60_000, Math.min(24 * 60 * 60_000, input.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS)));
  const integrationFingerprint = input.toolName === "run_integration_action"
    ? await integrationExecutionFingerprint(input.userId, String(input.args["integration"] ?? ""), input.businessId)
    : null;
  if (input.toolName === "run_integration_action" && !integrationFingerprint) {
    return { ok: false, error: "The custom integration is unavailable; a revision-bound approval cannot be created" };
  }
  const launchFingerprint = input.toolName === "launch" ? await launchCredentialFingerprint(input.userId, launchInput(input.args)) : null;
  if (input.toolName === "launch" && !launchFingerprint) {
    return { ok: false, error: "The connected launch account or credential is unavailable; a credential-bound approval cannot be created" };
  }
  const binding = {
    approvalBindingVersion: UNIFIED_APPROVAL_BINDING_VERSION,
    userId: input.userId,
    tenantId,
    businessId: input.businessId,
    missionId: input.missionId ?? null,
    stepIndex: input.stepIndex ?? null,
    tool: input.toolName,
    actionKind: input.actionKind,
    destination: destinationFor(input.toolName, input.args),
    canonicalParametersHash: unifiedParametersHash(input.args),
    maximumAuthorizedCostMicros,
    expiresAt: expiresAt.toISOString(),
    contractVersion: contract.version,
    materialParameterChangeRequiresNewApproval: true,
    broadNaturalLanguageApprovalInsufficient: true,
  };
  return {
    ok: true,
    payload: {
      action: "unified_tool",
      tool: input.toolName,
      executionInput: input.args,
      args: input.args,
      approvalBinding: binding,
      ...(input.missionId != null ? { missionId: input.missionId } : {}),
      ...(input.stepIndex != null ? { stepIndex: input.stepIndex } : {}),
      ...(integrationFingerprint ? { integrationFingerprint } : {}),
      ...(launchFingerprint ? { launchCredentialFingerprint: launchFingerprint, connectionFingerprint: launchFingerprint } : {}),
    },
  };
}

export interface UnifiedToolExecutionInput {
  userId: number;
  toolName: string;
  arguments: Record<string, unknown>;
  tenantId?: number | null;
  businessId?: number | null;
  missionId?: number | null;
  stepIndex?: number | null;
  interactive?: boolean;
  maximumAuthorizedCostMicros?: number;
  approvalTtlMs?: number;
  timeoutMs?: number;
  journalArguments?: Record<string, unknown>;
}

export interface UnifiedToolReceipt {
  executionId: string;
  contractVersion: string;
  toolName: string;
  userId: number;
  tenantId: number;
  businessId: number | null;
  missionId: number | null;
  stepIndex: number | null;
  actionKind: ToolActionKind;
  destination: string | null;
  parametersHash: string;
  maximumAuthorizedCostMicros: number | null;
  policyDecision: "allow" | "approve" | "block";
  policyReason: string;
  approvalId: number | null;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  timeoutMs: number;
  resourceReservation: { timeoutReservedMs: number; financialReservationActive: false; inferenceReservation: "underlying governed subsystem" };
  verification: { passed: boolean; method: string; resultChars: number | null; secretLikeOutputRejected: boolean };
  operationalEventPublished: boolean;
  auditEvidence: { parametersStoredAsHash: true; rawArgumentsLogged: false; rawCredentialsLogged: false };
}

export interface UnifiedToolExecutionResult {
  status: "completed" | "failed" | "blocked" | "awaiting_approval" | "rejected";
  contract: NormalizedToolContract | null;
  receipt: UnifiedToolReceipt | null;
  result?: unknown;
  error?: string;
  approvalId?: number;
}

function rejected(error: string, contract: NormalizedToolContract | null = null): UnifiedToolExecutionResult {
  return { status: "rejected", contract, receipt: null, error };
}

function extractBusinessId(args: Record<string, unknown>): number | null {
  if (Number.isInteger(args["businessId"])) return Number(args["businessId"]);
  const nested = args["input"];
  if (nested && typeof nested === "object" && !Array.isArray(nested) && Number.isInteger((nested as Record<string, unknown>)["businessId"])) {
    return Number((nested as Record<string, unknown>)["businessId"]);
  }
  return null;
}

async function actionKindFor(userId: number, name: string, spec: { actionKind?: (args: Record<string, unknown>) => ToolActionKind }, args: Record<string, unknown>, missionId: number | null): Promise<ToolActionKind> {
  if (name === "run_integration_action") return integrationActionKind(userId, args);
  if (name === "launch") return launchActionKind(args);
  const dynamic = spec.actionKind?.(args) ?? null;
  if (name === "research" && missionId != null) return "build";
  return dynamic ?? toolActionKind(name);
}

async function validateMissionScope(userId: number, missionId: number | null, businessId: number | null): Promise<string | null> {
  if (missionId == null) return null;
  const [mission] = await db.select({
    userId: ashMissionsTable.userId,
    businessId: ashMissionsTable.businessId,
    status: ashMissionsTable.status,
  }).from(ashMissionsTable).where(eq(ashMissionsTable.id, missionId)).limit(1);
  if (!mission || mission.userId !== userId) return "Mission scope is not owned by the trusted user";
  if (businessId != null && mission.businessId != null && mission.businessId !== businessId) return "Mission business scope does not match the tool business scope";
  if (!["planning", "running", "waiting_approval", "waiting_connection", "waiting_owner", "paused"].includes(mission.status)) return "Mission is not in an executable state";
  return null;
}

function makeReceipt(input: {
  executionId: string;
  contract: NormalizedToolContract;
  userId: number;
  tenantId: number;
  businessId: number | null;
  missionId: number | null;
  stepIndex: number | null;
  actionKind: ToolActionKind;
  args: Record<string, unknown>;
  maximumAuthorizedCostMicros: number | null;
  policyDecision: "allow" | "approve" | "block";
  policyReason: string;
  approvalId: number | null;
  startedAt: Date;
  completedAt: Date;
  timeoutMs: number;
  verification: UnifiedToolReceipt["verification"];
  operationalEventPublished: boolean;
}): UnifiedToolReceipt {
  return {
    executionId: input.executionId,
    contractVersion: input.contract.version,
    toolName: input.contract.stableToolId,
    userId: input.userId,
    tenantId: input.tenantId,
    businessId: input.businessId,
    missionId: input.missionId,
    stepIndex: input.stepIndex,
    actionKind: input.actionKind,
    destination: destinationFor(input.contract.stableToolId, input.args),
    parametersHash: unifiedParametersHash(input.args),
    maximumAuthorizedCostMicros: input.maximumAuthorizedCostMicros,
    policyDecision: input.policyDecision,
    policyReason: input.policyReason,
    approvalId: input.approvalId,
    startedAt: input.startedAt.toISOString(),
    completedAt: input.completedAt.toISOString(),
    durationMs: input.completedAt.getTime() - input.startedAt.getTime(),
    timeoutMs: input.timeoutMs,
    resourceReservation: { timeoutReservedMs: input.timeoutMs, financialReservationActive: false, inferenceReservation: "underlying governed subsystem" },
    verification: input.verification,
    operationalEventPublished: input.operationalEventPublished,
    auditEvidence: { parametersStoredAsHash: true, rawArgumentsLogged: false, rawCredentialsLogged: false },
  };
}

async function executeInternal(input: UnifiedToolExecutionInput, satisfiedApproval: PendingApproval | null): Promise<UnifiedToolExecutionResult> {
  const userId = Math.trunc(input.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) return rejected("A positive trusted userId is required");
  const tenantId = input.tenantId ?? userId;
  if (tenantId !== userId) return rejected("The current tenant model is the owning user; tenantId does not match the trusted user scope");
  const spec = getTool(input.toolName);
  const contract = getUnifiedToolContract(input.toolName);
  if (!spec || !contract) return rejected(`Unknown tool ${input.toolName}`);
  if (spec.kind !== "server" || !spec.run) return rejected("Unified backend execution currently supports server tools only; workspace client and delegate tools retain their existing controlled pathways", contract);
  if (containsSensitiveKey(input.arguments)) return rejected("Tool arguments must not contain raw credential, password, secret or token-like fields", contract);
  if (jsonSize(input.arguments) == null || jsonSize(input.arguments)! > MAX_ARGUMENT_CHARS) return rejected("Tool arguments must be JSON-serializable and within the unified contract size limit", contract);
  const checked = checkToolArgs(input.toolName, input.arguments);
  if (!checked.ok) return rejected(checked.error, contract);
  const args = checked.args;
  if (containsSensitiveKey(args)) return rejected("Validated tool arguments must not contain raw credential, password, secret or token-like fields", contract);

  const argBusinessId = extractBusinessId(args);
  const requestedBusinessId = input.businessId ?? null;
  if (argBusinessId != null && requestedBusinessId != null && argBusinessId !== requestedBusinessId) return rejected("Tool business scope does not match the trusted execution business scope", contract);
  const businessId = argBusinessId ?? requestedBusinessId;
  if (businessId != null && !(await ownedBusinessIds(userId, [businessId])).has(businessId)) return rejected("Business not found", contract);
  const missionId = input.missionId ?? null;
  const stepIndex = input.stepIndex ?? null;
  const missionError = await validateMissionScope(userId, missionId, businessId);
  if (missionError) return rejected(missionError, contract);

  const actionKind = await actionKindFor(userId, input.toolName, spec, args, missionId);
  const maximumAuthorizedCostMicros = input.maximumAuthorizedCostMicros != null && Number.isSafeInteger(input.maximumAuthorizedCostMicros) && input.maximumAuthorizedCostMicros >= 0
    ? Math.trunc(input.maximumAuthorizedCostMicros)
    : null;
  if (input.maximumAuthorizedCostMicros != null && maximumAuthorizedCostMicros == null) return rejected("maximumAuthorizedCostMicros must be a non-negative safe integer", contract);
  const decision = await decide({
    userId,
    businessId,
    kind: actionKind,
    interactive: input.interactive === true,
    clientTool: false,
    costCents: maximumAuthorizedCostMicros == null ? undefined : Math.ceil(maximumAuthorizedCostMicros / 10_000),
    costUnknown: input.toolName === "run_integration_action" || (actionKind === "spend" && maximumAuthorizedCostMicros == null),
  });

  const approvalId = satisfiedApproval?.id ?? null;
  let replayedValue: unknown;
  let hasReplayedValue = false;
  const journalArgs = input.journalArguments ?? args;
  if (missionId != null && stepIndex != null && actionKind !== "read") {
    const replay = await replayMissionAction(userId, missionId, stepIndex, input.toolName, journalArgs);
    if (replay) {
      replayedValue = replay.value;
      hasReplayedValue = true;
    }
  }
  if (decision.decision === "block") {
    const now = new Date();
    const receipt = makeReceipt({
      executionId: `ute-${randomUUID()}`,
      contract,
      userId,
      tenantId,
      businessId,
      missionId,
      stepIndex,
      actionKind,
      args,
      maximumAuthorizedCostMicros,
      policyDecision: decision.decision,
      policyReason: decision.reason,
      approvalId,
      startedAt: now,
      completedAt: now,
      timeoutMs: input.timeoutMs ?? contract.timeout.timeoutMs,
      verification: { passed: false, method: "policy evaluation", resultChars: null, secretLikeOutputRejected: false },
      operationalEventPublished: false,
    });
    return { status: "blocked", contract, receipt, error: decision.reason };
  }

  if (decision.decision === "approve" && satisfiedApproval == null) {
    const approvalPayload = await buildUnifiedToolApprovalPayload({
      userId,
      tenantId,
      toolName: input.toolName,
      args,
      businessId,
      missionId,
      stepIndex,
      actionKind,
      maximumAuthorizedCostMicros,
      approvalTtlMs: input.approvalTtlMs,
    });
    if (!approvalPayload.ok) return rejected(approvalPayload.error, contract);
    const approval = await createPendingApproval({
      businessId,
      userId,
      category: "ashAction",
      riskLevel: ["spend", "delete", "legal"].includes(actionKind) ? "high" : "low",
      title: `Run ${input.toolName.replace(/_/g, " ")} through unified tool execution`,
      description: decision.reason,
      payload: approvalPayload.payload,
    });
    const now = new Date();
    const receipt = makeReceipt({
      executionId: `ute-${randomUUID()}`,
      contract,
      userId,
      tenantId,
      businessId,
      missionId,
      stepIndex,
      actionKind,
      args,
      maximumAuthorizedCostMicros,
      policyDecision: decision.decision,
      policyReason: decision.reason,
      approvalId: approval?.id ?? null,
      startedAt: now,
      completedAt: now,
      timeoutMs: input.timeoutMs ?? contract.timeout.timeoutMs,
      verification: { passed: false, method: "approval required before execution", resultChars: null, secretLikeOutputRejected: false },
      operationalEventPublished: false,
    });
    return { status: "awaiting_approval", contract, receipt, approvalId: approval?.id, error: decision.reason };
  }

  const executionId = `ute-${randomUUID()}`;
  const startedAt = new Date();
  const timeoutMs = Math.max(1_000, Math.min(120_000, input.timeoutMs ?? contract.timeout.timeoutMs));
  let value: unknown;
  let executionError: string | null = null;
  try {
    const run = () => {
      if (input.toolName === "launch" && satisfiedApproval != null) {
        const fingerprint = typeof (satisfiedApproval.payload as Record<string, unknown>)["launchCredentialFingerprint"] === "string"
          ? (satisfiedApproval.payload as Record<string, unknown>)["launchCredentialFingerprint"] as string
          : undefined;
        return runLaunchAction(userId, launchInput(args), fingerprint);
      }
      if (input.toolName === "run_integration_action" && satisfiedApproval != null) {
        return runIntegrationAction(
          userId,
          String(args["integration"] ?? ""),
          String(args["action"] ?? ""),
          ((args["params"] ?? {}) as Record<string, unknown>),
          businessId,
          String((satisfiedApproval.payload as Record<string, unknown>)["integrationFingerprint"] ?? ""),
        );
      }
      const runArgs = input.toolName === "research" && satisfiedApproval != null
        ? { ...args, __ownerApproved: true }
        : args;
      return spec.run!(userId, runArgs);
    };
    const runWithTimeout = () => Promise.race([
      Promise.resolve().then(run),
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`Unified tool execution timed out after ${timeoutMs}ms`)), timeoutMs);
        if (typeof timer.unref === "function") timer.unref();
      }),
    ]);
    if (hasReplayedValue) {
      value = replayedValue;
    } else if (missionId != null && actionKind !== "read") {
      value = await runMissionAction(userId, missionId, stepIndex, input.toolName, journalArgs, runWithTimeout, approvalId ?? undefined);
    } else {
      value = await runWithTimeout();
    }
  } catch (error) {
    executionError = error instanceof Error ? error.message : String(error);
  }
  const completedAt = new Date();
  const resultChars = executionError == null ? jsonSize(value) : null;
  const secretLikeOutput = executionError == null && containsSensitiveKey(value);
  const serializable = executionError != null || resultChars != null;
  const withinSize = executionError != null || (resultChars != null && resultChars <= MAX_RESULT_CHARS);
  const toolReportedError = value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>)["error"] != null;
  const verificationPassed = executionError == null && serializable && withinSize && !secretLikeOutput && !toolReportedError;
  if (executionError == null && !serializable) executionError = "Tool result was not JSON-serializable";
  if (executionError == null && !withinSize) executionError = "Tool result exceeded the unified contract size limit";
  if (executionError == null && secretLikeOutput) executionError = "Tool result contained secret-like fields and was rejected";
  if (executionError == null && toolReportedError) executionError = String((value as Record<string, unknown>)["error"]);

  if (missionId != null && value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>)["error"] != null) {
    const detail = String((value as Record<string, unknown>)["error"]);
    const launchFingerprint = input.toolName === "launch" && satisfiedApproval != null && typeof (satisfiedApproval.payload as Record<string, unknown>)["launchCredentialFingerprint"] === "string"
      ? (satisfiedApproval.payload as Record<string, unknown>)["launchCredentialFingerprint"] as string
      : null;
    if (launchFingerprint && (value as Record<string, unknown>)["needsConnection"] === true && satisfiedApproval != null) {
      await markLaunchConnectionRequired(satisfiedApproval, { ...input, missionId, stepIndex }, detail, launchFingerprint);
    }
    if ((value as Record<string, unknown>)["reconciliationRequired"] === true) {
      await db.update(ashMissionsTable).set({ status: "waiting_owner", waitingFor: detail, updatedAt: new Date() })
        .where(and(eq(ashMissionsTable.id, missionId), eq(ashMissionsTable.userId, userId), inArray(ashMissionsTable.status, ["running", "waiting_approval"])));
    }
  }

  const logId = await logEvent({
    userId,
    businessId,
    category: "automation",
    severity: verificationPassed ? "info" : "warning",
    component: "unified-tool-execution",
    action: input.toolName,
    message: verificationPassed ? "Unified tool execution completed" : "Unified tool execution did not verify",
    metadata: {
      executionId,
      contractVersion: contract.version,
      parametersHash: unifiedParametersHash(args),
      actionKind,
      destination: destinationFor(input.toolName, args),
      approvalId,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      verificationPassed,
      resultChars,
      secretLikeOutputRejected: secretLikeOutput,
      policyDecision: decision.decision,
    },
  });
  const receipt = makeReceipt({
    executionId,
    contract,
    userId,
    tenantId,
    businessId,
    missionId,
    stepIndex,
    actionKind,
    args,
    maximumAuthorizedCostMicros,
    policyDecision: decision.decision,
    policyReason: decision.reason,
    approvalId,
    startedAt,
    completedAt,
    timeoutMs,
    verification: { passed: verificationPassed, method: contract.verificationMethod, resultChars, secretLikeOutputRejected: secretLikeOutput },
    operationalEventPublished: logId != null,
  });
  return verificationPassed
    ? { status: "completed", contract, receipt, result: value }
    : { status: "failed", contract, receipt, result: secretLikeOutput ? undefined : value, error: executionError ?? "Unified tool verification failed" };
}

export async function executeUnifiedTool(input: UnifiedToolExecutionInput): Promise<UnifiedToolExecutionResult> {
  return executeInternal(input, null);
}

function payloadRecord(approval: PendingApproval): Record<string, unknown> {
  return approval.payload && typeof approval.payload === "object" && !Array.isArray(approval.payload)
    ? approval.payload as Record<string, unknown>
    : {};
}

export function verifyUnifiedApprovalBinding(approval: PendingApproval): { ok: true; input: UnifiedToolExecutionInput } | { ok: false; error: string } {
  const payload = payloadRecord(approval);
  if (payload["action"] !== "unified_tool") return { ok: false, error: "Approval is not a unified tool action" };
  const tool = typeof payload["tool"] === "string" ? payload["tool"] : "";
  const executionInput = payload["executionInput"] && typeof payload["executionInput"] === "object" && !Array.isArray(payload["executionInput"])
    ? payload["executionInput"] as Record<string, unknown>
    : null;
  const binding = payload["approvalBinding"] && typeof payload["approvalBinding"] === "object" && !Array.isArray(payload["approvalBinding"])
    ? payload["approvalBinding"] as Record<string, unknown>
    : null;
  if (!tool || !executionInput || !binding) return { ok: false, error: "Unified tool approval is missing its exact execution binding" };
  if (binding["approvalBindingVersion"] !== UNIFIED_APPROVAL_BINDING_VERSION) return { ok: false, error: "Unified tool approval binding version is unsupported" };
  if (Number(binding["userId"]) !== approval.userId) return { ok: false, error: "Unified tool approval user binding does not match" };
  if ((binding["businessId"] ?? null) !== (approval.businessId ?? null)) return { ok: false, error: "Unified tool approval business binding does not match" };
  if (binding["canonicalParametersHash"] !== unifiedParametersHash(executionInput)) return { ok: false, error: "Unified tool approval parameters changed after approval" };
  const expiresAt = Date.parse(String(binding["expiresAt"] ?? ""));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return { ok: false, error: "Unified tool approval expired before execution" };
  return {
    ok: true,
    input: {
      userId: approval.userId,
      tenantId: Number(binding["tenantId"] ?? approval.userId),
      toolName: tool,
      arguments: executionInput,
      businessId: approval.businessId ?? null,
      missionId: Number.isInteger(binding["missionId"]) ? Number(binding["missionId"]) : null,
      stepIndex: Number.isInteger(binding["stepIndex"]) ? Number(binding["stepIndex"]) : null,
      ...(payload["journalArgs"] && typeof payload["journalArgs"] === "object" && !Array.isArray(payload["journalArgs"]) ? { journalArguments: payload["journalArgs"] as Record<string, unknown> } : {}),
      maximumAuthorizedCostMicros: Number.isSafeInteger(binding["maximumAuthorizedCostMicros"]) ? Number(binding["maximumAuthorizedCostMicros"]) : undefined,
    },
  };
}

async function markLaunchConnectionRequired(approval: PendingApproval, input: UnifiedToolExecutionInput, detail: string, fingerprint: string): Promise<void> {
  if (input.missionId == null || input.stepIndex == null) return;
  await db.transaction(async tx => {
    const [mission] = await tx.select().from(ashMissionsTable)
      .where(and(eq(ashMissionsTable.id, input.missionId!), eq(ashMissionsTable.userId, approval.userId))).for("update");
    const step = mission?.steps[input.stepIndex!];
    if (!mission || !step?.connectionWait || step.connectionWait.fingerprint !== fingerprint ||
      !["running", "waiting_approval", "paused"].includes(mission.status)) return;
    step.connectionWait = { input: step.connectionWait.input };
    await tx.update(ashMissionsTable).set({
      steps: mission.steps,
      approvalId: null,
      waitingFor: detail,
      updatedAt: new Date(),
      ...(mission.status === "paused" ? {} : { status: "waiting_connection" }),
    }).where(eq(ashMissionsTable.id, mission.id));
    await tx.update(pendingApprovalsTable).set({ status: "rejected", resolvedAt: new Date() })
      .where(and(eq(pendingApprovalsTable.id, approval.id), eq(pendingApprovalsTable.status, "pending")));
  });
}

export async function executeApprovedUnifiedTool(approval: PendingApproval): Promise<UnifiedToolExecutionResult> {
  const verified = verifyUnifiedApprovalBinding(approval);
  if (!verified.ok) return rejected(verified.error);
  const payload = payloadRecord(approval);
  if (verified.input.toolName === "run_integration_action") {
    const expected = payload["integrationFingerprint"];
    if (typeof expected !== "string") return rejected("Unified custom-integration approval is missing its integration revision binding");
    const current = await integrationExecutionFingerprint(approval.userId, String(verified.input.arguments["integration"] ?? ""), approval.businessId ?? null);
    if (current !== expected) return rejected("The custom integration or its credential changed after approval");
  }
  if (verified.input.toolName === "launch" && typeof payload["launchCredentialFingerprint"] === "string") {
    const current = await launchCredentialFingerprint(approval.userId, launchInput(verified.input.arguments));
    if (current !== payload["launchCredentialFingerprint"]) {
      await markLaunchConnectionRequired(approval, verified.input, "The connection changed. Verify the current account before continuing.", String(payload["launchCredentialFingerprint"]));
      return rejected("The connected launch account or credential changed after approval");
    }
  }
  return executeInternal(verified.input, approval);
}
