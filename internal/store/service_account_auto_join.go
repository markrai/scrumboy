package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

const (
	autoJoinOperationProjectCreation = "auto_join_project_creation"
	autoJoinOperationBackfill        = "auto_join_existing_projects_backfill"
)

// ServiceAccountAutoJoinResult describes one committed future-project policy mutation.
type ServiceAccountAutoJoinResult struct {
	UserID       int64
	PreviousRole ProjectRole
	Role         ProjectRole
	Operation    string
}

// ServiceAccountBackfillResult describes one committed, one-time existing-project grant.
// ProjectIDs contains only memberships actually inserted. The persistent future-project policy
// is not changed by this operation.
type ServiceAccountBackfillResult struct {
	UserID         int64
	ConfiguredRole ProjectRole
	Role           ProjectRole
	Operation      string
	ProjectIDs     []int64
}

// ParseServiceAutoJoinRole validates the role an auto-joining service account receives. The legacy
// 'owner' role is excluded: a service account never owns a project.
func ParseServiceAutoJoinRole(raw string) (ProjectRole, error) {
	switch role := ProjectRole(raw); role {
	case RoleViewer, RoleContributor, RoleMaintainer:
		return role, nil
	}
	return "", fmt.Errorf("%w: role must be viewer, contributor or maintainer", ErrValidation)
}

// SetServiceAccountAutoJoin changes only the future-project policy for one service account.
// Existing memberships are never added, changed, or removed. A nil role disables the policy.
func (s *Store) SetServiceAccountAutoJoin(ctx context.Context, requesterID, serviceUserID int64, role *ProjectRole) (ServiceAccountAutoJoinResult, error) {
	result := ServiceAccountAutoJoinResult{UserID: serviceUserID}
	if role != nil {
		parsed, err := ParseServiceAutoJoinRole(string(*role))
		if err != nil {
			return result, err
		}
		role = &parsed
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return result, fmt.Errorf("begin set service auto-join tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := requireOwnerTx(ctx, tx, requesterID); err != nil {
		return result, err
	}
	isService, err := isServiceUser(ctx, tx, serviceUserID)
	if err != nil {
		return result, err
	}
	if !isService {
		return result, ErrNotFound
	}

	var previous string
	err = tx.QueryRowContext(ctx, `SELECT role FROM service_account_auto_join WHERE user_id = ?`, serviceUserID).Scan(&previous)
	if err != nil && err != sql.ErrNoRows {
		return result, fmt.Errorf("read service auto-join policy: %w", err)
	}
	result.PreviousRole = ProjectRole(previous)

	targetPublicID, err := userPublicIDTx(ctx, tx, serviceUserID)
	if err != nil {
		return result, err
	}
	var requesterPublicID string
	if s.instanceAuditEnabled {
		if requesterPublicID, err = userPublicIDTx(ctx, tx, requesterID); err != nil {
			return result, err
		}
	}

	nowMs := time.Now().UTC().UnixMilli()
	if role == nil {
		if _, err := tx.ExecContext(ctx, `DELETE FROM service_account_auto_join WHERE user_id = ?`, serviceUserID); err != nil {
			return result, fmt.Errorf("clear service auto-join: %w", err)
		}
		result.Operation = "policy_disabled"
		metadata := autoJoinInstanceAuditMetadata(result.PreviousRole, result.Role, 0, result.Operation, "")
		if err := s.insertInstanceAuditEventTx(ctx, tx, requesterID, requesterPublicID, instanceActionServiceAutoJoinCleared, serviceUserID, targetPublicID, nil, metadata); err != nil {
			return result, err
		}
		if err := tx.Commit(); err != nil {
			return result, fmt.Errorf("commit set service auto-join tx: %w", err)
		}
		return result, nil
	}

	result.Role = *role
	switch {
	case result.PreviousRole == "":
		result.Operation = "policy_enabled"
	case result.PreviousRole != result.Role:
		result.Operation = "policy_role_changed"
	default:
		result.Operation = "policy_unchanged"
	}

	if _, err := tx.ExecContext(ctx, `
INSERT INTO service_account_auto_join(user_id, role, created_at) VALUES (?, ?, ?)
ON CONFLICT(user_id) DO UPDATE SET role = excluded.role`, serviceUserID, string(*role), nowMs); err != nil {
		return result, wrapIdentityWriteErr("set service auto-join", err)
	}

	metadata := autoJoinInstanceAuditMetadata(result.PreviousRole, result.Role, 0, result.Operation, "")
	if err := s.insertInstanceAuditEventTx(ctx, tx, requesterID, requesterPublicID, instanceActionServiceAutoJoinSet, serviceUserID, targetPublicID, nil, metadata); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, fmt.Errorf("commit set service auto-join tx: %w", err)
	}
	return result, nil
}

// BackfillServiceAccountProjects performs a one-time grant on existing durable projects. It does
// not enable, disable, or alter the persistent future-project policy, and existing roles win.
func (s *Store) BackfillServiceAccountProjects(ctx context.Context, requesterID, serviceUserID int64, role ProjectRole) (ServiceAccountBackfillResult, error) {
	result := ServiceAccountBackfillResult{UserID: serviceUserID, Operation: "existing_projects_backfill"}
	parsed, err := ParseServiceAutoJoinRole(string(role))
	if err != nil {
		return result, err
	}
	result.Role = parsed
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return result, fmt.Errorf("begin service account project backfill tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := requireOwnerTx(ctx, tx, requesterID); err != nil {
		return result, err
	}
	isService, err := isServiceUser(ctx, tx, serviceUserID)
	if err != nil {
		return result, err
	}
	if !isService {
		return result, ErrNotFound
	}
	var configured string
	if err := tx.QueryRowContext(ctx, `SELECT role FROM service_account_auto_join WHERE user_id = ?`, serviceUserID).Scan(&configured); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return result, fmt.Errorf("read service auto-join policy for backfill: %w", err)
	}
	result.ConfiguredRole = ProjectRole(configured)
	targetPublicID, err := userPublicIDTx(ctx, tx, serviceUserID)
	if err != nil {
		return result, err
	}
	var requesterPublicID string
	if s.instanceAuditEnabled {
		requesterPublicID, err = userPublicIDTx(ctx, tx, requesterID)
		if err != nil {
			return result, err
		}
	}
	nowMs := time.Now().UTC().UnixMilli()
	result.ProjectIDs, err = backfillAutoJoinServiceAccountTx(ctx, tx, serviceUserID, parsed, requesterID, nowMs)
	if err != nil {
		return result, err
	}
	metadata := autoJoinInstanceAuditMetadata(result.ConfiguredRole, result.ConfiguredRole, len(result.ProjectIDs), result.Operation, result.Role)
	if err := s.insertInstanceAuditEventTx(ctx, tx, requesterID, requesterPublicID, instanceActionServiceProjectBackfill, serviceUserID, targetPublicID, nil, metadata); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, fmt.Errorf("commit service account project backfill tx: %w", err)
	}
	return result, nil
}

func autoJoinInstanceAuditMetadata(previousRole, newRole ProjectRole, grantCount int, operation string, selectedRole ProjectRole) map[string]any {
	metadata := map[string]any{
		"previous_role":          string(previousRole),
		"new_role":               string(newRole),
		"membership_grant_count": grantCount,
		"operation_type":         operation,
	}
	if selectedRole != "" {
		metadata["selected_role"] = string(selectedRole)
	}
	return metadata
}

func backfillAutoJoinServiceAccountTx(ctx context.Context, tx *sql.Tx, userID int64, role ProjectRole, actorID int64, nowMs int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `
SELECT p.id FROM projects p
WHERE p.expires_at IS NULL AND p.import_batch_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM project_members pm
    WHERE pm.project_id = p.id AND pm.user_id = ?
  )
ORDER BY p.id`, userID)
	if err != nil {
		return nil, fmt.Errorf("list projects to auto-join: %w", err)
	}
	var projectIDs []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("scan project to auto-join: %w", err)
		}
		projectIDs = append(projectIDs, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, fmt.Errorf("iterate projects to auto-join: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close projects to auto-join: %w", err)
	}

	inserted := projectIDs[:0]
	for _, projectID := range projectIDs {
		ok, err := addAutoJoinMemberTx(ctx, tx, projectID, userID, role, &actorID, nowMs, autoJoinOperationBackfill)
		if err != nil {
			return nil, err
		}
		if ok {
			inserted = append(inserted, projectID)
		}
	}
	return inserted, nil
}

// autoJoinServiceAccountsTx adds every opted-in service account to a newly durable project.
// The insert itself verifies that the project is durable and promoted, so accidental calls for a
// temporary or staged project are harmless.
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
			_ = rows.Close()
			return fmt.Errorf("scan auto-join service account: %w", err)
		}
		t.role = ProjectRole(role)
		targets = append(targets, t)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("iterate auto-join service accounts: %w", err)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close auto-join service accounts: %w", err)
	}
	for _, target := range targets {
		if _, err := addAutoJoinMemberTx(ctx, tx, projectID, target.userID, target.role, actor, nowMs, autoJoinOperationProjectCreation); err != nil {
			return err
		}
	}
	return nil
}

// addAutoJoinMemberTx performs a targeted membership conflict ignore and returns whether it
// inserted a row. Existing memberships and their roles are never changed.
func addAutoJoinMemberTx(ctx context.Context, tx *sql.Tx, projectID, userID int64, role ProjectRole, actor *int64, nowMs int64, operation string) (bool, error) {
	res, err := tx.ExecContext(ctx, `
INSERT INTO project_members (project_id, user_id, role, created_at)
SELECT ?, ?, ?, ?
WHERE EXISTS (
  SELECT 1 FROM projects
  WHERE id = ? AND expires_at IS NULL AND import_batch_id IS NULL
)
ON CONFLICT(project_id, user_id) DO NOTHING`, projectID, userID, string(role), nowMs, projectID)
	if err != nil {
		return false, wrapIdentityWriteErr("auto-join service account", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("auto-join rows affected: %w", err)
	}
	if n == 0 {
		return false, nil
	}
	targetID := userID
	meta := map[string]any{
		"user_id": userID, "role": string(role), "auto_join": true,
		"operation_type": operation,
	}
	if err := insertAuditEventTx(ctx, tx, projectID, actor, "member_added", "member", &targetID, meta); err != nil {
		return false, fmt.Errorf("audit auto-join member_added: %w", err)
	}
	return true, nil
}
