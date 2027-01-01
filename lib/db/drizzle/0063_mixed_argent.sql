ALTER TABLE "openrouter_usage" ADD COLUMN "tenant_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "trace_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "brain_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "specialist_role_id" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "task_classification" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "routing_profile" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "data_sensitivity" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "max_cost_micros" bigint;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "estimated_cost_micros" bigint;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "catalog_version" text;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "catalog_refreshed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "openrouter_usage" ADD COLUMN "selection_reason" text;