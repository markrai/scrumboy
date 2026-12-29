package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// ensureProjectHasMaintainer ensures a project has at least one maintainer.
// If project has no members and has a creator, inserts creator as maintainer.
// This is a one-time backfill for existing projects.
func (s *Store) ensureProjectHasMaintainer(ctx context.Context, projectID int64) error {
	// Check if project has any members
	var count int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM project_members WHERE project_id = ?
	`, projectID).Scan(&count)
	if err != nil {
		return fmt.Errorf("count members: %w", err)
	}

	if count > 0 {
		return nil // Already has members
	}

	// Get project to check creator
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return err
	}

	// If project has creator, insert as maintainer
	if p.CreatorUserID != nil {
		return s.EnsureMaintainerMembership(ctx, projectID, *p.CreatorUserID)
	}

	return nil // No creator, no backfill needed
}

// userHasProjectRole checks project-level permissions via project_members.
// This is independent of system roles (Owner/Admin/User).
// System roles govern system-level actions, not project access.
func (s *Store) userHasProjectRole(ctx context.Context, projectID int64, userID int64, requiredRole ProjectRole) (bool, error) {
	// Temporary boards bypass role checks (same as ownership checks)
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return false, err
	}
	if p.ExpiresAt != nil {
		blocked, err := serviceLinkAccessBlocked(ctx, s.db, projectID, userID)
		return !blocked, err // Temporary boards are accessible
	}

	// Pre-bootstrap: no auth required
	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return false, err
	}
	if !enabled {
		return true, nil
	}

	// Get user's role
	role, err := s.GetProjectRole(ctx, projectID, userID)
	if err != nil {
		return false, err
	}
	if role == "" {
		return false, nil // Not a member
	}

	// Check if role meets minimum requirement
	return role.HasMinimumRole(requiredRole), nil
}

// CheckProjectRole verifies that userID has at least the required role for the project.
// Returns ErrNotFound when the user lacks access to the project.
// Other errors may be returned for database failures.
// This helper stays transport-agnostic by taking an explicit requester userID.
// Other store paths still read UserIDFromContext(ctx) directly under the
// current mixed implicit/explicit actor contract.
func (s *Store) CheckProjectRole(ctx context.Context, projectID int64, userID int64, requiredRole ProjectRole) error {
	hasAccess, err := s.userHasProjectRole(ctx, projectID, userID, requiredRole)
	if err != nil {
		return err
	}
	if !hasAccess {
		return ErrNotFound
	}
	return nil
}

// CheckCanManageProject authorizes project-level update/delete.
// Durable projects require Maintainer+; authenticated Temporary Boards require Temporary Board owner;
// Anonymous Boards are immutable at the project level (ErrNotFound).
func (s *Store) CheckCanManageProject(ctx context.Context, projectID int64, userID int64) error {
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return err
	}
	return s.checkCanManageProject(ctx, p, userID)
}

func (s *Store) checkCanManageProject(ctx context.Context, p Project, userID int64) error {
	return s.checkProjectSettingsAuth(ctx, p, userID)
}

// checkProjectSettingsAuth enforces project-level setting mutations.
// Durable Boards require Maintainer+; Temporary Boards require Temporary Board owner;
// Anonymous Boards return ErrNotFound (rename uses a separate unauthenticated path in UpdateProjectName).
func (s *Store) checkProjectSettingsAuth(ctx context.Context, p Project, userID int64) error {
	if err := rejectIfExpiredTemporaryProject(p); err != nil {
		return err
	}
	if isAnonymousTemporaryBoard(p) {
		return ErrNotFound
	}
	if isTemporaryProject(p) {
		if p.CreatorUserID == nil || *p.CreatorUserID != userID {
			return ErrForbidden
		}
		return nil
	}
	hasMaintainer, err := s.userHasProjectRole(ctx, p.ID, userID, RoleMaintainer)
	if err != nil {
		return err
	}
	if hasMaintainer {
		return nil
	}
	role, err := s.GetProjectRole(ctx, p.ID, userID)
	if err != nil {
		return err
	}
	if role != "" && role.HasMinimumRole(RoleViewer) {
		return ErrForbidden
	}
	return ErrNotFound
}

func (s *Store) checkProjectSettingsAuthTx(ctx context.Context, tx *sql.Tx, p Project, userID int64) error {
	if err := rejectIfExpiredTemporaryProject(p); err != nil {
		return err
	}
	if isAnonymousTemporaryBoard(p) {
		return ErrNotFound
	}
	if isTemporaryProject(p) {
		if p.CreatorUserID == nil || *p.CreatorUserID != userID {
			return ErrForbidden
		}
		return nil
	}
	enabled, err := authEnabledTx(ctx, tx)
	if err != nil {
		return err
	}
	if !enabled {
		return nil
	}
	role, err := s.getProjectRoleTx(ctx, tx, p.ID, userID)
	if err != nil {
		return err
	}
	if role.HasMinimumRole(RoleMaintainer) {
		return nil
	}
	if role.HasMinimumRole(RoleViewer) {
		return ErrForbidden
	}
	return ErrNotFound
}

func (s *Store) getProjectForRead(ctx context.Context, projectID int64, mode Mode) (Project, error) {
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return Project{}, err
	}

	// Temporary boards are share-links (pastebin-style): bypass ownership checks because the project is temporary/unowned,
	// not because of request mode. Request mode remains orthogonal and request-scoped.
	if p.ExpiresAt != nil {
		if err := rejectIfExpiredTemporaryProject(p); err != nil {
			return Project{}, err
		}
		return p, nil
	}

	// Backfill: ensure project has maintainer if it has a creator but no members
	if err := s.ensureProjectHasMaintainer(ctx, projectID); err != nil {
		return Project{}, err
	}

	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return Project{}, err
	}
	if !enabled {
		// Pre-bootstrap: preserve existing behavior.
		return p, nil
	}

	userID, ok := UserIDFromContext(ctx)
	if !ok {
		return Project{}, ErrUnauthorized
	}

	hasAccess, err := s.userHasProjectRole(ctx, projectID, userID, RoleViewer)
	if err != nil {
		return Project{}, err
	}
	if !hasAccess {
		// Hide existence across users.
		return Project{}, ErrNotFound
	}
	return p, nil
}

// GetProjectContextBySlug resolves slug to project and runs auth checks once.
// Returns ProjectContext for use by GetBoard, GetBoardPaged, listTagCounts.
func (s *Store) GetProjectContextBySlug(ctx context.Context, slug string, mode Mode) (ProjectContext, error) {
	p, err := s.GetProjectBySlug(ctx, slug)
	if err != nil {
		return ProjectContext{}, err
	}
	if mode == ModeAnonymous && p.ExpiresAt == nil {
		return ProjectContext{}, ErrNotFound
	}
	return s.buildProjectContext(ctx, p, mode)
}

// GetProjectContextForRead resolves projectID to project and runs auth checks once.
// Returns ProjectContext for use by GetBoard, GetBoardPaged, listTagCounts.
func (s *Store) GetProjectContextForRead(ctx context.Context, projectID int64, mode Mode) (ProjectContext, error) {
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return ProjectContext{}, err
	}
	return s.buildProjectContext(ctx, p, mode)
}

// buildProjectContext runs auth checks and builds ProjectContext.
func (s *Store) buildProjectContext(ctx context.Context, p Project, mode Mode) (ProjectContext, error) {
	pc := ProjectContext{Project: p}

	// Expiring boards (Temporary Boards and Anonymous Boards) are link-shareable and bypass
	// ownership/role checks while they remain temporary. Durable Projects fall through to the
	// owner/member authorization below.
	if p.ExpiresAt != nil {
		if err := rejectIfExpiredTemporaryProject(p); err != nil {
			return ProjectContext{}, err
		}
		pc.AuthEnabled = true // arbitrary; role unused for temp boards
		return pc, nil
	}

	if err := s.ensureProjectHasMaintainer(ctx, p.ID); err != nil {
		return ProjectContext{}, err
	}

	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return ProjectContext{}, err
	}
	pc.AuthEnabled = enabled

	if !enabled {
		return pc, nil
	}

	userID, ok := UserIDFromContext(ctx)
	if !ok {
		return ProjectContext{}, ErrUnauthorized
	}

	role, err := s.GetProjectRole(ctx, p.ID, userID)
	if err != nil {
		return ProjectContext{}, err
	}
	pc.Role = role

	if !role.HasMinimumRole(RoleViewer) {
		return ProjectContext{}, ErrNotFound
	}
	return pc, nil
}

func (s *Store) getProjectForWrite(ctx context.Context, projectID int64, mode Mode) (Project, error) {
	// Write requires contributor role or higher
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return Project{}, err
	}

	// Expiring boards (Temporary Boards and Anonymous Boards) bypass role checks while temporary
	if p.ExpiresAt != nil {
		return p, nil
	}

	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return Project{}, err
	}
	if !enabled {
		return p, nil
	}

	userID, ok := UserIDFromContext(ctx)
	if !ok {
		return Project{}, ErrUnauthorized
	}

	hasAccess, err := s.userHasProjectRole(ctx, projectID, userID, RoleContributor)
	if err != nil {
		return Project{}, err
	}
	if !hasAccess {
		return Project{}, ErrNotFound
	}
	return p, nil
}

// isAnonymousTemporaryBoard reports whether a project is an Anonymous Board: an expiring board
// with no recorded creator (expires_at IS NOT NULL AND creator_user_id IS NULL). Anonymous
// Boards are created by unauthenticated board creation (always in Anonymous Mode, and in Full
// Mode when signed out). They are immutable at the project level - only todo-level operations
// are allowed - and they are never claimable.
func isAnonymousTemporaryBoard(p Project) bool {
	return p.ExpiresAt != nil && p.CreatorUserID == nil
}

// isTemporaryProject reports whether a project is any expiring board (expires_at set): both
// Anonymous Boards (no creator) and Full Mode Temporary Boards (with a creator). Durable
// Projects have ExpiresAt == nil. Use this for "link collaboration" write paths; use
// isAnonymousTemporaryBoard for the creator-less (unclaimable) subset.
func isTemporaryProject(p Project) bool {
	return p.ExpiresAt != nil
}

// TemporaryBoardLifetimeDays is the rolling lifetime applied to link-expiring boards at creation
// and when UpdateBoardActivity extends expires_at.
const TemporaryBoardLifetimeDays = 90

func temporaryBoardExpiresAtMs(fromMs int64) int64 {
	return fromMs + int64(TemporaryBoardLifetimeDays)*24*60*60*1000
}

// rejectIfExpiredTemporaryProject returns ErrNotFound when a link-expiring board is past expires_at.
// Expired rows remain until DeleteExpiredProjects runs; until then all board access and mutations refuse.
func rejectIfExpiredTemporaryProject(p Project) error {
	if p.ExpiresAt != nil && !p.ExpiresAt.After(time.Now().UTC()) {
		return ErrNotFound
	}
	return nil
}

// effectiveTagModeForProject determines tag scoping based on project state.
// Request mode stays request-scoped and is not rewritten. Tag scoping is orthogonal: unowned temporary boards
// should have project-scoped tags to avoid cross-board leakage.
func effectiveTagModeForProject(p Project, requestMode Mode) Mode {
	if p.ExpiresAt != nil && p.CreatorUserID == nil {
		return ModeAnonymous
	}
	return requestMode
}

const (
	defaultProjectSummaryPageSize = 20
	maxProjectSummaryPageSize     = 100
	projectSummaryFetchSize       = maxProjectSummaryPageSize + 1

	projectSelectColumns         = `id, name, image, slug, dominant_color, estimation_mode, default_sprint_weeks, sprints_enabled, public_view_enabled, owner_user_id, creator_user_id, last_activity_at, expires_at, created_at, updated_at`
	projectListSelectColumns     = `p.id, p.name, p.image, p.slug, p.dominant_color, p.estimation_mode, p.default_sprint_weeks, p.sprints_enabled, p.public_view_enabled, p.owner_user_id, p.creator_user_id, p.last_activity_at, p.expires_at, p.created_at, p.updated_at`
	projectSummarySelectColumns  = `p.id, p.slug, p.name, p.dominant_color, p.default_sprint_weeks, p.expires_at, p.created_at, p.updated_at`
	visibleProjectRoleExpression = `CASE
    WHEN p.expires_at IS NOT NULL AND p.creator_user_id = ? THEN 'maintainer'
    ELSE (SELECT pm.role FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ? LIMIT 1)
  END AS role`
	visibleProjectsFromWhere = `FROM projects p
WHERE (
  (p.expires_at IS NOT NULL AND p.creator_user_id = ?) OR
  (p.expires_at IS NULL AND EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?)) OR
  (p.expires_at IS NOT NULL AND p.creator_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?))
) AND p.import_batch_id IS NULL`
	visibleProjectsOrderBy = `ORDER BY p.updated_at DESC, p.id DESC`
)

// visibleProjectsQuery keeps the authorization-sensitive role, visibility,
// and ordering SQL shared while allowing full and lightweight projections.
func visibleProjectsQuery(selectColumns string, withCursor, withLimit bool) string {
	var query strings.Builder
	query.WriteString("SELECT ")
	query.WriteString(selectColumns)
	query.WriteString(",\n  ")
	query.WriteString(visibleProjectRoleExpression)
	query.WriteByte('\n')
	query.WriteString(visibleProjectsFromWhere)
	if withCursor {
		query.WriteString(`
  AND (p.updated_at < ? OR (p.updated_at = ? AND p.id < ?))`)
	}
	query.WriteByte('\n')
	query.WriteString(visibleProjectsOrderBy)
	if withLimit {
		query.WriteString("\nLIMIT ?")
	}
	return query.String()
}

func visibleProjectsArgs(userID int64) []any {
	return []any{userID, userID, userID, userID, userID}
}

func (s *Store) ListProjects(ctx context.Context) ([]ProjectListEntry, error) {
	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return nil, err
	}

	var (
		rows *sql.Rows
	)
	if enabled {
		userID, ok := UserIDFromContext(ctx)
		if !ok {
			return nil, ErrUnauthorized
		}
		// Full mode: show creator's temp boards + authenticated temp boards shared via project_members + durable projects (via project_members).
		// Role: temp creator => maintainer; otherwise use project_members (covers invited maintainers/contributors/viewers).
		// IMPORTANT: Anonymous temp boards (creator_user_id IS NULL) stay out of listings — including the membership branch below
		// so orphan project_members rows cannot surface unowned paste boards in a user's project list.
		rows, err = s.db.QueryContext(ctx, visibleProjectsQuery(projectListSelectColumns, false, false), visibleProjectsArgs(userID)...)
	} else {
		// Anonymous mode: no authenticated project listings - return empty result explicitly
		rows, err = s.db.QueryContext(ctx, `
SELECT id, name, image, slug, dominant_color, estimation_mode, default_sprint_weeks, sprints_enabled, public_view_enabled, owner_user_id, creator_user_id, last_activity_at, expires_at, created_at, updated_at, '' AS role
FROM projects
WHERE 1=0`)
	}
	if err != nil {
		return nil, fmt.Errorf("list projects: %w", err)
	}
	defer rows.Close()

	var out []ProjectListEntry
	for rows.Next() {
		var e ProjectListEntry
		var createdAtMs, updatedAtMs, lastActivityAtMs int64
		var expiresAtMs sql.NullInt64
		var ownerUserID sql.NullInt64
		var creatorUserID sql.NullInt64
		var image sql.NullString
		var role string
		var sprintsEnabled int
		var publicViewingEnabled int
		if err := rows.Scan(&e.Project.ID, &e.Project.Name, &image, &e.Project.Slug, &e.Project.DominantColor, &e.Project.EstimationMode, &e.Project.DefaultSprintWeeks, &sprintsEnabled, &publicViewingEnabled, &ownerUserID, &creatorUserID, &lastActivityAtMs, &expiresAtMs, &createdAtMs, &updatedAtMs, &role); err != nil {
			return nil, fmt.Errorf("scan project: %w", err)
		}
		e.Project.SprintsEnabled = sprintsEnabled == 1
		e.Project.PublicViewingEnabled = publicViewingEnabled == 1
		if image.Valid && image.String != "" {
			e.Project.Image = &image.String
		}
		if ownerUserID.Valid {
			v := ownerUserID.Int64
			e.Project.OwnerUserID = &v
		}
		if creatorUserID.Valid {
			v := creatorUserID.Int64
			e.Project.CreatorUserID = &v
		}
		e.Project.LastActivityAt = time.UnixMilli(lastActivityAtMs).UTC()
		if expiresAtMs.Valid {
			expiresAt := time.UnixMilli(expiresAtMs.Int64).UTC()
			e.Project.ExpiresAt = &expiresAt
		}
		e.Project.CreatedAt = time.UnixMilli(createdAtMs).UTC()
		e.Project.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
		e.Role = ProjectRole(role)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("rows projects: %w", err)
	}
	return out, nil
}

func parseProjectSummaryCursor(cursor *string) (updatedAtMs, projectID int64, present bool, err error) {
	if cursor == nil {
		return 0, 0, false, nil
	}
	raw := strings.TrimSpace(*cursor)
	if raw == "" {
		return 0, 0, false, nil
	}
	parts := strings.Split(raw, ":")
	if len(parts) != 2 {
		return 0, 0, false, fmt.Errorf("%w: invalid project summary cursor", ErrValidation)
	}
	updatedAtMs, parseErr := strconv.ParseInt(parts[0], 10, 64)
	if parseErr != nil || updatedAtMs < 0 {
		return 0, 0, false, fmt.Errorf("%w: invalid project summary cursor", ErrValidation)
	}
	projectID, parseErr = strconv.ParseInt(parts[1], 10, 64)
	if parseErr != nil || projectID <= 0 {
		return 0, 0, false, fmt.Errorf("%w: invalid project summary cursor", ErrValidation)
	}
	return updatedAtMs, projectID, true, nil
}

func encodeProjectSummaryCursor(updatedAtMs, projectID int64) string {
	return strconv.FormatInt(updatedAtMs, 10) + ":" + strconv.FormatInt(projectID, 10)
}

// ListProjectSummaries returns a bounded, image-free page of projects visible
// to the authenticated user. Visibility and role semantics are shared with
// ListProjects through visibleProjectsQuery.
func (s *Store) ListProjectSummaries(ctx context.Context, limit int, cursor *string) ([]ProjectSummary, *string, error) {
	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return nil, nil, err
	}
	if !enabled {
		return []ProjectSummary{}, nil, nil
	}

	userID, ok := UserIDFromContext(ctx)
	if !ok {
		return nil, nil, ErrUnauthorized
	}

	updatedAtCursor, projectIDCursor, hasCursor, err := parseProjectSummaryCursor(cursor)
	if err != nil {
		return nil, nil, err
	}

	if limit <= 0 {
		limit = defaultProjectSummaryPageSize
	}
	if limit > maxProjectSummaryPageSize {
		limit = maxProjectSummaryPageSize
	}
	fetchLimit := limit + 1

	args := visibleProjectsArgs(userID)
	if hasCursor {
		args = append(args, updatedAtCursor, updatedAtCursor, projectIDCursor)
	}
	args = append(args, fetchLimit)
	rows, err := s.db.QueryContext(ctx, visibleProjectsQuery(projectSummarySelectColumns, hasCursor, true), args...)
	if err != nil {
		return nil, nil, fmt.Errorf("list project summaries: %w", err)
	}
	defer rows.Close()

	out := make([]ProjectSummary, 0, projectSummaryFetchSize)
	for rows.Next() {
		var summary ProjectSummary
		var expiresAtMs sql.NullInt64
		var createdAtMs, updatedAtMs int64
		var role string
		if err := rows.Scan(
			&summary.ID,
			&summary.Slug,
			&summary.Name,
			&summary.DominantColor,
			&summary.DefaultSprintWeeks,
			&expiresAtMs,
			&createdAtMs,
			&updatedAtMs,
			&role,
		); err != nil {
			return nil, nil, fmt.Errorf("scan project summary: %w", err)
		}
		if expiresAtMs.Valid {
			expiresAt := time.UnixMilli(expiresAtMs.Int64).UTC()
			summary.ExpiresAt = &expiresAt
		}
		summary.CreatedAt = time.UnixMilli(createdAtMs).UTC()
		summary.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
		summary.Role = ProjectRole(role)
		out = append(out, summary)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("rows project summaries: %w", err)
	}

	if len(out) <= limit {
		return out, nil, nil
	}

	page := out[:limit]
	last := page[len(page)-1]
	nextCursor := encodeProjectSummaryCursor(last.UpdatedAt.UnixMilli(), last.ID)
	return page, &nextCursor, nil
}

// slugExists checks if a slug already exists in the database.
func (s *Store) slugExists(ctx context.Context, slug string) (bool, error) {
	var exists bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE slug = ? AND import_batch_id IS NULL)`, slug).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("check slug exists: %w", err)
	}
	return exists, nil
}

// RewriteDurableProjectSlugs rewrites slugs for all durable (non-expiring) projects to be
// human-readable slugs derived from the project name.
//
// NOTE: This changes existing slugs and will break old /{slug} links for durable projects.
// It is intended as a one-time backfill for legacy installations where slugs were randomized.
func (s *Store) RewriteDurableProjectSlugs(ctx context.Context) (int, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return 0, fmt.Errorf("begin rewrite slugs tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	type row struct {
		id   int64
		name string
	}
	var rowsToUpdate []row

	rows, err := tx.QueryContext(ctx, `SELECT id, name FROM projects WHERE expires_at IS NULL AND import_batch_id IS NULL ORDER BY id ASC`)
	if err != nil {
		return 0, fmt.Errorf("list durable projects: %w", err)
	}
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.name); err != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("scan durable project: %w", err)
		}
		rowsToUpdate = append(rowsToUpdate, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return 0, fmt.Errorf("rows durable projects: %w", err)
	}
	_ = rows.Close()

	existsExcludingID := func(slug string, id int64) (bool, error) {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE slug = ? AND id <> ? AND import_batch_id IS NULL)`, slug, id).Scan(&exists); err != nil {
			return false, fmt.Errorf("check slug exists: %w", err)
		}
		return exists, nil
	}

	updated := 0
	for _, r := range rowsToUpdate {
		baseSlug, err := generateSlugFromName(r.name)
		if err != nil {
			return 0, fmt.Errorf("%w: cannot generate slug for project id=%d name=%q: %v", ErrValidation, r.id, r.name, err)
		}

		var chosen string
		for i := 0; i < 100; i++ {
			candidate := baseSlug
			if i > 0 {
				suffix := fmt.Sprintf("-%d", i+1)
				maxBaseLen := maxSlugLen - len(suffix)
				base := baseSlug
				if len(base) > maxBaseLen {
					base = strings.TrimRight(base[:maxBaseLen], "-")
				}
				if base == "" {
					continue
				}
				candidate = base + suffix
			}
			if IsReservedProjectSlug(candidate) {
				continue
			}

			exists, err := existsExcludingID(candidate, r.id)
			if err != nil {
				return 0, err
			}
			if exists {
				continue
			}
			chosen = candidate
			break
		}
		if chosen == "" {
			return 0, fmt.Errorf("%w: could not generate unique slug for project id=%d", ErrConflict, r.id)
		}

		if _, err := tx.ExecContext(ctx, `UPDATE projects SET slug = ? WHERE id = ?`, chosen, r.id); err != nil {
			return 0, fmt.Errorf("update project slug id=%d: %w", r.id, err)
		}
		updated++
	}

	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit rewrite slugs tx: %w", err)
	}
	return updated, nil
}

func (s *Store) CreateProject(ctx context.Context, name string) (Project, error) {
	return s.CreateProjectWithWorkflow(ctx, name, nil)
}

func (s *Store) CreateProjectWithWorkflow(ctx context.Context, name string, workflow []WorkflowColumn) (Project, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 200 {
		return Project{}, fmt.Errorf("%w: invalid project name", ErrValidation)
	}

	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return Project{}, err
	}
	var ownerUserID *int64
	if enabled {
		// Current contract: transport establishes the ambient actor on ctx, and
		// project creation reads it here for the owner/creator relationship.
		uid, ok := UserIDFromContext(ctx)
		if !ok {
			return Project{}, ErrUnauthorized
		}
		ownerUserID = &uid
	}

	// Generate base slug from name
	baseSlug, err := generateSlugFromName(name)
	if err != nil {
		return Project{}, reasoned(ErrValidation, ReasonProjectNameNoSlug, fmt.Sprintf("%s: %v", ErrValidation, err))
	}

	nowMs := time.Now().UTC().UnixMilli()
	defaultImage := "/scrumboy.png"
	var (
		id   int64
		slug string
	)

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return Project{}, fmt.Errorf("begin create project tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := requireBoardCreation(ctx, tx); err != nil {
		return Project{}, err
	}

	// Try base slug, then baseSlug-2, baseSlug-3, etc. until we find a unique one
	inserted := false
	for i := 0; i < 100; i++ {
		if i == 0 {
			slug = baseSlug
		} else {
			// Append -2, -3, etc. (max length 32, so truncate base if needed)
			suffix := fmt.Sprintf("-%d", i+1)
			maxBaseLen := 32 - len(suffix)
			if len(baseSlug) > maxBaseLen {
				base := strings.TrimRight(baseSlug[:maxBaseLen], "-")
				slug = base + suffix
			} else {
				slug = baseSlug + suffix
			}
		}
		if IsReservedProjectSlug(slug) {
			continue
		}

		// Check if slug exists before attempting insert
		exists, err := slugExistsTx(ctx, tx, slug)
		if err != nil {
			return Project{}, fmt.Errorf("check slug: %w", err)
		}
		if exists {
			continue
		}

		// Durable project: expires_at = NULL, last_activity_at = now
		res, err := tx.ExecContext(ctx, `INSERT INTO projects(name, image, slug, estimation_mode, owner_user_id, last_activity_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`, name, defaultImage, slug, EstimationModeModifiedFibonacci, ownerUserID, nowMs, nowMs, nowMs)
		if err != nil {
			// If we collide on the slug unique index (race condition), retry.
			if strings.Contains(err.Error(), "UNIQUE constraint failed: projects.slug") {
				continue
			}
			return Project{}, fmt.Errorf("insert project: %w", err)
		}
		lastID, err := res.LastInsertId()
		if err != nil {
			return Project{}, fmt.Errorf("last insert id project: %w", err)
		}
		id = lastID
		inserted = true
		break
	}
	if !inserted {
		return Project{}, fmt.Errorf("%w: could not generate unique slug after 100 attempts", ErrConflict)
	}

	// Create maintainer membership if project has an owner.
	if ownerUserID != nil {
		if _, err := tx.ExecContext(ctx, `
		INSERT INTO project_members (project_id, user_id, role, created_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(project_id, user_id) DO NOTHING`, id, *ownerUserID, RoleMaintainer, nowMs); err != nil {
			return Project{}, fmt.Errorf("ensure maintainer membership: %w", err)
		}
	}

	// Opted-in service accounts (service_account_auto_join) join every new durable project.
	if err := autoJoinServiceAccountsTx(ctx, tx, id, ownerUserID, nowMs); err != nil {
		return Project{}, err
	}

	if workflow == nil {
		if err := s.ensureDefaultWorkflowColumnsTx(ctx, tx, id); err != nil {
			return Project{}, err
		}
	} else {
		if err := s.insertWorkflowColumnsTx(ctx, tx, id, workflow); err != nil {
			return Project{}, err
		}
	}
	if err := s.ensureDefaultPriorityTiersTx(ctx, tx, id); err != nil {
		return Project{}, err
	}

	actorUserID := ownerUserID
	meta := map[string]any{"name": name, "is_anonymous": false}
	if err := insertAuditEventTx(ctx, tx, id, actorUserID, "project_created", "project", &id, meta); err != nil {
		return Project{}, fmt.Errorf("audit project_created: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return Project{}, fmt.Errorf("commit create project tx: %w", err)
	}

	return Project{
		ID:                 id,
		Name:               name,
		Image:              &defaultImage,
		DominantColor:      "#888888",
		EstimationMode:     EstimationModeModifiedFibonacci,
		DefaultSprintWeeks: 2,
		SprintsEnabled:     true,
		Slug:               slug,
		OwnerUserID:        ownerUserID,
		LastActivityAt:     time.UnixMilli(nowMs).UTC(),
		ExpiresAt:          nil, // Full mode projects never expire
		CreatedAt:          time.UnixMilli(nowMs).UTC(),
		UpdatedAt:          time.UnixMilli(nowMs).UTC(),
	}, nil
}

func slugExistsTx(ctx context.Context, tx *sql.Tx, slug string) (bool, error) {
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE slug = ? AND import_batch_id IS NULL)`, slug).Scan(&exists); err != nil {
		return false, fmt.Errorf("check slug exists: %w", err)
	}
	return exists, nil
}

type DeletedProjectSnapshot struct {
	ProjectID     int64
	Name          string
	MemberUserIDs []int64
	// AssetFiles lists the image files owned by the deleted project, captured inside the deleting
	// transaction. Callers remove them only after DeleteProject returns successfully.
	AssetFiles []AssetFileRef
	// AttachmentFiles lists extensionless attachment blobs captured in the same transaction.
	AttachmentFiles []AttachmentFileRef
}

func (s *Store) DeleteProject(ctx context.Context, projectID int64, userID int64) (DeletedProjectSnapshot, error) {
	// Load project to check if it's an anonymous temp board
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return DeletedProjectSnapshot{}, err
	}

	// CRITICAL: Anonymous temporary boards are immutable at the project level.
	// They can only be deleted by expiration, not by user action.
	// Return ErrNotFound to avoid leaking existence of anonymous temp boards.
	if isAnonymousTemporaryBoard(p) {
		return DeletedProjectSnapshot{}, ErrNotFound
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("begin delete project: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := s.checkProjectSettingsAuthTx(ctx, tx, p, userID); err != nil {
		return DeletedProjectSnapshot{}, err
	}

	var name string
	if err := tx.QueryRowContext(ctx, `SELECT name FROM projects WHERE id = ?`, projectID).Scan(&name); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return DeletedProjectSnapshot{}, ErrNotFound
		}
		return DeletedProjectSnapshot{}, fmt.Errorf("get project name: %w", err)
	}
	rows, err := tx.QueryContext(ctx, `SELECT user_id FROM project_members WHERE project_id = ? ORDER BY created_at, user_id`, projectID)
	if err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("list deleted project members: %w", err)
	}
	var memberUserIDs []int64
	for rows.Next() {
		var memberUserID int64
		if err := rows.Scan(&memberUserID); err != nil {
			_ = rows.Close()
			return DeletedProjectSnapshot{}, fmt.Errorf("scan deleted project member: %w", err)
		}
		memberUserIDs = append(memberUserIDs, memberUserID)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return DeletedProjectSnapshot{}, fmt.Errorf("iterate deleted project members: %w", err)
	}
	if err := rows.Close(); err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("close deleted project members: %w", err)
	}
	actorUserID := &userID
	meta := map[string]any{"name": name}
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_deleted", "project", &projectID, meta); err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("audit project_deleted: %w", err)
	}
	assetFiles, err := listProjectAssetUUIDsTx(ctx, tx, []int64{projectID})
	if err != nil {
		return DeletedProjectSnapshot{}, err
	}
	attachmentFiles, err := listProjectAttachmentUUIDsTx(ctx, tx, []int64{projectID})
	if err != nil {
		return DeletedProjectSnapshot{}, err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM projects WHERE id = ?`, projectID)
	if err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("delete project: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("rows affected delete project: %w", err)
	}
	if n == 0 {
		return DeletedProjectSnapshot{}, ErrNotFound
	}
	if err := tx.Commit(); err != nil {
		return DeletedProjectSnapshot{}, fmt.Errorf("commit delete project: %w", err)
	}
	return DeletedProjectSnapshot{ProjectID: projectID, Name: name, MemberUserIDs: memberUserIDs, AssetFiles: assetFiles, AttachmentFiles: attachmentFiles}, nil
}

// userCanCreateTagsInProject checks if user has access to create tags in a project.
// Requires Contributor+ (owner, maintainer, or contributor). Viewers cannot create tags.
func (s *Store) userCanCreateTagsInProject(ctx context.Context, projectID int64, userID int64) (bool, error) {
	// Temporary boards bypass checks
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return false, err
	}
	if p.ExpiresAt != nil {
		blocked, err := serviceLinkAccessBlocked(ctx, s.db, projectID, userID)
		return !blocked, err // Temporary boards are accessible
	}

	// Pre-bootstrap: no auth required
	enabled, err := s.authEnabled(ctx)
	if err != nil {
		return false, err
	}
	if !enabled {
		return true, nil
	}

	guest, err := isGuest(ctx, s.db, userID)
	if err != nil || guest {
		return false, err
	}

	// Check if user is owner via owner_user_id
	if p.OwnerUserID != nil && *p.OwnerUserID == userID {
		return true, nil
	}

	// Check if user is owner or member via project_members
	role, err := s.GetProjectRole(ctx, projectID, userID)
	if err != nil {
		return false, err
	}
	if role != "" && role.HasMinimumRole(RoleContributor) {
		return true, nil // Contributor+ can create tags
	}

	return false, nil
}

// ensureProjectHasSlug generates and persists a slug for a project that lacks one.
// This is a safety check for projects created before slug generation was mandatory.
func (s *Store) ensureProjectHasSlug(ctx context.Context, projectID int64, name string) error {
	// Try to generate slug from name first
	slug, err := generateSlugFromName(name)
	if err != nil {
		// If name cannot produce valid slug, fallback to random
		slug, err = randomSlug(8)
		if err != nil {
			return fmt.Errorf("generate fallback slug: %w", err)
		}
	}

	// Check if slug exists, append suffix if needed
	baseSlug := slug
	for i := 0; i < 100; i++ {
		if i > 0 {
			suffix := fmt.Sprintf("-%d", i+1)
			maxBaseLen := 32 - len(suffix)
			if len(baseSlug) > maxBaseLen {
				base := strings.TrimRight(baseSlug[:maxBaseLen], "-")
				slug = base + suffix
			} else {
				slug = baseSlug + suffix
			}
		}
		if IsReservedProjectSlug(slug) {
			continue
		}
		exists, err := s.slugExists(ctx, slug)
		if err != nil {
			return fmt.Errorf("check slug exists: %w", err)
		}
		if !exists {
			break
		}
		if i == 99 {
			return fmt.Errorf("could not generate unique slug after 100 attempts")
		}
	}

	// Update project with generated slug
	_, err = s.db.ExecContext(ctx, `UPDATE projects SET slug = ? WHERE id = ?`, slug, projectID)
	if err != nil {
		return fmt.Errorf("update project slug: %w", err)
	}
	return nil
}

func (s *Store) getProject(ctx context.Context, projectID int64) (Project, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE id=? AND import_batch_id IS NULL`, projectID)
	p, err := scanProject(row)
	if err != nil {
		return p, err
	}
	if err := rejectRestrictedLinkAccess(ctx, s.db, p); err != nil {
		return Project{}, err
	}
	// Safety check: if slug is missing, generate and persist it
	if p.Slug == "" {
		if err := s.ensureProjectHasSlug(ctx, projectID, p.Name); err != nil {
			return Project{}, fmt.Errorf("ensure slug: %w", err)
		}
		// Re-fetch project to get the newly generated slug
		row = s.db.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE id=? AND import_batch_id IS NULL`, projectID)
		return scanProject(row)
	}
	return p, nil
}

func (s *Store) GetProject(ctx context.Context, projectID int64) (Project, error) {
	return s.getProject(ctx, projectID)
}

func (s *Store) GetProjectBySlug(ctx context.Context, slug string) (Project, error) {
	slug = strings.TrimSpace(strings.ToLower(slug))
	if !isValidSlug(slug) {
		return Project{}, fmt.Errorf("%w: invalid slug", ErrValidation)
	}
	// Keep the scan shape consistent with scanProject().
	row := s.db.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE slug=? AND import_batch_id IS NULL`, slug)
	p, err := scanProject(row)
	if err != nil {
		return p, err
	}
	if err := rejectRestrictedLinkAccess(ctx, s.db, p); err != nil {
		return Project{}, err
	}
	return p, nil
}

func getProjectTx(ctx context.Context, tx *sql.Tx, projectID int64, store *Store) (Project, error) {
	row := tx.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE id=? AND import_batch_id IS NULL`, projectID)
	p, err := scanProject(row)
	if err != nil {
		return p, err
	}
	if err := rejectRestrictedLinkAccess(ctx, tx, p); err != nil {
		return Project{}, err
	}
	// Safety check: if slug is missing, generate and persist it
	// Note: We need to use the store's db connection, not the transaction, for the update
	// to avoid transaction conflicts. This is acceptable since slug backfill is idempotent.
	if p.Slug == "" {
		if err := store.ensureProjectHasSlug(ctx, projectID, p.Name); err != nil {
			return Project{}, fmt.Errorf("ensure slug: %w", err)
		}
		// Re-fetch project to get the newly generated slug (using transaction)
		row = tx.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE id=? AND import_batch_id IS NULL`, projectID)
		return scanProject(row)
	}
	return p, nil
}

// userHasProjectRoleTx checks if user has at least the required role for a project (transaction version)
func (s *Store) userHasProjectRoleTx(ctx context.Context, tx *sql.Tx, projectID int64, userID int64, requiredRole ProjectRole) (bool, error) {
	// Temporary boards bypass role checks (same as ownership checks)
	p, err := getProjectTx(ctx, tx, projectID, s)
	if err != nil {
		return false, err
	}
	if p.ExpiresAt != nil {
		blocked, err := serviceLinkAccessBlocked(ctx, tx, projectID, userID)
		return !blocked, err // Temporary boards are accessible
	}

	// Pre-bootstrap: no auth required
	enabled, err := authEnabledTx(ctx, tx)
	if err != nil {
		return false, err
	}
	if !enabled {
		return true, nil
	}

	// Get user's role from project_members table
	var role string
	err = tx.QueryRowContext(ctx, `
		SELECT role FROM project_members
		WHERE project_id = ? AND user_id = ?
	`, projectID, userID).Scan(&role)

	if err == sql.ErrNoRows {
		return false, nil // Not a member
	}
	if err != nil {
		return false, fmt.Errorf("get project role: %w", err)
	}

	// Check if role meets minimum requirement
	return ProjectRole(role).HasMinimumRole(requiredRole), nil
}

func (s *Store) getProjectForReadTx(ctx context.Context, tx *sql.Tx, projectID int64, mode Mode) (Project, error) {
	p, err := scanProject(tx.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE id=? AND import_batch_id IS NULL`, projectID))
	if err != nil {
		return Project{}, err
	}
	if err := rejectRestrictedLinkAccess(ctx, tx, p); err != nil {
		return Project{}, err
	}
	// Temporary boards bypass ownership because of project state, not because of request mode.
	if p.ExpiresAt != nil {
		if err := rejectIfExpiredTemporaryProject(p); err != nil {
			return Project{}, err
		}
		return p, nil
	}
	enabled, err := authEnabledTx(ctx, tx)
	if err != nil {
		return Project{}, err
	}
	if !enabled {
		return p, nil
	}
	userID, ok := UserIDFromContext(ctx)
	if !ok {
		return Project{}, ErrUnauthorized
	}

	hasAccess, err := s.userHasProjectRoleTx(ctx, tx, projectID, userID, RoleViewer)
	if err != nil {
		return Project{}, err
	}
	if !hasAccess {
		return Project{}, ErrNotFound
	}
	return p, nil
}

func (s *Store) getProjectForWriteTx(ctx context.Context, tx *sql.Tx, projectID int64, mode Mode) (Project, error) {
	// Write requires contributor role or higher
	p, err := getProjectTx(ctx, tx, projectID, s)
	if err != nil {
		return Project{}, err
	}

	// Temporary boards bypass role checks
	if p.ExpiresAt != nil {
		if err := rejectIfExpiredTemporaryProject(p); err != nil {
			return Project{}, err
		}
		return p, nil
	}

	enabled, err := authEnabledTx(ctx, tx)
	if err != nil {
		return Project{}, err
	}
	if !enabled {
		return p, nil
	}

	userID, ok := UserIDFromContext(ctx)
	if !ok {
		return Project{}, ErrUnauthorized
	}

	hasAccess, err := s.userHasProjectRoleTx(ctx, tx, projectID, userID, RoleContributor)
	if err != nil {
		return Project{}, err
	}
	if !hasAccess {
		return Project{}, ErrNotFound
	}
	return p, nil
}

type projectRow interface {
	Scan(dest ...any) error
}

func scanProject(row projectRow) (Project, error) {
	var p Project
	var createdAtMs, updatedAtMs, lastActivityAtMs int64
	var expiresAtMs sql.NullInt64
	var ownerUserID sql.NullInt64
	var creatorUserID sql.NullInt64
	var image sql.NullString
	var sprintsEnabled int
	var publicViewingEnabled int
	if err := row.Scan(&p.ID, &p.Name, &image, &p.Slug, &p.DominantColor, &p.EstimationMode, &p.DefaultSprintWeeks, &sprintsEnabled, &publicViewingEnabled, &ownerUserID, &creatorUserID, &lastActivityAtMs, &expiresAtMs, &createdAtMs, &updatedAtMs); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Project{}, ErrNotFound
		}
		return Project{}, fmt.Errorf("get project: %w", err)
	}
	p.SprintsEnabled = sprintsEnabled == 1
	p.PublicViewingEnabled = publicViewingEnabled == 1
	if image.Valid && image.String != "" {
		p.Image = &image.String
	}
	if ownerUserID.Valid {
		v := ownerUserID.Int64
		p.OwnerUserID = &v
	}
	if creatorUserID.Valid {
		v := creatorUserID.Int64
		p.CreatorUserID = &v
	}
	p.LastActivityAt = time.UnixMilli(lastActivityAtMs).UTC()
	if expiresAtMs.Valid {
		expiresAt := time.UnixMilli(expiresAtMs.Int64).UTC()
		p.ExpiresAt = &expiresAt
	}
	p.CreatedAt = time.UnixMilli(createdAtMs).UTC()
	p.UpdatedAt = time.UnixMilli(updatedAtMs).UTC()
	return p, nil
}

func touchProject(ctx context.Context, tx *sql.Tx, projectID int64, nowMs int64) error {
	if _, err := tx.ExecContext(ctx, `UPDATE projects SET updated_at=? WHERE id=?`, nowMs, projectID); err != nil {
		return fmt.Errorf("touch project: %w", err)
	}
	return nil
}

func (s *Store) UpdateProjectImage(ctx context.Context, projectID int64, userID int64, image *string, dominantColor string) error {
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return err
	}
	if err := s.checkProjectSettingsAuth(ctx, p, userID); err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin update project image: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	nowMs := time.Now().UTC().UnixMilli()
	if image == nil {
		if _, err := tx.ExecContext(ctx, `UPDATE projects SET image = NULL, dominant_color = ?, updated_at = ? WHERE id = ?`, dominantColor, nowMs, projectID); err != nil {
			return fmt.Errorf("update project image: %w", err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `UPDATE projects SET image = ?, dominant_color = ?, updated_at = ? WHERE id = ?`, *image, dominantColor, nowMs, projectID); err != nil {
			return fmt.Errorf("update project image: %w", err)
		}
	}
	changed := "dominant_color"
	if image != nil {
		changed = "image"
	}
	actorUserID := &userID
	meta := map[string]any{"changed": changed}
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_image_updated", "project", &projectID, meta); err != nil {
		return fmt.Errorf("audit project_image_updated: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update project image: %w", err)
	}
	return nil
}

// UpdateProjectPatch applies one or more project field changes atomically.
// Used by MCP projects_update; REST keeps separate name and sprint-weeks routes.
type UpdateProjectPatch struct {
	Name               *string
	DefaultSprintWeeks *int
}

func (s *Store) UpdateProjectPatch(ctx context.Context, projectID int64, userID int64, patch UpdateProjectPatch) error {
	if patch.Name == nil && patch.DefaultSprintWeeks == nil {
		return fmt.Errorf("%w: empty patch", ErrValidation)
	}

	var trimmedName string
	if patch.Name != nil {
		trimmedName = strings.TrimSpace(*patch.Name)
		if trimmedName == "" || utf8.RuneCountInString(trimmedName) > 200 {
			return fmt.Errorf("%w: invalid project name", ErrValidation)
		}
	}
	if patch.DefaultSprintWeeks != nil {
		weeks := *patch.DefaultSprintWeeks
		if weeks != 1 && weeks != 2 {
			return fmt.Errorf("%w: defaultSprintWeeks must be 1 or 2", ErrValidation)
		}
	}

	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return err
	}
	if err := s.checkCanManageProject(ctx, p, userID); err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin update project patch: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		fromName  string
		fromWeeks int
	)
	if err := tx.QueryRowContext(ctx, `SELECT name, default_sprint_weeks FROM projects WHERE id = ?`, projectID).Scan(&fromName, &fromWeeks); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("get project patch fields: %w", err)
	}

	nowMs := time.Now().UTC().UnixMilli()
	actorUserID := &userID

	if patch.Name != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE projects SET name = ?, updated_at = ? WHERE id = ?`, trimmedName, nowMs, projectID); err != nil {
			return fmt.Errorf("update project name: %w", err)
		}
		meta := map[string]any{"from_name": fromName, "to_name": trimmedName}
		if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_renamed", "project", &projectID, meta); err != nil {
			return fmt.Errorf("audit project_renamed: %w", err)
		}
	}

	if patch.DefaultSprintWeeks != nil {
		weeks := *patch.DefaultSprintWeeks
		if _, err := tx.ExecContext(ctx, `UPDATE projects SET default_sprint_weeks = ?, updated_at = ? WHERE id = ?`, weeks, nowMs, projectID); err != nil {
			return fmt.Errorf("update project default sprint weeks: %w", err)
		}
		meta := map[string]any{"from_weeks": fromWeeks, "to_weeks": weeks}
		if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_default_sprint_weeks_updated", "project", &projectID, meta); err != nil {
			return fmt.Errorf("audit project_default_sprint_weeks_updated: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update project patch: %w", err)
	}
	return nil
}

func (s *Store) UpdateProjectDefaultSprintWeeks(ctx context.Context, projectID int64, userID int64, weeks int) error {
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return err
	}
	if err := s.checkProjectSettingsAuth(ctx, p, userID); err != nil {
		return err
	}
	if weeks != 1 && weeks != 2 {
		return fmt.Errorf("%w: defaultSprintWeeks must be 1 or 2", ErrValidation)
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin update project default sprint weeks: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := applyDefaultSprintWeeksIfChangedTx(ctx, tx, projectID, userID, weeks); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update project default sprint weeks: %w", err)
	}
	return nil
}

func applyDefaultSprintWeeksIfChangedTx(ctx context.Context, tx *sql.Tx, projectID int64, userID int64, weeks int) error {
	if weeks != 1 && weeks != 2 {
		return fmt.Errorf("%w: defaultSprintWeeks must be 1 or 2", ErrValidation)
	}
	var fromWeeks int
	if err := tx.QueryRowContext(ctx, `SELECT default_sprint_weeks FROM projects WHERE id = ?`, projectID).Scan(&fromWeeks); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("get project default_sprint_weeks: %w", err)
	}
	if fromWeeks == weeks {
		return nil
	}
	nowMs := time.Now().UTC().UnixMilli()
	if _, err := tx.ExecContext(ctx, `UPDATE projects SET default_sprint_weeks = ?, updated_at = ? WHERE id = ?`, weeks, nowMs, projectID); err != nil {
		return fmt.Errorf("update project default sprint weeks: %w", err)
	}
	actorUserID := &userID
	meta := map[string]any{"from_weeks": fromWeeks, "to_weeks": weeks}
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_default_sprint_weeks_updated", "project", &projectID, meta); err != nil {
		return fmt.Errorf("audit project_default_sprint_weeks_updated: %w", err)
	}
	return nil
}

// UpdateProjectSprintsEnabled toggles whether sprints are available for a project.
func (s *Store) UpdateProjectSprintsEnabled(ctx context.Context, projectID int64, userID int64, enabled bool) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin update project sprints enabled: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `UPDATE projects SET updated_at = updated_at WHERE id = ?`, projectID)
	if err != nil {
		return fmt.Errorf("lock project sprints enabled: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("read project sprints enabled lock result: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	p, err := scanProject(tx.QueryRowContext(ctx, `SELECT `+projectSelectColumns+` FROM projects WHERE id=? AND import_batch_id IS NULL`, projectID))
	if err != nil {
		return err
	}
	if err := s.checkProjectSettingsAuthTx(ctx, tx, p, userID); err != nil {
		return err
	}
	if err := applySprintsEnabledIfChangedTx(ctx, tx, projectID, userID, enabled); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update project sprints enabled: %w", err)
	}
	return nil
}

func applySprintsEnabledIfChangedTx(ctx context.Context, tx *sql.Tx, projectID int64, userID int64, enabled bool) error {
	var fromEnabledInt int
	if err := tx.QueryRowContext(ctx, `SELECT sprints_enabled FROM projects WHERE id = ?`, projectID).Scan(&fromEnabledInt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("get project sprints_enabled: %w", err)
	}
	if (fromEnabledInt == 1) == enabled {
		return nil
	}
	nowMs := time.Now().UTC().UnixMilli()
	if _, err := tx.ExecContext(ctx, `UPDATE projects SET sprints_enabled = ?, updated_at = ? WHERE id = ?`, boolToInt(enabled), nowMs, projectID); err != nil {
		return fmt.Errorf("update project sprints enabled: %w", err)
	}
	actorUserID := &userID
	meta := map[string]any{"from_enabled": fromEnabledInt == 1, "to_enabled": enabled}
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_sprints_enabled_updated", "project", &projectID, meta); err != nil {
		return fmt.Errorf("audit project_sprints_enabled_updated: %w", err)
	}
	return nil
}

func (s *Store) UpdateProjectName(ctx context.Context, projectID int64, userID int64, name string) error {
	p, err := s.getProject(ctx, projectID)
	if err != nil {
		return err
	}

	if isAnonymousTemporaryBoard(p) {
		if err := rejectIfExpiredTemporaryProject(p); err != nil {
			return err
		}
		// Anonymous Boards keep slug-based rename without authentication.
	} else if err := s.checkProjectSettingsAuth(ctx, p, userID); err != nil {
		return err
	}

	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 200 {
		return fmt.Errorf("%w: invalid project name", ErrValidation)
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return fmt.Errorf("begin update project name: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var fromName string
	if err := tx.QueryRowContext(ctx, `SELECT name FROM projects WHERE id = ?`, projectID).Scan(&fromName); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("get project name: %w", err)
	}
	nowMs := time.Now().UTC().UnixMilli()
	if _, err := tx.ExecContext(ctx, `UPDATE projects SET name = ?, updated_at = ? WHERE id = ?`, name, nowMs, projectID); err != nil {
		return fmt.Errorf("update project name: %w", err)
	}
	actorUserID := &userID
	meta := map[string]any{"from_name": fromName, "to_name": name}
	if err := insertAuditEventTx(ctx, tx, projectID, actorUserID, "project_renamed", "project", &projectID, meta); err != nil {
		return fmt.Errorf("audit project_renamed: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update project name: %w", err)
	}
	return nil
}

// CreateAnonymousBoard creates a new shareable, expiring board (the /anon entrypoint).
// The board type depends on whether the request carries an authenticated user, NOT on the
// deployment mode:
//   - No authenticated user (always in Anonymous Mode; in Full Mode when signed out) ->
//     an Anonymous Board (creator_user_id NULL), which is never claimable.
//   - Authenticated user (Full Mode, signed in) -> a Temporary Board (creator_user_id set),
//     which only that creator may later claim into a Durable Project.
//
// Sets expires_at = now + TemporaryBoardLifetimeDays and last_activity_at = now.
func (s *Store) CreateAnonymousBoard(ctx context.Context) (Project, error) {
	nowMs := time.Now().UTC().UnixMilli()
	expiresAtMs := temporaryBoardExpiresAtMs(nowMs)
	defaultImage := "/scrumboy.png"

	var (
		id            int64
		slug          string
		creatorUserID *int64
	)
	// An authenticated request records the creator (Temporary Board); an unauthenticated
	// request leaves creator_user_id NULL (Anonymous Board).
	if userID, ok := UserIDFromContext(ctx); ok {
		creatorUserID = &userID
	}

	// Name reflects the board type: Anonymous Board (no creator) vs Temporary Board (creator set).
	var name string
	if creatorUserID == nil {
		name = "Anonymous Board"
	} else {
		name = "Temporary Board"
	}
	for i := 0; i < 10; i++ {
		slugVal, err := randomSlug(8)
		if err != nil {
			return Project{}, err
		}
		slug = slugVal
		tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
		if err != nil {
			return Project{}, fmt.Errorf("begin create anonymous board: %w", err)
		}
		if err := requireBoardCreation(ctx, tx); err != nil {
			_ = tx.Rollback()
			return Project{}, err
		}
		r, err := tx.ExecContext(ctx, `INSERT INTO projects(name, image, slug, estimation_mode, creator_user_id, last_activity_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, name, defaultImage, slug, EstimationModeModifiedFibonacci, creatorUserID, nowMs, expiresAtMs, nowMs, nowMs)
		if err != nil {
			_ = tx.Rollback()
			if strings.Contains(err.Error(), "UNIQUE constraint failed: projects.slug") {
				continue
			}
			return Project{}, wrapIdentityWriteErr("insert anonymous board", err)
		}
		lastID, err := r.LastInsertId()
		if err != nil {
			_ = tx.Rollback()
			return Project{}, fmt.Errorf("last insert id anonymous board: %w", err)
		}
		id = lastID
		if err := s.ensureDefaultPriorityTiersTx(ctx, tx, id); err != nil {
			_ = tx.Rollback()
			return Project{}, err
		}

		actorUserID := creatorUserID
		meta := map[string]any{"name": name, "is_anonymous": creatorUserID == nil}
		if err := insertAuditEventTx(ctx, tx, id, actorUserID, "project_created", "project", &id, meta); err != nil {
			_ = tx.Rollback()
			return Project{}, fmt.Errorf("audit project_created: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return Project{}, fmt.Errorf("commit create anonymous board: %w", err)
		}
		break
	}

	// Auto-populate default tags for anonymous boards (only for truly anonymous boards: creator_user_id IS NULL)
	// This ensures default tags are only created for anonymous temp boards, not authenticated temp boards
	if creatorUserID == nil {
		// Tags are optional - log but don't fail project creation
		_ = s.createDefaultBoardScopedTags(ctx, id)
	}
	if err := s.EnsureDefaultWorkflowColumns(ctx, id); err != nil {
		return Project{}, err
	}

	expiresAt := time.UnixMilli(expiresAtMs).UTC()
	return Project{
		ID:                 id,
		Name:               name,
		Image:              &defaultImage,
		DominantColor:      "#888888",
		EstimationMode:     EstimationModeModifiedFibonacci,
		DefaultSprintWeeks: 2,
		SprintsEnabled:     true,
		Slug:               slug,
		LastActivityAt:     time.UnixMilli(nowMs).UTC(),
		ExpiresAt:          &expiresAt,
		CreatedAt:          time.UnixMilli(nowMs).UTC(),
		UpdatedAt:          time.UnixMilli(nowMs).UTC(),
	}, nil
}

// UpdateBoardActivity updates last_activity_at for the project (throttled) and extends expires_at
// only when the project is expiring (expires_at IS NOT NULL). A missing project id returns
// ErrNotFound; a throttled call (row exists but last_activity_at is fresh) returns nil.
func (s *Store) UpdateBoardActivity(ctx context.Context, projectID int64) error {
	nowMs := time.Now().UTC().UnixMilli()
	throttleMs := nowMs - (5 * 60 * 1000) // 5 minutes ago
	expiresAtMs := temporaryBoardExpiresAtMs(nowMs)

	res, err := s.db.ExecContext(ctx, `
UPDATE projects
SET
  last_activity_at = ?,
  expires_at = CASE
    WHEN expires_at IS NOT NULL THEN ?
    ELSE expires_at
  END
WHERE
  id = ?
  AND (
    last_activity_at IS NULL
    OR last_activity_at < ?
  )`, nowMs, expiresAtMs, projectID, throttleMs)
	if err != nil {
		return fmt.Errorf("update board activity: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update board activity: %w", err)
	}
	if n == 0 {
		// No row updated: either the project does not exist or activity is still within the throttle window.
		var exists bool
		if err := s.db.QueryRowContext(ctx,
			`SELECT EXISTS(SELECT 1 FROM projects WHERE id = ? AND import_batch_id IS NULL)`,
			projectID,
		).Scan(&exists); err != nil {
			return fmt.Errorf("update board activity: %w", err)
		}
		if !exists {
			return ErrNotFound
		}
	}
	return nil
}

// BackfillDominantColors extracts and stores dominant colors for projects that have an image
// but still carry the default '#888888' color from the initial migration. The extractor
// function receives the raw image value (data URL) stored in the database and returns a
// hex color string. Returns the number of projects updated.
func (s *Store) BackfillDominantColors(ctx context.Context, extractor func(string) string) (int, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, image FROM projects WHERE image IS NOT NULL AND dominant_color = '#888888' AND import_batch_id IS NULL`)
	if err != nil {
		return 0, fmt.Errorf("backfill dominant colors query: %w", err)
	}
	defer rows.Close()

	type row struct {
		id    int64
		image string
	}
	var pending []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.image); err != nil {
			return 0, fmt.Errorf("backfill dominant colors scan: %w", err)
		}
		pending = append(pending, r)
	}
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("backfill dominant colors rows: %w", err)
	}

	nowMs := time.Now().UTC().UnixMilli()
	updated := 0
	for _, r := range pending {
		color := extractor(r.image)
		if color == "#888888" {
			continue
		}
		if _, err := s.db.ExecContext(ctx,
			`UPDATE projects SET dominant_color = ?, updated_at = ? WHERE id = ?`,
			color, nowMs, r.id); err != nil {
			return updated, fmt.Errorf("backfill dominant colors update %d: %w", r.id, err)
		}
		updated++
	}
	return updated, nil
}

// DeleteExpiredProjects deletes all link-expiring boards (expires_at IS NOT NULL) past their expiry time.
// This includes unowned anonymous paste boards and authenticated temporary boards in full mode.
// Returns the count of deleted project rows.
//
// audit_events has no FK to projects and is append-only (migration 047), so rows for a deleted
// project_id may remain intentionally; that is not a failed CASCADE.
func (s *Store) DeleteExpiredProjects(ctx context.Context) (int64, error) {
	n, _, err := s.DeleteExpiredProjectsCollectingAssets(ctx)
	return n, err
}

// DeleteExpiredProjectsCollectingAssets is DeleteExpiredProjects that also returns the image files
// owned by the deleted projects, captured in the same transaction. The caller removes the files
// only after this returns successfully.
func (s *Store) DeleteExpiredProjectsCollectingAssets(ctx context.Context) (int64, []AssetFileRef, error) {
	nowMs := time.Now().UTC().UnixMilli()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{})
	if err != nil {
		return 0, nil, fmt.Errorf("begin delete expired projects: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.QueryContext(ctx, `SELECT id FROM projects WHERE expires_at IS NOT NULL AND expires_at < ?`, nowMs)
	if err != nil {
		return 0, nil, fmt.Errorf("list expired projects: %w", err)
	}
	idSet := map[int64]struct{}{}
	if err := collectIDs(rows, idSet); err != nil {
		return 0, nil, fmt.Errorf("list expired projects: %w", err)
	}
	if len(idSet) == 0 {
		return 0, nil, nil
	}
	ids := make([]int64, 0, len(idSet))
	for id := range idSet {
		ids = append(ids, id)
	}
	refs, err := listProjectAssetUUIDsTx(ctx, tx, ids)
	if err != nil {
		return 0, nil, err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM projects WHERE expires_at IS NOT NULL AND expires_at < ?`, nowMs)
	if err != nil {
		return 0, nil, fmt.Errorf("delete expired projects: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, nil, fmt.Errorf("rows affected delete expired: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, nil, fmt.Errorf("commit delete expired projects: %w", err)
	}
	return n, refs, nil
}
