CREATE TABLE "learning_cases" (
	"id" text PRIMARY KEY NOT NULL,
	"person" text NOT NULL,
	"kind" text NOT NULL,
	"site" text,
	"task_kind" text,
	"summary" text NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"learned_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "lessons" (
	"id" text PRIMARY KEY NOT NULL,
	"site" text,
	"task_kind" text,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"support" integer NOT NULL,
	"retired_by" text,
	"reason" text,
	"before_tasks" integer DEFAULT 0 NOT NULL,
	"before_failed" integer DEFAULT 0 NOT NULL,
	"seen_tasks" integer DEFAULT 0 NOT NULL,
	"seen_failed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"activated_at" timestamp (3),
	"retired_at" timestamp (3),
	"announced_at" timestamp (3),
	"checked_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "task_outcomes" (
	"task_id" text PRIMARY KEY NOT NULL,
	"site" text,
	"task_kind" text NOT NULL,
	"lessons" text[] DEFAULT '{}'::text[] NOT NULL,
	"failed" boolean,
	"ended_at" timestamp (3),
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_outcomes" ADD CONSTRAINT "task_outcomes_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "learning_cases_waiting" ON "learning_cases" USING btree ("created_at") WHERE learned_at IS NULL;--> statement-breakpoint
CREATE INDEX "learning_cases_group" ON "learning_cases" USING btree ("site","task_kind","created_at");--> statement-breakpoint
CREATE INDEX "learning_cases_created_at" ON "learning_cases" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "learning_cases_person" ON "learning_cases" USING btree ("person");--> statement-breakpoint
CREATE INDEX "lessons_status_site" ON "lessons" USING btree ("status","site");--> statement-breakpoint
CREATE INDEX "task_outcomes_lessons" ON "task_outcomes" USING gin ("lessons");--> statement-breakpoint
CREATE INDEX "task_outcomes_site_ended" ON "task_outcomes" USING btree ("site","ended_at");--> statement-breakpoint
CREATE INDEX "task_outcomes_ended" ON "task_outcomes" USING btree ("ended_at");--> statement-breakpoint
CREATE INDEX "task_outcomes_used" ON "task_outcomes" USING btree ("ended_at") WHERE cardinality(lessons) > 0;--> statement-breakpoint
CREATE INDEX "task_outcomes_created_at" ON "task_outcomes" USING btree ("created_at");