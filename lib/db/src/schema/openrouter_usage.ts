import { pgTable, serial, text, integer, bigint, numeric, boolean, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { systemInstancesTable } from "./system_instances";
import { businessesTable } from "./businesses";

export const openrouterUsageTable = pgTable("openrouter_usage", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  systemInstanceId: integer("system_instance_id").references(() => systemInstancesTable.id, { onDelete: "set null" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  projectId: text("project_id"),
  missionId: text("mission_id"),
  ashSubsystem: text("ash_subsystem"),
  agentId: text("agent_id"),
  omegaDepartment: text("omega_department"),
  tenantId: text("tenant_id"),
  traceId: text("trace_id"),
  brainId: text("brain_id"),
  specialistRoleId: text("specialist_role_id"),
  taskClassification: text("task_classification"),
  routingProfile: text("routing_profile"),
  dataSensitivity: text("data_sensitivity"),
  maxCostMicros: bigint("max_cost_micros", { mode: "number" }),
  estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }),
  catalogVersion: text("catalog_version"),
  catalogRefreshedAt: timestamp("catalog_refreshed_at", { withTimezone: true }),
  selectionReason: text("selection_reason"),
  requestId: text("request_id"),
  providerRequestId: text("provider_request_id"),
  parentRequestId: text("parent_request_id"),
  capability: text("capability"),
  routingMode: text("routing_mode"),
  priority: text("priority"),
  requestedModel: text("requested_model"),
  fallbackModel: text("fallback_model"),
  model: text("model").notNull(),
  promptTokens: integer("prompt_tokens").notNull().default(0),
  completionTokens: integer("completion_tokens").notNull().default(0),
  totalTokens: integer("total_tokens").notNull().default(0),
  estimatedCost: numeric("estimated_cost", { precision: 10, scale: 6 }),
  actualCost: numeric("actual_cost", { precision: 12, scale: 8 }),
  costSource: text("cost_source").notNull().default("unavailable"),
  latencyMs: integer("latency_ms"),
  cancelled: boolean("cancelled").notNull().default(false),
  success: text("success").notNull().default("true"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("openrouter_usage_user_id_idx").on(t.userId),
  index("openrouter_usage_business_id_idx").on(t.businessId),
  index("openrouter_usage_request_id_idx").on(t.requestId),
  index("openrouter_usage_provider_request_id_idx").on(t.providerRequestId),
  index("openrouter_usage_capability_idx").on(t.capability),
  index("openrouter_usage_created_at_idx").on(t.createdAt),
]);

export const insertOpenrouterUsageSchema = createInsertSchema(openrouterUsageTable).omit({ id: true, createdAt: true });
export type InsertOpenrouterUsage = z.infer<typeof insertOpenrouterUsageSchema>;
export type OpenrouterUsage = typeof openrouterUsageTable.$inferSelect;
