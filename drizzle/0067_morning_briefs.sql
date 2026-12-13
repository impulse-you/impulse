CREATE TABLE "briefs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"day" text NOT NULL,
	"state" text DEFAULT 'asked' NOT NULL,
	"inputs_hash" text NOT NULL,
	"items" jsonb,
	"send_at" timestamp (3) NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"sent_at" timestamp (3)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "next_brief_at" timestamp (3) DEFAULT 'epoch' NOT NULL;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "briefs_user_day" ON "briefs" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "briefs_ready" ON "briefs" USING btree ("send_at") WHERE state = 'ready';--> statement-breakpoint
CREATE INDEX "briefs_created_at" ON "briefs" USING btree ("created_at");