ALTER TABLE "openrouter_usage" ADD COLUMN "business_id" integer;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "mission_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "ash_subsystem" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "omega_department" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "parent_request_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "capability" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "routing_mode" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "priority" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "requested_model" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "fallback_model" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "actual_cost" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "cost_source" text DEFAULT 'unavailable' NOT NULL;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "latency_ms" integer;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "cancelled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD CONSTRAINT "openrouter_usage_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "openrouter_usage_business_id_idx" ON "openrouter_usage" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "openrouter_usage_request_id_idx" ON "openrouter_usage" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "openrouter_usage_capability_idx" ON "openrouter_usage" USING btree ("capability");