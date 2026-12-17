CREATE TABLE "business_import_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"import_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"category" text NOT NULL,
	"item_key" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"source" text DEFAULT 'owner_declared' NOT NULL,
	"external_ref" text,
	"url" text,
	"connection_id" text,
	"asset_id" integer,
	"node_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_import_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"import_db_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"run_type" text NOT NULL,
	"status" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_imports" (
	"id" serial PRIMARY KEY NOT NULL,
	"import_id" text NOT NULL,
	"user_id" integer NOT NULL,
	"business_id" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"mode" text DEFAULT 'read_only' NOT NULL,
	"lifecycle_stage" text DEFAULT 'connect' NOT NULL,
	"ownership_status" text DEFAULT 'unverified' NOT NULL,
	"ownership_method" text,
	"ownership_token" text NOT NULL,
	"ownership_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verified_at" timestamp with time zone,
	"website_url" text,
	"discovered_item_count" integer DEFAULT 0 NOT NULL,
	"connection_count" integer DEFAULT 0 NOT NULL,
	"last_discovery_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_analysis_at" timestamp with time zone,
	"last_strategy_at" timestamp with time zone,
	"last_authorized_at" timestamp with time zone,
	"last_operation_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "business_import_items" ADD CONSTRAINT "business_import_items_import_db_id_business_imports_id_fk" FOREIGN KEY ("import_db_id") REFERENCES "public"."business_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_import_items" ADD CONSTRAINT "business_import_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_import_items" ADD CONSTRAINT "business_import_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_import_runs" ADD CONSTRAINT "business_import_runs_import_db_id_business_imports_id_fk" FOREIGN KEY ("import_db_id") REFERENCES "public"."business_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_import_runs" ADD CONSTRAINT "business_import_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_import_runs" ADD CONSTRAINT "business_import_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_imports" ADD CONSTRAINT "business_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_imports" ADD CONSTRAINT "business_imports_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "business_import_items_item_id_idx" ON "business_import_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_import_items_unique_idx" ON "business_import_items" USING btree ("import_db_id","category","item_key");--> statement-breakpoint
CREATE INDEX "business_import_items_business_idx" ON "business_import_items" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "business_import_items_category_idx" ON "business_import_items" USING btree ("category");--> statement-breakpoint
CREATE UNIQUE INDEX "business_import_runs_run_id_idx" ON "business_import_runs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "business_import_runs_import_idx" ON "business_import_runs" USING btree ("import_db_id","created_at");--> statement-breakpoint
CREATE INDEX "business_import_runs_business_type_idx" ON "business_import_runs" USING btree ("business_id","run_type");--> statement-breakpoint
CREATE UNIQUE INDEX "business_imports_import_id_idx" ON "business_imports" USING btree ("import_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_imports_business_idx" ON "business_imports" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "business_imports_user_idx" ON "business_imports" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "business_imports_status_idx" ON "business_imports" USING btree ("status");