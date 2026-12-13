-- @requires-execution
-- Earlier Gumroad imports multiplied provider cents by 100 and assumed USD.
-- Keep those rows for audit while excluding them from verified totals.
-- The corrected full-history importer replaces each matching sale by external id.
UPDATE "system_activity_events"
SET "event_type" = 'revenue_unreconciled'
WHERE "revenue_provider" = 'gumroad'
  AND "event_type" IN ('revenue', 'revenue_unconverted')
  AND coalesce("metadata", '') NOT LIKE '%"importVersion":2%';
