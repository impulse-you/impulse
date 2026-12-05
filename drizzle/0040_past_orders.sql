CREATE TABLE "orders" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"item" text NOT NULL,
	"variant" text,
	"quantity" integer,
	"seller" text,
	"total" text,
	"amount" double precision,
	"currency" text,
	"ordered_at" timestamp (3) NOT NULL,
	"reference" text,
	"return_by" date,
	"cancel_by" date,
	"status" text DEFAULT 'placed' NOT NULL,
	"refund" text,
	"refund_by" date,
	"source" text NOT NULL,
	"task_id" text,
	"approval_id" text,
	"offered_at" timestamp (3),
	"chased_at" timestamp (3),
	"created_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "orders_user_id_ordered_at" ON "orders" USING btree ("user_id","ordered_at");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_approval_id" ON "orders" USING btree ("approval_id") WHERE "orders"."approval_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_user_seller_reference" ON "orders" USING btree ("user_id",lower("seller"),"reference") WHERE "orders"."reference" is not null;