import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  businessesTable,
  db,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceReviews,
  omegaWorkforceTasks,
  runtimeJobsTable,
  usersTable,
} from "@workspace/db";
import { coordinateOmegaSpecialistProject, listOmegaProjectEvidence, OMEGA_PROJECT_CONTRACT_VERSION } from "../lib/omega-workforce/project-execution";

async function makeUser(prefix: string): Promise<number> {
  const [user] = await db.insert(usersTable).values({
    email: `phase17-${prefix}-${randomUUID()}@test.internal`,
    role: "USER",
    membershipStatus: "active",
    membershipTier: "starter",
    creditsBalance: 1_000,
  }).returning({ id: usersTable.id });
  return user!.id;
}

async function makeBusiness(ownerId: number): Promise<number> {
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: `Phase 17 OMEGA ${randomUUID()}`,
    businessType: "saas",
    revenueModel: "controlled business services",
    status: "active",
  }).returning({ id: businessesTable.id });
  return business!.id;
}

function projectInput(userId: number, businessId: number, projectKey: string) {
  return {
    projectKey,
    userId,
    businessId,
    objective: "Build the controlled operating plan for a software-enabled online service business without external activation.",
    maxParallel: 2,
    tasks: [
      {
        key: "architecture",
        departmentKey: "software-architecture",
        title: "Assess software architecture",
        instructions: "Produce bounded architecture evidence for the controlled software-enabled business objective.",
        costBudgetCents: 25,
      },
      {
        key: "market-research",
        departmentKey: "business-research",
        title: "Assess market evidence",
        instructions: "Produce bounded business research evidence for the controlled software-enabled business objective.",
        costBudgetCents: 25,
      },
      {
        key: "operations",
        departmentKey: "business-operations",
        title: "Synthesize operating workflow",
        instructions: "Consume the upstream architecture and research evidence to produce a controlled operations workflow.",
        dependsOn: ["architecture", "market-research"],
        costBudgetCents: 25,
      },
      {
        key: "finance",
        departmentKey: "financial-revenue-intelligence",
        title: "Assess exact cost evidence",
        instructions: "Consume the operating workflow evidence and produce exact-cent cost controls without guaranteeing financial outcomes.",
        dependsOn: ["operations"],
        costBudgetCents: 25,
      },
    ],
  };
}

describe("ASCENSION Phase 17 OMEGA workforce operations", () => {
  it("executes a multi-disciplinary software and business project through the shared runtime with collaboration, review and exact cost evidence", async () => {
    const userId = await makeUser("omega-project");
    const businessId = await makeBusiness(userId);
    const projectKey = `p17-${randomUUID().slice(0, 8)}`;

    const first = await coordinateOmegaSpecialistProject(projectInput(userId, businessId, projectKey));
    expect(first.contractVersion).toBe(OMEGA_PROJECT_CONTRACT_VERSION);
    expect(first.status).toBe("completed");
    expect(first.parallelExecutionVerified).toBe(true);
    expect(first.parallelGroups[0]?.slice().sort()).toEqual(["architecture", "market-research"]);
    expect(first.departmentsUsed).toEqual(["business-operations", "business-research", "financial-revenue-intelligence", "software-architecture"]);
    expect(first.tasks).toHaveLength(4);
    expect(first.tasks.every((task) => task.status === "completed" && task.runtimeJobStatus === "completed")).toBe(true);
    expect(first.reviewedDeliverables).toBe(true);
    expect(first.structuredResultsExchanged).toBe(true);
    expect(first.handoffCount).toBe(2);
    expect(first.totalCostCents).toBeGreaterThan(0);
    expect(first.runtimeJobsCompleted).toBe(4);
    expect(first.continuous150AgentsRunning).toBe(false);

    const taskIds = first.tasks.map((task) => String(task.taskId));
    const runtimeJobIds = first.tasks.map((task) => String(task.runtimeJobId));
    const taskRows = await db.select().from(omegaWorkforceTasks).where(inArray(omegaWorkforceTasks.taskId, taskIds));
    expect(taskRows).toHaveLength(4);
    expect(taskRows.every((task) => task.status === "completed" && task.reviewDecision === "approved")).toBe(true);
    expect(taskRows.reduce((sum, task) => sum + task.costCents, 0)).toBe(first.totalCostCents);

    const operations = taskRows.find((task) => task.departmentKey === "business-operations");
    const finance = taskRows.find((task) => task.departmentKey === "financial-revenue-intelligence");
    const operationsInput = operations?.input as Record<string, unknown>;
    const financeInput = finance?.input as Record<string, unknown>;
    expect(Object.keys((operationsInput?.upstreamEvidence ?? {}) as Record<string, unknown>).sort()).toEqual(["architecture", "market-research"]);
    expect(Object.keys((financeInput?.upstreamEvidence ?? {}) as Record<string, unknown>)).toEqual(["operations"]);

    const runtimeRows = await db.select().from(runtimeJobsTable).where(inArray(runtimeJobsTable.jobId, runtimeJobIds));
    expect(runtimeRows).toHaveLength(4);
    expect(runtimeRows.every((job) => job.status === "completed" && (job.result as Record<string, unknown> | null)?.omegaProjectExecution === true)).toBe(true);

    const reviews = await db.select().from(omegaWorkforceReviews).where(inArray(omegaWorkforceReviews.subjectTaskDbId, taskRows.map((task) => task.id)));
    expect(reviews).toHaveLength(4);
    expect(reviews.every((review) => review.status === "completed" && review.decision === "approved" && Number(review.score) >= 80)).toBe(true);
    expect(new Set(reviews.map((review) => review.reviewerAgentDbId)).size).toBe(1);

    const evidence = await listOmegaProjectEvidence(userId, projectKey);
    const handoffs = evidence.events.filter((event) => event.eventType === "project.handoff");
    expect(handoffs).toHaveLength(2);
    expect(handoffs.every((event) => (event.payload as Record<string, unknown>).structuredResultsExchanged === true)).toBe(true);

    const [policyAfterFirst] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).limit(1);
    expect(policyAfterFirst?.spentCents).toBe(first.totalCostCents);
    expect(policyAfterFirst?.reservedCents).toBe(0);

    const replay = await coordinateOmegaSpecialistProject(projectInput(userId, businessId, projectKey));
    expect(replay.status).toBe("completed");
    expect(replay.duplicateTasksReused).toBe(true);
    expect(replay.totalCostCents).toBe(first.totalCostCents);
    const [policyAfterReplay] = await db.select().from(omegaWorkforcePolicies).where(eq(omegaWorkforcePolicies.userId, userId)).limit(1);
    expect(policyAfterReplay?.spentCents).toBe(first.totalCostCents);

    const replayedTaskRows = await db.select().from(omegaWorkforceTasks).where(inArray(omegaWorkforceTasks.taskId, taskIds));
    expect(replayedTaskRows).toHaveLength(4);
    const duplicateEvents = await db.select().from(omegaWorkforceEvents).where(and(
      eq(omegaWorkforceEvents.userId, userId),
      eq(omegaWorkforceEvents.eventType, "project.handoff"),
    ));
    expect(duplicateEvents).toHaveLength(2);
  }, 180_000);

  it("rejects cyclic specialist collaboration before work is created and enforces business ownership", async () => {
    const ownerId = await makeUser("owner");
    const otherUserId = await makeUser("other");
    const businessId = await makeBusiness(ownerId);
    const cyclic = {
      projectKey: `p17bad-${randomUUID().slice(0, 8)}`,
      userId: ownerId,
      businessId,
      objective: "Validate that cyclic specialist collaboration is rejected before execution.",
      tasks: [
        { key: "first", departmentKey: "software-architecture", title: "First", instructions: "First controlled task.", dependsOn: ["second"] },
        { key: "second", departmentKey: "business-research", title: "Second", instructions: "Second controlled task.", dependsOn: ["first"] },
      ],
    };
    await expect(coordinateOmegaSpecialistProject(cyclic)).rejects.toThrow(/cycles/);
    const rows = await db.select().from(omegaWorkforceTasks).where(eq(omegaWorkforceTasks.userId, ownerId));
    expect(rows.filter((task) => task.idempotencyKey.startsWith(cyclic.projectKey))).toHaveLength(0);

    const input = projectInput(otherUserId, businessId, `p17own-${randomUUID().slice(0, 8)}`);
    await expect(coordinateOmegaSpecialistProject(input)).rejects.toThrow(/business was not found/);
  });
});
