import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  adaptOperations,
  ashMissionsTable,
  businessesTable,
  db,
  economyLedgerEntries,
  omegaPermissionRequests,
  omegaWorkforceTasks,
  usersTable,
} from "@workspace/db";
import { businessOperatingSystemContract, businessOperatingSystemAutonomyMetrics } from "../lib/nexus/business-operating-system";
import { nexusFrontendIntegrationSpec } from "../lib/nexus/frontend-integration";
import { lifecycleRequestsExitOrTransferPreparation, prepareLifecycleExitTransfer } from "../lib/business-lifecycle";
import { initializeCognitiveFoundation } from "../lib/cognitive-foundation";
import { listBrains } from "../lib/cognitive-foundation/brain-registry";

const stamp = Date.now();
let userId: number;
let businessId: number;

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function auth(id: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  return { Authorization: `Bearer ${jwt.sign({ sub: id, email: user!.email ?? "", role: user!.role ?? "USER", tokenVersion: user!.tokenVersion }, process.env.SESSION_SECRET!)}` };
}

beforeAll(async () => {
  const [user] = await db.insert(usersTable).values({
    email: `phaseh-${stamp}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
  }).returning({ id: usersTable.id });
  userId = user!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId: userId,
    name: `Phase H controlled business ${stamp}`,
    businessType: "saas",
    typeKey: "saas",
    revenueModel: "subscription",
  }).returning({ id: businessesTable.id });
  businessId = business!.id;
}, 60_000);


describe.sequential("ASCENSION final Phase H business operating system", () => {
  it("exposes a complete machine-readable ten-capability lifecycle and exchange contract without production overclaiming", async () => {
    initializeCognitiveFoundation();
    const registeredBrainNames = new Set(listBrains().map((brain) => brain.name));
    const contract = businessOperatingSystemContract();
    expect(contract.nexusCapabilities).toHaveLength(10);
    expect(contract.lifecycleCoverageComplete).toBe(true);
    expect(contract.lifecycleCoverage).toHaveLength(14);
    expect(contract.lifecycleStageCount).toBe(23);
    expect(contract.multiBusinessOperations.targetConcurrentBusinessesPerAuthorizedPortfolio).toBe(20);
    expect(contract.multiBusinessOperations.measuredNotUnlimited).toBe(true);
    expect(contract.sggExchange.internalOwnershipRecordsAreNotExternalLegalOwnership).toBe(true);
    expect(contract.sggExchange.controlledWorkflows).toEqual(expect.arrayContaining([
      "listings", "business passports", "valuation evidence", "due diligence", "buyer and seller authorization",
      "asset inventories", "transfer preparation", "ownership verification", "secure transfer state", "dispute and recovery handling",
    ]));
    for (const capability of contract.nexusCapabilities) {
      expect(capability.executionIntegration.specializedBrainBackingSystems.length).toBeGreaterThan(0);
      for (const brainName of capability.executionIntegration.specializedBrainBackingSystems) expect(registeredBrainNames.has(brainName)).toBe(true);
      expect(capability.executionIntegration.authorizationControls.length).toBeGreaterThan(0);
      expect(capability.executionIntegration.strictAccounting.exactIntegerMicroAccounting).toBe(true);
      expect(capability.executionIntegration.frontendContract.recommendedPage).toBe("business_operating_system");
    }

    const spec = nexusFrontendIntegrationSpec() as any;
    expect(spec.pages.business_operating_system.requiredEndpoints).toContain("GET /api/adapt/autonomy-metrics");
    expect(spec.pages.business_operating_system.operationalBehavior.join(" ")).toContain("must never bypass approval");

    const response = await request(app).get("/api/adapt/business-operating-system-contract").set(await auth(userId));
    expect(response.status).toBe(200);
    expect(response.body.lifecycleCoverageComplete).toBe(true);
    expect(response.body.nexusCapabilities).toHaveLength(10);
  }, 60_000);

  it("measures autonomous, approval, external-verification, human-expertise, failed and intervention-time categories truthfully", async () => {
    const now = Date.now();
    const suffix = randomUUID();
    await db.insert(adaptOperations).values([
      {
        operationId: `phh-auto-${suffix}`, userId, businessId, operationType: "business_operation", status: "completed",
        objective: "autonomous controlled operation", payloadHash: hash(["auto", suffix]), idempotencyKey: `phh-auto-${suffix}`,
        autonomyClass: "bounded_autonomous", humanInterventionRequired: false, startedAt: new Date(now - 10_000), completedAt: new Date(now - 9_000),
      },
      {
        operationId: `phh-approval-${suffix}`, userId, businessId, operationType: "business_operation", status: "completed",
        objective: "approval controlled operation", payloadHash: hash(["approval", suffix]), idempotencyKey: `phh-approval-${suffix}`,
        autonomyClass: "human_authorized", humanInterventionRequired: false, startedAt: new Date(now - 9_000), completedAt: new Date(now - 8_000),
      },
      {
        operationId: `phh-external-${suffix}`, userId, businessId, operationType: "business_operation", status: "waiting_external",
        objective: "external verification operation", payloadHash: hash(["external", suffix]), idempotencyKey: `phh-external-${suffix}`,
        autonomyClass: "bounded_autonomous", humanInterventionRequired: false,
      },
      {
        operationId: `phh-human-${suffix}`, userId, businessId, operationType: "business_operation", status: "completed",
        objective: "human expertise operation", payloadHash: hash(["human", suffix]), idempotencyKey: `phh-human-${suffix}`,
        autonomyClass: "human_required", humanInterventionRequired: true, interventionReason: "licensed legal review required",
        startedAt: new Date(now - 8_000), completedAt: new Date(now - 7_000),
      },
      {
        operationId: `phh-failed-${suffix}`, userId, businessId, operationType: "business_operation", status: "failed",
        objective: "failed controlled operation", payloadHash: hash(["failed", suffix]), idempotencyKey: `phh-failed-${suffix}`,
        autonomyClass: "bounded_autonomous", humanInterventionRequired: false,
      },
    ]);
    const omegaRows = await db.insert(omegaWorkforceTasks).values([
      {
        taskId: `phh-omega-auto-${suffix}`, userId, businessId, departmentKey: "operations", roleKey: "operator",
        title: "autonomous omega task", instructions: "complete controlled measurement", status: "completed", requiresReview: false,
        idempotencyKey: `phh-omega-auto-${suffix}`, completedAt: new Date(now - 6_000),
      },
      {
        taskId: `phh-omega-approval-${suffix}`, userId, businessId, departmentKey: "operations", roleKey: "operator",
        title: "approval omega task", instructions: "complete after permission", status: "completed", requiresReview: false,
        idempotencyKey: `phh-omega-approval-${suffix}`, completedAt: new Date(now - 5_000),
      },
    ]).returning({ id: omegaWorkforceTasks.id });
    await db.insert(omegaPermissionRequests).values({
      permissionRequestId: `phh-perm-${suffix}`,
      userId,
      taskDbId: omegaRows[1]!.id,
      permissionScope: "business_operation",
      action: "controlled sandbox operation",
      reason: "measure approval latency",
      status: "approved",
      payload: {},
      payloadHash: hash(["permission", suffix]),
      decision: "approved",
      createdAt: new Date(now - 10_000),
      decidedAt: new Date(now - 5_000),
      idempotencyKey: `phh-perm-${suffix}`,
    });
    await db.insert(ashMissionsTable).values([
      { userId, businessId, goal: "autonomous measurement mission", status: "completed", completedAt: new Date(now - 4_000) },
      { userId, businessId, goal: "failed measurement mission", status: "failed" },
    ]);

    const direct = await businessOperatingSystemAutonomyMetrics(userId, { businessId });
    expect(direct.totals).toMatchObject({
      tasksCompletedAutonomously: 3,
      tasksRequiringApproval: 2,
      tasksRequiringExternalVerification: 1,
      tasksRequiringHumanExpertise: 1,
      failedOrBlockedTasks: 2,
      terminalMeasuredUnits: 8,
      autonomousTerminalCompletionRateBasisPoints: 3750,
      timeSpentInHumanInterventionMsLowerBound: 5_000,
    });
    expect(direct.measurementBoundaries.approximately90PercentAutonomyObjectiveEngineeringTargetNotGuarantee).toBe(true);
    expect(direct.measurementBoundaries.humanVerificationAndAuthorizationNeverBypassedForMetrics).toBe(true);

    const response = await request(app).get(`/api/adapt/autonomy-metrics?businessId=${businessId}`).set(await auth(userId));
    expect(response.status).toBe(200);
    expect(response.body.businessOperatingSystem.totals.tasksCompletedAutonomously).toBe(3);
    expect(response.body.businessOperatingSystem.totals.timeSpentInHumanInterventionMsLowerBound).toBe(5_000);
  }, 60_000);

  it("prepares controlled exit transfer evidence through SGG Exchange without publication or external ownership mutation", async () => {
    expect(lifecycleRequestsExitOrTransferPreparation("prepare the business for sale and controlled transfer")).toBe(true);
    expect(lifecycleRequestsExitOrTransferPreparation("scale ordinary operations")).toBe(false);
    const occurredAt = new Date();
    await db.insert(economyLedgerEntries).values([
      {
        entryId: `phaseh-revenue-${randomUUID()}`, userId, businessId, category: "receipt", amountCents: 200_000,
        cashImpactCents: 200_000, currency: "USD", occurredAt, idempotencyKey: `phaseh-revenue-${randomUUID()}`,
      },
      {
        entryId: `phaseh-expense-${randomUUID()}`, userId, businessId, category: "operating_expense", amountCents: 50_000,
        cashImpactCents: -50_000, currency: "USD", occurredAt, idempotencyKey: `phaseh-expense-${randomUUID()}`,
      },
    ]);
    const evidence = await prepareLifecycleExitTransfer(userId, {
      businessId,
      objective: "prepare the business for sale and controlled transfer preparation",
      idempotencyKey: `phaseh-exit-${stamp}-${randomUUID()}`,
    });
    expect(evidence).toMatchObject({
      exitTransferPreparationRequested: true,
      controlledPreparationExecuted: true,
      listingVisibility: "unlisted",
      listingPublished: false,
      externalSettlementEscrowBindingAgreementsAndAccountOwnershipMutationRequireSeparateAuthorization: true,
    });
    expect(evidence.ownershipVerificationId).toBeTruthy();
    expect(evidence.passportId).toBeTruthy();
    expect(evidence.valuationId).toBeTruthy();
    expect(evidence.listingId).toBeTruthy();
    expect(evidence.ownershipBoundary).toContain("not external legal ownership");

    const [unmeasured] = await db.insert(businessesTable).values({
      ownerId: userId,
      name: `Phase H unmeasured business ${stamp}`,
      businessType: "saas",
      typeKey: "saas",
    }).returning({ id: businessesTable.id });
    const deferred = await prepareLifecycleExitTransfer(userId, {
      businessId: unmeasured!.id,
      objective: "prepare the business for transfer preparation",
      idempotencyKey: `phaseh-exit-unmeasured-${stamp}-${randomUUID()}`,
    });
    expect(deferred).toMatchObject({
      controlledPreparationExecuted: true,
      listingId: null,
      listingStatus: "deferred_insufficient_verified_financial_evidence",
      listingPublished: false,
      listingPreparationDeferredRatherThanFabricatingZeroPriceEvidence: true,
    });
    expect(deferred.passportId).toBeTruthy();
    expect(deferred.valuationId).toBeTruthy();
  }, 60_000);
});
