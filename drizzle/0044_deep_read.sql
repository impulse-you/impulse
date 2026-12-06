CREATE TABLE "google_reads" (
	"connector_id" text NOT NULL,
	"step" text NOT NULL,
	"version" integer NOT NULL,
	"done_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"skipped" text,
	CONSTRAINT "google_reads_pkey" PRIMARY KEY("connector_id","step")
);
--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "read_gen" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "read_retry_at" timestamp (3);--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "google_reads" ADD CONSTRAINT "google_reads_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE cascade;