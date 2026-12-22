/** NEXUS Phases 4-6 offline compute session/control/ASH integration coverage. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  usersTable,
  businessesTable,
  businessWorkspaces,
  runtimeJobsTable,
  computeSessionsTable,
  computeSessionActionsTable,
  computeSessionArtifactsTable,
  computeSessionEventsTable,
  generatedFilesTable,
  projectAssets,
  ashKnowledgeEntriesTable,
} from "@workspace/db";
import type {
  ComputeCommandRequest,
  ComputeFileOperation,
  ComputeFileResult,
  ComputeProviderGateway,
  ComputeProviderReference,
  ComputeResourceSpec,
  ComputeStatusReport,
} from "../lib/compute/contracts";
import { createComputeSessionIntent, provisionComputeSession } from "../lib/compute/sessions";
import { executeComputeAction } from "../lib/compute/control";
import { runComputeExecutionCycle, computeDecisionSchema, type ComputeDecision } from "../lib/compute/reasoning";
import { executeComputeWorkflow, lifecycleComputeSession, startComputeWorkflow } from "../lib/compute/orchestrator";
import { checkToolArgs, getTool, MISSION_TOOL_NAMES } from "../lib/ash-agent/tools";

let ownerId: number;
let attackerId: number;
let businessId: number;
let workspaceId: number;
const createdUserIds: number[] = [];

const REF: ComputeProviderReference = {
  providerId: "mock-provider",
  providerComputerId: "computer-1",
  providerState: "ready",
};

function reportFor(reference: ComputeProviderReference, providerState: string): ComputeStatusReport {
  const state = providerState === "ready" ? "ready" : providerState === "suspended" ? "suspended" : providerState === "terminated" ? "terminated" : "recovery_required";
  return {
    reference: { ...reference, providerState },
    state,
    reachable: providerState !== "terminated",
    providerObservedAt: new Date().toISOString(),
  };
}

function mockProvider(options: { commandDelayMs?: number } = {}) {
  const computers = new Map<string, Map<string, Buffer>>();
  const states = new Map<string, string>();
  const calls = { createComputer: 0, executeCommand: 0, screenshot: 0 };
  const filesFor = (computerId: string) => {
    let files = computers.get(computerId);
    if (!files) {
      files = new Map<string, Buffer>();
      computers.set(computerId, files);
    }
    return files;
  };
  const provider: ComputeProviderGateway = {
    providerId: "mock-provider",
    capabilities: async () => ({
      providerId: "mock-provider",
      operations: Object.fromEntries([
        "computer_create", "computer_start", "computer_shutdown", "computer_terminate", "computer_suspend", "computer_resume",
        "computer_status", "resource_configure", "command_execute", "file_operate", "screenshot_capture", "mouse_control",
        "keyboard_control", "desktop_stream", "usage_retrieve", "session_recover", "state_preserve",
      ].map((key) => [key, "supported"])) as never,
      resourceProfiles: ["standard_business_operations"],
      desktopStreaming: "native",
      commercialActivationVerified: false,
      evidence: { mock: true },
    }),
    createComputer: vi.fn(async () => {
      calls.createComputer += 1;
      const reference = { ...REF, providerComputerId: `computer-${calls.createComputer}`, providerState: "created" };
      states.set(reference.providerComputerId, "created");
      filesFor(reference.providerComputerId);
      return reference;
    }),
    startComputer: async (reference) => {
      states.set(reference.providerComputerId, "ready");
      return reportFor(reference, "ready");
    },
    shutdownComputer: async () => { throw new Error("graceful shutdown unsupported by contract-test provider"); },
    terminateComputer: async (reference) => {
      states.set(reference.providerComputerId, "terminated");
      return reportFor(reference, "terminated");
    },
    suspendComputer: async (reference) => {
      states.set(reference.providerComputerId, "suspended");
      return reportFor(reference, "suspended");
    },
    resumeComputer: async (reference) => {
      states.set(reference.providerComputerId, "ready");
      return reportFor(reference, "ready");
    },
    inspectComputer: async (reference) => reportFor(reference, states.get(reference.providerComputerId) ?? "missing"),
    configureResources: async (reference: ComputeProviderReference, resources: ComputeResourceSpec) => ({ ...reportFor(reference, "ready"), resourceSpec: resources }),
    executeCommand: vi.fn(async (_reference: ComputeProviderReference, request: ComputeCommandRequest) => {
      calls.executeCommand += 1;
      if (options.commandDelayMs) await new Promise((resolve) => setTimeout(resolve, options.commandDelayMs));
      const startedAt = new Date().toISOString();
      return { exitCode: 0, stdout: `ran:${request.command}`, stderr: "", durationMs: options.commandDelayMs ?? 1, timedOut: false, startedAt, completedAt: new Date().toISOString() };
    }),
    performFileOperation: async (reference: ComputeProviderReference, operation: ComputeFileOperation): Promise<ComputeFileResult> => {
      const files = filesFor(reference.providerComputerId);
      if (operation.kind === "write") {
        const bytes = Buffer.from(operation.contentBase64, "base64");
        const existed = files.has(operation.path);
        if (existed && !operation.overwrite) throw new Error("overwrite is false");
        files.set(operation.path, bytes);
        return { bytesWritten: bytes.byteLength, existed };
      }
      if (operation.kind === "append") {
        const bytes = Buffer.from(operation.contentBase64, "base64");
        files.set(operation.path, Buffer.concat([files.get(operation.path) ?? Buffer.alloc(0), bytes]));
        return { bytesWritten: bytes.byteLength, existed: true };
      }
      if (operation.kind === "read") {
        const bytes = files.get(operation.path) ?? Buffer.alloc(0);
        return { contentBase64: bytes.subarray(0, operation.maxBytes).toString("base64") };
      }
      if (operation.kind === "list") return { entries: [...files.keys()].map((path) => ({ path, kind: "file" as const, sizeBytes: files.get(path)?.byteLength })) };
      if (operation.kind === "mkdir") return { existed: true };
      if (operation.kind === "delete") { files.delete(operation.path); return { existed: true }; }
      const bytes = files.get(operation.fromPath);
      if (bytes) files.set(operation.toPath, bytes);
      files.delete(operation.fromPath);
      return { existed: Boolean(bytes) };
    },
    captureScreenshot: vi.fn(async () => {
      calls.screenshot += 1;
      return { imageBase64: Buffer.from(`png-frame-${calls.screenshot}`).toString("base64"), mimeType: "image/png" as const, width: 1024, height: 768, capturedAt: new Date().toISOString() };
    }),
    performMouseAction: async () => undefined,
    performKeyboardAction: async () => undefined,
    createDesktopStream: async (_reference, streamOptions) => ({
      streamId: "stream-1",
      protocol: "novnc",
      url: "https://stream.example.invalid/vnc",
      expiresAt: new Date(Date.now() + streamOptions.expiresInSeconds * 1000).toISOString(),
      readOnly: streamOptions.readOnly,
      controlArbitrationRequired: true,
    }),
    retrieveUsage: async () => { throw new Error("usage retrieval unavailable in contract-test provider"); },
    recoverSession: async (_intent, reference) => reportFor(reference ?? REF, states.get((reference ?? REF).providerComputerId) ?? "ready"),
    preserveState: async () => ({ preservationId: "preserve-1", providerState: "paused", artifactReferences: [], createdAt: new Date().toISOString() }),
  };
  return { provider, calls, filesFor };
}

async function createIntent(key: string) {
  return createComputeSessionIntent(ownerId, {
    businessId,
    workspaceId,
    profileKey: "standard_business_operations",
    idempotencyKey: key,
    maximumAuthorizedCostMicros: "1000000",
    shutdownAllowanceMicros: "100000",
  });
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `nexus_compute_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `nexus_compute_attacker_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  attackerId = users[1]!.id;
  createdUserIds.push(ownerId, attackerId);
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "NEXUS compute fixture", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  const [workspace] = await db.insert(businessWorkspaces).values({ userId: ownerId, businessId, workspaceName: "NEXUS compute workspace", workspaceType: "business" }).returning({ id: businessWorkspaces.id });
  workspaceId = workspace!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, createdUserIds.length ? createdUserIds : [-1]));
});

describe.sequential("NEXUS compute sessions and control core", () => {
  it("creates idempotent intents only inside canonical owned business/workspace context", async () => {
    const first = await createIntent("fixture-intent-1");
    const duplicate = await createIntent("fixture-intent-1");
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.session.sessionId).toBe(first.session.sessionId);
    expect(first.session).toMatchObject({ userId: ownerId, businessId, workspaceId, state: "intent_created", maximumAuthorizedCostMicros: 1_000_000 });

    await expect(createComputeSessionIntent(attackerId, {
      businessId,
      workspaceId,
      profileKey: "standard_business_operations",
      idempotencyKey: "stolen-intent",
    })).rejects.toThrow(/does not own|not found/i);
    await expect(createComputeSessionIntent(ownerId, {
      businessId,
      workspaceId,
      profileKey: "standard_business_operations",
      idempotencyKey: "bad-micros",
      maximumAuthorizedCostMicros: "1.5",
    })).rejects.toThrow(/integer micro-dollar/);
    await expect(createComputeSessionIntent(ownerId, {
      businessId,
      workspaceId,
      profileKey: "standard_business_operations",
      idempotencyKey: "unsafe-micros",
      maximumAuthorizedCostMicros: "9007199254740993",
    })).rejects.toThrow(/integer micro-dollar|exact integer/);
  });

  it("blocks provider creation before compute-credit authorization exists", async () => {
    const { session } = await createIntent("fixture-blocked-1");
    const { provider, calls } = mockProvider();
    const blocked = await provisionComputeSession(ownerId, session.sessionId, { provider });
    expect(blocked.state).toBe("authorization_pending");
    expect(calls.createComputer).toBe(0);
    const events = await db.select().from(computeSessionEventsTable).where(eq(computeSessionEventsTable.sessionDbId, blocked.id));
    expect(events.some((event) => event.eventType === "financial_authorization_blocked")).toBe(true);
  });

  it("enforces positive cost authorization and time-limited authorization before provider creation", async () => {
    const zero = await createComputeSessionIntent(ownerId, {
      businessId,
      workspaceId,
      profileKey: "standard_business_operations",
      idempotencyKey: "fixture-zero-cost",
      maximumAuthorizedCostMicros: "0",
      shutdownAllowanceMicros: "0",
    });
    const { provider: zeroProvider, calls: zeroCalls } = mockProvider();
    const zeroResult = await provisionComputeSession(ownerId, zero.session.sessionId, {
      provider: zeroProvider,
      financialAuthorizer: async () => ({ authorized: true, reason: "incorrectly broad test authorization" }),
    });
    expect(zeroResult.state).toBe("authorization_pending");
    expect(zeroCalls.createComputer).toBe(0);

    const expired = await createIntent("fixture-expired-cost");
    await db.update(computeSessionsTable)
      .set({ authorizationExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(computeSessionsTable.id, expired.session.id));
    const { provider: expiredProvider, calls: expiredCalls } = mockProvider();
    const expiredResult = await provisionComputeSession(ownerId, expired.session.sessionId, {
      provider: expiredProvider,
      financialAuthorizer: async () => ({ authorized: true, reason: "incorrectly broad test authorization" }),
    });
    expect(expiredResult.state).toBe("failed");
    expect(expiredResult.error).toContain("expired");
    expect(expiredCalls.createComputer).toBe(0);
  });

  it("provisions only through an injected successful authorization and serializes control actions", async () => {
    const { session } = await createIntent("fixture-control-1");
    const { provider, calls } = mockProvider({ commandDelayMs: 80 });
    const ready = await provisionComputeSession(ownerId, session.sessionId, {
      provider,
      financialAuthorizer: async () => ({ authorized: true, reason: "test reservation", reservationReference: "test-reservation", expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
    });
    expect(ready.state).toBe("ready");
    expect(ready.authorizationExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(calls.createComputer).toBe(1);
    expect(ready.providerComputerId).toBe(REF.providerComputerId);

    const command = { command: "echo", args: ["serialized"], timeoutMs: 1000, captureOutput: true };
    const firstAction = executeComputeAction(ownerId, session.sessionId, { kind: "command_execute", input: command }, { provider });
    await vi.waitFor(() => expect(calls.executeCommand).toBe(1));
    await expect(executeComputeAction(ownerId, session.sessionId, { kind: "command_execute", input: command }, { provider }))
      .rejects.toMatchObject({ code: "not_ready" });
    await expect(firstAction).resolves.toMatchObject({ exitCode: 0, stdout: "ran:echo" });
  });

  it("records redacted action input and honors explicit action idempotency", async () => {
    const { session } = await createIntent("fixture-idempotent-action");
    const { provider } = mockProvider();
    await provisionComputeSession(ownerId, session.sessionId, {
      provider,
      financialAuthorizer: async () => ({ authorized: true, reason: "test reservation" }),
    });
    const input = { command: "env", args: [], timeoutMs: 1000, captureOutput: true, env: { CUSTOM_TOKEN: "secret-value", NORMAL: "ok" } };
    const action = { kind: "command_execute" as const, input, actionId: "explicit-action-1" };
    const first = await executeComputeAction(ownerId, session.sessionId, action, { provider });
    const second = await executeComputeAction(ownerId, session.sessionId, action, { provider });
    expect(first).toMatchObject({ exitCode: 0 });
    expect(second).toMatchObject({ exitCode: 0 });
    const actions = await db.select().from(computeSessionActionsTable).where(eq(computeSessionActionsTable.actionId, "explicit-action-1"));
    expect(actions).toHaveLength(1);
    expect(JSON.stringify(actions[0]!.input)).toContain("[redacted]");
    expect(JSON.stringify(actions[0]!.input)).not.toContain("secret-value");
  });

  it("enqueues compute execution in the existing durable runtime rather than a competing queue", async () => {
    const started = await startComputeWorkflow(ownerId, {
      objective: "Prepare a small business artifact",
      businessId,
      workspaceId,
      profileKey: "standard_business_operations",
      idempotencyKey: "fixture-runtime-intent",
      maximumAuthorizedCostMicros: "1000000",
      shutdownAllowanceMicros: "100000",
      runAfterMs: 60_000,
    });
    expect(started.jobId).toBeTruthy();
    expect(started.session.authorizationExpiresAt).toBeNull();
    const [job] = await db.select().from(runtimeJobsTable).where(eq(runtimeJobsTable.jobId, started.jobId!));
    expect(job).toMatchObject({ jobType: "compute_execute_task", userId: ownerId, businessId, status: "queued" });
    expect(job!.payload).toMatchObject({ sessionId: started.session.sessionId, objective: "Prepare a small business artifact", releaseOnComplete: true });
    expect(job!.runAfter.getTime()).toBeGreaterThan(Date.now() + 30_000);
    const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.sessionId, started.session.sessionId));
    expect(session!.runtimeJobId).toBe(started.jobId);
  });

  it("runs a bounded real-provider contract cycle and delivers artifacts into the canonical workspace", async () => {
    const { session } = await createIntent("fixture-cycle-1");
    const { provider, filesFor } = mockProvider();
    await provisionComputeSession(ownerId, session.sessionId, {
      provider,
      financialAuthorizer: async () => ({ authorized: true, reason: "test reservation" }),
    });
    const content = Buffer.from("verified compute artifact").toString("base64");
    const decisions: ComputeDecision[] = [
      { type: "file_write", reason: "create requested report", path: "/workspace/report.txt", contentBase64: content, overwrite: false },
      { type: "artifact", reason: "preserve result outside the virtual computer", path: "/workspace/report.txt", artifactType: "report" },
      { type: "done", summary: "report created and preserved" },
    ];
    let index = 0;
    const result = await runComputeExecutionCycle({
      userId: ownerId,
      sessionId: session.sessionId,
      objective: "Create and preserve a small report",
      provider,
      decide: async () => decisions[Math.min(index++, decisions.length - 1)]!,
    });
    expect(result).toMatchObject({ status: "completed", summary: "report created and preserved" });
    expect(result.steps).toHaveLength(3);
    expect(filesFor("computer-1").get("/workspace/report.txt")?.toString()).toBe("verified compute artifact");

    const [sessionRow] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.sessionId, session.sessionId));
    const artifacts = await db.select().from(computeSessionArtifactsTable).where(eq(computeSessionArtifactsTable.sessionDbId, sessionRow!.id));
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({ businessId, workspaceId, path: "/workspace/report.txt", preservedOutsideCompute: true });
    const [asset] = await db.select().from(projectAssets).where(eq(projectAssets.id, artifacts[0]!.projectAssetId!));
    expect(asset).toMatchObject({ businessId, workspaceId, assetName: "report.txt", assetStatus: "active" });
    const [generated] = await db.select().from(generatedFilesTable).where(eq(generatedFilesTable.id, (artifacts[0]!.metadata as { generatedFileId: number }).generatedFileId));
    expect(Buffer.from(generated!.content, "base64").toString()).toBe("verified compute artifact");
    const knowledge = await db.select().from(ashKnowledgeEntriesTable).where(and(
      eq(ashKnowledgeEntriesTable.userId, ownerId),
      eq(ashKnowledgeEntriesTable.businessId, businessId),
    ));
    expect(knowledge.some((entry) => Array.isArray(entry.tags) && (entry.tags as unknown[]).includes("nexus-compute") && entry.scope === "business")).toBe(true);
  });

  it("terminates temporary compute resources after a completed synchronous workflow", async () => {
    const created = await createIntent("fixture-autorelease");
    const { provider } = mockProvider();
    const result = await executeComputeWorkflow(ownerId, {
      sessionId: created.session.sessionId,
      objective: "Observe the screen and finish",
    }, {
      provider,
      financialAuthorizer: async () => ({ authorized: true, reason: "test reservation" }),
      decide: async () => ({ type: "done", summary: "screen observed; no action needed" }),
    });
    expect(result.status).toBe("completed");
    expect(result.resourceRelease).toBe("terminated");
    const [session] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.sessionId, created.session.sessionId));
    expect(session!.state).toBe("terminated");
    expect(session!.terminatedAt).toBeTruthy();
  });

  it("supports suspension, resumption, recovery and termination lifecycle contracts", async () => {
    const { session } = await createIntent("fixture-lifecycle");
    const { provider } = mockProvider();
    const financialAuthorizer = async () => ({ authorized: true, reason: "test reservation" });
    await provisionComputeSession(ownerId, session.sessionId, { provider, financialAuthorizer });
    expect((await lifecycleComputeSession(ownerId, session.sessionId, "suspend", { provider })).state).toBe("suspended");
    expect((await lifecycleComputeSession(ownerId, session.sessionId, "resume", { provider })).state).toBe("ready");
    expect((await lifecycleComputeSession(ownerId, session.sessionId, "recover", { provider })).state).toBe("ready");
    const terminated = await lifecycleComputeSession(ownerId, session.sessionId, "terminate", { provider });
    expect(terminated.state).toBe("terminated");
    expect(terminated.terminatedAt).toBeTruthy();
  });

  it("escalates after bounded consecutive action failures instead of retrying indefinitely", async () => {
    const { session } = await createIntent("fixture-escalation");
    const { provider } = mockProvider();
    await provisionComputeSession(ownerId, session.sessionId, {
      provider,
      financialAuthorizer: async () => ({ authorized: true, reason: "test reservation" }),
    });
    (provider.executeCommand as unknown as { mockRejectedValue: (error: Error) => void }).mockRejectedValue(new Error("provider action failed"));
    const result = await runComputeExecutionCycle({
      userId: ownerId,
      sessionId: session.sessionId,
      objective: "Retry a failing command",
      provider,
      maxSteps: 10,
      decide: async () => ({ type: "command", reason: "test failure handling", command: "false", args: [], timeoutSeconds: 1 }),
    });
    expect(result.status).toBe("failed");
    expect(result.summary).toContain("Escalated after 3 consecutive");
    expect(result.steps).toHaveLength(3);
  });

  it("resumes interrupted provisioning without creating a duplicate provider computer", async () => {
    const { session } = await createIntent("fixture-provision-recovery");
    const { provider, calls } = mockProvider();
    const originalStart = provider.startComputer.bind(provider);
    let failStart = true;
    provider.startComputer = async (reference) => {
      if (failStart) {
        failStart = false;
        throw new Error("transient provider start failure");
      }
      return originalStart(reference);
    };
    const financialAuthorizer = async () => ({ authorized: true, reason: "test reservation" });
    await expect(provisionComputeSession(ownerId, session.sessionId, { provider, financialAuthorizer })).rejects.toThrow(/transient provider start failure/);
    const [interrupted] = await db.select().from(computeSessionsTable).where(eq(computeSessionsTable.sessionId, session.sessionId));
    expect(interrupted!.state).toBe("recovery_required");
    const recovered = await provisionComputeSession(ownerId, session.sessionId, { provider, financialAuthorizer });
    expect(recovered.state).toBe("ready");
    expect(calls.createComputer).toBe(1);
  });

  it("fails closed before provisioning through the workflow when credits are unavailable", async () => {
    const created = await createIntent("fixture-workflow-blocked");
    const { provider, calls } = mockProvider();
    const result = await executeComputeWorkflow(ownerId, {
      sessionId: created.session.sessionId,
      objective: "Attempt blocked compute work",
    }, { provider });
    expect(result.status).toBe("failed");
    expect(result.summary).toContain("credit reservation");
    expect(calls.createComputer).toBe(0);
  });

  it("keeps concurrent business compute sessions independently scoped", async () => {
    const [secondBusiness] = await db.insert(businessesTable).values({ ownerId, name: "NEXUS compute second business", businessType: "ecommerce" }).returning({ id: businessesTable.id });
    const [secondWorkspace] = await db.insert(businessWorkspaces).values({ userId: ownerId, businessId: secondBusiness!.id, workspaceName: "NEXUS second workspace", workspaceType: "business" }).returning({ id: businessWorkspaces.id });
    const firstIntent = await createComputeSessionIntent(ownerId, {
      businessId,
      workspaceId,
      profileKey: "standard_business_operations",
      idempotencyKey: "fixture-concurrent-a",
      maximumAuthorizedCostMicros: "1000000",
      shutdownAllowanceMicros: "100000",
    });
    const secondIntent = await createComputeSessionIntent(ownerId, {
      businessId: secondBusiness!.id,
      workspaceId: secondWorkspace!.id,
      profileKey: "standard_business_operations",
      idempotencyKey: "fixture-concurrent-b",
      maximumAuthorizedCostMicros: "1000000",
      shutdownAllowanceMicros: "100000",
    });
    const { provider, filesFor } = mockProvider();
    const financialAuthorizer = async () => ({ authorized: true, reason: "test reservation" });
    const [firstReady, secondReady] = await Promise.all([
      provisionComputeSession(ownerId, firstIntent.session.sessionId, { provider, financialAuthorizer }),
      provisionComputeSession(ownerId, secondIntent.session.sessionId, { provider, financialAuthorizer }),
    ]);
    expect(firstReady.providerComputerId).not.toBe(secondReady.providerComputerId);
    expect(firstReady.businessId).toBe(businessId);
    expect(secondReady.businessId).toBe(secondBusiness!.id);

    await Promise.all([
      executeComputeAction(ownerId, firstIntent.session.sessionId, {
        kind: "file_operate",
        input: { kind: "write", path: "/workspace/shared-name.txt", contentBase64: Buffer.from("business-a").toString("base64"), overwrite: false },
      }, { provider }),
      executeComputeAction(ownerId, secondIntent.session.sessionId, {
        kind: "file_operate",
        input: { kind: "write", path: "/workspace/shared-name.txt", contentBase64: Buffer.from("business-b").toString("base64"), overwrite: false },
      }, { provider }),
    ]);
    expect(filesFor(firstReady.providerComputerId!).get("/workspace/shared-name.txt")?.toString()).toBe("business-a");
    expect(filesFor(secondReady.providerComputerId!).get("/workspace/shared-name.txt")?.toString()).toBe("business-b");
    await expect(executeComputeAction(attackerId, firstIntent.session.sessionId, {
      kind: "file_operate",
      input: { kind: "read", path: "/workspace/shared-name.txt", maxBytes: 100 },
    }, { provider })).rejects.toMatchObject({ code: "not_found" });
  });

  it("registers the governed ASH compute tool without making live compute look operational", async () => {
    expect(checkToolArgs("compute", { operation: "capabilities" })).toMatchObject({ ok: true });
    expect(MISSION_TOOL_NAMES).toContain("compute");
    const tool = getTool("compute");
    expect(tool?.actionKind?.({ operation: "capabilities" })).toBe("read");
    expect(tool?.actionKind?.({ operation: "start" })).toBe("spend");
    const capabilities = await tool!.run!(ownerId, { operation: "capabilities" }) as Record<string, unknown>;
    expect(capabilities.liveComputeActivated).toBe(false);
    expect(String(capabilities.importantBoundary)).toContain("blocked");
    expect(computeDecisionSchema.safeParse({ type: "shell", command: "rm -rf /" }).success).toBe(false);
  });
});
