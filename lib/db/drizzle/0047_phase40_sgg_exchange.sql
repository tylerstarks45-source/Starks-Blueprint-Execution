CREATE TABLE "sgg_exchange_due_diligence" (
	"id" serial PRIMARY KEY NOT NULL,
	"diligence_id" text NOT NULL,
	"transaction_db_id" integer,
	"listing_db_id" integer NOT NULL,
	"buyer_user_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"access_scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confidential_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"risk_register" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"post_acquisition_strategy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"event_type" text NOT NULL,
	"listing_db_id" integer,
	"transaction_db_id" integer,
	"agreement_db_id" integer,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_listing_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"listing_db_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"change_reason" text,
	"created_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_listings" (
	"id" serial PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"seller_user_id" integer NOT NULL,
	"seller_profile_db_id" integer,
	"business_id" integer,
	"listing_type" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"fixed_price_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"auction_enabled" boolean DEFAULT false NOT NULL,
	"auction_start_cents" integer,
	"auction_reserve_cents" integer,
	"auction_ends_at" timestamp with time zone,
	"current_version" integer DEFAULT 1 NOT NULL,
	"ownership_verification_status" text DEFAULT 'unverified' NOT NULL,
	"authorization_status" text DEFAULT 'none' NOT NULL,
	"moderation_status" text DEFAULT 'not_submitted' NOT NULL,
	"moderation_reason" text,
	"seller_claims" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"terms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"private_access_key_hash" text,
	"idempotency_key" text NOT NULL,
	"published_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_monetization_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"scope_key" text NOT NULL,
	"business_commission_bps" integer,
	"service_commission_bps" integer,
	"featured_listing_fee_cents" integer,
	"valuation_report_fee_cents" integer,
	"premium_subscription_fee_cents" integer,
	"migration_service_fee_cents" integer,
	"enterprise_acquisition_service_fee_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"configurable" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_negotiations" (
	"id" serial PRIMARY KEY NOT NULL,
	"negotiation_id" text NOT NULL,
	"listing_db_id" integer NOT NULL,
	"buyer_user_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"confidentiality" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"current_offer_db_id" integer,
	"agreed_amount_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_offers" (
	"id" serial PRIMARY KEY NOT NULL,
	"offer_id" text NOT NULL,
	"listing_db_id" integer NOT NULL,
	"negotiation_db_id" integer,
	"buyer_user_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"offered_by_user_id" integer NOT NULL,
	"parent_offer_db_id" integer,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"terms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"message" text,
	"expires_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_ownership_verifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"verification_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"listing_db_id" integer,
	"method" text NOT NULL,
	"status" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verified_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_passports" (
	"id" serial PRIMARY KEY NOT NULL,
	"passport_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"version" integer NOT NULL,
	"evidence_hash" text NOT NULL,
	"identity" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ownership" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"history" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"architecture" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"infrastructure" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"assets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"intellectual_property" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"integrations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"automation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"financials" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"customers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"performance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"security" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"maintenance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"technical_debt" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"valuation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"transfer_eligibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seller_claims" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"estimates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"projections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"simulations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"role" text NOT NULL,
	"display_name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"verification_status" text DEFAULT 'platform_verified' NOT NULL,
	"ownership_proof_count" integer DEFAULT 0 NOT NULL,
	"reputation_score" integer DEFAULT 0 NOT NULL,
	"completed_sales_count" integer DEFAULT 0 NOT NULL,
	"completed_services_count" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_service_agreements" (
	"id" serial PRIMARY KEY NOT NULL,
	"agreement_id" text NOT NULL,
	"proposal_db_id" integer,
	"package_db_id" integer NOT NULL,
	"listing_db_id" integer,
	"buyer_user_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"business_id" integer,
	"status" text DEFAULT 'authorized' NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"authorization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sandbox" boolean DEFAULT true NOT NULL,
	"started_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"dispute_reason" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_service_milestones" (
	"id" serial PRIMARY KEY NOT NULL,
	"milestone_id" text NOT NULL,
	"agreement_db_id" integer NOT NULL,
	"sequence" integer NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"amount_cents" integer DEFAULT 0 NOT NULL,
	"deliverables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"acceptance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"due_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_service_packages" (
	"id" serial PRIMARY KEY NOT NULL,
	"package_id" text NOT NULL,
	"listing_db_id" integer,
	"seller_user_id" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"pricing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"buyer_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"delivery_days" integer DEFAULT 7 NOT NULL,
	"revisions_included" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_service_proposals" (
	"id" serial PRIMARY KEY NOT NULL,
	"proposal_id" text NOT NULL,
	"package_db_id" integer NOT NULL,
	"buyer_user_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"business_id" integer,
	"requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"terms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_service_reviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"review_id" text NOT NULL,
	"agreement_db_id" integer NOT NULL,
	"reviewer_user_id" integer NOT NULL,
	"reviewee_user_id" integer NOT NULL,
	"rating" integer NOT NULL,
	"comment" text,
	"reputation_tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"transaction_id" text NOT NULL,
	"listing_db_id" integer NOT NULL,
	"negotiation_db_id" integer,
	"offer_db_id" integer,
	"buyer_user_id" integer NOT NULL,
	"seller_user_id" integer NOT NULL,
	"state" text DEFAULT 'authorization_required' NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"sandbox" boolean DEFAULT true NOT NULL,
	"authorization" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"transfer_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_valuations" (
	"id" serial PRIMARY KEY NOT NULL,
	"valuation_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"listing_db_id" integer,
	"passport_db_id" integer,
	"input_hash" text NOT NULL,
	"methodology" text NOT NULL,
	"factors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"low_cents" integer NOT NULL,
	"mid_cents" integer NOT NULL,
	"high_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"confidence" integer NOT NULL,
	"assumptions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"disclaimer" text NOT NULL,
	"status" text DEFAULT 'current' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sgg_exchange_watchlists" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"listing_db_id" integer NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sgg_exchange_due_diligence" ADD CONSTRAINT "sgg_exchange_due_diligence_transaction_db_id_sgg_exchange_transactions_id_fk" FOREIGN KEY ("transaction_db_id") REFERENCES "public"."sgg_exchange_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_due_diligence" ADD CONSTRAINT "sgg_exchange_due_diligence_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_due_diligence" ADD CONSTRAINT "sgg_exchange_due_diligence_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_due_diligence" ADD CONSTRAINT "sgg_exchange_due_diligence_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_events" ADD CONSTRAINT "sgg_exchange_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_listing_versions" ADD CONSTRAINT "sgg_exchange_listing_versions_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_listing_versions" ADD CONSTRAINT "sgg_exchange_listing_versions_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_listing_versions" ADD CONSTRAINT "sgg_exchange_listing_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_listings" ADD CONSTRAINT "sgg_exchange_listings_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_listings" ADD CONSTRAINT "sgg_exchange_listings_seller_profile_db_id_sgg_exchange_profiles_id_fk" FOREIGN KEY ("seller_profile_db_id") REFERENCES "public"."sgg_exchange_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_listings" ADD CONSTRAINT "sgg_exchange_listings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_monetization_settings" ADD CONSTRAINT "sgg_exchange_monetization_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_negotiations" ADD CONSTRAINT "sgg_exchange_negotiations_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_negotiations" ADD CONSTRAINT "sgg_exchange_negotiations_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_negotiations" ADD CONSTRAINT "sgg_exchange_negotiations_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_offers" ADD CONSTRAINT "sgg_exchange_offers_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_offers" ADD CONSTRAINT "sgg_exchange_offers_negotiation_db_id_sgg_exchange_negotiations_id_fk" FOREIGN KEY ("negotiation_db_id") REFERENCES "public"."sgg_exchange_negotiations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_offers" ADD CONSTRAINT "sgg_exchange_offers_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_offers" ADD CONSTRAINT "sgg_exchange_offers_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_offers" ADD CONSTRAINT "sgg_exchange_offers_offered_by_user_id_users_id_fk" FOREIGN KEY ("offered_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_ownership_verifications" ADD CONSTRAINT "sgg_exchange_ownership_verifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_ownership_verifications" ADD CONSTRAINT "sgg_exchange_ownership_verifications_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_ownership_verifications" ADD CONSTRAINT "sgg_exchange_ownership_verifications_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_passports" ADD CONSTRAINT "sgg_exchange_passports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_passports" ADD CONSTRAINT "sgg_exchange_passports_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_profiles" ADD CONSTRAINT "sgg_exchange_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_agreements" ADD CONSTRAINT "sgg_exchange_service_agreements_proposal_db_id_sgg_exchange_service_proposals_id_fk" FOREIGN KEY ("proposal_db_id") REFERENCES "public"."sgg_exchange_service_proposals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_agreements" ADD CONSTRAINT "sgg_exchange_service_agreements_package_db_id_sgg_exchange_service_packages_id_fk" FOREIGN KEY ("package_db_id") REFERENCES "public"."sgg_exchange_service_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_agreements" ADD CONSTRAINT "sgg_exchange_service_agreements_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_agreements" ADD CONSTRAINT "sgg_exchange_service_agreements_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_agreements" ADD CONSTRAINT "sgg_exchange_service_agreements_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_agreements" ADD CONSTRAINT "sgg_exchange_service_agreements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_milestones" ADD CONSTRAINT "sgg_exchange_service_milestones_agreement_db_id_sgg_exchange_service_agreements_id_fk" FOREIGN KEY ("agreement_db_id") REFERENCES "public"."sgg_exchange_service_agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_packages" ADD CONSTRAINT "sgg_exchange_service_packages_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_packages" ADD CONSTRAINT "sgg_exchange_service_packages_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_proposals" ADD CONSTRAINT "sgg_exchange_service_proposals_package_db_id_sgg_exchange_service_packages_id_fk" FOREIGN KEY ("package_db_id") REFERENCES "public"."sgg_exchange_service_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_proposals" ADD CONSTRAINT "sgg_exchange_service_proposals_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_proposals" ADD CONSTRAINT "sgg_exchange_service_proposals_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_proposals" ADD CONSTRAINT "sgg_exchange_service_proposals_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_reviews" ADD CONSTRAINT "sgg_exchange_service_reviews_agreement_db_id_sgg_exchange_service_agreements_id_fk" FOREIGN KEY ("agreement_db_id") REFERENCES "public"."sgg_exchange_service_agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_reviews" ADD CONSTRAINT "sgg_exchange_service_reviews_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_service_reviews" ADD CONSTRAINT "sgg_exchange_service_reviews_reviewee_user_id_users_id_fk" FOREIGN KEY ("reviewee_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_transactions" ADD CONSTRAINT "sgg_exchange_transactions_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_transactions" ADD CONSTRAINT "sgg_exchange_transactions_negotiation_db_id_sgg_exchange_negotiations_id_fk" FOREIGN KEY ("negotiation_db_id") REFERENCES "public"."sgg_exchange_negotiations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_transactions" ADD CONSTRAINT "sgg_exchange_transactions_offer_db_id_sgg_exchange_offers_id_fk" FOREIGN KEY ("offer_db_id") REFERENCES "public"."sgg_exchange_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_transactions" ADD CONSTRAINT "sgg_exchange_transactions_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_transactions" ADD CONSTRAINT "sgg_exchange_transactions_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_valuations" ADD CONSTRAINT "sgg_exchange_valuations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_valuations" ADD CONSTRAINT "sgg_exchange_valuations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_valuations" ADD CONSTRAINT "sgg_exchange_valuations_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_valuations" ADD CONSTRAINT "sgg_exchange_valuations_passport_db_id_sgg_exchange_passports_id_fk" FOREIGN KEY ("passport_db_id") REFERENCES "public"."sgg_exchange_passports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_watchlists" ADD CONSTRAINT "sgg_exchange_watchlists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sgg_exchange_watchlists" ADD CONSTRAINT "sgg_exchange_watchlists_listing_db_id_sgg_exchange_listings_id_fk" FOREIGN KEY ("listing_db_id") REFERENCES "public"."sgg_exchange_listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_due_diligence_id_uidx" ON "sgg_exchange_due_diligence" USING btree ("diligence_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_due_diligence_listing_idx" ON "sgg_exchange_due_diligence" USING btree ("listing_db_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_due_diligence_participants_idx" ON "sgg_exchange_due_diligence" USING btree ("buyer_user_id","seller_user_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_events_type_idx" ON "sgg_exchange_events" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "sgg_exchange_events_listing_idx" ON "sgg_exchange_events" USING btree ("listing_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_listing_versions_uidx" ON "sgg_exchange_listing_versions" USING btree ("listing_db_id","version");--> statement-breakpoint
CREATE INDEX "sgg_exchange_listing_versions_listing_idx" ON "sgg_exchange_listing_versions" USING btree ("listing_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_listings_id_uidx" ON "sgg_exchange_listings" USING btree ("listing_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_listings_idem_uidx" ON "sgg_exchange_listings" USING btree ("seller_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sgg_exchange_listings_status_idx" ON "sgg_exchange_listings" USING btree ("status","visibility");--> statement-breakpoint
CREATE INDEX "sgg_exchange_listings_type_idx" ON "sgg_exchange_listings" USING btree ("listing_type");--> statement-breakpoint
CREATE INDEX "sgg_exchange_listings_seller_idx" ON "sgg_exchange_listings" USING btree ("seller_user_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_listings_business_idx" ON "sgg_exchange_listings" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_monetization_scope_uidx" ON "sgg_exchange_monetization_settings" USING btree ("scope_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_negotiations_id_uidx" ON "sgg_exchange_negotiations" USING btree ("negotiation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_negotiations_listing_buyer_uidx" ON "sgg_exchange_negotiations" USING btree ("listing_db_id","buyer_user_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_negotiations_participants_idx" ON "sgg_exchange_negotiations" USING btree ("buyer_user_id","seller_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_offers_id_uidx" ON "sgg_exchange_offers" USING btree ("offer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_offers_idem_uidx" ON "sgg_exchange_offers" USING btree ("offered_by_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sgg_exchange_offers_listing_idx" ON "sgg_exchange_offers" USING btree ("listing_db_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_offers_negotiation_idx" ON "sgg_exchange_offers" USING btree ("negotiation_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_ownership_id_uidx" ON "sgg_exchange_ownership_verifications" USING btree ("verification_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_ownership_business_method_uidx" ON "sgg_exchange_ownership_verifications" USING btree ("user_id","business_id","method");--> statement-breakpoint
CREATE INDEX "sgg_exchange_ownership_business_idx" ON "sgg_exchange_ownership_verifications" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_passports_id_uidx" ON "sgg_exchange_passports" USING btree ("passport_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_passports_business_version_uidx" ON "sgg_exchange_passports" USING btree ("business_id","version");--> statement-breakpoint
CREATE INDEX "sgg_exchange_passports_business_idx" ON "sgg_exchange_passports" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_profiles_id_uidx" ON "sgg_exchange_profiles" USING btree ("profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_profiles_user_role_uidx" ON "sgg_exchange_profiles" USING btree ("user_id","role");--> statement-breakpoint
CREATE INDEX "sgg_exchange_profiles_user_idx" ON "sgg_exchange_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_agreements_id_uidx" ON "sgg_exchange_service_agreements" USING btree ("agreement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_agreements_idem_uidx" ON "sgg_exchange_service_agreements" USING btree ("buyer_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sgg_exchange_service_agreements_participants_idx" ON "sgg_exchange_service_agreements" USING btree ("buyer_user_id","seller_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_milestones_id_uidx" ON "sgg_exchange_service_milestones" USING btree ("milestone_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_milestones_sequence_uidx" ON "sgg_exchange_service_milestones" USING btree ("agreement_db_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_packages_id_uidx" ON "sgg_exchange_service_packages" USING btree ("package_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_packages_idem_uidx" ON "sgg_exchange_service_packages" USING btree ("seller_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sgg_exchange_service_packages_seller_idx" ON "sgg_exchange_service_packages" USING btree ("seller_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_proposals_id_uidx" ON "sgg_exchange_service_proposals" USING btree ("proposal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_proposals_idem_uidx" ON "sgg_exchange_service_proposals" USING btree ("buyer_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sgg_exchange_service_proposals_package_idx" ON "sgg_exchange_service_proposals" USING btree ("package_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_reviews_id_uidx" ON "sgg_exchange_service_reviews" USING btree ("review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_service_reviews_agreement_reviewer_uidx" ON "sgg_exchange_service_reviews" USING btree ("agreement_db_id","reviewer_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_transactions_id_uidx" ON "sgg_exchange_transactions" USING btree ("transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_transactions_idem_uidx" ON "sgg_exchange_transactions" USING btree ("buyer_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sgg_exchange_transactions_listing_idx" ON "sgg_exchange_transactions" USING btree ("listing_db_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_valuations_id_uidx" ON "sgg_exchange_valuations" USING btree ("valuation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_valuations_input_uidx" ON "sgg_exchange_valuations" USING btree ("business_id","input_hash");--> statement-breakpoint
CREATE INDEX "sgg_exchange_valuations_business_idx" ON "sgg_exchange_valuations" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sgg_exchange_watchlist_uidx" ON "sgg_exchange_watchlists" USING btree ("user_id","listing_db_id");--> statement-breakpoint
CREATE INDEX "sgg_exchange_watchlist_user_idx" ON "sgg_exchange_watchlists" USING btree ("user_id");