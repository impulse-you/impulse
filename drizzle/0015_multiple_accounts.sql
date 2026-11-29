DROP INDEX "connectors_user_id_provider_key";--> statement-breakpoint
UPDATE "connectors" SET "account" = lower(coalesce("account", ''));--> statement-breakpoint
ALTER TABLE "connectors" ALTER COLUMN "account" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "connectors" ALTER COLUMN "account" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "connectors_user_provider_account_key" ON "connectors" USING btree ("user_id","provider","account");