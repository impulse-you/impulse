-- Links Impulse sent whose card failed only because the page's tags sat past the first 200 KB (Google Meet's do)
-- were saved as "none" and never tried again. Their card is asked for afresh the next time the message is shown
-- (issue #242). Only Impulse's own messages: a card someone dismissed while typing their own message stays dismissed.
UPDATE "messages" SET "meta" = "meta" - 'preview' WHERE "direction" = 'out' AND "meta"->>'preview' = 'none';
