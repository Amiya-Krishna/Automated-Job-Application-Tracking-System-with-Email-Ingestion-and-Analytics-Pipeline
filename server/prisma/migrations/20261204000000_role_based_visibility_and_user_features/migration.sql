-- Role-based job ownership/visibility + User Panel productivity tables (bookmarks, notes,
-- reminders, application history, saved filters) + Admin system activity telemetry.
--
-- Core business invariant:
--   ADMIN-CREATED JOBS -> visibility = 'GLOBAL',  created_by_role = 'ADMIN', owner_user_id IS NULL
--   USER-CREATED JOBS  -> visibility = 'PRIVATE', created_by_role = 'USER',  owner_user_id = created_by_user_id
--   Applies identically to MANUAL, EMAIL, BROWSER_EXTENSION, and DISCOVERY sources.
--
-- Safe & idempotent (safe to re-run via `prisma migrate deploy`).

-- 1. Job ownership, visibility & metadata columns ------------------------------------------------
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "created_by_user_id" INTEGER;
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "created_by_role" VARCHAR(10) NOT NULL DEFAULT 'ADMIN';
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "visibility" VARCHAR(10) NOT NULL DEFAULT 'GLOBAL';
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "source_type" VARCHAR(25) NOT NULL DEFAULT 'DISCOVERY';
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "platform" VARCHAR(50);
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "experience_level" VARCHAR(40);
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "job_type" VARCHAR(40);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_created_by_user_id_fkey') THEN
    ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_user_id_fkey"
      FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_created_by_role_check') THEN
    ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_role_check" CHECK ("created_by_role" IN ('ADMIN', 'USER'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_visibility_check') THEN
    ALTER TABLE "jobs" ADD CONSTRAINT "jobs_visibility_check" CHECK ("visibility" IN ('GLOBAL', 'PRIVATE'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_jobs_created_by_user" ON "jobs" ("created_by_user_id");
CREATE INDEX IF NOT EXISTS "idx_jobs_visibility" ON "jobs" ("visibility");
CREATE INDEX IF NOT EXISTS "idx_jobs_created_by_role" ON "jobs" ("created_by_role");
CREATE INDEX IF NOT EXISTS "idx_jobs_source_type" ON "jobs" ("source_type");

-- 2. Safe backfill of existing jobs without exposing private data --------------------------------
-- (a) Owned rows stay PRIVATE with their original owner preserved.
UPDATE "jobs" j
   SET "created_by_user_id" = COALESCE(j."created_by_user_id", j."owner_user_id"),
       "created_by_role"    = 'USER',
       "visibility"         = 'PRIVATE'
 WHERE j."owner_user_id" IS NOT NULL;

-- (b) Unowned rows from discovery boards are global catalog jobs; leave created_by_user_id NULL
--     rather than arbitrarily attributing them to a specific admin.
UPDATE "jobs" j
   SET "created_by_role" = 'ADMIN',
       "visibility"      = 'GLOBAL',
       "source_type"     = 'DISCOVERY',
       "platform"        = COALESCE(j."platform", s."name")
  FROM "job_sources" s
 WHERE j."source_id" = s."id"
   AND j."owner_user_id" IS NULL
   AND s."scope" = 'global';

-- (c) Map source_type for private/origin-tagged rows from job_sources.
UPDATE "jobs" j
   SET "source_type" = CASE lower(s."name")
         WHEN 'manual' THEN 'MANUAL'
         WHEN 'gmail' THEN 'EMAIL'
         WHEN 'extension' THEN 'BROWSER_EXTENSION'
         ELSE 'DISCOVERY'
       END
  FROM "job_sources" s
 WHERE j."source_id" = s."id";

-- (d) If any unowned row with a private source exists (e.g. legacy unmigrated row), attempt
--     attribution via tracked_jobs; never make unowned private-source rows global.
UPDATE "jobs" j
   SET "owner_user_id"      = t."user_id",
       "created_by_user_id" = t."user_id",
       "created_by_role"    = 'USER',
       "visibility"         = 'PRIVATE'
  FROM (SELECT "engine_job_id", MIN("user_id") AS "user_id" FROM "tracked_jobs" WHERE "engine_job_id" IS NOT NULL GROUP BY "engine_job_id") t
 WHERE t."engine_job_id" = j."id"
   AND j."owner_user_id" IS NULL
   AND j."source_id" IN (SELECT "id" FROM "job_sources" WHERE "scope" = 'private');

UPDATE "jobs" SET "canonical_job_id" = NULL
 WHERE "canonical_job_id" IN (
   SELECT "id" FROM "jobs"
    WHERE "owner_user_id" IS NULL
      AND "source_id" IN (SELECT "id" FROM "job_sources" WHERE "scope" = 'private')
 );
DELETE FROM "jobs"
 WHERE "owner_user_id" IS NULL
   AND "source_id" IN (SELECT "id" FROM "job_sources" WHERE "scope" = 'private');

-- 3. Replace DB trigger: enforce role-based visibility instead of source-only visibility -------
CREATE OR REPLACE FUNCTION enforce_job_scope() RETURNS trigger AS $$
BEGIN
  IF NEW.visibility NOT IN ('GLOBAL', 'PRIVATE') THEN
    RAISE EXCEPTION 'jobs.visibility must be GLOBAL or PRIVATE' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by_role NOT IN ('ADMIN', 'USER') THEN
    RAISE EXCEPTION 'jobs.created_by_role must be ADMIN or USER' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by_role = 'USER' AND NEW.visibility <> 'PRIVATE' THEN
    RAISE EXCEPTION 'user-created jobs must have PRIVATE visibility' USING ERRCODE = '23514';
  END IF;
  IF NEW.visibility = 'PRIVATE' AND NEW.owner_user_id IS NULL THEN
    RAISE EXCEPTION 'PRIVATE jobs must have an owner_user_id' USING ERRCODE = '23514';
  END IF;
  IF NEW.visibility = 'GLOBAL' AND (NEW.owner_user_id IS NOT NULL OR NEW.created_by_role <> 'ADMIN') THEN
    RAISE EXCEPTION 'GLOBAL jobs must be ADMIN-created and have owner_user_id IS NULL' USING ERRCODE = '23514';
  END IF;
  -- Check the irreversible visibility transition before the owner mutation. A request
  -- that attempts both changes must report the more important isolation violation.
  IF TG_OP = 'UPDATE' AND OLD.visibility = 'PRIVATE' AND NEW.visibility = 'GLOBAL' THEN
    RAISE EXCEPTION 'a private job cannot become global' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id AND OLD.owner_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'a private job cannot change owner' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_jobs_enforce_scope ON "jobs";
CREATE TRIGGER trg_jobs_enforce_scope
  BEFORE INSERT OR UPDATE OF "source_id", "owner_user_id", "visibility", "created_by_role" ON "jobs"
  FOR EACH ROW EXECUTE FUNCTION enforce_job_scope();

-- 4. TrackedJob metadata columns -----------------------------------------------------------------
ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "visibility" VARCHAR(10) NOT NULL DEFAULT 'PRIVATE';
ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "created_by_role" VARCHAR(10) NOT NULL DEFAULT 'USER';
ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "experience_level" VARCHAR(40);
ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "job_type" VARCHAR(40);
ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "remote_type" VARCHAR(20);

-- 5. Bookmarks (per-user saved jobs) -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "saved_jobs" (
  "id"         SERIAL PRIMARY KEY,
  "user_id"    INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "job_id"     BIGINT NOT NULL REFERENCES "jobs"("id") ON DELETE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_saved_jobs_user_job" ON "saved_jobs" ("user_id", "job_id");
CREATE INDEX IF NOT EXISTS "idx_saved_jobs_user_created" ON "saved_jobs" ("user_id", "created_at" DESC);

-- 6. Private job notes ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "job_notes" (
  "id"             SERIAL PRIMARY KEY,
  "user_id"        INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "job_id"         BIGINT REFERENCES "jobs"("id") ON DELETE CASCADE,
  "tracked_job_id" INTEGER REFERENCES "tracked_jobs"("id") ON DELETE CASCADE,
  "category"       VARCHAR(30) NOT NULL DEFAULT 'general',
  "content"        TEXT NOT NULL,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_job_notes_user_job" ON "job_notes" ("user_id", "job_id");
CREATE INDEX IF NOT EXISTS "idx_job_notes_user_tracked" ON "job_notes" ("user_id", "tracked_job_id");

-- 7. Follow-up & preparation reminders -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS "job_reminders" (
  "id"             SERIAL PRIMARY KEY,
  "user_id"        INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "job_id"         BIGINT REFERENCES "jobs"("id") ON DELETE CASCADE,
  "tracked_job_id" INTEGER REFERENCES "tracked_jobs"("id") ON DELETE CASCADE,
  "title"          VARCHAR(200) NOT NULL,
  "type"           VARCHAR(30) NOT NULL DEFAULT 'follow_up',
  "due_at"         TIMESTAMPTZ(6) NOT NULL,
  "notes"          TEXT,
  "completed_at"   TIMESTAMPTZ(6),
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_job_reminders_user_due" ON "job_reminders" ("user_id", "due_at");

-- 8. Application status history ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "application_history" (
  "id"             SERIAL PRIMARY KEY,
  "user_id"        INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "tracked_job_id" INTEGER NOT NULL REFERENCES "tracked_jobs"("id") ON DELETE CASCADE,
  "from_status"    VARCHAR(50),
  "to_status"      VARCHAR(50) NOT NULL,
  "note"           TEXT,
  "changed_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_app_history_user_job" ON "application_history" ("user_id", "tracked_job_id", "changed_at" DESC);

-- 9. Saved search filter presets -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "saved_job_filters" (
  "id"         SERIAL PRIMARY KEY,
  "user_id"    INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name"       VARCHAR(80) NOT NULL,
  "filters"    JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_saved_job_filters_user" ON "saved_job_filters" ("user_id", "created_at" DESC);

-- 10. System activity log for Admin Overview -----------------------------------------------------
CREATE TABLE IF NOT EXISTS "system_activities" (
  "id"            SERIAL PRIMARY KEY,
  "actor_user_id" INTEGER REFERENCES "users"("id") ON DELETE SET NULL,
  "actor_role"    VARCHAR(15) NOT NULL DEFAULT 'SYSTEM',
  "action"        VARCHAR(60) NOT NULL,
  "target_type"   VARCHAR(40),
  "target_id"     VARCHAR(64),
  "summary"       VARCHAR(255) NOT NULL,
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_system_activities_created" ON "system_activities" ("created_at" DESC);
