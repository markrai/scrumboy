package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func TestMeAvatarValidationAndRoundTrip(t *testing.T) {
	ts, _, cleanup := newTestHTTPServer(t, "full")
	defer cleanup()

	owner := newCookieClient(t)
	bootstrapUserClient(t, owner, ts.URL, "Owner", "avatar-owner@example.com", "password123")

	var member struct{ ID int64 }
	resp, body := doJSON(t, owner, http.MethodPost, ts.URL+"/api/admin/users", map[string]any{
		"name": "Member", "email": "avatar-member@example.com", "password": "password123",
	}, &member)
	if resp.StatusCode != http.StatusCreated || member.ID <= 0 {
		t.Fatalf("create member: status=%d body=%s", resp.StatusCode, body)
	}

	var project struct{ ID int64 }
	resp, body = doJSON(t, owner, http.MethodPost, ts.URL+"/api/projects", map[string]any{"name": "Avatar Project"}, &project)
	if resp.StatusCode != http.StatusCreated || project.ID <= 0 {
		t.Fatalf("create project: status=%d body=%s", resp.StatusCode, body)
	}
	membersURL := ts.URL + "/api/projects/" + strconv.FormatInt(project.ID, 10) + "/members"
	resp, body = doJSON(t, owner, http.MethodPost, membersURL, map[string]any{"user_id": member.ID, "role": "contributor"}, nil)
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		t.Fatalf("add member: status=%d body=%s", resp.StatusCode, body)
	}

	client := newCookieClient(t)
	loginUserClient(t, client, ts.URL, "avatar-member@example.com", "password123")
	endpoint := ts.URL + "/api/me"
	const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB9sAAAAASUVORK5CYII="

	assertStored := func(want string) {
		t.Helper()
		var profile struct{ Image *string }
		resp, body := doJSON(t, client, http.MethodGet, endpoint, nil, &profile)
		if resp.StatusCode != http.StatusOK || (want == "" && profile.Image != nil) || (want != "" && (profile.Image == nil || *profile.Image != want)) {
			t.Fatalf("profile avatar mismatch: status=%d body=%s", resp.StatusCode, body)
		}
		var members []projectMemberJSON
		resp, body = doJSON(t, owner, http.MethodGet, membersURL, nil, &members)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("members: status=%d body=%s", resp.StatusCode, body)
		}
		for _, item := range members {
			if item.UserID == member.ID {
				if (want == "" && item.Image != nil) || (want != "" && (item.Image == nil || *item.Image != want)) {
					t.Fatalf("member avatar mismatch: %v", item.Image)
				}
				return
			}
		}
		t.Fatal("member missing")
	}

	resp, body = doJSON(t, client, http.MethodPatch, endpoint, map[string]any{"image": image}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("valid avatar: status=%d body=%s", resp.StatusCode, body)
	}
	assertStored(image)

	for _, invalid := range []struct {
		name  string
		value any
	}{
		{"attribute", `x" data-avatar-regression="1`},
		{"remote URL", "https://example.test/avatar.png"},
		{"SVG", "data:image/svg+xml;base64,PHN2Zz4="},
		{"invalid base64", "data:image/png;base64,%%%%"},
		{"wrong media type", strings.Replace(image, "image/png", "image/jpeg", 1)},
		{"not image", "data:image/png;base64,aGVsbG8="},
		{"empty", ""},
		{"non-string", 123},
		{"oversize", strings.Repeat("A", 2_000_001)},
	} {
		t.Run(invalid.name, func(t *testing.T) {
			resp, _ := doJSON(t, client, http.MethodPatch, endpoint, map[string]any{"image": invalid.value}, nil)
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("invalid avatar: status=%d", resp.StatusCode)
			}
			assertStored(image)
		})
	}

	resp, body = doJSON(t, client, http.MethodPatch, endpoint, map[string]any{}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("omitted image: status=%d body=%s", resp.StatusCode, body)
	}
	assertStored(image)

	resp, body = doJSON(t, client, http.MethodPatch, endpoint, map[string]any{"image": nil}, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("clear image: status=%d body=%s", resp.StatusCode, body)
	}
	assertStored("")
}
