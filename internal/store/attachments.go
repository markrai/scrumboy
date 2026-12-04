package store

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	attachmentfilename "scrumboy/internal/attachments/filename"
)

const (
	MaxAttachmentsPerProject    = 1000
	MaxAttachmentsPerInstance   = 100000
	maxAttachmentFilenameBytes  = 255
	maxAttachmentExtensionBytes = maxAttachmentFilenameBytes
)

var ErrAttachmentCountLimit = errors.New("attachment count limit exceeded")

const (
	ReasonAttachmentDuplicateContent = "attachment_duplicate_content"
	ReasonAttachmentDuplicateName    = "attachment_duplicate_name"
)

type AttachmentConflictError struct {
	Reason   string
	Filename string
}

func (e *AttachmentConflictError) Error() string {
	return fmt.Sprintf("attachment conflict: %s (%q)", e.Reason, e.Filename)
}

func (e *AttachmentConflictError) Unwrap() error { return ErrConflict }

func ValidateAttachmentProjectUniqueness(attachments []AttachmentExport) error {
	if len(attachments) == 0 {
		return nil
	}
	if len(attachments) > MaxAttachmentsPerProject {
		return fmt.Errorf("%w: too many project attachments", ErrValidation)
	}
	names := make(map[string]struct{}, len(attachments))
	hashes := make(map[string]struct{}, len(attachments))
	for _, a := range attachments {
		name, err := CanonicalAttachmentFilename(a.Filename)
		if err != nil {
			return err
		}
		if !isLowerHex64(a.SHA256) {
			return fmt.Errorf("%w: invalid attachment content hash", ErrValidation)
		}
		key := attachmentfilename.Key(name)
		if _, exists := names[key]; exists {
			return fmt.Errorf("%w: duplicate attachment filename %q", ErrValidation, a.Filename)
		}
		if _, exists := hashes[a.SHA256]; exists {
			return fmt.Errorf("%w: duplicate attachment content for %q", ErrValidation, a.Filename)
		}
		names[key] = struct{}{}
		hashes[a.SHA256] = struct{}{}
	}
	return nil
}

func checkAttachmentConflictTx(ctx context.Context, tx *sql.Tx, projectID, excludeID int64, name, sha string) error {
	var existing string
	if sha != "" {
		err := tx.QueryRowContext(ctx, `SELECT filename FROM project_attachments WHERE project_id = ? AND sha256 = ? AND id != ?`, projectID, sha, excludeID).Scan(&existing)
		if err == nil {
			return &AttachmentConflictError{Reason: ReasonAttachmentDuplicateContent, Filename: existing}
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("check attachment content conflict: %w", err)
		}
	}
	err := tx.QueryRowContext(ctx, `SELECT filename FROM project_attachments WHERE project_id = ? AND filename_key = ? AND id != ?`, projectID, attachmentfilename.Key(name), excludeID).Scan(&existing)
	if err == nil {
		return &AttachmentConflictError{Reason: ReasonAttachmentDuplicateName, Filename: existing}
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("check attachment name conflict: %w", err)
	}
	return nil
}

type AttachmentCountLimitError struct {
	Scope string
	Limit int
}

func (e *AttachmentCountLimitError) Error() string {
	return fmt.Sprintf("attachment count limit exceeded: %s limit %d", e.Scope, e.Limit)
}

func (e *AttachmentCountLimitError) Unwrap() error { return ErrAttachmentCountLimit }

// ProjectAttachment is immutable file metadata plus a renameable display/download filename.
// Its classification fields describe the admission policy used at upload time; they do not
// determine whether an already accepted file remains accessible.
type ProjectAttachment struct {
	ID                int64
	UUID              string
	ProjectID         int64
	UploaderUserID    *int64
	UploaderPublicID  string
	UploaderName      string
	Filename          string
	DetectedMediaType string
	FileExtension     string
	ValidationProfile string
	SizeBytes         int64
	SHA256            string
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

type AttachmentFileRef struct {
	UUID string
}

type AttachmentPage struct {
	Items      []ProjectAttachment
	NextCursor *string
}

type CreateProjectAttachmentInput struct {
	UUID              string
	ProjectID         int64
	TodoLocalID       int64
	Filename          string
	DetectedMediaType string
	FileExtension     string
	ValidationProfile string
	SizeBytes         int64
	SHA256            string
}

// CanonicalAttachmentFilename applies representation-only normalization and rejects unsafe path,
// control, bidi-formatting and overlong names. It never changes or interprets file bytes.
func CanonicalAttachmentFilename(name string) (string, error) {
	if !utf8.ValidString(name) {
		return "", fmt.Errorf("%w: attachment filename is not valid UTF-8", ErrValidation)
	}
	name = strings.TrimSpace(norm.NFC.String(name))
	if name == "" || name == "." || name == ".." || len(name) > maxAttachmentFilenameBytes {
		return "", fmt.Errorf("%w: invalid attachment filename", ErrValidation)
	}
	for _, r := range name {
		if r == '/' || r == '\\' || r == 0 || unicode.IsControl(r) || isBidiFormatting(r) {
			return "", fmt.Errorf("%w: unsafe attachment filename", ErrValidation)
		}
	}
	if filepath.Base(name) != name {
		return "", fmt.Errorf("%w: unsafe attachment filename", ErrValidation)
	}
	return name, nil
}

func isBidiFormatting(r rune) bool {
	return r == '\u061c' || r == '\u200e' || r == '\u200f' ||
		(r >= '\u202a' && r <= '\u202e') || (r >= '\u2066' && r <= '\u2069')
}

func validAttachmentExtension(ext string) bool {
	if !utf8.ValidString(ext) || len(ext) > maxAttachmentExtensionBytes || ext != norm.NFC.String(ext) || ext != strings.ToLower(ext) {
		return false
	}
	for _, r := range ext {
		if r == '.' || r == '/' || r == '\\' || unicode.IsControl(r) || isBidiFormatting(r) {
			return false
		}
	}
	return true
}

func attachmentFilenameExtension(name string) string {
	return norm.NFC.String(strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")))
}

func equivalentAttachmentExtensions(a, b string) bool {
	if a == b {
		return true
	}
	return (a == "jpg" || a == "jpeg") && (b == "jpg" || b == "jpeg")
}

func validateAttachmentMetadata(in CreateProjectAttachmentInput) (string, error) {
	if !IsCanonicalAssetUUID(in.UUID) || in.ProjectID <= 0 || in.TodoLocalID <= 0 ||
		in.SizeBytes <= 0 || !isLowerHex64(in.SHA256) {
		return "", fmt.Errorf("%w: invalid attachment metadata", ErrValidation)
	}
	name, err := CanonicalAttachmentFilename(in.Filename)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(in.DetectedMediaType) == "" || len(in.DetectedMediaType) > 127 ||
		strings.TrimSpace(in.ValidationProfile) == "" || len(in.ValidationProfile) > 64 ||
		!validAttachmentExtension(in.FileExtension) {
		return "", fmt.Errorf("%w: invalid attachment classification", ErrValidation)
	}
	if attachmentFilenameExtension(name) != in.FileExtension {
		return "", fmt.Errorf("%w: attachment filename extension does not match classification", ErrValidation)
	}
	return name, nil
}

// ValidateAttachmentArchiveMetadata validates representation and integrity metadata without
// applying the current upload type-admission policy. Restore must remain possible after that
// policy changes, including for opaque files with no conventional extension.
func ValidateAttachmentArchiveMetadata(a AttachmentExport) error {
	if !IsCanonicalAssetUUID(a.ID) || a.SizeBytes <= 0 || !isLowerHex64(a.SHA256) {
		return fmt.Errorf("%w: invalid attachment archive metadata", ErrValidation)
	}
	if _, err := CanonicalAttachmentFilename(a.Filename); err != nil {
		return err
	}
	if strings.TrimSpace(a.DetectedMediaType) == "" || len(a.DetectedMediaType) > 127 ||
		strings.TrimSpace(a.ValidationProfile) == "" || len(a.ValidationProfile) > 64 ||
		!validAttachmentExtension(a.FileExtension) || len(a.UploaderPublicID) > 64 ||
		utf8.RuneCountInString(a.UploaderName) > 255 || a.CreatedAt.IsZero() || a.UpdatedAt.IsZero() {
		return fmt.Errorf("%w: invalid attachment archive classification", ErrValidation)
	}
	return nil
}

const projectAttachmentColumns = `id, uuid, project_id, uploader_user_id, uploader_public_id, uploader_name, filename, detected_media_type, file_extension, validation_profile, size_bytes, sha256, created_at, updated_at`

func scanProjectAttachment(row rowScanner) (ProjectAttachment, error) {
	var a ProjectAttachment
	var uploader sql.NullInt64
	var created, updated int64
	if err := row.Scan(&a.ID, &a.UUID, &a.ProjectID, &uploader, &a.UploaderPublicID,
		&a.UploaderName, &a.Filename, &a.DetectedMediaType, &a.FileExtension,
		&a.ValidationProfile, &a.SizeBytes, &a.SHA256, &created, &updated); err != nil {
		return ProjectAttachment{}, err
	}
	if uploader.Valid {
		v := uploader.Int64
		a.UploaderUserID = &v
	}
	a.CreatedAt = time.UnixMilli(created).UTC()
	a.UpdatedAt = time.UnixMilli(updated).UTC()
	return a, nil
}

func (s *Store) authorizeAttachmentReadTx(ctx context.Context, tx *sql.Tx, projectID int64) (ProjectRole, error) {
	userID, ok := UserIDFromContext(ctx)
	if !ok || userID == 0 {
		return "", ErrNotFound
	}
	var interactive, durable bool
	if err := tx.QueryRowContext(ctx, `SELECT is_service = 0 FROM users WHERE id = ?`, userID).Scan(&interactive); err != nil || !interactive {
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("authorize attachment reader: %w", err)
		}
		return "", ErrNotFound
	}
	if err := tx.QueryRowContext(ctx, `SELECT expires_at IS NULL AND import_batch_id IS NULL FROM projects WHERE id = ?`, projectID).Scan(&durable); err != nil || !durable {
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", fmt.Errorf("authorize attachment project read: %w", err)
		}
		return "", ErrNotFound
	}
	role, err := s.getProjectRoleTx(ctx, tx, projectID, userID)
	if err != nil {
		return "", err
	}
	if !role.HasMinimumRole(RoleViewer) {
		return "", ErrNotFound
	}
	return role, nil
}

func parseAttachmentCursor(cursor string) (int64, int64, error) {
	b, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return 0, 0, fmt.Errorf("%w: invalid attachment cursor", ErrValidation)
	}
	parts := strings.Split(string(b), ":")
	if len(parts) != 2 {
		return 0, 0, fmt.Errorf("%w: invalid attachment cursor", ErrValidation)
	}
	created, err1 := strconv.ParseInt(parts[0], 10, 64)
	id, err2 := strconv.ParseInt(parts[1], 10, 64)
	if err1 != nil || err2 != nil || id <= 0 {
		return 0, 0, fmt.Errorf("%w: invalid attachment cursor", ErrValidation)
	}
	return created, id, nil
}

func attachmentCursor(a ProjectAttachment) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(a.CreatedAt.UnixMilli(), 10) + ":" + strconv.FormatInt(a.ID, 10)))
}

// ListProjectAttachments returns a bounded newest-first project repository. Authorization is
// re-evaluated for every page and service identities are intentionally ineligible.
func (s *Store) ListProjectAttachments(ctx context.Context, projectID int64, limit int, cursor string) (AttachmentPage, error) {
	return s.SearchProjectAttachments(ctx, projectID, limit, cursor, "", "", "")
}

func (s *Store) SearchProjectAttachments(ctx context.Context, projectID int64, limit int, cursor, search, kind, order string) (AttachmentPage, error) {
	if len(search) > 4*maxAttachmentFilenameBytes || !utf8.ValidString(search) || strings.IndexByte(search, 0) >= 0 {
		return AttachmentPage{}, fmt.Errorf("%w: invalid attachment search", ErrValidation)
	}
	if order != "" && order != "newest" && order != "oldest" {
		return AttachmentPage{}, fmt.Errorf("%w: invalid attachment order", ErrValidation)
	}
	if kind != "" && kind != "images" && kind != "documents" && kind != "archives" && kind != "other" {
		return AttachmentPage{}, fmt.Errorf("%w: invalid attachment type filter", ErrValidation)
	}
	if limit <= 0 {
		limit = 25
	}
	if limit > 100 {
		return AttachmentPage{}, fmt.Errorf("%w: attachment page limit exceeds 100", ErrValidation)
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return AttachmentPage{}, fmt.Errorf("begin list attachments: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := s.authorizeAttachmentReadTx(ctx, tx, projectID); err != nil {
		return AttachmentPage{}, err
	}
	query := `SELECT ` + projectAttachmentColumns + ` FROM project_attachments WHERE project_id = ?`
	args := []any{projectID}
	if key := attachmentfilename.Key(search); key != "" {
		query += ` AND instr(filename_key, ?) > 0`
		args = append(args, key)
	}
	switch kind {
	case "images":
		query += ` AND file_extension IN ('png','jpg','jpeg','gif','webp','svg','bmp','tif','tiff','avif','heic')`
	case "documents":
		query += ` AND file_extension IN ('txt','md','csv','pdf','doc','docx','xls','xlsx','ppt','pptx','odt','ods','odp','rtf')`
	case "archives":
		query += ` AND file_extension IN ('zip','7z','rar','tar','gz','bz2','xz')`
	case "other":
		query += ` AND file_extension NOT IN ('png','jpg','jpeg','gif','webp','svg','bmp','tif','tiff','avif','heic','txt','md','csv','pdf','doc','docx','xls','xlsx','ppt','pptx','odt','ods','odp','rtf','zip','7z','rar','tar','gz','bz2','xz')`
	}
	comparison, direction := "<", "DESC"
	if order == "oldest" {
		comparison, direction = ">", "ASC"
	}
	if cursor != "" {
		created, id, err := parseAttachmentCursor(cursor)
		if err != nil {
			return AttachmentPage{}, err
		}
		query += " AND (created_at " + comparison + " ? OR (created_at = ? AND id " + comparison + " ?))"
		args = append(args, created, created, id)
	}
	query += " ORDER BY created_at " + direction + ", id " + direction + " LIMIT ?"
	args = append(args, limit+1)
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return AttachmentPage{}, fmt.Errorf("list attachments: %w", err)
	}
	defer rows.Close()
	items := make([]ProjectAttachment, 0, limit+1)
	for rows.Next() {
		a, err := scanProjectAttachment(rows)
		if err != nil {
			return AttachmentPage{}, fmt.Errorf("scan attachment: %w", err)
		}
		items = append(items, a)
	}
	if err := rows.Err(); err != nil {
		return AttachmentPage{}, fmt.Errorf("iterate attachments: %w", err)
	}
	page := AttachmentPage{Items: items}
	if len(items) > limit {
		items = items[:limit]
		page.Items = items
		next := attachmentCursor(items[len(items)-1])
		page.NextCursor = &next
	}
	return page, nil
}

// GetAttachmentForServe applies the authenticated membership boundary before returning metadata.
// Unknown, deleted, staging, temporary and unauthorized resources all return ErrNotFound.
func (s *Store) GetAttachmentForServe(ctx context.Context, uuid string) (ProjectAttachment, error) {
	if !IsCanonicalAssetUUID(uuid) {
		return ProjectAttachment{}, ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("begin get attachment: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	a, err := scanProjectAttachment(tx.QueryRowContext(ctx, `SELECT `+projectAttachmentColumns+` FROM project_attachments WHERE uuid = ?`, uuid))
	if errors.Is(err, sql.ErrNoRows) {
		return ProjectAttachment{}, ErrNotFound
	}
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("get attachment: %w", err)
	}
	if _, err := s.authorizeAttachmentReadTx(ctx, tx, a.ProjectID); err != nil {
		return ProjectAttachment{}, err
	}
	return a, nil
}

func (s *Store) authorizeAttachmentUploadTx(ctx context.Context, tx *sql.Tx, projectID, todoLocalID int64) (int64, error) {
	userID, ok := UserIDFromContext(ctx)
	if !ok || userID == 0 {
		return 0, ErrUnauthorized
	}
	var interactive, durable bool
	if err := tx.QueryRowContext(ctx, `SELECT is_service = 0 FROM users WHERE id = ?`, userID).Scan(&interactive); errors.Is(err, sql.ErrNoRows) {
		return 0, ErrUnauthorized
	} else if err != nil {
		return 0, fmt.Errorf("authorize attachment user: %w", err)
	}
	if !interactive {
		return 0, ErrForbidden
	}
	if err := tx.QueryRowContext(ctx, `SELECT expires_at IS NULL AND import_batch_id IS NULL FROM projects WHERE id = ?`, projectID).Scan(&durable); errors.Is(err, sql.ErrNoRows) || (err == nil && !durable) {
		return 0, ErrNotFound
	} else if err != nil {
		return 0, fmt.Errorf("authorize attachment project: %w", err)
	}
	role, err := s.getProjectRoleTx(ctx, tx, projectID, userID)
	if err != nil {
		return 0, err
	}
	if role == "" {
		return 0, ErrNotFound
	}
	todoID, err := getTodoIDByLocalIDTx(ctx, tx, projectID, todoLocalID)
	if err != nil {
		return 0, err
	}
	todo, err := getTodoTx(ctx, tx, todoID)
	if err != nil {
		return 0, err
	}
	if todo.ArchivedAt != nil {
		return 0, todoArchivedError()
	}
	if GetTodoEditScope(role, userID, &todo) == TodoEditNone {
		return 0, ErrForbidden
	}
	return userID, nil
}

// AuthorizeAttachmentUpload is an advisory preflight. CreateProjectAttachment repeats it inside
// the authoritative write transaction after serializing project writes.
func (s *Store) AuthorizeAttachmentUpload(ctx context.Context, projectID, todoLocalID int64) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("begin authorize attachment upload: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	_, err = s.authorizeAttachmentUploadTx(ctx, tx, projectID, todoLocalID)
	return err
}

func (s *Store) checkAttachmentCountTx(ctx context.Context, tx *sql.Tx, projectID int64) error {
	return s.checkAttachmentCountWithCreditTx(ctx, tx, projectID, 0)
}

func (s *Store) checkAttachmentCountWithCreditTx(ctx context.Context, tx *sql.Tx, projectID int64, instanceCredit int) error {
	var project, instance int
	if err := tx.QueryRowContext(ctx, `SELECT
COALESCE((SELECT COUNT(*) FROM project_attachments WHERE project_id = ?), 0),
COALESCE((SELECT COUNT(*) FROM project_attachments), 0)`, projectID).Scan(&project, &instance); err != nil {
		return fmt.Errorf("attachment count: %w", err)
	}
	if project >= MaxAttachmentsPerProject {
		return &AttachmentCountLimitError{Scope: "project", Limit: MaxAttachmentsPerProject}
	}
	if instanceCredit > instance {
		instanceCredit = instance
	}
	if instance-instanceCredit >= MaxAttachmentsPerInstance {
		return &AttachmentCountLimitError{Scope: "instance", Limit: MaxAttachmentsPerInstance}
	}
	return nil
}

func (s *Store) CreateProjectAttachment(ctx context.Context, in CreateProjectAttachmentInput) (ProjectAttachment, error) {
	name, err := validateAttachmentMetadata(in)
	if err != nil {
		return ProjectAttachment{}, err
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("begin create attachment: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := serializeProjectWriteTx(ctx, tx, in.ProjectID); err != nil {
		return ProjectAttachment{}, err
	}
	userID, err := s.authorizeAttachmentUploadTx(ctx, tx, in.ProjectID, in.TodoLocalID)
	if err != nil {
		return ProjectAttachment{}, err
	}
	if err := checkAttachmentConflictTx(ctx, tx, in.ProjectID, 0, name, in.SHA256); err != nil {
		return ProjectAttachment{}, err
	}
	if err := s.checkAttachmentCountTx(ctx, tx, in.ProjectID); err != nil {
		return ProjectAttachment{}, err
	}
	if err := s.checkAssetBudgetTx(ctx, tx, in.ProjectID, in.SizeBytes); err != nil {
		return ProjectAttachment{}, err
	}
	var publicID, uploaderName string
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(public_id, ''), name FROM users WHERE id = ? AND is_service = 0`, userID).Scan(&publicID, &uploaderName); err != nil {
		return ProjectAttachment{}, fmt.Errorf("attachment uploader: %w", err)
	}
	now := nowUnixMs()
	res, err := tx.ExecContext(ctx, `INSERT INTO project_attachments(
uuid, project_id, uploader_user_id, uploader_public_id, uploader_name, filename, filename_key,
detected_media_type, file_extension, validation_profile, size_bytes, sha256, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, in.UUID, in.ProjectID, userID, publicID,
		uploaderName, name, attachmentfilename.Key(name), in.DetectedMediaType, in.FileExtension, in.ValidationProfile,
		in.SizeBytes, in.SHA256, now, now)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint failed") {
			return ProjectAttachment{}, fmt.Errorf("%w: attachment already exists", ErrConflict)
		}
		return ProjectAttachment{}, fmt.Errorf("insert attachment: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("attachment id: %w", err)
	}
	if err := insertAuditEventTx(ctx, tx, in.ProjectID, &userID, "attachment_uploaded", "attachment", &id,
		map[string]any{"uuid": in.UUID, "filename": name, "size_bytes": in.SizeBytes, "sha256": in.SHA256}); err != nil {
		return ProjectAttachment{}, fmt.Errorf("audit attachment upload: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return ProjectAttachment{}, fmt.Errorf("commit create attachment: %w", err)
	}
	t := time.UnixMilli(now).UTC()
	return ProjectAttachment{ID: id, UUID: in.UUID, ProjectID: in.ProjectID, UploaderUserID: &userID,
		UploaderPublicID: publicID, UploaderName: uploaderName, Filename: name,
		DetectedMediaType: in.DetectedMediaType, FileExtension: in.FileExtension,
		ValidationProfile: in.ValidationProfile, SizeBytes: in.SizeBytes, SHA256: in.SHA256,
		CreatedAt: t, UpdatedAt: t}, nil
}

func (s *Store) authorizeAttachmentManageTx(ctx context.Context, tx *sql.Tx, projectID int64) (int64, error) {
	userID, ok := UserIDFromContext(ctx)
	if !ok || userID == 0 {
		return 0, ErrUnauthorized
	}
	var durable, interactive bool
	if err := tx.QueryRowContext(ctx, `SELECT is_service = 0 FROM users WHERE id = ?`, userID).Scan(&interactive); err != nil || !interactive {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrUnauthorized
		}
		if err != nil {
			return 0, fmt.Errorf("authorize attachment manager: %w", err)
		}
		return 0, ErrForbidden
	}
	if err := tx.QueryRowContext(ctx, `SELECT expires_at IS NULL AND import_batch_id IS NULL FROM projects WHERE id = ?`, projectID).Scan(&durable); errors.Is(err, sql.ErrNoRows) || (err == nil && !durable) {
		return 0, ErrNotFound
	} else if err != nil {
		return 0, fmt.Errorf("authorize attachment project: %w", err)
	}
	role, err := s.getProjectRoleTx(ctx, tx, projectID, userID)
	if err != nil {
		return 0, err
	}
	if role == "" {
		return 0, ErrNotFound
	}
	if !role.HasMinimumRole(RoleMaintainer) {
		return 0, ErrForbidden
	}
	return userID, nil
}

func (s *Store) RenameProjectAttachment(ctx context.Context, uuid, filename string) (ProjectAttachment, error) {
	name, err := CanonicalAttachmentFilename(filename)
	if err != nil {
		return ProjectAttachment{}, err
	}
	if !IsCanonicalAssetUUID(uuid) {
		return ProjectAttachment{}, ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("begin rename attachment: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `UPDATE projects SET updated_at = updated_at
WHERE id = (SELECT project_id FROM project_attachments WHERE uuid = ?)`, uuid)
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("serialize attachment rename: %w", err)
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		if err != nil {
			return ProjectAttachment{}, fmt.Errorf("serialize attachment rename rows: %w", err)
		}
		return ProjectAttachment{}, ErrNotFound
	}
	a, err := scanProjectAttachment(tx.QueryRowContext(ctx, `SELECT `+projectAttachmentColumns+` FROM project_attachments WHERE uuid = ?`, uuid))
	if errors.Is(err, sql.ErrNoRows) {
		return ProjectAttachment{}, ErrNotFound
	}
	if err != nil {
		return ProjectAttachment{}, fmt.Errorf("get attachment: %w", err)
	}
	userID, err := s.authorizeAttachmentManageTx(ctx, tx, a.ProjectID)
	if err != nil {
		return ProjectAttachment{}, err
	}
	if ext := attachmentFilenameExtension(name); !equivalentAttachmentExtensions(ext, a.FileExtension) {
		return ProjectAttachment{}, fmt.Errorf("%w: attachment extension cannot change", ErrValidation)
	}
	if err := checkAttachmentConflictTx(ctx, tx, a.ProjectID, a.ID, name, ""); err != nil {
		return ProjectAttachment{}, err
	}
	now := nowUnixMs()
	if _, err := tx.ExecContext(ctx, `UPDATE project_attachments SET filename = ?, filename_key = ?, updated_at = ? WHERE id = ?`, name, attachmentfilename.Key(name), now, a.ID); err != nil {
		return ProjectAttachment{}, fmt.Errorf("rename attachment: %w", err)
	}
	if err := insertAuditEventTx(ctx, tx, a.ProjectID, &userID, "attachment_renamed", "attachment", &a.ID,
		map[string]any{"uuid": a.UUID, "old_filename": a.Filename, "filename": name}); err != nil {
		return ProjectAttachment{}, fmt.Errorf("audit attachment rename: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return ProjectAttachment{}, fmt.Errorf("commit rename attachment: %w", err)
	}
	a.Filename, a.UpdatedAt = name, time.UnixMilli(now).UTC()
	return a, nil
}

func (s *Store) DeleteProjectAttachment(ctx context.Context, uuid string) (AttachmentFileRef, error) {
	if !IsCanonicalAssetUUID(uuid) {
		return AttachmentFileRef{}, ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return AttachmentFileRef{}, fmt.Errorf("begin delete attachment: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `UPDATE projects SET updated_at = updated_at
WHERE id = (SELECT project_id FROM project_attachments WHERE uuid = ?)`, uuid)
	if err != nil {
		return AttachmentFileRef{}, fmt.Errorf("serialize attachment delete: %w", err)
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		if err != nil {
			return AttachmentFileRef{}, fmt.Errorf("serialize attachment delete rows: %w", err)
		}
		return AttachmentFileRef{}, ErrNotFound
	}
	a, err := scanProjectAttachment(tx.QueryRowContext(ctx, `SELECT `+projectAttachmentColumns+` FROM project_attachments WHERE uuid = ?`, uuid))
	if errors.Is(err, sql.ErrNoRows) {
		return AttachmentFileRef{}, ErrNotFound
	}
	if err != nil {
		return AttachmentFileRef{}, fmt.Errorf("get attachment: %w", err)
	}
	userID, err := s.authorizeAttachmentManageTx(ctx, tx, a.ProjectID)
	if err != nil {
		return AttachmentFileRef{}, err
	}
	if err := insertAuditEventTx(ctx, tx, a.ProjectID, &userID, "attachment_deleted", "attachment", &a.ID,
		map[string]any{"uuid": a.UUID, "filename": a.Filename, "size_bytes": a.SizeBytes, "sha256": a.SHA256}); err != nil {
		return AttachmentFileRef{}, fmt.Errorf("audit attachment delete: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM project_attachments WHERE id = ?`, a.ID); err != nil {
		return AttachmentFileRef{}, fmt.Errorf("delete attachment: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return AttachmentFileRef{}, fmt.Errorf("commit delete attachment: %w", err)
	}
	return AttachmentFileRef{UUID: a.UUID}, nil
}

func (s *Store) ExistingAttachmentUUIDs(ctx context.Context, uuids []string) (map[string]struct{}, error) {
	out := make(map[string]struct{})
	for start := 0; start < len(uuids); start += sqlInChunk {
		chunk := uuids[start:min(start+sqlInChunk, len(uuids))]
		args := make([]any, len(chunk))
		for i, uuid := range chunk {
			args[i] = uuid
		}
		rows, err := s.db.QueryContext(ctx, `SELECT uuid FROM project_attachments WHERE uuid IN (`+sqlPlaceholders(len(chunk))+`)`, args...)
		if err != nil {
			return nil, fmt.Errorf("existing attachment uuids: %w", err)
		}
		for rows.Next() {
			var uuid string
			if err := rows.Scan(&uuid); err != nil {
				_ = rows.Close()
				return nil, err
			}
			out[uuid] = struct{}{}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("iterate existing attachment uuids: %w", err)
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Store) HasAnyAttachments(ctx context.Context) (bool, error) {
	var ok bool
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM project_attachments)`).Scan(&ok); err != nil {
		return false, fmt.Errorf("has attachments: %w", err)
	}
	return ok, nil
}

func (s *Store) exportAttachmentsForProject(ctx context.Context, projectID int64) ([]AttachmentExport, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT uuid, filename, detected_media_type, file_extension,
validation_profile, size_bytes, sha256, uploader_public_id, uploader_name, created_at, updated_at
FROM project_attachments WHERE project_id = ? ORDER BY id`, projectID)
	if err != nil {
		return nil, fmt.Errorf("export attachments for project %d: %w", projectID, err)
	}
	defer rows.Close()
	var out []AttachmentExport
	for rows.Next() {
		var a AttachmentExport
		var created, updated int64
		if err := rows.Scan(&a.ID, &a.Filename, &a.DetectedMediaType, &a.FileExtension,
			&a.ValidationProfile, &a.SizeBytes, &a.SHA256, &a.UploaderPublicID,
			&a.UploaderName, &created, &updated); err != nil {
			return nil, fmt.Errorf("scan export attachment: %w", err)
		}
		a.CreatedAt = time.UnixMilli(created).UTC()
		a.UpdatedAt = time.UnixMilli(updated).UTC()
		if err := ValidateAttachmentArchiveMetadata(a); err != nil {
			return nil, fmt.Errorf("export attachment %s: %w", a.ID, err)
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate export attachments for project %d: %w", projectID, err)
	}
	return out, nil
}

// ExportHasAttachments reports whether an export requires the .sbz 1.5 attachment payload.
func ExportHasAttachments(data *ExportData) bool {
	if data == nil {
		return false
	}
	for _, p := range data.Projects {
		if len(p.Attachments) != 0 {
			return true
		}
	}
	return false
}

func listProjectAttachmentUUIDsTx(ctx context.Context, tx *sql.Tx, projectIDs []int64) ([]AttachmentFileRef, error) {
	var out []AttachmentFileRef
	for start := 0; start < len(projectIDs); start += sqlInChunk {
		chunk := projectIDs[start:min(start+sqlInChunk, len(projectIDs))]
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		rows, err := tx.QueryContext(ctx, `SELECT uuid FROM project_attachments WHERE project_id IN (`+sqlPlaceholders(len(chunk))+`) ORDER BY id`, args...)
		if err != nil {
			return nil, fmt.Errorf("list attachment files: %w", err)
		}
		for rows.Next() {
			var ref AttachmentFileRef
			if err := rows.Scan(&ref.UUID); err != nil {
				_ = rows.Close()
				return nil, err
			}
			out = append(out, ref)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("iterate attachment files: %w", err)
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
	}
	return out, nil
}
