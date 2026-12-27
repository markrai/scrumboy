package config

import (
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"unicode"
)

type InstanceSetting struct {
	Key            string `json:"key"`
	Category       string `json:"category"`
	Label          string `json:"label"`
	Description    string `json:"description"`
	Sensitivity    string `json:"sensitivity"`
	Source         string `json:"source"`
	Present        bool   `json:"present"`
	State          string `json:"state"`
	Value          string `json:"value,omitempty"`
	Default        string `json:"default,omitempty"`
	Unit           string `json:"unit,omitempty"`
	RequestedValue string `json:"requestedValue,omitempty"`
	Reason         string `json:"reason,omitempty"`
}

func (c Config) InstanceInventory() []InstanceSetting {
	return append([]InstanceSetting(nil), c.instanceInventory...)
}

func buildInstanceInventory(c Config, r *envReader, mermaidRequested, allowAllRequested bool) []InstanceSetting {
	if c.OIDCIssuer != "" && !validOIDCInventoryURL(c.OIDCIssuerCanonical, true) {
		r.mark("SCRUMBOY_OIDC_ISSUER", "environment", true)
	}
	if c.OIDCRedirectURL != "" && !validOIDCInventoryURL(c.OIDCRedirectURL, false) {
		r.mark("SCRUMBOY_OIDC_REDIRECT_URL", "environment", true)
	}
	base := func(key, category, label, description, sensitivity string) InstanceSetting {
		input := r.inputs[key]
		return InstanceSetting{
			Key: key, Category: category, Label: label, Description: description,
			Sensitivity: sensitivity, Source: input.source, Present: input.present,
		}
	}
	finish := func(row InstanceSetting) InstanceSetting {
		if r.inputs[row.Key].invalid {
			row.State = "invalid"
			row.Reason = "invalid_input"
		}
		return row
	}
	flag := func(key, category, label string, value, defaultValue bool, description string) InstanceSetting {
		row := base(key, category, label, description, "value")
		row.State = "disabled"
		if value {
			row.State = "enabled"
		}
		row.Value = strconv.FormatBool(value)
		row.Default = strconv.FormatBool(defaultValue)
		return finish(row)
	}
	number := func(key, category, label string, value, defaultValue int64, unit, description string) InstanceSetting {
		row := base(key, category, label, description, "value")
		row.State = "configured"
		row.Value = strconv.FormatInt(value, 10)
		row.Default = strconv.FormatInt(defaultValue, 10)
		row.Unit = unit
		return finish(row)
	}
	enum := func(key, category, label, value, defaultValue, description string, allowed ...string) InstanceSetting {
		row := base(key, category, label, description, "value")
		row.State = "configured"
		row.Default = defaultValue
		for _, candidate := range allowed {
			if candidate == value {
				row.Value = candidate
				break
			}
		}
		if row.Value == "" {
			row.Sensitivity = "restricted"
			row.Default = ""
			row.State = "invalid"
			row.Reason = "invalid_input"
		}
		return finish(row)
	}
	hidden := func(key, category, label string, configured bool, sensitivity, description string) InstanceSetting {
		row := base(key, category, label, description, sensitivity)
		row.State = "not_configured"
		if configured {
			row.State = "configured"
		}
		return finish(row)
	}

	return []InstanceSetting{
		flag("SCRUMBOY_WALL_ENABLED", "features", "Wall", c.WallEnabled, true, "Enable the durable-project Wall."),
		flag("SCRUMBOY_MARKDOWN_NOTES_ENABLED", "features", "Markdown notes", c.MarkdownNotesEnabled, true, "Enable Markdown notes."),
		flag("SCRUMBOY_MERMAID_NOTES_ENABLED", "features", "Mermaid diagrams", mermaidRequested, true, "Requires Markdown notes."),
		flag("SCRUMBOY_INLINE_IMAGES_ENABLED", "features", "Inline images", c.InlineImagesEnabled, true, "Requires Markdown notes and asset storage."),
		flag("SCRUMBOY_DRAWING_ENABLED", "features", "Drawing", c.DrawingEnabled, true, "Enable handwritten notes and drawing."),
		flag("SCRUMBOY_WALL_DRAWING_ENABLED", "features", "Wall drawing", c.WallDrawingEnabled, true, "Requires the Wall."),
		flag("SCRUMBOY_PUBLIC_PROJECTS_ENABLED", "features", "Public projects", c.PublicProjectsEnabled, false, "Allow project publication; does not publish projects automatically."),
		flag("SCRUMBOY_LANDING_PAGE_ENABLED", "features", "Landing page", c.LandingPageEnabled, false, "Serve the marketing landing page at the root URL."),
		hidden("SCRUMBOY_ENCRYPTION_KEY", "security", "Encryption key", c.TwoFactorEncryptionKey != "", "secret", "Protects security and calendar credentials."),
		flag("SCRUMBOY_INSTANCE_AUDIT_ENABLED", "security", "Instance auditing", c.InstanceAuditEnabled, false, "Record service-account and credential lifecycle events."),
		hidden("SCRUMBOY_OIDC_ISSUER", "security", "OIDC issuer", c.OIDCIssuerCanonical != "", "restricted", "External identity provider issuer."),
		hidden("SCRUMBOY_OIDC_CLIENT_ID", "security", "OIDC client ID", c.OIDCClientID != "", "restricted", "OIDC application identifier."),
		hidden("SCRUMBOY_OIDC_CLIENT_SECRET", "security", "OIDC client secret", c.OIDCClientSecret != "", "secret", "OIDC application credential."),
		hidden("SCRUMBOY_OIDC_REDIRECT_URL", "security", "OIDC redirect URL", c.OIDCRedirectURL != "", "restricted", "Registered OIDC callback."),
		flag("SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", "security", "Disable local authentication", c.OIDCLocalAuthDisabled, false, "Requires OIDC; disables local password login."),
		hidden("SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS", "security", "OIDC signup domain restriction", len(c.OIDCAllowedEmailDomains) != 0, "restricted", "Restrict automatic provisioning of new OIDC users."),
		hidden("SCRUMBOY_SMTP_HOST", "notifications", "SMTP host", c.SMTPHost != "", "restricted", "Outbound mail relay."),
		number("SCRUMBOY_SMTP_PORT", "notifications", "SMTP port", int64(c.SMTPPort), 587, "", "Relay TCP port; an invalid explicit port disables SMTP."),
		hidden("SCRUMBOY_SMTP_USERNAME", "notifications", "SMTP username", c.SMTPUsername != "", "secret", "Optional relay credential."),
		hidden("SCRUMBOY_SMTP_PASSWORD", "notifications", "SMTP password", c.SMTPPassword != "", "secret", "Optional relay credential."),
		hidden("SCRUMBOY_SMTP_FROM", "notifications", "SMTP sender", c.SMTPFrom != "", "restricted", "Outbound mail sender address."),
		enum("SCRUMBOY_SMTP_TLS_MODE", "notifications", "SMTP TLS mode", c.SMTPTLSMode, "starttls", "Transport security mode.", "starttls", "implicit", "none"),
		hidden("SCRUMBOY_VAPID_PUBLIC_KEY", "notifications", "VAPID public key", c.VAPIDPublicKey != "", "restricted", "Public Web Push key."),
		hidden("SCRUMBOY_VAPID_PRIVATE_KEY", "notifications", "VAPID private key", c.VAPIDPrivateKey != "", "secret", "Private Web Push credential."),
		hidden("SCRUMBOY_VAPID_SUBSCRIBER", "notifications", "VAPID subscriber", c.VAPIDSubscriber != "", "restricted", "Optional Web Push contact."),
		flag("SCRUMBOY_ATTACHMENTS_ENABLED", "attachments_storage", "Project attachments", c.AttachmentsEnabled, true, "Enable interactive project attachments."),
		flag("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", "attachments_storage", "Unrestricted attachment types", allowAllRequested, false, "Requires attachments; permits arbitrary file types."),
		number("SCRUMBOY_ATTACHMENT_MAX_MB", "attachments_storage", "Maximum attachment size", c.AttachmentMaxBytes>>20, 10, "MiB", "Maximum interactive upload size per file."),
		number("SCRUMBOY_ASSET_PROJECT_BUDGET_MB", "attachments_storage", "Project storage budget", c.AssetProjectBudgetBytes>>20, 1024, "MiB", "Shared asset and attachment budget per project; zero disables the budget."),
		number("SCRUMBOY_ASSET_INSTANCE_BUDGET_MB", "attachments_storage", "Instance storage budget", c.AssetInstanceBudgetBytes>>20, 10240, "MiB", "Shared asset and attachment budget per instance; zero disables the budget."),
		hidden("SCRUMBOY_GITHUB_APP_ID", "integrations", "GitHub App ID", c.GitHubAppID != "", "restricted", "Manual GitHub App identifier."),
		hidden("SCRUMBOY_GITHUB_APP_PRIVATE_KEY_FILE", "integrations", "GitHub private key file", c.GitHubAppPrivateKeyFile != "", "secret", "Path to manual GitHub App credential."),
		hidden("SCRUMBOY_GITHUB_APP_SLUG", "integrations", "GitHub App slug", c.GitHubAppSlug != "", "restricted", "Optional GitHub App slug."),
		hidden("SCRUMBOY_GITHUB_WEBHOOK_SECRET", "integrations", "GitHub webhook secret", c.GitHubWebhookSecret != "", "secret", "Manual inline webhook credential."),
		hidden("SCRUMBOY_GITHUB_WEBHOOK_SECRET_FILE", "integrations", "GitHub webhook secret file", c.GitHubWebhookSecretFile != "", "secret", "Path to manual webhook credential."),
		hidden("BIND_ADDR", "networking", "Listen address", c.BindAddr != "", "restricted", "Server bind address."),
		hidden("SCRUMBOY_PUBLIC_BASE_URL", "networking", "Public base URL", c.PublicBaseURL != "", "restricted", "Canonical origin used for generated links and OAuth discovery."),
		flag("SCRUMBOY_TRUST_PROXY", "networking", "Trust reverse proxy", c.TrustProxy, false, "Only enable behind a proxy that overwrites forwarded headers."),
		hidden("SCRUMBOY_INTRANET_IP", "networking", "Intranet IP", c.IntranetIP != "", "restricted", "Optional intranet startup hint."),
		hidden("SCRUMBOY_TLS_CERT", "networking", "TLS certificate file", c.TLSCertFile != "", "restricted", "Configured certificate path; see direct TLS capability."),
		hidden("SCRUMBOY_TLS_KEY", "networking", "TLS private key file", c.TLSKeyFile != "", "secret", "Configured private key path; see direct TLS capability."),
		enum("SCRUMBOY_MODE", "server_database", "Instance mode", c.ScrumboyMode, "full", "Server authentication mode.", "full", "anonymous"),
		hidden("DATA_DIR", "server_database", "Data directory", c.DataDir != "", "restricted", "Storage directory, derived from SQLITE_PATH when supplied."),
		hidden("SQLITE_PATH", "server_database", "Database path", c.DBPath != "", "restricted", "Resolved SQLite database path."),
		number("SQLITE_BUSY_TIMEOUT_MS", "server_database", "SQLite busy timeout", int64(c.SQLiteBusyTimeout), 30000, "ms", "Configured SQLite busy timeout."),
		enum("SQLITE_JOURNAL_MODE", "server_database", "SQLite journal mode", strings.ToUpper(c.SQLiteJournalMode), "WAL", "Requested SQLite journal mode.", "DELETE", "TRUNCATE", "PERSIST", "MEMORY", "WAL", "OFF"),
		enum("SQLITE_SYNCHRONOUS", "server_database", "SQLite synchronous mode", strings.ToUpper(c.SQLiteSynchronous), "FULL", "Requested SQLite synchronous mode.", "OFF", "NORMAL", "FULL", "EXTRA", "0", "1", "2", "3"),
		number("MAX_REQUEST_BODY_BYTES", "server_database", "Maximum request size", c.MaxRequestBodyBytes, 1048576, "bytes", "Ordinary API request body limit."),
		number("MAX_TRELLO_IMPORT_BYTES", "server_database", "Maximum Trello import size", c.MaxTrelloImportBytes, 33554432, "bytes", "Trello JSON import limit."),
		flag("SCRUMBOY_DEBUG_PUSH", "diagnostics", "Push debug logging", c.PushDebug, false, "Enable push send and prune debug logging."),
		flag("SCRUMBOY_SMTP_DEBUG", "diagnostics", "SMTP debug logging", c.SMTPDebug, false, "Enable mail delivery debug logging."),
		hidden("SCRUMBOY_ABUSE_POLICY_FILE", "diagnostics", "Abuse policy file", c.AbusePolicyFile != "", "restricted", "Optional abuse protection policy; unset uses built-in defaults."),
	}
}

// validOIDCInventoryURL checks local URI syntax only. It also accepts HTTP,
// which the authentication implementation supports for local deployments.
func validOIDCInventoryURL(value string, issuer bool) bool {
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" ||
		u.User != nil || strings.Contains(value, "#") || strings.IndexFunc(value, unicode.IsSpace) >= 0 ||
		strings.HasSuffix(u.Host, ":") || (issuer && (u.ForceQuery || u.RawQuery != "")) {
		return false
	}
	if strings.HasPrefix(u.Host, "[") {
		addr, err := netip.ParseAddr(u.Hostname())
		if err != nil || !addr.Is6() {
			return false
		}
	} else if strings.Contains(u.Hostname(), ":") {
		return false
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		return err == nil && n >= 1 && n <= 65535
	}
	return true
}
