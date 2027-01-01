import { sql } from "drizzle-orm";
import { pgTable, serial, text, integer, timestamp, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

// Canonical platform-capability governance registry. This is intentionally distinct from
// capability_registry in capability_planning, which stores per-business readiness summaries.
export const canonicalCapabilitiesTable = pgTable("canonical_capabilities", {
  id: serial("id").primaryKey(),
  canonicalId: text("canonical_id").notNull(),
  recordType: text("record_type").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  originalProgram: text("original_program").notNull().default(""),
  authoritativeOwner: text("authoritative_owner").notNull().default(""),
  responsibleBrainOrSystem: text("responsible_brain_or_system").notNull().default(""),
  implementationEntryPoints: jsonb("implementation_entry_points").$type<string[]>().notNull().default([]),
  consumingBrains: jsonb("consuming_brains").$type<string[]>().notNull().default([]),
  ashTools: jsonb("ash_tools").$type<string[]>().notNull().default([]),
  apiOperations: jsonb("api_operations").$type<Array<string | { endpointId?: string; operationId?: string; source?: unknown }>>().notNull().default([]),
  requiredPermissions: jsonb("required_permissions").$type<string[]>().notNull().default([]),
  modelRequirements: jsonb("model_requirements").$type<Record<string, unknown>>().notNull().default({}),
  databaseDependencies: jsonb("database_dependencies").$type<string[]>().notNull().default([]),
  workerDependencies: jsonb("worker_dependencies").$type<string[]>().notNull().default([]),
  resourceAccountingRequirements: jsonb("resource_accounting_requirements").$type<Record<string, unknown>>().notNull().default({}),
  operationalMaturity: text("operational_maturity").notNull().default("implemented_unverified"),
  controlledEvidence: jsonb("controlled_evidence").$type<string[]>().notNull().default([]),
  liveEvidence: jsonb("live_evidence").$type<string[]>().notNull().default([]),
  knownLimitations: jsonb("known_limitations").$type<string[]>().notNull().default([]),
  frontendIntegrationRequirements: jsonb("frontend_integration_requirements").$type<string[]>().notNull().default([]),
  sourceIdentity: jsonb("source_identity").$type<Record<string, unknown>>().notNull().default({}),
  version: text("version").notNull().default("reconciliation/v1"),
  sourceHash: text("source_hash").notNull().default(""),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("canonical_capabilities_canonical_id_uidx").on(t.canonicalId),
  index("canonical_capabilities_record_type_idx").on(t.recordType, t.status),
  index("canonical_capabilities_owner_idx").on(t.authoritativeOwner),
  index("canonical_capabilities_name_idx").on(t.name),
]);

export const canonicalCapabilityAliasesTable = pgTable("canonical_capability_aliases", {
  id: serial("id").primaryKey(),
  canonicalCapabilityDbId: integer("canonical_capability_db_id").notNull().references(() => canonicalCapabilitiesTable.id, { onDelete: "cascade" }),
  canonicalId: text("canonical_id").notNull(),
  alias: text("alias").notNull(),
  sourceProgram: text("source_program").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("canonical_capability_aliases_pair_uidx").on(t.canonicalId, t.alias),
  index("canonical_capability_aliases_alias_idx").on(t.alias),
  index("canonical_capability_aliases_canonical_idx").on(t.canonicalId),
]);

export const capabilityReuseDecisionsTable = pgTable("capability_reuse_decisions", {
  id: serial("id").primaryKey(),
  decisionId: text("decision_id").notNull(),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  requester: text("requester").notNull().default("ash"),
  objective: text("objective").notNull().default(""),
  proposedCapabilityName: text("proposed_capability_name").notNull(),
  canonicalCapabilityDbId: integer("canonical_capability_db_id").references(() => canonicalCapabilitiesTable.id, { onDelete: "set null" }),
  canonicalId: text("canonical_id"),
  outcome: text("outcome").notNull(),
  rationale: text("rationale").notNull().default(""),
  similarityScoreBasisPoints: integer("similarity_score_basis_points").notNull().default(0),
  searchEvidence: jsonb("search_evidence").$type<Record<string, unknown>>().notNull().default({}),
  newImplementationReason: text("new_implementation_reason").notNull().default(""),
  idempotencyKey: text("idempotency_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("capability_reuse_decisions_decision_id_uidx").on(t.decisionId),
  uniqueIndex("capability_reuse_decisions_user_idem_uidx").on(t.userId, t.idempotencyKey),
  uniqueIndex("capability_reuse_decisions_null_user_idem_uidx").on(t.idempotencyKey).where(sql`${t.userId} is null and ${t.idempotencyKey} is not null`),
  index("capability_reuse_decisions_user_idx").on(t.userId, t.createdAt),
  index("capability_reuse_decisions_outcome_idx").on(t.outcome),
]);

export const canonicalCapabilityRegistryEventsTable = pgTable("canonical_capability_registry_events", {
  id: serial("id").primaryKey(),
  eventType: text("event_type").notNull(),
  actor: text("actor").notNull().default("system"),
  canonicalCapabilityDbId: integer("canonical_capability_db_id").references(() => canonicalCapabilitiesTable.id, { onDelete: "set null" }),
  canonicalId: text("canonical_id"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("canonical_capability_registry_events_type_idx").on(t.eventType, t.createdAt),
  index("canonical_capability_registry_events_canonical_idx").on(t.canonicalId, t.createdAt),
]);

export type CanonicalCapability = typeof canonicalCapabilitiesTable.$inferSelect;
export type CanonicalCapabilityAlias = typeof canonicalCapabilityAliasesTable.$inferSelect;
export type CapabilityReuseDecision = typeof capabilityReuseDecisionsTable.$inferSelect;
export type CanonicalCapabilityRegistryEvent = typeof canonicalCapabilityRegistryEventsTable.$inferSelect;
