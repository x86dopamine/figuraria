CREATE TABLE IF NOT EXISTS whatsapp_reply_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  delay_seconds integer NOT NULL CHECK (delay_seconds BETWEEN 0 AND 60)
);
