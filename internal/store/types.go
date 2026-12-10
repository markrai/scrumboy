package store

import (
	"errors"
	"time"

	"scrumboy/internal/errs"
)

var (
	ErrNotFound                   = errs.ErrNotFound
	ErrConflict                   = errs.ErrConflict
	ErrValidation                 = errs.ErrValidation
	ErrUnauthorized               = errs.ErrUnauthorized
	ErrForbidden                  = errs.ErrForbidden
	ErrTooManyAttempts            = errs.ErrTooManyAttempts
	Err2FAEncryptionNotConfigured = errs.Err2FAEncryptionNotConfigured
	ErrEncryptionNotConfigured    = errs.ErrEncryptionNotConfigured
	ErrSprintsDisabled            = errors.New("sprints are disabled for this project")
	ErrSnapshotSuperseded         = errors.New("calendar snapshot configuration changed")
	ErrOIDCSignupDomainNotAllowed = errors.New("OIDC signup email domain is not allowed")
	ErrServiceAccountRestricted   = errs.ErrServiceAccountRestricted
)

const (
	DefaultColumnBacklog    = "backlog"
	DefaultColumnNotStarted = "not_started"
	DefaultColumnDoing      = "doing"
	DefaultColumnTesting    = "testing"
	DefaultColumnDone       = "done"
)

// Deprecated compatibility model kept for import/export transitions.
type Status int

const (
	StatusBacklog    Status = 0
	StatusNotStarted Status = 1
	StatusInProgress Status = 2
	StatusTesting    Status = 3
	StatusDone       Status = 4
)

func (s Status) String() string {
	switch s {
	case StatusBacklog:
		return "BACKLOG"
	case StatusNotStarted:
		return "NOT_STARTED"
	case StatusInProgress:
		return "IN_PROGRESS"
	case StatusTesting:
		return "TESTING"
	case StatusDone:
		return "DONE"
	default:
		return "UNKNOWN"
	}
}

func ParseStatus(v string) (Status, bool) {
	switch v {
	case "BACKLOG":
		return StatusBacklog, true
	case "NOT_STARTED":
		return StatusNotStarted, true
	case "IN_PROGRESS":
		return StatusInProgress, true
	case "TESTING":
		return StatusTesting, true
	case "DONE":
		return StatusDone, true
	default:
		return 0, false
	}
}

// StatusToColumnKey maps Status (legacy int) to column_key (persisted representation).
// Used for import/export compatibility with the column_key schema.
func StatusToColumnKey(s Status) string {
	switch s {
	case StatusBacklog:
		return DefaultColumnBacklog
	case StatusNotStarted:
		return DefaultColumnNotStarted
	case StatusInProgress:
		return DefaultColumnDoing
	case StatusTesting:
		return DefaultColumnTesting
	case StatusDone:
		return DefaultColumnDone
	default:
		return DefaultColumnBacklog
	}
}

// WorkflowColumn defines one ordered workflow lane for a project.
type WorkflowColumn struct {
	ID        int64
	ProjectID int64
	Key       string
	Name      string
	Color     string
	Position  int
	IsDone    bool
	System    bool
}

// PriorityTier defines one ordered, per-project priority level for todos.
type PriorityTier struct {
	ID        int64
	ProjectID int64
	Key       string
	Name      string
	Color     string
	Position  int
}

// SprintFilter represents the sprint filter for board queries.
// Mode:
// - "none" = no filter
// - "scheduled" = sprint_id IS NOT NULL
// - "sprint" = filter by internal SprintID
// - "sprint_number" = filter by project-local sprint number
// - "unscheduled" = sprint_id IS NULL
type SprintFilter struct {
	Mode         string // "none" | "scheduled" | "sprint" | "sprint_number" | "unscheduled"
	SprintID     int64  // only when Mode == "sprint"
	SprintNumber int64  // only when Mode == "sprint_number"
}

type assigneeFilterMode uint8

const (
	assigneeFilterNone assigneeFilterMode = iota
	assigneeFilterUnassigned
	assigneeFilterUser
)

// AssigneeFilter represents a validated board assignee filter.
//
// Its zero value applies no assignee filter. The internal fields deliberately
// remain opaque so callers must use ParseAssigneeFilter and cannot construct an
// invalid mode or non-positive user filter.
type AssigneeFilter struct {
	mode   assigneeFilterMode
	userID int64
}

type priorityFilterMode uint8

const (
	priorityFilterNone priorityFilterMode = iota
	priorityFilterNoPriority
	priorityFilterKey
)

// PriorityFilter represents a validated board priority filter.
//
// Its zero value applies no priority filter. The internal fields deliberately
// remain opaque so callers must use ParsePriorityFilter and cannot construct an
// invalid mode.
type PriorityFilter struct {
	mode priorityFilterMode
	key  string
}

// SortOrder represents the board todo ordering within each lane.
//
// The zero value (SortOrderDefault) preserves today's manual drag-rank order
// ("t.rank ASC, t.id ASC"). SortOrderNewest/SortOrderOldest order by
// created_at; SortOrderDue orders dated todos chronologically and undated todos
// last. Ties break on id to keep pagination stable.
type SortOrder string

const (
	SortOrderDefault SortOrder = ""
	SortOrderNewest  SortOrder = "newest"
	SortOrderOldest  SortOrder = "oldest"
	SortOrderDue     SortOrder = "due"
)

// ProjectContext bundles project, role, and auth state computed once per request.
// Pass to GetBoard, GetBoardPaged, listTagCounts to avoid redundant project/auth queries.
type ProjectContext struct {
	Project     Project
	Role        ProjectRole
	AuthEnabled bool
}

type Project struct {
	ID                   int64
	Name                 string
	Image                *string // Base64 encoded image data URL
	DominantColor        string
	EstimationMode       string
	DefaultSprintWeeks   int
	SprintsEnabled       bool
	Slug                 string
	PublicViewingEnabled bool
	OwnerUserID          *int64 // NULL for unowned boards (Temporary and Anonymous Boards); set for Durable Projects
	// CreatorUserID represents who created the project at creation time.
	// This is immutable historical metadata, not a general permission source.
	// - NULL for Anonymous Boards (created without an authenticated user)
	// - Set for Temporary Boards (created by a signed-in user in Full Mode)
	// - Once project sharing exists, the creator will be inserted as initial project maintainer
	// - Do not use creator_user_id as a general authorization source; use project_members instead.
	//   The ONLY exception is Temporary Board claiming (the Temporary -> Durable Project
	//   conversion in ClaimTemporaryBoard): Temporary Board access does not depend on
	//   ownership or membership, so the recorded creator authorizes the one-time conversion.
	//   After conversion, access is governed by owner_user_id and project_members.
	CreatorUserID  *int64
	LastActivityAt time.Time  // NOT NULL in DB
	ExpiresAt      *time.Time // NULL for Durable Projects; set for Temporary and Anonymous Boards
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// ProjectMember represents a project membership
type ProjectMember struct {
	UserID    int64
	Email     string
	Name      string
	Image     *string // User avatar (base64 data URL), same as users.image
	IsService bool
	Role      ProjectRole
	CreatedAt time.Time
}

// ProjectListEntry is a project with the current user's role for list responses.
// Used by ListProjects so the UI can hide Delete/Rename for non-maintainers.
type ProjectListEntry struct {
	Project Project
	Role    ProjectRole
}

// ProjectSummary is a lightweight project list projection. It deliberately
// excludes presentation and ownership fields that summary consumers do not
// need, most notably the potentially large project image.
type ProjectSummary struct {
	ID                 int64
	Slug               string
	Name               string
	DominantColor      string
	DefaultSprintWeeks int
	ExpiresAt          *time.Time
	CreatedAt          time.Time
	UpdatedAt          time.Time
	Role               ProjectRole
}

// SystemRole represents a user's system-wide role (Owner, Admin, User).
// System roles govern system-level permissions (user management, admin APIs).
// System roles are completely separate from ProjectRole and do not grant
// project-level permissions. Project permissions are governed by project_members.
type SystemRole string

const (
	SystemRoleOwner SystemRole = "owner"
	SystemRoleAdmin SystemRole = "admin"
	SystemRoleUser  SystemRole = "user"
	SystemRoleGuest SystemRole = "guest"
)

func (r SystemRole) String() string {
	return string(r)
}

func ParseSystemRole(v string) (SystemRole, bool) {
	switch v {
	case "owner":
		return SystemRoleOwner, true
	case "admin":
		return SystemRoleAdmin, true
	case "user":
		return SystemRoleUser, true
	case "guest":
		return SystemRoleGuest, true
	default:
		return "", false
	}
}

type User struct {
	ID int64
	// PublicID is the user's permanent UUID (users.public_id, migration 076). Unlike ID, which
	// SQLite may reuse after a delete, it is never reassigned, so external integrations key on it.
	// Only GetUser loads it; other loaders leave it empty.
	PublicID         string
	Email            string
	Name             string
	Image            *string // Base64 data URL, same as project image
	IsBootstrap      bool    // Deprecated for authorization; kept for bootstrap initialization only
	SystemRole       SystemRole
	CreatedAt        time.Time
	TwoFactorEnabled bool // Store-only: use IsTwoFactorActive() for "is 2FA on?"
	HasLocalPassword bool
	OIDCLinked       bool // Linked to the currently configured issuer.
	// HasAnyOIDCIdentity is internal account state. API serializers deliberately omit it.
	HasAnyOIDCIdentity bool
	// IsService marks a non-interactive service account (users.is_service, migration 080). It is
	// unrelated to APITokenMeta.IsService, which marks an automation token owned by a human.
	IsService bool
	// AutoJoinRole is the role a service account joins every durable project with
	// (service_account_auto_join, migration 104); empty when the option is off. Only
	// ListServiceAccounts loads it.
	AutoJoinRole ProjectRole
	// two_factor_secret_enc is never loaded into User. Fetched only in GetUserTwoFactorSecret when verifying TOTP.
}

// IsTwoFactorActive returns true when 2FA is enabled. Use this for all "is 2FA on?" checks.
// Invariant: enabling sets both two_factor_enabled and two_factor_secret_enc; disabling clears both.
func (u User) IsTwoFactorActive() bool {
	return u.TwoFactorEnabled
}

type Todo struct {
	ID        int64
	ProjectID int64
	// LocalID is a project-scoped, user-facing todo number (1-based, monotonically increasing, write-once).
	LocalID          int64
	Title            string
	Body             string
	Status           Status
	ColumnKey        string
	Rank             int64
	EstimationPoints *int64
	AssigneeUserID   *int64
	// CreatedByUserID is historical attribution, not current membership or authorization. It is set at creation and can only be reassigned by a project maintainer (UpdateTodoInput.CreatedByUserIDPresent).
	// It is NULL for unauthenticated creation, pre-migration rows, and deleted creators.
	CreatedByUserID *int64
	SprintID        *int64 // NULL = backlog; non-NULL = in that sprint
	PriorityKey     *string
	Tags            []string
	CreatedAt       time.Time
	UpdatedAt       time.Time
	DoneAt          *time.Time // Last completion time (Unix ms). Set on transition into DONE; never cleared on reopen.
	ArchivedAt      *time.Time // Orthogonal archival timestamp; NULL means active.
	DueAt           *time.Time // Optional deadline; NULL means no due date.
	// CustomFields holds the todo's custom field values by field key; nil when none are set.
	CustomFields CustomFieldValues
	// DueRemindedAt records when the "due soon" reminder fired for the current DueAt.
	// It is reset whenever DueAt changes. Internal bookkeeping, never projected to clients.
	DueRemindedAt *time.Time `json:"-"`

	// AssignmentChanged is set when this mutation changed assignee handling: CreateTodo (initial assignee on create)
	// or UpdateTodo (assignee field changed). Not persisted; used by callers to gate SSE emissions.
	AssignmentChanged bool `json:"-"`
	// MaterialChanged is transaction-authoritative mutation metadata. It ignores
	// bookkeeping timestamps and is not persisted or projected to clients.
	MaterialChanged bool `json:"-"`
	// CreatorChanged and OtherMaterialChanged distinguish creator-only corrections
	// from combined and ordinary mutations. They are not persisted or projected.
	CreatorChanged       bool `json:"-"`
	OtherMaterialChanged bool `json:"-"`
	// PublicProjectionChanged is transaction-authoritative mutation metadata for
	// deciding whether public-board consumers need an invalidation. Private-only
	// fields such as assignee and due date do not set it.
	PublicProjectionChanged bool `json:"-"`
	// MoveFromColumnName and MoveToColumnName are transient mutation metadata.
	// MoveTodo populates them from the workflow columns it already validates in
	// the authoritative transaction; they are never persisted or projected.
	MoveFromColumnName string `json:"-"`
	MoveToColumnName   string `json:"-"`
}

type TodoCreatorNotificationFacts struct {
	ProjectID       int64
	ProjectName     string
	ProjectSlug     string
	DurableProject  bool
	RecipientRole   ProjectRole
	TodoID          int64
	TodoProjectID   int64
	TodoLocalID     int64
	CreatedByUserID *int64
}

// Sprint time terminology (see Sprint struct in sprints.go):
// - planned_start_at / planned_end_at: user-planned schedule, never overwritten by lifecycle transitions.
// - started_at: actual activation timestamp (PLANNED -> ACTIVE).
// - closed_at: actual closure timestamp (ACTIVE -> CLOSED).

const EstimationModeModifiedFibonacci = "MODIFIED_FIBONACCI"

// TodoLinkTarget holds minimal todo info for link API responses.
type TodoLinkTarget struct {
	LocalID    int64
	Title      string
	LinkType   string
	ArchivedAt *time.Time
}

type TagCount struct {
	// TagID is the backing row id for a board-scoped group. It is 0 for a grouped
	// personal label, which has no single representative row (it may be backed by
	// multiple user-owned rows sharing the same canonical name).
	TagID int64
	Name  string
	Count int
	Color *string // Hex color code (e.g., "#FF5733"), nil if no custom color
	// LastActiveAt is the latest updated_at among non-archived todos that
	// currently carry this logical tag. It is nil for zero-active selections.
	LastActiveAt *time.Time
	// CanDeleteMine is true when the viewer owns at least one backing personal row.
	// The action is "delete my personal tag", which is global to that user.
	CanDeleteMine bool
	// CanDeleteProject is true for a board-scoped group when the viewer is
	// maintainer or above. The action deletes the board's tag for everyone.
	CanDeleteProject bool
	// CanUpdateColor is true when the viewer may change this entry's color through
	// the surfaces that address it. On durable projects a board-scoped entry
	// (real TagID) requires Maintainer+ for the shared tags.color update; a
	// grouped personal label is always updatable as a per-viewer preference.
	// Temporary boards keep the previous row-level behavior (always true).
	CanUpdateColor bool
}

// DeleteScope returns the wire value describing which delete operation, if any,
// the viewer may perform on this grouped tag: "mine", "project", or "none".
// A personal-label group is never "project" (see tags_deleteProject), so callers
// must not infer project deletion from a personal group.
func (tc TagCount) DeleteScope() string {
	if tc.CanDeleteProject {
		return "project"
	}
	if tc.CanDeleteMine {
		return "mine"
	}
	return "none"
}

// LaneMeta holds pagination info for a board lane. NextCursor is "rank:id" (DB id); empty when !HasMore.
// TotalCount is the total number of todos in the lane (with same tag/search filters); 0 when not set.
type LaneMeta struct {
	HasMore    bool
	NextCursor string
	TotalCount int
}

type Mode string

const (
	ModeFull      Mode = "full"
	ModeAnonymous Mode = "anonymous"
)

func (m Mode) String() string {
	return string(m)
}

func ParseMode(s string) (Mode, bool) {
	switch s {
	case "full":
		return ModeFull, true
	case "anonymous":
		return ModeAnonymous, true
	default:
		return "", false
	}
}

// ProjectRole represents a user's role within a specific project.
// This is distinct from SystemRole (owner/admin/user) which applies system-wide.
//
// IMPORTANT: System roles (Owner, Admin, User) and project roles are completely separate.
// A user's system role does not grant project permissions. Project permissions are
// governed by project_members table entries.
//
// Current roles (in use):
//   - RoleOwner: Deprecated (Phase 2); maps to Maintainer; kept for ParseProjectRole compat
//   - RoleMaintainer: Project authority role (used in project_members)
//   - RoleContributor: Project contributor role; canonical write role (Editor deprecated)
//   - RoleViewer: Project viewer role (used in project_members)
//   - RoleEditor: Deprecated; merged into Contributor (Phase 1); kept for ParseProjectRole
//
// Once project sharing is implemented, the creator will be inserted as the initial
// project maintainer. Project roles will govern all project-level permissions.
type ProjectRole string

const (
	RoleOwner       ProjectRole = "owner"       // Deprecated: Phase 2 - maps to Maintainer; kept for ParseProjectRole compat
	RoleEditor      ProjectRole = "editor"      // Deprecated: merged into Contributor; kept for ParseProjectRole
	RoleViewer      ProjectRole = "viewer"      // Legacy: used in project_members
	RoleMaintainer  ProjectRole = "maintainer"  // Project authority role
	RoleContributor ProjectRole = "contributor" // Canonical write role (Editor deprecated)
)

var validProjectRoleSet = map[ProjectRole]struct{}{
	RoleViewer:      {},
	RoleContributor: {},
	RoleMaintainer:  {},
}

func IsValidProjectRole(r ProjectRole) bool {
	_, ok := validProjectRoleSet[r]
	return ok
}

func (r ProjectRole) String() string {
	return string(r)
}

func ParseProjectRole(s string) (ProjectRole, bool) {
	switch s {
	case "owner":
		return RoleMaintainer, true // Deprecated: owner maps to maintainer (Phase 2)
	case "editor":
		return RoleEditor, true
	case "viewer":
		return RoleViewer, true
	case "maintainer":
		return RoleMaintainer, true
	case "contributor":
		return RoleContributor, true
	default:
		return "", false
	}
}

// Rank returns the permission rank for a project role.
// Higher rank means greater authority.
//
// Hierarchy:
// viewer < contributor < maintainer (editor deprecated, same rank as contributor; owner deprecated, same rank as maintainer)
// Unknown/empty roles have rank 0.
func (r ProjectRole) Rank() int {
	switch r {
	case RoleViewer:
		return 1
	case RoleEditor, RoleContributor:
		return 2
	case RoleMaintainer, RoleOwner:
		return 3
	default:
		return 0
	}
}

// HasMinimumRole reports whether role r has at least the required role
// according to Rank() ordering.
func (r ProjectRole) HasMinimumRole(required ProjectRole) bool {
	return r.Rank() >= required.Rank()
}
