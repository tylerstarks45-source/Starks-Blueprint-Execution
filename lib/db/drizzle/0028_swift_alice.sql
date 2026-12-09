CREATE TABLE "operations_consent_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"customer_db_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"version" integer NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_contracts" (
	"id" serial PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"customer_db_id" integer NOT NULL,
	"deal_db_id" integer,
	"idempotency_key" text NOT NULL,
	"title" text NOT NULL,
	"total_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"terms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_customers" (
	"id" serial PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'lead' NOT NULL,
	"consent_status" text DEFAULT 'none' NOT NULL,
	"consent_version" integer DEFAULT 0 NOT NULL,
	"consent_permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consent_updated_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_deals" (
	"id" serial PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"customer_db_id" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"title" text NOT NULL,
	"stage" text DEFAULT 'lead' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"value_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"event_key" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_db_id" integer,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_invoices" (
	"id" serial PRIMARY KEY NOT NULL,
	"invoice_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"customer_db_id" integer NOT NULL,
	"contract_db_id" integer NOT NULL,
	"invoice_number" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"payment_reference" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_service_plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"contract_db_id" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"deliverable" text NOT NULL,
	"cadence" text NOT NULL,
	"employee_role" text DEFAULT 'operations' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_service_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"plan_db_id" integer NOT NULL,
	"employee_db_id" integer,
	"occurrence_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"deliverable_summary" text,
	"lease_worker" text,
	"lease_until" timestamp with time zone,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_side_effects" (
	"id" serial PRIMARY KEY NOT NULL,
	"effect_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"task_db_id" integer,
	"run_db_id" integer,
	"effect_key" text NOT NULL,
	"effect_type" text NOT NULL,
	"payload_fingerprint" text NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"provider_reference" text,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_support_tickets" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"customer_db_id" integer NOT NULL,
	"service_run_db_id" integer,
	"idempotency_key" text NOT NULL,
	"subject" text NOT NULL,
	"description" text NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"workflow_db_id" integer,
	"employee_db_id" integer,
	"approval_db_id" integer,
	"idempotency_key" text NOT NULL,
	"role" text NOT NULL,
	"title" text NOT NULL,
	"instructions" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"owner_approval_required" boolean DEFAULT false NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lease_worker" text,
	"lease_until" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_workflow_steps" (
	"id" serial PRIMARY KEY NOT NULL,
	"step_id" text NOT NULL,
	"workflow_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"step_key" text NOT NULL,
	"title" text NOT NULL,
	"step_order" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations_workflows" (
	"id" serial PRIMARY KEY NOT NULL,
	"workflow_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"mission_db_id" integer,
	"objective" text NOT NULL,
	"template_key" text DEFAULT 'service_delivery' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"idempotency_key" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "operations_consent_events" ADD CONSTRAINT "operations_consent_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_consent_events" ADD CONSTRAINT "operations_consent_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_consent_events" ADD CONSTRAINT "operations_consent_events_customer_db_id_operations_customers_id_fk" FOREIGN KEY ("customer_db_id") REFERENCES "public"."operations_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_contracts" ADD CONSTRAINT "operations_contracts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_contracts" ADD CONSTRAINT "operations_contracts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_contracts" ADD CONSTRAINT "operations_contracts_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_contracts" ADD CONSTRAINT "operations_contracts_customer_db_id_operations_customers_id_fk" FOREIGN KEY ("customer_db_id") REFERENCES "public"."operations_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_contracts" ADD CONSTRAINT "operations_contracts_deal_db_id_operations_deals_id_fk" FOREIGN KEY ("deal_db_id") REFERENCES "public"."operations_deals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_customers" ADD CONSTRAINT "operations_customers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_customers" ADD CONSTRAINT "operations_customers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_customers" ADD CONSTRAINT "operations_customers_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_deals" ADD CONSTRAINT "operations_deals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_deals" ADD CONSTRAINT "operations_deals_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_deals" ADD CONSTRAINT "operations_deals_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_deals" ADD CONSTRAINT "operations_deals_customer_db_id_operations_customers_id_fk" FOREIGN KEY ("customer_db_id") REFERENCES "public"."operations_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_events" ADD CONSTRAINT "operations_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_events" ADD CONSTRAINT "operations_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_events" ADD CONSTRAINT "operations_events_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_invoices" ADD CONSTRAINT "operations_invoices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_invoices" ADD CONSTRAINT "operations_invoices_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_invoices" ADD CONSTRAINT "operations_invoices_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_invoices" ADD CONSTRAINT "operations_invoices_customer_db_id_operations_customers_id_fk" FOREIGN KEY ("customer_db_id") REFERENCES "public"."operations_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_invoices" ADD CONSTRAINT "operations_invoices_contract_db_id_operations_contracts_id_fk" FOREIGN KEY ("contract_db_id") REFERENCES "public"."operations_contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_plans" ADD CONSTRAINT "operations_service_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_plans" ADD CONSTRAINT "operations_service_plans_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_plans" ADD CONSTRAINT "operations_service_plans_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_plans" ADD CONSTRAINT "operations_service_plans_contract_db_id_operations_contracts_id_fk" FOREIGN KEY ("contract_db_id") REFERENCES "public"."operations_contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_runs" ADD CONSTRAINT "operations_service_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_runs" ADD CONSTRAINT "operations_service_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_runs" ADD CONSTRAINT "operations_service_runs_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_runs" ADD CONSTRAINT "operations_service_runs_plan_db_id_operations_service_plans_id_fk" FOREIGN KEY ("plan_db_id") REFERENCES "public"."operations_service_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_service_runs" ADD CONSTRAINT "operations_service_runs_employee_db_id_business_team_id_fk" FOREIGN KEY ("employee_db_id") REFERENCES "public"."business_team"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_side_effects" ADD CONSTRAINT "operations_side_effects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_side_effects" ADD CONSTRAINT "operations_side_effects_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_side_effects" ADD CONSTRAINT "operations_side_effects_task_db_id_operations_tasks_id_fk" FOREIGN KEY ("task_db_id") REFERENCES "public"."operations_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_side_effects" ADD CONSTRAINT "operations_side_effects_run_db_id_operations_service_runs_id_fk" FOREIGN KEY ("run_db_id") REFERENCES "public"."operations_service_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_support_tickets" ADD CONSTRAINT "operations_support_tickets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_support_tickets" ADD CONSTRAINT "operations_support_tickets_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_support_tickets" ADD CONSTRAINT "operations_support_tickets_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_support_tickets" ADD CONSTRAINT "operations_support_tickets_customer_db_id_operations_customers_id_fk" FOREIGN KEY ("customer_db_id") REFERENCES "public"."operations_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_support_tickets" ADD CONSTRAINT "operations_support_tickets_service_run_db_id_operations_service_runs_id_fk" FOREIGN KEY ("service_run_db_id") REFERENCES "public"."operations_service_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_tasks" ADD CONSTRAINT "operations_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_tasks" ADD CONSTRAINT "operations_tasks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_tasks" ADD CONSTRAINT "operations_tasks_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_tasks" ADD CONSTRAINT "operations_tasks_employee_db_id_business_team_id_fk" FOREIGN KEY ("employee_db_id") REFERENCES "public"."business_team"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_tasks" ADD CONSTRAINT "operations_tasks_approval_db_id_pending_approvals_id_fk" FOREIGN KEY ("approval_db_id") REFERENCES "public"."pending_approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_workflow_steps" ADD CONSTRAINT "operations_workflow_steps_workflow_db_id_operations_workflows_id_fk" FOREIGN KEY ("workflow_db_id") REFERENCES "public"."operations_workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_workflow_steps" ADD CONSTRAINT "operations_workflow_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_workflow_steps" ADD CONSTRAINT "operations_workflow_steps_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_workflows" ADD CONSTRAINT "operations_workflows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_workflows" ADD CONSTRAINT "operations_workflows_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations_workflows" ADD CONSTRAINT "operations_workflows_mission_db_id_ash_missions_id_fk" FOREIGN KEY ("mission_db_id") REFERENCES "public"."ash_missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operations_consent_customer_idx" ON "operations_consent_events" USING btree ("customer_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_consent_version_uidx" ON "operations_consent_events" USING btree ("customer_db_id","event_type","version");--> statement-breakpoint
CREATE INDEX "operations_contracts_customer_idx" ON "operations_contracts" USING btree ("customer_db_id");--> statement-breakpoint
CREATE INDEX "operations_contracts_workflow_idx" ON "operations_contracts" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_contracts_id_uidx" ON "operations_contracts" USING btree ("contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_contracts_idem_uidx" ON "operations_contracts" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "operations_customers_business_idx" ON "operations_customers" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "operations_customers_workflow_idx" ON "operations_customers" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_customers_id_uidx" ON "operations_customers" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_customers_email_uidx" ON "operations_customers" USING btree ("business_id","email");--> statement-breakpoint
CREATE INDEX "operations_deals_customer_idx" ON "operations_deals" USING btree ("customer_db_id");--> statement-breakpoint
CREATE INDEX "operations_deals_workflow_idx" ON "operations_deals" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_deals_id_uidx" ON "operations_deals" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_deals_idem_uidx" ON "operations_deals" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "operations_events_workflow_idx" ON "operations_events" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE INDEX "operations_events_type_idx" ON "operations_events" USING btree ("event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_events_key_uidx" ON "operations_events" USING btree ("business_id","event_key");--> statement-breakpoint
CREATE INDEX "operations_invoices_contract_idx" ON "operations_invoices" USING btree ("contract_db_id");--> statement-breakpoint
CREATE INDEX "operations_invoices_workflow_idx" ON "operations_invoices" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_invoices_id_uidx" ON "operations_invoices" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_invoices_number_uidx" ON "operations_invoices" USING btree ("business_id","invoice_number");--> statement-breakpoint
CREATE INDEX "operations_service_plans_contract_idx" ON "operations_service_plans" USING btree ("contract_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_service_plans_id_uidx" ON "operations_service_plans" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_service_plans_idem_uidx" ON "operations_service_plans" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "operations_service_runs_plan_idx" ON "operations_service_runs" USING btree ("plan_db_id");--> statement-breakpoint
CREATE INDEX "operations_service_runs_status_idx" ON "operations_service_runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_service_runs_id_uidx" ON "operations_service_runs" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_service_runs_occurrence_uidx" ON "operations_service_runs" USING btree ("plan_db_id","occurrence_at");--> statement-breakpoint
CREATE INDEX "operations_side_effects_task_idx" ON "operations_side_effects" USING btree ("task_db_id");--> statement-breakpoint
CREATE INDEX "operations_side_effects_run_idx" ON "operations_side_effects" USING btree ("run_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_side_effects_id_uidx" ON "operations_side_effects" USING btree ("effect_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_side_effects_key_uidx" ON "operations_side_effects" USING btree ("business_id","effect_key");--> statement-breakpoint
CREATE INDEX "operations_support_customer_idx" ON "operations_support_tickets" USING btree ("customer_db_id");--> statement-breakpoint
CREATE INDEX "operations_support_workflow_idx" ON "operations_support_tickets" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_support_id_uidx" ON "operations_support_tickets" USING btree ("ticket_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_support_idem_uidx" ON "operations_support_tickets" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "operations_tasks_business_idx" ON "operations_tasks" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "operations_tasks_workflow_idx" ON "operations_tasks" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE INDEX "operations_tasks_status_idx" ON "operations_tasks" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_tasks_id_uidx" ON "operations_tasks" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_tasks_idem_uidx" ON "operations_tasks" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "operations_workflow_steps_workflow_idx" ON "operations_workflow_steps" USING btree ("workflow_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_workflow_steps_id_uidx" ON "operations_workflow_steps" USING btree ("step_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_workflow_steps_key_uidx" ON "operations_workflow_steps" USING btree ("workflow_db_id","step_key");--> statement-breakpoint
CREATE INDEX "operations_workflows_business_idx" ON "operations_workflows" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "operations_workflows_mission_idx" ON "operations_workflows" USING btree ("mission_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_workflows_id_uidx" ON "operations_workflows" USING btree ("workflow_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operations_workflows_idem_uidx" ON "operations_workflows" USING btree ("business_id","idempotency_key");