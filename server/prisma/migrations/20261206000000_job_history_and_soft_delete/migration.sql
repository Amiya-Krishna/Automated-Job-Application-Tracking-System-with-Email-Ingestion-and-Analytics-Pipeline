-- Job History (creation timestamp), Soft Delete, Performance Indexes, and Deletion Audit Log.
-- Purely additive / idempotent (safe to re-run via `prisma migrate deploy`).

-- 1. Creation timestamp & soft-delete fields on `jobs` -----------------------------------------
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMPTZ(6);
UPDATE "jobs"
   SET "created_at" = COALESCE("scraped_at", "posted_at", now())
 WHERE "created_at" IS NULL;
ALTER TABLE "jobs" ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE "jobs" ALTER COLUMN "created_at" SET NOT NULL;

ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ(6);
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "deleted_by" INTEGER;
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "deletion_reason" VARCHAR(255);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobs_deleted_by_fkey') THEN
    ALTER TABLE "jobs" ADD CONSTRAINT "jobs_deleted_by_fkey"
      FOREIGN KEY ("deleted_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_jobs_created_at" ON "jobs" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_jobs_deleted_at" ON "jobs" ("deleted_at");
CREATE INDEX IF NOT EXISTS "idx_jobs_deleted_by" ON "jobs" ("deleted_by");

-- Update partial unique indexes on `jobs` so soft-deleted records do not block re-ingestion
-- of the same external posting, while preserving the exact index names expected by schema checks.
DO $$
DECLARE
  g_def TEXT;
  p_def TEXT;
BEGIN
  SELECT indexdef INTO g_def FROM pg_indexes
   WHERE schemaname = 'public' AND tablename = 'jobs' AND indexname = 'uq_jobs_global_source_external';
  IF g_def IS NULL OR position('deleted_at' in g_def) = 0 THEN
    DROP INDEX IF EXISTS "uq_jobs_global_source_external";
    CREATE UNIQUE INDEX "uq_jobs_global_source_external"
      ON "jobs" ("source_id", "external_job_id")
      WHERE "owner_user_id" IS NULL AND "deleted_at" IS NULL;
  END IF;

  SELECT indexdef INTO p_def FROM pg_indexes
   WHERE schemaname = 'public' AND tablename = 'jobs' AND indexname = 'uq_jobs_private_owner_source_external';
  IF p_def IS NULL OR position('deleted_at' in p_def) = 0 THEN
    DROP INDEX IF EXISTS "uq_jobs_private_owner_source_external";
    CREATE UNIQUE INDEX "uq_jobs_private_owner_source_external"
      ON "jobs" ("owner_user_id", "source_id", "external_job_id")
      WHERE "owner_user_id" IS NOT NULL AND "deleted_at" IS NULL;
  END IF;
END $$;

-- 2. Soft-delete fields & creation index on `tracked_jobs` ---------------------------------------
DO $$ BEGIN
  IF to_regclass('public.tracked_jobs') IS NOT NULL THEN
    ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMPTZ(6) DEFAULT now();
    ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ(6);
    ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "deleted_by" INTEGER;
    ALTER TABLE "tracked_jobs" ADD COLUMN IF NOT EXISTS "deletion_reason" VARCHAR(255);

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tracked_jobs_deleted_by_fkey') THEN
      ALTER TABLE "tracked_jobs" ADD CONSTRAINT "tracked_jobs_deleted_by_fkey"
        FOREIGN KEY ("deleted_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
    END IF;

    CREATE INDEX IF NOT EXISTS "idx_tracked_jobs_created_at" ON "tracked_jobs" ("created_at" DESC);
    CREATE INDEX IF NOT EXISTS "idx_tracked_jobs_deleted_at" ON "tracked_jobs" ("deleted_at");
  END IF;
END $$;

-- 3. Job deletion audit log table ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "job_deletion_logs" (
  "id"                 SERIAL PRIMARY KEY,
  "job_id"             BIGINT,
  "tracked_job_id"     INTEGER,
  "deleted_by_user_id" INTEGER REFERENCES "users"("id") ON DELETE SET NULL,
  "deleted_by_role"    VARCHAR(15) NOT NULL,
  "deletion_type"      VARCHAR(25) NOT NULL,
  "job_visibility"     VARCHAR(10),
  "job_owner_user_id"  INTEGER,
  "job_title"          VARCHAR(255),
  "company_name"       VARCHAR(255),
  "reason"             VARCHAR(255),
  "deleted_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_job_deletion_logs_deleted_at" ON "job_deletion_logs" ("deleted_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_job_deletion_logs_actor" ON "job_deletion_logs" ("deleted_by_user_id");
CREATE INDEX IF NOT EXISTS "idx_job_deletion_logs_job" ON "job_deletion_logs" ("job_id");
