package main

import (
	"bytes"
	"os"
	"testing"
	"unicode/utf8"
)

func TestPinnedCLDRNoticesAreValidUTF8(t *testing.T) {
	paths := []string{
		"../../THIRD_PARTY_NOTICES.md",
		"../../internal/calendar/ics/windows_zones.go",
	}
	required := [][]byte{
		[]byte("Copyright © 1991-2013 Unicode, Inc."),
		[]byte("Copyright © 2001-2026 Unicode, Inc."),
		[]byte("SPDX-License-Identifier: Unicode-3.0"),
	}
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		if !utf8.Valid(data) {
			t.Fatalf("%s is not valid UTF-8", path)
		}
		if bytes.Contains(data, []byte("Â©")) || bytes.Contains(data, []byte("�")) {
			t.Fatalf("%s contains a mojibake copyright marker", path)
		}
		for _, notice := range required {
			if !bytes.Contains(data, notice) {
				t.Errorf("%s does not contain %q", path, notice)
			}
		}
	}

	notice, err := os.ReadFile(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, clause := range [][]byte{
		[]byte("Permission is hereby granted, free of charge"),
		[]byte("THE DATA FILES AND SOFTWARE ARE PROVIDED \"AS IS\""),
		[]byte("IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE"),
	} {
		if !bytes.Contains(notice, clause) {
			t.Errorf("third-party notice is missing Unicode License v3 clause %q", clause)
		}
	}
}
