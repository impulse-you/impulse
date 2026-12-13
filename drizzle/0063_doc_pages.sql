ALTER TABLE "pages" ADD COLUMN "made_unasked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "opened_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "from_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "source_ref" text;