package migrate

import (
	"context"
	"strings"
	"testing"
)

const attachmentExtensionMigration = "102_expand_attachment_extension.sql"

func TestMigration102PreservesAttachmentsAndExpandsExtensionMetadata(t *testing.T) {
	ctx := context.Background()
	sqlDB := openRawTestDB(t)
	applyMigrationsBefore(t, sqlDB, attachmentExtensionMigration)
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO projects(id, name, created_at, updated_at) VALUES (1, 'Project', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO project_attachments(
uuid, project_id, uploader_public_id, uploader_name, filename, detected_media_type,
file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES ('11111111-1111-4111-8111-111111111111', 1, '', 'Uploader', 'archive.tar.gz',
'application/octet-stream', 'gz', 'opaque-v1', 1, ?, 1, 1)`, strings.Repeat("a", 64)); err != nil {
		t.Fatal(err)
	}
	longExtension := strings.Repeat("x", 40)
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO project_attachments(
uuid, project_id, uploader_public_id, uploader_name, filename, detected_media_type,
file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES ('22222222-2222-4222-8222-222222222222', 1, '', 'Uploader', ?,
'application/octet-stream', ?, 'opaque-v1', 1, ?, 2, 2)`, "archive."+longExtension, longExtension, strings.Repeat("b", 64)); err == nil {
		t.Fatal("migration 101 accepted extension metadata longer than 32 bytes")
	}
	if err := applyOne(ctx, sqlDB, attachmentExtensionMigration); err != nil {
		t.Fatal(err)
	}
	var filename, extension string
	if err := sqlDB.QueryRowContext(ctx, `SELECT filename, file_extension FROM project_attachments WHERE id = 1`).Scan(&filename, &extension); err != nil {
		t.Fatal(err)
	}
	if filename != "archive.tar.gz" || extension != "gz" {
		t.Fatalf("attachment changed to %q %q", filename, extension)
	}
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO project_attachments(
uuid, project_id, uploader_public_id, uploader_name, filename, detected_media_type,
file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES ('22222222-2222-4222-8222-222222222222', 1, '', 'Uploader', ?,
'application/octet-stream', ?, 'opaque-v1', 1, ?, 2, 2)`, "archive."+longExtension, longExtension, strings.Repeat("b", 64)); err != nil {
		t.Fatalf("migration 102 rejected long extension metadata: %v", err)
	}
	for _, name := range []string{"idx_project_attachments_project_newest", "idx_project_attachments_uploader", "trg_project_attachments_immutable"} {
		var count int
		if err := sqlDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE name = ?`, name).Scan(&count); err != nil || count != 1 {
			t.Fatalf("schema object %s: count=%d err=%v", name, count, err)
		}
	}
}
