ALTER TABLE "group_members" ADD COLUMN "declined" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "picture" text;--> statement-breakpoint
-- As Instinct does, a member's Impulse asks them once before it connects to a group, so app-group members are no
-- longer trusted silently (undoes 0027). The first time the group needs them, their Impulse asks (src/groups/groups.ts).
UPDATE "group_members" SET "trusted" = false FROM "groups" WHERE "groups"."id" = "group_members"."group_id" AND "groups"."channel" = 'app';
