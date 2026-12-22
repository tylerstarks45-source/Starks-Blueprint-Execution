CREATE TABLE "compute_viewport_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_db_id" integer NOT NULL,
	"grant_db_id" integer,
	"event_type" text NOT NULL,
	"actor" text DEFAULT 'system' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_viewport_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"session_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"mode" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"connection_state" text DEFAULT 'never_connected' NOT NULL,
	"client_instance_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"stream_id" text,
	"stream_protocol" text,
	"stream_url" text,
	"encrypted_stream_auth_material" text,
	"stream_expires_at" timestamp with time zone,
	"grant_expires_at" timestamp with time zone NOT NULL,
	"connection_ticket_hash" text,
	"connection_ticket_expires_at" timestamp with time zone,
	"reconnect_count" integer DEFAULT 0 NOT NULL,
	"last_connected_at" timestamp with time zone,
	"last_disconnected_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_viewport_recordings" (
	"id" serial PRIMARY KEY NOT NULL,
	"recording_id" text NOT NULL,
	"session_db_id" integer NOT NULL,
	"grant_db_id" integer,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"status" text DEFAULT 'provider_unsupported' NOT NULL,
	"artifact_reference" text,
	"failure_reason" text,
	"consent_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "compute_sessions" ADD COLUMN "viewport_state" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "compute_sessions" ADD COLUMN "sensitive_auth_protected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "compute_viewport_events" ADD CONSTRAINT "compute_viewport_events_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_events" ADD CONSTRAINT "compute_viewport_events_grant_db_id_compute_viewport_grants_id_fk" FOREIGN KEY ("grant_db_id") REFERENCES "public"."compute_viewport_grants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_grants" ADD CONSTRAINT "compute_viewport_grants_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_grants" ADD CONSTRAINT "compute_viewport_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_grants" ADD CONSTRAINT "compute_viewport_grants_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_recordings" ADD CONSTRAINT "compute_viewport_recordings_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_recordings" ADD CONSTRAINT "compute_viewport_recordings_grant_db_id_compute_viewport_grants_id_fk" FOREIGN KEY ("grant_db_id") REFERENCES "public"."compute_viewport_grants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_recordings" ADD CONSTRAINT "compute_viewport_recordings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_viewport_recordings" ADD CONSTRAINT "compute_viewport_recordings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "compute_viewport_events_session_idx" ON "compute_viewport_events" USING btree ("session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_viewport_events_grant_idx" ON "compute_viewport_events" USING btree ("grant_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_viewport_events_type_idx" ON "compute_viewport_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_viewport_grants_grant_uidx" ON "compute_viewport_grants" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_viewport_grants_idem_uidx" ON "compute_viewport_grants" USING btree ("session_db_id","user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_viewport_grants_session_idx" ON "compute_viewport_grants" USING btree ("session_db_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_viewport_grants_user_idx" ON "compute_viewport_grants" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_viewport_grants_expiry_idx" ON "compute_viewport_grants" USING btree ("status","grant_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_viewport_recordings_recording_uidx" ON "compute_viewport_recordings" USING btree ("recording_id");--> statement-breakpoint
CREATE INDEX "compute_viewport_recordings_session_idx" ON "compute_viewport_recordings" USING btree ("session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_viewport_recordings_status_idx" ON "compute_viewport_recordings" USING btree ("status","created_at");