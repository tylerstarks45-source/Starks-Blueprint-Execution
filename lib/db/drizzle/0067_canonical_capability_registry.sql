CREATE TABLE "canonical_capabilities" (
	"id" serial PRIMARY KEY NOT NULL,
	"canonical_id" text NOT NULL,
	"record_type" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"original_program" text DEFAULT '' NOT NULL,
	"authoritative_owner" text DEFAULT '' NOT NULL,
	"responsible_brain_or_system" text DEFAULT '' NOT NULL,
	"implementation_entry_points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consuming_brains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ash_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"api_operations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required_permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model_requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"database_dependencies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"worker_dependencies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resource_accounting_requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"operational_maturity" text DEFAULT 'implemented_unverified' NOT NULL,
	"controlled_evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"live_evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"known_limitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"frontend_integration_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_identity" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" text DEFAULT 'reconciliation/v1' NOT NULL,
	"source_hash" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canonical_capability_aliases" (
	"id" serial PRIMARY KEY NOT NULL,
	"canonical_capability_db_id" integer NOT NULL,
	"canonical_id" text NOT NULL,
	"alias" text NOT NULL,
	"source_program" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canonical_capability_registry_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"actor" text DEFAULT 'system' NOT NULL,
	"canonical_capability_db_id" integer,
	"canonical_id" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capability_reuse_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"decision_id" text NOT NULL,
	"user_id" integer,
	"business_id" integer,
	"requester" text DEFAULT 'ash' NOT NULL,
	"objective" text DEFAULT '' NOT NULL,
	"proposed_capability_name" text NOT NULL,
	"canonical_capability_db_id" integer,
	"canonical_id" text,
	"outcome" text NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"similarity_score_basis_points" integer DEFAULT 0 NOT NULL,
	"search_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"new_implementation_reason" text DEFAULT '' NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "canonical_capability_aliases" ADD CONSTRAINT "canonical_capability_aliases_canonical_capability_db_id_canonical_capabilities_id_fk" FOREIGN KEY ("canonical_capability_db_id") REFERENCES "public"."canonical_capabilities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canonical_capability_registry_events" ADD CONSTRAINT "canonical_capability_registry_events_canonical_capability_db_id_canonical_capabilities_id_fk" FOREIGN KEY ("canonical_capability_db_id") REFERENCES "public"."canonical_capabilities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capability_reuse_decisions" ADD CONSTRAINT "capability_reuse_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capability_reuse_decisions" ADD CONSTRAINT "capability_reuse_decisions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capability_reuse_decisions" ADD CONSTRAINT "capability_reuse_decisions_canonical_capability_db_id_canonical_capabilities_id_fk" FOREIGN KEY ("canonical_capability_db_id") REFERENCES "public"."canonical_capabilities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "canonical_capabilities_canonical_id_uidx" ON "canonical_capabilities" USING btree ("canonical_id");--> statement-breakpoint
CREATE INDEX "canonical_capabilities_record_type_idx" ON "canonical_capabilities" USING btree ("record_type","status");--> statement-breakpoint
CREATE INDEX "canonical_capabilities_owner_idx" ON "canonical_capabilities" USING btree ("authoritative_owner");--> statement-breakpoint
CREATE INDEX "canonical_capabilities_name_idx" ON "canonical_capabilities" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "canonical_capability_aliases_pair_uidx" ON "canonical_capability_aliases" USING btree ("canonical_id","alias");--> statement-breakpoint
CREATE INDEX "canonical_capability_aliases_alias_idx" ON "canonical_capability_aliases" USING btree ("alias");--> statement-breakpoint
CREATE INDEX "canonical_capability_aliases_canonical_idx" ON "canonical_capability_aliases" USING btree ("canonical_id");--> statement-breakpoint
CREATE INDEX "canonical_capability_registry_events_type_idx" ON "canonical_capability_registry_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE INDEX "canonical_capability_registry_events_canonical_idx" ON "canonical_capability_registry_events" USING btree ("canonical_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "capability_reuse_decisions_decision_id_uidx" ON "capability_reuse_decisions" USING btree ("decision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "capability_reuse_decisions_user_idem_uidx" ON "capability_reuse_decisions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "capability_reuse_decisions_null_user_idem_uidx" ON "capability_reuse_decisions" USING btree ("idempotency_key") WHERE "capability_reuse_decisions"."user_id" is null and "capability_reuse_decisions"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "capability_reuse_decisions_user_idx" ON "capability_reuse_decisions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "capability_reuse_decisions_outcome_idx" ON "capability_reuse_decisions" USING btree ("outcome");