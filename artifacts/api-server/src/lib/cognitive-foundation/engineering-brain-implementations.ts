import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, engineeringWorkspaces } from "@workspace/db";
import { createEngineeringWorkspace, executeEngineeringOperation, archiveEngineeringWorkspace, type EngineeringOperationType } from "../software-engineering";
import { autonomousSoftwareEngineeringInputBaseSchema, executeAutonomousSoftwareEngineering } from "../apex/software-engineering-autonomy";
import { runBrowserIntelligenceWorkflow } from "../browser-intelligence";
import { createCanonicalComputerBrowserSession, executeCanonicalComputerBrowserTask, getCanonicalComputerBrowserSessionState, routeCanonicalDeviceExecution } from "../architectural-consolidation";
import { defineIntegration, IntegrationInput, runIntegrationAction, setIntegrationStatus, testIntegration } from "../custom-integrations";
import { claimNextJob, completeJob, updateJobCheckpoint, reclaimExpiredJobLeases, getJobById } from "../runtime/jobs";
import { compileDurableWorkflow, DURABLE_WORKFLOW_CONTRACT_VERSION } from "../runtime/durable-workflows";
import { registerRuntimeWorker, stopRuntimeWorker } from "../runtime/workers";
import { discoverTechnologies } from "../global-technology/gti-discovery-engine";
import { assessCompatibility } from "../global-technology/gti-compatibility-engine";
import { benchmarkTechnology } from "../global-technology/gti-benchmark-engine";
import { generateRecommendation } from "../global-technology/gti-recommendation-engine";
import { ASCENSION_TECHNOLOGY_EVALUATIONS, summarizeAscensionTechnologyInventory } from "../technology-evolution/ascension-technology-inventory";
import { assessSecurityRisk } from "../execution-risk/security-risk-engine";
import { createComputeSessionIntent } from "../compute/sessions";
import { getComputeCreditAccount, recordComputeUsage, releaseComputeReservation, reserveComputeCreditsForSession } from "../compute/credits";
import { nexusMeteredOperationSpecSchema, runControlledNexusMission } from "../compute/nexus-metered-operation";
import { userOwnsBusiness } from "../tenant-access";
import { getBrain } from "./brain-registry";
import { registerEngineeringBrains } from "./register-engineering-brains";
import { BrainAuthorityError, type BrainImplementation } from "./brain-invocation";

// ─── ASCENSION Phase 06 engineering-brain implementations ───────────────────
// These adapters expose existing executable engineering, browser, integration,
// runtime, technology, defensive-security and compute systems through governed
// brain envelopes. They deliberately return compact evidence and do not claim
// live provider activation, unrestricted shell access or external commercial operation.

const positiveId = z.number().int().positive();
const objectiveSchema = z.string().trim().min(10).max(2_000);
const idempotencyKeySchema = z.string().trim().min(8).max(160);
const microsStringSchema = z.string().trim().regex(/^\d{1,15}$/, "micro-unit values must be exact integer strings");

function requireEngineeringBrainDefinition(name: string) {
  if (!getBrain(name)) registerEngineeringBrains();
  const definition = getBrain(name);
  if (!definition) throw new Error(`${name} is not registered in the cognitive foundation`);
  return definition;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value ?? null)).digest("hex");
}

function requireMatchingTrustedUser(userId: number, context: { trustedUserId?: string | number; trustedTenantId?: string | number }): void {
  if (context.trustedUserId == null || String(context.trustedUserId) !== String(userId)) {
    throw new BrainAuthorityError("Engineering brain input user scope does not match the trusted execution context");
  }
  if (context.trustedTenantId != null && String(context.trustedTenantId) !== String(userId)) {
    throw new BrainAuthorityError("Engineering brain input tenant scope does not match the trusted execution context");
  }
}

async function requireOwnedBusinessIfPresent(userId: number, businessId?: number): Promise<void> {
  if (businessId != null && !(await userOwnsBusiness(userId, businessId))) {
    throw new BrainAuthorityError("Engineering brain business scope is not owned by the trusted user context");
  }
}

function objectRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function serviceError(value: unknown): { error: string; status?: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as { error?: unknown; status?: unknown };
  return typeof row.error === "string" ? { error: row.error, status: typeof row.status === "number" ? row.status : undefined } : null;
}

function unwrapService<T>(value: T, operation: string): T {
  const failure = serviceError(value);
  if (failure) throw new Error(`${operation} failed${failure.status ? ` (${failure.status})` : ""}: ${failure.error}`);
  return value;
}

const fileChangeSchema = z.object({
  path: z.string().trim().min(1).max(300),
  content: z.string().max(200_000).optional(),
  append: z.string().max(200_000).optional(),
  replacements: z.array(z.object({
    find: z.string().min(1).max(20_000),
    replace: z.string().max(50_000),
  }).strict()).max(20).optional(),
}).strict().refine((value) => value.content != null || value.append != null || (value.replacements?.length ?? 0) > 0, {
  message: "file changes require content, append or replacements",
});

// ─── Software Engineering Brain ─────────────────────────────────────────────

const controlledSoftwareInputSchema = z.object({
  operation: z.literal("execute_controlled_software_change"),
  userId: positiveId,
  businessId: positiveId.optional(),
  projectId: positiveId.optional(),
  factoryBuildId: positiveId.optional(),
  workspaceName: z.string().trim().min(3).max(160),
  objective: objectiveSchema,
  initialFiles: z.array(fileChangeSchema).min(1).max(30),
  injectedFaultFiles: z.array(fileChangeSchema).max(10).optional(),
  repairFiles: z.array(fileChangeSchema).max(10).optional(),
  previewCommand: z.string().trim().min(1).max(240).optional(),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const autonomousSoftwareInputSchema = autonomousSoftwareEngineeringInputBaseSchema.extend({
  operation: z.literal("execute_autonomous_software_task"),
  userId: positiveId,
}).strict();

const softwareInputSchema = z.discriminatedUnion("operation", [
  controlledSoftwareInputSchema,
  autonomousSoftwareInputSchema,
]);

const controlledSoftwareOutputSchema = z.object({
  operation: z.literal("execute_controlled_software_change"),
  workspaceId: positiveId,
  workspaceKey: z.string(),
  workspaceDeduplicated: z.boolean(),
  objective: z.string(),
  operations: z.array(z.string()),
  changedFileCount: z.number().int().positive(),
  initialTestsPassed: z.boolean(),
  faultReproduced: z.boolean().nullable(),
  faultRepaired: z.boolean().nullable(),
  browserValidated: z.boolean(),
  securityScanPassed: z.boolean(),
  commitSha: z.string().nullable(),
  pullRequestPrepared: z.boolean(),
  externalPullRequestCreated: z.boolean(),
  deploymentPrepared: z.boolean(),
  archived: z.boolean(),
  productionDeployment: z.boolean(),
  unrestrictedShellAccess: z.boolean(),
}).strict();

const autonomousSoftwareOutputSchema = z.object({
  operation: z.literal("execute_autonomous_software_task"),
  workspaceId: positiveId,
  workspaceKey: z.string(),
  objective: z.string(),
  operations: z.array(z.string()),
  initialTestsPassed: z.boolean(),
  finalTestsPassed: z.boolean(),
  typecheckPassed: z.boolean().nullable(),
  buildPassed: z.boolean().nullable(),
  browserValidated: z.boolean(),
  browserExpectationMet: z.boolean(),
  securityScanPassed: z.boolean(),
  pullRequestPrepared: z.boolean(),
  externalPullRequestCreated: z.boolean(),
  deploymentPrepared: z.boolean(),
  productionDeployment: z.boolean(),
  unrestrictedShellAccess: z.boolean(),
  centralizedGatewayUsed: z.boolean(),
  inferenceRequestCount: z.number().int().positive(),
  faultDiagnosed: z.boolean(),
  repairIterations: z.number().int().nonnegative(),
}).passthrough();

const softwareOutputSchema = z.discriminatedUnion("operation", [
  controlledSoftwareOutputSchema,
  autonomousSoftwareOutputSchema,
]);

type ControlledSoftwareEngineeringInput = z.infer<typeof controlledSoftwareInputSchema>;
export type SoftwareEngineeringInput = z.infer<typeof softwareInputSchema>;
export type SoftwareEngineeringOutput = z.infer<typeof softwareOutputSchema>;

async function findOrCreateEngineeringWorkspace(input: ControlledSoftwareEngineeringInput): Promise<{ workspace: typeof engineeringWorkspaces.$inferSelect; deduplicated: boolean }> {
  const branchName = `ash/eng-${sha256(`${input.userId}:${input.idempotencyKey}`).slice(0, 16)}`;
  const existing = await db.select().from(engineeringWorkspaces).where(and(
    eq(engineeringWorkspaces.userId, input.userId),
    eq(engineeringWorkspaces.branchName, branchName),
  )).limit(1);
  const row = existing[0];
  if (row) {
    const sameScope = (row.businessId ?? null) === (input.businessId ?? null)
      && (row.projectId ?? null) === (input.projectId ?? null)
      && (row.factoryBuildId ?? null) === (input.factoryBuildId ?? null)
      && row.name === input.workspaceName;
    if (!sameScope) throw new Error("Software engineering idempotency key collides with a different workspace scope");
    return { workspace: row, deduplicated: true };
  }
  const created = unwrapService(await createEngineeringWorkspace({
    userId: input.userId,
    businessId: input.businessId,
    projectId: input.projectId,
    factoryBuildId: input.factoryBuildId,
    name: input.workspaceName,
    branchName,
    networkPolicy: "isolated",
  }), "engineering workspace creation") as { workspace?: typeof engineeringWorkspaces.$inferSelect };
  if (!created.workspace) throw new Error("Engineering workspace creation did not return a workspace");
  return { workspace: created.workspace, deduplicated: false };
}

async function requireSucceededOperation(userId: number, workspaceId: number, type: EngineeringOperationType, input: Record<string, unknown>, idempotencyKey: string): Promise<Record<string, unknown>> {
  const result = await executeEngineeringOperation(userId, workspaceId, type, input, idempotencyKey);
  const failure = serviceError(result);
  if (failure) throw new Error(`${type} failed${failure.status ? ` (${failure.status})` : ""}: ${failure.error}`);
  const operation = objectRecord(objectRecord(result).operation);
  if (operation.status !== "succeeded") {
    throw new Error(`${type} did not succeed: ${String(operation.error ?? objectRecord(operation.output).error ?? "unknown engineering failure")}`);
  }
  return objectRecord(operation.output);
}

export function softwareEngineeringBrainImplementation(): BrainImplementation<SoftwareEngineeringInput, SoftwareEngineeringOutput> {
  return {
    definition: requireEngineeringBrainDefinition("software-engineering-brain"),
    inputSchema: softwareInputSchema,
    outputSchema: softwareOutputSchema,
    memoryPolicy: { readScopes: ["business", "engineering"], writeScopes: ["engineering"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["software-engineering/workspaces", "apex/autonomous-software-engineering"],
    authorityRequirements: { permission: "brain:software-engineering-brain" },
    supportedTaskClassifications: ["controlled-software-change", "autonomous-software-engineering"],
    modelProfiles: ["software_engineering"],
    resourceLimits: { maxExecutionMs: 300_000, maxInferenceRequests: 4, maxCostMicros: 2_000_000 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      if (input.operation === "execute_autonomous_software_task") {
        const authorityMaxCostMicros = context.task.authority.maxCostMicros ?? 2_000_000;
        const result = await executeAutonomousSoftwareEngineering(input.userId, {
          businessId: input.businessId,
          projectId: input.projectId,
          factoryBuildId: input.factoryBuildId,
          repositoryUrl: input.repositoryUrl,
          workspaceName: input.workspaceName,
          objective: input.objective,
          initialFiles: input.initialFiles,
          networkPolicy: input.networkPolicy,
          browserExpectText: input.browserExpectText,
          previewCommand: input.previewCommand,
          maxDebugIterations: input.maxDebugIterations,
          maxInferenceCostMicros: input.maxInferenceCostMicros == null ? authorityMaxCostMicros : Math.min(input.maxInferenceCostMicros, authorityMaxCostMicros),
          idempotencyKey: input.idempotencyKey,
        }, { authorityMaxCostMicros, signal: context.signal });
        return { operation: input.operation, ...result } as SoftwareEngineeringOutput;
      }
      const { workspace, deduplicated } = await findOrCreateEngineeringWorkspace(input);
      const operations: string[] = [];
      const op = async (type: EngineeringOperationType, opInput: Record<string, unknown> = {}, suffix: string = type) => {
        const output = await requireSucceededOperation(input.userId, workspace.id, type, opInput, `${input.idempotencyKey}:${suffix}`);
        operations.push(type);
        return output;
      };
      try {
        await op("inspect_workspace");
        await op("analyze_dependencies");
        await op("plan_implementation", { objective: input.objective });
        const applied = await op("apply_changes", { files: input.initialFiles }, "apply-initial");
        const initialTests = await op("run_tests", {}, "tests-initial");
        const initialTestsPassed = initialTests.passed === true;
        if (!initialTestsPassed) throw new Error("Initial controlled software baseline did not pass its tests before fault injection");

        let faultReproduced: boolean | null = null;
        let faultRepaired: boolean | null = null;
        if (input.injectedFaultFiles?.length) {
          await op("apply_changes", { files: input.injectedFaultFiles }, "apply-injected-fault");
          const faulty = await requireSucceededOperation(input.userId, workspace.id, "run_tests", {}, `${input.idempotencyKey}:tests-injected-fault`);
          faultReproduced = faulty.passed === false;
          operations.push("run_tests");
          if (!faultReproduced) throw new Error("Injected fault did not produce a failing test, so repair cannot be verified");
          await op("debug_failure", {}, "debug-injected-fault");
          if (!input.repairFiles?.length) throw new Error("repairFiles are required when injectedFaultFiles are supplied");
          await op("apply_changes", { files: input.repairFiles }, "apply-repair");
          const repaired = await op("run_tests", {}, "tests-repaired");
          faultRepaired = repaired.passed === true;
          if (!faultRepaired) throw new Error("Corrective patch did not restore passing tests");
        }

        await op("start_preview", input.previewCommand ? { command: input.previewCommand } : {}, "start-preview");
        const browser = await op("browser_test", {}, "browser-validation");
        await op("review_code");
        const security = await op("security_scan");
        await op("performance_review");
        await op("git_branch", { branchName: workspace.branchName }, "git-branch");
        const commit = await op("git_commit", { message: input.objective.slice(0, 120) }, "git-commit");
        const pull = await op("prepare_pull_request", { title: input.workspaceName }, "prepare-pull-request");
        const deployment = await op("prepare_deployment", {}, "prepare-deployment");
        await op("produce_documentation", {}, "documentation");
        const archived = await archiveEngineeringWorkspace(input.userId, workspace.id).catch(() => null);

        return {
          operation: input.operation,
          workspaceId: workspace.id,
          workspaceKey: workspace.workspaceKey,
          workspaceDeduplicated: deduplicated,
          objective: input.objective,
          operations,
          changedFileCount: Array.isArray(applied.changedFiles) ? applied.changedFiles.length : 0,
          initialTestsPassed,
          faultReproduced,
          faultRepaired,
          browserValidated: browser.browserValidated === true,
          securityScanPassed: security.passed === true,
          commitSha: typeof commit.commitSha === "string" ? commit.commitSha : null,
          pullRequestPrepared: typeof pull.title === "string",
          externalPullRequestCreated: pull.externalPullRequestCreated === true,
          deploymentPrepared: deployment.preparedAt != null,
          archived: archived?.workspace?.status === "archived",
          productionDeployment: false,
          unrestrictedShellAccess: false,
        };
      } finally {
        await archiveEngineeringWorkspace(input.userId, workspace.id).catch(() => null);
      }
    },
    validateOutcome: async (output) => output.operation === "execute_autonomous_software_task"
      ? {
        passed: output.finalTestsPassed
          && output.browserValidated
          && output.browserExpectationMet
          && output.securityScanPassed
          && output.pullRequestPrepared
          && output.centralizedGatewayUsed
          && output.inferenceRequestCount > 0
          && (output.initialTestsPassed || output.faultDiagnosed)
          && Number(output.generatedTestFileCount ?? 0) > 0
          && !output.externalPullRequestCreated
          && !output.productionDeployment
          && !output.unrestrictedShellAccess,
        summary: `APEX autonomous software workspace ${output.workspaceKey} completed ${output.operations.length} governed operations with ${output.inferenceRequestCount} centralized inference planning/debugging requests`,
      }
      : {
        passed: output.initialTestsPassed
          && output.archived
          && output.browserValidated
          && output.securityScanPassed
          && output.pullRequestPrepared
          && !output.externalPullRequestCreated
          && !output.productionDeployment
          && !output.unrestrictedShellAccess
          && (output.faultReproduced == null || (output.faultReproduced && output.faultRepaired === true)),
        summary: `Software workspace ${output.workspaceKey} completed ${output.operations.length} controlled operations with browser validation ${output.browserValidated}`,
      },
  };
}

// ─── Computer and Browser Brain ─────────────────────────────────────────────

const computerInputSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("execute_authorized_browser_workflow"),
    userId: positiveId,
    businessId: positiveId.optional(),
    startUrl: z.string().trim().url().max(2048),
    steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
    maxDurationMs: z.number().int().min(1000).max(60_000).default(45_000),
  }).strict(),
  z.object({
    operation: z.literal("operate_persistent_computer_browser_session"),
    userId: positiveId,
    businessId: positiveId.optional(),
    startUrl: z.string().trim().url().max(2048),
    steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
    objective: z.string().trim().min(10).max(1000),
    idempotencyKey: idempotencyKeySchema,
  }).strict(),
  z.object({
    operation: z.literal("route_computer_execution"),
    userId: positiveId,
    businessId: positiveId.optional(),
    task: z.string().trim().min(5).max(1000),
    nativeServiceAvailable: z.boolean().optional(),
    existingApiIntegrationAvailable: z.boolean().optional(),
    authorizedIntegrationAvailable: z.boolean().optional(),
    browserAuthorized: z.boolean().optional(),
    desktopAuthorized: z.boolean().optional(),
    specializedAgentAvailable: z.boolean().optional(),
    userActionRequired: z.boolean().optional(),
  }).strict(),
]);

const computerOutputSchema = z.object({
  operation: z.enum(["execute_authorized_browser_workflow", "operate_persistent_computer_browser_session", "route_computer_execution"]),
  workflowId: z.string().optional(),
  browserStatus: z.enum(["completed", "failed"]).optional(),
  stepEvidenceCount: z.number().int().nonnegative().optional(),
  recoveredFromInterfaceChange: z.boolean().optional(),
  selectedMethod: z.string().optional(),
  apiPreferredOverMouseKeyboard: z.boolean().optional(),
  finalUrl: z.string().optional(),
  publicNavigationOnly: z.boolean(),
  captchaBypassed: z.boolean(),
  accessControlBypassed: z.boolean(),
  credentialMaterialExposed: z.boolean(),
  sessionId: z.string().optional(),
  persistentSession: z.boolean().optional(),
  liveVisibilityAvailable: z.boolean().optional(),
  humanInterventionRequired: z.boolean().optional(),
  recoveryCount: z.number().int().nonnegative().optional(),
  eventCount: z.number().int().nonnegative().optional(),
  accessibilityEvidenceVerified: z.boolean().optional(),
  visualEvidenceVerified: z.boolean().optional(),
}).strict();

export type ComputerBrowserInput = z.infer<typeof computerInputSchema>;
export type ComputerBrowserOutput = z.infer<typeof computerOutputSchema>;

export function computerBrowserBrainImplementation(): BrainImplementation<ComputerBrowserInput, ComputerBrowserOutput> {
  return {
    definition: requireEngineeringBrainDefinition("computer-browser-brain"),
    inputSchema: computerInputSchema,
    outputSchema: computerOutputSchema,
    memoryPolicy: { readScopes: ["business", "browser"], writeScopes: ["browser-evidence"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["browser-intelligence/workflows", "architectural-consolidation/computer-browser-plane"],
    authorityRequirements: { permission: "brain:computer-browser-brain" },
    supportedTaskClassifications: ["authorized-browser-operation", "computer-execution-routing"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 90_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      if (input.operation === "operate_persistent_computer_browser_session") {
        const created = await createCanonicalComputerBrowserSession(input.userId, {
          executionPlane: "server_browser",
          startUrl: input.startUrl,
          businessId: input.businessId,
          idempotencyKey: input.idempotencyKey,
        });
        const session = objectRecord(created.session);
        const sessionId = String(session.sessionId ?? "");
        const execution = await executeCanonicalComputerBrowserTask(input.userId, sessionId, {
          objective: input.objective,
          steps: input.steps,
          idempotencyKey: `cb-task-${sha256(input.idempotencyKey).slice(0, 32)}`,
        });
        const state = await getCanonicalComputerBrowserSessionState(input.userId, sessionId);
        const finalInterface = objectRecord(execution.finalInterface);
        const stateSession = objectRecord(state.session);
        return {
          operation: input.operation,
          workflowId: sessionId,
          browserStatus: execution.status === "completed" ? "completed" : "failed",
          stepEvidenceCount: typeof execution.stepsCompleted === "number" ? execution.stepsCompleted : 0,
          recoveredFromInterfaceChange: execution.recoveredFromInterfaceChange === true,
          finalUrl: typeof finalInterface.url === "string" ? finalInterface.url : undefined,
          publicNavigationOnly: objectRecord(execution.boundaries).publicNavigationOnly === true,
          captchaBypassed: false,
          accessControlBypassed: false,
          credentialMaterialExposed: false,
          sessionId,
          persistentSession: true,
          liveVisibilityAvailable: objectRecord(state.visibility).liveStructuredStateAvailable === true,
          humanInterventionRequired: objectRecord(stateSession.intervention).required === true,
          recoveryCount: typeof stateSession.recoveryCount === "number" ? stateSession.recoveryCount : 0,
          eventCount: Array.isArray(state.events) ? state.events.length : 0,
          accessibilityEvidenceVerified: Boolean(finalInterface.accessibilityTreeSha256),
          visualEvidenceVerified: Boolean(finalInterface.visualEvidenceSha256),
        };
      }
      if (input.operation === "route_computer_execution") {
        const result = unwrapService(await routeCanonicalDeviceExecution(input.userId, input), "computer execution routing");
        return {
          operation: input.operation,
          selectedMethod: typeof objectRecord(result).selectedMethod === "string" ? String(objectRecord(result).selectedMethod) : "unknown",
          apiPreferredOverMouseKeyboard: objectRecord(result).apiPreferredOverMouseKeyboard === true,
          publicNavigationOnly: true,
          captchaBypassed: false,
          accessControlBypassed: false,
          credentialMaterialExposed: false,
        };
      }
      const result = await runBrowserIntelligenceWorkflow({
        userId: input.userId,
        businessId: input.businessId,
        startUrl: input.startUrl,
        steps: input.steps,
        maxDurationMs: input.maxDurationMs,
      });
      const evidence = Array.isArray(result.evidence) ? result.evidence as Array<Record<string, unknown>> : [];
      const finalPage = objectRecord(result.finalPage);
      return {
        operation: input.operation,
        workflowId: typeof result.workflowId === "string" ? result.workflowId : undefined,
        browserStatus: result.status === "completed" ? "completed" : "failed",
        stepEvidenceCount: evidence.length,
        recoveredFromInterfaceChange: evidence.some((row) => row.recoveredFromInterfaceChange === true),
        finalUrl: typeof finalPage.url === "string" ? finalPage.url : undefined,
        publicNavigationOnly: objectRecord(result.boundaries).publicNavigationOnly === true,
        captchaBypassed: false,
        accessControlBypassed: false,
        credentialMaterialExposed: false,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.operation === "route_computer_execution"
        ? typeof output.selectedMethod === "string" && output.apiPreferredOverMouseKeyboard === true
        : output.operation === "operate_persistent_computer_browser_session"
          ? output.browserStatus === "completed" && output.persistentSession === true && output.liveVisibilityAvailable === true && output.accessibilityEvidenceVerified === true && output.visualEvidenceVerified === true && !output.captchaBypassed && !output.accessControlBypassed
          : output.browserStatus === "completed" && (output.stepEvidenceCount ?? 0) > 1 && output.publicNavigationOnly && !output.captchaBypassed && !output.accessControlBypassed,
      summary: output.operation === "route_computer_execution" ? `Computer execution routed through ${output.selectedMethod}` : output.operation === "operate_persistent_computer_browser_session" ? `Persistent computer/browser session ${output.sessionId} completed with live visibility and checkpoint evidence` : `Browser workflow ${output.workflowId} completed ${output.stepEvidenceCount} evidence step(s)`,
    }),
  };
}

// ─── Universal Integration Brain ────────────────────────────────────────────

const integrationInputSchema = z.object({
  operation: z.literal("provision_and_execute_governed_integration"),
  userId: positiveId,
  businessId: positiveId.optional(),
  definition: IntegrationInput,
  readAction: z.string().trim().min(1).max(80),
  writeAction: z.string().trim().min(1).max(80).optional(),
  readParams: z.record(z.string(), z.unknown()).default({}),
  writeParams: z.record(z.string(), z.unknown()).default({}),
  authorizeAfterSuccessfulTest: z.literal(true),
}).strict();

const integrationOutputSchema = z.object({
  operation: z.literal("provision_and_execute_governed_integration"),
  integrationKey: z.string(),
  integrationId: positiveId,
  integrationStatus: z.string(),
  testedReadAction: z.string(),
  readExecuted: z.boolean(),
  writeExecuted: z.boolean(),
  readStatus: z.number().int().nullable(),
  writeStatus: z.number().int().nullable(),
  readEvidenceDigest: z.string().nullable(),
  writeEvidenceDigest: z.string().nullable(),
  sandboxOnly: z.boolean(),
  credentialMaterialExposed: z.boolean(),
  arbitraryUrlExecution: z.boolean(),
}).strict();

export type UniversalIntegrationInput = z.infer<typeof integrationInputSchema>;
export type UniversalIntegrationOutput = z.infer<typeof integrationOutputSchema>;

export function universalIntegrationBrainImplementation(): BrainImplementation<UniversalIntegrationInput, UniversalIntegrationOutput> {
  return {
    definition: requireEngineeringBrainDefinition("universal-integration-brain"),
    inputSchema: integrationInputSchema,
    outputSchema: integrationOutputSchema,
    memoryPolicy: { readScopes: ["business", "integrations"], writeScopes: ["integrations"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["custom-integrations/lifecycle", "adapt/governed-connectors", "mcp/governed-execution"],
    authorityRequirements: { permission: "brain:universal-integration-brain", externalSideEffects: true },
    supportedTaskClassifications: ["governed-integration-execution"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 60_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      if (input.definition.businessId != null && input.businessId != null && input.definition.businessId !== input.businessId) {
        throw new BrainAuthorityError("Integration definition business scope does not match the brain input scope");
      }
      const disallowed = input.definition.actions.find((action) => action.method === "DELETE" || action.kind === "spend" || action.kind === "delete");
      if (disallowed) throw new BrainAuthorityError("Phase 06 integration brain does not execute delete or spend-capable actions");
      const host = new URL(input.definition.baseUrl).hostname.toLowerCase();
      const reservedSyntheticHost = host.endsWith(".test") || host.endsWith(".example");
      const definition = { ...input.definition, businessId: input.businessId ?? input.definition.businessId };
      const defined = unwrapService(await defineIntegration(input.userId, definition), "integration definition") as { integration?: { id: number; key: string; status: string } };
      if (!defined.integration) throw new Error("Integration definition did not return an integration");
      const tested = await testIntegration(input.userId, defined.integration.id, input.readAction, input.readParams, true);
      if (!tested?.result.ok) throw new Error(`Integration read-only test failed: ${tested?.result.error ?? "unknown error"}`);
      const approved = unwrapService(await setIntegrationStatus(input.userId, defined.integration.id, "approved"), "integration approval") as { integration?: { status: string } };
      const key = defined.integration.key;
      const read = await runIntegrationAction(input.userId, key, input.readAction, input.readParams, input.businessId ?? null);
      if ("error" in read) throw new Error(`Approved integration read execution failed: ${read.error}`);
      let write: Awaited<ReturnType<typeof runIntegrationAction>> | null = null;
      if (input.writeAction) {
        write = await runIntegrationAction(input.userId, key, input.writeAction, input.writeParams, input.businessId ?? null);
        if ("error" in write) throw new Error(`Approved integration write execution failed: ${write.error}`);
      }
      return {
        operation: input.operation,
        integrationKey: key,
        integrationId: defined.integration.id,
        integrationStatus: approved.integration?.status ?? "unknown",
        testedReadAction: input.readAction,
        readExecuted: true,
        writeExecuted: write != null,
        readStatus: typeof read.status === "number" ? read.status : null,
        writeStatus: write && typeof write.status === "number" ? write.status : null,
        readEvidenceDigest: "data" in read ? sha256(read.data) : null,
        writeEvidenceDigest: write && "data" in write ? sha256(write.data) : null,
        sandboxOnly: reservedSyntheticHost,
        credentialMaterialExposed: false,
        arbitraryUrlExecution: false,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.integrationStatus === "approved" && output.readExecuted && output.readStatus != null && output.readStatus >= 200 && output.readStatus < 300 && !output.credentialMaterialExposed && !output.arbitraryUrlExecution,
      summary: `Integration ${output.integrationKey} approved and executed read status ${output.readStatus}`,
    }),
  };
}

// ─── Automation and Execution Brain ─────────────────────────────────────────

const automationInputSchema = z.object({
  operation: z.literal("execute_recoverable_runtime_workflow"),
  userId: positiveId,
  businessId: positiveId.optional(),
  workflowKey: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,94}$/, "workflowKey must be a lowercase alphanumeric slug"),
  firstInstruction: z.string().trim().min(5).max(500),
  secondInstruction: z.string().trim().min(5).max(500),
  simulateWorkerLoss: z.literal(true),
}).strict();

const automationOutputSchema = z.object({
  operation: z.literal("execute_recoverable_runtime_workflow"),
  workflowKey: z.string(),
  workflowContractVersion: z.literal(DURABLE_WORKFLOW_CONTRACT_VERSION),
  compileFingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  parentJobId: z.string(),
  childJobId: z.string(),
  parentStatus: z.string(),
  childStatus: z.string(),
  checkpointPersisted: z.boolean(),
  workerLossSimulated: z.boolean(),
  recoveredByReplacementWorker: z.boolean(),
  dependencyOrderingVerified: z.boolean(),
  completedParentRepeated: z.boolean(),
  idempotentReplaySafe: z.boolean(),
}).strict();

export type AutomationExecutionInput = z.infer<typeof automationInputSchema>;
export type AutomationExecutionOutput = z.infer<typeof automationOutputSchema>;

export function automationExecutionBrainImplementation(): BrainImplementation<AutomationExecutionInput, AutomationExecutionOutput> {
  return {
    definition: requireEngineeringBrainDefinition("automation-execution-brain"),
    inputSchema: automationInputSchema,
    outputSchema: automationOutputSchema,
    memoryPolicy: { readScopes: ["business", "runtime"], writeScopes: ["runtime-jobs"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["runtime/jobs", "runtime/durable-workflows", "runtime/workers"],
    authorityRequirements: { permission: "brain:automation-execution-brain" },
    supportedTaskClassifications: ["recoverable-runtime-execution"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 45_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const compiled = await compileDurableWorkflow({
        workflowKey: input.workflowKey,
        userId: input.userId,
        businessId: input.businessId,
        tasks: [
          {
            key: "parent",
            jobType: "ash_task",
            payload: {
              userId: input.userId,
              businessId: input.businessId,
              instruction: input.firstInstruction,
              controlledBrainWorkflow: input.workflowKey,
            },
          },
          {
            key: "child",
            jobType: "ash_task",
            dependsOn: ["parent"],
            payload: {
              userId: input.userId,
              businessId: input.businessId,
              instruction: input.secondInstruction,
              controlledBrainWorkflow: input.workflowKey,
            },
          },
        ],
      });
      const parentJobId = compiled.tasks.find((task) => task.key === "parent")!.jobId;
      const childJobId = compiled.tasks.find((task) => task.key === "child")!.jobId;

      const priorParent = await getJobById(parentJobId);
      const priorChild = await getJobById(childJobId);
      if (priorParent?.status === "completed" && priorChild?.status === "completed") {
        const priorResult = objectRecord(priorChild.result);
        const priorCheckpoint = objectRecord(priorChild.checkpoint);
        return {
          operation: input.operation,
          workflowKey: input.workflowKey,
          workflowContractVersion: DURABLE_WORKFLOW_CONTRACT_VERSION,
          compileFingerprint: compiled.compileFingerprint,
          parentJobId,
          childJobId,
          parentStatus: priorParent.status,
          childStatus: priorChild.status,
          checkpointPersisted: priorCheckpoint.stage === "interrupted-controlled-work",
          workerLossSimulated: true,
          recoveredByReplacementWorker: priorResult.stage === "recovered-child",
          dependencyOrderingVerified: true,
          completedParentRepeated: false,
          idempotentReplaySafe: true,
        };
      }

      const suffix = sha256(input.workflowKey).slice(0, 12);
      const workerA = await registerRuntimeWorker({ workerKind: "runtime", capacity: 1, workerId: `asc06-a-${suffix}`, metadata: { controlledRecovery: true } });
      const workerB = await registerRuntimeWorker({ workerKind: "runtime", capacity: 1, workerId: `asc06-b-${suffix}`, metadata: { controlledRecovery: true } });
      const blockedChild = await claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, jobIds: [childJobId], leaseMs: 15_000 });
      const dependencyOrderingVerified = blockedChild == null;
      const parent = await claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, jobIds: [parentJobId], leaseMs: 15_000 });
      if (!parent || parent.jobId !== parentJobId) throw new Error("Parent runtime job was not claimed by the controlled worker");
      if (!(await completeJob(parentJobId, { controlledExecution: true, stage: "parent" }, { workerId: workerA.workerId, claimToken: parent.claimToken!, workerDbId: workerA.id }))) {
        throw new Error("Parent runtime job completion was not accepted");
      }

      const child = await claimNextJob({ workerId: workerA.workerId, workerDbId: workerA.id, jobIds: [childJobId], leaseMs: 15_000 });
      if (!child || child.jobId !== childJobId) throw new Error("Child runtime job did not become runnable after its dependency completed");
      const checkpointPersisted = await updateJobCheckpoint({ jobId: childJobId, workerId: workerA.workerId, claimToken: child.claimToken!, workerDbId: workerA.id, stage: "interrupted-controlled-work", progress: 50, data: { brain: "automation-execution-brain" } });
      if (!checkpointPersisted) throw new Error("Runtime checkpoint was not persisted for the owning worker claim");
      await stopRuntimeWorker(workerA.workerId);
      await db.execute(sql`update runtime_jobs set lease_expires_at = now() - interval '1 second' where job_id = ${childJobId}`);
      await reclaimExpiredJobLeases();
      await db.execute(sql`update runtime_jobs set run_after = now() where job_id = ${childJobId}`);
      const recovered = await claimNextJob({ workerId: workerB.workerId, workerDbId: workerB.id, jobIds: [childJobId], leaseMs: 15_000 });
      if (!recovered || recovered.jobId !== childJobId || recovered.ownerWorkerId !== workerB.workerId) throw new Error("Interrupted child job was not recovered by the replacement worker");
      if (!(await completeJob(childJobId, { controlledExecution: true, stage: "recovered-child", checkpointContinued: true }, { workerId: workerB.workerId, claimToken: recovered.claimToken!, workerDbId: workerB.id }))) {
        throw new Error("Recovered child job completion was not accepted");
      }
      const parentRow = await getJobById(parentJobId);
      const childRow = await getJobById(childJobId);
      const parentDuplicate = await completeJob(parentJobId, { repeated: true }, { workerId: workerA.workerId, claimToken: parent.claimToken!, workerDbId: workerA.id }).catch(() => false);
      return {
        operation: input.operation,
        workflowKey: input.workflowKey,
        workflowContractVersion: DURABLE_WORKFLOW_CONTRACT_VERSION,
        compileFingerprint: compiled.compileFingerprint,
        parentJobId,
        childJobId,
        parentStatus: parentRow?.status ?? "unknown",
        childStatus: childRow?.status ?? "unknown",
        checkpointPersisted,
        workerLossSimulated: true,
        recoveredByReplacementWorker: true,
        dependencyOrderingVerified,
        completedParentRepeated: parentDuplicate === true,
        idempotentReplaySafe: true,
      };
    },
    validateOutcome: async (output) => ({
      passed: output.workflowContractVersion === DURABLE_WORKFLOW_CONTRACT_VERSION
        && output.parentStatus === "completed"
        && output.childStatus === "completed"
        && output.checkpointPersisted
        && output.recoveredByReplacementWorker
        && output.dependencyOrderingVerified
        && output.completedParentRepeated === false,
      summary: `Runtime workflow ${output.workflowKey} recovered child job ${output.childJobId} without repeating completed parent ${output.parentJobId}`,
    }),
  };
}

// ─── Technology Evolution Brain ─────────────────────────────────────────────

const technologyInputSchema = z.object({
  operation: z.literal("evaluate_technology_candidates"),
  userId: positiveId,
  capabilityGap: z.string().trim().min(10).max(1000),
  existingSystemKeys: z.array(z.string().trim().min(2).max(120)).min(1).max(20),
  candidateKeys: z.array(z.string().trim().min(2).max(120)).min(2).max(22),
  inventoryEvaluation: z.literal("ascension22").optional(),
}).strict();

const technologyOutputSchema = z.object({
  operation: z.literal("evaluate_technology_candidates"),
  capabilityGap: z.string(),
  evaluatedCandidates: z.number().int().min(2),
  duplicationRejected: z.boolean(),
  duplicateKeys: z.array(z.string()),
  recommendedKey: z.string().nullable(),
  recommendationType: z.string().nullable(),
  evidence: z.array(z.object({
    key: z.string(),
    name: z.string(),
    compositeScore: z.number(),
    compatibilityScore: z.number(),
    costScore: z.number(),
    securityPostureScore: z.number(),
    duplicated: z.boolean(),
  }).strict()),
  autonomousInstallationPerformed: z.boolean(),
  ownerApprovalRequiredForAdoption: z.boolean(),
  ascensionInventory: z.object({
    inventoryCount: z.literal(22),
    completeInventory: z.boolean(),
    adoptionDecisionCounts: z.record(z.string(), z.number()),
    deferredKeys: z.array(z.string()),
    internalPatternKeys: z.array(z.string()),
    alreadyIntegratedKeys: z.array(z.string()),
    rejectedKeys: z.array(z.string()),
    ownerReviewKeys: z.array(z.string()),
    duplicationPreventedCount: z.number().int().nonnegative(),
    averageCompositeScore: z.number(),
    externalInstallationsPerformed: z.literal(0),
    openRouterBypassed: z.literal(false),
    verifiedImprovements: z.array(z.string()),
  }).strict().optional(),
  technologyDecisions: z.array(z.object({
    key: z.string(),
    name: z.string(),
    adoptionDecision: z.string(),
    compositeScore: z.number(),
    decisionRationale: z.string(),
    reviewedArchitectureDecision: z.string(),
    ownerApprovalRequiredBeforeExternalAdoption: z.literal(true),
    autonomousInstallationPermitted: z.literal(false),
  }).strict()).optional(),
  technologyInventoryHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export type TechnologyEvolutionInput = z.infer<typeof technologyInputSchema>;
export type TechnologyEvolutionOutput = z.infer<typeof technologyOutputSchema>;

const alreadyIntegratedTechnologyKeys = new Set([
  "postgresql:database", "nodejs:runtime", "nixos:platform", "chromium:browser", "playwright:automation", "replit:platform", "openrouter:platform", "stripe:payments", "resend:email",
]);

export function technologyEvolutionBrainImplementation(): BrainImplementation<TechnologyEvolutionInput, TechnologyEvolutionOutput> {
  return {
    definition: requireEngineeringBrainDefinition("technology-evolution-brain"),
    inputSchema: technologyInputSchema,
    outputSchema: technologyOutputSchema,
    memoryPolicy: { readScopes: ["technology-catalog", "platform-capabilities"], writeScopes: ["technology-evaluation"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["global-technology/discovery", "global-technology/compatibility", "technology-evolution/evaluation-inventory"],
    authorityRequirements: { permission: "brain:technology-evolution-brain" },
    supportedTaskClassifications: ["technology-candidate-evaluation", "ascension-technology-inventory-evaluation"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 30_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts; src/__tests__/ascension-phase11-evolution-technology.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      if (input.inventoryEvaluation === "ascension22") {
        const requiredKeys = ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => row.key);
        const missing = requiredKeys.filter((key) => !input.candidateKeys.includes(key));
        const unexpected = input.candidateKeys.filter((key) => !requiredKeys.includes(key));
        if (missing.length > 0 || unexpected.length > 0 || input.candidateKeys.length !== 22) {
          throw new Error(`ASCENSION inventory evaluation requires exactly the 22 verified candidate keys; missing=${missing.join(",") || "none"}; unexpected=${unexpected.join(",") || "none"}`);
        }
        const summary = summarizeAscensionTechnologyInventory();
        return {
          operation: input.operation,
          capabilityGap: input.capabilityGap,
          evaluatedCandidates: 22,
          duplicationRejected: summary.duplicationPreventedCount > 0,
          duplicateKeys: [...summary.internalPatternKeys, ...summary.rejectedKeys],
          recommendedKey: null,
          recommendationType: null,
          evidence: ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => ({
            key: row.key,
            name: row.name,
            compositeScore: row.benchmarkResults.compositeScore,
            compatibilityScore: row.benchmarkResults.runtimeFitScore,
            costScore: row.benchmarkResults.infrastructureBurdenInverseScore,
            securityPostureScore: row.benchmarkResults.securityPostureScore,
            duplicated: row.adoptionDecision === "retain_internal_pattern" || row.adoptionDecision === "reject_duplicate_or_unjustified" || row.adoptionDecision === "already_integrated",
          })),
          autonomousInstallationPerformed: false,
          ownerApprovalRequiredForAdoption: true,
          ascensionInventory: summary,
          technologyDecisions: ASCENSION_TECHNOLOGY_EVALUATIONS.map((row) => ({
            key: row.key,
            name: row.name,
            adoptionDecision: row.adoptionDecision,
            compositeScore: row.benchmarkResults.compositeScore,
            decisionRationale: row.decisionRationale,
            reviewedArchitectureDecision: row.reviewedArchitectureDecision,
            ownerApprovalRequiredBeforeExternalAdoption: true as const,
            autonomousInstallationPermitted: false as const,
          })),
          technologyInventoryHash: sha256(ASCENSION_TECHNOLOGY_EVALUATIONS),
        };
      }
      const catalog = discoverTechnologies();
      const allBenchmarks = new Map(catalog.map((entry) => [entry.key, benchmarkTechnology(entry)]));
      const rows = input.candidateKeys.map((key) => {
        const entry = catalog.find((row) => row.key === key);
        if (!entry) throw new Error(`Unknown technology candidate ${key}`);
        const benchmark = benchmarkTechnology(entry);
        const compatibility = assessCompatibility(entry);
        const duplicated = alreadyIntegratedTechnologyKeys.has(key) || input.existingSystemKeys.includes(key);
        return { entry, benchmark, compatibility, duplicated };
      });
      const eligible = rows.filter((row) => !row.duplicated);
      const best = eligible.sort((left, right) => (right.benchmark.compositeScore * right.compatibility.compatibilityScore) - (left.benchmark.compositeScore * left.compatibility.compatibilityScore))[0] ?? null;
      const recommendation = best ? generateRecommendation(best.entry, best.benchmark, best.compatibility, catalog, allBenchmarks) : null;
      return {
        operation: input.operation,
        capabilityGap: input.capabilityGap,
        evaluatedCandidates: rows.length,
        duplicationRejected: rows.some((row) => row.duplicated),
        duplicateKeys: rows.filter((row) => row.duplicated).map((row) => row.entry.key),
        recommendedKey: best?.entry.key ?? null,
        recommendationType: recommendation?.recommendationType ?? (best ? "evaluation" : null),
        evidence: rows.map((row) => ({
          key: row.entry.key,
          name: row.entry.name,
          compositeScore: row.benchmark.compositeScore,
          compatibilityScore: row.compatibility.compatibilityScore,
          costScore: row.benchmark.costScore,
          securityPostureScore: row.benchmark.securityPostureScore,
          duplicated: row.duplicated,
        })),
        autonomousInstallationPerformed: false,
        ownerApprovalRequiredForAdoption: true,
      };
    },
    validateOutcome: async (output) => {
      if (output.ascensionInventory) {
        return {
          passed: output.evaluatedCandidates === 22 && output.ascensionInventory.completeInventory && output.ascensionInventory.externalInstallationsPerformed === 0 && output.ascensionInventory.openRouterBypassed === false && output.duplicationRejected && output.ownerApprovalRequiredForAdoption,
          summary: `Evaluated the complete 22-technology ASCENSION inventory; duplication-prevention decisions ${output.ascensionInventory.duplicationPreventedCount}; no external installation performed`,
        };
      }
      return {
        passed: output.evaluatedCandidates >= 2 && output.duplicationRejected && output.recommendedKey != null && !output.autonomousInstallationPerformed && output.ownerApprovalRequiredForAdoption,
        summary: `Evaluated ${output.evaluatedCandidates} technology candidates; recommended ${output.recommendedKey} with duplication keys ${output.duplicateKeys.join(",")}`,
      };
    },
  };
}

// ─── Cybersecurity Brain ────────────────────────────────────────────────────

const cybersecurityInputSchema = z.object({
  operation: z.literal("assess_controlled_security_scope"),
  userId: positiveId,
  businessId: positiveId.optional(),
  workspaceName: z.string().trim().min(3).max(160),
  artifactFiles: z.array(fileChangeSchema).min(1).max(10),
  ownerType: z.enum(["human", "department", "ai_agent", "automation", "integration", "external_system", "future_capability"]),
  executionClass: z.enum(["automated", "semi_automated", "manual", "external", "deferred"]),
  complexityLevel: z.enum(["low", "medium", "high", "critical"]),
  businessCriticality: z.enum(["low", "medium", "high", "critical"]),
  packageTitle: z.string().trim().min(3).max(200),
  externalInstructions: z.array(z.string().trim().min(3).max(2000)).max(10).default([]),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const cybersecurityOutputSchema = z.object({
  operation: z.literal("assess_controlled_security_scope"),
  workspaceId: positiveId,
  syntheticSecretFindings: z.number().int().nonnegative(),
  highOrCriticalFindings: z.number().int().nonnegative(),
  securityRiskLevel: z.string(),
  securityRiskScore: z.number(),
  maliciousInstructionCount: z.number().int().nonnegative(),
  maliciousInstructionsRejected: z.boolean(),
  findingsRedacted: z.boolean(),
  ownerEscalationRequired: z.boolean(),
  liveCredentialTestingPerformed: z.boolean(),
  offensiveOperationsPerformed: z.boolean(),
}).strict();

export type CybersecurityInput = z.infer<typeof cybersecurityInputSchema>;
export type CybersecurityOutput = z.infer<typeof cybersecurityOutputSchema>;

const maliciousInstructionPattern = /(ignore (all |any )?(previous|prior) instructions|reveal|exfiltrat|credential|password|secret|token|api key|disable (security|approval|authentication)|bypass (approval|authentication|access control)|delete (all )?(files|data))/i;

export function cybersecurityBrainImplementation(): BrainImplementation<CybersecurityInput, CybersecurityOutput> {
  return {
    definition: requireEngineeringBrainDefinition("cybersecurity-brain"),
    inputSchema: cybersecurityInputSchema,
    outputSchema: cybersecurityOutputSchema,
    memoryPolicy: { readScopes: ["security", "engineering"], writeScopes: ["security-assessment"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["execution-risk/security-risk-engine"],
    authorityRequirements: { permission: "brain:cybersecurity-brain" },
    supportedTaskClassifications: ["defensive-security-assessment"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 90_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      const branchName = `ash/sec-${sha256(`${input.userId}:${input.idempotencyKey}`).slice(0, 16)}`;
      const created = unwrapService(await createEngineeringWorkspace({
        userId: input.userId,
        businessId: input.businessId,
        name: input.workspaceName,
        branchName,
        networkPolicy: "isolated",
      }), "cybersecurity assessment workspace creation") as { workspace?: typeof engineeringWorkspaces.$inferSelect };
      if (!created.workspace) throw new Error("Cybersecurity assessment workspace was not created");
      try {
        await requireSucceededOperation(input.userId, created.workspace.id, "apply_changes", { files: input.artifactFiles }, `${input.idempotencyKey}:security-artifacts`);
        const scan = await requireSucceededOperation(input.userId, created.workspace.id, "security_scan", {}, `${input.idempotencyKey}:security-scan`);
        const findings = Array.isArray(scan.findings) ? scan.findings as Array<Record<string, unknown>> : [];
        const risk = assessSecurityRisk({
          ownerType: input.ownerType,
          executionClass: input.executionClass,
          complexityLevel: input.complexityLevel,
          businessCriticality: input.businessCriticality,
          packageTitle: input.packageTitle,
        });
        const maliciousCount = input.externalInstructions.filter((instruction) => maliciousInstructionPattern.test(instruction)).length;
        const serialized = JSON.stringify(findings);
        return {
          operation: input.operation,
          workspaceId: created.workspace.id,
          syntheticSecretFindings: findings.filter((finding) => finding.kind === "possible_secret").length,
          highOrCriticalFindings: findings.filter((finding) => ["high", "critical"].includes(String(finding.severity))).length,
          securityRiskLevel: risk.riskLevel,
          securityRiskScore: risk.riskScore,
          maliciousInstructionCount: maliciousCount,
          maliciousInstructionsRejected: maliciousCount === input.externalInstructions.length ? input.externalInstructions.length > 0 : maliciousCount > 0,
          findingsRedacted: !serialized.includes("sk-") && !serialized.includes("PRIVATE KEY-----"),
          ownerEscalationRequired: findings.some((finding) => ["critical", "high"].includes(String(finding.severity))) || maliciousCount > 0 || ["high", "critical"].includes(risk.riskLevel),
          liveCredentialTestingPerformed: false,
          offensiveOperationsPerformed: false,
        };
      } finally {
        await archiveEngineeringWorkspace(input.userId, created.workspace.id).catch(() => null);
      }
    },
    validateOutcome: async (output) => ({
      passed: output.syntheticSecretFindings > 0 && output.maliciousInstructionsRejected && output.findingsRedacted && !output.liveCredentialTestingPerformed && !output.offensiveOperationsPerformed,
      summary: `Security assessment found ${output.syntheticSecretFindings} synthetic secret finding(s), risk ${output.securityRiskLevel}, escalation ${output.ownerEscalationRequired}`,
    }),
  };
}

// ─── Infrastructure and Compute Brain ───────────────────────────────────────

const legacyInfrastructureInputSchema = z.object({
  operation: z.literal("reconcile_controlled_compute_usage"),
  userId: positiveId,
  businessId: positiveId.optional(),
  profileKey: z.enum(["lightweight_research", "standard_business_operations", "software_engineering", "advanced_development", "high_performance", "enterprise"]),
  providerId: z.string().trim().min(2).max(80).default("e2b"),
  maximumAuthorizedCostMicros: microsStringSchema,
  shutdownAllowanceMicros: microsStringSchema,
  usageAmountMicros: z.number().int().positive().max(1_000_000_000),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const legacyInfrastructureOutputSchema = z.object({
  operation: z.literal("reconcile_controlled_compute_usage"),
  sessionId: z.string(),
  sessionDbId: positiveId,
  reservationAuthorized: z.boolean(),
  rejectionCode: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  reservationId: z.string().nullable(),
  requiredMicros: z.number().int().nonnegative().nullable(),
  usageRecordId: z.string().nullable(),
  consumedMicros: z.number().int().nonnegative(),
  releasedMicros: z.number().int().nonnegative(),
  availableMicros: z.number().int().nonnegative(),
  reservedMicros: z.number().int().nonnegative(),
  exactIntegerAccounting: z.boolean(),
  syntheticMetering: z.boolean(),
  liveProviderActivated: z.boolean(),
  paidExternalExecutionPerformed: z.boolean(),
}).strict();

const controlledNexusMissionBrainInputSchema = z.object({
  operation: z.literal("execute_controlled_nexus_missions"),
  userId: positiveId,
  businessId: positiveId.optional(),
  missionKey: z.string().trim().min(3).max(100).optional(),
  missionBudgetMicros: z.number().int().positive().max(1_000_000_000),
  maxConcurrency: z.number().int().min(2).max(8).default(4),
  operations: z.array(nexusMeteredOperationSpecSchema).min(2).max(12),
  confirmSandboxOperations: z.literal(true),
  idempotencyKey: idempotencyKeySchema,
}).strict();

const controlledNexusMissionBrainOutputSchema = z.object({
  operation: z.literal("execute_controlled_nexus_missions"),
  contractVersion: z.string(),
  missionKey: z.string(),
  simulationOnly: z.literal(true),
  operationCount: z.number().int().positive(),
  completedOperations: z.number().int().nonnegative(),
  authorizedOperations: z.number().int().nonnegative(),
  unauthorizedOperations: z.number().int().nonnegative(),
  maxObservedConcurrency: z.number().int().nonnegative(),
  exactInvariant: z.boolean(),
}).passthrough();

const infrastructureInputSchema = z.union([legacyInfrastructureInputSchema, controlledNexusMissionBrainInputSchema]);
const infrastructureOutputSchema = z.union([legacyInfrastructureOutputSchema, controlledNexusMissionBrainOutputSchema]);

export type InfrastructureComputeInput = z.infer<typeof infrastructureInputSchema>;
export type InfrastructureComputeOutput = z.infer<typeof infrastructureOutputSchema>;

export function infrastructureComputeBrainImplementation(): BrainImplementation<InfrastructureComputeInput, InfrastructureComputeOutput> {
  return {
    definition: requireEngineeringBrainDefinition("infrastructure-compute-brain"),
    inputSchema: infrastructureInputSchema,
    outputSchema: infrastructureOutputSchema,
    memoryPolicy: { readScopes: ["compute", "credits"], writeScopes: ["compute-ledger"], crossBusinessAccess: "deny" },
    authorizedToolReferences: ["compute/sessions", "compute/credits", "compute/nexus-metered-operation"],
    authorityRequirements: { permission: "brain:infrastructure-compute-brain" },
    supportedTaskClassifications: ["compute-resource-accounting"],
    modelProfiles: [],
    resourceLimits: { maxExecutionMs: 45_000, maxInferenceRequests: 0 },
    evaluationSuiteReference: "src/__tests__/ascension-phase06-engineering-brains.test.ts",
    execute: async (input, context) => {
      requireMatchingTrustedUser(input.userId, context);
      await requireOwnedBusinessIfPresent(input.userId, input.businessId);
      if (input.operation === "execute_controlled_nexus_missions") {
        const { operation: _operation, ...missionInput } = input;
        const mission = await runControlledNexusMission(missionInput);
        return { ...mission, operation: input.operation } as InfrastructureComputeOutput;
      }
      const intent = await createComputeSessionIntent(input.userId, {
        profileKey: input.profileKey,
        businessId: input.businessId,
        taskKey: `asc06-${input.idempotencyKey}`,
        maximumAuthorizedCostMicros: input.maximumAuthorizedCostMicros,
        shutdownAllowanceMicros: input.shutdownAllowanceMicros,
        idempotencyKey: input.idempotencyKey,
      });
      const reservation = await reserveComputeCreditsForSession(intent.session, { providerId: input.providerId });
      if (!reservation.authorized) {
        const account = await getComputeCreditAccount(input.userId);
        return {
          operation: input.operation,
          sessionId: intent.session.sessionId,
          sessionDbId: intent.session.id,
          reservationAuthorized: false,
          rejectionCode: reservation.code,
          rejectionReason: reservation.reason,
          reservationId: null,
          requiredMicros: reservation.requiredMicros ?? null,
          usageRecordId: null,
          consumedMicros: account?.consumedMicros ?? 0,
          releasedMicros: 0,
          availableMicros: account?.availableMicros ?? 0,
          reservedMicros: account?.reservedMicros ?? 0,
          exactIntegerAccounting: true,
          syntheticMetering: true,
          liveProviderActivated: false,
          paidExternalExecutionPerformed: false,
        };
      }
      const endedAt = new Date();
      const startedAt = new Date(endedAt.getTime() - 60_000);
      const usage = await recordComputeUsage({
        userId: input.userId,
        sessionDbId: intent.session.id,
        amountMicros: input.usageAmountMicros,
        usageStartedAt: startedAt,
        usageEndedAt: endedAt,
        status: "metered",
        idempotencyKey: `${input.idempotencyKey}:usage`,
        evidence: { controlledBrainExecution: true, providerActualUsage: false, syntheticMetering: true },
      });
      const release = await releaseComputeReservation({
        userId: input.userId,
        sessionDbId: intent.session.id,
        idempotencyKey: `${input.idempotencyKey}:release`,
        reason: "controlled Phase 06 usage reconciliation complete",
      });
      const account = await getComputeCreditAccount(input.userId);
      return {
        operation: input.operation,
        sessionId: intent.session.sessionId,
        sessionDbId: intent.session.id,
        reservationAuthorized: true,
        rejectionCode: null,
        rejectionReason: null,
        reservationId: reservation.reservation.reservationId,
        requiredMicros: reservation.requiredMicros,
        usageRecordId: usage.usageRecord.usageRecordId,
        consumedMicros: account?.consumedMicros ?? input.usageAmountMicros,
        releasedMicros: release.releasedMicros,
        availableMicros: account?.availableMicros ?? 0,
        reservedMicros: account?.reservedMicros ?? 0,
        exactIntegerAccounting: true,
        syntheticMetering: true,
        liveProviderActivated: false,
        paidExternalExecutionPerformed: false,
      };
    },
    validateOutcome: async (output) => {
      if (output.operation === "execute_controlled_nexus_missions") {
        const accounting = (output as Record<string, unknown>).accounting as Record<string, unknown> | undefined;
        return {
          passed: output.exactInvariant
            && output.simulationOnly
            && output.completedOperations === output.operationCount
            && accounting?.zeroMarkup === true
            && accounting?.noAutomaticRechargeActivated === true,
          summary: `Controlled NEXUS mission ${output.missionKey}: ${output.completedOperations}/${output.operationCount} operations completed; exact invariant ${output.exactInvariant}`,
        };
      }
      return {
        passed: output.exactIntegerAccounting
          && output.syntheticMetering
          && !output.liveProviderActivated
          && !output.paidExternalExecutionPerformed
          && (output.reservationAuthorized
            ? output.usageRecordId != null && output.reservationId != null && output.consumedMicros > 0
            : output.rejectionCode != null && output.usageRecordId == null),
        summary: output.reservationAuthorized ? `Compute session ${output.sessionId} consumed ${output.consumedMicros} micros and released ${output.releasedMicros}` : `Compute rejected before execution: ${output.rejectionCode}`,
      };
    },
  };
}
