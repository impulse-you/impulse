CREATE TABLE "chat_state" (
	"user_id" text NOT NULL,
	"thread" text NOT NULL,
	"read_at" timestamp (3),
	"pinned_at" timestamp (3),
	"muted" boolean DEFAULT false NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"marked_unread" boolean DEFAULT false NOT NULL,
	CONSTRAINT "chat_state_pkey" PRIMARY KEY("user_id","thread")
);
--> statement-breakpoint
CREATE TABLE "message_state" (
	"user_id" text NOT NULL,
	"message_id" text NOT NULL,
	"starred_at" timestamp (3),
	"hidden" boolean DEFAULT false NOT NULL,
	CONSTRAINT "message_state_pkey" PRIMARY KEY("user_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "chat_state" ADD CONSTRAINT "chat_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_state" ADD CONSTRAINT "message_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_state" ADD CONSTRAINT "message_state_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_state_starred_idx" ON "message_state" USING btree ("user_id","starred_at");