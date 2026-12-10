package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// validMemberRoles maps normalized role strings to ProjectRole for PATCH membership.
// Maintainer, contributor, and viewer can be set via UpdateProjectMemberRole.
var validMemberRoles = map[string]ProjectRole{
	"maintainer":  RoleMaintainer,
	"contributor": RoleContributor,
	"viewer":      RoleViewer,
}

// ParseMemberRole normalizes s and returns the corresponding ProjectRole if valid.
// Returns (zero, false) for invalid roles (e.g. empty, unknown).
func ParseMemberRole(s string) (ProjectRole, bool) {
	role := strings.ToLower(strings.TrimSpace(s))
	pr, ok := validMemberRoles[role]
	return pr, ok
}

// Project membership and roles are separate from system roles.
//
// IMPORTANT: System roles (Owner, Admin, User) never grant project permissions.
// Project access is solely via project_members. A system Admin or Owner cannot
// access, modify, or delete a project without an explicit project_members entry.

// GetProjectRole returns the user's role for a project, or empty string if not a member
func (s *Store) GetProjectRole(ctx context.Context, projectID int64, userID int64) (ProjectRole, error) {
	var role string
	err := s.db.QueryRowContext(ctx, `
		SELECT role FROM project_members
		WHERE project_id = ? AND user_id = ?
	`, projectID, userID).Scan(&role)

	if err == sql.ErrNoRows {
		return "", nil // Not a member
	}
	if err != nil {
		return "", fmt.Errorf("get project role: %w", err)
	}
	return ProjectRole(role), nil
}

func (s *Store) getProjectRoleTx(ctx context.Context, tx *sql.Tx, projectID, userID int64) (ProjectRole, error) {
	var role string
	err := tx.QueryRowContext(ctx, `
		SELECT role FROM project_members
		WHERE project_id = ? AND user_id = ?
	`, projectID, userID).Scan(&role)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("get project role tx: %w", err)
	}
	return ProjectRole(role), nil
}

// EnsureMaintainerMembership ensures a project has a maintainer membership for the given user. It is
// an implicit grant with no requester to authorize it, so it does nothing for a service account.
func (s *Store) EnsureMaintainerMembership(ctx context.Context, projectID int64, userID int64) error {
	nowMs := time.Now().UTC().UnixMilli()
	_, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO project_members (project_id, user_id, role, created_at)
		SELECT ?, ?, ?, ?
		WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = ? AND (is_service <> 0 OR system_role = 'guest'))
	`, projectID, userID, RoleMaintainer, nowMs, userID)
	if err != nil {
		return fmt.Errorf("ensure maintainer membership: %w", err)
	}
	return nil
}

// countMaintainersTx returns the number of members with Maintainer+ (maintainer or owner).
// Used for the last-maintainer invariant: cannot remove if it would leave zero.
func countMaintainersTx(ctx context.Context, tx *sql.Tx, projectID int64) (int, error) {
	var count int
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM project_members 
		WHERE project_id = ? AND role IN (?, ?)
	`, projectID, RoleMaintainer, RoleOwner).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("count maintainers: %w", err)
	}
	return count, nil
}

// rejectSoleMaintainerDeletionTx refuses to delete an account that holds the last Maintainer role on
// a project that would survive. Deleting an account removes no project, so every durable project
// counts. Temporary boards are excluded because their authority is their creator or link, not a
// Maintainer row, and staged import rows because they are not projects yet. The error gives only a
// count: the system Owner who sees it has no access to the projects themselves.
func rejectSoleMaintainerDeletionTx(ctx context.Context, tx *sql.Tx, userID int64) error {
	var count int
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM project_members pm
		JOIN projects p ON p.id = pm.project_id
		WHERE pm.user_id = ?
		  AND pm.role IN (?, ?)
		  AND p.expires_at IS NULL
		  AND p.import_batch_id IS NULL
		  AND NOT EXISTS (
		    SELECT 1 FROM project_members other
		    WHERE other.project_id = pm.project_id
		      AND other.user_id <> pm.user_id
		      AND other.role IN (?, ?)
		  )
	`, userID, RoleMaintainer, RoleOwner, RoleMaintainer, RoleOwner).Scan(&count)
	if err != nil {
		return fmt.Errorf("check sole maintainer: %w", err)
	}
	if count > 0 {
		return reasoned(ErrConflict, ReasonSoleMaintainer, fmt.Sprintf("%s: account is the sole maintainer of %d project(s); another maintainer must be added or the project deleted first", ErrConflict, count))
	}
	return nil
}

// rejectOwnedProjectDeletionTx refuses to delete an account that still owns
// durable projects. projects.owner_user_id has no ON DELETE action, so without
// this check the DELETE would fail with a raw FOREIGN KEY constraint error.
// The error gives only a count, matching rejectSoleMaintainerDeletionTx: the
// system Owner performing the deletion has no access to the projects
// themselves and must not learn names, slugs, or IDs from the failure.
func rejectOwnedProjectDeletionTx(ctx context.Context, tx *sql.Tx, userID int64) error {
	var count int
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM projects p
		WHERE p.owner_user_id = ?
		  AND p.expires_at IS NULL
		  AND p.import_batch_id IS NULL
	`, userID).Scan(&count)
	if err != nil {
		return fmt.Errorf("check owned projects: %w", err)
	}
	if count > 0 {
		return reasoned(ErrConflict, ReasonOwnsProjects, fmt.Sprintf("%s: account owns %d project(s); transfer ownership or delete the project first", ErrConflict, count))
	}
	return nil
}

// ListProjectMembers returns all members of a project.
// Requires userID to have Viewer+; returns ErrNotFound when access denied.
func (s *Store) ListProjectMembers(ctx context.Context, projectID int64, userID int64) ([]ProjectMember, error) {
	if err := s.CheckProjectRole(ctx, projectID, userID, RoleViewer); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT pm.user_id, u.email, u.name, u.image, u.is_service <> 0, pm.role, pm.created_at
		FROM project_members pm
		JOIN users u ON pm.user_id = u.id
		WHERE pm.project_id = ?
		ORDER BY pm.created_at
	`, projectID)
	if err != nil {
		return nil, fmt.Errorf("list project members: %w", err)
	}
	defer rows.Close()

	var members []ProjectMember
	for rows.Next() {
		var m ProjectMember
		var roleStr string
		var image sql.NullString
		var createdAtMs int64
		if err := rows.Scan(&m.UserID, &m.Email, &m.Name, &image, &m.IsService, &roleStr, &createdAtMs); err != nil {
			return nil, fmt.Errorf("scan project member: %w", err)
		}
		if image.Valid {
			m.Image = &image.String
		}
		m.Role = ProjectRole(roleStr)
		m.CreatedAt = time.UnixMilli(createdAtMs).UTC()
		members = append(members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("rows error: %w", err)
	}
	return members, nil
}

// AddProjectMember adds a user to a project with the specified role.
// Authorization: Requester must have Maintainer+ in the project. No system-role override.
// Every check reads the mutation's own transaction: this is the route by which a service account
// receives project access, so a concurrently removed Maintainer must not be able to grant it.
func (s *Store) AddProjectMember(ctx context.Context, requesterID, projectID, targetUserID int64, role ProjectRole) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin add project member: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// Validate project exists
	var projectExists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE id = ? AND import_batch_id IS NULL)`, projectID).Scan(&projectExists); err != nil {
		return fmt.Errorf("check project exists: %w", err)
	}
	if !projectExists {
		return ErrNotFound
	}

	// Validate target user exists
	var targetExists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)`, targetUserID).Scan(&targetExists); err != nil {
		return fmt.Errorf("check target user exists: %w", err)
	}
	if !targetExists {
		return ErrNotFound
	}

	requesterProjectRole, err := s.getProjectRoleTx(ctx, tx, projectID, requesterID)
	if err != nil {
		return err
	}

	// Authorization: only project Maintainer+ may add members
	if !requesterProjectRole.HasMinimumRole(RoleMaintainer) {
		return ErrUnauthorized
	}

	// Check for duplicate membership
	existingRole, err := s.getProjectRoleTx(ctx, tx, projectID, targetUserID)
	if err != nil {
		return err
	}
	if existingRole != "" {
		return reasoned(ErrConflict, ReasonAlreadyMember, ErrConflict.Error()+": user is already a member")
	}

	if err := validateGuestMembership(ctx, tx, projectID, targetUserID, role); err != nil {
		return err
	}

	nowMs := time.Now().UTC().UnixMilli()
	_, err = tx.ExecContext(ctx, `
		INSERT INTO project_members (project_id, user_id, role, created_at)
		VALUES (?, ?, ?, ?)
	`, projectID, targetUserID, role, nowMs)
	if err != nil {
		return wrapIdentityWriteErr("add project member", err)
	}

	actorUserID := &requesterID
	meta := map[string]any{"user_id": targetUserID, "role": string(role), "operation_type": "manual"}
	targetID := targetUserID
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "member_added", "member", &targetID, meta); err != nil {
		return fmt.Errorf("audit member_added: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit add project member: %w", err)
	}
	return nil
}

// RemoveProjectMember removes a user from a project.
// Authorization: Requester must be project maintainer
// Validation: Cannot remove last maintainer
func (s *Store) RemoveProjectMember(ctx context.Context, requesterID, projectID, targetUserID int64) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin remove project member: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// Check requester has Maintainer+
	requesterRole, err := s.getProjectRoleTx(ctx, tx, projectID, requesterID)
	if err != nil {
		return err
	}
	if !requesterRole.HasMinimumRole(RoleMaintainer) {
		return ErrUnauthorized
	}

	// Get target user's role
	targetRole, err := s.getProjectRoleTx(ctx, tx, projectID, targetUserID)
	if err != nil {
		return err
	}
	if targetRole == "" {
		return ErrNotFound
	}

	// If removing Maintainer or Owner, ensure it's not the last one
	if targetRole.HasMinimumRole(RoleMaintainer) {
		count, err := countMaintainersTx(ctx, tx, projectID)
		if err != nil {
			return err
		}
		if count <= 1 {
			return fmt.Errorf("%w: cannot remove last maintainer", ErrValidation)
		}
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT id
		FROM todos
		WHERE project_id = ? AND assignee_user_id = ? AND archived_at IS NULL
	`, projectID, targetUserID)
	if err != nil {
		return fmt.Errorf("list assigned todos: %w", err)
	}
	defer rows.Close()

	var todoIDs []int64
	for rows.Next() {
		var todoID int64
		if err := rows.Scan(&todoID); err != nil {
			return fmt.Errorf("scan assigned todo: %w", err)
		}
		todoIDs = append(todoIDs, todoID)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("rows assigned todos: %w", err)
	}

	nowMs := time.Now().UTC().UnixMilli()
	for _, todoID := range todoIDs {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO todo_assignee_events(
				project_id,
				todo_id,
				actor_user_id,
				from_assignee_user_id,
				to_assignee_user_id,
				reason,
				created_at
			)
			VALUES (?, ?, ?, ?, NULL, 'member_removed', ?)
		`, projectID, todoID, requesterID, targetUserID, nowMs)
		if err != nil {
			return fmt.Errorf("insert assignee audit event: %w", err)
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE todos
			SET assignee_user_id = NULL
			WHERE id = ?
		`, todoID); err != nil {
			return fmt.Errorf("unassign todo: %w", err)
		}
	}

	actorUserID := &requesterID
	meta := map[string]any{"user_id": targetUserID, "role": string(targetRole)}
	targetID := targetUserID
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "member_removed", "member", &targetID, meta); err != nil {
		return fmt.Errorf("audit member_removed: %w", err)
	}

	// Remove membership
	res, err := tx.ExecContext(ctx, `
		DELETE FROM project_members
		WHERE project_id = ? AND user_id = ?
	`, projectID, targetUserID)
	if err != nil {
		return fmt.Errorf("remove project member: %w", err)
	}

	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("rows affected: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit remove project member: %w", err)
	}

	return nil
}

// UpdateProjectMemberRole updates a project member's role (maintainer, contributor, or viewer).
// Authorization: requester must be Maintainer+. Validations: target must be member;
// no self-demotion to contributor or viewer; cannot demote the last maintainer to contributor or viewer.
func (s *Store) UpdateProjectMemberRole(ctx context.Context, requesterID, projectID, targetUserID int64, newRole ProjectRole) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin update project member role: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// 1. Requester must be Maintainer+
	requesterRole, err := s.getProjectRoleTx(ctx, tx, projectID, requesterID)
	if err != nil {
		return err
	}
	if !requesterRole.HasMinimumRole(RoleMaintainer) {
		return ErrUnauthorized
	}

	// 2. Normalize and validate role
	role := strings.ToLower(strings.TrimSpace(string(newRole)))
	if _, ok := validMemberRoles[role]; !ok {
		return fmt.Errorf("%w: invalid role", ErrValidation)
	}

	// 3. Target must be a member
	currentRole, err := s.getProjectRoleTx(ctx, tx, projectID, targetUserID)
	if err != nil {
		return err
	}
	if currentRole == "" {
		return ErrNotFound
	}

	// 4. Skip UPDATE if role unchanged
	currentRoleNorm := strings.ToLower(string(currentRole))
	if currentRoleNorm == role {
		return nil
	}

	// 5. No self-demotion (to contributor or viewer)
	if requesterID == targetUserID && (role == "contributor" || role == "viewer") {
		return reasoned(ErrConflict, ReasonCannotDemoteSelf, ErrConflict.Error()+": cannot demote yourself")
	}

	// 6. Last-maintainer protection (cannot demote last maintainer to contributor or viewer)
	if currentRole.HasMinimumRole(RoleMaintainer) && (role == "contributor" || role == "viewer") {
		count, err := countMaintainersTx(ctx, tx, projectID)
		if err != nil {
			return err
		}
		if count <= 1 {
			return reasoned(ErrConflict, ReasonCannotDemoteLastMt, ErrConflict.Error()+": cannot demote the last maintainer")
		}
	}

	if err := validateGuestMembership(ctx, tx, projectID, targetUserID, ProjectRole(role)); err != nil {
		return err
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?
	`, role, projectID, targetUserID)
	if err != nil {
		return fmt.Errorf("update project member role: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("rows affected: %w", err)
	}
	if n != 1 {
		return ErrNotFound
	}

	actorUserID := &requesterID
	meta := map[string]any{"user_id": targetUserID, "from_role": string(currentRole), "to_role": role}
	targetID := targetUserID
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "member_role_changed", "member", &targetID, meta); err != nil {
		return fmt.Errorf("audit member_role_changed: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update project member role: %w", err)
	}
	return nil
}

// ListAvailableUsersForProject returns users that can be added to a project.
// Requires requester to have Maintainer+ in the project.
// Returns all system users excluding current project members.
func (s *Store) ListAvailableUsersForProject(ctx context.Context, requesterID, projectID int64) ([]User, error) {
	role, err := s.GetProjectRole(ctx, projectID, requesterID)
	if err != nil {
		return nil, err
	}
	if !role.HasMinimumRole(RoleMaintainer) {
		return nil, ErrUnauthorized
	}

	// Get all users excluding current project members
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, email, name, is_bootstrap, system_role, created_at, is_service <> 0
		FROM users
		WHERE id NOT IN (
			SELECT user_id FROM project_members WHERE project_id = ?
		)
		ORDER BY created_at
	`, projectID)
	if err != nil {
		return nil, fmt.Errorf("list available users: %w", err)
	}
	defer rows.Close()

	var users []User
	for rows.Next() {
		var u User
		var isBootstrap bool
		var systemRoleStr string
		var createdAt int64
		if err := rows.Scan(&u.ID, &u.Email, &u.Name, &isBootstrap, &systemRoleStr, &createdAt, &u.IsService); err != nil {
			return nil, fmt.Errorf("scan user: %w", err)
		}
		u.IsBootstrap = isBootstrap
		u.SystemRole = effectiveSystemRole(systemRoleStr, u.IsService)
		u.CreatedAt = time.UnixMilli(createdAt).UTC()
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("rows error: %w", err)
	}
	return users, nil
}
