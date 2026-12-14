import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import {
  db,
  ashKnowledgeEntriesTable,
  businessesTable,
  learningDecisions,
  learningEvaluations,
  learningEvents,
  learningPackageVersions,
  learningPackages,
  learningResearchCycles,
  learningResearchRuns,
  operationsEvents,
  operationsWorkflowSteps,
  operationsWorkflows,
  usersTable,
} from "@workspace/db";
import { eq, inArray } from "drizzle-orm";

let ownerId: number;
let otherId: number;
const secret = () => process.env.SESSION_SECRET!;
const token = async (userId: number) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
};
const as = async (userId: number) => ({ Authorization: await token(userId) });

const STEP_TITLES: Record<string, string> = {
  consented_customer: "Establish a consented customer relationship",
  accepted_contract: "Advance the pipeline and accept a contract",
  settled_invoice: "Record invoice settlement",
  delivered_service: "Complete recurring service delivery",
  resolved_support: "Resolve customer support",
};

async function makeBusiness(userId: number, name: string) {
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name, businessType: "other", origin: "imported" }).returning();
  return business!;
}

async function seedCompletedWorkflow(userId: number, businessId: number, key: string, options: { objective?: string; eventPayload?: Record<string, unknown>; status?: string } = {}) {
  const stamp = `${key}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const [workflow] = await db.insert(operationsWorkflows).values({
    workflowId: `opwf-test-${stamp}`,
    userId,
    businessId,
    objective: options.objective ?? "Deliver a verified recurring operations service",
    status: options.status ?? "completed",
    idempotencyKey: `wf-${stamp}`,
    completedAt: new Date(),
  }).returning();
  const steps = [];
  let order = 1;
  for (const [stepKey, title] of Object.entries(STEP_TITLES)) {
    const [step] = await db.insert(operationsWorkflowSteps).values({
      stepId: `opstep-${stepKey}-${stamp}`,
      workflowDbId: workflow!.id,
      userId,
      businessId,
      stepKey,
      title,
      stepOrder: order++,
      status: "completed",
      evidence: { verified: true },
      completedAt: new Date(),
    }).returning();
    steps.push(step!);
  }
  const [event] = await db.insert(operationsEvents).values({
    userId,
    businessId,
    workflowDbId: workflow!.id,
    eventKey: `event-${stamp}`,
    entityType: "workflow",
    entityDbId: workflow!.id,
    eventType: "workflow_completed",
    payload: options.eventPayload ?? { verifiedCompletion: true },
  }).returning();
  return { workflow: workflow!, steps, event: event! };
}

async function compileAndActivate(userId: number, businessId: number, key: string) {
  const seeded = await seedCompletedWorkflow(userId, businessId, key);
  const compiled = await request(app).post("/api/learning/packages/compile").set(await as(userId)).send({
    businessId,
    workflowId: seeded.workflow.workflowId,
    name: `Verified operating procedure ${key}`,
    idempotencyKey: `compile-${key}`,
  });
  expect(compiled.status).toBe(201);
  const version = compiled.body.version;
  const evaluated = await request(app).post(`/api/learning/package-versions/${version.versionId}/evaluate`).set(await as(userId)).send({
    scenarioKey: "initial_reuse",
    idempotencyKey: `eval-${key}`,
  });
  expect(evaluated.status).toBe(201);
  expect(evaluated.body.evaluation.verdict).toBe("pass");
  const activated = await request(app).post(`/api/learning/package-versions/${version.versionId}/activate`).set(await as(userId));
  expect(activated.status).toBe(200);
  return { seeded, compiled: compiled.body, evaluation: evaluated.body.evaluation, activated: activated.body };
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p11_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p11_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  await db.delete(learningResearchRuns).where(inArray(learningResearchRuns.userId, userIds));
  await db.delete(learningResearchCycles).where(inArray(learningResearchCycles.userId, userIds));
  await db.delete(learningDecisions).where(inArray(learningDecisions.userId, userIds));
  await db.delete(learningEvaluations).where(inArray(learningEvaluations.userId, userIds));
  await db.delete(learningEvents).where(inArray(learningEvents.userId, userIds));
  await db.delete(learningPackageVersions).where(inArray(learningPackageVersions.userId, userIds));
  await db.delete(learningPackages).where(inArray(learningPackages.userId, userIds));
  await db.delete(ashKnowledgeEntriesTable).where(inArray(ashKnowledgeEntriesTable.userId, userIds));
  await db.delete(operationsEvents).where(inArray(operationsEvents.userId, userIds));
  await db.delete(operationsWorkflowSteps).where(inArray(operationsWorkflowSteps.userId, userIds));
  await db.delete(operationsWorkflows).where(inArray(operationsWorkflows.userId, userIds));
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
      break;
    } catch (error) {
      if (attempt === 4 || !String(error).includes("deadlock detected")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
});

describe("Phase 11 learning lifecycle", () => {
  it("compiles a verified workflow, measures reuse improvement, activates it, and records cited later decisions", async () => {
    const business = await makeBusiness(ownerId, "Learning Co");
    const seeded = await seedCompletedWorkflow(ownerId, business.id, "main");
    const compiled = await request(app).post("/api/learning/packages/compile").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: seeded.workflow.workflowId,
      name: "Recurring service delivery playbook",
      idempotencyKey: "compile-main",
    });
    expect(compiled.status).toBe(201);
    expect(compiled.body.package.status).toBe("draft");
    expect(compiled.body.version.version).toBe(1);
    expect(compiled.body.version.procedureSteps).toHaveLength(5);
    expect(JSON.stringify(compiled.body.version)).not.toContain("@example.com");
    expect(compiled.body.knowledgeEntry.id).toBeGreaterThan(0);

    const duplicateCompile = await request(app).post("/api/learning/packages/compile").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: seeded.workflow.workflowId,
      name: "Recurring service delivery playbook",
      idempotencyKey: "compile-main",
    });
    expect(duplicateCompile.status).toBe(200);
    expect(duplicateCompile.body.duplicate).toBe(true);
    expect((await request(app).post("/api/learning/packages/compile").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: seeded.workflow.workflowId,
      name: "Different package name",
      idempotencyKey: "compile-main",
    })).status).toBe(409);

    const version = compiled.body.version;
    const evaluated = await request(app).post(`/api/learning/package-versions/${version.versionId}/evaluate`).set(await as(ownerId)).send({
      scenarioKey: "initial_reuse",
      idempotencyKey: "eval-main",
    });
    expect(evaluated.status).toBe(201);
    expect(evaluated.body.evaluation).toMatchObject({
      verdict: "pass",
      missingStepReductionPercent: 100,
      failedStepReductionPercent: 100,
    });
    expect(evaluated.body.evaluation.baselineMetrics).toMatchObject({ missingCount: 2, failedCount: 1 });
    expect(evaluated.body.evaluation.reuseMetrics).toMatchObject({ missingCount: 0, failedCount: 0, verifiedCount: 5 });
    const duplicateEvaluation = await request(app).post(`/api/learning/package-versions/${version.versionId}/evaluate`).set(await as(ownerId)).send({
      scenarioKey: "initial_reuse",
      idempotencyKey: "eval-main",
    });
    expect(duplicateEvaluation.status).toBe(200);
    expect(duplicateEvaluation.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/learning/package-versions/${version.versionId}/evaluate`).set(await as(ownerId)).send({
      scenarioKey: "different_scenario",
      idempotencyKey: "eval-main",
    })).status).toBe(409);

    const activated = await request(app).post(`/api/learning/package-versions/${version.versionId}/activate`).set(await as(ownerId));
    expect(activated.status).toBe(200);
    expect(activated.body.package.activeVersion).toBe(1);
    expect(activated.body.version.status).toBe("active");
    const duplicateActivation = await request(app).post(`/api/learning/package-versions/${version.versionId}/activate`).set(await as(ownerId));
    expect(duplicateActivation.status).toBe(200);
    expect(duplicateActivation.body.duplicate).toBe(true);

    const decided = await request(app).post(`/api/learning/packages/${compiled.body.package.packageId}/decide`).set(await as(ownerId)).send({
      decisionType: "operations_planning",
      subject: "Plan the next recurring service customer delivery",
      context: { objective: "Deliver another verified service engagement" },
      idempotencyKey: "decision-main",
    });
    expect(decided.status).toBe(201);
    expect(decided.body.decision.output.recommendedStepKeys).toEqual([
      "consented_customer",
      "accepted_contract",
      "settled_invoice",
      "delivered_service",
      "resolved_support",
    ]);
    expect(decided.body.decision.citations).toContain(`learning_evaluation:${evaluated.body.evaluation.evaluationId}`);
    expect(decided.body.decision.citations.some((citation: string) => citation.startsWith("operations_workflow_step:"))).toBe(true);
    const duplicateDecision = await request(app).post(`/api/learning/packages/${compiled.body.package.packageId}/decide`).set(await as(ownerId)).send({
      decisionType: "operations_planning",
      subject: "Plan the next recurring service customer delivery",
      context: { objective: "Deliver another verified service engagement" },
      idempotencyKey: "decision-main",
    });
    expect(duplicateDecision.status).toBe(200);
    expect(duplicateDecision.body.duplicate).toBe(true);

    const execution = await request(app).post(`/api/learning/packages/${compiled.body.package.packageId}/execute`).set(await as(ownerId)).send({
      title: "Run the next learned service delivery task",
      instructions: "Deliver the next recurring service operations package.",
      context: { objective: "Reuse the verified service workflow" },
      idempotencyKey: "execute-main",
    });
    expect(execution.status).toBe(201);
    expect(execution.body.task.status).toBe("queued");
    expect(execution.body.task.instructions).toContain("Verified learned procedure steps");
    expect(execution.body.task.payload.learningPackageId).toBe(compiled.body.package.packageId);
    expect(execution.body.task.payload.recommendedStepKeys).toHaveLength(5);
    expect(execution.body.task.payload.citations).toContain(`learning_evaluation:${evaluated.body.evaluation.evaluationId}`);
    expect(execution.body.task.payload.evidenceSummary).toMatchObject({ missingStepReductionPercent: 100, failedStepReductionPercent: 100 });
    expect(execution.body.decision.output.operationsTaskId).toBe(execution.body.task.taskId);

    const duplicateExecution = await request(app).post(`/api/learning/packages/${compiled.body.package.packageId}/execute`).set(await as(ownerId)).send({
      title: "Run the next learned service delivery task",
      instructions: "Deliver the next recurring service operations package.",
      context: { objective: "Reuse the verified service workflow" },
      idempotencyKey: "execute-main",
    });
    expect(duplicateExecution.status).toBe(200);
    expect(duplicateExecution.body.duplicate).toBe(true);
    expect(duplicateExecution.body.task.taskId).toBe(execution.body.task.taskId);

    expect((await request(app).post(`/api/operations/tasks/${execution.body.task.taskId}/claim`).set(await as(ownerId)).send({ workerId: "learned-worker", leaseSeconds: 60 })).status).toBe(200);
    const completedExecution = await request(app).post(`/api/operations/tasks/${execution.body.task.taskId}/complete`).set(await as(ownerId)).send({
      workerId: "learned-worker",
      result: { followedLearnedSteps: true },
    });
    expect(completedExecution.status).toBe(200);
    expect(completedExecution.body.task.status).toBe("completed");

    expect((await request(app).get(`/api/learning/packages/${compiled.body.package.packageId}`).set(await as(otherId))).status).toBe(404);
    expect((await request(app).post("/api/learning/packages/compile").set(await as(otherId)).send({
      businessId: business.id,
      workflowId: seeded.workflow.workflowId,
      name: "Cross tenant copy",
      idempotencyKey: "compile-cross-tenant",
    })).status).toBe(403);
  }, 120_000);

  it("upgrades versions, rejects failing activation, and rolls back a failing active package to prior evidence", async () => {
    const business = await makeBusiness(ownerId, "Upgrade Co");
    const initial = await compileAndActivate(ownerId, business.id, "upgrade");
    const pkg = initial.compiled.package;

    const upgraded = await request(app).post(`/api/learning/packages/${pkg.packageId}/versions`).set(await as(ownerId)).send({
      idempotencyKey: "upgrade-v2",
      changeSummary: "Add verified customer success review",
      addSteps: [{ key: "customer_success_check", title: "Review customer success evidence", evidenceRefs: ["operations_event:customer_success_verified"] }],
    });
    expect(upgraded.status).toBe(201);
    const v2 = upgraded.body.version;
    expect(v2.version).toBe(2);
    const duplicateUpgrade = await request(app).post(`/api/learning/packages/${pkg.packageId}/versions`).set(await as(ownerId)).send({
      idempotencyKey: "upgrade-v2",
      changeSummary: "Add verified customer success review",
      addSteps: [{ key: "customer_success_check", title: "Review customer success evidence", evidenceRefs: ["operations_event:customer_success_verified"] }],
    });
    expect(duplicateUpgrade.status).toBe(200);
    expect(duplicateUpgrade.body.duplicate).toBe(true);

    const evaluatedV2 = await request(app).post(`/api/learning/package-versions/${v2.versionId}/evaluate`).set(await as(ownerId)).send({
      scenarioKey: "initial_reuse",
      idempotencyKey: "eval-upgrade-v2",
    });
    expect(evaluatedV2.status).toBe(201);
    expect(evaluatedV2.body.evaluation.verdict).toBe("pass");
    expect((await request(app).post(`/api/learning/package-versions/${v2.versionId}/activate`).set(await as(ownerId))).status).toBe(200);

    const strictEvaluation = await request(app).post(`/api/learning/package-versions/${v2.versionId}/evaluate`).set(await as(ownerId)).send({
      scenarioKey: "post_launch_regression",
      requiredStepKeys: ["consented_customer", "accepted_contract", "settled_invoice", "delivered_service", "resolved_support", "followup_review"],
      idempotencyKey: "eval-upgrade-strict",
    });
    expect(strictEvaluation.status).toBe(201);
    expect(strictEvaluation.body.evaluation.verdict).toBe("fail");
    expect(strictEvaluation.body.evaluation.reuseMetrics.missingStepKeys).toContain("followup_review");
    expect((await request(app).post(`/api/learning/packages/${pkg.packageId}/decide`).set(await as(ownerId)).send({
      decisionType: "operations_task_execution",
      subject: "Do not keep using failing v2 evidence",
      context: {},
      idempotencyKey: "decision-after-strict-failure",
    })).status).toBe(409);

    const rollback = await request(app).post(`/api/learning/packages/${pkg.packageId}/rollback`).set(await as(ownerId)).send({
      reason: "The stricter post-launch evaluation shows the active package misses follow-up review.",
      targetVersion: 1,
      idempotencyKey: "rollback-v2-to-v1",
    });
    expect(rollback.status).toBe(200);
    expect(rollback.body.package.activeVersion).toBe(1);
    expect(rollback.body.rolledBackVersion.version).toBe(2);
    expect(rollback.body.restoredVersion.version).toBe(1);
    const duplicateRollback = await request(app).post(`/api/learning/packages/${pkg.packageId}/rollback`).set(await as(ownerId)).send({
      reason: "The stricter post-launch evaluation shows the active package misses follow-up review.",
      targetVersion: 1,
      idempotencyKey: "rollback-v2-to-v1",
    });
    expect(duplicateRollback.status).toBe(200);
    expect(duplicateRollback.body.duplicate).toBe(true);
    expect(duplicateRollback.body.rolledBackVersion.version).toBe(2);
    expect((await request(app).post(`/api/learning/packages/${pkg.packageId}/rollback`).set(await as(ownerId)).send({
      reason: "A different rollback reason.",
      targetVersion: 1,
      idempotencyKey: "rollback-v2-to-v1",
    })).status).toBe(409);

    const detail = await request(app).get(`/api/learning/packages/${pkg.packageId}`).set(await as(ownerId));
    expect(detail.status).toBe(200);
    expect(detail.body.package.activeVersion).toBe(1);
    expect(detail.body.versions.find((row: any) => row.version === 2)?.status).toBe("rolled_back");
    expect(detail.body.versions.find((row: any) => row.version === 1)?.status).toBe("active");
    expect(detail.body.events.some((row: any) => row.eventType === "learning_package_rolled_back")).toBe(true);

    const brokenUpgrade = await request(app).post(`/api/learning/packages/${pkg.packageId}/versions`).set(await as(ownerId)).send({
      idempotencyKey: "upgrade-broken-v3",
      changeSummary: "Break service evidence for regression coverage",
      breakStepKeys: ["delivered_service"],
    });
    expect(brokenUpgrade.status).toBe(201);
    const brokenEval = await request(app).post(`/api/learning/package-versions/${brokenUpgrade.body.version.versionId}/evaluate`).set(await as(ownerId)).send({
      scenarioKey: "broken_upgrade_check",
      idempotencyKey: "eval-broken-v3",
    });
    expect(brokenEval.body.evaluation.verdict).toBe("fail");
    expect((await request(app).post(`/api/learning/package-versions/${brokenUpgrade.body.version.versionId}/activate`).set(await as(ownerId))).status).toBe(409);
  }, 120_000);

  it("runs recurring learning research with failure analysis and tenant-scoped knowledge memory", async () => {
    const business = await makeBusiness(ownerId, "Research Co");
    await seedCompletedWorkflow(ownerId, business.id, "research", { eventPayload: { crashSignal: true } });
    await db.insert(operationsEvents).values({
      userId: ownerId,
      businessId: business.id,
      eventKey: `failure-${Date.now()}`,
      entityType: "service_run",
      entityDbId: 1,
      eventType: "service_run_crash_reconciliation_required",
      payload: { measuredFailure: true },
    });

    const startAt = new Date(Date.now() - 1000).toISOString();
    const created = await request(app).post("/api/learning/research-cycles").set(await as(ownerId)).send({
      businessId: business.id,
      topic: "Reduce recurring service delivery failures",
      cadence: "weekly",
      startAt,
      idempotencyKey: "cycle-main",
    });
    expect(created.status).toBe(201);
    const duplicate = await request(app).post("/api/learning/research-cycles").set(await as(ownerId)).send({
      businessId: business.id,
      topic: "Reduce recurring service delivery failures",
      cadence: "weekly",
      startAt,
      idempotencyKey: "cycle-main",
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    expect((await request(app).post("/api/learning/research-cycles").set(await as(ownerId)).send({
      businessId: business.id,
      topic: "Reduce recurring service delivery failures",
      cadence: "daily",
      startAt,
      idempotencyKey: "cycle-main",
    })).status).toBe(409);

    const runDue = await request(app).post("/api/learning/research-cycles/run-due").set(await as(ownerId)).send({ businessId: business.id });
    expect(runDue.status).toBe(200);
    expect(runDue.body.runs).toHaveLength(1);
    const result = runDue.body.runs[0];
    expect(result.run.status).toBe("completed");
    expect(result.knowledgeEntry.id).toBeGreaterThan(0);
    expect(result.run.failureAnalysis.operationsFailureEventCount).toBeGreaterThanOrEqual(1);
    expect(result.run.findings.join(" ")).toContain("Measured operations failure signals");
    expect(new Date(result.cycle.nextRunAt).getTime()).toBeGreaterThan(Date.now());

    const listed = await request(app).get(`/api/learning/research-cycles?businessId=${business.id}`).set(await as(ownerId));
    expect(listed.status).toBe(200);
    expect(listed.body.cycles).toEqual(expect.arrayContaining([
      expect.objectContaining({ cycleId: created.body.cycle.cycleId, cadence: "weekly", status: "active" }),
    ]));
    expect(listed.body.cycles[0].lastRunAt).toBeTruthy();
    expect(listed.body.cycles[0].nextRunAt).toBeTruthy();
    expect(listed.body.runs).toEqual(expect.arrayContaining([
      expect.objectContaining({ runId: result.run.runId, status: "completed" }),
    ]));

    const secondRun = await request(app).post("/api/learning/research-cycles/run-due").set(await as(ownerId)).send({ businessId: business.id });
    expect(secondRun.status).toBe(200);
    expect(secondRun.body.runs).toHaveLength(0);
  }, 120_000);

  it("rejects customer-identifying and secret leakage before it can enter reusable learning knowledge", async () => {
    const business = await makeBusiness(ownerId, "Leakage Co");
    const emailWorkflow = await seedCompletedWorkflow(ownerId, business.id, "email-leak", { objective: "Deliver service for buyer@example.com" });
    const emailCompile = await request(app).post("/api/learning/packages/compile").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: emailWorkflow.workflow.workflowId,
      name: "Leaky customer package",
      idempotencyKey: "compile-email-leak",
    });
    expect(emailCompile.status).toBe(422);
    expect(emailCompile.body.error).toContain("customer-identifying email");

    const secretWorkflow = await seedCompletedWorkflow(ownerId, business.id, "secret-leak", { eventPayload: { providerKey: "sk-test_123456789abcdef" } });
    const secretCompile = await request(app).post("/api/learning/packages/compile").set(await as(ownerId)).send({
      businessId: business.id,
      workflowId: secretWorkflow.workflow.workflowId,
      name: "Leaky secret package",
      idempotencyKey: "compile-secret-leak",
    });
    expect(secretCompile.status).toBe(422);
    expect(secretCompile.body.error).toContain("secret-like material");

    const valid = await compileAndActivate(ownerId, business.id, "leak-decision");
    const leakyDecision = await request(app).post(`/api/learning/packages/${valid.compiled.package.packageId}/decide`).set(await as(ownerId)).send({
      decisionType: "operations_planning",
      subject: "Unsafe context must not persist",
      context: { credential: "sk-test_123456789abcdef" },
      idempotencyKey: "decision-secret-leak",
    });
    expect(leakyDecision.status).toBe(422);
  }, 120_000);
});
