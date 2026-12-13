CREATE TABLE "device_conversations" (
	"id" serial PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"state_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"latest_sequence" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"conversation_db_id" integer NOT NULL,
	"session_db_id" integer,
	"device_db_id" integer,
	"sequence" integer NOT NULL,
	"event_type" text NOT NULL,
	"actor_role" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"turn_id" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_identities" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"name" text NOT NULL,
	"surface" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"device_db_id" integer NOT NULL,
	"conversation_db_id" integer NOT NULL,
	"surface" text NOT NULL,
	"page" text,
	"speak" boolean DEFAULT true NOT NULL,
	"voice" text DEFAULT 'nova' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_event_seq" integer DEFAULT 0 NOT NULL,
	"reconnect_count" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_conversations" ADD CONSTRAINT "device_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_conversation_db_id_device_conversations_id_fk" FOREIGN KEY ("conversation_db_id") REFERENCES "public"."device_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_session_db_id_device_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."device_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_events" ADD CONSTRAINT "device_events_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_identities" ADD CONSTRAINT "device_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_device_db_id_device_identities_id_fk" FOREIGN KEY ("device_db_id") REFERENCES "public"."device_identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_conversation_db_id_device_conversations_id_fk" FOREIGN KEY ("conversation_db_id") REFERENCES "public"."device_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_conversations_user_idx" ON "device_conversations" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_conversations_id_uidx" ON "device_conversations" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_conversations_idem_uidx" ON "device_conversations" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "device_events_conversation_seq_idx" ON "device_events" USING btree ("conversation_db_id","sequence");--> statement-breakpoint
CREATE INDEX "device_events_session_idx" ON "device_events" USING btree ("session_db_id");--> statement-breakpoint
CREATE INDEX "device_events_type_idx" ON "device_events" USING btree ("event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "device_events_id_uidx" ON "device_events" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_events_sequence_uidx" ON "device_events" USING btree ("conversation_db_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "device_events_idem_uidx" ON "device_events" USING btree ("conversation_db_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "device_identities_user_idx" ON "device_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_identities_surface_idx" ON "device_identities" USING btree ("user_id","surface");--> statement-breakpoint
CREATE UNIQUE INDEX "device_identities_id_uidx" ON "device_identities" USING btree ("device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_identities_idem_uidx" ON "device_identities" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "device_sessions_user_idx" ON "device_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_sessions_device_idx" ON "device_sessions" USING btree ("device_db_id");--> statement-breakpoint
CREATE INDEX "device_sessions_conversation_idx" ON "device_sessions" USING btree ("conversation_db_id");--> statement-breakpoint
CREATE INDEX "device_sessions_status_idx" ON "device_sessions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "device_sessions_id_uidx" ON "device_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_sessions_idem_uidx" ON "device_sessions" USING btree ("user_id","idempotency_key");