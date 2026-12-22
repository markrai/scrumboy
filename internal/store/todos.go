package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

type CreateTodoInput struct {
	Title            string
	Body             string
	Tags             []string
	ColumnKey        string
	EstimationPoints *int64
	SprintID         *int64     // NULL = backlog
	AssigneeUserID   *int64     // NULL = unassigned
	PriorityKey      *string    // NULL = no priority set
	DueAt            *time.Time // NULL = no due date
	AfterID          *int64
	BeforeID         *int64
	// CustomFields sets initial values by field key; nil values are ignored.
	CustomFields CustomFieldValues
	Drawings     map[string]json.RawMessage
	NotesInk     NotesInkChange
}

// Bounds for a due date: after the Unix epoch and before 2100-01-01 UTC. Past
// dates are valid (the todo is simply overdue).
const maxDueAtMs int64 = 4102444800000

func validateDueAt(v *time.Time) error {
	if v == nil {
		return nil
	}
	ms := v.UTC().UnixMilli()
	if ms <= 0 || ms >= maxDueAtMs {
		return reasoned(ErrValidation, ReasonInvalidDueAt, ErrValidation.Error()+": dueAt out of range")
	}
	return nil
}

func dueAtArg(v *time.Time) any {
	if v == nil {
		return nil
	}
	return v.UTC().UnixMilli()
}

func sameTimePtr(a, b *time.Time) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return a.UTC().UnixMilli() == b.UTC().UnixMilli()
}

func cloneTimePtr(v *time.Time) *time.Time {
	if v == nil {
		return nil
	}
	// Stored with millisecond precision; normalize so the returned value equals a re-read.
	c := v.UTC().Truncate(time.Millisecond)
	return &c
}

func (s *Store) CreateTodo(ctx context.Context, projectID int64, in CreateTodoInput, mode Mode) (Todo, error) {
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || utf8.RuneCountInString(in.Title) > 200 {
		return Todo{}, fmt.Errorf("%w: invalid title", ErrValidation)
	}
	if utf8.RuneCountInString(in.Body) > 20000 {
		return Todo{}, fmt.Errorf("%w: body too large", ErrValidation)
	}
	if err := validateEstimationPoints(in.EstimationPoints); err != nil {
		return Todo{}, err
	}
	if err := validateDueAt(in.DueAt); err != nil {
		return Todo{}, err
	}
	tags, err := normalizeTags(in.Tags)
	if err != nil {
		return Todo{}, err
	}

	// Race-safety: acquire a write lock before reading MAX(local_id) by executing a write early,
	// and retry on UNIQUE(project_id, local_id) collisions.
	for attempt := 0; attempt < 10; attempt++ {
		tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
		if err != nil {
			return Todo{}, fmt.Errorf("begin create todo: %w", err)
		}
		if err := serializeProjectWriteTx(ctx, tx, projectID); err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}

		p, err := s.getProjectForWriteTx(ctx, tx, projectID, mode)
		if err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}

		isAnonymousBoard := isAnonymousTemporaryBoard(p)

		// Durable projects only: require authenticated project role to create todos.
		// Temporary boards (expires_at set), including FULL-mode creator-owned temps, allow link holders to create without login.
		if p.ExpiresAt == nil {
			enabled, err := authEnabledTx(ctx, tx)
			if err != nil {
				_ = tx.Rollback()
				return Todo{}, err
			}
			if enabled {
				userID, ok := UserIDFromContext(ctx)
				if !ok {
					_ = tx.Rollback()
					return Todo{}, ErrUnauthorized
				}
				role, err := s.getProjectRoleTx(ctx, tx, projectID, userID)
				if err != nil {
					_ = tx.Rollback()
					return Todo{}, err
				}
				if !CanCreateTodo(role) {
					_ = tx.Rollback()
					return Todo{}, ErrUnauthorized
				}
			}
		}

		if isAnonymousBoard && in.AssigneeUserID != nil {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("%w: assignment is not allowed in anonymous mode", ErrValidation)
		}
		if !isAnonymousBoard && in.AssigneeUserID != nil {
			actorID, ok := UserIDFromContext(ctx)
			if !ok || actorID == 0 {
				_ = tx.Rollback()
				return Todo{}, ErrUnauthorized
			}
			role, err := s.getProjectRoleTx(ctx, tx, projectID, actorID)
			if err != nil || role == "" {
				_ = tx.Rollback()
				return Todo{}, ErrUnauthorized
			}
			var assigneeExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)`, *in.AssigneeUserID).Scan(&assigneeExists); err != nil {
				_ = tx.Rollback()
				return Todo{}, fmt.Errorf("check assignee exists: %w", err)
			}
			if !assigneeExists {
				_ = tx.Rollback()
				return Todo{}, fmt.Errorf("%w: assignee does not exist", ErrValidation)
			}
			var isMember bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?)`, projectID, *in.AssigneeUserID).Scan(&isMember); err != nil {
				_ = tx.Rollback()
				return Todo{}, fmt.Errorf("check assignee membership: %w", err)
			}
			if !isMember {
				_ = tx.Rollback()
				return Todo{}, fmt.Errorf("%w: assignee is not a project member", ErrValidation)
			}
			if *in.AssigneeUserID == actorID {
				if role != RoleMaintainer {
					_ = tx.Rollback()
					return Todo{}, ErrUnauthorized
				}
			} else {
				if role != RoleMaintainer {
					_ = tx.Rollback()
					return Todo{}, ErrUnauthorized
				}
			}
		}

		// Get userID from context for tag ownership.
		// For temporary boards: tags are board-scoped (no userID required)
		// For durable projects: tags are user-owned (userID required)
		userID, ok := UserIDFromContext(ctx)
		var userIDPtr *int64
		if !ok && len(tags) > 0 {
			if isTemporaryProject(p) {
				// Allow tags on temporary boards without userID (board-scoped tags)
				userIDPtr = nil
			} else {
				// Require userID for authenticated boards
				enabled, err := authEnabledTx(ctx, tx)
				if err != nil {
					_ = tx.Rollback()
					return Todo{}, err
				}
				if enabled {
					_ = tx.Rollback()
					return Todo{}, fmt.Errorf("%w: userID required for tag operations", ErrUnauthorized)
				}
				// Pre-bootstrap (no users): tags are unsupported.
				tags = nil
				userIDPtr = nil
			}
		} else if ok {
			userIDPtr = &userID
		}

		// Loud-fail if migration is incomplete (NULL local_id would defeat uniqueness).
		var nullCount int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM todos WHERE project_id = ? AND local_id IS NULL`, projectID).Scan(&nullCount); err != nil {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("check null local_id: %w", err)
		}
		if nullCount != 0 {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("%w: todos.local_id is NULL (migration incomplete)", ErrConflict)
		}

		var maxLocalID int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(local_id), 0) FROM todos WHERE project_id = ?`, projectID).Scan(&maxLocalID); err != nil {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("select max local_id: %w", err)
		}
		localID := maxLocalID + 1

		if in.ColumnKey == "" {
			in.ColumnKey = DefaultColumnBacklog
		}
		targetCol, err := validateProjectColumnKeyTx(ctx, tx, projectID, in.ColumnKey)
		if err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}
		if in.PriorityKey != nil {
			if _, err := validateProjectPriorityKeyTx(ctx, tx, projectID, *in.PriorityKey); err != nil {
				_ = tx.Rollback()
				return Todo{}, err
			}
		}
		newRank, err := computeNewRank(ctx, tx, projectID, targetCol.Key, nil, in.AfterID, in.BeforeID)
		if err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}

		if in.SprintID != nil {
			if err := lockProjectSprintsEnabledTx(ctx, tx, projectID); err != nil {
				_ = tx.Rollback()
				return Todo{}, err
			}
			var sprintProjectID int64
			if err := tx.QueryRowContext(ctx, `SELECT project_id FROM sprints WHERE id = ?`, *in.SprintID).Scan(&sprintProjectID); err != nil {
				_ = tx.Rollback()
				if errors.Is(err, sql.ErrNoRows) {
					return Todo{}, fmt.Errorf("%w: sprint not found", ErrValidation)
				}
				return Todo{}, fmt.Errorf("validate sprint: %w", err)
			}
			if sprintProjectID != projectID {
				_ = tx.Rollback()
				return Todo{}, fmt.Errorf("%w: sprint does not belong to project", ErrValidation)
			}
		}

		nowMs := time.Now().UTC().UnixMilli()
		var estimationPoints any
		if in.EstimationPoints != nil {
			estimationPoints = *in.EstimationPoints
		}
		var sprintIDArg any
		if in.SprintID != nil {
			sprintIDArg = *in.SprintID
		}
		doneAt := resolveDoneAtForColumnTransition(false, targetCol.IsDone, nowMs)
		var doneAtArg any = nil
		if doneAt != nil {
			doneAtArg = *doneAt
		}
		var assigneeArg any = nil
		if in.AssigneeUserID != nil {
			assigneeArg = *in.AssigneeUserID
		}
		var priorityKeyArg any = nil
		if in.PriorityKey != nil {
			priorityKeyArg = *in.PriorityKey
		}
		var createdByArg any = nil
		if userIDPtr != nil {
			createdByArg = *userIDPtr
		}
		res, err := tx.ExecContext(ctx, `
INSERT INTO todos(project_id, local_id, title, body, column_key, rank, estimation_points, assignee_user_id, sprint_id, priority_key, created_by_user_id, created_at, updated_at, done_at, due_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			projectID, localID, in.Title, in.Body, in.ColumnKey, newRank, estimationPoints, assigneeArg, sprintIDArg, priorityKeyArg, createdByArg, nowMs, nowMs, doneAtArg, dueAtArg(in.DueAt),
		)
		if err != nil {
			// Retry on unique collision for (project_id, local_id).
			if strings.Contains(err.Error(), "UNIQUE constraint failed: todos.project_id, todos.local_id") ||
				strings.Contains(err.Error(), "idx_todos_project_local_id") {
				_ = tx.Rollback()
				continue
			}
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("insert todo: %w", err)
		}
		todoID, err := res.LastInsertId()
		if err != nil {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("last insert id todo: %w", err)
		}

		if err := syncTodoAssetsTx(ctx, tx, projectID, todoID, in.Body, nowMs); err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}
		if err := s.syncTodoDrawingsTx(ctx, tx, projectID, todoID, in.Body, in.Drawings, nowMs); err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}
		if err := s.syncTodoNotesInkTx(ctx, tx, projectID, todoID, in.Body, in.NotesInk, nowMs); err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}

		// Board-scoped tag path: unowned anonymous temp, OR any temp with no user in ctx (link holder creating todos with tags).
		useBoardScopedTags := isAnonymousBoard || (isTemporaryProject(p) && userIDPtr == nil)
		if userIDPtr != nil || useBoardScopedTags {
			if err := setTodoTags(ctx, tx, projectID, todoID, userIDPtr, useBoardScopedTags, tags); err != nil {
				_ = tx.Rollback()
				return Todo{}, err
			}
		}

		var createdCustomFields CustomFieldValues
		if len(in.CustomFields) > 0 {
			patch, err := resolveCustomFieldPatchTx(ctx, tx, projectID, in.CustomFields)
			if err != nil {
				_ = tx.Rollback()
				return Todo{}, err
			}
			_, createdCustomFields, err = applyCustomFieldPatchTx(ctx, tx, todoID, nil, patch)
			if err != nil {
				_ = tx.Rollback()
				return Todo{}, err
			}
		}

		if err := touchProject(ctx, tx, projectID, nowMs); err != nil {
			_ = tx.Rollback()
			return Todo{}, err
		}

		meta := map[string]any{"local_id": localID, "column_key": in.ColumnKey, "title": in.Title}
		if err := insertAuditEventTx(ctx, tx, projectID, userIDPtr, "todo_created", "todo", &todoID, meta); err != nil {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("audit todo_created: %w", err)
		}
		var lifecycleIdentity todoLifecycleIdentitySnapshot
		if !isAnonymousBoard {
			lifecycleIdentity = captureTodoLifecycleIdentityTx(ctx, tx, in.AssigneeUserID)
		}

		if err := tx.Commit(); err != nil {
			_ = tx.Rollback()
			return Todo{}, fmt.Errorf("commit create todo: %w", err)
		}

		// Track activity: todo creation resets expiration
		if err := s.UpdateBoardActivity(ctx, projectID); err != nil {
			// Log but don't fail the request - activity tracking is best-effort
			_ = err
		}

		todo := Todo{
			ID:               todoID,
			ProjectID:        projectID,
			LocalID:          localID,
			Title:            in.Title,
			Body:             in.Body,
			ColumnKey:        in.ColumnKey,
			Rank:             newRank,
			EstimationPoints: cloneInt64Ptr(in.EstimationPoints),
			AssigneeUserID:   cloneInt64Ptr(in.AssigneeUserID),
			CreatedByUserID:  cloneInt64Ptr(userIDPtr),
			SprintID:         cloneInt64Ptr(in.SprintID),
			PriorityKey:      cloneStringPtr(in.PriorityKey),
			DueAt:            cloneTimePtr(in.DueAt),
			Tags:             tags,
			CustomFields:     createdCustomFields,
			CreatedAt:        time.UnixMilli(nowMs).UTC(),
			UpdatedAt:        time.UnixMilli(nowMs).UTC(),
		}
		if doneAt != nil {
			t := time.UnixMilli(*doneAt).UTC()
			todo.DoneAt = &t
		}
		hadAssignee := in.AssigneeUserID != nil && !isAnonymousBoard
		todo.AssignmentChanged = hadAssignee
		if s.todoAssignedPublisher != nil && hadAssignee {
			actorID, _ := UserIDFromContext(ctx)
			s.todoAssignedPublisher(ctx, projectID, todoID, localID, in.Title, p.Slug, "todo_created", nil, in.AssigneeUserID, actorID, TodoAssignedMutationFacts{
				CreatedByUserID:         cloneInt64Ptr(todo.CreatedByUserID),
				DurableProject:          p.ExpiresAt == nil,
				PublicProjectionChanged: true,
			})
		}
		if !isAnonymousBoard {
			event := TodoLifecycleEvent{Type: TodoEventCreated, ProjectSlug: p.Slug, Todo: todo}
			lifecycleIdentity.apply(&event)
			s.publishTodoLifecycle(ctx, event)
		}
		return todo, nil
	}

	return Todo{}, fmt.Errorf("%w: could not allocate local_id (too much contention)", ErrConflict)
}

type UpdateTodoInput struct {
	Title              string
	Body               string
	Tags               []string
	EstimationPoints   *int64
	AssigneeUserID     *int64
	SprintID           *int64  // when nil, don't update; when non-nil, set to that sprint
	ClearSprint        bool    // when true, set sprint_id to NULL (backlog); overrides SprintID
	PriorityKey        *string // nil means clear when PriorityKeyPresent is true
	PriorityKeyPresent bool    // false preserves the existing priority assignment
	// BodyAppend, when non-empty, is appended (after a blank line) to the body as
	// read inside the update transaction, so concurrent appends do not overwrite
	// each other. The base is Body when BodyReplaces is set, else the stored body.
	BodyAppend   string
	BodyReplaces bool
	// Keep* mark fields the caller omitted: the store takes their value from the
	// row read inside the update transaction, not from a caller-side snapshot, so
	// a concurrent edit to an omitted field is never overwritten.
	KeepTitle            bool
	KeepBody             bool
	KeepTags             bool
	KeepEstimationPoints bool
	KeepAssigneeUserID   bool
	// CreatedByUserID reassigns the creator attribution when
	// CreatedByUserIDPresent is set. Maintainer-only; the creator cannot be
	// cleared and the target user must exist.
	CreatedByUserID        *int64
	CreatedByUserIDPresent bool
	DueAt                  *time.Time // nil means clear when DueAtPresent is true
	DueAtPresent           bool       // false preserves the existing due date
	// CustomFields is a sparse patch keyed by field key; a nil value clears
	// that field. Keys not present are untouched.
	CustomFields CustomFieldValues
	Drawings     map[string]json.RawMessage
	NotesInk     NotesInkChange
}

// resolveDoneAtForColumnTransition returns the value to write for done_at.
// Set only when transitioning into done from non-done; never clear on reopen.
func resolveDoneAtForColumnTransition(previousDone, newDone bool, nowMs int64) *int64 {
	if newDone && !previousDone {
		return &nowMs
	}
	return nil
}

func containsString(slice []string, s string) bool {
	for _, v := range slice {
		if v == s {
			return true
		}
	}
	return false
}

func sameStringSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for _, value := range a {
		if !containsString(b, value) {
			return false
		}
	}
	return true
}

func sameInt64Ptr(a, b *int64) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func cloneInt64Ptr(v *int64) *int64 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func sameStringPtr(a, b *string) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func cloneStringPtr(v *string) *string {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func validateEstimationPoints(v *int64) error {
	if v == nil {
		return nil
	}
	switch *v {
	case 1, 2, 3, 5, 8, 13, 20, 40:
		return nil
	default:
		return fmt.Errorf("%w: estimation points must be one of 1,2,3,5,8,13,20,40", ErrValidation)
	}
}

func (s *Store) UpdateTodo(ctx context.Context, todoID int64, in UpdateTodoInput, mode Mode) (Todo, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return Todo{}, fmt.Errorf("begin update todo: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE projects
		SET updated_at = updated_at
		WHERE id = (SELECT project_id FROM todos WHERE id = ?)
	`, todoID); err != nil {
		return Todo{}, fmt.Errorf("serialize todo project write: %w", err)
	}

	existing, err := getTodoTx(ctx, tx, todoID)
	if err != nil {
		return Todo{}, err
	}
	if in.KeepTitle {
		in.Title = existing.Title
	}
	if in.KeepBody {
		in.Body = existing.Body
	}
	if in.KeepTags {
		in.Tags = append([]string(nil), existing.Tags...)
	}
	if in.KeepEstimationPoints {
		in.EstimationPoints = cloneInt64Ptr(existing.EstimationPoints)
	}
	if in.KeepAssigneeUserID {
		in.AssigneeUserID = cloneInt64Ptr(existing.AssigneeUserID)
	}
	if in.BodyAppend != "" {
		base := existing.Body
		if in.BodyReplaces {
			base = in.Body
		}
		in.Body = base
		if base != "" {
			in.Body += "\n\n"
		}
		in.Body += in.BodyAppend
	}
	originalTags := append([]string(nil), existing.Tags...)
	p, err := s.getProjectForWriteTx(ctx, tx, existing.ProjectID, mode)
	if err != nil {
		return Todo{}, err
	}

	isAnonymousBoard := isAnonymousTemporaryBoard(p)
	if isAnonymousBoard && in.AssigneeUserID != nil {
		return Todo{}, fmt.Errorf("%w: assignment is not allowed in anonymous mode", ErrValidation)
	}

	userID, ok := UserIDFromContext(ctx)
	var actorRole ProjectRole
	if ok {
		role, err := s.getProjectRoleTx(ctx, tx, existing.ProjectID, userID)
		if err != nil {
			return Todo{}, err
		}
		actorRole = role
	}
	if in.CreatedByUserIDPresent && (!ok || userID == 0 || actorRole != RoleMaintainer) {
		return Todo{}, ErrUnauthorized
	}

	// Durable projects only: contributor/view edit scope. Temporary boards (any expires_at) use link collaboration
	// for updates, same model as create — skip role-based edit scope.
	editScope := TodoEditFull
	scopeEnforced := false
	if p.ExpiresAt == nil {
		enabled, err := authEnabledTx(ctx, tx)
		if err != nil {
			return Todo{}, err
		}
		if enabled {
			scopeEnforced = true
			editScope = GetTodoEditScope(actorRole, userID, &existing)
			if editScope == TodoEditNone {
				return Todo{}, ErrUnauthorized
			}
		}
	}

	// Archival is checked only after the caller has cleared the write boundary, so
	// the conflict reason cannot be used to probe archive state without write access.
	// MoveTodo orders these the same way.
	if existing.ArchivedAt != nil {
		return Todo{}, todoArchivedError()
	}

	if scopeEnforced {
		switch editScope {
		case TodoEditBodyOnly:
			if len(in.CustomFields) > 0 || in.CreatedByUserIDPresent {
				return Todo{}, ErrUnauthorized
			}
			if utf8.RuneCountInString(in.Body) > 20000 {
				return Todo{}, fmt.Errorf("%w: body too large", ErrValidation)
			}
			bodyChanged := existing.Body != in.Body
			nowMs := time.Now().UTC().UnixMilli()
			if _, err := tx.ExecContext(ctx, `UPDATE todos SET body = ?, updated_at = ? WHERE id = ?`,
				in.Body, nowMs, todoID); err != nil {
				return Todo{}, fmt.Errorf("update todo body: %w", err)
			}
			if err := syncTodoAssetsTx(ctx, tx, existing.ProjectID, todoID, in.Body, nowMs); err != nil {
				return Todo{}, err
			}
			if err := s.syncTodoDrawingsTx(ctx, tx, existing.ProjectID, todoID, in.Body, in.Drawings, nowMs); err != nil {
				return Todo{}, err
			}
			if err := s.syncTodoNotesInkTx(ctx, tx, existing.ProjectID, todoID, in.Body, in.NotesInk, nowMs); err != nil {
				return Todo{}, err
			}
			if err := touchProject(ctx, tx, existing.ProjectID, nowMs); err != nil {
				return Todo{}, err
			}
			var lifecycleIdentity todoLifecycleIdentitySnapshot
			if bodyChanged && !isAnonymousBoard {
				lifecycleIdentity = captureTodoLifecycleIdentityTx(ctx, tx, existing.AssigneeUserID)
			}
			if err := tx.Commit(); err != nil {
				return Todo{}, fmt.Errorf("commit update todo: %w", err)
			}
			existing.MaterialChanged = bodyChanged
			existing.OtherMaterialChanged = bodyChanged
			existing.PublicProjectionChanged = bodyChanged
			existing.Body = in.Body
			existing.UpdatedAt = time.UnixMilli(nowMs).UTC()
			if err := s.UpdateBoardActivity(ctx, existing.ProjectID); err != nil {
				_ = err
			}
			if bodyChanged && !isAnonymousBoard {
				event := TodoLifecycleEvent{Type: TodoEventUpdated, ProjectSlug: p.Slug, Todo: existing, ChangedFields: []string{"body"}}
				lifecycleIdentity.apply(&event)
				s.publishTodoLifecycle(ctx, event)
			}
			return existing, nil
		case TodoEditFull:
			// fall through to full update path
		}
	}

	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || utf8.RuneCountInString(in.Title) > 200 {
		return Todo{}, fmt.Errorf("%w: invalid title", ErrValidation)
	}
	if utf8.RuneCountInString(in.Body) > 20000 {
		return Todo{}, fmt.Errorf("%w: body too large", ErrValidation)
	}
	if err := validateEstimationPoints(in.EstimationPoints); err != nil {
		return Todo{}, err
	}
	tags, err := normalizeTags(in.Tags)
	if err != nil {
		return Todo{}, err
	}

	assignmentChanged := !sameInt64Ptr(existing.AssigneeUserID, in.AssigneeUserID)
	if !isAnonymousBoard && assignmentChanged && !ok {
		return Todo{}, ErrUnauthorized
	}
	if assignmentChanged && (!ok || userID == 0) {
		return Todo{}, ErrUnauthorized
	}

	if !isAnonymousBoard && in.AssigneeUserID != nil {
		if actorRole == "" {
			return Todo{}, ErrUnauthorized
		}

		var assigneeExists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)`, *in.AssigneeUserID).Scan(&assigneeExists); err != nil {
			return Todo{}, fmt.Errorf("check assignee exists: %w", err)
		}
		if !assigneeExists {
			return Todo{}, fmt.Errorf("%w: assignee does not exist", ErrValidation)
		}

		var isMember bool
		if err := tx.QueryRowContext(ctx, `
			SELECT EXISTS(
				SELECT 1
				FROM project_members
				WHERE project_id = ? AND user_id = ?
			)
		`, existing.ProjectID, *in.AssigneeUserID).Scan(&isMember); err != nil {
			return Todo{}, fmt.Errorf("check assignee membership: %w", err)
		}
		if !isMember {
			return Todo{}, fmt.Errorf("%w: assignee is not a project member", ErrValidation)
		}

		if *in.AssigneeUserID == userID {
			if actorRole != RoleMaintainer {
				return Todo{}, ErrUnauthorized
			}
		} else {
			if actorRole != RoleMaintainer {
				return Todo{}, ErrUnauthorized
			}
		}
	}

	creatorChanged := false
	if in.CreatedByUserIDPresent {
		if in.CreatedByUserID == nil || *in.CreatedByUserID <= 0 {
			return Todo{}, fmt.Errorf("%w: createdByUserId cannot be cleared", ErrValidation)
		}
		if isAnonymousBoard {
			return Todo{}, fmt.Errorf("%w: creator cannot be changed in anonymous mode", ErrValidation)
		}
		creatorChanged = !sameInt64Ptr(existing.CreatedByUserID, in.CreatedByUserID)
		if creatorChanged {
			var creatorExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)`, *in.CreatedByUserID).Scan(&creatorExists); err != nil {
				return Todo{}, fmt.Errorf("check creator exists: %w", err)
			}
			if !creatorExists {
				return Todo{}, fmt.Errorf("%w: creator does not exist", ErrValidation)
			}
		}
	}

	sprintAssignmentChanged := in.SprintID != nil && !sameInt64Ptr(existing.SprintID, in.SprintID)
	if in.ClearSprint || in.SprintID != nil {
		if !actorRole.HasMinimumRole(RoleMaintainer) {
			return Todo{}, ErrUnauthorized
		}
		if in.SprintID != nil {
			if sprintAssignmentChanged {
				if err := lockProjectSprintsEnabledTx(ctx, tx, existing.ProjectID); err != nil {
					return Todo{}, err
				}
			}
			var sprintProjectID int64
			if err := tx.QueryRowContext(ctx, `SELECT project_id FROM sprints WHERE id = ?`, *in.SprintID).Scan(&sprintProjectID); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return Todo{}, fmt.Errorf("%w: sprint not found", ErrValidation)
				}
				return Todo{}, fmt.Errorf("validate sprint: %w", err)
			}
			if sprintProjectID != existing.ProjectID {
				return Todo{}, fmt.Errorf("%w: sprint does not belong to project", ErrValidation)
			}
		}
	}

	effectivePriorityKey := cloneStringPtr(existing.PriorityKey)
	if in.PriorityKeyPresent {
		effectivePriorityKey = cloneStringPtr(in.PriorityKey)
	}
	if effectivePriorityKey != nil {
		if _, err := validateProjectPriorityKeyTx(ctx, tx, existing.ProjectID, *effectivePriorityKey); err != nil {
			return Todo{}, err
		}
	}
	effectiveDueAt := cloneTimePtr(existing.DueAt)
	if in.DueAtPresent {
		if err := validateDueAt(in.DueAt); err != nil {
			return Todo{}, err
		}
		effectiveDueAt = cloneTimePtr(in.DueAt)
	}
	dueAtChanged := !sameTimePtr(existing.DueAt, effectiveDueAt)
	var customFieldPatch map[string]resolvedCustomField
	if len(in.CustomFields) > 0 {
		customFieldPatch, err = resolveCustomFieldPatchTx(ctx, tx, existing.ProjectID, in.CustomFields)
		if err != nil {
			return Todo{}, err
		}
	}
	var effectiveSprint *int64
	if in.ClearSprint {
		effectiveSprint = nil
	} else if in.SprintID != nil {
		effectiveSprint = in.SprintID
	} else {
		effectiveSprint = existing.SprintID
	}
	// publicFieldsChanged covers only fields in the public board projection;
	// assignment and due date are private and never mark the public projection changed.
	publicFieldsChanged := existing.Title != in.Title ||
		existing.Body != in.Body ||
		!sameInt64Ptr(existing.EstimationPoints, in.EstimationPoints) ||
		!sameInt64Ptr(existing.SprintID, effectiveSprint) ||
		!sameStringPtr(existing.PriorityKey, effectivePriorityKey) ||
		!sameStringSet(existing.Tags, tags)
	otherMaterialChanged := publicFieldsChanged || assignmentChanged || dueAtChanged
	materialChanged := otherMaterialChanged || creatorChanged

	var userIDPtr *int64
	if !ok && len(tags) > 0 {
		if isAnonymousBoard || isTemporaryProject(p) {
			// Board-scoped tags without user: unowned anonymous temps or any temp with anonymous ctx (link holder)
			userIDPtr = nil
		} else {
			// Require userID for authenticated boards
			enabled, err := authEnabledTx(ctx, tx)
			if err != nil {
				return Todo{}, err
			}
			if enabled {
				return Todo{}, fmt.Errorf("%w: userID required for tag operations", ErrUnauthorized)
			}
			// Pre-bootstrap (no users): tags are unsupported.
			tags = nil
			userIDPtr = nil
		}
	} else if ok {
		userIDPtr = &userID
	}

	var assigneeValue any
	if in.AssigneeUserID != nil {
		assigneeValue = *in.AssigneeUserID
	} else {
		assigneeValue = nil
	}
	updateSprint := in.ClearSprint || in.SprintID != nil
	var sprintIDValue any
	if in.ClearSprint {
		sprintIDValue = nil
	} else if in.SprintID != nil {
		sprintIDValue = *in.SprintID
	}
	var estimationPoints any
	if in.EstimationPoints != nil {
		estimationPoints = *in.EstimationPoints
	}
	var priorityKeyValue any
	if effectivePriorityKey != nil {
		priorityKeyValue = *effectivePriorityKey
	}

	nowMs := time.Now().UTC().UnixMilli()
	if updateSprint {
		if _, err := tx.ExecContext(ctx, `
			UPDATE todos
			SET title = ?, body = ?, assignee_user_id = ?, estimation_points = ?, sprint_id = ?, priority_key = ?, updated_at = ?
			WHERE id = ?
		`, in.Title, in.Body, assigneeValue, estimationPoints, sprintIDValue, priorityKeyValue, nowMs, todoID); err != nil {
			return Todo{}, fmt.Errorf("update todo: %w", err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE todos
			SET title = ?, body = ?, assignee_user_id = ?, estimation_points = ?, priority_key = ?, updated_at = ?
			WHERE id = ?
		`, in.Title, in.Body, assigneeValue, estimationPoints, priorityKeyValue, nowMs, todoID); err != nil {
			return Todo{}, fmt.Errorf("update todo: %w", err)
		}
	}
	if creatorChanged {
		if _, err := tx.ExecContext(ctx, `UPDATE todos SET created_by_user_id = ? WHERE id = ?`, *in.CreatedByUserID, todoID); err != nil {
			return Todo{}, fmt.Errorf("update todo creator: %w", err)
		}
		actorID, hasActor := UserIDFromContext(ctx)
		var actorUserID *int64
		if hasActor {
			actorUserID = &actorID
		}
		if err := insertAuditEventTx(ctx, tx, existing.ProjectID, actorUserID, "todo_creator_changed", "todo", &todoID, map[string]any{
			"before": existing.CreatedByUserID,
			"after":  *in.CreatedByUserID,
		}); err != nil {
			return Todo{}, fmt.Errorf("audit todo_creator_changed: %w", err)
		}
	}
	if err := syncTodoAssetsTx(ctx, tx, existing.ProjectID, todoID, in.Body, nowMs); err != nil {
		return Todo{}, err
	}
	if err := s.syncTodoDrawingsTx(ctx, tx, existing.ProjectID, todoID, in.Body, in.Drawings, nowMs); err != nil {
		return Todo{}, err
	}
	if err := s.syncTodoNotesInkTx(ctx, tx, existing.ProjectID, todoID, in.Body, in.NotesInk, nowMs); err != nil {
		return Todo{}, err
	}

	if dueAtChanged {
		// A new deadline is a new reminder cycle: clear the sent marker.
		if _, err := tx.ExecContext(ctx, `UPDATE todos SET due_at = ?, due_reminded_at = NULL WHERE id = ?`, dueAtArg(effectiveDueAt), todoID); err != nil {
			return Todo{}, fmt.Errorf("update todo due date: %w", err)
		}
	} else if assignmentChanged && in.AssigneeUserID != nil && existing.DueAt != nil && existing.DueRemindedAt != nil {
		// The reminder went to the previous assignee, or nobody. The new assignee has
		// not been told, so re-arm it (a due date already past is marked silently by
		// the next claim, so this never produces an overdue notice).
		if _, err := tx.ExecContext(ctx, `UPDATE todos SET due_reminded_at = NULL WHERE id = ?`, todoID); err != nil {
			return Todo{}, fmt.Errorf("re-arm due reminder: %w", err)
		}
		existing.DueRemindedAt = nil
	}

	if assignmentChanged {
		var fromAssignee any
		if existing.AssigneeUserID != nil {
			fromAssignee = *existing.AssigneeUserID
		} else {
			fromAssignee = nil
		}
		var toAssignee any
		if in.AssigneeUserID != nil {
			toAssignee = *in.AssigneeUserID
		} else {
			toAssignee = nil
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO todo_assignee_events(
				project_id,
				todo_id,
				actor_user_id,
				from_assignee_user_id,
				to_assignee_user_id,
				reason,
				created_at
			)
			VALUES (?, ?, ?, ?, ?, NULL, ?)
		`, existing.ProjectID, todoID, userID, fromAssignee, toAssignee, nowMs); err != nil {
			return Todo{}, fmt.Errorf("insert todo assignee event: %w", err)
		}
	}

	useBoardScopedTags := isAnonymousBoard || (isTemporaryProject(p) && userIDPtr == nil)
	if userIDPtr != nil || useBoardScopedTags {
		if err := setTodoTags(ctx, tx, existing.ProjectID, todoID, userIDPtr, useBoardScopedTags, tags); err != nil {
			return Todo{}, err
		}
		existing.Tags = tags
	}

	var customFieldsChanged []string
	if len(customFieldPatch) > 0 {
		changed, next, err := applyCustomFieldPatchTx(ctx, tx, todoID, existing.CustomFields, customFieldPatch)
		if err != nil {
			return Todo{}, err
		}
		customFieldsChanged = changed
		existing.CustomFields = next
	}

	if err := touchProject(ctx, tx, existing.ProjectID, nowMs); err != nil {
		return Todo{}, err
	}

	// Audit todo_updated: diff title, body, sprint, estimation, tags; emit only if changed
	var changedFields []string
	if existing.Title != in.Title {
		changedFields = append(changedFields, "title")
	}
	if existing.Body != in.Body {
		changedFields = append(changedFields, "body")
	}
	if !sameInt64Ptr(existing.SprintID, effectiveSprint) {
		changedFields = append(changedFields, "sprint")
	}
	if !sameInt64Ptr(existing.EstimationPoints, in.EstimationPoints) {
		changedFields = append(changedFields, "estimation")
	}
	if !sameStringPtr(existing.PriorityKey, effectivePriorityKey) {
		changedFields = append(changedFields, "priority")
	}
	if dueAtChanged {
		changedFields = append(changedFields, "due")
	}
	if len(customFieldsChanged) > 0 {
		changedFields = append(changedFields, "custom_fields")
	}
	existingTags := make(map[string]struct{}, len(originalTags))
	for _, t := range originalTags {
		existingTags[t] = struct{}{}
	}
	inTags := make(map[string]struct{}, len(tags))
	for _, t := range tags {
		inTags[t] = struct{}{}
	}
	var tagsAdded, tagsRemoved []string
	for _, t := range tags {
		if _, ok := existingTags[t]; !ok {
			tagsAdded = append(tagsAdded, t)
		}
	}
	for _, t := range originalTags {
		if _, ok := inTags[t]; !ok {
			tagsRemoved = append(tagsRemoved, t)
		}
	}
	if len(tagsAdded) > 0 || len(tagsRemoved) > 0 {
		changedFields = append(changedFields, "tags")
	}
	if creatorChanged {
		changedFields = append(changedFields, "creator")
	}
	if len(changedFields) > 0 {
		meta := map[string]any{"changed_fields": changedFields}
		for _, f := range changedFields {
			switch f {
			case "body":
				meta["before_len"] = len(existing.Body)
				meta["after_len"] = len(in.Body)
			case "title":
				meta["before_len"] = len(existing.Title)
				meta["after_len"] = len(in.Title)
			case "custom_fields":
				meta["custom_fields_changed"] = customFieldsChanged
			case "tags":
				meta["tags_added"] = tagsAdded
				meta["tags_removed"] = tagsRemoved
			}
		}
		if containsString(changedFields, "sprint") || containsString(changedFields, "estimation") || containsString(changedFields, "priority") || containsString(changedFields, "due") {
			before := make(map[string]any)
			after := make(map[string]any)
			if containsString(changedFields, "due") {
				before["due_at"] = dueAtArg(existing.DueAt)
				after["due_at"] = dueAtArg(effectiveDueAt)
			}
			if containsString(changedFields, "sprint") {
				before["sprint_id"] = existing.SprintID
				after["sprint_id"] = effectiveSprint
			}
			if containsString(changedFields, "estimation") {
				before["estimation_points"] = existing.EstimationPoints
				after["estimation_points"] = in.EstimationPoints
			}
			if containsString(changedFields, "priority") {
				before["priority_key"] = existing.PriorityKey
				after["priority_key"] = effectivePriorityKey
			}
			meta["before"] = before
			meta["after"] = after
		}
		actorID, hasActor := UserIDFromContext(ctx)
		var actorUserID *int64
		if hasActor {
			actorUserID = &actorID
		}
		if err := insertAuditEventTx(ctx, tx, existing.ProjectID, actorUserID, "todo_updated", "todo", &todoID, meta); err != nil {
			return Todo{}, fmt.Errorf("audit todo_updated: %w", err)
		}
	}
	var lifecycleIdentity todoLifecycleIdentitySnapshot
	if len(changedFields) > 0 && !isAnonymousBoard {
		lifecycleIdentity = captureTodoLifecycleIdentityTx(ctx, tx, in.AssigneeUserID)
	}

	if err := tx.Commit(); err != nil {
		return Todo{}, fmt.Errorf("commit update todo: %w", err)
	}

	// Track activity: todo update resets expiration
	if err := s.UpdateBoardActivity(ctx, existing.ProjectID); err != nil {
		_ = err // Log but don't fail
	}

	oldAssignee := existing.AssigneeUserID
	existing.Title = in.Title
	existing.Body = in.Body
	existing.AssigneeUserID = cloneInt64Ptr(in.AssigneeUserID)
	if creatorChanged {
		existing.CreatedByUserID = cloneInt64Ptr(in.CreatedByUserID)
	}
	existing.EstimationPoints = cloneInt64Ptr(in.EstimationPoints)
	existing.PriorityKey = cloneStringPtr(effectivePriorityKey)
	if dueAtChanged {
		existing.DueAt = effectiveDueAt
		existing.DueRemindedAt = nil
	}
	if updateSprint {
		if in.ClearSprint {
			existing.SprintID = nil
		} else {
			existing.SprintID = cloneInt64Ptr(in.SprintID)
		}
	}
	existing.UpdatedAt = time.UnixMilli(nowMs).UTC()
	existing.AssignmentChanged = assignmentChanged
	existing.MaterialChanged = materialChanged
	existing.CreatorChanged = creatorChanged
	existing.OtherMaterialChanged = otherMaterialChanged
	existing.PublicProjectionChanged = publicFieldsChanged

	if s.todoAssignedPublisher != nil && assignmentChanged && !isAnonymousBoard {
		actorID, _ := UserIDFromContext(ctx)
		// Use committed title (existing.Title), not in.Title — partial PATCH may omit title.
		s.todoAssignedPublisher(ctx, existing.ProjectID, todoID, existing.LocalID, existing.Title, p.Slug, "todo_updated", oldAssignee, in.AssigneeUserID, actorID, TodoAssignedMutationFacts{
			CreatedByUserID:         cloneInt64Ptr(existing.CreatedByUserID),
			DurableProject:          p.ExpiresAt == nil,
			PublicProjectionChanged: publicFieldsChanged,
		})
	}
	if len(changedFields) > 0 && !isAnonymousBoard {
		event := TodoLifecycleEvent{Type: TodoEventUpdated, ProjectSlug: p.Slug, Todo: existing, ChangedFields: changedFields}
		lifecycleIdentity.apply(&event)
		s.publishTodoLifecycle(ctx, event)
	}

	return existing, nil
}

func (s *Store) DeleteTodo(ctx context.Context, todoID int64, mode Mode) error {
	// Resolve the project first so the project Wall lock is held across the
	// whole delete. Edge creation validates placements under the same lock,
	// so no stale story edge can be written while a placement disappears.
	// The Todo itself is re-read inside the transaction below.
	projectID, err := s.GetProjectIDForTodo(ctx, todoID)
	if err != nil {
		return err
	}
	mu := lockWall(projectID)
	defer mu.Unlock()

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin delete todo: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	existing, err := getTodoTx(ctx, tx, todoID)
	if err != nil {
		return err
	}
	p, err := s.getProjectForWriteTx(ctx, tx, existing.ProjectID, mode)
	if err != nil {
		return err
	}

	// Durable projects only: require role to delete. Temporary boards allow link holders without login.
	if p.ExpiresAt == nil {
		enabled, err := authEnabledTx(ctx, tx)
		if err != nil {
			return err
		}
		if enabled {
			userID, ok := UserIDFromContext(ctx)
			if !ok {
				return ErrUnauthorized
			}
			role, err := s.getProjectRoleTx(ctx, tx, existing.ProjectID, userID)
			if err != nil {
				return err
			}
			if !CanDeleteTodo(role) {
				return ErrUnauthorized
			}
		}
	}

	// Manual cleanup: from_local_id/to_local_id are not FK-constrained to todos.local_id.
	if _, err := tx.ExecContext(ctx, `
DELETE FROM todo_links
WHERE project_id = ? AND (from_local_id = ? OR to_local_id = ?)`,
		existing.ProjectID, existing.LocalID, existing.LocalID,
	); err != nil {
		return fmt.Errorf("delete todo links: %w", err)
	}

	var actorUserID *int64
	if userID, ok := UserIDFromContext(ctx); ok {
		actorUserID = &userID
	}
	meta := map[string]any{"local_id": existing.LocalID, "column_key": existing.ColumnKey}
	if err := insertAuditEventTx(ctx, tx, existing.ProjectID, actorUserID, "todo_deleted", "todo", &todoID, meta); err != nil {
		return fmt.Errorf("audit todo_deleted: %w", err)
	}

	var placementCount int64
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM wall_story_placements WHERE project_id = ? AND todo_id = ?`, existing.ProjectID, todoID).Scan(&placementCount); err != nil {
		return fmt.Errorf("count wall story placements: %w", err)
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM todos WHERE id=?`, todoID)
	if err != nil {
		return fmt.Errorf("delete todo: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("rows affected delete todo: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}

	// The placement row FK-cascades with the Todo above. Remove incident
	// story edges in the same transaction and bump the Wall version exactly
	// once when the Wall lost a placement or an edge; a Todo with no Wall
	// references leaves Wall state unmaterialized.
	wallChanged, err := removeWallStoryEdgesTx(ctx, tx, existing.ProjectID, FormatWallStoryEndpoint(existing.LocalID))
	if err != nil {
		return err
	}
	if wallChanged || placementCount > 0 {
		if err := bumpWallVersionTx(ctx, tx, existing.ProjectID); err != nil {
			return err
		}
	}

	nowMs := time.Now().UTC().UnixMilli()
	if err := touchProject(ctx, tx, existing.ProjectID, nowMs); err != nil {
		return err
	}
	var lifecycleIdentity todoLifecycleIdentitySnapshot
	if !isAnonymousTemporaryBoard(p) {
		lifecycleIdentity = captureTodoLifecycleIdentityTx(ctx, tx, existing.AssigneeUserID)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit delete todo: %w", err)
	}

	// Track activity: todo deletion resets expiration
	if err := s.UpdateBoardActivity(ctx, existing.ProjectID); err != nil {
		_ = err // Log but don't fail
	}

	if !isAnonymousTemporaryBoard(p) {
		event := TodoLifecycleEvent{Type: TodoEventDeleted, ProjectSlug: p.Slug, Todo: existing}
		lifecycleIdentity.apply(&event)
		s.publishTodoLifecycle(ctx, event)
	}
	return nil
}

func (s *Store) MoveTodo(ctx context.Context, todoID int64, toColumnKey string, afterID, beforeID *int64, mode Mode) (Todo, error) {
	if afterID != nil && *afterID == todoID {
		return Todo{}, fmt.Errorf("%w: afterId cannot equal todoId", ErrValidation)
	}
	if beforeID != nil && *beforeID == todoID {
		return Todo{}, fmt.Errorf("%w: beforeId cannot equal todoId", ErrValidation)
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return Todo{}, fmt.Errorf("begin move todo: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	existing, err := getTodoTx(ctx, tx, todoID)
	if err != nil {
		return Todo{}, err
	}

	p, err := getProjectTx(ctx, tx, existing.ProjectID, s)
	if err != nil {
		return Todo{}, err
	}
	// Durable projects only: require role to move. Temporary boards allow link holders without login.
	if p.ExpiresAt == nil {
		enabled, err := authEnabledTx(ctx, tx)
		if err != nil {
			return Todo{}, err
		}
		if enabled {
			userID, ok := UserIDFromContext(ctx)
			if !ok {
				return Todo{}, ErrUnauthorized
			}
			role, err := s.getProjectRoleTx(ctx, tx, existing.ProjectID, userID)
			if err != nil {
				return Todo{}, err
			}
			if !CanMoveTodo(role) {
				return Todo{}, ErrUnauthorized
			}
		}
	}
	if existing.ArchivedAt != nil {
		return Todo{}, todoArchivedError()
	}

	targetCol, err := validateProjectColumnKeyTx(ctx, tx, existing.ProjectID, toColumnKey)
	if err != nil {
		return Todo{}, err
	}
	currentCol, err := validateProjectColumnKeyTx(ctx, tx, existing.ProjectID, existing.ColumnKey)
	if err != nil {
		return Todo{}, err
	}
	newRank, err := computeNewRank(ctx, tx, existing.ProjectID, toColumnKey, &todoID, afterID, beforeID)
	if err != nil {
		return Todo{}, err
	}

	nowMs := time.Now().UTC().UnixMilli()
	doneAtMs := resolveDoneAtForColumnTransition(currentCol.IsDone, targetCol.IsDone, nowMs)
	if doneAtMs != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE todos SET column_key=?, rank=?, updated_at=?, done_at=? WHERE id=?`, toColumnKey, newRank, nowMs, *doneAtMs, todoID); err != nil {
			return Todo{}, fmt.Errorf("update moved todo: %w", err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `UPDATE todos SET column_key=?, rank=?, updated_at=? WHERE id=?`, toColumnKey, newRank, nowMs, todoID); err != nil {
			return Todo{}, fmt.Errorf("update moved todo: %w", err)
		}
	}

	if err := touchProject(ctx, tx, existing.ProjectID, nowMs); err != nil {
		return Todo{}, err
	}

	var actorUserID *int64
	if userID, ok := UserIDFromContext(ctx); ok {
		actorUserID = &userID
	}
	meta := map[string]any{"from_column": existing.ColumnKey, "to_column": toColumnKey, "local_id": existing.LocalID}
	if err := insertAuditEventTx(ctx, tx, existing.ProjectID, actorUserID, "todo_moved", "todo", &todoID, meta); err != nil {
		return Todo{}, fmt.Errorf("audit todo_moved: %w", err)
	}
	var lifecycleIdentity todoLifecycleIdentitySnapshot
	if currentCol.Key != toColumnKey && !isAnonymousTemporaryBoard(p) {
		lifecycleIdentity = captureTodoLifecycleIdentityTx(ctx, tx, existing.AssigneeUserID)
	}

	if err := tx.Commit(); err != nil {
		return Todo{}, fmt.Errorf("commit move todo: %w", err)
	}

	// Track activity: todo move resets expiration
	if err := s.UpdateBoardActivity(ctx, existing.ProjectID); err != nil {
		_ = err // Log but don't fail
	}

	materialChanged := existing.ColumnKey != toColumnKey || existing.Rank != newRank
	existing.ColumnKey = toColumnKey
	existing.Rank = newRank
	existing.UpdatedAt = time.UnixMilli(nowMs).UTC()
	existing.MaterialChanged = materialChanged
	existing.OtherMaterialChanged = materialChanged
	existing.MoveFromColumnName = currentCol.Name
	existing.MoveToColumnName = targetCol.Name
	if doneAtMs != nil {
		t := time.UnixMilli(*doneAtMs).UTC()
		existing.DoneAt = &t
	}

	// todo.moved means the todo changed column; a reorder within the same column is not delivered.
	if currentCol.Key != toColumnKey && !isAnonymousTemporaryBoard(p) {
		event := TodoLifecycleEvent{
			Type: TodoEventMoved, ProjectSlug: p.Slug, Todo: existing,
			FromColumnKey: currentCol.Key, ToColumnKey: toColumnKey,
			FromColumnName: currentCol.Name, ToColumnName: targetCol.Name,
		}
		lifecycleIdentity.apply(&event)
		s.publishTodoLifecycle(ctx, event)
	}

	return existing, nil
}

func getTodoTx(ctx context.Context, tx *sql.Tx, todoID int64) (Todo, error) {
	row := tx.QueryRowContext(ctx, `SELECT id, project_id, local_id, title, body, column_key, rank, estimation_points, assignee_user_id, created_by_user_id, sprint_id, priority_key, created_at, updated_at, done_at, archived_at, due_at, due_reminded_at FROM todos WHERE id=?`, todoID)
	var t Todo
	var columnKey string
	var createdAtMs, updatedAtMs int64
	var localID sql.NullInt64
	var estimationPoints sql.NullInt64
	var assigneeUserID sql.NullInt64
	var createdByUserID sql.NullInt64
	var sprintID sql.NullInt64
	var priorityKey sql.NullString
	var doneAtMs sql.NullInt64
	var archivedAtMs sql.NullInt64
	var dueAtMs, dueRemindedAtMs sql.NullInt64
	if err := row.Scan(&t.ID, &t.ProjectID, &localID, &t.Title, &t.Body, &columnKey, &t.Rank, &estimationPoints, &assigneeUserID, &createdByUserID, &sprintID, &priorityKey, &createdAtMs, &updatedAtMs, &doneAtMs, &archivedAtMs, &dueAtMs, &dueRemindedAtMs); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Todo{}, ErrNotFound
		}
		return Todo{}, fmt.Errorf("get todo: %w", err)
	}
	if !localID.Valid {
		return Todo{}, fmt.Errorf("%w: todos.local_id is NULL (migration incomplete)", ErrConflict)
	}
	t.LocalID = localID.Int64
	t.ColumnKey = columnKey
	if estimationPoints.Valid {
		v := estimationPoints.Int64
		t.EstimationPoints = &v
	}
	if assigneeUserID.Valid {
		v := assigneeUserID.Int64
		t.AssigneeUserID = &v
	} else {
		t.AssigneeUserID = nil
	}
	if createdByUserID.Valid {
		v := createdByUserID.Int64
		t.CreatedByUserID = &v
	} else {
		t.CreatedByUserID = nil
	}
	if sprintID.Valid {
		v := sprintID.Int64
		t.SprintID = &v
	} else {
		t.SprintID = nil
	}
	if priorityKey.Valid {
		v := priorityKey.String
		t.PriorityKey = &v
	} else {
		t.PriorityKey = nil
	}
	t.CreatedAt = time.UnixMilli(createdAtMs).UTC()
	t.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
	if doneAtMs.Valid {
		dt := time.UnixMilli(doneAtMs.Int64).UTC()
		t.DoneAt = &dt
	}
	if archivedAtMs.Valid {
		at := time.UnixMilli(archivedAtMs.Int64).UTC()
		t.ArchivedAt = &at
	}
	if dueAtMs.Valid {
		at := time.UnixMilli(dueAtMs.Int64).UTC()
		t.DueAt = &at
	}
	if dueRemindedAtMs.Valid {
		at := time.UnixMilli(dueRemindedAtMs.Int64).UTC()
		t.DueRemindedAt = &at
	}

	tags, err := listTodoTagsTx(ctx, tx, t.ID)
	if err != nil {
		return Todo{}, err
	}
	t.Tags = tags

	customFields, err := loadTodoCustomFieldsQ(ctx, tx, t.ID)
	if err != nil {
		return Todo{}, err
	}
	t.CustomFields = customFields

	return t, nil
}

func getTodoIDByLocalIDTx(ctx context.Context, tx *sql.Tx, projectID, localID int64) (int64, error) {
	var id int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM todos WHERE project_id = ? AND local_id = ?`, projectID, localID).Scan(&id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		return 0, fmt.Errorf("get todo id by local_id: %w", err)
	}
	return id, nil
}

func (s *Store) GetProjectIDForTodo(ctx context.Context, todoID int64) (int64, error) {
	var projectID int64
	if err := s.db.QueryRowContext(ctx, `SELECT project_id FROM todos WHERE id = ?`, todoID).Scan(&projectID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		return 0, fmt.Errorf("get project id for todo: %w", err)
	}
	return projectID, nil
}

func (s *Store) GetTodoCreatorNotificationFacts(
	ctx context.Context,
	projectID, todoID, recipientUserID int64,
) (TodoCreatorNotificationFacts, bool, error) {
	var facts TodoCreatorNotificationFacts
	var role sql.NullString
	var creatorID sql.NullInt64
	err := s.db.QueryRowContext(ctx, `
		SELECT p.id, p.name, p.slug, p.expires_at IS NULL,
		       pm.role,
		       t.id, t.project_id, t.local_id, t.created_by_user_id
		FROM projects p
		JOIN todos t ON t.id = ? AND t.project_id = p.id
		LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
		WHERE p.id = ? AND p.import_batch_id IS NULL
	`, todoID, recipientUserID, projectID).Scan(
		&facts.ProjectID,
		&facts.ProjectName,
		&facts.ProjectSlug,
		&facts.DurableProject,
		&role,
		&facts.TodoID,
		&facts.TodoProjectID,
		&facts.TodoLocalID,
		&creatorID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return TodoCreatorNotificationFacts{}, false, nil
	}
	if err != nil {
		return TodoCreatorNotificationFacts{}, false, fmt.Errorf("get todo creator notification facts: %w", err)
	}
	if role.Valid {
		facts.RecipientRole = ProjectRole(role.String)
	}
	if creatorID.Valid {
		value := creatorID.Int64
		facts.CreatedByUserID = &value
	}
	return facts, true, nil
}

func (s *Store) GetTodoByLocalID(ctx context.Context, projectID, localID int64, mode Mode) (Todo, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return Todo{}, fmt.Errorf("begin get todo by local_id: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := s.getProjectForReadTx(ctx, tx, projectID, mode); err != nil {
		return Todo{}, err
	}

	id, err := getTodoIDByLocalIDTx(ctx, tx, projectID, localID)
	if err != nil {
		return Todo{}, err
	}
	t, err := getTodoTx(ctx, tx, id)
	if err != nil {
		return Todo{}, err
	}
	if err := tx.Commit(); err != nil {
		return Todo{}, fmt.Errorf("commit get todo by local_id: %w", err)
	}
	return t, nil
}

func (s *Store) UpdateTodoByLocalID(ctx context.Context, projectID, localID int64, in UpdateTodoInput, mode Mode) (Todo, error) {
	t, err := s.GetTodoByLocalID(ctx, projectID, localID, mode)
	if err != nil {
		return Todo{}, err
	}
	return s.UpdateTodo(ctx, t.ID, in, mode)
}

func (s *Store) DeleteTodoByLocalID(ctx context.Context, projectID, localID int64, mode Mode) error {
	t, err := s.GetTodoByLocalID(ctx, projectID, localID, mode)
	if err != nil {
		return err
	}
	return s.DeleteTodo(ctx, t.ID, mode)
}

func (s *Store) MoveTodoByLocalID(ctx context.Context, projectID, localID int64, toColumnKey string, afterLocalID, beforeLocalID *int64, mode Mode) (Todo, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return Todo{}, fmt.Errorf("begin move todo by local_id: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	todoID, err := getTodoIDByLocalIDTx(ctx, tx, projectID, localID)
	if err != nil {
		return Todo{}, err
	}
	var afterID, beforeID *int64
	if afterLocalID != nil {
		id, err := getTodoIDByLocalIDTx(ctx, tx, projectID, *afterLocalID)
		if err != nil {
			return Todo{}, err
		}
		afterID = &id
	}
	if beforeLocalID != nil {
		id, err := getTodoIDByLocalIDTx(ctx, tx, projectID, *beforeLocalID)
		if err != nil {
			return Todo{}, err
		}
		beforeID = &id
	}
	if err := tx.Commit(); err != nil {
		return Todo{}, fmt.Errorf("commit resolve ids: %w", err)
	}

	return s.MoveTodo(ctx, todoID, toColumnKey, afterID, beforeID, mode)
}
