package mcp

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWantMemberImagesDefaultsToTrue(t *testing.T) {
	if !wantMemberImages(memberImagesOption{}) ||
		!wantMemberImages(memberImagesOption{set: true, value: true}) ||
		wantMemberImages(memberImagesOption{set: true, value: false}) {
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
	if err := json.Unmarshal([]byte(`{"projectSlug":"p","userId":1,"role":"viewer","includeImages":false}`), &a); err != nil {
		t.Fatal(err)
	}
	if wantMemberImages(a.IncludeImages) {
		t.Fatal("members_add and members_updateRole: includeImages=false must omit images")
	}
	for _, input := range []string{
		`{"projectSlug":"p","includeImages":null}`,
		`{"projectSlug":"p","userId":1,"role":"viewer","includeImages":null}`,
	} {
		if err := json.Unmarshal([]byte(input), &l); err == nil {
			t.Fatalf("includeImages:null must not decode: %s", input)
		}
	}
}

func TestProjectMemberImageSerialization(t *testing.T) {
	avatar := "data:image/png;base64,nonempty-avatar"
	item := projectMemberItem{Image: &avatar}

	withImage, err := json.Marshal(item)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(withImage), `"image":"`+avatar+`"`) {
		t.Fatalf("nonempty image missing from default projection: %s", withImage)
	}

	item.Image = nil
	withoutImage, err := json.Marshal(item)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(withoutImage), `"image"`) {
		t.Fatalf("projected image must be omitted, not serialized as null: %s", withoutImage)
	}
}
