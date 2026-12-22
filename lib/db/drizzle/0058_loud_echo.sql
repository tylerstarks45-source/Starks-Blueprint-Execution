ALTER TABLE "compute_credit_accounts" DROP CONSTRAINT "compute_credit_accounts_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_usage_records" DROP CONSTRAINT "compute_usage_records_business_id_businesses_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_usage_records" DROP CONSTRAINT "compute_usage_records_compute_session_db_id_compute_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_usage_records" DROP CONSTRAINT "compute_usage_records_reservation_db_id_compute_credit_reservations_id_fk";
--> statement-breakpoint
ALTER TABLE "compute_credit_accounts" ADD CONSTRAINT "compute_credit_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_compute_session_db_id_compute_sessions_id_fk" FOREIGN KEY ("compute_session_db_id") REFERENCES "public"."compute_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_usage_records" ADD CONSTRAINT "compute_usage_records_reservation_db_id_compute_credit_reservations_id_fk" FOREIGN KEY ("reservation_db_id") REFERENCES "public"."compute_credit_reservations"("id") ON DELETE restrict ON UPDATE no action;