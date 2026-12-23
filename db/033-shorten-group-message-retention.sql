-- Messages already queued with the previous 30-minute retention should follow
-- the new five-minute window after deployment as well.
UPDATE group_message_expirations
SET expires_at=expires_at-1500000;
