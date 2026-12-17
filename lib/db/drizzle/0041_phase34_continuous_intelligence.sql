CREATE TABLE "continuous_research_contradictions" (
	"id" serial PRIMARY KEY NOT NULL,
	"contradiction_id" text NOT NULL,
	"run_db_id" integer NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"topic" text NOT NULL,
	"claim_a" text NOT NULL,
	"claim_b" text NOT NULL,
	"source_a" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_b" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "continuous_research_evidence" (
	"id" serial PRIMARY KEY NOT NULL,
	"evidence_id" text NOT NULL,
	"run_db_id" integer NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"source_type" text NOT NULL,
	"provider" text,
	"query" text,
	"title" text,
	"url" text,
	"normalized_url" text,
	"snippet" text,
	"content_excerpt" text,
	"published_at" timestamp with time zone,
	"retrieved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"credibility_score" integer DEFAULT 0 NOT NULL,
	"freshness_score" integer DEFAULT 0 NOT NULL,
	"provenance_hash" text NOT NULL,
	"privacy_scope" text DEFAULT 'business_private' NOT NULL,
	"is_corroborated" boolean DEFAULT false NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "continuous_research_missions" (
	"id" serial PRIMARY KEY NOT NULL,
	"mission_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"topic_key" text NOT NULL,
	"topic" text NOT NULL,
	"objective" text NOT NULL,
	"research_type" text DEFAULT 'trend' NOT NULL,
	"cadence" text DEFAULT 'daily' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"trigger_events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"budget" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"max_queries_per_run" integer DEFAULT 2 NOT NULL,
	"max_providers_per_query" integer DEFAULT 3 NOT NULL,
	"max_results_per_provider" integer DEFAULT 5 NOT NULL,
	"max_runs_per_day" integer DEFAULT 2 NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "continuous_research_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"mission_db_id" integer NOT NULL,
	"knowledge_entry_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"trigger_type" text DEFAULT 'manual' NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"improvement" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "continuous_research_contradictions" ADD CONSTRAINT "continuous_research_contradictions_run_db_id_continuous_research_runs_id_fk" FOREIGN KEY ("run_db_id") REFERENCES "public"."continuous_research_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_contradictions" ADD CONSTRAINT "continuous_research_contradictions_mission_db_id_continuous_research_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."continuous_research_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_contradictions" ADD CONSTRAINT "continuous_research_contradictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_contradictions" ADD CONSTRAINT "continuous_research_contradictions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_evidence" ADD CONSTRAINT "continuous_research_evidence_run_db_id_continuous_research_runs_id_fk" FOREIGN KEY ("run_db_id") REFERENCES "public"."continuous_research_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_evidence" ADD CONSTRAINT "continuous_research_evidence_mission_db_id_continuous_research_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."continuous_research_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_evidence" ADD CONSTRAINT "continuous_research_evidence_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_evidence" ADD CONSTRAINT "continuous_research_evidence_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_missions" ADD CONSTRAINT "continuous_research_missions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_missions" ADD CONSTRAINT "continuous_research_missions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_runs" ADD CONSTRAINT "continuous_research_runs_mission_db_id_continuous_research_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."continuous_research_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_runs" ADD CONSTRAINT "continuous_research_runs_knowledge_entry_db_id_ash_knowledge_entries_id_fk" FOREIGN KEY ("knowledge_entry_db_id") REFERENCES "public"."ash_knowledge_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_runs" ADD CONSTRAINT "continuous_research_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "continuous_research_runs" ADD CONSTRAINT "continuous_research_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "continuous_research_contradictions_id_uidx" ON "continuous_research_contradictions" USING btree ("contradiction_id");--> statement-breakpoint
CREATE INDEX "continuous_research_contradictions_run_idx" ON "continuous_research_contradictions" USING btree ("run_db_id");--> statement-breakpoint
CREATE INDEX "continuous_research_contradictions_mission_idx" ON "continuous_research_contradictions" USING btree ("mission_db_id");--> statement-breakpoint
CREATE INDEX "continuous_research_contradictions_user_idx" ON "continuous_research_contradictions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "continuous_research_contradictions_status_idx" ON "continuous_research_contradictions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "continuous_research_evidence_id_uidx" ON "continuous_research_evidence" USING btree ("evidence_id");--> statement-breakpoint
CREATE INDEX "continuous_research_evidence_run_idx" ON "continuous_research_evidence" USING btree ("run_db_id");--> statement-breakpoint
CREATE INDEX "continuous_research_evidence_mission_idx" ON "continuous_research_evidence" USING btree ("mission_db_id");--> statement-breakpoint
CREATE INDEX "continuous_research_evidence_user_idx" ON "continuous_research_evidence" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "continuous_research_evidence_business_idx" ON "continuous_research_evidence" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "continuous_research_evidence_url_idx" ON "continuous_research_evidence" USING btree ("normalized_url");--> statement-breakpoint
CREATE UNIQUE INDEX "continuous_research_missions_id_uidx" ON "continuous_research_missions" USING btree ("mission_id");--> statement-breakpoint
CREATE UNIQUE INDEX "continuous_research_missions_idem_uidx" ON "continuous_research_missions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "continuous_research_missions_user_idx" ON "continuous_research_missions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "continuous_research_missions_business_idx" ON "continuous_research_missions" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "continuous_research_missions_due_idx" ON "continuous_research_missions" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE INDEX "continuous_research_missions_topic_idx" ON "continuous_research_missions" USING btree ("user_id","topic_key");--> statement-breakpoint
CREATE UNIQUE INDEX "continuous_research_runs_id_uidx" ON "continuous_research_runs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "continuous_research_runs_mission_idx" ON "continuous_research_runs" USING btree ("mission_db_id","started_at");--> statement-breakpoint
CREATE INDEX "continuous_research_runs_user_idx" ON "continuous_research_runs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "continuous_research_runs_business_idx" ON "continuous_research_runs" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "continuous_research_runs_status_idx" ON "continuous_research_runs" USING btree ("status");