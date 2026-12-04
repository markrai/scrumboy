package validation

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/text/unicode/norm"
)

const (
	admissionPrefixBytes = 512
	zipEndRecordBytes    = 22
	zipEndSearchBytes    = zipEndRecordBytes + 65535
)

type OpaquePolicy struct{}

func SelectPolicy(allowAllTypes bool) Policy {
	if allowAllTypes {
		return OpaquePolicy{}
	}
	return InitialPolicy{}
}

func RestrictedExtensions() []string {
	return []string{"png", "jpg", "jpeg", "gif", "txt", "md", "csv", "docx", "xlsx", "pptx", "pdf", "zip"}
}

func filenameExtension(filename string) string {
	return norm.NFC.String(strings.ToLower(strings.TrimPrefix(filepath.Ext(filename), ".")))
}

func openAdmissionFile(ctx context.Context, path string, maxBytes int64) (*os.File, int64, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	if maxBytes <= 0 || maxBytes > HardMaxBytes {
		return nil, 0, fmt.Errorf("%w: invalid validation byte limit", ErrInvalid)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, 0, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxBytes {
		_ = f.Close()
		return nil, 0, fmt.Errorf("%w: invalid file size or type", ErrInvalid)
	}
	return f, info.Size(), nil
}

func admissionPrefix(ctx context.Context, f *os.File, size int64) ([]byte, error) {
	n := min(size, int64(admissionPrefixBytes))
	buf := make([]byte, int(n))
	if _, err := io.ReadFull(contextReader{ctx: ctx, r: f}, buf); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return buf, nil
}

func (OpaquePolicy) Validate(ctx context.Context, path, filename string, maxBytes int64) (Result, error) {
	f, size, err := openAdmissionFile(ctx, path, maxBytes)
	if err != nil {
		return Result{}, err
	}
	defer f.Close()
	prefix, err := admissionPrefix(ctx, f, size)
	if err != nil {
		return Result{}, err
	}
	return Result{
		DetectedMediaType: http.DetectContentType(prefix),
		Extension:         filenameExtension(filename),
		ValidationProfile: "opaque-v1",
	}, nil
}

func validatePDFSignature(ctx context.Context, path string, maxBytes int64) (Result, error) {
	f, size, err := openAdmissionFile(ctx, path, maxBytes)
	if err != nil {
		return Result{}, err
	}
	defer f.Close()
	p, err := admissionPrefix(ctx, f, size)
	if err != nil {
		return Result{}, err
	}
	if len(p) < 9 || !bytes.HasPrefix(p, []byte("%PDF-")) || p[5] < '1' || p[5] > '9' || p[6] != '.' || p[7] < '0' || p[7] > '9' || (p[8] != '\r' && p[8] != '\n') {
		return Result{}, fmt.Errorf("%w: missing PDF header", ErrInvalid)
	}
	return Result{DetectedMediaType: "application/pdf", Extension: "pdf", ValidationProfile: "pdf-signature-v1"}, nil
}

func validateZIPSignature(ctx context.Context, path string, maxBytes int64) (Result, error) {
	f, size, err := openAdmissionFile(ctx, path, maxBytes)
	if err != nil {
		return Result{}, err
	}
	defer f.Close()
	p, err := admissionPrefix(ctx, f, size)
	if err != nil {
		return Result{}, err
	}
	if size < zipEndRecordBytes || !(bytes.HasPrefix(p, []byte("PK\x03\x04")) || bytes.HasPrefix(p, []byte("PK\x05\x06")) || bytes.HasPrefix(p, []byte("PK\x06\x06"))) {
		return Result{}, fmt.Errorf("%w: missing ZIP signature", ErrInvalid)
	}
	n := min(size, int64(zipEndSearchBytes))
	tail := make([]byte, int(n))
	if _, err := f.ReadAt(tail, size-n); err != nil {
		return Result{}, err
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	for i := len(tail) - zipEndRecordBytes; i >= 0; i-- {
		if bytes.Equal(tail[i:i+4], []byte("PK\x05\x06")) && i+zipEndRecordBytes+int(binary.LittleEndian.Uint16(tail[i+20:i+22])) == len(tail) {
			return Result{DetectedMediaType: "application/zip", Extension: "zip", ValidationProfile: "zip-signature-v1"}, nil
		}
	}
	return Result{}, fmt.Errorf("%w: missing ZIP end signature", ErrInvalid)
}
