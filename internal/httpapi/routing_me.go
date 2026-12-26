package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"scrumboy/internal/store"
)

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request, rest []string) {
	ctx := s.requestContext(r)
	userID, ok := store.UserIDFromContext(ctx)
	if !ok {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return
	}

	if len(rest) >= 1 && rest[0] == "tokens" {
		s.handleMeTokens(w, r, ctx, userID, rest[1:])
		return
	}
	if len(rest) == 1 && rest[0] == "realtime" && r.Method == http.MethodGet {
		s.handleMeRealtime(w, r, ctx, userID)
		return
	}
	if len(rest) > 0 {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}

	switch r.Method {
	case http.MethodGet:
		u, err := s.store.GetUser(ctx, userID)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, currentUserToJSON(u))
		return
	case http.MethodPatch:
		var in struct {
			Image json.RawMessage `json:"image"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}
		if in.Image != nil {
			if bytes.Equal(in.Image, []byte("null")) {
				if err := s.store.UpdateUserImage(ctx, userID, nil); err != nil {
					writeStoreErr(w, err, false)
					return
				}
			} else {
				var imgStr string
				if err := json.Unmarshal(in.Image, &imgStr); err != nil {
					writeValidationError(w, "invalid image", "invalid_image", map[string]any{"field": "image"})
					return
				}
				if imgStr == "" {
					writeValidationError(w, "use null to clear avatar", "use_null_to_clear_avatar", map[string]any{"field": "image"})
					return
				}
				if len(imgStr) > 2_000_000 {
					writeValidationError(w, "image too large", "image_too_large", map[string]any{"field": "image"})
					return
				}
				if !validAvatarImage(imgStr) {
					writeValidationError(w, "invalid image", "invalid_image", map[string]any{"field": "image"})
					return
				}
				if err := s.store.UpdateUserImage(ctx, userID, &imgStr); err != nil {
					writeStoreErr(w, err, false)
					return
				}
			}
		}
		u, err := s.store.GetUser(ctx, userID)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, currentUserToJSON(u))
		return
	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return
	}
}

func validAvatarImage(value string) bool {
	header, encoded, ok := strings.Cut(value, ",")
	if !ok || encoded == "" {
		return false
	}
	var mediaType string
	switch header {
	case "data:image/png;base64":
		mediaType = "image/png"
	case "data:image/jpeg;base64":
		mediaType = "image/jpeg"
	case "data:image/gif;base64":
		mediaType = "image/gif"
	case "data:image/webp;base64":
		mediaType = "image/webp"
	default:
		return false
	}
	if strings.ContainsAny(encoded, "\r\n") {
		return false
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	return err == nil && http.DetectContentType(data) == mediaType
}

func (s *Server) handleMeTokens(w http.ResponseWriter, r *http.Request, ctx context.Context, userID int64, rest []string) {
	switch len(rest) {
	case 0:
		switch r.Method {
		case http.MethodGet:
			tokens, err := s.store.ListUserAPITokens(ctx, userID)
			if err != nil {
				writeStoreErr(w, err, false)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"items": apiTokensToJSON(tokens)})
			return
		case http.MethodPost:
			var in struct {
				Name      *string `json:"name"`
				IsService bool    `json:"isService"`
			}
			if err := readJSON(w, r, s.maxBody, &in); err != nil {
				return
			}
			var namePtr *string
			if in.Name != nil {
				n := strings.TrimSpace(*in.Name)
				if n != "" {
					namePtr = &n
				}
			}
			id, plain, createdAt, err := s.store.CreateUserAPIToken(ctx, userID, namePtr, in.IsService)
			if err != nil {
				writeStoreErr(w, err, false)
				return
			}
			writeJSON(w, http.StatusCreated, apiTokenCreateJSON{
				ID:        id,
				Name:      namePtr,
				CreatedAt: createdAt,
				Token:     plain,
				IsService: in.IsService,
			})
			return
		default:
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
	case 1:
		if r.Method != http.MethodDelete {
			writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
			return
		}
		tokenID, err := strconv.ParseInt(rest[0], 10, 64)
		if err != nil || tokenID <= 0 {
			writeValidationError(w, "invalid token id", "invalid_token_id", map[string]any{"field": "id"})
			return
		}
		if err := s.store.RevokeUserAPIToken(ctx, userID, tokenID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
				return
			}
			writeStoreErr(w, err, false)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	default:
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
	}
}

func (s *Server) handleUser(w http.ResponseWriter, r *http.Request, rest []string) {
	// User endpoints require authentication
	ctx := s.requestContext(r)
	userID, ok := store.UserIDFromContext(ctx)
	if !ok {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return
	}

	if len(rest) == 0 {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}

	if len(rest) >= 1 && rest[0] == "wallpaper" {
		s.handleUserWallpaper(w, r, userID, rest)
		return
	}

	if rest[0] == "preferences" {
		s.handleUserPreferences(w, r.WithContext(ctx), userID)
		return
	}

	writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
}

func (s *Server) handleUserPreferences(w http.ResponseWriter, r *http.Request, userID int64) {
	ctx := r.Context()

	switch r.Method {
	case http.MethodGet:
		if hasPreferenceBatchQuery(r.URL.RawQuery) {
			w.Header().Set("Cache-Control", "private, no-store")
			// Allow the full batch even when every byte in each key is percent-encoded.
			if len(r.URL.RawQuery) > 32*(len("keys=&")+3*128) {
				writeError(w, http.StatusBadRequest, "BAD_REQUEST", "preference query too long", nil)
				return
			}
			query, err := url.ParseQuery(r.URL.RawQuery)
			if err != nil {
				writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid preference query", nil)
				return
			}
			keys := query["keys"]
			if _, single := query["key"]; single || len(keys) == 0 || len(keys) > 32 {
				writeError(w, http.StatusBadRequest, "BAD_REQUEST", "provide 1 to 32 keys without key", nil)
				return
			}
			for _, key := range keys {
				if len(key) == 0 || len(key) > 128 {
					writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid preference key", nil)
					return
				}
			}
			values, err := s.store.GetUserPreferences(ctx, userID, keys)
			if err != nil {
				writeInternal(w, err)
				return
			}
			writeJSON(w, http.StatusOK, struct {
				UserID int64             `json:"userId"`
				Values map[string]string `json:"values"`
			}{UserID: userID, Values: values})
			return
		}
		// GET /api/user/preferences?key=tagColors
		key := r.URL.Query().Get("key")
		if key == "" {
			writeError(w, http.StatusBadRequest, "BAD_REQUEST", "missing key parameter", nil)
			return
		}
		value, err := s.store.GetUserPreference(ctx, userID, key)
		if err != nil {
			writeInternal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"value": value})
		return

	case http.MethodPut:
		// PUT /api/user/preferences - Body: { key: string, value: string }
		var in struct {
			Key              string `json:"key"`
			Value            string `json:"value"`
			RecoverWallpaper *struct {
				UserID int64  `json:"userId"`
				Value  string `json:"value"`
			} `json:"recoverWallpaper"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}
		if in.Key == "" {
			writeError(w, http.StatusBadRequest, "BAD_REQUEST", "missing key", nil)
			return
		}
		if in.Key == wallpaperPrefKey {
			p, err := store.ParseWallpaperPref(in.Value)
			if err != nil {
				writeStoreErr(w, err, true)
				return
			}
			if p.Mode == "image" {
				writeValidationError(w, "image wallpaper must be uploaded via POST /api/user/wallpaper/image", "image_wallpaper_requires_upload", map[string]any{"field": "value"})
				return
			}
			if recovery := in.RecoverWallpaper; recovery != nil {
				previous, err := store.ParseWallpaperPref(recovery.Value)
				if err != nil || previous.Mode != "image" || p.Mode != "off" {
					writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid wallpaper recovery", nil)
					return
				}
				if recovery.UserID != userID || s.dataDir == "" {
					writeError(w, http.StatusConflict, "CONFLICT", "wallpaper changed", nil)
					return
				}
				if _, err := os.Stat(s.userWallpaperFilePath(userID)); !errors.Is(err, os.ErrNotExist) {
					writeError(w, http.StatusConflict, "CONFLICT", "wallpaper changed", nil)
					return
				}
				changed, err := s.store.RecoverMissingWallpaperPreference(ctx, userID, recovery.Value, in.Value)
				if err != nil {
					writeInternal(w, err)
					return
				}
				if !changed {
					writeError(w, http.StatusConflict, "CONFLICT", "wallpaper changed", nil)
					return
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
			if err := s.store.SetUserPreference(ctx, userID, in.Key, in.Value); err != nil {
				writeStoreErr(w, err, true)
				return
			}
			if p.Mode == "off" || p.Mode == "color" {
				s.deleteUserWallpaperFile(userID)
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err := s.store.SetUserPreference(ctx, userID, in.Key, in.Value); err != nil {
			writeStoreErr(w, err, true)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return
	}
}

// Detect malformed batch queries while retaining the legacy single-read query parser.
func hasPreferenceBatchQuery(rawQuery string) bool {
	for field := range strings.SplitSeq(rawQuery, "&") {
		name, _, _ := strings.Cut(field, "=")
		if decoded, err := url.QueryUnescape(name); err == nil && decoded == "keys" {
			return true
		}
	}
	return false
}
