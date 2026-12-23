package store

import (
	"context"
	"testing"
	"time"
)

func TestListAgendaDeadlines(t *testing.T) {
	st, cleanup := newTestStore(t)
	defer cleanup()
	ctx := context.Background()
	owner, err := st.BootstrapUser(ctx, "agenda-deadlines@example.com", "password", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	ctx = WithUserID(ctx, owner.ID)
	project, err := st.CreateProject(ctx, "Agenda")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateProject(ctx, "Other")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 3, 8, 5, 0, 0, 0, time.UTC)
	end := start.Add(23 * time.Hour)
	add := func(projectID int64, title, column string, due *time.Time) Todo {
		t.Helper()
		todo, err := st.CreateTodo(ctx, projectID, CreateTodoInput{Title: title, ColumnKey: column, DueAt: due}, ModeFull)
		if err != nil {
			t.Fatal(err)
		}
		return todo
	}
	early := start.Add(-time.Millisecond)
	late := end.Add(-time.Millisecond)
	first := add(project.ID, "First", DefaultColumnBacklog, &start)
	second := add(project.ID, "Same time", DefaultColumnBacklog, &start)
	last := add(project.ID, "Last", DefaultColumnDoing, &late)
	add(project.ID, "Yesterday", DefaultColumnBacklog, &early)
	add(project.ID, "Tomorrow", DefaultColumnBacklog, &end)
	add(project.ID, "Done", DefaultColumnDone, &start)
	add(project.ID, "Undated", DefaultColumnBacklog, nil)
	add(other.ID, "Other project", DefaultColumnBacklog, &start)
	archived := add(project.ID, "Archived", DefaultColumnBacklog, &start)
	if _, err := st.db.ExecContext(ctx, "UPDATE todos SET archived_at = ? WHERE id = ?", start.UnixMilli(), archived.ID); err != nil {
		t.Fatal(err)
	}
	got, err := st.ListAgendaDeadlines(ctx, project.ID, start, end)
	if err != nil {
		t.Fatal(err)
	}
	want := []Todo{first, second, last}
	if len(got) != len(want) {
		t.Fatalf("deadlines = %+v, want %d", got, len(want))
	}
	for i, item := range got {
		if item.LocalID != want[i].LocalID || item.Title != want[i].Title || item.ColumnKey != want[i].ColumnKey {
			t.Fatalf("deadline %d = %+v, want %+v", i, item, want[i])
		}
	}
	if !got[0].DueAt.Equal(start) || !got[2].DueAt.Equal(late) {
		t.Fatalf("deadline precision or boundaries lost: %+v", got)
	}
}

func TestAgendaDeadlinesReflectStoryMutations(t *testing.T) {
	st, cleanup := newTestStore(t)
	defer cleanup()
	ctx := context.Background()
	owner, err := st.BootstrapUser(ctx, "agenda-deadline-mutations@example.com", "password", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	ctx = WithUserID(ctx, owner.ID)
	project, err := st.CreateProject(ctx, "Agenda mutations")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 8, 17, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 0, 1)
	todo, err := st.CreateTodo(ctx, project.ID, CreateTodoInput{Title: "Deadline", Body: "Preserved notes", Tags: []string{"agenda"}, ColumnKey: DefaultColumnBacklog}, ModeFull)
	if err != nil {
		t.Fatal(err)
	}
	check := func(want *time.Time) {
		t.Helper()
		got, err := st.ListAgendaDeadlines(ctx, project.ID, start, end)
		if err != nil {
			t.Fatal(err)
		}
		if want == nil {
			if len(got) != 0 {
				t.Fatalf("unexpected deadlines: %+v", got)
			}
		} else if len(got) != 1 || got[0].LocalID != todo.LocalID || !got[0].DueAt.Equal(*want) {
			t.Fatalf("deadlines = %+v, want local ID %d at %s", got, todo.LocalID, want)
		}
	}
	setDue := func(due *time.Time) {
		t.Helper()
		updated, err := st.UpdateTodo(ctx, todo.ID, UpdateTodoInput{
			KeepTitle:            true,
			KeepBody:             true,
			KeepTags:             true,
			KeepEstimationPoints: true,
			KeepAssigneeUserID:   true,
			DueAtPresent:         true,
			DueAt:                due,
		}, ModeFull)
		if err != nil {
			t.Fatal(err)
		}
		if updated.Title != todo.Title || updated.Body != todo.Body || len(updated.Tags) != 1 || updated.Tags[0] != "agenda" {
			t.Fatalf("deadline update changed unrelated fields: %+v", updated)
		}
		if !sameTimePtr(updated.DueAt, due) {
			t.Fatalf("updated dueAt = %v, want %v", updated.DueAt, due)
		}
	}
	move := func(column string) {
		t.Helper()
		if _, err := st.MoveTodo(ctx, todo.ID, column, nil, nil, ModeFull); err != nil {
			t.Fatal(err)
		}
	}
	due := start.Add(12 * time.Hour)
	later := due.Add(time.Hour)
	check(nil)
	setDue(&due)
	check(&due)
	setDue(&later)
	check(&later)
	setDue(&end)
	check(nil)
	setDue(&later)
	move(DefaultColumnDone)
	check(nil)
	move(DefaultColumnBacklog)
	check(&later)
	setDue(nil)
	check(nil)
	setDue(&due)
	if err := st.DeleteTodo(ctx, todo.ID, ModeFull); err != nil {
		t.Fatal(err)
	}
	check(nil)
}
