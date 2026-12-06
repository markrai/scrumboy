package validation

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"os"
	"testing"
)

func TestSelectPolicy(t *testing.T) {
	if _, ok := SelectPolicy(false).(InitialPolicy); !ok {
		t.Fatal("restricted policy must be the default")
	}
	if _, ok := SelectPolicy(true).(OpaquePolicy); !ok {
		t.Fatal("unrestricted policy must be independent")
	}
}

func TestOpaquePolicyAcceptsBytesWithoutRestrictiveParsing(t *testing.T) {
	for _, tc := range []struct {
		name string
		data []byte
		ext  string
	}{
		{"README", []byte("opaque"), ""},
		{"file.Custom", []byte{0, 1, 2, 255}, "custom"},
		{"malformed.pdf", []byte("not a PDF"), "pdf"},
		{"malformed.docx", []byte("not an OOXML package"), "docx"},
		{"malformed.png", []byte("not a PNG"), "png"},
		{"page.html", []byte("<!doctype html><p>fixture</p>"), "html"},
		{"script.sh", []byte("#!/bin/sh\n"), "sh"},
		{"archive.zip", []byte("not a ZIP"), "zip"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := writeValidationFile(t, tc.name, tc.data)
			got, err := SelectPolicy(true).Validate(context.Background(), path, tc.name, DefaultMaxBytes)
			if err != nil || got.ValidationProfile != "opaque-v1" || got.Extension != tc.ext || got.DetectedMediaType == "" {
				t.Fatalf("admission: %+v, %v", got, err)
			}
			actual, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(actual, tc.data) {
				t.Fatalf("file bytes changed: %v", err)
			}
			if _, err := SelectPolicy(false).Validate(context.Background(), path, tc.name, DefaultMaxBytes); err == nil {
				t.Fatal("restricted policy unexpectedly accepted opaque fixture")
			}
		})
	}
}

func TestOpaquePolicyRetainsByteAndContextLimits(t *testing.T) {
	p := SelectPolicy(true)
	path := writeValidationFile(t, "fixture.bin", []byte{0, 1, 2})
	for _, limit := range []int64{0, 2, HardMaxBytes + 1} {
		if _, err := p.Validate(context.Background(), path, "fixture.bin", limit); !errors.Is(err, ErrInvalid) {
			t.Fatalf("limit %d: %v", limit, err)
		}
	}
	if _, err := p.Validate(context.Background(), path, "fixture.bin", 3); err != nil {
		t.Fatal(err)
	}
	empty := writeValidationFile(t, "empty.bin", nil)
	if _, err := p.Validate(context.Background(), empty, "empty.bin", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty file: %v", err)
	}
	if _, err := p.Validate(context.Background(), t.TempDir(), "directory", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("directory: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := p.Validate(ctx, path, "fixture.bin", DefaultMaxBytes); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation: %v", err)
	}
}

func TestRestrictedPDFAndZIPSignatures(t *testing.T) {
	var empty, ordinary bytes.Buffer
	if err := zip.NewWriter(&empty).Close(); err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(&ordinary)
	w, err := zw.Create("fixture.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("fixture")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	zip64 := make([]byte, 56+20+22)
	binary.LittleEndian.PutUint32(zip64[0:4], 0x06064b50)
	binary.LittleEndian.PutUint64(zip64[4:12], 44)
	binary.LittleEndian.PutUint16(zip64[12:14], 45)
	binary.LittleEndian.PutUint16(zip64[14:16], 45)
	binary.LittleEndian.PutUint32(zip64[56:60], 0x07064b50)
	binary.LittleEndian.PutUint32(zip64[72:76], 1)
	binary.LittleEndian.PutUint32(zip64[76:80], 0x06054b50)
	binary.LittleEndian.PutUint16(zip64[84:86], 0xffff)
	binary.LittleEndian.PutUint16(zip64[86:88], 0xffff)
	binary.LittleEndian.PutUint32(zip64[88:92], 0xffffffff)
	binary.LittleEndian.PutUint32(zip64[92:96], 0xffffffff)
	if _, err := zip.NewReader(bytes.NewReader(zip64), int64(len(zip64))); err != nil {
		t.Fatalf("ZIP64 fixture: %v", err)
	}
	p := SelectPolicy(false)
	for _, tc := range []struct {
		name    string
		data    []byte
		profile string
	}{
		{"document.pdf", []byte("%PDF-1.7\n%%EOF\n"), "pdf-signature-v1"},
		{"empty.zip", empty.Bytes(), "zip-signature-v1"},
		{"ordinary.zip", ordinary.Bytes(), "zip-signature-v1"},
		{"empty64.zip", zip64, "zip-signature-v1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := writeValidationFile(t, tc.name, tc.data)
			got, err := p.Validate(context.Background(), path, tc.name, DefaultMaxBytes)
			if err != nil || got.ValidationProfile != tc.profile {
				t.Fatalf("admission: %+v, %v", got, err)
			}
			actual, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(actual, tc.data) {
				t.Fatalf("file bytes changed: %v", err)
			}
		})
	}
	for _, tc := range []struct {
		name string
		data []byte
	}{
		{"fake.pdf", []byte("not a PDF")},
		{"short.pdf", []byte("%PDF-")},
		{"fake.zip", []byte("not a ZIP")},
		{"short.zip", []byte("PK\x03\x04")},
		{"truncated.zip", ordinary.Bytes()[:ordinary.Len()-22]},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := writeValidationFile(t, tc.name, tc.data)
			if _, err := p.Validate(context.Background(), path, tc.name, DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
				t.Fatalf("admission: %v", err)
			}
		})
	}
}
