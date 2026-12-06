package oidc

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDiscoverProvider(t *testing.T) {
	tests := []struct {
		name             string
		advertisedIssuer func(base string) string
		wantErr          bool
		wantRequests     int
	}{
		{
			name: "canonical issuer succeeds first attempt",
			advertisedIssuer: func(base string) string {
				return base
			},
			wantRequests: 1,
		},
		{
			name: "trailing slash issuer succeeds second attempt",
			advertisedIssuer: func(base string) string {
				return base + "/"
			},
			wantRequests: 2,
		},
		{
			name: "mismatched host fails",
			advertisedIssuer: func(base string) string {
				return "http://evil.example.com"
			},
			wantErr:      true,
			wantRequests: 2,
		},
		{
			name: "mismatched scheme fails",
			advertisedIssuer: func(base string) string {
				return "https://" + strings.TrimPrefix(base, "http://")
			},
			wantErr:      true,
			wantRequests: 2,
		},
		{
			name: "mismatched path fails",
			advertisedIssuer: func(base string) string {
				return base + "/other"
			},
			wantErr:      true,
			wantRequests: 2,
		},
		{
			name: "unrelated issuer fails",
			advertisedIssuer: func(base string) string {
				return "https://attacker.example/realms/x"
			},
			wantErr:      true,
			wantRequests: 2,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var requests atomic.Int32
			var baseURL string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if r.URL.Path != "/.well-known/openid-configuration" {
					http.NotFound(w, r)
					return
				}

				issuer := tt.advertisedIssuer(baseURL)
				endpointBase := strings.TrimRight(issuer, "/")
				discovery := map[string]any{
					"issuer":                                issuer,
					"authorization_endpoint":                endpointBase + "/authorize",
					"token_endpoint":                        endpointBase + "/token",
					"jwks_uri":                              endpointBase + "/jwks",
					"response_types_supported":              []string{"code"},
					"subject_types_supported":               []string{"public"},
					"id_token_signing_alg_values_supported": []string{"RS256"},
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(discovery)
			}))
			defer srv.Close()
			baseURL = srv.URL

			provider, err := discoverProvider(context.Background(), srv.URL)
			if tt.wantErr {
				if err == nil {
					t.Fatal("expected discovery error, got nil")
				}
				msg := err.Error()
				if !strings.Contains(msg, `oidc discovery failed for "`) {
					t.Fatalf("expected discovery prefix in error, got %q", msg)
				}
				if !strings.Contains(msg, srv.URL+"/") {
					t.Fatalf("expected trailing-slash variant in error, got %q", msg)
				}
			} else {
				if err != nil {
					t.Fatalf("discoverProvider: %v", err)
				}
				if provider == nil {
					t.Fatal("expected provider, got nil")
				}
			}

			if got := int(requests.Load()); got != tt.wantRequests {
				t.Fatalf("discovery requests = %d, want %d", got, tt.wantRequests)
			}
		})
	}
}

func TestSanitizeReturnTo(t *testing.T) {
	oauth := "/oauth/authorize?response_type=code&redirect_uri=https%3A%2F%2Fclient.example%2Fcallback&return_to=https://attacker.example&state=a%2Bb"
	tests := []struct {
		name string
		in   string
		want string
	}{
		{"empty", "", "/"},
		{"root", "/", "/"},
		{"simple path", "/dashboard", "/dashboard"},
		{"attachment download", "/attachments/11111111-1111-4111-8111-111111111111", "/attachments/11111111-1111-4111-8111-111111111111"},
		{"path with query", "/board?slug=abc", "/board?slug=abc"},
		{"spaces around valid path", "  /projects?from=auth  ", "/projects?from=auth"},
		{"oauth authorize with encoded redirect and external-looking query value", oauth, oauth},
		{"encoded tab in query is preserved", "/board?q=a%09b", "/board?q=a%09b"},
		{"literal percent in query", "/search?q=100%25+done", "/search?q=100%25+done"},
		{"double slash", "//evil.com", "/"},
		{"scheme", "https://evil.com", "/"},
		{"backslash", "/foo\\bar", "/"},
		{"encoded backslash", "/foo%5cbar", "/"},
		{"encoded double slash", "%2f%2f", "/"},
		{"encoded protocol-relative path", "/%2f%2fevil.example/path", "/"},
		{"encoded protocol-relative uppercase", "/%2F%2Fevil.example/path", "/"},
		{"dot traversal", "/../../etc/passwd", "/"},
		{"single dot segment", "/foo/./bar", "/"},
		{"double dot segment", "/foo/../bar", "/"},
		{"newline", "/foo\nbar", "/"},
		{"carriage return", "/foo\rbar", "/"},
		{"null byte", "/foo\x00bar", "/"},
		{"tab", "/foo\tbar", "/"},
		{"encoded tab", "/foo%09bar", "/"},
		{"leading tab", "\t/dashboard", "/"},
		{"trailing tab", "/dashboard\t", "/"},
		{"leading encoded tab", "%09/dashboard", "/"},
		{"del", "/foo\x7fbar", "/"},
		{"encoded del", "/foo%7Fbar", "/"},
		{"literal tab in query", "/board?q=foo\tbar", "/"},
		{"invalid percent", "/foo%", "/"},
		{"fragment", "/foo#bar", "/"},
		{"no leading slash", "dashboard", "/"},
		{"protocol relative", "//evil.com/path", "/"},
		{"contains scheme mid-path", "/foo://bar", "/"},
		{"encoded dot dot", "%2e%2e", "/"},
		{"nested path", "/projects/123/board", "/projects/123/board"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := SanitizeReturnTo(tt.in)
			if got != tt.want {
				t.Errorf("SanitizeReturnTo(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}

	for c := rune(0); c <= 0x1F; c++ {
		literal := "/foo" + string(c) + "bar"
		if got := SanitizeReturnTo(literal); got != "/" {
			t.Errorf("literal C0 U+%02X: SanitizeReturnTo(%q) = %q, want /", c, literal, got)
		}
		encoded := "/foo%" + strings.ToUpper(hexByte(byte(c))) + "bar"
		if got := SanitizeReturnTo(encoded); got != "/" {
			t.Errorf("encoded C0 U+%02X: SanitizeReturnTo(%q) = %q, want /", c, encoded, got)
		}
	}
}

func hexByte(b byte) string {
	const digits = "0123456789ABCDEF"
	return string([]byte{digits[b>>4], digits[b&0x0F]})
}

func TestSafeReturnToPath(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want bool
	}{
		{"empty", "", false},
		{"root", "/", true},
		{"local path", "/dashboard", true},
		{"local path with nested segments", "/projects/alpha/board", true},
		{"protocol-relative", "//evil.example", false},
		{"backslash in second position", "/\\evil.example", false},
		{"no leading slash", "dashboard", false},
		{"scheme in path", "/http://evil.example", false},
		{"fragment", "/dashboard#x", false},
		{"dot segment", "/foo/./bar", false},
		{"dotdot segment", "/foo/../bar", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := safeReturnToPath(tc.in); got != tc.want {
				t.Fatalf("safeReturnToPath(%q) = %v, want %v", tc.in, got, tc.want)
			}
		})
	}
}

func TestTrustedReturnToIsNotASubstituteSanitizer(t *testing.T) {
	encodedTab := "/foo%09bar"
	if got := SanitizeReturnTo(encodedTab); got != "/" {
		t.Fatalf("SanitizeReturnTo(%q) = %q, want /", encodedTab, got)
	}
	if got := TrustedReturnTo(encodedTab); got == "/" {
		t.Fatalf("TrustedReturnTo unexpectedly rejected unsanitized %q; the weaker validator must stay off untrusted input", encodedTab)
	}

	oauth := "/oauth/authorize?response_type=code&redirect_uri=https%3A%2F%2Fclient.example%2Fcallback&return_to=https://attacker.example&state=a%2Bb"
	sanitized := SanitizeReturnTo(oauth)
	if sanitized != oauth {
		t.Fatalf("SanitizeReturnTo mutated OAuth query: got %q", sanitized)
	}
	if got := TrustedReturnTo(sanitized); got != sanitized {
		t.Fatalf("TrustedReturnTo mutated already-sanitized OAuth dest: got %q want %q", got, sanitized)
	}
	if got := SanitizeReturnTo(sanitized); got != sanitized {
		t.Fatalf("second SanitizeReturnTo mutated already-sanitized OAuth dest: got %q", got)
	}

	attachment := "/attachments/11111111-1111-4111-8111-111111111111"
	if got := TrustedReturnTo(SanitizeReturnTo(attachment)); got != attachment {
		t.Fatalf("repeated sanitization changed attachment dest: %q", got)
	}

	encodedPercent := "/files/100%25done"
	literalPercent := SanitizeReturnTo(encodedPercent)
	if literalPercent != "/files/100%done" {
		t.Fatalf("SanitizeReturnTo(%q) = %q, want /files/100%%done", encodedPercent, literalPercent)
	}
	if got := TrustedReturnTo(literalPercent); got != literalPercent {
		t.Fatalf("TrustedReturnTo decoded an already-sanitized literal percent: got %q want %q", got, literalPercent)
	}
}

func TestNormalizeIssuer(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"https://auth.example.com", "https://auth.example.com"},
		{"https://auth.example.com/", "https://auth.example.com"},
		{"https://auth.example.com///", "https://auth.example.com"},
		{"  https://auth.example.com/  ", "https://auth.example.com"},
		{"", ""},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			got := NormalizeIssuer(tt.in)
			if got != tt.want {
				t.Errorf("NormalizeIssuer(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestConfigEmailDomainAllowed(t *testing.T) {
	tests := []struct {
		name    string
		domains []string
		email   string
		want    bool
	}{
		{"no allowlist permits anything", nil, "user@anything.example", true},
		{"empty allowlist permits anything", []string{}, "user@anything.example", true},
		{"matching domain", []string{"example.com"}, "user@example.com", true},
		{"matching domain case-insensitive", []string{"example.com"}, "USER@EXAMPLE.COM", true},
		{"non-matching domain", []string{"example.com"}, "user@other.example", false},
		{"subdomain is not an exact match", []string{"example.com"}, "user@sub.example.com", false},
		{"suffix attack is not a match", []string{"example.com"}, "user@evil-example.com", false},
		{"one of several domains", []string{"example.com", "example.org"}, "user@example.org", true},
		{"missing @", []string{"example.com"}, "not-an-email", false},
		{"trailing @", []string{"example.com"}, "user@", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cfg := Config{AllowedEmailDomains: tt.domains}
			got := cfg.EmailDomainAllowed(tt.email)
			if got != tt.want {
				t.Errorf("EmailDomainAllowed(%q) with domains %v = %v, want %v", tt.email, tt.domains, got, tt.want)
			}
		})
	}
}

func TestIsEmailVerified(t *testing.T) {
	tests := []struct {
		name string
		in   any
		want bool
	}{
		{"bool true", true, true},
		{"bool false", false, false},
		{"string true", "true", true},
		{"string false", "false", false},
		{"string True", "True", false},
		{"nil", nil, false},
		{"number", 1.0, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := isEmailVerified(tt.in)
			if got != tt.want {
				t.Errorf("isEmailVerified(%v) = %v, want %v", tt.in, got, tt.want)
			}
		})
	}
}

func TestStateStoreSingleUse(t *testing.T) {
	s := newStateStore(10 * time.Minute)
	ls := &loginState{Nonce: "n1", PKCEVerifier: "v1", ReturnTo: "/", CreatedAt: time.Now()}
	s.Put("abc", ls)

	got := s.Take("abc")
	if got == nil {
		t.Fatal("expected login state, got nil")
	}
	if got.Nonce != "n1" {
		t.Errorf("nonce = %q, want %q", got.Nonce, "n1")
	}

	// Second take should return nil (single-use)
	got = s.Take("abc")
	if got != nil {
		t.Fatal("expected nil on second take, got non-nil")
	}
}

func TestStateStoreExpiry(t *testing.T) {
	s := newStateStore(0) // 0 TTL = immediately expired
	ls := &loginState{Nonce: "n1", PKCEVerifier: "v1", ReturnTo: "/", CreatedAt: time.Now().Add(-time.Second)}
	s.Put("abc", ls)

	got := s.Take("abc")
	if got != nil {
		t.Fatal("expected nil for expired state, got non-nil")
	}
}

func TestStateStoreUnknownKey(t *testing.T) {
	s := newStateStore(10 * time.Minute)
	got := s.Take("nonexistent")
	if got != nil {
		t.Fatal("expected nil for unknown key, got non-nil")
	}
}

func TestStateStorePreservesRecoveryProofUntilTake(t *testing.T) {
	s := newStateStore(10 * time.Minute)
	s.Put("abc", &loginState{
		Purpose:          FlowLink,
		RecoveryCodeID:   7,
		RecoveryCodeHash: "server-side-hash",
		CreatedAt:        time.Now(),
	})
	got := s.Take("abc")
	if got == nil {
		t.Fatal("expected stored link state")
	}
	if got.RecoveryCodeID != 7 || got.RecoveryCodeHash != "server-side-hash" {
		t.Fatalf("recovery proof not preserved: id=%d hash=%q", got.RecoveryCodeID, got.RecoveryCodeHash)
	}
	if s.Take("abc") != nil {
		t.Fatal("recovery proof state was not single-use")
	}
}

func TestStateStoreExpireForTestDropsProofOnTake(t *testing.T) {
	s := newStateStore(10 * time.Minute)
	s.Put("abc", &loginState{
		Purpose:          FlowLink,
		RecoveryCodeID:   7,
		RecoveryCodeHash: "server-side-hash",
		CreatedAt:        time.Now(),
	})
	if !s.expireForTest("abc") {
		t.Fatal("expected stored state to expire")
	}
	if s.Take("abc") != nil {
		t.Fatal("expired link state returned recovery proof")
	}
}

func TestSensitiveAuthorizationRequestWithRecoveryProofRejectsNonLink(t *testing.T) {
	s := &Service{}
	_, err := s.SensitiveAuthorizationRequestWithRecoveryProof(context.Background(), FlowSetPassword, 1, "session", "/", 1, "hash")
	if err == nil {
		t.Fatal("expected recovery proof to be rejected for set-password")
	}
	_, err = s.SensitiveAuthorizationRequestWithRecoveryProof(context.Background(), FlowLink, 1, "session", "/", 0, "hash")
	if err == nil {
		t.Fatal("expected empty recovery proof to be rejected")
	}
}
