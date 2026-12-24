/** Project ADAPT orchestration with existing ASH/APEX business intelligence. */
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../lib/apex", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/apex")>();
  return { ...actual, startApexCycle: vi.fn() };
});

import { apexCyclesTable, businessesTable, db, usersTable } from "@workspace/db";
import { startApexCycle } from "../lib/apex";
import { runAdaptBusinessOperation } from "../lib/adapt";

const apexMock = vi.mocked(startApexCycle);
const meta = (value: unknown) => value as Record<string, any>;
let ownerId = 0;
let businessId = 0;
let apexCycleDbId = 0;

beforeAll(async () => {
  const stamp = Date.now();
  const [owner] = await db.insert(usersTable).values({ email: `adapt_orchestration_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" }).returning({ id: usersTable.id });
  ownerId = owner!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "ADAPT orchestration business", businessType: "saas" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  const cycleKey = `apex-adapt-test-${stamp}`;
  const [cycle] = await db.insert(apexCyclesTable).values({
    cycleId: cycleKey,
    userId: ownerId,
    businessId,
    objective: "ADAPT orchestration fixture",
    normalizedObjective: "adapt orchestration fixture",
    idempotencyKey: cycleKey,
  }).returning({ id: apexCyclesTable.id });
  apexCycleDbId = cycle!.id;
  apexMock.mockResolvedValue({ cycle: { id: apexCycleDbId, cycleId: cycleKey }, duplicate: false } as never);
});

describe("Project ADAPT business-operation orchestration", () => {
  it("syncs capabilities and composes the existing APEX cycle without replacing it", async () => {
    const result = await runAdaptBusinessOperation(ownerId, {
      objective: "Assess and prepare an authorized SaaS operation",
      businessId,
      businessIdea: "A compliant subscription operations business",
      softwarePreference: "existing_platform_first",
      idempotencyKey: `adapt-business-operation-test-${Date.now()}`,
    });
    expect(result.operation.status).toBe("completed");
    expect(meta(result.operation.result).apexCycleId).toBeTruthy();
    expect(meta(result.operation.evidence).composedApex).toBe(true);
    expect(meta(result.operation.evidence).productionDeployment).toBe(false);
    expect(meta(result.operation.evidence).realMoneyActivation).toBe(false);
    expect(apexMock).toHaveBeenCalledWith(ownerId, expect.objectContaining({
      objective: "Assess and prepare an authorized SaaS operation",
      businessId,
      notes: "A compliant subscription operations business",
      softwarePreference: "existing_platform_first",
    }));
    expect(result.operation.apexCycleDbId).toBe(apexCycleDbId);
    expect(meta(result.operation.evidence).capabilitySync).toBeTruthy();
  });
});
