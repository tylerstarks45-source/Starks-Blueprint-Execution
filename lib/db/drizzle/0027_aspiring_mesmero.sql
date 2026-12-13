CREATE TABLE "acquisition_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"action_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer NOT NULL,
	"ab_test_db_id" integer,
	"approval_db_id" integer,
	"action_type" text NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"executed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_budget_authorizations" (
	"id" serial PRIMARY KEY NOT NULL,
	"authorization_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"scope" text DEFAULT 'test' NOT NULL,
	"max_amount_cents" integer NOT NULL,
	"consumed_cents" integer DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"owner_note" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_campaigns" (
	"id" serial PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"name" text NOT NULL,
	"channel_type" text NOT NULL,
	"objective" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"idempotency_key" text NOT NULL,
	"currency" text NOT NULL,
	"budget_cap_cents" integer,
	"test_budget_cents" integer,
	"spent_cents" integer DEFAULT 0 NOT NULL,
	"provider" text DEFAULT 'typed_sandbox' NOT NULL,
	"provider_campaign_ref" text,
	"ab_test_db_id" integer,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_creatives" (
	"id" serial PRIMARY KEY NOT NULL,
	"creative_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer NOT NULL,
	"media_job_db_id" integer,
	"variant_key" text NOT NULL,
	"name" text NOT NULL,
	"content" text NOT NULL,
	"asset_url" text,
	"status" text DEFAULT 'ready' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer NOT NULL,
	"creative_db_id" integer,
	"post_db_id" integer,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"value_cents" integer,
	"currency" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_media_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"media_job_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer,
	"idempotency_key" text NOT NULL,
	"media_type" text NOT NULL,
	"prompt" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"provider" text DEFAULT 'typed_sandbox' NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"post_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer NOT NULL,
	"creative_db_id" integer,
	"scheduled_post_db_id" integer,
	"idempotency_key" text NOT NULL,
	"platform" text NOT NULL,
	"content" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"platform_post_id" text,
	"published_url" text,
	"error" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "acquisition_receipts" (
	"id" serial PRIMARY KEY NOT NULL,
	"receipt_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"campaign_db_id" integer NOT NULL,
	"authorization_db_id" integer,
	"receipt_key" text NOT NULL,
	"receipt_type" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"provider_reference" text NOT NULL,
	"status" text DEFAULT 'settled' NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "acquisition_actions" ADD CONSTRAINT "acquisition_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_actions" ADD CONSTRAINT "acquisition_actions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_actions" ADD CONSTRAINT "acquisition_actions_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_actions" ADD CONSTRAINT "acquisition_actions_ab_test_db_id_ab_tests_id_fk" FOREIGN KEY ("ab_test_db_id") REFERENCES "public"."ab_tests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_actions" ADD CONSTRAINT "acquisition_actions_approval_db_id_pending_approvals_id_fk" FOREIGN KEY ("approval_db_id") REFERENCES "public"."pending_approvals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_budget_authorizations" ADD CONSTRAINT "acquisition_budget_authorizations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_budget_authorizations" ADD CONSTRAINT "acquisition_budget_authorizations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_budget_authorizations" ADD CONSTRAINT "acquisition_budget_authorizations_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_campaigns" ADD CONSTRAINT "acquisition_campaigns_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_campaigns" ADD CONSTRAINT "acquisition_campaigns_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_campaigns" ADD CONSTRAINT "acquisition_campaigns_ab_test_db_id_ab_tests_id_fk" FOREIGN KEY ("ab_test_db_id") REFERENCES "public"."ab_tests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_creatives" ADD CONSTRAINT "acquisition_creatives_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_creatives" ADD CONSTRAINT "acquisition_creatives_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_creatives" ADD CONSTRAINT "acquisition_creatives_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_creatives" ADD CONSTRAINT "acquisition_creatives_media_job_db_id_acquisition_media_jobs_id_fk" FOREIGN KEY ("media_job_db_id") REFERENCES "public"."acquisition_media_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_events" ADD CONSTRAINT "acquisition_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_events" ADD CONSTRAINT "acquisition_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_events" ADD CONSTRAINT "acquisition_events_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_events" ADD CONSTRAINT "acquisition_events_creative_db_id_acquisition_creatives_id_fk" FOREIGN KEY ("creative_db_id") REFERENCES "public"."acquisition_creatives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_events" ADD CONSTRAINT "acquisition_events_post_db_id_acquisition_posts_id_fk" FOREIGN KEY ("post_db_id") REFERENCES "public"."acquisition_posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_media_jobs" ADD CONSTRAINT "acquisition_media_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_media_jobs" ADD CONSTRAINT "acquisition_media_jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_media_jobs" ADD CONSTRAINT "acquisition_media_jobs_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_posts" ADD CONSTRAINT "acquisition_posts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_posts" ADD CONSTRAINT "acquisition_posts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_posts" ADD CONSTRAINT "acquisition_posts_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_posts" ADD CONSTRAINT "acquisition_posts_creative_db_id_acquisition_creatives_id_fk" FOREIGN KEY ("creative_db_id") REFERENCES "public"."acquisition_creatives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_posts" ADD CONSTRAINT "acquisition_posts_scheduled_post_db_id_scheduled_posts_id_fk" FOREIGN KEY ("scheduled_post_db_id") REFERENCES "public"."scheduled_posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_receipts" ADD CONSTRAINT "acquisition_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_receipts" ADD CONSTRAINT "acquisition_receipts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_receipts" ADD CONSTRAINT "acquisition_receipts_campaign_db_id_acquisition_campaigns_id_fk" FOREIGN KEY ("campaign_db_id") REFERENCES "public"."acquisition_campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_receipts" ADD CONSTRAINT "acquisition_receipts_authorization_db_id_acquisition_budget_authorizations_id_fk" FOREIGN KEY ("authorization_db_id") REFERENCES "public"."acquisition_budget_authorizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "acquisition_actions_campaign_idx" ON "acquisition_actions" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_actions_id_uidx" ON "acquisition_actions" USING btree ("action_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_actions_approval_uidx" ON "acquisition_actions" USING btree ("approval_db_id");--> statement-breakpoint
CREATE INDEX "acquisition_budget_auth_campaign_idx" ON "acquisition_budget_authorizations" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_budget_auth_id_uidx" ON "acquisition_budget_authorizations" USING btree ("authorization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_budget_auth_idem_uidx" ON "acquisition_budget_authorizations" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "acquisition_campaigns_business_idx" ON "acquisition_campaigns" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "acquisition_campaigns_status_idx" ON "acquisition_campaigns" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_campaigns_id_uidx" ON "acquisition_campaigns" USING btree ("campaign_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_campaigns_idem_uidx" ON "acquisition_campaigns" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "acquisition_creatives_campaign_idx" ON "acquisition_creatives" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_creatives_id_uidx" ON "acquisition_creatives" USING btree ("creative_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_creatives_variant_uidx" ON "acquisition_creatives" USING btree ("campaign_db_id","variant_key");--> statement-breakpoint
CREATE INDEX "acquisition_events_campaign_idx" ON "acquisition_events" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE INDEX "acquisition_events_type_idx" ON "acquisition_events" USING btree ("event_type");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_events_key_uidx" ON "acquisition_events" USING btree ("business_id","event_key");--> statement-breakpoint
CREATE INDEX "acquisition_media_jobs_campaign_idx" ON "acquisition_media_jobs" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_media_jobs_id_uidx" ON "acquisition_media_jobs" USING btree ("media_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_media_jobs_idem_uidx" ON "acquisition_media_jobs" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "acquisition_posts_campaign_idx" ON "acquisition_posts" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE INDEX "acquisition_posts_status_idx" ON "acquisition_posts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_posts_id_uidx" ON "acquisition_posts" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_posts_idem_uidx" ON "acquisition_posts" USING btree ("business_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "acquisition_receipts_campaign_idx" ON "acquisition_receipts" USING btree ("campaign_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_receipts_id_uidx" ON "acquisition_receipts" USING btree ("receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_receipts_key_uidx" ON "acquisition_receipts" USING btree ("business_id","receipt_key");--> statement-breakpoint
CREATE UNIQUE INDEX "acquisition_receipts_provider_uidx" ON "acquisition_receipts" USING btree ("business_id","provider_reference");