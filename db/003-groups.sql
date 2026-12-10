-- Only operators insert grants. Web requests can change the link and test state.
CREATE TABLE group_destinations (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  business_phone_id text NOT NULL,
  group_id text NOT NULL,
  name text NOT NULL,
  linked_at timestamptz,
  paused boolean NOT NULL DEFAULT true,
  last_inbound_at timestamptz,
  test_status text NOT NULL DEFAULT 'untested' CHECK (test_status IN ('untested','pending','passed','failed')),
  test_wamid text UNIQUE,
  test_requested_at timestamptz,
  PRIMARY KEY (account_id, business_phone_id, group_id),
  CHECK (paused OR (linked_at IS NOT NULL AND test_status = 'passed'))
);
CREATE INDEX group_events_by_destination ON group_destinations(business_phone_id, group_id);
