import { pgTable, serial, text, integer, timestamp, jsonb, index, uniqueIndex, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { systemInstancesTable } from "./system_instances";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

export const runtimeWorkersTable = pgTable("runtime_workers", {
  id: serial("id").primaryKey(),
  workerId: text("worker_id").notNull(),
  workerKind: text("worker_kind").notNull().default("runtime"),
  hostname: text("hostname"),
  processId: integer("process_id"),
  status: text("status").notNull().default("active"),
  capacity: integer("capacity").notNull().default(1),
  metadata: jsonb("metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("runtime_workers_worker_id_uidx").on(t.workerId),
  index("runtime_workers_kind_status_idx").on(t.workerKind, t.status),
  index("runtime_workers_heartbeat_idx").on(t.lastHeartbeatAt),
]);

export const runtimeJobsTable = pgTable("runtime_jobs", {
  id: serial("id").primaryKey(),
  jobId: text("job_id").notNull().unique(),
  systemInstanceId: integer("system_instance_id")
    .references(() => systemInstancesTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "set null" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  jobType: text("job_type").notNull(),
  status: text("status").notNull().default("queued"),
  priority: integer("priority").notNull().default(10),
  payload: jsonb("payload"),
  result: jsonb("result"),
  attempt: integer("attempt").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  error: text("error"),
  // Counts self-healing requeues specifically (distinct from `attempt`,
  // which retryFailedJob() resets to 0 on each requeue so the worker's
  // normal per-run retry/backoff logic re-runs fresh). This field is never
  // reset, so self-healing can bound itself to one requeue per job and
  // escalate to Pending Approval instead of looping forever.
  selfHealRetryCount: integer("self_heal_retry_count").notNull().default(0),
  ownerWorkerId: text("owner_worker_id").references(() => runtimeWorkersTable.workerId, { onDelete: "set null" }),
  claimToken: text("claim_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
  idempotencyScope: text("idempotency_scope"),
  idempotencyKey: text("idempotency_key"),
  checkpoint: jsonb("checkpoint").notNull().default({}),
  progress: integer("progress").notNull().default(0),
  cancellationRequested: boolean("cancellation_requested").notNull().default(false),
  pausedFromStatus: text("paused_from_status"),
  timeoutMs: integer("timeout_ms"),
  deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
  runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
  queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("runtime_jobs_status_run_after_idx").on(t.status, t.runAfter),
  index("runtime_jobs_instance_id_idx").on(t.systemInstanceId),
  index("runtime_jobs_user_idx").on(t.userId),
  index("runtime_jobs_business_idx").on(t.businessId),
  index("runtime_jobs_owner_worker_idx").on(t.ownerWorkerId),
  index("runtime_jobs_lease_idx").on(t.status, t.leaseExpiresAt),
  uniqueIndex("runtime_jobs_idem_uidx").on(t.idempotencyScope, t.jobType, t.idempotencyKey),
]);

export const runtimeJobDependenciesTable = pgTable("runtime_job_dependencies", {
  id: serial("id").primaryKey(),
  jobDbId: integer("job_db_id").notNull().references(() => runtimeJobsTable.id, { onDelete: "cascade" }),
  dependsOnJobDbId: integer("depends_on_job_db_id").notNull().references(() => runtimeJobsTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("runtime_job_dependencies_pair_uidx").on(t.jobDbId, t.dependsOnJobDbId),
  index("runtime_job_dependencies_dependency_idx").on(t.dependsOnJobDbId),
]);

export const runtimeJobEventsTable = pgTable("runtime_job_events", {
  id: serial("id").primaryKey(),
  jobDbId: integer("job_db_id").notNull().references(() => runtimeJobsTable.id, { onDelete: "cascade" }),
  workerDbId: integer("worker_db_id").references(() => runtimeWorkersTable.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  message: text("message"),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("runtime_job_events_job_idx").on(t.jobDbId, t.createdAt),
  index("runtime_job_events_type_idx").on(t.eventType, t.createdAt),
]);

export const runtimeJobDeadLettersTable = pgTable("runtime_job_dead_letters", {
  id: serial("id").primaryKey(),
  jobDbId: integer("job_db_id").notNull().references(() => runtimeJobsTable.id, { onDelete: "cascade" }),
  jobId: text("job_id").notNull(),
  jobType: text("job_type").notNull(),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "set null" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  payload: jsonb("payload"),
  error: text("error"),
  attempt: integer("attempt").notNull(),
  maxAttempts: integer("max_attempts").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  replayedJobId: text("replayed_job_id"),
  failedAt: timestamp("failed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("runtime_job_dead_letters_job_uidx").on(t.jobDbId),
  index("runtime_job_dead_letters_user_idx").on(t.userId, t.failedAt),
  index("runtime_job_dead_letters_business_idx").on(t.businessId, t.failedAt),
  index("runtime_job_dead_letters_type_idx").on(t.jobType, t.failedAt),
]);

export const insertRuntimeJobSchema = createInsertSchema(runtimeJobsTable).omit({
  id: true, queuedAt: true, updatedAt: true,
});
export type InsertRuntimeJob = z.infer<typeof insertRuntimeJobSchema>;
export type RuntimeJob = typeof runtimeJobsTable.$inferSelect;
export type RuntimeWorker = typeof runtimeWorkersTable.$inferSelect;
export type RuntimeJobEvent = typeof runtimeJobEventsTable.$inferSelect;
export type RuntimeJobDependency = typeof runtimeJobDependenciesTable.$inferSelect;
export type RuntimeJobDeadLetter = typeof runtimeJobDeadLettersTable.$inferSelect;
