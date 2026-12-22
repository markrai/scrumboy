package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"scrumboy/internal/drawrefs"
	"scrumboy/internal/version"
)

func notesInkDoc(strokes int, color string) json.RawMessage {
	var parts []string
	for i := 0; i < strokes; i++ {
		parts = append(parts, fmt.Sprintf(`{"id":"i%d","tool":"pen","color":"%s","size":3,"opacity":1,"points":[[12,40,0.5],[300,900,0.5]],"createdAt":%d}`, i, color, i+1))
	}
	return json.RawMessage(`{"version":1,"width":640,"height":1200,"strokes":[` + strings.Join(parts, ",") + `]}`)
}

func notesInkV2Doc(body, kind string, strokes int) json.RawMessage {
	parts := make([]string, 0, strokes)
	for i := 0; i < strokes; i++ {
		parts = append(parts, fmt.Sprintf(`{"id":"v%d","tool":"pen","color":"#2563eb","size":3,"opacity":1,"points":[[12,40,0.5],[300,900,0.5]],"createdAt":%d}`, i, i+1))
	}
	return json.RawMessage(fmt.Sprintf(
		`{"version":2,"layout":{"kind":%q,"revision":1,"contentFingerprint":%q,"reference":{"width":640,"height":1200,"lineCount":%d,"geometryFingerprint":"fnv1a64:0123456789abcdef"}},"strokes":[%s]}`,
		kind, NotesInkContentFingerprint(body), strings.Count(strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\r", "\n"), "\n")+1, strings.Join(parts, ","),
	))
}

func setInk(raw json.RawMessage) NotesInkChange { return NotesInkChange{Present: true, Data: raw} }

func notesInkReplace(t *testing.T, expected, document json.RawMessage) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"replace": map[string]json.RawMessage{"expected": expected, "document": document},
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func inkRow(t *testing.T, st *Store, todoID int64) (string, int64, bool) {
	t.Helper()
	var data string
	var v int64
	err := st.db.QueryRow(`SELECT data, version FROM todo_notes_ink WHERE todo_id = ?`, todoID).Scan(&data, &v)
	if err != nil {
		return "", 0, false
	}
	return data, v, true
}

func keepUpdate(title, body string) UpdateTodoInput {
	return UpdateTodoInput{Title: title, Body: body, KeepTags: true, KeepEstimationPoints: true, KeepAssigneeUserID: true}
}

func TestNotesInkCreateWithoutMarkdownReferenceAndReload(t *testing.T) {
	st, _, ctx, p := setupDrawingStore(t)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", Body: "", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(notesInkDoc(2, "#e11d48"))}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if _, v, ok := inkRow(t, st, todo.ID); !ok || v != 1 {
		t.Fatalf("ink row missing (v=%d)", v)
	}
	raw, err := st.GetTodoNotesInkByLocalID(ctx, p.ID, todo.LocalID)
	if err != nil {
		t.Fatal(err)
	}
	var doc DrawingDocument
	if err := json.Unmarshal(raw, &doc); err != nil || len(doc.Strokes) != 2 || doc.Height != 1200 {
		t.Fatalf("doc=%+v err=%v", doc, err)
	}
}

func TestNotesInkV2ValidatesLayoutIdentityAndRoundTrips(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	body := "# Heading\r\n\r\n**formatted**"
	doc := notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 2)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "V2", Body: body, ColumnKey: DefaultColumnBacklog, NotesInk: setInk(doc)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := st.GetTodoNotesInkByLocalID(ctx, p.ID, todo.LocalID)
	if err != nil {
		t.Fatal(err)
	}
	parsed, _, err := ParseNotesInkDocument(raw)
	if err != nil || parsed.Version != 2 || parsed.Layout == nil || parsed.Layout.Kind != NotesInkLayoutLiveMarkdown || len(parsed.Strokes) != 2 {
		t.Fatalf("parsed=%+v err=%v", parsed, err)
	}
	bad := keepUpdate("V2", body+" edited")
	bad.NotesInk = setInk(doc)
	_, err = st.UpdateTodo(ctx, todo.ID, bad, ModeFull)
	requireReason(t, err, ReasonNotesInkLayoutMismatch)
	var storedBody string
	if err := db.QueryRow(`SELECT body FROM todos WHERE id = ?`, todo.ID).Scan(&storedBody); err != nil || storedBody != body {
		t.Fatalf("body=%q err=%v", storedBody, err)
	}
}

func TestNotesInkUnknownVersionAndDowngradeArePreserved(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	body := "stable"
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "V2", Body: body, ColumnKey: DefaultColumnBacklog, NotesInk: setInk(notesInkV2Doc(body, NotesInkLayoutPlainText, 1))}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	downgrade := keepUpdate("V2", body)
	downgrade.NotesInk = setInk(notesInkDoc(1, "#112233"))
	_, err = st.UpdateTodo(ctx, todo.ID, downgrade, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, _ := inkRow(t, st, todo.ID); !strings.Contains(raw, `"version":2`) {
		t.Fatalf("downgrade replaced v2: %s", raw)
	}

	unknown := `{"version":99,"future":{"anchor":"kept"}}`
	if _, err := db.Exec(`UPDATE todo_notes_ink SET data = ? WHERE todo_id = ?`, unknown, todo.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateTodo(ctx, todo.ID, keepUpdate("text only", body+" changed"), ModeFull); err != nil {
		t.Fatal(err)
	}
	if raw, _, _ := inkRow(t, st, todo.ID); raw != unknown {
		t.Fatalf("text-only save rewrote unknown version: %s", raw)
	}
	overwrite := keepUpdate("overwrite", body+" changed")
	overwrite.NotesInk = setInk(notesInkDoc(1, "#112233"))
	_, err = st.UpdateTodo(ctx, todo.ID, overwrite, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, _ := inkRow(t, st, todo.ID); raw != unknown {
		t.Fatalf("rejected overwrite changed unknown version: %s", raw)
	}
}

func TestNotesInkConditionalUpgradeFromV1(t *testing.T) {
	st, _, ctx, p := setupDrawingStore(t)
	body := "Legacy text"
	legacy := notesInkDoc(1, "#112233")
	current := notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 2)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "Legacy", Body: body, ColumnKey: DefaultColumnBacklog, NotesInk: setInk(legacy)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	update := keepUpdate("Legacy", body)
	update.NotesInk = setInk(current)
	_, err = st.UpdateTodo(ctx, todo.ID, update, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)

	update.NotesInk = setInk(notesInkReplace(t, notesInkDoc(1, "#445566"), current))
	_, err = st.UpdateTodo(ctx, todo.ID, update, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)

	update.NotesInk = setInk(notesInkReplace(t, legacy, current))
	if _, err := st.UpdateTodo(ctx, todo.ID, update, ModeFull); err != nil {
		t.Fatal(err)
	}
	stored, _, ok := inkRow(t, st, todo.ID)
	if !ok || !strings.Contains(stored, `"version":2`) {
		t.Fatalf("upgrade was not stored: %s", stored)
	}

	update.NotesInk = setInk(notesInkReplace(t, current, legacy))
	_, err = st.UpdateTodo(ctx, todo.ID, update, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	update.NotesInk = setInk(notesInkReplace(t, legacy, current))
	_, err = st.UpdateTodo(ctx, todo.ID, update, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, _ := inkRow(t, st, todo.ID); raw != stored {
		t.Fatal("rejected replacement changed upgraded notes ink")
	}
}

func TestNotesInkClearRequiresKnowledgeOfStoredFormat(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	body := "stable"
	v2 := notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 1)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "V2", Body: body, ColumnKey: DefaultColumnBacklog, NotesInk: setInk(v2)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	legacyNull := keepUpdate("V2", body)
	legacyNull.NotesInk = NotesInkChange{Present: true, Data: json.RawMessage("null")}
	_, err = st.UpdateTodo(ctx, todo.ID, legacyNull, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, ok := inkRow(t, st, todo.ID); !ok || !strings.Contains(raw, `"version":2`) {
		t.Fatalf("legacy null removed v2 ink: %s", raw)
	}

	authorizedRaw, err := json.Marshal(map[string]json.RawMessage{"clear": v2})
	if err != nil {
		t.Fatal(err)
	}
	concurrentDoc := notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 2)
	concurrent := keepUpdate("V2", body)
	concurrent.NotesInk = setInk(notesInkReplace(t, v2, concurrentDoc))
	if _, err := st.UpdateTodo(ctx, todo.ID, concurrent, ModeFull); err != nil {
		t.Fatal(err)
	}
	authorized := keepUpdate("V2", body)
	authorized.NotesInk = setInk(authorizedRaw)
	_, err = st.UpdateTodo(ctx, todo.ID, authorized, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, ok := inkRow(t, st, todo.ID); !ok || !strings.Contains(raw, `"id":"v1"`) {
		t.Fatalf("stale clear removed concurrent ink: %s", raw)
	}

	replacementDoc := notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 3)
	staleReplace := keepUpdate("V2", body)
	staleReplace.NotesInk = setInk(notesInkReplace(t, v2, replacementDoc))
	_, err = st.UpdateTodo(ctx, todo.ID, staleReplace, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, ok := inkRow(t, st, todo.ID); !ok || !strings.Contains(raw, `"id":"v1"`) || strings.Contains(raw, `"id":"v2"`) {
		t.Fatalf("stale replacement changed concurrent ink: %s", raw)
	}

	currentReplace := keepUpdate("V2", body)
	currentReplace.NotesInk = setInk(notesInkReplace(t, concurrentDoc, replacementDoc))
	if _, err := st.UpdateTodo(ctx, todo.ID, currentReplace, ModeFull); err != nil {
		t.Fatal(err)
	}
	if raw, _, ok := inkRow(t, st, todo.ID); !ok || !strings.Contains(raw, `"id":"v2"`) {
		t.Fatalf("format-aware replacement was not stored: %s", raw)
	}

	currentClear, err := json.Marshal(map[string]json.RawMessage{"clear": replacementDoc})
	if err != nil {
		t.Fatal(err)
	}
	authorized.NotesInk = setInk(currentClear)
	if _, err := st.UpdateTodo(ctx, todo.ID, authorized, ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := inkRow(t, st, todo.ID); ok {
		t.Fatal("format-aware empty v2 document did not clear ink")
	}

	unknown := `{"version":99,"future":{"anchor":"kept"}}`
	if _, err := db.Exec(`INSERT INTO todo_notes_ink (todo_id, project_id, data, version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)`, todo.ID, p.ID, unknown); err != nil {
		t.Fatal(err)
	}
	_, err = st.UpdateTodo(ctx, todo.ID, legacyNull, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if raw, _, ok := inkRow(t, st, todo.ID); !ok || raw != unknown {
		t.Fatalf("legacy null removed unknown ink: %s", raw)
	}
}

func TestNotesInkV2RejectsUnknownMetadataAndInvalidGeometry(t *testing.T) {
	valid := notesInkV2Doc("body", NotesInkLayoutLiveMarkdown, 1)
	var value map[string]any
	if err := json.Unmarshal(valid, &value); err != nil {
		t.Fatal(err)
	}
	value["extra"] = true
	raw, _ := json.Marshal(value)
	if _, _, err := ParseNotesInkDocument(raw); err == nil {
		t.Fatal("unknown top-level field accepted")
	}
	delete(value, "extra")
	layout := value["layout"].(map[string]any)
	layout["revision"] = float64(2)
	raw, _ = json.Marshal(value)
	if _, _, err := ParseNotesInkDocument(raw); err != nil {
		t.Fatalf("layout revision 2 rejected: %v", err)
	}
	layout["revision"] = float64(3)
	raw, _ = json.Marshal(value)
	if _, _, err := ParseNotesInkDocument(raw); err != nil {
		t.Fatalf("layout revision 3 rejected: %v", err)
	}
	layout["revision"] = float64(4)
	raw, _ = json.Marshal(value)
	if _, _, err := ParseNotesInkDocument(raw); err != nil {
		t.Fatalf("layout revision 4 rejected: %v", err)
	}
	layout["revision"] = float64(5)
	raw, _ = json.Marshal(value)
	if _, _, err := ParseNotesInkDocument(raw); err != nil {
		t.Fatalf("layout revision 5 rejected: %v", err)
	}
	for _, revision := range []any{float64(0), float64(6), 3.5, "3"} {
		layout["revision"] = revision
		raw, _ = json.Marshal(value)
		if _, _, err := ParseNotesInkDocument(raw); err == nil {
			t.Fatalf("unknown layout revision %v accepted", revision)
		}
	}
	layout["revision"] = float64(1)
	layout["reference"].(map[string]any)["width"] = 0
	raw, _ = json.Marshal(value)
	if _, _, err := ParseNotesInkDocument(raw); err == nil {
		t.Fatal("invalid reference geometry accepted")
	}
	layout["reference"].(map[string]any)["width"] = float64(640)
	for name, mutate := range map[string]func(map[string]any){
		"null strokes":       func(v map[string]any) { v["strokes"] = nil },
		"missing strokes":    func(v map[string]any) { delete(v, "strokes") },
		"missing opacity":    func(v map[string]any) { delete(v["strokes"].([]any)[0].(map[string]any), "opacity") },
		"missing createdAt":  func(v map[string]any) { delete(v["strokes"].([]any)[0].(map[string]any), "createdAt") },
		"unexpected deleted": func(v map[string]any) { v["strokes"].([]any)[0].(map[string]any)["deleted"] = false },
		"unknown stroke field": func(v map[string]any) {
			v["strokes"].([]any)[0].(map[string]any)["future"] = true
		},
		"duplicate stroke id": func(v map[string]any) {
			stroke := v["strokes"].([]any)[0]
			v["strokes"] = []any{stroke, stroke}
		},
	} {
		var candidate map[string]any
		if err := json.Unmarshal(valid, &candidate); err != nil {
			t.Fatal(err)
		}
		mutate(candidate)
		raw, _ := json.Marshal(candidate)
		if _, _, err := ParseNotesInkDocument(raw); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}

func TestNotesInkResponsiveGeometryRoundTrip(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	body := "Text"
	raw := json.RawMessage(fmt.Sprintf(`{"version":2,"layout":{"kind":"live-markdown","revision":5,"contentFingerprint":%q,"reference":{"width":640,"height":1200,"lineCount":1,"geometryFingerprint":"fnv1a64:0123456789abcdef"},"responsive":{"version":1,"lines":[{"from":0,"top":10,"bottom":30,"carets":[10,20,30,40,50]}]}},"strokes":[{"id":"a","tool":"pen","color":"#112233","size":3,"opacity":1,"points":[[12,20,0.5],[40,20,0.5]],"createdAt":1}]}`, NotesInkContentFingerprint(body)))
	doc, canonical, err := ParseNotesInkDocument(raw)
	if err != nil || doc.Layout == nil || doc.Layout.Responsive == nil || len(doc.Layout.Responsive.Lines) != 1 {
		t.Fatalf("responsive geometry rejected: %v", err)
	}
	for _, bad := range []string{
		strings.Replace(string(raw), `"version":1,"lines"`, `"version":2,"lines"`, 1),
		strings.Replace(string(raw), `"from":0,`, "", 1),
		strings.Replace(string(raw), `[10,20,30,40,50]`, `[10,null,30,40,50]`, 1),
		strings.Replace(string(raw), `[10,20,30,40,50]`, `[10,10,30,40,50]`, 1),
		strings.Replace(string(raw), `"revision":5`, `"revision":4`, 1),
	} {
		if _, _, err := ParseNotesInkDocument([]byte(bad)); err == nil {
			t.Fatalf("invalid responsive geometry accepted: %s", bad)
		}
	}
	if err := validateNotesInkBody(doc, body); err != nil {
		t.Fatal(err)
	}
	doc.Layout.ContentFingerprint = NotesInkContentFingerprint("Other")
	if err := validateNotesInkBody(doc, "Other"); err == nil {
		t.Fatal("geometry for a different line length accepted")
	}
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "Responsive archive", Body: body, ColumnKey: DefaultColumnBacklog, NotesInk: setInk(raw)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if stored, _, ok := inkRow(t, st, todo.ID); !ok || stored != string(canonical) {
		t.Fatal("stored geometry differs from canonical document")
	}
	data := exportArchive(t, st, ctx)
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	var copyID int64
	if err := db.QueryRow(`SELECT id FROM todos WHERE title = 'Responsive archive' AND id != ?`, todo.ID).Scan(&copyID); err != nil {
		t.Fatal(err)
	}
	if stored, _, ok := inkRow(t, st, copyID); !ok || stored != string(canonical) {
		t.Fatal("archive copy changed responsive geometry")
	}
}

func TestNotesInkV2EnforcesCanonicalByteLimit(t *testing.T) {
	point := `[12345.678,12345.678,0.555]`
	points := strings.TrimSuffix(strings.Repeat(point+",", MaxDrawingStrokePoints), ",")
	strokes := make([]string, 40)
	for i := range strokes {
		strokes[i] = fmt.Sprintf(`{"id":"large_%d","tool":"pen","color":"#112233","size":3,"opacity":1,"points":[%s],"createdAt":1}`, i, points)
	}
	raw := []byte(fmt.Sprintf(
		`{"version":2,"layout":{"kind":"live-markdown","revision":2,"contentFingerprint":%q,"reference":{"width":200000,"height":200000,"lineCount":1,"geometryFingerprint":"fnv1a64:0123456789abcdef"}},"strokes":[%s]}`,
		NotesInkContentFingerprint("body"), strings.Join(strokes, ","),
	))
	if len(raw) <= MaxNotesInkBytes || len(raw) >= MaxNotesInkBytes*2 {
		t.Fatalf("test document size %d does not exercise canonical budget", len(raw))
	}
	if _, _, err := ParseNotesInkDocument(raw); err == nil {
		t.Fatal("oversized canonical notes ink accepted")
	}
}

func TestNotesInkSurvivesUnrelatedEditsAndRetriesAreIdempotent(t *testing.T) {
	st, _, ctx, p := setupDrawingStore(t)
	ink := notesInkDoc(1, "#112233")
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", Body: "text", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(ink)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateTodo(ctx, todo.ID, keepUpdate("Renamed", "different text entirely"), ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, v, ok := inkRow(t, st, todo.ID); !ok || v != 1 {
		t.Fatal("unrelated edit changed or erased ink")
	}
	retry := keepUpdate("Renamed", "different text entirely")
	retry.NotesInk = setInk(ink)
	for i := 0; i < 2; i++ {
		if _, err := st.UpdateTodo(ctx, todo.ID, retry, ModeFull); err != nil {
			t.Fatal(err)
		}
	}
	if _, v, _ := inkRow(t, st, todo.ID); v != 1 {
		t.Fatalf("identical retry bumped version to %d", v)
	}
	changed := keepUpdate("Renamed", "different text entirely")
	changed.NotesInk = setInk(notesInkDoc(3, "#112233"))
	if _, err := st.UpdateTodo(ctx, todo.ID, changed, ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, v, _ := inkRow(t, st, todo.ID); v != 2 {
		t.Fatalf("changed ink version=%d", v)
	}
	clear := keepUpdate("Renamed", "different text entirely")
	clear.NotesInk = NotesInkChange{Present: true, Data: json.RawMessage("null")}
	if _, err := st.UpdateTodo(ctx, todo.ID, clear, ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := inkRow(t, st, todo.ID); ok {
		t.Fatal("explicit clear kept ink")
	}
}

func TestNotesInkFailedSaveLeavesBodyAndInkUnchanged(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	ink := notesInkDoc(1, "#112233")
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", Body: "original", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(ink)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	before, _, _ := inkRow(t, st, todo.ID)
	bad := keepUpdate("T", "edited")
	bad.NotesInk = setInk(json.RawMessage(`{"version":1,"width":640,"height":1200,"strokes":[{"id":"x","tool":"pen","color":"url(#x)","size":3,"opacity":1,"points":[[1,1,0.5]],"createdAt":1}]}`))
	_, err = st.UpdateTodo(ctx, todo.ID, bad, ModeFull)
	requireReason(t, err, ReasonInvalidDrawing)
	unresolved := keepUpdate("T", annotated(drawrefs.NewID()))
	unresolved.NotesInk = setInk(notesInkDoc(4, "#000000"))
	_, err = st.UpdateTodo(ctx, todo.ID, unresolved, ModeFull)
	requireReason(t, err, ReasonUnresolvedDrawingReference)
	var body string
	if err := db.QueryRow(`SELECT body FROM todos WHERE id = ?`, todo.ID).Scan(&body); err != nil || body != "original" {
		t.Fatalf("body=%q", body)
	}
	if after, _, _ := inkRow(t, st, todo.ID); after != before {
		t.Fatal("failed save changed ink")
	}
}

func TestNotesInkBoundsAndDisabledFlag(t *testing.T) {
	st, _, ctx, p := setupDrawingStore(t)
	_, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(notesInkDoc(MaxNotesInkStrokes+1, "#112233"))}, ModeFull)
	requireReason(t, err, ReasonDrawingLimit)
	_, err = st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(json.RawMessage(`{"version":1,"width":640,"height":100,"strokes":[{"id":"x","tool":"pen","color":"#112233","size":3,"opacity":1,"points":[[1,500,0.5]],"createdAt":1}]}`))}, ModeFull)
	requireReason(t, err, ReasonInvalidDrawing)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(notesInkDoc(1, "#112233"))}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	st.drawingsDisabled = true
	defer func() { st.drawingsDisabled = false }()
	if _, err := st.UpdateTodo(ctx, todo.ID, keepUpdate("T2", "x"), ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := inkRow(t, st, todo.ID); !ok {
		t.Fatal("disabled flag removed ink")
	}
	clear := keepUpdate("T2", "x")
	clear.NotesInk = NotesInkChange{Present: true, Data: json.RawMessage("null")}
	_, err = st.UpdateTodo(ctx, todo.ID, clear, ModeFull)
	requireReason(t, err, ReasonDrawingsDisabled)
	if _, _, ok := inkRow(t, st, todo.ID); !ok {
		t.Fatal("rejected clear removed ink")
	}
}

func TestNotesInkIsIndependentOfReferenceDrawingsAndCascades(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	ref := drawrefs.NewID()
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", Body: annotated(ref), ColumnKey: DefaultColumnBacklog, Drawings: map[string]json.RawMessage{ref: testDrawingDoc(1, "#112233")}, NotesInk: setInk(notesInkDoc(1, "#112233"))}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateTodo(ctx, todo.ID, keepUpdate("T", "image removed"), ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, _, _, ok := drawingRow(t, db, ref); ok {
		t.Fatal("reference drawing not pruned")
	}
	if _, _, ok := inkRow(t, st, todo.ID); !ok {
		t.Fatal("reference pruning removed notes ink")
	}
	if err := st.DeleteTodo(ctx, todo.ID, ModeFull); err != nil {
		t.Fatal(err)
	}
	if countRows(t, db, `SELECT COUNT(*) FROM todo_notes_ink`) != 0 {
		t.Fatal("ink survived story deletion")
	}
}

func TestNotesInkReadsAreScopedAndPublicBoundaryHolds(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "T", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(notesInkDoc(1, "#112233"))}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateProject(ctx, "Other")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetTodoNotesInkByLocalID(ctx, other.ID, todo.LocalID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-project read err=%v", err)
	}
	if _, err := st.GetPublicTodoNotesInk(ctx, p.ID, p.Slug, todo.LocalID); err == nil {
		t.Fatal("non-public project served ink")
	}
	if _, err := db.Exec(`UPDATE projects SET public_view_enabled = 1 WHERE id = ?`, p.ID); err != nil {
		t.Fatal(err)
	}
	if raw, err := st.GetPublicTodoNotesInk(ctx, p.ID, p.Slug, todo.LocalID); err != nil || len(raw) == 0 {
		t.Fatalf("public read raw=%s err=%v", raw, err)
	}
	if _, err := st.ArchiveTodoByLocalID(ctx, p.ID, todo.LocalID, ModeFull); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetPublicTodoNotesInk(ctx, p.ID, p.Slug, todo.LocalID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived story ink served publicly: %v", err)
	}
}

func TestNotesInkBackupRoundTripAndVersionGates(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "Inked", Body: "plain notes", ColumnKey: DefaultColumnBacklog, NotesInk: setInk(notesInkDoc(2, "#112233"))}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	data := exportArchive(t, st, ctx)
	if !ExportHasDrawings(data) || !hasNotesInk(data.Projects[0].Todos[0]) {
		t.Fatal("export omitted notes ink")
	}
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	if countRows(t, db, `SELECT COUNT(*) FROM todo_notes_ink`) != 2 {
		t.Fatal("copy did not restore ink")
	}
	var copyID int64
	if err := db.QueryRow(`SELECT id FROM todos WHERE title = 'Inked' AND id != ?`, todo.ID).Scan(&copyID); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := inkRow(t, st, copyID); !ok {
		t.Fatal("ink not bound to the imported story")
	}
	for i := 0; i < 2; i++ {
		if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "merge", &ImportAssetPlan{}); err != nil {
			t.Fatal(err)
		}
	}
	if countRows(t, db, `SELECT COUNT(*) FROM todo_notes_ink`) != 2 {
		t.Fatal("merge duplicated or dropped ink")
	}
	inkFree := exportArchive(t, st, ctx)
	for pi := range inkFree.Projects {
		for i := range inkFree.Projects[pi].Todos {
			inkFree.Projects[pi].Todos[i].NotesInk = nil
			inkFree.Projects[pi].Todos[i].NotesInkPresent = false
		}
	}
	original, _, _ := inkRow(t, st, todo.ID)
	if _, err := st.ImportProjectsWithAssets(ctx, inkFree, ModeFull, "merge", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	if kept, _, ok := inkRow(t, st, todo.ID); !ok || kept != original {
		t.Fatal("merging an archive without notes ink erased the story's ink")
	}
	recolored := exportArchive(t, st, ctx)
	for pi := range recolored.Projects {
		for i := range recolored.Projects[pi].Todos {
			if recolored.Projects[pi].Slug == p.Slug && recolored.Projects[pi].Todos[i].LocalID == todo.LocalID {
				recolored.Projects[pi].Todos[i].NotesInk = notesInkDoc(1, "#445566")
			}
		}
	}
	if _, err := st.ImportProjectsWithAssets(ctx, recolored, ModeFull, "merge", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	if replaced, _, _ := inkRow(t, st, todo.ID); !strings.Contains(replaced, "#445566") || strings.Contains(replaced, "#112233") {
		t.Fatalf("merge with archive ink did not replace it: %s", replaced)
	}
	legacy := exportArchive(t, st, ctx)
	legacy.Version = version.LegacyArchiveExportFormatVersion
	if _, err := st.ImportProjectsWithAssets(ctx, legacy, ModeFull, "copy", &ImportAssetPlan{}); err == nil {
		t.Fatal("1.3 archive with notes ink accepted")
	}
	jsonData := exportArchive(t, st, ctx)
	jsonData.Version = version.ExportFormatVersion
	if _, err := st.ImportProjects(ctx, jsonData, ModeFull, "copy"); err == nil {
		t.Fatal("JSON import with notes ink accepted")
	}
	corrupt := exportArchive(t, st, ctx)
	corrupt.Projects[0].Todos[0].NotesInk = json.RawMessage(`{"version":1,"width":10,"height":10,"strokes":[{"id":"x","tool":"pen","color":"#112233","size":3,"opacity":1,"points":[[50,50,0.5]],"createdAt":1}]}`)
	before := countRows(t, db, `SELECT COUNT(*) FROM todos`)
	if _, err := st.ImportProjectsWithAssets(ctx, corrupt, ModeFull, "copy", &ImportAssetPlan{}); err == nil {
		t.Fatal("corrupt notes ink accepted")
	}
	if countRows(t, db, `SELECT COUNT(*) FROM todos`) != before {
		t.Fatal("rejected import wrote stories")
	}
}

func TestNotesInkV2BackupRoundTripRebindsRemappedBodyIdentity(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	ref := drawrefs.NewID()
	body := annotated(ref)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{
		Title: "V2 archive", Body: body, ColumnKey: DefaultColumnBacklog,
		Drawings: map[string]json.RawMessage{ref: testDrawingDoc(1, "#112233")},
		NotesInk: setInk(notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 1)),
	}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	data := exportArchive(t, st, ctx)
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	var copyID int64
	var copyBody string
	if err := db.QueryRow(`SELECT id, body FROM todos WHERE title = 'V2 archive' AND id != ?`, todo.ID).Scan(&copyID, &copyBody); err != nil {
		t.Fatal(err)
	}
	raw, _, ok := inkRow(t, st, copyID)
	if !ok {
		t.Fatal("import omitted v2 ink")
	}
	doc, _, err := ParseNotesInkDocument([]byte(raw))
	if err != nil || doc.Layout == nil || doc.Layout.ContentFingerprint != NotesInkContentFingerprint(copyBody) {
		t.Fatalf("imported layout was not rebound to remapped body: doc=%+v body=%q err=%v", doc, copyBody, err)
	}
}

func TestNotesInkV2StaleBodyRoundTripsWithoutBlindRebind(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	ref := drawrefs.NewID()
	originalBody := annotated(ref)
	originalFingerprint := NotesInkContentFingerprint(originalBody)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{
		Title: "Stale v2 archive", Body: originalBody, ColumnKey: DefaultColumnBacklog,
		Drawings: map[string]json.RawMessage{ref: testDrawingDoc(1, "#112233")},
		NotesInk: setInk(notesInkV2Doc(originalBody, NotesInkLayoutLiveMarkdown, 1)),
	}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	changedBody := originalBody + "\n\nText appended after handwriting was saved."
	if _, err := st.UpdateTodo(ctx, todo.ID, keepUpdate(todo.Title, changedBody), ModeFull); err != nil {
		t.Fatal(err)
	}
	data := exportArchive(t, st, ctx)
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "copy", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	var copyID int64
	var copyBody string
	if err := db.QueryRow(`SELECT id, body FROM todos WHERE title = ? AND id != ?`, todo.Title, todo.ID).Scan(&copyID, &copyBody); err != nil {
		t.Fatal(err)
	}
	raw, _, ok := inkRow(t, st, copyID)
	if !ok {
		t.Fatal("copy import dropped stale ink")
	}
	doc, _, err := ParseNotesInkDocument([]byte(raw))
	if err != nil || doc.Layout == nil {
		t.Fatalf("copied stale ink is invalid: %v", err)
	}
	if doc.Layout.ContentFingerprint != originalFingerprint {
		t.Fatalf("stale fingerprint was rebound: got %q want %q", doc.Layout.ContentFingerprint, originalFingerprint)
	}
	if doc.Layout.ContentFingerprint == NotesInkContentFingerprint(copyBody) {
		t.Fatal("stale ink was made compatible with changed/remapped content")
	}
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "merge", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ImportProjectsWithAssets(ctx, data, ModeFull, "replace", &ImportAssetPlan{}); err != nil {
		t.Fatal(err)
	}
	var restoredID int64
	var restoredBody string
	if err := db.QueryRow(`SELECT id, body FROM todos WHERE title = ?`, todo.Title).Scan(&restoredID, &restoredBody); err != nil {
		t.Fatal(err)
	}
	restoredRaw, _, ok := inkRow(t, st, restoredID)
	if !ok {
		t.Fatal("full replacement restore dropped stale ink")
	}
	restored, _, err := ParseNotesInkDocument([]byte(restoredRaw))
	if err != nil || restored.Layout == nil || restored.Layout.ContentFingerprint != originalFingerprint {
		t.Fatalf("full restore changed stale identity: doc=%+v err=%v", restored, err)
	}
	if restored.Layout.ContentFingerprint == NotesInkContentFingerprint(restoredBody) {
		t.Fatal("full restore blindly rebound stale ink")
	}
}

func TestNotesInkV2ConditionalIdentityPreventsLostUpdates(t *testing.T) {
	st, db, ctx, p := setupDrawingStore(t)
	body := "stable"
	original := notesInkV2Doc(body, NotesInkLayoutLiveMarkdown, 1)
	todo, err := st.CreateTodo(ctx, p.ID, CreateTodoInput{Title: "Original", Body: body, ColumnKey: DefaultColumnBacklog, NotesInk: setInk(original)}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	stored, _, _ := inkRow(t, st, todo.ID)
	identity := NotesInkIdentity([]byte(stored))
	changedBody := "new body"
	replacement := notesInkV2Doc(changedBody, NotesInkLayoutLiveMarkdown, 2)
	raw := keepUpdate("Unauthorized overwrite", changedBody)
	raw.NotesInk = setInk(replacement)
	_, err = st.UpdateTodo(ctx, todo.ID, raw, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)

	conditional := func(expected string, document json.RawMessage) NotesInkChange {
		t.Helper()
		payload, err := json.Marshal(map[string]any{"replace": map[string]any{"expected": expected, "document": document}})
		if err != nil {
			t.Fatal(err)
		}
		return setInk(payload)
	}
	update := keepUpdate("Updated", changedBody)
	update.NotesInk = conditional(identity, replacement)
	if _, err := st.UpdateTodo(ctx, todo.ID, update, ModeFull); err != nil {
		t.Fatal(err)
	}
	after, revision, ok := inkRow(t, st, todo.ID)
	if !ok || revision != 2 || NotesInkIdentity([]byte(after)) == identity {
		t.Fatalf("replacement did not change identity exactly once: version=%d", revision)
	}
	_, err = st.UpdateTodo(ctx, todo.ID, update, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	stale := keepUpdate("Stale", body)
	stale.NotesInk = conditional(identity, original)
	_, err = st.UpdateTodo(ctx, todo.ID, stale, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if data, v, _ := inkRow(t, st, todo.ID); data != after || v != revision {
		t.Fatal("stale or repeated replacement changed ink")
	}
	var storedBody, title string
	if err := db.QueryRow("SELECT body, title FROM todos WHERE id = ?", todo.ID).Scan(&storedBody, &title); err != nil || storedBody != changedBody || title != "Updated" {
		t.Fatalf("conflict changed todo: body=%q title=%q err=%v", storedBody, title, err)
	}
	clear := keepUpdate("Updated", changedBody)
	clear.NotesInk = setInk(json.RawMessage(fmt.Sprintf(`{"clear":%q}`, identity)))
	_, err = st.UpdateTodo(ctx, todo.ID, clear, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	clear.NotesInk = setInk(json.RawMessage(fmt.Sprintf(`{"clear":%q}`, NotesInkIdentity([]byte(after)))))
	if _, err := st.UpdateTodo(ctx, todo.ID, clear, ModeFull); err != nil {
		t.Fatal(err)
	}
	_, err = st.UpdateTodo(ctx, todo.ID, clear, ModeFull)
	requireReason(t, err, ReasonNotesInkVersionConflict)
	if _, _, ok := inkRow(t, st, todo.ID); ok {
		t.Fatal("clear retry restored ink")
	}
}
