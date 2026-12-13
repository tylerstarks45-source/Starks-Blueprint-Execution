import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app";
import {
  db,
  businessesTable,
  economyEvents,
  economyGrowthExperiments,
  economyLedgerEntries,
  economyMeasureEvents,
  economyReconciliations,
  economyReservations,
  economyWallets,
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

async function makeBusiness(userId: number, name: string) {
  const [business] = await db.insert(businessesTable).values({ ownerId: userId, name, businessType: "other", origin: "imported" }).returning();
  return business!;
}

async function postEntry(userId: number, input: Record<string, unknown>) {
  return request(app).post("/api/economy/ledger-entries").set(await as(userId)).send(input);
}

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `p12_owner_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `p12_other_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  ownerId = users[0]!.id;
  otherId = users[1]!.id;
}, 120_000);

afterAll(async () => {
  const userIds = [ownerId, otherId];
  await db.delete(economyEvents).where(inArray(economyEvents.userId, userIds));
  await db.delete(economyGrowthExperiments).where(inArray(economyGrowthExperiments.userId, userIds));
  await db.delete(economyReconciliations).where(inArray(economyReconciliations.userId, userIds));
  await db.delete(economyMeasureEvents).where(inArray(economyMeasureEvents.userId, userIds));
  await db.delete(economyReservations).where(inArray(economyReservations.userId, userIds));
  await db.delete(economyLedgerEntries).where(inArray(economyLedgerEntries.userId, userIds));
  await db.delete(economyWallets).where(inArray(economyWallets.userId, userIds));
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

describe("Phase 12 economy lifecycle", () => {
  it("reconciles exact-cent receipts, fees, liabilities and cash while reservations are concurrent, replayable and reversible", async () => {
    const business = await makeBusiness(ownerId, "Economy Co");
    const createdWallet = await request(app).post("/api/economy/wallets").set(await as(ownerId)).send({
      businessId: business.id,
      name: "Operating treasury",
      currency: "USD",
      idempotencyKey: "wallet-main",
    });
    expect(createdWallet.status).toBe(201);
    expect(createdWallet.body.wallet.cashCents).toBe(0);
    expect(createdWallet.body.wallet.metadata.simulationOnly).toBe(true);
    const wallet = createdWallet.body.wallet;

    const duplicateWallet = await request(app).post("/api/economy/wallets").set(await as(ownerId)).send({
      businessId: business.id,
      name: "Operating treasury",
      currency: "USD",
      idempotencyKey: "wallet-main",
    });
    expect(duplicateWallet.status).toBe(200);
    expect(duplicateWallet.body.duplicate).toBe(true);
    expect((await request(app).post("/api/economy/wallets").set(await as(ownerId)).send({
      businessId: business.id,
      name: "Different treasury",
      currency: "USD",
      idempotencyKey: "wallet-main",
    })).status).toBe(409);

    const attribution = { campaignId: "camp-a", channel: "paid" };
    const receipt = await postEntry(ownerId, {
      businessId: business.id,
      walletId: wallet.walletId,
      category: "receipt",
      amountCents: 10_000,
      cashImpactCents: 10_000,
      currency: "USD",
      attribution,
      idempotencyKey: "entry-receipt",
    });
    expect(receipt.status).toBe(201);
    expect((await postEntry(ownerId, {
      businessId: business.id,
      walletId: wallet.walletId,
      category: "receipt",
      amountCents: 10_000,
      cashImpactCents: 10_000,
      currency: "USD",
      attribution,
      idempotencyKey: "entry-receipt",
    })).status).toBe(200);
    expect((await postEntry(ownerId, {
      businessId: business.id,
      walletId: wallet.walletId,
      category: "receipt",
      amountCents: 9_999,
      cashImpactCents: 9_999,
      currency: "USD",
      attribution,
      idempotencyKey: "entry-receipt",
    })).status).toBe(409);
    expect((await postEntry(ownerId, {
      businessId: business.id,
      walletId: wallet.walletId,
      category: "receipt",
      amountCents: 1_000,
      cashImpactCents: -1_000,
      currency: "USD",
      attribution,
      idempotencyKey: "entry-invalid-sign",
    })).status).toBe(400);
    expect((await postEntry(ownerId, {
      businessId: business.id,
      walletId: wallet.walletId,
      category: "refund",
      amountCents: 500,
      cashImpactCents: 500,
      currency: "USD",
      attribution,
      idempotencyKey: "entry-invalid-refund-sign",
    })).status).toBe(400);

    for (const entry of [
      ["entry-fee", "fee", 500, -500, 0],
      ["entry-ads", "acquisition_spend", 2_000, -2_000, 0],
      ["entry-ai", "ai_cost", 300, -300, 0],
      ["entry-infra", "infrastructure_cost", 400, -400, 0],
      ["entry-sustainability", "sustainability_cost", 200, -200, 0],
      ["entry-liability", "liability", 1_200, 0, 1_200],
    ] as const) {
      const result = await postEntry(ownerId, {
        businessId: business.id,
        walletId: wallet.walletId,
        category: entry[1],
        amountCents: entry[2],
        cashImpactCents: entry[3],
        liabilityImpactCents: entry[4],
        currency: "USD",
        attribution,
        idempotencyKey: entry[0],
      });
      expect(result.status).toBe(201);
    }

    const concurrent = await Promise.all([
      request(app).post("/api/economy/reservations").set(await as(ownerId)).send({ walletId: wallet.walletId, amountCents: 4_000, purpose: "first concurrent allocation", idempotencyKey: "reserve-concurrent-a" }),
      request(app).post("/api/economy/reservations").set(await as(ownerId)).send({ walletId: wallet.walletId, amountCents: 4_000, purpose: "second concurrent allocation", idempotencyKey: "reserve-concurrent-b" }),
    ]);
    expect(concurrent.map((row) => row.status).sort()).toEqual([201, 409]);
    const won = concurrent.find((row) => row.status === 201)!;
    expect(won.body.reservation.status).toBe("held");
    expect(won.body.simulationOnly).toBe(true);
    expect(won.body.liveTransferDispatched).toBe(false);
    const reservation = won.body.reservation;

    expect((await request(app).post("/api/economy/reservations").set(await as(ownerId)).send({
      walletId: wallet.walletId,
      amountCents: 3_000,
      purpose: "exceeds remaining available cash",
      idempotencyKey: "reserve-insufficient",
    })).status).toBe(409);

    const duplicateReservation = await request(app).post("/api/economy/reservations").set(await as(ownerId)).send({
      walletId: wallet.walletId,
      amountCents: reservation.amountCents,
      purpose: reservation.purpose,
      idempotencyKey: reservation.purpose.includes("first") ? "reserve-concurrent-a" : "reserve-concurrent-b",
    });
    expect(duplicateReservation.status).toBe(200);
    expect(duplicateReservation.body.duplicate).toBe(true);

    const settled = await request(app).post(`/api/economy/reservations/${reservation.reservationId}/settle`).set(await as(ownerId)).send({
      note: "Allocate the bounded test treasury amount.",
      idempotencyKey: "settle-main",
    });
    expect(settled.status).toBe(200);
    expect(settled.body.reservation.status).toBe("settled");
    expect(settled.body.simulationOnly).toBe(true);
    const duplicateSettle = await request(app).post(`/api/economy/reservations/${reservation.reservationId}/settle`).set(await as(ownerId)).send({
      note: "Allocate the bounded test treasury amount.",
      idempotencyKey: "settle-main",
    });
    expect(duplicateSettle.status).toBe(200);
    expect(duplicateSettle.body.duplicate).toBe(true);
    expect(duplicateSettle.body.entry.entryId).toBe(settled.body.entry.entryId);
    expect((await request(app).post(`/api/economy/reservations/${reservation.reservationId}/settle`).set(await as(ownerId)).send({
      note: "Different settlement note.",
      idempotencyKey: "settle-main",
    })).status).toBe(409);

    const reversed = await request(app).post(`/api/economy/reservations/${reservation.reservationId}/reverse`).set(await as(ownerId)).send({
      note: "The simulated allocation was reversed after reconciliation evidence.",
      idempotencyKey: "reverse-main",
    });
    expect(reversed.status).toBe(200);
    expect(reversed.body.reservation.status).toBe("reversed");
    const duplicateReverse = await request(app).post(`/api/economy/reservations/${reservation.reservationId}/reverse`).set(await as(ownerId)).send({
      note: "The simulated allocation was reversed after reconciliation evidence.",
      idempotencyKey: "reverse-main",
    });
    expect(duplicateReverse.status).toBe(200);
    expect(duplicateReverse.body.duplicate).toBe(true);
    expect(duplicateReverse.body.entry.entryId).toBe(reversed.body.entry.entryId);

    const releasable = await request(app).post("/api/economy/reservations").set(await as(ownerId)).send({
      walletId: wallet.walletId,
      amountCents: 1_000,
      purpose: "temporary hold to release",
      idempotencyKey: "reserve-release",
    });
    expect(releasable.status).toBe(201);
    const released = await request(app).post(`/api/economy/reservations/${releasable.body.reservation.reservationId}/release`).set(await as(ownerId)).send({
      note: "Release the unused hold.",
      idempotencyKey: "release-main",
    });
    expect(released.status).toBe(200);
    expect(released.body.reservation.status).toBe("released");
    expect((await request(app).post(`/api/economy/reservations/${releasable.body.reservation.reservationId}/release`).set(await as(ownerId)).send({
      note: "Release the unused hold.",
      idempotencyKey: "release-main",
    })).status).toBe(200);

    const reconciled = await request(app).post("/api/economy/reconcile").set(await as(ownerId)).send({
      businessId: business.id,
      currency: "USD",
      idempotencyKey: "reconcile-main",
    });
    expect(reconciled.status).toBe(201);
    expect(reconciled.body.reconciliation.status).toBe("pass");
    expect(reconciled.body.reconciliation.summary.currencies.USD).toMatchObject({
      receiptCents: 10_000,
      feeCents: 500,
      liabilityCents: 1_200,
      cashCents: 6_600,
      liabilitiesOutstandingCents: 1_200,
    });
    expect(reconciled.body.reconciliation.walletSummaries[0]).toMatchObject({
      cashCents: 6_600,
      expectedCashCents: 6_600,
      liabilityCents: 1_200,
      expectedLiabilitiesCents: 1_200,
      status: "pass",
    });
    const duplicateReconcile = await request(app).post("/api/economy/reconcile").set(await as(ownerId)).send({
      businessId: business.id,
      currency: "USD",
      idempotencyKey: "reconcile-main",
    });
    expect(duplicateReconcile.status).toBe(200);
    expect(duplicateReconcile.body.duplicate).toBe(true);
    expect((await request(app).post("/api/economy/reconcile").set(await as(ownerId)).send({
      businessId: business.id,
      currency: "EUR",
      idempotencyKey: "reconcile-main",
    })).status).toBe(409);

    expect((await request(app).post("/api/economy/reservations").set(await as(otherId)).send({
      walletId: wallet.walletId,
      amountCents: 100,
      purpose: "cross tenant theft attempt",
      idempotencyKey: "reserve-cross-tenant",
    })).status).toBe(404);
  }, 120_000);

  it("computes attributed profitability, portfolio comparison, cost intelligence and risk-limited simulated growth allocation", async () => {
    const business = await makeBusiness(ownerId, "Growth Co");
    const comparisonBusiness = await makeBusiness(ownerId, "Comparison Co");
    const walletResult = await request(app).post("/api/economy/wallets").set(await as(ownerId)).send({
      businessId: business.id,
      name: "Growth treasury",
      currency: "USD",
      idempotencyKey: "growth-wallet",
    });
    expect(walletResult.status).toBe(201);
    const wallet = walletResult.body.wallet;
    const experiment = await request(app).post("/api/economy/growth-experiments").set(await as(ownerId)).send({
      businessId: business.id,
      name: "Scale the profitable paid campaign",
      hypothesis: "A bounded reinvestment can scale the campaign while preserving positive unit economics.",
      currency: "USD",
      riskMaxCents: 2_000,
      reinvestmentPercent: 30,
      idempotencyKey: "growth-experiment-main",
    });
    expect(experiment.status).toBe(201);
    expect((await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/evaluate`).set(await as(ownerId)).send({
      evidence: { revenueCents: 999_999 },
      idempotencyKey: "growth-evaluate-without-measured-evidence",
    })).status).toBe(409);
    const attribution = { campaignId: "camp-growth", channel: "paid", growthExperimentId: experiment.body.experiment.experimentId };

    for (const entry of [
      ["growth-receipt", "receipt", 10_000, 10_000, 0],
      ["growth-ads", "acquisition_spend", 2_000, -2_000, 0],
      ["growth-fee", "fee", 500, -500, 0],
      ["growth-sustainability", "sustainability_cost", 200, -200, 0],
    ] as const) {
      expect((await postEntry(ownerId, {
        businessId: business.id,
        walletId: wallet.walletId,
        category: entry[1],
        amountCents: entry[2],
        cashImpactCents: entry[3],
        liabilityImpactCents: entry[4],
        currency: "USD",
        attribution,
        idempotencyKey: entry[0],
      })).status).toBe(201);
    }
    expect((await postEntry(ownerId, {
      businessId: business.id,
      walletId: wallet.walletId,
      category: "fee",
      amountCents: 9_000,
      cashImpactCents: -9_000,
      currency: "USD",
      attribution,
      idempotencyKey: "growth-overdraw-attempt",
    })).status).toBe(409);

    for (const event of [
      ["clicks", "click", 100],
      ["conversions", "conversion", 10],
      ["customers", "customer_acquired", 5],
      ["retained", "customer_retained", 3],
    ] as const) {
      expect((await request(app).post("/api/economy/measure-events").set(await as(ownerId)).send({
        businessId: business.id,
        eventType: event[1],
        quantity: event[2],
        currency: "USD",
        attribution,
        idempotencyKey: `measure-${event[0]}`,
      })).status).toBe(201);
    }
    expect((await request(app).post("/api/economy/measure-events").set(await as(ownerId)).send({
      businessId: business.id,
      eventType: "click",
      quantity: 100,
      currency: "USD",
      attribution,
      idempotencyKey: "measure-clicks",
    })).status).toBe(200);
    expect((await request(app).post("/api/economy/measure-events").set(await as(ownerId)).send({
      businessId: business.id,
      eventType: "click",
      quantity: 99,
      currency: "USD",
      attribution,
      idempotencyKey: "measure-clicks",
    })).status).toBe(409);
    expect((await request(app).post("/api/economy/measure-events").set(await as(ownerId)).send({
      businessId: business.id,
      eventType: "click",
      quantity: 7,
      currency: "EUR",
      attribution,
      idempotencyKey: "measure-clicks-eur",
    })).status).toBe(201);

    for (const entry of [
      ["comparison-receipt", "receipt", 5_000, 5_000],
      ["comparison-ads", "acquisition_spend", 1_000, -1_000],
    ] as const) {
      expect((await postEntry(ownerId, {
        businessId: comparisonBusiness.id,
        category: entry[1],
        amountCents: entry[2],
        cashImpactCents: entry[3],
        currency: "USD",
        attribution: { campaignId: "camp-comparison", channel: "paid" },
        idempotencyKey: entry[0],
      })).status).toBe(201);
    }

    const profitability = await request(app).get(`/api/economy/businesses/${business.id}/profitability?currency=USD`).set(await as(ownerId));
    expect(profitability.status).toBe(200);
    expect(profitability.body.metrics).toMatchObject({
      netRevenueCents: 10_000,
      acquisitionSpendCents: 2_000,
      costCents: 2_700,
      netProfitCents: 7_300,
      clicks: 100,
      conversions: 10,
      newCustomers: 5,
      retainedCustomers: 3,
      cacCents: 400,
      conversionRatePercent: 10,
      retentionRatePercent: 60,
      profitMarginPercent: 73,
    });
    expect(profitability.body.metrics.attribution[0]).toMatchObject({ key: "campaign:camp-growth", netProfitCents: 7_300, cacCents: 400 });
    expect((await request(app).get(`/api/economy/businesses/${business.id}/profitability`).set(await as(otherId))).status).toBe(403);

    const portfolio = await request(app).get("/api/economy/portfolio?currency=USD").set(await as(ownerId));
    expect(portfolio.status).toBe(200);
    const growthRow = portfolio.body.businesses.find((row: any) => row.businessId === business.id);
    const comparisonRow = portfolio.body.businesses.find((row: any) => row.businessId === comparisonBusiness.id);
    expect(growthRow.netProfitCents).toBe(7_300);
    expect(comparisonRow.netProfitCents).toBe(4_000);
    expect(growthRow.profitabilityRank).toBeLessThan(comparisonRow.profitabilityRank);

    expect((await postEntry(ownerId, {
      businessId: comparisonBusiness.id,
      category: "refund",
      amountCents: 500,
      cashImpactCents: -500,
      currency: "USD",
      attribution: { campaignId: "camp-comparison", channel: "paid" },
      idempotencyKey: "comparison-refund",
    })).status).toBe(201);
    const comparisonProfitability = await request(app).get(`/api/economy/businesses/${comparisonBusiness.id}/profitability?currency=USD`).set(await as(ownerId));
    expect(comparisonProfitability.status).toBe(200);
    expect(comparisonProfitability.body.metrics).toMatchObject({
      netRevenueCents: 4_500,
      cashCents: 3_500,
      netProfitCents: 3_500,
    });

    const sustainability = await request(app).get(`/api/economy/businesses/${business.id}/cost-sustainability?currency=USD`).set(await as(ownerId));
    expect(sustainability.status).toBe(200);
    expect(sustainability.body.intelligence.costBreakdown).toMatchObject({
      acquisitionSpendCents: 2_000,
      sustainabilityCostCents: 200,
      totalCostCents: 2_700,
    });
    expect(sustainability.body.intelligence.costPerConversionCents).toBe(270);
    expect(sustainability.body.intelligence.recommendations[0]).toContain("No immediate cost");
    expect((await postEntry(ownerId, {
      businessId: comparisonBusiness.id,
      category: "expense",
      amountCents: 6_000,
      cashImpactCents: -6_000,
      currency: "USD",
      attribution: { campaignId: "camp-comparison", channel: "paid" },
      idempotencyKey: "comparison-heavy-expense",
    })).status).toBe(201);
    const costWarning = await request(app).get(`/api/economy/businesses/${comparisonBusiness.id}/cost-sustainability?currency=USD`).set(await as(ownerId));
    expect(costWarning.status).toBe(200);
    expect(costWarning.body.intelligence.recommendations.join(" ")).toContain("Costs exceed attributed net revenue");

    const evaluated = await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/evaluate`).set(await as(ownerId)).send({
      idempotencyKey: "growth-evaluate-main",
    });
    expect(evaluated.status).toBe(200);
    expect(evaluated.body.evaluation.verdict).toBe("pass");
    expect(evaluated.body.evaluation.derived.profitCents).toBe(7_300);
    expect(evaluated.body.evaluation.evidenceSource).toBe("recorded_economy_evidence");
    expect(evaluated.body.evaluation.measuredEntryCount).toBe(4);
    expect(evaluated.body.evaluation.measuredEventCount).toBe(4);
    expect(evaluated.body.evaluation.comparison).toMatchObject({
      riskMaxCents: 2_000,
      evidenceBackedAllocationCents: 2_190,
      selectedAllocationCents: 2_000,
      allocationLimitedBy: "risk_cap",
    });
    const duplicateEvaluation = await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/evaluate`).set(await as(ownerId)).send({
      idempotencyKey: "growth-evaluate-main",
    });
    expect(duplicateEvaluation.status).toBe(200);
    expect(duplicateEvaluation.body.duplicate).toBe(true);
    expect((await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/evaluate`).set(await as(ownerId)).send({
      evidence: { revenueCents: 12_001 },
      idempotencyKey: "growth-evaluate-main",
    })).status).toBe(409);

    expect((await request(app).post("/api/economy/measure-events").set(await as(ownerId)).send({
      businessId: business.id,
      eventType: "click",
      quantity: 1,
      currency: "USD",
      attribution,
      idempotencyKey: "measure-stale-click",
    })).status).toBe(201);
    expect((await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/allocate`).set(await as(ownerId)).send({
      walletId: wallet.walletId,
      idempotencyKey: "growth-allocate-stale",
    })).status).toBe(409);
    const refreshedEvaluation = await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/evaluate`).set(await as(ownerId)).send({
      idempotencyKey: "growth-evaluate-refreshed",
    });
    expect(refreshedEvaluation.status).toBe(200);
    expect(refreshedEvaluation.body.evaluation.measuredEventCount).toBe(5);

    expect((await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/allocate`).set(await as(ownerId)).send({
      walletId: wallet.walletId,
      dispatchLive: true,
      idempotencyKey: "growth-live-transfer-attempt",
    })).status).toBe(422);

    const allocated = await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/allocate`).set(await as(ownerId)).send({
      walletId: wallet.walletId,
      idempotencyKey: "growth-allocate-main",
    });
    expect(allocated.status).toBe(200);
    expect(allocated.body.experiment.status).toBe("allocated");
    expect(allocated.body.reservation.amountCents).toBe(2_000);
    expect(allocated.body.simulationOnly).toBe(true);
    expect(allocated.body.liveTransferDispatched).toBe(false);
    expect(allocated.body.allocationEvidence.allocationLimitedBy).toBe("risk_cap");
    const duplicateAllocation = await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/allocate`).set(await as(ownerId)).send({
      walletId: wallet.walletId,
      idempotencyKey: "growth-allocate-main",
    });
    expect(duplicateAllocation.status).toBe(200);
    expect(duplicateAllocation.body.duplicate).toBe(true);
    expect(duplicateAllocation.body.allocationEvidence.allocationLimitedBy).toBe("risk_cap");
    expect((await request(app).post(`/api/economy/growth-experiments/${experiment.body.experiment.experimentId}/allocate`).set(await as(ownerId)).send({
      walletId: wallet.walletId,
      idempotencyKey: "growth-allocate-other",
    })).status).toBe(409);

    const overview = await request(app).get(`/api/economy/businesses/${business.id}/overview?currency=USD`).set(await as(ownerId));
    expect(overview.status).toBe(200);
    expect(overview.body.wallets[0]).toMatchObject({ cashCents: 7_300, reservedCents: 2_000, availableCents: 5_300 });
    expect(overview.body.liveTransferDispatched).toBe(false);
  }, 120_000);
});
