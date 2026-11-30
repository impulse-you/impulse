-- Trusted contacts who connected before this had no access to each other until one of them answered a
-- question about it. From now on a connection starts with the trusted access (see TRUSTED_ACCESS in
-- src/people/people.ts); this gives the same to connections already made, where none was ever set.
UPDATE "connections"
SET "grant_text" = 'Calendar free and busy times, trip plans and bookings, and shopping lists, so the two assistants can coordinate. Not payment details, passwords, identity documents, health matters, or what their messages and mail say.',
    "grant" = '{"categories":["calendar","travel","shopping_lists"]}'::jsonb
WHERE "status" = 'active' AND "grant_text" IS NULL AND "to_user_id" IS NOT NULL;
