-- Migration 104: optional "auto-join every project" setting for service accounts.
--
-- A service account only sees projects it is a member of. A row here opts one service account in:
-- it is added with `role` to every durable project when the row is written, and to each new durable
-- project at creation. No row (the default) leaves access fully explicit, as before.
--
-- The role set deliberately excludes the legacy 'owner' role, which service accounts may never hold
-- (see migration 081). Rows are removed with the account.
CREATE TABLE IF NOT EXISTS service_account_auto_join (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'contributor', 'maintainer')),
  created_at INTEGER NOT NULL
);
