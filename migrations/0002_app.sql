-- App tables. No mission data or photos are stored server-side.

-- The user's tzivoshashem.com password, AES-256-GCM encrypted (worker/src/crypto.ts).
-- The site username is always the account's verified email, so it is not stored here.
CREATE TABLE th_credential (
  user_id     TEXT    NOT NULL PRIMARY KEY REFERENCES "user" ("id") ON DELETE CASCADE,
  ciphertext  TEXT    NOT NULL, -- base64 (ciphertext || 16-byte tag)
  iv          TEXT    NOT NULL, -- base64, 12 random bytes per encryption
  key_version INTEGER NOT NULL, -- which CREDENTIALS_KEY_V<n> secret sealed it
  created_at  INTEGER NOT NULL, -- ms since epoch
  updated_at  INTEGER NOT NULL  -- ms since epoch; changes when the password is re-entered
);
CREATE INDEX th_credential_key_version_idx ON th_credential (key_version);

-- AI calls per scope ('user:<id>' or 'global') per UTC day (yyyy-mm-dd).
CREATE TABLE ai_usage (
  scope TEXT    NOT NULL,
  day   TEXT    NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (scope, day)
);

-- Fixed-window rate-limit counters ('<bucket>:<user id | email | ip>').
CREATE TABLE app_rate_limit (
  key          TEXT    NOT NULL PRIMARY KEY,
  window_start INTEGER NOT NULL, -- unix seconds
  count        INTEGER NOT NULL
);
