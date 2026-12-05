CREATE TABLE "running_turns" (
	"user_id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"holder" text NOT NULL,
	"heartbeat_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX "running_turns_job_id" ON "running_turns" USING btree ("job_id");