CREATE TABLE "platform_funding_budgets" (
	"id" serial PRIMARY KEY NOT NULL,
	"budget_key" text NOT NULL,
	"authorization_reference" text NOT NULL,
	"budget_limit_micros" bigint NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"consumed_micros" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_funding_budgets_nonnegative_ck" CHECK ("budget_limit_micros" > 0 and "reserved_micros" >= 0 and "consumed_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "platform_funding_operations" (
	"id" serial PRIMARY KEY NOT NULL,
	"budget_id" integer NOT NULL,
	"operation_key" text NOT NULL,
	"reserved_micros" bigint NOT NULL,
	"consumed_micros" bigint DEFAULT 0 NOT NULL,
	"released_micros" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_funding_operations_nonnegative_ck" CHECK ("reserved_micros" > 0 and "consumed_micros" >= 0 and "released_micros" >= 0)
);
--> statement-breakpoint
ALTER TABLE "platform_funding_operations" ADD CONSTRAINT "platform_funding_operations_budget_id_platform_funding_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."platform_funding_budgets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "platform_funding_budgets_key_uidx" ON "platform_funding_budgets" USING btree ("budget_key");--> statement-breakpoint
CREATE INDEX "platform_funding_budgets_status_idx" ON "platform_funding_budgets" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_funding_operations_key_uidx" ON "platform_funding_operations" USING btree ("operation_key");--> statement-breakpoint
CREATE INDEX "platform_funding_operations_budget_idx" ON "platform_funding_operations" USING btree ("budget_id","status");