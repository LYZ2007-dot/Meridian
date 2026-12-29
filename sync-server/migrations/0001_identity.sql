CREATE TABLE invites (
  id TEXT PRIMARY KEY NOT NULL, code_hash TEXT NOT NULL UNIQUE,
  max_uses INTEGER NOT NULL CHECK(max_uses BETWEEN 1 AND 100),
  used INTEGER NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND max_uses),
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  revoked_at INTEGER, note TEXT NOT NULL DEFAULT '',
  bootstrap INTEGER NOT NULL DEFAULT 0 CHECK(bootstrap IN (0,1)),
  bound_email TEXT,
  CHECK(expires_at>created_at),
  CHECK((bootstrap=0 AND bound_email IS NULL) OR
        (bootstrap=1 AND max_uses=1 AND bound_email IS NOT NULL))
);
CREATE UNIQUE INDEX one_bootstrap ON invites(bootstrap)
  WHERE bootstrap=1 AND revoked_at IS NULL;
CREATE INDEX invites_expiry ON invites(expires_at);
CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL, username TEXT NOT NULL,
  username_key TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE,
  email_verified_at INTEGER, space_id TEXT NOT NULL UNIQUE,
  invite_id TEXT NOT NULL REFERENCES invites(id),
  password_hash TEXT NOT NULL, password_salt TEXT NOT NULL,
  kdf_version INTEGER NOT NULL DEFAULT 1 CHECK(kdf_version=1),
  iterations INTEGER NOT NULL DEFAULT 100000 CHECK(iterations=100000),
  recovery_hash TEXT NOT NULL UNIQUE,
  auth_version INTEGER NOT NULL DEFAULT 1 CHECK(auth_version>0),
  disabled_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK(space_id='personal-plan' OR space_id=('user:'||id)),
  CHECK(email=lower(email) AND username_key=lower(username))
);
CREATE INDEX users_invite ON users(invite_id);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id), auth_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER,
  CHECK(expires_at>created_at)
);
CREATE INDEX sessions_user ON sessions(user_id,auth_version,expires_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE tx_guard (ok INTEGER NOT NULL CHECK(ok=1));
