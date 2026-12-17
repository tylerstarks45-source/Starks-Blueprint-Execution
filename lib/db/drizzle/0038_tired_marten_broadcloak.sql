CREATE TABLE "engineering_artifacts" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"operation_id" integer,
	"user_id" integer NOT NULL,
	"artifact_type" text NOT NULL,
	"name" text NOT NULL,
	"digest" text NOT NULL,
	"content" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "engineering_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"operation_id" integer,
	"user_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"summary" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "engineering_operations" (
	"id" serial PRIMARY KEY NOT NULL,
	"operation_key" text NOT NULL,
	"workspace_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"operation_type" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"idempotency_key" text,
	"input_digest" text NOT NULL,
	"output_digest" text,
	"timeout_ms" integer,
	"exit_code" integer,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "engineering_operations_operation_key_unique" UNIQUE("operation_key")
);
--> statement-breakpoint
CREATE TABLE "engineering_workspaces" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_key" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"project_id" integer,
	"factory_build_id" integer,
	"name" text NOT NULL,
	"repository_url" text,
	"branch_name" text DEFAULT 'ash/engineering' NOT NULL,
	"root_path" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"lifecycle_phase" text DEFAULT 'understand' NOT NULL,
	"network_policy" text DEFAULT 'isolated' NOT NULL,
	"sandbox_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_activity_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engineering_workspaces_workspace_key_unique" UNIQUE("workspace_key")
);
--> statement-breakpoint
ALTER TABLE "engineering_artifacts" ADD CONSTRAINT "engineering_artifacts_workspace_id_engineering_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."engineering_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_artifacts" ADD CONSTRAINT "engineering_artifacts_operation_id_engineering_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."engineering_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_artifacts" ADD CONSTRAINT "engineering_artifacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_events" ADD CONSTRAINT "engineering_events_workspace_id_engineering_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."engineering_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_events" ADD CONSTRAINT "engineering_events_operation_id_engineering_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."engineering_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_events" ADD CONSTRAINT "engineering_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_operations" ADD CONSTRAINT "engineering_operations_workspace_id_engineering_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."engineering_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_operations" ADD CONSTRAINT "engineering_operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_workspaces" ADD CONSTRAINT "engineering_workspaces_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_workspaces" ADD CONSTRAINT "engineering_workspaces_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_workspaces" ADD CONSTRAINT "engineering_workspaces_project_id_business_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."business_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engineering_workspaces" ADD CONSTRAINT "engineering_workspaces_factory_build_id_factory_builds_id_fk" FOREIGN KEY ("factory_build_id") REFERENCES "public"."factory_builds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engineering_artifacts_workspace_idx" ON "engineering_artifacts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "engineering_artifacts_operation_idx" ON "engineering_artifacts" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "engineering_artifacts_type_idx" ON "engineering_artifacts" USING btree ("artifact_type");--> statement-breakpoint
CREATE INDEX "engineering_events_workspace_idx" ON "engineering_events" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "engineering_events_operation_idx" ON "engineering_events" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "engineering_events_user_idx" ON "engineering_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "engineering_operations_workspace_idx" ON "engineering_operations" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "engineering_operations_user_idx" ON "engineering_operations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "engineering_operations_type_idx" ON "engineering_operations" USING btree ("operation_type");--> statement-breakpoint
CREATE UNIQUE INDEX "engineering_operations_workspace_idempotency_idx" ON "engineering_operations" USING btree ("workspace_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "engineering_workspaces_user_idx" ON "engineering_workspaces" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "engineering_workspaces_business_idx" ON "engineering_workspaces" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "engineering_workspaces_build_idx" ON "engineering_workspaces" USING btree ("factory_build_id");--> statement-breakpoint
CREATE INDEX "engineering_workspaces_status_idx" ON "engineering_workspaces" USING btree ("status");