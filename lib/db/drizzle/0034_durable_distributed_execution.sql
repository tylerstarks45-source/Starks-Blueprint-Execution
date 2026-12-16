CREATE TABLE "runtime_job_dead_letters" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_db_id" integer NOT NULL,
	"job_id" text NOT NULL,
	"job_type" text NOT NULL,
	"user_id" integer,
	"business_id" integer,
	"payload" jsonb,
	"error" text,
	"attempt" integer NOT NULL,
	"max_attempts" integer NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"replayed_job_id" text,
	"failed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runtime_job_dependencies" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_db_id" integer NOT NULL,
	"depends_on_job_db_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runtime_job_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_db_id" integer NOT NULL,
	"worker_db_id" integer,
	"event_type" text NOT NULL,
	"message" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runtime_workers" (
	"id" serial PRIMARY KEY NOT NULL,
	"worker_id" text NOT NULL,
	"worker_kind" text DEFAULT 'runtime' NOT NULL,
	"hostname" text,
	"process_id" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"capacity" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "user_id" integer;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "business_id" integer;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "owner_worker_id" text;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "claim_token" text;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "idempotency_scope" text;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "checkpoint" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "progress" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "cancellation_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "paused_from_status" text;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "timeout_ms" integer;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "dead_lettered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "runtime_jobs" AS "rj"
SET "user_id" = ("rj"."payload"->>'userId')::integer
WHERE "rj"."user_id" IS NULL
  AND "rj"."payload" IS NOT NULL
  AND "rj"."payload" ? 'userId'
  AND "rj"."payload"->>'userId' ~ '^[0-9]+$'
  AND EXISTS (
    SELECT 1 FROM "users" AS "u"
    WHERE "u"."id" = ("rj"."payload"->>'userId')::integer
  );--> statement-breakpoint
UPDATE "runtime_jobs" AS "rj"
SET "business_id" = ("rj"."payload"->>'businessId')::integer
WHERE "rj"."business_id" IS NULL
  AND "rj"."payload" IS NOT NULL
  AND "rj"."payload" ? 'businessId'
  AND "rj"."payload"->>'businessId' ~ '^[0-9]+$'
  AND EXISTS (
    SELECT 1 FROM "businesses" AS "b"
    WHERE "b"."id" = ("rj"."payload"->>'businessId')::integer
  );--> statement-breakpoint
UPDATE "runtime_jobs" AS "rj"
SET "user_id" = "si"."user_id"
FROM "system_instances" AS "si"
WHERE "rj"."system_instance_id" = "si"."id"
  AND "rj"."user_id" IS NULL;--> statement-breakpoint
UPDATE "runtime_jobs" AS "rj"
SET "user_id" = "b"."owner_id"
FROM "businesses" AS "b"
WHERE "rj"."business_id" = "b"."id"
  AND "rj"."user_id" IS NULL;--> statement-breakpoint
ALTER TABLE "runtime_job_dead_letters" ADD CONSTRAINT "runtime_job_dead_letters_job_db_id_runtime_jobs_id_fk" FOREIGN KEY ("job_db_id") REFERENCES "public"."runtime_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_job_dead_letters" ADD CONSTRAINT "runtime_job_dead_letters_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_job_dead_letters" ADD CONSTRAINT "runtime_job_dead_letters_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_job_dependencies" ADD CONSTRAINT "runtime_job_dependencies_job_db_id_runtime_jobs_id_fk" FOREIGN KEY ("job_db_id") REFERENCES "public"."runtime_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_job_dependencies" ADD CONSTRAINT "runtime_job_dependencies_depends_on_job_db_id_runtime_jobs_id_fk" FOREIGN KEY ("depends_on_job_db_id") REFERENCES "public"."runtime_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_job_events" ADD CONSTRAINT "runtime_job_events_job_db_id_runtime_jobs_id_fk" FOREIGN KEY ("job_db_id") REFERENCES "public"."runtime_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_job_events" ADD CONSTRAINT "runtime_job_events_worker_db_id_runtime_workers_id_fk" FOREIGN KEY ("worker_db_id") REFERENCES "public"."runtime_workers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_job_dead_letters_job_uidx" ON "runtime_job_dead_letters" USING btree ("job_db_id");--> statement-breakpoint
CREATE INDEX "runtime_job_dead_letters_user_idx" ON "runtime_job_dead_letters" USING btree ("user_id","failed_at");--> statement-breakpoint
CREATE INDEX "runtime_job_dead_letters_business_idx" ON "runtime_job_dead_letters" USING btree ("business_id","failed_at");--> statement-breakpoint
CREATE INDEX "runtime_job_dead_letters_type_idx" ON "runtime_job_dead_letters" USING btree ("job_type","failed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_job_dependencies_pair_uidx" ON "runtime_job_dependencies" USING btree ("job_db_id","depends_on_job_db_id");--> statement-breakpoint
CREATE INDEX "runtime_job_dependencies_dependency_idx" ON "runtime_job_dependencies" USING btree ("depends_on_job_db_id");--> statement-breakpoint
CREATE INDEX "runtime_job_events_job_idx" ON "runtime_job_events" USING btree ("job_db_id","created_at");--> statement-breakpoint
CREATE INDEX "runtime_job_events_type_idx" ON "runtime_job_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_workers_worker_id_uidx" ON "runtime_workers" USING btree ("worker_id");--> statement-breakpoint
CREATE INDEX "runtime_workers_kind_status_idx" ON "runtime_workers" USING btree ("worker_kind","status");--> statement-breakpoint
CREATE INDEX "runtime_workers_heartbeat_idx" ON "runtime_workers" USING btree ("last_heartbeat_at");--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_owner_worker_id_runtime_workers_worker_id_fk" FOREIGN KEY ("owner_worker_id") REFERENCES "public"."runtime_workers"("worker_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runtime_jobs_user_idx" ON "runtime_jobs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "runtime_jobs_business_idx" ON "runtime_jobs" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "runtime_jobs_owner_worker_idx" ON "runtime_jobs" USING btree ("owner_worker_id");--> statement-breakpoint
CREATE INDEX "runtime_jobs_lease_idx" ON "runtime_jobs" USING btree ("status","lease_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_jobs_idem_uidx" ON "runtime_jobs" USING btree ("idempotency_scope","job_type","idempotency_key");