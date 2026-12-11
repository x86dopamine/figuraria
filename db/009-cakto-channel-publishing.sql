CREATE TABLE cakto_channel_posts (
  id text PRIMARY KEY,
  wallet text NOT NULL REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  generation_receipt text NOT NULL UNIQUE,
  sticker bytea,
  status text NOT NULL CHECK (status IN ('queued','attempted','published','uncertain','interrupted')),
  message_id text,
  created bigint NOT NULL,
  updated bigint NOT NULL,
  error text
);
CREATE INDEX cakto_channel_posts_ready ON cakto_channel_posts(status,created);

