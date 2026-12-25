-- What the queue worker records with a job it gives up on. Without these columns
-- the insert failed, so the job stayed in the queue and ran again without end:
-- 12 notifications to dead Discord webhooks had each run up to 29 times by
-- 2026-12-25.
ALTER TABLE "failed_jobs" ADD COLUMN "attempts" INTEGER;
ALTER TABLE "failed_jobs" ADD COLUMN "max_attempts" INTEGER;
ALTER TABLE "failed_jobs" ADD COLUMN "duration_ms" INTEGER;
