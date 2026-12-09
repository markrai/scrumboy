-- Migration 105: nondestructively repair service-account auto-join eligibility enforcement.
--
-- Migration 104 was refined during development after some local databases could have recorded it.
-- Applied migrations are intentionally immutable at runtime, so this forward migration reasserts
-- the two triggers without deleting policy rows or requiring migration-history edits.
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
