-- Someone whose only message so far was the one that connected an app (the "Say hi" message) was never marked
-- as having written, so Settings kept asking them to say hi. The connection is when they wrote.
UPDATE "users" u SET "last_user_msg_at" = c."at"
FROM (SELECT "user_id", min("created_at") AS "at" FROM "events" WHERE "kind" = 'connection' GROUP BY "user_id") c
WHERE c."user_id" = u."id" AND u."last_user_msg_at" IS NULL;
