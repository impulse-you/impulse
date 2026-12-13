CREATE TABLE "page_views" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"page_id" text,
	"task_id" text,
	"expires_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "page_views" ADD CONSTRAINT "page_views_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "page_views_page_id" ON "page_views" USING btree ("page_id") WHERE page_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "page_views_task_id" ON "page_views" USING btree ("task_id") WHERE task_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "page_views_user_id" ON "page_views" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "page_views_expires_at" ON "page_views" USING btree ("expires_at");