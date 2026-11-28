ALTER TABLE "users" ADD COLUMN "initiative_at" timestamp (3);--> statement-breakpoint
CREATE INDEX "jobs_open_run_at" ON "jobs" USING btree ("run_at") WHERE done_at IS NULL;--> statement-breakpoint
CREATE INDEX "jobs_open_user" ON "jobs" USING btree ("user_id","kind") WHERE done_at IS NULL;--> statement-breakpoint
CREATE INDEX "open_loops_open_since" ON "open_loops" USING btree ("opened_at") WHERE "open_loops"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_waiting_since" ON "tasks" USING btree ("updated_at") WHERE status = 'waiting_on_user';--> statement-breakpoint
CREATE INDEX "users_initiative_due" ON "users" USING btree ("initiative_at") WHERE status = 'active';