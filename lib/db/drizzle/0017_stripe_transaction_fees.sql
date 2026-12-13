-- @requires-execution
ALTER TABLE "system_activity_events" ADD COLUMN IF NOT EXISTS "provider_fee_cents" integer;
--> statement-breakpoint
-- Replay the ledger's reporting window to fill fees and import newly supported reversals.
-- Preserve older cursors so a provider that fell behind still catches up.
UPDATE "system_revenue_providers"
SET "last_sync_at" = now() - interval '30 days'
WHERE "provider" = 'stripe' AND "last_sync_at" > now() - interval '30 days';