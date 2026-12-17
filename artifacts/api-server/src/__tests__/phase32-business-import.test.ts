/**
 * Phase 32 acceptance: import an authorized existing business, verify ownership,
 * discover/map infrastructure, synchronize test data, analyze it, register
 * Universal Connections under the correct business, identify improvements and
 * execute an approved sandbox improvement without external modification.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

vi.mock("../lib/connectors/public-https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/connectors/public-https")>();
  return { ...actual, publicFetch: vi.fn() };
});
vi.mock("../lib/openrouter", () => ({ complete: vi.fn() }));

import app from "../app";
import {
  businessImportItemsTable,
  businessImportRunsTable,
  businessImportsTable,
  businessesTable,
  db,
  providerConnections,
  revenueStreams,
  systemInstancesTable,
  userCredentialsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { encrypt } from "../lib/crypto";
import { publicFetch } from "../lib/connectors/public-https";
import { getTool } from "../lib/ash-agent/tools";
import { registerAsset } from "../lib/empire/assets";
import { createUniversalConnection } from "../lib/universal-connections";
import { randomUUID } from "node:crypto";

let ownerId: number;
let otherId: number;
let businessId: number;
let systemId: number;
let verificationToken = "";
let verificationPasses = false;

const as = (id: number) => ({ Authorization: `Bearer ${jwt.sign({ sub: id, email: "", role: "USER", tokenVersion: 1 }, process.env["SESSION_SECRET"]!)}` });
const authed = (id: number, method: "get" | "post", url: string) => request(app)[method](url).set(as(id));
const publicFetchMock = vi.mocked(publicFetch);

const inventory = [
  { category: "websites", itemKey: "main_site", name: "Main website", url: "https://imported.example", status: "active", metadata: { region: "us", apiKey: "must-not-be-stored" } },
  { category: "applications", itemKey: "customer_app", name: "Customer application", url: "https://app.imported.example", status: "active" },
  { category: "repositories", itemKey: "main_repo", name: "Main repository", externalRef: "github/example/imported", status: "active" },
  { category: "hosting", itemKey: "cloud_hosting", name: "Cloud hosting", status: "active" },
  { category: "domains", itemKey: "primary_domain", name: "imported.example", url: "https://imported.example", status: "active" },
  { category: "databases", itemKey: "main_database", name: "Primary database", status: "active", metadata: { backupConfigured: true } },
  { category: "products", itemKey: "shared_core", name: "Core product", status: "active" },
  { category: "services", itemKey: "shared_core", name: "Setup service", status: "active" },
  { category: "payment_providers", itemKey: "payment_processor", name: "Payment processor", status: "active" },
  { category: "revenue_sources", itemKey: "subscriptions", name: "Subscriptions", status: "active", metadata: { streamType: "subscriptions", estimatedMonthlyRevenue: 2400 } },
  { category: "expenses", itemKey: "hosting_cost", name: "Hosting expense", status: "active", metadata: { monthlyCostCents: 18000 } },
  { category: "advertising_accounts", itemKey: "search_ads", name: "Search ads account", status: "active" },
  { category: "analytics", itemKey: "product_analytics", name: "Product analytics", status: "active" },
  { category: "crm_systems", itemKey: "crm", name: "CRM", status: "active" },
  { category: "email_systems", itemKey: "email_platform", name: "Email platform", status: "active" },
  { category: "social_accounts", itemKey: "social_profile", name: "Social profile", status: "active" },
  { category: "integrations", itemKey: "ops_webhook", name: "Operations webhook", status: "active" },
  { category: "automations", itemKey: "billing_automation", name: "Billing automation", status: "active" },
  { category: "workflows", itemKey: "fulfillment_workflow", name: "Fulfillment workflow", status: "active" },
  { category: "technical_dependencies", itemKey: "runtime_dependency", name: "Application runtime dependency", status: "active", metadata: { dependsOnItemKey: "main_database" } },
];

function mockImportNetwork() {
  publicFetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/.well-known/sgi-ownership-verification.txt")) {
      return new Response(verificationPasses ? verificationToken : "missing", { status: verificationPasses ? 200 : 404 });
    }
    if (url.startsWith("https://imported.example")) {
      return new Response(`<html><head><meta name="sgi-ownership-verification" content="${verificationToken}"></head></html>`, { status: 200 });
    }
    if (url.startsWith("https://hooks.example.test/")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  });
}

beforeAll(async () => {
  const stamp = Date.now();
  const [owner, other] = await db.insert(usersTable).values([
    { email: `p32_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p32_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = owner!.id;
  otherId = other!.id;
  const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "Phase32 imported system" }).returning({ id: systemInstancesTable.id });
  systemId = system!.id;
  const [business] = await db.insert(businessesTable).values({
    ownerId,
    name: "Authorized import test business",
    websiteUrl: "https://imported.example",
    systemInstanceId: systemId,
    origin: "imported",
  }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(userCredentialsTable).values({
    userId: ownerId,
    systemInstanceId: systemId,
    credentialKey: "WEBHOOK_URL",
    encryptedValue: encrypt("https://hooks.example.test/imported-business"),
    status: "connected",
  });
}, 120_000);

afterEach(() => {
  publicFetchMock.mockReset();
  verificationPasses = false;
});
afterAll(async () => { await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId])); });

describe("Phase 32 business import", () => {
  it("runs the full read-only import lifecycle and executes only an approved sandbox improvement", async () => {
    mockImportNetwork();
    const metadata = await authed(ownerId, "get", "/api/business-imports/metadata");
    expect(metadata.status).toBe(200);
    expect(metadata.body.contractVersion).toBe("business-import/v1");
    expect(metadata.body.categories).toHaveLength(20);
    expect(metadata.body.boundaries).toMatchObject({ startsReadOnly: true, ownershipVerificationRequiredBeforeOperation: true });

    const connected = await authed(ownerId, "post", "/api/business-imports").send({
      businessId,
      websiteUrl: "https://imported.example",
      inventory,
      connections: [{ connectorId: "webhook", category: "integrations", itemKey: "ops_webhook", authMethod: "webhook", credentialKeys: ["WEBHOOK_URL"], test: true }],
      data: {
        period: "2026-11",
        metrics: [{ name: "Monthly revenue", kpiType: "revenue", currentValue: 2400, targetValue: 2000, unit: "USD", period: "monthly" }],
        revenueEvents: [{ amountCents: 240000, currency: "USD", source: "subscriptions", externalRef: "rev-1" }],
        expenses: [{ amountCents: 90000, currency: "USD", category: "hosting", vendor: "cloud", externalRef: "exp-1" }],
        customerCount: 42,
        activeSubscriptions: 31,
      },
    });
    expect(connected.status).toBe(201);
    expect(connected.body.import).toMatchObject({ businessId, mode: "read_only", ownershipStatus: "unverified", lifecycleStage: "discover" });
    expect(connected.body.discovery.inventoryCount).toBe(20);
    expect(connected.body.discovery.connectionsRegistered).toBe(1);
    expect(JSON.stringify(connected.body)).not.toContain("must-not-be-stored");
    const importRef = connected.body.import.importId as string;

    const challenge = await authed(ownerId, "get", `/api/business-imports/${importRef}/verification-challenge`);
    expect(challenge.status).toBe(200);
    verificationToken = challenge.body.token;
    expect(verificationToken).toMatch(/^sgi-verify-/);
    const listed = await authed(ownerId, "get", "/api/business-imports");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(verificationToken);

    const blockedAuthorization = await authed(ownerId, "post", `/api/business-imports/${importRef}/improvements/authorize`).send({ title: " premature sandbox" });
    expect(blockedAuthorization.status).toBe(409);

    const failedVerify = await authed(ownerId, "post", `/api/business-imports/${importRef}/verify`).send({ method: "verification_file" });
    expect(failedVerify.status).toBe(200);
    expect(failedVerify.body.verified).toBe(false);
    verificationPasses = true;
    const verified = await authed(ownerId, "post", `/api/business-imports/${importRef}/verify`).send({ method: "html_meta" });
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({ verified: true });
    expect(verified.body.import).toMatchObject({ ownershipStatus: "verified" });

    const map = await authed(ownerId, "post", `/api/business-imports/${importRef}/map`).send({});
    expect(map.status).toBe(200);
    expect(map.body.map.coverage).toMatchObject({ populatedCategories: 20, totalCategories: 20, coverageRate: 1 });
    expect(map.body.map.missingCategories ?? map.body.map.coverage.missingCategories).toHaveLength(0);
    expect(map.body.map.graph.nodeCount).toBeGreaterThanOrEqual(20);
    expect(map.body.map.graph.edges.length).toBeGreaterThanOrEqual(20);
    const hubConnections = map.body.map.universalConnections.connections;
    expect(hubConnections).toHaveLength(1);
    expect(hubConnections[0]).toMatchObject({ businessId, providerId: "connector:webhook" });
    expect(JSON.stringify(hubConnections[0])).not.toContain("hooks.example.test/imported-business");

    const beforeSyncItems = await db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, connected.body.import.id));
    const synced = await authed(ownerId, "post", `/api/business-imports/${importRef}/sync`).send({
      inventory: [inventory[0]],
      data: {
        period: "2026-12",
        metrics: [{ name: "Monthly revenue", kpiType: "revenue", currentValue: 3000, targetValue: 2500, unit: "USD", period: "monthly" }],
        revenueEvents: [{ amountCents: 300000, currency: "USD", source: "subscriptions", externalRef: "rev-2" }],
        expenses: [{ amountCents: 100000, currency: "USD", category: "operations", vendor: "cloud", externalRef: "exp-2" }],
        customerCount: 48,
        activeSubscriptions: 36,
      },
    });
    expect(synced.status).toBe(200);
    expect(synced.body.financialSummary).toMatchObject({ revenueCents: 300000, expenseCents: 100000, netCents: 200000, customerCount: 48, activeSubscriptions: 36 });
    expect(synced.body.metrics).toMatchObject({ created: 0, updated: 1 });
    const afterSyncItems = await db.select().from(businessImportItemsTable).where(eq(businessImportItemsTable.importDbId, connected.body.import.id));
    expect(afterSyncItems).toHaveLength(beforeSyncItems.length);
    const productItem = afterSyncItems.find((item) => item.category === "products" && item.itemKey === "shared_core");
    const serviceItem = afterSyncItems.find((item) => item.category === "services" && item.itemKey === "shared_core");
    expect(productItem?.nodeId).toBeTruthy();
    expect(serviceItem?.nodeId).toBeTruthy();
    expect(productItem?.nodeId).not.toBe(serviceItem?.nodeId);

    const analyzed = await authed(ownerId, "post", `/api/business-imports/${importRef}/analyze`).send({});
    expect(analyzed.status).toBe(200);
    expect(analyzed.body.analysis).toMatchObject({
      profitabilityAnalysis: { revenueCents: 300000, expenseCents: 100000, netCents: 200000 },
      deterministicAnalysisReportId: expect.any(String),
    });
    expect(analyzed.body.analysis.healthAssessment).toBeTruthy();
    expect(analyzed.body.analysis.securityAssessment.findings).toBeDefined();
    expect(analyzed.body.analysis.technicalDebtAssessment).toBeTruthy();
    expect(analyzed.body.analysis.operationalRecommendations.length).toBeGreaterThanOrEqual(0);
    expect(analyzed.body.report.id).toBe(analyzed.body.analysis.deterministicAnalysisReportId);

    const strategies = await authed(ownerId, "post", `/api/business-imports/${importRef}/strategize`).send({});
    expect(strategies.status).toBe(200);
    expect(strategies.body.strategies.length).toBeGreaterThan(0);
    expect(strategies.body.recommendations.length).toBeGreaterThan(0);
    expect(strategies.body.strategies.every((strategy: { financialOutcomeGuaranteed?: boolean; sandboxFirst?: boolean }) => strategy.financialOutcomeGuaranteed === false && strategy.sandboxFirst === true)).toBe(true);

    const foreignDetail = await authed(otherId, "get", `/api/business-imports/${importRef}`);
    expect(foreignDetail.status).toBe(404);
    const foreignAuthorize = await authed(otherId, "post", `/api/business-imports/${importRef}/improvements/authorize`).send({});
    expect(foreignAuthorize.status).toBe(404);

    const authorized = await authed(ownerId, "post", `/api/business-imports/${importRef}/improvements/authorize`).send({
      actionType: "create_optimization_backlog_item",
      title: "Create sandbox optimization evidence",
      description: "Create an internal backlog objective only; do not touch the external business.",
      recommendationId: strategies.body.recommendations[0].id,
      sandboxInput: { title: "Measure checkout reliability improvement" },
    });
    expect(authorized.status).toBe(201);
    expect(authorized.body).toMatchObject({ sandboxOnly: true });
    expect(authorized.body.approval.payload).toMatchObject({ action: "business_import_sandbox_improvement", businessId, sandboxOnly: true, externalModification: false });
    const approvalId = authorized.body.approval.id as number;

    expect((await request(app).post(`/api/approvals/${approvalId}/approve`).set(as(otherId))).status).toBe(404);
    const approved = await request(app).post(`/api/approvals/${approvalId}/approve`).set(as(ownerId));
    expect(approved.status).toBe(200);
    expect(approved.body.executedAt).toBeTruthy();

    const detail = await authed(ownerId, "get", `/api/business-imports/${importRef}`);
    expect(detail.status).toBe(200);
    expect(detail.body.import).toMatchObject({ mode: "sandbox_authorized", lifecycleStage: "scale" });
    const runTypes = detail.body.runs.map((run: { runType: string }) => run.runType);
    for (const stage of ["connect", "verify_ownership", "discover", "sync", "map", "analyze", "learn", "strategize", "authorize", "operate", "optimize", "scale"]) {
      expect(runTypes).toContain(stage);
    }
    const operateRun = detail.body.runs.find((run: { runType: string }) => run.runType === "operate");
    expect(operateRun.result).toMatchObject({ sandboxOnly: true, externalModification: false, customerDataModified: false, actionType: "create_optimization_backlog_item" });
    expect(operateRun.result.backlogNodeId).toBeTruthy();

    const [connection] = await db.select().from(providerConnections).where(and(eq(providerConnections.userId, ownerId), eq(providerConnections.businessId, businessId)));
    expect(connection).toBeTruthy();
    expect(connection!.metadata).toMatchObject({ importId: importRef, importItemKey: "ops_webhook", connectionMethod: "ash_assisted" });

    const second = await authed(ownerId, "post", `/api/business-imports/${importRef}/improvements/authorize`).send({ actionType: "refresh_health_baseline" });
    expect(second.status).toBe(201);
    await db.update(businessImportsTable).set({ ownershipStatus: "unverified" }).where(eq(businessImportsTable.importId, importRef));
    const staleApproval = await request(app).post(`/api/approvals/${second.body.approval.id}/approve`).set(as(ownerId));
    expect(staleApproval.status).toBe(400);
    expect(staleApproval.body.error).toContain("Ownership verification");
  }, 120_000);

  it("auto-discovers existing authorized platform assets, revenue streams and connections without inventory input", async () => {
    mockImportNetwork();
    const [system] = await db.insert(systemInstancesTable).values({ userId: ownerId, name: "Phase32 preexisting system" }).returning({ id: systemInstancesTable.id });
    const [business] = await db.insert(businessesTable).values({
      ownerId,
      name: "Preexisting platform business",
      websiteUrl: "https://preexisting.example",
      systemInstanceId: system!.id,
      origin: "imported",
    }).returning({ id: businessesTable.id });
    await registerAsset({
      userId: ownerId,
      businessId: business!.id,
      classKey: "application",
      name: "Preexisting customer app",
      builderSource: "phase32_test",
      builderObjectId: "preexisting-app",
      externalUrl: "https://app.preexisting.example",
      status: "active",
    });
    await db.insert(revenueStreams).values({
      streamId: randomUUID(),
      userId: ownerId,
      businessId: business!.id,
      title: "Existing subscriptions",
      streamType: "subscriptions",
      status: "active",
      estimatedMonthlyRevenue: 1200,
    });
    const connection = await createUniversalConnection(ownerId, {
      connectorId: "webhook",
      businessId: business!.id,
      authMethod: "webhook",
      credentialKeys: ["WEBHOOK_URL"],
      connectionMethod: "manual",
    });
    expect("error" in connection).toBe(false);

    const connected = await authed(ownerId, "post", "/api/business-imports").send({ businessId: business!.id, websiteUrl: "https://preexisting.example" });
    expect(connected.status).toBe(201);
    expect(connected.body.discovery.inventoryCount).toBeGreaterThanOrEqual(4);
    const detail = await authed(ownerId, "get", `/api/business-imports/${connected.body.import.importId}`);
    expect(detail.status).toBe(200);
    const categories = new Set(detail.body.items.map((item: { category: string }) => item.category));
    expect(categories.has("websites")).toBe(true);
    expect(categories.has("applications")).toBe(true);
    expect(categories.has("revenue_sources")).toBe(true);
    expect(categories.has("integrations")).toBe(true);
    const sources = new Set(detail.body.items.map((item: { source: string }) => item.source));
    expect(sources.has("asset_vault")).toBe(true);
    expect(sources.has("revenue_stream_registry")).toBe(true);
    expect(sources.has("universal_connections_hub")).toBe(true);
  }, 120_000);

  it("exposes a governed ASH business_import tool with read/write policy boundaries", () => {
    const tool = getTool("business_import");
    expect(tool).toBeTruthy();
    expect(tool!.kind).toBe("server");
    expect(tool!.actionKind?.({ operation: "list" })).toBe("read");
    expect(tool!.actionKind?.({ operation: "map" })).toBe("build");
    expect(tool!.actionKind?.({ operation: "connect" })).toBe("build");
  });
});
