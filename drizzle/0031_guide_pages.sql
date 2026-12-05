-- Hotel guides (pages of kind "guide"): stored as data, public by link until check-in day.
ALTER TABLE "pages" ADD COLUMN "kind" text DEFAULT 'page' NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "public_until" timestamp (3);
