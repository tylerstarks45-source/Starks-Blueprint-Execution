CREATE TABLE "nexus_compute_account_restrictions" (
	"id" serial PRIMARY KEY NOT NULL,
	"restriction_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"concurrent_computer_limit" integer,
	"spend_blocked" boolean DEFAULT false NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_user_id" integer,
	"updated_by_user_id" integer,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nexus_compute_security_policies" (
	"id" serial PRIMARY KEY NOT NULL,
	"policy_id" text NOT NULL,
	"scope_key" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"session_retention_days" integer DEFAULT 30 NOT NULL,
	"artifact_retention_days" integer DEFAULT 90 NOT NULL,
	"viewport_recording_retention_days" integer DEFAULT 30 NOT NULL,
	"event_retention_days" integer DEFAULT 90 NOT NULL,
	"preserve_approved_artifacts" boolean DEFAULT true NOT NULL,
	"data_classification" text DEFAULT 'private_customer_business_data' NOT NULL,
	"network_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prompt_injection_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "nexus_compute_account_restrictions" ADD CONSTRAINT "nexus_compute_account_restrictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_compute_account_restrictions" ADD CONSTRAINT "nexus_compute_account_restrictions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_compute_account_restrictions" ADD CONSTRAINT "nexus_compute_account_restrictions_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_compute_security_policies" ADD CONSTRAINT "nexus_compute_security_policies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_compute_security_policies" ADD CONSTRAINT "nexus_compute_security_policies_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_compute_security_policies" ADD CONSTRAINT "nexus_compute_security_policies_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus_compute_security_policies" ADD CONSTRAINT "nexus_compute_security_policies_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "nexus_compute_account_restrictions_restriction_uidx" ON "nexus_compute_account_restrictions" USING btree ("restriction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "nexus_compute_account_restrictions_user_uidx" ON "nexus_compute_account_restrictions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "nexus_compute_account_restrictions_status_idx" ON "nexus_compute_account_restrictions" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "nexus_compute_security_policies_policy_uidx" ON "nexus_compute_security_policies" USING btree ("policy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "nexus_compute_security_policies_scope_uidx" ON "nexus_compute_security_policies" USING btree ("scope_key");--> statement-breakpoint
CREATE INDEX "nexus_compute_security_policies_user_idx" ON "nexus_compute_security_policies" USING btree ("user_id","business_id","workspace_id");--> statement-breakpoint
ALTER TABLE "nexus_compute_security_policies" ADD CONSTRAINT "nexus_compute_security_retention_bounds_chk" CHECK ("session_retention_days" BETWEEN 1 AND 3650 AND "artifact_retention_days" BETWEEN 1 AND 3650 AND "viewport_recording_retention_days" BETWEEN 1 AND 3650 AND "event_retention_days" BETWEEN 1 AND 3650);--> statement-breakpoint
ALTER TABLE "nexus_compute_security_policies" ADD CONSTRAINT "nexus_compute_security_preserve_artifacts_chk" CHECK ("preserve_approved_artifacts" = true);--> statement-breakpoint
ALTER TABLE "nexus_compute_account_restrictions" ADD CONSTRAINT "nexus_compute_account_restrictions_status_chk" CHECK ("status" IN ('active','restricted','suspended'));--> statement-breakpoint
ALTER TABLE "nexus_compute_account_restrictions" ADD CONSTRAINT "nexus_compute_account_restrictions_limit_chk" CHECK ("concurrent_computer_limit" IS NULL OR "concurrent_computer_limit" BETWEEN 0 AND 100);
