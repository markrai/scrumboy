import { app, settingsDialog } from '../dom/elements.js';
import { apiFetch } from '../api.js';
import { ingestProjectsFromApp } from '../core/notifications.js';
import { fetchProjectMembers, invalidateMembersCache } from '../members-cache.js';
import { navigate } from '../router.js';
import { escapeHTML, showToast, processImageFile, showConfirmDialog, showPromptDialog } from '../utils.js';
import { FIELD_TOOLTIPS, fieldLabelHTML, titleAttr } from '../field-tooltips.js';
import { apiErrorMessage, I18N_LOCALE_CHANGED, t } from '../i18n/index.js';
import { getAssigneeFromUrl, getBoard, getMobileTab, getPriorityFromUrl, getSlug, getTagsFromUrl, getSearch, getSortFromUrl, getSprintIdFromUrl, getEditingTodo, getProjectId, getTagColors, getUser, getBoardLaneMeta, getLaneDisplayCount, getBoardMembers, getWallEnabled, } from '../state/selectors.js';
import { setProjectId, setBoard, setOpenTodoSegment, setMobileTab, setTagColors, setSettingsActiveTab, setBoardAccess, setBoardMembers, setLaneLoading, appendLaneTodos, } from '../state/mutations.js';
import { appendTagParams, normalizeBoardTagFilters, sameOrderedTags } from '../state/board-filter-url.js';
import { isAnonymousBoard, isTemporaryBoard } from '../utils.js';
import { accessForMemberRouteBoard } from '../state/board-access.js';
import { openTodoDialog } from '../dialogs/todo.js';
import { renderSettingsModal } from '../dialogs/settings.js';
import { initDnD, columnsSpec, setDnDColumns, dragInProgress, dragJustEnded } from '../features/drag-drop.js';
import { boardDragRevision, boardMoveRecovery, completeBoardMoveRecovery, isBoardMovePending, withBoardRequestDeadline } from '../features/board-drag-state.js';
import { setContextMenuStatus, setContextMenuRole, setContextMenuStory } from '../features/context-menu-button.js';
import { NO_PRIORITY_FILTER_VALUE } from '../types.js';
import { applyMobileLaneTabStyles, buildMobileTabsInnerHtml, } from './mobile-lane-tabs.js';
import { registerBoardRefresher, registerSprintsRefresher, getBoardLimitPerLaneFloor, resetBoardLimitPerLaneFloor, getDefaultCardsPerLane, consumeForcePreferenceLimit } from '../orchestration/board-refresh.js';
import { boardSprintsEnabled, normalizeSprints } from '../sprints.js';
import { on, off } from '../events.js';
import { recordLocalMutation, } from '../realtime/guard.js';
import { buildBoardColumnsHtml, buildFiltersHtml, buildNoResultsHtml, buildOmniFilterRowHtml, buildTopbarHtml, buildPriorityTierMap, buildDoneColumnKeys, getBoardColumns, visibleBoardLaneCount, renderVoiceCommandTriggerHtml, renderTodoCard, } from './board-rendering.js';
import { AGENDA_COLUMN_KEY, agendaMobileTabCount, agendaLaneColor, agendaLaneTitle, agendaMobileTabAriaLabel, agendaMobileTabInnerHtml, applyAgendaScrollAfterRender, buildAgendaColumnHtml, captureAgendaListScroll, flushAgendaInitialScroll, isAgendaEnabled, registerAgendaDayRefresh } from './board-agenda.js';
import { clearTodoMultiSelection, ensureBulkEditUi, getSelectedTodoIds, isSelectMode, pruneSelectionToRenderedBoard, selectRangeTo, syncSelectionClasses, toggleTodoSelection, updateBulkEditBar, } from './board-selection.js';
import { bootstrapLoadedBoardView } from './board-load-bootstrap.js';
import { bindBoardFilterUi, clearSprintChipData, clearSprintChipDataIfSlugChanged, computeBoardChipsRender, ensureSprintSubscription, getSprintChipDataForSlug, hasSprintChipDataForSlug, cancelPendingSearchReload, resetBoardFilterUiState, setSprintChipDataForSlug, updateChipsOnly, updateOmniTagPills, } from './board-filters.js';
export { notifySprintStateChanged } from './board-filters.js';
import { attachBoardInteractionListeners, clearPendingRealtimeRefresh, connectBoardEvents, debugLog, disconnectBoardEvents, markBoardLoadSucceeded, refetchBoardFromRealtime, runWhileTodoDialogOpening, setInitialBoardLoadInFlight, } from './board-realtime.js';
import { canShowVoiceCommands } from './board-command-capabilities.js';
import { getVoiceFlowEnabledPreference } from '../core/voiceflow-preferences.js';
import { applyWrapLanesClass } from '../core/wrap-lanes-preferences.js';
import { BOARD_FILTER_LAYOUT_CHANGED_EVENT, getBoardFilterLayoutPreference, } from '../core/board-filter-layout-preferences.js';
import { appHomePath } from '../app-home.js';
// Symbol for idempotent listener attachment
const BOUND_FLAG = Symbol('bound');
const HIGHLIGHT_CLASS = "card--highlight";
// Global variable to track user's role in current project
let currentUserProjectRole = null;
// Track last project ID we fetched members for to prevent duplicate fetches
let lastFetchedProjectId = null;
let boardLoadSequence = 0;
let sprintVocabularyLoadSequence = 0;
let resolverController = null;
let highlightRafId = null;
let highlightTimeoutId = null;
function getVoiceCommandContext() {
    const board = getBoard();
    const user = getUser();
    const projectId = getProjectId();
    const projectSlug = getSlug();
    if (!user || !board || projectId == null || !projectSlug)
        return null;
    return {
        userId: user.id,
        projectId,
        projectSlug,
        board,
        members: getBoardMembers(),
        role: currentUserProjectRole,
    };
}
/** Read-only current-board seam consumed only by the lazily loaded device evaluator. */
export function getVoiceCreateDryRunBoardPorts() {
    return Object.freeze({
        getContext: getVoiceCommandContext,
        refreshBoard: async () => {
            const context = getVoiceCommandContext();
            if (!context)
                throw new Error('context_unavailable');
            await loadBoardBySlug(context.projectSlug, getTagsFromUrl(), getSearch(), getSprintIdFromUrl(), getAssigneeFromUrl(), getSortFromUrl(), getPriorityFromUrl());
        },
    });
}
function canUseVoiceCommandContext(context) {
    return getVoiceFlowEnabledPreference() && !!context && canShowVoiceCommands({
        projectId: context.projectId,
        projectSlug: context.projectSlug,
        role: context.role,
        isTemporary: isTemporaryBoard(context.board),
        isAnonymous: isAnonymousBoard(context.board),
    });
}
function canShowVoiceCommandsForBoard(projectId, board) {
    return getVoiceFlowEnabledPreference() && canShowVoiceCommands({
        projectId,
        projectSlug: board.project?.slug,
        role: currentUserProjectRole,
        isTemporary: isTemporaryBoard(board),
        isAnonymous: isAnonymousBoard(board),
    });
}
function memberRoleLabel(role) {
    const normalized = String(role || "").toLowerCase();
    if (normalized === "viewer" || normalized === "contributor" || normalized === "maintainer") {
        return t(`board.members.role.${normalized}`);
    }
    return role;
}
function bindVoiceCommandButton() {
    const voiceCommandBtn = document.getElementById("voiceCommandBtn");
    if (!voiceCommandBtn || voiceCommandBtn[BOUND_FLAG])
        return;
    voiceCommandBtn.addEventListener("click", async () => {
        const openingContext = getVoiceCommandContext();
        if (!canUseVoiceCommandContext(openingContext)) {
            showToast(t("board.voice.unavailable"));
            return;
        }
        const initialProjectId = openingContext.projectId;
        const initialProjectSlug = openingContext.projectSlug;
        const initialUserId = openingContext.userId;
        try {
            const { openVoiceFlow } = await import("../voice/entry.js");
            const latestContext = getVoiceCommandContext();
            if (!canUseVoiceCommandContext(latestContext)
                || latestContext.userId !== initialUserId
                || latestContext.projectId !== initialProjectId
                || latestContext.projectSlug !== initialProjectSlug) {
                showToast(t("board.voice.boardChanged"));
                return;
            }
            await openVoiceFlow({
                initialUserId,
                initialProjectId,
                initialProjectSlug,
                getContext: getVoiceCommandContext,
                refreshBoard: async () => {
                    const context = getVoiceCommandContext();
                    if (!context || context.userId !== initialUserId || context.projectId !== initialProjectId || context.projectSlug !== initialProjectSlug)
                        return;
                    await loadBoardBySlug(context.projectSlug, getTagsFromUrl(), getSearch(), getSprintIdFromUrl(), getAssigneeFromUrl(), getSortFromUrl(), getPriorityFromUrl());
                },
                openTodo: async (localId) => {
                    const context = getVoiceCommandContext();
                    if (!context || context.userId !== initialUserId || context.projectId !== initialProjectId || context.projectSlug !== initialProjectSlug)
                        return;
                    navigate(`/${context.projectSlug}/t/${localId}`);
                },
                recordMutation: recordLocalMutation,
                showMessage: showToast,
            });
        }
        catch (err) {
            showToast(apiErrorMessage(err, { fallbackKey: "board.voice.loadFailed" }));
        }
    });
    voiceCommandBtn[BOUND_FLAG] = true;
}
function syncVoiceCommandPreferenceInTopbar() {
    const topbar = document.querySelector(".topbar");
    const board = getBoard();
    const projectId = getProjectId();
    const slug = getSlug();
    if (!topbar || !board || projectId == null || !slug)
        return;
    const showVoiceCommands = canShowVoiceCommandsForBoard(projectId, board);
    topbar.classList.toggle("topbar--voice-commands-on", showVoiceCommands);
    topbar.classList.toggle("topbar--voice-commands-off", !showVoiceCommands);
    const existing = document.getElementById("voiceCommandBtn");
    if (!showVoiceCommands) {
        existing?.remove();
        return;
    }
    if (!existing) {
        const wallBtn = document.getElementById("wallBtn");
        const anchor = wallBtn ?? topbar.querySelector("#archiveBtn");
        anchor?.insertAdjacentHTML("beforebegin", renderVoiceCommandTriggerHtml());
    }
    bindVoiceCommandButton();
}
on("voiceflow:enabled-changed", syncVoiceCommandPreferenceInTopbar);
/** Older builds stored uppercase `mobileTab_${slug}` values; workflow column_key is store-shaped (lowercase). */
const LEGACY_MOBILE_TAB_KEYS = {
    BACKLOG: "backlog",
    NOT_STARTED: "not_started",
    IN_PROGRESS: "doing",
    TESTING: "testing",
    DONE: "done",
};
function resolveMobileTabKeyFromStorage(saved, cols, extraKeys = []) {
    if (!saved)
        return null;
    if (extraKeys.includes(saved))
        return saved;
    if (cols.length === 0)
        return null;
    if (cols.some((c) => c.key === saved))
        return saved;
    const mapped = LEGACY_MOBILE_TAB_KEYS[saved];
    if (mapped && cols.some((c) => c.key === mapped))
        return mapped;
    return null;
}
function agendaMobileTab(board) {
    if (!isAgendaEnabled(board))
        return null;
    return {
        key: AGENDA_COLUMN_KEY,
        title: agendaLaneTitle(board),
        color: agendaLaneColor(board),
        count: agendaMobileTabCount(board),
    };
}
export function getRequestedBoardLimitPerLane(forSlug) {
    // Preserve the current on-screen lane size (e.g. cards revealed via "Load more")
    // across a same-board refresh, filtered or not. getSlug() is updated by the router
    // before the new board's data is requested, while getBoard() still holds the
    // previously loaded board until the response arrives — comparing them tells us
    // whether this request is a refresh of the currently displayed board or a
    // navigation to a different one (which should fall back to the default).
    // When forSlug is provided (loadBoardBySlug), also require it to match so a
    // stale invalidate for another board cannot reuse the current board's DOM size.
    const baseline = getDefaultCardsPerLane();
    if (consumeForcePreferenceLimit())
        return baseline;
    const currentBoard = getBoard();
    if (!currentBoard || currentBoard.project?.slug !== getSlug())
        return baseline;
    if (forSlug != null && forSlug !== "" && currentBoard.project?.slug !== forSlug)
        return baseline;
    const counts = Array.from(document.querySelectorAll(".col__list"))
        .map((el) => el.querySelectorAll("[data-todo-local-id]").length);
    return counts.length > 0 ? Math.max(baseline, ...counts) : baseline;
}
/** Cached members lookup; rebuilt when members change. Avoids repeated Object.fromEntries during render. */
let membersByUserIdCache = {};
let membersByUserIdCacheSource = null;
function getMembersByUserId() {
    const members = getBoardMembers();
    if (members !== membersByUserIdCacheSource ||
        membersByUserIdCacheSource?.length !== members.length) {
        membersByUserIdCacheSource = members;
        membersByUserIdCache = Object.fromEntries(members.map((m) => [m.userId, m]));
    }
    return membersByUserIdCache;
}
/** Lightweight render signature for updateBoardContent skip; avoids stale UI from board-only comparison. */
let lastUpdateBoardContentBoard = null;
let lastUpdateBoardContentTagsKey = "[]";
let lastUpdateBoardContentSearch = "";
let lastUpdateBoardContentSprintId = null;
let lastUpdateBoardContentAssignee = null;
let lastUpdateBoardContentSort = null;
let lastUpdateBoardContentPriority = null;
let lastBoardRenderProjectId = null;
let lastBoardRenderOptions = {};
let boardI18nBound = false;
// Runtime access to renderProjects from projects view (after Step 2)
// For now, we'll use a dynamic import that will work once projects.js exists
async function getRenderProjects() {
    try {
        // @ts-ignore - projects.js will exist after Step 2
        const projectsModule = await import('./projects.js');
        return projectsModule.renderProjects;
    }
    catch {
        return window.renderProjects || renderProjects;
    }
}
function ensureBoardI18nBinding() {
    if (boardI18nBound)
        return;
    boardI18nBound = true;
    document.addEventListener(I18N_LOCALE_CHANGED, () => {
        rerenderBoardForLocaleChange();
    });
}
function rerenderBoardForLocaleChange() {
    if (!document.querySelector(".board"))
        return;
    const board = getBoard();
    const projectId = getProjectId() ?? lastBoardRenderProjectId;
    if (!board || projectId == null)
        return;
    resetBoardFilterUiState();
    lastUpdateBoardContentBoard = null;
    renderBoardFromData(board, projectId, getTagsFromUrl(), getSearch(), getSprintIdFromUrl(), getAssigneeFromUrl(), getSortFromUrl(), getPriorityFromUrl(), {
        ...lastBoardRenderOptions,
        forceFullRender: true,
    });
}
on(BOARD_FILTER_LAYOUT_CHANGED_EVENT, () => {
    cancelPendingSearchReload();
    rerenderBoardForLocaleChange();
});
export function stopBoardEvents() {
    cancelPendingSearchReload();
    disconnectBoardEvents();
}
function isModifiedFibonacciModeEnabled() {
    const mode = getBoard()?.project?.estimationMode;
    return mode == null || mode === "MODIFIED_FIBONACCI";
}
function clearResolverRequest() {
    if (resolverController) {
        resolverController.abort();
        resolverController = null;
    }
}
export function abortTodoResolverRequest() {
    clearResolverRequest();
}
function replaceBoardPath(slug) {
    const url = new URL(window.location.href);
    const qs = url.search ? url.search : "";
    history.replaceState({}, "", `/${slug}${qs}`);
}
function findTodoInBoardByLocalId(localId) {
    const board = getBoard();
    if (!board || !board.columns)
        return null;
    const cols = board.columns;
    for (const c of Object.keys(cols)) {
        const todos = cols[c] || [];
        const t = todos.find((x) => x.localId === localId);
        if (t)
            return t;
    }
    return null;
}
function isSameEditingTodo(localId) {
    return (getEditingTodo()?.localId || null) === localId;
}
function scheduleCardHighlight(todo) {
    if (highlightRafId !== null) {
        cancelAnimationFrame(highlightRafId);
        highlightRafId = null;
    }
    if (highlightTimeoutId !== null) {
        clearTimeout(highlightTimeoutId);
        highlightTimeoutId = null;
    }
    const localId = todo.localId;
    highlightRafId = requestAnimationFrame(() => {
        highlightRafId = null;
        if (!isSameEditingTodo(localId))
            return;
        const el = (document.querySelector(`[data-todo-local-id="${localId}"]`) ||
            document.getElementById(`todo_${todo.id}`));
        if (!el)
            return;
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
        el.classList.add(HIGHLIGHT_CLASS);
        highlightTimeoutId = setTimeout(() => {
            highlightTimeoutId = null;
            el.classList.remove(HIGHLIGHT_CLASS);
        }, 2000);
    });
}
function attachBoardDelegationHandlers() {
    const boardEl = document.querySelector(".board");
    if (!boardEl)
        return;
    attachBoardInteractionListeners();
    if (boardEl[BOUND_FLAG])
        return;
    boardEl[BOUND_FLAG] = true;
    // Shift+click range select must not also start a native text selection across the cards.
    boardEl.addEventListener("mousedown", (e) => {
        if (e.shiftKey && e.target.closest("[data-todo-id]"))
            e.preventDefault();
    });
    boardEl.addEventListener("click", (e) => {
        const deadline = e.target instanceof Element ? e.target.closest("button[data-agenda-deadline-id]") : null;
        if (deadline) {
            const localId = Number(deadline.dataset.agendaDeadlineId);
            const slug = getSlug();
            if (!slug || !Number.isSafeInteger(localId) || localId <= 0 || dragInProgress || dragJustEnded)
                return;
            clearTodoMultiSelection();
            navigate(`/${slug}/t/${localId}${window.location.search}`);
            return;
        }
        const card = e.target.closest("[data-todo-id]");
        if (card) {
            if (e.target.closest(".card__drag-handle"))
                return;
            if (dragInProgress || dragJustEnded)
                return;
            const me = e;
            const id = Number(card.getAttribute("data-todo-id"));
            const todo = findTodoInBoard(id);
            if (!todo)
                return;
            if (me.ctrlKey || me.metaKey || me.shiftKey || isSelectMode()) {
                if (currentUserProjectRole === "viewer") {
                    clearTodoMultiSelection();
                    openTodoFromCard(todo);
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                if (me.shiftKey)
                    selectRangeTo(id);
                else
                    toggleTodoSelection(id);
                return;
            }
            clearTodoMultiSelection();
            openTodoFromCard(todo);
            return;
        }
        const loadMore = e.target.closest("[data-load-more]");
        if (loadMore) {
            document.activeElement?.blur();
            const status = loadMore.getAttribute("data-load-more");
            if (status)
                handleLoadMore(status);
            return;
        }
    });
    boardEl.addEventListener("contextmenu", (e) => {
        const colList = e.target.closest(".col__list");
        if (!colList)
            return;
        const contextMenu = document.getElementById("contextMenu");
        if (!contextMenu)
            return;
        e.preventDefault();
        const status = colList.getAttribute("data-status");
        if (status) {
            setContextMenuStatus(status);
            setContextMenuRole(currentUserProjectRole);
            const contextMenuNewTodo = document.getElementById("contextMenuNewTodo");
            if (contextMenuNewTodo) {
                contextMenuNewTodo.style.display =
                    isTemporaryBoard(getBoard()) || currentUserProjectRole === "maintainer" ? "" : "none";
            }
            const card = e.target.closest("[data-todo-local-id]");
            const sendToWall = document.getElementById("contextMenuSendToWall");
            const localId = Number(card?.dataset.todoLocalId);
            const projectId = getProjectId();
            const slug = getSlug();
            const canSendToWall = !!card &&
                Number.isSafeInteger(localId) &&
                localId > 0 &&
                projectId != null &&
                !!slug &&
                getWallEnabled() &&
                !isTemporaryBoard(getBoard()) &&
                (currentUserProjectRole === "maintainer" || currentUserProjectRole === "contributor");
            setContextMenuStory(canSendToWall
                ? { localId, projectId: projectId, slug: slug, role: currentUserProjectRole }
                : null);
            if (sendToWall)
                sendToWall.style.display = canSendToWall ? "" : "none";
            const mouseEvent = e;
            contextMenu.style.display = "block";
            contextMenu.style.left = `${mouseEvent.pageX}px`;
            contextMenu.style.top = `${mouseEvent.pageY}px`;
        }
    });
    ensureBulkEditUi({
        getRole: () => currentUserProjectRole,
        syncSelectionClasses,
    });
}
function openTodoFromCard(todo) {
    void runWhileTodoDialogOpening(() => openTodoDialog({ mode: "edit", todo, onNavigateToLinkedTodo: navigate, role: currentUserProjectRole })).catch((err) => {
        console.warn("Failed to open todo dialog:", err?.message || err);
    });
    setOpenTodoSegment(String(todo.localId));
    const slug = getSlug();
    if (!slug)
        return;
    const url = new URL(window.location.href);
    const targetPath = `/${slug}/t/${todo.localId}`;
    if (url.pathname === targetPath)
        return;
    history.pushState({}, "", `${targetPath}${url.search}`);
}
// Load more todos for a lane (targeted column append)
export async function handleLoadMore(status) {
    const slug = getSlug();
    const tags = getTagsFromUrl();
    const search = getSearch();
    const sprintId = getSprintIdFromUrl();
    const assignee = getAssigneeFromUrl();
    const sort = getSortFromUrl();
    const priority = getPriorityFromUrl();
    if (!slug)
        return;
    const meta = getBoardLaneMeta()[status];
    if (!meta?.hasMore || meta.loading)
        return;
    setLaneLoading(status, true);
    try {
        const params = new URLSearchParams();
        params.set("limit", "20");
        if (meta.nextCursor)
            params.set("afterCursor", meta.nextCursor);
        appendTagParams(params, tags);
        if (search)
            params.set("search", search);
        if (sprintId)
            params.set("sprintId", sprintId);
        if (assignee)
            params.set("assignee", assignee);
        if (sort)
            params.set("sort", sort);
        if (priority)
            params.set("priority", priority);
        const qs = params.toString();
        const res = await apiFetch(`/api/board/${slug}/lanes/${status}${qs ? `?${qs}` : ""}`);
        const items = res?.items ?? [];
        const nextCursor = res?.nextCursor ?? null;
        const hasMore = res?.hasMore ?? false;
        appendLaneTodos(status, items, nextCursor ?? null, hasMore);
        // Targeted column append: add cards to #list_{status}
        // Card clicks are handled by delegated handler on .board
        const listEl = document.getElementById(`list_${status}`);
        if (listEl) {
            const board = getBoard();
            const columnColor = board?.columnOrder?.find((col) => col.key === status)?.color;
            const membersByUserId = getMembersByUserId();
            const tagColors = getTagColors();
            const showPointsMode = isModifiedFibonacciModeEnabled();
            const cardOpts = {
                tagColors,
                showPointsMode,
                selectedIds: getSelectedTodoIds(),
                priorityTiers: board ? buildPriorityTierMap(board) : undefined,
                doneColumnKeys: board ? buildDoneColumnKeys(board) : undefined,
            };
            items.forEach((t) => {
                const card = document.createElement("div");
                card.innerHTML = renderTodoCard(t, columnColor, membersByUserId, cardOpts);
                const btn = card.firstElementChild;
                if (btn)
                    listEl.appendChild(btn);
            });
        }
        // Update Load more button visibility
        const loadMoreEl = document.querySelector(`[data-load-more="${status}"]`);
        if (loadMoreEl) {
            loadMoreEl.style.display = hasMore ? "" : "none";
        }
        // Update column count (total in lane, not displayed count)
        const countEl = document.querySelector(`[data-count-for="${status}"]`);
        if (countEl) {
            countEl.textContent = String(getLaneDisplayCount(status));
            updateBulkEditBar();
        }
        updateMobileTabs();
    }
    catch (err) {
        showToast(apiErrorMessage(err, { fallbackKey: "board.loadMoreFailed" }));
    }
    finally {
        setLaneLoading(status, false);
        checkMobileLoadMoreVisibility();
    }
}
// Find a todo in the board by ID
function findTodoInBoard(id) {
    const board = getBoard();
    if (!board || !board.columns)
        return null;
    const cols = board.columns;
    for (const c of Object.keys(cols)) {
        const todos = cols[c] || [];
        const t = todos.find((x) => x.id === id);
        if (t)
            return t;
    }
    return null;
}
// Per-lane scroll handler refs so we can call them on tab switch
const mobileLoadMoreHandlers = new Map();
// Set up scroll-based visibility for the mobile triangle per lane
function initMobileLoadMoreVisibility() {
    if (window.innerWidth > 620)
        return;
    mobileLoadMoreHandlers.clear();
    document.querySelectorAll("[data-load-more]").forEach((loadMoreEl) => {
        const status = loadMoreEl.getAttribute("data-load-more");
        if (!status)
            return;
        const listEl = document.getElementById(`list_${status}`);
        if (!listEl)
            return;
        const update = () => {
            const meta = getBoardLaneMeta()[status];
            const distFromBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
            const atBottom = distFromBottom < 40;
            if (atBottom && meta?.hasMore && !meta?.loading) {
                loadMoreEl.classList.add("visible");
            }
            else {
                loadMoreEl.classList.remove("visible");
            }
        };
        mobileLoadMoreHandlers.set(status, update);
        listEl.addEventListener("scroll", update, { passive: true });
        update();
    });
}
function checkMobileLoadMoreVisibility() {
    mobileLoadMoreHandlers.forEach((fn) => fn());
}
// Update mobile tabs display
function bindMobileTabClickHandlersIfNeeded() {
    const mobileTabsEl = document.getElementById("mobileTabs");
    if (!mobileTabsEl)
        return;
    mobileTabsEl.querySelectorAll("[data-tab]").forEach((el) => {
        if (!el[BOUND_FLAG]) {
            el.addEventListener("click", (e) => {
                e.preventDefault();
                const tab = el.getAttribute("data-tab");
                if (tab) {
                    setMobileTab(tab);
                    const slug = getSlug();
                    if (slug) {
                        localStorage.setItem(`mobileTab_${slug}`, tab);
                    }
                    updateMobileTabs();
                    updateBulkEditBar();
                }
            });
            el[BOUND_FLAG] = true;
        }
    });
}
/** If the active lane was removed or is unknown, restore last-tab or the first workflow column. */
function ensureMobileTabForBoard(board) {
    const cols = getBoardColumns(board);
    if (cols.length === 0)
        return;
    const keys = new Set(cols.map((c) => c.key));
    if (isAgendaEnabled(board))
        keys.add(AGENDA_COLUMN_KEY);
    const cur = getMobileTab();
    if (cur && keys.has(cur))
        return;
    const slug = getSlug();
    const raw = slug ? localStorage.getItem(`mobileTab_${slug}`) : null;
    const extra = isAgendaEnabled(board) ? [AGENDA_COLUMN_KEY] : [];
    const resolved = resolveMobileTabKeyFromStorage(raw, cols, extra);
    const next = (resolved ?? cols[0].key);
    setMobileTab(next);
    if (slug && next !== raw)
        localStorage.setItem(`mobileTab_${slug}`, next);
}
/**
 * Keeps mobile tab buttons and drop overlays in sync with workflow (colors, labels, counts).
 * Rebuilds the strip when lane count/order changes; otherwise updates styles in place.
 */
function syncMobileLaneTabsStrip(board) {
    const mobileTabsEl = document.getElementById("mobileTabs");
    if (!mobileTabsEl)
        return;
    const boardCols = getBoardColumns(board);
    const extra = agendaMobileTab(board);
    const extraTabs = extra ? [extra] : [];
    const tabKeys = [...extraTabs.map((c) => c.key), ...boardCols.map((c) => c.key)];
    const existingTabs = mobileTabsEl.querySelectorAll(":scope > .mobile-tab");
    const orderMatch = existingTabs.length === tabKeys.length &&
        tabKeys.every((key, i) => existingTabs[i]?.getAttribute("data-tab") === key);
    if (!orderMatch) {
        mobileTabsEl.innerHTML = buildMobileTabsInnerHtml(boardCols, {
            activeTabKey: getMobileTab(),
            extraTabs,
            laneLabel: (key) => {
                if (key === AGENDA_COLUMN_KEY) {
                    return agendaMobileTabAriaLabel(board);
                }
                const col = boardCols.find((c) => c.key === key);
                const title = col?.title ?? "";
                return `${title} ${getLaneDisplayCount(key)}`;
            },
        });
        bindMobileTabClickHandlersIfNeeded();
        return;
    }
    const tabByKey = new Map();
    mobileTabsEl.querySelectorAll(":scope > .mobile-tab").forEach((el) => {
        const k = el.getAttribute("data-tab");
        if (k)
            tabByKey.set(k, el);
    });
    const dropByKey = new Map();
    const dropContainer = document.getElementById("mobileTabDropZones");
    if (dropContainer) {
        dropContainer.querySelectorAll(".mobile-tab-drop").forEach((el) => {
            const k = el.getAttribute("data-status");
            if (k)
                dropByKey.set(k, el);
        });
    }
    if (extra) {
        const tab = tabByKey.get(extra.key);
        if (tab) {
            applyMobileLaneTabStyles(tab, extra, "tab");
            const count = extra.count ?? agendaMobileTabCount(board);
            tab.setAttribute("aria-label", agendaMobileTabAriaLabel(board));
            const textSpan = tab.querySelector(".mobile-tab__text");
            const inner = agendaMobileTabInnerHtml(count);
            if (textSpan)
                textSpan.innerHTML = inner;
            else
                tab.innerHTML = `<span class="mobile-tab__text">${inner}</span>`;
        }
    }
    boardCols.forEach((c) => {
        const tab = tabByKey.get(c.key);
        if (!tab)
            return;
        applyMobileLaneTabStyles(tab, c, "tab");
        const textSpan = tab.querySelector(".mobile-tab__text");
        const label = `${c.title} ${getLaneDisplayCount(c.key)}`;
        if (textSpan)
            textSpan.textContent = label;
        else
            tab.textContent = label;
        const drop = dropByKey.get(c.key);
        if (drop)
            applyMobileLaneTabStyles(drop, c, "drop");
    });
}
function updateMobileTabs() {
    const board = getBoard();
    const boardCols = board ? getBoardColumns(board) : columnsSpec().map((c) => ({ key: c.key, title: c.title, isDone: c.key === "done" }));
    const firstKey = boardCols[0]?.key || "backlog";
    const slug = getSlug();
    if (!getMobileTab()) {
        const raw = slug ? localStorage.getItem(`mobileTab_${slug}`) : null;
        const resolved = resolveMobileTabKeyFromStorage(raw, boardCols, board && isAgendaEnabled(board) ? [AGENDA_COLUMN_KEY] : []);
        setMobileTab((resolved ?? firstKey));
    }
    // Update tab active states
    const tabs = document.querySelectorAll(".mobile-tab");
    tabs.forEach((tab) => {
        const tabKey = tab.getAttribute("data-tab");
        if (tabKey === getMobileTab()) {
            tab.classList.add("mobile-tab--active");
        }
        else {
            tab.classList.remove("mobile-tab--active");
        }
    });
    // Show/hide columns based on active tab
    const columns = document.querySelectorAll(".board .col");
    columns.forEach((col) => {
        const colKey = col.getAttribute("data-column");
        if (colKey && colKey === getMobileTab()) {
            col.classList.add("col--mobile-active");
        }
        else {
            col.classList.remove("col--mobile-active");
        }
    });
    checkMobileLoadMoreVisibility();
    flushAgendaInitialScroll();
}
// Handle project image upload
async function handleProjectImageUpload(projectId) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file)
            return;
        try {
            const finalDataUrl = await processImageFile(file);
            recordLocalMutation();
            const slug = getSlug();
            if (isTemporaryBoard(getBoard()) && slug) {
                await apiFetch(`/api/board/${encodeURIComponent(slug)}`, {
                    method: "PATCH",
                    body: JSON.stringify({ image: finalDataUrl }),
                });
            }
            else {
                await apiFetch(`/api/projects/${projectId}`, {
                    method: "PATCH",
                    body: JSON.stringify({ image: finalDataUrl }),
                });
            }
            syncTopbarFromBoard({ project: { image: finalDataUrl } });
            if (getSlug()) {
                await loadBoardBySlug(getSlug(), getTagsFromUrl(), getSearch(), getSprintIdFromUrl(), getAssigneeFromUrl(), getSortFromUrl(), getPriorityFromUrl());
            }
            else {
                const renderProjects = await getRenderProjects();
                await renderProjects();
            }
            showToast(t("board.project.imageUpdated"));
        }
        catch (err) {
            showToast(apiErrorMessage(err, { fallbackKey: "board.project.imageUploadFailed" }));
        }
    };
    input.click();
}
/** Sync #projectImageBtn children from board.project.image (incremental board updates). */
function syncTopbarFromBoard(board) {
    const btn = document.getElementById("projectImageBtn");
    if (!btn)
        return;
    const img = btn.querySelector("img.project-image-topbar") ?? btn.querySelector("img");
    if (board.project.image) {
        const src = board.project.image;
        if (img) {
            img.src = src;
        }
        else {
            btn.innerHTML = `<img src="${escapeHTML(src)}" alt="" class="project-image-topbar" />`;
        }
    }
    else {
        if (img)
            img.remove();
        if (!btn.querySelector(".project-image-topbar-placeholder")) {
            btn.innerHTML = `<span class="project-image-topbar-placeholder">📷</span>`;
        }
    }
}
// Full board + filters update. Use for SSE refresh, filter change, search.
// For chips-only updates (e.g. deferred sprints load), use updateChipsOnly instead.
export function updateBoardContent(board, tags, search, sprintId, assignee, sort, priority) {
    const tagsKey = JSON.stringify(tags);
    // Skip full rebuild when render signature matches (board + ordered tags + search + sprintId + assignee + sort + priority)
    if (board === lastUpdateBoardContentBoard &&
        tagsKey === lastUpdateBoardContentTagsKey &&
        search === lastUpdateBoardContentSearch &&
        sprintId === lastUpdateBoardContentSprintId &&
        assignee === lastUpdateBoardContentAssignee &&
        sort === lastUpdateBoardContentSort &&
        priority === lastUpdateBoardContentPriority) {
        return;
    }
    setBoard(board);
    ensureMobileTabForBoard(board);
    // Update tag colors from board data
    const tagColors = { ...getTagColors() };
    board.tags.forEach(t => {
        if (t.color) {
            tagColors[t.name] = t.color;
        }
    });
    setTagColors(tagColors);
    const isAnonymousTempBoard = isAnonymousBoard(board);
    if (getBoardFilterLayoutPreference() === 'legacy') {
        const { chipsHTML, chipsUnchanged } = computeBoardChipsRender(board, tags, sprintId ?? null);
        // Chips guard: skip filters DOM and initMobileTagPagination when chips HTML unchanged
        if (!chipsUnchanged) {
            const filtersEl = document.querySelector(".filters");
            if (filtersEl) {
                filtersEl.innerHTML = buildFiltersHtml(chipsHTML, { innerOnly: true });
                bindBoardFilterUi({
                    reloadBoard: loadBoardBySlug,
                    showError: (message) => showToast(message),
                });
            }
        }
    }
    else {
        updateOmniTagPills(board);
    }
    // Precompute for card render loop
    const showPointsMode = isModifiedFibonacciModeEnabled();
    const membersByUserId = getMembersByUserId();
    // Update board columns
    const boardEl = document.querySelector(".board");
    if (boardEl) {
        // Remove existing "No results" message if present
        const existingNoResults = boardEl.querySelector(".no-results");
        if (existingNoResults) {
            existingNoResults.remove();
        }
        const boardCols = getBoardColumns(board);
        setDnDColumns(boardCols.map((c) => ({ key: c.key, title: c.title, color: c.color })));
        const cardOpts = {
            tagColors,
            showPointsMode,
            selectedIds: getSelectedTodoIds(),
            priorityTiers: buildPriorityTierMap(board),
            doneColumnKeys: buildDoneColumnKeys(board),
        };
        const savedAgendaScroll = captureAgendaListScroll();
        boardEl.innerHTML =
            buildAgendaColumnHtml(board, getMobileTab()) +
                buildBoardColumnsHtml({
                    boardCols,
                    board,
                    activeMobileTab: getMobileTab(),
                    laneMetaByKey: getBoardLaneMeta(),
                    laneDisplayCount: (key) => getLaneDisplayCount(key),
                    membersByUserId,
                    cardOpts,
                });
        applyAgendaScrollAfterRender({ restoreScrollTop: savedAgendaScroll, board });
        applyWrapLanesClass(boardEl, visibleBoardLaneCount(board));
        // Add "No results" state if search is active and no todos match
        if (search && search.trim() !== "") {
            const totalTodos = Object.values(board.columns).reduce((sum, todos) => sum + todos.length, 0);
            if (totalTodos === 0) {
                boardEl.insertAdjacentHTML("beforeend", buildNoResultsHtml(search));
            }
        }
    }
    pruneSelectionToRenderedBoard();
    syncMobileLaneTabsStrip(board);
    updateMobileTabs();
    // DnD must run after mobile tab strip DOM is final (Sortable binds #tab_drop_* inside #mobileTabDropZones).
    if (currentUserProjectRole === "maintainer" || isTemporaryBoard(board)) {
        initDnD();
    }
    initMobileLoadMoreVisibility();
    lastUpdateBoardContentBoard = board;
    lastUpdateBoardContentTagsKey = tagsKey;
    lastUpdateBoardContentSearch = search;
    lastUpdateBoardContentSprintId = sprintId;
    lastUpdateBoardContentAssignee = assignee;
    lastUpdateBoardContentSort = sort;
    lastUpdateBoardContentPriority = priority;
}
function renderBoardFromData(board, projectId, tags, search, sprintId, assignee, sort, priority = null, opts = {}) {
    lastBoardRenderProjectId = projectId;
    lastBoardRenderOptions = {
        backLabel: opts.backLabel,
        backLabelKey: opts.backLabelKey,
        backHref: opts.backHref,
        minimalTopbar: opts.minimalTopbar,
    };
    const boardCols = getBoardColumns(board);
    setDnDColumns(boardCols.map((c) => ({ key: c.key, title: c.title, color: c.color })));
    // Detect mobile view for placeholder text
    const isMobile = window.innerWidth <= 620;
    const searchPlaceholderKey = "board.search.placeholder.mobile";
    const searchPlaceholder = t(searchPlaceholderKey);
    const backLabelKey = opts.backLabel != null ? null : (opts.backLabelKey ?? "board.backToProjects");
    const backLabel = opts.backLabel ?? t(backLabelKey);
    const backHref = opts.backHref || "";
    const minimalTopbar = !!opts.minimalTopbar;
    setProjectId(projectId);
    setBoard(board);
    if (board.project?.id != null && board.project.slug) {
        ingestProjectsFromApp([board.project]);
    }
    // Role is now resolved in loadBoardBySlug before calling renderBoardFromData.
    // Initialize DnD if user is maintainer (role already set).
    if (currentUserProjectRole === "maintainer" || isTemporaryBoard(board)) {
        initDnD();
    }
    // Restore saved mobile tab for this project
    const initialCols = getBoardColumns(board);
    const firstColKey = initialCols[0]?.key || "backlog";
    const slug = getSlug();
    if (slug) {
        const raw = localStorage.getItem(`mobileTab_${slug}`);
        const resolved = resolveMobileTabKeyFromStorage(raw, initialCols, isAgendaEnabled(board) ? [AGENDA_COLUMN_KEY] : []);
        setMobileTab((resolved ?? firstColKey));
    }
    else {
        setMobileTab(firstColKey);
    }
    // Check if we're already on a board page - if so, only update board content
    // We check for the board container, not just the topbar, because projects page also has a topbar
    // A public read-only board is never updated in place by member rendering.
    const existingBoardContainer = document.querySelector(".board:not([data-public-board])");
    const savedAgendaScroll = captureAgendaListScroll();
    if (existingBoardContainer && !opts.forceFullRender) {
        updateBoardContent(board, tags, search, sprintId, assignee, sort, priority);
        syncTopbarFromBoard(board);
        return;
    }
    // Update tag colors from board data
    const tagColors = { ...getTagColors() };
    board.tags.forEach(t => {
        if (t.color) {
            tagColors[t.name] = t.color;
        }
    });
    setTagColors(tagColors);
    // Anonymous temporary board: expiresAt set, no creator (pastebin-style). Rename + New Todo without login — see isAnonymousBoard() / backend.
    const isAnonymousTempBoard = isAnonymousBoard(board);
    const boardFilterLayout = getBoardFilterLayoutPreference();
    const chipsHTML = boardFilterLayout === 'legacy'
        ? computeBoardChipsRender(board, tags, sprintId ?? null).chipsHTML
        : '';
    const showVoiceCommands = canShowVoiceCommandsForBoard(projectId, board);
    // Minimal topbar (used for temporary/anonymous boards): logo, project name, rename (if anonymous temp), New Todo, Settings
    const topbarHTML = buildTopbarHtml({
        board,
        minimalTopbar,
        search,
        searchPlaceholder,
        searchPlaceholderKey,
        isMobile,
        isAnonymousTempBoard,
        currentUserProjectRole,
        showVoiceCommands,
        user: getUser(),
        backLabel,
        backLabelKey,
        wallEnabled: getWallEnabled(),
        assignee,
        sort,
        priority,
        boardMembers: getBoardMembers(),
        sprintId,
        boardFilterLayout,
        sprintData: getSprintChipDataForSlug(getSlug()),
    });
    const filterRowHTML = boardFilterLayout === 'legacy'
        ? buildFiltersHtml(chipsHTML)
        : buildOmniFilterRowHtml({
            board,
            search,
            searchPlaceholder,
            searchPlaceholderKey,
            assignee,
            sort,
            priority,
            boardMembers: getBoardMembers(),
            user: getUser(),
            sprintId,
            sprintData: getSprintChipDataForSlug(getSlug()),
        }, { searchInTopbar: true });
    const membersByUserId = getMembersByUserId();
    const showPointsMode = isModifiedFibonacciModeEnabled();
    const cardOpts = {
        tagColors,
        showPointsMode,
        selectedIds: getSelectedTodoIds(),
        priorityTiers: buildPriorityTierMap(board),
        doneColumnKeys: buildDoneColumnKeys(board),
    };
    app.innerHTML = `
    <div class="page">
      ${topbarHTML}

      <div class="container">
        ${filterRowHTML}

        ${currentUserProjectRole === "viewer" ? "" : `<div class="board-select-row"><button type="button" class="btn btn--ghost board-select-toggle" id="boardSelectToggle" aria-pressed="${isSelectMode() ? "true" : "false"}" title="${escapeHTML(t("board.select.hint"))}"><svg class="lucide lucide-copy-check" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 15 2 2 4-4"/><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg><span class="board-select-toggle__label">${escapeHTML(isSelectMode() ? t("board.select.done") : t("board.select.toggle"))}</span></button></div>`}

        <div class="mobile-board-wrapper">
          <div class="mobile-tabs" id="mobileTabs">
            ${buildMobileTabsInnerHtml(boardCols, {
        activeTabKey: getMobileTab(),
        extraTabs: agendaMobileTab(board) ? [agendaMobileTab(board)] : [],
        laneLabel: (key) => {
            if (key === AGENDA_COLUMN_KEY) {
                return agendaMobileTabAriaLabel(board);
            }
            const col = boardCols.find((c) => c.key === key);
            const title = col?.title ?? "";
            return `${title} ${getLaneDisplayCount(key)}`;
        },
    })}
          </div>

          <div class="board">
          ${buildAgendaColumnHtml(board, getMobileTab())}
          ${buildBoardColumnsHtml({
        boardCols,
        board,
        activeMobileTab: getMobileTab(),
        laneMetaByKey: getBoardLaneMeta(),
        laneDisplayCount: (key) => getLaneDisplayCount(key),
        membersByUserId,
        cardOpts,
    })}
          </div>
        </div>
      </div>
    </div>
  `;
    const boardRoot = document.querySelector(".board");
    if (boardRoot)
        applyWrapLanesClass(boardRoot, visibleBoardLaneCount(board));
    if (boardRoot)
        boardRoot.classList.toggle("board--select-mode", isSelectMode());
    pruneSelectionToRenderedBoard();
    applyAgendaScrollAfterRender({ restoreScrollTop: savedAgendaScroll, board });
    // Only attach event listeners for elements that exist (anonymous mode omits some)
    const brandLink = document.getElementById("brandLink");
    if (brandLink && !brandLink[BOUND_FLAG]) {
        brandLink.addEventListener("click", async () => {
            try {
                // Copy current URL to clipboard before navigating
                const currentUrl = window.location.href;
                await navigator.clipboard.writeText(currentUrl);
                // Navigate immediately, toast will show on landing page
                window.location.href = `${appHomePath()}?copied=1`;
            }
            catch (err) {
                // Fallback if clipboard API fails (e.g., insecure context)
                window.location.href = `${appHomePath()}?copied=0`;
            }
        });
        brandLink[BOUND_FLAG] = true;
    }
    const backBtn = document.getElementById("backBtn");
    if (backBtn && !backBtn[BOUND_FLAG]) {
        backBtn.addEventListener("click", () => {
            const isRelativePath = !backHref || (!backHref.startsWith("http://") && !backHref.startsWith("https://"));
            if (isRelativePath) {
                navigate(backHref || appHomePath());
                return;
            }
            window.location.href = backHref;
        });
        backBtn[BOUND_FLAG] = true;
    }
    const projectImageBtn = document.getElementById("projectImageBtn");
    if (projectImageBtn && !projectImageBtn[BOUND_FLAG]) {
        projectImageBtn.addEventListener("click", async () => {
            await handleProjectImageUpload(projectId);
        });
        projectImageBtn[BOUND_FLAG] = true;
    }
    const renameProjectBtn = document.getElementById("renameProjectBtn");
    if (renameProjectBtn && !renameProjectBtn[BOUND_FLAG]) {
        renameProjectBtn.addEventListener("click", async () => {
            const nextName = await showPromptDialog({
                title: t("board.project.renameTitle"),
                label: t("board.project.nameLabel"),
                initialValue: board.project.name,
                confirmLabel: t("board.project.renameAction"),
                placeholder: t("board.project.namePlaceholder"),
                maxLength: 200,
            });
            const newName = nextName?.trim() ?? "";
            if (!newName || newName === board.project.name) {
                return;
            }
            try {
                recordLocalMutation();
                const slug = getSlug();
                if (isTemporaryBoard(board) && slug) {
                    await apiFetch(`/api/board/${encodeURIComponent(slug)}`, {
                        method: "PATCH",
                        body: JSON.stringify({ name: newName }),
                    });
                }
                else {
                    await apiFetch(`/api/projects/${projectId}`, {
                        method: "PATCH",
                        body: JSON.stringify({ name: newName }),
                    });
                }
                // Update the project name in the DOM immediately.
                const topbar = document.querySelector(".topbar");
                if (topbar) {
                    const brandElements = Array.from(topbar.querySelectorAll(".brand"));
                    for (const brand of brandElements) {
                        if (!brand.querySelector("button")) {
                            brand.textContent = newName;
                            break;
                        }
                    }
                    if (brandElements.length > 0 && brandElements[brandElements.length - 1].querySelector("button")) {
                        brandElements[brandElements.length - 1].textContent = newName;
                    }
                }
                const currentBoard = getBoard();
                if (currentBoard) {
                    currentBoard.project.name = newName;
                    setBoard(currentBoard);
                }
                showToast(t("board.project.renamed"));
            }
            catch (err) {
                showToast(apiErrorMessage(err, { fallbackKey: "board.project.renameFailed" }));
            }
        });
        renameProjectBtn[BOUND_FLAG] = true;
    }
    const newTodoBtn = document.getElementById("newTodoBtn");
    if (newTodoBtn && !newTodoBtn[BOUND_FLAG]) {
        newTodoBtn.addEventListener("click", () => openTodoDialog({ mode: "create", role: currentUserProjectRole }));
        newTodoBtn[BOUND_FLAG] = true;
    }
    const archiveBtn = document.getElementById("archiveBtn");
    if (archiveBtn && !archiveBtn[BOUND_FLAG]) {
        archiveBtn.addEventListener("click", () => {
            const slug = getSlug();
            if (slug)
                navigate(`/${slug}/archive`);
        });
        archiveBtn[BOUND_FLAG] = true;
    }
    bindVoiceCommandButton();
    // Setup manage members button event listener (extracted for reuse)
    const setupManageMembersButton = (projId, projectName) => {
        const btn = document.getElementById("manageMembersBtn");
        if (btn && !btn[BOUND_FLAG]) {
            btn.addEventListener("click", async () => {
                try {
                    // Remove any existing members dialog first to prevent duplicates
                    const existingDialog = document.getElementById("membersDialog");
                    if (existingDialog && existingDialog.parentNode) {
                        if (existingDialog.open) {
                            existingDialog.close();
                        }
                        document.body.removeChild(existingDialog);
                    }
                    // Bypass cache: fetch members directly so modal always shows current state.
                    // (fetchProjectMembers can return stale data; maintainers and contributors may see different lists otherwise.)
                    const currentMembers = await apiFetch(`/api/projects/${projId}/members`);
                    const members = Array.isArray(currentMembers) ? currentMembers : [];
                    const isMaintainer = currentUserProjectRole === "maintainer";
                    let available = [];
                    if (isMaintainer) {
                        available = await apiFetch(`/api/projects/${projId}/available-users`);
                        if (!Array.isArray(available))
                            available = [];
                    }
                    const currentUserId = getUser()?.id;
                    // Create dialog
                    const dialog = document.createElement("dialog");
                    dialog.id = "membersDialog";
                    dialog.className = "dialog";
                    const roleLower = (r) => String(r || "").toLowerCase();
                    const authorityRoles = ["maintainer"];
                    const isRemovableRole = (r) => ["contributor", "editor", "viewer"].includes(roleLower(r));
                    const isAuthorityRole = (r) => authorityRoles.includes(roleLower(r));
                    const renderAvailableUserOptions = (selectedValue = "") => `
          <option value="" ${selectedValue ? "" : "selected"}>${escapeHTML(t("board.members.selectUser"))}</option>
          ${available.map((u) => {
                        const value = String(u.id);
                        return `<option value="${escapeHTML(value)}" ${value === selectedValue ? "selected" : ""}>${escapeHTML(u.name)} (${escapeHTML(u.email)})</option>`;
                    }).join("")}
        `;
                    const renderAddMemberRoleOptions = (selectedRole = "contributor") => `
          <option value="viewer" ${selectedRole === "viewer" ? "selected" : ""}>${escapeHTML(memberRoleLabel("viewer"))}</option>
          <option value="contributor" ${selectedRole === "contributor" ? "selected" : ""}>${escapeHTML(memberRoleLabel("contributor"))}</option>
          <option value="maintainer" ${selectedRole === "maintainer" ? "selected" : ""}>${escapeHTML(memberRoleLabel("maintainer"))}</option>
        `;
                    const renderNoAvailableMembers = () => `<div id="membersAllUsersMessage" class="muted" style="padding: 12px; text-align: center; border-top: 1px solid var(--border, #e5e7eb); margin-top: 20px; padding-top: 20px;">${escapeHTML(t("board.members.allUsersAreMembers"))}</div>`;
                    const renderMemberRoleLabel = () => fieldLabelHTML(t("board.members.role"), FIELD_TOOLTIPS.memberRole);
                    const renderMembersList = () => {
                        if (members.length === 0) {
                            return `<div class="muted" style="padding: 12px; text-align: center;">${escapeHTML(t("board.members.noMembers"))}</div>`;
                        }
                        const maintainerCount = members.filter((m) => authorityRoles.includes(roleLower(m.role))).length;
                        return `
            <div style="max-height: 200px; overflow-y: auto; margin-bottom: 16px;" id="currentMembersListContainer">
              ${members.map((m) => {
                            const role = roleLower(m.role);
                            const canRemove = isMaintainer && (isRemovableRole(role) || (isAuthorityRole(role) && maintainerCount > 1));
                            const removeBtn = canRemove
                                ? `<button type="button" class="btn btn--ghost btn--small" data-member-id="${m.userId}" data-member-name="${escapeHTML(m.name)}" title="${escapeHTML(t("board.members.removeFromProject"))}">${escapeHTML(t("board.members.remove"))}</button>`
                                : "";
                            const isSelf = Number(m.userId) === Number(currentUserId);
                            const isLastMaintainer = isAuthorityRole(role) && maintainerCount === 1;
                            const canDemoteSelf = isMaintainer && isSelf ? false : true;
                            const demoteDisabled = isLastMaintainer || !canDemoteSelf;
                            const roleControl = isMaintainer
                                ? `<select class="member-role-select input" data-member-id="${m.userId}" style="min-width: 120px; font-size: 0.875rem;">
                      <option value="viewer" ${role === "viewer" ? "selected" : ""} ${demoteDisabled ? "disabled" : ""}>${escapeHTML(memberRoleLabel("viewer"))}</option>
                      <option value="contributor" ${role === "contributor" ? "selected" : ""} ${demoteDisabled ? "disabled" : ""}>${escapeHTML(memberRoleLabel("contributor"))}</option>
                      <option value="maintainer" ${role === "maintainer" ? "selected" : ""}>${escapeHTML(memberRoleLabel("maintainer"))}</option>
                    </select>`
                                : `<span style="font-size: 0.875rem; color: var(--text-muted, #6b7280);">${escapeHTML(memberRoleLabel(m.role))}</span>`;
                            return `
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--border, #e5e7eb);">
                  <div>
                    <div style="font-weight: 500;">${escapeHTML(m.name || String(m.userId))}</div>
                  </div>
                  <div style="display: flex; align-items: center; gap: 12px;">
                    ${roleControl}
                    ${removeBtn}
                  </div>
                </div>
              `;
                        }).join('')}
            </div>
          `;
                    };
                    dialog.innerHTML = `
          <form method="dialog" class="dialog__form" id="addMemberForm">
            <div class="dialog__header">
              <div class="dialog__title" id="membersDialogTitle">${escapeHTML(isMaintainer ? t("board.members.dialogTitle") : t("board.members.dialogTitleReadOnly"))}</div>
              ${projectName ? `<div class="muted" id="membersDialogProjectLabel" style="font-size: 0.875rem; margin-top: 4px;">${escapeHTML(t("board.members.projectLabel", { name: projectName }))}</div>` : ""}
              <button class="btn btn--ghost" type="button" id="addMemberDialogClose" aria-label="${escapeHTML(t("board.members.close"))}">✕</button>
            </div>

            <div style="margin-bottom: 20px;">
              <div id="membersCurrentMembersLabel" style="font-weight: 500; margin-bottom: 8px;">${escapeHTML(t("board.members.currentMembers"))}</div>
              <div id="currentMembersList">${renderMembersList()}</div>
            </div>

            ${isMaintainer ? (available.length > 0 ? `
              <div style="border-top: 1px solid var(--border, #e5e7eb); padding-top: 20px; margin-top: 20px;">
                <div id="membersAddNewMemberLabel" style="font-weight: 500; margin-bottom: 12px;">${escapeHTML(t("board.members.addNewMember"))}</div>
                <label class="field">
                  <div class="field__label" id="membersUserFieldLabel">${escapeHTML(t("board.members.user"))}</div>
                  <select id="addMemberUser" class="input" required>
                    ${renderAvailableUserOptions()}
                  </select>
                </label>

                <label class="field">
                  <div id="membersRoleFieldLabel">${renderMemberRoleLabel()}</div>
                  <select id="addMemberRole" class="input" required${titleAttr(FIELD_TOOLTIPS.memberRole)}>
                    ${renderAddMemberRoleOptions("contributor")}
                  </select>
                </label>
              </div>
            ` : renderNoAvailableMembers()) : ''}

            <div class="dialog__footer">
              <div class="spacer"></div>
              <button type="button" class="btn btn--ghost" id="addMemberCancel">${escapeHTML(t("board.members.close"))}</button>
              ${isMaintainer && available.length > 0 ? `<button type="submit" class="btn" id="addMemberSubmit">${escapeHTML(t("board.members.addMember"))}</button>` : ''}
            </div>
          </form>
        `;
                    document.body.appendChild(dialog);
                    dialog.showModal();
                    const closeBtn = document.getElementById("addMemberDialogClose");
                    const cancelBtn = document.getElementById("addMemberCancel");
                    const form = document.getElementById("addMemberForm");
                    const userSelect = document.getElementById("addMemberUser");
                    const roleSelect = document.getElementById("addMemberRole");
                    const currentMembersList = document.getElementById("currentMembersList");
                    // Store references for cleanup
                    let isClosed = false;
                    const relocalizeMembersDialog = () => {
                        if (isClosed || !dialog.isConnected)
                            return;
                        const title = dialog.querySelector("#membersDialogTitle");
                        if (title) {
                            title.textContent = isMaintainer ? t("board.members.dialogTitle") : t("board.members.dialogTitleReadOnly");
                        }
                        const projectLabel = dialog.querySelector("#membersDialogProjectLabel");
                        if (projectLabel && projectName) {
                            projectLabel.textContent = t("board.members.projectLabel", { name: projectName });
                        }
                        const closeButton = dialog.querySelector("#addMemberDialogClose");
                        if (closeButton) {
                            closeButton.setAttribute("aria-label", t("board.members.close"));
                        }
                        const currentMembersLabel = dialog.querySelector("#membersCurrentMembersLabel");
                        if (currentMembersLabel) {
                            currentMembersLabel.textContent = t("board.members.currentMembers");
                        }
                        if (currentMembersList) {
                            currentMembersList.innerHTML = renderMembersList();
                        }
                        const addNewMemberLabel = dialog.querySelector("#membersAddNewMemberLabel");
                        if (addNewMemberLabel) {
                            addNewMemberLabel.textContent = t("board.members.addNewMember");
                        }
                        const userLabel = dialog.querySelector("#membersUserFieldLabel");
                        if (userLabel) {
                            userLabel.textContent = t("board.members.user");
                        }
                        const addMemberSelect = dialog.querySelector("#addMemberUser");
                        if (addMemberSelect) {
                            const selectedUser = addMemberSelect.value;
                            addMemberSelect.innerHTML = renderAvailableUserOptions(selectedUser);
                        }
                        const roleLabel = dialog.querySelector("#membersRoleFieldLabel");
                        if (roleLabel) {
                            roleLabel.innerHTML = renderMemberRoleLabel();
                        }
                        const addRoleSelect = dialog.querySelector("#addMemberRole");
                        if (addRoleSelect) {
                            const selectedRole = addRoleSelect.value || "contributor";
                            addRoleSelect.innerHTML = renderAddMemberRoleOptions(selectedRole);
                            addRoleSelect.setAttribute("title", FIELD_TOOLTIPS.memberRole);
                        }
                        const allUsersMessage = dialog.querySelector("#membersAllUsersMessage");
                        if (allUsersMessage) {
                            allUsersMessage.textContent = t("board.members.allUsersAreMembers");
                        }
                        const cancel = dialog.querySelector("#addMemberCancel");
                        if (cancel) {
                            cancel.textContent = t("board.members.close");
                        }
                        const submit = dialog.querySelector("#addMemberSubmit");
                        if (submit) {
                            submit.textContent = t("board.members.addMember");
                        }
                    };
                    const onMembersDialogLocaleChange = () => relocalizeMembersDialog();
                    document.addEventListener(I18N_LOCALE_CHANGED, onMembersDialogLocaleChange);
                    const handleMembersUpdated = (payload) => {
                        if (payload?.projectId !== projId || isClosed)
                            return;
                        fetchProjectMembers(projId).then((fresh) => {
                            if (isClosed || !Array.isArray(fresh))
                                return;
                            members.length = 0;
                            members.push(...fresh);
                            setBoardMembers(fresh);
                            if (currentMembersList) {
                                currentMembersList.innerHTML = renderMembersList();
                            }
                        }).catch(() => { });
                    };
                    on("members-updated", handleMembersUpdated);
                    const cleanupMembersDialog = () => {
                        if (isClosed)
                            return false; // Prevent double-cleanup
                        isClosed = true;
                        off("members-updated", handleMembersUpdated);
                        document.removeEventListener(I18N_LOCALE_CHANGED, onMembersDialogLocaleChange);
                        return true;
                    };
                    const close = () => {
                        if (!cleanupMembersDialog())
                            return;
                        // Explicitly close the dialog before removing it to ensure state is updated
                        if (dialog.open) {
                            dialog.close();
                        }
                        // Remove from DOM immediately after closing
                        if (dialog.parentNode) {
                            document.body.removeChild(dialog);
                        }
                    };
                    // Handle dialog's native cancel event (from ESC key)
                    // Let the dialog close naturally via native behavior, then clean up DOM
                    dialog.addEventListener("cancel", () => {
                        cleanupMembersDialog();
                        // Dialog closes automatically on cancel, just clean up DOM after a brief delay
                        setTimeout(() => {
                            if (dialog.parentNode) {
                                document.body.removeChild(dialog);
                            }
                        }, 0);
                    });
                    dialog.addEventListener("close", () => {
                        cleanupMembersDialog();
                        setTimeout(() => {
                            if (dialog.parentNode) {
                                document.body.removeChild(dialog);
                            }
                        }, 0);
                    });
                    if (closeBtn)
                        closeBtn.addEventListener("click", close);
                    if (cancelBtn)
                        cancelBtn.addEventListener("click", close);
                    dialog.addEventListener("click", (e) => {
                        if (e.target === dialog)
                            close();
                    });
                    // Delegated handler for role change (maintainers only)
                    if (currentMembersList) {
                        currentMembersList.addEventListener("change", async (e) => {
                            const select = e.target.closest("select.member-role-select");
                            if (!select)
                                return;
                            const targetUserId = parseInt(select.getAttribute("data-member-id"), 10);
                            const newRole = select.value;
                            const member = members.find((m) => Number(m.userId) === targetUserId);
                            if (!member)
                                return;
                            const memberRole = roleLower(member.role);
                            const previousRole = (memberRole === "maintainer" || memberRole === "owner") ? "maintainer" : (memberRole === "viewer" ? "viewer" : "contributor");
                            if (newRole === previousRole)
                                return; // No-op
                            if (previousRole === "maintainer" && (newRole === "contributor" || newRole === "viewer")) {
                                const confirmed = await showConfirmDialog(t("board.members.demoteConfirm", {
                                    name: member.name || t("board.members.thisMember"),
                                    role: memberRoleLabel(newRole),
                                }), t("board.members.demoteTitle"), t("board.members.demoteAction"));
                                if (!confirmed) {
                                    select.value = previousRole;
                                    return;
                                }
                            }
                            try {
                                recordLocalMutation();
                                const result = await apiFetch(`/api/projects/${projId}/members/${targetUserId}`, {
                                    method: "PATCH",
                                    body: JSON.stringify({ role: newRole }),
                                });
                                if (Array.isArray(result)) {
                                    members.length = 0;
                                    members.push(...result);
                                    setBoardMembers(result);
                                }
                                invalidateMembersCache(projId);
                                if (currentMembersList) {
                                    currentMembersList.innerHTML = renderMembersList();
                                }
                                showToast(t("board.members.roleUpdated"));
                            }
                            catch (err) {
                                select.value = previousRole;
                                showToast(apiErrorMessage(err, { fallbackKey: "board.members.updateRoleFailed" }));
                            }
                        });
                    }
                    // Delegated handler for Remove from project (survives re-renders of member list)
                    if (currentMembersList) {
                        currentMembersList.addEventListener("click", async (e) => {
                            const removeBtn = e.target.closest("button[data-member-id]");
                            if (!removeBtn)
                                return;
                            const targetUserId = parseInt(removeBtn.getAttribute("data-member-id"), 10);
                            const name = removeBtn.getAttribute("data-member-name") || t("board.members.thisMember");
                            const confirmed = await showConfirmDialog(t("board.members.removeConfirm", { name }), t("board.members.removeTitle"), t("board.members.remove"));
                            if (!confirmed)
                                return;
                            try {
                                recordLocalMutation();
                                const result = await apiFetch(`/api/projects/${projId}/members/${targetUserId}`, { method: "DELETE" });
                                if (Array.isArray(result)) {
                                    members.length = 0;
                                    members.push(...result);
                                    setBoardMembers(result);
                                }
                                invalidateMembersCache(projId);
                                if (currentMembersList) {
                                    currentMembersList.innerHTML = renderMembersList();
                                }
                                if (targetUserId === currentUserId) {
                                    close();
                                    navigate(appHomePath());
                                    return;
                                }
                                // Refetch available users so removed member reappears in Add section (if dropdown exists)
                                try {
                                    const availableUsers = await apiFetch(`/api/projects/${projId}/available-users`);
                                    available.length = 0;
                                    available.push(...(Array.isArray(availableUsers) ? availableUsers : []));
                                    const addMemberSelect = dialog.querySelector("#addMemberUser");
                                    if (addMemberSelect) {
                                        addMemberSelect.innerHTML = renderAvailableUserOptions(addMemberSelect.value);
                                    }
                                }
                                catch {
                                    // Ignore refetch errors
                                }
                                showToast(t("board.members.removed"));
                            }
                            catch (err) {
                                showToast(apiErrorMessage(err, { fallbackKey: "board.members.removeFailed" }));
                            }
                        });
                    }
                    if (form && available.length > 0) {
                        form.addEventListener("submit", async (e) => {
                            e.preventDefault();
                            const userId = parseInt(userSelect.value, 10);
                            const role = roleSelect.value;
                            if (!userId || !role) {
                                close();
                                return;
                            }
                            try {
                                recordLocalMutation();
                                const result = await apiFetch(`/api/projects/${projId}/members`, {
                                    method: "POST",
                                    body: JSON.stringify({ user_id: userId, role }),
                                });
                                // Update members list from API response
                                if (Array.isArray(result)) {
                                    members.length = 0;
                                    members.push(...result);
                                    setBoardMembers(result);
                                }
                                invalidateMembersCache(projId);
                                // Remove added user from available list
                                const addedUserIndex = available.findIndex((u) => u.id === userId);
                                if (addedUserIndex >= 0) {
                                    available.splice(addedUserIndex, 1);
                                }
                                // Update the UI
                                if (currentMembersList) {
                                    currentMembersList.innerHTML = renderMembersList();
                                }
                                // Update the user select dropdown
                                if (userSelect) {
                                    userSelect.innerHTML = renderAvailableUserOptions(userSelect.value);
                                }
                                // Hide add section if no more users available
                                if (available.length === 0) {
                                    const addSection = form.querySelector('div[style*="border-top"]');
                                    if (addSection) {
                                        addSection.outerHTML = renderNoAvailableMembers();
                                    }
                                    const submitBtn = document.getElementById("addMemberSubmit");
                                    if (submitBtn) {
                                        submitBtn.remove();
                                    }
                                }
                                showToast(t("board.members.added"));
                            }
                            catch (err) {
                                showToast(apiErrorMessage(err, { fallbackKey: "board.members.addFailed" }));
                            }
                        });
                    }
                }
                catch (err) {
                    showToast(apiErrorMessage(err, { fallbackKey: "board.members.loadFailed" }));
                }
            });
            btn[BOUND_FLAG] = true;
        }
    };
    setupManageMembersButton(projectId, board.project.name);
    bindBoardFilterUi({
        reloadBoard: loadBoardBySlug,
        showError: (message) => showToast(message),
    });
    const settingsBtn = document.getElementById("settingsBtn");
    if (settingsBtn && !settingsBtn[BOUND_FLAG]) {
        settingsBtn.addEventListener("click", async () => {
            await renderSettingsModal();
            settingsDialog.showModal();
        });
        settingsBtn[BOUND_FLAG] = true;
    }
    const wallBtn = document.getElementById("wallBtn");
    if (wallBtn && !wallBtn[BOUND_FLAG]) {
        // Lazy-load the wall module on first click to keep board initial bundle lean.
        wallBtn.addEventListener("click", async () => {
            try {
                const mod = await import('../dialogs/wall.js');
                await mod.openWallDialog({ projectId, slug: getSlug() || "", role: currentUserProjectRole });
            }
            catch (err) {
                console.error('wall load failed', err);
                showToast(t("board.wallOpenFailed"));
            }
        });
        wallBtn[BOUND_FLAG] = true;
    }
    const userAvatarBtn = document.getElementById("userAvatarBtn");
    if (userAvatarBtn && !userAvatarBtn[BOUND_FLAG]) {
        userAvatarBtn.addEventListener("click", async () => {
            setSettingsActiveTab("profile");
            await renderSettingsModal();
            settingsDialog.showModal();
        });
        userAvatarBtn[BOUND_FLAG] = true;
    }
    bindMobileTabClickHandlersIfNeeded();
    attachBoardDelegationHandlers();
    initMobileLoadMoreVisibility();
    if (currentUserProjectRole === "maintainer" || isTemporaryBoard(board)) {
        initDnD();
    }
    // Add "No results" state if search is active and no todos match
    if (search && search.trim() !== "") {
        const totalTodos = Object.values(board.columns).reduce((sum, todos) => sum + todos.length, 0);
        if (totalTodos === 0) {
            const boardEl = document.querySelector(".board");
            if (boardEl) {
                boardEl.insertAdjacentHTML("beforeend", buildNoResultsHtml(search));
            }
        }
    }
    // Initialize mobile tabs display
    updateMobileTabs();
}
function priorityFilterExistsOnBoard(board, priority) {
    if (!priority || priority === NO_PRIORITY_FILTER_VALUE)
        return true;
    return (board.priorityOrder ?? []).some((tier) => tier.key === priority);
}
async function loadSprintVocabulary(slug, isCurrent) {
    const requestSeq = ++sprintVocabularyLoadSequence;
    try {
        const sprintsResp = await apiFetch(`/api/board/${slug}/sprints`);
        if (requestSeq !== sprintVocabularyLoadSequence || !isCurrent() || getSlug() !== slug)
            return;
        if (!boardSprintsEnabled(getBoard())) {
            clearSprintChipData();
            updateChipsOnly(getSprintIdFromUrl());
            return;
        }
        const sprints = normalizeSprints(sprintsResp);
        setSprintChipDataForSlug(slug, sprints.length > 0 ? { ...(sprintsResp || {}), sprints } : null);
        updateChipsOnly(getSprintIdFromUrl());
    }
    catch {
        if (requestSeq !== sprintVocabularyLoadSequence || !isCurrent() || getSlug() !== slug)
            return;
        clearSprintChipData();
        updateChipsOnly(getSprintIdFromUrl());
    }
}
// Load board by slug
export async function loadBoardBySlug(slug, tags, search, sprintId = null, assignee = null, sort = null, priority = null, protectDrag = false) {
    ensureBoardI18nBinding();
    if (!slug) {
        throw new Error("Slug is required");
    }
    const guardedRefresh = protectDrag && getSlug() === slug;
    const readRevision = boardDragRevision();
    const deferDragRefresh = () => {
        if (!guardedRefresh || getSlug() !== slug)
            return false;
        if (!dragInProgress && !isBoardMovePending(slug) && boardDragRevision() === readRevision)
            return false;
        refetchBoardFromRealtime(slug, true);
        return true;
    };
    if (deferDragRefresh())
        return;
    debugLog("loadBoardBySlug start", slug);
    clearPendingRealtimeRefresh();
    const requestSeq = ++boardLoadSequence;
    const requestSlug = slug;
    const requestTags = normalizeBoardTagFilters(tags);
    const requestSearch = search || "";
    const requestSprintId = sprintId ?? null;
    const requestAssignee = assignee ?? null;
    const requestSort = sort ?? null;
    const requestPriority = priority ?? null;
    // Clear stale members from prior board immediately; prevents stale data if fetch fails early.
    if (!guardedRefresh) {
        setBoardMembers([]);
        resetBoardFilterUiState();
        lastUpdateBoardContentBoard = null;
    }
    const params = new URLSearchParams();
    params.set("limitPerLane", String(Math.max(getRequestedBoardLimitPerLane(slug), getBoardLimitPerLaneFloor(slug))));
    appendTagParams(params, requestTags);
    if (search)
        params.set("search", search);
    if (requestSprintId)
        params.set("sprintId", requestSprintId);
    if (requestAssignee)
        params.set("assignee", requestAssignee);
    if (requestSort)
        params.set("sort", requestSort);
    if (requestPriority)
        params.set("priority", requestPriority);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const readStartedAt = performance.now();
    let board;
    try {
        board = boardMoveRecovery(slug)
            ? await withBoardRequestDeadline((signal) => apiFetch(`/api/board/${slug}${qs}`, { signal }))
            : await apiFetch(`/api/board/${slug}${qs}`);
    }
    catch (err) {
        const reason = err?.data?.error?.details?.reason;
        if (err?.status === 400 && requestSprintId && (reason === "sprints_disabled" || reason === "invalid_sprint_id")) {
            const url = new URL(window.location.href);
            url.searchParams.delete("sprintId");
            const newUrl = url.pathname + (url.search ? url.search : "");
            history.replaceState({}, "", newUrl);
            await loadBoardBySlug(slug, requestTags, search, null, assignee, sort, priority, protectDrag);
            return;
        }
        throw err;
    }
    if (requestSeq !== boardLoadSequence)
        return;
    const currentUrl = new URL(window.location.href);
    const currentPath = currentUrl.pathname.match(/^\/([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)(?:\/t\/\d+)?\/?$/);
    const currentSlug = currentPath ? currentPath[1] : "";
    const currentTags = getTagsFromUrl();
    const currentSearch = currentUrl.searchParams.get("search") || "";
    const currentSprintId = currentUrl.searchParams.get("sprintId") || null;
    const currentAssignee = currentUrl.searchParams.get("assignee") || null;
    const currentSort = currentUrl.searchParams.get("sort") || null;
    const currentPriority = currentUrl.searchParams.get("priority") || null;
    if (currentSlug !== requestSlug || !sameOrderedTags(currentTags, requestTags) || currentSearch !== requestSearch || (currentSprintId || null) !== (requestSprintId || null) || (currentAssignee || null) !== (requestAssignee || null) || (currentSort || null) !== (requestSort || null) || (currentPriority || null) !== (requestPriority || null))
        return;
    if (deferDragRefresh())
        return;
    if (!priorityFilterExistsOnBoard(board, requestPriority)) {
        currentUrl.searchParams.delete("priority");
        history.replaceState({}, "", currentUrl.pathname + currentUrl.search + currentUrl.hash);
        await loadBoardBySlug(slug, requestTags, requestSearch, requestSprintId, requestAssignee, requestSort, null, protectDrag);
        return;
    }
    if (!guardedRefresh)
        resetBoardLimitPerLaneFloor();
    // Defer sprints — render board first, then load in background
    clearSprintChipDataIfSlugChanged(slug);
    const effectiveSprintId = requestSprintId;
    const rendered = await bootstrapLoadedBoardView({
        board,
        slug,
        search,
        isCurrent: () => requestSeq === boardLoadSequence && getSlug() === requestSlug,
        beforeApply: guardedRefresh ? () => requestSeq === boardLoadSequence && getSlug() === requestSlug && window.location.pathname === currentUrl.pathname && window.location.search === currentUrl.search && !deferDragRefresh() : undefined,
        setResolvedRole: (role) => {
            currentUserProjectRole = role;
        },
        markMembersFetched: (projectId) => {
            lastFetchedProjectId = projectId;
        },
        renderLoadedBoard: (renderOpts) => {
            if (guardedRefresh) {
                resetBoardLimitPerLaneFloor();
                resetBoardFilterUiState();
                lastUpdateBoardContentBoard = null;
            }
            setBoardAccess(accessForMemberRouteBoard(board));
            renderBoardFromData(board, renderOpts.projectId, requestTags, search || "", effectiveSprintId, requestAssignee, requestSort, requestPriority, renderOpts);
        },
        markLoadSuccess: (loadedSlug) => {
            markBoardLoadSucceeded(loadedSlug);
        },
        boundMemberHydration: !!boardMoveRecovery(slug),
        canRetainMemberState: () => {
            const user = getUser();
            const previousBoard = getBoard();
            if (!user || previousBoard?.project?.id !== board.project.id)
                return false;
            if (getSlug() !== requestSlug)
                return false;
            const currentMember = getBoardMembers().find((member) => member.userId === user.id);
            return !!currentMember && currentMember.role === currentUserProjectRole;
        },
    });
    if (!rendered)
        return;
    completeBoardMoveRecovery(slug, readRevision, readStartedAt);
    debugLog("loadBoardBySlug end (success)", slug);
    if (!boardSprintsEnabled(board)) {
        sprintVocabularyLoadSequence++;
        clearSprintChipData();
    }
    else if (!isAnonymousBoard(board) && !hasSprintChipDataForSlug(slug)) {
        setSprintChipDataForSlug(slug, null);
        void loadSprintVocabulary(slug, () => requestSeq === boardLoadSequence && getSlug() === requestSlug);
    }
}
registerAgendaDayRefresh((board) => {
    const slug = getSlug();
    if (slug && getBoard()?.project.id === board.project.id && (!board.project.slug || board.project.slug === slug)) {
        refetchBoardFromRealtime(slug);
    }
});
// Register board refresher with orchestration layer
registerBoardRefresher(async (slug, tags, search, sprintId, assignee, sort, priority) => {
    await loadBoardBySlug(slug, tags, search || null, sprintId ?? null, assignee ?? null, sort ?? null, priority ?? null, true);
});
// Register sprints-only refresher (chips update without full board reload)
registerSprintsRefresher(async (slug) => {
    if (getSlug() !== slug)
        return;
    if (!boardSprintsEnabled(getBoard()))
        return;
    await loadSprintVocabulary(slug, () => getSlug() === slug);
});
ensureSprintSubscription();
function clearPendingHighlight() {
    if (highlightRafId !== null) {
        cancelAnimationFrame(highlightRafId);
        highlightRafId = null;
    }
    if (highlightTimeoutId !== null) {
        clearTimeout(highlightTimeoutId);
        highlightTimeoutId = null;
    }
}
export function onTodoDialogClosed() {
    clearResolverRequest();
    clearPendingHighlight();
    setOpenTodoSegment(null);
}
async function resolveTodoByLocalId(slug, localId) {
    clearResolverRequest();
    const controller = new AbortController();
    resolverController = controller;
    try {
        return await apiFetch(`/api/board/${slug}/todos/${localId}`, { signal: controller.signal });
    }
    finally {
        if (resolverController === controller) {
            resolverController = null;
        }
    }
}
async function openTodoFromPath(slug, openTodoSegment) {
    const localId = parseInt(openTodoSegment, 10);
    if (Number.isNaN(localId))
        return;
    if (isSameEditingTodo(localId))
        return;
    const todoFromBoard = findTodoInBoardByLocalId(localId);
    if (todoFromBoard) {
        await runWhileTodoDialogOpening(() => openTodoDialog({ mode: "edit", todo: todoFromBoard, onNavigateToLinkedTodo: navigate, role: currentUserProjectRole }));
        setOpenTodoSegment(String(localId));
        scheduleCardHighlight(todoFromBoard);
        return;
    }
    try {
        const resolved = await resolveTodoByLocalId(slug, localId);
        if (isSameEditingTodo(localId))
            return;
        await runWhileTodoDialogOpening(() => openTodoDialog({ mode: "edit", todo: resolved, onNavigateToLinkedTodo: navigate, role: currentUserProjectRole }));
        setOpenTodoSegment(String(localId));
    }
    catch (err) {
        if (err?.name === "AbortError")
            return;
        if (err?.status === 404) {
            showToast(t("board.openTodo.notFound"));
        }
        else if (err?.status === 403) {
            showToast(t("board.openTodo.accessDenied"));
        }
        else {
            showToast(apiErrorMessage(err, { fallbackKey: "board.openTodo.failed" }));
        }
        replaceBoardPath(slug);
        setOpenTodoSegment(null);
    }
}
// Main render function for board view
export async function renderBoard(slug, tags, search, sprintId, assignee = null, sort = null, priority = null, openTodoId = null, openTodoSegment = null, opts = {}) {
    ensureBoardI18nBinding();
    cancelPendingSearchReload();
    if (!slug)
        throw new Error("Slug is required");
    debugLog("renderBoard start", slug);
    if (opts.skipLoad) {
        if (!getBoard() || getSlug() !== slug) {
            opts.skipLoad = false;
        }
    }
    if (opts.prefetchedBoard && opts.prefetchedBoard.project?.id) {
        const board = opts.prefetchedBoard;
        setBoardMembers([]);
        resetBoardFilterUiState();
        clearSprintChipDataIfSlugChanged(slug);
        const rendered = await bootstrapLoadedBoardView({
            board,
            slug,
            search,
            isCurrent: () => getSlug() === slug,
            setResolvedRole: (role) => {
                currentUserProjectRole = role;
            },
            markMembersFetched: (projectId) => {
                lastFetchedProjectId = projectId;
            },
            renderLoadedBoard: (renderOpts) => {
                setBoardAccess(accessForMemberRouteBoard(board));
                renderBoardFromData(board, renderOpts.projectId, tags, search || "", sprintId, assignee, sort, priority, renderOpts);
            },
            markLoadSuccess: (loadedSlug) => {
                markBoardLoadSucceeded(loadedSlug);
            },
        });
        if (!rendered)
            return;
        if (getSlug() === slug)
            connectBoardEvents(slug);
        if (!boardSprintsEnabled(board)) {
            sprintVocabularyLoadSequence++;
            clearSprintChipData();
        }
        else if (!isAnonymousBoard(board) && !hasSprintChipDataForSlug(slug)) {
            setSprintChipDataForSlug(slug, null);
            void loadSprintVocabulary(slug, () => getSlug() === slug);
        }
    }
    else if (!opts.skipLoad) {
        setInitialBoardLoadInFlight(slug);
        let loadFailed = false;
        try {
            await loadBoardBySlug(slug, tags, search || null, sprintId, assignee, sort, priority);
        }
        catch (err) {
            loadFailed = true;
            throw err;
        }
        finally {
            setInitialBoardLoadInFlight(null);
            // A denied or failed member read must not open board realtime for that
            // slug (it may resolve to the public view, which uses only the public stream).
            if (!loadFailed && getSlug() === slug)
                connectBoardEvents(slug);
        }
    }
    if (openTodoSegment) {
        await openTodoFromPath(slug, openTodoSegment);
        return;
    }
    setOpenTodoSegment(null);
    clearResolverRequest();
    if (getEditingTodo()) {
        const dialog = document.getElementById("todoDialog");
        if (dialog?.open) {
            dialog.close();
        }
    }
    if (openTodoId) {
        const todoId = parseInt(openTodoId, 10);
        if (!Number.isNaN(todoId)) {
            const board = getBoard();
            let opened = false;
            if (board?.columns) {
                const statuses = Object.keys(board.columns);
                let todo;
                for (const st of statuses) {
                    const list = board.columns[st] || [];
                    todo = list.find((t) => t.id === todoId);
                    if (todo)
                        break;
                }
                if (todo) {
                    openTodoDialog({ mode: "edit", todo, onNavigateToLinkedTodo: navigate, role: currentUserProjectRole });
                    opened = true;
                }
            }
            // Only clean URL when we actually opened the modal (so refresh doesn't re-open)
            if (opened) {
                const url = new URL(window.location.href);
                url.searchParams.delete("openTodoId");
                const newUrl = url.pathname + (url.search ? url.search : "");
                history.replaceState({}, "", newUrl);
            }
        }
    }
}
