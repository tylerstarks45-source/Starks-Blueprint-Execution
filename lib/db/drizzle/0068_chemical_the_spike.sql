CREATE TABLE "legacy_credit_compatibility_states" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"migration_version" text NOT NULL,
	"conversion_micros_per_legacy_credit" bigint NOT NULL,
	"monthly_cycle_key" text,
	"monthly_legacy_credits_converted" integer DEFAULT 0 NOT NULL,
	"wallet_legacy_credits_converted" integer DEFAULT 0 NOT NULL,
	"total_legacy_credits_converted" integer DEFAULT 0 NOT NULL,
	"total_micros_converted" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"reversal_ledger_entry_id" text,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_credit_compatibility_nonnegative_ck" CHECK ("monthly_legacy_credits_converted" >= 0 AND "wallet_legacy_credits_converted" >= 0 AND "total_legacy_credits_converted" >= 0 AND "total_micros_converted" >= 0)
);
--> statement-breakpoint
ALTER TABLE "legacy_credit_compatibility_states" ADD CONSTRAINT "legacy_credit_compatibility_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_credit_compatibility_user_uidx" ON "legacy_credit_compatibility_states" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "legacy_credit_compatibility_status_idx" ON "legacy_credit_compatibility_states" USING btree ("status","updated_at");
--> statement-breakpoint
-- Governed default global provider exposure ceilings required for strict prepaid compute execution.
-- These are finite safety ceilings only; customer execution remains limited first by exact prepaid balances.
INSERT INTO "compute_spending_limits" ("user_id", "scope_type", "scope_key", "window", "limit_micros", "active", "created_by_user_id", "created_at", "updated_at")
SELECT NULL, 'global_provider', 'openrouter', 'monthly', 100000000000, true, NULL, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "compute_spending_limits" WHERE "user_id" IS NULL AND "scope_type" = 'global_provider' AND "scope_key" = 'openrouter' AND "window" = 'monthly');
--> statement-breakpoint
INSERT INTO "compute_spending_limits" ("user_id", "scope_type", "scope_key", "window", "limit_micros", "active", "created_by_user_id", "created_at", "updated_at")
SELECT NULL, 'global_provider', 'e2b', 'monthly', 100000000000, true, NULL, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "compute_spending_limits" WHERE "user_id" IS NULL AND "scope_type" = 'global_provider' AND "scope_key" = 'e2b' AND "window" = 'monthly');
--> statement-breakpoint
INSERT INTO "compute_spending_limits" ("user_id", "scope_type", "scope_key", "window", "limit_micros", "active", "created_by_user_id", "created_at", "updated_at")
SELECT NULL, 'global_provider', 'runtime-worker', 'monthly', 100000000000, true, NULL, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "compute_spending_limits" WHERE "user_id" IS NULL AND "scope_type" = 'global_provider' AND "scope_key" = 'runtime-worker' AND "window" = 'monthly');
