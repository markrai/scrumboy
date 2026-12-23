package httpapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"scrumboy/internal/store"
)

func TestBoardGet_AgendaDeadlinesIndependentOfFilters(t *testing.T) {
	now := time.Date(2026, 8, 17, 23, 59, 59, 0, time.UTC)
	ts, sqlDB, cleanup := newTestHTTPServerWithOptions(t, Options{
		ScrumboyMode:          "full",
		PublicProjectsEnabled: true,
		AgendaNow:             func() time.Time { return now },
	})
	defer cleanup()
	client := newCookieClient(t)
	owner := bootstrapUserClient(t, client, ts.URL, "Owner", "agenda-deadline-http@example.com", "password123")
	ownerID := int64(owner["id"].(float64))
	ctx := store.WithUserID(context.Background(), ownerID)
	st := store.New(sqlDB, nil)
	project, err := st.CreateProject(ctx, "Deadline Board")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateProjectAgendaSettings(ctx, project.ID, boolPtr(true), strPtr("UTC"), nil, nil); err != nil {
		t.Fatal(err)
	}
	due := time.Date(now.Year(), now.Month(), now.Day(), 12, 0, 0, 123000000, time.UTC)
	for _, title := range []string{"First deadline", "Second deadline"} {
		if _, err := st.CreateTodo(ctx, project.ID, store.CreateTodoInput{Title: title, ColumnKey: store.DefaultColumnBacklog, DueAt: &due}, store.ModeFull); err != nil {
			t.Fatal(err)
		}
	}
	for _, query := range []string{"?limitPerLane=1", "?search=nomatchingstories&limitPerLane=1"} {
		var payload struct {
			Agenda *agendaJSON `json:"agenda"`
		}
		resp, body := doJSON(t, client, http.MethodGet, ts.URL+"/api/board/"+project.Slug+query, nil, &payload)
		if resp.StatusCode != http.StatusOK || payload.Agenda == nil {
			t.Fatalf("GET board: %d %s", resp.StatusCode, body)
		}
		agenda := payload.Agenda
		if !agenda.Enabled || agenda.Day != due.Format("2006-01-02") || agenda.AsOf != now.Format(time.RFC3339Nano) || len(agenda.Deadlines) != 2 || len(agenda.Events) != 0 {
			t.Fatalf("agenda: %+v", agenda)
		}
		for i, item := range agenda.Deadlines {
			if item.LocalID <= 0 || item.ColumnKey != store.DefaultColumnBacklog || item.DueAt != due.Format(time.RFC3339Nano) || item.Title != []string{"First deadline", "Second deadline"}[i] {
				t.Fatalf("deadline %d: %+v", i, item)
			}
		}
	}
	if _, err := st.UpdateProjectPublicViewing(ctx, project.ID, ownerID, true); err != nil {
		t.Fatal(err)
	}
	var public map[string]any
	resp, body := doJSON(t, newCookieClient(t), http.MethodGet, ts.URL+"/api/public/board/"+project.Slug, nil, &public)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET public board: %d %s", resp.StatusCode, body)
	}
	if _, ok := public["agenda"]; ok {
		t.Fatal("public board exposed agenda")
	}
}
