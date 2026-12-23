CREATE TABLE IF NOT EXISTS group_message_expirations(
  chat_jid text NOT NULL,
  message_id text NOT NULL,
  message_key jsonb NOT NULL,
  expires_at bigint NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  lease_until bigint NOT NULL DEFAULT 0,
  retry_at bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(chat_jid,message_id)
);
CREATE INDEX IF NOT EXISTS group_message_expirations_due_idx
  ON group_message_expirations(expires_at,retry_at,lease_until);
