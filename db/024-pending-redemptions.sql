CREATE TABLE figuraria_pending_redemptions (
  wallet text PRIMARY KEY REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  payload text NOT NULL,
  expires bigint NOT NULL,
  lease bigint NOT NULL DEFAULT 0,
  receipt text
);
CREATE INDEX figuraria_pending_redemptions_expires ON figuraria_pending_redemptions(expires);
