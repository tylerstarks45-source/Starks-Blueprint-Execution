CREATE TABLE "secure_transfer_credential_rotations" (
	"id" serial PRIMARY KEY NOT NULL,
	"rotation_id" text NOT NULL,
	"transfer_db_id" integer NOT NULL,
	"business_connection_db_id" integer,
	"business_id" integer,
	"platform_name" text NOT NULL,
	"seller_credential_ref_id" integer,
	"rotation_status" text DEFAULT 'pending' NOT NULL,
	"provider_transfer_status" text DEFAULT 'coordination_recorded' NOT NULL,
	"seller_access_revoked" boolean DEFAULT false NOT NULL,
	"buyer_reconnection_status" text DEFAULT 'pending' NOT NULL,
	"rotation_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rotated_at" timestamp with time zone,
	"reconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secure_transfer_data_rooms" (
	"id" serial PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"transfer_db_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"buyer_user_id" integer NOT NULL,
	"status" text DEFAULT 'sealed' NOT NULL,
	"access_scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confidential_package" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"risk_register" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"granted_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"access_revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secure_transfer_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"transfer_db_id" integer NOT NULL,
	"actor_user_id" integer,
	"event_type" text NOT NULL,
	"stage" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secure_transfer_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"transfer_db_id" integer NOT NULL,
	"business_id" integer,
	"asset_db_id" integer,
	"item_type" text NOT NULL,
	"item_key" text NOT NULL,
	"name" text NOT NULL,
	"included" boolean DEFAULT true NOT NULL,
	"transfer_status" text DEFAULT 'pending' NOT NULL,
	"dependency_map" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"provider_restriction" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_reference" text,
	"integrity_checksum" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"transferred_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secure_transfer_knowledge_handoffs" (
	"id" serial PRIMARY KEY NOT NULL,
	"handoff_id" text NOT NULL,
	"transfer_db_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"payload_hash" text NOT NULL,
	"included_categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"excluded_categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"buyer_knowledge_entry_id" integer,
	"preservation_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secure_transfer_recovery_points" (
	"id" serial PRIMARY KEY NOT NULL,
	"recovery_point_id" text NOT NULL,
	"transfer_db_id" integer NOT NULL,
	"checkpoint_stage" text NOT NULL,
	"ownership_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"connection_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"asset_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"integrity_checksum" text NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secure_transfers" (
	"id" serial PRIMARY KEY NOT NULL,
	"transfer_id" text NOT NULL,
	"transaction_db_id" integer,
	"listing_db_id" integer,
	"seller_user_id" integer NOT NULL,
	"buyer_user_id" integer NOT NULL,
	"scope" text DEFAULT 'business' NOT NULL,
	"primary_business_id" integer,
	"business_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'listed' NOT NULL,
	"dispute_status" text,
	"dispute_reason" text,
	"amount_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"authorization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"agreement" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payment_verification" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"escrow_contract" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"financial_controls" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"transfer_plan" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"backup_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"integrity" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recovery" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completion_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "secure_transfer_credential_rotations" ADD CONSTRAINT "secure_transfer_credential_rotations_transfer_db_id_secure_transfers_id_fk" FOREIGN KEY ("transfer_db_id") REFERENCES "public"."secure_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_credential_rotations" ADD CONSTRAINT "secure_transfer_credential_rotations_business_connection_db_id_business_connections_id_fk" FOREIGN KEY ("business_connection_db_id") REFERENCES "public"."business_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_credential_rotations" ADD CONSTRAINT "secure_transfer_credential_rotations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_data_rooms" ADD CONSTRAINT "secure_transfer_data_rooms_transfer_db_id_secure_transfers_id_fk" FOREIGN KEY ("transfer_db_id") REFERENCES "public"."secure_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_data_rooms" ADD CONSTRAINT "secure_transfer_data_rooms_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_data_rooms" ADD CONSTRAINT "secure_transfer_data_rooms_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_events" ADD CONSTRAINT "secure_transfer_events_transfer_db_id_secure_transfers_id_fk" FOREIGN KEY ("transfer_db_id") REFERENCES "public"."secure_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_events" ADD CONSTRAINT "secure_transfer_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_items" ADD CONSTRAINT "secure_transfer_items_transfer_db_id_secure_transfers_id_fk" FOREIGN KEY ("transfer_db_id") REFERENCES "public"."secure_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_items" ADD CONSTRAINT "secure_transfer_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_knowledge_handoffs" ADD CONSTRAINT "secure_transfer_knowledge_handoffs_transfer_db_id_secure_transfers_id_fk" FOREIGN KEY ("transfer_db_id") REFERENCES "public"."secure_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_knowledge_handoffs" ADD CONSTRAINT "secure_transfer_knowledge_handoffs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfer_recovery_points" ADD CONSTRAINT "secure_transfer_recovery_points_transfer_db_id_secure_transfers_id_fk" FOREIGN KEY ("transfer_db_id") REFERENCES "public"."secure_transfers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfers" ADD CONSTRAINT "secure_transfers_transaction_db_id_sgg_exchange_transactions_id_fk" FOREIGN KEY ("transaction_db_id") REFERENCES "public"."sgg_exchange_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfers" ADD CONSTRAINT "secure_transfers_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfers" ADD CONSTRAINT "secure_transfers_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfers" ADD CONSTRAINT "secure_transfers_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secure_transfers" ADD CONSTRAINT "secure_transfers_primary_business_id_businesses_id_fk" FOREIGN KEY ("primary_business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_credential_rotations_id_uidx" ON "secure_transfer_credential_rotations" USING btree ("rotation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_credential_rotations_connection_uidx" ON "secure_transfer_credential_rotations" USING btree ("transfer_db_id","business_connection_db_id");--> statement-breakpoint
CREATE INDEX "secure_transfer_credential_rotations_transfer_idx" ON "secure_transfer_credential_rotations" USING btree ("transfer_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_data_rooms_id_uidx" ON "secure_transfer_data_rooms" USING btree ("room_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_data_rooms_transfer_uidx" ON "secure_transfer_data_rooms" USING btree ("transfer_db_id");--> statement-breakpoint
CREATE INDEX "secure_transfer_data_rooms_buyer_idx" ON "secure_transfer_data_rooms" USING btree ("buyer_user_id","status");--> statement-breakpoint
CREATE INDEX "secure_transfer_events_transfer_idx" ON "secure_transfer_events" USING btree ("transfer_db_id","created_at");--> statement-breakpoint
CREATE INDEX "secure_transfer_events_actor_idx" ON "secure_transfer_events" USING btree ("actor_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_items_id_uidx" ON "secure_transfer_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_items_key_uidx" ON "secure_transfer_items" USING btree ("transfer_db_id","item_key");--> statement-breakpoint
CREATE INDEX "secure_transfer_items_transfer_idx" ON "secure_transfer_items" USING btree ("transfer_db_id","included");--> statement-breakpoint
CREATE INDEX "secure_transfer_items_business_idx" ON "secure_transfer_items" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_knowledge_handoffs_id_uidx" ON "secure_transfer_knowledge_handoffs" USING btree ("handoff_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_knowledge_handoffs_business_uidx" ON "secure_transfer_knowledge_handoffs" USING btree ("transfer_db_id","business_id");--> statement-breakpoint
CREATE INDEX "secure_transfer_knowledge_handoffs_transfer_idx" ON "secure_transfer_knowledge_handoffs" USING btree ("transfer_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_recovery_points_id_uidx" ON "secure_transfer_recovery_points" USING btree ("recovery_point_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfer_recovery_points_stage_uidx" ON "secure_transfer_recovery_points" USING btree ("transfer_db_id","checkpoint_stage");--> statement-breakpoint
CREATE INDEX "secure_transfer_recovery_points_transfer_idx" ON "secure_transfer_recovery_points" USING btree ("transfer_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfers_id_uidx" ON "secure_transfers" USING btree ("transfer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfers_transaction_uidx" ON "secure_transfers" USING btree ("transaction_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secure_transfers_idem_uidx" ON "secure_transfers" USING btree ("seller_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "secure_transfers_seller_idx" ON "secure_transfers" USING btree ("seller_user_id","state");--> statement-breakpoint
CREATE INDEX "secure_transfers_buyer_idx" ON "secure_transfers" USING btree ("buyer_user_id","state");