CREATE TABLE "feature_access" (
	"user_id" text NOT NULL,
	"feature" text NOT NULL,
	"status" text DEFAULT 'waitlisted' NOT NULL,
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "feature_access_user_id_feature_pk" PRIMARY KEY("user_id","feature")
);
--> statement-breakpoint
ALTER TABLE "feature_access" ADD CONSTRAINT "feature_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;