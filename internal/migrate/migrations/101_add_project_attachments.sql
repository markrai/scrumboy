-- Migration 101: project-owned file attachments
--
-- Attachments are independent project resources. They deliberately have no story foreign key:
-- every story in a project sees the same repository and removing a story or a Markdown link does
-- not affect attachment retention. Files live at DATA_DIR/attachments/{uuid[0:2]}/{uuid}; the
-- physical filename is extensionless and the server-generated UUID is never reused.
--
-- Admission policy is intentionally not encoded as a schema allowlist. detected_media_type,
-- file_extension and validation_profile record what was accepted, while allowing a future policy
-- to accept opaque binary files without making existing rows unreadable when policy changes.

CREATE TABLE IF NOT EXISTS project_attachments (
  id                    INTEGER PRIMARY KEY,
  uuid                  TEXT NOT NULL UNIQUE CHECK (
                          typeof(uuid) = 'text'
                          AND length(uuid) = 36
                          AND uuid GLOB '????????-????-4???-[89ab]???-????????????'
                          AND uuid NOT GLOB '*[^0-9a-f-]*'
                          AND length(replace(uuid, '-', '')) = 32
                        ),
  project_id            INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  uploader_user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  uploader_public_id    TEXT NOT NULL CHECK (length(uploader_public_id) <= 64),
  uploader_name         TEXT NOT NULL CHECK (length(uploader_name) <= 255),
  filename              TEXT NOT NULL CHECK (length(CAST(filename AS BLOB)) BETWEEN 1 AND 255),
  detected_media_type   TEXT NOT NULL CHECK (length(detected_media_type) BETWEEN 1 AND 127),
  file_extension        TEXT NOT NULL CHECK (length(file_extension) <= 32),
  validation_profile    TEXT NOT NULL CHECK (length(validation_profile) BETWEEN 1 AND 64),
  size_bytes            INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256                TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_project_attachments_project_newest
  ON project_attachments(project_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_project_attachments_uploader
  ON project_attachments(uploader_user_id, id)
  WHERE uploader_user_id IS NOT NULL;

-- Blob identity, ownership, accepted bytes, classification, and historical attribution are
-- immutable. Rename changes only filename and updated_at. uploader_user_id is excluded so the
-- declared ON DELETE SET NULL action can preserve the historical snapshots.
CREATE TRIGGER IF NOT EXISTS trg_project_attachments_immutable
BEFORE UPDATE OF uuid, project_id, uploader_public_id, uploader_name,
                 detected_media_type, file_extension, validation_profile,
                 size_bytes, sha256, created_at ON project_attachments
WHEN NEW.uuid IS NOT OLD.uuid
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.uploader_public_id IS NOT OLD.uploader_public_id
  OR NEW.uploader_name IS NOT OLD.uploader_name
  OR NEW.detected_media_type IS NOT OLD.detected_media_type
  OR NEW.file_extension IS NOT OLD.file_extension
  OR NEW.validation_profile IS NOT OLD.validation_profile
  OR NEW.size_bytes IS NOT OLD.size_bytes
  OR NEW.sha256 IS NOT OLD.sha256
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'project_attachments identity is immutable');
END;
