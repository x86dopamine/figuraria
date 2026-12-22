CREATE TABLE figuraria_referral_invites (
  code text PRIMARY KEY,
  owner_hash text NOT NULL UNIQUE,
  reward_wallet text NOT NULL UNIQUE
);

CREATE TABLE figuraria_referral_members (
  member_hash text PRIMARY KEY,
  invite_code text NOT NULL REFERENCES figuraria_referral_invites(code),
  completed_at bigint NOT NULL,
  purchased boolean NOT NULL,
  rewarded boolean NOT NULL DEFAULT false
);
CREATE INDEX figuraria_referral_pending ON figuraria_referral_members(invite_code, completed_at)
  WHERE NOT rewarded AND NOT purchased;

ALTER TABLE group_free_codes ADD COLUMN referral_code text REFERENCES figuraria_referral_invites(code);
ALTER TABLE cakto_checkout_intents ADD COLUMN referral_code text REFERENCES figuraria_referral_invites(code);
