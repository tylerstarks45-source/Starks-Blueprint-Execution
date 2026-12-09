import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { operationsWorkflows } from "./operations_lifecycle";
import { ashKnowledgeEntriesTable } from "./ash_knowledge_entries";

// Phase 11 learning lifecycle: compiles verified business workflows into
// versioned procedural/capability packages, measures reuse, records cited
// decisions, runs recurring learning research, and supports upgrade/rollback.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const learningPackages = pgTable("learning_packages", {
  id: serial("id").primaryKey(),
  packageId: text("package_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  sourceWorkflowDbId: integer("source_workflow_db_id").references(() => operationsWorkflows.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  packageType: text("package_type").notNull().default("procedural"),
  status: text("status").notNull().default("draft"),
  latestVersion: integer("latest_version").notNull().default(0),
  activeVersion: integer("active_version").notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("learning_packages_business_idx").on(t.businessId),
  index("learning_packages_source_workflow_idx").on(t.sourceWorkflowDbId),
  uniqueIndex("learning_packages_id_uidx").on(t.packageId),
  uniqueIndex("learning_packages_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const learningPackageVersions = pgTable("learning_package_versions", {
  id: serial("id").primaryKey(),
  versionId: text("version_id").notNull(),
  packageDbId: integer("package_db_id").notNull().references(() => learningPackages.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  status: text("status").notNull().default("draft"),
  procedureSteps: jsonb("procedure_steps").notNull().default([]),
  capabilityManifest: jsonb("capability_manifest").notNull().default({}),
  evidenceRefs: jsonb("evidence_refs").notNull().default([]),
  compileHash: text("compile_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  sourceSnapshot: jsonb("source_snapshot").notNull().default({}),
  evaluationSummary: jsonb("evaluation_summary").notNull().default({}),
  changeSummary: text("change_summary"),
  ...timestamps,
}, (t) => [
  index("learning_package_versions_package_idx").on(t.packageDbId),
  index("learning_package_versions_business_idx").on(t.businessId),
  uniqueIndex("learning_package_versions_id_uidx").on(t.versionId),
  uniqueIndex("learning_package_versions_number_uidx").on(t.packageDbId, t.version),
  uniqueIndex("learning_package_versions_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const learningEvaluations = pgTable("learning_evaluations", {
  id: serial("id").primaryKey(),
  evaluationId: text("evaluation_id").notNull(),
  packageDbId: integer("package_db_id").notNull().references(() => learningPackages.id, { onDelete: "cascade" }),
  versionDbId: integer("version_db_id").notNull().references(() => learningPackageVersions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  scenarioKey: text("scenario_key").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  baselineMetrics: jsonb("baseline_metrics").notNull().default({}),
  reuseMetrics: jsonb("reuse_metrics").notNull().default({}),
  missingStepReductionPercent: integer("missing_step_reduction_percent").notNull().default(0),
  failedStepReductionPercent: integer("failed_step_reduction_percent").notNull().default(0),
  verdict: text("verdict").notNull(),
  citations: jsonb("citations").notNull().default([]),
  details: jsonb("details").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("learning_evaluations_package_idx").on(t.packageDbId),
  index("learning_evaluations_version_idx").on(t.versionDbId),
  uniqueIndex("learning_evaluations_id_uidx").on(t.evaluationId),
  uniqueIndex("learning_evaluations_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const learningDecisions = pgTable("learning_decisions", {
  id: serial("id").primaryKey(),
  decisionId: text("decision_id").notNull(),
  packageDbId: integer("package_db_id").notNull().references(() => learningPackages.id, { onDelete: "cascade" }),
  versionDbId: integer("version_db_id").notNull().references(() => learningPackageVersions.id, { onDelete: "cascade" }),
  evaluationDbId: integer("evaluation_db_id").references(() => learningEvaluations.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  decisionType: text("decision_type").notNull(),
  subject: text("subject").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  input: jsonb("input").notNull().default({}),
  output: jsonb("output").notNull().default({}),
  citations: jsonb("citations").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("learning_decisions_package_idx").on(t.packageDbId),
  index("learning_decisions_business_idx").on(t.businessId),
  uniqueIndex("learning_decisions_id_uidx").on(t.decisionId),
  uniqueIndex("learning_decisions_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const learningResearchCycles = pgTable("learning_research_cycles", {
  id: serial("id").primaryKey(),
  cycleId: text("cycle_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  topic: text("topic").notNull(),
  cadence: text("cadence").notNull(),
  status: text("status").notNull().default("active"),
  idempotencyKey: text("idempotency_key").notNull(),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  index("learning_research_cycles_business_idx").on(t.businessId),
  index("learning_research_cycles_due_idx").on(t.status, t.nextRunAt),
  uniqueIndex("learning_research_cycles_id_uidx").on(t.cycleId),
  uniqueIndex("learning_research_cycles_idem_uidx").on(t.businessId, t.idempotencyKey),
]);

export const learningResearchRuns = pgTable("learning_research_runs", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull(),
  cycleDbId: integer("cycle_db_id").notNull().references(() => learningResearchCycles.id, { onDelete: "cascade" }),
  knowledgeEntryDbId: integer("knowledge_entry_db_id").references(() => ashKnowledgeEntriesTable.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("running"),
  findings: jsonb("findings").notNull().default([]),
  failureAnalysis: jsonb("failure_analysis").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (t) => [
  index("learning_research_runs_cycle_idx").on(t.cycleDbId),
  index("learning_research_runs_business_idx").on(t.businessId),
  uniqueIndex("learning_research_runs_id_uidx").on(t.runId),
]);

export const learningEvents = pgTable("learning_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  packageDbId: integer("package_db_id").references(() => learningPackages.id, { onDelete: "cascade" }),
  entityType: text("entity_type").notNull(),
  entityDbId: integer("entity_db_id"),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("learning_events_business_idx").on(t.businessId),
  index("learning_events_package_idx").on(t.packageDbId),
]);
