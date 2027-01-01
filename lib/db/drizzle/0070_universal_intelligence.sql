CREATE TABLE "universal_capability_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"step_key" text NOT NULL,
	"step_index" integer NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "universal_capability_missions" (
	"id" serial PRIMARY KEY NOT NULL,
	"mission_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"objective" text NOT NULL,
	"normalized_objective" text NOT NULL,
	"mission_type" text DEFAULT 'general' NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"current_step" text DEFAULT 'understand_requested_outcome' NOT NULL,
	"capability_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"execution_artifact" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"validation_results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resource_usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"retained_knowledge" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "universal_learning_plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"original_objective" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"existing_competencies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missing_competencies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required_research_topics" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"research_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"learning_dependencies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"practical_exercises" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"controlled_experiments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evaluation_criteria" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resource_limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"acquired_knowledge" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"remaining_uncertainty" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"validation_results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "universal_capability_events" ADD CONSTRAINT "universal_capability_events_mission_db_id_universal_capability_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."universal_capability_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_capability_events" ADD CONSTRAINT "universal_capability_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_capability_events" ADD CONSTRAINT "universal_capability_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_capability_missions" ADD CONSTRAINT "universal_capability_missions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_capability_missions" ADD CONSTRAINT "universal_capability_missions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_learning_plans" ADD CONSTRAINT "universal_learning_plans_mission_db_id_universal_capability_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."universal_capability_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_learning_plans" ADD CONSTRAINT "universal_learning_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "universal_learning_plans" ADD CONSTRAINT "universal_learning_plans_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "universal_capability_events_event_id_idx" ON "universal_capability_events" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "universal_capability_events_mission_idx" ON "universal_capability_events" USING btree ("mission_db_id","step_index");--> statement-breakpoint
CREATE INDEX "universal_capability_events_user_idx" ON "universal_capability_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "universal_capability_events_step_idx" ON "universal_capability_events" USING btree ("step_key");--> statement-breakpoint
CREATE UNIQUE INDEX "universal_capability_missions_mission_id_idx" ON "universal_capability_missions" USING btree ("mission_id");--> statement-breakpoint
CREATE UNIQUE INDEX "universal_capability_missions_user_idempotency_idx" ON "universal_capability_missions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "universal_capability_missions_user_idx" ON "universal_capability_missions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "universal_capability_missions_business_idx" ON "universal_capability_missions" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "universal_capability_missions_status_idx" ON "universal_capability_missions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "universal_learning_plans_plan_id_idx" ON "universal_learning_plans" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "universal_learning_plans_mission_idx" ON "universal_learning_plans" USING btree ("mission_db_id");--> statement-breakpoint
CREATE INDEX "universal_learning_plans_user_idx" ON "universal_learning_plans" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "universal_learning_plans_business_idx" ON "universal_learning_plans" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "universal_learning_plans_status_idx" ON "universal_learning_plans" USING btree ("status");