/** Project ADAPT core persistence, registry, learning, financial-governance and isolation coverage. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  adaptCapabilities,
  adaptFinancialEntries,
  adaptLearningEvents,
  adaptOperations,
  businessesTable,
  db,
  usersTable,
} from "@workspace/db";
import {
  adaptAutonomyMetrics,
  authorizeAdaptOperationSpend,
  authorizeAdaptOperationSpendWithHumanApproval,
  createAdaptOperation,
  getAdaptOperationDetail,
  getAdaptProcedure,
  listAdaptCapabilities,
  listAdaptProcedures,
  recordAdaptProcedureOutcome,
  revalidateAdaptProcedure,
  recordAdaptAuthorizationReversal,
  recordAdaptFinancialEntry,
  syncAdaptCapabilities,
  upsertAdaptFinancialPolicy,
  upsertAdaptOperationStep,
  upsertAdaptProcedure,
} from "../lib/adapt";
import { getTool } from "../lib/ash-agent/tools";

let ownerId = 0;
let otherId = 0;
let businessId = 0;
const userIds: number[] = [];

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `adapt_core_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `adapt_core_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  userIds.push(ownerId, otherId);
  const [business] = await db.insert(businessesTable).values({ ownerId, name: "ADAPT core fixture", businessType: "ecommerce" }).returning({ id: businessesTable.id });
  businessId = business!.id;
});

afterAll(() => {
  // Immutable learning/financial entries deliberately restrict user deletion.
});

describe("Project ADAPT durable operations", () => {
  it("creates idempotent operations with checkpoint steps and tenant isolation", async () => {
    const first = await createAdaptOperation(ownerId, {
      operationType: "platform_discovery",
      objective: "Discover the unfamiliar Orbit service",
      businessId,
      input: { serviceName: "Orbit" },
      idempotencyKey: "adapt-core-operation-1",
    });
    expect(first.duplicate).toBe(false);
    const duplicate = await createAdaptOperation(ownerId, {
      operationType: "platform_discovery",
      objective: "Discover the unfamiliar Orbit service",
      businessId,
      input: { serviceName: "Orbit" },
      idempotencyKey: "adapt-core-operation-1",
    });
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.operation.id).toBe(first.operation.id);
    await expect(createAdaptOperation(ownerId, {
      operationType: "platform_discovery",
      objective: "Different objective for the same key",
      businessId,
      input: { serviceName: "Different" },
      idempotencyKey: "adapt-core-operation-1",
    })).rejects.toMatchObject({ code: "idempotency_conflict" });

    await upsertAdaptOperationStep(first.operation, { stepKey: "catalog_lookup", stepIndex: 1, status: "completed", output: { candidates: 1 }, markCompleted: true });
    await upsertAdaptOperationStep(first.operation, { stepKey: "catalog_lookup", stepIndex: 1, status: "completed", output: { verified: true }, markCompleted: true });
    const detail = await getAdaptOperationDetail(ownerId, first.operation.operationId);
    expect("error" in detail).toBe(false);
    if (!("error" in detail)) {
      expect(detail.steps.filter((step) => step.stepKey === "catalog_lookup")).toHaveLength(1);
      expect(detail.steps.find((step) => step.stepKey === "catalog_lookup")?.output).toMatchObject({ candidates: 1, verified: true });
    }
    const foreign = await getAdaptOperationDetail(otherId, first.operation.operationId);
    expect(foreign).toMatchObject({ error: "Project ADAPT operation not found", status: 404 });
  });

  it("registers existing execution surfaces and connector providers without fabricating connectors", async () => {
    const result = await syncAdaptCapabilities(ownerId, { businessId });
    expect(result.noFakeConnectorsCreated).toBe(true);
    expect(result.syncedCount).toBeGreaterThanOrEqual(5);
    const capabilities = await listAdaptCapabilities(ownerId, { businessId, limit: 200 });
    const keys = capabilities.map((row) => row.capabilityKey);
    expect(keys).toContain("playwright_browser_agent");
    expect(keys).toContain("durable_runtime_jobs");
    expect(keys).toContain("nexus_compute_execution");
    const rows = await db.select().from(adaptCapabilities).where(eq(adaptCapabilities.userId, otherId));
    expect(rows).toHaveLength(0);
  });
});

describe("Project ADAPT exact financial governance", () => {
  it("fails closed without a policy, enforces exact limits, and never lets human approval bypass hard caps", async () => {
    const noPolicy = await authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 1,
      idempotencyKey: "adapt-core-no-policy",
    });
    expect(noPolicy.decision.allowed).toBe(false);
    expect(noPolicy.decision.reason).toBe("no_financial_policy_for_nonzero_cost");

    await upsertAdaptFinancialPolicy(ownerId, {
      businessId,
      maximumBudgetMicros: 2_000_000,
      dailySpendLimitMicros: 5_000_000,
      monthlySpendLimitMicros: 10_000_000,
      authorizationRequiredAboveMicros: 1_000_000,
    });
    const small = await authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 500_000,
      idempotencyKey: "adapt-core-small-spend",
    });
    expect(small.decision.allowed).toBe(true);
    expect(small.entry?.amountMicros).toBe(500_000);
    await expect(authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 600_000,
      idempotencyKey: "adapt-core-small-spend",
    })).rejects.toMatchObject({ code: "idempotency_conflict" });

    const aboveHardCap = await authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 2_500_000,
      authorizationReference: "owner-explicit-test-approval",
      idempotencyKey: "adapt-core-hard-cap-bypass-attempt",
    });
    expect(aboveHardCap.decision.allowed).toBe(false);
    expect(aboveHardCap.decision.reason).toBe("estimated_cost_exceeds_operation_budget");
    expect(aboveHardCap.entry).toBeNull();

    const thresholdOnly = await authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 1_500_000,
      authorizationReference: "owner-explicit-test-approval",
      idempotencyKey: "adapt-core-threshold-approved",
    });
    expect(thresholdOnly.decision.allowed).toBe(true);
    expect(thresholdOnly.decision.reason).toBe("human_authorization_reference_accepted_within_policy");

    const duplicateBeforeStop = await authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 1_500_000,
      authorizationReference: "owner-explicit-test-approval",
      idempotencyKey: "adapt-core-threshold-approved",
    });
    expect(duplicateBeforeStop.decision.allowed).toBe(true);
    await upsertAdaptFinancialPolicy(ownerId, { businessId, maximumBudgetMicros: 2_000_000, emergencyStop: true });
    const duplicateAfterStop = await authorizeAdaptOperationSpendWithHumanApproval({
      userId: ownerId,
      businessId,
      estimatedCostMicros: 1_500_000,
      authorizationReference: "owner-explicit-test-approval",
      idempotencyKey: "adapt-core-threshold-approved",
    });
    expect(duplicateAfterStop.decision.allowed).toBe(false);
    expect(duplicateAfterStop.decision.reason).toBe("financial_policy_stopped_or_suspended");
    await upsertAdaptFinancialPolicy(ownerId, { businessId, maximumBudgetMicros: 2_000_000, emergencyStop: false });
  });



  it("serializes concurrent authorizations so daily spending limits cannot be bypassed", async () => {
    const [raceBusiness] = await db.insert(businessesTable).values({ ownerId, name: `ADAPT finance race ${Date.now()}`, businessType: "ecommerce" }).returning({ id: businessesTable.id });
    await upsertAdaptFinancialPolicy(ownerId, {
      businessId: raceBusiness!.id,
      maximumBudgetMicros: 1_000_000,
      dailySpendLimitMicros: 1_000_000,
      monthlySpendLimitMicros: 1_000_000,
    });
    const attempts = await Promise.all(Array.from({ length: 10 }, (_, index) => authorizeAdaptOperationSpend({
      userId: ownerId,
      businessId: raceBusiness!.id,
      estimatedCostMicros: 400_000,
      idempotencyKey: `adapt-core-race-${Date.now()}-${index}`,
    })));
    expect(attempts.filter((attempt) => attempt.decision.allowed)).toHaveLength(2);
    expect(attempts.filter((attempt) => !attempt.decision.allowed)).toHaveLength(8);
    expect(attempts.filter((attempt) => !attempt.decision.allowed).every((attempt) => ["estimated_cost_exceeds_daily_spend_limit", "estimated_cost_exceeds_operation_budget", "estimated_cost_exceeds_monthly_spend_limit"].includes(attempt.decision.reason))).toBe(true);
    const debits = await db.select().from(adaptFinancialEntries).where(eq(adaptFinancialEntries.businessId, raceBusiness!.id));
    expect(debits.reduce((sum, row) => sum + row.amountMicros, 0)).toBe(800_000);
  });

  it("does not let late reversals offset unrelated spending inside a later window", async () => {
    const stamp = Date.now();
    const [windowBusiness] = await db.insert(businessesTable).values({ ownerId, name: `ADAPT finance window ${stamp}`, businessType: "ecommerce" }).returning({ id: businessesTable.id });
    await upsertAdaptFinancialPolicy(ownerId, {
      businessId: windowBusiness!.id,
      maximumBudgetMicros: 10_000_000,
      dailySpendLimitMicros: 500_000,
      monthlySpendLimitMicros: 10_000_000,
    });
    const oldAuthorizationKey = `adapt-old-window-auth-${stamp}`;
    await db.insert(adaptFinancialEntries).values({
      financialEntryId: `afe_old_window_${stamp}`,
      userId: ownerId,
      businessId: windowBusiness!.id,
      entryType: "authorized_budget",
      direction: "debit",
      amountMicros: 400_000,
      currency: "USD",
      idempotencyKey: oldAuthorizationKey,
      evidence: { testFixture: "old authorization outside rolling window" },
      createdAt: new Date(Date.now() - 2 * 24 * 60 * 60_000),
    });
    const current = await authorizeAdaptOperationSpend({
      userId: ownerId,
      businessId: windowBusiness!.id,
      estimatedCostMicros: 300_000,
      idempotencyKey: `adapt-current-window-spend-${stamp}`,
    });
    expect(current.decision.allowed).toBe(true);
    await recordAdaptAuthorizationReversal({
      userId: ownerId,
      businessId: windowBusiness!.id,
      amountMicros: 400_000,
      authorizationIdempotencyKey: oldAuthorizationKey,
    });
    const shouldDeny = await authorizeAdaptOperationSpend({
      userId: ownerId,
      businessId: windowBusiness!.id,
      estimatedCostMicros: 400_000,
      idempotencyKey: `adapt-window-limit-check-${stamp}`,
    });
    expect(shouldDeny.decision.allowed).toBe(false);
    expect(shouldDeny.decision.reason).toBe("estimated_cost_exceeds_daily_spend_limit");
    expect(shouldDeny.decision.dailySpentMicros).toBe(300_000);
  });

  it("aggregates exact rolling spend beyond ten thousand older ledger rows", async () => {
    const stamp = Date.now();
    const [ledgerBusiness] = await db.insert(businessesTable).values({ ownerId, name: `ADAPT finance ledger scale ${stamp}`, businessType: "ecommerce" }).returning({ id: businessesTable.id });
    await upsertAdaptFinancialPolicy(ownerId, {
      businessId: ledgerBusiness!.id,
      maximumBudgetMicros: 20_000,
      dailySpendLimitMicros: 1,
      monthlySpendLimitMicros: 20_000,
    });
    await db.execute(sql`
      insert into adapt_financial_entries (
        financial_entry_id, user_id, business_id, entry_type, direction, amount_micros,
        currency, authorization_reference, external_reference, idempotency_key, evidence, created_at
      )
      select
        ${`afe_scale_${stamp}_`} || gs::text,
        ${ownerId},
        ${ledgerBusiness!.id},
        'authorized_budget',
        'debit',
        1,
        'USD',
        '',
        '',
        ${`adapt-scale-old-${stamp}-`} || gs::text,
        '{}'::jsonb,
        now() - interval '2 days'
      from generate_series(1, 10001) as gs
    `);
    const current = await authorizeAdaptOperationSpend({
      userId: ownerId,
      businessId: ledgerBusiness!.id,
      estimatedCostMicros: 1,
      idempotencyKey: `adapt-scale-current-${stamp}`,
    });
    expect(current.decision.allowed).toBe(true);
    const shouldDeny = await authorizeAdaptOperationSpend({
      userId: ownerId,
      businessId: ledgerBusiness!.id,
      estimatedCostMicros: 1,
      idempotencyKey: `adapt-scale-deny-${stamp}`,
    });
    expect(shouldDeny.decision.allowed).toBe(false);
    expect(shouldDeny.decision.reason).toBe("estimated_cost_exceeds_daily_spend_limit");
    expect(shouldDeny.decision.dailySpentMicros).toBe(1);
  });

  it("rejects cross-tenant operation and policy references and conflicting financial idempotency in manual evidence", async () => {
    const [operation] = await db.select().from(adaptOperations).where(eq(adaptOperations.userId, ownerId)).limit(1);
    expect(operation).toBeTruthy();
    await expect(recordAdaptFinancialEntry({
      userId: otherId,
      operationDbId: operation!.id,
      entryType: "expense",
      direction: "debit",
      amountMicros: 1,
      idempotencyKey: `adapt-cross-tenant-entry-${Date.now()}`,
    })).rejects.toMatchObject({ code: "operation_not_found" });
    const manualKey = `adapt-manual-idempotency-${Date.now()}`;
    const manual = await recordAdaptFinancialEntry({
      userId: ownerId,
      businessId,
      entryType: "expense",
      direction: "debit",
      amountMicros: 100,
      externalReference: "manual-evidence-test",
      idempotencyKey: manualKey,
    });
    expect(manual.duplicate).toBe(false);
    const repeated = await recordAdaptFinancialEntry({
      userId: ownerId,
      businessId,
      entryType: "expense",
      direction: "debit",
      amountMicros: 100,
      externalReference: "manual-evidence-test",
      idempotencyKey: manualKey,
    });
    expect(repeated.duplicate).toBe(true);
    await expect(recordAdaptAuthorizationReversal({
      userId: ownerId,
      businessId,
      amountMicros: 100,
      authorizationIdempotencyKey: `missing-authorization-${Date.now()}`,
    })).rejects.toMatchObject({ code: "authorization_reversal_invalid" });
    await expect(recordAdaptFinancialEntry({
      userId: ownerId,
      businessId,
      entryType: "expense",
      direction: "debit",
      amountMicros: 101,
      externalReference: "manual-evidence-test-changed",
      idempotencyKey: manualKey,
    })).rejects.toMatchObject({ code: "idempotency_conflict" });
  });

  it("keeps financial and learning entries database-immutable", async () => {
    const [entry] = await db.select().from(adaptFinancialEntries).where(eq(adaptFinancialEntries.userId, ownerId)).limit(1);
    expect(entry).toBeTruthy();
    const immutableViolation = async (work: Promise<unknown>) => {
      try { await work; return false; } catch (error) { return JSON.stringify(error).includes("immutable") || String((error as { cause?: unknown })?.cause).includes("immutable"); }
    };
    expect(await immutableViolation(db.update(adaptFinancialEntries).set({ amountMicros: 1 }).where(eq(adaptFinancialEntries.id, entry!.id)))).toBe(true);
    expect(await immutableViolation(db.delete(adaptFinancialEntries).where(eq(adaptFinancialEntries.id, entry!.id)))).toBe(true);
    const [event] = await db.select().from(adaptLearningEvents).where(eq(adaptLearningEvents.userId, ownerId)).limit(1);
    if (event) {
      expect(await immutableViolation(db.update(adaptLearningEvents).set({ summary: "tampered" }).where(eq(adaptLearningEvents.id, event.id)))).toBe(true);
    }
  });
});

describe("Project ADAPT learning and measured autonomy", () => {
  it("persists procedure memory, outcomes, revalidation and non-inflated metrics", async () => {
    const procedure = await upsertAdaptProcedure(ownerId, {
      procedureKey: "discover_test_register_reuse",
      name: "Discover test register reuse",
      businessId,
      objectivePattern: "Acquire an unfamiliar platform capability",
      steps: [
        { step: "discover_platform" },
        { step: "interpret_official_documentation" },
        { step: "generate_constrained_integration" },
        { step: "readonly_test" },
        { step: "explicit_approval" },
        { step: "reuse" },
      ],
      requiredCapabilities: ["playwright_browser_agent", "durable_runtime_jobs"],
    });
    expect(procedure.status).toBe("active");
    const outcome = await recordAdaptProcedureOutcome(ownerId, procedure.id, { success: true, summary: "Test outcome" });
    expect(outcome.procedure.successCount).toBe(1);
    expect(outcome.procedure.effectivenessBasisPoints).toBe(10_000);
    const revalidated = await revalidateAdaptProcedure(ownerId, procedure.id, { success: true });
    expect(revalidated.procedure.status).toBe("active");
    const procedures = await listAdaptProcedures(ownerId, { businessId });
    expect(procedures.some((row) => row.id === procedure.id)).toBe(true);

    const generic = await upsertAdaptProcedure(ownerId, {
      procedureKey: `generic_platform_discovery_${Date.now()}`,
      name: "Generic platform discovery procedure",
      scope: "global_generic",
      tenantSensitivity: "public_generic",
      objectivePattern: "Discover any unfamiliar platform safely",
      steps: [{ step: "fetch_official_documentation" }, { step: "generate_constrained_adapter" }],
    });
    expect(generic.tenantSensitivity).toBe("public_generic");
    const otherProcedures = await listAdaptProcedures(otherId);
    expect(otherProcedures.some((row) => row.id === generic.id)).toBe(true);
    expect((await getAdaptProcedure(otherId, generic.id))?.id).toBe(generic.id);
    await expect(recordAdaptProcedureOutcome(otherId, generic.id, { success: true })).rejects.toMatchObject({ code: "procedure_not_found" });

    const metrics = await adaptAutonomyMetrics(ownerId, { businessId });
    expect(metrics.measurementIntegrity.measuredByCompletedWorkflowsAndVerifiedOutcomes).toBe(true);
    expect(metrics.measurementIntegrity.artificiallyInflatedTaskCountsExcluded).toBe(true);
    expect(metrics.measurementIntegrity.autonomyTargetClaimed).toBe(false);
    expect(metrics.executionCosts.exactIntegerMicros).toBe(true);
  });

  it("exposes Project ADAPT to ASH as a governed server tool without self-authorizing financial control", async () => {
    const tool = getTool("adapt_operations");
    expect(tool).toBeTruthy();
    expect(tool?.kind).toBe("server");
    expect(tool?.description).toContain("does not bypass");
    expect(JSON.stringify(tool?.parameters)).toContain('"integration_lifecycle"');
    expect(JSON.stringify(tool?.parameters)).not.toContain('"financial_policy"');
    expect(typeof tool?.actionKind === "function" ? tool.actionKind({ operation: "integration_lifecycle" }) : null).toBe("read");
    const metadata = await tool?.run?.(ownerId, { operation: "metadata" });
    expect(metadata).toMatchObject({ connectorLifecycleContractVersion: "ascension.adapt-connector-lifecycle.v1", usesOpenRouterExclusively: true });
    const denied = await tool?.run?.(ownerId, { operation: "financial_policy", input: { businessId, maximumBudgetMicros: 999_000_000 } });
    expect(denied).toMatchObject({ status: 403 });
    const selfApproval = await tool?.run?.(ownerId, { operation: "approve_integration", integrationRef: "air_test" });
    expect(selfApproval).toMatchObject({ status: 403 });
  });
});

describe("Project ADAPT migration contract", () => {
  it("has the required tables and immutable triggers in the validation database", async () => {
    const tables = await db.execute(sql`select table_name from information_schema.tables where table_schema='public' and table_name in ('adapt_operations','adapt_operation_steps','adapt_platform_profiles','adapt_capabilities','adapt_integration_runs','adapt_execution_requests','adapt_procedure_memory','adapt_learning_events','adapt_financial_policies','adapt_financial_entries','adapt_domain_assets','adapt_domain_evaluations','adapt_domain_transactions')`);
    expect(tables.rows).toHaveLength(13);
    const triggers = await db.execute(sql`select tgname from pg_trigger where tgname in ('adapt_financial_entries_no_update','adapt_financial_entries_no_delete','adapt_learning_events_no_update','adapt_learning_events_no_delete')`);
    expect(triggers.rows).toHaveLength(4);
    const operations = await db.select().from(adaptOperations).where(eq(adaptOperations.userId, ownerId)).limit(1);
    expect(operations.length).toBeGreaterThan(0);
  });
});
