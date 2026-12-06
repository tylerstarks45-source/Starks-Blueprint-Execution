ALTER TABLE "business_domain_events" ADD COLUMN "processing_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "business_domain_events" ADD COLUMN "next_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "business_timeline_events" ADD COLUMN "domain_event_id" integer;--> statement-breakpoint
CREATE INDEX "business_domain_events_retry_idx" ON "business_domain_events" USING btree ("status","next_retry_at");--> statement-breakpoint
CREATE UNIQUE INDEX "business_timeline_events_domain_event_idx" ON "business_timeline_events" USING btree ("domain_event_id");