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
