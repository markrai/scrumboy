package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	boardapp "scrumboy/internal/application/board"
	membershipapp "scrumboy/internal/application/membership"
	projectapp "scrumboy/internal/application/project"
	tagapp "scrumboy/internal/application/tag"
	"scrumboy/internal/store"
)

func (s *Server) handleProjects(w http.ResponseWriter, r *http.Request, rest []string) {
	// In anonymous deployment mode, numeric-ID project routes are closed.
	// Paste-style rename uses PATCH /api/board/{slug}.
	// See TestAnonymousMode_RenameProjectAuthorization for the contract.
	if s.mode == "anonymous" {
		// Numeric project routes are not part of the paste-board contract.
		// Anonymous rename uses PATCH /api/board/{slug}.
		writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
		return
	}

	if s.handleProjectsRoot(w, r, rest) {
		return
	}
	if len(rest) == 0 {
		return
	}

	projectID, ok := parseInt64(rest[0])
	if !ok {
		writeValidationError(w, "invalid project id", "invalid_project_id", map[string]any{"field": "projectId"})
		return
	}

	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		ctx := s.requestContext(r)
		project, err := s.store.GetProject(ctx, projectID)
		if err == nil {
			err = s.authorizeNumericProjectRead(ctx, project)
			if err != nil {
				writeStoreErr(w, err, true)
				return
			}
		} else if !errors.Is(err, store.ErrNotFound) {
			writeStoreErr(w, err, true)
			return
		}
	}

	if s.handleProjectsProjectItem(w, r, rest, projectID) {
		return
	}
	if s.handleProjectsProjectReads(w, r, rest, projectID) {
		return
	}
	if s.handleProjectsProjectMembers(w, r, rest, projectID) {
		return
	}
	if s.handleProjectsProjectAvailableUsers(w, r, rest, projectID) {
		return
	}
	if s.handleProjectsProjectTags(w, r, rest, projectID) {
		return
	}

	writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
}

func (s *Server) authorizeNumericProjectRead(ctx context.Context, project store.Project) error {
	if project.ExpiresAt == nil {
		return nil
	}
	if !project.ExpiresAt.After(time.Now()) || project.CreatorUserID == nil {
		return store.ErrNotFound
	}
	userID, ok := store.UserIDFromContext(ctx)
	if !ok {
		return store.ErrNotFound
	}
	if userID == *project.CreatorUserID {
		return nil
	}
	role, err := s.store.GetProjectRole(ctx, project.ID, userID)
	if err != nil {
		return err
	}
	if !role.HasMinimumRole(store.RoleViewer) {
		return store.ErrNotFound
	}
	return nil
}

func (s *Server) handleProjectsRoot(w http.ResponseWriter, r *http.Request, rest []string) bool {
	// /api/projects
	if len(rest) != 0 {
		return false
	}

	switch r.Method {
	case http.MethodGet:
		// If auth is enabled, require authentication.
		if _, ok := store.UserIDFromContext(s.requestContext(r)); !ok {
			if n, err := s.store.CountUsers(s.requestContext(r)); err == nil && n > 0 {
				writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
				return true
			}
		}
		projects, err := s.store.ListProjects(s.requestContext(r))
		if err != nil {
			if errors.Is(err, store.ErrUnauthorized) {
				writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
				return true
			}
			writeInternal(w, err)
			return true
		}
		writeJSON(w, http.StatusOK, projectsToJSON(projects))
		return true

	case http.MethodPost:
		var in struct {
			Name     string `json:"name"`
			Workflow *[]struct {
				Key      string `json:"key"`
				Name     string `json:"name"`
				Color    string `json:"color"`
				Position int    `json:"position"`
				IsDone   bool   `json:"isDone"`
			} `json:"workflow"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return true
		}
		var workflow []store.WorkflowColumn
		if in.Workflow != nil {
			workflow = make([]store.WorkflowColumn, 0, len(*in.Workflow))
			for _, col := range *in.Workflow {
				workflow = append(workflow, store.WorkflowColumn{
					Key:      col.Key,
					Name:     col.Name,
					Color:    col.Color,
					Position: col.Position,
					IsDone:   col.IsDone,
				})
			}
		}
		prepared := s.projectCreations.Prepare(s.requestContext(r), projectapp.RESTDurableCreationCommand{
			Name:     in.Name,
			Workflow: workflow,
		})
		p, err := prepared.Create()
		if err != nil {
			writeStoreErr(w, err, false)
			return true
		}
		writeJSON(w, http.StatusCreated, projectToJSON(p))
		return true

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return true
	}
}

func (s *Server) handleProjectsProjectItem(w http.ResponseWriter, r *http.Request, rest []string, projectID int64) bool {
	// /api/projects/{id}
	if len(rest) != 1 {
		return false
	}

	switch r.Method {
	case http.MethodDelete:
		ctx := s.requestContext(r)
		userID, ok := store.UserIDFromContext(ctx)
		if !ok {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		prepared := s.projectDeletions.Prepare(ctx, projectapp.RESTDeletionCommand{
			ProjectID:   projectID,
			ActorUserID: userID,
		})
		if err := prepared.Delete(); err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		w.WriteHeader(http.StatusNoContent)
		return true

	case http.MethodPatch:
		ctx := s.requestContext(r)
		var in struct {
			Name  *string `json:"name"`
			Image *string `json:"image"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return true
		}
		if existing, err := s.store.GetProject(ctx, projectID); err == nil && existing.ExpiresAt != nil {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
			return true
		}
		prepared, err := s.projectUpdates.Prepare(ctx, projectapp.RESTUpdateTarget{
			ProjectID: projectID,
			Mode:      s.storeMode(),
		})
		if err != nil {
			writeProjectUpdateError(w, err)
			return true
		}
		project, err := prepared.Update(projectapp.RESTUpdateCommand{
			Name:  in.Name,
			Image: in.Image,
		})
		if err != nil {
			writeProjectUpdateError(w, err)
			return true
		}
		writeJSON(w, http.StatusOK, projectToJSON(project))
		return true

	default:
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "method not allowed", nil)
		return true
	}
}

func writeProjectUpdateError(w http.ResponseWriter, err error) {
	if errors.Is(err, projectapp.ErrActorRequired) {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return
	}
	writeStoreErr(w, err, true)
}

func (s *Server) handleProjectsProjectReads(w http.ResponseWriter, r *http.Request, rest []string, projectID int64) bool {
	if len(rest) == 2 && rest[1] == "board" && r.Method == http.MethodGet {
		// This is a supported compatibility endpoint. Its unpaged response is
		// intentionally distinct from the preferred paged slug routes. Do not
		// add deprecation or sunset signals without an approved API lifecycle
		// policy and migration window.
		ctx := s.requestContext(r)
		prepared, err := s.boardReads.PrepareLegacy(ctx, boardapp.LegacyReadTarget{
			ProjectID: projectID,
			Mode:      s.storeMode(),
		})
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		tags, err := parseBoardTagFilters(r.URL.Query()["tag"])
		if err != nil {
			writeValidationError(w, err.Error(), "too_many_tag_filters", map[string]any{"field": "tag", "max": maxBoardTagFilters})
			return true
		}
		search := strings.TrimSpace(r.URL.Query().Get("search"))
		if search == "" {
			search = ""
		}
		assigneeFilter, err := s.parseAssigneeFilterFromQuery(ctx, r)
		if err != nil {
			writeValidationError(w, "invalid assignee", "invalid_assignee", map[string]any{"field": "assignee"})
			return true
		}
		priorityFilter, err := s.parsePriorityFilterFromQuery(r)
		if err != nil {
			writeValidationError(w, "invalid priority", "invalid_priority", map[string]any{"field": "priority"})
			return true
		}
		sprintFilter, err := s.parseSprintFilterFromQuery(r)
		if err != nil {
			writeValidationError(w, err.Error(), "invalid_sprint_id", map[string]any{"field": "sprintId"})
			return true
		}
		sortOrder, err := s.parseSortOrderFromQuery(r)
		if err != nil {
			writeValidationError(w, "invalid sort", "invalid_sort", map[string]any{"field": "sort"})
			return true
		}
		result, err := prepared.Read(boardapp.LegacyQuery{
			TagFilters:     tags,
			SearchFilter:   search,
			AssigneeFilter: assigneeFilter,
			PriorityFilter: priorityFilter,
			SprintFilter:   sprintFilter,
			SortOrder:      sortOrder,
		})
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, boardToJSON(
			result.Project,
			result.Workflow,
			result.Priorities,
			result.Tags,
			result.Columns,
		))
		return true
	}

	if len(rest) == 2 && rest[1] == "burndown" && r.Method == http.MethodGet {
		points, err := s.store.GetRealBurndown(s.requestContext(r), projectID, s.storeMode())
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, realBurndownToJSON(points))
		return true
	}

	if len(rest) == 2 && rest[1] == "backlog-size" && r.Method == http.MethodGet {
		points, err := s.store.GetBacklogSize(s.requestContext(r), projectID, s.storeMode())
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, burndownToJSON(points))
		return true
	}

	return false
}

func (s *Server) handleProjectsProjectMembers(w http.ResponseWriter, r *http.Request, rest []string, projectID int64) bool {
	if len(rest) == 2 && rest[1] == "members" && r.Method == http.MethodGet {
		ctx := s.requestContext(r)
		userID, ok := store.UserIDFromContext(ctx)
		if !ok {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		members, err := s.store.ListProjectMembers(ctx, projectID, userID)
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, projectMembersToJSON(members))
		return true
	}

	if len(rest) == 2 && rest[1] == "members" && r.Method == http.MethodPost {
		var in struct {
			UserID int64  `json:"user_id"`
			Role   string `json:"role"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return true
		}

		role, ok := store.ParseProjectRole(in.Role)
		if !ok || !store.IsValidProjectRole(role) {
			writeValidationError(w, "invalid role", "invalid_role", map[string]any{"field": "role"})
			return true
		}

		ctx := s.requestContext(r)
		prepared, err := s.membershipMutations.Prepare(ctx, membershipapp.ResolvedRESTMutationTarget{
			ProjectID: projectID,
		})
		if errors.Is(err, membershipapp.ErrActorRequired) {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		if err != nil {
			writeInternal(w, err)
			return true
		}

		members, err := prepared.Add(membershipapp.AddCommand{
			TargetUserID: in.UserID,
			Role:         role,
		})
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, projectMembersToJSON(members))
		return true
	}

	if len(rest) == 3 && rest[1] == "members" && r.Method == http.MethodDelete {
		targetUserID, ok := parseInt64(rest[2])
		if !ok {
			writeValidationError(w, "invalid user id", "invalid_user_id", map[string]any{"field": "userId"})
			return true
		}

		ctx := s.requestContext(r)
		prepared, err := s.membershipMutations.Prepare(ctx, membershipapp.ResolvedRESTMutationTarget{
			ProjectID: projectID,
		})
		if errors.Is(err, membershipapp.ErrActorRequired) {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		if err != nil {
			writeInternal(w, err)
			return true
		}

		members, err := prepared.Remove(membershipapp.RemoveCommand{TargetUserID: targetUserID})
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, projectMembersToJSON(members))
		return true
	}

	if len(rest) == 3 && rest[1] == "members" && r.Method == http.MethodPatch {
		targetUserID, ok := parseInt64(rest[2])
		if !ok {
			writeValidationError(w, "invalid user id", "invalid_user_id", map[string]any{"field": "userId"})
			return true
		}
		var in struct {
			Role string `json:"role"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return true
		}
		role, ok := store.ParseMemberRole(in.Role)
		if !ok {
			writeValidationError(w, "invalid role", "invalid_role", map[string]any{"field": "role"})
			return true
		}
		ctx := s.requestContext(r)
		prepared, err := s.membershipMutations.Prepare(ctx, membershipapp.ResolvedRESTMutationTarget{
			ProjectID: projectID,
		})
		if errors.Is(err, membershipapp.ErrActorRequired) {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		if err != nil {
			writeInternal(w, err)
			return true
		}
		members, err := prepared.UpdateRole(membershipapp.UpdateRoleCommand{
			TargetUserID: targetUserID,
			Role:         role,
		})
		if err != nil {
			switch {
			case errors.Is(err, store.ErrNotFound):
				writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", nil)
			case errors.Is(err, store.ErrConflict):
				writeError(w, http.StatusConflict, "CONFLICT", err.Error(), nil)
			case errors.Is(err, store.ErrUnauthorized):
				writeError(w, http.StatusForbidden, "FORBIDDEN", "forbidden", nil)
			case errors.Is(err, store.ErrValidation):
				writeValidationError(w, err.Error(), validationReasonFromStoreError(err), map[string]any{"field": "role"})
			default:
				writeStoreErr(w, err, true)
			}
			return true
		}
		writeJSON(w, http.StatusOK, projectMembersToJSON(members))
		return true
	}

	return false
}

func (s *Server) handleProjectsProjectAvailableUsers(w http.ResponseWriter, r *http.Request, rest []string, projectID int64) bool {
	if len(rest) != 2 || rest[1] != "available-users" || r.Method != http.MethodGet {
		return false
	}

	userID, ok := store.UserIDFromContext(s.requestContext(r))
	if !ok {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
		return true
	}

	users, err := s.store.ListAvailableUsersForProject(s.requestContext(r), userID, projectID)
	if err != nil {
		writeStoreErr(w, err, true)
		return true
	}

	usersJSON := make([]userJSON, 0, len(users))
	for _, u := range users {
		usersJSON = append(usersJSON, userToJSON(u))
	}
	writeJSON(w, http.StatusOK, usersJSON)
	return true
}

func (s *Server) handleProjectsProjectTags(w http.ResponseWriter, r *http.Request, rest []string, projectID int64) bool {
	if len(rest) == 2 && rest[1] == "tags" && r.Method == http.MethodGet {
		pc, err := s.store.GetProjectContextForRead(s.requestContext(r), projectID, s.storeMode())
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		tags, err := s.store.ListTagCounts(s.requestContext(r), &pc)
		if err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		writeJSON(w, http.StatusOK, tagCountsToJSON(tags))
		return true
	}

	if len(rest) == 5 && rest[1] == "tags" && rest[2] == "id" && rest[4] == "color" && r.Method == http.MethodPatch {
		ctx := s.requestContext(r)
		userID, ok := store.UserIDFromContext(ctx)
		if !ok {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		var tagID int64
		if _, err := fmt.Sscanf(rest[3], "%d", &tagID); err != nil || tagID <= 0 {
			writeValidationError(w, "invalid tagId", "invalid_tag_id", map[string]any{"field": "tagId"})
			return true
		}
		var in struct {
			Color *string `json:"color"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return true
		}
		// Durable numeric project route: project-aware membership + role checks.
		prepared, err := s.tagColors.PrepareProjectID(ctx, tagapp.ProjectIDColorCommand{
			Project:      tagapp.ResolvedProject{ProjectID: projectID, Kind: tagapp.DurableProject},
			ViewerUserID: &userID,
			TagID:        tagID,
			Color:        tagapp.NewColorIntent(in.Color),
		})
		if err != nil {
			writeTagColorPrepareError(w, err)
			return true
		}
		if err := prepared.Update(); err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		w.WriteHeader(http.StatusNoContent)
		return true
	}

	// PATCH /api/projects/{id}/tags/{name}/color - set the viewer's personal color for a
	// grouped personal label. Any authenticated member may set their own display color;
	// SetViewerTagColorByName rejects non-members and temporary boards.
	//
	// KNOWN LIMITATION: a personal color preference is stored per backing tag row, and
	// those rows are shared across the viewer's other projects, so this write can change
	// what the viewer sees elsewhere. Only the current project gets a refresh event; the
	// viewer's other boards pick the new color up on their next load. This is deliberate:
	// the change is invisible to every other member, so broadcasting refreshes to their
	// boards would be pure noise.
	if len(rest) == 4 && rest[1] == "tags" && rest[3] == "color" && r.Method == http.MethodPatch {
		ctx := s.requestContext(r)
		userID, ok := store.UserIDFromContext(ctx)
		if !ok {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		tagName := rest[2]
		var in struct {
			Color *string `json:"color"`
		}
		if err := readJSON(w, r, s.maxBody, &in); err != nil {
			return true
		}
		prepared, err := s.tagColors.PrepareProjectName(ctx, tagapp.ProjectNameColorCommand{
			Project:      tagapp.ResolvedProject{ProjectID: projectID, Kind: tagapp.DurableProject},
			ViewerUserID: &userID,
			Name:         tagName,
			Color:        tagapp.NewColorIntent(in.Color),
		})
		if err != nil {
			writeTagColorPrepareError(w, err)
			return true
		}
		if err := prepared.Update(); err != nil {
			writeStoreErr(w, err, true)
			return true
		}
		w.WriteHeader(http.StatusNoContent)
		return true
	}

	if len(rest) == 4 && rest[1] == "tags" && rest[2] == "id" && r.Method == http.MethodDelete {
		ctx := s.requestContext(r)
		userID, ok := store.UserIDFromContext(ctx)
		if !ok {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		var tagID int64
		if _, err := fmt.Sscanf(rest[3], "%d", &tagID); err != nil || tagID <= 0 {
			writeValidationError(w, "invalid tagId", "invalid_tag_id", map[string]any{"field": "tagId"})
			return true
		}
		prepared, err := s.tagDeletions.PrepareProjectID(ctx, tagapp.ProjectIDDeleteCommand{
			Project:     tagapp.ResolvedProject{ProjectID: projectID, Kind: tagapp.DurableProject},
			ActorUserID: &userID,
			TagID:       tagID,
		})
		if err != nil {
			writeTagDeletionError(w, err)
			return true
		}
		if err := prepared.Delete(); err != nil {
			writeTagDeletionError(w, err)
			return true
		}
		w.WriteHeader(http.StatusNoContent)
		return true
	}

	// DELETE /api/projects/{id}/tags/{name} - delete only the caller's own personal
	// tag rows for this canonical name. The grouped label may remain if other members
	// still use the name. Refreshes every project affected by the (cross-project) delete.
	// DeleteMyTagByName rejects non-members and temporary boards.
	if len(rest) == 3 && rest[1] == "tags" && r.Method == http.MethodDelete {
		ctx := s.requestContext(r)
		userID, ok := store.UserIDFromContext(ctx)
		if !ok {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "unauthorized", nil)
			return true
		}
		tagName := rest[2]
		prepared, err := s.tagDeletions.PrepareProjectName(ctx, tagapp.ProjectNameDeleteCommand{
			Project:     tagapp.ResolvedProject{ProjectID: projectID, Kind: tagapp.DurableProject},
			ActorUserID: &userID,
			Name:        tagName,
		})
		if err != nil {
			writeTagDeletionError(w, err)
			return true
		}
		if err := prepared.Delete(); err != nil {
			writeTagDeletionError(w, err)
			return true
		}
		w.WriteHeader(http.StatusNoContent)
		return true
	}

	return false
}
