CREATE TABLE IF NOT EXISTS whatsapp_first_contact_welcomes (
  phone_hash text PRIMARY KEY CHECK (phone_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('pending','sent')),
  reservation_id uuid UNIQUE,
  reserved_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CHECK (
    (state='pending' AND reservation_id IS NOT NULL AND reserved_until IS NOT NULL AND sent_at IS NULL)
    OR
    (state='sent' AND reservation_id IS NULL AND reserved_until IS NULL AND sent_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS whatsapp_first_contact_welcomes_pending_expiry
  ON whatsapp_first_contact_welcomes(reserved_until) WHERE state='pending';
