import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  ashKnowledgeEntriesTable,
  businessConnectionsTable,
  businessMemoryTable,
  businessesTable,
  canonicalAssets,
  db,
  notificationsTable,
  secureTransferCredentialRotations,
  secureTransferDataRooms,
  secureTransferEvents,
  secureTransferItems,
  secureTransferKnowledgeHandoffs,
  secureTransferRecoveryPoints,
  secureTransfers,
  userCredentialsTable,
  usersTable,
} from "@workspace/db";
import { getTool } from "../lib/ash-agent/tools";

let sellerId: number;
let buyerId: number;
let adminId: number;
let businessIds: number[] = [];
let credentialOneId: number;
let credentialTwoId: number;
let connectionOneId: number;
let connectionTwoId: number;
let credentialPaymentId: number;
let paymentConnectionOneId: number;
let includedAssetOneId: number;
let excludedAssetOneId: number;
const key = (name: string) => `p41-${name}`;
const controlledTransferLegalEvidence = {
  legalApprovalConfirmed: true,
  providerSupportVerified: true,
  evidenceReference: "sandbox-controlled-legal-provider-evidence",
  covers: [
    "source_code_ownership",
    "domain_ownership",
    "store_ownership",
    "external_platform_accounts",
    "intellectual_property",
    "customer_data",
    "contractual_obligations",
  ],
};

const secret = () => process.env.SESSION_SECRET!;

async function token(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: user!.role ?? "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await token(userId) };
}
async function initiateTransfer(businesses: number[], scope: string, suffix: string, extra: Record<string, unknown> = {}) {
  const response = await request(app).post("/api/transfers").set(await as(sellerId)).send({
    buyerUserId: buyerId,
    businessIds: businesses,
    scope,
    amountCents: 100000 + businesses.length * 25000,
    currency: "USD",
    idempotencyKey: key(`init-${suffix}`),
    metadata: { acceptance: suffix },
    ...extra,
  });
  expect(response.status).toBe(201);
  return response.body.transfer.transferId as string;
}
async function progressThroughPreparation(transferId: string, amountCents: number) {
  expect((await request(app).post(`/api/transfers/${transferId}/verify`).set(await as(sellerId)).send({})).status).toBe(200);
  const negotiation = await request(app).post(`/api/transfers/${transferId}/confirm-negotiation`).set(await as(sellerId)).send({ negotiationEvidence: { agreed: true, agreedAt: new Date().toISOString() } });
  expect(negotiation.status).toBe(200);
  const grant = await request(app).post(`/api/transfers/${transferId}/data-room/grant`).set(await as(sellerId)).send({ accessHours: 2, confidentialData: { operatingNotes: "sandbox operating notes" } });
  expect(grant.status).toBe(200);
  expect(grant.body.dataRoom.status).toBe("access_granted");
  expect(new Date(grant.body.dataRoom.expiresAt).getTime()).toBeGreaterThan(Date.now());
  const completeRoom = await request(app).post(`/api/transfers/${transferId}/data-room/complete`).set(await as(buyerId)).send({ findings: ["verified sandbox diligence findings"], riskRegister: [{ risk: "provider coordination", severity: "medium" }] });
  expect(completeRoom.status).toBe(200);
  expect(completeRoom.body.dataRoom.accessRevokedAt).toBeTruthy();
  expect((await request(app).post(`/api/transfers/${transferId}/authorize`).set(await as(buyerId)).send({ approved: true, evidence: { buyerReviewed: true } })).status).toBe(200);
  const sellerAuth = await request(app).post(`/api/transfers/${transferId}/authorize`).set(await as(sellerId)).send({ approved: true, evidence: { sellerAuthorized: true } });
  expect(sellerAuth.status).toBe(200);
  expect(sellerAuth.body.transfer.state).toBe("authorized");
  expect((await request(app).post(`/api/transfers/${transferId}/agreement`).set(await as(sellerId)).send({ approved: true, terms: { sandboxAgreement: true } })).status).toBe(200);
  const payment = await request(app).post(`/api/transfers/${transferId}/verify-payment`).set(await as(buyerId)).send({
    simulationOnly: true,
    provider: "sandbox_third_party_provider",
    providerReference: key(`payment-${transferId}`),
    amountCents,
    escrowContract: { provider: "sandbox_escrow", contractReference: key(`escrow-${transferId}`), simulationOnly: true },
  });
  expect(payment.status).toBe(200);
  expect(payment.body.paymentVerification.liveSettlementExecuted).toBe(false);
  expect(payment.body.financialControls.exactCentAccounting).toBe(true);
  const prepared = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ planNotes: { sandboxPlan: true }, transferLegalEvidence: controlledTransferLegalEvidence });
  expect(prepared.status).toBe(200);
  expect(prepared.body.transferPlan.backupPrepared).toBe(true);
  expect(prepared.body.integrityChecksum).toMatch(/^[a-f0-9]{64}$/);
}
async function finishTransfer(transferId: string) {
  const execute = await request(app).post(`/api/transfers/${transferId}/execute-asset-transfer`).set(await as(sellerId)).send({ authorized: true, simulationOnly: true });
  expect(execute.status).toBe(200);
  expect(execute.body.transfer.state).toBe("asset_transfer");
  const rotate = await request(app).post(`/api/transfers/${transferId}/rotate-access`).set(await as(sellerId)).send({ authorized: true });
  expect(rotate.status).toBe(200);
  const reconnections = rotate.body.rotations.map((row: any) => ({ rotationId: row.rotationId, status: "reconnected_sandbox" }));
  const accepted = await request(app).post(`/api/transfers/${transferId}/accept`).set(await as(buyerId)).send({ accepted: true, integrationReconnections: reconnections, acceptanceEvidence: { buyerVerifiedSandboxAssets: true } });
  expect(accepted.status).toBe(200);
  const completed = await request(app).post(`/api/transfers/${transferId}/complete`).set(await as(buyerId)).send({});
  expect(completed.status).toBe(200);
  expect(completed.body.transfer.state).toBe("completed");
  expect(completed.body.completionEvidence.realMoneySettlementExecuted).toBe(false);
  expect(completed.body.completionEvidence.externalOwnershipMutationExecuted).toBe(false);
  return { execute, rotate, accepted, completed };
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p41_seller_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p41_buyer_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p41_admin_${stamp}@test.internal`, role: "FOUNDER_ADMIN", membershipStatus: "active", membershipTier: "enterprise" },
  ]).returning({ id: usersTable.id });
  sellerId = users[0]!.id;
  buyerId = users[1]!.id;
  adminId = users[2]!.id;
  const businesses = await db.insert(businessesTable).values(
    Array.from({ length: 7 }, (_, index) => ({ ownerId: sellerId, name: `Phase41 transfer business ${index + 1}`, businessType: index % 2 ? "saas" : "ecommerce", revenueModel: "sandbox" })),
  ).returning({ id: businessesTable.id });
  businessIds = businesses.map((row) => row.id);
  const credentials = await db.insert(userCredentialsTable).values([
    { userId: sellerId, credentialKey: key("hosting-credential"), encryptedValue: "sandbox-encrypted-reference", status: "connected" },
    { userId: sellerId, credentialKey: key("recovery-credential"), encryptedValue: "sandbox-encrypted-reference", status: "connected" },
    { userId: sellerId, credentialKey: key("payment-credential"), encryptedValue: "sandbox-payment-encrypted-reference", status: "connected" },
  ]).returning({ id: userCredentialsTable.id });
  credentialOneId = credentials[0]!.id;
  credentialTwoId = credentials[1]!.id;
  credentialPaymentId = credentials[2]!.id;
  const connections = await db.insert(businessConnectionsTable).values([
    { businessId: businessIds[0]!, connectionType: "hosting", platformName: "Sandbox Hosting", userCredentialId: credentialOneId, status: "connected" },
    { businessId: businessIds[5]!, connectionType: "hosting", platformName: "Recovery Hosting", userCredentialId: credentialTwoId, status: "connected" },
    { businessId: businessIds[0]!, connectionType: "payment_processor", platformName: "Sandbox Payments", userCredentialId: credentialPaymentId, status: "connected" },
  ]).returning({ id: businessConnectionsTable.id });
  connectionOneId = connections[0]!.id;
  connectionTwoId = connections[1]!.id;
  paymentConnectionOneId = connections[2]!.id;
  const assets = await db.insert(canonicalAssets).values([
    { userId: sellerId, businessId: businessIds[0]!, classKey: "website", canonicalName: "Transfer Website", canonicalSlug: key("website"), status: "active", externalUrl: "https://example.invalid" },
    { userId: sellerId, businessId: businessIds[0]!, classKey: "website", canonicalName: "Excluded Website", canonicalSlug: key("excluded-website"), status: "active", externalUrl: "https://excluded.example.invalid" },
    { userId: sellerId, businessId: businessIds[1]!, classKey: "repository", canonicalName: "Transfer Repository", canonicalSlug: key("repository"), status: "active" },
  ]).returning({ id: canonicalAssets.id });
  includedAssetOneId = assets[0]!.id;
  excludedAssetOneId = assets[1]!.id;
  await db.insert(businessMemoryTable).values({ businessId: businessIds[0]!, ownerUserId: sellerId, businessModel: "sandbox saas", products: [{ name: "Sandbox product" }], services: [], customers: [], competitors: [], marketingStrategy: "organic", seoStrategy: "technical seo", automationStrategy: "omega" });
}, 120_000);

afterAll(async () => {
  const userIds = [sellerId, buyerId, adminId];
  const transfers = await db.select({ id: secureTransfers.id }).from(secureTransfers).where(inArray(secureTransfers.sellerUserId, userIds));
  const transferDbIds = transfers.map((row) => row.id);
  if (transferDbIds.length) {
    await db.delete(secureTransferEvents).where(inArray(secureTransferEvents.transferDbId, transferDbIds));
    await db.delete(secureTransferRecoveryPoints).where(inArray(secureTransferRecoveryPoints.transferDbId, transferDbIds));
    await db.delete(secureTransferKnowledgeHandoffs).where(inArray(secureTransferKnowledgeHandoffs.transferDbId, transferDbIds));
    await db.delete(secureTransferCredentialRotations).where(inArray(secureTransferCredentialRotations.transferDbId, transferDbIds));
    await db.delete(secureTransferDataRooms).where(inArray(secureTransferDataRooms.transferDbId, transferDbIds));
    await db.delete(secureTransferItems).where(inArray(secureTransferItems.transferDbId, transferDbIds));
    await db.delete(secureTransfers).where(inArray(secureTransfers.id, transferDbIds));
  }
  await db.delete(ashKnowledgeEntriesTable).where(inArray(ashKnowledgeEntriesTable.userId, userIds));
  await db.delete(businessMemoryTable).where(inArray(businessMemoryTable.ownerUserId, userIds));
  await db.delete(businessConnectionsTable).where(inArray(businessConnectionsTable.userCredentialId, [credentialOneId, credentialTwoId]));
  await db.delete(canonicalAssets).where(inArray(canonicalAssets.userId, userIds));
  await db.delete(notificationsTable).where(inArray(notificationsTable.userId, userIds));
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, userIds));
  await db.delete(userCredentialsTable).where(inArray(userCredentialsTable.userId, userIds));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
}, 120_000);

describe("Project TITAN Phase 41 secure business and empire transfers", () => {
  it("completes an individual business transfer with manifests, data room, payment evidence, ownership reassignment, rotation and ASH handoff", async () => {
    const businessId = businessIds[0]!;
    const transferId = await initiateTransfer([businessId], "business", "individual", { excludedAssetKeys: [`canonical:${excludedAssetOneId}`] });
    const duplicate = await request(app).post("/api/transfers").set(await as(sellerId)).send({ buyerUserId: buyerId, businessIds: [businessId], scope: "business", amountCents: 125000, idempotencyKey: key("init-individual") });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.duplicate).toBe(true);
    const detail = await request(app).get(`/api/transfers/${transferId}`).set(await as(buyerId));
    expect(detail.status).toBe(200);
    const keys = detail.body.items.map((row: any) => row.itemKey);
    expect(keys).toContain(`business:${businessId}`);
    expect(keys).toContain(`connection:${connectionOneId}`);
    expect(keys).toContain(`credential:${credentialOneId}`);
    const credentialItem = detail.body.items.find((row: any) => row.itemKey === `credential:${credentialOneId}`);
    expect(credentialItem.included).toBe(false);
    const paymentItem = detail.body.items.find((row: any) => row.itemKey === `connection:${paymentConnectionOneId}`);
    expect(paymentItem.included).toBe(false);
    expect(paymentItem.providerRestriction.personalPaymentAccountNotTransferred).toBe(true);
    const excludedAssetItem = detail.body.items.find((row: any) => row.itemKey === `canonical:${excludedAssetOneId}`);
    expect(excludedAssetItem.included).toBe(false);
    expect(keys).toContain("excluded:private-conversations");
    expect(keys).toContain("excluded:seller-private-memory");
    await progressThroughPreparation(transferId, 125000);
    const result = await finishTransfer(transferId);
    expect(result.execute.body.handoffs).toHaveLength(1);
    expect(result.rotate.body.rotations).toHaveLength(1);
    expect(result.rotate.body.rotations[0].sellerAccessRevoked).toBe(true);
    expect(result.rotate.body.rotations[0].rotationEvidence.credentialValueCopied).toBe(false);
    const [business] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId));
    expect(business.ownerId).toBe(buyerId);
    const [connection] = await db.select().from(businessConnectionsTable).where(eq(businessConnectionsTable.id, connectionOneId));
    expect(connection.userCredentialId).toBeNull();
    expect(connection.status).toBe("needs_reconnect");
    const [includedAsset] = await db.select().from(canonicalAssets).where(eq(canonicalAssets.id, includedAssetOneId));
    const [excludedAsset] = await db.select().from(canonicalAssets).where(eq(canonicalAssets.id, excludedAssetOneId));
    expect(includedAsset.userId).toBe(buyerId);
    expect(excludedAsset.userId).toBe(sellerId);
    const [paymentConnection] = await db.select().from(businessConnectionsTable).where(eq(businessConnectionsTable.id, paymentConnectionOneId));
    expect(paymentConnection.userCredentialId).toBe(credentialPaymentId);
    expect(paymentConnection.status).toBe("connected");
    const [handoff] = await db.select().from(secureTransferKnowledgeHandoffs).where(eq(secureTransferKnowledgeHandoffs.transferDbId, result.completed.body.transfer.id));
    expect(handoff.status).toBe("completed");
    expect(handoff.excludedCategories).toContain("seller_private_memory");
    const [knowledge] = await db.select().from(ashKnowledgeEntriesTable).where(and(eq(ashKnowledgeEntriesTable.id, handoff.buyerKnowledgeEntryId!), eq(ashKnowledgeEntriesTable.userId, buyerId)));
    expect(knowledge.scope).toBe("business");
    expect(knowledge.governanceStatus).toBe("active");
    expect(knowledge.content).not.toMatch(/sandbox-encrypted-reference/);
    const terminalRepeat = await request(app).post(`/api/transfers/${transferId}/complete`).set(await as(buyerId)).send({});
    expect(terminalRepeat.status).toBe(409);
  }, 120_000);

  it("completes a portfolio transfer across multiple businesses with duplicate independent handoffs", async () => {
    const portfolioIds = [businessIds[1]!, businessIds[2]!];
    const transferId = await initiateTransfer(portfolioIds, "business_portfolio", "portfolio");
    const detail = await request(app).get(`/api/transfers/${transferId}`).set(await as(sellerId));
    expect(detail.body.transfer.scope).toBe("business_portfolio");
    await progressThroughPreparation(transferId, 150000);
    const result = await finishTransfer(transferId);
    expect(result.execute.body.handoffs).toHaveLength(2);
    for (const businessId of portfolioIds) {
      const [business] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId));
      expect(business.ownerId).toBe(buyerId);
    }
    const handoffs = await db.select().from(secureTransferKnowledgeHandoffs).where(eq(secureTransferKnowledgeHandoffs.transferDbId, result.completed.body.transfer.id));
    expect(handoffs).toHaveLength(2);
    expect(new Set(handoffs.map((row) => row.payloadHash)).size).toBe(2);
  }, 120_000);

  it("completes an empire transfer in an isolated environment", async () => {
    const empireIds = [businessIds[3]!, businessIds[4]!];
    const transferId = await initiateTransfer(empireIds, "entire_empire", "empire");
    await progressThroughPreparation(transferId, 150000);
    const result = await finishTransfer(transferId);
    expect(result.completed.body.transfer.scope).toBe("entire_empire");
    expect(result.completed.body.completionEvidence.sandboxInternalTransferCompleted).toBe(true);
    for (const businessId of empireIds) {
      const [business] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId));
      expect(business.ownerId).toBe(buyerId);
    }
  }, 120_000);

  it("blocks execution when post-backup integrity changes and continues after the mismatch is corrected", async () => {
    const businessId = businessIds[6]!;
    const [connection] = await db.insert(businessConnectionsTable).values({ businessId, connectionType: "analytics", platformName: "Integrity Analytics", status: "connected" }).returning();
    const transferId = await initiateTransfer([businessId], "business", "integrity");
    await progressThroughPreparation(transferId, 125000);
    await db.update(businessConnectionsTable).set({ status: "changed_after_backup", updatedAt: new Date() }).where(eq(businessConnectionsTable.id, connection!.id));
    const blocked = await request(app).post(`/api/transfers/${transferId}/execute-asset-transfer`).set(await as(sellerId)).send({ authorized: true, simulationOnly: true });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/integrity verification failed/i);
    await db.update(businessConnectionsTable).set({ status: "connected", updatedAt: new Date() }).where(eq(businessConnectionsTable.id, connection!.id));
    const result = await finishTransfer(transferId);
    expect(result.completed.body.transfer.state).toBe("completed");
    expect(result.rotate.body.rotations[0].sellerCredentialRefId).toBeNull();
  }, 120_000);

  it("supports disputes, admin recovery, privacy protection and duplicate prevention without payment or provider mutation", async () => {
    const businessId = businessIds[5]!;
    const transferId = await initiateTransfer([businessId], "business", "recovery");
    const overlap = await request(app).post("/api/transfers").set(await as(sellerId)).send({ buyerUserId: buyerId, businessIds: [businessId], scope: "business", amountCents: 125000, idempotencyKey: key("overlap-denied") });
    expect(overlap.status).toBe(409);
    await progressThroughPreparation(transferId, 125000);
    const execute = await request(app).post(`/api/transfers/${transferId}/execute-asset-transfer`).set(await as(sellerId)).send({ authorized: true, simulationOnly: true });
    expect(execute.status).toBe(200);
    const [moved] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId));
    expect(moved.ownerId).toBe(buyerId);
    const [detached] = await db.select().from(businessConnectionsTable).where(eq(businessConnectionsTable.id, connectionTwoId));
    expect(detached.userCredentialId).toBeNull();
    const refund = await request(app).post(`/api/transfers/${transferId}/refund`).set(await as(sellerId)).send({ simulationOnly: true, amountCents: 25000, providerReference: key(`refund-${transferId}`), reason: "sandbox dispute refund", evidence: { disputeAnticipated: true } });
    expect(refund.status).toBe(200);
    expect(refund.body.transfer.financialControls.refundStatus).toBe("refunded_partial_sandbox");
    expect(refund.body.refund.paymentMutationExecuted).toBe(false);
    expect(refund.body.totalRefundedCents).toBe(25000);
    const excessiveRefund = await request(app).post(`/api/transfers/${transferId}/refund`).set(await as(sellerId)).send({ simulationOnly: true, amountCents: 125000, providerReference: key(`refund-excess-${transferId}`), reason: "too much" });
    expect(excessiveRefund.status).toBe(409);
    const dispute = await request(app).post(`/api/transfers/${transferId}/dispute`).set(await as(buyerId)).send({ reason: "sandbox acceptance concern" });
    expect(dispute.status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/rotate-access`).set(await as(sellerId)).send({ authorized: true })).status).toBe(409);
    expect((await request(app).post(`/api/transfers/${transferId}/resolve-dispute`).set(await as(sellerId)).send({ outcome: "recover", rationale: "not admin" })).status).toBe(403);
    const resolved = await request(app).post(`/api/transfers/${transferId}/resolve-dispute`).set(await as(adminId)).send({ outcome: "recover", rationale: "sandbox recovery verified" });
    expect(resolved.status).toBe(200);
    expect(resolved.body.transfer.state).toBe("recovered");
    const [restored] = await db.select().from(businessesTable).where(eq(businessesTable.id, businessId));
    expect(restored.ownerId).toBe(sellerId);
    const [restoredConnection] = await db.select().from(businessConnectionsTable).where(eq(businessConnectionsTable.id, connectionTwoId));
    expect(restoredConnection.userCredentialId).toBe(credentialTwoId);
    expect(restoredConnection.status).toBe("connected");
    const handoffs = await db.select().from(secureTransferKnowledgeHandoffs).where(eq(secureTransferKnowledgeHandoffs.transferDbId, resolved.body.transfer.id));
    expect(handoffs[0]?.status).toBe("recovery_revoked");
    const [archivedKnowledge] = await db.select().from(ashKnowledgeEntriesTable).where(eq(ashKnowledgeEntriesTable.id, handoffs[0]!.buyerKnowledgeEntryId!));
    expect(archivedKnowledge.governanceStatus).toBe("archived");
    const afterRecovery = await request(app).post("/api/transfers").set(await as(sellerId)).send({ buyerUserId: buyerId, businessIds: [businessId], scope: "business", amountCents: 125000, idempotencyKey: key("after-recovery") });
    expect(afterRecovery.status).toBe(201);
    const secretRejected = await request(app).post("/api/transfers").set(await as(sellerId)).send({ buyerUserId: buyerId, businessIds: [businessIds[6]!], scope: "business", amountCents: 125000, idempotencyKey: key("secret-rejected"), metadata: { apiKey: "not-allowed" } });
    expect(secretRejected.status).toBe(400);
  }, 120_000);

  it("exposes metadata and an ASH secure_transfer tool without enabling live custody or external mutation", async () => {
    const metadata = await request(app).get("/api/transfers/metadata").set(await as(sellerId));
    expect(metadata.status).toBe(200);
    expect(metadata.body.lifecycle).toEqual(["listed", "verified", "negotiated", "due_diligence", "authorized", "agreement", "payment_verification", "transfer_preparation", "asset_transfer", "access_rotation", "buyer_acceptance", "completed"]);
    expect(metadata.body.boundaries.liveSettlementDisabled).toBe(true);
    expect(metadata.body.boundaries.privateCredentialsNotTransferred).toBe(true);
    expect(metadata.body.ownershipDomains).toEqual([
      "sgg_workspace_ownership", "source_code_ownership", "domain_ownership", "store_ownership",
      "external_platform_accounts", "intellectual_property", "customer_data", "contractual_obligations",
    ]);
    expect(metadata.body.boundaries.externalPlatformAccountTransferRequiresVerifiedProviderSupport).toBe(true);
    expect(metadata.body.boundaries.controlledEvidenceDoesNotVerifyExternalProviders).toBe(true);
    const tool = getTool("secure_transfer");
    expect(tool).toBeTruthy();
    const result = await tool!.run!(sellerId, { operation: "metadata" }) as any;
    expect(result.contractVersion).toBe("secure-transfers/v1");
  });
});
