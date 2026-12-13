import { pgTable, serial, integer, text, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { ashMissionsTable } from "./ash_control";
import { businessTeamTable } from "./ventures";
import { pendingApprovalsTable } from "./pending_approvals";

// Phase 10 operations lifecycle: reusable objective-to-delivery venture workflows,
// durable employee work, CRM/consent, pipeline/contracts/invoices, support,
// recurring delivery scheduling and crash/side-effect recovery.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const operationsWorkflows = pgTable("operations_workflows", {
  id: serial("id").primaryKey(),
  workflowId: text("workflow_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  missionDbId: integer("mission_db_id").references(() => ashMissionsTable.id, { onDelete: "set null" }),
  objective: text("objective").notNull(),
  templateKey: text("template_key").notNull().default("service_delivery"),
  status: text("status").notNull().default("active"),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_workflows_business_idx").on(t.businessId),
  index("operations_workflows_mission_idx").on(t.missionDbId),
  uniqueIndex("operations_workflows_id_uidx").on(t.workflowId),
  uniqueIndex("operations_workflows_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const operationsWorkflowSteps = pgTable("operations_workflow_steps", {
  id: serial("id").primaryKey(),
  stepId: text("step_id").notNull(),
  workflowDbId: integer("workflow_db_id").notNull().references(() => operationsWorkflows.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  stepKey: text("step_key").notNull(),
  title: text("title").notNull(),
  stepOrder: integer("step_order").notNull(),
  status: text("status").notNull().default("pending"),
  evidence: jsonb("evidence").notNull().default({}),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_workflow_steps_workflow_idx").on(t.workflowDbId),
  uniqueIndex("operations_workflow_steps_id_uidx").on(t.stepId),
  uniqueIndex("operations_workflow_steps_key_uidx").on(t.workflowDbId, t.stepKey),
]);

export const operationsCustomers = pgTable("operations_customers", {
  id: serial("id").primaryKey(),
  customerId: text("customer_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull().default("lead"),
  consentStatus: text("consent_status").notNull().default("none"),
  consentVersion: integer("consent_version").notNull().default(0),
  consentPermissions: jsonb("consent_permissions").notNull().default([]),
  consentUpdatedAt: timestamp("consent_updated_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("operations_customers_business_idx").on(t.businessId),
  index("operations_customers_workflow_idx").on(t.workflowDbId),
  uniqueIndex("operations_customers_id_uidx").on(t.customerId),
  uniqueIndex("operations_customers_email_uidx").on(t.businessId, t.email),
]);

export const operationsConsentEvents = pgTable("operations_consent_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  customerDbId: integer("customer_db_id").notNull().references(() => operationsCustomers.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  version: integer("version").notNull(),
  permissions: jsonb("permissions").notNull().default([]),
  note: text("note"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("operations_consent_customer_idx").on(t.customerDbId),
  uniqueIndex("operations_consent_version_uidx").on(t.customerDbId, t.eventType, t.version),
]);

export const operationsDeals = pgTable("operations_deals", {
  id: serial("id").primaryKey(),
  dealId: text("deal_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  customerDbId: integer("customer_db_id").notNull().references(() => operationsCustomers.id, { onDelete: "cascade" }),
  idempotencyKey: text("idempotency_key").notNull(),
  title: text("title").notNull(),
  stage: text("stage").notNull().default("lead"),
  status: text("status").notNull().default("open"),
  valueCents: integer("value_cents").notNull(),
  currency: text("currency").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_deals_customer_idx").on(t.customerDbId),
  index("operations_deals_workflow_idx").on(t.workflowDbId),
  uniqueIndex("operations_deals_id_uidx").on(t.dealId),
  uniqueIndex("operations_deals_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const operationsContracts = pgTable("operations_contracts", {
  id: serial("id").primaryKey(),
  contractId: text("contract_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  customerDbId: integer("customer_db_id").notNull().references(() => operationsCustomers.id, { onDelete: "cascade" }),
  dealDbId: integer("deal_db_id").references(() => operationsDeals.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  title: text("title").notNull(),
  totalCents: integer("total_cents").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("draft"),
  terms: jsonb("terms").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_contracts_customer_idx").on(t.customerDbId),
  index("operations_contracts_workflow_idx").on(t.workflowDbId),
  uniqueIndex("operations_contracts_id_uidx").on(t.contractId),
  uniqueIndex("operations_contracts_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const operationsInvoices = pgTable("operations_invoices", {
  id: serial("id").primaryKey(),
  invoiceId: text("invoice_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  customerDbId: integer("customer_db_id").notNull().references(() => operationsCustomers.id, { onDelete: "cascade" }),
  contractDbId: integer("contract_db_id").notNull().references(() => operationsContracts.id, { onDelete: "cascade" }),
  invoiceNumber: text("invoice_number").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("draft"),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  paymentReference: text("payment_reference"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("operations_invoices_contract_idx").on(t.contractDbId),
  index("operations_invoices_workflow_idx").on(t.workflowDbId),
  uniqueIndex("operations_invoices_id_uidx").on(t.invoiceId),
  uniqueIndex("operations_invoices_number_uidx").on(t.businessId, t.invoiceNumber),
]);

export const operationsServicePlans = pgTable("operations_service_plans", {
  id: serial("id").primaryKey(),
  planId: text("plan_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  contractDbId: integer("contract_db_id").notNull().references(() => operationsContracts.id, { onDelete: "cascade" }),
  idempotencyKey: text("idempotency_key").notNull(),
  deliverable: text("deliverable").notNull(),
  cadence: text("cadence").notNull(),
  employeeRole: text("employee_role").notNull().default("operations"),
  status: text("status").notNull().default("active"),
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("operations_service_plans_contract_idx").on(t.contractDbId),
  uniqueIndex("operations_service_plans_id_uidx").on(t.planId),
  uniqueIndex("operations_service_plans_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const operationsServiceRuns = pgTable("operations_service_runs", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  planDbId: integer("plan_db_id").notNull().references(() => operationsServicePlans.id, { onDelete: "cascade" }),
  employeeDbId: integer("employee_db_id").references(() => businessTeamTable.id, { onDelete: "set null" }),
  occurrenceAt: timestamp("occurrence_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("scheduled"),
  deliverableSummary: text("deliverable_summary"),
  leaseWorker: text("lease_worker"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  result: jsonb("result").notNull().default({}),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_service_runs_plan_idx").on(t.planDbId),
  index("operations_service_runs_status_idx").on(t.status),
  uniqueIndex("operations_service_runs_id_uidx").on(t.runId),
  uniqueIndex("operations_service_runs_occurrence_uidx").on(t.planDbId, t.occurrenceAt),
]);

export const operationsTasks = pgTable("operations_tasks", {
  id: serial("id").primaryKey(),
  taskId: text("task_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  employeeDbId: integer("employee_db_id").references(() => businessTeamTable.id, { onDelete: "set null" }),
  approvalDbId: integer("approval_db_id").references(() => pendingApprovalsTable.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  role: text("role").notNull(),
  title: text("title").notNull(),
  instructions: text("instructions").notNull(),
  status: text("status").notNull().default("queued"),
  ownerApprovalRequired: boolean("owner_approval_required").notNull().default(false),
  payload: jsonb("payload").notNull().default({}),
  result: jsonb("result").notNull().default({}),
  leaseWorker: text("lease_worker"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_tasks_business_idx").on(t.businessId),
  index("operations_tasks_workflow_idx").on(t.workflowDbId),
  index("operations_tasks_status_idx").on(t.status),
  uniqueIndex("operations_tasks_id_uidx").on(t.taskId),
  uniqueIndex("operations_tasks_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const operationsSideEffects = pgTable("operations_side_effects", {
  id: serial("id").primaryKey(),
  effectId: text("effect_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  taskDbId: integer("task_db_id").references(() => operationsTasks.id, { onDelete: "cascade" }),
  runDbId: integer("run_db_id").references(() => operationsServiceRuns.id, { onDelete: "cascade" }),
  effectKey: text("effect_key").notNull(),
  effectType: text("effect_type").notNull(),
  payloadFingerprint: text("payload_fingerprint").notNull(),
  status: text("status").notNull().default("planned"),
  providerReference: text("provider_reference"),
  result: jsonb("result").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("operations_side_effects_task_idx").on(t.taskDbId),
  index("operations_side_effects_run_idx").on(t.runDbId),
  uniqueIndex("operations_side_effects_id_uidx").on(t.effectId),
  uniqueIndex("operations_side_effects_key_uidx").on(t.businessId, t.effectKey),
]);

export const operationsSupportTickets = pgTable("operations_support_tickets", {
  id: serial("id").primaryKey(),
  ticketId: text("ticket_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  customerDbId: integer("customer_db_id").notNull().references(() => operationsCustomers.id, { onDelete: "cascade" }),
  serviceRunDbId: integer("service_run_db_id").references(() => operationsServiceRuns.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull(),
  subject: text("subject").notNull(),
  description: text("description").notNull(),
  priority: text("priority").notNull().default("normal"),
  status: text("status").notNull().default("open"),
  resolution: text("resolution"),
  metadata: jsonb("metadata").notNull().default({}),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("operations_support_customer_idx").on(t.customerDbId),
  index("operations_support_workflow_idx").on(t.workflowDbId),
  uniqueIndex("operations_support_id_uidx").on(t.ticketId),
  uniqueIndex("operations_support_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const operationsEvents = pgTable("operations_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  workflowDbId: integer("workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  eventKey: text("event_key").notNull(),
  entityType: text("entity_type").notNull(),
  entityDbId: integer("entity_db_id"),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("operations_events_workflow_idx").on(t.workflowDbId),
  index("operations_events_type_idx").on(t.eventType),
  uniqueIndex("operations_events_key_uidx").on(t.businessId, t.eventKey),
]);
