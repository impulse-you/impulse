-- Members of app groups made or joined in the app reach their own Impulse from the start, as new ones now do
-- (src/web/chat.ts). Their Impulse still asks them before sharing anything.
UPDATE "group_members" SET "trusted" = true FROM "groups" WHERE "groups"."id" = "group_members"."group_id" AND "groups"."channel" = 'app';
