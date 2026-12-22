package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"scrumboy/internal/drawrefs"
	"scrumboy/internal/version"
)

type TodoDrawingExport struct {
	ID   string          `json:"id"`
	Data json.RawMessage `json:"data"`
}

func ExportHasDrawings(data *ExportData) bool {
	if data == nil {
		return false
	}
	for pi := range data.Projects {
		p := &data.Projects[pi]
		if p.Wall != nil && len(p.Wall.Drawings) > 0 {
			return true
		}
		for _, t := range p.Todos {
			if len(t.Drawings) > 0 || hasNotesInk(t) {
				return true
			}
		}
	}
	return false
}

func hasNotesInk(t TodoExport) bool {
	trimmed := bytes.TrimSpace(t.NotesInk)
	return len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null"))
}

func (s *Store) attachTodoNotesInkForExport(ctx context.Context, projectID int64, todos []Todo, exports []TodoExport) error {
	rows, err := s.db.QueryContext(ctx, `SELECT todo_id, data FROM todo_notes_ink WHERE project_id = ?`, projectID)
	if err != nil {
		return fmt.Errorf("export notes ink for project %d: %w", projectID, err)
	}
	byTodo := map[int64]string{}
	for rows.Next() {
		var todoID int64
		var data string
		if err := rows.Scan(&todoID, &data); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan export notes ink: %w", err)
		}
		byTodo[todoID] = data
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range exports {
		if i >= len(todos) {
			break
		}
		if data, ok := byTodo[todos[i].ID]; ok {
			exports[i].NotesInk = json.RawMessage(data)
		}
	}
	return nil
}

func (s *Store) attachTodoDrawingsForExport(ctx context.Context, projectID int64, todos []Todo, exports []TodoExport) error {
	if err := s.attachTodoNotesInkForExport(ctx, projectID, todos, exports); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, todo_id, data FROM todo_drawings WHERE project_id = ?`, projectID)
	if err != nil {
		return fmt.Errorf("export drawings for project %d: %w", projectID, err)
	}
	type row struct {
		todoID int64
		data   string
	}
	byID := map[string]row{}
	for rows.Next() {
		var id, data string
		var todoID int64
		if err := rows.Scan(&id, &todoID, &data); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan export drawing: %w", err)
		}
		byID[id] = row{todoID: todoID, data: data}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range exports {
		if i >= len(todos) {
			break
		}
		refs := drawrefs.Extract(exports[i].Body)
		if len(refs) == 0 {
			continue
		}
		out := make([]TodoDrawingExport, 0, len(refs))
		for _, id := range refs {
			r, ok := byID[id]
			if !ok || r.todoID != todos[i].ID {
				return fmt.Errorf("%w: story #%d references drawing %s, which does not exist; open and save the story to repair it before exporting", ErrValidation, exports[i].LocalID, id)
			}
			out = append(out, TodoDrawingExport{ID: id, Data: json.RawMessage(r.data)})
		}
		exports[i].Drawings = out
	}
	return nil
}

type pendingImportDrawing struct {
	id   string
	data []byte
}

func importDrawingRecords(t TodoExport) (map[string][]byte, error) {
	records := make(map[string][]byte, len(t.Drawings))
	for _, rec := range t.Drawings {
		if !drawrefs.IsDrawingID(rec.ID) {
			return nil, drawingError(ReasonInvalidDrawing, fmt.Sprintf("story %d has an invalid drawing id", t.LocalID))
		}
		_, canonical, err := ParseDrawingDocument(rec.Data)
		if err != nil {
			return nil, fmt.Errorf("story %d drawing %s: %w", t.LocalID, rec.ID, err)
		}
		if prev, dup := records[rec.ID]; dup {
			if string(prev) != string(canonical) {
				return nil, drawingError(ReasonConflictingDrawingRecord, fmt.Sprintf("story %d has conflicting records for drawing %s", t.LocalID, rec.ID))
			}
			continue
		}
		records[rec.ID] = canonical
	}
	return records, nil
}

func validateTodoExportDrawings(t TodoExport) (bool, error) {
	inkMatchedBody := false
	if hasNotesInk(t) {
		doc, _, err := ParseNotesInkDocument(t.NotesInk)
		if err != nil {
			return false, fmt.Errorf("story %d notes ink: %w", t.LocalID, err)
		}
		if doc.Version == 2 && doc.Layout != nil {
			inkMatchedBody = doc.Layout.ContentFingerprint == NotesInkContentFingerprint(t.Body)
		}
	}
	records, err := importDrawingRecords(t)
	if err != nil {
		return false, err
	}
	refs := drawrefs.Extract(t.Body)
	if len(refs) > MaxDrawingsPerTodo {
		return false, drawingError(ReasonDrawingLimit, fmt.Sprintf("story %d references too many drawings", t.LocalID))
	}
	total := 0
	for _, id := range refs {
		data, ok := records[id]
		if !ok {
			return false, drawingError(ReasonUnresolvedDrawingReference, fmt.Sprintf("story %d references drawing %s, which the backup does not contain", t.LocalID, id))
		}
		total += len(data)
	}
	if total > MaxStoredDrawingBytesPerTodo {
		return false, drawingError(ReasonDrawingTooLarge, fmt.Sprintf("story %d drawings exceed the stored budget", t.LocalID))
	}
	return inkMatchedBody, nil
}

func validateBackupDrawings(data *ExportData, fromArchive bool) error {
	drawingsAllowed := fromArchive && version.ArchiveSupportsDrawings(data.Version)
	for _, p := range data.Projects {
		if p.Wall != nil && (p.Wall.DrawingsPresent || len(p.Wall.Drawings) > 0) {
			if !drawingsAllowed {
				return fmt.Errorf("%w: format %s project %q contains wall drawings; drawings require a %s .sbz archive", ErrValidation, data.Version, p.Name, version.ArchiveExportFormatVersion)
			}
			if _, err := ValidateWallDrawingsForImport(p.Wall.Drawings); err != nil {
				return fmt.Errorf("project %q wall drawings: %w", p.Name, err)
			}
		}
		for ti := range p.Todos {
			t := &p.Todos[ti]
			if (t.DrawingsPresent || len(t.Drawings) > 0 || t.NotesInkPresent || len(t.NotesInk) > 0) && !drawingsAllowed {
				return fmt.Errorf("%w: format %s story %d contains drawings; drawings require a %s .sbz archive", ErrValidation, data.Version, t.LocalID, version.ArchiveExportFormatVersion)
			}
			matched, err := validateTodoExportDrawings(*t)
			if err != nil {
				return err
			}
			t.NotesInkMatchedOriginalBody = matched
		}
	}
	return nil
}

func projectSlugTx(ctx context.Context, tx *sql.Tx, projectID int64) (string, error) {
	var slug string
	if err := tx.QueryRowContext(ctx, `SELECT slug FROM projects WHERE id = ?`, projectID).Scan(&slug); err != nil {
		return "", fmt.Errorf("load project slug: %w", err)
	}
	return slug, nil
}

type importDrawingPlan struct {
	rows [][]pendingImportDrawing
	ink  [][]byte
}

func planImportDrawingsTx(ctx context.Context, tx *sql.Tx, projectID int64, todos []TodoExport) ([]TodoExport, importDrawingPlan, error) {
	plan := importDrawingPlan{rows: make([][]pendingImportDrawing, len(todos)), ink: make([][]byte, len(todos))}
	needs := false
	for _, t := range todos {
		if len(t.Drawings) > 0 || hasNotesInk(t) || len(drawrefs.Extract(t.Body)) > 0 {
			needs = true
			break
		}
	}
	if !needs {
		return todos, plan, nil
	}
	slug, err := projectSlugTx(ctx, tx, projectID)
	if err != nil {
		return nil, plan, err
	}
	rows := plan.rows
	out := make([]TodoExport, len(todos))
	copy(out, todos)
	for i := range out {
		// Archive validation recorded whether v2 ink matched the original body before any
		// resource remapping. Revalidate structure and budgets here, but never infer compatibility
		// from the remapped body: stale ink must remain stale and recoverable.
		if _, err := validateTodoExportDrawings(out[i]); err != nil {
			return nil, plan, err
		}
		refs := drawrefs.Extract(out[i].Body)
		if len(refs) > 0 {
			records, err := importDrawingRecords(out[i])
			if err != nil {
				return nil, plan, err
			}
			mapping := make(map[string]string, len(refs))
			for _, id := range refs {
				fresh := drawrefs.NewID()
				mapping[id] = fresh
				rows[i] = append(rows[i], pendingImportDrawing{id: fresh, data: records[id]})
			}
			body, err := drawrefs.Remap(out[i].Body, mapping, slug)
			if err != nil {
				if errors.Is(err, drawrefs.ErrRemapInvariant) || errors.Is(err, drawrefs.ErrTooManyReferences) || errors.Is(err, drawrefs.ErrNoteTooLarge) || errors.Is(err, drawrefs.ErrInvalidMapping) {
					return nil, plan, drawingError(ReasonUnresolvedDrawingReference, fmt.Sprintf("story %d drawings could not be remapped: %v", out[i].LocalID, err))
				}
				return nil, plan, err
			}
			out[i].Body = body
			out[i].Drawings = nil
		}
		if hasNotesInk(out[i]) {
			doc, canonical, err := ParseNotesInkDocument(out[i].NotesInk)
			if err != nil {
				return nil, plan, err
			}
			if doc.Version == 2 && doc.Layout != nil && out[i].NotesInkMatchedOriginalBody && doc.Layout.ContentFingerprint != NotesInkContentFingerprint(out[i].Body) {
				doc.Layout.ContentFingerprint = NotesInkContentFingerprint(out[i].Body)
				doc.Layout.Responsive = nil
				canonical, err = json.Marshal(doc)
				if err != nil {
					return nil, plan, fmt.Errorf("encode imported notes ink: %w", err)
				}
				if len(canonical) > MaxNotesInkBytes {
					return nil, plan, drawingError(ReasonDrawingTooLarge, "imported notes ink is too large")
				}
			}
			plan.ink[i] = canonical
		}
	}
	return out, plan, nil
}

func writeImportedDrawingsTx(ctx context.Context, tx *sql.Tx, projectID int64, imported *importedTodos, plan importDrawingPlan) error {
	nowMs := time.Now().UTC().UnixMilli()
	rows := plan.rows
	for i, todoID := range imported.todoIDs {
		if todoID == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM todo_drawings WHERE todo_id = ? AND project_id = ?`, todoID, projectID); err != nil {
			return fmt.Errorf("clear imported story drawings: %w", err)
		}
		if i < len(plan.ink) && len(plan.ink[i]) > 0 {
			if _, err := tx.ExecContext(ctx, `DELETE FROM todo_notes_ink WHERE todo_id = ? AND project_id = ?`, todoID, projectID); err != nil {
				return fmt.Errorf("clear imported story notes ink: %w", err)
			}
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO todo_notes_ink (todo_id, project_id, data, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
				todoID, projectID, string(plan.ink[i]), nowMs, nowMs); err != nil {
				return fmt.Errorf("insert imported notes ink: %w", err)
			}
		}
		if i >= len(rows) {
			continue
		}
		for _, d := range rows[i] {
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO todo_drawings (id, todo_id, project_id, data, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`,
				d.id, todoID, projectID, string(d.data), nowMs, nowMs); err != nil {
				return fmt.Errorf("insert imported drawing: %w", err)
			}
		}
	}
	return nil
}
