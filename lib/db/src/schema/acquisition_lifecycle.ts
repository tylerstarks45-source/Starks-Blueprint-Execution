import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { abTestsTable } from "./ab_tests";
import { pendingApprovalsTable } from "./pending_approvals";
import { scheduledPostsTable } from "./scheduled_posts";

// Phase 9 acquisition lifecycle: business-scoped paid/organic campaign
// orchestration with exact-cent bounded spend, receipts, media/creative readiness,
// scheduling, attribution, conversion events and owner-authorized optimization.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const acquisitionCampaigns = pgTable("acquisition_campaigns", {
  id: serial("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  channelType: text("channel_type").notNull(),
  objective: text("objective").notNull(),
  status: text("status").notNull().default("draft"),
  idempotencyKey: text("idempotency_key").notNull(),
  currency: text("currency").notNull(),
  budgetCapCents: integer("budget_cap_cents"),
  testBudgetCents: integer("test_budget_cents"),
  spentCents: integer("spent_cents").notNull().default(0),
  provider: text("provider").notNull().default("typed_sandbox"),
  providerCampaignRef: text("provider_campaign_ref"),
  abTestDbId: integer("ab_test_db_id").references(() => abTestsTable.id, { onDelete: "set null" }),
  attribution: jsonb("attribution").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }),
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("acquisition_campaigns_business_idx").on(t.businessId),
  index("acquisition_campaigns_status_idx").on(t.status),
  uniqueIndex("acquisition_campaigns_id_uidx").on(t.campaignId),
  uniqueIndex("acquisition_campaigns_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const acquisitionMediaJobs = pgTable("acquisition_media_jobs", {
  id: serial("id").primaryKey(),
  mediaJobId: text("media_job_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").references(() => acquisitionCampaigns.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  mediaType: text("media_type").notNull(),
  prompt: text("prompt").notNull(),
  status: text("status").notNull().default("queued"),
  provider: text("provider").notNull().default("typed_sandbox"),
  result: jsonb("result").notNull().default({}),
  error: text("error"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("acquisition_media_jobs_campaign_idx").on(t.campaignDbId),
  uniqueIndex("acquisition_media_jobs_id_uidx").on(t.mediaJobId),
  uniqueIndex("acquisition_media_jobs_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const acquisitionCreatives = pgTable("acquisition_creatives", {
  id: serial("id").primaryKey(),
  creativeId: text("creative_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").notNull().references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
  mediaJobDbId: integer("media_job_db_id").references(() => acquisitionMediaJobs.id, { onDelete: "set null" }),
  variantKey: text("variant_key").notNull(),
  name: text("name").notNull(),
  content: text("content").notNull(),
  assetUrl: text("asset_url"),
  status: text("status").notNull().default("ready"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("acquisition_creatives_campaign_idx").on(t.campaignDbId),
  uniqueIndex("acquisition_creatives_id_uidx").on(t.creativeId),
  uniqueIndex("acquisition_creatives_variant_uidx").on(t.campaignDbId, t.variantKey),
]);

export const acquisitionBudgetAuthorizations = pgTable("acquisition_budget_authorizations", {
  id: serial("id").primaryKey(),
  authorizationId: text("authorization_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").notNull().references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
  idempotencyKey: text("idempotency_key").notNull(),
  scope: text("scope").notNull().default("test"),
  maxAmountCents: integer("max_amount_cents").notNull(),
  consumedCents: integer("consumed_cents").notNull().default(0),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("active"),
  ownerNote: text("owner_note"),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("acquisition_budget_auth_campaign_idx").on(t.campaignDbId),
  uniqueIndex("acquisition_budget_auth_id_uidx").on(t.authorizationId),
  uniqueIndex("acquisition_budget_auth_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const acquisitionReceipts = pgTable("acquisition_receipts", {
  id: serial("id").primaryKey(),
  receiptId: text("receipt_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").notNull().references(() => acquisitionCampaigns.id, { onDelete: "set null" }),
  authorizationDbId: integer("authorization_db_id").references(() => acquisitionBudgetAuthorizations.id, { onDelete: "set null" }),
  receiptKey: text("receipt_key").notNull(),
  receiptType: text("receipt_type").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  providerReference: text("provider_reference").notNull(),
  status: text("status").notNull().default("settled"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("acquisition_receipts_campaign_idx").on(t.campaignDbId),
  uniqueIndex("acquisition_receipts_id_uidx").on(t.receiptId),
  uniqueIndex("acquisition_receipts_key_uidx").on(t.businessId, t.receiptKey),
  uniqueIndex("acquisition_receipts_provider_uidx").on(t.businessId, t.providerReference),
]);

export const acquisitionPosts = pgTable("acquisition_posts", {
  id: serial("id").primaryKey(),
  postId: text("post_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").notNull().references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
  creativeDbId: integer("creative_db_id").references(() => acquisitionCreatives.id, { onDelete: "set null" }),
  scheduledPostDbId: integer("scheduled_post_db_id").references(() => scheduledPostsTable.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  platform: text("platform").notNull(),
  content: text("content").notNull(),
  status: text("status").notNull().default("scheduled"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  platformPostId: text("platform_post_id"),
  publishedUrl: text("published_url"),
  error: text("error"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("acquisition_posts_campaign_idx").on(t.campaignDbId),
  index("acquisition_posts_status_idx").on(t.status),
  uniqueIndex("acquisition_posts_id_uidx").on(t.postId),
  uniqueIndex("acquisition_posts_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const acquisitionEvents = pgTable("acquisition_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").notNull().references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
  creativeDbId: integer("creative_db_id").references(() => acquisitionCreatives.id, { onDelete: "set null" }),
  postDbId: integer("post_db_id").references(() => acquisitionPosts.id, { onDelete: "set null" }),
  eventKey: text("event_key").notNull(),
  eventType: text("event_type").notNull(),
  quantity: integer("quantity").notNull().default(1),
  valueCents: integer("value_cents"),
  currency: text("currency"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  attribution: jsonb("attribution").notNull().default({}),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("acquisition_events_campaign_idx").on(t.campaignDbId),
  index("acquisition_events_type_idx").on(t.eventType),
  uniqueIndex("acquisition_events_key_uidx").on(t.businessId, t.eventKey),
]);

export const acquisitionActions = pgTable("acquisition_actions", {
  id: serial("id").primaryKey(),
  actionId: text("action_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  campaignDbId: integer("campaign_db_id").notNull().references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
  abTestDbId: integer("ab_test_db_id").references(() => abTestsTable.id, { onDelete: "set null" }),
  approvalDbId: integer("approval_db_id").references(() => pendingApprovalsTable.id, { onDelete: "set null" }),
  actionType: text("action_type").notNull(),
  status: text("status").notNull().default("proposed"),
  evidence: jsonb("evidence").notNull().default({}),
  executedAt: timestamp("executed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("acquisition_actions_campaign_idx").on(t.campaignDbId),
  uniqueIndex("acquisition_actions_id_uidx").on(t.actionId),
  uniqueIndex("acquisition_actions_approval_uidx").on(t.approvalDbId),
]);
