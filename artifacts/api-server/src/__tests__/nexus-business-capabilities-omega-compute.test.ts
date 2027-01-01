/** NEXUS Phases 12 and 14 advanced business capabilities plus OMEGA compute integration coverage. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

vi.mock("../lib/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/openrouter")>();
  return {
    ...actual,
    complete: vi.fn(async (request: { systemPrompt?: string }) => {
      const system = String(request.systemPrompt ?? "");
      if (system.includes("planner")) {
        return { content: JSON.stringify({ steps: [
          { query: "authorized online business market evidence", purpose: "Gather current public evidence" },
          { query: "online business model cost risk evidence", purpose: "Compare independent public sources" },
        ] }) };
      }
      if (system.includes("constrained declarative API integrations")) {
        return { content: JSON.stringify({
          name: `NEXUS Test Capability ${stamp}`,
          description: "Documentation-grounded offline contract-test adapter",
          baseUrl: "https://capability.example/api",
          auth: { type: "none" },
          actions: [{ name: "GetStatus", method: "GET", path: "/status", description: "Read service status" }],
          capabilities: ["status_read"],
        }) };
      }
      if (system.startsWith("You compare research evidence")) return { content: JSON.stringify({ contradictions: [], resolutions: [] }) };
      if (system.includes("summarizer")) {
        return { content: JSON.stringify({
          title: "Authorized market evidence",
          summary: "Offline contract-test evidence indicates demand must be validated and does not guarantee revenue.",
          keyFindings: ["Evidence quality varies by source.", "Costs and risks must be measured before execution."],
          tags: ["market", "nexus"],
          confidenceScore: 74,
        }) };
      }
      return { content: "{}" };
    }),
  };
});

vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return {
    ...actual,
    publicFetch: vi.fn(async (input: unknown) => {
      const url = String(input);
      const body = url.includes("capability.example/docs")
        ? `<html><body><h1>Official API documentation</h1><p>The service base URL is https://capability.example/api and GET /status returns service status without authentication.</p></body></html>`
        : `<html><body><h1>Evidence</h1><p>Authorized public market evidence for offline contract tests.</p><a href="/methodology">Methodology</a></body></html>`;
      return new Response(body, { status: 200, headers: { "Content-Type": "text/html" } });
    }),
    transport: {
      send: vi.fn(async () => ({ status: 200, text: JSON.stringify({ ok: true, capability: "sandbox_verified" }) })),
    },
  };
});

import {
  businessesTable,
  db,
  omegaWorkforcePolicies,
  omegaPermissionRequests,
  runtimeJobDependenciesTable,
  runtimeJobEventsTable,
  runtimeJobsTable,
  usersTable,
} from "@workspace/db";
import { runAdvancedBusinessCapability, nexusBusinessCapabilitiesMetadata, NEXUS_ADVANCED_CAPABILITY_KEYS } from "../lib/nexus/business-capabilities";
import { saveKpi, saveNode } from "../lib/business-graph/business-registry";
import {
  allocateOmegaCompute,
  authorizeOmegaComputeBudget,
  delegateOmegaComputeTask,
  omegaComputeAccounting,
  omegaComputeMetadata,
  settleOmegaComputeAllocation,
} from "../lib/compute/omega";
import { createOmegaTask, initializeOmegaWorkforce } from "../lib/omega-workforce";
import { decideOmegaPermission } from "../lib/omega-workforce/owner-control";
import { getTool } from "../lib/ash-agent/tools";

const stamp = Date.now();
let ownerId: number;
let otherId: number;
let businessId: number;
let otherBusinessId: number;
let manufacturedBuildId: number | null = null;

const realFetch = globalThis.fetch.bind(globalThis);
const fetchSpy = vi.spyOn(globalThis, "fetch");
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

function providerJson(url: string): unknown {
  if (url.includes("api.duckduckgo.com")) {
    return {
      Heading: "Online business evidence",
      AbstractText: "Independent public evidence describes demand uncertainty, costs and operational risk.",
      AbstractURL: "https://market.example/evidence",
      RelatedTopics: [{ Text: "Supplementary market context", FirstURL: "https://market.example/context" }],
    };
  }
  if (url.includes("api.crossref.org")) {
    return { message: { items: [{
      title: ["Online business model measurement"],
      URL: "https://market.example/evidence",
      abstract: "Academic evidence emphasizes validation, cost controls and uncertainty.",
      published: { "date-parts": [[2026, 11, 20]] },
    }] } };
  }
  if (url.includes("api.semanticscholar.org")) {
    return { data: [{
      title: "Business model adoption evidence",
      url: "https://arxiv.org/abs/2601.00001",
      abstract: "Adoption evidence is directional and does not guarantee outcomes.",
      publicationDate: "2026-10-15",
    }] };
  }
  return {};
}

async function makeBusiness(owner: number, name: string) {
  const [business] = await db.insert(businessesTable).values({ ownerId: owner, name, businessType: "saas", typeKey: "saas" }).returning({ id: businessesTable.id });
  return business!.id;
}

async function seedBusinessGraph(userId: number, id: number) {
  const company = await saveNode({
    businessId: id,
    userId,
    nodeType: "company",
    name: "NEXUS test company",
    description: "Contract-test company with declining revenue and a blocked process.",
    lifecycle: "active",
    health: "critical",
    status: "blocked",
    ownerName: null,
    priority: 1,
    risk: "high",
    confidence: 0.85,
    businessValue: 0.9,
    strategicImportance: 0.9,
    isActive: true,
    tags: ["nexus-test"],
    metadata: {},
  });
  await saveNode({
    businessId: id,
    userId,
    nodeType: "process",
    name: "Manual revenue operations",
    description: "Critical manual process blocks scaling and creates operational risk.",
    lifecycle: "active",
    health: "critical",
    status: "blocked",
    ownerName: null,
    priority: 1,
    risk: "critical",
    confidence: 0.9,
    businessValue: 0.95,
    strategicImportance: 0.9,
    isActive: true,
    tags: ["automation-gap"],
    metadata: {},
  });
  await saveKpi({
    businessId: id,
    userId,
    nodeId: company.id,
    name: "Monthly revenue",
    kpiType: "revenue",
    currentValue: 70,
    targetValue: 100,
    previousValue: 120,
    unit: "index",
    trend: "down",
    period: "monthly",
    isHealthy: false,
    metadata: {},
    measuredAt: new Date(),
  });
}

beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = "test-key";
  const users = await db.insert(usersTable).values([
    { email: `nexus12_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 10000, tokenVersion: 1 },
    { email: `nexus12_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 10000, tokenVersion: 1 },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  businessId = await makeBusiness(ownerId, "NEXUS advanced capabilities business");
  otherBusinessId = await makeBusiness(otherId, "NEXUS foreign business");
  await seedBusinessGraph(ownerId, businessId);
}, 120000);

beforeEach(() => {
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return realFetch(input as never, init as never) as never;
    return json(providerJson(url));
  });
});

afterAll(async () => {
  const userIds = [ownerId, otherId];
  const jobs = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.userId, userIds));
  const runtimeIds = jobs.map((row) => row.id);
  if (runtimeIds.length) {
    await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.jobDbId, runtimeIds));
    await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.dependsOnJobDbId, runtimeIds));
    await db.delete(runtimeJobEventsTable).where(inArray(runtimeJobEventsTable.jobDbId, runtimeIds));
    await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, runtimeIds));
  }
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
}, 120000);

function capabilityInput(capabilityKey: string, suffix: string, input: Record<string, unknown> = {}) {
  return {
    capabilityKey: capabilityKey as never,
    businessId,
    objective: `Demonstrate ${capabilityKey.replace(/_/g, " ")} with evidence, controls, sandbox execution and measurable boundaries.`,
    input,
    idempotencyKey: `nexus12-${suffix}-${stamp}`,
  };
}

describe.sequential("NEXUS Phase 12 advanced autonomous business capabilities", () => {
  it("exposes all ten governed capabilities through metadata and ASH without claiming production activation", async () => {
    const metadata = nexusBusinessCapabilitiesMetadata();
    expect(metadata.capabilityCount).toBe(10);
    expect(metadata.capabilities.map((row) => row.key)).toEqual([...NEXUS_ADVANCED_CAPABILITY_KEYS]);
    for (const capability of metadata.capabilities) {
      expect((capability as any).executionIntegration.specializedBrainBackingSystems.length).toBeGreaterThan(0);
      expect((capability as any).executionIntegration.strictAccounting).toMatchObject({ exactIntegerMicroAccounting: true });
      expect((capability as any).executionIntegration.durableExecution.durableWorkflowRecord).toBe("nexus_capability_workflows");
      expect((capability as any).executionIntegration.frontendContract.recommendedPage).toBe("business_operating_system");
    }
    expect(metadata.projectedProfitabilityGuaranteed).toBe(false);
    expect(metadata.productionDeployment).toBe(false);
    expect(metadata.realWorldActivation).toBe(false);
    expect(getTool("nexus_business_capabilities")?.actionKind?.({ operation: "run_capability" })).toBe("build");
    expect(getTool("nexus_business_capabilities")?.actionKind?.({ operation: "metadata" })).toBe("read");
    expect(getTool("omega_compute")?.actionKind?.({ operation: "delegate_compute_task" })).toBe("spend");
    expect(JSON.stringify(getTool("omega_compute")?.parameters)).not.toContain("authorize_budget");
  }, 30000);

  it("runs evidence-based opportunity hunting, marketing preparation, simulation and global expansion workflows", async () => {
    const hunter = await runAdvancedBusinessCapability(ownerId, capabilityInput("global_opportunity_hunter", "hunter"));
    expect(hunter.workflow.status).toBe("completed");
    expect(hunter.evidence).toMatchObject({
      realisticOutcomeGuaranteed: false,
    });
    expect(hunter.evidence["analysisReportId"]).toBeTruthy();
    expect(hunter.evidence["opportunityReportId"]).toBeTruthy();
    expect(hunter.evidence["compute"]).toMatchObject({ liveProviderProvisioningOccurred: false, costEstimateIsForecastNotActualCharge: true });
    expect(hunter.evidence["executionIntegration"]).toMatchObject({
      brainConnectionMode: "backing-system composition; direct specialist-brain invocation remains available through canonical HELIX/Universal workflows when cognitive orchestration is selected",
    });
    expect((hunter.evidence["executionIntegration"] as any).specializedBrainBackingSystems).toContain("market-opportunity-brain");
    expect((hunter.workflow.evidence as any).executionIntegration.strictAccounting.customerAttributableInferenceRoutesThroughCentralOpenRouter).toBe(true);

    const marketing = await runAdvancedBusinessCapability(ownerId, capabilityInput("autonomous_marketing_agency", "marketing", {
      platform: "x",
      creativeContent: "Sandbox evidence-led launch education creative; no performance outcome is promised.",
    }));
    expect(marketing.workflow.status).toBe("completed");
    expect(marketing.evidence).toMatchObject({
      externalPublishingOccurred: false,
      paidAdvertisingBudgetAuthorized: false,
      advertisingExpensesRequireSeparateBudget: true,
    });
    expect(marketing.evidence["campaignId"]).toBeTruthy();
    expect(marketing.evidence["creativeId"]).toBeTruthy();
    expect(marketing.evidence["draftPostId"]).toBeTruthy();

    const simulation = await runAdvancedBusinessCapability(ownerId, capabilityInput("digital_business_simulation_laboratory", "simulation", {
      financialProjection: {
        currency: "USD",
        unitPriceCents: 4900,
        unitVariableCostCents: 1200,
        monthlyFixedCostCents: 18500,
        scenarios: [
          { key: "low", monthlyUnits: 3 },
          { key: "base", monthlyUnits: 8 },
          { key: "high", monthlyUnits: 20 },
        ],
      },
    }));
    expect(simulation.workflow.status).toBe("completed");
    expect(simulation.evidence["financialProjection"]).toMatchObject({
      breakEven: { breakEvenUnits: 5, impossibleWithNonPositiveContributionMargin: false },
      projectedProfitabilityGuaranteed: false,
    });
    expect((simulation.evidence["financialProjection"] as any).scenarios.find((row: any) => row.key === "base")).toMatchObject({ revenueCents: 39200, profitCents: 11100 });
    expect(simulation.evidence["hypotheticalOutcomesClearlyDistinguished"]).toBe(true);

    const expansion = await runAdvancedBusinessCapability(ownerId, capabilityInput("global_business_expansion", "expansion", {
      basePriceCents: 4900,
      targetMarkets: [
        { market: "Canada", language: "en-CA", currency: "CAD", priceMultiplierBps: 10500 },
        { market: "Germany", language: "de-DE", currency: "EUR", priceMultiplierBps: 9800 },
      ],
    }));
    expect(expansion.workflow.status).toBe("completed");
    expect((expansion.evidence["markets"] as any[]).map((row) => row.regionalPriceCents)).toEqual([5145, 4802]);
    expect(expansion.evidence).toMatchObject({ regulatedActivityNotExecuted: true, legalOrTaxAdviceNotProvided: true });
    expect(String(expansion.externalRequirements.join(" "))).toMatch(/jurisdiction-specific/);
  }, 180000);

  it("runs genuine sandbox business-factory and digital-asset manufacturing workflows through existing Builder and Software Factory infrastructure", async () => {
    const factory = await runAdvancedBusinessCapability(ownerId, capabilityInput("autonomous_business_factory", "factory", {
      projectType: "website",
      productType: "website",
      assetName: "NEXUS validation storefront",
    }));
    expect(factory.workflow.status).toBe("completed");
    expect(factory.evidence["builderProjectId"]).toBeGreaterThan(0);
    expect(factory.evidence["factoryBuildId"]).toBeGreaterThan(0);
    expect(factory.evidence["sandboxTest"]).toMatchObject({ ok: true });
    expect(factory.evidence["productionDeploymentOccurred"]).toBe(false);

    const asset = await runAdvancedBusinessCapability(ownerId, capabilityInput("digital_asset_manufacturing", "asset", {
      projectType: "website",
      productType: "website",
      assetName: "NEXUS manufactured template asset",
    }));
    expect(asset.workflow.status).toBe("completed");
    expect(asset.evidence["canonicalAssetId"]).toBeTruthy();
    expect(asset.evidence["intellectualPropertyRightsPreserved"]).toBe(true);
    manufacturedBuildId = Number(asset.evidence["factoryBuildId"]);
    expect(asset.evidence["sandboxTest"]).toMatchObject({ ok: true });
  }, 180000);

  it("runs rescue diagnosis, acquisition evaluation and approved capability creation without external mutation", async () => {
    const rescue = await runAdvancedBusinessCapability(ownerId, capabilityInput("autonomous_business_rescue", "rescue", { factoryBuildId: manufacturedBuildId }));
    expect(rescue.workflow.status).toBe("completed");
    expect(rescue.evidence["operationsTaskId"]).toBeTruthy();
    expect(rescue.evidence["correctiveOutcomeSandboxOnly"]).toBe(true);
    expect(rescue.evidence["authorizedImprovementImplemented"]).toBe(true);
    expect(rescue.evidence["maintenance"]).toMatchObject({ action: "restart", maintenanceReceiptArtifactWritten: true });
    expect(rescue.evidence["productionRepairOccurred"]).toBe(false);
    expect(Number(rescue.evidence["findingCount"])).toBeGreaterThan(0);

    const acquisition = await runAdvancedBusinessCapability(ownerId, capabilityInput("autonomous_business_acquisition", "acquisition", {
      query: "evidence-backed saas acquisition candidates",
    }));
    expect(acquisition.workflow.status).toBe("completed");
    expect(acquisition.evidence).toMatchObject({
      dueDiligenceRequiredBeforePurchase: true,
      actualPurchaseOrOwnershipTransferOccurred: false,
      postAcquisitionGrowthStrategyNotGuaranteed: true,
    });

    const capability = await runAdvancedBusinessCapability(ownerId, capabilityInput("autonomous_capability_creation", "capability", {
      ownerApproved: true,
      documentation: {
        serviceName: "NEXUS Capability Test Service",
        docsUrl: "https://capability.example/docs",
        capability: "status_read",
      },
    }));
    expect(capability.workflow.status).toBe("completed");
    expect(capability.evidence).toMatchObject({
      ownerApproved: true,
      registeredCapability: "approved",
      securityPermissionsBroadened: false,
      productionModificationDeployed: false,
      technologyResearchedThroughOfficialDocumentation: true,
    });
    expect(capability.evidence["sandboxTest"]).toMatchObject({ ok: true, isolated: true });
  }, 180000);

  it("replicates a business only with explicit approved-template authorization while preserving workspace, financial, credential and compute independence", async () => {
    const replication = await runAdvancedBusinessCapability(ownerId, capabilityInput("autonomous_empire_replication", "replication", {
      approvedTemplate: true,
      individualAuthorization: true,
      newBusinessName: `NEXUS replicated venture ${stamp}`,
    }));
    expect(replication.workflow.status).toBe("completed");
    expect(replication.evidence["replicatedBusinessId"]).toBeGreaterThan(0);
    expect(replication.evidence["replicatedBusinessId"]).not.toBe(businessId);
    expect(replication.evidence).toMatchObject({
      credentialsCopied: false,
      verifiedFinancialHistoryCopied: false,
      operationalHistoryCopied: false,
      intellectualPropertyRightsPreserved: true,
      customerDefinedSpendingLimitsRequired: true,
      computeCostAttributedToReplicatedBusiness: true,
    });
    expect(replication.evidence["compute"]).toMatchObject({ liveProviderProvisioningOccurred: false });

    const unauthorized = capabilityInput("autonomous_empire_replication", "replication-unauthorized", { approvedTemplate: true });
    await expect(runAdvancedBusinessCapability(ownerId, unauthorized)).rejects.toMatchObject({ code: "replication_not_authorized" });
  }, 120000);

  it("enforces tenant ownership, secret hygiene and exact idempotent replay", async () => {
    const foreignInput = capabilityInput("global_opportunity_hunter", "foreign-business");
    foreignInput.businessId = otherBusinessId;
    await expect(runAdvancedBusinessCapability(ownerId, foreignInput)).rejects.toMatchObject({ code: "business_not_found" });

    const secretInput = capabilityInput("digital_business_simulation_laboratory", "secret", { apiKey: "should-not-be-here" });
    await expect(runAdvancedBusinessCapability(ownerId, secretInput)).rejects.toMatchObject({ code: "secret_payload_rejected" });

    const base = capabilityInput("digital_business_simulation_laboratory", "idempotent", {
      financialProjection: {
        unitPriceCents: 1000,
        unitVariableCostCents: 400,
        monthlyFixedCostCents: 1200,
        scenarios: [{ key: "base", monthlyUnits: 2 }],
      },
    });
    const first = await runAdvancedBusinessCapability(ownerId, base);
    const replay = await runAdvancedBusinessCapability(ownerId, base);
    expect(first.workflow.status).toBe("completed");
    expect(replay.duplicate).toBe(true);
    expect(replay.workflow.workflowId).toBe(first.workflow.workflowId);
    const conflicting = { ...base, objective: `${base.objective} changed` };
    await expect(runAdvancedBusinessCapability(ownerId, conflicting)).rejects.toMatchObject({ code: "idempotency_conflict" });
  }, 120000);
});

describe.sequential("NEXUS Phase 14 OMEGA compute allocation", () => {
  it("coordinates ASH-to-OMEGA engineering compute with independent owner-budget accounting and no customer debit", async () => {
    await initializeOmegaWorkforce(ownerId);
    await authorizeOmegaComputeBudget(ownerId, { budgetMicros: 10_000_000, reason: "NEXUS offline contract-test owner engineering budget" });
    const delegated = await delegateOmegaComputeTask(ownerId, {
      departmentKey: "backend-engineering",
      roleKey: "omega-backend-engineering-implementation-specialist",
      title: "Review bounded backend compute integration evidence",
      instructions: "Inspect authorized sandbox evidence and produce an implementation-quality engineering assessment. Do not deploy, merge, access secrets or mutate production.",
      engineeringTaskType: "software_engineering",
      maximumCostMicros: 1_000_000,
      input: { target: "nexus-backend-compute-boundary" },
      idempotencyKey: `omega-delegate-${stamp}`,
    });
    expect(delegated.communicationRequest).toBeTruthy();
    expect(delegated.task.taskId).toBeTruthy();
    expect(delegated.allocation).toMatchObject({
      customerBillable: false,
      fundingSource: "owner_engineering_budget",
      maximumCostMicros: 1_000_000,
    });
    expect(delegated.computePlan.decision).toMatchObject({ decision: expect.any(String) });
    expect(delegated.independentCostAccounting).toMatchObject({ customerBillable: false, customerComputeCreditsUsed: false });
    const beforeSettle = await omegaComputeAccounting(ownerId);
    expect(beforeSettle.reservedMicros).toBe(1_000_000);
    expect(beforeSettle.customerBillableMicros).toBe(0);
    const settled = await settleOmegaComputeAllocation(ownerId, delegated.allocation.allocationId, { outcome: "completed", actualCostMicros: 0 });
    expect(settled.duplicate).toBe(false);
    const afterSettle = await omegaComputeAccounting(ownerId);
    expect(afterSettle.reservedMicros).toBe(0);
    expect(afterSettle.spentMicros).toBe(0);
    expect(afterSettle.budgetMicros).toBe(10_000_000);

    const terminalReplay = await allocateOmegaCompute(ownerId, {
      taskId: delegated.task.taskId,
      engineeringTaskType: "software_engineering",
      maximumCostMicros: 1_000_000,
      payload: { target: "nexus-backend-compute-boundary" },
      idempotencyKey: `omega-delegate-${stamp}:compute`,
    });
    expect(terminalReplay.duplicate).toBe(true);
    expect(terminalReplay.allocation.status).toBe("completed");
    expect(terminalReplay.computePlan.deduplicated).toBe(true);
  }, 120000);

  it("enforces owner compute budget exhaustion and task-based concurrency instead of creating permanent computers", async () => {
    const [user] = await db.insert(usersTable).values({ email: `nexus12_budget_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
    const budgetUser = user!.id;
    try {
      await initializeOmegaWorkforce(budgetUser);
      await authorizeOmegaComputeBudget(budgetUser, { budgetMicros: 100_000, reason: "small contract-test budget" });
      const firstTask = await createOmegaTask(budgetUser, {
        departmentKey: "quality-assurance",
        roleKey: "omega-quality-assurance-implementation-specialist",
        title: "Run bounded automated test analysis",
        instructions: "Analyze test evidence in a sandbox only. No production deployment or protected merge.",
        input: { suite: "offline" },
        costBudgetCents: 5,
        maxRetries: 0,
        idempotencyKey: `omega-budget-task-1-${stamp}`,
      });
      if (!("task" in firstTask)) throw new Error("task creation failed");
      const first = await allocateOmegaCompute(budgetUser, {
        taskId: firstTask.task.taskId,
        engineeringTaskType: "automated_testing",
        maximumCostMicros: 80_000,
        idempotencyKey: `omega-budget-alloc-1-${stamp}`,
      });
      expect(first.allocation.status).toMatch(/planned/);
      const secondTask = await createOmegaTask(budgetUser, {
        departmentKey: "infrastructure-devops",
        roleKey: "omega-infrastructure-devops-implementation-specialist",
        title: "Run bounded infrastructure diagnostics",
        instructions: "Analyze sandbox diagnostics only. No production deployment or protected merge.",
        input: { suite: "offline" },
        costBudgetCents: 5,
        maxRetries: 0,
        idempotencyKey: `omega-budget-task-2-${stamp}`,
      });
      if (!("task" in secondTask)) throw new Error("task creation failed");
      await expect(allocateOmegaCompute(budgetUser, {
        taskId: secondTask.task.taskId,
        engineeringTaskType: "infrastructure_diagnostics",
        maximumCostMicros: 50_000,
        idempotencyKey: `omega-budget-alloc-2-${stamp}`,
      })).rejects.toMatchObject({ code: "omega_compute_budget_exhausted" });

      await db.update(omegaWorkforcePolicies).set({ maxConcurrentTasks: 1 }).where(eq(omegaWorkforcePolicies.userId, budgetUser));
      await expect(allocateOmegaCompute(budgetUser, {
        taskId: secondTask.task.taskId,
        engineeringTaskType: "infrastructure_diagnostics",
        maximumCostMicros: 10_000,
        idempotencyKey: `omega-budget-alloc-3-${stamp}`,
      })).rejects.toMatchObject({ code: "omega_compute_parallel_limit" });
      expect(omegaComputeMetadata().permanent150Computers).toBe(false);
    } finally {
      const jobs = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(eq(runtimeJobsTable.userId, budgetUser));
      const runtimeIds = jobs.map((row) => row.id);
      if (runtimeIds.length) {
        await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.jobDbId, runtimeIds));
        await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.dependsOnJobDbId, runtimeIds));
        await db.delete(runtimeJobEventsTable).where(inArray(runtimeJobEventsTable.jobDbId, runtimeIds));
        await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, runtimeIds));
      }
      await db.delete(usersTable).where(eq(usersTable.id, budgetUser));
    }
  }, 120000);

  it("rejects non-engineering departments, unauthorized customer-data scope, unsafe payloads and non-zero unverified actual cost", async () => {
    const researchTask = await createOmegaTask(ownerId, {
      departmentKey: "business-research",
      roleKey: "omega-business-research-analyst",
      title: "Analyze a business research artifact",
      instructions: "Produce bounded evidence analysis only.",
      input: { target: "offline" },
      costBudgetCents: 5,
      maxRetries: 0,
      idempotencyKey: `omega-research-task-${stamp}`,
    });
    if (!("task" in researchTask)) throw new Error("research task creation failed");
    await expect(allocateOmegaCompute(ownerId, {
      taskId: researchTask.task.taskId,
      engineeringTaskType: "performance_analysis",
      maximumCostMicros: 100_000,
      idempotencyKey: `omega-research-alloc-${stamp}`,
    })).rejects.toMatchObject({ code: "department_not_compute_eligible" });

    const engineeringTask = await createOmegaTask(ownerId, {
      businessId,
      departmentKey: "security-engineering",
      roleKey: "omega-security-engineering-security-risk-reviewer",
      title: "Review authorized security evidence",
      instructions: "Perform only authorized offline security evidence review. Do not exploit, bypass, deploy or access secrets.",
      input: { target: "offline-boundary" },
      costBudgetCents: 5,
      maxRetries: 0,
      idempotencyKey: `omega-security-task-${stamp}`,
    });
    if (!("task" in engineeringTask)) throw new Error("security task creation failed");
    await expect(allocateOmegaCompute(ownerId, {
      taskId: engineeringTask.task.taskId,
      engineeringTaskType: "authorized_security_testing",
      maximumCostMicros: 100_000,
      idempotencyKey: `omega-security-alloc-unauth-${stamp}`,
    })).rejects.toMatchObject({ code: "customer_data_access_not_authorized" });
    const [permissionRequest] = await db.select().from(omegaPermissionRequests)
      .where(and(eq(omegaPermissionRequests.userId, ownerId), eq(omegaPermissionRequests.action, "omega_compute_business_data_access")))
      .limit(1);
    expect(permissionRequest).toBeTruthy();
    await expect(allocateOmegaCompute(ownerId, {
      taskId: engineeringTask.task.taskId,
      engineeringTaskType: "authorized_security_testing",
      maximumCostMicros: 100_000,
      customerDataAccessApprovalId: "omgperm_self_attested_invalid",
      idempotencyKey: `omega-security-alloc-invalid-approval-${stamp}`,
    })).rejects.toMatchObject({ code: "customer_data_access_not_authorized" });
    const approvalDecision = await decideOmegaPermission(ownerId, permissionRequest!.permissionRequestId, {
      decision: "approved",
      reason: "offline test customer-owner approval for this exact business compute task",
      idempotencyKey: `omega-security-approval-${stamp}`,
    });
    expect(approvalDecision.permissionRequest?.status).toBe("approved");
    await expect(allocateOmegaCompute(ownerId, {
      taskId: engineeringTask.task.taskId,
      engineeringTaskType: "authorized_security_testing",
      maximumCostMicros: 100_000,
      customerDataAccessApprovalId: permissionRequest!.permissionRequestId,
      payload: { authorizationToken: "raw-secret" },
      idempotencyKey: `omega-security-alloc-secret-${stamp}`,
    })).rejects.toMatchObject({ code: "secret_payload_rejected" });

    const allocated = await allocateOmegaCompute(ownerId, {
      taskId: engineeringTask.task.taskId,
      engineeringTaskType: "authorized_security_testing",
      maximumCostMicros: 100_000,
      customerDataAccessApprovalId: permissionRequest!.permissionRequestId,
      idempotencyKey: `omega-security-alloc-${stamp}`,
    });
    expect(allocated.computePlan.request.sensitivity).toBe("sensitive");
    await expect(settleOmegaComputeAllocation(ownerId, allocated.allocation.allocationId, { outcome: "completed", actualCostMicros: 1 }))
      .rejects.toMatchObject({ code: "provider_actual_unavailable" });
    const cancelled = await settleOmegaComputeAllocation(ownerId, allocated.allocation.allocationId, { outcome: "cancelled", actualCostMicros: 0 });
    expect(cancelled.duplicate).toBe(false);
  }, 120000);
});
