ALTER TABLE "device_control_jobs" ADD COLUMN "business_id" integer;--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD COLUMN "business_context" jsonb;--> statement-breakpoint
ALTER TABLE "device_control_jobs" ADD CONSTRAINT "device_control_jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_control_jobs_business_idx" ON "device_control_jobs" USING btree ("user_id","business_id");
