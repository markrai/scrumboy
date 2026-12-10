package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"time"

	"scrumboy/internal/version"
)

// ExportData represents the complete export structure
// TODO(v1.3 backup): include projects.import_metadata and todos.import_metadata
// in ExportData / ProjectExport / TodoExport so Trello provenance survives a
// Scrumboy backup/restore round-trip. MVP keeps import_metadata DB-only and
// intentionally leaves import provenance outside the v1.2 backup contract.
type ExportData struct {
	Version    string          `json:"version"`
	ExportedAt time.Time       `json:"exportedAt"`
	Mode       string          `json:"mode"`
	Scope      string          `json:"scope"`
	ExportedBy *string         `json:"exportedBy,omitempty"`
	Projects   []ProjectExport `json:"projects"`
}

// WorkflowColumnExport represents a workflow column for backup.
type WorkflowColumnExport struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Position int    `json:"position"`
	IsDone   bool   `json:"isDone"`
}

// PriorityTierExport is the stable project-scoped priority definition used
// by the v1.1 backup format.
type PriorityTierExport struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Position int    `json:"position"`
}

// SprintExport represents a sprint for backup (project-scoped).
type SprintExport struct {
	Number         int64  `json:"number"`
	Name           string `json:"name"`
	PlannedStartAt int64  `json:"plannedStartAt"` // Unix ms
	PlannedEndAt   int64  `json:"plannedEndAt"`   // Unix ms
	State          string `json:"state"`
	StartedAt      *int64 `json:"startedAt,omitempty"` // Unix ms
	ClosedAt       *int64 `json:"closedAt,omitempty"`  // Unix ms
}

// ProjectExport represents a project with its todos and tags.
// EstimationMode is exported for readability only; on import it is ignored and we always use EstimationModeModifiedFibonacci (v1).
type ProjectExport struct {
	Slug               string  `json:"slug"`
	Name               string  `json:"name"`
	EstimationMode     string  `json:"estimationMode,omitempty"`
	Image              *string `json:"image,omitempty"`
	DominantColor      string  `json:"dominantColor,omitempty"`
	DefaultSprintWeeks int     `json:"defaultSprintWeeks,omitempty"`
	// SprintsEnabled is a pointer so absence (older exports predating this field) is
	// distinguishable from an explicit false; nil is treated as enabled on import.
	SprintsEnabled  *bool                  `json:"sprintsEnabled,omitempty"`
	AgendaEnabled   *bool                  `json:"agendaEnabled,omitempty"`
	AgendaTimezone  string                 `json:"agendaTimezone,omitempty"`
	AgendaTitle     string                 `json:"agendaTitle,omitempty"`
	AgendaColor     string                 `json:"agendaColor,omitempty"`
	ExpiresAt       *time.Time             `json:"expiresAt"`
	CreatedAt       time.Time              `json:"createdAt"`
	UpdatedAt       time.Time              `json:"updatedAt"`
	WorkflowColumns []WorkflowColumnExport `json:"workflowColumns,omitempty"`
	PriorityTiers   []PriorityTierExport   `json:"priorityTiers"`
	// PriorityTiersPresent distinguishes a legacy omission from an explicit
	// empty array, which means canonical defaults in a priority-aware backup.
	PriorityTiersPresent bool           `json:"-"`
	Sprints              []SprintExport `json:"sprints,omitempty"`
	Todos                []TodoExport   `json:"todos"`
	Tags                 []TagExport    `json:"tags"`
	Links                []LinkExport   `json:"links,omitempty"`
	Wall                 *WallExport    `json:"wall,omitempty"`
	// CustomFields are the project's typed custom field definitions. Omitted when
	// the project defines none, so such backups stay byte-compatible.
	CustomFields []CustomFieldExport `json:"customFields,omitempty"`
	// Assets lists the note images referenced by this project's stories. It is only present in
	// .sbz archives (format 1.3+), whose assets/ entries carry the bytes; JSON exports never set it.
	Assets []AssetExport `json:"assets,omitempty"`
	// Attachments lists every project-owned attachment, including unreferenced files. Only .sbz
	// format 1.5 carries this field and the corresponding extensionless archive entries.
	Attachments []AttachmentExport `json:"attachments,omitempty"`
}

// CustomFieldExport is a project custom field definition in backup format.
type CustomFieldExport struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Type     string `json:"type"`
	Position int    `json:"position"`
}

// AssetExport describes one image in a .sbz archive. ID is the exporting instance's asset UUID;
// importers treat it as an archive-local identifier and never as a server identity.
type AssetExport struct {
	ID        string `json:"id"`
	MimeType  string `json:"mimeType"`
	SizeBytes int64  `json:"sizeBytes"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	SHA256    string `json:"sha256"`
	Name      string `json:"name,omitempty"`
}

// AttachmentExport describes a project attachment in a .sbz archive. ID is archive-local; a
// logical import always mints a fresh UUID. Uploader identity is historical display metadata,
// never a numeric foreign identity or an authorization grant.
type AttachmentExport struct {
	ID                string    `json:"id"`
	Filename          string    `json:"filename"`
	DetectedMediaType string    `json:"detectedMediaType"`
	FileExtension     string    `json:"fileExtension"`
	ValidationProfile string    `json:"validationProfile"`
	SizeBytes         int64     `json:"sizeBytes"`
	SHA256            string    `json:"sha256"`
	UploaderPublicID  string    `json:"uploaderPublicId,omitempty"`
	UploaderName      string    `json:"uploaderName,omitempty"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

// TodoExport represents a todo in export format
type TodoExport struct {
	LocalID          int64     `json:"localId"`
	Title            string    `json:"title"`
	Body             string    `json:"body"`
	Status           string    `json:"status"`
	Rank             int64     `json:"rank"`
	SprintNumber     *int64    `json:"sprintNumber,omitempty"` // project-local sprint number; nil = backlog
	EstimationPoints *int64    `json:"estimationPoints,omitempty"`
	AssigneeUserId   *int64    `json:"assigneeUserId,omitempty"`
	CreatedByUserId  *int64    `json:"createdByUserId,omitempty"`
	Tags             []string  `json:"tags"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
	DoneAt           *int64    `json:"doneAt,omitempty"` // Unix ms; last completion time (set on transition into DONE, preserved on reopen)
	ArchivedAt       *int64    `json:"archivedAt"`
	// DueAt is the optional deadline (Unix ms). It is omitted when the todo has no due
	// date, so backups that use no due dates are byte-compatible with earlier exports.
	// On merge import an absent value preserves the existing due date.
	DueAt       *int64  `json:"dueAt,omitempty"`
	PriorityKey *string `json:"priorityKey"`
	// CustomFields holds the todo's custom field values by field key (string for
	// text/url, number for number). Omitted when empty; on merge import an absent
	// value preserves the todo's existing values.
	CustomFields map[string]any `json:"customFields,omitempty"`
	// PriorityKeyPresent distinguishes preserve-on-merge omission from an
	// explicit null clear.
	PriorityKeyPresent bool                `json:"-"`
	ArchivedAtPresent  bool                `json:"-"`
	Drawings           []TodoDrawingExport `json:"drawings,omitempty"`
	DrawingsPresent    bool                `json:"-"`
	NotesInk           json.RawMessage     `json:"notesInk,omitempty"`
	NotesInkPresent    bool                `json:"-"`
}

func supportedExportVersion(v string) bool { return v == "1.1" || v == "1.2" }

// importDueAtForInsert returns the due_at column value for an imported todo.
func importDueAtForInsert(t TodoExport) any {
	if t.DueAt == nil {
		return nil
	}
	return *t.DueAt
}

// importArchivedAtFutureSlackMs bounds how far ahead of the importing server's clock an
// imported archivedAt may sit. A backup cannot legitimately record an archive time in the
// future, but exporter/importer clock skew is real, so a day of slack is allowed. The
// bound also rejects the common unit mistake of supplying seconds*10^6 or nanoseconds,
// which would otherwise be stored verbatim and sit at the head of the newest-first archive
// page forever.
const importArchivedAtFutureSlackMs int64 = 24 * 60 * 60 * 1000

func validateBackupVersionAndArchiveFields(data *ExportData) error {
	return validateBackupData(data, false)
}

// validateBackupData validates the version and field rules. Format 1.3 (projects carrying
// assets) is accepted only from a .sbz archive, because only archives carry the image bytes.
func validateBackupData(data *ExportData, fromArchive bool) error {
	if data == nil {
		return importValidation(ReasonImportFileInvalid, "missing export data", map[string]any{"rule": "missing_export_data"})
	}
	if data.Scope == "project" && len(data.Projects) != 1 {
		return importValidation(ReasonImportFileInvalid, "project-scoped backups must contain exactly one project", map[string]any{"rule": "invalid_project_scope"})
	}
	if fromArchive {
		if !version.IsSupportedArchiveVersion(data.Version) {
			return importValidation(ReasonImportFileInvalid,
				fmt.Sprintf("unsupported archive export version %q (expected %s)", data.Version, version.ArchiveExportFormatVersion),
				map[string]any{"rule": "unsupported_archive_version", "version": data.Version})
		}
	} else {
		if version.IsSupportedArchiveVersion(data.Version) {
			return importValidation(ReasonImportFileInvalid,
				fmt.Sprintf("backups with images (format %s) must be imported as a .sbz archive", data.Version),
				map[string]any{"rule": "archive_required", "version": data.Version})
		}
		if !supportedExportVersion(data.Version) {
			return importValidation(ReasonImportFileInvalid,
				fmt.Sprintf("unsupported export version %q (expected %s)", data.Version, version.ExportFormatVersion),
				map[string]any{"rule": "unsupported_export_version", "version": data.Version})
		}
		for _, project := range data.Projects {
			if len(project.Assets) > 0 || len(project.Attachments) > 0 {
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("format %s project %q contains uploaded files; import the .sbz archive instead", data.Version, project.Name),
					map[string]any{"rule": "archive_required", "project": project.Name, "version": data.Version})
			}
		}
	}
	if fromArchive && data.Version != version.ArchiveExportFormatVersion {
		for _, project := range data.Projects {
			if len(project.Attachments) != 0 {
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("project attachments require .sbz format %s", version.ArchiveExportFormatVersion),
					map[string]any{"rule": "attachment_archive_version", "project": project.Name})
			}
		}
	}
	ceiling := time.Now().UTC().UnixMilli() + importArchivedAtFutureSlackMs
	for _, project := range data.Projects {
		if err := ValidateAttachmentProjectUniqueness(project.Attachments); err != nil {
			return err
		}
		localIDs := make(map[int64]struct{}, len(project.Todos))
		for _, todo := range project.Todos {
			if todo.LocalID != 0 {
				if _, dup := localIDs[todo.LocalID]; dup {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q has duplicate todo localId %d", project.Name, todo.LocalID),
						map[string]any{"project": project.Name, "localId": todo.LocalID, "rule": "duplicate_todo_local_id"})
				}
				localIDs[todo.LocalID] = struct{}{}
			}
			if data.Version == "1.1" && todo.ArchivedAtPresent {
				return importValidation(ReasonImportFileInvalid,
					fmt.Sprintf("format 1.1 todo %d contains 1.2 archivedAt data", todo.LocalID),
					map[string]any{"localId": todo.LocalID, "rule": "archived_at_version_mismatch"})
			}
			if todo.DueAt != nil && (*todo.DueAt <= 0 || *todo.DueAt >= maxDueAtMs) {
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("todo %d dueAt out of range", todo.LocalID),
					map[string]any{"project": project.Name, "localId": todo.LocalID, "rule": "due_at_out_of_range"})
			}
			if todo.ArchivedAt == nil {
				continue
			}
			// The archive cursor rejects negative timestamps, so a negative value here
			// would import a row that no archive page could ever paginate past.
			if *todo.ArchivedAt < 0 {
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("todo %d archivedAt must be non-negative", todo.LocalID),
					map[string]any{"project": project.Name, "localId": todo.LocalID, "rule": "archived_at_negative"})
			}
			if *todo.ArchivedAt > ceiling {
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("todo %d archivedAt %d is implausibly far in the future", todo.LocalID, *todo.ArchivedAt),
					map[string]any{"project": project.Name, "localId": todo.LocalID, "rule": "archived_at_future"})
			}
		}
	}
	return validateBackupDrawings(data, fromArchive)
}

func (p ProjectExport) MarshalJSON() ([]byte, error) {
	type alias ProjectExport
	raw, err := json.Marshal(alias(p))
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	if !p.PriorityTiersPresent {
		delete(fields, "priorityTiers")
	} else if p.PriorityTiers == nil {
		fields["priorityTiers"] = json.RawMessage("[]")
	}
	return json.Marshal(fields)
}

func (p *ProjectExport) UnmarshalJSON(data []byte) error {
	type alias ProjectExport
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	raw, present := fields["priorityTiers"]
	if present && bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return fmt.Errorf("priorityTiers must be an array")
	}
	*p = ProjectExport(decoded)
	p.PriorityTiersPresent = present
	return nil
}

func (t TodoExport) MarshalJSON() ([]byte, error) {
	type alias TodoExport
	raw, err := json.Marshal(alias(t))
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	if !t.PriorityKeyPresent {
		delete(fields, "priorityKey")
	}
	// A non-nil value is inherently present even when callers construct a
	// TodoExport directly; ArchivedAtPresent is needed only to represent an
	// explicit null versus an omitted v1.1-compatible field.
	if !t.ArchivedAtPresent && t.ArchivedAt == nil {
		delete(fields, "archivedAt")
	}
	return json.Marshal(fields)
}

func (t *TodoExport) UnmarshalJSON(data []byte) error {
	type alias TodoExport
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	_, present := fields["priorityKey"]
	_, archivedPresent := fields["archivedAt"]
	_, drawingsPresent := fields["drawings"]
	_, notesInkPresent := fields["notesInk"]
	*t = TodoExport(decoded)
	t.PriorityKeyPresent = present
	t.ArchivedAtPresent = archivedPresent
	t.DrawingsPresent = drawingsPresent
	t.NotesInkPresent = notesInkPresent
	return nil
}

// TagExport represents a tag in export format
type TagExport struct {
	Name  string  `json:"name"`
	Color *string `json:"color,omitempty"`
}

// LinkExport represents a todo link in export format (project-scoped by from/to local IDs).
type LinkExport struct {
	FromLocalID int64  `json:"fromLocalId"`
	ToLocalID   int64  `json:"toLocalId"`
	LinkType    string `json:"linkType"`
}

// WallExport represents the sticky-note wall document (Scrumbaby) for a project.
// The wall is a single JSON blob per project (one-to-one with projects). Note
// endpoints are opaque strings, so whole-document copy is safe across projects
// without id remapping; story endpoints ("story:<todo local ID>") are portable
// project-scoped references resolved against the imported placements on
// import. UpdatedAt is intentionally omitted: each import stamps its own
// import time on write. A missing field on an imported project means
// "no wall data in this backup" - existing walls on the target are preserved.
type WallExport struct {
	Notes   []WallNote                 `json:"notes"`
	Edges   []WallEdge                 `json:"edges,omitempty"`
	Stories []WallStoryPlacementExport `json:"stories,omitempty"`
	// StoriesPresent distinguishes a legacy omission from an explicitly empty
	// current-format placement set. Merge imports preserve existing placements
	// only for the legacy omission.
	StoriesPresent  bool            `json:"-"`
	Version         int64           `json:"version,omitempty"`
	Drawings        []DrawingStroke `json:"drawings,omitempty"`
	DrawingsPresent bool            `json:"-"`
}

func (w WallExport) MarshalJSON() ([]byte, error) {
	type alias WallExport
	raw, err := json.Marshal(alias(w))
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	present := w.StoriesPresent || w.Stories != nil
	if !present {
		delete(fields, "stories")
	} else {
		stories := w.Stories
		if stories == nil {
			stories = []WallStoryPlacementExport{}
		}
		storiesJSON, err := json.Marshal(stories)
		if err != nil {
			return nil, err
		}
		fields["stories"] = storiesJSON
	}
	if w.DrawingsPresent && len(w.Drawings) == 0 {
		fields["drawings"] = json.RawMessage("[]")
	}
	return json.Marshal(fields)
}

func (w *WallExport) UnmarshalJSON(data []byte) error {
	type alias WallExport
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	_, present := fields["stories"]
	_, drawingsPresent := fields["drawings"]
	*w = WallExport(decoded)
	w.StoriesPresent = present
	w.DrawingsPresent = drawingsPresent
	return nil
}

// WallStoryPlacementExport keeps Wall spatial state portable by referring to
// the Todo's project-local identity, never its internal database id.
type WallStoryPlacementExport struct {
	LocalID int64   `json:"localId"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Version int64   `json:"version,omitempty"`
}

// resolveImportDoneAt returns the done_at value for import. Uses export DoneAt when present;
// for DONE rows without DoneAt (legacy export), falls back to updatedAtMs.
func resolveImportDoneAt(exportDoneAt *int64, status Status, updatedAtMs int64) any {
	if exportDoneAt != nil {
		return *exportDoneAt
	}
	if status == StatusDone {
		return updatedAtMs
	}
	return nil
}

// ImportResult represents the result of an import operation
type ImportResult struct {
	Imported int      `json:"imported"`
	Updated  int      `json:"updated"`
	Created  int      `json:"created"`
	Warnings []string `json:"warnings,omitempty"`
}

// PreviewResult represents preview counts
type PreviewResult struct {
	Projects   int      `json:"projects"`
	Todos      int      `json:"todos"`
	Tags       int      `json:"tags"`
	Links      int      `json:"links,omitempty"`
	WillDelete int      `json:"willDelete,omitempty"`
	WillUpdate int      `json:"willUpdate,omitempty"`
	WillCreate int      `json:"willCreate,omitempty"`
	Warnings   []string `json:"warnings,omitempty"`
	// Assets and AssetBytes count images in an archive preview (0 for JSON).
	Assets          int   `json:"assets,omitempty"`
	AssetBytes      int64 `json:"assetBytes,omitempty"`
	Attachments     int   `json:"attachments,omitempty"`
	AttachmentBytes int64 `json:"attachmentBytes,omitempty"`
}

// getExportableProjectsSelector returns the SQL WHERE clause and args for projects that should be exported.
// CRITICAL: Export scope is ownership-based, not visibility-based. This invariant must be preserved.
// This selector is shared between export and Replace All delete to ensure exact match.
func (s *Store) getExportableProjectsSelector(ctx context.Context, mode Mode) (string, []any, error) {
	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return "", nil, err
	}
	return exportableProjectsSelector(ctx, mode, enabled)
}

func (s *Store) getExportableProjectsSelectorTx(ctx context.Context, tx *sql.Tx, mode Mode) (string, []any, error) {
	enabled, err := authEnabledTx(ctx, tx)
	if err != nil {
		return "", nil, err
	}
	return exportableProjectsSelector(ctx, mode, enabled)
}

func exportableProjectsSelector(ctx context.Context, mode Mode, authEnabled bool) (string, []any, error) {
	if mode == ModeAnonymous {
		// In anonymous mode, export the current project (single board)
		// We'll handle this differently in ExportAllProjects
		return "", nil, fmt.Errorf("anonymous mode selector should not be called directly")
	}

	// Full mode: Only projects where user is MAINTAINER (project role), or temp boards (creator).
	// System roles (Owner/Admin/User) do NOT grant export/import; only project maintainer does.
	if authEnabled {
		userID, ok := UserIDFromContext(ctx)
		if !ok {
			return "", nil, ErrUnauthorized
		}
		return `(
  (expires_at IS NOT NULL AND creator_user_id = ?) OR
  (expires_at IS NULL AND EXISTS (
    SELECT 1 FROM project_members pm
    WHERE pm.project_id = projects.id AND pm.user_id = ? AND pm.role = 'maintainer'
  ))
)`, []any{userID, userID}, nil
	}

	// Pre-bootstrap: export all projects
	return `1=1`, []any{}, nil
}

// ExportAllProjects exports all projects that the current user owns or temporary boards.
func (s *Store) ExportAllProjects(ctx context.Context, mode Mode) (*ExportData, error) {
	return s.exportProjects(ctx, mode, "")
}

// ExportProject exports one authorized project without first materializing an aggregate export.
func (s *Store) ExportProject(ctx context.Context, mode Mode, slug string) (*ExportData, error) {
	return s.exportProjects(ctx, mode, strings.TrimSpace(slug))
}

func (s *Store) exportProjects(ctx context.Context, mode Mode, targetSlug string) (*ExportData, error) {
	var projects []Project

	if mode == ModeAnonymous {
		// In anonymous mode, export the single current project
		// We need to get it from the context or find the most recent one
		rows, err := s.db.QueryContext(ctx, `
			SELECT id, name, image, slug, dominant_color, estimation_mode, default_sprint_weeks, sprints_enabled, owner_user_id, creator_user_id, last_activity_at, expires_at, created_at, updated_at
			FROM projects
			WHERE expires_at IS NOT NULL AND import_batch_id IS NULL
			ORDER BY updated_at DESC, id DESC
			LIMIT 1`)
		if err != nil {
			return nil, fmt.Errorf("list anonymous project: %w", err)
		}
		defer rows.Close()

		if rows.Next() {
			var p Project
			var createdAtMs, updatedAtMs, lastActivityAtMs int64
			var expiresAtMs sql.NullInt64
			var ownerUserID sql.NullInt64
			var creatorUserID sql.NullInt64
			var image sql.NullString
			var sprintsEnabled int
			if err := rows.Scan(&p.ID, &p.Name, &image, &p.Slug, &p.DominantColor, &p.EstimationMode, &p.DefaultSprintWeeks, &sprintsEnabled, &ownerUserID, &creatorUserID, &lastActivityAtMs, &expiresAtMs, &createdAtMs, &updatedAtMs); err != nil {
				return nil, fmt.Errorf("scan project: %w", err)
			}
			p.SprintsEnabled = sprintsEnabled == 1
			if image.Valid && image.String != "" {
				p.Image = &image.String
			}
			if ownerUserID.Valid {
				v := ownerUserID.Int64
				p.OwnerUserID = &v
			}
			if creatorUserID.Valid {
				v := creatorUserID.Int64
				p.CreatorUserID = &v
			}
			p.LastActivityAt = time.UnixMilli(lastActivityAtMs).UTC()
			if expiresAtMs.Valid {
				expiresAt := time.UnixMilli(expiresAtMs.Int64).UTC()
				p.ExpiresAt = &expiresAt
			}
			p.CreatedAt = time.UnixMilli(createdAtMs).UTC()
			p.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
			projects = []Project{p}
		}
	} else {
		// Full mode: use shared selector
		whereClause, args, err := s.getExportableProjectsSelector(ctx, mode)
		if err != nil {
			return nil, err
		}
		if targetSlug != "" {
			whereClause = "(" + whereClause + ") AND slug = ?"
			args = append(args, targetSlug)
		}

		rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
			SELECT id, name, image, slug, dominant_color, estimation_mode, default_sprint_weeks, sprints_enabled, owner_user_id, last_activity_at, expires_at, created_at, updated_at
			FROM projects
			WHERE %s
			ORDER BY updated_at DESC, id DESC`, whereClause), args...)
		if err != nil {
			return nil, fmt.Errorf("list projects: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var p Project
			var createdAtMs, updatedAtMs, lastActivityAtMs int64
			var expiresAtMs sql.NullInt64
			var ownerUserID sql.NullInt64
			var image sql.NullString
			var sprintsEnabled int
			if err := rows.Scan(&p.ID, &p.Name, &image, &p.Slug, &p.DominantColor, &p.EstimationMode, &p.DefaultSprintWeeks, &sprintsEnabled, &ownerUserID, &lastActivityAtMs, &expiresAtMs, &createdAtMs, &updatedAtMs); err != nil {
				return nil, fmt.Errorf("scan project: %w", err)
			}
			p.SprintsEnabled = sprintsEnabled == 1
			if image.Valid && image.String != "" {
				p.Image = &image.String
			}
			if ownerUserID.Valid {
				v := ownerUserID.Int64
				p.OwnerUserID = &v
			}
			p.LastActivityAt = time.UnixMilli(lastActivityAtMs).UTC()
			if expiresAtMs.Valid {
				expiresAt := time.UnixMilli(expiresAtMs.Int64).UTC()
				p.ExpiresAt = &expiresAt
			}
			p.CreatedAt = time.UnixMilli(createdAtMs).UTC()
			p.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
			projects = append(projects, p)
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("rows projects: %w", err)
		}
	}
	if targetSlug != "" {
		filtered := projects[:0]
		for _, project := range projects {
			if project.Slug == targetSlug {
				filtered = append(filtered, project)
			}
		}
		projects = filtered
	}
	if err := s.validateExportWorkBounds(ctx, projects); err != nil {
		return nil, err
	}

	// Export each project with todos and tags
	exportProjects := make([]ProjectExport, 0, len(projects))
	for _, p := range projects {
		// Get all todos for this project (all statuses)
		todos, err := s.exportAllTodosForProject(ctx, p.ID, mode)
		if err != nil {
			return nil, fmt.Errorf("export todos for project %d: %w", p.ID, err)
		}

		// Get workflow and sprints for export
		workflow, err := s.GetProjectWorkflow(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("export workflow for project %d: %w", p.ID, err)
		}
		sprints, err := s.ListSprints(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("export sprints for project %d: %w", p.ID, err)
		}
		priorities, err := s.GetProjectPriorities(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("export priorities for project %d: %w", p.ID, err)
		}
		if len(priorities) == 0 {
			return nil, fmt.Errorf("priority invariant: cannot export project %d without priority tiers", p.ID)
		}
		sprintIDToNumber := make(map[int64]int64)
		for _, sp := range sprints {
			sprintIDToNumber[sp.ID] = sp.Number
		}

		// Get all tags used in project (from tag counts - shows all tags, grouped by name)
		var viewerUserID *int64
		if userID, ok := UserIDFromContext(ctx); ok {
			viewerUserID = &userID
		}
		// Grouping is unconditional here, unlike the display projection: TagExport is
		// keyed by {name, color} and import recreates tags by name, so emitting one
		// entry per backing row would only produce duplicate names with conflicting colors.
		tagCounts, err := s.listTagCounts(ctx, p.ID, viewerUserID, nil, true)
		if err != nil {
			return nil, fmt.Errorf("export tags for project %d: %w", p.ID, err)
		}
		// Convert to export format
		todoExports := make([]TodoExport, 0, len(todos))
		for _, t := range todos {
			var doneAtMs *int64
			if t.DoneAt != nil {
				ms := t.DoneAt.UnixMilli()
				doneAtMs = &ms
			}
			var archivedAtMs *int64
			if t.ArchivedAt != nil {
				ms := t.ArchivedAt.UnixMilli()
				archivedAtMs = &ms
			}
			var dueAtMs *int64
			if t.DueAt != nil {
				ms := t.DueAt.UnixMilli()
				dueAtMs = &ms
			}
			var sprintNumber *int64
			if t.SprintID != nil {
				if num, ok := sprintIDToNumber[*t.SprintID]; ok {
					sprintNumber = &num
				}
			}
			todoExports = append(todoExports, TodoExport{
				CustomFields:       map[string]any(t.CustomFields),
				LocalID:            t.LocalID,
				Title:              t.Title,
				Body:               t.Body,
				Status:             strings.ToUpper(t.ColumnKey),
				Rank:               t.Rank,
				SprintNumber:       sprintNumber,
				EstimationPoints:   cloneInt64Ptr(t.EstimationPoints),
				AssigneeUserId:     cloneInt64Ptr(t.AssigneeUserID),
				CreatedByUserId:    cloneInt64Ptr(t.CreatedByUserID),
				Tags:               t.Tags,
				CreatedAt:          t.CreatedAt,
				UpdatedAt:          t.UpdatedAt,
				DoneAt:             doneAtMs,
				PriorityKey:        cloneStringPtr(t.PriorityKey),
				PriorityKeyPresent: true,
				ArchivedAt:         archivedAtMs,
				ArchivedAtPresent:  true,
				DueAt:              dueAtMs,
			})
		}

		if err := s.attachTodoDrawingsForExport(ctx, p.ID, todos, todoExports); err != nil {
			return nil, err
		}

		// The image list is derived from the exported bodies themselves, so it always matches
		// them (concurrent edits, or references an older binary wrote without link rows).
		assetExports, err := s.exportAssetsForProject(ctx, p.ID, todoExports)
		if err != nil {
			return nil, err
		}
		attachmentExports, err := s.exportAttachmentsForProject(ctx, p.ID)
		if err != nil {
			return nil, err
		}

		// Import uses normal CanonicalizeTag validation and todo create/update do too.
		// Refuse to emit a backup whose grouped tag labels cannot be re-imported into a
		// state the application can edit (e.g. a stored "wont-canonicalize!" row).
		tagExports := make([]TagExport, 0, len(tagCounts))
		for _, tc := range tagCounts {
			canonical := CanonicalizeTag(tc.Name)
			if canonical == "" {
				return nil, fmt.Errorf("%w: cannot export tag %q: name is not a valid canonical tag", ErrValidation, tc.Name)
			}
			tagExports = append(tagExports, TagExport{
				Name:  canonical,
				Color: tc.Color,
			})
		}
		sort.Slice(tagExports, func(i, j int) bool {
			return tagExports[i].Name < tagExports[j].Name
		})

		linkExports, err := s.exportLinksForProject(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("export links for project %d: %w", p.ID, err)
		}

		wallExport, err := s.exportWallForProject(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("export wall for project %d: %w", p.ID, err)
		}

		dominantColor := p.DominantColor
		if dominantColor == "" {
			dominantColor = "#888888"
		}

		// Workflow columns: export only when non-default
		var workflowColExports []WorkflowColumnExport
		if !workflowMatchesDefault(workflow) {
			for _, c := range workflow {
				workflowColExports = append(workflowColExports, WorkflowColumnExport{
					Key:      c.Key,
					Name:     c.Name,
					Color:    c.Color,
					Position: c.Position,
					IsDone:   c.IsDone,
				})
			}
		}

		// Sprints
		sprintExports := make([]SprintExport, 0, len(sprints))
		for _, sp := range sprints {
			var startedAtMs, closedAtMs *int64
			if sp.StartedAt != nil {
				ms := sp.StartedAt.UnixMilli()
				startedAtMs = &ms
			}
			if sp.ClosedAt != nil {
				ms := sp.ClosedAt.UnixMilli()
				closedAtMs = &ms
			}
			sprintExports = append(sprintExports, SprintExport{
				Number:         sp.Number,
				Name:           sp.Name,
				PlannedStartAt: sp.PlannedStartAt.UnixMilli(),
				PlannedEndAt:   sp.PlannedEndAt.UnixMilli(),
				State:          sp.State,
				StartedAt:      startedAtMs,
				ClosedAt:       closedAtMs,
			})
		}

		customFieldDefs, err := s.ListProjectCustomFields(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("export custom fields for project %d: %w", p.ID, err)
		}
		var customFieldExports []CustomFieldExport
		for _, f := range customFieldDefs {
			customFieldExports = append(customFieldExports, CustomFieldExport{Key: f.Key, Name: f.Name, Type: string(f.Type), Position: f.Position})
		}
		priorityExports := make([]PriorityTierExport, 0, len(priorities))
		if !priorityTiersMatchDefault(priorities) {
			for _, tier := range priorities {
				priorityExports = append(priorityExports, PriorityTierExport{
					Key: tier.Key, Name: tier.Name, Color: tier.Color, Position: tier.Position,
				})
			}
		}

		defaultSprintWeeks := p.DefaultSprintWeeks
		if defaultSprintWeeks != 1 && defaultSprintWeeks != 2 {
			defaultSprintWeeks = 2
		}

		sprintsEnabled := p.SprintsEnabled
		agendaSettings, err := s.GetProjectAgendaSettings(ctx, p.ID)
		if err != nil {
			return nil, fmt.Errorf("get agenda settings: %w", err)
		}
		agendaEnabled := agendaSettings.Enabled
		exportProjects = append(exportProjects, ProjectExport{
			Slug:                 p.Slug,
			Name:                 p.Name,
			EstimationMode:       EstimationModeModifiedFibonacci, // always canonical; never emit from DB to avoid case/typo drift
			Image:                p.Image,
			DominantColor:        dominantColor,
			DefaultSprintWeeks:   defaultSprintWeeks,
			SprintsEnabled:       &sprintsEnabled,
			AgendaEnabled:        &agendaEnabled,
			AgendaTimezone:       agendaSettings.Timezone,
			AgendaTitle:          agendaSettings.Title,
			AgendaColor:          agendaSettings.Color,
			ExpiresAt:            p.ExpiresAt,
			CreatedAt:            p.CreatedAt,
			UpdatedAt:            p.UpdatedAt,
			WorkflowColumns:      workflowColExports,
			PriorityTiers:        priorityExports,
			PriorityTiersPresent: true,
			Sprints:              sprintExports,
			Todos:                todoExports,
			Tags:                 tagExports,
			Links:                linkExports,
			Wall:                 wallExport,
			CustomFields:         customFieldExports,
			Assets:               assetExports,
			Attachments:          attachmentExports,
		})
	}

	// Get exportedBy (optional)
	var exportedBy *string
	if email, ok := UserEmailFromContext(ctx); ok {
		exportedBy = &email
	}

	scope := "full"
	if mode == ModeAnonymous || targetSlug != "" {
		scope = "project"
	}

	return &ExportData{
		Version:    version.ExportFormatVersion,
		ExportedAt: time.Now().UTC(),
		Mode:       mode.String(),
		Scope:      scope,
		ExportedBy: exportedBy,
		Projects:   exportProjects,
	}, nil
}

// validateExportWorkBounds rejects a logical backup before loading all story and drawing data.
// The raw-payload limit reserves headroom inside the archive's 64 MiB manifest ceiling for JSON
// structure and smaller entities. Projects beyond logical-backup capacity remain recoverable by
// the documented full-instance database/filesystem procedure.
func (s *Store) validateExportWorkBounds(ctx context.Context, projects []Project) error {
	if len(projects) > s.maxImportProjects {
		return fmt.Errorf("%w: export contains %d projects; logical backup limit is %d", ErrValidation, len(projects), s.maxImportProjects)
	}
	if len(projects) == 0 {
		return nil
	}
	args := make([]any, len(projects))
	marks := make([]string, len(projects))
	for i := range projects {
		args[i] = projects[i].ID
		marks[i] = "?"
	}
	in := strings.Join(marks, ",")
	var todoCount, todoBytes int64
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(LENGTH(title) + LENGTH(body)), 0) FROM todos WHERE project_id IN (`+in+`)`, args...).Scan(&todoCount, &todoBytes); err != nil {
		return fmt.Errorf("preflight export stories: %w", err)
	}
	if todoCount > int64(s.maxImportTodos) {
		return fmt.Errorf("%w: export contains %d stories; logical backup limit is %d", ErrValidation, todoCount, s.maxImportTodos)
	}
	const maxRawManifestPayload = int64(48 << 20)
	rawBytes := todoBytes
	for _, query := range []string{
		`SELECT COALESCE(SUM(LENGTH(data)), 0) FROM todo_drawings WHERE project_id IN (` + in + `)`,
		`SELECT COALESCE(SUM(LENGTH(data)), 0) FROM todo_notes_ink WHERE project_id IN (` + in + `)`,
		`SELECT COALESCE(SUM(LENGTH(notes)), 0) FROM project_walls WHERE project_id IN (` + in + `)`,
	} {
		var n int64
		if err := s.db.QueryRowContext(ctx, query, args...).Scan(&n); err != nil {
			return fmt.Errorf("preflight export payload: %w", err)
		}
		if n > maxRawManifestPayload-rawBytes {
			return fmt.Errorf("%w: project data exceeds logical backup manifest capacity; use full-instance disaster recovery", ErrValidation)
		}
		rawBytes += n
	}
	if rawBytes > maxRawManifestPayload {
		return fmt.Errorf("%w: project data exceeds logical backup manifest capacity; use full-instance disaster recovery", ErrValidation)
	}
	return nil
}

func applyAgendaFlagsExec(ctx context.Context, tx *sql.Tx, projectID int64, pExport ProjectExport) error {
	title := strings.TrimSpace(pExport.AgendaTitle)
	tz := strings.TrimSpace(pExport.AgendaTimezone)
	color := strings.TrimSpace(pExport.AgendaColor)
	if pExport.AgendaEnabled == nil && tz == "" && title == "" && color == "" {
		return nil
	}
	if tz != "" {
		if _, err := time.LoadLocation(tz); err != nil {
			return fmt.Errorf("%w: invalid agenda timezone", ErrValidation)
		}
	}
	if title != "" {
		if _, err := validateAgendaTitle(title); err != nil {
			return err
		}
	}
	if color != "" {
		if _, err := validateAgendaColor(color); err != nil {
			return err
		}
	}
	if pExport.AgendaEnabled != nil && tz != "" {
		_, err := tx.ExecContext(ctx, `UPDATE projects SET agenda_enabled = ?, agenda_timezone = ? WHERE id = ?`,
			boolToInt(*pExport.AgendaEnabled), tz, projectID)
		if err != nil {
			return fmt.Errorf("update agenda flags: %w", err)
		}
	} else if pExport.AgendaEnabled != nil {
		_, err := tx.ExecContext(ctx, `UPDATE projects SET agenda_enabled = ? WHERE id = ?`,
			boolToInt(*pExport.AgendaEnabled), projectID)
		if err != nil {
			return fmt.Errorf("update agenda enabled: %w", err)
		}
	} else if tz != "" {
		_, err := tx.ExecContext(ctx, `UPDATE projects SET agenda_timezone = ? WHERE id = ?`, tz, projectID)
		if err != nil {
			return fmt.Errorf("update agenda timezone: %w", err)
		}
	}
	if title != "" {
		_, err := tx.ExecContext(ctx, `UPDATE projects SET agenda_title = ? WHERE id = ?`, title, projectID)
		if err != nil {
			return fmt.Errorf("update agenda title: %w", err)
		}
	}
	if color != "" {
		normalized, err := validateAgendaColor(color)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE projects SET agenda_color = ? WHERE id = ?`, normalized, projectID)
		if err != nil {
			return fmt.Errorf("update agenda color: %w", err)
		}
	}
	return nil
}

// workflowMatchesDefault returns true if the project workflow matches the default columns.
func workflowMatchesDefault(workflow []WorkflowColumn) bool {
	defaults := defaultWorkflowColumns()
	if len(workflow) != len(defaults) {
		return false
	}
	for i, c := range workflow {
		d := defaults[i]
		if c.Key != d.Key || c.Name != d.Name || c.Color != d.Color || c.Position != d.Position || c.IsDone != d.IsDone {
			return false
		}
	}
	return true
}

func priorityTiersMatchDefault(tiers []PriorityTier) bool {
	defaults := defaultPriorityTiers()
	if len(tiers) != len(defaults) {
		return false
	}
	for i, tier := range tiers {
		want := defaults[i]
		if tier.Key != want.Key || tier.Name != want.Name || tier.Color != want.Color || tier.Position != want.Position {
			return false
		}
	}
	return true
}

func priorityTiersFromExport(exported []PriorityTierExport) []PriorityTier {
	if len(exported) == 0 {
		return defaultPriorityTiers()
	}
	sorted := append([]PriorityTierExport(nil), exported...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Position < sorted[j].Position })
	tiers := make([]PriorityTier, 0, len(sorted))
	for position, tier := range sorted {
		color := strings.TrimSpace(tier.Color)
		if color == "" {
			color = defaultPriorityColor
		}
		tiers = append(tiers, PriorityTier{
			Key: strings.ToLower(strings.TrimSpace(tier.Key)), Name: strings.TrimSpace(tier.Name),
			Color: color, Position: position,
		})
	}
	return tiers
}

func validPriorityKeys(tiers []PriorityTier) map[string]struct{} {
	keys := make(map[string]struct{}, len(tiers))
	for _, tier := range tiers {
		keys[tier.Key] = struct{}{}
	}
	return keys
}

func validatePriorityTierExports(projectName string, exported []PriorityTierExport) ([]PriorityTier, error) {
	if priorityTierCountReason(len(exported)) == ReasonPriorityTierLimitReached {
		return nil, importValidation(ReasonImportRecordInvalid,
			fmt.Sprintf("project %q may have at most %d priority tiers", projectName, maxPriorityTiers),
			map[string]any{"project": projectName, "rule": ReasonPriorityTierLimitReached, "max": maxPriorityTiers})
	}
	seen := make(map[string]struct{}, len(exported))
	for index, tier := range exported {
		key := strings.ToLower(strings.TrimSpace(tier.Key))
		reason := priorityTierDefinitionReason(key, tier.Name, tier.Color, true, true)
		if reason == ReasonInvalidPriorityKey {
			return nil, importValidation(ReasonImportRecordInvalid,
				fmt.Sprintf("project %q priority tier at index %d has invalid key %q", projectName, index, tier.Key),
				map[string]any{"project": projectName, "rule": ReasonInvalidPriorityKey, "index": index, "priority": tier.Key})
		}
		if _, exists := seen[key]; exists {
			return nil, importValidation(ReasonImportRecordInvalid,
				fmt.Sprintf("project %q priority tier key %q is duplicate", projectName, tier.Key),
				map[string]any{"project": projectName, "rule": "duplicate_priority_key", "priority": tier.Key})
		}
		seen[key] = struct{}{}
		if reason == ReasonInvalidPriorityTierName {
			return nil, importValidation(ReasonImportRecordInvalid,
				fmt.Sprintf("project %q priority tier %q has invalid name", projectName, tier.Key),
				map[string]any{"project": projectName, "rule": ReasonInvalidPriorityTierName, "priority": tier.Key})
		}
		if reason == ReasonInvalidPriorityTierColor {
			return nil, importValidation(ReasonImportRecordInvalid,
				fmt.Sprintf("project %q priority tier %q has invalid color %q", projectName, tier.Key, tier.Color),
				map[string]any{"project": projectName, "rule": ReasonInvalidPriorityTierColor, "priority": tier.Key, "color": tier.Color})
		}
	}
	return priorityTiersFromExport(exported), nil
}

func (s *Store) replaceProjectPriorityTiersFromExport(ctx context.Context, tx *sql.Tx, projectID int64, p ProjectExport) error {
	tiers := priorityTiersFromExport(p.PriorityTiers)
	if err := s.deleteProjectPrioritiesExec(ctx, tx, projectID); err != nil {
		return err
	}
	return s.insertPriorityTiersExec(ctx, tx, projectID, tiers)
}

func priorityKeyForInsert(t TodoExport) any {
	if !t.PriorityKeyPresent || t.PriorityKey == nil {
		return nil
	}
	return strings.ToLower(strings.TrimSpace(*t.PriorityKey))
}

func validatePriorityReplacementTx(ctx context.Context, tx *sql.Tx, projectID int64, p ProjectExport) error {
	if !p.PriorityTiersPresent {
		return nil
	}
	newKeys := validPriorityKeys(priorityTiersFromExport(p.PriorityTiers))
	byLocalID := make(map[int64]TodoExport, len(p.Todos))
	for _, todo := range p.Todos {
		byLocalID[todo.LocalID] = todo
	}
	rows, err := tx.QueryContext(ctx, `SELECT local_id, priority_key FROM todos WHERE project_id = ? AND priority_key IS NOT NULL`, projectID)
	if err != nil {
		return fmt.Errorf("validate priority replacement: %w", err)
	}
	defer rows.Close()
	stranded := make(map[string]struct{})
	for rows.Next() {
		var localID int64
		var current string
		if err := rows.Scan(&localID, &current); err != nil {
			return fmt.Errorf("scan priority replacement: %w", err)
		}
		effective := strings.ToLower(strings.TrimSpace(current))
		if imported, represented := byLocalID[localID]; represented && imported.PriorityKeyPresent {
			if imported.PriorityKey == nil {
				continue
			}
			effective = strings.ToLower(strings.TrimSpace(*imported.PriorityKey))
		}
		if _, ok := newKeys[effective]; !ok {
			stranded[effective] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("rows priority replacement: %w", err)
	}
	if len(stranded) > 0 {
		keys := make([]string, 0, len(stranded))
		for key := range stranded {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		return fmt.Errorf("%w: cannot replace priority tiers for project %q: existing todos would retain removed priorities: %s", ErrValidation, p.Slug, strings.Join(keys, ", "))
	}
	return nil
}

func assertProjectPriorityIntegrityTx(ctx context.Context, tx *sql.Tx, projectID int64) error {
	var localID int64
	var key string
	err := tx.QueryRowContext(ctx, `
SELECT t.local_id, t.priority_key
FROM todos t
LEFT JOIN project_priorities pp
  ON pp.project_id = t.project_id AND pp.key = t.priority_key
WHERE t.project_id = ? AND t.priority_key IS NOT NULL AND pp.id IS NULL
LIMIT 1`, projectID).Scan(&localID, &key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("check priority integrity: %w", err)
	}
	return fmt.Errorf("priority invariant: todo local_id %d references missing priority %q", localID, key)
}

// exportAllTodosForProject exports all todos for a project.
// Shows ALL tags on todos (no user filter - collaboration-friendly)
func (s *Store) exportAllTodosForProject(ctx context.Context, projectID int64, mode Mode) ([]Todo, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT
		  t.id, t.project_id, t.local_id, t.title, t.body, t.column_key, t.rank, t.estimation_points, t.assignee_user_id, t.created_by_user_id, t.sprint_id, t.priority_key, t.created_at, t.updated_at, t.done_at, t.archived_at, t.due_at,
		  COALESCE(GROUP_CONCAT(g.name, ','), '') AS tags_csv
		FROM todos t
		LEFT JOIN todo_tags tt ON tt.todo_id = t.id
		LEFT JOIN tags g ON g.id = tt.tag_id
		LEFT JOIN sprints s ON s.id = t.sprint_id
		WHERE t.project_id = ?
		GROUP BY t.id
		ORDER BY t.rank ASC, t.id ASC`, projectID)
	if err != nil {
		return nil, fmt.Errorf("list all todos: %w", err)
	}
	defer rows.Close()

	var out []Todo
	for rows.Next() {
		var t Todo
		var columnKey string
		var createdAtMs, updatedAtMs int64
		var localID sql.NullInt64
		var estimationPoints sql.NullInt64
		var assigneeUserID sql.NullInt64
		var createdByUserID sql.NullInt64
		var sprintID sql.NullInt64
		var priorityKey sql.NullString
		var doneAtMs sql.NullInt64
		var archivedAtMs sql.NullInt64
		var dueAtMs sql.NullInt64
		var tagsCSV string
		if err := rows.Scan(&t.ID, &t.ProjectID, &localID, &t.Title, &t.Body, &columnKey, &t.Rank, &estimationPoints, &assigneeUserID, &createdByUserID, &sprintID, &priorityKey, &createdAtMs, &updatedAtMs, &doneAtMs, &archivedAtMs, &dueAtMs, &tagsCSV); err != nil {
			return nil, fmt.Errorf("scan todo: %w", err)
		}
		if sprintID.Valid {
			v := sprintID.Int64
			t.SprintID = &v
		}
		if priorityKey.Valid {
			v := priorityKey.String
			t.PriorityKey = &v
		}
		if !localID.Valid {
			return nil, fmt.Errorf("%w: todos.local_id is NULL (migration incomplete)", ErrConflict)
		}
		t.LocalID = localID.Int64
		t.ColumnKey = columnKey
		if estimationPoints.Valid {
			v := estimationPoints.Int64
			t.EstimationPoints = &v
		}
		if assigneeUserID.Valid {
			v := assigneeUserID.Int64
			t.AssigneeUserID = &v
		}
		if createdByUserID.Valid {
			v := createdByUserID.Int64
			t.CreatedByUserID = &v
		}
		t.CreatedAt = time.UnixMilli(createdAtMs).UTC()
		t.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
		if doneAtMs.Valid {
			dt := time.UnixMilli(doneAtMs.Int64).UTC()
			t.DoneAt = &dt
		}
		if archivedAtMs.Valid {
			at := time.UnixMilli(archivedAtMs.Int64).UTC()
			t.ArchivedAt = &at
		}
		if dueAtMs.Valid {
			at := time.UnixMilli(dueAtMs.Int64).UTC()
			t.DueAt = &at
		}

		if tagsCSV != "" {
			// Remove duplicates and sort (GROUP_CONCAT with DISTINCT may still have duplicates if same name appears multiple times)
			tagSet := make(map[string]struct{})
			for _, tag := range strings.Split(tagsCSV, ",") {
				tagSet[tag] = struct{}{}
			}
			t.Tags = make([]string, 0, len(tagSet))
			for tag := range tagSet {
				t.Tags = append(t.Tags, tag)
			}
			sort.Strings(t.Tags)
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("rows todos: %w", err)
	}
	ids := make([]int64, len(out))
	for i := range out {
		ids[i] = out[i].ID
	}
	cfMap, err := listCustomFieldsForTodosQ(ctx, s.db, ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		out[i].CustomFields = cfMap[out[i].ID]
	}
	return out, nil
}

// exportWallForProject returns the sticky-note wall (Scrumbaby) for a project
// as an export payload, or nil if the project has no wall row or only an empty
// document. The nil case keeps legacy-looking JSON for projects that never used
// the wall feature.
func (s *Store) exportWallForProject(ctx context.Context, projectID int64) (*WallExport, error) {
	wall, err := s.GetWall(ctx, projectID)
	if err != nil {
		return nil, fmt.Errorf("get wall: %w", err)
	}
	live := LiveWallDrawings(wall.Drawings)
	if len(wall.Notes) == 0 && len(wall.Edges) == 0 && len(wall.Stories) == 0 && len(live) == 0 {
		return nil, nil
	}
	stories := make([]WallStoryPlacementExport, 0, len(wall.Stories))
	for _, placement := range wall.Stories {
		stories = append(stories, WallStoryPlacementExport{
			LocalID: placement.TodoLocalID,
			X:       placement.X,
			Y:       placement.Y,
			Version: placement.Version,
		})
	}
	return &WallExport{
		Notes:           wall.Notes,
		Edges:           wall.Edges,
		Stories:         stories,
		StoriesPresent:  true,
		Version:         wall.Version,
		Drawings:        nonEmptyStrokes(live),
		DrawingsPresent: len(live) > 0,
	}, nil
}

// exportLinksForProject returns all todo links for a project for backup export.
func (s *Store) exportLinksForProject(ctx context.Context, projectID int64) ([]LinkExport, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT from_local_id, to_local_id, link_type FROM todo_links WHERE project_id = ?
		ORDER BY from_local_id, to_local_id`, projectID)
	if err != nil {
		return nil, fmt.Errorf("list links: %w", err)
	}
	defer rows.Close()
	var out []LinkExport
	for rows.Next() {
		var l LinkExport
		if err := rows.Scan(&l.FromLocalID, &l.ToLocalID, &l.LinkType); err != nil {
			return nil, fmt.Errorf("scan link: %w", err)
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("rows links: %w", err)
	}
	return out, nil
}

// ImportProjects is the main import handler that routes to appropriate import mode
func (s *Store) ImportProjects(ctx context.Context, data *ExportData, mode Mode, importMode string) (*ImportResult, error) {
	return s.ImportProjectsWithTarget(ctx, data, mode, importMode, "")
}

// workflowColumnsFromExport converts export columns to WorkflowColumn, sorted by Position.
// Honors exported Position by sorting; array order in JSON may not match.
func workflowColumnsFromExport(cols []WorkflowColumnExport) []WorkflowColumn {
	sorted := make([]WorkflowColumnExport, len(cols))
	copy(sorted, cols)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Position < sorted[j].Position })

	out := make([]WorkflowColumn, 0, len(sorted))
	for i, c := range sorted {
		color := strings.TrimSpace(c.Color)
		if color == "" || !colorHexRe.MatchString(color) {
			color = "#64748b"
		}
		out = append(out, WorkflowColumn{
			Key:      strings.ToLower(strings.TrimSpace(c.Key)),
			Name:     strings.TrimSpace(c.Name),
			Color:    color,
			Position: i,
			IsDone:   c.IsDone,
			System:   false,
		})
	}
	return out
}

// validColumnKeysFromWorkflowExport builds the set of column keys from export columns.
// Assumes cols are already validated (at least 2 columns, unique keys). Used by orphan check and PreviewImport.
func validColumnKeysFromWorkflowExport(cols []WorkflowColumnExport) map[string]struct{} {
	out := make(map[string]struct{}, len(cols))
	for _, c := range cols {
		key := strings.ToLower(strings.TrimSpace(c.Key))
		if key != "" {
			out[key] = struct{}{}
		}
	}
	return out
}

// statusResolvesInWorkflow returns true if statusFromExport maps to a key in validColumnKeys.
// Used when WorkflowColumns are present: rejects non-resolvable status (validation error, not fallback).
func statusResolvesInWorkflow(statusFromExport string, validColumnKeys map[string]struct{}) bool {
	statusKey := strings.ToLower(strings.TrimSpace(statusFromExport))
	if statusKey == "" {
		return false
	}
	if _, ok := validColumnKeys[statusKey]; ok {
		return true
	}
	if s, ok := ParseStatus(statusFromExport); ok {
		mapped := StatusToColumnKey(s)
		_, ok := validColumnKeys[mapped]
		return ok
	}
	return false
}

// validateImportPreflight runs all validation before any import writes.
// Replace mode must not delete anything until this passes.
func importWorkCounts(data *ExportData) (projects, todos int) {
	if data == nil {
		return 0, 0
	}
	projects = len(data.Projects)
	for _, p := range data.Projects {
		todos += len(p.Todos)
	}
	return projects, todos
}

func (s *Store) rejectImportWorkLimit(data *ExportData) error {
	projects, todos := importWorkCounts(data)
	maxProjects := s.maxImportProjects
	maxTodos := s.maxImportTodos
	if maxProjects <= 0 {
		maxProjects = DefaultMaxImportProjects
	}
	if maxTodos <= 0 {
		maxTodos = DefaultMaxImportTodos
	}
	if projects > maxProjects {
		return importValidation(ReasonImportWorkLimitExceeded,
			fmt.Sprintf("import has %d projects; maximum is %d", projects, maxProjects),
			map[string]any{"rule": "max_projects", "max": maxProjects, "count": projects})
	}
	if todos > maxTodos {
		return importValidation(ReasonImportWorkLimitExceeded,
			fmt.Sprintf("import has %d stories; maximum is %d", todos, maxTodos),
			map[string]any{"rule": "max_todos", "max": maxTodos, "count": todos})
	}
	return nil
}

func (s *Store) validateImportPreflight(ctx context.Context, data *ExportData, mode Mode, importMode string) error {
	if importMode == "replace" {
		if err := validateProjectReplaceScope(data); err != nil {
			return err
		}
	}
	if data == nil || len(data.Projects) == 0 {
		return nil // Empty import is allowed
	}
	// Record-count ceilings are anonymous/expiring-board safety, not a durable-library cap.
	if mode == ModeAnonymous {
		if err := s.rejectImportWorkLimit(data); err != nil {
			return err
		}
	}

	linkTypesAllowed := map[string]bool{"relates_to": true, "blocks": true, "duplicates": true, "parent": true}
	slugSet := make(map[string]bool)

	for i, pExport := range data.Projects {
		// Required: project name
		if pExport.Name == "" {
			return importValidation(ReasonImportProjectMissingName,
				fmt.Sprintf("project at index %d missing name", i),
				map[string]any{"index": i})
		}
		// Slug: required for merge/copy when matching; must be unique within import (case-insensitive)
		if pExport.Slug != "" {
			slug := strings.ToLower(strings.TrimSpace(pExport.Slug))
			if slugSet[slug] {
				return importValidation(ReasonImportDuplicateSlug,
					fmt.Sprintf("duplicate slug %q in import file", pExport.Slug),
					map[string]any{"slug": pExport.Slug, "project": pExport.Name})
			}
			slugSet[slug] = true
		} else if importMode == "merge" {
			return importValidation(ReasonImportProjectMissingSlug,
				fmt.Sprintf("project %q missing slug (required for merge)", pExport.Name),
				map[string]any{"project": pExport.Name})
		}

		// Validate workflow columns when provided
		var validColumnKeys map[string]struct{}
		if len(pExport.WorkflowColumns) > 0 {
			if len(pExport.WorkflowColumns) < 2 {
				return importValidation(ReasonImportWorkflowMinColumns,
					fmt.Sprintf("project %q workflowColumns must have at least 2 columns", pExport.Name),
					map[string]any{"project": pExport.Name, "max": 2})
			}
			seenKeys := make(map[string]struct{})
			doneCount := 0
			for j, c := range pExport.WorkflowColumns {
				key := strings.TrimSpace(c.Key)
				if key == "" {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q workflow column at index %d has empty key", pExport.Name, j),
						map[string]any{"project": pExport.Name, "rule": "workflow_column_empty_key", "index": j})
				}
				keyLower := strings.ToLower(key)
				if !isValidColumnKey(key) {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q workflow column key %q is invalid", pExport.Name, key),
						map[string]any{"project": pExport.Name, "rule": "invalid_workflow_key", "column": key})
				}
				if _, ok := seenKeys[keyLower]; ok {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q workflow column key %q is duplicate", pExport.Name, key),
						map[string]any{"project": pExport.Name, "rule": "duplicate_workflow_column_key", "column": key})
				}
				seenKeys[keyLower] = struct{}{}
				if strings.TrimSpace(c.Name) == "" {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q workflow column %q has empty name", pExport.Name, key),
						map[string]any{"project": pExport.Name, "rule": "workflow_column_name_required", "column": key})
				}
				color := strings.TrimSpace(c.Color)
				if color != "" && !colorHexRe.MatchString(color) {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q workflow column %q has invalid color %q", pExport.Name, key, c.Color),
						map[string]any{"project": pExport.Name, "rule": "invalid_workflow_column_color", "column": key, "color": c.Color})
				}
				if c.IsDone {
					doneCount++
				}
			}
			if doneCount != 1 {
				return importValidation(ReasonImportWorkflowDoneColumnRequired,
					fmt.Sprintf("project %q workflow must have exactly one done column, got %d", pExport.Name, doneCount),
					map[string]any{"project": pExport.Name, "count": doneCount})
			}
			validColumnKeys = seenKeys
		}

		var priorityKeys map[string]struct{}
		if pExport.PriorityTiersPresent {
			tiers, err := validatePriorityTierExports(pExport.Name, pExport.PriorityTiers)
			if err != nil {
				return err
			}
			priorityKeys = validPriorityKeys(tiers)
		}

		// Validate sprints when provided
		var validSprintNumbers map[int64]struct{}
		if len(pExport.Sprints) > 0 {
			validSprintNumbers = make(map[int64]struct{})
			sprintNumbers := make(map[int64]struct{})
			sprintStates := map[string]bool{SprintStatePlanned: true, SprintStateActive: true, SprintStateClosed: true}
			for _, sp := range pExport.Sprints {
				if _, ok := sprintNumbers[sp.Number]; ok {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q has duplicate sprint number %d", pExport.Name, sp.Number),
						map[string]any{"project": pExport.Name, "rule": "duplicate_sprint_number", "sprint": sp.Number})
				}
				sprintNumbers[sp.Number] = struct{}{}
				validSprintNumbers[sp.Number] = struct{}{}
				if sp.PlannedEndAt < sp.PlannedStartAt {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q sprint %d has plannedEndAt before plannedStartAt", pExport.Name, sp.Number),
						map[string]any{"project": pExport.Name, "rule": "sprint_end_before_start", "sprint": sp.Number})
				}
				state := strings.TrimSpace(sp.State)
				if state != "" && !sprintStates[state] {
					return importValidation(ReasonImportRecordInvalid,
						fmt.Sprintf("project %q sprint %d has invalid state %q", pExport.Name, sp.Number, sp.State),
						map[string]any{"project": pExport.Name, "rule": "invalid_sprint_state", "sprint": sp.Number, "state": sp.State})
				}
			}
		}

		// Build todo localId set for link validation
		todoLocalIDs := make(map[int64]struct{})
		for _, t := range pExport.Todos {
			if t.LocalID == 0 {
				return importValidation(ReasonImportTodoMissingLocalID,
					fmt.Sprintf("todo in project %q missing localId", pExport.Name),
					map[string]any{"project": pExport.Name})
			}
			if t.Title == "" {
				return importValidation(ReasonImportTodoMissingTitle,
					fmt.Sprintf("todo localId %d in project %q missing title", t.LocalID, pExport.Name),
					map[string]any{"project": pExport.Name, "localId": t.LocalID})
			}
			if err := validateEstimationPoints(t.EstimationPoints); err != nil {
				return importValidation(ReasonImportTodoInvalidEstimation,
					fmt.Sprintf("todo %q: %v", t.Title, err),
					map[string]any{"project": pExport.Name, "todo": t.Title, "localId": t.LocalID})
			}
			if validColumnKeys != nil {
				if !statusResolvesInWorkflow(t.Status, validColumnKeys) {
					return importValidation(ReasonImportTodoUnknownColumn,
						fmt.Sprintf("todo %q in project %q: unknown workflow column %q (not in backup workflowColumns)", t.Title, pExport.Name, t.Status),
						map[string]any{"project": pExport.Name, "todo": t.Title, "localId": t.LocalID, "column": t.Status})
				}
			}
			if pExport.PriorityTiersPresent && t.PriorityKeyPresent && t.PriorityKey != nil {
				key := strings.ToLower(strings.TrimSpace(*t.PriorityKey))
				if _, ok := priorityKeys[key]; !ok {
					return importValidation(ReasonImportTodoUnknownPriority,
						fmt.Sprintf("todo %q in project %q has unknown priority key %q", t.Title, pExport.Name, *t.PriorityKey),
						map[string]any{"project": pExport.Name, "todo": t.Title, "localId": t.LocalID, "priority": *t.PriorityKey})
				}
			}
			if t.SprintNumber != nil {
				if validSprintNumbers == nil {
					return importValidation(ReasonImportTodoUnknownSprint,
						fmt.Sprintf("todo %q in project %q: SprintNumber %d but project has no sprints in backup", t.Title, pExport.Name, *t.SprintNumber),
						map[string]any{"project": pExport.Name, "todo": t.Title, "localId": t.LocalID, "sprint": *t.SprintNumber})
				}
				if _, ok := validSprintNumbers[*t.SprintNumber]; !ok {
					return importValidation(ReasonImportTodoUnknownSprint,
						fmt.Sprintf("todo %q in project %q: SprintNumber %d does not match any sprint in backup", t.Title, pExport.Name, *t.SprintNumber),
						map[string]any{"project": pExport.Name, "todo": t.Title, "localId": t.LocalID, "sprint": *t.SprintNumber})
				}
			}
			todoLocalIDs[t.LocalID] = struct{}{}
		}

		// Validate links reference existing todos
		for _, l := range pExport.Links {
			if l.FromLocalID == l.ToLocalID {
				return importValidation(ReasonImportInvalidLink,
					fmt.Sprintf("invalid link in project %q: self-link %d->%d", pExport.Name, l.FromLocalID, l.ToLocalID),
					map[string]any{"project": pExport.Name, "rule": "self_link", "fromLocalId": l.FromLocalID, "toLocalId": l.ToLocalID})
			}
			if _, ok := todoLocalIDs[l.FromLocalID]; !ok {
				return importValidation(ReasonImportInvalidLink,
					fmt.Sprintf("invalid link in project %q: fromLocalId %d does not match any todo", pExport.Name, l.FromLocalID),
					map[string]any{"project": pExport.Name, "rule": "unknown_from_local_id", "fromLocalId": l.FromLocalID, "toLocalId": l.ToLocalID})
			}
			if _, ok := todoLocalIDs[l.ToLocalID]; !ok {
				return importValidation(ReasonImportInvalidLink,
					fmt.Sprintf("invalid link in project %q: toLocalId %d does not match any todo", pExport.Name, l.ToLocalID),
					map[string]any{"project": pExport.Name, "rule": "unknown_to_local_id", "fromLocalId": l.FromLocalID, "toLocalId": l.ToLocalID})
			}
			lt := l.LinkType
			if lt == "" {
				lt = "relates_to"
			}
			if !linkTypesAllowed[lt] {
				return importValidation(ReasonImportInvalidLink,
					fmt.Sprintf("invalid link type %q in project %q (link %d->%d)", l.LinkType, pExport.Name, l.FromLocalID, l.ToLocalID),
					map[string]any{"project": pExport.Name, "rule": "invalid_link_type", "linkType": l.LinkType, "fromLocalId": l.FromLocalID, "toLocalId": l.ToLocalID})
			}
		}

		// Validate tag names (basic)
		for _, tag := range pExport.Tags {
			if tag.Name == "" {
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("project %q has tag with empty name", pExport.Name),
					map[string]any{"project": pExport.Name, "rule": "empty_tag_name"})
			}
		}
	}

	// Orphan check: merge mode must not replace workflow if existing todos would reference removed columns
	// Skip for anonymous mode (no durable projects to merge into).
	if importMode == "merge" && mode != ModeAnonymous && len(data.Projects) > 0 {
		whereClause, args, err := s.getExportableProjectsSelector(ctx, mode)
		if err != nil {
			return redactImportInternal(err)
		}
		for _, pExport := range data.Projects {
			if pExport.Slug == "" || len(pExport.WorkflowColumns) < 2 {
				continue
			}
			var projectID int64
			if err := s.db.QueryRowContext(ctx, fmt.Sprintf(`SELECT id FROM projects WHERE slug = ? AND (%s)`, whereClause), append([]any{pExport.Slug}, args...)...).Scan(&projectID); err == sql.ErrNoRows {
				continue // new project, no orphan risk
			} else if err != nil {
				return redactImportInternal(err)
			}
			backupLocalIDs := make(map[int64]struct{})
			for _, t := range pExport.Todos {
				backupLocalIDs[t.LocalID] = struct{}{}
			}
			newKeys := validColumnKeysFromWorkflowExport(pExport.WorkflowColumns)
			rows, err := s.db.QueryContext(ctx, `SELECT local_id, column_key FROM todos WHERE project_id = ?`, projectID)
			if err != nil {
				return redactImportInternal(err)
			}
			var stranded []string
			strandedSeen := make(map[string]struct{})
			for rows.Next() {
				var localID int64
				var columnKey string
				if err := rows.Scan(&localID, &columnKey); err != nil {
					rows.Close()
					return redactImportInternal(err)
				}
				if _, inBackup := backupLocalIDs[localID]; inBackup {
					continue
				}
				keyLower := strings.ToLower(strings.TrimSpace(columnKey))
				if keyLower == "" {
					continue
				}
				if _, ok := newKeys[keyLower]; ok {
					continue
				}
				if _, seen := strandedSeen[keyLower]; !seen {
					strandedSeen[keyLower] = struct{}{}
					stranded = append(stranded, keyLower)
				}
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return redactImportInternal(err)
			}
			if len(stranded) > 0 {
				sort.Strings(stranded)
				return importValidation(ReasonImportRecordInvalid,
					fmt.Sprintf("cannot replace workflow for project %q: existing todos reference removed columns: %s", pExport.Slug, strings.Join(stranded, ", ")),
					map[string]any{"project": pExport.Name, "slug": pExport.Slug, "rule": "workflow_orphan_columns", "columns": strings.Join(stranded, ", ")})
			}
		}
	}

	// Auth: for replace/merge in full mode, verify maintainer on all existing target projects
	if mode == ModeFull && (importMode == "replace" || importMode == "merge") {
		userID, hasUser := UserIDFromContext(ctx)
		for _, p := range data.Projects {
			if p.Slug == "" {
				continue
			}
			var projectID int64
			var expiresAt sql.NullInt64
			if err := s.db.QueryRowContext(ctx, `SELECT id, expires_at FROM projects WHERE slug = ? AND import_batch_id IS NULL`, p.Slug).Scan(&projectID, &expiresAt); err == sql.ErrNoRows {
				continue
			} else if err != nil {
				return redactImportInternal(err)
			}
			if !expiresAt.Valid {
				if !hasUser {
					return fmt.Errorf("%w: cannot import into project %q: authentication required", ErrUnauthorized, p.Slug)
				}
				ok, err := s.userHasProjectRole(ctx, projectID, userID, RoleMaintainer)
				if err != nil {
					return redactImportInternal(err)
				}
				if !ok {
					return fmt.Errorf("%w: cannot import into project %q: maintainer role required", ErrUnauthorized, p.Slug)
				}
			}
		}
	}

	// Runs after the role checks so a rejected caller learns nothing about stored definitions.
	return s.validateImportCustomFieldsPreflight(ctx, data, mode, importMode)
}

// validateImportCustomFieldsPreflight applies the import's custom field rules without writing.
// Only Merge into an existing project combines the backup with stored definitions; Replace,
// Create Copy and anonymous Merge (which creates copies) always import into a new project.
func (s *Store) validateImportCustomFieldsPreflight(ctx context.Context, data *ExportData, mode Mode, importMode string) error {
	matchExisting := importMode == "merge" && mode != ModeAnonymous
	var whereClause string
	var args []any
	if matchExisting {
		var err error
		if whereClause, args, err = s.getExportableProjectsSelector(ctx, mode); err != nil {
			return redactImportInternal(err)
		}
	}
	for _, p := range data.Projects {
		if !projectExportUsesCustomFields(p) {
			continue
		}
		var existing []CustomField
		if matchExisting && p.Slug != "" {
			var projectID int64
			err := s.db.QueryRowContext(ctx, fmt.Sprintf(`SELECT id FROM projects WHERE slug = ? AND (%s)`, whereClause), append([]any{p.Slug}, args...)...).Scan(&projectID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return redactImportInternal(err)
			}
			if err == nil {
				if existing, err = listCustomFieldsQ(ctx, s.db, projectID); err != nil {
					return redactImportInternal(err)
				}
			}
		}
		if err := validateImportCustomFields(p, existing); err != nil {
			return err
		}
	}
	return nil
}

// ImportProjectsWithTarget imports with an optional target slug for merging into existing board
func (s *Store) ImportProjectsWithTarget(ctx context.Context, data *ExportData, mode Mode, importMode string, targetSlug string) (*ImportResult, error) {
	return s.importProjects(ctx, data, mode, importMode, targetSlug, nil)
}

// importProjects is the shared import entry. plan is nil for JSON imports (today's code paths)
// and non-nil for .sbz archive imports, whose images are already written to disk.
func (s *Store) importProjects(ctx context.Context, data *ExportData, mode Mode, importMode string, targetSlug string, plan *ImportAssetPlan) (*ImportResult, error) {
	if err := requireBoardCreation(ctx, s.db); err != nil {
		return nil, err
	}

	// Validate JSON structure and version
	if err := validateBackupData(data, plan != nil); err != nil {
		return nil, err
	}

	// Validate scope compatibility
	if data.Scope == "full" && mode == ModeAnonymous {
		return nil, fmt.Errorf("%w: cannot import full scope into anonymous mode", ErrValidation)
	}

	// Reject Replace All in anonymous mode
	if importMode == "replace" && mode == ModeAnonymous {
		return nil, fmt.Errorf("%w: Replace All is forbidden in anonymous mode", ErrValidation)
	}

	// If targetSlug is provided in anonymous mode, import into that board
	if targetSlug != "" && mode == ModeAnonymous && plan == nil {
		log.Printf("ImportProjectsWithTarget: Importing into target board %s", targetSlug)
		return s.importIntoBoard(ctx, data, mode, targetSlug)
	}

	// Preflight validation: must pass before any destructive action (replace delete, merge/replace writes)
	if err := s.validateImportPreflight(ctx, data, mode, importMode); err != nil {
		return nil, err
	}

	// Route to appropriate import handler
	var (
		result *ImportResult
		err    error
	)
	switch importMode {
	case "replace":
		result, err = s.importReplaceAll(ctx, data, mode, plan)
	case "merge":
		result, err = s.importMergeUpdate(ctx, data, mode, plan)
	case "copy":
		result, err = s.importCreateCopy(ctx, data, mode, plan)
	default:
		return nil, fmt.Errorf("%w: invalid import mode %q", ErrValidation, importMode)
	}
	return result, err
}

// importIntoBoard imports todos and tags into an existing board (anonymous mode only).
// Wall (Scrumbaby) payloads are intentionally skipped here: the target is an
// anonymous temporary board (enforced below via ExpiresAt != nil), and the wall
// feature is durable-project only. Folding multiple source walls into one
// target wall has no unambiguous merge policy either, so we leave the field
// alone rather than guess.
func (s *Store) importIntoBoard(ctx context.Context, data *ExportData, mode Mode, targetSlug string) (*ImportResult, error) {
	result := &ImportResult{Warnings: []string{}}

	// Get target project by slug
	targetProject, err := s.GetProjectBySlug(ctx, targetSlug)
	if err != nil {
		return nil, fmt.Errorf("get target project: %w", err)
	}

	if err := s.rejectImportWorkLimit(data); err != nil {
		return nil, err
	}

	// Verify it's an anonymous board
	if targetProject.ExpiresAt == nil {
		return nil, fmt.Errorf("%w: target board is not an anonymous board", ErrValidation)
	}
	if err := rejectIfExpiredTemporaryProject(targetProject); err != nil {
		return nil, err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback()
	if err := serializeProjectWriteTx(ctx, tx, targetProject.ID); err != nil {
		return nil, err
	}

	if err := requireBoardCreation(ctx, tx); err != nil {
		return nil, err
	}

	// Import all todos from all projects in the export into the target board
	for _, pExport := range data.Projects {
		imported := newImportedTodos(len(pExport.Todos))
		for i, tExport := range pExport.Todos {
			// Create todo with new local_id (find max and increment)
			var maxLocalID sql.NullInt64
			if err := tx.QueryRowContext(ctx, `SELECT MAX(local_id) FROM todos WHERE project_id = ?`, targetProject.ID).Scan(&maxLocalID); err != nil {
				return nil, fmt.Errorf("get max local_id: %w", err)
			}
			newLocalID := int64(1)
			if maxLocalID.Valid {
				newLocalID = maxLocalID.Int64 + 1
			}

			columnKey, warned := resolveImportColumnKey(ctx, tx, targetProject.ID, tExport.Status)
			if warned {
				result.Warnings = append(result.Warnings, fmt.Sprintf("Unknown status %q for todo %q, defaulting to backlog", tExport.Status, tExport.Title))
			}
			if err := validateEstimationPoints(tExport.EstimationPoints); err != nil {
				return nil, err
			}
			status := StatusBacklog
			if parsed, ok := ParseStatus(tExport.Status); ok {
				status = parsed
			}

			createdAtMs := tExport.CreatedAt.UnixMilli()
			updatedAtMs := tExport.UpdatedAt.UnixMilli()
			var estimationPoints any
			if tExport.EstimationPoints != nil {
				estimationPoints = *tExport.EstimationPoints
			}
			assigneeVal := resolveImportAssignee(ctx, tx, targetProject.ID, tExport.AssigneeUserId)
			var assigneeForSQL any
			if assigneeVal != nil {
				assigneeForSQL = *assigneeVal
			}
			createdByVal := resolveImportCreatedBy(ctx, tx, tExport.CreatedByUserId)
			var createdByForSQL any
			if createdByVal != nil {
				createdByForSQL = *createdByVal
			}
			priorityForSQL := priorityKeyForInsert(tExport)
			if key, ok := priorityForSQL.(string); ok {
				if _, err := validateProjectPriorityKeyTx(ctx, tx, targetProject.ID, key); err != nil {
					return nil, err
				}
			}

			doneAtForInsert := resolveImportDoneAt(tExport.DoneAt, status, updatedAtMs)
			var archivedAtForInsert any
			if tExport.ArchivedAtPresent && tExport.ArchivedAt != nil {
				archivedAtForInsert = *tExport.ArchivedAt
			}
			res, err := tx.ExecContext(ctx, `
				INSERT INTO todos(project_id, local_id, title, body, column_key, rank, estimation_points, assignee_user_id, created_by_user_id, priority_key, created_at, updated_at, done_at, archived_at, due_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				targetProject.ID, newLocalID, tExport.Title, tExport.Body, columnKey, tExport.Rank, estimationPoints, assigneeForSQL, createdByForSQL, priorityForSQL, createdAtMs, updatedAtMs, doneAtForInsert, archivedAtForInsert, importDueAtForInsert(tExport))
			if err != nil {
				return nil, fmt.Errorf("insert todo: %w", err)
			}

			todoID, err := res.LastInsertId()
			if err != nil {
				return nil, fmt.Errorf("get todo id: %w", err)
			}
			imported.record(i, tExport.LocalID, newLocalID, todoID, true)
			if err := syncTodoAssetsTx(ctx, tx, targetProject.ID, todoID, tExport.Body, time.Now().UTC().UnixMilli()); err != nil {
				return nil, err
			}

			// Import tags for this todo
			if err := s.importTodoTags(ctx, tx, targetProject.ID, todoID, tExport.Tags, mode); err != nil {
				return nil, fmt.Errorf("import todo tags: %w", err)
			}

			result.Created++
		}

		// Import tag color preferences
		for _, tagExport := range pExport.Tags {
			if err := s.importTag(ctx, tx, targetProject.ID, tagExport.Name, tagExport.Color, mode); err != nil {
				return nil, fmt.Errorf("import tag: %w", err)
			}
		}

		if err := bulkInsertLinks(ctx, tx, targetProject.ID, pExport.Links, imported, false); err != nil {
			return nil, fmt.Errorf("import links: %w", err)
		}
		if err := importCustomFieldsTx(ctx, tx, targetProject.ID, pExport, imported); err != nil {
			return nil, fmt.Errorf("import custom fields: %w", err)
		}
	}

	// Update last_activity_at
	if _, err := tx.ExecContext(ctx, `UPDATE projects SET last_activity_at = ? WHERE id = ?`, time.Now().UTC().UnixMilli(), targetProject.ID); err != nil {
		return nil, fmt.Errorf("update last_activity_at: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit: %w", err)
	}

	result.Imported = len(data.Projects)
	log.Printf("importIntoBoard: Imported %d todos into board %s", result.Created, targetSlug)
	return result, nil
}

// importReplaceAll implements Replace All mode (nuke & restore) using staging approach
func (s *Store) importReplaceAll(ctx context.Context, data *ExportData, mode Mode, plan *ImportAssetPlan) (*ImportResult, error) {
	if err := validateProjectReplaceScope(data); err != nil {
		return nil, err
	}
	result := &ImportResult{Warnings: []string{}}
	if plan != nil {
		whereClause, args, err := s.getExportableProjectsSelector(ctx, mode)
		if err != nil {
			return nil, err
		}
		whereClause, args, err = narrowReplaceSelector(data, whereClause, args)
		if err != nil {
			return nil, err
		}
		query := fmt.Sprintf(`SELECT
COALESCE((SELECT SUM(pa.size_bytes) FROM project_assets pa JOIN projects ON projects.id = pa.project_id WHERE (%s) AND projects.import_batch_id IS NULL), 0) +
COALESCE((SELECT SUM(at.size_bytes) FROM project_attachments at JOIN projects ON projects.id = at.project_id WHERE (%s) AND projects.import_batch_id IS NULL), 0)`, whereClause, whereClause)
		bothArgs := append(append([]any{}, args...), args...)
		if err := s.db.QueryRowContext(ctx, query, bothArgs...).Scan(&plan.InstanceReplacementCredit); err != nil {
			return nil, fmt.Errorf("calculate replacement storage credit: %w", err)
		}
		countQuery := fmt.Sprintf(`SELECT COUNT(*) FROM project_attachments
WHERE project_id IN (SELECT id FROM projects WHERE (%s) AND import_batch_id IS NULL)`, whereClause)
		if err := s.db.QueryRowContext(ctx, countQuery, args...).Scan(&plan.InstanceReplacementAttachmentCredit); err != nil {
			return nil, fmt.Errorf("calculate replacement attachment-count credit: %w", err)
		}
	}

	// Early validation: check for duplicate slugs (skip empty slugs - they'll be generated)
	// Name is required, slug is optional
	slugSet := make(map[string]bool)
	for i, pExport := range data.Projects {
		// Name is required
		if pExport.Name == "" {
			return nil, fmt.Errorf("%w: project at index %d missing name", ErrValidation, i)
		}

		// Slug is optional, but if provided, must be unique within import file (case-insensitive)
		if pExport.Slug != "" {
			slug := strings.ToLower(strings.TrimSpace(pExport.Slug))
			if slugSet[slug] {
				return nil, fmt.Errorf("%w: duplicate slug %q in import file", ErrValidation, pExport.Slug)
			}
			slugSet[slug] = true
		}
	}

	// Generate unique batch ID
	batchID := generateUUID()
	cleanupNeeded := true

	// Acquire dedicated connection
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("acquire connection: %w", err)
	}
	defer conn.Close()

	// Defer cleanup: single point of failure handling
	defer func() {
		if cleanupNeeded && !replaceSkipStagingCleanupHook {
			// Best-effort cleanup: log but don't fail
			if _, err := conn.ExecContext(ctx, "DELETE FROM projects WHERE import_batch_id = ?", batchID); err != nil {
				log.Printf("warning: failed to cleanup staging projects: %v", err)
			}
		}
	}()

	// Configure SQLite
	if err := configureSQLiteForImport(ctx, conn); err != nil {
		return nil, fmt.Errorf("configure SQLite: %w", err)
	}
	defer func() {
		if err := restoreSQLiteDefaults(ctx, conn); err != nil {
			log.Printf("warning: failed to restore SQLite defaults: %v", err)
		}
	}()

	// Phase A: Import into staging (per-project transactions)
	for pi, pExport := range data.Projects {
		// Validate: Name is required, slug is optional (will be generated if missing)
		if pExport.Name == "" {
			return nil, fmt.Errorf("%w: project missing name", ErrValidation)
		}
		// Note: pExport.Slug can be empty - will be generated in insertProjectWithBatchID

		tx, err := conn.BeginTx(ctx, &sql.TxOptions{})
		if err != nil {
			return nil, fmt.Errorf("begin transaction: %w", err)
		}

		if err := requireBoardCreation(ctx, tx); err != nil {
			_ = tx.Rollback()
			return nil, err
		}

		// Insert project with import_batch_id
		projectID, err := insertProjectWithBatchID(ctx, tx, pExport, mode, batchID)
		if err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("insert project %q: %w", pExport.Name, err)
		}
		if err := applyAgendaFlagsExec(ctx, tx, projectID, pExport); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import agenda flags for project %q: %w", pExport.Name, err)
		}

		// Workflow columns: custom from export or default
		if len(pExport.WorkflowColumns) >= 2 {
			if err := s.deleteProjectWorkflowColumnsExec(ctx, tx, projectID); err != nil {
				tx.Rollback()
				return nil, fmt.Errorf("clear workflow columns for project %q: %w", pExport.Name, err)
			}
			cols := workflowColumnsFromExport(pExport.WorkflowColumns)
			if err := s.insertWorkflowColumnsExec(ctx, tx, projectID, cols); err != nil {
				tx.Rollback()
				return nil, fmt.Errorf("import workflow columns for project %q: %w", pExport.Name, err)
			}
		} else {
			if err := s.ensureDefaultWorkflowColumnsExec(ctx, tx, tx, projectID); err != nil {
				tx.Rollback()
				return nil, fmt.Errorf("ensure workflow columns for project %q: %w", pExport.Name, err)
			}
		}
		if err := s.replaceProjectPriorityTiersFromExport(ctx, tx, projectID, pExport); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import priority tiers for project %q: %w", pExport.Name, err)
		}

		sprintIDByNumber, err := insertSprintsForImport(ctx, tx, projectID, pExport.Sprints)
		if err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import sprints for project %q: %w", pExport.Name, err)
		}

		// Archive images: rows for the staging project, then remapped note bodies.
		todos, err := s.applyImportAssetsTx(ctx, tx, plan, pi, projectID, pExport, time.Now().UTC().UnixMilli())
		if err != nil {
			tx.Rollback()
			return nil, err
		}
		todos, err = s.applyImportAttachmentsTx(ctx, tx, plan, pi, projectID, pExport, todos)
		if err != nil {
			tx.Rollback()
			return nil, err
		}
		todos, drawingRows, err := planImportDrawingsTx(ctx, tx, projectID, todos)
		if err != nil {
			tx.Rollback()
			return nil, err
		}

		// Bulk insert todos (strict mode for Replace)
		imported, err := bulkInsertTodos(ctx, tx, projectID, todos, true, &result.Warnings, sprintIDByNumber)
		if err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import todos for project %q: %w", pExport.Name, err)
		}
		if err := writeImportedDrawingsTx(ctx, tx, projectID, imported, drawingRows); err != nil {
			tx.Rollback()
			return nil, err
		}

		// Bulk upsert tags (mode parameter kept for backward compatibility but not used)
		tagIDMap, err := bulkUpsertTags(ctx, tx, projectID, pExport.Tags, mode)
		if err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import tags for project %q: %w", pExport.Name, err)
		}

		// Bulk link todos to tags
		todoTagMap := buildTodoTagMap(pExport.Todos, imported)
		if err := bulkLinkTodoTags(ctx, tx, todoTagMap, tagIDMap); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("link tags for project %q: %w", pExport.Name, err)
		}

		if err := bulkInsertLinks(ctx, tx, projectID, pExport.Links, imported, false); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import links for project %q: %w", pExport.Name, err)
		}
		if err := importCustomFieldsTx(ctx, tx, projectID, pExport, imported); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import custom fields for project %q: %w", pExport.Name, err)
		}

		// Replace mode: a missing wall field in the backup produces no wall row,
		// which matches the "nuke & restore" semantics (old rows were deleted by
		// the project-level swap; ON DELETE CASCADE clears the wall with them).
		if err := upsertWallForImportTx(ctx, tx, projectID, pExport.Wall, &result.Warnings, imported.storyResolver(ctx, tx, projectID, false)); err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("import wall for project %q: %w", pExport.Name, err)
		}

		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("commit project %q: %w", pExport.Name, err)
		}

		result.Created++
	}

	// Pre-promotion validation: verify staging slugs are unique (case-insensitive)
	// This prevents promotion failure when import_batch_id is set to NULL
	var duplicateSlug string
	err = conn.QueryRowContext(ctx, `
		SELECT slug FROM projects
		WHERE import_batch_id = ?
		GROUP BY LOWER(slug)
		HAVING COUNT(*) > 1
		LIMIT 1
	`, batchID).Scan(&duplicateSlug)
	if err == nil {
		// Found duplicate slug in staging
		return nil, fmt.Errorf("%w: duplicate slug %q in staging (promotion would fail)", ErrValidation, duplicateSlug)
	}
	if err != sql.ErrNoRows {
		return nil, fmt.Errorf("check staging slug uniqueness: %w", err)
	}

	// Phase B: Atomic swap (single short transaction)
	if replaceBeforeSwapHook != nil {
		if err := replaceBeforeSwapHook(conn); err != nil {
			return nil, err
		}
	}
	txSwap, err := conn.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return nil, fmt.Errorf("begin swap transaction: %w", err)
	}

	defer txSwap.Rollback()
	if err := requireBoardCreation(ctx, txSwap); err != nil {
		return nil, err
	}

	// Delete old export-scope projects (CRITICAL: exclude staging)
	whereClause, args, err := s.getExportableProjectsSelectorTx(ctx, txSwap, mode)
	if err != nil {
		txSwap.Rollback()
		return nil, err
	}
	whereClause, args, err = narrowReplaceSelector(data, whereClause, args)
	if err != nil {
		txSwap.Rollback()
		return nil, err
	}
	if plan != nil {
		if err := s.checkReplaceFinalCapacityTx(ctx, txSwap, whereClause, args); err != nil {
			txSwap.Rollback()
			return nil, err
		}
	}

	deleteQuery := fmt.Sprintf(
		"DELETE FROM projects WHERE (%s) AND import_batch_id IS NULL",
		whereClause)

	// Capture the replaced projects' image files inside the swap; they are reported only after
	// the swap commits, so a failed swap never removes a file. (JSON replaces leave them to the
	// orphan sweep.)
	var removedAssets []AssetFileRef
	var removedAttachments []AttachmentFileRef
	if plan != nil {
		rows, err := txSwap.QueryContext(ctx, fmt.Sprintf("SELECT id FROM projects WHERE (%s) AND import_batch_id IS NULL", whereClause), args...)
		if err != nil {
			txSwap.Rollback()
			return nil, fmt.Errorf("list replaced projects: %w", err)
		}
		idSet := map[int64]struct{}{}
		if err := collectIDs(rows, idSet); err != nil {
			txSwap.Rollback()
			return nil, fmt.Errorf("list replaced projects: %w", err)
		}
		ids := make([]int64, 0, len(idSet))
		for id := range idSet {
			ids = append(ids, id)
		}
		removedAssets, err = listProjectAssetUUIDsTx(ctx, txSwap, ids)
		if err != nil {
			txSwap.Rollback()
			return nil, err
		}
		removedAttachments, err = listProjectAttachmentUUIDsTx(ctx, txSwap, ids)
		if err != nil {
			txSwap.Rollback()
			return nil, err
		}
	}

	_, err = txSwap.ExecContext(ctx, deleteQuery, args...)
	if err != nil {
		txSwap.Rollback()
		return nil, fmt.Errorf("delete old projects: %w", err)
	}

	// Capture exactly the durable rows in this staging batch before promotion removes the marker.
	rows, err := txSwap.QueryContext(ctx, `
SELECT id FROM projects
WHERE import_batch_id = ? AND expires_at IS NULL
ORDER BY id`, batchID)
	if err != nil {
		txSwap.Rollback()
		return nil, fmt.Errorf("list staged projects for auto-join: %w", err)
	}
	var promotedIDs []int64
	for rows.Next() {
		var projectID int64
		if err := rows.Scan(&projectID); err != nil {
			_ = rows.Close()
			txSwap.Rollback()
			return nil, fmt.Errorf("scan staged project for auto-join: %w", err)
		}
		promotedIDs = append(promotedIDs, projectID)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		txSwap.Rollback()
		return nil, fmt.Errorf("iterate staged projects for auto-join: %w", err)
	}
	if err := rows.Close(); err != nil {
		txSwap.Rollback()
		return nil, fmt.Errorf("close staged projects for auto-join: %w", err)
	}

	// Promote staging to production.
	_, err = txSwap.ExecContext(ctx,
		"UPDATE projects SET import_batch_id = NULL WHERE import_batch_id = ?", batchID)
	if err != nil {
		txSwap.Rollback()
		return nil, fmt.Errorf("promote staging: %w", err)
	}
	// Auto-join is deliberately applied only after these staged rows have been promoted, and in
	// the same final swap transaction. Failed or abandoned staging batches never receive grants.
	var promotionActor *int64
	if actorID, ok := UserIDFromContext(ctx); ok {
		promotionActor = &actorID
	}
	for _, projectID := range promotedIDs {
		if err := autoJoinServiceAccountsTx(ctx, txSwap, projectID, promotionActor, time.Now().UTC().UnixMilli()); err != nil {
			txSwap.Rollback()
			return nil, err
		}
	}

	if replaceSwapBeforeCommitHook != nil {
		if err := replaceSwapBeforeCommitHook(); err != nil {
			txSwap.Rollback()
			return nil, err
		}
	}
	if err := txSwap.Commit(); err != nil {
		return nil, fmt.Errorf("commit swap: %w", err)
	}

	// Success: disable cleanup
	cleanupNeeded = false
	if plan != nil {
		plan.RemovedAssets = removedAssets
		plan.RemovedAttachments = removedAttachments
	}

	return result, nil
}

// checkReplaceFinalCapacityTx is the authoritative capacity check for a staged replacement.
// The preliminary credits used while staging are only an availability optimization: projects,
// membership and uploaded-file usage may all change before this transaction starts. Current
// usage already includes the staged rows, so only rows selected for deletion in this exact
// transaction are credited. A failure occurs before any delete or promotion.
func (s *Store) checkReplaceFinalCapacityTx(ctx context.Context, tx *sql.Tx, whereClause string, args []any) error {
	var currentBytes, replacementBytes int64
	bytesQuery := fmt.Sprintf(`SELECT
COALESCE((SELECT SUM(size_bytes) FROM project_assets), 0) +
COALESCE((SELECT SUM(size_bytes) FROM project_attachments), 0),
		COALESCE((SELECT SUM(pa.size_bytes) FROM project_assets pa WHERE pa.project_id IN
			(SELECT projects.id FROM projects WHERE (%s) AND projects.import_batch_id IS NULL)), 0) +
		COALESCE((SELECT SUM(a.size_bytes) FROM project_attachments a WHERE a.project_id IN
			(SELECT projects.id FROM projects WHERE (%s) AND projects.import_batch_id IS NULL)), 0)`, whereClause, whereClause)
	bothArgs := append(append([]any{}, args...), args...)
	if err := tx.QueryRowContext(ctx, bytesQuery, bothArgs...).Scan(&currentBytes, &replacementBytes); err != nil {
		return fmt.Errorf("recalculate replacement storage: %w", err)
	}
	resultingBytes := currentBytes - replacementBytes
	if resultingBytes < 0 {
		return fmt.Errorf("recalculate replacement storage: invalid negative usage")
	}
	if limit := s.assetBudgets.InstanceBytes; limit > 0 && resultingBytes > limit {
		return &StorageBudgetError{Scope: "instance", LimitBytes: limit, UsedBytes: resultingBytes}
	}

	var currentAttachments, replacementAttachments int
	countQuery := fmt.Sprintf(`SELECT
(SELECT COUNT(*) FROM project_attachments),
(SELECT COUNT(*) FROM project_attachments a WHERE a.project_id IN
	(SELECT projects.id FROM projects WHERE (%s) AND projects.import_batch_id IS NULL))`, whereClause)
	if err := tx.QueryRowContext(ctx, countQuery, args...).Scan(&currentAttachments, &replacementAttachments); err != nil {
		return fmt.Errorf("recalculate replacement attachment count: %w", err)
	}
	resultingAttachments := currentAttachments - replacementAttachments
	if resultingAttachments < 0 {
		return fmt.Errorf("recalculate replacement attachment count: invalid negative count")
	}
	if resultingAttachments > MaxAttachmentsPerInstance {
		return &AttachmentCountLimitError{Scope: "instance", Limit: MaxAttachmentsPerInstance}
	}
	return nil
}

func validateProjectReplaceScope(data *ExportData) error {
	if data == nil {
		return importValidation(ReasonImportFileInvalid, "missing export data", map[string]any{"rule": "missing_export_data"})
	}
	if data.Scope == "project" && (len(data.Projects) != 1 || strings.TrimSpace(data.Projects[0].Slug) == "") {
		return importValidation(ReasonImportFileInvalid, "project-scoped replacement requires exactly one project with a slug", map[string]any{"rule": "invalid_project_scope"})
	}
	return nil
}

func narrowReplaceSelector(data *ExportData, whereClause string, args []any) (string, []any, error) {
	if err := validateProjectReplaceScope(data); err != nil {
		return "", nil, err
	}
	if data.Scope == "project" {
		return "(" + whereClause + ") AND LOWER(slug) = LOWER(?)", append(args, data.Projects[0].Slug), nil
	}
	return whereClause, args, nil
}

// replaceSwapBeforeCommitHook lets tests fail the Replace swap transaction just before commit.
var replaceSwapBeforeCommitHook func() error

// replaceBeforeSwapHook lets tests mutate state after staging but before the authoritative swap.
var replaceBeforeSwapHook func(*sql.Conn) error

// replaceSkipStagingCleanupHook lets tests simulate a crash that skips staging cleanup.
var replaceSkipStagingCleanupHook bool

// importMergeUpdate implements Merge/Update mode (match by slug)
func (s *Store) importMergeUpdate(ctx context.Context, data *ExportData, mode Mode, plan *ImportAssetPlan) (*ImportResult, error) {
	result := &ImportResult{Warnings: []string{}}

	// In anonymous mode, all imported projects are new (no matching).
	// Short-circuit before opening a transaction so we don't hold a connection
	// while delegating to importCreateCopy (which opens its own transaction).
	if mode == ModeAnonymous {
		return s.importCreateCopy(ctx, data, mode, plan)
	}
	matchedProjectIDs := make([]int64, 0, len(data.Projects))
	seenMatched := make(map[int64]struct{}, len(data.Projects))
	for _, project := range data.Projects {
		if strings.TrimSpace(project.Slug) == "" {
			continue
		}
		var projectID int64
		err := s.db.QueryRowContext(ctx, `SELECT id FROM projects WHERE slug = ? AND import_batch_id IS NULL`, project.Slug).Scan(&projectID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("pre-resolve merge project %q: %w", project.Slug, err)
		}
		if _, exists := seenMatched[projectID]; !exists {
			seenMatched[projectID] = struct{}{}
			matchedProjectIDs = append(matchedProjectIDs, projectID)
		}
	}
	sort.Slice(matchedProjectIDs, func(i, j int) bool { return matchedProjectIDs[i] < matchedProjectIDs[j] })

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback()
	for _, projectID := range matchedProjectIDs {
		if err := serializeProjectWriteTx(ctx, tx, projectID); err != nil {
			return nil, err
		}
	}

	if err := requireBoardCreation(ctx, tx); err != nil {
		return nil, err
	}

	whereClause, args, err := s.getExportableProjectsSelectorTx(ctx, tx, mode)
	if err != nil {
		return nil, err
	}

	// Authorization: verify maintainer on ALL existing target projects before any write.
	// If import would affect a project where user is not maintainer, fail atomically.
	userID, hasUser := UserIDFromContext(ctx)
	for _, pExport := range data.Projects {
		if pExport.Slug == "" {
			continue
		}
		var projectID int64
		var expiresAt sql.NullInt64
		err := tx.QueryRowContext(ctx, `SELECT id, expires_at FROM projects WHERE slug = ? AND import_batch_id IS NULL`, pExport.Slug).Scan(&projectID, &expiresAt)
		if err == sql.ErrNoRows {
			continue // New project, no auth needed
		}
		if err != nil {
			return nil, fmt.Errorf("check existing project: %w", err)
		}
		// Full project: require maintainer (system roles do not grant this)
		if !expiresAt.Valid {
			if !hasUser {
				return nil, fmt.Errorf("%w: cannot merge into project %q: authentication required", ErrUnauthorized, pExport.Slug)
			}
			ok, err := s.userHasProjectRoleTx(ctx, tx, projectID, userID, RoleMaintainer)
			if err != nil {
				return nil, fmt.Errorf("check project role: %w", err)
			}
			if !ok {
				return nil, fmt.Errorf("%w: cannot merge into project %q: maintainer role required", ErrUnauthorized, pExport.Slug)
			}
		}
	}

	// Build project slug map for matching
	projectMap := make(map[string]*ProjectExport)
	for i := range data.Projects {
		projectMap[data.Projects[i].Slug] = &data.Projects[i]
	}

	// Process each project in import
	processedProjectIDs := make([]int64, 0, len(data.Projects))
	autoJoinProjectIDs := make([]int64, 0, len(data.Projects))
	for pi, pExport := range data.Projects {
		// Validate required fields
		if pExport.Slug == "" {
			return nil, fmt.Errorf("%w: project missing slug", ErrValidation)
		}
		if pExport.Name == "" {
			return nil, fmt.Errorf("%w: project missing name", ErrValidation)
		}

		// Try to find existing project by slug
		var existingProjectID sql.NullInt64
		var existingOwnerUserID sql.NullInt64
		var existingExpiresAt sql.NullInt64

		// Match by slug with ownership check
		err = tx.QueryRowContext(ctx, fmt.Sprintf(`
			SELECT id, owner_user_id, expires_at
			FROM projects
			WHERE slug = ? AND (%s)`, whereClause), append([]any{pExport.Slug}, args...)...).Scan(
			&existingProjectID, &existingOwnerUserID, &existingExpiresAt)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("find project: %w", err)
		}

		var projectID int64

		if existingProjectID.Valid {
			// Update existing project
			projectID = existingProjectID.Int64
			if err := validatePriorityReplacementTx(ctx, tx, projectID, pExport); err != nil {
				return nil, err
			}

			nowMs := time.Now().UTC().UnixMilli()
			image := pExport.Image
			if image == nil {
				defaultImage := "/scrumboy.png"
				image = &defaultImage
			}
			dominantColor := pExport.DominantColor
			if dominantColor == "" {
				dominantColor = "#888888"
			}

			// Update mutable fields (name, image, dominant_color, default_sprint_weeks, sprints_enabled, updated_at)
			defaultSprintWeeks := 2
			if pExport.DefaultSprintWeeks == 1 || pExport.DefaultSprintWeeks == 2 {
				defaultSprintWeeks = pExport.DefaultSprintWeeks
			}
			sprintsEnabled := true
			if pExport.SprintsEnabled != nil {
				sprintsEnabled = *pExport.SprintsEnabled
			}
			_, err = tx.ExecContext(ctx, `
				UPDATE projects SET name = ?, image = ?, dominant_color = ?, default_sprint_weeks = ?, sprints_enabled = ?, updated_at = ?
				WHERE id = ?`,
				pExport.Name, image, dominantColor, defaultSprintWeeks, boolToInt(sprintsEnabled), nowMs, projectID)
			if err != nil {
				return nil, fmt.Errorf("update project: %w", err)
			}
			if err := applyAgendaFlagsExec(ctx, tx, projectID, pExport); err != nil {
				return nil, err
			}

			// Workflow columns: custom from export or leave as-is
			if len(pExport.WorkflowColumns) >= 2 {
				if err := s.deleteProjectWorkflowColumnsExec(ctx, tx, projectID); err != nil {
					return nil, fmt.Errorf("clear workflow columns for project %q: %w", pExport.Name, err)
				}
				cols := workflowColumnsFromExport(pExport.WorkflowColumns)
				if err := s.insertWorkflowColumnsExec(ctx, tx, projectID, cols); err != nil {
					return nil, fmt.Errorf("import workflow columns for project %q: %w", pExport.Name, err)
				}
			}
			if pExport.PriorityTiersPresent {
				if err := s.replaceProjectPriorityTiersFromExport(ctx, tx, projectID, pExport); err != nil {
					return nil, fmt.Errorf("import priority tiers for project %q: %w", pExport.Name, err)
				}
			}

			result.Updated++
		} else {
			// Create new project
			slug := pExport.Slug
			baseSlug, err := generateSlugFromName(pExport.Name)
			if err != nil {
				slug, err = randomSlug(8)
				if err != nil {
					return nil, fmt.Errorf("generate slug: %w", err)
				}
			} else {
				slug = baseSlug
			}

			// Ensure slug uniqueness
			for i := 0; i < 100; i++ {
				if i > 0 {
					suffix := fmt.Sprintf("-%d", i+1)
					maxBaseLen := 32 - len(suffix)
					if len(baseSlug) > maxBaseLen {
						base := strings.TrimRight(baseSlug[:maxBaseLen], "-")
						slug = base + suffix
					} else {
						slug = baseSlug + suffix
					}
				}
				if mode == ModeFull && IsReservedProjectSlug(slug) {
					continue
				}

				var exists bool
				if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE slug = ?)`, slug).Scan(&exists); err != nil {
					return nil, fmt.Errorf("check slug: %w", err)
				}
				if !exists {
					break
				}
				if i == 99 {
					return nil, fmt.Errorf("%w: could not generate unique slug", ErrConflict)
				}
			}

			if slug != pExport.Slug {
				result.Warnings = append(result.Warnings, fmt.Sprintf("Slug %q rewritten to %q", pExport.Slug, slug))
			}

			var ownerUserID *int64
			if mode == ModeFull {
				enabled, err := authEnabledTx(ctx, tx)
				if err != nil {
					return nil, err
				}
				if enabled {
					userID, ok := UserIDFromContext(ctx)
					if !ok {
						return nil, ErrUnauthorized
					}
					ownerUserID = &userID
				}
			}

			nowMs := time.Now().UTC().UnixMilli()
			createdAtMs := pExport.CreatedAt.UnixMilli()
			updatedAtMs := pExport.UpdatedAt.UnixMilli()

			image := pExport.Image
			if image == nil {
				defaultImage := "/scrumboy.png"
				image = &defaultImage
			}
			dominantColor := pExport.DominantColor
			if dominantColor == "" {
				dominantColor = "#888888"
			}

			var expiresAtMs sql.NullInt64
			if pExport.ExpiresAt != nil {
				// For temporary boards, give a fresh expiration date instead of preserving the old one
				expiresAtMs.Valid = true
				if mode == ModeAnonymous {
					expiresAtMs.Int64 = temporaryBoardExpiresAtMs(time.Now().UTC().UnixMilli())
				} else {
					// Full mode temp boards: preserve original expiration (user's choice)
					expiresAtMs.Int64 = pExport.ExpiresAt.UnixMilli()
				}
			}

			// Set creator_user_id for temporary boards (importing user becomes creator)
			var creatorUserID *int64
			if pExport.ExpiresAt != nil {
				userID, ok := UserIDFromContext(ctx)
				if ok {
					creatorUserID = &userID
				}
			}

			// Import always uses EstimationModeModifiedFibonacci; pExport.EstimationMode from JSON is ignored.
			defaultSprintWeeks := 2
			if pExport.DefaultSprintWeeks == 1 || pExport.DefaultSprintWeeks == 2 {
				defaultSprintWeeks = pExport.DefaultSprintWeeks
			}
			sprintsEnabled := true
			if pExport.SprintsEnabled != nil {
				sprintsEnabled = *pExport.SprintsEnabled
			}
			res, err := tx.ExecContext(ctx, `
				INSERT INTO projects(name, image, dominant_color, slug, estimation_mode, default_sprint_weeks, sprints_enabled, owner_user_id, creator_user_id, last_activity_at, expires_at, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				pExport.Name, image, dominantColor, slug, EstimationModeModifiedFibonacci, defaultSprintWeeks, boolToInt(sprintsEnabled), ownerUserID, creatorUserID, nowMs, expiresAtMs, createdAtMs, updatedAtMs)
			if err != nil {
				return nil, fmt.Errorf("insert project: %w", err)
			}

			projectID, err = res.LastInsertId()
			if err != nil {
				return nil, fmt.Errorf("last insert id: %w", err)
			}
			if err := applyAgendaFlagsExec(ctx, tx, projectID, pExport); err != nil {
				return nil, err
			}

			// So ListProjects returns this project immediately (it filters by project_members).
			if ownerUserID != nil {
				_, err = tx.ExecContext(ctx, `INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'maintainer', ?) ON CONFLICT(project_id, user_id) DO NOTHING`, projectID, *ownerUserID, nowMs)
				if err != nil {
					return nil, fmt.Errorf("ensure maintainer membership for imported project: %w", err)
				}
			}
			autoJoinProjectIDs = append(autoJoinProjectIDs, projectID)

			// Workflow columns: custom from export or default
			if len(pExport.WorkflowColumns) >= 2 {
				if err := s.deleteProjectWorkflowColumnsExec(ctx, tx, projectID); err != nil {
					return nil, fmt.Errorf("clear workflow columns for project %q: %w", pExport.Name, err)
				}
				cols := workflowColumnsFromExport(pExport.WorkflowColumns)
				if err := s.insertWorkflowColumnsExec(ctx, tx, projectID, cols); err != nil {
					return nil, fmt.Errorf("import workflow columns for project %q: %w", pExport.Name, err)
				}
			} else {
				if err := s.ensureDefaultWorkflowColumnsExec(ctx, tx, tx, projectID); err != nil {
					return nil, fmt.Errorf("ensure workflow columns for project %q: %w", pExport.Name, err)
				}
			}
			if err := s.replaceProjectPriorityTiersFromExport(ctx, tx, projectID, pExport); err != nil {
				return nil, fmt.Errorf("import priority tiers for project %q: %w", pExport.Name, err)
			}

			result.Created++
		}
		processedProjectIDs = append(processedProjectIDs, projectID)

		sprintIDByNumber, err := insertSprintsForImport(ctx, tx, projectID, pExport.Sprints)
		if err != nil {
			return nil, fmt.Errorf("import sprints for project %q: %w", pExport.Name, err)
		}

		// Archive images: rows (or content dedupe) in the target project, then remapped bodies.
		todos, err := s.applyImportAssetsTx(ctx, tx, plan, pi, projectID, pExport, time.Now().UTC().UnixMilli())
		if err != nil {
			return nil, err
		}
		todos, err = s.applyImportAttachmentsTx(ctx, tx, plan, pi, projectID, pExport, todos)
		if err != nil {
			return nil, err
		}
		todos, drawingRows, err := planImportDrawingsTx(ctx, tx, projectID, todos)
		if err != nil {
			return nil, err
		}

		// Import todos - (project_id, local_id) is stable identity
		imported := newImportedTodos(len(todos))
		for i, tExport := range todos {
			sourceLocalID := tExport.LocalID
			// Validate required fields
			if tExport.LocalID == 0 {
				return nil, fmt.Errorf("%w: todo missing localId", ErrValidation)
			}
			if tExport.Title == "" {
				return nil, fmt.Errorf("%w: todo missing title", ErrValidation)
			}

			columnKey, warned := resolveImportColumnKey(ctx, tx, projectID, tExport.Status)
			if warned {
				result.Warnings = append(result.Warnings, fmt.Sprintf("Unknown status %q for todo %q, defaulting to backlog", tExport.Status, tExport.Title))
			}
			if err := validateEstimationPoints(tExport.EstimationPoints); err != nil {
				return nil, err
			}
			var estimationPoints any
			if tExport.EstimationPoints != nil {
				estimationPoints = *tExport.EstimationPoints
			}

			status := StatusBacklog
			if s, ok := ParseStatus(tExport.Status); ok {
				status = s
			}

			// Check if todo exists
			var existingTodoID, existingAssignee, existingDueAt, existingRemindedAt sql.NullInt64
			err := tx.QueryRowContext(ctx, `
				SELECT id, assignee_user_id, due_at, due_reminded_at FROM todos WHERE project_id = ? AND local_id = ?`,
				projectID, tExport.LocalID).Scan(&existingTodoID, &existingAssignee, &existingDueAt, &existingRemindedAt)

			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return nil, fmt.Errorf("check todo: %w", err)
			}
			if existingTodoID.Valid && imported.wasCreated(existingTodoID.Int64) {
				existingTodoID = sql.NullInt64{}
			}

			updatedAtMs := tExport.UpdatedAt.UnixMilli()
			assigneeVal := resolveImportAssignee(ctx, tx, projectID, tExport.AssigneeUserId)
			doneAtMs := resolveImportDoneAt(tExport.DoneAt, status, updatedAtMs)

			var sprintIDForSQL any
			if tExport.SprintNumber != nil && sprintIDByNumber != nil {
				if id, ok := sprintIDByNumber[*tExport.SprintNumber]; ok {
					sprintIDForSQL = id
				}
			}
			priorityForSQL := priorityKeyForInsert(tExport)
			if key, ok := priorityForSQL.(string); ok {
				if _, err := validateProjectPriorityKeyTx(ctx, tx, projectID, key); err != nil {
					return nil, err
				}
			}

			if existingTodoID.Valid {
				// Assignee and priority are patch-like fields in merge mode:
				// unresolved/absent assignee preserves, while priority additionally
				// distinguishes absent (preserve) from explicit null (clear).
				setClauses := []string{"title = ?", "body = ?", "column_key = ?", "rank = ?", "estimation_points = ?", "sprint_id = ?", "updated_at = ?", "done_at = ?"}
				updateArgs := []any{tExport.Title, tExport.Body, columnKey, tExport.Rank, estimationPoints, sprintIDForSQL, updatedAtMs, doneAtMs}
				if assigneeVal != nil {
					setClauses = append(setClauses, "assignee_user_id = ?")
					updateArgs = append(updateArgs, *assigneeVal)
				}
				if tExport.PriorityKeyPresent {
					setClauses = append(setClauses, "priority_key = ?")
					updateArgs = append(updateArgs, priorityForSQL)
				}
				// The sent reminder went to the previous assignee (or nobody), so a changed
				// assignee re-arms it, matching the normal update path. Unchanged keeps it.
				assigneeChanged := assigneeVal != nil && (!existingAssignee.Valid || existingAssignee.Int64 != *assigneeVal)
				if tExport.DueAt != nil {
					// An absent dueAt preserves the existing deadline. A changed one replaces it
					// and starts a new reminder cycle.
					// The marker is kept when neither value changes, so re-importing a backup of
					// this same server does not re-send reminders. Set clauses read the old row.
					keep := "due_reminded_at"
					if assigneeChanged {
						keep = "NULL"
					}
					setClauses = append(setClauses, "due_reminded_at = CASE WHEN due_at IS ? THEN "+keep+" ELSE NULL END", "due_at = ?")
					updateArgs = append(updateArgs, *tExport.DueAt, *tExport.DueAt)
				} else if assigneeChanged && existingDueAt.Valid && existingRemindedAt.Valid {
					setClauses = append(setClauses, "due_reminded_at = NULL")
				}
				if tExport.ArchivedAtPresent {
					setClauses = append(setClauses, "archived_at = ?")
					var archiveArg any
					if tExport.ArchivedAt != nil {
						archiveArg = *tExport.ArchivedAt
					}
					updateArgs = append(updateArgs, archiveArg)
				}
				updateArgs = append(updateArgs, existingTodoID.Int64)
				_, err = tx.ExecContext(ctx, fmt.Sprintf("UPDATE todos SET %s WHERE id = ?", strings.Join(setClauses, ", ")), updateArgs...)
				if err != nil {
					return nil, fmt.Errorf("update todo: %w", err)
				}
				imported.record(i, sourceLocalID, sourceLocalID, existingTodoID.Int64, false)
				if err := syncTodoAssetsTx(ctx, tx, projectID, existingTodoID.Int64, tExport.Body, time.Now().UTC().UnixMilli()); err != nil {
					return nil, err
				}

				// Update tags
				if err := s.importTodoTags(ctx, tx, projectID, existingTodoID.Int64, tExport.Tags, mode); err != nil {
					return nil, fmt.Errorf("import todo tags: %w", err)
				}

				result.Updated++
			} else {
				// Create new todo with that localId
				createdAtMs := tExport.CreatedAt.UnixMilli()
				assigneeValNew := resolveImportAssignee(ctx, tx, projectID, tExport.AssigneeUserId)
				var assigneeForSQLNew any
				if assigneeValNew != nil {
					assigneeForSQLNew = *assigneeValNew
				}
				createdByValNew := resolveImportCreatedBy(ctx, tx, tExport.CreatedByUserId)
				var createdByForSQLNew any
				if createdByValNew != nil {
					createdByForSQLNew = *createdByValNew
				}

				// Check for local_id collision
				var maxLocalID int64
				if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(local_id), 0) FROM todos WHERE project_id = ?`, projectID).Scan(&maxLocalID); err != nil {
					return nil, fmt.Errorf("get max local_id: %w", err)
				}
				if tExport.LocalID <= maxLocalID {
					// Collision - need to regenerate
					oldLocalID := tExport.LocalID
					tExport.LocalID = maxLocalID + 1
					result.Warnings = append(result.Warnings, fmt.Sprintf("Todo localId %d collided, regenerated to %d", oldLocalID, tExport.LocalID))
				}

				doneAtForInsert := resolveImportDoneAt(tExport.DoneAt, status, updatedAtMs)
				var archivedAtForInsert any
				if tExport.ArchivedAtPresent && tExport.ArchivedAt != nil {
					archivedAtForInsert = *tExport.ArchivedAt
				}
				_, err = tx.ExecContext(ctx, `
					INSERT INTO todos(project_id, local_id, title, body, column_key, rank, estimation_points, assignee_user_id, created_by_user_id, sprint_id, priority_key, created_at, updated_at, done_at, archived_at, due_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					projectID, tExport.LocalID, tExport.Title, tExport.Body, columnKey, tExport.Rank, estimationPoints, assigneeForSQLNew, createdByForSQLNew, sprintIDForSQL, priorityForSQL, createdAtMs, updatedAtMs, doneAtForInsert, archivedAtForInsert, importDueAtForInsert(tExport))
				if err != nil {
					if strings.Contains(err.Error(), "UNIQUE constraint failed: todos.project_id, todos.local_id") {
						// Still collided, regenerate
						maxLocalID++
						tExport.LocalID = maxLocalID
						result.Warnings = append(result.Warnings, fmt.Sprintf("Todo localId collided again, regenerated to %d", tExport.LocalID))
						_, err = tx.ExecContext(ctx, `
							INSERT INTO todos(project_id, local_id, title, body, column_key, rank, estimation_points, assignee_user_id, created_by_user_id, sprint_id, priority_key, created_at, updated_at, done_at, archived_at, due_at)
							VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
							projectID, tExport.LocalID, tExport.Title, tExport.Body, columnKey, tExport.Rank, estimationPoints, assigneeForSQLNew, createdByForSQLNew, sprintIDForSQL, priorityForSQL, createdAtMs, updatedAtMs, doneAtForInsert, archivedAtForInsert, importDueAtForInsert(tExport))
						if err != nil {
							return nil, fmt.Errorf("insert todo with regenerated local_id: %w", err)
						}
					} else {
						return nil, fmt.Errorf("insert todo: %w", err)
					}
				}

				// Get todo ID
				var todoID int64
				if err := tx.QueryRowContext(ctx, `SELECT id FROM todos WHERE project_id = ? AND local_id = ?`, projectID, tExport.LocalID).Scan(&todoID); err != nil {
					return nil, fmt.Errorf("get todo id: %w", err)
				}
				imported.record(i, sourceLocalID, tExport.LocalID, todoID, true)
				if err := syncTodoAssetsTx(ctx, tx, projectID, todoID, tExport.Body, time.Now().UTC().UnixMilli()); err != nil {
					return nil, err
				}

				// Import tags
				if err := s.importTodoTags(ctx, tx, projectID, todoID, tExport.Tags, mode); err != nil {
					return nil, fmt.Errorf("import todo tags: %w", err)
				}

				result.Created++
			}
		}
		if err := writeImportedDrawingsTx(ctx, tx, projectID, imported, drawingRows); err != nil {
			return nil, err
		}

		// Import tags - upsert by (project_id, name)
		for _, tagExport := range pExport.Tags {
			if err := s.importTag(ctx, tx, projectID, tagExport.Name, tagExport.Color, mode); err != nil {
				return nil, fmt.Errorf("import tag: %w", err)
			}
		}

		// Merge mode: replace project links with backup so result strictly mirrors backup.
		// (Replace/Copy/ImportIntoBoard create new projects or add to target; only merge updates existing.)
		if _, err := tx.ExecContext(ctx, `DELETE FROM todo_links WHERE project_id = ?`, projectID); err != nil {
			return nil, fmt.Errorf("clear links for merge: %w", err)
		}
		if err := bulkInsertLinks(ctx, tx, projectID, pExport.Links, imported, true); err != nil {
			return nil, fmt.Errorf("import links: %w", err)
		}
		if err := importCustomFieldsTx(ctx, tx, projectID, pExport, imported); err != nil {
			return nil, fmt.Errorf("import custom fields: %w", err)
		}

		// Merge mode wall policy: when the backup carries a wall payload,
		// replace the local wall with it (matches the links policy above).
		// When the backup has no wall field - e.g. a pre-3.14 export - leave
		// the target project's existing wall untouched so upgraders don't lose
		// work done between export and import.
		if pExport.Wall != nil {
			if err := upsertWallForImportTx(ctx, tx, projectID, pExport.Wall, &result.Warnings, imported.storyResolver(ctx, tx, projectID, true)); err != nil {
				return nil, fmt.Errorf("import wall for project %q: %w", pExport.Name, err)
			}
		}
	}

	for _, projectID := range processedProjectIDs {
		if err := assertProjectPriorityIntegrityTx(ctx, tx, projectID); err != nil {
			return nil, err
		}
	}
	// Imported numeric user IDs are database-local. Apply policy grants only after all imported
	// assignee and creator resolution has completed, so a coincident service-account ID cannot make
	// an otherwise unresolved imported identity appear eligible.
	var autoJoinActor *int64
	if actorID, ok := UserIDFromContext(ctx); ok {
		autoJoinActor = &actorID
	}
	for _, projectID := range autoJoinProjectIDs {
		if err := autoJoinServiceAccountsTx(ctx, tx, projectID, autoJoinActor, time.Now().UTC().UnixMilli()); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit: %w", err)
	}

	result.Imported = len(data.Projects)
	return result, nil
}

// importCreateCopy implements Create Copy mode (duplicates allowed)
func (s *Store) importCreateCopy(ctx context.Context, data *ExportData, mode Mode, plan *ImportAssetPlan) (*ImportResult, error) {
	result := &ImportResult{Warnings: []string{}}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback()
	if err := requireBoardCreation(ctx, tx); err != nil {
		return nil, err
	}

	// Map old project slugs to new project IDs
	projectIDMap := make(map[string]int64)
	autoJoinProjectIDs := make([]int64, 0, len(data.Projects))

	// Process each project
	for pi, pExport := range data.Projects {
		// Validate required fields
		if pExport.Slug == "" {
			return nil, fmt.Errorf("%w: project missing slug", ErrValidation)
		}
		if pExport.Name == "" {
			return nil, fmt.Errorf("%w: project missing name", ErrValidation)
		}

		// Rewrite slug: append "-imported-2", "-imported-3", etc.
		baseSlug, err := generateSlugFromName(pExport.Name)
		if err != nil {
			baseSlug, err = randomSlug(8)
			if err != nil {
				return nil, fmt.Errorf("generate slug: %w", err)
			}
		}

		slug := baseSlug + "-imported"
		for i := 2; i < 102; i++ {
			if i > 2 {
				slug = fmt.Sprintf("%s-%d", baseSlug, i)
			}
			if mode == ModeFull && IsReservedProjectSlug(slug) {
				continue
			}

			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE slug = ?)`, slug).Scan(&exists); err != nil {
				return nil, fmt.Errorf("check slug: %w", err)
			}
			if !exists {
				break
			}
			if i == 101 {
				return nil, fmt.Errorf("%w: could not generate unique slug", ErrConflict)
			}
		}

		if slug != pExport.Slug {
			result.Warnings = append(result.Warnings, fmt.Sprintf("Slug %q rewritten to %q", pExport.Slug, slug))
		}

		var ownerUserID *int64
		if mode == ModeFull {
			enabled, err := authEnabledTx(ctx, tx)
			if err != nil {
				return nil, err
			}
			if enabled {
				userID, ok := UserIDFromContext(ctx)
				if !ok {
					return nil, ErrUnauthorized
				}
				ownerUserID = &userID
			}
		}

		nowMs := time.Now().UTC().UnixMilli()
		createdAtMs := pExport.CreatedAt.UnixMilli()
		updatedAtMs := pExport.UpdatedAt.UnixMilli()

		image := pExport.Image
		if image == nil {
			defaultImage := "/scrumboy.png"
			image = &defaultImage
		}
		dominantColor := pExport.DominantColor
		if dominantColor == "" {
			dominantColor = "#888888"
		}

		var expiresAtMs sql.NullInt64
		if pExport.ExpiresAt != nil {
			// For temporary boards, give a fresh expiration date instead of preserving the old one
			// This prevents importing boards that are already expired or about to expire
			expiresAtMs.Valid = true
			if mode == ModeAnonymous {
				expiresAtMs.Int64 = temporaryBoardExpiresAtMs(time.Now().UTC().UnixMilli())
			} else {
				// Full mode temp boards: preserve original expiration (user's choice)
				expiresAtMs.Int64 = pExport.ExpiresAt.UnixMilli()
			}
		}

		// Set creator_user_id for temporary boards (importing user becomes creator)
		var creatorUserID *int64
		if pExport.ExpiresAt != nil {
			userID, ok := UserIDFromContext(ctx)
			if ok {
				creatorUserID = &userID
			}
		}

		// Create new project (regenerate ID). Import always uses EstimationModeModifiedFibonacci; pExport.EstimationMode from JSON is ignored.
		defaultSprintWeeks := 2
		if pExport.DefaultSprintWeeks == 1 || pExport.DefaultSprintWeeks == 2 {
			defaultSprintWeeks = pExport.DefaultSprintWeeks
		}
		sprintsEnabled := true
		if pExport.SprintsEnabled != nil {
			sprintsEnabled = *pExport.SprintsEnabled
		}
		res, err := tx.ExecContext(ctx, `
			INSERT INTO projects(name, image, dominant_color, slug, estimation_mode, default_sprint_weeks, sprints_enabled, owner_user_id, creator_user_id, last_activity_at, expires_at, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			pExport.Name, image, dominantColor, slug, EstimationModeModifiedFibonacci, defaultSprintWeeks, boolToInt(sprintsEnabled), ownerUserID, creatorUserID, nowMs, expiresAtMs, createdAtMs, updatedAtMs)
		if err != nil {
			return nil, fmt.Errorf("insert project: %w", err)
		}

		newProjectID, err := res.LastInsertId()
		if err != nil {
			return nil, fmt.Errorf("last insert id: %w", err)
		}
		if err := applyAgendaFlagsExec(ctx, tx, newProjectID, pExport); err != nil {
			return nil, err
		}

		// So ListProjects returns this project immediately (it filters by project_members).
		if ownerUserID != nil {
			_, err = tx.ExecContext(ctx, `INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'maintainer', ?) ON CONFLICT(project_id, user_id) DO NOTHING`, newProjectID, *ownerUserID, nowMs)
			if err != nil {
				return nil, fmt.Errorf("ensure maintainer membership for imported project: %w", err)
			}
		}
		autoJoinProjectIDs = append(autoJoinProjectIDs, newProjectID)

		// Workflow columns: custom from export or default
		if len(pExport.WorkflowColumns) >= 2 {
			if err := s.deleteProjectWorkflowColumnsExec(ctx, tx, newProjectID); err != nil {
				return nil, fmt.Errorf("clear workflow columns for project %q: %w", pExport.Name, err)
			}
			cols := workflowColumnsFromExport(pExport.WorkflowColumns)
			if err := s.insertWorkflowColumnsExec(ctx, tx, newProjectID, cols); err != nil {
				return nil, fmt.Errorf("import workflow columns for project %q: %w", pExport.Name, err)
			}
		} else {
			if err := s.ensureDefaultWorkflowColumnsExec(ctx, tx, tx, newProjectID); err != nil {
				return nil, fmt.Errorf("ensure workflow columns for project %q: %w", pExport.Name, err)
			}
		}
		if err := s.replaceProjectPriorityTiersFromExport(ctx, tx, newProjectID, pExport); err != nil {
			return nil, fmt.Errorf("import priority tiers for project %q: %w", pExport.Name, err)
		}

		projectIDMap[pExport.Slug] = newProjectID

		sprintIDByNumber, err := insertSprintsForImport(ctx, tx, newProjectID, pExport.Sprints)
		if err != nil {
			return nil, fmt.Errorf("import sprints for project %q: %w", pExport.Name, err)
		}

		// Archive images: rows in the new project, then remapped bodies.
		todos, err := s.applyImportAssetsTx(ctx, tx, plan, pi, newProjectID, pExport, time.Now().UTC().UnixMilli())
		if err != nil {
			return nil, err
		}
		todos, err = s.applyImportAttachmentsTx(ctx, tx, plan, pi, newProjectID, pExport, todos)
		if err != nil {
			return nil, err
		}
		todos, drawingRows, err := planImportDrawingsTx(ctx, tx, newProjectID, todos)
		if err != nil {
			return nil, err
		}

		// Import todos - preserve localId values from import
		imported := newImportedTodos(len(todos))
		for i, tExport := range todos {
			// Validate required fields
			if tExport.LocalID == 0 {
				return nil, fmt.Errorf("%w: todo missing localId", ErrValidation)
			}
			if tExport.Title == "" {
				return nil, fmt.Errorf("%w: todo missing title", ErrValidation)
			}

			columnKey, warned := resolveImportColumnKey(ctx, tx, newProjectID, tExport.Status)
			if warned {
				result.Warnings = append(result.Warnings, fmt.Sprintf("Unknown status %q for todo %q, defaulting to backlog", tExport.Status, tExport.Title))
			}
			if err := validateEstimationPoints(tExport.EstimationPoints); err != nil {
				return nil, err
			}
			var estimationPoints any
			if tExport.EstimationPoints != nil {
				estimationPoints = *tExport.EstimationPoints
			}

			status := StatusBacklog
			if s, ok := ParseStatus(tExport.Status); ok {
				status = s
			}

			// Preserve localId, only regenerate if collision
			localID := tExport.LocalID

			// Check for collision
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM todos WHERE project_id = ? AND local_id = ?)`, newProjectID, localID).Scan(&exists); err != nil {
				return nil, fmt.Errorf("check local_id: %w", err)
			}

			if exists {
				// Collision - regenerate
				var maxLocalID int64
				if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(local_id), 0) FROM todos WHERE project_id = ?`, newProjectID).Scan(&maxLocalID); err != nil {
					return nil, fmt.Errorf("get max local_id: %w", err)
				}
				localID = maxLocalID + 1
				result.Warnings = append(result.Warnings, fmt.Sprintf("Todo localId %d collided, regenerated to %d", tExport.LocalID, localID))
			}

			createdAtMs := tExport.CreatedAt.UnixMilli()
			updatedAtMs := tExport.UpdatedAt.UnixMilli()
			assigneeVal := resolveImportAssignee(ctx, tx, newProjectID, tExport.AssigneeUserId)
			var assigneeForSQL any
			if assigneeVal != nil {
				assigneeForSQL = *assigneeVal
			}
			createdByVal := resolveImportCreatedBy(ctx, tx, tExport.CreatedByUserId)
			var createdByForSQL any
			if createdByVal != nil {
				createdByForSQL = *createdByVal
			}
			doneAtForInsert := resolveImportDoneAt(tExport.DoneAt, status, updatedAtMs)
			var archivedAtForInsert any
			if tExport.ArchivedAtPresent && tExport.ArchivedAt != nil {
				archivedAtForInsert = *tExport.ArchivedAt
			}

			var sprintIDForSQL any
			if tExport.SprintNumber != nil && sprintIDByNumber != nil {
				if id, ok := sprintIDByNumber[*tExport.SprintNumber]; ok {
					sprintIDForSQL = id
				}
			}
			priorityForSQL := priorityKeyForInsert(tExport)
			if key, ok := priorityForSQL.(string); ok {
				if _, err := validateProjectPriorityKeyTx(ctx, tx, newProjectID, key); err != nil {
					return nil, err
				}
			}

			// Insert todo with remapped project_id, preserving localId (schema uses column_key, not status)
			_, err = tx.ExecContext(ctx, `
				INSERT INTO todos(project_id, local_id, title, body, column_key, rank, estimation_points, assignee_user_id, created_by_user_id, sprint_id, priority_key, created_at, updated_at, done_at, archived_at, due_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				newProjectID, localID, tExport.Title, tExport.Body, columnKey, tExport.Rank, estimationPoints, assigneeForSQL, createdByForSQL, sprintIDForSQL, priorityForSQL, createdAtMs, updatedAtMs, doneAtForInsert, archivedAtForInsert, importDueAtForInsert(tExport))
			if err != nil {
				return nil, fmt.Errorf("insert todo: %w", err)
			}

			// Get todo ID
			var todoID int64
			if err := tx.QueryRowContext(ctx, `SELECT id FROM todos WHERE project_id = ? AND local_id = ?`, newProjectID, localID).Scan(&todoID); err != nil {
				return nil, fmt.Errorf("get todo id: %w", err)
			}
			imported.record(i, tExport.LocalID, localID, todoID, true)
			if err := syncTodoAssetsTx(ctx, tx, newProjectID, todoID, tExport.Body, time.Now().UTC().UnixMilli()); err != nil {
				return nil, err
			}

			// Import tags
			if err := s.importTodoTags(ctx, tx, newProjectID, todoID, tExport.Tags, mode); err != nil {
				return nil, fmt.Errorf("import todo tags: %w", err)
			}
		}

		if err := writeImportedDrawingsTx(ctx, tx, newProjectID, imported, drawingRows); err != nil {
			return nil, err
		}

		// Import tags with remapped project_id
		for _, tagExport := range pExport.Tags {
			if err := s.importTag(ctx, tx, newProjectID, tagExport.Name, tagExport.Color, mode); err != nil {
				return nil, fmt.Errorf("import tag: %w", err)
			}
		}

		if err := bulkInsertLinks(ctx, tx, newProjectID, pExport.Links, imported, false); err != nil {
			return nil, fmt.Errorf("import links: %w", err)
		}
		if err := importCustomFieldsTx(ctx, tx, newProjectID, pExport, imported); err != nil {
			return nil, fmt.Errorf("import custom fields: %w", err)
		}

		// Copy mode: always write the wall block verbatim when present. The
		// target project was just created so there is no pre-existing wall
		// to merge with.
		if err := upsertWallForImportTx(ctx, tx, newProjectID, pExport.Wall, &result.Warnings, imported.storyResolver(ctx, tx, newProjectID, false)); err != nil {
			return nil, fmt.Errorf("import wall for project %q: %w", pExport.Name, err)
		}

		result.Created++
	}

	// Resolve every imported identity before policy membership is introduced. This prevents raw
	// numeric IDs from a foreign JSON/SBZ export from resolving solely because auto-join happened
	// to add a same-numbered local service account.
	var autoJoinActor *int64
	if actorID, ok := UserIDFromContext(ctx); ok {
		autoJoinActor = &actorID
	}
	for _, projectID := range autoJoinProjectIDs {
		if err := autoJoinServiceAccountsTx(ctx, tx, projectID, autoJoinActor, time.Now().UTC().UnixMilli()); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit: %w", err)
	}

	result.Imported = len(data.Projects)
	return result, nil
}

// importTodoTags imports tags for a todo and associates them
// For anonymous boards: creates board-scoped tags (project_id, no user_id)
// For authenticated boards: creates user-owned tags (user_id, no project_id)
// mode parameter kept for backward compatibility but not used
func (s *Store) importTodoTags(ctx context.Context, tx *sql.Tx, projectID, todoID int64, tagNames []string, mode Mode) error {
	// Check if project is anonymous temporary board
	p, err := getProjectTx(ctx, tx, projectID, s)
	if err != nil {
		return err
	}
	isAnonymousBoard := p.ExpiresAt != nil && p.CreatorUserID == nil

	// Get userID from context (importing user)
	userID, ok := UserIDFromContext(ctx)
	var userIDPtr *int64
	if !ok {
		if isAnonymousBoard {
			// Anonymous board: allow board-scoped tags without userID
			userIDPtr = nil
		} else {
			// For authenticated boards, try to get first user or skip tags
			enabled, err := authEnabledTx(ctx, tx)
			if err != nil {
				return err
			}
			if enabled {
				return fmt.Errorf("%w: userID required for tag import", ErrUnauthorized)
			}
			// Pre-bootstrap: use first user or skip
			if err := tx.QueryRowContext(ctx, `SELECT id FROM users WHERE is_service = 0 LIMIT 1`).Scan(&userID); err != nil {
				// No users - skip tags
				return nil
			}
			userIDPtr = &userID
		}
	} else {
		userIDPtr = &userID
	}

	// Normalize tags through the same CanonicalizeTag rules as todo create/update
	// (e.g. "make space" → "make-space"). Uncanonicalizable names fail import.
	tags, err := normalizeTags(tagNames)
	if err != nil {
		return err
	}

	// Use setTodoTags to handle both user-owned and board-scoped tags
	return setTodoTags(ctx, tx, projectID, todoID, userIDPtr, isAnonymousBoard, tags)
}

// importTag imports or updates a tag
// For anonymous boards: creates board-scoped tags (project_id, no user_id) with color in tags table
// For authenticated boards: creates user-owned tags (user_id, no project_id) and sets color preference
// mode parameter kept for backward compatibility but not used
func (s *Store) importTag(ctx context.Context, tx *sql.Tx, projectID int64, tagName string, color *string, mode Mode) error {
	// Check if project is anonymous temporary board
	p, err := getProjectTx(ctx, tx, projectID, s)
	if err != nil {
		return err
	}
	isAnonymousBoard := p.ExpiresAt != nil && p.CreatorUserID == nil

	// Get userID from context (importing user)
	userID, ok := UserIDFromContext(ctx)
	var userIDPtr *int64
	if !ok {
		if isAnonymousBoard {
			// Anonymous board: allow board-scoped tags without userID
			userIDPtr = nil
		} else {
			// For authenticated boards, try to get first user or skip
			enabled, err := authEnabledTx(ctx, tx)
			if err != nil {
				return err
			}
			if enabled {
				return fmt.Errorf("%w: userID required for tag import", ErrUnauthorized)
			}
			// Pre-bootstrap: use first user or skip
			if err := tx.QueryRowContext(ctx, `SELECT id FROM users WHERE is_service = 0 LIMIT 1`).Scan(&userID); err != nil {
				// No users - skip tag
				return nil
			}
			userIDPtr = &userID
		}
	} else {
		userIDPtr = &userID
	}

	// Normalize tag name through the same CanonicalizeTag rules as todo create/update.
	tags, err := normalizeTags([]string{tagName})
	if err != nil {
		return err
	}
	if len(tags) == 0 {
		return fmt.Errorf("%w: invalid tag name", ErrValidation)
	}
	tagName = tags[0]

	nowMs := time.Now().UTC().UnixMilli()
	var tagID int64

	if isAnonymousBoard {
		// Create or get board-scoped tag
		err := tx.QueryRowContext(ctx, `
SELECT id FROM tags WHERE project_id = ? AND name = ? AND user_id IS NULL`, projectID, tagName).Scan(&tagID)
		if err == sql.ErrNoRows {
			// Create board-scoped tag with color
			res, err := tx.ExecContext(ctx, `
INSERT INTO tags(user_id, project_id, name, created_at, color)
VALUES (NULL, ?, ?, ?, ?)`, projectID, tagName, nowMs, color)
			if err != nil {
				return fmt.Errorf("create board tag: %w", err)
			}
			tagID, err = res.LastInsertId()
			if err != nil {
				return fmt.Errorf("last insert id tag: %w", err)
			}
		} else if err != nil {
			return fmt.Errorf("get board tag: %w", err)
		} else if color != nil && *color != "" {
			// Update color if tag exists
			_, err = tx.ExecContext(ctx, `UPDATE tags SET color = ? WHERE id = ?`, *color, tagID)
			if err != nil {
				return fmt.Errorf("update board tag color: %w", err)
			}
		}
	} else {
		// Create or get user-owned tag
		if userIDPtr == nil {
			return fmt.Errorf("userID required for user-owned tags")
		}
		tagID, err = GetOrCreateTag(ctx, tx, *userIDPtr, tagName)
		if err != nil {
			return fmt.Errorf("get or create tag: %w", err)
		}

		// Set color preference if provided
		if color != nil && *color != "" {
			_, err = tx.ExecContext(ctx, `
INSERT INTO user_tag_colors(user_id, tag_id, color)
VALUES (?, ?, ?)
ON CONFLICT(user_id, tag_id) DO UPDATE SET color = excluded.color`, *userIDPtr, tagID, *color)
			if err != nil {
				return fmt.Errorf("set tag color preference: %w", err)
			}
		}
	}

	// Link tag to project via project_tags if not already linked
	_, err = tx.ExecContext(ctx, `
INSERT OR IGNORE INTO project_tags(project_id, tag_id, created_at)
VALUES (?, ?, ?)`, projectID, tagID, nowMs)
	if err != nil {
		return fmt.Errorf("link tag to project: %w", err)
	}

	return nil
}

// PreviewImport returns preview counts without executing (dry-run)
func (s *Store) PreviewImport(ctx context.Context, data *ExportData, mode Mode, importMode string) (*PreviewResult, error) {
	return s.previewImport(ctx, data, mode, importMode, false)
}

func (s *Store) previewImport(ctx context.Context, data *ExportData, mode Mode, importMode string, fromArchive bool) (*PreviewResult, error) {
	if err := requireBoardCreation(ctx, s.db); err != nil {
		return nil, err
	}
	// CRITICAL: Must use exact same resolution logic as import handlers
	// We'll use an in-memory resolver approach for safety
	result := &PreviewResult{Warnings: []string{}}

	// Validate JSON structure and version
	if err := validateBackupData(data, fromArchive); err != nil {
		if data != nil {
			log.Printf("PreviewImport: Version/archive validation failed for version %s: %v", data.Version, err)
		}
		return nil, err
	}
	if importMode == "replace" {
		if err := validateProjectReplaceScope(data); err != nil {
			return nil, err
		}
	}
	log.Printf("PreviewImport: mode=%s, importMode=%s, projects=%d", mode, importMode, len(data.Projects))

	// Validate scope compatibility
	if data.Scope == "full" && mode == ModeAnonymous {
		log.Printf("PreviewImport: Rejecting full scope into anonymous mode")
		return nil, fmt.Errorf("%w: cannot import full scope into anonymous mode", ErrValidation)
	}

	// Reject Replace All in anonymous mode
	if importMode == "replace" && mode == ModeAnonymous {
		log.Printf("PreviewImport: Rejecting replace mode in anonymous")
		return nil, fmt.Errorf("%w: Replace All is forbidden in anonymous mode", ErrValidation)
	}

	// Count projects in import
	result.Projects = len(data.Projects)
	log.Printf("PreviewImport: Counting %d projects", result.Projects)

	// Count todos and collect unknown status warnings (surfaced for preview)
	unknownStatusSeen := make(map[string]struct{})
	for _, p := range data.Projects {
		result.Todos += len(p.Todos)
		var validColumnKeys map[string]struct{}
		if len(p.WorkflowColumns) >= 2 {
			validColumnKeys = validColumnKeysFromWorkflowExport(p.WorkflowColumns)
		}
		for _, t := range p.Todos {
			warn := false
			if validColumnKeys != nil {
				warn = !statusResolvesInWorkflow(t.Status, validColumnKeys)
			} else {
				_, ok := ParseStatus(t.Status)
				warn = !ok && t.Status != ""
			}
			if warn && t.Status != "" {
				if _, seen := unknownStatusSeen[t.Status]; !seen {
					unknownStatusSeen[t.Status] = struct{}{}
					result.Warnings = append(result.Warnings, fmt.Sprintf("Unknown workflow column %q, defaulted to backlog", t.Status))
				}
			}
		}
	}
	log.Printf("PreviewImport: Counted %d todos", result.Todos)

	// Count unique tags
	tagSet := make(map[string]struct{})
	for _, p := range data.Projects {
		for _, tag := range p.Tags {
			tagSet[tag.Name] = struct{}{}
		}
	}
	result.Tags = len(tagSet)
	log.Printf("PreviewImport: Counted %d unique tags", result.Tags)

	// Count links
	for _, p := range data.Projects {
		result.Links += len(p.Links)
	}

	// For replace mode, count what will be deleted
	if importMode == "replace" {
		log.Printf("PreviewImport: Processing replace mode")
		// Anonymous mode doesn't support replace
		if mode != ModeAnonymous {
			whereClause, args, err := s.getExportableProjectsSelector(ctx, mode)
			if err != nil {
				log.Printf("PreviewImport: Error getting selector for replace: %v", err)
				return nil, err
			}

			whereClause, args, err = narrowReplaceSelector(data, whereClause, args)
			if err != nil {
				return nil, err
			}

			var count int
			if err := s.db.QueryRowContext(ctx, fmt.Sprintf(`SELECT COUNT(*) FROM projects WHERE (%s) AND import_batch_id IS NULL`, whereClause), args...).Scan(&count); err != nil {
				log.Printf("PreviewImport: Error counting projects to delete: %v", err)
				return nil, fmt.Errorf("count projects to delete: %w", err)
			}
			result.WillDelete = count
			log.Printf("PreviewImport: Will delete %d projects", count)
		}
	}

	// For merge mode, count what will be updated/created
	if importMode == "merge" {
		log.Printf("PreviewImport: Processing merge mode")
		// In anonymous mode, all projects will be created (no matching slugs in temp boards)
		if mode == ModeAnonymous {
			result.WillCreate = len(data.Projects)
			log.Printf("PreviewImport: Anonymous merge - will create %d projects", result.WillCreate)
		} else {
			// Authorization: fail preview if any target project would be unauthorized (same as import)
			userID, hasUser := UserIDFromContext(ctx)
			for _, p := range data.Projects {
				if p.Slug == "" {
					continue
				}
				var projectID int64
				var expiresAt sql.NullInt64
				if err := s.db.QueryRowContext(ctx, `SELECT id, expires_at FROM projects WHERE slug = ? AND import_batch_id IS NULL`, p.Slug).Scan(&projectID, &expiresAt); err == sql.ErrNoRows {
					continue
				} else if err != nil {
					return nil, fmt.Errorf("check project: %w", err)
				}
				if !expiresAt.Valid {
					if !hasUser {
						return nil, fmt.Errorf("%w: cannot merge into project %q: authentication required", ErrUnauthorized, p.Slug)
					}
					ok, err := s.userHasProjectRole(ctx, projectID, userID, RoleMaintainer)
					if err != nil {
						return nil, fmt.Errorf("check project role: %w", err)
					}
					if !ok {
						return nil, fmt.Errorf("%w: cannot merge into project %q: maintainer role required", ErrUnauthorized, p.Slug)
					}
				}
			}

			whereClause, args, err := s.getExportableProjectsSelector(ctx, mode)
			if err != nil {
				log.Printf("PreviewImport: Error getting selector for merge: %v", err)
				return nil, err
			}

			// Count existing projects that match slugs
			slugMap := make(map[string]bool)
			for _, p := range data.Projects {
				var exists bool
				if err := s.db.QueryRowContext(ctx, fmt.Sprintf(`
				SELECT EXISTS(SELECT 1 FROM projects WHERE slug = ? AND (%s))`, whereClause),
					append([]any{p.Slug}, args...)...).Scan(&exists); err != nil {
					return nil, fmt.Errorf("check project: %w", err)
				}
				if exists {
					result.WillUpdate++
					slugMap[p.Slug] = true
				} else {
					result.WillCreate++
				}
			}

			// Count todos that will be updated vs created
			for _, p := range data.Projects {
				// Get project ID if it exists
				var projectID sql.NullInt64
				if slugMap[p.Slug] {
					if err := s.db.QueryRowContext(ctx, fmt.Sprintf(`
					SELECT id FROM projects WHERE slug = ? AND (%s)`, whereClause),
						append([]any{p.Slug}, args...)...).Scan(&projectID); err != nil {
						return nil, fmt.Errorf("get project id: %w", err)
					}
				}

				for _, t := range p.Todos {
					if projectID.Valid {
						var exists bool
						if err := s.db.QueryRowContext(ctx, `
						SELECT EXISTS(SELECT 1 FROM todos WHERE project_id = ? AND local_id = ?)`,
							projectID.Int64, t.LocalID).Scan(&exists); err != nil {
							return nil, fmt.Errorf("check todo: %w", err)
						}
						if exists {
							result.WillUpdate++
						} else {
							result.WillCreate++
						}
					} else {
						result.WillCreate++
					}
				}
			}
		}
	}

	// For copy mode, everything is created
	if importMode == "copy" {
		log.Printf("PreviewImport: Processing copy mode")
		result.WillCreate = result.Projects
		for _, p := range data.Projects {
			result.WillCreate += len(p.Todos)
		}
		log.Printf("PreviewImport: Copy mode - will create %d items", result.WillCreate)
	}

	// Custom field rules the import enforces; after the merge role checks above.
	if err := s.validateImportCustomFieldsPreflight(ctx, data, mode, importMode); err != nil {
		return nil, err
	}

	log.Printf("PreviewImport: Returning preview - Projects:%d Todos:%d Tags:%d WillCreate:%d WillUpdate:%d WillDelete:%d",
		result.Projects, result.Todos, result.Tags, result.WillCreate, result.WillUpdate, result.WillDelete)
	return result, nil
}

func nonEmptyStrokes(strokes []DrawingStroke) []DrawingStroke {
	if len(strokes) == 0 {
		return nil
	}
	return strokes
}
