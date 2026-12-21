package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"regexp"
	"strings"
)

const (
	MaxNotesInkStrokes     = 1000
	MaxNotesInkBytes       = 512 * 1024
	maxNotesInkDimension   = 200000
	notesInkLayoutRevision = 1
	maxNotesInkLineCount   = 20001
)

var notesInkLimits = drawingLimits{maxBytes: MaxNotesInkBytes, maxStrokes: MaxNotesInkStrokes, maxDimension: maxNotesInkDimension}

type NotesInkChange struct {
	Present bool
	Data    json.RawMessage
}

func (c NotesInkChange) clears() bool {
	trimmed := bytes.TrimSpace(c.Data)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

const (
	NotesInkLayoutLiveMarkdown = "live-markdown"
	NotesInkLayoutPlainText    = "plain-text"
)

var notesInkFingerprintRe = regexp.MustCompile(`^fnv1a64:[0-9a-f]{16}$`)

type NotesInkReferenceGeometry struct {
	Width               float64 `json:"width"`
	Height              float64 `json:"height"`
	LineCount           int     `json:"lineCount"`
	GeometryFingerprint string  `json:"geometryFingerprint"`
}

type NotesInkLayout struct {
	Kind               string                    `json:"kind"`
	Revision           int                       `json:"revision"`
	ContentFingerprint string                    `json:"contentFingerprint"`
	Reference          NotesInkReferenceGeometry `json:"reference"`
}

// NotesInkDocument is deliberately separate from DrawingDocument. Version 1 uses
// Width/Height; version 2 uses Layout. The shared drawing document remains v1-only.
type NotesInkDocument struct {
	Version int             `json:"version"`
	Width   float64         `json:"width,omitempty"`
	Height  float64         `json:"height,omitempty"`
	Layout  *NotesInkLayout `json:"layout,omitempty"`
	Strokes []DrawingStroke `json:"strokes"`
}

type rawNotesInkV2 struct {
	Version int                `json:"version"`
	Layout  NotesInkLayout     `json:"layout"`
	Strokes []rawDrawingStroke `json:"strokes"`
}

func NotesInkContentFingerprint(body string) string {
	normalized := strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\r", "\n")
	h := fnv.New64a()
	_, _ = h.Write([]byte(normalized))
	return fmt.Sprintf("fnv1a64:%016x", h.Sum64())
}

func ParseNotesInkDocument(raw []byte) (NotesInkDocument, []byte, error) {
	if len(raw) == 0 || len(raw) > notesInkLimits.maxBytes*2 {
		return NotesInkDocument{}, nil, drawingError(ReasonDrawingTooLarge, "notes ink too large")
	}
	var envelope struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "invalid notes ink json")
	}
	if envelope.Version == 1 {
		drawing, canonical, err := parseDrawingDocumentWithLimits(raw, notesInkLimits)
		if err != nil {
			return NotesInkDocument{}, nil, err
		}
		return NotesInkDocument{Version: 1, Width: drawing.Width, Height: drawing.Height, Strokes: drawing.Strokes}, canonical, nil
	}
	if envelope.Version != 2 {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "unsupported notes ink version")
	}
	var in rawNotesInkV2
	if err := decodeStrict(raw, &in); err != nil {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "invalid notes ink json")
	}
	layout := in.Layout
	ref := layout.Reference
	if (layout.Kind != NotesInkLayoutLiveMarkdown && layout.Kind != NotesInkLayoutPlainText) ||
		layout.Revision != notesInkLayoutRevision || !notesInkFingerprintRe.MatchString(layout.ContentFingerprint) ||
		!notesInkFingerprintRe.MatchString(ref.GeometryFingerprint) {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "invalid notes ink layout identity")
	}
	if !finiteNumber(ref.Width) || !finiteNumber(ref.Height) || ref.Width <= 0 || ref.Height <= 0 ||
		ref.Width > notesInkLimits.maxDimension || ref.Height > notesInkLimits.maxDimension ||
		ref.LineCount < 1 || ref.LineCount > maxNotesInkLineCount {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "invalid notes ink reference geometry")
	}
	if len(in.Strokes) > notesInkLimits.maxStrokes {
		return NotesInkDocument{}, nil, drawingError(ReasonDrawingLimit, "too many strokes in notes ink")
	}
	doc := NotesInkDocument{Version: 2, Layout: &layout, Strokes: make([]DrawingStroke, 0, len(in.Strokes))}
	seen := make(map[string]struct{}, len(in.Strokes))
	for _, rawStroke := range in.Strokes {
		if rawStroke.Deleted {
			return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "unexpected stroke field")
		}
		stroke, err := validateRawStroke(rawStroke, strokeBounds{width: ref.Width, height: ref.Height})
		if err != nil {
			return NotesInkDocument{}, nil, err
		}
		if _, duplicate := seen[stroke.ID]; duplicate {
			return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "duplicate stroke id")
		}
		seen[stroke.ID] = struct{}{}
		doc.Strokes = append(doc.Strokes, stroke)
	}
	canonical, err := json.Marshal(doc)
	if err != nil {
		return NotesInkDocument{}, nil, fmt.Errorf("encode notes ink: %w", err)
	}
	if len(canonical) > notesInkLimits.maxBytes {
		return NotesInkDocument{}, nil, drawingError(ReasonDrawingTooLarge, "notes ink too large")
	}
	return doc, canonical, nil
}

func validateNotesInkBody(doc NotesInkDocument, body string) error {
	if doc.Version == 2 && doc.Layout != nil && doc.Layout.ContentFingerprint != NotesInkContentFingerprint(body) {
		return drawingError(ReasonNotesInkLayoutMismatch, "notes ink content identity does not match story notes")
	}
	return nil
}

func (s *Store) syncTodoNotesInkTx(ctx context.Context, tx *sql.Tx, projectID, todoID int64, body string, change NotesInkChange, nowMs int64) error {
	if !change.Present {
		return nil
	}
	if s.drawingsDisabled {
		return drawingError(ReasonDrawingsDisabled, "drawings are disabled")
	}
	if change.clears() {
		if _, err := tx.ExecContext(ctx, `DELETE FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID); err != nil {
			return fmt.Errorf("clear notes ink: %w", err)
		}
		return nil
	}
	doc, canonical, err := ParseNotesInkDocument(change.Data)
	if err != nil {
		return err
	}
	if err := validateNotesInkBody(doc, body); err != nil {
		return err
	}
	var existing string
	err = tx.QueryRowContext(ctx, `SELECT data FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID).Scan(&existing)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO todo_notes_ink (todo_id, project_id, data, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
			todoID, projectID, string(canonical), nowMs, nowMs); err != nil {
			return fmt.Errorf("insert notes ink: %w", err)
		}
		return nil
	case err != nil:
		return fmt.Errorf("load notes ink: %w", err)
	}
	if existing == string(canonical) {
		return nil
	}
	existingDoc, _, parseErr := ParseNotesInkDocument([]byte(existing))
	if parseErr != nil || existingDoc.Version != doc.Version {
		return drawingConflict(ReasonNotesInkVersionConflict, "notes ink format changed; reload before editing handwriting")
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE todo_notes_ink SET data = ?, version = version + 1, updated_at = ? WHERE todo_id = ? AND project_id = ?`,
		string(canonical), nowMs, todoID, projectID); err != nil {
		return fmt.Errorf("update notes ink: %w", err)
	}
	return nil
}

func todoNotesInkTx(ctx context.Context, tx *sql.Tx, projectID, todoID int64) (json.RawMessage, error) {
	var data string
	err := tx.QueryRowContext(ctx, `SELECT data FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load notes ink: %w", err)
	}
	return json.RawMessage(data), nil
}

func (s *Store) GetTodoNotesInkByLocalID(ctx context.Context, projectID, localID int64) (json.RawMessage, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, fmt.Errorf("begin notes ink: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var todoID int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM todos WHERE project_id = ? AND local_id = ?`, projectID, localID).Scan(&todoID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("load todo for notes ink: %w", err)
	}
	return todoNotesInkTx(ctx, tx, projectID, todoID)
}

func (s *Store) GetPublicTodoNotesInk(ctx context.Context, projectID int64, expectedSlug string, localID int64) (json.RawMessage, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, fmt.Errorf("begin public notes ink: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := loadEligiblePublicProjectTx(ctx, tx, projectID, expectedSlug); err != nil {
		return nil, err
	}
	var todoID int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM todos WHERE project_id = ? AND local_id = ? AND archived_at IS NULL`, projectID, localID).Scan(&todoID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("load public todo for notes ink: %w", err)
	}
	return todoNotesInkTx(ctx, tx, projectID, todoID)
}
