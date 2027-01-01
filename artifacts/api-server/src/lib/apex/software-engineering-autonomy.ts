// ASCENSION Phase 15 autonomous software engineering orchestration. This layer
// supplies requirement decomposition, centralized-inference patch generation and
// iterative debugging while preserving the existing governed software-engineering
// workspace as the only execution, shell, file-write, preview and Git authority.
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, engineeringArtifacts, engineeringWorkspaces } from "@workspace/db";
import { completeStructured } from "../openrouter";
import { runWithInferenceBudget } from "../cognitive-foundation/inference-budget";
import {
  archiveEngineeringWorkspace,
  createEngineeringWorkspace,
  executeEngineeringOperation,
  listEngineeringWorkspaceFiles,
  readEngineeringWorkspaceFile,
  recordEngineeringArtifact,
  type EngineeringOperationType,
} from "../software-engineering";

export const APEX_AUTONOMOUS_SOFTWARE_CONTRACT_VERSION = "ascension.apex-autonomous-software.v1";

const positiveId = z.number().int().positive();
const idempotencyKeySchema = z.string().trim().min(8).max(200).regex(/^[A-Za-z0-9:_-]+$/);
const seedFileSchema = z.object({
  path: z.string().trim().min(1).max(300),
  content: z.string().max(200_000),
}).strict();

export const autonomousSoftwareEngineeringInputBaseSchema = z.object({
  businessId: positiveId.optional(),
  projectId: positiveId.optional(),
  factoryBuildId: positiveId.optional(),
  repositoryUrl: z.string().trim().url().max(2048).optional(),
  workspaceName: z.string().trim().min(3).max(160),
  objective: z.string().trim().min(10).max(2_000),
  initialFiles: z.array(seedFileSchema).min(1).max(30).optional(),
  networkPolicy: z.enum(["isolated", "package-registry", "public-git"]).optional(),
  browserExpectText: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
  previewCommand: z.string().trim().min(1).max(240).optional(),
  maxDebugIterations: z.number().int().min(1).max(3).default(2),
  maxInferenceCostMicros: z.number().int().positive().max(20_000_000).optional(),
  idempotencyKey: idempotencyKeySchema,
}).strict();

export const autonomousSoftwareEngineeringInputSchema = autonomousSoftwareEngineeringInputBaseSchema.refine((value) => Boolean(value.repositoryUrl || value.factoryBuildId || value.initialFiles?.length), {
  message: "A repository URL, factory build or controlled initial file set is required for repository intake",
});

export type AutonomousSoftwareEngineeringInput = z.infer<typeof autonomousSoftwareEngineeringInputSchema>;

const generatedReplacementSchema = z.object({
  find: z.string().min(1).max(20_000),
  replace: z.string().max(120_000),
  reason: z.string().trim().max(500).optional(),
}).strict();

const generatedFileSchema = z.object({
  path: z.string().trim().min(1).max(300),
  content: z.string().max(120_000).optional(),
  replacements: z.array(generatedReplacementSchema).max(12).optional(),
  reason: z.string().trim().max(500).optional(),
}).strict();

const generatedPatchSchema = z.object({
  summary: z.string().trim().min(5).max(1_000),
  assumptions: z.array(z.string().trim().max(500)).max(10).default([]),
  files: z.array(generatedFileSchema).min(1).max(12),
  validationFocus: z.array(z.string().trim().max(500)).max(10).default([]),
  riskNotes: z.array(z.string().trim().max(500)).max(10).default([]),
}).strict();

type GeneratedPatch = z.infer<typeof generatedPatchSchema>;
type OperationOutput = Record<string, unknown>;
type InferenceReceipt = { stage: string; model: string; requestId: string | null; patchSummary: string; fileCount: number };

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function fail(stage: string, message: string): never {
  throw new Error(`APEX autonomous software engineering ${stage} failed: ${message}`);
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 2_000) : String(error).slice(0, 2_000);
}

function normalizeGeneratedPatch(patch: GeneratedPatch): GeneratedPatch {
  for (const file of patch.files) {
    const normalized = file.path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized || normalized.includes("..") || normalized.startsWith(".git/") || normalized === ".git") fail("patch validation", `unsafe generated path ${file.path}`);
    if (/(^|\/)(?:\.env|\.env\..*|id_rsa|id_ed25519|credentials?|secrets?)(?:$|\.)/i.test(normalized)) fail("patch validation", `generated patch targets a sensitive path ${normalized}`);
    if (/(^|\/)package(?:-lock)?\.json$/.test(normalized) || /(?:^|\/)pnpm-lock\.yaml$/.test(normalized)) {
      fail("patch validation", "dependency manifests and lockfiles are not autonomously mutable in this controlled phase; dependency analysis remains evidence-only");
    }
    if (!file.content && !file.replacements?.length) fail("patch validation", `generated file ${normalized} has neither full content nor replacements`);
    const introducedText = [file.content ?? "", ...(file.replacements ?? []).map((replacement) => replacement.replace)].join("\n");
    if (/(?:node:)?child_process|\bprocess\.env\b|\beval\s*\(|\bnew\s+Function\b/.test(introducedText)) {
      fail("patch validation", `generated file ${normalized} introduces disallowed process, environment or dynamic-code access`);
    }
    file.path = normalized;
  }
  return patch;
}

function generatedTestFileCount(files: Array<{ path: string }>): number {
  return files.filter((file) => /(?:^|\/)(?:tests?|__tests__)\//.test(file.path) || /\.test\.(?:mjs|cjs|js|ts|tsx|jsx)$/.test(file.path)).length;
}

async function existingFinalArtifact(workspaceId: number): Promise<Record<string, unknown> | null> {
  const [artifact] = await db.select().from(engineeringArtifacts)
    .where(and(eq(engineeringArtifacts.workspaceId, workspaceId), eq(engineeringArtifacts.artifactType, "autonomous_software_task")))
    .orderBy(desc(engineeringArtifacts.createdAt))
    .limit(1);
  return artifact ? objectOf(artifact.content) : null;
}

async function workspaceContext(userId: number, workspaceId: number, objective: string): Promise<{ files: Array<Record<string, unknown>>; truncated: boolean; promptContext: string }> {
  const listing = await listEngineeringWorkspaceFiles(userId, workspaceId);
  if (!listing) fail("workspace inspection", "workspace file inventory unavailable");
  const terms = objective.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length >= 4).slice(0, 8);
  const priority = (file: { path: string }) => {
    let score = 0;
    if (file.path === "package.json") score += 8;
    if (/^(?:src\/)?(?:index|main|server|app)\.(?:mjs|cjs|js|ts|tsx|jsx)$/.test(file.path)) score += 7;
    if (/\.test\.(?:mjs|cjs|js|ts|tsx|jsx)$/.test(file.path)) score += 6;
    if (/\.(?:html|css|md)$/.test(file.path)) score += 3;
    if (terms.some((term) => file.path.toLowerCase().includes(term))) score += 4;
    return score;
  };
  const selected = [...listing.files].sort((a, b) => priority(b) - priority(a) || a.path.localeCompare(b.path)).slice(0, 12);
  const files: Array<Record<string, unknown>> = [];
  let totalChars = 0;
  for (const file of selected) {
    if (totalChars >= 120_000) break;
    const read = await readEngineeringWorkspaceFile(userId, workspaceId, file.path);
    if (!read || "error" in read) continue;
    const remaining = Math.max(0, 120_000 - totalChars);
    const content = read.content.slice(0, Math.min(12_000, remaining));
    totalChars += content.length;
    files.push({ path: read.path, sha256: read.sha256, size: read.size, content, truncated: read.content.length > content.length });
  }
  const promptContext = files.map((file) => `--- ${String(file.path)} sha256=${String(file.sha256)} ---\n${String(file.content)}`).join("\n\n");
  return { files, truncated: listing.truncated || listing.files.length > selected.length, promptContext };
}

async function inferPatch(input: {
  userId: number;
  tenantId: number;
  businessId?: number;
  projectId?: number;
  workspaceId: number;
  objective: string;
  stage: "feature_implementation" | "baseline_repair" | "test_repair" | "browser_repair";
  inspection: OperationOutput;
  failure?: OperationOutput | null;
  maxCostMicros: number;
  signal?: AbortSignal;
}): Promise<{ patch: GeneratedPatch; receipt: InferenceReceipt }> {
  const context = await workspaceContext(input.userId, input.workspaceId, input.objective);
  const failureText = input.failure ? JSON.stringify({
    command: input.failure.command,
    exitCode: input.failure.exitCode,
    stdout: String(input.failure.stdout ?? "").slice(-8_000),
    stderr: String(input.failure.stderr ?? "").slice(-8_000),
    error: input.failure.error,
    missingExpectations: input.failure.missingExpectations,
    textPreview: input.failure.textPreview,
  }, null, 2) : "none";
  const stageInstruction = input.stage === "feature_implementation"
    ? "Implement the requested feature with the smallest coherent source and test changes. Add or update executable regression tests when the project has a test harness."
    : input.stage === "baseline_repair"
      ? "Diagnose and repair the existing injected/baseline defect without implementing unrelated feature work."
      : "Diagnose the failed verification and apply the smallest corrective patch. Preserve implemented functionality.";
  const inference = await completeStructured({
    capability: "code_generation",
    routingProfile: "software_engineering",
    schemaName: "ascension.apex_software_patch.v1",
    schema: generatedPatchSchema,
    prompt: [
      `You are APEX, the autonomous software-engineering brain inside a controlled owner-scoped workspace.`,
      stageInstruction,
      `Objective: ${input.objective}`,
      `Workspace architecture evidence: ${JSON.stringify(input.inspection).slice(0, 12_000)}`,
      `Failure evidence: ${failureText}`,
      "Rules: return only schema-valid structured output; modify actual workspace source/test files; keep changes minimal; do not modify dependency manifests or lockfiles; never create or read secrets; never claim deployment, external PR creation or production access; prefer full-file content for small files and exact replacements for focused edits.",
      "Relevant workspace files follow:",
      context.promptContext || "(no readable source files collected)",
    ].join("\n\n"),
    userId: input.userId,
    tenantId: input.tenantId,
    businessId: input.businessId,
    projectId: input.projectId,
    brainId: "software-engineering-brain",
    requestId: `apex-software-${input.workspaceId}-${input.stage}-${randomUUID()}`,
    maxCostMicros: input.maxCostMicros,
    maxTokens: 8_000,
    signal: input.signal,
  });
  const patch = normalizeGeneratedPatch(inference.value);
  return {
    patch,
    receipt: {
      stage: input.stage,
      model: inference.model,
      requestId: inference.requestId ?? null,
      patchSummary: patch.summary,
      fileCount: patch.files.length,
    },
  };
}

function hasPackageScript(packageJsonContent: string | null, scriptName: string): boolean {
  if (!packageJsonContent) return false;
  try {
    const scripts = objectOf(JSON.parse(packageJsonContent).scripts);
    return typeof scripts[scriptName] === "string" && Boolean(String(scripts[scriptName]).trim());
  } catch {
    return false;
  }
}

async function executeAutonomousSoftwareEngineeringInner(
  userId: number,
  rawInput: unknown,
  control: { authorityMaxCostMicros?: number; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  const input = autonomousSoftwareEngineeringInputSchema.parse(rawInput);
  const networkPolicy = input.networkPolicy ?? (input.repositoryUrl ? "public-git" : "isolated");
  const requestFingerprint = sha256(stableStringify({
    businessId: input.businessId ?? null,
    projectId: input.projectId ?? null,
    factoryBuildId: input.factoryBuildId ?? null,
    repositoryUrl: input.repositoryUrl ?? null,
    objective: input.objective,
    initialFiles: input.initialFiles ?? null,
    networkPolicy,
    browserExpectText: input.browserExpectText ?? [],
    previewCommand: input.previewCommand ?? null,
  }));
  const branchName = `ash/apex-${sha256(`${userId}:${input.idempotencyKey}`).slice(0, 20)}`;
  const [existingWorkspace] = await db.select().from(engineeringWorkspaces).where(and(
    eq(engineeringWorkspaces.userId, userId),
    eq(engineeringWorkspaces.branchName, branchName),
  )).limit(1);
  let workspace = existingWorkspace;
  if (!workspace) {
    const created = await createEngineeringWorkspace({
      userId,
      businessId: input.businessId,
      projectId: input.projectId,
      factoryBuildId: input.factoryBuildId,
      repositoryUrl: input.repositoryUrl,
      name: input.workspaceName,
      branchName,
      networkPolicy,
    });
    if ("error" in created) fail("workspace establishment", String(created.error ?? "workspace creation failed"));
    workspace = created.workspace;
  }
  if (!workspace) fail("workspace establishment", "workspace was not returned");

  const metadata = objectOf(workspace.metadata);
  const existingMeta = objectOf(metadata.autonomousSoftwareTask);
  if (existingMeta.requestFingerprint && existingMeta.requestFingerprint !== requestFingerprint) {
    fail("idempotency", "idempotency key was already used for a different autonomous software request");
  }
  if (!existingMeta.requestFingerprint) {
    await db.update(engineeringWorkspaces).set({
      metadata: { ...metadata, autonomousSoftwareTask: { requestFingerprint, objectiveHash: sha256(input.objective), contractVersion: APEX_AUTONOMOUS_SOFTWARE_CONTRACT_VERSION } },
      updatedAt: new Date(),
    }).where(eq(engineeringWorkspaces.id, workspace.id));
  }

  const duplicateOutput = await existingFinalArtifact(workspace.id);
  if (duplicateOutput) return { ...duplicateOutput, duplicate: true };

  const operations: string[] = [];
  const inferenceReceipts: InferenceReceipt[] = [];
  const changedFiles: Array<Record<string, unknown>> = [];
  let repairIterations = 0;
  let baselineRepairUsed = false;
  const inferenceCostMicros = Math.min(input.maxInferenceCostMicros ?? 1_000_000, control.authorityMaxCostMicros ?? input.maxInferenceCostMicros ?? 1_000_000);

  const runOperation = async (operationType: EngineeringOperationType, operationInput: Record<string, unknown>, label: string): Promise<OperationOutput> => {
    const result = await executeEngineeringOperation(userId, workspace.id, operationType, operationInput, `${input.idempotencyKey}:${label}`, { signal: control.signal });
    if ("error" in result) fail(operationType, String(result.error ?? "operation rejected"));
    const operation = result.operation;
    operations.push(operationType);
    if (!operation) fail(operationType, "operation row missing");
    if (operation.status !== "succeeded") fail(operationType, operation.error ?? safeError(objectOf(operation.output).error ?? "operation failed"));
    return objectOf(operation.output);
  };

  try {
    if (input.initialFiles?.length) {
      const baseline = await runOperation("apply_changes", { files: input.initialFiles }, "baseline-intake");
      const baselineFiles = Array.isArray(baseline.changedFiles) ? baseline.changedFiles as Array<Record<string, unknown>> : [];
      if (!baselineFiles.length) fail("repository intake", "initial file materialization did not change any files");
      const baselineCommit = await runOperation("git_commit", { message: "Import controlled existing application baseline" }, "baseline-commit");
      if (baselineCommit.committed !== true) fail("repository intake", "baseline commit was not created");
    }

    const inspection = await runOperation("inspect_workspace", {}, "inspect");
    const dependencies = await runOperation("analyze_dependencies", {}, "dependencies");
    await runOperation("plan_implementation", { objective: input.objective }, "plan");
    await runOperation("git_branch", { branchName }, "branch");

    const runTests = async (label: string) => runOperation("run_tests", {}, label);
    let tests = await runTests("baseline-tests");
    const initiallyPassed = tests.passed === true;

    const applyInferredPatch = async (stage: "feature_implementation" | "baseline_repair" | "test_repair" | "browser_repair", failure: OperationOutput | null, label: string) => {
      if (inferenceReceipts.length >= 4) fail("inference budget", "autonomous software engineering reached the four-request bounded inference budget");
      const inferred = await inferPatch({
        userId,
        tenantId: userId,
        businessId: input.businessId,
        projectId: input.projectId,
        workspaceId: workspace.id,
        objective: input.objective,
        stage,
        inspection,
        failure,
        maxCostMicros: inferenceCostMicros,
        signal: control.signal,
      });
      inferenceReceipts.push(inferred.receipt);
      const applied = await runOperation("apply_changes", { files: inferred.patch.files, rationale: inferred.patch.summary }, label);
      const appliedFiles = Array.isArray(applied.changedFiles) ? applied.changedFiles as Array<Record<string, unknown>> : [];
      changedFiles.push(...appliedFiles);
      return { inferred, applied, appliedFiles };
    };

    if (!initiallyPassed) {
      baselineRepairUsed = true;
      let repaired = false;
      for (let iteration = 1; iteration <= input.maxDebugIterations && !repaired; iteration += 1) {
        repairIterations += 1;
        await runOperation("debug_failure", {}, `baseline-debug-${iteration}`);
        await applyInferredPatch("baseline_repair", tests, `baseline-repair-${iteration}`);
        tests = await runTests(`baseline-retest-${iteration}`);
        repaired = tests.passed === true;
      }
      if (!repaired) fail("debugging", `baseline tests remained failing after ${input.maxDebugIterations} inference-guided repair iterations`);
    }

    const featurePatch = await applyInferredPatch("feature_implementation", null, "feature-patch");
    tests = await runTests("post-feature-tests");
    let featureTestsPassed = tests.passed === true;
    for (let iteration = 1; iteration <= input.maxDebugIterations && !featureTestsPassed; iteration += 1) {
      repairIterations += 1;
      await runOperation("debug_failure", {}, `feature-debug-${iteration}`);
      await applyInferredPatch("test_repair", tests, `test-repair-${iteration}`);
      tests = await runTests(`feature-retest-${iteration}`);
      featureTestsPassed = tests.passed === true;
    }
    if (!featureTestsPassed) fail("test verification", "post-feature tests did not pass after bounded autonomous debugging");

    const packageJson = await readEngineeringWorkspaceFile(userId, workspace.id, "package.json");
    const packageContent = packageJson && !("error" in packageJson) ? packageJson.content : null;
    const typecheckApplicable = hasPackageScript(packageContent, "typecheck");
    const buildApplicable = hasPackageScript(packageContent, "build");
    let typecheckPassed: boolean | null = null;
    let buildPassed: boolean | null = null;
    if (typecheckApplicable) {
      const typecheck = await runOperation("run_typecheck", {}, "typecheck");
      typecheckPassed = typecheck.passed === true;
      if (!typecheckPassed) fail("type checking", `typecheck script executed but did not pass: stdout=${String(typecheck.stdout ?? "").slice(-800)} stderr=${String(typecheck.stderr ?? "").slice(-800)}`);
    }
    if (buildApplicable) {
      const build = await runOperation("run_build", {}, "build");
      buildPassed = build.passed === true;
      if (!buildPassed) fail("build verification", `build script executed but did not pass: stdout=${String(build.stdout ?? "").slice(-800)} stderr=${String(build.stderr ?? "").slice(-800)}`);
    }

    const preview = await runOperation("start_preview", input.previewCommand ? { command: input.previewCommand } : {}, "preview-start");
    if (!preview.targetRef || preview.active !== true) fail("preview", `loopback preview did not start: ${JSON.stringify(preview).slice(0, 800)}`);
    const browser = await runOperation("browser_test", { url: preview.targetRef, expectText: input.browserExpectText ?? [] }, "browser-validation");
    if (browser.browserValidated !== true || browser.expectationMet !== true) {
      await runOperation("stop_preview", {}, "preview-stop-after-browser-failure").catch(() => ({}));
      fail("browser verification", `browser validation did not satisfy expected visible evidence: ${JSON.stringify(browser.missingExpectations ?? [])}`);
    }
    await runOperation("stop_preview", {}, "preview-stop");

    const review = await runOperation("review_code", {}, "review");
    const security = await runOperation("security_scan", {}, "security");
    if (security.passed !== true) fail("security review", "high or critical generated-workspace findings remain");
    await runOperation("performance_review", {}, "performance");
    const commit = await runOperation("git_commit", { message: `APEX autonomous change: ${input.objective.slice(0, 120)}` }, "final-commit");
    const pullRequest = await runOperation("prepare_pull_request", { title: `APEX: ${input.objective.slice(0, 120)}` }, "pull-request-package");
    const deployment = await runOperation("prepare_deployment", {}, "deployment-preparation");
    if (deployment.deployable !== true) fail("deployment preparation", "final deployment preparation did not reproduce passing tests");
    if (input.factoryBuildId) await runOperation("sync_factory_revision", {}, "factory-sync");
    await runOperation("produce_documentation", {
      summary: `Autonomous software objective completed: ${input.objective}`,
      evidence: { inferenceReceipts, changedFiles, operations },
    }, "documentation");

    const output: Record<string, unknown> = {
      contractVersion: APEX_AUTONOMOUS_SOFTWARE_CONTRACT_VERSION,
      duplicate: false,
      workspaceId: workspace.id,
      workspaceKey: workspace.workspaceKey,
      branchName,
      objective: input.objective,
      repositoryIntake: input.repositoryUrl ? "public_repository" : input.factoryBuildId ? "factory_build" : "controlled_initial_files",
      existingApplicationIngested: true,
      autonomousPlanningUsed: true,
      centralizedGatewayUsed: true,
      inferenceRequestCount: inferenceReceipts.length,
      inferenceReceipts,
      inferenceModels: [...new Set(inferenceReceipts.map((receipt) => receipt.model))],
      changedFiles,
      generatedTestFileCount: generatedTestFileCount(featurePatch.appliedFiles.map((file) => ({ path: String(file.path ?? "") }))),
      operations,
      dependencies,
      initialTestsPassed: initiallyPassed,
      baselineFailureDiagnosed: baselineRepairUsed,
      faultDiagnosed: baselineRepairUsed || repairIterations > 0,
      repairIterations,
      finalTestsPassed: tests.passed === true,
      typecheckApplicable,
      typecheckPassed,
      buildApplicable,
      buildPassed,
      previewStarted: true,
      browserValidated: browser.browserValidated === true,
      browserExpectationMet: browser.expectationMet === true,
      browserTextDigest: browser.textDigest ?? null,
      screenshotDigest: browser.screenshotDigest ?? null,
      reviewCompleted: Boolean(review.review),
      securityScanPassed: security.passed === true,
      commitSha: typeof commit.commitSha === "string" ? commit.commitSha : null,
      pullRequestPrepared: pullRequest.externalPullRequestCreated === false,
      externalPullRequestCreated: false,
      deploymentPrepared: deployment.deployable === true,
      productionDeployment: false,
      unrestrictedShellAccess: false,
      hostCredentialsExposed: false,
      dependencyManifestAutonomouslyMutated: false,
      recoveryCheckpoint: {
        workspaceId: workspace.id,
        workspaceKey: workspace.workspaceKey,
        branchName,
        finalCommitSha: typeof commit.commitSha === "string" ? commit.commitSha : null,
        artifactType: "autonomous_software_task",
        instructions: "Reopen the engineering workspace detail or inspect the immutable operations/artifacts rows; the scoped workspace files and local Git branch retain the recovery checkpoint.",
      },
      completedAt: new Date().toISOString(),
    };

    await recordEngineeringArtifact({
      workspaceId: workspace.id,
      userId,
      artifactType: "autonomous_software_task",
      name: "APEX autonomous software task",
      content: output,
    });
    await archiveEngineeringWorkspace(userId, workspace.id);
    return { ...output, archived: true };
  } catch (error) {
    await archiveEngineeringWorkspace(userId, workspace.id).catch(() => null);
    throw error;
  }
}

export async function executeAutonomousSoftwareEngineering(
  userId: number,
  rawInput: unknown,
  control: { authorityMaxCostMicros?: number; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  const parsed = autonomousSoftwareEngineeringInputSchema.parse(rawInput);
  const costLimitMicros = Math.min(parsed.maxInferenceCostMicros ?? 1_000_000, control.authorityMaxCostMicros ?? parsed.maxInferenceCostMicros ?? 1_000_000);
  return runWithInferenceBudget(4, costLimitMicros, () => executeAutonomousSoftwareEngineeringInner(userId, parsed, control));
}

export function autonomousSoftwareMetadata() {
  return {
    contractVersion: APEX_AUTONOMOUS_SOFTWARE_CONTRACT_VERSION,
    executionBoundary: "centralized OpenRouter inference plans patches; existing software-engineering workspaces remain the only file/terminal/preview/Git execution authority",
    restrictions: [
      "no unrestricted production shell access",
      "no host credential exposure to generated code",
      "no autonomous dependency manifest mutation in this phase",
      "no external pull request creation or production deployment",
      "bounded inference-guided debugging iterations",
    ],
  };
}
