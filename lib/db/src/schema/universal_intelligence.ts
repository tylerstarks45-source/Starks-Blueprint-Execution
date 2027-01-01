import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { businessesTable } from "./businesses";
import { usersTable } from "./users";

export const UNIVERSAL_INTELLIGENCE_CONTRACT_VERSION = "universal-intelligence/v1";

export const UNIVERSAL_CAPABILITY_STEP_KEYS = [
  "understand_requested_outcome",
  "resolve_trusted_context",
  "search_capability_registry",
  "resolve_historical_aliases",
  "identify_existing_capabilities",
  "identify_missing_knowledge",
  "identify_missing_tools",
  "identify_missing_integrations",
  "identify_operational_dependencies",
  "identify_required_permissions",
  "determine_budget_resource_constraints",
  "establish_structured_learning_plan",
  "conduct_independent_research",
  "evaluate_source_reliability",
  "acquire_relevant_knowledge",
  "conduct_controlled_experiments",
  "develop_missing_capabilities",
  "establish_authorized_integrations",
  "test_acquired_capabilities",
  "investigate_correct_failures",
  "independently_validate_readiness",
  "register_approved_reusable_capabilities",
  "resume_original_objective",
  "build_requested_operational_system",
  "execute_authorized_workflows",
  "monitor_actual_results",
  "retain_verified_knowledge",
  "reuse_acquired_knowledge",
] as const;
export type UniversalCapabilityStepKey = (typeof UNIVERSAL_CAPABILITY_STEP_KEYS)[number];

export const UNIVERSAL_CAPABILITY_MISSION_STATUSES = ["running", "waiting_approval", "blocked", "completed", "failed", "cancelled"] as const;
export type UniversalCapabilityMissionStatus = (typeof UNIVERSAL_CAPABILITY_MISSION_STATUSES)[number];

// Canonical composition evidence for unfamiliar legitimate objectives. This is
// not another intelligence engine: rows record how ASH/HELIX coordinate the
// existing registry, research, memory, ADAPT, Software Factory, OMEGA and
// runtime systems through one governed capability-acquisition workflow.
export const universalCapabilityMissions = pgTable("universal_capability_missions", {
  id: serial("id").primaryKey(),
  missionId: text("mission_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  objective: text("objective").notNull(),
  normalizedObjective: text("normalized_objective").notNull(),
  missionType: text("mission_type").notNull().default("general"),
  idempotencyKey: text("idempotency_key").notNull(),
  status: text("status").notNull().default("running"),
  currentStep: text("current_step").notNull().default("understand_requested_outcome"),
  capabilitySnapshot: jsonb("capability_snapshot").notNull().default({}),
  executionArtifact: jsonb("execution_artifact").notNull().default({}),
  validationResults: jsonb("validation_results").notNull().default({}),
  resourceUsage: jsonb("resource_usage").notNull().default({}),
  retainedKnowledge: jsonb("retained_knowledge").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("universal_capability_missions_mission_id_idx").on(t.missionId),
  uniqueIndex("universal_capability_missions_user_idempotency_idx").on(t.userId, t.idempotencyKey),
  index("universal_capability_missions_user_idx").on(t.userId),
  index("universal_capability_missions_business_idx").on(t.businessId),
  index("universal_capability_missions_status_idx").on(t.status),
]);

// Explicit learner-authored plan artifact required for autonomous capability
// acquisition. The plan is persisted before research/development and revised
// as controlled evidence changes what ASH knows.
export const universalLearningPlans = pgTable("universal_learning_plans", {
  id: serial("id").primaryKey(),
  planId: text("plan_id").notNull(),
  missionDbId: integer("mission_db_id").notNull().references(() => universalCapabilityMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  originalObjective: text("original_objective").notNull(),
  status: text("status").notNull().default("running"),
  revision: integer("revision").notNull().default(1),
  existingCompetencies: jsonb("existing_competencies").notNull().default([]),
  missingCompetencies: jsonb("missing_competencies").notNull().default([]),
  requiredResearchTopics: jsonb("required_research_topics").notNull().default([]),
  researchSources: jsonb("research_sources").notNull().default([]),
  learningDependencies: jsonb("learning_dependencies").notNull().default([]),
  practicalExercises: jsonb("practical_exercises").notNull().default([]),
  controlledExperiments: jsonb("controlled_experiments").notNull().default([]),
  evaluationCriteria: jsonb("evaluation_criteria").notNull().default([]),
  resourceLimits: jsonb("resource_limits").notNull().default({}),
  progress: jsonb("progress").notNull().default({}),
  acquiredKnowledge: jsonb("acquired_knowledge").notNull().default([]),
  remainingUncertainty: jsonb("remaining_uncertainty").notNull().default([]),
  validationResults: jsonb("validation_results").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("universal_learning_plans_plan_id_idx").on(t.planId),
  uniqueIndex("universal_learning_plans_mission_idx").on(t.missionDbId),
  index("universal_learning_plans_user_idx").on(t.userId),
  index("universal_learning_plans_business_idx").on(t.businessId),
  index("universal_learning_plans_status_idx").on(t.status),
]);

export const universalCapabilityEvents = pgTable("universal_capability_events", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull(),
  missionDbId: integer("mission_db_id").notNull().references(() => universalCapabilityMissions.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  stepKey: text("step_key").notNull(),
  stepIndex: integer("step_index").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("universal_capability_events_event_id_idx").on(t.eventId),
  index("universal_capability_events_mission_idx").on(t.missionDbId, t.stepIndex),
  index("universal_capability_events_user_idx").on(t.userId),
  index("universal_capability_events_step_idx").on(t.stepKey),
]);
