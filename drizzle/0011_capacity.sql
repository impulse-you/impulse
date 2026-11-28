CREATE TABLE "capacity" (
	"name" text PRIMARY KEY NOT NULL,
	"level" text NOT NULL,
	"used" double precision,
	"limit" double precision,
	"unit" text,
	"note" text,
	"read_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
