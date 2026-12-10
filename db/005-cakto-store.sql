CREATE TABLE cakto_wallets (
  id text PRIMARY KEY,
  created bigint NOT NULL
);

CREATE TABLE cakto_checkout_intents (
  callback text PRIMARY KEY,
  wallet text NOT NULL REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  plan text NOT NULL,
  created bigint NOT NULL
);
CREATE INDEX cakto_checkout_intents_wallet ON cakto_checkout_intents(wallet);
CREATE INDEX cakto_checkout_intents_created ON cakto_checkout_intents(created);

CREATE TABLE cakto_purchases (
  id text PRIMARY KEY,
  wallet text REFERENCES cakto_wallets(id) ON DELETE SET NULL,
  plan text,
  state text NOT NULL CHECK (state IN ('paid','revoked')),
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0)
);
CREATE INDEX cakto_purchases_wallet_state ON cakto_purchases(wallet,state);

CREATE TABLE cakto_conversions (
  id text PRIMARY KEY,
  wallet text NOT NULL REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  purchase_id text NOT NULL REFERENCES cakto_purchases(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('reserved','completed','released')),
  created bigint NOT NULL
);
CREATE INDEX cakto_conversions_wallet ON cakto_conversions(wallet);
CREATE INDEX cakto_conversions_purchase_state_created ON cakto_conversions(purchase_id,state,created);

CREATE TABLE cakto_receipts (
  id text PRIMARY KEY,
  wallet text NOT NULL REFERENCES cakto_wallets(id) ON DELETE CASCADE,
  digest text NOT NULL,
  created bigint NOT NULL
);
CREATE INDEX cakto_receipts_wallet ON cakto_receipts(wallet);
CREATE INDEX cakto_receipts_created ON cakto_receipts(created);
