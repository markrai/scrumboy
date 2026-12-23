// Domain and API types
// Types reflect current runtime reality, not desired future shape

// Union types for string literals
export const NO_PRIORITY_FILTER_VALUE = '**none**';

export type TodoStatus = string;
export type ProjectView = 'list' | 'grid';
export type RouteName = 'projects' | 'dashboard' | 'boardBySlug' | 'archiveBySlug' | 'reset-password' | 'login' | 'notfound';
export type MobileTab = string;

/**
 * Access mode of the rendered board. It is derived only from the endpoint that
 * successfully supplied the board data, never from whether a user is signed in:
 * - member: the authenticated member board route (role semantics unchanged);
 * - temporary: an anonymous/temporary board through the existing board route;
 * - public: the isolated read-only public projection. Public access carries no
 *   role, project ID, or user identity and grants no mutation capability.
 */
export type BoardAccess =
  | { readonly kind: 'member' }
  | { readonly kind: 'temporary' }
  | { readonly kind: 'public'; readonly readOnly: true };
export type Theme = 'system' | 'dark' | 'light';

// Core domain types
export interface Todo {
  id: number;
  localId: number;
  title: string;
  body?: string;
  status: TodoStatus;
  columnKey?: string;
  tags?: string[];
  estimationPoints?: number | null;
  assigneeUserId?: number | null;
  createdByUserId?: number | null;
  sprintId?: number | null;
  priorityKey?: string | null;
  createdAt?: string;
  updatedAt?: string;
  doneAt?: string;
  archivedAt?: string;
  /** Optional deadline, RFC 3339 UTC. */
  dueAt?: string | null;
  /** Typed custom field values by field key (text/url: string, number: number). */
  customFields?: Record<string, string | number>;
}

export interface PriorityTier {
  key: string;
  name: string;
  color: string;
  position: number;
}

export interface Tag {
  name: string;
  /** Server-owned name to send through name-based write APIs; empty means ID-only. */
  canonicalName?: string;
  color?: string;
  count: number;
  // Latest updatedAt among active stories currently carrying this tag.
  lastActiveAt?: string;
  // tagId is present only for board-scoped tags; grouped personal labels omit it.
  tagId?: number;
  // deleteScope is "mine", "project", or "none"; canDelete is a compatibility alias.
  deleteScope?: 'mine' | 'project' | 'none';
  canDelete?: boolean;
  // false for durable board-scoped tags when the viewer cannot change shared tags.color.
  canUpdateColor?: boolean;
}

export interface Project {
  id: number;
  name: string;
  image?: string;
  dominantColor: string;
  defaultSprintWeeks?: number;
  sprintsEnabled?: boolean;
  estimationMode?: string;
  expiresAt?: string; // ISO date string for temporary boards
  creatorUserId?: number; // NULL for anonymous temp boards
  slug?: string;
  /** Current user's role in this project; present only in list response. Use to gate Delete/Rename. */
  role?: string;
}

export interface AgendaEvent {
  id: string;
  sourceId: number;
  calendarName: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  location: string;
  provider: string;
  hostKind?: string;
}

export interface AgendaDeadline {
  localId: number;
  title: string;
  columnKey: string;
  dueAt: string;
}

export interface Agenda {
  enabled: boolean;
  timezone?: string;
  title?: string;
  color?: string;
  stale?: boolean;
  fetchedAt?: string | null;
  error?: string | null;
  events?: AgendaEvent[];
  day?: string;
  asOf?: string;
  deadlines?: AgendaDeadline[];
}

export interface Board {
  project: Project;
  tags: Tag[];
  columnOrder?: Array<{ key: string; name: string; color?: string; isDone: boolean; position?: number }>;
  priorityOrder?: PriorityTier[];
  columns: Record<string, Todo[]>;
  columnsMeta?: Record<string, { hasMore: boolean; nextCursor: string | null; totalCount?: number }>;
  agenda?: Agenda;
}

export interface LanePageResponse {
  items: Todo[];
  nextCursor?: string | null;
  hasMore: boolean;
}

export interface ArchivePageResponse {
  todos: Todo[];
  nextCursor?: string | null;
  hasMore: boolean;
}

export type TodoArchiveTargetState = 'archived' | 'active';

export interface TodoArchiveBatchResult {
  targetState: TodoArchiveTargetState;
  requestedCount: number;
  transitionedCount: number;
  unchangedCount: number;
  transitionedLocalIds: number[];
  unchangedLocalIds: number[];
  transitionedAt?: string | null;
}

export interface User {
  id: number;
  name?: string;
  email?: string;
  image?: string | null;
  isBootstrap?: boolean;
  systemRole?: string;
  capabilities?: { createBoards: boolean };
  twoFactorEnabled?: boolean;
  hasLocalPassword?: boolean;
  oidcLinked?: boolean;
  isService?: boolean;
}

export interface ApiToken {
  id: number | string;
  name?: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
  isService?: boolean;
}

export interface ApiTokenCreateResponse extends ApiToken {
  token: string;
}

export interface ActiveSprintInfo {
  id: number;
  name: string;
  startAt: number;
  endAt: number;
}

export interface SprintSectionInfo {
  id?: number | null;
  name: string;
  state?: string;
  startAt?: number;
  endAt?: number;
}

export interface DashboardProject {
  projectId: number;
  projectName: string;
  projectSlug: string;
  activeSprint: ActiveSprintInfo | null;
  sprintSections?: SprintSectionInfo[];
}

export interface AssignedSplit {
  sprintStories: number;
  sprintPoints: number;
  backlogStories: number;
  backlogPoints: number;
}

export interface SprintCompletion {
  totalStories: number;
  doneStories: number;
  totalPoints: number;
  donePoints: number;
}

export interface WeeklyThroughputPoint {
  weekStart: string;
  stories: number;
  points: number;
}

export interface OldestWip {
  localId: number;
  title: string;
  ageDays: number;
  projectName: string;
  projectSlug: string;
}

export interface DashboardSummary {
  assignedCount: number;
  totalAssignedStoryPoints: number;
  pointsCompletedThisWeek?: number;
  storiesCompletedThisWeek?: number;
  projects?: DashboardProject[];
  assignedSplit?: AssignedSplit | null;
  sprintCompletion?: SprintCompletion | null;
  sprintCompletionAllUsers?: SprintCompletion | null;
  wipCount?: number;
  wipInProgressCount?: number;
  wipTestingCount?: number;
  weeklyThroughput?: WeeklyThroughputPoint[];
  avgLeadTimeDays?: number | null;
  oldestWip?: OldestWip | null;
}

export interface DashboardTodo {
  id: number;
  localId: number;
  title: string;
  projectId: number;
  projectName: string;
  projectSlug: string;
  projectImage?: string;
  projectDominantColor: string;
  estimationPoints?: number | null;
  sprintId?: number | null;
  priorityKey?: string | null;
  status: TodoStatus;
  statusName: string;
  statusColor: string;
  updatedAt: string;
}

export interface DashboardTodosResponse {
  items: DashboardTodo[];
  nextCursor?: string;
}

export type WebPushState = 'enabled' | 'not_configured' | 'invalid' | 'unavailable';

export type WebPushReason =
  | 'invalid_subscriber'
  | 'invalid_vapid_public_key'
  | 'invalid_vapid_private_key'
  | 'initialization_failed';

export interface WebPushStatus {
  state: WebPushState;
  reason: WebPushReason | null;
}

export interface EmailNotifyPref {
  v: 2;
  enabled: boolean;
  assigned: boolean;
  createdByMe: boolean;
  cardActivity: boolean;
  sprintActivity: boolean;
  projectActivity: boolean;
  addedToProject: boolean;
}

export type EmailNotifyPreferenceStatus = 'idle' | 'loading' | 'ready' | 'saving' | 'error';

export interface EmailNotifyPreferenceState {
  userId: number | null;
  status: EmailNotifyPreferenceStatus;
  value: EmailNotifyPref | null;
}

// API-specific response shapes
export interface AuthStatusResponse {
  user?: User | null;
  bootstrapAvailable?: boolean;
  mode?: 'anonymous' | 'full';
  pushConfigured?: boolean;
  push?: WebPushStatus;
  selfServicePasswordResetEnabled?: boolean;
  emailNotifyAvailable?: boolean;
  oidcEnabled?: boolean;
  mobileOidcEnabled?: boolean;
  localAuthEnabled?: boolean;
  wallEnabled?: boolean;
  markdownNotesEnabled?: boolean;
  mermaidNotesEnabled?: boolean;
  /** Effective inline-images capability (presentation only). */
  inlineImagesEnabled?: boolean;
  /** Effective project-attachments capability (presentation only). */
  attachmentsEnabled?: boolean;
  drawingEnabled?: boolean;
  wallDrawingEnabled?: boolean;
  /** Effective Full Mode public-projects capability (presentation only). */
  publicProjectsEnabled?: boolean;
  /** Effective Full Mode landing override (/ is marketing, /_app is the workspace). */
  landingPageEnabled?: boolean;
}

export interface BoardResponse extends Board {
  // Board response matches Board interface
}

export interface WorkflowLaneDraft {
  key: string;
  name: string;
  color: string;
  position: number;
  isDone: boolean;
}

export interface CreateProjectPayload {
  name: string;
  workflow?: WorkflowLaneDraft[];
}

export interface ProjectsResponse extends Array<Project> {
  // Projects response is an array of Project
}

export interface BackupPreviewResponse {
  projects: number;
  todos: number;
  tags: number;
  links?: number;
  willDelete?: number;
  willUpdate?: number;
  willCreate?: number;
  /** Images in a .sbz archive preview. */
  assets?: number;
  assetBytes?: number;
  warnings?: string[];
}

export interface BackupImportResponse {
  // Response shape TBD based on actual API
  // Using unknown for now to avoid assumptions
  [key: string]: unknown;
}

export interface TrelloImportPreviewResponse {
  boardName: string;
  openLists: number;
  closedLists: number;
  cards: number;
  archivedCards: number;
  labels: number;
  membersReferenced: number;
  checklists: number;
  checklistItems: number;
  commentCardActions: number;
  attachments: number;
  customFieldItems: number;
  detectedDoneColumn: string;
  detectedDoneReason?: string;
  hardErrors: string[];
  warnings: string[];
}

export interface TrelloImportResponse {
  project: {
    id: number;
    name: string;
    slug: string;
  };
  summary: {
    projects: number;
    todos: number;
    labels: number;
    openLists: number;
    closedLists: number;
    archivedCards: number;
    checklists: number;
    checklistItems: number;
    commentCardActions: number;
    attachments: number;
    customFieldItems: number;
  };
  warnings?: string[];
}

export interface TagResponse extends Array<Tag> {
  // Tag response is an array of Tag
}

export interface BacklogSizePoint {
  date: string;
  incompleteCount?: number;
  totalScope?: number;
  incompletePoints?: number;
  totalScopePoints?: number;
  newTodosCount?: number;
}

export interface RealBurndownPoint {
  date: string;
  remainingWork?: number;
  initialScope: number;
  remainingPoints?: number;
  initialScopePoints?: number;
}
