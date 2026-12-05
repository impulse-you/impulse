CREATE TABLE "page_data" (
	"page_id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "data_locked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "page_data" ADD CONSTRAINT "page_data_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE cascade;