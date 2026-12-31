import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async (hostname: string) => {
    if (hostname.endsWith(".test")) return [{ address: "127.0.0.1", family: 4 }];
    return [{ address: "93.184.216.34", family: 4 }];
  }),
}));
vi.mock("../lib/connectors/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/ssrf-guard")>();
  const reservedTestHost = (url: string) => {
    try { return new URL(url).hostname.endsWith(".test"); } catch { return false; }
  };
  return {
    ...actual,
    isPublicAddress: (address: string) => address === "127.0.0.1" || actual.isPublicAddress(address),
    isBlockedUrl: (url: string) => (reservedTestHost(url) ? false : actual.isBlockedUrl(url)),
  };
});

import { businessesTable, computerBrowserEvents, computerBrowserSessions, db, deviceControlAgents, deviceControlPermissionProfiles, deviceControlSessions as deviceControlSessionRows, deviceIdentities, usersTable } from "@workspace/db";
import { closeBrowser, getExecutablePath } from "../lib/browser/crawler";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { invokeBrain } from "../lib/cognitive-foundation/brain-invocation";
import { computerBrowserBrainImplementation, type ComputerBrowserOutput } from "../lib/cognitive-foundation/engineering-brain-implementations";
import { completeDeviceControlJob, pollDeviceControlJobs } from "../lib/device-control";
import {
  closeComputerBrowserRuntimes,
  createComputerBrowserSession,
  dropComputerBrowserRuntimeForRecovery,
  executeComputerBrowserTask,
  getComputerBrowserSessionState,
  subscribeComputerBrowserEvents,
  transitionComputerBrowserSession,
} from "../lib/computer-browser-operation";

let fixtureServer: http.Server;
let fixturePort = 0;
let ownerId = 0;
let otherUserId = 0;
let businessId = 0;

const fixtureHtml = `<!doctype html><html><head><title>Phase14 Controlled Fixture</title><meta charset="utf-8"></head><body>
  <h1>Controlled browser session fixture</h1>
  <button id="action" aria-label="Run controlled action" onclick="document.body.insertAdjacentHTML('beforeend','<div>Action clicked</div>')">Run action</button>
  <form onsubmit="event.preventDefault();document.body.insertAdjacentHTML('beforeend','<div>Form submitted successfully</div>')">
    <input id="name" name="name" aria-label="Operator name">
    <select id="choice" aria-label="Choice"><option value="alpha">Alpha</option><option value="beta">Beta</option></select>
    <button id="submit" type="submit">Submit</button>
  </form>
  <div style="height:1600px">spacer</div>
</body></html>`;

beforeAll(async () => {
  initializeCognitiveFoundation();
  fixtureServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" }).end(fixtureHtml);
  });
  await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
  fixturePort = (fixtureServer.address() as AddressInfo).port;
  const [owner] = await db.insert(usersTable).values({
    email: `phase14-owner-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1000,
  }).returning({ id: usersTable.id });
  ownerId = owner!.id;
  const [other] = await db.insert(usersTable).values({
    email: `phase14-other-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1000,
  }).returning({ id: usersTable.id });
  otherUserId = other!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: `Phase14 controlled business ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled validation",
    status: "active",
  }).returning({ id: businessesTable.id });
  businessId = business!.id;
}, 60_000);

afterAll(async () => {
  await closeComputerBrowserRuntimes().catch(() => undefined);
  await closeBrowser().catch(() => undefined);
  if (fixtureServer) {
    fixtureServer.closeAllConnections();
    await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
  }
});

describe("ASCENSION Phase 14 computer and browser operation", () => {
  it.skipIf(!getExecutablePath() || !existsSync(getExecutablePath()!))("establishes, observes, executes, checkpoints, recovers, intervenes and terminates controlled browser work", async () => {
    const startUrl = `http://fixture.test:${fixturePort}/`;
    const sessionKey = `p14-session-${randomUUID()}`;
    const created = await createComputerBrowserSession(ownerId, {
      executionPlane: "server_browser",
      startUrl,
      businessId,
      expiresInMinutes: 30,
      idempotencyKey: sessionKey,
    });
    expect(created.duplicate).toBe(false);
    const session = created.session as Record<string, any>;
    expect(session).toMatchObject({ executionPlane: "server_browser", status: "active", businessId });
    expect(session.currentUrl).toBe(startUrl);
    expect(session.viewportVisibility).toMatchObject({ dom: true, accessibilityTree: true, rawScreenshotExposed: false });
    const sessionId = String(session.sessionId);

    await expect(getComputerBrowserSessionState(otherUserId, sessionId)).rejects.toMatchObject({ status: 404 });

    const duplicate = await createComputerBrowserSession(ownerId, {
      executionPlane: "server_browser",
      startUrl,
      businessId,
      expiresInMinutes: 30,
      idempotencyKey: sessionKey,
    });
    expect(duplicate.duplicate).toBe(true);
    await expect(createComputerBrowserSession(ownerId, {
      executionPlane: "server_browser",
      startUrl: `${startUrl}changed`,
      businessId,
      expiresInMinutes: 30,
      idempotencyKey: sessionKey,
    })).rejects.toMatchObject({ code: "idempotency_conflict" });

    const firstTaskKey = `p14-task-${randomUUID()}`;
    const first = await executeComputerBrowserTask(ownerId, sessionId, {
      objective: "Verify a controlled form workflow in an authorized browser session",
      idempotencyKey: firstTaskKey,
      steps: [
        { type: "read_page" },
        { type: "inspect_page_structure" },
        { type: "identify_elements", selector: "button,input,select" },
        { type: "click", selector: "#missing-action", fallbackSelectors: ["#action"], expectText: "Action clicked" },
        { type: "type_text", selector: "#name", value: "Controlled operator" },
        { type: "select_option", selector: "#choice", option: "Beta" },
        { type: "complete_form", fields: { "#name": "Controlled operator" }, submitSelector: "#submit", expectText: "Form submitted successfully" },
        { type: "capture_screenshot" },
      ],
    });
    expect(first.status).toBe("completed");
    expect(first.stepsCompleted).toBe(8);
    expect(first.recoveredFromInterfaceChange).toBe(true);
    expect(first.finalInterface).toMatchObject({ url: startUrl, title: "Phase14 Controlled Fixture" });
    expect((first.finalInterface as any).accessibilityTreeSha256).toBeTruthy();
    expect((first.finalInterface as any).visualEvidenceSha256).toBeTruthy();
    expect((first.finalInterface as any).interactiveElementCount).toBeGreaterThan(0);
    expect((first.finalInterface as any).visualViewport.width).toBeGreaterThan(0);
    expect((first.evidence as any[]).some((row) => row.visualChangeDetected === true)).toBe(true);

    const duplicateTask = await executeComputerBrowserTask(ownerId, sessionId, {
      objective: "Verify a controlled form workflow in an authorized browser session",
      idempotencyKey: firstTaskKey,
      steps: [
        { type: "read_page" },
        { type: "inspect_page_structure" },
        { type: "identify_elements", selector: "button,input,select" },
        { type: "click", selector: "#missing-action", fallbackSelectors: ["#action"], expectText: "Action clicked" },
        { type: "type_text", selector: "#name", value: "Controlled operator" },
        { type: "select_option", selector: "#choice", option: "Beta" },
        { type: "complete_form", fields: { "#name": "Controlled operator" }, submitSelector: "#submit", expectText: "Form submitted successfully" },
        { type: "capture_screenshot" },
      ],
    });
    expect(duplicateTask.duplicate).toBe(true);
    await expect(executeComputerBrowserTask(ownerId, sessionId, {
      objective: "Verify a controlled form workflow in an authorized browser session",
      idempotencyKey: firstTaskKey,
      steps: [{ type: "wait", ms: 10 }],
    })).rejects.toMatchObject({ code: "idempotency_conflict" });

    const stateAfterFirst = await getComputerBrowserSessionState(ownerId, sessionId);
    expect(stateAfterFirst.visibility).toMatchObject({ liveStructuredStateAvailable: true, rawScreenshotExposed: false });
    expect((stateAfterFirst.events as any[]).map((row) => row.eventType)).toEqual(expect.arrayContaining(["session_established", "task_started", "task_step_verified", "task_completed"]));

    const [sessionRow] = await db.select().from(computerBrowserSessions).where(eq(computerBrowserSessions.sessionId, sessionId)).limit(1);
    expect(sessionRow).toBeTruthy();
    await dropComputerBrowserRuntimeForRecovery(sessionRow!.id);
    const recovered = await executeComputerBrowserTask(ownerId, sessionId, {
      objective: "Verify checkpoint recovery after browser runtime interruption",
      steps: [{ type: "wait", ms: 25 }, { type: "read_page" }],
    });
    expect(recovered.status).toBe("completed");
    const [recoveredRow] = await db.select().from(computerBrowserSessions).where(eq(computerBrowserSessions.sessionId, sessionId)).limit(1);
    expect(recoveredRow!.recoveryCount).toBe(1);
    const recoveryEvents = await db.select().from(computerBrowserEvents).where(eq(computerBrowserEvents.sessionDbId, sessionRow!.id));
    expect(recoveryEvents.map((row) => row.eventType)).toContain("session_recovered");

    const failed = await executeComputerBrowserTask(ownerId, sessionId, {
      objective: "Verify failure closes into human intervention instead of continuing blindly",
      steps: [{ type: "click", selector: "#definitely-missing", expectText: "Impossible outcome" }],
    });
    expect(failed.status).toBe("failed");
    expect((failed.session as any).status).toBe("awaiting_human");
    await expect(executeComputerBrowserTask(ownerId, sessionId, {
      objective: "This must not execute while intervention is pending",
      steps: [{ type: "wait", ms: 10 }],
    })).rejects.toMatchObject({ code: "human_intervention_required" });
    await expect(transitionComputerBrowserSession(ownerId, sessionId, "resolve_intervention", { idempotencyKey: `p14-resolve-no-review-${randomUUID()}` })).rejects.toMatchObject({ code: "human_review_required" });
    const resolved = await transitionComputerBrowserSession(ownerId, sessionId, "resolve_intervention", {
      idempotencyKey: `p14-resolve-${randomUUID()}`,
      humanReviewed: true,
      reason: "Controlled test human review completed",
    });
    expect((resolved.session as any).status).toBe("active");

    const streamedEvents: string[] = [];
    const unsubscribe = subscribeComputerBrowserEvents(sessionRow!.id, (event) => {
      streamedEvents.push(String(event.eventType));
    });
    const paused = await transitionComputerBrowserSession(ownerId, sessionId, "pause", { idempotencyKey: `p14-pause-${randomUUID()}` });
    unsubscribe();
    expect((paused.session as any).status).toBe("paused");
    expect(streamedEvents).toContain("session_paused");
    await expect(executeComputerBrowserTask(ownerId, sessionId, {
      objective: "Paused sessions must not execute",
      steps: [{ type: "wait", ms: 10 }],
    })).rejects.toMatchObject({ code: "session_inactive" });
    const resumed = await transitionComputerBrowserSession(ownerId, sessionId, "resume", { idempotencyKey: `p14-resume-${randomUUID()}` });
    expect((resumed.session as any).status).toBe("active");

    const immutableEvent = recoveryEvents[0]!;
    await expect(db.update(computerBrowserEvents).set({ summary: "tampered" }).where(eq(computerBrowserEvents.id, immutableEvent.id))).rejects.toThrow();
    const afterImmutable = await db.select().from(computerBrowserEvents).where(eq(computerBrowserEvents.id, immutableEvent.id)).limit(1);
    expect(afterImmutable[0]!.summary).toBe(immutableEvent.summary);

    const terminated = await transitionComputerBrowserSession(ownerId, sessionId, "terminate", {
      idempotencyKey: `p14-terminate-${randomUUID()}`,
      reason: "Controlled validation complete",
    });
    expect((terminated.session as any).status).toBe("terminated");
  }, 120_000);


  it.skipIf(!getExecutablePath() || !existsSync(getExecutablePath()!))("exposes the persistent lifecycle through the Computer and Browser Brain", async () => {
    const startUrl = `http://fixture.test:${fixturePort}/`;
    const implementation = computerBrowserBrainImplementation();
    const result = await invokeBrain(implementation, {
      operation: "operate_persistent_computer_browser_session",
      userId: ownerId,
      businessId,
      startUrl,
      objective: "Operate a persistent controlled browser session through the brain boundary",
      idempotencyKey: `p14-brain-${randomUUID()}`,
      steps: [
        { type: "read_page" },
        { type: "identify_elements", selector: "button,input,select" },
        { type: "click", selector: "#action", expectText: "Action clicked" },
        { type: "capture_screenshot" },
      ],
    }, {
      task: {
        taskId: randomUUID(),
        tenantId: ownerId,
        userId: ownerId,
        assignedBrainId: implementation.definition.name,
        taskClassification: "authorized-browser-operation",
        objective: "Phase 14 persistent computer/browser validation",
        authority: {
          permissions: ["brain:computer-browser-brain"],
          approvalIds: [],
          maxCostMicros: 0,
          externalSideEffectsAllowed: false,
          destructiveActionsAllowed: false,
          financialActionsAllowed: false,
          productionActionsAllowed: false,
        },
      },
      trustedUserId: ownerId,
      trustedTenantId: ownerId,
    });
    expect(result.status, result.error?.message).toBe("completed");
    expect(result.output as ComputerBrowserOutput).toMatchObject({
      operation: "operate_persistent_computer_browser_session",
      browserStatus: "completed",
      persistentSession: true,
      liveVisibilityAvailable: true,
      accessibilityEvidenceVerified: true,
      visualEvidenceVerified: true,
      captchaBypassed: false,
      accessControlBypassed: false,
      credentialMaterialExposed: false,
    });
  }, 90_000);


  it("links an authorized device-control session and completes a bounded computer task through the existing agent path", async () => {
    const unique = randomUUID().replace(/-/g, "");
    const [device] = await db.insert(deviceIdentities).values({
      deviceId: `p14-device-${unique}`,
      userId: ownerId,
      name: `Phase14 controlled desktop ${unique.slice(0, 8)}`,
      surface: "desktop",
      scopes: ["desktop.control"],
      idempotencyKey: `p14-device-${unique}`,
    }).returning();
    expect(device).toBeTruthy();
    await db.insert(deviceControlPermissionProfiles).values({
      profileId: `p14-profile-${unique}`,
      userId: ownerId,
      deviceDbId: device!.id,
      accessLevel: 2,
      permissions: { business_device_usage: true },
      businessAssignments: [businessId],
      requireInteractiveApproval: false,
      idempotencyKey: `p14-profile-${unique}`,
    });
    const agentSecret = `dca_${createHash("sha256").update(unique).digest("hex")}`;
    const [agent] = await db.insert(deviceControlAgents).values({
      agentId: `p14-agent-${unique}`,
      userId: ownerId,
      deviceDbId: device!.id,
      name: `Phase14 controlled agent ${unique.slice(0, 8)}`,
      secretHash: createHash("sha256").update(agentSecret).digest("hex"),
      status: "active",
    }).returning();
    const [deviceSession] = await db.insert(deviceControlSessionRows).values({
      sessionId: `p14-dcs-${unique}`,
      userId: ownerId,
      businessId,
      deviceDbId: device!.id,
      agentDbId: agent!.id,
      accessLevel: 2,
      status: "active",
      idempotencyKey: `p14-dcs-${unique}`,
    }).returning();

    const linked = await createComputerBrowserSession(ownerId, {
      executionPlane: "device_agent",
      deviceControlSessionId: deviceSession!.sessionId,
      businessId,
      idempotencyKey: `p14-device-session-${unique}`,
    });
    expect((linked.session as any).executionPlane).toBe("device_agent");
    const delegated = await executeComputerBrowserTask(ownerId, (linked.session as any).sessionId, {
      objective: "Collect bounded system information through the existing controlled desktop path",
      actionType: "system_info",
      payload: {},
      idempotencyKey: `p14-system-info-${unique}`,
    });
    expect(delegated).toMatchObject({ delegated: true, deviceControlAuthoritative: true, executionPlane: "device_agent" });
    const createdJob = (delegated.result as any).job;
    expect(createdJob.status).toBe("queued");

    const claimed = await pollDeviceControlJobs(agent);
    expect((claimed as any).error).toBeUndefined();
    expect((claimed as any).job?.jobId).toBe(createdJob.jobId);
    const completed = await completeDeviceControlJob(agent, createdJob.jobId, {
      status: "succeeded",
      result: { systemInfo: "controlled-fixture", simulatedAgent: true },
    });
    expect((completed as any).error).toBeUndefined();
    expect((completed as any).job.status).toBe("succeeded");

    const state = await getComputerBrowserSessionState(ownerId, (linked.session as any).sessionId);
    expect((state.events as any[]).map((row) => row.eventType)).toContain("device_task_delegated");
    const [controlSessionAfter] = await db.select().from(deviceControlSessionRows).where(eq(deviceControlSessionRows.id, deviceSession!.id)).limit(1);
    expect((controlSessionAfter!.currentActivity as any).resultStatus).toBe("succeeded");
  }, 60_000);
});
