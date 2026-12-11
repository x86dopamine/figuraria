ALTER TABLE figuraria_free_trials ADD COLUMN IF NOT EXISTS delivery_sticker bytea;
ALTER TABLE figuraria_free_trials ADD COLUMN IF NOT EXISTS delivery_audio bytea;
ALTER TABLE figuraria_free_trials ADD COLUMN IF NOT EXISTS delivery_duration real;

