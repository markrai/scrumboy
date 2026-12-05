package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	attachmentfilename "scrumboy/internal/attachments/filename"
)

type attachmentFixture struct {
	t       *testing.T
	st      *Store
	ctx     context.Context
	owner   User
	contrib User
	viewer  User
	project Project
	todo    Todo
}

func newAttachmentFixture(t *testing.T, budgets AssetBudgets) *attachmentFixture {
	t.Helper()
	base, db, cleanup := newTestStoreWithSQL(t)
	_ = base
	t.Cleanup(cleanup)
	st := New(db, &StoreOptions{AssetBudgets: budgets})
	ctx := context.Background()
	owner, err := st.BootstrapUser(ctx, "attachment-owner@example.com", "password", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	ownerCtx := WithUserID(ctx, owner.ID)
	project, err := st.CreateProject(ownerCtx, "Attachments")
	if err != nil {
		t.Fatal(err)
	}
	contrib, err := st.CreateUser(ctx, "attachment-contributor@example.com", "password", "Contributor")
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := st.CreateUser(ctx, "attachment-viewer@example.com", "password", "Viewer")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddProjectMember(ownerCtx, owner.ID, project.ID, contrib.ID, RoleContributor); err != nil {
		t.Fatal(err)
	}
	if err := st.AddProjectMember(ownerCtx, owner.ID, project.ID, viewer.ID, RoleViewer); err != nil {
		t.Fatal(err)
	}
	todo, err := st.CreateTodo(ownerCtx, project.ID, CreateTodoInput{Title: "Assigned", ColumnKey: DefaultColumnBacklog, AssigneeUserID: &contrib.ID}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	return &attachmentFixture{t: t, st: st, ctx: ctx, owner: owner, contrib: contrib, viewer: viewer, project: project, todo: todo}
}

func attachmentInput(f *attachmentFixture, id string, size int64, sha string) CreateProjectAttachmentInput {
	return CreateProjectAttachmentInput{
		UUID: id, ProjectID: f.project.ID, TodoLocalID: f.todo.LocalID,
		Filename: "Requirements.txt", DetectedMediaType: "text/plain", FileExtension: "txt",
		ValidationProfile: "utf8-text-v1", SizeBytes: size, SHA256: sha,
	}
}

func TestMigration101AttachmentSchemaIsPolicyNeutral(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	db := f.st.db
	for _, name := range []string{"project_attachments", "idx_project_attachments_project_newest", "idx_project_attachments_uploader", "trg_project_attachments_immutable"} {
		if countRows(t, db, `SELECT COUNT(*) FROM sqlite_master WHERE name = ?`, name) != 1 {
			t.Fatalf("missing %s", name)
		}
	}
	// The schema records classification rather than encoding today's allowlist. This preserves
	// already accepted opaque rows if a future admission policy is later disabled.
	_, err := db.Exec(`INSERT INTO project_attachments(uuid, project_id, uploader_public_id, uploader_name, filename, filename_key, detected_media_type, file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES (?, ?, '', 'Historical uploader', 'firmware.bin', 'firmware.bin', 'application/octet-stream', 'bin', 'opaque-v1', 1, ?, 1, 1)`, uuid.NewString(), f.project.ID, strings.Repeat("a", 64))
	if err != nil {
		t.Fatalf("policy-neutral row: %v", err)
	}
	_, err = db.Exec(`INSERT INTO project_attachments(uuid, project_id, uploader_public_id, uploader_name, filename, filename_key, detected_media_type, file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES (?, ?, '', 'Historical uploader', ?, ?, 'text/plain', 'txt', 'utf8-text-v1', 1, ?, 1, 1)`, uuid.NewString(), f.project.ID, strings.Repeat("é", 128)+"txt", strings.Repeat("é", 128)+"txt", strings.Repeat("b", 64))
	if err == nil {
		t.Fatal("schema accepted a filename longer than 255 UTF-8 bytes")
	}
}

func TestBackupExportIncludesUnreferencedProjectAttachments(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	id := uuid.NewString()
	a, err := f.st.CreateProjectAttachment(WithUserID(f.ctx, f.contrib.ID), attachmentInput(f, id, 9, strings.Repeat("c", 64)))
	if err != nil {
		t.Fatal(err)
	}
	data, err := f.st.ExportAllProjects(WithUserID(f.ctx, f.owner.ID), ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if len(data.Projects) != 1 || len(data.Projects[0].Attachments) != 1 {
		t.Fatalf("export projects = %+v", data.Projects)
	}
	got := data.Projects[0].Attachments[0]
	if got.ID != a.UUID || got.Filename != a.Filename || got.SHA256 != a.SHA256 || got.UploaderPublicID != a.UploaderPublicID {
		t.Fatalf("attachment export = %+v", got)
	}
	if !ExportHasAttachments(data) {
		t.Fatal("attachment export was not marked archive-required")
	}
}

func TestBackupExportPreservesHistoricallyAcceptedAttachmentClassification(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	now := time.Now().UTC().UnixMilli()
	historical := []struct {
		filename  string
		extension string
	}{
		{filename: "legacy-report.txt", extension: "pdf"},
		{filename: "README", extension: "bin"},
	}
	for i, item := range historical {
		if _, err := f.st.db.Exec(`INSERT INTO project_attachments(
uuid, project_id, uploader_public_id, uploader_name, filename, filename_key, detected_media_type,
file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES (?, ?, '', 'Historical uploader', ?, ?, 'application/octet-stream', ?, 'historical-v1', 1, ?, ?, ?)`,
			uuid.NewString(), f.project.ID, item.filename, attachmentfilename.Key(item.filename), item.extension, strings.Repeat(string(rune('d'+i)), 64), now, now); err != nil {
			t.Fatal(err)
		}
	}
	data, err := f.st.ExportProject(WithUserID(f.ctx, f.owner.ID), ModeFull, f.project.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if len(data.Projects) != 1 || len(data.Projects[0].Attachments) != len(historical) {
		t.Fatalf("attachments = %+v", data.Projects)
	}
	got := map[string]string{}
	for _, attachment := range data.Projects[0].Attachments {
		got[attachment.Filename] = attachment.FileExtension
	}
	for _, item := range historical {
		if got[item.filename] != item.extension {
			t.Fatalf("historical metadata %q = %q", item.filename, got[item.filename])
		}
	}
}

func TestAttachmentAuthorizationLifecycleAndAudit(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	contribCtx := WithUserID(f.ctx, f.contrib.ID)
	viewerCtx := WithUserID(f.ctx, f.viewer.ID)
	ownerCtx := WithUserID(f.ctx, f.owner.ID)
	if err := f.st.AuthorizeAttachmentUpload(contribCtx, f.project.ID, f.todo.LocalID); err != nil {
		t.Fatalf("assigned contributor: %v", err)
	}
	if err := f.st.AuthorizeAttachmentUpload(viewerCtx, f.project.ID, f.todo.LocalID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("viewer got %v", err)
	}
	if err := f.st.AuthorizeAttachmentUpload(f.ctx, f.project.ID, f.todo.LocalID); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("anonymous got %v", err)
	}

	sha := strings.Repeat("b", 64)
	a, err := f.st.CreateProjectAttachment(contribCtx, attachmentInput(f, uuid.NewString(), 7, sha))
	if err != nil {
		t.Fatal(err)
	}
	if a.UploaderUserID == nil || *a.UploaderUserID != f.contrib.ID || a.UploaderPublicID == "" || a.UploaderName != f.contrib.Name {
		t.Fatalf("uploader snapshot: %+v", a)
	}
	if _, err := f.st.CreateProjectAttachment(contribCtx, attachmentInput(f, uuid.NewString(), 7, sha)); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate content: %v", err)
	}
	jpg := attachmentInput(f, uuid.NewString(), 1, strings.Repeat("8", 64))
	jpg.Filename, jpg.FileExtension, jpg.DetectedMediaType = "Photo.jpg", "jpg", "image/jpeg"
	photo, err := f.st.CreateProjectAttachment(ownerCtx, jpg)
	if err != nil {
		t.Fatal(err)
	}
	if renamed, err := f.st.RenameProjectAttachment(ownerCtx, photo.UUID, "Photo.jpeg"); err != nil || renamed.Filename != "Photo.jpeg" {
		t.Fatalf("jpg/jpeg equivalent rename = %+v, %v", renamed, err)
	}
	// Story lifecycle is independent from project-owned attachment retention.
	if err := f.st.DeleteTodo(ownerCtx, f.todo.ID, ModeFull); err != nil {
		t.Fatal(err)
	}
	if countRows(t, f.st.db, `SELECT COUNT(*) FROM project_attachments WHERE id = ?`, a.ID) != 1 {
		t.Fatal("story deletion removed project attachment")
	}
	if _, err := f.st.RenameProjectAttachment(contribCtx, a.UUID, "Renamed.txt"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("contributor rename: %v", err)
	}
	renamed, err := f.st.RenameProjectAttachment(ownerCtx, a.UUID, "Renamed.txt")
	if err != nil || renamed.UUID != a.UUID || renamed.Filename != "Renamed.txt" {
		t.Fatalf("rename = %+v, %v", renamed, err)
	}
	if _, err := f.st.RenameProjectAttachment(ownerCtx, a.UUID, "Misleading.pdf"); !errors.Is(err, ErrValidation) {
		t.Fatalf("extension rename: %v", err)
	}
	if _, err := f.st.DeleteProjectAttachment(contribCtx, a.UUID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("contributor delete: %v", err)
	}
	if _, err := f.st.DeleteProjectAttachment(ownerCtx, a.UUID); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"attachment_uploaded", "attachment_renamed", "attachment_deleted"} {
		if countRows(t, f.st.db, `SELECT COUNT(*) FROM audit_events WHERE action = ?`, action) == 0 {
			t.Fatalf("missing audit %s", action)
		}
	}
}

func TestAttachmentUploaderSnapshotSurvivesUserDeletion(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	a, err := f.st.CreateProjectAttachment(WithUserID(f.ctx, f.contrib.ID), attachmentInput(f, uuid.NewString(), 1, strings.Repeat("9", 64)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.st.db.Exec(`DELETE FROM users WHERE id = ?`, f.contrib.ID); err != nil {
		t.Fatal(err)
	}
	var uploaderID any
	var publicID, name string
	if err := f.st.db.QueryRow(`SELECT uploader_user_id, uploader_public_id, uploader_name FROM project_attachments WHERE id = ?`, a.ID).Scan(&uploaderID, &publicID, &name); err != nil {
		t.Fatal(err)
	}
	if uploaderID != nil || publicID != a.UploaderPublicID || name != a.UploaderName {
		t.Fatalf("historical uploader changed: id=%v public=%q name=%q", uploaderID, publicID, name)
	}
}

func TestAttachmentUploadRejectsArchivedUnassignedTemporaryAndService(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	ownerCtx := WithUserID(f.ctx, f.owner.ID)
	contribCtx := WithUserID(f.ctx, f.contrib.ID)
	systemActor, err := f.st.CreateUser(f.ctx, "attachment-system-role@example.com", "password", "System actor")
	if err != nil {
		t.Fatal(err)
	}
	for _, role := range []SystemRole{SystemRoleAdmin, SystemRoleOwner} {
		if err := f.st.UpdateUserRole(ownerCtx, f.owner.ID, systemActor.ID, role); err != nil {
			t.Fatal(err)
		}
		if err := f.st.AuthorizeAttachmentUpload(WithUserID(f.ctx, systemActor.ID), f.project.ID, f.todo.LocalID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("system %s without membership: %v", role, err)
		}
	}
	unassigned, err := f.st.CreateTodo(ownerCtx, f.project.ID, CreateTodoInput{Title: "Unassigned", ColumnKey: DefaultColumnBacklog}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.st.AuthorizeAttachmentUpload(contribCtx, f.project.ID, unassigned.LocalID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("unassigned: %v", err)
	}
	if err := f.st.AuthorizeAttachmentUpload(contribCtx, f.project.ID, f.todo.LocalID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.st.db.Exec(`UPDATE todos SET assignee_user_id = NULL WHERE id = ?`, f.todo.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.st.CreateProjectAttachment(contribCtx, attachmentInput(f, uuid.NewString(), 1, strings.Repeat("7", 64))); !errors.Is(err, ErrForbidden) {
		t.Fatalf("authoritative reassignment check: %v", err)
	}
	if _, err := f.st.ArchiveTodosByLocalID(ownerCtx, f.project.ID, []int64{f.todo.LocalID}, ModeFull); err != nil {
		t.Fatal(err)
	}
	if err := f.st.AuthorizeAttachmentUpload(contribCtx, f.project.ID, f.todo.LocalID); err == nil {
		t.Fatal("archived story accepted upload")
	}
	if _, err := f.st.db.Exec(`UPDATE projects SET expires_at = 1 WHERE id = ?`, f.project.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.st.AuthorizeAttachmentUpload(ownerCtx, f.project.ID, unassigned.LocalID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("temporary: %v", err)
	}

	// A service identity with a legacy maintainer membership still cannot use binary operations.
	if _, err := f.st.db.Exec(`UPDATE projects SET expires_at = NULL WHERE id = ?`, f.project.ID); err != nil {
		t.Fatal(err)
	}
	svc, err := f.st.CreateServiceAccount(ownerCtx, f.owner.ID, "attachment-bot")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.st.AddProjectMember(ownerCtx, f.owner.ID, f.project.ID, svc.ID, RoleMaintainer); err != nil {
		t.Fatal(err)
	}
	if err := f.st.AuthorizeAttachmentUpload(WithUserID(f.ctx, svc.ID), f.project.ID, unassigned.LocalID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("service: %v", err)
	}
}

func TestCombinedImageAndAttachmentStorageBudget(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{ProjectBytes: 10, InstanceBytes: 100})
	if _, err := f.st.db.Exec(`INSERT INTO project_assets(uuid, project_id, mime_type, size_bytes, width, height, sha256, created_at) VALUES (?, ?, 'image/png', 6, 1, 1, ?, 1)`, uuid.NewString(), f.project.ID, strings.Repeat("c", 64)); err != nil {
		t.Fatal(err)
	}
	_, err := f.st.CreateProjectAttachment(WithUserID(f.ctx, f.owner.ID), attachmentInput(f, uuid.NewString(), 5, strings.Repeat("d", 64)))
	if !errors.Is(err, ErrStorageBudget) {
		t.Fatalf("combined budget got %v", err)
	}
	project, instance, err := f.st.AssetUsage(f.ctx, f.project.ID)
	if err != nil || project != 6 || instance != 6 {
		t.Fatalf("usage %d/%d, %v", project, instance, err)
	}
}

func TestDisabledProjectBudgetHasNoLogicalBackupQuota(t *testing.T) {
	budgets := AssetBudgets{ProjectBytes: 0, InstanceBytes: 0}
	if err := budgets.check(10<<30, 10<<30, 1); err != nil {
		t.Fatalf("disabled storage budget inherited logical archive ceiling: %v", err)
	}
}

func TestAttachmentListAndServeAuthorizationAndCursor(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	ownerCtx := WithUserID(f.ctx, f.owner.ID)
	for i := 0; i < 3; i++ {
		in := attachmentInput(f, uuid.NewString(), int64(i+1), strings.Repeat(string(rune('a'+i)), 64))
		in.Filename = fmt.Sprintf("File-%d.txt", i)
		if _, err := f.st.CreateProjectAttachment(ownerCtx, in); err != nil {
			t.Fatal(err)
		}
	}
	viewerCtx := WithUserID(f.ctx, f.viewer.ID)
	first, err := f.st.ListProjectAttachments(viewerCtx, f.project.ID, 2, "")
	if err != nil || len(first.Items) != 2 || first.NextCursor == nil {
		t.Fatalf("first page = %+v, %v", first, err)
	}
	second, err := f.st.ListProjectAttachments(viewerCtx, f.project.ID, 2, *first.NextCursor)
	if err != nil || len(second.Items) != 1 || second.NextCursor != nil {
		t.Fatalf("second page = %+v, %v", second, err)
	}
	if first.Items[0].ID <= first.Items[1].ID || first.Items[1].ID <= second.Items[0].ID {
		t.Fatal("attachments are not newest first")
	}
	if got, err := f.st.GetAttachmentForServe(viewerCtx, first.Items[0].UUID); err != nil || got.UUID != first.Items[0].UUID {
		t.Fatalf("serve = %+v, %v", got, err)
	}
	if _, err := f.st.GetAttachmentForServe(f.ctx, first.Items[0].UUID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("anonymous serve = %v", err)
	}
}

func TestConcurrentImageAndAttachmentUploadsShareInstanceBudget(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{ProjectBytes: 100, InstanceBytes: 10})
	ownerCtx := WithUserID(f.ctx, f.owner.ID)
	other, err := f.st.CreateProject(ownerCtx, "Other uploads")
	if err != nil {
		t.Fatal(err)
	}
	otherTodo, err := f.st.CreateTodo(ownerCtx, other.ID, CreateTodoInput{Title: "Image", ColumnKey: DefaultColumnBacklog}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	errs := make([]error, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		_, _, errs[0] = f.st.CreateProjectAsset(ownerCtx, CreateProjectAssetInput{
			UUID: uuid.NewString(), ProjectID: other.ID, TodoLocalID: &otherTodo.LocalID,
			MimeType: "image/png", SizeBytes: 6, Width: 1, Height: 1,
			SHA256: strings.Repeat("f", 64), OriginalName: "pixel.png",
		})
	}()
	go func() {
		defer wg.Done()
		<-start
		errs[1] = func() error {
			_, err := f.st.CreateProjectAttachment(ownerCtx, attachmentInput(f, uuid.NewString(), 6, strings.Repeat("1", 64)))
			return err
		}()
	}()
	close(start)
	wg.Wait()
	success, budgetFailure := 0, 0
	for _, err := range errs {
		if err == nil {
			success++
		} else if errors.Is(err, ErrStorageBudget) {
			budgetFailure++
		} else {
			t.Fatalf("unexpected concurrent error: %v", err)
		}
	}
	if success != 1 || budgetFailure != 1 {
		t.Fatalf("results = %v", errs)
	}
	_, instance, err := f.st.AssetUsage(f.ctx, f.project.ID)
	if err != nil || instance != 6 {
		t.Fatalf("instance usage = %d, %v", instance, err)
	}
}

func TestProjectDeletionCapturesAttachmentFilesAndCascadesRows(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	id := uuid.NewString()
	if _, err := f.st.CreateProjectAttachment(WithUserID(f.ctx, f.owner.ID), attachmentInput(f, id, 1, strings.Repeat("e", 64))); err != nil {
		t.Fatal(err)
	}
	snapshot, err := f.st.DeleteProject(WithUserID(f.ctx, f.owner.ID), f.project.ID, f.owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(snapshot.AttachmentFiles) != 1 || snapshot.AttachmentFiles[0].UUID != id {
		t.Fatalf("snapshot %+v", snapshot.AttachmentFiles)
	}
	if countRows(t, f.st.db, `SELECT COUNT(*) FROM project_attachments`) != 0 {
		t.Fatal("attachment row did not cascade")
	}
}

func TestCanonicalAttachmentFilename(t *testing.T) {
	for _, bad := range []string{"", "../x.txt", "a\\b.txt", "evil\u202egnp.txt", strings.Repeat("x", 256)} {
		if _, err := CanonicalAttachmentFilename(bad); !errors.Is(err, ErrValidation) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if got, err := CanonicalAttachmentFilename("  Re\u0301sume\u0301.txt "); err != nil || got != "R\u00e9sum\u00e9.txt" {
		t.Fatalf("canonical = %q, %v", got, err)
	}
}

func TestAttachmentMetadataKeepsOpaqueFilenameExtensionsConsistent(t *testing.T) {
	longExtension := strings.Repeat("x", 200)
	for _, tc := range []struct {
		filename  string
		extension string
	}{
		{filename: "README", extension: ""},
		{filename: "source.c++", extension: "c++"},
		{filename: "archive.release.GZ", extension: "gz"},
		{filename: "Résumé.ΔΟΚ", extension: "δοκ"},
		{filename: "archive." + longExtension, extension: longExtension},
	} {
		name, err := validateAttachmentMetadata(CreateProjectAttachmentInput{
			UUID: uuid.NewString(), ProjectID: 1, TodoLocalID: 1, Filename: tc.filename,
			DetectedMediaType: "application/octet-stream", FileExtension: tc.extension,
			ValidationProfile: "opaque-test-v1", SizeBytes: 1, SHA256: strings.Repeat("a", 64),
		})
		if err != nil || name != tc.filename {
			t.Fatalf("%q: name=%q err=%v", tc.filename, name, err)
		}
	}
	if _, err := validateAttachmentMetadata(CreateProjectAttachmentInput{
		UUID: uuid.NewString(), ProjectID: 1, TodoLocalID: 1, Filename: "archive.TAR.GZ",
		DetectedMediaType: "application/octet-stream", FileExtension: "tar.gz",
		ValidationProfile: "opaque-test-v1", SizeBytes: 1, SHA256: strings.Repeat("b", 64),
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("mismatched extension: %v", err)
	}

	f := newAttachmentFixture(t, AssetBudgets{})
	in := attachmentInput(f, uuid.NewString(), 1, strings.Repeat("c", 64))
	in.Filename = "release.Final." + longExtension
	in.FileExtension = longExtension
	in.DetectedMediaType = "application/octet-stream"
	in.ValidationProfile = "opaque-v1"
	a, err := f.st.CreateProjectAttachment(WithUserID(f.ctx, f.owner.ID), in)
	if err != nil {
		t.Fatal(err)
	}
	renamed, err := f.st.RenameProjectAttachment(WithUserID(f.ctx, f.owner.ID), a.UUID, "release.Renamed."+strings.ToUpper(longExtension))
	if err != nil || renamed.FileExtension != longExtension {
		t.Fatalf("renamed = %+v, %v", renamed, err)
	}
}

func TestAttachmentArchiveMetadataAcceptsHistoricalClassification(t *testing.T) {
	for _, item := range []struct {
		filename  string
		extension string
	}{
		{filename: "photo.jpeg", extension: "jpg"},
		{filename: "legacy-report.txt", extension: "pdf"},
		{filename: "README", extension: "bin"},
	} {
		a := AttachmentExport{
			ID: uuid.NewString(), Filename: item.filename, DetectedMediaType: "application/octet-stream",
			FileExtension: item.extension, ValidationProfile: "historical-v1", SizeBytes: 1,
			SHA256: strings.Repeat("a", 64), UploaderName: "Uploader", CreatedAt: time.Now(), UpdatedAt: time.Now(),
		}
		if err := ValidateAttachmentArchiveMetadata(a); err != nil {
			t.Fatalf("%s/%s: %v", item.filename, item.extension, err)
		}
	}
	a := AttachmentExport{
		ID: uuid.NewString(), Filename: "safe.txt", DetectedMediaType: "application/octet-stream",
		FileExtension: "TXT", ValidationProfile: "historical-v1", SizeBytes: 1,
		SHA256: strings.Repeat("a", 64), UploaderName: "Uploader", CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	if err := ValidateAttachmentArchiveMetadata(a); !errors.Is(err, ErrValidation) {
		t.Fatalf("noncanonical classification: %v", err)
	}
}

func TestAttachmentSearchFiltersAndCursor(t *testing.T) {
	f := newAttachmentFixture(t, AssetBudgets{})
	ctx := WithUserID(f.ctx, f.owner.ID)
	for i, name := range []string{"Résumé.txt", "other.txt", "RE-SUMMARY.pdf", "photo.png", "Straße.txt"} {
		in := attachmentInput(f, uuid.NewString(), 1, strings.Repeat(string(rune('a'+i)), 64))
		in.Filename = name
		in.FileExtension = attachmentFilenameExtension(name)
		if _, err := f.st.CreateProjectAttachment(ctx, in); err != nil {
			t.Fatal(err)
		}
	}
	page, err := f.st.SearchProjectAttachments(ctx, f.project.ID, 25, "", "RE\u0301SUME\u0301", "documents", "newest")
	if err != nil || len(page.Items) != 1 || page.Items[0].Filename != "Résumé.txt" {
		t.Fatalf("search = %+v, %v", page, err)
	}
	page, err = f.st.SearchProjectAttachments(ctx, f.project.ID, 25, "", "STRASSE", "documents", "newest")
	if err != nil || len(page.Items) != 1 || page.Items[0].Filename != "Straße.txt" {
		t.Fatalf("full-fold search = %+v, %v", page, err)
	}
	first, err := f.st.SearchProjectAttachments(ctx, f.project.ID, 1, "", "", "documents", "oldest")
	if err != nil || len(first.Items) != 1 || first.NextCursor == nil || first.Items[0].Filename != "Résumé.txt" {
		t.Fatalf("first = %+v, %v", first, err)
	}
	second, err := f.st.SearchProjectAttachments(ctx, f.project.ID, 1, *first.NextCursor, "", "documents", "oldest")
	if err != nil || len(second.Items) != 1 || second.Items[0].Filename != "other.txt" {
		t.Fatalf("second = %+v, %v", second, err)
	}
	page, err = f.st.SearchProjectAttachments(ctx, f.project.ID, 25, "", "%", "", "")
	if err != nil || len(page.Items) != 0 {
		t.Fatalf("literal search = %+v, %v", page, err)
	}
	if _, err := f.st.SearchProjectAttachments(ctx, f.project.ID, 25, "", "", "", "invalid"); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid sort = %v", err)
	}
}
