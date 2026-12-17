import { pgTable, serial, integer, text, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

export const BUSINESS_LIFECYCLE_CONTRACT_VERSION = "business-lifecycle/v1";

export const BUSINESS_LIFECYCLE_STAGE_KEYS = [
  "understand",
  "research",
  "discover",
  "evaluate",
  "plan",
  "authorize",
  "create",
  "build",
  "connect",
  "test",
  "launch",
  "market",
  "generate_revenue",
  "operate",
  "monitor",
  "maintain",
  "repair",
  "learn",
  "optimize",
  "scale",
  "expand",
  "reinvest",
  "repeat",
] as const;
export type BusinessLifecycleStageKey = (typeof BUSINESS_LIFECYCLE_STAGE_KEYS)[number];

export const BUSINESS_LIFECYCLE_BRANCH_TYPES = [
  "acquisition",
  "valuation",
  "listing",
  "selling",
  "merging",
  "transferring",
] as const;
export type BusinessLifecycleBranchType = (typeof BUSINESS_LIFECYCLE_BRANCH_TYPES)[number];

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
};

// One continuous operating cycle for a business. This is orchestration evidence
// over existing systems, not a replacement lifecycle or a competing intelligence.
export const businessLifecycleRuns = pgTable("business_lifecycle_runs", {
  id: serial("id").primaryKey(),
  lifecycleId: text("lifecycle_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  businessModel: text("business_model").notNull(),
  objective: text("objective").notNull(),
  sandbox: boolean("sandbox").notNull().default(true),
  status: text("status").notNull().default("ready"),
  currentStage: text("current_stage").notNull().default("understand"),
  cycleNumber: integer("cycle_number").notNull().default(1),
  stageCount: integer("stage_count").notNull().default(BUSINESS_LIFECYCLE_STAGE_KEYS.length),
  completedStages: integer("completed_stages").notNull().default(0),
  systemBindings: jsonb("system_bindings").notNull().default({}),
  optionalBranches: jsonb("optional_branches").notNull().default({}),
  context: jsonb("context").notNull().default({}),
  evidenceSummary: jsonb("evidence_summary").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("business_lifecycle_runs_lifecycle_id_idx").on(t.lifecycleId),
  uniqueIndex("business_lifecycle_runs_user_idempotency_idx").on(t.userId, t.idempotencyKey),
  index("business_lifecycle_runs_user_idx").on(t.userId),
  index("business_lifecycle_runs_business_idx").on(t.businessId),
  index("business_lifecycle_runs_status_idx").on(t.status),
]);

export const businessLifecycleStageExecutions = pgTable("business_lifecycle_stage_executions", {
  id: serial("id").primaryKey(),
  executionId: text("execution_id").notNull(),
  lifecycleDbId: integer("lifecycle_db_id").notNull().references(() => businessLifecycleRuns.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  cycleNumber: integer("cycle_number").notNull().default(1),
  stageKey: text("stage_key").notNull(),
  stageIndex: integer("stage_index").notNull(),
  status: text("status").notNull().default("pending"),
  input: jsonb("input").notNull().default({}),
  evidence: jsonb("evidence").notNull().default({}),
  systemBindings: jsonb("system_bindings").notNull().default([]),
  artifactRefs: jsonb("artifact_refs").notNull().default({}),
  error: text("error"),
  attemptCount: integer("attempt_count").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("business_lifecycle_stage_execution_id_idx").on(t.executionId),
  uniqueIndex("business_lifecycle_stage_unique_idx").on(t.lifecycleDbId, t.cycleNumber, t.stageKey),
  index("business_lifecycle_stage_cycle_idx").on(t.lifecycleDbId, t.cycleNumber, t.stageIndex),
  index("business_lifecycle_stage_business_idx").on(t.businessId, t.stageKey),
]);

export const businessLifecycleBranches = pgTable("business_lifecycle_branches", {
  id: serial("id").primaryKey(),
  branchId: text("branch_id").notNull(),
  lifecycleDbId: integer("lifecycle_db_id").notNull().references(() => businessLifecycleRuns.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  branchType: text("branch_type").notNull(),
  status: text("status").notNull().default("optional"),
  payload: jsonb("payload").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("business_lifecycle_branches_branch_id_idx").on(t.branchId),
  uniqueIndex("business_lifecycle_branches_unique_idx").on(t.lifecycleDbId, t.branchType),
  index("business_lifecycle_branches_business_idx").on(t.businessId, t.branchType),
]);

export const businessLifecycleEvents = pgTable("business_lifecycle_events", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull(),
  lifecycleDbId: integer("lifecycle_db_id").notNull().references(() => businessLifecycleRuns.id, { onDelete: "cascade" }),
  stageDbId: integer("stage_db_id").references(() => businessLifecycleStageExecutions.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("business_lifecycle_events_event_id_idx").on(t.eventId),
  index("business_lifecycle_events_lifecycle_idx").on(t.lifecycleDbId, t.occurredAt),
  index("business_lifecycle_events_business_idx").on(t.businessId),
]);
