CREATE TABLE "learning_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"decision_id" text NOT NULL,
	"package_db_id" integer NOT NULL,
	"version_db_id" integer NOT NULL,
	"evaluation_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"decision_type" text NOT NULL,
	"subject" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_evaluations" (
	"id" serial PRIMARY KEY NOT NULL,
	"evaluation_id" text NOT NULL,
	"package_db_id" integer NOT NULL,
	"version_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"scenario_key" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"baseline_metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reuse_metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"missing_step_reduction_percent" integer DEFAULT 0 NOT NULL,
	"failed_step_reduction_percent" integer DEFAULT 0 NOT NULL,
	"verdict" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"package_db_id" integer,
	"entity_type" text NOT NULL,
	"entity_db_id" integer,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_package_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"package_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"procedure_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capability_manifest" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"compile_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"source_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evaluation_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"change_summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_packages" (
	"id" serial PRIMARY KEY NOT NULL,
	"package_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"source_workflow_db_id" integer,
	"name" text NOT NULL,
	"package_type" text DEFAULT 'procedural' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"latest_version" integer DEFAULT 0 NOT NULL,
	"active_version" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_research_cycles" (
	"id" serial PRIMARY KEY NOT NULL,
	"cycle_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"topic" text NOT NULL,
	"cadence" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"idempotency_key" text NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_research_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"cycle_db_id" integer NOT NULL,
	"knowledge_entry_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failure_analysis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "learning_decisions" ADD CONSTRAINT "learning_decisions_package_db_id_learning_packages_id_fk" FOREIGN KEY ("package_db_id") REFERENCES "public"."learning_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_decisions" ADD CONSTRAINT "learning_decisions_version_db_id_learning_package_versions_id_fk" FOREIGN KEY ("version_db_id") REFERENCES "public"."learning_package_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_decisions" ADD CONSTRAINT "learning_decisions_evaluation_db_id_learning_evaluations_id_fk" FOREIGN KEY ("evaluation_db_id") REFERENCES "public"."learning_evaluations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_decisions" ADD CONSTRAINT "learning_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_decisions" ADD CONSTRAINT "learning_decisions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_evaluations" ADD CONSTRAINT "learning_evaluations_package_db_id_learning_packages_id_fk" FOREIGN KEY ("package_db_id") REFERENCES "public"."learning_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_evaluations" ADD CONSTRAINT "learning_evaluations_version_db_id_learning_package_versions_id_fk" FOREIGN KEY ("version_db_id") REFERENCES "public"."learning_package_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_evaluations" ADD CONSTRAINT "learning_evaluations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_evaluations" ADD CONSTRAINT "learning_evaluations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_events" ADD CONSTRAINT "learning_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_events" ADD CONSTRAINT "learning_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_events" ADD CONSTRAINT "learning_events_package_db_id_learning_packages_id_fk" FOREIGN KEY ("package_db_id") REFERENCES "public"."learning_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_package_versions" ADD CONSTRAINT "learning_package_versions_package_db_id_learning_packages_id_fk" FOREIGN KEY ("package_db_id") REFERENCES "public"."learning_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_package_versions" ADD CONSTRAINT "learning_package_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_package_versions" ADD CONSTRAINT "learning_package_versions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_packages" ADD CONSTRAINT "learning_packages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_packages" ADD CONSTRAINT "learning_packages_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_packages" ADD CONSTRAINT "learning_packages_source_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("source_workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_research_cycles" ADD CONSTRAINT "learning_research_cycles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_research_cycles" ADD CONSTRAINT "learning_research_cycles_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_research_runs" ADD CONSTRAINT "learning_research_runs_cycle_db_id_learning_research_cycles_id_fk" FOREIGN KEY ("cycle_db_id") REFERENCES "public"."learning_research_cycles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_research_runs" ADD CONSTRAINT "learning_research_runs_knowledge_entry_db_id_ash_knowledge_entries_id_fk" FOREIGN KEY ("knowledge_entry_db_id") REFERENCES "public"."ash_knowledge_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_research_runs" ADD CONSTRAINT "learning_research_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_research_runs" ADD CONSTRAINT "learning_research_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learning_decisions_package_idx" ON "learning_decisions" USING btree ("package_db_id");--> statement-breakpoint
CREATE INDEX "learning_decisions_business_idx" ON "learning_decisions" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_decisions_id_uidx" ON "learning_decisions" USING btree ("decision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_decisions_idem_uidx" ON "learning_decisions" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_evaluations_package_idx" ON "learning_evaluations" USING btree ("package_db_id");--> statement-breakpoint
CREATE INDEX "learning_evaluations_version_idx" ON "learning_evaluations" USING btree ("version_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_evaluations_id_uidx" ON "learning_evaluations" USING btree ("evaluation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_evaluations_idem_uidx" ON "learning_evaluations" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_events_business_idx" ON "learning_events" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "learning_events_package_idx" ON "learning_events" USING btree ("package_db_id");--> statement-breakpoint
CREATE INDEX "learning_package_versions_package_idx" ON "learning_package_versions" USING btree ("package_db_id");--> statement-breakpoint
CREATE INDEX "learning_package_versions_business_idx" ON "learning_package_versions" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_package_versions_id_uidx" ON "learning_package_versions" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_package_versions_number_uidx" ON "learning_package_versions" USING btree ("package_db_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_package_versions_idem_uidx" ON "learning_package_versions" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_packages_business_idx" ON "learning_packages" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "learning_packages_source_workflow_idx" ON "learning_packages" USING btree ("source_workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_packages_id_uidx" ON "learning_packages" USING btree ("package_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_packages_idem_uidx" ON "learning_packages" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_research_cycles_business_idx" ON "learning_research_cycles" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "learning_research_cycles_due_idx" ON "learning_research_cycles" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_research_cycles_id_uidx" ON "learning_research_cycles" USING btree ("cycle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_research_cycles_idem_uidx" ON "learning_research_cycles" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_research_runs_cycle_idx" ON "learning_research_runs" USING btree ("cycle_db_id");--> statement-breakpoint
CREATE INDEX "learning_research_runs_business_idx" ON "learning_research_runs" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_research_runs_id_uidx" ON "learning_research_runs" USING btree ("run_id");