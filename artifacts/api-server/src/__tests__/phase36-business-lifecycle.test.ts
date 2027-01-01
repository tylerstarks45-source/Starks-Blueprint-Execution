import { afterAll, beforeAll, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { inArray } from "drizzle-orm";
import app from "../app";
import { businessesTable, db, usersTable } from "@workspace/db";
import { BUSINESS_LIFECYCLE_STAGE_KEYS } from "@workspace/db";
import { ALL_TOOL_DEFS, ASH_TOOLS, getTool } from "../lib/ash-agent/tools";

let ownerId: number;
let otherId: number;
const businessIds: Record<string, number> = {};
let otherBusinessId: number;

const as = (userId: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });
const models = ["ecommerce", "saas", "affiliate_marketing", "digital_products", "professional_services", "unfamiliar"] as const;
const businessTypes: Record<(typeof models)[number], string> = {
  ecommerce: "ecommerce",
  saas: "saas",
  affiliate_marketing: "affiliate",
  digital_products: "digital_products",
  professional_services: "agency",
  unfamiliar: "custom_unfamiliar",
};

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p36_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 10000, tokenVersion: 1 },
    { email: `p36_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", tokenVersion: 1 },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const rows = [];
  for (const model of models) rows.push({ ownerId, name: `Phase 36 ${model}`, businessType: businessTypes[model] });
  rows.push({ ownerId: otherId, name: "Phase 36 Foreign", businessType: "agency" });
  const businesses = await db.insert(businessesTable).values(rows).returning({ id: businessesTable.id });
  models.forEach((model, index) => { businessIds[model] = businesses[index]!.id; });
  otherBusinessId = businesses[businesses.length - 1]!.id;
}, 120000);

afterAll(async () => {
  await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
}, 120000);

function lifecycleInput(model: (typeof models)[number], suffix: string) {
  return {
    businessId: businessIds[model],
    businessModel: model,
    objective: `Build, operate, monitor, learn from and improve a representative ${model.replace(/_/g, " ")} business in a governed sandbox lifecycle.`,
    idempotencyKey: `p36-${model}-${suffix}`,
    sandbox: true,
  };
}

function byStage(stages: any[]) {
  return Object.fromEntries(stages.map((stage) => [stage.stageKey, stage]));
}

describe("Phase 36 business lifecycle metadata, access control and ASH coordination", () => {
  it("exposes the exact master lifecycle, sandbox boundaries and governed ASH tool while rejecting foreign businesses and production activation", async () => {
    const metadata = await request(app).get("/api/business-lifecycle/metadata").set(as(ownerId));
    expect(metadata.status).toBe(200);
    expect(metadata.body.contractVersion).toBe("business-lifecycle/v1");
    expect(metadata.body.masterLifecycle.map((stage: any) => stage.key)).toEqual([...BUSINESS_LIFECYCLE_STAGE_KEYS]);
    expect(metadata.body.masterLifecycle).toHaveLength(23);
    expect(metadata.body.supportedRepresentativeModels).toEqual(expect.arrayContaining([...models]));
    expect(metadata.body.boundaries).toMatchObject({
      sandboxAcceptanceOnly: true,
      productionDeployment: false,
      externalPublishing: false,
      realMoneyActivation: false,
      replacesExistingLifecycle: false,
      replacesAshOrExecutiveBrain: false,
      marketplaceOnlyLifecycle: false,
      omegaRequired: false,
    });
    expect(metadata.body.connectedSystems.join(" ")).toEqual(expect.stringContaining("ASH"));
    expect(metadata.body.connectedSystems.join(" ")).toEqual(expect.stringContaining("SGG Exchange"));
    expect(metadata.body.connectedSystems.join(" ")).toEqual(expect.stringContaining("OMEGA"));
    expect(ASH_TOOLS.length).toBe(68);
    expect(ALL_TOOL_DEFS.length).toBe(69);
    expect(getTool("business_lifecycle")?.actionKind?.({ operation: "run_lifecycle" })).toBe("build");

    const foreign = await request(app).post("/api/business-lifecycle/runs").set(as(ownerId)).send({ ...lifecycleInput("ecommerce", `foreign-${Date.now()}`), businessId: otherBusinessId });
    expect(foreign.status).toBe(404);

    const production = await request(app).post("/api/business-lifecycle/runs").set(as(ownerId)).send({ ...lifecycleInput("ecommerce", `production-${Date.now()}`), production: true as never });
    expect([400, 403]).toContain(production.status);

    const invalidModel = await request(app).post("/api/business-lifecycle/runs").set(as(ownerId)).send({ ...lifecycleInput("ecommerce", `invalid-${Date.now()}`), businessModel: "not_a_supported_model" as never });
    expect(invalidModel.status).toBe(400);
  });
});

describe("Phase 36 representative e-commerce lifecycle", () => {
  it("coordinates all 23 master stages end to end in a governed sandbox", async () => {
    const input = lifecycleInput("ecommerce", `main-${Date.now()}`);
    const created = await request(app).post("/api/business-lifecycle/runs").set(as(ownerId)).send(input);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.lifecycle.lifecycleId).toMatch(/^blc_/);
    expect(created.body.lifecycle.sandbox).toBe(true);
    expect(created.body.stages).toHaveLength(23);
    expect(created.body.branches).toHaveLength(6);

    const duplicate = await request(app).post("/api/business-lifecycle/runs").set(as(ownerId)).send(input);
    expect(duplicate.status).toBe(201);
    expect(duplicate.body.duplicate).toBe(true);

    const lifecycleRef = created.body.lifecycle.lifecycleId;
    const prematureRepeat = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/repeat`).set(as(ownerId)).send({ execute: false });
    expect(prematureRepeat.status).toBe(409);

    const run = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/run`).set(as(ownerId)).send({});
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body.lifecycle.status).toBe("completed");
    expect(run.body.lifecycle.completedStages).toBe(23);
    expect(run.body.lifecycle.evidenceSummary).toMatchObject({
      contractVersion: "business-lifecycle/v1",
      sandboxOnly: true,
      representativeModel: "ecommerce",
      allMasterStagesCompleted: true,
      productionDeployment: false,
      externalPublishing: false,
      realMoneyActivation: false,
      guaranteedOutcome: false,
    });

    const stages = run.body.currentCycleStages;
    expect(stages).toHaveLength(23);
    expect(stages.every((stage: any) => stage.status === "completed")).toBe(true);
    expect(stages.map((stage: any) => stage.stageIndex)).toEqual(Array.from({ length: 23 }, (_, index) => index + 1));
    const stage = byStage(stages);
    expect(stage.understand.evidence).toMatchObject({ ventureProvisioned: true, contextTransferredManually: false, canonicalContextContract: "business-context/v1" });
    expect(stage.research.evidence.continuousResearchMissionConfigured).toBe(true);
    expect(stage.discover.evidence.capabilityCount).toBeGreaterThan(0);
    expect(stage.evaluate.evidence.analysisReportId).toBeTruthy();
    expect(stage.evaluate.evidence.apexCoordination).toMatchObject({ contractVersion: "apex-intelligence/v1", duplicateApexCycleCreated: false, competingIntelligenceCreated: false });
    expect(stage.research.evidence.browserExecutionBinding.unauthorizedScraping).toBe(false);
    expect(stage.research.evidence.computerExecutionBinding.unauthorizedControl).toBe(false);
    expect(stage.plan.evidence.growthExperimentId).toBeTruthy();
    expect(stage.authorize.evidence).toMatchObject({ sandboxAuthorized: true, productionAuthorization: "not_granted", realMoneyAuthorization: "not_granted" });
    expect(stage.create.evidence.builderProjectId).toBeGreaterThan(0);
    expect(stage.build.evidence.factoryBuildId).toBeGreaterThan(0);
    expect(stage.connect.evidence.noCredentialValuesExposed).toBe(true);
    expect(stage.test.evidence).toMatchObject({ testsPassed: true, sandboxTestingOnly: true });
    expect(stage.test.evidence.computeExecutionBinding).toMatchObject({
      costEstimateIsForecastNotActualCharge: true,
      liveProviderProvisioningOccurred: false,
      provisioningStillRequiresComputeCreditAuthorization: true,
    });
    expect(stage.test.evidence.computeExecutionBinding.decisionId).toBeTruthy();
    expect(stage.test.evidence.computeExecutionBinding.workloadId).toBeTruthy();
    expect(stage.launch.evidence).toMatchObject({ productionDeployment: false, externalActivation: false });
    expect(stage.market.evidence).toMatchObject({
      channelType: "organic",
      externalPublishing: false,
      paidMediaActivated: false,
      emailSent: false,
      socialPostPublished: false,
      socialPostStatus: "draft",
      socialPublishingDraftOnly: true,
      publishableSchedulerRowCreated: false,
      landingPagePublished: false,
      emailCampaignStatus: "draft",
      mediaSocialEmailLandingPagesCoordinatedAsDraftSurfaces: true,
    });
    expect(stage.market.evidence.acquisitionMediaJobId ?? stage.market.artifactRefs.acquisitionMediaJobId).toBeTruthy();
    expect(stage.market.evidence.creativeId).toBeTruthy();
    expect(stage.market.evidence.socialPostDraftId).toBeTruthy();
    expect(stage.market.evidence.landingPageDraftId).toBeGreaterThan(0);
    expect(stage.market.evidence.emailCampaignDraftId).toBeGreaterThan(0);
    expect(stage.generate_revenue.evidence).toMatchObject({
      exactCentAccounting: true,
      simulatedRevenueEvidence: true,
      externalProviderVerification: false,
      revenueNotGuaranteed: true,
      revenueSynchronizationMatchesOrderNetCents: true,
    });
    expect(stage.generate_revenue.evidence.commerceProductId).toBeTruthy();
    expect(stage.generate_revenue.evidence.customerProfileId).toBeTruthy();
    expect(stage.generate_revenue.evidence.checkoutId).toBeTruthy();
    expect(stage.generate_revenue.evidence.commerceOrderId).toBeTruthy();
    expect(stage.generate_revenue.evidence.revenueCents).toBeGreaterThan(0);
    expect(stage.operate.evidence.operationsWorkflowId).toBeTruthy();
    expect(stage.operate.evidence.computeNecessityDecision).toMatchObject({ decisionId: expect.any(String), decision: expect.any(String) });
    expect(stage.monitor.evidence.monitoringReportId).toBeTruthy();
    expect(stage.maintain.evidence.automatedProductionMutation).toBe(false);
    expect(stage.repair.evidence.repairObjectiveNodeId).toBeTruthy();
    expect(stage.learn.evidence).toMatchObject({ validatedLessonsOnly: true, noModelWeightTrainingClaim: true });
    expect(stage.optimize.evidence.verdict).toBe("pass");
    expect(stage.optimize.evidence.computeEfficiency).toMatchObject({
      decisionCount: expect.any(Number),
      estimatedSavingsMicros: expect.any(Number),
      noComputeAvoidedCount: expect.any(Number),
      estimatesAreForecastsNotActualCharges: true,
    });
    expect(stage.scale.evidence.automaticProductionScaling).toBe(false);
    expect(stage.expand.evidence).toMatchObject({ sggExchangeControlledWorkflowAvailable: true, secureTransferControlledWorkflowAvailable: true, omegaOptionalAndNotRequired: true });
    expect(stage.expand.evidence.exitTransferPreparation.exitTransferPreparationRequested).toBe(false);
    expect(stage.reinvest.evidence).toMatchObject({ controlledReinvestment: true, liveTransferDispatched: false, simulationOnly: true });
    expect(stage.reinvest.evidence.amountCents).toBeGreaterThan(0);
    expect(stage.repeat.evidence).toMatchObject({ continuousOperationSupported: true, automaticUncontrolledLoop: false });

    const eventTypes = run.body.events.map((event: any) => event.eventType);
    expect(eventTypes).toContain("business_lifecycle_created");
    expect(eventTypes).toContain("business_lifecycle_completed");
    expect(eventTypes.filter((type: string) => type === "business_lifecycle_stage_completed").length).toBe(23);

    const detail = await request(app).get(`/api/business-lifecycle/runs/${lifecycleRef}`).set(as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.lifecycle.status).toBe("completed");
    expect(detail.body.branches.map((branch: any) => branch.branchType).sort()).toEqual(["acquisition", "listing", "merging", "selling", "transferring", "valuation"].sort());
    expect(detail.body.branches.every((branch: any) => branch.status === "available_optional")).toBe(true);

    const branch = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/branches/valuation`).set(as(ownerId)).send({ status: "requested", note: "Evaluate a future optional acquisition branch without executing a sale or transfer." });
    expect(branch.status).toBe(200);
    expect(branch.body.executionDeferred).toBe(true);
    expect(branch.body.branch.payload.noOwnershipTransferOrSaleExecuted).toBe(true);

    const repeated = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/repeat`).set(as(ownerId)).send({ execute: false });
    expect(repeated.status).toBe(200);
    expect(repeated.body.lifecycle.cycleNumber).toBe(2);
    expect(repeated.body.lifecycle.status).toBe("ready");
    expect(repeated.body.currentCycleStages).toHaveLength(23);
    expect(repeated.body.currentCycleStages.every((row: any) => row.cycleNumber === 2 && row.status === "pending")).toBe(true);

    const repeatDuplicate = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/repeat`).set(as(ownerId)).send({ execute: false });
    expect(repeatDuplicate.status).toBe(200);
    expect(repeatDuplicate.body.duplicate).toBe(true);
    expect(repeatDuplicate.body.lifecycle.cycleNumber).toBe(2);

    const secondCycle = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/run`).set(as(ownerId)).send({});
    expect(secondCycle.status, JSON.stringify(secondCycle.body)).toBe(200);
    expect(secondCycle.body.lifecycle).toMatchObject({ status: "completed", cycleNumber: 2, completedStages: 23 });
    expect(secondCycle.body.currentCycleStages).toHaveLength(23);
    expect(secondCycle.body.currentCycleStages.every((row: any) => row.cycleNumber === 2 && row.status === "completed")).toBe(true);

    const foreignDetail = await request(app).get(`/api/business-lifecycle/runs/${lifecycleRef}`).set(as(otherId));
    expect(foreignDetail.status).toBe(404);
  }, 600000);
});

describe("Phase 36 representative business-model lifecycle acceptance", () => {
  it.each(models.filter((model) => model !== "ecommerce"))("runs a complete sandbox lifecycle for %s", async (model) => {
    const input = lifecycleInput(model, `acceptance-${Date.now()}`);
    const created = await request(app).post("/api/business-lifecycle/runs").set(as(ownerId)).send(input);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const lifecycleRef = created.body.lifecycle.lifecycleId;
    const run = await request(app).post(`/api/business-lifecycle/runs/${lifecycleRef}/run`).set(as(ownerId)).send({});
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body.lifecycle).toMatchObject({ status: "completed", businessModel: model, completedStages: 23, sandbox: true });
    expect(run.body.lifecycle.evidenceSummary).toMatchObject({ productionDeployment: false, externalPublishing: false, realMoneyActivation: false, guaranteedOutcome: false });
    expect(run.body.currentCycleStages).toHaveLength(23);
    expect(run.body.currentCycleStages.every((stage: any) => stage.status === "completed")).toBe(true);
    const stage = byStage(run.body.currentCycleStages);
    expect(stage.understand.evidence.contextTransferredManually).toBe(false);
    expect(stage.create.evidence.builderProjectId).toBeGreaterThan(0);
    expect(stage.test.evidence.testsPassed).toBe(true);
    expect(stage.market.evidence.externalPublishing).toBe(false);
    expect(stage.generate_revenue.evidence.revenueCents).toBeGreaterThan(0);
    expect(stage.generate_revenue.evidence.commerceOrderId).toBeTruthy();
    expect(stage.generate_revenue.evidence.revenueSynchronizationMatchesOrderNetCents).toBe(true);
    expect(stage.market.evidence.socialPostPublished).toBe(false);
    expect(stage.market.evidence.emailSent).toBe(false);
    expect(stage.optimize.evidence.verdict).toBe("pass");
    expect(stage.reinvest.evidence.amountCents).toBeGreaterThan(0);
    expect(stage.repeat.evidence.continuousOperationSupported).toBe(true);
    for (const row of run.body.currentCycleStages) expect(Array.isArray(row.systemBindings) ? row.systemBindings.length : 0).toBeGreaterThan(0);
  }, 600000);
});
