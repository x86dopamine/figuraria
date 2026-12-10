CREATE TABLE plans (
  id text PRIMARY KEY, name text NOT NULL, price_cents int NOT NULL CHECK(price_cents>=0),
  quota int NOT NULL CHECK(quota>=0), animated boolean NOT NULL,
  auto_publish boolean NOT NULL, max_destinations int NOT NULL CHECK(max_destinations>=0)
);
INSERT INTO plans VALUES
  ('essencial','Essencial',990,100,false,false,0),
  ('estudio','Estúdio',2490,500,true,true,3);
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), phone text UNIQUE,
  last_inbound timestamptz, plan_id text REFERENCES plans,
  subscription_status text NOT NULL DEFAULT 'inactive', period_start timestamptz, period_end timestamptz,
  paused boolean NOT NULL DEFAULT false,
  audio_mode text NOT NULL DEFAULT 'silent' CHECK(audio_mode IN ('silent','separate','video')),
  delivery_mode text NOT NULL DEFAULT 'private' CHECK(delivery_mode IN ('private','group','both'))
);
CREATE TABLE usage_cycles (
  account_id uuid REFERENCES accounts ON DELETE CASCADE, period_start timestamptz,
  used int NOT NULL DEFAULT 0 CHECK(used>=0), PRIMARY KEY(account_id,period_start)
);
CREATE TABLE conversations (phone text PRIMARY KEY, last_inbound timestamptz NOT NULL);
CREATE TABLE inbox (
  id text PRIMARY KEY, phone text NOT NULL, sent_at timestamptz NOT NULL,
  kind text NOT NULL, body text, media_id text, mime text, completed_at timestamptz,
  attempts int NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX inbox_queue ON inbox(available_at,created_at) WHERE completed_at IS NULL;
CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text NOT NULL REFERENCES inbox ON DELETE CASCADE,
  account_id uuid REFERENCES accounts ON DELETE SET NULL, phone text NOT NULL,
  recipient text NOT NULL CHECK(recipient IN ('individual','group')), target text NOT NULL,
  slot text NOT NULL, kind text NOT NULL, content text NOT NULL,
  state text NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','sending','accepted','delivered','failed','unknown')),
  provider_id text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(source,recipient,target,slot)
);
CREATE INDEX delivery_queue ON deliveries(created_at) WHERE state='ready';
CREATE INDEX delivery_provider ON deliveries(provider_id) WHERE provider_id IS NOT NULL;
