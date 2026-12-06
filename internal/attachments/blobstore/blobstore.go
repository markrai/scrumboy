// Package blobstore stores exact, immutable attachment bytes at
// DATA_DIR/attachments/{uuid[0:2]}/{uuid}. Physical filenames are extensionless and never use
// client input. Files are created exclusively and fsynced before their metadata row is committed.
package blobstore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"scrumboy/internal/assetrefs"
)

const RemovalHoldName = ".removal-hold"

var (
	ErrExists          = errors.New("attachment blobstore: file already exists")
	ErrTooLarge        = errors.New("attachment blobstore: file exceeds size limit")
	ErrEmpty           = errors.New("attachment blobstore: empty file")
	ErrRemovalHeld     = errors.New("attachment blobstore: removal hold is active")
	ErrInvalidIdentity = errors.New("attachment blobstore: invalid identity")
)

type Store struct {
	root string
}

func New(dataDir string) (*Store, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, errors.New("attachment blobstore: data dir required")
	}
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("attachment blobstore: resolve data dir: %w", err)
	}
	return &Store{root: filepath.Join(abs, "attachments")}, nil
}

func (s *Store) Root() string { return s.root }

func (s *Store) RootExists() bool {
	fi, err := os.Lstat(s.root)
	return err == nil && fi.IsDir()
}

func (s *Store) Path(uuid string) (string, error) {
	if !assetrefs.IsCanonicalUUID(uuid) {
		return "", ErrInvalidIdentity
	}
	return filepath.Join(s.root, uuid[:2], uuid), nil
}

// CreateExclusiveFrom writes the exact input bytes, bounded by max, and returns their count and
// lowercase SHA-256. Empty files are rejected and partial files are removed on failure unless the
// operator removal hold is active.
func (s *Store) CreateExclusiveFrom(uuid string, r io.Reader, max int64) (int64, string, error) {
	if max <= 0 {
		return 0, "", ErrTooLarge
	}
	path, err := s.Path(uuid)
	if err != nil {
		return 0, "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return 0, "", fmt.Errorf("attachment blobstore: create shard: %w", err)
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return 0, "", ErrExists
		}
		return 0, "", fmt.Errorf("attachment blobstore: create: %w", err)
	}
	abandon := func(cause error) (int64, string, error) {
		_ = f.Close()
		if !s.RemovalHeld() {
			_ = os.Remove(path)
		}
		return 0, "", cause
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, max+1))
	if err != nil {
		return abandon(err)
	}
	if n == 0 {
		return abandon(ErrEmpty)
	}
	if n > max {
		return abandon(ErrTooLarge)
	}
	if err := f.Sync(); err != nil {
		return abandon(fmt.Errorf("attachment blobstore: fsync: %w", err))
	}
	if err := f.Close(); err != nil {
		if !s.RemovalHeld() {
			_ = os.Remove(path)
		}
		return 0, "", fmt.Errorf("attachment blobstore: close: %w", err)
	}
	syncDir(filepath.Dir(path))
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func syncDir(dir string) {
	if runtime.GOOS == "windows" {
		return
	}
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
}

func (s *Store) Open(uuid string) (*os.File, os.FileInfo, error) {
	path, err := s.Path(uuid)
	if err != nil {
		return nil, nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil, fs.ErrNotExist
	}
	return f, info, nil
}

func (s *Store) RemovalHeld() bool {
	_, err := os.Lstat(filepath.Join(s.root, RemovalHoldName))
	return err == nil
}

func (s *Store) Remove(uuid string) error {
	path, err := s.Path(uuid)
	if err != nil {
		return err
	}
	if s.RemovalHeld() {
		return ErrRemovalHeld
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("attachment blobstore: remove: %w", err)
	}
	return nil
}

// Walk visits only regular extensionless files at root/<matching shard>/<canonical uuid>.
func (s *Store) Walk(ctx context.Context, fn func(uuid string, mod time.Time) error) error {
	shards, err := os.ReadDir(s.root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("attachment blobstore: read root: %w", err)
	}
	for _, shard := range shards {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !shard.IsDir() || shard.Type()&fs.ModeSymlink != 0 || len(shard.Name()) != 2 {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(s.root, shard.Name()))
		if err != nil {
			continue
		}
		for _, entry := range entries {
			uuid := entry.Name()
			if !entry.Type().IsRegular() || !assetrefs.IsCanonicalUUID(uuid) || uuid[:2] != shard.Name() {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				continue
			}
			if err := fn(uuid, info.ModTime()); err != nil {
				return err
			}
		}
	}
	return nil
}

type Pending struct {
	mu sync.Mutex
	m  map[string]int
}

func NewPending() *Pending { return &Pending{m: map[string]int{}} }

func (p *Pending) Hold(uuid string) func() {
	p.mu.Lock()
	p.m[uuid]++
	p.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			p.mu.Lock()
			if p.m[uuid] <= 1 {
				delete(p.m, uuid)
			} else {
				p.m[uuid]--
			}
			p.mu.Unlock()
		})
	}
}

func (p *Pending) Held(uuid string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.m[uuid] > 0
}
