CREATE TABLE "compute_credential_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"session_db_id" integer NOT NULL,
	"business_id" integer,
	"workspace_id" integer,
	"credential_key" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"idempotency_key" text NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "compute_credential_grants" ADD CONSTRAINT "compute_credential_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credential_grants" ADD CONSTRAINT "compute_credential_grants_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credential_grants" ADD CONSTRAINT "compute_credential_grants_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credential_grants" ADD CONSTRAINT "compute_credential_grants_workspace_id_business_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."business_workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credential_grants_grant_uidx" ON "compute_credential_grants" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credential_grants_idem_uidx" ON "compute_credential_grants" USING btree ("session_db_id","user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_credential_grants_user_idx" ON "compute_credential_grants" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_credential_grants_session_idx" ON "compute_credential_grants" USING btree ("session_db_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_credential_grants_expiry_idx" ON "compute_credential_grants" USING btree ("status","expires_at");