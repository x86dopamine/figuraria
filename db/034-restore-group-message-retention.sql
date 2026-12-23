-- Restore queued group-message expirations to the 30-minute policy.
-- Migration 033 shortened all existing expirations by 25 minutes.
-- Add that interval back so pending rows return to 30 minutes after their original send time.
UPDATE group_message_expirations
SET expires_at=expires_at+1500000;
