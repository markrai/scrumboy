import { apiFetch } from '../api.js';
import { apiErrorMessage, t } from '../i18n/index.js';
import { getAssigneeFromUrl, getPriorityFromUrl, getSlug, getTagsFromUrl, getSearch, getSortFromUrl, getSprintIdFromUrl, getBoardLaneMeta } from '../state/selectors.js';
import { appendTagParams } from '../state/board-filter-url.js';
import { showToast } from '../utils.js';
import { invalidateBoard, setBoardLimitPerLaneFloor } from '../orchestration/board-refresh.js';
import { recordBoardInteraction, recordLocalMutation } from '../realtime/guard.js';
import { beginBoardMove, BOARD_MOVE_RECOVERY_RETRY_MS, boardMoveRecovery, finishBoardMove, isBoardMoveLocked, recordDragStart, requireBoardMoveRecovery, withBoardRequestDeadline } from './board-drag-state.js';
// Module-level state for drag and drop
export let dragInProgress = false;
export let dragJustEnded = false;
let activeSortableSlug = null;
const recoveryScheduled = new Set();
let activeSortables = [];
let dragDropGeneration = 0;
let dragJustEndedTimer = null;
let boardColumns = columnsSpec();
let mobileTabIntroGlowTimer = null;
function isChronologicalSortActive() {
    const sort = getSortFromUrl();
    return sort === "newest" || sort === "oldest" || sort === "due";
}
/**
 * Fallback column list when the board API omits `columnOrder` (should be rare).
 * Keys MUST match store/API workflow keys (`internal/store` DefaultColumn*).
 */
export function columnsSpec() {
    return [
        { key: "backlog", title: "Backlog", color: undefined },
        { key: "not_started", title: "Not Started", color: undefined },
        { key: "doing", title: "In Progress", color: undefined },
        { key: "testing", title: "Testing", color: undefined },
        { key: "done", title: "Done", color: undefined },
    ];
}
export function setDnDColumns(columns) {
    boardColumns = columns.length > 0 ? columns : columnsSpec();
}
const LANE_CARD_CLASSES = ['card--backlog', 'card--not_started', 'card--in_progress', 'card--doing', 'card--testing', 'card--done'];
/** Maps workflow column_key to existing card border CSS suffix (legacy `in_progress` vs API `doing`). */
function cardClassSuffixForLaneKey(key) {
    const k = key.toLowerCase();
    if (k === "doing")
        return "in_progress";
    return k;
}
function updateCardColorOptimistic(card, targetKey, targetColor) {
    const btn = (card instanceof HTMLButtonElement ? card : card.querySelector('button.card'));
    if (!btn)
        return;
    LANE_CARD_CLASSES.forEach((c) => btn.classList.remove(c));
    if (targetColor) {
        btn.style.borderColor = targetColor;
    }
    else {
        btn.style.borderColor = '';
        btn.classList.add(`card--${cardClassSuffixForLaneKey(targetKey)}`);
    }
}
function setMobileDragging(active) {
    const wrapper = document.querySelector(".mobile-board-wrapper");
    if (wrapper)
        wrapper.classList.toggle("dragging", active);
}
function clearPostDragClickSuppression() {
    if (dragJustEndedTimer != null) {
        clearTimeout(dragJustEndedTimer);
        dragJustEndedTimer = null;
    }
    dragJustEnded = false;
}
function suppressPostDragClick() {
    clearPostDragClickSuppression();
    dragJustEnded = true;
    dragJustEndedTimer = setTimeout(() => {
        dragJustEndedTimer = null;
        dragJustEnded = false;
    }, 250);
}
function clearMobileTabIntroGlow() {
    if (mobileTabIntroGlowTimer != null) {
        clearTimeout(mobileTabIntroGlowTimer);
        mobileTabIntroGlowTimer = null;
    }
    document.getElementById("mobileTabDropZones")?.classList.remove("mobile-tab-drops--intro-glow");
}
function startMobileTabIntroGlow() {
    const zones = document.getElementById("mobileTabDropZones");
    if (!zones)
        return;
    clearMobileTabIntroGlow();
    zones.classList.add("mobile-tab-drops--intro-glow");
    mobileTabIntroGlowTimer = setTimeout(() => {
        mobileTabIntroGlowTimer = null;
        zones.classList.remove("mobile-tab-drops--intro-glow");
    }, 1000);
}
function parseLocalId(el) {
    if (!el)
        return null;
    const raw = el.getAttribute("data-todo-local-id");
    if (raw == null)
        return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
}
function hasActiveBoardSubsetFilter() {
    const sprintId = getSprintIdFromUrl();
    const assignee = getAssigneeFromUrl();
    const priority = getPriorityFromUrl();
    return !!(getTagsFromUrl().length > 0
        || (getSearch() && getSearch().trim() !== "")
        || (sprintId && sprintId.trim() !== "")
        || (assignee && assignee.trim() !== "")
        || (priority && priority.trim() !== ""));
}
function getLaneItems(status) {
    const list = document.getElementById(`list_${status}`);
    if (!list)
        return [];
    return Array.from(list.querySelectorAll("[data-todo-local-id]"));
}
function preserveVisibleLaneCount(status, includePendingItem) {
    const slug = getSlug();
    if (!slug)
        return;
    const visibleCount = getLaneItems(status).length + (includePendingItem ? 1 : 0);
    setBoardLimitPerLaneFloor(visibleCount, slug);
}
async function getHiddenLaneBoundaryLocalId(status) {
    const slug = getSlug();
    const meta = getBoardLaneMeta()[status];
    if (!slug || !meta?.hasMore || !meta.nextCursor)
        return null;
    const params = new URLSearchParams();
    params.set("limit", "1");
    params.set("afterCursor", meta.nextCursor);
    const tags = getTagsFromUrl();
    const search = getSearch();
    const sprintId = getSprintIdFromUrl();
    const assignee = getAssigneeFromUrl();
    const sort = getSortFromUrl();
    const priority = getPriorityFromUrl();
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
    const res = await withBoardRequestDeadline((signal) => apiFetch(`/api/board/${slug}/lanes/${status}?${params.toString()}`, { signal }));
    return res?.items?.[0]?.localId ?? null;
}
async function getFilteredLaneEndMove(status) {
    const items = getLaneItems(status);
    const afterId = parseLocalId(items[items.length - 1] ?? null);
    // Filtered bottom-of-lane drops need the first hidden match as a boundary.
    const beforeId = await getHiddenLaneBoundaryLocalId(status);
    return { afterId, beforeId };
}
function syncMoveLock(slug) {
    if (activeSortableSlug !== slug || getSlug() !== slug)
        return;
    for (const sortable of activeSortables) {
        sortable.option("disabled", isBoardMoveLocked(slug));
    }
}
function scheduleMoveRecovery(move, delay = 0) {
    if (recoveryScheduled.has(move) || boardMoveRecovery(move.slug) !== move || getSlug() !== move.slug || activeSortableSlug !== move.slug)
        return;
    recoveryScheduled.add(move);
    const attempt = async () => {
        try {
            if (boardMoveRecovery(move.slug) !== move || getSlug() !== move.slug || activeSortableSlug !== move.slug || !document.querySelector(".mobile-board-wrapper"))
                return;
            await invalidateBoard(move.slug, getTagsFromUrl(), getSearch(), getSprintIdFromUrl(), getAssigneeFromUrl(), getSortFromUrl(), getPriorityFromUrl(), true);
        }
        catch (err) {
            if (delay === 0 && getSlug() === move.slug)
                showToast(apiErrorMessage(err, { fallbackKey: "board.refreshFailed" }));
        }
        finally {
            recoveryScheduled.delete(move);
            if (document.querySelector(".mobile-board-wrapper"))
                scheduleMoveRecovery(move, BOARD_MOVE_RECOVERY_RETRY_MS);
        }
    };
    if (delay === 0)
        void attempt();
    else
        setTimeout(() => void attempt(), delay);
}
export function initDnD() {
    const cancelledActiveDrag = dragInProgress;
    const generation = ++dragDropGeneration;
    const slug = getSlug();
    activeSortableSlug = slug;
    const chronological = isChronologicalSortActive();
    // Destroy previous instances to prevent duplicate handlers
    for (const s of activeSortables) {
        try {
            s.destroy();
        }
        catch (_) { /* element may already be removed */ }
    }
    activeSortables = [];
    document.querySelectorAll("body > .card--fallback").forEach((ghost) => ghost.remove());
    clearMobileTabIntroGlow();
    setMobileDragging(false);
    dragInProgress = false;
    if (cancelledActiveDrag)
        suppressPostDragClick();
    const group = "board";
    const callbackIsCurrent = () => generation === dragDropGeneration
        && slug === getSlug()
        && chronological === isChronologicalSortActive();
    const handleEnd = async (evt) => {
        if (!callbackIsCurrent())
            return;
        dragInProgress = false;
        suppressPostDragClick();
        clearMobileTabIntroGlow();
        setMobileDragging(false);
        recordBoardInteraction();
        if (!slug)
            return;
        const move = beginBoardMove(slug, () => syncMoveLock(slug));
        if (!move)
            return;
        let dispatchedMove = false;
        let observedMoveSuccess = false;
        try {
            syncMoveLock(slug);
            const item = evt.item;
            if (!item)
                return;
            const todoLocalId = parseLocalId(item);
            if (!todoLocalId)
                return;
            const list = evt.to;
            const toStatus = list.getAttribute("data-status");
            if (!toStatus)
                return;
            const fromStatus = evt.from?.getAttribute("data-status");
            const sameLane = evt.from === evt.to || (fromStatus != null && fromStatus === toStatus);
            if (chronological && sameLane)
                return;
            const isTabDrop = !!list.closest("#mobileTabDropZones");
            const filteredSubsetActive = hasActiveBoardSubsetFilter();
            let afterId = null;
            let beforeId = null;
            if (chronological) {
                // Chronological DOM neighbors are not valid manual-rank anchors: a
                // cross-lane drop always appends to the end of the target lane's
                // rank order instead. Same-lane reordering is disabled via the
                // per-Sortable `sort: false` option set below.
            }
            else if (isTabDrop) {
                if (filteredSubsetActive) {
                    ({ afterId, beforeId } = await getFilteredLaneEndMove(toStatus));
                }
            }
            else {
                afterId = parseLocalId(item.previousElementSibling);
                beforeId = parseLocalId(item.nextElementSibling);
                if (filteredSubsetActive && beforeId == null) {
                    beforeId = await getHiddenLaneBoundaryLocalId(toStatus);
                }
            }
            if (!callbackIsCurrent())
                return;
            // No-op: dropped in the same position it started
            if (!isTabDrop && evt.from === evt.to && evt.oldIndex === evt.newIndex)
                return;
            if (filteredSubsetActive) {
                preserveVisibleLaneCount(toStatus, isTabDrop);
            }
            recordLocalMutation();
            dispatchedMove = true;
            await withBoardRequestDeadline((signal) => apiFetch(`/api/board/${slug}/todos/${todoLocalId}/move`, {
                method: "POST",
                body: JSON.stringify({ toStatus, afterId, beforeId }),
                signal,
            }));
            observedMoveSuccess = true;
            if (!callbackIsCurrent()) {
                requireBoardMoveRecovery(move);
                scheduleMoveRecovery(move);
                return;
            }
            const targetCol = boardColumns.find((c) => c.key === toStatus);
            if (targetCol) {
                const cardEl = item.classList.contains('card') ? item : item.closest('.card');
                if (cardEl)
                    updateCardColorOptimistic(cardEl, toStatus, targetCol.color);
            }
            const laneChanged = fromStatus != null && fromStatus !== toStatus;
            if (laneChanged) {
                const laneTitle = targetCol?.title ?? toStatus;
                showToast(t("board.todo.movedTo", { lane: laneTitle }));
            }
            // Rely on SSE todo_moved event (debounced ~400ms) to refresh board; avoid double fetch.
        }
        catch (err) {
            if (getSlug() === slug)
                showToast(apiErrorMessage(err, { fallbackKey: "board.todo.moveFailed" }));
            requireBoardMoveRecovery(move, dispatchedMove && !observedMoveSuccess);
            scheduleMoveRecovery(move);
        }
        finally {
            if (!move.recovering)
                finishBoardMove(move);
        }
    };
    boardColumns.forEach((c) => {
        const el = document.getElementById(`list_${c.key}`);
        if (!el)
            return;
        activeSortables.push(Sortable.create(el, {
            group,
            disabled: isBoardMoveLocked(slug),
            sort: !chronological,
            handle: ".card__drag-handle",
            animation: 150,
            ghostClass: "card--ghost",
            dragClass: "card--drag",
            forceFallback: true,
            fallbackOnBody: true,
            fallbackClass: "card--fallback",
            delay: 100,
            delayOnTouchOnly: true,
            onStart: () => {
                if (!callbackIsCurrent() || isBoardMoveLocked(slug))
                    return;
                clearPostDragClickSuppression();
                dragInProgress = true;
                recordDragStart();
                setMobileDragging(true);
                startMobileTabIntroGlow();
                recordBoardInteraction();
            },
            onEnd: handleEnd,
        }));
    });
    // Mobile tab drop zones: accept cards dragged onto the lane tabs
    boardColumns.forEach((c) => {
        const el = document.getElementById(`tab_drop_${c.key}`);
        if (!el)
            return;
        activeSortables.push(Sortable.create(el, {
            group,
            disabled: isBoardMoveLocked(slug),
            animation: 150,
            ghostClass: "card--ghost-tab",
            dragClass: "card--drag",
            onEnd: handleEnd,
        }));
    });
    const recovery = boardMoveRecovery(slug);
    if (recovery)
        scheduleMoveRecovery(recovery, BOARD_MOVE_RECOVERY_RETRY_MS);
}
