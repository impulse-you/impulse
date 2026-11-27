CREATE TABLE "scaling" (
	"id" text PRIMARY KEY NOT NULL,
	"target" integer NOT NULL,
	"changed_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"reason" text,
	"low_since" timestamp (3)
);
