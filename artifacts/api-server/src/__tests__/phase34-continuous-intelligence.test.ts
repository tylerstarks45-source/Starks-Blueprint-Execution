import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";

let evidenceMode: "conflict" | "resolved" = "conflict";

vi.mock("../lib/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/openrouter")>();
  return {
    ...actual,
    complete: vi.fn(async (request: { systemPrompt?: string; prompt?: string }) => {
      const system = String(request.systemPrompt ?? "");
      const prompt = String(request.prompt ?? "");
      if (system.includes("planner")) {
        return { content: JSON.stringify({ steps: [
          { query: "emerging online business models current evidence", purpose: "Gather current primary evidence" },
          { query: "online business model market growth academic government data", purpose: "Compare independent sources" },
        ] }) };
      }
      if (system.startsWith("You compare research evidence")) {
        if (evidenceMode === "conflict") {
          return { content: JSON.stringify({
            contradictions: [{ topic: "market growth rate", claimA: "The market is growing at 40 percent", claimB: "The market is growing at only 4 percent", sourceA: { index: 0 }, sourceB: { index: 1 }, severity: "high" }],
            resolutions: [],
          }) };
        }
        return { content: JSON.stringify({
          contradictions: [],
          resolutions: [{ topic: "market growth rate", resolution: "Newer corroborated evidence shows the earlier 40 percent and 4 percent claims were measuring different market definitions; use the narrower verified 12 percent estimate with confidence limits.", confidence: 78 }],
        }) };
      }
      if (system.includes("summarizer")) {
        const resolved = prompt.includes("stabilised at 12 percent") || prompt.includes("stabilized at 12 percent");
        return { content: JSON.stringify({
          title: "Emerging online business model evidence",
          summary: resolved ? "Newer multi-source evidence stabilised at 12 percent growth for the narrow market definition." : "Early sources disagree materially about market growth, so the finding requires contradiction review.",
          keyFindings: resolved ? ["Corroborated sources support a narrower 12 percent estimate."] : ["One source claims 40 percent growth while another claims only 4 percent."],
          tags: ["market", "continuous-research"],
          confidenceScore: resolved ? 82 : 72,
        }) };
      }
      return { content: "{}" };
    }),
  };
});

vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return { ...actual, publicFetch: vi.fn() };
});

import app from "../app";
import {
  ashKnowledgeEntriesTable,
  businessesTable,
  continuousResearchContradictions,
  continuousResearchEvidence,
  continuousResearchMissions,
  continuousResearchRuns,
  db,
  usersTable,
} from "@workspace/db";
import { publicFetch } from "../lib/connectors/public-https";
import { runDueContinuousResearchMissions, triggerContinuousResearchEvent } from "../lib/continuous-intelligence";
import { ASH_TOOLS, ALL_TOOL_DEFS, getTool } from "../lib/ash-agent/tools";

const fetchSpy = vi.spyOn(globalThis, "fetch");
const publicFetchMock = vi.mocked(publicFetch);
let ownerId: number;
let otherId: number;
let businessId: number;
let secondBusinessId: number;
let otherBusinessId: number;

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
const as = (userId: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

function providerJson(url: string): unknown {
  const resolved = evidenceMode === "resolved";
  if (url.includes("api.duckduckgo.com")) {
    return {
      Heading: "Online business model evidence",
      AbstractText: resolved ? "Independent analysis says growth stabilised at 12 percent in the narrow market definition. Contact analyst@example.com." : "A market promoter claims growth is 40 percent. Contact analyst@example.com.",
      AbstractURL: resolved ? "https://market.example/updated-report" : "https://market.example/report",
      RelatedTopics: [{ Text: "Supplementary emerging online business models context", FirstURL: "https://market.example/context" }],
    };
  }
  if (url.includes("api.crossref.org")) {
    return { message: { items: [{
      title: [resolved ? "Updated online business model measurement" : "Conflicting online business model measurement"],
      URL: resolved ? "https://market.example/updated-report" : "https://market.example/report",
      abstract: resolved ? "Academic review corroborates growth stabilised at 12 percent. Contact analyst@example.com." : "A careful review says growth is only 4 percent. Contact analyst@example.com.",
      published: { "date-parts": [[2026, 11, 20]] },
    }, {
      title: ["Independent sector methods note"],
      URL: "https://doi.org/10.0000/phase34-methods",
      abstract: "Methods note explaining measurement differences.",
      published: { "date-parts": [[2026, 10, 12]] },
    }] } };
  }
  if (url.includes("api.semanticscholar.org")) {
    return { data: [{
      title: resolved ? "Government adoption dataset" : "Early business model adoption dataset",
      url: resolved ? "https://www.sec.gov/updated-market-evidence" : "https://www.sec.gov/early-market-evidence",
      abstract: resolved ? "Government evidence is consistent with the narrower 12 percent estimate." : "Government evidence shows the market definition is uncertain.",
      publicationDate: "2026-11-21",
    }, {
      title: "Additional academic adoption evidence",
      url: "https://arxiv.org/abs/2601.00001",
      abstract: "Additional adoption evidence for comparison.",
      publicationDate: "2026-09-15",
    }] };
  }
  return {};
}

beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = "test-key";
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p34_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 10000, tokenVersion: 1 },
    { email: `p34_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", tokenVersion: 1 },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values([
    { ownerId, name: "Phase 34 Research Co", businessType: "saas" },
    { ownerId, name: "Phase 34 Separate Co", businessType: "agency" },
    { ownerId: otherId, name: "Phase 34 Foreign Co", businessType: "ecommerce" },
  ]).returning({ id: businessesTable.id });
  businessId = businesses[0]!.id;
  secondBusinessId = businesses[1]!.id;
  otherBusinessId = businesses[2]!.id;
}, 120000);

beforeEach(() => {
  evidenceMode = "conflict";
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(async (input) => json(providerJson(String(input))));
  publicFetchMock.mockReset();
  publicFetchMock.mockImplementation(async (input) => new Response(`<html><body><h1>Evidence page</h1><p>Detailed emerging online business models evidence.</p><a href="/emerging-online-business-models-methodology">Methodology</a></body></html>`, { status: 200, headers: { "Content-Type": "text/html" } }));
});

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
}, 120000);

describe("Phase 34 continuous intelligence metadata and access control", () => {
  it("exposes provider capability metadata, browser restrictions and self-improvement safety boundaries", async () => {
    const response = await request(app).get("/api/continuous-intelligence/metadata").set(as(ownerId));
    expect(response.status).toBe(200);
    const providerIds = response.body.providerCapabilities.map((provider: { id: string }) => provider.id);
    for (const id of ["google", "bing", "brave", "duckduckgo", "crossref", "semantic_scholar", "data_gov", "newsapi", "yahoo", "market_industry_private"]) expect(providerIds).toContain(id);
    expect(response.body.authorizedBrowserExecution.forbidden).toEqual(expect.arrayContaining(["captcha_bypass", "authentication_bypass", "paywall_bypass", "provider_restriction_bypass"]));
    expect(response.body.governance).toMatchObject({ inferenceGateway: "OpenRouter only", modelWeightTraining: false, autonomousSecurityPolicyRewrite: false, autonomousPermissionExpansion: false });
    expect(response.body.topics.length).toBeGreaterThanOrEqual(15);
    expect(response.body.semanticRetrievalEvaluation.evaluated).toBe(true);
    expect(ASH_TOOLS.length).toBe(63);
    expect(ALL_TOOL_DEFS.length).toBe(64);
    expect(getTool("continuous_intelligence")?.actionKind?.({ operation: "run_mission" })).toBe("build");
  });

  it("rejects creating a mission for another user's business", async () => {
    const response = await request(app).post("/api/continuous-intelligence/missions").set(as(ownerId)).send({
      topicKey: "market_trends",
      businessId: otherBusinessId,
      objective: "Research market trends for a foreign business",
    });
    expect(response.status).toBe(404);
  });

  it("lets the owner pause and resume continuous research instead of leaving autonomous execution uncontrollable", async () => {
    const created = await request(app).post("/api/continuous-intelligence/missions").set(as(ownerId)).send({
      topicKey: "security_developments",
      objective: "Continuously research security developments with bounded owner-controlled execution.",
      cadence: "manual",
      idempotencyKey: `phase34-control-${Date.now()}`,
    });
    expect(created.status).toBe(201);
    const missionId = created.body.mission.missionId;
    const paused = await request(app).post(`/api/continuous-intelligence/missions/${missionId}/status`).set(as(ownerId)).send({ status: "paused" });
    expect(paused.status).toBe(200);
    expect(paused.body.mission.status).toBe("paused");
    const blocked = await request(app).post(`/api/continuous-intelligence/missions/${missionId}/run`).set(as(ownerId)).send({});
    expect(blocked.status).toBe(409);
    const resumed = await request(app).post(`/api/continuous-intelligence/missions/${missionId}/status`).set(as(ownerId)).send({ status: "active" });
    expect(resumed.status).toBe(200);
    expect(resumed.body.mission.status).toBe("active");
  });
});

describe("Phase 34 continuous research execution", () => {
  it("runs multi-source research, retains evidence, opens pages, detects contradictions and preserves privacy isolation", async () => {
    const created = await request(app).post("/api/continuous-intelligence/missions").set(as(ownerId)).send({
      topicKey: "emerging_online_business_models",
      businessId,
      objective: "Continuously research emerging online business models with cited evidence and contradiction review.",
      cadence: "daily",
      priority: "high",
      triggerEvents: ["competitor_change_detected"],
      maxQueriesPerRun: 1,
      maxProvidersPerQuery: 3,
      maxResultsPerProvider: 2,
      maxRunsPerDay: 4,
      idempotencyKey: `phase34-main-${Date.now()}`,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const missionId = created.body.mission.missionId;

    const first = await request(app).post(`/api/continuous-intelligence/missions/${missionId}/run`).set(as(ownerId)).send({});
    expect(first.status, JSON.stringify(first.body)).toBe(200);

    expect(first.body.run.metrics.providerCount).toBeGreaterThanOrEqual(3);
    expect(first.body.run.metrics.evidenceCount).toBeGreaterThanOrEqual(3);
    expect(first.body.run.metrics.corroboratedCount).toBeGreaterThanOrEqual(1);
    expect(first.body.run.metrics.openedPageCount).toBeGreaterThanOrEqual(1);
    expect(first.body.contradictionCount).toBe(1);
    const detail = await request(app).get(`/api/continuous-intelligence/runs/${first.body.run.runId}`).set(as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.evidence.length).toBeGreaterThanOrEqual(3);
    expect(detail.body.evidence.some((item: { provider: string }) => item.provider === "duckduckgo")).toBe(true);
    expect(detail.body.evidence.some((item: { provider: string }) => item.provider === "crossref")).toBe(true);
    expect(detail.body.evidence.every((item: { provenanceHash?: string; retrievedAt?: string; freshnessScore?: number }) => Boolean(item.provenanceHash && item.retrievedAt && typeof item.freshnessScore === "number"))).toBe(true);
    expect(JSON.stringify(detail.body.evidence)).not.toContain("analyst@example.com");
    expect(JSON.stringify(detail.body.evidence)).toContain("[redacted-email]");
    expect(detail.body.evidence.some((item: { metadata?: Record<string, unknown> }) => item.metadata?.["followedLink"])).toBe(true);
    expect(detail.body.contradictions[0]).toMatchObject({ topic: "market growth rate", status: "open", severity: "high" });
    expect(detail.body.run.knowledgeEntryDbId).toBeTypeOf("number");
    const [knowledge] = await db.select().from(ashKnowledgeEntriesTable).where(eq(ashKnowledgeEntriesTable.id, detail.body.run.knowledgeEntryDbId));
    expect(knowledge).toMatchObject({ userId: ownerId, businessId, scope: "business" });
    expect((knowledge.metadata as Record<string, unknown>).provenance).toBe("continuous_research_evidence_rows");

    const foreign = await request(app).get(`/api/continuous-intelligence/missions/${missionId}`).set(as(otherId));
    expect(foreign.status).toBe(404);

    const isolated = await request(app).post("/api/continuous-intelligence/missions").set(as(ownerId)).send({
      topicKey: "emerging_online_business_models",
      topic: "Emerging online business models",
      businessId: secondBusinessId,
      objective: "Continuously research emerging online business models for a separate business.",
      cadence: "manual",
      maxQueriesPerRun: 1,
      maxProvidersPerQuery: 3,
      maxResultsPerProvider: 1,
      maxRunsPerDay: 2,
      idempotencyKey: `phase34-isolated-${Date.now()}`,
    });
    expect(isolated.status).toBe(201);
    const isolatedRun = await request(app).post(`/api/continuous-intelligence/missions/${isolated.body.mission.missionId}/run`).set(as(ownerId)).send({});
    expect(isolatedRun.status).toBe(200);
    expect(isolatedRun.body.run.metrics.privateKnowledgeReuseCount).toBe(0);
  });

  it("resolves contradictions and demonstrates measurable improvement in a subsequent comparable mission", async () => {
    const [mission] = await db.select().from(continuousResearchMissions).where(eq(continuousResearchMissions.businessId, businessId)).limit(1);
    expect(mission).toBeTruthy();
    evidenceMode = "resolved";
    const second = await request(app).post(`/api/continuous-intelligence/missions/${mission!.missionId}/run`).set(as(ownerId)).send({ triggerType: "comparable_test" });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.run.improvement.measurableImprovement).toBe(true);
    expect(second.body.run.improvement.privateReuseDelta).toBeGreaterThan(0);
    expect(second.body.run.improvement.contradictionReduction).toBe(1);
    expect(second.body.run.metrics.privateKnowledgeReuseCount).toBeGreaterThan(0);

    const contradictions = await db.select().from(continuousResearchContradictions).where(eq(continuousResearchContradictions.missionDbId, mission!.id));
    expect(contradictions).toHaveLength(1);
    expect(contradictions[0]).toMatchObject({ status: "resolved" });
    expect((contradictions[0]!.resolution as Record<string, unknown>).resolvedByRunId).toBe(second.body.run.runId);
  });

  it("executes event-driven and scheduler-driven missions inside run budgets", async () => {
    const [mission] = await db.select().from(continuousResearchMissions).where(eq(continuousResearchMissions.businessId, businessId)).limit(1);
    expect(mission).toBeTruthy();
    const eventResult = await triggerContinuousResearchEvent(ownerId, { businessId, eventType: "competitor_change_detected" }) as any;
    expect(eventResult.matched).toBe(1);
    expect(eventResult.results[0]).not.toHaveProperty("error");
    expect((eventResult.results[0] as { run?: { triggerType?: string } }).run?.triggerType).toBe("event");

    await db.update(continuousResearchMissions).set({ nextRunAt: new Date(Date.now() - 60_000) }).where(eq(continuousResearchMissions.id, mission!.id));
    const scheduled = await runDueContinuousResearchMissions({ now: new Date(), limit: 10 });
    const own = scheduled.results.find((result) => !("error" in result) && result.mission?.missionId === mission!.missionId);
    expect(own).toBeTruthy();
    expect((own as { run?: { triggerType?: string } }).run?.triggerType).toBe("scheduled");

    const overBudget = await request(app).post(`/api/continuous-intelligence/missions/${mission!.missionId}/run`).set(as(ownerId)).send({});
    expect(overBudget.status).toBe(429);
  });
});
