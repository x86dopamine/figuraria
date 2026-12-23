CREATE TABLE IF NOT EXISTS figuraria_sticker_catalog (
  code text PRIMARY KEY CHECK (code ~ '^FIG-[A-F0-9]{6}$'),
  sticker bytea NOT NULL,
  audio bytea NOT NULL,
  duration integer NOT NULL CHECK (duration BETWEEN 1 AND 20),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS figuraria_sticker_catalog_created_idx
  ON figuraria_sticker_catalog (created_at DESC);
