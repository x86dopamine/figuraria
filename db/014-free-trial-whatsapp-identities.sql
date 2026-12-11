ALTER TABLE figuraria_free_trial_challenges
  ADD COLUMN IF NOT EXISTS recipient_jid_hashes text[] NOT NULL DEFAULT '{}';

ALTER TABLE figuraria_free_trials
  ADD COLUMN IF NOT EXISTS recipient_jid_hashes text[] NOT NULL DEFAULT '{}';
