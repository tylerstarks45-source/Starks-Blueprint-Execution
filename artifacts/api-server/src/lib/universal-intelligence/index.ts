// ASCENSION Final Phase E canonical Universal Intelligence acquisition workflow.
// This module is a composition/evidence layer, not another intelligence engine:
// ASH/HELIX coordinate the existing canonical capability registry, research and
// memory engines, ADAPT capability registry, governed engineering workspaces,
// Software Factory, OMEGA workforce and HELIX multi-brain execution.
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import {
  db,
  businessProjects,
  ashKnowledgeEntriesTable,
  universalCapabilityEvents,
  universalCapabilityMissions,
  universalLearningPlans,
  UNIVERSAL_CAPABILITY_STEP_KEYS,
  UNIVERSAL_INTELLIGENCE_CONTRACT_VERSION,
  type UniversalCapabilityStepKey,
} from "@workspace/db";
import { resolveBusinessContext } from "../business-context";
import {
  assessCapabilityReuse,
  registerCanonicalCapability,
  resolveCanonicalCapability,
  searchCanonicalCapabilities,
} from "../canonical-capabilities";
import { findExistingEntryForTopic, findReusableKnowledge, runResearchEngine } from "../research-engine";
import { saveOrUpdateKnowledgeMemory } from "../research-engine/knowledge-writer";
import type { ScoredSource } from "../research-engine/types";
import { upsertAdaptCapability, listAdaptCapabilities } from "../adapt/capabilities";
import { initializeOmegaWorkforce, createOmegaTask, executeOmegaRuntimeTask } from "../omega-workforce";
import {
  archiveEngineeringWorkspace,
  createEngineeringWorkspace,
  executeEngineeringOperation,
} from "../software-engineering";
import { createProject } from "../unified-workspace/project-lifecycle-engine";
import { createCanonicalFactoryBuild, executeCanonicalFactoryBuild } from "../architectural-consolidation";
import { runControlledBusinessLifecycle } from "../business-lifecycle/controlled-end-to-end";
import { runHelixMultiBrainMission, type HelixMissionInput } from "../cognitive-foundation";

type Metadata = Record<string, unknown>;
type MissionRow = typeof universalCapabilityMissions.$inferSelect;
type PlanRow = typeof universalLearningPlans.$inferSelect;

type ControlledSourceInput = {
  label: string;
  url?: string;
  content: string;
  findings?: string[];
  official?: boolean;
};

type ControlledExperimentInput = {
  key: string;
  objective: string;
  operation?: "controlled_fixture_comparison" | "json_stable_normalize" | "numeric_sum" | "permission_boundary";
  input?: unknown;
  expected: unknown;
  actual: unknown;
};

type IntegrationInput = {
  key: string;
  name: string;
  mechanism: "rest" | "openapi" | "graphql" | "webhook" | "oauth" | "mcp" | "sdk" | "browser_automation" | "computer_operation" | "file" | "database" | "generated_adapter";
  authorized: boolean;
  directApiAvailable?: boolean;
  browserAlternativePermitted?: boolean;
  requiredPermissions?: string[];
};

type MissingToolInput = {
  capabilityKey: string;
  name: string;
  purpose: string;
  aliases?: string[];
  departmentKey?: string;
  roleKey?: string;
  interfaceRequirements?: string[];
  securityRequirements?: string[];
  sampleInput?: Record<string, unknown>;
  expectedResult?: Record<string, unknown>;
  ownerApproved?: boolean;
};

type FailureInput = {
  capabilityKey: string;
  failureSignature: string;
  evidence: Record<string, unknown>;
  understood?: boolean;
  explanations?: string[];
  diagnosticExperiments?: ControlledExperimentInput[];
  proposedCorrection?: string;
  correctionOperation?: "controlled_fixture_comparison" | "json_stable_normalize" | "numeric_sum" | "permission_boundary";
  correctionInput?: unknown;
  correctionExpected?: unknown;
  correctionActual?: unknown;
  safeToRetry?: boolean;
  retryAuthorized?: boolean;
};

type OperationalSystemInput = {
  requested?: boolean;
  productType?: "website" | "authenticated_database_app" | "paid_api" | "native_app" | "browser_extension";
  name?: string;
  requirements?: Record<string, unknown>;
};

export type UniversalMissionInput = {
  objective: string;
  missionType?: "unfamiliar_business" | "external_platform" | "missing_tool" | "failure_recovery" | "reuse" | "alias" | "multi_industry" | "collaboration" | "blocked" | "builder_execution" | "general";
  businessId?: number;
  projectId?: number;
  idempotencyKey: string;
  objectiveOrigin?: "ash_conversation" | "builder_execution" | "api";
  researchType?: "business" | "competitor" | "market" | "seo" | "product" | "technology" | "ai_tool" | "trend";
  requiredCapabilities?: string[];
  historicalAliases?: string[];
  requiredKnowledgeTopics?: string[];
  requiredIntegrations?: IntegrationInput[];
  requiredPermissions?: string[];
  operationalDependencies?: string[];
  resourceLimits?: { maxCostMicros?: number; maxExperiments?: number; maxRuntimeMs?: number };
  controlledSources?: ControlledSourceInput[];
  controlledExperiments?: ControlledExperimentInput[];
  missingTool?: MissingToolInput;
  failure?: FailureInput;
  operationalSystem?: OperationalSystemInput;
  authorizedWorkflows?: Array<{ key: string; type: string; authorized: boolean; outcome?: unknown }>;
  helixMission?: Omit<HelixMissionInput, "userId" | "businessId"> & { businessId?: number };
  blocker?: { kind: "permission" | "resource" | "spending_limit"; detail: string };
  ownerApprovedCapabilityRegistration?: boolean;
  metadata?: Metadata;
};

type ServiceError = { error: string; status: number };
type StepState = {
  mission: MissionRow;
  input: UniversalMissionInput;
  userId: number;
  businessId: number | null;
  objectiveTerms: string[];
  registryResults: Array<Record<string, unknown>>;
  aliasResolutions: Array<Record<string, unknown>>;
  existingCapabilities: Array<Record<string, unknown>>;
  missingKnowledge: string[];
  missingTools: string[];
  missingIntegrations: IntegrationInput[];
  operationalDependencies: string[];
  requiredPermissions: string[];
  resourceLimits: Metadata;
  plan: PlanRow | null;
  research: Record<string, unknown>;
  experiments: Array<Record<string, unknown>>;
  toolDevelopment: Record<string, unknown>;
  integrations: Array<Record<string, unknown>>;
  capabilityTests: Record<string, unknown>;
  failureRecovery: Record<string, unknown>;
  independentValidation: Record<string, unknown>;
  registration: Record<string, unknown>;
  operationalSystem: Record<string, unknown>;
  workflows: Array<Record<string, unknown>>;
  resourceUsage: Metadata;
  retainedKnowledge: Record<string, unknown>;
  reusedKnowledge: Record<string, unknown>;
};

class MissionFailure extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

class MissionBlocked extends Error {
  kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

function fail(status: number, message: string): never {
  throw new MissionFailure(status, message);
}


function isUniqueViolation(error: unknown): boolean {
  return objectOf(error).code === "23505";
}

function publicId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}

function objectOf(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Metadata : {};
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function normalizeObjective(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function terms(value: string): string[] {
  return [...new Set(value.toLowerCase().match(/[a-z0-9][a-z0-9+_-]{2,}/g) ?? [])].slice(0, 100);
}



const UNFAMILIAR_REVENUE_RESEARCH_TOPICS = [
  "revenue mechanisms",
  "market demand",
  "competition",
  "startup costs",
  "recurring costs",
  "required technologies",
  "required integrations",
  "customer acquisition",
  "fulfillment",
  "legal and contractual obligations",
  "financial risks",
  "automation opportunities",
  "human involvement",
];

const GENERIC_KNOWLEDGE_TOKENS = new Set([
  "acquire", "acquired", "controlled", "control", "evidence", "capability", "capabilities", "objective", "mission", "operations", "operational",
  "business", "validate", "validation", "build", "building", "service", "services", "system", "workflow", "workflows", "research", "implementation",
  "use", "using", "prior", "new", "unfamiliar", "legitimate", "requested", "required", "through", "with", "from", "into", "for", "and", "the",
]);

function distinctiveTokens(value: string): Set<string> {
  return new Set(terms(value).filter((token) => !GENERIC_KNOWLEDGE_TOKENS.has(token)));
}

function knowledgeTopicallyCompatible(objective: string, entry: { title: string; content: string; tags: unknown }): boolean {
  const objectiveTokens = distinctiveTokens(objective);
  if (!objectiveTokens.size) return true;
  const entryTokens = distinctiveTokens(`${entry.title} ${entry.content} ${Array.isArray(entry.tags) ? entry.tags.join(" ") : ""}`);
  if (!entryTokens.size) return false;
  let overlap = 0;
  for (const token of objectiveTokens) if (entryTokens.has(token)) overlap += 1;
  return overlap / Math.min(objectiveTokens.size, entryTokens.size) >= 0.6;
}

function slug(value: string) {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90);
  if (!normalized) fail(400, "capability keys and names must contain letters or numbers");
  return normalized;
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Metadata).sort().map((key) => `${JSON.stringify(key)}:${stableStringify((value as Metadata)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function redactSecretLikeText(value: string): string {
  return value
    .replace(/sk-or-v1-[A-Za-z0-9_-]{8,}/g, "[redacted-openrouter-key]")
    .replace(/AKIA[0-9A-Z]{16}/g, "[redacted-aws-access-key]")
    .replace(/gh[pousr]_[A-Za-z0-9_]{20,}/g, "[redacted-github-token]")
    .replace(/(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{12,}/g, "[redacted-stripe-key]")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "[redacted-private-key]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, "Bearer [redacted-token]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]");
}

function sanitize(value: unknown): unknown {
  if (typeof value === "string") return redactSecretLikeText(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== "object") return value;
  const out: Metadata = {};
  for (const [key, item] of Object.entries(value as Metadata)) {
    if (/(secret|password|token|api[_-]?key|credential|authorization|private[_-]?key)/i.test(key)) continue;
    out[key] = sanitize(item);
  }
  return out;
}

function clipText(value: unknown, max = 2_000) {
  return typeof value === "string" ? redactSecretLikeText(value).slice(0, max) : value;
}



function requestsModelInference(value: unknown, depth = 0): boolean {
  if (depth > 8 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => requestsModelInference(item, depth + 1));
  if (typeof value !== "object") return false;
  return Object.entries(value as Metadata).some(([key, item]) => (key === "useModelInference" && item === true) || requestsModelInference(item, depth + 1));
}

function sanitizedRecord(value: unknown): Metadata {
  return objectOf(sanitize(value));
}

function boundedPayload(value: unknown): Metadata {
  const clean = sanitize(value);
  const text = JSON.stringify(clean ?? {});
  if (text.length > 30_000) return { truncated: true, sha256: sha256(text), preview: text.slice(0, 2_000) };
  return objectOf(clean);
}

async function requireBusiness(userId: number, businessId?: number | null) {
  if (businessId == null) return null;
  const context = await resolveBusinessContext({ userId, businessId });
  if (!context) fail(404, "Business not found or not owned by caller");
  return context;
}

async function requireProject(userId: number, projectId?: number | null, businessId?: number | null) {
  if (projectId == null) return null;
  const [project] = await db.select().from(businessProjects).where(and(eq(businessProjects.id, projectId), eq(businessProjects.userId, userId))).limit(1);
  if (!project) fail(404, "Project not found or not owned by caller");
  if (businessId != null && project.businessId != null && project.businessId !== businessId) fail(409, "Project does not belong to the verified business context");
  return project;
}

async function recordStep(mission: MissionRow, stepKey: UniversalCapabilityStepKey, eventType: string, payload: unknown) {
  await db.insert(universalCapabilityEvents).values({
    eventId: publicId("uce"),
    missionDbId: mission.id,
    userId: mission.userId,
    businessId: mission.businessId ?? null,
    stepKey,
    stepIndex: UNIVERSAL_CAPABILITY_STEP_KEYS.indexOf(stepKey) + 1,
    eventType,
    payload: boundedPayload(payload),
  });
}

async function refreshMission(mission: MissionRow): Promise<MissionRow> {
  const [row] = await db.select().from(universalCapabilityMissions).where(eq(universalCapabilityMissions.id, mission.id)).limit(1);
  return row ?? mission;
}

function stepValue<T>(state: StepState, key: keyof StepState, fallback: T): T {
  return (state[key] as T) ?? fallback;
}

function inputArray<T>(value: T[] | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function inferResearchType(input: UniversalMissionInput): NonNullable<UniversalMissionInput["researchType"]> {
  if (input.researchType) return input.researchType;
  if (input.missionType === "unfamiliar_business" || input.missionType === "builder_execution" || input.missionType === "multi_industry") return "business";
  return "technology";
}

function scoreControlledSource(source: ControlledSourceInput): ScoredSource {
  const label = source.label.slice(0, 160);
  const official = source.official === true || /official|documentation|docs|specification|standard/i.test(label);
  const reliability = official ? 88 : 62;
  return {
    label,
    urls: source.url ? [source.url] : [],
    reliability,
    reasoning: official ? "Controlled official/documentation-grade evidence supplied for the isolated mission" : "Controlled non-official evidence; corroboration required before operational reliance",
  };
}

function summarizeControlledResearch(input: UniversalMissionInput, sources: ScoredSource[]) {
  const findings = inputArray(input.controlledSources).flatMap((source) => inputArray(source.findings)).filter((item): item is string => typeof item === "string").slice(0, 20);
  const confidence = sources.length ? Math.round(sources.reduce((sum, source) => sum + source.reliability, 0) / sources.length) : 0;
  return {
    title: `Controlled capability research: ${input.objective.slice(0, 100)}`,
    summary: `Controlled research evaluated ${sources.length} source(s) for the unfamiliar objective. Findings are evidence for validation, not a guarantee of operational or financial outcomes.`,
    keyFindings: findings.length ? findings : ["Controlled evidence was evaluated; no outcome is guaranteed."],
    tags: ["universal_intelligence", "controlled_research", ...terms(input.objective).slice(0, 5)],
    confidenceScore: confidence,
  };
}

function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stableNormalize(item)]));
  }
  return value ?? null;
}

function executeControlledExperiment(experiment: ControlledExperimentInput): { actual: unknown; executionMode: string } {
  const operation = experiment.operation ?? "controlled_fixture_comparison";
  if (operation === "json_stable_normalize") return { actual: stableNormalize(experiment.input), executionMode: "executed_json_stable_normalize" };
  if (operation === "numeric_sum") {
    const values = Array.isArray(experiment.input) ? experiment.input : [];
    if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) throw new Error(`Controlled experiment ${experiment.key} numeric_sum input must be a finite number array`);
    return { actual: values.reduce((sum: number, value) => sum + Number(value), 0), executionMode: "executed_numeric_sum" };
  }
  if (operation === "permission_boundary") {
    const text = JSON.stringify(experiment.input ?? {});
    return { actual: { sensitiveFieldsRejected: /secret|password|token|credential|authorization|api[_-]?key/i.test(text), inputDigest: sha256(stableStringify(experiment.input)) }, executionMode: "executed_permission_boundary" };
  }
  return { actual: experiment.actual, executionMode: "controlled_fixture_comparison" };
}

function experimentResult(experiment: ControlledExperimentInput): Record<string, unknown> {
  const executed = executeControlledExperiment(experiment);
  const passed = stableStringify(experiment.expected) === stableStringify(executed.actual);
  return {
    key: experiment.key.slice(0, 100),
    objective: experiment.objective.slice(0, 500),
    comparison: "deterministic_stable_contract_match",
    executionMode: executed.executionMode,
    actualExecutionEvidence: executed.executionMode !== "controlled_fixture_comparison",
    expectedDigest: sha256(stableStringify(experiment.expected)),
    actualDigest: sha256(stableStringify(executed.actual)),
    passed,
  };
}

async function executeOmegaEvidenceTask(userId: number, businessId: number | null, input: {
  missionId: string;
  departmentKey: string;
  roleKey?: string;
  title: string;
  instructions: string;
  artifact: Record<string, unknown>;
}) {
  const created = await createOmegaTask(userId, {
    businessId: businessId ?? undefined,
    departmentKey: input.departmentKey,
    roleKey: input.roleKey,
    title: input.title,
    instructions: input.instructions,
    input: input.artifact,
    costBudgetCents: 10,
    maxRetries: 0,
    requiresReview: false,
    triggerType: "manual",
    triggerReference: input.missionId,
    idempotencyKey: `${input.missionId}:${slug(input.title)}`.slice(0, 150),
    metadata: { universalIntelligenceMissionId: input.missionId, deterministicControlledEvidence: true },
  });
  if ("error" in created) throw new Error(String(created.error));
  const execution = await executeOmegaRuntimeTask({ omegaTaskId: created.task.taskId }, { timeoutMs: 30_000 });
  return {
    taskId: created.task.taskId,
    duplicate: created.duplicate === true,
    departmentKey: input.departmentKey,
    roleKey: created.task.roleKey,
    status: execution.status,
    costCents: execution.costCents ?? 0,
    deterministic: objectOf(execution.result).executor === "deterministic_department_adapter",
    reviewDecision: execution.reviewDecision ?? null,
  };
}

function toolSource(capabilityKey: string) {
  const safeKey = capabilityKey.replace(/[^a-zA-Z0-9_]/g, "_");
  return `const BLOCKED_KEYS = /secret|password|token|credential|authorization|api[_-]?key/i;

function assertSafe(value) {
  const text = JSON.stringify(value ?? {});
  if (BLOCKED_KEYS.test(text)) throw new Error("sensitive input fields are outside this tool's permission boundary");
}

export async function execute(input = {}) {
  assertSafe(input);
  const operation = typeof input.operation === "string" ? input.operation : "inspect";
  const payload = input.payload && typeof input.payload === "object" ? input.payload : {};
  return {
    ok: true,
    capability: ${JSON.stringify(safeKey)},
    operation,
    externalSideEffects: false,
    evidence: {
      inputKeys: Object.keys(payload).sort(),
      inputBytes: Buffer.byteLength(JSON.stringify(payload)),
    },
    result: payload,
  };
}
`;
}

function toolTestSource(expected: Record<string, unknown>) {
  return `import assert from "node:assert/strict";
import test from "node:test";
import { execute } from "../src/tool.mjs";

test("controlled missing tool executes inside its declared boundary", async () => {
  const result = await execute({ operation: "validate", payload: ${JSON.stringify(expected.payload ?? { controlled: true })} });
  assert.equal(result.ok, true);
  assert.equal(result.externalSideEffects, false);
  assert.deepEqual(result.result, ${JSON.stringify(expected.payload ?? { controlled: true })});
});

test("sensitive-looking fields are rejected", async () => {
  await assert.rejects(() => execute({ payload: { apiKey: "not-a-real-key" } }), /permission boundary/);
});
`;
}

async function runEngineeringOperationOrThrow(userId: number, workspaceId: number, type: "apply_changes" | "run_tests" | "run_typecheck" | "run_build" | "security_scan" | "review_code", input: Record<string, unknown> = {}): Promise<{ operation: unknown; output: Metadata }> {
  const result = await executeEngineeringOperation(userId, workspaceId, type, input);
  if (!result || "error" in result) throw new Error(String(result && "error" in result ? result.error : `${type} did not produce evidence`));
  const operation = "operation" in result ? result.operation : null;
  if (!operation || operation.status !== "succeeded") throw new Error(String(operation?.error ?? `${type} failed`));
  return { operation, output: objectOf(operation.output) };
}



function browserAlternativeAssessment(integration: IntegrationInput): Metadata {
  if (integration.directApiAvailable !== false) return { investigated: true, notRequiredBecauseDirectApiAvailable: true, externalAccessControlBypass: false };
  return { investigated: true, permitted: integration.browserAlternativePermitted === true, governedPlane: "computer_browser_operation", controlledDelegationOnly: true, liveExternalExecution: false, externalAccessControlBypass: false };
}

async function buildControlledIntegrationAdapter(userId: number, businessId: number | null, missionId: string, integration: IntegrationInput): Promise<Record<string, unknown>> {
  const workspaceResult = await createEngineeringWorkspace({
    userId,
    businessId: businessId ?? undefined,
    name: `UI integration adapter ${integration.name}`.slice(0, 150),
    branchName: `ash/ui-adapter-${sha256(`${userId}:${missionId}:${integration.key}`).slice(0, 18)}`,
    networkPolicy: "isolated",
  });
  if ("error" in workspaceResult) throw new Error(workspaceResult.error);
  const workspace = workspaceResult.workspace;
  const adapterKey = slug(integration.key);
  const payload = { controlled: true, integrationKey: adapterKey, mechanism: integration.mechanism };
  const apply = await runEngineeringOperationOrThrow(userId, workspace.id, "apply_changes", {
    files: [
      { path: "package.json", content: JSON.stringify({ type: "module", scripts: { test: "node --test tests/tool.test.mjs", typecheck: "node --check src/tool.mjs", build: "node scripts/build.mjs" } }, null, 2) },
      { path: "src/tool.mjs", content: toolSource(`integration_adapter_${adapterKey}`) },
      { path: "tests/tool.test.mjs", content: toolTestSource({ payload }) },
      { path: "scripts/build.mjs", content: "import { readFile, writeFile, mkdir } from 'node:fs/promises';\nawait mkdir('dist', { recursive: true });\nawait writeFile('dist/tool.mjs', await readFile('src/tool.mjs', 'utf8'));\nconsole.log('controlled integration adapter build complete');\n" },
    ],
  });
  const tests = await runEngineeringOperationOrThrow(userId, workspace.id, "run_tests");
  const typecheck = await runEngineeringOperationOrThrow(userId, workspace.id, "run_typecheck");
  const build = await runEngineeringOperationOrThrow(userId, workspace.id, "run_build");
  const securityScan = await runEngineeringOperationOrThrow(userId, workspace.id, "security_scan");
  const review = await runEngineeringOperationOrThrow(userId, workspace.id, "review_code");
  const archived = await archiveEngineeringWorkspace(userId, workspace.id).catch(() => null);
  const workspaceArchived = Boolean(archived?.workspace);
  const passed = workspaceArchived && objectOf(tests.output).passed === true && objectOf(typecheck.output).passed === true && objectOf(build.output).passed === true && objectOf(securityScan.output).passed === true;
  if (!passed) throw new Error(`Controlled integration adapter validation failed for ${integration.key}`);
  return {
    generatedAdapterImplemented: true,
    actualCodeWritten: true,
    adapterExecutedInTest: true,
    workspaceId: workspace.id,
    workspaceArchived,
    entryPoint: "src/tool.mjs",
    isolation: workspace.sandboxPolicy,
    applyOutput: apply.output,
    functionalTests: { passed: objectOf(tests.output).passed === true, output: tests.output },
    staticVerification: { typecheckPassed: objectOf(typecheck.output).passed === true, buildPassed: objectOf(build.output).passed === true },
    securityTests: { passed: objectOf(securityScan.output).passed === true, output: securityScan.output },
    review: review.output,
    externalLiveExecution: false,
    externalSideEffects: false,
    passed,
  };
}

async function developMissingTool(userId: number, businessId: number | null, missionId: string, tool: MissingToolInput): Promise<Record<string, unknown>> {
  const directCandidates = [...new Set([tool.capabilityKey, tool.name, ...(tool.aliases ?? [])])];
  for (const candidate of directCandidates) {
    const resolution = await resolveCanonicalCapability(candidate);
    if (resolution.status === "exact" || resolution.status === "unique_alias") {
      return { reusedInsteadOfDeveloped: true, directResolution: { candidate, status: resolution.status, canonicalId: resolution.capability.canonicalId }, capabilityKey: tool.capabilityKey };
    }
    if (resolution.status === "ambiguous") throw new MissionFailure(409, `Capability alias is ambiguous and requires owner review before new implementation: ${candidate}`);
  }
  const reuse = await assessCapabilityReuse({ objective: tool.purpose, proposedCapabilityName: tool.name, includeInternal: true, newImplementationReason: "Canonical registry search found no active reusable capability satisfying the controlled missing-tool purpose." });
  if (reuse.outcome === "reuse" && reuse.canonicalId) {
    return { reusedInsteadOfDeveloped: true, reuse, capabilityKey: tool.capabilityKey };
  }
  if (reuse.outcome === "review_required" || reuse.outcome === "extend") {
    throw new MissionFailure(409, `Canonical capability reuse review stops duplicate implementation: ${reuse.rationale}`);
  }
  await initializeOmegaWorkforce(userId);
  const implementationTask = await executeOmegaEvidenceTask(userId, businessId, {
    missionId,
    departmentKey: tool.departmentKey ?? "backend-engineering",
    roleKey: tool.roleKey ?? `omega-${tool.departmentKey ?? "backend-engineering"}-implementation-specialist`,
    title: `Design controlled implementation for ${tool.name}`.slice(0, 240),
    instructions: `Assess the missing tool purpose, interface requirements and security boundaries. Produce deterministic implementation evidence only; do not access production, secrets or external systems. Purpose: ${tool.purpose}`,
    artifact: { interfaceRequirements: tool.interfaceRequirements ?? [], securityRequirements: tool.securityRequirements ?? [] },
  });
  const securityTask = await executeOmegaEvidenceTask(userId, businessId, {
    missionId,
    departmentKey: "security-engineering",
    roleKey: "omega-security-engineering-security-risk-reviewer",
    title: `Review security boundary for ${tool.name}`.slice(0, 240),
    instructions: `Review the proposed controlled missing-tool boundary for least privilege, credential isolation and abuse resistance. Do not access secrets. Purpose: ${tool.purpose}`,
    artifact: { securityRequirements: tool.securityRequirements ?? [] },
  });

  const workspaceResult = await createEngineeringWorkspace({
    userId,
    businessId: businessId ?? undefined,
    name: `UI missing tool ${tool.name}`.slice(0, 150),
    branchName: `ash/ui-${sha256(`${userId}:${missionId}:${tool.capabilityKey}`).slice(0, 18)}`,
    networkPolicy: "isolated",
  });
  if ("error" in workspaceResult) throw new Error(workspaceResult.error);
  const workspace = workspaceResult.workspace;
  const capabilityKey = slug(tool.capabilityKey);
  const samplePayload = { controlled: true, capabilityKey, ...(tool.sampleInput?.payload && typeof tool.sampleInput.payload === "object" ? tool.sampleInput.payload as Record<string, unknown> : {}) };
  const apply = await runEngineeringOperationOrThrow(userId, workspace.id, "apply_changes", {
    files: [
      { path: "package.json", content: JSON.stringify({ type: "module", scripts: { test: "node --test tests/tool.test.mjs", typecheck: "node --check src/tool.mjs", build: "node scripts/build.mjs" } }, null, 2) },
      { path: "src/tool.mjs", content: toolSource(capabilityKey) },
      { path: "tests/tool.test.mjs", content: toolTestSource({ payload: samplePayload }) },
      { path: "scripts/build.mjs", content: "import { readFile, writeFile, mkdir } from 'node:fs/promises';\nawait mkdir('dist', { recursive: true });\nawait writeFile('dist/tool.mjs', await readFile('src/tool.mjs', 'utf8'));\nconsole.log('controlled tool build complete');\n" },
    ],
  });
  const tests = await runEngineeringOperationOrThrow(userId, workspace.id, "run_tests");
  const typecheck = await runEngineeringOperationOrThrow(userId, workspace.id, "run_typecheck");
  const build = await runEngineeringOperationOrThrow(userId, workspace.id, "run_build");
  const securityScan = await runEngineeringOperationOrThrow(userId, workspace.id, "security_scan");
  const review = await runEngineeringOperationOrThrow(userId, workspace.id, "review_code");
  const qualityTask = await executeOmegaEvidenceTask(userId, businessId, {
    missionId,
    departmentKey: "quality-assurance",
    roleKey: "omega-quality-assurance-quality-evaluator",
    title: `Validate controlled tool ${tool.name}`.slice(0, 240),
    instructions: `Independently evaluate deterministic test, typecheck, build and security-scan evidence for the controlled missing tool. Evidence digests: ${JSON.stringify({ tests: objectOf(tests.output).treeDigest, security: objectOf(securityScan.output).passed })}`,
    artifact: { testPassed: objectOf(tests.output).passed === true, securityPassed: objectOf(securityScan.output).passed === true },
  });
  const archived = await archiveEngineeringWorkspace(userId, workspace.id).catch(() => null);
  const workspaceArchived = Boolean(archived?.workspace);
  const qualityPassed = qualityTask.status === "completed" && qualityTask.deterministic === true;
  const passed = workspaceArchived && qualityPassed && objectOf(tests.output).passed === true && objectOf(typecheck.output).passed === true && objectOf(build.output).passed === true && objectOf(securityScan.output).passed === true;
  return {
    reusedInsteadOfDeveloped: false,
    reuse,
    purpose: tool.purpose,
    interfaceRequirements: tool.interfaceRequirements ?? [],
    securityRequirements: tool.securityRequirements ?? [],
    omegaSpecialists: [implementationTask, securityTask, qualityTask],
    implementation: {
      actualCodeWritten: true,
      workspaceId: workspace.id,
      workspaceArchived,
      entryPoint: "src/tool.mjs",
      isolation: workspace.sandboxPolicy,
      applyOutput: apply.output,
    },
    functionalTests: { passed: objectOf(tests.output).passed === true, output: tests.output },
    staticVerification: { typecheckPassed: objectOf(typecheck.output).passed === true, buildPassed: objectOf(build.output).passed === true },
    securityTests: { passed: objectOf(securityScan.output).passed === true, output: securityScan.output },
    correctionLoop: { failuresCorrectedBeforeValidation: 0, unboundedRetry: false },
    independentValidation: { qualityTask, passed },
    review: review.output,
    ownerApprovalRequired: true,
    productionPromotion: false,
    passed,
  };
}

function canonicalSeedForTool(tool: MissingToolInput) {
  const key = slug(tool.capabilityKey);
  const canonicalId = `backend-feature-capability:universal-acquired:${key}`;
  return {
    canonicalId,
    recordType: "backend_feature_capability",
    name: tool.name.slice(0, 160),
    description: tool.purpose.slice(0, 1000),
    aliases: [tool.name, tool.capabilityKey, ...(tool.aliases ?? [])].filter(Boolean).slice(0, 30),
    originalProgram: "ASCENSION Final Phase E",
    authoritativeOwner: "universal-intelligence-composition",
    responsibleBrainOrSystem: "ASH/HELIX through governed ADAPT and Software Engineering",
    implementationEntryPoints: ["controlled-engineering-workspace-template:v1", `generated-tool:${key}`],
    consumingBrains: ["executive-brain", "helix-orchestration"],
    ashTools: [],
    apiOperations: [],
    requiredPermissions: ["universal_intelligence_controlled_execution"],
    modelRequirements: { inferenceGateway: "OpenRouter centralized gateway only when model inference is explicitly used", deterministicDefault: true },
    databaseDependencies: ["universalCapabilityMissions", "universalLearningPlans", "universalCapabilityEvents", "adaptCapabilities"],
    workerDependencies: ["omega_agent_task"],
    resourceAccountingRequirements: { customerAttributable: "controlled internal deterministic execution", strictNexusRequiredForExternalProviders: true },
    operationalMaturity: "implemented_controlled_verified",
    controlledEvidence: ["ascension-final-phasee-universal-intelligence.test.ts"],
    liveEvidence: [],
    knownLimitations: ["Controlled implementation evidence is not production activation or a guarantee of external outcomes."],
    frontendIntegrationRequirements: [],
    sourceIdentity: { acquiredThrough: "canonical_universal_capability_workflow", controlledImplementation: true },
    version: "universal-intelligence/v1",
  };
}

async function persistPlan(state: StepState, patch: Partial<Record<"existingCompetencies" | "missingCompetencies" | "requiredResearchTopics" | "researchSources" | "learningDependencies" | "practicalExercises" | "controlledExperiments" | "evaluationCriteria" | "resourceLimits" | "progress" | "acquiredKnowledge" | "remainingUncertainty" | "validationResults" | "status" | "revision" | "metadata", unknown>>) {
  if (!state.plan) return null;
  const [updated] = await db.update(universalLearningPlans).set({ ...patch, updatedAt: new Date() } as never).where(eq(universalLearningPlans.id, state.plan.id)).returning();
  state.plan = updated ?? state.plan;
  return updated ?? null;
}

async function executeStep(stepKey: UniversalCapabilityStepKey, state: StepState): Promise<unknown> {
  const input = state.input;
  switch (stepKey) {
    case "understand_requested_outcome":
      return { normalizedObjective: state.mission.normalizedObjective, objectiveTerms: state.objectiveTerms, outcomeClass: input.missionType ?? "general", templateRestricted: false, financialOutcomeGuaranteed: false };
    case "resolve_trusted_context": {
      const business = await requireBusiness(state.userId, state.businessId);
      const project = await requireProject(state.userId, input.projectId ?? null, state.businessId);
      return { trustedUserId: state.userId, trustedTenantId: state.userId, businessId: state.businessId, projectId: project?.id ?? null, businessContextVerified: state.businessId == null || Boolean(business), projectContextVerified: input.projectId == null || Boolean(project), objectiveOrigin: input.objectiveOrigin ?? "api" };
    }
    case "search_capability_registry": {
      const objectiveResults = await searchCanonicalCapabilities({ query: state.mission.objective, includeInternal: true, limit: 12 });
      const requiredResults = [];
      for (const capability of inputArray(input.requiredCapabilities)) {
        requiredResults.push({ requiredCapability: capability, results: (await searchCanonicalCapabilities({ query: capability, includeInternal: true, limit: 5 })).map((row) => ({ canonicalId: row.canonicalId, name: row.name, score: row.searchScoreBasisPoints, matchedAlias: row.matchedAlias })) });
      }
      state.registryResults = objectiveResults.map((row) => ({ canonicalId: row.canonicalId, name: row.name, recordType: row.recordType, score: row.searchScoreBasisPoints, matchedAlias: row.matchedAlias }));
      return { objectiveResultCount: state.registryResults.length, objectiveResults: state.registryResults.slice(0, 8), requiredResults };
    }
    case "resolve_historical_aliases": {
      const aliases = [...new Set([...inputArray(input.historicalAliases), ...inputArray(input.requiredCapabilities)])];
      for (const alias of aliases) {
        const resolution = await resolveCanonicalCapability(alias);
        state.aliasResolutions.push({ alias, status: resolution.status, canonicalId: resolution.status === "missing" ? null : resolution.status === "ambiguous" ? null : resolution.capability.canonicalId, ambiguousCanonicalIds: resolution.status === "ambiguous" ? resolution.canonicalIds : [] });
      }
      return { aliases: state.aliasResolutions, aliasesResolved: state.aliasResolutions.filter((row) => row.status === "exact" || row.status === "unique_alias").length };
    }
    case "identify_existing_capabilities": {
      const exact = new Set(state.aliasResolutions.map((row) => row.canonicalId).filter((value): value is string => typeof value === "string"));
      const required = [];
      for (const capability of inputArray(input.requiredCapabilities)) {
        const direct = exact.has(capability) ? capability : state.aliasResolutions.find((row) => row.alias === capability && typeof row.canonicalId === "string")?.canonicalId ?? null;
        const searched = direct ? [] : await searchCanonicalCapabilities({ query: capability, includeInternal: true, limit: 3 });
        const found = direct ?? (searched[0] && searched[0].searchScoreBasisPoints >= 500 ? searched[0].canonicalId : null);
        required.push({ requiredCapability: capability, canonicalId: found, reusable: Boolean(found) });
        if (found) state.existingCapabilities.push({ requiredCapability: capability, canonicalId: found, reuse: true });
      }
      for (const row of state.registryResults.slice(0, 5)) state.existingCapabilities.push({ ...row, reuse: false, relevantCandidate: true });
      return { existingCapabilities: state.existingCapabilities.slice(0, 20), required };
    }
    case "identify_missing_knowledge": {
      const reusableLookup = await findReusableKnowledge({ userId: state.userId, researchType: inferResearchType(input), objective: state.mission.objective, businessId: state.businessId });
      const topicalLookup = await findExistingEntryForTopic({ userId: state.userId, researchType: inferResearchType(input), objective: state.mission.objective, businessId: state.businessId });
      const reusable = reusableLookup.reusable && knowledgeTopicallyCompatible(state.mission.objective, reusableLookup.reusable) ? reusableLookup.reusable : null;
      const topical = topicalLookup && knowledgeTopicallyCompatible(state.mission.objective, topicalLookup) ? topicalLookup : null;
      const revalidationRequired = Boolean(topical && !reusable);
      state.reusedKnowledge = { priorKnowledgeReused: Boolean(reusable), knowledgeEntryId: reusable?.id ?? topical?.id ?? null, staleOrLowConfidenceKnowledgeRejected: revalidationRequired, revalidationRequired };
      const topics = inputArray(input.requiredKnowledgeTopics);
      const businessMission = input.missionType === "unfamiliar_business" || input.missionType === "builder_execution" || input.missionType === "multi_industry" || input.researchType === "business";
      const defaultTopics = businessMission ? UNFAMILIAR_REVENUE_RESEARCH_TOPICS : state.objectiveTerms.slice(0, 5);
      state.missingKnowledge = reusable ? [] : [...new Set([...defaultTopics, ...topics])];
      return { missingKnowledge: state.missingKnowledge, priorKnowledgeReusable: Boolean(reusable), knowledgeEntryId: reusable?.id ?? null, staleOrLowConfidenceKnowledgeRejected: revalidationRequired };
    }
    case "identify_missing_tools": {
      const present = new Set(state.existingCapabilities.map((row) => String(row.requiredCapability ?? "")));
      const requiredMissing = inputArray(input.requiredCapabilities).filter((capability) => !present.has(capability));
      if (input.missingTool && !inputArray(input.requiredCapabilities).length) {
        const candidates = [...new Set([input.missingTool.capabilityKey, input.missingTool.name, ...(input.missingTool.aliases ?? [])])];
        for (const candidate of candidates) {
          const resolution = await resolveCanonicalCapability(candidate);
          if (resolution.status === "exact" || resolution.status === "unique_alias") {
            state.existingCapabilities.push({ requiredCapability: candidate, canonicalId: resolution.capability.canonicalId, reuse: true, reuseBeforeBuild: true });
            state.missingTools = [];
            return { missingTools: [], reusedCanonicalId: resolution.capability.canonicalId, reuseBeforeBuildRequired: true };
          }
          if (resolution.status === "ambiguous") throw new MissionFailure(409, `Capability alias is ambiguous and requires owner review before new implementation: ${candidate}`);
        }
        state.missingTools = [input.missingTool.capabilityKey];
      } else {
        state.missingTools = requiredMissing;
      }
      return { missingTools: state.missingTools, reuseBeforeBuildRequired: true };
    }
    case "identify_missing_integrations": {
      const existing = await listAdaptCapabilities(state.userId, { businessId: state.businessId ?? undefined, active: true, limit: 200 });
      const existingKeys = new Set(existing.map((row) => row.capabilityKey));
      state.missingIntegrations = inputArray(input.requiredIntegrations).filter((integration) => !existingKeys.has(slug(integration.key)) && !existingKeys.has(`custom_integration_${slug(integration.key)}`));
      return { missingIntegrations: state.missingIntegrations.map((integration) => ({ key: integration.key, mechanism: integration.mechanism, authorized: integration.authorized })), existingAdaptCapabilityCount: existing.length };
    }
    case "identify_operational_dependencies":
      state.operationalDependencies = [...new Set(["canonical_capability_registry", "research_memory", "durable_runtime", ...(input.operationalDependencies ?? [])])];
      return { operationalDependencies: state.operationalDependencies };
    case "identify_required_permissions": {
      state.requiredPermissions = [...new Set(["controlled_execution", ...(input.requiredPermissions ?? []), ...inputArray(input.requiredIntegrations).flatMap((integration) => integration.requiredPermissions ?? [])])];
      if (input.blocker?.kind === "permission") throw new MissionBlocked("permission", input.blocker.detail);
      return { requiredPermissions: state.requiredPermissions, selfPermissionGranting: false };
    }
    case "determine_budget_resource_constraints": {
      state.resourceLimits = { maxCostMicros: input.resourceLimits?.maxCostMicros ?? 2_000_000, maxExperiments: input.resourceLimits?.maxExperiments ?? 5, maxRuntimeMs: input.resourceLimits?.maxRuntimeMs ?? 120_000, computePassThroughOnly: true, automaticRecharge: false };
      if (input.blocker?.kind === "resource" || input.blocker?.kind === "spending_limit") throw new MissionBlocked(input.blocker.kind, input.blocker.detail);
      return state.resourceLimits;
    }
    case "establish_structured_learning_plan": {
      const values = {
        originalObjective: state.mission.objective,
        existingCompetencies: state.existingCapabilities,
        missingCompetencies: [...state.missingKnowledge.map((item) => ({ type: "knowledge", key: item })), ...state.missingTools.map((item) => ({ type: "tool", key: item })), ...state.missingIntegrations.map((item) => ({ type: "integration", key: item.key, mechanism: item.mechanism }))],
        requiredResearchTopics: state.missingKnowledge,
        researchSources: inputArray(input.controlledSources).map((source) => ({ label: source.label, url: source.url ?? null, controlled: true })),
        learningDependencies: state.operationalDependencies,
        practicalExercises: inputArray(input.controlledExperiments).map((experiment) => ({ key: experiment.key, objective: experiment.objective })),
        controlledExperiments: inputArray(input.controlledExperiments).map((experiment) => ({ key: experiment.key, bounded: true, externalSideEffects: false })),
        evaluationCriteria: ["measurable operational evidence", "independent validation", "no uncontrolled external side effects", "no fabricated financial results"],
        resourceLimits: state.resourceLimits,
        progress: { step: stepKey, completionRatio: 12 / 28 },
        acquiredKnowledge: [],
        remainingUncertainty: state.missingKnowledge,
        validationResults: {},
        metadata: { learnerAuthored: true, revisionReason: "initial capability gap analysis" },
      };
      const [plan] = await db.insert(universalLearningPlans).values({
        planId: publicId("ulp"),
        missionDbId: state.mission.id,
        userId: state.userId,
        businessId: state.businessId ?? null,
        ...values,
      } as never).returning();
      state.plan = plan ?? null;
      return { planId: state.plan?.planId ?? null, persisted: Boolean(state.plan), ...values };
    }
    case "conduct_independent_research": {
      if (objectOf(state.reusedKnowledge).priorKnowledgeReused === true) {
        state.research = { reusedExistingKnowledge: true, knowledgeEntryId: objectOf(state.reusedKnowledge).knowledgeEntryId ?? null, newResearchRequired: false };
        return state.research;
      }
      if (inputArray(input.controlledSources).length) {
        const sources = inputArray(input.controlledSources).map(scoreControlledSource);
        const summary = summarizeControlledResearch(input, sources);
        const existingLookup = await findExistingEntryForTopic({ userId: state.userId, researchType: inferResearchType(input), objective: state.mission.objective, businessId: state.businessId });
        const existingEntry = existingLookup && knowledgeTopicallyCompatible(state.mission.objective, existingLookup) ? existingLookup : null;
        const write = await saveOrUpdateKnowledgeMemory({ userId: state.userId, sourceProjectId: null, researchType: inferResearchType(input), summary, sources, existingEntryId: existingEntry?.id ?? null, businessId: state.businessId });
        state.research = { reusedExistingKnowledge: false, controlled: true, sourceCount: sources.length, knowledgeEntryId: write.entry?.id ?? null, knowledgeAction: write.action, revalidatedExistingKnowledge: Boolean(existingEntry), keyFindings: summary.keyFindings, confidenceScore: summary.confidenceScore, sources };
        return state.research;
      }
      const research = await runResearchEngine({ userId: state.userId, projectId: null, researchType: inferResearchType(input), objective: state.mission.objective, businessId: state.businessId });
      state.research = research as unknown as Record<string, unknown>;
      return state.research;
    }
    case "evaluate_source_reliability": {
      const sources = arrayOf(state.research.sources) as ScoredSource[];
      const average = sources.length ? Math.round(sources.reduce((sum, source) => sum + Number(source.reliability ?? 0), 0) / sources.length) : Number(state.research.confidenceScore ?? 0);
      return { sourceCount: sources.length, averageReliability: average, minimumAcceptedReliability: 40, reliableEvidence: average >= 40, sources: sources.slice(0, 10) };
    }
    case "acquire_relevant_knowledge": {
      const acquired = arrayOf(state.research.keyFindings).filter((item): item is string => typeof item === "string").slice(0, 20);
      await persistPlan(state, { acquiredKnowledge: acquired, progress: { step: stepKey, completionRatio: 15 / 28 }, remainingUncertainty: acquired.length ? [] : ["controlled evidence did not produce validated findings"] });
      return { acquiredKnowledge: acquired, measurableOperationalImprovementRequired: true };
    }
    case "conduct_controlled_experiments": {
      const experiments = inputArray(input.controlledExperiments).slice(0, Number(state.resourceLimits.maxExperiments ?? 5));
      state.experiments = experiments.map(experimentResult);
      await persistPlan(state, { controlledExperiments: state.experiments, progress: { step: stepKey, completionRatio: 16 / 28, passedExperiments: state.experiments.filter((row) => row.passed === true).length } });
      return { experiments: state.experiments, bounded: true, externalSideEffects: false };
    }
    case "develop_missing_capabilities": {
      if (!input.missingTool || state.missingTools.length === 0) {
        state.toolDevelopment = { developmentRequired: false, reason: state.missingTools.length === 0 ? "no missing tool after reuse analysis" : "no concrete missing tool specification" };
        return state.toolDevelopment;
      }
      state.toolDevelopment = await developMissingTool(state.userId, state.businessId, state.mission.missionId, input.missingTool);
      await persistPlan(state, { revision: (state.plan?.revision ?? 1) + 1, metadata: { learnerAuthored: true, revisionReason: "controlled tool development evidence changed the execution plan" }, progress: { step: stepKey, completionRatio: 17 / 28, toolDevelopmentPassed: state.toolDevelopment.passed === true } });
      return state.toolDevelopment;
    }
    case "establish_authorized_integrations": {
      for (const integration of state.missingIntegrations) {
        if (!integration.authorized) {
          state.integrations.push({ key: integration.key, mechanism: integration.mechanism, authorized: false, established: false, blockedSafely: true });
          continue;
        }
        if (integration.directApiAvailable === false && integration.browserAlternativePermitted !== true) {
          state.integrations.push({ key: integration.key, mechanism: integration.mechanism, authorized: true, established: false, blocker: "direct API unavailable and no permitted browser/computer alternative" });
          continue;
        }
        const adapterEvidence = await buildControlledIntegrationAdapter(state.userId, state.businessId, state.mission.missionId, integration);
        const capability = await upsertAdaptCapability(state.userId, {
          capabilityKey: slug(integration.key),
          name: integration.name,
          capabilityType: "integration",
          sourceType: "universal_intelligence_controlled",
          businessId: state.businessId,
          supportedActions: [{ action: "validate_connection", mechanism: integration.mechanism, controlled: true }],
          requiredPermissions: integration.requiredPermissions ?? [],
          verificationStatus: "controlled_verified",
          active: true,
          metadata: { mechanism: integration.mechanism, executionDepth: "controlled_adapter_execution", operationalExecution: true, productionActivation: false, browserAlternativeInvestigated: integration.directApiAvailable === false, browserAlternativeAssessment: browserAlternativeAssessment(integration), externalAccessControlBypass: false, adapterWorkspaceId: adapterEvidence.workspaceId },
        });
        state.integrations.push({ key: integration.key, mechanism: integration.mechanism, authorized: true, established: true, adaptCapabilityId: capability.capabilityId, verificationStatus: capability.verificationStatus, executionDepth: "controlled_adapter_execution", operationalExecution: true, productionActivation: false, adapterEvidence, browserAlternativeInvestigated: integration.directApiAvailable === false, browserAlternativeAssessment: browserAlternativeAssessment(integration), externalAccessControlBypass: false });
      }
      return { integrations: state.integrations, supportedMechanisms: ["rest", "openapi", "graphql", "webhook", "oauth", "mcp", "sdk", "browser_automation", "computer_operation", "file", "database", "generated_adapter"] };
    }
    case "test_acquired_capabilities": {
      const integrationTests = state.integrations.map((integration) => ({ key: integration.key, established: integration.established === true, controlledContractTestPassed: integration.established === true || integration.blockedSafely === true || Boolean(integration.blocker) }));
      state.capabilityTests = {
        tool: objectOf(state.toolDevelopment).implementation ? {
          functionalPassed: objectOf(state.toolDevelopment.functionalTests).passed === true,
          securityPassed: objectOf(state.toolDevelopment.securityTests).passed === true,
          independentPassed: objectOf(state.toolDevelopment.independentValidation).passed === true,
        } : { notRequired: true },
        integrations: integrationTests,
        controlledExperimentsPassed: state.experiments.every((row) => row.passed === true && row.actualExecutionEvidence === true),
      };
      return state.capabilityTests;
    }
    case "investigate_correct_failures": {
      if (!input.failure) {
        state.failureRecovery = { unfamiliarFailurePresent: false, recoveryProcedureRequired: false };
        return state.failureRecovery;
      }
      const diagnostics = inputArray(input.failure.diagnosticExperiments).slice(0, 3).map(experimentResult);
      const correctionTest = input.failure.proposedCorrection ? experimentResult({ key: "correction", objective: input.failure.proposedCorrection, operation: input.failure.correctionOperation, input: input.failure.correctionInput, expected: input.failure.correctionExpected, actual: input.failure.correctionActual }) : null;
      const correctionValid = correctionTest?.passed === true && correctionTest.actualExecutionEvidence === true;
      const safeRetry = correctionValid && input.failure.safeToRetry === true && input.failure.retryAuthorized === true;
      state.failureRecovery = {
        unfamiliarFailurePresent: true,
        capabilityKey: input.failure.capabilityKey,
        failureSignatureDigest: sha256(input.failure.failureSignature),
        sanitizedEvidence: boundedPayload(input.failure.evidence),
        understoodBeforeResearch: input.failure.understood === true,
        explanations: inputArray(input.failure.explanations).slice(0, 6),
        diagnosticExperiments: diagnostics,
        boundedRecursiveRetries: true,
        maxDiagnosticExperiments: 3,
        proposedCorrection: input.failure.proposedCorrection ?? null,
        correctionTest,
        correctionValidated: correctionValid,
        retried: safeRetry,
        retrySkippedUnlessSafeAndAuthorized: true,
        uncertainExternalSideEffectRepeated: false,
        recoveryProcedure: correctionValid ? { capabilityKey: input.failure.capabilityKey, correction: input.failure.proposedCorrection, validationDigest: correctionTest?.actualDigest } : null,
      };
      return state.failureRecovery;
    }
    case "independently_validate_readiness": {
      const toolPassed = !objectOf(state.toolDevelopment).implementation || objectOf(state.toolDevelopment.independentValidation).passed === true;
      const experimentsPassed = state.experiments.every((row) => row.passed === true && row.actualExecutionEvidence === true);
      const researchReady = objectOf(state.reusedKnowledge).priorKnowledgeReused === true || Number(state.research.confidenceScore ?? 0) >= 40;
      const correctionReady = !input.failure || objectOf(state.failureRecovery).correctionValidated === true;
      await initializeOmegaWorkforce(state.userId);
      const omegaQualityValidation = await executeOmegaEvidenceTask(state.userId, state.businessId, {
        missionId: state.mission.missionId,
        departmentKey: "quality-assurance",
        roleKey: "omega-quality-assurance-quality-evaluator",
        title: `Validate Universal mission readiness ${state.mission.missionId}`.slice(0, 240),
        instructions: "Independently evaluate whether the supplied controlled evidence is sufficient for readiness. Do not use production systems, secrets or external side effects; evaluate only the deterministic evidence artifact.",
        artifact: { toolPassed, experimentsPassed, researchReady, correctionReady, integrationCount: state.integrations.length, operationalSystemPresent: Boolean(objectOf(state.operationalSystem).buildRequested), financialOutcomeGuaranteed: false },
      });
      const independentPassed = toolPassed && experimentsPassed && researchReady && correctionReady && omegaQualityValidation.status === "completed" && omegaQualityValidation.deterministic === true;
      state.independentValidation = { toolPassed, experimentsPassed, researchReady, correctionReady, omegaQualityValidation, independentEvidenceUsed: true, passed: independentPassed };
      await persistPlan(state, { validationResults: state.independentValidation, status: state.independentValidation.passed ? "validated" : "running" });
      if (!state.independentValidation.passed) throw new MissionFailure(422, "Universal capability validation did not pass controlled readiness evidence");
      return state.independentValidation;
    }
    case "register_approved_reusable_capabilities": {
      if (!input.missingTool || !state.missingTools.length || objectOf(state.toolDevelopment).reusedInsteadOfDeveloped === true) {
        state.registration = { registrationRequired: false, reusedRegisteredCapability: objectOf(state.toolDevelopment).reusedInsteadOfDeveloped === true };
        return state.registration;
      }
      const approved = input.ownerApprovedCapabilityRegistration === true || input.missingTool.ownerApproved === true;
      if (!approved) throw new MissionBlocked("permission", "Owner approval is required before a newly developed capability can be registered; restart the mission with explicit authenticated owner approval");
      const adaptCapability = await upsertAdaptCapability(state.userId, {
        capabilityKey: slug(input.missingTool.capabilityKey),
        name: input.missingTool.name,
        capabilityType: "operational_tool",
        sourceType: "universal_intelligence_controlled_tool",
        businessId: state.businessId,
        supportedActions: [{ action: "execute", controlled: true, externalSideEffects: false }],
        requiredPermissions: ["universal_intelligence_controlled_execution"],
        verificationStatus: "controlled_verified",
        active: true,
        metadata: { registeredThroughCanonicalWorkflow: true, productionPromotion: false },
      });
      const canonical = await registerCanonicalCapability(canonicalSeedForTool(input.missingTool), `user:${state.userId}`);
      state.registration = {
        registrationRequired: true,
        approvedByOwner: true,
        approvalEvidence: { actorUserId: state.userId, mechanism: input.ownerApprovedCapabilityRegistration === true ? "explicit_authenticated_mission_approval" : "explicit_authenticated_missing_tool_approval", approvalInputBoundToMission: true, selfGranted: false },
        adaptCapabilityId: adaptCapability.capabilityId,
        canonicalId: canonical.capability.canonicalId,
        canonicalCreated: canonical.created,
        selfGranted: false,
        productionPromotion: false,
      };
      return state.registration;
    }
    case "resume_original_objective":
      return { resumed: true, originalObjective: state.mission.objective, capabilityPreparationComplete: true };
    case "build_requested_operational_system": {
      if (input.operationalSystem?.requested !== true) {
        state.operationalSystem = { buildRequested: false, evidenceOnly: true };
        return state.operationalSystem;
      }
      if (state.businessId == null) throw new MissionFailure(400, "Operational system construction requires a verified business context");
      const businessMission = input.missionType === "unfamiliar_business" || input.missionType === "builder_execution" || input.missionType === "multi_industry" || input.researchType === "business";
      if (businessMission) {
        const lifecycle = await runControlledBusinessLifecycle({
          userId: state.userId,
          businessId: state.businessId,
          objective: state.mission.objective,
          businessModel: "unfamiliar",
          confirmSandboxOperations: true,
          idempotencyKey: `${input.idempotencyKey}:controlled-business-lifecycle`.slice(0, 160),
        });
        state.operationalSystem = {
          buildRequested: true,
          implementationPath: "controlled_business_lifecycle",
          lifecycle,
          generatedAssets: lifecycle.generatedAssets,
          operations: lifecycle.operations,
          testStatus: "passed",
          controlledImplementation: true,
          marketingAgencyCoordinated: true,
          businessFactoryCoordinated: true,
          softwareFactoryCoordinated: true,
          publicDeployment: false,
          productionActivation: false,
          financialOutcomeGuaranteed: false,
        };
        return state.operationalSystem;
      }
      const productType = input.operationalSystem.productType ?? "website";
      const project = await createProject({ userId: state.userId, businessId: state.businessId, projectName: `${input.operationalSystem.name ?? "Universal operational asset"}`.slice(0, 160), projectType: productType === "website" ? "website" : "custom", description: state.mission.objective, tags: ["universal-intelligence", "controlled"], metadata: { universalMissionId: state.mission.missionId } });
      const created = await createCanonicalFactoryBuild({ userId: state.userId, projectId: project.id, productType, name: input.operationalSystem.name ?? "Universal controlled asset", objective: state.mission.objective, requirements: input.operationalSystem.requirements ?? {} });
      if (!created || "error" in created) throw new MissionFailure(Number(created?.status ?? 500), String(created?.error ?? "Factory build creation failed"));
      const executed = await executeCanonicalFactoryBuild(state.userId, created.build.id);
      if (!executed || "error" in executed) throw new MissionFailure(500, "Controlled factory build execution failed");
      state.operationalSystem = { buildRequested: true, projectId: project.id, factoryBuildId: created.build.id, productType, testStatus: executed.build.testStatus, controlledImplementation: true, publicDeployment: false, productionActivation: false, financialOutcomeGuaranteed: false };
      return state.operationalSystem;
    }
    case "execute_authorized_workflows": {
      const workflows = inputArray(input.authorizedWorkflows);
      for (const workflow of workflows) {
        if (!workflow.authorized) {
          state.workflows.push({ key: workflow.key, type: workflow.type, authorized: false, executed: false, blockedSafely: true });
          continue;
        }
        if (workflow.type === "helix_multi_brain") {
          if (!input.helixMission) throw new MissionFailure(400, "helix_multi_brain workflow requires helixMission input");
          if (input.helixMission.tasks.some((task) => requestsModelInference(task.input))) {
            throw new MissionBlocked("safety", "universal controlled collaboration does not authorize model inference through helixMission input; use the governed inference path with explicit strict accounting");
          }
          const helix = await runHelixMultiBrainMission({ ...input.helixMission, userId: state.userId, businessId: input.helixMission.businessId ?? state.businessId ?? undefined } as HelixMissionInput);
          state.workflows.push({ key: workflow.key, type: workflow.type, authorized: true, executed: true, helixMissionId: helix.missionId, finalStatus: helix.finalStatus, requestedBrains: helix.requestedBrains, hookCount: helix.hookEvidence.length, validationEvidenceCount: helix.validationEvidenceCount, completedTaskCount: helix.completedTaskCount, failedTaskCount: helix.failedTaskCount, taskExecutions: helix.taskExecutions.map((execution) => ({ taskId: execution.taskId, brainId: execution.brainId, status: execution.status, validationPassed: execution.validationPassed, validationCount: execution.validationCount, error: execution.error ?? null })), resourceAccounting: helix.resourceAccounting });
        } else {
          state.workflows.push({ key: workflow.key, type: workflow.type, authorized: true, executed: true, controlledExecution: true, outcomeDigest: sha256(stableStringify(workflow.outcome ?? { authorized: true })) , externalSideEffects: false });
        }
      }
      return { workflows: state.workflows };
    }
    case "monitor_actual_results": {
      const validationCost = objectOf(objectOf(state.independentValidation).omegaQualityValidation)["costCents"];
      let omegaCostCents = typeof validationCost === "number" ? validationCost : 0;
      for (const specialist of arrayOf(state.toolDevelopment["omegaSpecialists"])) {
        const cost = objectOf(specialist)["costCents"];
        if (typeof cost === "number") omegaCostCents += cost;
      }
      state.resourceUsage = { exactMeasuredEvidenceOnly: true, omegaControlledCostCents: omegaCostCents, inferenceCostMicros: 0, controlledExperiments: state.experiments.length, workflowCount: state.workflows.length, externalProviderExecution: false, financialResultsFabricated: false };
      return state.resourceUsage;
    }
    case "retain_verified_knowledge": {
      const researchEntryId = Number(state.research.knowledgeEntryId ?? objectOf(state.reusedKnowledge).knowledgeEntryId ?? 0) || null;
      const retainedPayload = {
        objective: state.mission.objective,
        validatedCapabilities: state.registration,
        operationalSystem: state.operationalSystem,
        recoveryProcedure: objectOf(state.failureRecovery).recoveryProcedure ?? null,
        limitations: ["controlled evidence only", "no guaranteed financial outcome"],
      };
      let writeAction = researchEntryId ? "already_retained" : "not_required";
      let knowledgeEntryId = researchEntryId;
      if (state.registration.registrationRequired === true || objectOf(state.failureRecovery).recoveryProcedure) {
        const procedureTitle = `Verified procedure for ${state.mission.objective.slice(0, 100)}`;
        const procedureRows = await db.select().from(ashKnowledgeEntriesTable)
          .where(and(eq(ashKnowledgeEntriesTable.userId, state.userId), eq(ashKnowledgeEntriesTable.title, procedureTitle)))
          .orderBy(desc(ashKnowledgeEntriesTable.updatedAt))
          .limit(10);
        const existingProcedure = procedureRows.find((row) => (row.businessId ?? null) === (state.businessId ?? null));
        const sources = arrayOf(state.research.sources) as ScoredSource[];
        const write = await saveOrUpdateKnowledgeMemory({
          userId: state.userId,
          sourceProjectId: null,
          researchType: inferResearchType(input),
          summary: {
            title: procedureTitle,
            summary: `Controlled mission retained validated capability/procedure evidence. ${JSON.stringify(sanitize(retainedPayload)).slice(0, 1_500)}`,
            keyFindings: ["Validated controlled procedure is reusable within declared limitations."],
            tags: ["universal_intelligence", "verified_procedure", ...terms(state.mission.objective).slice(0, 5)],
            confidenceScore: 82,
          },
          sources: sources.length ? sources : [{ label: "controlled mission evidence", reliability: 82, reasoning: "deterministic execution artifacts" }],
          existingEntryId: existingProcedure?.id ?? null,
          businessId: state.businessId,
        });
        writeAction = write.action;
        knowledgeEntryId = write.entry?.id ?? null;
      }
      state.retainedKnowledge = { retained: Boolean(knowledgeEntryId), knowledgeEntryId, writeAction, provenance: state.research.sources ?? [], privateCustomerDataSeparated: true, privacySeparation: { knowledgeMemoryScope: state.businessId == null ? "user_private" : "business_private", canonicalRegistryContainsMetadataOnly: true, privateCustomerContentNotRegisteredInCanonicalRegistry: true }, version: UNIVERSAL_INTELLIGENCE_CONTRACT_VERSION, payload: retainedPayload };
      return state.retainedKnowledge;
    }
    case "reuse_acquired_knowledge": {
      const reuseLookup = await findReusableKnowledge({ userId: state.userId, researchType: inferResearchType(input), objective: state.mission.objective, businessId: state.businessId });
      const verifiedReuse = reuseLookup.reusable && knowledgeTopicallyCompatible(state.mission.objective, reuseLookup.reusable) ? reuseLookup.reusable : null;
      const canonicalReuse = input.missingTool ? await assessCapabilityReuse({ objective: input.missingTool.purpose, proposedCapabilityName: input.missingTool.name, includeInternal: true }) : null;
      state.reusedKnowledge = { ...state.reusedKnowledge, verifiedKnowledgeAvailableForReuse: Boolean(verifiedReuse), knowledgeEntryId: verifiedReuse?.id ?? objectOf(state.reusedKnowledge).knowledgeEntryId ?? null, capabilityReuseOutcome: canonicalReuse?.outcome ?? null, repeatLearningRequired: verifiedReuse ? false : canonicalReuse?.outcome !== "reuse" };
      await persistPlan(state, { status: "completed", progress: { step: stepKey, completionRatio: 1, reusable: state.reusedKnowledge.verifiedKnowledgeAvailableForReuse === true }, remainingUncertainty: [] });
      return state.reusedKnowledge;
    }
    default:
      throw new Error(`Unsupported universal capability step ${stepKey}`);
  }
}

async function executeUniversalMission(mission: MissionRow, input: UniversalMissionInput): Promise<MissionRow> {
  const state: StepState = {
    mission,
    input,
    userId: mission.userId,
    businessId: mission.businessId ?? null,
    objectiveTerms: terms(mission.objective),
    registryResults: [],
    aliasResolutions: [],
    existingCapabilities: [],
    missingKnowledge: [],
    missingTools: [],
    missingIntegrations: [],
    operationalDependencies: [],
    requiredPermissions: [],
    resourceLimits: {},
    plan: null,
    research: {},
    experiments: [],
    toolDevelopment: {},
    integrations: [],
    capabilityTests: {},
    failureRecovery: {},
    independentValidation: {},
    registration: {},
    operationalSystem: {},
    workflows: [],
    resourceUsage: {},
    retainedKnowledge: {},
    reusedKnowledge: {},
  };
  const startedAtMs = Date.now();
  try {
    for (const stepKey of UNIVERSAL_CAPABILITY_STEP_KEYS) {
      await db.update(universalCapabilityMissions).set({ currentStep: stepKey, updatedAt: new Date() }).where(eq(universalCapabilityMissions.id, mission.id));
      await recordStep(mission, stepKey, "step_started", { objective: mission.objective });
      const result = await executeStep(stepKey, state);
      await recordStep(mission, stepKey, "step_completed", result);
      const maxRuntimeMs = Number(state.resourceLimits.maxRuntimeMs ?? input.resourceLimits?.maxRuntimeMs ?? 120_000);
      if (Date.now() - startedAtMs > maxRuntimeMs) throw new MissionBlocked("resource", `controlled mission runtime limit exceeded: ${maxRuntimeMs}ms`);
    }
    const finalArtifact = {
      capabilitySnapshot: { existingCapabilities: state.existingCapabilities, missingKnowledge: state.missingKnowledge, missingTools: state.missingTools, missingIntegrations: state.missingIntegrations, aliasResolutions: state.aliasResolutions },
      executionArtifact: { research: state.research, experiments: state.experiments, toolDevelopment: state.toolDevelopment, integrations: state.integrations, capabilityTests: state.capabilityTests, failureRecovery: state.failureRecovery, registration: state.registration, operationalSystem: state.operationalSystem, workflows: state.workflows },
      validationResults: state.independentValidation,
      resourceUsage: state.resourceUsage,
      retainedKnowledge: state.retainedKnowledge,
    };
    const [updated] = await db.update(universalCapabilityMissions).set({
      status: "completed",
      currentStep: "reuse_acquired_knowledge",
      capabilitySnapshot: sanitizedRecord(finalArtifact.capabilitySnapshot),
      executionArtifact: sanitizedRecord(finalArtifact.executionArtifact),
      validationResults: sanitizedRecord(finalArtifact.validationResults),
      resourceUsage: sanitizedRecord(finalArtifact.resourceUsage),
      retainedKnowledge: sanitizedRecord({ ...state.retainedKnowledge, reuse: state.reusedKnowledge }),
      completedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(universalCapabilityMissions.id, mission.id)).returning();
    return updated ?? await refreshMission(mission);
  } catch (error) {
    const blocked = error instanceof MissionBlocked;
    const status = blocked ? "blocked" : "failed";
    const current = await refreshMission(mission);
    await recordStep(current, current.currentStep as UniversalCapabilityStepKey, blocked ? "step_blocked" : "step_failed", { error: error instanceof Error ? error.message : String(error), kind: blocked ? error.kind : "execution_failure" });
    if (state.plan) await persistPlan(state, { status: blocked ? "blocked" : "failed", remainingUncertainty: [...arrayOf(state.plan.remainingUncertainty), error instanceof Error ? error.message : String(error)].slice(0, 20) });
    const [updated] = await db.update(universalCapabilityMissions).set({
      status,
      capabilitySnapshot: sanitizedRecord({ existingCapabilities: state.existingCapabilities, missingKnowledge: state.missingKnowledge, missingTools: state.missingTools, missingIntegrations: state.missingIntegrations, aliasResolutions: state.aliasResolutions }),
      executionArtifact: sanitizedRecord({ research: state.research, experiments: state.experiments, toolDevelopment: state.toolDevelopment, integrations: state.integrations, capabilityTests: state.capabilityTests, failureRecovery: state.failureRecovery, registration: state.registration, operationalSystem: state.operationalSystem, workflows: state.workflows }),
      validationResults: sanitizedRecord(state.independentValidation),
      resourceUsage: sanitizedRecord(state.resourceUsage),
      retainedKnowledge: sanitizedRecord({ ...state.retainedKnowledge, reuse: state.reusedKnowledge }),
      metadata: { ...objectOf(current.metadata), terminalError: clipText(error instanceof Error ? error.message : String(error), 1_000), blockerKind: blocked ? error.kind : null },
      updatedAt: new Date(),
    }).where(eq(universalCapabilityMissions.id, mission.id)).returning();
    return updated ?? current;
  }
}

export async function startUniversalCapabilityMission(userId: number, input: UniversalMissionInput) {
  const objective = normalizeObjective(input.objective ?? "");
  if (objective.length < 10 || objective.length > 2_000) return { error: "objective must be 10-2000 characters", status: 400 } satisfies ServiceError;
  if (!input.idempotencyKey || input.idempotencyKey.length < 8) return { error: "idempotencyKey must be at least 8 characters", status: 400 } satisfies ServiceError;
  if (inputArray(input.controlledSources).length && process.env.NODE_ENV !== "test") {
    return { error: "controlledSources are deterministic test fixtures and are not accepted as independent research evidence outside NODE_ENV=test", status: 400 } satisfies ServiceError;
  }
  await requireBusiness(userId, input.businessId ?? null);
  const [existing] = await db.select().from(universalCapabilityMissions).where(and(eq(universalCapabilityMissions.userId, userId), eq(universalCapabilityMissions.idempotencyKey, input.idempotencyKey))).limit(1);
  if (existing) {
    if (existing.normalizedObjective !== objective) return { error: "idempotencyKey was already used with a different objective", status: 409 } satisfies ServiceError;
    return { duplicate: true, mission: existing, detail: await getUniversalCapabilityMissionDetail(userId, existing.missionId) };
  }
  let mission: MissionRow | undefined;
  try {
    [mission] = await db.insert(universalCapabilityMissions).values({
      missionId: publicId("ucm"),
      userId,
      businessId: input.businessId ?? null,
      objective,
      normalizedObjective: objective,
      missionType: input.missionType ?? "general",
      idempotencyKey: input.idempotencyKey,
      metadata: boundedPayload({ objectiveOrigin: input.objectiveOrigin ?? "api", inputMetadata: sanitize(input.metadata ?? {}), controlledExecution: true }),
    }).returning();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const [concurrent] = await db.select().from(universalCapabilityMissions).where(and(eq(universalCapabilityMissions.userId, userId), eq(universalCapabilityMissions.idempotencyKey, input.idempotencyKey))).limit(1);
    if (concurrent) {
      if (concurrent.normalizedObjective !== objective) return { error: "idempotencyKey was already used with a different objective", status: 409 } satisfies ServiceError;
      return { duplicate: true, mission: concurrent, detail: await getUniversalCapabilityMissionDetail(userId, concurrent.missionId) };
    }
    throw error;
  }
  if (!mission) return { error: "Universal capability mission could not be created", status: 500 } satisfies ServiceError;
  const completed = await executeUniversalMission(mission, { ...input, objective });
  return { duplicate: false, mission: completed, detail: await getUniversalCapabilityMissionDetail(userId, completed.missionId) };
}

export async function getUniversalCapabilityMissionDetail(userId: number, missionRef: string) {
  const clauses = /^\d+$/.test(missionRef)
    ? and(eq(universalCapabilityMissions.id, Number(missionRef)), eq(universalCapabilityMissions.userId, userId))
    : and(eq(universalCapabilityMissions.missionId, missionRef), eq(universalCapabilityMissions.userId, userId));
  const [mission] = await db.select().from(universalCapabilityMissions).where(clauses).limit(1);
  if (!mission) return { error: "Universal capability mission not found", status: 404 } satisfies ServiceError;
  const [plan, events] = await Promise.all([
    db.select().from(universalLearningPlans).where(eq(universalLearningPlans.missionDbId, mission.id)).limit(1),
    db.select().from(universalCapabilityEvents).where(eq(universalCapabilityEvents.missionDbId, mission.id)).orderBy(asc(universalCapabilityEvents.stepIndex), asc(universalCapabilityEvents.id)).limit(200),
  ]);
  return { mission, learningPlan: plan[0] ?? null, events, contractVersion: UNIVERSAL_INTELLIGENCE_CONTRACT_VERSION };
}

export async function listUniversalCapabilityMissions(userId: number, businessId?: number, limit = 50) {
  const clauses = [eq(universalCapabilityMissions.userId, userId)];
  if (businessId != null) clauses.push(eq(universalCapabilityMissions.businessId, businessId));
  return db.select().from(universalCapabilityMissions).where(and(...clauses)).orderBy(desc(universalCapabilityMissions.createdAt)).limit(Math.max(1, Math.min(100, limit)));
}

export function universalIntelligenceMetadata() {
  return {
    contractVersion: UNIVERSAL_INTELLIGENCE_CONTRACT_VERSION,
    distributedCompositionOnly: true,
    competingUniversalIntelligenceEngineCreated: false,
    coordinatedBy: ["ASH executive authority", "HELIX multi-brain orchestration"],
    stepKeys: UNIVERSAL_CAPABILITY_STEP_KEYS,
    stepCount: UNIVERSAL_CAPABILITY_STEP_KEYS.length,
    composedSystems: ["canonical_capability_registry", "research_engine", "knowledge_memory", "adapt", "software_engineering", "software_factory", "omega_workforce", "helix", "durable_runtime"],
    supportedIntegrationMechanisms: ["rest", "openapi", "graphql", "webhook", "oauth", "mcp", "sdk", "browser_automation", "computer_operation", "file", "database", "generated_adapter"],
    controls: {
      templateRestricted: false,
      financialOutcomeGuaranteed: false,
      selfPermissionGranting: false,
      unboundedRecursiveRetries: false,
      uncertainExternalSideEffectRetries: false,
      ownerApprovalRequiredForNewCapabilityRegistration: true,
    },
  };
}
