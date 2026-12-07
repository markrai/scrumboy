package httpapi

import (
	"context"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"testing"
)

const storedControlReturnTo = "/continue\t//evil.example/"

func TestStoredBrowserOIDCReturnToRejectsLiteralControlsAtEmission(t *testing.T) {
	idp := newFakeIdP(t)
	defer idp.close()
	ts, cleanup := newTestOIDCServer(t, idp)
	defer cleanup()

	client := lastResponseClient(t)
	login, err := client.Get(ts.URL + "/api/auth/oidc/login?return_to=/dashboard")
	if err != nil {
		t.Fatal(err)
	}
	login.Body.Close()
	authorizeURL := login.Header.Get("Location")
	state := oidcRedirectState(t, authorizeURL)
	if !testOIDCService(t, ts).ReplaceStoredReturnToForTest(state, storedControlReturnTo) {
		t.Fatal("failed to replace stored browser return_to")
	}

	callback := completeOIDCProviderCallback(t, client, authorizeURL)
	if callback.StatusCode != http.StatusFound {
		t.Fatalf("browser callback status=%d", callback.StatusCode)
	}
	if got := callback.Header.Get("Location"); got != "/" {
		t.Fatalf("browser callback Location=%q, want /", got)
	}
	if !sessionCookiePresent(callback) {
		t.Fatal("collapsing a stored control destination must not skip session issuance")
	}
}

func TestStoredSensitiveOIDCReturnToRejectsLiteralControlsAtEmission(t *testing.T) {
	idp := newFakeIdP(t)
	defer idp.close()
	ts, cleanup := newTestOIDCServer(t, idp)
	defer cleanup()

	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	follow := &http.Client{Jar: jar}
	login := followOIDCLogin(t, follow, ts.URL+"/api/auth/oidc/login?return_to=/")
	login.Body.Close()

	var start map[string]any
	doJSON(t, follow, http.MethodPost, ts.URL+"/api/auth/oidc/set-password/start", map[string]any{}, &start)
	if !testOIDCService(t, ts).ReplaceStoredReturnToForTest(oidcAuthorizationState(t, start), storedControlReturnTo) {
		t.Fatal("failed to replace stored sensitive return_to")
	}

	noFollow := &http.Client{Jar: jar, CheckRedirect: useLastResponse}
	idpResp := submitOIDCAuthorizationRequest(t, noFollow, start)
	idpResp.Body.Close()
	callback := followLastRedirect(t, noFollow, idpResp.Header.Get("Location"))
	if callback.StatusCode != http.StatusFound {
		t.Fatalf("sensitive callback status=%d", callback.StatusCode)
	}
	got := callback.Header.Get("Location")
	if got != "/" {
		t.Fatalf("sensitive callback Location=%q, want /", got)
	}
	if strings.Contains(got, "evil.example") || strings.Contains(got, "\t") {
		t.Fatalf("sensitive callback leaked stored control destination: %q", got)
	}
}

func TestStoredMobileOIDCReturnToRejectsLiteralControlsAtExchange(t *testing.T) {
	idp := newFakeIdP(t)
	defer idp.close()
	ts, _, sqlDB, cleanup := newTestOIDCServerWithDB(t, idp)
	defer cleanup()

	flow := startMobileOIDCTestFlow(t, ts.URL)
	result, err := sqlDB.Exec(`UPDATE mobile_oidc_handoff_grants SET return_to = ?`, storedControlReturnTo)
	if err != nil {
		t.Fatalf("poison stored mobile return_to: %v", err)
	}
	n, err := result.RowsAffected()
	if err != nil || n != 1 {
		t.Fatalf("poisoned %d mobile grants, err=%v", n, err)
	}

	var body map[string]any
	resp, _ := doJSON(t, flow.client, http.MethodPost, ts.URL+"/api/auth/oidc/mobile/exchange", map[string]any{
		"code": flow.code, "state": flow.state, "verifier": flow.verifier,
	}, &body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("mobile exchange status=%d body=%#v", resp.StatusCode, body)
	}
	if got, _ := body["returnTo"].(string); got != "/" {
		t.Fatalf("mobile exchange returnTo=%q, want /", got)
	}
}

func TestStoredOIDCLinkReturnToRejectsLiteralControlsAtEmission(t *testing.T) {
	idp := newFakeIdP(t)
	defer idp.close()
	ts, st, cleanup := newTestOIDCServerWithStore(t, idp)
	defer cleanup()
	ctx := context.Background()
	owner, err := st.BootstrapUser(ctx, idp.email, "Password123!", "Owner")
	if err != nil {
		t.Fatal(err)
	}

	client := authenticatedOIDCTestClient(t, ts, st, owner.ID)
	start, _ := startOIDCLink(t, client, ts.URL, "Password123!", "")
	if !testOIDCService(t, ts).ReplaceStoredReturnToForTest(oidcAuthorizationState(t, start), storedControlReturnTo) {
		t.Fatal("failed to replace stored link return_to")
	}

	noFollow := &http.Client{Jar: client.Jar, CheckRedirect: useLastResponse}
	idpResp := submitOIDCAuthorizationRequest(t, noFollow, start)
	idpResp.Body.Close()
	callback := followLastRedirect(t, noFollow, idpResp.Header.Get("Location"))
	if callback.StatusCode != http.StatusFound {
		t.Fatalf("link callback status=%d", callback.StatusCode)
	}
	if got := callback.Header.Get("Location"); got != "/" {
		t.Fatalf("link callback Location=%q, want /", got)
	}
}

func lastResponseClient(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar, CheckRedirect: useLastResponse}
}

func useLastResponse(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

func oidcRedirectState(t *testing.T, location string) string {
	t.Helper()
	redirectURL, err := url.Parse(location)
	if err != nil {
		t.Fatalf("parse OIDC redirect: %v", err)
	}
	state := redirectURL.Query().Get("state")
	if state == "" {
		t.Fatalf("missing state in %s", location)
	}
	return state
}

func completeOIDCProviderCallback(t *testing.T, client *http.Client, authorizeURL string) *http.Response {
	t.Helper()
	authorize := followLastRedirect(t, client, authorizeURL)
	callback := followLastRedirect(t, client, authorize.Header.Get("Location"))
	return callback
}

func followLastRedirect(t *testing.T, client *http.Client, location string) *http.Response {
	t.Helper()
	if location == "" {
		t.Fatal("missing redirect location")
	}
	resp, err := client.Get(location)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

func sessionCookiePresent(resp *http.Response) bool {
	for _, cookie := range resp.Cookies() {
		if cookie.Name == "scrumboy_session" && cookie.Value != "" {
			return true
		}
	}
	return false
}
