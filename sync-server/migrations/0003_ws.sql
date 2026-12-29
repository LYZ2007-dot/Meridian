CREATE TABLE ws_tickets (
  ticket_hash TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  CHECK(expires_at>created_at)
);
CREATE INDEX ws_expiry ON ws_tickets(expires_at);
CREATE INDEX ws_session ON ws_tickets(session_id);