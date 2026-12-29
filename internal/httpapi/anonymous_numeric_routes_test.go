package httpapi

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"scrumboy/internal/store"
)

func TestAnonymousMode_NumericBoardRoutesDoNotDiscloseSlugs(t *testing.T) {
	ts, sqlDB, cleanup := newTestHTTPServer(t, "anonymous")
	defer cleanup()

	st := store.New(sqlDB, nil)
	boards := make([]store.Project, 3)
	for i := range boards {
		p, err := st.CreateAnonymousBoard(context.Background())
		if err != nil {
			t.Fatalf("create board %d: %v", i, err)
		}
		boards[i] = p
	}
	if boards[0].Slug == boards[1].Slug {
		t.Fatal("expected distinct board slugs")
	}
	if _, err := sqlDB.Exec("UPDATE projects SET expires_at = ? WHERE id = ?", time.Now().UTC().Add(-time.Hour).UnixMilli(), boards[2].ID); err != nil {
		t.Fatalf("expire board: %v", err)
	}

	client := &http.Client{
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	defer client.CloseIdleConnections()

	for i, p := range boards[:2] {
		title := fmt.Sprintf("board-%d-private-todo", i)
		resp, body := doJSON(t, client, http.MethodPost, ts.URL+"/api/board/"+p.Slug+"/todos", map[string]any{
			"title": title, "columnKey": "backlog",
		}, nil)
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("create todo through board link: status=%d body=%s", resp.StatusCode, body)
		}
		resp, body = doJSON(t, client, http.MethodGet, ts.URL+"/api/board/"+p.Slug, nil, nil)
		if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), title) {
			t.Fatalf("read board through link: status=%d body=%s", resp.StatusCode, body)
		}
	}

	paths := []string{"/api/projects"}
	ids := []int64{boards[0].ID, boards[1].ID, boards[2].ID, boards[2].ID + 1}
	for _, id := range ids {
		paths = append(paths,
			fmt.Sprintf("/p/%d", id),
			fmt.Sprintf("/p/%d/", id),
			fmt.Sprintf("/p/%d?source=test", id),
			fmt.Sprintf("/api/projects/%d/board", id),
		)
	}
	for _, path := range paths {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			t.Run(method+" "+path, func(t *testing.T) {
				req, err := http.NewRequest(method, ts.URL+path, nil)
				if err != nil {
					t.Fatal(err)
				}
				resp, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				body, err := io.ReadAll(resp.Body)
				if err != nil {
					t.Fatal(err)
				}
				if resp.StatusCode != http.StatusNotFound || resp.Header.Get("Location") != "" {
					t.Fatalf("expected 404 without redirect, got status=%d location=%q", resp.StatusCode, resp.Header.Get("Location"))
				}
				for _, p := range boards {
					if strings.Contains(string(body), p.Slug) {
						t.Fatal("numeric route disclosed a board slug in the response body")
					}
					for _, values := range resp.Header {
						for _, value := range values {
							if strings.Contains(value, p.Slug) {
								t.Fatal("numeric route disclosed a board slug in a response header")
							}
						}
					}
				}
			})
		}
	}
}
