CREATE TABLE IF NOT EXISTS ks_state (
  id int PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz DEFAULT now()
);
