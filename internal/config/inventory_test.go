package config

import (
	"encoding/json"
	"strconv"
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

func TestInstanceInventoryInvalidInputs(t *testing.T) {
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("DATA_DIR", t.TempDir())
	const canary = "inst3r-unapproved-enum"
	for _, key := range []string{"SQLITE_JOURNAL_MODE", "SQLITE_SYNCHRONOUS"} {
		t.Setenv(key, canary)
	}
	t.Setenv("SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", "on")
	t.Setenv("SCRUMBOY_DEBUG_PUSH", "2")
	t.Setenv("SCRUMBOY_SMTP_DEBUG", "true")
	cfg := FromEnv()
	if cfg.OIDCLocalAuthDisabled || cfg.PushDebug || cfg.SMTPDebug ||
		cfg.SQLiteJournalMode != canary || cfg.SQLiteSynchronous != canary {
		t.Fatal("inspector classification changed runtime semantics")
	}
	rows := instanceSettingsByKey(cfg)
	for _, key := range []string{
		"SQLITE_JOURNAL_MODE", "SQLITE_SYNCHRONOUS", "SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED",
		"SCRUMBOY_DEBUG_PUSH", "SCRUMBOY_SMTP_DEBUG",
	} {
		row := rows[key]
		if row.State != "invalid" || row.Source != "environment" || row.Reason != "invalid_input" {
			t.Errorf("%s: expected invalid environment input, got %+v", key, row)
		}
	}
	for _, key := range []string{"SQLITE_JOURNAL_MODE", "SQLITE_SYNCHRONOUS"} {
		row := rows[key]
		if row.Value != "" || row.Default != "" || row.RequestedValue != "" {
			t.Errorf("%s: unsupported enum exposed a value field", key)
		}
	}
	t.Setenv("SQLITE_JOURNAL_MODE", "wal")
	t.Setenv("SQLITE_SYNCHRONOUS", "2")
	t.Setenv("SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", " FALSE ")
	t.Setenv("SCRUMBOY_DEBUG_PUSH", "0")
	t.Setenv("SCRUMBOY_SMTP_DEBUG", "0")
	rows = instanceSettingsByKey(FromEnv())
	if rows["SQLITE_JOURNAL_MODE"].Value != "WAL" || rows["SQLITE_SYNCHRONOUS"].Value != "2" {
		t.Fatal("approved SQLite values were not reported")
	}
	for _, key := range []string{"SCRUMBOY_OIDC_LOCAL_AUTH_DISABLED", "SCRUMBOY_DEBUG_PUSH", "SCRUMBOY_SMTP_DEBUG"} {
		if row := rows[key]; row.State != "disabled" || row.Value != "false" || row.Source != "environment" {
			t.Errorf("%s: expected recognized disabled input, got %+v", key, row)
		}
	}
}

func TestInstanceInventoryAssetBudgetOverflow(t *testing.T) {
	if strconv.IntSize < 64 {
		t.Skip("parser rejects the input before byte conversion on 32-bit platforms")
	}
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("DATA_DIR", t.TempDir())
	const project = "SCRUMBOY_ASSET_PROJECT_BUDGET_MB"
	const instance = "SCRUMBOY_ASSET_INSTANCE_BUDGET_MB"
	t.Setenv(project, "17592186044416")
	t.Setenv(instance, "8796093022207")
	cfg := FromEnv()
	if cfg.AssetProjectBudgetBytes != 0 || cfg.AssetInstanceBudgetBytes != (1<<63)-(1<<20) {
		t.Fatal("runtime budget conversion changed")
	}
	rows := instanceSettingsByKey(cfg)
	if row := rows[project]; row.State != "invalid" || row.Value != "0" || row.Source != "environment" || row.Reason != "invalid_input" {
		t.Errorf("wrapped budget was not distinguished from explicit zero: %+v", row)
	}
	if row := rows[instance]; row.State != "configured" || row.Value != "8796093022207" {
		t.Errorf("largest supported budget was not reported: %+v", row)
	}
	t.Setenv(project, "0")
	if row := instanceSettingsByKey(FromEnv())[project]; row.State != "configured" || row.Value != "0" {
		t.Errorf("explicit zero budget was not reported: %+v", row)
	}
}

func instanceSettingsByKey(cfg Config) map[string]InstanceSetting {
	rows := make(map[string]InstanceSetting)
	for _, row := range cfg.InstanceInventory() {
		rows[row.Key] = row
	}
	return rows
}
