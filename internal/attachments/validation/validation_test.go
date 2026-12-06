package validation

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeValidationFile(t *testing.T, name string, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestInitialPolicyTextCSVAndPDFSignature(t *testing.T) {
	p := InitialPolicy{}
	for _, tc := range []struct {
		name  string
		data  []byte
		media string
	}{
		{"notes.txt", []byte("hello\nworld"), "text/plain"},
		{"notes.md", []byte("# heading\n\ntext"), "text/markdown"},
		{"table.csv", []byte("a,b\n1,2\n"), "text/csv"},
	} {
		path := writeValidationFile(t, tc.name, tc.data)
		got, err := p.Validate(context.Background(), path, tc.name, DefaultMaxBytes)
		if err != nil || got.DetectedMediaType != tc.media {
			t.Errorf("%s = %+v, %v", tc.name, got, err)
		}
	}
	for _, bad := range []struct {
		name string
		data []byte
	}{
		{"script.txt", []byte("#!/bin/sh\necho bad")},
		{"page.txt", []byte("<!doctype html><html></html>")},
		{"binary.txt", []byte{'a', 0, 'b'}},
		{"archive.zip", []byte("PK\x03\x04")},
	} {
		path := writeValidationFile(t, bad.name, bad.data)
		if _, err := p.Validate(context.Background(), path, bad.name, DefaultMaxBytes); err == nil {
			t.Errorf("accepted %s", bad.name)
		}
	}
	pdf := writeValidationFile(t, "file.pdf", []byte("%PDF-1.7\n%%EOF"))
	got, err := p.Validate(context.Background(), pdf, "file.pdf", DefaultMaxBytes)
	if err != nil || got.DetectedMediaType != "application/pdf" || got.ValidationProfile != "pdf-signature-v1" {
		t.Fatalf("pdf: %+v, %v", got, err)
	}
}

func TestInitialPolicyValidatesImageBytesWithoutRewriting(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	path := writeValidationFile(t, "pixel.png", b.Bytes())
	before, _ := os.ReadFile(path)
	got, err := (InitialPolicy{}).Validate(context.Background(), path, "pixel.png", DefaultMaxBytes)
	if err != nil || got.Extension != "png" {
		t.Fatalf("validate = %+v, %v", got, err)
	}
	after, _ := os.ReadFile(path)
	if !bytes.Equal(before, after) {
		t.Fatal("validator rewrote image")
	}
	if _, err := (InitialPolicy{}).Validate(context.Background(), path, "pixel.jpg", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("mismatch: %v", err)
	}
}

func ooxmlBytes(t *testing.T, ext string, additions map[string]string) []byte {
	t.Helper()
	p := ooxmlProfile[ext]
	entries := map[string]string{
		"[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="` + contentTypesNS + `"><Default Extension="rels" ContentType="` + relationshipContent + `"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/` + p.requiredPart + `" ContentType="` + p.contentType + `"/></Types>`,
		"_rels/.rels":         `<?xml version="1.0"?><Relationships xmlns="` + relationshipsNS + `"><Relationship Id="rId1" Type="` + officeDocumentRelType + `" Target="` + p.requiredPart + `"/></Relationships>`,
		p.requiredPart:        `<?xml version="1.0"?><` + p.rootLocal + ` xmlns="` + p.rootNS + `"></` + p.rootLocal + `>`,
	}
	for k, v := range additions {
		entries[k] = v
	}
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestInitialPolicyConservativeOOXMLSubset(t *testing.T) {
	for _, ext := range []string{"docx", "xlsx", "pptx"} {
		data := ooxmlBytes(t, ext, nil)
		path := writeValidationFile(t, "document."+ext, data)
		got, err := (InitialPolicy{}).Validate(context.Background(), path, "document."+ext, DefaultMaxBytes)
		if err != nil || got.Extension != ext || got.ValidationProfile != "ooxml-conservative-v1" {
			t.Errorf("%s = %+v, %v", ext, got, err)
		}
	}
	macro := ooxmlBytes(t, "docx", map[string]string{"word/vbaProject.bin": "macro"})
	path := writeValidationFile(t, "macro.docx", macro)
	if _, err := (InitialPolicy{}).Validate(context.Background(), path, "macro.docx", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("macro: %v", err)
	}
	external := ooxmlBytes(t, "docx", map[string]string{"word/_rels/document.xml.rels": `<Relationships xmlns="` + relationshipsNS + `"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.test"/></Relationships>`})
	path = writeValidationFile(t, "external.docx", external)
	if _, err := (InitialPolicy{}).Validate(context.Background(), path, "external.docx", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("external: %v", err)
	}

	for name, additions := range map[string]map[string]string{
		"traversal": {"../payload.xml": `<root/>`},
		"dtd":       {"word/styles.xml": `<!DOCTYPE root [<!ENTITY x SYSTEM "file:///etc/passwd">]><root>&x;</root>`},
		"embedded":  {"word/embeddings/object.dat": "opaque"},
	} {
		data := ooxmlBytes(t, "docx", additions)
		path := writeValidationFile(t, name+".docx", data)
		if _, err := (InitialPolicy{}).Validate(context.Background(), path, name+".docx", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}

	docx := ooxmlBytes(t, "docx", nil)
	path = writeValidationFile(t, "mismatch.xlsx", docx)
	if _, err := (InitialPolicy{}).Validate(context.Background(), path, "mismatch.xlsx", DefaultMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("package/extension mismatch: %v", err)
	}
}

func TestInitialPolicyAcceptsLibraryGeneratedOOXMLFixtures(t *testing.T) {
	for _, ext := range []string{"docx", "xlsx", "pptx"} {
		name := "valid." + ext
		path := filepath.Join("testdata", name)
		if ext == "pptx" {
			// python-pptx carries an optional opaque printer-settings part from its
			// template. Remove that optional relationship to produce a valid package
			// within the deliberately narrower, no-opaque-binary compatibility subset.
			path = conservativePPTXFixture(t, path)
		}
		got, err := (InitialPolicy{}).Validate(context.Background(), path, name, DefaultMaxBytes)
		if err != nil || got.Extension != ext || got.ValidationProfile != "ooxml-conservative-v1" {
			t.Errorf("%s = %+v, %v", name, got, err)
		}
	}
}

func conservativePPTXFixture(t *testing.T, fixture string) string {
	t.Helper()
	zr, err := zip.OpenReader(fixture)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for _, entry := range zr.File {
		if entry.Name == "ppt/printerSettings/printerSettings1.bin" {
			continue
		}
		r, err := entry.Open()
		if err != nil {
			t.Fatal(err)
		}
		body := new(bytes.Buffer)
		if _, err := body.ReadFrom(r); err != nil {
			r.Close()
			t.Fatal(err)
		}
		r.Close()
		data := body.String()
		if entry.Name == "[Content_Types].xml" {
			data = strings.Replace(data, `<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.presentationml.printerSettings"/>`, "", 1)
		}
		if entry.Name == "ppt/_rels/presentation.xml.rels" {
			data = strings.Replace(data, `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/printerSettings" Target="printerSettings/printerSettings1.bin"/>`, "", 1)
		}
		w, err := zw.CreateHeader(&zip.FileHeader{Name: entry.Name, Method: zip.Deflate})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return writeValidationFile(t, "conservative.pptx", out.Bytes())
}

func TestInitialPolicyBoundsCSVAllocationAndHonorsCancellation(t *testing.T) {
	oversizedField := bytes.Repeat([]byte{'a'}, maxCSVFieldBytes+1)
	path := writeValidationFile(t, "wide.csv", append(oversizedField, '\n'))
	if _, err := (InitialPolicy{}).Validate(context.Background(), path, "wide.csv", HardMaxBytes); !errors.Is(err, ErrInvalid) {
		t.Fatalf("oversized CSV field: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	path = writeValidationFile(t, "cancel.txt", []byte("text"))
	if _, err := (InitialPolicy{}).Validate(ctx, path, "cancel.txt", DefaultMaxBytes); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled validation: %v", err)
	}
}
