CREATE TABLE "topics" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"root_id" text NOT NULL,
	"name" text,
	"name_asked_at" timestamp (3),
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "topic_id" text;--> statement-breakpoint
CREATE INDEX "topics_user_id_created_at" ON "topics" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "topics_root_id" ON "topics" USING btree ("root_id");