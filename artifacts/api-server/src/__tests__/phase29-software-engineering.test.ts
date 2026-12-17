import { afterAll, beforeAll, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { rm } from "node:fs/promises";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import { db, businessesTable, engineeringOperations, engineeringWorkspaces, factoryDeployments, usersTable } from "@workspace/db";
import { createProject } from "../lib/unified-workspace/project-lifecycle-engine";
import {
  createFactoryBuild,
  deployFactoryBuild,
  performFactoryMaintenance,
  rollbackFactoryDeployment,
  runFactoryBuild,
  stopFactoryDeployment,
} from "../lib/software-factory";
import {
  createEngineeringWorkspace,
  executeEngineeringOperation,
  getEngineeringWorkspaceDetail,
  type EngineeringOperationType,
} from "../lib/software-engineering";
import { getTool } from "../lib/ash-agent/tools";

let ownerId = 0;
let otherId = 0;
let businessId = 0;
let otherBusinessId = 0;
let projectId = 0;
let buildId = 0;
let workspaceId = 0;
let rootPath = "";
let previewUrl = "";

const as = (userId: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

async function operation(type: EngineeringOperationType, input: Record<string, unknown> = {}, expectSuccess = true): Promise<any> {
  const result = await executeEngineeringOperation(ownerId, workspaceId, type, input, typeof input.idempotencyKey === "string" ? input.idempotencyKey : undefined);
  expect(result.error).toBeUndefined();
  const row = result.operation!;
  if (expectSuccess) expect(row.status, JSON.stringify(row.output ?? row.error)).toBe("succeeded");
  return row;
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p29_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", tokenVersion: 1 },
    { email: `p29_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", tokenVersion: 1 },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values([
    { ownerId, name: `Phase 29 Owned ${stamp}`, businessType: "saas" },
    { ownerId: otherId, name: `Phase 29 Other ${stamp}`, businessType: "agency" },
  ]).returning({ id: businessesTable.id });
  businessId = businesses[0]!.id;
  otherBusinessId = businesses[1]!.id;
  const project = await createProject({ userId: ownerId, businessId, projectName: `Engineering Acceptance ${stamp}`, projectType: "saas", description: "Phase 29 professional software engineering acceptance" });
  projectId = project.id;
  const build = await createFactoryBuild({ userId: ownerId, projectId, name: `Engineering Acceptance App ${stamp}`, productType: "website", objective: "Demonstrate governed inspection, repair, testing, preview and deployment", requirements: {} });
  if ("error" in build || !build.build) throw new Error(build.error ?? "Factory build creation failed");
  buildId = build.build.id;
}, 120000);

afterAll(async () => {
  const active = await db.select().from(factoryDeployments).where(and(eq(factoryDeployments.userId, ownerId), eq(factoryDeployments.status, "active")));
  for (const deployment of active) await stopFactoryDeployment(ownerId, deployment.id).catch(() => undefined);
  if (rootPath) await rm(rootPath, { recursive: true, force: true }).catch(() => undefined);
  await db.delete(businessesTable).where(inArray(businessesTable.id, [businessId, otherBusinessId])).catch(() => undefined);
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])).catch(() => undefined);
}, 120000);

describe("Phase 29 professional software engineering", () => {
  it("creates an isolated owner-scoped workspace from an authorized factory build", async () => {
    const created = await createEngineeringWorkspace({ userId: ownerId, businessId, projectId, factoryBuildId: buildId, name: "Acceptance engineering workspace", networkPolicy: "isolated" });
    expect(created.error).toBeUndefined();
    if (!created.workspace) throw new Error(created.error ?? "Workspace creation failed");
    workspaceId = created.workspace.id;
    rootPath = created.workspace.rootPath;
    expect(workspaceId).toBeGreaterThan(0);
    expect(created.workspace).toMatchObject({ userId: ownerId, businessId, projectId, factoryBuildId: buildId, status: "active", lifecyclePhase: "understand", networkPolicy: "isolated" });
    expect(rootPath).not.toContain("..");
    const detail = await getEngineeringWorkspaceDetail(ownerId, workspaceId);
    expect(detail?.workspace.workspaceKey).toMatch(/^eng-/);
    expect(detail?.workspace.repositoryUrl).toBeNull();

    const forbidden = await createEngineeringWorkspace({ userId: ownerId, businessId: otherBusinessId, name: "Forbidden workspace", networkPolicy: "isolated" });
    expect(forbidden.error).toBeTruthy();
  });

  it("inspects architecture, dependencies, defects and produces a lifecycle implementation plan", async () => {
    const inspect = await operation("inspect_workspace");
    expect(inspect.output).toMatchObject({ fileCount: expect.any(Number), architecture: expect.any(Object), dependencies: expect.any(Object) });
    expect((inspect.output as any).fileCount).toBeGreaterThan(3);
    expect((inspect.output as any).architecture.treeDigest).toMatch(/^[a-f0-9]{64}$/);

    const dependencies = await operation("analyze_dependencies");
    expect(dependencies.output).toMatchObject({ packageManager: "npm", dependencyCount: 0 });

    const plan = await operation("plan_implementation", { objective: "Repair the acceptance marker and add regression coverage" });
    expect((plan.output as any).lifecycle).toContain("understand");
    expect((plan.output as any).lifecycle).toContain("validate");

    const [workspace] = await db.select().from(engineeringWorkspaces).where(eq(engineeringWorkspaces.id, workspaceId));
    expect(workspace.lifecyclePhase).toBe("plan");
  });

  it("applies coordinated multi-file changes, executes an allowlisted terminal command and runs regression tests", async () => {
    const apply = await operation("apply_changes", {
      files: [
        { path: "src/index.html", replacements: [{ find: "<p class=\"objective\">", replace: "<p data-testid=\"acceptance-marker\" class=\"objective\">" }] },
        { path: "package.json", replacements: [{ find: "node --test tests/website.test.mjs", replace: "node --test tests/*.test.mjs" }] },
        { path: "tests/engineering.test.mjs", content: "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\ntest(\"engineering acceptance regression\", () => assert.equal(2 + 2, 4));\n" },
      ],
    });
    expect((apply.output as any).changedFiles).toHaveLength(3);
    expect((apply.output as any).treeDigest).toMatch(/^[a-f0-9]{64}$/);

    const terminal = await operation("run_terminal", { command: "node --version" });
    expect((terminal.output as any).stdout).toContain("v");
    expect((terminal.output as any).exitCode).toBe(0);

    const tests = await operation("run_tests");
    expect((tests.output as any).passed).toBe(true);
    expect((tests.output as any).command).toContain("node");
  });

  it("represents defect repair through failure diagnosis and a corrected regression run", async () => {
    await operation("apply_changes", { files: [{ path: "tests/defect.test.mjs", content: "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\ntest(\"intentional defect\", () => assert.equal(2 + 2, 5));\n" }] });
    const failing = await operation("run_tests");
    expect((failing.output as any).passed).toBe(false);
    const debug = await operation("debug_failure");
    expect((debug.output as any).failedOperation.operationType).toBe("run_tests");
    await operation("apply_changes", { files: [{ path: "tests/defect.test.mjs", replacements: [{ find: "assert.equal(2 + 2, 5)", replace: "assert.equal(2 + 2, 4)" }] }] });
    const repaired = await operation("run_tests");
    expect((repaired.output as any).passed).toBe(true);
  });

  it("starts an isolated loopback preview, validates it in a browser and inspects bounded logs", async () => {
    const preview = await operation("start_preview", { command: "node src/server.mjs" });
    previewUrl = String((preview.output as any).targetRef);
    expect(previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const browser = await operation("browser_test", { url: previewUrl });
    expect((browser.output as any).browserValidated).toBe(true);
    expect((browser.output as any).statusCode).toBe(200);
    expect((browser.output as any).title).toContain("Engineering Acceptance App");

    const logs = await operation("inspect_logs");
    expect(Array.isArray((logs.output as any).operations)).toBe(true);
    expect((logs.output as any).operations.length).toBeGreaterThan(0);
  }, 120000);

  it("reviews, security-scans, performance-reviews, commits and prepares pull-request evidence", async () => {
    const review = await operation("review_code");
    expect(Array.isArray((review.output as any).review.defects)).toBe(true);
    const security = await operation("security_scan");
    expect((security.output as any).findings).toEqual([]);
    const performance = await operation("performance_review");
    expect(Array.isArray((performance.output as any).recommendations)).toBe(true);

    const branch = await operation("git_branch", { branchName: "ash/acceptance-repair" });
    expect((branch.output as any).branchName).toBe("ash/acceptance-repair");
    const commit = await operation("git_commit", { message: "Repair acceptance marker and regression coverage" });
    expect((commit.output as any).commitSha).toMatch(/^[a-f0-9]{40}$/);
    const pr = await operation("prepare_pull_request", { title: "Acceptance repair" });
    expect((pr.output as any)).toMatchObject({ externalPullRequestCreated: false, branchName: "ash/acceptance-repair" });
    expect((pr.output as any).title).toContain("Acceptance repair");
  });

  it("synchronizes the modified repository into a factory revision, tests it and prepares deployment evidence", async () => {
    const sync = await operation("sync_factory_revision");
    expect((sync.output as any)).toMatchObject({ buildId, version: "1.0.1" });
    expect((sync.output as any).sourceDigest).toMatch(/^[a-f0-9]{64}$/);

    const tested = await runFactoryBuild(ownerId, buildId) as any;
    expect(tested.build.testStatus).toBe("passed");
    const deployment = await operation("prepare_deployment");
    expect((deployment.output as any).sandboxAdapters).toContain("local_process");

    const documentation = await operation("produce_documentation");
    expect((documentation.output as any).path).toBe("docs/ENGINEERING.md");
  });

  it("deploys, monitors, rolls back and stops sandbox deployments using verified factory revisions", async () => {
    const first = await deployFactoryBuild(ownerId, buildId, "local_process") as any;
    expect(first.deployment.status).toBe("active");
    expect(first.deployment.version).toBe("1.0.1");
    const firstId = first.deployment.id;

    const secondChange = await operation("apply_changes", { files: [{ path: "README.md", append: "\nSecond verified sandbox deployment revision.\n" }] });
    expect(secondChange.status).toBe("succeeded");
    await operation("sync_factory_revision");
    const secondTested = await runFactoryBuild(ownerId, buildId) as any;
    expect(secondTested.build.testStatus).toBe("passed");
    const second = await deployFactoryBuild(ownerId, buildId, "local_process") as any;
    expect(second.deployment.version).toBe("1.0.2");
    expect(second.deployment.status).toBe("active");

    const rollback = await rollbackFactoryDeployment(ownerId, second.deployment.id, "1.0.1") as any;
    expect(rollback.deployment.status).toBe("active");
    expect(rollback.deployment.version).toBe("1.0.1");
    expect(rollback.receipt.rollbackOfDeploymentId).toBe(second.deployment.id);
    const maintenance = await performFactoryMaintenance(ownerId, buildId, "health_check") as any;
    expect(maintenance.receipt.healthy).toBe(true);
    const stopped = await stopFactoryDeployment(ownerId, rollback.deployment.id) as any;
    expect(stopped.deployment.status).toBe("stopped");
    expect(firstId).not.toBe(second.deployment.id);
  }, 120000);

  it("enforces scoped filesystem, command, network and idempotency boundaries", async () => {
    const traversal = await operation("apply_changes", { files: [{ path: "../outside.txt", content: "bad" }] }, false);
    expect(traversal.error).toContain("escapes");

    const secret = await operation("apply_changes", { files: [{ path: ".env", content: "TOKEN=bad" }] }, false);
    expect(secret.error).toContain("Sensitive");

    const shell = await operation("run_terminal", { command: "node --version && echo unsafe" }, false);
    expect(shell.error).toContain("Shell composition");

    const network = await operation("install_dependencies", { dependencies: ["left-pad@1.3.0"] }, false);
    expect(network.error).toContain("network policy");

    await operation("apply_changes", { files: [{ path: "sandbox-boundary-check.mjs", content: "import fs from \"node:fs\";\nimport net from \"node:net\";\nlet fsBlocked = false;\ntry { fs.readdirSync(\"..\"); } catch (error) { fsBlocked = error?.code === \"ERR_ACCESS_DENIED\"; }\nlet networkBlocked = false;\ntry { net.connect(443, \"example.com\"); } catch (error) { networkBlocked = String(error?.message).includes(\"network policy\"); }\nif (!fsBlocked || !networkBlocked) { console.error({ fsBlocked, networkBlocked }); process.exit(1); }\nconsole.log(\"workspace filesystem and network guards active\");\n" }] });
    const boundary = await operation("run_terminal", { command: "node sandbox-boundary-check.mjs" });
    expect((boundary.output as any).exitCode).toBe(0);
    expect((boundary.output as any).stdout).toContain("guards active");

    const key = `p29-idempotent-${Date.now()}`;
    const first = await operation("run_terminal", { command: "node --version", idempotencyKey: key });
    const duplicate = await executeEngineeringOperation(ownerId, workspaceId, "run_terminal", { command: "node --version", idempotencyKey: key }, key);
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.operation!.id).toBe(first.id);
    const conflict = await executeEngineeringOperation(ownerId, workspaceId, "run_terminal", { command: "node --version --different", idempotencyKey: key }, key);
    expect(conflict.error).toContain("different engineering input");
  });

  it("exposes authenticated engineering routes and rejects inactive or foreign workspace access", async () => {
    const list = await request(app).get("/api/engineering/workspaces").set(as(ownerId));
    expect(list.status).toBe(200);
    expect(list.body.workspaces.some((row: any) => row.id === workspaceId)).toBe(true);

    const detail = await request(app).get(`/api/engineering/workspaces/${workspaceId}`).set(as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.workspace.id).toBe(workspaceId);

    const foreign = await request(app).get(`/api/engineering/workspaces/${workspaceId}`).set(as(otherId));
    expect(foreign.status).toBe(404);

    const execute = await request(app).post(`/api/engineering/workspaces/${workspaceId}/operations`).set(as(ownerId)).send({ operationType: "inspect_workspace", input: {} });
    expect(execute.status).toBe(200);
    expect(execute.body.operation.status).toBe("succeeded");
  });

  it("exposes the governed software-engineering ASH tool without arbitrary shell access", async () => {
    const result = await getTool("software_engineering")!.run!(ownerId, { operation: "inspect_workspace", input: { workspaceId } }) as any;
    expect(result.error).toBeUndefined();
    expect(result.operation.status).toBe("succeeded");

    const unsafe = await getTool("software_engineering")!.run!(ownerId, { operation: "run_terminal", input: { workspaceId, command: "curl https://example.com" } }) as any;
    expect(unsafe.operation.status).toBe("failed");
    expect(String(unsafe.operation.error)).toContain("allowlist");
  });

  it("stops the active preview and archives durable operation evidence", async () => {
    expect(previewUrl).toBeTruthy();
    const stopped = await operation("stop_preview");
    expect((stopped.output as any).stopped).toBe(true);
    const operations = await db.select().from(engineeringOperations).where(eq(engineeringOperations.workspaceId, workspaceId));
    expect(operations.length).toBeGreaterThan(10);
    expect(operations.every((row) => row.inputDigest.length === 64)).toBe(true);
    expect(operations.some((row) => row.outputDigest?.length === 64)).toBe(true);
  });
});
