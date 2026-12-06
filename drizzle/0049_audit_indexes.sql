CREATE INDEX CONCURRENTLY "connect_links_user_id" ON "connect_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "group_members_user_id" ON "group_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "limits_reset_at" ON "limits" USING btree ("reset_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "messages_user_notice" ON "messages" USING btree ("user_id","created_at") WHERE meta->>'notice' IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY "passkey_challenges_expires_at" ON "passkey_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "secure_links_user_id" ON "secure_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "secure_links_expires_at" ON "secure_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX CONCURRENTLY "sessions_expires_at" ON "sessions" USING btree ("expires_at");