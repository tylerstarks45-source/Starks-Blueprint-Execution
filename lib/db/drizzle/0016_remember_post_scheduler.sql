-- @requires-execution
ALTER TABLE "scheduled_posts" ADD COLUMN IF NOT EXISTS "owner_scheduled" boolean DEFAULT false NOT NULL;