import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "127.0.0.1", family: 4 }]),
}));
vi.mock("../lib/connectors/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/ssrf-guard")>();
  const fixture = (url: string) => {
    try { return ["fixture.test", "search.fixture.test"].includes(new URL(url).hostname); } catch { return false; }
  };
  return {
    ...actual,
    isPublicAddress: (address: string) => address === "127.0.0.1" || actual.isPublicAddress(address),
    isBlockedUrl: (url: string) => (fixture(url) ? false : actual.isBlockedUrl(url)),
  };
});

import app from "../app";
import {
  db,
  businessesTable,
  deviceControlAgents,
  deviceControlApprovalRequests,
  deviceControlAuditEvents,
  deviceControlCapabilityManifests,
  deviceControlJobs,
  deviceControlPairingCodes,
  deviceControlPermissionProfiles,
  deviceControlSessions,
  deviceControlStates,
  deviceIdentities,
  userCredentialsTable,
  usersTable,
} from "@workspace/db";
import { closeBrowser, getExecutablePath } from "../lib/browser/crawler";
import { encrypt } from "../lib/crypto";

let ownerId: number;
let otherId: number;
let businessId: number;
const secret = () => process.env.SESSION_SECRET!;
const token = async (userId: number) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
};
const as = async (userId: number) => ({ Authorization: await token(userId) });

async function registerDesktop(key: string) {
  const response = await request(app).post("/api/devices/register").set(await as(ownerId)).send({
    name: `Phase37 desktop ${key}`,
    surface: "desktop",
    scopes: ["conversation.read", "desktop.control"],
    idempotencyKey: key,
  });
  expect(response.status).toBe(201);
  return response.body.device;
}

async function pairAgent(deviceId: string, key: string) {
  const pairing = await request(app).post("/api/devices/control/pairing-codes").set(await as(ownerId)).send({ deviceId });
  expect(pairing.status).toBe(201);
  const paired = await request(app).post("/api/devices/control/agent/pair").send({
    code: pairing.body.pairingCode.code,
    deviceId,
    name: `Phase37 agent ${key}`,
  });
  expect(paired.status).toBe(201);
  return paired.body.agent;
}

const broadPermissions = {
  screen_viewing: true,
  screen_recording: { enabled: true },
  mouse_control: true,
  keyboard_control: true,
  application_launch: true,
  browser_navigation: true,
  search_engine_access: true,
  website_interaction: true,
  external_account_operation: { enabled: true, approvalRequired: true },
  file_read: true,
  file_create: true,
  file_edit: true,
  file_move: true,
  file_download: true,
  file_upload: true,
  terminal_command: true,
  software_installation: { enabled: false },
  network_access: true,
  background_execution: true,
  scheduled_execution: true,
  business_device_usage: true,
};

async function configurePermissions(deviceId: string, key: string, accessLevel = 2) {
  const response = await request(app).put(`/api/devices/${deviceId}/control/permissions`).set(await as(ownerId)).send({
    accessLevel,
    permissions: broadPermissions,
    allowedApplications: ["notepad.exe", "code.exe"],
    allowedFolders: ["C:\\ash-sandbox"],
    allowedDomains: ["fixture.test", "example.com"],
    businessAssignments: [businessId],
    projectAssignments: ["builder-project-1"],
    maxSessionMinutes: 60,
    metadata: { test: key },
    idempotencyKey: key,
  });
  expect(response.status).toBe(200);
  return response.body.profile;
}

async function approveAndRun(agent: any, job: any, result: Record<string, unknown>) {
  if (job.status === "awaiting_approval") {
    const approvals = await request(app).get("/api/devices/control/approvals?status=pending").set(await as(ownerId));
    expect(approvals.status).toBe(200);
    const approval = approvals.body.approvals.find((row: any) => row.jobDbId === job.id);
    expect(approval).toBeTruthy();
    const approved = await request(app).post(`/api/devices/control/approvals/${approval.approvalId}/approve`).set(await as(ownerId)).send({ idempotencyKey: `approve-${job.jobId}` });
    expect(approved.status).toBe(200);
    expect(approved.body.job.status).toBe("queued");
  }
  const auth = { Authorization: `Bearer ${agent.token}` };
  const poll = await request(app).post("/api/devices/control/agent/poll").set(auth).send({});
  expect(poll.status).toBe(200);
  expect(poll.body.job?.jobId).toBe(job.jobId);
  const completed = await request(app).post(`/api/devices/control/agent/jobs/${job.jobId}/result`).set(auth).send({ status: "succeeded", result });
  expect(completed.status).toBe(200);
  expect(completed.body.job.status).toBe("succeeded");
  return completed.body.job;
}

const browserFileRoot = path.join(os.tmpdir(), "ash-browser-intelligence-files");
const uploadFixturePath = path.join(browserFileRoot, `p37-upload-${process.pid}.txt`);
const downloadFixturePath = path.join(browserFileRoot, `p37-download-${process.pid}.txt`);
let fixturePort = 0;
const fixtureServer = http.createServer((req, res) => {
  if (req.url?.startsWith("/search")) {
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><html><head><title>Fixture Search</title></head><body>
      <h1>Research results</h1><form><input aria-label="Search query" name="q"><button>Search</button></form><article>Verified isolated research result for online business automation</article>
    </body></html>`);
    return;
  }
  if (req.url === "/account") {
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><html><head><title>Phase37 Account Sign In</title></head><body>
      <h1>Authorized test account sign in</h1>
      <form method="post" action="/account/dashboard">
        <input id="account-email" name="email" type="email" aria-label="Account email">
        <input id="account-password" name="password" type="password" aria-label="Account password">
        <button id="account-signin" type="submit">Sign in</button>
      </form>
    </body></html>`);
    return;
  }
  if (req.url === "/account/dashboard" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const params = new URLSearchParams(body);
      const authorized = params.get("email") === "p37-account-user@example.com" && params.get("password") === "p37-account-pass";
      if (!authorized) {
        res.writeHead(403, { "Content-Type": "text/html" }).end("<html><body>Sign in failed</body></html>");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><html><head><title>Phase37 Account Dashboard</title></head><body>
        <h1>Authorized test account dashboard</h1>
        <button id="account-action" onclick="document.body.insertAdjacentHTML('beforeend','<div>Account operation completed</div>')">Run account operation</button>
      </body></html>`);
    });
    return;
  }
  if (req.url === "/download") {
    res.writeHead(200, { "Content-Type": "text/plain", "Content-Disposition": "attachment; filename=fixture.txt" }).end("fixture download");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><html><head><title>Phase37 Fixture</title></head><body>
    <h1>Browser fixture home</h1>
    <button id="action" onclick="document.body.insertAdjacentHTML('beforeend','<div>Action clicked</div>')">Run action</button>
    <form onsubmit="event.preventDefault();document.body.insertAdjacentHTML('beforeend','<div>Form submitted successfully</div>')">
      <input id="name" name="name" aria-label="Name">
      <input id="email" name="email" aria-label="Email">
      <select id="choice"><option value="alpha">Alpha</option><option value="beta">Beta</option></select>
      <button id="submit" type="submit">Submit</button>
    </form>
    <input id="upload" type="file">
    <a id="download-link" href="/download">Download</a>
    <div style="height:1600px">spacer</div>
  </body></html>`);
});

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p37_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p37_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values({ ownerId, name: "Phase37 scoped business", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = businesses[0]!.id;
  const credentialMetadata = JSON.stringify({ ashBrowserAuthorized: true, browserHosts: ["fixture.test"], businessIds: [businessId] });
  await db.insert(userCredentialsTable).values([
    { userId: ownerId, credentialKey: "P37_TEST_ACCOUNT_EMAIL", encryptedValue: encrypt("p37-account-user@example.com"), status: "connected", metadata: credentialMetadata },
    { userId: ownerId, credentialKey: "P37_TEST_ACCOUNT_PASSWORD", encryptedValue: encrypt("p37-account-pass"), status: "connected", metadata: credentialMetadata },
  ]);
  mkdirSync(browserFileRoot, { recursive: true });
  writeFileSync(uploadFixturePath, "phase37 authorized upload fixture");
  await new Promise<void>((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
  fixturePort = (fixtureServer.address() as AddressInfo).port;
}, 120_000);

afterAll(async () => {
  fixtureServer.closeAllConnections();
  await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
  await closeBrowser();
  const userIds = [ownerId, otherId];
  await db.delete(deviceControlAuditEvents).where(inArray(deviceControlAuditEvents.userId, userIds));
  await db.delete(deviceControlApprovalRequests).where(inArray(deviceControlApprovalRequests.userId, userIds));
  await db.delete(deviceControlJobs).where(inArray(deviceControlJobs.userId, userIds));
  await db.delete(deviceControlSessions).where(inArray(deviceControlSessions.userId, userIds));
  await db.delete(deviceControlCapabilityManifests).where(inArray(deviceControlCapabilityManifests.userId, userIds));
  await db.delete(deviceControlPermissionProfiles).where(inArray(deviceControlPermissionProfiles.userId, userIds));
  await db.delete(deviceControlAgents).where(inArray(deviceControlAgents.userId, userIds));
  await db.delete(deviceControlPairingCodes).where(inArray(deviceControlPairingCodes.userId, userIds));
  await db.delete(deviceControlStates).where(inArray(deviceControlStates.userId, userIds));
  await db.delete(deviceIdentities).where(inArray(deviceIdentities.userId, userIds));
  await db.delete(businessesTable).where(eq(businessesTable.ownerId, ownerId));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
});

describe("Phase 37 device permissions and governed computer control", () => {
  it("provides the Device Control Center metadata and execution routing contract", async () => {
    const metadata = await request(app).get("/api/devices/control/metadata").set(await as(ownerId));
    expect(metadata.status).toBe(200);
    expect(metadata.body.contractVersion).toBe("device-browser-control/v1");
    expect(metadata.body.accessLevels).toEqual([0, 1, 2, 3, 4]);
    expect(metadata.body.permissionKeys).toEqual(expect.arrayContaining(["screen_viewing", "mouse_control", "keyboard_control", "terminal_command", "business_device_usage"]));
    expect(metadata.body.actions).toEqual(expect.arrayContaining(["observe_screen", "mouse_click", "keyboard_type", "read_file", "create_file", "edit_file", "execute_terminal", "browser_workflow"]));
    expect(metadata.body.observationLoop).toEqual(["observe", "understand", "plan", "authorize", "act", "verify", "continue"]);
    expect(metadata.body.securityBoundaries.noCredentialMaterialInJobs).toBe(true);

    const route = await request(app).post("/api/devices/control/route").set(await as(ownerId)).send({
      task: "Synchronize an authorized store inventory",
      businessId,
      existingApiIntegrationAvailable: true,
      browserAuthorized: true,
      desktopAuthorized: true,
    });
    expect(route.status).toBe(200);
    expect(route.body.selectedMethod).toBe("existing_external_api_integration");
    expect(route.body.apiPreferredOverMouseKeyboard).toBe(true);
    expect(route.body.orderedCandidates[0].method).toBe("existing_external_api_integration");

    const foreignMetadata = await request(app).get("/api/devices/control/metadata").set(await as(otherId));
    expect(foreignMetadata.status).toBe(200);
  });

  it("enforces granular scopes, approvals, sessions, audit and immediate revocation through the desktop job protocol", async () => {
    const device = await registerDesktop("p37-main-desktop");
    const agent = await pairAgent(device.deviceId, "main");
    const profile = await configurePermissions(device.deviceId, "p37-permissions-main", 2);
    expect(profile.accessLevel).toBe(2);
    expect(profile.revision).toBe(0);

    const duplicatePermissions = await request(app).put(`/api/devices/${device.deviceId}/control/permissions`).set(await as(ownerId)).send({
      accessLevel: 2,
      permissions: broadPermissions,
      allowedApplications: ["notepad.exe", "code.exe"],
      allowedFolders: ["C:\\ash-sandbox"],
      allowedDomains: ["fixture.test", "example.com"],
      businessAssignments: [businessId],
      projectAssignments: ["builder-project-1"],
      maxSessionMinutes: 60,
      metadata: { test: "p37-permissions-main" },
      idempotencyKey: "p37-permissions-main",
    });
    expect(duplicatePermissions.status).toBe(200);
    expect(duplicatePermissions.body.duplicate).toBe(true);

    const foreignPermissions = await request(app).get(`/api/devices/${device.deviceId}/control/permissions`).set(await as(otherId));
    expect(foreignPermissions.status).toBe(404);
    const foreignJob = await request(app).post("/api/devices/control/jobs").set(await as(otherId)).send({
      deviceId: device.deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "p37-foreign-job",
    });
    expect(foreignJob.status).toBe(404);

    const deniedDomain = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "open_website",
      payload: { url: "https://unauthorized.example.test/" },
      idempotencyKey: "p37-denied-domain",
    });
    expect(deniedDomain.status).toBe(403);

    const deniedFolder = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "read_file",
      payload: { path: "C:\\Windows\\system32\\config\\sam" },
      idempotencyKey: "p37-denied-folder",
    });
    expect(deniedFolder.status).toBe(403);

    const missingDownloadDestination = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "file_download",
      payload: { url: "https://fixture.test/file.bin" },
      idempotencyKey: "p37-missing-download-destination",
    });
    expect(missingDownloadDestination.status).toBe(400);

    const deniedDownloadFolder = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "file_download",
      payload: { url: "https://fixture.test/file.bin", destinationPath: "C:/Windows/file.bin" },
      idempotencyKey: "p37-denied-download-folder",
    });
    expect(deniedDownloadFolder.status).toBe(403);

    const deniedDownloadDomain = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "file_download",
      payload: { url: "https://unauthorized.example/file.bin", destinationPath: "C:/ash-sandbox/file.bin" },
      idempotencyKey: "p37-denied-download-domain",
    });
    expect(deniedDownloadDomain.status).toBe(403);

    const deniedTraversal = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "read_file",
      payload: { path: "C:/ash-sandbox/../Windows/system32/config/sam" },
      idempotencyKey: "p37-denied-traversal",
    });
    expect(deniedTraversal.status).toBe(403);

    const deniedApplication = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "launch_application",
      payload: { application: "powershell.exe" },
      idempotencyKey: "p37-denied-app",
    });
    expect(deniedApplication.status).toBe(403);

    const nestedEscape = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "browser_workflow",
      payload: { steps: [{ actionType: "install_software", payload: { packageName: "unauthorized", source: "https://fixture.test/pkg" } }] },
      idempotencyKey: "p37-denied-nested-workflow",
    });
    expect(nestedEscape.status).toBe(403);

    const deniedTransfer = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "transfer_file",
      payload: { sourcePath: "C:/ash-sandbox/created.txt", destination: "C:/Windows/created.txt" },
      idempotencyKey: "p37-denied-transfer",
    });
    expect(deniedTransfer.status).toBe(403);

    const deniedTransferDomain = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "transfer_file",
      payload: { sourcePath: "C:/ash-sandbox/source.txt", destination: "https://unauthorized.example/upload" },
      idempotencyKey: "p37-denied-transfer-domain",
    });
    expect(deniedTransferDomain.status).toBe(403);

    const deniedProject = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "system_info",
      projectId: "unauthorized-project",
      payload: {},
      idempotencyKey: "p37-denied-project",
    });
    expect(deniedProject.status).toBe(403);

    const rawCredential = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "keyboard_type",
      payload: { value: "x", password: "raw-secret" },
      idempotencyKey: "p37-raw-credential",
    });
    expect(rawCredential.status).toBe(400);

    const unassignedBusiness = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "system_info",
      payload: {},
      businessId: businessId + 9999,
      idempotencyKey: "p37-unassigned-business",
    });
    expect(unassignedBusiness.status).toBe(404);

    const session = await request(app).post("/api/devices/control/sessions").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      businessId,
      accessLevel: 2,
      idempotencyKey: "p37-session-main",
    });
    expect(session.status).toBe(201);
    expect(session.body.session.status).toBe("active");
    const sessionId = session.body.session.sessionId;
    const sessionDuplicate = await request(app).post("/api/devices/control/sessions").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      businessId,
      accessLevel: 2,
      idempotencyKey: "p37-session-main",
    });
    expect(sessionDuplicate.status).toBe(200);
    expect(sessionDuplicate.body.duplicate).toBe(true);

    const mouseMove = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      sessionId,
      businessId,
      actionType: "mouse_move",
      payload: { x: 120, y: 240 },
      idempotencyKey: "p37-mouse-move",
    });
    expect(mouseMove.status).toBe(201);
    expect(mouseMove.body.job.status).toBe("awaiting_approval");
    expect(mouseMove.body.approval.status).toBe("pending");
    await approveAndRun(agent, mouseMove.body.job, { moved: true, x: 120, y: 240, simulatedAgent: true });

    const upgraded = await configurePermissions(device.deviceId, "p37-permissions-level3", 3);
    expect(upgraded.accessLevel).toBe(3);
    expect(upgraded.revision).toBe(1);
    const session3 = await request(app).post("/api/devices/control/sessions").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      businessId,
      accessLevel: 3,
      idempotencyKey: "p37-session-level3",
    });
    expect(session3.status).toBe(201);
    const session3Id = session3.body.session.sessionId;

    const actionJobs = [
      ["capture_screenshot", {}, { screenshotBase64: "c2NyZWVu".repeat(1500), simulatedAgent: true }],
      ["mouse_click", { x: 200, y: 200 }, { clicked: true, simulatedAgent: true }],
      ["mouse_scroll", { direction: "down", pixels: 300 }, { scrolled: true, simulatedAgent: true }],
      ["keyboard_type", { value: "sandbox text" }, { typed: 12, simulatedAgent: true }],
      ["keyboard_shortcut", { keys: ["Control", "S"] }, { shortcut: true, simulatedAgent: true }],
      ["launch_application", { application: "notepad.exe" }, { launched: true, simulatedAgent: true }],
      ["manage_window", { application: "notepad.exe" }, { windowManaged: true, simulatedAgent: true }],
      ["start_screen_recording", { reason: "acceptance validation" }, { recordingStarted: true, simulatedAgent: true }],
      ["stop_screen_recording", { reason: "acceptance validation complete" }, { recordingStopped: true, simulatedAgent: true }],
      ["read_file", { path: "C:\\ash-sandbox\\notes.txt", maxBytes: 1000 }, { content: "sandbox", simulatedAgent: true }],
      ["create_file", { path: "C:\\ash-sandbox\\created.txt", content: "created" }, { created: true, simulatedAgent: true }],
      ["edit_file", { path: "C:\\ash-sandbox\\created.txt", content: "edited" }, { edited: true, simulatedAgent: true }],
      ["move_file", { sourcePath: "C:/ash-sandbox/created.txt", destinationPath: "C:/ash-sandbox/moved.txt" }, { moved: true, simulatedAgent: true }],
      ["execute_terminal", { command: "node", args: ["--version"], cwd: "C:\\ash-sandbox", timeoutMs: 5000 }, { stdout: "v24", exitCode: 0, simulatedAgent: true }],
      ["desktop_workflow", { steps: [{ actionType: "mouse_move", payload: { x: 10, y: 10 } }, { actionType: "keyboard_type", payload: { value: "workflow" } }] }, { desktopWorkflowCompleted: true, simulatedAgent: true }],
      ["browser_workflow", { steps: [{ actionType: "open_website", payload: { url: "https://fixture.test/" } }, { actionType: "read_page", payload: {} }] }, { workflowCompleted: true, simulatedAgent: true }],
    ] as const;
    for (const [index, [actionType, payload, result]] of actionJobs.entries()) {
      const created = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
        deviceId: device.deviceId,
        sessionId: session3Id,
        businessId,
        projectId: "builder-project-1",
        actionType,
        payload,
        idempotencyKey: `p37-action-${index}-${actionType}`,
      });
      expect(created.status).toBe(201);
      const completed = await approveAndRun(agent, created.body.job, result as Record<string, unknown>);
      expect(completed.actionType).toBe(actionType);
    }

    const preview = await request(app).get(`/api/devices/${device.deviceId}/control/screen-preview`).set(await as(ownerId));
    expect(preview.status).toBe(200);
    expect(preview.body.available).toBe(true);
    expect(preview.body.preview.screenshotBase64).toBe("c2NyZWVu".repeat(1500));
    expect(preview.body.preview.screenshotBase64.length).toBeGreaterThan(8000);

    const pause = await request(app).post(`/api/devices/control/sessions/${session3Id}/pause`).set(await as(ownerId)).send({ idempotencyKey: "p37-pause" });
    expect(pause.status).toBe(200);
    expect(pause.body.session.status).toBe("paused");
    const pausedJob = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      sessionId: session3Id,
      businessId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "p37-paused-job",
    });
    expect(pausedJob.status).toBe(409);
    const resume = await request(app).post(`/api/devices/control/sessions/${session3Id}/resume`).set(await as(ownerId)).send({ idempotencyKey: "p37-resume" });
    expect(resume.status).toBe(200);
    expect(resume.body.session.status).toBe("active");
    const disconnect = await request(app).post(`/api/devices/control/sessions/${session3Id}/disconnect`).set(await as(ownerId)).send({ idempotencyKey: "p37-disconnect", reason: "simulated network loss" });
    expect(disconnect.status).toBe(200);
    expect(disconnect.body.session.status).toBe("disconnected");
    const reconnect = await request(app).post(`/api/devices/control/sessions/${session3Id}/resume`).set(await as(ownerId)).send({ idempotencyKey: "p37-reconnect" });
    expect(reconnect.status).toBe(200);
    expect(reconnect.body.session.status).toBe("active");
    expect(reconnect.body.session.reconnectCount).toBe(1);

    const beforeRevoke = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      sessionId: session3Id,
      businessId,
      actionType: "observe_screen",
      payload: {},
      idempotencyKey: "p37-before-revoke",
    });
    expect(beforeRevoke.status).toBe(201);
    const revoked = await request(app).post(`/api/devices/${device.deviceId}/control/permissions/revoke`).set(await as(ownerId)).send({ reason: "owner immediate revocation", idempotencyKey: "p37-revoke" });
    expect(revoked.status).toBe(200);
    const revokedDetail = await request(app).get(`/api/devices/control/jobs/${beforeRevoke.body.job.jobId}`).set(await as(ownerId));
    expect(revokedDetail.body.job.status).toBe("cancelled");
    const afterRevoke = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      actionType: "system_info",
      payload: {},
      idempotencyKey: "p37-after-revoke",
    });
    expect(afterRevoke.status).toBe(403);
    const audit = await request(app).get(`/api/devices/control/jobs/${beforeRevoke.body.job.jobId}`).set(await as(ownerId));
    expect(audit.body.audit.map((event: any) => event.eventType)).toEqual(expect.arrayContaining(["job.created", "job.permission_change_stopped"]));
  }, 120_000);

  it("stops queued execution immediately through emergency stop and permits controlled recovery", async () => {
    const device = await registerDesktop("p37-emergency-desktop");
    await configurePermissions(device.deviceId, "p37-permissions-emergency", 2);
    const session = await request(app).post("/api/devices/control/sessions").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      businessId,
      accessLevel: 2,
      idempotencyKey: "p37-session-emergency",
    });
    expect(session.status).toBe(201);
    const created = await request(app).post("/api/devices/control/jobs").set(await as(ownerId)).send({
      deviceId: device.deviceId,
      sessionId: session.body.session.sessionId,
      businessId,
      projectId: "builder-project-1",
      actionType: "system_info",
      payload: {},
      idempotencyKey: "p37-emergency-job",
    });
    expect(created.status).toBe(201);
    expect(created.body.job.status).toBe("queued");

    const stopped = await request(app).post("/api/devices/control/emergency-stop").set(await as(ownerId)).send({ reason: "Phase37 immediate-stop acceptance" });
    expect(stopped.status).toBe(200);
    expect(stopped.body.halted).toBe(true);
    expect(stopped.body.cancelledQueuedJobs).toBeGreaterThanOrEqual(1);
    expect(stopped.body.terminatedSessions).toBeGreaterThanOrEqual(1);
    const job = await request(app).get(`/api/devices/control/jobs/${created.body.job.jobId}`).set(await as(ownerId));
    expect(job.body.job.status).toBe("cancelled");
    expect(job.body.audit.map((event: any) => event.eventType)).toContain("job.emergency_stop");
    const resumed = await request(app).post("/api/devices/control/resume").set(await as(ownerId)).send({});
    expect(resumed.status).toBe(200);
    expect(resumed.body.halted).toBe(false);
  }, 30_000);

  it("reports truthful desktop/mobile capability boundaries and accepts agent capability manifests", async () => {
    const desktop = await registerDesktop("p37-capability-desktop");
    const agent = await pairAgent(desktop.deviceId, "capability");
    const reported = await request(app).post("/api/devices/control/agent/capabilities").set({ Authorization: `Bearer ${agent.token}` }).send({
      osType: "windows",
      osVersion: "test",
      deviceType: "desktop",
      agentVersion: "0.1-test",
      capabilities: { screenshots: true, mouse: true, keyboard: true, files: true },
      supportedActions: ["system_info", "observe_screen", "mouse_click", "keyboard_type", "read_file", "execute_terminal"],
      unsupportedActions: ["install_software"],
      health: { status: "ok" },
    });
    expect(reported.status).toBe(200);
    const capabilities = await request(app).get(`/api/devices/${desktop.deviceId}/control/capabilities`).set(await as(ownerId));
    expect(capabilities.status).toBe(200);
    expect(capabilities.body.manifest.osType).toBe("windows");
    expect(capabilities.body.actionSupport.install_software).toBe("unsupported_by_manifest");
    expect(capabilities.body.platformBoundaries.signedInstallerAvailable).toBe(false);

    const mobile = await request(app).post("/api/devices/register").set(await as(ownerId)).send({
      name: "Phase37 mobile",
      surface: "mobile",
      scopes: ["conversation.read", "mobile.control"],
      idempotencyKey: "p37-mobile",
    });
    expect(mobile.status).toBe(201);
    const mobileCapabilities = await request(app).get(`/api/devices/${mobile.body.device.deviceId}/control/capabilities`).set(await as(ownerId));
    expect(mobileCapabilities.status).toBe(200);
    expect(mobileCapabilities.body.platformBoundaries.mobileControlNotUnrestricted).toBe(true);
    expect(mobileCapabilities.body.actionSupport.execute_terminal).toBe("unsupported_without_os_permission_manifest");
  });
});

const executable = getExecutablePath();
describe.skipIf(!executable || !existsSync(executable))("Phase 37 isolated browser intelligence", () => {
  it("completes and verifies a multi-step browser workflow with interface-change recovery", async () => {
    const startUrl = `http://fixture.test:${fixturePort}/`;
    const response = await request(app).post("/api/browser-intelligence/workflows").set(await as(ownerId)).send({
      startUrl,
      businessId,
      maxDurationMs: 60000,
      steps: [
        { type: "read_page" },
        { type: "inspect_page_structure" },
        { type: "identify_elements", selector: "input,button,select" },
        { type: "click", selector: "#missing-action", fallbackSelectors: ["#action"], expectText: "Action clicked" },
        { type: "type_text", selector: "#name", value: "Tyler" },
        { type: "select_option", selector: "#choice", option: "Beta" },
        { type: "scroll", direction: "down", pixels: 700 },
        { type: "complete_form", fields: { "#email": "owner@example.com" }, submitSelector: "#submit", expectText: "Form submitted successfully" },
        { type: "capture_screenshot" },
        { type: "test_website", titleContains: "Phase37" },
        { type: "review_errors" },
        { type: "upload_file", selector: "#upload", path: uploadFixturePath },
        { type: "download_file", selector: "#download-link", destinationPath: downloadFixturePath },
        { type: "open_search_engine", engine: "custom", baseUrl: `http://search.fixture.test:${fixturePort}/search`, query: "online business automation", expectText: "Research results" },
      ],
    });
    if (response.status !== 200) throw new Error(`browser workflow failed: ${JSON.stringify(response.body)}`);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("completed");
    expect(response.body.observationLoop).toEqual(["observe", "understand", "plan", "authorize", "act", "verify", "continue"]);
    expect(response.body.evidence[0].type).toBe("open_browser");
    const types = response.body.evidence.map((row: any) => row.type);
    expect(types).toEqual(expect.arrayContaining(["read_page", "click", "type_text", "select_option", "scroll", "complete_form", "upload_file", "download_file", "open_search_engine", "capture_screenshot", "test_website", "review_errors"]));
    const click = response.body.evidence.find((row: any) => row.type === "click");
    expect(click.recoveredFromInterfaceChange).toBe(true);
    for (const row of response.body.evidence) {
      expect(row.loop.observe).toBeTruthy();
      expect(row.loop.authorize.noProviderBypass ?? row.loop.authorize.captchaBypass === false).toBe(true);
      expect(row.loop.verify).toBeTruthy();
    }
  }, 90_000);

  it("operates an authorized test account through vault-referenced protected sign-in", async () => {
    const response = await request(app).post("/api/browser-intelligence/workflows").set(await as(ownerId)).send({
      startUrl: `http://fixture.test:${fixturePort}/account`,
      businessId,
      maxDurationMs: 30000,
      steps: [
        {
          type: "sign_in_with_saved_credentials",
          usernameCredentialKey: "P37_TEST_ACCOUNT_EMAIL",
          passwordCredentialKey: "P37_TEST_ACCOUNT_PASSWORD",
          usernameSelector: "#account-email",
          passwordSelector: "#account-password",
          submitSelector: "#account-signin",
          expectText: "Authorized test account dashboard",
        },
        { type: "click", selector: "#account-action", expectText: "Account operation completed" },
        { type: "read_page" },
      ],
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("completed");
    const signIn = response.body.evidence.find((row: any) => row.type === "sign_in_with_saved_credentials");
    expect(signIn.loop.act.protectedCredentialReference).toBe(true);
    expect(signIn.loop.act.credentialMaterialExposed).toBe(false);
    expect(JSON.stringify(response.body.evidence)).not.toContain("p37-account-pass");
    expect(response.body.finalPage.url).toContain("/account/dashboard");
  }, 60_000);

  it("rejects browser workflows carrying raw credentials", async () => {
    const response = await request(app).post("/api/browser-intelligence/workflows").set(await as(ownerId)).send({
      startUrl: `http://fixture.test:${fixturePort}/`,
      steps: [{ type: "type_text", selector: "#name", value: "x", password: "raw-secret" }],
    });
    expect(response.status).toBe(422);
    expect(response.body.status).toBe("failed");
    expect(response.body.error).toContain("must not carry raw credentials");
  }, 30_000);
});
