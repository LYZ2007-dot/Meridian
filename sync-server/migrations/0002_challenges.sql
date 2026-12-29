CREATE TABLE email_codes (
  id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','reset','verify')),
  invite_id TEXT REFERENCES invites(id), user_id TEXT REFERENCES users(id),
  auth_version INTEGER, salt TEXT NOT NULL, code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  status TEXT NOT NULL CHECK(status IN ('pending','sent','failed','spent')),
  consumed_at INTEGER, UNIQUE(email,purpose),
  CHECK((purpose='register' AND invite_id IS NOT NULL AND user_id IS NULL
         AND auth_version IS NULL) OR (purpose<>'register' AND invite_id IS NULL
         AND user_id IS NOT NULL AND auth_version IS NOT NULL))
);
CREATE INDEX codes_expiry ON email_codes(expires_at);
CREATE TABLE auth_rate_limits (
  bucket TEXT PRIMARY KEY NOT NULL, count INTEGER NOT NULL CHECK(count>=1),
  reset_at INTEGER NOT NULL
);
CREATE INDEX rate_expiry ON auth_rate_limits(reset_at);
CREATE TABLE mail_reservations (
  id TEXT PRIMARY KEY NOT NULL, purpose TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX mail_time ON mail_reservations(created_at);
