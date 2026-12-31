CREATE TABLE "mcp_audit_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_event_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"server_db_id" integer,
	"tool_definition_db_id" integer,
	"execution_db_id" integer,
	"event_type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"summary" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_executions" (
	"id" serial PRIMARY KEY NOT NULL,
	"execution_id" text NOT NULL,
	"server_db_id" integer NOT NULL,
	"tool_definition_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"tool_name" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"arguments_hash" text NOT NULL,
	"arguments_redacted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"permission_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"duration_ms" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_servers" (
	"id" serial PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"server_key" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"name" text NOT NULL,
	"transport" text DEFAULT 'stdio' NOT NULL,
	"command" text NOT NULL,
	"args" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"credential_bindings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"config_digest" text NOT NULL,
	"approved_config_digest" text,
	"approved_credential_fingerprint" text,
	"status" text DEFAULT 'registered' NOT NULL,
	"config_approved_by_user_id" integer,
	"config_approved_at" timestamp with time zone,
	"protocol_version" text,
	"server_name" text,
	"server_version" text,
	"server_instructions" text,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"identity_digest" text,
	"trusted_identity_digest" text,
	"identity_review_required" boolean DEFAULT false NOT NULL,
	"tool_definitions_digest" text,
	"discovery_status" text DEFAULT 'not_started' NOT NULL,
	"health_status" text DEFAULT 'unknown' NOT NULL,
	"availability" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sandbox_profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_discovered_at" timestamp with time zone,
	"last_health_check_at" timestamp with time zone,
	"last_error" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_tool_definitions" (
	"id" serial PRIMARY KEY NOT NULL,
	"tool_definition_id" text NOT NULL,
	"server_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"tool_name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"input_schema" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"annotations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"definition_hash" text NOT NULL,
	"approved_definition_hash" text,
	"status" text DEFAULT 'discovered' NOT NULL,
	"risk_findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approval_required_reason" text DEFAULT '' NOT NULL,
	"approved_by_user_id" integer,
	"approved_at" timestamp with time zone,
	"success_count" integer DEFAULT 0 NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"last_successful_execution_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_audit_events" ADD CONSTRAINT "mcp_audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_audit_events" ADD CONSTRAINT "mcp_audit_events_server_db_id_mcp_servers_id_fk" FOREIGN KEY ("server_db_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_audit_events" ADD CONSTRAINT "mcp_audit_events_tool_definition_db_id_mcp_tool_definitions_id_fk" FOREIGN KEY ("tool_definition_db_id") REFERENCES "public"."mcp_tool_definitions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_audit_events" ADD CONSTRAINT "mcp_audit_events_execution_db_id_mcp_executions_id_fk" FOREIGN KEY ("execution_db_id") REFERENCES "public"."mcp_executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_executions" ADD CONSTRAINT "mcp_executions_server_db_id_mcp_servers_id_fk" FOREIGN KEY ("server_db_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_executions" ADD CONSTRAINT "mcp_executions_tool_definition_db_id_mcp_tool_definitions_id_fk" FOREIGN KEY ("tool_definition_db_id") REFERENCES "public"."mcp_tool_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_executions" ADD CONSTRAINT "mcp_executions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_executions" ADD CONSTRAINT "mcp_executions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_config_approved_by_user_id_users_id_fk" FOREIGN KEY ("config_approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tool_definitions" ADD CONSTRAINT "mcp_tool_definitions_server_db_id_mcp_servers_id_fk" FOREIGN KEY ("server_db_id") REFERENCES "public"."mcp_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tool_definitions" ADD CONSTRAINT "mcp_tool_definitions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tool_definitions" ADD CONSTRAINT "mcp_tool_definitions_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_audit_events_event_uidx" ON "mcp_audit_events" USING btree ("audit_event_id");--> statement-breakpoint
CREATE INDEX "mcp_audit_events_user_idx" ON "mcp_audit_events" USING btree ("user_id","event_type");--> statement-breakpoint
CREATE INDEX "mcp_audit_events_server_idx" ON "mcp_audit_events" USING btree ("server_db_id","event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_executions_execution_uidx" ON "mcp_executions" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "mcp_executions_user_idx" ON "mcp_executions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "mcp_executions_server_idx" ON "mcp_executions" USING btree ("server_db_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_servers_server_uidx" ON "mcp_servers" USING btree ("server_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_servers_user_key_uidx" ON "mcp_servers" USING btree ("user_id","server_key");--> statement-breakpoint
CREATE INDEX "mcp_servers_user_status_idx" ON "mcp_servers" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tool_definitions_tool_uidx" ON "mcp_tool_definitions" USING btree ("tool_definition_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tool_definitions_server_name_uidx" ON "mcp_tool_definitions" USING btree ("server_db_id","tool_name");--> statement-breakpoint
CREATE INDEX "mcp_tool_definitions_user_status_idx" ON "mcp_tool_definitions" USING btree ("user_id","status");--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_mcp_audit_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'MCP audit events are immutable; insert a new audit event instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER mcp_audit_events_no_update
BEFORE UPDATE ON "mcp_audit_events"
FOR EACH ROW EXECUTE FUNCTION prevent_mcp_audit_event_mutation();
--> statement-breakpoint
CREATE TRIGGER mcp_audit_events_no_delete
BEFORE DELETE ON "mcp_audit_events"
FOR EACH ROW EXECUTE FUNCTION prevent_mcp_audit_event_mutation();
