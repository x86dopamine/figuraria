CREATE TABLE IF NOT EXISTS local_whatsapp_auth (
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  auth_key text NOT NULL CHECK (length(auth_key) BETWEEN 1 AND 512),
  iv bytea NOT NULL CHECK (octet_length(iv)=12),
  tag bytea NOT NULL CHECK (octet_length(tag)=16),
  ciphertext bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind,auth_key)
);
