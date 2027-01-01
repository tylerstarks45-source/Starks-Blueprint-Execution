CREATE TABLE "computer_browser_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"actor" text DEFAULT 'system' NOT NULL,
	"summary" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "computer_browser_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"execution_plane" text NOT NULL,
	"device_control_session_db_id" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"start_url" text,
	"current_url" text,
	"current_title" text,
	"current_dom_sha256" text,
	"viewport_visibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"intervention" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recovery_count" integer DEFAULT 0 NOT NULL,
	"last_checkpoint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"outcome" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	"terminated_at" timestamp with time zone,
	"termination_reason" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "computer_browser_events" ADD CONSTRAINT "computer_browser_events_session_db_id_computer_browser_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."computer_browser_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_browser_events" ADD CONSTRAINT "computer_browser_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_browser_sessions" ADD CONSTRAINT "computer_browser_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_browser_sessions" ADD CONSTRAINT "computer_browser_sessions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_browser_sessions" ADD CONSTRAINT "computer_browser_sessions_device_control_session_db_id_device_control_sessions_id_fk" FOREIGN KEY ("device_control_session_db_id") REFERENCES "public"."device_control_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "computer_browser_events_session_idx" ON "computer_browser_events" USING btree ("session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "computer_browser_events_user_idx" ON "computer_browser_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "computer_browser_sessions_user_idx" ON "computer_browser_sessions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "computer_browser_sessions_business_idx" ON "computer_browser_sessions" USING btree ("user_id","business_id");--> statement-breakpoint
CREATE INDEX "computer_browser_sessions_device_control_idx" ON "computer_browser_sessions" USING btree ("device_control_session_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_browser_sessions_id_uidx" ON "computer_browser_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_browser_sessions_idem_uidx" ON "computer_browser_sessions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_computer_browser_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Computer/browser operation events are immutable; insert a new event instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER computer_browser_events_no_update
BEFORE UPDATE ON "computer_browser_events"
FOR EACH ROW EXECUTE FUNCTION prevent_computer_browser_event_mutation();
--> statement-breakpoint
CREATE TRIGGER computer_browser_events_no_delete
BEFORE DELETE ON "computer_browser_events"
FOR EACH ROW EXECUTE FUNCTION prevent_computer_browser_event_mutation();
