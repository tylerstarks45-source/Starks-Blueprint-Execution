import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import app from "../app";
import { desc, eq, inArray } from "drizzle-orm";
import { db, businessesTable, commerceProducts, economyReservations, openrouterUsageTable, creditTransactionsTable, systemLogsTable, usersTable, ashControlSettingsTable } from "@workspace/db";
import { runAshTurn } from "../lib/ash-agent";
import { ALL_TOOL_DEFS, ASH_TOOLS, getTool } from "../lib/ash-agent/tools";

const fetchSpy = vi.spyOn(globalThis, "fetch");
let ownerId: number;
let otherId: number;
let ownBiz: number;
let otherBiz: number;

const reply = (message: Record<string, unknown>) => new Response(JSON.stringify({
  model: "test/model",
  choices: [{ message }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000001 },
}), { status: 200, headers: { "Content-Type": "application/json" } });
const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const as = (userId: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: userId, email: "", role: "USER", tokenVersion: 1 }, process.env.SESSION_SECRET!)}` });

beforeAll(async () => {
  process.env.OPENROUTER_API_KEY = "test-key";
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p28_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", creditsBalance: 100, tokenVersion: 1 },
    { email: `p28_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter", tokenVersion: 1 },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
  const businesses = await db.insert(businessesTable).values([
    { ownerId, name: "Phase 28 Owned Co", businessType: "ecommerce" },
    { ownerId: otherId, name: "Phase 28 Other Co", businessType: "agency" },
  ]).returning({ id: businessesTable.id });
  ownBiz = businesses[0]!.id;
  otherBiz = businesses[1]!.id;
}, 120000);

afterEach(() => fetchSpy.mockReset());

afterAll(async () => {
  await db.delete(businessesTable).where(inArray(businessesTable.id, [ownBiz, otherBiz]));
  for (const userId of [ownerId, otherId]) {
    await db.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, userId));
    await db.delete(openrouterUsageTable).where(eq(openrouterUsageTable.userId, userId));
    await db.delete(usersTable).where(eq(usersTable.id, userId));
  }
}, 120000);

async function runTool(name: string, args: Record<string, unknown>, userId = ownerId): Promise<any> {
  const spec = getTool(name);
  expect(spec, `${name} should be registered`).toBeTruthy();
  return spec!.run!(userId, args);
}

describe("Phase 28 ASH capability registry", () => {
  it("preserves the existing native tools and adds bounded governed capability groups", () => {
    const names = ASH_TOOLS.map((tool) => tool.function.name);
    for (const existing of ["list_businesses", "create_business", "start_mission", "research", "navigate", "file", "connector_action", "schedule_post"]) expect(names).toContain(existing);
    for (const added of ["account_settings", "business_maintenance", "mission_control", "software_factory", "software_engineering", "commerce_operations", "customer_acquisition", "business_operations", "learning_operations", "business_economy", "device_control", "browser_intelligence", "browser_task", "adapt_operations"]) {
      expect(names).toContain(added);
      expect(getTool(added)?.kind).toBe("server");
    }
    expect(names).not.toContain("invoke_api");
    expect(getTool("assist_connection")?.actionKind?.({})).toBe("connect_service");
    expect(names.length).toBe(68);
    expect(ALL_TOOL_DEFS.length).toBe(69);
  });
});

describe("Phase 28 natural-language execution", () => {
  it("creates a real commerce product from a model-selected governed tool call", async () => {
    const title = `ASH capability product ${Date.now()}`;
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "commerce_operations", { operation: "create_product", input: { businessId: ownBiz, title, productType: "digital", basePrice: 19, currency: "USD", isDigital: true } })] }))
      .mockResolvedValueOnce(reply({ content: "Created the product." }));
    const turn = await runAshTurn({ userId: ownerId, message: "ASH, create a digital product for my business", history: [], businessId: ownBiz });
    expect(turn.content).toBe("Created the product.");
    const step = turn.steps.find((item) => item.tool === "commerce_operations");
    expect(step).toMatchObject({ ok: true });
    const rows = await db.select().from(commerceProducts).where(eq(commerceProducts.title, title));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: ownerId, businessId: ownBiz, productType: "digital", status: "draft" });
  });

  it("keeps unknown-cost lifecycle spend behind approval even in autopilot", async () => {
    await db.insert(ashControlSettingsTable).values({ userId: ownerId, businessId: null, level: "autopilot", dailySpendLimitCents: 1000000, monthlySpendLimitCents: 1000000, approvalRequired: [] });
    try {
      const wallet = await runTool("business_economy", { operation: "create_wallet", input: { businessId: ownBiz, name: `Autopilot wallet ${Date.now()}`, currency: "USD" } });
      fetchSpy
        .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "business_economy", { operation: "create_reservation", businessId: ownBiz, input: { walletId: wallet.wallet.walletId, amountCents: 100, purpose: "unknown-cost policy check" } })] }))
        .mockResolvedValueOnce(reply({ content: "Approval required." }));
      const turn = await runAshTurn({ userId: ownerId, message: "Reserve one dollar", history: [], businessId: ownBiz });
      const step = turn.steps.find((item) => item.tool === "business_economy");
      expect(step?.approvalId).toBeTypeOf("number");
    } finally {
      await db.delete(ashControlSettingsTable).where(eq(ashControlSettingsTable.userId, ownerId));
    }
  });

  it("refuses a cross-tenant business operation instead of reporting success", async () => {
    const title = `ASH forbidden product ${Date.now()}`;
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "commerce_operations", { operation: "create_product", input: { businessId: otherBiz, title, productType: "digital", basePrice: 19, currency: "USD", isDigital: true } })] }))
      .mockResolvedValueOnce(reply({ content: "I cannot access that business." }));
    const turn = await runAshTurn({ userId: ownerId, message: "Create this in the other business", history: [] });
    const step = turn.steps.find((item) => item.tool === "commerce_operations");
    expect(step).toMatchObject({ ok: false });
    expect(await db.select().from(commerceProducts).where(eq(commerceProducts.title, title))).toHaveLength(0);
  });

  it("queues spend-classified reservation for approval and executes it only after owner approval", async () => {
    const wallet = await runTool("business_economy", {
      operation: "create_wallet",
      input: { businessId: ownBiz, name: `Approval wallet ${Date.now()}`, currency: "USD" },
    });
    expect(wallet.error).toBeUndefined();
    const funding = await runTool("business_economy", {
      operation: "record_ledger_entry",
      input: { businessId: ownBiz, walletId: wallet.wallet.walletId, category: "receipt", amountCents: 10000, cashImpactCents: 10000, currency: "USD" },
    });
    expect(funding.error).toBeUndefined();
    const purpose = `Owner approved reserve ${Date.now()}`;
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "business_economy", { operation: "create_reservation", businessId: ownBiz, input: { walletId: wallet.wallet.walletId, amountCents: 5000, purpose } })] }))
      .mockResolvedValueOnce(reply({ content: "Waiting for approval." }));
    const turn = await runAshTurn({ userId: ownerId, message: "Reserve fifty dollars for this approved test", history: [], businessId: ownBiz });
    const step = turn.steps.find((item) => item.tool === "business_economy");
    expect(step?.approvalId).toBeTypeOf("number");
    expect(await db.select().from(economyReservations).where(eq(economyReservations.userId, ownerId))).toHaveLength(0);

    const approved = await request(app).post(`/api/approvals/${step!.approvalId}/approve`).set(as(ownerId));
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.executedAt).not.toBeNull();
    const reservations = await db.select().from(economyReservations).where(eq(economyReservations.userId, ownerId));
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({ businessId: ownBiz, amountCents: 5000, purpose, status: "held" });
  });
});

describe("Phase 28 lifecycle group execution", () => {
  it("executes representative operations across software, operations, economy and device control", async () => {
    const stamp = Date.now();
    const project = await runTool("software_factory", { operation: "create_project", input: { businessId: ownBiz, projectName: `ASH Project ${stamp}`, projectType: "website", description: "Created through ASH" } });
    expect(project.error).toBeUndefined();
    expect(project.project.projectName).toContain("ASH Project");

    const workflow = await runTool("business_operations", { operation: "create_workflow", input: { businessId: ownBiz, objective: "Deliver the ASH-created operating service" } });
    expect(workflow.error).toBeUndefined();
    expect(workflow.workflow.businessId).toBe(ownBiz);

    const customer = await runTool("business_operations", { operation: "create_customer", input: { businessId: ownBiz, workflowId: workflow.workflow.workflowId, email: `customer-${stamp}@example.test`, name: "Capability Customer" } });
    expect(customer.error).toBeUndefined();

    const wallet = await runTool("business_economy", { operation: "create_wallet", input: { businessId: ownBiz, name: `ASH treasury ${stamp}`, currency: "USD" } });
    expect(wallet.error).toBeUndefined();
    expect(wallet.wallet.businessId).toBe(ownBiz);

    const overview = await runTool("business_economy", { operation: "get_overview", input: { businessId: ownBiz, currency: "USD" } });
    expect(overview.error).toBeUndefined();

    const status = await runTool("device_control", { operation: "get_status", input: {} });
    expect(status.error).toBeUndefined();

    const profile = await runTool("account_settings", { operation: "update_profile", input: { name: `ASH Owner ${stamp}` } });
    expect(profile.error).toBeUndefined();
    const profileRead = await runTool("account_settings", { operation: "get_profile", input: {} });
    expect(profileRead).toMatchObject({ name: `ASH Owner ${stamp}`, membershipTier: "starter" });

    const business = await runTool("business_maintenance", { operation: "update_business", input: { businessId: ownBiz, websiteUrl: `https://example.test/${stamp}` } });
    expect(business.error).toBeUndefined();
    expect(business.business.businessId ?? business.business.id).toBeDefined();

    const campaign = await runTool("customer_acquisition", { operation: "create_campaign", input: { businessId: ownBiz, name: `ASH organic ${stamp}`, channelType: "organic", objective: "Measure ASH acquisition execution" } });
    expect(campaign.error).toBeUndefined();
    expect(campaign.campaign.businessId).toBe(ownBiz);

    const cycle = await runTool("learning_operations", { operation: "create_research_cycle", input: { businessId: ownBiz, topic: "Owner-approved niche research", cadence: "weekly" } });
    expect(cycle.error).toBeUndefined();
    expect(cycle.cycle.businessId).toBe(ownBiz);
  });

  it("handles an ambiguous business operation as an explicit error instead of guessing", async () => {
    const title = `ASH ambiguous product ${Date.now()}`;
    fetchSpy
      .mockResolvedValueOnce(reply({ content: null, tool_calls: [call("c1", "commerce_operations", { operation: "create_product", input: { title, productType: "digital", basePrice: 19, currency: "USD", isDigital: true } })] }))
      .mockResolvedValueOnce(reply({ content: "Which business should I use?" }));
    const turn = await runAshTurn({ userId: ownerId, message: "Create a product", history: [] });
    const step = turn.steps.find((item) => item.tool === "commerce_operations");
    expect(step).toMatchObject({ ok: false });
    const followupBody = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(JSON.stringify(followupBody.messages)).toContain("businessId");
    expect(await db.select().from(commerceProducts).where(eq(commerceProducts.title, title))).toHaveLength(0);
  });

  it("retries a mutation with the same derived idempotency key without duplicating it", async () => {
    const stamp = Date.now();
    const args = { operation: "create_product", input: { businessId: ownBiz, title: `ASH idempotent ${stamp}`, productType: "digital", basePrice: 29, currency: "USD", isDigital: true } };
    const first = await runTool("commerce_operations", args);
    const second = await runTool("commerce_operations", args);
    expect(first.error).toBeUndefined();
    expect(second).toMatchObject({ duplicate: true });
    expect(await db.select().from(commerceProducts).where(eq(commerceProducts.title, `ASH idempotent ${stamp}`))).toHaveLength(1);
  });

  it("does not expose device pairing credential issuance through ASH", async () => {
    const result = await runTool("device_control", { operation: "create_pairing_code", input: { deviceId: "device-x" } });
    expect(result.error).toContain("Unsupported operation create_pairing_code");
    expect(result.actionAttempted).toBe(false);
  });

  it("does not let ASH submit owner mission confirmation fields", async () => {
    const result = await runTool("mission_control", { operation: "resume_mission", input: { missionId: 1, confirmRequestedAt: new Date().toISOString(), completesStep: true } });
    expect(result.error).toContain("unknown field");
    expect(result.actionAttempted).toBe(false);
  });

  it("does not collapse separate identical ledger receipts into one entry", async () => {
    const stamp = Date.now();
    const wallet = await runTool("business_economy", { operation: "create_wallet", input: { businessId: ownBiz, name: `Receipt wallet ${stamp}`, currency: "USD" } });
    const input = { businessId: ownBiz, walletId: wallet.wallet.walletId, category: "receipt", amountCents: 250, cashImpactCents: 250, currency: "USD" };
    const first = await runTool("business_economy", { operation: "record_ledger_entry", input });
    const second = await runTool("business_economy", { operation: "record_ledger_entry", input });
    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    expect(second.duplicate).not.toBe(true);
    expect(second.entry.id).not.toBe(first.entry.id);
  });

  it("rejects malformed input before invoking a lifecycle domain and audits the rejection", async () => {
    const result = await runTool("business_economy", { operation: "create_wallet", input: { businessId: ownBiz, name: "x", currency: "USD" } });
    expect(result.error).toContain("Invalid create_wallet input");
    const [audit] = await db.select().from(systemLogsTable).where(eq(systemLogsTable.userId, ownerId)).orderBy(desc(systemLogsTable.id)).limit(1);
    expect(audit).toMatchObject({ component: "ash-capability", action: "create_wallet", severity: "warning" });
    expect((audit.metadata as Record<string, unknown>).status).toBe("rejected");
  });

  it("rejects cross-tenant lifecycle input at the domain boundary", async () => {
    const result = await runTool("business_economy", { operation: "create_wallet", input: { businessId: otherBiz, name: "Forbidden wallet", currency: "USD" } });
    expect(result.error).toBeTruthy();
  });
});
