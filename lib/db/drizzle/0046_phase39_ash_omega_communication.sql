CREATE TABLE "omega_circuit_breakers" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"service_pair" text NOT NULL,
	"state" text DEFAULT 'closed' NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"success_count" integer DEFAULT 0 NOT NULL,
	"opened_at" timestamp with time zone,
	"cooldown_until" timestamp with time zone,
	"last_error" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_communication_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"request_db_id" integer,
	"task_db_id" integer,
	"agent_db_id" integer,
	"service_key" text NOT NULL,
	"event_type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"message" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_communication_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"source_service" text NOT NULL,
	"target_service" text NOT NULL,
	"contract_version" text NOT NULL,
	"request_type" text NOT NULL,
	"status" text DEFAULT 'accepted' NOT NULL,
	"priority" integer DEFAULT 50 NOT NULL,
	"task_db_id" integer,
	"agent_db_id" integer,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"response" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"assertion_fingerprint" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"timeout_ms" integer DEFAULT 30000 NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"max_retries" integer DEFAULT 2 NOT NULL,
	"deadline_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"error" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_permission_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"permission_request_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"agent_db_id" integer,
	"task_db_id" integer,
	"permission_scope" text NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"decision" text,
	"decision_reason" text,
	"expires_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "omega_service_identities" (
	"id" serial PRIMARY KEY NOT NULL,
	"identity_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"service_key" text NOT NULL,
	"display_name" text NOT NULL,
	"contract_version" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"assertion_fingerprint" text NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "omega_circuit_breakers" ADD CONSTRAINT "omega_circuit_breakers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_events" ADD CONSTRAINT "omega_communication_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_events" ADD CONSTRAINT "omega_communication_events_request_db_id_omega_communication_requests_id_fk" FOREIGN KEY ("request_db_id") REFERENCES "public"."omega_communication_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_events" ADD CONSTRAINT "omega_communication_events_task_db_id_omega_workforce_tasks_id_fk" FOREIGN KEY ("task_db_id") REFERENCES "public"."omega_workforce_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_events" ADD CONSTRAINT "omega_communication_events_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_requests" ADD CONSTRAINT "omega_communication_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_requests" ADD CONSTRAINT "omega_communication_requests_task_db_id_omega_workforce_tasks_id_fk" FOREIGN KEY ("task_db_id") REFERENCES "public"."omega_workforce_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_communication_requests" ADD CONSTRAINT "omega_communication_requests_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_permission_requests" ADD CONSTRAINT "omega_permission_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_permission_requests" ADD CONSTRAINT "omega_permission_requests_agent_db_id_omega_workforce_agents_id_fk" FOREIGN KEY ("agent_db_id") REFERENCES "public"."omega_workforce_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_permission_requests" ADD CONSTRAINT "omega_permission_requests_task_db_id_omega_workforce_tasks_id_fk" FOREIGN KEY ("task_db_id") REFERENCES "public"."omega_workforce_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "omega_service_identities" ADD CONSTRAINT "omega_service_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "omega_circuit_breakers_user_pair_uidx" ON "omega_circuit_breakers" USING btree ("user_id","service_pair");--> statement-breakpoint
CREATE INDEX "omega_circuit_breakers_user_state_idx" ON "omega_circuit_breakers" USING btree ("user_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_communication_events_event_uidx" ON "omega_communication_events" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "omega_communication_events_user_idx" ON "omega_communication_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_communication_events_request_idx" ON "omega_communication_events" USING btree ("request_db_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_communication_events_task_idx" ON "omega_communication_events" USING btree ("task_db_id","created_at");--> statement-breakpoint
CREATE INDEX "omega_communication_events_type_idx" ON "omega_communication_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_communication_requests_request_uidx" ON "omega_communication_requests" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_communication_requests_user_idem_uidx" ON "omega_communication_requests" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "omega_communication_requests_user_status_idx" ON "omega_communication_requests" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "omega_communication_requests_task_idx" ON "omega_communication_requests" USING btree ("task_db_id");--> statement-breakpoint
CREATE INDEX "omega_communication_requests_type_idx" ON "omega_communication_requests" USING btree ("user_id","request_type","created_at");--> statement-breakpoint
CREATE INDEX "omega_communication_requests_deadline_idx" ON "omega_communication_requests" USING btree ("status","deadline_at");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_permission_requests_permission_uidx" ON "omega_permission_requests" USING btree ("permission_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_permission_requests_user_idem_uidx" ON "omega_permission_requests" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "omega_permission_requests_user_status_idx" ON "omega_permission_requests" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "omega_permission_requests_agent_idx" ON "omega_permission_requests" USING btree ("agent_db_id");--> statement-breakpoint
CREATE INDEX "omega_permission_requests_task_idx" ON "omega_permission_requests" USING btree ("task_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_service_identities_identity_uidx" ON "omega_service_identities" USING btree ("identity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "omega_service_identities_user_service_uidx" ON "omega_service_identities" USING btree ("user_id","service_key");--> statement-breakpoint
CREATE INDEX "omega_service_identities_user_status_idx" ON "omega_service_identities" USING btree ("user_id","status");