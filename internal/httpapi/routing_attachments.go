package httpapi

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"

	attachmentapp "scrumboy/internal/application/attachment"
	attachmentblob "scrumboy/internal/attachments/blobstore"
	attachmentvalidation "scrumboy/internal/attachments/validation"
	"scrumboy/internal/store"
)

const attachmentMultipartOverheadBytes = 64 << 10

func attachmentJSON(a store.ProjectAttachment) map[string]any {
	return map[string]any{
		"id": a.UUID, "filename": a.Filename, "sizeBytes": a.SizeBytes,
		"uploadedAt": a.CreatedAt, "updatedAt": a.UpdatedAt,
		"uploader":      map[string]any{"publicId": a.UploaderPublicID, "name": a.UploaderName},
		"fileExtension": a.FileExtension, "detectedMediaType": a.DetectedMediaType,
	}
}

// handleBoardAttachmentRoutes serves the project repository and the story-scoped upload entry.
func (s *Server) handleBoardAttachmentRoutes(w http.ResponseWriter, r *http.Request, rest []string, pc *store.ProjectContext) bool {
	if !s.attachmentsEnabled || len(rest) != 2 || rest[1] != "attachments" {
		return false
	}
	switch r.Method {
	case http.MethodGet:
		limit := 25
		if raw := r.URL.Query().Get("limit"); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 || n > 100 {
				writeValidationError(w, "invalid attachment page limit", "invalid_limit", map[string]any{"field": "limit"})
				return true
			}
			limit = n
		}
		params := r.URL.Query()
		page, err := s.store.SearchProjectAttachments(s.requestContext(r), pc.Project.ID, limit, params.Get("cursor"), params.Get("search"), params.Get("type"), params.Get("sort"))
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		items := make([]map[string]any, 0, len(page.Items))
		for _, a := range page.Items {
			items = append(items, attachmentJSON(a))
		}
		canUpload := false
		if raw := r.URL.Query().Get("todo"); raw != "" {
			if localID, err := strconv.ParseInt(raw, 10, 64); err == nil && localID > 0 {
				canUpload = s.store.AuthorizeAttachmentUpload(s.requestContext(r), pc.Project.ID, localID) == nil
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"items": items, "nextCursor": page.NextCursor,
			"canManage": pc.Role.HasMinimumRole(store.RoleMaintainer), "canUpload": canUpload,
			"admissionPolicy": s.attachmentAdmissionPolicy(), "supportedExtensions": s.attachmentSupportedExtensions(),
		})
		return true
	case http.MethodPost:
		raw := r.URL.Query().Get("todo")
		localID, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || localID < 1 {
			writeValidationError(w, "a saved active story is required", "invalid_todo", map[string]any{"field": "todo"})
			return true
		}
		s.handleAttachmentUpload(w, r, pc.Project.ID, localID)
		return true
	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return true
	}
}

func (s *Server) attachmentAdmissionPolicy() string {
	if s.attachmentAllowAllTypes {
		return "unrestricted"
	}
	return "restricted"
}

func (s *Server) attachmentSupportedExtensions() []string {
	if s.attachmentAllowAllTypes {
		return []string{}
	}
	return attachmentvalidation.RestrictedExtensions()
}

func (s *Server) handleAttachmentUpload(w http.ResponseWriter, r *http.Request, projectID, todoLocalID int64) {
	ctx := s.requestContext(r)
	// Reject ineligible stories and actors before admitting or reading any request bytes.
	if err := s.store.AuthorizeAttachmentUpload(ctx, projectID, todoLocalID); err != nil {
		writeStoreErr(w, err, true)
		return
	}
	userID, _ := store.UserIDFromContext(ctx)
	userKey := fmt.Sprintf("user:%d", userID)
	if !s.attachmentUploadLimit.Allow(userKey, "") {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many attachment uploads", nil)
		return
	}
	release, err := s.attachmentUploadSlots.acquire(projectID, userKey)
	if err != nil {
		w.Header().Set("Retry-After", "2")
		writeError(w, http.StatusServiceUnavailable, "BUSY", "server is processing too many attachment uploads", nil)
		return
	}
	defer release()
	maxBytes := s.attachmentService.MaxBytes()
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes+attachmentMultipartOverheadBytes)
	name, file, err := readAttachmentFilePart(r, maxBytes)
	if err != nil {
		writeAttachmentReadError(w, err)
		return
	}
	path := file.Name()
	defer func() { _ = file.Close(); _ = os.Remove(path) }()
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		writeInternal(w, err)
		return
	}
	a, err := s.attachmentService.Upload(ctx, attachmentapp.UploadInput{
		ProjectID: projectID, TodoLocalID: todoLocalID, Filename: name, Body: file,
	})
	if err != nil {
		s.writeAttachmentMutationError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, attachmentJSON(a))
}

func readAttachmentFilePart(r *http.Request, maxBytes int64) (string, *os.File, error) {
	mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/form-data" {
		return "", nil, errInvalidMultipart
	}
	boundary := params["boundary"]
	if len(boundary) == 0 || len(boundary) > 70 {
		return "", nil, errInvalidMultipart
	}
	framed := newAttachmentMultipartReader(r.Body, boundary)
	mr := multipart.NewReader(framed, boundary)
	var name string
	var staged *os.File
	fail := func(err error) (string, *os.File, error) {
		if staged != nil {
			path := staged.Name()
			_ = staged.Close()
			_ = os.Remove(path)
		}
		return "", nil, err
	}
	for {
		// NextPart transparently decodes quoted-printable transfer encoding. Attachment
		// bytes are immutable evidence, so parse raw parts and reject every transfer
		// encoding instead of allowing MIME-layer transformation.
		part, err := mr.NextRawPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				return fail(errUploadTooLarge)
			}
			return fail(errInvalidMultipart)
		}
		if staged != nil || part.FormName() != "file" || part.FileName() == "" {
			_ = part.Close()
			return fail(errInvalidMultipart)
		}
		if _, present := part.Header["Content-Transfer-Encoding"]; present {
			_ = part.Close()
			return fail(errInvalidMultipart)
		}
		name = part.FileName()
		staged, err = os.CreateTemp("", "scrumboy-attachment-upload-*")
		if err != nil {
			_ = part.Close()
			return fail(err)
		}
		n, copyErr := io.Copy(staged, io.LimitReader(part, maxBytes+1))
		closeErr := part.Close()
		if copyErr != nil || closeErr != nil {
			var maxErr *http.MaxBytesError
			if errors.As(copyErr, &maxErr) {
				return fail(errUploadTooLarge)
			}
			return fail(errInvalidMultipart)
		}
		if n > maxBytes {
			return fail(errUploadTooLarge)
		}
	}
	if staged == nil {
		return "", nil, errInvalidMultipart
	}
	if _, err := io.Copy(io.Discard, framed); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return fail(errUploadTooLarge)
		}
		return fail(errInvalidMultipart)
	}
	// MIME permits an epilogue, but accepting ignored bytes after an upload makes
	// request limits and audit evidence ambiguous. Interactive attachment uploads
	// therefore require the request to end at the final delimiter (with an optional
	// terminal CRLF).
	if !framed.validTermination() {
		return fail(errInvalidMultipart)
	}
	return name, staged, nil
}

// attachmentMultipartReader recognizes the first final MIME delimiter while
// streaming the request. Once that delimiter has been observed, only EOF or one
// terminal CRLF is valid. This rejects every epilogue, including an epilogue that
// ends in another syntactically valid closing delimiter, without buffering the
// attachment body.
type attachmentMultipartReader struct {
	reader          io.Reader
	closing         []byte
	prefix          []int
	matched         int
	sawClosing      bool
	trailingState   uint8
	invalidTrailing bool
}

func newAttachmentMultipartReader(reader io.Reader, boundary string) *attachmentMultipartReader {
	closing := []byte("\r\n--" + boundary + "--")
	prefix := make([]int, len(closing))
	for i, j := 1, 0; i < len(closing); i++ {
		for j > 0 && closing[i] != closing[j] {
			j = prefix[j-1]
		}
		if closing[i] == closing[j] {
			j++
		}
		prefix[i] = j
	}
	return &attachmentMultipartReader{reader: reader, closing: closing, prefix: prefix}
}

func (r *attachmentMultipartReader) Read(p []byte) (int, error) {
	n, err := r.reader.Read(p)
	for _, b := range p[:n] {
		r.observe(b)
	}
	return n, err
}

func (r *attachmentMultipartReader) observe(b byte) {
	if r.sawClosing {
		switch r.trailingState {
		case 0:
			if b == '\r' {
				r.trailingState = 1
				return
			}
		case 1:
			if b == '\n' {
				r.trailingState = 2
				return
			}
		}
		r.invalidTrailing = true
		return
	}
	r.observeClosingByte(b)
}

func (r *attachmentMultipartReader) observeClosingByte(b byte) {
	for r.matched > 0 && b != r.closing[r.matched] {
		r.matched = r.prefix[r.matched-1]
	}
	if b == r.closing[r.matched] {
		r.matched++
		if r.matched == len(r.closing) {
			// Go's mime/multipart body scanner treats the two dashes following a
			// boundary prefix as a delimiter before it validates the remainder of
			// the line. Consequently "--boundary--X" is ambiguous, malformed input,
			// not file data. Mark the close immediately so any following byte other
			// than one terminal CRLF is rejected consistently with the parser.
			r.sawClosing = true
			r.matched = 0
		}
	}
}

func (r *attachmentMultipartReader) validTermination() bool {
	return r.sawClosing && !r.invalidTrailing && r.trailingState != 1
}

func writeAttachmentReadError(w http.ResponseWriter, err error) {
	if errors.Is(err, errUploadTooLarge) {
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "attachment too large", validationDetails("attachment_too_large", nil))
		return
	}
	if errors.Is(err, errInvalidMultipart) {
		writeValidationError(w, "invalid multipart form: send exactly one file field", "invalid_multipart", nil)
		return
	}
	writeInternal(w, err)
}

func (s *Server) writeAttachmentMutationError(w http.ResponseWriter, err error) {
	var conflict *store.AttachmentConflictError
	if errors.As(err, &conflict) {
		writeError(w, http.StatusConflict, "CONFLICT", "attachment already exists in this project", map[string]any{"reason": conflict.Reason, "filename": conflict.Filename})
		return
	}
	switch {
	case errors.Is(err, attachmentblob.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "attachment too large", validationDetails("attachment_too_large", nil))
	case errors.Is(err, attachmentblob.ErrEmpty):
		writeValidationError(w, "empty attachments are not supported", "empty_attachment", nil)
	case errors.Is(err, attachmentvalidation.ErrUnsupported):
		writeValidationError(w, "unsupported attachment type", "unsupported_attachment_type", nil)
	case errors.Is(err, attachmentvalidation.ErrDeferred):
		writeValidationError(w, "this attachment type is not currently available", "attachment_type_deferred", nil)
	case errors.Is(err, attachmentvalidation.ErrInvalid):
		writeValidationError(w, "invalid attachment", "invalid_attachment", nil)
	case errors.Is(err, store.ErrAttachmentCountLimit):
		writeError(w, http.StatusInsufficientStorage, "ATTACHMENT_COUNT_LIMIT", "attachment count limit exceeded", nil)
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "attachment operation cancelled", nil)
	default:
		if isStoreError(err) {
			writeStoreErr(w, err, true)
			return
		}
		s.logger.Printf("attachment operation failed: %v", err)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", nil)
	}
}

func (s *Server) handleAttachments(w http.ResponseWriter, r *http.Request, rest []string) {
	if !s.attachmentsEnabled {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	if len(rest) == 2 && rest[1] == "download" {
		s.serveAttachmentDownload(w, r, rest[0])
		return
	}
	if len(rest) != 1 || !store.IsCanonicalAssetUUID(rest[0]) {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	switch r.Method {
	case http.MethodPatch:
		var in struct {
			Filename string `json:"filename"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}
		a, err := s.attachmentService.Rename(s.requestContext(r), rest[0], in.Filename)
		if err != nil {
			s.writeAttachmentMutationError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, attachmentJSON(a))
	case http.MethodDelete:
		if err := s.attachmentService.Delete(s.requestContext(r), rest[0]); err != nil {
			s.writeAttachmentMutationError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
	}
}

func safeAttachmentASCIIName(name string) string {
	var b strings.Builder
	for _, r := range name {
		if r >= 0x20 && r <= 0x7e && r != '"' && r != '\\' && r != ';' && !unicode.IsControl(r) {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
		if b.Len() >= 150 {
			break
		}
	}
	out := strings.TrimSpace(b.String())
	if out == "" || out == "." || out == ".." {
		return "attachment"
	}
	return out
}

func attachmentDisposition(name string) string {
	return `attachment; filename="` + safeAttachmentASCIIName(name) + `"; filename*=UTF-8''` + url.PathEscape(name)
}

func (s *Server) serveAttachmentDownload(w http.ResponseWriter, r *http.Request, id string) {
	if !s.attachmentsEnabled || (r.Method != http.MethodGet && r.Method != http.MethodHead) || !store.IsCanonicalAssetUUID(id) {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	ctx := s.requestContext(r)
	userID, _ := store.UserIDFromContext(ctx)
	userKey := fmt.Sprintf("user:%d", userID)
	// Throttle before the metadata lookup so repeated unknown UUIDs cannot turn
	// authorization checks into an unbounded database workload. The key and response
	// do not depend on whether the requested attachment exists.
	if !s.attachmentDownloadLimit.Allow(userKey, "") {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many attachment downloads", nil)
		return
	}
	a, err := s.store.GetAttachmentForServe(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrUnauthorized) || errors.Is(err, store.ErrForbidden) {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
			return
		}
		writeInternal(w, err)
		return
	}
	release, err := s.attachmentDownloadSlots.acquire(a.ProjectID, userKey)
	if err != nil {
		w.Header().Set("Retry-After", "2")
		writeError(w, http.StatusServiceUnavailable, "BUSY", "server is processing too many attachment downloads", nil)
		return
	}
	defer release()
	f, fi, err := s.attachmentBlobs.Open(a.UUID)
	if err != nil || fi.Size() != a.SizeBytes {
		if err == nil {
			_ = f.Close()
		}
		if err == nil || errors.Is(err, fs.ErrNotExist) {
			s.logger.Printf("attachment file missing or size mismatch uuid=%s", a.UUID)
		} else {
			s.logger.Printf("attachment open failed uuid=%s: %v", a.UUID, err)
		}
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	defer f.Close()
	if rangeHeader := r.Header.Get("Range"); rangeHeader != "" && strings.Contains(rangeHeader, ",") {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", a.SizeBytes))
		writeError(w, http.StatusRequestedRangeNotSatisfiable, "RANGE_NOT_SATISFIABLE", "multiple ranges are not supported", nil)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/octet-stream")
	h.Set("Content-Disposition", attachmentDisposition(a.Filename))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cache-Control", "private, no-store")
	h.Set("Pragma", "no-cache")
	h.Set("Accept-Ranges", "bytes")
	h.Set("ETag", `"`+a.SHA256+`"`)
	h.Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	h.Set("Content-Length", strconv.FormatInt(a.SizeBytes, 10))
	http.ServeContent(w, r, "", time.Time{}, f)
}

func (s *Server) handleHumanAttachment(w http.ResponseWriter, r *http.Request) {
	if !s.attachmentsEnabled || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		http.NotFound(w, r)
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/attachments/")
	if id == "" || strings.Contains(id, "/") {
		http.NotFound(w, r)
		return
	}
	ctx := s.requestContext(r)
	if _, ok := store.UserIDFromContext(ctx); !ok {
		// The destination is constructed only from the fixed canonical path; query parameters and
		// external origins are never accepted into the continuation.
		next := "/attachments/" + url.PathEscape(id)
		http.Redirect(w, r, "/auth/login?next="+url.QueryEscape(next), http.StatusFound)
		return
	}
	s.serveAttachmentDownload(w, r, id)
}
