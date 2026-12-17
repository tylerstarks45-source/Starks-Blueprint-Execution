import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { businessesTable } from "./businesses";
import { usersTable } from "./users";

export const BUSINESS_IMPORT_CATEGORIES = [
  "websites",
  "applications",
  "repositories",
  "hosting",
  "domains",
  "databases",
  "products",
  "services",
  "payment_providers",
  "revenue_sources",
  "expenses",
  "advertising_accounts",
  "analytics",
  "crm_systems",
  "email_systems",
  "social_accounts",
  "integrations",
  "automations",
  "workflows",
  "technical_dependencies",
] as const;
export type BusinessImportCategory = (typeof BUSINESS_IMPORT_CATEGORIES)[number];

export const BUSINESS_IMPORT_LIFECYCLE_STAGES = [
  "connect",
  "verify_ownership",
  "discover",
  "map",
  "analyze",
  "learn",
  "strategize",
  "authorize",
  "operate",
  "optimize",
  "scale",
] as const;
export type BusinessImportLifecycleStage = (typeof BUSINESS_IMPORT_LIFECYCLE_STAGES)[number];

// One import relationship between an owner-controlled business record and the
// external business it represents. mode starts read_only; ownership proof and
// explicit approval are required before sandbox or provider-side operation.
export const businessImportsTable = pgTable("business_imports", {
  id: serial("id").primaryKey(),
  importId: text("import_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("active"),
  mode: text("mode").notNull().default("read_only"),
  lifecycleStage: text("lifecycle_stage").notNull().default("connect"),
  ownershipStatus: text("ownership_status").notNull().default("unverified"),
  ownershipMethod: text("ownership_method"),
  ownershipToken: text("ownership_token").notNull(),
  ownershipEvidence: jsonb("ownership_evidence").notNull().default({}),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  websiteUrl: text("website_url"),
  discoveredItemCount: integer("discovered_item_count").notNull().default(0),
  connectionCount: integer("connection_count").notNull().default(0),
  lastDiscoveryAt: timestamp("last_discovery_at", { withTimezone: true }),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastAnalysisAt: timestamp("last_analysis_at", { withTimezone: true }),
  lastStrategyAt: timestamp("last_strategy_at", { withTimezone: true }),
  lastAuthorizedAt: timestamp("last_authorized_at", { withTimezone: true }),
  lastOperationAt: timestamp("last_operation_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("business_imports_import_id_idx").on(t.importId),
  uniqueIndex("business_imports_business_idx").on(t.businessId),
  index("business_imports_user_idx").on(t.userId),
  index("business_imports_status_idx").on(t.status),
]);

// Idempotent authorized inventory discovered or declared for an imported
// business. Metadata is evidence/reference only; secret-like keys are stripped
// by the service layer before persistence.
export const businessImportItemsTable = pgTable("business_import_items", {
  id: serial("id").primaryKey(),
  itemId: text("item_id").notNull(),
  importDbId: integer("import_db_id").notNull().references(() => businessImportsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  category: text("category").notNull(),
  itemKey: text("item_key").notNull(),
  name: text("name").notNull(),
  status: text("status").notNull().default("unknown"),
  source: text("source").notNull().default("owner_declared"),
  externalRef: text("external_ref"),
  url: text("url"),
  connectionId: text("connection_id"),
  assetId: integer("asset_id"),
  nodeId: text("node_id"),
  metadata: jsonb("metadata").notNull().default({}),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("business_import_items_item_id_idx").on(t.itemId),
  uniqueIndex("business_import_items_unique_idx").on(t.importDbId, t.category, t.itemKey),
  index("business_import_items_business_idx").on(t.businessId),
  index("business_import_items_category_idx").on(t.category),
]);

// Immutable lifecycle evidence for connect, verification, discovery, sync,
// analysis, strategy, authorization, operation, optimization and scale steps.
export const businessImportRunsTable = pgTable("business_import_runs", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull(),
  importDbId: integer("import_db_id").notNull().references(() => businessImportsTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  runType: text("run_type").notNull(),
  status: text("status").notNull(),
  input: jsonb("input").notNull().default({}),
  result: jsonb("result").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("business_import_runs_run_id_idx").on(t.runId),
  index("business_import_runs_import_idx").on(t.importDbId, t.createdAt),
  index("business_import_runs_business_type_idx").on(t.businessId, t.runType),
]);

export type BusinessImport = typeof businessImportsTable.$inferSelect;
export type BusinessImportItem = typeof businessImportItemsTable.$inferSelect;
export type BusinessImportRun = typeof businessImportRunsTable.$inferSelect;
