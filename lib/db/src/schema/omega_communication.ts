import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { omegaWorkforceAgents, omegaWorkforceTasks } from "./omega_workforce";

// Phase 39 ASH-OMEGA service communication and owner-control evidence.
// Runtime transport remains the Phase 25 durable job substrate; these tables
// persist authenticated service identity, versioned communication requests,
// report/permission evidence and circuit-breaker state.

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const omegaServiceIdentities = pgTable("omega_service_identities", {
  id: serial("id").primaryKey(),
  identityId: text("identity_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  serviceKey: text("service_key").notNull(),
  displayName: text("display_name").notNull(),
  contractVersion: text("contract_version").notNull(),
  scopes: jsonb("scopes").notNull().default([]),
  status: text("status").notNull().default("active"),
  assertionFingerprint: text("assertion_fingerprint").notNull(),
  lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_service_identities_identity_uidx").on(t.identityId),
  uniqueIndex("omega_service_identities_user_service_uidx").on(t.userId, t.serviceKey),
  index("omega_service_identities_user_status_idx").on(t.userId, t.status),
]);

export const omegaCommunicationRequests = pgTable("omega_communication_requests", {
  id: serial("id").primaryKey(),
  requestId: text("request_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  sourceService: text("source_service").notNull(),
  targetService: text("target_service").notNull(),
  contractVersion: text("contract_version").notNull(),
  requestType: text("request_type").notNull(),
  status: text("status").notNull().default("accepted"),
  priority: integer("priority").notNull().default(50),
  taskDbId: integer("task_db_id").references(() => omegaWorkforceTasks.id, { onDelete: "set null" }),
  agentDbId: integer("agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  payload: jsonb("payload").notNull().default({}),
  response: jsonb("response").notNull().default({}),
  payloadHash: text("payload_hash").notNull(),
  assertionFingerprint: text("assertion_fingerprint").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  timeoutMs: integer("timeout_ms").notNull().default(30000),
  retryCount: integer("retry_count").notNull().default(0),
  maxRetries: integer("max_retries").notNull().default(2),
  deadlineAt: timestamp("deadline_at", { withTimezone: true }),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  error: text("error"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_communication_requests_request_uidx").on(t.requestId),
  uniqueIndex("omega_communication_requests_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("omega_communication_requests_user_status_idx").on(t.userId, t.status),
  index("omega_communication_requests_task_idx").on(t.taskDbId),
  index("omega_communication_requests_type_idx").on(t.userId, t.requestType, t.createdAt),
  index("omega_communication_requests_deadline_idx").on(t.status, t.deadlineAt),
]);

export const omegaCommunicationEvents = pgTable("omega_communication_events", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  requestDbId: integer("request_db_id").references(() => omegaCommunicationRequests.id, { onDelete: "cascade" }),
  taskDbId: integer("task_db_id").references(() => omegaWorkforceTasks.id, { onDelete: "cascade" }),
  agentDbId: integer("agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  serviceKey: text("service_key").notNull(),
  eventType: text("event_type").notNull(),
  severity: text("severity").notNull().default("info"),
  message: text("message").notNull(),
  payload: jsonb("payload").notNull().default({}),
  payloadHash: text("payload_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("omega_communication_events_event_uidx").on(t.eventId),
  index("omega_communication_events_user_idx").on(t.userId, t.createdAt),
  index("omega_communication_events_request_idx").on(t.requestDbId, t.createdAt),
  index("omega_communication_events_task_idx").on(t.taskDbId, t.createdAt),
  index("omega_communication_events_type_idx").on(t.eventType, t.createdAt),
]);

export const omegaPermissionRequests = pgTable("omega_permission_requests", {
  id: serial("id").primaryKey(),
  permissionRequestId: text("permission_request_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  agentDbId: integer("agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  taskDbId: integer("task_db_id").references(() => omegaWorkforceTasks.id, { onDelete: "set null" }),
  permissionScope: text("permission_scope").notNull(),
  action: text("action").notNull(),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  payload: jsonb("payload").notNull().default({}),
  payloadHash: text("payload_hash").notNull(),
  decision: text("decision"),
  decisionReason: text("decision_reason"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_permission_requests_permission_uidx").on(t.permissionRequestId),
  uniqueIndex("omega_permission_requests_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("omega_permission_requests_user_status_idx").on(t.userId, t.status),
  index("omega_permission_requests_agent_idx").on(t.agentDbId),
  index("omega_permission_requests_task_idx").on(t.taskDbId),
]);

export const omegaCircuitBreakers = pgTable("omega_circuit_breakers", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  servicePair: text("service_pair").notNull(),
  state: text("state").notNull().default("closed"),
  failureCount: integer("failure_count").notNull().default(0),
  successCount: integer("success_count").notNull().default(0),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  cooldownUntil: timestamp("cooldown_until", { withTimezone: true }),
  lastError: text("last_error"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_circuit_breakers_user_pair_uidx").on(t.userId, t.servicePair),
  index("omega_circuit_breakers_user_state_idx").on(t.userId, t.state),
]);
