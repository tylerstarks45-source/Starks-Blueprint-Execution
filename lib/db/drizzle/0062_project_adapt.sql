CREATE TABLE "adapt_capabilities" (
	"id" serial PRIMARY KEY NOT NULL,
	"capability_id" text NOT NULL,
	"scope" text DEFAULT 'user' NOT NULL,
	"user_id" integer,
	"business_id" integer,
	"capability_key" text NOT NULL,
	"name" text NOT NULL,
	"capability_type" text NOT NULL,
	"source_type" text NOT NULL,
	"source_ref" text DEFAULT '' NOT NULL,
	"supported_actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required_permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost_model" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"limitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"verification_status" text DEFAULT 'unverified' NOT NULL,
	"reliability_success_count" integer DEFAULT 0 NOT NULL,
	"reliability_failure_count" integer DEFAULT 0 NOT NULL,
	"last_successful_execution_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_domain_assets" (
	"id" serial PRIMARY KEY NOT NULL,
	"domain_asset_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"operation_db_id" integer,
	"domain_name" text NOT NULL,
	"status" text DEFAULT 'researching' NOT NULL,
	"registrar_provider_ref" text DEFAULT '' NOT NULL,
	"marketplace_provider_ref" text DEFAULT '' NOT NULL,
	"acquisition_cost_micros" bigint,
	"renewal_cost_micros" bigint,
	"acquisition_authorization_required" boolean DEFAULT true NOT NULL,
	"sale_authorization_required" boolean DEFAULT true NOT NULL,
	"acquired_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"portfolio_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_domain_evaluations" (
	"id" serial PRIMARY KEY NOT NULL,
	"evaluation_id" text NOT NULL,
	"domain_asset_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"evaluation_type" text NOT NULL,
	"score_basis_points" integer,
	"estimated_value_micros_min" bigint,
	"estimated_value_micros_max" bigint,
	"expense_micros" bigint,
	"confidence_basis_points" integer DEFAULT 0 NOT NULL,
	"valuation_is_estimate_not_guarantee" boolean DEFAULT true NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_domain_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"domain_transaction_id" text NOT NULL,
	"domain_asset_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"operation_db_id" integer,
	"transaction_type" text NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"direction" text DEFAULT 'none' NOT NULL,
	"amount_micros" bigint,
	"currency" text DEFAULT 'USD' NOT NULL,
	"provider_ref" text DEFAULT '' NOT NULL,
	"external_reference" text DEFAULT '' NOT NULL,
	"authorization_reference" text DEFAULT '' NOT NULL,
	"idempotency_key" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_execution_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"execution_request_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"operation_db_id" integer,
	"execution_kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"objective" text NOT NULL,
	"target_ref" text DEFAULT '' NOT NULL,
	"instruction_digest" text DEFAULT '' NOT NULL,
	"permission_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"authorization_status" text DEFAULT 'not_required' NOT NULL,
	"policy_decision" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"compute_session_db_id" integer,
	"runtime_job_db_id" integer,
	"device_id" text,
	"adapter_session_id" text,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"payload_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_financial_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"financial_entry_id" text NOT NULL,
	"policy_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"operation_db_id" integer,
	"entry_type" text NOT NULL,
	"direction" text NOT NULL,
	"amount_micros" bigint NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"authorization_reference" text DEFAULT '' NOT NULL,
	"external_reference" text DEFAULT '' NOT NULL,
	"idempotency_key" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_financial_policies" (
	"id" serial PRIMARY KEY NOT NULL,
	"financial_policy_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"scope_key" text NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"maximum_budget_micros" bigint DEFAULT 0 NOT NULL,
	"daily_spend_limit_micros" bigint DEFAULT 0 NOT NULL,
	"monthly_spend_limit_micros" bigint DEFAULT 0 NOT NULL,
	"authorization_required_above_micros" bigint DEFAULT 0 NOT NULL,
	"emergency_stop" boolean DEFAULT false NOT NULL,
	"reinvestment_allowed" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_integration_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"integration_run_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"operation_db_id" integer,
	"platform_profile_db_id" integer,
	"service_name" text NOT NULL,
	"docs_url" text,
	"objective" text NOT NULL,
	"integration_type" text NOT NULL,
	"status" text DEFAULT 'discovered' NOT NULL,
	"custom_integration_db_id" integer,
	"capability_db_id" integer,
	"generation_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"validation_results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"security_review" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quarantine_reason" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"package_digest" text DEFAULT '' NOT NULL,
	"approved_by_user_id" integer,
	"approved_at" timestamp with time zone,
	"last_error" text,
	"payload_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_learning_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"learning_event_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"operation_db_id" integer,
	"capability_db_id" integer,
	"procedure_db_id" integer,
	"event_type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"summary" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_operation_steps" (
	"id" serial PRIMARY KEY NOT NULL,
	"operation_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"step_index" integer NOT NULL,
	"step_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"human_intervention_required" boolean DEFAULT false NOT NULL,
	"intervention_reason" text DEFAULT '' NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_operations" (
	"id" serial PRIMARY KEY NOT NULL,
	"operation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"operation_type" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"objective" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"current_stage" text DEFAULT 'created' NOT NULL,
	"autonomy_class" text DEFAULT 'bounded_autonomous' NOT NULL,
	"human_intervention_required" boolean DEFAULT false NOT NULL,
	"intervention_reason" text DEFAULT '' NOT NULL,
	"runtime_job_db_id" integer,
	"compute_workload_db_id" integer,
	"apex_cycle_db_id" integer,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_platform_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform_profile_id" text NOT NULL,
	"scope" text DEFAULT 'user' NOT NULL,
	"user_id" integer,
	"business_id" integer,
	"canonical_key" text NOT NULL,
	"name" text NOT NULL,
	"homepage_url" text,
	"docs_url" text,
	"description" text DEFAULT '' NOT NULL,
	"platform_capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"integration_methods" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"auth_requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"automation_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pricing_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"operational_costs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"limitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verification_status" text DEFAULT 'unverified' NOT NULL,
	"confidence_basis_points" integer DEFAULT 0 NOT NULL,
	"last_discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_verified_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adapt_procedure_memory" (
	"id" serial PRIMARY KEY NOT NULL,
	"procedure_memory_id" text NOT NULL,
	"scope" text DEFAULT 'user' NOT NULL,
	"user_id" integer,
	"business_id" integer,
	"procedure_key" text NOT NULL,
	"title" text NOT NULL,
	"objective_pattern" text DEFAULT '' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required_capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"alternative_methods" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"success_count" integer DEFAULT 0 NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"recovery_count" integer DEFAULT 0 NOT NULL,
	"effectiveness_basis_points" integer DEFAULT 0 NOT NULL,
	"average_duration_ms" integer,
	"last_successful_execution_at" timestamp with time zone,
	"last_validated_at" timestamp with time zone,
	"revalidation_due_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"tenant_sensitivity" text DEFAULT 'user_private' NOT NULL,
	"source_operation_db_id" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "adapt_capabilities" ADD CONSTRAINT "adapt_capabilities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_capabilities" ADD CONSTRAINT "adapt_capabilities_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_assets" ADD CONSTRAINT "adapt_domain_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_assets" ADD CONSTRAINT "adapt_domain_assets_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_assets" ADD CONSTRAINT "adapt_domain_assets_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_evaluations" ADD CONSTRAINT "adapt_domain_evaluations_domain_asset_db_id_adapt_domain_assets_id_fk" FOREIGN KEY ("domain_asset_db_id") REFERENCES "public"."adapt_domain_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_evaluations" ADD CONSTRAINT "adapt_domain_evaluations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_transactions" ADD CONSTRAINT "adapt_domain_transactions_domain_asset_db_id_adapt_domain_assets_id_fk" FOREIGN KEY ("domain_asset_db_id") REFERENCES "public"."adapt_domain_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_transactions" ADD CONSTRAINT "adapt_domain_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_domain_transactions" ADD CONSTRAINT "adapt_domain_transactions_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_execution_requests" ADD CONSTRAINT "adapt_execution_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_execution_requests" ADD CONSTRAINT "adapt_execution_requests_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_execution_requests" ADD CONSTRAINT "adapt_execution_requests_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_execution_requests" ADD CONSTRAINT "adapt_execution_requests_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_execution_requests" ADD CONSTRAINT "adapt_execution_requests_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_execution_requests" ADD CONSTRAINT "adapt_execution_requests_runtime_job_db_id_runtime_jobs_id_fk" FOREIGN KEY ("runtime_job_db_id") REFERENCES "public"."runtime_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_financial_entries" ADD CONSTRAINT "adapt_financial_entries_policy_db_id_adapt_financial_policies_id_fk" FOREIGN KEY ("policy_db_id") REFERENCES "public"."adapt_financial_policies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_financial_entries" ADD CONSTRAINT "adapt_financial_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_financial_entries" ADD CONSTRAINT "adapt_financial_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_financial_entries" ADD CONSTRAINT "adapt_financial_entries_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_financial_policies" ADD CONSTRAINT "adapt_financial_policies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_financial_policies" ADD CONSTRAINT "adapt_financial_policies_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_platform_profile_db_id_adapt_platform_profiles_id_fk" FOREIGN KEY ("platform_profile_db_id") REFERENCES "public"."adapt_platform_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_custom_integration_db_id_custom_integrations_id_fk" FOREIGN KEY ("custom_integration_db_id") REFERENCES "public"."custom_integrations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_capability_db_id_adapt_capabilities_id_fk" FOREIGN KEY ("capability_db_id") REFERENCES "public"."adapt_capabilities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_integration_runs" ADD CONSTRAINT "adapt_integration_runs_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_learning_events" ADD CONSTRAINT "adapt_learning_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_learning_events" ADD CONSTRAINT "adapt_learning_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_learning_events" ADD CONSTRAINT "adapt_learning_events_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_learning_events" ADD CONSTRAINT "adapt_learning_events_capability_db_id_adapt_capabilities_id_fk" FOREIGN KEY ("capability_db_id") REFERENCES "public"."adapt_capabilities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_learning_events" ADD CONSTRAINT "adapt_learning_events_procedure_db_id_adapt_procedure_memory_id_fk" FOREIGN KEY ("procedure_db_id") REFERENCES "public"."adapt_procedure_memory"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operation_steps" ADD CONSTRAINT "adapt_operation_steps_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operation_steps" ADD CONSTRAINT "adapt_operation_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operation_steps" ADD CONSTRAINT "adapt_operation_steps_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operations" ADD CONSTRAINT "adapt_operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operations" ADD CONSTRAINT "adapt_operations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operations" ADD CONSTRAINT "adapt_operations_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operations" ADD CONSTRAINT "adapt_operations_runtime_job_db_id_runtime_jobs_id_fk" FOREIGN KEY ("runtime_job_db_id") REFERENCES "public"."runtime_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operations" ADD CONSTRAINT "adapt_operations_compute_workload_db_id_compute_workload_requests_id_fk" FOREIGN KEY ("compute_workload_db_id") REFERENCES "public"."compute_workload_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_operations" ADD CONSTRAINT "adapt_operations_apex_cycle_db_id_apex_cycles_id_fk" FOREIGN KEY ("apex_cycle_db_id") REFERENCES "public"."apex_cycles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_platform_profiles" ADD CONSTRAINT "adapt_platform_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_platform_profiles" ADD CONSTRAINT "adapt_platform_profiles_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_procedure_memory" ADD CONSTRAINT "adapt_procedure_memory_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_procedure_memory" ADD CONSTRAINT "adapt_procedure_memory_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adapt_procedure_memory" ADD CONSTRAINT "adapt_procedure_memory_source_operation_db_id_adapt_operations_id_fk" FOREIGN KEY ("source_operation_db_id") REFERENCES "public"."adapt_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_capabilities_capability_uidx" ON "adapt_capabilities" USING btree ("capability_id");--> statement-breakpoint
CREATE INDEX "adapt_capabilities_lookup_idx" ON "adapt_capabilities" USING btree ("capability_key","scope","active");--> statement-breakpoint
CREATE INDEX "adapt_capabilities_user_idx" ON "adapt_capabilities" USING btree ("user_id","business_id","capability_type");--> statement-breakpoint
CREATE INDEX "adapt_capabilities_source_idx" ON "adapt_capabilities" USING btree ("source_type","source_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_domain_assets_asset_uidx" ON "adapt_domain_assets" USING btree ("domain_asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_domain_assets_account_domain_uidx" ON "adapt_domain_assets" USING btree ("user_id","domain_name") WHERE "adapt_domain_assets"."business_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_domain_assets_business_domain_uidx" ON "adapt_domain_assets" USING btree ("user_id","business_id","domain_name") WHERE "adapt_domain_assets"."business_id" is not null;--> statement-breakpoint
CREATE INDEX "adapt_domain_assets_user_status_idx" ON "adapt_domain_assets" USING btree ("user_id","business_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_domain_evaluations_evaluation_uidx" ON "adapt_domain_evaluations" USING btree ("evaluation_id");--> statement-breakpoint
CREATE INDEX "adapt_domain_evaluations_asset_idx" ON "adapt_domain_evaluations" USING btree ("domain_asset_db_id","evaluation_type","created_at");--> statement-breakpoint
CREATE INDEX "adapt_domain_evaluations_user_idx" ON "adapt_domain_evaluations" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_domain_transactions_transaction_uidx" ON "adapt_domain_transactions" USING btree ("domain_transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_domain_transactions_user_idem_uidx" ON "adapt_domain_transactions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "adapt_domain_transactions_asset_idx" ON "adapt_domain_transactions" USING btree ("domain_asset_db_id","transaction_type","status");--> statement-breakpoint
CREATE INDEX "adapt_domain_transactions_user_idx" ON "adapt_domain_transactions" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_execution_requests_request_uidx" ON "adapt_execution_requests" USING btree ("execution_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_execution_requests_user_idem_uidx" ON "adapt_execution_requests" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "adapt_execution_requests_user_idx" ON "adapt_execution_requests" USING btree ("user_id","business_id","execution_kind");--> statement-breakpoint
CREATE INDEX "adapt_execution_requests_status_idx" ON "adapt_execution_requests" USING btree ("status","authorization_status");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_financial_entries_entry_uidx" ON "adapt_financial_entries" USING btree ("financial_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_financial_entries_user_idem_uidx" ON "adapt_financial_entries" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "adapt_financial_entries_operation_idx" ON "adapt_financial_entries" USING btree ("operation_db_id","created_at");--> statement-breakpoint
CREATE INDEX "adapt_financial_entries_user_idx" ON "adapt_financial_entries" USING btree ("user_id","business_id","entry_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_financial_policies_policy_uidx" ON "adapt_financial_policies" USING btree ("financial_policy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_financial_policies_scope_uidx" ON "adapt_financial_policies" USING btree ("scope_key");--> statement-breakpoint
CREATE INDEX "adapt_financial_policies_user_idx" ON "adapt_financial_policies" USING btree ("user_id","business_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_integration_runs_run_uidx" ON "adapt_integration_runs" USING btree ("integration_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_integration_runs_user_idem_uidx" ON "adapt_integration_runs" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "adapt_integration_runs_user_idx" ON "adapt_integration_runs" USING btree ("user_id","business_id","status");--> statement-breakpoint
CREATE INDEX "adapt_integration_runs_type_status_idx" ON "adapt_integration_runs" USING btree ("integration_type","status");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_learning_events_event_uidx" ON "adapt_learning_events" USING btree ("learning_event_id");--> statement-breakpoint
CREATE INDEX "adapt_learning_events_operation_idx" ON "adapt_learning_events" USING btree ("operation_db_id","occurred_at");--> statement-breakpoint
CREATE INDEX "adapt_learning_events_user_idx" ON "adapt_learning_events" USING btree ("user_id","business_id","event_type","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_operation_steps_operation_step_uidx" ON "adapt_operation_steps" USING btree ("operation_db_id","step_key");--> statement-breakpoint
CREATE INDEX "adapt_operation_steps_user_idx" ON "adapt_operation_steps" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "adapt_operation_steps_status_idx" ON "adapt_operation_steps" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_operations_operation_uidx" ON "adapt_operations" USING btree ("operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_operations_user_idem_uidx" ON "adapt_operations" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "adapt_operations_user_type_idx" ON "adapt_operations" USING btree ("user_id","operation_type","created_at");--> statement-breakpoint
CREATE INDEX "adapt_operations_business_idx" ON "adapt_operations" USING btree ("business_id","operation_type","created_at");--> statement-breakpoint
CREATE INDEX "adapt_operations_status_idx" ON "adapt_operations" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_platform_profiles_profile_uidx" ON "adapt_platform_profiles" USING btree ("platform_profile_id");--> statement-breakpoint
CREATE INDEX "adapt_platform_profiles_lookup_idx" ON "adapt_platform_profiles" USING btree ("canonical_key","scope");--> statement-breakpoint
CREATE INDEX "adapt_platform_profiles_user_idx" ON "adapt_platform_profiles" USING btree ("user_id","business_id","updated_at");--> statement-breakpoint
CREATE INDEX "adapt_platform_profiles_verification_idx" ON "adapt_platform_profiles" USING btree ("verification_status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "adapt_procedure_memory_procedure_uidx" ON "adapt_procedure_memory" USING btree ("procedure_memory_id");--> statement-breakpoint
CREATE INDEX "adapt_procedure_memory_lookup_idx" ON "adapt_procedure_memory" USING btree ("procedure_key","scope","status");--> statement-breakpoint
CREATE INDEX "adapt_procedure_memory_user_idx" ON "adapt_procedure_memory" USING btree ("user_id","business_id","updated_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_adapt_immutable_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Project ADAPT learning and financial entries are immutable; insert a compensating entry instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER adapt_financial_entries_no_update
BEFORE UPDATE ON adapt_financial_entries
FOR EACH ROW EXECUTE FUNCTION prevent_adapt_immutable_event_mutation();
--> statement-breakpoint
CREATE TRIGGER adapt_financial_entries_no_delete
BEFORE DELETE ON adapt_financial_entries
FOR EACH ROW EXECUTE FUNCTION prevent_adapt_immutable_event_mutation();
--> statement-breakpoint
CREATE TRIGGER adapt_learning_events_no_update
BEFORE UPDATE ON adapt_learning_events
FOR EACH ROW EXECUTE FUNCTION prevent_adapt_immutable_event_mutation();
--> statement-breakpoint
CREATE TRIGGER adapt_learning_events_no_delete
BEFORE DELETE ON adapt_learning_events
FOR EACH ROW EXECUTE FUNCTION prevent_adapt_immutable_event_mutation();
