package config

import (
	"strings"
	"testing"
)

func TestAttachmentMaxBytesFromEnv(t *testing.T) {
	for _, tc := range []struct {
		raw     string
		want    int64
		warning bool
	}{
		{"", 10 << 20, false}, {"1", 1 << 20, false}, {"100", 100 << 20, false},
		{"0", 10 << 20, true}, {"101", 10 << 20, true}, {"invalid", 10 << 20, true},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			t.Setenv("DATA_DIR", t.TempDir())
			t.Setenv("SQLITE_PATH", "")
			t.Setenv("SCRUMBOY_ATTACHMENT_MAX_MB", tc.raw)
			cfg := FromEnv()
			if cfg.AttachmentMaxBytes != tc.want {
				t.Fatalf("got %d want %d", cfg.AttachmentMaxBytes, tc.want)
			}
			found := false
			for _, warning := range cfg.Warnings {
				found = found || strings.Contains(warning, "SCRUMBOY_ATTACHMENT_MAX_MB")
			}
			if found != tc.warning {
				t.Fatalf("warnings %v, want warning %v", cfg.Warnings, tc.warning)
			}
		})
	}
}

func TestAttachmentAllowAllTypesFromEnv(t *testing.T) {
	for _, tc := range []struct {
		name    string
		raw     *string
		want    bool
		warning bool
	}{
		{name: "default", want: false},
		{name: "false", raw: ptr("false"), want: false},
		{name: "true", raw: ptr("true"), want: true},
		{name: "invalid", raw: ptr("sometimes"), want: false, warning: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DATA_DIR", t.TempDir())
			t.Setenv("SQLITE_PATH", "")
			t.Setenv("SCRUMBOY_ATTACHMENTS_ENABLED", "true")
			if tc.raw == nil {
				unsetEnv(t, "SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES")
			} else {
				t.Setenv("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", *tc.raw)
			}
			cfg := FromEnv()
			if cfg.AttachmentAllowAllTypes != tc.want {
				t.Fatalf("allow all types = %v, want %v", cfg.AttachmentAllowAllTypes, tc.want)
			}
			found := false
			for _, warning := range cfg.Warnings {
				found = found || strings.Contains(warning, "SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES")
			}
			if found != tc.warning {
				t.Fatalf("warnings %v, want warning %v", cfg.Warnings, tc.warning)
			}
		})
	}
}

func TestAttachmentsEnabledFromEnv(t *testing.T) {
	for _, tc := range []struct {
		name    string
		raw     *string
		want    bool
		warning bool
	}{
		{name: "default", want: true},
		{name: "empty", raw: ptr(""), want: true},
		{name: "false", raw: ptr("false"), want: false},
		{name: "zero", raw: ptr("0"), want: false},
		{name: "off", raw: ptr("off"), want: false},
		{name: "no", raw: ptr("no"), want: false},
		{name: "true", raw: ptr("true"), want: true},
		{name: "one", raw: ptr("1"), want: true},
		{name: "on", raw: ptr("on"), want: true},
		{name: "yes", raw: ptr("yes"), want: true},
		{name: "invalid", raw: ptr("sometimes"), want: false, warning: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DATA_DIR", t.TempDir())
			t.Setenv("SQLITE_PATH", "")
			if tc.raw == nil {
				unsetEnv(t, "SCRUMBOY_ATTACHMENTS_ENABLED")
			} else {
				t.Setenv("SCRUMBOY_ATTACHMENTS_ENABLED", *tc.raw)
			}
			cfg := FromEnv()
			if cfg.AttachmentsEnabled != tc.want {
				t.Fatalf("attachments enabled = %v, want %v", cfg.AttachmentsEnabled, tc.want)
			}
			found := false
			for _, warning := range cfg.Warnings {
				found = found || strings.Contains(warning, "SCRUMBOY_ATTACHMENTS_ENABLED")
			}
			if found != tc.warning {
				t.Fatalf("warnings %v, want warning %v", cfg.Warnings, tc.warning)
			}
		})
	}
}

func TestAttachmentsDisabledTakesPrecedenceOverAllowAllTypes(t *testing.T) {
	t.Setenv("DATA_DIR", t.TempDir())
	t.Setenv("SQLITE_PATH", "")
	t.Setenv("SCRUMBOY_ATTACHMENTS_ENABLED", "false")
	t.Setenv("SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES", "true")
	cfg := FromEnv()
	if cfg.AttachmentsEnabled || cfg.AttachmentAllowAllTypes {
		t.Fatalf("attachments enabled=%v allow all=%v", cfg.AttachmentsEnabled, cfg.AttachmentAllowAllTypes)
	}
}

func ptr(value string) *string {
	return &value
}
