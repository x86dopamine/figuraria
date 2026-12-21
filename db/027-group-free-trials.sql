CREATE TABLE IF NOT EXISTS group_free_codes (
  code_hash text PRIMARY KEY,
  payload text NOT NULL,
  expires bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','claimed','sent'))
);
CREATE TABLE IF NOT EXISTS group_free_uses (
  phone_hash text PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  state text NOT NULL CHECK (state IN ('claimed','sent')),
  created bigint NOT NULL
);
