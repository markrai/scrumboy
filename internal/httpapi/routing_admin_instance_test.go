package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"scrumboy/internal/config"
)

func TestAdminInstanceConfig(t *testing.T) {
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("DATA_DIR", t.TempDir())
	t.Setenv("SCRUMBOY_MARKDOWN_NOTES_ENABLED", "0")
	t.Setenv("SCRUMBOY_MERMAID_NOTES_ENABLED", "1")
	t.Setenv("SCRUMBOY_ATTACHMENTS_ENABLED", "0")
	t.Setenv("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", "1")
	t.Setenv("SCRUMBOY_SMTP_PASSWORD", "instance-secret-sentinel")
	t.Setenv("SCRUMBOY_ENCRYPTION_KEY", "instance-secret-sentinel")
	cfg := config.FromEnv()
	ts, _, cleanup := newTestHTTPServerWithOptions(t, Options{
		ScrumboyMode: "full", InstanceConfig: cfg.InstanceInventory(),
		MarkdownNotesEnabled: cfg.MarkdownNotesEnabled, MermaidNotesEnabled: cfg.MermaidNotesEnabled,
	})
	defer cleanup()
	path := ts.URL + "/api/admin/instance/config"
	owner := newCookieClient(t)
	bootstrapUserClient(t, owner, ts.URL, "Owner", "instance-owner@example.com", "password123")

	var view instanceConfigResponse
	resp, body := doJSON(t, owner, http.MethodGet, path, nil, &view)
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("owner GET: status=%d cache=%q", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}
	if len(view.Settings) != 52 || len(view.Capabilities) != 9 {
		t.Fatalf("unexpected inventory sizes: %d/%d", len(view.Settings), len(view.Capabilities))
	}
	if strings.Contains(string(body), "instance-secret-sentinel") {
		t.Fatal("response exposed secret")
	}
	rows := make(map[string]config.InstanceSetting)
	for _, row := range view.Settings {
		rows[row.Key] = row
	}
	for _, key := range []string{"SCRUMBOY_MERMAID_NOTES_ENABLED", "SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES"} {
		row := rows[key]
		if row.State != "blocked" || row.Value != "false" || row.RequestedValue != "true" {
			t.Fatalf("dependency state for %s: %+v", key, row)
		}
	}
	if rows["SCRUMBOY_ENCRYPTION_KEY"].State != "invalid" {
		t.Fatal("invalid encryption key reported as usable")
	}

	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead} {
		resp, _ := doJSON(t, owner, method, path, nil, nil)
		if resp.StatusCode != http.StatusMethodNotAllowed || resp.Header.Get("Allow") != "GET" {
			t.Fatalf("%s: status=%d", method, resp.StatusCode)
		}
	}
	if resp, _ := doJSON(t, newCookieClient(t), http.MethodGet, path, nil, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d", resp.StatusCode)
	}
	for _, role := range []string{"user", "admin", "guest"} {
		email := role + "@instance.example.com"
		var created map[string]any
		resp, _ := doJSON(t, owner, http.MethodPost, ts.URL+"/api/admin/users", map[string]any{
			"name": role, "email": email, "password": "password123",
		}, &created)
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("create %s: status=%d", role, resp.StatusCode)
		}
		if role != "user" {
			rolePath := fmt.Sprintf("%s/api/admin/users/%d/role", ts.URL, int64(created["id"].(float64)))
			resp, _ := doJSON(t, owner, http.MethodPatch, rolePath, map[string]any{"role": role}, nil)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("assign %s: status=%d", role, resp.StatusCode)
			}
		}
		client := newCookieClient(t)
		loginUserClient(t, client, ts.URL, email, "password123")
		resp, _ = doJSON(t, client, http.MethodGet, path, nil, nil)
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("%s GET: status=%d", role, resp.StatusCode)
		}
	}

	var createdToken map[string]any
	resp, _ = doJSON(t, owner, http.MethodPost, ts.URL+"/api/me/tokens", map[string]any{"name": "instance-test"}, &createdToken)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("owner token creation: status=%d", resp.StatusCode)
	}
	token, ok := createdToken["token"].(string)
	if !ok || token == "" {
		t.Fatal("missing owner API token")
	}
	req, err := http.NewRequest(http.MethodGet, path, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	tokenResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	tokenResp.Body.Close()
	if tokenResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bearer-only request status=%d", tokenResp.StatusCode)
	}
}

func TestAdminInstanceConfigAnonymous(t *testing.T) {
	ts, _, cleanup := newTestHTTPServer(t, "anonymous")
	defer cleanup()
	resp, _ := doJSON(t, newCookieClient(t), http.MethodGet, ts.URL+"/api/admin/instance/config", nil, nil)
	if resp.StatusCode != http.StatusNotFound || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("anonymous GET: status=%d", resp.StatusCode)
	}
}
