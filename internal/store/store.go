package store

import (
	"context"
	"database/sql"
)

// TodoAssignedMutationFacts are transaction-authoritative facts available only
// to in-process consumers of the existing assignment publication. They are not
// part of the public todo.assigned event payload.
type TodoAssignedMutationFacts struct {
	CreatedByUserID         *int64 `json:"-"`
	DurableProject          bool   `json:"-"`
	PublicProjectionChanged bool   `json:"-"`
}

// TodoAssignedFunc is called after a successful commit when a todo's assignee changes.
// projectSlug and facts come from rows already loaded in the same write transaction.
type TodoAssignedFunc func(ctx context.Context, projectID, todoID, localID int64, title, projectSlug, activityReason string, from, to *int64, actorUserID int64, facts TodoAssignedMutationFacts)

type Store struct {
	db                     *sql.DB
	encryptionKey          []byte // 32-byte key for TOTP secret encryption; nil if 2FA encryption disabled
	configuredOIDCIssuer   string
	todoAssignedPublisher  TodoAssignedFunc
	todoLifecyclePublisher TodoLifecycleFunc
	assetBudgets           AssetBudgets
	maxImportProjects      int
	maxImportTodos         int
	instanceAuditEnabled   bool
	drawingsDisabled       bool
}

type StoreOptions struct {
	EncryptionKey        []byte // Base64-decoded 32-byte key for AES-256-GCM; nil or empty to disable 2FA encryption
	ConfiguredOIDCIssuer string // Canonical active issuer; empty means no currently usable SSO provider.
	AssetBudgets         AssetBudgets
	InstanceAuditEnabled bool
	DrawingsDisabled     bool
}

// AssetBudgets caps combined committed inline-image and attachment bytes per project and per
// instance. The historical name is retained for configuration compatibility. Zero disables a budget.
type AssetBudgets struct {
	ProjectBytes  int64
	InstanceBytes int64
}

const (
	DefaultMaxImportProjects = 20
	DefaultMaxImportTodos    = 2000
)

func New(db *sql.DB, opts *StoreOptions) *Store {
	s := &Store{
		db:                db,
		maxImportProjects: DefaultMaxImportProjects,
		maxImportTodos:    DefaultMaxImportTodos,
	}
	if opts != nil && len(opts.EncryptionKey) == 32 {
		s.encryptionKey = opts.EncryptionKey
	}
	if opts != nil {
		s.configuredOIDCIssuer = opts.ConfiguredOIDCIssuer
		s.assetBudgets = opts.AssetBudgets
		s.instanceAuditEnabled = opts.InstanceAuditEnabled
		s.drawingsDisabled = opts.DrawingsDisabled
	}
	return s
}

func (s *Store) SetTodoAssignedPublisher(fn TodoAssignedFunc) {
	s.todoAssignedPublisher = fn
}

// SetImportWorkLimits overrides the always-on import record ceilings. Non-positive
// values keep the current (default) ceilings; they cannot disable the guard.
func (s *Store) SetImportWorkLimits(projects, todos int) {
	if projects > 0 {
		s.maxImportProjects = projects
	}
	if todos > 0 {
		s.maxImportTodos = todos
	}
}

func (s *Store) Health(ctx context.Context) error {
	return s.db.PingContext(ctx)
}
