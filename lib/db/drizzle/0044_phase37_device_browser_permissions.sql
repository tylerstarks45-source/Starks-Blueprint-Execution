CREATE TABLE "device_control_approval_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"approval_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"job_db_id" integer,
	"action_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"risk_level" text DEFAULT 'low' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" text DEFAULT 'user' NOT NULL,
	"reason" text,
	"decision_reason" text,
	"decision_idempotency_key" text,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_capability_manifests" (
	"id" serial PRIMARY KEY NOT NULL,
	"manifest_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"agent_db_id" integer,
	"os_type" text,
	"os_version" text,
	"device_type" text,
	"agent_version" text,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"supported_actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unsupported_actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"health" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_permission_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"access_level" integer DEFAULT 0 NOT NULL,
	"permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allowed_applications" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_folders" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"business_assignments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"project_assignments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_only" boolean DEFAULT false NOT NULL,
	"require_interactive_approval" boolean DEFAULT true NOT NULL,
	"max_session_minutes" integer,
	"expires_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"device_db_id" integer NOT NULL,
	"agent_db_id" integer,
	"access_level" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"current_activity" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reconnect_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"terminated_at" timestamp with time zone,
	"termination_reason" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD COLUMN "session_db_id" integer;--> statement-breakpoint
ALTER TABLE "device_control_approval_requests" ADD CONSTRAINT "device_control_approval_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_approval_requests" ADD CONSTRAINT "device_control_approval_requests_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_approval_requests" ADD CONSTRAINT "device_control_approval_requests_job_db_id_device_control_jobs_id_fk" FOREIGN KEY ("job_db_id") REFERENCES "public"."device_control_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_capability_manifests" ADD CONSTRAINT "device_control_capability_manifests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_capability_manifests" ADD CONSTRAINT "device_control_capability_manifests_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_capability_manifests" ADD CONSTRAINT "device_control_capability_manifests_agent_db_id_device_control_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."device_control_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_permission_profiles" ADD CONSTRAINT "device_control_permission_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_permission_profiles" ADD CONSTRAINT "device_control_permission_profiles_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_sessions" ADD CONSTRAINT "device_control_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_sessions" ADD CONSTRAINT "device_control_sessions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_sessions" ADD CONSTRAINT "device_control_sessions_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_sessions" ADD CONSTRAINT "device_control_sessions_agent_db_id_device_control_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."device_control_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_control_approvals_user_idx" ON "device_control_approval_requests" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "device_control_approvals_device_idx" ON "device_control_approval_requests" USING btree ("device_db_id","status");--> statement-breakpoint
CREATE INDEX "device_control_approvals_job_idx" ON "device_control_approval_requests" USING btree ("job_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_approvals_id_uidx" ON "device_control_approval_requests" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_approvals_idem_uidx" ON "device_control_approval_requests" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "device_control_capabilities_user_idx" ON "device_control_capability_manifests" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_capabilities_device_uidx" ON "device_control_capability_manifests" USING btree ("device_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_capabilities_id_uidx" ON "device_control_capability_manifests" USING btree ("manifest_id");--> statement-breakpoint
CREATE INDEX "device_control_permissions_user_idx" ON "device_control_permission_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_permissions_device_uidx" ON "device_control_permission_profiles" USING btree ("device_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_permissions_id_uidx" ON "device_control_permission_profiles" USING btree ("profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_permissions_idem_uidx" ON "device_control_permission_profiles" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "device_control_sessions_user_idx" ON "device_control_sessions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "device_control_sessions_device_idx" ON "device_control_sessions" USING btree ("device_db_id","status");--> statement-breakpoint
CREATE INDEX "device_control_sessions_business_idx" ON "device_control_sessions" USING btree ("user_id","business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_sessions_id_uidx" ON "device_control_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_sessions_idem_uidx" ON "device_control_sessions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD CONSTRAINT "device_control_jobs_session_db_id_device_control_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."device_control_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_control_jobs_session_idx" ON "device_control_jobs" USING btree ("session_db_id","status");