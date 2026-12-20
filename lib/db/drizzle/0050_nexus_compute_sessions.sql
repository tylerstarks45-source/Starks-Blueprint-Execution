CREATE TABLE "compute_session_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_db_id" integer NOT NULL,
	"action_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_session_artifacts" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_db_id" integer NOT NULL,
	"artifact_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"path" text NOT NULL,
	"artifact_type" text DEFAULT 'file' NOT NULL,
	"sha256" text,
	"size_bytes" integer,
	"project_asset_id" integer,
	"preserved_outside_compute" boolean DEFAULT false NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_session_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_db_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"actor" text DEFAULT 'system' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"mission_id" integer,
	"runtime_job_id" text,
	"profile_key" text NOT NULL,
	"state" text DEFAULT 'intent_created' NOT NULL,
	"control_owner" text DEFAULT 'ash' NOT NULL,
	"provider_id" text,
	"provider_computer_id" text,
	"provider_state" text,
	"provider_reference" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resource_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"maximum_authorized_cost_micros" bigint DEFAULT 0 NOT NULL,
	"shutdown_allowance_micros" bigint DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"authorization_expires_at" timestamp with time zone,
	"last_provider_observed_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"terminated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "compute_session_actions" ADD CONSTRAINT "compute_session_actions_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_session_artifacts" ADD CONSTRAINT "compute_session_artifacts_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_session_artifacts" ADD CONSTRAINT "compute_session_artifacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_session_artifacts" ADD CONSTRAINT "compute_session_artifacts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_session_artifacts" ADD CONSTRAINT "compute_session_artifacts_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_session_events" ADD CONSTRAINT "compute_session_events_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_sessions" ADD CONSTRAINT "compute_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_sessions" ADD CONSTRAINT "compute_sessions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_sessions" ADD CONSTRAINT "compute_sessions_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compute_session_actions_action_uidx" ON "compute_session_actions" USING btree ("session_db_id","action_id");--> statement-breakpoint
CREATE INDEX "compute_session_actions_session_idx" ON "compute_session_actions" USING btree ("session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_session_actions_status_idx" ON "compute_session_actions" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_session_artifacts_artifact_uidx" ON "compute_session_artifacts" USING btree ("artifact_id");--> statement-breakpoint
CREATE INDEX "compute_session_artifacts_session_idx" ON "compute_session_artifacts" USING btree ("session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_session_artifacts_business_idx" ON "compute_session_artifacts" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_session_artifacts_workspace_idx" ON "compute_session_artifacts" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_session_events_session_idx" ON "compute_session_events" USING btree ("session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_session_events_type_idx" ON "compute_session_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_sessions_session_id_uidx" ON "compute_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_sessions_user_idem_uidx" ON "compute_sessions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_sessions_user_state_idx" ON "compute_sessions" USING btree ("user_id","state","created_at");--> statement-breakpoint
CREATE INDEX "compute_sessions_business_state_idx" ON "compute_sessions" USING btree ("business_id","state","created_at");--> statement-breakpoint
CREATE INDEX "compute_sessions_workspace_idx" ON "compute_sessions" USING btree ("workspace_id","state");--> statement-breakpoint
CREATE INDEX "compute_sessions_provider_idx" ON "compute_sessions" USING btree ("provider_id","provider_computer_id");