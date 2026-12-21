DROP INDEX IF EXISTS "compute_spending_limits_owner_scope_uidx";--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" DROP CONSTRAINT "compute_credit_ledger_entries_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" DROP CONSTRAINT "compute_credit_ledger_entries_business_id_businesses_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" DROP CONSTRAINT "compute_credit_ledger_entries_compute_session_db_id_compute_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_purchases" DROP CONSTRAINT "compute_credit_purchases_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" DROP CONSTRAINT "compute_credit_reservations_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" DROP CONSTRAINT "compute_credit_reservations_business_id_businesses_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" DROP CONSTRAINT "compute_credit_reservations_compute_session_db_id_compute_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_usage_records" DROP CONSTRAINT "compute_usage_records_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_reservation_db_id_compute_credit_reservations_id_fk" FOREIGN KEY ("reservation_db_id") REFERENCES "public"."compute_credit_reservations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_ledger_entries" ADD CONSTRAINT "compute_credit_ledger_entries_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_purchases" ADD CONSTRAINT "compute_credit_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_optimization_decisions" ADD CONSTRAINT "compute_optimization_decisions_reuse_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("reuse_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_optimization_decisions" ADD CONSTRAINT "compute_optimization_decisions_batch_db_id_compute_workload_batches_id_fk" FOREIGN KEY ("batch_db_id") REFERENCES "public"."compute_workload_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_spending_limits" ADD CONSTRAINT "compute_spending_limits_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compute_spending_limits_global_scope_uidx" ON "compute_spending_limits" USING btree ("scope_type","scope_key","window") WHERE "compute_spending_limits"."user_id" is null;--> statement-breakpoint
ALTER TABLE "compute_credit_accounts" DROP CONSTRAINT IF EXISTS "compute_credit_accounts_nonnegative_ck";--> statement-breakpoint
ALTER TABLE "compute_credit_accounts" ADD CONSTRAINT "compute_credit_accounts_nonnegative_ck" CHECK ("reserved_micros" >= 0 AND "consumed_micros" >= 0 AND "lifetime_purchased_micros" >= 0 AND "lifetime_refunded_micros" >= 0 AND "lifetime_disputed_micros" >= 0);--> statement-breakpoint
ALTER TABLE "compute_credit_purchases" DROP CONSTRAINT IF EXISTS "compute_credit_purchases_amounts_ck";--> statement-breakpoint
ALTER TABLE "compute_credit_purchases" ADD CONSTRAINT "compute_credit_purchases_amounts_ck" CHECK ("amount_micros" > 0 AND "issued_micros" >= 0 AND "reversed_micros" >= 0 AND "held_micros" >= 0 AND "debited_micros" >= 0);--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" DROP CONSTRAINT IF EXISTS "compute_credit_reservations_amounts_ck";--> statement-breakpoint
ALTER TABLE "compute_credit_reservations" ADD CONSTRAINT "compute_credit_reservations_amounts_ck" CHECK ("amount_micros" > 0 AND "consumed_micros" >= 0 AND "released_micros" >= 0 AND "consumed_micros" + "released_micros" <= "amount_micros");--> statement-breakpoint
ALTER TABLE "compute_provider_rate_cards" DROP CONSTRAINT IF EXISTS "compute_provider_rate_cards_positive_ck";--> statement-breakpoint
ALTER TABLE "compute_provider_rate_cards" ADD CONSTRAINT "compute_provider_rate_cards_positive_ck" CHECK ("micros_per_hour" > 0);--> statement-breakpoint
ALTER TABLE "compute_spending_limits" DROP CONSTRAINT IF EXISTS "compute_spending_limits_positive_ck";--> statement-breakpoint
ALTER TABLE "compute_spending_limits" ADD CONSTRAINT "compute_spending_limits_positive_ck" CHECK ("limit_micros" > 0);--> statement-breakpoint
ALTER TABLE "compute_usage_records" DROP CONSTRAINT IF EXISTS "compute_usage_records_amount_positive_ck";--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_amount_positive_ck" CHECK ("amount_micros" > 0);
