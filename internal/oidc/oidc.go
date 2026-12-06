package oidc

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	gooidc "github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

// Config holds the validated, canonical OIDC settings.
type Config struct {
	IssuerCanonical   string // normalized once at config load
	ClientID          string
	ClientSecret      string
	RedirectURL       string // absolute callback URL
	LocalAuthDisabled bool
	// AllowedEmailDomains restricts which email domains may auto-provision a new
	// account on first SSO login. Lowercase, no leading "@". Empty means unrestricted.
	AllowedEmailDomains []string
}

// EmailDomainAllowed reports whether email's domain may sign up a new account,
// per the configured AllowedEmailDomains allowlist. An empty allowlist permits
// any domain. The check is case-insensitive and only inspects the portion
// after the final "@".
func (c Config) EmailDomainAllowed(email string) bool {
	if len(c.AllowedEmailDomains) == 0 {
		return true
	}
	at := strings.LastIndex(email, "@")
	if at < 0 || at == len(email)-1 {
		return false
	}
	domain := strings.ToLower(email[at+1:])
	for _, allowed := range c.AllowedEmailDomains {
		if domain == allowed {
			return true
		}
	}
	return false
}

// Service manages OIDC discovery, state, and token validation.
type Service struct {
	cfg Config

	mu       sync.Mutex
	provider *gooidc.Provider // lazy; nil until first successful discovery
	verifier *gooidc.IDTokenVerifier

	states *stateStore
}

func New(cfg Config) *Service {
	return &Service{
		cfg:    cfg,
		states: newStateStore(10 * time.Minute),
	}
}

func (s *Service) Config() Config { return s.cfg }

// ensureProvider performs lazy discovery and caches the result.
// Returns an error if discovery fails or issuer mismatches.
func (s *Service) ensureProvider(ctx context.Context) (*gooidc.Provider, *gooidc.IDTokenVerifier, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.provider != nil {
		return s.provider, s.verifier, nil
	}

	p, err := discoverProvider(ctx, s.cfg.IssuerCanonical)
	if err != nil {
		return nil, nil, err
	}

	s.provider = p
	s.verifier = p.Verifier(&gooidc.Config{
		ClientID: s.cfg.ClientID,
	})
	return s.provider, s.verifier, nil
}

// discoverProvider tries the canonical issuer first, then exactly the
// trailing-slash variant. Both attempts use normal go-oidc issuer validation.
func discoverProvider(ctx context.Context, issuer string) (*gooidc.Provider, error) {
	p, err := gooidc.NewProvider(ctx, issuer)
	if err == nil {
		return p, nil
	}

	slashIssuer := issuer + "/"
	p, slashErr := gooidc.NewProvider(ctx, slashIssuer)
	if slashErr == nil {
		return p, nil
	}

	return nil, fmt.Errorf("oidc discovery failed for %q (also tried %q: %v): %w", issuer, slashIssuer, slashErr, err)
}

func (s *Service) oauth2Config(provider *gooidc.Provider) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     s.cfg.ClientID,
		ClientSecret: s.cfg.ClientSecret,
		Endpoint:     provider.Endpoint(),
		RedirectURL:  s.cfg.RedirectURL,
		Scopes:       []string{gooidc.ScopeOpenID, "email", "profile"},
	}
}

type AuthorizationRequest struct {
	AuthorizationEndpoint string            `json:"authorizationEndpoint"`
	Parameters            map[string]string `json:"authorizationParameters"`
}

// LoginRedirectURL builds the ordinary top-level authorization redirect. The
// sensitive account-method flows use AuthorizationRequest form POSTs instead.
// returnTo must already be the output of SanitizeReturnTo (or a same-origin
// literal); this method does not percent-decode untrusted input.
func (s *Service) LoginRedirectURL(ctx context.Context, returnTo string) (string, error) {
	req, err := s.LoginAuthorizationRequest(ctx, returnTo)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(req.AuthorizationEndpoint)
	if err != nil {
		return "", fmt.Errorf("parse authorization endpoint: %w", err)
	}
	q := u.Query()
	for key, value := range req.Parameters {
		q.Set(key, value)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// LoginAuthorizationRequest starts a login flow. returnTo must already be the
// output of SanitizeReturnTo (or a same-origin literal); untrusted query, form,
// and JSON values must be sanitized by the HTTP handler first.
func (s *Service) LoginAuthorizationRequest(ctx context.Context, returnTo string) (*AuthorizationRequest, error) {
	return s.startAuthorization(ctx, FlowLogin, 0, "", returnTo, 0, "")
}

func (s *Service) SensitiveAuthorizationRequest(ctx context.Context, purpose FlowPurpose, userID int64, sessionToken, returnTo string) (*AuthorizationRequest, error) {
	return s.sensitiveAuthorizationRequest(ctx, purpose, userID, sessionToken, returnTo, 0, "")
}

// SensitiveAuthorizationRequestWithRecoveryProof starts a link flow whose
// callback must consume the supplied recovery-code identity. The proof stays
// in server-side state; it is not added to the authorization URL.
func (s *Service) SensitiveAuthorizationRequestWithRecoveryProof(ctx context.Context, purpose FlowPurpose, userID int64, sessionToken, returnTo string, recoveryCodeID int64, recoveryCodeHash string) (*AuthorizationRequest, error) {
	if purpose != FlowLink {
		return nil, fmt.Errorf("recovery proof is only valid for link")
	}
	if recoveryCodeID <= 0 || recoveryCodeHash == "" {
		return nil, fmt.Errorf("invalid recovery proof")
	}
	return s.sensitiveAuthorizationRequest(ctx, purpose, userID, sessionToken, returnTo, recoveryCodeID, recoveryCodeHash)
}

func (s *Service) sensitiveAuthorizationRequest(ctx context.Context, purpose FlowPurpose, userID int64, sessionToken, returnTo string, recoveryCodeID int64, recoveryCodeHash string) (*AuthorizationRequest, error) {
	if purpose != FlowSetPassword && purpose != FlowLink {
		return nil, fmt.Errorf("invalid sensitive OIDC purpose")
	}
	if userID <= 0 || sessionToken == "" {
		return nil, fmt.Errorf("authenticated session required")
	}
	return s.startAuthorization(ctx, purpose, userID, sessionToken, returnTo, recoveryCodeID, recoveryCodeHash)
}

// ExpireStoredStateForTest marks a stored authorization state expired so tests
// can exercise callback TTL without waiting. It does not log state contents.
func (s *Service) ExpireStoredStateForTest(raw string) bool {
	if s == nil || s.states == nil {
		return false
	}
	return s.states.expireForTest(raw)
}

// ReplaceStoredReturnToForTest overwrites a stored destination so tests can
// simulate a pre-fix persisted value. It does not log state contents.
func (s *Service) ReplaceStoredReturnToForTest(raw, returnTo string) bool {
	if s == nil || s.states == nil {
		return false
	}
	return s.states.replaceReturnToForTest(raw, returnTo)
}

func (s *Service) startAuthorization(ctx context.Context, purpose FlowPurpose, userID int64, sessionToken, returnTo string, recoveryCodeID int64, recoveryCodeHash string) (*AuthorizationRequest, error) {
	provider, _, err := s.ensureProvider(ctx)
	if err != nil {
		return nil, err
	}

	stateRaw, err := randomString(32)
	if err != nil {
		return nil, fmt.Errorf("generate state: %w", err)
	}

	nonce, err := randomString(32)
	if err != nil {
		return nil, fmt.Errorf("generate nonce: %w", err)
	}

	verifier := oauth2.GenerateVerifier()

	s.states.Put(stateRaw, &loginState{
		Purpose:          purpose,
		Nonce:            nonce,
		PKCEVerifier:     verifier,
		ReturnTo:         TrustedReturnTo(returnTo),
		UserID:           userID,
		SessionTokenHash: sessionHash(sessionToken),
		CreatedAt:        time.Now(),
		RecoveryCodeID:   recoveryCodeID,
		RecoveryCodeHash: recoveryCodeHash,
	})

	cfg := s.oauth2Config(provider)
	params := []oauth2.AuthCodeOption{
		oauth2.SetAuthURLParam("nonce", nonce),
		oauth2.S256ChallengeOption(verifier),
	}
	if purpose != FlowLogin {
		params = append(params, oauth2.SetAuthURLParam("max_age", "0"))
	}
	authURL := cfg.AuthCodeURL(
		stateRaw,
		params...,
	)
	u, err := url.Parse(authURL)
	if err != nil {
		return nil, fmt.Errorf("parse authorization endpoint: %w", err)
	}
	parameters := make(map[string]string)
	for key, values := range u.Query() {
		if len(values) > 0 {
			parameters[key] = values[len(values)-1]
		}
	}
	u.RawQuery = ""
	u.ForceQuery = false
	return &AuthorizationRequest{AuthorizationEndpoint: u.String(), Parameters: parameters}, nil
}

// CallbackResult holds the validated identity after a successful callback.
type CallbackResult struct {
	Issuer           string
	Subject          string
	Email            string
	Name             string
	ReturnTo         string
	Purpose          FlowPurpose
	UserID           int64
	SessionTokenHash [32]byte
	RecoveryCodeID   int64
	RecoveryCodeHash string
}

func (r *CallbackResult) SessionMatches(raw string) bool {
	if r == nil || raw == "" {
		return false
	}
	got := sessionHash(raw)
	return subtle.ConstantTimeCompare(r.SessionTokenHash[:], got[:]) == 1
}

// HandleCallback validates the callback, exchanges the code, and verifies the ID token.
func (s *Service) HandleCallback(ctx context.Context, r *http.Request) (*CallbackResult, string) {
	stateParam := r.URL.Query().Get("state")
	if errParam := r.URL.Query().Get("error"); errParam != "" {
		if stateParam != "" {
			_ = s.states.Take(stateParam)
		}
		return nil, "provider"
	}
	code := r.URL.Query().Get("code")
	if stateParam == "" || code == "" {
		return nil, "state_invalid"
	}

	ls := s.states.Take(stateParam)
	if ls == nil {
		return nil, "state_invalid"
	}

	provider, verifier, err := s.ensureProvider(ctx)
	if err != nil {
		return nil, "token"
	}

	cfg := s.oauth2Config(provider)
	tok, err := cfg.Exchange(ctx, code, oauth2.VerifierOption(ls.PKCEVerifier))
	if err != nil {
		return nil, "token"
	}

	rawIDToken, ok := tok.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		return nil, "token"
	}

	idToken, err := verifier.Verify(ctx, rawIDToken)
	if err != nil {
		return nil, "token"
	}

	if idToken.Nonce != ls.Nonce {
		return nil, "token"
	}

	var claims struct {
		Email         string          `json:"email"`
		EmailVerified any             `json:"email_verified"`
		Name          string          `json:"name"`
		PreferredUser string          `json:"preferred_username"`
		AuthTime      json.RawMessage `json:"auth_time"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return nil, "token"
	}

	email := strings.TrimSpace(claims.Email)
	if email == "" {
		return nil, "email"
	}

	if !isEmailVerified(claims.EmailVerified) {
		return nil, "email"
	}
	if ls.sensitive() {
		var authTime int64
		if len(claims.AuthTime) == 0 || string(claims.AuthTime) == "null" || json.Unmarshal(claims.AuthTime, &authTime) != nil || authTime <= 0 {
			return nil, "auth_time"
		}
		authenticatedAt := time.Unix(authTime, 0)
		now := time.Now()
		const skew = 2 * time.Minute
		if authenticatedAt.Before(ls.CreatedAt.Add(-skew)) || authenticatedAt.After(now.Add(skew)) {
			return nil, "auth_time"
		}
	}

	name := strings.TrimSpace(claims.Name)
	if name == "" {
		name = strings.TrimSpace(claims.PreferredUser)
	}
	if name == "" {
		parts := strings.SplitN(idToken.Subject, "|", 2)
		name = parts[len(parts)-1]
	}

	return &CallbackResult{
		Issuer:           s.cfg.IssuerCanonical,
		Subject:          idToken.Subject,
		Email:            strings.ToLower(email),
		Name:             name,
		ReturnTo:         TrustedReturnTo(ls.ReturnTo),
		Purpose:          ls.Purpose,
		UserID:           ls.UserID,
		SessionTokenHash: ls.SessionTokenHash,
		RecoveryCodeID:   ls.RecoveryCodeID,
		RecoveryCodeHash: ls.RecoveryCodeHash,
	}, ""
}

// isEmailVerified handles both boolean true and string "true" from providers.
func isEmailVerified(v any) bool {
	switch val := v.(type) {
	case bool:
		return val
	case string:
		return val == "true"
	}
	return false
}

// SanitizeReturnTo validates untrusted return_to / next values against
// open-redirect attacks. It percent-decodes the path (not the query) and is
// the only function that may process query, form, or JSON input.
func SanitizeReturnTo(raw string) string {
	if hasProhibitedReturnToRune(raw) {
		return "/"
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "/"
	}
	// A return target may legitimately carry URL-encoded values in its query
	// (for example an OAuth authorize request's encoded redirect_uri). Decode
	// and validate only the path so query values cannot be mistaken for target
	// URL structure, while preserving the query exactly for the continuation.
	pathPart, queryPart := splitReturnTo(raw)
	decodedPath, err := url.PathUnescape(pathPart)
	if err != nil {
		return "/"
	}
	if hasProhibitedReturnToRune(decodedPath) {
		return "/"
	}
	decodedPath = strings.TrimSpace(decodedPath)
	if decodedPath == "" {
		return "/"
	}
	if !safeReturnToPath(decodedPath) || strings.Contains(raw, "#") {
		return "/"
	}
	return decodedPath + queryPart
}

// TrustedReturnTo checks a destination already produced by SanitizeReturnTo
// (or a same-origin literal such as "/?auth_method=set_password"). It does not
// percent-decode the path and MUST NOT be used as a substitute sanitizer for
// untrusted input.
func TrustedReturnTo(stored string) string {
	if hasProhibitedReturnToRune(stored) {
		return "/"
	}
	stored = strings.TrimSpace(stored)
	if stored == "" {
		return "/"
	}
	pathPart, queryPart := splitReturnTo(stored)
	if !safeReturnToPath(pathPart) || strings.Contains(stored, "#") {
		return "/"
	}
	return pathPart + queryPart
}

func splitReturnTo(raw string) (pathPart, queryPart string) {
	if idx := strings.IndexByte(raw, '?'); idx >= 0 {
		return raw[:idx], raw[idx:]
	}
	return raw, ""
}

func hasProhibitedReturnToRune(s string) bool {
	for _, c := range s {
		if c <= 0x1F || c == 0x7F || c == '\\' {
			return true
		}
	}
	return false
}

func safeReturnToPath(path string) bool {
	if !strings.HasPrefix(path, "/") {
		return false
	}
	if len(path) > 1 && (path[1] == '/' || path[1] == '\\') {
		return false
	}
	if strings.Contains(path, "://") || strings.Contains(path, "#") {
		return false
	}
	for _, seg := range strings.Split(path, "/") {
		if seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

// NormalizeIssuer produces IssuerCanonical from a raw env value.
func NormalizeIssuer(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimRight(s, "/")
	return s
}

func randomString(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
