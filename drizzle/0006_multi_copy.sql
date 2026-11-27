CREATE TABLE "browser_leases" (
	"user_id" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"heartbeat_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cvv_holders" (
	"user_id" text NOT NULL,
	"card_id" text NOT NULL,
	"replica" text NOT NULL,
	"until" timestamp (3) NOT NULL,
	CONSTRAINT "cvv_holders_user_id_card_id_pk" PRIMARY KEY("user_id","card_id")
);
--> statement-breakpoint
CREATE TABLE "passkey_challenges" (
	"key" text PRIMARY KEY NOT NULL,
	"challenge" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "replicas" (
	"id" text PRIMARY KEY NOT NULL,
	"started_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"heartbeat_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"running" integer DEFAULT 0 NOT NULL,
	"capacity" integer DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"draining" boolean DEFAULT false NOT NULL
);
