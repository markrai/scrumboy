package blobstore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestStorePreservesExactBytesAtExtensionlessPath(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	id := uuid.NewString()
	data := []byte{0, 1, 2, '\r', '\n', 0xff, 0x00}
	n, gotSHA, err := s.CreateExclusiveFrom(id, bytes.NewReader(data), 100)
	if err != nil {
		t.Fatal(err)
	}
	wantSHA := sha256.Sum256(data)
	if n != int64(len(data)) || gotSHA != hex.EncodeToString(wantSHA[:]) {
		t.Fatalf("write = %d %s", n, gotSHA)
	}
	path, err := s.Path(id)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Ext(path) != "" || filepath.Base(path) != id {
		t.Fatalf("path is not extensionless: %s", path)
	}
	f, info, err := s.Open(id)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(f)
	_ = f.Close()
	if !bytes.Equal(got, data) || info.Size() != int64(len(data)) {
		t.Fatalf("bytes changed: %x", got)
	}
	if _, _, err := s.CreateExclusiveFrom(id, bytes.NewReader(data), 100); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate: %v", err)
	}
}

func TestStoreRejectsEmptyAndOversizeAndHonorsRemovalHold(t *testing.T) {
	s, _ := New(t.TempDir())
	if _, _, err := s.CreateExclusiveFrom(uuid.NewString(), bytes.NewReader(nil), 2); !errors.Is(err, ErrEmpty) {
		t.Fatalf("empty: %v", err)
	}
	if _, _, err := s.CreateExclusiveFrom(uuid.NewString(), bytes.NewReader([]byte("abc")), 2); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("large: %v", err)
	}
	id := uuid.NewString()
	if _, _, err := s.CreateExclusiveFrom(id, bytes.NewReader([]byte("x")), 2); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.Root(), RemovalHoldName), []byte("hold"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.Remove(id); !errors.Is(err, ErrRemovalHeld) {
		t.Fatalf("held remove: %v", err)
	}
	f, _, err := s.Open(id)
	if err != nil {
		t.Fatal("held file was removed")
	}
	_ = f.Close()
}

func TestWalkSkipsMalformedNames(t *testing.T) {
	s, _ := New(t.TempDir())
	id := uuid.NewString()
	if _, _, err := s.CreateExclusiveFrom(id, bytes.NewReader([]byte("x")), 2); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filepath.Dir(mustPath(t, s, id)), id+".pdf"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	var got []string
	if err := s.Walk(context.Background(), func(id string, _ time.Time) error { got = append(got, id); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0] != id {
		t.Fatalf("walk = %v", got)
	}
}

func mustPath(t *testing.T, s *Store, id string) string {
	t.Helper()
	p, err := s.Path(id)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
