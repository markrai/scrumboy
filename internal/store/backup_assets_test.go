package store

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"scrumboy/internal/version"
)

// archiveDataFor exports the owned project and converts it into an archive manifest whose single
// image is staged under a fresh uuid.
func archiveDataFor(t *testing.T, st *Store, ctxProject func() (*ExportData, error), archiveID string) (*ExportData, *ImportAssetPlan, string) {
	t.Helper()
	data, err := ctxProject()
	if err != nil {
		t.Fatal(err)
	}
	data.Version = "1.3"
	staged := newTestAssetUUID(t)
	sha := randomSHA256Hex(t)
	data.Projects[0].Assets = []AssetExport{{ID: archiveID, MimeType: "image/png", SizeBytes: 5, Width: 1, Height: 1, SHA256: sha}}
	plan := &ImportAssetPlan{ByProject: map[int][]ImportStagedAsset{0: {{ArchiveID: archiveID, NewUUID: staged, MimeType: "image/png", SHA256: sha, SizeBytes: 5, Width: 1, Height: 1}}}}
	return data, plan, staged
}

func TestImportWithHistoricalAttachmentClassificationMintsIdentityPreservesMetadataAndRemapsLinks(t *testing.T) {
	st, sqlDB, ctx, p := setupAssetOwnedProject(t)
	archiveID := newTestAssetUUID(t)
	body := "[spec](/attachments/" + archiveID + ")\n\n[external](https://old.example/attachments/" + archiveID + ")"
	if _, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "Linked", Body: body, ColumnKey: DefaultColumnBacklog}, ModeFull); err != nil {
		t.Fatal(err)
	}
	data, err := st.ExportAllProjects(ctx, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	data.Version = version.ArchiveExportFormatVersion
	data.Scope = "project"
	created := time.Now().UTC().Truncate(time.Millisecond).Add(-time.Hour)
	archived := AttachmentExport{ID: archiveID, Filename: "requirements.txt", DetectedMediaType: "application/pdf",
		FileExtension: "pdf", ValidationProfile: "pdf-qualified-v1", SizeBytes: 7, SHA256: randomSHA256Hex(t),
		UploaderPublicID: "deleted-public-id", UploaderName: "Deleted User", CreatedAt: created, UpdatedAt: created}
	data.Projects[0].Attachments = []AttachmentExport{archived}
	fresh := newTestAssetUUID(t)
	plan := &ImportAssetPlan{ByProject: map[int][]ImportStagedAsset{}, AttachmentsByProject: map[int][]ImportStagedAttachment{0: {{
		ArchiveID: archiveID, NewUUID: fresh, Filename: archived.Filename,
		DetectedMediaType: archived.DetectedMediaType, FileExtension: archived.FileExtension,
		ValidationProfile: archived.ValidationProfile, SHA256: archived.SHA256, SizeBytes: archived.SizeBytes,
		UploaderPublicID: archived.UploaderPublicID, UploaderName: archived.UploaderName,
		CreatedAt: archived.CreatedAt, UpdatedAt: archived.UpdatedAt,
	}}}}
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", plan); err != nil {
		t.Fatal(err)
	}
	if _, ok := plan.UsedNewAttachmentUUIDs[fresh]; !ok {
		t.Fatal("fresh attachment was not committed")
	}
	var gotUUID, publicID, uploaderName string
	var uploaderID *int64
	if err := sqlDB.QueryRow(`SELECT uuid, uploader_user_id, uploader_public_id, uploader_name
FROM project_attachments WHERE uuid = ?`, fresh).Scan(&gotUUID, &uploaderID, &publicID, &uploaderName); err != nil {
		t.Fatal(err)
	}
	if gotUUID != fresh || uploaderID != nil || publicID != archived.UploaderPublicID || uploaderName != archived.UploaderName {
		t.Fatalf("restored attribution = %q %v %q %q", gotUUID, uploaderID, publicID, uploaderName)
	}
	var gotBody string
	if err := sqlDB.QueryRow(`SELECT body FROM todos WHERE title = 'Linked' AND body LIKE ?`, "%"+fresh+"%").Scan(&gotBody); err != nil {
		t.Fatal(err)
	}
	want := "[spec](/attachments/" + fresh + ")\n\n[external](https://old.example/attachments/" + archiveID + ")"
	if gotBody != want {
		t.Fatalf("body = %q want %q", gotBody, want)
	}
}

func TestImportWithAttachmentsReplaceReportsOldBlobOnlyAfterCommit(t *testing.T) {
	st, _, ctx, p := setupAssetOwnedProject(t)
	oldID := newTestAssetUUID(t)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "Linked", Body: "[file](/attachments/" + oldID + ")", ColumnKey: DefaultColumnBacklog}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	old, err := st.CreateProjectAttachment(ctx, CreateProjectAttachmentInput{
		UUID: oldID, ProjectID: p.ID, TodoLocalID: todo.LocalID, Filename: "notes.txt",
		DetectedMediaType: "text/plain", FileExtension: "txt", ValidationProfile: "utf8-text-v1",
		SizeBytes: 5, SHA256: randomSHA256Hex(t),
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := st.ExportAllProjects(ctx, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	data.Version, data.Scope = version.ArchiveExportFormatVersion, "project"
	fresh := newTestAssetUUID(t)
	a := data.Projects[0].Attachments[0]
	plan := &ImportAssetPlan{ByProject: map[int][]ImportStagedAsset{}, AttachmentsByProject: map[int][]ImportStagedAttachment{0: {{
		ArchiveID: a.ID, NewUUID: fresh, Filename: a.Filename, DetectedMediaType: a.DetectedMediaType,
		FileExtension: a.FileExtension, ValidationProfile: a.ValidationProfile, SHA256: a.SHA256,
		SizeBytes: a.SizeBytes, UploaderPublicID: a.UploaderPublicID, UploaderName: a.UploaderName,
		CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt,
	}}}}
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", plan); err != nil {
		t.Fatal(err)
	}
	if len(plan.RemovedAttachments) != 1 || plan.RemovedAttachments[0].UUID != old.UUID {
		t.Fatalf("removed attachments = %+v", plan.RemovedAttachments)
	}
	if _, ok := plan.UsedNewAttachmentUUIDs[fresh]; !ok {
		t.Fatal("replacement attachment not committed")
	}
}

func TestProjectScopedReplaceDoesNotDeleteOtherProjects(t *testing.T) {
	st, sqlDB, ctx, p := setupAssetOwnedProject(t)
	other, err := st.CreateProject(ctx, "Other")
	if err != nil {
		t.Fatal(err)
	}
	data, err := st.ExportProject(ctx, ModeFull, p.Slug)
	if err != nil {
		t.Fatal(err)
	}
	data.Version = version.ArchiveExportFormatVersion
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects WHERE slug = ? AND import_batch_id IS NULL`, other.Slug) != 1 {
		t.Fatal("project-scoped replace deleted an unrelated project")
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects WHERE slug = ? AND import_batch_id IS NULL`, p.Slug) != 1 {
		t.Fatal("project-scoped replace did not promote its project")
	}
}

func TestImportWithAssetsReplaceReportsRemovedAfterCommit(t *testing.T) {
	st, sqlDB, ctx, p := setupAssetOwnedProject(t)
	old := insertTestAsset(t, sqlDB, p.ID)
	archiveID := newTestAssetUUID(t)
	if _, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", Body: imageMD(archiveID), ColumnKey: DefaultColumnBacklog}, ModeFull); err != nil {
		t.Fatal(err)
	}
	data, plan, staged := archiveDataFor(t, st, func() (*ExportData, error) { return st.ExportAllProjects(ctx, ModeFull) }, archiveID)
	res, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", plan)
	if err != nil {
		t.Fatalf("replace: %v (%+v)", err, res)
	}
	if len(plan.RemovedAssets) != 1 || plan.RemovedAssets[0].UUID != old.UUID {
		t.Fatalf("RemovedAssets = %+v", plan.RemovedAssets)
	}
	if _, used := plan.UsedNewUUIDs[staged]; !used {
		t.Fatal("staged asset not used")
	}
	var body string
	if err := sqlDB.QueryRow(`SELECT body FROM todos WHERE title = 'T'`).Scan(&body); err != nil || body != imageMD(staged) {
		t.Fatalf("body not remapped: %q %v", body, err)
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM todo_assets`) != 1 {
		t.Fatal("remapped image not linked")
	}
}

func TestImportWithAssetsReplaceSwapFailureKeepsOldData(t *testing.T) {
	st, sqlDB, ctx, p := setupAssetOwnedProject(t)
	old := insertTestAsset(t, sqlDB, p.ID)
	archiveID := newTestAssetUUID(t)
	data, plan, _ := archiveDataFor(t, st, func() (*ExportData, error) { return st.ExportAllProjects(ctx, ModeFull) }, archiveID)
	replaceSwapBeforeCommitHook = func() error { return errors.New("injected swap failure") }
	defer func() { replaceSwapBeforeCommitHook = nil }()
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", plan); err == nil {
		t.Fatal("want swap failure")
	}
	if len(plan.RemovedAssets) != 0 {
		t.Fatal("failed swap reported removable files")
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM project_assets WHERE id = ?`, old.ID) != 1 {
		t.Fatal("old asset lost")
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects WHERE import_batch_id IS NOT NULL`) != 0 {
		t.Fatal("staging not cleaned after swap failure")
	}
}

func TestImportWithAssetsReplaceRechecksCapacityAfterMembershipChange(t *testing.T) {
	st, sqlDB, ctx, p := setupAssetOwnedProject(t)
	st.assetBudgets = AssetBudgets{InstanceBytes: 5}
	old := insertTestAsset(t, sqlDB, p.ID)
	archiveID := newTestAssetUUID(t)
	data, plan, _ := archiveDataFor(t, st, func() (*ExportData, error) { return st.ExportProject(ctx, ModeFull, p.Slug) }, archiveID)
	data.Scope = "project"
	replaceBeforeSwapHook = func(conn *sql.Conn) error {
		// The staging credit was computed while this project was exportable. Removing the
		// maintainer membership changes the authoritative replacement selector.
		_, err := conn.ExecContext(ctx, `DELETE FROM project_members WHERE project_id = ?`, p.ID)
		return err
	}
	defer func() { replaceBeforeSwapHook = nil }()
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", plan); !errors.Is(err, ErrStorageBudget) {
		t.Fatalf("want authoritative capacity failure, got %v", err)
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects WHERE id = ?`, p.ID) != 1 {
		t.Fatal("failed final capacity check deleted original project")
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM project_assets WHERE id = ?`, old.ID) != 1 {
		t.Fatal("failed final capacity check deleted original blob metadata")
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects WHERE import_batch_id IS NOT NULL`) != 0 {
		t.Fatal("failed final capacity check left staging project")
	}
}

func TestImportWithAssetsCrashThenReap(t *testing.T) {
	st, sqlDB, ctx, _ := setupAssetOwnedProject(t)
	archiveID := newTestAssetUUID(t)
	data, plan, staged := archiveDataFor(t, st, func() (*ExportData, error) { return st.ExportAllProjects(ctx, ModeFull) }, archiveID)
	replaceSwapBeforeCommitHook = func() error { return errors.New("crash") }
	replaceSkipStagingCleanupHook = true
	defer func() { replaceSwapBeforeCommitHook = nil; replaceSkipStagingCleanupHook = false }()
	phaseAStart := time.Now().UTC().UnixMilli() - 1
	_, _ = st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", plan)
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects WHERE import_batch_id IS NOT NULL`) != 1 {
		t.Fatal("crash simulation should leave staging behind")
	}
	if n, _, err := st.ReapStaleImportBatches(ctx, phaseAStart); err != nil || n != 0 {
		t.Fatalf("a live batch was reaped: %d %v", n, err)
	}
	n, refs, err := st.ReapStaleImportBatches(ctx, time.Now().UTC().UnixMilli()+1)
	if err != nil || n != 1 || len(refs) != 1 || refs[0].UUID != staged {
		t.Fatalf("reap after restart = %d %+v %v", n, refs, err)
	}
}

func TestImportWithAssetsBudgetInTransaction(t *testing.T) {
	st, sqlDB, cleanup := newTestStoreWithSQL(t)
	defer cleanup()
	st.assetBudgets = AssetBudgets{ProjectBytes: 3}
	ctx := t.Context()
	p, err := st.CreateProject(ctx, "Small")
	if err != nil {
		t.Fatal(err)
	}
	archiveID := newTestAssetUUID(t)
	data, plan, _ := archiveDataFor(t, st, func() (*ExportData, error) { return st.ExportAllProjects(ctx, ModeFull) }, archiveID)
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", plan); !errors.Is(err, ErrStorageBudget) {
		t.Fatalf("want budget error, got %v", err)
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects`) != 1 || countRows(t, sqlDB, `SELECT COUNT(*) FROM project_assets`) != 0 {
		t.Fatal("budget failure left data")
	}
	_ = p
}

func TestImportWithAssetsRejectsJSONVersion(t *testing.T) {
	st, _, ctx, _ := setupAssetOwnedProject(t)
	data, err := st.ExportAllProjects(ctx, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", &ImportAssetPlan{}); !errors.Is(err, ErrValidation) {
		t.Fatalf("1.2 data via archive path: %v", err)
	}
}

func TestImportRejectsDuplicateAttachmentManifestBeforeStaging(t *testing.T) {
	st, sqlDB, ctx, p := setupAssetOwnedProject(t)
	data, err := st.ExportProject(ctx, ModeFull, p.Slug)
	if err != nil {
		t.Fatal(err)
	}
	data.Version = version.ArchiveExportFormatVersion
	data.Scope = "project"
	now := time.Now().UTC()
	first := AttachmentExport{
		ID: newTestAssetUUID(t), Filename: "Résumé.txt", DetectedMediaType: "text/plain",
		FileExtension: "txt", ValidationProfile: "utf8-text-v1", SizeBytes: 7,
		SHA256: randomSHA256Hex(t), CreatedAt: now, UpdatedAt: now,
	}
	for _, tc := range []struct {
		name string
		sha  string
	}{
		{"RE\u0301SUME\u0301.TXT", randomSHA256Hex(t)},
		{"different.txt", first.SHA256},
	} {
		second := first
		second.ID, second.Filename, second.SHA256 = newTestAssetUUID(t), tc.name, tc.sha
		data.Projects[0].Attachments = []AttachmentExport{first, second}
		_, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", &ImportAssetPlan{})
		if !errors.Is(err, ErrValidation) {
			t.Fatalf("duplicate manifest: %v", err)
		}
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM project_attachments`) != 0 {
		t.Fatal("duplicate manifest created attachments")
	}
	if countRows(t, sqlDB, `SELECT COUNT(*) FROM projects`) != 1 {
		t.Fatal("duplicate manifest changed project count")
	}
}
