ALTER TABLE figuraria_free_trials
  ADD COLUMN IF NOT EXISTS country_calling_code text NOT NULL DEFAULT '55';
