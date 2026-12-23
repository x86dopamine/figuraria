CREATE TABLE IF NOT EXISTS free_trial_moderation_strikes(
  group_jid text NOT NULL,
  participant_jid text NOT NULL,
  strikes integer NOT NULL,
  window_started bigint NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY(group_jid,participant_jid)
);
