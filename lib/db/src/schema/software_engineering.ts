import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { businessProjects } from "./unified_workspace";
import { factoryBuilds } from "./software_factory";

// Phase 29 professional software engineering: governed workspaces, typed
// operations, immutable evidence artifacts and append-only lifecycle events.
// Workspace files stay inside server-managed roots; operation rows are the
// durable audit record even when a child process or preview is ephemeral.

export const engineeringWorkspaces = pgTable("engineering_workspaces", {
  id: serial("id").primaryKey(),
  workspaceKey: text("workspace_key").notNull().unique(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  projectId: integer("project_id").references(() => businessProjects.id, { onDelete: "cascade" }),
  factoryBuildId: integer("factory_build_id").references(() => factoryBuilds.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  repositoryUrl: text("repository_url"),
  branchName: text("branch_name").notNull().default("ash/engineering"),
  rootPath: text("root_path").notNull(),
  status: text("status").notNull().default("active"),
  lifecyclePhase: text("lifecycle_phase").notNull().default("understand"),
  networkPolicy: text("network_policy").notNull().default("isolated"),
  sandboxPolicy: jsonb("sandbox_policy").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("engineering_workspaces_user_idx").on(t.userId),
  index("engineering_workspaces_business_idx").on(t.businessId),
  index("engineering_workspaces_build_idx").on(t.factoryBuildId),
  index("engineering_workspaces_status_idx").on(t.status),
]);

export const engineeringOperations = pgTable("engineering_operations", {
  id: serial("id").primaryKey(),
  operationKey: text("operation_key").notNull().unique(),
  workspaceId: integer("workspace_id").notNull().references(() => engineeringWorkspaces.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  operationType: text("operation_type").notNull(),
  status: text("status").notNull().default("running"),
  input: jsonb("input").notNull().default({}),
  output: jsonb("output").notNull().default({}),
  error: text("error"),
  idempotencyKey: text("idempotency_key"),
  inputDigest: text("input_digest").notNull(),
  outputDigest: text("output_digest"),
  timeoutMs: integer("timeout_ms"),
  exitCode: integer("exit_code"),
  durationMs: integer("duration_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (t) => [
  index("engineering_operations_workspace_idx").on(t.workspaceId),
  index("engineering_operations_user_idx").on(t.userId),
  index("engineering_operations_type_idx").on(t.operationType),
  uniqueIndex("engineering_operations_workspace_idempotency_idx").on(t.workspaceId, t.idempotencyKey),
]);

export const engineeringArtifacts = pgTable("engineering_artifacts", {
  id: serial("id").primaryKey(),
  workspaceId: integer("workspace_id").notNull().references(() => engineeringWorkspaces.id, { onDelete: "cascade" }),
  operationId: integer("operation_id").references(() => engineeringOperations.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  artifactType: text("artifact_type").notNull(),
  name: text("name").notNull(),
  digest: text("digest").notNull(),
  content: jsonb("content").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("engineering_artifacts_workspace_idx").on(t.workspaceId),
  index("engineering_artifacts_operation_idx").on(t.operationId),
  index("engineering_artifacts_type_idx").on(t.artifactType),
]);

export const engineeringEvents = pgTable("engineering_events", {
  id: serial("id").primaryKey(),
  workspaceId: integer("workspace_id").notNull().references(() => engineeringWorkspaces.id, { onDelete: "cascade" }),
  operationId: integer("operation_id").references(() => engineeringOperations.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  severity: text("severity").notNull().default("info"),
  summary: text("summary").notNull(),
  details: jsonb("details").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("engineering_events_workspace_idx").on(t.workspaceId),
  index("engineering_events_operation_idx").on(t.operationId),
  index("engineering_events_user_idx").on(t.userId),
]);
