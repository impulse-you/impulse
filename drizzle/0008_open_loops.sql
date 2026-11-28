CREATE TABLE "open_loops" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"about" text NOT NULL,
	"need" text NOT NULL,
	"reply_to" text,
	"channel" text,
	"opened_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"nudged_at" timestamp (3),
	"closed_at" timestamp (3),
	"outcome" text
);
--> statement-breakpoint
CREATE INDEX "open_loops_user_open" ON "open_loops" USING btree ("user_id") WHERE "open_loops"."closed_at" is null;