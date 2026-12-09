package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	boardapp "scrumboy/internal/application/board"
	customfieldapp "scrumboy/internal/application/customfield"
	membershipapp "scrumboy/internal/application/membership"
	priorityapp "scrumboy/internal/application/priority"
	projectapp "scrumboy/internal/application/project"
	sprintapp "scrumboy/internal/application/sprint"
	tagapp "scrumboy/internal/application/tag"
	todoapp "scrumboy/internal/application/todo"
	todolinkapp "scrumboy/internal/application/todolink"
	useradminapp "scrumboy/internal/application/useradmin"
	workflowapp "scrumboy/internal/application/workflow"
	"scrumboy/internal/httpapi/ratelimit"
	"scrumboy/internal/publicorigin"
	"scrumboy/internal/store"
)

type storeAPI interface {
	CountUsers(ctx context.Context) (int, error)
	GetUserBySessionToken(ctx context.Context, token string) (store.User, error)
	GetUserByAPIToken(ctx context.Context, rawToken string) (store.User, error)
	GetUserByOAuthAccessToken(ctx context.Context, rawToken, expectedResource string) (store.User, error)
	GetProjectBySlug(ctx context.Context, slug string) (store.Project, error)
	ListProjectSummaries(ctx context.Context, limit int, cursor *string) ([]store.ProjectSummary, *string, error)
	projectapp.ProjectCreationStore
	projectapp.ProjectAccessStore
	projectapp.ProjectManageAuthorizationStore
	projectapp.ProjectPatchMutationStore
	projectapp.ProjectByIDReadStore
	projectapp.ProjectDeletionStore
	todoapp.MCPMoveAccessStore
	todoapp.CreateStore
	todoapp.MCPMoveLookupStore
	SearchTodosForLinkPicker(ctx context.Context, projectID int64, q string, limit int, excludeLocalIDs []int64, mode store.Mode) ([]store.TodoLinkTarget, error)
	todolinkapp.MutationStore
	todolinkapp.LinkReadStore
	todoapp.UpdateStore
	todoapp.CompletedTodoCountStore
	DeleteTodoByLocalID(ctx context.Context, projectID, localID int64, mode store.Mode) error
	ArchiveTodosByLocalID(ctx context.Context, projectID int64, localIDs []int64, mode store.Mode) (store.TodoArchiveBatchResult, error)
	RestoreTodosByLocalID(ctx context.Context, projectID int64, localIDs []int64, mode store.Mode) (store.TodoArchiveBatchResult, error)
	ListArchivedTodos(ctx context.Context, projectID int64, limit int, afterArchivedAtMs, afterID *int64, mode store.Mode) ([]store.Todo, string, bool, error)
	todoapp.MoveStore
	todoapp.MCPMoveLaneStore
	ListSprintsWithTodoCount(ctx context.Context, projectID int64) ([]store.SprintWithTodoCount, error)
	CountUnscheduledTodos(ctx context.Context, projectID int64) (int64, error)
	sprintapp.DefinitionStore
	sprintapp.TransitionStore
	sprintapp.DeletionStore
	GetSprintByID(ctx context.Context, sprintID int64) (store.Sprint, error)
	GetActiveSprintByProjectID(ctx context.Context, projectID int64) (*store.Sprint, error)
	GetProjectRole(ctx context.Context, projectID int64, userID int64) (store.ProjectRole, error)
	ListTagCounts(ctx context.Context, pc *store.ProjectContext) ([]store.TagCount, error)
	ListUserTags(ctx context.Context, userID int64) ([]store.TagWithColor, error)
	UpdateTagColor(ctx context.Context, viewerUserID *int64, tagID int64, color *string) error
	UpdateTagColorForDurableProjectByID(ctx context.Context, projectID int64, viewerUserID int64, tagID int64, color *string) error
	UpdateTagColorForTemporaryBoard(ctx context.Context, projectID int64, viewerUserID *int64, tagID int64, color *string) error
	SetViewerTagColorByName(ctx context.Context, projectID int64, viewerUserID int64, name string, color *string) error
	DeleteTag(ctx context.Context, userID int64, tagID int64, isAnonymousBoard bool) error
	GetProjectScopedTagByID(ctx context.Context, projectID, tagID int64) (store.TagWithColor, error)
	ListProjectMembers(ctx context.Context, projectID int64, userID int64) ([]store.ProjectMember, error)
	ListAvailableUsersForProject(ctx context.Context, requesterID, projectID int64) ([]store.User, error)
	membershipapp.MutationStore
	GetProjectWorkflow(ctx context.Context, projectID int64) ([]store.WorkflowColumn, error)
	workflowapp.MutationStore
	priorityapp.MutationStore
	customfieldapp.MutationStore
	customfieldapp.MCPAccessStore
	GetProjectPriorities(ctx context.Context, projectID int64) ([]store.PriorityTier, error)
	ListProjectCustomFields(ctx context.Context, projectID int64) ([]store.CustomField, error)
	CountTodosForBoardLane(ctx context.Context, projectID int64, columnKey string, tagFilters []string, searchFilter string, assigneeFilter store.AssigneeFilter, priorityFilter store.PriorityFilter, sprintFilter store.SprintFilter) (int, error)
	UpdateBoardActivity(ctx context.Context, projectID int64) error
	GetDashboardSummary(ctx context.Context, userID int64, timezone string) (store.DashboardSummary, error)
	ListDashboardTodos(ctx context.Context, userID int64, limit int, cursor *string, sort string) ([]store.DashboardTodo, *string, error)
	GetRealBurndown(ctx context.Context, projectID int64, mode store.Mode) ([]store.RealBurndownPoint, error)
	GetRealBurndownForSprint(ctx context.Context, projectID, sprintID int64, mode store.Mode) ([]store.RealBurndownPoint, error)
	GetBacklogSize(ctx context.Context, projectID int64, mode store.Mode) ([]store.BurndownPoint, error)
	ListUsers(ctx context.Context, requesterID int64) ([]store.User, error)
	UpdateUserProfile(ctx context.Context, requesterID, targetUserID int64, name, email *string) error
	CreateServiceAccount(ctx context.Context, requesterID int64, name string) (store.User, error)
	ListServiceAccounts(ctx context.Context, requesterID int64, limit int, cursor *string) ([]store.User, *string, error)
	DeleteServiceAccount(ctx context.Context, requesterID, targetUserID int64) error
	SetServiceAccountAutoJoin(ctx context.Context, requesterID, serviceUserID int64, role *store.ProjectRole) (store.ServiceAccountAutoJoinResult, error)
	BackfillServiceAccountProjects(ctx context.Context, requesterID, serviceUserID int64, role store.ProjectRole) (store.ServiceAccountBackfillResult, error)
	CreateServiceAccountToken(ctx context.Context, requesterID, serviceUserID int64, name *string) (int64, string, time.Time, error)
	ListServiceAccountTokens(ctx context.Context, requesterID, serviceUserID int64, limit int, beforeID int64) ([]store.APITokenMeta, *int64, error)
	RevokeServiceAccountToken(ctx context.Context, requesterID, tokenID int64) error
	CreateWebhook(ctx context.Context, actorUserID int64, input store.CreateWebhookInput) (store.Webhook, error)
	ListProjectWebhooks(ctx context.Context, actorUserID, projectID int64, limit int, beforeID int64) ([]store.Webhook, *int64, error)
	DeleteProjectWebhook(ctx context.Context, actorUserID, projectID, webhookID int64) error
	ListProjectIntegrationResources(ctx context.Context, actorID, projectID int64) ([]store.IntegrationResource, error)
	ListTodoIntegrationResources(ctx context.Context, actorID, projectID, localID int64) ([]store.IntegrationResource, error)
	LinkTodoIntegrationResource(ctx context.Context, actorID, projectID, localID, resourceID int64) error
	UnlinkTodoIntegrationResource(ctx context.Context, actorID, projectID, localID, resourceID int64) error
	GetUser(ctx context.Context, userID int64) (store.User, error)
	useradminapp.UserRoleMutationStore
	useradminapp.UserDeletionStore
}

type Options struct {
	Mode         string
	PublicOrigin *publicorigin.Resolver
	Logger       *log.Logger
	// AssetFiles removes a deleted project's image files after the deletion commits (optional).
	AssetFiles projectapp.AssetFileRemover
	// AttachmentFiles removes project attachments after deletion commits (optional).
	AttachmentFiles projectapp.AttachmentFileRemover
}

// MutationAdmitter is invoked after slug access succeeds and before an MCP
// mutation on an expiring board. A nil admitter skips throttling.
type MutationAdmitter func(ctx context.Context, project store.Project) error

type Adapter struct {
	store                storeAPI
	boardReads           *boardapp.MCPBoardReadService
	projectCreations     *projectapp.MCPDurableCreationService
	projectUpdates       *projectapp.MCPUpdateService
	projectDeletions     *projectapp.MCPDeletionService
	todoCreates          *todoapp.MCPCreateService
	todoDeletes          *todoapp.MCPDeleteService
	todoMoves            *todoapp.MCPMoveService
	todoUpdates          *todoapp.MCPUpdateService
	todoCompletionCounts *todoapp.MCPCompletionCountService
	todoArchival         *todoapp.MCPArchiveService
	todoLinkMutations    *todolinkapp.MCPMutationService
	workflowMutations    *workflowapp.MCPMutationService
	priorityMutations    *priorityapp.MCPMutationService
	customFieldMutations *customfieldapp.MCPService
	membershipMutations  *membershipapp.MCPMutationService
	sprintDefinitions    *sprintapp.MCPDefinitionService
	sprintLifecycle      *sprintapp.MCPLifecycleService
	sprintDeletions      *sprintapp.MCPDeletionService
	tagColors            *tagapp.MCPColorService
	tagDeletions         *tagapp.MCPDeletionService
	userRoleMutations    *useradminapp.MCPRoleService
	userDeletions        *useradminapp.MCPDeletionService
	mode                 string
	tools                toolRegistry
	publicOrigin         *publicorigin.Resolver
	logger               *log.Logger
	creatorRequestsBound bool
	admitMutation        MutationAdmitter
}

func New(st storeAPI, opts Options) *Adapter {
	mode := opts.Mode
	if mode != "full" && mode != "anonymous" {
		mode = "full"
	}
	resolver := opts.PublicOrigin
	if resolver == nil {
		resolver = publicorigin.New("", false)
	}
	logger := opts.Logger
	if logger == nil {
		logger = log.New(io.Discard, "", 0)
	}

	a := &Adapter{
		store: st,
		boardReads: boardapp.NewMCPBoardReadService(boardapp.MCPBoardReadServiceDependencies{
			Access:   st,
			Sprints:  st,
			Workflow: st,
			Lanes:    st,
			Activity: st,
			ReportActivityRefreshFailure: func(_ context.Context, projectID int64, err error) {
				logger.Printf("mcp: board activity refresh failed project_id=%d: %v", projectID, err)
			},
		}),
		projectCreations: projectapp.NewMCPDurableCreationService(st),
		projectUpdates: projectapp.NewMCPUpdateService(projectapp.MCPUpdateServiceDependencies{
			Access:   st,
			Manage:   st,
			Patches:  st,
			Projects: st,
		}),
		projectDeletions: projectapp.NewMCPDeletionService(projectapp.MCPDeletionServiceDependencies{
			Access:          st,
			Manage:          st,
			Projects:        st,
			AssetFiles:      opts.AssetFiles,
			AttachmentFiles: opts.AttachmentFiles,
		}),
		todoCreates: todoapp.NewMCPCreateService(todoapp.MCPCreateServiceDependencies{
			Access: st,
			Lookup: st,
			Create: st,
		}),
		todoDeletes: todoapp.NewMCPDeleteService(todoapp.MCPDeleteServiceDependencies{
			Access: st,
			Delete: st,
		}),
		todoCompletionCounts: todoapp.NewMCPCompletionCountService(todoapp.MCPCompletionCountServiceDependencies{
			Access: st,
			Counts: st,
		}),
		todoArchival: todoapp.NewMCPArchiveService(todoapp.MCPArchiveServiceDependencies{
			Access:  st,
			Archive: st,
			Reads:   st,
		}),
		todoLinkMutations: todolinkapp.NewMCPMutationService(todolinkapp.MCPMutationServiceDependencies{
			Access:    st,
			Sources:   st,
			Mutations: st,
			Links:     st,
		}),
		workflowMutations: workflowapp.NewMCPMutationService(workflowapp.MCPMutationServiceDependencies{
			Access:    st,
			Mutations: st,
			Workflow:  st,
		}),
		priorityMutations: priorityapp.NewMCPMutationService(priorityapp.MCPMutationServiceDependencies{
			Access: st, Mutations: st, Priority: st,
		}),
		customFieldMutations: customfieldapp.NewMCPService(st, st),
		membershipMutations: membershipapp.NewMCPMutationService(membershipapp.MCPMutationServiceDependencies{
			Access:    st,
			Mutations: st,
			Members:   st,
		}),
		sprintDefinitions: sprintapp.NewMCPDefinitionService(sprintapp.MCPDefinitionServiceDependencies{
			Access:      st,
			Roles:       st,
			Definitions: st,
			Sprints:     st,
		}),
		sprintLifecycle: sprintapp.NewMCPLifecycleService(sprintapp.MCPLifecycleServiceDependencies{
			Access:      st,
			Roles:       st,
			Sprints:     st,
			Transitions: st,
		}),
		sprintDeletions: sprintapp.NewMCPDeletionService(sprintapp.MCPDeletionServiceDependencies{
			Access:    st,
			Roles:     st,
			Sprints:   st,
			Deletions: st,
		}),
		tagColors: tagapp.NewMCPColorService(tagapp.MCPColorServiceDependencies{
			Access:           st,
			MineRead:         st,
			ProjectRead:      st,
			MineColor:        st,
			DurableIDColor:   st,
			TemporaryIDColor: st,
			DurableNameColor: st,
		}),
		tagDeletions: tagapp.NewMCPDeletionService(tagapp.MCPDeletionServiceDependencies{
			Access:        st,
			MineRead:      st,
			ProjectScoped: st,
			Rows:          st,
		}),
		userRoleMutations: useradminapp.NewMCPRoleService(useradminapp.MCPRoleServiceDependencies{
			RequesterRead:  st,
			Mutations:      st,
			ProjectionRead: st,
		}),
		userDeletions: useradminapp.NewMCPDeletionService(useradminapp.MCPDeletionServiceDependencies{
			RequesterRead: st,
			Deletions:     st,
		}),
		mode:         mode,
		tools:        make(toolRegistry),
		publicOrigin: resolver,
		logger:       logger,
	}
	a.configureTodoMutationServices(nil)
	a.registerTools()
	return a
}

// BindCreatorNotificationRequestPublisher completes the MCP todo-mutation
// composition before serving begins. httpapi.NewServer calls it exactly once
// before returning. It is intentionally not a runtime reconfiguration API.
func (a *Adapter) BindCreatorNotificationRequestPublisher(publisher todoapp.CreatorNotificationRequestPublisher) {
	if publisher == nil {
		panic("mcp: nil creator notification request publisher")
	}
	if a.creatorRequestsBound {
		panic("mcp: creator notification request publisher already bound")
	}
	a.configureTodoMutationServices(publisher)
	a.creatorRequestsBound = true
}

// AuthenticateBearerRequest resolves the actor behind an Authorization: Bearer credential (static
// API token or OAuth access token bound to the MCP resource) for routes under /mcp/ that are
// served outside the adapter, such as /mcp/assets/*. The session cookie is deliberately never
// consulted, so those routes cannot be driven cross-site with ambient browser credentials.
// ok is false (with a nil error) for a missing or invalid credential; err reports a store failure.
func (a *Adapter) AuthenticateBearerRequest(r *http.Request) (ctx context.Context, ok bool, err error) {
	if a.mode == "anonymous" {
		return r.Context(), false, nil
	}
	if isBearer, _ := parseBearerAuthorization(r.Header.Get("Authorization")); !isBearer {
		return r.Context(), false, nil
	}
	res := a.resolveRequestAuth(r, true)
	if res.Err != nil {
		return r.Context(), false, res.Err
	}
	if res.BearerAuthFailed || !res.Authenticated || res.SessionCookie {
		return r.Context(), false, nil
	}
	return res.Ctx, true, nil
}

// BindMutationAdmitter installs optional expiring-board mutation admission.
func (a *Adapter) BindMutationAdmitter(fn MutationAdmitter) {
	a.admitMutation = fn
}

func (a *Adapter) admitExpiringBoard(ctx context.Context, slug string) *adapterError {
	if a == nil || a.admitMutation == nil || strings.TrimSpace(slug) == "" {
		return nil
	}
	pc, err := a.store.GetProjectContextBySlug(ctx, slug, a.storeMode())
	if err != nil {
		// Do not fail-open: a lookup miss after Prepare is a race, not a reason
		// to skip admission. mapStoreError preserves the store's 401/403/404
		// mapping instead of converting it into RATE_LIMITED.
		return mapStoreError(err)
	}
	return a.admitExpiringProject(ctx, pc.Project)
}

func (a *Adapter) admitExpiringProject(ctx context.Context, project store.Project) *adapterError {
	if a == nil || a.admitMutation == nil {
		return nil
	}
	if project.ExpiresAt == nil {
		return nil
	}
	if err := a.admitMutation(ctx, project); err != nil {
		var rejected *ratelimit.Rejected
		if errors.As(err, &rejected) || errors.Is(err, ratelimit.ErrLimited) {
			return newAdapterError(http.StatusTooManyRequests, CodeRateLimited, "too many requests", nil)
		}
		return mapStoreError(err)
	}
	return nil
}

func (a *Adapter) configureTodoMutationServices(publisher todoapp.CreatorNotificationRequestPublisher) {
	a.todoMoves = todoapp.NewMCPMoveService(todoapp.MCPMoveServiceDependencies{
		Access:          a.store,
		Lookup:          a.store,
		Lanes:           a.store,
		Move:            a.store,
		CreatorRequests: publisher,
	})
	a.todoUpdates = todoapp.NewMCPUpdateService(todoapp.MCPUpdateServiceDependencies{
		Access:          a.store,
		Lookup:          a.store,
		Update:          a.store,
		CreatorRequests: publisher,
	})
}

func (a *Adapter) logAdapterError(transport, tool string, err *adapterError) {
	if err == nil || err.Code != CodeInternal {
		return
	}
	if err.Cause != nil {
		a.logger.Printf("mcp: internal error transport=%s tool=%s: %v", transport, tool, err.Cause)
		return
	}
	a.logger.Printf("mcp: internal error transport=%s tool=%s: %s", transport, tool, err.Message)
}

// parseBearerAuthorization parses Authorization: Bearer. The credential is the segment after the first
// ASCII space following "Bearer"; it is trimmed with strings.TrimSpace only (not the full header value).
// If the scheme is Bearer (case-insensitive), ok is true and credential is "" when missing/blank after trim.
// RFC 9110 expects at least one space between the scheme and token; a single run-on "Authorization:Bearer x"
// is therefore not treated as Bearer here (optional future leniency could accept it).
func parseBearerAuthorization(headerValue string) (ok bool, credential string) {
	v := strings.TrimSpace(headerValue)
	if v == "" {
		return false, ""
	}
	i := strings.IndexByte(v, ' ')
	if i < 0 {
		if strings.EqualFold(v, "Bearer") {
			return true, ""
		}
		return false, ""
	}
	if !strings.EqualFold(v[:i], "Bearer") {
		return false, ""
	}
	return true, strings.TrimSpace(v[i+1:])
}

// requestAuthResult is the outcome of MCP credential-to-actor resolution.
type requestAuthResult struct {
	Ctx              context.Context
	Authenticated    bool
	SessionCookie    bool
	BearerAuthFailed bool
	Err              error // non-nil store failure (caller should map to 500)
}

// resolveRequestAuth is the MCP credential-to-actor boundary.
// It establishes actor identity from bearer token or session cookie when
// present, but it does not authorize access to any specific resource. MCP
// tools may gate capability/UX early; store methods remain the authority for
// resource authorization.
func (a *Adapter) resolveRequestAuth(r *http.Request, allowOAuth bool) requestAuthResult {
	ctx := r.Context()

	// Anonymous mode intentionally establishes no actor, matching the HTTP API
	// boundary for anonymous deployments.
	if a.mode == "anonymous" {
		return requestAuthResult{Ctx: ctx}
	}

	isBearer, cred := parseBearerAuthorization(r.Header.Get("Authorization"))
	if isBearer {
		if cred == "" {
			return requestAuthResult{Ctx: ctx, BearerAuthFailed: true}
		}
		u, err := a.store.GetUserByAPIToken(ctx, cred)
		if allowOAuth && errors.Is(err, store.ErrNotFound) {
			// OAuth-issued access tokens (RFC 6749) live in a separate table
			// from manually-created API tokens; fall back to that lookup
			// before giving up. This never falls back to the session cookie.
			resource, resourceErr := a.publicOrigin.MCPResource(r)
			if resourceErr != nil {
				return requestAuthResult{Ctx: ctx, Err: resourceErr}
			}
			u, err = a.store.GetUserByOAuthAccessToken(ctx, cred, resource)
		}
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return requestAuthResult{Ctx: ctx, BearerAuthFailed: true}
			}
			return requestAuthResult{Ctx: ctx, Err: err}
		}
		ctx = store.WithUserID(ctx, u.ID)
		ctx = store.WithServiceIdentity(ctx, u.ID, u.IsService)
		ctx = store.WithUserEmail(ctx, u.Email)
		ctx = store.WithUserName(ctx, u.Name)
		return requestAuthResult{Ctx: ctx, Authenticated: true}
	}

	c, err := r.Cookie("scrumboy_session")
	if err != nil || c == nil || c.Value == "" {
		return requestAuthResult{Ctx: ctx}
	}

	u, err := a.store.GetUserBySessionToken(ctx, c.Value)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return requestAuthResult{Ctx: ctx}
		}
		return requestAuthResult{Ctx: ctx, Err: err}
	}

	ctx = store.WithUserID(ctx, u.ID)
	ctx = store.WithServiceIdentity(ctx, u.ID, u.IsService)
	ctx = store.WithUserEmail(ctx, u.Email)
	ctx = store.WithUserName(ctx, u.Name)
	return requestAuthResult{Ctx: ctx, Authenticated: true, SessionCookie: true}
}

// authState reports whether authenticated MCP tools are usable for this
// request. It is a transport/tool capability gate layered on top of
// resolveRequestAuth, not the source of truth for store-level authorization.
func (a *Adapter) authState(ctx context.Context) (authCapabilities, bool, *adapterError) {
	if a.mode == "anonymous" {
		reason := "server mode anonymous disables authenticated MCP tools"
		return authCapabilities{
			Mode:                     "disabled",
			Authenticated:            false,
			AuthenticatedToolsUsable: false,
			Reason:                   &reason,
		}, false, nil
	}

	n, err := a.store.CountUsers(ctx)
	if err != nil {
		return authCapabilities{}, false, newAdapterError(http.StatusInternalServerError, CodeInternal, "internal error", map[string]any{"detail": err.Error()})
	}

	_, authenticated := store.UserIDFromContext(ctx)
	bootstrapAvailable := n == 0
	authUsable := n > 0

	var reason *string
	if bootstrapAvailable {
		msg := "bootstrap required before authenticated MCP tools are available"
		reason = &msg
	}

	return authCapabilities{
		Mode:                     "sessionCookie",
		Authenticated:            authenticated,
		AuthenticatedToolsUsable: authUsable,
		Reason:                   reason,
		AuthMethods:              []string{"sessionCookie", "bearer"},
	}, bootstrapAvailable, nil
}

func (a *Adapter) implementedTools() []string {
	return []string{
		"system_getCapabilities",
		"me_get",
		"projects_list",
		"projects_create",
		"projects_update",
		"projects_delete",
		"todos_create",
		"todos_get",
		"todos_search",
		"todos_update",
		"todos_countCompleted",
		"todos_delete",
		"todos_archive",
		"todos_restore",
		"todos_listArchived",
		"todos_move",
		"todos_linksList",
		"todos_linkAdd",
		"todos_linkRemove",
		"integrations_resourcesList",
		"todos_externalLinksList",
		"todos_externalLinkAdd",
		"todos_externalLinkRemove",
		"sprints_list",
		"sprints_get",
		"sprints_getActive",
		"sprints_create",
		"sprints_activate",
		"sprints_close",
		"sprints_update",
		"sprints_delete",
		"tags_listProject",
		"tags_listMine",
		"tags_updateMineColor",
		"tags_deleteMine",
		"tags_updateProjectColor",
		"tags_deleteProject",
		"members_list",
		"members_listAvailable",
		"members_add",
		"members_updateRole",
		"members_remove",
		"board_get",
		"workflow_list",
		"workflow_create",
		"workflow_update",
		"workflow_delete",
		"priorities_list",
		"priorities_create",
		"priorities_update",
		"priorities_delete",
		"customFields_list",
		"customFields_create",
		"customFields_delete",
		"dashboard_getSummary",
		"dashboard_listTodos",
		"metrics_getBurndown",
		"metrics_getBacklogSize",
		"admin_listUsers",
		"admin_updateUserRole",
		"admin_updateUser",
		"admin_deleteUser",
		"admin_createServiceAccount",
		"admin_listServiceAccounts",
		"admin_deleteServiceAccount",
		"admin_setServiceAccountAutoJoin",
		"admin_backfillServiceAccountProjects",
		"admin_createServiceToken",
		"admin_listServiceTokens",
		"admin_revokeServiceToken",
		"webhooks_create",
		"webhooks_list",
		"webhooks_delete",
	}
}

func (a *Adapter) plannedTools() []string {
	return nil
}

func (a *Adapter) storeMode() store.Mode {
	mode, _ := store.ParseMode(a.mode)
	if mode == "" {
		return store.ModeFull
	}
	return mode
}

func decodeInput(input any, dst any) error {
	b, err := json.Marshal(input)
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	return nil
}

func normalizeColumnKey(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "":
		return ""
	case "backlog":
		return store.DefaultColumnBacklog
	case "not_started", "not-started":
		return store.DefaultColumnNotStarted
	case "doing", "in_progress", "in-progress":
		return store.DefaultColumnDoing
	case "testing":
		return store.DefaultColumnTesting
	case "done":
		return store.DefaultColumnDone
	default:
		return strings.ToLower(strings.TrimSpace(v))
	}
}
