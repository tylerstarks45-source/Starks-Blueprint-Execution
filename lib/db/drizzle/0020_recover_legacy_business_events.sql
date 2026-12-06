-- @requires-execution
-- Recover legacy timeline rows whose user-visible entry committed before the
-- audit-trail write failed. The backfill is deliberately marked as a recovery
-- reconstruction; NOT EXISTS makes the migration safe if it is replayed in a
-- partially repaired database.
-- Link legacy timeline rows to the domain event they originally narrated before
-- retrying that event. A row is linked only when exactly one timeline row and
-- exactly one domain event match on every field the original writer copied.
-- Ambiguous matches are deliberately left unlinked; the runtime refuses to
-- guess and therefore cannot create another user-visible duplicate.
WITH legacy_matches AS (
  SELECT
    t."id" AS timeline_id,
    e."id" AS event_id,
    COUNT(*) OVER (PARTITION BY t."id") AS timeline_match_count,
    COUNT(*) OVER (PARTITION BY e."id") AS event_match_count
  FROM "business_timeline_events" t
  JOIN "business_domain_events" e
    ON e."business_id" = t."business_id"
   AND e."project_id" IS NOT DISTINCT FROM t."project_id"
   AND e."event_type" = t."event_type"
   AND e."source" = t."source"
   AND DATE_TRUNC('milliseconds', e."created_at") = t."occurred_at"
   AND t."trigger" = e."event_type"
   AND t."description" = COALESCE(
     e."payload" ->> 'description',
     REPLACE(e."event_type", '.', ' ') || ' recorded by ' || e."source"
   )
   AND t."related_objects" = COALESCE(e."payload" -> 'relatedObjects', '{}'::jsonb)
   AND t."owner_user_id" = e."owner_user_id"
  WHERE t."domain_event_id" IS NULL
)
UPDATE "business_timeline_events" t
SET "domain_event_id" = m.event_id
FROM legacy_matches m
WHERE t."id" = m.timeline_id
  AND m.timeline_match_count = 1
  AND m.event_match_count = 1
  AND NOT EXISTS (
    SELECT 1
    FROM "business_timeline_events" existing
    WHERE existing."domain_event_id" = m.event_id
  );--> statement-breakpoint

INSERT INTO "audit_trail_entries" (
  "owner_user_id",
  "business_id",
  "record_table",
  "record_id",
  "action",
  "source_engine",
  "actor_type",
  "actor_user_id",
  "changes",
  "metadata",
  "occurred_at"
)
SELECT
  t."owner_user_id",
  t."business_id",
  'business_timeline_events',
  t."id",
  'create',
  t."source_engine",
  'system',
  NULL,
  jsonb_build_object('after', jsonb_build_object(
    'businessId', t."business_id",
    'projectId', t."project_id",
    'eventType', t."event_type",
    'source', t."source",
    'description', t."description",
    'trigger', t."trigger",
    'relatedObjects', t."related_objects",
    'domainEventId', t."domain_event_id",
    'occurredAt', t."occurred_at"
  )),
  jsonb_build_object('backfilled', true, 'reason', 'legacy_timeline_audit_recovery'),
  t."created_at"
FROM "business_timeline_events" t
WHERE NOT EXISTS (
  SELECT 1
  FROM "audit_trail_entries" a
  WHERE a."record_table" = 'business_timeline_events'
    AND a."record_id" = t."id"
);--> statement-breakpoint

-- Rows that failed before retry deadlines existed otherwise remain permanently
-- invisible to the outbox redrive scheduler. Bound retries remain in effect.
UPDATE "business_domain_events"
SET "next_retry_at" = NOW()
WHERE "status" = 'failed'
  AND "next_retry_at" IS NULL
  AND "processing_attempts" < 5;
