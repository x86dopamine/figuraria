CREATE TABLE sticker_transfers (
  code_hash text PRIMARY KEY,
  sticker bytea NOT NULL,
  audio bytea,
  video bytea,
  animated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  consumed_at timestamptz
);
CREATE INDEX sticker_transfer_expiry ON sticker_transfers(expires_at);
