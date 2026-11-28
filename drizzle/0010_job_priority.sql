DROP INDEX "jobs_open_run_at";--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "priority" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "jobs_open_run_at" ON "jobs" USING btree ("priority","run_at") WHERE done_at IS NULL;