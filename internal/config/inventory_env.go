package config

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type envInput struct {
	present bool
	source  string
	invalid bool
}

type envReader struct {
	inputs map[string]envInput
}

func newEnvReader() *envReader {
	return &envReader{inputs: make(map[string]envInput)}
}

func (r *envReader) lookup(key string) (string, bool) {
	raw, present := os.LookupEnv(key)
	source := "unset"
	if raw != "" {
		source = "environment"
	}
	r.inputs[key] = envInput{present: present, source: source}
	return raw, present
}

func (r *envReader) mark(key, source string, invalid bool) {
	input := r.inputs[key]
	input.source = source
	input.invalid = invalid
	r.inputs[key] = input
}

func (r *envReader) raw(key string) string {
	raw, _ := r.lookup(key)
	return raw
}

func (r *envReader) text(key string) string {
	v := strings.TrimSpace(r.raw(key))
	if v == "" {
		r.mark(key, "unset", false)
	}
	return v
}

func (r *envReader) getenv(key, defaultValue string) string {
	if v := r.raw(key); v != "" {
		return v
	}
	if defaultValue != "" {
		r.mark(key, "default", false)
	}
	return defaultValue
}

func (r *envReader) getenvInt(key string, defaultValue int) int {
	v := r.raw(key)
	if v == "" {
		r.mark(key, "default", false)
		return defaultValue
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		r.mark(key, "fallback", true)
		return defaultValue
	}
	return n
}

func (r *envReader) wallEnabledFromEnv() bool {
	const key = "SCRUMBOY_WALL_ENABLED"
	switch strings.ToLower(r.text(key)) {
	case "0", "false", "off", "no":
		return false
	case "":
		r.mark(key, "default", false)
	case "1", "true", "on", "yes":
	default:
		r.mark(key, "fallback", true)
	}
	return true
}

func (r *envReader) defaultOnFeatureFromEnv(key string, warnings *[]string) bool {
	raw := r.raw(key)
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case "":
		r.mark(key, "default", false)
		return true
	case "1", "true", "on", "yes":
		return true
	case "0", "false", "off", "no":
		return false
	default:
		r.mark(key, "environment", true)
		*warnings = append(*warnings, fmt.Sprintf("%s=%q is not recognized (use 1 or 0); feature disabled", key, raw))
		return false
	}
}

func (r *envReader) optInFeatureEnabledFromEnv(key string) bool {
	return r.optInFeatureFromEnv(key, nil)
}

func (r *envReader) optInFeatureFromEnv(key string, warnings *[]string) bool {
	raw := r.raw(key)
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case "":
		r.mark(key, "default", false)
		return false
	case "0", "false", "off", "no":
		return false
	case "1", "true", "on", "yes":
		return true
	default:
		r.mark(key, "environment", true)
		if warnings != nil {
			*warnings = append(*warnings, fmt.Sprintf("%s=%q is not recognized (use 1 or 0); feature disabled", key, raw))
		}
		return false
	}
}

func (r *envReader) trustProxyFromEnv() bool {
	return r.optInFeatureEnabledFromEnv("SCRUMBOY_TRUST_PROXY")
}

func (r *envReader) exactFlag(key, enabledValue, disabledValue string, fold bool) bool {
	v := r.text(key)
	if fold {
		v = strings.ToLower(v)
	}
	switch v {
	case "":
		r.mark(key, "default", false)
	case enabledValue, disabledValue:
	default:
		r.mark(key, "environment", true)
	}
	return v == enabledValue
}

func (r *envReader) oidcAllowedEmailDomainsFromEnv() []string {
	const key = "SCRUMBOY_OIDC_ALLOWED_EMAIL_DOMAINS"
	raw := r.text(key)
	if raw == "" {
		return nil
	}
	var domains []string
	for _, part := range strings.Split(raw, ",") {
		d := strings.ToLower(strings.TrimSpace(part))
		d = strings.TrimPrefix(d, "@")
		if d != "" {
			domains = append(domains, d)
		}
	}
	return domains
}

func (r *envReader) resolveDataDir(dataDirOverride string) (string, string, error) {
	dataDir := dataDirOverride
	sqlitePath := r.raw("SQLITE_PATH")
	if dataDir == "" {
		if sqlitePath != "" {
			r.raw("DATA_DIR")
			r.mark("DATA_DIR", "derived", false)
			dataDir = filepath.Dir(sqlitePath)
		} else {
			dataDir = r.getenv("DATA_DIR", "./data")
		}
	}
	if dataDir == "" {
		return "", "", fmt.Errorf("data dir is empty")
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return "", "", fmt.Errorf("create data dir: %w", err)
	}
	f, err := os.CreateTemp(dataDir, ".writetest-*")
	if err != nil {
		return "", "", fmt.Errorf("data dir not writable: %w", err)
	}
	_ = f.Close()
	_ = os.Remove(f.Name())

	dbPath := sqlitePath
	if dbPath == "" || dataDirOverride != "" {
		r.mark("SQLITE_PATH", "derived", false)
		dbPath = filepath.Join(dataDir, "app.db")
	}
	return dataDir, dbPath, nil
}

func (r *envReader) smtpPortFromEnv() (port int, explicit bool) {
	const key = "SCRUMBOY_SMTP_PORT"
	raw, ok := r.lookup(key)
	if !ok {
		r.mark(key, "default", false)
		return defaultSMTPPort, false
	}
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 1 || n > 65535 {
		r.mark(key, "environment", true)
		return 0, true
	}
	return n, true
}

func (r *envReader) smtpTLSMode() string {
	const key = "SCRUMBOY_SMTP_TLS_MODE"
	raw := r.text(key)
	switch strings.ToLower(raw) {
	case "":
		r.mark(key, "default", false)
	case "starttls", "implicit", "none":
	default:
		r.mark(key, "fallback", true)
	}
	return normalizeSMTPTLSMode(raw)
}

func (r *envReader) publicURL() string {
	const key = "SCRUMBOY_PUBLIC_BASE_URL"
	raw := r.text(key)
	v := NormalizeBaseURL(raw)
	if raw != "" && v == "" {
		r.mark(key, "environment", true)
	}
	return v
}

func (r *envReader) assetBudgetBytesFromEnv(key string, defaultMB int) int64 {
	mb := r.getenvInt(key, defaultMB)
	if mb < 0 {
		r.mark(key, "fallback", true)
		mb = defaultMB
	}
	if int64(mb) > math.MaxInt64>>20 {
		// Flag overflow for the inspector while preserving the runtime conversion.
		r.mark(key, "environment", true)
	}
	return int64(mb) << 20
}

func (r *envReader) attachmentMaxBytesFromEnv(warnings *[]string) int64 {
	const key = "SCRUMBOY_ATTACHMENT_MAX_MB"
	const (
		defaultMB = 10
		hardMB    = 100
	)
	raw, ok := r.lookup(key)
	if !ok || strings.TrimSpace(raw) == "" {
		r.mark(key, "default", false)
		return defaultMB << 20
	}
	mb, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || mb < 1 || mb > hardMB {
		r.mark(key, "fallback", true)
		*warnings = append(*warnings, "SCRUMBOY_ATTACHMENT_MAX_MB must be an integer from 1 to 100; using 10")
		return defaultMB << 20
	}
	return int64(mb) << 20
}
