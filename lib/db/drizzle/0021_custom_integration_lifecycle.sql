CREATE TABLE "custom_integration_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"integration_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"package_digest" text NOT NULL,
	"source_evidence" jsonb,
	"rollback_of_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custom_integrations" ADD COLUMN "business_id" integer;--> statement-breakpoint
ALTER TABLE "custom_integrations" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_integrations" ADD COLUMN "package_digest" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_integrations" ADD COLUMN "source_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "custom_integrations" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "custom_integration_versions" ADD CONSTRAINT "custom_integration_versions_integration_id_custom_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."custom_integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_integration_versions" ADD CONSTRAINT "custom_integration_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_integration_versions" ADD CONSTRAINT "custom_integration_versions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_integration_versions_integration_version_idx" ON "custom_integration_versions" USING btree ("integration_id","version");--> statement-breakpoint
CREATE INDEX "custom_integration_versions_user_idx" ON "custom_integration_versions" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "custom_integrations" ADD CONSTRAINT "custom_integrations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_integrations_business_idx" ON "custom_integrations" USING btree ("business_id");