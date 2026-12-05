CREATE TABLE "spend_days" (
	"user_id" text,
	"day" date NOT NULL,
	"usd" double precision NOT NULL,
	"calls" integer NOT NULL,
	CONSTRAINT "spend_days_user_id_day" UNIQUE NULLS NOT DISTINCT("user_id","day")
);
--> statement-breakpoint
CREATE INDEX "spend_days_day" ON "spend_days" USING btree ("day");--> statement-breakpoint
CREATE INDEX "calls_user_id_started_at" ON "calls" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "events_user_id_kind_created_at" ON "events" USING btree ("user_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "events_initiative_check_created_at" ON "events" USING btree ("created_at") WHERE kind = 'initiative_check';--> statement-breakpoint
CREATE INDEX "memory_notes_user_id_subject" ON "memory_notes" USING btree ("user_id",lower("subject"));--> statement-breakpoint
CREATE INDEX "messages_user_reactions" ON "messages" USING btree ("user_id","created_at") WHERE kind = 'reaction';--> statement-breakpoint
CREATE INDEX "messages_user_location" ON "messages" USING btree ("user_id","created_at") WHERE kind = 'location' AND direction = 'in';--> statement-breakpoint
CREATE INDEX "pages_user_id" ON "pages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "questions_user_id_created_at" ON "questions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "questions_user_id_message_id" ON "questions" USING btree ("user_id","message_id");--> statement-breakpoint
CREATE INDEX "schedules_user_id" ON "schedules" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "seen_events_seen_at" ON "seen_events" USING btree ("seen_at");--> statement-breakpoint
CREATE INDEX "spend_user_id_created_at" ON "spend" USING btree ("user_id","created_at");