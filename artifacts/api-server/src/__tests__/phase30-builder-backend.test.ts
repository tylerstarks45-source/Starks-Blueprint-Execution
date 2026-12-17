import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { rm } from "node:fs/promises";
import { eq, inArray } from "drizzle-orm";
import {
  builderEvents,
  builderSessions,
  businessesTable,
  db,
  engineeringWorkspaces,
  factoryBuilds,
  factoryDeployments,
  openrouterUsageTable,
  pendingApprovalsTable,
  runtimeRegistry,
  usersTable,
} from "@workspace/db";
import jwt from "jsonwebtoken";
import app from "../app";
import { createFactoryBuild, runFactoryBuild, stopFactoryDeployment } from "../lib/software-factory";
import { BUILDER_PARTICLE_STATES } from "../lib/builder-backend";

const originalFetch = globalThis.fetch;

function openrouterReply(content: string): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { role: "assistant", content } }],
    usage: { prompt_tokens: 24, completion_tokens: 10, total_tokens: 34, cost: 0.000001 },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

describe("Phase 30 next-generation Builder backend", () => {
  let ownerId = 0;
  let otherId = 0;
  let businessId = 0;
  let projectId = 0;
  let buildId = 0;
  let sessionId = 0;
  let workspaceId = 0;
  let previewDeploymentId = 0;

  function authed(method: "get" | "post" | "put", path: string, userId = ownerId) {
    return request(app)[method](path).set({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });
  }

  async function postOperation(type: string, input: Record<string, unknown> = {}, expected = 200) {
    const res = await authed("post", `/api/builder/sessions/${sessionId}/operations/${type}`).send(input);
    expect(res.status).toBe(expected);
    return res.body;
  }

  beforeAll(async () => {
    process.env.OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || "phase30-test-key";
    const stamp = Date.now();
    const users = await db.insert(usersTable).values([
      { email: `p30_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "pro", creditsBalance: 2500, tokenVersion: 1 },
      { email: `p30_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "pro", creditsBalance: 2500, tokenVersion: 1 },
    ]).returning({ id: usersTable.id });
    ownerId = users[0]!.id;
    otherId = users[1]!.id;
    const [business] = await db.insert(businessesTable).values({ ownerId, name: "Builder Backend Acceptance Co", businessType: "saas" }).returning();
    businessId = business.id;
    const projectRes = await authed("post", "/api/builder/projects").send({ name: "Unified Builder Acceptance Project", projectType: "website", businessId, description: "Phase 30 acceptance project" });
    expect(projectRes.status).toBe(201);
    projectId = projectRes.body.project.id;
    const build = await createFactoryBuild({ userId: ownerId, projectId, productType: "website", name: "Builder Acceptance App", objective: "Validate the unified Builder backend", requirements: {} });
    if ("error" in build || !build.build) throw new Error(build.error ?? "Factory build creation failed");
    buildId = build.build.id;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("openrouter.ai")) return openrouterReply("ASH Builder response: verified context is active and I will coordinate work safely.");
      return originalFetch(input, init);
    });
  }, 120000);

  afterAll(async () => {
    vi.restoreAllMocks();
    if (previewDeploymentId) await stopFactoryDeployment(ownerId, previewDeploymentId).catch(() => null);
    const workspaces = projectId ? await db.select({ id: engineeringWorkspaces.id, rootPath: engineeringWorkspaces.rootPath }).from(engineeringWorkspaces).where(eq(engineeringWorkspaces.projectId, projectId)) : [];
    if (workspaces.length) {
      const ids = workspaces.map((row) => row.id);
      const { engineeringOperations, engineeringArtifacts, engineeringEvents } = await import("@workspace/db");
      await db.delete(engineeringArtifacts).where(inArray(engineeringArtifacts.workspaceId, ids));
      await db.delete(engineeringEvents).where(inArray(engineeringEvents.workspaceId, ids));
      await db.delete(engineeringOperations).where(inArray(engineeringOperations.workspaceId, ids));
      await Promise.all(workspaces.map((workspace) => rm(workspace.rootPath, { recursive: true, force: true }).catch(() => null)));
    }
    if (projectId) {
      await db.delete(engineeringWorkspaces).where(eq(engineeringWorkspaces.projectId, projectId));
      await db.delete(factoryDeployments).where(eq(factoryDeployments.buildId, buildId));
      await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.projectId, String(projectId)));
    }
    if (sessionId) {
      await db.delete(builderEvents).where(eq(builderEvents.sessionId, sessionId));
      await db.delete(runtimeRegistry).where(eq(runtimeRegistry.sessionId, sessionId));
      await db.delete(builderSessions).where(eq(builderSessions.id, sessionId));
    }
    const userIds = [ownerId, otherId].filter(Boolean);
    if (userIds.length) await db.delete(usersTable).where(inArray(usersTable.id, userIds));
  }, 120000);

  it("creates projects, starts persistent verified sessions and exposes the unified state contract", async () => {
    const forbidden = await authed("post", "/api/builder/projects", otherId).send({ name: "Foreign Project", projectType: "website", businessId });
    expect(forbidden.status).toBe(404);

    const started = await authed("post", "/api/builder/sessions").send({ projectId, businessId, agentMode: "business", reasoning: { depth: "standard", maxSteps: 2, verbosity: "concise" } });
    expect(started.status).toBe(201);
    sessionId = started.body.session.id;
    workspaceId = started.body.workspace.id;
    expect(started.body.workspace.projectId).toBe(projectId);
    expect(started.body.workspace.businessId).toBe(businessId);
    expect(started.body.session.sessionState).toBe("active");
    expect(started.body.session.metadata.engineeringWorkspaceId).toBe(workspaceId);
    expect(started.body.session.metadata.businessContext).toMatchObject({ contractVersion: "business-context/v1", userId: ownerId, businessId });

    const recovered = await authed("get", `/api/builder/sessions/${sessionId}`);
    expect(recovered.status).toBe(200);
    expect(recovered.body.recoverable).toBe(true);

    const state = await authed("get", `/api/builder/sessions/${sessionId}/state`);
    expect(state.status).toBe(200);
    expect(state.body.contractVersion).toBe("builder-backend/v1");
    expect(state.body.projectSelection.selectedProjectId).toBe(projectId);
    expect(state.body.fileExplorer.fileCount).toBeGreaterThan(2);
    expect(state.body.codeEditor.workspaceId).toBe(workspaceId);
    expect(state.body.repository.branchName).toBeTruthy();
    expect(Array.isArray(state.body.engineering.operations)).toBe(true);
    expect(Array.isArray(state.body.agentActivity)).toBe(true);
    expect(state.body.persistentSession).toMatchObject({ recoverable: true, sessionId });
    expect(state.body.visualization.runtimeDependency).toBe(false);
    expect(state.body.visualization.supportedStates).toEqual(BUILDER_PARTICLE_STATES);
    expect(state.body.control.pauseResumeCancellationSupported).toBe(true);
  }, 120000);

  it("provides scoped file explorer, editing, search, code editor, terminal, Git and task contracts", async () => {
    const write = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "builder-notes.md", content: "# Builder acceptance notes\n searchable marker\n" });
    expect(write.status).toBe(200);
    expect(write.body.operation.status).toBe("succeeded");

    const content = await authed("get", `/api/builder/sessions/${sessionId}/files/content?path=builder-notes.md`);
    expect(content.status).toBe(200);
    expect(content.body.content).toContain("searchable marker");
    const editor = await authed("get", `/api/builder/sessions/${sessionId}/editor?path=builder-notes.md`);
    expect(editor.status).toBe(200);
    expect(editor.body.language).toBe("md");
    expect(editor.body.readonly).toBe(false);
    const search = await authed("get", `/api/builder/sessions/${sessionId}/files/search?q=searchable`);
    expect(search.status).toBe(200);
    expect(search.body.files.some((file: { path: string }) => file.path === "builder-notes.md")).toBe(true);

    const terminal = await authed("post", `/api/builder/sessions/${sessionId}/terminal`).send({ command: "node --version" });
    expect(terminal.status).toBe(200);
    expect(terminal.body.operation.output.stdout).toContain("v");

    const branch = await authed("post", `/api/builder/sessions/${sessionId}/git/branches`).send({ branchName: "ash/builder-acceptance" });
    expect(branch.status).toBe(200);
    const history = await authed("get", `/api/builder/sessions/${sessionId}/git/history`);
    expect(history.status).toBe(200);
    expect(Array.isArray(history.body.commits)).toBe(true);
    expect(history.body.branchName).toBe("ash/builder-acceptance");

    const task = await authed("post", `/api/builder/sessions/${sessionId}/tasks`).send({ title: "Validate Builder contracts", instructions: "Exercise the acceptance surface" });
    expect(task.status).toBe(201);
    expect(task.body.task.status).toBe("queued");
    const patched = await request(app).patch(`/api/builder/sessions/${sessionId}/tasks/${task.body.task.id}`).set({ Authorization: `Bearer ${jwt.sign({ sub: ownerId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` }).send({ status: "completed" });
    expect(patched.status).toBe(200);
    expect(patched.body.task.status).toBe("completed");
    const tasks = await authed("get", `/api/builder/sessions/${sessionId}/tasks`);
    expect(tasks.body.tasks).toHaveLength(1);
    expect(tasks.body.tasks[0].status).toBe("completed");
    expect(history.body.branches).toContain("ash/builder-acceptance");
  }, 120000);

  it("runs plans, regression tests, preview/browser validation, debugging evidence, reviews and checkpoints", async () => {
    const apply = await postOperation("apply_changes", {
      files: [
        { path: "src/index.html", replacements: [{ find: "<p class=\"objective\">", replace: "<p data-testid=\"builder-acceptance\" class=\"objective\">" }] },
        { path: "package.json", replacements: [{ find: "node --test tests/website.test.mjs", replace: "node --test tests/*.test.mjs" }] },
        { path: "tests/builder-contract.test.mjs", content: "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\ntest(\"builder regression\", () => assert.equal(2 + 2, 4));\n" },
      ],
    });
    expect(apply.operation.status).toBe("succeeded");
    expect(apply.operation.output.changedFiles).toHaveLength(3);

    const plan = await postOperation("plan_implementation", { objective: "Validate unified Builder engineering acceptance" });
    expect(plan.operation.output.lifecycle).toContain("understand");
    expect(plan.operation.output.lifecycle).toContain("validate");
    const tests = await authed("post", `/api/builder/sessions/${sessionId}/tests`).send({});
    expect(tests.status).toBe(200);
    expect(tests.body.operation.output.passed).toBe(true);

    const defectWrite = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "tests/intentional-defect.test.mjs", content: "import test from \"node:test\";\n" + "import assert from \"node:assert/strict\";\n" + "test(\"intentional builder defect\", () => assert.equal(2 + 2, 5));\n" });
    expect(defectWrite.status).toBe(200);
    expect(defectWrite.body.operation.status).toBe("succeeded");
    const failing = await authed("post", `/api/builder/sessions/${sessionId}/tests`).send({});
    expect(failing.status).toBe(200);
    expect(failing.body.operation.output.passed).toBe(false);
    const debug = await authed("post", `/api/builder/sessions/${sessionId}/debug`).send({});
    expect(debug.status).toBe(200);
    expect(debug.body.operation.output.failedOperation.operationType).toBe("run_tests");
    const repairWrite = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "tests/intentional-defect.test.mjs", replacements: [{ find: "assert.equal(2 + 2, 5)", replace: "assert.equal(2 + 2, 4)" }] });
    expect(repairWrite.status).toBe(200);
    expect(repairWrite.body.operation.status).toBe("succeeded");
    const repaired = await authed("post", `/api/builder/sessions/${sessionId}/tests`).send({});
    expect(repaired.status).toBe(200);
    expect(repaired.body.operation.output.passed).toBe(true);

    const preview = await authed("post", `/api/builder/sessions/${sessionId}/previews`).send({ command: "node src/server.mjs" });
    expect(preview.status).toBe(200);
    expect(preview.body.operation.output.targetRef).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const browser = await authed("post", `/api/builder/sessions/${sessionId}/browser-tests`).send({ url: preview.body.operation.output.targetRef });
    expect(browser.status).toBe(200);
    expect(browser.body.operation.output.browserValidated).toBe(true);
    expect(browser.body.operation.output.statusCode).toBe(200);

    const review = await authed("post", `/api/builder/sessions/${sessionId}/review`).send({});
    expect(review.status).toBe(200);
    expect(Array.isArray(review.body.operation.output.review.defects)).toBe(true);
    const security = await authed("post", `/api/builder/sessions/${sessionId}/security-scan`).send({});
    expect(security.status).toBe(200);
    expect(security.body.operation.output.findings).toEqual([]);
    const performance = await authed("post", `/api/builder/sessions/${sessionId}/performance-review`).send({});
    expect(performance.status).toBe(200);

    const commit = await authed("post", `/api/builder/sessions/${sessionId}/git/commits`).send({ message: "Builder acceptance checkpoint" });
    expect(commit.status).toBe(200);
    expect(commit.body.operation.output.commitSha).toMatch(/^[a-f0-9]{40}$/);
    const checkpoints = await authed("get", `/api/builder/sessions/${sessionId}/checkpoints`);
    expect(checkpoints.status).toBe(200);
    expect(checkpoints.body.checkpoints.length).toBeGreaterThan(0);
  }, 120000);

  it("supports simultaneous ASH conversation and authorized engineering execution with conflict coordination", async () => {
    const write = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "wait.mjs", content: "setTimeout(() => console.log(\"builder work finished\"), 900);\n" });
    expect(write.status).toBe(200);

    const terminalPromise = authed("post", `/api/builder/sessions/${sessionId}/terminal`).send({ command: "node wait.mjs" }).then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const chat = await authed("post", `/api/builder/sessions/${sessionId}/chat`).send({ message: "Please modify the implementation after the active work finishes." });
    expect(chat.status).toBe(200);
    expect(chat.body.persistent).toBe(true);
    expect(chat.body.chatSessionId).toBeGreaterThan(0);
    expect(chat.body.queuedInstruction).toBe(true);
    expect(chat.body.activeWork).toMatchObject({ operationType: "run_terminal" });
    expect(chat.body.content).toContain("ASH Builder response");
    expect(chat.body.voice.spokenText).toContain("Ash Builder response");
    expect(chat.body.voice.cue).toBeTruthy();
    const terminal = await terminalPromise;
    expect(terminal.status).toBe(200);
    expect(terminal.body.operation.output.stdout).toContain("builder work finished");

    const state = await authed("get", `/api/builder/sessions/${sessionId}/state`);
    expect(state.status).toBe(200);
    expect(state.body.chatSession.id).toBe(chat.body.chatSessionId);
    expect(state.body.agentActivity.some((event: { eventType: string }) => event.eventType === "conversation_listening")).toBe(true);
    expect(state.body.agentActivity.some((event: { eventType: string }) => event.eventType === "run_terminal_started")).toBe(true);
    expect((state.body.session.metadata.pendingInstructions as unknown[]).length).toBeGreaterThan(0);
    expect(Number(state.body.costTracking.requests)).toBeGreaterThan(0);
  }, 120000);

  it("provides research progress, model/reasoning settings, cost, integrations, errors and approval contracts", async () => {
    const executiveChat = await authed("post", `/api/builder/sessions/${sessionId}/chat`).send({ message: "implement a small safe Builder improvement plan" });
    expect(executiveChat.status).toBe(200);
    expect(executiveChat.body.executiveBrain?.projectId).toBeGreaterThan(0);

    const settings = await authed("put", `/api/builder/sessions/${sessionId}/settings`).send({ model: "anthropic/claude-sonnet-5.5", reasoning: { depth: "deep", maxSteps: 3, verbosity: "detailed" }, selectedFile: "builder-notes.md" });
    expect(settings.status).toBe(200);

    const research = await authed("post", `/api/builder/sessions/${sessionId}/research`).send({ topic: "safe Builder deployment verification practices" });
    expect(research.status).toBe(200);
    expect(research.body.research.status).toBe("completed");
    expect(research.body.content).toContain("ASH Builder response");

    const [approval] = await db.insert(pendingApprovalsTable).values({
      userId: ownerId,
      businessId,
      category: "ashAction",
      riskLevel: "low",
      title: "Builder evidence approval",
      description: "Non-executable approval used to verify the Builder decision contract",
      payload: {},
    }).returning();
    const decision = await authed("post", `/api/builder/sessions/${sessionId}/approvals/${approval.id}/decision`).send({ decision: "approve" });
    expect(decision.status).toBe(200);
    expect(decision.body.approval.status).toBe("approved");

    const state = await authed("get", `/api/builder/sessions/${sessionId}/state`);
    expect(state.body.researchProgress.status).toBe("completed");
    expect(state.body.modelSelection.selectedModel).toBe("anthropic/claude-sonnet-5.5");
    expect(state.body.reasoningSettings.depth).toBe("deep");
    expect(Number(state.body.costTracking.totalTokens)).toBeGreaterThan(0);
    expect(Array.isArray(state.body.integrations)).toBe(true);
    expect(state.body.universalConnections.credentialValuesExposed).toBe(false);
    expect(Array.isArray(state.body.universalConnections.connections)).toBe(true);
    expect(Array.isArray(state.body.errors)).toBe(true);
    expect(state.body.approvals.some((row: { id: number }) => row.id === approval.id)).toBe(true);
    const connections = await authed("get", `/api/builder/sessions/${sessionId}/connections`);
    expect(connections.status).toBe(200);
    expect(connections.body.connections.credentialValuesExposed).toBe(false);
    const integrations = await authed("get", `/api/builder/sessions/${sessionId}/integrations`);
    expect(integrations.status).toBe(200);
    expect(Array.isArray(integrations.body.integrations)).toBe(true);
    const defined = await authed("post", `/api/builder/sessions/${sessionId}/integrations`).send({
      name: "Builder Evidence API",
      description: "Integration lifecycle evidence",
      baseUrl: "https://example.com",
      auth: { type: "none" },
      actions: [{ name: "read_status", method: "GET", path: "/status", description: "Read status" }],
      capabilities: ["builder_evidence"],
    });
    expect(defined.status).toBe(201);
    const integrationId = defined.body.integration.id;
    expect(defined.body.integration.businessId).toBe(businessId);
    const versions = await authed("get", `/api/builder/sessions/${sessionId}/integrations/${integrationId}/versions`);
    expect(versions.status).toBe(200);
    expect(versions.body.versions).toHaveLength(1);
    const integrationRollback = await authed("post", `/api/builder/sessions/${sessionId}/integrations/${integrationId}/rollback`).send({ version: 1 });
    expect(integrationRollback.status).toBe(200);
    expect(integrationRollback.body.integration.version).toBe(2);
    const revoked = await authed("post", `/api/builder/sessions/${sessionId}/integrations/${integrationId}/revoke`).send({});
    expect(revoked.status).toBe(200);
    expect(revoked.body.integration.status).toBe("revoked");
  }, 120000);

  it("deploys and rolls back sandbox application revisions through the Builder contract", async () => {
    const deployed = await authed("post", `/api/builder/sessions/${sessionId}/deploy`).send({ adapter: "local_process" });
    expect(deployed.status).toBe(200);
    expect(deployed.body.deployed.deployment.status).toBe("active");
    expect(deployed.body.deployed.deployment.version).toBe("1.0.1");

    const second = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "README.md", append: "\nSecond Builder deployment revision.\n" });
    expect(second.status).toBe(200);
    const secondDeploy = await authed("post", `/api/builder/sessions/${sessionId}/deploy`).send({ adapter: "local_process" });
    expect(secondDeploy.status).toBe(200);
    expect(secondDeploy.body.deployed.deployment.version).toBe("1.0.2");
    previewDeploymentId = secondDeploy.body.deployed.deployment.id;

    const rollback = await authed("post", `/api/builder/sessions/${sessionId}/rollback`).send({ deploymentId: previewDeploymentId, toVersion: "1.0.1" });
    expect(rollback.status).toBe(200);
    expect(rollback.body.deployment.status).toBe("active");
    expect(rollback.body.deployment.version).toBe("1.0.1");
    previewDeploymentId = rollback.body.deployment.id;
    const state = await authed("get", `/api/builder/sessions/${sessionId}/state`);
    expect(state.body.deployment.deployments.length).toBeGreaterThan(0);
    expect(state.body.rollback.availableDeploymentCount).toBeGreaterThan(0);
  }, 120000);

  it("pauses, resumes, cancels, recovers and isolates Builder sessions safely", async () => {
    const pause = await authed("post", `/api/builder/sessions/${sessionId}/control`).send({ action: "pause" });
    expect(pause.status).toBe(200);
    expect(pause.body.session.sessionState).toBe("paused");
    const blocked = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "blocked.txt", content: "no" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain("paused");
    const inspectWhilePaused = await postOperation("inspect_workspace");
    expect(inspectWhilePaused.operation.status).toBe("succeeded");
    const state = await authed("get", `/api/builder/sessions/${sessionId}/state`);
    expect(state.status).toBe(200);

    const resume = await authed("post", `/api/builder/sessions/${sessionId}/control`).send({ action: "resume" });
    expect(resume.status).toBe(200);
    expect(resume.body.session.sessionState).toBe("active");
    const foreign = await authed("get", `/api/builder/sessions/${sessionId}/state`, otherId);
    expect(foreign.status).toBe(404);

    const cancellableWrite = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "cancel-wait.mjs", content: "setTimeout(() => console.log(\"should not finish\"), 5000);\n" });
    expect(cancellableWrite.status).toBe(200);
    const runningTerminal = authed("post", `/api/builder/sessions/${sessionId}/terminal`).send({ command: "node cancel-wait.mjs" }).then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cancel = await authed("post", `/api/builder/sessions/${sessionId}/control`).send({ action: "cancel" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.session.sessionState).toBe("ended");
    const [registryRow] = await db.select().from(runtimeRegistry).where(eq(runtimeRegistry.sessionId, sessionId)).limit(1);
    expect(registryRow.sessionState).toBe("ended");
    const cancelledRun = await runningTerminal;
    expect(cancelledRun.status).toBe(422);
    expect(String(cancelledRun.body.operation.error)).toContain("cancelled");
    const cancelledWrite = await authed("post", `/api/builder/sessions/${sessionId}/files`).send({ path: "after-cancel.txt", content: "no" });
    expect(cancelledWrite.status).toBe(409);

    const [storedSession] = await db.select().from(builderSessions).where(eq(builderSessions.id, sessionId)).limit(1);
    const storedMetadata = typeof storedSession.metadata === "string" ? JSON.parse(storedSession.metadata) : storedSession.metadata as Record<string, unknown>;
    await db.update(builderSessions).set({ metadata: {
      ...storedMetadata,
      activeWork: { operationType: "run_terminal", startedAt: new Date().toISOString(), simulatedInterrupted: true },
      activeConversation: { startedAt: new Date().toISOString(), simulatedInterrupted: true },
    } }).where(eq(builderSessions.id, sessionId));
    const recoveredState = await authed("get", `/api/builder/sessions/${sessionId}/state`);
    expect(recoveredState.status).toBe(200);
    expect(recoveredState.body.control.activeWork).toBeNull();
    expect(recoveredState.body.control.activeConversation).toBeNull();
    expect(recoveredState.body.agentActivity.some((event: { eventType: string }) => event.eventType === "session_work_recovered")).toBe(true);

    const recovered = await authed("get", `/api/builder/sessions/${sessionId}`);
    expect(recovered.status).toBe(200);
    expect(recovered.body.recoverable).toBe(true);
  }, 120000);

  it("publishes visualization timing and animation metadata without making visualization a runtime dependency", async () => {
    const res = await authed("get", "/api/builder/visualization");
    expect(res.status).toBe(200);
    expect(res.body.contractVersion).toBe("builder-backend/v1");
    expect(res.body.runtimeDependency).toBe(false);
    expect(res.body.particleStates).toEqual(BUILDER_PARTICLE_STATES);
    expect(res.body.voiceTiming.listening.minMs).toBeGreaterThan(0);
    expect(res.body.animationChannels).toContain("pulse");
    expect(res.body.accessibility.reducedMotionFallback).toBe("static-state-label");
  });
});
