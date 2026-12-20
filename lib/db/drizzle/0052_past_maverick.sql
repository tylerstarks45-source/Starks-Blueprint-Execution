CREATE TABLE "compute_credit_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"available_micros" bigint DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"consumed_micros" bigint DEFAULT 0 NOT NULL,
	"lifetime_purchased_micros" bigint DEFAULT 0 NOT NULL,
	"lifetime_refunded_micros" bigint DEFAULT 0 NOT NULL,
	"lifetime_disputed_micros" bigint DEFAULT 0 NOT NULL,
	"monthly_spend_limit_micros" bigint,
	"low_balance_threshold_micros" bigint,
	"auto_replenish_enabled" boolean DEFAULT false NOT NULL,
	"auto_replenish_threshold_micros" bigint DEFAULT 0 NOT NULL,
	"auto_replenish_amount_micros" bigint DEFAULT 0 NOT NULL,
	"auto_replenish_monthly_cap_micros" bigint DEFAULT 0 NOT NULL,
	"auto_replenish_authorized_at" timestamp with time zone,
	"emergency_spend_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_credit_ledger_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"entry_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"compute_session_db_id" integer,
	"reservation_db_id" integer,
	"entry_type" text NOT NULL,
	"amount_micros" bigint NOT NULL,
	"available_delta_micros" bigint NOT NULL,
	"reserved_delta_micros" bigint NOT NULL,
	"consumed_delta_micros" bigint NOT NULL,
	"available_after_micros" bigint NOT NULL,
	"reserved_after_micros" bigint NOT NULL,
	"consumed_after_micros" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"reference_type" text,
	"reference_id" text,
	"stripe_event_id" text,
	"stripe_checkout_session_id" text,
	"stripe_payment_intent_id" text,
	"actor_type" text DEFAULT 'system' NOT NULL,
	"actor_user_id" integer,
	"reason" text DEFAULT '' NOT NULL,
	"correction_of_entry_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_credit_payment_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"stripe_event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"stripe_object_id" text,
	"payload_hash" text NOT NULL,
	"status" text DEFAULT 'processed' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "compute_credit_purchases" (
	"id" serial PRIMARY KEY NOT NULL,
	"purchase_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"amount_micros" bigint NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"stripe_checkout_session_id" text,
	"stripe_payment_intent_id" text,
	"stripe_customer_id" text,
	"receipt_url" text,
	"failure_reason" text,
	"issued_micros" bigint DEFAULT 0 NOT NULL,
	"debited_micros" bigint DEFAULT 0 NOT NULL,
	"held_micros" bigint DEFAULT 0 NOT NULL,
	"reversed_micros" bigint DEFAULT 0 NOT NULL,
	"processor_fee_micros" bigint,
	"tax_micros" bigint,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "compute_credit_reservations" (
	"id" serial PRIMARY KEY NOT NULL,
	"reservation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"compute_session_db_id" integer,
	"provider_id" text NOT NULL,
	"task_key" text,
	"status" text DEFAULT 'active' NOT NULL,
	"amount_micros" bigint NOT NULL,
	"consumed_micros" bigint DEFAULT 0 NOT NULL,
	"released_micros" bigint DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"idempotency_key" text NOT NULL,
	"ledger_entry_id" text,
	"last_reconciled_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "compute_provider_rate_cards" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"profile_key" text NOT NULL,
	"rate_card_version" text NOT NULL,
	"micros_per_hour" bigint NOT NULL,
	"resource_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'unverified' NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_to" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"source" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_spending_limits" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"scope_type" text NOT NULL,
	"scope_key" text NOT NULL,
	"window" text DEFAULT 'monthly' NOT NULL,
	"limit_micros" bigint NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compute_usage_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"usage_record_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer,
	"compute_session_db_id" integer,
	"reservation_db_id" integer,
	"provider_id" text NOT NULL,
	"provider_computer_id" text,
	"task_key" text,
	"status" text DEFAULT 'metered' NOT NULL,
	"amount_micros" bigint NOT NULL,
	"usage_started_at" timestamp with time zone NOT NULL,
	"usage_ended_at" timestamp with time zone NOT NULL,
	"metered_at" timestamp with time zone,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "compute_sessions" ADD COLUMN "task_key" text;--> statement-breakpoint
ALTER TABLE "compute_credit_accounts" ADD CONSTRAINT "compute_credit_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_purchases" ADD CONSTRAINT "compute_credit_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_spending_limits" ADD CONSTRAINT "compute_spending_limits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_reservation_db_id_compute_credit_reservations_id_fk" FOREIGN KEY ("reservation_db_id") REFERENCES "public"."compute_credit_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_accounts_user_uidx" ON "compute_credit_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_ledger_entry_uidx" ON "compute_credit_ledger_entries" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_ledger_idem_uidx" ON "compute_credit_ledger_entries" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_credit_ledger_user_idx" ON "compute_credit_ledger_entries" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_ledger_business_idx" ON "compute_credit_ledger_entries" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_ledger_session_idx" ON "compute_credit_ledger_entries" USING btree ("compute_session_db_id","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_ledger_type_idx" ON "compute_credit_ledger_entries" USING btree ("entry_type","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_ledger_stripe_event_idx" ON "compute_credit_ledger_entries" USING btree ("stripe_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_payment_events_event_uidx" ON "compute_credit_payment_events" USING btree ("stripe_event_id");--> statement-breakpoint
CREATE INDEX "compute_credit_payment_events_type_idx" ON "compute_credit_payment_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_purchases_purchase_uidx" ON "compute_credit_purchases" USING btree ("purchase_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_purchases_idem_uidx" ON "compute_credit_purchases" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_purchases_checkout_uidx" ON "compute_credit_purchases" USING btree ("stripe_checkout_session_id");--> statement-breakpoint
CREATE INDEX "compute_credit_purchases_user_idx" ON "compute_credit_purchases" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_purchases_payment_intent_idx" ON "compute_credit_purchases" USING btree ("stripe_payment_intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_reservations_reservation_uidx" ON "compute_credit_reservations" USING btree ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_credit_reservations_idem_uidx" ON "compute_credit_reservations" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_credit_reservations_user_idx" ON "compute_credit_reservations" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_reservations_business_idx" ON "compute_credit_reservations" USING btree ("business_id","status","created_at");--> statement-breakpoint
CREATE INDEX "compute_credit_reservations_session_idx" ON "compute_credit_reservations" USING btree ("compute_session_db_id","status");--> statement-breakpoint
CREATE INDEX "compute_credit_reservations_expiry_idx" ON "compute_credit_reservations" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "compute_credit_reservations_provider_idx" ON "compute_credit_reservations" USING btree ("provider_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_provider_rate_cards_uidx" ON "compute_provider_rate_cards" USING btree ("provider_id","profile_key","rate_card_version");--> statement-breakpoint
CREATE INDEX "compute_provider_rate_cards_active_idx" ON "compute_provider_rate_cards" USING btree ("provider_id","profile_key","status","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_spending_limits_scope_uidx" ON "compute_spending_limits" USING btree ("user_id","scope_type","scope_key","window");--> statement-breakpoint
CREATE INDEX "compute_spending_limits_lookup_idx" ON "compute_spending_limits" USING btree ("scope_type","scope_key","window","active");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_usage_records_usage_uidx" ON "compute_usage_records" USING btree ("usage_record_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_usage_records_idem_uidx" ON "compute_usage_records" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "compute_usage_records_user_idx" ON "compute_usage_records" USING btree ("user_id","usage_ended_at");--> statement-breakpoint
CREATE INDEX "compute_usage_records_business_idx" ON "compute_usage_records" USING btree ("business_id","usage_ended_at");--> statement-breakpoint
CREATE INDEX "compute_usage_records_session_idx" ON "compute_usage_records" USING btree ("compute_session_db_id","usage_ended_at");--> statement-breakpoint
CREATE INDEX "compute_usage_records_reservation_idx" ON "compute_usage_records" USING btree ("reservation_db_id","usage_ended_at");--> statement-breakpoint
CREATE INDEX "compute_usage_records_provider_idx" ON "compute_usage_records" USING btree ("provider_id","usage_ended_at");--> statement-breakpoint
CREATE INDEX "compute_sessions_task_idx" ON "compute_sessions" USING btree ("user_id","task_key","state");--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_compute_credit_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'compute_credit_ledger_entries is immutable; insert a compensating ledger entry instead';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER compute_credit_ledger_no_update
BEFORE UPDATE ON "compute_credit_ledger_entries"
FOR EACH ROW EXECUTE FUNCTION prevent_compute_credit_ledger_mutation();--> statement-breakpoint
CREATE TRIGGER compute_credit_ledger_no_delete
BEFORE DELETE ON "compute_credit_ledger_entries"
FOR EACH ROW EXECUTE FUNCTION prevent_compute_credit_ledger_mutation();
--> statement-breakpoint
ALTER TABLE "compute_credit_accounts" ADD CONSTRAINT "compute_credit_accounts_nonnegative_ck" CHECK ("reserved_micros" >= 0 AND "consumed_micros" >= 0 AND "lifetime_purchased_micros" >= 0 AND "lifetime_refunded_micros" >= 0 AND "lifetime_disputed_micros" >= 0);
--> statement-breakpoint
ALTER TABLE "compute_credit_purchases" ADD CONSTRAINT "compute_credit_purchases_amounts_ck" CHECK ("amount_micros" > 0 AND "issued_micros" >= 0 AND "reversed_micros" >= 0 AND "held_micros" >= 0 AND "debited_micros" >= 0);
--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_amounts_ck" CHECK ("amount_micros" > 0 AND "consumed_micros" >= 0 AND "released_micros" >= 0 AND "consumed_micros" + "released_micros" <= "amount_micros");
--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_amount_positive_ck" CHECK ("amount_micros" > 0);
--> statement-breakpoint
ALTER TABLE "compute_provider_rate_cards" ADD CONSTRAINT "compute_provider_rate_cards_positive_ck" CHECK ("micros_per_hour" > 0);
--> statement-breakpoint
ALTER TABLE "compute_spending_limits" ADD CONSTRAINT "compute_spending_limits_positive_ck" CHECK ("limit_micros" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX "compute_spending_limits_owner_scope_uidx" ON "compute_spending_limits" USING btree (COALESCE("user_id", 0), "scope_type", "scope_key", "window");
