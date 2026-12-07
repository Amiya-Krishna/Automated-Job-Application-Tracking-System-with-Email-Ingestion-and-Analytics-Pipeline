-- Additive, idempotent migration for structured job classification (Task 2)
-- and comprehensive Gmail opportunity discovery & sync tracking (Task 3).
-- Preserves all existing rows, visibility triggers, and constraints.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "gmail_last_sync_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "gmail_last_sync_status" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "gmail_last_sync_stats" JSONB;

ALTER TABLE "tracked_jobs"
  ADD COLUMN IF NOT EXISTS "application_deadline" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "structured_details" JSONB;

ALTER TABLE "jobs"
  ADD COLUMN IF NOT EXISTS "application_deadline" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "structured_details" JSONB,
  ADD COLUMN IF NOT EXISTS "source_provenance" JSONB DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS "gmail_opportunities" (
  "id" SERIAL PRIMARY KEY,
  "user_id" INTEGER NOT NULL,
  "fingerprint" VARCHAR(64) NOT NULL,
  "gmail_message_id" VARCHAR(128) NOT NULL,
  "gmail_thread_id" VARCHAR(128),
  "category" VARCHAR(40) NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "company" VARCHAR(255) NOT NULL,
  "location" VARCHAR(255),
  "work_arrangement" VARCHAR(40),
  "employment_type" VARCHAR(40),
  "compensation" VARCHAR(255),
  "skills" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "application_deadline" TIMESTAMPTZ(6),
  "original_url" VARCHAR(1000),
  "apply_url" VARCHAR(1000),
  "apply_url_status" VARCHAR(30) NOT NULL DEFAULT 'UNAVAILABLE',
  "source_name" VARCHAR(80),
  "sender_email" VARCHAR(255),
  "email_subject" VARCHAR(500),
  "received_at" TIMESTAMPTZ(6),
  "confidence" INTEGER NOT NULL DEFAULT 70,
  "status" VARCHAR(20) NOT NULL DEFAULT 'new',
  "engine_job_id" BIGINT,
  "structured_details" JSONB,
  "provenance" JSONB DEFAULT '[]'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gmail_opportunities_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_gmail_opportunities_user_fp"
  ON "gmail_opportunities"("user_id", "fingerprint");

CREATE INDEX IF NOT EXISTS "idx_gmail_opportunities_user_status"
  ON "gmail_opportunities"("user_id", "status", "received_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_gmail_opportunities_user_created"
  ON "gmail_opportunities"("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "gmail_processed_messages" (
  "id" SERIAL PRIMARY KEY,
  "user_id" INTEGER NOT NULL,
  "gmail_message_id" VARCHAR(128) NOT NULL,
  "gmail_thread_id" VARCHAR(128),
  "category" VARCHAR(40) NOT NULL,
  "confidence" INTEGER NOT NULL DEFAULT 0,
  "opportunities_found" INTEGER NOT NULL DEFAULT 0,
  "received_at" TIMESTAMPTZ(6),
  "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "parse_status" VARCHAR(20) NOT NULL DEFAULT 'ok',
  CONSTRAINT "gmail_processed_messages_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_gmail_processed_user_msg"
  ON "gmail_processed_messages"("user_id", "gmail_message_id");

CREATE INDEX IF NOT EXISTS "idx_gmail_processed_user_received"
  ON "gmail_processed_messages"("user_id", "received_at" DESC);
