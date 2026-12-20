CREATE TABLE "nexus_capability_workflows" (
	"id" serial PRIMARY KEY NOT NULL,
	"workflow_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"capability_key" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"objective" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"compute_decision_db_id" integer,
	"compute_workload_db_id" integer,
	"error" text,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_compute_allocations" (
	"id" serial PRIMARY KEY NOT NULL,
	"allocation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"omega_task_db_id" integer,
	"agent_db_id" integer,
	"business_id" integer,
	"workspace_id" integer,
	"compute_decision_db_id" integer,
	"compute_workload_db_id" integer,
	"engineering_task_type" text NOT NULL,
	"funding_source" text DEFAULT 'owner_engineering_budget' NOT NULL,
	"budget_key" text DEFAULT 'sgg_internal_engineering' NOT NULL,
	"status" text DEFAULT 'budget_reserved' NOT NULL,
	"authorization_status" text DEFAULT 'owner_budget_reserved' NOT NULL,
	"maximum_cost_micros" bigint NOT NULL,
	"estimated_cost_micros" bigint,
	"actual_cost_micros" bigint DEFAULT 0 NOT NULL,
	"customer_billable" boolean DEFAULT false NOT NULL,
	"payload_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "omega_workforce_policies" ADD COLUMN "compute_budget_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "omega_workforce_policies" ADD COLUMN "compute_reserved_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "omega_workforce_policies" ADD COLUMN "compute_spent_micros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_compute_decision_db_id_compute_optimization_decisions_id_fk" FOREIGN KEY ("compute_decision_db_id") REFERENCES "public"."compute_optimization_decisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_compute_workload_db_id_compute_workload_requests_id_fk" FOREIGN KEY ("compute_workload_db_id") REFERENCES "public"."compute_workload_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_omega_task_db_id_omega_workforce_tasks_id_fk" FOREIGN KEY ("omega_task_db_id") REFERENCES "public"."omega_workforce_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_compute_decision_db_id_compute_optimization_decisions_id_fk" FOREIGN KEY ("compute_decision_db_id") REFERENCES "public"."compute_optimization_decisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_compute_workload_db_id_compute_workload_requests_id_fk" FOREIGN KEY ("compute_workload_db_id") REFERENCES "public"."compute_workload_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "nexus_capability_workflows_workflow_uidx" ON "nexus_capability_workflows" USING btree ("workflow_id");--> statement-breakpoint
CREATE UNIQUE INDEX "nexus_capability_workflows_user_idem_uidx" ON "nexus_capability_workflows" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "nexus_capability_workflows_user_capability_idx" ON "nexus_capability_workflows" USING btree ("user_id","capability_key","created_at");--> statement-breakpoint
CREATE INDEX "nexus_capability_workflows_business_idx" ON "nexus_capability_workflows" USING btree ("business_id","capability_key","created_at");--> statement-breakpoint
CREATE INDEX "nexus_capability_workflows_status_idx" ON "nexus_capability_workflows" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_compute_allocations_allocation_uidx" ON "omega_compute_allocations" USING btree ("allocation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_compute_allocations_user_idem_uidx" ON "omega_compute_allocations" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "omega_compute_allocations_task_idx" ON "omega_compute_allocations" USING btree ("omega_task_db_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_compute_allocations_agent_idx" ON "omega_compute_allocations" USING btree ("agent_db_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_compute_allocations_user_status_idx" ON "omega_compute_allocations" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "omega_compute_allocations_business_idx" ON "omega_compute_allocations" USING btree ("business_id","created_at");--> statement-breakpoint
ALTER TABLE "omega_workforce_policies" ADD CONSTRAINT "omega_workforce_compute_budget_nonnegative_chk" CHECK ("compute_budget_micros" >= 0 AND "compute_reserved_micros" >= 0 AND "compute_spent_micros" >= 0);--> statement-breakpoint
ALTER TABLE "omega_workforce_policies" ADD CONSTRAINT "omega_workforce_compute_committed_chk" CHECK ("compute_reserved_micros" + "compute_spent_micros" <= "compute_budget_micros");--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_exact_micros_chk" CHECK ("maximum_cost_micros" > 0 AND ("estimated_cost_micros" IS NULL OR "estimated_cost_micros" >= 0) AND "actual_cost_micros" >= 0);--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_owner_budget_only_chk" CHECK ("customer_billable" = false AND "funding_source" = 'owner_engineering_budget' AND "budget_key" = 'sgg_internal_engineering');--> statement-breakpoint
ALTER TABLE "omega_compute_allocations" ADD CONSTRAINT "omega_compute_allocations_payload_hash_chk" CHECK (char_length("payload_hash") = 64);--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_key_chk" CHECK ("capability_key" IN ('global_opportunity_hunter','autonomous_business_factory','autonomous_marketing_agency','digital_business_simulation_laboratory','autonomous_business_rescue','digital_asset_manufacturing','autonomous_business_acquisition','autonomous_capability_creation','global_business_expansion','autonomous_empire_replication'));--> statement-breakpoint
ALTER TABLE "nexus_capability_workflows" ADD CONSTRAINT "nexus_capability_workflows_payload_hash_chk" CHECK (char_length("payload_hash") = 64);
--> statement-breakpoint
-- Repair the pre-existing future-simulation snapshot storage drift so the
-- implemented registry contract can persist summary aggregates without
-- discarding legacy snapshot_data rows.
ALTER TABLE "simulation_snapshots" ADD COLUMN IF NOT EXISTS "scenario_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "simulation_snapshots" ADD COLUMN IF NOT EXISTS "avg_confidence" real;--> statement-breakpoint
ALTER TABLE "simulation_snapshots" ADD COLUMN IF NOT EXISTS "avg_risk" real;--> statement-breakpoint
ALTER TABLE "simulation_snapshots" ADD COLUMN IF NOT EXISTS "highest_value_scenario_id" text;--> statement-breakpoint
ALTER TABLE "simulation_snapshots" ADD COLUMN IF NOT EXISTS "scenario_type_distribution" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "simulation_snapshots" ADD COLUMN IF NOT EXISTS "status_distribution" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "simulation_snapshots" DROP CONSTRAINT IF EXISTS "simulation_snapshots_report_id_execution_simulation_reports_id_";
--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "user_id" integer;--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "total_scenarios" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "total_reports" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "latest_highest_value_scenario_id" text;--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "latest_confidence" real;--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "latest_avg_risk" real;--> statement-breakpoint
ALTER TABLE "simulation_registry" ADD COLUMN IF NOT EXISTS "last_simulated_at" timestamp with time zone;
