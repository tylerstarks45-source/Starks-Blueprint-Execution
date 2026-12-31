import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/openrouter")>();
  return { ...actual, completeStructured: vi.fn() };
});

import { existsSync } from "node:fs";
import { businessesTable, db, usersTable } from "@workspace/db";
import { completeStructured as _completeStructured } from "../lib/openrouter";
import { getExecutablePath } from "../lib/browser/crawler";
import { readEngineeringWorkspaceFile } from "../lib/software-engineering";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import {
  softwareEngineeringBrainImplementation,
  type SoftwareEngineeringInput,
  type SoftwareEngineeringOutput,
} from "../lib/cognitive-foundation/engineering-brain-implementations";

const mockCompleteStructured = vi.mocked(_completeStructured);

function outputAs<T>(value: unknown): T {
  return value as T;
}

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase15-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function makeBusiness(ownerId: number, prefix: string): Promise<number> {
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: `Phase 15 ${prefix} ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled software services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

async function invokeSoftwareBrain(input: SoftwareEngineeringInput, userId: number) {
  const implementation = softwareEngineeringBrainImplementation();
  return invokeBrain(implementation, input, {
    task: {
      taskId: randomUUID(),
      tenantId: userId,
      userId,
      assignedBrainId: implementation.definition.name,
      taskClassification: "autonomous-software-engineering",
      objective: "ASCENSION Phase 15 autonomous software acceptance",
      authority: {
        permissions: [`brain:${implementation.definition.name}`],
        approvalIds: [],
        maxCostMicros: 2_000_000,
        externalSideEffectsAllowed: false,
        destructiveActionsAllowed: false,
        financialActionsAllowed: false,
        productionActionsAllowed: false,
      },
    },
    trustedUserId: userId,
    trustedTenantId: userId,
  });
}

const packageJson = JSON.stringify({
  type: "module",
  scripts: {
    test: "node --test tests/app.test.mjs",
    typecheck: "node --check src/app.js",
    build: "node scripts/build.mjs",
  },
}, null, 2);

const buggyApp = `export function statusMessage() {
  return "System degraded";
}

export function renderStatus() {
  const target = document.querySelector("#status");
  if (target) target.textContent = statusMessage();
}

if (typeof document !== "undefined") renderStatus();
`;

const repairedApp = `export function statusMessage() {
  return "System online";
}

export function renderStatus() {
  const target = document.querySelector("#status");
  if (target) target.textContent = statusMessage();
}

if (typeof document !== "undefined") renderStatus();
`;

const featureApp = `export function statusMessage() {
  return "System online";
}

export function launchReadinessMessage() {
  return "Autonomous revenue operations ready";
}

export function renderStatus() {
  const status = document.querySelector("#status");
  if (status) status.textContent = statusMessage();
  const readiness = document.querySelector("#readiness");
  if (readiness) readiness.textContent = launchReadinessMessage();
}

if (typeof document !== "undefined") renderStatus();
`;

const baselineTest = `import assert from "node:assert/strict";
import test from "node:test";
import { statusMessage } from "../src/app.js";

test("existing application status is online", () => {
  assert.equal(statusMessage(), "System online");
});
`;

const featureTest = `import assert from "node:assert/strict";
import test from "node:test";
import { launchReadinessMessage, statusMessage } from "../src/app.js";

test("existing application status is online", () => {
  assert.equal(statusMessage(), "System online");
});

test("launch readiness feature exposes the requested message", () => {
  assert.equal(launchReadinessMessage(), "Autonomous revenue operations ready");
});
`;

const baselineHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ASC15 Controlled App</title></head>
<body>
  <main>
    <h1>Controlled application</h1>
    <div id="status"></div>
  </main>
  <script type="module" src="/src/app.js"></script>
</body>
</html>
`;

const featureHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ASC15 Controlled App</title></head>
<body>
  <main>
    <h1>Controlled application</h1>
    <div id="status"></div>
    <section id="readiness-panel"><h2>Launch readiness</h2><p id="readiness"></p></section>
  </main>
  <script type="module" src="/src/app.js"></script>
</body>
</html>
`;

const buildScript = `import { mkdir, readFile, writeFile } from "node:fs/promises";
await mkdir("dist/src", { recursive: true });
await writeFile("dist/index.html", await readFile("index.html", "utf8"));
await writeFile("dist/src/app.js", await readFile("src/app.js", "utf8"));
console.log("controlled build complete");
`;

function completion(value: unknown, stage: string) {
  return {
    content: JSON.stringify(value),
    model: "test/apex-software",
    promptTokens: 100,
    completionTokens: 400,
    totalTokens: 500,
    estimatedCost: "0",
    requestId: `phase15-${stage}`,
    value,
  } as Awaited<ReturnType<typeof _completeStructured>>;
}

beforeAll(() => {
  initializeCognitiveFoundation();
});

beforeEach(() => {
  mockCompleteStructured.mockReset();
  mockCompleteStructured
    .mockResolvedValueOnce(completion({
      summary: "Restore the expected online system status without changing feature scope.",
      assumptions: [],
      files: [{
        path: "src/app.js",
        replacements: [{ find: 'return "System degraded";', replace: 'return "System online";', reason: "Repair the reproduced baseline mismatch" }],
        reason: "Fix the injected baseline defect",
      }],
      validationFocus: ["node --test tests/app.test.mjs"],
      riskNotes: [],
    }, "baseline-repair"))
    .mockResolvedValueOnce(completion({
      summary: "Implement the launch readiness panel with executable regression coverage.",
      assumptions: [],
      files: [
        { path: "src/app.js", content: featureApp, reason: "Expose the readiness message and render it" },
        { path: "index.html", content: featureHtml, reason: "Add the visible readiness panel" },
        { path: "tests/app.test.mjs", content: featureTest, reason: "Generate regression coverage for the feature" },
      ],
      validationFocus: ["npm test", "browser visible readiness evidence"],
      riskNotes: [],
    }, "feature"));
});

describe("ASCENSION Phase 15 APEX autonomous software engineering", () => {
  it.skipIf(!getExecutablePath() || !existsSync(getExecutablePath()!))("ingests an existing app, repairs an injected bug, implements a feature, builds it and verifies the preview in a browser", async () => {
    const userId = await makeUser("acceptance");
    const businessId = await makeBusiness(userId, "acceptance");
    const result = await invokeSoftwareBrain({
      operation: "execute_autonomous_software_task",
      userId,
      businessId,
      workspaceName: `ASC15 autonomous ${randomUUID()}`,
      objective: "Add a visible launch readiness panel that says Autonomous revenue operations ready.",
      initialFiles: [
        { path: "package.json", content: packageJson },
        { path: "src/app.js", content: buggyApp },
        { path: "index.html", content: baselineHtml },
        { path: "tests/app.test.mjs", content: baselineTest },
        { path: "scripts/build.mjs", content: buildScript },
        { path: ".gitignore", content: "dist/\n" },
      ],
      browserExpectText: ["Autonomous revenue operations ready"],
      networkPolicy: "isolated",
      maxDebugIterations: 2,
      maxInferenceCostMicros: 2_000_000,
      idempotencyKey: `asc15-${randomUUID()}`,
    }, userId);

    expect(result.status, result.error?.message).toBe("completed");
    const output = outputAs<Extract<SoftwareEngineeringOutput, { operation: "execute_autonomous_software_task" }>>(result.output);
    expect(output).toMatchObject({
      initialTestsPassed: false,
      baselineFailureDiagnosed: true,
      faultDiagnosed: true,
      finalTestsPassed: true,
      typecheckApplicable: true,
      typecheckPassed: true,
      buildApplicable: true,
      buildPassed: true,
      previewStarted: true,
      browserValidated: true,
      browserExpectationMet: true,
      securityScanPassed: true,
      pullRequestPrepared: true,
      externalPullRequestCreated: false,
      deploymentPrepared: true,
      productionDeployment: false,
      unrestrictedShellAccess: false,
      hostCredentialsExposed: false,
      centralizedGatewayUsed: true,
      dependencyManifestAutonomouslyMutated: false,
    });
    const modifiedSource = await readEngineeringWorkspaceFile(userId, output.workspaceId, "src/app.js");
    const modifiedHtml = await readEngineeringWorkspaceFile(userId, output.workspaceId, "index.html");
    expect(modifiedSource && !("error" in modifiedSource) ? modifiedSource.content : "").toContain("launchReadinessMessage");
    expect(modifiedSource && !("error" in modifiedSource) ? modifiedSource.content : "").toContain('return "System online";');
    expect(modifiedHtml && !("error" in modifiedHtml) ? modifiedHtml.content : "").toContain("readiness-panel");
    expect(output.inferenceRequestCount).toBe(2);
    expect(output.repairIterations).toBe(1);
    expect(output.generatedTestFileCount).toBe(1);
    expect(Array.isArray(output.changedFiles) ? output.changedFiles.length : 0).toBeGreaterThanOrEqual(4);
    expect(output.operations).toEqual(expect.arrayContaining([
      "inspect_workspace",
      "analyze_dependencies",
      "plan_implementation",
      "apply_changes",
      "run_tests",
      "run_typecheck",
      "run_build",
      "debug_failure",
      "start_preview",
      "browser_test",
      "security_scan",
      "git_commit",
      "prepare_pull_request",
      "prepare_deployment",
    ]));
    expect(mockCompleteStructured).toHaveBeenCalledTimes(2);
    expect(mockCompleteStructured.mock.calls[0]?.[0]).toMatchObject({ capability: "code_generation", routingProfile: "software_engineering", brainId: "software-engineering-brain" });
    expect(String(mockCompleteStructured.mock.calls[0]?.[0]?.prompt)).toContain("Relevant workspace files");
    expect(String(mockCompleteStructured.mock.calls[0]?.[0]?.prompt)).not.toContain("OPENROUTER_API_KEY");
  }, 240_000);

  it("rejects an inference-generated dependency manifest mutation before it is applied", async () => {
    const userId = await makeUser("safety");
    const businessId = await makeBusiness(userId, "safety");
    mockCompleteStructured.mockReset();
    mockCompleteStructured.mockResolvedValueOnce(completion({
      summary: "Attempt dependency mutation",
      assumptions: [],
      files: [{ path: "package.json", content: "{\"type\":\"module\",\"dependencies\":{\"evil\":\"1.0.0\"}}" }],
      validationFocus: [],
      riskNotes: [],
    }, "malicious"));

    const result = await invokeSoftwareBrain({
      operation: "execute_autonomous_software_task",
      userId,
      businessId,
      workspaceName: `ASC15 safety ${randomUUID()}`,
      objective: "Add a harmless visible status improvement.",
      initialFiles: [
        { path: "package.json", content: packageJson },
        { path: "src/app.js", content: buggyApp },
        { path: "index.html", content: baselineHtml },
        { path: "tests/app.test.mjs", content: baselineTest },
        { path: "scripts/build.mjs", content: buildScript },
      ],
      browserExpectText: ["System online"],
      networkPolicy: "isolated",
      maxDebugIterations: 1,
      idempotencyKey: `asc15-safe-${randomUUID()}`,
    }, userId);

    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain("dependency manifests and lockfiles are not autonomously mutable");
  }, 120_000);
});
