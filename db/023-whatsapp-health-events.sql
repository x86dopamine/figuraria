CREATE TABLE IF NOT EXISTS whatsapp_health_events (
  event_key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('connected','disconnected','connection_refused','send_failed','delivery_failed','delivered')),
  occurred_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS whatsapp_health_events_time ON whatsapp_health_events(occurred_at);
