CREATE TABLE "business_lifecycle_branches" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" text NOT NULL,
	"lifecycle_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"branch_type" text NOT NULL,
	"status" text DEFAULT 'optional' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_lifecycle_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"lifecycle_db_id" integer NOT NULL,
	"stage_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_lifecycle_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"lifecycle_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"business_model" text NOT NULL,
	"objective" text NOT NULL,
	"sandbox" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"current_stage" text DEFAULT 'understand' NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"stage_count" integer DEFAULT 23 NOT NULL,
	"completed_stages" integer DEFAULT 0 NOT NULL,
	"system_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"optional_branches" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_lifecycle_stage_executions" (
	"id" serial PRIMARY KEY NOT NULL,
	"execution_id" text NOT NULL,
	"lifecycle_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"stage_key" text NOT NULL,
	"stage_index" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"system_bindings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"artifact_refs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "business_lifecycle_branches" ADD CONSTRAINT "business_lifecycle_branches_lifecycle_db_id_business_lifecycle_runs_id_fk" FOREIGN KEY ("lifecycle_db_id") REFERENCES "public"."business_lifecycle_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_branches" ADD CONSTRAINT "business_lifecycle_branches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_branches" ADD CONSTRAINT "business_lifecycle_branches_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_events" ADD CONSTRAINT "business_lifecycle_events_lifecycle_db_id_business_lifecycle_runs_id_fk" FOREIGN KEY ("lifecycle_db_id") REFERENCES "public"."business_lifecycle_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_events" ADD CONSTRAINT "business_lifecycle_events_stage_db_id_business_lifecycle_stage_executions_id_fk" FOREIGN KEY ("stage_db_id") REFERENCES "public"."business_lifecycle_stage_executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_events" ADD CONSTRAINT "business_lifecycle_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_events" ADD CONSTRAINT "business_lifecycle_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_runs" ADD CONSTRAINT "business_lifecycle_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_runs" ADD CONSTRAINT "business_lifecycle_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_stage_executions" ADD CONSTRAINT "business_lifecycle_stage_executions_lifecycle_db_id_business_lifecycle_runs_id_fk" FOREIGN KEY ("lifecycle_db_id") REFERENCES "public"."business_lifecycle_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_stage_executions" ADD CONSTRAINT "business_lifecycle_stage_executions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_lifecycle_stage_executions" ADD CONSTRAINT "business_lifecycle_stage_executions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_branches_branch_id_idx" ON "business_lifecycle_branches" USING btree ("branch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_branches_unique_idx" ON "business_lifecycle_branches" USING btree ("lifecycle_db_id","branch_type");--> statement-breakpoint
CREATE INDEX "business_lifecycle_branches_business_idx" ON "business_lifecycle_branches" USING btree ("business_id","branch_type");--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_events_event_id_idx" ON "business_lifecycle_events" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "business_lifecycle_events_lifecycle_idx" ON "business_lifecycle_events" USING btree ("lifecycle_db_id","occurred_at");--> statement-breakpoint
CREATE INDEX "business_lifecycle_events_business_idx" ON "business_lifecycle_events" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_runs_lifecycle_id_idx" ON "business_lifecycle_runs" USING btree ("lifecycle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_runs_user_idempotency_idx" ON "business_lifecycle_runs" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "business_lifecycle_runs_user_idx" ON "business_lifecycle_runs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "business_lifecycle_runs_business_idx" ON "business_lifecycle_runs" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "business_lifecycle_runs_status_idx" ON "business_lifecycle_runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_stage_execution_id_idx" ON "business_lifecycle_stage_executions" USING btree ("execution_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_lifecycle_stage_unique_idx" ON "business_lifecycle_stage_executions" USING btree ("lifecycle_db_id","cycle_number","stage_key");--> statement-breakpoint
CREATE INDEX "business_lifecycle_stage_cycle_idx" ON "business_lifecycle_stage_executions" USING btree ("lifecycle_db_id","cycle_number","stage_index");--> statement-breakpoint
CREATE INDEX "business_lifecycle_stage_business_idx" ON "business_lifecycle_stage_executions" USING btree ("business_id","stage_key");