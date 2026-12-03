import { current } from './state.js';
export { getTagsFromUrl } from './board-filter-url.js';
export function getRoute() {
    return current.route;
}
export function getProjectId() {
    return current.projectId;
}
export function getSlug() {
    return current.slug;
}
export function getBoard() {
    return current.board;
}
export function getBoardAccess() {
    return current.boardAccess;
}
export function getSearch() {
    return current.search;
}
/** Sprint filter from URL: null = "All" (omit param), "scheduled" = in-sprint, "unscheduled" = backlog, or numeric string = specific sprint. */
export function getSprintIdFromUrl() {
    const v = typeof window !== "undefined" ? new URL(window.location.href).searchParams.get("sprintId") : null;
    return v === "" ? null : (v || null);
}
/** Assignee filter from URL: null = "All" (omit param), "unassigned", "me", or a numeric user ID string. */
export function getAssigneeFromUrl() {
    const v = typeof window !== "undefined" ? new URL(window.location.href).searchParams.get("assignee") : null;
    return v === "" ? null : (v || null);
}
/** Sort order from URL: null = default manual drag-rank order (omit param), "newest", or "oldest". */
export function getSortFromUrl() {
    const v = typeof window !== "undefined" ? new URL(window.location.href).searchParams.get("sort") : null;
    return v === "" ? null : (v || null);
}
/** Priority filter from URL: null = "All priorities" (omit param), "**none**" = no priority set, or a priority tier key. */
export function getPriorityFromUrl() {
    const v = typeof window !== "undefined" ? new URL(window.location.href).searchParams.get("priority") : null;
    return v === "" ? null : (v || null);
}
export function getOpenTodoSegment() {
    return current.openTodoSegment;
}
export function getEditingTodo() {
    return current.editingTodo;
}
export function getMobileTab() {
    return current.mobileTab;
}
export function getAvailableTags() {
    return current.availableTags;
}
export function getAvailableTagsMap() {
    return current.availableTagsMap;
}
export function getAutocompleteSuggestion() {
    return current.autocompleteSuggestion;
}
export function getTagColors() {
    return current.tagColors;
}
export function getProjectView() {
    return current.projectView;
}
export function getUser() {
    return current.user;
}
export function getProjects() {
    return current.projects;
}
export function getSettingsProjectId() {
    return current.settingsProjectId;
}
export function getAuthStatusAvailable() {
    return current.authStatusAvailable;
}
export function getAuthStatusChecked() {
    return current._authStatusChecked;
}
export function getBootstrapAvailable() {
    return current._bootstrapAvailable;
}
export function getPushConfigured() {
    return !!current._pushConfigured;
}
export function getPushStatus() {
    return current._pushStatus ?? null;
}
export function getSelfServicePasswordResetEnabled() {
    return !!current._selfServicePasswordResetEnabled;
}
export function getEmailNotifyAvailable() {
    return !!current._emailNotifyAvailable;
}
export function getEmailNotifyPreferenceState() {
    return current.emailNotifyPreference;
}
export function getOidcEnabled() {
    return !!current._oidcEnabled;
}
export function getMobileOidcEnabled() {
    return !!current._mobileOidcEnabled;
}
export function getLocalAuthEnabled() {
    return current._localAuthEnabled !== false;
}
export function getWallEnabled() {
    return !!current._wallEnabled;
}
export function getMarkdownNotesEnabled() {
    return !!current._markdownNotesEnabled;
}
export function getMermaidNotesEnabled() {
    return !!current._mermaidNotesEnabled;
}
export function getInlineImagesEnabled() {
    return !!current._inlineImagesEnabled;
}
export function getAttachmentsEnabled() {
    return !!current._attachmentsEnabled;
}
export function getPublicProjectsEnabled() {
    return !!current._publicProjectsEnabled;
}
export function getLandingPageEnabled() {
    return !!current._landingPageEnabled;
}
export function getProjectsTab() {
    return current.projectsTab;
}
export function getSettingsActiveTab() {
    return current.settingsActiveTab;
}
export function getBackupImportBtn() {
    return current.backupImportBtn;
}
export function getBackupData() {
    return current.backupData;
}
export function getBackupPreview() {
    return current.backupPreview;
}
export function getTrelloImportBtn() {
    return current.trelloImportBtn;
}
export function getTrelloImportData() {
    return current.trelloImportData;
}
export function getTrelloImportPreview() {
    return current.trelloImportPreview;
}
export function getTrelloImportResult() {
    return current.trelloImportResult;
}
export function getBoardMembers() {
    return current.boardMembers ?? [];
}
export function getDashboardSummary() {
    return current.dashboardSummary;
}
export function getDashboardTodos() {
    return current.dashboardTodos ?? [];
}
export function getDashboardNextCursor() {
    return current.dashboardNextCursor ?? null;
}
export function getDashboardLoading() {
    return !!current.dashboardLoading;
}
export function getDashboardTodoSort() {
    return current.dashboardTodoSort === 'board' ? 'board' : 'activity';
}
export function getBoardLaneMeta() {
    return current.boardLaneMeta ?? {
        backlog: { hasMore: false, nextCursor: null, loading: false },
        not_started: { hasMore: false, nextCursor: null, loading: false },
        doing: { hasMore: false, nextCursor: null, loading: false },
        testing: { hasMore: false, nextCursor: null, loading: false },
        done: { hasMore: false, nextCursor: null, loading: false },
    };
}
/** Display count for a lane: total in lane when paged (totalCount), else columns length. */
export function getLaneDisplayCount(status) {
    const board = current.board;
    const meta = current.boardLaneMeta?.[status];
    if (meta?.totalCount !== undefined && meta.totalCount !== null)
        return meta.totalCount;
    return (board?.columns[status] ?? []).length;
}
