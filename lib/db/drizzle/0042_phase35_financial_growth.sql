CREATE TABLE "financial_growth_audit_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"entity_type" text NOT NULL,
	"entity_db_id" integer,
	"event_type" text NOT NULL,
	"amount_cents" integer,
	"currency" text,
	"actor_type" text DEFAULT 'system' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "financial_growth_missions" (
	"id" serial PRIMARY KEY NOT NULL,
	"mission_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"name" text NOT NULL,
	"objective" text NOT NULL,
	"currency" text NOT NULL,
	"target_metric" text DEFAULT 'revenue' NOT NULL,
	"target_monthly_cents" integer,
	"budget_cents" integer NOT NULL,
	"expense_objective_cents" integer,
	"monthly_cost_limit_cents" integer,
	"operating_reserve_cents" integer DEFAULT 0 NOT NULL,
	"spending_cap_cents" integer NOT NULL,
	"loss_limit_cents" integer,
	"approval_threshold_cents" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"wallet_db_id" integer,
	"income_plan_db_id" integer,
	"ash_mission_db_id" integer,
	"feasibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"financial_forecast" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"risk_evaluation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"opportunity_comparison" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"real_money_activation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"emergency_stop" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "financial_growth_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"currency" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"verified" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"projected" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"variance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cash_flow" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reconciliation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'generated' NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "financial_growth_spending_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"decision_id" text NOT NULL,
	"mission_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"purpose" text NOT NULL,
	"category" text DEFAULT 'simulated_allocation' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"requires_approval" boolean DEFAULT false NOT NULL,
	"approval_db_id" integer,
	"reservation_db_id" integer,
	"enforcement" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "financial_growth_audit_events" ADD CONSTRAINT "financial_growth_audit_events_mission_db_id_financial_growth_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."financial_growth_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_audit_events" ADD CONSTRAINT "financial_growth_audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_audit_events" ADD CONSTRAINT "financial_growth_audit_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_missions" ADD CONSTRAINT "financial_growth_missions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_missions" ADD CONSTRAINT "financial_growth_missions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_missions" ADD CONSTRAINT "financial_growth_missions_wallet_db_id_economy_wallets_id_fk" FOREIGN KEY ("wallet_db_id") REFERENCES "public"."economy_wallets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_missions" ADD CONSTRAINT "financial_growth_missions_income_plan_db_id_income_plans_id_fk" FOREIGN KEY ("income_plan_db_id") REFERENCES "public"."income_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_missions" ADD CONSTRAINT "financial_growth_missions_ash_mission_db_id_ash_missions_id_fk" FOREIGN KEY ("ash_mission_db_id") REFERENCES "public"."ash_missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_reports" ADD CONSTRAINT "financial_growth_reports_mission_db_id_financial_growth_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."financial_growth_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_reports" ADD CONSTRAINT "financial_growth_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_reports" ADD CONSTRAINT "financial_growth_reports_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_spending_decisions" ADD CONSTRAINT "financial_growth_spending_decisions_mission_db_id_financial_growth_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."financial_growth_missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_spending_decisions" ADD CONSTRAINT "financial_growth_spending_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_spending_decisions" ADD CONSTRAINT "financial_growth_spending_decisions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_spending_decisions" ADD CONSTRAINT "financial_growth_spending_decisions_approval_db_id_pending_approvals_id_fk" FOREIGN KEY ("approval_db_id") REFERENCES "public"."pending_approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_growth_spending_decisions" ADD CONSTRAINT "financial_growth_spending_decisions_reservation_db_id_economy_reservations_id_fk" FOREIGN KEY ("reservation_db_id") REFERENCES "public"."economy_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "financial_growth_audit_mission_idx" ON "financial_growth_audit_events" USING btree ("mission_db_id","occurred_at");--> statement-breakpoint
CREATE INDEX "financial_growth_audit_business_idx" ON "financial_growth_audit_events" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_audit_id_uidx" ON "financial_growth_audit_events" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "financial_growth_missions_business_idx" ON "financial_growth_missions" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "financial_growth_missions_user_idx" ON "financial_growth_missions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_missions_id_uidx" ON "financial_growth_missions" USING btree ("mission_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_missions_idem_uidx" ON "financial_growth_missions" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "financial_growth_reports_mission_idx" ON "financial_growth_reports" USING btree ("mission_db_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_reports_id_uidx" ON "financial_growth_reports" USING btree ("report_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_reports_idem_uidx" ON "financial_growth_reports" USING btree ("mission_db_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "financial_growth_spending_mission_idx" ON "financial_growth_spending_decisions" USING btree ("mission_db_id");--> statement-breakpoint
CREATE INDEX "financial_growth_spending_business_idx" ON "financial_growth_spending_decisions" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_spending_id_uidx" ON "financial_growth_spending_decisions" USING btree ("decision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_growth_spending_idem_uidx" ON "financial_growth_spending_decisions" USING btree ("mission_db_id","idempotency_key");