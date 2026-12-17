import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { deviceIdentities } from "./device_lifecycle";

// Phase 21 scoped local-control foundation. These tables model explicit
// pairing, least-capability agents, user-visible control jobs, cancellation,
// emergency stop state, and audit history. They do not grant unrestricted
// shell, file, credential, or input control.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const deviceControlStates = pgTable("device_control_states", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  halted: boolean("halted").notNull().default(false),
  haltReason: text("halt_reason"),
  haltedAt: timestamp("halted_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("device_control_states_user_uidx").on(t.userId),
]);

export const deviceControlPairingCodes = pgTable("device_control_pairing_codes", {
  id: serial("id").primaryKey(),
  codeHash: text("code_hash").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("device_control_pairing_user_idx").on(t.userId, t.deviceDbId),
  uniqueIndex("device_control_pairing_hash_uidx").on(t.codeHash),
]);

export const deviceControlAgents = pgTable("device_control_agents", {
  id: serial("id").primaryKey(),
  agentId: text("agent_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  status: text("status").notNull().default("active"),
  secretHash: text("secret_hash").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  pairedAt: timestamp("paired_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("device_control_agents_user_idx").on(t.userId),
  index("device_control_agents_device_idx").on(t.deviceDbId),
  uniqueIndex("device_control_agents_id_uidx").on(t.agentId),
  uniqueIndex("device_control_agents_secret_uidx").on(t.secretHash),
]);

export const deviceControlSessions = pgTable("device_control_sessions", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  agentDbId: integer("agent_db_id").references(() => deviceControlAgents.id, { onDelete: "set null" }),
  accessLevel: integer("access_level").notNull().default(0),
  status: text("status").notNull().default("active"),
  currentActivity: jsonb("current_activity").notNull().default({}),
  reconnectCount: integer("reconnect_count").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  terminatedAt: timestamp("terminated_at", { withTimezone: true }),
  terminationReason: text("termination_reason"),
  metadata: jsonb("metadata").notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull(),
  ...timestamps,
}, (t) => [
  index("device_control_sessions_user_idx").on(t.userId, t.status),
  index("device_control_sessions_device_idx").on(t.deviceDbId, t.status),
  index("device_control_sessions_business_idx").on(t.userId, t.businessId),
  uniqueIndex("device_control_sessions_id_uidx").on(t.sessionId),
  uniqueIndex("device_control_sessions_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceControlJobs = pgTable("device_control_jobs", {
  id: serial("id").primaryKey(),
  jobId: text("job_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  agentDbId: integer("agent_db_id").references(() => deviceControlAgents.id, { onDelete: "set null" }),
  sessionDbId: integer("session_db_id").references(() => deviceControlSessions.id, { onDelete: "set null" }),
  actionType: text("action_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  businessContext: jsonb("business_context"),
  status: text("status").notNull().default("queued"),
  createdBy: text("created_by").notNull().default("user"),
  riskLevel: text("risk_level").notNull().default("low"),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  result: jsonb("result"),
  error: text("error"),
  idempotencyKey: text("idempotency_key").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("device_control_jobs_user_idx").on(t.userId),
  index("device_control_jobs_business_idx").on(t.userId, t.businessId),
  index("device_control_jobs_device_status_idx").on(t.deviceDbId, t.status),
  index("device_control_jobs_agent_idx").on(t.agentDbId),
  index("device_control_jobs_session_idx").on(t.sessionDbId, t.status),
  uniqueIndex("device_control_jobs_id_uidx").on(t.jobId),
  uniqueIndex("device_control_jobs_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceControlAuditEvents = pgTable("device_control_audit_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  jobDbId: integer("job_db_id").references(() => deviceControlJobs.id, { onDelete: "set null" }),
  agentDbId: integer("agent_db_id").references(() => deviceControlAgents.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("device_control_audit_user_idx").on(t.userId, t.createdAt),
  index("device_control_audit_job_idx").on(t.jobDbId, t.createdAt),
  index("device_control_audit_agent_idx").on(t.agentDbId, t.createdAt),
]);


export const deviceControlPermissionProfiles = pgTable("device_control_permission_profiles", {
  id: serial("id").primaryKey(),
  profileId: text("profile_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  accessLevel: integer("access_level").notNull().default(0),
  permissions: jsonb("permissions").notNull().default({}),
  allowedApplications: jsonb("allowed_applications").notNull().default([]),
  allowedFolders: jsonb("allowed_folders").notNull().default([]),
  allowedDomains: jsonb("allowed_domains").notNull().default([]),
  businessAssignments: jsonb("business_assignments").notNull().default([]),
  projectAssignments: jsonb("project_assignments").notNull().default([]),
  readOnly: boolean("read_only").notNull().default(false),
  requireInteractiveApproval: boolean("require_interactive_approval").notNull().default(true),
  maxSessionMinutes: integer("max_session_minutes"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revision: integer("revision").notNull().default(0),
  metadata: jsonb("metadata").notNull().default({}),
  idempotencyKey: text("idempotency_key"),
  ...timestamps,
}, (t) => [
  index("device_control_permissions_user_idx").on(t.userId),
  uniqueIndex("device_control_permissions_device_uidx").on(t.deviceDbId),
  uniqueIndex("device_control_permissions_id_uidx").on(t.profileId),
  uniqueIndex("device_control_permissions_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceControlApprovalRequests = pgTable("device_control_approval_requests", {
  id: serial("id").primaryKey(),
  approvalId: text("approval_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  jobDbId: integer("job_db_id").references(() => deviceControlJobs.id, { onDelete: "cascade" }),
  actionType: text("action_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  payloadHash: text("payload_hash").notNull(),
  riskLevel: text("risk_level").notNull().default("low"),
  status: text("status").notNull().default("pending"),
  requestedBy: text("requested_by").notNull().default("user"),
  reason: text("reason"),
  decisionReason: text("decision_reason"),
  decisionIdempotencyKey: text("decision_idempotency_key"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  ...timestamps,
}, (t) => [
  index("device_control_approvals_user_idx").on(t.userId, t.status),
  index("device_control_approvals_device_idx").on(t.deviceDbId, t.status),
  index("device_control_approvals_job_idx").on(t.jobDbId),
  uniqueIndex("device_control_approvals_id_uidx").on(t.approvalId),
  uniqueIndex("device_control_approvals_idem_uidx").on(t.userId, t.idempotencyKey),
]);

export const deviceControlCapabilityManifests = pgTable("device_control_capability_manifests", {
  id: serial("id").primaryKey(),
  manifestId: text("manifest_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deviceDbId: integer("device_db_id").notNull().references(() => deviceIdentities.id, { onDelete: "cascade" }),
  agentDbId: integer("agent_db_id").references(() => deviceControlAgents.id, { onDelete: "set null" }),
  osType: text("os_type"),
  osVersion: text("os_version"),
  deviceType: text("device_type"),
  agentVersion: text("agent_version"),
  capabilities: jsonb("capabilities").notNull().default({}),
  supportedActions: jsonb("supported_actions").notNull().default([]),
  unsupportedActions: jsonb("unsupported_actions").notNull().default([]),
  health: jsonb("health").notNull().default({}),
  reportedAt: timestamp("reported_at", { withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
}, (t) => [
  index("device_control_capabilities_user_idx").on(t.userId),
  uniqueIndex("device_control_capabilities_device_uidx").on(t.deviceDbId),
  uniqueIndex("device_control_capabilities_id_uidx").on(t.manifestId),
]);
