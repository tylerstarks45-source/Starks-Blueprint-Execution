import { sql } from "drizzle-orm";
import { pgTable, serial, integer, bigint, text, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { businessesTable } from "./businesses";
import { businessWorkspaces } from "./unified_workspace";
import { runtimeJobsTable } from "./runtime_jobs";
import { apexCyclesTable } from "./apex_intelligence";
import { computeSessionsTable, computeWorkloadRequestsTable } from "./compute";
import { customIntegrationsTable } from "./custom_integrations";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

// Durable Project ADAPT operation root. operationType is intentionally broad:
// platform_discovery | integration_acquisition | browser_execution | computer_execution |
// software_execution | business_operation | domain_pilot | ecommerce_pilot.
export const adaptOperations = pgTable("adapt_operations", {
  id: serial("id").primaryKey(),
  operationId: text("operation_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  operationType: text("operation_type").notNull(),
  status: text("status").notNull().default("queued"), // queued|running|waiting_authorization|waiting_external|completed|failed|cancelled|blocked
  objective: text("objective").notNull(),
  input: jsonb("input").notNull().default({}),
  payloadHash: text("payload_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  currentStage: text("current_stage").notNull().default("created"),
  autonomyClass: text("autonomy_class").notNull().default("bounded_autonomous"), // bounded_autonomous|human_authorized|human_required
  humanInterventionRequired: boolean("human_intervention_required").notNull().default(false),
  interventionReason: text("intervention_reason").notNull().default(""),
  runtimeJobDbId: integer("runtime_job_db_id").references(() => runtimeJobsTable.id, { onDelete: "set null" }),
  computeWorkloadDbId: integer("compute_workload_db_id").references(() => computeWorkloadRequestsTable.id, { onDelete: "set null" }),
  apexCycleDbId: integer("apex_cycle_db_id").references(() => apexCyclesTable.id, { onDelete: "set null" }),
  result: jsonb("result").notNull().default({}),
  evidence: jsonb("evidence").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_operations_operation_uidx").on(t.operationId),
  uniqueIndex("adapt_operations_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("adapt_operations_user_type_idx").on(t.userId, t.operationType, t.createdAt),
  index("adapt_operations_business_idx").on(t.businessId, t.operationType, t.createdAt),
  index("adapt_operations_status_idx").on(t.status, t.updatedAt),
]);

// Current checkpoint state for each operation step. Learning events remain append-only.
export const adaptOperationSteps = pgTable("adapt_operation_steps", {
  id: serial("id").primaryKey(),
  operationDbId: integer("operation_db_id").notNull().references(() => adaptOperations.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  stepIndex: integer("step_index").notNull(),
  stepKey: text("step_key").notNull(),
  status: text("status").notNull().default("pending"), // pending|running|waiting_authorization|completed|failed|skipped|blocked
  input: jsonb("input").notNull().default({}),
  output: jsonb("output").notNull().default({}),
  evidence: jsonb("evidence").notNull().default({}),
  humanInterventionRequired: boolean("human_intervention_required").notNull().default(false),
  interventionReason: text("intervention_reason").notNull().default(""),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_operation_steps_operation_step_uidx").on(t.operationDbId, t.stepKey),
  index("adapt_operation_steps_user_idx").on(t.userId, t.createdAt),
  index("adapt_operation_steps_status_idx").on(t.status, t.updatedAt),
]);

// Reusable external-platform knowledge. Generic technical knowledge may be system/global scoped,
// while customer-specific evidence remains user/business scoped.
export const adaptPlatformProfiles = pgTable("adapt_platform_profiles", {
  id: serial("id").primaryKey(),
  platformProfileId: text("platform_profile_id").notNull(),
  scope: text("scope").notNull().default("user"), // global_generic|user|business
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  canonicalKey: text("canonical_key").notNull(),
  name: text("name").notNull(),
  homepageUrl: text("homepage_url"),
  docsUrl: text("docs_url"),
  description: text("description").notNull().default(""),
  platformCapabilities: jsonb("platform_capabilities").notNull().default([]),
  integrationMethods: jsonb("integration_methods").notNull().default([]),
  authRequirements: jsonb("auth_requirements").notNull().default({}),
  automationPolicy: jsonb("automation_policy").notNull().default({}),
  pricingEvidence: jsonb("pricing_evidence").notNull().default({}),
  operationalCosts: jsonb("operational_costs").notNull().default({}),
  limitations: jsonb("limitations").notNull().default([]),
  alternatives: jsonb("alternatives").notNull().default([]),
  sourceEvidence: jsonb("source_evidence").notNull().default({}),
  verificationStatus: text("verification_status").notNull().default("unverified"), // unverified|documentation_verified|sandbox_verified|production_verified|stale|contradicted
  confidenceBasisPoints: integer("confidence_basis_points").notNull().default(0),
  lastDiscoveredAt: timestamp("last_discovered_at", { withTimezone: true }).notNull().defaultNow(),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_platform_profiles_profile_uidx").on(t.platformProfileId),
  index("adapt_platform_profiles_lookup_idx").on(t.canonicalKey, t.scope),
  index("adapt_platform_profiles_user_idx").on(t.userId, t.businessId, t.updatedAt),
  index("adapt_platform_profiles_verification_idx").on(t.verificationStatus, t.updatedAt),
]);

// ADAPT central capability overlay. It references existing executable systems instead of duplicating them.
export const adaptCapabilities = pgTable("adapt_capabilities", {
  id: serial("id").primaryKey(),
  capabilityId: text("capability_id").notNull(),
  scope: text("scope").notNull().default("user"), // global_generic|user|business
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  capabilityKey: text("capability_key").notNull(),
  name: text("name").notNull(),
  capabilityType: text("capability_type").notNull(), // discovery|integration|browser_execution|terminal_execution|software_development|business_operation|domain_operations|ecommerce_operations|learning|financial_control
  sourceType: text("source_type").notNull(), // existing_connector|uecios_provider|custom_integration|adapt_procedure|compute_session|device_agent|browser_agent|runtime_job|manual_procedure
  sourceRef: text("source_ref").notNull().default(""),
  supportedActions: jsonb("supported_actions").notNull().default([]),
  requiredPermissions: jsonb("required_permissions").notNull().default([]),
  costModel: jsonb("cost_model").notNull().default({}),
  limitations: jsonb("limitations").notNull().default([]),
  verificationStatus: text("verification_status").notNull().default("unverified"), // unverified|sandbox_verified|production_verified|degraded|revoked
  reliabilitySuccessCount: integer("reliability_success_count").notNull().default(0),
  reliabilityFailureCount: integer("reliability_failure_count").notNull().default(0),
  lastSuccessfulExecutionAt: timestamp("last_successful_execution_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  active: boolean("active").notNull().default(true),
  version: integer("version").notNull().default(1),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_capabilities_capability_uidx").on(t.capabilityId),
  index("adapt_capabilities_lookup_idx").on(t.capabilityKey, t.scope, t.active),
  index("adapt_capabilities_user_idx").on(t.userId, t.businessId, t.capabilityType),
  index("adapt_capabilities_source_idx").on(t.sourceType, t.sourceRef),
]);

// Integration acquisition lifecycle. The executable HTTP adapter remains in custom_integrations;
// this table stores the autonomous acquisition, verification, quarantine, repair and audit chain.
export const adaptIntegrationRuns = pgTable("adapt_integration_runs", {
  id: serial("id").primaryKey(),
  integrationRunId: text("integration_run_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  operationDbId: integer("operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  platformProfileDbId: integer("platform_profile_db_id").references(() => adaptPlatformProfiles.id, { onDelete: "set null" }),
  serviceName: text("service_name").notNull(),
  docsUrl: text("docs_url"),
  objective: text("objective").notNull(),
  integrationType: text("integration_type").notNull(), // rest|graphql|openapi|mcp|webhook|oauth|sdk|browser|file|database|cloud|custom
  status: text("status").notNull().default("discovered"), // discovered|generation_pending|generated|testing|tested|registered|approved|quarantined|failed|unsupported|revoked|repaired
  customIntegrationDbId: integer("custom_integration_db_id").references(() => customIntegrationsTable.id, { onDelete: "set null" }),
  capabilityDbId: integer("capability_db_id").references(() => adaptCapabilities.id, { onDelete: "set null" }),
  generationEvidence: jsonb("generation_evidence").notNull().default({}),
  validationResults: jsonb("validation_results").notNull().default({}),
  securityReview: jsonb("security_review").notNull().default({}),
  quarantineReason: text("quarantine_reason").notNull().default(""),
  version: integer("version").notNull().default(1),
  packageDigest: text("package_digest").notNull().default(""),
  approvedByUserId: integer("approved_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  lastError: text("last_error"),
  payloadHash: text("payload_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_integration_runs_run_uidx").on(t.integrationRunId),
  uniqueIndex("adapt_integration_runs_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("adapt_integration_runs_user_idx").on(t.userId, t.businessId, t.status),
  index("adapt_integration_runs_type_status_idx").on(t.integrationType, t.status),
]);

// Unified execution request state. It binds browser/device/compute/software execution to
// explicit permissions and existing runtime/NEXUS infrastructure without replacing them.
export const adaptExecutionRequests = pgTable("adapt_execution_requests", {
  id: serial("id").primaryKey(),
  executionRequestId: text("execution_request_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  workspaceId: integer("workspace_id").references(() => businessWorkspaces.id, { onDelete: "set null" }),
  operationDbId: integer("operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  executionKind: text("execution_kind").notNull(), // browser_navigation|browser_form|visual_screen_interpretation|file_transfer|terminal_execution|software_development|remote_compute|local_device
  status: text("status").notNull().default("queued"), // queued|running|waiting_authorization|completed|failed|cancelled|blocked
  objective: text("objective").notNull(),
  targetRef: text("target_ref").notNull().default(""),
  instructionDigest: text("instruction_digest").notNull().default(""),
  permissionKeys: jsonb("permission_keys").notNull().default([]),
  authorizationStatus: text("authorization_status").notNull().default("not_required"), // not_required|pending|authorized|denied
  policyDecision: jsonb("policy_decision").notNull().default({}),
  computeSessionDbId: integer("compute_session_db_id").references(() => computeSessionsTable.id, { onDelete: "set null" }),
  runtimeJobDbId: integer("runtime_job_db_id").references(() => runtimeJobsTable.id, { onDelete: "set null" }),
  deviceId: text("device_id"),
  adapterSessionId: text("adapter_session_id"),
  result: jsonb("result").notNull().default({}),
  evidence: jsonb("evidence").notNull().default({}),
  error: text("error"),
  payloadHash: text("payload_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_execution_requests_request_uidx").on(t.executionRequestId),
  uniqueIndex("adapt_execution_requests_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("adapt_execution_requests_user_idx").on(t.userId, t.businessId, t.executionKind),
  index("adapt_execution_requests_status_idx").on(t.status, t.authorizationStatus),
]);

// Reusable verified operating procedures. Generic procedures are non-secret and tenant-safe;
// user/business-scoped procedures remain isolated.
export const adaptProcedureMemory = pgTable("adapt_procedure_memory", {
  id: serial("id").primaryKey(),
  procedureMemoryId: text("procedure_memory_id").notNull(),
  scope: text("scope").notNull().default("user"), // global_generic|user|business
  userId: integer("user_id").references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  procedureKey: text("procedure_key").notNull(),
  title: text("title").notNull(),
  objectivePattern: text("objective_pattern").notNull().default(""),
  steps: jsonb("steps").notNull().default([]),
  requiredCapabilities: jsonb("required_capabilities").notNull().default([]),
  alternativeMethods: jsonb("alternative_methods").notNull().default([]),
  successCount: integer("success_count").notNull().default(0),
  failureCount: integer("failure_count").notNull().default(0),
  recoveryCount: integer("recovery_count").notNull().default(0),
  effectivenessBasisPoints: integer("effectiveness_basis_points").notNull().default(0),
  averageDurationMs: integer("average_duration_ms"),
  lastSuccessfulExecutionAt: timestamp("last_successful_execution_at", { withTimezone: true }),
  lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
  revalidationDueAt: timestamp("revalidation_due_at", { withTimezone: true }),
  status: text("status").notNull().default("active"), // draft|active|needs_revalidation|retired
  tenantSensitivity: text("tenant_sensitivity").notNull().default("user_private"), // public_generic|user_private|business_private
  sourceOperationDbId: integer("source_operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  version: integer("version").notNull().default(1),
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_procedure_memory_procedure_uidx").on(t.procedureMemoryId),
  index("adapt_procedure_memory_lookup_idx").on(t.procedureKey, t.scope, t.status),
  index("adapt_procedure_memory_user_idx").on(t.userId, t.businessId, t.updatedAt),
]);

// Append-only learning/outcome event stream. Details must already be sanitized before insert.
export const adaptLearningEvents = pgTable("adapt_learning_events", {
  id: serial("id").primaryKey(),
  learningEventId: text("learning_event_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "restrict" }),
  operationDbId: integer("operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  capabilityDbId: integer("capability_db_id").references(() => adaptCapabilities.id, { onDelete: "set null" }),
  procedureDbId: integer("procedure_db_id").references(() => adaptProcedureMemory.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(), // success|failure|error|recovery|alternative_discovered|revalidation|cost_recorded|intervention_required|authorization_required|security_blocked
  severity: text("severity").notNull().default("info"), // info|warning|critical
  summary: text("summary").notNull(),
  details: jsonb("details").notNull().default({}),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("adapt_learning_events_event_uidx").on(t.learningEventId),
  index("adapt_learning_events_operation_idx").on(t.operationDbId, t.occurredAt),
  index("adapt_learning_events_user_idx").on(t.userId, t.businessId, t.eventType, t.occurredAt),
]);

// Exact integer budget authority for autonomous operations. This is evidence/governance,
// not a replacement for the NEXUS compute-credit ledger or payment-provider records.
export const adaptFinancialPolicies = pgTable("adapt_financial_policies", {
  id: serial("id").primaryKey(),
  financialPolicyId: text("financial_policy_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "cascade" }),
  scopeKey: text("scope_key").notNull(),
  currency: text("currency").notNull().default("USD"),
  maximumBudgetMicros: bigint("maximum_budget_micros", { mode: "number" }).notNull().default(0),
  dailySpendLimitMicros: bigint("daily_spend_limit_micros", { mode: "number" }).notNull().default(0),
  monthlySpendLimitMicros: bigint("monthly_spend_limit_micros", { mode: "number" }).notNull().default(0),
  authorizationRequiredAboveMicros: bigint("authorization_required_above_micros", { mode: "number" }).notNull().default(0),
  emergencyStop: boolean("emergency_stop").notNull().default(false),
  reinvestmentAllowed: boolean("reinvestment_allowed").notNull().default(false),
  status: text("status").notNull().default("active"), // active|suspended
  metadata: jsonb("metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_financial_policies_policy_uidx").on(t.financialPolicyId),
  uniqueIndex("adapt_financial_policies_scope_uidx").on(t.scopeKey),
  index("adapt_financial_policies_user_idx").on(t.userId, t.businessId, t.status),
]);

export const adaptFinancialEntries = pgTable("adapt_financial_entries", {
  id: serial("id").primaryKey(),
  financialEntryId: text("financial_entry_id").notNull(),
  policyDbId: integer("policy_db_id").references(() => adaptFinancialPolicies.id, { onDelete: "set null" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "restrict" }),
  operationDbId: integer("operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  entryType: text("entry_type").notNull(), // estimated_cost|authorized_budget|authorization_reversal|actual_cost|expense|revenue|refund|adjustment
  direction: text("direction").notNull(), // debit|credit
  amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
  currency: text("currency").notNull().default("USD"),
  authorizationReference: text("authorization_reference").notNull().default(""),
  externalReference: text("external_reference").notNull().default(""),
  idempotencyKey: text("idempotency_key").notNull(),
  evidence: jsonb("evidence").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("adapt_financial_entries_entry_uidx").on(t.financialEntryId),
  uniqueIndex("adapt_financial_entries_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("adapt_financial_entries_operation_idx").on(t.operationDbId, t.createdAt),
  index("adapt_financial_entries_user_idx").on(t.userId, t.businessId, t.entryType, t.createdAt),
]);

// Domain pilot portfolio assets.
export const adaptDomainAssets = pgTable("adapt_domain_assets", {
  id: serial("id").primaryKey(),
  domainAssetId: text("domain_asset_id").notNull(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  businessId: integer("business_id").references(() => businessesTable.id, { onDelete: "set null" }),
  operationDbId: integer("operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  domainName: text("domain_name").notNull(),
  status: text("status").notNull().default("researching"), // researching|evaluation_pending|watching|acquisition_authorization_required|acquisition_authorized|registered|listed|offer_received|sale_authorization_required|sale_authorized|transferring|transferred|expired|dropped|quarantined
  registrarProviderRef: text("registrar_provider_ref").notNull().default(""),
  marketplaceProviderRef: text("marketplace_provider_ref").notNull().default(""),
  acquisitionCostMicros: bigint("acquisition_cost_micros", { mode: "number" }),
  renewalCostMicros: bigint("renewal_cost_micros", { mode: "number" }),
  acquisitionAuthorizationRequired: boolean("acquisition_authorization_required").notNull().default(true),
  saleAuthorizationRequired: boolean("sale_authorization_required").notNull().default(true),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  portfolioMetadata: jsonb("portfolio_metadata").notNull().default({}),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_domain_assets_asset_uidx").on(t.domainAssetId),
  uniqueIndex("adapt_domain_assets_account_domain_uidx").on(t.userId, t.domainName).where(sql`${t.businessId} is null`),
  uniqueIndex("adapt_domain_assets_business_domain_uidx").on(t.userId, t.businessId, t.domainName).where(sql`${t.businessId} is not null`),
  index("adapt_domain_assets_user_status_idx").on(t.userId, t.businessId, t.status),
]);

export const adaptDomainEvaluations = pgTable("adapt_domain_evaluations", {
  id: serial("id").primaryKey(),
  evaluationId: text("evaluation_id").notNull(),
  domainAssetDbId: integer("domain_asset_db_id").notNull().references(() => adaptDomainAssets.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  evaluationType: text("evaluation_type").notNull(), // market_trend|availability|comparable_sales|resale_demand|trademark_risk|history_risk|expense|offer|listing
  scoreBasisPoints: integer("score_basis_points"),
  estimatedValueMicrosMin: bigint("estimated_value_micros_min", { mode: "number" }),
  estimatedValueMicrosMax: bigint("estimated_value_micros_max", { mode: "number" }),
  expenseMicros: bigint("expense_micros", { mode: "number" }),
  confidenceBasisPoints: integer("confidence_basis_points").notNull().default(0),
  valuationIsEstimateNotGuarantee: boolean("valuation_is_estimate_not_guarantee").notNull().default(true),
  evidence: jsonb("evidence").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("adapt_domain_evaluations_evaluation_uidx").on(t.evaluationId),
  index("adapt_domain_evaluations_asset_idx").on(t.domainAssetDbId, t.evaluationType, t.createdAt),
  index("adapt_domain_evaluations_user_idx").on(t.userId, t.createdAt),
]);

export const adaptDomainTransactions = pgTable("adapt_domain_transactions", {
  id: serial("id").primaryKey(),
  domainTransactionId: text("domain_transaction_id").notNull(),
  domainAssetDbId: integer("domain_asset_db_id").notNull().references(() => adaptDomainAssets.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  operationDbId: integer("operation_db_id").references(() => adaptOperations.id, { onDelete: "set null" }),
  transactionType: text("transaction_type").notNull(), // registration_expense|renewal_expense|acquisition_expense|listing|offer|counteroffer|sale_revenue|commission_expense|transfer|adjustment
  status: text("status").notNull().default("proposed"), // proposed|waiting_authorization|authorized|submitted|completed|failed|cancelled|rejected
  direction: text("direction").notNull().default("none"), // debit|credit|none
  amountMicros: bigint("amount_micros", { mode: "number" }),
  currency: text("currency").notNull().default("USD"),
  providerRef: text("provider_ref").notNull().default(""),
  externalReference: text("external_reference").notNull().default(""),
  authorizationReference: text("authorization_reference").notNull().default(""),
  idempotencyKey: text("idempotency_key").notNull(),
  evidence: jsonb("evidence").notNull().default({}),
  error: text("error"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("adapt_domain_transactions_transaction_uidx").on(t.domainTransactionId),
  uniqueIndex("adapt_domain_transactions_user_idem_uidx").on(t.userId, t.idempotencyKey),
  index("adapt_domain_transactions_asset_idx").on(t.domainAssetDbId, t.transactionType, t.status),
  index("adapt_domain_transactions_user_idx").on(t.userId, t.status, t.createdAt),
]);

export type AdaptOperation = typeof adaptOperations.$inferSelect;
export type AdaptOperationStep = typeof adaptOperationSteps.$inferSelect;
export type AdaptPlatformProfile = typeof adaptPlatformProfiles.$inferSelect;
export type AdaptCapability = typeof adaptCapabilities.$inferSelect;
export type AdaptIntegrationRun = typeof adaptIntegrationRuns.$inferSelect;
export type AdaptExecutionRequest = typeof adaptExecutionRequests.$inferSelect;
export type AdaptProcedureMemory = typeof adaptProcedureMemory.$inferSelect;
export type AdaptLearningEvent = typeof adaptLearningEvents.$inferSelect;
export type AdaptFinancialPolicy = typeof adaptFinancialPolicies.$inferSelect;
export type AdaptFinancialEntry = typeof adaptFinancialEntries.$inferSelect;
export type AdaptDomainAsset = typeof adaptDomainAssets.$inferSelect;
export type AdaptDomainEvaluation = typeof adaptDomainEvaluations.$inferSelect;
export type AdaptDomainTransaction = typeof adaptDomainTransactions.$inferSelect;
