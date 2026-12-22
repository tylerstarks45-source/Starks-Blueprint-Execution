import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { businessWorkspaces } from "./unified_workspace";

export const nexusComputeSecurityPolicies = pgTable("nexus_compute_security_policies", {
  id: serial("id").primaryKey(),
  policyId: text("policy_id").notNull(),
  scopeKey: text("scope_key").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "cascade" }),
  sessionRetentionDays: integer("session_retention_days").notNull().default(30),
  artifactRetentionDays: integer("artifact_retention_days").notNull().default(90),
  viewportRecordingRetentionDays: integer("viewport_recording_retention_days").notNull().default(30),
  eventRetentionDays: integer("event_retention_days").notNull().default(90),
  preserveApprovedArtifacts: boolean("preserve_approved_artifacts").notNull().default(true),
  dataClassification: text("data_classification").notNull().default("private_customer_business_data"),
  networkPolicy: jsonb("network_policy").notNull().default({}),
  promptInjectionPolicy: jsonb("prompt_injection_policy").notNull().default({}),
  computePermissions: jsonb("compute_permissions").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  updatedByUserId: integer("updated_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("nexus_compute_security_policies_policy_uidx").on(t.policyId),
  uniqueIndex("nexus_compute_security_policies_scope_uidx").on(t.scopeKey),
  index("nexus_compute_security_policies_user_idx").on(t.userId, t.businessId, t.workspaceId),
]);

export const nexusComputeAccountRestrictions = pgTable("nexus_compute_account_restrictions", {
  id: serial("id").primaryKey(),
  restrictionId: text("restriction_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("active"),
  concurrentComputerLimit: integer("concurrent_computer_limit"),
  spendBlocked: boolean("spend_blocked").notNull().default(false),
  reason: text("reason").notNull().default(""),
  metadata: jsonb("metadata").notNull().default({}),
  createdByUserId: integer("created_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  updatedByUserId: integer("updated_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("nexus_compute_account_restrictions_restriction_uidx").on(t.restrictionId),
  uniqueIndex("nexus_compute_account_restrictions_user_uidx").on(t.userId),
  index("nexus_compute_account_restrictions_status_idx").on(t.status, t.updatedAt),
]);

export type NexusComputeSecurityPolicy = typeof nexusComputeSecurityPolicies.$inferSelect;
export type NexusComputeAccountRestriction = typeof nexusComputeAccountRestrictions.$inferSelect;
