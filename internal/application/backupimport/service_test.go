package backupimport

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"testing"
	"time"

	attachmentblob "scrumboy/internal/attachments/blobstore"
	"scrumboy/internal/backuparchive"
	"scrumboy/internal/store"
	"scrumboy/internal/version"
)

type attachmentImportStore struct {
	plan                  *store.ImportAssetPlan
	importErr             error
	existingAttachmentErr error
}

func (f *attachmentImportStore) PreflightImport(context.Context, *store.ExportData, store.Mode, string, bool) error {
	return nil
}
func (f *attachmentImportStore) PreviewImportArchive(context.Context, *store.ExportData, store.Mode, string) (*store.PreviewResult, error) {
	return &store.PreviewResult{}, nil
}
func (f *attachmentImportStore) ImportProjectsWithAssets(_ context.Context, _ *store.ExportData, _ store.Mode, _ string, plan *store.ImportAssetPlan) (*store.ImportResult, error) {
	f.plan = plan
	if f.importErr != nil {
		return nil, f.importErr
	}
	plan.UsedNewAttachmentUUIDs = map[string]struct{}{}
	for _, attachments := range plan.AttachmentsByProject {
		for _, a := range attachments {
			plan.UsedNewAttachmentUUIDs[a.NewUUID] = struct{}{}
		}
	}
	return &store.ImportResult{Imported: 1}, nil
}
func (f *attachmentImportStore) ExistingAssetUUIDs(context.Context, []string) (map[string]struct{}, error) {
	return map[string]struct{}{}, nil
}
func (f *attachmentImportStore) ExistingAttachmentUUIDs(context.Context, []string) (map[string]struct{}, error) {
	return map[string]struct{}{}, f.existingAttachmentErr
}

func TestFailedImportOwnershipQueryFailsClosedOnStagedAttachment(t *testing.T) {
	body := []byte("opaque failure bytes")
	sum := sha256.Sum256(body)
	a := store.AttachmentExport{ID: "11111111-1111-4111-8111-111111111111", Filename: "opaque",
		DetectedMediaType: "application/octet-stream", ValidationProfile: "future-opaque-v1",
		SizeBytes: int64(len(body)), SHA256: hex.EncodeToString(sum[:]), UploaderName: "Former User",
		CreatedAt: time.Now().UTC().Truncate(time.Millisecond), UpdatedAt: time.Now().UTC().Truncate(time.Millisecond)}
	data := &store.ExportData{Version: version.ArchiveExportFormatVersion, ExportedAt: time.Now().UTC(), Mode: "full", Scope: "project",
		Projects: []store.ProjectExport{{Slug: "one", Name: "One", Attachments: []store.AttachmentExport{a}}}}
	var archive bytes.Buffer
	w := backuparchive.NewWriter(&archive)
	_ = w.WriteManifest(data)
	_ = w.WriteAttachment(a, bytes.NewReader(body))
	_ = w.Close()
	blobs, err := attachmentblob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	importFailure := errors.New("injected import failure")
	fake := &attachmentImportStore{importErr: importFailure, existingAttachmentErr: errors.New("ownership query failed")}
	svc := New(Options{Store: fake, AttachmentBlobs: blobs, AttachmentPending: attachmentblob.NewPending()})
	if _, err := svc.ImportArchive(t.Context(), bytes.NewReader(archive.Bytes()), int64(archive.Len()), store.ModeFull, "copy"); !errors.Is(err, importFailure) {
		t.Fatalf("import error = %v", err)
	}
	staged := fake.plan.AttachmentsByProject[0][0]
	f, _, err := blobs.Open(staged.NewUUID)
	if err != nil {
		t.Fatalf("staged file was deleted on uncertain ownership: %v", err)
	}
	_ = f.Close()
}
func (f *attachmentImportStore) CheckImportAssetBudget(context.Context, []int64) error { return nil }
func (f *attachmentImportStore) AssetSHAExists(context.Context, string) (bool, error) {
	return false, nil
}

func TestImportArchiveStreamsEveryAttachmentWithoutUploadAdmission(t *testing.T) {
	body := []byte{0, 1, 2, 3, 0xff}
	sum := sha256.Sum256(body)
	archivedID := "11111111-1111-4111-8111-111111111111"
	a := store.AttachmentExport{ID: archivedID, Filename: "opaque", DetectedMediaType: "application/octet-stream",
		ValidationProfile: "future-opaque-v1", SizeBytes: int64(len(body)), SHA256: hex.EncodeToString(sum[:]),
		UploaderName: "Former User", CreatedAt: time.Now().UTC().Truncate(time.Millisecond), UpdatedAt: time.Now().UTC().Truncate(time.Millisecond)}
	data := &store.ExportData{Version: version.ArchiveExportFormatVersion, ExportedAt: time.Now().UTC(), Mode: "full", Scope: "project",
		Projects: []store.ProjectExport{{Slug: "one", Name: "One", Attachments: []store.AttachmentExport{a}}}}
	var archive bytes.Buffer
	w := backuparchive.NewWriter(&archive)
	if err := w.WriteManifest(data); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteAttachment(a, bytes.NewReader(body)); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	blobs, err := attachmentblob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fake := &attachmentImportStore{}
	svc := New(Options{Store: fake, AttachmentBlobs: blobs, AttachmentPending: attachmentblob.NewPending()})
	if _, err := svc.ImportArchive(t.Context(), bytes.NewReader(archive.Bytes()), int64(archive.Len()), store.ModeFull, "copy"); err != nil {
		t.Fatal(err)
	}
	staged := fake.plan.AttachmentsByProject[0]
	if len(staged) != 1 || staged[0].NewUUID == archivedID {
		t.Fatalf("staged = %+v", staged)
	}
	f, _, err := blobs.Open(staged[0].NewUUID)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("restored bytes = %x, %v", got, err)
	}
}
