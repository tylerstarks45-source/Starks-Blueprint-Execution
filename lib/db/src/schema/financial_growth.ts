import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex, boolean } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { economyReservations, economyWallets } from "./economy_lifecycle";
import { incomePlansTable } from "./income_plans";
import { pendingApprovalsTable } from "./pending_approvals";
import { ashMissionsTable } from "./ash_control";

// Phase 35 autonomous financial and business growth missions. These records
// coordinate exact-cent simulated treasury controls, owner approvals and
// verified-versus-projected reporting. They never activate live custody or
// real-money movement by themselves.
export const FINANCIAL_GROWTH_CONTRACT_VERSION = "financial-growth/v1";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
};

export const financialGrowthMissions = pgTable("financial_growth_missions", {
  id: serial("id").primaryKey(),
  missionId: text("mission_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  objective: text("objective").notNull(),
  currency: text("currency").notNull(),
  targetMetric: text("target_metric").notNull().default("revenue"),
  targetMonthlyCents: integer("target_monthly_cents"),
  budgetCents: integer("budget_cents").notNull(),
  expenseObjectiveCents: integer("expense_objective_cents"),
  monthlyCostLimitCents: integer("monthly_cost_limit_cents"),
  operatingReserveCents: integer("operating_reserve_cents").notNull().default(0),
  spendingCapCents: integer("spending_cap_cents").notNull(),
  lossLimitCents: integer("loss_limit_cents"),
  approvalThresholdCents: integer("approval_threshold_cents").notNull().default(0),
  status: text("status").notNull().default("provisioning"),
  walletDbId: integer("wallet_db_id").references(() => economyWallets.id, { onDelete: "set null" }),
  incomePlanDbId: integer("income_plan_db_id").references(() => incomePlansTable.id, { onDelete: "set null" }),
  ashMissionDbId: integer("ash_mission_db_id").references(() => ashMissionsTable.id, { onDelete: "set null" }),
  feasibility: jsonb("feasibility").notNull().default({}),
  financialForecast: jsonb("financial_forecast").notNull().default({}),
  riskEvaluation: jsonb("risk_evaluation").notNull().default({}),
  opportunityComparison: jsonb("opportunity_comparison").notNull().default({}),
  realMoneyActivation: jsonb("real_money_activation").notNull().default({}),
  emergencyStop: jsonb("emergency_stop").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("financial_growth_missions_business_idx").on(t.businessId),
  index("financial_growth_missions_user_idx").on(t.userId, t.createdAt),
  uniqueIndex("financial_growth_missions_id_uidx").on(t.missionId),
  uniqueIndex("financial_growth_missions_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const financialGrowthSpendingDecisions = pgTable("financial_growth_spending_decisions", {
  id: serial("id").primaryKey(),
  decisionId: text("decision_id").notNull(),
  missionDbId: integer("mission_db_id").notNull().references(() => financialGrowthMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  purpose: text("purpose").notNull(),
  category: text("category").notNull().default("simulated_allocation"),
  status: text("status").notNull().default("proposed"),
  requiresApproval: boolean("requires_approval").notNull().default(false),
  approvalDbId: integer("approval_db_id").references(() => pendingApprovalsTable.id, { onDelete: "set null" }),
  reservationDbId: integer("reservation_db_id").references(() => economyReservations.id, { onDelete: "set null" }),
  enforcement: jsonb("enforcement").notNull().default({}),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  executedAt: timestamp("executed_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("financial_growth_spending_mission_idx").on(t.missionDbId),
  index("financial_growth_spending_business_idx").on(t.businessId),
  uniqueIndex("financial_growth_spending_id_uidx").on(t.decisionId),
  uniqueIndex("financial_growth_spending_idem_uidx").on(t.missionDbId, t.idempotencyKey),
]);

export const financialGrowthReports = pgTable("financial_growth_reports", {
  id: serial("id").primaryKey(),
  reportId: text("report_id").notNull(),
  missionDbId: integer("mission_db_id").notNull().references(() => financialGrowthMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  currency: text("currency").notNull(),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  verified: jsonb("verified").notNull().default({}),
  projected: jsonb("projected").notNull().default({}),
  variance: jsonb("variance").notNull().default({}),
  cashFlow: jsonb("cash_flow").notNull().default({}),
  reconciliation: jsonb("reconciliation").notNull().default({}),
  status: text("status").notNull().default("generated"),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("financial_growth_reports_mission_idx").on(t.missionDbId, t.createdAt),
  uniqueIndex("financial_growth_reports_id_uidx").on(t.reportId),
  uniqueIndex("financial_growth_reports_idem_uidx").on(t.missionDbId, t.idempotencyKey),
]);

export const financialGrowthAuditEvents = pgTable("financial_growth_audit_events", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull(),
  missionDbId: integer("mission_db_id").notNull().references(() => financialGrowthMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  entityType: text("entity_type").notNull(),
  entityDbId: integer("entity_db_id"),
  eventType: text("event_type").notNull(),
  amountCents: integer("amount_cents"),
  currency: text("currency"),
  actorType: text("actor_type").notNull().default("system"),
  payload: jsonb("payload").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("financial_growth_audit_mission_idx").on(t.missionDbId, t.occurredAt),
  index("financial_growth_audit_business_idx").on(t.businessId),
  uniqueIndex("financial_growth_audit_id_uidx").on(t.eventId),
]);

export type FinancialGrowthMission = typeof financialGrowthMissions.$inferSelect;
export type FinancialGrowthSpendingDecision = typeof financialGrowthSpendingDecisions.$inferSelect;
export type FinancialGrowthReport = typeof financialGrowthReports.$inferSelect;
