ALTER TABLE cakto_channel_posts
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'wallet',
  ADD COLUMN IF NOT EXISTS text_content text;
