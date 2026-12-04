// Package backuparchive reads and writes .sbz project backups: a ZIP whose first entry is
// manifest.json (store.ExportData) followed by image assets and, in format 1.5,
// extensionless attachments/<id> entries holding the exact uploaded bytes.
//
// The reader trusts nothing in the archive: entry names are matched against one exact pattern,
// header sizes are advisory (every read is counted), and asset bytes are verified against the
// manifest's size and SHA-256. There is no compression-ratio rule; JSON manifests legitimately
// compress far beyond 10:1, so absolute ceilings bound the work instead.
package backuparchive

import (
	"archive/zip"
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"strings"
	"sync"
	"time"

	"scrumboy/internal/store"
	"scrumboy/internal/version"
)

const (
	ManifestName   = "manifest.json"
	assetsDir      = "assets/"
	attachmentsDir = "attachments/"
	// HardProjectBlobBytes is the largest combined uploaded-file footprint supported by one
	// logical project backup. It is independent of ordinary uploaded-file storage quotas.
	HardProjectBlobBytes int64 = 10 << 30
	maxArchiveEntries          = 500000
	// maxArchiveEntryOverhead covers the largest Scrumboy resource path in both
	// local and central headers, timestamps, a data descriptor and a ZIP64 offset,
	// rounded up from 218 bytes.
	maxArchiveEntryOverhead int64 = 224
	// maxCentralDirectoryBytes bounds metadata strings and per-entry parsing work before
	// archive/zip materializes the directory. Scrumboy's fixed entry names, timestamps,
	// and ZIP64 offsets require less than 56 MiB at the 500,000-entry ceiling.
	maxCentralDirectoryBytes int64 = 64 << 20
)

var (
	// ErrInvalidArchive reports a structurally invalid or over-limit archive.
	ErrInvalidArchive = errors.New("invalid backup archive")
	// ErrChecksum reports asset bytes that do not match the manifest.
	ErrChecksum = errors.New("backup archive asset checksum mismatch")
)

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidArchive, fmt.Sprintf(format, args...))
}

// Limits are absolute resource ceilings for reading an archive.
type Limits struct {
	MaxArchiveBytes          int64 // upload ceiling (enforced by the HTTP layer)
	MaxTotalBytes            int64 // total uncompressed bytes read across all entries
	MaxEntries               int
	MaxAssetBytes            int64
	MaxAttachmentBytes       int64
	MaxAttachments           int
	MaxManifestBytes         int64
	MaxCentralDirectoryBytes int64
}

// DefaultLimits are the production ceilings for the default 1 GiB project budget.
var DefaultLimits = LimitsForProjectBudget(1 << 30)

// LimitsForProjectBudget makes project backup capacity follow the existing shared storage
// budget without adding another operator setting. Disabled or larger budgets are bounded by the
// documented 10 GiB logical-backup hard limit.
func LimitsForProjectBudget(projectBytes int64) Limits {
	if projectBytes <= 0 || projectBytes > HardProjectBlobBytes {
		projectBytes = HardProjectBlobBytes
	}
	manifestBytes := int64(64 << 20)
	// Stored blobs plus manifest, worst-case Deflate framing, bounded per-entry ZIP metadata,
	// and 8 MiB format slack. This is deliberately a conservative upper bound.
	archiveBytes := projectBytes + manifestBytes + manifestBytes/16 + int64(maxArchiveEntries)*maxArchiveEntryOverhead + (8 << 20)
	return Limits{
		MaxArchiveBytes:          archiveBytes,
		MaxTotalBytes:            projectBytes + manifestBytes,
		MaxEntries:               maxArchiveEntries,
		MaxAssetBytes:            10 << 20,
		MaxAttachmentBytes:       100 << 20,
		MaxAttachments:           100000,
		MaxManifestBytes:         manifestBytes,
		MaxCentralDirectoryBytes: maxCentralDirectoryBytes,
	}
}

// AssetEntryName returns the archive path for an asset.
func AssetEntryName(id, ext string) string { return assetsDir + id + "." + ext }

// AttachmentEntryName returns the extensionless archive path for an attachment.
func AttachmentEntryName(id string) string { return attachmentsDir + id }

// fixedModified keeps the writer deterministic.
var fixedModified = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)

// Writer writes an archive. WriteManifest must be called first, followed by every asset and
// attachment declared by the manifest.
type Writer struct {
	zw       *zip.Writer
	manifest bool
}

// NewWriter returns a Writer on w.
func NewWriter(w io.Writer) *Writer { return &Writer{zw: zip.NewWriter(w)} }

// WriteManifest writes manifest.json (Deflate). data must encode as store.ExportData JSON
// (the HTTP layer passes the same projection it uses for JSON exports).
func (w *Writer) WriteManifest(data any) error {
	b, err := json.Marshal(data)
	if err != nil {
		return fmt.Errorf("backuparchive: encode manifest: %w", err)
	}
	return w.WriteManifestJSON(bytes.NewReader(b))
}

// WriteManifestJSON writes a previously bounded JSON manifest without materializing another
// copy in memory. Callers remain responsible for ensuring it is valid store.ExportData JSON.
func (w *Writer) WriteManifestJSON(r io.Reader) error {
	if w.manifest {
		return errors.New("backuparchive: manifest already written")
	}
	f, err := w.zw.CreateHeader(&zip.FileHeader{Name: ManifestName, Method: zip.Deflate, Modified: fixedModified})
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, r); err != nil {
		return err
	}
	w.manifest = true
	return nil
}

// WriteAsset copies one asset (Store method; images are already compressed), verifying that the
// bytes match the manifest's size and SHA-256 while copying.
func (w *Writer) WriteAsset(a store.AssetExport, r io.Reader) error {
	if !w.manifest {
		return errors.New("backuparchive: manifest must be written first")
	}
	ext, ok := store.AssetExtensionForMIME(a.MimeType)
	if !ok {
		return fmt.Errorf("backuparchive: unsupported asset type %q", a.MimeType)
	}
	f, err := w.zw.CreateHeader(&zip.FileHeader{Name: AssetEntryName(a.ID, ext), Method: zip.Store, Modified: fixedModified})
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, a.SizeBytes+1))
	if err != nil {
		return fmt.Errorf("backuparchive: copy asset %s: %w", a.ID, err)
	}
	if n != a.SizeBytes || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		return fmt.Errorf("%w: asset %s changed on disk", ErrChecksum, a.ID)
	}
	return nil
}

// WriteAttachment streams exact attachment bytes and verifies their manifest integrity.
func (w *Writer) WriteAttachment(a store.AttachmentExport, r io.Reader) error {
	if !w.manifest {
		return errors.New("backuparchive: manifest must be written first")
	}
	f, err := w.zw.CreateHeader(&zip.FileHeader{Name: AttachmentEntryName(a.ID), Method: zip.Store, Modified: fixedModified})
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, a.SizeBytes+1))
	if err != nil {
		return fmt.Errorf("backuparchive: copy attachment %s: %w", a.ID, err)
	}
	if n != a.SizeBytes || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		return fmt.Errorf("%w: attachment %s changed on disk", ErrChecksum, a.ID)
	}
	return nil
}

// Close finishes the archive.
func (w *Writer) Close() error { return w.zw.Close() }

// Archive is a validated archive.
type Archive struct {
	Data   *store.ExportData
	Assets map[string]store.AssetExport // by archive id
	// ProjectOf maps an asset id to the index of its project in Data.Projects.
	ProjectOf   map[string]int
	Attachments map[string]store.AttachmentExport
	// AttachmentProjectOf maps an attachment id to its manifest project index.
	AttachmentProjectOf map[string]int

	files  map[string]*zip.File
	limits Limits
	total  *counter
}

type counter struct {
	mu    sync.Mutex
	n     int64
	limit int64
}

func (c *counter) add(n int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n += n
	if c.limit > 0 && c.n > c.limit {
		return invalid("archive expands beyond %d bytes", c.limit)
	}
	return nil
}

// Open validates the archive structure and manifest. Asset bytes are verified as they are read.
func Open(ra io.ReaderAt, size int64, lim Limits) (*Archive, error) {
	if size < 0 || (lim.MaxArchiveBytes > 0 && size > lim.MaxArchiveBytes) {
		return nil, invalid("archive exceeds %d bytes", lim.MaxArchiveBytes)
	}
	entryLimit := lim.MaxEntries
	if entryLimit <= 0 || entryLimit > maxArchiveEntries {
		entryLimit = maxArchiveEntries
	}
	directoryLimit := lim.MaxCentralDirectoryBytes
	if directoryLimit <= 0 || directoryLimit > maxCentralDirectoryBytes {
		directoryLimit = maxCentralDirectoryBytes
	}
	if err := preflightZIPDirectory(ra, size, entryLimit, directoryLimit); err != nil {
		return nil, err
	}
	zr, err := zip.NewReader(ra, size)
	if err != nil {
		return nil, invalid("not a zip archive")
	}
	if lim.MaxEntries > 0 && len(zr.File) > lim.MaxEntries {
		return nil, invalid("too many entries")
	}
	a := &Archive{files: map[string]*zip.File{}, limits: lim, total: &counter{limit: lim.MaxTotalBytes}}
	var manifest *zip.File
	seen := make(map[string]struct{}, len(zr.File))
	for _, f := range zr.File {
		name := f.Name
		if _, dup := seen[name]; dup {
			return nil, invalid("duplicate entry %q", name)
		}
		seen[name] = struct{}{}
		if f.Flags&0x1 != 0 {
			return nil, invalid("encrypted entry %q", name)
		}
		if f.Method != zip.Store && f.Method != zip.Deflate {
			return nil, invalid("unsupported compression in %q", name)
		}
		if (name == assetsDir || name == attachmentsDir) && f.FileInfo().IsDir() {
			continue
		}
		if !f.Mode().IsRegular() {
			return nil, invalid("entry %q is not a regular file", name)
		}
		if name == ManifestName {
			manifest = f
			continue
		}
		_, _, isAsset := parseAssetEntryName(name)
		_, isAttachment := parseAttachmentEntryName(name)
		if !isAsset && !isAttachment {
			return nil, invalid("unexpected entry %q", name)
		}
		entryLimit := lim.MaxAssetBytes
		if isAttachment {
			entryLimit = lim.MaxAttachmentBytes
		}
		if entryLimit > 0 && f.UncompressedSize64 > uint64(entryLimit) {
			return nil, invalid("entry %q too large", name)
		}
		a.files[name] = f
	}
	if manifest == nil {
		return nil, invalid("missing %s", ManifestName)
	}
	data, err := a.readManifest(manifest)
	if err != nil {
		return nil, err
	}
	a.Data = data
	if err := a.crossCheck(); err != nil {
		return nil, err
	}
	return a, nil
}

const (
	zipDirectoryHeaderLen  = 46
	zipDirectoryEndLen     = 22
	zipDirectory64EndLen   = 56
	zipDirectory64LocLen   = 20
	zipDirectorySignature  = 0x02014b50
	zipDirectoryEndSig     = 0x06054b50
	zipDirectory64EndSig   = 0x06064b50
	zipDirectory64LocSig   = 0x07064b50
	zipDirectorySearchSize = 65 * 1024
)

type zipDirectoryInfo struct {
	entries uint64
	size    uint64
	offset  uint64
	end     int64
}

// preflightZIPDirectory performs only the bounded central-directory walk needed to keep
// archive/zip's allocations finite. It does not interpret entries or replace archive/zip;
// zip.NewReader remains authoritative for ZIP semantics after this admission check.
func preflightZIPDirectory(ra io.ReaderAt, size int64, maxEntries int, maxDirectoryBytes int64) error {
	info, err := readZIPDirectoryInfo(ra, size)
	if err != nil {
		return invalid("not a zip archive")
	}
	if info.entries > uint64(maxEntries) {
		return invalid("too many entries")
	}
	if info.size > uint64(maxDirectoryBytes) {
		return invalid("central directory exceeds %d bytes", maxDirectoryBytes)
	}
	if info.end < 0 || info.offset > uint64(info.end) || info.size != uint64(info.end)-info.offset {
		return invalid("invalid central directory bounds")
	}
	start := int64(info.offset)
	var count uint64
	var header [zipDirectoryHeaderLen]byte
	remaining := int64(info.size)
	reader := bufio.NewReaderSize(io.NewSectionReader(ra, start, remaining), 64<<10)
	for remaining > 0 {
		if remaining < zipDirectoryHeaderLen {
			return invalid("invalid central directory")
		}
		if _, err := io.ReadFull(reader, header[:]); err != nil || binary.LittleEndian.Uint32(header[:4]) != zipDirectorySignature {
			return invalid("invalid central directory")
		}
		variable := uint64(binary.LittleEndian.Uint16(header[28:30])) +
			uint64(binary.LittleEndian.Uint16(header[30:32])) +
			uint64(binary.LittleEndian.Uint16(header[32:34]))
		recordSize := uint64(zipDirectoryHeaderLen) + variable
		if recordSize > uint64(remaining) {
			return invalid("invalid central directory entry")
		}
		if _, err := io.CopyN(io.Discard, reader, int64(variable)); err != nil {
			return invalid("invalid central directory entry")
		}
		count++
		if count > uint64(maxEntries) {
			return invalid("too many entries")
		}
		remaining -= int64(recordSize)
	}
	if count != info.entries {
		return invalid("central directory entry count mismatch")
	}
	return nil
}

func readZIPDirectoryInfo(ra io.ReaderAt, size int64) (zipDirectoryInfo, error) {
	if size < zipDirectoryEndLen {
		return zipDirectoryInfo{}, io.ErrUnexpectedEOF
	}
	tailSize := int64(zipDirectorySearchSize)
	if tailSize > size {
		tailSize = size
	}
	tail := make([]byte, int(tailSize))
	if err := readAtFull(ra, tail, size-tailSize); err != nil {
		return zipDirectoryInfo{}, err
	}
	index := -1
	for i := len(tail) - zipDirectoryEndLen; i >= 0; i-- {
		if binary.LittleEndian.Uint32(tail[i:i+4]) != zipDirectoryEndSig {
			continue
		}
		commentLen := int(binary.LittleEndian.Uint16(tail[i+20 : i+22]))
		// Select the same final non-truncated candidate as archive/zip before
		// applying Scrumboy's stricter termination rule below.
		if i+zipDirectoryEndLen+commentLen > len(tail) {
			return zipDirectoryInfo{}, errors.New("truncated zip end record comment")
		}
		index = i
		break
	}
	if index < 0 {
		return zipDirectoryInfo{}, errors.New("zip end record not found")
	}
	commentLen := int(binary.LittleEndian.Uint16(tail[index+20 : index+22]))
	// Scrumboy writers terminate the archive with this record. Requiring the
	// declared comment to reach EOF prevents accepted archive epilogues.
	if index+zipDirectoryEndLen+commentLen != len(tail) {
		return zipDirectoryInfo{}, errors.New("data follows zip end record")
	}
	eocd := tail[index : index+zipDirectoryEndLen]
	endOffset := size - tailSize + int64(index)
	disk := binary.LittleEndian.Uint16(eocd[4:6])
	directoryDisk := binary.LittleEndian.Uint16(eocd[6:8])
	recordsOnDisk := binary.LittleEndian.Uint16(eocd[8:10])
	records := binary.LittleEndian.Uint16(eocd[10:12])
	directorySize := binary.LittleEndian.Uint32(eocd[12:16])
	offset32 := binary.LittleEndian.Uint32(eocd[16:20])
	if disk != 0 || directoryDisk != 0 {
		return zipDirectoryInfo{}, errors.New("multi-disk zip is unsupported")
	}
	// Keep this trigger identical to the pinned archive/zip readDirectoryEnd.
	// In particular, that implementation treats a directory size of 0xffff
	// (not only 0xffffffff) as requiring ZIP64 metadata.
	zip64 := records == 0xffff || directorySize == 0xffff || offset32 == 0xffffffff
	if !zip64 {
		if recordsOnDisk != records {
			return zipDirectoryInfo{}, errors.New("inconsistent central directory record counts")
		}
		return zipDirectoryInfo{
			entries: uint64(records),
			size:    uint64(directorySize),
			offset:  uint64(offset32),
			end:     endOffset,
		}, nil
	}
	locatorOffset := endOffset - zipDirectory64LocLen
	if locatorOffset < 0 {
		return zipDirectoryInfo{}, errors.New("zip64 locator missing")
	}
	var locator [zipDirectory64LocLen]byte
	if readAtFull(ra, locator[:], locatorOffset) != nil || binary.LittleEndian.Uint32(locator[:4]) != zipDirectory64LocSig {
		return zipDirectoryInfo{}, errors.New("zip64 locator invalid")
	}
	if binary.LittleEndian.Uint32(locator[4:8]) != 0 || binary.LittleEndian.Uint32(locator[16:20]) != 1 {
		return zipDirectoryInfo{}, errors.New("multi-disk zip64 is unsupported")
	}
	zip64Offset := binary.LittleEndian.Uint64(locator[8:16])
	if zip64Offset > uint64(locatorOffset) || uint64(locatorOffset)-zip64Offset != zipDirectory64EndLen {
		return zipDirectoryInfo{}, errors.New("zip64 end record is not adjacent to its locator")
	}
	if zip64Offset > uint64(size-zipDirectory64EndLen) {
		return zipDirectoryInfo{}, errors.New("zip64 end record is out of bounds")
	}
	var end64 [zipDirectory64EndLen]byte
	if readAtFull(ra, end64[:], int64(zip64Offset)) != nil || binary.LittleEndian.Uint32(end64[:4]) != zipDirectory64EndSig {
		return zipDirectoryInfo{}, errors.New("zip64 end record invalid")
	}
	if binary.LittleEndian.Uint64(end64[4:12]) != 44 {
		return zipDirectoryInfo{}, errors.New("noncanonical zip64 end record size")
	}
	disk64 := binary.LittleEndian.Uint32(end64[16:20])
	directoryDisk64 := binary.LittleEndian.Uint32(end64[20:24])
	recordsOnDisk64 := binary.LittleEndian.Uint64(end64[24:32])
	records64 := binary.LittleEndian.Uint64(end64[32:40])
	directorySize64 := binary.LittleEndian.Uint64(end64[40:48])
	directoryOffset64 := binary.LittleEndian.Uint64(end64[48:56])
	if disk64 != 0 || directoryDisk64 != 0 {
		return zipDirectoryInfo{}, errors.New("multi-disk zip64 is unsupported")
	}
	if recordsOnDisk64 != records64 {
		return zipDirectoryInfo{}, errors.New("inconsistent zip64 central directory record counts")
	}
	// Non-sentinel classic fields must describe the same directory. These
	// comparisons ensure the admission scan and archive/zip cannot choose
	// different metadata from the classic and ZIP64 records.
	if recordsOnDisk != 0xffff && uint64(recordsOnDisk) != recordsOnDisk64 {
		return zipDirectoryInfo{}, errors.New("classic and zip64 record counts disagree")
	}
	if records != 0xffff && uint64(records) != records64 {
		return zipDirectoryInfo{}, errors.New("classic and zip64 record counts disagree")
	}
	if directorySize != 0xffff && directorySize != 0xffffffff && uint64(directorySize) != directorySize64 {
		return zipDirectoryInfo{}, errors.New("classic and zip64 directory sizes disagree")
	}
	if offset32 != 0xffffffff && uint64(offset32) != directoryOffset64 {
		return zipDirectoryInfo{}, errors.New("classic and zip64 directory offsets disagree")
	}
	return zipDirectoryInfo{
		entries: records64,
		size:    directorySize64,
		offset:  directoryOffset64,
		end:     int64(zip64Offset),
	}, nil
}

func readAtFull(ra io.ReaderAt, p []byte, off int64) error {
	n, err := ra.ReadAt(p, off)
	if n != len(p) {
		return io.ErrUnexpectedEOF
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}

func parseAttachmentEntryName(name string) (string, bool) {
	if !strings.HasPrefix(name, attachmentsDir) {
		return "", false
	}
	id := name[len(attachmentsDir):]
	return id, store.IsCanonicalAssetUUID(id)
}

func parseAssetEntryName(name string) (string, string, bool) {
	if !strings.HasPrefix(name, assetsDir) {
		return "", "", false
	}
	rest := name[len(assetsDir):]
	dot := strings.LastIndexByte(rest, '.')
	if dot != 36 {
		return "", "", false
	}
	id, ext := rest[:dot], rest[dot+1:]
	if !store.IsCanonicalAssetUUID(id) || (ext != "png" && ext != "jpg" && ext != "gif") {
		return "", "", false
	}
	return id, ext, true
}

func (a *Archive) readManifest(f *zip.File) (*store.ExportData, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, invalid("open manifest")
	}
	defer rc.Close()
	b, err := readCounted(rc, a.limits.MaxManifestBytes, a.total)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var data store.ExportData
	if err := dec.Decode(&data); err != nil {
		return nil, invalid("manifest is not valid backup JSON: %v", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		return nil, invalid("trailing data after manifest JSON")
	}
	if !version.IsSupportedArchiveVersion(data.Version) {
		return nil, invalid("manifest version %q is not supported", data.Version)
	}
	return &data, nil
}

func (a *Archive) crossCheck() error {
	a.Assets = map[string]store.AssetExport{}
	a.ProjectOf = map[string]int{}
	a.Attachments = map[string]store.AttachmentExport{}
	a.AttachmentProjectOf = map[string]int{}
	attachmentCount := 0
	for pi, p := range a.Data.Projects {
		if len(p.Attachments) > store.MaxAttachmentsPerProject {
			return invalid("project %q has too many attachments", p.Name)
		}
		if err := store.ValidateAttachmentProjectUniqueness(p.Attachments); err != nil {
			return invalid("project %q: %v", p.Name, err)
		}
		for _, as := range p.Assets {
			if !store.IsCanonicalAssetUUID(as.ID) {
				return invalid("asset id %q is not canonical", as.ID)
			}
			if _, dup := a.Assets[as.ID]; dup {
				return invalid("asset %s listed twice", as.ID)
			}
			if _, collision := a.Attachments[as.ID]; collision {
				return invalid("resource id %s is reused", as.ID)
			}
			ext, ok := store.AssetExtensionForMIME(as.MimeType)
			if !ok {
				return invalid("asset %s has unsupported type", as.ID)
			}
			if as.SizeBytes <= 0 || (a.limits.MaxAssetBytes > 0 && as.SizeBytes > a.limits.MaxAssetBytes) || as.Width <= 0 || as.Height <= 0 {
				return invalid("asset %s has invalid metadata", as.ID)
			}
			if len(as.SHA256) != 64 || strings.Trim(as.SHA256, "0123456789abcdef") != "" {
				return invalid("asset %s has invalid sha256", as.ID)
			}
			if _, ok := a.files[AssetEntryName(as.ID, ext)]; !ok {
				return invalid("asset %s has no archive entry", as.ID)
			}
			a.Assets[as.ID] = as
			a.ProjectOf[as.ID] = pi
		}
		for _, attachment := range p.Attachments {
			attachmentCount++
			if a.Data.Version != version.ArchiveExportFormatVersion {
				return invalid("attachments require archive format %s", version.ArchiveExportFormatVersion)
			}
			if a.limits.MaxAttachments > 0 && attachmentCount > a.limits.MaxAttachments {
				return invalid("too many attachments")
			}
			if err := store.ValidateAttachmentArchiveMetadata(attachment); err != nil {
				return invalid("attachment %s has invalid metadata: %v", attachment.ID, err)
			}
			if a.limits.MaxAttachmentBytes > 0 && attachment.SizeBytes > a.limits.MaxAttachmentBytes {
				return invalid("attachment %s is too large", attachment.ID)
			}
			if _, dup := a.Attachments[attachment.ID]; dup {
				return invalid("attachment %s listed twice", attachment.ID)
			}
			if _, collision := a.Assets[attachment.ID]; collision {
				return invalid("resource id %s is reused", attachment.ID)
			}
			if _, ok := a.files[AttachmentEntryName(attachment.ID)]; !ok {
				return invalid("attachment %s has no archive entry", attachment.ID)
			}
			a.Attachments[attachment.ID] = attachment
			a.AttachmentProjectOf[attachment.ID] = pi
		}
	}
	for name := range a.files {
		if id, ok := parseAttachmentEntryName(name); ok {
			if _, listed := a.Attachments[id]; !listed {
				return invalid("entry %q is not in the manifest", name)
			}
			continue
		}
		id, ext, _ := parseAssetEntryName(name)
		as, ok := a.Assets[id]
		if !ok {
			return invalid("entry %q is not in the manifest", name)
		}
		if want, _ := store.AssetExtensionForMIME(as.MimeType); want != ext {
			return invalid("entry %q does not match its manifest type", name)
		}
	}
	return nil
}

// OpenAttachment returns a streaming integrity-verifying reader for exact attachment bytes.
func (a *Archive) OpenAttachment(id string) (io.ReadCloser, error) {
	attachment, ok := a.Attachments[id]
	if !ok {
		return nil, invalid("unknown attachment %s", id)
	}
	f := a.files[AttachmentEntryName(id)]
	rc, err := f.Open()
	if err != nil {
		return nil, invalid("open attachment %s", id)
	}
	return &verifyingReader{rc: rc, id: id, size: attachment.SizeBytes, sha256: attachment.SHA256,
		limit: a.limits.MaxAttachmentBytes, total: a.total, h: sha256.New()}, nil
}

// OpenAsset returns a reader for the asset's bytes. It fails with ErrInvalidArchive past the
// size limits and with ErrChecksum at EOF if the bytes do not match the manifest.
func (a *Archive) OpenAsset(id string) (io.ReadCloser, error) {
	as, ok := a.Assets[id]
	if !ok {
		return nil, invalid("unknown asset %s", id)
	}
	ext, _ := store.AssetExtensionForMIME(as.MimeType)
	f := a.files[AssetEntryName(id, ext)]
	rc, err := f.Open()
	if err != nil {
		return nil, invalid("open asset %s", id)
	}
	return &verifyingReader{rc: rc, id: as.ID, size: as.SizeBytes, sha256: as.SHA256,
		limit: a.limits.MaxAssetBytes, total: a.total, h: sha256.New()}, nil
}

// ReadAsset reads and verifies one asset fully.
func (a *Archive) ReadAsset(id string) ([]byte, error) {
	rc, err := a.OpenAsset(id)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

type verifyingReader struct {
	rc     io.ReadCloser
	id     string
	size   int64
	sha256 string
	limit  int64
	total  *counter
	h      hash.Hash
	n      int64
}

func (v *verifyingReader) Read(p []byte) (int, error) {
	n, err := v.rc.Read(p)
	if n > 0 {
		v.n += int64(n)
		v.h.Write(p[:n])
		if v.limit > 0 && v.n > v.limit {
			return 0, invalid("resource %s exceeds %d bytes", v.id, v.limit)
		}
		if terr := v.total.add(int64(n)); terr != nil {
			return 0, terr
		}
	}
	if errors.Is(err, io.EOF) {
		if v.n != v.size || hex.EncodeToString(v.h.Sum(nil)) != v.sha256 {
			return n, fmt.Errorf("%w: resource %s", ErrChecksum, v.id)
		}
	} else if err != nil {
		return n, invalid("read resource %s: %v", v.id, err)
	}
	return n, err
}

func (v *verifyingReader) Close() error { return v.rc.Close() }

func readCounted(r io.Reader, limit int64, total *counter) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, invalid("read entry: %v", err)
	}
	if limit > 0 && int64(len(b)) > limit {
		return nil, invalid("entry exceeds %d bytes", limit)
	}
	if err := total.add(int64(len(b))); err != nil {
		return nil, err
	}
	return b, nil
}
