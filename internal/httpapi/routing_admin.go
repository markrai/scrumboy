package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"

	useradminapp "scrumboy/internal/application/useradmin"
	"scrumboy/internal/store"
)

func (s *Server) handleAdmin(w http.ResponseWriter, r *http.Request, rest []string) {
	if len(rest) == 2 && rest[0] == "instance" && rest[1] == "config" {
		s.handleAdminInstanceConfig(w, r)
		return
	}
	// Admin endpoints require authentication and admin/owner role
	// Authorization matrix:
	// | Action                | Owner | Admin | User |
	// | --------------------- | ----- | ----- | ---- |
	// | List users            | ✅     | ✅     | ❌    |
	// | Promote user -> admin  | ✅     | ❌     | ❌    |
	// | Promote admin -> owner | ❌     | ❌     | ❌    |
	// | Delete user           | ✅     | ❌     | ❌    |
	// | Demote admin          | ✅     | ❌     | ❌    |
	// | Password reset link   | ✅     | ❌     | ❌    |
	// | Service-token archive | ✅     | ❌     | ❌    |
	// Store remains authoritative for mutation-time Owner and persistence
	// invariants. Selected create, role, deletion, and password-reset
	// orchestration delegates through internal/application/useradmin after
	// this shared transport gate.
	ctx := s.requestContext(r)
	userID, ok := store.UserIDFromContext(ctx)
	if !ok {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return
	}

	// Check if user has admin or owner role
	u, err := s.store.GetUser(ctx, userID)
	if err != nil {
		writeStoreErr(w, err, false)
		return
	}
	if u.SystemRole != store.SystemRoleOwner && u.SystemRole != store.SystemRoleAdmin {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "admin or owner role required", nil)
		return
	}

	if len(rest) == 0 {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}

	if rest[0] == "integrations" {
		s.handleAdminIntegrations(w,r,userID,rest[1:])
		return
	}

	if rest[0] == "users" {
		if len(rest) == 1 {
			// GET /api/admin/users or POST /api/admin/users
			s.handleAdminUsersListOrCreate(w, r, userID)
		} else if len(rest) == 3 && rest[2] == "role" {
			// PATCH /api/admin/users/{id}/role
			s.handleAdminUsersUpdateRole(w, r, rest[1])
		} else if len(rest) == 3 && rest[2] == "password-reset" {
			// POST /api/admin/users/{id}/password-reset
			s.handleAdminUsersPasswordReset(w, r, rest[1])
		} else if len(rest) == 2 {
			// DELETE /api/admin/users/{id}
			s.handleAdminUsersDelete(w, r, rest[1])
		} else {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		}
		return
	}

	if rest[0] == "service-accounts" {
		s.handleAdminServiceAccounts(w, r, userID, rest[1:])
		return
	}

	if rest[0] == "service-tokens" {
		s.handleAdminServiceTokenRevoke(w, r, userID, rest[1:])
		return
	}

	if rest[0] == "service-token-archive" && len(rest) == 1 {
		// GET/DELETE /api/admin/service-token-archive (owner-only; enforced by store)
		s.handleAdminServiceTokenArchive(w, r, userID)
		return
	}

	if rest[0] == "settings" && len(rest) == 2 && rest[1] == "email-notify-default" {
		// GET/PUT /api/admin/settings/email-notify-default
		s.handleAdminEmailNotifyDefault(w, r, userID)
		return
	}

	if rest[0] == "settings" && len(rest) == 2 && rest[1] == "due-reminder" {
		// GET/PUT/DELETE /api/admin/settings/due-reminder
		s.handleAdminDueReminder(w, r, userID)
		return
	}

	if rest[0] == "settings" && len(rest) == 2 && rest[1] == "default-board" {
		// GET/PUT/DELETE /api/admin/settings/default-board
		s.handleAdminDefaultBoard(w, r, userID)
		return
	}

	writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
}

func (s *Server) handleAdminUsersListOrCreate(w http.ResponseWriter, r *http.Request, requesterID int64) {
	ctx := s.requestContext(r)

	switch r.Method {
	case http.MethodGet:
		// GET /api/admin/users - list all users
		users, err := s.store.ListUsers(ctx, requesterID)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		usersJSON := make([]userJSON, len(users))
		for i, u := range users {
			usersJSON[i] = userToJSON(u)
		}
		writeJSON(w, http.StatusOK, usersJSON)

	case http.MethodPost:
		// POST /api/admin/users - create user
		var in struct {
			Email    string `json:"email"`
			Name     string `json:"name"`
			Password string `json:"password"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}

		u, err := s.userCreations.Create(ctx, useradminapp.CreateCommand{
			Email:    in.Email,
			Name:     in.Name,
			Password: in.Password,
		})
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}

		writeJSON(w, http.StatusCreated, userToJSON(u))

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
	}
}

func (s *Server) handleAdminUsersUpdateRole(w http.ResponseWriter, r *http.Request, targetIDStr string) {
	if r.Method != http.MethodPatch {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return
	}

	targetID, ok := parseInt64(targetIDStr)
	if !ok {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid user id", nil)
		return
	}

	var in struct {
		Role string `json:"role"`
	}
	if err := readJSON(w, r, s.maxBody, &in); err != nil {
		return
	}

	if in.Role != "admin" && in.Role != "user" && in.Role != "guest" {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "role must be 'admin', 'user', or 'guest'", nil)
		return
	}

	ctx := s.requestContext(r)
	newRole, ok := store.ParseSystemRole(in.Role)
	if !ok {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid role", nil)
		return
	}

	prepared, err := s.userRoleMutations.Prepare(ctx, useradminapp.RoleChangeCommand{
		TargetUserID: targetID,
		NewRole:      newRole,
	})
	if err != nil {
		if errors.Is(err, useradminapp.ErrActorRequired) {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return
		}
		writeInternal(w, err)
		return
	}

	u, err := prepared.Update()
	if err != nil {
		writeStoreErr(w, err, false)
		return
	}

	writeJSON(w, http.StatusOK, userToJSON(u))
}

func (s *Server) handleAdminUsersDelete(w http.ResponseWriter, r *http.Request, targetIDStr string) {
	if r.Method != http.MethodDelete {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return
	}

	targetID, ok := parseInt64(targetIDStr)
	if !ok {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid user id", nil)
		return
	}

	ctx := s.requestContext(r)
	prepared, err := s.userDeletions.Prepare(ctx, useradminapp.DeleteCommand{
		TargetUserID: targetID,
	})
	if err != nil {
		if errors.Is(err, useradminapp.ErrActorRequired) {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return
		}
		writeInternal(w, err)
		return
	}

	if err := prepared.Delete(); err != nil {
		writeStoreErr(w, err, false)
		return
	}

	writeJSON(w, http.StatusNoContent, nil)
}

func (s *Server) handleAdminUsersPasswordReset(w http.ResponseWriter, r *http.Request, targetIDStr string) {
	if s.oidcService != nil && s.oidcService.Config().LocalAuthDisabled {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return
	}

	if len(s.encryptionKey) == 0 {
		writeError(w, http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Password reset is not configured. Set SCRUMBOY_ENCRYPTION_KEY (e.g. openssl rand -base64 32) and restart.", nil)
		return
	}

	targetID, ok := parseInt64(targetIDStr)
	if !ok {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid user id", nil)
		return
	}

	ctx := s.requestContext(r)
	prepared, err := s.userPasswordResets.Prepare(ctx, useradminapp.PasswordResetCommand{
		TargetUserID: targetID,
	})
	if err != nil {
		switch {
		case errors.Is(err, useradminapp.ErrActorRequired):
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		case errors.Is(err, useradminapp.ErrOwnerRequired):
			writeError(w, http.StatusForbidden, "FORBIDDEN", "owner role required", nil)
		case errors.Is(err, useradminapp.ErrSelfPasswordReset):
			writeError(w, http.StatusBadRequest, "BAD_REQUEST", "cannot generate reset link for yourself", nil)
		case errors.Is(err, useradminapp.ErrOwnerPasswordResetTarget):
			writeError(w, http.StatusForbidden, "FORBIDDEN", "cannot reset password for another owner", nil)
		default:
			writeStoreErr(w, err, false)
		}
		return
	}

	// Rate limit: max 10 resets per minute per admin
	if s.passwordResetAdminLimiter != nil && !s.passwordResetAdminLimiter.Allow("admin_reset:"+strconv.FormatInt(prepared.RequesterID(), 10), "") {
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many reset links; try again later", nil)
		return
	}

	issued, err := prepared.Issue(s.encryptionKey)
	if err != nil {
		if errors.Is(err, useradminapp.ErrResetTokenGeneration) {
			writeInternal(w, err)
			return
		}
		writeStoreErr(w, err, false)
		return
	}

	resetURL := s.resetBaseURL(r) + "/auth/reset-password?token=" + url.QueryEscape(issued.Token)

	writeJSON(w, http.StatusOK, map[string]any{
		"reset_url":  resetURL,
		"expires_at": issued.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

// handleAdminEmailNotifyDefault gets/sets the org-wide default emailNotifications
// preference newly created users are seeded with. It never touches
// existing users' own preferences -- see seedEmailNotifyPrefTx in internal/store.
func (s *Server) handleAdminEmailNotifyDefault(w http.ResponseWriter, r *http.Request, requesterID int64) {
	ctx := s.requestContext(r)

	switch r.Method {
	case http.MethodGet:
		// GET /api/admin/settings/email-notify-default
		pref, customized, err := s.store.GetEmailNotifyOrgDefault(ctx)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		canonical, err := json.Marshal(pref)
		if err != nil {
			writeInternal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"value":      string(canonical),
			"customized": customized,
		})
		return

	case http.MethodPut:
		// PUT /api/admin/settings/email-notify-default - Body: { value: string }
		var in struct {
			Value string `json:"value"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}
		if err := s.store.SetEmailNotifyOrgDefault(ctx, requesterID, in.Value); err != nil {
			writeStoreErr(w, err, false)
			return
		}
		pref, _, err := s.store.GetEmailNotifyOrgDefault(ctx)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		canonical, err := json.Marshal(pref)
		if err != nil {
			writeInternal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"value":      string(canonical),
			"customized": true,
		})
		return

	case http.MethodDelete:
		// DELETE /api/admin/settings/email-notify-default - reset to unconfigured.
		// Existing users' preferences are untouched; subsequent users get no seeded row.
		if err := s.store.ClearEmailNotifyOrgDefault(ctx, requesterID); err != nil {
			writeStoreErr(w, err, false)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
	}
}

// handleAdminDefaultBoard gets/sets/clears the org-wide default board project
// (and project role) new users are auto-enrolled into at creation time. It
// never touches existing users' memberships -- see
// seedDefaultBoardMembershipTx in internal/store.
func (s *Server) handleAdminDefaultBoard(w http.ResponseWriter, r *http.Request, requesterID int64) {
	ctx := s.requestContext(r)

	switch r.Method {
	case http.MethodGet:
		// GET /api/admin/settings/default-board
		projectID, role, customized, err := s.store.GetDefaultBoardOrgSetting(ctx)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		resp := map[string]any{"customized": customized, "role": role.String()}
		if customized {
			resp["projectId"] = projectID
		} else {
			resp["projectId"] = nil
		}
		writeJSON(w, http.StatusOK, resp)
		return

	case http.MethodPut:
		// PUT /api/admin/settings/default-board - Body: { projectId: number, role?: string }
		var in struct {
			ProjectID int64   `json:"projectId"`
			Role      *string `json:"role"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}
		var role store.ProjectRole
		if in.Role == nil {
			// Preserve an already-configured role when older clients omit it.
			_, existingRole, _, err := s.store.GetDefaultBoardOrgSetting(ctx)
			if err != nil {
				writeStoreErr(w, err, false)
				return
			}
			role = existingRole
		} else {
			role = store.ProjectRole(*in.Role)
			if !store.IsValidProjectRole(role) {
				writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid role", nil)
				return
			}
		}
		if err := s.store.SetDefaultBoardOrgSetting(ctx, requesterID, in.ProjectID, role); err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"projectId":  in.ProjectID,
			"role":       role.String(),
			"customized": true,
		})
		return

	case http.MethodDelete:
		// DELETE /api/admin/settings/default-board - reset to unconfigured.
		// Existing users' memberships are untouched; subsequent users get no
		// seeded project_members row.
		if err := s.store.ClearDefaultBoardOrgSetting(ctx, requesterID); err != nil {
			writeStoreErr(w, err, false)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
	}
}

// handleAdminDueReminder reads, sets or resets the org-wide "due soon" reminder
// lead time. 0 hours disables reminders.
func (s *Server) handleAdminDueReminder(w http.ResponseWriter, r *http.Request, requesterID int64) {
	ctx := s.requestContext(r)

	switch r.Method {
	case http.MethodGet:
		// GET /api/admin/settings/due-reminder
		hours, customized, err := s.store.GetDueReminderLeadHours(ctx)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"leadHours": hours, "customized": customized, "defaultLeadHours": store.DefaultDueReminderLeadHours})
		return

	case http.MethodPut:
		// PUT /api/admin/settings/due-reminder - Body: { leadHours: number } (0 disables)
		var in struct {
			LeadHours *int `json:"leadHours"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return
		}
		if in.LeadHours == nil {
			writeValidationError(w, "missing leadHours", "missing_lead_hours", map[string]any{"field": "leadHours"})
			return
		}
		if err := s.store.SetDueReminderLeadHours(ctx, requesterID, *in.LeadHours); err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"leadHours": *in.LeadHours, "customized": true, "defaultLeadHours": store.DefaultDueReminderLeadHours})
		return

	case http.MethodDelete:
		// DELETE /api/admin/settings/due-reminder - reset to the default lead time.
		if err := s.store.ClearDueReminderLeadHours(ctx, requesterID); err != nil {
			writeStoreErr(w, err, false)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
	}
}

// handleAdminServiceTokenArchive lists (GET) or purges (DELETE) archived service-token records of
// deleted users. The store requires the owner role for both.
func (s *Server) handleAdminServiceTokenArchive(w http.ResponseWriter, r *http.Request, requesterID int64) {
	ctx := s.requestContext(r)
	q := r.URL.Query()

	switch r.Method {
	case http.MethodGet:
		// GET /api/admin/service-token-archive?limit=&before=
		limit := 50
		if raw := q.Get("limit"); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil {
				writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid limit", nil)
				return
			}
			limit = n
		}
		var before int64
		if raw := q.Get("before"); raw != "" {
			n, ok := parseInt64(raw)
			if !ok {
				writeError(w, http.StatusBadRequest, "BAD_REQUEST", "invalid before cursor", nil)
				return
			}
			before = n
		}

		items, next, err := s.store.ListArchivedServiceAPITokens(ctx, requesterID, limit, before)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"items":      archivedServiceAPITokensToJSON(items),
			"nextBefore": next,
		})

	case http.MethodDelete:
		// DELETE /api/admin/service-token-archive?archivedBefore=<RFC 3339>
		raw := q.Get("archivedBefore")
		if raw == "" {
			writeError(w, http.StatusBadRequest, "BAD_REQUEST", "archivedBefore is required", nil)
			return
		}
		archivedBefore, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "BAD_REQUEST", "archivedBefore must be an RFC 3339 timestamp", nil)
			return
		}

		deleted, err := s.store.PurgeArchivedServiceAPITokens(ctx, requesterID, archivedBefore)
		if err != nil {
			writeStoreErr(w, err, false)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
	}
}
