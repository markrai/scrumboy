import { apiFetch } from './api.js';
import { renderAuth, renderResetPassword, renderProjects, renderDashboard, renderBoard, renderArchive, renderNotFound, stopArchiveEvents, stopBoardEvents, resolvePublicBoard, applyPublicBoardRoute, isPublicBoardSessionFor, stopPublicBoard } from './views/index.js';
import { startGlobalRealtime, stopGlobalRealtime, initForegroundLifecycle } from './core/realtime.js';
import { hydrateNotificationsForUser, initNotificationBadge } from './core/notifications.js';
import { unsubscribeFromPush, maybeAutoSubscribePushAfterLogin } from './core/push.js';
import { getAuthStatusChecked, getUser, getBootstrapAvailable, getAuthStatusAvailable, getBoard, getOidcEnabled, getMobileOidcEnabled, getLocalAuthEnabled, getPushConfigured, getSelfServicePasswordResetEnabled } from './state/selectors.js';
import { setAuthStatusChecked, setAuthStatusAvailable, setUser, setBootstrapAvailable, setPushConfigured, setPushStatus, setSelfServicePasswordResetEnabled, setEmailNotifyAvailable, setOidcEnabled, setMobileOidcEnabled, setLocalAuthEnabled, setWallEnabled, setMarkdownNotesEnabled, setMermaidNotesEnabled, setInlineImagesEnabled, setAttachmentsEnabled, setPublicProjectsEnabled, setLandingPageEnabled, setRoute, setSearch, setSlug, setProjectId, setBoard, setBoardAccess, resetUserScopedState, setTagColors, setOpenTodoSegment, hydrateDashboardTodoSortFromServer } from './state/mutations.js';
import { invalidateServiceAccountsLifecycle } from './dialogs/settings-service-accounts.js';
import { setDrawingFeatureFlags } from './drawing/drawing-flags.js';
import { getTagsFromUrl, sameOrderedTags } from './state/board-filter-url.js';
import { loadUserTheme } from './theme.js';
import { appHomePath, isWorkspacePath } from './app-home.js';
import { redirectAfterAuth, sanitizePostAuthNext } from './utils.js';
import { applyWallpaperForAuthContext, loadUserWallpaper } from './wallpaper.js';
import { hydrateVoiceFlowEnabledFromServer, hydrateVoiceFlowContinueConversationFromServer, hydrateVoiceFlowHandsFreeConfirmationFromServer, hydrateVoiceFlowModeFromServer, VOICE_FLOW_ENABLED_PREFERENCE_KEY, VOICE_FLOW_CONTINUE_CONVERSATION_PREFERENCE_KEY, VOICE_FLOW_HANDS_FREE_CONFIRMATION_PREFERENCE_KEY, VOICE_FLOW_MODE_PREFERENCE_KEY, } from './core/voiceflow-preferences.js';
import { loadUserEmailNotifyPref } from './core/email-notify-preferences.js';
import { setDefaultCardsPerLane, CARDS_PER_LANE_PREFERENCE_KEY } from './orchestration/board-refresh.js';
import { loadWrapLanesPreferenceFromServer, WRAP_LANES_PREFERENCE_KEY, } from './core/wrap-lanes-preferences.js';
import { BOARD_FILTER_LAYOUT_PREFERENCE_KEY, loadBoardFilterLayoutPreferenceFromServer, } from './core/board-filter-layout-preferences.js';
import { AGENDA_START_OF_DAY_PREFERENCE_KEY, loadAgendaStartOfDayPreferenceFromServer, onAgendaStartOfDayAuthUserChanged, } from './core/agenda-start-of-day-preferences.js';
import { AGENDA_NOW_LINE_PREFERENCE_KEY, loadAgendaNowLinePreferenceFromServer, onAgendaNowLineAuthUserChanged, } from './core/agenda-now-line-preferences.js';
import { BOARD_TODO_SORT_PREFERENCE_KEY, boardTodoSortUrlParam, getBoardTodoSortPreference, isBoardTodoSortUrlParam, loadBoardTodoSortPreferenceFromServer, } from './core/board-sort-preferences.js';
import { hydrateDashboardWidgetFromNetwork, setDashboardWidgetCurrentUser } from './dashboard-widget-publish.js';
// Attach foreground listeners once at module load (idempotent guard lives in initForegroundLifecycle).
initForegroundLifecycle();
let isRouting = false;
let rerouteRequested = false;
let lastHandledBoardRoute = null;
/** True until the first routeOnce after a full document load (F5 / cold open). */
let isDocumentColdStart = true;
function navigate(path, options) {
    console.log("navigate called with path:", path);
    history.pushState(options?.state ?? {}, "", path);
    router().catch((err) => {
        console.error("Router error:", err);
    });
}
/** Unmatched paths and missing board/archive destinations rewrite to `/` (main login entry). */
function redirectMissingClientPathToHome(opts) {
    if (!getAuthStatusAvailable()) {
        window.location.assign("/");
        return;
    }
    // Preserve a same-origin client path for post-login return (existence-hiding 404s still look identical).
    const preservedNext = opts?.next;
    history.replaceState({}, "", appHomePath());
    if (preservedNext && getUser() == null) {
        renderAuth({
            next: preservedNext,
            bootstrap: getBootstrapAvailable(),
            oidcEnabled: getOidcEnabled(),
            mobileOidcEnabled: getMobileOidcEnabled(),
            localAuthEnabled: getLocalAuthEnabled(),
            selfServicePasswordResetEnabled: getSelfServicePasswordResetEnabled(),
        });
        return;
    }
    rerouteRequested = true;
}
function authOverlayOptions(next, opts) {
    return {
        next,
        bootstrap: opts?.bootstrap ?? getBootstrapAvailable(),
        oidcEnabled: getOidcEnabled(),
        mobileOidcEnabled: getMobileOidcEnabled(),
        localAuthEnabled: getLocalAuthEnabled(),
        selfServicePasswordResetEnabled: getSelfServicePasswordResetEnabled(),
    };
}
function parseRoute() {
    const path = window.location.pathname;
    const url = new URL(window.location.href);
    const tags = getTagsFromUrl();
    const search = url.searchParams.get("search") || "";
    const sprintIdRaw = url.searchParams.get("sprintId");
    const sprintId = sprintIdRaw === "" ? null : (sprintIdRaw || null);
    const assigneeRaw = url.searchParams.get("assignee");
    const assignee = assigneeRaw === "" ? null : (assigneeRaw || null);
    const sortRaw = url.searchParams.get("sort");
    const sort = sortRaw === "" ? null : (sortRaw || null);
    const priorityRaw = url.searchParams.get("priority");
    const priority = priorityRaw === "" ? null : (priorityRaw || null);
    const openTodoId = url.searchParams.get("openTodoId") || undefined;
    if (path === "/")
        return { name: "projects" };
    // /_app is the Full Mode workspace entry. Anonymous Mode keeps its previous
    // not-found handling for this path.
    if (isWorkspacePath(path) && getAuthStatusAvailable())
        return { name: "projects", workspaceAlias: true };
    if ((path === "/auth/login" || path === "/auth/login/") && getAuthStatusAvailable()) {
        return { name: "login", next: url.searchParams.get("next") };
    }
    if (path === "/dashboard")
        return { name: "dashboard" };
    if (path === "/auth/reset-password")
        return { name: "reset-password", token: url.searchParams.get("token") || undefined };
    const tm = path.match(/^\/([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)\/t\/(\d+)\/?$/);
    if (tm && !tm[1].includes("--"))
        return { name: "boardBySlug", slug: tm[1], tags, search, sprintId, assignee, sort, priority, openTodoSegment: tm[2] };
    const archiveTodoMatch = path.match(/^\/([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)\/archive\/t\/(\d+)\/?$/);
    if (archiveTodoMatch && !archiveTodoMatch[1].includes("--")) {
        return { name: "archiveBySlug", slug: archiveTodoMatch[1], openTodoSegment: archiveTodoMatch[2] };
    }
    const archiveMatch = path.match(/^\/([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)\/archive\/?$/);
    if (archiveMatch && !archiveMatch[1].includes("--"))
        return { name: "archiveBySlug", slug: archiveMatch[1] };
    // Canonical: /{slug} only (lowercase, digits, hyphens; max 32; no leading/trailing hyphen; no consecutive hyphens).
    const sm = path.match(/^\/([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)\/?$/);
    if (sm && !sm[1].includes("--"))
        return { name: "boardBySlug", slug: sm[1], tags, search, sprintId, assignee, sort, priority, openTodoId };
    return { name: "notfound", tags: [] };
}
function normalize(v) {
    return v || "";
}
function shouldDoLightweightBoardUpdate(r) {
    if (r.name !== "boardBySlug" || !r.slug || !getBoard())
        return false;
    if (!lastHandledBoardRoute)
        return false;
    const openSeg = r.openTodoSegment || null;
    const rSprintId = r.sprintId ?? null;
    const rAssignee = r.assignee ?? null;
    const rSort = r.sort ?? null;
    const rPriority = r.priority ?? null;
    return (lastHandledBoardRoute.slug === r.slug &&
        sameOrderedTags(lastHandledBoardRoute.tags, r.tags ?? []) &&
        normalize(lastHandledBoardRoute.search) === normalize(r.search) &&
        (lastHandledBoardRoute.sprintId ?? null) === rSprintId &&
        (lastHandledBoardRoute.assignee ?? null) === rAssignee &&
        (lastHandledBoardRoute.sort ?? null) === rSort &&
        (lastHandledBoardRoute.priority ?? null) === rPriority &&
        lastHandledBoardRoute.openTodoSegment !== openSeg);
}
async function routeOnce() {
    try {
        await routeOnceBody();
    }
    finally {
        // Prefetch boardData in history is only valid for same-session SPA handoffs.
        isDocumentColdStart = false;
    }
}
async function routeOnceBody(recheckAuth = true) {
    // Determine auth/bootstrap state deterministically via /api/auth/status.
    // In anonymous mode, returns 200 with user: null, bootstrapAvailable: false (no console errors, clear contract).
    // In full mode, returns 200 with user info and bootstrapAvailable flag.
    if (!getAuthStatusChecked()) {
        setAuthStatusChecked(true);
        const st = await apiFetch("/api/auth/status");
        // Use explicit mode field from server to determine anonymous vs full mode
        const isAnonymousMode = st.mode === "anonymous";
        setAuthStatusAvailable(!isAnonymousMode);
        // Wallpaper: defer until auth is known (no flash; anonymous deployment never shows wallpaper)
        applyWallpaperForAuthContext(!isAnonymousMode);
        // Detect user change and reset state if user ID changed
        const oldUser = getUser();
        const newUser = st && st.user ? st.user : null;
        const oldUserId = oldUser?.id || null;
        const newUserId = newUser?.id || null;
        let widgetIdentity = Promise.resolve();
        if (oldUserId !== newUserId) {
            // User changed (logout, login as different user, or initial load)
            resetUserScopedState();
            invalidateServiceAccountsLifecycle();
            stopGlobalRealtime();
            // Access mode depends on the signed-in identity: re-resolve the board.
            stopPublicBoard();
            widgetIdentity = setDashboardWidgetCurrentUser(newUserId);
        }
        setUser(newUser);
        if (oldUserId !== newUserId) {
            onAgendaStartOfDayAuthUserChanged(newUserId);
            onAgendaNowLineAuthUserChanged(newUserId);
        }
        setBootstrapAvailable(!!(st && st.bootstrapAvailable));
        setPushConfigured(!!(st && st.pushConfigured));
        setPushStatus(newUser ? st.push : null);
        setSelfServicePasswordResetEnabled(!!(st && st.selfServicePasswordResetEnabled));
        setEmailNotifyAvailable(!!(st && st.emailNotifyAvailable));
        setOidcEnabled(!!(st && st.oidcEnabled));
        setMobileOidcEnabled(!!(st && st.mobileOidcEnabled));
        setLocalAuthEnabled(st && st.localAuthEnabled !== false);
        setWallEnabled(!!(st && st.wallEnabled));
        setMarkdownNotesEnabled(!!(st && st.markdownNotesEnabled));
        setMermaidNotesEnabled(!!(st && st.mermaidNotesEnabled));
        setInlineImagesEnabled(!isAnonymousMode && !!(st && st.inlineImagesEnabled));
        setAttachmentsEnabled(!isAnonymousMode && !!(st && st.attachmentsEnabled));
        setDrawingFeatureFlags({
            story: !isAnonymousMode && !!(st && st.drawingEnabled),
            wall: !isAnonymousMode && !!(st && st.wallDrawingEnabled),
        });
        setPublicProjectsEnabled(!isAnonymousMode && !!(st && st.publicProjectsEnabled));
        setLandingPageEnabled(!isAnonymousMode && !!(st && st.landingPageEnabled));
        // Load full profile (including avatar) when logged in; /api/auth/status omits image to keep it lean
        if (newUser) {
            try {
                const me = await apiFetch("/api/me");
                if (!getAuthStatusChecked() || getUser() !== newUser)
                    return;
                if (me && me.id !== newUser.id) {
                    if (recheckAuth) {
                        setAuthStatusChecked(false);
                        await routeOnceBody(false);
                    }
                    return;
                }
                if (me)
                    setUser(me);
            }
            catch {
                // Ignore — session may be invalid or user logged out
            }
        }
        // Load user preferences if user is logged in (full mode only)
        if (newUser) {
            const startupUser = getUser();
            const isCurrentUser = () => getAuthStatusChecked() === true && getUser() === startupUser;
            if (startupUser?.id !== newUser.id || !isCurrentUser())
                return;
            const preferenceKeys = [
                "tagColors", "theme", "wallpaper", "projectView", "projectsTab", "dashboardTodoSort",
                VOICE_FLOW_ENABLED_PREFERENCE_KEY, VOICE_FLOW_MODE_PREFERENCE_KEY,
                VOICE_FLOW_HANDS_FREE_CONFIRMATION_PREFERENCE_KEY, VOICE_FLOW_CONTINUE_CONVERSATION_PREFERENCE_KEY,
                CARDS_PER_LANE_PREFERENCE_KEY, WRAP_LANES_PREFERENCE_KEY, BOARD_FILTER_LAYOUT_PREFERENCE_KEY,
                AGENDA_START_OF_DAY_PREFERENCE_KEY, AGENDA_NOW_LINE_PREFERENCE_KEY, BOARD_TODO_SORT_PREFERENCE_KEY,
                "emailNotifications",
            ];
            let snapshot;
            let useLegacyReads = false;
            let sessionChanged = false;
            try {
                const query = new URLSearchParams(preferenceKeys.map(key => ["keys", key]));
                const result = await apiFetch(`/api/user/preferences?${query}`, { cache: "no-store" });
                if (typeof result?.userId === "number" && result.userId !== startupUser.id) {
                    sessionChanged = true;
                }
                else if (result?.userId === startupUser.id && result.values && preferenceKeys.every(key => Object.prototype.hasOwnProperty.call(result.values, key) && typeof result.values[key] === "string")) {
                    snapshot = result.values;
                }
            }
            catch (error) {
                const err = error;
                sessionChanged = err?.status === 401;
                // The previous server treats the batch URL as a single read with no key.
                useLegacyReads = err?.status === 400 && err.data?.error?.code === "BAD_REQUEST" &&
                    err.data.error.message === "missing key parameter";
            }
            if (!isCurrentUser())
                return;
            const readPreference = async (key) => {
                if (!isCurrentUser() || sessionChanged)
                    throw new Error("Preference user changed");
                if (snapshot)
                    return { value: snapshot[key] };
                if (!useLegacyReads)
                    throw new Error("Startup preferences unavailable");
                try {
                    const response = await apiFetch("/api/user/preferences?key=" + encodeURIComponent(key), { cache: "no-store" });
                    if (!isCurrentUser())
                        throw new Error("Preference user changed");
                    return response;
                }
                catch (error) {
                    // Stop a failing legacy sequence, especially after expiry or throttling.
                    useLegacyReads = false;
                    sessionChanged = error?.status === 401;
                    throw error;
                }
            };
            // Load tag colors
            try {
                const resp = await readPreference("tagColors");
                if (resp && resp.value) {
                    const tagColors = JSON.parse(resp.value);
                    setTagColors(tagColors);
                }
            }
            catch (err) {
                // Ignore errors loading preferences (might not exist yet)
            }
            // Load theme
            await loadUserTheme(() => readPreference("theme"));
            // Load wallpaper
            await loadUserWallpaper(() => readPreference("wallpaper"), isCurrentUser, !!snapshot);
            if (!isCurrentUser())
                return;
            // Load UI preferences (projectView, projectsTab)
            try {
                const projectViewResp = await readPreference("projectView");
                if (projectViewResp && projectViewResp.value) {
                    localStorage.setItem("projectView", projectViewResp.value);
                }
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const projectsTabResp = await readPreference("projectsTab");
                if (projectsTabResp && projectsTabResp.value) {
                    localStorage.setItem("projectsTab", projectsTabResp.value);
                }
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const sortResp = await readPreference("dashboardTodoSort");
                const v = sortResp?.value;
                if (v === 'board' || v === 'activity') {
                    hydrateDashboardTodoSortFromServer(v);
                }
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const enabledResp = await readPreference(VOICE_FLOW_ENABLED_PREFERENCE_KEY);
                if (enabledResp?.value)
                    hydrateVoiceFlowEnabledFromServer(enabledResp.value);
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const modeResp = await readPreference(VOICE_FLOW_MODE_PREFERENCE_KEY);
                if (modeResp?.value)
                    hydrateVoiceFlowModeFromServer(modeResp.value);
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const confirmationResp = await readPreference(VOICE_FLOW_HANDS_FREE_CONFIRMATION_PREFERENCE_KEY);
                if (confirmationResp?.value)
                    hydrateVoiceFlowHandsFreeConfirmationFromServer(confirmationResp.value);
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const continuationResp = await readPreference(VOICE_FLOW_CONTINUE_CONVERSATION_PREFERENCE_KEY);
                if (continuationResp?.value)
                    hydrateVoiceFlowContinueConversationFromServer(continuationResp.value);
            }
            catch (err) {
                // Ignore errors
            }
            try {
                const cardsPerLaneResp = await readPreference(CARDS_PER_LANE_PREFERENCE_KEY);
                const n = cardsPerLaneResp?.value ? parseInt(cardsPerLaneResp.value, 10) : NaN;
                if (Number.isFinite(n))
                    setDefaultCardsPerLane(n);
            }
            catch (err) {
                // Ignore errors
            }
            await loadWrapLanesPreferenceFromServer(() => readPreference(WRAP_LANES_PREFERENCE_KEY));
            await loadBoardFilterLayoutPreferenceFromServer(() => readPreference(BOARD_FILTER_LAYOUT_PREFERENCE_KEY));
            await loadAgendaStartOfDayPreferenceFromServer(() => readPreference(AGENDA_START_OF_DAY_PREFERENCE_KEY));
            await loadAgendaNowLinePreferenceFromServer(() => readPreference(AGENDA_NOW_LINE_PREFERENCE_KEY));
            await loadBoardTodoSortPreferenceFromServer(() => readPreference(BOARD_TODO_SORT_PREFERENCE_KEY));
            await loadUserEmailNotifyPref(() => readPreference("emailNotifications"));
            if (!isCurrentUser())
                return;
            if (sessionChanged && recheckAuth) {
                setAuthStatusChecked(false);
                await routeOnceBody(false);
                return;
            }
            await widgetIdentity;
            if (!isCurrentUser())
                return;
            if (!sessionChanged)
                hydrateDashboardWidgetFromNetwork({ skipIfDashboardRoute: true });
        }
        if (getAuthStatusAvailable()) {
            initNotificationBadge();
            const sessionUser = getUser();
            if (sessionUser) {
                hydrateNotificationsForUser(sessionUser.id);
                startGlobalRealtime();
                if (getPushConfigured()) {
                    void maybeAutoSubscribePushAfterLogin(sessionUser.id);
                }
            }
            else {
                stopGlobalRealtime();
                hydrateNotificationsForUser(null);
                // Logged-out (full mode): best-effort remove this browser's push endpoint only. Server DELETE may
                // fail after auth is gone (harmless); local PushManager.unsubscribe still runs. A stale DB row is
                // acceptable—backend prunes the endpoint on failed send (4xx from the push service). Swallow errors
                // so startup routing never depends on push teardown.
                void unsubscribeFromPush().catch(() => { });
            }
        }
        else {
            // Anonymous mode: push API is unavailable; do not call unsubscribe here (would local-unsub without a server delete and is unnecessary).
            stopGlobalRealtime();
            hydrateNotificationsForUser(null);
        }
    }
    let r = parseRoute();
    // Unmatched client paths rewrite to the workspace home (Full Mode) or `/` (Anonymous Mode).
    if (r.name === "notfound") {
        redirectMissingClientPathToHome();
        return;
    }
    // Canonical workspace entry: with the landing override the workspace lives at
    // /_app (the server owns / for marketing); without it, /_app aliases to /.
    if (r.name === "projects") {
        const wantPath = appHomePath();
        if (window.location.pathname !== wantPath && (window.location.pathname === "/" || r.workspaceAlias)) {
            history.replaceState(history.state ?? {}, "", wantPath + window.location.search + window.location.hash);
        }
    }
    if (r.name === "login") {
        const destination = sanitizePostAuthNext(r.next) === "/" ? appHomePath() : sanitizePostAuthNext(r.next);
        if (getUser()) {
            if (/^\/attachments\/[^/?#]+(?:\?|$)/.test(destination)) {
                // Attachment responses are forced downloads owned by the server, not SPA
                // routes. A document navigation is required even when this login route is
                // opened with an already-authenticated session.
                redirectAfterAuth(destination);
                return;
            }
            // Already signed in: continue to the destination through ordinary resolution.
            history.replaceState({}, "", destination);
            rerouteRequested = true;
            return;
        }
        stopBoardEvents();
        stopArchiveEvents();
        stopPublicBoard();
        setRoute("login");
        setSlug(null);
        setProjectId(null);
        setBoard(null);
        setBoardAccess(null);
        lastHandledBoardRoute = null;
        renderAuth(authOverlayOptions(destination));
        return;
    }
    const authMethodReturn = new URL(window.location.href).searchParams.get("auth_method");
    if (authMethodReturn && getUser()) {
        const cleanURL = new URL(window.location.href);
        cleanURL.searchParams.delete("auth_method");
        window.history.replaceState({}, "", cleanURL.pathname + cleanURL.search + cleanURL.hash);
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("scrumboy:auth-method-return", { detail: authMethodReturn })), 0);
    }
    if (r.name === "boardBySlug" && getUser() && !isBoardTodoSortUrlParam(r.sort)) {
        const applied = boardTodoSortUrlParam(getBoardTodoSortPreference());
        if (applied) {
            const url = new URL(window.location.href);
            url.searchParams.set("sort", applied);
            history.replaceState({}, "", url.pathname + url.search + url.hash);
            r = parseRoute();
        }
    }
    console.log("Router: parsed route:", r);
    setRoute(r.name);
    setSearch(r.search || "");
    setSlug(r.slug || null);
    setOpenTodoSegment(r.openTodoSegment || null);
    if (r.name !== "boardBySlug") {
        stopBoardEvents();
        stopPublicBoard();
    }
    if (r.name !== "archiveBySlug") {
        stopArchiveEvents();
    }
    if (r.name !== "boardBySlug" && r.name !== "archiveBySlug") {
        setProjectId(null);
        setBoard(null);
        setBoardAccess(null);
        lastHandledBoardRoute = null;
    }
    // Reset password page: no auth required (token is auth)
    if (r.name === "reset-password") {
        if (getLocalAuthEnabled()) {
            renderResetPassword(r.token);
        }
        else {
            renderAuth({ next: appHomePath(), bootstrap: false, oidcEnabled: getOidcEnabled(), mobileOidcEnabled: getMobileOidcEnabled(), localAuthEnabled: false, selfServicePasswordResetEnabled: false });
        }
        return;
    }
    // Show auth UI when not logged in (full mode): projects list and dashboard only.
    // Board URLs (/slug) must render for anonymous visitors so shareable temp boards and public reads work; access is enforced by GET /api/board/{slug} (404 when not allowed).
    if (getUser() == null && getAuthStatusChecked() && getAuthStatusAvailable()) {
        if (r.name === "projects" || r.name === "dashboard") {
            console.log("Router: showing auth UI (not logged in)");
            renderAuth({ next: window.location.pathname + window.location.search, bootstrap: getBootstrapAvailable(), oidcEnabled: getOidcEnabled(), mobileOidcEnabled: getMobileOidcEnabled(), localAuthEnabled: getLocalAuthEnabled(), selfServicePasswordResetEnabled: getSelfServicePasswordResetEnabled() });
            return;
        }
    }
    if (r.name === "projects") {
        console.log("Router: rendering projects");
        await renderProjects();
        return;
    }
    if (r.name === "dashboard") {
        console.log("Router: rendering dashboard");
        await renderDashboard();
        return;
    }
    if (r.name === "archiveBySlug") {
        lastHandledBoardRoute = null;
        try {
            await renderArchive(r.slug || null, r.openTodoSegment || null);
        }
        catch (err) {
            const status = err && err.status;
            if (status === 401) {
                renderAuth(authOverlayOptions(window.location.pathname + window.location.search, { bootstrap: false }));
                return;
            }
            if (status === 404) {
                // Missing or inaccessible archive destination: same home redirect as unmatched paths (no toast).
                redirectMissingClientPathToHome({ next: window.location.pathname + window.location.search });
                return;
            }
            console.error("Router: error rendering archive:", err);
            throw err;
        }
        return;
    }
    if (r.name === "boardBySlug") {
        // Default: no sprint filter. URL stays e.g. /scrumboy without ?sprintId=scheduled.
        console.log("Router: rendering board, slug:", r.slug, "tags:", r.tags, "search:", r.search, "sprintId:", r.sprintId, "assignee:", r.assignee);
        // history.state.boardData is a same-session handoff from projects hover-prefetch.
        // Browsers keep that state across F5, so on a cold document load it can be a stale
        // limitPerLane payload that bypasses preference-aware loadBoardBySlug — ignore it.
        const coldStart = isDocumentColdStart;
        let prefetchedBoard = history.state?.boardData;
        if (coldStart && prefetchedBoard) {
            prefetchedBoard = undefined;
            history.replaceState({}, "", window.location.pathname + window.location.search + window.location.hash);
        }
        // In-board navigation on an already resolved public board (filters, story
        // deep links, back/forward) stays public without re-trying the member route.
        if (r.slug && isPublicBoardSessionFor(r.slug)) {
            lastHandledBoardRoute = null;
            await applyPublicBoardRoute({ slug: r.slug, openTodoSegment: r.openTodoSegment || null });
            return;
        }
        const isLightweight = shouldDoLightweightBoardUpdate(r);
        if (!isLightweight) {
            // Fresh resolution: no access mode is carried over from a previous board.
            stopPublicBoard();
            setBoardAccess(null);
        }
        try {
            if (isLightweight) {
                await renderBoard(r.slug || null, r.tags ?? [], r.search || "", r.sprintId ?? null, r.assignee ?? null, r.sort ?? null, r.priority ?? null, r.openTodoId || null, r.openTodoSegment || null, { skipLoad: true });
            }
            else {
                await renderBoard(r.slug || null, r.tags ?? [], r.search || "", r.sprintId ?? null, r.assignee ?? null, r.sort ?? null, r.priority ?? null, r.openTodoId || null, r.openTodoSegment || null, {
                    skipLoad: false,
                    prefetchedBoard: prefetchedBoard?.project && prefetchedBoard?.columns ? prefetchedBoard : undefined,
                });
            }
            lastHandledBoardRoute = {
                slug: r.slug || "",
                tags: [...(r.tags ?? [])],
                search: normalize(r.search),
                sprintId: r.sprintId ?? null,
                assignee: r.assignee ?? null,
                sort: r.sort ?? null,
                priority: r.priority ?? null,
                openTodoSegment: r.openTodoSegment || null,
            };
            console.log("Router: board rendered successfully");
            if (!isLightweight && window.matchMedia("(min-width: 621px)").matches) {
                window.scrollTo(0, 0);
            }
        }
        catch (err) {
            const status = err && err.status;
            // Public fallback: only after the member/temporary route denied access
            // (401 signed out, 404 nonmember or missing) and only in Full Mode, where
            // public projects exist. Network, server, and other errors never fall back.
            if ((status === 401 || status === 404) && r.slug && getAuthStatusAvailable()) {
                // The member read failed, so its board events and pending reloads are
                // stopped before any public content (or the existing fallback) renders.
                stopBoardEvents();
                const outcome = await resolvePublicBoard({ slug: r.slug, openTodoSegment: r.openTodoSegment || null });
                if (outcome !== "not-public") {
                    lastHandledBoardRoute = null;
                    return;
                }
            }
            if (status === 401) {
                // Only show auth UI for 401s (entry points). Resource endpoints should generally return 404 when unauthenticated.
                renderAuth(authOverlayOptions(window.location.pathname + window.location.search, { bootstrap: false }));
                return;
            }
            if (status === 404) {
                // Missing or inaccessible board (incl. existence-hiding): same home redirect as unmatched paths (no toast).
                redirectMissingClientPathToHome({ next: window.location.pathname + window.location.search });
                return;
            }
            console.error("Router: error rendering board:", err);
            throw err;
        }
        return;
    }
    console.log("Router: rendering not found");
    renderNotFound();
}
async function router() {
    if (isRouting) {
        rerouteRequested = true;
        return;
    }
    isRouting = true;
    try {
        do {
            rerouteRequested = false;
            await routeOnce();
        } while (rerouteRequested);
    }
    finally {
        isRouting = false;
    }
}
const nativeOIDCErrors = new Set(['state_invalid', 'provider', 'token', 'email', 'auth_time', 'link_required']);
/** Re-enter the ordinary auth-status/router/realtime path after native handoff. */
async function handleNativeOIDCResult(detail) {
    const result = detail && typeof detail === 'object' ? detail : {};
    let returnTo = null;
    if (typeof result.returnTo === 'string' && result.returnTo.startsWith('/') && !result.returnTo.startsWith('//') && !result.returnTo.includes('\\')) {
        try {
            const parsed = new URL(result.returnTo, 'https://mobile-return.invalid');
            if (parsed.origin === 'https://mobile-return.invalid')
                returnTo = parsed;
        }
        catch {
            returnTo = null;
        }
    }
    const target = new URL(window.location.href);
    if (returnTo) {
        target.pathname = returnTo.pathname;
        target.search = returnTo.search;
        target.hash = returnTo.hash;
    }
    if (!returnTo) {
        const error = typeof result.error === 'string' && nativeOIDCErrors.has(result.error) ? result.error : 'generic';
        target.searchParams.set('oidc_error', error);
    }
    history.replaceState({}, '', target.pathname + target.search + target.hash);
    setAuthStatusChecked(false);
    await router();
}
window.addEventListener('scrumboy:native-oidc-result', (event) => {
    void handleNativeOIDCResult(event.detail).catch((error) => {
        console.error('Router error:', error);
    });
});
window.addEventListener("popstate", () => {
    router().catch((err) => {
        console.error("Router error:", err);
    });
});
export { handleNativeOIDCResult, navigate, parseRoute, router };
