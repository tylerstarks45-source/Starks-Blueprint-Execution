import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import app from "../app";
import {
  businessHealthMetricsTable,
  businessesTable,
  db,
  economyLedgerEntries,
  notificationsTable,
  omegaCommunicationEvents,
  omegaCommunicationRequests,
  omegaPermissionRequests,
  omegaServiceIdentities,
  omegaCircuitBreakers,
  omegaWorkforceAgents,
  omegaWorkforceEvents,
  omegaWorkforcePolicies,
  omegaWorkforceReviews,
  omegaWorkforceTasks,
  runtimeJobDependenciesTable,
  runtimeJobEventsTable,
  runtimeJobsTable,
  ashKnowledgeEntriesTable,
  secureTransferCredentialRotations,
  secureTransferDataRooms,
  secureTransferEvents,
  secureTransferItems,
  secureTransferKnowledgeHandoffs,
  secureTransferRecoveryPoints,
  secureTransfers,
  sggExchangeDueDiligence,
  sggExchangeEvents,
  sggExchangeListingVersions,
  sggExchangeListings,
  sggExchangeMonetizationSettings,
  sggExchangeNegotiations,
  sggExchangeOffers,
  sggExchangeOwnershipVerifications,
  sggExchangePassports,
  sggExchangeProfiles,
  sggExchangeServiceAgreements,
  sggExchangeServiceMilestones,
  sggExchangeServicePackages,
  sggExchangeServiceProposals,
  sggExchangeServiceReviews,
  sggExchangeTransactions,
  sggExchangeValuations,
  sggExchangeWatchlists,
  usersTable,
} from "@workspace/db";
import { executeOmegaRuntimeTask } from "../lib/omega-workforce";
import { getTool } from "../lib/ash-agent/tools";

let sellerId: number;
let buyerId: number;
let adminId: number;
let firstBusinessId: number;
let targetBusinessId: number;
let primaryListingId: string;
const key = (name: string) => `p40-${name}`;
const secret = () => process.env.SESSION_SECRET!;

async function token(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  return `Bearer ${jwt.sign({ sub: userId, email: user!.email ?? "", role: user!.role ?? "USER", tokenVersion: user!.tokenVersion }, secret())}`;
}
async function as(userId: number) {
  return { Authorization: await token(userId) };
}

async function progressLinkedSecureTransferThroughAcceptance(transferId: string, amountCents: number) {
  expect((await request(app).post(`/api/transfers/${transferId}/verify`).set(await as(sellerId)).send({})).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/confirm-negotiation`).set(await as(sellerId)).send({ negotiationEvidence: { marketplaceTransaction: true } })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/data-room/grant`).set(await as(sellerId)).send({ accessHours: 2, confidentialData: { marketplaceDiligenceReference: "sandbox-confidential-evidence" } })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/data-room/complete`).set(await as(buyerId)).send({ findings: ["buyer completed governed transfer diligence"], riskRegister: [{ risk: "external provider coordination remains external", severity: "medium" }] })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/authorize`).set(await as(buyerId)).send({ approved: true, evidence: { buyerTransferReview: true } })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/authorize`).set(await as(sellerId)).send({ approved: true, evidence: { sellerTransferApproval: true } })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/agreement`).set(await as(sellerId)).send({ approved: true, terms: { sandboxAgreement: true } })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/verify-payment`).set(await as(buyerId)).send({
    simulationOnly: true,
    provider: "sandbox_third_party_provider",
    providerReference: key(`linked-payment-${transferId}`),
    amountCents,
    escrowContract: { provider: "sandbox_escrow", contractReference: key(`linked-escrow-${transferId}`), simulationOnly: true },
  })).status).toBe(200);
  const prepared = await request(app).post(`/api/transfers/${transferId}/prepare`).set(await as(sellerId)).send({ planNotes: { marketplaceLinkedTransfer: true } });
  expect(prepared.status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/execute-asset-transfer`).set(await as(sellerId)).send({ authorized: true, simulationOnly: true })).status).toBe(200);
  expect((await request(app).post(`/api/transfers/${transferId}/rotate-access`).set(await as(sellerId)).send({ authorized: true })).status).toBe(200);
  const accepted = await request(app).post(`/api/transfers/${transferId}/accept`).set(await as(buyerId)).send({ accepted: true, integrationReconnections: [], acceptanceEvidence: { buyerAcceptedControlledTransfer: true } });
  expect(accepted.status).toBe(200);
}


beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p40_seller_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p40_buyer_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p40_admin_${stamp}@test.internal`, role: "FOUNDER_ADMIN", membershipStatus: "active", membershipTier: "enterprise" },
  ]).returning({ id: usersTable.id });
  sellerId = users[0]!.id;
  buyerId = users[1]!.id;
  adminId = users[2]!.id;
  const businesses = await db.insert(businessesTable).values([
    { ownerId: sellerId, name: "Phase40 first placeholder business", businessType: "website" },
    { ownerId: sellerId, name: "Phase40 verified SaaS business", businessType: "saas", revenueModel: "subscription" },
  ]).returning({ id: businessesTable.id });
  firstBusinessId = businesses[0]!.id;
  targetBusinessId = businesses[1]!.id;
  await db.insert(economyLedgerEntries).values([
    { entryId: key("revenue-1"), userId: sellerId, businessId: targetBusinessId, category: "receipt", amountCents: 120000, cashImpactCents: 120000, currency: "USD", occurredAt: new Date(Date.now() - 86400000), idempotencyKey: key("ledger-revenue-1"), metadata: { sandboxEvidence: true } },
    { entryId: key("revenue-2"), userId: sellerId, businessId: targetBusinessId, category: "receipt", amountCents: 80000, cashImpactCents: 80000, currency: "USD", occurredAt: new Date(), idempotencyKey: key("ledger-revenue-2"), metadata: { sandboxEvidence: true } },
    { entryId: key("expense-1"), userId: sellerId, businessId: targetBusinessId, category: "expense", amountCents: 50000, cashImpactCents: -50000, currency: "USD", occurredAt: new Date(), idempotencyKey: key("ledger-expense-1"), metadata: { sandboxEvidence: true } },
  ]);
  await db.insert(businessHealthMetricsTable).values({
    businessId: targetBusinessId,
    ownerUserId: sellerId,
    overallScore: 82,
    status: "healthy",
    performanceScore: 84,
    securityScore: 88,
    automationScore: 76,
    revenueScore: 80,
    issues: [],
  });
}, 120_000);

afterAll(async () => {
  const userIds = [sellerId, buyerId, adminId];
  const jobs = await db.select({ id: runtimeJobsTable.id }).from(runtimeJobsTable).where(inArray(runtimeJobsTable.userId, userIds));
  const runtimeIds = jobs.map((row) => row.id);
  if (runtimeIds.length) {
    await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.jobDbId, runtimeIds));
    await db.delete(runtimeJobDependenciesTable).where(inArray(runtimeJobDependenciesTable.dependsOnJobDbId, runtimeIds));
    await db.delete(runtimeJobEventsTable).where(inArray(runtimeJobEventsTable.jobDbId, runtimeIds));
    await db.delete(runtimeJobsTable).where(inArray(runtimeJobsTable.id, runtimeIds));
  }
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
  const agreements = await db.select({ id: sggExchangeServiceAgreements.id }).from(sggExchangeServiceAgreements).where(inArray(sggExchangeServiceAgreements.sellerUserId, userIds));
  const agreementIds = agreements.map((row) => row.id);
  if (agreementIds.length) {
    await db.delete(sggExchangeServiceReviews).where(inArray(sggExchangeServiceReviews.agreementDbId, agreementIds));
    await db.delete(sggExchangeServiceMilestones).where(inArray(sggExchangeServiceMilestones.agreementDbId, agreementIds));
  }
  await db.delete(sggExchangeServiceAgreements).where(inArray(sggExchangeServiceAgreements.sellerUserId, userIds));
  await db.delete(sggExchangeServiceProposals).where(inArray(sggExchangeServiceProposals.sellerUserId, userIds));
  await db.delete(sggExchangeServicePackages).where(inArray(sggExchangeServicePackages.sellerUserId, userIds));
  await db.delete(sggExchangeDueDiligence).where(inArray(sggExchangeDueDiligence.sellerUserId, userIds));
  await db.delete(sggExchangeTransactions).where(inArray(sggExchangeTransactions.sellerUserId, userIds));
  await db.delete(sggExchangeOffers).where(inArray(sggExchangeOffers.sellerUserId, userIds));
  await db.delete(sggExchangeNegotiations).where(inArray(sggExchangeNegotiations.sellerUserId, userIds));
  await db.delete(sggExchangeWatchlists).where(inArray(sggExchangeWatchlists.userId, userIds));
  await db.delete(sggExchangeValuations).where(inArray(sggExchangeValuations.userId, userIds));
  await db.delete(sggExchangePassports).where(inArray(sggExchangePassports.userId, userIds));
  await db.delete(sggExchangeOwnershipVerifications).where(inArray(sggExchangeOwnershipVerifications.userId, userIds));
  await db.delete(sggExchangeListingVersions).where(inArray(sggExchangeListingVersions.sellerUserId, userIds));
  await db.delete(sggExchangeListings).where(inArray(sggExchangeListings.sellerUserId, userIds));
  await db.delete(sggExchangeProfiles).where(inArray(sggExchangeProfiles.userId, userIds));
  await db.delete(sggExchangeEvents).where(inArray(sggExchangeEvents.userId, userIds));
  await db.delete(sggExchangeMonetizationSettings).where(eq(sggExchangeMonetizationSettings.scopeKey, "global"));
  await db.delete(omegaCommunicationEvents).where(inArray(omegaCommunicationEvents.userId, userIds));
  await db.delete(omegaPermissionRequests).where(inArray(omegaPermissionRequests.userId, userIds));
  await db.delete(omegaCommunicationRequests).where(inArray(omegaCommunicationRequests.userId, userIds));
  await db.delete(omegaServiceIdentities).where(inArray(omegaServiceIdentities.userId, userIds));
  await db.delete(omegaCircuitBreakers).where(inArray(omegaCircuitBreakers.userId, userIds));
  await db.delete(omegaWorkforceEvents).where(inArray(omegaWorkforceEvents.userId, userIds));
  await db.delete(omegaWorkforceReviews).where(inArray(omegaWorkforceReviews.userId, userIds));
  await db.delete(omegaWorkforceTasks).where(inArray(omegaWorkforceTasks.userId, userIds));
  await db.delete(omegaWorkforceAgents).where(inArray(omegaWorkforceAgents.userId, userIds));
  await db.delete(omegaWorkforcePolicies).where(inArray(omegaWorkforcePolicies.userId, userIds));
  await db.delete(economyLedgerEntries).where(inArray(economyLedgerEntries.userId, userIds));
  await db.delete(businessHealthMetricsTable).where(inArray(businessHealthMetricsTable.ownerUserId, userIds));
  await db.delete(notificationsTable).where(inArray(notificationsTable.userId, userIds));
  await db.delete(businessesTable).where(inArray(businessesTable.ownerId, userIds));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
}, 120_000);

describe("Project TITAN Phase 40 SGG Exchange", () => {
  it("generates a Business Digital Passport, evidence-based valuation and executes the exact ASH sell-business command", async () => {
    const passportResponse = await request(app).post("/api/exchange/passports").set(await as(sellerId)).send({
      businessId: targetBusinessId,
      sellerClaims: { sellerClaimedMonthlyRevenue: 2500, claimClass: "seller_claim" },
      projections: { projectedGrowthPercent: 20 },
      simulations: { sandboxScenario: "growth" },
    });
    expect(passportResponse.status).toBe(201);
    expect(passportResponse.body.passport.financials.revenueCents).toBe(200000);
    expect(passportResponse.body.passport.financials.expenseCents).toBe(50000);
    expect(passportResponse.body.passport.sellerClaims.sellerClaimedMonthlyRevenue).toBe(2500);
    expect(passportResponse.body.passport.projections.projectedGrowthPercent).toBe(20);
    expect(passportResponse.body.passport.transferEligibility.ownershipVerified).toBe(true);

    const valuationResponse = await request(app).post("/api/exchange/valuations").set(await as(sellerId)).send({ businessId: targetBusinessId });
    expect(valuationResponse.status).toBe(201);
    expect(valuationResponse.body.valuation.lowCents).toBeLessThanOrEqual(valuationResponse.body.valuation.midCents);
    expect(valuationResponse.body.valuation.midCents).toBeGreaterThan(0);
    expect(valuationResponse.body.valuation.highCents).toBeGreaterThanOrEqual(valuationResponse.body.valuation.midCents);
    expect(valuationResponse.body.valuation.disclaimer).toMatch(/not guaranteed/i);
    expect(valuationResponse.body.valuation.factors.revenueCents).toBe(200000);

    const tool = getTool("sgg_exchange");
    expect(tool).toBeTruthy();
    const broker = await tool!.run!(sellerId, {
      operation: "broker_command",
      command: "Hey ASH, sell Business #2.",
      input: {
        command: "Hey ASH, sell Business #2.",
        publish: true,
        authorization: { approved: true, terms: { minimumPriceCents: 300000, transferScope: "sandbox evidence only" } },
        terms: { minimumPriceCents: 300000, transferScope: "sandbox evidence only" },
      },
    }) as any;
    expect(broker.resolvedBusinessOrdinal).toBe(2);
    expect(broker.business.id).toBe(targetBusinessId);
    expect(broker.readiness.ownershipVerified).toBe(true);
    expect(broker.readiness.operatingMaintenanceContinues).toBe(true);
    expect(broker.listing.status).toBe("published");
    expect(broker.publishResult.published).toBe(true);
    primaryListingId = broker.listing.listingId;

    const repeated = await tool!.run!(sellerId, {
      operation: "broker_command",
      command: "Hey ASH, sell Business #2.",
      input: {
        command: "Hey ASH, sell Business #2.",
        publish: true,
        authorization: { approved: true, terms: { minimumPriceCents: 300000 } },
      },
    }) as any;
    expect(repeated.reusedExistingListing).toBe(true);
    expect(repeated.listing.listingId).toBe(primaryListingId);
  }, 120_000);

  it("supports marketplace search, watchlists, offers, counteroffers, confidential diligence and authorized sandbox transaction completion", async () => {
    const search = await request(app).post("/api/exchange/acquisition/search").set(await as(buyerId)).send({ maxPriceCents: 1000000, verifiedRevenue: true, query: "verified SaaS" });
    expect(search.status).toBe(200);
    expect(search.body.results.some((row: any) => row.listing.listingId === primaryListingId)).toBe(true);
    const compared = search.body.results.find((row: any) => row.listing.listingId === primaryListingId);
    expect(compared.verifiedFinancialEvidence).toBe(true);
    expect(compared.growthOpportunities.length).toBeGreaterThan(0);

    const watch = await request(app).post(`/api/exchange/listings/${primaryListingId}/watch`).set(await as(buyerId)).send({ notes: "Watch this acquisition" });
    expect(watch.status).toBe(200);
    const watchlist = await request(app).get("/api/exchange/watchlist").set(await as(buyerId));
    expect(watchlist.body.results.some((row: any) => row.listing.listingId === primaryListingId)).toBe(true);

    const offer = await request(app).post("/api/exchange/offers").set(await as(buyerId)).send({ listingId: primaryListingId, amountCents: 320000, message: "Initial offer", idempotencyKey: key("offer-1") });
    expect(offer.status).toBe(201);
    const mismatchedOfferReplay = await request(app).post("/api/exchange/offers").set(await as(buyerId)).send({ listingId: primaryListingId, amountCents: 321000, message: "Changed replay", idempotencyKey: key("offer-1") });
    expect(mismatchedOfferReplay.status).toBe(409);
    const counter = await request(app).post(`/api/exchange/offers/${offer.body.offer.offerId}/counter`).set(await as(sellerId)).send({ amountCents: 380000, message: "Counter at verified evidence range", idempotencyKey: key("counter-1") });
    expect(counter.status).toBe(201);
    expect(counter.body.offer.round).toBe(2);
    const accepted = await request(app).post(`/api/exchange/offers/${counter.body.offer.offerId}/respond`).set(await as(buyerId)).send({ action: "accept" });
    expect(accepted.status).toBe(200);
    expect(accepted.body.transaction.state).toBe("authorization_required");
    const transactionId = accepted.body.transaction.transactionId as string;

    const diligence = await request(app).post("/api/exchange/due-diligence").set(await as(buyerId)).send({ listingId: primaryListingId, transactionId, accessScope: { financials: true, security: true } });
    expect(diligence.status).toBe(201);
    const diligenceId = diligence.body.diligence.diligenceId as string;
    const grant = await request(app).post(`/api/exchange/due-diligence/${diligenceId}/grant`).set(await as(sellerId)).send({ confidentialData: { externalEvidenceReference: "sandbox-redacted-reference" } });
    expect(grant.status).toBe(200);
    expect(grant.body.diligence.confidentialData.passportSummary.financials.revenueCents).toBe(200000);
    const incompleteDiligence = await request(app).post(`/api/exchange/due-diligence/${diligenceId}/complete`).set(await as(buyerId)).send({ findings: [] });
    expect(incompleteDiligence.status).toBe(400);
    const buyerAuth = await request(app).post(`/api/exchange/transactions/${transactionId}/authorize`).set(await as(buyerId)).send({ approved: true, scope: "sandbox_transaction", evidence: { buyerSandboxApproval: true } });
    expect(buyerAuth.status).toBe(200);
    const sellerAuth = await request(app).post(`/api/exchange/transactions/${transactionId}/authorize`).set(await as(sellerId)).send({ approved: true, scope: "sandbox_transaction", evidence: { sellerSandboxApproval: true } });
    expect(sellerAuth.status).toBe(200);
    expect(sellerAuth.body.bothApproved).toBe(true);
    expect(sellerAuth.body.transaction.state).toBe("authorization_required");

    const [listingRow] = await db.select({ id: sggExchangeListings.id }).from(sggExchangeListings).where(eq(sggExchangeListings.listingId, primaryListingId)).limit(1);
    const [reverseOrderTransaction] = await db.insert(sggExchangeTransactions).values({
      transactionId: key("reverse-order-transaction"), listingDbId: listingRow!.id, buyerUserId: buyerId, sellerUserId: sellerId,
      state: "due_diligence", amountCents: 380000, currency: "USD", authorization: {}, idempotencyKey: key("reverse-order-transaction"),
    }).returning({ id: sggExchangeTransactions.id, transactionId: sggExchangeTransactions.transactionId });
    await db.insert(sggExchangeDueDiligence).values({
      diligenceId: key("reverse-order-diligence"), transactionDbId: reverseOrderTransaction!.id, listingDbId: listingRow!.id,
      buyerUserId: buyerId, sellerUserId: sellerId, status: "completed", completedAt: new Date(),
    });
    const reverseBuyerAuth = await request(app).post(`/api/exchange/transactions/${reverseOrderTransaction!.transactionId}/authorize`).set(await as(buyerId)).send({ approved: true, scope: "sandbox_transaction", evidence: { reverseOrderBuyer: true } });
    expect(reverseBuyerAuth.status).toBe(200);
    expect(reverseBuyerAuth.body.transaction.state).toBe("due_diligence");
    const reverseSellerAuth = await request(app).post(`/api/exchange/transactions/${reverseOrderTransaction!.transactionId}/authorize`).set(await as(sellerId)).send({ approved: true, scope: "sandbox_transaction", evidence: { reverseOrderSeller: true } });
    expect(reverseSellerAuth.status).toBe(200);
    expect(reverseSellerAuth.body.bothApproved).toBe(true);
    expect(reverseSellerAuth.body.transaction.state).toBe("settlement_pending");

    const begin = await request(app).post(`/api/exchange/transactions/${transactionId}/advance`).set(await as(buyerId)).send({ action: "begin_due_diligence" });
    expect(begin.status).toBe(200);
    const completedDiligence = await request(app).post(`/api/exchange/due-diligence/${diligenceId}/complete`).set(await as(buyerId)).send({
      findings: [{ area: "financials", result: "internal ledger evidence reviewed" }],
      riskRegister: [{ risk: "external verification still required", severity: "medium" }],
      postAcquisitionStrategy: { first30Days: ["verify external accounts", "maintain operations", "stabilize technical debt"] },
    });
    expect(completedDiligence.status).toBe(200);
    expect(completedDiligence.body.diligence.status).toBe("completed");
    const completeDd = await request(app).post(`/api/exchange/transactions/${transactionId}/advance`).set(await as(buyerId)).send({ action: "complete_due_diligence" });
    expect(completeDd.body.transaction.state).toBe("settlement_pending");
    const prematureFinalize = await request(app).post(`/api/exchange/transactions/${transactionId}/advance`).set(await as(sellerId)).send({ action: "finalize_sandbox_transfer", finalTransferAuthorization: true, simulationOnly: true, evidence: { sandboxTransferComplete: true } });
    expect(prematureFinalize.status).toBe(409);
    expect(prematureFinalize.body.error).toMatch(/linked secure transfer workflow is required/i);

    const initiatedTransfer = await request(app).post("/api/transfers").set(await as(sellerId)).send({ transactionId, idempotencyKey: key("linked-secure-transfer") });
    expect(initiatedTransfer.status).toBe(201);
    const secureTransferId = initiatedTransfer.body.transfer.transferId as string;
    const earlyFinalize = await request(app).post(`/api/exchange/transactions/${transactionId}/advance`).set(await as(sellerId)).send({ action: "finalize_sandbox_transfer", finalTransferAuthorization: true, simulationOnly: true, evidence: { sandboxTransferComplete: true } });
    expect(earlyFinalize.status).toBe(409);
    expect(earlyFinalize.body.error).toMatch(/buyer_acceptance/i);
    const cancelledWithActiveTransfer = await request(app).post(`/api/exchange/transactions/${transactionId}/advance`).set(await as(sellerId)).send({ action: "cancel" });
    expect(cancelledWithActiveTransfer.status).toBe(409);
    expect(cancelledWithActiveTransfer.body.error).toMatch(/secure transfer must be recovered or resolved/i);

    await progressLinkedSecureTransferThroughAcceptance(secureTransferId, accepted.body.transaction.amountCents);
    const directCompleteWithoutFinalAuthorization = await request(app).post(`/api/transfers/${secureTransferId}/complete`).set(await as(buyerId)).send({});
    expect(directCompleteWithoutFinalAuthorization.status).toBe(403);
    expect(directCompleteWithoutFinalAuthorization.body.error).toMatch(/final transfer authorization/i);
    const finalize = await request(app).post(`/api/exchange/transactions/${transactionId}/advance`).set(await as(sellerId)).send({ action: "finalize_sandbox_transfer", finalTransferAuthorization: true, simulationOnly: true, evidence: { sandboxTransferComplete: true } });
    expect(finalize.status).toBe(200);
    expect(finalize.body.governedTransferLifecycle).toBe(true);
    expect(finalize.body.transaction.state).toBe("completed");
    expect(finalize.body.transaction.transferEvidence.secureTransferId).toBe(secureTransferId);
    expect(finalize.body.transaction.transferEvidence.realMoneySettlementExecuted).toBe(false);
    expect(finalize.body.transaction.transferEvidence.externalOwnershipMutationExecuted).toBe(false);
    expect(finalize.body.secureTransfer.state).toBe("completed");
    const sold = await request(app).get(`/api/exchange/listings/${primaryListingId}`).set(await as(sellerId));
    expect(sold.body.listing.status).toBe("sold");
  }, 120_000);

  it("supports private listings, auctions, moderation, versioning and filtered access", async () => {
    const created = await request(app).post("/api/exchange/listings").set(await as(sellerId)).send({
      businessId: firstBusinessId,
      listingType: "website",
      title: "Private auction website business",
      summary: "Confidential auction validation listing",
      visibility: "private",
      privateAccessKey: "buyer-only-Phase40",
      auctionEnabled: true,
      auctionStartCents: 100000,
      auctionReserveCents: 150000,
      auctionEndsAt: new Date(Date.now() + 86400000).toISOString(),
      idempotencyKey: key("private-auction"),
    });
    expect(created.status).toBe(201);
    const listingId = created.body.listing.listingId as string;
    expect(created.body.listing.currentVersion).toBe(1);
    const draftUpdate = await request(app).post(`/api/exchange/listings/${listingId}/update`).set(await as(sellerId)).send({
      summary: "Confidential auction validation listing with edited draft terms",
      fixedPriceCents: 175000,
      metadata: { draftRevisionValidated: true },
    });
    expect(draftUpdate.status).toBe(200);
    expect(draftUpdate.body.listing.currentVersion).toBe(2);
    expect(draftUpdate.body.listing.moderationStatus).toBe("pending");
    expect((await request(app).post(`/api/exchange/listings/${listingId}/validate`).set(await as(sellerId)).send({})).status).toBe(200);
    expect((await request(app).post(`/api/exchange/listings/${listingId}/authorize`).set(await as(sellerId)).send({ approved: true, terms: { privateSale: true } })).status).toBe(200);
    expect((await request(app).post(`/api/exchange/listings/${listingId}/publish`).set(await as(sellerId)).send({})).status).toBe(200);

    const denied = await request(app).get(`/api/exchange/listings/${listingId}`).set(await as(buyerId));
    expect(denied.status).toBe(404);
    const allowed = await request(app).get(`/api/exchange/listings/${listingId}?privateAccessKey=buyer-only-Phase40`).set(await as(buyerId));
    expect(allowed.status).toBe(200);
    expect(allowed.body.listing.privateAccessKeyHash).toBeNull();

    const hiddenSearch = await request(app).get("/api/exchange/listings?query=Private%20auction").set(await as(buyerId));
    expect(hiddenSearch.body.results.some((row: any) => row.listing.listingId === listingId)).toBe(false);
    const keyedSearch = await request(app).get("/api/exchange/listings?query=Private%20auction&privateAccessKey=buyer-only-Phase40").set(await as(buyerId));
    expect(keyedSearch.body.results.some((row: any) => row.listing.listingId === listingId)).toBe(true);

    const moderated = await request(app).post(`/api/exchange/listings/${listingId}/moderate`).set(await as(adminId)).send({ decision: "approved", reason: "manual admin validation passed" });
    expect(moderated.status).toBe(200);
    expect(moderated.body.listing.moderationStatus).toBe("approved");
    const versions = await db.select().from(sggExchangeListingVersions).where(eq(sggExchangeListingVersions.listingDbId, created.body.listing.id));
    expect(versions.length).toBeGreaterThanOrEqual(6);

    const lowBid = await request(app).post("/api/exchange/offers").set(await as(buyerId)).send({ listingId, privateAccessKey: "buyer-only-Phase40", amountCents: 99999, idempotencyKey: key("low-bid") });
    expect(lowBid.status).toBe(409);
    const bid = await request(app).post("/api/exchange/offers").set(await as(buyerId)).send({ listingId, privateAccessKey: "buyer-only-Phase40", amountCents: 100000, idempotencyKey: key("valid-bid") });
    expect(bid.status).toBe(201);
    expect(bid.body.offer.amountCents).toBe(100000);

    const [postSaleBusiness] = await db.insert(businessesTable).values({ ownerId: sellerId, name: "Phase40 post-sale portfolio business", businessType: "saas", revenueModel: "sandbox" }).returning({ id: businessesTable.id });
    await db.insert(economyLedgerEntries).values({ entryId: key("post-sale-revenue"), userId: sellerId, businessId: postSaleBusiness!.id, category: "receipt", amountCents: 60000, cashImpactCents: 60000, currency: "USD", occurredAt: new Date(), idempotencyKey: key("post-sale-ledger"), metadata: { sandboxEvidence: true } });
    const empire = await request(app).post("/api/exchange/listings").set(await as(sellerId)).send({
      listingType: "entire_empire",
      title: "Entire sandbox empire transfer evaluation",
      summary: "Portfolio-level listing spanning every owned sandbox business",
      fixedPriceCents: 800000,
      idempotencyKey: key("empire-listing"),
    });
    expect(empire.status).toBe(201);
    expect(empire.body.listing.metadata.includedBusinessIds).toEqual(expect.arrayContaining([firstBusinessId, postSaleBusiness!.id]));
    expect(empire.body.listing.metadata.portfolioOwnershipVerified).toBe(true);
    const empireValidation = await request(app).post(`/api/exchange/listings/${empire.body.listing.listingId}/validate`).set(await as(sellerId)).send({});
    expect(empireValidation.status).toBe(200);
    expect(empireValidation.body.listing.metadata.portfolioEvidence.methodology).toBe("sum_of_independent_evidence_weighted_business_ranges");
    expect(empireValidation.body.listing.metadata.portfolioEvidence.businesses.length).toBe(2);
    expect(empireValidation.body.listing.metadata.portfolioEvidence.aggregateMidCents).toBeGreaterThan(0);
  }, 120_000);

  it("supports professional-service packages, proposals, OMEGA sandbox fulfillment, revisions, acceptance, reviews and disputes", async () => {
    const serviceListing = await request(app).post("/api/exchange/listings").set(await as(sellerId)).send({
      listingType: "professional_service",
      title: "Automation implementation service",
      summary: "Sandbox professional service listing",
      fixedPriceCents: 150000,
      idempotencyKey: key("service-listing"),
    });
    expect(serviceListing.status).toBe(201);
    const serviceListingId = serviceListing.body.listing.listingId as string;
    expect((await request(app).post(`/api/exchange/listings/${serviceListingId}/authorize`).set(await as(sellerId)).send({ approved: true, terms: { serviceSale: true } })).status).toBe(200);
    expect((await request(app).post(`/api/exchange/listings/${serviceListingId}/publish`).set(await as(sellerId)).send({})).status).toBe(200);

    const pkg = await request(app).post("/api/exchange/services/packages").set(await as(sellerId)).send({
      listingId: serviceListingId,
      name: "Automation implementation package",
      description: "Implement a bounded sandbox automation plan using approved engineering execution.",
      category: "automation",
      pricing: { fixedCents: 120000, currency: "USD" },
      buyerRequirements: ["authorized sandbox scope", "business objective"],
      deliveryDays: 5,
      revisionsIncluded: 1,
      idempotencyKey: key("service-package"),
    });
    expect(pkg.status).toBe(201);
    const marketing = await request(app).post(`/api/exchange/services/packages/${pkg.body.package.packageId}/market`).set(await as(sellerId)).send({
      businessId: firstBusinessId,
      objective: "Generate qualified sandbox buyer inquiries for the automation implementation package",
      idempotencyKey: key("service-marketing"),
    });
    expect(marketing.status).toBe(200);
    expect(marketing.body.campaign.channelType).toBe("organic");
    expect(marketing.body.campaign.metadata.noPaidSpendAuthorized).toBe(true);
    expect(marketing.body.package.metadata.marketing.length).toBe(1);

    const proposal = await request(app).post("/api/exchange/services/proposals").set(await as(buyerId)).send({
      packageId: pkg.body.package.packageId,
      businessId: undefined,
      requirements: { objective: "Document an implementation plan", constraints: "sandbox only" },
      amountCents: 120000,
      terms: { milestones: [{ title: "Implementation evidence", amountCents: 120000 }] },
      idempotencyKey: key("service-proposal"),
    });
    expect(proposal.status).toBe(201);
    const accepted = await request(app).post(`/api/exchange/services/proposals/${proposal.body.proposal.proposalId}/accept`).set(await as(sellerId)).send({ approved: true, idempotencyKey: key("service-agreement") });
    expect(accepted.status).toBe(201);
    const acceptedReplay = await request(app).post(`/api/exchange/services/proposals/${proposal.body.proposal.proposalId}/accept`).set(await as(sellerId)).send({ approved: true, idempotencyKey: key("service-agreement") });
    expect(acceptedReplay.status).toBe(200);
    expect(acceptedReplay.body.duplicate).toBe(true);
    expect(acceptedReplay.body.milestones.length).toBe(1);
    const agreementId = accepted.body.agreement.agreementId as string;
    const milestoneId = accepted.body.milestones[0].milestoneId as string;

    const fulfillment = await request(app).post(`/api/exchange/services/agreements/${agreementId}/fulfill`).set(await as(sellerId)).send({ instructions: "Produce bounded sandbox implementation evidence for the buyer.", idempotencyKey: key("service-fulfillment") });
    expect(fulfillment.status).toBe(200);
    const omegaTaskId = fulfillment.body.omegaTask.taskId as string;
    const executed = await executeOmegaRuntimeTask({ omegaTaskId });
    expect(executed.status).toBe("completed");

    const delivered = await request(app).post(`/api/exchange/services/agreements/${agreementId}/milestones/${milestoneId}/deliver`).set(await as(sellerId)).send({
      deliverables: [{ type: "omega_execution_evidence", omegaTaskId, status: executed.status, sandboxOnly: true }],
      progress: { percentComplete: 100, evidenceReviewed: true },
    });
    expect(delivered.status).toBe(200);
    expect(delivered.body.milestone.status).toBe("delivered");
    const revision = await request(app).post(`/api/exchange/services/agreements/${agreementId}/milestones/${milestoneId}/review`).set(await as(buyerId)).send({ action: "request_revision", reason: "Add clearer validation evidence" });
    expect(revision.status).toBe(200);
    expect(revision.body.milestone.status).toBe("revision_requested");
    const redelivered = await request(app).post(`/api/exchange/services/agreements/${agreementId}/milestones/${milestoneId}/deliver`).set(await as(sellerId)).send({
      deliverables: [{ type: "omega_execution_evidence", omegaTaskId, status: executed.status, validation: "bounded review approved", sandboxOnly: true }],
      progress: { percentComplete: 100, revisionAddressed: true },
    });
    expect(redelivered.status).toBe(200);
    const acceptedMilestone = await request(app).post(`/api/exchange/services/agreements/${agreementId}/milestones/${milestoneId}/review`).set(await as(buyerId)).send({ action: "accept", note: "Sandbox fulfillment accepted" });
    expect(acceptedMilestone.status).toBe(200);
    expect(acceptedMilestone.body.agreementCompleted).toBe(true);
    const review = await request(app).post(`/api/exchange/services/agreements/${agreementId}/review`).set(await as(buyerId)).send({ rating: 5, comment: "Sandbox service fulfilled", reputationTags: ["responsive", "evidence-backed"] });
    expect(review.status).toBe(201);
    expect(review.body.review.rating).toBe(5);

    const disputeProposal = await request(app).post("/api/exchange/services/proposals").set(await as(buyerId)).send({ packageId: pkg.body.package.packageId, requirements: { objective: "Separate dispute validation" }, amountCents: 10000, terms: {}, idempotencyKey: key("dispute-proposal") });
    const disputeAgreement = await request(app).post(`/api/exchange/services/proposals/${disputeProposal.body.proposal.proposalId}/accept`).set(await as(sellerId)).send({ approved: true, idempotencyKey: key("dispute-agreement") });
    const disputed = await request(app).post(`/api/exchange/services/agreements/${disputeAgreement.body.agreement.agreementId}/control`).set(await as(buyerId)).send({ action: "dispute", reason: "Scope clarification required" });
    expect(disputed.status).toBe(200);
    expect(disputed.body.agreement.status).toBe("disputed");
    const resolvedDispute = await request(app).post(`/api/exchange/services/agreements/${disputeAgreement.body.agreement.agreementId}/resolve-dispute`).set(await as(adminId)).send({ outcome: "cancel", favoredParty: "buyer", rationale: "Sandbox mediation confirms scope was not yet authorized" });
    expect(resolvedDispute.status).toBe(200);
    expect(resolvedDispute.body.agreement.status).toBe("cancelled");
    expect(resolvedDispute.body.resolution.paymentMutationExecuted).toBe(false);

    const cancelProposal = await request(app).post("/api/exchange/services/proposals").set(await as(buyerId)).send({ packageId: pkg.body.package.packageId, requirements: { objective: "Separate cancellation validation" }, amountCents: 10000, terms: {}, idempotencyKey: key("cancel-proposal") });
    const cancelAgreement = await request(app).post(`/api/exchange/services/proposals/${cancelProposal.body.proposal.proposalId}/accept`).set(await as(sellerId)).send({ approved: true, idempotencyKey: key("cancel-agreement") });
    const cancelled = await request(app).post(`/api/exchange/services/agreements/${cancelAgreement.body.agreement.agreementId}/control`).set(await as(sellerId)).send({ action: "cancel", reason: "Mutual sandbox cancellation" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.agreement.status).toBe("cancelled");
  }, 120_000);

  it("preserves the legacy blueprint marketplace, rejects secret-bearing payloads and keeps monetization configurable without billing execution", async () => {
    const blueprints = await request(app).get("/api/blueprints");
    expect(blueprints.status).toBe(200);

    const secretAttempt = await request(app).post("/api/exchange/listings").set(await as(sellerId)).send({
      listingType: "professional_service",
      title: "Invalid secret listing",
      summary: "Should fail",
      fixedPriceCents: 1000,
      sellerClaims: { apiKey: "should-not-be-persisted" },
      idempotencyKey: key("secret-listing"),
    });
    expect(secretAttempt.status).toBe(400);

    const nonAdminConfig = await request(app).post("/api/exchange/monetization/configure").set(await as(sellerId)).send({ businessCommissionBps: 250 });
    expect(nonAdminConfig.status).toBe(403);
    const adminConfig = await request(app).post("/api/exchange/monetization/configure").set(await as(adminId)).send({
      businessCommissionBps: 250,
      serviceCommissionBps: 1500,
      featuredListingFeeCents: 4900,
      valuationReportFeeCents: 9900,
      premiumSubscriptionFeeCents: 19900,
      migrationServiceFeeCents: 250000,
      enterpriseAcquisitionServiceFeeCents: 1000000,
      configurable: { enterpriseCustomQuotes: true },
    });
    expect(adminConfig.status).toBe(200);
    expect(adminConfig.body.note).toMatch(/no charge/i);
    const partialConfig = await request(app).post("/api/exchange/monetization/configure").set(await as(adminId)).send({ featuredListingFeeCents: 5900 });
    expect(partialConfig.status).toBe(200);
    expect(partialConfig.body.settings.businessCommissionBps).toBe(250);
    expect(partialConfig.body.settings.featuredListingFeeCents).toBe(5900);
    const quote = await request(app).post("/api/exchange/monetization/quote").set(await as(buyerId)).send({ businessAmountCents: 400000, serviceAmountCents: 120000 });
    expect(quote.status).toBe(200);
    expect(quote.body.businessCommissionCents).toBe(10000);
    expect(quote.body.serviceCommissionCents).toBe(18000);
    expect(quote.body.billingExecuted).toBe(false);
    expect(quote.body.finalCommercialPricingHardcoded).toBe(false);

    const events = await request(app).get("/api/exchange/events").set(await as(sellerId));
    expect(events.status).toBe(200);
    expect(events.body.events.length).toBeGreaterThan(0);
  }, 120_000);
});
