// Package attachment coordinates exact attachment blobs, admission validation and transaction-
// authoritative metadata operations. It intentionally exposes no transport handlers.
package attachment

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/google/uuid"

	attachmentblob "scrumboy/internal/attachments/blobstore"
	"scrumboy/internal/attachments/validation"
	"scrumboy/internal/store"
)

const (
	defaultUploadConcurrency     = 8
	defaultValidationConcurrency = 2
)

type MetadataStore interface {
	AuthorizeAttachmentUpload(ctx context.Context, projectID, todoLocalID int64) error
	CreateProjectAttachment(ctx context.Context, in store.CreateProjectAttachmentInput) (store.ProjectAttachment, error)
	RenameProjectAttachment(ctx context.Context, uuid, filename string) (store.ProjectAttachment, error)
	DeleteProjectAttachment(ctx context.Context, uuid string) (store.AttachmentFileRef, error)
}

type Options struct {
	Store    MetadataStore
	Blobs    *attachmentblob.Store
	Pending  *attachmentblob.Pending
	Policy   validation.Policy
	MaxBytes int64
}

type Service struct {
	store           MetadataStore
	blobs           *attachmentblob.Store
	pending         *attachmentblob.Pending
	policy          validation.Policy
	maxBytes        int64
	uploadSlots     chan struct{}
	validationSlots chan struct{}
}

func New(opts Options) (*Service, error) {
	if opts.Store == nil || opts.Blobs == nil || opts.Pending == nil {
		return nil, errors.New("attachment service: store, blobs and pending registry are required")
	}
	if opts.MaxBytes <= 0 {
		opts.MaxBytes = validation.DefaultMaxBytes
	}
	if opts.MaxBytes > validation.HardMaxBytes {
		return nil, fmt.Errorf("attachment service: maximum exceeds hard limit %d", validation.HardMaxBytes)
	}
	if opts.Policy == nil {
		opts.Policy = validation.InitialPolicy{}
	}
	return &Service{
		store: opts.Store, blobs: opts.Blobs, pending: opts.Pending, policy: opts.Policy,
		maxBytes: opts.MaxBytes, uploadSlots: make(chan struct{}, defaultUploadConcurrency),
		validationSlots: make(chan struct{}, defaultValidationConcurrency),
	}, nil
}

type UploadInput struct {
	ProjectID   int64
	TodoLocalID int64
	Filename    string
	Body        io.Reader
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}

func (s *Service) MaxBytes() int64 { return s.maxBytes }

func acquire(ctx context.Context, slots chan struct{}) error {
	select {
	case slots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Upload stores exact accepted bytes. The blob is written first and protected from orphan sweeps;
// CreateProjectAttachment then repeats authorization and budget checks inside its write transaction.
func (s *Service) Upload(ctx context.Context, in UploadInput) (store.ProjectAttachment, error) {
	if in.Body == nil {
		return store.ProjectAttachment{}, fmt.Errorf("%w: attachment body required", store.ErrValidation)
	}
	name, err := store.CanonicalAttachmentFilename(in.Filename)
	if err != nil {
		return store.ProjectAttachment{}, err
	}
	if err := s.store.AuthorizeAttachmentUpload(ctx, in.ProjectID, in.TodoLocalID); err != nil {
		return store.ProjectAttachment{}, err
	}
	if err := acquire(ctx, s.uploadSlots); err != nil {
		return store.ProjectAttachment{}, err
	}
	defer func() { <-s.uploadSlots }()

	id := uuid.NewString()
	release := s.pending.Hold(id)
	defer release()
	size, sha, err := s.blobs.CreateExclusiveFrom(id, contextReader{ctx: ctx, r: in.Body}, s.maxBytes)
	if err != nil {
		return store.ProjectAttachment{}, err
	}
	keep := false
	defer func() {
		if !keep {
			_ = s.blobs.Remove(id)
		}
	}()
	path, err := s.blobs.Path(id)
	if err != nil {
		return store.ProjectAttachment{}, err
	}
	if err := acquire(ctx, s.validationSlots); err != nil {
		return store.ProjectAttachment{}, err
	}
	classification, err := s.policy.Validate(ctx, path, name, s.maxBytes)
	<-s.validationSlots
	if err != nil {
		return store.ProjectAttachment{}, err
	}
	a, err := s.store.CreateProjectAttachment(ctx, store.CreateProjectAttachmentInput{
		UUID: id, ProjectID: in.ProjectID, TodoLocalID: in.TodoLocalID, Filename: name,
		DetectedMediaType: classification.DetectedMediaType, FileExtension: classification.Extension,
		ValidationProfile: classification.ValidationProfile, SizeBytes: size, SHA256: sha,
	})
	if err != nil {
		return store.ProjectAttachment{}, err
	}
	keep = true
	return a, nil
}

func (s *Service) Rename(ctx context.Context, id, filename string) (store.ProjectAttachment, error) {
	return s.store.RenameProjectAttachment(ctx, id, filename)
}

func (s *Service) Delete(ctx context.Context, id string) error {
	ref, err := s.store.DeleteProjectAttachment(ctx, id)
	if err != nil {
		return err
	}
	// Metadata deletion is the authoritative result. Blob removal is post-commit and best-effort;
	// the orphan sweep retries filesystem failures and removal-hold deferrals.
	_ = s.blobs.Remove(ref.UUID)
	return nil
}
