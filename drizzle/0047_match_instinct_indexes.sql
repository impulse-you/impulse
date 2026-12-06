CREATE INDEX CONCURRENTLY "connectors_google_account" ON "connectors" USING btree ("account") WHERE provider = 'google';--> statement-breakpoint
CREATE INDEX CONCURRENTLY "sessions_user_id" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "users_next_day" ON "users" USING btree ("next_day_at") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX CONCURRENTLY "users_profile_due" ON "users" USING btree ("profile_due_at") WHERE profile_due_at IS NOT NULL AND status = 'active';