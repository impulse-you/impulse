DROP INDEX "users_initiative_due";--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "queued_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "next_check_at" timestamp (3) DEFAULT 'epoch' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "next_initiative_at" timestamp (3) DEFAULT 'epoch' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "next_evening_at" timestamp (3) DEFAULT 'epoch' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "next_habits_at" timestamp (3) DEFAULT 'epoch' NOT NULL;--> statement-breakpoint
CREATE INDEX "connectors_google_read" ON "connectors" USING btree (coalesce("indexed_at", '-infinity'::timestamp)) WHERE provider = 'google';--> statement-breakpoint
CREATE INDEX "schedules_mail_next_check" ON "schedules" USING btree ("next_check_at") WHERE kind = 'mail' AND active;--> statement-breakpoint
CREATE INDEX "users_next_initiative" ON "users" USING btree ("next_initiative_at") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "users_next_evening" ON "users" USING btree ("next_evening_at") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "users_next_habits" ON "users" USING btree ("next_habits_at") WHERE status = 'active';