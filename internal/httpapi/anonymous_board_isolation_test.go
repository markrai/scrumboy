package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"scrumboy/internal/store"
)

func TestAnonymousMode_GlobalTodoNamespaceClosed(t *testing.T) {
	fixture := newLegacyTodoMutationFixture(t, "anonymous")
	ctx := context.Background()
	client := legacyTodoAnonymousClient(t, fixture)
	durable := legacyTodoCreateProject(t, fixture, ctx, "Durable before bootstrap")
	durableTodo := legacyTodoCreateTodo(t, fixture, ctx, durable.ID, store.ModeFull, store.CreateTodoInput{Title: "Durable sentinel"})
	first := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	second := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	firstTodo := legacyTodoCreateTodo(t, fixture, ctx, first.ID, store.ModeAnonymous, store.CreateTodoInput{Title: "First sentinel"})
	secondTodo := legacyTodoCreateTodo(t, fixture, ctx, second.ID, store.ModeAnonymous, store.CreateTodoInput{Title: "Second sentinel"})
	expired := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	expiredTodo := legacyTodoCreateTodo(t, fixture, ctx, expired.ID, store.ModeAnonymous, store.CreateTodoInput{Title: "Expired sentinel"})
	if _, err := fixture.db.Exec("UPDATE projects SET expires_at = ? WHERE id = ?", time.Now().Add(-time.Hour).UnixMilli(), expired.ID); err != nil {
		t.Fatal(err)
	}

	legacyTodoResetEvents(fixture)
	ids := []string{
		fmt.Sprint(durableTodo.ID), fmt.Sprint(firstTodo.ID), fmt.Sprint(secondTodo.ID),
		fmt.Sprint(expiredTodo.ID), fmt.Sprint(expiredTodo.ID + 1), "invalid",
	}
	for _, tc := range []struct {
		method string
		suffix string
		body   any
	}{
		{http.MethodGet, "", nil},
		{http.MethodHead, "", nil},
		{http.MethodPatch, "", map[string]any{}},
		{http.MethodPatch, "", legacyTodoFullPatch(firstTodo)},
		{http.MethodDelete, "", nil},
		{http.MethodPost, "/move", map[string]any{}},
		{http.MethodPost, "/move", map[string]any{"toColumnKey": store.DefaultColumnDoing}},
	} {
		var expectedBody string
		for i, id := range ids {
			resp, body := doJSON(t, client, tc.method, fixture.ts.URL+"/api/todos/"+id+tc.suffix, tc.body, nil)
			if resp.StatusCode != http.StatusNotFound || resp.Header.Get("Location") != "" {
				t.Fatalf("%s numeric todo route: status=%d body=%s", tc.method, resp.StatusCode, body)
			}
			if i == 0 {
				expectedBody = string(body)
			} else if string(body) != expectedBody {
				t.Fatalf("%s numeric todo responses differ by identifier", tc.method)
			}
		}
	}
	for _, p := range []store.Project{durable, first, second, expired} {
		legacyTodoAssertNoEvents(t, fixture, p.ID)
	}
	for _, want := range []store.Todo{durableTodo, firstTodo, secondTodo, expiredTodo} {
		got := legacyTodoRead(t, fixture, want.ID)
		if got.Title != want.Title || got.Body != want.Body || got.ColumnKey != want.ColumnKey || got.Rank != want.Rank {
			t.Fatalf("denied numeric route changed todo %d", want.ID)
		}
	}
}

func TestAnonymousMode_DurableBoardNotServedBeforeOrAfterBootstrap(t *testing.T) {
	fixture := newLegacyTodoMutationFixture(t, "anonymous")
	ctx := context.Background()
	durable := legacyTodoCreateProject(t, fixture, ctx, "Durable private project")
	todo := legacyTodoCreateTodo(t, fixture, ctx, durable.ID, store.ModeFull, store.CreateTodoInput{Title: "Durable private story"})
	client := legacyTodoAnonymousClient(t, fixture)
	base := fixture.ts.URL + "/api/board/" + durable.Slug
	check := func(t *testing.T, client *http.Client) {
		t.Helper()
		for _, path := range []string{"", "/lanes/backlog", "/events", fmt.Sprintf("/todos/%d", todo.LocalID)} {
			resp, body := doJSON(t, client, http.MethodGet, base+path, nil, nil)
			if resp.StatusCode != http.StatusNotFound || strings.Contains(string(body), todo.Title) {
				t.Fatalf("durable read %s: status=%d body=%s", path, resp.StatusCode, body)
			}
		}
		resp, body := doJSON(t, client, http.MethodPost, base+"/todos", map[string]any{"title": "Unexpected", "columnKey": "backlog"}, nil)
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("durable mutation: status=%d body=%s", resp.StatusCode, body)
		}
	}
	client.Timeout = 5 * time.Second
	check(t, client)
	_, _, ownerClient := legacyTodoBootstrapOwner(t, fixture)
	ownerClient.Timeout = 5 * time.Second
	check(t, client)
	check(t, ownerClient)
	var count int
	if err := fixture.db.QueryRow("SELECT COUNT(*) FROM todos WHERE project_id = ?", durable.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("durable story count=%d err=%v", count, err)
	}
}

func TestAnonymousMode_LinkBoundSurfaceIsolation(t *testing.T) {
	fixture := newLegacyTodoMutationFixture(t, "anonymous")
	ctx := context.Background()
	first := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	second := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	expired := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	one := legacyTodoCreateTodo(t, fixture, ctx, first.ID, store.ModeAnonymous, store.CreateTodoInput{Title: "First private story"})
	legacyTodoCreateTodo(t, fixture, ctx, second.ID, store.ModeAnonymous, store.CreateTodoInput{Title: "Second private story"})
	foreign := legacyTodoCreateTodo(t, fixture, ctx, second.ID, store.ModeAnonymous, store.CreateTodoInput{Title: "Second private extra", Tags: []string{"foreign-secret"}})
	if _, err := fixture.db.Exec("UPDATE projects SET expires_at = ? WHERE id = ?", time.Now().Add(-time.Hour).UnixMilli(), expired.ID); err != nil {
		t.Fatal(err)
	}
	var tagID int64
	if err := fixture.db.QueryRow("SELECT id FROM tags WHERE project_id = ? AND name = ?", second.ID, "foreign-secret").Scan(&tagID); err != nil {
		t.Fatal(err)
	}

	client := legacyTodoAnonymousClient(t, fixture)
	client.Timeout = 5 * time.Second
	base := fixture.ts.URL + "/api/board/"
	for _, slug := range []string{"missing-board", expired.Slug} {
		for _, suffix := range []string{"", "/lanes/backlog", "/events", "/todos/1"} {
			resp, body := doJSON(t, client, http.MethodGet, base+slug+suffix, nil, nil)
			if resp.StatusCode != http.StatusNotFound {
				t.Fatalf("unavailable board %s: status=%d body=%s", suffix, resp.StatusCode, body)
			}
		}
	}

	resp, body := doJSON(t, client, http.MethodGet, base+first.Slug, nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), one.Title) || strings.Contains(string(body), foreign.Title) || strings.Contains(string(body), second.Slug) {
		t.Fatalf("board read scope: status=%d body=%s", resp.StatusCode, body)
	}
	resp, body = doJSON(t, client, http.MethodGet, base+first.Slug+fmt.Sprintf("/todos/%d", foreign.LocalID), nil, nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("foreign local ID: status=%d body=%s", resp.StatusCode, body)
	}
	for _, tc := range []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodDelete, fmt.Sprintf("/todos/%d", foreign.LocalID), nil},
		{http.MethodPatch, fmt.Sprintf("/tags/id/%d/color", tagID), map[string]any{"color": "#ff0000"}},
		{http.MethodDelete, fmt.Sprintf("/tags/id/%d", tagID), nil},
	} {
		resp, body := doJSON(t, client, tc.method, base+first.Slug+tc.path, tc.body, nil)
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("foreign mutation: status=%d body=%s", resp.StatusCode, body)
		}
	}

	var backup store.ExportData
	resp, body = doJSON(t, client, http.MethodGet, fixture.ts.URL+"/api/backup/export?projectSlug="+first.Slug, nil, &backup)
	if resp.StatusCode != http.StatusOK || len(backup.Projects) != 1 || backup.Projects[0].Slug != first.Slug || len(backup.Projects[0].Todos) != 1 {
		t.Fatalf("export scope: status=%d body=%s", resp.StatusCode, body)
	}
	for _, slug := range []string{"missing-board", expired.Slug} {
		resp, body := doJSON(t, client, http.MethodPost, fixture.ts.URL+"/api/backup/import", map[string]any{
			"data": backup, "importMode": "merge", "targetSlug": slug,
		}, nil)
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("unavailable import target: status=%d body=%s", resp.StatusCode, body)
		}
	}
	resp, body = doJSON(t, client, http.MethodPost, fixture.ts.URL+"/api/backup/import", map[string]any{
		"data": backup, "importMode": "merge", "targetSlug": first.Slug,
	}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("own import target: status=%d body=%s", resp.StatusCode, body)
	}
	for _, tc := range []struct {
		projectID int64
		want      int
	}{{first.ID, 2}, {second.ID, 2}, {expired.ID, 0}} {
		var count int
		if err := fixture.db.QueryRow("SELECT COUNT(*) FROM todos WHERE project_id = ?", tc.projectID).Scan(&count); err != nil || count != tc.want {
			t.Fatalf("project %d story count=%d want=%d err=%v", tc.projectID, count, tc.want, err)
		}
	}
	var tagCount int
	if err := fixture.db.QueryRow("SELECT COUNT(*) FROM tags WHERE id = ?", tagID).Scan(&tagCount); err != nil || tagCount != 1 {
		t.Fatalf("foreign tag count=%d err=%v", tagCount, err)
	}

	stream, err := client.Get(base + first.Slug + "/events")
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Body.Close()
	if stream.StatusCode != http.StatusOK || !strings.HasPrefix(stream.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("valid board stream status=%d type=%q", stream.StatusCode, stream.Header.Get("Content-Type"))
	}
}
