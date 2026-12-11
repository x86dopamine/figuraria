ALTER TABLE cakto_channel_posts
  ADD COLUMN IF NOT EXISTS audio bytea,
  ADD COLUMN IF NOT EXISTS audio_duration integer;
