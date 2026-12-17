CREATE TABLE "apex_cycle_steps" (
	"id" serial PRIMARY KEY NOT NULL,
	"step_id" text NOT NULL,
	"cycle_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"step_key" text NOT NULL,
	"step_index" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apex_cycles" (
	"id" serial PRIMARY KEY NOT NULL,
	"cycle_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"objective" text NOT NULL,
	"normalized_objective" text NOT NULL,
	"idempotency_key" text,
	"status" text DEFAULT 'running' NOT NULL,
	"current_step" text DEFAULT 'understand_objective' NOT NULL,
	"cycle_number" integer DEFAULT 1 NOT NULL,
	"unfamiliarity_score" integer DEFAULT 0 NOT NULL,
	"knowledge_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"capability_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"research_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"feasibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"blueprint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"authorization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"performance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lessons" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apex_cycle_steps" ADD CONSTRAINT "apex_cycle_steps_cycle_db_id_apex_cycles_id_fk" FOREIGN KEY ("cycle_db_id") REFERENCES "public"."apex_cycles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apex_cycle_steps" ADD CONSTRAINT "apex_cycle_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apex_cycle_steps" ADD CONSTRAINT "apex_cycle_steps_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apex_cycles" ADD CONSTRAINT "apex_cycles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apex_cycles" ADD CONSTRAINT "apex_cycles_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "apex_cycle_steps_step_id_idx" ON "apex_cycle_steps" USING btree ("step_id");--> statement-breakpoint
CREATE UNIQUE INDEX "apex_cycle_steps_unique_idx" ON "apex_cycle_steps" USING btree ("cycle_db_id","step_key");--> statement-breakpoint
CREATE INDEX "apex_cycle_steps_cycle_idx" ON "apex_cycle_steps" USING btree ("cycle_db_id","step_index");--> statement-breakpoint
CREATE INDEX "apex_cycle_steps_business_idx" ON "apex_cycle_steps" USING btree ("business_id","step_key");--> statement-breakpoint
CREATE UNIQUE INDEX "apex_cycles_cycle_id_idx" ON "apex_cycles" USING btree ("cycle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "apex_cycles_user_idempotency_idx" ON "apex_cycles" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "apex_cycles_user_idx" ON "apex_cycles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "apex_cycles_business_idx" ON "apex_cycles" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "apex_cycles_status_idx" ON "apex_cycles" USING btree ("status");