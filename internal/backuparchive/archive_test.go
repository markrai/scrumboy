package backuparchive

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strings"
	"testing"
	"time"

	"scrumboy/internal/store"
	"scrumboy/internal/version"
)

const (
	idA = "11111111-1111-4111-8111-111111111111"
	idB = "22222222-2222-4222-9222-222222222222"
	idC = "33333333-3333-4333-a333-333333333333"
)

func assetFor(id, mime string, data []byte) store.AssetExport {
	sum := sha256.Sum256(data)
	return store.AssetExport{ID: id, MimeType: mime, SizeBytes: int64(len(data)), Width: 1, Height: 1, SHA256: hex.EncodeToString(sum[:])}
}

func TestArchive15StreamsOpaqueAttachmentAndRejectsItIn14(t *testing.T) {
	body := []byte{0x00, 0x01, 0xfe, 0xff, 'x'}
	sum := sha256.Sum256(body)
	attachment := store.AttachmentExport{
		ID: idA, Filename: "opaque", DetectedMediaType: "application/octet-stream",
		FileExtension: "", ValidationProfile: "future-opaque-v1", SizeBytes: int64(len(body)),
		SHA256: hex.EncodeToString(sum[:]), UploaderPublicID: "historical-user",
		UploaderName: "Former User", CreatedAt: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
		UpdatedAt: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
	}
	historicalBody := []byte("historical metadata")
	historicalSum := sha256.Sum256(historicalBody)
	historical := store.AttachmentExport{
		ID: idB, Filename: "legacy-report.txt", DetectedMediaType: "application/octet-stream",
		FileExtension: "pdf", ValidationProfile: "historical-v1", SizeBytes: int64(len(historicalBody)),
		SHA256: hex.EncodeToString(historicalSum[:]), UploaderPublicID: "historical-user",
		UploaderName: "Former User", CreatedAt: attachment.CreatedAt, UpdatedAt: attachment.UpdatedAt,
	}
	data := &store.ExportData{Version: version.ArchiveExportFormatVersion, ExportedAt: time.Now().UTC(), Mode: "full", Scope: "project",
		Projects: []store.ProjectExport{{Slug: "one", Name: "One", Attachments: []store.AttachmentExport{attachment, historical}}}}
	var buf bytes.Buffer
	w := NewWriter(&buf)
	if err := w.WriteManifest(data); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteAttachment(attachment, bytes.NewReader(body)); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteAttachment(historical, bytes.NewReader(historicalBody)); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	arch, err := open(buf.Bytes(), DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	r, err := arch.OpenAttachment(idA)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(r)
	_ = r.Close()
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("read = %x, %v", got, err)
	}
	r, err = arch.OpenAttachment(idB)
	if err != nil {
		t.Fatal(err)
	}
	got, err = io.ReadAll(r)
	_ = r.Close()
	if err != nil || !bytes.Equal(got, historicalBody) {
		t.Fatalf("historical read = %x, %v", got, err)
	}

	data.Version = version.PreviousArchiveExportFormatVersion
	buf.Reset()
	w = NewWriter(&buf)
	_ = w.WriteManifest(data)
	_ = w.WriteAttachment(attachment, bytes.NewReader(body))
	_ = w.WriteAttachment(historical, bytes.NewReader(historicalBody))
	_ = w.Close()
	if _, err := open(buf.Bytes(), DefaultLimits); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("1.4 attachment archive: %v", err)
	}
}

func TestArchiveReaderContinuesToAccept13And14(t *testing.T) {
	for _, v := range []string{version.LegacyArchiveExportFormatVersion, version.PreviousArchiveExportFormatVersion} {
		f := newFixture()
		f.data.Version = v
		if _, err := open(f.write(t), DefaultLimits); err != nil {
			t.Fatalf("version %s: %v", v, err)
		}
	}
}

func TestDefaultCapacityCalculationMatchesDocumentedWorstCase(t *testing.T) {
	limits := LimitsForProjectBudget(1 << 30)
	if limits.MaxTotalBytes != 1_140_850_688 || limits.MaxArchiveBytes != 1_265_433_600 ||
		limits.MaxEntries != 500_000 || limits.MaxManifestBytes != 64<<20 ||
		limits.MaxCentralDirectoryBytes != 64<<20 {
		t.Fatalf("default limits = %+v", limits)
	}
	hard := LimitsForProjectBudget(0)
	if hard.MaxArchiveBytes != 10_929_110_016 {
		t.Fatalf("hard archive bytes = %d", hard.MaxArchiveBytes)
	}
}

type fixture struct {
	data   *store.ExportData
	blobs  map[string][]byte
	assets []store.AssetExport
}

func newFixture() fixture {
	blobs := map[string][]byte{idA: []byte("png-bytes-a"), idB: []byte("jpeg-bytes-b"), idC: []byte("gif-bytes-c")}
	a := assetFor(idA, "image/png", blobs[idA])
	b := assetFor(idB, "image/jpeg", blobs[idB])
	c := assetFor(idC, "image/gif", blobs[idC])
	data := &store.ExportData{
		Version:    "1.3",
		ExportedAt: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
		Mode:       "full",
		Scope:      "full",
		Projects: []store.ProjectExport{
			{Name: "One", Slug: "one", Todos: []store.TodoExport{}, Tags: []store.TagExport{}, Assets: []store.AssetExport{a, b}},
			{Name: "Two", Slug: "two", Todos: []store.TodoExport{}, Tags: []store.TagExport{}, Assets: []store.AssetExport{c}},
		},
	}
	return fixture{data: data, blobs: blobs, assets: []store.AssetExport{a, b, c}}
}

func (f fixture) write(t testing.TB) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := NewWriter(&buf)
	if err := w.WriteManifest(f.data); err != nil {
		t.Fatal(err)
	}
	for _, a := range f.assets {
		if err := w.WriteAsset(a, bytes.NewReader(f.blobs[a.ID])); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func open(b []byte, lim Limits) (*Archive, error) {
	return Open(bytes.NewReader(b), int64(len(b)), lim)
}

type rawEntry struct {
	name   string
	data   []byte
	method uint16
	mode   fs.FileMode
	flags  uint16
	size   uint64 // header override (0 = actual)
}

// rawZip builds archives with arbitrary (possibly hostile) entries.
func rawZip(t testing.TB, entries []rawEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		h := &zip.FileHeader{Name: e.name, Method: e.method, Flags: e.flags}
		if e.mode != 0 {
			h.SetMode(e.mode)
		}
		var w io.Writer
		var err error
		if e.size != 0 {
			h.CompressedSize64 = uint64(len(e.data))
			h.UncompressedSize64 = e.size
			h.CRC32 = 0
			w, err = zw.CreateRaw(h)
		} else {
			w, err = zw.CreateHeader(h)
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(e.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func findZIPDirectoryEnd(t testing.TB, archive []byte) int {
	t.Helper()
	for i := len(archive) - zipDirectoryEndLen; i >= 0; i-- {
		if binary.LittleEndian.Uint32(archive[i:i+4]) == zipDirectoryEndSig {
			return i
		}
	}
	t.Fatal("end of central directory not found")
	return -1
}

// canonicalZIP64Envelope rewrites the end records of an ordinary Go ZIP into
// the fixed ZIP64 layout emitted by archive/zip for a large archive.
func canonicalZIP64Envelope(t testing.TB, archive []byte) []byte {
	t.Helper()
	end := findZIPDirectoryEnd(t, archive)
	eocd := archive[end : end+zipDirectoryEndLen]
	recordsOnDisk := binary.LittleEndian.Uint16(eocd[8:10])
	records := binary.LittleEndian.Uint16(eocd[10:12])
	directorySize := binary.LittleEndian.Uint32(eocd[12:16])
	directoryOffset := binary.LittleEndian.Uint32(eocd[16:20])

	out := append([]byte(nil), archive[:end]...)
	zip64Offset := len(out)
	end64 := make([]byte, zipDirectory64EndLen)
	binary.LittleEndian.PutUint32(end64[:4], zipDirectory64EndSig)
	binary.LittleEndian.PutUint64(end64[4:12], 44)
	binary.LittleEndian.PutUint16(end64[12:14], 45)
	binary.LittleEndian.PutUint16(end64[14:16], 45)
	binary.LittleEndian.PutUint64(end64[24:32], uint64(recordsOnDisk))
	binary.LittleEndian.PutUint64(end64[32:40], uint64(records))
	binary.LittleEndian.PutUint64(end64[40:48], uint64(directorySize))
	binary.LittleEndian.PutUint64(end64[48:56], uint64(directoryOffset))
	out = append(out, end64...)

	locator := make([]byte, zipDirectory64LocLen)
	binary.LittleEndian.PutUint32(locator[:4], zipDirectory64LocSig)
	binary.LittleEndian.PutUint64(locator[8:16], uint64(zip64Offset))
	binary.LittleEndian.PutUint32(locator[16:20], 1)
	out = append(out, locator...)

	classic := append([]byte(nil), eocd...)
	binary.LittleEndian.PutUint16(classic[8:10], 0xffff)
	binary.LittleEndian.PutUint16(classic[10:12], 0xffff)
	binary.LittleEndian.PutUint32(classic[12:16], 0xffffffff)
	binary.LittleEndian.PutUint32(classic[16:20], 0xffffffff)
	return append(out, classic...)
}

func manifestJSON(t testing.TB, data any) []byte {
	b, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestRoundTripAndDeterminism(t *testing.T) {
	f := newFixture()
	b := f.write(t)
	if !bytes.Equal(b, f.write(t)) {
		t.Fatal("writer output is not deterministic")
	}
	a, err := open(b, DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	if len(a.Assets) != 3 || a.ProjectOf[idC] != 1 || a.Data.Projects[0].Name != "One" {
		t.Fatalf("archive %+v", a.Assets)
	}
	for id, want := range f.blobs {
		got, err := a.ReadAsset(id)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("asset %s: %v", id, err)
		}
	}
}

func TestWriterRejectsChangedBytes(t *testing.T) {
	f := newFixture()
	w := NewWriter(io.Discard)
	if err := w.WriteManifest(f.data); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteAsset(f.assets[0], strings.NewReader("tampered")); !errors.Is(err, ErrChecksum) {
		t.Fatalf("err = %v", err)
	}
}

func TestOpenRejectsHostileStructure(t *testing.T) {
	f := newFixture()
	good := manifestJSON(t, f.data)
	assetEntries := func() []rawEntry {
		var out []rawEntry
		for _, a := range f.assets {
			ext, _ := store.AssetExtensionForMIME(a.MimeType)
			out = append(out, rawEntry{name: AssetEntryName(a.ID, ext), data: f.blobs[a.ID]})
		}
		return out
	}
	with := func(extra ...rawEntry) []byte {
		return rawZip(t, append(append([]rawEntry{{name: ManifestName, data: good}}, assetEntries()...), extra...))
	}
	v12 := *f.data
	v12.Version = "1.2"
	unknown := strings.Replace(string(good), `"version":"1.3"`, `"version":"1.3","evil":true`, 1)
	reused := newFixture()
	reused.data.Projects[1].Assets = []store.AssetExport{reused.assets[0]}
	badMime := newFixture()
	badMime.data.Projects[1].Assets[0].MimeType = "image/png"

	cases := map[string][]byte{
		"not a zip":                  []byte("not a zip at all"),
		"path traversal":             with(rawEntry{name: "../evil.png", data: []byte("x")}),
		"absolute path":              with(rawEntry{name: "/abs/" + idA + ".png", data: []byte("x")}),
		"nested traversal":           with(rawEntry{name: "assets/../../x.png", data: []byte("x")}),
		"backslash":                  with(rawEntry{name: `assets\` + idA + ".png", data: []byte("x")}),
		"uppercase id":               with(rawEntry{name: "assets/" + strings.ToUpper("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa") + ".png", data: []byte("x")}),
		"svg entry":                  with(rawEntry{name: "assets/" + idA + ".svg", data: []byte("x")}),
		"duplicate entry":            with(rawEntry{name: "assets/" + idA + ".png", data: []byte("x")}),
		"duplicate manifest":         with(rawEntry{name: ManifestName, data: good}),
		"duplicate directory":        with(rawEntry{name: assetsDir, mode: fs.ModeDir | 0o755}, rawEntry{name: assetsDir, mode: fs.ModeDir | 0o755}),
		"symlink entry":              with(rawEntry{name: "assets/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png", data: []byte("x"), mode: fs.ModeSymlink | 0o777}),
		"encrypted entry":            with(rawEntry{name: "assets/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png", data: []byte("x"), flags: 1}),
		"unknown method":             with(rawEntry{name: "assets/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png", data: []byte("x"), method: 99, size: 1}),
		"unknown top-level entry":    with(rawEntry{name: "readme.txt", data: []byte("x")}),
		"missing manifest":           rawZip(t, assetEntries()),
		"manifest unknown field":     rawZip(t, append([]rawEntry{{name: ManifestName, data: []byte(unknown)}}, assetEntries()...)),
		"manifest version 1.2":       rawZip(t, append([]rawEntry{{name: ManifestName, data: manifestJSON(t, &v12)}}, assetEntries()...)),
		"entry without manifest row": with(rawEntry{name: "assets/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png", data: []byte("x")}),
		"manifest row without entry": rawZip(t, append([]rawEntry{{name: ManifestName, data: good}}, assetEntries()[:2]...)),
		"mime/extension mismatch":    rawZip(t, append([]rawEntry{{name: ManifestName, data: manifestJSON(t, badMime.data)}}, assetEntries()...)),
		"id reused across projects":  rawZip(t, append([]rawEntry{{name: ManifestName, data: manifestJSON(t, reused.data)}}, assetEntries()[:2]...)),
	}
	for name, b := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := open(b, DefaultLimits); !errors.Is(err, ErrInvalidArchive) {
				t.Fatalf("err = %v", err)
			}
		})
	}
	tooMany := make([]rawEntry, 0, 6)
	tooMany = append(tooMany, rawEntry{name: ManifestName, data: good})
	tooMany = append(tooMany, assetEntries()...)
	lim := DefaultLimits
	lim.MaxEntries = 3
	if _, err := open(rawZip(t, tooMany), lim); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("too many entries: %v", err)
	}
}

func TestOpenPreflightsCentralDirectoryResourceClaims(t *testing.T) {
	makeEntries := func(count int) []rawEntry {
		entries := make([]rawEntry, count)
		for i := range entries {
			entries[i] = rawEntry{name: fmt.Sprintf("entry-%d", i), data: []byte("x")}
		}
		return entries
	}
	t.Run("forged low classic count cannot hide entries", func(t *testing.T) {
		archive := rawZip(t, makeEntries(4))
		end := findZIPDirectoryEnd(t, archive)
		binary.LittleEndian.PutUint16(archive[end+8:end+10], 1)
		binary.LittleEndian.PutUint16(archive[end+10:end+12], 1)
		lim := DefaultLimits
		lim.MaxEntries = 3
		_, err := open(archive, lim)
		if !errors.Is(err, ErrInvalidArchive) || !strings.Contains(err.Error(), "too many entries") {
			t.Fatalf("forged count error = %v", err)
		}
	})

	t.Run("declared and actual count must agree", func(t *testing.T) {
		archive := rawZip(t, makeEntries(2))
		end := findZIPDirectoryEnd(t, archive)
		binary.LittleEndian.PutUint16(archive[end+8:end+10], 1)
		binary.LittleEndian.PutUint16(archive[end+10:end+12], 1)
		_, err := open(archive, DefaultLimits)
		if !errors.Is(err, ErrInvalidArchive) || !strings.Contains(err.Error(), "entry count mismatch") {
			t.Fatalf("count mismatch error = %v", err)
		}
	})

	t.Run("zip64 count is rejected before directory materialization", func(t *testing.T) {
		archive := syntheticZIP64End(uint64(maxArchiveEntries+1), 0)
		_, err := open(archive, DefaultLimits)
		if !errors.Is(err, ErrInvalidArchive) || !strings.Contains(err.Error(), "too many entries") {
			t.Fatalf("ZIP64 count error = %v", err)
		}
	})

	t.Run("central directory bytes have an independent ceiling", func(t *testing.T) {
		archive := syntheticZIP64End(1, uint64(maxCentralDirectoryBytes+1))
		_, err := open(archive, DefaultLimits)
		if !errors.Is(err, ErrInvalidArchive) || !strings.Contains(err.Error(), "central directory exceeds") {
			t.Fatalf("ZIP64 directory size error = %v", err)
		}
	})
}

func TestOpenRequiresCanonicalZIPDirectoryLayout(t *testing.T) {
	oneEntry := func(t testing.TB) []byte {
		return rawZip(t, []rawEntry{{name: "entry", data: []byte("x")}})
	}
	assertInvalid := func(t *testing.T, archive []byte, contains string) {
		t.Helper()
		_, err := open(archive, DefaultLimits)
		if !errors.Is(err, ErrInvalidArchive) || !strings.Contains(err.Error(), contains) {
			t.Fatalf("error = %v, want invalid archive containing %q", err, contains)
		}
	}

	t.Run("classic declared offset must identify the physical directory", func(t *testing.T) {
		archive := oneEntry(t)
		end := findZIPDirectoryEnd(t, archive)
		offset := binary.LittleEndian.Uint32(archive[end+16 : end+20])
		binary.LittleEndian.PutUint32(archive[end+16:end+20], offset-1)
		assertInvalid(t, archive, "central directory bounds")
	})

	t.Run("archive zip alternate classic location is rejected", func(t *testing.T) {
		archive := oneEntry(t)
		end := findZIPDirectoryEnd(t, archive)
		offset := int(binary.LittleEndian.Uint32(archive[end+16 : end+20]))
		directorySize := int(binary.LittleEndian.Uint32(archive[end+12 : end+16]))
		prefix := make([]byte, offset+directorySize)
		copy(prefix[offset:], archive[offset:offset+directorySize])
		ambiguous := append(prefix, archive...)
		if _, err := zip.NewReader(bytes.NewReader(ambiguous), int64(len(ambiguous))); err != nil {
			t.Fatalf("fixture does not exercise archive/zip alternate location: %v", err)
		}
		assertInvalid(t, ambiguous, "central directory bounds")
	})

	t.Run("disk fields and per-disk count must be consistent", func(t *testing.T) {
		for name, mutate := range map[string]func([]byte, int){
			"archive disk":    func(b []byte, end int) { binary.LittleEndian.PutUint16(b[end+4:end+6], 1) },
			"directory disk":  func(b []byte, end int) { binary.LittleEndian.PutUint16(b[end+6:end+8], 1) },
			"records on disk": func(b []byte, end int) { binary.LittleEndian.PutUint16(b[end+8:end+10], 0) },
		} {
			t.Run(name, func(t *testing.T) {
				archive := oneEntry(t)
				mutate(archive, findZIPDirectoryEnd(t, archive))
				assertInvalid(t, archive, "zip archive")
			})
		}
	})

	t.Run("epilogue is rejected", func(t *testing.T) {
		assertInvalid(t, append(oneEntry(t), []byte("trailing")...), "zip archive")
	})

	t.Run("truncated later end record cannot fall back to an earlier record", func(t *testing.T) {
		fakeEnd := make([]byte, zipDirectoryEndLen)
		binary.LittleEndian.PutUint32(fakeEnd[:4], zipDirectoryEndSig)
		binary.LittleEndian.PutUint16(fakeEnd[20:22], 1)
		assertInvalid(t, append(oneEntry(t), fakeEnd...), "zip archive")
	})
}

func TestOpenRequiresCanonicalZIP64Metadata(t *testing.T) {
	valid := canonicalZIP64Envelope(t, newFixture().write(t))
	for _, archiveVersion := range []string{
		version.LegacyArchiveExportFormatVersion,
		version.PreviousArchiveExportFormatVersion,
		version.ArchiveExportFormatVersion,
	} {
		f := newFixture()
		f.data.Version = archiveVersion
		if _, err := open(canonicalZIP64Envelope(t, f.write(t)), DefaultLimits); err != nil {
			t.Fatalf("version %s in canonical ZIP64 envelope: %v", archiveVersion, err)
		}
	}

	positions := func(t testing.TB, archive []byte) (end64, locator, end int) {
		t.Helper()
		end = findZIPDirectoryEnd(t, archive)
		locator = end - zipDirectory64LocLen
		end64 = int(binary.LittleEndian.Uint64(archive[locator+8 : locator+16]))
		return
	}
	assertInvalid := func(t *testing.T, archive []byte, contains string) {
		t.Helper()
		_, err := open(archive, DefaultLimits)
		if !errors.Is(err, ErrInvalidArchive) || !strings.Contains(err.Error(), contains) {
			t.Fatalf("error = %v, want invalid archive containing %q", err, contains)
		}
	}

	t.Run("archive zip alternate zip64 location is rejected", func(t *testing.T) {
		archive := append([]byte(nil), valid...)
		end64, locator, _ := positions(t, archive)
		offset := int(binary.LittleEndian.Uint64(archive[end64+48 : end64+56]))
		directorySize := int(binary.LittleEndian.Uint64(archive[end64+40 : end64+48]))
		prefix := make([]byte, offset+directorySize)
		copy(prefix[offset:], archive[offset:offset+directorySize])
		ambiguous := append(prefix, archive...)
		newLocator := locator + len(prefix)
		binary.LittleEndian.PutUint64(ambiguous[newLocator+8:newLocator+16], uint64(end64+len(prefix)))
		if _, err := zip.NewReader(bytes.NewReader(ambiguous), int64(len(ambiguous))); err != nil {
			t.Fatalf("fixture does not exercise archive/zip alternate ZIP64 location: %v", err)
		}
		assertInvalid(t, ambiguous, "central directory bounds")
	})

	t.Run("record is adjacent to locator", func(t *testing.T) {
		archive := append([]byte(nil), valid...)
		_, locator, _ := positions(t, archive)
		archive = append(archive[:locator], append([]byte{0}, archive[locator:]...)...)
		if _, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive))); err != nil {
			t.Fatalf("fixture does not exercise archive/zip nonadjacent ZIP64 records: %v", err)
		}
		assertInvalid(t, archive, "zip archive")
	})

	for name, mutate := range map[string]func([]byte, int, int, int){
		"fixed record size": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint64(b[end64+4:end64+12], 45)
		},
		"zip64 disk": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint32(b[end64+16:end64+20], 1)
		},
		"zip64 directory disk": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint32(b[end64+20:end64+24], 1)
		},
		"zip64 per-disk count": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint64(b[end64+24:end64+32], 0)
		},
		"locator disk": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint32(b[locator+4:locator+8], 1)
		},
		"locator disk count": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint32(b[locator+16:locator+20], 2)
		},
		"classic count disagreement": func(b []byte, end64, locator, end int) {
			binary.LittleEndian.PutUint16(b[end+8:end+10], 1)
			binary.LittleEndian.PutUint16(b[end+10:end+12], 1)
		},
		"classic size disagreement": func(b []byte, end64, locator, end int) {
			size := binary.LittleEndian.Uint64(b[end64+40 : end64+48])
			binary.LittleEndian.PutUint32(b[end+12:end+16], uint32(size-1))
		},
		"classic offset disagreement": func(b []byte, end64, locator, end int) {
			offset := binary.LittleEndian.Uint64(b[end64+48 : end64+56])
			binary.LittleEndian.PutUint32(b[end+16:end+20], uint32(offset-1))
		},
	} {
		t.Run(name, func(t *testing.T) {
			archive := append([]byte(nil), valid...)
			end64, locator, end := positions(t, archive)
			mutate(archive, end64, locator, end)
			assertInvalid(t, archive, "zip archive")
		})
	}
}

func syntheticZIP64End(records, directoryBytes uint64) []byte {
	archive := make([]byte, zipDirectory64EndLen+zipDirectory64LocLen+zipDirectoryEndLen)
	end64 := archive[:zipDirectory64EndLen]
	binary.LittleEndian.PutUint32(end64[:4], zipDirectory64EndSig)
	binary.LittleEndian.PutUint64(end64[4:12], 44)
	binary.LittleEndian.PutUint64(end64[24:32], records)
	binary.LittleEndian.PutUint64(end64[32:40], records)
	binary.LittleEndian.PutUint64(end64[40:48], directoryBytes)

	locator := archive[zipDirectory64EndLen : zipDirectory64EndLen+zipDirectory64LocLen]
	binary.LittleEndian.PutUint32(locator[:4], zipDirectory64LocSig)
	binary.LittleEndian.PutUint64(locator[8:16], 0)
	binary.LittleEndian.PutUint32(locator[16:20], 1)

	end := archive[zipDirectory64EndLen+zipDirectory64LocLen:]
	binary.LittleEndian.PutUint32(end[:4], zipDirectoryEndSig)
	binary.LittleEndian.PutUint16(end[8:10], 0xffff)
	binary.LittleEndian.PutUint16(end[10:12], 0xffff)
	binary.LittleEndian.PutUint32(end[12:16], 0xffffffff)
	binary.LittleEndian.PutUint32(end[16:20], 0xffffffff)
	return archive
}

// BenchmarkOpenArchiveEntryMetadata is intended for TITAN qualification with
// `go test ./internal/backuparchive -run '^$' -bench BenchmarkOpenArchiveEntryMetadata -benchmem -benchtime=1x`.
// It isolates allocations made by Scrumboy's central-directory preflight and archive/zip's
// metadata materialization at realistic aggregate entry counts. The generated entries are not a
// valid Scrumboy manifest, so it deliberately does not measure successful manifest/blob validation
// or archive-construction memory and is not part of ordinary test execution.
func BenchmarkOpenArchiveEntryMetadata(b *testing.B) {
	for _, entries := range []int{100_000, maxArchiveEntries} {
		b.Run(fmt.Sprintf("entries_%d", entries), func(b *testing.B) {
			var buf bytes.Buffer
			zw := zip.NewWriter(&buf)
			for i := 0; i < entries; i++ {
				w, err := zw.CreateHeader(&zip.FileHeader{Name: fmt.Sprintf("entry-%06d", i), Method: zip.Store})
				if err != nil {
					b.Fatal(err)
				}
				if _, err := w.Write(nil); err != nil {
					b.Fatal(err)
				}
			}
			if err := zw.Close(); err != nil {
				b.Fatal(err)
			}
			archive := buf.Bytes()
			lim := DefaultLimits
			lim.MaxEntries = entries
			b.ReportAllocs()
			b.SetBytes(int64(len(archive)))
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if _, err := open(archive, lim); !errors.Is(err, ErrInvalidArchive) {
					b.Fatalf("open error = %v", err)
				}
			}
		})
	}
}

type successfulArchiveWorkload struct {
	path string
	size int64
	ids  []string
}

func buildSuccessfulAttachmentArchive(b *testing.B, projects, attachmentCount, attachmentBytes int) successfulArchiveWorkload {
	b.Helper()
	if projects <= 0 || attachmentCount <= 0 || attachmentCount%projects != 0 {
		b.Fatal("invalid successful archive workload dimensions")
	}
	if attachmentBytes < 4 {
		b.Fatal("unique attachment payloads need at least four bytes")
	}
	payload := bytes.Repeat([]byte{0xa5}, attachmentBytes)
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	data := &store.ExportData{
		Version:    version.ArchiveExportFormatVersion,
		ExportedAt: now,
		Mode:       "full",
		Scope:      "full",
		Projects:   make([]store.ProjectExport, projects),
	}
	if projects == 1 {
		data.Scope = "project"
	}
	for i := range data.Projects {
		data.Projects[i] = store.ProjectExport{
			Slug:        fmt.Sprintf("benchmark-%d", i),
			Name:        fmt.Sprintf("Benchmark %d", i),
			CreatedAt:   now,
			UpdatedAt:   now,
			Todos:       []store.TodoExport{},
			Tags:        []store.TagExport{},
			Attachments: make([]store.AttachmentExport, 0, attachmentCount/projects),
		}
	}
	ids := make([]string, 0, attachmentCount)
	for i := 0; i < attachmentCount; i++ {
		id := fmt.Sprintf("00000000-0000-4000-8000-%012x", i+1)
		binary.LittleEndian.PutUint32(payload, uint32(i+1))
		sum := sha256.Sum256(payload)
		attachment := store.AttachmentExport{
			ID:                id,
			Filename:          fmt.Sprintf("opaque-%d", i+1),
			DetectedMediaType: "application/octet-stream",
			ValidationProfile: "qualification-opaque-v1",
			SizeBytes:         int64(attachmentBytes),
			SHA256:            hex.EncodeToString(sum[:]),
			UploaderPublicID:  "qualification-user",
			UploaderName:      "Qualification User",
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		project := i * projects / attachmentCount
		data.Projects[project].Attachments = append(data.Projects[project].Attachments, attachment)
		ids = append(ids, id)
	}

	f, err := os.CreateTemp(b.TempDir(), "scrumboy-qualification-*.sbz")
	if err != nil {
		b.Fatal(err)
	}
	w := NewWriter(f)
	if err := w.WriteManifest(data); err != nil {
		_ = f.Close()
		b.Fatal(err)
	}
	var payloadIndex uint32
	for _, project := range data.Projects {
		for _, attachment := range project.Attachments {
			payloadIndex++
			binary.LittleEndian.PutUint32(payload, payloadIndex)
			if err := w.WriteAttachment(attachment, bytes.NewReader(payload)); err != nil {
				_ = f.Close()
				b.Fatal(err)
			}
		}
	}
	if err := w.Close(); err != nil {
		_ = f.Close()
		b.Fatal(err)
	}
	if err := f.Close(); err != nil {
		b.Fatal(err)
	}
	info, err := os.Stat(f.Name())
	if err != nil {
		b.Fatal(err)
	}
	return successfulArchiveWorkload{path: f.Name(), size: info.Size(), ids: ids}
}

func validateSuccessfulAttachmentArchive(b *testing.B, workload successfulArchiveWorkload) {
	b.Helper()
	f, err := os.Open(workload.path)
	if err != nil {
		b.Fatal(err)
	}
	defer f.Close()
	archive, err := Open(f, workload.size, DefaultLimits)
	if err != nil {
		b.Fatal(err)
	}
	for _, id := range workload.ids {
		r, err := archive.OpenAttachment(id)
		if err != nil {
			b.Fatal(err)
		}
		n, readErr := io.Copy(io.Discard, r)
		closeErr := r.Close()
		if readErr != nil || closeErr != nil || n != archive.Attachments[id].SizeBytes {
			b.Fatalf("attachment %s: bytes=%d read=%v close=%v", id, n, readErr, closeErr)
		}
	}
}

// BenchmarkValidateScrumboyArchive measures successful end-to-end archive admission, manifest
// validation, and streaming checksum verification. Run with -benchtime=1x: its setup deliberately
// creates either the maximum supported attachment count or a default-budget 1 GiB project archive.
func BenchmarkValidateScrumboyArchive(b *testing.B) {
	b.Run("aggregate_100000_attachments", func(b *testing.B) {
		workload := buildSuccessfulAttachmentArchive(b, 100, 100_000, 4)
		b.ReportAllocs()
		b.SetBytes(workload.size)
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			validateSuccessfulAttachmentArchive(b, workload)
		}
	})
	b.Run("project_default_1gib", func(b *testing.B) {
		workload := buildSuccessfulAttachmentArchive(b, 1, 128, 8<<20)
		b.ReportAllocs()
		b.SetBytes(workload.size)
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			validateSuccessfulAttachmentArchive(b, workload)
		}
	})
}

func TestLyingHeaderIsCaughtByCountingReader(t *testing.T) {
	f := newFixture()
	big := bytes.Repeat([]byte("x"), 2048)
	f.blobs[idA] = big
	f.assets[0] = assetFor(idA, "image/png", big)
	f.data.Projects[0].Assets[0] = f.assets[0]
	// Header claims 10 bytes; the stored data is 2048 bytes.
	entries := []rawEntry{{name: ManifestName, data: manifestJSON(t, f.data)}, {name: AssetEntryName(idA, "png"), data: big, method: zip.Store, size: 10}}
	for _, a := range f.assets[1:] {
		ext, _ := store.AssetExtensionForMIME(a.MimeType)
		entries = append(entries, rawEntry{name: AssetEntryName(a.ID, ext), data: f.blobs[a.ID]})
	}
	lim := DefaultLimits
	lim.MaxAssetBytes = 1024
	a, err := open(rawZip(t, entries), DefaultLimits)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	a.limits = lim
	if _, err := a.ReadAsset(idA); err == nil {
		t.Fatal("lying header not caught")
	}
}

func TestTotalExpansionLimit(t *testing.T) {
	f := newFixture()
	b := f.write(t)
	lim := DefaultLimits
	lim.MaxTotalBytes = int64(len(manifestJSON(t, f.data))) + 15
	a, err := open(b, lim)
	if err != nil {
		t.Fatal(err)
	}
	var lastErr error
	for _, as := range f.assets {
		if _, err := a.ReadAsset(as.ID); err != nil {
			lastErr = err
		}
	}
	if !errors.Is(lastErr, ErrInvalidArchive) {
		t.Fatalf("total limit not enforced: %v", lastErr)
	}
}

// C7 regression: highly compressible manifests are legitimate; there is no ratio rule.
func TestHighlyCompressibleManifestAccepted(t *testing.T) {
	f := newFixture()
	todos := make([]store.TodoExport, 0, 20000)
	for i := range 20000 {
		todos = append(todos, store.TodoExport{LocalID: int64(i + 1), Title: "Same title", Body: strings.Repeat("same note text ", 15), Tags: []string{}})
	}
	f.data.Projects[0].Todos = todos
	b := f.write(t)
	manifestSize := len(manifestJSON(t, f.data))
	if manifestSize/len(b) < 30 {
		t.Fatalf("fixture not compressible enough: %d -> %d", manifestSize, len(b))
	}
	if _, err := open(b, DefaultLimits); err != nil {
		t.Fatalf("compressible manifest rejected: %v", err)
	}
}

func TestOpenAssetChecksumMismatch(t *testing.T) {
	f := newFixture()
	f.data.Projects[0].Assets[0].SHA256 = strings.Repeat("0", 64)
	var entries []rawEntry
	entries = append(entries, rawEntry{name: ManifestName, data: manifestJSON(t, f.data)})
	for _, a := range f.assets {
		ext, _ := store.AssetExtensionForMIME(a.MimeType)
		entries = append(entries, rawEntry{name: AssetEntryName(a.ID, ext), data: f.blobs[a.ID]})
	}
	a, err := open(rawZip(t, entries), DefaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ReadAsset(idA); !errors.Is(err, ErrChecksum) {
		t.Fatalf("err = %v", err)
	}
}

func FuzzOpen(f *testing.F) {
	f.Add(newFixture().write(f))
	f.Add([]byte("PK\x03\x04"))
	f.Fuzz(func(t *testing.T, b []byte) {
		a, err := open(b, DefaultLimits)
		if err != nil {
			if !errors.Is(err, ErrInvalidArchive) {
				t.Fatalf("unexpected error type: %v", err)
			}
			return
		}
		for id := range a.Assets {
			if _, err := a.ReadAsset(id); err != nil && !errors.Is(err, ErrInvalidArchive) && !errors.Is(err, ErrChecksum) {
				t.Fatalf("unexpected asset error: %v", err)
			}
		}
	})
}

func TestArchiveRejectsDuplicateAttachmentNamesAndContent(t *testing.T) {
	now := time.Now().UTC()
	for _, tc := range []struct {
		name string
		body []byte
	}{
		{"RE\u0301SUME\u0301.TXT", []byte("distinct")},
		{"different.txt", []byte("first")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			firstBody := []byte("first")
			firstHash, secondHash := sha256.Sum256(firstBody), sha256.Sum256(tc.body)
			first := store.AttachmentExport{
				ID: idA, Filename: "Résumé.txt", FileExtension: "txt", DetectedMediaType: "text/plain",
				ValidationProfile: "utf8-text-v1", SizeBytes: int64(len(firstBody)),
				SHA256: hex.EncodeToString(firstHash[:]), CreatedAt: now, UpdatedAt: now,
			}
			second := first
			second.ID, second.Filename, second.SizeBytes, second.SHA256 = idB, tc.name, int64(len(tc.body)), hex.EncodeToString(secondHash[:])
			data := &store.ExportData{Version: version.ArchiveExportFormatVersion, ExportedAt: now, Mode: "full", Scope: "project",
				Projects: []store.ProjectExport{{Slug: "one", Name: "One", Attachments: []store.AttachmentExport{first, second}}}}
			raw := rawZip(t, []rawEntry{
				{name: ManifestName, data: manifestJSON(t, data)},
				{name: AttachmentEntryName(first.ID), data: firstBody},
				{name: AttachmentEntryName(second.ID), data: tc.body},
			})
			if _, err := Open(bytes.NewReader(raw), int64(len(raw)), DefaultLimits); err == nil || !strings.Contains(err.Error(), "duplicate attachment") {
				t.Fatalf("duplicate archive: %v", err)
			}
		})
	}
}
