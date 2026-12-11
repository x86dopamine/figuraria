ALTER TABLE cakto_test_entitlements
  DROP CONSTRAINT IF EXISTS cakto_test_entitlements_plan_check;
ALTER TABLE cakto_test_entitlements
  ADD CONSTRAINT cakto_test_entitlements_plan_check
  CHECK (plan IN ('pack_10','pack_15','vip_lifetime'));

CREATE TABLE figuraria_free_trial_limits (
  key_hash text PRIMARY KEY,
  window_start bigint NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0)
);

CREATE TABLE figuraria_free_trial_challenges (
  phone_hash text PRIMARY KEY,
  code_hash text NOT NULL,
  ip_hash text NOT NULL,
  created bigint NOT NULL,
  expires_at bigint NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);
CREATE INDEX figuraria_free_trial_challenges_expiry ON figuraria_free_trial_challenges(expires_at);

CREATE TABLE figuraria_free_trials (
  phone_hash text PRIMARY KEY,
  session_hash text NOT NULL UNIQUE,
  state text NOT NULL CHECK (state IN ('available','reserved','pending','spent')),
  reservation_id text UNIQUE,
  reservation_expires bigint,
  delivery_code_hash text UNIQUE,
  delivery_expires bigint,
  created bigint NOT NULL,
  used_at bigint,
  CHECK ((state='available' AND reservation_id IS NULL AND delivery_code_hash IS NULL)
    OR (state='reserved' AND reservation_id IS NOT NULL AND delivery_code_hash IS NULL)
    OR (state='pending' AND reservation_id IS NOT NULL AND delivery_code_hash IS NOT NULL)
    OR (state='spent' AND reservation_id IS NOT NULL AND delivery_code_hash IS NOT NULL AND used_at IS NOT NULL))
);
CREATE INDEX figuraria_free_trials_reservation ON figuraria_free_trials(reservation_id,state);

CREATE TABLE figuraria_free_trial_receipts (
  id text PRIMARY KEY,
  phone_hash text NOT NULL REFERENCES figuraria_free_trials(phone_hash) ON DELETE CASCADE,
  reservation_id text NOT NULL UNIQUE,
  digest text NOT NULL,
  created bigint NOT NULL,
  expires_at bigint NOT NULL,
  used_at bigint
);
CREATE INDEX figuraria_free_trial_receipts_expiry ON figuraria_free_trial_receipts(expires_at);
