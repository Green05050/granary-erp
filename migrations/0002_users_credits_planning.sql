-- Version 2: user accounts and roles, an activity log, credit notes and returns, and stock planning.

-- People who can sign in. `role` decides what they may change; everyone signed in can read.
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('owner','manager','sales','purchasing','warehouse','accounts','viewer')),
  password_hash TEXT,                          -- PBKDF2; NULL for demo users, who sign in from the demo buttons
  is_demo       INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until  TEXT,
  created_at    TEXT NOT NULL
);

-- Only a hash of the session token is stored, so a copy of the database cannot be used to sign in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- The audit trail: who did what, and when.
CREATE TABLE activity (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  user_id   TEXT,
  user_name TEXT NOT NULL,
  user_role TEXT NOT NULL DEFAULT '',
  action    TEXT NOT NULL,
  ref       TEXT NOT NULL DEFAULT '',
  link      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX activity_at ON activity(at);

-- Credit notes live beside invoices. `kind` still says which side (invoice = sales, bill = purchasing)
-- and `is_credit` says the document reverses one. `credited` on the original is how much of it
-- has been cancelled by credits, so what is owed = total - paid - credited.
ALTER TABLE invoices ADD COLUMN is_credit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN credited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN credit_of TEXT REFERENCES invoices(id);
ALTER TABLE invoices ADD COLUMN reason TEXT NOT NULL DEFAULT '';
ALTER TABLE invoice_lines ADD COLUMN qty_credited REAL NOT NULL DEFAULT 0;   -- on the original line
ALTER TABLE invoice_lines ADD COLUMN restocked INTEGER NOT NULL DEFAULT 0;   -- on the credit line: goods came back / went back

-- How long a supplier (or production) takes, used to plan reorder points.
ALTER TABLE products ADD COLUMN lead_time_days INTEGER NOT NULL DEFAULT 7;
