package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"

	"scrumboy/internal/backuparchive"
	"scrumboy/internal/store"
	"scrumboy/internal/version"
)

// archiveExportAfterPreflight lets tests change files between the preflight check and streaming.
var archiveExportAfterPreflight func()

// maxClientBackupBytes caps the clientMaxBytes a native client may declare.
const maxClientBackupBytes = 64 << 20

// parseClientMaxBytes reads the optional ?clientMaxBytes= guard. ok is false for an invalid value.
func parseClientMaxBytes(r *http.Request) (n int64, guarded bool, ok bool) {
	q := r.URL.Query()
	if !q.Has("clientMaxBytes") {
		return 0, false, true
	}
	v, err := strconv.ParseInt(q.Get("clientMaxBytes"), 10, 64)
	if err != nil || v < 1 || v > maxClientBackupBytes {
		return 0, true, false
	}
	return v, true, true
}

// writeArchiveExport streams a .sbz archive. Every referenced file is checked before the first
// body byte (missing files give a visible 500), and any failure mid-stream aborts the connection
// so the client never receives a seemingly complete archive. No DB transaction is held here.
func (s *Server) writeArchiveExport(w http.ResponseWriter, data *store.ExportData, filename string) {
	type entry struct {
		asset store.AssetExport
		ext   string
	}
	type attachmentEntry struct{ attachment store.AttachmentExport }
	var entries []entry
	var attachmentEntries []attachmentEntry
	var missing []string
	for _, p := range data.Projects {
		for _, a := range p.Assets {
			ext, ok := store.AssetExtensionForMIME(a.MimeType)
			if !ok || s.assetBlobs == nil {
				missing = append(missing, a.ID)
				continue
			}
			f, fi, err := s.assetBlobs.Open(a.ID, ext)
			if err != nil {
				missing = append(missing, a.ID)
				continue
			}
			_ = f.Close()
			if fi.Size() != a.SizeBytes {
				missing = append(missing, a.ID)
				continue
			}
			entries = append(entries, entry{a, ext})
		}
		for _, a := range p.Attachments {
			if s.attachmentBlobs == nil {
				missing = append(missing, a.ID)
				continue
			}
			f, fi, err := s.attachmentBlobs.Open(a.ID)
			if err != nil {
				missing = append(missing, a.ID)
				continue
			}
			_ = f.Close()
			if fi.Size() != a.SizeBytes {
				missing = append(missing, a.ID)
				continue
			}
			attachmentEntries = append(attachmentEntries, attachmentEntry{a})
		}
	}
	if len(missing) > 0 {
		s.logger.Printf("backup export incomplete: %d uploaded files missing or changed: %v", len(missing), missing)
		writeError(w, http.StatusInternalServerError, "EXPORT_INCOMPLETE", "some uploaded files in this backup are missing on the server; the export was not created", map[string]any{"missing": len(missing)})
		return
	}

	if archiveExportAfterPreflight != nil {
		archiveExportAfterPreflight()
	}
	archived := *data
	archived.Version = version.ArchiveExportFormatVersion
	limits := backuparchive.DefaultLimits
	if s.backupImports != nil {
		limits = s.backupImports.Limits()
	}
	manifestFile, manifestSize, err := stageArchiveManifest(exportDataToJSON(&archived), limits.MaxManifestBytes)
	if err != nil {
		if errors.Is(err, errManifestLimit) {
			message := "backup exceeds the supported aggregate archive limits; export projects individually or use full-instance disaster recovery"
			if data.Scope == "project" {
				message = "project backup exceeds the configured archive capacity; use the supported full-instance disaster recovery procedure"
			}
			writeError(w, http.StatusRequestEntityTooLarge, "BACKUP_ARCHIVE_TOO_LARGE", message, nil)
			return
		}
		writeInternal(w, err)
		return
	}
	defer func() {
		name := manifestFile.Name()
		_ = manifestFile.Close()
		_ = os.Remove(name)
	}()
	var blobBytes int64
	entryNames := []string{backuparchive.ManifestName}
	for _, e := range entries {
		blobBytes += e.asset.SizeBytes
		entryNames = append(entryNames, backuparchive.AssetEntryName(e.asset.ID, e.ext))
	}
	for _, e := range attachmentEntries {
		blobBytes += e.attachment.SizeBytes
		entryNames = append(entryNames, backuparchive.AttachmentEntryName(e.attachment.ID))
	}
	// ZIP upper bound: stored blobs, an uncompressed-manifest bound plus Deflate framing,
	// local/central headers, data descriptors and EOCD. Refuse before response headers.
	estimated := blobBytes + manifestSize + manifestSize/16 + 1024 + 22
	for _, name := range entryNames {
		estimated += int64(30 + 46 + 16 + 2*len(name))
	}
	if (limits.MaxEntries > 0 && len(entryNames) > limits.MaxEntries) ||
		(limits.MaxManifestBytes > 0 && manifestSize > limits.MaxManifestBytes) ||
		(limits.MaxTotalBytes > 0 && blobBytes+manifestSize > limits.MaxTotalBytes) ||
		(limits.MaxArchiveBytes > 0 && estimated > limits.MaxArchiveBytes) {
		message := "backup exceeds the supported aggregate archive limits; export projects individually or use full-instance disaster recovery"
		if data.Scope == "project" {
			message = "project backup exceeds the configured archive capacity; use the supported full-instance disaster recovery procedure"
		}
		writeError(w, http.StatusRequestEntityTooLarge, "BACKUP_ARCHIVE_TOO_LARGE", message, map[string]any{"estimatedBytes": estimated})
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
	w.WriteHeader(http.StatusOK)

	zw := backuparchive.NewWriter(w)
	abort := func(err error) {
		s.logger.Printf("backup export aborted mid-stream: %v", err)
		panic(http.ErrAbortHandler)
	}
	if _, err := manifestFile.Seek(0, io.SeekStart); err != nil {
		abort(err)
	}
	if err := zw.WriteManifestJSON(manifestFile); err != nil {
		abort(err)
	}
	for _, e := range attachmentEntries {
		f, _, err := s.attachmentBlobs.Open(e.attachment.ID)
		if err != nil {
			abort(err)
		}
		err = zw.WriteAttachment(e.attachment, f)
		_ = f.Close()
		if err != nil {
			abort(err)
		}
	}
	for _, e := range entries {
		f, _, err := s.assetBlobs.Open(e.asset.ID, e.ext)
		if err != nil {
			abort(err)
		}
		err = zw.WriteAsset(e.asset, f)
		_ = f.Close()
		if err != nil {
			abort(err)
		}
	}
	if err := zw.Close(); err != nil {
		abort(err)
	}
}

var errManifestLimit = errors.New("backup manifest exceeds limit")

type boundedManifestWriter struct {
	w     io.Writer
	n     int64
	limit int64
}

func (w *boundedManifestWriter) Write(p []byte) (int, error) {
	if w.limit > 0 && (int64(len(p)) > w.limit-w.n) {
		return 0, errManifestLimit
	}
	n, err := w.w.Write(p)
	w.n += int64(n)
	return n, err
}

// stageArchiveManifest serializes incrementally by project to a temporary file. Aggregate
// exports therefore never allocate a second full manifest; the hard byte ceiling is applied
// while bytes are produced.
func stageArchiveManifest(manifest exportDataJSON, limit int64) (*os.File, int64, error) {
	f, err := os.CreateTemp("", "scrumboy-backup-manifest-*.json")
	if err != nil {
		return nil, 0, fmt.Errorf("create backup manifest staging file: %w", err)
	}
	ok := false
	defer func() {
		if !ok {
			name := f.Name()
			_ = f.Close()
			_ = os.Remove(name)
		}
	}()
	bw := &boundedManifestWriter{w: f, limit: limit}
	write := func(s string) error {
		_, err := io.WriteString(bw, s)
		return err
	}
	field := func(name string, value any, comma bool) error {
		if comma {
			if err := write(","); err != nil {
				return err
			}
		}
		nameJSON, _ := json.Marshal(name)
		valueJSON, err := json.Marshal(value)
		if err != nil {
			return err
		}
		if _, err := bw.Write(nameJSON); err != nil {
			return err
		}
		if err := write(":"); err != nil {
			return err
		}
		_, err = bw.Write(valueJSON)
		return err
	}
	if err := write("{"); err != nil {
		return nil, 0, err
	}
	if err := field("version", manifest.Version, false); err != nil {
		return nil, 0, err
	}
	if err := field("exportedAt", manifest.ExportedAt, true); err != nil {
		return nil, 0, err
	}
	if err := field("mode", manifest.Mode, true); err != nil {
		return nil, 0, err
	}
	if err := field("scope", manifest.Scope, true); err != nil {
		return nil, 0, err
	}
	if manifest.ExportedBy != nil {
		if err := field("exportedBy", manifest.ExportedBy, true); err != nil {
			return nil, 0, err
		}
	}
	if err := write(",\"projects\":["); err != nil {
		return nil, 0, err
	}
	for i := range manifest.Projects {
		if i > 0 {
			if err := write(","); err != nil {
				return nil, 0, err
			}
		}
		projectJSON, err := json.Marshal(manifest.Projects[i])
		if err != nil {
			return nil, 0, err
		}
		if _, err := bw.Write(projectJSON); err != nil {
			return nil, 0, err
		}
	}
	if err := write("]}"); err != nil {
		return nil, 0, err
	}
	if err := f.Sync(); err != nil {
		return nil, 0, err
	}
	ok = true
	return f, bw.n, nil
}
