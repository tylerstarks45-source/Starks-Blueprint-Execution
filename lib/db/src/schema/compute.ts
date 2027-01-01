import { sql } from "drizzle-orm";
import { pgTable, serial, text, integer, bigint, timestamp, jsonb, index, uniqueIndex, boolean, check } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { businessWorkspaces } from "./unified_workspace";

export const computeSessionsTable = pgTable("compute_sessions", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  missionId: integer("mission_id"),
  runtimeJobId: text("runtime_job_id"),
  taskKey: text("task_key"),
  profileKey: text("profile_key").notNull(),
  state: text("state").notNull().default("intent_created"),
  controlOwner: text("control_owner").notNull().default("ash"),
  viewportState: text("viewport_state").notNull().default("active"),
  sensitiveAuthProtected: boolean("sensitive_auth_protected").notNull().default(false),
  providerId: text("provider_id"),
  providerComputerId: text("provider_computer_id"),
  providerState: text("provider_state"),
  providerReference: jsonb("provider_reference").notNull().default({}),
  resourceSpec: jsonb("resource_spec").notNull().default({}),
  maximumAuthorizedCostMicros: bigint("maximum_authorized_cost_micros", { mode: "number" }).notNull().default(0),
  shutdownAllowanceMicros: bigint("shutdown_allowance_micros", { mode: "number" }).notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull(),
  idempotencyPayloadHash: text("idempotency_payload_hash"),
  authorizationExpiresAt: timestamp("authorization_expires_at", { withTimezone: true }),
  lastProviderObservedAt: timestamp("last_provider_observed_at", { withTimezone: true }),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  terminatedAt: timestamp("terminated_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("compute_sessions_session_id_uidx").on(t.sessionId),
  uniqueIndex("compute_sessions_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_sessions_user_state_idx").on(t.userId, t.state, t.createdAt),
  index("compute_sessions_business_state_idx").on(t.businessId, t.state, t.createdAt),
  index("compute_sessions_workspace_idx").on(t.workspaceId, t.state),
  index("compute_sessions_task_idx").on(t.userId, t.taskKey, t.state),
  index("compute_sessions_provider_idx").on(t.providerId, t.providerComputerId),
]);

export const computeSessionEventsTable = pgTable("compute_session_events", {
  id: serial("id").primaryKey(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  actor: text("actor").notNull().default("system"),
  message: text("message").notNull().default(""),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("compute_session_events_session_idx").on(t.sessionDbId, t.createdAt),
  index("compute_session_events_type_idx").on(t.eventType, t.createdAt),
]);

export const computeSessionActionsTable = pgTable("compute_session_actions", {
  id: serial("id").primaryKey(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  actionId: text("action_id").notNull(),
  kind: text("kind").notNull(),
  status: text("status").notNull().default("requested"),
  input: jsonb("input").notNull().default({}),
  result: jsonb("result"),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_session_actions_action_uidx").on(t.sessionDbId, t.actionId),
  index("compute_session_actions_session_idx").on(t.sessionDbId, t.createdAt),
  index("compute_session_actions_status_idx").on(t.status, t.createdAt),
]);

export const computeSessionArtifactsTable = pgTable("compute_session_artifacts", {
  id: serial("id").primaryKey(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  artifactId: text("artifact_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  path: text("path").notNull(),
  artifactType: text("artifact_type").notNull().default("file"),
  sha256: text("sha256"),
  sizeBytes: integer("size_bytes"),
  projectAssetId: integer("project_asset_id"),
  preservedOutsideCompute: boolean("preserved_outside_compute").notNull().default(false),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_session_artifacts_artifact_uidx").on(t.artifactId),
  index("compute_session_artifacts_session_idx").on(t.sessionDbId, t.createdAt),
  index("compute_session_artifacts_business_idx").on(t.businessId, t.createdAt),
  index("compute_session_artifacts_workspace_idx").on(t.workspaceId, t.createdAt),
]);

export const computeViewportGrantsTable = pgTable("compute_viewport_grants", {
  id: serial("id").primaryKey(),
  grantId: text("grant_id").notNull(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  mode: text("mode").notNull(),
  status: text("status").notNull().default("active"),
  connectionState: text("connection_state").notNull().default("never_connected"),
  clientInstanceId: text("client_instance_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  streamId: text("stream_id"),
  streamProtocol: text("stream_protocol"),
  streamUrl: text("stream_url"),
  encryptedStreamAuthMaterial: text("encrypted_stream_auth_material"),
  streamExpiresAt: timestamp("stream_expires_at", { withTimezone: true }),
  grantExpiresAt: timestamp("grant_expires_at", { withTimezone: true }).notNull(),
  connectionTicketHash: text("connection_ticket_hash"),
  connectionTicketExpiresAt: timestamp("connection_ticket_expires_at", { withTimezone: true }),
  reconnectCount: integer("reconnect_count").notNull().default(0),
  lastConnectedAt: timestamp("last_connected_at", { withTimezone: true }),
  lastDisconnectedAt: timestamp("last_disconnected_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_viewport_grants_grant_uidx").on(t.grantId),
  uniqueIndex("compute_viewport_grants_idem_uidx").on(t.sessionDbId, t.userId, t.idempotencyKey),
  index("compute_viewport_grants_session_idx").on(t.sessionDbId, t.status, t.createdAt),
  index("compute_viewport_grants_user_idx").on(t.userId, t.status, t.createdAt),
  index("compute_viewport_grants_expiry_idx").on(t.status, t.grantExpiresAt),
]);

export const computeCredentialGrantsTable = pgTable("compute_credential_grants", {
  id: serial("id").primaryKey(),
  grantId: text("grant_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  credentialKey: text("credential_key").notNull(),
  status: text("status").notNull().default("active"),
  idempotencyKey: text("idempotency_key").notNull(),
  useCount: integer("use_count").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_credential_grants_grant_uidx").on(t.grantId),
  uniqueIndex("compute_credential_grants_idem_uidx").on(t.sessionDbId, t.userId, t.idempotencyKey),
  index("compute_credential_grants_user_idx").on(t.userId, t.status, t.createdAt),
  index("compute_credential_grants_session_idx").on(t.sessionDbId, t.status, t.createdAt),
  index("compute_credential_grants_expiry_idx").on(t.status, t.expiresAt),
]);

export const computeViewportEventsTable = pgTable("compute_viewport_events", {
  id: serial("id").primaryKey(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  grantDbId: integer("grant_db_id").references(() => computeViewportGrantsTable.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  actor: text("actor").notNull().default("system"),
  message: text("message").notNull().default(""),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("compute_viewport_events_session_idx").on(t.sessionDbId, t.createdAt),
  index("compute_viewport_events_grant_idx").on(t.grantDbId, t.createdAt),
  index("compute_viewport_events_type_idx").on(t.eventType, t.createdAt),
]);

export const computeViewportRecordingsTable = pgTable("compute_viewport_recordings", {
  id: serial("id").primaryKey(),
  recordingId: text("recording_id").notNull(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  grantDbId: integer("grant_db_id").references(() => computeViewportGrantsTable.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  status: text("status").notNull().default("provider_unsupported"),
  artifactReference: text("artifact_reference"),
  failureReason: text("failure_reason"),
  consentMetadata: jsonb("consent_metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_viewport_recordings_recording_uidx").on(t.recordingId),
  index("compute_viewport_recordings_session_idx").on(t.sessionDbId, t.createdAt),
  index("compute_viewport_recordings_status_idx").on(t.status, t.createdAt),
]);

export const computeCreditAccountsTable = pgTable("compute_credit_accounts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  availableMicros: bigint("available_micros", { mode: "number" }).notNull().default(0),
  reservedMicros: bigint("reserved_micros", { mode: "number" }).notNull().default(0),
  consumedMicros: bigint("consumed_micros", { mode: "number" }).notNull().default(0),
  lifetimePurchasedMicros: bigint("lifetime_purchased_micros", { mode: "number" }).notNull().default(0),
  lifetimeRefundedMicros: bigint("lifetime_refunded_micros", { mode: "number" }).notNull().default(0),
  lifetimeDisputedMicros: bigint("lifetime_disputed_micros", { mode: "number" }).notNull().default(0),
  monthlySpendLimitMicros: bigint("monthly_spend_limit_micros", { mode: "number" }),
  lowBalanceThresholdMicros: bigint("low_balance_threshold_micros", { mode: "number" }),
  autoReplenishEnabled: boolean("auto_replenish_enabled").notNull().default(false),
  autoReplenishThresholdMicros: bigint("auto_replenish_threshold_micros", { mode: "number" }).notNull().default(0),
  autoReplenishAmountMicros: bigint("auto_replenish_amount_micros", { mode: "number" }).notNull().default(0),
  autoReplenishMonthlyCapMicros: bigint("auto_replenish_monthly_cap_micros", { mode: "number" }).notNull().default(0),
  autoReplenishStripeCustomerId: text("auto_replenish_stripe_customer_id"),
  autoReplenishPaymentMethodId: text("auto_replenish_payment_method_id"),
  autoReplenishAuthorizedAt: timestamp("auto_replenish_authorized_at", { withTimezone: true }),
  emergencySpendBlocked: boolean("emergency_spend_blocked").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_credit_accounts_user_uidx").on(t.userId),
  check("compute_credit_accounts_nonnegative_ck", sql`"reserved_micros" >= 0 AND "consumed_micros" >= 0 AND "lifetime_purchased_micros" >= 0 AND "lifetime_refunded_micros" >= 0 AND "lifetime_disputed_micros" >= 0`),
]);

export const computeCreditLedgerEntriesTable = pgTable("compute_credit_ledger_entries", {
  id: serial("id").primaryKey(),
  entryId: text("entry_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "restrict" }),
  computeSessionDbId: integer("compute_session_db_id").references(() => computeSessionsTable.id, { onDelete: "restrict" }),
  reservationDbId: integer("reservation_db_id").references(() => computeCreditReservationsTable.id, { onDelete: "restrict" }),
  entryType: text("entry_type").notNull(),
  amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
  availableDeltaMicros: bigint("available_delta_micros", { mode: "number" }).notNull(),
  reservedDeltaMicros: bigint("reserved_delta_micros", { mode: "number" }).notNull(),
  consumedDeltaMicros: bigint("consumed_delta_micros", { mode: "number" }).notNull(),
  availableAfterMicros: bigint("available_after_micros", { mode: "number" }).notNull(),
  reservedAfterMicros: bigint("reserved_after_micros", { mode: "number" }).notNull(),
  consumedAfterMicros: bigint("consumed_after_micros", { mode: "number" }).notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  referenceType: text("reference_type"),
  referenceId: text("reference_id"),
  stripeEventId: text("stripe_event_id"),
  stripeCheckoutSessionId: text("stripe_checkout_session_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  actorType: text("actor_type").notNull().default("system"),
  actorUserId: integer("actor_user_id").references(() => usersTable.id, { onDelete: "restrict" }),
  reason: text("reason").notNull().default(""),
  correctionOfEntryId: text("correction_of_entry_id"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_credit_ledger_entry_uidx").on(t.entryId),
  uniqueIndex("compute_credit_ledger_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_credit_ledger_user_idx").on(t.userId, t.createdAt),
  index("compute_credit_ledger_business_idx").on(t.businessId, t.createdAt),
  index("compute_credit_ledger_session_idx").on(t.computeSessionDbId, t.createdAt),
  index("compute_credit_ledger_type_idx").on(t.entryType, t.createdAt),
  index("compute_credit_ledger_stripe_event_idx").on(t.stripeEventId),
]);

export const computeCreditReservationsTable = pgTable("compute_credit_reservations", {
  id: serial("id").primaryKey(),
  reservationId: text("reservation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "restrict" }),
  computeSessionDbId: integer("compute_session_db_id").references(() => computeSessionsTable.id, { onDelete: "restrict" }),
  providerId: text("provider_id").notNull(),
  taskKey: text("task_key"),
  status: text("status").notNull().default("active"),
  amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
  consumedMicros: bigint("consumed_micros", { mode: "number" }).notNull().default(0),
  releasedMicros: bigint("released_micros", { mode: "number" }).notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  ledgerEntryId: text("ledger_entry_id"),
  lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("compute_credit_reservations_reservation_uidx").on(t.reservationId),
  uniqueIndex("compute_credit_reservations_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_credit_reservations_user_idx").on(t.userId, t.status, t.createdAt),
  index("compute_credit_reservations_business_idx").on(t.businessId, t.status, t.createdAt),
  index("compute_credit_reservations_session_idx").on(t.computeSessionDbId, t.status),
  index("compute_credit_reservations_expiry_idx").on(t.status, t.expiresAt),
  index("compute_credit_reservations_provider_idx").on(t.providerId, t.status, t.createdAt),
  check("compute_credit_reservations_amounts_ck", sql`"amount_micros" > 0 AND "consumed_micros" >= 0 AND "released_micros" >= 0 AND "consumed_micros" + "released_micros" <= "amount_micros"`),
]);

export const computeProviderRateCardsTable = pgTable("compute_provider_rate_cards", {
  id: serial("id").primaryKey(),
  providerId: text("provider_id").notNull(),
  profileKey: text("profile_key").notNull(),
  rateCardVersion: text("rate_card_version").notNull(),
  microsPerHour: bigint("micros_per_hour", { mode: "number" }).notNull(),
  resourceSpec: jsonb("resource_spec").notNull().default({}),
  status: text("status").notNull().default("unverified"),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  effectiveTo: timestamp("effective_to", { withTimezone: true }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  source: text("source"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_provider_rate_cards_uidx").on(t.providerId, t.profileKey, t.rateCardVersion),
  index("compute_provider_rate_cards_active_idx").on(t.providerId, t.profileKey, t.status, t.effectiveFrom),
  check("compute_provider_rate_cards_positive_ck", sql`"micros_per_hour" > 0`),
]);

export const computeSpendingLimitsTable = pgTable("compute_spending_limits", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  scopeType: text("scope_type").notNull(),
  scopeKey: text("scope_key").notNull(),
  window: text("window").notNull().default("monthly"),
  limitMicros: bigint("limit_micros", { mode: "number" }).notNull(),
  active: boolean("active").notNull().default(true),
  createdByUserId: integer("created_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_spending_limits_scope_uidx").on(t.userId, t.scopeType, t.scopeKey, t.window),
  index("compute_spending_limits_lookup_idx").on(t.scopeType, t.scopeKey, t.window, t.active),
  uniqueIndex("compute_spending_limits_global_scope_uidx").on(t.scopeType, t.scopeKey, t.window).where(sql`${t.userId} is null`),
  check("compute_spending_limits_positive_ck", sql`"limit_micros" > 0`),
]);

export const computeCreditPurchasesTable = pgTable("compute_credit_purchases", {
  id: serial("id").primaryKey(),
  purchaseId: text("purchase_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
  currency: text("currency").notNull().default("usd"),
  status: text("status").notNull().default("pending"),
  stripeCheckoutSessionId: text("stripe_checkout_session_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripeCustomerId: text("stripe_customer_id"),
  receiptUrl: text("receipt_url"),
  failureReason: text("failure_reason"),
  issuedMicros: bigint("issued_micros", { mode: "number" }).notNull().default(0),
  debitedMicros: bigint("debited_micros", { mode: "number" }).notNull().default(0),
  heldMicros: bigint("held_micros", { mode: "number" }).notNull().default(0),
  reversedMicros: bigint("reversed_micros", { mode: "number" }).notNull().default(0),
  processorFeeMicros: bigint("processor_fee_micros", { mode: "number" }),
  taxMicros: bigint("tax_micros", { mode: "number" }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  paidAt: timestamp("paid_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("compute_credit_purchases_purchase_uidx").on(t.purchaseId),
  uniqueIndex("compute_credit_purchases_idem_uidx").on(t.userId, t.idempotencyKey),
  uniqueIndex("compute_credit_purchases_checkout_uidx").on(t.stripeCheckoutSessionId),
  index("compute_credit_purchases_user_idx").on(t.userId, t.status, t.createdAt),
  index("compute_credit_purchases_payment_intent_idx").on(t.stripePaymentIntentId),
  check("compute_credit_purchases_amounts_ck", sql`"amount_micros" > 0 AND "issued_micros" >= 0 AND "reversed_micros" >= 0 AND "held_micros" >= 0 AND "debited_micros" >= 0`),
]);

export const legacyCreditCompatibilityStatesTable = pgTable("legacy_credit_compatibility_states", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  migrationVersion: text("migration_version").notNull(),
  conversionMicrosPerLegacyCredit: bigint("conversion_micros_per_legacy_credit", { mode: "number" }).notNull(),
  monthlyCycleKey: text("monthly_cycle_key"),
  monthlyLegacyCreditsConverted: integer("monthly_legacy_credits_converted").notNull().default(0),
  walletLegacyCreditsConverted: integer("wallet_legacy_credits_converted").notNull().default(0),
  totalLegacyCreditsConverted: integer("total_legacy_credits_converted").notNull().default(0),
  totalMicrosConverted: bigint("total_micros_converted", { mode: "number" }).notNull().default(0),
  status: text("status").notNull().default("active"),
  reversalLedgerEntryId: text("reversal_ledger_entry_id"),
  evidence: jsonb("evidence").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("legacy_credit_compatibility_user_uidx").on(t.userId),
  index("legacy_credit_compatibility_status_idx").on(t.status, t.updatedAt),
  check("legacy_credit_compatibility_nonnegative_ck", sql`"monthly_legacy_credits_converted" >= 0 AND "wallet_legacy_credits_converted" >= 0 AND "total_legacy_credits_converted" >= 0 AND "total_micros_converted" >= 0`),
]);

export const computeCreditPaymentEventsTable = pgTable("compute_credit_payment_events", {
  id: serial("id").primaryKey(),
  stripeEventId: text("stripe_event_id").notNull(),
  eventType: text("event_type").notNull(),
  stripeObjectId: text("stripe_object_id"),
  payloadHash: text("payload_hash").notNull(),
  status: text("status").notNull().default("processed"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("compute_credit_payment_events_event_uidx").on(t.stripeEventId),
  index("compute_credit_payment_events_type_idx").on(t.eventType, t.createdAt),
]);

export const computeUsageRecordsTable = pgTable("compute_usage_records", {
  id: serial("id").primaryKey(),
  usageRecordId: text("usage_record_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "restrict" }),
  computeSessionDbId: integer("compute_session_db_id").references(() => computeSessionsTable.id, { onDelete: "restrict" }),
  reservationDbId: integer("reservation_db_id").references(() => computeCreditReservationsTable.id, { onDelete: "restrict" }),
  providerId: text("provider_id").notNull(),
  providerComputerId: text("provider_computer_id"),
  taskKey: text("task_key"),
  status: text("status").notNull().default("metered"),
  amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
  usageStartedAt: timestamp("usage_started_at", { withTimezone: true }).notNull(),
  usageEndedAt: timestamp("usage_ended_at", { withTimezone: true }).notNull(),
  meteredAt: timestamp("metered_at", { withTimezone: true }),
  evidence: jsonb("evidence").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_usage_records_usage_uidx").on(t.usageRecordId),
  uniqueIndex("compute_usage_records_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_usage_records_user_idx").on(t.userId, t.usageEndedAt),
  index("compute_usage_records_business_idx").on(t.businessId, t.usageEndedAt),
  index("compute_usage_records_session_idx").on(t.computeSessionDbId, t.usageEndedAt),
  index("compute_usage_records_reservation_idx").on(t.reservationDbId, t.usageEndedAt),
  index("compute_usage_records_provider_idx").on(t.providerId, t.usageEndedAt),
  check("compute_usage_records_amount_positive_ck", sql`"amount_micros" > 0`),
]);

export const computeOptimizationDecisionsTable = pgTable("compute_optimization_decisions", {
  id: serial("id").primaryKey(),
  decisionId: text("decision_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  lifecycleDbId: integer("lifecycle_db_id"),
  lifecycleStage: text("lifecycle_stage"),
  taskKey: text("task_key"),
  batchingKey: text("batching_key"),
  workloadType: text("workload_type").notNull(),
  objective: text("objective").notNull(),
  decision: text("decision").notNull(),
  requestedProfileKey: text("requested_profile_key"),
  recommendedProfileKey: text("recommended_profile_key"),
  baselineProfileKey: text("baseline_profile_key"),
  reuseSessionDbId: integer("reuse_session_db_id").references(() => computeSessionsTable.id, { onDelete: "set null" }),
  batchDbId: integer("batch_db_id").references(() => computeWorkloadBatchesTable.id, { onDelete: "set null" }),
  estimatedRuntimeSeconds: integer("estimated_runtime_seconds").notNull(),
  estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }),
  baselineCostMicros: bigint("baseline_cost_micros", { mode: "number" }),
  estimatedSavingsMicros: bigint("estimated_savings_micros", { mode: "number" }),
  actualCostMicros: bigint("actual_cost_micros", { mode: "number" }).notNull().default(0),
  costEstimateSource: text("cost_estimate_source").notNull().default("unverified"),
  rateCardVersion: text("rate_card_version"),
  resourceSpec: jsonb("resource_spec").notNull().default({}),
  requirements: jsonb("requirements").notNull().default({}),
  rationale: text("rationale").notNull().default(""),
  status: text("status").notNull().default("planned"),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_optimization_decisions_decision_uidx").on(t.decisionId),
  uniqueIndex("compute_optimization_decisions_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_optimization_decisions_user_idx").on(t.userId, t.createdAt),
  index("compute_optimization_decisions_business_idx").on(t.businessId, t.createdAt),
  index("compute_optimization_decisions_lifecycle_idx").on(t.lifecycleDbId, t.lifecycleStage),
]);

export const computeWorkloadBatchesTable = pgTable("compute_workload_batches", {
  id: serial("id").primaryKey(),
  batchId: text("batch_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  profileKey: text("profile_key").notNull(),
  isolationClass: text("isolation_class").notNull(),
  batchingKey: text("batching_key").notNull(),
  state: text("state").notNull().default("open"),
  maxTasks: integer("max_tasks").notNull().default(4),
  taskCount: integer("task_count").notNull().default(0),
  estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }).notNull().default(0),
  actualCostMicros: bigint("actual_cost_micros", { mode: "number" }).notNull().default(0),
  computeSessionDbId: integer("compute_session_db_id").references(() => computeSessionsTable.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("compute_workload_batches_batch_uidx").on(t.batchId),
  uniqueIndex("compute_workload_batches_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_workload_batches_lookup_idx").on(t.userId, t.businessId, t.profileKey, t.isolationClass, t.state),
  index("compute_workload_batches_session_idx").on(t.computeSessionDbId),
]);

export const computeWorkloadRequestsTable = pgTable("compute_workload_requests", {
  id: serial("id").primaryKey(),
  workloadId: text("workload_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  lifecycleDbId: integer("lifecycle_db_id"),
  lifecycleStage: text("lifecycle_stage"),
  decisionDbId: integer("decision_db_id").references(() => computeOptimizationDecisionsTable.id, { onDelete: "set null" }),
  batchDbId: integer("batch_db_id").references(() => computeWorkloadBatchesTable.id, { onDelete: "set null" }),
  computeSessionDbId: integer("compute_session_db_id").references(() => computeSessionsTable.id, { onDelete: "set null" }),
  taskKey: text("task_key"),
  workloadType: text("workload_type").notNull(),
  objective: text("objective").notNull(),
  requiresBrowser: boolean("requires_browser").notNull().default(false),
  requiresFilesystem: boolean("requires_filesystem").notNull().default(false),
  requiresTerminal: boolean("requires_terminal").notNull().default(false),
  requiresDesktop: boolean("requires_desktop").notNull().default(false),
  isolationClass: text("isolation_class").notNull().default("business_isolated"),
  sensitivity: text("sensitivity").notNull().default("standard"),
  reuseAuthorized: boolean("reuse_authorized").notNull().default(false),
  batchEligible: boolean("batch_eligible").notNull().default(false),
  requestedProfileKey: text("requested_profile_key"),
  assignedProfileKey: text("assigned_profile_key"),
  estimatedRuntimeSeconds: integer("estimated_runtime_seconds").notNull(),
  estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }),
  actualCostMicros: bigint("actual_cost_micros", { mode: "number" }).notNull().default(0),
  status: text("status").notNull().default("planned"),
  payloadHash: text("payload_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("compute_workload_requests_workload_uidx").on(t.workloadId),
  uniqueIndex("compute_workload_requests_idem_uidx").on(t.userId, t.idempotencyKey),
  index("compute_workload_requests_user_status_idx").on(t.userId, t.status, t.createdAt),
  index("compute_workload_requests_batch_idx").on(t.batchDbId),
  index("compute_workload_requests_lifecycle_idx").on(t.lifecycleDbId, t.lifecycleStage),
]);

export const computePerformanceMetricsTable = pgTable("compute_performance_metrics", {
  id: serial("id").primaryKey(),
  metricId: text("metric_id").notNull(),
  sessionDbId: integer("session_db_id").notNull().references(() => computeSessionsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  providerId: text("provider_id"),
  providerComputerId: text("provider_computer_id"),
  cpuPercent: integer("cpu_percent"),
  memoryPercent: integer("memory_percent"),
  activeSeconds: integer("active_seconds").notNull().default(0),
  idleSeconds: integer("idle_seconds").notNull().default(0),
  measurementSource: text("measurement_source").notNull().default("system_observed"),
  evidence: jsonb("evidence").notNull().default({}),
  measuredAt: timestamp("measured_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_performance_metrics_metric_uidx").on(t.metricId),
  index("compute_performance_metrics_session_idx").on(t.sessionDbId, t.measuredAt),
  index("compute_performance_metrics_user_idx").on(t.userId, t.measuredAt),
]);

export const computeDependencyCacheEntriesTable = pgTable("compute_dependency_cache_entries", {
  id: serial("id").primaryKey(),
  cacheId: text("cache_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  profileKey: text("profile_key").notNull(),
  cacheKey: text("cache_key").notNull(),
  scopeKey: text("scope_key").notNull(),
  isolationClass: text("isolation_class").notNull(),
  artifactReference: text("artifact_reference").notNull(),
  sha256: text("sha256"),
  sizeBytes: integer("size_bytes"),
  status: text("status").notNull().default("active"),
  metadata: jsonb("metadata").notNull().default({}),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("compute_dependency_cache_entries_cache_uidx").on(t.cacheId),
  uniqueIndex("compute_dependency_cache_entries_scope_uidx").on(t.userId, t.cacheKey, t.scopeKey, t.profileKey),
  index("compute_dependency_cache_entries_lookup_idx").on(t.userId, t.businessId, t.workspaceId, t.cacheKey, t.status),
]);

export const insertComputeSessionSchema = createInsertSchema(computeSessionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertComputeSession = z.infer<typeof insertComputeSessionSchema>;
export type ComputeSession = typeof computeSessionsTable.$inferSelect;
export type ComputeSessionEvent = typeof computeSessionEventsTable.$inferSelect;
export type ComputeSessionAction = typeof computeSessionActionsTable.$inferSelect;
export type ComputeSessionArtifact = typeof computeSessionArtifactsTable.$inferSelect;
export type ComputeViewportGrant = typeof computeViewportGrantsTable.$inferSelect;
export type ComputeCredentialGrant = typeof computeCredentialGrantsTable.$inferSelect;
export type ComputeViewportEvent = typeof computeViewportEventsTable.$inferSelect;
export type ComputeViewportRecording = typeof computeViewportRecordingsTable.$inferSelect;
export type ComputeCreditAccount = typeof computeCreditAccountsTable.$inferSelect;
export type ComputeCreditLedgerEntry = typeof computeCreditLedgerEntriesTable.$inferSelect;
export type ComputeCreditReservation = typeof computeCreditReservationsTable.$inferSelect;
export type ComputeProviderRateCard = typeof computeProviderRateCardsTable.$inferSelect;
export type ComputeSpendingLimit = typeof computeSpendingLimitsTable.$inferSelect;
export type ComputeCreditPurchase = typeof computeCreditPurchasesTable.$inferSelect;
export type ComputeCreditPaymentEvent = typeof computeCreditPaymentEventsTable.$inferSelect;
export const platformFundingBudgetsTable = pgTable("platform_funding_budgets", {
  id: serial("id").primaryKey(),
  budgetKey: text("budget_key").notNull(),
  authorizationReference: text("authorization_reference").notNull(),
  budgetLimitMicros: bigint("budget_limit_micros", { mode: "number" }).notNull(),
  reservedMicros: bigint("reserved_micros", { mode: "number" }).notNull().default(0),
  consumedMicros: bigint("consumed_micros", { mode: "number" }).notNull().default(0),
  status: text("status").notNull().default("active"),
  evidence: jsonb("evidence").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("platform_funding_budgets_key_uidx").on(t.budgetKey),
  index("platform_funding_budgets_status_idx").on(t.status),
  check("platform_funding_budgets_nonnegative_ck", sql`"budget_limit_micros" > 0 and "reserved_micros" >= 0 and "consumed_micros" >= 0`),
]);

export const platformFundingOperationsTable = pgTable("platform_funding_operations", {
  id: serial("id").primaryKey(),
  budgetId: integer("budget_id").notNull().references(() => platformFundingBudgetsTable.id, { onDelete: "restrict" }),
  operationKey: text("operation_key").notNull(),
  reservedMicros: bigint("reserved_micros", { mode: "number" }).notNull(),
  consumedMicros: bigint("consumed_micros", { mode: "number" }).notNull().default(0),
  releasedMicros: bigint("released_micros", { mode: "number" }).notNull().default(0),
  status: text("status").notNull().default("active"),
  evidence: jsonb("evidence").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("platform_funding_operations_key_uidx").on(t.operationKey),
  index("platform_funding_operations_budget_idx").on(t.budgetId, t.status),
  check("platform_funding_operations_nonnegative_ck", sql`"reserved_micros" > 0 and "consumed_micros" >= 0 and "released_micros" >= 0`),
]);

export type PlatformFundingBudget = typeof platformFundingBudgetsTable.$inferSelect;
export type PlatformFundingOperation = typeof platformFundingOperationsTable.$inferSelect;

export type LegacyCreditCompatibilityState = typeof legacyCreditCompatibilityStatesTable.$inferSelect;
export type ComputeUsageRecord = typeof computeUsageRecordsTable.$inferSelect;
export type ComputeOptimizationDecision = typeof computeOptimizationDecisionsTable.$inferSelect;
export type ComputeWorkloadBatch = typeof computeWorkloadBatchesTable.$inferSelect;
export type ComputeWorkloadRequest = typeof computeWorkloadRequestsTable.$inferSelect;
export type ComputePerformanceMetric = typeof computePerformanceMetricsTable.$inferSelect;
export type ComputeDependencyCacheEntry = typeof computeDependencyCacheEntriesTable.$inferSelect;
