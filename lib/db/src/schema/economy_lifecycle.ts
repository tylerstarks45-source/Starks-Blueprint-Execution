import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

// Phase 12 economy lifecycle: exact-cent attributed profitability,
// simulated treasury wallets/reservations, reconciliation, growth allocation
// evidence, and cost/sustainability intelligence. Treasury operations are
// simulation-only and never represent live custody or provider transfers.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const economyWallets = pgTable("economy_wallets", {
  id: serial("id").primaryKey(),
  walletId: text("wallet_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("active"),
  cashCents: integer("cash_cents").notNull().default(0),
  reservedCents: integer("reserved_cents").notNull().default(0),
  liabilityCents: integer("liability_cents").notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("economy_wallets_business_idx").on(t.businessId),
  index("economy_wallets_currency_idx").on(t.businessId, t.currency),
  uniqueIndex("economy_wallets_id_uidx").on(t.walletId),
  uniqueIndex("economy_wallets_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const economyLedgerEntries = pgTable("economy_ledger_entries", {
  id: serial("id").primaryKey(),
  entryId: text("entry_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  walletDbId: integer("wallet_db_id").references(() => economyWallets.id, { onDelete: "set null" }),
  category: text("category").notNull(),
  amountCents: integer("amount_cents").notNull(),
  cashImpactCents: integer("cash_impact_cents").notNull().default(0),
  liabilityImpactCents: integer("liability_impact_cents").notNull().default(0),
  currency: text("currency").notNull(),
  attribution: jsonb("attribution").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("economy_ledger_business_idx").on(t.businessId),
  index("economy_ledger_wallet_idx").on(t.walletDbId),
  index("economy_ledger_currency_idx").on(t.businessId, t.currency),
  index("economy_ledger_category_idx").on(t.category),
  uniqueIndex("economy_ledger_id_uidx").on(t.entryId),
  uniqueIndex("economy_ledger_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const economyReservations = pgTable("economy_reservations", {
  id: serial("id").primaryKey(),
  reservationId: text("reservation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  walletDbId: integer("wallet_db_id").notNull().references(() => economyWallets.id, { onDelete: "cascade" }),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  purpose: text("purpose").notNull(),
  status: text("status").notNull().default("held"),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  reversedAt: timestamp("reversed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("economy_reservations_wallet_idx").on(t.walletDbId),
  index("economy_reservations_business_idx").on(t.businessId),
  index("economy_reservations_status_idx").on(t.status),
  uniqueIndex("economy_reservations_id_uidx").on(t.reservationId),
  uniqueIndex("economy_reservations_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const economyMeasureEvents = pgTable("economy_measure_events", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  quantity: integer("quantity").notNull().default(1),
  currency: text("currency").notNull(),
  attribution: jsonb("attribution").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("economy_measure_business_idx").on(t.businessId),
  index("economy_measure_type_idx").on(t.eventType),
  index("economy_measure_currency_idx").on(t.businessId, t.currency, t.eventType),
  uniqueIndex("economy_measure_id_uidx").on(t.eventId),
  uniqueIndex("economy_measure_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const economyReconciliations = pgTable("economy_reconciliations", {
  id: serial("id").primaryKey(),
  reconciliationId: text("reconciliation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  currency: text("currency"),
  status: text("status").notNull(),
  summary: jsonb("summary").notNull().default({}),
  walletSummaries: jsonb("wallet_summaries").notNull().default([]),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("economy_reconciliations_business_idx").on(t.businessId),
  uniqueIndex("economy_reconciliations_id_uidx").on(t.reconciliationId),
  uniqueIndex("economy_reconciliations_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const economyGrowthExperiments = pgTable("economy_growth_experiments", {
  id: serial("id").primaryKey(),
  experimentId: text("experiment_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  hypothesis: text("hypothesis").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("draft"),
  riskMaxCents: integer("risk_max_cents").notNull(),
  reinvestmentPercent: integer("reinvestment_percent").notNull().default(30),
  evidence: jsonb("evidence").notNull().default({}),
  evaluation: jsonb("evaluation").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("economy_growth_business_idx").on(t.businessId),
  uniqueIndex("economy_growth_id_uidx").on(t.experimentId),
  uniqueIndex("economy_growth_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const economyEvents = pgTable("economy_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  walletDbId: integer("wallet_db_id").references(() => economyWallets.id, { onDelete: "set null" }),
  entityType: text("entity_type").notNull(),
  entityDbId: integer("entity_db_id"),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("economy_events_business_idx").on(t.businessId),
  index("economy_events_wallet_idx").on(t.walletDbId),
]);
