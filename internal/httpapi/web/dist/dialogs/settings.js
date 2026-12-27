import { canCreateBoards } from "../user-capabilities.js";
import { settingsDialog, closeSettingsBtn } from '../dom/elements.js';
import { apiFetch, apiFetchForm } from '../api.js';
import { fetchProjectMembers } from '../members-cache.js';
import { attachDialogClose, bindDialogLocale, escapeHTML, showToast, getAppVersion, showConfirmDialog, confirmDelete, isAnonymousBoard, renderUserAvatar, processImageFile, renderAvatarContent } from '../utils.js';
import { bindCodePointLimitsIn, reportCodePointLimitsIn } from '../unicode-limits.js';
import { getStoredTheme, handleThemeChange, THEME_SYSTEM, THEME_DARK, THEME_LIGHT } from '../theme.js';
import { getStoredWallpaperState, setWallpaperOff, setWallpaperColor, uploadWallpaperImage } from '../wallpaper.js';
import { CARDS_PER_LANE_ALLOWED, CARDS_PER_LANE_PREFERENCE_KEY, getDefaultCardsPerLane, setDefaultCardsPerLane, invalidateBoard, usePreferenceLimitOnNextBoardRequest, } from '../orchestration/board-refresh.js';
import { clearBoardPrefetchCache } from '../views/board-prefetch-cache.js';
import { processWallpaperFileForUpload } from '../utils.js';
import { getSlug, getRoute, getTagsFromUrl, getSearch, getSprintIdFromUrl, getAssigneeFromUrl, getSortFromUrl, getPriorityFromUrl, getBoard, getProjectId, getProjects, getSettingsProjectId, getSettingsActiveTab, getTagColors, getUser, getAuthStatusAvailable, getAuthStatusChecked, getOidcEnabled, getLocalAuthEnabled, getPushConfigured, getEmailNotifyAvailable, getPushStatus, getBackupImportBtn, getBackupData, getBackupPreview, getTrelloImportBtn, getTrelloImportData, getTrelloImportPreview, getTrelloImportResult, getBoardMembers, getBoardAccess, getPublicProjectsEnabled, getInlineImagesEnabled } from '../state/selectors.js';
import { bindSharingTab, renderSharingTabShell } from './settings-sharing.js';
import { bindInstanceTab, canShowInstanceTab, renderInstanceTabShell } from './settings-instance.js';
import { bindGitHubSettingsTab } from './settings-github.js';
import { bindAutomationTab, renderAutomationTabShell } from './settings-automations.js';
import { isPublicBoardAccess } from '../state/board-access.js';
import { onSettingsContextChange, setSettingsProjectId, setSettingsActiveTab, setBackupImportBtn, setBackupData, setBackupPreview, setTrelloImportBtn, setTrelloImportData, setTrelloImportPreview, setTrelloImportResult, setUser, setBoardMembers, } from '../state/mutations.js';
import { renderRealBurndownChart, destroyBurndownChart, mountBurndownChart } from '../charts/burndown.js';
import { emit } from '../events.js';
import { normalizeSprints } from '../sprints.js';
import { KEY_ACTION_LIST, chordFromKeyboardEvent, formatChordForDisplay, getResolvedChordForAction, isTypingInTextField, isInteractiveElementFocused, reloadKeybindingsFromStorage, saveKeybindingOverride, setKeybindingsCaptureListening, } from '../core/keybindings.js';
import { requestDesktopNotificationPermission, getDesktopNotificationStatusDescription, getDesktopNotificationStatusKind, } from '../core/assignmentNotify.js';
import { isPushSubscribed, subscribeToPush, unsubscribeFromPush } from '../core/push.js';
import { getAppRuntime } from '../platform/runtime.js';
import { NATIVE_BACKUP_MAX_BYTES } from '../platform/native-limits.js';
import { getVoiceFlowEnabledPreference, setVoiceFlowEnabledPreference } from '../core/voiceflow-preferences.js';
import { getEnhancedSpeechWaitPreset, setEnhancedSpeechWaitPreset, } from '../core/enhanced-speech-wait-preferences.js';
import { VOICE_SPEECH_RATE_PRESETS, getVoiceSpeechRate, setVoiceSpeechRate, sliderPositionForVoiceSpeechRate, voiceSpeechRateDisplayLabel, voiceSpeechRateFromSliderPosition, } from '../core/voice-speech-rate-preferences.js';
import { getWrapLanesPreference, setWrapLanesPreference, syncOpenBoardWrapLanesClass, } from '../core/wrap-lanes-preferences.js';
import { getBoardFilterLayoutPreference, setBoardFilterLayoutPreference, } from '../core/board-filter-layout-preferences.js';
import { getEmailNotifyViewState, setEmailNotifyPref } from '../core/email-notify-preferences.js';
import { bindWorkflowTabInteractions, clearWorkflowDraftState, invalidateWorkflowLaneCountsCache, isWorkflowDraftDirty, loadWorkflowTabContent, resetWorkflowDraftToBaseline, } from './settings-workflow.js';
import { bindPriorityTabInteractions, clearPriorityDraftState, invalidatePriorityTierCountsCache, isPriorityDraftDirty, loadPriorityTabContent, resetPriorityDraftToBaseline, syncPriorityLocaleState, } from './settings-priorities.js';
import { bindCustomFieldsTabInteractions, renderCustomFieldsTabShell } from './settings-custom-fields.js';
import { bindTagTabInteractions, invalidateTagsCache as invalidateTagSettingsCache, loadTagSettingsContent, } from './settings-tags.js';
import { bindSprintsTabInteractions, refreshSprintDateLabels, renderSprintsTabContent } from './settings-sprints.js';
import { bindCalendarTabInteractions, loadCalendarTabContent, } from './settings-calendar.js';
import { recordLocalMutation } from '../realtime/guard.js';
import { apiErrorMessageOrRaw, getLocale, hydrateI18n, I18N_LOCALE_CHANGED, t } from '../i18n/index.js';
import { bindApiTokensInteractions, invalidateApiTokensCache, renderApiTokensSectionHTML } from './settings-api-tokens.js';
import { bindServiceAccountsInteractions, invalidateServiceAccountsLifecycle, renderServiceAccountsSectionHTML } from './settings-service-accounts.js';
import { bindSettingsTabsFit, fitSettingsTabsNav } from './settings-tabs-fit.js';
import { bindPublicLocaleSelect, renderPublicLocaleSelectHTML, syncPublicLocaleSelect } from '../i18n/locale-select.js';
import { appHomePath } from '../app-home.js';
export { invalidateTagsCache } from './settings-tags.js';
/** Active keybinding capture listener (settings customization); removed when starting a new capture or on abort. */
let keybindingCaptureKeydown = null;
function resetKeybindingCaptureUI() {
    if (keybindingCaptureKeydown) {
        window.removeEventListener("keydown", keybindingCaptureKeydown, true);
        keybindingCaptureKeydown = null;
    }
    setKeybindingsCaptureListening(false);
    document.querySelectorAll("[data-keybinding-capture]").forEach((b) => {
        const id = b.getAttribute("data-keybinding-action");
        if (id)
            b.textContent = formatChordForDisplay(getResolvedChordForAction(id));
        b.classList.remove("keybinding-capture--listening", "keybinding-capture--error");
    });
}
/** Avoid stacking `close` listeners if this module is re-evaluated (e.g. hot reload). */
let settingsKeybindingCloseListenerInstalled = false;
function installSettingsDialogCloseForKeybindingCaptureOnce() {
    if (settingsKeybindingCloseListenerInstalled)
        return;
    settingsKeybindingCloseListenerInstalled = true;
    settingsDialog.addEventListener("close", () => {
        resetKeybindingCaptureUI();
        // Tear down SA token/plaintext dialogs and invalidate in-flight completions
        // so Settings close / logout cannot leave secrets or stale rerenders behind.
        settingsAbortController?.abort();
        invalidateServiceAccountsLifecycle();
    });
}
installSettingsDialogCloseForKeybindingCaptureOnce();
// AbortController for per-render listener cleanup
let settingsAbortController = null;
let settingsProfileRefetchController = null;
let settingsProfileRefetchVersion = 0;
let settingsLocaleListenerBound = false;
// Only one sprint row in edit mode at a time
let burndownSprintIndex = 0;
// Cache for settings modal API calls
let cachedRealBurndownData = null;
let cachedRealBurndownURL = null;
let cachedSprintsForCharts = null;
let cachedSprintsForChartsSlug = null;
/** Update all user-avatar elements outside the settings dialog (e.g. topbar) after avatar change. */
function refreshAvatarsOutsideSettings() {
    const user = getUser();
    const content = renderAvatarContent(user);
    document.querySelectorAll('.user-avatar').forEach((el) => {
        if (el.closest('#settingsDialog'))
            return;
        el.innerHTML = content;
    });
}
function invalidateSettingsProfileRefetch() {
    settingsProfileRefetchVersion++;
    settingsProfileRefetchController?.abort();
    settingsProfileRefetchController = null;
}
// Helper function to invalidate chart cache (call when todos are modified)
function invalidateChartCache() {
    cachedRealBurndownData = null;
    cachedRealBurndownURL = null;
}
/**
 * Single source of truth for all settings tab switches (click + keyboard).
 * Handles workflow dirty checks, cache invalidation, re-render, and dialog height fix.
 */
async function switchSettingsTab(tabName) {
    if (tabName === getSettingsActiveTab())
        return;
    if (getSettingsActiveTab() === "workflow" && isWorkflowDraftDirty()) {
        const discard = await showConfirmDialog("You have unsaved changes. Discard them?", "Unsaved changes", "Discard");
        if (!discard)
            return;
        resetWorkflowDraftToBaseline();
    }
    if (tabName === "workflow") {
        invalidateWorkflowLaneCountsCache();
        clearWorkflowDraftState();
    }
    if (getSettingsActiveTab() === "priorities" && isPriorityDraftDirty()) {
        const discard = await showConfirmDialog(t('settings.priorities.unsavedConfirm.message'), t('settings.priorities.unsavedConfirm.title'), t('settings.priorities.unsavedConfirm.confirm'));
        if (!discard)
            return;
        resetPriorityDraftToBaseline();
    }
    if (tabName === "priorities") {
        invalidatePriorityTierCountsCache();
        clearPriorityDraftState();
    }
    setSettingsActiveTab(tabName);
    await renderSettingsModal();
    const dialog = document.getElementById("settingsDialog");
    if (dialog && dialog.open) {
        const currentHeight = dialog.style.height;
        dialog.style.height = "auto";
        void dialog.offsetHeight;
        dialog.style.height = currentHeight || "";
    }
}
// Invalidate sprints cache when sprints are created/activated/closed (so Charts tab shows fresh list)
/** Auto-select sprint for Charts: active > last closed > first planned. */
function computeDefaultBurndownSprintIndex(sprints) {
    if (sprints.length === 0)
        return 0;
    const activeIdx = sprints.findIndex((s) => s.state === 'ACTIVE');
    if (activeIdx >= 0)
        return activeIdx;
    const closed = sprints
        .map((s, i) => ({ s, i }))
        .filter((x) => x.s.state === 'CLOSED');
    if (closed.length > 0) {
        const lastClosed = closed.reduce((a, b) => a.s.plannedEndAt >= b.s.plannedEndAt ? a : b);
        return lastClosed.i;
    }
    const plannedIdx = sprints.findIndex((s) => s.state === 'PLANNED');
    if (plannedIdx >= 0)
        return plannedIdx;
    return 0;
}
function invalidateSprintsForChartsCache() {
    cachedSprintsForCharts = null;
    cachedSprintsForChartsSlug = null;
    cachedRealBurndownData = null;
    cachedRealBurndownURL = null;
}
// Helper function for tag color
function getTagColor(tagName) {
    return getTagColors()[tagName] || null;
}
function getWallpaperSummaryMessageKey(mode) {
    switch (mode) {
        case "off":
            return "settings.customization.wallpaper.summary.off";
        case "color":
            return "settings.customization.wallpaper.summary.color";
        case "builtin":
            return "settings.customization.wallpaper.summary.builtin";
        default:
            return "settings.customization.wallpaper.summary.image";
    }
}
function getDesktopNotificationStatusMessageKey(kind) {
    switch (kind) {
        case "unsupported":
            return "settings.customization.notifications.status.unsupported";
        case "granted":
            return "settings.customization.notifications.status.granted";
        case "denied":
            return "settings.customization.notifications.status.denied";
        default:
            return "settings.customization.notifications.status.default";
    }
}
function getDesktopNotificationButtonMessageKey(kind) {
    return kind === "granted"
        ? "settings.customization.notifications.actions.enabled"
        : "settings.customization.notifications.actions.enable";
}
function getKeybindingActionLabel(meta) {
    return t(meta.labelKey, meta.labelValues);
}
function getKeybindingActionMeta(actionId) {
    return KEY_ACTION_LIST.find((meta) => meta.id === actionId);
}
function getKeybindingCapturePrompt(actionId) {
    const meta = getKeybindingActionMeta(actionId);
    return t("settings.customization.keybindings.capturePrompt", {
        action: meta ? getKeybindingActionLabel(meta) : actionId,
    });
}
function syncSettingsDialogVersionText() {
    const versionEl = document.getElementById("settingsDialogVersion");
    if (!versionEl)
        return;
    const versionText = getAppVersion();
    versionEl.textContent = versionText ? ` v${versionText}` : "";
}
function syncWallpaperLocaleState() {
    const wallpaperState = getStoredWallpaperState();
    const summaryEl = document.getElementById("wallpaperSummary");
    if (summaryEl) {
        summaryEl.setAttribute("data-i18n-text", getWallpaperSummaryMessageKey(wallpaperState.mode));
    }
    const uploadBtn = document.getElementById("wallpaperUploadBtn");
    if (uploadBtn) {
        uploadBtn.setAttribute("data-i18n-text", wallpaperState.mode === "image"
            ? "settings.customization.wallpaper.actions.replace"
            : "settings.customization.wallpaper.actions.upload");
    }
}
function syncDesktopNotificationLocaleState() {
    const statusKind = getDesktopNotificationStatusKind();
    const statusEl = document.getElementById("desktopNotifyStatus");
    if (statusEl) {
        statusEl.setAttribute("data-i18n-text", getDesktopNotificationStatusMessageKey(statusKind));
    }
    const buttonEl = document.getElementById("desktopNotifyEnableBtn");
    if (buttonEl) {
        buttonEl.setAttribute("data-i18n-text", getDesktopNotificationButtonMessageKey(statusKind));
    }
}
function syncKeybindingLabelTexts() {
    document.querySelectorAll(".keybinding-row__label").forEach((labelEl) => {
        const actionId = labelEl.getAttribute("data-keybinding-action-id");
        if (!actionId)
            return;
        const meta = getKeybindingActionMeta(actionId);
        if (!meta)
            return;
        labelEl.textContent = getKeybindingActionLabel(meta);
    });
}
function syncKeybindingCapturePrompt() {
    const captureBtn = document.querySelector(".keybinding-capture--listening[data-keybinding-action]");
    if (!captureBtn)
        return;
    const actionId = captureBtn.getAttribute("data-keybinding-action");
    if (!actionId)
        return;
    captureBtn.textContent = getKeybindingCapturePrompt(actionId);
}
function bindBurndownNav(signal) {
    const opts = signal ? { signal } : undefined;
    const prevBtn = document.getElementById("burndown-prev");
    if (prevBtn) {
        prevBtn.addEventListener("click", async () => {
            if (burndownSprintIndex > 0) {
                burndownSprintIndex--;
                await renderSettingsModal();
            }
        }, opts);
    }
    const nextBtn = document.getElementById("burndown-next");
    if (nextBtn) {
        nextBtn.addEventListener("click", async () => {
            const sprints = cachedSprintsForCharts ?? [];
            if (burndownSprintIndex < sprints.length - 1) {
                burndownSprintIndex++;
                await renderSettingsModal();
            }
        }, opts);
    }
}
function relocalizeChartsFromCache() {
    const contentEl = document.querySelector("#settingsDialog .dialog__content");
    if (!contentEl)
        return;
    const chartBlock = contentEl.querySelector(".chart-block");
    if (!chartBlock)
        return;
    const slug = getSlug();
    const sprints = cachedSprintsForCharts ?? [];
    if (sprints.length > 0 && burndownSprintIndex >= sprints.length) {
        burndownSprintIndex = Math.max(0, sprints.length - 1);
    }
    const currentSprint = sprints.length > 0 ? sprints[burndownSprintIndex] : null;
    const canPrev = sprints.length > 0 && burndownSprintIndex > 0;
    const canNext = sprints.length > 0 && burndownSprintIndex < sprints.length - 1;
    const dataIsSprintScoped = !!slug && !!currentSprint;
    const realBurndownData = cachedRealBurndownData ?? [];
    chartBlock.innerHTML = currentSprint
        ? renderRealBurndownChart(realBurndownData, currentSprint, { canPrev, canNext }, dataIsSprintScoped)
        : renderRealBurndownChart(realBurndownData, undefined, undefined, dataIsSprintScoped);
    // Re-bind nav buttons (innerHTML replacement dropped the previous listeners) and
    // re-mount the chart from cached data only - never refetch on locale change.
    bindBurndownNav(settingsAbortController?.signal);
    const mount = chartBlock.querySelector("#burndown-uplot-mount");
    if (mount) {
        destroyBurndownChart();
        mountBurndownChart(mount, realBurndownData, currentSprint ?? null, dataIsSprintScoped);
    }
}
function applySettingsLocaleToOpenDialog() {
    const headerEl = settingsDialog.querySelector(".dialog__header");
    if (headerEl) {
        hydrateI18n(headerEl);
    }
    const tabsNavEl = settingsDialog.querySelector(".settings-tabs-nav");
    if (tabsNavEl) {
        hydrateI18n(tabsNavEl);
        fitSettingsTabsNav(tabsNavEl);
    }
    syncSettingsDialogVersionText();
    const activeTab = getSettingsActiveTab();
    if (activeTab === "customization") {
        const customizationEl = document.getElementById("settingsCustomizationContent");
        if (!customizationEl)
            return;
        syncPublicLocaleSelect(document.getElementById("settingsLocaleSelect"));
        syncWallpaperLocaleState();
        syncDesktopNotificationLocaleState();
        hydrateI18n(customizationEl);
        syncKeybindingLabelTexts();
        syncKeybindingCapturePrompt();
        syncPushLocaleState();
        return;
    }
    if (activeTab === "charts") {
        relocalizeChartsFromCache();
        return;
    }
    const tabContentEl = document.getElementById("settingsTabContent");
    if (!tabContentEl)
        return;
    if (activeTab === "workflow") {
        hydrateI18n(tabContentEl);
        syncWorkflowLocaleState(tabContentEl);
        return;
    }
    if (activeTab === "priorities") {
        hydrateI18n(tabContentEl);
        syncPriorityLocaleState(tabContentEl);
        return;
    }
    if (activeTab === "tag-colors") {
        hydrateI18n(tabContentEl);
        syncTagColorsLocaleState(tabContentEl);
        return;
    }
    if (activeTab === "sprints") {
        hydrateI18n(tabContentEl);
        refreshSprintDateLabels(tabContentEl);
        return;
    }
    if (activeTab === "calendar" || activeTab === "instance") {
        hydrateI18n(tabContentEl);
        return;
    }
    if (activeTab === "profile") {
        // Localize static chrome in place; raw identity values (name, email, ID,
        // system role) carry no data-i18n attribute and stay as rendered.
        hydrateI18n(tabContentEl);
        syncProfileLocaleState();
        return;
    }
    if (activeTab === "users") {
        // Hydrate existing table/action chrome in place. Rows (names, emails, role
        // values) carry no data-i18n attribute, so raw data is preserved and no
        // /api/admin/users refetch happens.
        hydrateI18n(tabContentEl);
        return;
    }
    if (activeTab === "backup") {
        // Localize static chrome, then rebuild preview/warnings/result blocks from
        // stored state only - never call export/import/preview APIs on locale
        // change. Import mode, file selection, and the typed REPLACE confirmation
        // live in inputs that hydration does not touch.
        hydrateI18n(tabContentEl);
        const backupPreview = getBackupPreview();
        renderBackupPreview(backupPreview);
        renderBackupWarnings(backupPreview?.warnings ?? null);
        const trelloPreview = getTrelloImportPreview();
        renderTrelloPreview(trelloPreview);
        renderTrelloWarnings(trelloPreview);
        renderTrelloImportResult(getTrelloImportResult());
        return;
    }
}
function ensureSettingsLocaleListener() {
    if (settingsLocaleListenerBound)
        return;
    settingsLocaleListenerBound = true;
    const settingsGlobal = globalThis;
    if (settingsGlobal.__scrumboySettingsLocaleListener) {
        document.removeEventListener(I18N_LOCALE_CHANGED, settingsGlobal.__scrumboySettingsLocaleListener);
    }
    const listener = () => {
        if (!settingsDialog?.open) {
            return;
        }
        applySettingsLocaleToOpenDialog();
    };
    settingsGlobal.__scrumboySettingsLocaleListener = listener;
    document.addEventListener(I18N_LOCALE_CHANGED, listener);
}
/**
 * Make a Settings-owned dynamic dialog locale-safe: localizes its static
 * `data-i18n-*` chrome now and re-applies it on every locale change while the
 * dialog is open, without rebuilding the dialog or resetting typed fields.
 * Returns an idempotent cleanup that manual close handlers can call; native
 * dialog `cancel` and `close` also release the listener automatically.
 */
/**
 * Re-localize the Web Push hint without probing push capability or changing the
 * toggle/subscription state. Only the unsupported-browser hint is locale-driven;
 * all other hint states stay empty, matching the binding logic.
 */
function syncPushLocaleState() {
    const hint = document.getElementById("pushNotifyHint");
    if (!hint)
        return;
    const pushReady = getAuthStatusAvailable() && getPushConfigured();
    const unsupported = !getAppRuntime().supportsWebPush() || !("serviceWorker" in navigator) || !("PushManager" in window);
    if (pushReady && unsupported) {
        hint.textContent = t("settings.customization.push.unsupported");
    }
}
/**
 * Re-localize Workflow-only dynamic aria-labels that are derived from raw lane
 * keys and therefore cannot be updated by `hydrateI18n()` alone.
 */
function syncWorkflowLocaleState(root) {
    root.querySelectorAll('[data-workflow-name]').forEach((inputEl) => {
        const key = inputEl.getAttribute('data-workflow-name');
        if (!key)
            return;
        inputEl.setAttribute('aria-label', t('settings.workflow.laneLabelAria', { key }));
    });
    root.querySelectorAll('[data-workflow-color]').forEach((inputEl) => {
        const key = inputEl.getAttribute('data-workflow-color');
        if (!key)
            return;
        inputEl.setAttribute('aria-label', t('settings.workflow.laneColorAria', { key }));
    });
}
/**
 * Re-localize the Tag Colors load-error wrapper while preserving the raw
 * backend error detail captured in a data attribute.
 */
function syncTagColorsLocaleState(root) {
    root.querySelectorAll('[data-tag-colors-load-error-message]').forEach((errorEl) => {
        const message = errorEl.getAttribute('data-tag-colors-load-error-message') ?? '';
        errorEl.textContent = t('settings.tagColors.error.loadFailed', { message });
    });
}
/**
 * Re-localize stateful Profile labels that `renderUserAvatar` emits as plain
 * attributes (no `data-i18n-*`). Leaves raw identity values (name, email, ID,
 * system role) untouched and never refetches `/api/me`.
 */
function syncProfileLocaleState() {
    const avatarBtn = document.getElementById("profileAvatarBtn");
    if (avatarBtn) {
        avatarBtn.setAttribute("aria-label", t("settings.profile.changeAvatar"));
    }
}
function resolveDeletableProject() {
    const board = getBoard();
    const project = board?.project;
    const id = project?.id;
    if (typeof id !== "number" || id <= 0)
        return null;
    const stateId = getProjectId();
    if (stateId != null && stateId !== id)
        return null;
    if (isAnonymousBoard(board))
        return null;
    const currentUser = getUser();
    if (!currentUser)
        return null;
    const myMember = getBoardMembers().find((m) => m.userId === currentUser.id);
    if (myMember?.role !== "maintainer")
        return null;
    const name = typeof project.name === "string" ? project.name : "";
    return { id, name };
}
async function handleDeleteCurrentProject(btn) {
    const rawId = btn.getAttribute("data-project-id");
    const projectId = rawId ? Number(rawId) : NaN;
    if (!Number.isInteger(projectId) || projectId <= 0)
        return;
    if (!await confirmDelete(t("projects.delete.confirmMessage")))
        return;
    try {
        recordLocalMutation();
        await apiFetch(`/api/projects/${projectId}`, { method: "DELETE" });
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "board.project.deleteFailed" }));
        return;
    }
    try {
        settingsDialog?.close();
        const { navigate } = await import("../router.js");
        navigate(appHomePath());
    }
    catch (err) {
        console.warn("post-delete navigation failed", err);
    }
}
// Render backup tab HTML
export function renderBackupTabHTML() {
    const isAnonymousMode = !getAuthStatusAvailable();
    const replaceDisabled = isAnonymousMode ? 'disabled' : '';
    const replaceHidden = isAnonymousMode ? 'style="display: none;"' : '';
    const deletable = resolveDeletableProject();
    const deleteHTML = deletable
        ? `<div class="settings-backup-delete">
        <div class="settings-backup-delete__danger" data-i18n-text="settings.backup.delete.dangerZone">Danger zone</div>
        <div class="settings-section__title" data-i18n-text="settings.backup.delete.title">Delete project</div>
        <div class="settings-section__description muted" data-i18n-text="settings.backup.delete.description">Permanently delete this project and all its todos.</div>
        <button class="btn btn--danger" type="button" id="settingsDeleteProjectBtn" data-project-id="${deletable.id}" data-project-name="${escapeHTML(deletable.name)}" data-i18n-text="settings.backup.delete.action">Delete project</button>
      </div>`
        : "";
    return `
    <div class="settings-backup-section">
      <div class="settings-backup-export">
        <div class="settings-section__title" data-i18n-text="settings.backup.export.title">Export Data</div>
        ${isAnonymousMode ? "" : '<div class="settings-section__description muted" data-i18n-text="settings.backup.export.description">Download all your projects, todos, and tags as a JSON file.</div>'}
        <button class="btn" type="button" id="backupExportBtn" data-i18n-text="settings.backup.export.action">Export Backup</button>
      </div>
      ${canCreateBoards(getUser()) ? `<div class="settings-backup-import">
        <div class="settings-section__title" data-i18n-text="settings.backup.import.title">Import Data</div>
        <div class="settings-section__description muted" data-i18n-text="settings.backup.import.description">Restore from a backup file or merge data from another instance.</div>
        <input type="file" accept=".json,.sbz,application/json,application/zip" id="backupFileInput" style="margin-bottom: 16px;">
        <div style="margin-bottom: 16px;">
          <label style="display: block; margin-bottom: 8px;">
            <input type="radio" name="importMode" value="merge" checked>
            <span data-i18n-text="settings.backup.import.mode.merge">Merge & update (recommended)</span>
          </label>
          <label style="display: block; margin-bottom: 8px;" ${replaceHidden}>
            <input type="radio" name="importMode" value="replace" ${replaceDisabled}>
            <span data-i18n-text="settings.backup.import.mode.replace">Replace all data</span>
          </label>
          <label style="display: block; margin-bottom: 8px;">
            <input type="radio" name="importMode" value="copy">
            <span data-i18n-text="settings.backup.import.mode.copy">Create a copy</span>
          </label>
        </div>
        <div id="backupPreview" class="settings-backup-preview" style="display: none; margin-bottom: 16px; padding: 12px; background: var(--panel); border-radius: 4px;"></div>
        <div id="backupConfirmation" style="display: none; margin-bottom: 16px;">
          <input type="text" id="backupConfirmationInput" placeholder="Type REPLACE to confirm" data-i18n-placeholder="settings.backup.import.confirmPlaceholder" class="settings-backup-confirmation" style="width: 100%; padding: 8px;">
        </div>
        <div id="backupWarnings" class="settings-backup-warnings" style="display: none; margin-bottom: 16px; padding: 12px; background: var(--panel); border-radius: 4px; color: var(--muted);"></div>
        <button class="btn" type="button" id="backupImportBtn" disabled data-i18n-text="settings.backup.import.action">Import</button>
      </div>
      <div class="settings-backup-import" style="margin-top: 24px;">
        <div class="settings-section__title" data-i18n-text="settings.backup.trello.title">Import Trello Board</div>
        <div class="settings-section__description muted" data-i18n-text="settings.backup.trello.description">Upload a native Trello single-board JSON export, preview the conversion, then import it as a new Scrumboy board.</div>
        <input type="file" accept=".json,application/json" id="trelloImportFileInput" style="margin-bottom: 12px;">
        <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px;">
          <button class="btn btn--ghost" type="button" id="trelloImportPreviewBtn" data-i18n-text="settings.backup.trello.previewAction">Preview Trello Import</button>
          <button class="btn" type="button" id="trelloImportBtn" disabled data-i18n-text="settings.backup.trello.importAction">Import Trello Board</button>
        </div>
        <div id="trelloImportPreview" class="settings-backup-preview" style="display: none; margin-bottom: 16px; padding: 12px; background: var(--panel); border-radius: 4px;"></div>
        <div id="trelloImportWarnings" class="settings-backup-warnings" style="display: none; margin-bottom: 16px; padding: 12px; background: var(--panel); border-radius: 4px; color: var(--muted);"></div>
        <div id="trelloImportResult" class="settings-backup-preview" style="display: none; padding: 12px; background: var(--panel); border-radius: 4px;"></div>
      </div>
      ` : ""}
      ${deleteHTML}
    </div>
  `;
}
function renderVoiceFlowCustomizationHTML() {
    const enabled = getVoiceFlowEnabledPreference();
    const speechRate = getVoiceSpeechRate();
    const speechRatePosition = sliderPositionForVoiceSpeechRate(speechRate);
    const speechRateLabel = voiceSpeechRateDisplayLabel(speechRate);
    const enhancedSpeechWaitPreset = getEnhancedSpeechWaitPreset();
    const enhancedSpeechWaitHTML = getAppRuntime().kind === 'capacitor' ? `
      <div id="enhancedSpeechWaitControls" ${enabled ? '' : 'hidden'} style="margin:12px 0 0 24px;">
        <div class="settings-section__title" data-i18n-text="settings.customization.voiceFlow.speechWait.title">Wait after I stop speaking</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.voiceFlow.speechWait.helper">How long Scrumboy should wait before it decides you are done. Applies to AI VoiceFlow on this device.</div>
        <div style="display:grid;gap:8px;margin-top:10px;">
          <label class="row" style="align-items:center;gap:8px;cursor:pointer;">
            <input type="radio" name="enhancedSpeechWaitPreset" value="fast" ${enhancedSpeechWaitPreset === 'fast' ? 'checked' : ''} />
            <span data-i18n-text="settings.customization.voiceFlow.speechWait.fast">Fast — 2 seconds</span>
          </label>
          <label class="row" style="align-items:center;gap:8px;cursor:pointer;">
            <input type="radio" name="enhancedSpeechWaitPreset" value="normal" ${enhancedSpeechWaitPreset === 'normal' ? 'checked' : ''} />
            <span data-i18n-text="settings.customization.voiceFlow.speechWait.normal">Normal — 4 seconds</span>
          </label>
          <label class="row" style="align-items:center;gap:8px;cursor:pointer;">
            <input type="radio" name="enhancedSpeechWaitPreset" value="patient" ${enhancedSpeechWaitPreset === 'patient' ? 'checked' : ''} />
            <span data-i18n-text="settings.customization.voiceFlow.speechWait.patient">Patient — 7 seconds</span>
          </label>
        </div>
      </div>
  ` : '';
    return `
    <div class="settings-section">
      <div class="settings-section__title" data-i18n-text="settings.customization.voiceFlow.title">VoiceFlow</div>
      <label class="row" style="align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
        <input type="checkbox" id="voiceFlowEnabledToggle" ${enabled ? "checked" : ""} />
        <span data-i18n-text="settings.customization.voiceFlow.toggleLabel">Use voice commands to move, create and delete todos.</span>
      </label>
      <div id="voiceSpeechSpeedControls" class="voice-speech-speed" ${enabled ? '' : 'hidden'}>
        <div class="voice-speech-speed__heading">
          <label for="voiceSpeechSpeedSlider" class="settings-section__title" data-i18n-text="settings.customization.voiceFlow.speechSpeed.title">Speech speed</label>
          <output id="voiceSpeechSpeedValue" for="voiceSpeechSpeedSlider">${speechRateLabel}</output>
        </div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.voiceFlow.speechSpeed.helper">How fast Scrumboy speaks during VoiceFlow.</div>
        <input
          id="voiceSpeechSpeedSlider"
          class="voice-speech-speed__slider"
          type="range"
          min="0"
          max="4"
          step="1"
          value="${speechRatePosition}"
          aria-valuetext="${speechRateLabel}"
        />
        <div class="voice-speech-speed__ticks" aria-hidden="true">
          ${VOICE_SPEECH_RATE_PRESETS.map(rate => `<span>${voiceSpeechRateDisplayLabel(rate)}</span>`).join('')}
        </div>
      </div>
      ${enhancedSpeechWaitHTML}
    </div>
  `;
}
/**
 * Render the backup preview block from a stored preview payload. Pure with
 * respect to network: rebuilds localized chrome only, leaving raw backend
 * warning strings untouched. Used on first preview and on locale change.
 */
function renderBackupPreview(preview) {
    const previewEl = document.getElementById("backupPreview");
    if (!previewEl)
        return;
    if (!preview) {
        previewEl.innerHTML = "";
        previewEl.style.display = "none";
        return;
    }
    let previewHTML = `<strong>${escapeHTML(t("settings.backup.preview.heading"))}</strong><br>`;
    previewHTML += `${escapeHTML(t("settings.backup.preview.projects", { count: preview.projects }))}<br>`;
    previewHTML += `${escapeHTML(t("settings.backup.preview.todos", { count: preview.todos }))}<br>`;
    previewHTML += `${escapeHTML(t("settings.backup.preview.tags", { count: preview.tags }))}<br>`;
    if (preview.links !== undefined && preview.links > 0) {
        previewHTML += `${escapeHTML(t("settings.backup.preview.links", { count: preview.links }))}<br>`;
    }
    if (preview.assets !== undefined && preview.assets > 0) {
        previewHTML += `${escapeHTML(t("settings.backup.preview.assets", { count: preview.assets }))}<br>`;
        const mb = ((preview.assetBytes ?? 0) / (1024 * 1024)).toFixed(1);
        previewHTML += `${escapeHTML(t("settings.backup.preview.assetBytes", { size: `${mb} MB` }))}<br>`;
    }
    if (preview.willDelete !== undefined) {
        previewHTML += `${escapeHTML(t("settings.backup.preview.willDelete", { count: preview.willDelete }))}<br>`;
    }
    if (preview.willUpdate !== undefined) {
        previewHTML += `${escapeHTML(t("settings.backup.preview.willUpdate", { count: preview.willUpdate }))}<br>`;
    }
    if (preview.willCreate !== undefined) {
        previewHTML += `${escapeHTML(t("settings.backup.preview.willCreate", { count: preview.willCreate }))}<br>`;
    }
    previewEl.innerHTML = previewHTML;
    previewEl.style.display = "block";
}
/**
 * Render the backup warnings block from raw backend warning strings. Localizes
 * only the heading; warning content stays exactly as returned by the API.
 */
function renderBackupWarnings(warnings) {
    const warningsEl = document.getElementById("backupWarnings");
    if (!warningsEl)
        return;
    if (!warnings || warnings.length === 0) {
        warningsEl.innerHTML = "";
        warningsEl.style.display = "none";
        return;
    }
    warningsEl.innerHTML = `<strong>${escapeHTML(t("settings.backup.warnings.heading"))}</strong><br>${warnings.map((w) => escapeHTML(w)).join("<br>")}`;
    warningsEl.style.display = "block";
}
// isZipBlob reports whether an export response is a .sbz archive (backups with images).
async function isZipBlob(blob) {
    if (blob.type.includes("zip")) {
        return true;
    }
    try {
        const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
        return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
    }
    catch {
        return false;
    }
}
// Backup handlers
async function handleBackupExport() {
    try {
        const isNative = getAppRuntime().kind === "capacitor";
        const query = new URLSearchParams();
        if (!getAuthStatusAvailable()) {
            const slug = getSlug();
            if (!slug) {
                showToast(t("errors.VALIDATION_ERROR.project_slug_required"));
                return;
            }
            query.set("projectSlug", slug);
        }
        // Native clients declare a byte ceiling; the server refuses archives and oversize JSON
        // before sending a body the base64 bridge would have to buffer.
        if (isNative) {
            query.set("clientMaxBytes", String(NATIVE_BACKUP_MAX_BYTES));
        }
        const params = query.toString();
        const exportPath = params ? `/api/backup/export?${params}` : "/api/backup/export";
        const response = await getAppRuntime().transport().request(exportPath, {
            headers: {
                "X-Scrumboy": "1"
            }
        });
        if (!response.ok) {
            if (isNative && response.status === 409) {
                showToast(t("settings.backup.native.archiveUnsupported"));
                return;
            }
            if (isNative && response.status === 413) {
                showToast(t("settings.backup.native.tooLarge"));
                return;
            }
            const err = await response.json();
            showToast(apiErrorMessageOrRaw({ data: err }, { fallbackKey: "settings.backup.toast.exportFailed" }));
            return;
        }
        const blob = await response.blob();
        const isArchive = await isZipBlob(blob);
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        // Format: scrumboy-backup-2026-01-24-03-45-PM.json
        const now = new Date();
        const dateStr = now.toISOString().split('T')[0];
        const hours = now.getHours();
        const minutes = now.getMinutes().toString().padStart(2, '0');
        const ampm = hours >= 12 ? 'PM' : 'AM';
        const hours12 = (hours % 12 || 12).toString().padStart(2, '0');
        a.download = `scrumboy-backup-${dateStr}-${hours12}-${minutes}-${ampm}.${isArchive ? "sbz" : "json"}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        showToast(t("settings.backup.toast.exported"));
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.backup.toast.exportFailed" }));
    }
}
async function handleBackupFileSelect(e) {
    const target = e.target;
    const file = target.files?.[0];
    if (!file) {
        return;
    }
    const resetSelection = () => {
        target.value = "";
        setBackupData(null);
        setBackupPreview(null);
        renderBackupPreview(null);
        renderBackupWarnings(null);
        updateBackupUI();
    };
    const isNative = getAppRuntime().kind === "capacitor";
    // Native: decide from name and size only. Reading the file would buffer it through the base64
    // bridge, which is exactly what large archives must never do.
    if (isNative) {
        if (file.name.toLowerCase().endsWith(".sbz")) {
            showToast(t("settings.backup.native.archiveUnsupported"));
            resetSelection();
            return;
        }
        if (file.size > NATIVE_BACKUP_MAX_BYTES) {
            showToast(t("settings.backup.native.tooLarge"));
            resetSelection();
            return;
        }
    }
    try {
        if (!isNative && (file.name.toLowerCase().endsWith(".sbz") || (await isZipBlob(file)))) {
            if (!getInlineImagesEnabled()) {
                showToast(t("settings.backup.toast.archiveUnsupported"));
                resetSelection();
                return;
            }
            const importMode = document.querySelector('input[name="importMode"]:checked')?.value || "merge";
            const form = new FormData();
            form.append("importMode", importMode);
            form.append("archive", file, file.name || "backup.sbz");
            const preview = await apiFetchForm("/api/backup/preview", form);
            setBackupData({ archiveFile: file });
            setBackupPreview(preview);
            renderBackupPreview(preview);
            renderBackupWarnings(preview.warnings ?? null);
            updateBackupUI();
            return;
        }
        const text = await file.text();
        const data = JSON.parse(text);
        // Validate structure
        if (!data.version || !data.projects || !Array.isArray(data.projects)) {
            showToast(t("settings.backup.toast.invalidFormat"));
            return;
        }
        // Store the data for import
        setBackupData(data);
        // Get selected import mode
        const importMode = document.querySelector('input[name="importMode"]:checked')?.value || "merge";
        // Call preview endpoint
        const preview = await apiFetch("/api/backup/preview", {
            method: "POST",
            body: JSON.stringify({
                data: data,
                importMode: importMode
            })
        });
        setBackupPreview(preview);
        renderBackupPreview(preview);
        renderBackupWarnings(preview.warnings);
        updateBackupUI();
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.backup.toast.readFailed" }));
        setBackupData(null);
        setBackupPreview(null);
        renderBackupPreview(null);
        renderBackupWarnings(null);
        updateBackupUI();
    }
}
function updateBackupUI() {
    // Use stored reference if available, otherwise find by ID
    const importBtn = (getBackupImportBtn() || document.getElementById("backupImportBtn"));
    const confirmationDiv = document.getElementById("backupConfirmation");
    const confirmationInput = document.getElementById("backupConfirmationInput");
    const importMode = document.querySelector('input[name="importMode"]:checked')?.value || "merge";
    if (!getBackupData()) {
        if (importBtn) {
            importBtn.disabled = true;
        }
        if (confirmationDiv) {
            confirmationDiv.style.display = "none";
        }
        return;
    }
    // Show confirmation input for replace mode
    if (importMode === "replace") {
        if (confirmationDiv) {
            confirmationDiv.style.display = "block";
        }
        const isValid = confirmationInput && confirmationInput.value.trim() === "REPLACE";
        if (importBtn) {
            importBtn.disabled = !isValid;
            // Force update the disabled state
            if (isValid) {
                importBtn.removeAttribute("disabled");
            }
            else {
                importBtn.setAttribute("disabled", "disabled");
            }
        }
    }
    else {
        if (confirmationDiv) {
            confirmationDiv.style.display = "none";
        }
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.removeAttribute("disabled");
        }
    }
}
async function handleBackupImport() {
    console.log("handleBackupImport: Function called");
    if (!getBackupData()) {
        console.log("handleBackupImport: No backup data");
        showToast(t("settings.backup.toast.noFile"));
        return;
    }
    // Use stored reference if available, otherwise find by ID
    const importBtn = (getBackupImportBtn() || document.getElementById("backupImportBtn"));
    console.log("handleBackupImport: Button found", {
        hasButton: !!importBtn,
        isDisabled: importBtn?.disabled,
        buttonText: importBtn?.textContent
    });
    if (importBtn && importBtn.disabled) {
        console.log("handleBackupImport: Button is disabled, returning");
        showToast(t("settings.backup.toast.completeConfirmation"));
        return;
    }
    const importMode = document.querySelector('input[name="importMode"]:checked')?.value || "merge";
    const confirmationInput = document.getElementById("backupConfirmationInput");
    console.log("handleBackupImport: Mode and confirmation", {
        importMode,
        confirmationValue: confirmationInput?.value,
        confirmationTrimmed: confirmationInput?.value?.trim()
    });
    // Validate confirmation for replace mode
    if (importMode === "replace") {
        if (!confirmationInput || confirmationInput.value.trim() !== "REPLACE") {
            console.log("handleBackupImport: Invalid confirmation");
            showToast(t("settings.backup.toast.typeReplace"));
            return;
        }
    }
    try {
        console.log("handleBackupImport: Starting", { importMode, hasData: !!getBackupData() });
        const body = {
            data: getBackupData(),
            importMode: importMode
        };
        if (importMode === "replace") {
            body.confirmation = confirmationInput.value.trim();
        }
        // In anonymous mode, import into current board (if viewing one)
        const currentSlug = getSlug();
        if (currentSlug) {
            body.targetSlug = currentSlug;
        }
        console.log("handleBackupImport: Request body prepared", {
            importMode: body.importMode,
            targetSlug: body.targetSlug,
            hasData: !!body.data,
            hasConfirmation: !!body.confirmation,
            projectsCount: body.data?.projects?.length
        });
        // Show loading state
        if (importBtn) {
            importBtn.disabled = true;
            importBtn.setAttribute("disabled", "disabled");
            const originalText = importBtn.textContent;
            importBtn.textContent = t("settings.backup.import.importing");
        }
        console.log("handleBackupImport: Calling API...");
        const selection = getBackupData();
        let result;
        if (selection?.archiveFile) {
            // Archives are uploaded again for import (the preview kept no server state).
            if (importBtn)
                importBtn.textContent = t("settings.backup.import.uploading");
            const form = new FormData();
            form.append("importMode", importMode);
            if (importMode === "replace") {
                form.append("confirmation", confirmationInput.value.trim());
            }
            form.append("archive", selection.archiveFile, selection.archiveFile.name || "backup.sbz");
            result = await apiFetchForm("/api/backup/import", form);
        }
        else {
            result = await apiFetch("/api/backup/import", {
                method: "POST",
                body: JSON.stringify(body)
            });
        }
        console.log("handleBackupImport: API call completed", result);
        // Show results
        const summaryParts = [];
        if (result.imported !== undefined)
            summaryParts.push(t("settings.backup.import.summary.imported", { count: result.imported }));
        if (result.updated !== undefined)
            summaryParts.push(t("settings.backup.import.summary.updated", { count: result.updated }));
        if (result.created !== undefined)
            summaryParts.push(t("settings.backup.import.summary.created", { count: result.created }));
        showToast(t("settings.backup.toast.importComplete", { summary: summaryParts.join(", ") }));
        // Show warnings if any
        if (result.warnings && result.warnings.length > 0) {
            renderBackupWarnings(result.warnings);
        }
        // Reload the page to show updated data
        setTimeout(() => {
            window.location.reload();
        }, 1500);
    }
    catch (err) {
        console.error("handleBackupImport: ERROR CAUGHT", err);
        console.error("handleBackupImport: Error details", {
            message: err.message,
            status: err.status,
            data: err.data,
            stack: err.stack
        });
        const errorMsg = apiErrorMessageOrRaw(err, { fallbackKey: "settings.backup.toast.importFailed" });
        console.error("handleBackupImport: Showing toast with message:", errorMsg);
        showToast(errorMsg);
        // Re-enable button on error - use stored reference if available
        const importBtn = (getBackupImportBtn() || document.getElementById("backupImportBtn"));
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.removeAttribute("disabled");
            importBtn.textContent = t("settings.backup.import.action");
            console.log("handleBackupImport: Button restored");
        }
        else {
            console.error("handleBackupImport: Could not find button to restore");
        }
    }
}
export function updateTrelloImportUI() {
    const previewBtn = document.getElementById("trelloImportPreviewBtn");
    const importBtn = (getTrelloImportBtn() || document.getElementById("trelloImportBtn"));
    const hasData = !!getTrelloImportData();
    const preview = getTrelloImportPreview();
    const canImport = !!(hasData && preview && (!preview.hardErrors || preview.hardErrors.length === 0));
    if (previewBtn) {
        previewBtn.disabled = !hasData;
    }
    if (importBtn) {
        importBtn.disabled = !canImport;
        if (canImport) {
            importBtn.removeAttribute("disabled");
        }
        else {
            importBtn.setAttribute("disabled", "disabled");
        }
    }
}
export function renderTrelloPreview(preview) {
    const previewEl = document.getElementById("trelloImportPreview");
    if (!previewEl) {
        return;
    }
    if (!preview) {
        previewEl.innerHTML = "";
        previewEl.style.display = "none";
        return;
    }
    const doneColumnLabel = preview.detectedDoneColumn || t("settings.backup.trello.preview.doneNotDetected");
    previewEl.innerHTML = `
    <strong>${escapeHTML(preview.boardName || t("settings.backup.trello.preview.unnamedBoard"))}</strong><br>
    ${escapeHTML(t("settings.backup.trello.preview.openLists", { count: preview.openLists }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.closedLists", { count: preview.closedLists }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.cards", { count: preview.cards }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.archivedCards", { count: preview.archivedCards }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.labels", { count: preview.labels }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.membersReferenced", { count: preview.membersReferenced }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.checklists", { count: preview.checklists }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.checklistItems", { count: preview.checklistItems }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.commentActions", { count: preview.commentCardActions }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.attachments", { count: preview.attachments }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.customFieldItems", { count: preview.customFieldItems }))}<br>
    ${escapeHTML(t("settings.backup.trello.preview.doneColumn", { column: doneColumnLabel }))}${preview.detectedDoneReason ? ` (${escapeHTML(preview.detectedDoneReason)})` : ""}
  `;
    previewEl.style.display = "block";
}
export function renderTrelloWarnings(preview) {
    const warningsEl = document.getElementById("trelloImportWarnings");
    if (!warningsEl) {
        return;
    }
    const hardErrors = preview?.hardErrors ?? [];
    const warnings = preview?.warnings ?? [];
    if (hardErrors.length === 0 && warnings.length === 0) {
        warningsEl.innerHTML = "";
        warningsEl.style.display = "none";
        return;
    }
    let html = "";
    if (hardErrors.length > 0) {
        html += `<strong>${escapeHTML(t("settings.backup.trello.warnings.hardErrors"))}</strong><br>${hardErrors.map((item) => escapeHTML(item)).join("<br>")}`;
    }
    if (warnings.length > 0) {
        if (html)
            html += `<br><br>`;
        html += `<strong>${escapeHTML(t("settings.backup.trello.warnings.warnings"))}</strong><br>${warnings.map((item) => escapeHTML(item)).join("<br>")}`;
    }
    warningsEl.innerHTML = html;
    warningsEl.style.display = "block";
}
export function renderTrelloImportResult(result) {
    const resultEl = document.getElementById("trelloImportResult");
    if (!resultEl) {
        return;
    }
    if (!result) {
        resultEl.innerHTML = "";
        resultEl.style.display = "none";
        return;
    }
    resultEl.innerHTML = `
    <strong>${escapeHTML(t("settings.backup.trello.result.complete"))}</strong><br>
    ${escapeHTML(t("settings.backup.trello.result.createdBoard"))} <a href="/${encodeURIComponent(result.project.slug)}">${escapeHTML(result.project.name)}</a><br>
    ${escapeHTML(t("settings.backup.trello.result.todos", { count: result.summary.todos }))}<br>
    ${escapeHTML(t("settings.backup.trello.result.labels", { count: result.summary.labels }))}
  `;
    resultEl.style.display = "block";
}
async function handleTrelloFileSelect(e) {
    const target = e.target;
    const file = target.files?.[0];
    if (!file) {
        setTrelloImportData(null);
        setTrelloImportPreview(null);
        setTrelloImportResult(null);
        renderTrelloPreview(null);
        renderTrelloWarnings(null);
        renderTrelloImportResult(null);
        updateTrelloImportUI();
        return;
    }
    try {
        const text = await file.text();
        setTrelloImportData(text);
        setTrelloImportPreview(null);
        setTrelloImportResult(null);
        renderTrelloPreview(null);
        renderTrelloWarnings(null);
        renderTrelloImportResult(null);
        updateTrelloImportUI();
    }
    catch (err) {
        showToast(err.message || t("settings.backup.trello.toast.readFailed"));
        setTrelloImportData(null);
        setTrelloImportPreview(null);
        setTrelloImportResult(null);
        renderTrelloPreview(null);
        renderTrelloWarnings(null);
        renderTrelloImportResult(null);
        updateTrelloImportUI();
    }
}
export async function handleTrelloPreview() {
    const raw = getTrelloImportData();
    if (!raw) {
        showToast(t("settings.backup.trello.toast.selectFirst"));
        return;
    }
    const previewBtn = document.getElementById("trelloImportPreviewBtn");
    try {
        if (previewBtn) {
            previewBtn.disabled = true;
            previewBtn.textContent = t("settings.backup.trello.previewing");
        }
        const preview = await apiFetch("/api/import/trello/preview", {
            method: "POST",
            body: raw,
        });
        setTrelloImportPreview(preview);
        setTrelloImportResult(null);
        renderTrelloPreview(preview);
        renderTrelloWarnings(preview);
        renderTrelloImportResult(null);
        updateTrelloImportUI();
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.backup.trello.toast.previewFailed" }));
        setTrelloImportPreview(null);
        renderTrelloPreview(null);
        renderTrelloWarnings(null);
        updateTrelloImportUI();
    }
    finally {
        if (previewBtn) {
            previewBtn.textContent = t("settings.backup.trello.previewAction");
        }
        updateTrelloImportUI();
    }
}
export async function handleTrelloImport() {
    const raw = getTrelloImportData();
    const preview = getTrelloImportPreview();
    if (!raw) {
        showToast(t("settings.backup.trello.toast.selectFirst"));
        return;
    }
    if (!preview) {
        showToast(t("settings.backup.trello.toast.previewFirst"));
        return;
    }
    if (preview.hardErrors && preview.hardErrors.length > 0) {
        showToast(t("settings.backup.trello.toast.resolveErrors"));
        return;
    }
    const importBtn = (getTrelloImportBtn() || document.getElementById("trelloImportBtn"));
    try {
        if (importBtn) {
            importBtn.disabled = true;
            importBtn.textContent = t("settings.backup.trello.importing");
        }
        const result = await apiFetch("/api/import/trello", {
            method: "POST",
            body: raw,
        });
        setTrelloImportResult(result);
        renderTrelloImportResult(result);
        renderTrelloWarnings(preview);
        showToast(t("settings.backup.trello.toast.imported", { name: result.project.name }));
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.backup.trello.toast.importFailed" }));
    }
    finally {
        if (importBtn) {
            importBtn.textContent = t("settings.backup.trello.importAction");
        }
        updateTrelloImportUI();
    }
}
async function setupBackupTab(signal) {
    const deleteBtn = document.getElementById("settingsDeleteProjectBtn");
    if (deleteBtn) {
        deleteBtn.addEventListener("click", () => { void handleDeleteCurrentProject(deleteBtn); }, signal ? { signal } : undefined);
    }
    // Export button
    const exportBtn = document.getElementById("backupExportBtn");
    if (exportBtn) {
        exportBtn.addEventListener("click", handleBackupExport, signal ? { signal } : undefined);
    }
    // File input
    const fileInput = document.getElementById("backupFileInput");
    if (fileInput) {
        fileInput.addEventListener("change", handleBackupFileSelect, signal ? { signal } : undefined);
    }
    // Import mode radio buttons
    document.querySelectorAll('input[name="importMode"]').forEach(radio => {
        radio.addEventListener("change", () => {
            // Clear confirmation input when switching modes
            const confirmationInput = document.getElementById("backupConfirmationInput");
            if (confirmationInput) {
                confirmationInput.value = "";
            }
            // Update UI when mode changes
            setTimeout(() => updateBackupUI(), 0);
        }, signal ? { signal } : undefined);
    });
    // Confirmation input
    const confirmationInput = document.getElementById("backupConfirmationInput");
    if (confirmationInput) {
        confirmationInput.addEventListener("input", () => {
            // Update UI immediately when typing
            updateBackupUI();
        }, signal ? { signal } : undefined);
        // Also trigger on paste
        confirmationInput.addEventListener("paste", () => {
            setTimeout(() => updateBackupUI(), 0);
        }, signal ? { signal } : undefined);
        // Trigger on keyup as well to catch all changes
        confirmationInput.addEventListener("keyup", () => {
            updateBackupUI();
        }, signal ? { signal } : undefined);
    }
    // Import button
    const importBtn = document.getElementById("backupImportBtn");
    if (importBtn) {
        importBtn.addEventListener("click", handleBackupImport, signal ? { signal } : undefined);
        setBackupImportBtn(importBtn);
    }
    const trelloFileInput = document.getElementById("trelloImportFileInput");
    if (trelloFileInput) {
        trelloFileInput.addEventListener("change", handleTrelloFileSelect, signal ? { signal } : undefined);
    }
    const trelloPreviewBtn = document.getElementById("trelloImportPreviewBtn");
    if (trelloPreviewBtn) {
        trelloPreviewBtn.addEventListener("click", handleTrelloPreview, signal ? { signal } : undefined);
    }
    const trelloImportBtn = document.getElementById("trelloImportBtn");
    if (trelloImportBtn) {
        trelloImportBtn.addEventListener("click", handleTrelloImport, signal ? { signal } : undefined);
        setTrelloImportBtn(trelloImportBtn);
    }
    // Call updateBackupUI to set initial state after a brief delay to ensure DOM is ready
    setTimeout(() => {
        updateBackupUI();
        renderTrelloPreview(getTrelloImportPreview() ?? null);
        renderTrelloWarnings(getTrelloImportPreview() ?? null);
        renderTrelloImportResult(getTrelloImportResult() ?? null);
        updateTrelloImportUI();
    }, 0);
}
export async function renderSettingsModal(options) {
    ensureSettingsLocaleListener();
    const contentEl = document.querySelector("#settingsDialog .dialog__content");
    if (!contentEl) {
        console.error("Settings dialog content element not found");
        return;
    }
    if (contentEl.querySelector("#settingsInstanceRoot")) {
        settingsAbortController?.abort();
    }
    const dialogWasOpen = !!settingsDialog?.open;
    // Full mode only: show Profile tab (auth status endpoint exists only in full mode).
    const showProfileTab = !!getAuthStatusAvailable();
    // Show Users tab only if user has admin or owner role
    const currentUser = getUser();
    const showUsersTab = showProfileTab && (currentUser?.systemRole === "owner" || currentUser?.systemRole === "admin");
    const canSeePushConfigurationDetails = currentUser?.systemRole === "owner" || currentUser?.systemRole === "admin";
    // In board view we have a slug and can use capability routes.
    // In projects listing view (full mode), show the user's cross-project personal library.
    // Tag mutation scope is explicit (mine/board) and must not be inferred from
    // settingsProjectId, which is also used for unrelated chart data.
    let tagsURL = null;
    let tagSettingsScope = null;
    let realBurndownURL = null;
    let hasProjectAccess = false;
    // A public read-only board grants no project settings surface: no board
    // tags, charts, project tabs, tag colors, or backup, and no member requests.
    const publicBoardView = isPublicBoardAccess(getBoardAccess());
    const instanceTabAllowed = () => getAuthStatusChecked() !== false &&
        canShowInstanceTab(getAuthStatusAvailable(), getUser()?.systemRole, getSlug(), isPublicBoardAccess(getBoardAccess()));
    if (publicBoardView) {
        setSettingsProjectId(null);
    }
    else if (getSlug()) {
        // Board view: show tags from this specific board
        tagsURL = `/api/board/${getSlug()}/tags`;
        tagSettingsScope = 'board';
        realBurndownURL = `/api/board/${getSlug()}/burndown`;
        setSettingsProjectId(null);
        hasProjectAccess = true;
    }
    else {
        // Projects listing view: show all tags from the personal library
        if (getUser()) {
            tagsURL = `/api/tags/mine`;
            tagSettingsScope = 'mine';
            hasProjectAccess = true;
        }
        // For charts, still need a project ID (use first available project)
        let projectId = getProjectId() || getSettingsProjectId();
        if (!projectId && Array.isArray(getProjects()) && getProjects().length > 0) {
            // Prefer a durable project if available; otherwise fall back to any project.
            const durable = getProjects().find((p) => !p.expiresAt);
            projectId = (durable || getProjects()[0]).id;
        }
        if (projectId) {
            setSettingsProjectId(projectId);
            realBurndownURL = `/api/projects/${projectId}/burndown`;
        }
    }
    // Show Sprints tab only when in board view and user is Maintainer+ for that project
    let boardMembers = getBoardMembers();
    // If in board view but members not yet loaded (e.g. race on open, or opened before fetch completed), fetch them
    const slug = publicBoardView ? null : getSlug();
    const projectId = getProjectId();
    if (slug && projectId && currentUser && boardMembers.length === 0 && getBoard() && !isAnonymousBoard(getBoard())) {
        try {
            boardMembers = await fetchProjectMembers(projectId);
            setBoardMembers(boardMembers);
        }
        catch {
            boardMembers = [];
        }
    }
    const myMember = currentUser ? boardMembers.find((m) => m.userId === currentUser.id) : null;
    const showSprintsTab = !!slug && hasProjectAccess && myMember?.role === "maintainer";
    const showWorkflowTab = !!slug && hasProjectAccess && myMember?.role === "maintainer";
    const showPrioritiesTab = !!slug && hasProjectAccess && myMember?.role === "maintainer";
    const showCustomFieldsTab = showPrioritiesTab;
    // Charts tab only applies in durable project board view (not Dashboard/Projects/Temporary Boards, not anonymous mode, not temporary boards)
    const board = getBoard();
    const isTemporaryBoard = !!(board?.project?.expiresAt);
    const showCalendarTab = !!slug && hasProjectAccess && !!currentUser && !!myMember && !isTemporaryBoard;
    const sprintsEnabled = board?.project?.sprintsEnabled !== false;
    const showChartsTab = !!slug &&
        hasProjectAccess &&
        getAuthStatusAvailable() &&
        !isTemporaryBoard;
    // Publication management: durable-project Maintainers only, and only when the
    // effective public-projects capability is on. The server re-authorizes every call.
    const showSharingTab = !!slug &&
        hasProjectAccess &&
        myMember?.role === "maintainer" &&
        !isTemporaryBoard &&
        getPublicProjectsEnabled();
    const showAutomationsTab = !!slug &&
        hasProjectAccess &&
        showProfileTab &&
        !!myMember &&
        (myMember.role === "viewer" || myMember.role === "contributor" || myMember.role === "maintainer") &&
        !isTemporaryBoard;
    // Initialize active tab (default to Profile or Customization if no projects)
    if (!getSettingsActiveTab()) {
        if (showProfileTab) {
            setSettingsActiveTab("profile");
        }
        else if (hasProjectAccess) {
            setSettingsActiveTab("tag-colors");
        }
        else {
            setSettingsActiveTab("customization");
        }
    }
    else if (!showProfileTab && getSettingsActiveTab() === "profile") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showChartsTab && getSettingsActiveTab() === "charts") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showWorkflowTab && getSettingsActiveTab() === "workflow") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showPrioritiesTab && getSettingsActiveTab() === "priorities") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showCustomFieldsTab && getSettingsActiveTab() === "customFields") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showCalendarTab && getSettingsActiveTab() === "calendar") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showSharingTab && getSettingsActiveTab() === "sharing") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (!showAutomationsTab && getSettingsActiveTab() === "automations") {
        setSettingsActiveTab(hasProjectAccess ? "tag-colors" : "customization");
    }
    else if (getSettingsActiveTab() === "voiceflow") {
        setSettingsActiveTab("customization");
    }
    if (publicBoardView && (getSettingsActiveTab() === "tag-colors" || getSettingsActiveTab() === "backup")) {
        setSettingsActiveTab(showProfileTab ? "profile" : "customization");
    }
    // Fetch full user profile (including avatar) when Profile tab is shown (skip when re-rendering after avatar change)
    const profileUser = getUser();
    if (showProfileTab && profileUser && !options?.skipProfileRefetch) {
        const profileRefetchVersion = ++settingsProfileRefetchVersion;
        settingsProfileRefetchController?.abort();
        settingsProfileRefetchController = new AbortController();
        try {
            const me = await apiFetch("/api/me", { signal: settingsProfileRefetchController.signal });
            if (me && profileRefetchVersion === settingsProfileRefetchVersion && getUser() === profileUser && getAuthStatusAvailable()) {
                setUser(me);
            }
        }
        catch {
            // Ignore - user may have logged out, or this refetch was invalidated by a newer render/avatar mutation.
        }
        finally {
            if (profileRefetchVersion === settingsProfileRefetchVersion) {
                settingsProfileRefetchController = null;
            }
        }
    }
    // Fetch tags and chart data only if we have project access
    let tagsHTML = "";
    let realBurndownData = [];
    if (hasProjectAccess && tagSettingsScope) {
        try {
            tagsHTML = await loadTagSettingsContent(tagsURL, tagSettingsScope);
            // Lazy-load chart data and sprints only when Charts tab is active
            const activeTab = getSettingsActiveTab();
            if (activeTab === "charts") {
                // Fetch sprints for burndown navigation
                const slug = getSlug();
                if (!slug || !sprintsEnabled) {
                    cachedSprintsForCharts = null;
                    cachedSprintsForChartsSlug = null;
                    burndownSprintIndex = 0;
                }
                if (slug && sprintsEnabled && (cachedSprintsForCharts === null || cachedSprintsForChartsSlug !== slug)) {
                    try {
                        const sprintsRes = await apiFetch(`/api/board/${slug}/sprints`);
                        const rawSprints = normalizeSprints(sprintsRes);
                        cachedSprintsForCharts = [...rawSprints].sort((a, b) => a.plannedStartAt - b.plannedStartAt);
                        cachedSprintsForChartsSlug = slug;
                        // Auto-select sprint: active > last closed > first planned
                        burndownSprintIndex = computeDefaultBurndownSprintIndex(cachedSprintsForCharts);
                    }
                    catch {
                        cachedSprintsForCharts = [];
                        cachedSprintsForChartsSlug = slug;
                        burndownSprintIndex = 0;
                    }
                }
                // When a sprint is selected in board view, use sprint-scoped burndown endpoint
                const sprints = slug && sprintsEnabled ? (cachedSprintsForCharts ?? []) : [];
                const burndownSprintIndexClamped = sprints.length > 0 ? Math.min(burndownSprintIndex, sprints.length - 1) : 0;
                const currentSprintForFetch = sprints.length > 0 ? sprints[burndownSprintIndexClamped] : null;
                const effectiveBurndownURL = slug && currentSprintForFetch
                    ? `/api/board/${slug}/sprints/${currentSprintForFetch.id}/burndown`
                    : realBurndownURL;
                const effectiveBurndownURLChanged = cachedRealBurndownURL !== effectiveBurndownURL;
                if (effectiveBurndownURLChanged || cachedRealBurndownData === null) {
                    if (effectiveBurndownURL) {
                        try {
                            realBurndownData = await apiFetch(effectiveBurndownURL);
                            cachedRealBurndownData = realBurndownData;
                            cachedRealBurndownURL = effectiveBurndownURL;
                        }
                        catch (err) {
                            console.error("Failed to fetch real burndown data:", err);
                            realBurndownData = [];
                            cachedRealBurndownData = [];
                        }
                    }
                    else {
                        realBurndownData = [];
                        cachedRealBurndownData = [];
                    }
                }
                else {
                    realBurndownData = cachedRealBurndownData;
                }
            }
            else {
                // Not viewing charts tab - use empty data or cached if available
                realBurndownData = cachedRealBurndownData || [];
            }
        }
        catch (err) {
            console.error("Failed to fetch tags:", err);
            const detail = err?.message ? String(err.message) : '';
            tagsHTML = `<div class='muted' data-tag-colors-load-error-message="${escapeHTML(detail)}">${escapeHTML(t('settings.tagColors.error.loadFailed', { message: detail }))}</div>`;
        }
    }
    else {
        // No project access - clear cache
        invalidateTagSettingsCache();
        cachedSprintsForCharts = null;
        cachedSprintsForChartsSlug = null;
        cachedRealBurndownData = null;
        cachedRealBurndownURL = null;
    }
    syncSettingsDialogVersionText();
    const showInstanceTab = instanceTabAllowed();
    if (!showInstanceTab && getSettingsActiveTab() === "instance") {
        setSettingsActiveTab(showProfileTab && getUser() ? "profile" : "customization");
    }
    const profileHTML = (() => {
        if (!showProfileTab || getSettingsActiveTab() !== "profile")
            return "";
        const u = getUser();
        const authenticationKey = u?.hasLocalPassword && u?.oidcLinked
            ? "settings.profile.authentication.dual"
            : u?.hasLocalPassword
                ? "settings.profile.authentication.local"
                : u?.oidcLinked
                    ? "settings.profile.authentication.sso"
                    : "settings.profile.authentication.none";
        const effectiveLocal = !!u?.hasLocalPassword && getLocalAuthEnabled();
        const interactiveOIDC = getAppRuntime().supportsInteractiveOIDC();
        const effectiveSSO = !!u?.oidcLinked && getOidcEnabled() && interactiveOIDC;
        const ownerWarning = u?.systemRole === "owner" && !effectiveLocal && !effectiveSSO
            ? `<div class="settings-section__description" role="alert" data-i18n-text="settings.profile.authentication.warning.noEffectiveOwner">This owner account has no effective sign-in method under the current authentication configuration. The current session may be temporary; host recovery may be required.</div>`
            : u?.systemRole === "owner" && !effectiveLocal && effectiveSSO && !getLocalAuthEnabled()
                ? `<div class="settings-section__description" role="alert" data-i18n-text="settings.profile.authentication.warning.localDisabledOwner">This owner relies on SSO while local authentication is disabled. If SSO becomes unavailable, recovery requires host access, recover-owner, and re-enabling local authentication.</div>`
                : u?.systemRole === "owner" && !effectiveLocal && effectiveSSO
                    ? `<div class="settings-section__description" role="alert" data-i18n-text="settings.profile.authentication.warning.providerOnly">This owner relies on the external SSO provider. Set a local recovery password to prepare for an outage.</div>`
                    : "";
        const connectSSOAction = u && getOidcEnabled() && interactiveOIDC && !u.oidcLinked
            ? u.hasLocalPassword
                ? `<button class="btn" id="connectSSOBtn" data-i18n-text="settings.profile.authentication.connectSSO">Connect SSO</button>`
                : `<div class="muted"><strong data-i18n-text="settings.profile.authentication.connectSSO">Connect SSO</strong>: <span data-i18n-text="settings.profile.authentication.connectRequiresLocal">Set or recover a Scrumboy password before connecting the current SSO provider.</span></div>`
            : "";
        const methodActions = u && interactiveOIDC ? `
	  <div style="margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px;">
	    ${u.oidcLinked && !u.hasLocalPassword ? `<button class="btn" id="setScrumboyPasswordBtn" data-i18n-text="settings.profile.authentication.setPassword">Set Scrumboy password</button>` : ""}
	    ${connectSSOAction}
	  </div>` : "";
        const twoFactorSection = u ? (u.twoFactorEnabled
            ? `
        <div class="settings-section" style="margin-top: 24px;">
          <div class="settings-section__title" data-i18n-text="settings.profile.twoFactor.title">Two-factor authentication</div>
          <div class="settings-section__description muted" data-i18n-text="settings.profile.twoFactor.enabledDescription">2FA is enabled. You can disable it or regenerate recovery codes.</div>
          <div style="margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px;">
            <button class="btn btn--ghost" id="disable2FABtn" data-i18n-text="settings.profile.twoFactor.disable">Disable 2FA</button>
            <button class="btn btn--ghost" id="regenerateRecoveryCodesBtn" data-i18n-text="settings.profile.twoFactor.regenerate">Regenerate recovery codes</button>
          </div>
        </div>
      `
            : `
        <div class="settings-section" style="margin-top: 24px;">
          <div class="settings-section__title" data-i18n-text="settings.profile.twoFactor.title">Two-factor authentication</div>
          <div class="settings-section__description muted" data-i18n-text="settings.profile.twoFactor.disabledDescription">Add an extra layer of security with an authenticator app.</div>
          <button class="btn" id="enable2FABtn" style="margin-top: 8px;" data-i18n-text="settings.profile.twoFactor.enable">Enable 2FA</button>
        </div>
      `) : "";
        const runtime = getAppRuntime();
        const mobileServerSection = runtime.kind === 'capacitor' ? `
      <div class="settings-section" style="margin-bottom: 24px;">
        <div class="settings-section__title">Server</div>
        <div class="settings-section__description muted">${escapeHTML(runtime.serverOrigin())}</div>
        <button class="btn btn--ghost" id="mobileChangeServerBtn" type="button" style="margin-top: 8px;">Change server</button>
      </div>` : "";
        return `
      ${mobileServerSection}
      <div class="settings-section" style="position: relative;">
        <div class="settings-section__title" data-i18n-text="settings.profile.title">Profile</div>
        <div class="settings-section__description muted" data-i18n-text="settings.profile.description">Signed-in user for this instance.</div>
        ${u ? `
          <div class="profile-avatar-wrap" style="margin-bottom: 16px;">
            <div style="display: flex; align-items: center; gap: 12px;">
              ${renderUserAvatar(u, { id: 'profileAvatarBtn', ariaLabel: 'Change avatar' })}
              ${u.image ? `<button class="btn btn--ghost" id="removeAvatarBtn" data-i18n-text="settings.profile.removeAvatar">Remove avatar</button>` : ""}
            </div>
            <div id="profileAvatarError" class="muted" style="display: none; margin-top: 8px;" role="alert"></div>
          </div>
          <div class="settings-kv">
            <div class="settings-kv__row"><div class="muted" data-i18n-text="settings.profile.fields.name">Name</div><div>${escapeHTML(u.name || "")}</div></div>
            <div class="settings-kv__row"><div class="muted" data-i18n-text="settings.profile.fields.email">Email</div><div>${escapeHTML(u.email || "")}</div></div>
            <div class="settings-kv__row"><div class="muted" data-i18n-text="settings.profile.fields.userId">User ID</div><div>${u.id != null ? escapeHTML(String(u.id)) : ""}</div></div>
            <div class="settings-kv__row"><div class="muted" data-i18n-text="settings.profile.fields.systemRole">System Role</div><div>${u.systemRole ? escapeHTML(u.systemRole.charAt(0).toUpperCase() + u.systemRole.slice(1)) : "User"}</div></div>
			<div class="settings-kv__row"><div class="muted" data-i18n-text="settings.profile.fields.authentication">Authentication</div><div data-i18n-text="${authenticationKey}">${escapeHTML(t(authenticationKey))}</div></div>
          </div>
		  ${ownerWarning}
		  ${!getLocalAuthEnabled() && u.hasLocalPassword ? `<div class="settings-section__description muted" data-i18n-text="settings.profile.authentication.localDisabled">A local password is stored, but local login is disabled by the operator.</div>` : ""}
		  ${methodActions}
          <div style="margin-top: 16px; display: flex; gap: 8px;">
            <button class="btn btn--danger" id="logoutBtn" data-i18n-text="settings.profile.logout">Log out</button>
            ${u.isBootstrap ? `<button class="btn" id="createUserBtn" data-i18n-text="settings.profile.createUser">Create User</button>` : ""}
          </div>
          ${twoFactorSection}
		  <div class="settings-section__description muted" style="margin-top: 12px;" data-i18n-text="settings.profile.twoFactor.responsibility">Scrumboy 2FA protects local-password sign-in and sensitive authentication-method changes. MFA for normal SSO sign-in is controlled by the configured identity provider.</div>
        ` : `
          <div class="muted" data-i18n-text="settings.profile.notSignedIn">Not signed in.</div>
        `}
      </div>
    `;
    })();
    reloadKeybindingsFromStorage();
    const keybindingRowsHTML = KEY_ACTION_LIST.map((meta) => {
        const chord = getResolvedChordForAction(meta.id);
        return `
      <div class="keybinding-row" data-keybinding-row="${meta.id}">
        <span class="keybinding-row__label" data-keybinding-action-id="${meta.id}">${escapeHTML(meta.label)}</span>
        <button type="button" class="btn btn--ghost keybinding-capture" data-keybinding-capture data-keybinding-action="${meta.id}">
          ${escapeHTML(formatChordForDisplay(chord))}
        </button>
      </div>`;
    }).join("");
    const hasUser = currentUser != null;
    const desktopNotifyStatusKind = getDesktopNotificationStatusKind();
    const desktopNotifyGranted = desktopNotifyStatusKind === "granted";
    const pushVapidServerReady = showProfileTab && getPushConfigured();
    const pushStatus = getPushStatus();
    const activeSettingsTab = getSettingsActiveTab();
    const showWallpaperSettings = getAuthStatusAvailable();
    const wallpaperState = showWallpaperSettings ? getStoredWallpaperState() : { v: 1, mode: "off" };
    const wallpaperPickerHex = showWallpaperSettings && wallpaperState.mode === "color" && wallpaperState.hex ? wallpaperState.hex : "#8b919a";
    const wallpaperSummaryText = wallpaperState.mode === "off"
        ? "Off: default appearance"
        : wallpaperState.mode === "color"
            ? "Solid color: active"
            : wallpaperState.mode === "builtin"
                ? "Default image: active"
                : "Custom image: active";
    const wallpaperImageModeSelected = wallpaperState.mode === "image" || wallpaperState.mode === "builtin";
    const wallpaperSectionHTML = showWallpaperSettings
        ? `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.customization.wallpaper.title">Wallpaper</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.wallpaper.description">Optional background behind the app. A scrim keeps text readable. Boards and cards stay solid; Settings can show the wallpaper when it is active.</div>
        <p class="muted" id="wallpaperSummary" style="margin:8px 0 0 0;font-size:13px;" data-i18n-text="${getWallpaperSummaryMessageKey(wallpaperState.mode)}">
          ${escapeHTML(wallpaperSummaryText)}
        </p>
        <div class="theme-selector theme-selector--inline" style="margin-top:10px;">
          <label class="theme-option theme-option--inline">
            <input type="radio" name="wallpaperMode" value="off" ${wallpaperState.mode === "off" ? "checked" : ""}>
            <span data-i18n-text="settings.customization.wallpaper.mode.off">Off</span>
          </label>
          <label class="theme-option theme-option--inline">
            <input type="radio" name="wallpaperMode" value="color" ${wallpaperState.mode === "color" ? "checked" : ""}>
            <span data-i18n-text="settings.customization.wallpaper.mode.color">Solid color</span>
          </label>
          <label class="theme-option theme-option--inline">
            <input type="radio" name="wallpaperMode" value="image" ${wallpaperImageModeSelected ? "checked" : ""} ${getUser() || wallpaperState.mode === "builtin" ? "" : "disabled"}>
            <span data-i18n-text="settings.customization.wallpaper.mode.image">Custom image</span>
          </label>
        </div>
        <div id="wallpaperColorRow" class="wallpaper-settings-color-row" style="margin-top:12px;${wallpaperState.mode === "color" ? "" : "display:none;"}">
          <label class="row" style="align-items:center;gap:10px;">
            <span class="muted" data-i18n-text="settings.customization.wallpaper.colorLabel">Color</span>
            <input type="color" id="wallpaperColorPicker" value="${escapeHTML(wallpaperPickerHex)}" ${wallpaperState.mode === "color" ? "" : "disabled"} />
          </label>
        </div>
        <div class="wallpaper-settings-wallpaper-actions" style="margin-top:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn" id="wallpaperUploadBtn" ${getUser() ? "" : "disabled"} style="${wallpaperImageModeSelected && getUser() ? "" : "display:none;"}" data-i18n-text="${wallpaperState.mode === "image" ? "settings.customization.wallpaper.actions.replace" : "settings.customization.wallpaper.actions.upload"}">${wallpaperState.mode === "image" ? "Replace image…" : "Upload image…"}</button>
          <button type="button" class="btn btn--ghost" id="wallpaperRemoveBtn" ${wallpaperState.mode === "off" ? "disabled" : ""} data-i18n-text="settings.customization.wallpaper.actions.remove">Remove wallpaper</button>
        </div>
        ${!getUser() ? `<p class="muted" style="margin-top:10px;font-size:13px;" data-i18n-text="settings.customization.wallpaper.signInHint">Sign in to use a custom image. Solid color and Off work without signing in.</p>` : ""}
      </div>
    `
        : "";
    const cardsPerLaneSectionHTML = hasUser ? `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.customization.cardsPerLane.title">Cards per lane</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.cardsPerLane.description">Number of cards shown by default in each lane before "Load more" is needed.</div>
        <label class="row" style="align-items:center;gap:10px;margin-top:10px;">
          <select id="cardsPerLaneSelect" style="width:80px;">
            ${CARDS_PER_LANE_ALLOWED.map((n) => `<option value="${n}"${getDefaultCardsPerLane() === n ? " selected" : ""}>${n}</option>`).join("")}
          </select>
        </label>
      </div>
    ` : "";
    const wrapLanesSectionHTML = `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.customization.wrapLanes.title">Wrap lanes into rows</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.wrapLanes.description">On wide screens, boards with more than five lanes split into two equal rows; a leftover odd lane sits alone on the next row.</div>
        <label class="row" style="align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
          <input type="checkbox" id="wrapLanesToggle" ${getWrapLanesPreference() ? "checked" : ""} />
          <span data-i18n-text="settings.customization.wrapLanes.toggleLabel">Wrap lanes into rows</span>
        </label>
      </div>
    `;
    const boardFilterLayout = getBoardFilterLayoutPreference();
    const boardFilterLayoutSectionHTML = `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.customization.boardFilterLayout.title">Board filter layout</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.boardFilterLayout.description">Choose compact search-based tag discovery or the permanent tag and sprint pills.</div>
        <div class="theme-selector theme-selector--inline" style="margin-top:10px;">
          <label class="theme-option theme-option--inline">
            <input type="radio" name="boardFilterLayout" value="omni" ${boardFilterLayout === "omni" ? "checked" : ""} />
            <span data-i18n-text="settings.customization.boardFilterLayout.omni">Omni / compact filtering</span>
          </label>
          <label class="theme-option theme-option--inline">
            <input type="radio" name="boardFilterLayout" value="legacy" ${boardFilterLayout === "legacy" ? "checked" : ""} />
            <span data-i18n-text="settings.customization.boardFilterLayout.legacy">Legacy pills</span>
          </label>
        </div>
      </div>
    `;
    let pushPwaDisabledNoticeKey = "";
    let pushPwaDisabledNoticeText = "";
    if (!pushVapidServerReady) {
        if (!showProfileTab) {
            pushPwaDisabledNoticeKey = "settings.customization.push.anonymousNotice";
            pushPwaDisabledNoticeText = "Web Push is not available in anonymous mode.";
        }
        else if (!pushStatus || pushStatus.state === "not_configured") {
            pushPwaDisabledNoticeKey = "settings.customization.push.vapidNotice";
            pushPwaDisabledNoticeText = "Web Push needs VAPID keys on the server (SCRUMBOY_VAPID_PUBLIC_KEY and SCRUMBOY_VAPID_PRIVATE_KEY; see docs).";
        }
        else if (!canSeePushConfigurationDetails) {
            pushPwaDisabledNoticeKey = "settings.customization.push.unavailableNotice";
            pushPwaDisabledNoticeText = "Web Push is currently unavailable.";
        }
        else {
            const adminNoticeByReason = {
                invalid_subscriber: {
                    key: "settings.customization.push.adminWarning.invalidSubscriber",
                    text: "Web Push is disabled because SCRUMBOY_VAPID_SUBSCRIBER is invalid.",
                },
                invalid_vapid_public_key: {
                    key: "settings.customization.push.adminWarning.invalidPublicKey",
                    text: "Web Push is disabled because SCRUMBOY_VAPID_PUBLIC_KEY is invalid.",
                },
                invalid_vapid_private_key: {
                    key: "settings.customization.push.adminWarning.invalidPrivateKey",
                    text: "Web Push is disabled because SCRUMBOY_VAPID_PRIVATE_KEY is invalid.",
                },
                initialization_failed: {
                    key: "settings.customization.push.adminWarning.initializationFailed",
                    text: "Web Push is disabled because initialization failed. Check the server logs.",
                },
            };
            const notice = (pushStatus.reason && adminNoticeByReason[pushStatus.reason]) || {
                key: "settings.customization.push.adminWarning.unknown",
                text: "Web Push is disabled because of a server configuration error. Check the server logs.",
            };
            pushPwaDisabledNoticeKey = notice.key;
            pushPwaDisabledNoticeText = notice.text;
        }
    }
    const languageSectionHTML = `
      <div class="settings-section">
        <label class="settings-section__title" for="settingsLocaleSelect" data-i18n-text="settings.language.title">Language</label>
        <div class="settings-section__description muted" data-i18n-text="settings.language.description">Choose the language used for Scrumboy on this browser.</div>
        ${renderPublicLocaleSelectHTML({ id: "settingsLocaleSelect", style: "margin-top: 10px; min-width: 180px;" })}
      </div>
    `;
    const emailNotifyAvailable = showProfileTab && getEmailNotifyAvailable();
    const emailNotifyState = showProfileTab ? getEmailNotifyViewState() : null;
    const emailNotifyPref = emailNotifyState?.value ?? null;
    const emailNotifyReady = emailNotifyState?.status === "ready";
    const emailNotifyInteractive = emailNotifyAvailable && emailNotifyReady;
    const emailCategoryRows = [
        { key: "assigned", labelKey: "settings.customization.emailNotify.category.assigned", label: "When a card is assigned to me" },
        { key: "createdByMe", labelKey: "settings.customization.emailNotify.category.createdByMe", label: "When a card I opened is updated or moved" },
        { key: "cardActivity", labelKey: "settings.customization.emailNotify.category.cardActivity", label: "Card created, moved, or deleted" },
        { key: "sprintActivity", labelKey: "settings.customization.emailNotify.category.sprintActivity", label: "Sprint activity" },
        { key: "projectActivity", labelKey: "settings.customization.emailNotify.category.projectActivity", label: "Project, workflow, or tag changes" },
        { key: "addedToProject", labelKey: "settings.customization.emailNotify.category.addedToProject", label: "When I'm added to a project" },
    ];
    const emailNotifySectionHTML = showProfileTab ? `
      <div class="settings-section settings-section--email-notify${!emailNotifyAvailable ? " settings-section--email-notify-disabled" : ""}">
        <div class="settings-section__title" data-i18n-text="settings.customization.emailNotify.title">Email notifications</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.emailNotify.description">Get emailed about activity on your boards. Off by default.</div>
        ${!emailNotifyAvailable ? `<p class="muted" style="margin:8px 0;font-size:13px;" data-i18n-text="settings.customization.emailNotify.unavailableNotice">Email notifications require SMTP to be configured on the server (see docs).</p>` : ""}
        ${emailNotifyAvailable && emailNotifyState?.status === "error" ? `<p class="muted" style="margin:8px 0;font-size:13px;" data-i18n-text="settings.customization.emailNotify.loadFailed">Could not load email notification settings. Reload the page to try again.</p>` : ""}
        <label class="row" style="align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
          <input type="checkbox" id="emailNotifyEnabledToggle" ${!emailNotifyInteractive ? "disabled" : ""} ${emailNotifyPref?.enabled ? "checked" : ""} />
          <span data-i18n-text="settings.customization.emailNotify.toggleLabel">Email notifications on</span>
        </label>
        <div class="email-notify-categories" style="margin-top:10px;display:flex;flex-direction:column;gap:6px;">
          ${emailCategoryRows.map((row) => `
          <label class="row" style="align-items:center;gap:8px;cursor:pointer;">
            <input type="checkbox" class="email-notify-category-toggle" data-category="${row.key}" ${(!emailNotifyInteractive || !emailNotifyPref?.enabled) ? "disabled" : ""} ${emailNotifyPref?.[row.key] ? "checked" : ""} />
            <span data-i18n-text="${row.labelKey}">${escapeHTML(row.label)}</span>
          </label>`).join("")}
        </div>
      </div>
    ` : "";
    const customizationHTML = activeSettingsTab === "customization" ? `
    <div id="settingsCustomizationContent">
      ${languageSectionHTML}
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.customization.theme.title">Theme</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.theme.description">Choose your preferred color scheme.</div>
        <div class="theme-selector theme-selector--inline">
          <label class="theme-option theme-option--inline">
            <input type="radio" name="theme" value="system" ${getStoredTheme() === THEME_SYSTEM ? "checked" : ""}>
            <span data-i18n-text="settings.customization.theme.option.system">System</span>
          </label>
          <label class="theme-option theme-option--inline">
            <input type="radio" name="theme" value="dark" ${getStoredTheme() === THEME_DARK ? "checked" : ""}>
            <span data-i18n-text="settings.customization.theme.option.dark">Dark</span>
          </label>
          <label class="theme-option theme-option--inline">
            <input type="radio" name="theme" value="light" ${getStoredTheme() === THEME_LIGHT ? "checked" : ""}>
            <span data-i18n-text="settings.customization.theme.option.light">Light</span>
          </label>
        </div>
      </div>
      ${wallpaperSectionHTML}
      ${cardsPerLaneSectionHTML}
      ${boardFilterLayoutSectionHTML}
      ${wrapLanesSectionHTML}
      ${getAuthStatusAvailable() ? renderVoiceFlowCustomizationHTML() : ""}
      ${hasUser ? `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.customization.notifications.title">Desktop notifications</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.notifications.description">OS-level alerts when someone assigns you a todo (works when this tab is in the background).</div>
        <p class="muted" id="desktopNotifyStatus" style="margin: 8px 0;" data-i18n-text="${getDesktopNotificationStatusMessageKey(desktopNotifyStatusKind)}">${escapeHTML(getDesktopNotificationStatusDescription())}</p>
        <button type="button" class="btn" id="desktopNotifyEnableBtn" ${desktopNotifyGranted ? "disabled" : ""} data-i18n-text="${getDesktopNotificationButtonMessageKey(desktopNotifyStatusKind)}">${desktopNotifyGranted ? "Notifications enabled" : "Enable notifications"}</button>
      </div>
      <div class="settings-section settings-section--push-pwa${!pushVapidServerReady ? " settings-section--push-pwa-disabled" : ""}">
        <div class="settings-section__title" data-i18n-text="settings.customization.push.title">Background notifications (PWA)</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.push.description">Alerts when someone assigns you a todo while this app is in the background or closed (best on an installed PWA). Requires VAPID keys on the server. When configured, sign-in triggers an automatic subscribe attempt (the browser may ask for permission). Use the toggle to turn Web Push off or back on for this browser only.</div>
        ${pushPwaDisabledNoticeKey ? `<p class="settings-push-vapid-notice" role="status" data-i18n-text="${pushPwaDisabledNoticeKey}">${escapeHTML(pushPwaDisabledNoticeText)}</p>` : ""}
        <label class="row" style="align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
          <input type="checkbox" id="pushNotifyToggle" ${!pushVapidServerReady ? "disabled" : ""} />
          <span data-i18n-text="settings.customization.push.toggleLabel">Web Push on this device</span>
        </label>
        <p class="muted" id="pushNotifyHint" style="margin:8px 0 0 0;font-size:13px;"></p>
      </div>
      ` : ""}
      ${emailNotifySectionHTML}
      <div class="settings-section settings-section--keybindings">
        <div class="settings-section__title" data-i18n-text="settings.customization.keybindings.title">Keybindings</div>
        <div class="settings-section__description muted" data-i18n-text="settings.customization.keybindings.description">Click a key to record a new shortcut. Press Esc to cancel while listening.</div>
        <div class="keybinding-list">
          ${keybindingRowsHTML}
        </div>
      </div>
    </div>
    ` : "";
    // Determine content for each tab
    const tagColorsContent = hasProjectAccess
        ? `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.tagColors.title">Tag Colors</div>
        <div class="settings-section__description muted" data-i18n-text="settings.tagColors.description">Assign custom colors to tags. Colors will appear in filter chips and todo cards.</div>
        <div class="settings-tags-list">
          ${tagsHTML}
        </div>
      </div>
    `
        : `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.tagColors.title">Tag Colors</div>
        <div class="settings-section__description muted" data-i18n-text="settings.tagColors.description">Assign custom colors to tags. Colors will appear in filter chips and todo cards.</div>
        <div class="muted" data-i18n-text="settings.tagColors.noProjects">No projects available. Create a project to manage tag colors.</div>
      </div>
    `;
    // Build charts content with sprint navigation
    const sprints = cachedSprintsForCharts ?? [];
    if (sprints.length > 0 && burndownSprintIndex >= sprints.length) {
        burndownSprintIndex = Math.max(0, sprints.length - 1);
    }
    const currentSprint = sprints.length > 0 ? sprints[burndownSprintIndex] : null;
    const canPrev = sprints.length > 0 && burndownSprintIndex > 0;
    const canNext = sprints.length > 0 && burndownSprintIndex < sprints.length - 1;
    const dataIsSprintScoped = !!slug && !!currentSprint;
    const chartHTML = currentSprint
        ? renderRealBurndownChart(realBurndownData, currentSprint, { canPrev, canNext }, dataIsSprintScoped)
        : renderRealBurndownChart(realBurndownData, undefined, undefined, dataIsSprintScoped);
    const chartsContent = hasProjectAccess
        ? `
      <div class="settings-section">
        <div class="charts-container">
          <div class="chart-block">${chartHTML}</div>
        </div>
      </div>
    `
        : `
      <div class="settings-section">
        <div class="muted" data-i18n-text="settings.charts.noProjects">No projects available. Create a project to view charts.</div>
      </div>
    `;
    // Render API tokens section if needed (part of the Profile tab, not its own tab)
    let apiTokensHTML = "";
    if (showProfileTab && getSettingsActiveTab() === "profile" && getUser()) {
        apiTokensHTML = await renderApiTokensSectionHTML();
    }
    else {
        invalidateApiTokensCache();
    }
    // Render users tab content if needed
    let usersHTML = "";
    if (showUsersTab && getSettingsActiveTab() === "users") {
        usersHTML = await renderUsersTabContent();
    }
    // Render sprints tab content if needed
    let sprintsHTML = "";
    if (showSprintsTab && getSettingsActiveTab() === "sprints") {
        sprintsHTML = await renderSprintsTabContent();
    }
    let calendarHTML = "";
    if (showCalendarTab && getSettingsActiveTab() === "calendar") {
        calendarHTML = await loadCalendarTabContent({ canManageCalendar: myMember?.role === "maintainer" });
    }
    let workflowHTML = "";
    if (showWorkflowTab && getSettingsActiveTab() === "workflow" && slug) {
        workflowHTML = loadWorkflowTabContent({ slug, rerender: () => renderSettingsModal() });
    }
    let prioritiesHTML = "";
    if (showPrioritiesTab && getSettingsActiveTab() === "priorities" && slug) {
        prioritiesHTML = loadPriorityTabContent({ slug, rerender: () => renderSettingsModal() });
    }
    const showBoardTabRow = showSprintsTab || showWorkflowTab || showPrioritiesTab || showCustomFieldsTab || showCalendarTab || showChartsTab || showSharingTab || showAutomationsTab;
    const boardTabsHTML = showBoardTabRow
        ? `<div class="settings-tabs settings-tabs--board">
      ${showSprintsTab ? `<button class="settings-tab ${activeSettingsTab === "sprints" ? "settings-tab--active" : ""}" data-tab="sprints" data-i18n-text="settings.tabs.sprints">Sprints</button>` : ``}
      ${showWorkflowTab ? `<button class="settings-tab ${activeSettingsTab === "workflow" ? "settings-tab--active" : ""}" data-tab="workflow" data-i18n-text="settings.tabs.workflow">Workflow</button>` : ``}
      ${showPrioritiesTab ? `<button class="settings-tab ${activeSettingsTab === "priorities" ? "settings-tab--active" : ""}" data-tab="priorities" data-i18n-text="settings.tabs.priorities">Priorities</button>` : ``}
      ${showCustomFieldsTab ? `<button class="settings-tab ${activeSettingsTab === "customFields" ? "settings-tab--active" : ""}" data-tab="customFields" data-i18n-text="settings.tabs.customFields">Custom fields</button>` : ``}
      ${showCalendarTab ? `<button class="settings-tab ${activeSettingsTab === "calendar" ? "settings-tab--active" : ""}" data-tab="calendar" data-i18n-text="settings.tabs.calendar">Agenda</button>` : ``}
      ${showChartsTab ? `<button class="settings-tab ${activeSettingsTab === "charts" ? "settings-tab--active" : ""}" data-tab="charts" data-i18n-text="settings.tabs.charts">Charts</button>` : ``}
      ${showSharingTab ? `<button class="settings-tab ${activeSettingsTab === "sharing" ? "settings-tab--active" : ""}" data-tab="sharing" data-i18n-text="settings.tabs.sharing">${escapeHTML(t("settings.tabs.sharing"))}</button>` : ``}
      ${showAutomationsTab ? `<button class="settings-tab ${activeSettingsTab === "automations" ? "settings-tab--active" : ""}" data-tab="automations">Automations</button>` : ``}
    </div>`
        : "";
    destroyBurndownChart();
    contentEl.innerHTML = `
    <div class="settings-tabs-nav">
      ${boardTabsHTML}
      <div class="settings-tabs settings-tabs--personal">
        ${showProfileTab ? `<button class="settings-tab ${activeSettingsTab === "profile" ? "settings-tab--active" : ""}" data-tab="profile" data-i18n-text="settings.tabs.profile">Profile</button>` : ``}
        ${showUsersTab ? `<button class="settings-tab ${activeSettingsTab === "users" ? "settings-tab--active" : ""}" data-tab="users" data-i18n-text="settings.tabs.users">Users</button>` : ``}
        ${showUsersTab ? `<button class="settings-tab ${activeSettingsTab === "integrations" ? "settings-tab--active" : ""}" data-tab="integrations">GitHub</button>` : ``}
        ${showInstanceTab ? `<button class="settings-tab ${activeSettingsTab === "instance" ? "settings-tab--active" : ""}" data-tab="instance" data-i18n-text="settings.tabs.instance">${escapeHTML(t("settings.tabs.instance"))}</button>` : ``}
        <button class="settings-tab ${activeSettingsTab === "customization" ? "settings-tab--active" : ""}" data-tab="customization" data-i18n-text="settings.tabs.customization">Customization</button>
        ${publicBoardView ? `` : `<button class="settings-tab ${activeSettingsTab === "tag-colors" ? "settings-tab--active" : ""}" data-tab="tag-colors" data-i18n-text="settings.tabs.tagColors">Tag Colors</button>
        <button class="settings-tab ${activeSettingsTab === "backup" ? "settings-tab--active" : ""}" data-tab="backup" data-i18n-text="settings.tabs.backup">Backup / Delete</button>`}
      </div>
    </div>
    <div class="settings-tab-content" id="settingsTabContent">
      ${activeSettingsTab === "profile" ? profileHTML + apiTokensHTML : activeSettingsTab === "users" ? usersHTML : activeSettingsTab === "integrations" && showUsersTab ? `<div id="githubSettingsRoot"></div>` : activeSettingsTab === "instance" && showInstanceTab ? renderInstanceTabShell() : activeSettingsTab === "sprints" ? sprintsHTML : activeSettingsTab === "workflow" ? workflowHTML : activeSettingsTab === "priorities" ? prioritiesHTML : activeSettingsTab === "customFields" && showCustomFieldsTab ? renderCustomFieldsTabShell() : activeSettingsTab === "calendar" ? calendarHTML : activeSettingsTab === "customization" ? customizationHTML : activeSettingsTab === "tag-colors" ? tagColorsContent : activeSettingsTab === "charts" ? chartsContent : activeSettingsTab === "backup" ? renderBackupTabHTML() : activeSettingsTab === "sharing" && showSharingTab ? renderSharingTabShell() : activeSettingsTab === "automations" && showAutomationsTab ? renderAutomationTabShell() : ""}
    </div>
  `;
    if (!dialogWasOpen) {
        contentEl.scrollTop = 0;
    }
    if (getLocale() !== "en") {
        applySettingsLocaleToOpenDialog();
    }
    // Abort previous listeners before attaching new ones
    if (keybindingCaptureKeydown) {
        window.removeEventListener("keydown", keybindingCaptureKeydown, true);
        keybindingCaptureKeydown = null;
    }
    setKeybindingsCaptureListening(false);
    settingsAbortController?.abort();
    const settingsBinding = new AbortController();
    settingsAbortController = settingsBinding;
    const signal = settingsBinding.signal;
    if (getSettingsActiveTab() === "instance" && showInstanceTab) {
        const ownerId = getUser()?.id;
        const route = getRoute();
        const isAllowed = () => instanceTabAllowed() && getUser()?.id === ownerId &&
            getRoute() === route && getSettingsActiveTab() === "instance";
        onSettingsContextChange(() => {
            if (isAllowed())
                return;
            settingsBinding.abort();
            settingsDialog.close();
        }, signal);
        bindInstanceTab({ signal, isAllowed });
    }
    if (getSettingsActiveTab() === 'integrations' && showUsersTab) {
        const target = document.getElementById('githubSettingsRoot');
        if (target)
            bindGitHubSettingsTab(target, getSlug(), signal);
    }
    // Charts tab: burndown sprint navigation, mount uPlot chart, scrollbar behavior
    if (getSettingsActiveTab() === "charts") {
        bindBurndownNav(signal);
        const mount = contentEl.querySelector("#burndown-uplot-mount");
        if (mount) {
            destroyBurndownChart();
            mountBurndownChart(mount, realBurndownData, currentSprint ?? null, dataIsSprintScoped);
        }
        contentEl.classList.add("settings-content--charts");
        let scrollbarTimeout;
        contentEl.addEventListener("scroll", () => {
            contentEl.classList.add("scrollbar-visible");
            clearTimeout(scrollbarTimeout);
            scrollbarTimeout = setTimeout(() => {
                contentEl.classList.remove("scrollbar-visible");
            }, 1500);
        }, { signal });
    }
    else {
        contentEl.classList.remove("settings-content--charts");
        contentEl.classList.remove("scrollbar-visible");
    }
    if (getSettingsActiveTab() === "profile") {
        contentEl.classList.add("settings-content--profile");
    }
    else {
        contentEl.classList.remove("settings-content--profile");
    }
    // Desktop: shrink tab padding/labels so board + personal tabs stay on one row.
    // Mobile keeps the multi-row grid via CSS and skips shrink-to-fit.
    bindSettingsTabsFit(document.querySelector(".settings-tabs-nav"));
    // Setup tab switching (click)
    document.querySelectorAll(".settings-tab").forEach(tab => {
        tab.addEventListener("click", (e) => {
            const tabName = e.target.getAttribute("data-tab");
            if (tabName)
                void switchSettingsTab(tabName);
        }, { signal });
    });
    // Setup tab switching (keyboard: Tab cycles visible tabs)
    const settingsDlgForKeyboard = document.getElementById("settingsDialog");
    if (settingsDlgForKeyboard) {
        settingsDlgForKeyboard.addEventListener("keydown", (e) => {
            if (e.key !== "Tab" || e.shiftKey)
                return;
            if (isTypingInTextField() || isInteractiveElementFocused())
                return;
            e.preventDefault();
            const tabs = Array.from(settingsDlgForKeyboard.querySelectorAll(".settings-tab[data-tab]"));
            if (tabs.length === 0)
                return;
            const current = getSettingsActiveTab();
            const idx = tabs.findIndex((t) => t.getAttribute("data-tab") === current);
            const next = (idx + 1) % tabs.length;
            const nextTab = tabs[next].getAttribute("data-tab");
            if (nextTab)
                void switchSettingsTab(nextTab);
        }, { signal });
    }
    // Setup backup tab if it's active
    if (getSettingsActiveTab() === "backup") {
        // Wait a tick for DOM to be ready
        setTimeout(() => {
            setupBackupTab(signal);
        }, 0);
    }
    const settingsDlg = settingsDialog;
    if (getSettingsActiveTab() === "sharing" && showSharingTab && slug) {
        bindSharingTab({ slug, signal });
    }
    if (getSettingsActiveTab() === "automations" && showAutomationsTab && slug) {
        bindAutomationTab({ slug, canManage: myMember?.role === "maintainer", signal });
    }
    if (getSettingsActiveTab() === "workflow") {
        bindWorkflowTabInteractions({
            signal,
            settingsDialog: settingsDlg,
            closeSettingsBtn,
            rerender: () => renderSettingsModal(),
        });
    }
    if (getSettingsActiveTab() === "priorities") {
        bindPriorityTabInteractions({
            signal,
            settingsDialog: settingsDlg,
            closeSettingsBtn,
            rerender: () => renderSettingsModal(),
        });
    }
    if (getSettingsActiveTab() === "customFields") {
        bindCustomFieldsTabInteractions({ signal });
    }
    if (getSettingsActiveTab() === "calendar") {
        bindCalendarTabInteractions({
            signal,
            rerender: () => renderSettingsModal(),
        });
    }
    // Setup logout button: use form POST so browser processes Set-Cookie from document response
    // (fetch/XHR responses don't always clear cookies reliably across browsers)
    const logoutBtn = document.getElementById("logoutBtn");
    if (logoutBtn) {
        logoutBtn.addEventListener("click", () => {
            invalidateServiceAccountsLifecycle();
            settingsDialog.close();
            void getAppRuntime().transport().logout();
        }, { signal });
    }
    const mobileChangeServerBtn = document.getElementById("mobileChangeServerBtn");
    if (mobileChangeServerBtn) {
        mobileChangeServerBtn.addEventListener("click", () => {
            window.dispatchEvent(new CustomEvent("scrumboy:mobile-change-server"));
        }, { signal });
    }
    // Profile avatar click: open file picker to change avatar
    const profileAvatarBtn = document.getElementById("profileAvatarBtn");
    const profileAvatarError = document.getElementById("profileAvatarError");
    if (profileAvatarBtn) {
        profileAvatarBtn.addEventListener("click", () => {
            if (profileAvatarError) {
                profileAvatarError.style.display = "none";
                profileAvatarError.textContent = "";
            }
            const input = document.createElement("input");
            input.type = "file";
            input.accept = "image/*";
            input.onchange = async (e) => {
                const file = e.target.files?.[0];
                if (!file)
                    return;
                try {
                    invalidateSettingsProfileRefetch();
                    const dataUrl = await processImageFile(file);
                    const updated = await apiFetch("/api/me", {
                        method: "PATCH",
                        body: JSON.stringify({ image: dataUrl }),
                    });
                    if (updated)
                        setUser(updated);
                    refreshAvatarsOutsideSettings();
                    await renderSettingsModal({ skipProfileRefetch: true });
                    showToast(t("settings.profile.toast.avatarUpdated"));
                }
                catch (err) {
                    const msg = apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.toast.uploadFailed" });
                    showToast(msg);
                    if (profileAvatarError) {
                        profileAvatarError.textContent = msg;
                        profileAvatarError.style.display = "block";
                    }
                }
            };
            input.click();
        }, { signal });
    }
    // Remove avatar button
    const removeAvatarBtn = document.getElementById("removeAvatarBtn");
    if (removeAvatarBtn) {
        removeAvatarBtn.addEventListener("click", async () => {
            try {
                invalidateSettingsProfileRefetch();
                const updated = await apiFetch("/api/me", {
                    method: "PATCH",
                    body: JSON.stringify({ image: null }),
                });
                if (updated)
                    setUser(updated);
                refreshAvatarsOutsideSettings();
                await renderSettingsModal({ skipProfileRefetch: true });
                showToast(t("settings.profile.toast.avatarRemoved"));
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.toast.uploadFailed" }));
            }
        }, { signal });
    }
    // Setup create user button (bootstrap only or admin/owner)
    const createUserBtn = document.getElementById("createUserBtn");
    if (createUserBtn) {
        createUserBtn.addEventListener("click", () => {
            showCreateUserDialog();
        }, { signal });
    }
    const setPasswordBtn = document.getElementById("setScrumboyPasswordBtn");
    if (setPasswordBtn)
        setPasswordBtn.addEventListener("click", () => void beginSetScrumboyPassword(), { signal });
    const connectSSOBtn = document.getElementById("connectSSOBtn");
    if (connectSSOBtn)
        connectSSOBtn.addEventListener("click", () => showConnectSSODialog(), { signal });
    // Setup 2FA buttons
    const enable2FABtn = document.getElementById("enable2FABtn");
    if (enable2FABtn) {
        enable2FABtn.addEventListener("click", () => showEnable2FADialog(), { signal });
    }
    const disable2FABtn = document.getElementById("disable2FABtn");
    if (disable2FABtn) {
        disable2FABtn.addEventListener("click", () => showDisable2FADialog(), { signal });
    }
    const regenerateRecoveryCodesBtn = document.getElementById("regenerateRecoveryCodesBtn");
    if (regenerateRecoveryCodesBtn) {
        regenerateRecoveryCodesBtn.addEventListener("click", () => showRegenerateRecoveryCodesDialog(), { signal });
    }
    // Setup API token management (Profile tab)
    if (showProfileTab && getSettingsActiveTab() === "profile" && getUser()) {
        bindApiTokensInteractions({
            signal,
            rerender: () => renderSettingsModal(),
        });
    }
    // Setup user management actions (users tab)
    if (getSettingsActiveTab() === "users") {
        bindServiceAccountsInteractions({
            signal,
            rerender: () => renderSettingsModal(),
            isOwner: getUser()?.systemRole === "owner",
        });
        // Promote button
        document.querySelectorAll('[data-action="promote"]').forEach(btn => {
            btn.addEventListener("click", async (e) => {
                const userId = e.currentTarget.getAttribute("data-user-id");
                if (!userId)
                    return;
                try {
                    await apiFetch(`/api/admin/users/${userId}/role`, {
                        method: "PATCH",
                        body: JSON.stringify({ role: "admin" }),
                    });
                    showToast(t("settings.users.toast.promoted"));
                    await renderSettingsModal();
                }
                catch (err) {
                    showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.toast.promoteFailed" }));
                }
            }, { signal });
        });
        // Demote button
        document.querySelectorAll('[data-action="demote"]').forEach(btn => {
            btn.addEventListener("click", async (e) => {
                const userId = e.currentTarget.getAttribute("data-user-id");
                if (!userId)
                    return;
                const confirmed = await showConfirmDialog(t("settings.users.demote.confirmMessage"), t("settings.users.demote.confirmTitle"), t("settings.users.demote.confirmAction"));
                if (!confirmed) {
                    return;
                }
                try {
                    await apiFetch(`/api/admin/users/${userId}/role`, {
                        method: "PATCH",
                        body: JSON.stringify({ role: "user" }),
                    });
                    showToast(t("settings.users.toast.demoted"));
                    await renderSettingsModal();
                }
                catch (err) {
                    showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.toast.demoteFailed" }));
                }
            }, { signal });
        });
        document.querySelectorAll('[data-guest-role]').forEach(btn => {
            btn.addEventListener("click", async () => {
                const { userId, guestRole } = btn.dataset;
                if (!userId || !guestRole)
                    return;
                btn.disabled = true;
                try {
                    await apiFetch(`/api/admin/users/${userId}/role`, {
                        method: "PATCH",
                        body: JSON.stringify({ role: guestRole }),
                    });
                    await renderSettingsModal();
                }
                catch (err) {
                    const feedback = btn.closest("td")?.querySelector("[data-role-feedback]");
                    if (feedback)
                        feedback.textContent = apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.toast.roleChangeFailed" });
                    btn.disabled = false;
                }
            }, { signal });
        });
        // Delete button
        document.querySelectorAll('[data-action="delete"]').forEach(btn => {
            btn.addEventListener("click", async (e) => {
                const userId = e.currentTarget.getAttribute("data-user-id");
                if (!userId)
                    return;
                if (!await confirmDelete(t("settings.users.delete.confirmMessage"))) {
                    return;
                }
                try {
                    await apiFetch(`/api/admin/users/${userId}`, {
                        method: "DELETE",
                    });
                    showToast(t("settings.users.toast.deleted"));
                    await renderSettingsModal();
                }
                catch (err) {
                    showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.toast.deleteFailed" }));
                }
            }, { signal });
        });
        // Password button
        document.querySelectorAll('[data-action="password"]').forEach(btn => {
            btn.addEventListener("click", (e) => {
                const userId = e.currentTarget.getAttribute("data-user-id");
                if (!userId)
                    return;
                showPasswordResetDialog(userId);
            }, { signal });
        });
        // Default board: enable toggle. Turning it on just reveals the picker; a
        // project is only saved once one is selected. Turning it off clears the
        // org setting via DELETE (only when something was actually saved).
        const defaultBoardToggle = document.getElementById("defaultBoardEnabledToggle");
        if (defaultBoardToggle) {
            defaultBoardToggle.addEventListener("change", async () => {
                const selectRow = document.getElementById("defaultBoardSelectRow");
                if (defaultBoardToggle.checked) {
                    if (selectRow)
                        selectRow.hidden = false;
                    return;
                }
                if (selectRow)
                    selectRow.hidden = true;
                const wasCustomized = defaultBoardToggle.getAttribute("data-customized") === "true";
                if (!wasCustomized)
                    return;
                try {
                    await apiFetch("/api/admin/settings/default-board", { method: "DELETE" });
                    showToast(t("settings.users.defaultBoard.toast.cleared"));
                }
                catch (err) {
                    showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.defaultBoard.toast.saveFailed" }));
                }
                await renderSettingsModal();
            }, { signal });
        }
        // Default board: project picker and role picker. Saving a project
        // selection enables the org setting; the role picker is only meaningful
        // once a project is chosen, so it reads the currently selected project
        // rather than requiring the admin to re-pick it.
        const defaultBoardSelect = document.getElementById("defaultBoardProjectSelect");
        const defaultBoardRoleSelect = document.getElementById("defaultBoardRoleSelect");
        let defaultBoardSaving = false;
        const syncDefaultBoardRoleEnabled = () => {
            if (!defaultBoardRoleSelect || !defaultBoardSelect)
                return;
            const projectId = Number(defaultBoardSelect.value);
            const hasProject = !!defaultBoardSelect.value && Number.isFinite(projectId) && projectId > 0;
            defaultBoardRoleSelect.disabled = defaultBoardSaving || !hasProject;
        };
        const saveDefaultBoard = async () => {
            if (defaultBoardSaving)
                return;
            const projectId = Number(defaultBoardSelect?.value);
            if (!defaultBoardSelect?.value || !Number.isFinite(projectId) || projectId <= 0) {
                syncDefaultBoardRoleEnabled();
                return;
            }
            const role = defaultBoardRoleSelect?.value || "viewer";
            defaultBoardSaving = true;
            if (defaultBoardSelect)
                defaultBoardSelect.disabled = true;
            if (defaultBoardRoleSelect)
                defaultBoardRoleSelect.disabled = true;
            try {
                await apiFetch("/api/admin/settings/default-board", {
                    method: "PUT",
                    body: JSON.stringify({ projectId, role }),
                });
                showToast(t("settings.users.defaultBoard.toast.saved"));
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.defaultBoard.toast.saveFailed" }));
            }
            finally {
                defaultBoardSaving = false;
            }
            await renderSettingsModal();
        };
        if (defaultBoardSelect) {
            defaultBoardSelect.addEventListener("change", async () => {
                syncDefaultBoardRoleEnabled();
                await saveDefaultBoard();
            }, { signal });
            syncDefaultBoardRoleEnabled();
        }
        if (defaultBoardRoleSelect) {
            defaultBoardRoleSelect.addEventListener("change", saveDefaultBoard, { signal });
        }
    }
    // Setup sprints tab (create, activate, close)
    if (getSettingsActiveTab() === "sprints") {
        bindSprintsTabInteractions({
            signal,
            rerender: () => renderSettingsModal(),
            invalidateSprintChartsCache: invalidateSprintsForChartsCache,
        });
    }
    // Setup theme selector
    document.querySelectorAll('input[name="theme"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            handleThemeChange(e.target.value);
        }, { signal });
    });
    // Setup cards-per-lane default
    const cardsPerLaneSelect = document.getElementById("cardsPerLaneSelect");
    if (cardsPerLaneSelect && getUser()) {
        let cardsPerLaneSaving = false;
        cardsPerLaneSelect.addEventListener("change", async () => {
            if (cardsPerLaneSaving)
                return;
            const previous = getDefaultCardsPerLane();
            const parsed = parseInt(cardsPerLaneSelect.value, 10);
            const next = Number.isFinite(parsed) ? parsed : previous;
            if (next === previous) {
                cardsPerLaneSelect.value = String(previous);
                return;
            }
            cardsPerLaneSaving = true;
            cardsPerLaneSelect.disabled = true;
            let saved = false;
            try {
                await apiFetch("/api/user/preferences", {
                    method: "PUT",
                    body: JSON.stringify({ key: CARDS_PER_LANE_PREFERENCE_KEY, value: String(next) }),
                });
                setDefaultCardsPerLane(next);
                saved = true;
                clearBoardPrefetchCache();
                // Drop stale projects-list prefetch from history so F5 cannot resurrect a
                // board payload fetched under the previous limitPerLane.
                if (history.state?.boardData) {
                    history.replaceState({}, "", window.location.pathname + window.location.search + window.location.hash);
                }
                // Apply immediately on the open board (and on next F5 via preference hydration).
                const slug = getSlug();
                if (slug && !isPublicBoardAccess(getBoardAccess())) {
                    usePreferenceLimitOnNextBoardRequest();
                    void invalidateBoard(slug, getTagsFromUrl(), getSearch(), getSprintIdFromUrl(), getAssigneeFromUrl(), getSortFromUrl(), getPriorityFromUrl());
                }
                showToast(t("settings.customization.cardsPerLane.toast.updated"));
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.customization.cardsPerLane.toast.updateFailed" }));
            }
            finally {
                cardsPerLaneSaving = false;
                cardsPerLaneSelect.disabled = false;
                cardsPerLaneSelect.value = String(saved ? getDefaultCardsPerLane() : previous);
            }
        }, { signal });
    }
    function syncWallpaperRadiosFromState() {
        const st = getStoredWallpaperState();
        const rOff = document.querySelector('input[name="wallpaperMode"][value="off"]');
        const rCol = document.querySelector('input[name="wallpaperMode"][value="color"]');
        const rImg = document.querySelector('input[name="wallpaperMode"][value="image"]');
        if (st.mode === "off" && rOff)
            rOff.checked = true;
        else if (st.mode === "color" && rCol)
            rCol.checked = true;
        else if (st.mode === "image" && rImg)
            rImg.checked = true;
        else if (st.mode === "builtin" && rImg)
            rImg.checked = true;
    }
    function openWallpaperFileDialog() {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/jpeg,image/png,image/gif";
        input.onchange = async (ev) => {
            const file = ev.target.files?.[0];
            if (!file)
                return;
            try {
                const blob = await processWallpaperFileForUpload(file);
                await uploadWallpaperImage(blob);
                showToast(t("settings.customization.wallpaper.toast.updated"));
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.customization.wallpaper.toast.uploadFailed" }));
            }
            await renderSettingsModal();
        };
        input.click();
    }
    document.querySelectorAll('input[name="wallpaperMode"]').forEach(radio => {
        radio.addEventListener("change", async (e) => {
            const el = e.target;
            if (el.value === "off") {
                await setWallpaperOff();
                await renderSettingsModal();
                return;
            }
            if (el.value === "color") {
                const picker = document.getElementById("wallpaperColorPicker");
                await setWallpaperColor(picker?.value || wallpaperPickerHex);
                await renderSettingsModal();
                return;
            }
            if (el.value === "image") {
                el.checked = false;
                syncWallpaperRadiosFromState();
                if (!getUser()) {
                    showToast(t("settings.customization.wallpaper.toast.signInRequired"));
                    return;
                }
                openWallpaperFileDialog();
            }
        }, { signal });
    });
    const wallpaperColorPicker = document.getElementById("wallpaperColorPicker");
    if (wallpaperColorPicker) {
        wallpaperColorPicker.addEventListener("input", async () => {
            const mode = document.querySelector('input[name="wallpaperMode"]:checked')?.value;
            if (mode !== "color")
                return;
            await setWallpaperColor(wallpaperColorPicker.value);
        }, { signal });
    }
    const wallpaperUploadBtn = document.getElementById("wallpaperUploadBtn");
    if (wallpaperUploadBtn) {
        wallpaperUploadBtn.addEventListener("click", () => {
            if (!getUser()) {
                showToast(t("settings.customization.wallpaper.toast.signInRequired"));
                return;
            }
            openWallpaperFileDialog();
        }, { signal });
    }
    const wallpaperRemoveBtn = document.getElementById("wallpaperRemoveBtn");
    if (wallpaperRemoveBtn) {
        wallpaperRemoveBtn.addEventListener("click", async () => {
            await setWallpaperOff();
            showToast(t("settings.customization.wallpaper.toast.removed"));
            await renderSettingsModal();
        }, { signal });
    }
    if (getSettingsActiveTab() === "customization") {
        const localeSelect = document.getElementById("settingsLocaleSelect");
        bindPublicLocaleSelect(localeSelect, { signal });
        const voiceFlowEnabledToggle = document.getElementById("voiceFlowEnabledToggle");
        if (voiceFlowEnabledToggle) {
            voiceFlowEnabledToggle.addEventListener("change", () => {
                setVoiceFlowEnabledPreference(voiceFlowEnabledToggle.checked);
                const voiceSpeechSpeedControls = document.getElementById("voiceSpeechSpeedControls");
                if (voiceSpeechSpeedControls)
                    voiceSpeechSpeedControls.hidden = !voiceFlowEnabledToggle.checked;
                const enhancedSpeechWaitControls = document.getElementById("enhancedSpeechWaitControls");
                if (enhancedSpeechWaitControls)
                    enhancedSpeechWaitControls.hidden = !voiceFlowEnabledToggle.checked;
                emit("voiceflow:enabled-changed", voiceFlowEnabledToggle.checked);
            }, { signal });
        }
        const voiceSpeechSpeedSlider = document.getElementById("voiceSpeechSpeedSlider");
        if (voiceSpeechSpeedSlider) {
            voiceSpeechSpeedSlider.addEventListener("input", () => {
                const rate = voiceSpeechRateFromSliderPosition(Number(voiceSpeechSpeedSlider.value));
                const label = voiceSpeechRateDisplayLabel(rate);
                voiceSpeechSpeedSlider.setAttribute("aria-valuetext", label);
                const currentValue = document.getElementById("voiceSpeechSpeedValue");
                if (currentValue)
                    currentValue.textContent = label;
                setVoiceSpeechRate(rate);
            }, { signal });
        }
        document.querySelectorAll('input[name="enhancedSpeechWaitPreset"]').forEach((option) => {
            option.addEventListener("change", () => {
                if (option.checked)
                    setEnhancedSpeechWaitPreset(option.value);
            }, { signal });
        });
        const wrapLanesToggle = document.getElementById("wrapLanesToggle");
        if (wrapLanesToggle) {
            wrapLanesToggle.addEventListener("change", () => {
                setWrapLanesPreference(wrapLanesToggle.checked);
                syncOpenBoardWrapLanesClass();
            }, { signal });
        }
        document.querySelectorAll('input[name="boardFilterLayout"]').forEach((option) => {
            option.addEventListener("change", () => {
                if (option.checked)
                    setBoardFilterLayoutPreference(option.value);
            }, { signal });
        });
        const desktopNotifyBtn = document.getElementById("desktopNotifyEnableBtn");
        if (desktopNotifyBtn && !desktopNotifyBtn.hasAttribute("disabled")) {
            desktopNotifyBtn.addEventListener("click", async () => {
                const r = await requestDesktopNotificationPermission();
                if (r === "granted") {
                    showToast(t("settings.customization.notifications.toast.enabled"));
                }
                else if (r === "denied") {
                    showToast(t("settings.customization.notifications.toast.blocked"));
                }
                else {
                    showToast(t("settings.customization.notifications.toast.notGranted"));
                }
                await renderSettingsModal();
            }, { signal });
        }
        const pushToggle = document.getElementById("pushNotifyToggle");
        const pushHint = document.getElementById("pushNotifyHint");
        if (pushToggle) {
            if (!pushVapidServerReady) {
                pushToggle.checked = false;
                if (pushHint) {
                    pushHint.textContent = "";
                }
            }
            else if (!getAppRuntime().supportsWebPush() || !("serviceWorker" in navigator) || !("PushManager" in window)) {
                pushToggle.disabled = true;
                if (pushHint) {
                    pushHint.textContent = t("settings.customization.push.unsupported");
                }
            }
            else {
                isPushSubscribed()
                    .then((on) => {
                    pushToggle.checked = on;
                })
                    .catch(() => { });
                pushToggle.addEventListener("change", async () => {
                    if (pushToggle.checked) {
                        const ok = await subscribeToPush();
                        if (!ok) {
                            pushToggle.checked = false;
                            showToast(t("settings.customization.push.toast.enableFailed"));
                        }
                        else {
                            showToast(t("settings.customization.push.toast.enabled"));
                        }
                    }
                    else {
                        await unsubscribeFromPush();
                        showToast(t("settings.customization.push.toast.disabled"));
                    }
                    await renderSettingsModal();
                }, { signal });
            }
        }
        const emailNotifyEnabledToggle = document.getElementById("emailNotifyEnabledToggle");
        if (emailNotifyEnabledToggle && !emailNotifyEnabledToggle.hasAttribute("disabled")) {
            emailNotifyEnabledToggle.addEventListener("change", async () => {
                const pref = getEmailNotifyViewState().value;
                if (!pref)
                    return;
                document.querySelectorAll("#emailNotifyEnabledToggle, .email-notify-category-toggle").forEach((control) => {
                    control.disabled = true;
                });
                try {
                    await setEmailNotifyPref({ ...pref, enabled: emailNotifyEnabledToggle.checked });
                }
                catch {
                    showToast(t("settings.customization.emailNotify.saveFailed"));
                }
                await renderSettingsModal();
            }, { signal });
        }
        document.querySelectorAll(".email-notify-category-toggle").forEach((toggle) => {
            if (toggle.hasAttribute("disabled"))
                return;
            toggle.addEventListener("change", async () => {
                const category = toggle.getAttribute("data-category");
                if (!category)
                    return;
                const pref = getEmailNotifyViewState().value;
                if (!pref)
                    return;
                document.querySelectorAll("#emailNotifyEnabledToggle, .email-notify-category-toggle").forEach((control) => {
                    control.disabled = true;
                });
                try {
                    await setEmailNotifyPref({ ...pref, [category]: toggle.checked });
                }
                catch {
                    showToast(t("settings.customization.emailNotify.saveFailed"));
                }
                await renderSettingsModal();
            }, { signal });
        });
        resetKeybindingCaptureUI();
        document.querySelectorAll("[data-keybinding-capture]").forEach((btn) => {
            btn.addEventListener("click", () => {
                resetKeybindingCaptureUI();
                const actionId = btn.getAttribute("data-keybinding-action");
                if (!actionId)
                    return;
                btn.classList.add("keybinding-capture--listening");
                btn.textContent = getKeybindingCapturePrompt(actionId);
                setKeybindingsCaptureListening(true);
                const onKey = (e) => {
                    if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        resetKeybindingCaptureUI();
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    const chord = chordFromKeyboardEvent(e);
                    if (!chord)
                        return;
                    const saved = saveKeybindingOverride(actionId, chord);
                    // Teardown order: remove listener, clear ref, then flag (avoid global handler seeing capture off while listener still registered).
                    window.removeEventListener("keydown", onKey, true);
                    if (keybindingCaptureKeydown === onKey) {
                        keybindingCaptureKeydown = null;
                    }
                    setKeybindingsCaptureListening(false);
                    btn.classList.remove("keybinding-capture--listening");
                    const resolvedLabel = formatChordForDisplay(getResolvedChordForAction(actionId));
                    if (saved) {
                        btn.textContent = resolvedLabel;
                        btn.classList.remove("keybinding-capture--error");
                    }
                    else {
                        // Previous binding unchanged in storage; show it immediately + error outline (no timed revert).
                        btn.textContent = resolvedLabel;
                        btn.classList.add("keybinding-capture--error");
                    }
                };
                keybindingCaptureKeydown = onKey;
                window.addEventListener("keydown", onKey, true);
            }, { signal });
        });
    }
    // Setup event listeners for color pickers (scope selects mine vs board/project routes)
    bindTagTabInteractions({
        signal,
        scope: tagSettingsScope,
        rerender: () => renderSettingsModal(),
    });
}
// Roles an admin may pick as the auto-enrollment level for the default
// board. Mirrors the backend's IsValidProjectRole set (owner/editor are
// deprecated aliases, never offered here).
const DEFAULT_BOARD_ROLES = ["viewer", "contributor", "maintainer"];
// Renders the org-wide "default board for new users" admin control shown at the
// top of the Users tab. The enable toggle maps onto the existing admin API:
// disabled == unset (`customized:false`), enabled == a saved `projectId` (and
// `role`, defaulting to viewer server-side when omitted). Turning the toggle
// off clears via DELETE; picking a project or role saves via PUT. This never
// enrolls existing users -- it only seeds users created afterward.
function renderDefaultBoardSection(setting, projects) {
    const loadFailed = !setting;
    const customized = !!(setting && setting.customized);
    const configuredId = customized && typeof setting.projectId === "number" ? setting.projectId : null;
    const configuredRole = DEFAULT_BOARD_ROLES.includes(setting?.role) ? setting.role : "viewer";
    // Only durable projects the requester maintains are valid write targets
    // (mirrors the store-side rule); temporary/anonymous boards are excluded.
    const durable = Array.isArray(projects) ? projects.filter((p) => !p.expiresAt) : [];
    const eligible = durable.filter((p) => (p.role || "").toLowerCase() === "maintainer");
    // If the configured board is no longer maintainer-eligible (e.g. access was
    // lost), still surface it as the current selection so the admin can see and
    // clear it, even though re-saving that id would be rejected by the backend.
    let extraOptionHTML = "";
    if (configuredId != null && !eligible.some((p) => p.id === configuredId)) {
        const current = durable.find((p) => p.id === configuredId);
        const label = current ? current.name : `#${configuredId}`;
        extraOptionHTML = `<option value="${configuredId}" selected>${escapeHTML(label)}</option>`;
    }
    const optionsHTML = eligible.map((p) => `<option value="${p.id}" ${p.id === configuredId ? "selected" : ""}>${escapeHTML(p.name)}</option>`).join("");
    const hasEligible = eligible.length > 0 || extraOptionHTML !== "";
    const roleOptionsHTML = DEFAULT_BOARD_ROLES.map((role) => `<option value="${role}" ${role === configuredRole ? "selected" : ""}>${escapeHTML(t(`board.members.role.${role}`))}</option>`).join("");
    const controlsHTML = loadFailed
        ? `<p class="muted" style="margin:8px 0;font-size:13px;" data-i18n-text="settings.users.defaultBoard.loadFailed">Could not load the default board setting. Reload the page to try again.</p>`
        : `
        <label class="row" style="align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
          <input type="checkbox" id="defaultBoardEnabledToggle" data-customized="${customized ? "true" : "false"}" ${customized ? "checked" : ""} />
          <span data-i18n-text="settings.users.defaultBoard.enableLabel">Enroll new users on a default board</span>
        </label>
        <div id="defaultBoardSelectRow" style="margin-top:10px;"${customized ? "" : " hidden"}>
          ${hasEligible ? `
          <label class="field" style="display:block;">
            <span class="muted" data-i18n-text="settings.users.defaultBoard.selectLabel">Default board</span>
            <select id="defaultBoardProjectSelect" class="input" style="display:block;margin-top:4px;">
              <option value="" data-i18n-text="settings.users.defaultBoard.placeholder" ${configuredId == null ? "selected" : ""}>Select a project…</option>
              ${extraOptionHTML}
              ${optionsHTML}
            </select>
          </label>
          <label class="field" style="display:block;margin-top:10px;">
            <span class="muted" data-i18n-text="settings.users.defaultBoard.roleLabel">Role for new members</span>
            <select id="defaultBoardRoleSelect" class="input" style="display:block;margin-top:4px;"${configuredId == null ? " disabled" : ""}>
              ${roleOptionsHTML}
            </select>
          </label>` : `<p class="muted" style="margin:0;font-size:13px;" data-i18n-text="settings.users.defaultBoard.noEligibleProjects">You have no durable boards you maintain to use as a default.</p>`}
        </div>`;
    return `
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.users.defaultBoard.title">Default board for new users</div>
        <div class="settings-section__description muted" data-i18n-text="settings.users.defaultBoard.description">New users are auto-enrolled on this board at the selected role when their account is created. Changing or turning this off never affects existing users.</div>
        ${controlsHTML}
      </div>
  `;
}
async function renderUsersTabContent() {
    const currentUser = getUser();
    const isOwner = currentUser?.systemRole === "owner";
    const isAdmin = currentUser?.systemRole === "admin";
    try {
        const [users, defaultBoardSetting, projects] = await Promise.all([
            apiFetch("/api/admin/users"),
            apiFetch("/api/admin/settings/default-board").catch(() => null),
            apiFetch("/api/projects").catch(() => []),
        ]);
        const defaultBoardHTML = renderDefaultBoardSection(defaultBoardSetting, projects);
        // Service accounts have a dedicated Settings section; keep them out of the
        // human User Management table without changing the /api/admin/users contract.
        const humanUsers = users.filter((user) => !user.isService);
        if (humanUsers.length === 0) {
            return `
        ${defaultBoardHTML}
        <div class="settings-section"><div class="muted" data-i18n-text="settings.users.empty">No users found.</div></div>
        ${isOwner || isAdmin ? await renderServiceAccountsSectionHTML(isOwner) : ""}
      `;
        }
        const rows = humanUsers.map((user) => {
            const isSelf = user.id === currentUser?.id;
            const userRole = user.systemRole || "user";
            const isAdminRole = userRole === "admin";
            const isGuestRole = userRole === "guest";
            const isOwnerRole = userRole === "owner";
            let actionsHTML = "-";
            if (isOwner && !isSelf && !isOwnerRole) {
                const systemRoleAction = isAdminRole
                    ? `<button class="btn btn--ghost btn--small" data-action="demote" data-user-id="${user.id}" data-i18n-text="settings.users.actions.demote">Demote</button>`
                    : isGuestRole
                        ? ""
                        : `<button class="btn btn--ghost btn--small" data-action="promote" data-user-id="${user.id}" data-i18n-text="settings.users.actions.promote">Promote</button>`;
                const guestRoleAction = isGuestRole
                    ? `<button class="btn btn--ghost btn--small" data-guest-role="user" data-user-id="${user.id}" data-i18n-text="settings.users.actions.setUser">${escapeHTML(t("settings.users.actions.setUser"))}</button>`
                    : `<button class="btn btn--ghost btn--small" data-guest-role="guest" data-user-id="${user.id}" data-i18n-text="settings.users.actions.setGuest">${escapeHTML(t("settings.users.actions.setGuest"))}</button>`;
                actionsHTML = `
          <div class="users-table__actions">
            ${systemRoleAction}
            ${guestRoleAction}
            <button class="btn btn--danger btn--small" data-action="delete" data-user-id="${user.id}" data-i18n-text="settings.users.actions.delete">Delete</button>
            ${getLocalAuthEnabled() && user.hasLocalPassword ? `<button class="btn btn--ghost btn--small" data-action="password" data-user-id="${user.id}" data-i18n-text="settings.users.actions.password">Scrumboy password</button>` : ""}
          </div>
          <div data-role-feedback role="alert"></div>
        `;
            }
            const roleDisplay = userRole.charAt(0).toUpperCase() + userRole.slice(1);
            const userDisplay = user.name || user.email || `User ${user.id}`;
            const authKey = user.hasLocalPassword && user.oidcLinked
                ? "settings.profile.authentication.dual"
                : user.hasLocalPassword
                    ? "settings.profile.authentication.local"
                    : user.oidcLinked
                        ? "settings.profile.authentication.sso"
                        : "settings.profile.authentication.none";
            return `
        <tr>
          <td>${escapeHTML(userDisplay)}${user.email && user.name ? ` <span class="muted">(${escapeHTML(user.email)})</span>` : ""}</td>
          <td>${escapeHTML(roleDisplay)}</td>
		  <td data-i18n-text="${authKey}">${escapeHTML(t(authKey))}</td>
          <td>${actionsHTML}</td>
        </tr>
      `;
        }).join("");
        return `
      ${defaultBoardHTML}
      <div class="settings-section">
        <div class="settings-section__title" data-i18n-text="settings.users.management.title">User Management</div>
        <div class="settings-section__description muted" data-i18n-text="settings.users.management.description">Manage system users and roles.</div>
        <table class="users-table">
          <thead>
            <tr>
              <th style="width: 35%;" data-i18n-text="settings.users.table.user">User</th>
              <th data-i18n-text="settings.users.table.systemRole">System Role</th>
			  <th data-i18n-text="settings.users.table.authentication">Authentication</th>
              <th data-i18n-text="settings.users.table.actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
        ${isOwner || isAdmin ? `<div style="margin-top: 16px;"><button class="btn btn--ghost" id="createUserBtn" data-i18n-text="settings.users.createUser">Create User</button></div>` : ""}
      </div>
      ${isOwner || isAdmin ? await renderServiceAccountsSectionHTML(isOwner) : ""}
    `;
    }
    catch (err) {
        return `<div class="settings-section"><div class="muted"><span data-i18n-text="settings.users.loadError">Error loading users:</span> ${escapeHTML(err.message || "Unknown error")}</div></div>`;
    }
}
function showPasswordResetDialog(userId) {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <form method="dialog" class="dialog__form" id="passwordResetForm">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.users.passwordReset.title">Reset Password</div>
        <button class="btn btn--ghost" type="button" id="passwordResetDialogClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>

      <p class="muted" data-i18n-text="settings.users.passwordReset.description">Generate a one-time password reset link. The link will expire in 30 minutes.</p>

      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn btn--ghost" id="passwordResetCancel" data-i18n-text="settings.users.passwordReset.cancel">Cancel</button>
        <button type="submit" class="btn" id="passwordResetGenerate" data-i18n-text="settings.users.passwordReset.generate">Generate Link</button>
      </div>
    </form>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    const closeBtn = dialog.querySelector("#passwordResetDialogClose");
    const cancelBtn = dialog.querySelector("#passwordResetCancel");
    const form = dialog.querySelector("#passwordResetForm");
    const close = attachDialogClose(dialog, releaseLocale);
    if (closeBtn)
        closeBtn.addEventListener("click", close);
    if (cancelBtn)
        cancelBtn.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
    if (form) {
        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            try {
                const res = await apiFetch(`/api/admin/users/${userId}/password-reset`, { method: "POST" });
                if (!res?.reset_url) {
                    showToast(t("settings.users.passwordReset.generateFailed"));
                    return;
                }
                try {
                    await navigator.clipboard.writeText(res.reset_url);
                    showToast(t("settings.users.passwordReset.copied"));
                    close();
                }
                catch {
                    showPasswordResetFallbackDialog(res.reset_url);
                    close();
                }
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.passwordReset.generateFailed" }));
            }
        });
    }
}
function showPasswordResetFallbackDialog(resetUrl) {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <div class="dialog__form">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.users.passwordResetFallback.title">Reset link generated</div>
        <button class="btn btn--ghost" type="button" id="passwordResetFallbackClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>

      <p class="muted" data-i18n-text="settings.users.passwordResetFallback.description">Copy the link below and share it with the user. The link expires in 30 minutes.</p>
      <div class="field" style="margin: 12px 0;">
        <input type="text" id="passwordResetUrlDisplay" class="input" readonly value="${escapeHTML(resetUrl)}" style="font-size: 12px;" />
      </div>

      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn" id="passwordResetFallbackCopy" data-i18n-text="settings.users.passwordResetFallback.copy">Copy</button>
      </div>
    </div>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    const closeBtn = dialog.querySelector("#passwordResetFallbackClose");
    const copyBtn = dialog.querySelector("#passwordResetFallbackCopy");
    const urlInput = dialog.querySelector("#passwordResetUrlDisplay");
    const close = attachDialogClose(dialog, releaseLocale);
    if (closeBtn)
        closeBtn.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
    if (copyBtn && urlInput) {
        copyBtn.addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText(urlInput.value);
                showToast(t("settings.users.passwordResetFallback.copied"));
            }
            catch {
                urlInput.select();
                showToast(t("settings.users.passwordResetFallback.copyManual"));
            }
        });
    }
}
function showCreateUserDialog() {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <form method="dialog" class="dialog__form" id="createUserForm">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.users.createUser.title">Create User</div>
        <button class="btn btn--ghost" type="button" id="createUserDialogClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>

      <label class="field">
        <div class="field__label" data-i18n-text="settings.users.createUser.emailLabel">Email</div>
        <input
          type="email"
          id="createUserEmail"
          class="input"
          placeholder="user@example.com"
          data-i18n-placeholder="settings.users.createUser.emailPlaceholder"
          maxlength="200"
          autocomplete="email"
          required
        />
      </label>

      <label class="field">
        <div class="field__label" data-i18n-text="settings.users.createUser.nameLabel">Name</div>
        <input
          type="text"
          id="createUserName"
          class="input"
          placeholder="User Name"
          data-i18n-placeholder="settings.users.createUser.namePlaceholder"
          data-code-point-max="200"
          autocomplete="name"
          required
        />
      </label>

      <label class="field">
        <div class="field__label" data-i18n-text="settings.users.createUser.passwordLabel">Temporary Password</div>
        <div class="password-row">
          <input
            type="password"
            id="createUserPassword"
            class="input"
            placeholder="Password (min 8 characters)"
            data-i18n-placeholder="settings.users.createUser.passwordPlaceholder"
            maxlength="200"
            autocomplete="new-password"
            required
          />
          <button type="button" class="password-toggle" id="createUserPasswordToggle" aria-label="Show password" title="Show password">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>
          </button>
        </div>
      </label>

      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn btn--ghost" id="createUserCancel" data-i18n-text="settings.users.createUser.cancel">Cancel</button>
        <button type="submit" class="btn" id="createUserSubmit" data-i18n-text="settings.users.createUser.submit">Create</button>
      </div>
    </form>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    bindCodePointLimitsIn(dialog);
    const closeBtn = dialog.querySelector("#createUserDialogClose");
    const cancelBtn = dialog.querySelector("#createUserCancel");
    const form = dialog.querySelector("#createUserForm");
    const emailInput = dialog.querySelector("#createUserEmail");
    const nameInput = dialog.querySelector("#createUserName");
    const passwordInput = dialog.querySelector("#createUserPassword");
    const passwordToggle = dialog.querySelector("#createUserPasswordToggle");
    const passwordIconPath = passwordToggle?.querySelector("path");
    const PATH_SHOW = "M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z";
    const PATH_HIDE = "M2 5.27L3.28 4 20 20.72 18.73 22 15.65 18.92C14.5 19.3 13.28 19.5 12 19.5 7 19.5 2.73 16.39 1 12c.69-1.76 1.79-3.31 3.19-4.54L2 5.27zM12 9a3 3 0 0 1 3 3c0 .35-.06.69-.17 1l-3.83-3.83c.31-.06.65-.17 1-.17zM12 4.5c5 0 9.27 3.11 11 7.5-.82 2.08-2.21 3.88-4 5.19L17.58 15.76C18.94 14.82 20.06 13.54 20.82 12 19.17 8.64 15.76 6.5 12 6.5c-1.09 0-2.16.18-3.16.5L7.3 5.47C8.74 4.85 10.33 4.5 12 4.5zM3.18 12C4.83 15.36 8.24 17.5 12 17.5c.69 0 1.37-.07 2-.21L11.72 15c-1.43-.15-2.57-1.29-2.72-2.72L5.6 8.87C4.61 9.72 3.78 10.78 3.18 12z";
    // Stateful: reflects current visibility, preserved across locale changes.
    const syncPasswordToggleLabel = () => {
        if (!passwordToggle)
            return;
        const label = passwordInput && passwordInput.type === "text"
            ? t("auth.password.hide")
            : t("auth.password.show");
        passwordToggle.setAttribute("aria-label", label);
        passwordToggle.setAttribute("title", label);
    };
    const releaseLocale = bindDialogLocale(dialog, syncPasswordToggleLabel);
    if (passwordToggle && passwordInput && passwordIconPath) {
        passwordToggle.addEventListener("click", () => {
            const isPassword = passwordInput.type === "password";
            passwordInput.type = isPassword ? "text" : "password";
            passwordIconPath.setAttribute("d", isPassword ? PATH_HIDE : PATH_SHOW);
            syncPasswordToggleLabel();
        });
    }
    const close = attachDialogClose(dialog, releaseLocale, () => {
        if (passwordInput)
            passwordInput.value = "";
    });
    if (closeBtn) {
        closeBtn.addEventListener("click", close);
    }
    if (cancelBtn) {
        cancelBtn.addEventListener("click", close);
    }
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog) {
            close();
        }
    });
    if (form && emailInput && nameInput && passwordInput) {
        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            if (!reportCodePointLimitsIn(dialog))
                return;
            const email = emailInput.value.trim();
            const name = nameInput.value.trim();
            const password = passwordInput.value;
            try {
                await apiFetch("/api/admin/users", {
                    method: "POST",
                    body: JSON.stringify({ email, name, password }),
                });
                showToast(t("settings.users.createUser.created"));
                close();
                // Refresh the settings modal if Users tab is active
                if (getSettingsActiveTab() === "users") {
                    await renderSettingsModal();
                }
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.users.createUser.failed" }));
            }
        });
    }
}
function submitOIDCAuthorizationForm(request) {
    const endpoint = new URL(request.authorizationEndpoint, getAppRuntime().serverOrigin());
    if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") {
        throw new Error(t("settings.profile.authentication.providerInvalid"));
    }
    const form = document.createElement("form");
    form.method = "POST";
    form.action = endpoint.toString();
    form.referrerPolicy = "no-referrer";
    for (const [name, value] of Object.entries(request.authorizationParameters || {})) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
}
async function beginSetScrumboyPassword() {
    try {
        const status = await apiFetch("/api/auth/oidc/set-password/status");
        if (status.authorized) {
            showSetScrumboyPasswordDialog(status.localAuthEnabled);
            return;
        }
        const request = await apiFetch("/api/auth/oidc/set-password/start", { method: "POST" });
        submitOIDCAuthorizationForm(request);
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.authentication.startFailed" }));
    }
}
function showSetScrumboyPasswordDialog(localAuthEnabled) {
    const u = getUser();
    if (!u)
        return;
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <form method="dialog" class="dialog__form" id="setScrumboyPasswordForm">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.profile.authentication.setPassword">Set Scrumboy password</div>
        <button class="btn btn--ghost" type="button" id="setScrumboyPasswordClose" data-i18n-aria-label="common.close">✕</button>
      </div>
      <div class="muted" data-i18n-text="settings.profile.authentication.setPasswordDescription">Your recent SSO reauthentication authorizes one first-password change for five minutes.</div>
      ${!localAuthEnabled ? `<div role="alert" data-i18n-text="settings.profile.authentication.localDisabledSet">The password will be stored, but it cannot be used until the operator re-enables local authentication.</div>` : ""}
      <label class="field"><div class="field__label" data-i18n-text="auth.fields.newPassword.label">New password</div><input class="input" id="setScrumboyPasswordNew" type="password" autocomplete="new-password" required /></label>
      <label class="field"><div class="field__label" data-i18n-text="auth.fields.confirmPassword.label">Confirm password</div><input class="input" id="setScrumboyPasswordConfirm" type="password" autocomplete="new-password" required /></label>
      ${u.twoFactorEnabled ? `<label class="field"><div class="field__label" data-i18n-text="settings.profile.authentication.twoFactorCode">Authenticator or recovery code</div><input class="input" id="setScrumboyPassword2FA" type="text" autocomplete="one-time-code" required /></label>` : ""}
      <div class="dialog__footer"><div class="spacer"></div><button class="btn btn--ghost" type="button" id="setScrumboyPasswordCancel" data-i18n-text="common.cancel">Cancel</button><button class="btn" type="submit" data-i18n-text="settings.profile.authentication.savePassword">Save password</button></div>
    </form>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    let removed = false;
    const close = () => {
        if (removed)
            return;
        removed = true;
        dialog.querySelectorAll('input[type="password"], input[autocomplete="one-time-code"]').forEach((input) => { input.value = ""; });
        releaseLocale();
        dialog.remove();
    };
    dialog.querySelector("#setScrumboyPasswordClose")?.addEventListener("click", close);
    dialog.querySelector("#setScrumboyPasswordCancel")?.addEventListener("click", close);
    dialog.addEventListener("click", (event) => { if (event.target === dialog)
        close(); });
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
    dialog.addEventListener("close", close);
    dialog.querySelector("form")?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const password = dialog.querySelector("#setScrumboyPasswordNew").value;
        const confirmation = dialog.querySelector("#setScrumboyPasswordConfirm").value;
        if (password !== confirmation) {
            showToast(t("auth.reset.passwordsMismatch"));
            return;
        }
        const twoFactorCode = dialog.querySelector("#setScrumboyPassword2FA")?.value || "";
        try {
            await apiFetch("/api/auth/oidc/set-password", { method: "POST", body: JSON.stringify({ newPassword: password, twoFactorCode }) });
            const updated = await apiFetch("/api/me");
            setUser(updated);
            close();
            showToast(t("settings.profile.authentication.passwordSet"));
            await renderSettingsModal({ skipProfileRefetch: true });
        }
        catch (err) {
            showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.authentication.setFailed" }));
        }
    });
}
function showConnectSSODialog() {
    const u = getUser();
    if (!u)
        return;
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <form method="dialog" class="dialog__form" id="connectSSOForm">
      <div class="dialog__header"><div class="dialog__title" data-i18n-text="settings.profile.authentication.connectSSO">Connect SSO</div><button class="btn btn--ghost" type="button" id="connectSSOClose" data-i18n-aria-label="common.close">✕</button></div>
      <div class="muted" data-i18n-text="settings.profile.authentication.connectDescription">Confirm your current Scrumboy password, then reauthenticate with SSO. The verified SSO email must match your Scrumboy email.</div>
      <label class="field"><div class="field__label" data-i18n-text="settings.profile.authentication.currentPassword">Current Scrumboy password</div><input class="input" id="connectSSOPassword" type="password" autocomplete="current-password" required /></label>
      ${u.twoFactorEnabled ? `<label class="field"><div class="field__label" data-i18n-text="settings.profile.authentication.twoFactorCode">Authenticator or recovery code</div><input class="input" id="connectSSO2FA" type="text" autocomplete="one-time-code" required /></label>` : ""}
      <div class="dialog__footer"><div class="spacer"></div><button class="btn btn--ghost" type="button" id="connectSSOCancel" data-i18n-text="common.cancel">Cancel</button><button class="btn" type="submit" data-i18n-text="settings.profile.authentication.continueSSO">Continue with SSO</button></div>
    </form>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    let removed = false;
    const close = () => {
        if (removed)
            return;
        removed = true;
        dialog.querySelectorAll('input[type="password"], input[autocomplete="one-time-code"]').forEach((input) => { input.value = ""; });
        releaseLocale();
        dialog.remove();
    };
    dialog.querySelector("#connectSSOClose")?.addEventListener("click", close);
    dialog.querySelector("#connectSSOCancel")?.addEventListener("click", close);
    dialog.addEventListener("click", (event) => { if (event.target === dialog)
        close(); });
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
    dialog.addEventListener("close", close);
    dialog.querySelector("form")?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const currentPassword = dialog.querySelector("#connectSSOPassword").value;
        const twoFactorCode = dialog.querySelector("#connectSSO2FA")?.value || "";
        try {
            const request = await apiFetch("/api/auth/oidc/link/start", { method: "POST", body: JSON.stringify({ currentPassword, twoFactorCode, returnTo: "/?auth_method=linked" }) });
            submitOIDCAuthorizationForm(request);
        }
        catch (err) {
            showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.authentication.linkFailed" }));
        }
    });
}
export async function resumeAuthenticationMethodFlow(kind) {
    if (kind === "set_password") {
        await beginSetScrumboyPassword();
    }
    else if (kind === "linked") {
        showToast(t("settings.profile.authentication.linked"));
    }
}
async function showEnable2FADialog() {
    try {
        const setup = await apiFetch("/api/auth/2fa/setup", { method: "POST" });
        if (!setup?.setupToken || !setup?.otpauthUri) {
            showToast(t("settings.profile.enable2fa.setupFailed"));
            return;
        }
        const qrDataUrl = setup.qrCodeDataUrl ?? "";
        const dialog = document.createElement("dialog");
        dialog.className = "dialog";
        dialog.innerHTML = `
      <form method="dialog" class="dialog__form" id="enable2FAForm">
        <div class="dialog__header">
          <div class="dialog__title" data-i18n-text="settings.profile.enable2fa.title">Enable two-factor authentication</div>
          <button class="btn btn--ghost" type="button" id="enable2FAClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
        </div>
        <div class="muted" style="margin-bottom: 12px;" data-i18n-text="settings.profile.enable2fa.instructions">Scan the QR code with your authenticator app, or enter the key manually.</div>
        ${qrDataUrl ? `<div style="margin-bottom: 12px;"><img src="${escapeHTML(qrDataUrl)}" alt="${escapeHTML(t("settings.profile.enable2fa.qrAlt"))}" width="192" height="192" style="display: block; margin: 0 auto;" /></div>` : ""}
        <div class="muted" style="margin-bottom: 8px; font-family: monospace; word-break: break-all;">${escapeHTML(setup.manualEntryKey)}</div>
        <label class="field">
          <div class="field__label" data-i18n-text="settings.profile.enable2fa.codeLabel">Enter the 6-digit code from your app</div>
          <input type="text" id="enable2FACode" class="input" placeholder="123456" maxlength="10" autocomplete="one-time-code" required />
          <div id="enable2FAError" class="field-error" style="display: none;" role="alert"></div>
        </label>
        <div class="dialog__footer">
          <div class="spacer"></div>
          <button type="button" class="btn btn--ghost" id="enable2FACancel" data-i18n-text="settings.profile.enable2fa.cancel">Cancel</button>
          <button type="submit" class="btn" id="enable2FASubmit" data-i18n-text="settings.profile.enable2fa.submit">Enable</button>
        </div>
      </form>
    `;
        document.body.appendChild(dialog);
        dialog.showModal();
        const releaseLocale = bindDialogLocale(dialog);
        const form = dialog.querySelector("#enable2FAForm");
        const codeInput = dialog.querySelector("#enable2FACode");
        const errorEl = dialog.querySelector("#enable2FAError");
        const close = attachDialogClose(dialog, releaseLocale, () => {
            if (codeInput)
                codeInput.value = "";
        });
        dialog.querySelector("#enable2FAClose")?.addEventListener("click", close);
        dialog.querySelector("#enable2FACancel")?.addEventListener("click", close);
        dialog.addEventListener("click", (e) => {
            if (e.target === dialog)
                close();
        });
        const showError = (msg) => {
            if (errorEl) {
                errorEl.textContent = msg;
                errorEl.style.display = "";
            }
            showToast(msg);
        };
        const clearError = () => {
            if (errorEl) {
                errorEl.textContent = "";
                errorEl.style.display = "none";
            }
        };
        if (form && codeInput) {
            codeInput.addEventListener("input", clearError);
            codeInput.addEventListener("focus", clearError);
            form.addEventListener("submit", async (e) => {
                e.preventDefault();
                clearError();
                const code = codeInput.value.trim();
                try {
                    const res = await apiFetch("/api/auth/2fa/enable", {
                        method: "POST",
                        body: JSON.stringify({ setupToken: setup.setupToken, code }),
                    });
                    close();
                    const u = getUser();
                    if (u)
                        setUser({ ...u, twoFactorEnabled: true });
                    if (res?.recoveryCodes?.length) {
                        showRecoveryCodesDialog(res.recoveryCodes);
                    }
                    showToast(t("settings.profile.toast.enabled"));
                    await renderSettingsModal();
                }
                catch (err) {
                    const msg = apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.enable2fa.enableFailed" });
                    showError(msg);
                }
            });
        }
    }
    catch (err) {
        showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.enable2fa.setupFailed" }));
    }
}
function showRecoveryCodesDialog(codes) {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <div class="dialog__form">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.profile.recovery.title">Recovery codes</div>
        <button class="btn btn--ghost" type="button" id="recoveryCodesClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>
      <div class="muted" style="margin-bottom: 12px;" data-i18n-text="settings.profile.recovery.description">Save these codes in a secure place. Each can be used once to sign in if you lose access to your authenticator app.</div>
      <div style="font-family: monospace; word-break: break-all; margin-bottom: 16px; padding: 12px; background: var(--panel); border-radius: 4px;">
        ${codes.map((c) => escapeHTML(c)).join(" &nbsp; ")}
      </div>
      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn" id="recoveryCodesDone" data-i18n-text="settings.profile.recovery.done">Done</button>
      </div>
    </div>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    const close = attachDialogClose(dialog, releaseLocale);
    dialog.querySelector("#recoveryCodesClose")?.addEventListener("click", close);
    dialog.querySelector("#recoveryCodesDone")?.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
}
function showDisable2FADialog() {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <form method="dialog" class="dialog__form" id="disable2FAForm">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.profile.disable2fa.title">Disable two-factor authentication</div>
        <button class="btn btn--ghost" type="button" id="disable2FAClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>
      <div class="muted" style="margin-bottom: 12px;" data-i18n-text="settings.profile.disable2fa.description">Enter your password to disable 2FA.</div>
      <label class="field">
        <div class="field__label" data-i18n-text="settings.profile.disable2fa.passwordLabel">Password</div>
        <input type="password" id="disable2FAPassword" class="input" placeholder="Password" data-i18n-placeholder="settings.profile.disable2fa.passwordPlaceholder" required />
      </label>
      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn btn--ghost" id="disable2FACancel" data-i18n-text="settings.profile.disable2fa.cancel">Cancel</button>
        <button type="submit" class="btn btn--danger" id="disable2FASubmit" data-i18n-text="settings.profile.disable2fa.submit">Disable 2FA</button>
      </div>
    </form>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    const form = dialog.querySelector("#disable2FAForm");
    const passwordInput = dialog.querySelector("#disable2FAPassword");
    const close = attachDialogClose(dialog, releaseLocale, () => {
        if (passwordInput)
            passwordInput.value = "";
    });
    dialog.querySelector("#disable2FAClose")?.addEventListener("click", close);
    dialog.querySelector("#disable2FACancel")?.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
    if (form && passwordInput) {
        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            try {
                await apiFetch("/api/auth/2fa/disable", {
                    method: "POST",
                    body: JSON.stringify({ password: passwordInput.value }),
                });
                close();
                const u = getUser();
                if (u)
                    setUser({ ...u, twoFactorEnabled: false });
                showToast(t("settings.profile.toast.disabled"));
                await renderSettingsModal();
            }
            catch (err) {
                showToast(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.disable2fa.failed" }));
            }
        });
    }
}
function showRegenerateRecoveryCodesDialog() {
    const dialog = document.createElement("dialog");
    dialog.className = "dialog";
    dialog.innerHTML = `
    <form method="dialog" class="dialog__form" id="regenerateRecoveryCodesForm">
      <div class="dialog__header">
        <div class="dialog__title" data-i18n-text="settings.profile.recovery.regenerateTitle">Regenerate recovery codes</div>
        <button class="btn btn--ghost" type="button" id="regenerateRecoveryCodesClose" aria-label="Close" data-i18n-aria-label="common.close">✕</button>
      </div>
      <div class="muted" style="margin-bottom: 12px;" data-i18n-text="settings.profile.recovery.regenerateDescription">Enter an authenticator code or unused recovery code to replace your recovery codes.</div>
      <label class="field">
        <div class="field__label" data-i18n-text="settings.profile.authentication.twoFactorCode">Authenticator or recovery code</div>
        <input type="text" id="regenerateRecoveryCodesCode" class="input" autocomplete="one-time-code" required />
        <div id="regenerateRecoveryCodesError" class="field-error" style="display: none;" role="alert"></div>
      </label>
      <div class="dialog__footer">
        <div class="spacer"></div>
        <button type="button" class="btn btn--ghost" id="regenerateRecoveryCodesCancel" data-i18n-text="common.cancel">Cancel</button>
        <button type="submit" class="btn" id="regenerateRecoveryCodesSubmit" data-i18n-text="settings.profile.recovery.regenerateSubmit">Regenerate</button>
      </div>
    </form>
  `;
    document.body.appendChild(dialog);
    dialog.showModal();
    const releaseLocale = bindDialogLocale(dialog);
    const form = dialog.querySelector("#regenerateRecoveryCodesForm");
    const codeInput = dialog.querySelector("#regenerateRecoveryCodesCode");
    const errorEl = dialog.querySelector("#regenerateRecoveryCodesError");
    const close = attachDialogClose(dialog, releaseLocale, () => {
        if (codeInput)
            codeInput.value = "";
    });
    dialog.querySelector("#regenerateRecoveryCodesClose")?.addEventListener("click", close);
    dialog.querySelector("#regenerateRecoveryCodesCancel")?.addEventListener("click", close);
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog)
            close();
    });
    const showError = (msg) => {
        if (errorEl) {
            errorEl.textContent = msg;
            errorEl.style.display = "";
        }
        showToast(msg);
    };
    const clearError = () => {
        if (errorEl) {
            errorEl.textContent = "";
            errorEl.style.display = "none";
        }
    };
    if (form && codeInput) {
        codeInput.addEventListener("input", clearError);
        codeInput.addEventListener("focus", clearError);
        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            clearError();
            const code = codeInput.value.trim();
            try {
                const res = await apiFetch("/api/auth/2fa/recovery/regenerate", {
                    method: "POST",
                    body: JSON.stringify({ code }),
                });
                close();
                if (res?.recoveryCodes?.length) {
                    showRecoveryCodesDialog(res.recoveryCodes);
                }
                showToast(t("settings.profile.toast.recoveryRegenerated"));
                await renderSettingsModal();
            }
            catch (err) {
                showError(apiErrorMessageOrRaw(err, { fallbackKey: "settings.profile.recovery.regenerateFailed" }));
            }
        });
    }
}
export { handleBackupExport as __handleBackupExportForTest, handleBackupFileSelect as __handleBackupFileSelectForTest };
