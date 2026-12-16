CREATE TABLE IF NOT EXISTS whatsapp_tiktok_free_uses (
  phone_hash text PRIMARY KEY CHECK (phone_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('pending','used')),
  reservation_id uuid UNIQUE,
  reserved_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  CHECK (
    (state='pending' AND reservation_id IS NOT NULL AND reserved_until IS NOT NULL AND used_at IS NULL)
    OR
    (state='used' AND reservation_id IS NULL AND reserved_until IS NULL AND used_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS whatsapp_tiktok_free_pending_expiry
  ON whatsapp_tiktok_free_uses(reserved_until) WHERE state='pending';
