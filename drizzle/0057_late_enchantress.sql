CREATE TABLE "phone_contacts" (
	"user_id" text NOT NULL,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"synced_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "phone_contacts_pkey" PRIMARY KEY("user_id","phone")
);
--> statement-breakpoint
ALTER TABLE "phone_contacts" ADD CONSTRAINT "phone_contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_contacts_user_name" ON "phone_contacts" USING btree ("user_id","name","phone");--> statement-breakpoint
CREATE INDEX "phone_contacts_synced_at" ON "phone_contacts" USING btree ("synced_at");