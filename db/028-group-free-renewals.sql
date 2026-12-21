CREATE TABLE IF NOT EXISTS group_free_renewals (
  phone_hash text PRIMARY KEY,
  granted_at bigint NOT NULL,
  claimed_code_hash text
);
