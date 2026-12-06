ALTER TABLE "google_watches" ADD COLUMN "daily_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "google_watches" ADD COLUMN "renew_tried_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_used_at" timestamp (3);--> statement-breakpoint
CREATE INDEX "google_watches_daily" ON "google_watches" USING btree (coalesce("daily_at", '-infinity'::timestamp));