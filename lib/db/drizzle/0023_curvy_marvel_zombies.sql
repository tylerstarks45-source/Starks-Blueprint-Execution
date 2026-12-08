CREATE TABLE "factory_artifacts" (
	"id" serial PRIMARY KEY NOT NULL,
	"build_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"deployment_id" integer,
	"version" text NOT NULL,
	"artifact_type" text NOT NULL,
	"name" text NOT NULL,
	"digest" text NOT NULL,
	"content" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "factory_builds" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"project_id" integer NOT NULL,
	"asset_id" integer,
	"canonical_asset_id" integer,
	"product_type" text NOT NULL,
	"name" text NOT NULL,
	"objective" text NOT NULL,
	"requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version" text DEFAULT '1.0.0' NOT NULL,
	"source_digest" text,
	"test_status" text DEFAULT 'not_run' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_build_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "factory_deployments" (
	"id" serial PRIMARY KEY NOT NULL,
	"build_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"version" text NOT NULL,
	"adapter" text NOT NULL,
	"status" text DEFAULT 'starting' NOT NULL,
	"target_ref" text,
	"process_pid" integer,
	"workspace_path" text,
	"receipt_digest" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deployed_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "factory_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"build_id" integer NOT NULL,
	"deployment_id" integer,
	"user_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"summary" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "factory_source_files" (
	"id" serial PRIMARY KEY NOT NULL,
	"build_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"version" text NOT NULL,
	"path" text NOT NULL,
	"content" text NOT NULL,
	"sha256" text NOT NULL,
	"file_role" text DEFAULT 'source' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "factory_artifacts_build_idx" ON "factory_artifacts" USING btree ("build_id");--> statement-breakpoint
CREATE INDEX "factory_artifacts_type_idx" ON "factory_artifacts" USING btree ("artifact_type");--> statement-breakpoint
CREATE INDEX "factory_builds_user_idx" ON "factory_builds" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "factory_builds_project_idx" ON "factory_builds" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "factory_builds_business_idx" ON "factory_builds" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "factory_deployments_build_idx" ON "factory_deployments" USING btree ("build_id");--> statement-breakpoint
CREATE INDEX "factory_deployments_user_status_idx" ON "factory_deployments" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "factory_events_build_idx" ON "factory_events" USING btree ("build_id");--> statement-breakpoint
CREATE INDEX "factory_events_user_idx" ON "factory_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "factory_source_files_build_version_idx" ON "factory_source_files" USING btree ("build_id","version");--> statement-breakpoint
CREATE INDEX "factory_source_files_user_idx" ON "factory_source_files" USING btree ("user_id");