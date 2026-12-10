-- Migration 104: optional "auto-join every project" setting for service accounts.
--
-- A service account only sees projects it is a member of. A row here opts one service account in
-- to future durable projects at `role`. Existing projects are reconciled only by an explicit
-- application-level backfill request. No row (the default) leaves access fully explicit, as before.
--
-- The role set deliberately excludes the legacy 'owner' role, which service accounts may never hold
-- (see migration 081). Rows are removed with the account.
CREATE TABLE IF NOT EXISTS service_account_auto_join (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'contributor', 'maintainer')),
  created_at INTEGER NOT NULL
);

-- A foreign key proves only that a user exists. These triggers make the stronger domain
-- relationship (the policy may target only a service identity) authoritative in SQLite as well as
-- in the Go mutation. The UPDATE trigger protects hand-written migrations that re-parent a row.
CREATE TRIGGER IF NOT EXISTS trg_service_account_auto_join_require_service_insert
BEFORE INSERT ON service_account_auto_join
WHEN NOT EXISTS (
  SELECT 1 FROM users WHERE id = NEW.user_id AND is_service <> 0
)
BEGIN
  SELECT RAISE(ABORT, 'service identity: auto-join requires a service account');
END;

CREATE TRIGGER IF NOT EXISTS trg_service_account_auto_join_require_service_update
BEFORE UPDATE OF user_id ON service_account_auto_join
WHEN NOT EXISTS (
  SELECT 1 FROM users WHERE id = NEW.user_id AND is_service <> 0
)
BEGIN
  SELECT RAISE(ABORT, 'service identity: auto-join requires a service account');
END;
