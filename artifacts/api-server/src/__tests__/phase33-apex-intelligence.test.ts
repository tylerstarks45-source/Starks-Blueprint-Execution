/**
 * Phase 33 APEX acceptance: an unfamiliar API business progresses through
 * research, feasibility, capability discovery, integration development,
 * software construction and owner-authorized sandbox execution.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

vi.mock("../lib/openrouter", () => ({ complete: vi.fn() }));
vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return { ...actual, publicFetch: vi.fn() };
});
vi.mock("../lib/research-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/research-engine")>();
  return { ...actual, runResearchEngine: vi.fn() };
});

import app from "../app";
import { db, usersTable, userCredentialsTable } from "@workspace/db";
import { inArray } from "drizzle-orm";
import { encrypt } from "../lib/crypto";
import { complete } from "../lib/openrouter";
import { publicFetch } from "../lib/connectors/public-https";
import { transport } from "../lib/custom-integrations";
import { runResearchEngine } from "../lib/research-engine";
import { getTool } from "../lib/ash-agent/tools";
import { APEX_STEP_KEYS } from "@workspace/db";

let ownerId: number;
let otherId: number;
const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });
const authed = (id: number, method: "get" | "post", url: string) => request(app)[method](url).set(as(id));
const completeMock = vi.mocked(complete);
const publicFetchMock = vi.mocked(publicFetch);
const researchMock = vi.mocked(runResearchEngine);
const transportSpy = vi.spyOn(transport, "send");

const docsUrl = "https://docs.orbitapex.example/api";
const baseUrl = "https://api.orbitapex.example/v1";
const docs = `Orbit APEX official API documentation. Base URL ${baseUrl}. GET /reports lists reports. Bearer tokens authorize API access. Use limit as an optional query parameter. This documentation intentionally contains enough detail to ground the adapter.`;
const generatedDefinition = {
  name: "Orbit APEX Metrics",
  description: "Read-only reporting integration generated from official documentation",
  baseUrl,
  auth: { type: "bearer", credentialKey: "ORBIT_APEX_API_KEY" },
  actions: [
    { name: "listReports", method: "GET", path: "/reports", description: "List reports", query: ["limit"], kind: "connect_service" },
  ],
  capabilities: ["orbit_apex_reporting"],
};
const completion = () => ({
  content: JSON.stringify(generatedDefinition), model: "test/apex-generator", promptTokens: 1, completionTokens: 1, totalTokens: 2, estimatedCost: null,
});
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function mockApexNetwork() {
  publicFetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith(docsUrl)) return jsonResponse(docs, 200);
    return jsonResponse({ error: "unexpected url" }, 404);
  });
  transportSpy.mockImplementation(async (url, init) => {
    if (url.hostname !== "api.orbitapex.example") return { status: 404, text: JSON.stringify({ error: "unknown host" }) };
    if ((init.headers["authorization"] ?? "") !== "Bearer apex-orbit-key") return { status: 401, text: JSON.stringify({ error: "bad token" }) };
    if (init.method === "GET" && url.pathname === "/v1/reports") return { status: 200, text: JSON.stringify({ reports: [{ id: "r1" }], limit: url.searchParams.get("limit") }) };
    return { status: 404, text: JSON.stringify({ error: "not found" }) };
  });
  completeMock.mockImplementation(async () => completion() as never);
  researchMock.mockImplementation(async (input) => ({
    sessionId: 1,
    reusedExistingKnowledge: false,
    knowledgeEntryId: 1000 + Math.floor(Math.random() * 1000),
    knowledgeAction: "created",
    summary: `Measured ${input.researchType} research for ${input.objective}`,
    keyFindings: [
      "Demand and competitor evidence is measurable but does not guarantee revenue",
      "A sandbox paid API can validate the unfamiliar model before external launch",
    ],
    confidenceScore: 82,
    sources: [{ label: input.objective, urls: ["https://evidence.example/apex"], reliability: 82, reasoning: "test evidence" }],
    contextNote: "apex test research",
  } as never));
}

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p33_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p33_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  await db.insert(userCredentialsTable).values({ userId: ownerId, credentialKey: "ORBIT_APEX_API_KEY", encryptedValue: encrypt("apex-orbit-key"), status: "connected" });
}, 120_000);

afterEach(() => {
  publicFetchMock.mockReset();
  completeMock.mockReset();
  researchMock.mockReset();
  transportSpy.mockReset();
});
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

describe("Phase 33 APEX adaptive autonomous intelligence", () => {
  it("progresses an unfamiliar business through the complete approved sandbox lifecycle", async () => {
    mockApexNetwork();
    const metadata = await authed(ownerId, "get", "/api/apex/metadata");
    expect(metadata.status).toBe(200);
    expect(metadata.body).toMatchObject({ contractVersion: "apex-intelligence/v1", extendsExecutiveBrain: true, competingIntelligenceCreated: false, marketplaceBlueprintRestricted: false });
    expect(metadata.body.lifecycle).toEqual(APEX_STEP_KEYS);
    expect(metadata.body.lifecycle).toHaveLength(33);
    expect(metadata.body.unfamiliarTaskDecisions).toEqual(expect.arrayContaining(["reuse_existing_tool", "discover_external_service", "develop_integration", "develop_software", "operate_authorized_browser", "operate_authorized_device", "delegate_work", "request_owner_action"]));

    const objective = "Research and validate a usage-based audit API for autonomous drone fleet compliance operators, then build a paid API proof of concept in sandbox.";
    const started = await authed(ownerId, "post", "/api/apex/cycles").send({
      objective,
      businessName: "APEX Drone Compliance API",
      idempotencyKey: `p33-apex-${Date.now()}`,
      integrationDiscovery: {
        serviceName: "Orbit APEX Metrics",
        docsUrl,
        objective: "read reporting evidence for demand validation",
        capability: "orbit_apex_reporting",
        action: "listReports",
        params: { limit: "1" },
      },
      softwarePreference: "paid_api",
      sandbox: { keepRunning: false, deploymentAdapter: "local_process" },
      reinvestment: { currency: "USD", riskMaxCents: 2500, reinvestmentPercent: 25 },
    });
    expect(started.status).toBe(201);
    expect(started.body.error).toBeUndefined();
    expect(started.body.cycle).toMatchObject({ status: "waiting_approval", currentStep: "obtain_required_authorization" });
    expect(started.body.steps).toHaveLength(33);
    expect(started.body.steps.filter((step: { status: string }) => step.status === "completed")).toHaveLength(23);
    const waitingStep = started.body.steps.find((step: { stepKey: string }) => step.stepKey === "obtain_required_authorization");
    expect(waitingStep).toMatchObject({ status: "waiting_approval" });
    const cycleRef = started.body.cycle.cycleId as string;

    const detailBefore = await authed(ownerId, "get", `/api/apex/cycles/${cycleRef}`);
    expect(detailBefore.status).toBe(200);
    expect(detailBefore.body.cycle.blueprint).toMatchObject({ marketplaceBlueprintRestricted: false, financialOutcomeGuaranteed: false });
    expect(detailBefore.body.cycle.blueprint.capabilityDecisions.map((decision: { decision: string }) => decision.decision)).toEqual(expect.arrayContaining(["reuse_existing_tool", "develop_integration", "develop_software", "request_owner_action"]));
    expect(detailBefore.body.cycle.feasibility.feasible).toBe(true);
    const byStep = Object.fromEntries(detailBefore.body.steps.map((step: { stepKey: string; result: unknown }) => [step.stepKey, step.result]));
    expect(byStep.research_industry.researchType).toBe("market");
    expect(byStep.discover_external_tools.discovery.count).toBeGreaterThanOrEqual(0);
    expect(byStep.develop_authorized_missing_capabilities).toMatchObject({ integrationDevelopmentRequired: true, adapterStatus: "draft", ownerApprovalRequired: true });
    expect(byStep.test_capabilities).toMatchObject({ readOnlyGetTested: true, credentialValueExposed: false, testStatus: 200 });
    expect(byStep.establish_required_infrastructure).toMatchObject({ softwareConstructionRequired: true, productType: "paid_api", testStatus: "passed" });
    expect(byStep.obtain_required_authorization).toMatchObject({ approvalRequired: true, sandboxOnly: true, externalModification: false });

    const authorization = await authed(ownerId, "get", `/api/apex/cycles/${cycleRef}/authorization`);
    expect(authorization.status).toBe(200);
    expect(authorization.body).toMatchObject({ status: "waiting_approval", sandboxOnly: true });
    expect(authorization.body.approval.payload).toMatchObject({ action: "apex_sandbox_launch", cycleId: cycleRef, sandboxOnly: true, externalModification: false, realMoneyActivation: false });
    const approvalId = authorization.body.approval.id as number;

    expect((await authed(otherId, "get", `/api/apex/cycles/${cycleRef}`)).status).toBe(404);
    expect((await authed(otherId, "get", `/api/apex/cycles/${cycleRef}/authorization`)).status).toBe(404);
    expect((await request(app).post(`/api/approvals/${approvalId}/approve`).set(as(otherId))).status).toBe(404);

    const approved = await request(app).post(`/api/approvals/${approvalId}/approve`).set(as(ownerId));
    expect(approved.status).toBe(200);
    expect(approved.body.executedAt).toBeTruthy();

    const detailAfter = await authed(ownerId, "get", `/api/apex/cycles/${cycleRef}`);
    expect(detailAfter.status).toBe(200);
    expect(detailAfter.body.cycle).toMatchObject({ status: "completed", currentStep: "repeat_improvement_cycle" });
    expect(detailAfter.body.steps.every((step: { status: string }) => step.status === "completed")).toBe(true);
    const resultsAfter = Object.fromEntries(detailAfter.body.steps.map((step: { stepKey: string; result: unknown }) => [step.stepKey, step.result]));
    expect(resultsAfter.obtain_required_authorization).toMatchObject({ ownerApproved: true });
    expect(resultsAfter.execute_approved_launch_operations).toMatchObject({ sandboxOnly: true, externalModification: false, realMoneyActivation: false, evidenceOnly: true, sandboxDeploymentStoppedAfterVerification: true });
    expect(resultsAfter.execute_approved_launch_operations.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "adapter_approved", status: "approved" }),
      expect.objectContaining({ type: "read_only_adapter_execution", action: "listReports", status: 200 }),
      expect.objectContaining({ type: "factory_sandbox_deployment" }),
    ]));
    expect(resultsAfter.monitor_business_performance).toMatchObject({ measuredOnly: true });
    expect(resultsAfter.improve_operations.improvementObjectiveNodeId).toBeTruthy();
    expect(resultsAfter.monitor_verified_revenue).toMatchObject({ currency: "USD", verifiedRevenueOnly: true, simulationOnly: true, liveTransferDispatched: false });
    expect(resultsAfter.evaluate_expansion_opportunities).toMatchObject({ opportunityDiscoveryRun: true });
    expect(resultsAfter.propose_controlled_reinvestment).toMatchObject({ simulationOnly: true, liveReinvestmentExecuted: false, riskMaxCents: 2500 });
    expect(resultsAfter.retain_validated_lessons).toMatchObject({ retainedInKnowledgeMemory: true });
    expect(resultsAfter.repeat_improvement_cycle).toMatchObject({ continuousLearningScheduled: true, cadence: "weekly" });
    expect(JSON.stringify(detailAfter.body)).not.toContain("apex-orbit-key");
    expect(JSON.stringify(detailAfter.body)).not.toContain("ORBIT_APEX_API_KEY_VALUE");

    const mismatchedReplay = await authed(ownerId, "post", "/api/apex/cycles").send({ ...started.body.cycle.metadata.apexInput, objective: `${objective} changed` });
    expect(mismatchedReplay.status).toBe(409);
    const duplicate = await authed(ownerId, "post", "/api/apex/cycles").send(started.body.cycle.metadata.apexInput);
    expect(duplicate.status).toBe(201);
    expect(duplicate.body.duplicate).toBe(true);
    expect(duplicate.body.cycle.cycleId).toBe(cycleRef);
    expect(duplicate.body.businessCreated).not.toBe(true);

    const tool = getTool("apex_intelligence");
    expect(tool).toBeTruthy();
    expect(tool?.actionKind?.({ operation: "status" })).toBe("read");
    expect(tool?.actionKind?.({ operation: "start" })).toBe("build");
  }, 180_000);
});
