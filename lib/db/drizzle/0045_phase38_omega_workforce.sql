CREATE TABLE "omega_workforce_agents" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"department_key" text NOT NULL,
	"role_key" text NOT NULL,
	"name" text NOT NULL,
	"responsibilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capability_profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tool_permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resource_limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"repository_permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"quality_evaluation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost_cents" integer DEFAULT 0 NOT NULL,
	"tokens_used" integer DEFAULT 0 NOT NULL,
	"tasks_completed" integer DEFAULT 0 NOT NULL,
	"tasks_failed" integer DEFAULT 0 NOT NULL,
	"tasks_escalated" integer DEFAULT 0 NOT NULL,
	"last_active_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_workforce_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"task_db_id" integer,
	"agent_db_id" integer,
	"review_db_id" integer,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_workforce_policies" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"max_concurrent_tasks" integer DEFAULT 4 NOT NULL,
	"max_agent_concurrent_tasks" integer DEFAULT 1 NOT NULL,
	"default_task_budget_cents" integer DEFAULT 25 NOT NULL,
	"total_budget_cents" integer DEFAULT 1000 NOT NULL,
	"spent_cents" integer DEFAULT 0 NOT NULL,
	"reserved_cents" integer DEFAULT 0 NOT NULL,
	"model_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"repository_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_workforce_reviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"review_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"subject_task_db_id" integer NOT NULL,
	"reviewer_agent_db_id" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"decision" text,
	"score" real,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_workforce_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"agent_db_id" integer,
	"runtime_job_id" text,
	"department_key" text NOT NULL,
	"role_key" text NOT NULL,
	"title" text NOT NULL,
	"instructions" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"priority" integer DEFAULT 50 NOT NULL,
	"depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capability_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trigger_type" text DEFAULT 'manual' NOT NULL,
	"trigger_reference" text,
	"cost_budget_cents" integer DEFAULT 25 NOT NULL,
	"cost_cents" integer DEFAULT 0 NOT NULL,
	"tokens_used" integer DEFAULT 0 NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"max_retries" integer DEFAULT 2 NOT NULL,
	"requires_review" boolean DEFAULT true NOT NULL,
	"quality_score" real,
	"review_decision" text,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "omega_workforce_agents" ADD CONSTRAINT "omega_workforce_agents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_events" ADD CONSTRAINT "omega_workforce_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_events" ADD CONSTRAINT "omega_workforce_events_task_db_id_omega_workforce_tasks_id_fk" FOREIGN KEY ("task_db_id") REFERENCES "public"."omega_workforce_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_events" ADD CONSTRAINT "omega_workforce_events_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_events" ADD CONSTRAINT "omega_workforce_events_review_db_id_omega_workforce_reviews_id_fk" FOREIGN KEY ("review_db_id") REFERENCES "public"."omega_workforce_reviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_policies" ADD CONSTRAINT "omega_workforce_policies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_reviews" ADD CONSTRAINT "omega_workforce_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_reviews" ADD CONSTRAINT "omega_workforce_reviews_subject_task_db_id_omega_workforce_tasks_id_fk" FOREIGN KEY ("subject_task_db_id") REFERENCES "public"."omega_workforce_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_reviews" ADD CONSTRAINT "omega_workforce_reviews_reviewer_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("reviewer_agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_tasks" ADD CONSTRAINT "omega_workforce_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_tasks" ADD CONSTRAINT "omega_workforce_tasks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_workforce_tasks" ADD CONSTRAINT "omega_workforce_tasks_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_agents_agent_uidx" ON "omega_workforce_agents" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_agents_user_role_uidx" ON "omega_workforce_agents" USING btree ("user_id","role_key");--> statement-breakpoint
CREATE INDEX "omega_workforce_agents_user_department_idx" ON "omega_workforce_agents" USING btree ("user_id","department_key");--> statement-breakpoint
CREATE INDEX "omega_workforce_agents_status_idx" ON "omega_workforce_agents" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "omega_workforce_events_user_idx" ON "omega_workforce_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_workforce_events_task_idx" ON "omega_workforce_events" USING btree ("task_db_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_workforce_events_type_idx" ON "omega_workforce_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_policies_user_uidx" ON "omega_workforce_policies" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_reviews_review_uidx" ON "omega_workforce_reviews" USING btree ("review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_reviews_subject_uidx" ON "omega_workforce_reviews" USING btree ("subject_task_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_reviews_user_idem_uidx" ON "omega_workforce_reviews" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "omega_workforce_reviews_user_status_idx" ON "omega_workforce_reviews" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_tasks_task_uidx" ON "omega_workforce_tasks" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_workforce_tasks_user_idem_uidx" ON "omega_workforce_tasks" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "omega_workforce_tasks_user_status_idx" ON "omega_workforce_tasks" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "omega_workforce_tasks_agent_idx" ON "omega_workforce_tasks" USING btree ("agent_db_id");--> statement-breakpoint
CREATE INDEX "omega_workforce_tasks_business_idx" ON "omega_workforce_tasks" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "omega_workforce_tasks_runtime_idx" ON "omega_workforce_tasks" USING btree ("runtime_job_id");