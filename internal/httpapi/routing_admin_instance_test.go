package httpapi

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"scrumboy/internal/config"
	"scrumboy/internal/oidc"
	"scrumboy/internal/store"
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

func TestAdminInstanceConfigOIDCReadiness(t *testing.T) {
	var discoveryRequests atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		discoveryRequests.Add(1)
		http.NotFound(w, r)
	}))
	defer provider.Close()
	const identifier = "inst3r-oidc-client-id"
	const secret = "inst3r-oidc-client-secret"
	const validCallback = "http://127.0.0.1:8080/api/auth/oidc/callback?mode=fixture"
	for _, tc := range []struct {
		name, issuer, redirect, localAuthDisabled, state, invalidKey, localState string
	}{
		{"unset", "", "", "", "not_configured", "", "disabled"},
		{"incomplete", provider.URL, "", "true", "blocked", "", "blocked"},
		{"invalid issuer", "inst3r-issuer-is-not-a-url", validCallback, "", "invalid", "SCRUMBOY_OIDC_ISSUER", "disabled"},
		{"invalid issuer with local auth disabled", provider.URL + "/realm?query=1", validCallback, "true", "invalid", "SCRUMBOY_OIDC_ISSUER", "enabled"},
		{"invalid redirect", provider.URL, "/api/auth/oidc/callback", "true", "invalid", "SCRUMBOY_OIDC_REDIRECT_URL", "enabled"},
		{"redirect fragment", provider.URL, validCallback + "#fragment", "", "invalid", "SCRUMBOY_OIDC_REDIRECT_URL", "disabled"},
		{"valid loopback", provider.URL + "/realm/", validCallback, "", "enabled", "", "disabled"},
		{"valid HTTPS and local auth disabled", "https://oidc-fixture.invalid/realm", "https://[::1]:8443/callback", "true", "enabled", "", "enabled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DATA_DIR", t.TempDir())
			t.Setenv("SQLITE_PATH", "")
			t.Setenv("SCRUMBOY_OIDC_ISSUER", tc.issuer)
			t.Setenv("SCRUMBOY_OIDC_REDIRECT_URL", tc.redirect)
			t.Setenv("SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", tc.localAuthDisabled)
			clientID, clientSecret := identifier, secret
			if tc.state == "not_configured" {
				clientID, clientSecret = "", ""
			}
			t.Setenv("SCRUMBOY_OIDC_CLIENT_ID", clientID)
			t.Setenv("SCRUMBOY_OIDC_CLIENT_SECRET", clientSecret)
			cfg := config.FromEnv()
			opts := Options{ScrumboyMode: "full", InstanceConfig: cfg.InstanceInventory()}
			if cfg.OIDCEnabled() {
				opts.OIDCService = oidc.New(oidc.Config{
					IssuerCanonical: cfg.OIDCIssuerCanonical, RedirectURL: cfg.OIDCRedirectURL,
					ClientID: cfg.OIDCClientID, ClientSecret: cfg.OIDCClientSecret,
					LocalAuthDisabled: cfg.OIDCLocalAuthDisabled,
				})
			}
			ts, sqlDB, cleanup := newTestHTTPServerWithOptions(t, opts)
			defer cleanup()
			st := store.New(sqlDB, nil)
			owner, err := st.BootstrapUser(t.Context(), "owner@fixture.test", "password123", "Owner")
			if err != nil {
				t.Fatal(err)
			}
			client := newCookieClient(t)
			replaceOIDCSessionCookie(t, client, ts, st, owner.ID)

			var view instanceConfigResponse
			resp, body := doJSON(t, client, http.MethodGet, ts.URL+"/api/admin/instance/config", nil, &view)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("inspector HTTP status = %d", resp.StatusCode)
			}
			if view.Capabilities[0].Key != "oidc" || view.Capabilities[0].State != tc.state {
				t.Fatalf("OIDC capability = %+v, want %s", view.Capabilities[0], tc.state)
			}
			if tc.invalidKey != "" && view.Capabilities[0].Reason != "invalid_input" {
				t.Fatalf("invalid OIDC must report a bounded reason: %+v", view.Capabilities[0])
			}
			for _, row := range view.Settings {
				switch row.Key {
				case tc.invalidKey:
					if row.State != "invalid" || row.Reason != "invalid_input" {
						t.Errorf("%s did not report an invalid URI", row.Key)
					}
				case "SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED":
					if row.State != tc.localState {
						t.Errorf("local auth disabled row = %s, want %s", row.State, tc.localState)
					}
				}
			}
			for _, value := range []string{tc.issuer, tc.redirect, identifier, secret} {
				if value != "" && strings.Contains(string(body), value) {
					t.Fatal("OIDC data was serialized by the inspector")
				}
			}
		})
	}
	if got := discoveryRequests.Load(); got != 0 {
		t.Fatalf("inspector reached the local OIDC provider %d times", got)
	}
}
