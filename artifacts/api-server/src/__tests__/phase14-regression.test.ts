/**
 * Phase 14 / REGRESS: one composed cross-phase owner journey. Deep edge-case
 * coverage remains in the phase-specific suites referenced by the regression
 * matrix; this test proves those systems compose on one revision.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import fs from "node:fs";
import path from "node:path";
import app from "../app";
import {
  db,
  factoryDeployments,
  revenueStreams,
  usersTable,
} from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { stopFactoryDeployment } from "../lib/software-factory";

let ownerId: number;
let otherId: number;
const secret = () => process.env.SESSION_SECRET!;
const token = async (userId: number) => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: "USER", tokenVersion: user!.tokenVersion }, secret())}`;
};
const as = async (userId: number) => ({ Authorization: await token(userId) });

function at(minute: number, second = 0): string {
  return new Date(Date.UTC(2026, 2, 10, 12, minute, second)).toISOString();
}

async function createBusiness(name: string) {
  const response = await request(app).post("/api/empire/businesses").set(await as(ownerId)).send({ name, typeKey: "agency" });
  expect(response.status).toBe(201);
  return response.body.business.id as number;
}

async function createCustomer(businessId: number) {
  const response = await request(app).post("/api/customers/profiles").set(await as(ownerId)).send({
    businessId,
    entityType: "customer",
    firstName: "Phase14",
    lastName: "Customer",
    email: "phase14-customer@example.test",
  });
  expect(response.status).toBe(201);
  return response.body.profile.customerId as string;
}

async function createProduct(businessId: number, input: Record<string, unknown>) {
  const response = await request(app).post("/api/commerce/products").set(await as(ownerId)).send({
    businessId,
    currency: "USD",
    status: "active",
    inventoryPolicy: "unlimited",
    ...input,
  });
  expect(response.status).toBe(200);
  expect(response.body.product.status).toBe("active");
  return response.body.product;
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p14_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p14_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  const active = await db.select().from(factoryDeployments)
    .where(and(eq(factoryDeployments.userId, ownerId), inArray(factoryDeployments.status, ["starting", "active"])));
  for (const row of active) await stopFactoryDeployment(ownerId, row.id).catch(() => null);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await db.delete(usersTable).where(inArray(usersTable.id, [ownerId, otherId]));
      return;
    } catch (error) {
      if (attempt === 4 || !String(error).includes("deadlock detected")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
}, 120_000);

describe("Phase 14 composed backend regression", () => {
  it("composes software, acquisition, commerce, operations, economics and cross-device continuity in one owner-scoped journey", async () => {
    const businessId = await createBusiness("Phase 14 composed business");
    const streamId = `stream-p14-${Date.now()}`;
    await db.insert(revenueStreams).values({
      streamId,
      userId: ownerId,
      businessId,
      title: "Phase 14 composed revenue",
      streamType: "digital_products",
      status: "active",
      currency: "USD",
    });

    const workspaceResponse = await request(app).post("/api/workspace/businesses").set(await as(ownerId)).send({ businessId, workspaceName: "Phase 14 workspace" });
    expect(workspaceResponse.status).toBe(200);
    const projectResponse = await request(app).post("/api/workspace/projects").set(await as(ownerId)).send({
      workspaceId: workspaceResponse.body.workspace.id,
      projectName: "Composed SaaS project",
      projectType: "custom",
    });
    expect(projectResponse.status).toBe(200);

    const buildCreate = await request(app).post("/api/factory/builds").set(await as(ownerId)).send({
      projectId: projectResponse.body.project.id,
      productType: "authenticated_database_app",
      name: "Phase 14 SaaS",
      objective: "Create authenticated customer accounts and durable operating notes.",
      requirements: { acceptance: "phase14-composed" },
    });
    expect(buildCreate.status).toBe(201);
    const buildId = buildCreate.body.build.id;
    const built = await request(app).post(`/api/factory/builds/${buildId}/build`).set(await as(ownerId));
    expect(built.status).toBe(200);
    expect(built.body.report).toMatchObject({ ok: true, sourceDigest: buildCreate.body.build.sourceDigest });
    const deploymentResponse = await request(app).post(`/api/factory/builds/${buildId}/deploy`).set(await as(ownerId)).send({ adapter: "local_process" });
    expect(deploymentResponse.status).toBe(201);
    expect(deploymentResponse.body.deployment).toMatchObject({ status: "active", adapter: "local_process", version: "1.0.0" });
    expect(deploymentResponse.body.receipt.smoke).toMatchObject({ checked: "auth_notes" });
    const deploymentId = deploymentResponse.body.deployment.id as number;

    const customerId = await createCustomer(businessId);
    const subscriptionProduct = await createProduct(businessId, {
      title: "Phase 14 SaaS subscription",
      productType: "software",
      basePrice: 20,
      isDigital: true,
      sku: "P14-SAAS-MONTHLY",
    });
    const digitalProduct = await createProduct(businessId, {
      title: "Phase 14 operating guide",
      productType: "digital",
      basePrice: 5,
      isDigital: true,
      sku: "P14-GUIDE",
    });
    const checkout = await request(app).post("/api/commerce/checkout-sessions").set(await as(ownerId)).send({
      businessId,
      customerId,
      idempotencyKey: "p14-checkout-main",
      currency: "USD",
      items: [
        { productId: subscriptionProduct.productId, itemType: "subscription", quantity: 1, billingInterval: "monthly", lineId: "subscription-line" },
        { productId: digitalProduct.productId, itemType: "digital", quantity: 1, lineId: "digital-line" },
      ],
      attribution: { streamId, channel: "composed", campaign: "phase14", source: "regression" },
    });
    expect(checkout.status).toBe(201);
    const complete = await request(app).post(`/api/commerce/checkout-sessions/${checkout.body.checkout.checkoutId}/complete`).set(await as(ownerId)).send({
      paymentKey: "p14-payment-main",
      feeCents: 75,
      occurredAt: at(1),
    });
    expect(complete.status).toBe(201);
    expect(complete.body.order).toMatchObject({ totalCents: 2500, feeCents: 75, netCents: 2425, currency: "USD" });
    expect(complete.body.subscriptions[0].status).toBe("active");
    expect(complete.body.entitlements.length).toBeGreaterThanOrEqual(2);
    const subscriptionContractId = complete.body.subscriptions[0].contractId as string;
    const entitlementId = complete.body.entitlements[0].entitlementId as string;
    const deliveryToken = complete.body.deliveryTokens[0];
    const delivered = await request(app).post(`/api/commerce/digital-deliveries/${deliveryToken.deliveryId}/deliver`).set(await as(ownerId)).send({ token: deliveryToken.token, deliveredAt: at(2) });
    expect(delivered.status).toBe(200);
    expect(delivered.body.delivery.status).toBe("delivered");
    const usage = await request(app).post("/api/commerce/usage-events").set(await as(ownerId)).send({
      businessId,
      customerId,
      subscriptionContractId,
      entitlementId,
      idempotencyKey: "p14-usage-main",
      metric: "api_calls",
      quantity: 3,
      unitAmountCents: 100,
      currency: "USD",
      occurredAt: at(3),
    });
    expect(usage.status).toBe(201);
    const access = await request(app).get(`/api/commerce/customers/${customerId}/access?businessId=${businessId}`).set(await as(ownerId));
    expect(access.status).toBe(200);
    expect(access.body.entitlements.some((row: { status: string }) => row.status === "active")).toBe(true);
    expect((await request(app).get(`/api/commerce/orders/${complete.body.order.orderId}`).set(await as(otherId))).status).toBe(404);

    const campaign = await request(app).post("/api/acquisition/campaigns").set(await as(ownerId)).send({
      businessId,
      name: "Composed organic and affiliate acquisition",
      channelType: "organic",
      objective: "Publish a disclosed tracked affiliate offer and measure conversions",
      idempotencyKey: "p14-campaign-main",
      currency: "USD",
      attribution: { streamId, channel: "organic-social" },
    });
    expect(campaign.status).toBe(201);
    const campaignId = campaign.body.campaign.campaignId as string;
    const creative = await request(app).post("/api/acquisition/creatives").set(await as(ownerId)).send({
      businessId,
      campaignId,
      variantKey: "affiliate-control",
      name: "Disclosed affiliate post",
      content: "Affiliate disclosure: this tracked post may earn a commission. ASH composes verified software operations.",
    });
    expect(creative.status).toBe(201);
    await request(app).post(`/api/acquisition/campaigns/${campaignId}/prepare`).set(await as(ownerId)).send({}).expect(200);
    const post = await request(app).post("/api/acquisition/posts").set(await as(ownerId)).send({
      businessId,
      campaignId,
      creativeId: creative.body.creative.creativeId,
      idempotencyKey: "p14-post-main",
      platform: "linkedin",
      scheduledAt: at(4),
      linkUrl: "https://example.test/p14-offer?utm_source=phase14&utm_medium=affiliate",
    });
    expect(post.status).toBe(201);
    const published = await request(app).post(`/api/acquisition/posts/${post.body.post.postId}/publish`).set(await as(ownerId)).send({
      platformPostId: "p14-social-1",
      publishedUrl: "https://linkedin.example/post/p14-social-1",
      occurredAt: at(4),
    });
    expect(published.status).toBe(200);
    expect(published.body.post.status).toBe("published");
    const imported = await request(app).post("/api/acquisition/results/import").set(await as(ownerId)).send({
      businessId,
      campaignId,
      creativeId: creative.body.creative.creativeId,
      postId: post.body.post.postId,
      importKey: "p14-import-main",
      occurredAt: at(5),
      impressions: 120,
      clicks: 24,
      conversions: 4,
      revenueCents: 2500,
      spendCents: 0,
      attribution: { source: "composed-regression", disclosure: "affiliate" },
    });
    expect(imported.status).toBe(201);
    expect(imported.body.metrics).toMatchObject({ impressions: 120, clicks: 24, conversions: 4, revenueCents: 2500, spendCents: 0 });
    expect((await request(app).get(`/api/acquisition/campaigns/${campaignId}`).set(await as(otherId))).status).toBe(404);

    const workflow = await request(app).post("/api/operations/workflows").set(await as(ownerId)).send({
      businessId,
      objective: "Operate the composed SaaS customer lifecycle",
      idempotencyKey: "p14-workflow-main",
    });
    expect(workflow.status).toBe(201);
    const operationsCustomer = await request(app).post("/api/operations/customers").set(await as(ownerId)).send({
      businessId,
      workflowId: workflow.body.workflow.workflowId,
      email: "phase14-customer@example.test",
      name: "Phase14 Customer",
    });
    expect(operationsCustomer.status).toBe(201);
    const consent = await request(app).post(`/api/operations/customers/${operationsCustomer.body.customer.customerId}/consent`).set(await as(ownerId)).send({
      action: "grant",
      permissions: ["support", "operations_updates"],
    });
    expect(consent.status).toBe(200);
    const ticket = await request(app).post("/api/operations/support-tickets").set(await as(ownerId)).send({
      businessId,
      customerId: operationsCustomer.body.customer.customerId,
      workflowId: workflow.body.workflow.workflowId,
      idempotencyKey: "p14-ticket-main",
      subject: "Composed lifecycle support question",
      description: "Confirm the subscription and guide delivery.",
    });
    expect(ticket.status).toBe(201);
    expect((await request(app).post(`/api/operations/support-tickets/${ticket.body.ticket.ticketId}/transition`).set(await as(ownerId)).send({ status: "in_progress" })).status).toBe(200);
    expect((await request(app).post(`/api/operations/support-tickets/${ticket.body.ticket.ticketId}/transition`).set(await as(ownerId)).send({ status: "resolved", resolution: "Subscription access and digital delivery verified." })).status).toBe(200);

    const wallet = await request(app).post("/api/economy/wallets").set(await as(ownerId)).send({
      businessId,
      name: "Composed treasury",
      currency: "USD",
      idempotencyKey: "p14-wallet-main",
    });
    expect(wallet.status).toBe(201);
    for (const entry of [
      ["p14-economy-receipt", "receipt", 2500, 2500],
      ["p14-economy-fee", "fee", 75, -75],
      ["p14-economy-acquisition", "acquisition_spend", 500, -500],
    ] as const) {
      const response = await request(app).post("/api/economy/ledger-entries").set(await as(ownerId)).send({
        businessId,
        walletId: wallet.body.wallet.walletId,
        category: entry[1],
        amountCents: entry[2],
        cashImpactCents: entry[3],
        currency: "USD",
        attribution: { streamId, campaign: "phase14", channel: "composed" },
        idempotencyKey: entry[0],
      });
      expect(response.status).toBe(201);
    }
    for (const event of [
      ["click", 24],
      ["conversion", 4],
      ["customer_acquired", 1],
    ] as const) {
      const response = await request(app).post("/api/economy/measure-events").set(await as(ownerId)).send({
        businessId,
        eventType: event[0],
        quantity: event[1],
        currency: "USD",
        attribution: { streamId, campaign: "phase14", channel: "composed" },
        idempotencyKey: `p14-measure-${event[0]}`,
      });
      expect(response.status).toBe(201);
    }
    const reconciliation = await request(app).post("/api/economy/reconcile").set(await as(ownerId)).send({ businessId, currency: "USD", idempotencyKey: "p14-reconcile-main" });
    expect(reconciliation.status).toBe(201);
    expect(reconciliation.body.reconciliation.status).toBe("pass");
    const profitability = await request(app).get(`/api/economy/businesses/${businessId}/profitability?currency=USD`).set(await as(ownerId));
    expect(profitability.status).toBe(200);
    expect(profitability.body.metrics).toMatchObject({ netRevenueCents: 2500, acquisitionSpendCents: 500, conversions: 4, newCustomers: 1 });
    expect((await request(app).get(`/api/economy/businesses/${businessId}/profitability?currency=USD`).set(await as(otherId))).status).toBe(403);

    const device = await request(app).post("/api/devices/register").set(await as(ownerId)).send({ name: "Composed web client", surface: "web", idempotencyKey: "p14-device-main" });
    expect(device.status).toBe(201);
    const conversation = await request(app).post("/api/devices/conversations").set(await as(ownerId)).send({ title: "Phase 14 continuity", idempotencyKey: "p14-conversation-main" });
    expect(conversation.status).toBe(201);
    const session = await request(app).post("/api/devices/sessions").set(await as(ownerId)).send({
      deviceId: device.body.device.deviceId,
      conversationId: conversation.body.conversation.conversationId,
      surface: "web",
      page: "/empire",
      idempotencyKey: "p14-session-main",
    });
    expect(session.status).toBe(201);
    const userEvent = await request(app).post(`/api/devices/sessions/${session.body.session.sessionId}/events`).set(await as(ownerId)).send({
      eventType: "user.text",
      payload: { text: "Summarize the composed SaaS launch state." },
      idempotencyKey: "p14-user-event-main",
    });
    expect(userEvent.status).toBe(201);
    expect(userEvent.body.event.sequence).toBe(2);
    const replay = await request(app).get(`/api/devices/conversations/${conversation.body.conversation.conversationId}/events?afterSeq=0&deviceId=${device.body.device.deviceId}`).set(await as(ownerId));
    expect(replay.status).toBe(200);
    expect(replay.body.events.map((row: { sequence: number }) => row.sequence)).toEqual([1, 2]);
    expect(replay.body.events[1].payload.text).toContain("composed SaaS");
    expect((await request(app).get(`/api/devices/conversations/${conversation.body.conversation.conversationId}`).set(await as(otherId))).status).toBe(404);

    const stopped = await request(app).post(`/api/factory/deployments/${deploymentId}/stop`).set(await as(ownerId));
    expect([200, 409].includes(stopped.status)).toBe(true);
  }, 180_000);

  it("keeps the regression matrix complete for every business, scenario, stream, family and evidence reference", () => {
    const repoRoot = path.resolve(process.cwd(), "..", "..");
    const matrixPath = path.join(repoRoot, "docs", "engineering", "unified-program", "phase14-regression-matrix.json");
    const matrix = JSON.parse(fs.readFileSync(matrixPath, "utf8"));
    expect(matrix.phase).toBe(14);
    expect(matrix.businessCoverage).toHaveLength(50);
    expect(new Set(matrix.businessCoverage.map((row: { businessId: number }) => row.businessId)).size).toBe(50);
    expect(Object.keys(matrix.scenarios).sort()).toEqual(Array.from("ABCDEFGHIJKL").sort());
    expect(Object.keys(matrix.revenueStreams)).toHaveLength(26);
    expect(Object.keys(matrix.families).sort()).toEqual([
      "affiliate-lead",
      "community-marketplace",
      "digital-education",
      "hybrid",
      "media",
      "services",
      "software",
      "store",
    ].sort());
    for (const family of Object.values(matrix.families) as Array<{ boundaryEvidence: Record<string, string[]>; primaryEvidence: string[] }>) {
      expect(Object.keys(family.boundaryEvidence).length).toBeGreaterThan(0);
      expect(family.primaryEvidence.length).toBeGreaterThan(0);
      for (const refs of Object.values(family.boundaryEvidence)) expect(refs.length).toBeGreaterThan(0);
    }
    for (const scenario of Object.values(matrix.scenarios) as Array<{ evidence: string[] }>) {
      expect(scenario.evidence.length).toBeGreaterThan(0);
    }
    for (const [streamId, stream] of Object.entries(matrix.revenueStreams) as Array<[string, { backendStatus: string; lifecycleEvidence: string[] }]>) {
      if (streamId === "R26") expect(stream.backendStatus).toBe("BLOCKED_MISSING_SOURCE_SPECIFICATION");
      else {
        expect(stream.backendStatus).toBe("ACCEPTED_BACKEND_COMPOSED_LIFECYCLE");
        expect(stream.lifecycleEvidence.length).toBeGreaterThan(0);
      }
    }

    const collectRefs = (value: unknown): string[] => {
      if (typeof value === "string" && value.includes("::")) return [value];
      if (Array.isArray(value)) return value.flatMap(collectRefs);
      if (value && typeof value === "object") return Object.values(value).flatMap(collectRefs);
      return [];
    };
    const refs = [...new Set(collectRefs({
      families: matrix.families,
      scenarios: matrix.scenarios,
      revenueStreams: matrix.revenueStreams,
      qualityGates: matrix.qualityGates,
    }))];
    expect(refs.length).toBeGreaterThan(30);
    for (const item of refs) {
      const [file, token] = item.split(/::(.*)/s).filter(Boolean) as [string, string];
      const absolute = path.join(repoRoot, file);
      expect(fs.existsSync(absolute), `${file} exists`).toBe(true);
      expect(fs.readFileSync(absolute, "utf8")).toContain(token);
    }
  });
});
