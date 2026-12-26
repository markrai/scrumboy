package config

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestInstanceInventory(t *testing.T) {
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("DATA_DIR", t.TempDir())
	for _, key := range []string{
		"SCRUMBOY_WALL_ENABLED", "SCRUMBOY_PUBLIC_PROJECTS_ENABLED", "SCRUMBOY_SMTP_PORT",
		"SCRUMBOY_VAPID_SUBSCRIBER",
	} {
		unsetEnv(t, key)
	}
	const sentinel = "inventory-secret-sentinel"
	t.Setenv("SCRUMBOY_ENCRYPTION_KEY", sentinel)
	t.Setenv("SCRUMBOY_GITHUB_APP_PRIVATE_KEY_FILE", sentinel)
	t.Setenv("SCRUMBOY_SMTP_PASSWORD", sentinel)
	t.Setenv("SCRUMBOY_OIDC_CLIENT_SECRET", sentinel)
	t.Setenv("SCRUMBOY_VAPID_PRIVATE_KEY", sentinel)
	t.Setenv("SCRUMBOY_MARKDOWN_NOTES_ENABLED", "0")
	t.Setenv("SCRUMBOY_MERMAID_NOTES_ENABLED", "1")
	t.Setenv("SCRUMBOY_ATTACHMENTS_ENABLED", "0")
	t.Setenv("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", "1")
	t.Setenv("SCRUMBOY_ATTACHMENT_MAX_MB", sentinel)
	t.Setenv("SQLITE_JOURNAL_MODE", sentinel)
	t.Setenv("SCRUMBOY_PUBLIC_BASE_URL", "https://user:"+sentinel+"@example.test")
	t.Setenv("UNRELATED_PROCESS_SECRET", sentinel)

	cfg := FromEnv()
	rows := cfg.InstanceInventory()
	if len(rows) != 52 {
		t.Fatalf("inventory count = %d, want 52", len(rows))
	}
	byKey := make(map[string]InstanceSetting, len(rows))
	for _, row := range rows {
		if _, exists := byKey[row.Key]; exists {
			t.Fatalf("duplicate key %s", row.Key)
		}
		if row.Source == "" || row.Sensitivity == "" || row.State == "" || row.Label == "" {
			t.Fatalf("incomplete inventory row %s", row.Key)
		}
		byKey[row.Key] = row
	}
	check := func(key, state, source, value string) {
		t.Helper()
		row := byKey[key]
		if row.State != state || row.Source != source || row.Value != value {
			t.Fatalf("%s state/source/value = %s/%s/%s, want %s/%s/%s", key, row.State, row.Source, row.Value, state, source, value)
		}
	}
	check("SCRUMBOY_WALL_ENABLED", "enabled", "default", "true")
	check("SCRUMBOY_PUBLIC_PROJECTS_ENABLED", "disabled", "default", "false")
	check("SCRUMBOY_SMTP_PORT", "configured", "default", "587")
	check("SCRUMBOY_MARKDOWN_NOTES_ENABLED", "disabled", "environment", "false")
	check("SCRUMBOY_MERMAID_NOTES_ENABLED", "enabled", "environment", "true")
	check("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", "enabled", "environment", "true")
	check("SCRUMBOY_ATTACHMENT_MAX_MB", "invalid", "fallback", "10")
	check("SCRUMBOY_PUBLIC_BASE_URL", "invalid", "environment", "")
	check("SCRUMBOY_ENCRYPTION_KEY", "configured", "environment", "")
	if cfg.MermaidNotesEnabled || cfg.AttachmentAllowAllTypes {
		t.Fatal("inventory must not change existing dependency gates")
	}
	encoded, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), sentinel) || strings.Contains(string(encoded), "UNRELATED_PROCESS_SECRET") {
		t.Fatal("inventory exposed raw or unrelated environment content")
	}

	rows[0].Value = sentinel
	t.Setenv("SCRUMBOY_WALL_ENABLED", "0")
	if got := cfg.InstanceInventory()[0].Value; got != "true" {
		t.Fatal("inventory is mutable or rereads the environment")
	}
}

func TestInstanceInventoryExplicitEmptySMTPPort(t *testing.T) {
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("DATA_DIR", t.TempDir())
	t.Setenv("SCRUMBOY_SMTP_PORT", "")
	for _, row := range FromEnv().InstanceInventory() {
		if row.Key == "SCRUMBOY_SMTP_PORT" {
			if !row.Present || row.State != "invalid" || row.Value != "0" {
				t.Fatalf("explicit empty SMTP port: %+v", row)
			}
			return
		}
	}
	t.Fatal("SMTP port missing")
}
