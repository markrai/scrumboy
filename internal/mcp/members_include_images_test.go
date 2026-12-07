package mcp

import (
	"encoding/json"
	"testing"
)

func TestWantMemberImagesDefaultsToTrue(t *testing.T) {
	f, tr := false, true
	if !wantMemberImages(nil) || !wantMemberImages(&tr) || wantMemberImages(&f) {
		t.Fatal("wantMemberImages must default to true and honor an explicit false")
	}
}

func TestMembersInputsDecodeIncludeImages(t *testing.T) {
	var l membersListInput
	if err := json.Unmarshal([]byte(`{"projectSlug":"p","includeImages":false}`), &l); err != nil {
		t.Fatal(err)
	}
	if wantMemberImages(l.IncludeImages) {
		t.Fatal("members_list: includeImages=false must omit images")
	}
	var a membersAddInput
	if err := json.Unmarshal([]byte(`{"projectSlug":"p","userId":1,"role":"viewer"}`), &a); err != nil {
		t.Fatal(err)
	}
	if !wantMemberImages(a.IncludeImages) {
		t.Fatal("members_add: omitted includeImages must keep images")
	}
}
