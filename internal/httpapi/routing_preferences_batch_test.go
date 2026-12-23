package httpapi

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"scrumboy/internal/store"
)

func TestUserPreferencesBatch(t *testing.T) {
	ts, sqlDB, cleanup := newTestHTTPServer(t, "full")
	defer cleanup()

	ownerClient := newCookieClient(t)
	bootstrapUserClient(t, ownerClient, ts.URL, "Owner", "batch-owner@example.com", "password123")
	resp, body := doJSON(t, ownerClient, http.MethodPut, ts.URL+"/api/user/preferences", map[string]any{"key": "theme", "value": "dark"}, nil)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT preference: status=%d body=%s", resp.StatusCode, body)
	}

	st := store.New(sqlDB, nil)
	other, err := st.CreateUser(context.Background(), "batch-other@example.com", "password123", "Other")
	if err != nil {
		t.Fatal(err)
	}
	otherClient := newCookieClient(t)
	loginUserClient(t, otherClient, ts.URL, other.Email, "password123")
	endpoint := ts.URL + "/api/user/preferences?keys=theme&keys=missing"
	var batch struct {
		Values map[string]string `json:"values"`
	}
	resp, body = doJSON(t, ownerClient, http.MethodGet, endpoint, nil, &batch)
	if resp.StatusCode != http.StatusOK || len(batch.Values) != 2 || batch.Values["theme"] != "dark" || batch.Values["missing"] != "" {
		t.Fatalf("owner batch: status=%d body=%s", resp.StatusCode, body)
	}
	if !strings.Contains(resp.Header.Get("Cache-Control"), "no-store") {
		t.Fatal("batch response must not be cached")
	}
	if _, ok := batch.Values["missing"]; !ok {
		t.Fatal("missing preference omitted")
	}
	batch.Values = nil
	resp, body = doJSON(t, otherClient, http.MethodGet, endpoint, nil, &batch)
	if resp.StatusCode != http.StatusOK || len(batch.Values) != 2 || batch.Values["theme"] != "" {
		t.Fatalf("other user batch: status=%d body=%s", resp.StatusCode, body)
	}
	resp, _ = doJSON(t, newCookieClient(t), http.MethodGet, endpoint, nil, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated batch status=%d", resp.StatusCode)
	}
	for _, query := range []string{"keys=", "keys=theme&key=theme", "keys=" + strings.Repeat("x", 129), "keys=x" + strings.Repeat("&keys=x", 32)} {
		resp, _ = doJSON(t, ownerClient, http.MethodGet, ts.URL+"/api/user/preferences?"+query, nil, nil)
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("invalid batch status=%d for %s", resp.StatusCode, query)
		}
	}
	var single map[string]string
	resp, body = doJSON(t, ownerClient, http.MethodGet, ts.URL+"/api/user/preferences?key=theme", nil, &single)
	if resp.StatusCode != http.StatusOK || single["value"] != "dark" {
		t.Fatalf("single preference: status=%d body=%s", resp.StatusCode, body)
	}
}
