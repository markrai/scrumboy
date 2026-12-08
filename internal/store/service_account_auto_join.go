package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// ParseServiceAutoJoinRole validates the role an auto-joining service account receives. The legacy
// 'owner' role is excluded: a service account never owns a project.
func ParseServiceAutoJoinRole(raw string) (ProjectRole, error) {
	switch role := ProjectRole(raw); role {
	case RoleViewer, RoleContributor, RoleMaintainer:
		return role, nil
	}
	return "", fmt.Errorf("%w: role must be viewer, contributor or maintainer", ErrValidation)
}

// SetServiceAccountAutoJoin turns the "join every project" option on or off for one service
// account. It requires the Owner system role, checked on the mutation's own transaction. Admins are
// excluded: AddProjectMember has no system-role override, so letting an Admin grant a service
// account project access here would bypass that rule.
//
// A non-nil role enables the option (or changes its role) and, in the same transaction, adds the
// account to every durable project it is not already a member of. Existing memberships are left
// untouched, so a project where the account was deliberately given another role keeps that role.
// A nil role disables the option; memberships already granted stay, and later projects stop
// receiving the account. The returned count is the number of projects joined by this call.
//
// Only durable projects are covered. Expiring link boards are excluded, as are import staging rows.
func (s *Store) SetServiceAccountAutoJoin(ctx context.Context, requesterID, serviceUserID int64, role *ProjectRole) (int, error) {
	if role != nil {
		if _, err := ParseServiceAutoJoinRole(string(*role)); err != nil {
			return 0, err
		}
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return 0, fmt.Errorf("begin set service auto-join tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := requireOwnerTx(ctx, tx, requesterID); err != nil {
		return 0, err
	}
	isService, err := isServiceUser(ctx, tx, serviceUserID)
	if err != nil {
		return 0, err
	}
	if !isService {
		return 0, ErrNotFound
	}

	targetPublicID, err := userPublicIDTx(ctx, tx, serviceUserID)
	if err != nil {
		return 0, err
	}
	var requesterPublicID string
	if s.instanceAuditEnabled {
		if requesterPublicID, err = userPublicIDTx(ctx, tx, requesterID); err != nil {
			return 0, err
		}
	}

	if role == nil {
		if _, err := tx.ExecContext(ctx, `DELETE FROM service_account_auto_join WHERE user_id = ?`, serviceUserID); err != nil {
			return 0, fmt.Errorf("clear service auto-join: %w", err)
		}
		if err := s.insertInstanceAuditEventTx(ctx, tx, requesterID, requesterPublicID, instanceActionServiceAutoJoinCleared, serviceUserID, targetPublicID, nil); err != nil {
			return 0, err
		}
		if err := tx.Commit(); err != nil {
			return 0, fmt.Errorf("commit set service auto-join tx: %w", err)
		}
		return 0, nil
	}

	nowMs := time.Now().UTC().UnixMilli()
	if _, err := tx.ExecContext(ctx, `
INSERT INTO service_account_auto_join(user_id, role, created_at) VALUES (?, ?, ?)
ON CONFLICT(user_id) DO UPDATE SET role = excluded.role`, serviceUserID, string(*role), nowMs); err != nil {
		return 0, wrapIdentityWriteErr("set service auto-join", err)
	}

	rows, err := tx.QueryContext(ctx, `
SELECT p.id FROM projects p
WHERE p.expires_at IS NULL AND p.import_batch_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?)
ORDER BY p.id`, serviceUserID)
	if err != nil {
		return 0, fmt.Errorf("list projects to auto-join: %w", err)
	}
	var projectIDs []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan project to auto-join: %w", err)
		}
		projectIDs = append(projectIDs, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("iterate projects to auto-join: %w", err)
	}
	if err := rows.Close(); err != nil {
		return 0, fmt.Errorf("close projects to auto-join: %w", err)
	}

	for _, projectID := range projectIDs {
		if err := addAutoJoinMemberTx(ctx, tx, projectID, serviceUserID, *role, &requesterID, nowMs); err != nil {
			return 0, err
		}
	}
	if err := s.insertInstanceAuditEventTx(ctx, tx, requesterID, requesterPublicID, instanceActionServiceAutoJoinSet, serviceUserID, targetPublicID, nil); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit set service auto-join tx: %w", err)
	}
	return len(projectIDs), nil
}

// autoJoinServiceAccountsTx adds every opted-in service account to a project just created in tx.
// actor is the project's creator, recorded as the audit actor.
func autoJoinServiceAccountsTx(ctx context.Context, tx *sql.Tx, projectID int64, actor *int64, nowMs int64) error {
	rows, err := tx.QueryContext(ctx, `
SELECT a.user_id, a.role FROM service_account_auto_join a
JOIN users u ON u.id = a.user_id
WHERE u.is_service <> 0
ORDER BY a.user_id`)
	if err != nil {
		return fmt.Errorf("list auto-join service accounts: %w", err)
	}
	type target struct {
		userID int64
		role   ProjectRole
	}
	var targets []target
	for rows.Next() {
		var t target
		var role string
		if err := rows.Scan(&t.userID, &role); err != nil {
			rows.Close()
			return fmt.Errorf("scan auto-join service account: %w", err)
		}
		t.role = ProjectRole(role)
		targets = append(targets, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate auto-join service accounts: %w", err)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close auto-join service accounts: %w", err)
	}
	for _, t := range targets {
		if err := addAutoJoinMemberTx(ctx, tx, projectID, t.userID, t.role, actor, nowMs); err != nil {
			return err
		}
	}
	return nil
}

// addAutoJoinMemberTx inserts one membership unless the account already has one, and records it.
func addAutoJoinMemberTx(ctx context.Context, tx *sql.Tx, projectID, userID int64, role ProjectRole, actor *int64, nowMs int64) error {
	res, err := tx.ExecContext(ctx, `
INSERT OR IGNORE INTO project_members (project_id, user_id, role, created_at)
VALUES (?, ?, ?, ?)`, projectID, userID, string(role), nowMs)
	if err != nil {
		return wrapIdentityWriteErr("auto-join service account", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("auto-join rows affected: %w", err)
	}
	if n == 0 {
		return nil
	}
	targetID := userID
	meta := map[string]any{"user_id": userID, "role": string(role), "auto_join": true}
	if err := insertAuditEventTx(ctx, tx, projectID, actor, "member_added", "member", &targetID, meta); err != nil {
		return fmt.Errorf("audit auto-join member_added: %w", err)
	}
	return nil
}
