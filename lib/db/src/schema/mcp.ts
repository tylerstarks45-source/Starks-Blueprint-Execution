import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
};

/** Governed MCP server registration. Command/argument configuration is owner-reviewed
 * before the first sandboxed process launch; credential bindings store references only. */
export const mcpServers = pgTable("mcp_servers", {
  id: serial("id").primaryKey(),
  serverId: text("server_id").notNull(),
  serverKey: text("server_key").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  transport: text("transport").notNull().default("stdio"), // stdio; remote transports remain unsupported until separately verified
  command: text("command").notNull(),
  args: jsonb("args").notNull().default([]),
  credentialBindings: jsonb("credential_bindings").notNull().default([]), // [{envVar,credentialKey}] references only, never values
  configDigest: text("config_digest").notNull(),
  approvedConfigDigest: text("approved_config_digest"),
  approvedCredentialFingerprint: text("approved_credential_fingerprint"),
  status: text("status").notNull().default("registered"), // registered|config_approved|discovered|review_required|degraded|revoked
  configApprovedByUserId: integer("config_approved_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  configApprovedAt: timestamp("config_approved_at", { withTimezone: true }),
  protocolVersion: text("protocol_version"),
  serverName: text("server_name"),
  serverVersion: text("server_version"),
  serverInstructions: text("server_instructions"),
  capabilities: jsonb("capabilities").notNull().default({}),
  identityDigest: text("identity_digest"),
  trustedIdentityDigest: text("trusted_identity_digest"),
  identityReviewRequired: boolean("identity_review_required").notNull().default(false),
  toolDefinitionsDigest: text("tool_definitions_digest"),
  discoveryStatus: text("discovery_status").notNull().default("not_started"), // not_started|completed|failed
  healthStatus: text("health_status").notNull().default("unknown"), // unknown|healthy|degraded|unhealthy
  availability: jsonb("availability").notNull().default({}),
  sandboxProfile: jsonb("sandbox_profile").notNull().default({}),
  lastDiscoveredAt: timestamp("last_discovered_at", { withTimezone: true }),
  lastHealthCheckAt: timestamp("last_health_check_at", { withTimezone: true }),
  lastError: text("last_error"),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("mcp_servers_server_uidx").on(t.serverId),
  uniqueIndex("mcp_servers_user_key_uidx").on(t.userId, t.serverKey),
  index("mcp_servers_user_status_idx").on(t.userId, t.status),
]);

/** Versioned/pinned MCP tool definitions discovered from an approved server configuration. */
export const mcpToolDefinitions = pgTable("mcp_tool_definitions", {
  id: serial("id").primaryKey(),
  toolDefinitionId: text("tool_definition_id").notNull(),
  serverDbId: integer("server_db_id").notNull().references(() => mcpServers.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  toolName: text("tool_name").notNull(),
  description: text("description").notNull().default(""),
  inputSchema: jsonb("input_schema").notNull().default({}),
  annotations: jsonb("annotations").notNull().default({}),
  definitionHash: text("definition_hash").notNull(),
  approvedDefinitionHash: text("approved_definition_hash"),
  status: text("status").notNull().default("discovered"), // discovered|approved|quarantined|rejected|changed|removed
  riskFindings: jsonb("risk_findings").notNull().default([]),
  approvalRequiredReason: text("approval_required_reason").notNull().default(""),
  approvedByUserId: integer("approved_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  successCount: integer("success_count").notNull().default(0),
  failureCount: integer("failure_count").notNull().default(0),
  lastSuccessfulExecutionAt: timestamp("last_successful_execution_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  changedAt: timestamp("changed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("mcp_tool_definitions_tool_uidx").on(t.toolDefinitionId),
  uniqueIndex("mcp_tool_definitions_server_name_uidx").on(t.serverDbId, t.toolName),
  index("mcp_tool_definitions_user_status_idx").on(t.userId, t.status),
]);

/** Audited controlled MCP execution. Raw arguments are not stored; only hashes,
 * bounded redacted snapshots, policy evidence and redacted results are retained. */
export const mcpExecutions = pgTable("mcp_executions", {
  id: serial("id").primaryKey(),
  executionId: text("execution_id").notNull(),
  serverDbId: integer("server_db_id").notNull().references(() => mcpServers.id, { onDelete: "cascade" }),
  toolDefinitionDbId: integer("tool_definition_db_id").notNull().references(() => mcpToolDefinitions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  toolName: text("tool_name").notNull(),
  status: text("status").notNull().default("running"), // running|completed|failed|denied|timeout
  argumentsHash: text("arguments_hash").notNull(),
  argumentsRedacted: jsonb("arguments_redacted").notNull().default({}),
  permissionMapping: jsonb("permission_mapping").notNull().default({}),
  result: jsonb("result").notNull().default({}),
  error: text("error"),
  durationMs: integer("duration_ms"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("mcp_executions_execution_uidx").on(t.executionId),
  index("mcp_executions_user_idx").on(t.userId, t.status),
  index("mcp_executions_server_idx").on(t.serverDbId, t.status),
]);

/** Immutable lifecycle/audit records for governed MCP operation. */
export const mcpAuditEvents = pgTable("mcp_audit_events", {
  id: serial("id").primaryKey(),
  auditEventId: text("audit_event_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  serverDbId: integer("server_db_id").references(() => mcpServers.id, { onDelete: "cascade" }),
  toolDefinitionDbId: integer("tool_definition_db_id").references(() => mcpToolDefinitions.id, { onDelete: "set null" }),
  executionDbId: integer("execution_db_id").references(() => mcpExecutions.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  severity: text("severity").notNull().default("info"),
  summary: text("summary").notNull(),
  details: jsonb("details").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("mcp_audit_events_event_uidx").on(t.auditEventId),
  index("mcp_audit_events_user_idx").on(t.userId, t.eventType),
  index("mcp_audit_events_server_idx").on(t.serverDbId, t.eventType),
]);

export type McpServer = typeof mcpServers.$inferSelect;
export type McpToolDefinition = typeof mcpToolDefinitions.$inferSelect;
export type McpExecution = typeof mcpExecutions.$inferSelect;
export type McpAuditEvent = typeof mcpAuditEvents.$inferSelect;
