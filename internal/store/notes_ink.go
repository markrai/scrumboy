package store

import (
	"bytes"
	"context"
	"crypto/sha256"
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
	notesInkLayoutRevision = 5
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
var notesInkIdentityRe = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func NotesInkIdentity(raw []byte) string {
	return fmt.Sprintf("sha256:%x", sha256.Sum256(raw))
}

type notesInkExpected struct {
	identity  string
	canonical []byte
}

func (e notesInkExpected) matches(raw, canonical []byte) bool {
	if e.identity != "" {
		return e.identity == NotesInkIdentity(raw)
	}
	return bytes.Equal(e.canonical, canonical)
}

func parseNotesInkExpected(raw []byte) (notesInkExpected, error) {
	var identity string
	if err := json.Unmarshal(raw, &identity); err == nil && notesInkIdentityRe.MatchString(identity) {
		return notesInkExpected{identity: identity}, nil
	}
	_, canonical, err := ParseNotesInkDocument(raw)
	if err != nil {
		return notesInkExpected{}, err
	}
	return notesInkExpected{canonical: canonical}, nil
}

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
	Reference          NotesInkReferenceGeometry  `json:"reference"`
	Responsive         *NotesInkResponsiveGeometry `json:"responsive,omitempty"`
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

type NotesInkResponsiveLine struct {
	From   int       `json:"from"`
	Top    float64   `json:"top"`
	Bottom float64   `json:"bottom"`
	Carets []float64 `json:"carets"`
}

type NotesInkResponsiveGeometry struct {
	Version int                      `json:"version"`
	Lines   []NotesInkResponsiveLine `json:"lines"`
}

type rawNotesInkLayout struct {
	Kind               string                    `json:"kind"`
	Revision           int                       `json:"revision"`
	ContentFingerprint string                    `json:"contentFingerprint"`
	Reference          NotesInkReferenceGeometry `json:"reference"`
	Responsive         json.RawMessage           `json:"responsive"`
}

func parseNotesInkResponsiveGeometry(raw json.RawMessage, ref NotesInkReferenceGeometry) (*NotesInkResponsiveGeometry, error) {
	invalid := drawingError(ReasonInvalidDrawing, "invalid responsive notes ink geometry")
	var in struct {
		Version int `json:"version"`
		Lines []struct {
			From   *int       `json:"from"`
			Top    *float64   `json:"top"`
			Bottom *float64   `json:"bottom"`
			Carets []*float64 `json:"carets"`
		} `json:"lines"`
	}
	if err := decodeStrict(raw, &in); err != nil || in.Version != 1 ||
		len(in.Lines) == 0 || len(in.Lines) > 256 || len(in.Lines) > ref.LineCount {
		return nil, invalid
	}
	out := &NotesInkResponsiveGeometry{Version: 1, Lines: make([]NotesInkResponsiveLine, 0, len(in.Lines))}
	end := -1
	bottom := 0.0
	for _, line := range in.Lines {
		if line.From == nil || line.Top == nil || line.Bottom == nil ||
			*line.From < 0 || *line.From > 512 || *line.From <= end ||
			!finiteNumber(*line.Top) || !finiteNumber(*line.Bottom) ||
			*line.Top < bottom || *line.Bottom <= *line.Top || *line.Bottom > ref.Height ||
			len(line.Carets) < 2 || len(line.Carets) > 513 {
			return nil, invalid
		}
		carets := make([]float64, 0, len(line.Carets))
		for _, x := range line.Carets {
			if x == nil || !finiteNumber(*x) || *x < 0 || *x > ref.Width ||
				(len(carets) > 0 && *x <= carets[len(carets)-1]) {
				return nil, invalid
			}
			carets = append(carets, *x)
		}
		end = *line.From + len(carets) - 1
		bottom = *line.Bottom
		if end > 512 {
			return nil, invalid
		}
		out.Lines = append(out.Lines, NotesInkResponsiveLine{From: *line.From, Top: *line.Top, Bottom: *line.Bottom, Carets: carets})
	}
	return out, nil
}

type rawNotesInkV2 struct {
	Version int                  `json:"version"`
	Layout  rawNotesInkLayout    `json:"layout"`
	Strokes *[]rawNotesInkStroke `json:"strokes"`
}

type rawNotesInkStroke struct {
	ID        string      `json:"id"`
	Tool      string      `json:"tool"`
	Color     string      `json:"color"`
	Size      float64     `json:"size"`
	Opacity   *float64    `json:"opacity"`
	Points    [][]float64 `json:"points"`
	CreatedAt *int64      `json:"createdAt"`
	By        *int64      `json:"by,omitempty"`
	Deleted   *bool       `json:"deleted,omitempty"`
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
	layout := NotesInkLayout{Kind: in.Layout.Kind, Revision: in.Layout.Revision, ContentFingerprint: in.Layout.ContentFingerprint, Reference: in.Layout.Reference}
	ref := layout.Reference
	if (layout.Kind != NotesInkLayoutLiveMarkdown && layout.Kind != NotesInkLayoutPlainText) ||
		layout.Revision < 1 || layout.Revision > notesInkLayoutRevision || !notesInkFingerprintRe.MatchString(layout.ContentFingerprint) ||
		!notesInkFingerprintRe.MatchString(ref.GeometryFingerprint) {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "invalid notes ink layout identity")
	}
	if !finiteNumber(ref.Width) || !finiteNumber(ref.Height) || ref.Width <= 0 || ref.Height <= 0 ||
		ref.Width > notesInkLimits.maxDimension || ref.Height > notesInkLimits.maxDimension ||
		ref.LineCount < 1 || ref.LineCount > maxNotesInkLineCount {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "invalid notes ink reference geometry")
	}
	if len(in.Layout.Responsive) > 0 {
		if layout.Revision != notesInkLayoutRevision {
			return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "unsupported responsive notes ink revision")
		}
		proof, err := parseNotesInkResponsiveGeometry(in.Layout.Responsive, ref)
		if err != nil {
			return NotesInkDocument{}, nil, err
		}
		layout.Responsive = proof
	}
	if in.Strokes == nil {
		return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "missing notes ink strokes")
	}
	if len(*in.Strokes) > notesInkLimits.maxStrokes {
		return NotesInkDocument{}, nil, drawingError(ReasonDrawingLimit, "too many strokes in notes ink")
	}
	doc := NotesInkDocument{Version: 2, Layout: &layout, Strokes: make([]DrawingStroke, 0, len(*in.Strokes))}
	seen := make(map[string]struct{}, len(*in.Strokes))
	for _, rawStroke := range *in.Strokes {
		if rawStroke.Opacity == nil || rawStroke.CreatedAt == nil || rawStroke.Deleted != nil {
			return NotesInkDocument{}, nil, drawingError(ReasonInvalidDrawing, "missing or unexpected stroke field")
		}
		stroke, err := validateRawStroke(rawDrawingStroke{
			ID: rawStroke.ID, Tool: rawStroke.Tool, Color: rawStroke.Color, Size: rawStroke.Size,
			Opacity: *rawStroke.Opacity, Points: rawStroke.Points, CreatedAt: *rawStroke.CreatedAt, By: rawStroke.By,
		}, strokeBounds{width: ref.Width, height: ref.Height})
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

var notesInkResponsiveProse = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9 ,.!?;:'()-]*$`)

func notesInkResponsiveMatchesBody(proof *NotesInkResponsiveGeometry, body string) bool {
	body = strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\r", "\n")
	if len(body) > 512 {
		return false
	}
	lengths := make(map[int]int)
	from := 0
	for _, line := range strings.Split(body, "\n") {
		if line != "" && !notesInkResponsiveProse.MatchString(line) {
			return false
		}
		lengths[from] = len(line)
		from += len(line) + 1
	}
	for _, line := range proof.Lines {
		length, ok := lengths[line.From]
		if !ok || length != len(line.Carets)-1 {
			return false
		}
	}
	return true
}

func validateNotesInkBody(doc NotesInkDocument, body string) error {
	if doc.Version == 2 && doc.Layout != nil && doc.Layout.ContentFingerprint != NotesInkContentFingerprint(body) {
		return drawingError(ReasonNotesInkLayoutMismatch, "notes ink content identity does not match story notes")
	}
	if doc.Version == 2 && doc.Layout != nil && doc.Layout.Responsive != nil &&
		!notesInkResponsiveMatchesBody(doc.Layout.Responsive, body) {
		return drawingError(ReasonNotesInkLayoutMismatch, "responsive notes ink does not match story notes")
	}
	return nil
}

func parseNotesInkClearRequest(raw []byte) (notesInkExpected, bool, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return notesInkExpected{}, false, nil
	}
	expected, ok := fields["clear"]
	if !ok {
		return notesInkExpected{}, false, nil
	}
	if len(fields) != 1 {
		return notesInkExpected{}, true, drawingError(ReasonInvalidDrawing, "invalid notes ink clear request")
	}
	identity, err := parseNotesInkExpected(expected)
	if err != nil {
		return notesInkExpected{}, true, drawingError(ReasonInvalidDrawing, "invalid notes ink clear identity")
	}
	return identity, true, nil
}

func parseNotesInkReplaceRequest(raw []byte) (expected notesInkExpected, documentCanonical []byte, requested bool, err error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return notesInkExpected{}, nil, false, nil
	}
	replaceRaw, ok := fields["replace"]
	if !ok {
		return notesInkExpected{}, nil, false, nil
	}
	if len(fields) != 1 {
		return notesInkExpected{}, nil, true, drawingError(ReasonInvalidDrawing, "invalid notes ink replace request")
	}
	var replaceFields map[string]json.RawMessage
	if err := json.Unmarshal(replaceRaw, &replaceFields); err != nil || len(replaceFields) != 2 {
		return notesInkExpected{}, nil, true, drawingError(ReasonInvalidDrawing, "invalid notes ink replace request")
	}
	expectedRaw, expectedOK := replaceFields["expected"]
	documentRaw, documentOK := replaceFields["document"]
	if !expectedOK || !documentOK {
		return notesInkExpected{}, nil, true, drawingError(ReasonInvalidDrawing, "invalid notes ink replace request")
	}
	expected, err = parseNotesInkExpected(expectedRaw)
	if err != nil {
		return notesInkExpected{}, nil, true, drawingError(ReasonInvalidDrawing, "invalid notes ink replace identity")
	}
	documentDoc, documentCanonical, err := ParseNotesInkDocument(documentRaw)
	if err != nil {
		return notesInkExpected{}, nil, true, err
	}
	if len(documentDoc.Strokes) == 0 {
		return notesInkExpected{}, nil, true, drawingError(ReasonInvalidDrawing, "notes ink replacement cannot be empty")
	}
	return expected, documentCanonical, true, nil
}

func (s *Store) syncTodoNotesInkTx(ctx context.Context, tx *sql.Tx, projectID, todoID int64, body string, change NotesInkChange, nowMs int64) error {
	if !change.Present {
		return nil
	}
	if s.drawingsDisabled {
		return drawingError(ReasonDrawingsDisabled, "drawings are disabled")
	}
	var existing string
	existingErr := tx.QueryRowContext(ctx, `SELECT data FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID).Scan(&existing)
	if existingErr != nil && !errors.Is(existingErr, sql.ErrNoRows) {
		return fmt.Errorf("load notes ink: %w", existingErr)
	}
	exists := existingErr == nil
	if change.clears() {
		if !exists {
			return nil
		}
		existingDoc, _, parseErr := ParseNotesInkDocument([]byte(existing))
		// JSON null is the legacy v1 clear operation. It cannot prove that a client
		// understood v2 or a future document, so preserve those bytes.
		if parseErr != nil || existingDoc.Version != 1 {
			return drawingConflict(ReasonNotesInkVersionConflict, "explicit clear did not identify the stored notes ink format")
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID); err != nil {
			return fmt.Errorf("clear notes ink: %w", err)
		}
		return nil
	}
	expectedClear, clearRequested, clearErr := parseNotesInkClearRequest(change.Data)
	if clearErr != nil {
		return clearErr
	}
	if clearRequested {
		if !exists {
			return drawingConflict(ReasonNotesInkVersionConflict, "notes ink changed before it could be cleared")
		}
		_, existingCanonical, parseErr := ParseNotesInkDocument([]byte(existing))
		if parseErr != nil || !expectedClear.matches([]byte(existing), existingCanonical) {
			return drawingConflict(ReasonNotesInkVersionConflict, "notes ink changed before it could be cleared")
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID); err != nil {
			return fmt.Errorf("clear notes ink: %w", err)
		}
		return nil
	}
	expectedReplace, replacement, replaceRequested, replaceErr := parseNotesInkReplaceRequest(change.Data)
	if replaceErr != nil {
		return replaceErr
	}
	if replaceRequested {
		if !exists {
			return drawingConflict(ReasonNotesInkVersionConflict, "notes ink changed before it could be replaced")
		}
		existingDoc, existingCanonical, parseErr := ParseNotesInkDocument([]byte(existing))
		if parseErr != nil || !expectedReplace.matches([]byte(existing), existingCanonical) {
			return drawingConflict(ReasonNotesInkVersionConflict, "notes ink changed before it could be replaced")
		}
		doc, _, parseErr := ParseNotesInkDocument(replacement)
		if parseErr != nil {
			return parseErr
		}
		if existingDoc.Version != doc.Version && !(existingDoc.Version == 1 && doc.Version == 2) {
			return drawingConflict(ReasonNotesInkVersionConflict, "notes ink format cannot be downgraded by replacement")
		}
		if err := validateNotesInkBody(doc, body); err != nil {
			return err
		}
		if bytes.Equal(existingCanonical, replacement) {
			return nil
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE todo_notes_ink SET data = ?, version = version + 1, updated_at = ? WHERE todo_id = ? AND project_id = ?`,
			string(replacement), nowMs, todoID, projectID); err != nil {
			return fmt.Errorf("replace notes ink: %w", err)
		}
		return nil
	}
	doc, canonical, err := ParseNotesInkDocument(change.Data)
	if err != nil {
		return err
	}
	if !exists {
		if len(doc.Strokes) == 0 {
			return nil
		}
		if err := validateNotesInkBody(doc, body); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO todo_notes_ink (todo_id, project_id, data, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
			todoID, projectID, string(canonical), nowMs, nowMs); err != nil {
			return fmt.Errorf("insert notes ink: %w", err)
		}
		return nil
	}
	existingDoc, existingCanonical, parseErr := ParseNotesInkDocument([]byte(existing))
	if parseErr != nil {
		return drawingConflict(ReasonNotesInkVersionConflict, "notes ink format changed; reload before editing handwriting")
	}
	if len(doc.Strokes) == 0 {
		return drawingConflict(ReasonNotesInkVersionConflict, "empty notes ink cannot replace stored handwriting without a clear identity")
	}
	if err := validateNotesInkBody(doc, body); err != nil {
		return err
	}
	if bytes.Equal(existingCanonical, canonical) {
		return nil
	}
	if existingDoc.Version != doc.Version || existingDoc.Version == 2 {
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
