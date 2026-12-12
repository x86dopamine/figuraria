ALTER TABLE cakto_purchases ADD COLUMN IF NOT EXISTS phone_hash text;
CREATE INDEX IF NOT EXISTS cakto_purchases_phone_hash_state
  ON cakto_purchases(phone_hash, state) WHERE phone_hash IS NOT NULL;

CREATE TABLE figuraria_whatsapp_command_phones (
  phone text PRIMARY KEY CHECK (phone ~ '^[1-9][0-9]{7,14}$'),
  created_at bigint NOT NULL
);

INSERT INTO figuraria_whatsapp_command_phones(phone, created_at)
VALUES ('5584921769767', (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
ON CONFLICT (phone) DO NOTHING;
