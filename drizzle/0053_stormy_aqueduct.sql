ALTER TABLE "exports" ADD COLUMN "downloaded_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "exports" ADD COLUMN "download_agent" text;--> statement-breakpoint
ALTER TABLE "exports" ADD COLUMN "download_place" text;