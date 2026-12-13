CREATE TABLE "task_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"user_id" text NOT NULL,
	"text" text NOT NULL,
	"source_label" text,
	"source_kind" text,
	"at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "why" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "noticed_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "steps" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "offer" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "doc_page_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "from_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_updates" ADD CONSTRAINT "task_updates_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "task_updates_task_at" ON "task_updates" USING btree ("task_id","at");--> statement-breakpoint
CREATE INDEX "task_updates_user_id" ON "task_updates" USING btree ("user_id");