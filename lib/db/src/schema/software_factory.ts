import { pgTable, serial, integer, text, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { businessProjects, businessWorkspaces, projectAssets } from "./unified_workspace";
import { canonicalAssets } from "./unified_asset";

// Phase 7 software factory: deterministic source, test, deployment and rollback
// evidence for applications owned through the existing workspace/project/asset model.

export const factoryBuilds = pgTable("factory_builds", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "cascade" }),
  projectId: integer("project_id").notNull().references(() => businessProjects.id, { onDelete: "cascade" }),
  assetId: integer("asset_id").references(() => projectAssets.id, { onDelete: "set null" }),
  canonicalAssetId: integer("canonical_asset_id").references(() => canonicalAssets.id, { onDelete: "set null" }),
  productType: text("product_type").notNull(),
  name: text("name").notNull(),
  objective: text("objective").notNull(),
  requirements: jsonb("requirements").notNull().default({}),
  status: text("status").notNull().default("draft"),
  currentVersion: text("current_version").notNull().default("1.0.0"),
  sourceDigest: text("source_digest"),
  testStatus: text("test_status").notNull().default("not_run"),
  metadata: jsonb("metadata").notNull().default({}),
  lastBuildAt: timestamp("last_build_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("factory_builds_user_idx").on(t.userId),
  index("factory_builds_project_idx").on(t.projectId),
  index("factory_builds_business_idx").on(t.businessId),
]);

export const factorySourceFiles = pgTable("factory_source_files", {
  id: serial("id").primaryKey(),
  buildId: integer("build_id").notNull().references(() => factoryBuilds.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  version: text("version").notNull(),
  path: text("path").notNull(),
  content: text("content").notNull(),
  sha256: text("sha256").notNull(),
  fileRole: text("file_role").notNull().default("source"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("factory_source_files_build_version_idx").on(t.buildId, t.version),
  index("factory_source_files_user_idx").on(t.userId),
]);

export const factoryArtifacts = pgTable("factory_artifacts", {
  id: serial("id").primaryKey(),
  buildId: integer("build_id").notNull().references(() => factoryBuilds.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  deploymentId: integer("deployment_id").references(() => factoryDeployments.id, { onDelete: "set null" }),
  version: text("version").notNull(),
  artifactType: text("artifact_type").notNull(),
  name: text("name").notNull(),
  digest: text("digest").notNull(),
  content: jsonb("content").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("factory_artifacts_build_idx").on(t.buildId),
  index("factory_artifacts_type_idx").on(t.artifactType),
]);

export const factoryDeployments = pgTable("factory_deployments", {
  id: serial("id").primaryKey(),
  buildId: integer("build_id").notNull().references(() => factoryBuilds.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  version: text("version").notNull(),
  adapter: text("adapter").notNull(),
  status: text("status").notNull().default("starting"),
  targetRef: text("target_ref"),
  processPid: integer("process_pid"),
  workspacePath: text("workspace_path"),
  receiptDigest: text("receipt_digest"),
  metadata: jsonb("metadata").notNull().default({}),
  deployedAt: timestamp("deployed_at", { withTimezone: true }),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("factory_deployments_build_idx").on(t.buildId),
  index("factory_deployments_user_status_idx").on(t.userId, t.status),
]);

export const factoryEvents = pgTable("factory_events", {
  id: serial("id").primaryKey(),
  buildId: integer("build_id").notNull().references(() => factoryBuilds.id, { onDelete: "cascade" }),
  deploymentId: integer("deployment_id").references(() => factoryDeployments.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  severity: text("severity").notNull().default("info"),
  summary: text("summary").notNull(),
  details: jsonb("details").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("factory_events_build_idx").on(t.buildId),
  index("factory_events_user_idx").on(t.userId),
]);
