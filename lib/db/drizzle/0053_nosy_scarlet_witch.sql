CREATE TABLE "compute_dependency_cache_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"cache_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"profile_key" text NOT NULL,
	"cache_key" text NOT NULL,
	"scope_key" text NOT NULL,
	"isolation_class" text NOT NULL,
	"artifact_reference" text NOT NULL,
	"sha256" text,
	"size_bytes" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_optimization_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"decision_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"lifecycle_db_id" integer,
	"lifecycle_stage" text,
	"task_key" text,
	"batching_key" text,
	"workload_type" text NOT NULL,
	"objective" text NOT NULL,
	"decision" text NOT NULL,
	"requested_profile_key" text,
	"recommended_profile_key" text,
	"baseline_profile_key" text,
	"reuse_session_db_id" integer,
	"batch_db_id" integer,
	"estimated_runtime_seconds" integer NOT NULL,
	"estimated_cost_micros" bigint,
	"baseline_cost_micros" bigint,
	"estimated_savings_micros" bigint,
	"actual_cost_micros" bigint DEFAULT 0 NOT NULL,
	"cost_estimate_source" text DEFAULT 'unverified' NOT NULL,
	"rate_card_version" text,
	"resource_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_performance_metrics" (
	"id" serial PRIMARY KEY NOT NULL,
	"metric_id" text NOT NULL,
	"session_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"provider_id" text,
	"provider_computer_id" text,
	"cpu_percent" integer,
	"memory_percent" integer,
	"active_seconds" integer DEFAULT 0 NOT NULL,
	"idle_seconds" integer DEFAULT 0 NOT NULL,
	"measurement_source" text DEFAULT 'system_observed' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_workload_batches" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"profile_key" text NOT NULL,
	"isolation_class" text NOT NULL,
	"batching_key" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"max_tasks" integer DEFAULT 4 NOT NULL,
	"task_count" integer DEFAULT 0 NOT NULL,
	"estimated_cost_micros" bigint DEFAULT 0 NOT NULL,
	"actual_cost_micros" bigint DEFAULT 0 NOT NULL,
	"compute_session_db_id" integer,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "compute_workload_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"workload_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"lifecycle_db_id" integer,
	"lifecycle_stage" text,
	"decision_db_id" integer,
	"batch_db_id" integer,
	"compute_session_db_id" integer,
	"task_key" text,
	"workload_type" text NOT NULL,
	"objective" text NOT NULL,
	"requires_browser" boolean DEFAULT false NOT NULL,
	"requires_filesystem" boolean DEFAULT false NOT NULL,
	"requires_terminal" boolean DEFAULT false NOT NULL,
	"requires_desktop" boolean DEFAULT false NOT NULL,
	"isolation_class" text DEFAULT 'business_isolated' NOT NULL,
	"sensitivity" text DEFAULT 'standard' NOT NULL,
	"reuse_authorized" boolean DEFAULT false NOT NULL,
	"batch_eligible" boolean DEFAULT false NOT NULL,
	"requested_profile_key" text,
	"assigned_profile_key" text,
	"estimated_runtime_seconds" integer NOT NULL,
	"estimated_cost_micros" bigint,
	"actual_cost_micros" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"payload_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "compute_dependency_cache_entries" ADD CONSTRAINT "compute_dependency_cache_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_dependency_cache_entries" ADD CONSTRAINT "compute_dependency_cache_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_dependency_cache_entries" ADD CONSTRAINT "compute_dependency_cache_entries_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_optimization_decisions" ADD CONSTRAINT "compute_optimization_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_optimization_decisions" ADD CONSTRAINT "compute_optimization_decisions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_optimization_decisions" ADD CONSTRAINT "compute_optimization_decisions_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_performance_metrics" ADD CONSTRAINT "compute_performance_metrics_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_performance_metrics" ADD CONSTRAINT "compute_performance_metrics_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_performance_metrics" ADD CONSTRAINT "compute_performance_metrics_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_batches" ADD CONSTRAINT "compute_workload_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_batches" ADD CONSTRAINT "compute_workload_batches_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_batches" ADD CONSTRAINT "compute_workload_batches_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_batches" ADD CONSTRAINT "compute_workload_batches_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_decision_db_id_compute_optimization_decisions_id_fk" FOREIGN KEY ("decision_db_id") REFERENCES "public"."compute_optimization_decisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_batch_db_id_compute_workload_batches_id_fk" FOREIGN KEY ("batch_db_id") REFERENCES "public"."compute_workload_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compute_dependency_cache_entries_cache_uidx" ON "compute_dependency_cache_entries" USING btree ("cache_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_dependency_cache_entries_scope_uidx" ON "compute_dependency_cache_entries" USING btree ("user_id","cache_key","scope_key","profile_key");--> statement-breakpoint
CREATE INDEX "compute_dependency_cache_entries_lookup_idx" ON "compute_dependency_cache_entries" USING btree ("user_id","business_id","workspace_id","cache_key","status");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_optimization_decisions_decision_uidx" ON "compute_optimization_decisions" USING btree ("decision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_optimization_decisions_idem_uidx" ON "compute_optimization_decisions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_optimization_decisions_user_idx" ON "compute_optimization_decisions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_optimization_decisions_business_idx" ON "compute_optimization_decisions" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_optimization_decisions_lifecycle_idx" ON "compute_optimization_decisions" USING btree ("lifecycle_db_id","lifecycle_stage");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_performance_metrics_metric_uidx" ON "compute_performance_metrics" USING btree ("metric_id");--> statement-breakpoint
CREATE INDEX "compute_performance_metrics_session_idx" ON "compute_performance_metrics" USING btree ("session_db_id","measured_at");--> statement-breakpoint
CREATE INDEX "compute_performance_metrics_user_idx" ON "compute_performance_metrics" USING btree ("user_id","measured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_workload_batches_batch_uidx" ON "compute_workload_batches" USING btree ("batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_workload_batches_idem_uidx" ON "compute_workload_batches" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_workload_batches_lookup_idx" ON "compute_workload_batches" USING btree ("user_id","business_id","profile_key","isolation_class","state");--> statement-breakpoint
CREATE INDEX "compute_workload_batches_session_idx" ON "compute_workload_batches" USING btree ("compute_session_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_workload_requests_workload_uidx" ON "compute_workload_requests" USING btree ("workload_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_workload_requests_idem_uidx" ON "compute_workload_requests" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_workload_requests_user_status_idx" ON "compute_workload_requests" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_workload_requests_batch_idx" ON "compute_workload_requests" USING btree ("batch_db_id");--> statement-breakpoint
CREATE INDEX "compute_workload_requests_lifecycle_idx" ON "compute_workload_requests" USING btree ("lifecycle_db_id","lifecycle_stage");--> statement-breakpoint
ALTER TABLE "compute_optimization_decisions" ADD CONSTRAINT "compute_optimization_decisions_amounts_ck" CHECK ("estimated_runtime_seconds" > 0 AND ("estimated_cost_micros" IS NULL OR "estimated_cost_micros" >= 0) AND ("baseline_cost_micros" IS NULL OR "baseline_cost_micros" >= 0) AND ("estimated_savings_micros" IS NULL OR "estimated_savings_micros" >= 0) AND "actual_cost_micros" >= 0);
--> statement-breakpoint
ALTER TABLE "compute_workload_batches" ADD CONSTRAINT "compute_workload_batches_capacity_ck" CHECK ("max_tasks" > 0 AND "task_count" >= 0 AND "task_count" <= "max_tasks" AND "estimated_cost_micros" >= 0 AND "actual_cost_micros" >= 0);
--> statement-breakpoint
ALTER TABLE "compute_workload_requests" ADD CONSTRAINT "compute_workload_requests_amounts_ck" CHECK ("estimated_runtime_seconds" > 0 AND ("estimated_cost_micros" IS NULL OR "estimated_cost_micros" >= 0) AND "actual_cost_micros" >= 0);
--> statement-breakpoint
ALTER TABLE "compute_performance_metrics" ADD CONSTRAINT "compute_performance_metrics_values_ck" CHECK (("cpu_percent" IS NULL OR ("cpu_percent" >= 0 AND "cpu_percent" <= 100)) AND ("memory_percent" IS NULL OR ("memory_percent" >= 0 AND "memory_percent" <= 100)) AND "active_seconds" >= 0 AND "idle_seconds" >= 0);
--> statement-breakpoint
ALTER TABLE "compute_dependency_cache_entries" ADD CONSTRAINT "compute_dependency_cache_entries_size_ck" CHECK ("size_bytes" IS NULL OR "size_bytes" >= 0);
