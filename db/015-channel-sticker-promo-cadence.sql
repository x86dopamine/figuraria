CREATE TABLE IF NOT EXISTS cakto_channel_sticker_counter (
  singleton integer PRIMARY KEY CHECK (singleton = 1),
  total bigint NOT NULL DEFAULT 0
);

INSERT INTO cakto_channel_sticker_counter(singleton,total)
VALUES (1,0)
ON CONFLICT(singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS cakto_channel_sticker_events (
  event_id text PRIMARY KEY,
  ordinal bigint NOT NULL UNIQUE,
  created bigint NOT NULL
);
