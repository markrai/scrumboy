package httpapi

import (
	"context"
	"embed"
	"encoding/json"
	"io"
	"io/fs"
	"log"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"scrumboy/internal/abusepolicy"
	assetapp "scrumboy/internal/application/asset"
	attachmentapp "scrumboy/internal/application/attachment"
	backupimportapp "scrumboy/internal/application/backupimport"
	boardapp "scrumboy/internal/application/board"
	calendarapp "scrumboy/internal/application/calendar"
	customfieldapp "scrumboy/internal/application/customfield"
	membershipapp "scrumboy/internal/application/membership"
	priorityapp "scrumboy/internal/application/priority"
	projectapp "scrumboy/internal/application/project"
	projectsettingsapp "scrumboy/internal/application/projectsettings"
	publicboardapp "scrumboy/internal/application/publicboard"
	"scrumboy/internal/application/refresh"
	sprintapp "scrumboy/internal/application/sprint"
	tagapp "scrumboy/internal/application/tag"
	todoapp "scrumboy/internal/application/todo"
	todolinkapp "scrumboy/internal/application/todolink"
	useradminapp "scrumboy/internal/application/useradmin"
	wallapp "scrumboy/internal/application/wall"
	workflowapp "scrumboy/internal/application/workflow"
	"scrumboy/internal/assets/blobstore"
	attachmentblob "scrumboy/internal/attachments/blobstore"
	attachmentvalidation "scrumboy/internal/attachments/validation"
	"scrumboy/internal/backuparchive"
	"scrumboy/internal/config"
	"scrumboy/internal/eventbus"
	"scrumboy/internal/httpapi/ratelimit"
	"scrumboy/internal/integration"
	"scrumboy/internal/integration/githubmanifest"
	"scrumboy/internal/integration/githubwebhook"
	"scrumboy/internal/mailer"
	"scrumboy/internal/oidc"
	"scrumboy/internal/publicorigin"
	"scrumboy/internal/store"
	"scrumboy/internal/version"
)

// MCPHandler is the MCP HTTP surface plus its startup-only creator-request
// dependency hook. NewServer binds the hook before returning, so production
// serving cannot begin with an incompletely configured MCP adapter.
type MCPHandler interface {
	http.Handler
	BindCreatorNotificationRequestPublisher(todoapp.CreatorNotificationRequestPublisher)
}

type Options struct {
	InstanceConfig []config.InstanceSetting
	InstanceTLS    bool
	Logger              *log.Logger
	MaxRequestBody      int64
	MaxTrelloImportBody int64
	ScrumboyMode        string // "full" or "anonymous"
	// PublicProjectsEnabled gates publication management and the isolated
	// read-only public board API. It never publishes a project by itself.
	PublicProjectsEnabled bool
	// LandingPageEnabled is independent of public-project capability and is
	// reserved for the later public presentation phase.
	LandingPageEnabled bool
	// DataDir is the instance data directory (SQLite lives here; also used for per-user wallpaper files).
	// Empty disables wallpaper upload/serve (returns 503 for those routes).
	DataDir             string
	AuthRateLimit       *ratelimit.Limiter
	OAuthDCRRateLimit   *ratelimit.Limiter
	OAuthTokenRateLimit *ratelimit.Limiter
	PublicReadRateLimit *ratelimit.Limiter
	// Public stream admission is isolated from both public JSON reads and
	// authenticated realtime. Tests may inject deterministic limits/timing.
	PublicStreamAttemptRateLimit   *ratelimit.Limiter
	PublicStreamLimits             PublicHubLimits
	PublicStreamHeartbeatInterval  time.Duration
	PublicStreamRevalidateInterval time.Duration
	MCPHandler                     MCPHandler
	AgoraHandler                   http.Handler
	// EncryptionKey is the HMAC secret for password reset tokens. Required for admin password reset.
	// Set from SCRUMBOY_ENCRYPTION_KEY (base64). If unset, password reset endpoints return 503.
	EncryptionKey []byte

	GitHubProvider integration.Provider
	GitHubAppSlug  string
	GitHubWebhook  *githubwebhook.Service
	GitHubManifest *githubmanifest.Service

	OIDCService *oidc.Service // nil when OIDC is not configured

	// Web Push (optional). Push is enabled only in full mode with both public/private VAPID keys set.
	VAPIDPublicKey  string
	VAPIDPrivateKey string
	VAPIDSubscriber string // VAPID JWT "sub" (e.g. mailto:ops@example.com); defaults during configuration preparation
	PushDebug       bool   // Log push send/skip (also SCRUMBOY_DEBUG_PUSH in config)

	// DueReminderInterval is how often the due-date reminder scheduler runs.
	// Zero selects the default (one minute). The scheduler does not run in
	// anonymous mode.
	DueReminderInterval time.Duration

	// WallEnabled gates the Scrumbaby feature. When false, all /wall routes
	// return 404 and the frontend hides the Wall topbar button. Defaults on;
	// set SCRUMBOY_WALL_ENABLED=0 to disable (see config.FromEnv semantics).
	WallEnabled        bool
	DrawingEnabled     bool
	WallDrawingEnabled bool

	// MarkdownNotesEnabled gates the todo notes markdown/preview experience in the
	// SPA. When false, the frontend behaves exactly as before.
	MarkdownNotesEnabled bool

	// MermaidNotesEnabled gates Mermaid rendering within the markdown preview.
	// Effective only when MarkdownNotesEnabled is also true.
	MermaidNotesEnabled bool

	// InlineImagesEnabled gates image upload/serving for story notes
	// (SCRUMBOY_INLINE_IMAGES_ENABLED). Effective only in Full mode with markdown
	// notes enabled, a data dir, and AssetBlobs.
	InlineImagesEnabled bool
	// AssetBlobs, AssetPending and AssetJanitor are the shared inline-image file
	// store, in-flight registry and lifecycle janitor (constructed once in main).
	AssetBlobs   *blobstore.Store
	AssetPending *blobstore.Pending
	AssetJanitor *assetapp.Janitor
	// AttachmentFiles performs post-commit project deletion and backup replacement cleanup.
	AttachmentFiles projectapp.AttachmentFileRemover
	// AttachmentBlobs and AttachmentPending are shared by backup restore and attachment transport.
	AttachmentBlobs   *attachmentblob.Store
	AttachmentPending *attachmentblob.Pending
	// AttachmentsEnabled is an internal capability gate. It defaults false and is effective only
	// in Full mode when the dedicated blob store and pending registry are configured.
	AttachmentsEnabled             bool
	AttachmentMaxBytes             int64
	AttachmentAllowAllTypes        bool
	AttachmentUploadRateLimit      *ratelimit.Limiter
	AttachmentDownloadRateLimit    *ratelimit.Limiter
	AttachmentUploadSlots          int
	AttachmentUploadSlotsPerUser   int
	AttachmentDownloadSlots        int
	AttachmentDownloadSlotsPerUser int
	// AssetUploadRateLimit (per user) and AssetPublicRateLimit (per IP, public asset reads)
	// default to 60/10min and 600/min. AssetReadSlots caps upload bodies held at once
	// (default 8; negative means zero, for tests).
	AssetUploadRateLimit *ratelimit.Limiter
	AssetPublicRateLimit *ratelimit.Limiter
	AssetReadSlots       int
	// ArchiveImportRateLimit (per user, .sbz preview and import requests) defaults to 10/10min.
	// ArchiveStagingSlots and ArchiveStagingSlotsPerUser bound archives received at once
	// (defaults 2 and 1).
	ArchiveImportRateLimit     *ratelimit.Limiter
	ArchiveStagingSlots        int
	ArchiveStagingSlotsPerUser int
	ArchiveLimits              *backuparchive.Limits

	// AbusePolicy is the resolved anonymous-board abuse policy. Nil uses
	// abusepolicy.Default(). AbuseNow injects a clock for deterministic tests.
	AbusePolicy *abusepolicy.Policy
	AbuseNow    func() time.Time

	// SMTP (optional). Enables self-service "forgot password" email via
	// POST /api/auth/request-password-reset. Enabled when Host is set, Port
	// is in 1–65535 (defaults to 587 when omitted), and From is a parseable
	// RFC 5322 address (see SMTPConfigured). Also requires
	// SCRUMBOY_PUBLIC_BASE_URL for emailed links.
	SMTPHost     string
	SMTPPort     int
	SMTPUsername string
	SMTPPassword string
	SMTPFrom     string
	SMTPTLSMode  string
	// SMTPDebug, if true, logs each send attempt's connection details (host,
	// port, TLS mode, whether auth is used) — never credentials or message
	// bodies. See SCRUMBOY_SMTP_DEBUG in docs/smtp.md.
	SMTPDebug bool

	// PublicBaseURL (SCRUMBOY_PUBLIC_BASE_URL). Required for self-service
	// password-reset emails; missing or invalid values fail closed. When set,
	// overrides the request-derived origin for reset links (see resetBaseURL)
	// and is the canonical OAuth discovery issuer.
	PublicBaseURL string
	PublicOrigin  *publicorigin.Resolver

	// TrustProxy (SCRUMBOY_TRUST_PROXY). When true, clientIP honors
	// X-Forwarded-For for authentication and OAuth rate-limit IP keys. Default
	// false (RemoteAddr only). Enable only behind a reverse proxy that
	// overwrites or strips client-supplied XFF. Without PublicBaseURL, OAuth
	// discovery also requires forwarded HTTPS and an explicit X-Forwarded-Host.
	TrustProxy bool

	// CalendarFeedFetcher overrides ICS feed HTTP fetches. Tests inject fakes
	// so board GET and refresh can assert zero or controlled network use.
	CalendarFeedFetcher calendarapp.FeedFetcher
	AgendaNow           func() time.Time

	// AllowLoopbackCalendarFeeds permits configuring and fetching ICS URLs on
	// loopback hosts. Production must leave this false so URL acceptance matches
	// the default fetcher SSRF policy.
	AllowLoopbackCalendarFeeds bool
}

type Server struct {
	instanceConfig []config.InstanceSetting
	instanceTLS    bool
	store                         storeAPI
	boardReads                    *boardapp.ReadService
	projectCreations              *projectapp.RESTDurableCreationService
	anonymousBoardCreations       *projectapp.AnonymousBoardCreationService
	projectUpdates                *projectapp.RESTUpdateService
	projectDeletions              *projectapp.RESTDeletionService
	projectClaims                 *projectapp.RESTClaimService
	publicBoardPublications       *publicboardapp.PublicationService
	publicBoardReads              *publicboardapp.ReadService
	todoCreates                   *todoapp.CreateService
	todoDeletes                   *todoapp.DeleteService
	todoMoves                     *todoapp.MoveService
	todoUpdates                   *todoapp.UpdateService
	todoLegacyDeletes             *todoapp.LegacyDeleteService
	todoLegacyMoves               *todoapp.LegacyMoveService
	todoLegacyUpdates             *todoapp.LegacyUpdateService
	todoArchival                  *todoapp.RESTArchiveService
	todoArchiveReads              *todoapp.ArchiveReadService
	creatorNotificationAuthorizer *todoapp.CreatorNotificationAuthorizationService
	todoLinkMutations             *todolinkapp.RESTMutationService
	sprintDefinitions             *sprintapp.RESTDefinitionService
	sprintLifecycle               *sprintapp.RESTLifecycleService
	sprintDeletions               *sprintapp.RESTDeletionService
	workflowMutations             *workflowapp.RESTMutationService
	priorityMutations             *priorityapp.RESTMutationService
	customFieldMutations          *customfieldapp.RESTService
	calendarSources               *calendarapp.RESTService
	boardSettings                 *projectsettingsapp.RESTService
	agenda                        *calendarapp.AgendaService
	membershipMutations           *membershipapp.RESTMutationService
	tagColors                     *tagapp.RESTColorService
	tagDeletions                  *tagapp.RESTDeletionService
	userCreations                 *useradminapp.RESTCreationService
	userRoleMutations             *useradminapp.RESTRoleService
	userDeletions                 *useradminapp.RESTDeletionService
	userPasswordResets            *useradminapp.RESTPasswordResetService
	wallNoteMutations             *wallapp.RESTNoteService
	wallReplacements              *wallapp.RESTReplacementService
	wallEdgeMutations             *wallapp.RESTEdgeService
	wallDrawingMutations          *wallapp.RESTDrawingService
	wallTransientMutations        *wallapp.RESTTransientService
	wallStoryMutations            *wallapp.RESTStoryService

	logger                  *log.Logger
	maxBody                 int64
	maxTrelloImportBody     int64
	mode                    string // "full" or "anonymous"
	publicProjectsEnabled   bool
	landingPageEnabled      bool
	hub                     *Hub
	publicHub               *PublicHub
	sink                    EventSink
	fanout                  *eventbus.Fanout
	webhookQueue            *webhookQueue
	webhookWorker           *webhookWorker
	webhookDispatcher       *webhookDispatcher
	webhookCancel           context.CancelFunc
	webhookDone             <-chan struct{} // closed once the webhook worker's shutdown flush completes
	durableWebhookWorker    *durableWebhookWorker
	durableWebhookCancel    context.CancelFunc
	durableWebhookDone      <-chan struct{}
	transactionalMailQueue  *mailQueue
	transactionalMailWorker *mailWorker
	transactionalMailCancel context.CancelFunc
	transactionalMailDone   <-chan struct{}
	notificationMailQueue   *mailQueue
	notificationMailWorker  *mailWorker
	notificationMailCancel  context.CancelFunc
	notificationMailDone    <-chan struct{}
	dueReminderCancel       context.CancelFunc
	dueReminderDone         <-chan struct{}
	emailNotifier           *emailNotifier

	authRateLimit                  *ratelimit.Limiter
	mobileOIDCStartRateLimit       *ratelimit.Limiter
	mobileOIDCExchangeRateLimit    *ratelimit.Limiter
	oauthDCRRateLimit              *ratelimit.Limiter
	oauthTokenRateLimit            *ratelimit.Limiter
	publicReadRateLimit            *ratelimit.Limiter
	publicStreamAttemptRateLimit   *ratelimit.Limiter
	publicStreamHeartbeatInterval  time.Duration
	publicStreamRevalidateInterval time.Duration

	encryptionKey       []byte // for password reset tokens; nil if not configured
	oidcService         *oidc.Service
	githubMu            sync.RWMutex
	githubClosed        bool
	githubProvider      integration.Provider
	githubAppSlug       string
	githubWebhook       *githubwebhook.Service
	githubManifest      *githubmanifest.Service
	githubWebhookCancel context.CancelFunc

	passwordResetAdminLimiter   *ratelimit.Limiter // 10 resets/min per admin
	passwordResetRequestLimiter *ratelimit.Limiter // 5/min per IP+email, self-service request
	firstPasswordStartLimiter   *ratelimit.Limiter
	firstPasswordFinishLimiter  *ratelimit.Limiter
	oidcLinkStartLimiter        *ratelimit.Limiter
	currentPasswordLimiter      *ratelimit.Limiter
	secondFactorLimiter         *ratelimit.Limiter
	totpLimiter                 *ratelimit.Limiter
	recoveryCodeLimiter         *ratelimit.Limiter

	smtpConfigured bool // Host+port+From statically valid; gates request-password-reset email sending

	publicBaseURL string // SCRUMBOY_PUBLIC_BASE_URL; reset-link origin and canonical OAuth issuer when set
	trustProxy    bool   // SCRUMBOY_TRUST_PROXY; gates forwarded client IP and OAuth origin signals
	publicOrigin  *publicorigin.Resolver

	webFS               fs.FS
	fileSrv             http.Handler
	indexHTML           []byte
	landingHTML         []byte
	landingHTMLByLocale map[string][]byte
	// workspaceLandingHTML is the English landing with its workspace entry
	// link enabled; it is served at / only in Full Mode with the landing flag.
	workspaceLandingHTML []byte
	swJS                 []byte // Service worker with version injected
	mcpHandler           http.Handler
	agoraHandler         http.Handler

	vapidPublicKey      string
	pushVapidConfigured bool // full mode + both VAPID keys present; subscribe and push notify use this
	pushStatus          pushStatus
	pushDebug           bool

	dataDir string // user-wallpapers storage; empty = disabled

	wallEnabled          bool // Scrumbaby wall; default on (SCRUMBOY_WALL_ENABLED=0 to disable)
	drawingEnabled       bool
	wallDrawingEnabled   bool
	markdownNotesEnabled bool // Todo notes markdown preview; default on (SCRUMBOY_MARKDOWN_NOTES_ENABLED=0 to disable)
	mermaidNotesEnabled  bool // Mermaid in todo notes preview; default on, requires markdown notes

	inlineImagesEnabled     bool // effective inline-images capability (flag && full && markdown && data dir)
	assetBlobs              *blobstore.Store
	assetPending            *blobstore.Pending
	assetJanitor            *assetapp.Janitor
	attachmentBlobs         *attachmentblob.Store
	attachmentPending       *attachmentblob.Pending
	attachmentsEnabled      bool
	attachmentAllowAllTypes bool
	attachmentService       *attachmentapp.Service
	attachmentUploadLimit   *ratelimit.Limiter
	attachmentDownloadLimit *ratelimit.Limiter
	attachmentUploadSlots   *streamSlots
	attachmentDownloadSlots *streamSlots
	assetService            *assetapp.Service
	backupImports           *backupimportapp.Service
	assetUploadLimit        *ratelimit.Limiter
	assetPublicLimit        *ratelimit.Limiter
	archiveImportLimit      *ratelimit.Limiter

	abusePolicy         abusepolicy.Policy
	abuseAdmission      *ratelimit.Admission
	anonStreamSlots     *streamSlots
	anonExportsInFlight atomic.Int32
}

type storeAPI interface {
	Health(ctx context.Context) error

	CountUsers(ctx context.Context) (int, error)
	GetUser(ctx context.Context, userID int64) (store.User, error)
	UserPublicIDs(ctx context.Context, ids ...int64) (map[int64]string, error)
	GetUserPasswordHash(ctx context.Context, userID int64) (string, error)
	UpdateUserImage(ctx context.Context, userID int64, image *string) error
	UpdateUserPassword(ctx context.Context, userID int64, newPassword string) error
	ResetLocalPassword(ctx context.Context, userID int64, expectedHash, password string) error
	BootstrapUser(ctx context.Context, email, password, name string) (store.User, error)
	AuthenticateUser(ctx context.Context, email, password string) (store.User, error)
	useradminapp.UserCreationStore
	ListUsers(ctx context.Context, requesterID int64) ([]store.User, error)
	useradminapp.UserRoleMutationStore
	useradminapp.UserDeletionStore
	AssignUnownedDurableProjectsToUser(ctx context.Context, userID int64) error
	ClaimTemporaryBoard(ctx context.Context, projectID, userID int64) error
	CreateSession(ctx context.Context, userID int64, ttl time.Duration) (token string, expiresAt time.Time, err error)
	CreateMobileOIDCFlow(ctx context.Context, rawState, handoffChallenge, returnTo string, ttl time.Duration) error
	GetMobileOIDCFlow(ctx context.Context, rawState string) (store.MobileOIDCFlow, error)
	CreateMobileOIDCHandoffGrant(ctx context.Context, rawState string, userID int64, ttl time.Duration) (code string, expiresAt time.Time, returnTo string, err error)
	ExchangeMobileOIDCHandoff(ctx context.Context, rawCode, rawState, verifier string, sessionTTL time.Duration) (store.MobileOIDCExchange, error)
	DeleteSession(ctx context.Context, token string) error
	DeleteSessionsByUserID(ctx context.Context, userID int64) error
	GetUserBySessionToken(ctx context.Context, token string) (store.User, error)
	CreateUserAPIToken(ctx context.Context, userID int64, name *string, isService bool) (id int64, plaintext string, createdAt time.Time, err error)
	ListUserAPITokens(ctx context.Context, userID int64) ([]store.APITokenMeta, error)
	RevokeUserAPIToken(ctx context.Context, userID, tokenID int64) error
	ListArchivedServiceAPITokens(ctx context.Context, requesterID int64, limit int, beforeID int64) ([]store.ArchivedServiceAPIToken, *int64, error)
	CreateServiceAccount(ctx context.Context, requesterID int64, name string) (store.User, error)
	ListServiceAccounts(ctx context.Context, requesterID int64, limit int, cursor *string) ([]store.User, *string, error)
	DeleteServiceAccount(ctx context.Context, requesterID, targetUserID int64) error
	SetServiceAccountAutoJoin(ctx context.Context, requesterID, serviceUserID int64, role *store.ProjectRole) (store.ServiceAccountAutoJoinResult, error)
	BackfillServiceAccountProjects(ctx context.Context, requesterID, serviceUserID int64, role store.ProjectRole) (store.ServiceAccountBackfillResult, error)
	CreateServiceAccountToken(ctx context.Context, requesterID, serviceUserID int64, name *string) (int64, string, time.Time, error)
	ListServiceAccountTokens(ctx context.Context, requesterID, serviceUserID int64, limit int, beforeID int64) ([]store.APITokenMeta, *int64, error)
	RevokeServiceAccountToken(ctx context.Context, requesterID, tokenID int64) error
	PurgeArchivedServiceAPITokens(ctx context.Context, requesterID int64, archivedBefore time.Time) (int64, error)

	// OAuth 2.1 authorization server (RFC 7591/6749/7636/7009) for MCP clients.
	CreateOAuthClient(ctx context.Context, clientID, clientName, redirectURI string) (store.OAuthClient, error)
	GetOAuthClient(ctx context.Context, clientID string) (store.OAuthClient, error)
	CreateOAuthAuthCode(ctx context.Context, clientID string, userID int64, redirectURI, codeChallenge, codeChallengeMethod, resource string) (string, error)
	RedeemOAuthAuthCodeAndIssue(ctx context.Context, rawCode, expectedClientID, expectedRedirectURI, expectedResource, codeVerifier string) (store.OAuthTokenPair, error)
	ConsumeOAuthRefreshTokenAndIssue(ctx context.Context, rawToken, expectedClientID, expectedResource string) (store.OAuthTokenPair, error)
	RevokeOAuthToken(ctx context.Context, rawToken, hint string) error

	GetUserByOIDCIdentity(ctx context.Context, issuer, subject string) (store.User, error)
	UpdateOIDCIdentityEmailAtLogin(ctx context.Context, userID int64, issuer, subject, email string) error
	GetUserByEmail(ctx context.Context, email string) (store.User, error)
	LinkOIDCIdentity(ctx context.Context, userID int64, issuer, subject, email string) error
	LinkOIDCIdentityExplicit(ctx context.Context, userID int64, issuer, subject, verifiedEmail string) error
	LinkOIDCIdentityExplicitWithRecoveryProof(ctx context.Context, userID int64, issuer, subject, verifiedEmail string, proof store.RecoveryCodeProof) error
	CreateUserOIDCWithDomainPolicy(ctx context.Context, configuredIssuer, issuer, subject, email, name string, emailDomainAllowed bool) (store.User, error)
	CreateFirstPasswordGrant(ctx context.Context, userID int64, sessionToken string, ttl time.Duration) (string, time.Time, error)
	FirstPasswordGrantValid(ctx context.Context, rawGrant, sessionToken string, userID int64) (bool, error)
	SetFirstPassword(ctx context.Context, userID int64, rawGrant, sessionToken, password string) error
	SetFirstPasswordWithRecoveryCode(ctx context.Context, userID int64, rawGrant, sessionToken, password string, proof store.RecoveryCodeProof) error

	ListProjects(ctx context.Context) ([]store.ProjectListEntry, error)
	GetProject(ctx context.Context, projectID int64) (store.Project, error)
	GetProjectBySlug(ctx context.Context, slug string) (store.Project, error)
	GetProjectContextBySlug(ctx context.Context, slug string, mode store.Mode) (store.ProjectContext, error)
	GetProjectContextForRead(ctx context.Context, projectID int64, mode store.Mode) (store.ProjectContext, error)
	CreateProjectWithWorkflow(ctx context.Context, name string, workflow []store.WorkflowColumn) (store.Project, error)
	DeleteProject(ctx context.Context, projectID int64, userID int64) (store.DeletedProjectSnapshot, error)
	CheckCanManageProject(ctx context.Context, projectID int64, userID int64) error
	UpdateProjectImage(ctx context.Context, projectID int64, userID int64, image *string, dominantColor string) error
	UpdateProjectName(ctx context.Context, projectID int64, userID int64, name string) error
	UpdateProjectDefaultSprintWeeks(ctx context.Context, projectID int64, userID int64, weeks int) error
	UpdateProjectSprintsEnabled(ctx context.Context, projectID int64, userID int64, enabled bool) error
	UpdateProjectBoardSettings(ctx context.Context, projectID, userID int64, patch store.ProjectBoardSettingsPatch) (store.ProjectBoardSettings, error)
	publicboardapp.PublicationMutationStore
	publicboardapp.PublicationStatusStore
	publicboardapp.EligibilityStore
	publicboardapp.ProjectionStore
	assetapp.ServiceStore
	AuthorizeAttachmentUpload(ctx context.Context, projectID, todoLocalID int64) error
	CreateProjectAttachment(ctx context.Context, in store.CreateProjectAttachmentInput) (store.ProjectAttachment, error)
	ListProjectAttachments(ctx context.Context, projectID int64, limit int, cursor string) (store.AttachmentPage, error)
	SearchProjectAttachments(ctx context.Context, projectID int64, limit int, cursor, search, kind, order string) (store.AttachmentPage, error)
	GetAttachmentForServe(ctx context.Context, uuid string) (store.ProjectAttachment, error)
	RenameProjectAttachment(ctx context.Context, uuid, filename string) (store.ProjectAttachment, error)
	DeleteProjectAttachment(ctx context.Context, uuid string) (store.AttachmentFileRef, error)
	backupimportapp.Store
	workflowapp.MutationStore
	priorityapp.MutationStore
	customfieldapp.MutationStore
	calendarapp.SourceStore
	calendarapp.SnapshotStore
	calendarapp.DeadlineStore
	membershipapp.MutationStore
	CountTodosByColumnKey(ctx context.Context, projectID int64) (map[string]int, error)
	CountTodosByPriorityKey(ctx context.Context, projectID int64) (map[string]int, error)
	GetProjectPriorities(ctx context.Context, projectID int64) ([]store.PriorityTier, error)
	ListProjectCustomFields(ctx context.Context, projectID int64) ([]store.CustomField, error)
	SyncGitHubInstallation(ctx context.Context, actorID int64, installation integration.Installation, resources []integration.Resource) (store.IntegrationConnection, error)
	GetGitHubDisconnectImpact(ctx context.Context, actorID, connectionID int64) (store.GitHubDisconnectImpact, error)
	DeleteGitHubInstallation(ctx context.Context, actorID, connectionID int64, expected store.GitHubDisconnectImpact) error
	ListIntegrationConnections(ctx context.Context, actorID int64) ([]store.IntegrationConnection, error)
	ListIntegrationResources(ctx context.Context, actorID, connectionID int64) ([]store.IntegrationResource, error)
	AttachIntegrationResource(ctx context.Context, actorID, projectID, resourceID int64) error
	DetachIntegrationResource(ctx context.Context, actorID, projectID, resourceID int64) error
	ListProjectIntegrationResources(ctx context.Context, actorID, projectID int64) ([]store.IntegrationResource, error)
	CreateIntegrationAutomationRule(ctx context.Context, actorID, projectID int64, in store.CreateIntegrationAutomationRuleInput) (store.IntegrationAutomationRule, error)
	ListIntegrationAutomationRules(ctx context.Context, actorID, projectID int64) ([]store.IntegrationAutomationRule, error)
	ListGitHubAutomationMatches(ctx context.Context, actorID, projectID int64, limit int) ([]store.GitHubAutomationMatch, error)
	ListIntegrationAutomationActions(ctx context.Context, actorID, projectID int64, limit int) ([]store.IntegrationAutomationAction, error)
	ListIntegrationAutomationActionAudit(ctx context.Context, actorID, projectID, actionID int64, limit int) ([]store.IntegrationAutomationActionAudit, error)
	UpdateIntegrationAutomationRule(ctx context.Context, actorID, projectID, ruleID int64, in store.UpdateIntegrationAutomationRuleInput) (store.IntegrationAutomationRule, error)
	DeleteIntegrationAutomationRule(ctx context.Context, actorID, projectID, ruleID int64) error
	PreviewIntegrationAutomationRule(ctx context.Context, actorID, projectID, ruleID int64, in store.IntegrationAutomationPreviewInput) (store.IntegrationAutomationPreview, error)
	ListTodoIntegrationResources(ctx context.Context, actorID, projectID, localID int64) ([]store.IntegrationResource, error)
	LinkTodoIntegrationResource(ctx context.Context, actorID, projectID, localID, resourceID int64) error
	UnlinkTodoIntegrationResource(ctx context.Context, actorID, projectID, localID, resourceID int64) error
	GetGitHubProjectRepository(ctx context.Context, actorID, projectID, resourceID int64, manage bool) (store.GitHubProjectRepository, error)
	ListTodoGitHubItems(ctx context.Context, actorID, projectID, localID int64) ([]integration.GitHubItem, error)
	LinkTodoGitHubItem(ctx context.Context, actorID, projectID, localID int64, item integration.GitHubItem) error
	UnlinkTodoGitHubItem(ctx context.Context, actorID, projectID, localID, resourceID int64, kind string, number int64) error
	RefreshTodoGitHubItem(ctx context.Context, actorID, projectID, localID int64, item integration.GitHubItem) error
	GetProjectRole(ctx context.Context, projectID int64, userID int64) (store.ProjectRole, error)
	GetTodoCreatorNotificationFacts(ctx context.Context, projectID, todoID, recipientUserID int64) (store.TodoCreatorNotificationFacts, bool, error)
	CheckProjectRole(ctx context.Context, projectID int64, userID int64, requiredRole store.ProjectRole) error
	ListProjectMembers(ctx context.Context, projectID int64, userID int64) ([]store.ProjectMember, error)
	ListAvailableUsersForProject(ctx context.Context, requesterID, projectID int64) ([]store.User, error)

	boardapp.ReadStore
	boardapp.LaneReadStore
	boardapp.LegacyReadStore
	ListTagCounts(ctx context.Context, pc *store.ProjectContext) ([]store.TagCount, error)
	GetDashboardSummary(ctx context.Context, userID int64, timezone string) (store.DashboardSummary, error)
	ListDashboardTodos(ctx context.Context, userID int64, limit int, cursor *string, sort string) ([]store.DashboardTodo, *string, error)
	GetBacklogSize(ctx context.Context, projectID int64, mode store.Mode) ([]store.BurndownPoint, error)
	GetRealBurndown(ctx context.Context, projectID int64, mode store.Mode) ([]store.RealBurndownPoint, error)
	GetRealBurndownForSprint(ctx context.Context, projectID, sprintID int64, mode store.Mode) ([]store.RealBurndownPoint, error)
	ListTags(ctx context.Context, projectID int64, mode store.Mode) ([]store.TagWithColor, error)
	ListUserTags(ctx context.Context, userID int64) ([]store.TagWithColor, error)
	ListUserTagsForProject(ctx context.Context, userID int64, projectID int64) ([]store.TagWithColor, error)
	ListBoardTagsForProject(ctx context.Context, projectID int64) ([]store.TagWithColor, error)
	GetTagIDByName(ctx context.Context, userID int64, tagName string) (int64, error)
	GetAnyTagIDByName(ctx context.Context, tagName string) (int64, error)
	GetBoardScopedTagIDByName(ctx context.Context, projectID int64, tagName string) (int64, error)
	ResolveTagForColorUpdate(ctx context.Context, projectID int64, viewerUserID *int64, tagName string, linkTemporaryBoard bool) (int64, error)
	UpdateTagColor(ctx context.Context, viewerUserID *int64, tagID int64, color *string) error
	UpdateMyTagColor(ctx context.Context, userID, tagID int64, color *string) error
	UpdateTagColorForDurableProjectByID(ctx context.Context, projectID int64, viewerUserID int64, tagID int64, color *string) error
	UpdateTagColorForDurableProjectByIDWithScope(ctx context.Context, projectID int64, viewerUserID int64, tagID int64, color *string) (bool, error)
	UpdateTagColorForTemporaryBoard(ctx context.Context, projectID int64, viewerUserID *int64, tagID int64, color *string) error
	UpdateTagColorForProject(ctx context.Context, projectID int64, viewerUserID *int64, tagName string, color *string, linkTemporaryBoard bool) error
	SetViewerTagColorByName(ctx context.Context, projectID int64, viewerUserID int64, name string, color *string) error
	DeleteMyTagByName(ctx context.Context, projectID int64, userID int64, name string) ([]int64, error)
	DeleteMyTagByID(ctx context.Context, userID, tagID int64) ([]int64, error)
	DeleteTagForDurableProjectByID(ctx context.Context, projectID, userID, tagID int64) ([]int64, error)
	DeleteTagForTemporaryProjectByID(ctx context.Context, projectID, userID, tagID int64, isAnonymousBoard bool) error
	GetTagColor(ctx context.Context, userID int64, tagID int64) (*string, error)
	DeleteTag(ctx context.Context, userID int64, tagID int64, isAnonymousBoard bool) error

	sprintapp.DefinitionStore
	ListSprints(ctx context.Context, projectID int64) ([]store.Sprint, error)
	HasSprints(ctx context.Context, projectID int64) (bool, error)
	ListSprintsWithTodoCount(ctx context.Context, projectID int64) ([]store.SprintWithTodoCount, error)
	CountUnscheduledTodos(ctx context.Context, projectID int64) (int64, error)
	GetSprintByID(ctx context.Context, sprintID int64) (store.Sprint, error)
	GetSprintByProjectNumber(ctx context.Context, projectID, number int64) (store.Sprint, error)
	GetActiveSprintByProjectID(ctx context.Context, projectID int64) (*store.Sprint, error)
	sprintapp.TransitionStore
	sprintapp.DeletionStore
	UpdateTodo(ctx context.Context, todoID int64, in store.UpdateTodoInput, mode store.Mode) (store.Todo, error)
	DeleteTodo(ctx context.Context, todoID int64, mode store.Mode) error
	GetProjectIDForTodo(ctx context.Context, todoID int64) (int64, error)
	MoveTodo(ctx context.Context, todoID int64, toColumnKey string, afterID, beforeID *int64, mode store.Mode) (store.Todo, error)
	GetTodoByLocalID(ctx context.Context, projectID, localID int64, mode store.Mode) (store.Todo, error)
	GetTodoDueReminderState(ctx context.Context, todoID int64) (store.Todo, bool, error)
	ArchiveTodoByLocalID(ctx context.Context, projectID, localID int64, mode store.Mode) (store.TodoArchiveBatchResult, error)
	RestoreTodoByLocalID(ctx context.Context, projectID, localID int64, mode store.Mode) (store.TodoArchiveBatchResult, error)
	ArchiveTodosByLocalID(ctx context.Context, projectID int64, localIDs []int64, mode store.Mode) (store.TodoArchiveBatchResult, error)
	RestoreTodosByLocalID(ctx context.Context, projectID int64, localIDs []int64, mode store.Mode) (store.TodoArchiveBatchResult, error)
	ListArchivedTodos(ctx context.Context, projectID int64, limit int, afterArchivedAtMs, afterID *int64, mode store.Mode) ([]store.Todo, string, bool, error)
	DeleteTodoByLocalID(ctx context.Context, projectID, localID int64, mode store.Mode) error
	todoapp.CreateStore
	todoapp.UpdateStore
	todoapp.MoveStore
	todolinkapp.MutationStore
	ListLinksForTodo(ctx context.Context, projectID, localID int64, mode store.Mode) ([]store.TodoLinkTarget, error)
	ListBacklinksForTodo(ctx context.Context, projectID, localID int64, mode store.Mode) ([]store.TodoLinkTarget, error)
	SearchTodosForLinkPicker(ctx context.Context, projectID int64, q string, limit int, excludeLocalIDs []int64, mode store.Mode) ([]store.TodoLinkTarget, error)

	CreateAnonymousBoard(ctx context.Context) (store.Project, error)

	ExportAllProjects(ctx context.Context, mode store.Mode) (*store.ExportData, error)
	ExportProject(ctx context.Context, mode store.Mode, slug string) (*store.ExportData, error)
	ImportProjects(ctx context.Context, data *store.ExportData, mode store.Mode, importMode string) (*store.ImportResult, error)
	ImportProjectsWithTarget(ctx context.Context, data *store.ExportData, mode store.Mode, importMode string, targetSlug string) (*store.ImportResult, error)
	PreviewImport(ctx context.Context, data *store.ExportData, mode store.Mode, importMode string) (*store.PreviewResult, error)
	ImportTrelloProject(ctx context.Context, data *store.ExportData, projectImportMetadata string, todoImportMetadataByLocalID map[int64]string, mode store.Mode) (store.Project, error)

	GetUserPreference(ctx context.Context, userID int64, key string) (string, error)
	GetUserPreferences(ctx context.Context, userID int64, keys []string) (map[string]string, error)
	RecoverMissingWallpaperPreference(ctx context.Context, userID int64, expected, off string) (bool, error)
	SetUserPreference(ctx context.Context, userID int64, key, value string) error
	GetEmailNotifyPref(ctx context.Context, userID int64) (store.EmailNotifyPref, error)
	GetEmailNotifyOrgDefault(ctx context.Context) (store.EmailNotifyPref, bool, error)
	SetEmailNotifyOrgDefault(ctx context.Context, requesterID int64, raw string) error
	ClearEmailNotifyOrgDefault(ctx context.Context, requesterID int64) error
	GetDueReminderLeadHours(ctx context.Context) (hours int, customized bool, err error)
	SetDueReminderLeadHours(ctx context.Context, requesterID int64, hours int) error
	ClearDueReminderLeadHours(ctx context.Context, requesterID int64) error
	ClaimDueReminders(ctx context.Context, now time.Time, limit int) ([]store.DueReminder, error)
	GetDefaultBoardOrgSetting(ctx context.Context) (projectID int64, role store.ProjectRole, customized bool, err error)
	SetDefaultBoardOrgSetting(ctx context.Context, requesterID, projectID int64, role store.ProjectRole) error
	ClearDefaultBoardOrgSetting(ctx context.Context, requesterID int64) error

	// 2FA
	CreateLogin2FAPending(ctx context.Context, userID int64, ttl time.Duration) (token string, expiresAt time.Time, err error)
	GetUserByLogin2FAPendingToken(ctx context.Context, token string) (store.User, int, error)
	IncrementLogin2FAPendingAttempt(ctx context.Context, token string) error
	CompleteLogin2FA(ctx context.Context, rawPendingToken string, userID int64, proof store.RecoveryCodeProof, sessionTTL time.Duration) (sessionToken string, expiresAt time.Time, err error)
	DeleteLogin2FAPendingToken(ctx context.Context, token string) error
	CreateTwoFactorEnrollment(ctx context.Context, userID int64, secretEnc string, ttl time.Duration) (setupToken string, expiresAt time.Time, err error)
	GetTwoFactorEnrollmentByToken(ctx context.Context, token string) (userID int64, secretEnc string, err error)
	IncrementEnrollmentAttempt(ctx context.Context, token string) error
	DeleteTwoFactorEnrollmentByToken(ctx context.Context, token string) error
	GetUserTwoFactorSecret(ctx context.Context, userID int64) (string, error)
	SetUserTwoFactor(ctx context.Context, userID int64, encryptedSecret string) error
	CompleteTwoFactorEnrollment(ctx context.Context, userID int64, setupToken string, codes []string) error
	ClearUserTwoFactor(ctx context.Context, userID int64) error
	AddRecoveryCodes(ctx context.Context, userID int64, codes []string) error
	ReplaceRecoveryCodes(ctx context.Context, userID int64, codes []string, proof store.RecoveryCodeProof) error
	MatchRecoveryCodeProof(ctx context.Context, userID int64, code string) (int64, string, error)
	ConsumeRecoveryCodeProof(ctx context.Context, userID int64, proof store.RecoveryCodeProof) (bool, error)
	DeleteRecoveryCodesByUser(ctx context.Context, userID int64) error
	EncryptTOTPSecret(plaintext []byte) (string, error)
	DecryptTOTPSecret(encrypted string) ([]byte, error)
	EncryptSecret(plaintext []byte) (string, error)
	DecryptSecret(encrypted string) ([]byte, error)

	// Webhooks
	CreateWebhook(ctx context.Context, userID int64, in store.CreateWebhookInput) (store.Webhook, error)
	ListWebhooks(ctx context.Context, userID int64) ([]store.Webhook, error)
	DeleteWebhook(ctx context.Context, userID, webhookID int64) error
	ListWebhooksByProject(ctx context.Context, projectID int64) ([]store.WebhookRow, error)
	GetWebhookDeliveryTarget(ctx context.Context, webhookID int64) (store.WebhookDeliveryTarget, bool, error)
	AdmitDurableWebhookDelivery(ctx context.Context, in store.AdmitDurableWebhookDeliveryInput) (string, error)
	ClaimDueDurableWebhookDeliveries(ctx context.Context, now time.Time, limit int, leaseDuration time.Duration) ([]store.DurableWebhookDelivery, error)
	GetDurableWebhookDeliveryTarget(ctx context.Context, webhookID, authorizationGeneration int64) (store.WebhookDeliveryTarget, bool, error)
	ReserveDurableWebhookAttempt(ctx context.Context, id int64, leaseToken string, now time.Time) (store.DurableWebhookAttemptReservation, error)
	CompleteDurableWebhookDelivery(ctx context.Context, id int64, leaseToken string, completedAt time.Time) (bool, error)
	RetryDurableWebhookDelivery(ctx context.Context, id int64, leaseToken, class string, httpStatus *int, nextAttemptAt, updatedAt time.Time) (bool, error)
	ReleaseDurableWebhookDelivery(ctx context.Context, id int64, leaseToken string, now time.Time) (bool, error)
	FailDurableWebhookDelivery(ctx context.Context, id int64, leaseToken, class string, httpStatus *int, completedAt time.Time) (bool, error)
	SkipDurableWebhookDelivery(ctx context.Context, id int64, leaseToken, class string, completedAt time.Time) (bool, error)
	MaintainDurableWebhookDeliveries(ctx context.Context, now time.Time, batch int) (store.DurableWebhookMaintenance, error)

	UpsertPushSubscription(ctx context.Context, userID int64, endpoint, p256dh, auth string, userAgent *string) error
	DeletePushSubscription(ctx context.Context, userID int64, endpoint string) error
	DeletePushSubscriptionByEndpoint(ctx context.Context, endpoint string) error
	ListPushSubscriptionsByUser(ctx context.Context, userID int64) ([]store.PushSubscription, error)

	// Scrumbaby (sticky-note wall). Durable projects only.
	GetWall(ctx context.Context, projectID int64) (store.Wall, error)
	CreateNote(ctx context.Context, projectID int64, in store.CreateNoteInput) (store.WallNote, store.Wall, error)
	PatchNote(ctx context.Context, projectID int64, noteID string, in store.PatchNoteInput) (store.WallNote, store.Wall, error)
	DeleteNote(ctx context.Context, projectID int64, noteID string) (store.Wall, error)
	ReplaceWall(ctx context.Context, projectID int64, notes []store.WallNote) (store.Wall, error)
	CreateEdge(ctx context.Context, projectID int64, fromEndpoint, toEndpoint string) (store.WallEdge, store.Wall, error)
	DeleteEdge(ctx context.Context, projectID int64, edgeID string) (store.Wall, error)
	ApplyWallDrawingOps(ctx context.Context, projectID, actorID int64, ops store.WallDrawingOps) (store.WallDrawingResult, error)
	ListTodoDrawingsByLocalID(ctx context.Context, projectID, localID int64) (map[string]json.RawMessage, error)
	GetProjectDrawing(ctx context.Context, projectID int64, drawingID string, includeArchived bool) (json.RawMessage, error)
	ListPublicTodoDrawings(ctx context.Context, projectID int64, expectedSlug string, localID int64) (map[string]json.RawMessage, error)
	GetPublicDrawing(ctx context.Context, projectID int64, expectedSlug, drawingID string) (json.RawMessage, error)
	GetTodoNotesInkByLocalID(ctx context.Context, projectID, localID int64) (json.RawMessage, error)
	GetPublicTodoNotesInk(ctx context.Context, projectID int64, expectedSlug string, localID int64) (json.RawMessage, error)
	PinWallStory(ctx context.Context, projectID, localID int64, x, y float64) (store.WallStoryPlacement, bool, error)
	PatchWallStory(ctx context.Context, projectID, localID int64, ifVersion int64, x, y float64) (store.WallStoryPlacement, error)
	UnpinWallStory(ctx context.Context, projectID, localID int64) error
}

//go:embed web/**
//go:embed web/vendor/**
var embeddedWeb embed.FS

func readLocalizedLandingHTML(webFS fs.FS) (map[string][]byte, error) {
	entries, err := fs.ReadDir(webFS, "landing.locales")
	if err != nil {
		return nil, err
	}

	landingByLocale := make(map[string][]byte)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".html") {
			continue
		}
		locale := strings.TrimSuffix(entry.Name(), ".html")
		if locale == "" || locale == "en" || locale == "pseudo" {
			continue
		}
		html, err := fs.ReadFile(webFS, "landing.locales/"+entry.Name())
		if err != nil {
			return nil, err
		}
		landingByLocale[locale] = []byte(strings.ReplaceAll(string(html), "{{VERSION}}", version.Version))
	}
	return landingByLocale, nil
}

func NewServer(st storeAPI, opts Options) *Server {
	logger := opts.Logger
	if logger == nil {
		logger = log.New(io.Discard, "", 0)
	}

	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		panic(err)
	}
	indexHTML, err := fs.ReadFile(webFS, "index.html")
	if err != nil {
		panic(err)
	}
	// Inject version into index.html
	indexHTML = []byte(strings.ReplaceAll(string(indexHTML), "{{VERSION}}", version.Version))

	landingHTML, err := fs.ReadFile(webFS, "landing.html")
	if err != nil {
		panic(err)
	}
	// Inject version into landing.html
	landingHTML = []byte(strings.ReplaceAll(string(landingHTML), "{{VERSION}}", version.Version))

	landingHTMLByLocale, err := readLocalizedLandingHTML(webFS)
	if err != nil {
		panic(err)
	}

	swJS, err := fs.ReadFile(webFS, "sw.js")
	if err != nil {
		panic(err)
	}
	swJS = []byte(strings.ReplaceAll(string(swJS), "{{VERSION}}", version.Version))

	maxBody := opts.MaxRequestBody
	if maxBody <= 0 {
		maxBody = 1 << 20
	}
	maxTrelloImportBody := opts.MaxTrelloImportBody
	if maxTrelloImportBody <= 0 {
		maxTrelloImportBody = 32 << 20
	}

	mode := opts.ScrumboyMode
	if mode != "full" && mode != "anonymous" {
		mode = "full" // Default to full if invalid
	}

	// IMPORTANT: Anonymous mode disables all authentication, including valid session cookies.
	// When mode == "anonymous", requestContext() ignores session cookies and all requests
	// are treated as unauthenticated. This ensures anonymous temp boards have creator_user_id = NULL
	// and never appear in user listings. See requestContext() for implementation.

	authRateLimit := opts.AuthRateLimit
	if authRateLimit == nil {
		authRateLimit = ratelimit.New(10, time.Minute)
	}
	oauthDCRRateLimit := opts.OAuthDCRRateLimit
	if oauthDCRRateLimit == nil {
		oauthDCRRateLimit = ratelimit.New(10, time.Minute)
	}
	oauthTokenRateLimit := opts.OAuthTokenRateLimit
	if oauthTokenRateLimit == nil {
		oauthTokenRateLimit = ratelimit.New(60, time.Minute)
	}
	publicReadRateLimit := opts.PublicReadRateLimit
	if publicReadRateLimit == nil {
		publicReadRateLimit = ratelimit.New(120, time.Minute)
	}
	publicStreamAttemptRateLimit := opts.PublicStreamAttemptRateLimit
	if publicStreamAttemptRateLimit == nil {
		publicStreamAttemptRateLimit = ratelimit.New(20, time.Minute)
	}
	hub := NewHub(defaultSubscriberBuffer)
	publicHub := NewPublicHub(opts.PublicStreamLimits)
	creatorNotificationAuthorizer := todoapp.NewCreatorNotificationAuthorizationService(st)
	sseBridgeConsumer := newSSEBridge(hub, creatorNotificationAuthorizer)
	publicSSEBridgeConsumer := newPublicSSEBridge(publicHub)
	whQueue := newWebhookQueue(logger)
	durableSchedule := newPollingDurableWebhookSchedule(defaultDurableWebhookPollInterval)
	whDispatcher := newWebhookDispatcherWithDurableNotifier(st, whQueue, durableSchedule, logger)
	pushDebug := opts.PushDebug
	preparedPush := prepareWebPushConfiguration(mode, opts.VAPIDPublicKey, opts.VAPIDPrivateKey, opts.VAPIDSubscriber)
	pushVapidConfigured := preparedPush.status.State == pushStateEnabled
	if preparedPush.status.Reason != nil {
		logger.Printf("push: disabled: %s", *preparedPush.status.Reason)
	}
	pushNotifier := newPushNotifier(st, logger, preparedPush.publicKey, preparedPush.privateKey, preparedPush.subscriber, pushVapidConfigured, pushDebug)

	smtpConfigured := SMTPConfigured(opts.SMTPHost, opts.SMTPPort, opts.SMTPFrom)
	transactionalMailQueue := newTransactionalMailQueue(logger)
	notificationMailQueue := newNotificationMailQueue(logger)
	publicBaseURL := config.NormalizeBaseURL(opts.PublicBaseURL)
	emailNotifier := newEmailNotifier(st, notificationMailQueue, publicBaseURL, smtpConfigured, logger)

	fanout := eventbus.NewFanout(sseBridgeConsumer, publicSSEBridgeConsumer, whDispatcher, pushNotifier, emailNotifier)
	whWorker := newWebhookWorker(st, whQueue, logger)
	workerCtx, workerCancel := context.WithCancel(context.Background())
	webhookDone := whWorker.Done()
	go whWorker.Run(workerCtx)
	durableWorker := newDurableWebhookWorker(st, logger, durableSchedule)
	durableWorkerCtx, durableWorkerCancel := context.WithCancel(context.Background())
	durableWebhookDone := durableWorker.Done()
	go durableWorker.Run(durableWorkerCtx)
	passwordResetAdminLimiter := ratelimit.New(10, time.Minute)
	passwordResetRequestLimiter := ratelimit.New(5, time.Minute)
	firstPasswordStartLimiter := ratelimit.New(5, time.Minute)
	firstPasswordFinishLimiter := ratelimit.New(5, time.Minute)
	oidcLinkStartLimiter := ratelimit.New(5, time.Minute)
	mobileOIDCStartRateLimit := ratelimit.New(20, time.Minute)
	mobileOIDCExchangeRateLimit := ratelimit.New(20, time.Minute)
	currentPasswordLimiter := ratelimit.New(5, time.Minute)
	secondFactorLimiter := ratelimit.New(5, time.Minute)
	totpLimiter := ratelimit.New(5, time.Minute)
	recoveryCodeLimiter := ratelimit.New(5, time.Minute)

	var transactionalMailWorker *mailWorker
	var transactionalMailCancel context.CancelFunc
	var transactionalMailDone <-chan struct{}
	var notificationMailWorker *mailWorker
	var notificationMailCancel context.CancelFunc
	var notificationMailDone <-chan struct{}
	if smtpConfigured {
		sender := mailer.New(mailer.Config{
			Host:     opts.SMTPHost,
			Port:     opts.SMTPPort,
			Username: opts.SMTPUsername,
			Password: opts.SMTPPassword,
			From:     opts.SMTPFrom,
			TLSMode:  opts.SMTPTLSMode,
			Debug:    opts.SMTPDebug,
			Logger:   logger,
		})
		transactionalMailWorker = newMailWorkerWithKind(transactionalMailQueue, sender, logger, "transactional mail")
		transactionalCtx, transactionalCancel := context.WithCancel(context.Background())
		transactionalMailCancel = transactionalCancel
		transactionalMailDone = transactionalMailWorker.Done()
		go transactionalMailWorker.Run(transactionalCtx)

		notificationMailWorker = newMailWorkerWithKind(notificationMailQueue, sender, logger, "notification mail")
		notificationCtx, notificationCancel := context.WithCancel(context.Background())
		notificationMailCancel = notificationCancel
		notificationMailDone = notificationMailWorker.Done()
		go notificationMailWorker.Run(notificationCtx)
	}

	var encKey []byte
	if opts.EncryptionKey != nil {
		encKey = opts.EncryptionKey
	}
	publicOrigin := opts.PublicOrigin
	if publicOrigin == nil {
		publicOrigin = publicorigin.New(publicBaseURL, opts.TrustProxy)
	}

	server := &Server{
		instanceConfig:                append([]config.InstanceSetting(nil), opts.InstanceConfig...),
		instanceTLS:                   opts.InstanceTLS,
		store:                         st,
		creatorNotificationAuthorizer: creatorNotificationAuthorizer,
		boardReads: boardapp.NewReadService(boardapp.ReadServiceDependencies{
			Initial:      st,
			Lane:         st,
			LegacyAccess: st,
			Legacy:       st,
			Priorities:   st,
			SlugAccess:   st,
			SlugSprints:  st,
		}),
		publicBoardPublications: publicboardapp.NewPublicationService(publicboardapp.PublicationServiceOptions{
			Mutations:             st,
			Status:                st,
			Revoker:               publicHub,
			Mode:                  store.Mode(mode),
			PublicProjectsEnabled: opts.PublicProjectsEnabled,
		}),
		publicBoardReads: publicboardapp.NewReadService(publicboardapp.ReadServiceOptions{
			Eligibility:           st,
			Projections:           st,
			Mode:                  store.Mode(mode),
			PublicProjectsEnabled: opts.PublicProjectsEnabled,
		}),
		logger:                         logger,
		maxBody:                        maxBody,
		maxTrelloImportBody:            maxTrelloImportBody,
		mode:                           mode,
		publicProjectsEnabled:          opts.PublicProjectsEnabled,
		landingPageEnabled:             opts.LandingPageEnabled,
		dataDir:                        strings.TrimSpace(opts.DataDir),
		hub:                            hub,
		publicHub:                      publicHub,
		sink:                           hub,
		fanout:                         fanout,
		webhookQueue:                   whQueue,
		webhookWorker:                  whWorker,
		webhookDispatcher:              whDispatcher,
		webhookCancel:                  workerCancel,
		webhookDone:                    webhookDone,
		durableWebhookWorker:           durableWorker,
		durableWebhookCancel:           durableWorkerCancel,
		durableWebhookDone:             durableWebhookDone,
		transactionalMailQueue:         transactionalMailQueue,
		transactionalMailWorker:        transactionalMailWorker,
		transactionalMailCancel:        transactionalMailCancel,
		transactionalMailDone:          transactionalMailDone,
		notificationMailQueue:          notificationMailQueue,
		notificationMailWorker:         notificationMailWorker,
		notificationMailCancel:         notificationMailCancel,
		notificationMailDone:           notificationMailDone,
		emailNotifier:                  emailNotifier,
		authRateLimit:                  authRateLimit,
		mobileOIDCStartRateLimit:       mobileOIDCStartRateLimit,
		mobileOIDCExchangeRateLimit:    mobileOIDCExchangeRateLimit,
		oauthDCRRateLimit:              oauthDCRRateLimit,
		oauthTokenRateLimit:            oauthTokenRateLimit,
		publicReadRateLimit:            publicReadRateLimit,
		publicStreamAttemptRateLimit:   publicStreamAttemptRateLimit,
		publicStreamHeartbeatInterval:  normalizedPublicStreamInterval(opts.PublicStreamHeartbeatInterval, defaultPublicStreamHeartbeatInterval),
		publicStreamRevalidateInterval: normalizedPublicStreamInterval(opts.PublicStreamRevalidateInterval, defaultPublicStreamRevalidateInterval),
		encryptionKey:                  encKey,
		oidcService:                    opts.OIDCService,
		githubProvider:                 opts.GitHubProvider,
		githubAppSlug:                  opts.GitHubAppSlug,
		githubWebhook:                  opts.GitHubWebhook,
		githubManifest:                 opts.GitHubManifest,
		passwordResetAdminLimiter:      passwordResetAdminLimiter,
		passwordResetRequestLimiter:    passwordResetRequestLimiter,
		firstPasswordStartLimiter:      firstPasswordStartLimiter,
		firstPasswordFinishLimiter:     firstPasswordFinishLimiter,
		oidcLinkStartLimiter:           oidcLinkStartLimiter,
		currentPasswordLimiter:         currentPasswordLimiter,
		secondFactorLimiter:            secondFactorLimiter,
		totpLimiter:                    totpLimiter,
		recoveryCodeLimiter:            recoveryCodeLimiter,
		smtpConfigured:                 smtpConfigured,
		publicBaseURL:                  publicBaseURL,
		trustProxy:                     opts.TrustProxy,
		publicOrigin:                   publicOrigin,
		webFS:                          webFS,
		fileSrv:                        http.FileServer(http.FS(webFS)),
		indexHTML:                      indexHTML,
		landingHTML:                    landingHTML,
		workspaceLandingHTML:           enableLandingWorkspaceEntry(landingHTML),
		landingHTMLByLocale:            landingHTMLByLocale,
		swJS:                           swJS,
		mcpHandler:                     opts.MCPHandler,
		agoraHandler:                   opts.AgoraHandler,
		vapidPublicKey:                 preparedPush.publicKey,
		pushVapidConfigured:            pushVapidConfigured,
		pushStatus:                     preparedPush.status,
		pushDebug:                      pushDebug,
		wallEnabled:                    opts.WallEnabled,
		wallDrawingEnabled:             opts.WallDrawingEnabled && opts.WallEnabled,
		markdownNotesEnabled:           opts.MarkdownNotesEnabled,
		mermaidNotesEnabled:            opts.MermaidNotesEnabled && opts.MarkdownNotesEnabled,
		inlineImagesEnabled: opts.InlineImagesEnabled && mode == "full" && opts.MarkdownNotesEnabled &&
			strings.TrimSpace(opts.DataDir) != "" && opts.AssetBlobs != nil && opts.AssetPending != nil,
		assetBlobs:        opts.AssetBlobs,
		assetPending:      opts.AssetPending,
		assetJanitor:      opts.AssetJanitor,
		attachmentBlobs:   opts.AttachmentBlobs,
		attachmentPending: opts.AttachmentPending,
	}
	server.drawingEnabled = opts.DrawingEnabled && mode == "full"
	attachmentsConfigured := opts.AttachmentsEnabled && mode == "full" && opts.AttachmentBlobs != nil && opts.AttachmentPending != nil
	if opts.AssetBlobs != nil && opts.AssetPending != nil {
		server.assetService = assetapp.NewService(assetapp.ServiceOptions{
			Store:     st,
			Blobs:     opts.AssetBlobs,
			Pending:   opts.AssetPending,
			ReadSlots: opts.AssetReadSlots,
		})
	}
	if server.inlineImagesEnabled {
		server.assetUploadLimit = opts.AssetUploadRateLimit
		if server.assetUploadLimit == nil {
			server.assetUploadLimit = ratelimit.New(60, 10*time.Minute)
		}
		server.assetPublicLimit = opts.AssetPublicRateLimit
		if server.assetPublicLimit == nil {
			server.assetPublicLimit = ratelimit.New(600, time.Minute)
		}
	}
	if attachmentsConfigured {
		service, err := attachmentapp.New(attachmentapp.Options{
			Store: st, Blobs: opts.AttachmentBlobs, Pending: opts.AttachmentPending,
			Policy: attachmentvalidation.SelectPolicy(opts.AttachmentAllowAllTypes), MaxBytes: opts.AttachmentMaxBytes,
		})
		if err != nil {
			logger.Printf("attachments: disabled: %v", err)
		} else {
			server.attachmentService = service
			server.attachmentsEnabled = true
			server.attachmentAllowAllTypes = opts.AttachmentAllowAllTypes
			server.attachmentUploadLimit = opts.AttachmentUploadRateLimit
			if server.attachmentUploadLimit == nil {
				server.attachmentUploadLimit = ratelimit.New(30, 10*time.Minute)
			}
			server.attachmentDownloadLimit = opts.AttachmentDownloadRateLimit
			if server.attachmentDownloadLimit == nil {
				server.attachmentDownloadLimit = ratelimit.New(600, time.Minute)
			}
			uploadGlobal, uploadUser := opts.AttachmentUploadSlots, opts.AttachmentUploadSlotsPerUser
			if uploadGlobal <= 0 {
				uploadGlobal = 8
			}
			if uploadUser <= 0 {
				uploadUser = 2
			}
			downloadGlobal, downloadUser := opts.AttachmentDownloadSlots, opts.AttachmentDownloadSlotsPerUser
			if downloadGlobal <= 0 {
				downloadGlobal = 64
			}
			if downloadUser <= 0 {
				downloadUser = 8
			}
			server.attachmentUploadSlots = newStreamSlots(uploadGlobal, uploadUser, uploadGlobal)
			server.attachmentDownloadSlots = newStreamSlots(downloadGlobal, downloadUser, downloadGlobal)
		}
	}
	if server.assetService != nil {
		server.archiveImportLimit = opts.ArchiveImportRateLimit
		if server.archiveImportLimit == nil {
			server.archiveImportLimit = ratelimit.New(10, 10*time.Minute)
		}
		importDeps := backupimportapp.Options{
			Store:               st,
			Blobs:               opts.AssetBlobs,
			Pending:             opts.AssetPending,
			Validator:           server.assetService,
			AttachmentBlobs:     opts.AttachmentBlobs,
			AttachmentPending:   opts.AttachmentPending,
			StagingSlots:        opts.ArchiveStagingSlots,
			StagingSlotsPerUser: opts.ArchiveStagingSlotsPerUser,
			Limits:              opts.ArchiveLimits,
		}
		if opts.AssetJanitor != nil {
			importDeps.Remover = opts.AssetJanitor
		}
		importDeps.AttachmentRemover = opts.AttachmentFiles
		server.backupImports = backupimportapp.New(importDeps)
	}
	if opts.AbusePolicy != nil {
		server.abusePolicy = *opts.AbusePolicy
	} else {
		server.abusePolicy = abusepolicy.Default()
	}
	if setter, ok := st.(interface {
		SetImportWorkLimits(projects, todos int)
	}); ok {
		setter.SetImportWorkLimits(server.abusePolicy.Safety.MaxProjectsPerImport, server.abusePolicy.Safety.MaxTodosPerImport)
	}
	server.abuseAdmission = ratelimit.NewAdmission(opts.AbuseNow)
	server.anonStreamSlots = newStreamSlots(
		server.abusePolicy.Safety.AnonymousSSEGlobal,
		server.abusePolicy.Safety.AnonymousSSEPerIP,
		server.abusePolicy.Safety.AnonymousSSEPerBoard,
	)
	if binder, ok := opts.MCPHandler.(interface {
		BindMutationAdmitter(func(ctx context.Context, project store.Project) error)
	}); ok {
		binder.BindMutationAdmitter(func(ctx context.Context, project store.Project) error {
			return server.admitMCPExpiringMutation(project, ratelimit.ClientIPFrom(ctx))
		})
	}
	if mode != "anonymous" {
		scheduler := newDueReminderScheduler(st, server.PublishEvent, opts.DueReminderInterval, logger)
		reminderCtx, reminderCancel := context.WithCancel(context.Background())
		server.dueReminderCancel = reminderCancel
		server.dueReminderDone = scheduler.Done()
		go scheduler.Run(reminderCtx)
	}
	server.wallNoteMutations = wallapp.NewRESTNoteService(wallapp.RESTNoteServiceDependencies{
		Roles:     st,
		Mutations: st,
		Refresh:   wallRefreshPublisher{server: server},
	})
	server.wallReplacements = wallapp.NewRESTReplacementService(wallapp.RESTReplacementServiceDependencies{
		Roles:        st,
		Replacements: st,
		Refresh:      wallRefreshPublisher{server: server},
	})
	server.wallDrawingMutations = wallapp.NewRESTDrawingService(wallapp.RESTDrawingServiceDependencies{
		Roles:     st,
		Mutations: st,
		Refresh:   wallRefreshPublisher{server: server},
	})
	server.wallEdgeMutations = wallapp.NewRESTEdgeService(wallapp.RESTEdgeServiceDependencies{
		Roles:     st,
		Mutations: st,
		Refresh:   wallRefreshPublisher{server: server},
	})
	server.wallTransientMutations = wallapp.NewRESTTransientService(wallapp.RESTTransientServiceDependencies{
		Roles:     st,
		Publisher: wallTransientPublisher{server: server},
	})
	server.wallStoryMutations = wallapp.NewRESTStoryService(wallapp.RESTStoryServiceDependencies{
		Roles:     st,
		Mutations: st,
		Refresh:   wallRefreshPublisher{server: server},
	})
	server.projectCreations = projectapp.NewRESTDurableCreationService(st)
	server.anonymousBoardCreations = projectapp.NewAnonymousBoardCreationService(st)
	server.projectUpdates = projectapp.NewRESTUpdateService(projectapp.RESTUpdateServiceDependencies{
		Projects:  st,
		Images:    st,
		Names:     st,
		Publisher: projectUpdatePublisher{server: server},
	})
	projectDeletionDeps := projectapp.RESTDeletionServiceDependencies{
		Projects:  st,
		Publisher: projectDeletionPublisher{server: server},
	}
	if opts.AssetJanitor != nil {
		projectDeletionDeps.AssetFiles = opts.AssetJanitor
	}
	projectDeletionDeps.AttachmentFiles = opts.AttachmentFiles
	server.projectDeletions = projectapp.NewRESTDeletionService(projectDeletionDeps)
	server.projectClaims = projectapp.NewRESTClaimService(projectapp.RESTClaimServiceDependencies{
		Claims:    st,
		Publisher: projectClaimPublisher{server: server},
	})
	// Todo updates carry a transaction-authoritative public-projection marker so
	// private-only due-date changes do not invalidate public boards. Other todo
	// refresh reasons always change the allowlisted public projection.
	// Assignment-driven updates skip this publisher and use todo.assigned.
	boardRefreshPublisher := todoapp.BoardRefreshPublisherFunc(func(ctx context.Context, projectID int64, reason string, entity refresh.Entity) {
		if reason == todoapp.RefreshReasonTodoUpdated {
			server.emitRefreshNeeded(ctx, projectID, reason, entity)
			return
		}
		server.emitPublicRefreshNeeded(ctx, projectID, reason, entity)
	})
	creatorRequestPublisher := todoapp.CreatorNotificationRequestPublisher(server)
	server.todoCreates = todoapp.NewCreateService(todoapp.CreateServiceDependencies{
		Create:  st,
		Refresh: boardRefreshPublisher,
	})
	server.todoDeletes = todoapp.NewDeleteService(todoapp.DeleteServiceDependencies{
		Delete:      st,
		Refresh:     boardRefreshPublisher,
		WallRefresh: wallRefreshPublisher{server: server},
	})
	server.todoMoves = todoapp.NewMoveService(todoapp.MoveServiceDependencies{
		Move:            st,
		Refresh:         boardRefreshPublisher,
		CreatorRequests: creatorRequestPublisher,
	})
	server.todoUpdates = todoapp.NewUpdateService(todoapp.UpdateServiceDependencies{
		Update:          st,
		Refresh:         boardRefreshPublisher,
		CreatorRequests: creatorRequestPublisher,
	})
	server.todoArchival = todoapp.NewRESTArchiveService(todoapp.RESTArchiveServiceDependencies{
		Archive: st,
		Refresh: boardRefreshPublisher,
	})
	server.todoArchiveReads = todoapp.NewArchiveReadService(st)
	server.todoLegacyDeletes = todoapp.NewLegacyDeleteService(todoapp.LegacyDeleteServiceDependencies{
		Projects:    st,
		Delete:      st,
		Refresh:     boardRefreshPublisher,
		WallRefresh: wallRefreshPublisher{server: server},
	})
	server.todoLegacyMoves = todoapp.NewLegacyMoveService(todoapp.LegacyMoveServiceDependencies{
		Move:            st,
		Refresh:         boardRefreshPublisher,
		Projects:        st,
		CreatorRequests: creatorRequestPublisher,
	})
	server.todoLegacyUpdates = todoapp.NewLegacyUpdateService(todoapp.LegacyUpdateServiceDependencies{
		Update:          st,
		Refresh:         boardRefreshPublisher,
		Projects:        st,
		CreatorRequests: creatorRequestPublisher,
	})
	server.todoLinkMutations = todolinkapp.NewRESTMutationService(todolinkapp.RESTMutationServiceDependencies{
		Sources:   st,
		Mutations: st,
		Publisher: todoLinkMutationPublisher{server: server},
	})
	server.sprintDefinitions = sprintapp.NewRESTDefinitionService(sprintapp.RESTDefinitionServiceDependencies{
		Roles:       st,
		Definitions: st,
		Publisher:   sprintDefinitionPublisher{server: server},
	})
	server.sprintLifecycle = sprintapp.NewRESTLifecycleService(sprintapp.RESTLifecycleServiceDependencies{
		Roles:       st,
		Sprints:     st,
		Transitions: st,
		Publisher:   sprintTransitionPublisher{server: server},
	})
	server.sprintDeletions = sprintapp.NewRESTDeletionService(sprintapp.RESTDeletionServiceDependencies{
		Roles:     st,
		Deletions: st,
		Publisher: sprintDeletionPublisher{server: server},
	})
	server.workflowMutations = workflowapp.NewRESTMutationService(workflowapp.RESTMutationServiceDependencies{
		Roles:     st,
		Mutations: st,
		Refresh: workflowapp.BoardRefreshPublisherFunc(func(ctx context.Context, projectID int64, reason string, entity refresh.Entity) {
			server.emitPublicRefreshNeeded(ctx, projectID, reason, entity)
		}),
	})
	server.priorityMutations = priorityapp.NewRESTMutationService(priorityapp.RESTMutationServiceDependencies{
		Roles:     st,
		Mutations: st,
		Refresh: priorityapp.BoardRefreshPublisherFunc(func(ctx context.Context, projectID int64, reason string, entity refresh.Entity) {
			server.emitPublicRefreshNeeded(ctx, projectID, reason, entity)
		}),
	})
	server.customFieldMutations = customfieldapp.NewRESTService(st)
	refreshPublisher := calendarapp.BoardRefreshPublisherFunc(func(ctx context.Context, projectID int64, reason string, entity refresh.Entity) {
		server.emitRefreshNeeded(ctx, projectID, reason, entity)
	})
	server.calendarSources = calendarapp.NewRESTService(calendarapp.RESTServiceDependencies{
		Projects:      st,
		Roles:         st,
		Cipher:        st,
		Sources:       st,
		Refresh:       refreshPublisher,
		AllowLoopback: opts.AllowLoopbackCalendarFeeds,
	})
	server.boardSettings = projectsettingsapp.NewRESTService(projectsettingsapp.RESTServiceDependencies{
		Mutations: st,
		Refresh: projectsettingsapp.BoardRefreshPublisherFunc(func(ctx context.Context, projectID int64, reason string, entity refresh.Entity) {
			server.emitRefreshNeeded(ctx, projectID, reason, entity)
		}),
	})
	fetcher := opts.CalendarFeedFetcher
	if fetcher == nil {
		fetcher = calendarapp.NewHTTPFetcher(opts.AllowLoopbackCalendarFeeds)
	}
	server.agenda = calendarapp.NewAgendaService(calendarapp.AgendaServiceDependencies{
		Sources:   st,
		Snapshots: st,
		Deadlines: st,
		Cipher:    st,
		Fetcher:   fetcher,
		Refresh:   refreshPublisher,
		Now:       opts.AgendaNow,
	})
	server.membershipMutations = membershipapp.NewRESTMutationService(membershipapp.RESTMutationServiceDependencies{
		Mutations: st,
		Members:   st,
		Publisher: membershipMutationPublisher{server: server},
	})
	server.tagColors = tagapp.NewRESTColorService(tagapp.RESTColorServiceDependencies{
		MineColor:          st,
		DurableIDColor:     st,
		TemporaryIDColor:   st,
		DurableNameColor:   st,
		TemporaryNameColor: st,
		Publisher:          tagColorPublisher{server: server},
	})
	server.tagDeletions = tagapp.NewRESTDeletionService(tagapp.RESTDeletionServiceDependencies{
		MineID:        st,
		MineName:      st,
		DurableID:     st,
		TemporaryID:   st,
		Rows:          st,
		BoardNames:    st,
		PersonalNames: st,
		Publisher:     tagDeletionPublisher{server: server},
	})
	server.userCreations = useradminapp.NewRESTCreationService(useradminapp.RESTCreationServiceDependencies{
		Creations: st,
	})
	server.userRoleMutations = useradminapp.NewRESTRoleService(useradminapp.RESTRoleServiceDependencies{
		Mutations:      st,
		ProjectionRead: st,
	})
	server.userDeletions = useradminapp.NewRESTDeletionService(useradminapp.RESTDeletionServiceDependencies{
		Deletions: st,
	})
	server.userPasswordResets = useradminapp.NewRESTPasswordResetService(useradminapp.RESTPasswordResetServiceDependencies{
		RequesterRead: st,
		TargetRead:    st,
		Hashes:        st,
	})
	if opts.MCPHandler != nil {
		opts.MCPHandler.BindCreatorNotificationRequestPublisher(creatorRequestPublisher)
	}
	if mode == "full" && server.githubWebhook != nil {
		webhookCtx, webhookCancel := context.WithCancel(context.Background())
		server.githubWebhookCancel = webhookCancel
		go server.githubWebhook.Run(webhookCtx)
	}
	return server
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Apply proxy-aware scheme and host so cookies and redirects use the client-facing URL.
	if isSecureRequest(r) {
		if r.URL.Scheme != "https" {
			r.URL.Scheme = "https"
		}
		if h := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); h != "" {
			r.URL.Host = h
		}
	}

	start := time.Now()
	// Log immediately to catch requests that hang before completion
	if r.URL.Path == "/api/backup/import" {
		s.logger.Printf("INCOMING: %s %s (Content-Length: %s)", r.Method, r.URL.Path, r.Header.Get("Content-Length"))
	}
	logPath := r.URL.Path
	if logPath == "/api/public" || strings.HasPrefix(logPath, "/api/public/") {
		logPath = "/api/public/board/:slug"
	}
	defer func() {
		s.logger.Printf("%s %s %dms", r.Method, logPath, time.Since(start).Milliseconds())
	}()

	if r.URL.Path == "/healthz" {
		s.handleHealthz(w, r)
		return
	}
	if r.URL.Path == "/attachments" || strings.HasPrefix(r.URL.Path, "/attachments/") {
		s.handleHumanAttachment(w, r)
		return
	}

	if s.agoraHandler != nil && (r.URL.Path == "/agora/v1" || strings.HasPrefix(r.URL.Path, "/agora/v1/")) {
		r = r.WithContext(ratelimit.WithClientIP(r.Context(), s.clientIP(r)))
		s.agoraHandler.ServeHTTP(w, r)
		return
	}

	if s.mcpHandler != nil && strings.HasPrefix(r.URL.Path, mcpAssetsPrefix) {
		r = r.WithContext(ratelimit.WithClientIP(r.Context(), s.clientIP(r)))
		s.handleMCPAssets(w, r)
		return
	}

	if s.mcpHandler != nil && (r.URL.Path == "/mcp" || strings.HasPrefix(r.URL.Path, "/mcp/")) {
		r = r.WithContext(ratelimit.WithClientIP(r.Context(), s.clientIP(r)))
		s.mcpHandler.ServeHTTP(w, r)
		return
	}

	if r.URL.Path == "/.well-known/oauth-protected-resource" || r.URL.Path == publicorigin.MCPResourceMetadataPath {
		s.handleOAuthProtectedResourceMetadata(w, r)
		return
	}
	if r.URL.Path == "/.well-known/oauth-authorization-server" {
		s.handleOAuthASMetadata(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/oauth/") {
		s.handleOAuth(w, r)
		return
	}

	if r.URL.Path == "/api/integrations/github/manifest/callback" {
		s.handleGitHubManifestCallback(w, r)
		return
	}

	if r.URL.Path == "/api/integrations/github/webhook" {
		_, _, receiver := s.githubSnapshot()
		if s.mode != "full" || receiver == nil {
			http.NotFound(w, r)
			return
		}
		receiver.ServeHTTP(w, r)
		return
	}

	if strings.HasPrefix(r.URL.Path, "/api/") {
		s.handleAPI(w, r)
		return
	}

	s.handleSPA(w, r)
}

// requestContext is the HTTP credential-to-actor boundary.
// It may attach actor identity from a valid session cookie, but it does not
// authorize any operation on its own. Handlers may still do coarse
// auth-required checks for HTTP behavior, while store methods remain the
// authority for project/todo/user authorization.
func (s *Server) requestContext(r *http.Request) context.Context {
	ctx := r.Context()

	// Anonymous mode intentionally establishes no actor, even if a valid session
	// cookie is present. This keeps anonymous temp boards creator-less and out of
	// authenticated user listings.
	ctx = ratelimit.WithClientIP(ctx, s.clientIP(r))

	if s.mode == "anonymous" {
		return ctx // Do not extract user from session cookie
	}

	// Best-effort actor establishment only. Missing/invalid cookies fall through
	// as unauthenticated requests; later handler/store code decides whether that
	// is allowed for the specific operation.
	c, err := r.Cookie("scrumboy_session")
	if err != nil || c == nil || c.Value == "" {
		return ctx
	}
	u, err := s.store.GetUserBySessionToken(ctx, c.Value)
	if err != nil {
		return ctx
	}
	ctx = store.WithUserID(ctx, u.ID)
	ctx = store.WithServiceIdentity(ctx, u.ID, u.IsService)
	ctx = store.WithUserEmail(ctx, u.Email)
	ctx = store.WithUserName(ctx, u.Name)
	return ctx
}

func (s *Server) storeMode() store.Mode {
	mode, _ := store.ParseMode(s.mode)
	if mode == "" {
		return store.ModeFull // Default
	}
	return mode
}

// ShutdownPublicStreams closes every public SSE stream and rejects new public
// stream admission. It is idempotent. Register it with
// http.Server.RegisterOnShutdown so open public streams do not hold graceful
// HTTP shutdown until its deadline; Close also calls it.
func (s *Server) ShutdownPublicStreams() {
	if s.publicHub != nil {
		s.publicHub.Shutdown()
	}
}

// Close stops accepting new delivery-queue entries, links each worker's
// retry context to ctx (so observing ctx cancellation stops further
// drain/retry work—including an already-running flush), cancels each
// worker's accept loop, and waits (also bounded by ctx) for the drain to
// finish. An in-flight send may complete under its own transport timeout.
// Once a worker observes close-context cancellation, it starts no further
// queued item or send attempt. Call from main on shutdown.
func (s *Server) Close(ctx context.Context) {
	s.githubMu.Lock()
	s.githubClosed = true
	githubCancel := s.githubWebhookCancel
	githubWorker := s.githubWebhook
	s.githubMu.Unlock()
	s.ShutdownPublicStreams()
	// The reminder scheduler is a producer for the webhook and mail workers, so it
	// stops and finishes publishing before they are sealed; otherwise a tick that
	// already committed its claims would hand reminders to consumers that no longer
	// accept them and, delivery being at-most-once, lose them for good.
	if s.dueReminderCancel != nil {
		s.dueReminderCancel()
	}
	if s.dueReminderDone != nil {
		select {
		case <-s.dueReminderDone:
		case <-ctx.Done():
			s.logger.Printf("shutdown: due reminder scheduler did not finish before deadline")
		}
	}
	if s.webhookDispatcher != nil && !s.webhookDispatcher.Close(ctx) {
		s.logger.Printf("shutdown: durable webhook admissions did not finish before deadline")
	}
	if s.webhookQueue != nil {
		s.webhookQueue.Seal()
	}
	if s.transactionalMailQueue != nil {
		s.transactionalMailQueue.Seal()
	}
	if s.notificationMailQueue != nil {
		s.notificationMailQueue.Seal()
	}
	if s.webhookWorker != nil {
		s.webhookWorker.beginShutdown(ctx)
	}
	if s.transactionalMailWorker != nil {
		s.transactionalMailWorker.beginShutdown(ctx)
	}
	if s.notificationMailWorker != nil {
		s.notificationMailWorker.beginShutdown(ctx)
	}
	if s.webhookCancel != nil {
		s.webhookCancel()
	}
	if s.durableWebhookCancel != nil {
		s.durableWebhookCancel()
	}
	if githubCancel != nil {
		githubCancel()
	}
	if s.transactionalMailCancel != nil {
		s.transactionalMailCancel()
	}
	if s.notificationMailCancel != nil {
		s.notificationMailCancel()
	}

	for _, w := range []struct {
		name string
		done <-chan struct{}
	}{
		{"webhook", s.webhookDone},
		{"durable webhook", s.durableWebhookDone},
		{"github inbound", func() <-chan struct{} {
			if githubWorker != nil && githubCancel != nil {
				return githubWorker.Done()
			}
			return nil
		}()},
		{"transactional mail", s.transactionalMailDone},
		{"notification mail", s.notificationMailDone},
	} {
		if w.done == nil {
			continue
		}
		select {
		case <-w.done:
		case <-ctx.Done():
			s.logger.Printf("shutdown: %s worker flush did not finish before deadline", w.name)
		}
	}
}

// PublishEvent sends an event through the fanout to all consumers (SSE bridge, webhooks, etc.).
// Best-effort: callers should not fail HTTP requests on publish errors.
func (s *Server) PublishEvent(ctx context.Context, e eventbus.Event) {
	if s.fanout == nil {
		return
	}
	_ = s.fanout.Publish(ctx, e)
}

// PublishCreatorNotificationRequest records the internal consideration request,
// then performs the Phase 3 fresh-access check. Neither internal event is
// exposed verbatim. Email arbitrates independent categories from the request,
// while SSE requires the authorized event. Both repeat current-access checks at
// their delivery boundaries; push and webhooks remain excluded.
func (s *Server) PublishCreatorNotificationRequest(ctx context.Context, request todoapp.CreatorNotificationRequest) {
	payload, err := json.Marshal(eventbus.TodoCreatorNotificationRequestedPayload{
		ProjectID:             request.ProjectID,
		ProjectSlug:           request.ProjectSlug,
		TodoID:                request.TodoID,
		LocalID:               request.LocalID,
		Title:                 request.Title,
		ActivityReason:        request.ActivityReason,
		FromName:              request.FromName,
		ToName:                request.ToName,
		CreatedByUserID:       request.CreatedByUserID,
		ActorUserID:           request.ActorUserID,
		MaterialChanged:       request.MaterialChanged,
		AssignmentChanged:     request.AssignmentChanged,
		ToAssigneeUserID:      request.ToAssigneeUserID,
		CardActivityCandidate: request.CardActivityCandidate,
	})
	if err != nil {
		return
	}
	s.PublishEvent(ctx, eventbus.Event{
		Type:      eventbus.TodoCreatorNotificationRequestedEventType,
		ProjectID: request.ProjectID,
		Payload:   payload,
	})

	authorized, ok, err := s.creatorNotificationAuthorizer.Authorize(ctx, request)
	if err != nil {
		if s.logger != nil {
			s.logger.Printf(
				"creator notification authorization lookup failed project_id=%d recipient_user_id=%d: %v",
				request.ProjectID,
				request.CreatedByUserID,
				err,
			)
		}
		return
	}
	if !ok {
		return
	}
	s.publishAuthorizedCreatorNotification(ctx, authorized)
}

func (s *Server) publishAuthorizedCreatorNotification(ctx context.Context, authorized todoapp.AuthorizedCreatorNotification) {
	payload, err := json.Marshal(eventbus.TodoCreatorNotificationRecipientAuthorizedPayload{
		ProjectID:             authorized.ProjectID,
		ProjectSlug:           authorized.ProjectSlug,
		TodoID:                authorized.TodoID,
		LocalID:               authorized.LocalID,
		Title:                 authorized.Title,
		ActivityReason:        authorized.ActivityReason,
		FromName:              authorized.FromName,
		ToName:                authorized.ToName,
		RecipientUserID:       authorized.RecipientUserID,
		ActorUserID:           authorized.ActorUserID,
		MaterialChanged:       authorized.MaterialChanged,
		AssignmentChanged:     authorized.AssignmentChanged,
		ToAssigneeUserID:      authorized.ToAssigneeUserID,
		CardActivityCandidate: authorized.CardActivityCandidate,
	})
	if err != nil {
		return
	}
	s.PublishEvent(ctx, eventbus.Event{
		Type:      eventbus.TodoCreatorNotificationRecipientAuthorizedEventType,
		ProjectID: authorized.ProjectID,
		Payload:   payload,
	})
}

// PublishTodoLifecycle emits todo.created/updated/moved/deleted through the event bus.
// Designed to be passed to store.SetTodoLifecyclePublisher; the store calls it only after a
// successful commit, so REST and MCP mutations publish identically. Stable user ids were
// already captured inside that mutation transaction; this projection performs no identity lookup.
func (s *Server) PublishTodoLifecycle(ctx context.Context, e store.TodoLifecycleEvent) {
	p := eventbus.TodoLifecyclePayload{
		ProjectID:            e.Todo.ProjectID,
		ProjectSlug:          e.ProjectSlug,
		TodoID:               e.Todo.ID,
		LocalID:              e.Todo.LocalID,
		Title:                e.Todo.Title,
		ColumnKey:            e.Todo.ColumnKey,
		AssigneeUserID:       e.Todo.AssigneeUserID,
		ActorUserID:          e.ActorUserID,
		AssigneeStableUserID: e.AssigneeStableUserID,
		ActorStableUserID:    e.ActorStableUserID,
		ChangedFields:        e.ChangedFields,
		FromColumnKey:        e.FromColumnKey,
		ToColumnKey:          e.ToColumnKey,
		FromColumnName:       e.FromColumnName,
		ToColumnName:         e.ToColumnName,
	}
	payload, err := json.Marshal(p)
	if err != nil {
		return
	}
	s.PublishEvent(ctx, eventbus.Event{
		Type:      e.Type,
		ProjectID: e.Todo.ProjectID,
		Payload:   payload,
	})
}

// PublishTodoAssigned emits a "todo.assigned" event through the event bus.
// Designed to be passed to store.SetTodoAssignedPublisher.
func (s *Server) PublishTodoAssigned(ctx context.Context, projectID, todoID, localID int64, title, projectSlug, activityReason string, from, to *int64, actorUserID int64, facts store.TodoAssignedMutationFacts) {
	payload, _ := json.Marshal(eventbus.TodoAssignedPayload{
		ProjectID:       projectID,
		ProjectSlug:     projectSlug,
		TodoID:          todoID,
		LocalID:         localID,
		Title:           title,
		Reason:          "todo_assigned",
		ActivityReason:  activityReason,
		FromAssigneeUID: from,
		ToAssigneeUID:   to,
		ActorUserID:     actorUserID,
	})
	effectCtx := withPublicProjectionChange(withTodoAssignedMutationFacts(ctx, facts), facts.PublicProjectionChanged)
	s.PublishEvent(effectCtx, eventbus.Event{
		Type:      "todo.assigned",
		ProjectID: projectID,
		Payload:   payload,
	})
}
