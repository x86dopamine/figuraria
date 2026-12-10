ALTER TABLE cakto_checkout_intents ADD COLUMN IF NOT EXISTS wallet_code_enc text;

CREATE TABLE cakto_lifetime_grants (
  wallet text PRIMARY KEY REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  created bigint NOT NULL
);

CREATE TABLE cakto_test_entitlements (
  wallet text PRIMARY KEY REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('pack_15','vip_lifetime')),
  expires_at bigint NOT NULL,
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0)
);
CREATE INDEX cakto_test_entitlements_expiry ON cakto_test_entitlements(expires_at);

CREATE TABLE cakto_test_conversions (
  id text PRIMARY KEY,
  wallet text NOT NULL REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('reserved','completed','released')),
  created bigint NOT NULL
);
CREATE INDEX cakto_test_conversions_wallet ON cakto_test_conversions(wallet,state,created);

CREATE TABLE cakto_grant_conversions (
  id text PRIMARY KEY,
  wallet text NOT NULL REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('reserved','completed','released')),
  created bigint NOT NULL
);
CREATE INDEX cakto_grant_conversions_wallet ON cakto_grant_conversions(wallet,state);

CREATE TABLE cakto_delivery_outbox (
  id text PRIMARY KEY,
  order_id text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp','email')),
  encrypted_payload text,
  status text NOT NULL CHECK (status IN ('pending','processing','sent','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at bigint NOT NULL,
  locked_until bigint,
  last_error text,
  created bigint NOT NULL,
  UNIQUE(order_id,channel)
);
CREATE INDEX cakto_delivery_outbox_ready ON cakto_delivery_outbox(status,available_at,locked_until);
