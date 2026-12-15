CREATE TABLE "device_control_agents" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"secret_hash" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_seen_at" timestamp with time zone,
	"paired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_audit_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"job_db_id" integer,
	"agent_db_id" integer,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"agent_db_id" integer,
	"action_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"created_by" text DEFAULT 'user' NOT NULL,
	"risk_level" text DEFAULT 'low' NOT NULL,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"result" jsonb,
	"error" text,
	"idempotency_key" text NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_pairing_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_control_states" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"halted" boolean DEFAULT false NOT NULL,
	"halt_reason" text,
	"halted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_control_agents" ADD CONSTRAINT "device_control_agents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_agents" ADD CONSTRAINT "device_control_agents_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_audit_events" ADD CONSTRAINT "device_control_audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_audit_events" ADD CONSTRAINT "device_control_audit_events_job_db_id_device_control_jobs_id_fk" FOREIGN KEY ("job_db_id") REFERENCES "public"."device_control_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_audit_events" ADD CONSTRAINT "device_control_audit_events_agent_db_id_device_control_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."device_control_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD CONSTRAINT "device_control_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD CONSTRAINT "device_control_jobs_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD CONSTRAINT "device_control_jobs_agent_db_id_device_control_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."device_control_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_pairing_codes" ADD CONSTRAINT "device_control_pairing_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_pairing_codes" ADD CONSTRAINT "device_control_pairing_codes_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_control_states" ADD CONSTRAINT "device_control_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_control_agents_user_idx" ON "device_control_agents" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_control_agents_device_idx" ON "device_control_agents" USING btree ("device_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_agents_id_uidx" ON "device_control_agents" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_agents_secret_uidx" ON "device_control_agents" USING btree ("secret_hash");--> statement-breakpoint
CREATE INDEX "device_control_audit_user_idx" ON "device_control_audit_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "device_control_audit_job_idx" ON "device_control_audit_events" USING btree ("job_db_id","created_at");--> statement-breakpoint
CREATE INDEX "device_control_audit_agent_idx" ON "device_control_audit_events" USING btree ("agent_db_id","created_at");--> statement-breakpoint
CREATE INDEX "device_control_jobs_user_idx" ON "device_control_jobs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_control_jobs_device_status_idx" ON "device_control_jobs" USING btree ("device_db_id","status");--> statement-breakpoint
CREATE INDEX "device_control_jobs_agent_idx" ON "device_control_jobs" USING btree ("agent_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_jobs_id_uidx" ON "device_control_jobs" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_jobs_idem_uidx" ON "device_control_jobs" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "device_control_pairing_user_idx" ON "device_control_pairing_codes" USING btree ("user_id","device_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_pairing_hash_uidx" ON "device_control_pairing_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "device_control_states_user_uidx" ON "device_control_states" USING btree ("user_id");