CREATE TABLE "economy_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"wallet_db_id" integer,
	"entity_type" text NOT NULL,
	"entity_db_id" integer,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy_growth_experiments" (
	"id" serial PRIMARY KEY NOT NULL,
	"experiment_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"name" text NOT NULL,
	"hypothesis" text NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"risk_max_cents" integer NOT NULL,
	"reinvestment_percent" integer DEFAULT 30 NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evaluation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy_ledger_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"entry_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"wallet_db_id" integer,
	"category" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"cash_impact_cents" integer DEFAULT 0 NOT NULL,
	"liability_impact_cents" integer DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy_measure_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"currency" text NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy_reconciliations" (
	"id" serial PRIMARY KEY NOT NULL,
	"reconciliation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"currency" text,
	"status" text NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"wallet_summaries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy_reservations" (
	"id" serial PRIMARY KEY NOT NULL,
	"reservation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"wallet_db_id" integer NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"purpose" text NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"settled_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"reversed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economy_wallets" (
	"id" serial PRIMARY KEY NOT NULL,
	"wallet_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"name" text NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"cash_cents" integer DEFAULT 0 NOT NULL,
	"reserved_cents" integer DEFAULT 0 NOT NULL,
	"liability_cents" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "economy_events" ADD CONSTRAINT "economy_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_events" ADD CONSTRAINT "economy_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_events" ADD CONSTRAINT "economy_events_wallet_db_id_economy_wallets_id_fk" FOREIGN KEY ("wallet_db_id") REFERENCES "public"."economy_wallets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_growth_experiments" ADD CONSTRAINT "economy_growth_experiments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_growth_experiments" ADD CONSTRAINT "economy_growth_experiments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_ledger_entries" ADD CONSTRAINT "economy_ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_ledger_entries" ADD CONSTRAINT "economy_ledger_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_ledger_entries" ADD CONSTRAINT "economy_ledger_entries_wallet_db_id_economy_wallets_id_fk" FOREIGN KEY ("wallet_db_id") REFERENCES "public"."economy_wallets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_measure_events" ADD CONSTRAINT "economy_measure_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_measure_events" ADD CONSTRAINT "economy_measure_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_reconciliations" ADD CONSTRAINT "economy_reconciliations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_reconciliations" ADD CONSTRAINT "economy_reconciliations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_reservations" ADD CONSTRAINT "economy_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_reservations" ADD CONSTRAINT "economy_reservations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_reservations" ADD CONSTRAINT "economy_reservations_wallet_db_id_economy_wallets_id_fk" FOREIGN KEY ("wallet_db_id") REFERENCES "public"."economy_wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_wallets" ADD CONSTRAINT "economy_wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economy_wallets" ADD CONSTRAINT "economy_wallets_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "economy_events_business_idx" ON "economy_events" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "economy_events_wallet_idx" ON "economy_events" USING btree ("wallet_db_id");--> statement-breakpoint
CREATE INDEX "economy_growth_business_idx" ON "economy_growth_experiments" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_growth_id_uidx" ON "economy_growth_experiments" USING btree ("experiment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_growth_idem_uidx" ON "economy_growth_experiments" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "economy_ledger_business_idx" ON "economy_ledger_entries" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "economy_ledger_wallet_idx" ON "economy_ledger_entries" USING btree ("wallet_db_id");--> statement-breakpoint
CREATE INDEX "economy_ledger_currency_idx" ON "economy_ledger_entries" USING btree ("business_id","currency");--> statement-breakpoint
CREATE INDEX "economy_ledger_category_idx" ON "economy_ledger_entries" USING btree ("category");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_ledger_id_uidx" ON "economy_ledger_entries" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_ledger_idem_uidx" ON "economy_ledger_entries" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "economy_measure_business_idx" ON "economy_measure_events" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "economy_measure_type_idx" ON "economy_measure_events" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "economy_measure_currency_idx" ON "economy_measure_events" USING btree ("business_id","currency","event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_measure_id_uidx" ON "economy_measure_events" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_measure_idem_uidx" ON "economy_measure_events" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "economy_reconciliations_business_idx" ON "economy_reconciliations" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_reconciliations_id_uidx" ON "economy_reconciliations" USING btree ("reconciliation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_reconciliations_idem_uidx" ON "economy_reconciliations" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "economy_reservations_wallet_idx" ON "economy_reservations" USING btree ("wallet_db_id");--> statement-breakpoint
CREATE INDEX "economy_reservations_business_idx" ON "economy_reservations" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "economy_reservations_status_idx" ON "economy_reservations" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_reservations_id_uidx" ON "economy_reservations" USING btree ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_reservations_idem_uidx" ON "economy_reservations" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "economy_wallets_business_idx" ON "economy_wallets" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "economy_wallets_currency_idx" ON "economy_wallets" USING btree ("business_id","currency");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_wallets_id_uidx" ON "economy_wallets" USING btree ("wallet_id");--> statement-breakpoint
CREATE UNIQUE INDEX "economy_wallets_idem_uidx" ON "economy_wallets" USING btree ("business_id","idempotency_key");