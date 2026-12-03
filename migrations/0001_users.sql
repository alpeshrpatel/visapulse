-- Registered users from sign-in (Google, Facebook, LinkedIn). One row per provider account.
-- Count unique users with: SELECT COUNT(*) FROM users;
CREATE TABLE IF NOT EXISTS users (
  provider       TEXT NOT NULL,
  provider_id    TEXT NOT NULL,
  email          TEXT,
  name           TEXT,
  picture        TEXT,
  created_at     TEXT NOT NULL,
  last_login_at  TEXT NOT NULL,
  PRIMARY KEY (provider, provider_id)
);
