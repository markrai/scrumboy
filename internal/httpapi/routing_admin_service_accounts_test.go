package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"scrumboy/internal/store"
)

// REST transport for the settings UI. The store owns the authorization matrix; these tests pin that
// the routes surface it correctly (status codes, one-time plaintext, no-store) and add nothing new.

func serviceAccountRESTClient(t *testing.T, f *serviceAccountHTTPFixture, role string) *http.Client {
	t.Helper()
	email := role + "@example.com"
	resp, body := doJSON(t, f.owner, http.MethodPost, f.ts+"/api/admin/users", map[string]any{
		"email": email, "password": "password123", "name": strings.ToUpper(role[:1]) + role[1:],
	}, nil)
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		t.Fatalf("create %s: %d %s", role, resp.StatusCode, body)
	}
	var created struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(body, &created); err != nil || created.ID == 0 {
		t.Fatalf("create %s: bad body %s", role, body)
	}
	if role == "admin" {
		resp, body = doJSON(t, f.owner, http.MethodPatch, fmt.Sprintf("%s/api/admin/users/%d/role", f.ts, created.ID), map[string]any{"role": "admin"}, nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("promote: %d %s", resp.StatusCode, body)
		}
	}
	c := newCookieClient(t)
	resp, body = doJSON(t, c, http.MethodPost, f.ts+"/api/auth/login", map[string]any{"email": email, "password": "password123"}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login %s: %d %s", role, resp.StatusCode, body)
	}
	return c
}

func TestServiceAccountREST_OwnerLifecycle(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)

	resp, body := doJSON(t, f.owner, http.MethodPost, f.ts+"/api/admin/service-accounts", map[string]any{"name": "  plans-bot  "}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create: %d %s", resp.StatusCode, body)
	}
	var acct serviceAccountJSON
	if err := json.Unmarshal(body, &acct); err != nil || acct.UserID == 0 || acct.Name != "plans-bot" {
		t.Fatalf("create body = %s (%v)", body, err)
	}

	resp, body = doJSON(t, f.owner, http.MethodGet, f.ts+"/api/admin/service-accounts?limit=100", nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "plans-bot") {
		t.Fatalf("list: %d %s", resp.StatusCode, body)
	}

	tokensURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, acct.UserID)
	resp, body = doJSON(t, f.owner, http.MethodPost, tokensURL, map[string]any{"name": "prod"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint: %d %s", resp.StatusCode, body)
	}
	if cc := resp.Header.Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("mint Cache-Control = %q, want no-store", cc)
	}
	var minted struct {
		TokenID int64  `json:"tokenId"`
		Token   string `json:"token"`
	}
	if err := json.Unmarshal(body, &minted); err != nil || minted.Token == "" || minted.TokenID == 0 {
		t.Fatalf("mint body = %s (%v)", body, err)
	}

	// The plaintext is never listed again.
	resp, body = doJSON(t, f.owner, http.MethodGet, tokensURL+"?limit=100", nil, nil)
	if resp.StatusCode != http.StatusOK || strings.Contains(string(body), minted.Token) || !strings.Contains(string(body), "prod") {
		t.Fatalf("list tokens: %d %s", resp.StatusCode, body)
	}

	resp, body = doJSON(t, f.owner, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-tokens/%d", f.ts, minted.TokenID), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("revoke: %d %s", resp.StatusCode, body)
	}
	_, body = doJSON(t, f.owner, http.MethodGet, tokensURL+"?limit=100", nil, nil)
	if !strings.Contains(string(body), "revokedAt") {
		t.Fatalf("token not marked revoked: %s", body)
	}

	resp, body = doJSON(t, f.owner, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-accounts/%d", f.ts, acct.UserID), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete: %d %s", resp.StatusCode, body)
	}
	_, body = doJSON(t, f.owner, http.MethodGet, f.ts+"/api/admin/service-accounts?limit=100", nil, nil)
	if strings.Contains(string(body), "plans-bot") {
		t.Fatalf("deleted account still listed: %s", body)
	}
}

func TestServiceAccountREST_AdminCanListAndCreateButNotMintOrDelete(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	admin := serviceAccountRESTClient(t, f, "admin")

	resp, body := doJSON(t, admin, http.MethodGet, f.ts+"/api/admin/service-accounts", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin list: %d %s", resp.StatusCode, body)
	}
	resp, body = doJSON(t, admin, http.MethodPost, f.ts+"/api/admin/service-accounts", map[string]any{"name": "by-admin"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("admin create: %d %s", resp.StatusCode, body)
	}
	tokensURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.svc.ID)
	resp, body = doJSON(t, admin, http.MethodGet, tokensURL, nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin list tokens: %d %s", resp.StatusCode, body)
	}

	resp, body = doJSON(t, admin, http.MethodPost, tokensURL, map[string]any{}, nil)
	if resp.StatusCode != http.StatusForbidden || strings.Contains(string(body), `"token"`) {
		t.Fatalf("admin mint: %d %s, want 403 and no token", resp.StatusCode, body)
	}
	resp, body = doJSON(t, admin, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-accounts/%d", f.ts, f.svc.ID), nil, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("admin delete: %d %s, want 403", resp.StatusCode, body)
	}
	autoJoinURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/auto-join", f.ts, f.svc.ID)
	resp, body = doJSON(t, admin, http.MethodPatch, autoJoinURL, map[string]any{"role": "viewer"}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("admin auto-join mutation: %d %s, want 403", resp.StatusCode, body)
	}
	backfillURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/project-memberships/backfill", f.ts, f.svc.ID)
	resp, body = doJSON(t, admin, http.MethodPost, backfillURL, map[string]any{"role": "viewer"}, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("admin backfill mutation: %d %s, want 403", resp.StatusCode, body)
	}
}

func TestServiceAccountREST_AutoJoinPolicyAndExplicitBackfill(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	ctx := store.WithUserID(context.Background(), f.ownerID)
	project, err := f.st.CreateProject(ctx, "Existing auto-join project")
	if err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("%s/api/admin/service-accounts/%d/auto-join", f.ts, f.svc.ID)
	backfillURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/project-memberships/backfill", f.ts, f.svc.ID)

	resp, body := doJSON(t, f.owner, http.MethodPatch, url, map[string]any{"role": "viewer"}, nil)
	if resp.StatusCode != http.StatusOK || strings.Contains(string(body), "projectsJoined") {
		t.Fatalf("policy update: %d %s", resp.StatusCode, body)
	}
	if role, err := f.st.GetProjectRole(context.Background(), project.ID, f.svc.ID); err != nil || role != "" {
		t.Fatalf("ordinary policy update restored membership: role=%q err=%v", role, err)
	}
	if events := f.collector.snapshot(); len(events) != 0 {
		t.Fatalf("policy-only update published membership events: %+v", events)
	}

	resp, body = doJSON(t, f.owner, http.MethodPost, backfillURL, map[string]any{"role": "contributor"}, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"projectsJoined":1`) {
		t.Fatalf("explicit backfill: %d %s", resp.StatusCode, body)
	}
	if role, err := f.st.GetProjectRole(context.Background(), project.ID, f.svc.ID); err != nil || role != store.RoleContributor {
		t.Fatalf("backfilled role=%q err=%v", role, err)
	}
	accounts, _, err := f.st.ListServiceAccounts(context.Background(), f.ownerID, 10, nil)
	if err != nil || len(accounts) != 1 || accounts[0].AutoJoinRole != store.RoleViewer {
		t.Fatalf("backfill changed future policy: accounts=%+v err=%v", accounts, err)
	}
	events := f.collector.snapshot()
	if len(events) != 2 || events[0].Type != "board.members_updated" || events[1].Type != "project.membership" {
		t.Fatalf("backfill events=%+v, want ordered post-commit membership events", events)
	}

	resp, body = doJSON(t, f.owner, http.MethodPatch, url, map[string]any{"role": nil}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("disable: %d %s", resp.StatusCode, body)
	}
	if role, err := f.st.GetProjectRole(context.Background(), project.ID, f.svc.ID); err != nil || role != store.RoleContributor {
		t.Fatalf("disable revoked membership: role=%q err=%v", role, err)
	}
}

func TestServiceAccountREST_BackfillFailurePublishesNothing(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	ctx := store.WithUserID(context.Background(), f.ownerID)
	project, err := f.st.CreateProject(ctx, "Backfill event rollback")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`
CREATE TRIGGER fail_rest_auto_join_audit
BEFORE INSERT ON audit_events
WHEN NEW.action = 'member_added'
BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END`); err != nil {
		t.Fatal(err)
	}
	url := fmt.Sprintf("%s/api/admin/service-accounts/%d/project-memberships/backfill", f.ts, f.svc.ID)
	resp, body := doJSON(t, f.owner, http.MethodPost, url, map[string]any{"role": "viewer"}, nil)
	if resp.StatusCode < 500 {
		t.Fatalf("failed backfill: %d %s, want server failure", resp.StatusCode, body)
	}
	if role, err := f.st.GetProjectRole(context.Background(), project.ID, f.svc.ID); err != nil || role != "" {
		t.Fatalf("failed backfill membership role=%q err=%v", role, err)
	}
	if events := f.collector.snapshot(); len(events) != 0 {
		t.Fatalf("failed transaction published membership events: %+v", events)
	}
}

func TestServiceAccountREST_ServiceTokenCannotAdministerAutoJoin(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	tokensURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.svc.ID)
	resp, body := doJSON(t, f.owner, http.MethodPost, tokensURL, map[string]any{"name": "restricted"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint prerequisite: %d %s", resp.StatusCode, body)
	}
	var minted struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &minted); err != nil || minted.Token == "" {
		t.Fatalf("decode minted token: %v body=%s", err, body)
	}
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPatch, fmt.Sprintf("%s/api/admin/service-accounts/%d/auto-join", f.ts, f.svc.ID), `{"role":"viewer"}`},
		{http.MethodPost, fmt.Sprintf("%s/api/admin/service-accounts/%d/project-memberships/backfill", f.ts, f.svc.ID), `{"role":"viewer"}`},
	} {
		req, err := http.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+minted.Token)
		req.Header.Set("X-Scrumboy", "1")
		got, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		responseBody, _ := io.ReadAll(got.Body)
		_ = got.Body.Close()
		if got.StatusCode != http.StatusUnauthorized {
			t.Errorf("service token %s %s: %d %s, want session-only 401", tc.method, tc.path, got.StatusCode, responseBody)
		}
	}
	if n := func() int {
		var n int
		_ = f.db.QueryRow(`SELECT COUNT(*) FROM service_account_auto_join WHERE user_id = ?`, f.svc.ID).Scan(&n)
		return n
	}(); n != 0 {
		t.Fatalf("service token changed policy: %d rows", n)
	}
}

// Admins may revoke service tokens (reducing access only); Owners mint, Admins revoke.
func TestServiceAccountREST_AdminCanRevokeServiceToken(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	admin := serviceAccountRESTClient(t, f, "admin")

	tokensURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.svc.ID)
	resp, body := doJSON(t, f.owner, http.MethodPost, tokensURL, map[string]any{"name": "admin-revokes"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("owner mint: %d %s", resp.StatusCode, body)
	}
	var minted struct {
		TokenID int64  `json:"tokenId"`
		Token   string `json:"token"`
	}
	if err := json.Unmarshal(body, &minted); err != nil || minted.TokenID == 0 || minted.Token == "" {
		t.Fatalf("mint body = %s (%v)", body, err)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), minted.Token); err != nil {
		t.Fatalf("minted credential must authenticate before revoke: %v", err)
	}

	resp, body = doJSON(t, admin, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-tokens/%d", f.ts, minted.TokenID), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin revoke: %d %s", resp.StatusCode, body)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), minted.Token); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("revoked credential still authenticates: %v", err)
	}
	_, body = doJSON(t, admin, http.MethodGet, tokensURL+"?limit=100", nil, nil)
	if !strings.Contains(string(body), "revokedAt") {
		t.Fatalf("token not marked revoked after admin revoke: %s", body)
	}
}

func TestServiceAccountREST_PlainUserAndAnonymousAreRejected(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	user := serviceAccountRESTClient(t, f, "user")
	anon := newCookieClient(t)
	tokensURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.svc.ID)

	for _, tc := range []struct{ method, url string }{
		{http.MethodGet, f.ts + "/api/admin/service-accounts"},
		{http.MethodPost, f.ts + "/api/admin/service-accounts"},
		{http.MethodGet, tokensURL},
		{http.MethodPost, tokensURL},
		{http.MethodDelete, fmt.Sprintf("%s/api/admin/service-accounts/%d", f.ts, f.svc.ID)},
		{http.MethodPatch, fmt.Sprintf("%s/api/admin/service-accounts/%d/auto-join", f.ts, f.svc.ID)},
		{http.MethodPost, fmt.Sprintf("%s/api/admin/service-accounts/%d/project-memberships/backfill", f.ts, f.svc.ID)},
		{http.MethodDelete, f.ts + "/api/admin/service-tokens/1"},
	} {
		resp, body := doJSON(t, user, tc.method, tc.url, map[string]any{"name": "x"}, nil)
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("user %s %s: %d %s, want 403", tc.method, tc.url, resp.StatusCode, body)
		}
		resp, body = doJSON(t, anon, tc.method, tc.url, map[string]any{"name": "x"}, nil)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("anon %s %s: %d %s, want 401", tc.method, tc.url, resp.StatusCode, body)
		}
	}
}

func TestServiceAccountREST_Validation(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	base := f.ts + "/api/admin/service-accounts"

	cases := []struct {
		name, method, url string
		body              any
		want              int
	}{
		{"blank name", http.MethodPost, base, map[string]any{"name": "   "}, http.StatusBadRequest},
		{"bad limit", http.MethodGet, base + "?limit=0", nil, http.StatusBadRequest},
		{"huge limit", http.MethodGet, base + "?limit=100000", nil, http.StatusBadRequest},
		{"bad id", http.MethodDelete, base + "/abc", nil, http.StatusBadRequest},
		{"wrong method on id", http.MethodGet, fmt.Sprintf("%s/%d", base, f.svc.ID), nil, http.StatusMethodNotAllowed},
		{"invalid auto-join role", http.MethodPatch, fmt.Sprintf("%s/%d/auto-join", base, f.svc.ID), map[string]any{"role": "owner"}, http.StatusBadRequest},
		{"backfill is not a policy field", http.MethodPatch, fmt.Sprintf("%s/%d/auto-join", base, f.svc.ID), map[string]any{"backfill": true}, http.StatusBadRequest},
		{"invalid backfill role", http.MethodPost, fmt.Sprintf("%s/%d/project-memberships/backfill", base, f.svc.ID), map[string]any{"role": "owner"}, http.StatusBadRequest},
		{"unknown subpath", http.MethodGet, fmt.Sprintf("%s/%d/nope", base, f.svc.ID), nil, http.StatusNotFound},
		{"bad token cursor", http.MethodGet, fmt.Sprintf("%s/%d/tokens?cursor=x", base, f.svc.ID), nil, http.StatusBadRequest},
		{"bad token id", http.MethodDelete, f.ts + "/api/admin/service-tokens/0", nil, http.StatusBadRequest},
		{"wrong method on token", http.MethodGet, f.ts + "/api/admin/service-tokens/1", nil, http.StatusMethodNotAllowed},
	}
	for _, tc := range cases {
		resp, body := doJSON(t, f.owner, tc.method, tc.url, tc.body, nil)
		if resp.StatusCode != tc.want {
			t.Errorf("%s: %d %s, want %d", tc.name, resp.StatusCode, body, tc.want)
		}
	}
}

// An Admin must not be able to reach human accounts or their personal API tokens through the
// service-account routes: the id must belong to a service account, not just pass the role gate.
func TestServiceAccountREST_AdminCannotTouchHumanAccountsOrTokens(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	admin := serviceAccountRESTClient(t, f, "admin")

	// Deterministic fixture: Owner's personal API token via /api/me/tokens (response uses "id").
	resp, body := doJSON(t, f.owner, http.MethodPost, f.ts+"/api/me/tokens", map[string]any{"name": "personal-containment"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("personal token mint prerequisite failed: %d %s", resp.StatusCode, body)
	}
	var personal struct {
		ID    int64  `json:"id"`
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &personal); err != nil || personal.ID == 0 || personal.Token == "" {
		t.Fatalf("personal token fixture unusable: %s (%v)", body, err)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), personal.Token); err != nil {
		t.Fatalf("personal token must authenticate before containment checks: %v", err)
	}

	resp, body = doJSON(t, admin, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-tokens/%d", f.ts, personal.ID), nil, nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("admin revoke owner's personal token: %d %s, want 404", resp.StatusCode, body)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), personal.Token); err != nil {
		t.Fatalf("personal token must still authenticate after rejected service-token revoke: %v", err)
	}
	resp, body = doJSON(t, admin, http.MethodGet, fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.ownerID), nil, nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("admin list human's tokens: %d %s, want 404", resp.StatusCode, body)
	}
	resp, body = doJSON(t, f.owner, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-accounts/%d", f.ts, f.ownerID), nil, nil)
	if resp.StatusCode < 400 {
		t.Errorf("owner delete human via service route: %d %s, want error", resp.StatusCode, body)
	}
	// The owner is still there and can still list accounts.
	resp, body = doJSON(t, f.owner, http.MethodGet, f.ts+"/api/admin/service-accounts", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Errorf("owner list after attempts: %d %s", resp.StatusCode, body)
	}
}

func TestServiceAccountREST_MintedCredentialWorksUntilRevokeOrAccountDelete(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	ctx := store.WithUserID(context.Background(), f.ownerID)
	project, err := f.st.CreateProject(ctx, "SA Credential Project")
	if err != nil {
		t.Fatalf("create project: %v", err)
	}
	if err := f.st.AddProjectMember(ctx, f.ownerID, project.ID, f.svc.ID, store.RoleViewer); err != nil {
		t.Fatalf("add service member: %v", err)
	}

	tokensURL := fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.svc.ID)
	resp, body := doJSON(t, f.owner, http.MethodPost, tokensURL, map[string]any{"name": "lifecycle"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint: %d %s", resp.StatusCode, body)
	}
	var minted struct {
		TokenID int64  `json:"tokenId"`
		Token   string `json:"token"`
	}
	if err := json.Unmarshal(body, &minted); err != nil || minted.Token == "" || minted.TokenID == 0 {
		t.Fatalf("mint body = %s (%v)", body, err)
	}
	authenticated, err := f.st.GetUserByAPIToken(context.Background(), minted.Token)
	if err != nil || authenticated.ID != f.svc.ID || !authenticated.IsService {
		t.Fatalf("minted auth = %+v, %v", authenticated, err)
	}
	role, err := f.st.GetProjectRole(context.Background(), project.ID, authenticated.ID)
	if err != nil || role != store.RoleViewer {
		t.Fatalf("intended project permission = %v, %v", role, err)
	}

	resp, body = doJSON(t, f.owner, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-tokens/%d", f.ts, minted.TokenID), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("revoke: %d %s", resp.StatusCode, body)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), minted.Token); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("after revoke: %v", err)
	}

	resp, body = doJSON(t, f.owner, http.MethodPost, tokensURL, map[string]any{"name": "pre-delete"}, nil)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("second mint: %d %s", resp.StatusCode, body)
	}
	var second struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(body, &second); err != nil || second.Token == "" {
		t.Fatalf("second mint body = %s (%v)", body, err)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), second.Token); err != nil {
		t.Fatalf("second mint must authenticate: %v", err)
	}
	resp, body = doJSON(t, f.owner, http.MethodDelete, fmt.Sprintf("%s/api/admin/service-accounts/%d", f.ts, f.svc.ID), nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete account: %d %s", resp.StatusCode, body)
	}
	if _, err := f.st.GetUserByAPIToken(context.Background(), second.Token); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("after account delete: %v", err)
	}
}

func TestWriteServiceAdminErr_RedactsUnexpectedInternals(t *testing.T) {
	sensitive := fmt.Errorf(`sql: SELECT * FROM secret_credentials WHERE path='/var/lib/scrumboy.db' value too large`)
	rr := httptest.NewRecorder()
	writeServiceAdminErr(rr, sensitive)
	if rr.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rr.Code)
	}
	body := decodeAPIErrorTestBody(t, rr)
	if body.Error.Code != "INTERNAL" || body.Error.Message != "internal error" {
		t.Fatalf("envelope = %+v", body.Error)
	}
	raw := rr.Body.String()
	for _, leak := range []string{"secret_credentials", "too large", "SELECT", "/var/lib", "scrumboy.db"} {
		if strings.Contains(raw, leak) {
			t.Fatalf("client response leaks %q: %s", leak, raw)
		}
	}
}

func TestWriteServiceAdminErr_PreservesTypedFailures(t *testing.T) {
	cases := []struct {
		name    string
		err     error
		status  int
		code    string
		message string
	}{
		{"unauthorized", store.ErrUnauthorized, http.StatusForbidden, "FORBIDDEN", "forbidden"},
		{"not found", store.ErrNotFound, http.StatusNotFound, "NOT_FOUND", "not found"},
		{"conflict", fmt.Errorf("%w: sole maintainer", store.ErrConflict), http.StatusConflict, "CONFLICT", "conflict: sole maintainer"},
		{"validation", fmt.Errorf("%w: invalid name", store.ErrValidation), http.StatusBadRequest, "VALIDATION_ERROR", "validation: invalid name"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			writeServiceAdminErr(rr, tc.err)
			if rr.Code != tc.status {
				t.Fatalf("status = %d, want %d body=%s", rr.Code, tc.status, rr.Body.String())
			}
			body := decodeAPIErrorTestBody(t, rr)
			if body.Error.Code != tc.code {
				t.Fatalf("code = %q, want %q", body.Error.Code, tc.code)
			}
			if body.Error.Message != tc.message {
				t.Fatalf("message = %q, want %q", body.Error.Message, tc.message)
			}
		})
	}
}

func TestServiceAccountREST_CSRFRequiredOnMutations(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	base, err := url.Parse(f.ts)
	if err != nil {
		t.Fatal(err)
	}
	paths := []struct {
		method, path string
	}{
		{http.MethodPost, f.ts + "/api/admin/service-accounts"},
		{http.MethodDelete, fmt.Sprintf("%s/api/admin/service-accounts/%d", f.ts, f.svc.ID)},
		{http.MethodPatch, fmt.Sprintf("%s/api/admin/service-accounts/%d/auto-join", f.ts, f.svc.ID)},
		{http.MethodPost, fmt.Sprintf("%s/api/admin/service-accounts/%d/project-memberships/backfill", f.ts, f.svc.ID)},
		{http.MethodPost, fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.svc.ID)},
		{http.MethodDelete, f.ts + "/api/admin/service-tokens/1"},
	}
	for _, tc := range paths {
		req, err := http.NewRequest(tc.method, tc.path, strings.NewReader(`{"name":"x"}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		// Session cookie without X-Scrumboy must still be CSRF-rejected.
		for _, c := range f.owner.Jar.Cookies(base) {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(body), "missing X-Scrumboy header") {
			t.Errorf("%s %s: %d %s, want CSRF 403", tc.method, tc.path, resp.StatusCode, body)
		}
	}
}

// A human user id is not a service account: minting for one must fail and return no plaintext.
func TestServiceAccountREST_CannotMintForHumanUser(t *testing.T) {
	f, _ := newServiceAccountHTTPFixture(t)
	resp, body := doJSON(t, f.owner, http.MethodPost, fmt.Sprintf("%s/api/admin/service-accounts/%d/tokens", f.ts, f.ownerID), map[string]any{}, nil)
	if resp.StatusCode < 400 || strings.Contains(string(body), `"token"`) {
		t.Fatalf("mint for human: %d %s", resp.StatusCode, body)
	}
}
