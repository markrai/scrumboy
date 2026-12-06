package attachment

import (
	"context"
	"errors"
	"log"
	"sync"
	"time"

	attachmentblob "scrumboy/internal/attachments/blobstore"
	"scrumboy/internal/store"
)

const OrphanFileGrace = 24 * time.Hour

type JanitorStore interface {
	HasAnyAttachments(ctx context.Context) (bool, error)
	ExistingAttachmentUUIDs(ctx context.Context, uuids []string) (map[string]struct{}, error)
}

type Janitor struct {
	store   JanitorStore
	blobs   *attachmentblob.Store
	pending *attachmentblob.Pending
	log     *log.Logger
	now     func() time.Time
	busy    sync.Mutex
}

type JanitorOptions struct {
	Store   JanitorStore
	Blobs   *attachmentblob.Store
	Pending *attachmentblob.Pending
	Logger  *log.Logger
	Now     func() time.Time
}

func NewJanitor(opts JanitorOptions) *Janitor {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	logger := opts.Logger
	if logger == nil {
		logger = log.Default()
	}
	return &Janitor{store: opts.Store, blobs: opts.Blobs, pending: opts.Pending, log: logger, now: now}
}

func (j *Janitor) Active(ctx context.Context) bool {
	if j == nil {
		return false
	}
	if j.blobs.RootExists() {
		return true
	}
	ok, err := j.store.HasAnyAttachments(ctx)
	if err != nil {
		j.log.Printf("attachment janitor: check rows: %v", err)
		return false
	}
	return ok
}

// RemoveFiles is a post-commit best-effort operation. Orphan sweep retries failures.
func (j *Janitor) RemoveFiles(refs []store.AttachmentFileRef) {
	if j == nil {
		return
	}
	for _, ref := range refs {
		if err := j.blobs.Remove(ref.UUID); err != nil && !errors.Is(err, attachmentblob.ErrRemovalHeld) {
			j.log.Printf("attachment janitor: remove %s: %v", ref.UUID, err)
		}
	}
}

func (j *Janitor) RunSweep(ctx context.Context) error {
	if !j.busy.TryLock() {
		return nil
	}
	defer j.busy.Unlock()
	if j.blobs.RemovalHeld() {
		return nil
	}
	cutoff := j.now().Add(-OrphanFileGrace)
	var batch []string
	removed := 0
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		existing, err := j.store.ExistingAttachmentUUIDs(ctx, batch)
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		for _, id := range batch {
			if err := ctx.Err(); err != nil {
				return err
			}
			if _, ok := existing[id]; ok || j.pending.Held(id) {
				continue
			}
			if err := j.blobs.Remove(id); err != nil {
				if errors.Is(err, attachmentblob.ErrRemovalHeld) {
					return nil
				}
				j.log.Printf("attachment janitor: sweep remove %s: %v", id, err)
				continue
			}
			removed++
		}
		batch = batch[:0]
		return nil
	}
	err := j.blobs.Walk(ctx, func(id string, mod time.Time) error {
		if mod.After(cutoff) || j.pending.Held(id) {
			return nil
		}
		batch = append(batch, id)
		if len(batch) == 500 {
			return flush()
		}
		return nil
	})
	if err == nil {
		err = flush()
	}
	if removed > 0 {
		j.log.Printf("attachment janitor: swept %d orphan files", removed)
	}
	return err
}

func (j *Janitor) Sweep(parent context.Context) {
	if j == nil || !j.Active(parent) {
		return
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Minute)
	defer cancel()
	if err := j.RunSweep(ctx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		j.log.Printf("attachment janitor: sweep: %v", err)
	}
}
