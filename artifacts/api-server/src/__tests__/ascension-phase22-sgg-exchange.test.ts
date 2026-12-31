import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  businessConnectionsTable,
  businessImportItemsTable,
  businessImportsTable,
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
  usersTable,
} from "@workspace/db";

let sellerId: number;
let buyerId: number;
let businessId: number;
const key = (name: string) => `p22-${name}`;
const secret = () => process.env.SESSION_SECRET!;
const allOwnershipDomains = [
  "sgg_workspace_ownership",
  "source_code_ownership",
  "domain_ownership",
  "store_ownership",
  "external_platform_accounts",
  "intellectual_property",
  "customer_data",
  "contractual_obligations",
];
const legalEvidence = {
  legalApprovalConfirmed: true,
  providerSupportVerified: true,
  evidenceReference: "sandbox-controlled-legal-provider-evidence",
  covers: allOwnershipDomains,
};

async function token(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: user!.role ?? "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await token(userId) };
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p22_seller_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p22_buyer_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  sellerId = users[0]!.id;
  buyerId = users[1]!.id;
  const [business] = await db.insert(businessesTable).values({ ownerId: sellerId, name: "Phase22 governed transfer business", businessType: "ecommerce", revenueModel: "sandbox" }).returning({ id: businessesTable.id });
  businessId = business!.id;
  await db.insert(businessConnectionsTable).values({ businessId, connectionType: "domain_registrar", platformName: "Sandbox Registrar", status: "connected" });
  await db.insert(canonicalAssets).values([
    { userId: sellerId, businessId, classKey: "repository", canonicalName: "Governed source repository", canonicalSlug: key("repository"), status: "active" },
    { userId: sellerId, businessId, classKey: "domain", canonicalName: "governed.example.invalid", canonicalSlug: key("domain"), status: "active", externalUrl: "https://governed.example.invalid" },
    { userId: sellerId, businessId, classKey: "store", canonicalName: "Governed storefront", canonicalSlug: key("store"), status: "active", externalUrl: "https://store.example.invalid" },
    { userId: sellerId, businessId, classKey: "intellectual_property", canonicalName: "Governed brand assets", canonicalSlug: key("ip"), status: "active" },
  ]);
  await db.insert(businessMemoryTable).values({ businessId, ownerUserId: sellerId, businessModel: "sandbox commerce", products: [], services: [], customers: [{ sandboxCustomerCountOnly: 3 }], competitors: [], marketingStrategy: "sandbox", seoStrategy: "sandbox", automationStrategy: "sandbox" });
  const [importRow] = await db.insert(businessImportsTable).values({ importId: key("import"), userId: sellerId, businessId, ownershipToken: key("ownership-proof"), status: "active", mode: "read_only", lifecycleStage: "verify_ownership" }).returning({ id: businessImportsTable.id });
  await db.insert(businessImportItemsTable).values({ itemId: key("contract-item"), importDbId: importRow!.id, userId: sellerId, businessId, category: "contract", itemKey: key("contract"), name: "Sandbox contractual obligation", status: "active", source: "owner_declared" });
}, 120_000);

afterAll(async () => {
  const userIds = [sellerId, buyerId];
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
  await db.delete(businessImportItemsTable).where(inArray(businessImportItemsTable.userId, userIds));
  await db.delete(businessImportsTable).where(inArray(businessImportsTable.userId, userIds));
  await db.delete(businessMemoryTable).where(inArray(businessMemoryTable.ownerUserId, userIds));
  await db.delete(businessConnectionsTable).where(inArray(businessConnectionsTable.businessId, [businessId]));
  await db.delete(canonicalAssets).where(inArray(canonicalAssets.userId, userIds));
  await db.delete(notificationsTable).where(inArray(notificationsTable.userId, userIds));
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, userIds));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
}, 120_000);

describe("Project ASCENSION Phase 22 SGG Exchange governed ownership transfer", () => {
  it("requires ownership-domain classification plus controlled legal and provider-support evidence before transfer preparation", async () => {
    const recoveryProbe = await request(app).post("/api/transfers").set(await as(sellerId)).send({
      buyerUserId: buyerId,
      businessIds: [businessId],
      scope: "business",
      amountCents: 250000,
      currency: "USD",
      idempotencyKey: key("pre-preparation-recovery-probe"),
    });
    expect(recoveryProbe.status).toBe(201);
    const recoveredProbe = await request(app).post(`/api/transfers/${recoveryProbe.body.transfer.transferId}/recover`).set(await as(sellerId)).send({ reason: "controlled pre-preparation cancellation validation" });
    expect(recoveredProbe.status).toBe(200);
    expect(recoveredProbe.body.transfer.state).toBe("recovered");
    expect(recoveredProbe.body.transfer.recovery.noAssetTransferExecuted).toBe(true);

    const initiated = await request(app).post("/api/transfers").set(await as(sellerId)).send({
      buyerUserId: buyerId,
      businessIds: [businessId],
      scope: "business",
      amountCents: 250000,
      currency: "USD",
      idempotencyKey: key("governed-transfer"),
    });
    expect(initiated.status).toBe(201);
    const transferId = initiated.body.transfer.transferId as string;
    const domains = initiated.body.transfer.metadata.ownershipDomains as Record<string, any>;
    expect(Object.keys(domains).sort()).toEqual([...allOwnershipDomains].sort());
    expect(domains.sgg_workspace_ownership.status).toBe("controlled_internal_transfer");
    expect(domains.source_code_ownership.present).toBe(true);
    expect(domains.domain_ownership.status).toBe("registrar_coordination_required");
    expect(domains.store_ownership.status).toBe("store_platform_coordination_required");
    expect(domains.external_platform_accounts.status).toBe("verified_provider_support_and_legal_evidence_required");
    expect(domains.intellectual_property.status).toBe("legal_assignment_evidence_required");
    expect(domains.customer_data.status).toBe("privacy_and_legal_review_required");
    expect(domains.contractual_obligations.status).toBe("legal_assumption_review_required");
    expect(initiated.body.dataRoom.confidentialPackage.ownershipDomains.external_platform_accounts.privacyOrCredentialBoundary).toMatch(/never copied/i);

    expect((await request(app).post(`/api/transfers/${transferId}/verify`).set(await as(sellerId)).send({})).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/confirm-negotiation`).set(await as(sellerId)).send({ negotiationEvidence: { agreed: true } })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/data-room/grant`).set(await as(sellerId)).send({ accessHours: 2, confidentialData: { controlledEvidenceOnly: true } })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/data-room/complete`).set(await as(buyerId)).send({ findings: ["controlled domain inventory reviewed"], riskRegister: [{ risk: "provider transfer support remains external", severity: "high" }] })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/authorize`).set(await as(buyerId)).send({ approved: true, evidence: { buyerReviewedDomains: true } })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/authorize`).set(await as(sellerId)).send({ approved: true, evidence: { sellerApprovedDomains: true } })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/agreement`).set(await as(sellerId)).send({ approved: true, terms: { controlledSandboxAgreement: true } })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${transferId}/verify-payment`).set(await as(buyerId)).send({
      simulationOnly: true,
      provider: "sandbox_third_party_provider",
      providerReference: key("payment"),
      amountCents: 250000,
      escrowContract: { provider: "sandbox_escrow", contractReference: key("escrow"), simulationOnly: true },
    })).status).toBe(200);

    const missingEvidence = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ planNotes: { controlled: true } });
    expect(missingEvidence.status).toBe(403);
    expect(missingEvidence.body.error).toMatch(/legal approval evidence/i);
    const missingProviderEvidence = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ transferLegalEvidence: { ...legalEvidence, providerSupportVerified: false } });
    expect(missingProviderEvidence.status).toBe(403);
    expect(missingProviderEvidence.body.error).toMatch(/provider-support evidence/i);
    const invalidCoverage = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ transferLegalEvidence: { ...legalEvidence, covers: [...allOwnershipDomains, "invented_domain"] } });
    expect(invalidCoverage.status).toBe(400);
    const incompleteCoverage = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ transferLegalEvidence: { ...legalEvidence, covers: ["external_platform_accounts"] } });
    expect(incompleteCoverage.status).toBe(403);
    expect(incompleteCoverage.body.error).toMatch(/covers must include/i);

    const prepared = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ planNotes: { controlled: true }, transferLegalEvidence: legalEvidence });
    expect(prepared.status).toBe(200);
    expect(prepared.body.transferPlan.ownershipDomains.external_platform_accounts.externalDependency).toMatch(/provider support/i);
    expect(prepared.body.transferPlan.legalAndProviderEvidence.controlledAttestationOnly).toBe(true);
    expect(prepared.body.transferPlan.legalAndProviderEvidence.externalVerificationExecuted).toBe(false);
    expect(prepared.body.transferPlan.providerCoordination.every((row: any) => row.externalMutationExecuted === false)).toBe(true);
  }, 120_000);
});
