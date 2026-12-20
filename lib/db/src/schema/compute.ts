import { pgTable, serial, text, integer, bigint, timestamp, jsonb, index, uniqueIndex, boolean } from "drizzle-orm/pg-core";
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
  profileKey: text("profile_key").notNull(),
  state: text("state").notNull().default("intent_created"),
  controlOwner: text("control_owner").notNull().default("ash"),
  providerId: text("provider_id"),
  providerComputerId: text("provider_computer_id"),
  providerState: text("provider_state"),
  providerReference: jsonb("provider_reference").notNull().default({}),
  resourceSpec: jsonb("resource_spec").notNull().default({}),
  maximumAuthorizedCostMicros: bigint("maximum_authorized_cost_micros", { mode: "number" }).notNull().default(0),
  shutdownAllowanceMicros: bigint("shutdown_allowance_micros", { mode: "number" }).notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull(),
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

export const insertComputeSessionSchema = createInsertSchema(computeSessionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertComputeSession = z.infer<typeof insertComputeSessionSchema>;
export type ComputeSession = typeof computeSessionsTable.$inferSelect;
export type ComputeSessionEvent = typeof computeSessionEventsTable.$inferSelect;
export type ComputeSessionAction = typeof computeSessionActionsTable.$inferSelect;
export type ComputeSessionArtifact = typeof computeSessionArtifactsTable.$inferSelect;
