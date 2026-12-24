import { pgTable, serial, text, integer, timestamp, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";

export interface CustomIntegrationAuth {
  type: "none" | "bearer" | "header" | "query";
  /** Header or query parameter name for "header" / "query". */
  name?: string;
  /** The owner's saved credential (user_credentials.credential_key) holding the secret. */
  credentialKey?: string;
}

export interface CustomIntegrationAction {
  name: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path under baseUrl; {param} placeholders are filled from call params. */
  path: string;
  description: string;
  /** Call params sent as query string. */
  query?: string[];
  /** Policy kind for ASH Control; defaults to connect_service for GET and publish otherwise. */
  kind?: "connect_service" | "publish" | "email_customers" | "spend" | "delete" | "build";
  /** Optional fixed per-action server override under the same declarative package constraints. */
  baseUrl?: string;
}

export interface CustomIntegrationTest {
  ok: boolean;
  action: string;
  status: number | null;
  detail: string;
  at: string;
}

// A declarative API integration ASH (or the owner) defines from a provider's docs. Only declared
// actions on the declared host can run; it must pass a read-only sandbox test and be approved by
// the owner before use. Editing it sends it back to draft.
export const customIntegrationsTable = pgTable("custom_integrations", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  docsUrl: text("docs_url"),
  baseUrl: text("base_url").notNull(),
  auth: jsonb("auth").$type<CustomIntegrationAuth>().notNull(),
  actions: jsonb("actions").$type<CustomIntegrationAction[]>().notNull(),
  capabilities: jsonb("capabilities").$type<string[]>().notNull().default([]),
  status: text("status").notNull().default("draft"),
  version: integer("version").notNull().default(1),
  packageDigest: text("package_digest").notNull().default(""),
  sourceEvidence: jsonb("source_evidence").$type<Record<string, unknown>>(),
  lastTest: jsonb("last_test").$type<CustomIntegrationTest>(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("custom_integrations_account_key_idx").on(t.userId, t.key).where(sql`${t.businessId} is null`),
  uniqueIndex("custom_integrations_business_key_idx").on(t.userId, t.businessId, t.key).where(sql`${t.businessId} is not null`),
  index("custom_integrations_business_idx").on(t.businessId),
]);

export const customIntegrationVersionsTable = pgTable("custom_integration_versions", {
  id: serial("id").primaryKey(),
  integrationId: integer("integration_id").notNull().references(() => customIntegrationsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
  packageDigest: text("package_digest").notNull(),
  sourceEvidence: jsonb("source_evidence").$type<Record<string, unknown>>(),
  rollbackOfVersion: integer("rollback_of_version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("custom_integration_versions_integration_version_idx").on(t.integrationId, t.version),
  index("custom_integration_versions_user_idx").on(t.userId),
]);

export type CustomIntegration = typeof customIntegrationsTable.$inferSelect;
export type CustomIntegrationVersion = typeof customIntegrationVersionsTable.$inferSelect;
