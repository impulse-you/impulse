CREATE TABLE "batch_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"purpose" text NOT NULL,
	"request" jsonb NOT NULL,
	"then_kind" text NOT NULL,
	"then_payload" jsonb NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"batch_id" text,
	"result" jsonb,
	"error" text,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"sent_at" timestamp (3),
	"done_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "browser_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"task_id" text,
	"title" text,
	"started_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"ended_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "confirm_codes" (
	"user_id" text NOT NULL,
	"purpose" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"expires_at" timestamp (3) NOT NULL,
	"via" text NOT NULL,
	CONSTRAINT "confirm_codes_pkey" PRIMARY KEY("user_id","purpose")
);
--> statement-breakpoint
CREATE TABLE "exports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"status" text DEFAULT 'preparing' NOT NULL,
	"r2_key" text,
	"size" bigint,
	"error" text,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"ready_at" timestamp (3),
	"expires_at" timestamp (3)
);
--> statement-breakpoint
CREATE TABLE "days" (
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "days_pkey" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "google_events" (
	"connector_id" text NOT NULL,
	"user_id" text NOT NULL,
	"account" text NOT NULL,
	"event_id" text NOT NULL,
	"starts" timestamp (3) NOT NULL,
	"ends" timestamp (3) NOT NULL,
	"all_day" boolean DEFAULT false NOT NULL,
	"title" text NOT NULL,
	"location" text,
	"status" text NOT NULL,
	"updated" timestamp (3) NOT NULL,
	CONSTRAINT "google_events_pkey" PRIMARY KEY("connector_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "google_mail" (
	"connector_id" text NOT NULL,
	"user_id" text NOT NULL,
	"account" text NOT NULL,
	"message_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"at" timestamp (3) NOT NULL,
	"sender" text NOT NULL,
	"subject" text NOT NULL,
	"snippet" text,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "google_mail_pkey" PRIMARY KEY("connector_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "google_watches" (
	"connector_id" text NOT NULL,
	"kind" text NOT NULL,
	"channel_id" text,
	"resource_id" text,
	"token" text,
	"cursor" text,
	"expires_at" timestamp (3),
	"checked_at" timestamp (3),
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "google_watches_pkey" PRIMARY KEY("connector_id","kind")
);
--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "basis" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "method" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "network" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "agent" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "next_day_at" timestamp (3) DEFAULT 'epoch' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "active_days" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "active_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "profile_due_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "signup_place" text;--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "confirm_codes" ADD CONSTRAINT "confirm_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "days" ADD CONSTRAINT "days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "google_events" ADD CONSTRAINT "google_events_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "google_mail" ADD CONSTRAINT "google_mail_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "google_watches" ADD CONSTRAINT "google_watches_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "batch_calls_open" ON "batch_calls" USING btree ("state","created_at") WHERE done_at IS NULL;--> statement-breakpoint
CREATE INDEX "batch_calls_done" ON "batch_calls" USING btree ("done_at");--> statement-breakpoint
CREATE INDEX "batch_calls_user" ON "batch_calls" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "browser_sessions_user_started" ON "browser_sessions" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "browser_sessions_started" ON "browser_sessions" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "confirm_codes_sent_at" ON "confirm_codes" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "exports_user_created" ON "exports" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "exports_ready_expires" ON "exports" USING btree ("expires_at") WHERE status = 'ready';--> statement-breakpoint
CREATE INDEX "exports_created" ON "exports" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "google_events_user_starts" ON "google_events" USING btree ("user_id","starts");--> statement-breakpoint
CREATE INDEX "google_events_ends" ON "google_events" USING btree ("ends");--> statement-breakpoint
CREATE INDEX "google_mail_user_at" ON "google_mail" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "google_mail_at" ON "google_mail" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "google_watches_channel" ON "google_watches" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "google_watches_expires" ON "google_watches" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "google_watches_checked" ON "google_watches" USING btree (coalesce("checked_at", '-infinity'::timestamp));