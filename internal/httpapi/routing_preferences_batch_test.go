package httpapi

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"scrumboy/internal/store"
)

func TestUserPreferencesBatch(t *testing.T) {
	ts, sqlDB, cleanup := newTestHTTPServer(t, "full")
	defer cleanup()

	ownerClient := newCookieClient(t)
	bootstrapUserClient(t, ownerClient, ts.URL, "Owner", "batch-owner@example.com", "password123")
	resp, body := doJSON(t, ownerClient, http.MethodPut, ts.URL+"/api/user/preferences", map[string]any{"key": "theme", "value": "dark"}, nil)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT preference: status=%d body=%s", resp.StatusCode, body)
	}

	st := store.New(sqlDB, nil)
	other, err := st.CreateUser(context.Background(), "batch-other@example.com", "password123", "Other")
	if err != nil {
		t.Fatal(err)
	}
	otherClient := newCookieClient(t)
	loginUserClient(t, otherClient, ts.URL, other.Email, "password123")
	endpoint := ts.URL + "/api/user/preferences?keys=theme&keys=missing"
	var batch struct {
		UserID int64             `json:"userId"`
		Values map[string]string `json:"values"`
	}
	resp, body = doJSON(t, ownerClient, http.MethodGet, endpoint, nil, &batch)
	if resp.StatusCode != http.StatusOK || batch.UserID == other.ID || batch.UserID <= 0 || len(batch.Values) != 2 || batch.Values["theme"] != "dark" || batch.Values["missing"] != "" {
		t.Fatalf("owner batch: status=%d body=%s", resp.StatusCode, body)
	}
	if !strings.Contains(resp.Header.Get("Cache-Control"), "no-store") {
		t.Fatal("batch response must not be cached")
	}
	if _, ok := batch.Values["missing"]; !ok {
		t.Fatal("missing preference omitted")
	}
	batch.Values = nil
	resp, body = doJSON(t, otherClient, http.MethodGet, endpoint, nil, &batch)
	if resp.StatusCode != http.StatusOK || batch.UserID != other.ID || len(batch.Values) != 2 || batch.Values["theme"] != "" {
		t.Fatalf("other user batch: status=%d body=%s", resp.StatusCode, body)
	}
	resp, _ = doJSON(t, newCookieClient(t), http.MethodGet, endpoint, nil, nil)
	if resp.StatusCode != http.StatusUnauthorized || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("unauthenticated batch status=%d Cache-Control=%q", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}
	for _, query := range []string{
		"keys=", "keys=theme&key=theme", "keys=theme&keys=%ZZ", "keys=theme;keys=missing", "key=theme&%6Beys=%ZZ",
		"keys=" + strings.Repeat("x", 129), "keys=x" + strings.Repeat("&keys=x", 32),
		"keys=theme&padding=" + strings.Repeat("x", 32*(len("keys=&")+3*128)),
	} {
		resp, _ = doJSON(t, ownerClient, http.MethodGet, ts.URL+"/api/user/preferences?"+query, nil, nil)
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("invalid batch status=%d for %s", resp.StatusCode, query)
		}
	}
	maxKey := strings.Repeat("x", 128)
	resp, body = doJSON(t, ownerClient, http.MethodGet, ts.URL+"/api/user/preferences?"+strings.Repeat("keys="+maxKey+"&", 31)+"keys="+maxKey, nil, &batch)
	if resp.StatusCode != http.StatusOK || batch.Values[maxKey] != "" {
		t.Fatalf("max batch with duplicate keys: status=%d body=%s", resp.StatusCode, body)
	}
	var single map[string]string
	resp, body = doJSON(t, ownerClient, http.MethodGet, ts.URL+"/api/user/preferences?key=theme&ignored=%ZZ", nil, &single)
	if resp.StatusCode != http.StatusOK || single["value"] != "dark" || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("single preference: status=%d body=%s", resp.StatusCode, body)
	}
}

func TestUserPreferencesBatchMatchesSingleReads(t *testing.T) {
	ts, db, cleanup := newTestHTTPServer(t, "full")
	defer cleanup()
	client := newCookieClient(t)
	bootstrapUserClient(t, client, ts.URL, "Owner", "preference-parity@example.com", "password123")
	var user struct{ ID int64 }
	doJSON(t, client, http.MethodGet, ts.URL+"/api/me", nil, &user)

	rows := []struct{ key, value, provenance string }{
		{"wallpaper", `{"v":1,"mode":"color","hex":"#123456"}`, "org_default"},
		{"tagColors", "malformed JSON", "legacy"},
		{"theme", "", "user"},
		{"emailNotifications", `{"enabled":true}`, "legacy"},
	}
	keys := url.Values{"keys": {"missing"}}
	for _, row := range rows {
		if _, err := db.Exec(`INSERT INTO user_preferences (user_id, key, value, provenance, updated_at) VALUES (?, ?, ?, ?, 0)`, user.ID, row.key, row.value, row.provenance); err != nil {
			t.Fatal(err)
		}
		keys.Add("keys", row.key)
	}
	var batch struct{ Values map[string]string }
	resp, body := doJSON(t, client, http.MethodGet, ts.URL+"/api/user/preferences?"+keys.Encode(), nil, &batch)
	if resp.StatusCode != http.StatusOK || len(batch.Values) != len(keys["keys"]) {
		t.Fatalf("batch: status=%d body=%s", resp.StatusCode, body)
	}
	for _, key := range keys["keys"] {
		var single struct{ Value string }
		resp, body := doJSON(t, client, http.MethodGet, ts.URL+"/api/user/preferences?key="+url.QueryEscape(key), nil, &single)
		if value, ok := batch.Values[key]; resp.StatusCode != http.StatusOK || !ok || single.Value != value {
			t.Errorf("batch preference %s differs from single read: status=%d body=%s", key, resp.StatusCode, body)
		}
	}
}

func TestMissingWallpaperRecoveryPreservesConcurrentChanges(t *testing.T) {
	dataDir := t.TempDir()
	ts, db, cleanup := newTestHTTPServerWithOptions(t, Options{DataDir: dataDir})
	defer cleanup()
	client := newCookieClient(t)
	bootstrapUserClient(t, client, ts.URL, "Owner", "wallpaper-recovery@example.com", "password123")
	var user struct{ ID int64 }
	doJSON(t, client, http.MethodGet, ts.URL+"/api/me", nil, &user)
	st := store.New(db, nil)
	const image = `{"v":1,"mode":"image","rev":1}`
	const nextImage = `{"v":1,"mode":"image","rev":2}`
	const off = `{"v":1,"mode":"off"}`
	for _, tc := range []struct {
		name, current, want string
		userID              int64
		status              int
	}{
		{"account changed", image, image, user.ID + 1, http.StatusConflict},
		{"wallpaper changed", nextImage, nextImage, user.ID, http.StatusConflict},
		{"same missing image", image, off, user.ID, http.StatusNoContent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := st.SetUserPreference(t.Context(), user.ID, "wallpaper", tc.current); err != nil {
				t.Fatal(err)
			}
			resp, body := doJSON(t, client, http.MethodPut, ts.URL+"/api/user/preferences", map[string]any{
				"key": "wallpaper", "value": off,
				"recoverWallpaper": map[string]any{"userId": tc.userID, "value": image},
			}, nil)
			if resp.StatusCode != tc.status {
				t.Fatalf("recovery status=%d body=%s", resp.StatusCode, body)
			}
			if got, err := st.GetUserPreference(t.Context(), user.ID, "wallpaper"); err != nil || got != tc.want {
				t.Fatalf("wallpaper=%q err=%v, want %q", got, err, tc.want)
			}
		})
	}
	t.Run("present image supports a body-free verification", func(t *testing.T) {
		if err := st.SetUserPreference(t.Context(), user.ID, "wallpaper", image); err != nil {
			t.Fatal(err)
		}
		dir := filepath.Join(dataDir, "user-wallpapers")
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		content := []byte("stored wallpaper image")
		if err := os.WriteFile(filepath.Join(dir, strconv.FormatInt(user.ID, 10)+".jpg"), content, 0o600); err != nil {
			t.Fatal(err)
		}
		endpoint := ts.URL + "/api/user/wallpaper/image?rev=1"
		resp, body := doJSON(t, client, http.MethodHead, endpoint, nil, nil)
		if resp.StatusCode != http.StatusOK || len(body) != 0 || resp.Header.Get("Cache-Control") != "private, no-store" {
			t.Fatalf("verify image: status=%d Cache-Control=%q body=%q", resp.StatusCode, resp.Header.Get("Cache-Control"), body)
		}
		resp, body = doJSON(t, client, http.MethodGet, endpoint, nil, nil)
		if resp.StatusCode != http.StatusOK || string(body) != string(content) {
			t.Fatalf("get image: status=%d body=%q", resp.StatusCode, body)
		}
	})
}
