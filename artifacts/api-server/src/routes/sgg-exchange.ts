import { Router, type IRouter } from "express";
import { z } from "zod";
import { isAdminRole, requireAuthActive } from "../lib/auth";
import { decide } from "../lib/ash-control/policy";
import { serialize } from "../lib/serialize";
import { omegaServiceError } from "../lib/omega-workforce";
import {
  acceptServiceProposal,
  acquisitionIntelligence,
  advanceExchangeTransaction,
  authorizeExchangeListing,
  authorizeExchangeTransaction,
  cancelOrDisputeServiceAgreement,
  completeExchangeDueDiligence,
  configureMonetization,
  counterExchangeOffer,
  createExchangeListing,
  createExchangeOffer,
  createServicePackage,
  deliverServiceMilestone,
  executeAshBrokerCommand,
  fulfillServiceAgreement,
  generateBusinessPassport,
  getExchangeListing,
  getMonetizationSettings,
  grantExchangeDueDiligence,
  listExchangeEvents,
  listExchangeWatchlist,
  marketServicePackage,
  moderateExchangeListing,
  prepareBusinessSale,
  prepareBusinessValuation,
  publishExchangeListing,
  quoteExchangeMonetization,
  requestExchangeDueDiligence,
  respondExchangeOffer,
  resolveServiceDispute,
  reviewServiceAgreement,
  reviewServiceMilestone,
  searchExchangeListings,
  setExchangeWatchlist,
  sggExchangeMetadata,
  submitServiceProposal,
  updateExchangeListingDraft,
  validateExchangeListing,
  verifyExchangeOwnership,
  ensureExchangeProfile,
} from "../lib/sgg-exchange";

const router: IRouter = Router();
const jsonObject = z.record(z.string(), z.unknown());
const bodySchema = jsonObject;

async function handle(req: any, res: any, fn: (userId: number) => Promise<unknown>, mutate = false, authenticatedUserId?: number): Promise<void> {
  const userId = authenticatedUserId ?? await requireAuthActive(req, res);
  if (userId === null) return;
  if (mutate) {
    const control = await decide({ userId, businessId: null, kind: "build", interactive: true, clientTool: true });
    if (control.decision !== "allow") {
      res.status(403).json({ error: "ASH Control does not allow this", reason: control.reason });
      return;
    }
  }
  try {
    const value = await fn(userId) as Record<string, unknown>;
    const statusCode = Number.isInteger(value?.statusCode) ? Number(value.statusCode) : 200;
    const body = { ...(value ?? {}) };
    delete body.statusCode;
    res.status(statusCode).json(serialize(body));
  } catch (error) {
    const service = omegaServiceError(error);
    if (service) res.status(service.status).json({ error: service.error });
    else {
      console.error("SGG Exchange route error", error);
      res.status(500).json({ error: "Internal server error" });
    }
  }
}

async function mutation(req: any, res: any, fn: (userId: number, input: Record<string, unknown>) => Promise<unknown>): Promise<void> {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
    return;
  }
  await handle(req, res, (userId) => fn(userId, parsed.data), true, authUserId);
}

function numericQueryInput(query: Record<string, unknown>) {
  const input = { ...query };
  for (const key of ["maxPriceCents", "minPriceCents", "limit"]) {
    if (typeof input[key] === "string" && input[key]) input[key] = Number(input[key]);
  }
  if (input.verifiedRevenue === "true") input.verifiedRevenue = true;
  return input;
}

function adminOnly(req: any, res: any): boolean {
  const caller = (req as any).activeAuthCaller as { role?: string } | undefined;
  if (!isAdminRole(caller?.role ?? "")) {
    res.status(403).json({ error: "Administrator access required" });
    return false;
  }
  return true;
}

router.get("/exchange/metadata", async (req, res): Promise<void> => {
  await handle(req, res, async () => sggExchangeMetadata());
});

router.post("/exchange/profiles", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await ensureExchangeProfile(userId, { role: String(input.role ?? ""), displayName: typeof input.displayName === "string" ? input.displayName : undefined, metadata: input.metadata });
    return { ...result, statusCode: 201 };
  });
});

router.post("/exchange/ownership/verify", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => verifyExchangeOwnership(userId, { businessId: Number(input.businessId), evidence: input.evidence }));
});

router.post("/exchange/passports", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => ({ ...(await generateBusinessPassport(userId, { businessId: Number(input.businessId), sellerClaims: input.sellerClaims, estimates: input.estimates, projections: input.projections, simulations: input.simulations, metadata: input.metadata })), statusCode: 201 }));
});

router.post("/exchange/valuations", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => ({ ...(await prepareBusinessValuation(userId, { businessId: Number(input.businessId), passportId: typeof input.passportId === "string" ? input.passportId : undefined, listingId: typeof input.listingId === "string" ? input.listingId : undefined, comparables: input.comparables, assumptions: input.assumptions })), statusCode: 201 }));
});

router.post("/exchange/listings", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await createExchangeListing(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.get("/exchange/listings", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => searchExchangeListings(userId, numericQueryInput(req.query as Record<string, unknown>)));
});

router.get("/exchange/listings/:listingId", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => getExchangeListing(userId, req.params.listingId, typeof req.query.privateAccessKey === "string" ? req.query.privateAccessKey : undefined));
});

router.post("/exchange/listings/:listingId/update", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => updateExchangeListingDraft(userId, req.params.listingId, input));
});

router.post("/exchange/listings/:listingId/validate", async (req, res): Promise<void> => {
  await mutation(req, res, (userId) => validateExchangeListing(userId, req.params.listingId));
});

router.post("/exchange/listings/:listingId/authorize", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => authorizeExchangeListing(userId, req.params.listingId, input));
});

router.post("/exchange/listings/:listingId/publish", async (req, res): Promise<void> => {
  await mutation(req, res, (userId) => publishExchangeListing(userId, req.params.listingId));
});

router.post("/exchange/listings/:listingId/moderate", async (req, res): Promise<void> => {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null || !adminOnly(req, res)) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Invalid moderation input" }); return; }
  await handle(req, res, (userId) => moderateExchangeListing(userId, req.params.listingId, parsed.data, true), true, authUserId);
});

router.post("/exchange/listings/:listingId/watch", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => setExchangeWatchlist(userId, req.params.listingId, input));
});

router.get("/exchange/watchlist", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => listExchangeWatchlist(userId));
});

router.post("/exchange/offers", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await createExchangeOffer(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/exchange/offers/:offerId/counter", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await counterExchangeOffer(userId, req.params.offerId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/exchange/offers/:offerId/respond", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => respondExchangeOffer(userId, req.params.offerId, input));
});

router.post("/exchange/transactions/:transactionId/authorize", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => authorizeExchangeTransaction(userId, req.params.transactionId, input));
});

router.post("/exchange/transactions/:transactionId/advance", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => advanceExchangeTransaction(userId, req.params.transactionId, input));
});

router.post("/exchange/due-diligence", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await requestExchangeDueDiligence(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/exchange/due-diligence/:diligenceId/grant", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => grantExchangeDueDiligence(userId, req.params.diligenceId, input));
});

router.post("/exchange/due-diligence/:diligenceId/complete", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => completeExchangeDueDiligence(userId, req.params.diligenceId, input));
});

router.post("/exchange/broker/sell-business", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => prepareBusinessSale(userId, input));
});

router.post("/exchange/broker/command", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => executeAshBrokerCommand(userId, input));
});

router.post("/exchange/acquisition/search", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => acquisitionIntelligence(userId, input));
});

router.post("/exchange/services/packages", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await createServicePackage(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/exchange/services/packages/:packageId/market", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => marketServicePackage(userId, req.params.packageId, input));
});

router.post("/exchange/services/proposals", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await submitServiceProposal(userId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/exchange/services/proposals/:proposalId/accept", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await acceptServiceProposal(userId, req.params.proposalId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.post("/exchange/services/agreements/:agreementId/fulfill", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => fulfillServiceAgreement(userId, req.params.agreementId, input));
});

router.post("/exchange/services/agreements/:agreementId/milestones/:milestoneId/deliver", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => deliverServiceMilestone(userId, req.params.agreementId, req.params.milestoneId, input));
});

router.post("/exchange/services/agreements/:agreementId/milestones/:milestoneId/review", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => reviewServiceMilestone(userId, req.params.agreementId, req.params.milestoneId, input));
});

router.post("/exchange/services/agreements/:agreementId/control", async (req, res): Promise<void> => {
  await mutation(req, res, (userId, input) => cancelOrDisputeServiceAgreement(userId, req.params.agreementId, input));
});

router.post("/exchange/services/agreements/:agreementId/resolve-dispute", async (req, res): Promise<void> => {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null || !adminOnly(req, res)) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Invalid dispute resolution input" }); return; }
  await handle(req, res, (userId) => resolveServiceDispute(userId, req.params.agreementId, parsed.data, true), true, authUserId);
});

router.post("/exchange/services/agreements/:agreementId/review", async (req, res): Promise<void> => {
  await mutation(req, res, async (userId, input) => {
    const result = await reviewServiceAgreement(userId, req.params.agreementId, input);
    return { ...result, statusCode: result.duplicate ? 200 : 201 };
  });
});

router.get("/exchange/monetization", async (req, res): Promise<void> => {
  await handle(req, res, async () => getMonetizationSettings());
});

router.post("/exchange/monetization/configure", async (req, res): Promise<void> => {
  const authUserId = await requireAuthActive(req, res);
  if (authUserId === null || !adminOnly(req, res)) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: "Invalid monetization input" }); return; }
  await handle(req, res, (userId) => configureMonetization(userId, parsed.data), true, authUserId);
});

router.post("/exchange/monetization/quote", async (req, res): Promise<void> => {
  await mutation(req, res, async (_userId, input) => quoteExchangeMonetization(input));
});

router.get("/exchange/events", async (req, res): Promise<void> => {
  await handle(req, res, (userId) => listExchangeEvents(userId, req.query as Record<string, unknown>));
});

export default router;
