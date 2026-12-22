import { pgTable, serial, integer, bigint, text, timestamp, jsonb, boolean, real, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

// Project OMEGA workforce control plane. Runtime queueing, leasing,
// dependencies, retries and recovery remain owned by the Phase 25 runtime job
// substrate; these tables persist OMEGA-specific agent identity, authorization,
// cost, quality and audit state.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const omegaWorkforcePolicies = pgTable("omega_workforce_policies", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("active"),
  maxConcurrentTasks: integer("max_concurrent_tasks").notNull().default(4),
  maxAgentConcurrentTasks: integer("max_agent_concurrent_tasks").notNull().default(1),
  defaultTaskBudgetCents: integer("default_task_budget_cents").notNull().default(25),
  totalBudgetCents: integer("total_budget_cents").notNull().default(1000),
  spentCents: integer("spent_cents").notNull().default(0),
  reservedCents: integer("reserved_cents").notNull().default(0),
  computeBudgetMicros: bigint("compute_budget_micros", { mode: "number" }).notNull().default(0),
  computeReservedMicros: bigint("compute_reserved_micros", { mode: "number" }).notNull().default(0),
  computeSpentMicros: bigint("compute_spent_micros", { mode: "number" }).notNull().default(0),
  modelPolicy: jsonb("model_policy").notNull().default({}),
  repositoryPolicy: jsonb("repository_policy").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_workforce_policies_user_uidx").on(t.userId),
]);

export const omegaWorkforceAgents = pgTable("omega_workforce_agents", {
  id: serial("id").primaryKey(),
  agentId: text("agent_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  departmentKey: text("department_key").notNull(),
  roleKey: text("role_key").notNull(),
  name: text("name").notNull(),
  responsibilities: jsonb("responsibilities").notNull().default([]),
  capabilityProfile: jsonb("capability_profile").notNull().default({}),
  toolPermissions: jsonb("tool_permissions").notNull().default({}),
  modelPolicy: jsonb("model_policy").notNull().default({}),
  resourceLimits: jsonb("resource_limits").notNull().default({}),
  repositoryPermissions: jsonb("repository_permissions").notNull().default({}),
  status: text("status").notNull().default("active"),
  qualityEvaluation: jsonb("quality_evaluation").notNull().default({}),
  costCents: integer("cost_cents").notNull().default(0),
  tokensUsed: integer("tokens_used").notNull().default(0),
  tasksCompleted: integer("tasks_completed").notNull().default(0),
  tasksFailed: integer("tasks_failed").notNull().default(0),
  tasksEscalated: integer("tasks_escalated").notNull().default(0),
  lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_workforce_agents_agent_uidx").on(t.agentId),
  uniqueIndex("omega_workforce_agents_user_role_uidx").on(t.userId, t.roleKey),
  index("omega_workforce_agents_user_department_idx").on(t.userId, t.departmentKey),
  index("omega_workforce_agents_status_idx").on(t.userId, t.status),
]);

export const omegaWorkforceTasks = pgTable("omega_workforce_tasks", {
  id: serial("id").primaryKey(),
  taskId: text("task_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  agentDbId: integer("agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  runtimeJobId: text("runtime_job_id"),
  departmentKey: text("department_key").notNull(),
  roleKey: text("role_key").notNull(),
  title: text("title").notNull(),
  instructions: text("instructions").notNull(),
  input: jsonb("input").notNull().default({}),
  status: text("status").notNull().default("queued"),
  priority: integer("priority").notNull().default(50),
  dependsOn: jsonb("depends_on").notNull().default([]),
  capabilityRequirements: jsonb("capability_requirements").notNull().default([]),
  triggerType: text("trigger_type").notNull().default("manual"),
  triggerReference: text("trigger_reference"),
  costBudgetCents: integer("cost_budget_cents").notNull().default(25),
  costCents: integer("cost_cents").notNull().default(0),
  tokensUsed: integer("tokens_used").notNull().default(0),
  retryCount: integer("retry_count").notNull().default(0),
  maxRetries: integer("max_retries").notNull().default(2),
  requiresReview: boolean("requires_review").notNull().default(true),
  qualityScore: real("quality_score"),
  reviewDecision: text("review_decision"),
  result: jsonb("result").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_workforce_tasks_task_uidx").on(t.taskId),
  uniqueIndex("omega_workforce_tasks_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("omega_workforce_tasks_user_status_idx").on(t.userId, t.status),
  index("omega_workforce_tasks_agent_idx").on(t.agentDbId),
  index("omega_workforce_tasks_business_idx").on(t.businessId),
  index("omega_workforce_tasks_runtime_idx").on(t.runtimeJobId),
]);

export const omegaWorkforceReviews = pgTable("omega_workforce_reviews", {
  id: serial("id").primaryKey(),
  reviewId: text("review_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  subjectTaskDbId: integer("subject_task_db_id").notNull().references(() => omegaWorkforceTasks.id, { onDelete: "cascade" }),
  reviewerAgentDbId: integer("reviewer_agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  status: text("status").notNull().default("pending"),
  decision: text("decision"),
  score: real("score"),
  findings: jsonb("findings").notNull().default([]),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_workforce_reviews_review_uidx").on(t.reviewId),
  uniqueIndex("omega_workforce_reviews_subject_uidx").on(t.subjectTaskDbId),
  uniqueIndex("omega_workforce_reviews_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("omega_workforce_reviews_user_status_idx").on(t.userId, t.status),
]);

export const omegaWorkforceEvents = pgTable("omega_workforce_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  taskDbId: integer("task_db_id").references(() => omegaWorkforceTasks.id, { onDelete: "cascade" }),
  agentDbId: integer("agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  reviewDbId: integer("review_db_id").references(() => omegaWorkforceReviews.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("omega_workforce_events_user_idx").on(t.userId, t.createdAt),
  index("omega_workforce_events_task_idx").on(t.taskDbId, t.createdAt),
  index("omega_workforce_events_type_idx").on(t.eventType, t.createdAt),
]);
