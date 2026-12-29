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

func TestFullMode_NumericExpiringBoardReadsRequireIndependentAccess(t *testing.T) {
	fixture := newLegacyTodoMutationFixture(t, "full")
	ctx := context.Background()
	signedOut := legacyTodoAnonymousClient(t, fixture)
	signedOut.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	unowned := legacyTodoCreateTemporaryProject(t, fixture, ctx)
	unownedTodo := legacyTodoCreateTodo(t, fixture, ctx, unowned.ID, store.ModeFull, store.CreateTodoInput{Title: "Unowned private sentinel"})
	checkDenied := func(t *testing.T, client *http.Client, project store.Project, title string) {
		t.Helper()
		for _, path := range []string{
			fmt.Sprintf("/p/%d", project.ID),
			fmt.Sprintf("/p/%d/", project.ID),
			fmt.Sprintf("/p/%d?source=test", project.ID),
			fmt.Sprintf("/api/projects/%d/board", project.ID),
			fmt.Sprintf("/api/projects/%d/board?assignee=invalid", project.ID),
			fmt.Sprintf("/api/projects/%d/tags", project.ID),
			fmt.Sprintf("/api/projects/%d/burndown", project.ID),
			fmt.Sprintf("/api/projects/%d/backlog-size", project.ID),
		} {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				resp, body := publicHTTP(t, client, method, fixture.ts.URL+path, nil)
				if resp.StatusCode != http.StatusNotFound || resp.Header.Get("Location") != "" {
					t.Fatalf("%s %s: status=%d location=%q body=%s", method, path, resp.StatusCode, resp.Header.Get("Location"), body)
				}
				if strings.Contains(string(body), project.Slug) || strings.Contains(string(body), title) {
					t.Fatalf("%s %s disclosed private board data", method, path)
				}
				for _, values := range resp.Header {
					for _, value := range values {
						if strings.Contains(value, project.Slug) || strings.Contains(value, title) {
							t.Fatalf("%s %s disclosed private board data in headers", method, path)
						}
					}
				}
			}
		}
	}
	checkDenied(t, signedOut, unowned, unownedTodo.Title)
	_, ownerCtx, ownerClient := legacyTodoBootstrapOwner(t, fixture)
	ownerClient.CheckRedirect = signedOut.CheckRedirect
	outsider := legacyTodoCreateUser(t, fixture, "numeric-temp-outsider@example.com")
	outsiderClient := legacyTodoClientForUser(t, fixture, outsider.ID)
	outsiderClient.CheckRedirect = signedOut.CheckRedirect
	member := legacyTodoCreateUser(t, fixture, "numeric-temp-member@example.com")
	memberClient := legacyTodoClientForUser(t, fixture, member.ID)
	memberClient.CheckRedirect = signedOut.CheckRedirect

	owned := legacyTodoCreateTemporaryProject(t, fixture, ownerCtx)
	ownedTodo := legacyTodoCreateTodo(t, fixture, ownerCtx, owned.ID, store.ModeFull, store.CreateTodoInput{Title: "Owned private sentinel"})
	if _, err := fixture.db.Exec("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)", owned.ID, member.ID, store.RoleViewer, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	for _, client := range []*http.Client{signedOut, ownerClient, outsiderClient, memberClient} {
		checkDenied(t, client, unowned, unownedTodo.Title)
	}
	checkDenied(t, signedOut, owned, ownedTodo.Title)
	checkDenied(t, outsiderClient, owned, ownedTodo.Title)

	for _, client := range []*http.Client{ownerClient, memberClient} {
		resp, _ := publicHTTP(t, client, http.MethodGet, fixture.ts.URL+fmt.Sprintf("/p/%d", owned.ID), nil)
		if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/"+owned.Slug || resp.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("authorized numeric redirect: status=%d location=%q", resp.StatusCode, resp.Header.Get("Location"))
		}
		assertLegacyBoardAccessSuccess(t, client, fixture.ts.URL, owned.ID, "")
	}

	for _, project := range []store.Project{unowned, owned} {
		resp, body := doJSON(t, signedOut, http.MethodGet, fixture.ts.URL+"/api/board/"+project.Slug, nil, nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("valid link read: status=%d body=%s", resp.StatusCode, body)
		}
		resp, body = doJSON(t, signedOut, http.MethodPost, fixture.ts.URL+"/api/board/"+project.Slug+"/todos", map[string]any{"title": "Link holder story", "columnKey": "backlog"}, nil)
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("valid link mutation: status=%d body=%s", resp.StatusCode, body)
		}
	}

	if _, err := fixture.db.Exec("UPDATE projects SET expires_at = ? WHERE id = ?", time.Now().Add(-time.Hour).UnixMilli(), owned.ID); err != nil {
		t.Fatal(err)
	}
	checkDenied(t, ownerClient, owned, ownedTodo.Title)
	checkDenied(t, memberClient, owned, ownedTodo.Title)
}
