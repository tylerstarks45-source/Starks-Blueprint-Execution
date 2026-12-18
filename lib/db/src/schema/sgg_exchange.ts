import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

// Phase 40 SGG Exchange. Additive marketplace state for whole businesses,
// portfolios, empires, transferable digital assets and professional services.
// The legacy blueprint marketplace and commerce license/delivery tables remain
// canonical for their existing product categories.

export const SGG_EXCHANGE_LISTING_TYPES = [
  "ecommerce",
  "dropshipping",
  "saas",
  "ai_saas",
  "ai_product",
  "affiliate_business",
  "subscription_business",
  "digital_product",
  "agency",
  "website",
  "software",
  "automation_business",
  "digital_brand",
  "transferable_intellectual_property",
  "revenue_stream",
  "business_portfolio",
  "entire_empire",
  "professional_service",
] as const;

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const sggExchangeProfiles = pgTable("sgg_exchange_profiles", {
  id: serial("id").primaryKey(),
  profileId: text("profile_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  displayName: text("display_name").notNull(),
  status: text("status").notNull().default("active"),
  verificationStatus: text("verification_status").notNull().default("platform_verified"),
  ownershipProofCount: integer("ownership_proof_count").notNull().default(0),
  reputationScore: integer("reputation_score").notNull().default(0),
  completedSalesCount: integer("completed_sales_count").notNull().default(0),
  completedServicesCount: integer("completed_services_count").notNull().default(0),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_profiles_id_uidx").on(t.profileId),
  uniqueIndex("sgg_exchange_profiles_user_role_uidx").on(t.userId, t.role),
  index("sgg_exchange_profiles_user_idx").on(t.userId),
]);

export const sggExchangeListings = pgTable("sgg_exchange_listings", {
  id: serial("id").primaryKey(),
  listingId: text("listing_id").notNull(),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerProfileDbId: integer("seller_profile_db_id").references(() => sggExchangeProfiles.id, { onDelete: "set null" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  listingType: text("listing_type").notNull(),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  status: text("status").notNull().default("draft"),
  visibility: text("visibility").notNull().default("public"),
  fixedPriceCents: integer("fixed_price_cents"),
  currency: text("currency").notNull().default("USD"),
  auctionEnabled: boolean("auction_enabled").notNull().default(false),
  auctionStartCents: integer("auction_start_cents"),
  auctionReserveCents: integer("auction_reserve_cents"),
  auctionEndsAt: timestamp("auction_ends_at", { withTimezone: true }),
  currentVersion: integer("current_version").notNull().default(1),
  ownershipVerificationStatus: text("ownership_verification_status").notNull().default("unverified"),
  authorizationStatus: text("authorization_status").notNull().default("none"),
  moderationStatus: text("moderation_status").notNull().default("not_submitted"),
  moderationReason: text("moderation_reason"),
  sellerClaims: jsonb("seller_claims").notNull().default({}),
  terms: jsonb("terms").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  privateAccessKeyHash: text("private_access_key_hash"),
  idempotencyKey: text("idempotency_key").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_listings_id_uidx").on(t.listingId),
  uniqueIndex("sgg_exchange_listings_idem_uidx").on(t.sellerUserId, t.idempotencyKey),
  index("sgg_exchange_listings_status_idx").on(t.status, t.visibility),
  index("sgg_exchange_listings_type_idx").on(t.listingType),
  index("sgg_exchange_listings_seller_idx").on(t.sellerUserId),
  index("sgg_exchange_listings_business_idx").on(t.businessId),
]);

export const sggExchangeListingVersions = pgTable("sgg_exchange_listing_versions", {
  id: serial("id").primaryKey(),
  listingDbId: integer("listing_db_id").notNull().references(() => sggExchangeListings.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  snapshot: jsonb("snapshot").notNull().default({}),
  changeReason: text("change_reason"),
  createdByUserId: integer("created_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_listing_versions_uidx").on(t.listingDbId, t.version),
  index("sgg_exchange_listing_versions_listing_idx").on(t.listingDbId),
]);

export const sggExchangeOwnershipVerifications = pgTable("sgg_exchange_ownership_verifications", {
  id: serial("id").primaryKey(),
  verificationId: text("verification_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  listingDbId: integer("listing_db_id").references(() => sggExchangeListings.id, { onDelete: "set null" }),
  method: text("method").notNull(),
  status: text("status").notNull(),
  evidence: jsonb("evidence").notNull().default({}),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_ownership_id_uidx").on(t.verificationId),
  uniqueIndex("sgg_exchange_ownership_business_method_uidx").on(t.userId, t.businessId, t.method),
  index("sgg_exchange_ownership_business_idx").on(t.businessId),
]);

export const sggExchangePassports = pgTable("sgg_exchange_passports", {
  id: serial("id").primaryKey(),
  passportId: text("passport_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  evidenceHash: text("evidence_hash").notNull(),
  identity: jsonb("identity").notNull().default({}),
  ownership: jsonb("ownership").notNull().default({}),
  history: jsonb("history").notNull().default({}),
  architecture: jsonb("architecture").notNull().default({}),
  infrastructure: jsonb("infrastructure").notNull().default({}),
  assets: jsonb("assets").notNull().default({}),
  intellectualProperty: jsonb("intellectual_property").notNull().default({}),
  integrations: jsonb("integrations").notNull().default({}),
  automation: jsonb("automation").notNull().default({}),
  financials: jsonb("financials").notNull().default({}),
  customers: jsonb("customers").notNull().default({}),
  performance: jsonb("performance").notNull().default({}),
  security: jsonb("security").notNull().default({}),
  maintenance: jsonb("maintenance").notNull().default({}),
  technicalDebt: jsonb("technical_debt").notNull().default({}),
  valuation: jsonb("valuation").notNull().default({}),
  transferEligibility: jsonb("transfer_eligibility").notNull().default({}),
  sellerClaims: jsonb("seller_claims").notNull().default({}),
  estimates: jsonb("estimates").notNull().default({}),
  projections: jsonb("projections").notNull().default({}),
  simulations: jsonb("simulations").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_passports_id_uidx").on(t.passportId),
  uniqueIndex("sgg_exchange_passports_business_version_uidx").on(t.businessId, t.version),
  index("sgg_exchange_passports_business_idx").on(t.businessId),
]);

export const sggExchangeValuations = pgTable("sgg_exchange_valuations", {
  id: serial("id").primaryKey(),
  valuationId: text("valuation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  listingDbId: integer("listing_db_id").references(() => sggExchangeListings.id, { onDelete: "set null" }),
  passportDbId: integer("passport_db_id").references(() => sggExchangePassports.id, { onDelete: "set null" }),
  inputHash: text("input_hash").notNull(),
  methodology: text("methodology").notNull(),
  factors: jsonb("factors").notNull().default({}),
  lowCents: integer("low_cents").notNull(),
  midCents: integer("mid_cents").notNull(),
  highCents: integer("high_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  confidence: integer("confidence").notNull(),
  assumptions: jsonb("assumptions").notNull().default([]),
  evidence: jsonb("evidence").notNull().default({}),
  disclaimer: text("disclaimer").notNull(),
  status: text("status").notNull().default("current"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_valuations_id_uidx").on(t.valuationId),
  uniqueIndex("sgg_exchange_valuations_input_uidx").on(t.businessId, t.inputHash),
  index("sgg_exchange_valuations_business_idx").on(t.businessId),
]);

export const sggExchangeWatchlists = pgTable("sgg_exchange_watchlists", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  listingDbId: integer("listing_db_id").notNull().references(() => sggExchangeListings.id, { onDelete: "cascade" }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_watchlist_uidx").on(t.userId, t.listingDbId),
  index("sgg_exchange_watchlist_user_idx").on(t.userId),
]);

export const sggExchangeNegotiations = pgTable("sgg_exchange_negotiations", {
  id: serial("id").primaryKey(),
  negotiationId: text("negotiation_id").notNull(),
  listingDbId: integer("listing_db_id").notNull().references(() => sggExchangeListings.id, { onDelete: "cascade" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("open"),
  confidentiality: jsonb("confidentiality").notNull().default({}),
  currentOfferDbId: integer("current_offer_db_id"),
  agreedAmountCents: integer("agreed_amount_cents"),
  currency: text("currency").notNull().default("USD"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_negotiations_id_uidx").on(t.negotiationId),
  uniqueIndex("sgg_exchange_negotiations_listing_buyer_uidx").on(t.listingDbId, t.buyerUserId),
  index("sgg_exchange_negotiations_participants_idx").on(t.buyerUserId, t.sellerUserId),
]);

export const sggExchangeOffers = pgTable("sgg_exchange_offers", {
  id: serial("id").primaryKey(),
  offerId: text("offer_id").notNull(),
  listingDbId: integer("listing_db_id").notNull().references(() => sggExchangeListings.id, { onDelete: "cascade" }),
  negotiationDbId: integer("negotiation_db_id").references(() => sggExchangeNegotiations.id, { onDelete: "cascade" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  offeredByUserId: integer("offered_by_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  parentOfferDbId: integer("parent_offer_db_id"),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("open"),
  round: integer("round").notNull().default(1),
  terms: jsonb("terms").notNull().default({}),
  message: text("message"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_offers_id_uidx").on(t.offerId),
  uniqueIndex("sgg_exchange_offers_idem_uidx").on(t.offeredByUserId, t.idempotencyKey),
  index("sgg_exchange_offers_listing_idx").on(t.listingDbId),
  index("sgg_exchange_offers_negotiation_idx").on(t.negotiationDbId),
]);

export const sggExchangeTransactions = pgTable("sgg_exchange_transactions", {
  id: serial("id").primaryKey(),
  transactionId: text("transaction_id").notNull(),
  listingDbId: integer("listing_db_id").notNull().references(() => sggExchangeListings.id, { onDelete: "cascade" }),
  negotiationDbId: integer("negotiation_db_id").references(() => sggExchangeNegotiations.id, { onDelete: "set null" }),
  offerDbId: integer("offer_db_id").references(() => sggExchangeOffers.id, { onDelete: "set null" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  state: text("state").notNull().default("authorization_required"),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  sandbox: boolean("sandbox").notNull().default(true),
  authorization: jsonb("authorization").notNull().default({}),
  transferEvidence: jsonb("transfer_evidence").notNull().default({}),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_transactions_id_uidx").on(t.transactionId),
  uniqueIndex("sgg_exchange_transactions_idem_uidx").on(t.buyerUserId, t.idempotencyKey),
  index("sgg_exchange_transactions_listing_idx").on(t.listingDbId),
]);

export const sggExchangeDueDiligence = pgTable("sgg_exchange_due_diligence", {
  id: serial("id").primaryKey(),
  diligenceId: text("diligence_id").notNull(),
  transactionDbId: integer("transaction_db_id").references(() => sggExchangeTransactions.id, { onDelete: "set null" }),
  listingDbId: integer("listing_db_id").notNull().references(() => sggExchangeListings.id, { onDelete: "cascade" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("requested"),
  accessScope: jsonb("access_scope").notNull().default({}),
  confidentialData: jsonb("confidential_data").notNull().default({}),
  findings: jsonb("findings").notNull().default([]),
  riskRegister: jsonb("risk_register").notNull().default([]),
  postAcquisitionStrategy: jsonb("post_acquisition_strategy").notNull().default({}),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_due_diligence_id_uidx").on(t.diligenceId),
  index("sgg_exchange_due_diligence_listing_idx").on(t.listingDbId),
  index("sgg_exchange_due_diligence_participants_idx").on(t.buyerUserId, t.sellerUserId),
]);

export const sggExchangeServicePackages = pgTable("sgg_exchange_service_packages", {
  id: serial("id").primaryKey(),
  packageId: text("package_id").notNull(),
  listingDbId: integer("listing_db_id").references(() => sggExchangeListings.id, { onDelete: "set null" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  pricing: jsonb("pricing").notNull().default({}),
  buyerRequirements: jsonb("buyer_requirements").notNull().default([]),
  deliveryDays: integer("delivery_days").notNull().default(7),
  revisionsIncluded: integer("revisions_included").notNull().default(1),
  status: text("status").notNull().default("active"),
  metadata: jsonb("metadata").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_service_packages_id_uidx").on(t.packageId),
  uniqueIndex("sgg_exchange_service_packages_idem_uidx").on(t.sellerUserId, t.idempotencyKey),
  index("sgg_exchange_service_packages_seller_idx").on(t.sellerUserId),
]);

export const sggExchangeServiceProposals = pgTable("sgg_exchange_service_proposals", {
  id: serial("id").primaryKey(),
  proposalId: text("proposal_id").notNull(),
  packageDbId: integer("package_db_id").notNull().references(() => sggExchangeServicePackages.id, { onDelete: "cascade" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  requirements: jsonb("requirements").notNull().default({}),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("submitted"),
  terms: jsonb("terms").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_service_proposals_id_uidx").on(t.proposalId),
  uniqueIndex("sgg_exchange_service_proposals_idem_uidx").on(t.buyerUserId, t.idempotencyKey),
  index("sgg_exchange_service_proposals_package_idx").on(t.packageDbId),
]);

export const sggExchangeServiceAgreements = pgTable("sgg_exchange_service_agreements", {
  id: serial("id").primaryKey(),
  agreementId: text("agreement_id").notNull(),
  proposalDbId: integer("proposal_db_id").references(() => sggExchangeServiceProposals.id, { onDelete: "set null" }),
  packageDbId: integer("package_db_id").notNull().references(() => sggExchangeServicePackages.id, { onDelete: "cascade" }),
  listingDbId: integer("listing_db_id").references(() => sggExchangeListings.id, { onDelete: "set null" }),
  buyerUserId: integer("buyer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sellerUserId: integer("seller_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  status: text("status").notNull().default("authorized"),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  authorization: jsonb("authorization").notNull().default({}),
  sandbox: boolean("sandbox").notNull().default(true),
  startedAt: timestamp("started_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  disputeReason: text("dispute_reason"),
  metadata: jsonb("metadata").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_service_agreements_id_uidx").on(t.agreementId),
  uniqueIndex("sgg_exchange_service_agreements_proposal_uidx").on(t.proposalDbId),
  uniqueIndex("sgg_exchange_service_agreements_idem_uidx").on(t.buyerUserId, t.idempotencyKey),
  index("sgg_exchange_service_agreements_participants_idx").on(t.buyerUserId, t.sellerUserId),
]);

export const sggExchangeServiceMilestones = pgTable("sgg_exchange_service_milestones", {
  id: serial("id").primaryKey(),
  milestoneId: text("milestone_id").notNull(),
  agreementDbId: integer("agreement_db_id").notNull().references(() => sggExchangeServiceAgreements.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  title: text("title").notNull(),
  status: text("status").notNull().default("pending"),
  amountCents: integer("amount_cents").notNull().default(0),
  deliverables: jsonb("deliverables").notNull().default([]),
  progress: jsonb("progress").notNull().default({}),
  revisions: jsonb("revisions").notNull().default([]),
  acceptance: jsonb("acceptance").notNull().default({}),
  dueAt: timestamp("due_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_service_milestones_id_uidx").on(t.milestoneId),
  uniqueIndex("sgg_exchange_service_milestones_sequence_uidx").on(t.agreementDbId, t.sequence),
]);

export const sggExchangeServiceReviews = pgTable("sgg_exchange_service_reviews", {
  id: serial("id").primaryKey(),
  reviewId: text("review_id").notNull(),
  agreementDbId: integer("agreement_db_id").notNull().references(() => sggExchangeServiceAgreements.id, { onDelete: "cascade" }),
  reviewerUserId: integer("reviewer_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  revieweeUserId: integer("reviewee_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  rating: integer("rating").notNull(),
  comment: text("comment"),
  reputationTags: jsonb("reputation_tags").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sgg_exchange_service_reviews_id_uidx").on(t.reviewId),
  uniqueIndex("sgg_exchange_service_reviews_agreement_reviewer_uidx").on(t.agreementDbId, t.reviewerUserId),
]);

export const sggExchangeMonetizationSettings = pgTable("sgg_exchange_monetization_settings", {
  id: serial("id").primaryKey(),
  scopeKey: text("scope_key").notNull(),
  businessCommissionBps: integer("business_commission_bps"),
  serviceCommissionBps: integer("service_commission_bps"),
  featuredListingFeeCents: integer("featured_listing_fee_cents"),
  valuationReportFeeCents: integer("valuation_report_fee_cents"),
  premiumSubscriptionFeeCents: integer("premium_subscription_fee_cents"),
  migrationServiceFeeCents: integer("migration_service_fee_cents"),
  enterpriseAcquisitionServiceFeeCents: integer("enterprise_acquisition_service_fee_cents"),
  currency: text("currency").notNull().default("USD"),
  configurable: jsonb("configurable").notNull().default({}),
  updatedByUserId: integer("updated_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  ...timestamps,
}, (t) => [
  uniqueIndex("sgg_exchange_monetization_scope_uidx").on(t.scopeKey),
]);

export const sggExchangeEvents = pgTable("sgg_exchange_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  listingDbId: integer("listing_db_id"),
  transactionDbId: integer("transaction_db_id"),
  agreementDbId: integer("agreement_db_id"),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("sgg_exchange_events_type_idx").on(t.eventType),
  index("sgg_exchange_events_listing_idx").on(t.listingDbId),
]);

export type SggExchangeProfile = typeof sggExchangeProfiles.$inferSelect;
export type SggExchangeListing = typeof sggExchangeListings.$inferSelect;
export type SggExchangePassport = typeof sggExchangePassports.$inferSelect;
export type SggExchangeValuation = typeof sggExchangeValuations.$inferSelect;
