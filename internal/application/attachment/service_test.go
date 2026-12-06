package attachment

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	attachmentblob "scrumboy/internal/attachments/blobstore"
	"scrumboy/internal/attachments/validation"
	"scrumboy/internal/store"
)

type metadataFake struct {
	authErr   error
	createErr error
	created   store.CreateProjectAttachmentInput
}

func (f *metadataFake) AuthorizeAttachmentUpload(context.Context, int64, int64) error {
	return f.authErr
}
func (f *metadataFake) CreateProjectAttachment(_ context.Context, in store.CreateProjectAttachmentInput) (store.ProjectAttachment, error) {
	f.created = in
	if f.createErr != nil {
		return store.ProjectAttachment{}, f.createErr
	}
	return store.ProjectAttachment{UUID: in.UUID, ProjectID: in.ProjectID, Filename: in.Filename, SizeBytes: in.SizeBytes, SHA256: in.SHA256}, nil
}
func (f *metadataFake) RenameProjectAttachment(context.Context, string, string) (store.ProjectAttachment, error) {
	return store.ProjectAttachment{}, nil
}
func (f *metadataFake) DeleteProjectAttachment(context.Context, string) (store.AttachmentFileRef, error) {
	return store.AttachmentFileRef{}, nil
}

type opaqueTestPolicy struct{}

func (opaqueTestPolicy) Validate(_ context.Context, path, _ string, _ int64) (validation.Result, error) {
	f, err := os.Open(path)
	if err != nil {
		return validation.Result{}, err
	}
	defer f.Close()
	if _, err := io.Copy(io.Discard, f); err != nil {
		return validation.Result{}, err
	}
	return validation.Result{DetectedMediaType: "application/octet-stream", Extension: "bin", ValidationProfile: "test-opaque-v1"}, nil
}

func TestUploadPreservesExactBytesAndCommitsIntegrityMetadata(t *testing.T) {
	blobs, _ := attachmentblob.New(t.TempDir())
	fake := &metadataFake{}
	svc, err := New(Options{Store: fake, Blobs: blobs, Pending: attachmentblob.NewPending(), Policy: opaqueTestPolicy{}, MaxBytes: 1024})
	if err != nil {
		t.Fatal(err)
	}
	data := []byte{0, 1, '\r', '\n', 0xff, 2, 0}
	a, err := svc.Upload(context.Background(), UploadInput{ProjectID: 4, TodoLocalID: 9, Filename: "opaque.bin", Body: bytes.NewReader(data)})
	if err != nil {
		t.Fatal(err)
	}
	f, _, err := blobs.Open(a.UUID)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(f)
	_ = f.Close()
	if !bytes.Equal(got, data) {
		t.Fatalf("stored bytes %x", got)
	}
	sum := sha256.Sum256(data)
	if fake.created.SHA256 != hex.EncodeToString(sum[:]) || fake.created.SizeBytes != int64(len(data)) || fake.created.ValidationProfile != "test-opaque-v1" {
		t.Fatalf("metadata %+v", fake.created)
	}
}

func TestUploadRemovesBlobWhenAuthoritativeTransactionFails(t *testing.T) {
	blobs, _ := attachmentblob.New(t.TempDir())
	fake := &metadataFake{createErr: store.ErrForbidden}
	svc, _ := New(Options{Store: fake, Blobs: blobs, Pending: attachmentblob.NewPending(), Policy: opaqueTestPolicy{}, MaxBytes: 1024})
	if _, err := svc.Upload(context.Background(), UploadInput{ProjectID: 4, TodoLocalID: 9, Filename: "opaque.bin", Body: bytes.NewReader([]byte("data"))}); !errors.Is(err, store.ErrForbidden) {
		t.Fatalf("upload: %v", err)
	}
	if _, _, err := blobs.Open(fake.created.UUID); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("orphan not removed: %v", err)
	}
}

type cancelAfterFirstRead struct {
	cancel context.CancelFunc
	sent   bool
}

func (r *cancelAfterFirstRead) Read(p []byte) (int, error) {
	if r.sent {
		return 0, io.EOF
	}
	r.sent = true
	n := copy(p, bytes.Repeat([]byte("x"), min(len(p), 512)))
	r.cancel()
	return n, nil
}

func TestUploadCancellationStopsBlobCopyAndLeavesNoMetadataOrBlob(t *testing.T) {
	blobs, _ := attachmentblob.New(t.TempDir())
	fake := &metadataFake{}
	svc, _ := New(Options{Store: fake, Blobs: blobs, Pending: attachmentblob.NewPending(), Policy: opaqueTestPolicy{}, MaxBytes: 1024})
	ctx, cancel := context.WithCancel(context.Background())
	reader := &cancelAfterFirstRead{cancel: cancel}
	if _, err := svc.Upload(ctx, UploadInput{ProjectID: 4, TodoLocalID: 9, Filename: "opaque.bin", Body: reader}); !errors.Is(err, context.Canceled) {
		t.Fatalf("upload error = %v", err)
	}
	if fake.created.UUID != "" {
		t.Fatalf("metadata was created after cancellation: %+v", fake.created)
	}
	files := 0
	if err := blobs.Walk(context.Background(), func(string, time.Time) error { files++; return nil }); err != nil {
		t.Fatal(err)
	}
	if files != 0 {
		t.Fatalf("cancelled upload left %d blobs", files)
	}
}

type janitorStoreFake struct {
	existing map[string]struct{}
	err      error
	after    func()
}

func (f janitorStoreFake) HasAnyAttachments(context.Context) (bool, error) {
	return len(f.existing) > 0, nil
}
func (f janitorStoreFake) ExistingAttachmentUUIDs(_ context.Context, ids []string) (map[string]struct{}, error) {
	out := map[string]struct{}{}
	for _, id := range ids {
		if _, ok := f.existing[id]; ok {
			out[id] = struct{}{}
		}
	}
	if f.after != nil {
		f.after()
	}
	return out, f.err
}

func TestJanitorSweepsOnlyOldUnownedUnheldBlobs(t *testing.T) {
	blobs, _ := attachmentblob.New(t.TempDir())
	pending := attachmentblob.NewPending()
	owned, orphan, held := uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, id := range []string{owned, orphan, held} {
		if _, _, err := blobs.CreateExclusiveFrom(id, bytes.NewReader([]byte("x")), 2); err != nil {
			t.Fatal(err)
		}
		p, _ := blobs.Path(id)
		old := time.Now().Add(-48 * time.Hour)
		if err := os.Chtimes(p, old, old); err != nil {
			t.Fatal(err)
		}
	}
	release := pending.Hold(held)
	defer release()
	j := NewJanitor(JanitorOptions{Store: janitorStoreFake{existing: map[string]struct{}{owned: {}}}, Blobs: blobs, Pending: pending, Now: func() time.Time { return time.Now() }})
	if err := j.RunSweep(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := blobs.Open(orphan); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("orphan remains: %v", err)
	}
	for _, id := range []string{owned, held} {
		f, _, err := blobs.Open(id)
		if err != nil {
			t.Fatalf("protected %s removed: %v", id, err)
		}
		_ = f.Close()
	}
}

func TestJanitorFailsClosedOnPartialOwnershipQuery(t *testing.T) {
	blobs, _ := attachmentblob.New(t.TempDir())
	legitimate := uuid.NewString()
	if _, _, err := blobs.CreateExclusiveFrom(legitimate, bytes.NewReader([]byte("owned")), 10); err != nil {
		t.Fatal(err)
	}
	p, _ := blobs.Path(legitimate)
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(p, old, old); err != nil {
		t.Fatal(err)
	}
	queryErr := errors.New("ownership query interrupted")
	j := NewJanitor(JanitorOptions{
		Store: janitorStoreFake{existing: map[string]struct{}{}, err: queryErr},
		Blobs: blobs, Pending: attachmentblob.NewPending(), Now: time.Now,
	})
	if err := j.RunSweep(context.Background()); !errors.Is(err, queryErr) {
		t.Fatalf("RunSweep error = %v", err)
	}
	if f, _, err := blobs.Open(legitimate); err != nil {
		t.Fatalf("legitimate blob deleted after partial query: %v", err)
	} else {
		_ = f.Close()
	}
}

func TestJanitorFailsClosedWhenOwnershipQueryCancelsContext(t *testing.T) {
	blobs, _ := attachmentblob.New(t.TempDir())
	legitimate := uuid.NewString()
	if _, _, err := blobs.CreateExclusiveFrom(legitimate, bytes.NewReader([]byte("owned")), 10); err != nil {
		t.Fatal(err)
	}
	p, _ := blobs.Path(legitimate)
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(p, old, old); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	j := NewJanitor(JanitorOptions{
		Store: janitorStoreFake{after: cancel}, Blobs: blobs,
		Pending: attachmentblob.NewPending(), Now: time.Now,
	})
	if err := j.RunSweep(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("RunSweep error = %v", err)
	}
	if f, _, err := blobs.Open(legitimate); err != nil {
		t.Fatalf("legitimate blob deleted after cancellation: %v", err)
	} else {
		_ = f.Close()
	}
}
