-- @requires-execution
-- Push-managed databases can have the baseline tables with the older constraints.
-- Apply the original manual health repair to every database that adopts this journal.
ALTER TABLE "system_health_scores"
  ALTER COLUMN "overall_score" DROP NOT NULL,
  ALTER COLUMN "connection_score" DROP NOT NULL,
  ALTER COLUMN "hosting_score" DROP NOT NULL,
  ALTER COLUMN "api_score" DROP NOT NULL,
  ALTER COLUMN "seo_score" DROP NOT NULL,
  ALTER COLUMN "performance_score" DROP NOT NULL,
  ALTER COLUMN "security_score" DROP NOT NULL,
  ALTER COLUMN "revenue_score" DROP NOT NULL,
  ALTER COLUMN "automation_score" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "business_health_metrics"
  ALTER COLUMN "overall_score" DROP NOT NULL,
  ALTER COLUMN "connection_score" DROP NOT NULL,
  ALTER COLUMN "hosting_score" DROP NOT NULL,
  ALTER COLUMN "api_score" DROP NOT NULL,
  ALTER COLUMN "seo_score" DROP NOT NULL,
  ALTER COLUMN "performance_score" DROP NOT NULL,
  ALTER COLUMN "security_score" DROP NOT NULL,
  ALTER COLUMN "revenue_score" DROP NOT NULL,
  ALTER COLUMN "automation_score" DROP NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "obs_signal_signal_type_idx" ON "observation_signals" ("signal_type");
