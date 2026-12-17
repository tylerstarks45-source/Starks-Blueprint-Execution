import { pgTable, serial, integer, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { ashKnowledgeEntriesTable } from "./ash_knowledge_entries";

export const CONTINUOUS_INTELLIGENCE_CONTRACT_VERSION = "continuous-intelligence/v1";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
};

// Continuous research missions are owner-scoped, budgeted research programs.
// They compose the existing research/search/memory systems; they do not grant
// ASH permission to bypass provider restrictions or modify core infrastructure.
export const continuousResearchMissions = pgTable("continuous_research_missions", {
  id: serial("id").primaryKey(),
  missionId: text("mission_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  topicKey: text("topic_key").notNull(),
  topic: text("topic").notNull(),
  objective: text("objective").notNull(),
  researchType: text("research_type").notNull().default("trend"),
  cadence: text("cadence").notNull().default("daily"),
  priority: text("priority").notNull().default("normal"),
  status: text("status").notNull().default("active"),
  triggerEvents: jsonb("trigger_events").notNull().default([]),
  budget: jsonb("budget").notNull().default({}),
  maxQueriesPerRun: integer("max_queries_per_run").notNull().default(2),
  maxProvidersPerQuery: integer("max_providers_per_query").notNull().default(3),
  maxResultsPerProvider: integer("max_results_per_provider").notNull().default(5),
  maxRunsPerDay: integer("max_runs_per_day").notNull().default(2),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("continuous_research_missions_id_uidx").on(t.missionId),
  uniqueIndex("continuous_research_missions_idem_uidx").on(t.userId, t.idempotencyKey),
  index("continuous_research_missions_user_idx").on(t.userId),
  index("continuous_research_missions_business_idx").on(t.businessId),
  index("continuous_research_missions_due_idx").on(t.status, t.nextRunAt),
  index("continuous_research_missions_topic_idx").on(t.userId, t.topicKey),
]);

export const continuousResearchRuns = pgTable("continuous_research_runs", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull(),
  missionDbId: integer("mission_db_id").notNull().references(() => continuousResearchMissions.id, { onDelete: "cascade" }),
  knowledgeEntryDbId: integer("knowledge_entry_db_id").references(() => ashKnowledgeEntriesTable.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  triggerType: text("trigger_type").notNull().default("manual"),
  status: text("status").notNull().default("running"),
  queries: jsonb("queries").notNull().default([]),
  providerResults: jsonb("provider_results").notNull().default([]),
  summary: jsonb("summary").notNull().default({}),
  metrics: jsonb("metrics").notNull().default({}),
  improvement: jsonb("improvement").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("continuous_research_runs_id_uidx").on(t.runId),
  index("continuous_research_runs_mission_idx").on(t.missionDbId, t.startedAt),
  index("continuous_research_runs_user_idx").on(t.userId),
  index("continuous_research_runs_business_idx").on(t.businessId),
  index("continuous_research_runs_status_idx").on(t.status),
]);

export const continuousResearchEvidence = pgTable("continuous_research_evidence", {
  id: serial("id").primaryKey(),
  evidenceId: text("evidence_id").notNull(),
  runDbId: integer("run_db_id").notNull().references(() => continuousResearchRuns.id, { onDelete: "cascade" }),
  missionDbId: integer("mission_db_id").notNull().references(() => continuousResearchMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  sourceType: text("source_type").notNull(),
  provider: text("provider"),
  query: text("query"),
  title: text("title"),
  url: text("url"),
  normalizedUrl: text("normalized_url"),
  snippet: text("snippet"),
  contentExcerpt: text("content_excerpt"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
  credibilityScore: integer("credibility_score").notNull().default(0),
  freshnessScore: integer("freshness_score").notNull().default(0),
  provenanceHash: text("provenance_hash").notNull(),
  privacyScope: text("privacy_scope").notNull().default("business_private"),
  isCorroborated: boolean("is_corroborated").notNull().default(false),
  metadata: jsonb("metadata").notNull().default({}),
}, (t) => [
  uniqueIndex("continuous_research_evidence_id_uidx").on(t.evidenceId),
  index("continuous_research_evidence_run_idx").on(t.runDbId),
  index("continuous_research_evidence_mission_idx").on(t.missionDbId),
  index("continuous_research_evidence_user_idx").on(t.userId),
  index("continuous_research_evidence_business_idx").on(t.businessId),
  index("continuous_research_evidence_url_idx").on(t.normalizedUrl),
]);

export const continuousResearchContradictions = pgTable("continuous_research_contradictions", {
  id: serial("id").primaryKey(),
  contradictionId: text("contradiction_id").notNull(),
  runDbId: integer("run_db_id").notNull().references(() => continuousResearchRuns.id, { onDelete: "cascade" }),
  missionDbId: integer("mission_db_id").notNull().references(() => continuousResearchMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  topic: text("topic").notNull(),
  claimA: text("claim_a").notNull(),
  claimB: text("claim_b").notNull(),
  sourceA: jsonb("source_a").notNull().default({}),
  sourceB: jsonb("source_b").notNull().default({}),
  severity: text("severity").notNull().default("medium"),
  status: text("status").notNull().default("open"),
  resolution: jsonb("resolution").notNull().default({}),
  detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
}, (t) => [
  uniqueIndex("continuous_research_contradictions_id_uidx").on(t.contradictionId),
  index("continuous_research_contradictions_run_idx").on(t.runDbId),
  index("continuous_research_contradictions_mission_idx").on(t.missionDbId),
  index("continuous_research_contradictions_user_idx").on(t.userId),
  index("continuous_research_contradictions_status_idx").on(t.status),
]);
