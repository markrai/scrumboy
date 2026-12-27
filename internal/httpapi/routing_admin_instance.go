package httpapi

import (
	"net/http"
	"strconv"

	"scrumboy/internal/config"
	"scrumboy/internal/store"
)

type instanceCapability struct {
	Key    string `json:"key"`
	State  string `json:"state"`
	Source string `json:"source,omitempty"`
	Reason string `json:"reason,omitempty"`
}

type instanceConfigResponse struct {
	Settings     []config.InstanceSetting `json:"settings"`
	Capabilities []instanceCapability     `json:"capabilities"`
}

func (s *Server) handleAdminInstanceConfig(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.mode != "full" {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	cookie, err := r.Cookie("scrumboy_session")
	if err != nil || cookie.Value == "" {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return
	}
	user, err := s.store.GetUserBySessionToken(r.Context(), cookie.Value)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return
	}
	if user.SystemRole != store.SystemRoleOwner || user.IsService {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "owner role required", nil)
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return
	}
	if len(s.instanceConfig) == 0 {
		writeError(w, http.StatusServiceUnavailable, "UNAVAILABLE", "instance configuration unavailable", nil)
		return
	}
	writeJSON(w, http.StatusOK, s.instanceConfigView())
}

func (s *Server) instanceConfigView() instanceConfigResponse {
	rows := append([]config.InstanceSetting(nil), s.instanceConfig...)
	byKey := make(map[string]*config.InstanceSetting, len(rows))
	for i := range rows {
		byKey[rows[i].Key] = &rows[i]
	}
	configured := func(key string) bool {
		row := byKey[key]
		return row != nil && row.State == "configured"
	}
	present := func(key string) bool {
		row := byKey[key]
		return row != nil && row.Present
	}
	flag := func(key string, active bool, reason string) {
		row := byKey[key]
		if row == nil {
			return
		}
		value := strconv.FormatBool(active)
		if row.Value != value {
			row.RequestedValue = row.Value
			row.Value = value
		}
		if row.State == "invalid" {
			return
		}
		switch {
		case active:
			row.State = "enabled"
		case row.RequestedValue == "true":
			row.State = "blocked"
			row.Reason = reason
		default:
			row.State = "disabled"
		}
	}
	number := func(key string, value int64) {
		row := byKey[key]
		if row == nil {
			return
		}
		actual := strconv.FormatInt(value, 10)
		if actual != row.Value {
			row.RequestedValue = row.Value
			row.Value = actual
			row.Source = "fallback"
			row.State = "invalid"
			row.Reason = "invalid_input"
		}
	}
	flag("SCRUMBOY_WALL_ENABLED", s.wallEnabled, "unavailable")
	flag("SCRUMBOY_MARKDOWN_NOTES_ENABLED", s.markdownNotesEnabled, "unavailable")
	flag("SCRUMBOY_MERMAID_NOTES_ENABLED", s.mermaidNotesEnabled, "requires_markdown")
	inlineReason := "requires_asset_storage"
	if !s.markdownNotesEnabled {
		inlineReason = "requires_markdown"
	}
	flag("SCRUMBOY_INLINE_IMAGES_ENABLED", s.inlineImagesEnabled, inlineReason)
	flag("SCRUMBOY_DRAWING_ENABLED", s.drawingEnabled, "unavailable")
	flag("SCRUMBOY_WALL_DRAWING_ENABLED", s.wallDrawingEnabled, "requires_wall")
	flag("SCRUMBOY_PUBLIC_PROJECTS_ENABLED", s.publicProjectsEnabled, "unavailable")
	flag("SCRUMBOY_LANDING_PAGE_ENABLED", s.fullModeLandingEnabled(), "unavailable")
	flag("SCRUMBOY_ATTACHMENTS_ENABLED", s.attachmentsEnabled, "requires_attachment_storage")
	flag("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", s.attachmentAllowAllTypes, "requires_attachments")
	flag("SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", s.oidcService != nil && s.oidcService.Config().LocalAuthDisabled, "requires_oidc")
	flag("SCRUMBOY_TRUST_PROXY", s.trustProxy, "unavailable")
	flag("SCRUMBOY_DEBUG_PUSH", s.pushDebug, "unavailable")
	number("MAX_REQUEST_BODY_BYTES", s.maxBody)
	number("MAX_TRELLO_IMPORT_BYTES", s.maxTrelloImportBody)

	encryption := len(s.encryptionKey) != 0
	if row := byKey["SCRUMBOY_ENCRYPTION_KEY"]; row != nil && row.State == "configured" && !encryption {
		row.State = "invalid"
		row.Reason = "invalid_input"
	}

	capabilities := make([]instanceCapability, 0, 9)
	capability := func(key string, active, attempted bool, reason, source string) {
		c := instanceCapability{Key: key, State: "not_configured", Source: source}
		if active {
			c.State = "enabled"
		} else if attempted {
			c.State = "blocked"
			c.Reason = reason
		}
		capabilities = append(capabilities, c)
	}
	oidc := instanceCapability{Key: "oidc", State: "not_configured"}
	for _, key := range []string{"SCRUMBOY_OIDC_ISSUER", "SCRUMBOY_OIDC_REDIRECT_URL", "SCRUMBOY_OIDC_CLIENT_ID", "SCRUMBOY_OIDC_CLIENT_SECRET"} {
		row := byKey[key]
		if row != nil && row.State == "invalid" {
			oidc.State, oidc.Reason = "invalid", "invalid_input"
			break
		}
		if configured(key) {
			oidc.State, oidc.Reason = "blocked", "requires_complete_oidc"
		}
	}
	if oidc.State != "invalid" && s.oidcService != nil {
		oidc.State, oidc.Reason = "enabled", ""
	}
	capabilities = append(capabilities, oidc)
	smtpAttempted := configured("SCRUMBOY_SMTP_HOST") || configured("SCRUMBOY_SMTP_FROM") || present("SCRUMBOY_SMTP_PORT")
	capability("smtp", s.smtpConfigured, smtpAttempted, "requires_valid_smtp", "")
	capability("email_notifications", s.smtpConfigured && s.publicBaseURL != "", smtpAttempted, "requires_smtp_and_public_url", "")
	capability("password_reset", s.selfServicePasswordResetEnabled(), smtpAttempted, "requires_smtp_public_url_encryption_and_local_auth", "")
	push := instanceCapability{Key: "web_push", State: s.pushStatus.State}
	if push.State == pushStateUnavailable {
		push.State = "blocked"
	}
	if s.pushStatus.Reason != nil {
		switch *s.pushStatus.Reason {
		case pushReasonInvalidSubscriber, pushReasonInvalidVAPIDPublicKey, pushReasonInvalidVAPIDPrivateKey, pushReasonInitializationFailed:
			push.Reason = *s.pushStatus.Reason
		}
	}
	capabilities = append(capabilities, push)
	provider, _, receiver := s.githubSnapshot()
	githubManual := configured("SCRUMBOY_GITHUB_APP_ID") || configured("SCRUMBOY_GITHUB_APP_PRIVATE_KEY_FILE")
	githubSource := ""
	if githubManual {
		githubSource = "environment"
	} else if provider != nil {
		githubSource = "managed"
	}
	capability("github_app", provider != nil, githubManual, "requires_github_app", githubSource)
	webhookManual := configured("SCRUMBOY_GITHUB_WEBHOOK_SECRET") || configured("SCRUMBOY_GITHUB_WEBHOOK_SECRET_FILE")
	webhookSource := ""
	if webhookManual {
		webhookSource = "environment"
	} else if receiver != nil {
		webhookSource = "managed"
	}
	capability("github_webhooks", provider != nil && receiver != nil, webhookManual, "requires_github_app_and_webhook_secret", webhookSource)
	enc := instanceCapability{Key: "encryption", State: "not_configured"}
	if encryption {
		enc.State = "enabled"
	} else if row := byKey["SCRUMBOY_ENCRYPTION_KEY"]; row != nil && row.State == "invalid" {
		enc.State = "invalid"
		enc.Reason = "invalid_input"
	}
	capabilities = append(capabilities, enc)
	tls := instanceCapability{Key: "direct_tls", State: "disabled"}
	if s.instanceTLS {
		tls.State = "enabled"
	}
	capabilities = append(capabilities, tls)
	return instanceConfigResponse{Settings: rows, Capabilities: capabilities}
}
