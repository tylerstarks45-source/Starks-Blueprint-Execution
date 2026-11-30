-- @requires-execution
-- Earlier PayPal imports accepted every positive transaction, including transfers.
-- Hold that history until the corrected merchant-event importer or owner reconciles it.
UPDATE "system_activity_events"
SET "event_type" = 'revenue_unreconciled'
WHERE "revenue_provider" = 'paypal'
  AND "event_type" IN ('revenue', 'revenue_unconverted')
  AND coalesce("metadata", '') NOT LIKE '%"importVersion":2%';
--> statement-breakpoint
UPDATE "system_revenue_providers"
SET "last_sync_at" = NULL,
    "sync_status" = 'error',
    "sync_message" = 'Legacy PayPal history needs reconciliation. Sync imports supported merchant events for the last 31 days; reconcile older held entries with PayPal.'
WHERE "provider" = 'paypal'
  AND "id" IN (
    SELECT "p"."id"
    FROM "system_revenue_providers" AS "p"
    JOIN "system_activity_events" AS "e" ON "e"."system_instance_id" = "p"."system_instance_id"
    WHERE "e"."revenue_provider" = 'paypal' AND "e"."event_type" = 'revenue_unreconciled'
  );
