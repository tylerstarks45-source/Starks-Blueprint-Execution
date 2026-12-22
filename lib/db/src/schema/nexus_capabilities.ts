import { pgTable, serial, integer, bigint, text, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { businessWorkspaces } from "./unified_workspace";
import { computeOptimizationDecisionsTable, computeWorkloadRequestsTable } from "./compute";
import { omegaWorkforceAgents, omegaWorkforceTasks } from "./omega_workforce";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const nexusCapabilityWorkflows = pgTable("nexus_capability_workflows", {
  id: serial("id").primaryKey(),
  workflowId: text("workflow_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  capabilityKey: text("capability_key").notNull(),
  status: text("status").notNull().default("running"),
  objective: text("objective").notNull(),
  input: jsonb("input").notNull().default({}),
  payloadHash: text("payload_hash").notNull(),
  evidence: jsonb("evidence").notNull().default({}),
  externalRequirements: jsonb("external_requirements").notNull().default([]),
  computeDecisionDbId: integer("compute_decision_db_id").references(() => computeOptimizationDecisionsTable.id, { onDelete: "set null" }),
  computeWorkloadDbId: integer("compute_workload_db_id").references(() => computeWorkloadRequestsTable.id, { onDelete: "set null" }),
  error: text("error"),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("nexus_capability_workflows_workflow_uidx").on(t.workflowId),
  uniqueIndex("nexus_capability_workflows_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("nexus_capability_workflows_user_capability_idx").on(t.userId, t.capabilityKey, t.createdAt),
  index("nexus_capability_workflows_business_idx").on(t.businessId, t.capabilityKey, t.createdAt),
  index("nexus_capability_workflows_status_idx").on(t.status, t.createdAt),
]);

export const omegaComputeAllocations = pgTable("omega_compute_allocations", {
  id: serial("id").primaryKey(),
  allocationId: text("allocation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  omegaTaskDbId: integer("omega_task_db_id").references(() => omegaWorkforceTasks.id, { onDelete: "set null" }),
  agentDbId: integer("agent_db_id").references(() => omegaWorkforceAgents.id, { onDelete: "set null" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  computeDecisionDbId: integer("compute_decision_db_id").references(() => computeOptimizationDecisionsTable.id, { onDelete: "set null" }),
  computeWorkloadDbId: integer("compute_workload_db_id").references(() => computeWorkloadRequestsTable.id, { onDelete: "set null" }),
  engineeringTaskType: text("engineering_task_type").notNull(),
  fundingSource: text("funding_source").notNull().default("owner_engineering_budget"),
  budgetKey: text("budget_key").notNull().default("sgg_internal_engineering"),
  status: text("status").notNull().default("budget_reserved"),
  authorizationStatus: text("authorization_status").notNull().default("owner_budget_reserved"),
  maximumCostMicros: bigint("maximum_cost_micros", { mode: "number" }).notNull(),
  estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }),
  actualCostMicros: bigint("actual_cost_micros", { mode: "number" }).notNull().default(0),
  customerBillable: boolean("customer_billable").notNull().default(false),
  payloadHash: text("payload_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("omega_compute_allocations_allocation_uidx").on(t.allocationId),
  uniqueIndex("omega_compute_allocations_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("omega_compute_allocations_task_idx").on(t.omegaTaskDbId, t.createdAt),
  index("omega_compute_allocations_agent_idx").on(t.agentDbId, t.createdAt),
  index("omega_compute_allocations_user_status_idx").on(t.userId, t.status, t.createdAt),
  index("omega_compute_allocations_business_idx").on(t.businessId, t.createdAt),
]);

export type NexusCapabilityWorkflow = typeof nexusCapabilityWorkflows.$inferSelect;
export type OmegaComputeAllocation = typeof omegaComputeAllocations.$inferSelect;
