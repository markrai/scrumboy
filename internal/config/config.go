package config

import (
	"net/url"
	"strconv"
	"strings"
)

type Config struct {
	BindAddr             string
	DataDir              string
	DBPath               string
	MaxRequestBodyBytes  int64
	MaxTrelloImportBytes int64

	SQLiteBusyTimeout int
	SQLiteJournalMode string
	SQLiteSynchronous string

	ScrumboyMode string // "full" or "anonymous", default "full"

	// PublicProjectsEnabled is the operator-controlled capability gate for
	// durable-project publication management. It defaults off.
	PublicProjectsEnabled bool

	// LandingPageEnabled is the independent presentation gate for a future
	// Full Mode landing page. Phase 1 only propagates the value; routing is
	// unchanged. It defaults off.
	LandingPageEnabled   bool
	InstanceAuditEnabled bool

	// TwoFactorEncryptionKey is a base64-encoded 32-byte key for AES-256-GCM encryption of TOTP secrets.
	// Set via SCRUMBOY_ENCRYPTION_KEY. Generate with: openssl rand -base64 32
	TwoFactorEncryptionKey string

	// TLS (optional). If both TLSCertFile and TLSKeyFile exist, server uses HTTPS. Used by f.bat/a.bat with mkcert.
	TLSCertFile string // default ./cert.pem
	TLSKeyFile  string // default ./key.pem
	// IntranetIP is an optional LAN IP for startup intranet URL / mkcert hints
	// (e.g. 192.0.2.10). Set via SCRUMBOY_INTRANET_IP; empty when unset. Does not bind.
	IntranetIP string

	// OIDC (optional). All four required fields must be set to enable OIDC login.
	GitHubAppID             string
	GitHubAppPrivateKeyFile string
	GitHubAppSlug           string
	GitHubWebhookSecretFile string
	GitHubWebhookSecret     string

	OIDCIssuer            string // Raw issuer URL from SCRUMBOY_OIDC_ISSUER
	OIDCIssuerCanonical   string // Normalized once: trimmed, no trailing slash
	OIDCClientID          string
	OIDCClientSecret      string
	OIDCRedirectURL       string // Absolute callback URL
	OIDCLocalAuthDisabled bool   // If true, disable password login/bootstrap when OIDC is configured
	// OIDCAllowedEmailDomains restricts which email domains may auto-provision a new
	// account on first SSO login. Empty means unrestricted. Set via
	// SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS as a comma-separated list (e.g. "example.com,example.org").
	// Only gates signup of brand-new users; existing users can still log in regardless of domain.
	OIDCAllowedEmailDomains []string

	// Web Push VAPID (optional). Both public and private must be set for push subscribe and assignment notifications.
	VAPIDPublicKey  string
	VAPIDPrivateKey string
	VAPIDSubscriber string // mailto: or https: URL for VAPID JWT sub; plain email normalized to mailto:
	PushDebug       bool   // SCRUMBOY_DEBUG_PUSH=1

	// Scrumbaby (sticky-note wall). Defaults to on for new installs. Set
	// SCRUMBOY_WALL_ENABLED=0 (or false/off/no, case-insensitive) to disable.
	// Durable projects only; anonymous/temp boards never expose the wall.
	WallEnabled bool

	// Markdown notes preview. Defaults on; opt out with
	// SCRUMBOY_MARKDOWN_NOTES_ENABLED=0 (see defaultOnFeatureFromEnv).
	MarkdownNotesEnabled bool

	// Mermaid notes preview. Defaults on; opt out with
	// SCRUMBOY_MERMAID_NOTES_ENABLED=0. Already false when MarkdownNotesEnabled is false.
	MermaidNotesEnabled bool

	// Inline images in story notes. Defaults on; opt out with
	// SCRUMBOY_INLINE_IMAGES_ENABLED=0. This is the operator setting; the effective
	// value is InlineImagesActive (Full mode with markdown notes enabled).
	InlineImagesEnabled bool
	DrawingEnabled      bool
	WallDrawingEnabled  bool
	// Shared byte budgets for stored note images and project attachments (0 disables that budget).
	// SCRUMBOY_ASSET_PROJECT_BUDGET_MB / SCRUMBOY_ASSET_INSTANCE_BUDGET_MB.
	AssetProjectBudgetBytes  int64
	AssetInstanceBudgetBytes int64
	// Maximum accepted attachment bytes per file. This is upload admission only; already accepted
	// files remain readable if the operator later lowers it.
	AttachmentsEnabled      bool
	AttachmentMaxBytes      int64
	AttachmentAllowAllTypes bool

	// SMTP (optional). Enables self-service "forgot password" emails. Host and
	// From are required; Port defaults to 587 when omitted. Invalid explicit
	// port values become 0 (SMTP stays off). Username/Password are optional
	// (some relays allow trusted-network submission without auth).
	SMTPHost         string // SCRUMBOY_SMTP_HOST
	SMTPPort         int    // SCRUMBOY_SMTP_PORT, default defaultSMTPPort when unset
	SMTPPortExplicit bool   // true when SCRUMBOY_SMTP_PORT key is present in the environment
	SMTPUsername     string // SCRUMBOY_SMTP_USERNAME (optional)
	SMTPPassword     string // SCRUMBOY_SMTP_PASSWORD (optional; never logged)
	SMTPFrom         string // SCRUMBOY_SMTP_FROM, e.g. "Scrumboy <no-reply@example.com>"
	SMTPTLSMode      string // SCRUMBOY_SMTP_TLS_MODE: "starttls" (default) | "implicit" | "none"
	SMTPDebug        bool   // SCRUMBOY_SMTP_DEBUG=1 — log send attempts (never credentials/body)

	// PublicBaseURL (SCRUMBOY_PUBLIC_BASE_URL). Required for self-service
	// password-reset emails: missing or invalid values fail closed (no email
	// sent). When set to a valid absolute http/https origin, reset links use
	// this origin for both self-service email and admin-generated links, and
	// OAuth discovery uses it as the canonical issuer origin.
	// Example: "https://scrumboy.example.com".
	PublicBaseURL string

	// TrustProxy (SCRUMBOY_TRUST_PROXY). When true, authentication and OAuth
	// rate-limit IP keys honor X-Forwarded-For (first hop). Default false: use
	// RemoteAddr only so clients cannot spoof the per-IP limiter. Enable only
	// when a reverse proxy is the sole network path and overwrites/strips XFF.
	// Without PublicBaseURL, OAuth discovery also requires forwarded HTTPS and
	// an explicit X-Forwarded-Host; it never falls back to the request Host.
	TrustProxy bool

	// AbusePolicyFile is the optional JSON file pointed to by
	// SCRUMBOY_ABUSE_POLICY_FILE. Empty means built-in defaults. The server
	// does not auto-discover a file; operators must set the env var.
	AbusePolicyFile string

	// Warnings lists configuration values FromEnv did not recognize and how it
	// treated them, for the caller to log at startup.
	Warnings          []string
	instanceInventory []InstanceSetting
}

func FromEnv() Config {
	r := newEnvReader()
	dataDir, dbPath, err := r.resolveDataDir("")
	if err != nil {
		panic(err)
	}

	mode := r.getenv("SCRUMBOY_MODE", "full")
	if mode != "full" && mode != "anonymous" {
		r.mark("SCRUMBOY_MODE", "fallback", true)
		mode = "full" // Default to full if invalid
	}

	var warnings []string
	markdownNotesEnabled := r.defaultOnFeatureFromEnv("SCRUMBOY_MARKDOWN_NOTES_ENABLED", &warnings)
	mermaidRequested := r.defaultOnFeatureFromEnv("SCRUMBOY_MERMAID_NOTES_ENABLED", &warnings)
	mermaidNotesEnabled := mermaidRequested && markdownNotesEnabled
	inlineImagesEnabled := r.defaultOnFeatureFromEnv("SCRUMBOY_INLINE_IMAGES_ENABLED", &warnings)
	drawingEnabled := r.defaultOnFeatureFromEnv("SCRUMBOY_DRAWING_ENABLED", &warnings)
	wallDrawingEnabled := r.defaultOnFeatureFromEnv("SCRUMBOY_WALL_DRAWING_ENABLED", &warnings)
	attachmentsEnabled := r.defaultOnFeatureFromEnv("SCRUMBOY_ATTACHMENTS_ENABLED", &warnings)
	attachmentMaxBytes := r.attachmentMaxBytesFromEnv(&warnings)
	allowAllRequested := r.optInFeatureFromEnv("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", &warnings)
	attachmentAllowAllTypes := allowAllRequested && attachmentsEnabled
	smtpPort, smtpPortExplicit := r.smtpPortFromEnv()

	issuer := r.text("SCRUMBOY_OIDC_ISSUER")
	c := Config{
		BindAddr:             r.getenv("BIND_ADDR", ":8080"),
		DataDir:              dataDir,
		DBPath:               dbPath,
		MaxRequestBodyBytes:  int64(r.getenvInt("MAX_REQUEST_BODY_BYTES", 1<<20)),   // 1 MiB
		MaxTrelloImportBytes: int64(r.getenvInt("MAX_TRELLO_IMPORT_BYTES", 32<<20)), // 32 MiB

		SQLiteBusyTimeout: r.getenvInt("SQLITE_BUSY_TIMEOUT_MS", 30000), // 30 seconds for write-heavy operations
		SQLiteJournalMode: r.getenv("SQLITE_JOURNAL_MODE", "WAL"),
		SQLiteSynchronous: r.getenv("SQLITE_SYNCHRONOUS", "FULL"),

		ScrumboyMode:          mode,
		PublicProjectsEnabled: r.optInFeatureEnabledFromEnv("SCRUMBOY_PUBLIC_PROJECTS_ENABLED"),
		LandingPageEnabled:    r.optInFeatureEnabledFromEnv("SCRUMBOY_LANDING_PAGE_ENABLED"),
		InstanceAuditEnabled:  r.optInFeatureEnabledFromEnv("SCRUMBOY_INSTANCE_AUDIT_ENABLED"),
		// Trim whitespace so keys from .env / copy-paste decode (base64 is sensitive to newlines).
		TwoFactorEncryptionKey: r.text("SCRUMBOY_ENCRYPTION_KEY"),

		TLSCertFile: r.getenv("SCRUMBOY_TLS_CERT", "./cert.pem"),
		TLSKeyFile:  r.getenv("SCRUMBOY_TLS_KEY", "./key.pem"),
		IntranetIP:  r.getenv("SCRUMBOY_INTRANET_IP", ""),

		GitHubAppID:             r.text("SCRUMBOY_GITHUB_APP_ID"),
		GitHubAppPrivateKeyFile: r.text("SCRUMBOY_GITHUB_APP_PRIVATE_KEY_FILE"),
		GitHubAppSlug:           r.text("SCRUMBOY_GITHUB_APP_SLUG"),
		GitHubWebhookSecretFile: r.text("SCRUMBOY_GITHUB_WEBHOOK_SECRET_FILE"),
		GitHubWebhookSecret:     r.raw("SCRUMBOY_GITHUB_WEBHOOK_SECRET"),
		OIDCIssuer:              issuer,
		OIDCIssuerCanonical:     normalizeIssuer(issuer),
		OIDCClientID:            r.text("SCRUMBOY_OIDC_CLIENT_ID"),
		OIDCClientSecret:        r.text("SCRUMBOY_OIDC_CLIENT_SECRET"),
		OIDCRedirectURL:         r.text("SCRUMBOY_OIDC_REDIRECT_URL"),
		OIDCLocalAuthDisabled:   r.exactFlag("SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", "true", "false", true),
		OIDCAllowedEmailDomains: r.oidcAllowedEmailDomainsFromEnv(),

		VAPIDPublicKey:  r.text("SCRUMBOY_VAPID_PUBLIC_KEY"),
		VAPIDPrivateKey: r.text("SCRUMBOY_VAPID_PRIVATE_KEY"),
		VAPIDSubscriber: NormalizeVAPIDSubscriber(r.text("SCRUMBOY_VAPID_SUBSCRIBER")),
		PushDebug:       r.exactFlag("SCRUMBOY_DEBUG_PUSH", "1", "0", false),

		WallEnabled:          r.wallEnabledFromEnv(),
		MarkdownNotesEnabled: markdownNotesEnabled,
		MermaidNotesEnabled:  mermaidNotesEnabled,

		InlineImagesEnabled:      inlineImagesEnabled,
		DrawingEnabled:           drawingEnabled,
		WallDrawingEnabled:       wallDrawingEnabled,
		AssetProjectBudgetBytes:  r.assetBudgetBytesFromEnv("SCRUMBOY_ASSET_PROJECT_BUDGET_MB", 1024),
		AssetInstanceBudgetBytes: r.assetBudgetBytesFromEnv("SCRUMBOY_ASSET_INSTANCE_BUDGET_MB", 10240),
		AttachmentsEnabled:       attachmentsEnabled,
		AttachmentMaxBytes:       attachmentMaxBytes,
		AttachmentAllowAllTypes:  attachmentAllowAllTypes,

		SMTPHost:         r.text("SCRUMBOY_SMTP_HOST"),
		SMTPPort:         smtpPort,
		SMTPPortExplicit: smtpPortExplicit,
		SMTPUsername:     r.text("SCRUMBOY_SMTP_USERNAME"),
		SMTPPassword:     r.text("SCRUMBOY_SMTP_PASSWORD"),
		SMTPFrom:         r.text("SCRUMBOY_SMTP_FROM"),
		SMTPTLSMode:      r.smtpTLSMode(),
		SMTPDebug:        r.exactFlag("SCRUMBOY_SMTP_DEBUG", "1", "0", false),

		PublicBaseURL:   r.publicURL(),
		TrustProxy:      r.trustProxyFromEnv(),
		AbusePolicyFile: r.text("SCRUMBOY_ABUSE_POLICY_FILE"),

		Warnings: warnings,
	}
	c.instanceInventory = buildInstanceInventory(c, r, mermaidRequested, allowAllRequested)
	return c
}

// NormalizeBaseURL parses SCRUMBOY_PUBLIC_BASE_URL into a canonical public
// origin (scheme://host[:port]). Empty or invalid input returns "" so
// self-service password-reset email fails closed. Valid: absolute http or
// https, hostname required, optional port in 1..65535, no userinfo, path only
// empty or "/", no query (including bare ?) or fragment.
func NormalizeBaseURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}

	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}

	if u.Opaque != "" ||
		(!strings.EqualFold(u.Scheme, "http") &&
			!strings.EqualFold(u.Scheme, "https")) ||
		u.Hostname() == "" ||
		u.User != nil ||
		u.ForceQuery ||
		u.RawQuery != "" ||
		u.Fragment != "" {
		return ""
	}

	escapedPath := u.EscapedPath()
	if escapedPath != "" && escapedPath != "/" {
		return ""
	}

	// Reject dangling colon in authority (e.g. https://host:, http://[::1]:).
	// Valid IPv6 without a port ends in ], not :.
	if strings.HasSuffix(u.Host, ":") {
		return ""
	}

	port := u.Port()
	if port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return ""
		}
	}

	return strings.ToLower(u.Scheme) + "://" + u.Host
}

// normalizeSMTPTLSMode validates SCRUMBOY_SMTP_TLS_MODE. Unrecognized or empty
// values default to "starttls" (correct for the conventional port 587) —
// the mode is always explicit config, never inferred from the port number.
func normalizeSMTPTLSMode(raw string) string {
	v := strings.ToLower(strings.TrimSpace(raw))
	switch v {
	case "implicit", "none":
		return v
	default:
		return "starttls"
	}
}

// wallEnabledFromEnv returns whether the Scrumbaby wall is enabled. Default
// is true when the variable is unset or empty so fresh installs get the
// feature without extra configuration. Explicit opt-out: SCRUMBOY_WALL_ENABLED=0
// (also accepts false, off, no — trimmed, case-insensitive).
func wallEnabledFromEnv() bool {
	return newEnvReader().wallEnabledFromEnv()
}

// defaultOnFeatureFromEnv parses enabled-by-default feature flags (Markdown
// notes, Mermaid, inline images). Unset or empty enables; 0/false/off/no
// disables; 1/true/on/yes enables (trimmed, case-insensitive). Any other
// nonempty value disables the feature rather than guessing, and is reported in
// warnings so the operator sees it at startup.
func defaultOnFeatureFromEnv(key string, warnings *[]string) bool {
	return newEnvReader().defaultOnFeatureFromEnv(key, warnings)
}

// optInFeatureEnabledFromEnv parses disabled-by-default feature flags. Only
// the repository's explicit truthy values enable a feature; every other value
// fails closed.
func optInFeatureEnabledFromEnv(key string) bool {
	return newEnvReader().optInFeatureEnabledFromEnv(key)
}

func optInFeatureFromEnv(key string, warnings *[]string) bool {
	return newEnvReader().optInFeatureFromEnv(key, warnings)
}

// trustProxyFromEnv returns whether rate-limit IP keys may honor
// X-Forwarded-For. Default false unless explicitly opted in with
// 1/true/on/yes (trimmed, case-insensitive).
func trustProxyFromEnv() bool {
	return newEnvReader().trustProxyFromEnv()
}

// InlineImagesActive reports whether inline images are effective: enabled,
// with markdown notes enabled, in Full mode. The HTTP server additionally
// requires a data directory and asset storage.
func (c Config) InlineImagesActive() bool {
	return c.InlineImagesEnabled && c.MarkdownNotesEnabled && c.ScrumboyMode == "full"
}

func (c Config) DrawingActive() bool {
	return c.DrawingEnabled && c.ScrumboyMode == "full"
}

func (c Config) WallDrawingActive() bool {
	return c.WallDrawingEnabled && c.WallEnabled && c.ScrumboyMode == "full"
}

// OIDCEnabled returns true if all required OIDC env vars are set.
func (c Config) OIDCEnabled() bool {
	return c.OIDCIssuerCanonical != "" && c.OIDCClientID != "" && c.OIDCClientSecret != "" && c.OIDCRedirectURL != ""
}

func normalizeIssuer(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimRight(s, "/")
	return s
}

// oidcAllowedEmailDomainsFromEnv parses SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS as
// a comma-separated list of domains, trimmed, lowercased, and with any leading
// "@" stripped. Empty entries are dropped. An unset/empty variable returns nil,
// meaning no domain restriction.
func oidcAllowedEmailDomainsFromEnv() []string {
	return newEnvReader().oidcAllowedEmailDomainsFromEnv()
}

// ResolveDataDir returns the resolved data directory and db path.
// DATA_DIR overrides the default ./data for local development.
func ResolveDataDir(dataDirOverride string) (string, string, error) {
	return newEnvReader().resolveDataDir(dataDirOverride)
}

func getenv(key, defaultValue string) string {
	return newEnvReader().getenv(key, defaultValue)
}

const defaultSMTPPort = 587

// smtpPortFromEnv parses SCRUMBOY_SMTP_PORT. When unset, returns the default
// port and explicit=false. When set, explicit=true; invalid or out-of-range
// values fail closed to port 0.
func smtpPortFromEnv() (port int, explicit bool) {
	return newEnvReader().smtpPortFromEnv()
}

// assetBudgetBytesFromEnv reads a budget in MiB. 0 disables the budget; negative or invalid
// values fall back to the default.
func assetBudgetBytesFromEnv(key string, defaultMB int) int64 {
	return newEnvReader().assetBudgetBytesFromEnv(key, defaultMB)
}

// attachmentMaxBytesFromEnv deliberately exposes one operational file-size setting while keeping
// parser-specific safety ceilings internal. Values outside 1..100 MiB fall back to 10 MiB.
func attachmentMaxBytesFromEnv(warnings *[]string) int64 {
	return newEnvReader().attachmentMaxBytesFromEnv(warnings)
}

func getenvInt(key string, defaultValue int) int {
	return newEnvReader().getenvInt(key, defaultValue)
}
