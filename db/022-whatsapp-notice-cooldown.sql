CREATE TABLE IF NOT EXISTS whatsapp_notice_cooldowns (
  notice_key text PRIMARY KEY,
  sent_at bigint NOT NULL
);
