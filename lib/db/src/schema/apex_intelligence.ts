import { pgTable, serial, integer, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { businessesTable } from "./businesses";
import { usersTable } from "./users";

export const APEX_INTELLIGENCE_CONTRACT_VERSION = "apex-intelligence/v1";

export const APEX_STEP_KEYS = [
  "understand_objective",
  "resolve_business_context",
  "retrieve_existing_knowledge",
  "identify_knowledge_gaps",
  "identify_capability_gaps",
  "research_industry",
  "research_demand",
  "research_competitors",
  "research_customer_acquisition",
  "identify_revenue_models",
  "identify_technical_requirements",
  "discover_external_tools",
  "identify_operational_legal_restrictions",
  "evaluate_feasibility",
  "evaluate_costs",
  "evaluate_risks",
  "generate_dynamic_business_blueprint",
  "identify_missing_software",
  "identify_missing_integrations",
  "develop_authorized_missing_capabilities",
  "test_capabilities",
  "establish_required_infrastructure",
  "prepare_launch_operations",
  "obtain_required_authorization",
  "execute_approved_launch_operations",
  "monitor_business_performance",
  "identify_weaknesses",
  "improve_operations",
  "monitor_verified_revenue",
  "evaluate_expansion_opportunities",
  "propose_controlled_reinvestment",
  "retain_validated_lessons",
  "repeat_improvement_cycle",
] as const;
export type ApexStepKey = (typeof APEX_STEP_KEYS)[number];

export const APEX_CYCLE_STATUSES = ["running", "waiting_approval", "completed", "failed", "cancelled"] as const;
export type ApexCycleStatus = (typeof APEX_CYCLE_STATUSES)[number];

export const APEX_STEP_STATUSES = ["pending", "running", "completed", "skipped", "failed", "waiting_approval"] as const;
export type ApexStepStatus = (typeof APEX_STEP_STATUSES)[number];

// One adaptive unfamiliar-business intelligence cycle. APEX is orchestration
// evidence only: ASH/Executive Brain, research memory, capability registry,
// integrations, Software Factory, operations analysis, economy evidence and
// central approvals remain the canonical systems being composed.
export const apexCyclesTable = pgTable("apex_cycles", {
  id: serial("id").primaryKey(),
  cycleId: text("cycle_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  objective: text("objective").notNull(),
  normalizedObjective: text("normalized_objective").notNull(),
  idempotencyKey: text("idempotency_key"),
  status: text("status").notNull().default("running"),
  currentStep: text("current_step").notNull().default("understand_objective"),
  cycleNumber: integer("cycle_number").notNull().default(1),
  unfamiliarityScore: integer("unfamiliarity_score").notNull().default(0),
  knowledgeSnapshot: jsonb("knowledge_snapshot").notNull().default({}),
  capabilitySnapshot: jsonb("capability_snapshot").notNull().default({}),
  researchEvidence: jsonb("research_evidence").notNull().default({}),
  feasibility: jsonb("feasibility").notNull().default({}),
  blueprint: jsonb("blueprint").notNull().default({}),
  authorization: jsonb("authorization").notNull().default({}),
  performance: jsonb("performance").notNull().default({}),
  lessons: jsonb("lessons").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("apex_cycles_cycle_id_idx").on(t.cycleId),
  uniqueIndex("apex_cycles_user_idempotency_idx").on(t.userId, t.idempotencyKey),
  index("apex_cycles_user_idx").on(t.userId),
  index("apex_cycles_business_idx").on(t.businessId),
  index("apex_cycles_status_idx").on(t.status),
]);

// Idempotent per-step evidence for the exact 33-step adaptive lifecycle. A
// completed step is not re-executed on resume; waiting/failed steps retain the
// evidence needed for approval, retry or owner inspection.
export const apexCycleStepsTable = pgTable("apex_cycle_steps", {
  id: serial("id").primaryKey(),
  stepId: text("step_id").notNull(),
  cycleDbId: integer("cycle_db_id").notNull().references(() => apexCyclesTable.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").notNull().references(() => businessesTable.id, { onDelete: "cascade" }),
  stepKey: text("step_key").notNull(),
  stepIndex: integer("step_index").notNull(),
  status: text("status").notNull().default("pending"),
  input: jsonb("input").notNull().default({}),
  result: jsonb("result").notNull().default({}),
  error: text("error"),
  attemptCount: integer("attempt_count").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("apex_cycle_steps_step_id_idx").on(t.stepId),
  uniqueIndex("apex_cycle_steps_unique_idx").on(t.cycleDbId, t.stepKey),
  index("apex_cycle_steps_cycle_idx").on(t.cycleDbId, t.stepIndex),
  index("apex_cycle_steps_business_idx").on(t.businessId, t.stepKey),
]);
