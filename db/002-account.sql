ALTER TABLE accounts ADD COLUMN IF NOT EXISTS stripe_customer text UNIQUE;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS checkout_attempt uuid;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS checkout_plan text REFERENCES plans(id);
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS checkout_session text;

CREATE TABLE IF NOT EXISTS login_challenges (
  browser_hash text PRIMARY KEY,
  command_hash text NOT NULL UNIQUE,
  phone text NOT NULL,
  response_hash text,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX IF NOT EXISTS login_challenge_expiry ON login_challenges(expires_at);

CREATE TABLE IF NOT EXISTS web_sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX IF NOT EXISTS web_session_expiry ON web_sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_limits (
  key_hash text PRIMARY KEY,
  starts integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS login_limit_expiry ON login_limits(expires_at);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id text PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);
